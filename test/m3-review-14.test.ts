// Regression tests for the M3 review, pass 14. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { groupByAssignee } from "../src/lib/assignments.ts";
import { WorkspaceEpoch } from "../src/lib/client-store.ts";
import { localYmd } from "../src/lib/dates.ts";
import { applyFormat } from "../src/lib/md-format.ts";
import { parseMarkdown } from "../src/lib/md-parse.ts";
import { StorageError, type Task } from "../src/lib/storage/types.ts";
import { forWorkspace } from "../src/lib/storage/write-context.ts";
import { msUntilNextLocalMidnight, TodayClock } from "../src/lib/today.ts";
import { tempStore } from "./helpers.ts";
import { linearCeiling, pairBest, SLACK } from "./timing.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const stores: ReturnType<typeof tempStore>[] = [];
const fresh = () => {
  const t = tempStore();
  stores.push(t);
  return t;
};
after(() => stores.forEach((s) => s.cleanup()));
const isConflict = (e: unknown) => e instanceof StorageError && e.code === "conflict";

// ---- 1. [P1] the epoch is checked inside the write transaction ----------------------------------------

describe("pass 14 · 1: a stale write is refused atomically with the write itself", () => {
  test("storage: a write made for the old epoch fails after an import, and the restored row is untouched", async () => {
    const t = fresh();
    const p = await t.store.createProject({ name: "P" });
    const task = await t.store.createTask({ projectId: p.id, title: "original" });
    const p2 = await t.store.createProject({ name: "P2" });
    const old = await t.store.workspaceEpoch();
    await t.store.importWorkspace(await t.store.exportWorkspace("x"), { replace: true });
    await assert.rejects(forWorkspace(old, () => t.store.updateTask(task.id, { title: "stale edit" })), isConflict);
    assert.equal((await t.store.getTask(task.id))?.title, "original");
    const writes: (() => Promise<unknown>)[] = [
      () => t.store.createNote({ projectId: p.id, title: "n" }),
      () => t.store.deleteTask(task.id),
      () => t.store.createProject({ name: "Q" }),
      () => t.store.createLink({ fromProjectId: p.id, toProjectId: p2.id, kind: "relates_to" }),
      () => t.store.updateProject(p.id, { name: "stale" }),
    ];
    for (const write of writes) await assert.rejects(forWorkspace(old, write), isConflict);
    assert.equal((await t.store.listLinks()).length, 0);
    assert.ok(await t.store.getTask(task.id), "the delete was refused");
    // The current epoch, or no epoch (the CLI), writes normally.
    const cur = await t.store.workspaceEpoch();
    assert.equal((await forWorkspace(cur, () => t.store.updateTask(task.id, { title: "ok" })))?.title, "ok");
    assert.equal((await t.store.updateTask(task.id, { title: "cli" }))?.title, "cli");
  });

  test("handle(): an import landing while the request body is still being read → the write is 409", async () => {
    const t = fresh();
    const p = await t.store.createProject({ name: "P" });
    const task = await t.store.createTask({ projectId: p.id, title: "original" });
    const g = globalThis as { __fridayStorage?: unknown };
    const saved = g.__fridayStorage;
    g.__fridayStorage = t.store;
    try {
      const { handle, errorResponse } = await import("../src/lib/api.ts");
      const old = await t.store.workspaceEpoch();
      let releaseBody!: () => void;
      const bodyRead = new Promise<void>((r) => (releaseBody = r));
      const route = handle(async () => {
        await bodyRead; // the epoch check before the route passed; the import runs now
        try {
          await t.store.updateTask(task.id, { title: "stale" });
          return new Response("written");
        } catch (e) {
          return errorResponse(e);
        }
      });
      const req = new Request("http://localhost/api/v1/tasks/x", { method: "PATCH", headers: { origin: "http://localhost", host: "localhost", "x-friday-epoch": old } });
      const pending = route(req, undefined as never);
      await new Promise((r) => setTimeout(r, 10));
      await t.store.importWorkspace(await t.store.exportWorkspace("x"), { replace: true });
      releaseBody();
      assert.equal((await pending).status, 409);
      assert.equal((await t.store.getTask(task.id))?.title, "original");
    } finally {
      g.__fridayStorage = saved;
    }
  });
});

// ---- 2. [P1] retained data is stale until it reloads -------------------------------------------------

