"use client";

import { Pause, Pencil, Play, Trash2, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";

import { api } from "@/lib/client";
import { draftReducer, openDraft, SaveGate } from "@/lib/draft";
import { INLINE_FIELDS, InlineEdit, type InlineField, panelKeys, saveOpen, VIEWING } from "@/lib/inline-edit";
import { describeSchedule, type DueOccurrence } from "@/lib/recurring";
import { formProblem, recurringChanges, recurringForm } from "@/lib/recurring-form";
import type { Project, RecurringItem, RecurringUpdate } from "@/lib/storage/types";

import { Glyph } from "./icons";
import { BodyField, TitleField } from "./InlineFields";
import { Failed, OccurrenceRow, ScheduleFields, useRecurring } from "./Recurring";
import { useToast } from "./ui";

interface Props {
  id: string;
  /** What opened the pane: focus goes back there. */
  opener: HTMLElement | null;
  projects: Project[];
  onClose: () => void;
  onChanged: () => void;
}

/** One recurring item, over the page like a task's panel. */
export function RecurringPanel({ id, opener, projects, onClose, onChanged }: Props) {
  const { data: item, failed, busy, load, run } = useRecurring(() => api.recurringItem(id), id);
  const panel = useRef<HTMLElement>(null);
  const escape = useRef<() => boolean>(() => false);
  const save = useRef<() => void>(() => {});
  useEffect(() => {
    panel.current?.focus();
    return () => {
      // Unless focus has already gone somewhere else (another card was opened).
      if (!document.activeElement || document.activeElement === document.body) opener?.focus();
    };
  }, [opener]);

  async function remove(title: string) {
    if (!window.confirm(`Delete “${title}” and its history?`)) return;
    if (await run(() => api.deleteRecurring(id), "Recurring item deleted")) (onChanged(), onClose());
  }

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Recurring item details"
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-xl flex-col border-l border-line bg-surface/98 shadow-2xl outline-none backdrop-blur"
      onKeyDown={(e) => panelKeys(e, { save: () => save.current(), escape: () => escape.current() || onClose() })}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-5 py-3">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted">{id}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button className="btn-ghost text-danger/80 hover:text-danger" disabled={busy || !item} onClick={() => item && void remove(item.title)}>
            <Glyph icon={Trash2} /> Delete
          </button>
          <button className="btn-ghost" onClick={onClose} aria-label="Close (Esc)">
            <Glyph icon={X} md />
          </button>
        </div>
      </header>
      {failed !== null && (
        <div className="shrink-0 px-5 pt-4">
          <Failed message={`Couldn’t load this item: ${failed}`} onRetry={() => void load()} />
        </div>
      )}
      {item ? (
        <RecurringDetails
          item={item}
          timeline={item.timeline}
          projectName={projects.find((p) => p.id === item.projectId)?.name ?? item.projectId}
          busy={busy}
          run={run}
          onSave={async (input, done) => (await run(() => api.updateRecurring(id, input), done)) && (onChanged(), true)}
          escape={escape}
          saveKey={save}
        />
      ) : (
        failed === null && <p className="px-5 py-5 text-sm text-muted">Loading…</p>
      )}
    </aside>
  );
}

interface DetailsProps {
  item: RecurringItem;
  timeline: Omit<DueOccurrence, "item">[];
  projectName: string;
  busy: boolean;
  run: ReturnType<typeof useRecurring>["run"];
  onSave: (input: RecurringUpdate, done: string) => Promise<boolean>;
  /** Set here: cancels what is being edited; false when nothing is. */
  escape: React.RefObject<() => boolean>;
  /** Set here: saves what is being edited. */
  saveKey: React.RefObject<() => void>;
}

