// Regression tests for the Codex review of M2 (P1 and P2 findings).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { BackupValidationError, validateBackup } from "../src/lib/backup.ts";
import { isSafeFilename, MAX_METADATA_BYTES, metadataBytes, toSafeFilename } from "../src/lib/limits.ts";
import { safeNext } from "../src/lib/safe-next.ts";
import { SqliteStorageAdapter } from "../src/lib/storage/sqlite.ts";
import { StorageError } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let t: TempStore;
beforeEach(() => {
  t = tempStore();
});
afterEach(() => t.cleanup());

// ---- P1 ------------------------------------------------------------------------

describe("P1: CI installs dependencies before the declared build", () => {
  test("nen-shu workflow sets up Node 24 and runs npm ci before any nen shu verb", () => {
    const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/nen-shu.yml"), "utf8");
    const setupNode = wf.indexOf("actions/setup-node");
    const install = wf.indexOf("run: npm ci");
    const firstVerb = wf.indexOf('"${NEN}" shu "${verb}"');
    assert.ok(setupNode > 0, "setup-node step present");
    assert.match(wf, /node-version:\s*24\b/);
    assert.ok(install > setupNode, "npm ci after setup-node");
    assert.ok(firstVerb > install, "npm ci before the build/test verbs");
    assert.match(wf, /permissions:\s*\n\s*contents: read/, "still read-only");
  });

  test("contract declares build and test, which need node_modules", () => {
    const contract = JSON.parse(fs.readFileSync(path.join(ROOT, "nen/contract.json"), "utf8"));
    const verbs = contract.project.verbs.nextjs;
    assert.deepEqual(verbs.build.argv, ["run", "build"]);
    assert.deepEqual(verbs.test.argv, ["test"]);
  });
});

describe("P1: CLI boolean flags only turn on for an affirmative value", () => {
  test("--replace / --force parsing", async () => {
    const { parse, UsageError } = await import("../bin/friday.mjs");
    assert.equal(parse(["backup", "import", "f.json", "--replace"]).flags.replace, true);
    for (const v of ["true", "1", "yes", "on", "TRUE"]) assert.equal(parse([`--replace=${v}`]).flags.replace, true, v);
    for (const v of ["false", "0", "no", "off", "FALSE"]) assert.equal(parse([`--replace=${v}`]).flags.replace, false, v);
    for (const v of ["", "maybe", "replace", "2"]) assert.throws(() => parse([`--replace=${v}`]), UsageError, `--replace=${v}`);
    assert.equal(parse(["--force=false"]).flags.force, false);
    assert.equal(parse(["seed"]).flags.force, undefined);
    assert.deepEqual(parse(["--title=a=b"]).flags.title, "a=b", "non-boolean values keep '='");
  });

  test("the CLI never sends mode=replace unless replace === true", () => {
    const src = fs.readFileSync(path.join(ROOT, "bin/friday.mjs"), "utf8");
    assert.match(src, /flags\.replace === true \? "\?mode=replace"/);
    assert.match(src, /flags\.force === true \? "\?force=1"/);
  });
});

describe("P1: attachment filenames stay plain basenames through backup/restore and download", () => {
  test("validateBackup rejects path-like or control-character filenames", async () => {
    const p = await t.store.createProject({ name: "P" });
    await t.store.createAttachment({ projectId: p.id, filename: "ok.txt", data: new Uint8Array([1]) });
    const snap = await t.store.exportWorkspace("x");
    for (const bad of ["../../.ssh/authorized_keys", "/etc/passwd", "dir/file.txt", "dir\\file.txt", "..", ".", "a\nb", " lead", "x".repeat(256)]) {
      const s = structuredClone(snap);
      s.attachments[0].filename = bad;
      assert.throws(() => validateBackup(s), (e: unknown) => {
        assert.ok(e instanceof BackupValidationError);
        assert.ok(e.issues.some((i) => i.startsWith("attachments[0].filename must be a plain file name")), JSON.stringify(bad));
        return true;
      });
    }
    assert.doesNotThrow(() => validateBackup(structuredClone(snap)));
  });

  test("filename helpers", () => {
    for (const ok of ["report.pdf", "Ünïcødé ✓.md", "a b.txt", ".env.example"]) assert.equal(isSafeFilename(ok), true, ok);
    for (const bad of ["", "..", ".", "a/b", "a\\b", "a\u0000b", " x", "x "]) assert.equal(isSafeFilename(bad), false, JSON.stringify(bad));
    assert.equal(toSafeFilename("../../etc/passwd\u0000.txt"), "passwd.txt");
    assert.equal(toSafeFilename("C:\\Users\\x\\evil.bat"), "evil.bat");
    assert.equal(toSafeFilename(".."), "file");
    assert.equal(isSafeFilename(toSafeFilename("  /a/b/  ")), true);
  });

  test("CLI default download destination is a basename in the current directory", async () => {
    const { safeDownloadName } = await import("../bin/friday.mjs");
    assert.equal(safeDownloadName("../../.ssh/authorized_keys"), "authorized_keys");
    assert.equal(safeDownloadName("/etc/cron.d/x"), "x");
    assert.equal(safeDownloadName("..\\..\\win.ini"), "win.ini");
    assert.equal(safeDownloadName(".."), "attachment.bin");
    assert.equal(safeDownloadName(""), "attachment.bin");
    assert.equal(safeDownloadName("ok.txt"), "ok.txt");
  });
});

// ---- P2 ------------------------------------------------------------------------

