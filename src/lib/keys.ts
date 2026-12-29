// Keyboard helpers shared by the inputs that act on keys.

/**
 * Whether this key event belongs to an IME composition (Japanese, Chinese, Korean…): Enter
 * then confirms the composed text and the arrows move through its candidates — they must not
 * activate a result or move a selection. Safari reports the confirming Enter's keydown after
 * composition ends, with keyCode 229 ("processed by the IME"), hence both checks.
 */
/** Controls that handle Enter (and Space) themselves: a global shortcut must leave them be. */
export const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [role="option"], [role="switch"], [role="tab"], [role="combobox"]';

/** Whether a key event's target is (inside) an interactive control. */
export function isInteractive(target: EventTarget | null): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null;
  return !!el && typeof el.closest === "function" && !!el.closest(INTERACTIVE_SELECTOR);
}

/** Where Tab moves focus in the palette: the input and, when shown, its Retry button. */
export const paletteTabTarget = (from: "input" | "retry", retryShown: boolean): "input" | "retry" =>
  retryShown && from === "input" ? "retry" : "input";

export const isComposing = (e: { nativeEvent: { isComposing?: boolean }; keyCode?: number }) =>
  !!e.nativeEvent.isComposing || e.keyCode === 229;
