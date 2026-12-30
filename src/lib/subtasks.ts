// Subtasks: a task's checklist, and the progress every view shows for a task. Pure and client-safe.
import type { Subtask, Task } from "./storage/types";
import { isFinished } from "./task-status.mjs";

export const MAX_SUBTASK_TITLE = 300;
/** Per task: a checklist, not a second project. */
export const MAX_SUBTASKS = 200;

export interface Progress {
  done: number;
  total: number;
  percent: number;
  /** "3/5", or "0%" / "100%" for a task without subtasks. */
  label: string;
}

/**
 * How far along a task is: its subtasks, or, without any, whether it is completed. Finishing every
 * subtask doesn't complete the task, and completing the task doesn't tick its subtasks.
 */
export function taskProgress(task: { status: Task["status"]; subtasks: readonly Pick<Subtask, "done">[] }): Progress {
  const total = task.subtasks.length;
  if (!total) {
    const percent = isFinished(task.status) ? 100 : 0;
    return { done: 0, total, percent, label: `${percent}%` };
  }
  const done = task.subtasks.filter((s) => s.done).length;
  return { done, total, percent: Math.round((done / total) * 100), label: `${done}/${total}` };
}

/** The same in words, for a tooltip or a screen reader. */
export function progressText(task: Parameters<typeof taskProgress>[0]): string {
  const { total, label } = taskProgress(task);
  return total ? `${label} subtasks done` : `${label} done`;
}

/** `list` with `id` moved to index `to` (clamped); the same list when that changes nothing. */
export function moveSubtask<T extends { id: string }>(list: readonly T[], id: string, to: number): T[] {
  const from = list.findIndex((s) => s.id === id);
  const at = Math.max(0, Math.min(to, list.length - 1));
  const next = [...list];
  if (from !== -1 && from !== at) next.splice(at, 0, ...next.splice(from, 1));
  return next;
}

/** `list` with a stored subtask in it: a reload may have brought it before its own answer did. */
export const withSubtask = <T extends { id: string }>(list: readonly T[], added: T): T[] => (list.some((s) => s.id === added.id) ? [...list] : [...list, added]);

/** The titles being edited once `sent` was stored for `id`: its editor closes, unless more was typed meanwhile. */
export function closeSent(drafts: Record<string, string>, id: string, sent: string): Record<string, string> {
  if (drafts[id] !== sent) return drafts;
  const { [id]: _, ...rest } = drafts;
  return rest;
}

/**
 * Whether a title has to be sent. `shown` may be a rename still on its way, and `stored` the title
 * before it: only one that equals both changes nothing.
 */
export const mustRename = (title: string, shown: string, stored: string | undefined): boolean => title !== shown || title !== stored;

/** The workspace as the client knows it (WorkspaceEpoch). */
export interface WorkspaceNow {
  generation: number;
  /** Replaced, and not reloaded yet: what is on screen belongs to the old one. */
  stale: boolean;
}

export interface SubtaskEditsIO {
  workspace: () => WorkspaceNow;
  /** The checklist of the newest server copy of the task. */
  server: () => readonly Subtask[];
  changed: () => void;
  /** Reload the task: a change was stored, or one failed and what the server holds is unknown. */
  refresh: () => void;
  /** A change was refused, or couldn't be stored. */
  failed: (e: Error) => void;
}

const RESTORED = "the workspace was just restored from a backup. Wait for it to load, then try again";
const REPLACED = "the workspace was replaced while it was waiting";

/**
 * The checklist as the panel shows it: each change at once, sent one at a time in the order made.
 * What is shown stays until a newer server copy of the task arrives with every change in it.
 */
export class SubtaskEdits {
  private overlay: readonly Subtask[] | null = null;
  private pending = 0;
  private round = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly io: SubtaskEditsIO;
  constructor(io: SubtaskEditsIO) {
    this.io = io;
  }

  get shown(): readonly Subtask[] {
    return this.overlay ?? this.io.server();
  }

  /** `now` shows the change before it is sent; `then` adds what only the answer tells (a new id). */
  run<T>(send: () => Promise<T>, on: { now?: (list: readonly Subtask[]) => Subtask[]; then?: (list: readonly Subtask[], answer: T) => Subtask[] }): Promise<boolean> {
    // The list on screen is the old workspace's: a change to it must reach nothing in the new one.
    if (this.io.workspace().stale) return this.io.failed(new Error(RESTORED)), Promise.resolve(false);
    const { generation } = this.io.workspace();
    const replaced = () => generation !== this.io.workspace().generation;
    const round = this.round;
    if (on.now) this.overlay = on.now(this.shown);
    this.pending++;
    this.io.changed();
    const job = this.tail.then(async () => {
      try {
        if (replaced()) return this.io.failed(new Error(REPLACED)), false;
        if (round !== this.round) return false; // reset, or an earlier change failed: not sent
        const answer = await send();
        if (round !== this.round) return false;
        if (on.then) this.overlay = on.then(this.shown, answer);
        return true;
      } catch (e) {
        if (round !== this.round) return false;
        this.round++; // changes queued behind it were made on a list that never was
        this.overlay = null;
        this.io.failed(e as Error);
        return false;
      } finally {
        this.pending--;
        this.io.changed();
        // After a replacement the app is reloading everything, and another load would supersede that.
        if (!this.pending && !replaced()) this.io.refresh();
      }
    });
    this.tail = job;
    return job;
  }

  /** A newer server copy of the task arrived. */
  arrived() {
    if (this.pending || !this.overlay) return;
    this.overlay = null;
    this.io.changed();
  }

  /** The workspace was replaced: nothing shown or queued belongs to it. */
  reset() {
    this.round++;
    this.overlay = null;
    this.io.changed();
  }
}
