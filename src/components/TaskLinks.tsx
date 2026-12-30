"use client";

import { Bot, GitPullRequest, Plus, Tag, Terminal, Timer, X } from "lucide-react";
import { useState } from "react";

import { api } from "@/lib/client";
import { clearSent } from "@/lib/draft";
import { EXTERNAL_LINK, isExternalUrl, MAX_SESSION_LABEL, MAX_URL, urlHost } from "@/lib/external-url";
import { MAX_PR_TITLE, parsePrUrl, PR_PROVIDER_LABEL } from "@/lib/prs";
import type { Task, TaskPr, TaskSession } from "@/lib/storage/types";
import { formatEstimate } from "@/lib/task-fields";

import { Glyph } from "./icons";
import { isShortLabel, useToast } from "./ui";

// ---- on cards (which are buttons: no links inside) --------------------------------

const CHIP = "inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden rounded border border-line px-1.5 py-px text-[10px]";

const describePr = (p: TaskPr) => `${PR_PROVIDER_LABEL[p.provider]} ${p.key} · ${urlHost(p.url)}${p.title ? ` — ${p.title}` : ""}`;

/** Compact pull request badges: the first one, then a count. */
export function PrChips({ prs, max = 1 }: { prs: TaskPr[]; max?: number }) {
  if (!prs.length) return null;
  const extra = prs.length - max;
  return (
    <span data-pr-chips className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden">
      {prs.slice(0, max).map((p) => (
        <span key={p.id} title={describePr(p)} className={`${CHIP} bg-surface-3/60 font-mono text-ink-2`}>
          <Glyph icon={GitPullRequest} className="text-ok" />
          <span className="min-w-0 max-w-full truncate">{p.key}</span>
        </span>
      ))}
      {extra > 0 && <span className="shrink-0 text-[10px] text-muted">+{extra}</span>}
    </span>
  );
}

/** Category, effort and estimate, agent, and how many AI sessions: only what is set. */
export function PlanningChips({ task }: { task: Pick<Task, "category" | "effort" | "estimateMinutes" | "agent" | "sessions"> }) {
  const size = [task.effort, formatEstimate(task.estimateMinutes)].filter(Boolean).join(" · ");
  const n = task.sessions.length;
  return (
    <>
      {task.category && (
        <span title={`Category: ${task.category}`} className={`${CHIP} text-iris ${isShortLabel(task.category) ? "shrink-0" : ""}`}>
          <Glyph icon={Tag} />
          <span className="min-w-0 max-w-full truncate">{task.category}</span>
        </span>
      )}
      {size && (
        <span title="Effort · estimate" className={`${CHIP} shrink-0 font-mono text-ink-2`}>
          <Glyph icon={Timer} className="text-muted" />
          <span className="min-w-0 max-w-full truncate">{size}</span>
        </span>
      )}
      {task.agent && (
        <span title={`Agent: ${task.agent}`} className={`${CHIP} text-cyan/80 ${isShortLabel(task.agent) ? "shrink-0" : ""}`}>
          <Glyph icon={Bot} />
          <span className="min-w-0 max-w-full truncate">{task.agent}</span>
        </span>
      )}
      {n > 0 && (
        <span title={`${n} AI session${n === 1 ? "" : "s"}`} className={`${CHIP} shrink-0 font-mono text-muted`}>
          <Glyph icon={Terminal} />
          <span className="min-w-0 max-w-full truncate">{n}</span>
        </span>
      )}
    </>
  );
}

// ---- in the task panel --------------------------------------------------------------

interface Row {
  id: string;
  url: string;
  /** Short name of the link, and what stands beside it. */
  name: string;
  detail: string | null;
  mono: boolean;
}

interface EditorProps {
  label: string;
  empty: string;
  icon: typeof Terminal;
  rows: Row[];
  urlLabel: string;
  textLabel: string;
  maxText: number;
  /** A preview of the link being added, once its URL is valid. */
  preview?: (url: string) => string | null;
  onAdd: (url: string, text: string | undefined) => Promise<unknown>;
  onRemove: (id: string) => Promise<unknown>;
  onChanged: () => void;
}

