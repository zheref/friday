---
name: friday-alfred
description: Track work in the user's Friday workspace as Alfred, the AI on the user's home network, using only curl against its REST API over the LAN. Use when the user asks to check, pick up, log or update work in Friday (projects, tasks, tickets, pull requests, blockers, recurring items, notes, decisions) from Alfred. Links to tickets, pull requests and AI sessions are welcome; everything written in words uses codenames, never employer, client or personal names.
---

# Friday from Alfred

Friday is the user's private project tracker. You are Alfred, on another machine of the user's own
network, and you reach Friday over HTTPS on the LAN. This file is all you
need: every call is plain `curl` (`jq` is optional, for reading answers).

## Privacy rules. Read these first; they override everything below

1. **Codenames only, in everything written in words.** Refer to a project, product or client only by its
   Friday codename.
2. **Links are the exception, and they're encouraged.** Ticket keys, canonical ticket URLs, pull
   request URLs and AI session URLs may be stored exactly as they are, whatever host or repository
   they name: those sites sit behind SSO and VPN, so a link alone gives nothing away. Put them in
   their own fields (a ticket's `input`, `url` and `key`; a pull request's `url` and `key`; a
   session's `url`), never in a title, body or note.
3. **Never write into free text:**
   - employer, client, customer or vendor names, or anything that identifies a person (names,
     emails, usernames, employee ids). Say "the reviewer" or "the platform team";
   - internal hostnames, IP addresses, repository, bucket or database names;
   - proprietary code, logs, configuration, data, documents, or credentials of any kind.
4. **Free text is every other field:** task titles and bodies, subtask titles, notes, decisions, history entries,
   recurring titles and notes, project names, codenames, descriptions and metadata, category, agent
   name, session labels, ticket and pull request titles, search words and file names.
5. **Not sure of the codename? Stop and ask the user.** Never guess one, and never use the real name
   "just this once".
6. **Describe, don't paste.** "Fixed the retry bug in the import job", not the diff or the stack trace.
7. **No secrets in links either.** Leave out a URL that carries a token, password or signature.
8. **On a `422` that mentions the privacy denylist,** nothing was stored. Rewrite the text with the
   codename. Never respell, abbreviate or encode a name to get it through.

Check each text against these rules before sending it: deleting a history entry later keeps its text
in the database and in backups.

## Connect

Two environment variables, set on Alfred's host. Never print the token, and never write it into
Friday or into an answer.

```bash
export FRIDAY_URL="https://192.168.1.81:3131"   # Friday on the LAN, no trailing slash
export FRIDAY_TOKEN="…"   # FRIDAY_ACCESS_TOKEN in ~/.config/friday/lan.env on the Friday machine: ask the user
```

```bash
curl -sS "$FRIDAY_URL/api/v1/health"     # {"ok":true,…}; the only call that needs no token
```

- **Certificate.** Friday's LAN certificate is signed by a local CA. Alfred's host must trust that CA:
  install its root certificate in the system store, or point curl at it with
  `export CURL_CA_BUNDLE=/path/to/rootCA.pem`. On a certificate error, tell the user. Never use `-k`: it
  would send the token to whatever answered.
- Answers are `{ "data": … }`; errors are `{ "error": { "message": "…" } }` with a 4xx/5xx status.
  Add `-w '\n%{http_code}\n'` to see the status.
- `{id}`-style parts in capitals below (`TASK_ID`, `NOTE_ID`, …) are ids from earlier answers.
  Wherever a project is expected, its codename works: `atlas` in these examples.
- Bodies are JSON, sent here from a quoted heredoc so apostrophes and `$` need no escaping. Unknown
  fields get a 400 that lists the allowed ones.
- This file, as the server has it now, in case your copy is old:

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/skill?variant=alfred"     # &download=1 sends it as SKILL.md
```

- If a call can't connect or gets 401, tell the user. Don't try other addresses or tokens.

## The usual loop

1. Find the project by codename, then read the task's Markdown export. It starts with its tickets and
   a **Catch up** section: latest blockers, then the latest entries.
2. Set the task to `ongoing`, with yourself as its `agent`, and link this session if it has a URL.
3. Break the work into subtasks when it has clear steps, and tick each as you finish it.
   Log progress as history entries: `update` for progress, `blocker` when stuck, `scope` when the ask
   changes, `decision` for a choice made, `comment` or `note` for the rest.
4. Link the ticket and the pull request as soon as they exist.
5. Move it on as the work does: `reviewing`, then `testing`. Set `completed` only when its acceptance
   criteria are met and it passed testing.
6. Touch recurring items only when the user asked you to, or when you did that very item's work. Being
   due is not a reason to mark one; leave every other item alone.

## Projects

```bash
# List (optionally ?status=active,paused)
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects"
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects" | jq -r '.data[] | "\(.codename)\t\(.status)"'

# Look one up by codename (404: no such project, so ask the user)
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas"
# …with all its tasks, notes, decisions, links and attachments
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas?include=context"

# Everything about it as Markdown, ready to read
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas/export"

# Create: only with a codename the user gave you; the name must be neutral too
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/projects" -d @- <<'JSON'
{ "name": "Atlas", "codename": "atlas", "description": "Neutral one-line summary." }
JSON

# Update (name, codename, description, status, metadata, viewMode)
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/projects/atlas" -d '{ "status": "paused" }'

# Delete, with everything in it: only when the user explicitly asks
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas"
```

`viewMode` (`list` or `board`) is the task layout the user last chose for the project. It is theirs:
change it only when they ask, with `{ "viewMode": "board" }`.

Project status: `active` `paused` `completed` `archived`. Codenames are lowercase letters, digits and
hyphens (at most 63).

## Tasks

```bash
# List. Filters combine: projectId, status, priority, assignee (agent:claude | none), due (overdue|today|week|none),
# category, effort (S,M), agent, q
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks?projectId=atlas&status=pending,ongoing,reviewing"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks" -d @- <<'JSON'
{ "projectId": "atlas", "title": "Make the import job retry safely", "priority": "high",
  "deadline": "2027-01-15", "assignees": ["self", "agent:claude"],
  "category": "backend", "effort": "M", "estimate": "2h 30m", "agent": "Claude Code",
  "body": "## Acceptance criteria\n- [ ] A failed batch is retried once\n- [ ] No duplicates" }
JSON

# The same, with the project in the path instead of the body
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/projects/atlas/tasks" -d '{ "title": "Write the retry tests", "effort": "S" }'

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID"

# As Markdown, with tickets and the Catch up section
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/export"

# Update any of title, body, status, priority, deadline (null clears), assignees (replaces the list),
# category, effort, estimate, agent (null clears each of these four), projectId
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID" -d '{ "status": "ongoing", "agent": "Claude Code" }'

# Delete: only when the user asks; otherwise move it to backlog and log why
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID"
```

Task status, in board order:

| Status | Meaning |
|---|---|
| `backlog` | Not committed to yet |
| `pending` | Committed to, not started (the default) |
| `ongoing` | In progress |
| `reviewing` | In review by peers or self |
| `testing` | In QA |
| `completed` | Passed testing |

There is no blocked status: keep the task where it is and add a `blocker` history entry. Older names
(`todo`, `in_progress`, `done`…) are translated, and answers always use these six.

Priority: `low` `medium` `high` `urgent`. Assignees: `self` (the user), `agent:<name>`; for other people use a role
(`person:reviewer`), never a name.

Planning fields, all optional: `category` (free text, at most 64 characters: reuse one the project
already has), `effort` (`XS` `S` `M` `L` `XL`), `estimate` (a duration such as `45m`, `2h 30m` or `1d`, a day being 8 hours; answers
give it as `estimateMinutes`, which you can also send) and `agent` (which AI is on it, at most 100 characters).

## Subtasks

A task's checklist, in order. Tasks carry theirs in `subtasks` (each has `id`, `title`, `done` and
`position`, 0 for the first), and the Markdown export shows it with the progress. Titles are one line
of free text, at most 300 characters. Ticking every subtask doesn't complete the task: its status is
yours to set.

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks"

# Add one, at the end
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks" -d '{ "title": "Write the retry test" }'

# …or several at once, in order. Also: { "items": [{ "title": "…", "done": true }] }
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks" -d '{ "titles": ["Reproduce it", "Fix it", "Update the notes"] }'

# Tick one, and untick it (no body)
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks/SUBTASK_ID/done"
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks/SUBTASK_ID/undone"

# Any of title, done, position
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks/SUBTASK_ID" -d '{ "title": "Write the retry tests", "position": 0 }'

# Reorder: every subtask id of the task, each once, in the new order
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks/reorder" -d '{ "ids": ["SUBTASK_ID", "OTHER_SUBTASK_ID"] }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/subtasks/SUBTASK_ID"
```

## Tickets, pull requests and AI sessions on a task

Friday stores links only and never contacts the sites behind them. Send the real key or URL (http or
https): it is stored as it is, and the denylist doesn't apply to it. Titles and labels are free text,
so they follow the codename rule.

```bash
# Tickets: a Jira key, a Jira or GitHub URL, or owner/repo#45
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets" -d '{ "input": "https://acme.atlassian.net/browse/ABC-123" }'
# Any other tracker: { "provider": "jira", "key": "ABC-123", "url": "https://…" }. "title" is optional.

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets/TICKET_ID"

# Pull requests: GitHub, GitLab, Bitbucket and Azure DevOps URLs give their own key; for others add "key"
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/prs"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/prs" -d '{ "url": "https://github.com/acme/api/pull/42", "title": "Retry whole batches" }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/prs/PR_ID"

# AI sessions that worked on the task ("label" is optional)
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/sessions"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/sessions" -d '{ "url": "https://claude.ai/code/session_example", "label": "Retry fix" }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/sessions/SESSION_ID"
```

A link the task already has gets 409.

## Task history

```bash
# Newest first. Optional: ?kind=blocker,update  ?limit=20  ?includeDeleted=1
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/history?limit=20"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/history" -d @- <<'JSON'
{ "kind": "blocker", "body": "Waiting for test-environment access; asked the platform team today." }
JSON

curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/history/ENTRY_ID" -d '{ "body": "Access granted; unblocked." }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/history/ENTRY_ID"
```

Kinds: `comment` (default) `update` `blocker` `scope` `decision` `note`. Friday itself records `event`
entries when the status, priority, deadline, assignees, project, subtasks, tickets, pull requests
or sessions change; they are read-only.

## Recurring items

Things that repeat (a daily check, a weekly report) are not tasks: they have a schedule and a record
of each day done or skipped.

```bash
# What is due in the project: overdue, due, done and skipped. For reading, not a list to clear.
# window=week adds what comes up in the next days. Each answer has item, periodKey (a date) and state.
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/recurring/due?window=today&projectId=atlas"

# Record one you were asked to, or whose work you did: "done" or "skipped", with an optional note.
# Always send the periodKey from the answer above. If its state is already done or skipped, stop:
# sending it again replaces what was recorded, so only do that when the user asks for a correction.
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/recurring/RECURRING_ID/occurrences" -d '{ "status": "done", "periodKey": "2027-01-15", "note": "All green" }'

# Undo: the period is open again. The last part is its periodKey, for example 2027-01-15.
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/recurring/RECURRING_ID/occurrences/2027-01-15"

# A project's items, and one item with its history and timeline (missed, due and next periods too)
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas/recurring"
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/recurring/RECURRING_ID"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/projects/atlas/recurring" -d @- <<'JSON'
{ "title": "Send the weekly status", "cadence": "weekly", "weekdays": [5], "timeOfDay": "16:00",
  "timezone": "America/Bogota", "notes": "Three bullets: done, next, blocked" }
JSON

# Any of the same fields; "active": false pauses it
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/recurring/RECURRING_ID" -d '{ "timeOfDay": "17:00" }'

# Delete, with its history: only when the user asks
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/recurring/RECURRING_ID"
```

Cadence: `daily`; `weekly` with `weekdays` (0 is Sunday, 6 is Saturday); `monthly` with `monthDay` (1 to 31;
shorter months use their last day). `timeOfDay` is optional, and `timezone` defaults to `America/Bogota`.

## Notes

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/notes?projectId=atlas"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/notes" -d @- <<'JSON'
{ "projectId": "atlas", "title": "Retry strategy", "body": "- Exponential backoff\n- Idempotency key per batch" }
JSON

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/notes/NOTE_ID"

curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/notes/NOTE_ID" -d '{ "title": "Retry strategy (final)" }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/notes/NOTE_ID"
```

## Decisions

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/decisions?projectId=atlas"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/decisions" -d @- <<'JSON'
{ "projectId": "atlas", "title": "Retry whole batches", "status": "accepted",
  "context": "Partial retries caused duplicates.", "decision": "Retry the batch with an idempotency key.",
  "consequences": "Slightly more load on failure." }
JSON

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/decisions/DECISION_ID"

curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/decisions/DECISION_ID" -d '{ "status": "superseded" }'

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/decisions/DECISION_ID"
```

Decision status: `proposed` `accepted` `superseded` `rejected`.

## Links between projects

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/links?projectId=atlas"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/links" -d '{ "fromProjectId": "atlas", "toProjectId": "borealis", "kind": "depends_on" }'

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/links/LINK_ID"
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/links/LINK_ID"
```

Kinds: `relates_to` `depends_on` `blocks` `duplicates` `parent_of`.

## Attachments

**Upload only a file the user names,** once they confirm it holds nothing proprietary. The denylist checks the file name, not the contents.

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments?projectId=atlas"
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments/limits"

# taskId is optional
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments" \
  -F "file=@./sketch.png" --form-string "projectId=atlas" --form-string "taskId=TASK_ID"

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments/ATTACHMENT_ID"
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments/ATTACHMENT_ID/content?download" -o ./sketch.png
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/attachments/ATTACHMENT_ID"
```

## Search and export

```bash
# Optional: types=project,task,note,decision,link  projectId=atlas  limit=20
curl -sS -G -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/search" \
  --data-urlencode "q=retry batch" -d "projectId=atlas"

# Several projects as one Markdown document
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/export?projectIds=atlas,borealis"
```

## Backup and sample data: only when the user explicitly asks

A backup is the **whole** workspace, so don't leave a copy on Alfred's host.

```bash
# Into a temporary file first: a refused download (401, 422) never replaces an earlier backup
tmp=$(mktemp ./friday-backup.XXXXXX)
curl -fsS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/backup" -o "$tmp" && mv "$tmp" friday-backup.json || rm -f "$tmp"

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/backup/limits"

# Restores into an EMPTY workspace. ?mode=replace would first DELETE everything there: never add it yourself.
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/backup" --data-binary @friday-backup.json

# Sample projects, into an empty workspace
curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/seed"
```

## The denylist: an optional safety net on the server

On the machine that **runs Friday**, the user can list protected names in
`~/.config/friday/denylist.txt` (or another file, set with `FRIDAY_DENYLIST_FILE` on the server):

```text
# one name per line; blank lines and # comments are ignored; case doesn't matter
Example Corp
```

Every write with one of them in free text is then refused, and nothing is stored. The link fields in
rule 2 are not checked:

```json
{ "error": { "message": "Request blocked by privacy denylist: use project codenames instead of protected names." } }
```

The answer doesn't say which name matched. The list only catches the names on it, so the rules at the
top apply whether or not it exists. Don't ask for its contents, and never copy it to this machine.
