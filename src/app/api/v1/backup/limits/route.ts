import { handle, ok } from "@/lib/api";
import { BACKUP_FORMAT, BACKUP_VERSION } from "@/lib/backup";
import { maxBackupBytes } from "@/lib/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the restore UI checks before uploading: the size this server accepts, and the format. */
export const GET = handle(async () => ok({ maxBytes: maxBackupBytes(), format: BACKUP_FORMAT, version: BACKUP_VERSION }));
