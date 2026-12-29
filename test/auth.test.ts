import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  type AccessConfig,
  authRequired,
  clearLoginFailures,
  decideAccess,
  hostnameOf,
  isLoopbackAddress,
  isLoopbackRequest,
  loadAccessConfig,
  loginThrottle,
  parseDotenv,
  readCookie,
  recordLoginFailure,
  REMOTE_ADDR_HEADER,
  safeEqual,
  SESSION_COOKIE,
  sessionCookieHeader,
  signSession,
  verifySession,
} from "../src/lib/auth.ts";

const TOKEN = "s3cret-token-0123456789abcdef";
// trustedRemoteAddr: true models running under scripts/serve.mjs (the trusted wrapper).
const on = (over: Partial<AccessConfig> = {}): AccessConfig => ({
  token: TOKEN,
  authLoopback: false,
  error: null,
  source: "env",
  trustedRemoteAddr: true,
  ...over,
});
const off: AccessConfig = { token: null, authLoopback: false, error: null, source: "none", trustedRemoteAddr: true };

function req(h: Record<string, string>) {
  return new Headers(h);
}
const loopback = (extra: Record<string, string> = {}) => req({ [REMOTE_ADDR_HEADER]: "127.0.0.1", host: "127.0.0.1:3000", ...extra });
const lan = (extra: Record<string, string> = {}) => req({ [REMOTE_ADDR_HEADER]: "192.168.1.50", host: "192.168.1.81:3130", ...extra });

describe("dotenv parsing", () => {
  test("handles comments, export, quotes, escapes, inline comments; never evaluates", () => {
    const env = parseDotenv(
      [
        "# comment",
        "",
        "FRIDAY_ACCESS_TOKEN=abc123 # trailing comment",
        "export FRIDAY_AUTH_LOOPBACK=1",
        'QUOTED="has # hash and \\"quotes\\"\\nnewline"',
        "SINGLE='$(rm -rf ~) ${HOME}'",
        "SPACED =  value  ",
        "not a pair",
        "1BAD=x",
      ].join("\n"),
    );
    assert.equal(env.FRIDAY_ACCESS_TOKEN, "abc123");
    assert.equal(env.FRIDAY_AUTH_LOOPBACK, "1");
    assert.equal(env.QUOTED, 'has # hash and "quotes"\nnewline');
    assert.equal(env.SINGLE, "$(rm -rf ~) ${HOME}", "no expansion or substitution");
    assert.equal(env.SPACED, "value");
    assert.equal(Object.hasOwn(env, "1BAD"), false);
  });

  test("CRLF and BOM", () => {
    assert.deepEqual(parseDotenv("﻿A=1\r\nB=2\r\n"), { A: "1", B: "2" });
  });
});

