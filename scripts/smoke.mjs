#!/usr/bin/env node
// Friday smoke test — end to end over HTTP and the CLI.
//
// Default: boots the PRODUCTION build (scripts/serve.mjs) on free loopback ports with throwaway
// data dirs (never ~/.friday-data) in three phases:
//   1. open server            — health, CRUD, validation, exports, seed, backup, CLI
//   2. gated, loopback bypass — loopback passes; a non-loopback Host needs a token
//   2b. HTTPS next to HTTP, privacy denylist
//   3. gated, FRIDAY_AUTH_LOOPBACK=1 — Bearer, cookie login/logout, CLI --token / exit 4
//   4. fail-closed — env file without a token; bare `next start` (no trusted wrapper)
//   5. oldest supported Node (22.13–22.17, when installed) — serve.mjs + CLI really run
// Requires `npm run build` first.
//
// Or: FRIDAY_URL=http://host:port npm run smoke  → phase 1 only, against a running OPEN server
// (adds and then deletes its own records; set FRIDAY_ACCESS_TOKEN if that server is gated).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "bin", "friday.mjs");
let passed = 0;
const children = new Set();
const tempDirs = new Set();

// ---- harness -----------------------------------------------------------------

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.stack?.split("\n").slice(0, 3).join("\n    ") ?? err}`);
    throw err;
  }
}

function client(base, defaults = {}) {
  return async function api(method, p, body, headers = {}) {
    const init = { method, headers: { ...defaults, ...headers }, redirect: "manual" };
    if (body instanceof FormData) init.body = body;
    else if (typeof body === "string") {
      init.body = body;
      init.headers["content-type"] ??= "application/json";
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers["content-type"] ??= "application/json";
    }
    const res = await fetch(`${base}/api/v1${p}`, init);
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json, text, headers: res.headers };
  };
}

/** GET with arbitrary headers incl. Host (fetch silently drops a custom Host header). */
function rawGet(base, p, headers) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    http
      .get({ host: u.hostname, port: u.port, path: `/api/v1${p}`, headers }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      })
      .on("error", reject);
  });
}

/** POST a chunked body (no Content-Length) of `bytes` bytes; resolves with the status code. */
function chunkedPost(base, p, bytes) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: u.hostname, port: u.port, path: `/api/v1${p}`, method: "POST", headers: { "content-type": "application/json", "transfer-encoding": "chunked" } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", (e) => (e.code === "EPIPE" || e.code === "ECONNRESET" ? resolve("reset") : reject(e)));
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    let sent = 0;
    const pump = () => {
      while (sent < bytes) {
        sent += chunk.length;
        if (!req.write(chunk)) return req.once("drain", pump);
      }
      req.end();
    };
    pump();
  });
}

function cli(base, args, env = {}, node = process.execPath) {
  return execFileSync(node, [CLI, ...args], {
    env: { ...process.env, FRIDAY_ACCESS_TOKEN: "", ...env, FRIDAY_URL: base },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function cliStatus(base, args, env = {}) {
  try {
    cli(base, args, env);
    return { code: 0, stderr: "" };
  } catch (e) {
    return { code: e.status, stderr: String(e.stderr) };
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function tmpDir(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `friday-smoke-${tag}-`));
  tempDirs.add(d);
  return d;
}

/** An installed Node 22.13–22.17 (no default type stripping, no import.meta.main), if any. */
function findOldNode() {
  const dir = path.join(os.homedir(), ".nvm", "versions", "node");
  try {
    const v = fs.readdirSync(dir).find((d) => /^v22\.1[3-7]\./.test(d));
    return v ? path.join(dir, v, "bin", "node") : null;
  } catch {
    return null;
  }
}

async function boot(tag, env = {}, { bare = false, node = process.execPath } = {}) {
  const port = await freePort();
  const dataDir = tmpDir(tag);
  // bare: plain `next start` (no trusted wrapper) — used to prove the gate fails closed there.
  const argv = bare
    ? [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(port)]
    : [path.join(ROOT, "scripts", "serve.mjs"), "--hostname", "127.0.0.1", "--port", String(port)];
  const child = spawn(node, argv, {
    cwd: ROOT,
    env: {
      ...process.env,
      FRIDAY_ACCESS_TOKEN: "",
      FRIDAY_LAN_ENV_FILE: "",
      FRIDAY_AUTH_LOOPBACK: "",
      FRIDAY_TLS_CERT: "",
      FRIDAY_TLS_KEY: "",
      FRIDAY_TLS_PORT: "",
      FRIDAY_DENYLIST_FILE: path.join(dataDir, "no-denylist.txt"), // never the developer's own
      NEXT_TELEMETRY_DISABLED: "1",
      ...env,
      FRIDAY_DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`server (${tag}) exited early:\n${log}`);
    try {
      const r = await fetch(`${base}/api/v1/health`);
      if (r.status === 200) return { base, dataDir, child, log: () => log };
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server (${tag}) did not become healthy:\n${log}`);
}

async function stop(srv) {
  if (!srv?.child || srv.child.exitCode !== null) return;
  const done = new Promise((r) => srv.child.once("exit", r));
  srv.child.kill("SIGTERM");
  await Promise.race([done, new Promise((r) => setTimeout(r, 4000))]);
  if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
  children.delete(srv.child);
}

function cleanup() {
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
}
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// ---- phase 1: open server ------------------------------------------------------

