# Friday

Local-first workspace for projects, tasks, notes, decisions and attachments, shared by you and your local AI agents.
Next.js App Router + TypeScript + Tailwind, installable PWA, SQLite through Node's built-in `node:sqlite`. No native dependencies and no telemetry.

## Quickstart

**Requires** Node 24 for development and tests. The app, server and CLI run on Node 22.13 or later.

```bash
npm ci
npm run dev                         # http://127.0.0.1:3000, hot reload, no service worker
```

**Production on this machine** (loopback only, installable PWA, offline shell):

```bash
npm run build
npm run start                       # http://127.0.0.1:3000 (PORT=4000 npm run start for another port)
```

Open it, then pick **Create first project** or **Load sample workspace**. Press `?` for keys and
`⌘K` for everything else. Data goes to `~/.friday-data/` (`FRIDAY_DATA_DIR` to change it).

**The `friday` CLI** covers every REST endpoint (exit codes: 0 ok · 1 API error · 2 usage ·
3 unreachable · 4 auth):

```bash
npm link                            # once; or: npm run cli -- <args>
friday help                         # everything; friday help tasks for one resource
friday projects list
friday projects export <prj_id>     # full context as Markdown, made to paste into a model
friday tasks list --assignee agent:claude --due overdue
friday search "flaky deploy" --types task,note
friday bundle --projects prj_a,prj_b --out context.md
friday --url http://192.168.1.81:3130 health   # another server (or FRIDAY_URL)
```

**Local AI agents:** point them at [`skills/friday/SKILL.md`](skills/friday/SKILL.md). It teaches
the CLI, the REST API and agent etiquette: read before write, claim work, log decisions, never
delete unasked. The full reference is [`docs/API.md`](docs/API.md): every endpoint, its shapes,
errors, limits and CLI equivalent.

**Backup and restore:** in the app, ⌘K → *Backup & restore…* (or *backup* in the sidebar
footer). From the CLI:

```bash
friday backup export --out friday-backup.json
friday backup import friday-backup.json            # into an empty workspace
friday backup import friday-backup.json --replace  # replaces EVERYTHING, incl. deleting attachment files
```

A JSON backup holds attachment metadata, not file contents. For a complete copy, stop the server
and copy the whole data dir.

**Environment:**

| Variable | Default | What |
|---|---|---|
| `FRIDAY_DATA_DIR` | `~/.friday-data` | SQLite DB + `attachments/` (refused inside the checkout) |
| `PORT` / `FRIDAY_PORT` | `3000` | port for `start` / `start:intranet` |
| `FRIDAY_ACCESS_TOKEN` | unset (open) | access gate token (≥ 16 chars); the CLI sends it as a Bearer token |
| `FRIDAY_LAN_ENV_FILE` | unset | owner-only dotenv holding the gate config (e.g. `~/.config/friday/lan.env`) |
| `FRIDAY_AUTH_LOOPBACK` | unset | `1`: require the token from 127.0.0.1 too |
| `FRIDAY_MAX_UPLOAD_MB` / `FRIDAY_MAX_BUNDLE_MB` / `FRIDAY_MAX_BACKUP_MB` | 50 / 8 / 100 | size limits |
| `FRIDAY_URL` | `http://127.0.0.1:3000` | CLI only: which server to talk to |

**Intranet:** `FRIDAY_PORT=4000 npm run start:intranet` binds `0.0.0.0` (set a token first). The
persistent LAN deployment (lanctl, launchd, AnteikuNET) is described in
[`docs/OPERATIONS.md`](docs/OPERATIONS.md).

**Checks:**

```bash
npm run typecheck                   # tsc --noEmit
npm test                            # node:test suite; no extra deps
npm run build && env -u FRIDAY_URL npm run smoke
                                    # boots the build on free loopback ports with throwaway data dirs
```

**`FRIDAY_URL` changes what `npm run smoke` does.** With it set, smoke skips the isolated run
and goes into external mode instead: it writes its checks into whatever live server the URL
names, your real workspace included. `env -u FRIDAY_URL` keeps the isolated run even if your
shell exports it for the CLI.

