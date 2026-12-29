# Operating Friday on the intranet

How the persistent LAN deployment runs, how to update it, where its data lives, and how the
AnteikuNET dashboard shows it. No secrets appear in this document or in any file it names inside
this repository.

## At a glance

| What | Value |
|---|---|
| Host | the Mac Studio, `http://192.168.1.81:3130/` (also answers on `.83`) |
| Process | `node scripts/serve.mjs --hostname 0.0.0.0 --port 3130`, `NODE_ENV=production` |
| launchd agent | `com.zheref.lan.friday.web` (per-user, `~/Library/LaunchAgents/com.zheref.lan.friday.web.plist`) |
| Control | `~/Code/Lan/bin/lanctl <up\|down\|restart\|update\|status\|logs> friday` |
| Deployment config | `scripts/lan/friday.conf` in this repo, installed as `~/Code/Lan/conf/friday.conf` (no secrets) |
| Deployment env | `~/Code/Lan/env/friday.env` (chmod 600): only `FRIDAY_LAN_ENV_FILE` and `FRIDAY_DATA_DIR` |
| Access gate config | `~/.config/friday/lan.env` (chmod 600): the access token. Read by the server only |
| Data | `~/.friday-data/`: `friday.db` (+ `-wal`/`-shm`) and `attachments/` |
| Worktree served | `~/Code/Lan/friday` on branch `lan/friday`, fast-forwarded from **local** `main` |
| Logs | `~/Library/Logs/lan-friday/` |
| Dashboard | AnteikuNET lists it as **Friday** (`http://{host}:3130/`) and checks it's up |

## How it runs

`lanctl` owns the deployment, following the same pattern as the other LAN products:

1. It keeps a dedicated worktree, `~/Code/Lan/friday`, on branch `lan/friday`. The deployment
   never runs from the working checkout or a milestone worktree.
2. `lanctl up|update friday` fast-forwards that worktree to the local `main`
   (`SOURCE=local`, `BRANCH=main`: no fetch, no rebase, no force).
3. It builds with `npm ci --no-audit --no-fund && npm run build`. The service is down while it
   rebuilds.
4. It (re)writes the launchd plist and starts the agent. `exec node scripts/serve.mjs …` makes
   node the agent's own process, so launchd's pid is the port owner.

`scripts/serve.mjs` wraps Next.js so that the access gate sees the real client address, never a
client-sent `X-Forwarded-For`.

Friday is **not** on the auto-update list (`com.zheref.lan.autoupdate` only updates the products
named in `bin/lan-autoupdate`). A change reaches the LAN only when it is on local `main` and someone
runs `lanctl update friday`. Milestone branches never deploy by themselves.

## Everyday commands

```bash
~/Code/Lan/bin/lanctl status friday     # branch, head, how far behind main, pid, HTTP status, label
~/Code/Lan/bin/lanctl update friday     # fast-forward to local main, rebuild, restart
~/Code/Lan/bin/lanctl restart friday    # restart without rebuilding (re-writes the plist)
~/Code/Lan/bin/lanctl down friday       # stop (unloads the agent)
~/Code/Lan/bin/lanctl up friday         # sync, build and start
LINES=200 ~/Code/Lan/bin/lanctl logs friday
curl -s http://127.0.0.1:3130/api/v1/health   # { ok, version, storage, authRequired }; never needs a token
```

From any machine on the LAN, the CLI works against the deployment with the token in the
environment (prefer the env var: a `--token` flag shows up in `ps`):

```bash
FRIDAY_URL=http://192.168.1.81:3130 FRIDAY_ACCESS_TOKEN=… friday projects list
```

`--url` / `FRIDAY_URL` must be the server address only. A link copied from the app, with a `?p=…` or
`#…`, is refused with exit code 2.

## Configuration files

**`~/Code/Lan/env/friday.env`** (chmod 600, sourced by `lanctl`). It holds only *where* things are.
`lanctl` refuses to run if it contains anything secret-looking:

```bash
FRIDAY_LAN_ENV_FILE=/Users/<you>/.config/friday/lan.env
FRIDAY_DATA_DIR=/Users/<you>/.friday-data
```

