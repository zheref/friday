// Regression tests for the M3 review, pass 13. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, test } from "node:test";

import { returnsToProject, searchSummary, stalePatch, TaskStore, WorkspaceEpoch } from "../src/lib/client-store.ts";
import { nextCopy } from "../src/lib/draft.ts";
import { INTERACTIVE_SELECTOR, isInteractive, paletteTabTarget } from "../src/lib/keys.ts";
import { isIsoTimestamp } from "../src/lib/limits.ts";
import { laterThan, MAX_TIMESTAMP_MS } from "../src/lib/storage/clock.ts";
import { StorageError, type Task } from "../src/lib/storage/types.ts";
import { tempStore } from "./helpers.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const TS = "2026-12-29T10:00:00.000Z";
const task = (o: Partial<Task>): Task =>
  ({ id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "T", body: "", status: "pending", priority: "medium", assignees: [], deadline: null, createdAt: TS, updatedAt: TS, ...o }) as Task;

// ---- 1. [P1] queued task writes never cross a replacement --------------------------------------------

describe("pass 13 · 1: task writes made before a workspace replacement are never sent after it", () => {
  test("reset drops pending patches: the restored task shows as restored, not with the old edit", () => {
    const store = new TaskStore();
    const t = task({ title: "old" });
    store.begin(t, { title: "queued edit" });
    assert.equal(store.view(t).title, "queued edit");
    store.reset();
    assert.equal(store.view(task({ title: "restored" })).title, "restored");
    assert.equal(store.isPending(t.id), false);
  });

  test("a write begun under an older generation is stale; patchTask checks before sending", () => {
    assert.equal(stalePatch(0, 1), true);
    assert.equal(stalePatch(2, 2), false);
    const src = read("components/Workspace.tsx");
    const fn = src.slice(src.indexOf("const patchTask = useCallback("), src.indexOf("const moveTask"));
    assert.ok(fn.indexOf("const gen = workspaceEpoch.generation;") < fn.indexOf("patchQueue.run("), "captured when the change is made");
    assert.ok(fn.indexOf("if (stalePatch(gen, workspaceEpoch.generation))") < fn.indexOf("await api.updateTask("), "checked before sending");
  });

  test("writes carry their workspace epoch; the server refuses one made for an older workspace", () => {
    assert.ok(read("lib/client.ts").includes('init.method !== "GET" && workspaceEpoch.current ? { "x-friday-epoch": workspaceEpoch.current }'));
  });
});

// ---- 2. [P1] an ordered epoch -----------------------------------------------------------------------------

describe("pass 13 · 2: late answers can never retire the newest workspace epoch", () => {
  test("see(new), see(old), see(new): the new epoch stays current; the old answer is rejected", () => {
    const e = new WorkspaceEpoch();
    let replaced = 0;
    e.subscribe(() => replaced++);
    assert.ok(e.see("200"));
    assert.equal(e.see("100"), false, "older: stale");
    assert.ok(e.see("200"), "still current");
    assert.equal(e.current, "200");
    assert.equal(replaced, 0);
  });

  test("a late OLD answer seen first doesn't make the new one look stale", () => {
    const e = new WorkspaceEpoch();
    assert.ok(e.see("100"));
    assert.ok(e.see("200")); // a replacement as far as this tab knows: reset, harmless
    assert.equal(e.generation, 1);
    assert.equal(e.see("100"), false);
    assert.ok(e.see("200"));
    assert.equal(e.generation, 1);
  });

  test("the server's epoch only increases: on imports, and a brand-new database starts later", async () => {
    const a = tempStore();
    const b = tempStore();
    after(() => (a.cleanup(), b.cleanup()));
    const e0 = Number(await a.store.workspaceEpoch());
    const snap = await a.store.exportWorkspace("x");
    let last = e0;
    for (let k = 0; k < 3; k++) {
      await a.store.importWorkspace(snap, { replace: true }); // fast: same millisecond is fine
      const e = Number(await a.store.workspaceEpoch());
      assert.ok(e > last, `${e} > ${last}`);
      last = e;
    }
    assert.ok(Number(await b.store.workspaceEpoch()) >= e0, "a fresh database is not older than one made before it");
  });
});

// ---- 3. public routes don't depend on storage ---------------------------------------------------------------

