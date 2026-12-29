// What is due, as a screen holds it. Plain TypeScript (no React), so tests drive the interleavings:
// rows belong to the workspace they were loaded from, and a replaced workspace takes them away.
import type { DueOccurrence } from "./recurring";

export const REPLACED = "The workspace was replaced. Wait for it to reload, then try again.";

export interface DueListIO {
  fetch: () => Promise<DueOccurrence[]>;
  /** The workspace generation (WorkspaceEpoch.generation): bumped when the workspace is replaced. */
  generation: () => number;
  changed: () => void;
}

export class DueList {
  /** Null until a load of the current workspace has succeeded: nothing to act on. */
  due: DueOccurrence[] | null = null;
  failed: string | null = null;
  /** The generation `due` was loaded under. */
  loadedUnder = -1;
  private round = 0;
  private readonly io: DueListIO;
  constructor(io: DueListIO) {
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

  /** Whether rows on screen may be acted on: they come from the workspace a write would reach. */
  get ready(): boolean {
    return this.due !== null && this.loadedUnder === this.io.generation();
  }

  /** Drop answers still on their way (the screen is gone, or shows another project). */
  stop() {
    this.round++;
  }
}
