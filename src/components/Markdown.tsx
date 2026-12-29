"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { isComposing } from "@/lib/keys";
import { applyFormat, editorText, type Format } from "@/lib/md-format";
import { setTaskChecked } from "@/lib/md-parse";
import { renderMarkdown } from "@/lib/md-render";

/** Rendered Markdown. Safe for any input: see md-parse.ts. */
export function MarkdownView({ source, onToggleTask, className = "" }: { source: string; onToggleTask?: (next: string) => void; className?: string }) {
  const nodes = useMemo(
    () => renderMarkdown(source, onToggleTask ? { onToggleTask: (line, checked, box) => onToggleTask(setTaskChecked(source, line, checked, box)) } : {}),
    [source, onToggleTask],
  );
  return <div className={`md ${className}`}>{nodes}</div>;
}

export type EditorMode = "write" | "preview" | "split";
const MODES: EditorMode[] = ["write", "split", "preview"];
const MODE_KEY = "friday.editorMode";

const TOOLS: { kind: Format; label: string; title: string; key?: string }[] = [
  { kind: "bold", label: "B", title: "Bold (⌘B)", key: "b" },
  { kind: "italic", label: "I", title: "Italic (⌘I)", key: "i" },
  { kind: "code", label: "</>", title: "Code (⌘E)", key: "e" },
  { kind: "checklist", label: "☐", title: "Checklist (⌘⇧C)" },
  { kind: "link", label: "↗", title: "Link (⌘⇧L)" },
];

function useEditorMode(): [EditorMode, (m: EditorMode) => void] {
  const [mode, setMode] = useState<EditorMode>("write");
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(MODE_KEY);
    } catch {
      /* storage blocked */
    }
    if (saved && (MODES as string[]).includes(saved)) setMode(saved as EditorMode);
  }, []);
  return [
    mode,
    (m) => {
      setMode(m);
      try {
        window.localStorage.setItem(MODE_KEY, m);
      } catch {
        /* private mode */
      }
    },
  ];
}

interface EditorProps {
  value: string;
  /** A checkbox ticked in the preview (defaults to onChange): lets a caller tell it from typing. */
  onToggleTask?: (next: string) => void;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
  minHeight?: string;
  autoFocus?: boolean;
  onBlur?: () => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
}

/** Markdown editor: Write / Split / Preview, a quiet formatting toolbar, and shortcuts. */
export function MarkdownEditor({ value: raw, onChange, onToggleTask, placeholder, label, minHeight = "min-h-64", autoFocus, onBlur, onKeyDown }: EditorProps) {
  // Work on the text as the textarea holds it (LF only): its selection offsets count in it.
  const value = useMemo(() => editorText(raw), [raw]);
  const [mode, setMode] = useEditorMode();
  const ta = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<[number, number] | null>(null);

  // Restore the selection after a toolbar edit re-renders the textarea.
  useEffect(() => {
    if (!pending.current || !ta.current) return;
    const [s, e] = pending.current;
    pending.current = null;
    ta.current.focus();
    ta.current.setSelectionRange(s, e);
  });

  function format(kind: Format) {
    const el = ta.current;
    if (!el) return;
    const r = applyFormat(kind, { text: value, start: el.selectionStart, end: el.selectionEnd });
    pending.current = [r.start, r.end];
    onChange(r.text);
  }

  function keys(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      const tool = !e.shiftKey ? TOOLS.find((t) => t.key === k) : k === "c" ? TOOLS[3] : k === "l" ? TOOLS[4] : undefined;
      if (tool) {
        e.preventDefault();
        format(tool.kind);
        return;
      }
    }
    // Enter inside a list continues it ("- [ ] " → next item); on an empty item, ends it.
    if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && !isComposing(e)) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        const at = el.selectionStart;
        const lineStart = value.lastIndexOf("\n", at - 1) + 1;
        const line = value.slice(lineStart, at);
        const m = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?/.exec(line);
        if (m) {
          e.preventDefault();
          if (line.length === m[0].length) {
            pending.current = [lineStart, lineStart];
            onChange(value.slice(0, lineStart) + value.slice(at));
          } else {
            const marker = /\d/.test(m[2]) ? `${Number.parseInt(m[2], 10) + 1}${m[2].slice(-1)}` : m[2];
            const insert = `\n${m[1]}${marker}${m[3]}${m[4] ? "[ ] " : ""}`;
            pending.current = [at + insert.length, at + insert.length];
            onChange(value.slice(0, at) + insert + value.slice(at));
          }
          return;
        }
      }
    }
    onKeyDown?.(e);
  }

  const showWrite = mode !== "preview";
  const showPreview = mode !== "write";

  return (
    <div className="overflow-hidden rounded-md border border-line bg-surface-2 transition-colors focus-within:border-cyan/50">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        {label && <span className="label mr-2 pl-1">{label}</span>}
        <div className={`flex items-center gap-0.5 ${showWrite ? "" : "pointer-events-none opacity-30"}`} role="toolbar" aria-label="Formatting">
          {TOOLS.map((t) => (
            <button
              key={t.kind}
              type="button"
              title={t.title}
              aria-label={t.title}
              tabIndex={showWrite ? 0 : -1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => format(t.kind)}
              className={`grid h-6 min-w-6 place-items-center rounded px-1 text-[12px] text-muted transition-colors hover:bg-surface-3 hover:text-ink ${
                t.kind === "bold" ? "font-bold" : t.kind === "italic" ? "italic" : t.kind === "code" ? "font-mono text-[10px]" : ""
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex rounded-md border border-line p-px text-[11px]" role="tablist" aria-label="Editor mode">
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`rounded px-2 py-0.5 capitalize transition-colors ${mode === m ? "bg-surface-3 text-ink" : "text-muted hover:text-ink-2"}`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className={`grid ${mode === "split" ? "grid-cols-2 divide-x divide-line" : "grid-cols-1"}`}>
        {showWrite && (
          <textarea
            ref={ta}
            autoFocus={autoFocus}
            className={`${minHeight} w-full resize-y bg-transparent px-3 py-2.5 font-mono text-[13px] leading-relaxed text-ink outline-none placeholder:text-muted`}
            value={value}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={keys}
            onBlur={onBlur}
            aria-label={label ?? "Markdown"}
            spellCheck
          />
        )}
        {showPreview && (
          <div className={`${minHeight} max-h-[70vh] overflow-y-auto px-4 py-3`} tabIndex={mode === "preview" ? 0 : -1} onKeyDown={mode === "preview" ? onKeyDown : undefined}>
            {value.trim() ? (
              <MarkdownView source={value} onToggleTask={onToggleTask ?? onChange} />
            ) : (
              <p className="text-sm text-muted">Nothing to preview.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
