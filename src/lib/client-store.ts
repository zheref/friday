// Client-side state that outlives components and survives out-of-order network answers.
// Plain TypeScript (no React): the workspace holds one instance of each and re-renders when they
// emit. Every rule here is one comparison, so the async interleavings stay easy to reason about.
//
// The single rule for server data: a record's `updatedAt` is its version (storage guarantees it
// strictly increases on every update). A copy from the server is kept only if it is NEWER than
// the one we already have. So a late GET can never undo a confirmed save, and nothing that came
// from the screen (an optimistic copy, a retained stale list) is ever treated as server data.

import type { Project, Task } from "./storage/types";
import type { TaskPatch } from "./board";
import { type Draft, draftChanges } from "./draft";

type Listener = () => void;

class Emitter {
  private listeners = new Set<Listener>();
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  protected emit() {
    for (const fn of this.listeners) fn();
  }
}

// ---- workspace epoch ------------------------------------------------------------------------

/**
 * The server's workspace epoch (x-friday-epoch), as seen on API responses: an ORDERED number
 * that an import replacing the workspace increases. Restored records keep their ids and carry
 * OLDER timestamps, so the newest-copy-wins stores (TaskStore, OverviewSaves, the editors)
 * would reject them forever: when a higher epoch shows up, listeners start those stores over —
 * before that response's data is used. A response under a lower epoch than the highest seen
 * (a GET sent before the import, answering late) is stale: rejected, and it never lowers the
 * epoch. Being ordered, no arrival order of answers can retire the newest epoch.
 */
export class WorkspaceEpoch extends Emitter {
  private highest: number | null = null;
  /** Bumped on every replacement seen: work begun under an older generation is stale. */
  generation = 0;
  /**
   * Since the last replacement, the data on screen is the OLD workspace's until the app has
   * reloaded it (settle): writes are refused meanwhile — they'd act on records that may not
   * exist, or exist differently, in the restored workspace.
   */
  stale = false;

  /** The app reloaded its data under generation `gen`: unblock writes if nothing newer came. */
  settle(gen: number) {
    if (gen === this.generation) this.stale = false;
  }

  /** Work queued under generation `gen` may still be sent: no replacement since, none loading. */
  stillCurrent(gen: number): boolean {
    return gen === this.generation && !this.stale;
  }

  /** The highest epoch seen (what writes are sent for), or null before any response. */
  get current(): string | null {
    return this.highest === null ? null : String(this.highest);
  }

  /** Note a response's epoch. Returns false if the response is from a replaced workspace. */
  see(epoch: string | null): boolean {
    const e = epoch === null || epoch === "" ? Number.NaN : Number(epoch);
    if (!Number.isFinite(e)) return true; // no (or a foreign) header: nothing to order by
    if (this.highest === null) {
      this.highest = e;
      return true;
    }
    if (e < this.highest) return false;
    if (e > this.highest) {
      this.highest = e;
      this.generation++;
      this.stale = true;
      this.emit();
    }
    return true;
  }
}

/** A write begun under workspace generation `begun` must not be sent under `now`. */
export const stalePatch = (begun: number, now: number) => begun !== now;

// ---- tasks ------------------------------------------------------------------------------------

/**
 * The newest server copy of every task seen, plus the patches still in flight. What a view shows
 * for a task is view(t): the newest server copy (ours or the list's, whichever is newer) with
 * the pending patches replayed in submission order.
 *
 *  - ingest(): any FULFILLED server answer (GET lists, a PATCH response). Older copies are ignored.
 *  - begin() / succeed() / fail(): one optimistic patch. A failure removes only that patch; the
 *    screen falls back to the confirmed copy + the other pending patches. Patches for one task are
 *    sent one at a time (KeyedSerialQueue), so a success confirms every earlier patch too.
 */
export class TaskStore extends Emitter {
  private confirmed = new Map<string, Task>();
  private pending = new Map<string, { seq: number; patch: TaskPatch }[]>();
  private seq = 0;

  /**
   * The workspace was replaced: forget every server copy (older timestamps are current now) and
   * every pending patch — they were made for records that no longer exist, and replaying them
   * over the restored ones would show (and, if sent, write) changes nobody made to those.
   * In-flight patches then settle against nothing (succeed/fail of a dropped seq is a no-op).
   */
  reset() {
    this.confirmed.clear();
    this.pending.clear();
    this.emit();
  }

