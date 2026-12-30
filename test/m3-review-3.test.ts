// Regression tests for the M3 review, pass 3. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  contextFailure,
  Generation,
  OverviewSaves,
  projectTaskList,
  statusCounts,
  TaskStore,
} from "../src/lib/client-store.ts";
import { confirmDraft, draftChanges, editDraft, newer, openDraft, rebaseDraft } from "../src/lib/draft.ts";
import { parseMarkdown } from "../src/lib/md-parse.ts";
import type { Note, Project, Task } from "../src/lib/storage/types.ts";
import { taskChanges } from "../src/lib/workspace-state.ts";
import { tempStore, type TempStore } from "./helpers.ts";
import { SLACK, linearCeiling } from "./timing.ts";

const V1 = "2026-12-29T10:00:00.000Z";
const V2 = "2026-12-29T10:00:00.001Z";
const V3 = "2026-12-29T10:00:00.002Z";
let n = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `tsk_z${String(++n).padStart(5, "0")}`,
  projectId: "prj_aaaa1111",
  title: `Task ${n}`,
  body: "",
  status: "pending",
  priority: "medium",
  deadline: null,
  assignees: [],
  tickets: [], category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [],
  createdAt: V1,
  updatedAt: V1,
  ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- 1. concurrent updates are atomic ------------------------------------------------------------

describe("pass 3 · 1: concurrent updates read, merge, stamp and write atomically", () => {
  let t: TempStore;
  beforeEach(() => {
    t = tempStore();
  });
  afterEach(() => t.cleanup());

  test("task: body PATCH ‖ status PATCH (30×) — both persist, versions strictly increase", async () => {
    const p = await t.store.createProject({ name: "P" });
    for (let i = 0; i < 30; i++) {
      const tk = await t.store.createTask({ projectId: p.id, title: `t${i}`, body: "orig" });
      const [a, b] = await Promise.all([t.store.updateTask(tk.id, { body: "edited" }), t.store.updateTask(tk.id, { status: "completed" })]);
      const after = (await t.store.getTask(tk.id))!;
      assert.deepEqual([after.body, after.status], ["edited", "completed"], `run ${i}: no lost update`);
      assert.notEqual(a!.updatedAt, b!.updatedAt, `run ${i}: distinct versions`);
      assert.ok(a!.updatedAt > tk.updatedAt && b!.updatedAt > a!.updatedAt);
      assert.equal(after.updatedAt, b!.updatedAt, "the last answer is the stored version");
    }
  });

  test("project, note and decision updates are atomic too", async () => {
    const p = await t.store.createProject({ name: "P", description: "d0" });
    const [p1, p2] = await Promise.all([t.store.updateProject(p.id, { description: "d1" }), t.store.updateProject(p.id, { name: "P2" })]);
    const pa = (await t.store.getProject(p.id))!;
    assert.deepEqual([pa.name, pa.description], ["P2", "d1"]);
    assert.ok(p2!.updatedAt > p1!.updatedAt);

    const note = await t.store.createNote({ projectId: p.id, title: "N", body: "b0" });
    await Promise.all([t.store.updateNote(note.id, { title: "N2" }), t.store.updateNote(note.id, { body: "b1" })]);
    const na = (await t.store.getNote(note.id))!;
    assert.deepEqual([na.title, na.body], ["N2", "b1"]);

    const dec = await t.store.createDecision({ projectId: p.id, title: "D", status: "proposed" });
    await Promise.all([t.store.updateDecision(dec.id, { context: "why" }), t.store.updateDecision(dec.id, { status: "accepted" })]);
    const da = (await t.store.getDecision(dec.id))!;
    assert.deepEqual([da.context, da.status], ["why", "accepted"]);
    assert.ok(da.decidedAt, "accepting still stamps decidedAt");
  });

  test("the client then accepts the authoritative GET (its version is newer than either answer)", async () => {
    const p = await t.store.createProject({ name: "P" });
    const tk = await t.store.createTask({ projectId: p.id, title: "x", body: "orig" });
    const store = new TaskStore();
    store.ingest([tk]);
    const sa = store.begin(tk, { body: "edited" });
    const sb = store.begin(tk, { status: "completed" });
    const [a, b] = await Promise.all([t.store.updateTask(tk.id, { body: "edited" }), t.store.updateTask(tk.id, { status: "completed" })]);
    store.succeed(tk.id, sa, a!);
    store.succeed(tk.id, sb, b!);
    store.ingest([(await t.store.getTask(tk.id))!]);
    assert.deepEqual([store.view(tk).body, store.view(tk).status], ["edited", "completed"]);
  });

  test("a missing record still answers null, inside the transaction", async () => {
    assert.equal(await t.store.updateTask("tsk_missing0", { body: "x" }), null);
    assert.equal(await t.store.updateNote("note_missing0", { body: "x" }), null);
  });
});

