# Backlog

## M3 Polish Backlog (Codex Pass 15)

Non-blocking findings from the fifteenth Codex review of the M3 UX polish branch (line numbers as of `c8e240f`), deferred so M3 can converge for merge.

- [ ] **[P2]** `src/lib/client-store.ts:346-351` — Keep stale overview saves from restoring obsolete server copies when edited while replacement recovery is pending.
- [ ] **[P2]** `src/components/Workspace.tsx:1155-1158` — Consume the `cursorMoves` focus request once per j/k movement, so typing in the filter doesn't lose focus when the active row changes.
- [ ] **[P2]** `src/components/Workspace.tsx:396-398` — Reconcile or invalidate the retained cross-project index on task deletion, so the sidebar overdue badge updates immediately.
- [ ] **[P3]** `src/components/FilterBar.tsx:81-83` — Count only the filters effective in the current view in the filter badge.
- [ ] **[P3]** `src/lib/search.ts:175-176` — Record full UTF-16 code units in `fuzzyPath()` highlights, so surrogate pairs (emoji) aren't split.

## M3 Convergence Backlog (Codex Pass 16)

Codex pass 16 confirmed both pass-15 P1s fixed and reached the two-pass convergence cap for M3. These findings (line numbers as of `20aa8da`) are deferred to post-M3 work.

- [ ] **[P1 — narrow edge case, deferred per convergence cap]** `src/lib/storage/sqlite.ts:211-214` — If an older data directory is manually copied over `~/.friday-data/` on disk while a browser tab stays open with a higher epoch, conditional writes only check `dbEpoch > clientEpoch`. Require exact epoch equality, and add recovery for a lower server epoch. (Tracked by a `test.todo` in `test/m3-review-15.test.ts`.)
- [ ] **[P2]** `src/components/Sections.tsx:89-98` — Rebase record editors opened during replacement recovery if the user switches to Notes/Decisions before the context reload finishes.
- [ ] **[P2]** `src/lib/api.ts:98-103` — Refresh the workspace epoch header on transaction-level 409 restore conflicts, so the first rejection triggers recovery immediately.
- [ ] **[P2]** `src/components/Workspace.tsx:849-853` — Distinguish an incomplete search index load from a definitive "No matches" in SearchView.
- [ ] **[P3]** `src/lib/md-format.ts:30-35` — Keep surrounding whitespace outside the emphasis delimiters when wrapping a selection with leading or trailing space.
