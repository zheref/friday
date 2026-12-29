import { handle, ok } from "@/lib/api";
import { BACKUP_FORMAT, BACKUP_VERSION } from "@/lib/backup";
import { maxBackupBytes } from "@/lib/limits";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What the restore UI checks before uploading: the size this server accepts, and the format.
 * ?counts adds how many tickets, history entries, sessions, pull requests and recurring records the
 * workspace holds, which no list endpoint gives in one call.
 */
export const GET = handle(async (req) =>
  ok({
    maxBytes: maxBackupBytes(),
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    ...(new URL(req.url).searchParams.has("counts") ? { counts: await getStorage().countDetails() } : {}),
  }),
);
