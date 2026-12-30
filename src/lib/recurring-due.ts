// What is due, as a screen holds it. Plain TypeScript (no React), so tests drive the interleavings:
// rows belong to the workspace they were loaded from, and a replaced workspace takes them away.
import type { DueOccurrence } from "./recurring";

export const REPLACED = "This list may be out of date. Wait for it to reload, then try again.";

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

/** Tells the other recurring screens (a project's lane, the due view, an open pane) to reload. */
export class RecurringSignal {
  private readonly listeners = new Set<() => void>();
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  /** Something changed; `source` has already reloaded. */
  announce(source: () => void) {
    for (const fn of [...this.listeners]) if (fn !== source) fn();
  }
}