describe("pass 13 · 3: /health and /auth/* answer even when storage can't open", () => {
  const g = globalThis as { __fridayStorage?: unknown };
  const saved = { adapter: process.env.FRIDAY_STORAGE_ADAPTER, storage: g.__fridayStorage };
  after(() => {
    process.env.FRIDAY_STORAGE_ADAPTER = saved.adapter;
    g.__fridayStorage = saved.storage;
  });
  const req = (method: string, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/v1/x", { method, headers: { origin: "http://localhost", host: "localhost", ...headers } });

  test("storage construction throwing: a public route still runs; a private one still runs (no epoch)", async () => {
    const { handle } = await import("../src/lib/api.ts");
    delete g.__fridayStorage;
    process.env.FRIDAY_STORAGE_ADAPTER = "no-such-adapter"; // createStorage() throws synchronously
    const pub = await handle(async () => new Response("logged out", { status: 200 }), { public: true })(req("POST"), undefined as never);
    assert.equal(pub.status, 200);
    assert.equal(pub.headers.get("x-friday-epoch"), null);
    const priv = await handle(async () => new Response("ok"))(req("GET"), undefined as never);
    assert.equal(priv.status, 200);
    assert.equal(priv.headers.get("x-friday-epoch"), null);
    delete g.__fridayStorage;
  });

  test("with storage: the epoch is sent, and a write made for an older one is refused (409)", async () => {
    const { handle } = await import("../src/lib/api.ts");
    g.__fridayStorage = { workspaceEpoch: async () => "200" };
    let ran = 0;
    const route = handle(async () => (ran++, new Response("ok")));
    const r = await route(req("GET"), undefined as never);
    assert.equal(r.headers.get("x-friday-epoch"), "200");
    assert.equal((await route(req("PATCH", { "x-friday-epoch": "100" }), undefined as never)).status, 409);
    assert.equal(ran, 1, "the stale write never ran");
    assert.equal((await route(req("PATCH", { "x-friday-epoch": "200" }), undefined as never)).status, 200);
    assert.equal((await route(req("PATCH"), undefined as never)).status, 200, "CLI / agents send no epoch");
    assert.equal((await route(req("GET", { "x-friday-epoch": "100" }), undefined as never)).status, 200, "reads aren't refused");
    const pubRan = await handle(async () => new Response("h"), { public: true })(req("GET"), undefined as never);
    assert.equal(pubRan.headers.get("x-friday-epoch"), null, "public routes skip the lookup");
  });
});

// ---- 4. editors accept restored records -----------------------------------------------------------------------

describe("pass 13 · 4: open note and decision editors move to the restored copy", () => {
  const rec = (updatedAt: string, body = "x") => ({ id: "n1", updatedAt, body });
  test("nextCopy: newer as before; after a replacement, the next copy even if older", () => {
    const cur = rec("2026-12-29T12:00:00.000Z");
    assert.equal(nextCopy(cur, rec("2026-12-29T10:00:00.000Z"), false), null, "older: ignored normally");
    const restored = rec("2026-12-29T10:00:00.000Z", "restored");
    assert.equal(nextCopy(cur, restored, true), restored);
    assert.equal(nextCopy(cur, cur, true), null);
    assert.equal(nextCopy(cur, undefined, true), null);
  });
  test("Sections.tsx: the list on screen at the replacement is skipped; the next one is accepted", () => {
    const src = read("components/Sections.tsx");
    assert.ok(src.includes("workspaceEpoch.subscribe(() => setGeneration(workspaceEpoch.generation))"));
    assert.ok(src.includes("const replacedSince = listAtReplace.current !== null && list !== listAtReplace.current;"));
    assert.ok(src.includes("const next = nextCopy(cur, list.find((x) => x.id === cur.id), replacedSince);"));
  });
});

// ---- 5. back to the selected project reloads it ------------------------------------------------------------------

describe("pass 13 · 5: returning from a cross-project view to the same project reloads it", () => {
  test("returnsToProject", () => {
    assert.equal(returnsToProject({ view: "deadlines", p: "prj_a" }, { view: "project", p: "prj_a" }), true);
    assert.equal(returnsToProject({ view: "search", p: "prj_a" }, { view: "project", p: "prj_b" }), false, "selection effect loads B");
    assert.equal(returnsToProject({ view: "project", p: "prj_a" }, { view: "project", p: "prj_a" }), false);
    assert.equal(returnsToProject({ view: "search", p: null }, { view: "project", p: null }), false);
  });
  test("Workspace.tsx reloads the context on it", () => {
    assert.ok(read("components/Workspace.tsx").includes("if (returnsToProject(prev, { view, p: selectedId })) void loadCtx();"));
  });
});

// ---- 6. project loads in the index round ----------------------------------------------------------------------------

describe("pass 13 · 6: /projects loads are latest-only and count toward the search summary", () => {
  test("still loading → loading; failed → partial; ok → the index's own", () => {
    assert.equal(searchSummary("complete", "loading"), "loading");
    assert.equal(searchSummary("complete", "failed"), "partial");
    assert.equal(searchSummary("complete", "ok"), "complete");
    assert.equal(searchSummary("partial", "ok"), "partial");
  });
  test("Workspace.tsx applies only the latest /projects answer (list and status)", () => {
    const src = read("components/Workspace.tsx");
    const fn = src.slice(src.indexOf("const loadProjects = useCallback("), src.indexOf("}, [projectLoads]);"));
    assert.equal((fn.match(/if \(!projectLoads\.isCurrent\(load\)\) return false;/g) ?? []).length, 2, "success and failure");
    assert.ok(fn.indexOf("isCurrent(load)) return false;") < fn.indexOf("setProjects(list);"));
  });
});

// ---- 7. Enter on a focused control --------------------------------------------------------------------------------------

describe("pass 13 · 7: the list's Enter shortcut leaves focused controls alone", () => {
  const el = (match: boolean) => ({ closest: (sel: string) => (sel === INTERACTIVE_SELECTOR && match ? {} : null) });
  test("isInteractive: inside a control → true; elsewhere → false", () => {
    assert.equal(isInteractive(el(true) as unknown as EventTarget), true);
    assert.equal(isInteractive(el(false) as unknown as EventTarget), false);
    assert.equal(isInteractive(null), false);
    for (const s of ["button", "a[href]", "input", "select", "textarea", '[role="button"]', '[role="checkbox"]']) assert.ok(INTERACTIVE_SELECTOR.includes(s), s);
  });
  test("Workspace.tsx guards the Enter shortcut", () => {
    assert.ok(read("components/Workspace.tsx").includes("if (listMode && !isInteractive(e.target) && visibleTasks[cursor]) openTask(visibleTasks[cursor]);"));
  });
});

// ---- 8. the palette's Retry by keyboard ----------------------------------------------------------------------------------

describe("pass 13 · 8: the palette's Retry is reachable with Tab and activates with Enter", () => {
  test("paletteTabTarget cycles input ↔ Retry only while Retry is shown", () => {
    assert.equal(paletteTabTarget("input", true), "retry");
    assert.equal(paletteTabTarget("retry", true), "input");
    assert.equal(paletteTabTarget("input", false), "input");
  });
  test("CommandPalette.tsx: Tab moves focus; a focused Retry handles its own Enter", () => {
    const src = read("components/CommandPalette.tsx");
    assert.ok(src.includes('const next = paletteTabTarget(document.activeElement === retryRef.current ? "retry" : "input", !!retryRef.current);'));
    assert.ok(src.includes('if (e.target === retryRef.current && (e.key === "Enter" || e.key === " ")) return;'));
    assert.ok(src.indexOf("e.target === retryRef.current") < src.indexOf('} else if (e.key === "Enter") {'), "before the list's Enter");
    assert.ok(src.includes("<button ref={retryRef}"));
  });
});

// ---- 9. timestamps stay four-digit-year ISO ----------------------------------------------------------------------------

describe("pass 13 · 9: stamps never overflow past 9999-12-31T23:59:59.999Z", () => {
  test("advancing from the last valid instant is refused cleanly (409), never +010000", () => {
    const last = new Date(MAX_TIMESTAMP_MS).toISOString();
    assert.equal(last, "9999-12-31T23:59:59.999Z");
    assert.throws(() => laterThan(last), (e) => e instanceof StorageError && e.code === "conflict");
  });
  test("just below the ceiling still advances, to a valid stamp", () => {
    const s = laterThan("9999-12-31T23:59:59.998Z");
    assert.equal(s, "9999-12-31T23:59:59.999Z");
    assert.ok(isIsoTimestamp(s));
    assert.ok(laterThan(TS) > TS);
  });
});
