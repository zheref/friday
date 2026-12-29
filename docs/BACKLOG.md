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

## M4 Polish Backlog (Codex Pass 1)

Non-blocking findings from the first Codex review of the M4 attachments & bundles branch (line numbers as of `e74f625`); the two P1s were fixed on the branch.

- [ ] **[P2]** `src/components/Attachments.tsx:200-208` — Suspend background paste upload targets while a modal overlay (palette, bundle picker, help) is open.
- [ ] **[P2]** `src/components/Sections.tsx:306,439` — Keep the ListTools filter controls visible while a filter is active, even if the total count drops to 1 after a deletion.
- [ ] **[P2]** `src/app/api/v1/export/route.ts:24-25` — Load the project lookup map once per multi-project bundle export instead of calling `listProjects()` per project.
- [ ] **[P2]** `src/components/BundleDialog.tsx:39-47` — Cancel or invalidate a pending bundle copy when the dialog closes, and guard against concurrent copies.
- [ ] **[P2]** `src/components/BundleDialog.tsx:118-121` — Check the response before starting the bundle download, so 413/400 errors show in the dialog instead of reporting success.
- [ ] **[P2]** `src/components/Attachments.tsx:354-360` — Preserve exact JSON values in the attachment preview (lossless formatting, or a raw source toggle).
- [ ] **[P2]** `src/components/BundleDialog.tsx:64-70` — Trap keyboard focus inside the BundleDialog and the image lightbox modal.
- [ ] **[P3]** `src/components/Attachments.tsx:74-76` — Apply the `pastedFileName` heuristic only to clipboard pastes, keeping real filenames from the file picker and drag-and-drop.
- [ ] **[P3]** `src/lib/markdown.ts:55-59` — Include incoming/outgoing link `createdAt` timestamps in the export snapshot's "as of" date.
- [ ] **[P3]** `src/lib/files.ts:65` — Use `Object.hasOwn` or a prototype-free map for `EXT_MIME`, so extensions like `.constructor` don't resolve to inherited Object properties.
- [ ] **[P3]** `src/lib/markdown.ts:133-141` — Avoid `String.replace` replacement-pattern interpretation (`$$`, `$'`) when inserting project names into standalone Markdown copies.
- [ ] **[P3]** `src/app/api/v1/export/route.ts:30-34` — Don't reject bundles on whitespace the early size estimate counts but the output discards.
- [ ] **[P3]** `scripts/smoke.mjs:448-452` — Scope external (`FRIDAY_URL`) smoke exports to the test fixture ids rather than the whole workspace.

## M4 Polish Backlog (Codex Pass 2)

Non-blocking findings from the second Codex review of M4 (line numbers as of `9e14ab7`); its two P1s were fixed on the branch.

- [ ] **[P2]** `src/lib/client.ts:158-159` — Bind bundle picker selections to the workspace generation, and check `x-friday-epoch` on `exportBundle()` responses.
- [ ] **[P2]** `src/components/Attachments.tsx:393-399` — Disclose MarkdownView's 200k-character `MAX_SOURCE` truncation limit in the attachment preview notice.
- [ ] **[P2]** `src/components/TaskPanel.tsx:57-60` — Show an explicit error and a Retry state when the task attachment fetch fails, instead of treating it as empty.
- [ ] **[P2]** `src/components/Attachments.tsx:255-258` — Track the lightbox selection by attachment id instead of array index, so a refresh doesn't shift the image being viewed.
- [ ] **[P3]** `test/m4-attachments.test.ts:241-244` — Unset/restore `FRIDAY_MAX_UPLOAD_MB` in the default upload-limit test, so it doesn't depend on the local environment.

## M4 Polish Backlog (Codex Pass 3)

Non-blocking findings from the third Codex review of M4 (line numbers as of `72cb567`); its P1 was fixed on the branch. Only what isn't already in Pass 1/Pass 2 is listed.

- [ ] **[P2]** `src/components/BundleDialog.tsx:39-47` — The ⌘↵ shortcut calls `copy()` even while a copy is in flight (the disabled button doesn't guard it): refuse concurrent requests from the keyboard path too. This extends Pass 1's cancel-on-close item.
- [ ] **[P2]** `src/app/api/v1/export/route.ts:30-39` — Enforce the bundle size cap incrementally against the rendered UTF-8 bytes of each project, not the untrimmed raw-length estimate. This supersedes Pass 1's whitespace-estimate P3.

Re-flagged in Pass 3, already tracked in Pass 1: the bundle download pre-check (`BundleDialog.tsx:118-121`), one project lookup map per export (`export/route.ts:24-25`), exact JSON values in previews (`Attachments.tsx:372-378`), record filters after deleting the last match (`Sections.tsx:306`), focus trap in the new modals (`BundleDialog.tsx:64-71`), paste-only renaming of generic image names (`Attachments.tsx:85-87`), `Object.hasOwn` in MIME inference (`files.ts:65`), and link `createdAt` in the export's "as of" (`markdown.ts:55-59`).

## M4 Convergence Backlog (Codex Pass 4)

Codex pass 4 on `9ffebfa` confirmed the pass-3 P1 (file drops behind the lightbox) fixed. Per the VP Engineering convergence cap, the remaining narrow edge case is deferred to the M6 accessibility pass.

- [ ] **[P1 — narrow edge case, deferred to M6 accessibility]** `src/components/Attachments.tsx:435-439` — Keep keyboard focus inside the attachment lightbox. Tabbing past the close button, or clicking the non-focusable image, can move focus outside the dialog; Escape then reaches `Workspace.onKey` and closes an underlying task panel that may have unsaved edits. Trap focus in the dialog and contain Escape. (Tracked by a `test.todo` in `test/m4-review-3.test.ts`.)
