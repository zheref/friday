// Pure state helpers for the workspace UI: which fields an edit really changed, where a deep
// link lands, and how the keyboard cursor follows a task. No React, so each is unit-tested
// directly. (Server data, optimistic state and the index live in client-store.ts.)

import { filtersFromParams, filtersToParams } from "./filters";
import { type Draft, draftChanges } from "./draft";
import type { Decision, Note, Task } from "./storage/types";

// ---- edits ------------------------------------------------------------------------------------

export const TASK_EDIT_FIELDS = ["title", "body", "status", "priority", "deadline", "assignees", "category", "effort", "estimateMinutes", "agent"] as const;
type EditField = (typeof TASK_EDIT_FIELDS)[number];
export type TaskEdit = Partial<Pick<Task, EditField>>;

const norm = (f: keyof Task, v: unknown) => (f === "deadline" ? v || null : f === "category" || f === "agent" ? (v as string | null)?.trim() || null : v);

/**
 * What the task panel's Save sends: only fields the user touched (draft.ts revisions) that differ
 * from the newest server copy. Never a field someone else (an agent, another tab) changed.
 */
export function taskChanges(d: Draft<Task>, uncertain: ReadonlySet<string> = new Set()): TaskEdit {
  const out = draftChanges(d, TASK_EDIT_FIELDS, norm) as TaskEdit;
  // Fields of a save that failed after being sent: the server may hold that save (its answer
  // was lost), so the base can't be trusted for them — send the user's value even if it equals
  // it (save B over A, revert to A, B commits but its answer is lost: A must still be sent).
  for (const f of TASK_EDIT_FIELDS) if (uncertain.has(f) && f in d.revs) (out as Record<string, unknown>)[f] = norm(f, d.value[f]);
  return out;
}

/**
 * Touched fields that a save of `changes` leaves out because they hold the server's value again.
 * Closing their editor must let go of them, or they would ignore every later change made elsewhere.
 */
export const settledFields = <T extends object>(d: Draft<T>, changes: object, wanted: (k: string) => boolean = () => true): (keyof T)[] =>
  (Object.keys(d.revs) as (keyof T)[]).filter((k) => wanted(k as string) && !(k in changes));

// ---- deep links --------------------------------------------------------------------------------

export interface DeepLink<T extends Note | Decision = Note | Decision> {
  kind: "note" | "decision";
  /** The record as just FETCHED from the server (not a copy from a possibly stale context). */
  item: T;
  /** The project it lives in. Nothing happens until THAT project's context is on screen. */
  projectId: string;
}

/**
 * Open the jump's record once its own project's context is on screen; until then, wait (the
 * link keeps its target). The record opened is the freshly fetched one, so a same-project jump
 * to a note an agent just created or changed opens the current version, never a stale copy.
 */
export function resolveDeepLink<T extends Note | Decision>(link: DeepLink | null, loadedProjectId: string | null, kind: DeepLink["kind"]): T | null {
  if (!link || link.kind !== kind || loadedProjectId !== link.projectId) return null;
  return link.item as T;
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

/**
 * The URL patch for the palette's "See all results": the Search view with this query and NO
 * type filter. The palette searched every type; keeping a stale ?types= from an earlier visit
 * (Notes only, say) would show "no matches" for the task the palette just found.
 */
export const seeAllResults = (s: string) => ({ view: "search", s, task: null, types: null }) as const;
