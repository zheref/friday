// What is due, as a screen holds it. Plain TypeScript (no React), so tests drive the interleavings:
// rows belong to the workspace they were loaded from, and a replaced workspace takes them away.
import type { DueOccurrence } from "./recurring";

export const REPLACED = "This list may be out of date. Wait for it to reload, then try again.";

export const WRITING = "Another change is still being saved. Try again in a moment.";

export interface DueListIO<T = DueOccurrence[]> {
  fetch: () => Promise<T>;
  /** The workspace generation (WorkspaceEpoch.generation): bumped when the workspace is replaced. */
  generation: () => number;
  changed: () => void;
}

export class DueList<T = DueOccurrence[]> {
  /** Null until a load of the current workspace has succeeded: nothing to act on. */
  due: T | null = null;
  failed: string | null = null;
  /** The generation `due` was loaded under. */
  loadedUnder = -1;
  /** Counts the changes heard of: what shows more than the rows (an item's history) reloads with it. */
  revision = 0;
  /** Something changed since the rows were loaded. */
  private outdated = false;
  private round = 0;
  private readonly io: DueListIO<T>;
  constructor(io: DueListIO<T>) {
    this.io = io;
  }

  async load(): Promise<void> {
    const mine = ++this.round;
    const under = this.io.generation();
    try {
      const list = await this.io.fetch();
      if (mine !== this.round || under !== this.io.generation()) return;
      this.due = list;
      this.loadedUnder = under;
      this.failed = null;
      this.outdated = false;
    } catch (e) {
      if (mine !== this.round) return;
      this.failed = (e as Error).message;
    }
    this.io.changed();
  }

  /** The workspace was replaced: its rows go at once, whatever becomes of the reload. */
  replaced(): Promise<void> {
    this.due = null;
    this.io.changed();
    return this.load();
  }

  /** An occurrence or item changed, here or on another screen: reload, and allow nothing on these rows until then. */
  changed(): Promise<void> {
    this.outdated = true;
    this.revision++;
    this.io.changed();
    return this.load();
  }

  /**
   * Whether rows on screen may be acted on: they come from the workspace a write would reach,
   * and nothing is known to have changed since. After that, or a failed refresh, they stay readable,
   * but a row may already be done, and marking it again would overwrite what was recorded.
   */
  get ready(): boolean {
    return this.due !== null && this.failed === null && !this.outdated && this.loadedUnder === this.io.generation();
  }

  /** Drop answers still on their way (the screen is gone, or shows another project). */
  stop() {
    this.round++;
  }
}

/** The open pane once item `id` asks to close: another item's pane, opened meanwhile, stays. */
export const closePane =
  (id: string) =>
  <T extends { id: string }>(open: T | null): T | null =>
    open?.id === id ? null : open;

/**
 * What the recurring screens on a page (a project's lane, the due view, an open pane) share: one
 * write at a time between them, and the news of it. Two at once could be about the same day, and
 * the later would erase the note of the earlier.
 */
export class RecurringSignal {
  private readonly listeners = new Map<() => void, () => void>();
  /** A write is on its way: no screen may start another. */
  writing = false;

  /** `fn`: something changed, reload. `started`: a write began, show the controls disabled. */
  subscribe(fn: () => void, started: () => void = () => {}): () => void {
    this.listeners.set(fn, started);
    return () => void this.listeners.delete(fn);
  }

  /** Run `job` as the one write, then announce it (failed or not: what was stored is unknown). */
  async write<T>(source: () => void, job: () => Promise<T>): Promise<T> {
    if (this.writing) throw new Error(WRITING);
    this.writing = true;
    for (const started of [...this.listeners.values()]) started();
    try {
      return await job();
    } finally {
      this.writing = false;
      this.announce(source);
    }
  }

  /** Something changed; `source` reloads by itself. */
  announce(source: () => void) {
    for (const fn of [...this.listeners.keys()]) if (fn !== source) fn();
  }
}
