"use client";

import { ChevronDown, ChevronRight, Circle, CircleCheck, Pencil, Plus, Repeat, SkipForward, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useReducer, useState } from "react";

import { api, workspaceEpoch } from "@/lib/client";
import { addDays } from "@/lib/dates";
import { isComposing } from "@/lib/keys";
import {
  activeOccurrence,
  CADENCES,
  type Cadence,
  DEFAULT_TIMEZONE,
  describeSchedule,
  type DueOccurrence,
  type DueState,
  MAX_OCCURRENCE_NOTE,
  MAX_RECURRING_NOTES,
  recordIsFinal,
  WEEKDAY_LABEL,
} from "@/lib/recurring";
import { DueList, RecurringSignal, REPLACED, WRITING } from "@/lib/recurring-due";
import { formProblem, recurringChanges, recurringForm, type RecurringFormValue } from "@/lib/recurring-form";
import type { Project, RecurringItem, RecurringOccurrence, RecurringUpdate } from "@/lib/storage/types";

import { Glyph } from "./icons";
import { Empty, useToast } from "./ui";

const STATE_STYLE: Record<DueState, { text: string; tone: string }> = {
  overdue: { text: "Overdue", tone: "border-danger/40 text-danger" },
  due: { text: "Due", tone: "border-amber/40 text-amber" },
  upcoming: { text: "Upcoming", tone: "border-line text-muted" },
  done: { text: "Done", tone: "border-ok/30 text-ok" },
  skipped: { text: "Skipped", tone: "border-line text-ink-2" },
};

