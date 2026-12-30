// M7 Codex pass 1 — regressions: the denylist also covers what Friday derives or records itself,
// a downloaded backup can always be restored, ticket identity, and restore counts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, test } from "node:test";

import { BackupValidationError, validateBackup } from "../src/lib/backup.ts";
import { describeCounts, isEmptyWorkspace, lostWithoutReplacement, previewBackup } from "../src/lib/backup-preview.ts";
import { DENYLIST_MESSAGE } from "../src/lib/denylist.ts";
import type { Project, Task } from "../src/lib/storage/types.ts";
import { isTicketUrl, parseTicketReference } from "../src/lib/tickets.ts";
import { isolateWorkspace, tempStore } from "./helpers.ts";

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
let p: Project;
let task: Task;
const savedList = process.env.FRIDAY_DENYLIST_FILE;
let list: string;
const deny = (...terms: string[]) => fs.writeFileSync(list, terms.join("\n"));
const store = () => iso.t.store;
const events = async (id = task.id) => (await store().listHistory(id, { kind: ["event"] }))!.map((h) => h.body);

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
  p = await store().createProject({ name: "Atlas" });
  task = await store().createTask({ projectId: p.id, title: "Wire it" });
});

describe("P1 · automatic events never keep a protected name", () => {
  test("removing an assignee whose name was listed later: allowed, and recorded without it", async () => {
    await store().updateTask(task.id, { assignees: [{ kind: "person", name: "Zorblatt" }, { kind: "agent", name: "claude" }] });
    deny("zorblatt");
    const r = await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { assignees: [] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.assignees, []);
    assert.equal((await events())[0], "Assignees changed from [protected name] (person), claude (agent) to unassigned");
  });

  test("swapping one protected name for another change is still recorded as a change", async () => {
    await store().updateTask(task.id, { assignees: [{ kind: "person", name: "Zorblatt" }] });
    deny("zorblatt", "quuxley");
    await store().updateTask(task.id, { assignees: [{ kind: "person", name: "Quuxley" }] });
    assert.equal((await events())[0], "Assignees changed from [protected name] (person) to [protected name] (person)");
  });

  test("unlinking a ticket, and moving out of a project", async () => {
    const k = (await store().addTicket(task.id, { provider: "github", key: "zorblatt/api#1" }))!;
    const z = await store().createProject({ name: "Zorblatt" });
    const t2 = await store().createTask({ projectId: z.id, title: "Two" });
    deny("zorblatt");
    assert.equal((await call("DELETE", "tasks/[id]/tickets/[ticketId]", { params: { id: task.id, ticketId: k.id } })).status, 200);
    assert.equal((await events())[0], "Ticket unlinked: [protected name] (github)");
    assert.equal((await call("PATCH", "tasks/[id]", { params: { id: t2.id }, body: { projectId: "atlas" } })).status, 200);
    assert.deepEqual(await events(t2.id), ["Project changed from [protected name] to atlas"]);
  });

  test("a term that spans the wording: generic text, or no event at all", async () => {
    await store().updateTask(task.id, { assignees: [{ kind: "person", name: "Bob" }] });
    deny("bob (person)");
    await store().updateTask(task.id, { assignees: [] });
    assert.equal((await events())[0], "Assignees changed");
    deny("status changed");
    const n = (await events()).length;
    assert.equal((await store().updateTask(task.id, { status: "completed" }))!.status, "completed");
    assert.equal((await events()).length, n);
  });

  test("an unreadable list: a ticket can still be unlinked, recorded without details", async () => {
    const k = (await store().addTicket(task.id, { provider: "jira", key: "ABC-1" }))!;
    fs.mkdirSync(list);
    const log = console.error;
    console.error = () => {};
    try {
      assert.equal((await call("DELETE", "tasks/[id]/tickets/[ticketId]", { params: { id: task.id, ticketId: k.id } })).status, 200);
      assert.equal((await events())[0], "Ticket unlinked");
    } finally {
      console.error = log;
    }
  });
});

