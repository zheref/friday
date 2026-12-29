"use client";

import { Copy, Download, Paperclip, Trash2, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";

import { api, copyText } from "@/lib/client";
import {
  ASSIGNEE_KINDS,
  type Assignee,
  type AssigneeKind,
  type Attachment,
  TASK_PRIORITIES,
  type Task,
} from "@/lib/storage/types";
import { TASK_STATUS_INFO } from "@/lib/task-status.mjs";

import type { TaskPatch } from "@/lib/board";
import { deadlineDay } from "@/lib/dates";
import { draftReducer, openDraft, SaveGate, submittedRevs } from "@/lib/draft";
import { taskChanges } from "@/lib/workspace-state";

import { AttachmentList, DropOverlay, UploadQueue, uploadHint, useFileDrop, usePasteFiles, useUploader } from "./Attachments";
import { Glyph, TaskStatusIcon } from "./icons";
import { MarkdownEditor } from "./Markdown";
import { TaskHistory } from "./TaskHistory";
import { TicketEditor } from "./Tickets";
import { TASK_STATUS_LABEL, useToast } from "./ui";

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
  onClose: () => void;
  onChanged: () => void;
  /** Optimistic single-field update (status chips); resolves false when it was rolled back. */
  onPatch: (patch: TaskPatch) => Promise<boolean>;
};

export function TaskPanel({ task, shownStatus, attachments, onClose, onChanged, onPatch }: Props) {
  const toast = useToast();
  const [d, dispatch] = useReducer(draftReducer<Task>, task, openDraft);
  const draft = d.value;
  const edit = (patch: Partial<Task>) => dispatch({ t: "edit", patch });
  const [kind, setKind] = useState<AssigneeKind>("agent");
  const [who, setWho] = useState("");
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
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

  async function save() {
    if (!draft.title.trim()) return toast("Title can’t be empty", "error");
    if (!dirty || !gate.tryStart()) return;
    setSaving(true);
    // Same optimistic, per-task serialized path as board moves (the failure toast comes from it).
    // The draft is untouched either way: on success the confirmed copy catches up with it.
    // On success, only the field REVISIONS that were sent become untouched again: a field the
    // user edited while the save was in flight keeps their newer value (and stays dirty).
    const sent = submittedRevs(d, edits);
    const ok = await onPatch(edits).finally(() => gate.end());
    if (!alive.current) return;
    setSaving(false);
    const keys = Object.keys(edits);
    if (ok) {
      dispatch({ t: "confirm", sent });
      setUncertain((u) => new Set([...u].filter((k) => !keys.includes(k))));
      toast("Task saved");
    } else setUncertain((u) => new Set([...u, ...keys])); // may have committed: keep Save on
  }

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
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-xl flex-col border-l border-line bg-surface/98 shadow-2xl backdrop-blur"
      aria-label="Task details"
      {...drop.props}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === "s" || e.key === "Enter")) {
          e.preventDefault();
          save();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <DropOverlay show={drop.dragging} label="Drop to attach to this task" />
      <header className="flex items-center gap-2 border-b border-line px-5 py-3">
        <span className="font-mono text-[11px] text-muted">{task.id}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button className="btn" onClick={copy} title="Copy task as Markdown">
            <Glyph icon={Copy} /> Copy task
          </button>
          <a className="btn" href={`/api/v1/tasks/${task.id}/export?download`} download title="Download the task as .md">
            <Glyph icon={Download} /> .md
          </a>
          <button className="btn-ghost" onClick={onClose} aria-label="Close (Esc)">
            <Glyph icon={X} md />
          </button>
        </div>
      </header>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
        <input
          ref={titleRef}
          autoFocus
          className="w-full bg-transparent text-lg font-semibold tracking-tight text-ink outline-none placeholder:text-muted"
          value={draft.title}
          onChange={(e) => edit({ title: e.target.value })}
          aria-label="Title"
        />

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

        <TicketEditor task={task} onChanged={onChanged} />

        <MarkdownEditor
          label="Body"
          value={draft.body}
          placeholder="Context, acceptance criteria, - [ ] checklists, links…"
          onChange={(body) => edit({ body })}
        />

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
          <UploadQueue items={uploader.items} onDismiss={uploader.dismiss} />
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

        <TaskHistory task={task} />
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
        <button className="btn-ghost text-danger/80 hover:text-danger" onClick={remove}>
          <Glyph icon={Trash2} /> Delete
        </button>
        <span className="ml-auto text-[11px] text-muted">
          <span className="kbd">⌘S</span> save · <span className="kbd">Esc</span> close
        </span>
        <button className="btn-accent" disabled={!dirty || saving} onClick={save}>
          {saving ? "Saving…" : dirty ? "Save" : "Saved"}
        </button>
      </footer>
    </aside>
  );
}
