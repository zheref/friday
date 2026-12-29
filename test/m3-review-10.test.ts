// Regression tests for the M3 review, pass 10. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { searchSummary } from "../src/lib/client-store.ts";
import { type Draft, type DraftAction, DraftSaver, draftReducer, openDraft } from "../src/lib/draft.ts";
import { DEFAULT_FILTERS, filterTasks } from "../src/lib/filters.ts";
import { type Inline, parseMarkdown } from "../src/lib/md-parse.ts";
import { foldStats, searchDocs, tokenize, type SearchDoc } from "../src/lib/search.ts";
import type { Task } from "../src/lib/storage/types.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let k = 0; k < 5; k++) await tick();
};

type F = { title: string; body: string };

/**
 * An editor and a server, answered by hand, wired exactly as useRecordEditor wires DraftSaver:
 * the draft as of its latest action, rebase + confirm on each landed save, alive = mounted and
 * still the open session.
 */
function editor(initial: F, id: string | null, server = new Map<string, F>()) {
  let d: Draft<F> = openDraft(initial);
  const act = (a: DraftAction<F>) => (d = draftReducer(d, a));
  const requests: { kind: "create" | "update"; body: Partial<F>; answer: (fail?: boolean) => Promise<void> }[] = [];
  let mounted = true;
  const queue = <T,>(kind: "create" | "update", body: Partial<F>, commit: () => T) =>
    new Promise<T>((res, rej) => {
      requests.push({
        kind,
        body,
        answer: async (lose = false) => {
          const v = commit(); // the server commits either way…
          if (lose) rej(new Error("connection lost")); // …but the response may be lost
          else res(v);
          await settle();
        },
      });
    });
  let nextId = 1;
  const saver = new DraftSaver<F>(
    {
      draft: () => d,
      create: (value) =>
        queue("create", value, () => {
          const nid = `rec_${nextId++}`;
          server.set(nid, { ...value });
          return { id: nid, saved: { ...value } };
        }),
      update: (rid, patch) =>
        queue("update", patch, () => {
          const v = { ...server.get(rid)!, ...patch };
          server.set(rid, v);
          return { ...v };
        }),
      applied: (saved, sent) => {
        act({ t: "rebase", incoming: saved });
        act({ t: "confirm", sent });
      },
      alive: () => mounted,
    },
    id,
  );
  return {
    saver,
    server,
    requests,
    edit: (patch: Partial<F>) => act({ t: "edit", patch }),
    draft: () => d,
    unmount: () => (mounted = false),
  };
}

// ---- 1. [P1] new records: a save queued during the POST is not lost ------------------------------

