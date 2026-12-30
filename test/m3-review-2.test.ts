// Regression tests for the M3 review, pass 2. Each suite replays a scenario the review
// reproduced, against the same pure state the workspace runs (lib/client-store.ts etc.).
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  EMPTY_INDEX_STATE,
  type IndexState,
  indexHint,
  OverviewSaves,
  ProjectLoads,
  settlePart,
  startRound,
  summarize,
  TaskStore,
} from "../src/lib/client-store.ts";
import { deadlineBucket, deadlineDay, matchesDue } from "../src/lib/dates.ts";
import { MAX_INLINES, parseMarkdown, type Inline } from "../src/lib/md-parse.ts";
import { renderMarkdown } from "../src/lib/md-render.ts";
import { laterThan } from "../src/lib/storage/clock.ts";
import type { Decision, Note, Project, Task } from "../src/lib/storage/types.ts";
import { confirmDraft, type Draft, draftChanges, editDraft, openDraft, rebaseDraft } from "../src/lib/draft.ts";
import { resolveDeepLink, taskChanges } from "../src/lib/workspace-state.ts";

const V1 = "2026-12-29T10:00:00.000Z";
const V2 = "2026-12-29T10:00:00.001Z";
const V3 = "2026-12-29T10:00:00.002Z";
let n = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `tsk_q${String(++n).padStart(5, "0")}`,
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

/**
 * The task panel, as TaskPanel.tsx runs it: `task` is the store's newest SERVER copy, the draft
 * (draft.ts) rebases when that copy changes, Save sends taskChanges() through the optimistic
 * path and, on success, confirms the revisions it sent.
 */
function panel(store: TaskStore, raw: Task) {
  let task = store.confirmedCopy(raw);
  let d: Draft<Task> = openDraft(task);
  const sync = () => {
    const next = store.confirmedCopy(raw);
    if (next !== task) d = rebaseDraft(d, next);
    task = next;
  };
  return {
    edit: (patch: Partial<Task>) => (d = editDraft(d, patch)),
    /** Start a save; resolve it later with the server's answer. */
    save() {
      const edits = taskChanges(d);
      const sent = { ...d.revs };
      const seq = store.begin(task, edits);
      sync();
      return {
        edits,
        fail: () => (store.fail(raw.id, seq), sync()),
        succeed: (saved: Task) => (store.succeed(raw.id, seq, saved), sync(), (d = confirmDraft(d, sent))),
      };
    },
    get draft() {
      return d.value;
    },
    get dirty() {
      return Object.keys(taskChanges(d)).length > 0;
    },
    get shown() {
      return store.view(task);
    },
  };
}

// ---- 1. failed save keeps the draft ---------------------------------------------------------------

describe("pass 2 · 1: a failed task save keeps the user's draft", () => {
  test("old → edit 'new changes' → Save → PATCH fails: the draft and Save survive", () => {
    const store = new TaskStore();
    const t = task({ body: "old" });
    store.ingest([t]);
    const p = panel(store, t);
    p.edit({ body: "new changes" });
    const s = p.save();
    assert.deepEqual(s.edits, { body: "new changes" });
    assert.equal(p.shown.body, "new changes", "shown optimistically while saving");
    assert.equal(p.draft.body, "new changes");
    s.fail();
    assert.equal(p.shown.body, "old", "the list rolls back");
    assert.equal(p.draft.body, "new changes", "the draft does NOT");
    assert.ok(p.dirty, "Save stays enabled for a retry");
  });

  test("the retry succeeds: the draft is clean and matches the server", () => {
    const store = new TaskStore();
    const t = task({ body: "old" });
    store.ingest([t]);
    const p = panel(store, t);
    p.edit({ body: "new changes" });
    p.save().fail();
    p.save().succeed({ ...t, body: "new changes", updatedAt: V2 });
    assert.equal(p.draft.body, "new changes");
    assert.ok(!p.dirty);
  });

  test("an agent's edit to another field while the save is failing still comes through", () => {
    const store = new TaskStore();
    const t = task({ body: "old", title: "t" });
    store.ingest([t]);
    const p = panel(store, t);
    p.edit({ body: "mine" });
    const s = p.save();
    store.ingest([{ ...t, title: "renamed by agent", updatedAt: V2 }]);
    s.fail();
    assert.deepEqual([p.draft.title, p.draft.body], ["renamed by agent", "mine"]);
  });
});

// ---- 2. a failed index refresh never confirms an optimistic change -----------------------------

