// Task history: the kinds, their labels, and the wording of the entries Friday records itself.
// Pure and client-safe.

import { PR_PROVIDER_LABEL, type PrProvider } from "./prs";
import { type FormerStatus, isFinished, parseTaskStatus, TASK_STATUS_LABEL, type TaskStatus } from "./task-status.mjs";

export const HISTORY_KINDS = ["comment", "update", "blocker", "scope", "decision", "note", "event"] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];
/** The kinds people and agents write; `event` is recorded by Friday only, and is read-only. */
export const USER_HISTORY_KINDS = ["comment", "update", "blocker", "scope", "decision", "note"] as const;
export type UserHistoryKind = (typeof USER_HISTORY_KINDS)[number];

export const HISTORY_LABEL: Record<HistoryKind, string> = {
  comment: "Comment",
  update: "Update",
  blocker: "Blocker",
  scope: "Scope",
  decision: "Decision",
  note: "Note",
  event: "Event",
};

export const MAX_HISTORY_BODY = 20_000;
export const MAX_HISTORY_LIMIT = 500;

interface Tracked {
  status: string;
  priority: string;
  deadline: string | null;
  assignees: { kind: string; name: string }[];
}

type Redact = (name: string) => string;
const asIs: Redact = (name) => name;

const people = (t: Tracked, redact = asIs) => t.assignees.map((a) => `${redact(a.name)} (${a.kind})`).join(", ") || "unassigned";
const statusLabel = (s: string) => {
  const known = parseTaskStatus(s);
  return known ? TASK_STATUS_LABEL[known.status] : s;
};

/**
 * One line per tracked field that changed. `project`: the codenames, when the task moved.
 * `redact` replaces protected names; what changed is decided on the real values.
 */
export function describeTaskChanges(before: Tracked, after: Tracked, project?: { from: string; to: string }, redact = asIs): string[] {
  const out: string[] = [];
  const line = (what: string, a: string, b: string) => {
    if (a !== b) out.push(`${what} changed from ${a} to ${b}`);
  };
  line("Status", statusLabel(before.status), statusLabel(after.status));
  line("Priority", before.priority, after.priority);
  line("Deadline", before.deadline ?? "none", after.deadline ?? "none");
  if (people(before) !== people(after)) out.push(`Assignees changed from ${people(before, redact)} to ${people(after, redact)}`);
  if (project) out.push(`Project changed from ${redact(project.from)} to ${redact(project.to)}`);
  return out;
}

export const ticketEvent = (action: "linked" | "unlinked", t: { provider: string; key: string }, redact = asIs) => `Ticket ${action}: ${redact(t.key)} (${t.provider})`;

export const prEvent = (action: "linked" | "unlinked", p: { provider: PrProvider; key: string }, redact = asIs) => `PR ${action}: ${redact(p.key)} (${PR_PROVIDER_LABEL[p.provider]})`;
/** The label only: the event is checked text, and the URL isn't. */
export const sessionEvent = (action: "linked" | "unlinked", s: { label: string | null }, redact = asIs) => `Session ${action}${s.label ? `: ${redact(s.label)}` : ""}`;

/**
 * The blockers a task still has. Friday keeps no "resolved" flag: a blocker is open while its
 * entry is there and the task isn't completed.
 */
export const openBlockers = <T extends { kind: HistoryKind; deletedAt: string | null }>(entries: readonly T[], status: TaskStatus): T[] =>
  isFinished(status) ? [] : entries.filter((h) => h.kind === "blocker" && !h.deletedAt);

/** The latest entries, with open blockers older than those after them: they are still to be resolved. */
export function withBlockers<T extends { id: string }>(latest: readonly T[], blockers: readonly T[]): T[] {
  const ids = new Set(latest.map((h) => h.id));
  return [...latest, ...blockers.filter((h) => !ids.has(h.id))];
}

const LISTED = 5;
/** Adding several at once is one entry, which names the first few. */
export function subtaskEvent(action: "added" | "done" | "reopened" | "removed", titles: readonly string[], redact = asIs) {
  const names = titles.slice(0, LISTED).map(redact).join("; ");
  const more = titles.length > LISTED ? ` and ${titles.length - LISTED} more` : "";
  return `${titles.length === 1 ? "Subtask" : `${titles.length} subtasks`} ${action}: ${names}${more}`;
}

const FORMER_NOTE: Record<FormerStatus, { kind: "blocker" | "event"; full: string; short: string }> = {
  blocked: { kind: "blocker", full: "This task was marked as blocked. Blocked is no longer a status: the task is Ongoing, and what blocks it is kept in its history.", short: "Blocked" },
  cancelled: { kind: "event", full: "This task was cancelled. Cancelled is no longer a status: the task is in the Backlog.", short: "Cancelled" },
};

/**
 * What history keeps of an old status the six can't express. The privacy denylist can match these
 * words too, and would then refuse the workspace's backups: `denied` picks a wording it allows
 * (null denied: the list can't be read). Null: it allows none.
 */
export function formerStatusNote(former: FormerStatus, denied: ((text: string) => boolean) | null): { kind: HistoryKind; body: string } | null {
  const { kind, full, short } = FORMER_NOTE[former];
  const body = denied ? [full, short, "-"].find((t) => !denied(t)) : short;
  return body === undefined ? null : { kind, body };
}
