#!/usr/bin/env node
// friday — CLI for the Friday REST API (/api/v1). Zero dependencies; Node >= 22.
// Talks to FRIDAY_URL (default http://127.0.0.1:3000). Prints JSON unless noted.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const BASE = (process.env.FRIDAY_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
let TOKEN = process.env.FRIDAY_ACCESS_TOKEN?.trim() || "";

const HELP = `friday — talk to your local Friday workspace

Usage: friday <resource> <action> [args] [--flags]
Server: ${BASE}  (set FRIDAY_URL to change)

  health                                       server + storage status (unauthenticated)
  seed [--force]                               load the sample workspace (refuses if projects exist unless --force)

  backup export [--out friday-backup.json]     full workspace JSON (attachment metadata only)
  backup import <file.json> [--replace]        validate + restore; --replace overwrites a non-empty workspace

  projects list [--status active,paused]
  projects get <id> [--context]
  projects create --name <s> [--description <md>] [--status <s>] [--meta key=value ...]
  projects update <id> [--name] [--description] [--status] [--meta key=value ...]
  projects delete <id>
  projects export <id> [--out file.md]          full project context as Markdown

  tasks list [--project <id>] [--status todo,in_progress] [--assignee agent:claude] [--q text]
  tasks get <id>
  tasks create --project <id> --title <s> [--body <md> | --body-file f.md] [--status] [--priority]
               [--deadline YYYY-MM-DD] [--assignee kind:name ...]
  tasks update <id> [same flags as create; --assignee replaces the list; --deadline none clears]
  tasks done <id>  |  tasks start <id>  |  tasks block <id>
  tasks delete <id>
  tasks export <id> [--out file.md]             one task as Markdown

  notes list --project <id>
  notes get <id>
  notes create --project <id> --title <s> [--body <md> | --body-file f.md]
  notes update <id> [--title] [--body | --body-file]
  notes delete <id>

  decisions list --project <id>
  decisions create --project <id> --title <s> [--status accepted] [--context] [--decision] [--consequences]
  decisions update <id> [...same flags]
  decisions delete <id>

  links list [--project <id>]
  links create --from <projectId> --to <projectId> [--kind relates_to|depends_on|blocks|duplicates|parent_of] [--note <s>]
  links delete <id>

  attachments list [--project <id>] [--task <id>]
  attachments upload <file> --project <id> [--task <id>]
  attachments download <id> [--out path]
  attachments delete <id>

Auth:  --token <tok> or FRIDAY_ACCESS_TOKEN=<tok> sends "Authorization: Bearer <tok>" (needed for LAN servers
       with an access gate; loopback usually doesn't need it). Prefer the env var: flags show up in \`ps\`.
Flags: --json-body '<json>' sends a raw JSON body for create/update.  --pretty / --compact output.
Exit:  0 ok · 1 API error · 2 usage · 3 unreachable · 4 authentication required/failed
Statuses — project: active|paused|completed|archived · task: todo|in_progress|blocked|done|cancelled
Priority: low|medium|high|urgent · Assignee kinds: self|agent|person`;

// ---- arg parsing ------------------------------------------------------------

const REPEATABLE = new Set(["assignee", "meta"]);

// Switches (flags without a value) are per command: `--context` is a switch for `projects get`
// but takes text for `decisions create/update`.
const GLOBAL_SWITCHES = ["pretty", "compact", "help"];
const COMMAND_SWITCHES = {
  seed: ["force"],
  "backup import": ["replace"],
  "projects get": ["context"],
};

/** Positional arguments each command accepts after `<resource> <action>`; anything extra is an error. */
const ONE_ARG = new Set([
  "backup import",
  "projects get", "projects update", "projects delete", "projects export",
  "tasks get", "tasks update", "tasks done", "tasks start", "tasks block", "tasks delete", "tasks export",
  "notes get", "notes update", "notes delete",
  "decisions get", "decisions update", "decisions delete",
  "links delete",
  "attachments get", "attachments upload", "attachments download", "attachments delete",
]);
export const positionalLimit = (resource, action) => (ONE_ARG.has(action ? `${resource} ${action}` : resource) ? 1 : 0);

export class UsageError extends Error {}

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
    words.push(a);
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
const deadline = (v) => (v === undefined ? undefined : v === "none" || v === "" ? null : v);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const jsonBody = (flags, fallback) => (flags["json-body"] ? JSON.parse(flags["json-body"]) : clean(fallback));

async function writeOrPrint(text, out) {
  if (out) {
    fs.writeFileSync(out, text);
    process.stderr.write(`wrote ${out}\n`);
  } else process.stdout.write(text);
}

// ---- commands ---------------------------------------------------------------