// ---- 2. edits made while a save is in flight --------------------------------------------------------

describe("pass 3 · 2: a successful save keeps edits made while it was in flight", () => {
  test("old → edit 'new' → Save → change back to 'old' → PATCH succeeds: the draft stays 'old', still dirty", () => {
    const t0 = task({ body: "old" });
    let d = editDraft(openDraft(t0), { body: "new" });
    const sent = { ...d.revs };
    assert.deepEqual(taskChanges(d), { body: "new" });
    d = editDraft(d, { body: "old" }); // the user's correction, before the PATCH returns
    const saved = { ...t0, body: "new", updatedAt: V2 };
    d = rebaseDraft(d, saved); // the confirmed copy arrives
    d = confirmDraft(d, sent); // the save of revision 1 succeeded
    assert.equal(d.value.body, "old", "the correction is not overwritten");
    assert.deepEqual(taskChanges(d), { body: "old" }, "Save stays enabled and would send it");
  });

  test("…and in either order of confirmation and the new copy arriving", () => {
    const t0 = task({ body: "old" });
    let d = editDraft(openDraft(t0), { body: "new" });
    const sent = { ...d.revs };
    d = editDraft(d, { body: "old" });
    d = confirmDraft(d, sent);
    d = rebaseDraft(d, { ...t0, body: "new", updatedAt: V2 });
    assert.equal(d.value.body, "old");
  });

  test("a field not edited again becomes untouched (follows later server copies)", () => {
    const t0 = task({ body: "old", title: "a" });
    let d = editDraft(openDraft(t0), { body: "new" });
    const sent = { ...d.revs };
    d = editDraft(d, { title: "b" }); // a different field, edited during the save
    d = rebaseDraft(d, { ...t0, body: "new", updatedAt: V2 });
    d = confirmDraft(d, sent);
    assert.deepEqual(taskChanges(d), { title: "b" });
    d = rebaseDraft(d, { ...t0, body: "agent", title: "a", updatedAt: V3 });
    assert.deepEqual([d.value.body, d.value.title], ["agent", "b"]);
  });
});

// ---- 3. navigation generations -----------------------------------------------------------------------

describe("pass 3 · 3: a delayed search lookup can't override a newer navigation", () => {
  test("pick a note in A (GET pending) → open a task in B → the note GET resolves: ignored", () => {
    const nav = new Generation();
    const noteLookup = nav.next(); // the pick
    nav.next(); // nav({ p: B, task: T })
    assert.ok(!nav.isCurrent(noteLookup));
  });

  test("with no navigation in between the lookup proceeds; a second pick supersedes the first", () => {
    const nav = new Generation();
    const first = nav.next();
    assert.ok(nav.isCurrent(first));
    const second = nav.next();
    assert.ok(!nav.isCurrent(first) && nav.isCurrent(second));
  });
});

// ---- 4. newer note/decision copies reach an open editor ---------------------------------------------

