// Grouping for the Assignments view and the values of the quick-reassign picker. Pure.

import { isFinished } from "./filters";
import type { Assignee, AssigneeKind, Task } from "./storage/types";

export const ASSIGNMENT_GROUPS = ["self", "agent", "person", "unassigned"] as const;
export type AssignmentGroupKey = (typeof ASSIGNMENT_GROUPS)[number];

export interface AssigneeBucket<T> {
  /** The assignee's name ("" for the unassigned group). */
  name: string;
  open: T[];
  done: T[];
}

export interface AssignmentGroup<T> {
  key: AssignmentGroupKey;
  /**
   * Open = todo / in progress / blocked; done = done. Cancelled tasks count in neither — unless
   * `includeCancelled` (the user filtered for cancelled), when they are on the done side.
   */
  openCount: number;
  doneCount: number;
  /** One bucket per assignee name (a single bucket for "self" and "unassigned"). */
  buckets: AssigneeBucket<T>[];
}

/**
 * Group tasks by who they're assigned to. A task with several assignees appears under each of
 * them (it IS on each person's plate); within a group it is counted once.
 */
export function groupByAssignee<T extends Pick<Task, "id" | "status" | "assignees">>(tasks: T[], { includeCancelled = false } = {}): AssignmentGroup<T>[] {
  const groups = ASSIGNMENT_GROUPS.map((key) => ({ key, buckets: new Map<string, AssigneeBucket<T>>(), ids: { open: new Set<string>(), done: new Set<string>() } }));
  const byKey = new Map(groups.map((g) => [g.key, g]));
  // A task is listed once per bucket even if it names the same person twice ("me" and "Me"):
  // a Set, not bucket.includes() — that scan made grouping quadratic in a bucket's size.
  const member = new Set<string>();
  const place = (key: AssignmentGroupKey, name: string, t: T) => {
    const g = byKey.get(key)!;
    // "self" is one person however their name was typed ("me", "Sergio"…).
    const bucketName = key === "self" || key === "unassigned" ? "" : name;
    const folded = bucketName.toLowerCase();
    // Skipped tasks create no bucket (no empty "@name" rows).
    if (t.status === "cancelled" && !includeCancelled) return;
    let b = g.buckets.get(folded);
    if (!b) g.buckets.set(folded, (b = { name: bucketName, open: [], done: [] }));
    const side = isFinished(t.status) ? "done" : "open";
    const k = `${key}\u0000${folded}\u0000${t.id}`;
    if (!member.has(k)) (member.add(k), b[side].push(t));
    g.ids[side].add(t.id);
  };
  for (const t of tasks) {
    if (!t.assignees.length) place("unassigned", "", t);
    for (const a of t.assignees) place(a.kind, a.name, t);
  }
  return groups.map((g) => ({
    key: g.key,
    openCount: g.ids.open.size,
    doneCount: g.ids.done.size,
    buckets: [...g.buckets.values()].sort((a, b) => b.open.length - a.open.length || a.name.localeCompare(b.name)),
  }));
}

/**
 * How a bucket's finished rows show:
 *   "folded"  — hidden behind "show N done" (the default);
 *   "open"    — shown, but the user may fold them ("show done" is on);
 *   "forced"  — always shown: the user filtered FOR finished tasks, so they are the results.
 * `toggled` is the user's own choice for this bucket, if any; it can't hide forced rows.
 */
export type DoneRows = "folded" | "open" | "forced";

/**
 * The Assignments view's options for a filter: how done rows show, and whether cancelled tasks
 * are shown. Cancelled tasks show whenever the filter's results include them — an explicit
 * "cancelled" status, or "Include done" with no explicit status (filterTasks then matches every
 * finished task, and the summary counts them) — so the groups never disagree with the count.
 */
export function assignmentsDisplay(f: { done: boolean; status: readonly Task["status"][] }): { doneRows: DoneRows; includeCancelled: boolean } {
  return {
    doneRows: f.status.some(isFinished) ? "forced" : f.done ? "open" : "folded",
    includeCancelled: f.status.length ? f.status.includes("cancelled") : f.done,
  };
}

/** Whether grouping left anything to show (else the view shows its empty state). */
export const hasAssignments = (groups: readonly { openCount: number; doneCount: number }[]) => groups.some((g) => g.openCount > 0 || g.doneCount > 0);

