// Recurring action items: which days they fall on, and what is due, overdue or coming up. Pure and
// client-safe: every function takes the time explicitly.
//
// An occurrence is named by its period key: the calendar day (YYYY-MM-DD) it is scheduled on, in
// the item's own timezone. Times are compared as wall-clock text in that zone, so daylight-saving
// changes need no special case.
import { addDays, isTimeZone, isYmd, ymdIn } from "./dates";

export const CADENCES = ["daily", "weekly", "monthly"] as const;
export type Cadence = (typeof CADENCES)[number];
export const OCCURRENCE_STATUSES = ["done", "skipped"] as const;
export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number];
export const DUE_WINDOWS = ["today", "week"] as const;
export type DueWindow = (typeof DUE_WINDOWS)[number];

export const DEFAULT_TIMEZONE = "America/Bogota";
export const MAX_RECURRING_NOTES = 20_000;
export const MAX_OCCURRENCE_NOTE = 2000;
export const WEEKDAY_LABEL = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** "This week": today and the six days after it. */
export const WEEK_DAYS = 7;
/** Far enough back to reach the previous occurrence of any cadence (monthly is at most 31 days). */
export const LOOKBACK_DAYS = 32;

export interface Schedule {
  cadence: Cadence;
  /** 0 = Sunday … 6 = Saturday, sorted; empty unless weekly. */
  weekdays: number[];
  /** 1–31; null unless monthly. Shorter months use their last day. */
  monthDay: number | null;
}

export interface RecurringItem extends Schedule {
  id: string;
  projectId: string;
  title: string;
  notes: string; // Markdown
  timeOfDay: string | null; // "HH:MM", in `timezone`
  timezone: string; // IANA
  active: boolean;
  /** Since when this schedule has been running: created, resumed, or last given other days. */
  scheduledSince: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecurringOccurrence {
  id: string;
  recurringItemId: string;
  periodKey: string;
  status: OccurrenceStatus;
  note: string | null;
  actedAt: string;
}

export const isTimeOfDay = (v: unknown): v is string => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
export const isWeekdays = (v: unknown): v is number[] => Array.isArray(v) && v.length <= 7 && v.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) && new Set(v).size === v.length;
export const isMonthDay = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 31;
export { isTimeZone, isYmd };

/** Why these don't make a schedule, or null. */
export function scheduleProblem(s: Schedule): string | null {
  if (s.cadence === "weekly" ? !s.weekdays.length : s.weekdays.length) return s.cadence === "weekly" ? '"weekdays" is required for a weekly item (0 = Sunday … 6 = Saturday)' : '"weekdays" is only for a weekly item';
  if ((s.cadence === "monthly") !== (s.monthDay !== null)) return s.cadence === "monthly" ? '"monthDay" (1–31) is required for a monthly item' : '"monthDay" is only for a monthly item';
  return null;
}

/** Whether an update starts the schedule afresh: days before it were never missed under the new one. */
export function restartsSchedule(cur: RecurringItem, next: Schedule & Pick<RecurringItem, "timezone" | "active">): boolean {
  if (next.active && !cur.active) return true;
  return next.cadence !== cur.cadence || next.monthDay !== cur.monthDay || next.timezone !== cur.timezone || next.weekdays.join() !== cur.weekdays.join();
}

/** `cur` with a change applied: changing the cadence drops what only the old one used. */
export function mergeSchedule(cur: Schedule | null, change: Partial<Schedule>): Schedule {
  const cadence = change.cadence ?? cur?.cadence ?? "daily";
  return {
    cadence,
    weekdays: [...(change.weekdays ?? (cadence === "weekly" ? (cur?.weekdays ?? []) : []))].sort((a, b) => a - b),
    monthDay: change.monthDay !== undefined ? change.monthDay : cadence === "monthly" ? (cur?.monthDay ?? null) : null,
  };
}

const parts = (ymd: string) => ymd.split("-").map(Number) as [number, number, number];

export function isScheduledOn(s: Schedule, ymd: string): boolean {
  if (s.cadence === "daily") return true;
  const [y, m, d] = parts(ymd);
  if (s.cadence === "weekly") return s.weekdays.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay());
  return d === Math.min(s.monthDay ?? 0, new Date(Date.UTC(y, m, 0)).getUTCDate());
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** The wall clock at `now` in a timezone. */
export function wallClock(now: Date, timezone: string): { day: string; time: string } {
  let f = clocks.get(timezone);
  if (!f) clocks.set(timezone, (f = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })));
  return { day: ymdIn(now, timezone), time: f.format(now) };
}

/** The latest scheduled day strictly before `day`, no earlier than the schedule itself. */
function previousDay(item: RecurringItem, day: string): string | null {
  const first = ymdIn(new Date(item.scheduledSince), item.timezone);
  for (let i = 1; i <= LOOKBACK_DAYS; i++) {
    const d = addDays(day, -i);
    if (d < first) return null;
    if (isScheduledOn(item, d)) return d;
  }
  return null;
}

/** The occurrence "done" means when no day is named: today's, else the latest one before it. None while paused. */
export function currentPeriod(item: RecurringItem, now: Date): string | null {
  if (!item.active) return null;
  const { day } = wallClock(now, item.timezone);
  return isScheduledOn(item, day) ? day : previousDay(item, day);
}