**`~/.config/friday/lan.env`** (chmod 600, read by the server itself, never sourced by `lanctl`).
It holds the access gate:

```bash
FRIDAY_ACCESS_TOKEN=<generate with: openssl rand -base64 32>
# FRIDAY_AUTH_LOOPBACK=1     # also require the token from 127.0.0.1
```

The file is parsed without expansion or evaluation. The token
is never logged or returned. If the file is unreadable, lacks the token, or the token is shorter
than 16 characters, the gate fails **closed**: LAN clients get 503, and `serve.mjs` says why at
startup. Rotating the token invalidates every browser session cookie. Restart with
`lanctl restart friday` after editing it.

`lan.env` is **only** for the access gate and HTTPS. The server reads exactly five keys from it:
`FRIDAY_ACCESS_TOKEN` and `FRIDAY_AUTH_LOOPBACK`, and for HTTPS `FRIDAY_TLS_CERT`, `FRIDAY_TLS_KEY`
and `FRIDAY_TLS_PORT`. It ignores anything else, including the size limits below.

**HTTPS (optional).** Browsers install Friday as an app, run its service worker and allow the
clipboard only over `https://` (or on `localhost`). To serve HTTPS next to HTTP, add to `lan.env`:

```bash
FRIDAY_TLS_CERT=~/.config/friday/tls/cert.pem    # the certificate, followed by any intermediates
FRIDAY_TLS_KEY=~/.config/friday/tls/key.pem      # chmod 600
# FRIDAY_TLS_PORT=3131                           # the default
```

- Restart, and look for a second `friday ready on https://…` line in the logs. If the files are
  missing or invalid, or the port is taken, the log says `HTTPS is off — …` and HTTP keeps serving.
