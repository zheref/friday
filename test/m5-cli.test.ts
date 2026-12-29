// M5 — the AI-agent bridge: bin/friday.mjs covers 100% of the REST API, docs/API.md documents it,
// and the CLI really drives the real route handlers end to end (served in-process from a temp store).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import { isolateWorkspace } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const API_DIR = path.join(ROOT, "src/app/api/v1");
const CLI = path.join(ROOT, "bin/friday.mjs");
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

/** Every route file under src/app/api/v1, as "/projects/:id/export" with the methods it exports. */
function routeTable() {
  const out: { route: string; file: string; methods: string[] }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "route.ts") {
        const rel = path.relative(API_DIR, dir).split(path.sep).filter(Boolean);
        const route = "/" + rel.map((s) => (/^\[.+\]$/.test(s) ? ":id" : s)).join("/");
        const src = fs.readFileSync(p, "utf8");
        const methods = METHODS.filter((m) => new RegExp(`export (const|async function) ${m}\\b`).test(src));
        out.push({ route, file: p, methods });
      }
    }
  };
  walk(API_DIR);
  return out.sort((a, b) => a.route.localeCompare(b.route));
}
const endpoints = () => routeTable().flatMap((r) => r.methods.map((m) => `${m} ${r.route}`));

describe("M5 · CLI covers 100% of the REST API", () => {
  test("every route + method under src/app/api/v1 has a CLI command in ROUTE_COVERAGE, and nothing stale is listed", async () => {
    const { ROUTE_COVERAGE } = await import("../bin/friday.mjs");
    const live = endpoints();
    assert.ok(live.length >= 40, `found ${live.length} endpoints`);
    const missing = live.filter((e) => !Object.hasOwn(ROUTE_COVERAGE, e));
    assert.deepEqual(missing, [], "endpoints without a CLI command");
    const stale = Object.keys(ROUTE_COVERAGE).filter((e) => !live.includes(e));
    assert.deepEqual(stale, [], "ROUTE_COVERAGE lists endpoints that no longer exist");
  });

  test("every command named in ROUTE_COVERAGE resolves to a real command and is in the help text", async () => {
    const { ROUTE_COVERAGE, resolve, helpText } = await import("../bin/friday.mjs");
    const help = helpText();
    for (const [endpoint, command] of Object.entries(ROUTE_COVERAGE) as [string, string][]) {
      const [resource, action] = command.split(" ");
      const argv = [resource, ...(action ? [action] : []), ...(command === "search" ? ["x"] : [])];
      const cmd = resolve(argv);
      assert.ok(!cmd.help && typeof cmd.fn === "function", `${endpoint} → friday ${command}`);
      assert.ok(help.includes(`  ${command}`), `help documents \`friday ${command}\``);
    }
  });

  test("help: per-resource sections, globals, exit codes; unknown topic is a usage error", async () => {
    const { helpText, resolve, UsageError, HELP_SECTIONS } = await import("../bin/friday.mjs");
    const all = helpText();
    for (const s of ["--url <url>", "FRIDAY_URL", "--token <tok>", "FRIDAY_ACCESS_TOKEN", "--json", "--pretty", "--json-body"]) assert.ok(all.includes(s), s);
    assert.match(all, /0 ok · 1 API error .* 2 usage · 3 unreachable · 4 authentication/);
    const tasks = helpText("tasks");
    assert.ok(tasks.includes("--priority") && tasks.includes("--due") && tasks.includes("--tz") && tasks.includes("--unassigned"));
    assert.ok(!tasks.includes("attachments upload"), "a section shows only its resource");
    assert.deepEqual(resolve(["help", "search"]), { help: true, topic: "search", flags: {} });
    const notes = resolve(["notes", "--help"]);
    assert.ok(notes.help && notes.topic === "notes");
    assert.throws(() => resolve(["help", "nope"]), UsageError);
    assert.ok(Object.keys(HELP_SECTIONS).length >= 12);
  });

  test("search takes free-text words; one-arg commands still refuse extras", async () => {
    const { resolve, UsageError } = await import("../bin/friday.mjs");
    const s = resolve(["search", "deploy", "the", "thing"]);
    assert.ok(!s.help);
    assert.deepEqual(s.pos, ["deploy", "the", "thing"]);
    assert.throws(() => resolve(["links", "get", "a", "b"]), UsageError);
    assert.throws(() => resolve(["attachments", "limits", "x"]), UsageError);
    assert.equal(resolve(["tasks", "list", "--unassigned"]).flags.unassigned, true);
    assert.equal(resolve(["projects", "export", "prj_x", "--json"]).flags.json, true);
  });
});

