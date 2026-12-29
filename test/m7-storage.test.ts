// M7 — codenames, tickets and history in storage: migration, rules, events, backup round trip.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";

import { BackupValidationError, validateBackup } from "../src/lib/backup.ts";
import { deriveCodename, isCodename, slugifyCodename } from "../src/lib/codename.ts";
import { StorageError } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

let t: TempStore;
beforeEach(() => void (t = tempStore()));
afterEach(() => t.cleanup());

const code = (c: StorageError["code"]) => (e: unknown) => e instanceof StorageError && e.code === c;

describe("codename rules", () => {
  test("format", () => {
    for (const ok of ["a", "atlas", "atlas-2", "0x", "a".repeat(63)]) assert.ok(isCodename(ok), ok);
    for (const bad of ["", "-a", "Atlas", "a_b", "a b", "é", "a".repeat(64), "prj_abcd1234", null, 3]) assert.ok(!isCodename(bad), String(bad));
  });
  test("derivation: collapsed, trimmed, fallback, suffixes that still fit", () => {
    assert.equal(slugifyCodename("Atlas — sync API"), "atlas-sync-api");
    assert.equal(slugifyCodename("  __Café!! "), "cafe");
    assert.equal(slugifyCodename("日本"), "project");
    const taken = new Set(["atlas", "atlas-2"]);
    assert.equal(deriveCodename("Atlas", (c) => taken.has(c)), "atlas-3");
    const long = "x".repeat(80);
    const second = deriveCodename(long, (c) => c === "x".repeat(63));
    assert.ok(isCodename(second) && second.endsWith("-2"));
  });
});

describe("migration v5", () => {
  test("a v4 database gets deterministic, unique codenames and keeps its data", async () => {
    // Rebuild the v4 shape, then insert colliding names out of creation order.
    t.store.close();
    const raw = new DatabaseSync(t.dbPath);
    raw.exec("DROP INDEX idx_projects_codename; ALTER TABLE projects DROP COLUMN codename; DROP TABLE task_tickets; DROP TABLE task_history; PRAGMA user_version = 4;");
    const ins = raw.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)");
    const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
    ins.run("prj_third", "atlas!", at(3), at(3));
    ins.run("prj_first", "Atlas", at(1), at(1));
    ins.run("prj_second", "ATLAS", at(2), at(2));
    ins.run("prj_blank", "———", at(4), at(4));
    raw.exec(`INSERT INTO tasks (id, project_id, title, created_at, updated_at) VALUES ('tsk_old1', 'prj_first', 'Old', '${at(1)}', '${at(1)}')`);
    raw.close();

    const s = t.reopen();
    assert.equal((await s.health()).schemaVersion, 7);
    const byId = Object.fromEntries((await s.listProjects()).map((p) => [p.id, p.codename]));
    assert.deepEqual(byId, { prj_first: "atlas", prj_second: "atlas-2", prj_third: "atlas-3", prj_blank: "project" });
    assert.deepEqual((await s.getTask("tsk_old1"))!.tickets, []);
    assert.deepEqual(await s.listHistory("tsk_old1"), []);
    assert.equal((await t.reopen().listProjects()).length, 4, "reopening changes nothing");
  });
});

describe("projects", () => {
  test("derived, explicit, duplicate, invalid; update; lookup by either", async () => {
    const a = await t.store.createProject({ name: "Atlas" });
    const b = await t.store.createProject({ name: "Atlas" });
    assert.deepEqual([a.codename, b.codename], ["atlas", "atlas-2"]);
    await assert.rejects(t.store.createProject({ name: "x", codename: "atlas" }), code("conflict"));
    await assert.rejects(t.store.createProject({ name: "x", codename: "At las" }), code("invalid"));
    await assert.rejects(t.store.updateProject(b.id, { codename: "atlas" }), code("conflict"));
    assert.equal((await t.store.updateProject(b.id, { codename: "borealis" }))!.codename, "borealis");
    assert.equal((await t.store.updateProject(b.id, { name: "Renamed", codename: "borealis" }))!.codename, "borealis", "its own codename isn't taken");
    assert.equal(await t.store.resolveProjectId("borealis"), b.id);
    assert.equal(await t.store.resolveProjectId(b.id), b.id);
    assert.equal(await t.store.resolveProjectId("atlas-2"), null);
  });
});

