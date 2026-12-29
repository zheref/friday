---
name: friday-corporate
description: Track work in the user's Friday workspace from a corporate or otherwise isolated machine, using only curl against its REST API. Use when the user asks to check, pick up, log or update work in Friday (projects, tasks, tickets, blockers, notes, decisions) and the Friday repo and CLI are not on this machine. Projects are named only by codename; no employer, client or personal names ever go into Friday.
---

# Friday from a corporate machine

Friday is the user's private project tracker, running on **their own** machine. This file is all you
need: every call is plain `curl` (`jq` is optional, for reading answers).

## Privacy rules. Read these first; they override everything below

1. **Codenames only.** Refer to a project, product or client only by its Friday codename.
2. **Never write into Friday:**
   - employer, client, customer or vendor names, or anything that identifies a person (names,
     emails, usernames, employee ids). Say "the reviewer" or "the platform team";
   - internal hostnames, URLs, IP addresses, repository, bucket or database names;
   - proprietary code, logs, configuration, data, documents, or credentials of any kind.
3. **Not sure of the codename? Stop and ask the user.** Never guess one, and never use the real name
   "just this once".
4. **Describe, don't paste.** "Fixed the retry bug in the import job", not the diff or the stack trace.
5. **The rules cover every field:** titles, bodies, metadata, codenames, ticket keys, titles and URLs,
   search words and file names.
6. **On a `422` that mentions the privacy denylist,** nothing was stored. Rewrite the text with the
   codename. Never respell, abbreviate or encode a name to get it through.

Check each text against these rules before sending it: deleting a history entry later keeps its text
in the database and in backups.

## Connect

The user sets two environment variables. Never print the token, and never write it into a file or
into Friday.

```bash
export FRIDAY_URL="…"     # server address only, no trailing slash: ask the user
export FRIDAY_TOKEN="…"   # access token: ask the user
```

```bash
curl -sS "$FRIDAY_URL/api/v1/health"     # {"ok":true,…}; the only call that needs no token
```

- Answers are `{ "data": … }`; errors are `{ "error": { "message": "…" } }` with a 4xx/5xx status.
  Add `-w '\n%{http_code}\n'` to see the status.
- `{id}`-style parts in capitals below (`TASK_ID`, `NOTE_ID`, …) are ids from earlier answers.
  Wherever a project is expected, its codename works: `atlas` in these examples.
- Bodies are JSON, sent here from a quoted heredoc so apostrophes and `$` need no escaping. Unknown
  fields get a 400 that lists the allowed ones.
- This file, as the server has it now, in case your copy is old:

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/skill"     # ?download=1 sends it as SKILL.md
```

- If a call can't connect or gets 401, tell the user. Don't try other addresses or tokens.

## The usual loop

1. Find the project by codename, then read the task's Markdown export. It starts with its tickets and
   a **Catch up** section: latest blockers, then the latest entries.
2. Set the task to `ongoing`.
3. Log progress as history entries: `update` for progress, `blocker` when stuck, `scope` when the ask
   changes, `decision` for a choice made, `comment` or `note` for the rest.
4. Move it on as the work does: `reviewing`, then `testing`. Set `completed` only when its acceptance
   criteria are met and it passed testing.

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

# Update (name, codename, description, status, metadata)
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/projects/atlas" -d '{ "status": "paused" }'

# Delete, with everything in it: only when the user explicitly asks
curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/projects/atlas"
```

Project status: `active` `paused` `completed` `archived`. Codenames are lowercase letters, digits and
hyphens (at most 63).

## Tasks

```bash
# List. Filters combine: projectId, status, priority, assignee (agent:claude | none), due (overdue|today|week|none), q
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks?projectId=atlas&status=pending,ongoing,reviewing"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks" -d @- <<'JSON'
{ "projectId": "atlas", "title": "Make the import job retry safely", "priority": "high",
  "deadline": "2027-01-15", "assignees": ["self", "agent:claude"],
  "body": "## Acceptance criteria\n- [ ] A failed batch is retried once\n- [ ] No duplicates" }
JSON

curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID"

# As Markdown, with tickets and the Catch up section
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/export"

# Update any of title, body, status, priority, deadline (null clears), assignees (replaces the list), projectId
curl -sS -X PATCH -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID" -d '{ "status": "ongoing" }'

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

## Tickets on a task

Friday stores a reference only and never contacts Jira or GitHub. **Send the bare Jira key, not its
URL:** the URL holds an internal hostname. If the key's prefix or a repository name would identify
the employer or client, don't link it; ask the user.

```bash
curl -sS -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets"

curl -sS -X POST -H "Authorization: Bearer $FRIDAY_TOKEN" -H "Content-Type: application/json" \
  "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets" -d '{ "input": "ABC-123" }'
# Public GitHub work: { "input": "owner/repo#45" }. An optional "title" must be neutral too.

curl -sS -X DELETE -H "Authorization: Bearer $FRIDAY_TOKEN" "$FRIDAY_URL/api/v1/tasks/TASK_ID/tickets/TICKET_ID"
```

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
entries when the status, priority, deadline, assignees, project or tickets change; they are read-only.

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

**Don't upload files from a corporate machine** unless the user names the exact file and confirms it
holds nothing proprietary. The denylist checks the file name, not the contents.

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

A backup is the **whole** workspace, so don't leave one on a corporate machine.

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

Every write containing one of them is then refused, and nothing is stored:

```json
{ "error": { "message": "Request blocked by privacy denylist: use project codenames instead of protected names." } }
```

The answer doesn't say which name matched. The list only catches the names on it, so the rules at the
top apply whether or not it exists. Don't ask for its contents, and never copy it to this machine.
