// Optional access gate for LAN serving. Pure logic + tiny IO seams so it is unit-testable.
//
// Model:
//   * No FRIDAY_ACCESS_TOKEN configured  → open (M1 behaviour; loopback-first by bind address).
//   * Token configured:
//       - loopback requests pass (unless FRIDAY_AUTH_LOOPBACK=1),
//       - everything else needs `Authorization: Bearer <token>` or a signed session cookie.
//
// "Loopback" is decided from the TRUSTED remote address that scripts/serve.mjs stamps on every
// request (REMOTE_ADDR_HEADER, overwritten unconditionally there). That header is only believed
// when serve.mjs has also set a process-global marker (TRUSTED_WRAPPER_MARK) — something no request
// can do. Under bare `next start`/`next dev` the marker is absent, so the loopback exemption is
// disabled entirely and every client must authenticate (a client could send the header itself).

import { createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REMOTE_ADDR_HEADER = "x-friday-remote-addr";
export const SESSION_COOKIE = "friday_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MIN_TOKEN_LENGTH = 16;

/** Set on globalThis by scripts/serve.mjs, which overwrites REMOTE_ADDR_HEADER on every request. */
export const TRUSTED_WRAPPER_MARK = Symbol.for("friday.trustedRemoteAddr");

export function trustedWrapperActive(): boolean {
  return (globalThis as Record<symbol, unknown>)[TRUSTED_WRAPPER_MARK] === true;
}

export interface AccessConfig {
  /** The configured token, or null when the gate is off. Never log or return this. */
  token: string | null;
  /** When true, loopback requests must authenticate too. */
  authLoopback: boolean;
  /** Set when configuration exists but is unusable; the gate then fails closed. */
  error: string | null;
  /** Where the token came from (for diagnostics; never the value). */
  source: "env" | "file" | "none";
  /** True only when scripts/serve.mjs vouches for REMOTE_ADDR_HEADER; otherwise no loopback exemption. */
  trustedRemoteAddr: boolean;
}

// ---- dotenv -------------------------------------------------------------------

/**
 * Minimal, safe dotenv parser: KEY=value lines, optional `export `, '#' comments, single or
 * double quotes (double-quoted values honour \n \r \t \" \\). No variable expansion, no command
 * substitution, nothing is ever evaluated.
 */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;
    let value = rest;
    if (value.startsWith('"')) {
      const end = findClosingQuote(value, '"');
      value = value
        .slice(1, end === -1 ? undefined : end)
        .replace(/\\([nrt"\\])/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" })[c]!);
    } else if (value.startsWith("'")) {
      const end = value.indexOf("'", 1);
      value = value.slice(1, end === -1 ? undefined : end);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    out[key] = value;
  }
  return out;
}

function findClosingQuote(s: string, q: string): number {
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === q) return i;
  }
  return -1;
}

export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true" || v?.toLowerCase() === "yes";

/**
 * Resolve the access configuration. Direct env wins over the env file. The file is read only for
 * the FRIDAY_* keys this module understands; its other contents are ignored and never echoed.
 */
export function loadAccessConfig(
  env: Record<string, string | undefined> = process.env,
  readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8"),
  trustedRemoteAddr: boolean = trustedWrapperActive(),
): AccessConfig {
  let token = env.FRIDAY_ACCESS_TOKEN?.trim() || null;
  // An empty variable means "unset" (so it never shadows the env file's value).
  let authLoopbackRaw = env.FRIDAY_AUTH_LOOPBACK?.trim() || undefined;
  let source: AccessConfig["source"] = token ? "env" : "none";

  const file = env.FRIDAY_LAN_ENV_FILE?.trim();
  if (file && (!token || authLoopbackRaw === undefined)) {
    let parsed: Record<string, string>;
    try {
      parsed = parseDotenv(readFile(expandHome(file)));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "unreadable";
      return {
        token: null,
        authLoopback: true,
        source: "file",
        trustedRemoteAddr,
        error: `FRIDAY_LAN_ENV_FILE could not be read (${code}); refusing non-loopback access until fixed`,
      };
    }
    if (!token && parsed.FRIDAY_ACCESS_TOKEN?.trim()) {
      token = parsed.FRIDAY_ACCESS_TOKEN.trim();
      source = "file";
    }
    if (authLoopbackRaw === undefined) authLoopbackRaw = parsed.FRIDAY_AUTH_LOOPBACK?.trim() || undefined;
    // Pointing at an env file is a declaration of intent to gate: one that yields no token is a
    // misconfiguration (empty file, misspelled key), never an intentionally open deployment.
    if (!token) {
      return {
        token: null,
        authLoopback: true,
        source: "file",
        trustedRemoteAddr,
        error: "FRIDAY_LAN_ENV_FILE does not define FRIDAY_ACCESS_TOKEN; refusing non-loopback access until fixed",
      };
    }
  }

  if (token && token.length < MIN_TOKEN_LENGTH) {
    return {
      token: null,
      authLoopback: true,
      source,
      trustedRemoteAddr,
      error: `FRIDAY_ACCESS_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters; refusing access until fixed`,
    };
  }
  return { token, authLoopback: truthy(authLoopbackRaw), error: null, source, trustedRemoteAddr };
}

