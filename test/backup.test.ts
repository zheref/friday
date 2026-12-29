import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { BackupValidationError, validateBackup, type WorkspaceSnapshot } from "../src/lib/backup.ts";
import { seedSampleWorkspace } from "../src/lib/seed.ts";
import { StorageError } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

let a: TempStore;
let b: TempStore;
beforeEach(() => {
  a = tempStore();
  b = tempStore();
});
afterEach(() => {
  a.cleanup();
  b.cleanup();
});

/** Strip the volatile export timestamp so two snapshots can be compared. */
const stable = (s: WorkspaceSnapshot) => ({ ...s, exportedAt: "-" });

async function populated(t: TempStore) {
  const { projects } = await seedSampleWorkspace(t.store);
  const task = (await t.store.listTasks({ projectId: projects[0].id }))[0];
  const att = await t.store.createAttachment({
    projectId: projects[0].id,
    taskId: task.id,
    filename: "notes.txt",
    mimeType: "text/plain",
    data: new TextEncoder().encode("attachment body"),
  });
  return { projects, task, att };
}

describe("export → validate → import round-trip", () => {
  test("restores every record with ids, timestamps and assignees intact", async () => {
    const { att } = await populated(a);
    const snap = await a.store.exportWorkspace("0.2.0");
    assert.equal(snap.format, "friday-backup");
    assert.equal(snap.version, 1);
    assert.equal(snap.app.schemaVersion, 3);
    assert.equal(snap.projects.length, 2);
    assert.ok(snap.tasks.some((t) => t.assignees.length === 2));

    // Same machine: copy the blob so the attachment row can be restored.
    fs.copyFileSync(path.join(a.attachmentsDir, att.id), path.join(b.attachmentsDir, att.id));

    const json = JSON.parse(JSON.stringify(snap)); // as if it went over the wire
    const report = await b.store.importWorkspace(validateBackup(json));
    assert.equal(report.mode, "empty");
    assert.deepEqual(report.imported, { projects: 2, tasks: 6, notes: 2, decisions: 2, links: 1, attachments: 1 });
    assert.deepEqual(report.skippedAttachments, []);

    const again = await b.store.exportWorkspace("0.2.0");
    assert.deepEqual(stable(again), stable(snap));
    // Use the link's own source project: export order of same-millisecond rows depends on random ids.
    const ctx = await b.store.getProjectContext(snap.links[0].fromProjectId);
    assert.equal(ctx?.links.outgoing.length, 1);
  });

  test("attachments whose file is missing or altered are skipped and reported", async () => {
    const { att } = await populated(a);
    const snap = await a.store.exportWorkspace("0.2.0");
    let report = await b.store.importWorkspace(validateBackup(structuredClone(snap)));
    assert.equal(report.imported.attachments, 0);
    assert.deepEqual(report.skippedAttachments, [{ id: att.id, filename: "notes.txt", reason: "file not found in attachments directory" }]);

    fs.writeFileSync(path.join(b.attachmentsDir, att.id), "attachment bodX");
    report = await b.store.importWorkspace(validateBackup(structuredClone(snap)), { replace: true });
    assert.equal(report.skippedAttachments[0].reason, "file checksum differs");
  });

  test("non-empty workspace: refuses without replace; replace swaps atomically and prunes orphan blobs", async () => {
    await populated(a);
    const snap = await a.store.exportWorkspace("0.2.0");

    const existing = await b.store.createProject({ name: "Keep me?" });
    const orphan = await b.store.createAttachment({ projectId: existing.id, filename: "old.bin", data: new Uint8Array([9]) });
    await assert.rejects(b.store.importWorkspace(validateBackup(structuredClone(snap))), (e: unknown) => e instanceof StorageError && e.code === "conflict");
    assert.ok(await b.store.getProject(existing.id), "refusal changes nothing");

    const report = await b.store.importWorkspace(validateBackup(structuredClone(snap)), { replace: true });
    assert.equal(report.mode, "replace");
    assert.equal(await b.store.getProject(existing.id), null);
    assert.equal((await b.store.listProjects()).length, 2);
    assert.equal(fs.existsSync(path.join(b.attachmentsDir, orphan.id)), false, "replaced workspace's files are pruned");
  });

  test("a failing insert rolls the whole import back", async () => {
    await populated(a);
    const snap = structuredClone(await a.store.exportWorkspace("0.2.0"));
    const existing = await b.store.createProject({ name: "Survivor" });
    // Bypass validation to simulate a constraint failure mid-import (bad status).
    (snap.tasks[3] as { status: string }).status = "exploded";
    await assert.rejects(b.store.importWorkspace(snap, { replace: true }));
    assert.deepEqual((await b.store.listProjects()).map((p) => p.id), [existing.id], "nothing half-imported, nothing deleted");
  });
});

