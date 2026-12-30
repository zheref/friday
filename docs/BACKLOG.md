# Backlog

## v1 Delivery Backlog Summary

State at the M6 delivery (`opus-5-5/killua/m6-polish-delivery`). Every item below remains logged
in its pass section, with its file and line reference. Resolved items are ticked `[x]` and say
where they were fixed. The M5 Convergence list re-states three open items from M5 passes 1–3:
they're marked "counted once" and appear once in these numbers.

**Resolved in M6 (10 backlog items):**

| Area | Item | Where |
|---|---|---|
| Accessibility | Lightbox focus trap and Escape containment, the M4 P1 (its `test.todo` is now a passing test) | `src/lib/focus-trap.ts`, `Attachments.tsx` |
| Accessibility | Focus trap in the bundle picker (M4 Pass 1) and the Backup & restore dialog (M5 Pass 2 / Convergence) | `BundleDialog.tsx`, `BackupDialog.tsx` |
| Offline | Loopback writes not blocked by `navigator.onLine` | `client-store.ts` `serverMaybeReachable` |
| Offline | `/offline` retry is a real `<a href="/">`, enhanced when hydrated | `src/app/offline/RetryButton.tsx` |
| Offline | A failed service-worker upgrade keeps the previous worker and its caches | `public/sw.js` (`REQUIRED`) |
| CLI | `--json --out` writes the JSON envelope (project/task exports, bundle) | `bin/friday.mjs` |
| CLI | `auth logout` explains the stateless CLI instead of claiming a logout | `bin/friday.mjs` |
| Tests | Backup-limits test isolated from the developer's workspace and gate env | `test/m5-pwa.test.ts` |
| Tests | CLI integration suite isolated from inherited gate env | `test/m5-cli.test.ts` |
| Tests | Default upload-limit test no longer reads an inherited `FRIDAY_MAX_UPLOAD_MB` | `test/m4-attachments.test.ts` |

M6 also went beyond the backlog:
- the help overlay's Escape no longer closes the task panel behind it;
- a skip-to-content link;
- `aria-pressed` on the status chips;
- a heading for the project view;
- forced-colors focus rings;
- reduced-motion scroll;
- best-of-5 for a flaky M3 timing test;
- all M4 attachment route tests moved onto the shared `isolateWorkspace()`;
- `test/register.mjs` now starts every test process with no inherited `FRIDAY_*` gate, limit or URL variables and a temp `FRIDAY_DATA_DIR`. With a token, loopback auth, limits and a URL all exported, the full suite still passes.

**Still open, by milestone:**

| Milestone | P1 | P2 | P3 | Total |
|---|---:|---:|---:|---:|
| M3 | 1 | 6 | 3 | 10 |
| M4 | 0 | 11 | 5 | 16 |
| M5 | 0 | 5 | 0 | 5 |
| M6 | 0 | 3 | 0 | 3 |
| Post-v1: app icon | 0 | 1 | 0 | 1 |
| M7 | 0 | 14 | 2 | 16 |
| M8 | 0 | 1 | 1 | 2 |
| **Total** | **1** | **41** | **11** | **53** |

The one open P1 is the M3 convergence edge case: an older data directory copied over a newer one
on disk, while a tab is open. It needs manual file surgery to trigger, and it stays tracked by its
`test.todo` in `test/m3-review-15.test.ts`. No open P1 is reachable through the app, the CLI or
the API.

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

