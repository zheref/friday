/**
 * A stamp for an update: now, but always strictly later than the row's previous `updatedAt`
 * (two writes in the same millisecond, or a clock step backwards, still order). Clients use
 * updatedAt as a record's version to tell a newer copy from an older one, so it only goes up.
 */
export function laterThan(prev: string | null | undefined, at: Date = new Date()): string {
  const t = at.getTime();
  const p = prev ? Date.parse(prev) : Number.NaN;
  return new Date(Number.isNaN(p) || t > p ? t : p + 1).toISOString();
}
