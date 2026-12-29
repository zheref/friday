# Backlog

## M3 Polish Backlog (Codex Pass 15)

Non-blocking findings from the fifteenth Codex review of the M3 UX polish branch (line numbers as of `c8e240f`), deferred so M3 can converge for merge.

- [ ] **[P2]** `src/lib/client-store.ts:346-351` — Keep stale overview saves from restoring obsolete server copies when edited while replacement recovery is pending.
- [ ] **[P2]** `src/components/Workspace.tsx:1155-1158` — Consume the `cursorMoves` focus request once per j/k movement, so typing in the filter doesn't lose focus when the active row changes.
- [ ] **[P2]** `src/components/Workspace.tsx:396-398` — Reconcile or invalidate the retained cross-project index on task deletion, so the sidebar overdue badge updates immediately.
- [ ] **[P3]** `src/components/FilterBar.tsx:81-83` — Count only the filters effective in the current view in the filter badge.
- [ ] **[P3]** `src/lib/search.ts:175-176` — Record full UTF-16 code units in `fuzzyPath()` highlights, so surrogate pairs (emoji) aren't split.