describe("loadAccessConfig", () => {
  test("no configuration → gate off", () => {
    const cfg = loadAccessConfig({}, undefined, false);
    assert.deepEqual(cfg, { token: null, authLoopback: false, error: null, source: "none", trustedRemoteAddr: false });
    assert.equal(authRequired(cfg), false);
  });

  test("direct env wins over file; file read only when needed", () => {
    let reads = 0;
    const cfg = loadAccessConfig({ FRIDAY_ACCESS_TOKEN: TOKEN, FRIDAY_AUTH_LOOPBACK: "0", FRIDAY_LAN_ENV_FILE: "/x" }, () => {
      reads++;
      return "FRIDAY_ACCESS_TOKEN=other-token-from-file-xyz";
    });
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.source, "env");
    assert.equal(reads, 0);
  });

  test("token and loopback flag from FRIDAY_LAN_ENV_FILE (~ expanded)", () => {
    let seen = "";
    const cfg = loadAccessConfig({ FRIDAY_LAN_ENV_FILE: "~/.config/friday/lan.env" }, (p) => {
      seen = p;
      return `FRIDAY_ACCESS_TOKEN="${TOKEN}"\nFRIDAY_AUTH_LOOPBACK=true\nOTHER_SECRET=ignored`;
    });
    assert.ok(!seen.startsWith("~"), "home is expanded");
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.authLoopback, true);
    assert.equal(cfg.source, "file");
  });

  test("empty env vars do not shadow the env file", () => {
    const cfg = loadAccessConfig(
      { FRIDAY_ACCESS_TOKEN: "", FRIDAY_AUTH_LOOPBACK: "", FRIDAY_LAN_ENV_FILE: "/f" },
      () => `FRIDAY_ACCESS_TOKEN=${TOKEN}\nFRIDAY_AUTH_LOOPBACK=1`,
    );
    assert.equal(cfg.token, TOKEN);
    assert.equal(cfg.authLoopback, true);
  });

  test("unreadable env file fails closed without leaking contents", () => {
    const cfg = loadAccessConfig({ FRIDAY_LAN_ENV_FILE: "/nope" }, () => {
      throw Object.assign(new Error("ENOENT: secret path"), { code: "ENOENT" });
    });
    assert.equal(cfg.token, null);
    assert.match(cfg.error!, /could not be read \(ENOENT\)/);
    assert.equal(authRequired(cfg), true);
  });

  test("too-short token fails closed and the message never includes it", () => {
    const cfg = loadAccessConfig({ FRIDAY_ACCESS_TOKEN: "short" });
    assert.equal(cfg.token, null);
    assert.match(cfg.error!, /at least 16 characters/);
    assert.doesNotMatch(cfg.error!, /short/);
  });
});

