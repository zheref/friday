// Workspace backup format + strict validation. Pure: no storage, no IO.

import { CODENAME_RULE, isCodename } from "./codename";
import { isExternalUrl, MAX_SESSION_LABEL, spellOutHost } from "./external-url";
import { HISTORY_KINDS, MAX_HISTORY_BODY } from "./history";
import {
  isIsoDate,
  isIsoTimestamp,
  isSafeFilename,
  MAX_ASSIGNEE_NAME,
  MAX_ASSIGNEES,
  MAX_METADATA_BYTES,
  MAX_METADATA_DEPTH,
  metadataBytes,
  metadataDepth,
} from "./limits";
import { isPrKey, MAX_PR_TITLE, PR_PROVIDERS } from "./prs";
import {
  CADENCES,
  isMonthDay,
  isTimeOfDay,
  isTimeZone,
  isWeekdays,
  isYmd,
  MAX_OCCURRENCE_NOTE,
  MAX_RECURRING_NOTES,
  OCCURRENCE_STATUSES,
  scheduleProblem,
} from "./recurring";
import {
  ASSIGNEE_KINDS,
  type Attachment,
  type Decision,
  DECISION_STATUSES,
  LINK_KINDS,
  type Note,
  type Project,
  type ProjectLink,
  PROJECT_STATUSES,
  type RecurringItem,
  type RecurringOccurrence,
  type Subtask,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Task,
  type TaskHistoryEntry,
  type TaskPr,
  type TaskSession,
  type TaskTicket,
  VIEW_MODES,
} from "./storage/types";
import { MAX_SUBTASK_TITLE, MAX_SUBTASKS } from "./subtasks";
import { EFFORTS, isEstimate, MAX_AGENT, MAX_CATEGORY } from "./task-fields";
import { parseTaskStatus } from "./task-status.mjs";
import { isTicketKey, isTicketUrl, MAX_TICKET_TITLE, TICKET_PROVIDERS } from "./tickets";

export const BACKUP_FORMAT = "friday-backup";
export const BACKUP_VERSION = 1;

/** Collections added after the first backups: absent means empty. */
export const OPTIONAL_COLLECTIONS = ["tickets", "history", "sessions", "prs", "recurringItems", "recurringOccurrences", "subtasks"] as const;
export type OptionalCollection = (typeof OPTIONAL_COLLECTIONS)[number];
/** Task fields added after the first backups: absent means not set. */
type LaterTaskFields = "category" | "effort" | "estimateMinutes" | "agent";

export interface WorkspaceSnapshot {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  app: { name: "friday"; version: string; schemaVersion: number };
  /** `codename` is absent in backups from before codenames: one is derived on restore. `viewMode` came later still. */
  projects: (Omit<Project, "codename" | "viewMode"> & Partial<Pick<Project, "codename" | "viewMode">>)[];
  /** Without their tickets, sessions, pull requests and subtasks, which are collections of their own. */
  tasks: (Omit<Task, "tickets" | "sessions" | "prs" | "subtasks" | LaterTaskFields> & Partial<Pick<Task, LaterTaskFields>>)[];
  notes: Note[];
  decisions: Decision[];
  links: ProjectLink[];
  /** Metadata only; file bytes stay in $FRIDAY_DATA_DIR/attachments. */
  attachments: Attachment[];
  // Absent in backups from before they existed.
  tickets?: TaskTicket[];
  history?: TaskHistoryEntry[];
  sessions?: TaskSession[];
  prs?: TaskPr[];
  recurringItems?: (Omit<RecurringItem, "scheduledSince"> & Partial<Pick<RecurringItem, "scheduledSince">>)[];
  recurringOccurrences?: RecurringOccurrence[];
  subtasks?: Subtask[];
}

export interface ImportReport {
  mode: "empty" | "replace";
  imported: Record<"projects" | "tasks" | "notes" | "decisions" | "links" | "attachments", number> & Partial<Record<OptionalCollection, number>>;
  /** Attachment rows skipped because their file is not on disk (or its sha256 differs). */
  skippedAttachments: { id: string; filename: string; reason: string }[];
}

