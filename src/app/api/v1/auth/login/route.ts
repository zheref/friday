import { NextResponse } from "next/server";

import { getAccessConfig, HttpError, handle, readJson } from "@/lib/api";
import {
  clearLoginFailures,
  isHttps,
  loginThrottle,
  recordLoginFailure,
  REMOTE_ADDR_HEADER,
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

    const client = req.headers.get(REMOTE_ADDR_HEADER) || "unknown";
    const wait = loginThrottle(client);
    if (wait) {
      return NextResponse.json(
        { error: { message: `Too many failed attempts; try again in ${Math.ceil(wait / 60)} min` } },
        { status: 429, headers: { "retry-after": String(wait) } },
      );
    }

    const body = await readJson(req, { allowed: ["token"], maxBytes: 4096 });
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
