#!/usr/bin/env node
// friday — CLI for the Friday REST API (/api/v1). Zero dependencies; Node >= 22.
// Talks to FRIDAY_URL (default http://127.0.0.1:3000). Prints JSON unless noted.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TASK_STATUSES } from "../src/lib/task-status.mjs";

const DEFAULT_URL = "http://127.0.0.1:3000";
let BASE = DEFAULT_URL; // set in main() from --url / FRIDAY_URL, through parseServerUrl()
let TOKEN = process.env.FRIDAY_ACCESS_TOKEN?.trim() || "";
/** --json: machine-readable output everywhere (exports/bundles as JSON envelopes, not Markdown). */
let JSON_OUT = false;

/** Help, one section per resource: `friday help <resource>` or `friday <resource> --help`. */
export const HELP_SECTIONS = {
  health: `  health                                       server + storage status (unauthenticated)`,
  auth: `  auth status                                  is this client authenticated? (GET /auth/session)
  auth login [--token <t>]                     check a token against the server (POST /auth/login; no cookie kept)
  auth logout                                  explains that the CLI is stateless (only a browser's cookie is cleared)`,
  seed: `  seed [--force]                               load the sample workspace (refuses if projects exist unless --force)`,
  backup: `  backup export [--out friday-backup.json]     full workspace JSON (attachment metadata only)
  backup import <file.json> [--replace]        validate + restore; --replace overwrites a non-empty workspace
  backup limits                                the largest backup this server restores, and its format`,
  projects: `  projects list [--status active,paused]
  projects get <id> [--context]                 --context: tasks, notes, decisions, links, attachments too
  projects create --name <s> [--codename <slug>] [--description <md>] [--status <s>] [--view list|board]
                  [--meta key=value ...]      without --codename, a unique one is derived from the name
  projects update <id> [--name] [--codename <slug>] [--description] [--status] [--view list|board] [--meta key=value ...]
  projects delete <id>
  projects export <id> [--out file] [--json]   full project context as Markdown (--json: {markdown, context}; --out writes either)
  Everywhere a project <id> is accepted (--project, --projects, --from, --to too), its codename works as well.
  \`friday project …\` is the same as \`friday projects …\`.`,
  tasks: `  tasks list [--project <id>] [--status pending,ongoing] [--priority high,urgent]
             [--assignee agent | agent:claude | none] [--unassigned] [--due overdue|today|week|none]
             [--today YYYY-MM-DD] [--tz Area/City] [--q text] [--category <s>] [--effort S,M] [--agent <s>]
  tasks get <id>
  tasks create --project <id> --title <s> [--body <md> | --body-file f.md] [--status] [--priority]
               [--deadline YYYY-MM-DD] [--assignee kind:name ...] [--category <s>] [--effort XS|S|M|L|XL]
               [--estimate "2h 30m"] [--agent "Claude Code · Yuno"]
  tasks update <id> [same flags as create; --assignee replaces the list; none clears --deadline,
               --category, --effort, --estimate and --agent]
  tasks start|review|test|done <id>            status → ongoing | reviewing | testing | completed
  tasks block <id>                             ongoing, with a blocker in its history (unless it has one)
  tasks delete <id>
  tasks export <id> [--out file] [--json]      one task as Markdown (--json: {markdown, …}; --out writes either)
  tasks ticket list|add|remove …               Jira / GitHub ticket links (same as \`friday tickets …\`, below)
  tasks comment <taskId> "text" [--kind comment|update|blocker|scope|decision|note]
                                               shorthand for \`tasks history add\`
  tasks history list <taskId> [--kind blocker,update,event] [--limit 20] [--include-deleted]
  tasks history add <taskId> "text" [--kind <kind>]        text also from --body, --body - (stdin) or --body-file
  tasks history edit <taskId> <entryId> ["text"] [--kind <kind>]
  tasks history delete <taskId> <entryId>      soft delete (events recorded by Friday can't be changed)`,
  subtasks: `  subtasks list <taskId>                       a task's checklist, in order (\`friday subtask …\` works too)
  subtasks add <taskId> "title" ["title" ...] [--done]     several titles are added together, in order
  subtasks update <taskId> <subtaskId> [--title <s>] [--done true|false] [--position <n>]    0 is the first place
  subtasks done <taskId> <subtaskId>           ticking every subtask doesn't complete the task
  subtasks undone <taskId> <subtaskId>
  subtasks remove <taskId> <subtaskId>
  subtasks reorder <taskId> <subtaskId> <subtaskId> ...    every subtask of the task, in the new order`,
  tickets: `  tickets list <taskId>
  tickets add <taskId> <reference> [--title <s>]
                                               reference: ABC-123, a Jira /browse/ URL, owner/repo#45, or a GitHub
                                               issue / pull request URL
  tickets add <taskId> --provider jira|github --key <key> [--ticket-url <url>] [--title <s>]
  tickets remove <taskId> <ticketId>`,
  sessions: `  sessions list <taskId>                       links to the AI sessions that worked on a task
  sessions add <taskId> <url> [--label <s>]
  sessions remove <taskId> <sessionId>`,
  prs: `  prs list <taskId>                            pull requests (GitHub, GitLab, Bitbucket, Azure DevOps, or any URL)
  prs add <taskId> <url> [--key <repo#42>] [--title <s>]   the key is read from the URL unless given
  prs remove <taskId> <prId>`,
  recurring: `  recurring list --project <id>                a project's recurring items
  recurring due [--window today|week] [--project <id>]     what is overdue, due and coming up
  recurring get <id>                           with its history
  recurring create --project <id> --title <s> --cadence daily|weekly|monthly [--weekdays mon,thu] [--month-day 1-31]
                   [--time HH:MM] [--tz Area/City] [--notes <md>] [--active true|false]
  recurring update <id> [same flags as create, without --project; --time none clears]
  recurring delete <id>
  recurring done <id> [--period YYYY-MM-DD] [--note <s>]   the period due now, unless --period names another
  recurring skip <id> [--period YYYY-MM-DD] [--note <s>]
  recurring undo <id> <YYYY-MM-DD>             the period is open again`,
  notes: `  notes list [--project <id>]
  notes get <id>
  notes create --project <id> --title <s> [--body <md> | --body-file f.md]
  notes update <id> [--title] [--body | --body-file]
  notes delete <id>`,
  decisions: `  decisions list [--project <id>]
  decisions get <id>
  decisions create --project <id> --title <s> [--status accepted] [--context] [--decision] [--consequences]
  decisions update <id> [...same flags]
  decisions delete <id>`,
  links: `  links list [--project <id>]
  links get <id>
  links create --from <projectId> --to <projectId> [--kind relates_to|depends_on|blocks|duplicates|parent_of] [--note <s>]
  links delete <id>`,
  attachments: `  attachments list [--project <id>] [--task <id>]
  attachments get <id>                         metadata
  attachments limits                           upload size cap and the image types that preview inline
  attachments upload <file> --project <id> [--task <id>]
  attachments download <id> [--out path]       the file's bytes (never written outside --out / the cwd)
  attachments preview <id>                     first 256 KB of a text-like file, to stdout
  attachments delete <id>`,
  bundle: `  bundle [--projects <id,id,...>] [--out file] [--json]
                                               several projects (all when --projects is omitted) as ONE Markdown doc`,
  skill: `  skill [--variant corporate|alfred] [--out SKILL.md]
                                               an agent skill (curl only) as Markdown: corporate (default) or Alfred's`,
  search: `  search <words...> [--types task,note,decision,project,link] [--project <id>] [--limit 50]
                                               one ranked list across the workspace (the command palette's ranking)`,
};

