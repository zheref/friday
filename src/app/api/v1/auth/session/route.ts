import { NextResponse } from "next/server";

import { authRequired, getAccessConfig, handle } from "@/lib/api";
import { decideAccess } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tells the UI whether it is unlocked and how (never the token). */
export const GET = handle(
  async (req) => {
    const cfg = getAccessConfig();
    const d = decideAccess(req.headers, cfg);
    return NextResponse.json(
      { data: { authRequired: authRequired(cfg), authenticated: d.allowed, via: d.allowed ? d.via : null } },
      { headers: { "cache-control": "no-store" } },
    );
  },
  { public: true },
);
