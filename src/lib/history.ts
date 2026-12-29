// Task history: the kinds, their labels, and the wording of the entries Friday records itself.
// Pure and client-safe.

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
const words = (s: string) => s.replace(/_/g, " ");

/**
 * One line per tracked field that changed. `project`: the codenames, when the task moved.
 * `redact` replaces protected names; what changed is decided on the real values.
 */
export function describeTaskChanges(before: Tracked, after: Tracked, project?: { from: string; to: string }, redact = asIs): string[] {
  const out: string[] = [];
  const line = (what: string, a: string, b: string) => {
    if (a !== b) out.push(`${what} changed from ${a} to ${b}`);
  };
  line("Status", words(before.status), words(after.status));
  line("Priority", before.priority, after.priority);
  line("Deadline", before.deadline ?? "none", after.deadline ?? "none");
  if (people(before) !== people(after)) out.push(`Assignees changed from ${people(before, redact)} to ${people(after, redact)}`);
  if (project) out.push(`Project changed from ${redact(project.from)} to ${redact(project.to)}`);
  return out;
}

export const ticketEvent = (action: "linked" | "unlinked", t: { provider: string; key: string }, redact = asIs) => `Ticket ${action}: ${redact(t.key)} (${t.provider})`;