  /** Feed server copies. Returns true if anything newer was learnt. */
  ingest(tasks: readonly Task[]): boolean {
    let changed = false;
    for (const t of tasks) {
      const have = this.confirmed.get(t.id);
      if (!have || t.updatedAt > have.updatedAt) {
        this.confirmed.set(t.id, t);
        changed = true;
      }
    }
    if (changed) this.emit();
    return changed;
  }

  /** The newest SERVER copy we know (what an editor should diff its draft against). */
  confirmedCopy(t: Task): Task {
    const have = this.confirmed.get(t.id);
    return have && have.updatedAt >= t.updatedAt ? have : t;
  }

  /** What to show for `t`: the newest server copy with pending patches replayed. */
  view = (t: Task): Task => {
    const base = this.confirmedCopy(t);
    const q = this.pending.get(t.id);
    return q?.length ? q.reduce<Task>((acc, p) => ({ ...acc, ...p.patch }), base) : base;
  };

  isPending(id: string): boolean {
    return (this.pending.get(id)?.length ?? 0) > 0;
  }

  begin(task: Task, patch: TaskPatch): number {
    if (!this.confirmed.has(task.id)) this.confirmed.set(task.id, this.confirmedCopy(task));
    const seq = ++this.seq;
    const q = this.pending.get(task.id) ?? [];
    q.push({ seq, patch });
    this.pending.set(task.id, q);
    this.emit();
    return seq;
  }

  succeed(id: string, seq: number, saved: Task) {
    // Sent in order, so the server has applied every patch up to `seq`.
    this.drop(id, (p) => p.seq > seq);
    if (!this.ingest([saved])) this.emit();
  }

  fail(id: string, seq: number) {
    this.drop(id, (p) => p.seq !== seq);
    this.emit();
  }

  private drop(id: string, keep: (p: { seq: number }) => boolean) {
    const q = (this.pending.get(id) ?? []).filter(keep);
    if (q.length) this.pending.set(id, q);
    else this.pending.delete(id);
  }
}

/**
 * A project's task list as shown: each task's current view, minus tasks whose newest copy says
 * they now belong to another project (an agent moved them; the context is older than that).
 */
export function projectTaskList(tasks: readonly Task[], projectId: string, view: (t: Task) => Task): Task[] {
  // Re-sorted: an optimistic status/priority/deadline change moves the task where the server's
  // own ordering will put it, at once.
  return tasks
    .map(view)
    .filter((t) => t.projectId === projectId)
    .sort(compareTasks);
}

const STATUS_RANK: Record<Task["status"], number> = { in_progress: 0, blocked: 1, todo: 2, done: 3, cancelled: 4 };
const PRIORITY_RANK: Record<Task["priority"], number> = { urgent: 0, high: 1, medium: 2, low: 3 };

/** The project's task order, as GET /projects/:id lists it (SqliteStorageAdapter.listTasks). */
export function compareTasks(a: Task, z: Task): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[z.status] ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[z.priority] ||
    (a.deadline === null ? 1 : 0) - (z.deadline === null ? 1 : 0) ||
    (a.deadline && z.deadline && a.deadline !== z.deadline ? (a.deadline < z.deadline ? -1 : 1) : 0) ||
    (a.updatedAt === z.updatedAt ? 0 : a.updatedAt > z.updatedAt ? -1 : 1)
  );
}

// ---- navigation helpers ------------------------------------------------------------------------

type IndexEntry = { view: string; palette: boolean };
const wantsIndex = (e: IndexEntry) => e.palette || e.view !== "project";

/**
 * Moving between cross-project views (or opening ⌘K over one) while the index stays wanted:
 * reload it. Its first load (wanted from not wanted) is the index effect's own; closing the
 * palette, or leaving for a project, reloads nothing.
 */
export function reentersIndex(prev: IndexEntry, next: IndexEntry): boolean {
  if (!wantsIndex(prev) || !wantsIndex(next)) return false;
  return (next.palette && !prev.palette) || (next.view !== prev.view && next.view !== "project");
}

/** Back in the project view, still on the same project, after a cross-project view. */
export function returnsToProject(prev: { view: string; p: string | null }, next: { view: string; p: string | null }): boolean {
  return prev.view !== "project" && next.view === "project" && next.p !== null && prev.p === next.p;
}

/**
 * Whether ?task= names a task that isn't there: the selected project's context has settled
 * (loaded, not loading, not failed) and neither it nor the index holds the task.
 */
export function missingTask(o: { openTaskId: string | null; found: boolean; ctxProjectId: string | null; selectedId: string | null; loading: boolean; failed: boolean }): boolean {
  return !!o.openTaskId && !o.found && !o.loading && !o.failed && o.ctxProjectId !== null && o.ctxProjectId === o.selectedId;
}