export function helpText(resource) {
  const body = resource && Object.hasOwn(HELP_SECTIONS, resource) ? HELP_SECTIONS[resource] : Object.values(HELP_SECTIONS).join("\n\n");
  return `friday — talk to your local Friday workspace

Usage: friday <resource> <action> [args] [--flags]      friday help [<resource>]
Server: ${BASE}  (--url <url> or FRIDAY_URL to change)

${body}

Global: --url <url>      Friday server (default FRIDAY_URL, else http://127.0.0.1:3000) — the address only,
                         no ?query or #fragment (a link copied from the app is refused, exit 2)
        --token <tok>    or FRIDAY_ACCESS_TOKEN: sends "Authorization: Bearer <tok>" (LAN servers with an access
                         gate; loopback usually doesn't need it). Prefer the env var: flags show up in \`ps\`.
        --json           machine-readable output: exports and bundles print {markdown, …} instead of Markdown
        --pretty / --compact   JSON layout (pretty by default)
        --json-body '<json>'   send a raw JSON body for create/update
Exit:   0 ok · 1 API error (message on stderr) · 2 usage · 3 unreachable · 4 authentication required/failed
Statuses — project: active|paused|completed|archived · task: ${TASK_STATUSES.join("|")}
          (older task statuses still work: todo → pending · in_progress, blocked → ongoing · done → completed · cancelled → backlog)
Priority: low|medium|high|urgent · Assignee kinds: self|agent|person · Docs: docs/API.md, skills/friday/SKILL.md, skills/friday-corporate/SKILL.md, skills/friday-alfred/SKILL.md`;
}

// ---- arg parsing ------------------------------------------------------------

const REPEATABLE = new Set(["assignee", "meta"]);

// Switches (flags without a value) are per command: `--context` is a switch for `projects get`
// but takes text for `decisions create/update`.
const GLOBAL_SWITCHES = ["pretty", "compact", "help", "json"];
const COMMAND_SWITCHES = {
  seed: ["force"],
  "backup import": ["replace"],
  "projects get": ["context"],
  "tasks list": ["unassigned"],
  "tasks history": ["include-deleted"],
  "subtasks add": ["done"],
};

/** Positional arguments each command accepts after `<resource> <action>`; anything extra is an error. */
const ONE_ARG = new Set([
  "backup import",
  "projects get", "projects update", "projects delete", "projects export",
  "tasks get", "tasks update", "tasks start", "tasks review", "tasks test", "tasks done", "tasks block", "tasks delete", "tasks export",
  "notes get", "notes update", "notes delete",
  "decisions get", "decisions update", "decisions delete",
  "links get", "links delete",
  "recurring get", "recurring update", "recurring delete", "recurring done", "recurring skip",
  "attachments get", "attachments upload", "attachments download", "attachments preview", "attachments delete",
  "help",
]);
const MORE_ARGS = {
  "tasks comment": 2,
  "tasks history list": 1, "tasks history add": 2, "tasks history edit": 3, "tasks history delete": 2,
  "tasks ticket list": 1, "tasks ticket add": 2, "tasks ticket remove": 2,
  "tickets list": 1, "tickets add": 2, "tickets remove": 2,
  "sessions list": 1, "sessions add": 2, "sessions remove": 2,
  "prs list": 1, "prs add": 2, "prs remove": 2,
  "recurring undo": 2,
  "subtasks list": 1, "subtasks add": Infinity, "subtasks update": 2, "subtasks done": 2, "subtasks undone": 2, "subtasks remove": 2, "subtasks reorder": Infinity,
};
/** Commands whose positionals are free text (the search words). */
const ANY_ARGS = new Set(["search"]);
export const positionalLimit = (...words) => {
  const key = words.filter(Boolean).join(" ");
  return MORE_ARGS[key] ?? (ANY_ARGS.has(key) ? Infinity : ONE_ARG.has(key) ? 1 : 0);
};

