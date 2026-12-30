// The board's sideways scrolling, as numbers. Pure: Board.tsx reads the DOM and applies these.

export interface ScrollBox {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}

export const maxScroll = (b: ScrollBox) => Math.max(0, b.scrollWidth - b.clientWidth);
/** Fractional layouts can report a pixel of overflow that isn't there. */
export const overflows = (b: ScrollBox) => maxScroll(b) > 1;

/** The scrollbar's thumb, as fractions of its track. */
export function thumb(b: ScrollBox): { left: number; width: number } {
  const width = Math.min(1, Math.max(0.08, b.clientWidth / b.scrollWidth));
  const max = maxScroll(b);
  return { width, left: max ? (Math.min(max, Math.max(0, b.scrollLeft)) / max) * (1 - width) : 0 };
}

/** Where dragging the thumb by `dx` pixels on a track `track` wide puts the board. */
export function dragTo(b: ScrollBox, from: number, dx: number, track: number): number {
  const free = track * (1 - thumb(b).width);
  return free > 0 ? Math.min(maxScroll(b), Math.max(0, from + (dx / free) * maxScroll(b))) : from;
}

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
}

/**
 * How far a wheel turn moves the board sideways; 0 leaves the event to the browser. A sideways
 * gesture (trackpad) is the browser's. A plain mouse wheel only turns up and down: with Shift it
 * goes sideways, and without it too when there is nothing to scroll up and down (`vertical` false).
 */
export function wheelStep(e: WheelLike, b: ScrollBox, vertical: boolean): number {
  if (e.ctrlKey || !overflows(b) || !e.deltaY || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return 0;
  if (!e.shiftKey && vertical) return 0;
  const step = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? b.clientWidth : 1);
  const to = Math.min(maxScroll(b), Math.max(0, b.scrollLeft + step));
  return to - b.scrollLeft;
}

const EDGE = 56;
/** While a card is dragged near a side edge: how far to scroll per dragover event, faster nearer the edge. */
export function edgeStep(x: number, left: number, right: number): number {
  const near = (d: number) => Math.ceil((1 - Math.max(0, d) / EDGE) * 24);
  if (x - left < EDGE) return -near(x - left);
  if (right - x < EDGE) return near(right - x);
  return 0;
}