describe("tickets and history", () => {
  async function setup() {
    const p = await t.store.createProject({ name: "Atlas" });
    const task = await t.store.createTask({ projectId: p.id, title: "T" });
    return { p, task };
  }
  const bodies = async (id: string) => (await t.store.listHistory(id))!.map((h) => h.body);

  test("tickets are on the task everywhere, bump its version, and record events", async () => {
    const { p, task } = await setup();
    const k = (await t.store.addTicket(task.id, { provider: "jira", key: "ABC-1", title: "First" }))!;
    await t.store.addTicket(task.id, { provider: "github", key: "o/r#2", url: "https://github.com/o/r/issues/2" });
    await assert.rejects(t.store.addTicket(task.id, { provider: "jira", key: "ABC-1" }), code("conflict"));
    const got = (await t.store.getTask(task.id))!;
    assert.deepEqual(got.tickets.map((x) => x.key), ["ABC-1", "o/r#2"]);
    assert.ok(got.updatedAt > task.updatedAt, "clients keep the newest copy by updatedAt");
    assert.equal((await t.store.listTasks())[0].tickets.length, 2);
    assert.equal((await t.store.getProjectContext(p.id))!.tasks[0].tickets.length, 2);
    assert.equal(await t.store.removeTicket(task.id, k.id), true);
    assert.equal(await t.store.removeTicket(task.id, k.id), false);
    assert.deepEqual(await bodies(task.id), ["Ticket unlinked: ABC-1 (jira)", "Ticket linked: o/r#2 (github)", "Ticket linked: ABC-1 (jira)"]);
    assert.equal(await t.store.addTicket("tsk_missing1", { provider: "jira", key: "A-1" }), null);
    assert.equal(await t.store.listTickets("tsk_missing1"), null);
  });

  test("a ticket of another task can't be removed through this one", async () => {
    const { p, task } = await setup();
    const other = await t.store.createTask({ projectId: p.id, title: "Other" });
    const k = (await t.store.addTicket(other.id, { provider: "jira", key: "ABC-1" }))!;
    assert.equal(await t.store.removeTicket(task.id, k.id), false);
    assert.equal((await t.store.listTickets(other.id))!.length, 1);
  });

  test("updateTask records one event per tracked change, none for the rest", async () => {
    const { task } = await setup();
    const q = await t.store.createProject({ name: "Borealis" });
    await t.store.updateTask(task.id, { title: "New", body: "x", status: "pending" });
    assert.deepEqual(await bodies(task.id), [], "title/body, or the same status, are not events");
    await t.store.updateTask(task.id, {
      status: "ongoing", priority: "high", deadline: "2027-01-15", assignees: [{ kind: "agent", name: "claude" }], projectId: q.id,
    });
    assert.deepEqual((await bodies(task.id)).reverse(), [
      "Status changed from Pending to Ongoing",
      "Priority changed from medium to high",
      "Deadline changed from none to 2027-01-15",
      "Assignees changed from unassigned to claude (agent)",
      "Project changed from atlas to borealis",
    ]);
    assert.ok((await t.store.listHistory(task.id))!.every((h) => h.kind === "event"));
  });

  test("a failed update leaves no event behind", async () => {
    const { task } = await setup();
    await assert.rejects(t.store.updateTask(task.id, { status: "completed", projectId: "prj_missing1" }));
    assert.deepEqual(await bodies(task.id), []);
  });

  test("history: default kind, newest first, filters, edit, soft delete, events read-only", async () => {
    const { p, task } = await setup();
    const a = (await t.store.addHistory(task.id, { body: "one" }))!;
    const b = (await t.store.addHistory(task.id, { kind: "blocker", body: "two" }))!;
    await t.store.updateTask(task.id, { status: "reviewing" });
    assert.equal(a.kind, "comment");
    assert.deepEqual(await bodies(task.id), ["Status changed from Pending to Reviewing", "two", "one"]);
    assert.deepEqual((await t.store.listHistory(task.id, { kind: ["blocker", "comment"], limit: 1 }))!.map((h) => h.id), [b.id]);

    const edited = (await t.store.updateHistory(task.id, a.id, { kind: "note" }))!;
    assert.deepEqual([edited.kind, edited.body, edited.createdAt], ["note", "one", a.createdAt]);
    assert.ok(edited.updatedAt > a.updatedAt);

    assert.equal(await t.store.deleteHistory(task.id, a.id), true);
    assert.equal(await t.store.deleteHistory(task.id, a.id), false, "already deleted");
    assert.equal(await t.store.updateHistory(task.id, a.id, { body: "back" }), null);
    assert.equal((await t.store.listHistory(task.id))!.length, 2);
    const all = (await t.store.listHistory(task.id, { includeDeleted: true }))!;
    assert.ok(all.find((h) => h.id === a.id)!.deletedAt);

    const event = all.find((h) => h.kind === "event")!;
    await assert.rejects(t.store.updateHistory(task.id, event.id, { body: "x" }), code("invalid"));
    await assert.rejects(t.store.deleteHistory(task.id, event.id), code("invalid"));

    const other = await t.store.createTask({ projectId: p.id, title: "Other" });
    assert.equal(await t.store.updateHistory(other.id, b.id, { body: "x" }), null, "an entry belongs to its task");
    assert.equal(await t.store.listHistory("tsk_missing1"), null);

    await t.store.deleteTask(task.id);
    const raw = new DatabaseSync(t.dbPath);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM task_history").get() as { n: number }).n, 0, "cascades");
    raw.close();
  });
});