export class BackupValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid backup: ${issues.slice(0, 5).join("; ")}${issues.length > 5 ? ` (+${issues.length - 5} more)` : ""}`);
    this.name = "BackupValidationError";
    this.issues = issues;
  }
}

const ID = /^[a-z]{2,6}_[A-Za-z0-9_-]{4,64}$/;
const MAX_TEXT = 200_000;

type Check = (v: unknown) => string | null;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const id = (prefix: string): Check => (v) =>
  typeof v === "string" && ID.test(v) && v.startsWith(`${prefix}_`) ? null : `must be an id starting with "${prefix}_"`;
const text = (max = MAX_TEXT, required = false): Check => (v) =>
  typeof v !== "string" ? "must be a string" : v.length > max ? `exceeds ${max} chars` : required && !v.trim() ? "must not be empty" : null;
/** Stored timestamps must be exactly what the storage layer writes (sorted as text by SQLite). */
const iso: Check = (v) => (isIsoTimestamp(v) ? null : "must be an ISO-8601 UTC timestamp with milliseconds (YYYY-MM-DDTHH:mm:ss.sssZ)");
/** Same rule as API writes of decidedAt / deadline (api.nullableDate). */
const isoDateOrNull: Check = (v) =>
  v === null || isIsoDate(v) ? null : "must be a date (YYYY-MM-DD), an ISO datetime, or null";
const oneOf = (allowed: readonly string[]): Check => (v) =>
  typeof v === "string" && allowed.includes(v) ? null : `must be one of ${allowed.join("|")}`;
const nullable = (c: Check): Check => (v) => (v === null ? null : c(v));
const optional = (c: Check): Check => (v) => (v === undefined ? null : c(v));
const metadataCheck: Check = (v) =>
  !isObj(v)
    ? "must be an object"
    : metadataDepth(v) > MAX_METADATA_DEPTH
      ? `nests deeper than ${MAX_METADATA_DEPTH} levels`
      : metadataBytes(v) > MAX_METADATA_BYTES ? `exceeds ${MAX_METADATA_BYTES} bytes` : null;
const safeFilename: Check = (v) =>
  isSafeFilename(v) ? null : "must be a plain file name (no path separators, control characters, '.' or '..'; ≤255 chars)";
/** Safe: SQLite would store a larger one, and then refuse to read it back as a number. */
const nonNegInt: Check = (v) => (Number.isSafeInteger(v) && (v as number) >= 0 ? null : "must be a non-negative integer");
const sha: Check = (v) => (typeof v === "string" && /^[a-f0-9]{64}$/.test(v) ? null : "must be a sha256 hex digest");
const assigneesCheck: Check = (v) => {
  if (!Array.isArray(v)) return "must be an array";
  if (v.length > MAX_ASSIGNEES) return `has more than ${MAX_ASSIGNEES} entries`;
  for (const a of v) {
    if (!isObj(a) || !(ASSIGNEE_KINDS as readonly string[]).includes(a.kind as string)) return "has an entry with an invalid kind";
    if (typeof a.name !== "string" || !a.name.trim() || a.name.length > MAX_ASSIGNEE_NAME) return "has an entry with an invalid name";
  }
  return null;
};

const externalUrl: Check = (v) => (isExternalUrl(v) ? null : "must be an http(s) URL without credentials");

const SCHEMAS: Record<string, Record<string, Check>> = {
  projects: {
    id: id("prj"), codename: optional((v) => (isCodename(v) ? null : `must be ${CODENAME_RULE}`)), name: text(200, true), description: text(), status: oneOf(PROJECT_STATUSES), metadata: metadataCheck,
    viewMode: optional(oneOf(VIEW_MODES)), createdAt: iso, updatedAt: iso,
  },
  tasks: {
    id: id("tsk"), projectId: id("prj"), title: text(300, true), body: text(),
    // Older backups hold older statuses: storage translates them.
    status: (v) => (parseTaskStatus(v) ? null : `must be one of ${TASK_STATUSES.join("|")}`),
    priority: oneOf(TASK_PRIORITIES), deadline: isoDateOrNull, assignees: assigneesCheck, createdAt: iso, updatedAt: iso,
    category: optional(nullable(text(MAX_CATEGORY, true))), effort: optional(nullable(oneOf(EFFORTS))), agent: optional(nullable(text(MAX_AGENT, true))),
    estimateMinutes: optional(nullable((v) => (isEstimate(v) ? null : "must be a positive whole number of minutes"))),
  },
  notes: { id: id("note"), projectId: id("prj"), title: text(300, true), body: text(), createdAt: iso, updatedAt: iso },
  decisions: {
    id: id("dec"), projectId: id("prj"), title: text(300, true), status: oneOf(DECISION_STATUSES), context: text(),
    decision: text(), consequences: text(), decidedAt: isoDateOrNull, createdAt: iso, updatedAt: iso,
  },
  links: {
    id: id("lnk"), fromProjectId: id("prj"), toProjectId: id("prj"), kind: oneOf(LINK_KINDS), note: text(2000), createdAt: iso,
  },
  attachments: {
    id: id("att"), projectId: id("prj"), taskId: nullable(id("tsk")), filename: safeFilename, mimeType: text(255, true),
    size: nonNegInt, sha256: sha, createdAt: iso,
  },
  tickets: {
    id: id("tkt"), taskId: id("tsk"), provider: oneOf(TICKET_PROVIDERS), key: text(200, true),
    url: nullable((v) => (typeof v === "string" && isTicketUrl(spellOutHost(v)) ? null : "must be an http(s) URL")), title: nullable(text(MAX_TICKET_TITLE)), createdAt: iso,
  },
  history: {
    id: id("hst"), taskId: id("tsk"), kind: oneOf(HISTORY_KINDS), body: text(MAX_HISTORY_BODY, true), createdAt: iso, updatedAt: iso,
    deletedAt: nullable(iso),
  },
  sessions: { id: id("ses"), taskId: id("tsk"), url: externalUrl, label: nullable(text(MAX_SESSION_LABEL, true)), createdAt: iso },
  prs: {
    id: id("pr"), taskId: id("tsk"), provider: oneOf(PR_PROVIDERS), key: (v) => (isPrKey(v) ? null : "must be a short key without spaces, like api#42"),
    url: externalUrl, title: nullable(text(MAX_PR_TITLE, true)), createdAt: iso,
  },
  recurringItems: {
    id: id("rec"), projectId: id("prj"), title: text(300, true), notes: text(MAX_RECURRING_NOTES), cadence: oneOf(CADENCES),
    weekdays: (v) => (isWeekdays(v) ? null : "must be an array of distinct integers from 0 (Sunday) to 6"),
    monthDay: nullable((v) => (isMonthDay(v) ? null : "must be an integer from 1 to 31")),
    timeOfDay: nullable((v) => (isTimeOfDay(v) ? null : "must be HH:MM")), timezone: text(64, true),
    active: (v) => (typeof v === "boolean" ? null : "must be true or false"), scheduledSince: optional(iso), createdAt: iso, updatedAt: iso,
  },
  recurringOccurrences: {
    id: id("occ"), recurringItemId: id("rec"), periodKey: (v) => (isYmd(v) ? null : "must be a date (YYYY-MM-DD)"), status: oneOf(OCCURRENCE_STATUSES),
    note: nullable(text(MAX_OCCURRENCE_NOTE, true)), actedAt: iso,
  },
  subtasks: {
    id: id("sub"), taskId: id("tsk"), title: text(MAX_SUBTASK_TITLE, true), done: (v) => (typeof v === "boolean" ? null : "must be true or false"),
    position: nonNegInt, createdAt: iso, updatedAt: iso,
  },
};

export const MAX_ROWS = 100_000;
/**
 * Translating old statuses (migration v6, or restoring an older backup) adds at most one history
 * entry per task. A workspace that was at the limit before must still be able to back itself up.
 * (importWorkspace refuses a restore whose notes would go past it.)
 */
export const MAX_HISTORY_ROWS = MAX_ROWS * 2;
const rowLimit = (collection: string) => (collection === "history" ? MAX_HISTORY_ROWS : MAX_ROWS);
/** Validation stops collecting (and stops working) once this many issues are found. */
export const MAX_ISSUES = 200;

/**
 * Validate an untrusted JSON value as a backup. Returns it typed, or throws with the issues found.
 * `anyTimezone`: for a browser, whose timezone list can be older than the server's. The server checks.
 */
export function validateBackup(input: unknown, { anyTimezone = false } = {}): WorkspaceSnapshot {
  const issues: string[] = [];
  if (!isObj(input)) throw new BackupValidationError(["backup must be a JSON object"]);
  if (input.format !== BACKUP_FORMAT) issues.push(`format must be "${BACKUP_FORMAT}"`);
  if (input.version !== BACKUP_VERSION) issues.push(`version ${String(input.version)} is not supported (expected ${BACKUP_VERSION})`);
  if (!isIsoTimestamp(input.exportedAt)) issues.push("exportedAt must be an ISO-8601 UTC timestamp with milliseconds");

  // Size limits first and fatal: never walk an oversized collection.
  for (const collection of Object.keys(SCHEMAS)) {
    const rows = input[collection];
    if (Array.isArray(rows) && rows.length > rowLimit(collection)) {
      throw new BackupValidationError([...issues, `${collection} has ${rows.length} rows (limit ${rowLimit(collection)})`]);
    }
  }

  const add = (issue: string) => {
    issues.push(issue);
    if (issues.length >= MAX_ISSUES) {
      throw new BackupValidationError([...issues, `stopped after ${MAX_ISSUES} issues`]);
    }
  };
  /** Name the record, so a refused export says exactly what to fix. */
  const where = (collection: string, i: number, row: Record<string, unknown>) =>
    `${collection}[${i}]${typeof row.id === "string" && row.id.length <= 80 ? ` (${row.id})` : ""}`;

  for (const [collection, schema] of Object.entries(SCHEMAS)) {
    const rows = input[collection];
    if (rows === undefined && (OPTIONAL_COLLECTIONS as readonly string[]).includes(collection)) continue;
    if (!Array.isArray(rows)) {
      add(`${collection} must be an array`);
      continue;
    }
    const seen = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!isObj(row)) {
        add(`${collection}[${i}] must be an object`);
        continue;
      }
      for (const [field, check] of Object.entries(schema)) {
        const problem = check(row[field]);
        if (problem) add(`${collection}[${i}].${field} ${problem}${typeof row.id === "string" && field !== "id" ? ` (${row.id.slice(0, 80)})` : ""}`);
      }
      const extra = Object.keys(row).filter((k) => !(k in schema));
      if (extra.length) add(`${where(collection, i, row)} has unknown field(s): ${extra.slice(0, 10).join(", ")}`);
      if (typeof row.id === "string") {
        if (seen.has(row.id)) add(`${collection}[${i}].id "${row.id.slice(0, 80)}" is duplicated`);
        seen.add(row.id);
      }
    }
  }
  if (issues.length) throw new BackupValidationError(issues);

  // Referential integrity — through the same bounded collector.
  const snap = input as unknown as WorkspaceSnapshot;
  const projectIds = new Set(snap.projects.map((p) => p.id));
  const taskProject = new Map(snap.tasks.map((t) => [t.id, t.projectId]));
  const ref = (where: string, pid: string) => {
    if (!projectIds.has(pid)) add(`${where} references unknown project ${pid}`);
  };
  snap.tasks.forEach((t, i) => ref(`tasks[${i}]`, t.projectId));
  snap.notes.forEach((n, i) => ref(`notes[${i}]`, n.projectId));
  snap.decisions.forEach((d, i) => ref(`decisions[${i}]`, d.projectId));
  const codenames = new Set<string>();
  snap.projects.forEach((p, i) => {
    if (p.codename === undefined) return;
    if (codenames.has(p.codename)) add(`projects[${i}].codename "${p.codename}" is duplicated`);
    codenames.add(p.codename);
  });
  const ticketKeys = new Set<string>();
  snap.tickets?.forEach((t, i) => {
    if (!taskProject.has(t.taskId)) add(`tickets[${i}] references unknown task ${t.taskId}`);
    if (!isTicketKey(t.provider, t.key)) add(`tickets[${i}].key is not a ${t.provider} ticket key`);
    const key = `${t.taskId}|${t.provider}|${t.key.toLowerCase()}`; // GitHub names ignore case
    if (ticketKeys.has(key)) add(`tickets[${i}] duplicates another ticket of its task`);
    ticketKeys.add(key);
  });
  snap.history?.forEach((h, i) => {
    if (!taskProject.has(h.taskId)) add(`history[${i}] references unknown task ${h.taskId}`);
  });
  const checklists = new Map<string, number>();
  snap.subtasks?.forEach((s, i) => {
    if (!taskProject.has(s.taskId)) add(`subtasks[${i}] references unknown task ${s.taskId}`);
    checklists.set(s.taskId, (checklists.get(s.taskId) ?? 0) + 1);
  });
  for (const [taskId, n] of checklists) if (n > MAX_SUBTASKS) add(`task ${taskId} has ${n} subtasks (limit ${MAX_SUBTASKS})`);
  for (const collection of ["sessions", "prs"] as const) {
    const urls = new Set<string>();
    snap[collection]?.forEach((x, i) => {
      if (!taskProject.has(x.taskId)) add(`${collection}[${i}] references unknown task ${x.taskId}`);
      const key = `${x.taskId}|${x.url}`;
      if (urls.has(key)) add(`${collection}[${i}] duplicates another link of its task`);
      urls.add(key);
    });
  }
  const recurring = new Set<string>();
  snap.recurringItems?.forEach((r, i) => {
    ref(`recurringItems[${i}]`, r.projectId);
    if (!anyTimezone && !isTimeZone(r.timezone)) add(`recurringItems[${i}].timezone must be an IANA timezone name (${r.id})`);
    const problem = scheduleProblem(r);
    if (problem) add(`recurringItems[${i}]: ${problem}`);
    recurring.add(r.id);
  });
  const periods = new Set<string>();
  snap.recurringOccurrences?.forEach((o, i) => {
    if (!recurring.has(o.recurringItemId)) add(`recurringOccurrences[${i}] references unknown recurring item ${o.recurringItemId}`);
    const key = `${o.recurringItemId}|${o.periodKey}`;
    if (periods.has(key)) add(`recurringOccurrences[${i}] duplicates another record of its period`);
    periods.add(key);
  });
  const linkKeys = new Set<string>();
  snap.links.forEach((l, i) => {
    ref(`links[${i}]`, l.fromProjectId);
    ref(`links[${i}]`, l.toProjectId);
    if (l.fromProjectId === l.toProjectId) add(`links[${i}] links a project to itself`);
    const key = `${l.fromProjectId}|${l.toProjectId}|${l.kind}`;
    if (linkKeys.has(key)) add(`links[${i}] duplicates another link`);
    linkKeys.add(key);
  });
  // Attachment ids name files on disk; on a case-insensitive filesystem (macOS, Windows) two ids
  // that differ only by case would be the same file.
  const fileKeys = new Map<string, string>();
  snap.attachments.forEach((a, i) => {
    ref(`attachments[${i}]`, a.projectId);
    if (a.taskId) {
      const owner = taskProject.get(a.taskId);
      if (!owner) add(`attachments[${i}] references unknown task ${a.taskId}`);
      else if (owner !== a.projectId) add(`attachments[${i}] task belongs to a different project`);
    }
    const fold = a.id.toLowerCase();
    const other = fileKeys.get(fold);
    if (other !== undefined && other !== a.id) add(`attachments[${i}].id "${a.id}" differs only by case from "${other}"`);
    fileKeys.set(fold, a.id);
  });
  if (issues.length) throw new BackupValidationError(issues);
  return snap;
}

export type SerializedBackup = { ok: true; body: string; bytes: number } | { ok: false; reason: "too_large"; bytes: number | null };

/**
 * Serialize a snapshot for download, never past `maxBytes`. Compact JSON (pretty-printing can
 * multiply the size of nested metadata), and a RangeError from V8's string-length ceiling is
 * reported as "too large" rather than escaping as a 500.
 */
export function serializeBackup(snap: WorkspaceSnapshot, maxBytes: number): SerializedBackup {
  let body: string;
  try {
    body = JSON.stringify(snap);
  } catch (err) {
    if (err instanceof RangeError) return { ok: false, reason: "too_large", bytes: null };
    throw err;
  }
  const bytes = Buffer.byteLength(body);
  return bytes > maxBytes ? { ok: false, reason: "too_large", bytes } : { ok: true, body, bytes };
}