/** "Today", "Yesterday", "Tomorrow", else "Mon, Jan 12", all in the item's own calendar. */
export function periodLabel(periodKey: string, today: string): string {
  if (periodKey === today) return "Today";
  if (periodKey === addDays(today, -1)) return "Yesterday";
  if (periodKey === addDays(today, 1)) return "Tomorrow";
  return new Date(`${periodKey}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

const signal = new RecurringSignal();

/**
 * What a recurring screen shows, kept current: on mount, when `rev` or `key` changes, once a minute
 * (times pass), after every action here, and after one on another recurring screen.
 */
export function useRecurring<T>(fetch: () => Promise<T>, key: string | undefined, rev?: unknown) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const list = useMemo(() => new DueList<T>({ fetch, generation: () => workspaceEpoch.generation, changed }), [key]);
  const hear = useCallback(() => void list.changed(), [list]);
  useEffect(() => {
    void list.load();
    const timer = setInterval(() => document.visibilityState === "visible" && void list.load(), 60_000);
    const unsubscribe = workspaceEpoch.subscribe(() => void list.replaced());
    const unhear = signal.subscribe(hear, changed);
    return () => {
      list.stop();
      unhear();
      clearInterval(timer);
      unsubscribe();
    };
  }, [list, hear, rev]);

  const run = useCallback(
    async (job: () => Promise<unknown>, done: string) => {
      if (signal.writing) return toast(WRITING, "error"), false;
      if (!list.ready) return toast(REPLACED, "error"), false;
      setBusy(true);
      try {
        await signal.write(hear, job);
        toast(done);
        return true;
      } catch (e) {
        toast((e as Error).message, "error");
        return false;
      } finally {
        await list.changed();
        setBusy(false);
      }
    },
    [list, hear, toast],
  );
  return { data: list.due, failed: list.failed, busy: busy || signal.writing || !list.ready, acted: list.revision, generation: list.loadedUnder, load: () => list.load(), run };
}
type Run = ReturnType<typeof useRecurring>["run"];
/** Opens an item's pane; `opener` is where focus goes back to. */
export type OpenRecurring = (id: string, opener: HTMLElement | null) => void;

/** A card opens its item wherever it is clicked, except on its own controls or while selecting text. */
function openOnClick(e: React.MouseEvent<HTMLElement>, id: string, onOpen: OpenRecurring) {
  if ((e.target as Element).closest("button, a, input, textarea, select, label") || window.getSelection()?.toString()) return;
  onOpen(id, e.currentTarget.querySelector<HTMLElement>("[data-open-recurring]"));
}
/** The same conventions as a task's card. */
const CARD = "min-w-0 space-y-1.5 overflow-hidden rounded-lg border border-line px-3 py-2 transition-colors";
const CLICKABLE = "cursor-pointer hover:border-line-strong has-[[data-open-recurring]:focus-visible]:border-cyan/60";

/** The item's title; a button, for the keyboard, where it opens the pane. */
function CardTitle({ item, onOpen, className }: { item: RecurringItem; onOpen?: OpenRecurring; className: string }) {
  const text = (
    <span title={item.title} className={`line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] ${className}`}>
      {item.title}
    </span>
  );
  if (!onOpen) return <p className="min-w-0 flex-1">{text}</p>;
  return (
    <button type="button" data-open-recurring className="min-w-0 flex-1 text-left outline-none" onClick={(e) => (e.stopPropagation(), onOpen(item.id, e.currentTarget))}>
      {text}
    </button>
  );
}

/** One click: done, or open again. Never opens the pane. */
export function OccurrenceToggle({ due, busy, run }: { due: DueOccurrence; busy: boolean; run: Run }) {
  const { item, periodKey, occurrence, today, state } = due;
  const what = `${item.title}, ${periodLabel(periodKey, today)}`;
  if (recordIsFinal(due))
    return (
      <span className="grid size-5 shrink-0 place-items-center text-muted">
        <Glyph icon={state === "skipped" ? SkipForward : CircleCheck} md />
      </span>
    );
  const label = state === "skipped" ? `Reopen ${what} (skipped)` : `Done: ${what}`;
  return (
    <button
      type="button"
      data-toggle-occurrence={periodKey}
      aria-pressed={state === "done"}
      aria-label={label}
      title={occurrence ? `${STATE_STYLE[state].text} — click to reopen` : "Mark done"}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        void (occurrence ? run(() => api.undoOccurrence(item.id, periodKey), "Open again") : run(() => api.markOccurrence(item.id, { periodKey, status: "done" }), "Done"));
      }}
      className={`grid size-5 shrink-0 place-items-center rounded-full transition-colors disabled:opacity-50 ${state === "done" ? "text-ok" : "text-muted hover:text-ok"}`}
    >
      <Glyph icon={state === "done" ? CircleCheck : state === "skipped" ? SkipForward : Circle} md />
    </button>
  );
}

/** One occurrence: its toggle (unless the card shows it beside the title), day and state, and Skip / Undo. Skip asks for an optional note first. */
export function OccurrenceRow({ due, busy, run, toggle = true }: { due: DueOccurrence; busy: boolean; run: Run; toggle?: boolean }) {
  const [note, setNote] = useState<string | null>(null);
  const { item, periodKey, state, occurrence, today } = due;
  const label = periodLabel(periodKey, today);
  const what = `${item.title}, ${label}`;
  const skip = async () => {
    if (await run(() => api.markOccurrence(item.id, { periodKey, status: "skipped", note: note?.trim() || undefined }), "Skipped")) setNote(null);
  };
  return (
    <div className="min-w-0 space-y-1.5" data-occurrence={periodKey}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 overflow-hidden">
        {toggle && <OccurrenceToggle due={due} busy={busy} run={run} />}
        <span className={`shrink-0 rounded border px-1.5 py-px text-[10px] ${STATE_STYLE[state].tone}`}>{STATE_STYLE[state].text}</span>
        <span className="min-w-0 truncate text-[11px] text-ink-2">
          {label}
          {item.timeOfDay ? ` · ${item.timeOfDay}` : ""}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {recordIsFinal(due) ? (
            <span className="text-[11px] text-muted" title="The schedule no longer includes this day, so reopening it would erase the record for good">
              Earlier schedule
            </span>
          ) : occurrence ? (
            <button className="btn-ghost px-1.5 py-0.5 text-[11px]" disabled={busy} aria-label={`Undo: ${what}`} onClick={() => run(() => api.undoOccurrence(item.id, periodKey), "Open again")}>
              <Glyph icon={Undo2} /> Undo
            </button>
          ) : (
            <button className="btn-ghost px-1.5 py-0.5 text-[11px]" disabled={busy} aria-label={`Skip: ${what}`} aria-expanded={note !== null} onClick={() => setNote((n) => (n === null ? "" : null))}>
              <Glyph icon={SkipForward} /> Skip
            </button>
          )}
        </span>
      </div>
      {occurrence?.note && <p className="min-w-0 break-words text-[11px] text-muted [overflow-wrap:anywhere]">{occurrence.note}</p>}
      {note !== null && !occurrence && (
        <div className="flex min-w-0 gap-1.5">
          <input
            autoFocus
            className="field min-w-0 flex-1 py-1 text-[12px]"
            disabled={busy}
            placeholder="Why? (optional)"
            aria-label={`Note for skipping ${what}`}
            maxLength={MAX_OCCURRENCE_NOTE}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e)) return;
              if (e.key === "Enter") (e.preventDefault(), void skip());
              if (e.key === "Escape") (e.stopPropagation(), setNote(null));
            }}
          />
          <button className="btn shrink-0 py-1 text-[11px]" disabled={busy} onClick={() => void skip()}>
            Skip
          </button>
        </div>
      )}
    </div>
  );
}

/** Every period done or skipped, newest first. */
function History({ item, rev }: { item: RecurringItem; rev: number }) {
  const [list, setList] = useState<RecurringOccurrence[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api.recurringItem(item.id).then(
      (r) => live && (setList(r.history), setFailed(false)),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [item.id, rev]);
  if (failed) return <p className="text-[11px] text-danger">Couldn’t load the history.</p>;
  if (!list) return <p className="text-[11px] text-muted">Loading…</p>;
  if (!list.length) return <p className="text-[11px] text-muted">Nothing recorded yet.</p>;
  return (
    <ul className="max-h-48 min-w-0 space-y-1 overflow-y-auto border-t border-line pt-1.5" aria-label={`History of ${item.title}`}>
      {list.map((o) => (
        <li key={o.id} className="flex min-w-0 items-baseline gap-1.5 text-[11px]">
          <span className="shrink-0 font-mono text-muted">{o.periodKey}</span>
          <span className={`shrink-0 ${o.status === "done" ? "text-ok" : "text-ink-2"}`}>{STATE_STYLE[o.status].text}</span>
          {o.note && <span className="min-w-0 break-words text-muted [overflow-wrap:anywhere]">{o.note}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Which days, when and where: shared by the form and the pane. */
export function ScheduleFields({ form, set }: { form: RecurringFormValue; set: (patch: Partial<RecurringFormValue>) => void }) {
  const { cadence, weekdays, monthDay, timeOfDay, timezone, active } = form;
  const id = useId();
  return (
    <>
      <select className="field py-1 text-[12px] capitalize" aria-label="Cadence" value={cadence} onChange={(e) => set({ cadence: e.target.value as Cadence })}>
        {CADENCES.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      {cadence === "weekly" && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Weekdays">
          {WEEKDAY_LABEL.map((d, i) => (
            <button
              key={d}
              type="button"
              aria-pressed={weekdays.includes(i)}
              onClick={() => set({ weekdays: weekdays.includes(i) ? weekdays.filter((x) => x !== i) : [...weekdays, i].sort() })}
              className={`rounded border px-1.5 py-0.5 text-[11px] transition-colors ${weekdays.includes(i) ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:text-ink-2"}`}
            >
              {d}
            </button>
          ))}
        </div>
      )}
      {cadence === "monthly" && (
        <label className="flex items-center gap-2 text-[11px] text-muted">
          <span className="shrink-0">On day</span>
          <input type="number" min={1} max={31} className="field w-16 py-1 text-[12px]" value={monthDay} onChange={(e) => set({ monthDay: e.target.value })} />
          <span className="min-w-0">or the last day of shorter months</span>
        </label>
      )}
      <div className="flex min-w-0 gap-1.5">
        <input type="time" className="field w-28 shrink-0 py-1 text-[12px]" aria-label="Time (optional)" title="Time (optional)" value={timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value })} />
        <input className="field min-w-0 flex-1 py-1 text-[12px]" list={`${id}-zones`} aria-label="Timezone" value={timezone} onChange={(e) => set({ timezone: e.target.value })} />
        <datalist id={`${id}-zones`}>
          {[...new Set([DEFAULT_TIMEZONE, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"])].map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      </div>
      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-2">
        <input type="checkbox" className="accent-cyan-400" checked={active} onChange={(e) => set({ active: e.target.checked })} /> Active
      </label>
    </>
  );
}

/** Add or edit an item. An edit sends only what the user changed (lib/recurring-form.ts). */
export function RecurringForm({ item, onSave, onCancel }: { item: RecurringItem | null; onSave: (input: RecurringUpdate) => Promise<boolean>; onCancel: () => void }) {
  // What the form opened with: a change made elsewhere meanwhile is not the user's to send back.
  const [opened] = useState(() => recurringForm(item));
  const [form, setForm] = useState(opened);
  const { title, notes } = form;
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    const problem = title.trim() ? formProblem(form) : "Give it a title";
    setError(problem);
    if (problem || saving) return;
    setSaving(true);
    const ok = await onSave(recurringChanges(item ? opened : null, form));
    if (!ok) setSaving(false); // saved: the caller closes this form
  }

  return (
    <form
      className="min-w-0 space-y-2 rounded-lg border border-cyan/30 bg-surface-2/80 p-2.5"
      aria-label={item ? `Edit ${item.title}` : "New recurring item"}
      onSubmit={(e) => (e.preventDefault(), void submit())}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || isComposing(e)) return;
        e.stopPropagation();
        if (!saving) onCancel();
      }}
    >
      {/* Closed to typing while a save is on its way: the form goes once it lands. */}
      <fieldset disabled={saving} className="min-w-0 space-y-2">
      <input autoFocus className="field py-1 text-[13px]" placeholder="What repeats?" aria-label="Title" maxLength={300} value={title} onChange={(e) => set({ title: e.target.value })} />
      <ScheduleFields form={form} set={set} />
      <textarea className="field min-h-14 resize-y py-1 text-[12px]" placeholder="Notes (optional)" aria-label="Notes" maxLength={MAX_RECURRING_NOTES} value={notes} onChange={(e) => set({ notes: e.target.value })} />
      {error && (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-1.5">
        <button type="submit" className="btn-accent py-1 text-[12px]" disabled={saving}>
          {saving ? "Saving…" : item ? "Save" : "Add"}
        </button>
        <button type="button" className="btn-ghost text-[12px]" onClick={onCancel}>
          Cancel
        </button>
      </div>
      </fieldset>
    </form>
  );
}

