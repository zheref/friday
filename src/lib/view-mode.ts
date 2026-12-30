// Which layout (List or Board) each project shows. Plain TypeScript, so tests drive it directly.
//
// The project's own `viewMode` on the server is the record. This browser keeps a copy per project,
// so a project opens in its layout at once and a choice made offline is kept, then sent once the
// server answers again.
import type { ViewMode } from "./storage/types";

/** An explicit `?mode=`: it always wins over what is saved. Anything else means "as saved". */
export const viewModeParam = (raw: string | null): ViewMode | null => (raw === "list" || raw === "board" ? raw : null);

export interface ViewModesIO {
  /** localStorage, or null where there is none (or it is refused). */
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** PATCH the project. */
  save: (projectId: string, mode: ViewMode) => Promise<unknown>;
  /** The workspace epoch in force; null before any answer. */
  epoch: () => string | null;
  changed: () => void;
}

interface Local {
  mode: ViewMode;
  /** Chosen here and not yet confirmed by the server. */
  unsaved: boolean;
  /** For an unsaved choice: the workspace epoch it was made in. In any other, it is about another project. */
  epoch?: string | null;
}

const KEY = "friday:view:";

/** The server refused this for good: the project is gone, or belongs to a replaced workspace. */
const refused = (e: unknown) => [400, 404, 409, 422].includes((e as { status?: number } | null)?.status ?? 0);

export class ViewModes {
  private clock = 0;
  private round = 0;
  private readonly server = new Map<string, { mode: ViewMode; at: number }>();
  private readonly local = new Map<string, Local | null>();
  private readonly sending = new Set<string>();
  private readonly io: ViewModesIO;
  constructor(io: ViewModesIO) {
    this.io = io;
  }

  /** What to show without a `?mode=`. */
  mode(id: string): ViewMode {
    const l = this.read(id);
    return (l?.unsaved ? l.mode : undefined) ?? this.server.get(id)?.mode ?? l?.mode ?? "list";
  }

  /** The user switched: shown and kept here at once, then saved to the project. */
  choose(id: string, mode: ViewMode): Promise<void> {
    this.write(id, { mode, unsaved: true, epoch: this.io.epoch() });
    this.io.changed();
    return this.send(id);
  }

  /** Call before loading projects, and pass the result to seen(): an answer older than a save made meanwhile is ignored. */
  start(): number {
    return ++this.clock;
  }

  seen(projects: readonly { id: string; viewMode: ViewMode }[], at: number) {
    for (const { id, viewMode } of projects) {
      if (at < (this.server.get(id)?.at ?? 0)) continue;
      this.server.set(id, { mode: viewMode, at });
      const l = this.read(id);
      if (l?.unsaved && l.epoch === this.io.epoch()) void this.send(id);
      else this.write(id, { mode: viewMode, unsaved: false });
    }
  }

  /** The network is back: send what couldn't be sent. (An older workspace's choices wait for seen(), which drops them.) */
  retry() {
    for (const [id, l] of this.local) if (l?.unsaved && l.epoch === this.io.epoch()) void this.send(id);
  }

  /** The workspace was replaced: restored projects bring their own layouts. */
  reset() {
    this.round++;
    this.server.clear();
    this.sending.clear();
    for (const id of [...this.local.keys()]) this.write(id, null);
    this.io.changed();
  }

  private async send(id: string): Promise<void> {
    if (this.sending.has(id)) return; // the loop below sends the latest choice
    this.sending.add(id);
    const round = this.round;
    try {
      for (let l = this.read(id); l?.unsaved; l = this.read(id)) {
        const { mode } = l;
        try {
          await this.io.save(id, mode);
          if (round !== this.round) return;
          this.server.set(id, { mode, at: this.start() });
          if (this.read(id)?.mode === mode) this.write(id, { mode, unsaved: false });
        } catch (e) {
          if (round !== this.round) return;
          if (refused(e)) this.write(id, null);
          return; // otherwise (offline, a server restarting) it stays, and seen() or retry() sends it again
        }
      }
    } finally {
      if (round === this.round) this.sending.delete(id);
      this.io.changed();
    }
  }

  private read(id: string): Local | null {
    if (!this.local.has(id)) {
      let raw: string | null = null;
      try {
        raw = this.io.storage()?.getItem(KEY + id) ?? null;
      } catch {
        /* storage refused: memory only */
      }
      const [saved, epoch] = raw?.split("*") ?? [];
      const mode = viewModeParam(saved ?? null);
      this.local.set(id, mode && { mode, unsaved: epoch !== undefined, epoch: epoch || null });
    }
    return this.local.get(id)!;
  }

  private write(id: string, l: Local | null) {
    this.local.set(id, l);
    try {
      const s = this.io.storage();
      if (l) s?.setItem(KEY + id, l.mode + (l.unsaved ? `*${l.epoch ?? ""}` : ""));
      else s?.removeItem(KEY + id);
    } catch {
      /* storage full or refused: memory only */
    }
  }
}
