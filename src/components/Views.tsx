"use client";

import { CalendarClock } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import {
  ASSIGNMENT_GROUPS,
  type AssignmentGroupKey,
  type AssignOption,
  assigneesForChoice,
  assignOptions,
  bucketRows,
  currentChoice,
  type DoneRows,
  groupByAssignee,
  hasAssignments,
  optionLabel,
  reassignLabel,
} from "@/lib/assignments";
import { DEADLINE_BUCKET_LABEL, DEADLINE_BUCKETS, type DeadlineBucket, deadlineDay, deadlineLabel, deadlineToCommit, groupByDeadline } from "@/lib/dates";
import type { TaskPatch } from "@/lib/board";
import { isFinished } from "@/lib/filters";
import type { Project, Task } from "@/lib/storage/types";

import { TicketChips } from "./Tickets";
import { Assignees, Empty, isShortLabel, PriorityBadge, TASK_STATUS_LABEL, useToday } from "./ui";

interface ViewProps {
  tasks: Task[];
  projects: Project[];
  owner: string;
  onPatch: (task: Task, patch: TaskPatch) => void;
  onOpen: (task: Task) => void;
}

const BUCKET_TONE: Record<DeadlineBucket, string> = {
  overdue: "text-danger",
  today: "text-amber",
  upcoming: "text-cyan",
  later: "text-ink-2",
  none: "text-muted",
};

/** One task: done toggle · title · project · inline control slot. */
function TaskLine({ task, projectName, onPatch, onOpen, children }: { task: Task; projectName?: string; onPatch: ViewProps["onPatch"]; onOpen: ViewProps["onOpen"]; children?: React.ReactNode }) {
  const finished = isFinished(task.status);
  return (
    <li className="group flex min-w-0 items-center gap-3 overflow-hidden rounded-lg border border-line bg-surface/60 px-3 py-2 transition-colors hover:border-line-strong">
      <input
        type="checkbox"
        className="size-3.5 shrink-0 cursor-pointer accent-cyan-400"
        checked={task.status === "done"}
        onChange={() => onPatch(task, { status: task.status === "done" ? "todo" : "done" })}
        aria-label={task.status === "done" ? `Reopen “${task.title}”` : `Mark “${task.title}” done`}
        title={TASK_STATUS_LABEL[task.status]}
      />
      <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(task)}>
        <span title={task.title} className={`line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] text-sm ${finished ? "text-muted line-through" : "text-ink"}`}>{task.title}</span>
        <span className="flex min-w-0 items-center gap-2 overflow-hidden text-[11px] text-muted">
          {projectName && <span className={`min-w-0 truncate ${isShortLabel(projectName) ? "shrink-0" : ""}`}>{projectName}</span>}
          {task.status === "in_progress" && <span className="shrink-0 text-cyan/80">in progress</span>}
          {task.status === "blocked" && <span className="shrink-0 text-danger">blocked</span>}
          <TicketChips tickets={task.tickets} max={1} />
        </span>
      </button>
      {children}
      <span className="shrink-0">
        <PriorityBadge priority={task.priority} />
      </span>
    </li>
  );
}

function SectionHead({ label, tone, count, extra }: { label: string; tone: string; count: number; extra?: React.ReactNode }) {
  return (
    <h3 className="mb-2 flex items-baseline gap-2 px-1">
      <span className={`text-[12px] font-semibold uppercase tracking-[0.14em] ${tone}`}>{label}</span>
      <span className="font-mono text-[11px] text-muted">{count}</span>
      {extra}
    </h3>
  );
}

// ---- Deadlines ------------------------------------------------------------------------

