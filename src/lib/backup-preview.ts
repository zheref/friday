// What the restore dialog shows before anything is sent: is this file a backup this server will
// take, what's in it, and what restoring it would replace. Pure and client-safe — the same
// validateBackup() the server runs, so a file that passes here passes there.
import { BackupValidationError, validateBackup, type WorkspaceSnapshot } from "./backup";

export const RECORD_KINDS = ["projects", "tasks", "notes", "decisions", "links", "attachments"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export type Counts = Record<RecordKind, number>;

export type BackupPreview =
  | { ok: true; counts: Counts; exportedAt: string; appVersion: string; snapshot: WorkspaceSnapshot }
  | { ok: false; error: string; issues?: string[] };

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export const countsOf = (s: Pick<WorkspaceSnapshot, RecordKind>): Counts =>
  Object.fromEntries(RECORD_KINDS.map((k) => [k, s[k].length])) as Counts;

/** Check a chosen file: size first (before reading it), then JSON, then the backup schema. */
export function checkBackupSize(name: string, bytes: number, maxBytes: number): string | null {
  if (bytes === 0) return `${name} is empty`;
  if (bytes > maxBytes) return `${name} is ${mb(bytes)} — this server restores backups up to ${mb(maxBytes)} (FRIDAY_MAX_BACKUP_MB)`;
  return null;
}

export function previewBackup(text: string): BackupPreview {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file isn’t valid JSON — pick a backup exported from Friday (friday-backup-YYYY-MM-DD.json)" };
  }
  if (!json || typeof json !== "object" || (json as { format?: unknown }).format !== "friday-backup") {
    return { ok: false, error: "This JSON isn’t a Friday backup (its \"format\" isn’t \"friday-backup\")" };
  }
  try {
    const snapshot = validateBackup(json);
    // validateBackup() doesn't check `app`, and nothing here may throw or render a non-string:
    // the metadata is display-only, so anything malformed is shown as unknown.
    const app = (snapshot as { app?: unknown }).app;
    const version = app && typeof app === "object" ? (app as { version?: unknown }).version : undefined;
    return {
      ok: true,
      counts: countsOf(snapshot),
      exportedAt: displayString(snapshot.exportedAt, "an unknown date"),
      appVersion: displayString(version, "an unknown version"),
      snapshot,
    };
  } catch (e) {
    if (e instanceof BackupValidationError) {
      return { ok: false, error: `This backup can’t be restored: ${e.issues.length} problem${e.issues.length === 1 ? "" : "s"} found`, issues: e.issues.slice(0, 20) };
    }
    return { ok: false, error: `This backup couldn’t be checked: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const displayString = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v : fallback);

/** The parts of a File the dialog reads (a structural type, so tests can pass a fake). */
export interface BackupFile {
  name: string;
  size: number;
  text(): Promise<string>;
}

/**
 * Size check, read, then preview — and NEVER throws: a read failure or any unexpected error
 * comes back as `{ ok: false }`, so the dialog can't be left stuck in its "reading" state.
 */
export async function readBackupFile(file: BackupFile, maxBytes: number): Promise<BackupPreview & { text?: string }> {
  try {
    const tooBig = checkBackupSize(file.name, file.size, maxBytes);
    if (tooBig) return { ok: false, error: tooBig };
    const text = await file.text();
    const preview = previewBackup(text);
    return preview.ok ? { ...preview, text } : preview;
  } catch (e) {
    return { ok: false, error: `Couldn’t read this file: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** "2 projects, 14 tasks, …" — non-zero kinds only; "nothing" when empty. */
export function describeCounts(c: Counts): string {
  const parts = RECORD_KINDS.filter((k) => c[k] > 0).map((k) => `${c[k]} ${c[k] === 1 ? k.slice(0, -1) : k}`);
  return parts.length ? parts.join(", ") : "nothing";
}

export const isEmptyWorkspace = (c: Counts) => RECORD_KINDS.every((k) => c[k] === 0);
