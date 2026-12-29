"use client";

// Attachments UI shared by the task panel and the project's Files tab: drag-and-drop and
// clipboard-paste uploads with per-file progress, inline previews (images in a lightbox, text,
// Markdown and JSON bounded to the first 256 KB, PDFs in the browser's viewer), download, delete.
// What may render inline is decided by lib/files.ts — the same rule the server serves by.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useFocusTrap } from "@/lib/focus-trap";
import { createPortal } from "react-dom";

import { api, ApiError, serverMaybeReachable, type TextPreview, type UploadLimits, uploadWithProgress, workspaceEpoch } from "@/lib/client";
import { OFFLINE_WRITE_MESSAGE } from "@/lib/client-store";
import { DEFAULT_MAX_UPLOAD_MB, humanSize, isJsonFile, isMarkdownFile, modalOpen, pastedFileName, pasteTarget, previewKind, uploadProblem } from "@/lib/files";
import type { Attachment } from "@/lib/storage/types";

import { MarkdownView } from "./Markdown";
import { useToast } from "./ui";

const contentUrl = (a: Attachment, q = "") => `/api/v1/attachments/${a.id}/content${q}`;

// ---- limits ---------------------------------------------------------------------------

let limitsPromise: Promise<UploadLimits> | null = null;

/** The server's upload limits (fetched once per page); null until known. */
export function useUploadLimits(): UploadLimits | null {
  const [limits, setLimits] = useState<UploadLimits | null>(null);
  useEffect(() => {
    let alive = true;
    limitsPromise ??= api.uploadLimits().catch((e) => {
      limitsPromise = null; // retry next time
      throw e;
    });
    limitsPromise.then((l) => alive && setLimits(l)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return limits;
}

// ---- uploads --------------------------------------------------------------------------

export interface UploadItem {
  key: string;
  name: string;
  size: number;
  progress: number;
  state: "queued" | "uploading" | "done" | "error";
  error?: string;
}

let uploadSeq = 0;

export const QUEUED_ACROSS_RESTORE = "Not uploaded — the workspace was restored from a backup after this file was queued";

/** Queue files for upload one at a time, with progress; `onUploaded` runs once per batch. */
export function useUploader(target: { projectId: string; taskId?: string }, onUploaded: () => void) {
  const toast = useToast();
  const limits = useUploadLimits();
  const [items, setItems] = useState<UploadItem[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ target, onUploaded, limits });
  latest.current = { target, onUploaded, limits };

  const update = useCallback((key: string, patch: Partial<UploadItem>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x))), []);
  const dismiss = useCallback((key: string) => setItems((xs) => xs.filter((x) => x.key !== key)), []);

  const add = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      // A restored workspace is still loading: refuse now (mirrors Workspace.patchTask) — the
      // generation captured below would otherwise be the new one, and the files would be sent.
      if (workspaceEpoch.stale) {
        toast("The workspace was just restored from a backup — wait for it to load, then try again", "error");
        return;
      }
      if (!serverMaybeReachable()) {
        toast(OFFLINE_WRITE_MESSAGE, "error"); // nothing queued: offline uploads would only fail one by one
        return;
      }
      const { target: to, limits: lim } = latest.current;
      const max = lim?.maxBytes ?? DEFAULT_MAX_UPLOAD_MB * 1024 * 1024;
      const now = new Date();
      // The workspace these files were dropped into: a restore before one is sent must not land
      // it in the restored workspace (mirrors Workspace.patchTask).
      const gen = workspaceEpoch.generation;
      let ok = 0;
      let failed = 0;
      for (const raw of files) {
        const name = pastedFileName(raw.name, raw.type, now);
        const file = name === raw.name ? raw : new File([raw], name, { type: raw.type, lastModified: raw.lastModified });
        const key = `up-${++uploadSeq}`;
        const problem = uploadProblem(file, max);
        setItems((xs) => [...xs, { key, name, size: file.size, progress: 0, state: problem ? "error" : "queued", error: problem ?? undefined }]);
        if (problem) {
          failed++;
          continue;
        }
        chain.current = chain.current.then(async () => {
          if (!workspaceEpoch.stillCurrent(gen)) {
            failed++;
            update(key, { state: "error", error: QUEUED_ACROSS_RESTORE });
            return;
          }
          update(key, { state: "uploading" });
          try {
            await uploadWithProgress({ projectId: to.projectId, taskId: to.taskId, file }, (progress) => update(key, { progress }));
            update(key, { state: "done", progress: 1 });
            ok++;
            setTimeout(() => dismiss(key), 2500);
          } catch (e) {
            failed++;
            update(key, { state: "error", error: e instanceof ApiError || e instanceof Error ? e.message : String(e) });
          }
        });
      }
      chain.current = chain.current.then(() => {
        if (ok) {
          toast(`Uploaded ${ok} file${ok === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}`, failed ? "error" : undefined);
          if (workspaceEpoch.stillCurrent(gen)) latest.current.onUploaded(); // an old batch never supersedes restore recovery
        } else if (failed) toast(`${failed === 1 ? "The file wasn't" : `${failed} files weren't`} uploaded`, "error");
      });
    },
    [toast, update, dismiss],
  );

  return { items, add, dismiss, limits };
}