describe("pass 2 · 2: a failed index refresh can't confirm an optimistic change", () => {
  test("todo → optimistic blocked → /tasks refresh fails → PATCH fails: back to todo", () => {
    const store = new TaskStore();
    const t = task({ status: "pending" });
    let ix: IndexState = settlePart(startRound(EMPTY_INDEX_STATE, 1), 1, "tasks", { ok: true, value: [t] });
    store.ingest(ix.data.tasks as Task[]);

    const seq = store.begin(t, { status: "reviewing" });
    ix = startRound(ix, 2);
    ix = settlePart(ix, 2, "tasks", { ok: false }); // keeps the previous (server) array
    // The retained list holds the raw SERVER copies, never the optimistic ones…
    assert.equal((ix.data.tasks as Task[])[0].status, "pending");
    // …and nothing from a failed part is fed back to the store as server data.
    store.fail(t.id, seq);
    assert.equal(store.view((ix.data.tasks as Task[])[0]).status, "pending");
  });

  test("re-ingesting a copy of the same version never replaces the confirmed one", () => {
    const store = new TaskStore();
    const t = task({ status: "pending" });
    store.ingest([t]);
    assert.equal(store.ingest([{ ...t, status: "reviewing" }]), false, "same updatedAt: not newer");
    assert.equal(store.confirmedCopy(t).status, "pending");
  });
});

// ---- 3. late GETs can't undo confirmed saves ------------------------------------------------------

describe("pass 2 · 3: a late GET can't overwrite a confirmed save", () => {
  test("GET captures todo → PATCH to done succeeds → that GET lands: still done", () => {
    const store = new TaskStore();
    const t = task({ status: "pending" });
    store.ingest([t]);
    const snapshot = [{ ...t }]; // the index round started before the PATCH
    const seq = store.begin(t, { status: "completed" });
    store.succeed(t.id, seq, { ...t, status: "completed", updatedAt: V2 });
    assert.ok(!store.isPending(t.id), "the pending ledger is gone…");
    store.ingest(snapshot); // the delayed /tasks (or project context) answer
    assert.equal(store.view(snapshot[0]).status, "completed", "…but the confirmed version still wins");
  });

  test("a newer server copy (an agent's later edit) still replaces it", () => {
    const store = new TaskStore();
    const t = task({ status: "pending" });
    store.ingest([t]);
    store.succeed(t.id, store.begin(t, { status: "completed" }), { ...t, status: "completed", updatedAt: V2 });
    store.ingest([{ ...t, status: "reviewing", updatedAt: V3 }]);
    assert.equal(store.view(t).status, "reviewing");
  });

  test("storage versions always increase, even within one millisecond or a clock step back", () => {
    const at = new Date(V2);
    assert.equal(laterThan(V1, at), V2);
    assert.equal(laterThan(V2, at), V3, "same millisecond: +1ms");
    assert.equal(laterThan(V3, new Date(V1)), "2026-12-29T10:00:00.003Z", "clock went back: still later");
    assert.equal(laterThan(null, at), V2);
  });
});

// ---- 4. stale project callbacks -------------------------------------------------------------------

describe("pass 2 · 4: an old project's callback can't replace the selected project", () => {
  test("save A's overview → go to B → A's save refreshes: it loads B, not A", () => {
    let selected = "prj_aaaa1111";
    const loads = new ProjectLoads(() => selected);
    // The refresh closure was created while A was selected…
    const refreshFromA = () => loads.start();
    selected = "prj_bbbb2222";
    // …but runs after the switch: it reads the selection NOW.
    const ticket = refreshFromA();
    assert.equal(ticket.projectId, "prj_bbbb2222");
    assert.ok(loads.accept(ticket));
  });

  test("a load for A answering after the switch to B is dropped, even if it is the newest", () => {
    let selected = "prj_aaaa1111";
    const loads = new ProjectLoads(() => selected);
    const forA = loads.start();
    selected = "prj_bbbb2222";
    assert.ok(!loads.accept(forA));
  });
});

// ---- 5. same-project search jumps open the current record ----------------------------------------