export class UsageError extends Error {}

/** Singular names people type for a resource. */
const ALIASES = { project: "projects", subtask: "subtasks" };
const resourceName = (word) => (Object.hasOwn(ALIASES, word) ? ALIASES[word] : word);

/** The first two bare words (resource, action), skipping global switches and value flags. */
function leadingWords(argv) {
  const words = [];
  for (let i = 0; i < argv.length && words.length < 2; i++) {
    const a = argv[i];
    if (a === "-h") continue;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (!k.includes("=") && !GLOBAL_SWITCHES.includes(k)) i++; // value flag: skip its value
      continue;
    }
    words.push(words.length ? a : resourceName(a));
  }
  return words;
}

export function switchesFor(resource, action) {
  return new Set([...GLOBAL_SWITCHES, ...(COMMAND_SWITCHES[resource] ?? []), ...(action ? COMMAND_SWITCHES[`${resource} ${action}`] ?? [] : [])]);
}

/** Boolean flags take no value, or exactly one of these. Anything else is a usage error. */
const TRUE_WORDS = new Set(["true", "1", "yes", "on"]);
const FALSE_WORDS = new Set(["false", "0", "no", "off"]);

export function parse(argv) {
  const BOOLEAN = switchesFor(...leadingWords(argv));
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") { flags.help = true; continue; }
    if (!a.startsWith("--")) { pos.push(a); continue; }
    let key = a.slice(2);
    let val;
    const eq = key.indexOf("=");
    if (eq !== -1) {
      val = key.slice(eq + 1);
      key = key.slice(0, eq);
      if (BOOLEAN.has(key)) {
        const word = val.toLowerCase();
        if (TRUE_WORDS.has(word)) val = true;
        else if (FALSE_WORDS.has(word)) val = false;
        else throw new UsageError(`--${key} is a switch: use --${key}, or --${key}=true|false`);
      }
    } else if (BOOLEAN.has(key)) val = true;
    else {
      val = argv[++i];
      if (val === undefined) throw new UsageError(`--${key} needs a value`);
    }
    if (REPEATABLE.has(key)) (flags[key] ??= []).push(val);
    else flags[key] = val;
  }
  return { pos, flags };
}

/** Default download target: a safe basename in the current directory, never a path from the server. */
export function safeDownloadName(filename) {
  const base = String(filename ?? "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!base || base === "." || base === "..") return "attachment.bin";
  return base.slice(0, 255);
}

function die(msg, code = 2) {
  process.stderr.write(`friday: ${msg}\n`);
  process.exit(code);
}

// ---- http -------------------------------------------------------------------

async function request(method, p, { json, form, raw, body, envelope = true } = {}) {
  let res;
  const headers = {};
  if (json !== undefined || body !== undefined) headers["content-type"] = "application/json";
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  try {
    res = await fetch(BASE + "/api/v1" + p, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : body ?? form,
    });
  } catch (err) {
    die(`cannot reach Friday at ${BASE} (${err.cause?.code || err.message}). Is it running? Try: npm run start`, 3);
  }
  if (res.status === 401) {
    die(
      TOKEN
        ? "authentication failed: the access token was rejected (check FRIDAY_ACCESS_TOKEN / --token)"
        : `this server requires an access token: set FRIDAY_ACCESS_TOKEN or pass --token (server: ${BASE})`,
      4,
    );
  }
  if (raw) {
    if (!res.ok) die(`HTTP ${res.status}: ${errorMessage(await res.text())}`, 1);
    return res;
  }
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  if (!res.ok) die(`HTTP ${res.status}: ${errorMessage(text)}`, 1);
  return envelope ? parsed.data : parsed;
}

function errorMessage(text) {
  try {
    const e = JSON.parse(text)?.error;
    if (!e) return text;
    const issues = Array.isArray(e.issues) && e.issues.length ? `\n  - ${e.issues.slice(0, 20).join("\n  - ")}` : "";
    return `${e.message}${issues}`;
  } catch {
    return text;
  }
}

let PRETTY = true;
const print = (data) => process.stdout.write(JSON.stringify(data, null, PRETTY ? 2 : 0) + "\n");
const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
const need = (v, what) => v || die(`missing ${what}`);

function readBody(flags) {
  if (flags["body-file"]) return fs.readFileSync(flags["body-file"], "utf8");
  if (flags.body === "-") return fs.readFileSync(0, "utf8");
  return flags.body;
}

function meta(flags) {
  if (!flags.meta) return undefined;
  const out = {};
  for (const kv of flags.meta) {
    const i = kv.indexOf("=");
    if (i === -1) die(`--meta expects key=value, got "${kv}"`);
    const v = kv.slice(i + 1);
    try { out[kv.slice(0, i)] = JSON.parse(v); } catch { out[kv.slice(0, i)] = v; }
  }
  return out;
}

const assignees = (flags) => flags.assignee?.flatMap((a) => a.split(",").map((s) => s.trim()).filter(Boolean));
/** "none" (or "") clears a field; absent leaves it alone. */
const clearable = (v) => (v === undefined ? undefined : v === "none" || v === "" ? null : v);
const planning = (flags) => ({ category: clearable(flags.category), effort: clearable(flags.effort), estimate: clearable(flags.estimate), agent: clearable(flags.agent) });
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const jsonBody = (flags, fallback) => (flags["json-body"] ? JSON.parse(flags["json-body"]) : clean(fallback));

async function writeOrPrint(text, out) {
  if (out) {
    fs.writeFileSync(out, text);
    process.stderr.write(`wrote ${out}\n`);
  } else process.stdout.write(text);
}

