import { createHash, randomBytes } from "node:crypto";
import { laterThan, MAX_TIMESTAMP_MS } from "./clock";
import { expectedEpoch, STALE_WRITE_MESSAGE } from "./write-context";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { BACKUP_FORMAT, BACKUP_VERSION, BackupValidationError, type ImportReport, MAX_HISTORY_ROWS, OPTIONAL_COLLECTIONS, type OptionalCollection, serializeBackup, type WorkspaceSnapshot } from "../backup";
import { CODENAME_RULE, deriveAllowedCodename, deriveCodename, isCodename } from "../codename";
import { APP_VERSION } from "../config";
import { assertAllowedByDenylist, denylistTest, eventPrivacy, holdsProtectedName, PROTECTED_NAME } from "../denylist";
import { describeTaskChanges, formerStatusNote, prEvent, sessionEvent, subtaskEvent, ticketEvent } from "../history";
import { isSafeFilename, toSafeFilename } from "../limits";
import { SYMMETRIC_LINK_KINDS } from "../links";
import { MAX_SUBTASKS, moveSubtask } from "../subtasks";
import { spellOutHost } from "../external-url";
import { DEFAULT_TIMEZONE, isScheduledOn, mergeSchedule, restartsSchedule, scheduleProblem } from "../recurring";
import { DEFAULT_TASK_STATUS, parseTaskStatus, TASK_LIST_ORDER, TASK_STATUSES } from "../task-status.mjs";
import {
  type Assignee,
  type Attachment,
  type AttachmentCreate,
  type Decision,
  type DecisionCreate,
  type DecisionUpdate,
  type FormerStatus,
  type HistoryCreate,
  type HistoryFilter,
  type HistorySummary,
  type HistoryKind,
  type HistoryUpdate,
  type LinkCreate,
  type Note,
  type NoteCreate,
  type NoteUpdate,
  type OccurrenceMark,
  type PrCreate,
  type Project,
  type ProjectContext,
  type ProjectCreate,
  type ProjectLink,
  type ProjectStatus,
  type ProjectUpdate,
  type RecurringCreate,
  type RecurringItem,
  type RecurringOccurrence,
  type RecurringUpdate,
  type SampleWorkspace,
  type SessionCreate,
  type StorageAdapter,
  StorageError,
  type StorageHealth,
  type Subtask,
  type SubtaskCreate,
  type SubtaskUpdate,
  type Task,
  type TaskCreate,
  type TaskFilter,
  type TaskHistoryEntry,
  type TaskPr,
  type TaskSession,
  type TaskTicket,
  type TaskUpdate,
  type TicketCreate,
} from "./types";

type Row = Record<string, SQLInputValue>;

/** A step is SQL, or code when SQL can't express it. Each runs in its own transaction. */
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  // v1 — Milestone 1 schema
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active','paused','completed','archived')),
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo'
      CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
    priority TEXT NOT NULL DEFAULT 'medium'
      CHECK (priority IN ('low','medium','high','urgent')),
    deadline TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_tasks_project ON tasks(project_id, status);

  CREATE TABLE task_assignees (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('self','agent','person')),
    name TEXT NOT NULL,
    PRIMARY KEY (task_id, kind, name)
  );
  CREATE INDEX idx_assignees_kind_name ON task_assignees(kind, name);

  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_notes_project ON notes(project_id);

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'accepted'
      CHECK (status IN ('proposed','accepted','superseded','rejected')),
    context TEXT NOT NULL DEFAULT '',
    decision TEXT NOT NULL DEFAULT '',
    consequences TEXT NOT NULL DEFAULT '',
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_decisions_project ON decisions(project_id);

  CREATE TABLE project_links (
    id TEXT PRIMARY KEY,
    from_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    to_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'relates_to'
      CHECK (kind IN ('relates_to','depends_on','blocks','duplicates','parent_of')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    CHECK (from_project_id <> to_project_id),
    UNIQUE (from_project_id, to_project_id, kind)
  );

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_attachments_project ON attachments(project_id);
  `,
  // v2 — attachments follow their task: repair rows left inconsistent by v1 task moves.
  `
  UPDATE attachments
     SET project_id = (SELECT t.project_id FROM tasks t WHERE t.id = attachments.task_id)
   WHERE task_id IS NOT NULL
     AND project_id <> (SELECT t.project_id FROM tasks t WHERE t.id = attachments.task_id);
  `,
  // v3 — the workspace epoch (see workspaceEpoch): replaced by every import.
  `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO meta (key, value) VALUES ('epoch', lower(hex(randomblob(8))));
  `,
  // v4 — the epoch becomes ordered: milliseconds since 1970, always increasing (see
  // workspaceEpoch). A brand-new database starts at its creation time, so it is newer than any
  // database it replaced.
  `
  UPDATE meta SET value = CAST(CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS TEXT) WHERE key = 'epoch';
  INSERT OR IGNORE INTO meta (key, value) VALUES ('epoch', CAST(CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS TEXT));
  `,
  // v5 — project codenames, task tickets and task history.
  (db) => {
    const columns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "codename")) db.exec("ALTER TABLE projects ADD COLUMN codename TEXT");
    // Oldest project first, so the same database always gets the same codenames.
    const taken = new Set((db.prepare("SELECT codename FROM projects WHERE codename IS NOT NULL").all() as { codename: string }[]).map((r) => r.codename));
    // Startup can't refuse a name on the privacy denylist, so it gets a neutral codename. If the
    // list can't be read, any name might be on it: every project gets one.
    const denied = readableDenylist();
    const set = db.prepare("UPDATE projects SET codename = $codename WHERE id = $id");
    for (const p of db.prepare("SELECT id, name FROM projects WHERE codename IS NULL ORDER BY created_at, id").all() as { id: string; name: string }[]) {
      const codename = denied ? deriveAllowedCodename(p.name, taken, denied) : deriveCodename("project", (c) => taken.has(c));
      taken.add(codename);
      set.run({ id: p.id, codename });
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_codename ON projects(codename);

      CREATE TABLE IF NOT EXISTS task_tickets (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('jira','github')),
        key TEXT NOT NULL COLLATE NOCASE,
        url TEXT,
        title TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (task_id, provider, key)
      );

      CREATE TABLE IF NOT EXISTS task_history (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('comment','update','blocker','scope','decision','note','event')),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_history_task ON task_history(task_id, created_at DESC);
    `);
  },
  // v6 — the six task statuses. The column is swapped, not the table: rebuilding `tasks` would
  // cascade into assignees, tickets and history. Timestamps stay as they were.
  (db) => {
    const denied = readableDenylist();
    for (const t of db.prepare("SELECT id, status FROM tasks WHERE status IN ('blocked','cancelled') ORDER BY created_at, id").all() as { id: string; status: FormerStatus }[]) {
      noteFormerStatus(db, t.id, t.status, denied);
    }
    const mapped = ["todo", "in_progress", "done", "blocked", "cancelled"].map((old) => `WHEN '${old}' THEN '${parseTaskStatus(old)!.status}'`);
    db.exec(`
      ALTER TABLE tasks ADD COLUMN new_status TEXT NOT NULL DEFAULT '${DEFAULT_TASK_STATUS}'
        CHECK (new_status IN (${TASK_STATUSES.map((s) => `'${s}'`).join(",")}));
      UPDATE tasks SET new_status = CASE status ${mapped.join(" ")} ELSE status END;
      DROP INDEX IF EXISTS idx_tasks_project;
      ALTER TABLE tasks DROP COLUMN status;
      ALTER TABLE tasks RENAME COLUMN new_status TO status;
      CREATE INDEX idx_tasks_project ON tasks(project_id, status);
    `);
  },
  // v7 — Milestone 9: planning fields, AI sessions, pull requests, recurring items. Every step
  // checks first, so running it on a database that already has some of it changes nothing.
  (db) => {
    const have = new Set((db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name));
    const columns = {
      category: "TEXT",
      effort: "TEXT CHECK (effort IN ('XS','S','M','L','XL'))",
      estimate_minutes: "INTEGER CHECK (estimate_minutes > 0)",
      agent: "TEXT",
    };
    for (const [name, type] of Object.entries(columns)) if (!have.has(name)) db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_sessions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        label TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (task_id, url)
      );
      CREATE TABLE IF NOT EXISTS task_prs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('github','gitlab','bitbucket','azure_devops','other')),
        key TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (task_id, url)
      );
      CREATE TABLE IF NOT EXISTS recurring_items (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        cadence TEXT NOT NULL CHECK (cadence IN ('daily','weekly','monthly')),
        weekdays TEXT NOT NULL DEFAULT '[]',
        month_day INTEGER CHECK (month_day BETWEEN 1 AND 31),
        time_of_day TEXT,
        timezone TEXT NOT NULL DEFAULT 'America/Bogota',
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_recurring_project ON recurring_items(project_id);
      CREATE TABLE IF NOT EXISTS recurring_occurrences (
        id TEXT PRIMARY KEY,
        recurring_item_id TEXT NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
        period_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('done','skipped')),
        note TEXT,
        acted_at TEXT NOT NULL,
        UNIQUE (recurring_item_id, period_key)
      );`);
  },
  // v8 — when a recurring schedule started running, and ticket links with their host spelled out.
  (db) => {
    const have = (db.prepare("PRAGMA table_info(recurring_items)").all() as { name: string }[]).some((c) => c.name === "scheduled_since");
    if (!have) db.exec("ALTER TABLE recurring_items ADD COLUMN scheduled_since TEXT; UPDATE recurring_items SET scheduled_since = created_at;");
    const relative = db.prepare("SELECT id, url FROM task_tickets WHERE url IS NOT NULL AND url NOT LIKE 'http://%' AND url NOT LIKE 'https://%'").all() as { id: string; url: string }[];
    for (const { id, url } of relative) db.prepare("UPDATE task_tickets SET url = $url WHERE id = $id").run({ id, url: spellOutHost(url) });
  },
  // v9 — Milestone 10: each project's task layout, and subtasks.
  (db) => {
    const have = (db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]).some((c) => c.name === "view_mode");
    if (!have) db.exec("ALTER TABLE projects ADD COLUMN view_mode TEXT NOT NULL DEFAULT 'list' CHECK (view_mode IN ('list','board'))");
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_subtasks (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_subtasks_task ON task_subtasks(task_id, position);`);
  },
];