Every script sets `NEXT_TELEMETRY_DISABLED=1`. When a Node 22.13–22.17 is installed under
`~/.nvm`, the smoke test also proves the server and CLI on it. The same verbs are declared in
`nen/contract.json`, so `nen shu typecheck|test|build|run` work too.

## First run, seed, backup

- **Empty workspace:** the UI shows an onboarding card with **Create first project** and **Load sample workspace**. The same seed is available as `POST /api/v1/seed` or `friday seed`. It refuses if projects already exist; `?force=1` / `--force` adds the sample projects alongside yours and never deletes anything.
- **Backup:** `GET /api/v1/backup` (or `friday backup export --out backup.json`) returns every record as one JSON document. The export is validated against the restore rules first, so it never hands out a backup that won't import. If records written under older, looser rules can't be restored (for example a free-text deadline from M1), it refuses with a 422 that names each one, so you can fix them and export again. It also refuses (422) a backup larger than the server's restore limit (`FRIDAY_MAX_BACKUP_MB`, default 100), rather than producing a file the import would reject. Dates are checked as real calendar dates (`2026-02-30` is rejected), stored timestamps must be canonical ISO-8601 UTC with milliseconds (`YYYY-MM-DDTHH:mm:ss.sssZ`, so they sort correctly as text), and metadata may nest at most 32 levels. Attachments are included as metadata only; their files stay in `$FRIDAY_DATA_DIR/attachments`.
- **Restore:** `POST /api/v1/backup` (or `friday backup import backup.json`) validates the whole document first, then imports it atomically with the original ids and timestamps. It refuses a non-empty workspace unless you pass `?mode=replace` / `--replace`. Like every CLI switch, `--replace` accepts only no value or `=true|false`, so `--replace=false` never replaces. A command given more arguments than it takes is a usage error (exit 2), so `--replace false` is refused, not run as `--replace`. An attachment row is restored only if its file is already present with the same sha256; otherwise it is skipped and listed in the report. To move machines, copy the whole data dir. Or copy `attachments/` into the destination `FRIDAY_DATA_DIR` **first**, then restore the JSON: a row whose file isn't there at import time is skipped for good. Check the report's `skippedAttachments` afterwards.

## Data

| What | Where |
|---|---|
| SQLite DB | `$FRIDAY_DATA_DIR/friday.db` (default `~/.friday-data/`) |
| Attachments | `$FRIDAY_DATA_DIR/attachments/<id>` (metadata such as name, MIME type, size and sha256 is stored in SQLite) |

The server refuses to start storage if `FRIDAY_DATA_DIR` points inside the source checkout, and `.gitignore` also blocks `*.db` and `attachments/`.
Back up by copying the data dir while the server is stopped.

## Architecture

