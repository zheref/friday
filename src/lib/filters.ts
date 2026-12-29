// Task filters shared by the filter bar, the Deadlines and Assignments views, URL state and
// GET /api/v1/tasks. Pure: no DOM, no storage.

import { DUE_FILTERS, type DueFilter, matchesDue } from "./dates";
import { fold, foldCached, reserveFoldCache } from "./search";
import { TASK_PRIORITIES, type Task, type TaskPriority, type TaskStatus } from "./storage/types";
import { type Effort, EFFORTS } from "./task-fields";
import { isFinished, parseTaskStatus } from "./task-status.mjs";

export { isFinished };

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
  /** One category or agent, whatever the case; "" is any. */
  category: string;
  agent: string;
  effort: Effort[];
  /** Show completed tasks when no explicit status is chosen. */
  done: boolean;
}

export const DEFAULT_FILTERS: TaskFilters = Object.freeze({ q: "", status: [], priority: [], who: "all", due: "all", category: "", agent: "", effort: [], done: false }) as TaskFilters;

export function matchesWho(task: Pick<Task, "assignees">, who: WhoFilter): boolean {
  if (who === "all") return true;
  if (who === "unassigned") return task.assignees.length === 0;
  return task.assignees.some((a) => a.kind === who);
}

const sameText = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.trim().toLowerCase();

/** The planning filters: category, effort and agent. */
export function matchesPlanning(t: Pick<Task, "category" | "effort" | "agent">, f: Pick<TaskFilters, "category" | "effort" | "agent">): boolean {
  return (!f.category.trim() || sameText(t.category, f.category)) && (!f.agent.trim() || sameText(t.agent, f.agent)) && (!f.effort.length || (t.effort !== null && f.effort.includes(t.effort)));
}

const queryWords = (q: string) => fold(q).split(/\s+/).filter(Boolean);

/**
 * Every query word appears in the title, an assignee ("@name kind") or the body. Each part is
 * folded on its own (a word has no whitespace, so it can't span parts) and the body's fold is
 * cached by its text (search.ts's foldCached): a keystroke re-folds only what changed, not
 * every task body — 500 × 8 KB of CJK text was ~690 ms per query.
 */
function matchesWords(task: Pick<Task, "title" | "body" | "assignees">, words: string[]): boolean {
  if (!words.length) return true;
  // Cheapest first; the body is folded only for a word neither the title nor an assignee has
  // ("task" matching every "Task 12" title must not fold 500 × 8 KB bodies).
  const title = fold(task.title);
  let who: string | null = null;
  let body: string | null = null;
  return words.every(
    (w) =>
      title.includes(w) ||
      (who ??= fold(task.assignees.map((a) => `@${a.name} ${a.kind}`).join("\n"))).includes(w) ||
      (body ??= foldCached(task.body)).includes(w),
  );
}

export function matchesText(task: Pick<Task, "title" | "body" | "assignees">, q: string): boolean {
  return matchesWords(task, queryWords(q));
}

export function filterTasks<T extends Task>(tasks: T[], f: TaskFilters, today: string): T[] {
  const words = queryWords(f.q);
  if (words.length) reserveFoldCache("filters", tasks.length);
  return tasks.filter(
    (t) =>
      (f.status.length ? f.status.includes(t.status) : f.done || !isFinished(t.status)) &&
      (!f.priority.length || f.priority.includes(t.priority)) &&
      matchesWho(t, f.who) &&
      matchesDue(t.deadline, f.due, today) &&
      matchesPlanning(t, f) &&
      matchesWords(t, words),
  );
}

/**
 * One filtering pass for a view that also shows finished tasks (Assignments): `all` is
 * filterTasks(withFinished(f)) — what the view lists — and `matching` the subset filterTasks(f)
 * would give — what the summary counts. (Filtering twice per render folded every body twice.)
 */
export function filterWithFinished<T extends Task>(tasks: T[], f: TaskFilters, today: string): { all: T[]; matching: T[] } {
  const all = filterTasks(tasks, withFinished(f), today);
  const matching = f.status.length || f.done ? all : all.filter((t) => !isFinished(t.status));
  return { all, matching };
}

/** How many filters differ from the defaults (for the "Filters · 2" badge). */
export function activeFilterCount(f: TaskFilters): number {
  return (
    (f.q.trim() ? 1 : 0) +
    (f.status.length ? 1 : 0) +
    (f.priority.length ? 1 : 0) +
    (f.who !== "all" ? 1 : 0) +
    (f.due !== "all" ? 1 : 0) +
    (f.category ? 1 : 0) +
    (f.agent ? 1 : 0) +
    (f.effort.length ? 1 : 0) +
    (f.done ? 1 : 0)
  );
}

// ---- URL state ---------------------------------------------------------------------
//
// ?q=text&status=pending,ongoing&priority=high,urgent&who=agent&due=week&category=Backend&effort=S,M&agent=claude&done=1
// Statuses from before the six are translated, so old bookmarks keep working.
// Unknown or invalid values are dropped (a hand-edited URL never breaks the page).

const csv = <T extends string>(raw: string | null, allowed: readonly T[]): T[] =>
  raw ? [...new Set(raw.split(",").map((s) => s.trim()).filter((s): s is T => (allowed as readonly string[]).includes(s)))] : [];

const one = <T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T =>
  raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;

export function filtersFromParams(p: URLSearchParams): TaskFilters {
  return {
    q: (p.get("q") ?? "").slice(0, 200),
    status: [...new Set((p.get("status") ?? "").split(",").flatMap((s) => parseTaskStatus(s)?.status ?? []))],
    priority: csv(p.get("priority"), TASK_PRIORITIES),
    who: one(p.get("who"), WHO_FILTERS, "all"),
    due: one(p.get("due"), DUE_FILTERS, "all"),
    category: (p.get("category") ?? "").slice(0, 100),
    agent: (p.get("agent") ?? "").slice(0, 100),
    effort: csv(p.get("effort"), EFFORTS),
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
  set("category", f.category || null);
  set("agent", f.agent || null);
  set("effort", f.effort.length ? f.effort.join(",") : null);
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
