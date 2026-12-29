import { NextResponse } from "next/server";

import { authRequired, getAccessConfig, handle } from "@/lib/api";
import { APP_VERSION } from "@/lib/config";
import { getStorage, resolveAdapterName } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Unauthenticated liveness probe. Deliberately minimal: no paths, no counts, never the token.
 * Shape: { ok, version, storage: { ok, backend, schemaVersion? }, authRequired }
 */
export const GET = handle(
  async () => {
    const gate = authRequired(getAccessConfig());
    try {
      const h = await getStorage().health();
      return NextResponse.json({
        ok: true,
        version: APP_VERSION,
        storage: { ok: h.ok, backend: h.backend, schemaVersion: h.schemaVersion },
        authRequired: gate,
      });
    } catch (err) {
      console.error("[friday] storage unavailable:", err instanceof Error ? err.message : err);
      return NextResponse.json(
        {
          ok: false,
          version: APP_VERSION,
          storage: { ok: false, backend: resolveAdapterName(), error: "Storage is unavailable; see server logs" },
          authRequired: gate,
        },
        { status: 503 },
      );
    }
  },
  { public: true },
);
