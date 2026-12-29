// Keyboard helpers shared by the inputs that act on keys.

/**
 * Whether this key event belongs to an IME composition (Japanese, Chinese, Korean…): Enter
 * then confirms the composed text and the arrows move through its candidates — they must not
 * activate a result or move a selection. Safari reports the confirming Enter's keydown after
 * composition ends, with keyCode 229 ("processed by the IME"), hence both checks.
 */
export const isComposing = (e: { nativeEvent: { isComposing?: boolean }; keyCode?: number }) =>
  !!e.nativeEvent.isComposing || e.keyCode === 229;
