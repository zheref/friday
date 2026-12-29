"use client";

import { Check, ChevronDown, ChevronRight, Pencil, Plus, Repeat, SkipForward, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { api, workspaceEpoch } from "@/lib/client";
import { addDays } from "@/lib/dates";
import { isComposing } from "@/lib/keys";
import {
  CADENCES,
  type Cadence,
  DEFAULT_TIMEZONE,
  describeSchedule,
  type DueOccurrence,
  type DueState,
  isTimeZone,
  MAX_OCCURRENCE_NOTE,
  MAX_RECURRING_NOTES,
  scheduleProblem,
  wallClock,
  WEEKDAY_LABEL,
} from "@/lib/recurring";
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

/** What is due, kept current: on mount, when `rev` changes, once a minute (times pass), and after every action. */
function useDue(projectId: string | undefined, rev: unknown) {
  const toast = useToast();
  const [due, setDue] = useState<DueOccurrence[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acted, setActed] = useState(0);
  const round = useRef(0);

  const load = useCallback(async () => {
    const mine = ++round.current;
    try {
      const list = await api.recurringDue("week", projectId);
      if (mine === round.current) (setDue(list), setFailed(null));
    } catch (e) {
      if (mine === round.current) setFailed((e as Error).message);
    }
  }, [projectId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), 60_000);
    const stop = workspaceEpoch.subscribe(() => void load());
    return () => {
      round.current++; // an answer still on its way belongs to the previous project
      clearInterval(timer);
      stop();
    };
  }, [load, rev]);

  const run = useCallback(
    async (job: () => Promise<unknown>, done: string) => {
      setBusy(true);
      try {
        await job();
        toast(done);
        return true;
      } catch (e) {
        toast((e as Error).message, "error");
        return false;
      } finally {
        await load();
        setActed((n) => n + 1);
        setBusy(false);
      }
    },
    [load, toast],
  );
  return { due, failed, busy, acted, load, run };
}
type Run = ReturnType<typeof useDue>["run"];

