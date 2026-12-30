"use client";

import { Copy, Download, Paperclip, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useId, useReducer, useRef, useState } from "react";

import { api, copyText } from "@/lib/client";
import {
  ASSIGNEE_KINDS,
  type Assignee,
  type AssigneeKind,
  type Attachment,
  TASK_PRIORITIES,
  type Task,
} from "@/lib/storage/types";
import { type Effort, EFFORTS, ESTIMATE_HINT, formatEstimate, MAX_AGENT, MAX_CATEGORY, parseEstimate } from "@/lib/task-fields";
import { TASK_STATUS_INFO } from "@/lib/task-status.mjs";

import type { TaskPatch } from "@/lib/board";
import { deadlineDay } from "@/lib/dates";
import { draftReducer, openDraft, SaveGate, submittedRevs } from "@/lib/draft";
import { afterSave, INLINE_FIELDS, InlineEdit, panelKeys, type PanelState, type InlineField, VIEWING } from "@/lib/inline-edit";
import { tabForKey } from "@/lib/tabs";
import { settledFields, taskChanges, type TaskEdit } from "@/lib/workspace-state";

import { AttachmentList, DropOverlay, UploadQueue, uploadHint, useFileDrop, usePasteFiles, useUploader } from "./Attachments";
import { Glyph, TaskStatusIcon } from "./icons";
import { BodyField, TitleField } from "./InlineFields";
import { SubtaskSection, useSubtasks } from "./Subtasks";
import { type HistoryCounts, TaskHistory } from "./TaskHistory";
import { PrEditor, SessionEditor } from "./TaskLinks";
import { TicketEditor } from "./Tickets";
import { TASK_STATUS_LABEL, TaskProgress, useToast } from "./ui";

const PANEL_TABS = ["overview", "activity", "details"] as const;
type PanelTab = (typeof PANEL_TABS)[number];

type Props = {
  /**
   * The newest SERVER copy of the task. The draft is edited against it and rebases only onto
   * newer server copies — never onto an optimistic one, so a failed save can't wipe the draft.
   */
  task: Task;
  /** The status as shown right now (including a quick status change still being saved). */
  shownStatus: Task["status"];
  /** null = not loaded (the task's project isn't the open one yet). */
  attachments: Attachment[] | null;
  /** The categories and agents the task's project already uses, offered while typing. */
  categories?: string[];
  agents?: string[];
  onClose: () => void;
  onChanged: () => void;
  /** Optimistic single-field update (status chips); resolves false when it was rolled back. */
  onPatch: (patch: TaskPatch) => Promise<boolean>;
};

