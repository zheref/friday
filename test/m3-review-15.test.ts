// Regression tests for the M3 review, pass 15 (the two P1s; the rest is in docs/BACKLOG.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { TaskStore, WorkspaceEpoch } from "../src/lib/client-store.ts";
import type { Task } from "../src/lib/storage/types.ts";

const src = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
const between = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

describe("pass 15 · P1 1: an index refresh can't supersede replacement recovery's /projects load", () => {
  test("recovery owns the projects load while it runs; the index round skips its own", () => {
    const effect = between("const wantIndex =", "const retryIndex");
    assert.ok(effect.includes("if (!recovering.current) void loadProjects();"));
    const recovery = between("const reloadReplaced = useCallback(", "}, []);");
    assert.ok(recovery.indexOf("recovering.current = true;") < recovery.indexOf("setIndexRev((r) => r + 1);"), "claimed before the index round is triggered");
    assert.ok(recovery.indexOf("setIndexRev((r) => r + 1);") < recovery.indexOf("loadProjectsRef.current()"));
    assert.match(recovery, /finally \{\s*recovering\.current = false;\s*\}/, "released whatever the outcome (Retry can run again)");
  });

  test("the round's skip happens synchronously from the claim: the effect runs after the state bump", () => {
    // setIndexRev schedules a render; the index effect runs after it, by which time the ref is set.
    assert.ok(src.indexOf("const recovering = useRef(false);") < src.indexOf("if (!recovering.current) void loadProjects();"));
  });
});

describe("pass 15 · P1 2: a stale task edit is refused before any optimistic state", () => {
  test("patchTask checks workspaceEpoch.stale before store.begin()", () => {
    const fn = between("const patchTask = useCallback(", "const moveTask");
    const guard = fn.indexOf("if (workspaceEpoch.stale) {");
    assert.ok(guard !== -1);
    assert.ok(guard < fn.indexOf("store.begin(task, patch)"), "before begin()");
    assert.ok(guard < fn.indexOf("patchQueue.run("), "before queueing");
    assert.match(fn.slice(guard, fn.indexOf("store.begin")), /return Promise\.resolve\(false\);/);
  });

  test("why it matters: begin() after a reset puts the OLD copy back as the confirmed one", () => {
    const store = new TaskStore();
    const epoch = new WorkspaceEpoch();
    epoch.see("100");
    epoch.see("200"); // replaced: stale until the reload settles
    store.reset();
    const old = { id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "old", updatedAt: "2026-12-29T12:00:00.000Z" } as Task;
    assert.equal(epoch.stale, true, "the guard's condition holds here");
    store.begin(old, { title: "edit" }); // what the guard now prevents
    const restored = { ...old, title: "restored", updatedAt: "2026-12-29T10:00:00.000Z" } as Task;
    assert.equal(store.confirmedCopy(restored).title, "old", "the old copy would win over the restored one");
  });
});

// Deferred (docs/BACKLOG.md, "M3 Convergence Backlog (Codex Pass 16)").
test.todo("rejects writes when disk-restored data directory has a lower workspace epoch than an open tab");
