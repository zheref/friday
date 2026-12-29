// M7 Codex pass 4 — regressions: the CLI never sends an unchecked id in a path, and the migration
// never makes a codename out of a protected name.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";

import { deriveAllowedCodename, isCodename } from "../src/lib/codename.ts";
import { tempStore } from "./helpers.ts";

describe("P1 · CLI: ids are validated before they reach a URL", () => {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "application/json" }).end('{"data":{}}');
  });
  before(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", r)));
  after(() => void server.close());
  const cli = (args: string[]) =>
    new Promise<{ code: number | null; err: string }>((done) => {
      const env = { PATH: process.env.PATH, FRIDAY_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } as unknown as NodeJS.ProcessEnv;
      const p = spawn(process.execPath, [path.resolve(import.meta.dirname, "../bin/friday.mjs"), ...args], { env, stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      p.stderr!.on("data", (d: Buffer) => (err += d));
      p.on("close", (code) => done({ code, err }));
    });

  const T = "tsk_abcd1234";
  test("“..” and the like: exit 2, no request at all", async () => {
    const cases = [
      ["tickets", "remove", T, ".."], ["tasks", "ticket", "remove", T, "."], ["tickets", "remove", "..", "tkt_abcd1234"], ["tickets", "remove", T, "hst_abcd1234"],
      ["tasks", "history", "delete", T, ".."], ["tasks", "history", "edit", T, "..", "text"], ["tasks", "history", "delete", T, "tkt_abcd1234"],
      ["tickets", "list", ".."], ["tickets", "add", "..", "ABC-1"], ["tasks", "comment", "..", "hi"], ["tasks", "history", "list", "%2e%2e"],
      // The same hole in the plain commands: one resource's delete reaching another's record.
      ["notes", "delete", `../tasks/${T}`], ["attachments", "delete", `../tasks/${T}`], ["links", "delete", ".."], ["decisions", "delete", "note_abcd1234"],
      ["tasks", "delete", "../projects/atlas"], ["tasks", "done", `${T}?x`], ["projects", "delete", "../tasks"], ["projects", "delete", ".."], ["attachments", "download", ".."],
    ];
    const results = await Promise.all(cases.map(cli));
    results.forEach((r, i) => {
      assert.equal(r.code, 2, `${cases[i].join(" ")}: ${r.err}`);
      assert.match(r.err, /must (look like|be a project id)/, cases[i].join(" "));
    });
    assert.deepEqual(seen, []);
  });

  test("real ids and codenames go through unchanged", async () => {
    for (const [args, want] of [
      [["tickets", "remove", T, "tkt_ab-d_234"], `DELETE /api/v1/tasks/${T}/tickets/tkt_ab-d_234`],
      [["tasks", "history", "delete", T, "hst_abcd1234"], `DELETE /api/v1/tasks/${T}/history/hst_abcd1234`],
      [["projects", "get", "atlas-2"], "GET /api/v1/projects/atlas-2"],
      [["notes", "delete", "note_abcd1234"], "DELETE /api/v1/notes/note_abcd1234"],
    ] as const) {
      seen.length = 0;
      const r = await cli([...args]);
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(seen, [want]);
    }
  });
});

describe("P1 · migration: original names and final codenames are both checked", () => {
  /** Codenames, in creation order, after migrating a v4 database holding `names`. */
  async function migrate(names: string[], terms: string[] | null) {
    const t = tempStore();
    const saved = process.env.FRIDAY_DENYLIST_FILE;
    const list = path.join(t.dir, "deny.txt");
    const log = console.error;
    try {
      t.store.close();
      const raw = new DatabaseSync(t.dbPath);
      raw.exec("DROP INDEX idx_projects_codename; ALTER TABLE projects DROP COLUMN codename; DROP TABLE task_tickets; DROP TABLE task_history; PRAGMA user_version = 4;");
      const ins = raw.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)");
      names.forEach((name, i) => {
        const at = `2026-01-01T00:00:${String(i).padStart(2, "0")}.000Z`;
        ins.run(`prj_p${String(i).padStart(4, "0")}`, name, at, at);
      });
      raw.close();
      process.env.FRIDAY_DENYLIST_FILE = list;
      if (terms) fs.writeFileSync(list, terms.join("\n"));
      else fs.mkdirSync(list); // unreadable
      console.error = () => {};
      const projects = await t.reopen().listProjects();
      return projects.sort((a, b) => a.id.localeCompare(b.id)).map((p) => p.codename);
    } finally {
      console.error = log;
      process.env.FRIDAY_DENYLIST_FILE = saved;
      t.cleanup();
    }
  }

  test("a denied name whose slug reads differently gets a neutral codename", async () => {
    assert.deepEqual(await migrate(["Example Corp", "Acmé", "Borealis"], ["example corp", "acme"]), ["project", "project-2", "borealis"]);
  });
  test("a collision suffix can't produce a denied term", async () => {
    assert.deepEqual(await migrate(["Atlas", "Atlas", "Atlas"], ["atlas-2"]), ["atlas", "atlas-3", "atlas-4"]);
  });
  test("neutral words that are denied too are skipped", async () => {
    assert.deepEqual(await migrate(["Zorblatt", "Zorblatt"], ["zorblatt", "project", "workspace-2"]), ["workspace", "workspace-3"]);
  });
  test("a list that can't be read: neutral codenames only", async () => {
    assert.deepEqual(await migrate(["Atlas", "Borealis"], null), ["project", "project-2"]);
  });
  test("it always ends, with a valid free codename, whatever the list denies", () => {
    for (const denied of [() => true, (s: string) => s.includes("-"), (s: string) => /project|workspace|item|p/.test(s)]) {
      const taken = new Set(["atlas", "project", "workspace", "item", "p"]);
      for (let i = 0; i < 5; i++) {
        const c = deriveAllowedCodename("Atlas", taken, denied);
        assert.ok(isCodename(c) && !taken.has(c), c);
        taken.add(c);
      }
    }
  });
});