const commands = {
  health: async () => {
    const h = await request("GET", "/health", { envelope: false });
    print(h);
    if (!h.ok) process.exit(1);
  },

  seed: async ({ flags }) => print(await request("POST", `/seed${flags.force === true ? "?force=1" : ""}`)),

  backup: {
    export: async ({ flags }) => {
      const res = await request("GET", "/backup", { raw: true });
      await writeOrPrint(await res.text(), flags.out);
    },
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
    get: async ({ pos, flags }) => print(await request("GET", `/projects/${need(pos[0], "<id>")}${flags.context ? "?include=context" : ""}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/projects", {
        json: jsonBody(flags, { name: need(flags.name, "--name"), description: flags.description, status: flags.status, metadata: meta(flags) }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/projects/${need(pos[0], "<id>")}`, {
        json: jsonBody(flags, { name: flags.name, description: flags.description, status: flags.status, metadata: meta(flags) }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/projects/${need(pos[0], "<id>")}`)),
    export: async ({ pos, flags }) => {
      const res = await request("GET", `/projects/${need(pos[0], "<id>")}/export`, { raw: true });
      await writeOrPrint(await res.text(), flags.out);
    },
  },

  tasks: {
    list: async ({ flags }) =>
      print(await request("GET", `/tasks${qs({ projectId: flags.project, status: flags.status, assignee: flags.assignee?.[0], q: flags.q })}`)),
    get: async ({ pos }) => print(await request("GET", `/tasks/${need(pos[0], "<id>")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/tasks", {
        json: jsonBody(flags, {
          projectId: need(flags.project, "--project"),
          title: need(flags.title, "--title"),
          body: readBody(flags),
          status: flags.status,
          priority: flags.priority,
          deadline: deadline(flags.deadline),
          assignees: assignees(flags),
        }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/tasks/${need(pos[0], "<id>")}`, {
        json: jsonBody(flags, {
          projectId: flags.project,
          title: flags.title,
          body: readBody(flags),
          status: flags.status,
          priority: flags.priority,
          deadline: deadline(flags.deadline),
          assignees: assignees(flags),
        }),
      })),
    done: async ({ pos }) => print(await request("PATCH", `/tasks/${need(pos[0], "<id>")}`, { json: { status: "done" } })),
    start: async ({ pos }) => print(await request("PATCH", `/tasks/${need(pos[0], "<id>")}`, { json: { status: "in_progress" } })),
    block: async ({ pos }) => print(await request("PATCH", `/tasks/${need(pos[0], "<id>")}`, { json: { status: "blocked" } })),
    delete: async ({ pos }) => print(await request("DELETE", `/tasks/${need(pos[0], "<id>")}`)),
    export: async ({ pos, flags }) => {
      const res = await request("GET", `/tasks/${need(pos[0], "<id>")}/export`, { raw: true });
      await writeOrPrint(await res.text(), flags.out);
    },
  },

  notes: {
    list: async ({ flags }) => print(await request("GET", `/notes${qs({ projectId: flags.project })}`)),
    get: async ({ pos }) => print(await request("GET", `/notes/${need(pos[0], "<id>")}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/notes", {
        json: jsonBody(flags, { projectId: need(flags.project, "--project"), title: need(flags.title, "--title"), body: readBody(flags) }),
      })),
    update: async ({ pos, flags }) =>
      print(await request("PATCH", `/notes/${need(pos[0], "<id>")}`, { json: jsonBody(flags, { title: flags.title, body: readBody(flags) }) })),
    delete: async ({ pos }) => print(await request("DELETE", `/notes/${need(pos[0], "<id>")}`)),
  },

  decisions: {
    list: async ({ flags }) => print(await request("GET", `/decisions${qs({ projectId: flags.project })}`)),
    get: async ({ pos }) => print(await request("GET", `/decisions/${need(pos[0], "<id>")}`)),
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
      print(await request("PATCH", `/decisions/${need(pos[0], "<id>")}`, {
        json: jsonBody(flags, { title: flags.title, status: flags.status, context: flags.context, decision: flags.decision, consequences: flags.consequences }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/decisions/${need(pos[0], "<id>")}`)),
  },

  links: {
    list: async ({ flags }) => print(await request("GET", `/links${qs({ projectId: flags.project })}`)),
    create: async ({ flags }) =>
      print(await request("POST", "/links", {
        json: jsonBody(flags, { fromProjectId: need(flags.from, "--from"), toProjectId: need(flags.to, "--to"), kind: flags.kind, note: flags.note }),
      })),
    delete: async ({ pos }) => print(await request("DELETE", `/links/${need(pos[0], "<id>")}`)),
  },

  attachments: {
    list: async ({ flags }) => print(await request("GET", `/attachments${qs({ projectId: flags.project, taskId: flags.task })}`)),
    get: async ({ pos }) => print(await request("GET", `/attachments/${need(pos[0], "<id>")}`)),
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
      const id = need(pos[0], "<id>");
      const meta = await request("GET", `/attachments/${id}`);
      const res = await request("GET", `/attachments/${id}/content?download`, { raw: true });
      const out = flags.out || path.join(process.cwd(), safeDownloadName(meta.filename));
      fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      process.stderr.write(`wrote ${out} (${meta.size} bytes)\n`);
    },
    delete: async ({ pos }) => print(await request("DELETE", `/attachments/${need(pos[0], "<id>")}`)),
  },
};

// ---- main -------------------------------------------------------------------

/**
 * Parse argv and pick the command, rejecting anything it would otherwise silently ignore — an
 * extra positional such as `backup import f.json --replace false` must never run as `--replace`.
 */
export function resolve(argv) {
  const { pos, flags } = parse(argv);
  const [resource, action, ...rest] = pos;
  if (!resource || flags.help || resource === "help") return { help: true, flags };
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
  }
  const limit = positionalLimit(...key);
  if (args.length > limit) {
    throw new UsageError(`unexpected argument "${args[limit]}" for \`friday ${key.join(" ")}\`. Run: friday help`);
  }
  return { fn, pos: args, flags };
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
  if (typeof flags.token === "string") TOKEN = flags.token.trim();
  if (cmd.help) {
    process.stdout.write(HELP + "\n");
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
