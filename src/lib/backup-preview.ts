// What the restore dialog shows before anything is sent: is this file a backup this server will
// take, what's in it, and what restoring it would replace. Pure and client-safe — the same
// validateBackup() the server runs, so a file that passes here passes there.
import { BackupValidationError, validateBackup, type WorkspaceSnapshot } from "./backup";

export const RECORD_KINDS = ["projects", "tasks", "notes", "decisions", "links", "attachments", "tickets", "history"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
/** Tickets and history are absent when there are none (older backups have no such collections). */
export type Counts = Record<Exclude<RecordKind, "tickets" | "history">, number> & { tickets?: number; history?: number };

export type BackupPreview =
  | { ok: true; counts: Counts; exportedAt: string; appVersion: string; snapshot: WorkspaceSnapshot }
  | { ok: false; error: string; issues?: string[] };

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

type Lists = { [K in Exclude<RecordKind, "tickets" | "history">]: readonly unknown[] } & { tickets?: readonly unknown[]; history?: readonly unknown[] };
/** Count each collection; `counted` gives the ones the caller only has a number for. */
export const countsOf = (s: Lists, counted: { tickets?: number; history?: number } = {}): Counts =>
  Object.fromEntries(
    RECORD_KINDS.map((k) => [k, (counted as Partial<Record<RecordKind, number>>)[k] ?? s[k]?.length ?? 0] as const).filter(([k, n]) => n > 0 || (k !== "tickets" && k !== "history")),
  ) as Counts;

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
  const label = (k: RecordKind, n: number) => (k === "history" ? `history ${n === 1 ? "entry" : "entries"}` : n === 1 ? k.slice(0, -1) : k);
  const parts = RECORD_KINDS.flatMap((k) => (c[k] ? [`${c[k]} ${label(k, c[k])}`] : []));
  return parts.length ? parts.join(", ") : "nothing";
}

export const isEmptyWorkspace = (c: Counts) => RECORD_KINDS.every((k) => !c[k]);

/**
 * The tickets and history a replace would delete with nothing in the backup to take their place:
 * a backup from before they existed otherwise looks as complete as the workspace. Null when none.
 */
export function lostWithoutReplacement(current: Counts, incoming: Counts): string | null {
  const lost = { projects: 0, tasks: 0, notes: 0, decisions: 0, links: 0, attachments: 0 } as Counts;
  for (const k of ["tickets", "history"] as const) if (current[k] && !incoming[k]) lost[k] = current[k];
  return isEmptyWorkspace(lost) ? null : describeCounts(lost);
}
