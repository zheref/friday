// M8 review pass 2 — regressions.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";

import { MAX_HISTORY_ROWS, serializeBackup, validateBackup } from "../src/lib/backup.ts";
import { api, saveText } from "../src/lib/client.ts";
import { formerStatusNote } from "../src/lib/history.ts";
import { tempStore } from "./helpers.ts";

const read = (p: string) => fs.readFileSync(path.resolve(import.meta.dirname, "..", p), "utf8");
const TS = "2026-01-01T00:00:00.000Z";
const legacy = (statuses: string[], history: object[] = []) => ({
  format: "friday-backup", version: 1, exportedAt: TS, app: { name: "friday", version: "0.1.0", schemaVersion: 5 },
  projects: [{ id: "prj_aaaa1111", name: "Restored", description: "", status: "active", metadata: {}, createdAt: TS, updatedAt: TS }],
  tasks: statuses.map((status, i) => ({ id: `tsk_${String(i).padStart(8, "0")}`, projectId: "prj_aaaa1111", title: status, body: "", status, priority: "medium", deadline: null, assignees: [], createdAt: TS, updatedAt: TS })),
  notes: [], decisions: [], links: [], attachments: [], tickets: [], history,
});
const entry = (i: number, more: object = {}) => ({ id: `hst_${String(i).padStart(12, "0")}`, taskId: "tsk_00000000", kind: "event", body: "x", createdAt: TS, updatedAt: TS, deletedAt: null, ...more });

describe("1: a restore never leaves a workspace over the backup size limit", () => {
  const MB = 1024 * 1024;
  test("refused before anything changes; a higher limit takes it", async () => {
    const t = tempStore();
    try {
      await t.store.createProject({ name: "Kept" });
      const snap = validateBackup(legacy(Array(2500).fill("blocked")));
      assert.ok(serializeBackup(snap, MB).ok, "the backup itself fits");
      await assert.rejects(t.store.importWorkspace(snap, { replace: true, maxBytes: MB }), (e: Error & { code?: string }) => {
        assert.equal(e.code, "too_large");
        assert.match(e.message, /over this server's limit of 1\.0 MB, so nothing was restored\. Raise FRIDAY_MAX_BACKUP_MB/);
        return true;
      });
      assert.deepEqual((await t.store.listProjects()).map((p) => p.name), ["Kept"]);
      assert.equal((await t.store.listTasks()).length, 0);
      await t.store.importWorkspace(snap, { replace: true, maxBytes: 2 * MB });
      assert.ok(serializeBackup(await t.store.exportWorkspace("0.1.0"), 2 * MB).ok);
    } finally {
      t.cleanup();
    }
  });

  test("a current backup exactly at the limit still restores", async () => {
    const t = tempStore();
    try {
      await t.store.importWorkspace(validateBackup(legacy(["blocked", "cancelled"])));
      const out = JSON.parse(JSON.stringify(await t.store.exportWorkspace("0.1.0")));
      const { bytes } = serializeBackup(out, MB);
      await t.store.importWorkspace(validateBackup(out), { replace: true, maxBytes: bytes! });
      await assert.rejects(t.store.importWorkspace(validateBackup(out), { replace: true, maxBytes: bytes! - 1 }), { code: "too_large" });
    } finally {
      t.cleanup();
    }
  });

  test("the route passes its limit on", () => assert.match(read("src/app/api/v1/backup/route.ts"), /maxBytes: MAX_BACKUP_BYTES \}/));
});

describe("2: the dialog only offers Markdown", () => {
  async function skill(type: string | null) {
    const saved = globalThis.fetch;
    globalThis.fetch = async () => {
      const res = new Response("# Skill", { status: 200 });
      if (type) res.headers.set("content-type", type);
      else res.headers.delete("content-type");
      return res;
    };
    try {
      return await api.skill();
    } finally {
      globalThis.fetch = saved;
    }
  }
  test("a 200 that isn't Markdown is an error", async () => {
    for (const type of ["text/html; charset=utf-8", "text/plain", null]) await assert.rejects(skill(type), /the server sent something else/);
    for (const type of ["text/markdown; charset=utf-8", "Text/Markdown"]) assert.equal(await skill(type), "# Skill");
  });

  test("Download saves the text that was checked", async () => {
    assert.match(read("src/components/SkillDialog.tsx"), /disabled=\{text === null\} onClick=\{\(\) => text !== null && saveText\(text, "SKILL\.md"/);
    const g = globalThis as Record<string, unknown>;
    const had = g.document;
    const create = URL.createObjectURL;
    let blob: Blob | undefined;
    const a = { href: "", download: "", clicks: 0, click: () => void a.clicks++, remove: () => {} };
    g.document = { createElement: () => a, body: { appendChild: () => {} } };
    URL.createObjectURL = (b) => ((blob = b as Blob), create(b as Blob));
    try {
      saveText("# Skill ✓", "SKILL.md", "text/markdown;charset=utf-8");
    } finally {
      URL.createObjectURL = create;
      if (had === undefined) delete g.document;
      else g.document = had;
    }
    assert.deepEqual([a.download, a.clicks, a.href.startsWith("blob:")], ["SKILL.md", 1, true]);
    assert.equal(await blob!.text(), "# Skill ✓");
    assert.equal(blob!.type, "text/markdown;charset=utf-8");
  });
});

describe("3: only the notes a restore really adds count towards the history limit", () => {
  test("full history: a blocked task with a live blocker restores; one that needs a note doesn't", async () => {
    const t = tempStore();
    try {
      const rows = Array.from({ length: MAX_HISTORY_ROWS }, (_, i) => entry(i));
      rows[0] = entry(0, { kind: "blocker", body: "Waiting" });
      await t.store.importWorkspace(validateBackup(legacy(["blocked"], rows)));
      assert.equal((await t.store.countTicketsAndHistory()).history, MAX_HISTORY_ROWS);
      rows[0] = entry(0, { kind: "blocker", body: "Resolved", deletedAt: TS });
      await assert.rejects(t.store.importWorkspace(validateBackup(legacy(["blocked"], rows)), { replace: true }), /history would have 200001 rows/);
const { history } = await t.store.exportWorkspace("x");
      assert.deepEqual([history!.length, history!.find((h) => h.kind === "blocker")!.body], [MAX_HISTORY_ROWS, "Waiting"], "the workspace is as it was");
    } finally {
      t.cleanup();
    }
  });
});

describe("4: a deleted cancellation note is no record of it", () => {
  const { body } = formerStatusNote("cancelled", () => false)!;
  const LATER = "2026-01-02T00:00:00.000Z";
  for (const [name, rows, live] of [
    ["the latest event is a deleted note: add one", [entry(0, { body, deletedAt: TS })], 1],
    ["a live note under a deleted event: enough", [entry(0, { body }), entry(1, { createdAt: LATER, updatedAt: LATER, deletedAt: LATER })], 1],
    ["an older live note under a live event: add one", [entry(0, { body }), entry(1, { createdAt: LATER, updatedAt: LATER })], 2],
  ] as const) {
    test(name, async () => {
      const t = tempStore();
      try {
        await t.store.importWorkspace(validateBackup(legacy(["cancelled"], [...rows])));
        assert.equal((await t.store.listHistory("tsk_00000000"))!.filter((h) => h.body === body && !h.deletedAt).length, live);
      } finally {
        t.cleanup();
      }
    });
  }
});