/** A task's links of one kind: chips that open them, and one row to add another. */
function LinkEditor({ label, empty, icon, rows, urlLabel, textLabel, maxText, preview, onAdd, onRemove, onChanged }: EditorProps) {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const link = url.trim();
  const valid = isExternalUrl(link);

  async function run(job: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await job();
      toast(done);
      onChanged();
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add() {
    if (!link || busy) return;
    if (!valid) return toast("Paste a full http(s) URL", "error");
    if (await run(() => onAdd(link, text.trim() || undefined), "Link added")) (setUrl(clearSent(url)), setText(clearSent(text))); // not a link typed meanwhile
  }
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void add();
  };

  return (
    <div className="space-y-1.5">
      <span className="label">{label}</span>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {rows.map((r) => (
          <span key={r.id} title={r.url} className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden rounded-full border border-line bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
            <a href={r.url} {...EXTERNAL_LINK} className="inline-flex min-w-0 items-center gap-1.5 overflow-hidden text-ink hover:text-cyan">
              <Glyph icon={icon} />
              <span className={`min-w-0 truncate ${r.mono ? "font-mono" : ""}`}>{r.name}</span>
              {r.detail && <span className="min-w-0 truncate text-muted">{r.detail}</span>}
            </a>
            <button className="shrink-0 rounded-full p-0.5 text-muted hover:text-danger" aria-label={`Remove ${r.name}`} disabled={busy} onClick={() => run(() => onRemove(r.id), "Link removed")}>
              <Glyph icon={X} />
            </button>
          </span>
        ))}
        {!rows.length && <span className="text-xs text-muted">{empty}</span>}
      </div>
      <div className="flex gap-2">
        <input className="field min-w-0 flex-[3]" type="url" placeholder={urlLabel} aria-label={urlLabel} maxLength={MAX_URL} value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={onEnter} />
        <input className="field min-w-0 flex-[2]" placeholder={`${textLabel} (optional)`} aria-label={textLabel} maxLength={maxText} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} />
        <button className="btn shrink-0" onClick={add} disabled={!link || busy}>
          <Glyph icon={Plus} /> Add
        </button>
      </div>
      {valid && preview?.(link) && <p className="truncate text-[11px] text-muted">{preview(link)}</p>}
    </div>
  );
}

const sessionRow = (s: TaskSession): Row => ({ id: s.id, url: s.url, name: s.label ?? urlHost(s.url), detail: s.label ? urlHost(s.url) : null, mono: false });
const prRow = (p: TaskPr): Row => ({ id: p.id, url: p.url, name: p.key, detail: p.title ?? urlHost(p.url), mono: true });

export function SessionEditor({ task, onChanged }: { task: Task; onChanged: () => void }) {
  return (
    <LinkEditor
      label="AI sessions"
      empty="No linked sessions"
      icon={Terminal}
      rows={task.sessions.map(sessionRow)}
      urlLabel="Session URL"
      textLabel="Session label"
      maxText={MAX_SESSION_LABEL}
      onAdd={(url, label) => api.addSession(task.id, { url, label })}
      onRemove={(id) => api.removeSession(task.id, id)}
      onChanged={onChanged}
    />
  );
}

export function PrEditor({ task, onChanged }: { task: Task; onChanged: () => void }) {
  return (
    <LinkEditor
      label="Pull requests"
      empty="No linked pull requests"
      icon={GitPullRequest}
      rows={task.prs.map(prRow)}
      urlLabel="Pull request URL"
      textLabel="Pull request title"
      maxText={MAX_PR_TITLE}
      preview={(url) => {
        const p = parsePrUrl(url);
        return p && `${PR_PROVIDER_LABEL[p.provider]} · ${p.key}`;
      }}
      onAdd={(url, title) => api.addPr(task.id, { url, title })}
      onRemove={(id) => api.removePr(task.id, id)}
      onChanged={onChanged}
    />
  );
}
