import { HttpError, handle, ok, readTextLimited } from "@/lib/api";
import { BackupValidationError, validateBackup } from "@/lib/backup";
import { APP_VERSION } from "@/lib/config";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BACKUP_BYTES = Number(process.env.FRIDAY_MAX_BACKUP_MB ?? 100) * 1024 * 1024;

/** GET /api/v1/backup — full workspace JSON (attachment metadata only). ?download sets a filename. */
export const GET = handle(async (req) => {
  const snap = await getStorage().exportWorkspace(APP_VERSION);
  // Never hand out a backup that POST would refuse: records written under older, looser rules
  // (e.g. M1 deadlines or assignee lists) are reported by id instead, so they can be fixed first.
  try {
    validateBackup(structuredClone(snap));
  } catch (err) {
    if (!(err instanceof BackupValidationError)) throw err;
    return Response.json(
      {
        error: {
          message: "This workspace has records a backup could not restore; fix them, then export again",
          issues: err.issues,
        },
      },
      { status: 422, headers: { "cache-control": "no-store" } },
    );
  }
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
  const text = await readTextLimited(req, MAX_BACKUP_BYTES);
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
