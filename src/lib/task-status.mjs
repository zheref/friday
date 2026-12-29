// The six task statuses, defined once: storage, API, CLI, Markdown, filters and the UI all read
// this list. Plain JS (types in task-status.d.mts) so bin/friday.mjs can import it on any Node.

/** In board order. `glyph` is a lucide icon name (icons.tsx maps it); `tone` a theme text colour. */
export const TASK_STATUS_INFO = Object.freeze([
  { id: "backlog", label: "Backlog", description: "Not committed to yet", glyph: "CircleDashed", tone: "text-muted" },
  { id: "pending", label: "Pending", description: "Committed to, not started", glyph: "Circle", tone: "text-ink-2" },
  { id: "ongoing", label: "Ongoing", description: "In progress", glyph: "CircleDot", tone: "text-cyan" },
  { id: "reviewing", label: "Reviewing", description: "In review by peers or self", glyph: "ScanEye", tone: "text-amber" },
  { id: "testing", label: "Testing", description: "In QA", glyph: "FlaskConical", tone: "text-iris" },
  { id: "completed", label: "Completed", description: "Passed testing", glyph: "CircleCheck", tone: "text-ok" },
]);

export const TASK_STATUSES = Object.freeze(TASK_STATUS_INFO.map((s) => s.id));
export const TASK_STATUS_LABEL = Object.freeze(Object.fromEntries(TASK_STATUS_INFO.map((s) => [s.id, s.label])));

/** What a new task gets. */
export const DEFAULT_TASK_STATUS = "pending";

/** Lists and exports show what is being worked on first; the board keeps TASK_STATUSES' order. */
export const TASK_LIST_ORDER = Object.freeze(["ongoing", "reviewing", "testing", "pending", "backlog", "completed"]);

/** Only a completed task is finished; the other five are open. */
export const isFinished = (status) => status === "completed";

/** What a done checkbox switches to: completed, or back to pending. */
export const toggledStatus = (status) => (isFinished(status) ? "pending" : "completed");

/** Statuses from before the six, still accepted as input. The last two lose something: see history.ts. */
const ALIASES = { todo: "pending", to_do: "pending", in_progress: "ongoing", done: "completed", blocked: "ongoing", cancelled: "backlog", canceled: "backlog" };

/**
 * A status as people and older clients write it ("ongoing", "To do", "in-progress"), or null.
 * `former` is set for "blocked" and "cancelled", which no status says any more.
 */
export function parseTaskStatus(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const word = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (TASK_STATUSES.includes(word)) return { status: word };
  if (!Object.hasOwn(ALIASES, word)) return null;
  const former = word === "blocked" ? "blocked" : /^cancell?ed$/.test(word) ? "cancelled" : undefined;
  return { status: ALIASES[word], ...(former && { former }) };
}
