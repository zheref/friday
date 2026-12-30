"use client";

import { useEffect, useRef, useState } from "react";

import { adjacentColumn, BOARD_COLUMNS, type BoardColumn, groupForBoard, isMove } from "@/lib/board";
import { edgeStep } from "@/lib/board-scroll";
import { deadlineLabel } from "@/lib/dates";
import type { Task } from "@/lib/storage/types";
import { progressText } from "@/lib/subtasks";
import { isFinished, TASK_STATUS_INFO } from "@/lib/task-status.mjs";

import { BoardScroll } from "./BoardScroll";
import { TaskStatusIcon } from "./icons";
import { PlanningChips, PrChips } from "./TaskLinks";
import { TicketChips } from "./Tickets";
import { Assignees, PriorityBadge, TASK_STATUS_LABEL, TaskProgress, useToday } from "./ui";

const DRAG_TYPE = "application/x-friday-task";

interface Props {
  tasks: Task[];
  onMove: (task: Task, to: BoardColumn) => void;
  onOpen: (task: Task) => void;
}

/**
 * One column per status, always all six; the board scrolls sideways when they don't fit. Drag a card
 * to change its status, or use the keyboard: arrows move focus, Shift+←/→ (or 1–6) move the focused card, Enter opens it.
 */
export function Board({ tasks, onMove, onOpen }: Props) {
  const cols = groupForBoard(tasks);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<BoardColumn | null>(null);
  const [announce, setAnnounce] = useState("");
  const refocus = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const today = useToday();

  // A moved card remounts in its new column; put focus back on it.
  useEffect(() => {
    if (!refocus.current) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(refocus.current)}"]`);
    if (el) {
      el.focus();
      refocus.current = null;
    }
  });

  function move(task: Task, to: BoardColumn, viaKeyboard: boolean) {
    if (!isMove(task, to)) return;
    if (viaKeyboard) refocus.current = task.id;
    setAnnounce(`Moved “${task.title}” to ${TASK_STATUS_LABEL[to]}`);
    onMove(task, to);
  }

  function focusCard(col: number, row: number) {
    const c = BOARD_COLUMNS[Math.max(0, Math.min(col, BOARD_COLUMNS.length - 1))];
    const cards = root.current?.querySelectorAll<HTMLElement>(`[data-column="${c}"] [data-task-id]`);
    if (!cards?.length) return false;
    cards[Math.max(0, Math.min(row, cards.length - 1))].focus();
    return true;
  }

  function onCardKey(e: React.KeyboardEvent, task: Task, col: number, row: number) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    let handled = true;
    if (dir && e.shiftKey) {
      const to = adjacentColumn(task.status, dir);
      if (to) move(task, to, true);
    } else if (dir) {
      // Skip empty columns when moving focus sideways.
      for (let c = col + dir; c >= 0 && c < BOARD_COLUMNS.length; c += dir) if (focusCard(c, row)) break;
    } else if (e.key === "ArrowDown" || e.key === "j") focusCard(col, row + 1);
    else if (e.key === "ArrowUp" || e.key === "k") focusCard(col, row - 1);
    else if (/^[1-6]$/.test(e.key)) move(task, BOARD_COLUMNS[Number(e.key) - 1], true);
    else if (e.key === "Enter" || e.key === " ") onOpen(task);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function drop(e: React.DragEvent, to: BoardColumn) {
    e.preventDefault();
    setOver(null);
    setDragId(null);
    const id = e.dataTransfer.getData(DRAG_TYPE);
    const task = tasks.find((t) => t.id === id);
    if (task) move(task, to, false);
  }

  /** A card held near a side edge brings the columns beyond it into view. */
  function scrollAtEdge(e: React.DragEvent<HTMLElement>) {
    if (!dragId) return;
    const { left, right } = e.currentTarget.getBoundingClientRect();
    e.currentTarget.scrollLeft += edgeStep(e.clientX, left, right);
  }

  return (
    <div className="min-w-0">
    <div
      ref={root}
      data-board
      // overscroll: swiping past the first column must not leave the page.
      className="relative grid auto-cols-[minmax(13rem,1fr)] grid-flow-col gap-3 overflow-x-auto overscroll-x-contain"
      aria-describedby="board-help"
      onDragOver={scrollAtEdge}
    >
      <p id="board-help" className="sr-only">
        Arrow keys move between cards. Shift plus left or right arrow, or keys 1 to 6, move the focused card to another column. Enter opens it.
      </p>
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>
      {BOARD_COLUMNS.map((col, ci) => (
        <section
          key={col}
          data-column={col}
          aria-label={`${TASK_STATUS_LABEL[col]} · ${cols[col].length}`}
          onDragOver={(e) => {
            if (!dragId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== col) setOver(col);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === col ? null : o));
          }}
          onDrop={(e) => drop(e, col)}
          className={`flex min-h-48 min-w-0 flex-col rounded-xl border p-2 transition-colors ${
            over === col ? "border-cyan/50 bg-cyan/5" : "border-line bg-surface/40"
          }`}
        >
          <header className="flex min-w-0 items-center gap-2 overflow-hidden px-1.5 pb-2 pt-1">
            <TaskStatusIcon status={col} />
            <h3 title={TASK_STATUS_INFO[ci].description} className="min-w-0 truncate text-[12px] font-medium text-ink-2">{TASK_STATUS_LABEL[col]}</h3>
            <span className="font-mono text-[10px] text-muted">{cols[col].length || ""}</span>
            <span className="kbd ml-auto opacity-60">{ci + 1}</span>
          </header>
          <ul className="flex min-w-0 flex-1 flex-col gap-1.5">
            {cols[col].map((t, ri) => {
              const dl = deadlineLabel(t.deadline, today);
              const finished = isFinished(t.status);
              return (
                <li key={t.id} className="min-w-0">
                  <div
                    role="button"
                    tabIndex={0}
                    draggable
                    data-task-id={t.id}
                    aria-roledescription="draggable task"
                    aria-label={`${t.title}, ${TASK_STATUS_LABEL[t.status]}, ${t.priority} priority, ${progressText(t)}`}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_TYPE, t.id);
                      e.dataTransfer.setData("text/plain", t.title);
                      e.dataTransfer.effectAllowed = "move";
                      setDragId(t.id);
                    }}
                    onDragEnd={() => (setDragId(null), setOver(null))}
                    onClick={() => onOpen(t)}
                    onKeyDown={(e) => onCardKey(e, t, ci, ri)}
                    className={`group min-w-0 cursor-grab overflow-hidden rounded-lg border border-line bg-surface-2/80 px-3 py-2 text-left outline-none transition-[border-color,opacity] hover:border-line-strong focus-visible:border-cyan/60 active:cursor-grabbing ${
                      dragId === t.id ? "drag-ghost" : ""
                    }`}
                  >
                    <p title={t.title} className={`line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] text-[13px] leading-snug ${finished ? "text-muted line-through" : "text-ink"}`}>
                      {t.title}
                    </p>
                    <TaskProgress task={t} className="mt-1.5" />
                    <div className="mt-1.5 flex min-w-0 flex-wrap items-center overflow-hidden gap-x-2 gap-y-1">
                      <PriorityBadge priority={t.priority} />
                      {dl && !finished && <span className={`min-w-0 max-w-full truncate font-mono text-[10px] ${dl.tone}`}>{dl.text}</span>}
                      <PlanningChips task={t} />
                      <TicketChips tickets={t.tickets} max={2} />
                      <PrChips prs={t.prs} />
                      <Assignees assignees={t.assignees} max={2} />
                    </div>
                  </div>
                </li>
              );
            })}
            {!cols[col].length && (
              <li className="grid flex-1 place-items-center rounded-lg border border-dashed border-line/70 px-2 py-6 text-center text-[11px] text-muted">
                {dragId ? "Drop here" : "Empty"}
              </li>
            )}
          </ul>
        </section>
      ))}
    </div>
    <BoardScroll board={root} />
    </div>
  );
}