describe("backup", () => {
  test("codenames, tickets and history (deleted entries too) survive a round trip", async () => {
    const p = await t.store.createProject({ name: "Atlas", codename: "northstar" });
    const task = await t.store.createTask({ projectId: p.id, title: "T" });
    await t.store.addTicket(task.id, { provider: "jira", key: "ABC-1", title: "One" });
    const h = (await t.store.addHistory(task.id, { kind: "blocker", body: "stuck" }))!;
    await t.store.deleteHistory(task.id, h.id);
    const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("test")));
    assert.ok(!("tickets" in snap.tasks[0]), "tickets are stored once, in their own collection");

    const b = tempStore();
    try {
      const report = await b.store.importWorkspace(validateBackup(snap));
      assert.deepEqual([report.imported.tickets, report.imported.history], [1, 2]);
      assert.deepEqual(await b.store.listProjects(), await t.store.listProjects());
      assert.deepEqual(await b.store.listTasks(), await t.store.listTasks());
      const all = { includeDeleted: true };
      assert.deepEqual(await b.store.listHistory(task.id, all), await t.store.listHistory(task.id, all));
      await b.store.importWorkspace(validateBackup(snap), { replace: true });
      assert.equal((await b.store.listHistory(task.id, all))!.length, 2, "replace doesn't duplicate");
    } finally {
      b.cleanup();
    }
  });

  test("a legacy backup (no codename, tickets or history) restores with derived codenames", async () => {
    const a = await t.store.createProject({ name: "Atlas" });
    await t.store.createProject({ name: "Atlas" });
    await t.store.createTask({ projectId: a.id, title: "T" });
    const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("test")));
    delete snap.tickets;
    delete snap.history;
    delete snap.projects[0].codename;
    snap.projects[1].codename = "atlas"; // assigned: the derived one must step aside
    const b = tempStore();
    try {
      await b.store.importWorkspace(validateBackup(snap));
      assert.equal(await b.store.resolveProjectId("atlas"), snap.projects[1].id);
      assert.equal(await b.store.resolveProjectId("atlas-2"), snap.projects[0].id);
      assert.deepEqual((await b.store.listTasks())[0].tickets, []);
    } finally {
      b.cleanup();
    }
  });

  test("bad codenames, tickets and history are refused, naming each", async () => {
    const p = await t.store.createProject({ name: "Atlas" });
    await t.store.createProject({ name: "Borealis" });
    const task = await t.store.createTask({ projectId: p.id, title: "T" });
    await t.store.addTicket(task.id, { provider: "jira", key: "ABC-1" });
    await t.store.addHistory(task.id, { body: "x" });
    const good = JSON.stringify(await t.store.exportWorkspace("test"));
    const refused = (mutate: (s: any) => void, re: RegExp) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const s = JSON.parse(good);
      mutate(s);
      assert.throws(() => validateBackup(s), (e: unknown) => e instanceof BackupValidationError && re.test(e.issues.join("\n")), String(re));
    };
    refused((s) => (s.projects[0].codename = "Bad Name"), /projects\[0\]\.codename must be/);
    refused((s) => (s.projects[1].codename = s.projects[0].codename), /codename "(atlas|borealis)" is duplicated/);
    refused((s) => (s.tickets[0].url = "javascript:alert(1)"), /tickets\[0\]\.url must be an http/);
    refused((s) => (s.tickets[0].key = "nope"), /not a jira ticket key/);
    refused((s) => s.tickets.push({ ...s.tickets[0], id: "tkt_other1" }), /duplicates another ticket/);
    refused((s) => (s.history[0].taskId = "tsk_missing1"), /references unknown task/);
    refused((s) => (s.history[0].kind = "rant"), /history\[0\]\.kind must be one of/);
    refused((s) => (s.history = {}), /history must be an array/);
  });
});