describe("M5 · docs/API.md documents every endpoint", () => {
  const doc = () => fs.readFileSync(path.join(ROOT, "docs/API.md"), "utf8");
  test("each route + method has a heading, and its CLI equivalent is named", async () => {
    const { ROUTE_COVERAGE } = await import("../bin/friday.mjs");
    const md = doc();
    for (const e of endpoints()) {
      const [method, route] = e.split(" ");
      const heading = `### ${method} /api/v1${route.replace(/:id/g, "{id}")}`;
      assert.ok(md.includes(heading), `docs/API.md is missing "${heading}"`);
      assert.ok(md.includes(`friday ${ROUTE_COVERAGE[e]}`), `docs/API.md names \`friday ${ROUTE_COVERAGE[e]}\``);
    }
  });
  test("covers auth, the epoch header, errors and limits", () => {
    const md = doc();
    for (const s of ["x-friday-epoch", "Authorization: Bearer", "FRIDAY_ACCESS_TOKEN", "x-friday-auth", "409", "413", "415", "422", "FRIDAY_MAX_UPLOAD_MB", "FRIDAY_MAX_BACKUP_MB", "{ \"error\""]) {
      assert.ok(md.includes(s), `docs/API.md mentions ${s}`);
    }
  });
  test("SKILL.md keeps its layout and names the new commands", () => {
    const skill = fs.readFileSync(path.join(ROOT, "skills/friday/SKILL.md"), "utf8");
    assert.match(skill, /^---\nname: friday\ndescription: /);
    for (const s of ["friday search", "friday bundle", "friday attachments limits", "friday backup limits", "--json", "--url", "docs/API.md"]) assert.ok(skill.includes(s), s);
  });
});

