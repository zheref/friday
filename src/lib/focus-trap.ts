// Keyboard containment for modal dialogs. While a modal is open:
//  - Tab / Shift+Tab cycle through the modal's own controls, never the page behind it;
//  - focus that escapes anyway (a click on a non-focusable image, a focused control removed from
//    the DOM, the browser chrome) is pulled back in;
//  - a key pressed while focus is outside the modal never reaches the page's shortcuts: Escape
//    closes the MODAL (never an underlying task panel with unsaved edits), anything else is
//    swallowed and focus returns to the modal.
// Only the top-most modal acts (a stack), so nested overlays behave. Pure: DOM-shaped interfaces
// only, so it is unit-testable with fakes; useFocusTrap() wires it to `document`.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";

export const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

export interface FocusableLike {
  focus(): void;
  hasAttribute?(name: string): boolean;
  getAttribute?(name: string): string | null;
  /** Hidden elements (display:none, detached) have no client rects. */
  getClientRects?(): { length: number };
}

export interface TrapContainer extends FocusableLike {
  contains(node: unknown): boolean;
  /** False once the modal's DOM is removed (closing): it then traps nothing. */
  isConnected?: boolean;
  querySelectorAll(selector: string): ArrayLike<FocusableLike>;
}

export interface TrapKeyEvent {
  key: string;
  shiftKey?: boolean;
  target?: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

/** The focus target `shift ? before : after` index `current` of `count`, wrapping. */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** The modal's tabbable controls, in DOM order, skipping hidden and disabled ones. */
export function tabbables(container: TrapContainer): FocusableLike[] {
  return Array.from(container.querySelectorAll(FOCUSABLE)).filter(
    (el) => !el.hasAttribute?.("disabled") && el.getAttribute?.("aria-hidden") !== "true" && (el.getClientRects ? el.getClientRects().length > 0 : true),
  );
}

/** Open modals, innermost last: only the top one traps. */
export class ModalStack {
  private ids: number[] = [];
  private seq = 0;
  push(): number {
    const id = ++this.seq;
    this.ids.push(id);
    return id;
  }
  remove(id: number) {
    this.ids = this.ids.filter((x) => x !== id);
  }
  isTop(id: number): boolean {
    return this.ids[this.ids.length - 1] === id;
  }
  get size() {
    return this.ids.length;
  }
}

export const modalStack = new ModalStack();

/**
 * An element carrying this attribute may take focus while a modal is open, even outside it: the
 * plain-HTTP clipboard fallback's hidden textarea must hold the selection through its synchronous
 * execCommand("copy"). copyText() also mounts it inside the open dialog, so this is the backstop.
 */
export const FOCUS_TRAP_ALLOW = "data-focus-trap-allow";

const allowed = (target: unknown) =>
  !!target && typeof (target as { hasAttribute?: unknown }).hasAttribute === "function" && (target as Element).hasAttribute(FOCUS_TRAP_ALLOW);

export interface TrapOptions {
  /** What Escape does when focus has escaped the modal (normally: close it). */
  onEscape?: () => void;
  /** Is this modal the top-most one? */
  isTop: () => boolean;
  /** false: the modal cycles Tab itself (the command palette); the trap only contains focus. */
  tab?: boolean;
}

/**
 * The two document listeners (keydown and focusin, both CAPTURE phase) for one modal.
 * `doc.activeElement` is read at event time.
 */
export function createFocusTrap(container: TrapContainer, doc: { activeElement: unknown }, opts: TrapOptions) {
  const into = () => (tabbables(container)[0] ?? container).focus();
  let released = false;
  return {
    /** Stop containing focus now, before the modal unmounts (it ran an action that moves focus). */
    release() {
      released = true;
    },
    get released() {
      return released;
    },
    keydown(e: TrapKeyEvent) {
      if (released || !opts.isTop() || container.isConnected === false) return;
      const inside = container.contains(doc.activeElement);
      if (e.key === "Tab" && opts.tab !== false && inside) {
        // Always ours: the browser's own order would walk out of the modal at either end.
        e.preventDefault();
        const items = tabbables(container);
        if (!items.length) return container.focus();
        const at = items.indexOf(doc.activeElement as FocusableLike);
        items[nextFocusIndex(items.length, at, !!e.shiftKey)].focus();
        return;
      }
      if (inside) return; // the modal's own handlers (Escape included) get it, as usual
      // Focus is outside the modal: nothing may reach the page behind it.
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") opts.onEscape?.();
      else into();
    },
    focusin(e: { target?: unknown }) {
      // Closing: the DOM goes before the effects' cleanups, so the dialog's own "focus back to
      // where it was" must not be pulled into a dialog that no longer exists.
      if (released || !opts.isTop() || container.isConnected === false) return;
      if (!container.contains(e.target) && !allowed(e.target)) into();
    },
  };
}

/**
 * Trap focus in `ref` while mounted. `onEscape` closes the modal when Escape arrives with focus
 * outside it; the container should carry tabIndex={-1} so a click on a non-focusable part of it
 * (an image) keeps focus inside. Returns `release()`: call it before running something that moves
 * focus out of a modal that is about to close (the palette's actions), or the trap pulls it back.
 *
 * A LAYOUT effect, on purpose: React sets layout effects up before passive ones and tears them
 * down first, Strict Mode's mount → unmount → mount replay included. So a dialog's own passive
 * "focus the first field / give focus back to the trigger" effect always runs with the trap
 * already off when it restores, wherever the two hooks are declared, and the trigger it captures
 * on the replayed mount is still the real one.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, onEscape?: () => void, { tab = true }: { tab?: boolean } = {}) {
  const escape = useRef(onEscape);
  const releaseNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    escape.current = onEscape;
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const id = modalStack.push();
    const trap = createFocusTrap(el, document, { isTop: () => modalStack.isTop(id), onEscape: () => escape.current?.(), tab });
    const onKey = (e: KeyboardEvent) => trap.keydown(e);
    const onFocus = (e: FocusEvent) => trap.focusin(e);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus, true);
    const off = () => {
      // Idempotent: release() and then the unmount cleanup both call it.
      trap.release();
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus, true);
      modalStack.remove(id);
    };
    releaseNow.current = off;
    return () => {
      off();
      if (releaseNow.current === off) releaseNow.current = null;
    };
  }, [ref, tab]);
  return useCallback(() => releaseNow.current?.(), []);
}
