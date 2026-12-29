// Pure state helpers for the workspace UI: which copy of a record to trust, which fields an edit
// really changed, where a deep link lands, how the keyboard cursor follows a task, and how the
// cross-project index loads in parts. No React, so each is unit-tested directly.

import { filtersFromParams, filtersToParams } from "./filters";
import type { Decision, Note, ProjectLink, Task } from "./storage/types";

// ---- freshness ----------------------------------------------------------------------------

/** The newer of two copies of the same record (by updatedAt; ties keep `a`). */
export function freshest<T extends { updatedAt: string }>(a: T | null | undefined, b: T | null | undefined): T | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}

/**
 * Guards async loads against out-of-order answers: take a ticket before the request, and keep
 * the answer only if no newer ticket was taken since (the user moved on to another project, or
 * a later refresh superseded this one).
 */
export class Latest {
  private n = 0;
  take(): number {
    return ++this.n;
  }
  isCurrent(ticket: number): boolean {
    return ticket === this.n;
  }
}

// ---- edits ------------------------------------------------------------------------------------

export const TASK_EDIT_FIELDS = ["title", "body", "status", "priority", "deadline", "assignees"] as const;
type EditField = (typeof TASK_EDIT_FIELDS)[number];
export type TaskEdit = Partial<Pick<Task, EditField>>;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const norm = (f: EditField, v: unknown) => (f === "deadline" ? v || null : v);

/**
 * Only the fields the user actually changed, relative to the copy the editor STARTED from (not
 * the copy now on screen). Saving then never re-sends — and so never reverts — a field someone
 * else (an agent via the CLI, another tab) changed meanwhile.
 */
export function editedFields(draft: Pick<Task, EditField>, original: Pick<Task, EditField>): TaskEdit {
  const out: Record<string, unknown> = {};
  for (const f of TASK_EDIT_FIELDS) if (!same(norm(f, draft[f]), norm(f, original[f]))) out[f] = norm(f, draft[f]);
  return out as TaskEdit;
}

/**
 * Rebase an open editor onto a newer copy of its task: fields the user hasn't touched take the
 * new value; fields they edited keep the edit. Returns the new draft.
 */
export function rebaseDraft<T extends Pick<Task, EditField>>(draft: T, startedFrom: Pick<Task, EditField>, incoming: T): T {
  const next = { ...incoming };
  for (const f of TASK_EDIT_FIELDS) if (!same(norm(f, draft[f]), norm(f, startedFrom[f]))) (next as Record<string, unknown>)[f] = draft[f];
  return next;
}

// ---- deep links --------------------------------------------------------------------------------

export interface DeepLink {
  kind: "note" | "decision";
  id: string;
  /** The project the target lives in. Nothing happens until THAT project's context is loaded. */
  projectId: string;
}

export type DeepLinkResolution<T> = { state: "wait" } | { state: "open"; item: T } | { state: "missing" };

/**
 * Where a palette/search jump to a note or decision lands, given the context currently loaded.
 * "wait" while another project's context is still on screen (the jump keeps its target);
 * "open" once the right context is here and has the record; "missing" if it doesn't (deleted).
 */
export function resolveDeepLink<T extends Note | Decision>(link: DeepLink | null, loadedProjectId: string | null, items: T[], kind: DeepLink["kind"]): DeepLinkResolution<T> {
  if (!link || link.kind !== kind || loadedProjectId !== link.projectId) return { state: "wait" };
  const item = items.find((x) => x.id === link.id);
  return item ? { state: "open", item } : { state: "missing" };
}

// ---- keyboard cursor ------------------------------------------------------------------------------

/** The row the cursor is on: the selected task's row, else the first. */
export function cursorIndex(list: { id: string }[], selectedId: string | null): number {
  if (!selectedId) return 0;
  const i = list.findIndex((t) => t.id === selectedId);
  return i === -1 ? 0 : i;
}