describe("P1 · a downloaded backup passes the same denylist a restore does", () => {
  test("GET refuses with 422 and says where, never what; once cleaned up, it round-trips", async () => {
    const t2 = await store().createTask({ projectId: p.id, title: "Call Zorblatt", assignees: [{ kind: "person", name: "Zorblatt" }] });
    await store().updateTask(t2.id, { assignees: [] }); // an old event that names them
    const gone = (await store().addHistory(t2.id, { body: "Zorblatt said no" }))!;
    await store().deleteHistory(t2.id, gone.id); // soft-deleted: the text is still stored
    await store().updateProject(p.id, { metadata: { "zorblatt-id": 1 } });
    assert.equal((await call("GET", "backup")).status, 200);

    deny("ZORBLATT");
    const r = await call("GET", "backup");
    assert.equal(r.status, 422);
    assert.match(r.message!, /privacy denylist/);
    assert.doesNotMatch(r.text, /zorblatt/i);
    const event = (await store().listHistory(t2.id, { kind: ["event"] }))![0];
    for (const [id, field] of [[p.id, "metadata"], [t2.id, "title"], [event.id, "body"], [gone.id, "body"]]) {
      assert.ok(r.issues!.some((i) => i.includes(`(${id}).${field} `)), `${id} ${field}: ${r.issues}`);
    }
    assert.equal(r.issues!.length, 4);

    // Every one of them can be fixed, the read-only event and the deleted entry included.
    await call("PATCH", "projects/[id]", { params: { id: p.id }, body: { metadata: {} } });
    await call("PATCH", "tasks/[id]", { params: { id: t2.id }, body: { title: "Call them" } });
    for (const h of [event, gone]) assert.equal((await call("DELETE", "tasks/[id]/history/[entryId]", { params: { id: t2.id, entryId: h.id } })).status, 200);
    const all = (await store().listHistory(t2.id, { includeDeleted: true }))!;
    assert.deepEqual(all.filter((h) => [event.id, gone.id].includes(h.id)).map((h) => [h.kind, h.body, !!h.deletedAt]).sort(), [["comment", "[protected name]", true], ["event", "[protected name]", false]]);

    const ok = await call("GET", "backup");
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await call("POST", "backup", { query: "?mode=replace", body: ok.json })).status, 201);
  });

  test("an event without a protected name stays read-only", async () => {
    await store().updateTask(task.id, { status: "completed" });
    deny("zorblatt");
    const event = (await store().listHistory(task.id))![0];
    assert.equal((await call("DELETE", "tasks/[id]/history/[entryId]", { params: { id: task.id, entryId: event.id } })).status, 400);
  });

  test("generated ids and checksums don't count as names; ids in any other shape do", async () => {
    const fd = new FormData();
    fd.set("file", new File(["x"], "a.txt"));
    fd.set("projectId", p.id);
    const att = (await call("POST", "attachments", { body: fd })).data;
    deny(att.sha256.slice(0, 6), p.id.slice(4), task.id.slice(4, 12));
    const r = await call("GET", "backup");
    assert.equal(r.status, 200, r.text);
    assert.equal((await call("POST", "backup", { query: "?mode=replace", body: r.json })).status, 201);
    deny("zorblatt");
    r.json.tasks = [];
    r.json.attachments = [];
    r.json.history = [];
    r.json.projects[0].id = "prj_zorblatt";
    assert.equal((await call("POST", "backup", { query: "?mode=replace", body: r.json })).message, DENYLIST_MESSAGE);
  });
});

describe("P1 · a derived codename is checked too", () => {
  test("creating: 422 and nothing stored; a neutral codename of one's own works", async () => {
    deny("acme");
    const r = await call("POST", "projects", { body: { name: "Acmé" } });
    assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE]);
    assert.equal((await call("POST", "projects", { body: { name: "A.c.m.e" } })).status, 201, "a-c-m-e isn't the name");
    assert.ok(!(await store().listProjects()).some((x) => x.codename === "acme"));
    assert.equal((await call("POST", "projects", { body: { name: "Acmé", codename: "cobalt" } })).status, 201);
  });

  test("restoring a legacy backup: 422, and the workspace is left as it was", async () => {
    const snap = JSON.parse(JSON.stringify(await store().exportWorkspace("t")));
    snap.projects[0].name = "Acmé";
    delete snap.projects[0].codename;
    deny("acme");
    const r = await call("POST", "backup", { query: "?mode=replace", body: snap });
    assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE]);
    assert.deepEqual((await store().listProjects()).map((x) => x.name), ["Atlas"]);
    assert.equal((await store().getTask(task.id))!.title, "Wire it");
  });

  test("migrating a v4 database can't refuse: it gets a neutral codename", async () => {
    const t = tempStore();
    try {
      await t.store.createProject({ name: "Acmé" });
      await t.store.createProject({ name: "Borealis" });
      t.store.close();
      const raw = new DatabaseSync(t.dbPath);
      raw.exec("DROP INDEX idx_projects_codename; ALTER TABLE projects DROP COLUMN codename; DROP TABLE task_tickets; DROP TABLE task_history; PRAGMA user_version = 4;");
      raw.close();
      deny("acme");
      assert.deepEqual((await t.reopen().listProjects()).map((x) => x.codename).sort(), ["borealis", "project"]);
    } finally {
      t.cleanup();
    }
  });
});

