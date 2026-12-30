"use client";

import { Plus, X } from "lucide-react";
import { useState } from "react";

import { api } from "@/lib/client";
import { clearSent } from "@/lib/draft";
import { EXTERNAL_LINK } from "@/lib/external-url";
import type { Task, TaskTicket } from "@/lib/storage/types";
import { MAX_TICKET_TITLE, parseTicketReference, TICKET_HINT } from "@/lib/tickets";

import { Glyph, ProviderIcon } from "./icons";
import { isShortLabel, useToast } from "./ui";

const describe = (t: TaskTicket) => `${t.provider === "jira" ? "Jira" : "GitHub"} ${t.key}${t.title ? ` — ${t.title}` : ""}`;

/** Compact, read-only ticket chips for cards and rows (which are buttons: no links inside). */
export function TicketChips({ tickets, max = 2 }: { tickets: TaskTicket[]; max?: number }) {
  if (!tickets.length) return null;
  const extra = tickets.length - max;
  return (
    <span data-ticket-chips className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden">
      {tickets.slice(0, max).map((t) => (
        <span
          key={t.id}
          title={describe(t)}
          className={`inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden rounded border border-line bg-surface-3/60 px-1.5 py-px font-mono text-[10px] text-ink-2 ${isShortLabel(t.key) ? "shrink-0" : ""}`}
        >
          <ProviderIcon provider={t.provider} className="text-muted" />
          <span className="min-w-0 max-w-full truncate">{t.key}</span>
        </span>
      ))}
      {extra > 0 && <span className="shrink-0 text-[10px] text-muted">+{extra}</span>}
    </span>
  );
}

/** The panel's ticket links: chips that open the ticket, and one box to paste a key or URL into. */
export function TicketEditor({ task, onChanged }: { task: Task; onChanged: () => void }) {
  const toast = useToast();
  const [input, setInput] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const ref = parseTicketReference(input);

  async function run(what: string, job: () => Promise<unknown>, done: string) {
    setBusy(what);
    try {
      await job();
      toast(done);
      onChanged();
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    if (!input.trim() || busy) return;
    if (!ref) return toast(`Paste ${TICKET_HINT}`, "error");
    if (await run("add", () => api.addTicket(task.id, { input: input.trim(), title: title.trim() || undefined }), `${ref.key} linked`)) {
      setInput(clearSent(input)); // not a ticket typed meanwhile
      setTitle(clearSent(title));
    }
  }
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void add();
  };

  return (
    <div className="space-y-1.5">
      <span className="label">Tickets</span>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {task.tickets.map((t) => {
          const chip = (
            <>
              <ProviderIcon provider={t.provider} />
              <span className="shrink-0 font-mono">{t.key.length > 40 ? `${t.key.slice(0, 39)}…` : t.key}</span>
              {t.title && <span className="min-w-0 truncate text-muted">{t.title}</span>}
            </>
          );
          return (
            <span key={t.id} title={describe(t)} className="inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden rounded-full border border-line bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
              {t.url ? (
                <a href={t.url} {...EXTERNAL_LINK} className="inline-flex min-w-0 items-center gap-1.5 text-ink hover:text-cyan">
                  {chip}
                </a>
              ) : (
                <span className="inline-flex min-w-0 items-center gap-1.5 text-ink">{chip}</span>
              )}
              <button
                className="shrink-0 rounded-full p-0.5 text-muted hover:text-danger"
                aria-label={`Unlink ${t.key}`}
                disabled={busy !== null}
                onClick={() => run(t.id, () => api.removeTicket(task.id, t.id), `${t.key} unlinked`)}
              >
                <Glyph icon={X} />
              </button>
            </span>
          );
        })}
        {!task.tickets.length && <span className="text-xs text-muted">No linked tickets</span>}
      </div>
      <div className="flex gap-2">
        <input
          className="field min-w-0 flex-[3]"
          placeholder="ABC-123, owner/repo#45 or a ticket URL"
          aria-label="Ticket key or URL"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onEnter}
        />
        <input
          className="field min-w-0 flex-[2]"
          placeholder="Title (optional)"
          aria-label="Ticket title"
          maxLength={MAX_TICKET_TITLE}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={onEnter}
        />
        <button className="btn shrink-0" onClick={add} disabled={!input.trim() || busy !== null}>
          {ref ? <ProviderIcon provider={ref.provider} /> : <Glyph icon={Plus} />} Add ticket
        </button>
      </div>
    </div>
  );
}
