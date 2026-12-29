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
// The optimistic state itself lives in client-store.ts (TaskStore). Here: the patch type and
// the per-task request serializer.

export type TaskPatch = Partial<Pick<Task, "status" | "priority" | "deadline" | "assignees" | "title" | "body">>;

/** Run async jobs one at a time per key (a task's PATCHes reach the server in submission order). */
export class KeyedSerialQueue {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(job, job);
    const tail = next.catch(() => {});
    this.tails.set(key, tail);
    tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
