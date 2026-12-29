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
// One ledger per task: the last copy the SERVER confirmed (`base`) plus an ordered queue of
// patches still in flight. What the UI shows is always base + every pending patch, replayed in
// submission order. So:
//  * a failed patch simply leaves the queue; nothing restores an intermediate snapshot
//    (todo → in_progress → done, both failing, ends at todo);
//  * a successful patch adopts the server copy as the new base and keeps replaying the patches
//    still pending (status then deadline, both succeeding, keeps both);
//  * a response for an older patch arriving after a newer one has already been confirmed is
//    stale and is ignored (the newer server copy already includes it).
// The caller sends a task's patches one at a time (see Workspace), so the server applies them
// in submission order; the ledger stays correct even if responses are reordered.

export type TaskPatch = Partial<Pick<Task, "status" | "priority" | "deadline" | "assignees" | "title" | "body">>;

export function applyPatch<T extends Task>(task: T, patch: TaskPatch): T {
  return { ...task, ...patch };
}

/** The list with `task` (matched by id) replaced; the same array when it isn't there. */
export function replaceTask<T extends Task>(tasks: T[], task: T): T[] {
  const i = tasks.findIndex((t) => t.id === task.id);
  if (i === -1) return tasks;
  const next = tasks.slice();
  next[i] = task;
  return next;
}

interface Ledger {
  base: Task;
  queue: { seq: number; patch: TaskPatch }[];
  /** The highest seq whose server copy is already in `base`. */
  confirmed: number;
}

export class OptimisticTasks {
  private ledgers = new Map<string, Ledger>();
  private seq = 0;

  /** Start a patch on `task` (the copy currently shown). Returns its ticket and the new display copy. */
  begin(task: Task, patch: TaskPatch): { seq: number; display: Task } {
    const seq = ++this.seq;
    let l = this.ledgers.get(task.id);
    if (!l) this.ledgers.set(task.id, (l = { base: task, queue: [], confirmed: 0 }));
    l.queue.push({ seq, patch });
    return { seq, display: this.view(l) };
  }

  /** The server accepted patch `seq` and answered with `saved`. Returns the copy to show. */
  succeed(id: string, seq: number, saved: Task): Task | null {
    const l = this.ledgers.get(id);
    if (!l) return null;
    if (seq > l.confirmed) {
      // The server applies a task's patches in order: `saved` includes every patch up to `seq`.
      l.base = saved;
      l.confirmed = seq;
      l.queue = l.queue.filter((q) => q.seq > seq);
    }
    return this.settle(id, l);
  }

  /** Patch `seq` failed. Returns the copy to show (base + the patches still pending). */
  fail(id: string, seq: number): Task | null {
    const l = this.ledgers.get(id);
    if (!l) return null;
    l.queue = l.queue.filter((q) => q.seq !== seq);
    return this.settle(id, l);
  }

  /**
   * A fresh copy arrived from a refresh. Adopt it as the base when it's at least as new as what
   * we have, and return it with any pending patches replayed (so a refresh never shows a moved
   * card jumping back while its PATCH is still in flight).
   */
  overlay(fresh: Task): Task {
    const l = this.ledgers.get(fresh.id);
    if (!l) return fresh;
    if (fresh.updatedAt >= l.base.updatedAt) l.base = fresh;
    return this.view(l);
  }

  overlayAll<T extends Task>(tasks: T[]): T[] {
    if (!this.ledgers.size) return tasks;
    return tasks.map((t) => (this.ledgers.has(t.id) ? (this.overlay(t) as T) : t));
  }

  pending(id: string): number {
    return this.ledgers.get(id)?.queue.length ?? 0;
  }

  private view(l: Ledger): Task {
    return l.queue.reduce((t, q) => applyPatch(t, q.patch), l.base);
  }

  private settle(id: string, l: Ledger): Task {
    const shown = this.view(l);
    if (!l.queue.length) this.ledgers.delete(id);
    return shown;
  }
}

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
