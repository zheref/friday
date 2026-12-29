"use client";

import { Bot, Check, Copy, Download, ExternalLink, X } from "lucide-react";
// The agent skills, one tab each: how to set the AI up step by step, and the Markdown to give it —
// GET /api/v1/skill?variant=…
import { useCallback, useEffect, useRef, useState } from "react";

import { api, copyText, saveText } from "@/lib/client";
import { EXTERNAL_LINK } from "@/lib/external-url";
import { useFocusTrap } from "@/lib/focus-trap";
import { SKILL_GUIDE, SKILL_TAB_LABEL } from "@/lib/skill-guide";
import { SKILL_VARIANTS, type SkillVariant } from "@/lib/skill-variants";

import { Glyph } from "./icons";

/** The numbered setup steps for one AI. */
export function SkillGuide({ variant }: { variant: SkillVariant }) {
  return (
    <ol className="space-y-4" aria-label={`Set up ${SKILL_TAB_LABEL[variant]}`}>
      {SKILL_GUIDE[variant].map((step, i) => (
        <li key={step.title} className="flex min-w-0 gap-3">
          <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full border border-cyan/40 font-mono text-[11px] text-cyan">
            {i + 1}
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <h3 className="text-[13px] font-medium text-ink">{step.title}</h3>
            {step.text.map((t) => (
              <p key={t} className="break-words text-xs leading-relaxed text-ink-2">
                {t}
              </p>
            ))}
            {step.code && (
              <pre className="min-w-0 whitespace-pre-wrap rounded-md border border-line bg-obsidian px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink-2 [overflow-wrap:anywhere]" data-snippet>
                {step.code}
              </pre>
            )}
            {step.bullets && (
              <ul className="list-disc space-y-1 pl-4 text-xs text-ink-2">
                {step.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
            {step.link && (
              <a href={step.link.url} {...EXTERNAL_LINK} className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-cyan hover:underline">
                <Glyph icon={ExternalLink} />
                <span className="min-w-0 truncate">
                  {step.link.label} · <span className="font-mono">{step.link.url}</span>
                </span>
              </a>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function SkillDialog({ onClose }: { onClose: () => void }) {
  const [variant, setVariant] = useState<SkillVariant>("corporate");
  const [texts, setTexts] = useState<Partial<Record<SkillVariant, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<SkillVariant, string>>>({});
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const text = texts[variant] ?? null;
  const error = errors[variant] ?? null;

  const dialog = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  // Before the focus effect (and a layout effect besides): giving focus back never races the trap.
  useFocusTrap(dialog, onClose);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    return () => back?.focus?.();
  }, []);

  // Each answer is kept under its own variant, so one that arrives after switching tabs can't
  // show up (or be copied) as the other skill.
  const load = useCallback((v: SkillVariant) => {
    setErrors((e) => ({ ...e, [v]: undefined }));
    api.skill(v).then(
      (t) => setTexts((x) => ({ ...x, [v]: t })),
      (e: Error) => setErrors((x) => ({ ...x, [v]: e.message })),
    );
  }, []);
  useEffect(() => load(variant), [load, variant]);

  // The text is already here, so the copy still counts as part of the click.
  async function copy() {
    if (text === null) return;
    setCopied((await copyText(text)) ? "ok" : "failed");
  }
  function pick(v: SkillVariant) {
    setVariant(v);
    setCopied(null);
  }
  const ready = text !== null && error === null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-obsidian/70 px-4 pt-[4dvh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-title"
        ref={dialog}
        tabIndex={-1}
        className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl outline-none"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation(); // workspace shortcuts stay out of the dialog
          if (e.key === "Escape") onClose();
        }}
      >
        <header className="flex shrink-0 items-center gap-3 px-5 pt-3">
          <Glyph icon={Bot} md className="text-cyan" />
          <h2 id="skill-title" className="min-w-0 flex-1 font-semibold">
            Agent skill
          </h2>
          <button ref={closeBtn} className="btn-ghost" onClick={onClose} aria-label="Close agent skill (Esc)">
            <Glyph icon={X} md />
          </button>
        </header>
        <div
          role="tablist"
          aria-label="Which AI"
          className="flex shrink-0 gap-1 border-b border-line px-4"
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const next = SKILL_VARIANTS[(SKILL_VARIANTS.indexOf(variant) + 1) % SKILL_VARIANTS.length]; // two tabs: either way is the other one
            pick(next);
            e.currentTarget.querySelector<HTMLElement>(`#skill-tab-${next}`)?.focus();
          }}
        >
          {SKILL_VARIANTS.map((v) => (
            <button
              key={v}
              id={`skill-tab-${v}`}
              role="tab"
              aria-selected={variant === v}
              aria-controls="skill-panel"
              tabIndex={variant === v ? 0 : -1}
              onClick={() => pick(v)}
              className={`-mb-px border-b px-3 py-2 text-[13px] transition-colors ${variant === v ? "border-cyan text-ink" : "border-transparent text-muted hover:text-ink-2"}`}
            >
              {SKILL_TAB_LABEL[v]}
            </button>
          ))}
        </div>
        {/* Narrow: guide, then preview, in one scroller. Wide: side by side, each its own. */}
        <div id="skill-panel" role="tabpanel" aria-labelledby={`skill-tab-${variant}`} className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          <div className="shrink-0 border-b border-line px-5 py-4 md:w-[24rem] md:overflow-y-auto md:border-b-0 md:border-r">
            <SkillGuide variant={variant} />
          </div>
          {error !== null ? (
            <div role="alert" className="flex min-w-0 flex-1 items-start gap-3 px-5 py-8 text-sm text-danger">
              <span className="min-w-0 flex-1 break-words">Couldn’t load the skill: {error}</span>
              <button className="btn" onClick={() => load(variant)}>
                Retry
              </button>
            </div>
          ) : (
            <pre
              key={variant}
              tabIndex={0}
              role="region"
              aria-label="SKILL.md"
              aria-busy={text === null}
              className="min-h-0 min-w-0 flex-1 overflow-auto whitespace-pre-wrap bg-obsidian px-5 py-4 font-mono text-[12px] leading-relaxed text-ink-2 [overflow-wrap:anywhere] focus-visible:-outline-offset-2! max-md:flex-none"
            >
              {text ?? "Loading…"}
            </pre>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <span role="status" className={`min-w-0 flex-1 text-xs ${copied === "failed" ? "text-danger" : "text-ok"}`}>
            {copied === "ok" && "Copied to the clipboard"}
            {copied === "failed" && "Couldn’t copy: the clipboard isn’t available here. Download the file instead."}
          </span>
          {/* Saves the text shown, not a second response nobody checked. */}
          <button className="btn" disabled={!ready} onClick={() => text !== null && saveText(text, "SKILL.md", "text/markdown;charset=utf-8")}>
            <Glyph icon={Download} /> Download
          </button>
          <button className="btn-accent" disabled={!ready} onClick={() => void copy()} title="Copy the full Markdown">
            <Glyph icon={copied === "ok" ? Check : Copy} /> {copied === "ok" ? "Copied" : "Copy"}
          </button>
        </footer>
      </div>
    </div>
  );
}
