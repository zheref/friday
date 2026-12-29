// Parsing for the query parameters added in M3, kept pure (no Next.js imports) so the exact
// validation the routes apply is unit-tested.
//
//   GET /api/v1/tasks   ?priority=high,urgent  ?due=overdue|today|week|none  ?today=YYYY-MM-DD
//                       ?tz=America/Bogota (IANA zone datetime deadlines are read in)
//                       ?assignee=none  (unassigned; joins the existing kind / kind:name forms)
//   GET /api/v1/search  ?q=  ?types=task,note,…  ?projectId=prj_… or codename  ?limit=1..200

import { isProjectRef } from "./codename";
import { DUE_FILTERS, type DueFilter, isTimeZone, isYmd, localYmd, ymdIn } from "./dates";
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
  /** The timezone datetime deadlines (and a defaulted `today`) are read in; undefined = server's. */
  tz?: string;
  unassigned: boolean;
}

/**
 * `tz` names the caller's timezone: datetime deadlines are bucketed by their calendar day there,
 * and `today` defaults to the current date there. Without `tz`, both use the server's zone.
 * A browser passes both so "today" means the user's day wherever the server runs.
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
  const tzRaw = p.get("tz");
  if (tzRaw !== null && !isTimeZone(tzRaw)) throw new QueryError('"tz" must be an IANA timezone name, e.g. America/Bogota or UTC');
  const tz = tzRaw ?? undefined;
  return { priority, due, today: todayRaw ?? (tz ? ymdIn(now, tz) : localYmd(now)), tz, unassigned: p.get("assignee") === "none" };
}

export interface SearchQuery {
  q: string;
  types?: SearchType[];
  projectId?: string;
  limit: number;
}

export function parseSearchQuery(p: URLSearchParams): SearchQuery {
  const q = (p.get("q") ?? "").trim();
  if (!q) throw new QueryError('"q" is required');
  if (q.length > MAX_QUERY) throw new QueryError(`"q" exceeds ${MAX_QUERY} characters`);
  const types = csv(p, "types", SEARCH_TYPES);
  const projectId = p.get("projectId") ?? undefined;
  if (projectId !== undefined && !isProjectRef(projectId)) throw new QueryError('"projectId" must be a project id like prj_xxxxxxxx or a codename');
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
