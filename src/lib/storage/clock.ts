/**
 * A stamp for an update: now, but always strictly later than the row's previous `updatedAt`
 * (two writes in the same millisecond, or a clock step backwards, still order). Clients use
 * updatedAt as a record's version to tell a newer copy from an older one, so it only goes up.
 */
import { StorageError } from "./types";

/** The last instant with a four-digit year: past it, toISOString() gives "+010000-…". */
export const MAX_TIMESTAMP_MS = Date.parse("9999-12-31T23:59:59.999Z");

export function laterThan(prev: string | null | undefined, at: Date = new Date()): string {
  const t = at.getTime();
  const p = prev ? Date.parse(prev) : Number.NaN;
  const next = Number.isNaN(p) || t > p ? t : p + 1;
  // A record stamped at the very end (an imported backup can carry one) can't get a later,
  // still-valid stamp; reusing it would make the update invisible to clients (same version).
  if (next > MAX_TIMESTAMP_MS) throw new StorageError("This record's timestamp is at 9999-12-31T23:59:59.999Z and can't advance; recreate it", "conflict");
  return new Date(next).toISOString();
}
