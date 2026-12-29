// M8 — six fixed task statuses: the migration from the old five, older names as aliases, legacy
// backups, and the wording everywhere they show.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";

import { validateBackup } from "../src/lib/backup.ts";
import { compareTasks } from "../src/lib/client-store.ts";
import { protectedInBackup } from "../src/lib/denylist.ts";
import { filtersFromParams } from "../src/lib/filters.ts";
import type { Task, TaskHistoryEntry } from "../src/lib/storage/types.ts";
import { DEFAULT_TASK_STATUS, isFinished, parseTaskStatus, TASK_LIST_ORDER, TASK_STATUS_INFO, TASK_STATUSES, toggledStatus } from "../src/lib/task-status.mjs";
import { isolateWorkspace, tempStore, type TempStore } from "./helpers.ts";

const SIX = ["backlog", "pending", "ongoing", "reviewing", "testing", "completed"];
const OLD = { todo: "pending", in_progress: "ongoing", done: "completed", blocked: "ongoing", cancelled: "backlog" } as const;
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function call(method: string, route: string, opts: { params?: Record<string, string>; query?: string; body?: unknown } = {}) {
  const mod = (await import(new URL(`../src/app/api/v1/${route}/route.ts`, import.meta.url).href)) as Record<string, Handler>;
  const init = opts.body === undefined ? {} : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } };
  const res = await mod[method](new Request(`http://127.0.0.1/api/v1/x${opts.query ?? ""}`, { method, ...init }), { params: Promise.resolve(opts.params ?? {}) });
  const json = await res.json();
  return { status: res.status, data: json.data, message: json.error?.message as string | undefined };
}

