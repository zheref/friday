// Limits shared by the API validators and the backup validator, so anything the API accepts
// can always be exported AND restored.

export const MAX_METADATA_BYTES = 64 * 1024;

/** Serialized size of a metadata object in UTF-8 bytes (the unit MAX_METADATA_BYTES is in). */
export function metadataBytes(meta: unknown): number {
  return new TextEncoder().encode(JSON.stringify(meta)).length;
}

/**
 * The invariant every stored attachment filename satisfies (createAttachment reduces uploads to
 * this): a single path segment, no separators, no control characters, not "." / "..", ≤255 chars.
 */
export function isSafeFilename(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 255 &&
    name.trim() === name &&
    name !== "." &&
    name !== ".." &&
    !/[\\/\u0000-\u001f\u007f]/.test(name)
  );
}

/**
 * Reduce any client-supplied filename to the safe invariant above. Truncates by code point (never
 * splitting a surrogate pair) and trims AFTER truncating, so the result always satisfies
 * isSafeFilename().
 */
export function toSafeFilename(name: string): string {
  const base = String(name).split(/[\\/]/).pop() ?? "";
  const clean = Array.from(base.replace(/[\u0000-\u001f\u007f]/g, "").trim()).slice(0, 255).join("").trim();
  return isSafeFilename(clean) ? clean : "file";
}

// ---- task fields: one definition for API writes AND backup restore ---------------

export const MAX_ASSIGNEES = 20;
export const MAX_ASSIGNEE_NAME = 120;

/** YYYY-MM-DD, or an ISO datetime (minutes required, seconds/ms/offset optional). */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))?)?$/;
/**
 * Stored timestamps, exactly as Date#toISOString() writes them: UTC with milliseconds
 * (YYYY-MM-DDTHH:mm:ss.sssZ). One fixed width is what makes SQLite's text ordering chronological —
 * with optional fractions "…00:00:00Z" would sort after "…00:00:00.500Z".
 */
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Real calendar dates only. Date.parse normalises some impossible dates (2026-02-30 → March 2)
 * and accepts non-ISO forms (12/31/2026), so every component is checked explicitly.
 */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const [, y, mo, d, h, mi, s, oh, om] = m;
  const year = Number(y);
  const month = Number(mo);
  if (month < 1 || month > 12) return false;
  if (Number(d) < 1 || Number(d) > daysInMonth(year, month)) return false;
  if (h !== undefined && (Number(h) > 23 || Number(mi) > 59)) return false;
  if (s !== undefined && Number(s) > 59) return false;
  if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) return false;
  return true;
}

/** createdAt/updatedAt/exportedAt: the exact canonical shape the storage layer writes, on a real date. */
export function isIsoTimestamp(v: unknown): v is string {
  return typeof v === "string" && TIMESTAMP_RE.test(v) && isIsoDate(v);
}

// ---- metadata nesting -------------------------------------------------------------

/** Deep enough for any real use; shallow enough that no recursive JSON walk can overflow. */
export const MAX_METADATA_DEPTH = 32;

/** Iterative (never recursive), so it is safe on hostile input. */
export function metadataDepth(v: unknown): number {
  let max = 0;
  const stack: [unknown, number][] = [[v, 1]];
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (!node || typeof node !== "object") continue;
    if (depth > max) max = depth;
    if (max > MAX_METADATA_DEPTH) return max;
    for (const child of Object.values(node as object)) if (child && typeof child === "object") stack.push([child, depth + 1]);
  }
  return max;
}

// ---- backups ----------------------------------------------------------------------

/** Largest backup POST /backup accepts — and therefore the largest GET /backup may produce. */
export function maxBackupBytes(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.FRIDAY_MAX_BACKUP_MB ?? 100);
  return Math.floor((Number.isFinite(mb) && mb > 0 ? mb : 100) * 1024 * 1024);
}