function ItemCard({ item, due, busy, acted, run, onChanged, onOpen }: { item: RecurringItem; due: DueOccurrence[]; busy: boolean; acted: number; run: Run; onChanged: () => void; onOpen?: OpenRecurring }) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const now = due.filter((d) => d.state !== "upcoming");
  const next = due.find((d) => d.state === "upcoming");
  const active = activeOccurrence(due);

  if (editing) {
    return (
      <RecurringForm
        item={item}
        onCancel={() => setEditing(false)}
        onSave={async (input) => {
          const ok = !Object.keys(input).length || (await run(() => api.updateRecurring(item.id, input), "Recurring item saved"));
          if (ok) (setEditing(false), onChanged());
          return ok;
        }}
      />
    );
  }
  async function remove() {
    if (!window.confirm(`Delete “${item.title}” and its history?`)) return;
    if (await run(() => api.deleteRecurring(item.id), "Recurring item deleted")) onChanged();
  }
  return (
    <div className={`${CARD} bg-surface-2/80 ${onOpen ? CLICKABLE : ""}`} data-recurring-id={item.id} onClick={(e) => onOpen && openOnClick(e, item.id, onOpen)}>
      <div className="flex min-w-0 items-start gap-1.5">
        {active && <OccurrenceToggle due={active} busy={busy} run={run} />}
        <CardTitle item={item} onOpen={onOpen} className={`text-[13px] leading-snug ${active?.state === "done" ? "text-muted line-through" : item.active ? "text-ink" : "text-muted"}`} />
      </div>
      <p className="min-w-0 truncate text-[11px] text-muted" title={`${describeSchedule(item)} (${item.timezone})`}>
        {describeSchedule(item)}
        {!item.active && " · paused"}
      </p>
      {item.notes.trim() && <p className="line-clamp-3 min-w-0 whitespace-pre-line break-words text-[11px] text-ink-2 [overflow-wrap:anywhere]">{item.notes}</p>}
      {now.map((d) => (
        <OccurrenceRow key={d.periodKey} due={d} busy={busy} run={run} toggle={d !== active} />
      ))}
      {!active && next && <p className="truncate text-[11px] text-muted">Next: {periodLabel(next.periodKey, next.today)}</p>}
      <div className="flex min-w-0 items-center gap-0.5">
        <button className="btn-ghost -ml-1.5 px-1.5 py-0.5 text-[11px]" aria-expanded={history} onClick={() => setHistory((h) => !h)}>
          <Glyph icon={history ? ChevronDown : ChevronRight} /> History
        </button>
        <button className="btn-ghost ml-auto px-1.5 py-0.5" aria-label={`Edit ${item.title}`} title="Edit" disabled={busy} onClick={() => setEditing(true)}>
          <Glyph icon={Pencil} />
        </button>
        <button className="btn-ghost px-1.5 py-0.5 hover:text-danger" aria-label={`Delete ${item.title}`} title="Delete" disabled={busy} onClick={() => void remove()}>
          <Glyph icon={Trash2} />
        </button>
      </div>
      {history && <History item={item} rev={acted} />}
    </div>
  );
}

