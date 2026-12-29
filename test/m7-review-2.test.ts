// M7 Codex pass 2 — regressions: seeding is checked and atomic, the schema's own words never
// block a backup, a delete that can't check fails, and the corporate download is safe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { DENYLIST_MESSAGE } from "../src/lib/denylist.ts";
import type { Task } from "../src/lib/storage/types.ts";
import { isolateWorkspace } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = new URL("../src/app/api/v1/", import.meta.url);

async function call(method: string, route: string, opts: { params?: Record<string, string>; query?: string; body?: unknown } = {}) {
  const mod = (await import(new URL(`${route}/route.ts`, API).href)) as Record<string, Handler>;
  const body = opts.body === undefined ? {} : opts.body instanceof FormData ? { body: opts.body } : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } };
  const res = await mod[method](new Request(`http://127.0.0.1/api/v1/x${opts.query ?? ""}`, { method, ...body }), { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  const json = JSON.parse(text);
  return { status: res.status, text, json, data: json.data, message: json.error?.message as string | undefined, issues: json.error?.issues as string[] | undefined };
}

let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
let task: Task;
const savedList = process.env.FRIDAY_DENYLIST_FILE;
let list: string;
const deny = (...terms: string[]) => fs.writeFileSync(list, terms.join("\n"));
const store = () => iso.t.store;

before(async () => {
  iso = await isolateWorkspace();
  list = path.join(iso.t.dir, "deny.txt");
  process.env.FRIDAY_DENYLIST_FILE = list;
});
after(() => {
  process.env.FRIDAY_DENYLIST_FILE = savedList;
  iso.restore();
});
beforeEach(async () => {
  fs.rmSync(list, { recursive: true, force: true });
  for (const x of await store().listProjects()) await store().deleteProject(x.id);
  const p = await store().createProject({ name: "Atlas" });
  task = await store().createTask({ projectId: p.id, title: "Wire it" });
});

describe("P1 · seeding: checked, and all or nothing", () => {
  const all = async () => {
    const s = store();
    return [await s.listProjects(), await s.listTasks(), await s.listNotes(), await s.listDecisions(), await s.listLinks()].map((l) => l.length);
  };
  test("a protected name anywhere in the samples: 422, not echoed, and nothing is stored", async () => {
    await store().deleteProject((await store().listProjects())[0].id);
    // A project's text, a task's person, a note, a decision, the last link's note, and one that
    // exists only in a derived codename.
    for (const term of ["TestFlight", "luis", "CRDTs", "Opaque, monotonic", "needs the change feed", "atlas-sync-api"]) {
      deny(term);
      const r = await call("POST", "seed");
      assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE], term);
      assert.ok(!r.text.toLowerCase().includes(term.toLowerCase()), term);
      assert.deepEqual(await all(), [0, 0, 0, 0, 0], term);
    }
    deny("zorblatt");
    assert.equal((await call("POST", "seed")).status, 201);
    assert.deepEqual(await all(), [2, 6, 2, 2, 1]);
  });

  test("any failure part-way rolls everything back; ?force leaves existing records alone", async () => {
    const before = await all();
    const bad = { projects: [{ name: "One" }], tasks: [{ project: 0, title: "T" }], notes: [], decisions: [], links: [{ from: 0, to: 0 }] };
    await assert.rejects(store().createSample(bad), /cannot link to itself/);
    assert.deepEqual(await all(), before);
    deny("luis");
    assert.equal((await call("POST", "seed", { query: "?force=1" })).status, 422);
    assert.deepEqual(await all(), before);
  });
});

