// Regression tests for the M4 Codex review, pass 1 (the two P1s; the rest is in docs/BACKLOG.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";

import * as exportRoute from "../src/app/api/v1/export/route.ts";
import { bundleQuery } from "../src/lib/bundle-select.ts";
import { WorkspaceEpoch } from "../src/lib/client-store.ts";
import { tempStore, type TempStore } from "./helpers.ts";

const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

describe("M4 pass 1 · P1 1: the bundle exports exactly the projects picked", () => {
  let t: TempStore;
  let saved: unknown;
  const g = globalThis as { __fridayStorage?: unknown };
  beforeEach(() => {
    t = tempStore();
    saved = g.__fridayStorage;
    g.__fridayStorage = t.store;
  });
  afterEach(() => {
    g.__fridayStorage = saved;
    t.cleanup();
  });

  test("every sidebar project ticked still sends their ids — never the server's 'all'", () => {
    assert.deepEqual(bundleQuery(["prj_a", "prj_b"]), { search: "projectIds=prj_a,prj_b" });
    assert.deepEqual(bundleQuery(["prj_only"]), { search: "projectIds=prj_only" });
  });

  test("a project created after the sidebar loaded (an agent, another tab) stays out of the bundle", async () => {
    const a = await t.store.createProject({ name: "Seen A" });
    const b = await t.store.createProject({ name: "Seen B" });
    const sidebar = [a.id, b.id]; // everything the picker listed, all ticked
    await t.store.createProject({ name: "Created by an agent meanwhile" });
    const res = await (exportRoute.GET as (r: Request, c: { params: Promise<object> }) => Promise<Response>)(
      new Request(`http://127.0.0.1/api/v1/export?${bundleQuery(sidebar).search}`),
      { params: Promise.resolve({}) },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-friday-bundle-projects"), "2");
    const md = await res.text();
    assert.ok(md.includes("Project: Seen A") && md.includes("Project: Seen B"));
    assert.doesNotMatch(md, /Created by an agent meanwhile/);
  });

  test("the dialog copies and downloads with the picked ids only", () => {
    const src = read("components/BundleDialog.tsx");
    assert.match(src, /api\.exportBundle\(ids\)/);
    assert.doesNotMatch(src, /exportBundle\(null\)|q\.all/);
    assert.match(src, /href=\{`\/api\/v1\/export\?\$\{q\.search\}&download`\}/);
  });
});

describe("M4 pass 1 · P1 2: queued uploads stay bound to the workspace they were queued in", () => {
  test("stillCurrent: false after a replacement (even once it settles), and while one is loading", () => {
    const e = new WorkspaceEpoch();
    e.see("100");
    const gen = e.generation;
    assert.equal(e.stillCurrent(gen), true);
    e.see("200"); // restored from a backup: the restored workspace is loading
    assert.equal(e.stale, true);
    assert.equal(e.stillCurrent(gen), false, "queued before the restore → refused");
    assert.equal(e.stillCurrent(e.generation), false, "queued after it, but before it loaded → refused");
    e.settle(e.generation);
    assert.equal(e.stillCurrent(gen), false, "settling never revives work from before the restore");
    assert.equal(e.stillCurrent(e.generation), true, "files dropped into the restored workspace upload");
  });

  test("the queue captures the generation at enqueue and checks it before each send", () => {
    const src = read("components/Attachments.tsx");
    const add = src.slice(src.indexOf("const add = useCallback("), src.indexOf("return { items, add, dismiss, limits };"));
    const captured = add.indexOf("const gen = workspaceEpoch.generation;");
    const loop = add.indexOf("for (const raw of files)");
    assert.ok(captured > 0 && captured < loop, "captured once, when the files are queued");
    const queued = add.slice(add.indexOf("chain.current = chain.current.then(async () => {"));
    const check = queued.indexOf("if (!workspaceEpoch.stillCurrent(gen)) {");
    assert.ok(check > 0 && check < queued.indexOf("uploadWithProgress("), "checked before sending each file");
    assert.match(queued.slice(check, queued.indexOf("uploadWithProgress(")), /state: "error", error: QUEUED_ACROSS_RESTORE[^]*return;/);
  });
});