describe("P1 · attachments are checked as they are stored", () => {
  const upload = (name: string, type = "text/plain") => {
    const fd = new FormData();
    fd.set("file", new File(["x"], name, { type }));
    fd.set("projectId", p.id);
    return call("POST", "attachments", { body: fd });
  };
  test("a tab inside the name, or the media type", async () => {
    deny("acme");
    for (const [name, type] of [["ac\tme.txt"], ["acme.txt"], ["a.bin", "application/x-acme"]]) {
      const r = await upload(name, type);
      assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE], JSON.stringify(name));
    }
    assert.deepEqual(await store().listAttachments({}), []);
    assert.equal((await upload("plan.txt")).status, 201);
  });
  test("a ticket link is exempt, however its host is written; its title is not", async () => {
    deny("acme");
    const input = "https://jira.ac%6De.test/browse/A-1";
    const r = await call("POST", "tasks/[id]/tickets", { params: { id: task.id }, body: { input, title: "Acme login" } });
    assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE]);
    assert.equal((await call("POST", "tasks/[id]/tickets", { params: { id: task.id }, body: { input } })).status, 201);
  });
});

describe("P2 · tickets", () => {
  test("a Jira URL is measured as stored, after percent-encoding", () => {
    const input = `https://jira.example.com/${"é".repeat(400)}/browse/ABC-1`;
    assert.ok(input.length < 500);
    assert.equal(parseTicketReference(input), null);
    const fits = parseTicketReference("https://jira.example.com/équipe/browse/ABC-1")!;
    assert.equal(fits.url, "https://jira.example.com/%C3%A9quipe/browse/ABC-1");
    assert.ok(isTicketUrl(fits.url));
  });

  test("GitHub owner/repo ignore case: 409 in the API, refused in a backup, unique in SQLite", async () => {
    const at = { params: { id: task.id } };
    assert.equal((await call("POST", "tasks/[id]/tickets", { ...at, body: { input: "Org/Repo#1" } })).data.key, "Org/Repo#1");
    assert.equal((await call("POST", "tasks/[id]/tickets", { ...at, body: { input: "https://github.com/org/repo/issues/1" } })).status, 409);
    assert.equal((await call("POST", "tasks/[id]/tickets", { ...at, body: { input: "org/repo#2" } })).status, 201);
    assert.deepEqual((await events()).length, 2, "no event for the refused one");

    const snap = JSON.parse(JSON.stringify(await store().exportWorkspace("t")));
    snap.tickets[1].key = "org/repo#1";
    assert.throws(() => validateBackup(snap), (e: unknown) => e instanceof BackupValidationError && /duplicates another ticket/.test(e.issues.join()));
    const raw = new DatabaseSync(iso.t.dbPath);
    assert.throws(() => raw.exec("UPDATE task_tickets SET key = 'ORG/REPO#1' WHERE key = 'org/repo#2'"), /UNIQUE/);
    raw.close();
  });
});

describe("P2 · restore counts include tickets and history", () => {
  test("preview, wording, and what a legacy backup would lose", async () => {
    await store().addTicket(task.id, { provider: "jira", key: "ABC-1" });
    const h = (await store().addHistory(task.id, { body: "x" }))!;
    await store().deleteHistory(task.id, h.id);
    const snap = JSON.parse(JSON.stringify(await store().exportWorkspace("t")));
    const full = previewBackup(JSON.stringify(snap));
    assert.ok(full.ok);
    assert.equal(describeCounts(full.counts), "1 project, 1 task, 1 ticket, 2 history entries");
    assert.deepEqual((await call("GET", "backup/limits", { query: "?counts" })).data.counts, { tickets: 1, history: 2, sessions: 0, prs: 0, recurringItems: 0, recurringOccurrences: 0, subtasks: 0 }, "the same numbers, deleted entries included");

    delete snap.tickets;
    delete snap.history;
    const legacy = previewBackup(JSON.stringify(snap));
    assert.ok(legacy.ok);
    assert.equal(describeCounts(legacy.counts), "1 project, 1 task");
    assert.equal(lostWithoutReplacement(full.counts, legacy.counts), "1 ticket, 2 history entries");
    assert.equal(lostWithoutReplacement(full.counts, full.counts), null);
    assert.equal(isEmptyWorkspace({ ...legacy.counts, projects: 0, tasks: 0, tickets: 0, history: 0 }), true);
  });

  test("the dialog counts them and warns", () => {
    const d = fs.readFileSync(new URL("../src/components/BackupDialog.tsx", import.meta.url), "utf8");
    assert.ok(d.includes("api.backupCounts()") && d.includes("attachments }, more)"));
    assert.ok(d.includes("lostWithoutReplacement(current!, step.preview.counts)"));
  });
});
