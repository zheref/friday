// When may the restore dialog send a restore? Only against the workspace it counted: a replace
// confirmation given for one workspace must never authorize wiping another (an import from
// another tab or agent, or this dialog's own previous restore, changes the epoch).

export const WORKSPACE_CHANGED_MESSAGE =
  "The workspace changed while this dialog was open (another restore or import) — the counts below are updated; review them and confirm again";

export interface RestoreGateState {
  /** Restoring over a non-empty workspace (needs the explicit acknowledgement). */
  replacing: boolean;
  understood: boolean;
  /** The workspace epoch the current counts were read under; null until counted. */
  countedEpoch: string | null;
  /** The newest epoch this tab has seen (workspaceEpoch.current). */
  currentEpoch: string | null;
  /** Counts are loading (first load or a refresh after an epoch change). */
  counting: boolean;
  /** Counts loaded at least once. */
  counted: boolean;
}

export type RestoreGate = { ok: true } | { ok: false; reason: "counting" | "changed" | "unconfirmed" };

export function restoreGate(s: RestoreGateState): RestoreGate {
  if (s.counting || !s.counted) return { ok: false, reason: "counting" };
  if (s.countedEpoch !== s.currentEpoch) return { ok: false, reason: "changed" };
  if (s.replacing && !s.understood) return { ok: false, reason: "unconfirmed" };
  return { ok: true };
}
