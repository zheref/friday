import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";

import { StorageError } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

let t: TempStore;
beforeEach(() => {
  t = tempStore();
});
afterEach(() => t.cleanup());

describe("migrations & pragmas", () => {
  test("creates the current schema, enables WAL and foreign keys", async () => {
    const h = await t.store.health();
    assert.equal(h.ok, true);
    assert.equal(h.backend, "sqlite");
    assert.equal(h.schemaVersion, 8);
    assert.deepEqual(h.counts, { projects: 0, tasks: 0, notes: 0, decisions: 0, project_links: 0, attachments: 0 });

    const raw = new DatabaseSync(t.dbPath);
    try {
      assert.equal((raw.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
      const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
      for (const name of ["projects", "tasks", "task_assignees", "notes", "decisions", "project_links", "attachments"]) {
        assert.ok(tables.includes(name), `missing table ${name}`);
      }
    } finally {
      raw.close();
    }
    assert.ok(fs.existsSync(`${t.dbPath}-wal`), "WAL file should exist");
  });

  test("re-opening is idempotent and keeps data", async () => {
    const p = await t.store.createProject({ name: "Persisted" });
    const again = t.reopen();
    assert.equal((await again.health()).schemaVersion, 8);
    assert.equal((await again.getProject(p.id))?.name, "Persisted");
  });

  test("foreign keys are enforced at the SQLite level", async () => {
    // Bypass the adapter's own pre-checks: insert directly through the same PRAGMA'd connection type.
    const raw = new DatabaseSync(t.dbPath);
    try {
      raw.exec("PRAGMA foreign_keys = ON");
      assert.throws(
        () => raw.prepare("INSERT INTO notes (id, project_id, title, created_at, updated_at) VALUES ('note_x1234', 'prj_ghost', 't', 'now', 'now')").run(),
        /FOREIGN KEY/,
      );
    } finally {
      raw.close();
    }
    await assert.rejects(t.store.createTask({ projectId: "prj_missing", title: "x" }), StorageError);
  });
});

describe("projects", () => {
  test("create with defaults, update partially, list ordering, delete", async () => {
    const a = await t.store.createProject({ name: "Alpha", metadata: { repo: "~/a", n: 1 } });
    assert.match(a.id, /^prj_[A-Za-z0-9_-]{12}$/);
    assert.equal(a.status, "active");
    assert.equal(a.description, "");
    assert.deepEqual(a.metadata, { repo: "~/a", n: 1 });

    const b = await t.store.createProject({ name: "Beta", status: "archived" });
    const u = await t.store.updateProject(a.id, { status: "paused" });
    assert.equal(u?.name, "Alpha", "untouched fields survive a partial update");
    assert.equal(u?.status, "paused");
    assert.deepEqual(u?.metadata, { repo: "~/a", n: 1 });

    const list = await t.store.listProjects();
    assert.deepEqual(list.map((p) => p.id), [a.id, b.id], "paused sorts before archived");
    assert.deepEqual((await t.store.listProjects({ status: ["archived"] })).map((p) => p.id), [b.id]);

    assert.equal(await t.store.updateProject("prj_nothere", { name: "x" }), null);
    assert.equal(await t.store.deleteProject(b.id), true);
    assert.equal(await t.store.deleteProject(b.id), false);
    assert.equal(await t.store.getProject(b.id), null);
  });

  test("rejects invalid status via CHECK constraint", async () => {
    // @ts-expect-error deliberately invalid
    await assert.rejects(t.store.createProject({ name: "x", status: "bogus" }), (e: unknown) => e instanceof StorageError && e.code === "invalid");
  });
});

describe("tasks & assignees", () => {
  test("CRUD, assignee ordering/dedupe, filters", async () => {
    const p = await t.store.createProject({ name: "P" });
    const task = await t.store.createTask({
      projectId: p.id,
      title: "Do it",
      body: "# body",
      priority: "high",
      deadline: "2027-01-15",
      assignees: [
        { kind: "self", name: "me" },
        { kind: "agent", name: "claude" },
        { kind: "agent", name: "claude" },
        { kind: "person", name: "Ana" },
      ],
    });
    assert.equal(task.status, "pending");
    assert.deepEqual(task.assignees, [
      { kind: "self", name: "me" },
      { kind: "agent", name: "claude" },
      { kind: "person", name: "Ana" },
    ]);

    await t.store.createTask({ projectId: p.id, title: "Other", status: "completed", assignees: [{ kind: "agent", name: "codex" }] });

    assert.equal((await t.store.listTasks({ assignee: { kind: "agent", name: "CLAUDE" } })).length, 1, "name match is case-insensitive");
    assert.equal((await t.store.listTasks({ assignee: { kind: "agent" } })).length, 2);
    assert.equal((await t.store.listTasks({ status: ["completed"] })).length, 1);
    assert.equal((await t.store.listTasks({ q: "Do i" })).length, 1);
    assert.equal((await t.store.listTasks({ projectId: p.id })).length, 2);

    const u = await t.store.updateTask(task.id, { status: "ongoing", assignees: [{ kind: "agent", name: "codex" }], deadline: null });
    assert.equal(u?.status, "ongoing");
    assert.equal(u?.deadline, null);
    assert.deepEqual(u?.assignees, [{ kind: "agent", name: "codex" }]);
    const kept = await t.store.updateTask(task.id, { title: "Renamed" });
    assert.deepEqual(kept?.assignees, [{ kind: "agent", name: "codex" }], "assignees untouched when omitted");

    const list = await t.store.listTasks({ projectId: p.id });
    assert.equal(list[0].id, task.id, "in_progress sorts first");

    assert.equal(await t.store.deleteTask(task.id), true);
    assert.equal(await t.store.getTask(task.id), null);
  });

  test("moving a task requires the target project to exist", async () => {
    const p = await t.store.createProject({ name: "P" });
    const q = await t.store.createProject({ name: "Q" });
    const task = await t.store.createTask({ projectId: p.id, title: "x" });
    assert.equal((await t.store.updateTask(task.id, { projectId: q.id }))?.projectId, q.id);
    await assert.rejects(t.store.updateTask(task.id, { projectId: "prj_ghost123" }), StorageError);
  });

  test("touching a child bumps the project's updatedAt", async () => {
    const p = await t.store.createProject({ name: "P" });
    await new Promise((r) => setTimeout(r, 5));
    await t.store.createTask({ projectId: p.id, title: "x" });
    const after = await t.store.getProject(p.id);
    assert.ok(after!.updatedAt > p.updatedAt);
  });
});

describe("notes, decisions, links", () => {
  test("notes CRUD", async () => {
    const p = await t.store.createProject({ name: "P" });
    const n = await t.store.createNote({ projectId: p.id, title: "N", body: "b" });
    assert.equal((await t.store.updateNote(n.id, { body: "b2" }))?.body, "b2");
    assert.equal((await t.store.listNotes({ projectId: p.id })).length, 1);
    assert.equal(await t.store.deleteNote(n.id), true);
    assert.equal(await t.store.getNote(n.id), null);
  });

  test("decisions: accepted gets decidedAt, proposed does not until accepted", async () => {
    const p = await t.store.createProject({ name: "P" });
    const acc = await t.store.createDecision({ projectId: p.id, title: "A" });
    assert.equal(acc.status, "accepted");
    assert.ok(acc.decidedAt);
    const prop = await t.store.createDecision({ projectId: p.id, title: "B", status: "proposed" });
    assert.equal(prop.decidedAt, null);
    const later = await t.store.updateDecision(prop.id, { status: "accepted" });
    assert.ok(later?.decidedAt);
    assert.equal((await t.store.updateDecision(acc.id, { status: "superseded" }))?.status, "superseded");
    assert.equal(await t.store.deleteDecision(prop.id), true);
  });

  test("links: self-link, duplicates and unknown projects are refused", async () => {
    const a = await t.store.createProject({ name: "A" });
    const b = await t.store.createProject({ name: "B" });
    const l = await t.store.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "depends_on", note: "n" });
    assert.equal(l.kind, "depends_on");
    await assert.rejects(t.store.createLink({ fromProjectId: a.id, toProjectId: a.id }), StorageError);
    await assert.rejects(t.store.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "depends_on" }), (e: unknown) => e instanceof StorageError && e.code === "conflict");
    await assert.rejects(t.store.createLink({ fromProjectId: a.id, toProjectId: "prj_ghost123" }), StorageError);
    assert.equal((await t.store.listLinks({ projectId: b.id })).length, 1);

    const ctx = await t.store.getProjectContext(b.id);
    assert.equal(ctx?.links.incoming[0].project?.name, "A");
    assert.equal(await t.store.deleteLink(l.id), true);
  });
});

