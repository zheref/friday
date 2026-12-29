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
  const base = { format: "friday-backup", version: 1, exportedAt: "2026-01-01T00:00:00Z", app: { name: "friday", version: "x", schemaVersion: 2 }, projects: [], tasks: [], notes: [], decisions: [], links: [], attachments: [] };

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
