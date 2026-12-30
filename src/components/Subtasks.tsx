"use client";

import { ArrowDown, ArrowUp, Pencil, Plus, X } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";

import { api, workspaceEpoch } from "@/lib/client";
import { clearSent } from "@/lib/draft";
import { isComposing } from "@/lib/keys";
import type { Subtask, Task } from "@/lib/storage/types";
import { closeSent, MAX_SUBTASK_TITLE, moveSubtask, mustRename, SubtaskEdits, withSubtask } from "@/lib/subtasks";

import { Glyph } from "./icons";
import { useToast } from "./ui";

/** The task's checklist and its actions: each shows at once and is sent in order (lib/subtasks.ts). */
export function useSubtasks(task: Task, onChanged: () => void) {
  const toast = useToast();
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const now = useRef({ server: task.subtasks, onChanged, toast });
  now.current = { server: task.subtasks, onChanged, toast };
  const edits = useMemo(
    () =>
      new SubtaskEdits({
        workspace: () => workspaceEpoch,
        server: () => now.current.server,
        changed,
        refresh: () => now.current.onChanged(),
        failed: (e) => now.current.toast(`Couldn’t save the subtask — ${e.message}`, "error"),
      }),
    [],
  );
  useEffect(() => edits.arrived(), [edits, task]);
  useEffect(() => workspaceEpoch.subscribe(() => edits.reset()), [edits]);

  const set = (id: string, patch: Partial<Subtask>) => (list: readonly Subtask[]) => list.map((s) => (s.id === id ? { ...s, ...patch } : s));
  return {
    list: edits.shown,
    /** The title as last loaded: the one on screen may be a rename still on its way. */
    storedTitle: (id: string) => task.subtasks.find((s) => s.id === id)?.title,
    add: (title: string) => edits.run(() => api.addSubtask(task.id, title), { then: withSubtask }),
    toggle: (s: Subtask) => edits.run(() => api.updateSubtask(task.id, s.id, { done: !s.done }), { now: set(s.id, { done: !s.done }) }),
    rename: (id: string, title: string) => edits.run(() => api.updateSubtask(task.id, id, { title }), { now: set(id, { title }) }),
    move: (id: string, position: number) => edits.run(() => api.updateSubtask(task.id, id, { position }), { now: (list) => moveSubtask(list, id, position) }),
    remove: (id: string) => edits.run(() => api.removeSubtask(task.id, id), { now: (list) => list.filter((s) => s.id !== id) }),
  };
}
type Subtasks = ReturnType<typeof useSubtasks>;

const ICON_BUTTON = "rounded p-1 text-muted hover:text-ink aria-disabled:cursor-default aria-disabled:opacity-30";

