// Returning focus to where it was when an overlay (the command palette) opened. Pure: no DOM.

/**
 * Where focus goes back to when an overlay closes. Capture it BEFORE the overlay focuses its
 * own input — in the first render, not in a mount effect: by the time effects run, an
 * auto-focused input already is document.activeElement, and "restoring" it focuses nothing
 * useful (Escape from a palette opened in a note editor left the editor unfocused).
 */
export class FocusReturn<E extends { focus?: () => void }> {
  private to: E | null;
  constructor(active: E | null) {
    this.to = active;
  }
  /** The overlay moved focus on purpose (an action ran): don't restore. */
  cancel() {
    this.to = null;
  }
  /** Idempotent: React StrictMode runs mount cleanups twice. */
  restore() {
    this.to?.focus?.();
  }
  get target(): E | null {
    return this.to;
  }
}
