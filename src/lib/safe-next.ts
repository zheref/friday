// Validate an /unlock?next= return target. Pure so it can be unit-tested.

/**
 * Resolve `raw` against `origin` exactly as the browser would (which strips tabs/newlines and
 * normalises backslashes), and accept it only if it stays on the same origin and isn't /unlock.
 * Returns a local path + query + hash, or "/".
 */
export function safeNext(raw: string | null | undefined, origin: string): string {
  if (!raw) return "/";
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return "/";
  }
  if (url.origin !== new URL(origin).origin) return "/";
  if (url.pathname === "/unlock" || url.pathname.startsWith("/unlock/")) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}