- [x] **[P2]** `src/components/Attachments.tsx:200-208` — Suspend background paste upload targets while a modal overlay (palette, bundle picker, help) is open. **Resolved in M4 pass 2 (`72cb567`).**
- [ ] **[P2]** `src/components/Sections.tsx:306,439` — Keep the ListTools filter controls visible while a filter is active, even if the total count drops to 1 after a deletion.
- [ ] **[P2]** `src/app/api/v1/export/route.ts:24-25` — Load the project lookup map once per multi-project bundle export instead of calling `listProjects()` per project.
- [ ] **[P2]** `src/components/BundleDialog.tsx:39-47` — Cancel or invalidate a pending bundle copy when the dialog closes, and guard against concurrent copies.
- [ ] **[P2]** `src/components/BundleDialog.tsx:118-121` — Check the response before starting the bundle download, so 413/400 errors show in the dialog instead of reporting success.
- [ ] **[P2]** `src/components/Attachments.tsx:354-360` — Preserve exact JSON values in the attachment preview (lossless formatting, or a raw source toggle).
- [x] **[P2]** `src/components/BundleDialog.tsx:64-70` — Trap keyboard focus inside the BundleDialog and the image lightbox modal. **Resolved in M6 (`src/lib/focus-trap.ts`, every modal).**
- [ ] **[P3]** `src/components/Attachments.tsx:74-76` — Apply the `pastedFileName` heuristic only to clipboard pastes, keeping real filenames from the file picker and drag-and-drop.
- [ ] **[P3]** `src/lib/markdown.ts:55-59` — Include incoming/outgoing link `createdAt` timestamps in the export snapshot's "as of" date.
- [ ] **[P3]** `src/lib/files.ts:65` — Use `Object.hasOwn` or a prototype-free map for `EXT_MIME`, so extensions like `.constructor` don't resolve to inherited Object properties.
- [ ] **[P3]** `src/lib/markdown.ts:133-141` — Avoid `String.replace` replacement-pattern interpretation (`$$`, `$'`) when inserting project names into standalone Markdown copies.
- [x] **[P3]** `src/app/api/v1/export/route.ts:30-34` — Don't reject bundles on whitespace the early size estimate counts but the output discards. **Resolved in superseded by the M4 Pass 3 incremental-cap item (still open there).**
- [ ] **[P3]** `scripts/smoke.mjs:448-452` — Scope external (`FRIDAY_URL`) smoke exports to the test fixture ids rather than the whole workspace.

## M4 Polish Backlog (Codex Pass 2)

Non-blocking findings from the second Codex review of M4 (line numbers as of `9e14ab7`); its two P1s were fixed on the branch.

- [ ] **[P2]** `src/lib/client.ts:158-159` — Bind bundle picker selections to the workspace generation, and check `x-friday-epoch` on `exportBundle()` responses.
- [ ] **[P2]** `src/components/Attachments.tsx:393-399` — Disclose MarkdownView's 200k-character `MAX_SOURCE` truncation limit in the attachment preview notice.
- [ ] **[P2]** `src/components/TaskPanel.tsx:57-60` — Show an explicit error and a Retry state when the task attachment fetch fails, instead of treating it as empty.
- [ ] **[P2]** `src/components/Attachments.tsx:255-258` — Track the lightbox selection by attachment id instead of array index, so a refresh doesn't shift the image being viewed.
- [x] **[P3]** `test/m4-attachments.test.ts:241-244` — Unset/restore `FRIDAY_MAX_UPLOAD_MB` in the default upload-limit test, so it doesn't depend on the local environment. **Resolved in M6.**

## M4 Polish Backlog (Codex Pass 3)

Non-blocking findings from the third Codex review of M4 (line numbers as of `72cb567`); its P1 was fixed on the branch. Only what isn't already in Pass 1/Pass 2 is listed.

