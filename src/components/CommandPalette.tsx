"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { indexHint, type IndexSummary } from "@/lib/client-store";
import { FocusReturn } from "@/lib/focus-return";
import { useFocusTrap } from "@/lib/focus-trap";
import { isComposing, paletteTabTarget } from "@/lib/keys";
import { fold, highlightRuns, matchToken, type SearchDoc, searchDocs, type SearchHit, tokenize } from "@/lib/search";

export interface PaletteAction {
  id: string;
  label: string;
  /** Extra words that should find this action ("create", "add"…). */
  keywords?: string;
  hint?: string;
  run: () => void;
}

type Item = { kind: "action"; action: PaletteAction; indices: number[] } | { kind: "hit"; hit: SearchHit } | { kind: "all"; q: string };

const TYPE_BADGE: Record<SearchDoc["type"], { label: string; tone: string }> = {
  project: { label: "project", tone: "text-cyan border-cyan/30" },
  task: { label: "task", tone: "text-ink-2 border-line-strong" },
  note: { label: "note", tone: "text-amber/90 border-amber/30" },
  decision: { label: "decision", tone: "text-ok/90 border-ok/30" },
  link: { label: "link", tone: "text-muted border-line" },
};

export function Highlight({ text, indices }: { text: string; indices: number[] }) {
  return (
    <>
      {highlightRuns(text, indices).map((r, i) =>
        r.hit ? (
          <mark key={i} className="rounded-[2px] bg-cyan/15 text-cyan">
            {r.text}
          </mark>
        ) : (
          <span key={i}>{r.text}</span>
        ),
      )}
    </>
  );
}

function rankActions(actions: PaletteAction[], q: string) {
  const tokens = tokenize(q);
  if (!tokens.length) return actions.map((action) => ({ action, score: 0, indices: [] as number[] }));
  const out: { action: PaletteAction; score: number; indices: number[] }[] = [];
  for (const action of actions) {
    const label = action.label;
    const fl = fold(label);
    const fk = fold(action.keywords ?? "");
    let score = 0;
    const idx: number[] = [];
    let ok = true;
    for (const t of tokens) {
      const m = matchToken(t, label, fl);
      if (m) {
        score += m.score;
        idx.push(...m.indices);
      } else if (fk.includes(t)) score += 400;
      else {
        ok = false;
        break;
      }
    }
    if (ok) out.push({ action, score, indices: idx });
  }
  return out.sort((a, b) => b.score - a.score);
}

interface Props {
  onClose: () => void;
  docs: SearchDoc[];
  /** The cross-project index: still loading, all loaded, or finished with some parts failed. */
  index: IndexSummary;
  /** Reload the parts that failed (shown with a "partial" index). */
  onRetry: () => void;
  actions: PaletteAction[];
  onPick: (doc: SearchDoc) => void;
  onSeeAll: (q: string) => void;
}

