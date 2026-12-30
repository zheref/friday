---
name: friday
description: Read and write the user's local Friday workspace (projects, tasks, notes, decisions, cross-project links, attachments) through the `friday` CLI or the REST API at /api/v1. Use when the user asks you to check, pick up, update, or log work in Friday, to record a decision, or to pull a project's full context before starting work.
---

# Friday — local workspace for you and your agents

Friday is the user's local-first project/task tracker. It runs on their machine
(default `http://127.0.0.1:3000`) and stores everything in SQLite under
`$FRIDAY_DATA_DIR` (default `~/.friday-data`). **Never read or write the DB file
directly** — always go through the CLI or the REST API so validation and
attachments stay consistent.

## Connect

```bash
friday health                 # or: node <repo>/bin/friday.mjs health  /  npm run cli -- health
```

- Server URL: `--url <url>` or `FRIDAY_URL` (default `http://127.0.0.1:3000`).
- Help: `friday help` (everything) or `friday help <resource>` / `friday <resource> --help`.
- Exit codes: `0` ok · `1` API error (message on stderr) · `2` usage error · `3` server unreachable · `4` authentication required/failed.
- **Access token:** a Friday served on the LAN may require one. `friday health` reports `"authRequired": true` (health itself never needs a token). Use `FRIDAY_ACCESS_TOKEN` from your environment (preferred) or `--token`. On exit code `4`, ask the user for the token; never guess it, print it, or write it into tasks or notes.
- If unreachable, tell the user to run `npm run start` in the Friday repo. Don't start it yourself unless asked.
- Output is JSON (`--compact` for one line). Exports print Markdown; add `--json` to get `{ markdown, … }` instead. `--out <file>` writes either form to a file instead of stdout (`--json --out ctx.json` writes the JSON envelope).
- The CLI is stateless: it sends `FRIDAY_ACCESS_TOKEN` as a Bearer token on every call and keeps no session. `friday auth logout` can't revoke that token: to stop authenticating, unset the variable.
- Full reference (every endpoint, shape, error and limit): `docs/API.md` in the Friday repo.

## Start of work: load context

```bash
friday projects list                         # find the project: its id (prj_…) or codename; either works everywhere
friday projects export <projectId>           # FULL context as Markdown: overview, metadata, tasks by status, decisions, notes, links
friday tasks list --assignee agent:<you>     # what's assigned to you, across projects
friday tasks export <taskId>                 # one task as Markdown (tickets, a "Catch up" of recent history, body, attachments)
friday search "flaky deploy" --types task,note   # one ranked list across the workspace
friday bundle --projects prj_a,prj_b         # several projects as ONE Markdown doc (all when omitted)
friday projects update <projectId> --view board   # the layout the user sees (list|board); only when asked
```

Prefer `projects export` before starting non-trivial work — it is designed to be
pasted into a model context.

## Tasks

```bash
friday tasks create --project <id> --title "…" --body-file plan.md \
  --priority high --deadline 2027-01-15 --assignee agent:claude --assignee self
friday tasks start  <taskId>       # status → ongoing
friday tasks review <taskId>       # status → reviewing
friday tasks test   <taskId>       # status → testing
friday tasks done   <taskId>       # status → completed
friday tasks comment <taskId> "Waiting for …" --kind blocker   # stuck: say why (there is no blocked status)
friday tasks update <taskId> --body-file updated.md   # --body - reads stdin
friday tasks update <taskId> --assignee agent:claude  # replaces the assignee list
friday tasks update <taskId> --deadline none          # clears the deadline
friday tasks list --priority high,urgent --due overdue --tz America/Bogota
friday tasks update <taskId> --category backend --effort M --estimate "2h 30m" --agent "Claude Code"   # none clears
friday tasks list --unassigned --status pending       # up for grabs
```

- Status, in board order: `backlog` (not committed to) | `pending` (committed, not started) | `ongoing` | `reviewing` | `testing` | `completed`. Older names (`todo`, `in_progress`, `done`, `blocked`, `cancelled`) are translated; answers use the six.
- Priority: `low | medium | high | urgent`
- Filters: `--project`, `--status`, `--priority`, `--assignee kind[:name]` or `--unassigned`, `--due overdue|today|week|none` (with `--today YYYY-MM-DD` / `--tz Area/City`), `--category`, `--effort XS,S,M,L,XL`, `--agent`, `--q`.
- Assignee: `kind:name`, kind ∈ `self` (the user) | `agent` (an AI agent) | `person` (another human). `self` alone means the user.

