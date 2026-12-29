"use client";

import { useEffect, useRef, useState } from "react";

import { api, copyText } from "@/lib/client";
import {
  ASSIGNEE_KINDS,
  type Assignee,
  type AssigneeKind,
  type Attachment,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Task,
} from "@/lib/storage/types";

import type { TaskPatch } from "@/lib/board";

import { MarkdownEditor } from "./Markdown";
import { TASK_STATUS_LABEL, useToast } from "./ui";

type Props = {
  task: Task;
  /** null = not loaded (the task's project isn't the open one yet). */
  attachments: Attachment[] | null;
  onClose: () => void;
  onChanged: () => void;
  /** Optimistic single-field update (status chips); resolves false when it was rolled back. */
  onPatch: (patch: TaskPatch) => Promise<boolean>;
};

const FIELDS = ["title", "body", "status", "priority", "deadline", "assignees"] as const;
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function TaskPanel({ task, attachments, onClose, onChanged, onPatch }: Props) {
  const toast = useToast();
  const [draft, setDraft] = useState(task);
  const [kind, setKind] = useState<AssigneeKind>("agent");
  const [who, setWho] = useState("");
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // A newer copy of the task (save, optimistic move, refresh) updates every field the user
  // hasn't touched — unsaved edits in the others survive.
  const base = useRef(task);
  useEffect(() => {
    const prev = base.current;
    base.current = task;
    if (prev === task) return;
    setDraft((d) => {
      const next = { ...task };
      for (const f of FIELDS) if (!same(d[f], prev[f])) (next as Record<string, unknown>)[f] = d[f];
      return next;
    });
  }, [task]);

  const dirty =
    draft.title !== task.title ||
    draft.body !== task.body ||
    draft.status !== task.status ||
    draft.priority !== task.priority ||
    (draft.deadline ?? "") !== (task.deadline ?? "") ||
    JSON.stringify(draft.assignees) !== JSON.stringify(task.assignees);

  async function save() {
    if (!draft.title.trim()) return toast("Title can’t be empty", "error");
    setSaving(true);
    try {
      await api.updateTask(task.id, {
        title: draft.title,
        body: draft.body,
        status: draft.status,
        priority: draft.priority,
        deadline: draft.deadline || null,
        assignees: draft.assignees,
      });
      toast("Task saved");
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function quickStatus(status: Task["status"]) {
    if (status === task.status) return;
    // The optimistic copy flows back in through `task`; the draft follows (status untouched).
    setDraft((d) => ({ ...d, status: task.status }));
    await onPatch({ status });
  }

  async function copy() {
    const md = await api.exportTask(task.id);
    if (await copyText(md)) toast("Task copied as Markdown");
  }

  async function remove() {
    if (!window.confirm(`Delete task “${task.title}”?`)) return;
    await api.deleteTask(task.id);
    toast("Task deleted");
    onClose();
    onChanged();
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    try {
      for (const f of Array.from(files)) await api.upload(task.projectId, f, task.id);
      toast(`Attached ${files.length} file${files.length > 1 ? "s" : ""}`);
      onChanged();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  function addAssignee() {
    const name = kind === "self" ? who.trim() || "me" : who.trim();
    if (!name) return;
    const a: Assignee = { kind, name };
    if (!draft.assignees.some((x) => x.kind === a.kind && x.name === a.name)) {
      setDraft((d) => ({ ...d, assignees: [...d.assignees, a] }));
    }
    setWho("");
  }

  return (
    <aside
      className="fixed inset-y-0 right-0 z-30 flex w-full max-w-xl flex-col border-l border-line bg-surface/98 shadow-2xl backdrop-blur"
      aria-label="Task details"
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
      <header className="flex items-center gap-2 border-b border-line px-5 py-3">
        <span className="font-mono text-[11px] text-muted">{task.id}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button className="btn" onClick={copy} title="Copy task as Markdown">
            Copy task
          </button>
          <button className="btn-ghost" onClick={onClose} aria-label="Close (Esc)">
            ✕
          </button>
        </div>
      </header>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
        <input
          ref={titleRef}
          autoFocus
          className="w-full bg-transparent text-lg font-semibold tracking-tight text-ink outline-none placeholder:text-muted"
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          aria-label="Title"
        />

        <div className="flex flex-wrap gap-1.5">
          {TASK_STATUSES.map((s) => (
            <button
              key={s}
              onClick={() => quickStatus(s)}
              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                draft.status === s ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:text-ink"
              }`}
            >
              {TASK_STATUS_LABEL[s]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1.5">
            <span className="label">Priority</span>
            <select
              className="field"
              value={draft.priority}
              onChange={(e) => setDraft({ ...draft, priority: e.target.value as Task["priority"] })}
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
              value={(draft.deadline ?? "").slice(0, 10)}
              onChange={(e) => setDraft({ ...draft, deadline: e.target.value || null })}
            />
          </label>
        </div>

        <div className="space-y-1.5">
          <span className="label">Assignees</span>
          <div className="flex flex-wrap gap-1.5">
            {draft.assignees.map((a) => (
              <span key={`${a.kind}:${a.name}`} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
                <span className={a.kind === "agent" ? "text-cyan" : a.kind === "self" ? "text-amber" : "text-ink-2"}>{a.kind}</span>
                <span className="text-ink">{a.name}</span>
                <button
                  className="rounded-full px-1 text-muted hover:text-danger"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => setDraft((d) => ({ ...d, assignees: d.assignees.filter((x) => x !== a) }))}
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

        <MarkdownEditor
          label="Body"
          value={draft.body}
          placeholder="Context, acceptance criteria, - [ ] checklists, links…"
          onChange={(body) => setDraft((d) => ({ ...d, body }))}
        />

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="label">Attachments</span>
            <button className="btn-ghost text-xs" onClick={() => fileRef.current?.click()}>
              + Attach
            </button>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
          </div>
          {attachments === null && <p className="text-xs text-muted">Open the project to see attachments.</p>}
          {attachments?.map((a) => (
            <a
              key={a.id}
              href={`/api/v1/attachments/${a.id}/content`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm hover:border-line-strong"
            >
              <span className="truncate">{a.filename}</span>
              <span className="font-mono text-[11px] text-muted">{Math.ceil(a.size / 1024)} KB</span>
            </a>
          ))}
        </div>
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
        <button className="btn-ghost text-danger/80 hover:text-danger" onClick={remove}>
          Delete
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