/** One occurrence: its day, its state, and Done / Skip / Undo. Skip asks for an optional note first. */
export function OccurrenceRow({ due, busy, run }: { due: DueOccurrence; busy: boolean; run: Run }) {
  const [note, setNote] = useState<string | null>(null);
  const { item, periodKey, state, occurrence } = due;
  const label = periodLabel(periodKey, wallClock(new Date(), item.timezone).day);
  const what = `${item.title}, ${label}`;
  const skip = async () => {
    if (await run(() => api.markOccurrence(item.id, { periodKey, status: "skipped", note: note?.trim() || undefined }), "Skipped")) setNote(null);
  };
  return (
    <div className="min-w-0 space-y-1.5" data-occurrence={periodKey}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 overflow-hidden">
        <span className={`shrink-0 rounded border px-1.5 py-px text-[10px] ${STATE_STYLE[state].tone}`}>{STATE_STYLE[state].text}</span>
        <span className="min-w-0 truncate text-[11px] text-ink-2">
          {label}
          {item.timeOfDay ? ` · ${item.timeOfDay}` : ""}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {occurrence ? (
            <button className="btn-ghost px-1.5 py-0.5 text-[11px]" disabled={busy} aria-label={`Undo ${what}`} onClick={() => run(() => api.undoOccurrence(item.id, periodKey), "Open again")}>
              <Glyph icon={Undo2} /> Undo
            </button>
          ) : (
            <>
              <button className="btn px-1.5 py-0.5 text-[11px]" disabled={busy} aria-label={`Done: ${what}`} onClick={() => run(() => api.markOccurrence(item.id, { periodKey, status: "done" }), "Done")}>
                <Glyph icon={Check} /> Done
              </button>
              <button className="btn-ghost px-1.5 py-0.5 text-[11px]" disabled={busy} aria-label={`Skip: ${what}`} aria-expanded={note !== null} onClick={() => setNote((n) => (n === null ? "" : null))}>
                <Glyph icon={SkipForward} /> Skip
              </button>
            </>
          )}
        </span>
      </div>
      {occurrence?.note && <p className="min-w-0 break-words text-[11px] text-muted [overflow-wrap:anywhere]">{occurrence.note}</p>}
      {note !== null && !occurrence && (
        <div className="flex min-w-0 gap-1.5">
          <input
            autoFocus
            className="field min-w-0 flex-1 py-1 text-[12px]"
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

/** Add or edit an item. Fields the chosen cadence doesn't use aren't shown or sent. */
export function RecurringForm({ item, onSave, onCancel }: { item: RecurringItem | null; onSave: (input: RecurringUpdate) => Promise<boolean>; onCancel: () => void }) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [cadence, setCadence] = useState<Cadence>(item?.cadence ?? "weekly");
  const [weekdays, setWeekdays] = useState<number[]>(item?.weekdays.length ? item.weekdays : [1]);
  const [monthDay, setMonthDay] = useState(String(item?.monthDay ?? 1));
  const [timeOfDay, setTimeOfDay] = useState(item?.timeOfDay ?? "");
  const [timezone, setTimezone] = useState(item?.timezone ?? DEFAULT_TIMEZONE);
  const [active, setActive] = useState(item?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function submit() {
    const day = Number(monthDay);
    const schedule = { cadence, weekdays: cadence === "weekly" ? weekdays : [], monthDay: cadence === "monthly" ? day : null };
    const problem = !title.trim()
      ? "Give it a title"
      : cadence === "monthly" && !(Number.isInteger(day) && day >= 1 && day <= 31)
        ? "The day of the month is 1 to 31"
        : cadence === "weekly" && scheduleProblem(schedule)
          ? "Pick at least one weekday"
          : !isTimeZone(timezone.trim())
            ? "The timezone is a name like America/Bogota"
            : null;
    setError(problem);
    if (problem || saving) return;
    setSaving(true);
    const ok = await onSave({ title: title.trim(), notes, ...schedule, timeOfDay: timeOfDay || null, timezone: timezone.trim(), active });
    if (!ok) setSaving(false); // saved: the caller closes this form
  }

  return (
    <form
      className="min-w-0 space-y-2 rounded-lg border border-cyan/30 bg-surface-2/80 p-2.5"
      aria-label={item ? `Edit ${item.title}` : "New recurring item"}
      onSubmit={(e) => (e.preventDefault(), void submit())}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !isComposing(e)) (e.stopPropagation(), onCancel());
      }}
    >
      <input autoFocus className="field py-1 text-[13px]" placeholder="What repeats?" aria-label="Title" maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />
      <select className="field py-1 text-[12px] capitalize" aria-label="Cadence" value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)}>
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
              onClick={() => setWeekdays((w) => (w.includes(i) ? w.filter((x) => x !== i) : [...w, i].sort()))}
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
          <input type="number" min={1} max={31} className="field w-16 py-1 text-[12px]" value={monthDay} onChange={(e) => setMonthDay(e.target.value)} />
          <span className="min-w-0">or the last day of shorter months</span>
        </label>
      )}
      <div className="flex min-w-0 gap-1.5">
        <input type="time" className="field w-28 shrink-0 py-1 text-[12px]" aria-label="Time (optional)" title="Time (optional)" value={timeOfDay} onChange={(e) => setTimeOfDay(e.target.value)} />
        <input className="field min-w-0 flex-1 py-1 text-[12px]" list={`${id}-zones`} aria-label="Timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
        <datalist id={`${id}-zones`}>
          {[...new Set([DEFAULT_TIMEZONE, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"])].map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      </div>
      <textarea className="field min-h-14 resize-y py-1 text-[12px]" placeholder="Notes (optional)" aria-label="Notes" maxLength={MAX_RECURRING_NOTES} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-2">
        <input type="checkbox" className="accent-cyan-400" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
      </label>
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
    </form>
  );
}

function ItemCard({ item, due, busy, acted, run, onChanged }: { item: RecurringItem; due: DueOccurrence[]; busy: boolean; acted: number; run: Run; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const now = due.filter((d) => d.state !== "upcoming");
  const next = due.find((d) => d.state === "upcoming");

  if (editing) {
    return (
      <RecurringForm
        item={item}
        onCancel={() => setEditing(false)}
        onSave={async (input) => {
          const ok = await run(() => api.updateRecurring(item.id, input), "Recurring item saved");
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
    <div className="min-w-0 space-y-1.5 overflow-hidden rounded-lg border border-line bg-surface-2/80 px-3 py-2" data-recurring-id={item.id}>
      <p title={item.title} className={`line-clamp-2 min-w-0 break-words text-[13px] leading-snug [overflow-wrap:anywhere] ${item.active ? "text-ink" : "text-muted"}`}>
        {item.title}
      </p>
      <p className="min-w-0 truncate text-[11px] text-muted" title={`${describeSchedule(item)} (${item.timezone})`}>
        {describeSchedule(item)}
        {!item.active && " · paused"}
      </p>
      {item.notes.trim() && <p className="line-clamp-3 min-w-0 whitespace-pre-line break-words text-[11px] text-ink-2 [overflow-wrap:anywhere]">{item.notes}</p>}
      {now.map((d) => (
        <OccurrenceRow key={d.periodKey} due={d} busy={busy} run={run} />
      ))}
      {!now.length && next && <p className="truncate text-[11px] text-muted">Next: {periodLabel(next.periodKey, wallClock(new Date(), item.timezone).day)}</p>}
      <div className="flex min-w-0 items-center gap-0.5">
        <button className="btn-ghost -ml-1.5 px-1.5 py-0.5 text-[11px]" aria-expanded={history} onClick={() => setHistory((h) => !h)}>
          <Glyph icon={history ? ChevronDown : ChevronRight} /> History
        </button>
        <button className="btn-ghost ml-auto px-1.5 py-0.5" aria-label={`Edit ${item.title}`} title="Edit" onClick={() => setEditing(true)}>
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

function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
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
export function RecurringLane({ projectId, items, onChanged }: { projectId: string; items: RecurringItem[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const { due, failed, busy, acted, load, run } = useDue(projectId, items);
  const overdue = due?.filter((d) => d.state === "overdue").length ?? 0;
  return (
    <section aria-label="Recurring" data-recurring-lane className="flex w-full min-w-0 shrink-0 flex-col self-start rounded-xl border border-line bg-surface/40 p-2 xl:w-72">
      <header className="flex min-w-0 items-center gap-2 overflow-hidden px-1.5 pb-2 pt-1">
        <Glyph icon={Repeat} className="text-iris" />
        <h3 className="min-w-0 truncate text-[12px] font-medium text-ink-2">Recurring</h3>
        <span className="font-mono text-[10px] text-muted">{items.length || ""}</span>
        {overdue > 0 && <span className="shrink-0 rounded border border-danger/40 px-1.5 py-px text-[10px] text-danger">{overdue} overdue</span>}
        <button className="btn-ghost ml-auto shrink-0 px-1.5 py-0.5" aria-label={adding ? "Cancel new recurring item" : "New recurring item"} title="New recurring item" onClick={() => setAdding((a) => !a)}>
          <Glyph icon={adding ? X : Plus} />
        </button>
      </header>
      <div className="min-w-0 space-y-1.5">
        {adding && (
          <RecurringForm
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
          <ItemCard key={i.id} item={i} due={due?.filter((d) => d.item.id === i.id) ?? []} busy={busy} acted={acted} run={run} onChanged={onChanged} />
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
export function DueGroups({ due, projects, busy, run, onOpenProject }: { due: DueOccurrence[]; projects: Project[]; busy: boolean; run: Run; onOpenProject: (id: string) => void }) {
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
                <li key={`${d.item.id}|${d.periodKey}`} className="min-w-0 space-y-1.5 overflow-hidden rounded-lg border border-line bg-surface-2/60 px-3 py-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <p title={d.item.title} className="line-clamp-2 min-w-0 flex-1 break-words text-sm [overflow-wrap:anywhere]">
                      {d.item.title}
                    </p>
                    <button className="min-w-0 max-w-[40%] truncate text-[11px] text-muted hover:text-cyan" onClick={() => onOpenProject(d.item.projectId)}>
                      {nameOf.get(d.item.projectId) ?? d.item.projectId}
                    </button>
                  </div>
                  <OccurrenceRow due={d} busy={busy} run={run} />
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
export function RecurringDueView({ projects, rev, onOpenProject }: { projects: Project[]; rev: unknown; onOpenProject: (id: string) => void }) {
  const [week, setWeek] = useState(false);
  const { due, failed, busy, load, run } = useDue(undefined, rev);
  const shown = due?.filter((d) => week || d.periodKey <= wallClock(new Date(), d.item.timezone).day);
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
      {shown ? <DueGroups due={shown} projects={projects} busy={busy} run={run} onOpenProject={onOpenProject} /> : failed === null && <Empty icon={Repeat}>Loading…</Empty>}
    </div>
  );
}
