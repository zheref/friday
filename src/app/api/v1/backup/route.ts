import { HttpError, handle, ok } from "@/lib/api";
import { validateBackup } from "@/lib/backup";
import { APP_VERSION } from "@/lib/config";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BACKUP_BYTES = Number(process.env.FRIDAY_MAX_BACKUP_MB ?? 100) * 1024 * 1024;

/** GET /api/v1/backup — full workspace JSON (attachment metadata only). ?download sets a filename. */
export const GET = handle(async (req) => {
  const snap = await getStorage().exportWorkspace(APP_VERSION);
  const download = new URL(req.url).searchParams.has("download");
  return new Response(JSON.stringify(snap, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(download ? { "content-disposition": `attachment; filename="friday-backup-${snap.exportedAt.slice(0, 10)}.json"` } : {}),
    },
  });
});

/**
 * POST /api/v1/backup — validate and restore a backup (body = the JSON from GET).
 * Refuses (409) when the workspace has data, unless ?mode=replace, which atomically replaces it.
 * Attachment rows are restored only when their file is already in the attachments dir (same sha256).
 */
export const POST = handle(async (req) => {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    throw new HttpError(415, "Expected Content-Type: application/json");
  }
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BACKUP_BYTES) throw new HttpError(413, "Backup is too large");
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BACKUP_BYTES) throw new HttpError(413, "Backup is too large");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Backup is not valid JSON");
  }
  const mode = new URL(req.url).searchParams.get("mode");
  if (mode && mode !== "replace") throw new HttpError(400, 'mode must be "replace" when given');
  const snapshot = validateBackup(json);
  const report = await getStorage().importWorkspace(snapshot, { replace: mode === "replace" });
  return ok(report, 201);
});