/**
 * What the overview editor's Save sends, if anything. A restored failed draft is always sent:
 * that failed save may have committed (its answer lost), so even text equal to the base the
 * editor opened from must go out — OverviewSaves then resends it despite matching.
 */
export function overviewToSend(d: Draft<{ text: string }>, restoring: boolean): string | undefined {
  return restoring ? d.value.text : draftChanges(d, ["text"]).text;
}

/** Tasks per status, for the project header: computed from the same list the views render. */
export function statusCounts(tasks: readonly Task[]): Record<Task["status"], number> {
  const out = { todo: 0, in_progress: 0, blocked: 0, done: 0, cancelled: 0 };
  for (const t of tasks) out[t.status]++;
  return out;
}

// ---- project overviews ----------------------------------------------------------------------------

interface OverviewState {
  /** What the user last asked for (shown while saving, and after, until the server catches up). */
  local: string | null;
  /** The newest server version we know, from a PATCH response or a GET. */
  server: { value: string; updatedAt: string } | null;
  inflight: boolean;
  queued: string | null;
  /** The newest text the user asked for when a save failed; kept until retried or discarded. */
  failed: string | null;
  /** Whether an explicit text edit (not just checkbox ticks) is among the saves since idle. */
  edited: boolean;
  /**
   * A save failed after being sent: the server may hold it (its response was lost), so its
   * text is no longer known. Until a save succeeds, every value is sent — even one equal to
   * `server.value` (check, uncheck, lost answer, Retry: the uncheck must still be sent).
   */
  uncertain: boolean;
}

/**
 * What kind of change a save carries. "edit": text the user wrote in the editor (or a retried
 * draft) — always the user's newest writing. "toggle": a checkbox tick, computed from whatever
 * text was SHOWN (after a failure, the server's older text).
 */
export type OverviewChange = "edit" | "toggle";

/**
 * What an overview editor's save is. Text the user typed, or anything done to a restored failed
 * draft (that text IS their writing), is an "edit". A draft changed only by ticking checkboxes
 * in the editor's preview was built on the shown (possibly server's, older) text: a "toggle",
 * which never replaces a kept failed draft.
 */
export const editorChange = (typed: boolean, restoring: boolean): OverviewChange => (typed || restoring ? "edit" : "toggle");

/**
 * Overview (project description) saves, kept PER PROJECT at the workspace level so they survive
 * the overview component unmounting (switching views, switching projects) and remounting.
 *
 * At most one save per project is in flight; newer values queue (only the newest is kept) and
 * every save sends the whole latest text, so quick checkbox ticks can't undo one another. What
 * to show is shown(project): the pending local text while there is one, else the newer of the
 * server version we saved and the project as loaded.
 *
 * A failed save shows the server's text again, but nothing the user wrote is lost: the newest
 * text they asked for (including anything queued behind the failed request) is kept as
 * failedDraft(project) until they retry, edit or discard it.
 */
export class OverviewSaves extends Emitter {
  private states = new Map<string, OverviewState>();
  private readonly save: (projectId: string, value: string) => Promise<Project>;
  private readonly onError: (projectId: string, err: unknown) => void;

  constructor(save: (projectId: string, value: string) => Promise<Project>, onError: (projectId: string, err: unknown) => void) {
    super();
    this.save = save;
    this.onError = onError;
  }