function DeadlineInput({ task, onPatch }: { task: Task; onPatch: ViewProps["onPatch"] }) {
  const day = deadlineDay(task.deadline) ?? "";
  const dl = deadlineLabel(task.deadline, useToday());
  // Typing a date fires a change per segment (month, day, year): each would PATCH and regroup
  // the row away from under the keyboard. The typed value stays here until Enter or blur; a
  // date picked from the calendar (a change not from a key) commits at once.
  const [typed, setTyped] = useState<string | null>(null);
  const fromKey = useRef(false);
  const commit = (v: string | null, cleared = false) => {
    setTyped(null);
    const next = deadlineToCommit(v, day, cleared);
    if (next !== undefined) onPatch(task, { deadline: next });
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      {dl && <span className={`hidden font-mono text-[10px] sm:inline ${dl.tone}`}>{dl.text.split(" · ")[1] ?? ""}</span>}
      <input
        type="date"
        value={typed ?? day}
        aria-label={`Deadline for “${task.title}”`}
        onKeyDown={(e) => {
          fromKey.current = true;
          if (e.key === "Enter") commit(e.currentTarget.value);
          else if (e.key === "Escape") setTyped(null);
        }}
        onKeyUp={() => (fromKey.current = false)}
        onChange={(e) => {
          if (fromKey.current) setTyped(e.target.value);
          else commit(e.target.value, true); // the calendar picker, or its clear button
        }}
        // An incomplete typed date reads "": leaving it reverts (× clears explicitly).
        onBlur={(e) => typed !== null && commit(e.currentTarget.value)}
        className="rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] text-ink-2 outline-none transition-colors [color-scheme:dark] hover:border-line focus:border-cyan/50 focus:bg-surface-3"
      />
      {day && (
        <button className="rounded px-1 text-[12px] text-muted opacity-0 hover:text-danger group-hover:opacity-100 focus:opacity-100" aria-label="Clear deadline" title="Clear deadline" onClick={() => onPatch(task, { deadline: null })}>
          ×
        </button>
      )}
    </span>
  );
}