describe("P2: attachments follow a task moved between projects", () => {
  test("moving a task moves its attachments; the export stays restorable", async () => {
    const a = await t.store.createProject({ name: "A" });
    const b = await t.store.createProject({ name: "B" });
    const task = await t.store.createTask({ projectId: a.id, title: "x" });
    const att = await t.store.createAttachment({ projectId: a.id, taskId: task.id, filename: "f.txt", data: new Uint8Array([1]) });
    await t.store.updateTask(task.id, { projectId: b.id });
    assert.equal((await t.store.getAttachment(att.id))?.projectId, b.id);
    validateBackup(await t.store.exportWorkspace("x")); // throws on "task belongs to a different project"
  });

  test("migration v2 repairs attachments left inconsistent by v1", async () => {
    const a = await t.store.createProject({ name: "A" });
    const b = await t.store.createProject({ name: "B" });
    const task = await t.store.createTask({ projectId: b.id, title: "x" });
    const att = await t.store.createAttachment({ projectId: b.id, taskId: task.id, filename: "f.txt", data: new Uint8Array([1]) });
    t.store.close();
    // Simulate a v1 database with the inconsistency.
    const raw = new DatabaseSync(t.dbPath);
    raw.exec(`UPDATE attachments SET project_id = '${a.id}' WHERE id = '${att.id}'; PRAGMA user_version = 1;`);
    raw.close();
    const reopened = new SqliteStorageAdapter(t.dbPath, t.attachmentsDir);
    t.store = reopened;
    assert.equal((await reopened.health()).schemaVersion, 2);
    assert.equal((await reopened.getAttachment(att.id))?.projectId, b.id);
    validateBackup(await reopened.exportWorkspace("x"));
  });
});

describe("P2: metadata limit is shared and byte-based", () => {
  test("65,000 chars (< 64 KiB) of metadata round-trips; > 64 KiB is rejected by backup validation", async () => {
    const meta = { blob: "x".repeat(65_000) };
    assert.ok(metadataBytes(meta) <= MAX_METADATA_BYTES);
    await t.store.createProject({ name: "Big", metadata: meta });
    const snap = await t.store.exportWorkspace("x");
    validateBackup(structuredClone(snap));
    const tooBig = structuredClone(snap);
    tooBig.projects[0].metadata = { blob: "é".repeat(40_000) }; // 80 KB in UTF-8
    assert.throws(() => validateBackup(tooBig), /exceeds 65536 bytes/);
  });
});

describe("P2: restore decides emptiness inside its write transaction", () => {
  test("concurrent createProject + non-replacing import cannot merge", async () => {
    const src = tempStore();
    try {
      await src.store.createProject({ name: "From backup" });
      const snap = await src.store.exportWorkspace("x");
      const [imp, created] = await Promise.allSettled([
        t.store.importWorkspace(structuredClone(snap)),
        t.store.createProject({ name: "Concurrent" }),
      ]);
      const names = (await t.store.listProjects()).map((p) => p.name).sort();
      if (imp.status === "fulfilled") {
        // Import won the race: the concurrent create landed afterwards — never a silent merge
        // where the import saw an empty DB but wrote into a non-empty one.
        assert.equal(created.status, "fulfilled");
        assert.deepEqual(names, ["Concurrent", "From backup"]);
        // A second non-replacing import must now refuse.
        await assert.rejects(t.store.importWorkspace(structuredClone(snap)), (e: unknown) => e instanceof StorageError && e.code === "conflict");
      } else {
        assert.ok(imp.reason instanceof StorageError && imp.reason.code === "conflict");
        assert.deepEqual(names, ["Concurrent"]);
      }
    } finally {
      src.cleanup();
    }
  });

  test("the refusal is decided under the transaction (no await between check and write)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/lib/storage/sqlite.ts"), "utf8");
    const body = src.slice(src.indexOf("async importWorkspace("), src.indexOf("close() {"));
    assert.doesNotMatch(body, /await this\.isEmpty\(\)/);
    assert.ok(body.indexOf("this.tx(") < body.indexOf("Workspace is not empty"));
  });
});

describe("P2: export batches assignee lookups", () => {
  test("more tasks than one IN() batch export with every assignee intact", async () => {
    const p = await t.store.createProject({ name: "Many" });
    const N = 1_234; // > 2 batches of 500
    for (let i = 0; i < N; i++) {
      await t.store.createTask({ projectId: p.id, title: `t${i}`, assignees: [{ kind: "agent", name: `a${i % 7}` }, { kind: "self", name: "me" }] });
    }
    const snap = await t.store.exportWorkspace("x");
    assert.equal(snap.tasks.length, N);
    assert.ok(snap.tasks.every((x) => x.assignees.length === 2 && x.assignees[0].kind === "agent" && x.assignees[1].kind === "self"));
  });
});

describe("P2: unlock return target is validated after browser normalisation", () => {
  const O = "http://192.168.1.81:3130";
  test("same-origin paths survive with query and hash", () => {
    assert.equal(safeNext("/?p=prj_abc#x", O), "/?p=prj_abc#x");
    assert.equal(safeNext("/projects", O), "/projects");
  });
  test("external, protocol-relative and normalisation tricks fall back to /", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "http://192.168.1.81:3131/",
      "/unlock?next=/x",
      "/unlock",
    ]) {
      assert.equal(safeNext(bad, O), "/", JSON.stringify(bad));
    }
    assert.equal(safeNext(null, O), "/");
    assert.equal(safeNext("", O), "/");
  });
});