async function phaseOpen(base, { external = false, dataDir = null } = {}) {
  const extraHeaders = process.env.FRIDAY_ACCESS_TOKEN ? { authorization: `Bearer ${process.env.FRIDAY_ACCESS_TOKEN}` } : {};
  const api = client(base, extraHeaders);
  const ids = {};

  await step("health: public, minimal shape, no paths or secrets", async () => {
    const r = await api("GET", "/health");
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(typeof r.json.version, "string");
    assert.equal(r.json.storage.backend, "sqlite");
    assert.equal(r.json.storage.ok, true);
    assert.equal(typeof r.json.authRequired, "boolean");
    assert.doesNotMatch(r.text, /friday-data|friday-smoke|\/Users\/|\/home\/|dataDir/);
  });

  await step("security headers present", async () => {
    const r = await fetch(`${base}/`);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  });

  await step("skill: the exact file, inline and as a download", async () => {
    const file = fs.readFileSync(path.join(ROOT, "skills/friday-corporate/SKILL.md"), "utf8");
    let r = await api("GET", "/skill");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(r.headers.get("content-disposition"), null);
    assert.ok(r.text === file, "same text as the file in the repo");
    r = await api("GET", "/skill?download=1");
    assert.equal(r.headers.get("content-disposition"), 'attachment; filename="SKILL.md"');
    assert.ok(r.text === file);
    assert.ok((await api("GET", "/skill?variant=corporate")).text === file);
    assert.ok((await api("GET", "/skill?variant=alfred")).text === fs.readFileSync(path.join(ROOT, "skills/friday-alfred/SKILL.md"), "utf8"));
    assert.equal((await api("GET", "/skill?variant=other")).status, 400);
    assert.match(cli(base, ["skill", "--variant", "alfred"], { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN ?? "" }), /^---\nname: friday-alfred/);
  });

  await step("projects: create ×2, list, get, patch", async () => {
    let r = await api("POST", "/projects", { name: "Smoke Alpha", description: "## Goal\nShip it.", metadata: { repo: "~/Code/alpha" } });
    assert.equal(r.status, 201, r.text);
    ids.a = r.json.data.id;
    r = await api("POST", "/projects", { name: "Smoke Beta", status: "paused" });
    assert.equal(r.status, 201);
    ids.b = r.json.data.id;
    r = await api("GET", "/projects");
    assert.ok(r.json.data.some((p) => p.id === ids.a));
    r = await api("PATCH", `/projects/${ids.a}`, { metadata: { repo: "~/Code/alpha", stage: 1 } });
    assert.equal(r.json.data.metadata.stage, 1);
    assert.equal((await api("GET", `/projects/${ids.a}`)).json.data.name, "Smoke Alpha");
  });

  await step("validation: precise 4xx for bad input", async () => {
    const expect = async (res, status, re) => {
      const r = await res;
      assert.equal(r.status, status, `${status} expected, got ${r.status}: ${r.text}`);
      if (re) assert.match(r.json.error.message, re);
    };
    await expect(api("POST", "/projects", { name: "" }), 400, /must not be empty/);
    await expect(api("POST", "/projects", { name: "x", stauts: "active" }), 400, /Unknown field\(s\): stauts/);
    await expect(api("POST", "/projects", "{not json"), 400, /not valid JSON/);
    await expect(api("POST", "/projects", { name: "x" }, { "content-type": "text/plain" }), 415);
    await expect(api("POST", "/tasks", { projectId: "nope", title: "x" }), 400, /must be an id like prj_/);
    await expect(api("POST", "/tasks", { projectId: "prj_ghost12345", title: "x" }), 400, /not found/);
    await expect(api("POST", "/tasks", { projectId: ids.a, title: "x", deadline: "next tuesday" }), 400, /YYYY-MM-DD/);
    await expect(api("POST", "/tasks", { projectId: ids.a, title: "x", assignees: ["robot:r2"] }), 400, /assignee kind/);
    await expect(api("PATCH", `/projects/${ids.a}`, { status: "bogus" }), 400, /one of/);
    await expect(api("GET", "/tasks/tsk_missing123"), 404);
    await expect(api("GET", "/tasks/..%2F..%2Fetc"), 404);
    await expect(api("GET", "/tasks?assignee=robot"), 400);
    await expect(api("POST", "/projects", { name: "x" }, { origin: "https://evil.example" }), 403, /Cross-site/);
    await expect(api("POST", "/projects", "x".repeat(1024 * 1024 + 10)), 413);
    await expect(api("POST", "/projects", { name: "\u0001\u0002\u0003" }), 400, /must not be empty/);
    let deep = {};
    for (let i = 1; i < 33; i++) deep = { k: deep };
    await expect(api("POST", "/projects", { name: "Deep", metadata: { k: deep } }), 400, /nests deeper than 32/);
    await expect(api("POST", "/tasks", { projectId: "prj_none0000", title: "x", deadline: "2026-02-30" }), 400, /must be a date/);
    if (!external) {
      const status = await chunkedPost(base, "/projects", 3 * 1024 * 1024);
      assert.ok(status === 413 || status === "reset", `streamed oversize body → 413 (got ${status})`);
    }
  });

  await step("tasks: create, filter by assignee/status, patch", async () => {
    let r = await api("POST", "/tasks", {
      projectId: ids.a,
      title: "Wire the API",
      body: "# Details\n- [ ] routes",
      priority: "high",
      deadline: "2027-01-15",
      assignees: ["self", "agent:claude", { kind: "person", name: "Ana" }],
    });
    assert.equal(r.status, 201, r.text);
    ids.t = r.json.data.id;
    assert.equal(r.json.data.assignees.length, 3);
    assert.equal((await api("GET", `/tasks?projectId=${ids.a}&assignee=agent:claude`)).json.data.length, 1);
    r = await api("PATCH", `/tasks/${ids.t}`, { status: "in progress", assignees: ["agent:claude"] });
    assert.deepEqual(r.json.data.assignees, [{ kind: "agent", name: "claude" }]);
    assert.equal(r.json.data.status, "ongoing", "an older status name is translated");
    for (const s of ["ongoing", "in_progress"]) assert.equal((await api("GET", `/tasks?status=${s}&projectId=${ids.a}`)).json.data.length, 1, s);
    assert.equal((await api("PATCH", `/tasks/${ids.t}`, { status: "bogus" })).status, 400);
  });

  await step("codenames: derived, set, unique; work in place of the id everywhere", async () => {
    const a = (await api("GET", `/projects/${ids.a}`)).json.data;
    assert.match(a.codename, /^smoke-alpha(-\d+)?$/);
    ids.code = `smoke-${Date.now().toString(36)}`;
    assert.equal((await api("PATCH", `/projects/${ids.a}`, { codename: ids.code })).json.data.codename, ids.code);
    assert.equal((await api("PATCH", `/projects/${ids.b}`, { codename: ids.code })).status, 409);
    assert.equal((await api("PATCH", `/projects/${ids.b}`, { codename: "Not Valid" })).status, 400);
    assert.equal((await api("GET", `/projects/${ids.code}`)).json.data.id, ids.a);
    assert.ok((await api("GET", `/tasks?projectId=${ids.code}`)).json.data.some((t) => t.id === ids.t));
    assert.match((await api("GET", `/export?projectIds=${ids.code}`)).text, /Smoke Alpha/);
    assert.equal((await api("GET", "/projects/no-such-codename")).status, 404);
  });

  await step("tickets: link by key and URL, on the task, duplicate 409, unlink", async () => {
    let r = await api("POST", `/tasks/${ids.t}/tickets`, { input: "https://github.com/acme/widgets/pull/45", title: "Retry" });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.data.key, "acme/widgets#45");
    r = await api("POST", `/tasks/${ids.t}/tickets`, { input: "ABC-123" });
    assert.equal(r.json.data.provider, "jira");
    assert.equal((await api("POST", `/tasks/${ids.t}/tickets`, { input: "ABC-123" })).status, 409);
    assert.equal((await api("POST", `/tasks/${ids.t}/tickets`, { input: "not a ticket" })).status, 400);
    assert.equal((await api("GET", `/tasks/${ids.t}`)).json.data.tickets.length, 2);
    assert.equal((await api("DELETE", `/tasks/${ids.t}/tickets/${r.json.data.id}`)).status, 200);
    assert.equal((await api("GET", `/tasks/${ids.t}/tickets`)).json.data.length, 1);
  });

  await step("history: events recorded, comment, edit, soft delete, Catch up in the export", async () => {
    const h = `/tasks/${ids.t}/history`;
    const events = (await api("GET", `${h}?kind=event`)).json.data.map((e) => e.body);
    assert.ok(events.includes("Status changed from Pending to Ongoing"), events.join(" | "));
    assert.ok(events.some((e) => e.startsWith("Ticket unlinked: ABC-123")));
    const b = (await api("POST", h, { kind: "blocker", body: "Waiting for access" })).json.data;
    const c = (await api("POST", h, { body: "typo" })).json.data;
    assert.equal((await api("PATCH", `${h}/${c.id}`, { body: "fixed" })).json.data.body, "fixed");
    assert.equal((await api("DELETE", `${h}/${c.id}`)).status, 200);
    assert.equal((await api("GET", h)).json.data[0].id, b.id, "newest first, without the deleted one");
    const md = (await api("GET", `/tasks/${ids.t}/export`)).text;
    assert.match(md, /\*\*Ticket:\*\* \[acme\/widgets#45\]\(https:\/\/github\.com/);
    assert.match(md, /## Catch up[\s\S]*Blocker:\*\* Waiting for access/);
  });

  await step("planning fields: create under a project, filter, clear", async () => {
    const r = await api("POST", `/projects/${ids.code}/tasks`, { title: "Planned", category: "Backend", effort: "M", estimate: "2h 30m", agent: "Claude Code" });
    assert.equal(r.status, 201, r.text);
    const t = r.json.data;
    assert.deepEqual([t.projectId, t.category, t.effort, t.estimateMinutes, t.agent], [ids.a, "Backend", "M", 150, "Claude Code"]);
    for (const q of ["category=backend", "effort=M,L", "agent=claude%20code"]) assert.deepEqual((await api("GET", `/tasks?projectId=${ids.a}&${q}`)).json.data.map((x) => x.id), [t.id], q);
    assert.equal((await api("PATCH", `/tasks/${t.id}`, { estimate: "soon" })).status, 400);
    assert.equal((await api("PATCH", `/tasks/${t.id}`, { effort: "XXL" })).status, 400);
    const cleared = (await api("PATCH", `/tasks/${t.id}`, { category: null, effort: null, estimateMinutes: null, agent: null })).json.data;
    assert.deepEqual([cleared.category, cleared.effort, cleared.estimateMinutes, cleared.agent], [null, null, null, null]);
    assert.equal((await api("DELETE", `/tasks/${t.id}`)).status, 200);
  });

  await step("pull requests and sessions: link, list, export, duplicate 409, unsafe scheme 400, unlink", async () => {
    for (const [kind, url, shown] of [
      ["prs", "https://github.com/acme/api/pull/42", "api#42"],
      ["sessions", "https://claude.ai/code/session_example?x=1#y", "https://claude.ai/code/session_example?x=1#y"],
    ]) {
      const at = `/tasks/${ids.t}/${kind}`;
      const r = await api("POST", at, { url });
      assert.equal(r.status, 201, r.text);
      assert.equal(r.json.data.url, url, "stored exactly as sent");
      assert.equal((await api("POST", at, { url })).status, 409);
      for (const bad of ["https:github.com/acme/api/pull/42", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"]) assert.equal((await api("POST", at, { url: bad })).status, 400, bad);
      assert.deepEqual((await api("GET", at)).json.data.map((x) => x.id), [r.json.data.id]);
      assert.equal((await api("GET", `/tasks/${ids.t}`)).json.data[kind].length, 1);
      assert.ok((await api("GET", `/tasks/${ids.t}/export`)).text.includes(shown), kind);
      assert.equal((await api("DELETE", `${at}/${r.json.data.id}`)).status, 200);
      assert.equal((await api("GET", at)).json.data.length, 0);
    }
  });

  await step("recurring: create, list, due, done, skip, undo, history, pause, delete (API and CLI)", async () => {
    const at = `/projects/${ids.code}/recurring`;
    assert.equal((await api("POST", at, { title: "x", cadence: "weekly" })).status, 400, "weekly needs weekdays");
    const r = await api("POST", at, { title: "Check the queue", cadence: "daily", timezone: "UTC" });
    assert.equal(r.status, 201, r.text);
    const id = r.json.data.id;
    assert.deepEqual((await api("GET", at)).json.data.map((x) => x.id), [id]);
    const due = async (w = "today") => (await api("GET", `/recurring/due?window=${w}&projectId=${ids.code}`)).json.data;
    const [today] = await due();
    assert.equal(today.state, "due");
    assert.equal((await due("week")).length, 7);
    const done = await api("POST", `/recurring/${id}/occurrences`, { status: "done", periodKey: today.periodKey, note: "All green" });
    assert.equal(done.status, 201, done.text);
    assert.equal((await due())[0].state, "done");
    const env = { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN ?? "" };
    const j = (args) => JSON.parse(cli(base, args, env));
    assert.equal(j(["recurring", "skip", id, "--period", today.periodKey, "--note", "Holiday"]).status, "skipped");
    assert.equal((await api("GET", `/recurring/${id}`)).json.data.history[0].note, "Holiday");
    assert.equal((await api("DELETE", `/recurring/${id}/occurrences/${today.periodKey}`)).status, 200);
    assert.equal((await api("DELETE", `/recurring/${id}/occurrences/${today.periodKey}`)).status, 404);
    assert.equal((await due())[0].state, "due");
    assert.equal((await api("PATCH", `/recurring/${id}`, { active: false })).json.data.active, false);
    assert.equal((await due()).length, 0);
    assert.equal((await api("POST", `/recurring/${id}/occurrences`, { status: "done" })).status, 400, "paused: no period to mean");
    assert.ok(!(await api("GET", `/tasks?projectId=${ids.a}`)).text.includes("Check the queue"), "never a task");
    assert.equal(j(["recurring", "delete", id]).deleted, true);
    assert.equal((await api("GET", `/recurring/${id}`)).status, 404);
  });

  await step("recurring toggle: done and open again, seen by the item's timeline", async () => {
    const { id } = (await api("POST", `/projects/${ids.code}/recurring`, { title: "Toggle me", cadence: "daily", timezone: "UTC" })).json.data;
    const now = async () => (await api("GET", `/recurring/${id}`)).json.data.timeline.find((o) => o.periodKey === o.today);
    const { periodKey } = await now();
    for (let i = 0; i < 2; i++) {
      assert.equal((await now()).state, "due");
      assert.equal((await api("POST", `/recurring/${id}/occurrences`, { status: "done", periodKey })).status, 201);
      assert.equal((await now()).state, "done");
      assert.equal((await api("DELETE", `/recurring/${id}/occurrences/${periodKey}`)).status, 200);
    }
    assert.equal((await api("DELETE", `/recurring/${id}`)).status, 200);
  });

  await step("subtasks: add, bulk, mark, unmark, rename, reorder, remove, export (API and CLI)", async () => {
    const env = { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN ?? "" };
    const j = (args) => JSON.parse(cli(base, args, env));
    const at = `/tasks/${ids.t}/subtasks`;
    const list = async () => (await api("GET", at)).json.data.map((s) => `${s.done ? "x" : "-"}${s.title}`);
    const one = await api("POST", at, { title: "One" });
    assert.equal(one.status, 201, one.text);
    assert.equal((await api("POST", at, { titles: ["Two", "Three"] })).json.data.length, 2);
    assert.equal((await api("POST", at, { items: [{ title: "Four", done: true }] })).status, 201);
    assert.deepEqual(await list(), ["-One", "-Two", "-Three", "xFour"]);
    for (const bad of [{}, { title: " " }, { titles: [] }, { title: "a", titles: ["b"] }, { items: [{ name: "x" }] }]) assert.equal((await api("POST", at, bad)).status, 400, JSON.stringify(bad));
    const status = (await api("GET", `/tasks/${ids.t}`)).json.data.status;
    const s = (await api("GET", at)).json.data;
    for (const x of s) assert.equal((await api("POST", `${at}/${x.id}/done`)).json.data.done, true);
    assert.equal((await api("GET", `/tasks/${ids.t}`)).json.data.status, status, "finishing every subtask doesn't complete the task");
    assert.equal((await api("POST", `${at}/${s[0].id}/undone`)).json.data.done, false);
    assert.equal((await api("PATCH", `${at}/${s[0].id}`, { title: "First", position: 3 })).json.data.position, 3);
    assert.deepEqual(await list(), ["xTwo", "xThree", "xFour", "-First"]);
    assert.equal((await api("POST", `${at}/reorder`, { ids: [s[0].id] })).status, 400, "every id is needed");
    assert.equal((await api("POST", `${at}/reorder`, { ids: s.map((x) => x.id) })).status, 200);
    assert.deepEqual(await list(), ["-First", "xTwo", "xThree", "xFour"]);
    const md = (await api("GET", `/tasks/${ids.t}/export`)).text;
    assert.ok(md.includes("**Progress:** 3/4 subtasks (75%)") && md.includes("- [ ] First\n- [x] Two"), md);
    assert.equal((await api("GET", `/projects/${ids.a}?include=context`)).json.data.tasks.find((t) => t.id === ids.t).subtasks.length, 4);
    const added = j(["subtask", "add", ids.t, "Five", "Six"]);
    assert.equal(j(["subtask", "done", ids.t, added[0].id]).done, true);
    assert.equal(j(["subtask", "undone", ids.t, added[0].id]).done, false);
    assert.equal(j(["subtasks", "update", ids.t, added[1].id, "--position", "0"]).position, 0);
    j(["subtask", "reorder", ids.t, ...j(["subtask", "list", ids.t]).map((x) => x.id).reverse()]);
    for (const x of j(["subtask", "list", ids.t])) assert.equal(j(["subtask", "remove", ids.t, x.id]).deleted, true);
    assert.deepEqual(await list(), []);
    assert.ok((await api("GET", `/tasks/${ids.t}/history?kind=event`)).json.data.some((e) => e.body === "Subtask done: One"));
  });

  await step("project viewMode: list by default, saved, refused when unknown (API and CLI)", async () => {
    const p = `/projects/${ids.code}`;
    const mode = async () => (await api("GET", p)).json.data.viewMode;
    assert.equal(await mode(), "list");
    assert.equal((await api("PATCH", p, { viewMode: "board" })).json.data.viewMode, "board");
    assert.equal(await mode(), "board");
    assert.equal((await api("GET", "/projects")).json.data.find((x) => x.id === ids.a).viewMode, "board");
    assert.equal((await api("PATCH", p, { viewMode: "grid" })).status, 400);
    const env = { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN ?? "" };
    assert.equal(JSON.parse(cli(base, ["project", "update", ids.code, "--view", "list"], env)).viewMode, "list");
    assert.equal(JSON.parse(cli(base, ["project", "update", ids.code, "--view", "board"], env)).viewMode, "board");
  });

  await step("cli: codename lookup, tickets, comment, history", async () => {
    const env = { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN ?? "" };
    const j = (args) => JSON.parse(cli(base, args, env));
    assert.equal(j(["projects", "get", ids.code]).id, ids.a);
    assert.ok(j(["tasks", "list", "--project", ids.code]).length >= 1);
    const k = j(["tickets", "add", ids.t, "XYZ-9", "--title", "Follow-up"]);
    assert.equal(j(["tasks", "ticket", "list", ids.t]).length, 2);
    assert.equal(j(["tasks", "ticket", "remove", ids.t, k.id]).deleted, true);
    const e = j(["tasks", "comment", ids.t, "Scope grew", "--kind", "scope"]);
    assert.equal(e.kind, "scope");
    assert.equal(j(["tasks", "history", "edit", ids.t, e.id, "Scope shrank"]).body, "Scope shrank");
    assert.equal(j(["tasks", "history", "delete", ids.t, e.id]).deleted, true);
    assert.equal(j(["tasks", "history", "list", ids.t, "--kind", "scope", "--include-deleted"]).length, 1);
  });

  await step("notes + decisions + links", async () => {
    let r = await api("POST", "/notes", { projectId: ids.a, title: "Research", body: "node:sqlite" });
    assert.equal(r.status, 201);
    ids.n = r.json.data.id;
    assert.equal((await api("PATCH", `/notes/${ids.n}`, { body: "Updated." })).json.data.body, "Updated.");
    r = await api("POST", "/decisions", { projectId: ids.a, title: "Use SQLite", decision: "node:sqlite behind StorageAdapter." });
    assert.equal(r.status, 201);
    ids.d = r.json.data.id;
    r = await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.b, kind: "depends_on" });
    assert.equal(r.status, 201, r.text);
    ids.l = r.json.data.id;
    assert.equal((await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.b, kind: "depends_on" })).status, 409);
  });

  await step("task filters: priority, due bucket (client's today), unassigned", async () => {
    const mk = async (title, extra) => (await api("POST", "/tasks", { projectId: ids.b, title, ...extra })).json.data.id;
    const late = await mk("Late one", { priority: "urgent", deadline: "2026-12-01", assignees: ["agent:codex"] });
    const now = await mk("Due today", { priority: "low", deadline: "2026-12-29" });
    const soon = await mk("This week", { deadline: "2027-01-04" });
    await mk("Someday", { priority: "urgent" });
    const titles = async (q) => {
      const r = await api("GET", `/tasks?projectId=${ids.b}&${q}`);
      assert.equal(r.status, 200, r.text);
      return r.json.data.map((t) => t.id).sort();
    };
    assert.deepEqual(await titles("priority=urgent&due=overdue&today=2026-12-29"), [late]);
    assert.deepEqual(await titles("due=today&today=2026-12-29"), [now]);
    assert.deepEqual(await titles("due=week&today=2026-12-29"), [now, soon].sort());
    assert.equal((await titles("due=none")).length, 1);
    assert.deepEqual(await titles("assignee=none&due=week&today=2026-12-29"), [now, soon].sort());
    // A datetime deadline is read in the caller's timezone (?tz=): 02:00 UTC on the 30th is
    // still the 29th in Bogotá (UTC−5), but already the 30th in UTC.
    const night = await mk("Datetime deadline", { deadline: "2026-12-30T02:00:00.000Z" });
    assert.ok((await titles("due=today&today=2026-12-29&tz=America/Bogota")).includes(night), "Bogotá: due today");
    assert.ok(!(await titles("due=today&today=2026-12-29&tz=UTC")).includes(night), "UTC: not today");
    assert.ok((await titles("due=week&today=2026-12-29&tz=UTC")).includes(night), "UTC: this week");
    // An offsetless datetime is a floating wall-clock time: its written date in every zone
    // (independent of the server's own timezone).
    const floating = await mk("Floating deadline", { deadline: "2026-12-30T02:00:00" });
    for (const tz of ["America/Bogota", "UTC", "Asia/Tokyo"]) {
      assert.ok(!(await titles(`due=today&today=2026-12-29&tz=${tz}`)).includes(floating), `${tz}: floating is not the 29th`);
      assert.ok((await titles(`due=today&today=2026-12-30&tz=${tz}`)).includes(floating), `${tz}: floating is the 30th`);
    }
    for (const bad of ["priority=critical", "due=soon", "today=2027-02-30", "priority=", "tz=Mars/Olympus", "tz=../../etc"]) {
      const r = await api("GET", `/tasks?${bad}`);
      assert.equal(r.status, 400, `${bad} → ${r.status}`);
    }
  });

  await step("search: one ranked list across projects, tasks, notes, decisions, links", async () => {
    // Scoped to this run's fixture project, so an external run against a real workspace passes.
    let r = await api("GET", `/search?q=sqlite&projectId=${ids.a}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data[0]?.id, ids.d, "decision found by title");
    assert.equal(r.json.data[0].type, "decision");
    r = await api("GET", `/search?q=wire%20api&projectId=${ids.a}`);
    assert.equal(r.json.data[0].id, ids.t);
    assert.equal(r.json.data[0].type, "task");
    r = await api("GET", `/search?q=smk%20alph&types=project&limit=200`);
    assert.ok(r.json.data.some((h) => h.id === ids.a), "fuzzy project match");
    r = await api("GET", `/search?q=updated&types=note&projectId=${ids.a}&limit=5`);
    assert.deepEqual(r.json.data.map((h) => h.id), [ids.n]);
    assert.match(r.json.data[0].snippet, /Updated/);
    for (const bad of ["", "?q=", "?q=x&types=secrets", "?q=x&limit=0", `?q=${"x".repeat(201)}`, "?q=x&projectId=../etc"]) {
      assert.equal((await api("GET", `/search${bad}`)).status, 400, bad);
    }
  });

  await step("attachments: upload, list, download bytes", async () => {
    const fd = new FormData();
    fd.set("file", new Blob(["hello friday\n"], { type: "text/plain" }), "hello.txt");
    fd.set("projectId", ids.a);
    fd.set("taskId", ids.t);
    const r = await api("POST", "/attachments", fd);
    assert.equal(r.status, 201, r.text);
    ids.f = r.json.data.id;
    const res = await fetch(`${base}/api/v1/attachments/${ids.f}/content`, { headers: extraHeaders });
    assert.equal(await res.text(), "hello friday\n");
    assert.equal((await api("GET", `/attachments?taskId=${ids.t}`)).json.data.length, 1);
  });

  await step("exports: task + project Markdown", async () => {
    let r = await api("GET", `/tasks/${ids.t}/export`);
    assert.match(r.text, /^# Task: Wire the API/);
    assert.match(r.text, /hello\.txt/);
    r = await api("GET", `/projects/${ids.a}/export`);
    for (const s of ["# Project: Smoke Alpha", "### Ongoing (1)", "## Decisions log", "## Notes", "## Linked projects"]) {
      assert.ok(r.text.includes(s), `missing: ${s}`);
    }
  });

  // Files these M4 steps upload are deleted again (the backup step counts attachments).
  const m4Files = [];
  await step("M4 attachments: SVG/HTML never served renderable; downloads are octet-stream attachments", async () => {
    const up = async (name, type, body) => {
      const fd = new FormData();
      fd.set("file", new Blob([body], { type }), name);
      fd.set("projectId", ids.a);
      const r = await api("POST", "/attachments", fd);
      assert.equal(r.status, 201, r.text);
      m4Files.push(r.json.data.id);
      return r.json.data.id;
    };
    for (const [name, type, body] of [
      ["x.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ["x.html", "text/html", "<script>alert(1)</script>"],
    ]) {
      const id = await up(name, type, body);
      const view = await fetch(`${base}/api/v1/attachments/${id}/content`, { headers: extraHeaders });
      assert.equal(view.headers.get("content-type"), "text/plain; charset=utf-8", name);
      assert.equal(view.headers.get("x-content-type-options"), "nosniff");
      assert.match(view.headers.get("content-security-policy") ?? "", /sandbox/);
      const dl = await fetch(`${base}/api/v1/attachments/${id}/content?download`, { headers: extraHeaders });
      assert.equal(dl.headers.get("content-type"), "application/octet-stream");
      assert.match(dl.headers.get("content-disposition") ?? "", new RegExp(`^attachment; filename="${name.replace(".", "\\.")}"`));
      await dl.arrayBuffer();
      await view.arrayBuffer();
    }
    const png = await up("shot.png", "image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]));
    const img = await fetch(`${base}/api/v1/attachments/${png}/content`, { headers: extraHeaders });
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.match(img.headers.get("content-disposition") ?? "", /^inline;/);
    await img.arrayBuffer();
  });

  await step("M4 attachments: bounded text preview, empty upload refused, limits endpoint", async () => {
    const fd = new FormData();
    fd.set("file", new Blob(["line\n".repeat(80_000)], { type: "text/plain" }), "big.log"); // 400 KB
    fd.set("projectId", ids.a);
    const id = (await api("POST", "/attachments", fd)).json.data.id;
    m4Files.push(id);
    const prev = await fetch(`${base}/api/v1/attachments/${id}/content?preview=text`, { headers: extraHeaders });
    assert.equal(prev.status, 200);
    assert.equal(prev.headers.get("x-friday-truncated"), "1");
    assert.equal(prev.headers.get("x-friday-total-bytes"), "400000");
    assert.equal((await prev.arrayBuffer()).byteLength, 256 * 1024);
    const empty = new FormData();
    empty.set("file", new Blob([], { type: "text/plain" }), "empty.txt");
    empty.set("projectId", ids.a);
    const r = await api("POST", "/attachments", empty);
    assert.equal(r.status, 400);
    assert.match(r.json.error.message, /empty/);
    const lim = await api("GET", "/attachments/limits");
    assert.equal(lim.status, 200);
    assert.ok(lim.json.data.maxBytes > 0);
    assert.ok(!lim.json.data.inlineImageTypes.includes("image/svg+xml"));
    for (const f of m4Files) {
      assert.equal((await api("DELETE", `/attachments/${f}`)).status, 200);
      const gone = await fetch(`${base}/api/v1/attachments/${f}/content`, { headers: extraHeaders });
      assert.equal(gone.status, 404, "deleted files are gone, bytes too");
      await gone.arrayBuffer();
    }
  });

  await step("M4 export: multi-project bundle — all, selection order, download name, 400/404", async () => {
    let r = await api("GET", "/export");
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /^# Friday context bundle\n/);
    assert.ok(r.text.includes("## Project: Smoke Alpha") && r.text.includes("## Project: Smoke Beta"));
    r = await api("GET", `/export?projectIds=${ids.b},${ids.a}`);
    assert.ok(r.text.indexOf("## Project: Smoke Beta") < r.text.indexOf("## Project: Smoke Alpha"));
    assert.equal(r.headers.get("x-friday-bundle-projects"), "2");
    const again = await api("GET", `/export?projectIds=${ids.b},${ids.a}`);
    assert.equal(again.text, r.text, "deterministic");
    r = await api("GET", "/export?download");
    assert.equal(r.headers.get("content-disposition"), 'attachment; filename="friday-bundle.md"');
    assert.equal((await api("GET", "/export?projectIds=Not_A_Ref")).status, 400);
    assert.equal((await api("GET", "/export?projectIds=no-such-codename")).status, 404);
    assert.equal((await api("GET", `/export?projectIds=${ids.a},prj_missing1`)).status, 404);
    const dup = await api("POST", "/links", { fromProjectId: ids.b, toProjectId: ids.a, kind: "depends_on" });
    assert.equal(dup.status, 201, "the reverse of a directional link is a different relationship");
    const sym = await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.b, kind: "relates_to" });
    assert.equal(sym.status, 201);
    const symBack = await api("POST", "/links", { fromProjectId: ids.b, toProjectId: ids.a, kind: "relates_to" });
    assert.equal(symBack.status, 409, "relates_to reads both ways");
    assert.match(symBack.json.error.message, /already linked/);
  });

  await step("cli: health, create, done, export", async () => {
    assert.equal(JSON.parse(cli(base, ["health"], process.env.FRIDAY_ACCESS_TOKEN ? { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN } : {})).ok, true);
    const env = process.env.FRIDAY_ACCESS_TOKEN ? { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN } : {};
    const t = JSON.parse(cli(base, ["tasks", "create", "--project", ids.a, "--title", "From CLI", "--assignee", "agent:codex"], env));
    cli(base, ["tasks", "done", t.id], env);
    assert.match(cli(base, ["tasks", "export", t.id], env), /Status:\*\* Completed/);
    const bad = cliStatus(base, ["tasks", "create", "--project", ids.a, "--title", "x", "--deadline", "soon"], env);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /YYYY-MM-DD/);
  });

  if (!external) {
    await step("seed: refuses on a non-empty workspace, ?force=1 adds samples", async () => {
      let r = await api("POST", "/seed");
      assert.equal(r.status, 409);
      r = await api("POST", "/seed?force=1");
      assert.equal(r.status, 201, r.text);
      assert.deepEqual(r.json.data.counts, { projects: 2, tasks: 6, notes: 2, decisions: 2, links: 1 });
    });

    await step("backup: export → replace-import round-trip preserves everything", async () => {
      const before = await api("GET", "/backup");
      assert.equal(before.status, 200);
      assert.equal(before.json.format, "friday-backup");
      assert.equal(before.json.projects.length, 4);
      assert.doesNotMatch(before.text, /friday-smoke/, "no filesystem paths in the backup");

      assert.equal((await api("POST", "/backup", before.text)).status, 409, "non-empty workspace needs mode=replace");
      const bad = await api("POST", "/backup", { format: "friday-backup", version: 1, projects: [{ id: "x" }] });
      assert.equal(bad.status, 400);
      assert.ok(Array.isArray(bad.json.error.issues) && bad.json.error.issues.length > 0);

      // Mutate, then restore the snapshot over it.
      await api("DELETE", `/projects/${ids.b}`);
      const r = await api("POST", "/backup?mode=replace", before.text);
      assert.equal(r.status, 201, r.text);
      assert.equal(r.json.data.mode, "replace");
      assert.equal(r.json.data.imported.attachments, 1, "attachment file still on disk → restored");
      const after = await api("GET", "/backup");
      const strip = (s) => ({ ...s, exportedAt: "-" });
      assert.deepEqual(strip(after.json), strip(before.json));
      assert.equal((await api("GET", `/projects/${ids.b}`)).status, 200);
    });

    await step("cli: backup export → import into a fresh server; seed on empty", async () => {
      const out = path.join(tmpDir("cli"), "backup.json");
      cli(base, ["backup", "export", "--out", out]);
      const fresh = await boot("fresh");
      try {
        const report = JSON.parse(cli(fresh.base, ["backup", "import", out]));
        assert.equal(report.mode, "empty");
        assert.equal(report.imported.projects, 4);
        assert.equal(report.skippedAttachments.length, 1, "file lives in the other data dir");
        assert.equal(cliStatus(fresh.base, ["backup", "import", out]).code, 1, "second import refused without --replace");
        assert.equal(cliStatus(fresh.base, ["backup", "import", out, "--replace=false"]).code, 1, "--replace=false must NOT replace");
        assert.equal(cliStatus(fresh.base, ["backup", "import", out, "--replace=0"]).code, 1, "--replace=0 must NOT replace");
        const extra = cliStatus(fresh.base, ["backup", "import", out, "--replace", "false"]);
        assert.equal(extra.code, 2, "`--replace false` is a usage error, never a replace");
        assert.match(extra.stderr, /unexpected argument "false"/);
        const usage = cliStatus(fresh.base, ["backup", "import", out, "--replace=maybe"]);
        assert.equal(usage.code, 2);
        assert.match(usage.stderr, /is a switch/);
        assert.equal(JSON.parse(cli(fresh.base, ["backup", "import", out, "--replace"])).mode, "replace");
      } finally {
        await stop(fresh);
      }
      const empty = await boot("empty");
      try {
        const seeded = JSON.parse(cli(empty.base, ["seed"]));
        assert.equal(seeded.projects.length, 2);
        assert.equal(cliStatus(empty.base, ["seed"]).code, 1);
      } finally {
        await stop(empty);
      }
    });

    await step("backup: a legacy record that can't be restored makes export refuse (422) and name it", async () => {
      // Simulate a task written under M1's looser rules, directly in the server's database.
      process.removeAllListeners("warning"); // silence node:sqlite's ExperimentalWarning
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(path.join(dataDir, "friday.db"));
      db.prepare("UPDATE tasks SET deadline = ? WHERE id = ?").run("next week", ids.t);
      db.close();
      const refused = await api("GET", "/backup");
      assert.equal(refused.status, 422, refused.text);
      assert.ok(refused.json.error.issues.some((i) => i.includes(ids.t) && i.includes("deadline")), refused.text);
      assert.equal(cliStatus(base, ["backup", "export"]).code, 1);
      assert.equal((await api("PATCH", `/tasks/${ids.t}`, { deadline: null })).status, 200);
      assert.equal((await api("GET", "/backup")).status, 200, "fixed record → export works again");
    });

    await step("backup: export is compact JSON; restore requires canonical millisecond timestamps", async () => {
      const r = await api("GET", "/backup");
      assert.equal(r.status, 200, r.text);
      assert.ok(!r.text.includes("\n"), "compact (no pretty-print)");
      const snap = JSON.parse(r.text);
      assert.match(snap.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      snap.projects[0].createdAt = snap.projects[0].createdAt.replace(/\.\d{3}Z$/, "Z");
      const bad = await api("POST", "/backup?mode=replace", JSON.stringify(snap));
      assert.equal(bad.status, 400, bad.text);
      assert.match(bad.text, /with milliseconds/);
    });

    await step("data stays in FRIDAY_DATA_DIR, outside the repo", async () => {
      assert.ok(fs.existsSync(path.join(dataDir, "friday.db")));
      assert.ok(fs.readdirSync(path.join(dataDir, "attachments")).length >= 1);
      assert.ok(!fs.existsSync(path.join(ROOT, "friday.db")));
    });
  }

  await step("delete cascade cleans up children", async () => {
    assert.equal((await api("DELETE", `/projects/${ids.a}`)).status, 200);
    assert.equal((await api("GET", `/tasks/${ids.t}`)).status, 404);
    assert.equal((await api("GET", `/attachments/${ids.f}`)).status, 404);
    if (external) await api("DELETE", `/projects/${ids.b}`);
  });
}

// ---- phase 1b: M5 — PWA, offline, the full CLI bridge, backup round-trip ------------------

async function phaseM5() {
  const srv = await boot("m5");
  const dir = tmpDir("m5-cli");
  // --url (not FRIDAY_URL) so the flag itself is what reaches the server.
  const run = (args, env = {}) =>
    execFileSync(process.execPath, [CLI, ...args, "--url", srv.base, "--compact"], {
      cwd: dir,
      env: { ...process.env, FRIDAY_ACCESS_TOKEN: "", FRIDAY_URL: "http://127.0.0.1:9", ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const runJson = (args) => JSON.parse(run(args));
  const code = (args) => {
    try {
      run(args);
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  try {
    await step("pwa: manifest is installable (standalone, 192/512/maskable icons that are served)", async () => {
      const r = await fetch(`${srv.base}/manifest.webmanifest`);
      assert.equal(r.status, 200);
      const m = await r.json();
      assert.equal(m.display, "standalone");
      assert.equal(m.start_url, "/");
      assert.ok(m.theme_color);
      for (const want of [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]) {
        const icon = m.icons.find((i) => i.sizes === want[0] && (i.purpose ?? "any") === want[1]);
        assert.ok(icon, `icon ${want.join(" ")}`);
        const img = await fetch(`${srv.base}${icon.src}`);
        assert.equal(img.status, 200, icon.src);
        assert.equal(img.headers.get("content-type"), "image/png");
      }
      assert.equal((await fetch(`${srv.base}/icons/apple-touch-icon.png`)).status, 200);
    });
    await step("icons: every manifest icon, the favicon and the head's icon links resolve, as the right type", async () => {
      const m = await (await fetch(`${srv.base}/manifest.webmanifest`)).json();
      const html = await (await fetch(`${srv.base}/`)).text();
      const linked = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"?]+)/g)].map((x) => x[1]);
      assert.ok(linked.includes("/favicon.ico"), "the page links /favicon.ico");
      const want = new Map([
        ...m.icons.map((i) => [i.src, i.type]),
        ...linked.map((src) => [src, src.endsWith(".ico") ? "image/x-icon" : src.endsWith(".svg") ? "image/svg+xml" : "image/png"]),
        ["/icons/friday-portal.svg", "image/svg+xml"],
      ]);
      assert.ok(want.size >= 8, [...want.keys()].join(" "));
      for (const [src, type] of want) {
        const r = await fetch(`${srv.base}${src}`);
        assert.equal(r.status, 200, src);
        assert.equal(r.headers.get("content-type")?.split(";")[0], type, src);
        assert.ok((await r.arrayBuffer()).byteLength > 200, `${src} has content`);
      }
    });
    await step("pwa: home page links the manifest, apple-touch-icon and theme-color", async () => {
      const html = await (await fetch(`${srv.base}/`)).text();
      assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
      assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/);
      assert.match(html, /<meta name="theme-color" content="#0b0d12"/);
    });
    await step("pwa: /sw.js is served un-cached with the never-cache rules; /offline is a static page", async () => {
      const r = await fetch(`${srv.base}/sw.js`);
      assert.equal(r.status, 200);
      const sw = await r.text();
      assert.match(sw, /isNeverCachedPath/);
      assert.match(sw, /x-friday-auth/);
      const off = await fetch(`${srv.base}/offline`);
      assert.equal(off.status, 200);
      assert.match(await off.text(), /Friday is offline/);
    });
    await step("api: responses that carry workspace data are never cacheable", async () => {
      const r = await fetch(`${srv.base}/api/v1/projects`);
      assert.match(r.headers.get("cache-control") ?? "", /no-store/);
    });

    await step("cli: --url overrides FRIDAY_URL; help covers every resource", async () => {
      assert.equal(runJson(["health"]).ok, true);
      const help = execFileSync(process.execPath, [CLI, "help"], { encoding: "utf8" });
      for (const c of ["bundle", "search", "attachments limits", "backup limits", "auth status", "--json", "--url"]) assert.ok(help.includes(c), c);
    });
    let a, b, t;
    await step("cli: seed, then projects / tasks with full filters / notes / decisions / links", async () => {
      assert.ok(runJson(["seed"]).projects.length > 0);
      a = runJson(["projects", "create", "--name", "Smoke M5", "--description", "bridge"]);
      b = runJson(["projects", "create", "--name", "Smoke M5 dep", "--status", "paused"]);
      t = runJson(["tasks", "create", "--project", a.id, "--title", "Bridge task", "--priority", "urgent", "--deadline", "2026-01-02"]);
      assert.deepEqual(runJson(["tasks", "list", "--project", a.id, "--priority", "urgent", "--unassigned", "--due", "overdue", "--today", "2026-02-01", "--tz", "UTC"]).map((x) => x.id), [t.id]);
      runJson(["notes", "create", "--project", a.id, "--title", "Bridge note", "--body", "searchable-needle"]);
      runJson(["decisions", "create", "--project", a.id, "--title", "Bridge decision"]);
      const l = runJson(["links", "create", "--from", a.id, "--to", b.id, "--kind", "depends_on"]);
      assert.equal(runJson(["links", "get", l.id]).kind, "depends_on");
    });
    await step("cli: search, bundle (picked + --json), project/task export --json", async () => {
      const hits = runJson(["search", "searchable-needle", "--types", "note"]);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].type, "note");
      const bundle = runJson(["bundle", "--projects", `${b.id},${a.id}`, "--json"]);
      assert.deepEqual(bundle.projectIds, [b.id, a.id]);
      assert.match(run(["bundle", "--projects", a.id]), /# Project: Smoke M5/);
      assert.equal(typeof runJson(["projects", "export", a.id, "--json"]).markdown, "string");
      assert.match(runJson(["tasks", "export", t.id, "--json"]).markdown, /Bridge task/);
    });
    await step("cli: attachments limits / upload / preview / download / delete", async () => {
      assert.ok(runJson(["attachments", "limits"]).maxBytes > 0);
      fs.writeFileSync(path.join(dir, "log.txt"), "smoke attachment\n");
      const f = runJson(["attachments", "upload", "log.txt", "--project", a.id, "--task", t.id]);
      assert.equal(execFileSync(process.execPath, [CLI, "attachments", "preview", f.id, "--url", srv.base], { encoding: "utf8" }), "smoke attachment\n");
      run(["attachments", "download", f.id, "--out", "back.txt"]);
      assert.equal(fs.readFileSync(path.join(dir, "back.txt"), "utf8"), "smoke attachment\n");
      run(["attachments", "delete", f.id]);
    });
    await step("backup: CLI export → change → refused without --replace → restore --replace round-trips exactly", async () => {
      const lim = runJson(["backup", "limits"]);
      assert.equal(lim.format, "friday-backup");
      run(["backup", "export", "--out", "snap.json"]);
      const snap = JSON.parse(fs.readFileSync(path.join(dir, "snap.json"), "utf8"));
      const before = runJson(["projects", "list"]).map((p) => p.id).sort();
      const epochBefore = (await fetch(`${srv.base}/api/v1/projects`)).headers.get("x-friday-epoch");
      runJson(["projects", "create", "--name", "after the backup"]);
      assert.equal(code(["backup", "import", "snap.json"]), 1, "non-empty workspace needs --replace");
      const report = runJson(["backup", "import", "snap.json", "--replace"]);
      assert.equal(report.mode, "replace");
      assert.equal(report.imported.projects, snap.projects.length);
      assert.deepEqual(runJson(["projects", "list"]).map((p) => p.id).sort(), before, "exactly the backed-up projects");
      assert.equal(runJson(["tasks", "get", t.id]).title, "Bridge task");
      const epochAfter = (await fetch(`${srv.base}/api/v1/projects`)).headers.get("x-friday-epoch");
      assert.ok(Number(epochAfter) > Number(epochBefore), `epoch ${epochBefore} → ${epochAfter}`);
      // A write still pinned to the old epoch (a tab that hasn't reloaded) is refused.
      const stale = await fetch(`${srv.base}/api/v1/projects`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-friday-epoch": epochBefore },
        body: JSON.stringify({ name: "stale tab" }),
      });
      assert.equal(stale.status, 409);
    });
    await step("backup: an invalid or non-backup file is refused and changes nothing", async () => {
      fs.writeFileSync(path.join(dir, "junk.json"), JSON.stringify({ hello: "world" }));
      const count = runJson(["projects", "list"]).length;
      assert.equal(code(["backup", "import", "junk.json", "--replace"]), 1);
      assert.equal(runJson(["projects", "list"]).length, count);
    });
  } finally {
    await stop(srv);
  }
}

// ---- phase 2: gated, loopback bypass --------------------------------------------

async function phaseGatedLoopback(token) {
  const srv = await boot("gated-lb", { FRIDAY_ACCESS_TOKEN: token });
  try {
    const api = client(srv.base);
    await step("gate (bypass): health says authRequired and never leaks the token", async () => {
      const r = await api("GET", "/health");
      assert.equal(r.json.authRequired, true);
      assert.ok(!r.text.includes(token));
    });
    await step("gate (bypass): loopback client passes without a token", async () => {
      assert.equal((await api("GET", "/projects")).status, 200);
      assert.equal((await api("POST", "/projects", { name: "local" })).status, 201);
    });
    await step("gate (bypass): non-loopback Host (rebinding/LAN name) needs a token", async () => {
      const lanHost = { host: "192.168.1.81:3130" };
      const r = await rawGet(srv.base, "/projects", lanHost);
      assert.equal(r.status, 401);
      assert.match(r.headers["www-authenticate"] ?? "", /Bearer/);
      assert.equal((await rawGet(srv.base, "/projects", { ...lanHost, authorization: `Bearer ${token}` })).status, 200);
      assert.equal((await rawGet(srv.base, "/projects", { host: "localhost:3130" })).status, 200, "loopback name still bypasses");
    });
    await step("gate (bypass): spoofed X-Forwarded-For / x-friday-remote-addr are overwritten", async () => {
      const r = await rawGet(srv.base, "/projects", {
        host: "friday.lan:3130",
        "x-forwarded-for": "127.0.0.1",
        "x-friday-remote-addr": "127.0.0.1",
      });
      assert.equal(r.status, 401);
    });
  } finally {
    await stop(srv);
  }
}

// ---- phase 2b: HTTPS next to HTTP, and the privacy denylist ------------------------

/** One HTTPS request that trusts only `ca`. */
function tlsRequest(port, ca, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port, path: p, method, ca, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function phaseTls(token) {
  const dir = tmpDir("tls");
  const [cert, key, deny, envFile] = ["cert.pem", "key.pem", "denylist.txt", "lan.env"].map((f) => path.join(dir, f));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
  } catch {
    console.log("  – skipped: openssl can't create a test certificate here");
    return;
  }
  const port = await freePort();
  fs.writeFileSync(envFile, `FRIDAY_ACCESS_TOKEN="${token}"\nFRIDAY_AUTH_LOOPBACK=1\nFRIDAY_TLS_CERT=${cert}\nFRIDAY_TLS_KEY=${key}\nFRIDAY_TLS_PORT=${port}\n`, { mode: 0o600 });
  fs.writeFileSync(deny, "# protected\n\nZorblatt Industries\n");
  // Empty strings mean "unset" here, so the env file's values apply.
  const srv = await boot("tls", { FRIDAY_LAN_ENV_FILE: envFile, FRIDAY_DENYLIST_FILE: deny });
  const ca = fs.readFileSync(cert);
  const auth = { authorization: `Bearer ${token}` };
  try {
    await step("https: served next to http, behind the same gate", async () => {
      assert.match(srv.log(), new RegExp(`friday ready on https://127\\.0\\.0\\.1:${port}`));
      assert.equal((await tlsRequest(port, ca, "GET", "/api/v1/health")).status, 200);
      assert.equal((await tlsRequest(port, ca, "GET", "/api/v1/projects")).status, 401);
      assert.equal((await client(srv.base)("GET", "/health")).status, 200, "http still answers");
    });
    await step("https: the session cookie is Secure there, and not over http (whatever the client claims)", async () => {
      const s = await tlsRequest(port, ca, "POST", "/api/v1/auth/login", { body: { token } });
      assert.equal(s.status, 200, s.text);
      assert.match(String(s.headers["set-cookie"]), /; Secure/);
      const cookie = String(s.headers["set-cookie"]).split(";")[0];
      assert.equal((await tlsRequest(port, ca, "GET", "/api/v1/projects", { headers: { cookie } })).status, 200);
      const p = await client(srv.base)("POST", "/auth/login", { token }, { "x-forwarded-proto": "https" });
      assert.equal(p.status, 200);
      assert.doesNotMatch(p.headers.get("set-cookie") ?? "", /Secure/);
    });
    await step("https: same-origin browser writes pass, cross-site ones don't; the worker and manifest are served", async () => {
      const write = (origin) => tlsRequest(port, ca, "POST", "/api/v1/projects", { body: { name: "Over TLS" }, headers: { ...auth, origin } });
      assert.equal((await write(`https://127.0.0.1:${port}`)).status, 201);
      assert.equal((await write("https://evil.example")).status, 403);
      for (const p of ["/sw.js", "/manifest.webmanifest"]) assert.equal((await tlsRequest(port, ca, "GET", p)).status, 200, p);
    });
    await step("denylist: a protected name is refused (422, not echoed); edits apply without a restart", async () => {
      const api = client(srv.base, auth);
      const r = await api("POST", "/projects", { name: "Site for ZORBLATT industries" });
      assert.equal(r.status, 422);
      assert.match(r.json.error.message, /privacy denylist/);
      assert.doesNotMatch(r.text, /zorblatt/i);
      const fd = new FormData();
      fd.set("file", new File(["x"], "zorblatt industries.txt"));
      fd.set("projectId", "over-tls");
      assert.equal((await api("POST", "/attachments", fd)).status, 422);
      assert.ok(!(await api("GET", "/projects")).text.includes("ZORBLATT"));
      // Links may name it (the list has "zorblatt industries"; a host spells it without a space).
      fs.writeFileSync(deny, "zorblatt\n");
      const t = (await api("POST", "/projects/over-tls/tasks", { title: "Links" })).json.data;
      const pr = { url: "https://git.zorblatt.test/zorblatt/api/pull/42" };
      assert.equal((await api("POST", `/tasks/${t.id}/prs`, { ...pr, title: "Zorblatt login" })).status, 422);
      assert.equal((await api("POST", `/tasks/${t.id}/prs`, pr)).status, 201);
      assert.equal((await api("POST", `/tasks/${t.id}/tickets`, { input: "https://zorblatt.test/browse/ABC-1" })).status, 201);
      assert.equal((await api("POST", `/tasks/${t.id}/sessions`, { url: "https://ai.zorblatt.test/s/1" })).status, 201);
      assert.equal((await api("PATCH", `/tasks/${t.id}`, { category: "zorblatt" })).status, 422);
      assert.equal((await api("POST", "/projects/over-tls/recurring", { title: "Zorblatt report", cadence: "daily" })).status, 422);
      const backup = await api("GET", "/backup");
      assert.equal(backup.status, 200, backup.text.slice(0, 200));
      assert.equal((await api("POST", "/backup?mode=replace", backup.text)).status, 201);
      fs.writeFileSync(deny, "# nothing protected any more\n");
      assert.equal((await api("POST", "/projects", { name: "Zorblatt Industries" })).status, 201);
    });
  } finally {
    await stop(srv);
  }

  const broken = await boot("tls-broken", { FRIDAY_TLS_CERT: path.join(dir, "missing.pem"), FRIDAY_TLS_KEY: key });
  try {
    await step("https: an unusable certificate turns off HTTPS only, and says why", async () => {
      assert.match(broken.log(), /HTTPS is off — FRIDAY_TLS_CERT could not be read \(ENOENT\)/);
      assert.equal((await client(broken.base)("GET", "/projects")).status, 200);
    });
  } finally {
    await stop(broken);
  }
}