/** Give a current database the v5 `tasks.status` column back, holding old values by task id. */
function toV5(dbPath: string, statuses: Record<string, string>) {
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    DROP INDEX idx_tasks_project;
    ALTER TABLE tasks DROP COLUMN status;
    ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done','cancelled'));
    CREATE INDEX idx_tasks_project ON tasks(project_id, status);
    PRAGMA user_version = 5;`);
  const set = raw.prepare("UPDATE tasks SET status = ? WHERE id = ?");
  for (const [id, status] of Object.entries(statuses)) set.run(status, id);
  raw.close();
}

function withDenylist(t: TempStore, content: string[] | "unreadable") {
  const saved = process.env.FRIDAY_DENYLIST_FILE;
  const log = console.error;
  const list = path.join(t.dir, "deny.txt");
  process.env.FRIDAY_DENYLIST_FILE = list;
  if (content === "unreadable") (fs.mkdirSync(list), (console.error = () => {}));
  else fs.writeFileSync(list, content.join("\n"));
  return () => {
    process.env.FRIDAY_DENYLIST_FILE = saved;
    console.error = log;
  };
}

describe("the status list", () => {
  test("exactly six, in order, each with a label, description, glyph and its own colour", () => {
    assert.deepEqual([...TASK_STATUSES], SIX);
    assert.deepEqual(TASK_STATUS_INFO.map((s) => s.label), ["Backlog", "Pending", "Ongoing", "Reviewing", "Testing", "Completed"]);
    for (const s of TASK_STATUS_INFO) assert.ok(s.description && s.glyph && /^text-/.test(s.tone), s.id);
    assert.equal(new Set(TASK_STATUS_INFO.map((s) => s.tone)).size, 6);
    assert.equal(new Set(TASK_STATUS_INFO.map((s) => s.glyph)).size, 6);
    assert.deepEqual([...TASK_LIST_ORDER].sort(), [...SIX].sort());
    assert.equal(DEFAULT_TASK_STATUS, "pending");
  });

  test("only completed is finished; the toggle moves between completed and pending", () => {
    assert.deepEqual(TASK_STATUSES.filter(isFinished), ["completed"]);
    for (const s of TASK_STATUSES) assert.equal(toggledStatus(s), s === "completed" ? "pending" : "completed");
  });

  test("older names and loose spellings", () => {
    for (const s of SIX) assert.deepEqual(parseTaskStatus(s), { status: s });
    for (const [text, status] of [["To Do", "pending"], ["to_do", "pending"], ["in progress", "ongoing"], ["In-Progress", "ongoing"], [" DONE ", "completed"], ["Ongoing", "ongoing"]]) {
      assert.deepEqual(parseTaskStatus(text), { status }, text);
    }
    assert.deepEqual(parseTaskStatus("blocked"), { status: "ongoing", former: "blocked" });
    assert.deepEqual(parseTaskStatus("canceled"), { status: "backlog", former: "cancelled" });
    for (const bad of ["", "active", "constructor", "__proto__", null, 3, ["todo"], "x".repeat(1000)]) assert.equal(parseTaskStatus(bad), null);
  });
});

describe("migration v6", () => {
  let t: TempStore;
  beforeEach(() => void (t = tempStore()));
  afterEach(() => t.cleanup());
  const history = async (id: string) => (await t.store.listHistory(id, { includeDeleted: true }))!;
  const live = (h: TaskHistoryEntry[]) => h.map((x) => [x.kind, x.body]);

  /** One task per old status, each with an assignee, ticket, comment and attachment. */
  async function v5() {
    const p = await t.store.createProject({ name: "Atlas" });
    const byOld: Record<string, Task> = {};
    for (const old of [...Object.keys(OLD), "blocked2", "blocked3"]) {
      const task = await t.store.createTask({ projectId: p.id, title: old, assignees: [{ kind: "agent", name: "claude" }, { kind: "person", name: "Ana" }] });
      await t.store.addTicket(task.id, { provider: "jira", key: "ABC-1" });
      await t.store.addHistory(task.id, { body: "hello" });
      await t.store.createAttachment({ projectId: p.id, taskId: task.id, filename: "a.txt", mimeType: "text/plain", data: new Uint8Array([1]) });
      byOld[old] = (await t.store.getTask(task.id))!;
    }
    await t.store.addHistory(byOld.blocked2.id, { kind: "blocker", body: "Waiting for access" });
    const old = (await t.store.addHistory(byOld.blocked3.id, { kind: "blocker", body: "Resolved long ago" }))!;
    await t.store.deleteHistory(byOld.blocked3.id, old.id);
    t.store.close();
    toV5(t.dbPath, Object.fromEntries(Object.entries(byOld).map(([name, x]) => [x.id, name.replace(/\d$/, "")])));
    return { p, byOld };
  }

  test("maps every old status and keeps every related row and timestamp", async () => {
    const { p, byOld } = await v5();
    const s = t.reopen();
    assert.equal((await s.health()).schemaVersion, 8);
    const tasks = await s.listTasks({ projectId: p.id });
    assert.equal(tasks.length, 7);
    for (const [name, before] of Object.entries(byOld)) {
      const now = tasks.find((x) => x.id === before.id)!;
      assert.deepEqual(now, { ...before, status: OLD[name.replace(/\d$/, "") as keyof typeof OLD] }, name);
      assert.ok((await history(before.id)).some((h) => h.body === "hello"));
    }
    assert.equal((await s.listAttachments({ projectId: p.id })).filter((a) => a.taskId).length, 7);
    const raw = new DatabaseSync(t.dbPath);
    assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(() => raw.exec("UPDATE tasks SET status = 'todo'"), /CHECK/);
    assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_tasks_project'").get());
    raw.close();
  });

  test("blocked and cancelled stay on record, without repeating a live blocker", async () => {
    const { byOld } = await v5();
    t.reopen();
    const blocked = await history(byOld.blocked.id);
    assert.equal(blocked[0].kind, "blocker");
    assert.match(blocked[0].body, /was marked as blocked/);
    assert.deepEqual(live((await history(byOld.blocked2.id)).filter((h) => h.kind === "blocker")), [["blocker", "Waiting for access"]]);
    assert.equal((await history(byOld.blocked3.id)).filter((h) => h.kind === "blocker" && !h.deletedAt).length, 1, "a deleted blocker doesn't count");
    const cancelled = await history(byOld.cancelled.id);
    assert.equal(cancelled[0].kind, "event");
    assert.match(cancelled[0].body, /was cancelled/);
    for (const name of ["todo", "in_progress", "done"]) assert.ok(!(await history(byOld[name].id)).some((h) => /blocked|cancelled/.test(h.body)), name);
  });

  test("runs once: reopening, or running it again, changes nothing", async () => {
    const { byOld } = await v5();
    const snap = async () => {
      const { exportedAt: _, ...rest } = await t.store.exportWorkspace("x");
      return rest;
    };
    t.reopen();
    const first = await snap();
    t.reopen();
    assert.deepEqual(await snap(), first);
    t.store.close();
    const raw = new DatabaseSync(t.dbPath);
    raw.exec("PRAGMA user_version = 5");
    raw.close();
    t.reopen();
    assert.deepEqual(await snap(), first);
    assert.equal((await history(byOld.blocked.id)).filter((h) => h.kind === "blocker").length, 1);
  });

  test("a failure rolls all of it back", async () => {
    const { byOld } = await v5();
    const raw = new DatabaseSync(t.dbPath);
    raw.exec("ALTER TABLE tasks ADD COLUMN new_status TEXT"); // the step's own ALTER now fails
    raw.close();
    assert.throws(() => t.reopen(), /new_status/);
    const db = new DatabaseSync(t.dbPath);
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 5);
    assert.equal((db.prepare("SELECT status FROM tasks WHERE id = ?").get(byOld.blocked.id) as { status: string }).status, "blocked");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM task_history WHERE body LIKE '%no longer a status%'").get() as { n: number }).n, 0);
    db.close();
  });

  for (const [name, terms, want] of [
    ["matches the usual wording", ["history", "task"], ["Blocked", "Cancelled"]],
    ["matches every word of it", ["blocked", "cancelled", "task"], ["-", "-"]],
    ["can't be read", "unreadable", ["Blocked", "Cancelled"]],
  ] as const) {
    test(`a denylist that ${name} never stops it, or the backups after it`, async () => {
      const { byOld } = await v5();
      const restore = withDenylist(t, terms as string[] | "unreadable");
      try {
        t.reopen();
        assert.deepEqual([(await history(byOld.blocked.id))[0].body, (await history(byOld.cancelled.id))[0].body], want);
        if (terms !== "unreadable") assert.deepEqual(protectedInBackup({ history: (await t.store.exportWorkspace("x")).history! }), null);
      } finally {
        restore();
      }
    });
  }
});

describe("older names through the API", () => {
  let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
  let projectId: string;
  before(async () => {
    iso = await isolateWorkspace();
    projectId = (await iso.t.store.createProject({ name: "Atlas" })).id;
  });
  after(() => iso.restore());
  const history = async (id: string) => (await call("GET", "tasks/[id]/history", { params: { id } })).data as TaskHistoryEntry[];

  test("create, update and filter accept them; answers use the six", async () => {
    for (const [old, now] of Object.entries({ ...OLD, "to do": "pending", "in progress": "ongoing" })) {
      const made = await call("POST", "tasks", { body: { projectId, title: old, status: old } });
      assert.deepEqual([made.status, made.data.status], [201, now], old);
      const list = await call("GET", "tasks", { query: `?projectId=${projectId}&status=${encodeURIComponent(old)}` });
      assert.ok(list.data.length && list.data.every((x: Task) => x.status === now), old);
      const id = (await call("POST", "tasks", { body: { projectId, title: "x", status: "testing" } })).data.id;
      const patched = await call("PATCH", "tasks/[id]", { params: { id }, body: { status: old } });
      assert.deepEqual([patched.status, patched.data.status], [200, now], old);
      assert.ok(!("formerStatus" in patched.data));
    }
    assert.equal((await call("POST", "tasks", { body: { projectId, title: "x" } })).data.status, "pending");
    const bad = await call("POST", "tasks", { body: { projectId, title: "x", status: "waiting" } });
    assert.deepEqual([bad.status, bad.message], [400, `"status" must be one of: ${SIX.join(", ")}`]);
    assert.equal((await call("GET", "tasks", { query: "?status=ongoing,waiting" })).status, 400);
    assert.equal((await call("PATCH", "tasks/[id]", { params: { id: "tsk_missing1" }, body: { formerStatus: "blocked" } })).status, 400, "not a public field");
  });

  test("blocked and cancelled are kept in history once; events use the new labels", async () => {
    const id = (await call("POST", "tasks", { body: { projectId, title: "x" } })).data.id;
    for (let i = 0; i < 2; i++) await call("PATCH", "tasks/[id]", { params: { id }, body: { status: "blocked" } });
    let h = await history(id);
    assert.deepEqual(h.map((x) => x.kind), ["blocker", "event"]);
    assert.equal(h[1].body, "Status changed from Pending to Ongoing");
    for (let i = 0; i < 2; i++) await call("PATCH", "tasks/[id]", { params: { id }, body: { status: "cancelled" } });
    h = await history(id);
    assert.equal(h.length, 4);
    assert.match(h[0].body, /was cancelled/);
    assert.equal(h[1].body, "Status changed from Ongoing to Backlog");
  });

  test("a denylist term that is part of a status word doesn't refuse the status", async () => {
    const restore = withDenylist(iso.t, ["in progress", "going"]);
    try {
      for (const status of ["in progress", "ongoing"]) assert.equal((await call("POST", "tasks", { body: { projectId, title: "x", status } })).status, 201, status);
    } finally {
      restore();
    }
  });
});

describe("legacy backups", () => {
  const TS = "2026-01-01T00:00:00.000Z";
  const legacy = (extra: object = {}) => ({
    format: "friday-backup", version: 1, exportedAt: TS, app: { name: "friday", version: "0.1.0", schemaVersion: 4 },
    projects: [{ id: "prj_aaaa1111", name: "Atlas", description: "", status: "active", metadata: {}, createdAt: TS, updatedAt: TS }],
    tasks: Object.keys(OLD).map((status, i) => ({ id: `tsk_aaaa000${i}`, projectId: "prj_aaaa1111", title: status, body: "", status, priority: "medium", deadline: null, assignees: [], createdAt: TS, updatedAt: TS })),
    notes: [], decisions: [], links: [], attachments: [],
    ...extra,
  });

  test("v1 (no history) and M7 (with history) both restore, translated", async () => {
    const blocker = { id: "hst_aaaa0001", taskId: "tsk_aaaa0003", kind: "blocker", body: "Waiting", createdAt: TS, updatedAt: TS, deletedAt: null };
    for (const [snap, blockers] of [[legacy(), /was marked as blocked/], [legacy({ tickets: [], history: [blocker] }), /^Waiting$/]] as const) {
      const t = tempStore();
      try {
        const report = await t.store.importWorkspace(validateBackup(JSON.parse(JSON.stringify(snap))));
        assert.equal(report.imported.tasks, 5);
        const tasks = await t.store.listTasks();
        for (const x of tasks) assert.deepEqual([x.status, x.updatedAt], [OLD[x.title as keyof typeof OLD], TS], x.title);
        const h = (await t.store.listHistory("tsk_aaaa0003"))!;
        assert.equal(h.length, 1);
        assert.match(h[0].body, blockers);
        assert.match((await t.store.listHistory("tsk_aaaa0004"))![0].body, /was cancelled/);
        // What is exported now restores as it is.
        const again = validateBackup(JSON.parse(JSON.stringify(await t.store.exportWorkspace("x"))));
        assert.ok(again.tasks.every((x) => SIX.includes(x.status)));
      } finally {
        t.cleanup();
      }
    }
  });

  test("an unknown status is still refused", () => {
    const snap = legacy();
    (snap.tasks[0] as { status: string }).status = "someday";
    assert.throws(() => validateBackup(snap), /tasks\[0\]\.status must be one of backlog\|pending\|ongoing\|reviewing\|testing\|completed/);
  });
});

describe("ordering and old bookmarks", () => {
  test("the client's list order is the server's", async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      for (const status of TASK_STATUSES) await t.store.createTask({ projectId: p.id, title: status, status });
      const tasks = await t.store.listTasks();
      assert.deepEqual(tasks.map((x) => x.status), [...TASK_LIST_ORDER]);
      assert.deepEqual([...tasks].reverse().sort(compareTasks).map((x) => x.status), [...TASK_LIST_ORDER]);
    } finally {
      t.cleanup();
    }
  });
  test("?status= with older names", () => {
    assert.deepEqual(filtersFromParams(new URLSearchParams("status=in_progress,blocked,done,nope")).status, ["ongoing", "completed"]);
  });
});
