import { NextResponse } from "next/server";

import { handle } from "@/lib/api";
import { clearSessionCookieHeader, isHttps } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handle(
  async (req) => {
    const res = NextResponse.json({ data: { authenticated: false } });
    res.headers.append("set-cookie", clearSessionCookieHeader(isHttps(req)));
    res.headers.set("cache-control", "no-store");
    return res;
  },
  { public: true },
);
