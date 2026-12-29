// Board columns and optimistic task updates. Pure: the UI applies a patch locally at once and
// rolls it back if the PATCH fails — without clobbering anything that changed in between.

import type { Task, TaskStatus } from "./storage/types";
import { TASK_STATUSES } from "./task-status.mjs";

/** One column per status, always all six, in their fixed order. */
export const BOARD_COLUMNS = TASK_STATUSES;
export type BoardColumn = TaskStatus;

export function groupForBoard<T extends Pick<Task, "status">>(tasks: T[]): Record<BoardColumn, T[]> {
  const cols = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, [] as T[]])) as Record<BoardColumn, T[]>;
  for (const t of tasks) cols[t.status].push(t);
  return cols;
}

/** The column one step left/right of a status (keyboard moves), or null at the edges. */
export function adjacentColumn(status: TaskStatus, dir: -1 | 1): BoardColumn | null {
  return BOARD_COLUMNS[BOARD_COLUMNS.indexOf(status) + dir] ?? null;
}

/** Does dropping a task on a column change anything? */
export const isMove = (task: Pick<Task, "status">, to: BoardColumn) => task.status !== to;

// ---- optimistic updates -----------------------------------------------------------------
//
// The optimistic state itself lives in client-store.ts (TaskStore). Here: the patch type and
// the per-task request serializer.

export type TaskPatch = Partial<Pick<Task, "status" | "priority" | "deadline" | "assignees" | "title" | "body" | "category" | "effort" | "estimateMinutes" | "agent">>;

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
