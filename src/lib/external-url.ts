// Links people paste (tickets, pull requests, AI sessions). Pure and client-safe: the UI checks
// with the same rules the API and the backup validator apply. Friday stores these links as given
// and never fetches one.

export const MAX_URL = 2000;

/** http(s) only and without credentials: these become links in the UI and in exports. */
export function isExternalUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > MAX_URL || /[\s<>"\\\u0000-\u001f\u007f]/.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** The host of a stored link, for a compact label. */
export function urlHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Every link to another site gets these: no opener, and the other site never learns Friday's address. */
export const EXTERNAL_LINK = { target: "_blank", rel: "noopener noreferrer", referrerPolicy: "no-referrer" } as const;

export const MAX_SESSION_LABEL = 200;