```
src/lib/storage/types.ts    domain model + StorageAdapter interface (the only persistence seam)
src/lib/storage/sqlite.ts   SqliteStorageAdapter (node:sqlite, WAL, FK cascades, user_version migrations)
src/lib/storage/factory.ts  FRIDAY_STORAGE_ADAPTER selector (sqlite; clear errors for planned/unknown adapters)
src/lib/storage/index.ts    getStorage() singleton
src/lib/auth.ts             optional access gate: token config, loopback detection, Bearer, signed session cookies
src/lib/backup.ts           backup format + strict validation
src/lib/seed.ts             sample workspace
scripts/serve.mjs           production server: stamps the real client address for the gate, then hands off to Next.js
scripts/lan/friday.conf     lanctl deployment config (port 3130, 0.0.0.0)
src/lib/markdown.ts         copy-paste-all exporters (task / full project context)
src/lib/md-parse.ts         strict Markdown parser for previews (no raw HTML; http(s)/mailto/relative links only)
src/lib/md-render.ts        parsed Markdown → React elements (escaped text, fixed element allowlist)
src/lib/md-format.ts        editor toolbar transforms (bold, italic, code, checklist, link)
src/lib/search.ts           fuzzy/substring ranking shared by the palette, Search view and GET /search
src/lib/filters.ts          task filters (status, priority, assignee type, deadline) + URL state
src/lib/dates.ts            deadline buckets (overdue / today / upcoming 7d / later / none)
src/lib/board.ts            board columns + per-task request serializer
src/lib/client-store.ts     task store (versioned server copies + pending patches), overview saves, index parts
src/lib/draft.ts            editor drafts with per-field edit revisions (task panel, notes, decisions, overview)
src/lib/assignments.ts      Assignments view grouping + quick reassignment
src/lib/query-params.ts     validation for GET /tasks ?priority ?due ?today ?assignee=none and GET /search
src/lib/api.ts              route helpers: validation, uniform errors, cross-origin write guard
src/app/api/v1/**           REST API
src/components/**           workspace UI (calls the same REST API the CLI uses)
public/icons/friday.svg     master icon (briefcase with an AI-core clasp); `npm run icons` renders every
                            PNG / favicon.ico / maskable / Apple / portal variant from it (scripts/gen-icons.mjs)
public/sw.js                service worker: offline app shell + static assets; /api/* and /unlock network-only
src/lib/focus-trap.ts       keyboard containment for every modal (Tab cycles, Escape never leaks)
bin/friday.mjs              zero-dependency CLI
skills/friday/SKILL.md      teaches local agents to use Friday
skills/friday-corporate/    teaches agents on other machines to use it with curl; also served at /api/v1/skill
skills/friday-alfred/       the same for Alfred, the AI on the home network (/api/v1/skill?variant=alfred)
src/lib/task-status.mjs     the six task statuses (labels, glyphs, colours, older names), defined once
```

## Views

- **Projects**: tasks (List or Board), notes, decisions, links and files. On the Board, drag cards between Backlog / Pending / Ongoing / Reviewing / Testing / Completed, or focus a card and use `⇧←/→` or `1–6`. Moves apply at once and roll back with a notice if the save fails. Each project remembers its layout on every device. When the columns don't fit, scroll sideways with a trackpad, `⇧`+wheel, or the scrollbar and arrows at the bottom of the window.
- **Deadlines**: every project's open work, grouped as Overdue / Today / Upcoming (7 days) / Later / No deadline. Tick to finish, and edit dates inline.
- **Assignments**: You / AI agents / People / Unassigned, with open vs completed counts and an inline reassign picker.
- **Agent skill** (sidebar): set up an AI on another machine step by step, then copy or download its `SKILL.md`. One tab for a corporate AI, one for Alfred on the home network.
- **Tasks** open read-only: click the title or body (or its pencil) to edit, `Esc` to cancel. The panel has three tabs: Overview (description, subtasks, priority, deadline, assignees), Activity (history and blockers) and Details (planning fields, tickets, pull requests, AI sessions, files). Switching tabs keeps what you were typing.
- **Subtasks**: a checklist on any task. Every card and row shows its progress; finishing them all doesn't complete the task.
- **Recurring** (project board) and **Today / This Week** (sidebar, `g r`): daily, weekly and monthly items to mark done with one click, or skip, separate from tasks. Click a card for its notes, schedule and past occurrences.
- **Search**: tasks, notes, decisions, links and projects, ranked together.

Filters (text, status, priority, assignee type, deadline bucket) live in the URL (`?q=&status=&priority=&who=&due=&done=1`), so a filtered view can be bookmarked or shared. Task bodies, notes, decisions and project overviews use a Write / Split / Preview Markdown editor.

