"use client";

import { Bot, Check, Copy, Download, X } from "lucide-react";
// The corporate agent skill: read it, copy it, or download it as SKILL.md — GET /api/v1/skill.
import { useCallback, useEffect, useRef, useState } from "react";

import { api, copyText, saveText } from "@/lib/client";
import { useFocusTrap } from "@/lib/focus-trap";

import { Glyph } from "./icons";

export function SkillDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);

  const dialog = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  // Before the focus effect (and a layout effect besides): giving focus back never races the trap.
  useFocusTrap(dialog, onClose);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    return () => back?.focus?.();
  }, []);

  const load = useCallback(() => {
    setError(null);
    api.skill().then(setText, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  // The text is already here, so the copy still counts as part of the click.
  async function copy() {
    if (text === null) return;
    setCopied((await copyText(text)) ? "ok" : "failed");
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-obsidian/70 px-4 pt-[8vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-title"
        ref={dialog}
        tabIndex={-1}
        className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl outline-none"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation(); // workspace shortcuts stay out of the dialog
          if (e.key === "Escape") onClose();
        }}
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <Glyph icon={Bot} md className="mt-1 text-cyan" />
          <div className="min-w-0 flex-1">
            <h2 id="skill-title" className="font-semibold">
              Agent skill
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Teaches an AI agent on another machine to use this Friday with <code className="font-mono text-ink-2">curl</code>, under strict privacy rules. Save it there as{" "}
              <code className="font-mono text-ink-2">friday-corporate/SKILL.md</code>.
            </p>
          </div>
          <button ref={closeBtn} className="btn-ghost" onClick={onClose} aria-label="Close agent skill (Esc)">
            <Glyph icon={X} md />
          </button>
        </header>
        {error !== null ? (
          <div role="alert" className="flex items-center gap-3 px-5 py-8 text-sm text-danger">
            <span className="min-w-0 flex-1 break-words">Couldn’t load the skill: {error}</span>
            <button className="btn" onClick={load}>
              Retry
            </button>
          </div>
        ) : (
          <pre
            tabIndex={0}
            role="region"
            aria-label="SKILL.md"
            aria-busy={text === null}
            className="min-h-0 min-w-0 flex-1 overflow-auto whitespace-pre-wrap bg-obsidian px-5 py-4 font-mono text-[12px] leading-relaxed text-ink-2 [overflow-wrap:anywhere] focus-visible:-outline-offset-2!"
          >
            {text ?? "Loading…"}
          </pre>
        )}
        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <span role="status" className={`min-w-0 flex-1 text-xs ${copied === "failed" ? "text-danger" : "text-ok"}`}>
            {copied === "ok" && "Copied to the clipboard"}
            {copied === "failed" && "Couldn’t copy: the clipboard isn’t available here. Download the file instead."}
          </span>
          {/* Saves the text shown, not a second response nobody checked. */}
          <button className="btn" disabled={text === null} onClick={() => text !== null && saveText(text, "SKILL.md", "text/markdown;charset=utf-8")}>
            <Glyph icon={Download} /> Download
          </button>
          <button className="btn-accent" disabled={text === null} onClick={() => void copy()} title="Copy the full Markdown">
            <Glyph icon={copied === "ok" ? Check : Copy} /> {copied === "ok" ? "Copied" : "Copy"}
          </button>
        </footer>
      </div>
    </div>
  );
}
