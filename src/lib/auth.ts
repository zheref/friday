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

import { type AccessConfig, loadAccessConfig, REMOTE_ADDR_HEADER, trustedWrapperActive } from "./access-config.mjs";

// Config loading lives in plain JS so scripts/serve.mjs can use it on any supported Node.
export {
  type AccessConfig,
  expandHome,
  loadAccessConfig,
  MIN_TOKEN_LENGTH,
  parseDotenv,
  REMOTE_ADDR_HEADER,
  TRUSTED_WRAPPER_MARK,
  trustedWrapperActive,
} from "./access-config.mjs";

export const SESSION_COOKIE = "friday_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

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

/**
 * Whether to mark cookies Secure: only when the client actually spoke HTTPS to us. Under
 * scripts/serve.mjs that is the listener's own stamp (overwritten on every request, like the
 * address); without it the header is client-controlled and only the URL counts.
 */
export function isHttps(req: Request, trustedProto = trustedWrapperActive()): boolean {
  if (trustedProto) return req.headers.get("x-forwarded-proto") === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

// ---- login throttling ---------------------------------------------------------

const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;
/** Bound on tracked clients, so a flood of distinct addresses can't grow memory without limit. */
export const MAX_THROTTLE_KEYS = 10_000;
const failures = new Map<string, number[]>();

/**
 * The client identity login throttling counts against — under the same trust boundary as
 * decideAccess(): the socket address only when the trusted wrapper vouches for it. Without the
 * wrapper the address header is client-controlled (rotating it would dodge the limit), so every
 * client shares one bounded bucket instead.
 */
export function loginThrottleKey(headers: Headers, cfg: Pick<AccessConfig, "trustedRemoteAddr">): string {
  const addr = cfg.trustedRemoteAddr ? headers.get(REMOTE_ADDR_HEADER)?.trim() : "";
  return addr ? `addr:${addr.slice(0, 64)}` : "untrusted";
}

/** Returns seconds to wait if this client is throttled, else 0. */
export function loginThrottle(key: string, now = Date.now()): number {
  const recent = (failures.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
  if (recent.length) failures.set(key, recent);
  else failures.delete(key);
  if (recent.length < MAX_FAILS) return 0;
  return Math.ceil((FAIL_WINDOW_MS - (now - recent[0])) / 1000);
}
export function recordLoginFailure(key: string, now = Date.now()) {
  const list = [...(failures.get(key) ?? []), now].slice(-MAX_FAILS);
  failures.delete(key); // re-insert so Map order is least-recently-failed first
  failures.set(key, list);
  while (failures.size > MAX_THROTTLE_KEYS) failures.delete(failures.keys().next().value!);
}
export function clearLoginFailures(key: string) {
  failures.delete(key);
}
export const throttledKeyCountForTests = () => failures.size;
export function resetLoginThrottleForTests() {
  failures.clear();
}