API additions: `GET /api/v1/search?q=…[&types=task,note,…][&projectId=][&limit=]`. `GET /api/v1/tasks` also accepts `priority=high,urgent`, `due=overdue|today|week|none` (with optional `today=YYYY-MM-DD` and `tz=<IANA zone>` for the caller's own calendar day; a datetime deadline with an offset falls on its day in that zone; a date-only one, or a datetime without an offset, is its written date everywhere) and `assignee=none`.

## Keyboard

`⌘K` command palette · `p` new project · `n` new task · `[`/`]` switch project · `1–5` tabs · `g d`/`g a`/`g s` Deadlines / Assignments / Search · `/` filter · `f` filters · `b` board/list · `j`/`k` move · `↵` open · `x` toggle completed · `c` copy full context · `⌘B`/`⌘I`/`⌘E` format · `⌘S` save · `Esc` close · `?` help

## Security and LAN serving

**No token configured (default):** the server is open, as in M1. `start` binds to loopback only. `start:intranet` without a token prints a warning, because anyone on your LAN could then read and change your data.

**Access gate:** set `FRIDAY_ACCESS_TOKEN` (at least 16 characters), or put it in an owner-only dotenv file and point `FRIDAY_LAN_ENV_FILE` at it, e.g. `~/.config/friday/lan.env`. The file is parsed without any expansion or evaluation. Only `FRIDAY_ACCESS_TOKEN` and `FRIDAY_AUTH_LOOPBACK` are read from it; size limits come from the process environment (see `docs/OPERATIONS.md`). The token is never logged or returned.

- **Loopback** requests (`127.0.0.1`, `::1`, `localhost`) pass without a token, unless `FRIDAY_AUTH_LOOPBACK=1` is set.
- **Everything else** needs either `Authorization: Bearer <token>` (checked in constant time) or a session cookie from `/unlock`. The cookie is `HttpOnly; SameSite=Lax`, HMAC-signed, lasts 30 days, and becomes invalid when the token changes.
- **Failed logins** are throttled: 10 failures per client in 15 minutes.
- **`GET /api/v1/health`** stays public and returns only `{ ok, version, storage: { ok, backend, schemaVersion }, authRequired }`.
- **The CLI** takes the token from `FRIDAY_ACCESS_TOKEN` or `--token` and exits with code 4 when authentication is missing or rejected.
- **How loopback is detected:** `scripts/serve.mjs` stamps each request with the real socket address, overwriting anything the client sent, including `X-Forwarded-For`. It also sets a process-wide marker that no request can set, and the app only trusts that address when the marker is present. A request also counts as loopback only if its `Host` is a loopback name, which defeats DNS rebinding. Under bare `next start` or `next dev` there is no loopback exemption at all, so every client must authenticate.
- **A misconfigured gate** refuses non-loopback access with a 503 instead of opening up. That covers an unreadable env file, an env file that doesn't define `FRIDAY_ACCESS_TOKEN` (empty, or a misspelled key), and a token shorter than 16 characters. `serve.mjs` reports the gate's real state at startup.
- **Workspace data is never cached in the browser:** the service worker caches only the app shell and static assets. Every `/api/*` request is network-only, whatever its method: nothing is written to or served from CacheStorage, and offline API requests get a `503` JSON response. Workspace data therefore can't outlive a session, a lock or the access gate in this browser. Updating to this worker deletes the API caches older versions kept. Gated API responses are also sent `Cache-Control: private, no-store`. **Lock** tells you if the server couldn't be reached to end the session. Once locked, every other open tab drops the workspace it was showing and goes to `/unlock`. Offline, the app still opens but shows no workspace until it reconnects. `serve.mjs` loads `.env*` files the same way Next.js does before reporting the gate at startup.

**Always on:**
- Browser writes are refused unless they come from the same origin, which blocks CSRF against `127.0.0.1`.
- Inputs are validated strictly: unknown fields are rejected, ids must be well-formed, and dates must be ISO.
- Request bodies are read as a stream and cut off with a 413 at their limit, even without a `Content-Length`: 1 MB for JSON, 4 KB for login, 100 MB for backups, upload size plus 64 KB for multipart.
- Attachment filenames are always plain basenames, enforced on upload, on restore, and for the CLI's default download destination.
- Pages send security headers: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Permissions-Policy`.
- Attachments are served with `nosniff` and a sandboxing CSP. Only images, plain text and PDF render inline; everything else downloads.

**Persistent LAN deployment:** `scripts/lan/friday.conf` is a lanctl config following the `watchman.conf` pattern. It builds with `npm ci && npm run build` and runs `exec node scripts/serve.mjs --hostname 0.0.0.0 --port 3130`, with `FRIDAY_LAN_ENV_FILE` and `FRIDAY_DATA_DIR` passed through its env file. Operations, updates, data and the AnteikuNET dashboard are covered in [`docs/OPERATIONS.md`](docs/OPERATIONS.md).