- [ ] **[P2]** `src/components/BundleDialog.tsx:39-47` — The ⌘↵ shortcut calls `copy()` even while a copy is in flight (the disabled button doesn't guard it): refuse concurrent requests from the keyboard path too. This extends Pass 1's cancel-on-close item.
- [ ] **[P2]** `src/app/api/v1/export/route.ts:30-39` — Enforce the bundle size cap incrementally against the rendered UTF-8 bytes of each project, not the untrimmed raw-length estimate. This supersedes Pass 1's whitespace-estimate P3.

Re-flagged in Pass 3, already tracked in Pass 1: the bundle download pre-check (`BundleDialog.tsx:118-121`), one project lookup map per export (`export/route.ts:24-25`), exact JSON values in previews (`Attachments.tsx:372-378`), record filters after deleting the last match (`Sections.tsx:306`), focus trap in the new modals (`BundleDialog.tsx:64-71`), paste-only renaming of generic image names (`Attachments.tsx:85-87`), `Object.hasOwn` in MIME inference (`files.ts:65`), and link `createdAt` in the export's "as of" (`markdown.ts:55-59`).

## M4 Convergence Backlog (Codex Pass 4)

Codex pass 4 on `9ffebfa` confirmed the pass-3 P1 (file drops behind the lightbox) fixed. Per the VP Engineering convergence cap, the remaining narrow edge case is deferred to the M6 accessibility pass.

- [x] **[P1 — narrow edge case, deferred to M6 accessibility]** `src/components/Attachments.tsx:435-439` — Keep keyboard focus inside the attachment lightbox. Tabbing past the close button, or clicking the non-focusable image, can move focus outside the dialog; Escape then reaches `Workspace.onKey` and closes an underlying task panel that may have unsaved edits. Trap focus in the dialog and contain Escape. (Tracked by a `test.todo` in `test/m4-review-3.test.ts`.) **Resolved in M6 (focus trap; the `test.todo` is now a passing test).**

## M5 Polish Backlog (Codex Pass 1)

Non-blocking findings from the first Codex review of M5 (line numbers as of `3b237d2`). Its two P1s (the replace confirmation now warns that attachment files are permanently deleted, and malformed backup metadata or a failed read can no longer trap the restore dialog) were fixed on the branch.

- [x] **[P2]** `src/lib/client.ts:36-41` — Keep local writes available when the loopback server is reachable even if `navigator.onLine` is false (a laptop with no network still reaches `127.0.0.1`): treat `onLine === false` as a hint and refuse only after a failed request, or probe `/api/v1/health` first. **Resolved in M6 (`serverMaybeReachable`).**
- [x] **[P2]** `src/app/offline/RetryButton.tsx:4-8` — Make the offline retry control work without JS hydration, e.g. a plain `<a href="/">` fallback that the button enhances. **Resolved in M6.**
- [ ] **[P2]** `src/components/BackupDialog.tsx:38-40` — Recover from failed workspace counts before restoring: show an error with Retry instead of leaving the counts pending (restore disabled) or silently defaulting.
- [ ] **[P2]** `src/components/BackupDialog.tsx:69-75` — Wait for `/api/v1/backup/limits` before checking a chosen file's size, so a file picked before the initial fetch resolves isn't checked against the 100 MB fallback.
- [x] **[P2]** `src/components/BackupDialog.tsx:87-89` — Refresh the replacement counts after a successful restore, so a dialog that stays open (or is reopened) doesn't describe the pre-restore workspace. **Resolved in M5 pass 2 (`b923f8b`: every epoch change, the dialog’s own restore included, re-counts).**
- [x] **[P2]** `bin/friday.mjs:279-282` — Honor `--out` when exporting Markdown with `--json` (`projects export`, `tasks export`, `bundle`): write the JSON envelope to the file instead of stdout. **Resolved in M6.**
- [x] **[P2]** `test/m5-pwa.test.ts:281-287` — Isolate the backup-limits route test from the user's database and env: point `globalThis.__fridayStorage` at a temp store and clear the inherited access-gate variables. **Resolved in M6 (`isolateWorkspace()`).**
- [x] **[P2]** `test/m5-cli.test.ts:129-134` — Isolate the new in-process route tests from inherited access-gate env (`FRIDAY_ACCESS_TOKEN`, `FRIDAY_LAN_ENV_FILE`, `FRIDAY_AUTH_LOOPBACK`) and reset the cached access config around them. **Resolved in M6 (`isolateWorkspace()`).**

## M5 Polish Backlog (Codex Pass 2)

Non-blocking findings from the second Codex review of M5 (line numbers as of `a336f14`). It confirmed both pass-1 P1s fixed. Its two new P1s were fixed on the branch: the CLI now rejects a server URL with a query string or fragment, and the restore dialog voids its confirmation whenever the workspace epoch changes.

- [x] **[P2]** `bin/friday.mjs:353` — `friday auth logout` reports success even though nothing about the CLI's session changes: the CLI is stateless (it sends a Bearer token on every call), and logout only clears the browser's session cookie. Say so instead of implying a sign-out, e.g. print that Bearer tokens can't be logged out and that the env var / `--token` should be unset. **Resolved in M6.**
- [x] **[P2 — deferred to M6 accessibility, with the other modal dialogs]** `src/components/BackupDialog.tsx:105-114` — Keep keyboard focus trapped inside the Backup & restore dialog: Tab can move focus out to the page behind it. Same fix as the lightbox and bundle dialogs (M4 Pass 1 and Pass 4). **Resolved in M6.**

## M5 Polish Backlog (Codex Pass 3)

Non-blocking findings from the third Codex review of M5 (line numbers as of `b923f8b`). It confirmed both pass-2 P1s fixed. Its one remaining P1 was fixed on the branch: a recount now clears the old counts and the confirmation, and disables the checkbox until fresh counts arrive.

- [ ] **[P2]** `src/lib/restore-guard.ts:25-27` — Require a non-null counted epoch before authorizing a destructive replace. Today two `null`s compare equal. If a proxy strips `x-friday-epoch`, a replace is authorized with no epoch to bind it to, and the server-side stale check never runs.
- [x] **[P2]** `public/sw.js:33-40` — When precaching fails during a service-worker upgrade, keep the previous worker's navigation caches. Today it calls `skipWaiting()` unconditionally: a partly-precached new worker takes over, and activate then drops the old caches, which can leave no offline shell. **Resolved in M6 (install fails unless `/offline` is stored).**

## M5 Convergence Backlog (Codex Pass 4)

Codex Pass 4 on `2eab86e` (`gpt-6.3-astra`, high) found **0 P1**, **13 P2**, **0 P3**. Logged for M6/post-v1 polish:

- [x] **[P2] Keep local writes available when loopback is reachable** (`src/lib/client.ts:36-41`) — Use actual server reachability rather than `navigator.onLine` as authoritative so loopback writes work without Wi-Fi. **Resolved in M6.**
- **[P2] Require a known epoch before authorizing a destructive restore** (`src/lib/restore-guard.ts:25-28`) — Require a non-null `countedEpoch` for replacement and expose a recoverable error if `x-friday-epoch` is stripped. _(Same item as M5 Pass 3 `restore-guard.ts:25-27`; counted once.)_
- **[P2] Invalidate replacement counts when ordinary writes occur** (`src/components/BackupDialog.tsx:64-68`) — Bind replacement confirmation to a mutation revision checked transactionally during restore, or refresh/reconfirm on workspace changes.
- **[P2] Report the committed epoch after a successful restore** (`src/components/BackupDialog.tsx:162-165`) — Return or fetch the post-import committed epoch after `POST /backup` so old client state invalidates immediately even if `loadProjects()` fails.
- **[P2] Provide recovery when workspace counting fails** (`src/components/BackupDialog.tsx:71-75`) — Expose a failed state and Retry button running `recount()` after 3 failed count attempts. _(Same item as M5 Pass 1 `BackupDialog.tsx:38-40`; counted once.)_
- **[P2] Wait for the server's backup limit before validating files** (`src/components/BackupDialog.tsx:129-132`) — Wait for `backupLimits()` before validating file size and make failed limit lookup retryable. _(Same item as M5 Pass 1 `BackupDialog.tsx:69-75`; counted once.)_
- [x] **[P2] Preserve an offline fallback across service-worker upgrades** (`public/sw.js:33-41`) — Require a usable offline fallback before activating/calling `skipWaiting()` so stale caches aren't deleted without a replacement. **Resolved in M6.**
- [x] **[P2] Make offline retry work without JavaScript hydration** (`src/app/offline/RetryButton.tsx:4-8`) — Use a native `<a href="/">` fallback enhanced with JS when hydrated. **Resolved in M6.**
- [x] **[P2] Honor `--out` when requesting JSON exports** (`bin/friday.mjs:280-284`) — Route `--json --out <file>` for project/task exports and bundles through file-output handling. **Resolved in M6.**
- [x] **[P2] Avoid reporting a successful logout for a stateless CLI** (`bin/friday.mjs:355`) — Clarify that `auth logout` cannot revoke a Bearer token and direct the user to clear their configured token. **Resolved in M6.**
- [x] **[P2] Isolate the backup-limits test from the user's workspace** (`test/m5-pwa.test.ts:285-291`) — Install a temporary storage adapter and isolate access-gate config around the backup-limits test. **Resolved in M6.**
- [x] **[P2] Isolate CLI integration tests from inherited access-gate settings** (`test/m5-cli.test.ts:129-134`) — Clear/restore gate env vars and reset cached access config around CLI integration tests. **Resolved in M6.**
- [x] **[P2] Keep keyboard focus inside the restore dialog** (`src/components/BackupDialog.tsx:187-195`) — Trap keyboard focus inside `BackupDialog` (or make underlying workspace inert) while mounted (target for M6 accessibility pass). **Resolved in M6.**

## M6 Convergence Backlog (Codex Pass 2)

Codex Pass 2 on `262b81d` (`gpt-6.3-astra`, high) confirmed **0 P1**, **3 P2**, **0 P3**. Logged per convergence rule for post-v1 polish:

- [ ] **[P2] Keep scrollable restore reports keyboard-accessible** (`src/lib/focus-trap.ts:118-124`, `src/components/BackupDialog.tsx:250,332`) — Add `tabIndex={0}` to height-limited scrolling error/skipped-attachment lists in `BackupDialog` so keyboard users can tab into and scroll overflowing reports inside the focus trap.
- [ ] **[P2] Validate export-specific JSON fields before overwriting files** (`bin/friday.mjs:292-296`, `test/m6-a11y-polish.test.ts:292`) — Validate endpoint-specific JSON export fields (`context`, `task`, or `projectIds` + `bytes`) rather than only checking for a string `markdown` field, and test mismatched envelopes leave existing `--out` files untouched.
- [ ] **[P2] Target the LAN server explicitly in backup and restore commands** (`docs/OPERATIONS.md:128-134`) — Pass `--url http://127.0.0.1:3130` explicitly in the LAN backup/restore/migration CLI examples so operators don't inadvertently hit the default `127.0.0.1:3000` port.

## App Icon Backlog (Codex Review, Dec 29 2026)

Codex review of the new app icon (`81ad1c7`) found **0 P1** and **1 P2**. Logged per the convergence rule:

- [ ] **[P2] Serve the new favicon from the offline service worker cache** (`public/sw.js:17-20,234-236`) — `/favicon.ico` is listed in `PRECACHE`, but the service worker's fetch handler only serves cached responses for `/_next/static/` and `/icons/`. Include `/favicon.ico` in that handler so the new favicon is available offline, and add a test for it.

## M7 Backlog (Codex Pass 1)

Codex Pass 1 on `08b47c3` found **4 P1**, **9 P2** and **1 P3**. All four P1s and three P2s (canonical Jira URL length, case-insensitive GitHub references, tickets and history in the restore dialog) are fixed, with regression tests in `test/m7-review-1.test.ts`. Still open (line numbers as of `08b47c3`):

- [ ] **[P2] Preserve concurrent edits to untouched history fields** (`src/components/TaskHistory.tsx:200-208`) — Track which of kind and body the user actually edited, and rebase the untouched one when a newer entry arrives, so changing only the kind can't overwrite an agent's new body.
- [ ] **[P2] Resolve codename deep links to canonical ids** (`src/components/Workspace.tsx:205`) — `/?p=atlas` loads the context, but it is accepted only when its id equals the parameter, so the view stays on "Loading…". Replace the parameter with the `prj_…` id after the lookup.
- [ ] **[P2] Guard project creation against overlapping submissions** (`src/components/Workspace.tsx:848-852`) — Ignore a second submit while one is in flight, and clear only the values that were submitted.
- [ ] **[P2] Keep codename drafts across unrelated project refreshes** (`src/components/Workspace.tsx:1000-1002`) — The input is keyed by `updatedAt`, so any project change discards a draft and focus. Keep it mounted and reconcile incoming codenames.
- [ ] **[P2] Bound history reads for task Markdown exports** (`src/app/api/v1/tasks/[id]/export/route.ts:13-14`) — Query only the latest entries and latest blockers instead of the whole history.
- [ ] **[P2] Avoid quadratic codename allocation during bulk backfills** (`src/lib/codename.ts:30-35`) — Keep a next-suffix cursor per base name during migration and legacy restores.
- [ ] **[P3] Reject unusable TLS certificates before reporting readiness** (`scripts/serve.mjs:115-119`) — Check for empty PEM files and the certificate's validity period before starting the HTTPS listener.

## M7 Convergence Backlog (Codex Pass 2)

Codex Pass 2 on `08cb8d6` found **2 P1** (seeding past the denylist, schema words blocking backups), both fixed along with two small P2s (history deletion with an unreadable list, corporate backup download), with regression tests in `test/m7-review-2.test.ts`. Still open:

- [ ] **[P2] Reset the history editor when the workspace is replaced** (`src/components/TaskHistory.tsx`) — After a restore, an open composer or entry editor can keep text and entries from the previous workspace. Reset them when the workspace epoch changes, as the task editor does.
- [ ] **[P2] Keep ticket input typed while a link request is pending** (`src/components/Tickets.tsx`) — A successful add clears both inputs, including anything typed while waiting. Clear only the values that were submitted.

## M7 Convergence Backlog (Codex Pass 3)

Codex Pass 3 on `6c81f4d` found **1 P1** (assignee shorthand expanded after the denylist check), fixed with a regression test in `test/m7-review-3.test.ts`, plus **3 P2** and **1 P3**, still open (line numbers as of `6c81f4d`):

- [ ] **[P2] Keep pending history saves from closing a newer editor** (`src/components/TaskHistory.tsx:165-168`) — When a save finishes, close the editor only if it is still the one that was saved, so an entry opened meanwhile keeps its text.
- [ ] **[P2] Apply backup collection limits before traversing the denylist** (`src/app/api/v1/backup/route.ts:72-73`) — A restore scans the whole document against the denylist before `validateBackup()` enforces the row limits. Check the collection sizes first.
- [ ] **[P2] Protect existing files when downloading corporate attachments** (`skills/friday-corporate/SKILL.md:227`) — The attachment example still writes straight to its target. Use `curl -fsS` into a temporary file and `mv`, as the backup example does.
- [ ] **[P3] Preserve the next history entry's selected kind** (`src/components/TaskHistory.tsx:89-93`) — A successful add resets the kind picker, including a kind chosen while the request was pending. Reset it only if it is still the submitted one.

## M7 Convergence Backlog (Codex Pass 5)

Codex Pass 5 on `420bca2` found **2 P1** (denylist cache, Unicode case folding), both fixed with regression tests in `test/m7-review-5.test.ts`, and two new P2s. Its other findings were already logged above.

- [x] **[P2] Require absolute ticket URLs with an explicit authority** (`src/lib/tickets.ts:29-33`) — `new URL(v)` accepts values such as `https:tracker.example/browse/ABC-1`, stored and rendered unchanged, which the browser resolves relative to Friday's own origin. Require an explicit `http://` or `https://` authority, or persist the canonical URL, for ticket creation and backup restoration.
- [ ] **[P2] Propagate failed corporate backup downloads** (`skills/friday-corporate/SKILL.md:248-249`) — The backup command's final cleanup `|| rm -f "$tmp"` returns success whenever cleanup succeeds, so a failed download can look successful. Preserve a nonzero exit status after cleanup.

## M7 Convergence Backlog (Codex Pass 6)

Codex Pass 6 on c6f3c2e found **0 P1**, plus one new P2. Its other findings were already logged above.

- [ ] **[P2] Compare assignees structurally when recording changes** (src/lib/history.ts:48) — Comparing formatted display strings can miss an assignment change, for example replacing one person named Alice (person), Bob with two people named Alice and Bob. Compare the ordered kind/name pairs directly and use the formatted strings only for the event description.

## M8 Backlog (agent skill in the UI, six statuses)

- [ ] **[P2] Per-project extra statuses beyond the six** (`src/lib/task-status.mjs`) — Every board has the same six fixed statuses. Let a project add columns of its own, next to the six and never instead of them. Storage, the API, the CLI, exports, filters and backups all validate against the fixed list today.
- [ ] **[P3] Check the content type of plain Markdown exports in the CLI** (`bin/friday.mjs`, `exportMarkdown` and `bundle`) — `friday tasks export`, `projects export` and `bundle` without `--json` print or save any 200 response, so an HTML page from a proxy can overwrite an existing `--out` file. Check for `text/markdown` first, as `friday skill` does.

## M8 Convergence Backlog (Codex Pass 3)

Codex passes 1 and 2 found 0 P1; their P2/P3 findings were fixed with regression tests. Codex Pass 3 on `f19ac02` found **0 P1**, plus 2 P2 and 1 P3, left open (line numbers as of `f19ac02`):

- [ ] **[P2] Avoid unchecked history text when the denylist is unreadable** (`src/lib/history.ts:72`) — When migration v6 runs while the denylist is unreadable, `formerStatusNote()` stores the unchecked short wording ("Cancelled"/"Blocked"). If a denylist term later matches that wording, backup exports return 422. Use a neutral fallback when the list cannot be checked. Not reachable on the live data, which has no blocked or cancelled tasks.
- [ ] **[P2] Preserve existing CLI shortcuts against older Friday servers** (`bin/friday.mjs:577-580`) — A newer CLI talking to a schema-5 server breaks `friday tasks start` and `friday tasks done`, because the old API rejects `ongoing` and `completed`. Send `in_progress` and `done`, which both server versions accept.
- [ ] **[P3] Distinguish backlog from pending in cross-project task rows** (`src/components/Views.tsx:62`) — Deadlines and Assignments rows show the same unchecked checkbox for backlog and pending. Show the status icon or label there.
- [ ] **[P3] First-start migration and the backup size limit** — The restore path checks the backup byte limit after generating legacy-status history, but the first-start migration cannot be refused, so a workspace already near `FRIDAY_MAX_BACKUP_MB` could exceed it and `GET /backup` would return 422 until the limit is raised.

## M9 Convergence Backlog (Codex Pass 2)

Codex Pass 1 on `8fb2d3f` found 3 P1, 7 P2 and 1 P3; all 11 were fixed with regression tests in `e5af838`. Codex Pass 2 on `e5af838` found **0 P1**, plus 8 P2 and 1 P3. M10 fixed four of the P2; 4 P2 and 1 P3 are left open (line numbers as of `e5af838`):

- [ ] **[P2] Verify the requested skill variant before writing CLI output** (`bin/friday.mjs:585-591`) — Against an older server that ignores `?variant=alfred`, `friday skill --variant alfred --out SKILL.md` can write the corporate skill. Verify the returned Markdown matches the requested variant before printing or writing.
- [ ] **[P2] Restrict legacy ticket URL repair to previously valid URLs** (`src/lib/external-url.ts:22-24`) — `spellOutHost` normalizes any parseable HTTP(S) string rather than only legacy authority-less URLs, which can strip embedded newlines during backup restore. Check legacy URL constraints before repairing.
- [ ] **[P2] Protect existing files in Alfred's attachment download command** (`skills/friday-alfred/SKILL.md:333`) — Downloading directly to `./sketch.png` with `curl -sS` can overwrite an existing file on 401/404. Use `curl -fsS` into a temp file and move on success.
- [ ] **[P2] Propagate Alfred backup download failures after cleanup** (`skills/friday-alfred/SKILL.md:354-355`) — `|| rm -f "$tmp"` exits 0 when cleanup succeeds even if the backup download failed. Preserve a nonzero exit code after cleanup.
- [ ] **[P3] Compare recurring Markdown notes without trimming whitespace** (`src/lib/recurring-form.ts:28-33`) — `differs` trims both sides including Markdown notes, so leading-space edits (e.g. code blocks) can be treated as unchanged. Compare notes verbatim.

## M10 Convergence Backlog (Codex Pass 3)

Codex Pass 1 on `44deec0` found 1 P1, 9 P2 and 1 P3; all 11 were fixed with regression tests in `6c27d8c`. Codex Pass 2 on `6c27d8c` found 1 P1, 8 P2 and 1 P3; all 10 were fixed with regression tests in `88380d2`. Codex Pass 3 on `88380d2` found **0 P1**, plus 5 P2 and 1 P3, left open (line numbers as of `88380d2`):

- [ ] **[P2] Serialize subtask writes across task panel reopenings** (`src/components/Subtasks.tsx:21-30`) — `useSubtasks` creates a per-mount queue, so closing and reopening a task panel while a write is in flight lets a newer rename race an older queued write. Keep the write queue keyed by task ID at workspace scope.
- [ ] **[P2] Rebase recurring text from the successful PATCH response** (`src/components/RecurringPanel.tsx:77`) — If `api.updateRecurring` succeeds but the follow-up GET fails, the draft base is not updated from the PATCH response and a revert edit can be treated as unchanged. Apply the PATCH result directly to the draft base.
- [ ] **[P2] Prevent undo from making historical occurrences disappear** (`src/lib/recurring.ts:190`) — `recordIsFinal` checks cadence only, while `itemTimeline` omits paused schedules, dates before `scheduledSince`, and periods beyond 7 missed days; undoing such a row removes it from the pane. Make non-reopenable records read-only or keep an actionable row after undo.
- [ ] **[P2] Preserve offline layout choices written by another tab** (`src/lib/view-mode.ts:67-69`) — `seen()` overwrites shared localStorage with the server layout when this tab's cached entry is not pending, which can clobber an offline pending choice from another tab. Reconcile current localStorage before overwriting.
- [ ] **[P2] Advance subtask versions when their positions change** (`src/lib/storage/sqlite.ts:1003-1005`) — `numberSubtasks` updates `position` without bumping `updated_at`, so reorders/deletes leave sibling versions unchanged. Stamp `updated_at` on rows whose position changes.
- [ ] **[P3] Enforce single-line subtask titles during backup restore** (`src/lib/backup.ts:197-199`) — Backup validation uses generic `text` instead of the single-line stored-form constraint enforced by `subtaskTitle`. Validate restored titles against single-line rules.