describe("primitives", () => {
  test("safeEqual", () => {
    assert.equal(safeEqual(TOKEN, TOKEN), true);
    assert.equal(safeEqual(TOKEN, `${TOKEN}x`), false);
    assert.equal(safeEqual("", TOKEN), false);
  });

  test("loopback address & host detection", () => {
    for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.0.0.9"]) assert.equal(isLoopbackAddress(a), true, a);
    for (const a of ["192.168.1.2", "10.0.0.1", "", null, undefined, "::ffff:192.168.1.2", "1270.0.0.1"]) assert.equal(isLoopbackAddress(a), false, String(a));
    assert.equal(hostnameOf("LocalHost:3000"), "localhost");
    assert.equal(hostnameOf("[::1]:3000"), "[::1]");
    assert.equal(isLoopbackRequest(loopback(), true), true);
    assert.equal(isLoopbackRequest(loopback({ host: "localhost:3000" }), true), true);
    assert.equal(isLoopbackRequest(loopback({ host: "[::1]:3000", [REMOTE_ADDR_HEADER]: "::1" }), true), true);
  });

  test("spoofing: X-Forwarded-For is ignored; missing trusted stamp is not loopback; rebinding host is not loopback", () => {
    assert.equal(isLoopbackRequest(req({ "x-forwarded-for": "127.0.0.1", host: "localhost:3000" }), true), false);
    assert.equal(isLoopbackRequest(req({ host: "localhost:3000" }), true), false);
    assert.equal(isLoopbackRequest(loopback({ host: "evil.example:3000" }), true), false, "DNS rebinding");
  });

  test("session sign/verify: valid, tampered, expired, wrong token, malformed", () => {
    const now = 1_800_000_000;
    const v = signSession(TOKEN, now, 60);
    assert.equal(verifySession(TOKEN, v, now + 30), true);
    assert.equal(verifySession(TOKEN, v, now + 61), false, "expired");
    assert.equal(verifySession("another-token-0123456789", v, now), false, "rotating the token revokes sessions");
    const [, exp, mac] = v.split(".");
    assert.equal(verifySession(TOKEN, `v1.${Number(exp) + 1000}.${mac}`, now), false, "extended expiry fails MAC");
    const flipped = mac.slice(0, -1) + (mac.endsWith("A") ? "B" : "A");
    assert.equal(verifySession(TOKEN, `v1.${exp}.${flipped}`, now), false, "tampered MAC");
    for (const bad of [null, "", "v1", "v2.1.abc", "v1.x.y", `${v};`]) assert.equal(verifySession(TOKEN, bad, now), false);
  });

  test("cookie helpers", () => {
    assert.equal(readCookie(`a=1; ${SESSION_COOKIE}=v1.2.x; b=3`, SESSION_COOKIE), "v1.2.x");
    assert.equal(readCookie("a=1", SESSION_COOKIE), null);
    assert.equal(readCookie(null, SESSION_COOKIE), null);
    const h = sessionCookieHeader("val", { secure: false });
    assert.match(h, /HttpOnly/);
    assert.match(h, /SameSite=Lax/);
    assert.match(h, /Path=\//);
    assert.doesNotMatch(h, /Secure/);
    assert.match(sessionCookieHeader("val", { secure: true }), /; Secure$/);
  });
});

describe("decideAccess", () => {
  test("gate off → everyone allowed (open)", () => {
    assert.deepEqual(decideAccess(lan(), off), { allowed: true, via: "open" });
  });

  test("token set: loopback bypass, LAN needs credentials", () => {
    assert.deepEqual(decideAccess(loopback(), on()), { allowed: true, via: "loopback" });
    const denied = decideAccess(lan(), on());
    assert.equal(denied.allowed, false);
    assert.equal(!denied.allowed && denied.status, 401);
  });

  test("FRIDAY_AUTH_LOOPBACK=1 removes the loopback bypass", () => {
    assert.equal(decideAccess(loopback(), on({ authLoopback: true })).allowed, false);
    assert.deepEqual(decideAccess(loopback({ authorization: `Bearer ${TOKEN}` }), on({ authLoopback: true })), { allowed: true, via: "bearer" });
  });

  test("Bearer: correct, wrong, malformed scheme", () => {
    assert.deepEqual(decideAccess(lan({ authorization: `Bearer ${TOKEN}` }), on()), { allowed: true, via: "bearer" });
    assert.deepEqual(decideAccess(lan({ authorization: `bearer   ${TOKEN}  ` }), on()), { allowed: true, via: "bearer" });
    const wrong = decideAccess(lan({ authorization: "Bearer nope-nope-nope-nope" }), on());
    assert.equal(wrong.allowed, false);
    assert.equal(decideAccess(lan({ authorization: `Basic ${TOKEN}` }), on()).allowed, false);
  });

  test("a wrong Bearer is not rescued by a valid cookie (explicit credentials win)", () => {
    const cookie = `${SESSION_COOKIE}=${signSession(TOKEN)}`;
    assert.equal(decideAccess(lan({ authorization: "Bearer wrong-wrong-wrong-wrong", cookie }), on()).allowed, false);
  });

  test("session cookie: valid, forged", () => {
    assert.deepEqual(decideAccess(lan({ cookie: `${SESSION_COOKIE}=${signSession(TOKEN)}` }), on()), { allowed: true, via: "session" });
    assert.equal(decideAccess(lan({ cookie: `${SESSION_COOKIE}=${signSession("forged-token-0123456789")}` }), on()).allowed, false);
  });

  test("spoofed X-Forwarded-For from LAN does not grant loopback", () => {
    assert.equal(decideAccess(req({ "x-forwarded-for": "127.0.0.1", host: "localhost" }), on()).allowed, false);
  });

  test("misconfigured gate fails closed (503) except loopback when allowed", () => {
    const broken: AccessConfig = { token: null, authLoopback: false, error: "bad", source: "file", trustedRemoteAddr: true };
    const d = decideAccess(lan({ authorization: `Bearer ${TOKEN}` }), broken);
    assert.equal(d.allowed, false);
    assert.equal(!d.allowed && d.status, 503);
    assert.deepEqual(decideAccess(loopback(), broken), { allowed: true, via: "loopback" });
    assert.equal(decideAccess(loopback(), { ...broken, authLoopback: true }).allowed, false);
  });
});

describe("login throttling", () => {
  test("10 failures in the window throttle; clearing resets", () => {
    const key = `test-${Math.random()}`;
    const t0 = 1_000_000;
    for (let i = 0; i < 9; i++) recordLoginFailure(key, t0 + i);
    assert.equal(loginThrottle(key, t0 + 10), 0);
    recordLoginFailure(key, t0 + 10);
    assert.ok(loginThrottle(key, t0 + 11) > 0);
    assert.equal(loginThrottle(key, t0 + 16 * 60 * 1000), 0, "window expires");
    recordLoginFailure(key, t0);
    clearLoginFailures(key);
    assert.equal(loginThrottle(key, t0), 0);
  });
});

// ---- regressions (Codex review, M2) -------------------------------------------

describe("regression: configured env file without a usable token fails closed (P1)", () => {
  for (const [label, contents] of [
    ["empty file", ""],
    ["comments only", "# nothing here\n"],
    ["misspelled key", `FRIDAY_ACCES_TOKEN=${TOKEN}\n`],
    ["blank value", "FRIDAY_ACCESS_TOKEN=\n"],
  ] as const) {
    test(label, () => {
      const cfg = loadAccessConfig({ FRIDAY_LAN_ENV_FILE: "/f" }, () => contents, true);
      assert.equal(cfg.token, null);
      assert.match(cfg.error!, /does not define FRIDAY_ACCESS_TOKEN/);
      assert.equal(authRequired(cfg), true);
      const d = decideAccess(lan(), cfg);
      assert.equal(d.allowed, false, "LAN must not get in");
      assert.equal(!d.allowed && d.status, 503);
    });
  }
});

describe("regression: loopback exemption requires the trusted wrapper (P1)", () => {
  test("without the wrapper, a client-sent x-friday-remote-addr does not count as loopback", () => {
    const spoofed = loopback(); // 127.0.0.1 + loopback Host, as a client could send under bare `next start`
    assert.equal(isLoopbackRequest(spoofed, false), false);
    const d = decideAccess(spoofed, on({ trustedRemoteAddr: false }));
    assert.equal(d.allowed, false);
    assert.equal(!d.allowed && d.status, 401);
    assert.deepEqual(decideAccess(loopback({ authorization: `Bearer ${TOKEN}` }), on({ trustedRemoteAddr: false })), {
      allowed: true,
      via: "bearer",
    });
  });

  test("a broken config without the wrapper also refuses loopback", () => {
    const broken: AccessConfig = { token: null, authLoopback: false, error: "bad", source: "file", trustedRemoteAddr: false };
    assert.equal(decideAccess(loopback(), broken).allowed, false);
  });

  test("the default trust comes from the process-global marker, which headers cannot set", async () => {
    const { TRUSTED_WRAPPER_MARK, trustedWrapperActive } = await import("../src/lib/auth.ts");
    const g = globalThis as Record<symbol, unknown>;
    const before = g[TRUSTED_WRAPPER_MARK];
    try {
      delete g[TRUSTED_WRAPPER_MARK];
      assert.equal(trustedWrapperActive(), false);
      assert.equal(loadAccessConfig({ FRIDAY_ACCESS_TOKEN: TOKEN }).trustedRemoteAddr, false);
      g[TRUSTED_WRAPPER_MARK] = "true"; // only the boolean true counts
      assert.equal(trustedWrapperActive(), false);
      g[TRUSTED_WRAPPER_MARK] = true;
      assert.equal(loadAccessConfig({ FRIDAY_ACCESS_TOKEN: TOKEN }).trustedRemoteAddr, true);
    } finally {
      if (before === undefined) delete g[TRUSTED_WRAPPER_MARK];
      else g[TRUSTED_WRAPPER_MARK] = before;
    }
  });
});