export type DueState = "overdue" | "due" | "upcoming" | OccurrenceStatus;
export interface DueOccurrence {
  item: RecurringItem;
  periodKey: string;
  /** Today in the item's timezone, from the server: a browser may not know that zone. */
  today: string;
  state: DueState;
  /** What was recorded for it, once done or skipped. */
  occurrence: RecurringOccurrence | null;
}

/**
 * What active items have in the window. "today": today's occurrence, plus the latest earlier one
 * while nobody has acted on it. "week" adds the next six days. Only the LATEST missed occurrence
 * is listed: a daily item ignored for a month is one overdue row, not thirty. An earlier one acted
 * on today stays listed, so it can still be undone.
 */
export function dueOccurrences(items: RecurringItem[], occurrences: RecurringOccurrence[], now: Date, window: DueWindow): DueOccurrence[] {
  const acted = new Map(occurrences.map((o) => [`${o.recurringItemId}|${o.periodKey}`, o]));
  const out: DueOccurrence[] = [];
  for (const item of items) {
    if (!item.active) continue;
    const clock = wallClock(now, item.timezone);
    const add = (periodKey: string, open: DueState) => {
      const occurrence = acted.get(`${item.id}|${periodKey}`) ?? null;
      out.push({ item, periodKey, today: clock.day, state: occurrence?.status ?? open, occurrence });
    };
    const before = previousDay(item, clock.day);
    if (before) {
      const o = acted.get(`${item.id}|${before}`);
      if (!o || ymdIn(new Date(o.actedAt), item.timezone) === clock.day) add(before, "overdue");
    }
    if (isScheduledOn(item, clock.day)) add(clock.day, item.timeOfDay !== null && clock.time >= item.timeOfDay ? "overdue" : "due");
    for (let i = 1; window === "week" && i < WEEK_DAYS; i++) {
      const d = addDays(clock.day, i);
      if (isScheduledOn(item, d)) add(d, "upcoming");
    }
  }
  const rank: Record<DueState, number> = { overdue: 0, due: 1, upcoming: 2, done: 3, skipped: 3 };
  const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      text(a.periodKey, b.periodKey) ||
      text(a.item.timeOfDay ?? "99", b.item.timeOfDay ?? "99") ||
      a.item.title.localeCompare(b.item.title) ||
      text(a.item.id, b.item.id),
  );
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th")}`;

/** "Weekly on Mon, Thu · 09:00" */
export function describeSchedule(item: Schedule & { timeOfDay: string | null }): string {
  const when =
    item.cadence === "daily" ? "Daily" : item.cadence === "weekly" ? `Weekly on ${item.weekdays.map((d) => WEEKDAY_LABEL[d]).join(", ")}` : `Monthly on the ${ordinal(item.monthDay ?? 1)}`;
  return item.timeOfDay ? `${when} · ${item.timeOfDay}` : when;
}

/**
 * The occurrence a card's one toggle is about: the latest one whose day has come. The state doesn't
 * tell: a coming day that was marked ahead of time is "done" or "skipped", not "upcoming".
 */
export function activeOccurrence<T extends Pick<DueOccurrence, "periodKey" | "today">>(due: readonly T[]): T | null {
  return due.filter((d) => d.periodKey <= d.today).reduce<T | null>((a, d) => (!a || d.periodKey > a.periodKey ? d : a), null);
}

/**
 * A record of a day the schedule no longer includes. It is only shown: undoing it would delete it
 * for good, since such a day can't be marked again.
 */
export const recordIsFinal = ({ item, periodKey, occurrence }: Pick<DueOccurrence, "item" | "periodKey" | "occurrence">): boolean => occurrence !== null && !isScheduledOn(item, periodKey);

/** Missed occurrences listed in an item's own history (the due list shows only the latest). */
export const TIMELINE_MISSED = 7;

/** One item's occurrences, newest first: the next one, today's, the latest missed ones, and every recorded one. */
export function itemTimeline(item: RecurringItem, history: RecurringOccurrence[], now: Date): Omit<DueOccurrence, "item">[] {
  const { day: today, time } = wallClock(now, item.timezone);
  const rows = new Map<string, Omit<DueOccurrence, "item">>(history.map((o) => [o.periodKey, { periodKey: o.periodKey, today, state: o.status, occurrence: o }]));
  if (item.active) {
    const open = (periodKey: string, state: DueState) => void (rows.has(periodKey) || rows.set(periodKey, { periodKey, today, state, occurrence: null }));
    if (isScheduledOn(item, today)) open(today, item.timeOfDay !== null && time >= item.timeOfDay ? "overdue" : "due");
    const next = Array.from({ length: LOOKBACK_DAYS }, (_, i) => addDays(today, i + 1)).find((d) => isScheduledOn(item, d));
    if (next) open(next, "upcoming");
    let missed = 0;
    for (let d = previousDay(item, today); d && missed < TIMELINE_MISSED; d = previousDay(item, d)) {
      if (!rows.has(d)) missed++;
      open(d, "overdue");
    }
  }
  return [...rows.values()].sort((a, b) => (a.periodKey < b.periodKey ? 1 : -1));
}
