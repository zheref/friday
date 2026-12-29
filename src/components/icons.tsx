"use client";

// One place for Friday's glyphs: which icon means what, at one size and stroke, so the sidebar,
// board, lists and panel never disagree. Decorative by default (the text beside it says the same).
import {
  ArrowDown,
  ChevronsUp,
  ChevronUp,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Crosshair,
  Equal,
  FlaskConical,
  Folder,
  FolderArchive,
  FolderCheck,
  FolderOpen,
  type LucideIcon,
  type LucideProps,
  MessageSquare,
  OctagonAlert,
  ScanEye,
  Scale,
  StickyNote,
  TrendingUp,
  Zap,
} from "lucide-react";

import type { HistoryKind, ProjectStatus, TaskPriority, TaskStatus, TicketProvider } from "@/lib/storage/types";
import { TASK_STATUS_INFO, type TaskStatusGlyph } from "@/lib/task-status.mjs";

export const ICON_SM = "w-3.5 h-3.5 shrink-0";
export const ICON_MD = "w-4 h-4 shrink-0";

/** A lucide icon in Friday's size and stroke. */
export function Glyph({ icon: Icon, className = "", md = false, ...rest }: { icon: LucideIcon; md?: boolean } & Omit<LucideProps, "ref" | "size">) {
  return <Icon aria-hidden strokeWidth={1.75} className={`${md ? ICON_MD : ICON_SM} ${className}`} {...rest} />;
}

const STATUS_GLYPH: Record<TaskStatusGlyph, LucideIcon> = { CircleDashed, Circle, CircleDot, ScanEye, FlaskConical, CircleCheck };
const TASK_ICON = Object.fromEntries(TASK_STATUS_INFO.map((s) => [s.id, { icon: STATUS_GLYPH[s.glyph], tone: s.tone }])) as Record<TaskStatus, { icon: LucideIcon; tone: string }>;
export function TaskStatusIcon({ status, md }: { status: TaskStatus; md?: boolean }) {
  const { icon, tone } = TASK_ICON[status];
  return <Glyph icon={icon} md={md} className={tone} />;
}

const PROJECT_ICON: Record<ProjectStatus, { icon: LucideIcon; tone: string }> = {
  active: { icon: FolderOpen, tone: "text-cyan" },
  paused: { icon: Folder, tone: "text-amber" },
  completed: { icon: FolderCheck, tone: "text-ok" },
  archived: { icon: FolderArchive, tone: "text-muted" },
};
export function ProjectStatusIcon({ status }: { status: ProjectStatus }) {
  const { icon, tone } = PROJECT_ICON[status];
  return <Glyph icon={icon} className={tone} />;
}

export const PRIORITY_ICON: Record<TaskPriority, LucideIcon> = { urgent: ChevronsUp, high: ChevronUp, medium: Equal, low: ArrowDown };

export const HISTORY_ICON: Record<HistoryKind, { icon: LucideIcon; tone: string }> = {
  comment: { icon: MessageSquare, tone: "border-line text-ink-2" },
  update: { icon: TrendingUp, tone: "border-cyan/30 text-cyan" },
  blocker: { icon: OctagonAlert, tone: "border-danger/40 text-danger" },
  scope: { icon: Crosshair, tone: "border-amber/40 text-amber" },
  decision: { icon: Scale, tone: "border-ok/30 text-ok" },
  note: { icon: StickyNote, tone: "border-line-strong text-ink-2" },
  event: { icon: Zap, tone: "border-line text-muted" },
};

/** lucide has no brand marks, so the two ticket providers are drawn here. */
export function ProviderIcon({ provider, className = "" }: { provider: TicketProvider; className?: string }) {
  if (provider === "github") {
    return (
      <svg aria-hidden data-provider="github" viewBox="0 0 16 16" fill="currentColor" className={`${ICON_SM} ${className}`}>
        <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.23 1.88.87 2.34.67.07-.52.28-.88.5-1.08-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.01.08-2.11 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.03 2.2-.82 2.2-.82.44 1.1.16 1.91.08 2.11.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
      </svg>
    );
  }
  return (
    <svg aria-hidden data-provider="jira" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" className={`${ICON_SM} ${className}`}>
      <path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" />
      <path d="M8 5.5 10.5 8 8 10.5 5.5 8Z" fill="currentColor" />
    </svg>
  );
}