describe("pass 10 · 1: a save queued while a new record's POST is in flight lands on it", () => {
  test("create with body A (POST delayed) → edit to B → save → POST answers: B is PATCHed to the new id", async () => {
    const e = editor({ title: "", body: "" }, null);
    e.edit({ title: "N", body: "A" });
    const first = e.saver.save(); // POST {N, A}
    await settle();
    e.edit({ body: "B" });
    assert.equal(await e.saver.save(), "queued");
    await e.requests[0].answer();
    assert.equal(e.requests[1]?.kind, "update", "the queued save became a PATCH");
    assert.deepEqual(e.requests[1].body, { body: "B" });
    await e.requests[1].answer();
    assert.equal(await first, "done");
    assert.deepEqual(e.server.get("rec_1"), { title: "N", body: "B" });
  });

  test("an unsaved edit during the POST keeps the editor open on the created record", async () => {
    const e = editor({ title: "", body: "" }, null);
    e.edit({ title: "N", body: "A" });
    const first = e.saver.save();
    await settle();
    e.edit({ body: "B" }); // not saved
    await e.requests[0].answer();
    assert.equal(await first, "dirty");
    assert.equal(e.requests.length, 1, "nothing sent that wasn't saved");
    assert.equal(e.draft().value.body, "B");
  });

  test("Sections.tsx creates through the editor's saver (no separate create path that closes)", () => {
    const src = readFileSync(new URL("../src/components/Sections.tsx", import.meta.url), "utf8");
    assert.ok(!/await api\.create(Note|Decision)\(/.test(src), "POSTs go through useRecordEditor's create");
    assert.equal((src.match(/create: \(f\) => api\.create(Note|Decision)\(/g) ?? []).length, 2);
  });
});

// ---- 2. [P1] a queued save sends what was saved, not later unsaved edits ------------------------

describe("pass 10 · 2: a queued save sends the snapshot taken at its click", () => {
  test("save B (delayed) → save again → clear the body WITHOUT saving → B answers: nothing empties it; stays open", async () => {
    const server = new Map([["rec_1", { title: "T", body: "A" }]]);
    const e = editor({ title: "T", body: "A" }, "rec_1", server);
    e.edit({ body: "B" });
    const first = e.saver.save();
    await settle();
    void e.saver.save(); // snapshot: B
    e.edit({ body: "" }); // unsaved
    await e.requests[0].answer();
    assert.equal(e.requests.length, 1, "the queued snapshot (B) equals the saved copy: no PATCH");
    assert.equal(await first, "dirty", "the cleared body is unsaved: keep the editor open");
    assert.deepEqual(server.get("rec_1"), { title: "T", body: "B" });
  });

  test("save B → edit C → save (snapshot C) → edit D unsaved → C is sent, D isn't", async () => {
    const server = new Map([["rec_1", { title: "T", body: "A" }]]);
    const e = editor({ title: "T", body: "A" }, "rec_1", server);
    e.edit({ body: "B" });
    const first = e.saver.save();
    await settle();
    e.edit({ body: "C" });
    void e.saver.save();
    e.edit({ body: "D" });
    await e.requests[0].answer();
    assert.deepEqual(e.requests[1].body, { body: "C" });
    await e.requests[1].answer();
    assert.equal(await first, "dirty");
    assert.equal(server.get("rec_1")!.body, "C");
  });
});

// ---- 3. [P1] an unmounted editor sends no queued saves -----------------------------------------

describe("pass 10 · 3: an unmounted editor's queued save never overwrites a newer one", () => {
  test("PATCH B delayed, C queued, editor unmounts, reopened editor saves D, B answers: C is never sent", async () => {
    const server = new Map([["rec_1", { title: "T", body: "A" }]]);
    const old = editor({ title: "T", body: "A" }, "rec_1", server);
    old.edit({ body: "B" });
    const first = old.saver.save();
    await settle();
    old.edit({ body: "C" });
    void old.saver.save(); // queued C
    old.unmount(); // switched to Tasks
    const reopened = editor({ title: "T", body: "A" }, "rec_1", server);
    reopened.edit({ body: "D" });
    void reopened.saver.save();
    await settle();
    await reopened.requests[0].answer(); // D lands
    await old.requests[0].answer(); // B lands late
    assert.equal(await first, "stale");
    assert.equal(old.requests.length, 1, "the queued C was disarmed");
    assert.equal(server.get("rec_1")!.body, "B", "B was already in flight (unavoidable); C never follows it");
  });

  test("Sections.tsx: the editor is alive only while mounted and still the open session", () => {
    const src = readFileSync(new URL("../src/components/Sections.tsx", import.meta.url), "utf8");
    assert.ok(src.includes("const alive = () => mounted.current && sessions.isCurrent(s);"));
    assert.ok(/return \(\) => \{\s*mounted\.current = false;/.test(src), "cleared on unmount");
  });
});

// ---- 4. a lost response makes the baseline uncertain ------------------------------------------------

describe("pass 10 · 4: after a lost response, a retry still sends the desired state", () => {
  test("A → B saved, revert to A, save; B commits but its response is lost; retry sends A", async () => {
    const server = new Map([["rec_1", { title: "T", body: "A" }]]);
    const e = editor({ title: "T", body: "A" }, "rec_1", server);
    e.edit({ body: "B" });
    const first = e.saver.save().then(() => null, (err: Error) => err); // handled from the start
    await settle();
    e.edit({ body: "A" });
    void e.saver.save(); // queued: A
    await e.requests[0].answer(true); // B committed, response lost
    assert.ok((await first) instanceof Error);
    assert.equal(server.get("rec_1")!.body, "B");
    // Retry: the draft (A) equals its base (A), but the base can no longer be trusted.
    const retry = e.saver.save();
    await settle();
    assert.deepEqual(e.requests[1]?.body, { body: "A" }, "sent even though it equals the old base");
    await e.requests[1].answer();
    assert.equal(await retry, "done");
    assert.equal(server.get("rec_1")!.body, "A");
  });

  test("after a successful save the baseline is trusted again (no needless PATCH)", async () => {
    const server = new Map([["rec_1", { title: "T", body: "A" }]]);
    const e = editor({ title: "T", body: "A" }, "rec_1", server);
    e.edit({ body: "B" });
    const p = e.saver.save().then(() => null, (err: Error) => err);
    await settle();
    await e.requests[0].answer(true);
    assert.ok((await p) instanceof Error);
    const r = e.saver.save();
    await settle();
    await e.requests[1].answer();
    assert.equal(await r, "done");
    assert.equal(await e.saver.save(), "done");
    assert.equal(e.requests.length, 2);
  });
});

// ---- 5. the fold cache doesn't thrash just over its budget ---------------------------------------

describe("pass 10 · 5: a working set just over the fold cache's budget doesn't thrash", () => {
  const V = "2026-12-29T10:00:00.000Z";
  const task = (k: number, body: string) =>
    ({ id: `tsk_${String(k).padStart(8, "0")}`, projectId: "prj_aaaa1111", title: `T${k}`, body, status: "pending", priority: "medium", assignees: [], deadline: null, createdAt: V, updatedAt: V }) as unknown as Task;

  test("501 tasks × 16K chars (16.03M, over 16M): warm queries miss ~1 body, not 501", () => {
    const tasks = Array.from({ length: 501 }, (_, k) => task(k, `${k}·thrash `.padEnd(16_000, "数据 ")));
    const f = (q: string) => ({ ...DEFAULT_FILTERS, q });
    filterTasks(tasks, f("zz"), "x"); // cold
    for (const q of ["zzz", "zzzz", "zzzzz"]) {
      const before = foldStats.misses;
      filterTasks(tasks, f(q), "x");
      const misses = foldStats.misses - before;
      assert.ok(misses <= 5, `${q}: ${misses} misses`);
    }
  });
});

// ---- 6. a backtick in a link title doesn't corrupt later links ------------------------------------

describe("pass 10 · 6: link titles with backticks don't corrupt later links or code", () => {
  const linksIn = (c: Inline[]): string[] => c.flatMap((n) => (n.t === "link" ? [n.href] : "c" in n && Array.isArray(n.c) ? linksIn(n.c as Inline[]) : []));
  const links = (src: string) => parseMarkdown(src).flatMap((b) => (b.t === "paragraph" ? linksIn(b.c) : []));

  test('[A](/a "Use ` here") [Guide](/guide) [`example`](/example) → three links, right targets', () => {
    assert.deepEqual(links('[A](/a "Use ` here") [Guide](/guide) [`example`](/example)'), ["/a", "/guide", "/example"]);
  });

  test("the example label is still code; code spans in labels still hide their brackets", () => {
    const b = parseMarkdown('[A](/a "Use ` here") [`example`](/example)')[0];
    const ex = b.t === "paragraph" ? b.c.find((n) => n.t === "link" && n.href === "/example") : undefined;
    assert.deepEqual(ex && ex.t === "link" && ex.c, [{ t: "code", v: "example" }]);
    assert.deepEqual(links("[`a]`](/code)"), ["/code"]);
  });

  test("backtick-heavy runs stay fast (the exact scan only runs with a backtick in range)", () => {
    for (const unit of ["[`", "[a`b ", "`[", "[[`a]"]) {
      const src = (unit.repeat(Math.ceil(15_000 / unit.length)) + "\n\n").repeat(13);
      const t0 = performance.now();
      parseMarkdown(src);
      const ms = performance.now() - t0;
      assert.ok(ms < 100, `${JSON.stringify(unit)}: ${ms.toFixed(0)}ms`);
    }
  });
});

// ---- 7. no query term is dropped -------------------------------------------------------------------

describe("pass 10 · 7: search matches every term, not just the first eight", () => {
  const doc: SearchDoc = { type: "note", id: "n1", projectId: "p", title: "one two three four five six seven eight", body: "", meta: "" };

  test("a ninth term that doesn't match means no match", () => {
    assert.equal(searchDocs([doc], "one two three four five six seven eight missing").length, 0);
    assert.equal(searchDocs([doc], "one two three four five six seven eight").length, 1);
  });

  test("tokenize keeps every distinct term (duplicates once)", () => {
    const q = Array.from({ length: 30 }, (_, k) => `w${k}`).join(" ");
    assert.equal(tokenize(q).length, 30);
    assert.deepEqual(tokenize("a b a B"), ["a", "b"]);
  });
});

// ---- 8. projects recover after an initial failure -------------------------------------------------

describe("pass 10 · 8: Search recovers projects after an initial /projects failure", () => {
  test("a failed project list makes the search summary partial (Retry shown), never complete", () => {
    assert.equal(searchSummary("complete", "failed"), "partial");
    assert.equal(searchSummary("complete", "ok"), "complete");
    assert.equal(searchSummary("loading", "failed"), "loading");
  });

  test("Workspace.tsx: every index round (opening Search / the palette, Retry) retries a failed /projects", () => {
    const src = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
    const effect = src.slice(src.indexOf("const wantIndex ="), src.indexOf("const retryIndex"));
    assert.match(effect, /\n {4}(?:if \(!recovering\.current\) )?void loadProjects\(\);/); // every round (pass 11: not only after a failure)
    assert.ok(src.includes("const indexSummary = searchSummary(summarize(index), projectsStatus);"));
  });
});