/** The denylist's test, or null when the list can't be read (for work that can't be refused). */
function readableDenylist(): ((text: string) => boolean) | null {
  try {
    return denylistTest();
  } catch {
    return null; // already logged
  }
}

/** Append a history entry (inside the caller's transaction), stamped later than the task's last one. */
function insertHistory(db: DatabaseSync, taskId: string, kind: HistoryKind, body: string, stamp: (last: string | null) => string = laterThan): string {
  const id = newId("hst");
  const { at } = db.prepare("SELECT MAX(created_at) AS at FROM task_history WHERE task_id = $taskId").get({ taskId }) as { at: string | null };
  db.prepare("INSERT INTO task_history (id, task_id, kind, body, created_at, updated_at) VALUES ($id, $taskId, $kind, $body, $ts, $ts)").run({ id, taskId, kind, body, ts: stamp(at) });
  return id;
}

/**
 * Keep in history what an old status said and the new one can't. A task that already has a live
 * blocker entry needs no other; nor does one whose latest live event already says this (a retry).
 * A migration or restore can't be refused over one task, so when the last entry holds the very last
 * timestamp the note shares it (such entries sort by id, so "latest" means any of them).
 */
function noteFormerStatus(db: DatabaseSync, taskId: string, former: FormerStatus, denied: ((text: string) => boolean) | null) {
  const note = formerStatusNote(former, denied);
  if (!note) return;
  const known =
    former === "blocked"
      ? db.prepare("SELECT 1 AS x FROM task_history WHERE task_id = $taskId AND kind = 'blocker' AND deleted_at IS NULL").get({ taskId })
      : db
          .prepare(
            `SELECT 1 AS x FROM task_history WHERE task_id = $taskId AND kind = 'event' AND body = $body
               AND deleted_at IS NULL
               AND created_at = (SELECT MAX(created_at) FROM task_history WHERE task_id = $taskId AND kind = 'event' AND deleted_at IS NULL)`,
          )
          .get({ taskId, body: note.body });
  if (!known) insertHistory(db, taskId, note.kind, note.body, (last) => (last !== null && Date.parse(last) >= MAX_TIMESTAMP_MS ? last : laterThan(last)));
}

const DETAIL_TABLES: Record<OptionalCollection, string> = {
  tickets: "task_tickets",
  history: "task_history",
  sessions: "task_sessions",
  prs: "task_prs",
  recurringItems: "recurring_items",
  recurringOccurrences: "recurring_occurrences",
  subtasks: "task_subtasks",
};

/** SQLite's bound-parameter ceiling is 32,766 here; stay far below it. */
const PARAM_BATCH = 500;

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;
const now = () => new Date().toISOString();


function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** SQLite-backed StorageAdapter on Node's built-in `node:sqlite` (no native deps). */
export class SqliteStorageAdapter implements StorageAdapter {
  readonly backend = "sqlite";
  private db: DatabaseSync;
  private readonly dbPath: string;
  private readonly attachmentsDir: string;