describe("attachments", () => {
  test("stores bytes outside the DB with checksum; delete removes the file", async () => {
    const p = await t.store.createProject({ name: "P" });
    const task = await t.store.createTask({ projectId: p.id, title: "x" });
    const a = await t.store.createAttachment({
      projectId: p.id,
      taskId: task.id,
      filename: "../../etc/passwd\u0000.txt",
      mimeType: "text/plain",
      data: new TextEncoder().encode("hello"),
    });
    assert.equal(a.filename, "passwd.txt", "filename is reduced to a safe basename");
    assert.equal(a.size, 5);
    assert.equal(a.sha256, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    const file = path.join(t.attachmentsDir, a.id);
    assert.equal(fs.readFileSync(file, "utf8"), "hello");
    assert.equal(new TextDecoder().decode((await t.store.readAttachment(a.id))!.data), "hello");
    assert.equal((await t.store.listAttachments({ taskId: task.id })).length, 1);

    assert.equal(await t.store.deleteAttachment(a.id), true);
    assert.equal(fs.existsSync(file), false);
  });

  test("task must belong to the same project", async () => {
    const p = await t.store.createProject({ name: "P" });
    const q = await t.store.createProject({ name: "Q" });
    const task = await t.store.createTask({ projectId: q.id, title: "x" });
    await assert.rejects(
      t.store.createAttachment({ projectId: p.id, taskId: task.id, filename: "a", data: new Uint8Array([1]) }),
      /different project/,
    );
    assert.equal(fs.readdirSync(t.attachmentsDir).length, 0, "no orphan file is left behind");
  });

  test("unknown or path-like attachment ids never touch the filesystem", async () => {
    assert.equal(await t.store.readAttachment("att_../../etc/passwd"), null);
    assert.equal(await t.store.readAttachment("att_nonexistent1"), null);
    assert.equal(await t.store.deleteAttachment("att_../../x"), false);
  });
});

describe("cascades", () => {
  test("deleting a project removes tasks, assignees, notes, decisions, links and files; task delete nulls attachment.taskId", async () => {
    const p = await t.store.createProject({ name: "P" });
    const other = await t.store.createProject({ name: "O" });
    const task = await t.store.createTask({ projectId: p.id, title: "x", assignees: [{ kind: "agent", name: "claude" }] });
    const task2 = await t.store.createTask({ projectId: p.id, title: "y" });
    await t.store.createNote({ projectId: p.id, title: "n" });
    await t.store.createDecision({ projectId: p.id, title: "d" });
    await t.store.createLink({ fromProjectId: other.id, toProjectId: p.id });
    const att = await t.store.createAttachment({ projectId: p.id, taskId: task2.id, filename: "f.txt", data: new Uint8Array([1, 2]) });

    await t.store.deleteTask(task2.id);
    assert.equal((await t.store.getAttachment(att.id))?.taskId, null, "ON DELETE SET NULL");

    assert.equal(await t.store.deleteProject(p.id), true);
    const h = await t.store.health();
    assert.deepEqual(h.counts, { projects: 1, tasks: 0, notes: 0, decisions: 0, project_links: 0, attachments: 0 });
    assert.equal(fs.existsSync(path.join(t.attachmentsDir, att.id)), false);
    assert.equal(await t.store.getTask(task.id), null);

    const raw = new DatabaseSync(t.dbPath);
    try {
      assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM task_assignees").get() as { n: number }).n, 0);
    } finally {
      raw.close();
    }
  });
});
