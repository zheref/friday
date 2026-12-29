# Friday REST API (v1)

Every endpoint Friday serves, with its parameters, request and response shapes, errors, limits and
the `friday` CLI command that calls it. The CLI (`bin/friday.mjs`) covers 100% of these endpoints;
`test/m5-cli.test.ts` fails if an endpoint exists without a command or without a section here.

Base URL: `http://127.0.0.1:3000/api/v1` by default (`FRIDAY_URL` / `--url` for the CLI). The CLI
takes the server address only: a URL with a `?query`, a `#fragment`, credentials, or a scheme
other than http/https is a usage error (exit 2).

## Conventions

**Envelope.** Successful JSON responses are `{ "data": … }`. `GET /health` is the one exception:
it returns its object bare. Markdown exports return `text/markdown` unless `?format=json`.

**Errors.** Every error is JSON:

```json
{ "error": { "message": "\"title\" is required", "details": {}, "issues": [], "code": "not_found" } }
```

Only `message` is always present. `issues` (up to 100 strings) comes with backup validation
failures. `details` holds structured extras such as `{ maxBytes }`. `code` is set for storage errors.

| Status | Meaning |
|---|---|
| 400 | Invalid input: unknown field, bad id, bad enum, bad date, malformed JSON or multipart, invalid backup |
| 401 | Authentication required or the token was rejected (`WWW-Authenticate: Bearer realm="friday"`) |
| 403 | Cross-site write refused (same-origin guard) |
| 404 | Record not found |
| 409 | Conflict: stale workspace epoch, non-empty workspace on restore/seed, or a storage conflict |
| 413 | Body over a size limit (`details.maxBytes` says which) |
| 415 | Wrong `Content-Type` (JSON endpoints need `application/json`; upload needs `multipart/form-data`) |
| 422 | A write holds a name on the [privacy denylist](#privacy-denylist); or the workspace can't be exported as a valid backup, or the backup is over `FRIDAY_MAX_BACKUP_MB` |
| 429 | Too many failed logins (`Retry-After` seconds) |
| 500 / 503 | Server or storage failure (503 also from the service worker when the browser is offline: `x-friday-offline: 1`) |

**Authentication.** Loopback clients are trusted unless the access gate is strict. With an access
token configured (`FRIDAY_ACCESS_TOKEN`, or `FRIDAY_LAN_ENV_FILE` for LAN deployments), clients
send either:

- `Authorization: Bearer <token>` (agents, the CLI), or
- the HttpOnly session cookie set by `POST /auth/login` (browsers).

Responses from a gated server carry `x-friday-auth: required` and `cache-control: private, no-store`.
`/health` and `/auth/*` are public. The same-origin write guard still applies to them.

**Workspace epoch.** Every API response carries `x-friday-epoch: <n>`. A restore that replaces
the workspace raises the epoch. A write that sends `x-friday-epoch` lower than the current one is
refused with 409, so a tab still showing the old workspace can't write into the new one. Agents
may omit the header, and writes without it are never refused for staleness.

**Same-origin guard.** Browser writes from another site (`Origin` / `Sec-Fetch-Site: cross-site`)
get 403. Clients that send no `Origin`, such as the CLI and curl, pass.

**Projects by id or codename.** Every project has a unique `codename`: a lowercase slug matching
`^[a-z0-9][a-z0-9-]{0,62}$`. Wherever a project is named, its codename works in place of its
`prj_…` id: `/projects/{id}`, `/projects/{id}/export`, and every `projectId`, `fromProjectId`,
`toProjectId`, `?projectId=` and `?projectIds=`. An unknown codename gets 404 in a path or in
`projectIds`, and 400 elsewhere. Responses always carry the `prj_…` id.

<a id="privacy-denylist"></a>**Privacy denylist (optional).** Names that must never be stored
here (employers, clients, people) can be listed in a file on the server:
`~/.config/friday/denylist.txt`, or the path in `FRIDAY_DENYLIST_FILE`. One term per line; blank
lines and lines starting with `#` are ignored. Every write is then checked: all text in JSON bodies
(including restored backups), attachment filenames, and what Friday derives from them (a codename
made from a name, or the `me` that `self` stands for), but not file contents. Case is ignored in any
script (`Straße` also matches `STRASSE`), and so are invisible characters. A match is refused with 422
and nothing is stored:

```json
{ "error": { "message": "Request blocked by privacy denylist: use project codenames instead of protected names." } }
```

The answer never says which term matched. Terms match anywhere in a text, so a very short one also
blocks words that contain it. Edits to the file apply at the next write, without a restart. With no
file there is no check; a file that exists but can't be read refuses writes with 503.

A name can be listed after it was stored. You can still edit or delete those records, and the events
Friday records meanwhile say `[protected name]` instead. `GET /backup` answers 422 until they are
gone, with `issues` naming each record and field (never the text). Deleting a history entry that holds
such a name erases its text for good; this also works on events and on entries already deleted. While
the list can't be read, deleting a history entry answers 503, since the server can't tell which it is.
Ids, checksums and the API's own words (a `status`, `priority`, `kind` or `provider`) are never matched.

**Limits.**

| Limit | Value | Env |
|---|---|---|
| JSON body | 1 MiB | — |
| Text fields (`body`, `description`, `context`…) | 200,000 chars | — |
| `name` / `title` | 200 / 300 chars | — |
| Link `note` | 2,000 chars | — |
| Ticket `title` / `url` | 300 / 2,000 chars | — |
| History `body` / `limit` | 20,000 chars / 1–500 (default: all) | — |
| `metadata` | 64 KiB serialized, 32 levels deep | — |
| `assignees` | 20 entries, names ≤ 120 chars | — |
| Search `q` / `limit` | 200 chars / 1–200 (default 50) | — |
| Upload | 50 MB | `FRIDAY_MAX_UPLOAD_MB` |
| Bundle export | 8 MB | `FRIDAY_MAX_BUNDLE_MB` |
| Backup export / restore | 100 MB | `FRIDAY_MAX_BACKUP_MB` |
| Text preview | 256 KiB | — |

**Ids.** The prefix gives the type: `prj_`, `tsk_`, `note_`, `dec_`, `lnk_`, `att_`, `tkt_`, `hst_`. Timestamps
are ISO-8601 UTC. A `deadline` is `YYYY-MM-DD`, an ISO datetime, or `null`.

**Enums.**

| Field | Values |
|---|---|
| Project status | `active` `paused` `completed` `archived` |
| Task status | `backlog` `pending` `ongoing` `reviewing` `testing` `completed` ([details](#task-statuses)) |
| Priority | `low` `medium` `high` `urgent` |
| Assignee kind | `self` `agent` `person`, written as `{ "kind": "agent", "name": "claude" }` or the string `"agent:claude"` |
| Decision status | `proposed` `accepted` `superseded` `rejected` |
| Link kind | `relates_to` `depends_on` `blocks` `duplicates` `parent_of` |
| Ticket provider | `jira` `github` |
| History kind | `comment` `update` `blocker` `scope` `decision` `note`; `event` is written by Friday only |

**CLI exit codes.**

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | API error (`HTTP <status>: <message>` on stderr) |
| 2 | usage error |
| 3 | server unreachable |
| 4 | authentication required or failed |

## Service & access

### GET /api/v1/health

Unauthenticated liveness probe. Returns 200, or 503 when storage is down. It never includes
paths, counts or the token.

```json
{ "ok": true, "version": "0.1.0", "storage": { "ok": true, "backend": "sqlite", "schemaVersion": 6 }, "authRequired": false }
```

CLI: `friday health`

### GET /api/v1/skill

The corporate agent skill (`skills/friday-corporate/SKILL.md`) as `text/markdown`, read from the
server's checkout on every request. `?download=1` sends it as an attachment named `SKILL.md`. It
needs the token like every other route. In the app: **Agent skill** in the sidebar.

CLI: `friday skill [--out SKILL.md]`

### GET /api/v1/auth/session

Is this client authenticated? Returns
`{ data: { authRequired, authenticated, via: "open" | "loopback" | "bearer" | "session" | null } }`.

CLI: `friday auth status`

### POST /api/v1/auth/login

Body `{ "token": "…" }` (≤ 4 KiB). With a valid token it sets the signed, HttpOnly, SameSite=Lax
session cookie and returns `{ data: { authenticated: true, authRequired: true } }`.

| Error | When |
|---|---|
| 401 | Wrong token |
| 429 | Throttled after repeated failures |
| 503 | Gate misconfigured |

With no gate configured it returns `authRequired: false`. The CLI checks the token only and keeps
no cookie: it sends the Bearer header on every call instead.

CLI: `friday auth login` (token from `FRIDAY_ACCESS_TOKEN` or `--token`)

### POST /api/v1/auth/logout

Clears the session cookie. Returns `{ data: { authenticated: false } }`.

CLI: `friday auth logout`. The CLI is stateless: it sends the Bearer token on every call, so
logout can't revoke anything for it. The command says so, and to unset `FRIDAY_ACCESS_TOKEN`
(or stop passing `--token`) to stop authenticating.

### POST /api/v1/seed

Loads the sample workspace and returns 201 `{ data: { projects: Project[], … } }`. A workspace
that already has projects gets 409, unless `?force=1` adds the samples anyway.

CLI: `friday seed [--force]`

## Projects

`Project = { id, codename, name, description (Markdown), status, metadata, createdAt, updatedAt }`

### GET /api/v1/projects

Query: `status` (comma-separated project statuses). Returns `{ data: Project[] }`.

CLI: `friday projects list [--status active,paused]`

### POST /api/v1/projects

Body `{ name (required, ≤200), codename?, description?, status?, metadata? }`. Returns 201
`{ data: Project }`. Without a `codename`, a unique one is derived from the name (`-2`, `-3`, … when
taken). A malformed codename gets 400 and one already in use 409.

CLI: `friday projects create --name <s> [--codename] [--description] [--status] [--meta k=v]`

### GET /api/v1/projects/{id}

`{id}` is the project's id or codename. Returns `{ data: Project }`. With `?include=context` it returns the full project context instead:
`{ project, tasks, notes, decisions, links, attachments }`.

CLI: `friday projects get <id> [--context]`

### PATCH /api/v1/projects/{id}

Body: any of `name`, `codename`, `description`, `status`, `metadata`. Unknown fields get 400, a
codename in use 409. Returns `{ data: Project }`. Renaming a project keeps its codename.

CLI: `friday projects update <id> [--name] [--codename] [--description] [--status] [--meta k=v]`

### DELETE /api/v1/projects/{id}

Deletes the project and everything in it: tasks, notes, decisions, links, and attachments with
their files. Returns `{ data: { id, deleted: true } }`.

CLI: `friday projects delete <id>`

### GET /api/v1/projects/{id}/export

Returns the full project context as `text/markdown`. Options:

- `?download` adds `Content-Disposition: attachment`.
- `?format=json` returns `{ data: { markdown, context } }`.

CLI: `friday projects export <id> [--out file] [--json]` (`--json --out` writes the JSON envelope)

## Tasks

`Task = { id, projectId, title, body, status, priority, deadline, assignees: { kind, name }[], tickets: TaskTicket[], createdAt, updatedAt }`

<a id="task-statuses"></a>Every board has the same six statuses, in this order. Only `completed`
counts as finished; the rest are open. A new task is `pending` unless you say otherwise.

| Status | Label | Meaning |
|---|---|---|
| `backlog` | Backlog | Not committed to yet |
| `pending` | Pending | Committed to, not started |
| `ongoing` | Ongoing | In progress |
| `reviewing` | Reviewing | In review by peers or self |
| `testing` | Testing | In QA |
| `completed` | Completed | Passed testing |

**Older statuses** are still accepted wherever a status is (create, update, `?status=`, restore), in
any case and with spaces, hyphens or underscores. Answers always use the six.

| Sent | Stored | Also |
|---|---|---|
| `todo`, `to do` | `pending` | |
| `in_progress`, `in progress` | `ongoing` | |
| `done` | `completed` | |
| `blocked` | `ongoing` | a `blocker` history entry, unless the task already has one |
| `cancelled` | `backlog` | an `event` history entry saying it was cancelled |

Databases from before the six statuses are migrated the same way when the server first opens them.
Lists and exports show active work first: ongoing, reviewing, testing, pending, backlog, completed.

### GET /api/v1/tasks

Every filter is optional, and filters combine with AND.

| Param | Meaning |
|---|---|
| `projectId` | One project (id or codename) |
| `status` | Comma-separated [task statuses](#task-statuses) |
| `priority` | Comma-separated priorities |
| `assignee` | `agent` (kind), `agent:claude` (kind:name), or `none` (unassigned) |
| `due` | `overdue`, `today`, `week`, `none` (no deadline) or `all` |
| `today` | `YYYY-MM-DD`: the day `due` is relative to (default: today in `tz`, else the server's zone) |
| `tz` | IANA zone the datetime deadlines and the default `today` are read in |
| `q` | Text match on title/body (≤ 200 chars) |

Returns `{ data: Task[] }`.

CLI: `friday tasks list [--project] [--status] [--priority] [--assignee | --unassigned] [--due] [--today] [--tz] [--q]`

### POST /api/v1/tasks

Body `{ projectId, title (≤300), body?, status?, priority?, deadline?, assignees? }`. Returns
201 `{ data: Task }`.

CLI: `friday tasks create --project <id> --title <s> [--body | --body-file] [--status] [--priority] [--deadline] [--assignee kind:name]`

### GET /api/v1/tasks/{id}

Returns `{ data: Task }`.

CLI: `friday tasks get <id>`

### PATCH /api/v1/tasks/{id}

Body: any of `projectId` (move the task), `title`, `body`, `status`, `priority`, `deadline`
(`null` clears it), `assignees` (replaces the list). Returns `{ data: Task }`. Changes to
`status`, `priority`, `deadline`, `assignees` or `projectId` are recorded as `event` entries in the
task's history.

CLI: `friday tasks update <id> …`, or `friday tasks start|review|test|done|block <id>`

### DELETE /api/v1/tasks/{id}

Deletes the task. Its attachments are detached from it and stay on the project. Returns
`{ data: { id, deleted: true } }`.

CLI: `friday tasks delete <id>`

### GET /api/v1/tasks/{id}/export

Returns one task as `text/markdown`. Accepts `?download` and `?format=json` (`{ markdown, … }`).
Linked tickets are on a `Ticket:` line near the top. A task with history has a `## Catch up`
section: its latest blockers first, then its 10 latest entries.

CLI: `friday tasks export <id> [--out file] [--json]`

## Task tickets

`TaskTicket = { id, taskId, provider: "jira" | "github", key, url, title, createdAt }`. A ticket is a
reference only: Friday never contacts Jira or GitHub. Tasks carry theirs in `tickets`. Linking and
unlinking each record an `event` in the task's history.

### GET /api/v1/tasks/{id}/tickets

Returns `{ data: TaskTicket[] }`, oldest link first.

CLI: `friday tickets list <taskId>`, or `friday tasks ticket list <taskId>`

### POST /api/v1/tasks/{id}/tickets

Body: either `{ input, title? }`, where `input` is one of these references,

| `input` | `provider` · `key` · `url` |
|---|---|
| `ABC-123` | jira · `ABC-123` · `null` |
| `https://jira.example.com/browse/ABC-123` | jira · `ABC-123` · that URL |
| `owner/repo#45` | github · `owner/repo#45` · its github.com issue URL |
| `https://github.com/owner/repo/issues/45` (or `/pull/45`) | github · `owner/repo#45` · that URL |

or the explicit `{ provider, key, url?, title? }`. URLs must be http(s). Returns 201
`{ data: TaskTicket }`. An unrecognized reference gets 400; a ticket the task already has gets 409.

CLI: `friday tickets add <taskId> <reference> [--title <s>]`, or
`friday tickets add <taskId> --provider jira --key ABC-123 [--ticket-url <url>]`
(also as `friday tasks ticket add …`)

### DELETE /api/v1/tasks/{id}/tickets/{id}

The second id is the ticket's `tkt_…`. Returns `{ data: { id, deleted: true } }`.

CLI: `friday tickets remove <taskId> <ticketId>`, or `friday tasks ticket remove …`

## Task history

`TaskHistoryEntry = { id, taskId, kind, body (Markdown), createdAt, updatedAt, deletedAt }`

### GET /api/v1/tasks/{id}/history

Newest first.

| Param | Meaning |
|---|---|
| `kind` | Comma-separated history kinds |
| `limit` | 1–500 (default: every entry) |
| `includeDeleted=1` | Also entries that were deleted (`deletedAt` set) |

Returns `{ data: TaskHistoryEntry[] }`.

CLI: `friday tasks history list <taskId> [--kind] [--limit] [--include-deleted]`

### POST /api/v1/tasks/{id}/history

Body `{ body (required, ≤20,000), kind? }`; `kind` defaults to `comment` and can't be `event`.
Returns 201 `{ data: TaskHistoryEntry }`.

CLI: `friday tasks history add <taskId> "text" [--kind]`, or `friday tasks comment <taskId> "text" [--kind]`

### PATCH /api/v1/tasks/{id}/history/{id}

The second id is the entry's `hst_…`. Body: any of `body`, `kind`. Returns
`{ data: TaskHistoryEntry }`. An `event` gets 400, a deleted entry 404.

CLI: `friday tasks history edit <taskId> <entryId> ["text"] [--kind]`

### DELETE /api/v1/tasks/{id}/history/{id}

Soft delete: sets `deletedAt`. The text stays in the database, in `?includeDeleted=1` and in
backups. Returns `{ data: { id, deleted: true } }`. An `event` gets 400. An entry that holds a name on
the [privacy denylist](#privacy-denylist) is different: its text is erased, whatever its kind.

CLI: `friday tasks history delete <taskId> <entryId>`

## Notes

`Note = { id, projectId, title, body, createdAt, updatedAt }`

### GET /api/v1/notes

Query: `projectId`. Returns `{ data: Note[] }`.

CLI: `friday notes list [--project <id>]`

### POST /api/v1/notes

Body `{ projectId, title (≤300), body? }`. Returns 201 `{ data: Note }`.

CLI: `friday notes create --project <id> --title <s> [--body | --body-file]`

### GET /api/v1/notes/{id}

Returns `{ data: Note }`.

CLI: `friday notes get <id>`

### PATCH /api/v1/notes/{id}

Body: any of `title`, `body`. Returns `{ data: Note }`.

CLI: `friday notes update <id> [--title] [--body | --body-file]`

### DELETE /api/v1/notes/{id}

Returns `{ data: { id, deleted: true } }`.

CLI: `friday notes delete <id>`

## Decisions

`Decision = { id, projectId, title, status, context, decision, consequences, decidedAt, createdAt, updatedAt }`

### GET /api/v1/decisions

Query: `projectId`. Returns `{ data: Decision[] }`.

CLI: `friday decisions list [--project <id>]`

### POST /api/v1/decisions

Body `{ projectId, title (≤300), status?, context?, decision?, consequences?, decidedAt? }`.
Returns 201 `{ data: Decision }`.

CLI: `friday decisions create --project <id> --title <s> [--status] [--context] [--decision] [--consequences]`

### GET /api/v1/decisions/{id}

Returns `{ data: Decision }`.

CLI: `friday decisions get <id>`

### PATCH /api/v1/decisions/{id}

Body: any of `title`, `status`, `context`, `decision`, `consequences`, `decidedAt`. Returns
`{ data: Decision }`.

CLI: `friday decisions update <id> …`

### DELETE /api/v1/decisions/{id}

Returns `{ data: { id, deleted: true } }`.

CLI: `friday decisions delete <id>`

## Links (between projects)

`ProjectLink = { id, fromProjectId, toProjectId, kind, note, createdAt }`

### GET /api/v1/links

Query: `projectId` (links from **or** to it). Returns `{ data: ProjectLink[] }`.

CLI: `friday links list [--project <id>]`

### POST /api/v1/links

Body `{ fromProjectId, toProjectId, kind?, note? (≤2000) }`. Returns 201 `{ data: ProjectLink }`.
A self-link or a duplicate gets 400/409.

CLI: `friday links create --from <id> --to <id> [--kind] [--note]`

### GET /api/v1/links/{id}

Returns `{ data: ProjectLink }`.

CLI: `friday links get <id>`

### DELETE /api/v1/links/{id}

Returns `{ data: { id, deleted: true } }`.

CLI: `friday links delete <id>`

## Attachments

`Attachment = { id, projectId, taskId, filename, mimeType, size, sha256, createdAt }`. The file
bytes live in `$FRIDAY_DATA_DIR/attachments`.

### GET /api/v1/attachments

Query: `projectId`, `taskId`. Returns `{ data: Attachment[] }`.

CLI: `friday attachments list [--project] [--task]`

### POST /api/v1/attachments

`multipart/form-data` with `file` (required), `projectId` (required) and `taskId` (optional; it
must belong to the project). The whole body is capped at `FRIDAY_MAX_UPLOAD_MB`. The server cleans
the filename down to a safe basename. Returns 201 `{ data: Attachment }`.

| Error | When |
|---|---|
| 413 | Over the cap |
| 415 | Not multipart |

CLI: `friday attachments upload <file> --project <id> [--task <id>]`

### GET /api/v1/attachments/limits

Returns `{ data: { maxBytes, textPreviewBytes, inlineImageTypes: string[] } }`.

CLI: `friday attachments limits`

### GET /api/v1/attachments/{id}

Returns the metadata, `{ data: Attachment }`.

CLI: `friday attachments get <id>`

### DELETE /api/v1/attachments/{id}

Deletes the row and its file. Returns `{ data: { id, deleted: true } }`.

CLI: `friday attachments delete <id>`

### GET /api/v1/attachments/{id}/content

Returns the file's bytes. By default, safe types are served `inline`: images, PDF, and text
(always as `text/plain`). Anything else is served as an attachment. Every response has
`X-Content-Type-Options: nosniff` and a restrictive CSP.

- `?download` forces `Content-Disposition: attachment`.
- `?preview=text` returns the first 256 KiB as UTF-8 text, with `x-friday-truncated: 1|0` and
  `x-friday-total-bytes`.

CLI: `friday attachments download <id> [--out path]` · `friday attachments preview <id>`

## Export & search

### GET /api/v1/export

Returns several projects as **one** Markdown document. Each project section has its tasks, notes,
decisions, links and attachment list.

| Param | Meaning |
|---|---|
| `projectIds=a,b` | Exactly these projects (ids or codenames), in this order (all projects when omitted; unknown id → 404) |
| `format=json` | `{ data: { markdown, projectIds, bytes } }` |
| `download` | `Content-Disposition: attachment` |

The response carries `x-friday-bundle-projects: <n>`. A bundle over `FRIDAY_MAX_BUNDLE_MB` gets
413 with `details.maxBytes`.

CLI: `friday bundle [--projects a,b] [--out file.md] [--json]`

### GET /api/v1/search

One ranked list across the workspace, using the command palette's ranking.

| Param | Meaning |
|---|---|
| `q` | Required, ≤ 200 chars |
| `types` | Comma-separated `project,task,note,decision,link` |
| `projectId` | Limit to one project |
| `limit` | 1–200, default 50 |

Returns `{ data: { type, id, projectId, title, meta, snippet, score }[] }`.

CLI: `friday search <words…> [--types] [--project] [--limit]`

## Backup & restore

The backup format is `{ format: "friday-backup", version: 1, exportedAt, app: { name, version,
schemaVersion }, projects, tasks, notes, decisions, links, attachments, tickets, history }`.
Backups made before codenames, tickets and history existed still restore: `tickets` and `history`
may be absent, a project without a `codename` gets one derived from its name, and
[older task statuses](#task-statuses) are translated.

A backup holds up to 100,000 rows per collection, and up to 200,000 in `history`: translating older
statuses adds at most one entry per task, so a workspace that was at the limit can still be backed up.
A restore that would leave a workspace too large to back up again is refused, and changes nothing.

**Attachments in backups.** A backup holds attachment *metadata* only. The file bytes stay in
`$FRIDAY_DATA_DIR/attachments`. On restore, an attachment row comes back only when its file is
already in this server's attachments folder with the same SHA-256. Every other row is listed in
`skippedAttachments`. When you move machines, copy the attachments folder as well as the JSON.

### GET /api/v1/backup

Returns the full workspace as backup JSON (`no-store`). With `?download` it is sent as
`friday-backup-YYYY-MM-DD.json`. The server validates the snapshot first with the same rules a
restore uses. It answers 422 with `issues` if the workspace holds records a restore would reject,
if names on the [privacy denylist](#privacy-denylist) are stored in it (`issues` says where), or if the
backup is over `FRIDAY_MAX_BACKUP_MB`, so a downloaded backup can always be restored.

CLI: `friday backup export [--out file.json]`

### POST /api/v1/backup

Restores a backup. The body is the backup JSON with `Content-Type: application/json`, capped at
`FRIDAY_MAX_BACKUP_MB`. Into an empty workspace it restores directly. A non-empty workspace needs
`?mode=replace`, which deletes everything first. The restore runs in a single transaction:
everything changes, or nothing does.

Returns 201:

```json
{
  "data": {
    "mode": "empty",
    "imported": { "projects": 2, "tasks": 14, "notes": 3, "decisions": 1, "links": 1, "attachments": 2 },
    "skippedAttachments": [{ "id": "att_…", "filename": "x.pdf", "reason": "file not on disk" }]
  }
}
```

`mode` is `"empty"` or `"replace"`. A replace raises the workspace epoch: open tabs reload, and
their stale writes get 409. Send `x-friday-epoch` with the epoch you checked the workspace under
(the restore dialog sends the one its counts were read under): if the workspace was replaced
since, the restore is refused with 409 instead of wiping a workspace nobody reviewed.

> **Replace permanently deletes attachment files.** After a replace, every file in
> `$FRIDAY_DATA_DIR/attachments` that the incoming backup doesn't keep is removed from disk.
> JSON backups hold no file contents, so they can't bring those files back. Copy the
> `FRIDAY_DATA_DIR/attachments` folder before replacing.

| Error | When |
|---|---|
| 400 | Invalid JSON, or an invalid backup (with `issues`) |
| 409 | Non-empty workspace without `mode=replace` |
| 413 | Over `FRIDAY_MAX_BACKUP_MB`, or the restored workspace's own backup would be (older statuses add history) |
| 415 | Not JSON |

CLI: `friday backup import <file.json> [--replace]`

### GET /api/v1/backup/limits

Returns what a restore accepts: `{ data: { maxBytes, format: "friday-backup", version: 1 } }`.
The restore dialog checks a chosen file against these values before uploading it. With `?counts` the
answer also has `counts: { tickets, history }`: every one stored, deleted entries included.

CLI: `friday backup limits`

## Server environment

| Variable | Meaning |
|---|---|
| `FRIDAY_DATA_DIR` | Data folder (default `~/.friday-data`): `friday.db`, `attachments/` |
| `FRIDAY_PORT` | Port for `scripts/serve.mjs` |
| `FRIDAY_HOSTNAME` | Hostname for `scripts/serve.mjs` |
| `FRIDAY_ACCESS_TOKEN` | Access gate token (server); Bearer token (CLI) |
| `FRIDAY_LAN_ENV_FILE` | Access gate config for a LAN deployment |
| `FRIDAY_AUTH_LOOPBACK` | Loopback trust when gated |
| `FRIDAY_TLS_CERT` / `FRIDAY_TLS_KEY` | PEM certificate and key files: `scripts/serve.mjs` also serves HTTPS (from the environment or `FRIDAY_LAN_ENV_FILE`) |
| `FRIDAY_TLS_PORT` | HTTPS port (default `3131`) |
| `FRIDAY_DENYLIST_FILE` | Privacy denylist (default `~/.config/friday/denylist.txt`) |
| `FRIDAY_MAX_UPLOAD_MB` | Upload cap |
| `FRIDAY_MAX_BUNDLE_MB` | Bundle export cap |
| `FRIDAY_MAX_BACKUP_MB` | Backup export / restore cap |
| `FRIDAY_URL` | CLI only: the server to talk to |

## Offline & the service worker

The installed PWA caches only the public app shell: pages hold no workspace data. It also caches
`/offline`, the manifest, the icons and hashed `/_next/static` assets.

It **never** caches `/api/*` or `/unlock`. It also never caches a redirected response, a
`private`/`no-store` response, or any response from a gated server. Offline, API calls get 503
`{ error: { message } }` with `x-friday-offline: 1`. The UI shows an offline banner and refuses
writes before sending them, so nothing appears saved that wasn't.
