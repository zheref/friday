# Friday

Local-first workspace for projects, tasks, notes, decisions and attachments, shared by you and your local AI agents.
Next.js App Router + TypeScript + Tailwind, installable PWA, SQLite through Node's built-in `node:sqlite`. No native dependencies and no telemetry.

## Run

```bash
npm install
npm run dev              # http://127.0.0.1:3000 (dev, no service worker)
npm run build && npm run start          # production, bound to 127.0.0.1 (PORT, default 3000)
FRIDAY_PORT=4000 npm run start:intranet # production, bound to 0.0.0.0. See "Security" below
npm run cli -- help      # or link it: npm link && friday help
npm run smoke            # health + CRUD smoke test against a running server (FRIDAY_URL)
```

Node ≥ 22.13 is required (developed on Node 24). Every script sets `NEXT_TELEMETRY_DISABLED=1`.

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
src/lib/storage/index.ts    getStorage() singleton, the place to swap backends
src/lib/markdown.ts         copy-paste-all exporters (task / full project context)
src/lib/api.ts              route helpers: validation, uniform errors, cross-origin write guard
src/app/api/v1/**           REST API
src/components/**           workspace UI (calls the same REST API the CLI uses)
public/sw.js                service worker: offline shell + last-known API reads
bin/friday.mjs              zero-dependency CLI
skills/friday/SKILL.md      teaches local agents to use Friday
```

## Keyboard

`p` new project · `n` new task · `[`/`]` switch project · `1–5` tabs · `j`/`k` move · `↵` open · `x` toggle done · `c` copy full context · `⌘S` save · `Esc` close · `?` help

## Security

- There is no authentication in M1. `start` binds to loopback only. `start:intranet` exposes full read/write to anyone on your LAN, so use it only on trusted networks.
- Browser writes are refused unless they come from the same origin, which blocks CSRF from other websites against `127.0.0.1`. Non-browser clients such as the CLI and agents are not affected.
- Attachments are served with `nosniff` and a sandboxing CSP. Only images, plain text and PDF render inline; everything else downloads.