describe("pass 2 · 5: a search jump opens the fetched record, even in the same project", () => {
  const stale: Note = { id: "note_aaaa0001", projectId: "prj_aaaa1111", title: "Plan", body: "v1", createdAt: V1, updatedAt: V1 };
  const fetched: Note = { ...stale, body: "v2 (agent)", updatedAt: V2 };

  test("a note new to the loaded context opens (it is not 'missing')", () => {
    const brandNew: Note = { ...fetched, id: "note_aaaa0002" };
    const link = { kind: "note" as const, item: brandNew, projectId: brandNew.projectId };
    assert.equal(resolveDeepLink(link, "prj_aaaa1111", "note"), brandNew);
  });

  test("an existing note opens as FETCHED (the agent's version), not the context's copy", () => {
    const link = { kind: "note" as const, item: fetched, projectId: fetched.projectId };
    assert.equal(resolveDeepLink<Note>(link, "prj_aaaa1111", "note")?.body, "v2 (agent)");
  });

  test("saving sends only the edited fields, so an agent's change to the other survives", () => {
    const form = { title: fetched.title, body: fetched.body };
    assert.deepEqual(draftChanges(editDraft(openDraft(form), { title: "Plan (renamed)" }), ["title", "body"]), { title: "Plan (renamed)" });
    const d = { title: "D", status: "proposed", context: "c", decision: "x", consequences: "" } as Pick<Decision, "title" | "status" | "context" | "decision" | "consequences">;
    const keys = Object.keys(d) as (keyof typeof d)[];
    assert.deepEqual(draftChanges(editDraft(openDraft(d), { status: "accepted" }), keys), { status: "accepted" });
    assert.deepEqual(draftChanges(openDraft(d), keys), {});
  });
});

// ---- 6 & 7. overview: edits in progress, and remounts -----------------------------------------------

const project = (description: string, updatedAt = V1) =>
  ({ id: "prj_aaaa1111", name: "A", description, status: "active", metadata: {}, createdAt: V1, updatedAt }) as Project;

function overviewHarness() {
  const sent: string[] = [];
  let release: (() => void)[] = [];
  let ver = 0;
  const saves = new OverviewSaves(
    (_id, v) =>
      new Promise<Project>((res) => {
        sent.push(v);
        release.push(() => res(project(v, `2026-12-29T11:00:00.${String(++ver).padStart(3, "0")}Z`)));
      }),
    () => {},
  );
  const answer = async () => {
    const r = release;
    release = [];
    r.forEach((f) => f());
    for (let k = 0; k < 5; k++) await tick();
  };
  return { saves, sent, answer };
}

describe("pass 2 · 6: an overview refresh can't erase edits in progress", () => {
  test("tick → save succeeds → open Edit and type → the delayed refresh lands: the text survives", async () => {
    const h = overviewHarness();
    const loaded = project("- [ ] a");
    void h.saves.push(loaded, "- [x] a", "toggle");
    await h.answer();
    let ed = openDraft({ text: h.saves.shown(loaded) });
    ed = editDraft(ed, { text: "- [x] a\n\nnew notes being written" });
    // The refresh arrives: the project as loaded changes, and with it what's shown…
    const refreshed = project("- [x] a", "2026-12-29T11:00:00.001Z");
    assert.equal(h.saves.shown(refreshed), "- [x] a");
    ed = rebaseDraft(ed, { text: h.saves.shown(refreshed) });
    // …but a touched draft keeps the user's text, and committing saves it.
    assert.equal(ed.value.text, "- [x] a\n\nnew notes being written");
    assert.deepEqual(draftChanges(ed, ["text"]), { text: "- [x] a\n\nnew notes being written" });
  });

  test("committing an unchanged editor saves nothing", () => {
    assert.deepEqual(draftChanges(openDraft({ text: "same" }), ["text"]), {});
  });
});

describe("pass 2 · 7: overview saves survive the overview remounting", () => {
  test("tick A → leave the view → come back before the refresh → tick B: saves serialize, B carries A", async () => {
    const h = overviewHarness();
    const loaded = project("- [ ] A\n- [ ] B"); // the stale context the remounted view gets
    void h.saves.push(loaded, "- [x] A\n- [ ] B", "toggle"); // first mount; in flight
    // Unmount + remount: the new component reads what to show from the workspace-level store.
    const shownAfterRemount = h.saves.shown(loaded);
    assert.equal(shownAfterRemount, "- [x] A\n- [ ] B", "not the stale context");
    void h.saves.push(loaded, shownAfterRemount.replace("- [ ] B", "- [x] B"), "toggle");
    assert.deepEqual(h.sent, ["- [x] A\n- [ ] B"], "the second waits for the first");
    await h.answer();
    await h.answer();
    assert.deepEqual(h.sent, ["- [x] A\n- [ ] B", "- [x] A\n- [x] B"], "the second write keeps the first tick");
    assert.equal(h.saves.shown(loaded), "- [x] A\n- [x] B");
  });
});

// ---- 8. Markdown render crash -------------------------------------------------------------------------

function countInlines(nodes: Inline[]): number {
  return nodes.reduce((sum, x) => sum + 1 + ("c" in x ? countInlines(x.c) : 0), 0);
}

