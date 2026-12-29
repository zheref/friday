// Calendar-day logic for deadlines. Pure: every function takes "today" explicitly, so the UI,
// the API and the tests agree on what "overdue" means.
//
// Timezone policy (one rule everywhere):
//  * A date-only deadline ("2026-12-31") is that calendar day, in every timezone.
//  * A datetime WITH an offset ("…T02:00:00Z", "…T21:00:00-05:00") is an instant; it falls on
//    the calendar day it is IN THE VIEWER'S timezone. The browser uses its own zone; the API
//    uses `tz=` (IANA name) when the caller sends one, else the server's zone.
//  * A datetime WITHOUT an offset ("2026-12-30T02:00:00") is a floating wall-clock time: it
//    names no zone, so it falls on its own written date, everywhere — never re-read in the
//    zone of whichever machine happens to parse it.
//  `today` and `tz` should describe the same viewer.

import type { Task } from "./storage/types";

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** An explicit UTC offset at the end of an ISO datetime: Z, ±hh:mm or ±hhmm. */
const OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The local calendar date of `d` as YYYY-MM-DD. */
export function localYmd(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Is `v` a real calendar date in YYYY-MM-DD form? */
export function isYmd(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = YMD_RE.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

const ymdFormatters = new Map<string, Intl.DateTimeFormat>();

/** Is `tz` an IANA timezone this runtime knows ("America/Bogota", "UTC")? */
export function isTimeZone(tz: unknown): boolean {
  if (typeof tz !== "string" || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar date of instant `d` in `timeZone` (default: this runtime's local zone). */
export function ymdIn(d: Date, timeZone?: string): string {
  if (!timeZone) return localYmd(d);
  let f = ymdFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    ymdFormatters.set(timeZone, f);
  }
  const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * The calendar day a deadline falls on, as the viewer sees it (see the policy above):
 * date-only is that day; a datetime is converted to `timeZone` (default: local); anything
 * unparseable counts as no deadline.
 */
/**
 * The deadline an inline date input commits: undefined when nothing changed (or the typed date
 * is still incomplete — the input reports "" until every segment is filled), null to clear.
 */
export function deadlineToCommit(typed: string | null, day: string, cleared = false): string | null | undefined {
  if (typed === null) return undefined; // not edited
  if (typed === "") return cleared && day ? null : undefined;
  return typed === day ? undefined : typed;
}

export function deadlineDay(deadline: string | null | undefined, timeZone?: string): string | null {
  if (!deadline) return null;
  if (isYmd(deadline)) return deadline;
  const tAt = deadline.indexOf("T");
  if (tAt !== 10) return null;
  // Floating (no offset): its written date. Never `new Date()` it — that reads it in the zone
  // of the machine running this code, so server and browser would disagree.
  if (!OFFSET_RE.test(deadline)) return isYmd(deadline.slice(0, 10)) ? deadline.slice(0, 10) : null;
  const t = new Date(deadline);
  return Number.isNaN(t.getTime()) ? null : ymdIn(t, timeZone);
}

const toUtc = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). DST-proof. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

export function addDays(ymd: string, n: number): string {
  const t = new Date(toUtc(ymd) + n * 86_400_000);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

// ---- buckets (the Deadlines view) ---------------------------------------------------

export const DEADLINE_BUCKETS = ["overdue", "today", "upcoming", "later", "none"] as const;
export type DeadlineBucket = (typeof DEADLINE_BUCKETS)[number];

export const DEADLINE_BUCKET_LABEL: Record<DeadlineBucket, string> = {
  overdue: "Overdue",
  today: "Today",
  upcoming: "Upcoming · 7 days",
  later: "Later",
  none: "No deadline",
};

/** Days after today that still count as "upcoming" (inclusive). */
export const UPCOMING_DAYS = 7;

export function deadlineBucket(deadline: string | null | undefined, today: string, timeZone?: string): DeadlineBucket {
  const day = deadlineDay(deadline, timeZone);
  if (!day) return "none";
  const n = daysBetween(today, day);
  if (n < 0) return "overdue";
  if (n === 0) return "today";
  if (n <= UPCOMING_DAYS) return "upcoming";
  return "later";
}

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

/** Tasks grouped by bucket; inside a bucket: earliest deadline first, then priority, then title. */
export function groupByDeadline<T extends Pick<Task, "deadline" | "priority" | "title">>(
  tasks: T[],
  today: string,
): Record<DeadlineBucket, T[]> {
  const groups = Object.fromEntries(DEADLINE_BUCKETS.map((b) => [b, [] as T[]])) as Record<DeadlineBucket, T[]>;
  for (const t of tasks) groups[deadlineBucket(t.deadline, today)].push(t);
  const key = (t: T) => deadlineDay(t.deadline) ?? "9999-99-99";
  for (const b of DEADLINE_BUCKETS) {
    groups[b].sort(
      (a, z) =>
        key(a).localeCompare(key(z)) ||
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[z.priority] ||
        a.title.localeCompare(z.title),
    );
  }
  return groups;
}

// ---- filter values (the filter bar and GET /tasks?due=) ----------------------------------

/** "week" = Today + Upcoming (today through today + 7 days). */
export const DUE_FILTERS = ["all", "overdue", "today", "week", "none"] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

export const DUE_FILTER_LABEL: Record<DueFilter, string> = {
  all: "Any time",
  overdue: "Overdue",
  today: "Today",
  week: "This week",
  none: "No deadline",
};

export function matchesDue(deadline: string | null | undefined, due: DueFilter, today: string, timeZone?: string): boolean {
  if (due === "all") return true;
  const b = deadlineBucket(deadline, today, timeZone);
  if (due === "week") return b === "today" || b === "upcoming";
  return b === due;
}

// ---- display -----------------------------------------------------------------------

/** Short label + tone for a task's deadline, relative to today. */
export function deadlineLabel(deadline: string | null | undefined, today: string): { text: string; tone: string } | null {
  const day = deadlineDay(deadline);
  if (!day) return null;
  const n = daysBetween(today, day);
  if (n < 0) return { text: `${day} · ${-n}d overdue`, tone: "text-danger" };
  if (n === 0) return { text: `${day} · today`, tone: "text-amber" };
  if (n === 1) return { text: `${day} · tomorrow`, tone: "text-amber" };
  if (n <= 2) return { text: `${day} · ${n}d`, tone: "text-amber" };
  return { text: day, tone: "text-muted" };
}