/** JSON to stdout, or to `out` (--out) — the same layout either way (--pretty / --compact). */
async function printOrWrite(data, out) {
  if (!out) return print(data);
  fs.writeFileSync(out, JSON.stringify(data, null, PRETTY ? 2 : 0) + "\n");
  process.stderr.write(`wrote ${out}\n`);
}

/**
 * The `{ markdown, … }` envelope of a `?format=json` export, checked BEFORE anything is written:
 * a 200 that isn't one (an HTML page from a proxy, a captive portal, a wrong --url) is an API
 * error (exit 1), and an existing --out file is left exactly as it was.
 */
function exportEnvelope(data, what) {
  if (data === null || typeof data !== "object" || Array.isArray(data) || typeof data.markdown !== "string") {
    die(`${what}: the server did not return a JSON export ({ markdown, … }); is --url a Friday server? Nothing was written.`, 1);
  }
  return data;
}

/** A Markdown export: printed (or --out), or with --json the server's {markdown, …} envelope (also honours --out). */
async function exportMarkdown(p, flags) {
  if (JSON_OUT) return printOrWrite(exportEnvelope(await request("GET", `${p}?format=json`), "export"), flags.out);
  const res = await request("GET", p, { raw: true });
  await writeOrPrint(await res.text(), flags.out);
}

// ---- commands ---------------------------------------------------------------

/**
 * Every REST endpoint and the CLI command that covers it — 100% coverage is a test
 * (test/m5-cli.test.ts walks src/app/api/v1/** and fails on any endpoint missing here).
 */
export const ROUTE_COVERAGE = {
  "GET /health": "health",
  "GET /auth/session": "auth status",
  "POST /auth/login": "auth login",
  "POST /auth/logout": "auth logout",
  "POST /seed": "seed",
  "GET /backup": "backup export",
  "POST /backup": "backup import",
  "GET /backup/limits": "backup limits",
  "GET /skill": "skill",
  "GET /projects": "projects list",
  "POST /projects": "projects create",
  "GET /projects/:id": "projects get",
  "PATCH /projects/:id": "projects update",
  "DELETE /projects/:id": "projects delete",
  "GET /projects/:id/export": "projects export",
  "GET /tasks": "tasks list",
  "POST /tasks": "tasks create",
  "POST /projects/:id/tasks": "tasks create", // the same request with the project in its path
  "GET /tasks/:id": "tasks get",
  "PATCH /tasks/:id": "tasks update",
  "DELETE /tasks/:id": "tasks delete",
  "GET /tasks/:id/export": "tasks export",
  "GET /tasks/:id/tickets": "tickets list",
  "POST /tasks/:id/tickets": "tickets add",
  "DELETE /tasks/:id/tickets/:id": "tickets remove",
  "GET /tasks/:id/sessions": "sessions list",
  "POST /tasks/:id/sessions": "sessions add",
  "DELETE /tasks/:id/sessions/:id": "sessions remove",
  "GET /tasks/:id/prs": "prs list",
  "POST /tasks/:id/prs": "prs add",
  "DELETE /tasks/:id/prs/:id": "prs remove",
  "GET /tasks/:id/subtasks": "subtasks list",
  "POST /tasks/:id/subtasks": "subtasks add",
  "PATCH /tasks/:id/subtasks/:id": "subtasks update",
  "DELETE /tasks/:id/subtasks/:id": "subtasks remove",
  "POST /tasks/:id/subtasks/:id/done": "subtasks done",
  "POST /tasks/:id/subtasks/:id/undone": "subtasks undone",
  "POST /tasks/:id/subtasks/reorder": "subtasks reorder",
  "GET /projects/:id/recurring": "recurring list",
  "POST /projects/:id/recurring": "recurring create",
  "GET /recurring/due": "recurring due",
  "GET /recurring/:id": "recurring get",
  "PATCH /recurring/:id": "recurring update",
  "DELETE /recurring/:id": "recurring delete",
  "POST /recurring/:id/occurrences": "recurring done",
  "DELETE /recurring/:id/occurrences/:id": "recurring undo",
  "GET /tasks/:id/history": "tasks history list",
  "POST /tasks/:id/history": "tasks history add",
  "PATCH /tasks/:id/history/:id": "tasks history edit",
  "DELETE /tasks/:id/history/:id": "tasks history delete",
  "GET /notes": "notes list",
  "POST /notes": "notes create",
  "GET /notes/:id": "notes get",
  "PATCH /notes/:id": "notes update",
  "DELETE /notes/:id": "notes delete",
  "GET /decisions": "decisions list",
  "POST /decisions": "decisions create",
  "GET /decisions/:id": "decisions get",
  "PATCH /decisions/:id": "decisions update",
  "DELETE /decisions/:id": "decisions delete",
  "GET /links": "links list",
  "POST /links": "links create",
  "GET /links/:id": "links get",
  "DELETE /links/:id": "links delete",
  "GET /attachments": "attachments list",
  "POST /attachments": "attachments upload",
  "GET /attachments/limits": "attachments limits",
  "GET /attachments/:id": "attachments get",
  "DELETE /attachments/:id": "attachments delete",
  "GET /attachments/:id/content": "attachments download",
  "GET /export": "bundle",
  "GET /search": "search",
};

/**
 * An id that goes into a request path. Checked, not just encoded: "." and ".." survive encoding,
 * and fetch resolves them, so `tickets remove <taskId> ..` would DELETE the task itself.
 */
function idArg(v, prefix, what = "<id>") {
  need(v, what);
  if (!new RegExp(`^${prefix}_[A-Za-z0-9_-]{4,64}$`).test(v)) die(`${what} must look like ${prefix}_xxxxxxxx, got "${v}"`);
  return v;
}