  constructor(dbPath: string, attachmentsDir: string) {
    this.dbPath = dbPath;
    this.attachmentsDir = attachmentsDir;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    fs.mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  // ---- infrastructure -------------------------------------------------------

  /**
   * Increases whenever an import rewrites the workspace (from the UI, the CLI or another tab):
   * a decimal count of milliseconds, max(now, previous + 1), so the newest always compares
   * highest — even across a database file replaced by a fresh one (created later).
   * An import restores records with their original ids and OLDER timestamps, so clients that
   * keep the newest copy of each record must start over when it changes. Read from the
   * database each time: the CLI imports from another process.
   */
  async workspaceEpoch(): Promise<string> {
    return String((this.get("SELECT value FROM meta WHERE key = 'epoch'") as { value: string }).value);
  }

  private migrate() {
    const { user_version: current } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        // Another process may have migrated while this one waited for the write lock.
        const { user_version: at } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
        if (at > v) return;
        const step = MIGRATIONS[v];
        if (typeof step === "string") this.db.exec(step);
        else step(this.db);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  /**
   * One write transaction. Every mutation runs in one, so its statements (an insert and the
   * project touch, say) commit or roll back together, and the workspace epoch a request's write
   * was made for (write-context.ts) is checked under the same lock as the write itself.
   */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const expected = expectedEpoch();
      if (expected !== undefined) {
        const cur = Number(this.get("SELECT value FROM meta WHERE key = 'epoch'")?.value ?? 0);
        if (cur > Number(expected)) throw new StorageError(STALE_WRITE_MESSAGE, "conflict");
      }
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private all(sql: string, params: Row = {}): Row[] {
    return this.db.prepare(sql).all(params) as Row[];
  }

  private get(sql: string, params: Row = {}): Row | undefined {
    return this.db.prepare(sql).get(params) as Row | undefined;
  }

  private run(sql: string, params: Row = {}) {
    return this.db.prepare(sql).run(params);
  }

  /** Map SQLite constraint failures to caller-facing StorageErrors. */
  private guard<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("FOREIGN KEY")) throw new StorageError("Referenced record does not exist", "invalid");
      if (msg.includes("UNIQUE")) throw new StorageError("A matching record already exists", "conflict");
      if (msg.includes("CHECK")) throw new StorageError("Value violates a constraint", "invalid");
      throw err;
    }
  }

  private requireProject(id: string) {
    if (!this.get("SELECT 1 AS x FROM projects WHERE id = $id", { id })) {
      throw new StorageError(`Project ${id} not found`, "invalid");
    }
  }

  async health(): Promise<StorageHealth> {
    const { user_version } = this.get("PRAGMA user_version") as { user_version: number };
    const counts: Record<string, number> = {};
    for (const t of ["projects", "tasks", "notes", "decisions", "project_links", "attachments"]) {
      counts[t] = Number((this.get(`SELECT COUNT(*) AS n FROM ${t}`) as { n: number }).n);
    }
    return { ok: true, backend: this.backend, dataDir: path.dirname(this.dbPath), schemaVersion: user_version, counts };
  }

  // ---- projects -------------------------------------------------------------

  private toProject(r: Row): Project {
    return {
      id: String(r.id),
      codename: String(r.codename),
      name: String(r.name),
      description: String(r.description),
      status: r.status as ProjectStatus,
      metadata: parseJson(r.metadata, {}),
      viewMode: r.view_mode as Project["viewMode"],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listProjects(filter: { status?: ProjectStatus[] } = {}): Promise<Project[]> {
    const rows = this.all("SELECT * FROM projects ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END, updated_at DESC");
    const list = rows.map((r) => this.toProject(r));
    return filter.status?.length ? list.filter((p) => filter.status!.includes(p.status)) : list;
  }

  async getProject(id: string): Promise<Project | null> {
    return this.readProject(id);
  }

  async resolveProjectId(ref: string): Promise<string | null> {
    const r = this.get("SELECT id FROM projects WHERE id = $ref OR codename = $ref", { ref });
    return r ? String(r.id) : null;
  }

  /** The codename to store: the one asked for, if valid and free, else one derived from the name. */
  private codenameFor(asked: string | undefined, name: string, ownId = ""): string {
    const taken = (codename: string) => !!this.get("SELECT 1 AS x FROM projects WHERE codename = $codename AND id <> $ownId", { codename, ownId });
    if (asked === undefined) return this.derivedCodename(name, taken);
    if (!isCodename(asked)) throw new StorageError(`"codename" must be ${CODENAME_RULE}`, "invalid");
    if (taken(asked)) throw new StorageError(`Another project already uses the codename "${asked}"`, "conflict");
    return asked;
  }

  /**
   * A codename made from a name is a new text: "Acmé" passes the request's own check and becomes
   * "acme". So the result is checked too (422).
   */
  private derivedCodename(name: string, taken: (codename: string) => boolean): string {
    const codename = deriveCodename(name, taken);
    assertAllowedByDenylist(codename);
    return codename;
  }

  private readProject(id: string): Project | null {
    const r = this.get("SELECT * FROM projects WHERE id = $id", { id });
    return r ? this.toProject(r) : null;
  }

  async createProject(input: ProjectCreate): Promise<Project> {
    const id = this.guard(() => this.tx(() => this.insertProject(input)));
    return (await this.getProject(id))!;
  }

  // The insert…() methods are synchronous and run inside the caller's transaction, so several
  // records can be created as one (createSample).
  private insertProject(input: ProjectCreate): string {
    const id = newId("prj");
    this.run(
      `INSERT INTO projects (id, codename, name, description, status, metadata, view_mode, created_at, updated_at)
       VALUES ($id, $codename, $name, $description, $status, $metadata, $view, $ts, $ts)`,
      {
        id,
        codename: this.codenameFor(input.codename, input.name),
        name: input.name,
        description: input.description ?? "",
        status: input.status ?? "active",
        metadata: JSON.stringify(input.metadata ?? {}),
        view: input.viewMode ?? "list",
        ts: now(),
      },
    );
    return id;
  }

  // Every update below reads, merges, stamps and writes in ONE synchronous transaction: no
  // await between the read and the write, so two concurrent PATCHes can't both start from the
  // same row (one losing its change) or get the same updatedAt (the version clients compare).

  async updateProject(id: string, input: ProjectUpdate): Promise<Project | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.readProject(id);
        if (!cur) return null;
        const change = stripUndefined(input);
        const next = { ...cur, ...change };
        // Switching List/Board isn't an edit: the project doesn't move up the list or look changed.
        const viewOnly = Object.keys(change).every((k) => k === "viewMode") && "viewMode" in change;
        this.run(
          `UPDATE projects SET view_mode=$view, codename=$codename, name=$name, description=$description, status=$status, metadata=$metadata, updated_at=$ts WHERE id=$id`,
          { id, view: next.viewMode, codename: this.codenameFor(next.codename, next.name, id), name: next.name, description: next.description, status: next.status, metadata: JSON.stringify(next.metadata ?? {}), ts: viewOnly ? cur.updatedAt : laterThan(cur.updatedAt) },
        );
        return this.readProject(id);
      }),
    );
  }

  async deleteProject(id: string): Promise<boolean> {
    const { files, changes } = this.tx(() => ({
      files: this.all("SELECT id FROM attachments WHERE project_id = $id", { id }).map((r) => String(r.id)),
      changes: this.run("DELETE FROM projects WHERE id = $id", { id }).changes,
    }));
    if (changes) files.forEach((f) => this.removeBlob(f)); // only once the delete committed
    return changes > 0;
  }

  private touchProject(id: string) {
    const prev = this.get("SELECT updated_at FROM projects WHERE id = $id", { id })?.updated_at;
    this.run("UPDATE projects SET updated_at = $ts WHERE id = $id", { id, ts: laterThan(typeof prev === "string" ? prev : null) });
  }

  // ---- tasks ----------------------------------------------------------------

  private assigneesFor(taskIds: string[]): Map<string, Assignee[]> {
    const map = new Map<string, Assignee[]>();
    // Batched: one IN (...) per PARAM_BATCH ids, so any number of tasks stays under SQLite's limit.
    for (let start = 0; start < taskIds.length; start += PARAM_BATCH) {
      const batch = taskIds.slice(start, start + PARAM_BATCH);
      const params: Row = {};
      const keys = batch.map((t, i) => {
        params[`t${i}`] = t;
        return `$t${i}`;
      });
      const rows = this.all(
        `SELECT task_id, kind, name FROM task_assignees WHERE task_id IN (${keys.join(",")}) ORDER BY task_id, position`,
        params,
      );
      for (const r of rows) {
        const list = map.get(String(r.task_id)) ?? [];
        list.push({ kind: r.kind as Assignee["kind"], name: String(r.name) });
        map.set(String(r.task_id), list);
      }
    }
    return map;
  }

  private toTicket(r: Row): TaskTicket {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      provider: r.provider as TaskTicket["provider"],
      key: String(r.key),
      url: r.url == null ? null : String(r.url),
      title: r.title == null ? null : String(r.title),
      createdAt: String(r.created_at),
    };
  }

  private toSession(r: Row): TaskSession {
    return { id: String(r.id), taskId: String(r.task_id), url: String(r.url), label: r.label == null ? null : String(r.label), createdAt: String(r.created_at) };
  }

  private toPr(r: Row): TaskPr {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      provider: r.provider as TaskPr["provider"],
      key: String(r.key),
      url: String(r.url),
      title: r.title == null ? null : String(r.title),
      createdAt: String(r.created_at),
    };
  }

  private ticketsFor(taskIds: string[]) {
    return this.detailsFor("task_tickets", taskIds, (r) => this.toTicket(r));
  }
  private sessionsFor(taskIds: string[]) {
    return this.detailsFor("task_sessions", taskIds, (r) => this.toSession(r));
  }
  private prsFor(taskIds: string[]) {
    return this.detailsFor("task_prs", taskIds, (r) => this.toPr(r));
  }

  private toSubtask(r: Row): Subtask {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      title: String(r.title),
      done: Number(r.done) === 1,
      position: Number(r.position),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }
  /** In order, numbered from 0 (a restored backup may have gaps). */
  private subtasksFor(taskIds: string[]) {
    const map = this.detailsFor("task_subtasks", taskIds, (r) => this.toSubtask(r), "position, created_at, id");
    for (const list of map.values()) list.forEach((s, i) => (s.position = i));
    return map;
  }

  /** Each task's rows of one of its own tables, oldest first unless `order` says otherwise. */
  private detailsFor<T extends { taskId: string }>(table: "task_tickets" | "task_sessions" | "task_prs" | "task_subtasks", taskIds: string[], read: (r: Row) => T, order = "created_at, id"): Map<string, T[]> {
    const map = new Map<string, T[]>();
    for (let start = 0; start < taskIds.length; start += PARAM_BATCH) {
      const params: Row = {};
      const keys = taskIds.slice(start, start + PARAM_BATCH).map((t, i) => ((params[`t${i}`] = t), `$t${i}`));
      for (const r of this.all(`SELECT * FROM ${table} WHERE task_id IN (${keys.join(",")}) ORDER BY task_id, ${order}`, params)) {
        const t = read(r);
        const list = map.get(t.taskId);
        if (list) list.push(t);
        else map.set(t.taskId, [t]);
      }
    }
    return map;
  }

  private toTasks(rows: Row[]): Task[] {
    const ids = rows.map((r) => String(r.id));
    const assignees = this.assigneesFor(ids);
    const tickets = this.ticketsFor(ids);
    const sessions = this.sessionsFor(ids);
    const prs = this.prsFor(ids);
    const subtasks = this.subtasksFor(ids);
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      body: String(r.body),
      status: r.status as Task["status"],
      priority: r.priority as Task["priority"],
      deadline: r.deadline == null ? null : String(r.deadline),
      assignees: assignees.get(String(r.id)) ?? [],
      category: r.category == null ? null : String(r.category),
      effort: (r.effort ?? null) as Task["effort"],
      estimateMinutes: r.estimate_minutes == null ? null : Number(r.estimate_minutes),
      agent: r.agent == null ? null : String(r.agent),
      tickets: tickets.get(String(r.id)) ?? [],
      sessions: sessions.get(String(r.id)) ?? [],
      prs: prs.get(String(r.id)) ?? [],
      subtasks: subtasks.get(String(r.id)) ?? [],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  private writeAssignees(taskId: string, list: Assignee[]) {
    this.run("DELETE FROM task_assignees WHERE task_id = $taskId", { taskId });
    const seen = new Set<string>();
    list.forEach((a, position) => {
      const key = `${a.kind}:${a.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      this.run("INSERT INTO task_assignees (task_id, position, kind, name) VALUES ($taskId, $position, $kind, $name)", {
        taskId,
        position,
        kind: a.kind,
        name: a.name,
      });
    });
  }

  async listTasks(filter: TaskFilter = {}): Promise<Task[]> {
    const where: string[] = [];
    const params: Row = {};
    if (filter.projectId) {
      where.push("t.project_id = $projectId");
      params.projectId = filter.projectId;
    }
    if (filter.status?.length) {
      where.push(`t.status IN (${filter.status.map((s, i) => ((params[`s${i}`] = s), `$s${i}`)).join(",")})`);
    }
    if (filter.assignee) {
      params.akind = filter.assignee.kind;
      if (filter.assignee.name) {
        params.aname = filter.assignee.name;
        where.push("EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.kind = $akind AND a.name = $aname COLLATE NOCASE)");
      } else {
        where.push("EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.kind = $akind)");
      }
    }
    if (filter.unassigned) where.push("NOT EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id)");
    if (filter.priority?.length) {
      where.push(`t.priority IN (${filter.priority.map((s, i) => ((params[`pr${i}`] = s), `$pr${i}`)).join(",")})`);
    }
    if (filter.q) {
      params.q = `%${filter.q}%`;
      where.push("(t.title LIKE $q OR t.body LIKE $q)");
    }
    const rows = this.all(
      `SELECT t.* FROM tasks t ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY CASE t.status ${TASK_LIST_ORDER.map((s, i) => `WHEN '${s}' THEN ${i}`).join(" ")} END,
                CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                t.deadline IS NULL, t.deadline, t.updated_at DESC`,
      params,
    );
    return this.toTasks(rows);
  }

  async getTask(id: string): Promise<Task | null> {
    return this.readTask(id);
  }

  private readTask(id: string): Task | null {
    const r = this.get("SELECT * FROM tasks WHERE id = $id", { id });
    return r ? this.toTasks([r])[0] : null;
  }

  async createTask(input: TaskCreate): Promise<Task> {
    const id = this.guard(() => this.tx(() => this.insertTask(input)));
    return (await this.getTask(id))!;
  }

  private insertTask(input: TaskCreate): string {
    this.requireProject(input.projectId);
    const id = newId("tsk");
    const ts = now();
    this.run(
      `INSERT INTO tasks (id, project_id, title, body, status, priority, deadline, category, effort, estimate_minutes, agent, created_at, updated_at)
       VALUES ($id, $projectId, $title, $body, $status, $priority, $deadline, $category, $effort, $estimate, $agent, $ts, $ts)`,
      {
        id,
        projectId: input.projectId,
        title: input.title,
        body: input.body ?? "",
        status: input.status ?? DEFAULT_TASK_STATUS,
        priority: input.priority ?? "medium",
        deadline: input.deadline ?? null,
        category: input.category || null,
        effort: input.effort ?? null,
        estimate: input.estimateMinutes ?? null,
        agent: input.agent || null,
        ts,
      },
    );
    this.writeAssignees(id, input.assignees ?? []);
    if (input.formerStatus) noteFormerStatus(this.db, id, input.formerStatus, readableDenylist());
    this.touchProject(input.projectId);
    return id;
  }

  async updateTask(id: string, input: TaskUpdate): Promise<Task | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.readTask(id);
        if (!cur) return null;
        if (input.projectId && input.projectId !== cur.projectId) this.requireProject(input.projectId);
        const { formerStatus, ...changes } = input;
        const next = { ...cur, ...stripUndefined(changes) };
        this.run(
          `UPDATE tasks SET project_id=$projectId, title=$title, body=$body, status=$status, priority=$priority,
             deadline=$deadline, category=$category, effort=$effort, estimate_minutes=$estimate, agent=$agent, updated_at=$ts WHERE id=$id`,
          {
            id,
            projectId: next.projectId,
            title: next.title,
            body: next.body,
            status: next.status,
            priority: next.priority,
            deadline: next.deadline ?? null,
            category: next.category || null,
            effort: next.effort,
            estimate: next.estimateMinutes,
            agent: next.agent || null,
            ts: laterThan(cur.updatedAt),
          },
        );
        if (input.assignees) this.writeAssignees(id, input.assignees);
        if (next.projectId !== cur.projectId) {
          // Attachments follow their task, keeping (project_id, task_id) consistent.
          this.run("UPDATE attachments SET project_id = $p WHERE task_id = $id", { p: next.projectId, id });
          this.touchProject(cur.projectId);
        }
        this.touchProject(next.projectId);
        const after = this.readTask(id)!;
        const moved = after.projectId !== cur.projectId ? { from: this.codenameOf(cur.projectId), to: this.codenameOf(after.projectId) } : undefined;
        const privacy = eventPrivacy();
        for (const line of describeTaskChanges(cur, after, moved, privacy.redact)) this.writeEvent(id, privacy.line(line));
        if (formerStatus) noteFormerStatus(this.db, id, formerStatus, readableDenylist());
        return after;
      }),
    );
  }

  private codenameOf(projectId: string): string {
    return this.readProject(projectId)?.codename ?? projectId;
  }

  async deleteTask(id: string): Promise<boolean> {
    return this.tx(() => this.run("DELETE FROM tasks WHERE id = $id", { id }).changes > 0);
  }

  // ---- tickets --------------------------------------------------------------

  private taskExists(id: string): boolean {
    return !!this.get("SELECT 1 AS x FROM tasks WHERE id = $id", { id });
  }

  /** A task's tickets are part of the task, so changing them is a new version of it. */
  private touchTask(id: string) {
    const r = this.get("SELECT project_id, updated_at FROM tasks WHERE id = $id", { id })!;
    this.run("UPDATE tasks SET updated_at = $ts WHERE id = $id", { id, ts: laterThan(String(r.updated_at)) });
    this.touchProject(String(r.project_id));
  }

  async listTickets(taskId: string): Promise<TaskTicket[] | null> {
    return this.taskExists(taskId) ? (this.ticketsFor([taskId]).get(taskId) ?? []) : null;
  }

  async addTicket(taskId: string, input: TicketCreate): Promise<TaskTicket | null> {
    const id = newId("tkt");
    return this.guard(() =>
      this.tx(() => {
        if (!this.taskExists(taskId)) return null;
        const { provider, key } = input;
        if (this.get("SELECT 1 AS x FROM task_tickets WHERE task_id = $taskId AND provider = $provider AND key = $key COLLATE NOCASE", { taskId, provider, key })) {
          throw new StorageError(`${key} is already linked to this task`, "conflict");
        }
        // Later than the task's other tickets, so "oldest link first" never ties.
        const last = this.get("SELECT MAX(created_at) AS at FROM task_tickets WHERE task_id = $taskId", { taskId })?.at;
        this.run(
          "INSERT INTO task_tickets (id, task_id, provider, key, url, title, created_at) VALUES ($id, $taskId, $provider, $key, $url, $title, $ts)",
          { id, taskId, provider, key, url: input.url ?? null, title: input.title || null, ts: laterThan(typeof last === "string" ? last : null) },
        );
        this.writeTicketEvent(taskId, "linked", input);
        this.touchTask(taskId);
        return this.toTicket(this.get("SELECT * FROM task_tickets WHERE id = $id", { id })!);
      }),
    );
  }

  async removeTicket(taskId: string, ticketId: string): Promise<boolean> {
    return this.tx(() => {
      const r = this.get("SELECT * FROM task_tickets WHERE id = $ticketId AND task_id = $taskId", { ticketId, taskId });
      if (!r) return false;
      this.run("DELETE FROM task_tickets WHERE id = $ticketId", { ticketId });
      this.writeTicketEvent(taskId, "unlinked", this.toTicket(r));
      this.touchTask(taskId);
      return true;
    });
  }

  // ---- AI sessions and pull requests ----------------------------------------

  /**
   * Insert one link of a task: refused when the task already has that URL, stamped later than its
   * others (so "oldest first" never ties), recorded as an event.
   */
  private addTaskUrl(table: "task_sessions" | "task_prs", id: string, taskId: string, url: string, fields: Row, event: (redact: (s: string) => string) => string): Row | null {
    return this.guard(() =>
      this.tx(() => {
        if (!this.taskExists(taskId)) return null;
        if (this.get(`SELECT 1 AS x FROM ${table} WHERE task_id = $taskId AND url = $url`, { taskId, url })) {
          throw new StorageError("That URL is already linked to this task", "conflict");
        }
        const last = this.get(`SELECT MAX(created_at) AS at FROM ${table} WHERE task_id = $taskId`, { taskId })?.at;
        const names = Object.keys(fields);
        this.run(`INSERT INTO ${table} (id, task_id, url, created_at, ${names.join(", ")}) VALUES ($id, $taskId, $url, $ts, ${names.map((n) => `$${n}`).join(", ")})`, {
          ...fields,
          id,
          taskId,
          url,
          ts: laterThan(typeof last === "string" ? last : null),
        });
        const privacy = eventPrivacy();
        this.writeEvent(taskId, privacy.line(event(privacy.redact)));
        this.touchTask(taskId);
        return this.get(`SELECT * FROM ${table} WHERE id = $id`, { id })!;
      }),
    );
  }

  private removeTaskUrl(table: "task_sessions" | "task_prs", id: string, taskId: string, event: (r: Row, redact: (s: string) => string) => string): boolean {
    return this.tx(() => {
      const r = this.get(`SELECT * FROM ${table} WHERE id = $id AND task_id = $taskId`, { id, taskId });
      if (!r) return false;
      this.run(`DELETE FROM ${table} WHERE id = $id`, { id });
      const privacy = eventPrivacy();
      this.writeEvent(taskId, privacy.line(event(r, privacy.redact)));
      this.touchTask(taskId);
      return true;
    });
  }

  async listSessions(taskId: string): Promise<TaskSession[] | null> {
    return this.taskExists(taskId) ? (this.sessionsFor([taskId]).get(taskId) ?? []) : null;
  }

  async addSession(taskId: string, input: SessionCreate): Promise<TaskSession | null> {
    const label = input.label || null;
    const r = this.addTaskUrl("task_sessions", newId("ses"), taskId, input.url, { label }, (redact) => sessionEvent("linked", { label }, redact));
    return r && this.toSession(r);
  }

  async removeSession(taskId: string, sessionId: string): Promise<boolean> {
    return this.removeTaskUrl("task_sessions", sessionId, taskId, (r, redact) => sessionEvent("unlinked", this.toSession(r), redact));
  }

  async listPrs(taskId: string): Promise<TaskPr[] | null> {
    return this.taskExists(taskId) ? (this.prsFor([taskId]).get(taskId) ?? []) : null;
  }

  async addPr(taskId: string, input: PrCreate): Promise<TaskPr | null> {
    const { provider, key, url } = input;
    const r = this.addTaskUrl("task_prs", newId("pr"), taskId, url, { provider, key, title: input.title || null }, (redact) => prEvent("linked", input, redact));
    return r && this.toPr(r);
  }

  async removePr(taskId: string, prId: string): Promise<boolean> {
    return this.removeTaskUrl("task_prs", prId, taskId, (r, redact) => prEvent("unlinked", this.toPr(r), redact));
  }

  // ---- subtasks -------------------------------------------------------------

  private readSubtasks(taskId: string): Subtask[] {
    return this.subtasksFor([taskId]).get(taskId) ?? [];
  }

  private numberSubtasks(list: Subtask[]) {
    list.forEach((s, i) => this.run("UPDATE task_subtasks SET position = $i WHERE id = $id AND position <> $i", { id: s.id, i }));
  }

  private writeSubtaskEvent(taskId: string, action: Parameters<typeof subtaskEvent>[0], titles: string[]) {
    const privacy = eventPrivacy();
    this.writeEvent(taskId, privacy.line(subtaskEvent(action, titles, privacy.redact)));
  }

  async listSubtasks(taskId: string): Promise<Subtask[] | null> {
    return this.taskExists(taskId) ? this.readSubtasks(taskId) : null;
  }

  async addSubtasks(taskId: string, items: SubtaskCreate[]): Promise<Subtask[] | null> {
    return this.guard(() =>
      this.tx(() => {
        if (!this.taskExists(taskId)) return null;
        const before = this.readSubtasks(taskId);
        if (before.length + items.length > MAX_SUBTASKS) throw new StorageError(`A task holds at most ${MAX_SUBTASKS} subtasks (this one has ${before.length})`, "invalid");
        if (!items.length) return [];
        this.numberSubtasks(before);
        const ts = now();
        const ids = items.map((s, i) => {
          const id = newId("sub");
          this.run("INSERT INTO task_subtasks (id, task_id, title, done, position, created_at, updated_at) VALUES ($id, $taskId, $title, $done, $position, $ts, $ts)", {
            id, taskId, title: s.title, done: s.done ? 1 : 0, position: before.length + i, ts,
          });
          return id;
        });
        this.writeSubtaskEvent(taskId, "added", items.map((s) => s.title));
        this.touchTask(taskId);
        return this.readSubtasks(taskId).filter((s) => ids.includes(s.id));
      }),
    );
  }

  async updateSubtask(taskId: string, subtaskId: string, input: SubtaskUpdate): Promise<Subtask | null> {
    return this.guard(() =>
      this.tx(() => {
        const list = this.readSubtasks(taskId);
        const cur = list.find((s) => s.id === subtaskId);
        if (!cur) return null;
        const { title = cur.title, done = cur.done, position = cur.position } = input;
        const moved = moveSubtask(list, subtaskId, position);
        const same = title === cur.title && done === cur.done && moved.every((s, i) => s.id === list[i].id);
        if (same) return cur; // ticking a ticked one is no news
        this.run("UPDATE task_subtasks SET title = $title, done = $done, updated_at = $ts WHERE id = $id", { id: subtaskId, title, done: done ? 1 : 0, ts: laterThan(cur.updatedAt) });
        this.numberSubtasks(moved);
        if (done !== cur.done) this.writeSubtaskEvent(taskId, done ? "done" : "reopened", [title]);
        this.touchTask(taskId);
        return this.readSubtasks(taskId).find((s) => s.id === subtaskId)!;
      }),
    );
  }

  async removeSubtask(taskId: string, subtaskId: string): Promise<boolean> {
    return this.tx(() => {
      const list = this.readSubtasks(taskId);
      const cur = list.find((s) => s.id === subtaskId);
      if (!cur) return false;
      this.run("DELETE FROM task_subtasks WHERE id = $id", { id: subtaskId });
      this.numberSubtasks(list.filter((s) => s !== cur));
      this.writeSubtaskEvent(taskId, "removed", [cur.title]);
      this.touchTask(taskId);
      return true;
    });
  }

  async reorderSubtasks(taskId: string, ids: string[]): Promise<Subtask[] | null> {
    return this.guard(() =>
      this.tx(() => {
        if (!this.taskExists(taskId)) return null;
        const list = this.readSubtasks(taskId);
        const byId = new Map(list.map((s) => [s.id, s]));
        if (ids.length !== list.length || new Set(ids).size !== ids.length || !ids.every((id) => byId.has(id))) {
          throw new StorageError(`"ids" must list each of the task's ${list.length} subtasks exactly once`, "invalid");
        }
        if (ids.every((id, i) => id === list[i].id)) return list;
        this.numberSubtasks(ids.map((id) => byId.get(id)!));
        this.touchTask(taskId);
        return this.readSubtasks(taskId);
      }),
    );
  }

  // ---- recurring items ------------------------------------------------------

  private toRecurring(r: Row): RecurringItem {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      notes: String(r.notes),
      cadence: r.cadence as RecurringItem["cadence"],
      weekdays: parseJson<number[]>(r.weekdays, []),
      monthDay: r.month_day == null ? null : Number(r.month_day),
      timeOfDay: r.time_of_day == null ? null : String(r.time_of_day),
      timezone: String(r.timezone),
      active: Number(r.active) === 1,
      scheduledSince: String(r.scheduled_since ?? r.created_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private toOccurrence(r: Row): RecurringOccurrence {
    return {
      id: String(r.id),
      recurringItemId: String(r.recurring_item_id),
      periodKey: String(r.period_key),
      status: r.status as RecurringOccurrence["status"],
      note: r.note == null ? null : String(r.note),
      actedAt: String(r.acted_at),
    };
  }

  /** Insert or replace an item's row (inside the caller's transaction); refuses a schedule that names no day. */
  private writeRecurring(i: RecurringItem) {
    const problem = scheduleProblem(i);
    if (problem) throw new StorageError(problem, "invalid");
    this.run(
      `INSERT INTO recurring_items (id, project_id, title, notes, cadence, weekdays, month_day, time_of_day, timezone, active, scheduled_since, created_at, updated_at)
       VALUES ($id, $p, $title, $notes, $cadence, $weekdays, $monthDay, $timeOfDay, $timezone, $active, $since, $c, $u)
       ON CONFLICT (id) DO UPDATE SET title=$title, notes=$notes, cadence=$cadence, weekdays=$weekdays, month_day=$monthDay,
         time_of_day=$timeOfDay, timezone=$timezone, active=$active, scheduled_since=$since, updated_at=$u`,
      {
        id: i.id, p: i.projectId, title: i.title, notes: i.notes, cadence: i.cadence, weekdays: JSON.stringify(i.weekdays), monthDay: i.monthDay,
        timeOfDay: i.timeOfDay, timezone: i.timezone, active: i.active ? 1 : 0, since: i.scheduledSince, c: i.createdAt, u: i.updatedAt,
      },
    );
  }

  async listRecurring(filter: { projectId?: string } = {}): Promise<RecurringItem[]> {
    return this.all(`SELECT * FROM recurring_items ${filter.projectId ? "WHERE project_id = $p" : ""} ORDER BY active DESC, title COLLATE NOCASE, id`, filter.projectId ? { p: filter.projectId } : {}).map((r) =>
      this.toRecurring(r),
    );
  }

  async getRecurring(id: string): Promise<RecurringItem | null> {
    return this.readRecurring(id);
  }

  private readRecurring(id: string): RecurringItem | null {
    const r = this.get("SELECT * FROM recurring_items WHERE id = $id", { id });
    return r ? this.toRecurring(r) : null;
  }

  async createRecurring(input: RecurringCreate): Promise<RecurringItem> {
    return this.guard(() =>
      this.tx(() => {
        this.requireProject(input.projectId);
        const id = newId("rec");
        const ts = now();
        this.writeRecurring({
          id,
          projectId: input.projectId,
          title: input.title,
          notes: input.notes ?? "",
          ...mergeSchedule(null, stripUndefined(input)),
          timeOfDay: input.timeOfDay ?? null,
          timezone: input.timezone ?? DEFAULT_TIMEZONE,
          active: input.active ?? true,
          scheduledSince: ts,
          createdAt: ts,
          updatedAt: ts,
        });
        this.touchProject(input.projectId);
        return this.readRecurring(id)!;
      }),
    );
  }

  async updateRecurring(id: string, input: RecurringUpdate): Promise<RecurringItem | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.readRecurring(id);
        if (!cur) return null;
        const changes = stripUndefined(input);
        const next = { ...cur, ...changes, ...mergeSchedule(cur, changes), updatedAt: laterThan(cur.updatedAt) };
        if (restartsSchedule(cur, next)) next.scheduledSince = now();
        this.writeRecurring(next);
        this.touchProject(cur.projectId);
        return this.readRecurring(id);
      }),
    );
  }

  async deleteRecurring(id: string): Promise<boolean> {
    return this.tx(() => {
      const cur = this.readRecurring(id);
      if (!cur) return false;
      this.run("DELETE FROM recurring_items WHERE id = $id", { id });
      this.touchProject(cur.projectId);
      return true;
    });
  }

  async listOccurrences(filter: { recurringItemId?: string; projectId?: string; since?: string } = {}): Promise<RecurringOccurrence[]> {
    const where: string[] = [];
    const params: Row = {};
    const add = (sql: string, name: string, value: string | undefined) => {
      if (value === undefined) return;
      where.push(sql);
      params[name] = value;
    };
    add("recurring_item_id = $item", "item", filter.recurringItemId);
    add("recurring_item_id IN (SELECT id FROM recurring_items WHERE project_id = $project)", "project", filter.projectId);
    add("period_key >= $since", "since", filter.since);
    return this.all(`SELECT * FROM recurring_occurrences ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY period_key DESC, id`, params).map((r) => this.toOccurrence(r));
  }

  async markOccurrence(itemId: string, input: OccurrenceMark): Promise<{ occurrence: RecurringOccurrence; created: boolean } | null> {
    return this.guard(() =>
      this.tx(() => {
        const item = this.readRecurring(itemId);
        if (!item) return null;
        const at = { itemId, periodKey: input.periodKey };
        const row = () => this.get("SELECT * FROM recurring_occurrences WHERE recurring_item_id = $itemId AND period_key = $periodKey", at);
        const created = !row();
        // A recorded day can still be corrected after the schedule moved away from it.
        if (created && !isScheduledOn(item, input.periodKey)) throw new StorageError(`This item isn't scheduled on ${input.periodKey}`, "invalid");
        this.run(
          `INSERT INTO recurring_occurrences (id, recurring_item_id, period_key, status, note, acted_at) VALUES ($id, $itemId, $periodKey, $status, $note, $ts)
           ON CONFLICT (recurring_item_id, period_key) DO UPDATE SET status = $status, note = $note, acted_at = $ts`,
          { ...at, id: newId("occ"), status: input.status, note: input.note || null, ts: now() },
        );
        this.touchProject(item.projectId);
        return { occurrence: this.toOccurrence(row()!), created };
      }),
    );
  }

  async clearOccurrence(itemId: string, periodKey: string): Promise<boolean> {
    return this.tx(() => {
      const item = this.readRecurring(itemId);
      if (!item || !this.run("DELETE FROM recurring_occurrences WHERE recurring_item_id = $itemId AND period_key = $periodKey", { itemId, periodKey }).changes) return false;
      this.touchProject(item.projectId);
      return true;
    });
  }

  // ---- history --------------------------------------------------------------

  private toHistory(r: Row): TaskHistoryEntry {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      kind: r.kind as HistoryKind,
      body: String(r.body),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      deletedAt: r.deleted_at == null ? null : String(r.deleted_at),
    };
  }

  /** Append an entry (inside the caller's transaction), stamped later than the task's last one. */
  private writeHistory(taskId: string, kind: HistoryKind, body: string): string {
    return insertHistory(this.db, taskId, kind, body);
  }

  /** Record an event; null: even its generic wording is protected, so nothing is recorded. */
  private writeEvent(taskId: string, line: string | null) {
    if (line !== null) this.writeHistory(taskId, "event", line);
  }

  private writeTicketEvent(taskId: string, action: "linked" | "unlinked", t: { provider: string; key: string }) {
    const privacy = eventPrivacy();
    this.writeEvent(taskId, privacy.line(ticketEvent(action, t, privacy.redact)));
  }

  private readHistory(taskId: string, id: string): TaskHistoryEntry | null {
    const r = this.get("SELECT * FROM task_history WHERE id = $id AND task_id = $taskId", { id, taskId });
    return r ? this.toHistory(r) : null;
  }

  async listHistory(taskId: string, filter: HistoryFilter = {}): Promise<TaskHistoryEntry[] | null> {
    if (!this.taskExists(taskId)) return null;
    const where = ["task_id = $taskId"];
    const params: Row = { taskId };
    if (!filter.includeDeleted) where.push("deleted_at IS NULL");
    if (filter.kind?.length) where.push(`kind IN (${filter.kind.map((k, i) => ((params[`k${i}`] = k), `$k${i}`)).join(",")})`);
    params.limit = filter.limit ?? -1; // SQLite: a negative LIMIT is no limit
    return this.all(`SELECT * FROM task_history WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id LIMIT $limit`, params).map((r) => this.toHistory(r));
  }

  async historySummary(taskId: string): Promise<HistorySummary | null> {
    const blockers = await this.listHistory(taskId, { kind: ["blocker"] });
    if (!blockers) return null;
    const [row] = this.all("SELECT COUNT(*) AS n FROM task_history WHERE task_id = $taskId AND deleted_at IS NULL", { taskId });
    return { entries: Number(row.n), blockers };
  }

  async addHistory(taskId: string, input: HistoryCreate): Promise<TaskHistoryEntry | null> {
    return this.guard(() =>
      this.tx(() => (this.taskExists(taskId) ? this.readHistory(taskId, this.writeHistory(taskId, input.kind ?? "comment", input.body)) : null)),
    );
  }

  /** The live entry to change, or null; refuses the entries Friday recorded itself. */
  private editableHistory(taskId: string, entryId: string): TaskHistoryEntry | null {
    const cur = this.readHistory(taskId, entryId);
    if (!cur || cur.deletedAt) return null;
    if (cur.kind === "event") throw new StorageError("Event entries are recorded by Friday and can't be changed", "invalid");
    return cur;
  }

  async updateHistory(taskId: string, entryId: string, input: HistoryUpdate): Promise<TaskHistoryEntry | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.editableHistory(taskId, entryId);
        if (!cur) return null;
        this.run("UPDATE task_history SET kind = $kind, body = $body, updated_at = $ts WHERE id = $id", {
          id: entryId,
          kind: input.kind ?? cur.kind,
          body: input.body ?? cur.body,
          ts: laterThan(cur.updatedAt),
        });
        return this.readHistory(taskId, entryId);
      }),
    );
  }

  async deleteHistory(taskId: string, entryId: string): Promise<boolean> {
    return this.tx(() => {
      // An entry that holds a name now on the denylist loses its text for good, even an event or an
      // already deleted entry: otherwise nothing could remove the name.
      const stored = this.readHistory(taskId, entryId);
      if (stored && holdsProtectedName(stored.body)) {
        const ts = laterThan(stored.updatedAt);
        this.run("UPDATE task_history SET body = $body, deleted_at = $deleted, updated_at = $ts WHERE id = $id", {
          id: entryId,
          body: holdsProtectedName(PROTECTED_NAME) ? "-" : PROTECTED_NAME,
          deleted: stored.kind === "event" ? stored.deletedAt : (stored.deletedAt ?? ts),
          ts,
        });
        return true;
      }
      const cur = this.editableHistory(taskId, entryId);
      if (!cur) return false;
      const ts = laterThan(cur.updatedAt);
      this.run("UPDATE task_history SET deleted_at = $ts, updated_at = $ts WHERE id = $id", { id: entryId, ts });
      return true;
    });
  }

  // ---- notes ----------------------------------------------------------------

  private toNote(r: Row): Note {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      body: String(r.body),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listNotes(filter: { projectId?: string } = {}): Promise<Note[]> {
    const rows = filter.projectId
      ? this.all("SELECT * FROM notes WHERE project_id = $p ORDER BY updated_at DESC", { p: filter.projectId })
      : this.all("SELECT * FROM notes ORDER BY updated_at DESC");
    return rows.map((r) => this.toNote(r));
  }

  async getNote(id: string): Promise<Note | null> {
    return this.readNote(id);
  }

  private readNote(id: string): Note | null {
    const r = this.get("SELECT * FROM notes WHERE id = $id", { id });
    return r ? this.toNote(r) : null;
  }

  async createNote(input: NoteCreate): Promise<Note> {
    const id = this.guard(() => this.tx(() => this.insertNote(input)));
    return (await this.getNote(id))!;
  }

  private insertNote(input: NoteCreate): string {
    const id = newId("note");
    const ts = now();
    // The insert and the project touch together: a touch refused (the project's stamp at the
    // year-9999 ceiling) rolls the insert back — no orphan note for a retry to duplicate.
    this.requireProject(input.projectId);
    this.run(
      "INSERT INTO notes (id, project_id, title, body, created_at, updated_at) VALUES ($id, $p, $title, $body, $ts, $ts)",
      { id, p: input.projectId, title: input.title, body: input.body ?? "", ts },
    );
    this.touchProject(input.projectId);
    return id;
  }

  async updateNote(id: string, input: NoteUpdate): Promise<Note | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.readNote(id);
        if (!cur) return null;
        const next = { ...cur, ...stripUndefined(input) };
        this.run("UPDATE notes SET title=$title, body=$body, updated_at=$ts WHERE id=$id", {
          id,
          title: next.title,
          body: next.body,
          ts: laterThan(cur.updatedAt),
        });
        this.touchProject(cur.projectId);
        return this.readNote(id);
      }),
    );
  }

  async deleteNote(id: string): Promise<boolean> {
    return this.tx(() => this.run("DELETE FROM notes WHERE id = $id", { id }).changes > 0);
  }

  // ---- decisions ------------------------------------------------------------

  private toDecision(r: Row): Decision {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      status: r.status as Decision["status"],
      context: String(r.context),
      decision: String(r.decision),
      consequences: String(r.consequences),
      decidedAt: r.decided_at == null ? null : String(r.decided_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listDecisions(filter: { projectId?: string } = {}): Promise<Decision[]> {
    const order = "ORDER BY COALESCE(decided_at, created_at) DESC";
    const rows = filter.projectId
      ? this.all(`SELECT * FROM decisions WHERE project_id = $p ${order}`, { p: filter.projectId })
      : this.all(`SELECT * FROM decisions ${order}`);
    return rows.map((r) => this.toDecision(r));
  }

  async getDecision(id: string): Promise<Decision | null> {
    return this.readDecision(id);
  }

  private readDecision(id: string): Decision | null {
    const r = this.get("SELECT * FROM decisions WHERE id = $id", { id });
    return r ? this.toDecision(r) : null;
  }

  async createDecision(input: DecisionCreate): Promise<Decision> {
    const id = this.guard(() => this.tx(() => this.insertDecision(input)));
    return (await this.getDecision(id))!;
  }

  private insertDecision(input: DecisionCreate): string {
    const id = newId("dec");
    const ts = now();
    const status = input.status ?? "accepted";
    this.requireProject(input.projectId);
    this.run(
      `INSERT INTO decisions (id, project_id, title, status, context, decision, consequences, decided_at, created_at, updated_at)
       VALUES ($id, $p, $title, $status, $context, $decision, $consequences, $decidedAt, $ts, $ts)`,
      {
        id,
        p: input.projectId,
        title: input.title,
        status,
        context: input.context ?? "",
        decision: input.decision ?? "",
        consequences: input.consequences ?? "",
        decidedAt: input.decidedAt ?? (status === "accepted" ? ts : null),
        ts,
      },
    );
    this.touchProject(input.projectId); // with the insert (see createNote)
    return id;
  }

  async updateDecision(id: string, input: DecisionUpdate): Promise<Decision | null> {
    return this.guard(() =>
      this.tx(() => {
        const cur = this.readDecision(id);
        if (!cur) return null;
        const next = { ...cur, ...stripUndefined(input) };
        if (input.status === "accepted" && !cur.decidedAt && input.decidedAt === undefined) next.decidedAt = now();
        this.run(
          `UPDATE decisions SET title=$title, status=$status, context=$context, decision=$decision,
             consequences=$consequences, decided_at=$decidedAt, updated_at=$ts WHERE id=$id`,
          {
            id,
            title: next.title,
            status: next.status,
            context: next.context,
            decision: next.decision,
            consequences: next.consequences,
            decidedAt: next.decidedAt ?? null,
            ts: laterThan(cur.updatedAt),
          },
        );
        this.touchProject(cur.projectId);
        return this.readDecision(id);
      }),
    );
  }

  async deleteDecision(id: string): Promise<boolean> {
    return this.tx(() => this.run("DELETE FROM decisions WHERE id = $id", { id }).changes > 0);
  }

  // ---- links ----------------------------------------------------------------

  private toLink(r: Row): ProjectLink {
    return {
      id: String(r.id),
      fromProjectId: String(r.from_project_id),
      toProjectId: String(r.to_project_id),
      kind: r.kind as ProjectLink["kind"],
      note: String(r.note),
      createdAt: String(r.created_at),
    };
  }

  async listLinks(filter: { projectId?: string } = {}): Promise<ProjectLink[]> {
    const rows = filter.projectId
      ? this.all("SELECT * FROM project_links WHERE from_project_id = $p OR to_project_id = $p ORDER BY created_at DESC", {
          p: filter.projectId,
        })
      : this.all("SELECT * FROM project_links ORDER BY created_at DESC");
    return rows.map((r) => this.toLink(r));
  }

  async getLink(id: string): Promise<ProjectLink | null> {
    const r = this.get("SELECT * FROM project_links WHERE id = $id", { id });
    return r ? this.toLink(r) : null;
  }

  async createLink(input: LinkCreate): Promise<ProjectLink> {
    const id = this.guard(() => this.tx(() => this.insertLink(input)));
    return (await this.getLink(id))!;
  }

  private insertLink(input: LinkCreate): string {
    if (input.fromProjectId === input.toProjectId) throw new StorageError("A project cannot link to itself", "invalid");
    const id = newId("lnk");
    this.requireProject(input.fromProjectId);
    this.requireProject(input.toProjectId);
    const kind = input.kind ?? "relates_to";
    // Same pair, same kind — or, for a symmetric kind, the same pair the other way round.
    const dup = this.get(
      `SELECT id FROM project_links WHERE kind = $kind AND ((from_project_id = $f AND to_project_id = $t)${
        SYMMETRIC_LINK_KINDS.has(kind) ? " OR (from_project_id = $t AND to_project_id = $f)" : ""
      })`,
      { kind, f: input.fromProjectId, t: input.toProjectId },
    );
    if (dup) throw new StorageError(`These projects are already linked (${kind.replace(/_/g, " ")})`, "conflict");
    this.run(
      "INSERT INTO project_links (id, from_project_id, to_project_id, kind, note, created_at) VALUES ($id, $f, $t, $kind, $note, $ts)",
      { id, f: input.fromProjectId, t: input.toProjectId, kind: input.kind ?? "relates_to", note: input.note ?? "", ts: now() },
    );
    return id;
  }

  async deleteLink(id: string): Promise<boolean> {
    return this.tx(() => this.run("DELETE FROM project_links WHERE id = $id", { id }).changes > 0);
  }

  // ---- attachments ----------------------------------------------------------

  private blobPath(id: string) {
    // ids are generated server-side from base64url; still refuse anything path-like.
    if (!/^att_[A-Za-z0-9_-]+$/.test(id)) throw new StorageError("Invalid attachment id", "invalid");
    return path.join(this.attachmentsDir, id);
  }

  private removeBlob(id: string) {
    try {
      fs.rmSync(this.blobPath(id), { force: true });
    } catch {
      /* best effort */
    }
  }

  private toAttachment(r: Row): Attachment {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      taskId: r.task_id == null ? null : String(r.task_id),
      // Rows written before filenames were constrained are shown/exported in the safe form.
      filename: isSafeFilename(String(r.filename)) ? String(r.filename) : toSafeFilename(String(r.filename)),
      mimeType: String(r.mime_type),
      size: Number(r.size),
      sha256: String(r.sha256),
      createdAt: String(r.created_at),
    };
  }

  async listAttachments(filter: { projectId?: string; taskId?: string } = {}): Promise<Attachment[]> {
    const where: string[] = [];
    const params: Row = {};
    if (filter.projectId) {
      where.push("project_id = $p");
      params.p = filter.projectId;
    }
    if (filter.taskId) {
      where.push("task_id = $t");
      params.t = filter.taskId;
    }
    const rows = this.all(`SELECT * FROM attachments ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC`, params);
    return rows.map((r) => this.toAttachment(r));
  }

  async getAttachment(id: string): Promise<Attachment | null> {
    const r = this.get("SELECT * FROM attachments WHERE id = $id", { id });
    return r ? this.toAttachment(r) : null;
  }

  async readAttachment(id: string, opts: { maxBytes?: number } = {}) {
    const meta = await this.getAttachment(id);
    if (!meta) return null;
    try {
      const file = this.blobPath(id);
      const max = opts.maxBytes;
      if (max === undefined || max >= meta.size) return { meta, data: new Uint8Array(fs.readFileSync(file)) };
      // A bounded preview reads only its prefix: a 50 MB log never comes off disk whole.
      const fd = fs.openSync(file, "r");
      try {
        const buf = new Uint8Array(Math.max(0, max));
        const n = fs.readSync(fd, buf, 0, buf.byteLength, 0);
        return { meta, data: buf.subarray(0, n) };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  }

  async createAttachment(input: AttachmentCreate): Promise<Attachment> {
    this.requireProject(input.projectId);
    if (input.taskId) {
      const task = await this.getTask(input.taskId);
      if (!task) throw new StorageError(`Task ${input.taskId} not found`, "invalid");
      if (task.projectId !== input.projectId) throw new StorageError("Task belongs to a different project", "invalid");
    }
    const id = newId("att");
    const filename = toSafeFilename(input.filename);
    const sha256 = createHash("sha256").update(input.data).digest("hex");
    const target = this.blobPath(id);
    fs.writeFileSync(target, input.data, { mode: 0o600 });
    try {
      this.guard(() =>
        this.tx(() => {
          this.run(
            `INSERT INTO attachments (id, project_id, task_id, filename, mime_type, size, sha256, created_at)
             VALUES ($id, $p, $t, $filename, $mime, $size, $sha, $ts)`,
            {
              id,
              p: input.projectId,
              t: input.taskId ?? null,
              filename,
              mime: input.mimeType || "application/octet-stream",
              size: input.data.byteLength,
              sha: sha256,
              ts: now(),
            },
          );
          this.touchProject(input.projectId); // with the insert: a refused touch leaves no row
        }),
      );
    } catch (err) {
      this.removeBlob(id);
      throw err;
    }
    return (await this.getAttachment(id))!;
  }

  async deleteAttachment(id: string): Promise<boolean> {
    const ok = this.tx(() => this.run("DELETE FROM attachments WHERE id = $id", { id }).changes > 0);
    if (ok) this.removeBlob(id);
    return ok;
  }

  // ---- backup / restore -----------------------------------------------------

  /** All of it or nothing: every text is checked against the denylist under the same transaction. */
  async createSample(sample: SampleWorkspace): Promise<Project[]> {
    const ids = this.guard(() =>
      this.tx(() => {
        assertAllowedByDenylist(sample);
        const projects = sample.projects.map((p) => this.insertProject(p)); // checks derived codenames
        for (const { project, ...t } of sample.tasks) this.insertTask({ ...t, projectId: projects[project] });
        for (const { project, ...n } of sample.notes) this.insertNote({ ...n, projectId: projects[project] });
        for (const { project, ...d } of sample.decisions) this.insertDecision({ ...d, projectId: projects[project] });
        for (const { from, to, ...l } of sample.links) this.insertLink({ ...l, fromProjectId: projects[from], toProjectId: projects[to] });
        return projects;
      }),
    );
    return ids.map((id) => this.readProject(id)!);
  }

  async countDetails(): Promise<Record<OptionalCollection, number>> {
    const r = this.get(`SELECT ${OPTIONAL_COLLECTIONS.map((c) => `(SELECT COUNT(*) FROM ${DETAIL_TABLES[c]}) AS ${c}`).join(", ")}`)!;
    return Object.fromEntries(OPTIONAL_COLLECTIONS.map((c) => [c, Number(r[c])])) as Record<OptionalCollection, number>;
  }

  async isEmpty(): Promise<boolean> {
    return !this.get("SELECT 1 AS x FROM projects LIMIT 1");
  }

  async exportWorkspace(appVersion: string): Promise<WorkspaceSnapshot> {
    // One read transaction so the snapshot is internally consistent.
    this.db.exec("BEGIN");
    try {
      return this.snapshot(appVersion);
    } finally {
      this.db.exec("COMMIT");
    }
  }

  /** Every record, as a backup holds it (inside the caller's transaction). */
  private snapshot(appVersion: string): WorkspaceSnapshot {
    const { user_version } = this.get("PRAGMA user_version") as { user_version: number };
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: now(),
      app: { name: "friday", version: appVersion, schemaVersion: Number(user_version) },
      projects: this.all("SELECT * FROM projects ORDER BY created_at, id").map((r) => this.toProject(r)),
      // Tickets, sessions, pull requests and subtasks have their own collections.
      tasks: this.toTasks(this.all("SELECT * FROM tasks ORDER BY created_at, id")).map(({ tickets: _t, sessions: _s, prs: _p, subtasks: _c, ...t }) => t),
      notes: this.all("SELECT * FROM notes ORDER BY created_at, id").map((r) => this.toNote(r)),
      decisions: this.all("SELECT * FROM decisions ORDER BY created_at, id").map((r) => this.toDecision(r)),
      links: this.all("SELECT * FROM project_links ORDER BY created_at, id").map((r) => this.toLink(r)),
      attachments: this.all("SELECT * FROM attachments ORDER BY created_at, id").map((r) => this.toAttachment(r)),
      tickets: this.all("SELECT * FROM task_tickets ORDER BY created_at, id").map((r) => this.toTicket(r)),
      history: this.all("SELECT * FROM task_history ORDER BY created_at, id").map((r) => this.toHistory(r)),
      sessions: this.all("SELECT * FROM task_sessions ORDER BY created_at, id").map((r) => this.toSession(r)),
      prs: this.all("SELECT * FROM task_prs ORDER BY created_at, id").map((r) => this.toPr(r)),
      recurringItems: this.all("SELECT * FROM recurring_items ORDER BY created_at, id").map((r) => this.toRecurring(r)),
      recurringOccurrences: this.all("SELECT * FROM recurring_occurrences ORDER BY period_key, id").map((r) => this.toOccurrence(r)),
      subtasks: this.all("SELECT * FROM task_subtasks ORDER BY task_id, position, created_at, id").map((r) => this.toSubtask(r)),
    };
  }

  /** "dev:ino" of an attachment's file, or null when it doesn't exist. */
  private fileIdentity(id: string): string | null {
    try {
      const st = fs.statSync(this.blobPath(id), { bigint: true });
      return `${st.dev}:${st.ino}`;
    } catch {
      return null;
    }
  }

  /**
   * The end of a restore, before it commits. The workspace can hold more than the backup did (a
   * note per older status, derived codenames), and one that can't be backed up again is refused.
   */
  private requireExportable(maxBytes?: number) {
    const { n } = this.get("SELECT COUNT(*) AS n FROM task_history") as { n: number };
    if (n > MAX_HISTORY_ROWS) {
      throw new BackupValidationError([`history would have ${n} rows once older task statuses are translated (limit ${MAX_HISTORY_ROWS})`]);
    }
    if (maxBytes === undefined) return;
    const out = serializeBackup(this.snapshot(APP_VERSION), maxBytes);
    if (out.ok) return;
    const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    throw new StorageError(
      `Restored, this workspace would need a backup of ${out.bytes === null ? "more than can be serialized" : mb(out.bytes)}, over this server's limit of ${mb(maxBytes)}, ` +
        `so nothing was restored. Raise FRIDAY_MAX_BACKUP_MB, then restore again.`,
      "too_large",
    );
  }

  private blobMatches(id: string, sha256: string, size: number): string | null {
    let data: Buffer;
    try {
      data = fs.readFileSync(this.blobPath(id));
    } catch {
      return "file not found in attachments directory";
    }
    if (data.byteLength !== size) return "file size differs";
    if (createHash("sha256").update(data).digest("hex") !== sha256) return "file checksum differs";
    return null;
  }

  async importWorkspace(snap: WorkspaceSnapshot, opts: { replace?: boolean; maxBytes?: number } = {}): Promise<ImportReport> {
    // Filesystem checks first (no DB state involved)…
    const skippedAttachments: ImportReport["skippedAttachments"] = [];
    const keepAttachments = snap.attachments.filter((a) => {
      const reason = this.blobMatches(a.id, a.sha256, a.size);
      if (reason) skippedAttachments.push({ id: a.id, filename: a.filename, reason });
      return !reason;
    });

    // …then decide and write under ONE write transaction (BEGIN IMMEDIATE), with no await in
    // between, so a concurrent write can't slip in after the emptiness check.
    let empty = true;
    let previousBlobs: string[] = [];
    this.guard(() =>
      this.tx(() => {
        empty = !this.get("SELECT 1 AS x FROM projects LIMIT 1");
        if (!empty && !opts.replace) {
          throw new StorageError("Workspace is not empty; pass replace to overwrite it", "conflict");
        }
        previousBlobs = empty ? [] : this.all("SELECT id FROM attachments").map((r) => String(r.id));
        const prevEpoch = Number((this.get("SELECT value FROM meta WHERE key = 'epoch'") as { value: string } | undefined)?.value ?? 0);
        this.run("UPDATE meta SET value = $e WHERE key = 'epoch'", { e: String(Math.max(Date.now(), prevEpoch + 1)) });
        if (!empty) {
          // Children first is unnecessary with cascades, but explicit is clearer.
          for (const t of [...Object.values(DETAIL_TABLES).reverse(), "task_assignees", "attachments", "project_links", "decisions", "notes", "tasks", "projects"]) {
            this.db.exec(`DELETE FROM ${t}`);
          }
        }
        // Backups from before codenames: derive one, never one that the backup itself assigns.
        const codenames = new Set(snap.projects.map((p) => p.codename).filter((c) => c !== undefined));
        for (const p of snap.projects) {
          const codename = p.codename ?? this.derivedCodename(p.name, (c) => codenames.has(c));
          codenames.add(codename);
          this.run(
            `INSERT INTO projects (id, codename, name, description, status, metadata, view_mode, created_at, updated_at)
             VALUES ($id, $codename, $name, $description, $status, $metadata, $view, $c, $u)`,
            { id: p.id, codename, name: p.name, description: p.description, status: p.status, metadata: JSON.stringify(p.metadata), view: p.viewMode ?? "list", c: p.createdAt, u: p.updatedAt },
          );
        }
        // Backups from before the six statuses hold old ones.
        const former: [string, FormerStatus][] = [];
        for (const t of snap.tasks) {
          const status = parseTaskStatus(t.status);
          if (!status) throw new StorageError(`Task ${t.id} has an unknown status`, "invalid");
          if (status.former) former.push([t.id, status.former]);
          this.run(
            `INSERT INTO tasks (id, project_id, title, body, status, priority, deadline, category, effort, estimate_minutes, agent, created_at, updated_at)
             VALUES ($id, $p, $title, $body, $status, $priority, $deadline, $category, $effort, $estimate, $agent, $c, $u)`,
            {
              id: t.id, p: t.projectId, title: t.title, body: t.body, status: status.status, priority: t.priority, deadline: t.deadline,
              category: t.category ?? null, effort: t.effort ?? null, estimate: t.estimateMinutes ?? null, agent: t.agent ?? null, c: t.createdAt, u: t.updatedAt,
            },
          );
          this.writeAssignees(t.id, t.assignees);
        }
        for (const t of snap.tickets ?? []) {
          this.run(
            "INSERT INTO task_tickets (id, task_id, provider, key, url, title, created_at) VALUES ($id, $t, $provider, $key, $url, $title, $c)",
            { id: t.id, t: t.taskId, provider: t.provider, key: t.key, url: t.url && spellOutHost(t.url), title: t.title, c: t.createdAt },
          );
        }
        for (const s of snap.sessions ?? []) {
          this.run("INSERT INTO task_sessions (id, task_id, url, label, created_at) VALUES ($id, $t, $url, $label, $c)", { id: s.id, t: s.taskId, url: s.url, label: s.label, c: s.createdAt });
        }
        for (const p of snap.prs ?? []) {
          this.run(
            "INSERT INTO task_prs (id, task_id, provider, key, url, title, created_at) VALUES ($id, $t, $provider, $key, $url, $title, $c)",
            { id: p.id, t: p.taskId, provider: p.provider, key: p.key, url: p.url, title: p.title, c: p.createdAt },
          );
        }
        for (const s of snap.subtasks ?? []) {
          this.run(
            "INSERT INTO task_subtasks (id, task_id, title, done, position, created_at, updated_at) VALUES ($id, $t, $title, $done, $position, $c, $u)",
            { id: s.id, t: s.taskId, title: s.title, done: s.done ? 1 : 0, position: s.position, c: s.createdAt, u: s.updatedAt },
          );
        }
        for (const i of snap.recurringItems ?? []) this.writeRecurring({ ...i, scheduledSince: i.scheduledSince ?? i.createdAt });
        for (const o of snap.recurringOccurrences ?? []) {
          this.run(
            "INSERT INTO recurring_occurrences (id, recurring_item_id, period_key, status, note, acted_at) VALUES ($id, $i, $k, $status, $note, $at)",
            { id: o.id, i: o.recurringItemId, k: o.periodKey, status: o.status, note: o.note, at: o.actedAt },
          );
        }
        for (const h of snap.history ?? []) {
          this.run(
            "INSERT INTO task_history (id, task_id, kind, body, created_at, updated_at, deleted_at) VALUES ($id, $t, $kind, $body, $c, $u, $d)",
            { id: h.id, t: h.taskId, kind: h.kind, body: h.body, c: h.createdAt, u: h.updatedAt, d: h.deletedAt },
          );
        }
        if (former.length) {
          const denied = readableDenylist();
          for (const [id, status] of former) noteFormerStatus(this.db, id, status, denied);
        }
        for (const n of snap.notes) {
          this.run(
            "INSERT INTO notes (id, project_id, title, body, created_at, updated_at) VALUES ($id, $p, $title, $body, $c, $u)",
            { id: n.id, p: n.projectId, title: n.title, body: n.body, c: n.createdAt, u: n.updatedAt },
          );
        }
        for (const d of snap.decisions) {
          this.run(
            `INSERT INTO decisions (id, project_id, title, status, context, decision, consequences, decided_at, created_at, updated_at)
             VALUES ($id, $p, $title, $status, $context, $decision, $consequences, $decidedAt, $c, $u)`,
            { id: d.id, p: d.projectId, title: d.title, status: d.status, context: d.context, decision: d.decision, consequences: d.consequences, decidedAt: d.decidedAt, c: d.createdAt, u: d.updatedAt },
          );
        }
        for (const l of snap.links) {
          this.run(
            "INSERT INTO project_links (id, from_project_id, to_project_id, kind, note, created_at) VALUES ($id, $f, $t, $kind, $note, $c)",
            { id: l.id, f: l.fromProjectId, t: l.toProjectId, kind: l.kind, note: l.note, c: l.createdAt },
          );
        }
        for (const a of keepAttachments) {
          this.run(
            `INSERT INTO attachments (id, project_id, task_id, filename, mime_type, size, sha256, created_at)
             VALUES ($id, $p, $t, $filename, $mime, $size, $sha, $c)`,
            { id: a.id, p: a.projectId, t: a.taskId, filename: a.filename, mime: a.mimeType, size: a.size, sha: a.sha256, c: a.createdAt },
          );
        }
        this.requireExportable(opts.maxBytes);
      }),
    );

    // Replace mode: drop files that no longer belong to any attachment row. Compare by file
    // identity (device + inode), not id string: on a case-insensitive filesystem a restored id
    // that differs only by case IS the old file, and deleting "the old one" would delete it.
    const keptIds = new Set(keepAttachments.map((a) => a.id));
    const keptFiles = new Set(keepAttachments.map((a) => this.fileIdentity(a.id)).filter((k): k is string => k !== null));
    for (const id of previousBlobs) {
      if (keptIds.has(id)) continue;
      const identity = this.fileIdentity(id);
      if (identity !== null && keptFiles.has(identity)) continue;
      this.removeBlob(id);
    }

    return {
      mode: empty ? "empty" : "replace",
      imported: {
        projects: snap.projects.length,
        tasks: snap.tasks.length,
        notes: snap.notes.length,
        decisions: snap.decisions.length,
        links: snap.links.length,
        attachments: keepAttachments.length,
        ...Object.fromEntries(OPTIONAL_COLLECTIONS.flatMap((c) => (snap[c]?.length ? [[c, snap[c].length]] : []))),
      },
      skippedAttachments,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  // ---- aggregate ------------------------------------------------------------

  async getProjectContext(id: string): Promise<ProjectContext | null> {
    const project = await this.getProject(id);
    if (!project) return null;
    const [tasks, notes, decisions, links, attachments, recurring, all] = await Promise.all([
      this.listTasks({ projectId: id }),
      this.listNotes({ projectId: id }),
      this.listDecisions({ projectId: id }),
      this.listLinks({ projectId: id }),
      this.listAttachments({ projectId: id }),
      this.listRecurring({ projectId: id }),
      this.listProjects(),
    ]);
    const byId = new Map(all.map((p) => [p.id, p]));
    return {
      project,
      tasks,
      notes,
      decisions,
      attachments,
      recurring,
      links: {
        outgoing: links.filter((l) => l.fromProjectId === id).map((l) => ({ ...l, project: byId.get(l.toProjectId) ?? null })),
        incoming: links.filter((l) => l.toProjectId === id).map((l) => ({ ...l, project: byId.get(l.fromProjectId) ?? null })),
      },
    };
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