export function bucketRows<T>(b: AssigneeBucket<T>, mode: DoneRows, toggled: boolean | undefined): { list: T[]; showingDone: boolean; canToggle: boolean } {
  const showingDone = mode === "forced" || (toggled ?? mode === "open");
  return { list: showingDone ? [...b.open, ...b.done] : b.open, showingDone, canToggle: mode !== "forced" && b.done.length > 0 };
}

// ---- quick reassignment ---------------------------------------------------------------
//
// Assignee names match case-insensitively (storage and grouping both treat "claude" and "Claude"
// as one agent), so the picker's VALUES use one canonical identity — kind + lower-cased name —
// and the original spelling is only for display. currentChoice() and the options always agree.

/** A reassign choice, encoded for a <select>: "unassigned" | "self" | "agent:claude" | "person:ana". */
export type AssignChoice = string;

export interface AssignOption {
  value: AssignChoice;
  kind: AssigneeKind | "unassigned";
  /** Display spelling (the first one seen). */
  name: string;
}

/** The canonical picker value for an assignee. */
export const choiceFor = (a: Assignee): AssignChoice => (a.kind === "self" ? "self" : `${a.kind}:${a.name.trim().toLowerCase()}`);

/** Every assignee already used in the workspace, for the reassign picker (owner and "unassigned" first). */
export function assignOptions(tasks: Pick<Task, "assignees">[]): AssignOption[] {
  const seen = new Map<string, AssignOption>();
  for (const t of tasks) {
    for (const a of t.assignees) {
      if (a.kind === "self") continue;
      const value = choiceFor(a);
      if (!seen.has(value)) seen.set(value, { value, kind: a.kind, name: a.name });
    }
  }
  const rest = [...seen.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  return [{ value: "self", kind: "self", name: "" }, { value: "unassigned", kind: "unassigned", name: "" }, ...rest];
}

/** The picker's current value for a task: its single assignee, or "" when it has several. */
export function currentChoice(task: Pick<Task, "assignees">): AssignChoice {
  if (!task.assignees.length) return "unassigned";
  if (task.assignees.length > 1) return "";
  return choiceFor(task.assignees[0]);
}

/** How a picker option reads. */
export function optionLabel(o: Pick<AssignOption, "kind" | "name">, owner: string): string {
  return o.kind === "self" ? `${owner} (you)` : o.kind === "unassigned" ? "Unassigned" : `${o.kind === "agent" ? "🤖 " : ""}${o.name}`;
}

/**
 * A row's reassign control at rest: just the current assignee (the full picker, with every
 * assignee in the workspace, mounts only when the user opens it — N rows × N options otherwise).
 */
export function reassignLabel(task: Pick<Task, "assignees">, owner: string): string {
  if (task.assignees.length > 1) return `${task.assignees.length} assignees`;
  const a = task.assignees[0];
  return a ? optionLabel(a, owner) : "Unassigned";
}

/**
 * The new assignee list for a choice. Spelling: the task's own (if it already has that
 * assignee), else the picker's display name, else the name in the choice. "self" keeps the
 * owner's existing self-name (so "Sergio" doesn't become "me"). Null for an invalid choice.
 */
export function assigneesForChoice(choice: AssignChoice, task: Pick<Task, "assignees">, options: AssignOption[] = []): Assignee[] | null {
  if (choice === "unassigned") return [];
  if (choice === "self") return [{ kind: "self", name: task.assignees.find((a) => a.kind === "self")?.name ?? "me" }];
  const i = choice.indexOf(":");
  if (i <= 0) return null;
  const kind = choice.slice(0, i);
  const raw = choice.slice(i + 1).trim();
  if ((kind !== "agent" && kind !== "person") || !raw || raw.length > 120) return null;
  const canonical = `${kind}:${raw.toLowerCase()}`;
  const name =
    task.assignees.find((a) => choiceFor(a) === canonical)?.name ?? options.find((o) => o.value === canonical)?.name ?? raw;
  return [{ kind, name }];
}

/**
 * What to call the workspace owner: the name they gave their own "self" assignments (the most
 * used one other than the default "me"), else "You".
 */
export function ownerLabel(tasks: Pick<Task, "assignees">[]): string {
  const counts = new Map<string, number>();
  for (const t of tasks) {
    for (const a of t.assignees) {
      const n = a.name.trim();
      if (a.kind === "self" && n && n.toLowerCase() !== "me") counts.set(n, (counts.get(n) ?? 0) + 1);
    }
  }
  let best = "";
  let max = 0;
  for (const [n, c] of counts) if (c > max || (c === max && n < best)) [best, max] = [n, c];
  return best || "You";
}
