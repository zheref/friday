// Task filters shared by the filter bar, the Deadlines and Assignments views, URL state and
// GET /api/v1/tasks. Pure: no DOM, no storage.

import { DUE_FILTERS, type DueFilter, matchesDue } from "./dates";
import { fold } from "./search";
import { TASK_PRIORITIES, TASK_STATUSES, type Task, type TaskPriority, type TaskStatus } from "./storage/types";

/** "self" is the workspace owner (labelled with ownerLabel() in the UI). */
export const WHO_FILTERS = ["all", "self", "agent", "person", "unassigned"] as const;
export type WhoFilter = (typeof WHO_FILTERS)[number];

export const WHO_FILTER_LABEL = (owner: string): Record<WhoFilter, string> => ({
  all: "Everyone",
  self: owner,
  agent: "AI agents",
  person: "People",
  unassigned: "Unassigned",
});

export interface TaskFilters {
  /** Free text over title, body and assignee names (every word must match). */
  q: string;
  /** Explicit statuses. Empty = all OPEN statuses (plus finished ones when `done`). */
  status: TaskStatus[];
  priority: TaskPriority[];
  who: WhoFilter;
  due: DueFilter;
  /** Show done/cancelled tasks when no explicit status is chosen. */
  done: boolean;
}

export const DEFAULT_FILTERS: TaskFilters = Object.freeze({ q: "", status: [], priority: [], who: "all", due: "all", done: false }) as TaskFilters;

export const isFinished = (s: TaskStatus) => s === "done" || s === "cancelled";

export function matchesWho(task: Pick<Task, "assignees">, who: WhoFilter): boolean {
  if (who === "all") return true;
  if (who === "unassigned") return task.assignees.length === 0;
  return task.assignees.some((a) => a.kind === who);
}

export function matchesText(task: Pick<Task, "title" | "body" | "assignees">, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([task.title, task.body, ...task.assignees.map((a) => `@${a.name} ${a.kind}`)].join("\n"));
  return words.every((w) => hay.includes(w));
}

export function filterTasks<T extends Task>(tasks: T[], f: TaskFilters, today: string): T[] {
  return tasks.filter(
    (t) =>
      (f.status.length ? f.status.includes(t.status) : f.done || !isFinished(t.status)) &&
      (!f.priority.length || f.priority.includes(t.priority)) &&
      matchesWho(t, f.who) &&
      matchesDue(t.deadline, f.due, today) &&
      matchesText(t, f.q),
  );
}

/** How many filters differ from the defaults (for the "Filters · 2" badge). */
export function activeFilterCount(f: TaskFilters): number {
  return (
    (f.q.trim() ? 1 : 0) +
    (f.status.length ? 1 : 0) +
    (f.priority.length ? 1 : 0) +
    (f.who !== "all" ? 1 : 0) +
    (f.due !== "all" ? 1 : 0) +
    (f.done ? 1 : 0)
  );
}

// ---- URL state ---------------------------------------------------------------------
//
// ?q=text&status=todo,blocked&priority=high,urgent&who=agent&due=week&done=1
// Unknown or invalid values are dropped (a hand-edited URL never breaks the page).

const csv = <T extends string>(raw: string | null, allowed: readonly T[]): T[] =>
  raw ? [...new Set(raw.split(",").map((s) => s.trim()).filter((s): s is T => (allowed as readonly string[]).includes(s)))] : [];

const one = <T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T =>
  raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;

export function filtersFromParams(p: URLSearchParams): TaskFilters {
  return {
    q: (p.get("q") ?? "").slice(0, 200),
    status: csv(p.get("status"), TASK_STATUSES),
    priority: csv(p.get("priority"), TASK_PRIORITIES),
    who: one(p.get("who"), WHO_FILTERS, "all"),
    due: one(p.get("due"), DUE_FILTERS, "all"),
    done: p.get("done") === "1",
  };
}

/** A copy of `p` with the filter keys replaced; defaults are omitted so URLs stay short. */
export function filtersToParams(f: TaskFilters, p: URLSearchParams = new URLSearchParams()): URLSearchParams {
  const out = new URLSearchParams(p);
  const set = (k: string, v: string | null) => (v ? out.set(k, v) : out.delete(k));
  set("q", f.q.trim() ? f.q : null);
  set("status", f.status.length ? f.status.join(",") : null);
  set("priority", f.priority.length ? f.priority.join(",") : null);
  set("who", f.who !== "all" ? f.who : null);
  set("due", f.due !== "all" ? f.due : null);
  set("done", f.done ? "1" : null);
  return out;
}

export function toggleIn<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

/**
 * The filters a view that COUNTS open vs done (Assignments) should load with: the same filters,
 * but finished tasks included — hiding them first would report "1 open · 0 done" for an agent
 * with five finished tasks. An explicit status choice is kept as is: it means exactly that.
 */
export function withFinished(f: TaskFilters): TaskFilters {
  return f.status.length ? f : { ...f, done: true };
}