```bash
friday tasks comment <taskId> "Retries work; tests next"               # --kind comment|update|blocker|scope|decision|note
friday tasks comment <taskId> "Waiting for staging access" --kind blocker
friday tasks history list <taskId> --limit 20       # newest first; changes and ticket links are recorded as `event`
friday tasks history edit <taskId> <entryId> "…"    # or: history delete (soft)
friday tickets add <taskId> ABC-123                 # or owner/repo#45, or a Jira / GitHub URL
friday tickets list <taskId>                        # friday tickets remove <taskId> <ticketId>
friday prs add <taskId> https://github.com/acme/api/pull/42 --title "…"      # prs list | remove
friday sessions add <taskId> <url> --label "…"      # the AI session that worked on it; sessions list | remove
```

### Subtasks

```bash
friday subtasks add <taskId> "Write the test" "Fix it"     # one or more, added in order (--done: already done)
friday subtasks list <taskId>
friday subtasks done <taskId> <subtaskId>                 # undone reopens it
friday subtasks update <taskId> <subtaskId> --title "…" --position 0
friday subtasks reorder <taskId> <subtaskId> <subtaskId>   # every one of them, in the new order
friday subtasks remove <taskId> <subtaskId>
```

Break work with clear steps into subtasks and tick them as you go: every view shows the progress.
Ticking all of them doesn't complete the task; `tasks done` does.

- Bodies are Markdown. Keep acceptance criteria as `- [ ]` checklists and tick them as you go.

## Recurring items (separate from tasks)

```bash
friday recurring due --window week                  # overdue, due and coming up, in every project
friday recurring done <id> --note "…"               # the period due now; --period YYYY-MM-DD names another
friday recurring skip <id>                          # undo <id> <YYYY-MM-DD> reopens it
friday recurring create --project <id> --title "Weekly status" --cadence weekly --weekdays fri --time 16:00
friday recurring list --project <id>                # get | update | delete <id>
```

Mark an item only when the user asked, or when you did that item's work, and name the period with `--period`
(its `periodKey` in `recurring due`). Being due is not a reason; marking a recorded period again replaces it.

## Notes, decisions, links, attachments

```bash
friday notes create --project <id> --title "Investigation: flaky test" --body-file notes.md
friday decisions create --project <id> --title "Use node:sqlite" \
  --context "…" --decision "…" --consequences "…"          # status defaults to accepted
friday decisions update <decisionId> --status superseded
friday links create --from <projectId> --to <otherProjectId> --kind depends_on --note "…"
friday attachments upload ./report.pdf --project <id> [--task <taskId>]
friday attachments download <attachmentId> --out ./report.pdf
friday attachments preview <attachmentId>     # first 256 KB of a text file, to stdout
friday attachments limits                     # upload cap before you try a large file
friday links get <linkId>
```

Link kinds: `relates_to | depends_on | blocks | duplicates | parent_of`.
Decision status: `proposed | accepted | superseded | rejected`.

## Workspace: seed and backup

```bash
friday seed                                  # sample workspace on an EMPTY Friday (refuses otherwise; --force adds alongside)
friday backup export --out backup.json       # every record as JSON (attachment metadata only)
friday backup import backup.json             # validates, then restores into an EMPTY workspace
friday backup import backup.json --replace   # DESTRUCTIVE: replaces the whole workspace, so only on the user's explicit request
friday backup limits                         # the largest backup this server restores
```

Backups hold attachment **metadata**; the files stay in `$FRIDAY_DATA_DIR/attachments`.
A restore brings an attachment back only if its file is still there (same SHA-256) and
lists the rest as `skippedAttachments`. **`--replace` permanently deletes every attachment
file the backup doesn't keep** (the JSON holds no file contents): copy
`$FRIDAY_DATA_DIR/attachments` first. A replace bumps the workspace epoch, so open
browser tabs reload instead of writing into the restored data.

## Etiquette for agents

