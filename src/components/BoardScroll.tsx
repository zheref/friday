"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { dragTo, maxScroll, overflows, type ScrollBox, thumb, wheelStep } from "@/lib/board-scroll";

import { Glyph } from "./icons";

const boxOf = (el: HTMLElement): ScrollBox => ({ scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });

/** Whether the page around the board has anything to scroll up and down. */
function scrollsVertically(el: HTMLElement): boolean {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return true;
  }
  return false;
}

/**
 * The board's sideways scrollbar, drawn here: the system's sits under the tallest column, usually
 * below the fold, and macOS hides it. This one sticks to the bottom of the window while any of the
 * board is on screen, and only exists while columns don't fit.
 */
export function BoardScroll({ board }: { board: RefObject<HTMLElement | null> }) {
  const [box, setBox] = useState<ScrollBox | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number } | null>(null);

  useEffect(() => {
    const el = board.current;
    if (!el) return;
    const measure = () => setBox(boxOf(el));
    const onWheel = (e: WheelEvent) => {
      const step = wheelStep(e, boxOf(el), !rail.current?.contains(e.target as Node) && scrollsVertically(el));
      if (!step) return;
      e.preventDefault(); // hence a listener of our own: React's wheel listeners are passive
      el.scrollLeft += step;
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    const area = el.parentElement!; // the board and this rail
    el.addEventListener("scroll", measure, { passive: true });
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      resized.disconnect();
      el.removeEventListener("scroll", measure);
      area.removeEventListener("wheel", onWheel);
    };
  }, [board]);

  if (!box || !overflows(box)) return null;
  const { left, width } = thumb(box);
  const page = (dir: -1 | 1) =>
    board.current?.scrollBy({ left: dir * Math.max(220, box.clientWidth * 0.7), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const arrow = (dir: -1 | 1, disabled: boolean) => (
    <button type="button" className="btn-ghost shrink-0 px-1 py-0.5 disabled:opacity-30" disabled={disabled} onClick={() => page(dir)} aria-label={`Scroll the board ${dir < 0 ? "left" : "right"}`}>
      <Glyph icon={dir < 0 ? ChevronLeft : ChevronRight} md />
    </button>
  );
  return (
    <div ref={rail} data-board-scroll className="sticky bottom-0 z-10 mt-2 flex items-center gap-1.5 rounded-lg border border-line-strong bg-surface/95 px-1 py-0.5 shadow-lg backdrop-blur">
      {arrow(-1, box.scrollLeft <= 1)}
      {/* For the pointer; the keyboard has the buttons, and arrow keys on the cards. */}
      <div
        ref={track}
        aria-hidden
        className="relative h-2.5 min-w-0 flex-1 cursor-pointer touch-none rounded-full bg-surface-3"
        onPointerDown={(e) => {
          const el = board.current;
          if (e.button !== 0 || !el) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          // On the track beside the thumb: bring the thumb under the pointer, then drag it.
          if (e.target === e.currentTarget) {
            const r = e.currentTarget.getBoundingClientRect();
            el.scrollLeft = dragTo(box, 0, e.clientX - r.left - (r.width * width) / 2, r.width);
          }
          drag.current = { x: e.clientX, from: el.scrollLeft };
        }}
        onPointerMove={(e) => {
          if (drag.current && board.current) board.current.scrollLeft = dragTo(box, drag.current.from, e.clientX - drag.current.x, e.currentTarget.clientWidth);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <div className="absolute inset-y-0 cursor-grab rounded-full bg-muted hover:bg-ink-2 active:cursor-grabbing" style={{ left: `${left * 100}%`, width: `${width * 100}%` }} />
      </div>
      {arrow(1, box.scrollLeft >= maxScroll(box) - 1)}
    </div>
  );
}