/** A project in a request path: its id or its codename (same rules as src/lib/codename.ts). */
function projectRef(v) {
  need(v, "<id>");
  if (!/^(?:prj_[A-Za-z0-9_-]{4,64}|[a-z0-9][a-z0-9-]{0,62})$/.test(v)) die(`<id> must be a project id like prj_xxxxxxxx or a codename, got "${v}"`);
  return v;
}

const tickets = {
  list: async ({ pos }) => print(await request("GET", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/tickets`)),
  add: async ({ pos, flags }) => {
    const task = idArg(pos[0], "tsk", "<taskId>");
    const explicit = flags.provider !== undefined || flags.key !== undefined;
    if (!explicit && !flags["json-body"]) need(pos[1], "<reference> (ABC-123, owner/repo#45 or a ticket URL)");
    print(await request("POST", `/tasks/${task}/tickets`, {
      json: jsonBody(flags, { input: pos[1], provider: flags.provider, key: flags.key, url: flags["ticket-url"], title: flags.title }),
    }));
  },
  remove: async ({ pos }) =>
    print(await request("DELETE", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/tickets/${idArg(pos[1], "tkt", "<ticketId>")}`)),
};

/** A task's links of one kind: AI sessions, pull requests. */
const taskLinks = (kind, prefix, idName, fields) => ({
  list: async ({ pos }) => print(await request("GET", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/${kind}`)),
  add: async ({ pos, flags }) => {
    const task = idArg(pos[0], "tsk", "<taskId>");
    if (!flags["json-body"]) need(pos[1], "<url>");
    print(await request("POST", `/tasks/${task}/${kind}`, { json: jsonBody(flags, { url: pos[1], ...fields(flags) }) }));
  },
  remove: async ({ pos }) => print(await request("DELETE", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/${kind}/${idArg(pos[1], prefix, idName)}`)),
});

const checklistPath = (pos) => `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/subtasks`;
const subtaskPath = (pos) => `${checklistPath(pos)}/${idArg(pos[1], "sub", "<subtaskId>")}`;
const subtasks = {
  list: async ({ pos }) => print(await request("GET", checklistPath(pos))),
  add: async ({ pos, flags }) => {
    const p = checklistPath(pos);
    const titles = pos.slice(1);
    if (!flags["json-body"] && !titles.length) die('missing "title"');
    const done = flags.done === true ? true : undefined;
    print(await request("POST", p, { json: jsonBody(flags, titles.length > 1 ? { items: titles.map((title) => clean({ title, done })) } : { title: titles[0], done }) }));
  },
  update: async ({ pos, flags }) => {
    const p = subtaskPath(pos);
    const { done, position } = flags;
    if (done !== undefined && !TRUE_WORDS.has(done) && !FALSE_WORDS.has(done)) die("--done must be true or false");
    if (position !== undefined && !/^\d{1,6}$/.test(position)) die("--position must be a whole number, 0 for the first");
    const change = jsonBody(flags, { title: flags.title, done: done === undefined ? undefined : TRUE_WORDS.has(done), position: position === undefined ? undefined : Number(position) });
    if (!Object.keys(change).length) die("nothing to change: pass --title, --done or --position");
    print(await request("PATCH", p, { json: change }));
  },
  done: async ({ pos }) => print(await request("POST", `${subtaskPath(pos)}/done`)),
  undone: async ({ pos }) => print(await request("POST", `${subtaskPath(pos)}/undone`)),
  remove: async ({ pos }) => print(await request("DELETE", subtaskPath(pos))),
  reorder: async ({ pos, flags }) => {
    const p = checklistPath(pos);
    const ids = pos.slice(1).flatMap((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
    if (!flags["json-body"] && !ids.length) die("missing the subtask ids, in the new order");
    print(await request("POST", `${p}/reorder`, { json: jsonBody(flags, { ids: ids.map((id) => idArg(id, "sub", "<subtaskId>")) }) }));
  },
};

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** "mon,thu" or "1,4" → [1, 4] */
function weekdays(v) {
  if (v === undefined) return undefined;
  return v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => {
    const n = /^[0-6]$/.test(s) ? Number(s) : WEEKDAYS.findIndex((d) => s === d || s === d.slice(0, 3));
    if (n < 0) die(`--weekdays takes days like mon,thu or monday (or 0-6, 0 = Sunday), got "${s}"`);
    return n;
  });
}

function recurringBody(flags) {
  const day = flags["month-day"];
  if (day !== undefined && !/^\d{1,2}$/.test(day)) die(`--month-day must be 1-31, got "${day}"`);
  if (flags.active !== undefined && !TRUE_WORDS.has(flags.active) && !FALSE_WORDS.has(flags.active)) die("--active must be true or false");
  return {
    title: flags.title,
    notes: flags.notes,
    cadence: flags.cadence,
    weekdays: weekdays(flags.weekdays),
    monthDay: day === undefined ? undefined : Number(day),
    timeOfDay: clearable(flags.time),
    timezone: flags.tz,
    active: flags.active === undefined ? undefined : TRUE_WORDS.has(flags.active),
  };
}

const mark = (status) => async ({ pos, flags }) =>
  print(await request("POST", `/recurring/${idArg(pos[0], "rec")}/occurrences`, { json: jsonBody(flags, { status, periodKey: flags.period, note: flags.note }) }));

const recurring = {
  list: async ({ flags }) => print(await request("GET", `/projects/${projectRef(need(flags.project, "--project"))}/recurring`)),
  due: async ({ flags }) => print(await request("GET", `/recurring/due${qs({ window: flags.window, projectId: flags.project })}`)),
  get: async ({ pos }) => print(await request("GET", `/recurring/${idArg(pos[0], "rec")}`)),
  create: async ({ flags }) => print(await request("POST", `/projects/${projectRef(need(flags.project, "--project"))}/recurring`, { json: jsonBody(flags, recurringBody(flags)) })),
  update: async ({ pos, flags }) => print(await request("PATCH", `/recurring/${idArg(pos[0], "rec")}`, { json: jsonBody(flags, recurringBody(flags)) })),
  delete: async ({ pos }) => print(await request("DELETE", `/recurring/${idArg(pos[0], "rec")}`)),
  done: mark("done"),
  skip: mark("skipped"),
  undo: async ({ pos }) => {
    const id = idArg(pos[0], "rec");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(need(pos[1], "<YYYY-MM-DD>"))) die(`the period must be a date like 2027-01-15, got "${pos[1]}"`);
    print(await request("DELETE", `/recurring/${id}/occurrences/${pos[1]}`));
  },
};

