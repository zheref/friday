import { NextResponse } from "next/server";

import { APP_VERSION } from "@/lib/config";
import { handle, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  try {
    const storage = await getStorage().health();
    return ok({ status: "ok", app: "friday", version: APP_VERSION, time: new Date().toISOString(), storage });
  } catch (err) {
    // Misconfiguration (e.g. FRIDAY_DATA_DIR inside the repo) should be visible, not a bare 500.
    return NextResponse.json(
      { error: { message: err instanceof Error ? err.message : String(err) }, data: { status: "error", app: "friday", version: APP_VERSION } },
      { status: 503 },
    );
  }
});
