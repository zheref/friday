"use client";

import { Copy, Download } from "lucide-react";
// Pick projects and copy (or download) them as ONE Markdown bundle — GET /api/v1/export.
import { useEffect, useMemo, useRef, useState } from "react";

import { useFocusTrap } from "@/lib/focus-trap";

import { api, copyText } from "@/lib/client";
import { bundleQuery, toggleAll } from "@/lib/bundle-select";
import { matchesQuery } from "@/lib/records";
import type { Project } from "@/lib/storage/types";

import { Glyph, ProjectStatusIcon } from "./icons";
import { useToast } from "./ui";

export function BundleDialog({ projects, initial, onClose }: { projects: Project[]; initial: string[]; onClose: () => void }) {
  const toast = useToast();
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initial.filter((id) => projects.some((p) => p.id === id))));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => projects.filter((p) => matchesQuery(query, p.name)), [projects, query]);
  // Kept in sidebar order, whatever order they were ticked in.
  const ids = projects.filter((p) => picked.has(p.id)).map((p) => p.id);
  const q = bundleQuery(ids);

  const dialog = useRef<HTMLDivElement>(null);
  // Before the focus effect (and a layout effect besides): giving focus back never races the trap.
  useFocusTrap(dialog, onClose);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    filter.current?.focus();
    return () => back?.focus?.();
  }, []);

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function copy() {
    if (!ids.length) return;
    setBusy(true);
    setError(null);
    try {
      const md = await api.exportBundle(ids);
      if (await copyText(md)) {
        toast(`Copied ${ids.length} project${ids.length === 1 ? "" : "s"} · ${md.length.toLocaleString()} chars`);
        onClose();
      } else setError("Couldn’t copy — the clipboard isn’t available here. Download the .md instead.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-obsidian/70 px-4 pt-[10vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bundle-title"
        ref={dialog}
        tabIndex={-1}
        className="flex max-h-[75vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation(); // workspace shortcuts stay out of the dialog
          if (e.key === "Escape") onClose();
          else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void copy();
          }
        }}
      >
        <header className="border-b border-line px-5 py-4">
          <h2 id="bundle-title" className="font-semibold">
            Multi-project bundle
          </h2>
          <p className="mt-0.5 text-xs text-muted">Several projects — tasks, notes, decisions, links, files — as one Markdown document for an LLM.</p>
        </header>
        <div className="flex items-center gap-2 border-b border-line px-5 py-2.5">
          <input
            ref={filter}
            type="search"
            className="field flex-1 py-1.5 text-[13px]"
            placeholder="Filter projects…"
            aria-label="Filter projects"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="btn-ghost text-xs" onClick={() => setPicked((s) => toggleAll(s, shown.map((p) => p.id)))}>
            {shown.length && shown.every((p) => picked.has(p.id)) ? "Select none" : "Select all"}
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 py-2" aria-label="Projects">
          {shown.map((p) => (
            <li key={p.id}>
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-1.5 text-sm hover:bg-surface-2">
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} className="accent-cyan" />
                <ProjectStatusIcon status={p.status} />
                <span className={`truncate ${p.status === "archived" ? "text-muted" : ""}`}>{p.name}</span>
                <span className="ml-auto font-mono text-[10px] text-muted">{p.status}</span>
              </label>
            </li>
          ))}
          {!shown.length && <li className="px-3 py-4 text-xs text-muted">{projects.length ? "No project matches." : "No projects yet."}</li>}
        </ul>
        {error && (
          <p className="border-t border-line px-5 py-2 text-xs text-danger" role="alert">
            {error}
          </p>
        )}
        <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="text-xs text-muted">
            {ids.length} of {projects.length} selected
          </span>
          <button className="btn ml-auto" onClick={onClose}>
            Cancel
          </button>
          {ids.length ? (
            <a className="btn" href={`/api/v1/export?${q.search}&download`} download onClick={() => toast("Bundle download started")}>
              <Glyph icon={Download} /> Download .md
            </a>
          ) : (
            <button className="btn" disabled>
              <Glyph icon={Download} /> Download .md
            </button>
          )}
          <button className="btn-accent" disabled={!ids.length || busy} onClick={copy} title="Copy Markdown (⌘↵)">
            <Glyph icon={Copy} /> {busy ? "Copying…" : "Copy Markdown"}
          </button>
        </footer>
      </div>
    </div>
  );
}
