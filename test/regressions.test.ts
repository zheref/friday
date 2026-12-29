// Regression tests for the Codex review of M2 (P1 and P2 findings).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
    const imp = (flag: string) => parse(["backup", "import", "f.json", flag]);
    for (const v of ["true", "1", "yes", "on", "TRUE"]) assert.equal(imp(`--replace=${v}`).flags.replace, true, v);
    for (const v of ["false", "0", "no", "off", "FALSE"]) assert.equal(imp(`--replace=${v}`).flags.replace, false, v);
    for (const v of ["", "maybe", "replace", "2"]) assert.throws(() => imp(`--replace=${v}`), UsageError, `--replace=${v}`);
    assert.equal(parse(["seed", "--force=false"]).flags.force, false);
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
    assert.equal((await reopened.health()).schemaVersion, 7);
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

// ---- Codex pass 2 ----------------------------------------------------------------

describe("pass 2 P1: extra positionals never become a destructive switch", () => {
  test("`backup import f.json --replace false` is a usage error, not a replace", async () => {
    const { resolve, UsageError } = await import("../bin/friday.mjs");
    for (const argv of [
      ["backup", "import", "f.json", "--replace", "false"],
      ["backup", "import", "f.json", "--replace", "no"],
      ["backup", "import", "f.json", "extra"],
      ["seed", "--force", "false"],
      ["seed", "now"],
      ["tasks", "delete", "tsk_a", "tsk_b"],
      ["projects", "list", "stray"],
    ]) {
      assert.throws(() => resolve(argv), (e: unknown) => e instanceof UsageError && /unexpected argument/.test(e.message), argv.join(" "));
    }
    const ok = resolve(["backup", "import", "f.json", "--replace"]);
    assert.ok(!ok.help && ok.pos.length === 1 && ok.flags.replace === true);
    assert.ok(resolve(["help"]).help);
    assert.throws(() => resolve(["nope"]), UsageError);
    assert.throws(() => resolve(["tasks", "constructor"]), UsageError, "no prototype lookups");
  });
});

describe("pass 2 P2: --context is a switch only where it is one", () => {
  test("decisions take --context text; projects get takes the switch", async () => {
    const { parse, resolve, UsageError } = await import("../bin/friday.mjs");
    assert.equal(parse(["decisions", "create", "--project", "prj_a", "--title", "T", "--context=Background"]).flags.context, "Background");
    assert.equal(parse(["decisions", "update", "dec_a", "--context", "Why we did it"]).flags.context, "Why we did it");
    assert.equal(parse(["projects", "get", "prj_a", "--context"]).flags.context, true);
    assert.throws(() => parse(["projects", "get", "prj_a", "--context=Background"]), UsageError);
    // Global flags before the resource don't confuse command detection.
    assert.equal(parse(["--token", "x".repeat(20), "projects", "get", "prj_a", "--context"]).flags.context, true);
    const r = resolve(["--compact", "decisions", "create", "--context", "c", "--project", "p", "--title", "t"]);
    assert.ok(!r.help && r.pos.length === 0 && r.flags.context === "c");
  });
});