describe("validateBackup", () => {
  async function snapshot() {
    await populated(a);
    return structuredClone(await a.store.exportWorkspace("0.2.0")) as unknown as Record<string, unknown> & WorkspaceSnapshot;
  }

  const issuesOf = (v: unknown) => {
    try {
      validateBackup(v);
    } catch (e) {
      assert.ok(e instanceof BackupValidationError);
      return e.issues;
    }
    assert.fail("expected validation to fail");
  };

  test("accepts a fresh export", async () => {
    const s = await snapshot();
    assert.equal(validateBackup(s), s);
  });

  test("rejects wrong format/version and non-objects", () => {
    assert.deepEqual(issuesOf(null), ["backup must be a JSON object"]);
    assert.deepEqual(issuesOf([]), ["backup must be a JSON object"]);
    const issues = issuesOf({ format: "nope", version: 9 });
    assert.ok(issues.some((i) => i.includes('format must be "friday-backup"')));
    assert.ok(issues.some((i) => i.includes("version 9 is not supported")));
    assert.ok(issues.some((i) => i.includes("projects must be an array")));
  });

  test("field-level problems are reported with their path", async () => {
    const s = await snapshot();
    (s.tasks[0] as unknown as Record<string, unknown>).status = "exploded";
    (s.tasks[1] as unknown as Record<string, unknown>).assignees = [{ kind: "robot", name: "x" }];
    (s.projects[0] as unknown as Record<string, unknown>).id = "../../etc";
    (s.notes[0] as unknown as Record<string, unknown>).sneaky = true;
    const issues = issuesOf(s);
    assert.ok(issues.some((i) => i.startsWith("tasks[0].status must be one of")));
    assert.ok(issues.some((i) => i.startsWith("tasks[1].assignees has an entry with an invalid kind")));
    assert.ok(issues.some((i) => i.startsWith("projects[0].id must be an id")));
    assert.ok(issues.some((i) => /^notes\[0\] \(note_[\w-]+\) has unknown field\(s\): sneaky$/.test(i)), "names the record");
  });

  test("referential integrity: unknown projects/tasks, duplicates, self links", async () => {
    const s = await snapshot();
    s.notes[0].projectId = "prj_ghost1234";
    s.links.push({ ...s.links[0], id: "lnk_dupe1234" });
    s.links.push({ ...s.links[0], id: "lnk_self1234", toProjectId: s.links[0].fromProjectId, kind: "blocks" });
    s.attachments[0].taskId = "tsk_ghost1234";
    s.tasks.push({ ...s.tasks[0] });
    let issues = issuesOf(s);
    assert.ok(issues.some((i) => /tasks\[\d+\]\.id ".+" is duplicated/.test(i)));
    s.tasks.pop();
    issues = issuesOf(s);
    assert.ok(issues.includes("notes[0] references unknown project prj_ghost1234"));
    assert.ok(issues.some((i) => i.includes("duplicates another link")));
    assert.ok(issues.some((i) => i.includes("links a project to itself")));
    assert.ok(issues.some((i) => i.includes("references unknown task tsk_ghost1234")));
  });
});
