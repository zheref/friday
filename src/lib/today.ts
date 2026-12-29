// The local calendar day (YYYY-MM-DD), shared by every view that buckets deadlines (Today,
// Overdue, due filters, the overdue badge). A tab left open overnight must move on by itself:
// one timer fires at the next local midnight, and visibilitychange / focus re-check it (timers
// in a sleeping laptop's background tab fire late, if at all). Listeners hear only real changes.
import { localYmd } from "./dates";

/** Milliseconds from `now` until the next local midnight (≥ 1). */
export function msUntilNextLocalMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1, next.getTime() - now.getTime());
}

export class TodayClock {
  private day: string;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
    this.day = localYmd(now());
  }

  /** The current day. Stable between changes while watched; read fresh when nobody listens. */
  get = (): string => {
    if (!this.listeners.size) this.day = localYmd(this.now());
    return this.day;
  };

  /** Re-read the day; tell listeners if it changed. Returns whether it did. */
  check = (): boolean => {
    const d = localYmd(this.now());
    this.schedule();
    if (d === this.day) return false;
    this.day = d;
    for (const fn of this.listeners) fn();
    return true;
  };

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size) this.stop();
    };
  };

  private schedule() {
    if (!this.listeners.size) return;
    if (this.timer) clearTimeout(this.timer);
    // +50 ms: land just after midnight, not a hair before it on a coarse clock.
    this.timer = setTimeout(this.check, msUntilNextLocalMidnight(this.now()) + 50);
    // Node (SSR, tests): a pending midnight timer must never keep the process alive.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private start() {
    this.schedule();
    if (typeof window === "undefined") return;
    window.addEventListener("focus", this.check);
    document.addEventListener("visibilitychange", this.check);
    this.check();
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof window === "undefined") return;
    window.removeEventListener("focus", this.check);
    document.removeEventListener("visibilitychange", this.check);
  }
}

export const todayClock = new TodayClock();