async function addHistory({ pos, flags }) {
  const task = idArg(pos[0], "tsk", "<taskId>");
  const body = pos[1] ?? readBody(flags);
  if (!flags["json-body"]) need(body, `the text: "…", --body or --body-file`);
  print(await request("POST", `/tasks/${task}/history`, { json: jsonBody(flags, { kind: flags.kind, body }) }));
}

const history = {
  list: async ({ pos, flags }) =>
    print(await request("GET", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/history${qs({
      kind: flags.kind,
      limit: flags.limit,
      includeDeleted: flags["include-deleted"] === true ? 1 : undefined,
    })}`)),
  add: addHistory,
  edit: async ({ pos, flags }) => {
    const p = `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/history/${idArg(pos[1], "hst", "<entryId>")}`;
    const change = jsonBody(flags, { kind: flags.kind, body: pos[2] ?? readBody(flags) });
    if (!Object.keys(change).length) die(`nothing to change: pass the new "text" and/or --kind`);
    print(await request("PATCH", p, { json: change }));
  },
  delete: async ({ pos }) =>
    print(await request("DELETE", `/tasks/${idArg(pos[0], "tsk", "<taskId>")}/history/${idArg(pos[1], "hst", "<entryId>")}`)),
};

const commands = {
  health: async () => {
    const h = await request("GET", "/health", { envelope: false });
    print(h);
    if (!h.ok) process.exit(1);
  },

  seed: async ({ flags }) => print(await request("POST", `/seed${flags.force === true ? "?force=1" : ""}`)),

  auth: {
    status: async () => print(await request("GET", "/auth/session")),
    // Checks the token (exit 4 if refused). The session cookie the server sets is a browser
    // mechanism: the CLI keeps nothing and keeps sending the Bearer token instead.
    login: async () => {
      if (!TOKEN) die("auth login needs a token: set FRIDAY_ACCESS_TOKEN or pass --token");
      print(await request("POST", "/auth/login", { json: { token: TOKEN } }));
    },
    // The CLI has no session to end: it sends the Bearer token on every call. The endpoint only
    // clears a browser's session cookie, so say what did (and didn't) change.
    logout: async () => {
      await request("POST", "/auth/logout");
      print({
        cliSession: false,
        tokenConfigured: Boolean(TOKEN),
        message: TOKEN
          ? "Nothing to log out: the CLI is stateless and sends your token (FRIDAY_ACCESS_TOKEN / --token) as a Bearer token on every call; logout can't revoke it. To stop authenticating, unset FRIDAY_ACCESS_TOKEN (or stop passing --token)."
          : "Nothing to log out: the CLI is stateless and keeps no session (logout only clears a browser's session cookie).",
      });
    },
  },

  bundle: async ({ flags }) => {
    const ids = typeof flags.projects === "string" ? flags.projects.split(",").map((x) => x.trim()).filter(Boolean) : null;
    if (ids && !ids.length) die("--projects needs at least one project id (omit it for every project)");
    const query = qs({ projectIds: ids?.join(","), format: JSON_OUT ? "json" : undefined });
    if (JSON_OUT) return printOrWrite(exportEnvelope(await request("GET", `/export${query}`), "bundle"), flags.out);
    const res = await request("GET", `/export${query}`, { raw: true });
    await writeOrPrint(await res.text(), flags.out);
  },

  skill: async ({ flags }) => {
    const res = await request("GET", `/skill${qs({ variant: flags.variant })}`, { raw: true });
    // As for exports: a 200 that isn't the skill never replaces an existing file.
    if ((res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "text/markdown") {
      die("skill: the server did not return Markdown; is --url a Friday server? Nothing was written.", 1);
    }
    const markdown = await res.text();
    if (JSON_OUT) await printOrWrite({ markdown }, flags.out);
    else await writeOrPrint(markdown, flags.out);
  },

  search: async ({ pos, flags }) => {
    const q = pos.join(" ").trim();
    if (!q) die("missing <words...> to search for");
    print(await request("GET", `/search${qs({ q, types: flags.types, projectId: flags.project, limit: flags.limit })}`));
  },

  backup: {
    export: async ({ flags }) => {
      const res = await request("GET", "/backup", { raw: true });
      await writeOrPrint(await res.text(), flags.out);
    },
    limits: async () => print(await request("GET", "/backup/limits")),
    import: async ({ pos, flags }) => {
      const file = need(pos[0], "<file.json>");
      if (!fs.existsSync(file)) die(`no such file: ${file}`);
      const text = fs.readFileSync(file, "utf8");
      try { JSON.parse(text); } catch { die(`${file} is not valid JSON`); }
      print(await request("POST", `/backup${flags.replace === true ? "?mode=replace" : ""}`, { body: text }));
    },
  },

  projects: {
    list: async ({ flags }) => print(await request("GET", `/projects${qs({ status: flags.status })}`)),
    get: async ({ pos, flags }) => print(await request("GET", `/projects/${projectRef(pos[0])}${flags.context ? "?include=context" : ""}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/projects", {
        json: jsonBody(flags, { name: need(flags.name, "--name"), codename: flags.codename, description: flags.description, status: flags.status, viewMode: flags.view, metadata: meta(flags) }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/projects/${projectRef(pos[0])}`, {
        json: jsonBody(flags, { name: flags.name, codename: flags.codename, description: flags.description, status: flags.status, viewMode: flags.view, metadata: meta(flags) }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/projects/${projectRef(pos[0])}`)),
    export: async ({ pos, flags }) => exportMarkdown(`/projects/${projectRef(pos[0])}/export`, flags),
  },

  tasks: {
    list: async ({ flags }) =>
      print(
        await request(
          "GET",
          `/tasks${qs({
            projectId: flags.project,
            status: flags.status,
            priority: flags.priority,
            assignee: flags.unassigned === true ? "none" : flags.assignee?.[0],
            due: flags.due,
            today: flags.today,
            tz: flags.tz,
            q: flags.q,
            category: flags.category,
            effort: flags.effort,
            agent: flags.agent,
          })}`,
        ),
      ),
    get: async ({ pos }) => print(await request("GET", `/tasks/${idArg(pos[0], "tsk")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/tasks", {
        json: jsonBody(flags, {
          projectId: need(flags.project, "--project"),
          title: need(flags.title, "--title"),
          body: readBody(flags),
          status: flags.status,
          priority: flags.priority,
          deadline: clearable(flags.deadline),
          assignees: assignees(flags),
          ...planning(flags),
        }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, {
        json: jsonBody(flags, {
          projectId: flags.project,
          title: flags.title,
          body: readBody(flags),
          status: flags.status,
          priority: flags.priority,
          deadline: clearable(flags.deadline),
          assignees: assignees(flags),
          ...planning(flags),
        }),
      })),
    done: async ({ pos }) => print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, { json: { status: "completed" } })),
    review: async ({ pos }) => print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, { json: { status: "reviewing" } })),
    test: async ({ pos }) => print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, { json: { status: "testing" } })),
    start: async ({ pos }) => print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, { json: { status: "ongoing" } })),
    // "blocked" is an older status: the server makes it ongoing and records the blocker.
    block: async ({ pos }) => print(await request("PATCH", `/tasks/${idArg(pos[0], "tsk")}`, { json: { status: "blocked" } })),
    delete: async ({ pos }) => print(await request("DELETE", `/tasks/${idArg(pos[0], "tsk")}`)),
    export: async ({ pos, flags }) => exportMarkdown(`/tasks/${idArg(pos[0], "tsk")}/export`, flags),
    ticket: tickets,
    history,
    comment: addHistory,
  },

  subtasks,
  tickets,
  sessions: taskLinks("sessions", "ses", "<sessionId>", (flags) => ({ label: flags.label })),
  prs: taskLinks("prs", "pr", "<prId>", (flags) => ({ key: flags.key, title: flags.title })),
  recurring,

  notes: {
    list: async ({ flags }) => print(await request("GET", `/notes${qs({ projectId: flags.project })}`)),
    get: async ({ pos }) => print(await request("GET", `/notes/${idArg(pos[0], "note")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/notes", {
        json: jsonBody(flags, { projectId: need(flags.project, "--project"), title: need(flags.title, "--title"), body: readBody(flags) }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/notes/${idArg(pos[0], "note")}`, { json: jsonBody(flags, { title: flags.title, body: readBody(flags) }) })),
    delete: async ({ pos }) => print(await request("DELETE", `/notes/${idArg(pos[0], "note")}`)),
  },

  decisions: {
    list: async ({ flags }) => print(await request("GET", `/decisions${qs({ projectId: flags.project })}`)),
    get: async ({ pos }) => print(await request("GET", `/decisions/${idArg(pos[0], "dec")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/decisions", {
        json: jsonBody(flags, {
          projectId: need(flags.project, "--project"),
          title: need(flags.title, "--title"),
          status: flags.status,
          context: flags.context,
          decision: flags.decision,
          consequences: flags.consequences,
        }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/decisions/${idArg(pos[0], "dec")}`, {
        json: jsonBody(flags, { title: flags.title, status: flags.status, context: flags.context, decision: flags.decision, consequences: flags.consequences }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/decisions/${idArg(pos[0], "dec")}`)),
  },

  links: {
    list: async ({ flags }) => print(await request("GET", `/links${qs({ projectId: flags.project })}`)),
    get: async ({ pos }) => print(await request("GET", `/links/${idArg(pos[0], "lnk")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/links", {
        json: jsonBody(flags, { fromProjectId: need(flags.from, "--from"), toProjectId: need(flags.to, "--to"), kind: flags.kind, note: flags.note }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/links/${idArg(pos[0], "lnk")}`)),
  },

  attachments: {
    list: async ({ flags }) => print(await request("GET", `/attachments${qs({ projectId: flags.project, taskId: flags.task })}`)),
    get: async ({ pos }) => print(await request("GET", `/attachments/${idArg(pos[0], "att")}`)),
    limits: async () => print(await request("GET", "/attachments/limits")),
    preview: async ({ pos }) => {
      const res = await request("GET", `/attachments/${idArg(pos[0], "att")}/content?preview=text`, { raw: true });
      const text = await res.text();
      const truncated = res.headers.get("x-friday-truncated") === "1";
      const total = Number(res.headers.get("x-friday-total-bytes") ?? 0);
      if (JSON_OUT) return print({ text, truncated, totalBytes: total });
      process.stdout.write(text);
      if (truncated) process.stderr.write(`\n(preview truncated — the file is ${total} bytes; use: friday attachments download ${pos[0]})\n`);
    },
    upload: async ({ pos, flags }) => {
      const file = need(pos[0], "<file>");
      if (!fs.existsSync(file)) die(`no such file: ${file}`);
      const form = new FormData();
      form.set("file", await fs.openAsBlob(file), path.basename(file));
      form.set("projectId", need(flags.project, "--project"));
      if (flags.task) form.set("taskId", flags.task);
      print(await request("POST", "/attachments", { form }));
    },
    download: async ({ pos, flags }) => {
      const id = idArg(pos[0], "att");
      const meta = await request("GET", `/attachments/${id}`);
      const res = await request("GET", `/attachments/${id}/content?download`, { raw: true });
      const out = flags.out || path.join(process.cwd(), safeDownloadName(meta.filename));
      fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      if (JSON_OUT) print({ ...meta, path: out });
      else process.stderr.write(`wrote ${out} (${meta.size} bytes)\n`);
    },
    delete: async ({ pos }) => print(await request("DELETE", `/attachments/${idArg(pos[0], "att")}`)),
  },
};

// ---- main -------------------------------------------------------------------

/**
 * Parse argv and pick the command, rejecting anything it would otherwise silently ignore — an
 * extra positional such as `backup import f.json --replace false` must never run as `--replace`.
 */
export function resolve(argv) {
  const { pos, flags } = parse(argv);
  const [word, action, ...rest] = pos;
  const resource = word && resourceName(word);
  if (!resource) return { help: true, flags };
  if (resource === "help") {
    const topic = action && resourceName(action);
    if (topic && !Object.hasOwn(HELP_SECTIONS, topic)) throw new UsageError(`no help for "${action}". Topics: ${Object.keys(HELP_SECTIONS).join(", ")}`);
    return { help: true, topic, flags };
  }
  if (flags.help) return { help: true, topic: Object.hasOwn(HELP_SECTIONS, resource) ? resource : undefined, flags };
  if (!Object.hasOwn(commands, resource)) throw new UsageError(`unknown resource "${resource}". Run: friday help`);
  const entry = commands[resource];
  let fn, args, key;
  if (typeof entry === "function") {
    fn = entry;
    args = [action, ...rest].filter((x) => x !== undefined);
    key = [resource];
  } else {
    if (!action || !Object.hasOwn(entry, action)) {
      throw new UsageError(`unknown action "${action ?? ""}" for ${resource}. Actions: ${Object.keys(entry).join(", ")}`);
    }
    fn = entry[action];
    args = rest;
    key = [resource, action];
    if (typeof fn !== "function") {
      // A group (`tasks history`, `tasks ticket`): the next word picks the command.
      const group = fn;
      const [sub, ...more] = rest;
      const actions = `Actions: ${Object.keys(group).join(", ")}`;
      if (sub === undefined) fn = async () => die(`\`friday ${key.join(" ")}\` needs an action. ${actions}`);
      else if (!Object.hasOwn(group, sub)) throw new UsageError(`unknown action "${sub}" for ${key.join(" ")}. ${actions}`);
      else {
        fn = group[sub];
        args = more;
        key = [resource, action, sub];
      }
    }
  }
  const limit = positionalLimit(...key);
  if (args.length > limit) {
    throw new UsageError(`unexpected argument "${args[limit]}" for \`friday ${key.join(" ")}\`. Run: friday help`);
  }
  return { fn, pos: args, flags };
}

/**
 * The server's base URL: http(s) only, and nothing after the path — a URL copied from the
 * workspace (`…/?p=prj_1234` or `…#notes`) would otherwise put /api/v1/… inside its query
 * string and silently get the app's HTML back. Returns origin + path, without trailing slashes.
 */
export function parseServerUrl(raw, source = "--url") {
  const example = "http://127.0.0.1:3000";
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new UsageError(`${source} must be an http(s) URL like ${example}, got "${raw}"`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new UsageError(`${source} must use http:// or https://, got "${u.protocol}" in "${raw}"`);
  }
  if (u.search || u.hash || /[?#]/.test(String(raw))) {
    throw new UsageError(
      `${source} must be the server address only — remove the "${u.search || ""}${u.hash || ""}" part (it looks copied from a page in the app). Use e.g. ${u.origin}`,
    );
  }
  if (u.username || u.password) throw new UsageError(`${source} must not contain credentials — use FRIDAY_ACCESS_TOKEN instead`);
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

async function main() {
  let cmd;
  try {
    cmd = resolve(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) die(err.message);
    throw err;
  }
  const { flags } = cmd;
  if (flags.compact) PRETTY = false;
  if (flags.json === true) JSON_OUT = true;
  if (typeof flags.token === "string") TOKEN = flags.token.trim();
  try {
    BASE = typeof flags.url === "string" ? parseServerUrl(flags.url, "--url") : parseServerUrl(process.env.FRIDAY_URL || DEFAULT_URL, "FRIDAY_URL");
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    if (!cmd.help) die(err.message);
    process.stderr.write(`friday: ${err.message}\n`); // help still prints (with the default server)
  }
  if (cmd.help) {
    process.stdout.write(helpText(cmd.topic) + "\n");
    process.exit(0);
  }
  await cmd.fn({ pos: cmd.pos, flags });
}

/**
 * Run only when executed (`friday …` via the npm bin symlink, or `node bin/friday.mjs …`), not
 * when imported by tests. Compares real paths, which works on every supported Node — unlike
 * import.meta.main (absent before 22.18 / 24.2, where the CLI would silently do nothing).
 */
export function isEntryPoint(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try {
    return pathToFileURL(fs.realpathSync(argv1)).href === moduleUrl;
  } catch {
    return false;
  }
}

if (isEntryPoint()) await main();
