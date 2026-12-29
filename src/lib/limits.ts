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

/** Reduce any client-supplied filename to the safe invariant above. */
export function toSafeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return clean && clean !== "." && clean !== ".." ? clean : "file";
}