describe("pass 2 P1: CLI and production wrapper run on every supported Node", () => {
  test("entry-point detection does not depend on import.meta.main", async () => {
    const { isEntryPoint } = await import("../bin/friday.mjs");
    const cli = path.join(ROOT, "bin/friday.mjs");
    const url = `file://${fs.realpathSync(cli)}`;
    assert.equal(isEntryPoint(cli, url), true);
    const link = path.join(t.dir, "friday");
    fs.symlinkSync(cli, link); // how npm installs bins
    assert.equal(isEntryPoint(link, url), true);
    assert.equal(isEntryPoint(path.join(ROOT, "test/regressions.test.ts"), url), false);
    assert.equal(isEntryPoint(undefined, url), false);
    assert.equal(isEntryPoint("/no/such/file", url), false);
    const src = fs.readFileSync(cli, "utf8");
    assert.doesNotMatch(src, /import\.meta\.main\)/, "no import.meta.main gate");
  });

  test("serve.mjs and its imports contain no TypeScript", () => {
    const serve = fs.readFileSync(path.join(ROOT, "scripts/serve.mjs"), "utf8");
    const imports = [...serve.matchAll(/import\(\s*"([^"]+)"\s*\)|from\s+"([^"]+)"/g)].map((m) => m[1] ?? m[2]);
    assert.ok(imports.includes("../src/lib/access-config.mjs"));
    for (const spec of imports) assert.doesNotMatch(spec, /\.(c|m)?tsx?$/, `serve.mjs imports ${spec}`);
  });

  test("CLI and serve.mjs actually run under the oldest installed supported Node, if present", (ctx) => {
    const n22 = findNode22();
    if (!n22) return ctx.skip("no Node 22.13–22.17 installed");
    const help = spawnSync(n22, [path.join(ROOT, "bin/friday.mjs"), "help"], { encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /talk to your local Friday workspace/);
    const load = spawnSync(n22, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(path.join(ROOT, "src/lib/access-config.mjs"))}); console.log(m.loadAccessConfig({FRIDAY_LAN_ENV_FILE:"/nope"}, undefined, true).error)`], { encoding: "utf8" });
    assert.equal(load.status, 0, load.stderr);
    assert.match(load.stdout, /could not be read/);
  });
});

describe("pass 2 P2: unlock targets that normalise to a protocol-relative path", () => {
  test("dot segments, encoded and repeated slashes can't produce //host", () => {
    const O = "http://192.168.1.81:3130";
    for (const bad of ["/.//evil.example", "/./\\/evil.example", "/a/..//evil.example", "/%2e//evil.example", "///evil.example"]) {
      const out = safeNext(bad, O);
      assert.ok(!out.startsWith("//") && !out.startsWith("/\\"), `${bad} → ${out}`);
      assert.equal(new URL(out, O).origin, O, `${bad} stays same-origin when navigated`);
    }
    assert.equal(safeNext("/.//evil.example", O), "/");
    assert.equal(safeNext("/a/./b", O), "/a/b");
  });
});

describe("pass 2 P2: login throttling uses the same trust boundary as the gate", () => {
  test("throttle key ignores the address header unless the wrapper vouches for it", async () => {
    const { loginThrottleKey, REMOTE_ADDR_HEADER } = await import("../src/lib/auth.ts");
    const h = new Headers({ [REMOTE_ADDR_HEADER]: "10.0.0.7" });
    assert.equal(loginThrottleKey(h, { trustedRemoteAddr: true }), "addr:10.0.0.7");
    assert.equal(loginThrottleKey(h, { trustedRemoteAddr: false }), "untrusted");
    assert.equal(loginThrottleKey(new Headers({ [REMOTE_ADDR_HEADER]: "10.0.0.8" }), { trustedRemoteAddr: false }), "untrusted", "rotating the header doesn't escape");
    assert.equal(loginThrottleKey(new Headers(), { trustedRemoteAddr: true }), "untrusted");
  });

  test("tracked clients are bounded", async () => {
    const a = await import("../src/lib/auth.ts");
    a.resetLoginThrottleForTests();
    for (let i = 0; i < a.MAX_THROTTLE_KEYS + 500; i++) a.recordLoginFailure(`addr:k${i}`);
    assert.equal(a.throttledKeyCountForTests(), a.MAX_THROTTLE_KEYS);
    for (let i = 0; i < 25; i++) a.recordLoginFailure("addr:hot");
    assert.ok(a.loginThrottle("addr:hot") > 0, "still throttles");
    a.resetLoginThrottleForTests();
  });
});

describe("pass 2 P2: backup validation is bounded", () => {
  const base = { format: "friday-backup", version: 1, exportedAt: "2026-01-01T00:00:00.000Z", app: { name: "friday", version: "x", schemaVersion: 2 }, projects: [], tasks: [], notes: [], decisions: [], links: [], attachments: [] };

  test("an oversized collection is rejected before any row is inspected", async () => {
    const { MAX_ROWS } = await import("../src/lib/backup.ts");
    let touched = 0;
    const row = new Proxy({}, { get: () => (touched++, undefined), ownKeys: () => (touched++, []) });
    const tasks = new Array(MAX_ROWS + 1).fill(row);
    assert.throws(() => validateBackup({ ...base, tasks }), (e: unknown) => e instanceof BackupValidationError && /tasks has 100001 rows/.test(e.issues.join()));
    assert.equal(touched, 0);
  });

  test("validation stops at the issue budget", async () => {
    const { MAX_ISSUES } = await import("../src/lib/backup.ts");
    let visited = 0;
    const notes = Array.from({ length: 50_000 }, () => new Proxy({}, { ownKeys: () => (visited++, []) }));
    assert.throws(() => validateBackup({ ...base, notes }), (e: unknown) => {
      assert.ok(e instanceof BackupValidationError);
      assert.equal(e.issues.length, MAX_ISSUES + 1);
      assert.match(e.issues.at(-1)!, /stopped after/);
      return true;
    });
    assert.ok(visited < 200, `walked ${visited} rows`);
  });
});

describe("pass 2 P2: restore applies the same task rules as writes", () => {
  test("non-ISO deadlines and >20 assignees are rejected on restore", async () => {
    const p = await t.store.createProject({ name: "P" });
    await t.store.createTask({ projectId: p.id, title: "x" });
    const snap = await t.store.exportWorkspace("x");
    const badDeadline = structuredClone(snap);
    badDeadline.tasks[0].deadline = "next tuesday";
    assert.throws(() => validateBackup(badDeadline), /deadline must be a date/);
    const loose = structuredClone(snap);
    loose.tasks[0].deadline = "2026-13-45"; // ISO-shaped but not a date
    assert.throws(() => validateBackup(loose), /deadline/);
    const many = structuredClone(snap);
    many.tasks[0].assignees = Array.from({ length: 21 }, (_, i) => ({ kind: "agent" as const, name: `a${i}` }));
    assert.throws(() => validateBackup(many), /more than 20 entries/);
    const ok = structuredClone(snap);
    ok.tasks[0].deadline = "2026-12-31T09:30:00Z";
    ok.tasks[0].assignees = Array.from({ length: 20 }, (_, i) => ({ kind: "agent" as const, name: `a${i}` }));
    validateBackup(ok);
  });
});

describe("pass 2 P2: every stored filename is restorable", () => {
  test("truncation never leaves trailing whitespace or a split surrogate", () => {
    for (const name of ["a".repeat(254) + " b.txt", "😀".repeat(300), " ".repeat(10) + "x".repeat(300) + " ", "x".repeat(255) + "\u0000"]) {
      const out = toSafeFilename(name);
      assert.equal(isSafeFilename(out), true, JSON.stringify(out.slice(-5)));
      assert.ok(!/[\uD800-\uDBFF]$/.test(out), "no lone high surrogate");
    }
  });

  test("legacy unsafe filenames read back (and export) in safe form", async () => {
    const p = await t.store.createProject({ name: "P" });
    const att = await t.store.createAttachment({ projectId: p.id, filename: "ok.txt", data: new Uint8Array([1]) });
    t.store.close();
    const raw = new DatabaseSync(t.dbPath);
    raw.prepare("UPDATE attachments SET filename = ? WHERE id = ?").run("..", att.id);
    raw.close();
    t.store = new SqliteStorageAdapter(t.dbPath, t.attachmentsDir);
    assert.equal((await t.store.getAttachment(att.id))?.filename, "file");
    validateBackup(await t.store.exportWorkspace("x"));
  });
});

function findNode22(): string | null {
  const dir = path.join(process.env.HOME ?? "", ".nvm/versions/node");
  try {
    const v = fs.readdirSync(dir).find((d) => /^v22\.1[3-7]\./.test(d));
    return v ? path.join(dir, v, "bin/node") : null;
  } catch {
    return null;
  }
}

// ---- Codex pass 3 ----------------------------------------------------------------

describe("pass 3 P1: replace-restore never deletes the file behind a restored attachment", () => {
  const swapCase = (id: string) => {
    const i = [...id].findIndex((c, k) => k > 4 && c.toLowerCase() !== c.toUpperCase());
    return i < 0 ? null : id.slice(0, i) + (id[i] === id[i].toLowerCase() ? id[i].toUpperCase() : id[i].toLowerCase()) + id.slice(i + 1);
  };

  test("an id differing only by case (case-insensitive filesystems)", async () => {
    const p = await t.store.createProject({ name: "P" });
    const att = await t.store.createAttachment({ projectId: p.id, filename: "a.txt", data: new TextEncoder().encode("hello") });
    const alias = swapCase(att.id);
    if (!alias) return;
    const snap = await t.store.exportWorkspace("x");
    snap.attachments[0].id = alias;
    const caseInsensitive = fs.existsSync(path.join(t.attachmentsDir, alias));
    const report = await t.store.importWorkspace(validateBackup(snap), { replace: true });
    if (caseInsensitive) {
      assert.equal(report.imported.attachments, 1);
      const back = await t.store.readAttachment(alias);
      assert.ok(back, "restored attachment is readable (its file was not pruned)");
      assert.equal(new TextDecoder().decode(back!.data), "hello");
    } else {
      assert.equal(report.imported.attachments, 0, "case-sensitive FS: no file under that id → skipped, never a dangling row");
      assert.equal(report.skippedAttachments.length, 1);
    }
  });

  test("a backup holding two ids that differ only by case is refused", async () => {
    const p = await t.store.createProject({ name: "P" });
    const att = await t.store.createAttachment({ projectId: p.id, filename: "a.txt", data: new Uint8Array([1]) });
    const alias = swapCase(att.id);
    if (!alias) return;
    const snap = await t.store.exportWorkspace("x");
    snap.attachments.push({ ...snap.attachments[0], id: alias });
    assert.throws(() => validateBackup(snap), /differs only by case/);
  });
});

describe("pass 3 P2: backup limits apply to referential issues and export size", () => {
  test("well-formed rows with dangling references stop at the issue budget", async () => {
    const { MAX_ISSUES } = await import("../src/lib/backup.ts");
    const ts = "2026-01-01T00:00:00.000Z";
    const tasks = Array.from({ length: 5_000 }, (_, i) => ({
      id: `tsk_ghost${String(i).padStart(5, "0")}`, projectId: "prj_ghost0000", title: "t", body: "", status: "pending",
      priority: "medium", deadline: null, assignees: [], createdAt: ts, updatedAt: ts,
    }));
    const snap = { format: "friday-backup", version: 1, exportedAt: ts, app: { name: "friday", version: "x", schemaVersion: 2 }, projects: [], tasks, notes: [], decisions: [], links: [], attachments: [] };
    assert.throws(() => validateBackup(snap), (e: unknown) => {
      assert.ok(e instanceof BackupValidationError);
      assert.equal(e.issues.length, MAX_ISSUES + 1);
      assert.match(e.issues[0], /references unknown project/);
      return true;
    });
  });

  test("export checks its own size against the restore limit, without cloning the snapshot", async () => {
    const { maxBackupBytes } = await import("../src/lib/limits.ts");
    assert.equal(maxBackupBytes({}), 100 * 1024 * 1024);
    assert.equal(maxBackupBytes({ FRIDAY_MAX_BACKUP_MB: "2" }), 2 * 1024 * 1024);
    assert.equal(maxBackupBytes({ FRIDAY_MAX_BACKUP_MB: "nonsense" }), 100 * 1024 * 1024);
    const route = fs.readFileSync(path.join(ROOT, "src/app/api/v1/backup/route.ts"), "utf8");
    assert.doesNotMatch(route, /structuredClone/);
    assert.match(route, /serializeBackup\(snap, MAX_BACKUP_BYTES\)/);
  });

  test("metadata nesting is bounded (API and restore), so no JSON walk can overflow", async () => {
    const { MAX_METADATA_DEPTH, metadataDepth } = await import("../src/lib/limits.ts");
    const nest = (n: number) => {
      let o: Record<string, unknown> = {};
      for (let i = 1; i < n; i++) o = { k: o };
      return o;
    };
    assert.equal(metadataDepth(nest(MAX_METADATA_DEPTH)), MAX_METADATA_DEPTH);
    assert.ok(metadataDepth(nest(20_000)) > MAX_METADATA_DEPTH, "iterative: no stack overflow on hostile depth");
    await t.store.createProject({ name: "Deep", metadata: nest(MAX_METADATA_DEPTH) });
    const snap = await t.store.exportWorkspace("x");
    validateBackup(snap);
    snap.projects[0].metadata = nest(MAX_METADATA_DEPTH + 1);
    assert.throws(() => validateBackup(snap), /nests deeper than 32/);
  });
});

describe("pass 3 P2: dates are real ISO calendar dates", () => {
  test("isIsoDate rejects normalised and non-ISO dates", async () => {
    const { isIsoDate, isIsoTimestamp } = await import("../src/lib/limits.ts");
    for (const ok of ["2026-02-28", "2028-02-29", "2026-12-31T23:59", "2026-12-31T23:59:59.999Z", "2026-06-01T08:00:00+05:30"]) {
      assert.equal(isIsoDate(ok), true, ok);
    }
    for (const bad of ["2026-02-30", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00", "2026-01-01T24:00", "2026-01-01T12:60", "2026-01-01T12:00:60", "2026-01-01T12:00+25:00", "12/31/2026", "2026-1-1", "Dec 31 2026"]) {
      assert.equal(isIsoDate(bad), false, bad);
    }
    assert.equal(isIsoTimestamp(new Date().toISOString()), true);
    for (const bad of ["2026-12-31", "2026-12-31T10:00", "2026-12-31T10:00:00+01:00", "12/31/2026", "2026-02-30T00:00:00.000Z"]) {
      assert.equal(isIsoTimestamp(bad), false, bad);
    }
  });

  test("restore rejects non-ISO stored timestamps and decidedAt", async () => {
    const p = await t.store.createProject({ name: "P" });
    await t.store.createDecision({ projectId: p.id, title: "D" });
    const snap = await t.store.exportWorkspace("x");
    validateBackup(snap);
    for (const mutate of [
      (s: typeof snap) => (s.projects[0].createdAt = "12/31/2026"),
      (s: typeof snap) => (s.projects[0].updatedAt = "2026-02-30T00:00:00.000Z"),
      (s: typeof snap) => (s.decisions[0].decidedAt = "12/31/2026"),
      (s: typeof snap) => ((s as { exportedAt: string }).exportedAt = "yesterday"),
    ]) {
      const s = structuredClone(snap);
      mutate(s);
      assert.throws(() => validateBackup(s), BackupValidationError, String(mutate));
    }
  });
});

describe("pass 3 P2: serve.mjs reports the gate from the same dotenv files Next.js loads", () => {
  test("a token in .env.production is seen before the gate status is computed", () => {
    const dir = fs.mkdtempSync(path.join(t.dir, "envdir-"));
    fs.writeFileSync(path.join(dir, ".env.production"), "FRIDAY_ACCESS_TOKEN=from-dotenv-file-0123456789\nFRIDAY_AUTH_LOOPBACK=1\n");
    const script = `
      const { loadNextEnv } = await import(${JSON.stringify(path.join(ROOT, "scripts/lib/next-env.mjs"))});
      const { loadAccessConfig } = await import(${JSON.stringify(path.join(ROOT, "src/lib/access-config.mjs"))});
      loadNextEnv(${JSON.stringify(dir)});
      const c = loadAccessConfig(process.env, undefined, true);
      console.log(JSON.stringify({ token: c.token, authLoopback: c.authLoopback, error: c.error }));`;
    const run = (env: Record<string, string>) => {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } as unknown as NodeJS.ProcessEnv });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout.trim().split("\n").at(-1)!);
    };
    assert.deepEqual(run({}), { token: "from-dotenv-file-0123456789", authLoopback: true, error: null });
    assert.equal(run({ FRIDAY_ACCESS_TOKEN: "real-environment-wins-0123" }).token, "real-environment-wins-0123");
    const serve = fs.readFileSync(path.join(ROOT, "scripts/serve.mjs"), "utf8");
    assert.ok(serve.indexOf("loadNextEnv(root)") > 0 && serve.indexOf("loadNextEnv(root)") < serve.indexOf("loadAccessConfig(process.env"));
  });
});

describe("pass 4 P2: backup serialization is bounded and compact", () => {
  test("compact JSON; over the limit → too_large; V8 RangeError → too_large (not a 500)", async () => {
    const { serializeBackup } = await import("../src/lib/backup.ts");
    await t.store.createProject({ name: "P", metadata: { a: { b: { c: [1, 2, 3] } } } });
    const snap = await t.store.exportWorkspace("x");
    const out = serializeBackup(snap, 10 * 1024 * 1024);
    assert.ok(out.ok);
    assert.equal(out.ok && out.body, JSON.stringify(snap), "compact, no pretty-print whitespace");
    assert.deepEqual(serializeBackup(snap, 10), { ok: false, reason: "too_large", bytes: Buffer.byteLength(JSON.stringify(snap)) });
    const huge = { ...snap, toJSON: () => { throw new RangeError("Invalid string length"); } } as unknown as typeof snap;
    assert.deepEqual(serializeBackup(huge, 10 * 1024 * 1024), { ok: false, reason: "too_large", bytes: null });
    const broken = { ...snap, toJSON: () => { throw new TypeError("other"); } } as unknown as typeof snap;
    assert.throws(() => serializeBackup(broken, 1), TypeError, "only RangeError is reclassified");
  });
});

describe("pass 4 P2: stored timestamps are canonical (fixed-width milliseconds)", () => {
  test("only YYYY-MM-DDTHH:mm:ss.sssZ is accepted, so text order is chronological", async () => {
    const { isIsoTimestamp } = await import("../src/lib/limits.ts");
    assert.equal(isIsoTimestamp("2026-01-01T00:00:00.000Z"), true);
    for (const bad of ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00.5Z", "2026-01-01T00:00:00.50Z", "2026-01-01T00:00:00.5000Z"]) {
      assert.equal(isIsoTimestamp(bad), false, bad);
    }
    const p = await t.store.createProject({ name: "P" });
    const snap = await t.store.exportWorkspace("x");
    assert.ok(isIsoTimestamp(snap.exportedAt) && isIsoTimestamp(p.createdAt), "what we write is canonical");
    const s = structuredClone(snap);
    s.projects[0].createdAt = "2026-01-01T00:00:00Z";
    assert.throws(() => validateBackup(s), /with milliseconds/);
    // The ordering this protects:
    assert.ok("2026-01-01T00:00:00Z" > "2026-01-01T00:00:00.500Z", "mixed widths sort wrongly as text");
    assert.ok("2026-01-01T00:00:00.000Z" < "2026-01-01T00:00:00.500Z");
  });
});

// ---- service worker: /api/* is network-only (architecture decision, after Codex passes 3–6) ----
//
// Runs the real public/sw.js in a vm over a fake CacheStorage. There is no API cache, so there is
// no purge to race: these tests pin that /api/* never touches CacheStorage in either direction.

describe("service worker: /api/* network-only; static shell cached", { timeout: 10_000 }, () => {
  type FakeRes = { ok: boolean; status: number; type: string; headers: Headers; clone(): FakeRes; body: string };
  const res = (status: number, headers: Record<string, string> = {}, body = "{}"): FakeRes => {
    const r: FakeRes = { ok: status >= 200 && status < 300, status, type: "basic", headers: new Headers(headers), body, clone: () => r };
    return r;
  };
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const ORIGIN = "http://127.0.0.1:3000";
  const key = (req: string | { url: string }) => {
    const u = typeof req === "string" ? req : req.url;
    return u.startsWith("/") ? ORIGIN + u : u;
  };

  type SwOpts = {
    failPut?: boolean;
    initial?: Record<string, string[]>;
    /** caches.delete(name) rejects for these names. */
    failCacheDelete?: string[];
    /** cache.delete(entry) rejects (per-entry fallback fails too). */
    failEntryDelete?: boolean;
  };
  async function sw(opts: SwOpts = {}) {
    const stores = new Map<string, { url: string; res: FakeRes }[]>();
    for (const [name, urls] of Object.entries(opts.initial ?? {})) stores.set(name, urls.map((u) => ({ url: ORIGIN + u, res: res(200, {}, `stale ${u}`) })));
    const log = {
      puts: [] as string[],
      matches: [] as string[],
      opens: [] as string[],
      deleted: [] as string[],
      fetches: [] as { req: { url: string; cache?: string; mode?: string; redirect?: string; method?: string }; init?: { cache?: string } }[],
      warnings: [] as string[],
    };
    const listFor = (name: string) => {
      if (!stores.has(name)) stores.set(name, []);
      return stores.get(name)!;
    };
    const caches = {
      open: async (name: string) => {
        log.opens.push(name);
        return {
          put: async (req: string | { url: string }, r: FakeRes) => {
            log.puts.push(`${name} ${key(req)}`);
            if (opts.failPut) throw new Error("QuotaExceededError");
            listFor(name).push({ url: key(req), res: r });
          },
          addAll: async (urls: string[]) => urls.forEach((u) => listFor(name).push({ url: ORIGIN + u, res: res(200, {}, `shell ${u}`) })),
          match: async (req: string | { url: string }) => (log.matches.push(key(req)), stores.get(name)?.find((e) => e.url === key(req))?.res),
          keys: async () => (stores.get(name) ?? []).map((e) => ({ url: e.url })),
          delete: async (req: string | { url: string }) => {
            if (opts.failEntryDelete) throw new Error("storage unavailable");
            const list = stores.get(name) ?? [];
            const i = list.findIndex((e) => e.url === key(req));
            if (i >= 0) list.splice(i, 1);
            return i >= 0;
          },
        };
      },
      delete: async (name: string) => {
        if (opts.failCacheDelete?.includes(name)) throw new Error("storage unavailable");
        log.deleted.push(name);
        return stores.delete(name);
      },
      keys: async () => [...stores.keys()],
      match: async (req: string | { url: string }) => {
        log.matches.push(key(req));
        for (const list of stores.values()) {
          const hit = list.find((e) => e.url === key(req));
          if (hit) return hit.res;
        }
      },
    };
    let next: () => FakeRes | Promise<FakeRes> = () => res(200);
    const listeners: Record<string, (e: unknown) => void> = {};
    const self = {
      location: { origin: ORIGIN },
      addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    };
    const vm = await import("node:vm");
    const ctx = vm.createContext({
      self,
      caches,
      fetch: async (req: (typeof log.fetches)[number]["req"], init?: { cache?: string }) => (log.fetches.push({ req, init }), next()),
      console: { warn: (m: string) => log.warnings.push(m), log() {}, error() {} },
      URL, Headers, Request, Response, JSON, Promise,
    });
    vm.runInContext(fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8"), ctx);
    await new Promise((r) => setImmediate(r)); // let the worker's startup cleanup settle
    const fetchEvent = (p: string, { method = "GET", mode = "cors" } = {}) => {
      let pending: Promise<FakeRes> | undefined;
      listeners.fetch({ request: { method, url: ORIGIN + p, mode }, respondWith: (pr: Promise<FakeRes>) => (pending = pr) });
      return pending;
    };
    const lifecycle = async (type: "install" | "activate" | "message", data?: unknown) => {
      let wait: Promise<unknown> | undefined;
      listeners[type]({ data, waitUntil: (p: Promise<unknown>) => (wait = p) });
      await wait;
    };
    /** Dispatch an arbitrary request object (for identity checks). Returns true if respondWith was called. */
    const dispatch = async (request: object, respondWith: (pr: Promise<FakeRes>) => void) => {
      let called = false;
      listeners.fetch({ request, respondWith: (pr: Promise<FakeRes>) => ((called = true), respondWith(pr)) });
      return called;
    };
    return { stores, log, fetchEvent, dispatch, lifecycle, respond: (f: () => FakeRes | Promise<FakeRes>) => (next = f), version: vm.runInContext("VERSION", ctx) as string };
  }

  const apiRequests = [
    ["a GET read", "/api/v1/projects", {}],
    ["a project context", "/api/v1/projects/prj_a/context", {}],
    ["an API navigation", "/api/v1/projects/prj_a/export", { mode: "navigate" }],
    ["a POST write", "/api/v1/projects", { method: "POST" }],
    ["an auth endpoint", "/api/v1/auth/session", {}],
    ["a file download", "/api/v1/attachments/att_a/content", {}],
  ] as const;

  test("(1) /api/* responses are never written to CacheStorage — open or gated", async () => {
    for (const reply of [
      () => res(200, { "content-type": "application/json" }, "open data"), // open server, storable
      () => res(200, { "x-friday-auth": "required", "cache-control": "private, no-store" }, "gated data"),
      () => res(401, { "x-friday-auth": "required" }),
    ]) {
      const h = await sw();
      h.respond(reply);
      for (const [label, p, req] of apiRequests) {
        const r = await h.fetchEvent(p, req);
        assert.ok(r, `${label}: the SW answers it (network-only), it doesn't fall through`);
        assert.equal(r!.status, reply().status, `${label}: the live response is returned`);
      }
      assert.deepEqual(h.log.puts, [], "no put() for any /api/* response");
      assert.deepEqual(h.log.opens, [], "CacheStorage isn't even opened");
    }
  });

  test("(2) offline /api/* is always 503 JSON — never a stale 200, even if a legacy cache holds the URL", async () => {
    const h = await sw({ initial: { "friday-v5-api-runtime": ["/api/v1/projects/prj_a/context", "/api/v1/projects"] } });
    h.respond(offline);
    for (const [label, p, req] of apiRequests) {
      const r = await h.fetchEvent(p, req);
      assert.equal(r!.status, 503, label);
      assert.equal(r!.headers.get("x-friday-offline"), "1");
      assert.match(r!.headers.get("content-type") ?? "", /json/);
      assert.ok(!String(r!.body).includes("stale"), `${label}: nothing replayed from CacheStorage`);
    }
    assert.deepEqual(h.log.matches, [], "CacheStorage is never consulted for /api/*");
  });

  test("(3) activate purges legacy friday API caches and older versions, keeping this version's static caches", async () => {
    const h = await sw({
      initial: {
        "friday-v1-runtime": ["/api/v1/projects"],
        "friday-v3-runtime": ["/api/v1/projects/prj_a/context"],
        "friday-v4-api-runtime": ["/api/v1/tasks"],
        "friday-v5-api-runtime": ["/api/v1/projects"],
        "friday-v5-gate": ["/__friday/purge-pending"],
        "friday-v5-static": ["/_next/static/old.js"],
        "friday-v9-api-runtime": ["/api/v1/projects"], // even under the current version prefix
        "friday-v9-static": ["/_next/static/app.js"],
        "friday-v9-shell": ["/"],
      },
    });
    assert.equal(h.version, "friday-v9");
    await h.lifecycle("activate");
    assert.deepEqual([...h.stores.keys()].sort(), ["friday-v9-shell", "friday-v9-static"]);
  });

  test("(3b) the legacy clear message (lock/logout) drops API caches only", async () => {
    for (const type of ["friday:clear-runtime", "FRIDAY_CLEAR_API_CACHE"]) {
      const h = await sw({ initial: { "friday-v5-api-runtime": ["/api/v1/projects"], "friday-v9-static": ["/_next/static/app.js"], "friday-v9-shell": ["/"] } });
      await h.lifecycle("message", { type });
      assert.deepEqual([...h.stores.keys()].sort(), ["friday-v9-shell", "friday-v9-static"], type);
    }
  });

  test("(4) static assets still cache normally and are served offline", async () => {
    const h = await sw();
    h.respond(() => res(200, { "content-type": "text/javascript" }, "app.js"));
    assert.equal((await h.fetchEvent("/_next/static/chunks/app.js"))!.body, "app.js");
    assert.ok(h.log.puts.includes(`friday-v9-static ${ORIGIN}/_next/static/chunks/app.js`));
    h.respond(offline);
    assert.equal((await h.fetchEvent("/_next/static/chunks/app.js"))!.body, "app.js", "served from the static cache");
    // App pages: network first, cached shell offline.
    h.respond(() => res(200, { "content-type": "text/html" }, "<html>home</html>"));
    await h.fetchEvent("/", { mode: "navigate" });
    h.respond(offline);
    assert.equal((await h.fetchEvent("/?p=prj_a", { mode: "navigate" }))!.body, "<html>home</html>");
  });

  test("(4b) a failing cache.put on a static asset still returns the live network response", async () => {
    const h = await sw({ failPut: true });
    h.respond(() => res(200, {}, "live asset"));
    const r = await h.fetchEvent("/_next/static/chunks/app.js");
    assert.equal(r!.status, 200);
    assert.equal(r!.body, "live asset");
    const page = await (h.respond(() => res(200, {}, "live page")), h.fetchEvent("/", { mode: "navigate" }));
    assert.equal(page!.body, "live page");
  });

  // ---- Codex pass 8 ----

  test("pass 8 P2: every /api/* fetch bypasses the browser HTTP cache (cache: no-store)", async () => {
    const h = await sw();
    h.respond(() => res(200));
    for (const [label, p, req] of apiRequests) {
      await h.fetchEvent(p, req);
      const call = h.log.fetches.at(-1)!;
      const mode = (req as { mode?: string }).mode;
      if (mode === "navigate") {
        // A navigation Request can't take init options: it is rebuilt from the URL instead.
        assert.equal(call.init, undefined, label);
        assert.equal(call.req.cache, "no-store", label);
        assert.equal(call.req.redirect, "manual", `${label}: navigation responses must not be followed redirects`);
        assert.equal(call.req.url, `${ORIGIN}${p}`);
      } else {
        assert.equal(call.init?.cache, "no-store", label);
      }
    }
    // Static assets and pages keep normal HTTP caching.
    await h.fetchEvent("/_next/static/chunks/app.js");
    assert.equal(h.log.fetches.at(-1)!.init, undefined);
  });

  test("pass 9 P2: a POST navigation (HTML form) keeps its method, body and headers", async () => {
    const h = await sw();
    h.respond(() => res(303, { location: "/" }));
    let pending: Promise<FakeRes> | undefined;
    const form = { method: "POST", url: `${ORIGIN}/api/v1/auth/login`, mode: "navigate", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "token=abc" };
    // dispatch directly so the exact request object can be compared
    const sent = await h.dispatch(form, (pr: Promise<FakeRes>) => (pending = pr));
    assert.ok(sent && pending, "handled by the SW (network-only)");
    await pending;
    const call = h.log.fetches.at(-1)!;
    assert.equal(call.req, form, "the original request is fetched, not a rebuilt GET");
    assert.equal(call.init, undefined);
    assert.equal(call.req.method, "POST");
    // PUT/PATCH/DELETE navigations are passed through the same way.
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const req = { ...form, method };
      await h.dispatch(req, (pr: Promise<FakeRes>) => (pending = pr));
      await pending;
      assert.equal(h.log.fetches.at(-1)!.req, req, method);
    }
  });

  test("pass 9 P2: GET and HEAD navigations are rebuilt with their own method and no-store", async () => {
    const h = await sw();
    h.respond(() => res(200));
    for (const method of ["GET", "HEAD"]) {
      await h.fetchEvent("/api/v1/projects/prj_a/export", { method, mode: "navigate" });
      const call = h.log.fetches.at(-1)!;
      assert.equal(call.req.method, method);
      assert.equal(call.req.cache, "no-store");
      assert.equal(call.req.redirect, "manual");
    }
  });

  test("pass 8 P2: if caches.delete() fails on activate, the legacy cache is emptied entry by entry", async () => {
    const h = await sw({
      initial: {
        "friday-v5-api-runtime": ["/api/v1/projects", "/api/v1/projects/prj_a/context"],
        "friday-v5-static": ["/_next/static/old.js"], // stale but not an API cache: only activate removes it
        "friday-v9-static": ["/_next/static/app.js"],
      },
      failCacheDelete: ["friday-v5-api-runtime", "friday-v5-static"],
    });
    assert.equal(h.stores.get("friday-v5-static")?.length, 1, "startup cleanup leaves non-API caches to activate");
    await h.lifecycle("activate");
    assert.equal(h.stores.get("friday-v5-api-runtime")?.length ?? 0, 0, "no entries left behind");
    assert.equal(h.stores.get("friday-v5-static")?.length ?? 0, 0, "activate used the per-entry fallback");
    assert.deepEqual(h.log.warnings, [], "fully cleaned → nothing to report");
    assert.equal(h.stores.get("friday-v9-static")?.length, 1, "static cache untouched");
  });

  test("pass 8 P2: when even per-entry deletion fails, it is reported (not silent) and retried on next start", async () => {
    const opts = { initial: { "friday-v5-api-runtime": ["/api/v1/projects"] }, failCacheDelete: ["friday-v5-api-runtime"], failEntryDelete: true };
    const h = await sw(opts);
    await h.lifecycle("activate");
    assert.ok(h.log.warnings.some((w) => /could not fully delete cache "friday-v5-api-runtime" \(1 entries left\)/.test(w)), h.log.warnings.join("\n"));
    // Offline API reads still never touch it.
    h.respond(offline);
    assert.equal((await h.fetchEvent("/api/v1/projects"))!.status, 503);
    // Next worker start, storage healthy again: the startup cleanup finishes the job.
    const healthy = await sw({ initial: { "friday-v5-api-runtime": ["/api/v1/projects"] } });
    assert.equal(healthy.stores.has("friday-v5-api-runtime"), false, "removed at startup, before any activate");
  });

  test("install precaches the shell", async () => {
    const h = await sw();
    await h.lifecycle("install");
    assert.ok(h.stores.get("friday-v9-shell")?.some((e) => e.url === `${ORIGIN}/offline`));
  });
});