export function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex min-w-0 items-center gap-2 text-[11px] text-danger">
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <button className="btn shrink-0 py-0.5 text-[11px]" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** The project board's lane beside the status columns: recurring items are never tasks. */
export function RecurringLane({ projectId, items: loaded, onChanged, onOpen }: { projectId: string; items: RecurringItem[]; onChanged: () => void; onOpen?: OpenRecurring }) {
  const [adding, setAdding] = useState(false);
  // The items come along with what is due, so a card never pairs a new occurrence with old details.
  const fetch = async () => {
    const [due, items] = await Promise.all([api.recurringDue("week", projectId), api.recurringItems(projectId)]);
    return { due, items };
  };
  const { data, failed, busy, acted, generation, load, run } = useRecurring(fetch, projectId, loaded);
  const due = data?.due;
  const items = data?.items ?? loaded;
  const overdue = due?.filter((d) => d.state === "overdue").length ?? 0;
  return (
    <section aria-label="Recurring" data-recurring-lane className="flex w-full min-w-0 shrink-0 flex-col self-start rounded-xl border border-line bg-surface/40 p-2 xl:w-72">
      <header className="flex min-w-0 items-center gap-2 overflow-hidden px-1.5 pb-2 pt-1">
        <Glyph icon={Repeat} className="text-iris" />
        <h3 className="min-w-0 truncate text-[12px] font-medium text-ink-2">Recurring</h3>
        <span className="font-mono text-[10px] text-muted">{items.length || ""}</span>
        {overdue > 0 && <span className="shrink-0 rounded border border-danger/40 px-1.5 py-px text-[10px] text-danger">{overdue} overdue</span>}
        <button className="btn-ghost ml-auto shrink-0 px-1.5 py-0.5" aria-label={adding ? "Cancel new recurring item" : "New recurring item"} title="New recurring item" disabled={busy} onClick={() => setAdding((a) => !a)}>
          <Glyph icon={adding ? X : Plus} />
        </button>
      </header>
      <div className="min-w-0 space-y-1.5">
        {adding && (
          <RecurringForm
            key={generation}
            item={null}
            onCancel={() => setAdding(false)}
            onSave={async (input) => {
              const ok = await run(() => api.createRecurring(projectId, input), "Recurring item added");
              if (ok) (setAdding(false), onChanged());
              return ok;
            }}
          />
        )}
        {failed !== null && <Failed message={`Couldn’t load what’s due: ${failed}`} onRetry={() => void load()} />}
        {items.map((i) => (
          <ItemCard key={`${generation}|${i.id}`} item={i} due={due?.filter((d) => d.item.id === i.id) ?? []} busy={busy} acted={acted} run={run} onChanged={onChanged} onOpen={onOpen} />
        ))}
        {!items.length && !adding && <p className="rounded-lg border border-dashed border-line/70 px-2 py-6 text-center text-[11px] text-muted">Nothing repeats here yet</p>}
      </div>
    </section>
  );
}