  private state(id: string): OverviewState {
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = { local: null, server: null, inflight: false, queued: null, failed: null, edited: false, uncertain: false }));
    return s;
  }

  /** Forget the server copies seen (the workspace was replaced); the user's drafts stay. */
  reset() {
    for (const s of this.states.values()) s.server = null;
    this.emit();
  }

  /** The text to show for `project` (as currently loaded). */
  shown(project: Pick<Project, "id" | "description" | "updatedAt">): string {
    const s = this.states.get(project.id);
    if (!s) return project.description;
    if (s.local !== null) return s.local;
    return s.server && s.server.updatedAt > project.updatedAt ? s.server.value : project.description;
  }

  /** The text of the last failed save (the user's newest), or null. */
  failedDraft(projectId: string): string | null {
    return this.states.get(projectId)?.failed ?? null;
  }

  /** Forget a failed draft (after the user retried it in the editor, or discarded it). */
  discard(projectId: string) {
    const s = this.states.get(projectId);
    if (s?.failed == null) return;
    s.failed = null;
    this.emit();
  }

  /** Send the failed draft again. */
  retry(project: Pick<Project, "id" | "description" | "updatedAt">): Promise<void> {
    const v = this.failedDraft(project.id);
    if (v === null) return Promise.resolve();
    this.state(project.id).failed = null;
    return this.push(project, v, "edit");
  }

  busy(projectId: string): boolean {
    const s = this.states.get(projectId);
    return !!s && (s.inflight || s.queued !== null);
  }

  push(project: Pick<Project, "id" | "description" | "updatedAt">, value: string, change: OverviewChange): Promise<void> {
    const s = this.state(project.id);
    if (change === "edit") s.edited = true;
    // The project as loaded may be newer than what we last saved (an agent edited it).
    if (!s.server || project.updatedAt > s.server.updatedAt) s.server = { value: project.description, updatedAt: project.updatedAt };
    s.local = value;
    s.queued = value;
    this.emit();
    return this.pump(project.id);
  }

  private async pump(id: string): Promise<void> {
    const s = this.state(id);
    if (s.inflight) return;
    while (s.queued !== null) {
      const v = s.queued;
      s.queued = null;
      if (!s.uncertain && s.server && v === s.server.value) continue;
      s.inflight = true;
      try {
        const saved = await this.save(id, v);
        if (!s.server || saved.updatedAt > s.server.updatedAt) s.server = { value: saved.description, updatedAt: saved.updatedAt };
        s.uncertain = false;
      } catch (err) {
        s.uncertain = true;
        // Show the server's text again, but keep the user's text (s.local already holds
        // anything queued) so it can be retried or restored. A failed batch that included an
        // explicit edit is the user's newest writing: it replaces an older failed draft. A batch
        // of ticks only was built on the shown (server's, older) text: it never replaces one.
        if (s.edited || s.failed === null) s.failed = s.local;
        s.edited = false;
        s.queued = null;
        s.local = null;
        s.inflight = false;
        this.emit();
        this.onError(id, err);
        return;
      }
      s.inflight = false;
    }
    // Idle: the server version is authoritative again (shown() still prefers it over an older GET).
    s.local = null;
    s.edited = false;
    this.emit();
  }
}

// ---- project context loads -------------------------------------------------------------------

/**
 * Loads of "the selected project's context". The project is read from `selected()` when a load
 * STARTS (so a callback left over from an earlier project — a save finishing after the user
 * moved on — refreshes the project on screen, never the old one), and its answer is accepted
 * only if it is the latest load AND that project is still selected when it arrives.
 */
export class ProjectLoads {
  private last = 0;
  private readonly selected: () => string | null;
  constructor(selected: () => string | null) {
    this.selected = selected;
  }
  start(): { n: number; projectId: string | null } {
    return { n: ++this.last, projectId: this.selected() };
  }
  accept(ticket: { n: number; projectId: string | null }): boolean {
    return ticket.n === this.last && ticket.projectId === this.selected();
  }
}

/**
 * What a failed context load means: "gone" (404 — the project was deleted: leave it) or
 * "transient" (offline, 5xx…: keep what is loaded, and every editor open on it, and offer Retry).
 */
export const contextFailure = (err: unknown): "gone" | "transient" => ((err as { status?: number } | null)?.status === 404 ? "gone" : "transient");

// ---- generations ---------------------------------------------------------------------------------

/**
 * A counter of "the current one". Each start (a navigation, an editor opening a record) takes a
 * new generation; an async result started under an older one stands down. Used for:
 *  - navigations: a search jump's lookup acts only if no navigation happened since, so a late
 *    answer can't drag the user back from wherever they went;
 *  - editor sessions: a save or delete completing for note A must not close the editor that
 *    meanwhile opened note B.
 */
export class Generation {
  private n = 0;
  next(): number {
    return ++this.n;
  }
  isCurrent(g: number): boolean {
    return g === this.n;
  }
}

/** URL keys that only mirror typing (the Search view's debounced query): not a navigation. */
const QUERY_SYNC_KEYS = new Set(["s", "types"]);

/**
 * Does this URL update move the user somewhere (project, task, view, mode…)? A query-only sync
 * — the Search box's 150 ms debounce writing ?s= — is not, so it must not cancel a search jump
 * whose lookup is still pending.
 */
export function isNavigation(patch: Record<string, string | null>): boolean {
  return Object.keys(patch).some((k) => !QUERY_SYNC_KEYS.has(k));
}

/**
 * The workspace's navigation generation, with the rules for what moves the user in one place:
 * a URL update (unless query-only), a tab switch, a record opened by hand, and an async lookup that will navigate when it
 * lands (a search jump). A lookup acts only if nothing moved the user since it started.
 */
