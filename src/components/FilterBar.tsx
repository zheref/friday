"use client";

import { useEffect, useRef, useState } from "react";

import { DUE_FILTER_LABEL, DUE_FILTERS } from "@/lib/dates";
import { activeFilterCount, DEFAULT_FILTERS, type TaskFilters, toggleIn, WHO_FILTER_LABEL, WHO_FILTERS } from "@/lib/filters";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/lib/storage/types";
import { distinctValues, EFFORTS } from "@/lib/task-fields";

import { TASK_STATUS_LABEL } from "./ui";

interface Props {
  filters: TaskFilters;
  onChange: (f: TaskFilters) => void;
  owner: string;
  /** Show the status chips (the Board has columns instead). */
  statuses?: boolean;
  /** Show the deadline chips (the Deadlines view groups by deadline instead). */
  deadlines?: boolean;
  /** Show the assignee chips (the Assignments view groups by assignee instead). */
  assignees?: boolean;
  /** The categories and agents in use, to pick from. */
  categories?: string[];
  agents?: string[];
  /** Filter count summary, e.g. "12 of 40". */
  summary?: string;
  searchRef?: React.RefObject<HTMLInputElement | null>;
  /** Whether the chip panel is expanded (owned by the caller so ⌘K / "f" can toggle it). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function Chip({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
        on ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:border-line-strong hover:text-ink-2"
      }`}
    >
      {children}
    </button>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={label}>
      <span className="mr-1 w-14 shrink-0 text-[10px] uppercase tracking-[0.12em] text-muted">{label}</span>
      {children}
    </div>
  );
}

/** One value out of those in use; the current one stays listed even when nothing has it any more. */
function Pick({ label, any, value, options, onChange }: { label: string; any: string; value: string; options: string[]; onChange: (v: string) => void }) {
  const shown = distinctValues([...options, value]);
  if (!shown.length) return null;
  const current = shown.find((o) => o.toLowerCase() === value.toLowerCase()) ?? "";
  return (
    <Group label={label}>
      <select className="field w-auto min-w-0 max-w-64 truncate py-0.5 text-[11px]" aria-label={`Filter by ${label.toLowerCase()}`} value={current} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any}</option>
        {shown.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </Group>
  );
}

/**
 * Search box + collapsible filter chips. Typing is local and debounced (instant feel, no URL
 * churn on every keystroke); chip clicks apply at once. The caller keeps the URL in sync.
 */
export function FilterBar({ filters, onChange, owner, statuses = true, deadlines = true, assignees = true, categories = [], agents = [], summary, searchRef, open, onOpenChange }: Props) {
  const [q, setQ] = useState(filters.q);
  const latest = useRef(filters);
  latest.current = filters;

  // The last text WE sent up. An echo of it (the URL catching up) must not overwrite newer
  // keystrokes; any other change to filters.q (Clear, back button, palette) replaces the box.
  const sent = useRef(filters.q);
  useEffect(() => {
    if (filters.q !== sent.current) {
      sent.current = filters.q;
      setQ(filters.q);
    }
  }, [filters.q]);
  useEffect(() => {
    if (q === sent.current) return;
    const t = setTimeout(() => {
      sent.current = q;
      onChange({ ...latest.current, q });
    }, 120);
    return () => clearTimeout(t);
  }, [q, onChange]);

  const n = activeFilterCount({ ...filters, q: "" });
  const whoLabel = WHO_FILTER_LABEL(owner);
  const set = (patch: Partial<TaskFilters>) => onChange({ ...filters, ...patch });

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-muted">
            ⌕
          </span>
          <input
            ref={searchRef}
            type="search"
            className="field py-1.5 pl-8 text-[13px]"
            placeholder="Filter tasks…  (/)"
            aria-label="Filter tasks by text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && q) (e.stopPropagation(), setQ(""), (sent.current = ""), onChange({ ...filters, q: "" }));
              if (e.key === "Enter") ((sent.current = q), onChange({ ...filters, q }));
            }}
          />
        </div>
        <button
          type="button"
          className={`btn py-1 text-[12px] ${n ? "border-cyan/40 text-cyan" : ""}`}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          title="Show filters (f)"
          data-filter-toggle
        >
          Filters{n ? ` · ${n}` : ""}
        </button>
        {(n > 0 || filters.q) && (
          <button type="button" className="btn-ghost text-[12px]" onClick={() => (setQ(""), (sent.current = ""), onChange({ ...DEFAULT_FILTERS }))}>
            Clear
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-1.5 rounded-lg border border-line bg-surface/60 px-3 py-2.5">
          {statuses && (
            <Group label="Status">
              {TASK_STATUSES.map((s) => (
                <Chip key={s} on={filters.status.includes(s)} onClick={() => set({ status: toggleIn(filters.status, s) })}>
                  {TASK_STATUS_LABEL[s]}
                </Chip>
              ))}
              {!filters.status.length && (
                <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
                  <input type="checkbox" className="accent-cyan-400" checked={filters.done} onChange={(e) => set({ done: e.target.checked })} />
                  include completed
                </label>
              )}
            </Group>
          )}
          <Group label="Priority">
            {TASK_PRIORITIES.map((p) => (
              <Chip key={p} on={filters.priority.includes(p)} onClick={() => set({ priority: toggleIn(filters.priority, p) })}>
                {p}
              </Chip>
            ))}
          </Group>
          <Group label="Effort">
            {EFFORTS.map((e) => (
              <Chip key={e} on={filters.effort.includes(e)} onClick={() => set({ effort: toggleIn(filters.effort, e) })}>
                {e}
              </Chip>
            ))}
          </Group>
          <Pick label="Category" any="Any category" value={filters.category} options={categories} onChange={(category) => set({ category })} />
          <Pick label="Agent" any="Any agent" value={filters.agent} options={agents} onChange={(agent) => set({ agent })} />
          {assignees && (
            <Group label="Who">
              {WHO_FILTERS.map((w) => (
                <Chip key={w} on={filters.who === w} onClick={() => set({ who: filters.who === w ? "all" : w })}>
                  {whoLabel[w]}
                </Chip>
              ))}
            </Group>
          )}
          {deadlines && (
            <Group label="Due">
              {DUE_FILTERS.map((d) => (
                <Chip key={d} on={filters.due === d} onClick={() => set({ due: filters.due === d ? "all" : d })}>
                  {DUE_FILTER_LABEL[d]}
                </Chip>
              ))}
            </Group>
          )}
        </div>
      )}
      {summary && <p className="text-[11px] text-muted">{summary}</p>}
    </div>
  );
}