1. **Read before write.** Export the project or task first; don't duplicate existing tasks.
2. **Claim work explicitly.** Add yourself (`agent:<name>`) and set `ongoing` when you start, then `reviewing` and `testing` as it moves on; `completed` only when acceptance criteria are met and it passed testing.
3. **Log the why.** Non-obvious choices go in `decisions`; findings and scratch go in `notes`.
4. **Don't delete** projects, tasks, notes or files unless the user asked. Move a dropped task to `backlog` and comment why.
5. **Use codenames.** Never write employer, client or customer names in free text. Ticket, pull request and session links are exempt: store the real URLs. A 422 "privacy denylist" answer means a protected name was in the text: rewrite it with the codename.
6. **Never put secrets** (tokens, passwords) in task bodies, notes or attachments.

## REST API (if the CLI isn't available)

Base `http://127.0.0.1:3000/api/v1`. JSON in, `{ "data": … }` out; errors are `{ "error": { "message" } }` with 4xx/5xx.
Writes need `Content-Type: application/json` (uploads: `multipart/form-data`); unknown fields are rejected with a 400 that lists the allowed ones.
On a gated server send `Authorization: Bearer $FRIDAY_ACCESS_TOKEN`.

| Resource | Endpoints |
|---|---|
| health | `GET /health` → `{ ok, version, storage, authRequired }` (no auth) |
| search | `GET /search?q=&types=task,note&projectId=&limit=50` |
| export | `GET /export?projectIds=a,b` (one Markdown doc; `?format=json`) |
| auth | `POST /auth/login {token}` (sets session cookie) · `POST /auth/logout` · `GET /auth/session` |
| seed | `POST /seed` (`?force=1`) |
| backup | `GET /backup` · `POST /backup` (`?mode=replace`) · `GET /backup/limits` |
| projects | `GET/POST /projects` · `GET/PATCH/DELETE /projects/:id` (`?include=context`; `viewMode` is `list` or `board`) · `GET /projects/:id/export` (Markdown; `?format=json`) |
| tasks | `GET /tasks?projectId=&status=a,b&priority=&assignee=agent:claude|none&due=&today=&tz=&q=` · `POST /tasks` (or `POST /projects/:id/tasks`) · `GET/PATCH/DELETE /tasks/:id` · `GET /tasks/:id/export` |
| task subtasks | `GET/POST /tasks/:id/subtasks` (`{title,done?}`, `{titles:[]}` or `{items:[{title,done?}]}`) · `PATCH/DELETE /tasks/:id/subtasks/:subtaskId` (`{title?,done?,position?}`) · `POST …/:subtaskId/done` and `…/undone` · `POST /tasks/:id/subtasks/reorder` (`{ids}`) |
| task tickets | `GET/POST /tasks/:id/tickets` (`{input}` or `{provider,key,url?}`) · `DELETE /tasks/:id/tickets/:ticketId` |
| task pull requests | `GET/POST /tasks/:id/prs` (`{url,key?,title?}`) · `DELETE /tasks/:id/prs/:prId` |
| task sessions | `GET/POST /tasks/:id/sessions` (`{url,label?}`) · `DELETE /tasks/:id/sessions/:sessionId` |
| recurring | `GET/POST /projects/:id/recurring` · `GET/PATCH/DELETE /recurring/:id` · `GET /recurring/due?window=today|week` · `POST /recurring/:id/occurrences` (`{status,periodKey?,note?}`) · `DELETE /recurring/:id/occurrences/:periodKey` |
| agent skills | `GET /skill?variant=corporate|alfred` |
| task history | `GET/POST /tasks/:id/history` (`?kind=&limit=&includeDeleted=1`; `{kind?,body}`) · `PATCH/DELETE /tasks/:id/history/:entryId` |
| notes | `GET /notes?projectId=` · `POST /notes` · `GET/PATCH/DELETE /notes/:id` |
| decisions | `GET /decisions?projectId=` · `POST /decisions` · `GET/PATCH/DELETE /decisions/:id` |
| links | `GET /links?projectId=` · `POST /links` · `GET/DELETE /links/:id` |
| attachments | `GET /attachments?projectId=&taskId=` · `POST /attachments` (form: `file`, `projectId`, `taskId?`) · `GET /attachments/limits` · `GET/DELETE /attachments/:id` · `GET /attachments/:id/content` (`?download`, `?preview=text`) |

```bash
curl -s -X POST localhost:3000/api/v1/tasks -H 'content-type: application/json' \
  -d '{"projectId":"prj_…","title":"Draft spec","assignees":["agent:claude"],"priority":"high"}'
```
