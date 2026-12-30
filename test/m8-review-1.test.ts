// M8 review pass 1 — regressions.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MAX_HISTORY_ROWS, MAX_ROWS, validateBackup } from "../src/lib/backup.ts";
import type { Task } from "../src/lib/storage/types.ts";
import { tempStore } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const TS = "2026-01-01T00:00:00.000Z";
const LAST = "9999-12-31T23:59:59.999Z";

const legacy = (statuses: string[], history: object[]) => ({
  format: "friday-backup", version: 1, exportedAt: TS, app: { name: "friday", version: "0.1.0", schemaVersion: 5 },
  projects: [{ id: "prj_aaaa1111", name: "Atlas", description: "", status: "active", metadata: {}, createdAt: TS, updatedAt: TS }],
  tasks: statuses.map((status, i) => ({ id: `tsk_aaaa000${i}`, projectId: "prj_aaaa1111", title: status, body: "", status, priority: "medium", deadline: null, assignees: [], createdAt: TS, updatedAt: TS })),
  notes: [], decisions: [], links: [], attachments: [], tickets: [], category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [], history,
});
const entry = (i: number, taskId: string, at = TS) => ({ id: `hst_${String(i).padStart(12, "0")}`, taskId, kind: "event", body: "x", createdAt: at, updatedAt: at, deletedAt: null });

describe("1: a last history entry at the very last timestamp", () => {
  test("doesn't stop a restore", async () => {
    const t = tempStore();
    try {
      await t.store.importWorkspace(validateBackup(legacy(["blocked", "cancelled"], [entry(0, "tsk_aaaa0000", LAST), entry(1, "tsk_aaaa0001", LAST)])));
      for (const [id, note] of [["tsk_aaaa0000", /blocked/i], ["tsk_aaaa0001", /cancelled/i]] as const) {
        const h = (await t.store.listHistory(id))!;
        assert.equal(h.length, 2);
        assert.ok(h.some((x) => note.test(x.body) && x.createdAt === LAST), id);
      }
      validateBackup(JSON.parse(JSON.stringify(await t.store.exportWorkspace("x"))));
    } finally {
      t.cleanup();
    }
  });

  test("doesn't stop the migration, which still adds each note only once", async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      const ids = [];
      for (const title of ["blocked", "cancelled"]) {
        const { id } = await t.store.createTask({ projectId: p.id, title });
        await t.store.addHistory(id, { body: "hello" });
        ids.push(id);
      }
      const toV5 = () => {
        t.store.close();
        const raw = new DatabaseSync(t.dbPath);
        raw.exec(`
          UPDATE task_history SET created_at = '${LAST}', updated_at = '${LAST}';
          DROP INDEX idx_tasks_project;
          ALTER TABLE tasks DROP COLUMN status;
          ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'todo';
          UPDATE tasks SET status = title;
          CREATE INDEX idx_tasks_project ON tasks(project_id, status);
          PRAGMA user_version = 5;`);
        raw.close();
      };
      for (let run = 0; run < 2; run++) {
        toV5();
        const s = t.reopen();
        assert.equal((await s.health()).schemaVersion, 9);
        assert.deepEqual(await Promise.all(ids.map(async (id) => (await s.getTask(id))!.status)), ["ongoing", "backlog"]);
        for (const id of ids) assert.equal((await s.listHistory(id))!.filter((h) => /no longer a status/.test(h.body)).length, 1, `run ${run}`);
      }
    } finally {
      t.cleanup();
    }
  });
});