const GROUPS: { title: string; states: DueState[] }[] = [
  { title: "Overdue", states: ["overdue"] },
  { title: "Due today", states: ["due"] },
  { title: "Upcoming this week", states: ["upcoming"] },
  { title: "Done and skipped", states: ["done", "skipped"] },
];

/** The list itself, by state: what the cross-project view shows once loaded. */
export function DueGroups({
  due,
  projects,
  busy,
  run,
  onOpenProject,
  onOpen,
}: {
  due: DueOccurrence[];
  projects: Project[];
  busy: boolean;
  run: Run;
  onOpenProject: (id: string) => void;
  onOpen?: OpenRecurring;
}) {
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  if (!due.length) return <Empty icon={Repeat}>Nothing due. Add recurring items from a project’s board.</Empty>;
  return (
    <div className="space-y-6">
      {GROUPS.map(({ title, states }) => {
        const rows = due.filter((d) => states.includes(d.state));
        if (!rows.length) return null;
        return (
          <section key={title} aria-label={title} className="space-y-1.5">
            <h2 className="label">
              {title} <span className="font-mono text-muted">{rows.length}</span>
            </h2>
            <ul className="space-y-1.5">
              {rows.map((d) => (
                <li key={`${d.item.id}|${d.periodKey}`} className={`${CARD} bg-surface-2/60 ${onOpen ? CLICKABLE : ""}`} onClick={(e) => onOpen && openOnClick(e, d.item.id, onOpen)}>
                  <div className="flex min-w-0 items-start gap-2">
                    <OccurrenceToggle due={d} busy={busy} run={run} />
                    <CardTitle item={d.item} onOpen={onOpen} className={`text-sm ${d.state === "done" ? "text-muted line-through" : ""}`} />
                    <button className="min-w-0 max-w-[40%] truncate text-[11px] text-muted hover:text-cyan" onClick={() => onOpenProject(d.item.projectId)}>
                      {nameOf.get(d.item.projectId) ?? d.item.projectId}
                    </button>
                  </div>
                  <OccurrenceRow due={d} busy={busy} run={run} toggle={false} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Every project's recurring items: today, or the coming week. */
export function RecurringDueView({ projects, rev, onOpenProject, onOpen }: { projects: Project[]; rev: unknown; onOpenProject: (id: string) => void; onOpen?: OpenRecurring }) {
  const [week, setWeek] = useState(false);
  const { data: due, failed, busy, load, run } = useRecurring(() => api.recurringDue("week"), undefined, rev);
  const shown = due?.filter((d) => week || d.periodKey <= d.today);
  return (
    <div className="space-y-5">
      <div className="inline-flex rounded-md border border-line p-0.5 text-[12px]" role="group" aria-label="Period">
        {[false, true].map((w) => (
          <button key={String(w)} aria-pressed={week === w} onClick={() => setWeek(w)} className={`rounded px-2.5 py-0.5 transition-colors ${week === w ? "bg-surface-3 text-ink" : "text-muted hover:text-ink-2"}`}>
            {w ? "This Week" : "Today"}
          </button>
        ))}
      </div>
      {failed !== null && <Failed message={`Couldn’t load what’s due: ${failed}`} onRetry={() => void load()} />}
      {shown ? <DueGroups due={shown} projects={projects} busy={busy} run={run} onOpenProject={onOpenProject} onOpen={onOpen} /> : failed === null && <Empty icon={Repeat}>Loading…</Empty>}
    </div>
  );
}