- The certificate must name the host you type in the browser, and every device must trust the CA that
  signed it (for example a local CA such as mkcert's, installed on each device). Clicking through a
  certificate warning isn't enough: the browser still refuses the service worker, so no install.
- A renewed certificate is picked up at the next restart.
- Signing in over HTTPS sets a `Secure` cookie. Cookies are shared by every port of a host, and a
  browser won't let the plain-HTTP address replace a `Secure` one, so use one of the two addresses per
  browser (sign out on HTTPS before going back to HTTP).

**Privacy denylist (optional).** Names listed in `~/.config/friday/denylist.txt` (chmod 600), or in the
file `FRIDAY_DENYLIST_FILE` points to, are refused in the free text of every write. Ticket, pull request
and AI session links are exempt. Set the variable in `friday.env`
like the size limits below. See "Privacy denylist" in [API.md](API.md).

**Size limits** are read from the server process's own environment:

| Variable | Default (MB) | Limits |
|---|---|---|
| `FRIDAY_MAX_UPLOAD_MB` | 50 | one attachment upload |
| `FRIDAY_MAX_BUNDLE_MB` | 8 | a multi-project Markdown bundle (`GET /export`) |
| `FRIDAY_MAX_BACKUP_MB` | 100 | a backup export or restore |

To change one on the LAN deployment, put it in **`~/Code/Lan/env/friday.env`**. The launchd
agent runs `lanctl run friday web`, which exports every variable in that file into the server
process. Then run `lanctl restart friday`:

```bash
# ~/Code/Lan/env/friday.env
FRIDAY_LAN_ENV_FILE=/Users/<you>/.config/friday/lan.env
FRIDAY_DATA_DIR=/Users/<you>/.friday-data
FRIDAY_MAX_UPLOAD_MB=200
```

Don't add them to the plist by hand: `lanctl restart|up|update` rewrites it. For a local
`npm run start`, set them on the command line (`FRIDAY_MAX_BACKUP_MB=500 npm run start`).

## Data, backups and restore

Everything lives in `FRIDAY_DATA_DIR` (`~/.friday-data/`), outside every git tree. The server
refuses a data dir inside the source checkout.

- `friday.db`: SQLite in WAL mode, with foreign keys on, a 5 s busy timeout and the default
  `synchronous=FULL`. `-wal` and `-shm` sit beside it while the server runs.
- `attachments/<id>`: the uploaded files (their metadata is in SQLite).

**Backups:**

- **A full copy:** stop the service (`lanctl down friday`), copy the whole `~/.friday-data/`
  folder, and start it again. This is the only backup that includes attachment *files*.
- **A JSON backup:** `friday backup export --out friday-backup.json`, or **Backup & restore** in
  the app (⌘K → "Backup & restore…", or *backup* in the sidebar footer). It holds every record
  and the attachments' *metadata*, not their contents.
- **Restore:** `friday backup import file.json [--replace]`, or the dialog. A replace runs in one
  transaction and raises the workspace epoch, so open tabs reload instead of writing into the
  restored data. **A replace permanently deletes every attachment file the backup doesn't keep.**
  Copy `~/.friday-data/attachments/` first if those files matter.
- **Before updating to the six task statuses (schema 6):** make a full copy as above. The first start
  migrates the database, and older versions of Friday can't write to it, or restore backups made
  after it. Reload any open tab afterwards.
- **Moving machines:** stop the server and copy the whole data dir, which is simplest. To move
  with a JSON backup instead, the order matters:
  1. Stop the destination server (`lanctl down friday`).
  2. Copy the source's `attachments/` folder into the destination `FRIDAY_DATA_DIR`
     (`~/.friday-data/attachments/`).
  3. Start it again (`lanctl up friday`).
  4. Import: `friday backup import friday-backup.json [--replace]`.

  The import re-attaches an attachment only when its file is already on disk with the same
  SHA-256. A row whose file is missing at import time is **skipped for good**, and copying the
  file afterwards doesn't bring it back. Read the import report's `skippedAttachments`, which lists
  each skipped row with its filename and reason. If it isn't empty, copy the missing files and run
  the import again (`--replace`).

Never edit `friday.db` by hand or point a second server at the same data dir.

## AnteikuNET integration

AnteikuNET (`~/Code/TS/AnteikuNET`) is the intranet dashboard listing every service on the
Mac Studio. Friday's part:

- **Catalog entry:** `src/data/services.json` has **Friday** in the *Web* group at
  `http://{host}:3130/`. The browser fills in `{host}` with the address the dashboard was opened
  on.
- **Status:** the dashboard checks Friday through its intranet API (`HTTP_PORTS` in
  `ops/intranet/api.mts`, id `friday` → port 3130). The API sends a `HEAD http://127.0.0.1:3130/`
  with no credentials and no redirects followed, and any HTTP answer counts as up. Friday's pages
  are public app shells (workspace data only comes from the gated `/api`), so the check works
  with the access gate on and reveals nothing.
- **No start/stop from the dashboard:** Friday isn't in AnteikuNET's `CONTROLLABLE` list, so its
  card has no Start/Stop/Restart. Use `lanctl`.
- **Changing Friday's port** means updating all three places: `scripts/lan/friday.conf`
  (`web_PORT` and the `--port` in `web_CMD`), AnteikuNET's catalog address and its `HTTP_PORTS`
  entry. Then run `lanctl up friday` and rebuild the dashboard.

## Health checks and troubleshooting

| Symptom | Check |
|---|---|
| Dashboard shows Friday down | `lanctl status friday` (pid, HTTP status), then `lanctl logs friday` |
| LAN clients get 503 | the gate config: `serve.mjs` prints the gate state at startup in the log |
| CLI exits 4 | `FRIDAY_ACCESS_TOKEN` missing or wrong for that server |
| CLI exits 3 | server not reachable at `FRIDAY_URL` (default `http://127.0.0.1:3000`, not the LAN port) |
| `update` refuses to fast-forward | `lan/friday` has diverged from local `main`. Resolve by hand: lanctl never rebases or forces |
| Port already in use | another process holds 3130: `lsof -iTCP:3130 -sTCP:LISTEN` |
| Installed PWA shows the offline page | the server is unreachable. The service worker never caches `/api` or `/unlock`, so nothing stale is shown |

## Local (loopback) instance

For a private instance on this machine only, nothing needs `lanctl`:

```bash
npm ci && npm run build
PORT=3000 npm run start            # binds 127.0.0.1; no token needed from loopback
```

Use a separate `FRIDAY_DATA_DIR` for each instance. Two servers must never share one data dir.
