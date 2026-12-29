import { NextResponse } from "next/server";

import { getAccessConfig, HttpError, handle, readJson } from "@/lib/api";
import {
  clearLoginFailures,
  isHttps,
  loginThrottle,
  loginThrottleKey,
  recordLoginFailure,
  safeEqual,
  sessionCookieHeader,
  signSession,
} from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { token } → sets an HttpOnly, SameSite=Lax signed session cookie. */
export const POST = handle(
  async (req) => {
    const cfg = getAccessConfig();
    if (cfg.error) throw new HttpError(503, "Access gate is misconfigured on the server");
    if (!cfg.token) return NextResponse.json({ data: { authenticated: true, authRequired: false } });

    const client = loginThrottleKey(req.headers, cfg);
    const throttled = () => {
      const wait = loginThrottle(client);
      return wait
        ? NextResponse.json(
            { error: { message: `Too many failed attempts; try again in ${Math.ceil(wait / 60)} min` } },
            { status: 429, headers: { "retry-after": String(wait) } },
          )
        : null;
    };
    const early = throttled(); // cheap rejection before reading the body
    if (early) return early;

    const body = await readJson(req, { allowed: ["token"], maxBytes: 4096, denylist: false });
    // Check again AFTER the await: from here to recordLoginFailure() there is no await, so
    // check + verify + record is atomic and concurrent attempts can't all slip past the limit.
    const late = throttled();
    if (late) return late;
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!token || !safeEqual(token, cfg.token)) {
      recordLoginFailure(client);
      throw new HttpError(401, "Invalid access token");
    }
    clearLoginFailures(client);
    const res = NextResponse.json({ data: { authenticated: true, authRequired: true } });
    res.headers.append("set-cookie", sessionCookieHeader(signSession(cfg.token), { secure: isHttps(req) }));
    res.headers.set("cache-control", "no-store");
    return res;
  },
  { public: true },
);
