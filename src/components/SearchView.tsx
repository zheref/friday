"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { type SearchDoc, searchDocs, SEARCH_TYPES, type SearchType } from "@/lib/search";

import { Highlight } from "./CommandPalette";
import { Empty } from "./ui";

const TYPE_LABEL: Record<SearchType, string> = { project: "Projects", task: "Tasks", note: "Notes", decision: "Decisions", link: "Links" };

interface Props {
  docs: SearchDoc[] | null;
  q: string;
  types: SearchType[];
  onChange: (q: string, types: SearchType[]) => void;
  onPick: (doc: SearchDoc) => void;
}

/** Workspace-wide search: tasks, notes, decisions, links and projects, ranked together. */
export function SearchView({ docs, q, types, onChange, onPick }: Props) {
  const [text, setText] = useState(q);
  const sent = useRef(q);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (q !== sent.current) {
      sent.current = q;
      setText(q);
    }
  }, [q]);
  useEffect(() => {
    if (text === sent.current) return;
    const t = setTimeout(() => {
      sent.current = text;
      onChange(text, types);
    }, 150);
    return () => clearTimeout(t);
  }, [text, types, onChange]);
  useEffect(() => input.current?.focus(), []);

  // Rank on the live text (instant), not the debounced URL value.
  const hits = useMemo(() => (docs && text.trim() ? searchDocs(docs, text, { types: types.length ? types : undefined, limit: 200 }) : []), [docs, text, types]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    if (docs && text.trim()) for (const h of searchDocs(docs, text, { limit: 500 })) c[h.doc.type] = (c[h.doc.type] ?? 0) + 1;
    return c;
  }, [docs, text]);

  return (
    <div className="space-y-4">
      <input
        ref={input}
        type="search"
        className="field py-2.5 text-[15px]"
        placeholder="Search tasks, notes, decisions, links…"
        aria-label="Search the workspace"
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && hits[0]) onPick(hits[0].doc);
        }}
      />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Result types">
        {SEARCH_TYPES.map((t) => {
          const on = types.includes(t);
          return (
            <button
              key={t}
              aria-pressed={on}
              onClick={() => onChange(text, on ? types.filter((x) => x !== t) : [...types, t])}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${on ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:text-ink-2"}`}
            >
              {TYPE_LABEL[t]} <span className="font-mono text-[10px] opacity-70">{counts[t] ?? ""}</span>
            </button>
          );
        })}
      </div>
      {!docs ? (
        <Empty>Indexing…</Empty>
      ) : !text.trim() ? (
        <Empty>Type to search everything. Tip: ⌘K jumps from anywhere.</Empty>
      ) : !hits.length ? (
        <Empty>No matches for “{text}”.</Empty>
      ) : (
        <ul className="space-y-1.5">
          {hits.map((h) => (
            <li key={`${h.doc.type}:${h.doc.id}`}>
              <button
                onClick={() => onPick(h.doc)}
                className="block w-full rounded-lg border border-line bg-surface/60 px-4 py-2.5 text-left transition-colors hover:border-line-strong focus-visible:border-cyan/50"
              >
                <div className="flex items-baseline gap-3">
                  <span className="w-16 shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted">{h.doc.type}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">
                    <Highlight text={h.doc.title} indices={h.titleIndices} />
                  </span>
                  <span className="shrink-0 truncate text-[11px] text-muted">{h.doc.meta}</span>
                </div>
                {h.snippet && (
                  <p className="mt-0.5 truncate pl-[76px] text-[12px] text-muted">
                    <Highlight text={h.snippet} indices={h.snippetIndices} />
                  </p>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
