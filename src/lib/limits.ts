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
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

export function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v));
}