export class Navigator {
  private gen = new Generation();
  url(patch: Record<string, string | null>) {
    if (isNavigation(patch)) this.gen.next();
  }
  /** Switching the project's tab (Tasks, Notes, Decisions…) moves the user too. */
  tab() {
    this.gen.next();
  }
  /** Opening a note or decision (or a new one) by hand moves the user too, even on the same tab. */
  record() {
    this.gen.next();
  }
  lookup(): number {
    return this.gen.next();
  }
  isCurrent(g: number): boolean {
    return this.gen.isCurrent(g);
  }
}

// ---- cross-project index -----------------------------------------------------------------------------

export const INDEX_PARTS = ["tasks", "notes", "decisions", "links"] as const;
export type IndexPart = (typeof INDEX_PARTS)[number];
export type PartStatus = "idle" | "loading" | "ok" | "failed";

export interface IndexState<T = unknown> {
  data: Record<IndexPart, T[] | null>;
  status: Record<IndexPart, PartStatus>;
  /** Which load round each part's current status belongs to (late answers of old rounds are dropped). */
  round: number;
}

export const EMPTY_INDEX_STATE: IndexState = Object.freeze({
  data: { tasks: null, notes: null, decisions: null, links: null },
  status: { tasks: "idle", notes: "idle", decisions: "idle", links: "idle" },
  round: 0,
}) as IndexState;

/** Start a load round: every part is loading (keeping whatever data it had). */
export function startRound(prev: IndexState, round: number): IndexState {
  return { data: prev.data, status: { tasks: "loading", notes: "loading", decisions: "loading", links: "loading" }, round };
}

/**
 * One part of round `round` settled. Applied the moment it arrives (a slow /links never holds
 * back /tasks); ignored if a newer round has started. A failure keeps the previous data.
 */
export function settlePart(prev: IndexState, round: number, part: IndexPart, result: { ok: true; value: unknown[] } | { ok: false }): IndexState {
  if (round !== prev.round) return prev;
  return {
    ...prev,
    data: result.ok ? { ...prev.data, [part]: result.value } : prev.data,
    status: { ...prev.status, [part]: result.ok ? "ok" : "failed" },
  };
}

export type IndexSummary = "loading" | "complete" | "partial";

export type ProjectsStatus = "loading" | "ok" | "failed";

/**
 * The summary Search and the palette show: the index's, with the project list counted as one
 * more part — projects are searched too. Never "complete" while it is still loading or failed.
 */
export function searchSummary(index: IndexSummary, projects: ProjectsStatus): IndexSummary {
  if (index === "loading" || projects === "loading") return "loading";
  return projects === "failed" ? "partial" : index;
}

/** For the palette and Search: still loading / everything loaded / done, but some parts failed. */
export function summarize(ix: IndexState): IndexSummary {
  const st = INDEX_PARTS.map((p) => ix.status[p]);
  if (st.some((s) => s === "loading" || s === "idle")) return "loading";
  return st.every((s) => s === "ok") ? "complete" : "partial";
}

/** The palette's index status line: what to say, and whether to offer Retry. */
export function indexHint(summary: IndexSummary): { text: string; retry: boolean } | null {
  if (summary === "loading") return { text: "indexing…", retry: false };
  if (summary === "partial") return { text: "Some results couldn’t load", retry: true };
  return null;
}

// ---- writes while offline / restoring ---------------------------------------------------

/**
 * A page served from this machine (localhost, 127.0.0.0/8, ::1, *.localhost) reaches its server
 * without any network, so navigator.onLine === false says nothing about it.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/**
 * Might the server answer? `navigator.onLine === false` is authoritative only for a server
 * elsewhere on the network: a loopback page goes ahead and lets the request itself decide.
 */
export function serverMaybeReachable(online: boolean | undefined, hostname: string | undefined): boolean {
  return online !== false || (hostname !== undefined && isLoopbackHostname(hostname));
}

export const OFFLINE_WRITE_MESSAGE = "You’re offline — changes can’t be saved until this device reaches the Friday server again";
export const STALE_WRITE_CLIENT_MESSAGE = "The workspace was just restored from a backup — wait for it to load, then try again";

/**
 * Why a write must not be sent now (null: send it). Checked BEFORE any optimistic change, so a
 * refused edit never shows as if it were saved. `online` is navigator.onLine: false means the
 * browser knows it has no network; a server that is merely down is caught by the request itself.
 */
export function writeBlocked(state: { online: boolean; stale: boolean }): string | null {
  if (!state.online) return OFFLINE_WRITE_MESSAGE;
  if (state.stale) return STALE_WRITE_CLIENT_MESSAGE;
  return null;
}
