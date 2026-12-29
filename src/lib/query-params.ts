// Parsing for the query parameters added in M3, kept pure (no Next.js imports) so the exact
// validation the routes apply is unit-tested.
//
//   GET /api/v1/tasks   ?priority=high,urgent  ?due=overdue|today|week|none  ?today=YYYY-MM-DD
//                       ?assignee=none  (unassigned; joins the existing kind / kind:name forms)
//   GET /api/v1/search  ?q=  ?types=task,note,…  ?projectId=prj_…  ?limit=1..200

import { DUE_FILTERS, type DueFilter, isYmd, localYmd } from "./dates";
import { SEARCH_TYPES, type SearchType } from "./search";
import { TASK_PRIORITIES, type TaskPriority } from "./storage/types";

export class QueryError extends Error {}

export const MAX_QUERY = 200;
export const MAX_SEARCH_LIMIT = 200;

function csv<T extends string>(p: URLSearchParams, key: string, allowed: readonly T[]): T[] | undefined {
  const raw = p.get(key);
  if (raw === null) return undefined;
  const parts = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (!parts.length) throw new QueryError(`"${key}" must not be empty`);
  for (const v of parts) if (!(allowed as readonly string[]).includes(v)) throw new QueryError(`"${key}" must be among: ${allowed.join(", ")}`);
  return parts as T[];
}

export interface TaskQueryExtras {
  priority?: TaskPriority[];
  /** Absent = no deadline filtering ("all"). */
  due?: Exclude<DueFilter, "all">;
  /** The calendar day "overdue"/"today"/"week" are relative to. */
  today: string;
  unassigned: boolean;
}

/**
 * `today` defaults to the server's local date; a browser passes its own so "today" means the
 * user's day even when the server runs in another timezone.
 */
export function parseTaskQueryExtras(p: URLSearchParams, now: Date = new Date()): TaskQueryExtras {
  const priority = csv(p, "priority", TASK_PRIORITIES);
  const dueRaw = p.get("due");
  let due: TaskQueryExtras["due"];
  if (dueRaw !== null && dueRaw !== "all") {
    if (!(DUE_FILTERS as readonly string[]).includes(dueRaw)) throw new QueryError(`"due" must be one of: ${DUE_FILTERS.join(", ")}`);
    due = dueRaw as TaskQueryExtras["due"];
  }
  const todayRaw = p.get("today");
  if (todayRaw !== null && !isYmd(todayRaw)) throw new QueryError('"today" must be a calendar date (YYYY-MM-DD)');
  return { priority, due, today: todayRaw ?? localYmd(now), unassigned: p.get("assignee") === "none" };
}

export interface SearchQuery {
  q: string;
  types?: SearchType[];
  projectId?: string;
  limit: number;
}

const ID_RE = /^prj_[A-Za-z0-9_-]{4,64}$/;

export function parseSearchQuery(p: URLSearchParams): SearchQuery {
  const q = (p.get("q") ?? "").trim();
  if (!q) throw new QueryError('"q" is required');
  if (q.length > MAX_QUERY) throw new QueryError(`"q" exceeds ${MAX_QUERY} characters`);
  const types = csv(p, "types", SEARCH_TYPES);
  const projectId = p.get("projectId") ?? undefined;
  if (projectId !== undefined && !ID_RE.test(projectId)) throw new QueryError('"projectId" must be an id like prj_xxxxxxxx');
  const limitRaw = p.get("limit");
  let limit = 50;
  if (limitRaw !== null) {
    if (!/^\d{1,4}$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > MAX_SEARCH_LIMIT) {
      throw new QueryError(`"limit" must be an integer from 1 to ${MAX_SEARCH_LIMIT}`);
    }
    limit = Number(limitRaw);
  }
  return { q, types, projectId, limit };
}