// ---- phase 3: gated, loopback must authenticate too --------------------------------

async function phaseGatedStrict(token) {
  const envFile = path.join(tmpDir("lanenv"), "lan.env");
  fs.writeFileSync(envFile, `# test file\nFRIDAY_ACCESS_TOKEN="${token}"\nFRIDAY_AUTH_LOOPBACK=1\n`, { mode: 0o600 });
  const srv = await boot("gated-strict", { FRIDAY_LAN_ENV_FILE: envFile });
  try {
    const api = client(srv.base);
    await step("gate (strict, from FRIDAY_LAN_ENV_FILE): health stays public", async () => {
      const r = await api("GET", "/health");
      assert.equal(r.status, 200);
      assert.equal(r.json.authRequired, true);
      assert.ok(!r.text.includes(token));
    });
    await step("gate (strict): no credentials / wrong Bearer → 401 on every API route", async () => {
      for (const p of ["/projects", "/tasks", "/backup", "/auth/session", "/search?q=x", "/export", "/export?projectIds=prj_abcd1234", "/attachments/limits"]) {
        const r = await api("GET", p);
        if (p === "/auth/session") assert.equal(r.json.data.authenticated, false);
        else assert.equal(r.status, 401, p);
      }
      assert.equal((await api("POST", "/seed")).status, 401);
      assert.equal((await api("GET", "/projects", undefined, { authorization: "Bearer wrong-token-wrong-token" })).status, 401);
    });
    await step("gate (strict): Bearer token grants access; responses are never cacheable", async () => {
      const r = await api("POST", "/projects", { name: "Gated" }, { authorization: `Bearer ${token}` });
      assert.equal(r.status, 201, r.text);
      const g = await api("GET", "/projects", undefined, { authorization: `Bearer ${token}` });
      assert.match(g.headers.get("cache-control") ?? "", /no-store/);
      assert.equal(g.headers.get("x-friday-auth"), "required", "lets the service worker purge cached reads");
      assert.match((await api("GET", "/projects")).headers.get("cache-control") ?? "", /no-store/, "401s too");
    });
    await step("gate (strict): browser login → HttpOnly SameSite=Lax cookie → logout", async () => {
      const bad = await api("POST", "/auth/login", { token: "nope-nope-nope-nope" });
      assert.equal(bad.status, 401);
      assert.equal((await api("POST", "/auth/login", { token, extra: 1 })).status, 400, "unknown fields refused");
      const ok = await api("POST", "/auth/login", { token });
      assert.equal(ok.status, 200, ok.text);
      const setCookie = ok.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /friday_session=v1\./);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.ok(!setCookie.includes(token), "cookie is a signature, not the token");
      const cookie = setCookie.split(";")[0];
      assert.equal((await api("GET", "/projects", undefined, { cookie })).status, 200);
      const session = await api("GET", "/auth/session", undefined, { cookie });
      assert.deepEqual(session.json.data, { authRequired: true, authenticated: true, via: "session" });
      const tampered = cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
      assert.equal((await api("GET", "/projects", undefined, { cookie: tampered })).status, 401);
      const out = await api("POST", "/auth/logout");
      assert.match(out.headers.get("set-cookie") ?? "", /friday_session=; .*Max-Age=0/);
    });
    await step("gate (strict): /unlock page renders", async () => {
      const r = await fetch(`${srv.base}/unlock`);
      assert.equal(r.status, 200);
      assert.match(await r.text(), /Unlock this workspace/);
    });
    await step("gate (strict): CLI exit 4 without token, works with env or --token", async () => {
      const denied = cliStatus(srv.base, ["projects", "list"]);
      assert.equal(denied.code, 4);
      assert.match(denied.stderr, /requires an access token/);
      assert.ok(!denied.stderr.includes(token));
      assert.equal(cliStatus(srv.base, ["projects", "list"], { FRIDAY_ACCESS_TOKEN: "wrong-wrong-wrong-wrong" }).code, 4);
      assert.ok(JSON.parse(cli(srv.base, ["projects", "list"], { FRIDAY_ACCESS_TOKEN: token })).length >= 1);
      assert.ok(JSON.parse(cli(srv.base, ["projects", "list", "--token", token])).length >= 1);
      assert.equal(JSON.parse(cli(srv.base, ["health"])).authRequired, true, "health needs no token");
    });
    await step("gate (strict): CLI auth status / login report the gate; a wrong token on login exits 4", async () => {
      const anon = JSON.parse(cli(srv.base, ["auth", "status"]));
      assert.deepEqual([anon.authRequired, anon.authenticated], [true, false]);
      const me = JSON.parse(cli(srv.base, ["auth", "status"], { FRIDAY_ACCESS_TOKEN: token }));
      assert.deepEqual([me.authenticated, me.via], [true, "bearer"]);
      assert.equal(JSON.parse(cli(srv.base, ["auth", "login"], { FRIDAY_ACCESS_TOKEN: token })).authenticated, true);
      const bad = cliStatus(srv.base, ["auth", "login", "--token", "not-the-token-at-all"]);
      assert.equal(bad.code, 4);
      assert.ok(!bad.stderr.includes(token));
    });
  } finally {
    await stop(srv);
  }
}