describe("P1 · the schema's own words are not names", () => {
  test("“Eve” on the list: a status event, every enum field, and the envelope still round-trip", async () => {
    await store().addTicket(task.id, { provider: "github", key: "o/r#1" });
    await store().updateTask(task.id, { assignees: [{ kind: "agent", name: "codex" }] });
    const q = await store().createProject({ name: "Borealis" });
    const [p] = (await store().listProjects()).filter((x) => x.name === "Atlas");
    await store().createLink({ fromProjectId: p.id, toProjectId: q.id, kind: "depends_on" });
    deny("Eve", "tive", "medi", "github", "depends", "friday-back", "0.1.0", "friday");
    assert.equal((await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { status: "completed" } })).status, 200);
    const event = (await store().listHistory(task.id))![0];
    assert.deepEqual([event.kind, event.body], ["event", "Status changed from Pending to Completed"]);
    // The event about the ticket was recorded before "github" was listed: that is free text.
    const linked = (await store().listHistory(task.id))!.find((h) => h.body.startsWith("Ticket linked"))!;
    const refused = await call("GET", "backup");
    assert.deepEqual([refused.status, refused.issues!.length], [422, 1], refused.text);
    assert.ok(refused.issues![0].includes(`(${linked.id}).body`));
    assert.equal((await call("DELETE", "tasks/[id]/history/[entryId]", { params: { id: task.id, entryId: linked.id } })).status, 200);

    const ok = await call("GET", "backup");
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await call("POST", "backup", { query: "?mode=replace", body: ok.json })).status, 201);
  });

  test("exempt only as an exact value in its own field: free text and metadata are still checked", async () => {
    const [p] = await store().listProjects();
    deny("eve", "friday");
    const refused = async (what: string, r: ReturnType<typeof call>) => assert.equal((await r).message, DENYLIST_MESSAGE, what);
    await refused("title", call("POST", "tasks", { body: { projectId: p.id, title: "event" } }));
    await refused("assignee name", call("POST", "tasks", { body: { projectId: p.id, title: "x", assignees: [{ kind: "person", name: "Eve" }] } }));
    await refused("metadata under an enum's name", call("PATCH", "projects/[id]", { params: { id: p.id }, body: { metadata: { kind: "event" } } }));
    await refused("a value that isn't in the enum", call("POST", "tasks/[id]/history", { params: { id: task.id }, body: { kind: "Eve", body: "x" } }));
    await refused("another field's word", call("POST", "tasks", { body: { projectId: p.id, title: "x", status: "event" } }));
    await refused("a project named like the app", call("POST", "projects", { body: { name: "friday" } }));
    fs.rmSync(list);
    const snap = (await call("GET", "backup")).json;
    deny("eve", "friday");
    await refused("the envelope can't carry text", call("POST", "backup", { query: "?mode=replace", body: { ...snap, app: { ...snap.app, note: "Eve" } } }));
    await refused("nor its version", call("POST", "backup", { query: "?mode=replace", body: { ...snap, app: { ...snap.app, version: "Eve" } } }));
  });
});

describe("P2 · deleting history while the list can't be read", () => {
  test("503 and nothing changes; once readable, the text is erased", async () => {
    const h = (await store().addHistory(task.id, { body: "Zorblatt said no" }))!;
    const del = () => call("DELETE", "tasks/[id]/history/[entryId]", { params: { id: task.id, entryId: h.id } });
    fs.mkdirSync(list);
    const log = console.error;
    console.error = () => {};
    try {
      assert.equal((await del()).status, 503);
    } finally {
      console.error = log;
    }
    assert.deepEqual(await store().listHistory(task.id), [h], "not even soft-deleted");
    fs.rmdirSync(list);
    deny("zorblatt");
    assert.equal((await del()).status, 200);
    const [after] = (await store().listHistory(task.id, { includeDeleted: true }))!;
    assert.deepEqual([after.body, !!after.deletedAt], ["[protected name]", true]);
  });
});

describe("P2 · the corporate skill's backup download", () => {
  test("run for real: a refusal keeps the earlier file and leaves no temp file; a success replaces it", async () => {
    const skill = fs.readFileSync(new URL("../skills/friday-corporate/SKILL.md", import.meta.url), "utf8");
    const snippet = /^tmp=\$\(mktemp .*\n^curl -fsS .*\/api\/v1\/backup" .*$/m.exec(skill)?.[0];
    assert.ok(snippet, "the documented command");
    let status = 422;
    const server = http.createServer((_req, res) => res.writeHead(status).end(status === 200 ? "new" : '{"error":{}}'));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const cwd = fs.mkdtempSync(path.join(iso.t.dir, "dl-"));
    const run = () =>
      new Promise<void>((done, fail) => {
        const env = { PATH: process.env.PATH, FRIDAY_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, FRIDAY_TOKEN: "test" };
        spawn("sh", ["-c", snippet], { cwd, env: env as unknown as NodeJS.ProcessEnv, stdio: "ignore" }).on("error", fail).on("exit", () => done());
      });
    try {
      fs.writeFileSync(path.join(cwd, "friday-backup.json"), "old");
      for (status of [401, 422, 200]) {
        await run();
        assert.deepEqual(fs.readdirSync(cwd), ["friday-backup.json"], String(status));
        assert.equal(fs.readFileSync(path.join(cwd, "friday-backup.json"), "utf8"), status === 200 ? "new" : "old", String(status));
      }
    } finally {
      server.close();
    }
  });
});