let cachedConfig: AccessConfig | null = null;
/** Process-wide config (read once). Tests use loadAccessConfig directly. */
export function getAccessConfig(): AccessConfig {
  return (cachedConfig ??= loadAccessConfig());
}
export function resetAccessConfigForTests() {
  cachedConfig = null;
}

/** Gate is "on" when a token is configured or configuration is broken (fail closed). */
export const authRequired = (cfg: AccessConfig) => cfg.token !== null || cfg.error !== null;

// ---- primitives ---------------------------------------------------------------

/** Constant-time string comparison (length leak only, via a fixed-length HMAC digest). */
export function safeEqual(a: string, b: string): boolean {
  const key = "friday-compare";
  const da = createHmac("sha256", key).update(a).digest();
  const db = createHmac("sha256", key).update(b).digest();
  return timingSafeEqual(da, db);
}

const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackAddress(addr: string | null | undefined): boolean {
  if (!addr) return false;
  return LOOPBACK_ADDRS.has(addr) || /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr);
}

/** Host header hostname (port stripped), lower-cased. */
export function hostnameOf(hostHeader: string | null | undefined): string | null {
  if (!hostHeader) return null;
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.replace(/:\d+$/, "");
}

/**
 * A request counts as loopback only when (1) the trusted wrapper vouches for the address header,
 * (2) that socket address is loopback AND (3) the Host is a loopback name — the last defeats
 * DNS-rebinding pages that resolve to 127.0.0.1.
 */
export function isLoopbackRequest(headers: Headers, trustedRemoteAddr: boolean): boolean {
  if (!trustedRemoteAddr) return false;
  const host = hostnameOf(headers.get("host"));
  return isLoopbackAddress(headers.get(REMOTE_ADDR_HEADER)) && host !== null && LOOPBACK_HOSTS.has(host);
}

// ---- session cookies ----------------------------------------------------------

function sessionKey(token: string) {
  return createHmac("sha256", token).update("friday-session-v1").digest();
}

export function signSession(token: string, nowSeconds = Math.floor(Date.now() / 1000), ttl = SESSION_TTL_SECONDS): string {
  const exp = nowSeconds + ttl;
  const mac = createHmac("sha256", sessionKey(token)).update(`v1.${exp}`).digest("base64url");
  return `v1.${exp}.${mac}`;
}

export function verifySession(token: string, value: string | null | undefined, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!value) return false;
  const m = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!Number.isFinite(exp) || exp <= nowSeconds) return false;
  const expected = createHmac("sha256", sessionKey(token)).update(`v1.${exp}`).digest("base64url");
  return safeEqual(expected, m[2]);
}

export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function sessionCookieHeader(value: string, opts: { secure: boolean; maxAge?: number }): string {
  const attrs = [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${opts.maxAge ?? SESSION_TTL_SECONDS}`,
  ];
  if (opts.secure) attrs.push("Secure");
  return attrs.join("; ");
}

export const clearSessionCookieHeader = (secure: boolean) => sessionCookieHeader("", { secure, maxAge: 0 });

// ---- the decision -------------------------------------------------------------

export type AccessDecision =
  | { allowed: true; via: "open" | "loopback" | "bearer" | "session" }
  | { allowed: false; status: 401 | 503; reason: string };

export function decideAccess(headers: Headers, cfg: AccessConfig): AccessDecision {
  if (cfg.error) {
    // Broken config: loopback may still reach the box to fix it, unless loopback is gated too.
    if (!cfg.authLoopback && isLoopbackRequest(headers, cfg.trustedRemoteAddr)) return { allowed: true, via: "loopback" };
    return { allowed: false, status: 503, reason: "Access gate is misconfigured on the server" };
  }
  if (!cfg.token) return { allowed: true, via: "open" };
  if (!cfg.authLoopback && isLoopbackRequest(headers, cfg.trustedRemoteAddr)) return { allowed: true, via: "loopback" };

  const auth = headers.get("authorization");
  if (auth) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m && safeEqual(m[1].trim(), cfg.token)) return { allowed: true, via: "bearer" };
    return { allowed: false, status: 401, reason: "Invalid access token" };
  }
  if (verifySession(cfg.token, readCookie(headers.get("cookie"), SESSION_COOKIE))) return { allowed: true, via: "session" };
  return { allowed: false, status: 401, reason: "Authentication required" };
}

/** Whether to mark cookies Secure: only when the client actually spoke HTTPS to us. */
export function isHttps(req: Request): boolean {
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

// ---- login throttling ---------------------------------------------------------

const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;
const failures = new Map<string, number[]>();

/** Returns seconds to wait if this client is throttled, else 0. */
export function loginThrottle(key: string, now = Date.now()): number {
  const recent = (failures.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  failures.set(key, recent);
  if (recent.length < MAX_FAILS) return 0;
  return Math.ceil((FAIL_WINDOW_MS - (now - recent[0])) / 1000);
}
export function recordLoginFailure(key: string, now = Date.now()) {
  failures.set(key, [...(failures.get(key) ?? []), now]);
}
export function clearLoginFailures(key: string) {
  failures.delete(key);
}
