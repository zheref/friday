// Pure state helpers for the workspace UI: which fields an edit really changed, where a deep
// link lands, and how the keyboard cursor follows a task. No React, so each is unit-tested
// directly. (Server data, optimistic state and the index live in client-store.ts.)

import { filtersFromParams, filtersToParams } from "./filters";
import type { Decision, Note, Task } from "./storage/types";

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

/** Only the fields of a note/decision form that differ from the copy the editor opened. */
export function changedFields<T extends object>(form: T, opened: Partial<T>): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(form) as (keyof T)[]) if (form[k] !== opened[k]) out[k] = form[k];
  return out;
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

