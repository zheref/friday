"use client";

import { createContext, useCallback, useContext, useState, useSyncExternalStore } from "react";

import { deadlineLabel } from "@/lib/dates";
import { todayClock } from "@/lib/today";
import type { Assignee, AssigneeKind, ProjectStatus, TaskPriority, TaskStatus } from "@/lib/storage/types";

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

const STATUS_COLOR: Record<TaskStatus | ProjectStatus, string> = {
  todo: "bg-muted",
  in_progress: "bg-cyan shadow-[0_0_8px_rgb(34_211_238/0.6)]",
  blocked: "bg-danger",
  done: "bg-ok",
  cancelled: "bg-line-strong",
  active: "bg-cyan shadow-[0_0_8px_rgb(34_211_238/0.6)]",
  paused: "bg-amber",
  completed: "bg-ok",
  archived: "bg-line-strong",
};

export function Dot({ status }: { status: TaskStatus | ProjectStatus }) {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${STATUS_COLOR[status]}`} />;
}

const PRIORITY_STYLE: Record<TaskPriority, string> = {
  urgent: "border-amber/50 bg-amber/15 text-amber",
  high: "border-amber/30 text-amber/90",
  medium: "border-line text-ink-2",
  low: "border-line text-muted",
};

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <span className={`rounded border px-1.5 py-px font-mono text-[10px] uppercase tracking-wider ${PRIORITY_STYLE[priority]}`}>
      {priority}
    </span>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line px-6 py-10 text-center text-sm text-muted">{children}</div>;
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

export function Assignees({ assignees, max = 3 }: { assignees: Assignee[]; max?: number }) {
  if (!assignees.length) return null;
  const extra = assignees.length - max;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {assignees.slice(0, max).map((a) => (
        <span key={`${a.kind}:${a.name}`} className={`truncate text-[11px] ${ASSIGNEE_TONE[a.kind]}`} title={`${a.kind}: ${a.name}`}>
          @{a.name}
        </span>
      ))}
      {extra > 0 && <span className="text-[11px] text-muted">+{extra}</span>}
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