/** The pane's contents: read until something is asked to be edited. */
export function RecurringDetails({ item, timeline, projectName, busy, run, onSave, escape, saveKey }: DetailsProps) {
  const toast = useToast();
  const copy = { title: item.title, body: item.notes };
  const [d, dispatch] = useReducer(draftReducer<typeof copy>, copy, openDraft);
  // A newer copy replaces whatever isn't being edited.
  useEffect(() => dispatch({ t: "rebase", incoming: copy }), [item.title, item.notes]);
  const latest = useRef(d);
  latest.current = d;

  const [editing, setEditing] = useState(VIEWING);
  const editingNow = useRef(editing);
  const [saving, setSaving] = useState(false);
  const gate = useRef(new SaveGate()).current;

  /** The fields that follow the server again; null when it was refused or failed. */
  async function saveText(fields: readonly InlineField[]): Promise<InlineField[] | null> {
    const { value, base, revs } = d;
    if (fields.includes("title") && !value.title.trim()) return toast("Title can’t be empty", "error"), null;
    const input: RecurringUpdate = {
      ...(fields.includes("title") && value.title.trim() !== base.title && { title: value.title.trim() }),
      ...(fields.includes("body") && value.body !== base.body && { notes: value.body }),
    };
    if (Object.keys(input).length) {
      if (!gate.tryStart()) return null;
      setSaving(true);
      const ok = await onSave(input, "Recurring item saved").finally(() => gate.end());
      setSaving(false);
      if (!ok) return null;
    }
    // Stored, or never different: these follow the server again, unless typed in since.
    const settled = fields.filter((f) => latest.current.revs[f] === revs[f]);
    dispatch({ t: "revert", fields: settled });
    return settled;
  }
  const inline = new InlineEdit({
    editing: () => editingNow.current,
    setEditing: (next) => setEditing((editingNow.current = next)),
    saving: () => gate.busy,
    revert: (field) => dispatch({ t: "revert", fields: [field] }),
    save: async (fields) => (await saveText(fields))?.length === fields.length,
  });

  const [schedule, setSchedule] = useState(false);
  const titleEdit = useRef<HTMLButtonElement>(null);
  const bodyEdit = useRef<HTMLButtonElement>(null);
  const scheduleEdit = useRef<HTMLButtonElement>(null);
  // Back on the edit button when its editor closes, so Escape keeps meaning this pane.
  const was = useRef({ ...editing, schedule });
  useEffect(() => {
    const before = was.current;
    was.current = { ...editing, schedule };
    if (before.title && !editing.title) titleEdit.current?.focus();
    else if (before.body && !editing.body) bodyEdit.current?.focus();
    else if (before.schedule && !schedule) scheduleEdit.current?.focus();
  }, [editing, schedule]);

  escape.current = () => {
    const open = INLINE_FIELDS.filter((f) => editing[f]);
    open.forEach((f) => inline.cancel(f));
    if (schedule) setSchedule(false);
    return open.length > 0 || schedule;
  };
  saveKey.current = () => {
    // Anything opened or typed while it was on its way stays as it is.
    const now = () => ({ revs: latest.current.revs, editing: editingNow.current, estimateText: null });
    void saveOpen(now, async (open) => (await saveText(open)) !== null).then((still) => still && setEditing((editingNow.current = still)));
  };
  const props = (field: InlineField) => ({
    editing: editing[field],
    value: d.value[field],
    saving,
    onEdit: () => inline.open(field),
    onChange: (v: string) => dispatch({ t: "edit", patch: { [field]: v } }),
    onSave: () => void inline.save(field),
    onCancel: () => void inline.cancel(field),
  });

  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
      <TitleField {...props("title")} editRef={titleEdit} />
      <p className="flex min-w-0 items-center gap-2 text-xs text-muted">
        <span className="min-w-0 truncate">{projectName}</span>·
        <span className={item.active ? "text-ok" : "text-amber"}>{item.active ? "Active" : "Paused"}</span>
        <button className="btn-ghost ml-auto shrink-0 text-xs" disabled={busy} onClick={() => void onSave({ active: !item.active }, item.active ? "Paused" : "Active again")}>
          <Glyph icon={item.active ? Pause : Play} /> {item.active ? "Pause" : "Resume"}
        </button>
      </p>

      <section aria-label="Schedule" className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="label">Schedule</span>
          {!schedule && (
            <button ref={scheduleEdit} type="button" className="btn-ghost shrink-0 px-1.5 py-1" aria-label="Edit schedule" title="Edit schedule" onClick={() => setSchedule(true)}>
              <Glyph icon={Pencil} />
            </button>
          )}
        </div>
        {schedule ? (
          <ScheduleEditor item={item} onSave={(input) => onSave(input, "Schedule saved")} onClose={() => setSchedule(false)} />
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-line bg-surface-2/50 px-4 py-3 text-sm">
            <dt className="text-muted">Repeats</dt>
            <dd className="min-w-0 break-words">{describeSchedule({ ...item, timeOfDay: null })}</dd>
            <dt className="text-muted">Time</dt>
            <dd>{item.timeOfDay ?? "Any time"}</dd>
            <dt className="text-muted">Timezone</dt>
            <dd className="min-w-0 break-words">{item.timezone}</dd>
          </dl>
        )}
      </section>

      <BodyField {...props("body")} editRef={bodyEdit} what="notes" empty="No notes. Click to add some." placeholder="How to do it, links, - [ ] checklists…" />

      <section aria-label="Occurrences" className="min-w-0 space-y-1.5">
        <span className="label">Occurrences</span>
        {!timeline.length && <p className="text-xs text-muted">{item.active ? "Nothing scheduled yet." : "Paused, and nothing recorded yet."}</p>}
        <ul className="min-w-0 space-y-1.5">
          {timeline.map((o) => (
            <li key={o.periodKey} className="min-w-0 rounded-lg border border-line bg-surface-2/50 px-3 py-2">
              <OccurrenceRow due={{ ...o, item }} busy={busy} run={run} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function ScheduleEditor({ item, onSave, onClose }: { item: RecurringItem; onSave: (input: RecurringUpdate) => Promise<boolean>; onClose: () => void }) {
  // What it opened with: a change made elsewhere meanwhile is not the user's to send back.
  const [opened] = useState(() => recurringForm(item));
  const [form, setForm] = useState(opened);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function submit() {
    const problem = formProblem(form);
    setError(problem);
    if (problem || saving) return;
    const input = recurringChanges(opened, form);
    setSaving(true);
    if (!Object.keys(input).length || (await onSave(input))) return onClose();
    setSaving(false);
  }
  return (
    <form className="rounded-lg border border-cyan/30 bg-surface-2/80 p-3" aria-label="Edit schedule" onSubmit={(e) => (e.preventDefault(), void submit())}>
      <fieldset disabled={saving} className="min-w-0 space-y-2">
        <ScheduleFields form={form} set={(patch) => setForm((f) => ({ ...f, ...patch }))} />
        {error && (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        )}
        <div className="flex gap-1.5">
          <button type="submit" className="btn-accent py-1 text-[12px]">
            {saving ? "Saving…" : "Save"}
          </button>
          <button type="button" className="btn-ghost text-[12px]" onClick={onClose}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