export function UploadQueue({ items, onDismiss }: { items: UploadItem[]; onDismiss: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1.5" aria-label="Uploads" aria-live="polite">
      {items.map((it) => (
        <li key={it.key} className={`rounded-md border px-3 py-2 text-xs ${it.state === "error" ? "border-danger/40 bg-danger/5" : "border-line"}`}>
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-ink-2">{it.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted">{humanSize(it.size)}</span>
            <span className={`ml-auto shrink-0 ${it.state === "error" ? "text-danger" : it.state === "done" ? "text-ok" : "text-muted"}`}>
              {it.state === "queued" ? "Waiting…" : it.state === "uploading" ? `${Math.round(it.progress * 100)}%` : it.state === "done" ? "Uploaded" : "Failed"}
            </span>
            {(it.state === "error" || it.state === "done") && (
              <button className="btn-ghost px-1 text-[11px]" onClick={() => onDismiss(it.key)} aria-label={`Dismiss ${it.name}`}>
                ✕
              </button>
            )}
          </div>
          {it.state === "uploading" && (
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(it.progress * 100)} aria-label={`Uploading ${it.name}`}>
              <div className="h-full bg-cyan transition-[width]" style={{ width: `${it.progress * 100}%` }} />
            </div>
          )}
          {it.error && <p className="mt-1 text-danger/90">{it.error}</p>}
        </li>
      ))}
    </ul>
  );
}

/** One-line rules shown beside every upload control. */
export function uploadHint(limits: UploadLimits | null) {
  return `Up to ${humanSize(limits?.maxBytes ?? DEFAULT_MAX_UPLOAD_MB * 1024 * 1024)} per file · images, text & PDFs preview inline; other files download`;
}

// ---- drag and drop ------------------------------------------------------------------

const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** Make an element a drop target for files; `dragging` is true while files hover over it. */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const props = {
    onDragEnter: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (modalOpen(document)) return; // a dialog covers this drop target
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // never let the browser open the file instead
      depth.current = 0;
      setDragging(false);
      // A drop onto a modal (the lightbox, the palette…) is not a drop onto the task or project
      // it hides — React events from a portal still bubble here through the component tree.
      if (modalOpen(document)) return;
      onFiles(Array.from(e.dataTransfer.files));
    },
  };
  return { dragging, props };
}

export function DropOverlay({ show, label }: { show: boolean; label: string }) {
  if (!show) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg border-2 border-dashed border-cyan/60 bg-obsidian/80 text-sm font-medium text-cyan backdrop-blur-sm">
      {label}
    </div>
  );
}

// ---- clipboard paste ------------------------------------------------------------------

// The highest-priority target wins (the task panel over the Files tab behind it), then the
// newest mounted among equals.
type PasteTarget = { current: (files: File[]) => void; priority: number };
const pasteTargets: PasteTarget[] = [];


const isEditable = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA"].includes(t.tagName));

function onDocumentPaste(e: ClipboardEvent) {
  const top = pasteTarget(pasteTargets);
  const files = Array.from(e.clipboardData?.files ?? []);
  if (!top || !files.length) return;
  // A dialog covers the uploader: never upload, unseen, to the task or project behind it.
  if (modalOpen(document)) return;
  // Copying from a spreadsheet puts text AND a picture of it on the clipboard: into a text
  // field, that paste is text, not an upload.
  if (isEditable(e.target) && Array.from(e.clipboardData?.types ?? []).includes("text/plain")) return;
  e.preventDefault();
  top.current(files);
}

/** ⌘V with files on the clipboard uploads them here (while mounted and enabled). */
export function usePasteFiles(onFiles: (files: File[]) => void, { enabled = true, priority = 0 }: { enabled?: boolean; priority?: number } = {}) {
  const ref = useRef(onFiles);
  ref.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    const entry: PasteTarget = { current: (f: File[]) => ref.current(f), priority };
    pasteTargets.push(entry);
    if (pasteTargets.length === 1) document.addEventListener("paste", onDocumentPaste);
    return () => {
      const i = pasteTargets.indexOf(entry);
      if (i >= 0) pasteTargets.splice(i, 1);
      if (!pasteTargets.length) document.removeEventListener("paste", onDocumentPaste);
    };
  }, [enabled, priority]);
}

