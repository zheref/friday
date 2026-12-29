// The multi-project bundle picker's selection rules. Pure and client-safe.

/**
 * The export query for a selection: every project selected → no ids at all (the server bundles
 * all of them, and the URL stays short however many there are); otherwise the ids, in order.
 */
export function bundleQuery(ids: string[], total: number): { all: boolean; search: string } {
  const all = ids.length > 0 && ids.length === total;
  return { all, search: all ? "" : `projectIds=${ids.map(encodeURIComponent).join(",")}` };
}

/** "Select all" over the visible rows, or "select none" when they're all already selected. */
export function toggleAll(picked: ReadonlySet<string>, visible: string[]): Set<string> {
  const next = new Set(picked);
  const allOn = visible.length > 0 && visible.every((id) => next.has(id));
  for (const id of visible) {
    if (allOn) next.delete(id);
    else next.add(id);
  }
  return next;
}