describe("pass 2 · 8: valid Markdown can't crash rendering", () => {
  test('"a\\n" × 90,000 renders (it threw RangeError: Maximum call stack size exceeded)', () => {
    const src = "a\n".repeat(90_000);
    const blocks = parseMarkdown(src);
    const inl = blocks.reduce((s, b) => s + ("c" in b && Array.isArray(b.c) && b.t !== "quote" ? countInlines(b.c as Inline[]) : 0), 0);
    assert.ok(inl <= MAX_INLINES * 2, `${inl} inline nodes`);
    const html = renderToStaticMarkup(createElement("div", null, renderMarkdown(src)));
    assert.ok(html.length > 0);
    assert.ok(html.includes("a"), "the text is still there (past the budget as plain text)");
  });

  test("the inline budget is per document, and small documents are unaffected", () => {
    renderToStaticMarkup(createElement("div", null, renderMarkdown("x\n".repeat(90_000))));
    const html = renderToStaticMarkup(createElement("div", null, renderMarkdown("a  \nb **c**")));
    assert.equal(html, "<div><p>a<br/>b <strong>c</strong></p></div>");
  });

  test("wide lists and tables render without spreading huge argument lists", () => {
    const list = "- x\n".repeat(9_000);
    assert.ok(renderToStaticMarkup(createElement("div", null, renderMarkdown(list))).includes("<li>x</li>"));
    const table = `| a |\n|---|\n${"| 1 |\n".repeat(9_000)}`;
    assert.ok(renderToStaticMarkup(createElement("div", null, renderMarkdown(table))).includes("<td>1</td>"));
  });
});

// ---- 9. offsetless datetimes -------------------------------------------------------------------------

describe("pass 2 · 9: an offsetless datetime falls on its written date, on every machine", () => {
  const floating = "2026-12-30T02:00:00";

  test("the same day whatever the viewer's or the machine's timezone", () => {
    const saved = process.env.TZ;
    try {
      for (const machine of ["UTC", "America/Bogota", "Asia/Tokyo"]) {
        process.env.TZ = machine;
        assert.equal(deadlineDay(floating), "2026-12-30", `machine ${machine}`);
        for (const viewer of ["UTC", "America/Bogota", "Pacific/Kiritimati"]) assert.equal(deadlineDay(floating, viewer), "2026-12-30");
        assert.ok(!matchesDue(floating, "today", "2026-12-29", "America/Bogota"), `machine ${machine}: not Dec 29`);
        assert.ok(matchesDue(floating, "today", "2026-12-30", "UTC"));
        // An offset-bearing instant still converts to the viewer's zone.
        assert.equal(deadlineDay("2026-12-30T02:00:00Z", "America/Bogota"), "2026-12-29");
        assert.equal(deadlineDay("2026-12-29T21:00:00-05:00", "UTC"), "2026-12-30");
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  test("bucketing, editor display and fractional seconds agree", () => {
    assert.equal(deadlineBucket("2026-12-30T23:59:59.999", "2026-12-30", "Asia/Tokyo"), "today");
    assert.equal(deadlineDay("2026-12-30T02:00"), "2026-12-30");
    assert.equal(deadlineDay("2026-02-30T02:00:00"), null, "not a real date");
    assert.equal(deadlineDay("2026-12-30T02:00:00+0530", "UTC"), "2026-12-29", "±hhmm counts as an offset");
  });
});

// ---- 10. pending parts and palette failures ---------------------------------------------------------

describe("pass 2 · 10: index parts publish independently; the palette distinguishes failure", () => {
  test("/tasks fulfilled while /links is still pending: tasks are available NOW", () => {
    let ix = startRound(EMPTY_INDEX_STATE, 1);
    ix = settlePart(ix, 1, "tasks", { ok: true, value: [task()] });
    assert.ok(ix.data.tasks, "Deadlines can render");
    assert.equal(summarize(ix), "loading", "the rest is still loading");
    assert.deepEqual(indexHint(summarize(ix)), { text: "indexing…", retry: false });
  });

  test("/links rejected: the palette stops saying 'indexing' and offers Retry", () => {
    let ix = startRound(EMPTY_INDEX_STATE, 1);
    for (const p of ["tasks", "notes", "decisions"] as const) ix = settlePart(ix, 1, p, { ok: true, value: [] });
    ix = settlePart(ix, 1, "links", { ok: false });
    assert.equal(summarize(ix), "partial");
    assert.deepEqual(indexHint("partial"), { text: "Some results couldn’t load", retry: true });
    assert.equal(indexHint("complete"), null);
  });

  test("a late answer from an older round is ignored", () => {
    let ix = startRound(EMPTY_INDEX_STATE, 1);
    ix = startRound(ix, 2); // a retry started before round 1 finished
    const late = settlePart(ix, 1, "links", { ok: false });
    assert.equal(late, ix);
    assert.equal(late.status.links, "loading");
  });
});