export function DeadlinesView({ tasks, projects, onPatch, onOpen }: ViewProps) {
  const today = useToday();
  const groups = useMemo(() => groupByDeadline(tasks, today), [tasks, today]);
  const name = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const [showNone, setShowNone] = useState(true);
  if (!tasks.length) return <Empty icon={CalendarClock}>Nothing matches. Deadlines across every project show up here.</Empty>;
  return (
    <div className="space-y-6">
      {DEADLINE_BUCKETS.map((b) => {
        const list = groups[b];
        if (!list.length) return null;
        const collapsed = b === "none" && !showNone;
        return (
          <section key={b} aria-label={DEADLINE_BUCKET_LABEL[b]}>
            <SectionHead
              label={DEADLINE_BUCKET_LABEL[b]}
              tone={BUCKET_TONE[b]}
              count={list.length}
              extra={
                b === "none" && (
                  <button className="ml-auto text-[11px] text-muted hover:text-ink" onClick={() => setShowNone((s) => !s)}>
                    {showNone ? "hide" : "show"}
                  </button>
                )
              }
            />
            {!collapsed && (
              <ul className="space-y-1.5">
                {list.map((t) => (
                  <TaskLine key={t.id} task={t} projectName={name.get(t.projectId)} onPatch={onPatch} onOpen={onOpen}>
                    <span className="flex min-w-0 max-w-[30%] shrink-0">
                      <Assignees assignees={t.assignees} max={2} />
                    </span>
                    <DeadlineInput task={t} onPatch={onPatch} />
                  </TaskLine>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

// ---- Assignments ----------------------------------------------------------------------

const GROUP_LABEL = (owner: string): Record<AssignmentGroupKey, string> => ({
  self: owner === "You" ? "You" : `You · ${owner}`,
  agent: "AI agents",
  person: "People",
  unassigned: "Unassigned",
});
const GROUP_TONE: Record<AssignmentGroupKey, string> = { self: "text-amber", agent: "text-cyan", person: "text-ink-2", unassigned: "text-muted" };

/**
 * The reassign control. At rest a light button naming the current assignee; the <select> with
 * every assignee in the workspace mounts only once the user opens it (500 rows × 500 assignees
 * was 250k <option>s), and unmounts when it loses focus.
 */
function Reassign({ task, options, owner, onPatch }: { task: Task; options: AssignOption[]; owner: string; onPatch: ViewProps["onPatch"] }) {
  const [picking, setPicking] = useState(false);
  const cls = "max-w-36 shrink-0 cursor-pointer truncate rounded border border-transparent bg-transparent px-1 py-0.5 text-[11px] text-ink-2 outline-none transition-colors hover:border-line focus:border-cyan/50 focus:bg-surface-3";
  if (!picking) {
    return (
      <button type="button" aria-label={`Reassign “${task.title}”`} title="Reassign" onClick={() => setPicking(true)} className={`${cls} text-left`}>
        {reassignLabel(task, owner)} ▾
      </button>
    );
  }
  const value = currentChoice(task);
  return (
    <select
      value={value}
      aria-label={`Reassign “${task.title}”`}
      title="Reassign"
      ref={(el) => {
        if (!el || el === document.activeElement) return;
        el.focus();
        try {
          el.showPicker?.(); // still within the click's user activation
        } catch {
          /* not supported, or no activation: focused, arrow keys/space open it */
        }
      }}
      onBlur={() => setPicking(false)}
      onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setPicking(false))}
      onChange={(e) => {
        const next = assigneesForChoice(e.target.value, task, options);
        setPicking(false);
        if (next) onPatch(task, { assignees: next });
      }}
      className={cls}
    >
      {value === "" && <option value="">{task.assignees.length} assignees</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {optionLabel(o, owner)}
        </option>
      ))}
    </select>
  );
}

/** `allTasks` feeds the reassign picker, so a filtered view can still reassign to anyone. */
/**
 * `tasks` must include finished ones (see filters.withFinished) so open/done counts are true.
 * `doneRows` says how finished rows show (assignments.bucketRows); `includeCancelled` when the
 * user filtered for cancelled tasks (they are the results then, so they must appear).
 */
export function AssignmentsView({
  tasks,
  allTasks,
  projects,
  owner,
  onPatch,
  onOpen,
  doneRows = "folded",
  includeCancelled = false,
}: ViewProps & { allTasks: Task[]; doneRows?: DoneRows; includeCancelled?: boolean }) {
  const groups = useMemo(() => groupByAssignee(tasks, { includeCancelled }), [tasks, includeCancelled]);
  const doneWord = includeCancelled ? "finished" : "done";
  const options = useMemo(() => assignOptions(allTasks), [allTasks]);
  const name = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const [showDone, setShowDone] = useState<Record<string, boolean>>({});
  const label = GROUP_LABEL(owner);
  // Empty when nothing is RENDERED (e.g. only cancelled tasks, which this filter doesn't show).
  if (!hasAssignments(groups)) return <Empty>Nothing matches. Who’s doing what — you, your agents, your people — shows up here.</Empty>;
  return (
    <div className="space-y-7">
      {ASSIGNMENT_GROUPS.map((key) => {
        const g = groups.find((x) => x.key === key)!;
        if (!g.openCount && !g.doneCount) return null;
        return (
          <section key={key} aria-label={label[key]}>
            <SectionHead
              label={label[key]}
              tone={GROUP_TONE[key]}
              count={g.openCount}
              extra={
                <span className="text-[11px] text-muted">
                  open · <span className="text-ok/80">
                    {g.doneCount} {doneWord}
                  </span>
                </span>
              }
            />
            <div className="space-y-3">
              {g.buckets.map((b) => {
                const k = `${key}:${b.name}`;
                const { list, showingDone: done, canToggle } = bucketRows(b, doneRows, showDone[k]);
                return (
                  <div key={k}>
                    {(key === "agent" || key === "person") && (
                      <div className="mb-1 flex min-w-0 items-baseline gap-2 overflow-hidden px-1 text-[12px]">
                        <span className={`min-w-0 truncate ${key === "agent" ? "text-cyan/90" : "text-ink"}`}>@{b.name}</span>
                        <span className="shrink-0 font-mono text-[10px] text-muted">
                          {b.open.length} open · {b.done.length} {doneWord}
                        </span>
                      </div>
                    )}
                    {list.length ? (
                      <ul className="space-y-1.5">
                        {list.map((t) => (
                          <TaskLine key={`${k}:${t.id}`} task={t} projectName={name.get(t.projectId)} onPatch={onPatch} onOpen={onOpen}>
                            <Reassign task={t} options={options} owner={owner} onPatch={onPatch} />
                          </TaskLine>
                        ))}
                      </ul>
                    ) : (
                      <p className="px-1 text-[12px] text-muted">All done.</p>
                    )}
                    {canToggle && (
                      <button className="mt-1 px-1 text-[11px] text-muted hover:text-ink" onClick={() => setShowDone((s) => ({ ...s, [k]: !done }))}>
                        {done ? `hide ${doneWord}` : `show ${b.done.length} ${doneWord}`}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
