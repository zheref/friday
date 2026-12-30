"use client";

import { Inbox, type LucideIcon } from "lucide-react";
import { createContext, useCallback, useContext, useState, useSyncExternalStore } from "react";

import { deadlineLabel } from "@/lib/dates";
import { taskProgress } from "@/lib/subtasks";
import { TASK_STATUS_INFO, TASK_STATUS_LABEL } from "@/lib/task-status.mjs";
import { todayClock } from "@/lib/today";
import type { Assignee, AssigneeKind, Subtask, TaskPriority, TaskStatus } from "@/lib/storage/types";

import { Glyph, PRIORITY_ICON } from "./icons";

export { TASK_STATUS_LABEL };

const STATUS_TONE = Object.fromEntries(TASK_STATUS_INFO.map((s) => [s.id, s.tone])) as Record<TaskStatus, string>;

/** In lists: the status in words while a task is being worked on (elsewhere the icon is enough). */
export function StatusWord({ status }: { status: TaskStatus }) {
  if (status !== "ongoing" && status !== "reviewing" && status !== "testing") return null;
  return <span className={`shrink-0 text-[11px] ${STATUS_TONE[status]}`}>{TASK_STATUS_LABEL[status]}</span>;
}

/** How far along a task is: its subtasks ("3/5"), or 0% / 100% without any. Every task shows one. */
export function TaskProgress({ task, className = "" }: { task: { status: TaskStatus; subtasks: readonly Pick<Subtask, "done">[] }; className?: string }) {
  const { total, percent, label } = taskProgress(task);
  const what = total ? `${label} subtasks done` : `${label} done`;
  return (
    <span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Progress" aria-valuetext={what} title={what} className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-line">
        <span className={`block h-full rounded-full transition-[width] ${percent === 100 ? "bg-ok" : "bg-cyan"}`} style={{ width: `${percent}%` }} />
      </span>
      <span className="shrink-0 font-mono text-[10px] text-muted">{label}</span>
    </span>
  );
}

const PRIORITY_STYLE: Record<TaskPriority, string> = {
  urgent: "border-amber/50 bg-amber/15 text-amber",
  high: "border-amber/30 text-amber/90",
  medium: "border-line text-ink-2",
  low: "border-line text-muted",
};

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center gap-0.5 rounded border py-px pl-1 pr-1.5 font-mono text-[10px] uppercase tracking-wider ${PRIORITY_STYLE[priority]}`}>
      <Glyph icon={PRIORITY_ICON[priority]} />
      <span className="min-w-0 truncate">{priority}</span>
    </span>
  );
}

export function Empty({ children, icon = Inbox }: { children: React.ReactNode; icon?: LucideIcon }) {
  return (
    <div className="rounded-lg border border-dashed border-line px-6 py-10 text-center text-sm text-muted">
      <Glyph icon={icon} md className="mx-auto mb-2 opacity-70" />
      {children}
    </div>
  );
}

/** The local calendar day, kept current across midnight (lib/today.ts): re-renders when it changes. */
export function useToday(): string {
  return useSyncExternalStore(todayClock.subscribe, todayClock.get, todayClock.get);
}

/** Deadline label relative to the user's local today (shared logic: lib/dates.ts). */
export function deadlineInfo(deadline: string | null): { text: string; tone: string } | null {
  return deadlineLabel(deadline, todayClock.get()); // the shared day (callers re-render via useToday)
}

const ASSIGNEE_TONE: Record<AssigneeKind, string> = { agent: "text-cyan/80", self: "text-amber/80", person: "text-ink-2" };

/** Short labels keep their width, so a long neighbour is the one that gives way. */
export const isShortLabel = (s: string) => s.length <= 10;

export function Assignees({ assignees, max = 3 }: { assignees: Assignee[]; max?: number }) {
  if (!assignees.length) return null;
  const extra = assignees.length - max;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden">
      {assignees.slice(0, max).map((a) => (
        <span key={`${a.kind}:${a.name}`} className={`min-w-0 max-w-full truncate text-[11px] ${isShortLabel(a.name) ? "shrink-0" : ""} ${ASSIGNEE_TONE[a.kind]}`} title={`${a.kind}: ${a.name}`}>
          @{a.name}
        </span>
      ))}
      {extra > 0 && <span className="shrink-0 text-[11px] text-muted">+{extra}</span>}
    </span>
  );
}

// ---- toasts -----------------------------------------------------------------

type Toast = { id: number; text: string; tone: "ok" | "error" };
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2600);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-md border px-3.5 py-2 text-sm shadow-xl backdrop-blur ${
              t.tone === "ok" ? "border-cyan/30 bg-surface/95 text-ink" : "border-danger/40 bg-surface/95 text-danger"
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