/** The task id the cursor lands on after moving `delta` rows (clamped). */
export function moveCursor(list: { id: string }[], selectedId: string | null, delta: number): string | null {
  if (!list.length) return null;
  const i = Math.max(0, Math.min(cursorIndex(list, selectedId) + delta, list.length - 1));
  return list[i].id;
}

/** A stable key of the FILTER values in a URL — unaffected by ?task=, ?p=, ?view=… */
export function filterKey(params: URLSearchParams): string {
  return filtersToParams(filtersFromParams(params)).toString();
}

// ---- cross-project index ----------------------------------------------------------------------------

export const INDEX_PARTS = ["tasks", "notes", "decisions", "links"] as const;
export type IndexPart = (typeof INDEX_PARTS)[number];

export interface WorkspaceIndex {
  tasks: Task[] | null;
  notes: Note[] | null;
  decisions: Decision[] | null;
  links: ProjectLink[] | null;
  /** Parts whose LAST load failed (the previous value, if any, is kept and shown). */
  failed: IndexPart[];
}

export const EMPTY_INDEX: WorkspaceIndex = Object.freeze({ tasks: null, notes: null, decisions: null, links: null, failed: [] }) as WorkspaceIndex;

/**
 * Merge one round of independent loads: every part that loaded replaces its old value; a part
 * that failed keeps its previous value (stale beats nothing) and is listed in `failed`.
 */
export function mergeIndex(prev: WorkspaceIndex, results: Record<IndexPart, PromiseSettledResult<unknown[]>>): WorkspaceIndex {
  const next: WorkspaceIndex = { ...prev, failed: [] };
  for (const part of INDEX_PARTS) {
    const r = results[part];
    if (r.status === "fulfilled") (next as unknown as Record<string, unknown>)[part] = r.value;
    else next.failed.push(part);
  }
  return next;
}

/** Can the task views (Deadlines, Assignments) render? */
export const tasksReady = (ix: WorkspaceIndex) => ix.tasks !== null;
/** Is everything the palette and Search use loaded, and fresh? */
export const indexComplete = (ix: WorkspaceIndex) => INDEX_PARTS.every((p) => ix[p] !== null) && !ix.failed.length;

// ---- coalesced saves ------------------------------------------------------------------------------------

/**
 * Saves a value that can change faster than it saves (an overview whose checkboxes are ticked
 * in quick succession). At most one save is in flight; while it runs, later values coalesce and
 * only the newest is sent next. Every save sends the WHOLE latest value, so no tick is lost. On
 * failure `onError` gets the last value the server confirmed, to show again.
 */
export class CoalescingSaver<T> {
  private inflight = false;
  private queued: { v: T } | null = null;
  private confirmed: T;
  private readonly save: (v: T) => Promise<boolean>;
  private readonly onError: (confirmed: T) => void;

  constructor(confirmed: T, save: (v: T) => Promise<boolean>, onError: (confirmed: T) => void) {
    this.confirmed = confirmed;
    this.save = save;
    this.onError = onError;
  }

  /** Something is being saved or waiting to be. */
  get busy() {
    return this.inflight || this.queued !== null;
  }

  /** The server's value changed outside this saver (a refresh): adopt it as confirmed. */
  reset(confirmed: T) {
    if (!this.busy) this.confirmed = confirmed;
  }

  push(v: T): Promise<void> {
    this.queued = { v };
    return this.pump();
  }

  private async pump(): Promise<void> {
    if (this.inflight) return;
    while (this.queued) {
      const { v } = this.queued;
      this.queued = null;
      if (v === this.confirmed) continue;
      this.inflight = true;
      let ok = false;
      try {
        ok = await this.save(v);
      } catch {
        ok = false;
      }
      this.inflight = false;
      if (ok) this.confirmed = v;
      else {
        // Drop anything queued on top of a failed save: it was computed from the failed value.
        this.queued = null;
        this.onError(this.confirmed);
      }
    }
  }
}