export function SubtaskSection({ subtasks }: { subtasks: Subtasks }) {
  const { list } = subtasks;
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  /** Titles being edited, by subtask. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Moving a row in the DOM takes focus off its button: the next press must still find it.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (!refocus.current) return;
    // Only when focus was lost with the old element: the user may be typing somewhere else by now.
    if (!document.activeElement || document.activeElement === document.body) root.current?.querySelector<HTMLElement>(refocus.current)?.focus();
    refocus.current = null;
  });
  const close = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);

  async function add() {
    const text = title.trim();
    if (!text || adding) return;
    setAdding(true);
    if (await subtasks.add(text)) setTitle(clearSent(title));
    setAdding(false);
  }
  async function rename(s: Subtask) {
    const sent = drafts[s.id];
    const text = sent.trim();
    if (!text) return;
    if (mustRename(text, s.title, subtasks.storedTitle(s.id)) && !(await subtasks.rename(s.id, text))) return; // the editor keeps what was typed
    refocus.current = `[data-subtask="${s.id}"] [data-edit]`;
    setDrafts((d) => closeSent(d, s.id, sent));
  }
  function move(s: Subtask, to: number, button: string) {
    if (to < 0 || to >= list.length) return;
    refocus.current = `[data-subtask="${s.id}"] [data-${button}]`;
    void subtasks.move(s.id, to);
  }

  return (
    <section ref={root} aria-label="Subtasks" className="min-w-0 space-y-1.5">
      <span className="label">
        Subtasks {list.length > 0 && <span className="font-mono normal-case tracking-normal">{`${list.filter((s) => s.done).length}/${list.length}`}</span>}
      </span>
      {list.length > 0 && (
        <ul className="min-w-0 divide-y divide-line overflow-hidden rounded-md border border-line bg-surface-2/50">
          {list.map((s, i) => (
            <li key={s.id} data-subtask={s.id} className="group flex min-w-0 items-start gap-2 px-2.5 py-1.5">
              <input
                type="checkbox"
                className="mt-1 size-3.5 shrink-0 accent-cyan-400"
                checked={s.done}
                onChange={() => void subtasks.toggle(s)}
                aria-label={`${s.done ? "Reopen" : "Mark done"}: ${s.title}`}
              />
              {s.id in drafts ? (
                <input
                  autoFocus
                  className="field min-w-0 flex-1 py-0.5 text-[13px]"
                  aria-label={`Title of “${s.title}”`}
                  maxLength={MAX_SUBTASK_TITLE}
                  value={drafts[s.id]}
                  onChange={(e) => setDrafts((d) => ({ ...d, [s.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (isComposing(e)) return;
                    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) (e.preventDefault(), void rename(s));
                    if (e.key !== "Escape") return;
                    e.stopPropagation();
                    refocus.current = `[data-subtask="${s.id}"] [data-edit]`;
                    close(s.id);
                  }}
                />
              ) : (
                <span
                  className={`min-w-0 flex-1 cursor-text break-words text-[13px] leading-snug [overflow-wrap:anywhere] ${s.done ? "text-muted line-through" : "text-ink"}`}
                  title="Click to edit"
                  onClick={() => !window.getSelection()?.toString() && setDrafts((d) => ({ ...d, [s.id]: s.title }))}
                >
                  {s.title}
                </span>
              )}
              <span className="flex shrink-0 opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                {s.id in drafts ? (
                  <button className="rounded px-1.5 text-[11px] text-cyan" onClick={() => void rename(s)}>
                    Save
                  </button>
                ) : (
                  <button data-edit className={ICON_BUTTON} aria-label={`Edit subtask: ${s.title}`} title="Edit" onClick={() => setDrafts((d) => ({ ...d, [s.id]: s.title }))}>
                    <Glyph icon={Pencil} />
                  </button>
                )}
                <button data-up className={ICON_BUTTON} aria-disabled={i === 0} aria-label={`Move up: ${s.title}`} title="Move up" onClick={() => move(s, i - 1, "up")}>
                  <Glyph icon={ArrowUp} />
                </button>
                <button data-down className={ICON_BUTTON} aria-disabled={i === list.length - 1} aria-label={`Move down: ${s.title}`} title="Move down" onClick={() => move(s, i + 1, "down")}>
                  <Glyph icon={ArrowDown} />
                </button>
                <button
                  className="rounded p-1 text-muted hover:text-danger"
                  aria-label={`Remove subtask: ${s.title}`}
                  title="Remove"
                  onClick={() => {
                    close(s.id);
                    input.current?.focus(); // the button goes with its row
                    void subtasks.remove(s.id);
                  }}
                >
                  <Glyph icon={X} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          ref={input}
          className="field min-w-0 flex-1 py-1.5 text-[13px]"
          placeholder="Add a subtask and press Enter…"
          aria-label="New subtask"
          maxLength={MAX_SUBTASK_TITLE}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (isComposing(e)) return;
            if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) (e.preventDefault(), void add());
            // Escape closes the panel; with text in the box it only leaves the box.
            if (e.key === "Escape" && title.trim()) (e.stopPropagation(), e.currentTarget.blur());
          }}
        />
        <button className="btn shrink-0" disabled={!title.trim() || adding} onClick={() => void add()}>
          <Glyph icon={Plus} /> Add
        </button>
      </div>
    </section>
  );
}