// ---- end to end: the real CLI against the real route handlers ---------------------------------

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe("M5 · the CLI against the real API", () => {
  let server: http.Server;
  let base = "";
  let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
  let cwd = "";
  const routes: { re: RegExp; keys: string[]; mod: Record<string, Handler> }[] = [];

  before(async () => {
    for (const r of routeTable()) {
      const keys: string[] = [];
      const rel = path.relative(API_DIR, path.dirname(r.file)).split(path.sep).filter(Boolean);
      const pattern = rel.map((s) => (/^\[(.+)\]$/.test(s) ? (keys.push(s.slice(1, -1)), "([^/]+)") : s)).join("/");
      routes.push({ re: new RegExp(`^/api/v1${pattern ? "/" + pattern : ""}$`), keys, mod: await import(pathToFileURL(r.file).href) });
    }
    // Static segments before dynamic ones (/attachments/limits before /attachments/:id).
    routes.sort((a, b) => a.keys.length - b.keys.length);
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");
      const hit = routes.map((r) => ({ r, m: r.re.exec(url.pathname) })).find((x) => x.m);
      const fn = hit?.r.mod[req.method!];
      if (!hit || !fn) return res.writeHead(404).end();
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const params = Object.fromEntries(hit.r.keys.map((k, i) => [k, decodeURIComponent(hit.m![i + 1])]));
      const out = await fn(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, body }), { params: Promise.resolve(params) });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));
  // The handlers run in THIS process: a temp workspace and the access gate off, whatever the
  // developer's shell exports (the CLI children get a minimal env of their own).
  beforeEach(async () => {
    iso = await isolateWorkspace();
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cli-"));
  });
  afterEach(async () => {
    await iso.restore();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  /** Run the CLI; FRIDAY_URL points nowhere unless a test passes --url (so --url is exercised). */
  function cli(args: string[], env: Record<string, string> = {}) {
    return new Promise<{ code: number; out: string; err: string }>((done) => {
      const p = spawn(process.execPath, [CLI, ...args], {
        cwd,
        env: { PATH: process.env.PATH ?? "", FRIDAY_URL: base, ...env } as unknown as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      p.stdout!.on("data", (d: Buffer) => (out += d));
      p.stderr!.on("data", (d: Buffer) => (err += d));
      p.on("close", (code: number | null) => done({ code: code ?? -1, out, err }));
    });
  }
  const json = async (args: string[]) => {
    const r = await cli([...args, "--compact"]);
    assert.equal(r.code, 0, `friday ${args.join(" ")} → ${r.err}`);
    return JSON.parse(r.out);
  };

  test("--url overrides FRIDAY_URL; an unreachable server exits 3; a bad --url is a usage error (2)", async () => {
    const dead = await cli(["health"], { FRIDAY_URL: "http://127.0.0.1:9" });
    assert.equal(dead.code, 3, dead.err);
    const ok = await cli(["health", "--url", base], { FRIDAY_URL: "http://127.0.0.1:9" });
    assert.equal(ok.code, 0, ok.err);
    assert.equal(JSON.parse(ok.out).ok, true);
    assert.equal((await cli(["health", "--url", "ftp://x"])).code, 2);
  });

  test("full lifecycle: projects, tasks (every filter), notes, decisions, links, search, exports, bundle", async () => {
    const a = await json(["projects", "create", "--name", "Alpha", "--description", "Ship it"]);
    const b = await json(["projects", "create", "--name", "Beta", "--status", "paused"]);
    assert.deepEqual((await json(["projects", "list", "--status", "paused"])).map((p: { id: string }) => p.id), [b.id]);
    assert.equal((await json(["projects", "update", a.id, "--name", "Alpha 2"])).name, "Alpha 2");

    const t1 = await json(["tasks", "create", "--project", a.id, "--title", "Deploy", "--priority", "urgent", "--deadline", "2026-01-05", "--assignee", "agent:claude"]);
    const t2 = await json(["tasks", "create", "--project", a.id, "--title", "Write docs", "--priority", "low"]);
    const ids = async (args: string[]) => (await json(["tasks", "list", ...args])).map((x: { id: string }) => x.id).sort();
    assert.deepEqual(await ids(["--priority", "urgent"]), [t1.id]);
    assert.deepEqual(await ids(["--unassigned"]), [t2.id]);
    assert.deepEqual(await ids(["--assignee", "none"]), [t2.id]);
    assert.deepEqual(await ids(["--assignee", "agent:claude"]), [t1.id]);
    assert.deepEqual(await ids(["--due", "overdue", "--today", "2026-02-01", "--tz", "UTC"]), [t1.id]);
    assert.deepEqual(await ids(["--due", "none"]), [t2.id]);
    assert.deepEqual(await ids(["--q", "docs", "--project", a.id]), [t2.id]);
    assert.equal((await json(["tasks", "done", t2.id])).status, "completed");
    assert.equal((await json(["tasks", "get", t1.id])).title, "Deploy");
    const bad = await cli(["tasks", "list", "--due", "someday"]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /HTTP 400: "due" must be one of/);

    const note = await json(["notes", "create", "--project", a.id, "--title", "Runbook", "--body", "Deploy steps"]);
    assert.equal((await json(["notes", "get", note.id])).title, "Runbook");
    assert.equal((await json(["notes", "update", note.id, "--title", "Runbook v2"])).title, "Runbook v2");
    const dec = await json(["decisions", "create", "--project", a.id, "--title", "Use SQLite", "--status", "accepted"]);
    assert.equal((await json(["decisions", "get", dec.id])).status, "accepted");
    assert.equal((await json(["decisions", "update", dec.id, "--status", "superseded"])).status, "superseded");
    const link = await json(["links", "create", "--from", a.id, "--to", b.id, "--kind", "depends_on"]);
    assert.equal((await json(["links", "get", link.id])).kind, "depends_on");
    assert.equal((await json(["links", "list", "--project", b.id])).length, 1);

    const found = await json(["search", "deploy", "--types", "task,note", "--limit", "5"]);
    assert.ok(JSON.stringify(found).includes(t1.id), "search finds the task");
    assert.ok(!JSON.stringify(found).includes(dec.id), "--types filters");

    const md = await cli(["projects", "export", a.id]);
    assert.equal(md.code, 0);
    assert.match(md.out, /^# Project: Alpha 2$/m);
    const env = await json(["projects", "export", a.id, "--json"]);
    assert.equal(typeof env.markdown, "string");
    assert.match((await cli(["tasks", "export", t1.id])).out, /Deploy/);
    assert.equal(typeof (await json(["tasks", "export", t1.id, "--json"])).markdown, "string");

    const bundle = await cli(["bundle", "--projects", `${b.id},${a.id}`]);
    assert.equal(bundle.code, 0, bundle.err);
    assert.ok(bundle.out.indexOf("Beta") < bundle.out.indexOf("Alpha 2"), "picked order kept");
    const onlyB = await json(["bundle", "--projects", b.id, "--json"]);
    assert.ok(onlyB.markdown.includes("Project: Beta") && !onlyB.markdown.includes("Project: Alpha 2"), "exactly the picked projects");
    assert.equal((await cli(["bundle", "--out", "all.md"])).code, 0);
    const all = fs.readFileSync(path.join(cwd, "all.md"), "utf8");
    assert.ok(all.includes("Alpha 2") && all.includes("Beta"), "no --projects: every project");

    for (const [kind, id] of [["links", link.id], ["decisions", dec.id], ["notes", note.id], ["tasks", t1.id], ["projects", b.id]]) {
      assert.equal((await cli([kind, "delete", id])).code, 0, `${kind} delete`);
    }
    const gone = await cli(["tasks", "get", t1.id]);
    assert.equal(gone.code, 1);
    assert.match(gone.err, /HTTP 404/);
  });

  test("attachments: limits, upload, list, get, preview, download, delete", async () => {
    const p = await json(["projects", "create", "--name", "Files"]);
    const limits = await json(["attachments", "limits"]);
    assert.ok(limits.maxBytes > 0);
    fs.writeFileSync(path.join(cwd, "notes.txt"), "hello from the cli\n");
    const up = await json(["attachments", "upload", "notes.txt", "--project", p.id]);
    assert.equal(up.filename, "notes.txt");
    assert.equal((await json(["attachments", "list", "--project", p.id])).length, 1);
    assert.equal((await json(["attachments", "get", up.id])).size, 19);
    const pv = await cli(["attachments", "preview", up.id]);
    assert.equal(pv.out, "hello from the cli\n");
    assert.deepEqual(await json(["attachments", "preview", up.id, "--json"]), { text: "hello from the cli\n", truncated: false, totalBytes: 19 });
    const dl = await cli(["attachments", "download", up.id, "--out", "copy.txt"]);
    assert.equal(dl.code, 0, dl.err);
    assert.equal(fs.readFileSync(path.join(cwd, "copy.txt"), "utf8"), "hello from the cli\n");
    assert.equal((await cli(["attachments", "delete", up.id])).code, 0);
    assert.equal((await json(["attachments", "list", "--project", p.id])).length, 0);
  });

  test("seed, backup limits/export/import round-trip (refuses non-empty without --replace), auth status/login/logout", async () => {
    assert.ok((await json(["seed"])).projects.length > 0);
    assert.equal((await cli(["seed"])).code, 1, "a second seed refuses without --force");
    const lim = await json(["backup", "limits"]);
    assert.equal(lim.format, "friday-backup");
    assert.ok(lim.maxBytes > 0);
    assert.equal((await cli(["backup", "export", "--out", "b.json"])).code, 0);
    const snap = JSON.parse(fs.readFileSync(path.join(cwd, "b.json"), "utf8"));
    assert.equal(snap.format, "friday-backup");
    const projects = snap.projects.length;

    await json(["projects", "create", "--name", "Added after the backup"]);
    const refused = await cli(["backup", "import", "b.json"]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /HTTP 409/);
    const report = await json(["backup", "import", "b.json", "--replace"]);
    assert.equal(report.mode, "replace");
    assert.equal(report.imported.projects, projects);
    assert.equal((await json(["projects", "list"])).length, projects, "the extra project is gone");

    fs.writeFileSync(path.join(cwd, "bad.json"), JSON.stringify({ ...snap, projects: [{ id: "nope" }] }));
    const invalid = await cli(["backup", "import", "bad.json", "--replace"]);
    assert.equal(invalid.code, 1);
    assert.match(invalid.err, /HTTP 400/);
    assert.equal((await json(["projects", "list"])).length, projects, "an invalid backup changes nothing");

    assert.equal((await json(["auth", "status"])).authRequired, false);
    assert.equal((await cli(["auth", "login"])).code, 2, "login needs a token");
    assert.equal((await cli(["auth", "logout"])).code, 0);
  });
});

describe("M5 pass 2 · P1: the server URL can't carry a query string or fragment", () => {
  test("parseServerUrl accepts a bare origin (and a path), rejects ?query, #hash, other protocols, credentials, junk", async () => {
    const { parseServerUrl, UsageError } = await import("../bin/friday.mjs");
    assert.equal(parseServerUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    assert.equal(parseServerUrl("http://127.0.0.1:3000/"), "http://127.0.0.1:3000");
    assert.equal(parseServerUrl("https://friday.lan:3130/base//"), "https://friday.lan:3130/base");
    for (const bad of [
      "http://127.0.0.1:3000/?p=prj_1234",
      "http://127.0.0.1:3000/?",
      "http://127.0.0.1:3000/#notes",
      "http://127.0.0.1:3000/#",
      "http://127.0.0.1:3000/?view=board#x",
      "ftp://127.0.0.1:3000",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://user:pw@127.0.0.1:3000",
      "127.0.0.1:3000",
      "not a url",
      "",
    ]) {
      assert.throws(() => parseServerUrl(bad), UsageError, bad);
    }
    assert.throws(() => parseServerUrl("http://h/?p=prj_1234", "FRIDAY_URL"), /FRIDAY_URL must be the server address only — remove the "\?p=prj_1234" part/);
  });

  test("the CLI exits 2 with a clear message for a --url or FRIDAY_URL copied from a page, and never sends a request", async () => {
    let hits = 0;
    const srv = http.createServer((_req, res) => (hits++, res.end("<html>app</html>")));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const run = (args: string[], env: Record<string, string>) =>
      new Promise<{ code: number; err: string }>((done) => {
        const p = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr!.on("data", (d: Buffer) => (err += d));
        p.on("close", (code: number | null) => done({ code: code ?? -1, err }));
      });
    try {
      const flag = await run(["projects", "list", "--url", `${url}/?p=prj_1234`], {});
      assert.equal(flag.code, 2, flag.err);
      assert.match(flag.err, /--url must be the server address only — remove the "\?p=prj_1234" part/);
      const env = await run(["projects", "list"], { FRIDAY_URL: `${url}/#notes` });
      assert.equal(env.code, 2, env.err);
      assert.match(env.err, /FRIDAY_URL must be the server address only/);
      assert.equal((await run(["health", "--url", url.replace("http", "ftp")], {})).code, 2);
      assert.equal(hits, 0, "nothing reached the server");
      // --url wins over a bad FRIDAY_URL; help still prints with one.
      assert.equal((await run(["health", "--url", url], { FRIDAY_URL: `${url}/?x=1` })).code, 1, "reached the server (HTML health → not ok)");
      assert.equal((await run(["help"], { FRIDAY_URL: `${url}/?x=1` })).code, 0);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