// ---- list + previews ----------------------------------------------------------------

const KIND_ICON = { image: "▣", pdf: "▤", text: "≡", none: "◇" } as const;

export function AttachmentList({
  attachments,
  onDeleted,
  taskTitle,
  empty,
}: {
  attachments: Attachment[];
  onDeleted: () => void;
  /** Shown as "↳ task" on task files (Files tab). */
  taskTitle?: (taskId: string) => string | undefined;
  empty?: React.ReactNode;
}) {
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null); // text preview expanded
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const images = useMemo(() => attachments.filter((a) => previewKind(a.mimeType, a.filename) === "image"), [attachments]);

  async function remove(a: Attachment) {
    if (!window.confirm(`Delete ${a.filename}? This can't be undone.`)) return;
    setDeleting(a.id);
    try {
      await api.deleteAttachment(a.id);
      toast(`Deleted ${a.filename}`);
      onDeleted();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setDeleting(null);
    }
  }

  if (!attachments.length) return <>{empty ?? null}</>;

  return (
    <>
      <ul className="space-y-1.5">
        {attachments.map((a) => {
          const kind = previewKind(a.mimeType, a.filename);
          const task = a.taskId && taskTitle ? taskTitle(a.taskId) ?? a.taskId : null;
          const primary =
            kind === "image"
              ? () => setLightbox(images.findIndex((x) => x.id === a.id))
              : kind === "text"
                ? () => setOpen((o) => (o === a.id ? null : a.id))
                : null;
          return (
            <li key={a.id} className="rounded-lg border border-line bg-surface/40">
              <div className="flex items-center gap-3 px-3 py-2 text-sm">
                {kind === "image" ? (
                  <button className="size-10 shrink-0 overflow-hidden rounded border border-line bg-surface-2" onClick={primary!} aria-label={`View ${a.filename}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, same-origin bytes */}
                    <img src={contentUrl(a)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
                  </button>
                ) : (
                  <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded border border-line bg-surface-2 text-muted">
                    {KIND_ICON[kind]}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  {primary ? (
                    <button className="block max-w-full truncate text-left font-medium hover:text-cyan" onClick={primary} aria-expanded={kind === "text" ? open === a.id : undefined}>
                      {a.filename}
                    </button>
                  ) : kind === "pdf" ? (
                    <a className="block truncate font-medium hover:text-cyan" href={contentUrl(a)} target="_blank" rel="noreferrer">
                      {a.filename}
                    </a>
                  ) : (
                    <a className="block truncate font-medium hover:text-cyan" href={contentUrl(a, "?download")} download>
                      {a.filename}
                    </a>
                  )}
                  <div className="truncate font-mono text-[11px] text-muted">
                    {humanSize(a.size)} · {a.mimeType} · {a.createdAt.slice(0, 10)}
                    {task && <span className="font-sans"> · ↳ {task}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {kind === "text" && (
                    <button className="btn-ghost text-xs" onClick={primary!}>
                      {open === a.id ? "Hide" : "Preview"}
                    </button>
                  )}
                  {(kind === "pdf" || kind === "image") && (
                    <a className="btn-ghost text-xs" href={contentUrl(a)} target="_blank" rel="noreferrer" title="Open in a new tab">
                      Open
                    </a>
                  )}
                  <a className="btn-ghost text-xs" href={contentUrl(a, "?download")} download title={`Download ${a.filename}`}>
                    Download
                  </a>
                  <button className="btn-ghost text-xs text-danger/80 hover:text-danger" disabled={deleting === a.id} onClick={() => remove(a)} aria-label={`Delete ${a.filename}`}>
                    {deleting === a.id ? "…" : "Delete"}
                  </button>
                </div>
              </div>
              {open === a.id && kind === "text" && <TextPreviewPanel attachment={a} />}
            </li>
          );
        })}
      </ul>
      {lightbox !== null && images[lightbox] && <Lightbox images={images} index={lightbox} onIndex={setLightbox} onClose={() => setLightbox(null)} />}
    </>
  );
}

function TextPreviewPanel({ attachment: a }: { attachment: Attachment }) {
  const [state, setState] = useState<{ preview?: TextPreview; error?: string }>({});
  const md = isMarkdownFile(a.mimeType, a.filename);
  const [rendered, setRendered] = useState(md);
  useEffect(() => {
    let alive = true;
    api
      .attachmentText(a.id)
      .then((preview) => alive && setState({ preview }))
      .catch((e) => alive && setState({ error: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [a.id]);

  const body = useMemo(() => {
    const p = state.preview;
    if (!p || p.truncated || !isJsonFile(a.mimeType, a.filename)) return p?.text ?? "";
    try {
      return JSON.stringify(JSON.parse(p.text), null, 2);
    } catch {
      return p.text;
    }
  }, [state.preview, a.mimeType, a.filename]);

  return (
    <div className="border-t border-line px-3 py-2">
      {state.error ? (
        <p className="text-xs text-danger">{state.error}</p>
      ) : !state.preview ? (
        <p className="text-xs text-muted">Loading preview…</p>
      ) : (
        <>
          {md && (
            <div className="mb-1.5 flex gap-1 text-[11px]">
              <button className={`btn-ghost px-1.5 py-0.5 ${rendered ? "text-ink" : "text-muted"}`} aria-pressed={rendered} onClick={() => setRendered(true)}>
                Rendered
              </button>
              <button className={`btn-ghost px-1.5 py-0.5 ${!rendered ? "text-ink" : "text-muted"}`} aria-pressed={!rendered} onClick={() => setRendered(false)}>
                Source
              </button>
            </div>
          )}
          <div className="max-h-96 overflow-auto rounded-md bg-surface-2/60 p-3">
            {md && rendered ? (
              <MarkdownView source={body} />
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-ink-2">{body || "(empty)"}</pre>
            )}
          </div>
          {state.preview.truncated && (
            <p className="mt-1.5 text-[11px] text-muted">
              Showing the first {humanSize(new TextEncoder().encode(state.preview.text).byteLength)} of {humanSize(state.preview.totalBytes)} —{" "}
              <a className="text-cyan hover:underline" href={contentUrl(a, "?download")} download>
                download
              </a>{" "}
              for the whole file.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Stop a drag here: not passed to enclosing drop targets, not opened by the browser. */
const swallowDrag = (e: React.DragEvent) => {
  e.stopPropagation();
  e.preventDefault();
};

function Lightbox({ images, index, onIndex, onClose }: { images: Attachment[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const a = images[index];
  const close = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Tab stays in the lightbox; focus that slips out (a click on the image) comes back, and an
  // Escape pressed meanwhile closes the LIGHTBOX — never the task panel underneath. Before the
  // focus effect (and a layout effect besides): giving focus back never races the trap.
  useFocusTrap(dialog, onClose);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => back?.focus?.();
  }, []);
  const step = (d: number) => onIndex((index + d + images.length) % images.length);
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Image: ${a.filename}`}
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col bg-obsidian/90 outline-none backdrop-blur-sm"
      onMouseDown={onClose}
      // Portal events bubble through the React tree: a file dropped on the lightbox must not
      // reach the task panel's or Files tab's drop handlers (and upload, unseen, behind it).
      onDragEnter={swallowDrag}
      onDragOver={swallowDrag}
      onDragLeave={swallowDrag}
      onDrop={swallowDrag}
      onKeyDown={(e) => {
        e.stopPropagation(); // the task panel / workspace shortcuts stay out of it
        if (e.key === "Escape") onClose();
        else if (e.key === "ArrowRight" && images.length > 1) step(1);
        else if (e.key === "ArrowLeft" && images.length > 1) step(-1);
      }}
    >
      <div className="flex items-center gap-3 px-5 py-3 text-sm" onMouseDown={(e) => e.stopPropagation()}>
        <span className="truncate font-medium">{a.filename}</span>
        <span className="font-mono text-[11px] text-muted">
          {humanSize(a.size)}
          {images.length > 1 && ` · ${index + 1} / ${images.length}`}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {images.length > 1 && (
            <>
              <button className="btn-ghost" onClick={() => step(-1)} aria-label="Previous image">
                ←
              </button>
              <button className="btn-ghost" onClick={() => step(1)} aria-label="Next image">
                →
              </button>
            </>
          )}
          <a className="btn-ghost text-xs" href={contentUrl(a, "?download")} download>
            Download
          </a>
          <button ref={close} className="btn-ghost" onClick={onClose} aria-label="Close (Esc)">
            ✕
          </button>
        </div>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center p-6">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, same-origin bytes */}
        <img src={contentUrl(a)} alt={a.filename} className="max-h-full max-w-full rounded object-contain shadow-2xl" onMouseDown={(e) => e.stopPropagation()} />
      </div>
    </div>,
    document.body,
  );
}
