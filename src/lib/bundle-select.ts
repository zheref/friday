// The multi-project bundle picker's selection rules. Pure and client-safe.

/**
 * The export query for a selection: always the exact ids picked, in order — even when every
 * project in the sidebar is ticked. "All" on the server would also bundle a project created
 * since the sidebar loaded (an agent's CLI, another tab) that the user never saw or chose.
 */
export function bundleQuery(ids: string[]): { search: string } {
  return { search: `projectIds=${ids.map(encodeURIComponent).join(",")}` };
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