describe("2: history at the backup limit", () => {
  test("a full older backup restores, and what it becomes can be backed up and restored again", async () => {
    const t = tempStore();
    try {
      const rows = Array.from({ length: MAX_ROWS }, (_, i) => entry(i, "tsk_aaaa0002"));
      await t.store.importWorkspace(validateBackup(legacy(["blocked", "cancelled", "todo"], rows)));
      const out = JSON.parse(JSON.stringify(await t.store.exportWorkspace("x")));
      assert.equal(out.history.length, MAX_ROWS + 2);
      const report = await t.store.importWorkspace(validateBackup(out), { replace: true });
      assert.equal(report.imported.history, MAX_ROWS + 2);
    } finally {
      t.cleanup();
    }
  });

  test("there is room for a note on every task", () => {
    assert.ok(MAX_HISTORY_ROWS >= MAX_ROWS * 2);
    const rows = Array.from({ length: MAX_HISTORY_ROWS }, (_, i) => entry(i, "tsk_aaaa0000"));
    assert.equal(validateBackup(legacy(["pending"], rows)).history!.length, MAX_HISTORY_ROWS);
    assert.throws(() => validateBackup(legacy(["pending"], [...rows, entry(MAX_HISTORY_ROWS, "tsk_aaaa0000")])), /history has 200001 rows \(limit 200000\)/);
  });
});

describe("3: friday skill against something that isn't Friday", () => {
  test("a 200 HTML page is an error: nothing printed, the existing file untouched", async () => {
    const t = tempStore();
    let type: string | null = "text/html; charset=utf-8";
    const srv = http.createServer((_req, res) => {
      if (type) res.setHeader("content-type", type);
      res.end("<html>sign in</html>");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const out = path.join(t.dir, "SKILL.md");
    fs.writeFileSync(out, "mine");
    const cli = (...args: string[]) =>
      new Promise<{ code: unknown; stdout: string; stderr: string }>((ok) =>
        execFile(process.execPath, [path.join(ROOT, "bin/friday.mjs"), "skill", ...args, "--url", `http://127.0.0.1:${(srv.address() as AddressInfo).port}`], (e, stdout, stderr) => ok({ code: e?.code ?? 0, stdout, stderr })),
      );
    try {
      for (type of ["text/html; charset=utf-8", null, "text/markdownish"]) {
        for (const args of [[], ["--json"], ["--out", out], ["--json", "--out", out]]) {
          const r = await cli(...args);
          assert.deepEqual([r.code, r.stdout], [1, ""], `${type} ${args.join(" ")}`);
          assert.match(r.stderr, /did not return Markdown/);
          assert.equal(fs.readFileSync(out, "utf8"), "mine");
        }
      }
      type = "Text/Markdown;charset=utf-8";
      assert.equal((await cli("--out", out)).code, 0);
      assert.equal(fs.readFileSync(out, "utf8"), "<html>sign in</html>");
    } finally {
      srv.close();
      t.cleanup();
    }
  });
});

describe("4 and 5: the UI", () => {
  test("the skill preview can shrink, so Copy and Download stay on screen", async () => {
    const { SkillDialog } = await import("../src/components/SkillDialog.tsx");
    const pre = renderToStaticMarkup(createElement(SkillDialog, { onClose: () => {} })).match(/<pre[^>]*aria-label="SKILL\.md"[^>]*class="([^"]*)"/)![1].split(" ");
    assert.ok(pre.includes("min-h-0") && pre.includes("flex-1"));
    assert.deepEqual(pre.filter((c) => c.startsWith("min-h-")), ["min-h-0"]);
  });

  test('Assignments says "show 1 completed"', async () => {
    const { AssignmentsView } = await import("../src/components/Views.tsx");
    const task = (id: string, status: string) => ({ id, projectId: "prj_aaaa1111", title: id, body: "", status, priority: "medium", assignees: [{ kind: "person", name: "Ana" }], tickets: [], category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [], deadline: null, createdAt: TS, updatedAt: TS }) as Task;
    const tasks = [task("tsk_aaaa0001", "ongoing"), task("tsk_aaaa0002", "completed")];
    const props = { tasks, allTasks: tasks, projects: [], owner: "", onPatch: () => {}, onOpen: () => {} } as unknown as Parameters<typeof AssignmentsView>[0];
    const html = renderToStaticMarkup(createElement(AssignmentsView, props));
    assert.match(html, />show 1 completed</);
    assert.doesNotMatch(html, /\$/);
  });
});
