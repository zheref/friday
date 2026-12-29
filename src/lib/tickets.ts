// Ticket references: what someone pastes → { provider, key, url }. Pure and client-safe: the
// panel validates with the same parser the API runs. Nothing is ever fetched from Jira/GitHub.

export const TICKET_PROVIDERS = ["jira", "github"] as const;
export type TicketProvider = (typeof TICKET_PROVIDERS)[number];

export interface TicketReference {
  provider: TicketProvider;
  /** ABC-123, or owner/repo#45 */
  key: string;
  /** Null for a bare Jira key: only the user knows which Jira it lives in. */
  url: string | null;
}

export const MAX_TICKET_URL = 2000;
export const MAX_TICKET_TITLE = 300;
export const TICKET_HINT = "a Jira key (ABC-123), a Jira /browse/ URL, owner/repo#45, or a GitHub issue / pull request URL";

const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/;
const OWNER = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})";
const REPO = "[A-Za-z0-9._-]{1,100}";
const GITHUB_KEY = new RegExp(`^(${OWNER})/(${REPO})#([1-9]\\d{0,9})$`);
const GITHUB_PATH = new RegExp(`^/(${OWNER})/(${REPO})/(issues|pull)/([1-9]\\d{0,9})(?:/|$)`);

/** A key exactly as it is stored (also what a backup must contain). */
export const isTicketKey = (provider: TicketProvider, key: string) => (provider === "jira" ? JIRA_KEY : GITHUB_KEY).test(key);

/** http(s) only and without credentials: ticket URLs become links in the UI and in exports. */
export function isTicketUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > MAX_TICKET_URL || /[\s<>"\\\u0000-\u001f\u007f]/.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

/** Parse a pasted reference; null when it isn't one of the supported forms. */
export function parseTicketReference(input: string): TicketReference | null {
  const s = input.trim();
  if (!s || s.length > MAX_TICKET_URL) return null;
  if (/^https?:\/\//i.test(s)) return parseUrl(s);
  const jira = s.toUpperCase();
  if (JIRA_KEY.test(jira)) return { provider: "jira", key: jira, url: null };
  const gh = GITHUB_KEY.exec(s);
  // /issues/N redirects to /pull/N on GitHub when the number is a pull request.
  if (gh) return { provider: "github", key: s, url: `https://github.com/${gh[1]}/${gh[2]}/issues/${gh[3]}` };
  return null;
}

function parseUrl(s: string): TicketReference | null {
  if (!isTicketUrl(s)) return null;
  const u = new URL(s);
  if (u.hostname === "github.com" || u.hostname === "www.github.com") {
    const m = GITHUB_PATH.exec(u.pathname);
    if (!m) return null;
    return { provider: "github", key: `${m[1]}/${m[2]}#${m[4]}`, url: `https://github.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}` };
  }
  // Jira, possibly under a context path (https://host/jira/browse/ABC-123). Query and fragment
  // (focused comment, filters) are dropped.
  const m = /^(.*\/browse)\/([^/]+)\/?$/.exec(u.pathname);
  const key = m?.[2].toUpperCase();
  if (!m || !key || !JIRA_KEY.test(key)) return null;
  // Checked again as it will be stored: parsing percent-encodes, which can triple the length or more.
  const url = `${u.origin}${m[1]}/${key}`;
  return isTicketUrl(url) ? { provider: "jira", key, url } : null;
}
