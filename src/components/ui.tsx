"use client";

import { createContext, useCallback, useContext, useState } from "react";

import type { ProjectStatus, TaskPriority, TaskStatus } from "@/lib/storage/types";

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

export function deadlineInfo(deadline: string | null): { text: string; tone: string } | null {
  if (!deadline) return null;
  // Whole calendar days between today and the deadline's date (local time).
  const [y, m, dd] = deadline.slice(0, 10).split("-").map(Number);
  const today = new Date();
  const days = Math.round((Date.UTC(y, m - 1, dd) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
  const text = deadline.slice(0, 10);
  if (days < 0) return { text: `${text} · overdue`, tone: "text-danger" };
  if (days <= 2) return { text: `${text} · ${days === 0 ? "today" : `${days}d`}`, tone: "text-amber" };
  return { text, tone: "text-muted" };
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