// ---- phase 4: misconfiguration & no trusted wrapper ---------------------------------

async function phaseFailClosed(token) {
  const emptyEnv = path.join(tmpDir("emptyenv"), "lan.env");
  fs.writeFileSync(emptyEnv, "# FRIDAY_ACCES_TOKEN misspelled on purpose\nFRIDAY_ACCES_TOKEN=abc\n", { mode: 0o600 });
  const broken = await boot("env-no-token", { FRIDAY_LAN_ENV_FILE: emptyEnv });
  try {
    await step("fail-closed: env file without FRIDAY_ACCESS_TOKEN → gate on, LAN refused (503)", async () => {
      const h = await client(broken.base)("GET", "/health");
      assert.equal(h.json.authRequired, true);
      const r = await rawGet(broken.base, "/projects", { host: "192.168.1.81:3130" });
      assert.equal(r.status, 503);
      assert.match(broken.log(), /MISCONFIGURED/);
    });
  } finally {
    await stop(broken);
  }

  const bare = await boot("bare-next", { FRIDAY_ACCESS_TOKEN: token }, { bare: true });
  try {
    await step("fail-closed: bare `next start` gives NO loopback exemption, even with spoofed headers", async () => {
      const api = client(bare.base);
      assert.equal((await api("GET", "/projects")).status, 401, "loopback without wrapper must authenticate");
      const spoof = await rawGet(bare.base, "/projects", { host: "127.0.0.1", "x-friday-remote-addr": "127.0.0.1", "x-forwarded-for": "127.0.0.1" });
      assert.equal(spoof.status, 401);
      assert.equal((await api("GET", "/projects", undefined, { authorization: `Bearer ${token}` })).status, 200);
    });

    await step("fail-closed: without the wrapper, rotating the address header can't dodge login throttling", async () => {
      const api = client(bare.base);
      const statuses = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await api("POST", "/auth/login", { token: "wrong-token-wrong-token" }, { "x-friday-remote-addr": `10.9.0.${i}` })).status);
      }
      assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
      assert.equal(statuses[10], 429, "11th attempt throttled despite a fresh spoofed address");
    });
  } finally {
    await stop(bare);
  }
}