/** ⌘K: jump to anything, or run an action. Arrows/Enter/Esc; mouse works too. */
export function CommandPalette({ onClose, docs, index, onRetry, actions, onPick, onSeeAll }: Props) {
  const hint = indexHint(index);
  const dialog = useRef<HTMLDivElement>(null);
  // Containment only: the palette cycles Tab itself (paletteTabTarget).
  const releaseTrap = useFocusTrap(dialog, onClose, { tab: false });
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  // Captured during the first render, before the input takes focus (FocusReturn).
  const [ret] = useState(() => new FocusReturn<HTMLElement>(typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));

  useEffect(() => {
    input.current?.focus();
    return () => ret.restore();
  }, [ret]);

  const items = useMemo<Item[]>(() => {
    const acts = rankActions(actions, q);
    if (!q.trim()) {
      const projects = docs.filter((d) => d.type === "project").slice(0, 8);
      return [
        ...acts.map((a) => ({ kind: "action" as const, action: a.action, indices: a.indices })),
        ...projects.map((doc) => ({ kind: "hit" as const, hit: { doc, score: 0, titleIndices: [], snippet: "", snippetIndices: [] } })),
      ];
    }
    const hits = searchDocs(docs, q, { limit: 40 });
    const out: Item[] = [];
    // Strong action matches first; weaker ones after the best results.
    const strong = acts.filter((a) => a.score >= 1000).slice(0, 4);
    const weak = acts.filter((a) => a.score < 1000).slice(0, 3);
    out.push(...strong.map((a) => ({ kind: "action" as const, action: a.action, indices: a.indices })));
    out.push(...hits.slice(0, 30).map((hit) => ({ kind: "hit" as const, hit })));
    out.push(...weak.map((a) => ({ kind: "action" as const, action: a.action, indices: a.indices })));
    out.push({ kind: "all", q: q.trim() });
    return out;
  }, [q, docs, actions]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function run(item: Item | undefined) {
    if (!item) return;
    // Close first: an action may move focus (e.g. into the new-task field). The palette is still
    // mounted until React commits the close, so its trap lets go NOW, or it would pull that
    // focus straight back into the closing palette.
    ret.cancel();
    releaseTrap();
    onClose();
    if (item.kind === "action") item.action.run();
    else if (item.kind === "hit") onPick(item.hit.doc);
    else onSeeAll(item.q);
  }

  function onKey(e: React.KeyboardEvent) {
    if (isComposing(e)) return; // the IME's own Enter and arrows
    if (e.key === "Tab") {
      // Focus stays in the dialog: Tab / Shift+Tab move between the input and Retry (if shown).
      e.preventDefault();
      const next = paletteTabTarget(document.activeElement === retryRef.current ? "retry" : "input", !!retryRef.current);
      (next === "retry" ? retryRef.current : input.current)?.focus();
      return;
    }
    // A focused Retry button activates itself (Enter / Space); the list keys stay the input's.
    if (e.target === retryRef.current && (e.key === "Enter" || e.key === " ")) return;
    const n = items.length;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setActive((a) => (n ? (a + 1) % n : 0));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setActive((a) => (n ? (a - 1 + n) % n : 0));
    } else if (e.key === "PageDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 8, n - 1));
    } else if (e.key === "PageUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 8, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(items[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  const activeId = items.length ? `pal-${active}` : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-obsidian/70 px-4 pt-[12vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        ref={dialog}
        tabIndex={-1}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-line-strong bg-surface shadow-[0_24px_80px_rgb(0_0_0/0.6),0_0_0_1px_rgb(34_211_238/0.06)]"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <span aria-hidden className="text-cyan/80">
            ⌘
          </span>
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            className="h-12 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted"
            placeholder="Jump to a project, task, note, decision… or run a command"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={200}
            spellCheck={false}
          />
          {hint && (
            <span role="status" className={`flex items-center gap-2 text-[11px] ${hint.retry ? "text-amber" : "text-muted"}`}>
              {hint.text}
              {hint.retry && (
                <button ref={retryRef} className="btn-ghost py-0 text-[11px] underline" onMouseDown={(e) => e.preventDefault()} onClick={() => (onRetry(), input.current?.focus())}>
                  Retry
                </button>
              )}
            </span>
          )}
        </div>
        <ul ref={list} id="palette-list" role="listbox" className="max-h-[min(60vh,440px)] overflow-y-auto p-1.5">
          {items.map((it, i) => {
            const on = i === active;
            const base = `flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-[13px] ${on ? "bg-surface-3 text-ink" : "text-ink-2"}`;
            const props = { id: `pal-${i}`, "data-idx": i, role: "option", "aria-selected": on, onMouseMove: () => !on && setActive(i), onClick: () => run(it) };
            if (it.kind === "action") {
              return (
                <li key={`a:${it.action.id}`} {...props} className={base}>
                  <span className="grid size-5 place-items-center rounded border border-line text-[10px] text-muted">›</span>
                  <span className="flex-1 truncate">
                    <Highlight text={it.action.label} indices={it.indices} />
                  </span>
                  {it.action.hint && <span className="kbd">{it.action.hint}</span>}
                </li>
              );
            }
            if (it.kind === "all") {
              return (
                <li key="all" {...props} className={`${base} text-muted`}>
                  <span className="grid size-5 place-items-center rounded border border-line text-[10px]">⌕</span>
                  <span className="flex-1 truncate">
                    See all results for “<span className="text-ink">{it.q}</span>”
                  </span>
                </li>
              );
            }
            const { doc } = it.hit;
            const badge = TYPE_BADGE[doc.type];
            return (
              <li key={`${doc.type}:${doc.id}`} {...props} className={base}>
                <span className={`w-16 shrink-0 rounded border px-1 py-px text-center font-mono text-[9.5px] uppercase tracking-wider ${badge.tone}`}>{badge.label}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    <Highlight text={doc.title} indices={it.hit.titleIndices} />
                  </span>
                  {it.hit.snippet && (
                    <span className="block truncate text-[11px] text-muted">
                      <Highlight text={it.hit.snippet} indices={it.hit.snippetIndices} />
                    </span>
                  )}
                </span>
                {doc.meta && <span className="max-w-40 shrink-0 truncate text-[11px] text-muted">{doc.meta}</span>}
              </li>
            );
          })}
          {!items.length && <li className="px-3 py-6 text-center text-sm text-muted">No matches.</li>}
        </ul>
        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-muted">
          <span>
            <span className="kbd">↑</span> <span className="kbd">↓</span> move
          </span>
          <span>
            <span className="kbd">↵</span> open
          </span>
          <span>
            <span className="kbd">esc</span> close
          </span>
          <span className="ml-auto">
            <span className="kbd">⌘K</span> anywhere
          </span>
        </div>
      </div>
    </div>
  );
}
