"use client";

// Backup & restore: download the workspace as JSON, or restore one — checked in the browser with
// the server's own validator first, then confirmed with exactly what it replaces.
import { useCallback, useEffect, useRef, useState } from "react";

import type { ImportReport } from "@/lib/backup";
import { type BackupPreview, type Counts, countsOf, describeCounts, isEmptyWorkspace, lostWithoutReplacement, readBackupFile } from "@/lib/backup-preview";
import { api, ApiError, workspaceEpoch } from "@/lib/client";
import { useFocusTrap } from "@/lib/focus-trap";
import { restoreGate, WORKSPACE_CHANGED_MESSAGE } from "@/lib/restore-guard";

import { useToast } from "./ui";

type Step =
  | { t: "idle" }
  | { t: "reading"; name: string }
  | { t: "invalid"; name: string; error: string; issues?: string[] }
  | { t: "ready"; name: string; text: string; preview: Extract<BackupPreview, { ok: true }> }
  | { t: "restoring"; name: string }
  | { t: "done"; report: ImportReport }
  | { t: "failed"; name: string; error: string };

export function BackupDialog({ onClose, onRestored }: { onClose: () => void; onRestored: () => void }) {
  const toast = useToast();
  const [limit, setLimit] = useState<number | null>(null);
  const [current, setCurrent] = useState<Counts | null>(null);
  /** The workspace epoch `current` was counted under: a confirmation is only for that one. */
  const [countedEpoch, setCountedEpoch] = useState<string | null>(null);
  const [counting, setCounting] = useState(true);
  const [changed, setChanged] = useState(false);
  const countRound = useRef(0);
  /** Set while this dialog's own restore runs: its epoch bump isn't "someone else's change". */
  const ownRestore = useRef(false);
  const [step, setStep] = useState<Step>({ t: "idle" });
  const [understood, setUnderstood] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const busy = step.t === "reading" || step.t === "restoring";
  const dialog = useRef<HTMLDivElement>(null);
  // Tab stays in the dialog; focus that slips out is pulled back; Escape then closes the dialog
  // (unless a read or restore is running), never anything behind it. Declared before the focus
  // effect below (and a layout effect besides), so giving focus back never races the trap.
  useFocusTrap(dialog, () => !busy && onClose());

  /**
   * What a restore would replace, counted from the same lists the app shows, and the epoch they
   * were counted under. A round superseded by a newer one (another epoch change) is dropped; one
   * that saw the epoch move mid-count is simply counted again.
   */
  const recount = useCallback(async () => {
    const round = ++countRound.current;
    // Nothing from the previous count stays usable while this one runs: no old counts on screen,
    // no confirmation, no counted epoch (the checkbox is disabled until the new counts arrive).
    setCounting(true);
    setCurrent(null);
    setCountedEpoch(null);
    setUnderstood(false);
    for (let attempt = 0; attempt < 3; attempt++) {
      const gen = workspaceEpoch.generation;
      try {
        const [projects, tasks, notes, decisions, links, attachments, more] = await Promise.all([
          api.projects(),
          api.tasks(),
          api.notes(),
          api.decisions(),
          api.links(),
          api.attachments({}),
          api.backupCounts(),
        ]);
        if (round !== countRound.current) return;
        if (workspaceEpoch.generation !== gen) continue; // the workspace moved while counting
        setUnderstood(false); // a tick given while counting confirmed nothing: confirm the new counts
        setCurrent(countsOf({ projects, tasks, notes, decisions, links, attachments }, more));
        setCountedEpoch(workspaceEpoch.current);
        setCounting(false);
        return;
      } catch {
        if (round !== countRound.current) return;
      }
    }
    if (round === countRound.current) setCounting(false); // restore stays disabled: counts unknown
  }, []);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    first.current?.focus();
    let live = true;
    api.backupLimits().then((l) => live && setLimit(l.maxBytes)).catch(() => {});
    void recount();
    // Any workspace replacement while the dialog is open — another tab's or agent's import, or
    // this dialog's own restore — voids the confirmation: uncheck it and count again.
    const off = workspaceEpoch.subscribe(() => {
      if (!live) return;
      setUnderstood(false);
      setCountedEpoch(null);
      if (!ownRestore.current) setChanged(true);
      void recount();
    });
    return () => {
      live = false;
      countRound.current++;
      off();
      back?.focus?.();
    };
  }, [recount]);

  async function download() {
    setDownloading(true);
    try {
      // Fetched first so a refusal (422: records a restore would reject, or over the size limit)
      // shows here instead of a "download started" that never arrives.
      const json = await api.backupText();
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `friday-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast("Backup downloaded");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setDownloading(false);
    }
  }

  async function choose(f: File | undefined) {
    if (!f) return;
    setUnderstood(false);
    setChanged(false);
    setStep({ t: "reading", name: f.name });
    let next: Step = { t: "invalid", name: f.name, error: "Couldn’t read this file — try choosing it again" };
    try {
      // Size-checked before reading; never throws (read and preview errors come back as ok:false).
      const r = await readBackupFile(f, limit ?? 100 * 1024 * 1024);
      next = r.ok && r.text !== undefined ? { t: "ready", name: f.name, text: r.text, preview: r } : !r.ok ? { t: "invalid", name: f.name, error: r.error, issues: r.issues } : next;
    } catch (e) {
      next = { t: "invalid", name: f.name, error: `Couldn’t read this file: ${(e as Error).message}` };
    } finally {
      // Always leave "reading": the dialog can be closed and another file chosen.
      setStep(next);
    }
  }

  const replacing = current !== null && !isEmptyWorkspace(current);

  async function restore() {
    if (step.t !== "ready") return;
    // Re-checked at the moment of sending: the confirmation is for the workspace that was
    // counted, and nothing else.
    const gate = restoreGate({ replacing, understood, countedEpoch, currentEpoch: workspaceEpoch.current, counting, counted: current !== null });
    if (!gate.ok) {
      if (gate.reason === "changed") {
        setUnderstood(false);
        setChanged(true);
        void recount();
      }
      return;
    }
    const ready = step;
    setStep({ t: "restoring", name: ready.name });
    ownRestore.current = true;
    try {
      // Sent for the counted epoch: if the workspace was replaced after counting (even by a
      // client this tab hasn't heard from), the server refuses with 409.
      const report = await api.restoreBackup(ready.text, replacing, countedEpoch);
      setStep({ t: "done", report });
      setUnderstood(false);
      onRestored(); // the workspace reloads under its new epoch
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && workspaceEpoch.current !== countedEpoch) {
        // Someone else replaced the workspace first: back to the same file, re-confirm.
        setUnderstood(false);
        setChanged(true);
        setStep(ready);
        void recount();
      } else {
        setStep({ t: "failed", name: ready.name, error: (e as Error).message });
      }
    } finally {
      ownRestore.current = false;
    }
  }

  const gate = restoreGate({ replacing, understood, countedEpoch, currentEpoch: workspaceEpoch.current, counting, counted: current !== null });

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-obsidian/70 px-4 pt-[8vh] backdrop-blur-sm" onMouseDown={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-title"
        ref={dialog}
        tabIndex={-1}
        className="flex max-h-[84vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation(); // workspace shortcuts stay out of the dialog
          if (e.key === "Escape" && !busy) onClose();
        }}
      >
        <header className="border-b border-line px-5 py-4">
          <h2 id="backup-title" className="font-semibold">
            Backup &amp; restore
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            {current ? `This workspace: ${describeCounts(current)}.` : "Counting this workspace…"}
          </p>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
          <section className="space-y-2" aria-labelledby="backup-dl">
            <h3 id="backup-dl" className="label">
              Download a backup
            </h3>
            <p className="text-xs text-muted">
              One JSON file with every project, task (with its tickets and history), note, decision and link, plus each attachment’s <em>metadata</em>. The attachment
              files themselves aren’t inside it: they stay in <code className="font-mono">$FRIDAY_DATA_DIR/attachments</code> — copy that
              folder too if you’re moving to another machine.
            </p>
            <button ref={first} className="btn" onClick={download} disabled={downloading}>
              {downloading ? "Preparing…" : "Download backup (.json)"}
            </button>
          </section>

          <section className="space-y-2 border-t border-line pt-4" aria-labelledby="backup-rs">
            <h3 id="backup-rs" className="label">
              Restore from a backup
            </h3>
            <p className="text-xs text-muted">
              The file is checked here first — size{limit ? ` (up to ${(limit / 1024 / 1024).toFixed(0)} MB)` : ""}, JSON, and every record
              — with the same rules the server uses. Nothing changes until you confirm.
            </p>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
            <button className="btn" onClick={() => file.current?.click()} disabled={busy}>
              Choose backup file…
            </button>

            {step.t === "reading" && <p className="text-xs text-muted">Checking {step.name}…</p>}

            {(step.t === "invalid" || step.t === "failed") && (
              <div role="alert" className="rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-xs">
                <p className="font-medium text-danger">
                  {step.name}: {step.error}
                </p>
                {step.t === "invalid" && step.issues && (
                  <ul className="mt-1.5 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4 font-mono text-[11px] text-ink-2">
                    {step.issues.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {step.t === "ready" && (
              <div className="space-y-2.5 rounded-md border border-line px-3 py-2.5 text-xs">
                {changed && (
                  <p role="alert" className="rounded border border-amber/40 bg-amber/10 px-2.5 py-1.5 text-amber">
                    {WORKSPACE_CHANGED_MESSAGE}
                  </p>
                )}
                <p>
                  <span className="font-medium text-ink">{step.name}</span> — exported {step.preview.exportedAt.slice(0, 16).replace("T", " ")} UTC
                  from Friday {step.preview.appVersion}: <span className="text-ink-2">{describeCounts(step.preview.counts)}</span>.
                </p>
                {step.preview.counts.attachments > 0 && (
                  <p className="text-muted">
                    Attachments: {step.preview.counts.attachments} file record{step.preview.counts.attachments === 1 ? "" : "s"}. Each is restored only
                    if its file is still in this server’s attachments folder (same SHA-256); the others are skipped and listed afterwards.
                  </p>
                )}
                {replacing ? (
                  <div className="rounded border border-danger/40 bg-danger/5 px-2.5 py-2">
                    <p className="font-medium text-danger">This replaces your entire workspace.</p>
                    <p className="mt-0.5 text-ink-2">
                      Everything in Friday now — {describeCounts(current!)} — is deleted and replaced by the backup’s contents. Download a
                      backup first if you might want it back.
                    </p>
                    {lostWithoutReplacement(current!, step.preview.counts) && (
                      <p className="mt-1.5 font-medium text-danger">
                        This backup has nothing to replace {lostWithoutReplacement(current!, step.preview.counts)}: they are lost.
                      </p>
                    )}
                    <p className="mt-1.5 font-medium text-danger">
                      Attachment files are permanently deleted from disk.
                    </p>
                    <p className="mt-0.5 text-ink-2">
                      Every attachment file this backup doesn’t keep is removed from <code className="font-mono">$FRIDAY_DATA_DIR/attachments</code>, and
                      JSON backups don’t contain file contents — a downloaded backup can’t bring them back. Copy your{" "}
                      <code className="font-mono">FRIDAY_DATA_DIR/attachments</code> folder somewhere safe before replacing.
                    </p>
                    <label className="mt-2 flex cursor-pointer items-center gap-2 text-ink">
                      <input
                        type="checkbox"
                        className="accent-danger"
                        checked={understood}
                        disabled={counting}
                        onChange={(e) => setUnderstood(e.target.checked)}
                      />
                      I understand everything currently in Friday, including attachment files, will be replaced
                    </label>
                  </div>
                ) : (
                  current ? (
                    <p className="text-muted">This workspace is empty: the backup is restored into it.</p>
                  ) : (
                    <p className="text-muted">Counting this workspace before you can restore…</p>
                  )
                )}
                <button
                  className={replacing ? "btn border-danger/50 text-danger hover:bg-danger/10" : "btn-accent"}
                  disabled={!gate.ok}
                  onClick={restore}
                >
                  {replacing ? "Replace workspace with this backup" : "Restore backup"}
                </button>
              </div>
            )}

            {step.t === "restoring" && <p className="text-xs text-muted">Restoring {step.name}…</p>}

            {step.t === "done" && (
              <div role="status" className="rounded-md border border-ok/40 bg-ok/5 px-3 py-2 text-xs">
                <p className="font-medium text-ok">
                  Restored{step.report.mode === "replace" ? " (workspace replaced)" : ""}: {describeCounts(step.report.imported)}.
                </p>
                {step.report.skippedAttachments.length > 0 && (
                  <>
                    <p className="mt-1 text-ink-2">
                      {step.report.skippedAttachments.length} attachment{step.report.skippedAttachments.length === 1 ? " was" : "s were"} skipped — the
                      file isn’t on this server:
                    </p>
                    <ul className="mt-1 max-h-28 list-disc space-y-0.5 overflow-y-auto pl-4 text-muted">
                      {step.report.skippedAttachments.map((a) => (
                        <li key={a.id}>
                          {a.filename} — {a.reason}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p className="mt-1 text-muted">The workspace is reloading with the restored data.</p>
              </div>
            )}
          </section>
        </div>

        <footer className="flex justify-end border-t border-line px-5 py-3">
          <button className="btn" onClick={onClose} disabled={busy}>
            {step.t === "done" ? "Done" : "Close"}
          </button>
        </footer>
      </div>
    </div>
  );
}