describe("pass 3 · 4: an open note editor follows newer copies of untouched fields", () => {
  const v1: Note = { id: "note_aaaa0001", projectId: "prj_aaaa1111", title: "Plan", body: "v1", createdAt: V1, updatedAt: V1 };
  const v2: Note = { ...v1, body: "v2 (agent)", updatedAt: V2 };
  const form = (x: Note) => ({ title: x.title, body: x.body });

  test("opening with a fetched v1 while the context has v2 opens v2", () => {
    assert.equal(newer(v1, v2), v2);
    assert.equal(newer(v2, v1), v2);
    assert.equal(newer(v1, undefined), v1);
  });

  test("v1 open → context refreshes to v2 → the body shows v2; the user's title edit survives", () => {
    let d = editDraft(openDraft(form(v1)), { title: "Plan (mine)" });
    d = rebaseDraft(d, form(v2));
    assert.deepEqual(d.value, { title: "Plan (mine)", body: "v2 (agent)" });
    assert.deepEqual(draftChanges(d, ["title", "body"]), { title: "Plan (mine)" }, "the stale body is never sent");
  });
});

// ---- 5 & 6. overview editor baseline; failed saves keep the text ---------------------------------------

describe("pass 3 · 5: leaving an untouched overview editor never overwrites a newer one", () => {
  test("open 'old' → refresh brings 'new from agent' → blur without typing: nothing saved", () => {
    let d = openDraft({ text: "old" });
    d = rebaseDraft(d, { text: "new from agent" });
    assert.equal(d.value.text, "new from agent", "the editor shows the newer text");
    assert.deepEqual(draftChanges(d, ["text"]), {}, "and commits nothing");
  });

  test("typed, then the server advanced: the typed text is what's saved", () => {
    let d = editDraft(openDraft({ text: "old" }), { text: "old + mine" });
    d = rebaseDraft(d, { text: "new from agent" });
    assert.deepEqual(draftChanges(d, ["text"]), { text: "old + mine" });
  });
});

const project = (description: string, updatedAt = V1) =>
  ({ id: "prj_aaaa1111", name: "A", description, status: "active", metadata: {}, createdAt: V1, updatedAt }) as Project;

describe("pass 3 · 6: a failed overview save keeps the queued text", () => {
  function harness(failFirst = true) {
    const sent: string[] = [];
    const errors: string[] = [];
    let release: (() => void)[] = [];
    let calls = 0;
    const saves = new OverviewSaves(
      (_id, v) =>
        new Promise<Project>((res, rej) => {
          sent.push(v);
          const fail = failFirst && ++calls === 1;
          release.push(() => (fail ? rej(new Error("503")) : res(project(v, V2))));
        }),
      (id) => errors.push(id),
    );
    const answer = async () => {
      const r = release;
      release = [];
      r.forEach((f) => f());
      for (let k = 0; k < 5; k++) await tick();
    };
    return { saves, sent, errors, answer };
  }

  test("tick pending → typed text queued → the first request fails: the text is kept", async () => {
    const h = harness();
    const loaded = project("old");
    void h.saves.push(loaded, "tick", "toggle");
    void h.saves.push(loaded, "tick + new text", "edit");
    await h.answer();
    assert.deepEqual(h.sent, ["tick"], "the queued text was not sent on top of a failure");
    assert.equal(h.saves.shown(loaded), "old", "the server's text is shown again");
    assert.equal(h.saves.failedDraft(loaded.id), "tick + new text", "but the user's text is recoverable");
    assert.deepEqual(h.errors, [loaded.id]);
  });

  test("Retry sends the kept text; Discard forgets it", async () => {
    const h = harness();
    const loaded = project("old");
    void h.saves.push(loaded, "tick + new text", "edit");
    await h.answer();
    void h.saves.retry(loaded);
    assert.equal(h.saves.failedDraft(loaded.id), null);
    await h.answer();
    assert.deepEqual(h.sent, ["tick + new text", "tick + new text"]);
    assert.equal(h.saves.shown(loaded), "tick + new text");

    const h2 = harness();
    void h2.saves.push(loaded, "x", "edit");
    await h2.answer();
    h2.saves.discard(loaded.id);
    assert.equal(h2.saves.failedDraft(loaded.id), null);
  });

  test("a later tick doesn't silently drop the kept text", async () => {
    const h = harness();
    const loaded = project("old");
    void h.saves.push(loaded, "mine", "edit");
    await h.answer();
    void h.saves.push(loaded, "old ticked", "toggle");
    await h.answer();
    assert.equal(h.saves.failedDraft(loaded.id), "mine");
  });
});

