// Board columns and optimistic task updates. Pure: the UI applies a patch locally at once and
// rolls it back if the PATCH fails — without clobbering anything that changed in between.

import type { Task, TaskStatus } from "./storage/types";

export const BOARD_COLUMNS = ["todo", "in_progress", "blocked", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

/** Cancelled tasks live in the Done column (muted); everything else in its own column. */
export const columnFor = (status: TaskStatus): BoardColumn => (status === "cancelled" ? "done" : status);

export function groupForBoard<T extends Pick<Task, "status">>(tasks: T[], { showCancelled = false } = {}): Record<BoardColumn, T[]> {
  const cols = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, [] as T[]])) as Record<BoardColumn, T[]>;
  for (const t of tasks) {
    if (t.status === "cancelled" && !showCancelled) continue;
    cols[columnFor(t.status)].push(t);
  }
  return cols;
}

/** The column one step left/right of a status (keyboard moves), or null at the edges. */
export function adjacentColumn(status: TaskStatus, dir: -1 | 1): BoardColumn | null {
  const i = BOARD_COLUMNS.indexOf(columnFor(status));
  const j = i + dir;
  return j >= 0 && j < BOARD_COLUMNS.length ? BOARD_COLUMNS[j] : null;
}

/** Does dropping a task on a column change anything? (Dropping a cancelled task on Done does not.) */
export const isMove = (task: Pick<Task, "status">, to: BoardColumn) => columnFor(task.status) !== to;

// ---- optimistic updates -----------------------------------------------------------------
//
// Value-based, so every function is a pure state updater (safe under React StrictMode, which may
// run updaters twice): a rollback or confirmation only touches a task whose patched fields still
// hold the values WE wrote. If anything newer replaced them (another move, a refresh, a second
// edit), that newer state wins.

export type TaskPatch = Partial<Pick<Task, "status" | "priority" | "deadline" | "assignees" | "title" | "body">>;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Do the patched fields of `t` still hold the values in `patch`? */
export function stillPatched(t: Task, patch: TaskPatch): boolean {
  return (Object.keys(patch) as (keyof TaskPatch)[]).every((k) => same(t[k], patch[k]));
}

/** The list with `patch` applied to task `id` (the same array when it isn't there). */
export function applyOptimistic<T extends Task>(tasks: T[], id: string, patch: TaskPatch): T[] {
  const i = tasks.findIndex((t) => t.id === id);
  if (i === -1) return tasks;
  const next = tasks.slice();
  next[i] = { ...tasks[i], ...patch };
  return next;
}

/** Undo a failed patch: put back `before`'s values for the patched fields, unless superseded. */
export function rollback<T extends Task>(tasks: T[], before: T, patch: TaskPatch): T[] {
  const i = tasks.findIndex((t) => t.id === before.id);
  if (i === -1 || !stillPatched(tasks[i], patch)) return tasks;
  const restored = { ...tasks[i] };
  for (const k of Object.keys(patch) as (keyof TaskPatch)[]) (restored as Record<string, unknown>)[k] = before[k];
  const next = tasks.slice();
  next[i] = restored;
  return next;
}

/** Adopt the server's copy after a successful patch, unless superseded. */
export function confirm<T extends Task>(tasks: T[], saved: T, patch: TaskPatch): T[] {
  const i = tasks.findIndex((t) => t.id === saved.id);
  if (i === -1 || !stillPatched(tasks[i], patch)) return tasks;
  const next = tasks.slice();
  next[i] = saved;
  return next;
}