describe("pass 14 · 2: after a replacement, old data is marked stale and writes wait for the reload", () => {
  test("WorkspaceEpoch: stale from the replacement until settle(gen) for that generation", () => {
    const e = new WorkspaceEpoch();
    e.see("100");
    assert.equal(e.stale, false);
    e.see("200");
    assert.equal(e.stale, true);
    e.settle(e.generation - 1);
    assert.equal(e.stale, true, "a reload begun before another replacement doesn't settle it");
    e.settle(e.generation);
    assert.equal(e.stale, false);
  });

  test("client.ts refuses writes while stale (except restoring again / signing out)", () => {
    const src = read("lib/client.ts");
    // M5: one refusal for writes — offline, or a restore still loading (writeRefusal).
    assert.ok(src.includes("stale: workspaceEpoch.stale && !ALLOWED_WHILE_STALE.test(path)"));
    const callFn = src.slice(src.indexOf("async function call<T>("));
    assert.ok(callFn.indexOf("const refusal = writeRefusal(path);") < callFn.indexOf("const res = await fetch("), "before sending");
  });

  test("Workspace.tsx drops the index, shows the notice and settles only after both reloads succeed", () => {
    const src = read("components/Workspace.tsx");
    assert.match(src, /store\.reset\(\);\s*overviews\.current!\.reset\(\);\s*setIndex\(EMPTY_INDEX_STATE\);[^\n]*\n\s*setStaleData\(true\);\s*void reloadReplaced\(\);/);
    assert.ok(src.includes("if (projectsOk && ctxOk && workspaceEpoch.generation === gen) {"));
    assert.ok(src.includes("{staleData && ("), "the notice renders above every view");
  });
});

// ---- 3. creates and their project touch are one transaction ---------------------------------------------

describe("pass 14 · 3: a refused project touch rolls the insert back", () => {
  test("project stamped at the ceiling: note / decision / attachment creation fail and leave no row", async () => {
    const t = fresh();
    const p = await t.store.createProject({ name: "P" });
    const raw = new DatabaseSync(t.dbPath);
    raw.exec(`UPDATE projects SET updated_at = '9999-12-31T23:59:59.999Z' WHERE id = '${p.id}'`);
    raw.close();
    await assert.rejects(t.store.createNote({ projectId: p.id, title: "n" }), isConflict);
    await assert.rejects(t.store.createDecision({ projectId: p.id, title: "d" }), isConflict);
    await assert.rejects(t.store.createAttachment({ projectId: p.id, filename: "f.txt", data: new Uint8Array([1]) }), isConflict);
    assert.equal((await t.store.listNotes({ projectId: p.id })).length, 0, "no orphan note to duplicate on retry");
    assert.equal((await t.store.listDecisions({ projectId: p.id })).length, 0);
    assert.equal((await t.store.listAttachments({ projectId: p.id })).length, 0);
  });

  test("sqlite.ts: no write statement runs outside a transaction in the mutations", () => {
    const src = read("lib/storage/sqlite.ts");
    for (const m of ["createProject", "deleteProject", "deleteTask", "createNote", "deleteNote", "createDecision", "deleteDecision", "createLink", "deleteLink", "createAttachment", "deleteAttachment"]) {
      const body = src.slice(src.indexOf(`async ${m}(`), src.indexOf("\n  }\n", src.indexOf(`async ${m}(`)));
      assert.ok(body.includes("this.tx("), m);
    }
  });
});

// ---- 4. overview editor keys across the editor -----------------------------------------------------------

describe("pass 14 · 4: Escape and ⌘S work from anywhere in the overview editor", () => {
  test("the handler sits on the container, and a decided close never commits on blur", () => {
    const src = read("components/Workspace.tsx");
    assert.ok(src.includes("onKeyDown={onEditorKey}"), "on the container");
    assert.ok(src.includes("onBlur={(e) => !closing.current && !e.currentTarget.contains(e.relatedTarget as Node | null) && commit()}"));
    const cancel = src.slice(src.indexOf("const cancel = () => {"), src.indexOf("const onEditorKey"));
    assert.ok(cancel.includes("closing.current = true;"));
    const editor = src.slice(src.indexOf("<MarkdownEditor\n          autoFocus\n          label=\"Overview\""), src.indexOf("/>", src.indexOf('label="Overview"')));
    assert.ok(!editor.includes("onKeyDown"), "not only the textarea's");
  });
});

// ---- 5. focus follows the keyboard cursor ------------------------------------------------------------------

describe("pass 14 · 5: j/k move focus to the highlighted task's open control", () => {
  test("j/k bump cursorMoves; the active row focuses its open button on each move", () => {
    const src = read("components/Workspace.tsx");
    assert.equal((src.match(/setCursorMoves\(\(n\) => n \+ 1\)/g) ?? []).length, 2, "j and k");
    assert.ok(src.includes("focusKey={i === cursor ? cursorMoves : 0}"));
    assert.ok(src.includes("if (active && focusKey > 0) openRef.current?.focus({ preventScroll: true });"));
    assert.ok(src.includes("<button ref={openRef} onClick={onOpen}"));
  });
});

// ---- 6. the calendar day moves on by itself -------------------------------------------------------------------