// ---- phase 4b: limits that hold under load ----------------------------------------

async function phaseLimits(token) {
  const gated = await boot("throttle", { FRIDAY_ACCESS_TOKEN: token, FRIDAY_AUTH_LOOPBACK: "1" });
  try {
    await step("limits: 25 concurrent wrong logins → at most 10 are checked, the rest get 429", async () => {
      const api = client(gated.base);
      const statuses = await Promise.all(Array.from({ length: 25 }, () => api("POST", "/auth/login", { token: "wrong-token-wrong-token" }).then((r) => r.status)));
      const checked = statuses.filter((s) => s === 401).length;
      assert.ok(checked <= 10, `${checked} attempts were checked (limit 10): ${statuses.join(",")}`);
      assert.equal(statuses.filter((s) => s === 429).length, 25 - checked);
    });
  } finally {
    await stop(gated);
  }

  const bundle = await boot("bundle-limit", { FRIDAY_MAX_BUNDLE_MB: "0.004" }); // ≈4 KB bundle cap
  try {
    await step("M4 limits: a multi-project bundle past FRIDAY_MAX_BUNDLE_MB is refused (413)", async () => {
      const api = client(bundle.base);
      assert.equal((await api("POST", "/seed")).status, 201);
      const r = await api("GET", "/export");
      assert.equal(r.status, 413, r.text.slice(0, 200));
      assert.match(r.json.error.message, /pick fewer projects/);
      const one = (await api("GET", "/projects")).json.data[0].id;
      assert.equal((await api("GET", `/projects/${one}/export`)).status, 200, "single-project export is unaffected");
    });
  } finally {
    await stop(bundle);
  }

  const small = await boot("backup-limit", { FRIDAY_MAX_BACKUP_MB: "0.002" }); // ≈2 KB restore limit
  try {
    await step("limits: export refuses (422) a backup larger than this server would restore", async () => {
      const api = client(small.base);
      assert.equal((await api("POST", "/seed")).status, 201);
      const r = await api("GET", "/backup");
      assert.equal(r.status, 422, r.text);
      assert.match(r.json.error.message, /over this server's restore limit.*FRIDAY_MAX_BACKUP_MB/);
      assert.equal(cliStatus(small.base, ["backup", "export"]).code, 1);
    });
    await step("limits: a restore whose translated history would outgrow the limit is refused (413), changing nothing", async () => {
      const api = client(small.base);
      const ts = "2026-01-01T00:00:00.000Z";
      const base = { createdAt: ts, updatedAt: ts };
      const snap = {
        format: "friday-backup", version: 1, exportedAt: ts, app: { name: "friday", version: "0.1.0", schemaVersion: 5 },
        projects: [{ id: "prj_aaaa1111", name: "Old", description: "", status: "active", metadata: {}, ...base }],
        tasks: [0, 1, 2, 3].map((i) => ({ id: `tsk_aaaa000${i}`, projectId: "prj_aaaa1111", title: "x", body: "", status: "blocked", priority: "low", deadline: null, assignees: [], ...base })),
        notes: [], decisions: [], links: [], attachments: [],
      };
      const before = (await api("GET", "/tasks")).text;
      const r = await api("POST", "/backup?mode=replace", snap);
      assert.equal(r.status, 413, r.text);
      assert.match(r.json.error.message, /nothing was restored\. Raise FRIDAY_MAX_BACKUP_MB/);
      assert.equal((await api("GET", "/tasks")).text, before);
    });
  } finally {
    await stop(small);
  }
}

// ---- phase 5: oldest supported Node --------------------------------------------

async function phaseOldNode(node) {
  const version = execFileSync(node, ["--version"], { encoding: "utf8" }).trim();
  const srv = await boot("node22", {}, { node });
  try {
    await step(`node ${version}: serve.mjs starts and serves; the CLI runs (not a silent exit 0)`, async () => {
      const h = await client(srv.base)("GET", "/health");
      assert.equal(h.status, 200);
      assert.match(srv.log(), /friday ready on .* — no access gate/);
      const health = JSON.parse(cli(srv.base, ["health"], {}, node));
      assert.equal(health.ok, true);
      const p = JSON.parse(cli(srv.base, ["projects", "create", "--name", "Node 22"], {}, node));
      assert.match(p.id, /^prj_/);
    });
  } finally {
    await stop(srv);
  }
}

// ---- main ----------------------------------------------------------------------

const started = Date.now();
try {
  if (process.env.FRIDAY_URL) {
    const base = process.env.FRIDAY_URL.replace(/\/+$/, "");
    console.log(`Friday smoke (external) → ${base}`);
    await phaseOpen(base, { external: true });
  } else {
    if (!fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
      console.error("smoke: no production build. Run `npm run build` first.");
      process.exit(2);
    }
    const token = randomBytes(24).toString("base64url");
    console.log("Friday smoke — phase 1: open server");
    const open = await boot("open");
    try {
      await phaseOpen(open.base, { dataDir: open.dataDir });
    } finally {
      await stop(open);
    }
    console.log("Friday smoke — phase 1b: M5 (PWA, offline, CLI bridge, backup round-trip)");
    await phaseM5();
    console.log("Friday smoke — phase 2: access gate with loopback bypass");
    await phaseGatedLoopback(token);
    console.log("Friday smoke — phase 2b: HTTPS next to HTTP, privacy denylist");
    await phaseTls(token);
    console.log("Friday smoke — phase 3: access gate, loopback must authenticate (env file)");
    await phaseGatedStrict(token);
    console.log("Friday smoke — phase 4: fail-closed (tokenless env file, bare next start)");
    await phaseFailClosed(token);
    console.log("Friday smoke — phase 4b: limits under load (concurrent logins, export size)");
    await phaseLimits(token);
    const oldNode = findOldNode();
    if (oldNode) {
      console.log("Friday smoke — phase 5: oldest supported Node line (22.13–22.17)");
      await phaseOldNode(oldNode);
    } else {
      console.log("Friday smoke — phase 5 skipped: no Node 22.13–22.17 installed under ~/.nvm");
    }
  }
  console.log(`\n${passed} checks passed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
} catch {
  console.error(`\nSmoke FAILED after ${passed} passing checks.`);
  process.exitCode = 1;
} finally {
  cleanup();
}
