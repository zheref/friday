import { HttpError, handle, ok, readTextLimited } from "@/lib/api";
import { BackupValidationError, serializeBackup, validateBackup } from "@/lib/backup";
import { assertAllowedByDenylist, protectedInBackup } from "@/lib/denylist";
import { APP_VERSION } from "@/lib/config";
import { maxBackupBytes } from "@/lib/limits";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BACKUP_BYTES = maxBackupBytes();

const refuse = (message: string, issues?: string[]) =>
  Response.json({ error: { message, ...(issues ? { issues } : {}) } }, { status: 422, headers: { "cache-control": "no-store" } });

/** GET /api/v1/backup — full workspace JSON (attachment metadata only). ?download sets a filename. */
export const GET = handle(async (req) => {
  const snap = await getStorage().exportWorkspace(APP_VERSION);
  // Never hand out a backup that POST would refuse: records written under older, looser rules
  // (e.g. M1 deadlines or assignee lists) are reported by id instead, so they can be fixed first.
  // validateBackup never mutates its input, so the snapshot is checked in place (no clone).
  try {
    validateBackup(snap);
  } catch (err) {
    if (!(err instanceof BackupValidationError)) throw err;
    return refuse("This workspace has records a backup could not restore; fix them, then export again", err.issues);
  }
  // The same goes for names listed on the privacy denylist after they were stored.
  const named = protectedInBackup(snap);
  if (named) {
    return refuse("This workspace holds names on the privacy denylist, so its backup could not be restored; edit or delete the records listed, then export again", named);
  }
  // …and never produce a document larger than POST /backup will accept (compact JSON; a
  // V8 string-length RangeError is "too large" too, never a 500).
  const out = serializeBackup(snap, MAX_BACKUP_BYTES);
  if (!out.ok) {
    const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    return refuse(
      `The backup would be ${out.bytes === null ? "too large to serialize" : mb(out.bytes)}, over this server's restore limit of ${mb(MAX_BACKUP_BYTES)}. ` +
        `Raise FRIDAY_MAX_BACKUP_MB (on the server that will restore it too), or copy the data dir instead.`,
    );
  }
  const body = out.body;
  const download = new URL(req.url).searchParams.has("download");
  return new Response(body, {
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
  assertAllowedByDenylist(json); // a restore writes too: it must not bring protected names back
  const snapshot = validateBackup(json);
  const report = await getStorage().importWorkspace(snapshot, { replace: mode === "replace", maxBytes: MAX_BACKUP_BYTES });
  return ok(report, 201);
});
