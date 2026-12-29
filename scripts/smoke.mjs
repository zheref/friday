#!/usr/bin/env node
// Smoke test: health + CRUD across every resource, plus exports and the CLI.
// Runs against a live server: FRIDAY_URL (default http://127.0.0.1:3000). Cleans up after itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";

const BASE = (process.env.FRIDAY_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const CLI = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "bin", "friday.mjs");
let passed = 0;

async function api(method, p, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers["content-type"] = "application/json";
  }
  const res = await fetch(`${BASE}/api/v1${p}`, init);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, text, headers: res.headers };
}

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
    throw err;
  }
}

const cli = (...args) => execFileSync(process.execPath, [CLI, ...args], { env: { ...process.env, FRIDAY_URL: BASE }, encoding: "utf8" });

console.log(`Friday smoke → ${BASE}`);
const ids = {};

try {
  await step("health", async () => {
    const r = await api("GET", "/health");
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, "ok");
    assert.equal(r.json.data.storage.backend, "sqlite");
  });

  await step("projects: create ×2, list, get, patch", async () => {
    let r = await api("POST", "/projects", { name: "Smoke Alpha", description: "## Goal\nShip it.", metadata: { repo: "~/Code/alpha", owner: "me" } });
    assert.equal(r.status, 201, r.text);
    ids.a = r.json.data.id;
    r = await api("POST", "/projects", { name: "Smoke Beta", status: "paused" });
    assert.equal(r.status, 201);
    ids.b = r.json.data.id;
    r = await api("GET", "/projects");
    assert.ok(r.json.data.some((p) => p.id === ids.a));
    r = await api("PATCH", `/projects/${ids.a}`, { status: "active", metadata: { repo: "~/Code/alpha", stage: 1 } });
    assert.equal(r.json.data.metadata.stage, 1);
    r = await api("GET", `/projects/${ids.a}`);
    assert.equal(r.json.data.name, "Smoke Alpha");
  });

  await step("validation: bad input → 4xx", async () => {
    assert.equal((await api("POST", "/projects", { name: "" })).status, 400);
    assert.equal((await api("POST", "/tasks", { projectId: "prj_nope", title: "x" })).status, 400);
    assert.equal((await api("PATCH", `/projects/${ids.a}`, { status: "bogus" })).status, 400);
    assert.equal((await api("GET", "/tasks/tsk_missing")).status, 404);
    assert.equal((await api("POST", "/projects", { name: "x" }, { origin: "https://evil.example" })).status, 403);
  });

  await step("tasks: create, filter by assignee, patch, done", async () => {
    let r = await api("POST", "/tasks", {
      projectId: ids.a,
      title: "Wire the API",
      body: "# Details\n- [ ] routes\n- [ ] tests",
      priority: "high",
      deadline: "2027-01-15",
      assignees: ["self", "agent:claude", { kind: "person", name: "Ana" }],
    });
    assert.equal(r.status, 201, r.text);
    ids.t = r.json.data.id;
    assert.equal(r.json.data.assignees.length, 3);
    r = await api("GET", `/tasks?projectId=${ids.a}&assignee=agent:claude`);
    assert.equal(r.json.data.length, 1);
    r = await api("GET", `/tasks?assignee=person`);
    assert.ok(r.json.data.some((t) => t.id === ids.t));
    r = await api("PATCH", `/tasks/${ids.t}`, { status: "in_progress", assignees: ["agent:claude"] });
    assert.equal(r.json.data.status, "in_progress");
    assert.deepEqual(r.json.data.assignees, [{ kind: "agent", name: "claude" }]);
    r = await api("GET", `/tasks?status=in_progress&projectId=${ids.a}`);
    assert.equal(r.json.data.length, 1);
  });

  await step("notes: create, patch, get", async () => {
    let r = await api("POST", "/notes", { projectId: ids.a, title: "Research", body: "Node 22 ships `node:sqlite`." });
    assert.equal(r.status, 201);
    ids.n = r.json.data.id;
    r = await api("PATCH", `/notes/${ids.n}`, { body: "Updated." });
    assert.equal(r.json.data.body, "Updated.");
  });

  await step("decisions: create, patch", async () => {
    let r = await api("POST", "/decisions", { projectId: ids.a, title: "Use SQLite", context: "Local-first.", decision: "node:sqlite behind StorageAdapter.", consequences: "No native deps." });
    assert.equal(r.status, 201);
    ids.d = r.json.data.id;
    assert.ok(r.json.data.decidedAt);
    r = await api("PATCH", `/decisions/${ids.d}`, { status: "superseded" });
    assert.equal(r.json.data.status, "superseded");
  });

  await step("links: create, reject self/duplicate, list", async () => {
    let r = await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.b, kind: "depends_on", note: "needs beta API" });
    assert.equal(r.status, 201, r.text);
    ids.l = r.json.data.id;
    assert.equal((await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.a })).status, 400);
    assert.equal((await api("POST", "/links", { fromProjectId: ids.a, toProjectId: ids.b, kind: "depends_on" })).status, 409);
    r = await api("GET", `/links?projectId=${ids.b}`);
    assert.equal(r.json.data.length, 1);
  });

  await step("attachments: upload, metadata, download bytes", async () => {
    const fd = new FormData();
    fd.set("file", new Blob(["hello friday\n"], { type: "text/plain" }), "hello.txt");
    fd.set("projectId", ids.a);
    fd.set("taskId", ids.t);
    let r = await api("POST", "/attachments", fd);
    assert.equal(r.status, 201, r.text);
    ids.f = r.json.data.id;
    assert.equal(r.json.data.size, 13);
    const res = await fetch(`${BASE}/api/v1/attachments/${ids.f}/content`);
    assert.equal(await res.text(), "hello friday\n");
    r = await api("GET", `/attachments?taskId=${ids.t}`);
    assert.equal(r.json.data.length, 1);
  });

  await step("export: task + project Markdown", async () => {
    let r = await api("GET", `/tasks/${ids.t}/export`);
    assert.match(r.headers.get("content-type"), /text\/markdown/);
    assert.match(r.text, /^# Task: Wire the API/);
    assert.match(r.text, /### Details/); // body headings demoted under "## Description"
    assert.match(r.text, /hello\.txt/);
    r = await api("GET", `/projects/${ids.a}/export`);
    for (const s of ["# Project: Smoke Alpha", "## Metadata", "## Tasks", "### In progress (1)", "## Decisions log", "Use SQLite", "## Notes", "## Linked projects", "depends on"]) {
      assert.ok(r.text.includes(s), `project export missing: ${s}`);
    }
  });

  await step("cli: health, list, create, export", async () => {
    assert.equal(JSON.parse(cli("health")).status, "ok");
    const t = JSON.parse(cli("tasks", "create", "--project", ids.a, "--title", "From CLI", "--assignee", "agent:codex", "--priority", "low"));
    assert.equal(t.assignees[0].name, "codex");
    JSON.parse(cli("tasks", "done", t.id));
    assert.match(cli("tasks", "export", t.id), /Status:\*\* Done/);
    assert.match(cli("projects", "export", ids.a), /From CLI/);
  });

  await step("delete cascade: project removes children + files", async () => {
    assert.equal((await api("DELETE", `/notes/${ids.n}`)).status, 200);
    assert.equal((await api("DELETE", `/links/${ids.l}`)).status, 200);
    assert.equal((await api("DELETE", `/projects/${ids.a}`)).status, 200);
    assert.equal((await api("GET", `/tasks/${ids.t}`)).status, 404);
    assert.equal((await api("GET", `/attachments/${ids.f}`)).status, 404);
    assert.equal((await api("GET", `/decisions/${ids.d}`)).status, 404);
    assert.equal((await api("DELETE", `/projects/${ids.b}`)).status, 200);
  });

  console.log(`\n${passed} checks passed.`);
} catch {
  console.error(`\nSmoke failed after ${passed} passing checks.`);
  for (const id of [ids.a, ids.b]) if (id) await api("DELETE", `/projects/${id}`).catch(() => {});
  process.exit(1);
}