export function TaskPanel({ task, shownStatus, attachments, categories = [], agents = [], onClose, onChanged, onPatch }: Props) {
  const toast = useToast();
  const [d, dispatch] = useReducer(draftReducer<Task>, task, openDraft);
  const draft = d.value;
  const edit = (patch: Partial<Task>) => dispatch({ t: "edit", patch });
  const [kind, setKind] = useState<AssigneeKind>("agent");
  const [who, setWho] = useState("");
  const [saving, setSaving] = useState(false);
  // Typed but not (yet) a duration; null shows the draft's own value.
  const [estimateText, setEstimateText] = useState<string | null>(null);
  const badEstimate = estimateText !== null && parseEstimate(estimateText) === undefined;
  const listId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  // Opened outside its project (Deadlines, Assignments, Search): the panel loads its own files.
  const [ownFiles, setOwnFiles] = useState<Attachment[] | null>(null);
  const [filesRev, setFilesRev] = useState(0);
  useEffect(() => {
    if (attachments !== null) return;
    let live = true;
    api
      .attachments({ taskId: task.id })
      .then((xs) => live && setOwnFiles(xs))
      .catch(() => live && setOwnFiles([]));
    return () => {
      live = false;
    };
  }, [attachments, task.id, filesRev]);
  const files = attachments ?? ownFiles;
  const filesChanged = () => (onChanged(), setFilesRev((r) => r + 1));
  const uploader = useUploader({ projectId: task.projectId, taskId: task.id }, filesChanged);
  const drop = useFileDrop(uploader.add);
  usePasteFiles(uploader.add, { priority: 1 }); // over the Files tab behind the panel

  const subtasks = useSubtasks(task, onChanged);
  const [tab, setTab] = useState<PanelTab>("overview");
  const tabRefs = useRef<Partial<Record<PanelTab, HTMLButtonElement | null>>>({});
  const [counts, setCounts] = useState<HistoryCounts>({ entries: 0, blockers: 0 });
  const linked = task.tickets.length + task.prs.length + task.sessions.length + (files?.length ?? 0);
  const ticked = subtasks.list.filter((s) => s.done).length;
  const badges: Record<PanelTab, { text: string; title: string; alert?: boolean } | null> = {
    overview: subtasks.list.length ? { text: `${ticked}/${subtasks.list.length}`, title: "Subtasks done" } : null,
    activity: counts.blockers
      ? { text: String(counts.blockers), title: counts.blockers === 1 ? "1 open blocker" : `${counts.blockers} open blockers`, alert: true }
      : counts.entries
        ? { text: String(counts.entries), title: "History entries" }
        : null,
    details: linked ? { text: String(linked), title: "Tickets, pull requests, sessions and files" } : null,
  };
  const panelProps = (t: PanelTab) => ({
    id: `${listId}-${t}-panel`,
    role: "tabpanel",
    "aria-labelledby": `${listId}-${t}`,
    hidden: tab !== t,
    className: "min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5",
  });

  // A newer server copy (a confirmed save, a refresh, an agent's CLI edit) updates every field
  // the user hasn't touched; edited fields keep the user's value until they are saved — a save
  // that fails leaves them in the draft, Save enabled, ready to retry.
  useEffect(() => dispatch({ t: "rebase", incoming: task }), [task]);

  // Only fields the user touched that differ from the newest server copy: Save never re-sends
  // (and so never reverts) a field someone else changed while the panel was open.
  // Fields whose last save failed after being sent: unknown on the server until saved again.
  const [uncertain, setUncertain] = useState<ReadonlySet<string>>(() => new Set());
  const edits = taskChanges(d, uncertain);
  const dirty = Object.keys(edits).length > 0;

  // One save at a time (a ref, not state: two quick ⌘S presses land before a re-render). The
  // next save, after this one settles, sends whatever is still dirty.
  const gate = useRef(new SaveGate()).current;
  // False once this panel is gone (closed, or replaced by another task's panel): a late answer
  // must not close or toast over whatever is open now.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true; // (re-)mounted — StrictMode runs effects twice in development
    return () => {
      alive.current = false;
    };
  }, []);

  // The draft as of the latest render, for code that waited on a save.
  const latest = useRef(d);
  latest.current = d;
  const estimateNow = useRef(estimateText);
  estimateNow.current = estimateText;
  const panelNow = (): PanelState => ({ revs: latest.current.revs, editing: editingNow.current, estimateText: estimateNow.current });

  /** Save the edited fields, or only `only`. True once what was asked for is stored, with nothing newer typed since. */
  async function save(only: readonly string[] | null = null): Promise<boolean> {
    const wanted = (k: string) => only === null || only.includes(k);
    const send = Object.fromEntries(Object.entries(edits).filter(([k]) => wanted(k))) as TaskEdit;
    if (wanted("title") && !draft.title.trim()) return toast("Title can’t be empty", "error"), false;
    if (wanted("estimateMinutes") && badEstimate) return setTab("details"), toast(`Estimate: write a duration ${ESTIMATE_HINT}`, "error"), false;
    if (gate.busy) return false;
    dispatch({ t: "revert", fields: settledFields(d, send, wanted) });
    if (!Object.keys(send).length) return true;
    gate.tryStart();
    setSaving(true);
    // Same optimistic, per-task serialized path as board moves (the failure toast comes from it).
    // The draft is untouched either way: on success the confirmed copy catches up with it.
    // On success, only the field REVISIONS that were sent become untouched again: a field the
    // user edited while the save was in flight keeps their newer value (and stays dirty).
    const sent = submittedRevs(d, send);
    const ok = await onPatch(send).finally(() => gate.end());
    if (!alive.current) return false;
    setSaving(false);
    const keys = Object.keys(send);
    if (ok) {
      dispatch({ t: "confirm", sent });
      setUncertain((u) => new Set([...u].filter((k) => !keys.includes(k))));
      toast("Task saved");
    } else setUncertain((u) => new Set([...u, ...keys])); // may have committed: keep Save on
    const revs = latest.current.revs as Record<string, number | undefined>;
    return ok && keys.every((k) => revs[k] === undefined || revs[k] === (sent as Record<string, number>)[k]);
  }

  // Title and body are read until the user asks to edit one (lib/inline-edit.ts).
  const [editing, setEditing] = useState(VIEWING);
  const editingNow = useRef(editing);
  const inline = new InlineEdit({
    editing: () => editingNow.current,
    setEditing: (next) => setEditing((editingNow.current = next)),
    saving: () => gate.busy,
    revert: (field) => dispatch({ t: "revert", fields: [field] }),
    save: (fields) => save(fields),
  });
  const saveAll = async () => {
    const start = panelNow();
    if (!(await save())) return;
    // Anything opened or typed while it was on its way stays as it is.
    const keep = afterSave(start, panelNow());
    setEstimateText(keep.estimateText);
    setEditing((editingNow.current = keep.editing));
  };
  // Focus stays in the panel, so Escape keeps meaning this panel: on the panel when it opens, and
  // back on the edit button when an editor closes.
  const panel = useRef<HTMLElement>(null);
  const titleEdit = useRef<HTMLButtonElement>(null);
  const bodyEdit = useRef<HTMLButtonElement>(null);
  const was = useRef(VIEWING);
  useEffect(() => {
    const closed = INLINE_FIELDS.find((f) => was.current[f] && !editing[f]);
    was.current = editing;
    if (closed) (closed === "title" ? titleEdit : bodyEdit).current?.focus();
    else if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, [editing]);
  const inlineProps = (field: InlineField) => ({
    editing: editing[field],
    value: draft[field],
    saving,
    onEdit: () => inline.open(field),
    onChange: (v: string) => edit({ [field]: v }),
    onSave: () => void inline.save(field),
    onCancel: () => void inline.cancel(field),
  });

  async function quickStatus(status: Task["status"]) {
    // A quick action, not a draft edit: it saves on its own and shows through `shownStatus`.
    if (status === shownStatus) return;
    await onPatch({ status });
  }

  async function copy() {
    try {
      const md = await api.exportTask(task.id);
      if (await copyText(md)) toast(`Task copied as Markdown · ${md.length.toLocaleString()} chars`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  async function remove() {
    if (!window.confirm(`Delete task “${task.title}”?`)) return;
    await api.deleteTask(task.id);
    toast("Task deleted");
    onChanged();
    if (alive.current) onClose(); // only if this panel is still the open one
  }


  function addAssignee() {
    const name = kind === "self" ? who.trim() || "me" : who.trim();
    if (!name) return;
    const a: Assignee = { kind, name };
    if (!draft.assignees.some((x) => x.kind === a.kind && x.name === a.name)) {
      edit({ assignees: [...draft.assignees, a] });
    }
    setWho("");
  }

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-xl flex-col border-l border-line bg-surface/98 shadow-2xl outline-none backdrop-blur"
      aria-label="Task details"
      {...drop.props}
      onKeyDown={(e) => {
        panelKeys(e, {
          save: () => void saveAll(),
          escape: () => {
            // An open editor first; the panel itself once nothing is being edited.
            const open = INLINE_FIELDS.filter((f) => editing[f]);
            if (open.length) open.forEach((f) => inline.cancel(f));
            else onClose();
          },
        });
      }}
    >
      <DropOverlay show={drop.dragging} label="Drop to attach to this task" />
      <header className="shrink-0 space-y-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate font-mono text-[11px] text-muted">{task.id}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <button className="btn" onClick={copy} title="Copy task as Markdown">
              <Glyph icon={Copy} /> Copy task
            </button>
            <a className="btn" href={`/api/v1/tasks/${task.id}/export?download`} download title="Download the task as .md">
              <Glyph icon={Download} /> .md
            </a>
            <button className="btn-ghost text-danger/80 hover:text-danger" onClick={remove} aria-label="Delete task" title="Delete task">
              <Glyph icon={Trash2} md />
            </button>
            <button className="btn-ghost" onClick={onClose} aria-label="Close (Esc)">
              <Glyph icon={X} md />
            </button>
          </div>
        </div>
        {/* A very long title scrolls here, so the tabs below it always fit. */}
        <div className="max-h-32 overflow-y-auto">
          <TitleField {...inlineProps("title")} editRef={titleEdit} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {TASK_STATUS_INFO.map(({ id: s, description }) => (
            <button
              key={s}
              title={description}
              onClick={() => quickStatus(s)}
              aria-pressed={shownStatus === s}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                shownStatus === s ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:text-ink"
              }`}
            >
              <TaskStatusIcon status={s} /> {TASK_STATUS_LABEL[s]}
            </button>
          ))}
        </div>
        <TaskProgress task={{ status: shownStatus, subtasks: subtasks.list }} />
      </header>

      <div role="tablist" aria-label="Task sections" className="flex shrink-0 gap-1 border-b border-line px-4 pt-1.5">
        {PANEL_TABS.map((t) => (
          <button
            key={t}
            ref={(el) => void (tabRefs.current[t] = el)}
            id={`${listId}-${t}`}
            role="tab"
            aria-selected={tab === t}
            aria-controls={`${listId}-${t}-panel`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={(e) => {
              const to = e.metaKey || e.ctrlKey || e.altKey ? null : tabForKey(PANEL_TABS, t, e.key);
              if (!to) return;
              e.preventDefault();
              setTab(to);
              tabRefs.current[to]?.focus();
            }}
            className={`relative inline-flex items-center gap-1.5 px-3 pb-2 pt-1 text-[13px] capitalize transition-colors ${tab === t ? "text-ink" : "text-muted hover:text-ink-2"}`}
          >
            {t}
            {badges[t] && (
              <span data-tab-badge={t} title={badges[t].title} className={`rounded-full border px-1.5 font-mono text-[10px] normal-case ${badges[t].alert ? "border-danger/50 bg-danger/10 text-danger" : "border-line text-muted"}`}>
                {badges[t].text}
              </span>
            )}
            {tab === t && <span className="absolute inset-x-2 -bottom-px h-px bg-cyan" />}
          </button>
        ))}
      </div>
      {uploader.items.length > 0 && (
        // Bounded: it sits outside the scrolling tabs, and failed files stay listed.
        <div data-uploads className="max-h-40 shrink-0 overflow-y-auto border-b border-line px-5 py-2">
          <UploadQueue items={uploader.items} onDismiss={uploader.dismiss} />
        </div>
      )}

      {/* Every tab stays mounted: what is typed in one (an open editor, a comment, a link) is still there after visiting another. */}
      <div {...panelProps("overview")}>
        <BodyField {...inlineProps("body")} editRef={bodyEdit} />
        <SubtaskSection subtasks={subtasks} />
        <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1.5">
          <span className="label">Priority</span>
          <select
            className="field"
            value={draft.priority}
            onChange={(e) => edit({ priority: e.target.value as Task["priority"] })}
          >
            {TASK_PRIORITIES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="label">Deadline</span>
          <input
            type="date"
            className="field"
            // The day the deadline falls on HERE (a datetime deadline can be another UTC day).
            value={deadlineDay(draft.deadline) ?? ""}
            onChange={(e) => edit({ deadline: e.target.value || null })}
          />
        </label>
        </div>
        <div className="space-y-1.5">
          <span className="label">Assignees</span>
          <div className="flex flex-wrap gap-1.5">
            {draft.assignees.map((a) => (
              <span key={`${a.kind}:${a.name}`} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-line bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
                <span className={a.kind === "agent" ? "text-cyan" : a.kind === "self" ? "text-amber" : "text-ink-2"}>{a.kind}</span>
                <span className="min-w-0 truncate text-ink">{a.name}</span>
                <button
                  className="rounded-full px-1 text-muted hover:text-danger"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => edit({ assignees: draft.assignees.filter((x) => x !== a) })}
                >
                  ×
                </button>
              </span>
            ))}
            {!draft.assignees.length && <span className="text-xs text-muted">Unassigned</span>}
          </div>
          <div className="flex gap-2">
            <select className="field w-28" value={kind} onChange={(e) => setKind(e.target.value as AssigneeKind)} aria-label="Assignee kind">
              {ASSIGNEE_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <input
              className="field"
              placeholder={kind === "agent" ? "claude, codex…" : kind === "self" ? "me" : "name"}
              value={who}
              onChange={(e) => setWho(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addAssignee())}
            />
            <button className="btn" onClick={addAssignee}>
              Add
            </button>
          </div>
        </div>
      </div>

      <div {...panelProps("activity")}>
        <TaskHistory task={task} onCounts={setCounts} />
      </div>

      <div {...panelProps("details")}>
        <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1.5">
          <span className="label">Category</span>
          <input className="field" list={`${listId}-categories`} maxLength={MAX_CATEGORY} placeholder="None" value={draft.category ?? ""} onChange={(e) => edit({ category: e.target.value || null })} />
          <datalist id={`${listId}-categories`}>
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <label className="space-y-1.5">
          <span className="label">Effort</span>
          <select className="field" value={draft.effort ?? ""} onChange={(e) => edit({ effort: (e.target.value || null) as Effort | null })}>
            <option value="">Not set</option>
            {EFFORTS.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="label">Estimate</span>
          <input
            className={`field ${badEstimate ? "border-danger/60" : ""}`}
            placeholder="2h 30m"
            title={`A duration ${ESTIMATE_HINT}`}
            aria-invalid={badEstimate}
            value={estimateText ?? formatEstimate(draft.estimateMinutes)}
            onChange={(e) => {
              setEstimateText(e.target.value);
              const minutes = parseEstimate(e.target.value);
              if (minutes !== undefined) edit({ estimateMinutes: minutes });
            }}
            onBlur={() => !badEstimate && setEstimateText(null)}
          />
        </label>
        <label className="space-y-1.5">
          <span className="label">Agent</span>
          <input className="field" list={`${listId}-agents`} maxLength={MAX_AGENT} placeholder="None" value={draft.agent ?? ""} onChange={(e) => edit({ agent: e.target.value || null })} />
          <datalist id={`${listId}-agents`}>
            {agents.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </label>
        </div>

        <TicketEditor task={task} onChanged={onChanged} />
        <PrEditor task={task} onChanged={onChanged} />
        <SessionEditor task={task} onChanged={onChanged} />

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="label">Attachments</span>
            <button className="btn-ghost text-xs" onClick={() => fileRef.current?.click()}>
              <Glyph icon={Paperclip} /> Attach
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => (uploader.add(Array.from(e.target.files ?? [])), (e.target.value = ""))}
            />
          </div>
          {files === null ? (
            <p className="text-xs text-muted">Loading attachments…</p>
          ) : (
            <AttachmentList
              attachments={files}
              onDeleted={filesChanged}
              empty={<p className="text-xs text-muted">Drop files here, paste with ⌘V, or use Attach.</p>}
            />
          )}
          <p className="text-[11px] text-muted">{uploadHint(uploader.limits)}</p>
        </div>
        <dl aria-label="Metadata" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-4 text-[11px]">
          {(
            [
              ["Task", task.id],
              ["Project", task.projectId],
              ["Created", new Date(task.createdAt).toLocaleString()],
              ["Updated", new Date(task.updatedAt).toLocaleString()],
            ] as const
          ).map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-muted">{k}</dt>
              <dd className="min-w-0 truncate font-mono text-ink-2" suppressHydrationWarning>
                {v}
              </dd>
            </Fragment>
          ))}
        </dl>
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
        <span className="mr-auto text-[11px] text-muted">
          <span className="kbd">⌘S</span> save · <span className="kbd">Esc</span> close
        </span>
        <button className="btn-accent" disabled={!(dirty || badEstimate) || saving} onClick={() => void saveAll()}>
          {saving ? "Saving…" : dirty || badEstimate ? "Save" : "Saved"}
        </button>
      </footer>
    </aside>
  );
}
