"use client";

import { OctagonAlert, Pencil, SendHorizontal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { api, workspaceEpoch } from "@/lib/client";
import { Generation } from "@/lib/client-store";
import { HISTORY_LABEL, type HistoryKind, MAX_HISTORY_BODY, openBlockers, USER_HISTORY_KINDS, type UserHistoryKind, withBlockers } from "@/lib/history";
import { isComposing } from "@/lib/keys";
import type { HistorySummary, Task, TaskHistoryEntry } from "@/lib/storage/types";

import { Glyph, HISTORY_ICON } from "./icons";
import { MarkdownView } from "./Markdown";
import { useToast } from "./ui";

const SHOWN = 200;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function HistoryBadge({ kind }: { kind: HistoryKind }) {
  const { icon, tone } = HISTORY_ICON[kind];
  return (
    <span data-history-kind={kind} className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[10px] font-medium uppercase tracking-wider ${tone}`}>
      <Glyph icon={icon} /> {HISTORY_LABEL[kind]}
    </span>
  );
}

function KindPicker({ value, onChange }: { value: UserHistoryKind; onChange: (k: UserHistoryKind) => void }) {
  return (
    <div role="group" aria-label="Entry kind" className="flex flex-wrap gap-1">
      {USER_HISTORY_KINDS.map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
            value === k ? "border-cyan/50 bg-cyan/10 text-cyan" : "border-line text-muted hover:text-ink"
          }`}
        >
          <Glyph icon={HISTORY_ICON[k].icon} /> {HISTORY_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

/** ⌘/Ctrl+Enter submits HERE; without stopPropagation the panel would also save the task. */
const submitKey = (e: React.KeyboardEvent, submit: () => void) => {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  e.stopPropagation();
  submit();
};

export interface HistoryCounts {
  entries: number;
  blockers: number;
}

export function TaskHistory({ task, onCounts }: { task: Task; onCounts?: (c: HistoryCounts) => void }) {
  const toast = useToast();
  // The latest entries, and a summary of all of them: a blocker stays open however much follows it.
  const [loaded, setLoaded] = useState<{ latest: TaskHistoryEntry[]; summary: HistorySummary } | null>(null);
  const [failed, setFailed] = useState(false);
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<UserHistoryKind>("comment");
  const [posting, setPosting] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  // Only the latest load is applied; none after unmounting.
  const loads = useRef(new Generation()).current;
  const load = useCallback(async () => {
    const mine = loads.next();
    try {
      const [latest, summary] = await Promise.all([api.history(task.id, SHOWN), api.historySummary(task.id)]);
      if (!loads.isCurrent(mine)) return;
      setLoaded({ latest, summary });
      setFailed(false);
    } catch {
      if (loads.isCurrent(mine)) setFailed(true);
    }
  }, [task.id, loads]);
  // Every tracked change (and ticket link) is a new version of the task: its event is there now.
  useEffect(() => void load(), [load, task.updatedAt]);
  useEffect(() => workspaceEpoch.subscribe(() => void load()), [load]);
  useEffect(() => () => void loads.next(), [loads]);

  const blockers = openBlockers(loaded?.summary.blockers ?? [], task.status);
  const entries = loaded && withBlockers(loaded.latest, blockers);
  const counts = { entries: loaded?.summary.entries ?? 0, blockers: blockers.length };
  useEffect(() => onCounts?.(counts), [onCounts, counts.entries, counts.blockers]);

  async function post() {
    const text = body.trim();
    if (!text || posting) return;
    setPosting(true);
    try {
      await api.addHistory(task.id, { kind, body: text });
      // Only what was sent is cleared: text typed while it was in flight stays.
      setBody((b) => (b.trim() === text ? "" : b));
      setKind("comment");
      await load();
    } catch (e) {
      toast((e as Error).message, "error"); // the text stays in the box
    } finally {
      setPosting(false);
    }
  }

  async function remove(h: TaskHistoryEntry) {
    if (!window.confirm(`Delete this ${HISTORY_LABEL[h.kind].toLowerCase()}?`)) return;
    try {
      await api.deleteHistory(task.id, h.id);
      toast("Entry deleted");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  return (
    <section aria-label="History" className="space-y-3">
      <span className="label">History</span>
      {blockers.length > 0 && (
        <div role="note" aria-label="Open blockers" className="min-w-0 space-y-1 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2">
          <p className="flex items-center gap-1.5 text-xs font-medium text-danger">
            <Glyph icon={OctagonAlert} /> {blockers.length === 1 ? "1 open blocker" : `${blockers.length} open blockers`}
          </p>
          <ul className="space-y-1">
            {blockers.slice(0, 3).map((h) => (
              <li key={h.id} className="line-clamp-2 min-w-0 text-[13px] text-ink-2 [overflow-wrap:anywhere]">
                {h.body}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted">Resolved? Change the entry’s kind below, or delete it.</p>
        </div>
      )}
      <div className="space-y-2 rounded-lg border border-line bg-surface-2/50 p-2.5">
        <KindPicker value={kind} onChange={setKind} />
        <textarea
          className="field min-h-16 resize-y"
          placeholder="What happened? Markdown works."
          aria-label="New history entry"
          maxLength={MAX_HISTORY_BODY}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            submitKey(e, post);
            // Escape closes the panel; with text in the box it only leaves the box.
            if (e.key === "Escape" && !isComposing(e) && body.trim()) {
              e.stopPropagation();
              e.currentTarget.blur();
            }
          }}
        />
        <div className="flex items-center justify-end gap-2">
          <span className="text-[11px] text-muted">
            <span className="kbd">⌘↵</span> add
          </span>
          <button className="btn-accent py-1 text-[12px]" disabled={!body.trim() || posting} onClick={post}>
            <Glyph icon={SendHorizontal} /> {posting ? "Adding…" : `Add ${HISTORY_LABEL[kind].toLowerCase()}`}
          </button>
        </div>
      </div>

      {failed && (
        <p role="alert" className="flex items-center gap-2 text-xs text-amber">
          Couldn’t load the history.
          <button className="btn-ghost py-0 text-xs underline" onClick={() => void load()}>
            Retry
          </button>
        </p>
      )}
      {entries === null && !failed && <p className="text-xs text-muted">Loading history…</p>}
      {entries && !entries.length && <p className="text-xs text-muted">Nothing yet. Comments, blockers and status changes show up here.</p>}
      <ol className="space-y-2">
        {entries?.map((h) =>
          h.kind === "event" ? (
            <li key={h.id} className="flex min-w-0 items-start gap-2 px-1 text-[11px] text-muted">
              <span data-history-kind="event" className="mt-px">
                <Glyph icon={HISTORY_ICON.event.icon} />
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{h.body}</span>
              <time dateTime={h.createdAt} className="shrink-0 font-mono text-[10px]">
                {when(h.createdAt)}
              </time>
            </li>
          ) : editing === h.id ? (
            <li key={h.id}>
              <EntryEditor taskId={task.id} entry={h} onDone={(saved) => (setEditing(null), saved && void load())} />
            </li>
          ) : (
            <li key={h.id} className="group min-w-0 rounded-lg border border-line bg-surface/60 px-3 py-2">
              <div className="flex items-center gap-2">
                <HistoryBadge kind={h.kind} />
                <time dateTime={h.createdAt} className="font-mono text-[10px] text-muted">
                  {when(h.createdAt)}
                </time>
                {h.updatedAt !== h.createdAt && <span className="text-[10px] text-muted">edited</span>}
                <span className="ml-auto flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <button className="rounded p-1 text-muted hover:text-ink" aria-label={`Edit ${h.kind}`} title="Edit" onClick={() => setEditing(h.id)}>
                    <Glyph icon={Pencil} />
                  </button>
                  <button className="rounded p-1 text-muted hover:text-danger" aria-label={`Delete ${h.kind}`} title="Delete" onClick={() => remove(h)}>
                    <Glyph icon={Trash2} />
                  </button>
                </span>
              </div>
              <div className="mt-1.5 min-w-0 overflow-hidden text-[13px]">
                <MarkdownView source={h.body} />
              </div>
            </li>
          ),
        )}
      </ol>
      {loaded && loaded.summary.entries > SHOWN && (
        <p className="text-[11px] text-muted">
          Showing the latest {SHOWN} of {loaded.summary.entries} entries{entries!.length > loaded.latest.length && ", and the older open blockers"}.
        </p>
      )}
    </section>
  );
}

function EntryEditor({ taskId, entry, onDone }: { taskId: string; entry: TaskHistoryEntry; onDone: (saved: boolean) => void }) {
  const toast = useToast();
  const [body, setBody] = useState(entry.body);
  const [kind, setKind] = useState(entry.kind as UserHistoryKind);
  const [saving, setSaving] = useState(false);

  async function save() {
    const text = body.trim();
    if (!text || saving) return;
    // Only what changed, so an edit made elsewhere to the other field survives.
    const patch = { ...(text !== entry.body ? { body: text } : {}), ...(kind !== entry.kind ? { kind } : {}) };
    if (!Object.keys(patch).length) return onDone(false);
    setSaving(true);
    try {
      await api.updateHistory(taskId, entry.id, patch);
      onDone(true);
    } catch (e) {
      toast((e as Error).message, "error");
      setSaving(false);
    }
  }

  return (
    <div
      className="space-y-2 rounded-lg border border-cyan/30 bg-surface-2/60 p-2.5"
      onKeyDown={(e) => {
        submitKey(e, save);
        if (e.key === "Escape" && !isComposing(e)) {
          e.stopPropagation();
          onDone(false);
        }
      }}
    >
      <KindPicker value={kind} onChange={setKind} />
      <textarea autoFocus className="field min-h-16 resize-y" aria-label="Edit history entry" maxLength={MAX_HISTORY_BODY} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex justify-end gap-2">
        <button className="btn-ghost py-1 text-[12px]" onClick={() => onDone(false)}>
          Cancel
        </button>
        <button className="btn-accent py-1 text-[12px]" disabled={!body.trim() || saving} onClick={save}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