describe("pass 14 · 6: a shared local day that updates at midnight and on focus", () => {
  test("msUntilNextLocalMidnight", () => {
    assert.equal(msUntilNextLocalMidnight(new Date(2026, 11, 29, 23, 59, 59, 0)), 1000);
    assert.equal(msUntilNextLocalMidnight(new Date(2026, 11, 29, 0, 0, 0, 0)), 24 * 3600 * 1000);
  });

  test("TodayClock notifies on a day change only, and stops its timer when unwatched", () => {
    let now = new Date(2026, 11, 29, 23, 59, 0);
    const clock = new TodayClock(() => now);
    let heard = 0;
    const off = clock.subscribe(() => heard++);
    try {
      assert.equal(clock.get(), "2026-12-29");
      assert.equal(clock.check(), false);
      now = new Date(2026, 11, 30, 0, 0, 1);
      assert.equal(clock.check(), true);
      assert.equal(clock.get(), "2026-12-30");
      assert.equal(heard, 1);
    } finally {
      off(); // clears the midnight timer
    }
    now = new Date(2027, 0, 2);
    assert.equal(clock.get(), localYmd(now), "unwatched: read fresh");
  });

  test("Workspace, Deadlines and the board read today from the shared clock", () => {
    for (const f of ["components/Workspace.tsx", "components/Views.tsx", "components/Board.tsx"]) assert.ok(read(f).includes("useToday()"), f);
    assert.ok(read("components/ui.tsx").includes("useSyncExternalStore(todayClock.subscribe, todayClock.get, todayClock.get)"));
    assert.ok(read("lib/today.ts").includes('document.addEventListener("visibilitychange", this.check);'));
  });
});

// ---- 7. linear assignment grouping ---------------------------------------------------------------------------------

describe("pass 14 · 7: grouping by assignee is linear", () => {
  const TS = "2026-12-29T10:00:00.000Z";
  const task = (k: number, names: string[]) =>
    ({ id: `t${k}`, status: k % 3 ? "pending" : "completed", assignees: names.map((name) => ({ kind: "person", name })) }) as unknown as Pick<Task, "id" | "status" | "assignees"> & { createdAt?: string };

  test("tasks on one person: 4× the tasks cost ~4×, not 16× (bucket.includes made it quadratic)", () => {
    const small = Array.from({ length: 15_000 }, (_, k) => task(k, ["Ana"]));
    const big = Array.from({ length: 60_000 }, (_, k) => task(k, ["Ana"]));
    // Best of 5 like the other timing tests (3 flaked under full-suite load, ~32ms vs a 30ms
    // ceiling); the quadratic regression this guards costs seconds here, far above either bound.
    const t = pairBest(() => groupByAssignee(small), () => groupByAssignee(big), 5);
    assert.ok(t.big < 150 * SLACK, `${t.big.toFixed(0)}ms`);
    assert.ok(t.big < linearCeiling(t.small), `${t.small.toFixed(1)} → ${t.big.toFixed(1)}ms`);
    const ana = groupByAssignee(big).find((x) => x.key === "person")!.buckets[0];
    assert.equal(ana.open.length + ana.done.length, 60_000);
    void TS;
  });

  test("a task naming the same person twice is listed once in that bucket", () => {
    const g = groupByAssignee([task(1, ["Ana", "ana"]), task(2, ["Ana", "Bo"])]);
    const buckets = g.find((x) => x.key === "person")!.buckets;
    const ana = buckets.find((b) => b.name.toLowerCase() === "ana")!;
    assert.deepEqual(ana.open.map((t) => t.id), ["t1", "t2"]);
    assert.ok(buckets.find((b) => b.name === "Bo")!.open.some((t) => t.id === "t2"));
  });
});

// ---- 8. code formatting keeps the selection's backticks ------------------------------------------------------------

describe("pass 14 · 8: inline and fenced code delimiters are longer than the selection's backticks", () => {
  const fmt = (text: string, start = 0, end = text.length) => applyFormat("code", { text, start, end });
  const codeOf = (src: string) => {
    const b = parseMarkdown(src)[0];
    return b.t === "paragraph" ? b.c : b.t === "code" ? b.v : b;
  };

  for (const sel of ["a`b", "``x``y", "`tick", "end`", " pad ", "a ` b"]) {
    test(`inline ${JSON.stringify(sel)}: round-trips through the parser; selection is the text`, () => {
      const r = fmt(sel);
      assert.deepEqual(codeOf(r.text), [{ t: "code", v: sel }]);
      assert.equal(r.text.slice(r.start, r.end), sel);
    });
  }

  test("no backticks: unchanged (and toggling off still works)", () => {
    assert.deepEqual(fmt("ab"), { text: "`ab`", start: 1, end: 3 });
    assert.equal(fmt("`ab`").text, "ab");
    assert.equal(fmt("`` a`b ``").text, "a`b", "a selected span with padding unwraps to its content");
  });

  test("fenced: a ``` line inside the selection can't close the block", () => {
    const sel = "one\n```\ntwo";
    const r = fmt(sel);
    assert.ok(r.text.startsWith("````\n"));
    assert.equal(r.text.slice(r.start, r.end), sel);
    const blocks = parseMarkdown(r.text);
    assert.equal(blocks.length, 1);
    assert.equal((blocks[0] as { v?: string }).v ?? (blocks[0] as { code?: string }).code, sel);
  });
});
