// The planning fields of a task: category, effort, estimate, agent. Pure and client-safe.

export const EFFORTS = ["XS", "S", "M", "L", "XL"] as const;
export type Effort = (typeof EFFORTS)[number];

export const MAX_CATEGORY = 64;
export const MAX_AGENT = 100;

const HOUR = 60;
/** A working day. */
const DAY = 8 * HOUR;
/** Ten working years: past that it's a typo. */
export const MAX_ESTIMATE = 10 * 250 * DAY;
export const ESTIMATE_HINT = 'like "90m", "2h 30m" or "1d 2h" (1d = 8h)';

export const isEstimate = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_ESTIMATE;

/** "1d 2h 30m" → minutes; "" → null (no estimate); undefined when it can't be read. */
export function parseEstimate(text: string): number | null | undefined {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  const m = /^(?:(\d{1,6})\s*d)?\s*(?:(\d{1,7})\s*h)?\s*(?:(\d{1,8})\s*m)?$/.exec(s);
  if (!m) return undefined;
  const minutes = Number(m[1] ?? 0) * DAY + Number(m[2] ?? 0) * HOUR + Number(m[3] ?? 0);
  return isEstimate(minutes) ? minutes : undefined;
}

/** 90 → "1h 30m", 480 → "1d"; what parseEstimate() reads back. */
export function formatEstimate(minutes: number | null): string {
  if (!minutes) return "";
  const parts: [number, string][] = [[Math.floor(minutes / DAY), "d"], [Math.floor((minutes % DAY) / HOUR), "h"], [minutes % HOUR, "m"]];
  return parts.filter(([n]) => n).map(([n, unit]) => `${n}${unit}`).join(" ");
}

/** The distinct values in use, one spelling each (the first seen), sorted. */
export function distinctValues(values: (string | null)[]): string[] {
  const seen = new Map<string, string>();
  for (const v of values) if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
}