// ---- 7. failed refreshes keep the context ---------------------------------------------------------------

describe("pass 3 · 7: a failed background refresh keeps the loaded project (and open editors)", () => {
  test("503 / offline are transient (keep); only 404 drops the project", () => {
    assert.equal(contextFailure({ status: 503 }), "transient");
    assert.equal(contextFailure(new TypeError("Failed to fetch")), "transient");
    assert.equal(contextFailure(null), "transient");
    assert.equal(contextFailure({ status: 404 }), "gone");
  });
});

// ---- 8 & 9. membership and counters ----------------------------------------------------------------------

describe("pass 3 · 8: a task moved to another project leaves the old project's list", () => {
  test("an agent moves T from A to B; the index brings the newer copy: A no longer lists T", () => {
    const store = new TaskStore();
    const t = task({ projectId: "prj_aaaa1111" });
    const other = task({ projectId: "prj_aaaa1111" });
    const ctxTasks = [t, other]; // A's context, loaded before the move
    store.ingest(ctxTasks);
    store.ingest([{ ...t, projectId: "prj_bbbb2222", updatedAt: V2 }]); // the index refresh
    assert.deepEqual(projectTaskList(ctxTasks, "prj_aaaa1111", store.view).map((x) => x.id), [other.id]);
  });
});

describe("pass 3 · 9: the project header counts follow task changes", () => {
  test("completing the only task: to do 1 → 0, done 0 → 1 (optimistic and confirmed)", () => {
    const store = new TaskStore();
    const t = task({ status: "pending" });
    store.ingest([t]);
    const list = () => projectTaskList([t], t.projectId, store.view);
    assert.deepEqual([statusCounts(list()).pending, statusCounts(list()).completed], [1, 0]);
    const seq = store.begin(t, { status: "completed" });
    assert.deepEqual([statusCounts(list()).pending, statusCounts(list()).completed], [0, 1], "at once");
    store.succeed(t.id, seq, { ...t, status: "completed", updatedAt: V2 });
    assert.deepEqual([statusCounts(list()).pending, statusCounts(list()).completed], [0, 1], "after the save");
    assert.equal(statusCounts([]).testing, 0);
  });
});

// ---- 10. linear fence parsing ------------------------------------------------------------------------------

describe("pass 3 · 10: code-fence parsing is linear", () => {
  const time = (src: string) => {
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      parseMarkdown(src);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };

  test("an unmatched fence-like line: doubling the length doesn't quadruple the time", () => {
    for (const shape of [(m: number) => "~~~" + " ".repeat(m) + "`", (m: number) => "```" + "a ".repeat(m / 2) + "`", (m: number) => "~~~ " + "a\t".repeat(m / 2) + "`"]) {
      const small = time(shape(32_000));
      const big = time(shape(128_000));
      // Quadratic: 16× (the review measured 1.5 s at 64k). Linear: ~4×; allow noise.
      assert.ok(big < 100 * SLACK, `${big.toFixed(1)}ms for 128k chars`);
      assert.ok(big < linearCeiling(small), `${small.toFixed(1)}ms → ${big.toFixed(1)}ms`);
    }
  });

  test("fences still parse the same", () => {
    const code = (src: string) => parseMarkdown(src)[0];
    assert.deepEqual(code("```ts extra\nlet a\n```"), { t: "code", lang: "ts", v: "let a" });
    assert.deepEqual(code("~~~\nx\n~~~"), { t: "code", lang: "", v: "x" });
    assert.deepEqual(code("   ````py\n  y\n````"), { t: "code", lang: "py", v: "y" });
    assert.equal(code("``` a`b\nx").t, "paragraph", "a backtick in the info string: not a fence");
    assert.notEqual(code("    ```\nx").t, "code", "4 spaces: not a fence");
    assert.equal(code("``\nx").t, "paragraph", "two marks: not a fence");
  });
});
