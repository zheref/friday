// Regression tests for the M3 review, pass 4. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { assignmentsDisplay, bucketRows, groupByAssignee } from "../src/lib/assignments.ts";
import { Generation, isNavigation, OverviewSaves, TaskStore } from "../src/lib/client-store.ts";
import { confirmDraft, type Draft, editDraft, openDraft, rebaseDraft, SaveGate, submittedRevs } from "../src/lib/draft.ts";
import { checkboxColumns, isTableSep, type Block, type ListItem, matchHeading, parseMarkdown, setTaskChecked } from "../src/lib/md-parse.ts";
import { foldStats, rankDocs, type SearchDoc, searchDocs, searchViewResults, type SearchType } from "../src/lib/search.ts";
import type { Project, Task } from "../src/lib/storage/types.ts";
import { taskChanges } from "../src/lib/workspace-state.ts";
import { SLACK, linearCeiling } from "./timing.ts";

const V1 = "2026-12-29T10:00:00.000Z";
const V2 = "2026-12-29T10:00:00.001Z";
let n = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `tsk_y${String(++n).padStart(5, "0")}`,
  projectId: "prj_aaaa1111",
  title: `Task ${n}`,
  body: "",
  status: "todo",
  priority: "medium",
  deadline: null,
  assignees: [],
  tickets: [],
  createdAt: V1,
  updatedAt: V1,
  ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- 1. concurrent task saves ---------------------------------------------------------------------

/** The task panel's save path (TaskPanel.tsx), against a real TaskStore, answers held by the test. */
function panel(t0: Task) {
  const store = new TaskStore();
  store.ingest([t0]);
  let base = store.confirmedCopy(t0);
  let d: Draft<Task> = openDraft(base);
  const gate = new SaveGate();
  const sync = () => {
    const next = store.confirmedCopy(t0);
    if (next !== base) d = rebaseDraft(d, next);
    base = next;
  };
  let version = 1;
  return {
    edit: (p: Partial<Task>) => (d = editDraft(d, p)),
    /** ⌘S. Returns null when refused (a save is in flight), else a handle to answer it. */
    save() {
      const edits = taskChanges(d);
      if (!Object.keys(edits).length || !gate.tryStart()) return null;
      const sent = submittedRevs(d, edits);
      const seq = store.begin(base, edits);
      return {
        edits,
        succeed() {
          const saved = { ...base, ...edits, updatedAt: `2026-12-29T10:00:01.${String(++version).padStart(3, "0")}Z` };
          store.succeed(t0.id, seq, saved);
          gate.end();
          sync();
          d = confirmDraft(d, sent);
        },
        fail() {
          store.fail(t0.id, seq);
          gate.end();
          sync();
        },
      };
    },
    get value() {
      return d.value;
    },
    get dirty() {
      return taskChanges(d);
    },
  };
}

describe("pass 4 · 1: task edits are never lost to concurrent saves", () => {
  test("a reverted title is touched but not sent; this save must not confirm it", () => {
    const t0 = task({ title: "orig", body: "b0" });
    let d = editDraft(openDraft(t0), { title: "typo" });
    d = editDraft(d, { title: "orig" }); // reverted: touched, equal to the base
    d = editDraft(d, { body: "b1" });
    const edits = taskChanges(d);
    assert.deepEqual(edits, { body: "b1" });
    assert.deepEqual(submittedRevs(d, edits), { body: 1 }, "only the body's revision is submitted");
  });

  test("second ⌘S while the first save is in flight is refused; the later edit is saved next", () => {
    const p = panel(task({ title: "orig", body: "b0" }));
    p.edit({ title: "typo" });
    p.edit({ title: "orig" });
    p.edit({ body: "b1" });
    const first = p.save()!;
    p.edit({ body: "b2" }); // typed during the save
    assert.equal(p.save(), null, "refused, not raced");
    first.succeed();
    assert.equal(p.value.body, "b2", "the newer body survives the first save's confirmation");
    assert.deepEqual(p.dirty, { body: "b2" }, "and is still to be saved");
    const second = p.save()!;
    assert.deepEqual(second.edits, { body: "b2" });
    second.succeed();
    assert.deepEqual(p.dirty, {});
    assert.equal(p.value.body, "b2");
  });

  test("a failed in-flight save releases the gate and keeps the draft", () => {
    const p = panel(task({ body: "b0" }));
    p.edit({ body: "mine" });
    p.save()!.fail();
    assert.deepEqual(p.dirty, { body: "mine" });
    assert.ok(p.save(), "a retry can start");
  });
});

// ---- 2. stale completions never close a newer editor ---------------------------------------------

/** useRecordEditor's session rule (Sections.tsx): start/close take a new session; closeIf(s). */
function editor() {
  const sessions = new Generation();
  let open: string | null = null;
  let session = 0;
  return {
    start: (id: string) => ((session = sessions.next()), (open = id)),
    get session() {
      return session;
    },
    closeIf: (s: number) => {
      if (!sessions.isCurrent(s)) return;
      sessions.next();
      open = null;
    },
    get open() {
      return open;
    },
  };
}

describe("pass 4 · 2: a late save/delete answer can't close the editor opened since", () => {
  test("save note A → open note B via the palette → A's response arrives: B stays open", () => {
    const ed = editor();
    ed.start("note_A");
    const saving = ed.session; // captured when Save was pressed
    ed.start("note_B"); // deep link from the palette
    ed.closeIf(saving); // A's PATCH answered
    assert.equal(ed.open, "note_B");
  });

  test("the same for decisions and deletes; an answer for the CURRENT editor still closes it", () => {
    const ed = editor();
    ed.start("dec_A");
    const deleting = ed.session;
    ed.start("dec_B");
    ed.closeIf(deleting);
    assert.equal(ed.open, "dec_B");
    const saving = ed.session;
    ed.closeIf(saving);
    assert.equal(ed.open, null);
  });

  test("reopening the same record is a new session too (an old answer can't close it)", () => {
    const ed = editor();
    ed.start("note_A");
    const old = ed.session;
    ed.start("note_A");
    ed.closeIf(old);
    assert.equal(ed.open, "note_A");
  });
});

// ---- 3. failed overview drafts ------------------------------------------------------------------------

const project = (description: string, updatedAt = V1) =>
  ({ id: "prj_aaaa1111", name: "A", description, status: "active", metadata: {}, createdAt: V1, updatedAt }) as Project;

describe("pass 4 · 3: a later failure can't overwrite the recoverable overview text", () => {
  test("text save fails → a checkbox toggle (built on the old text) fails too: the text is kept", async () => {
    let release: (() => void)[] = [];
    const saves = new OverviewSaves(
      () => new Promise<Project>((_res, rej) => release.push(() => rej(new Error("503")))),
      () => {},
    );
    const answer = async () => {
      const r = release;
      release = [];
      r.forEach((f) => f());
      for (let k = 0; k < 5; k++) await tick();
    };
    const loaded = project("- [ ] a");
    void saves.push(loaded, "- [ ] a\n\nmy long unsaved notes", "edit");
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [ ] a\n\nmy long unsaved notes");
    void saves.push(loaded, "- [x] a", "toggle"); // the overview shows the server's text; the user ticks
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [ ] a\n\nmy long unsaved notes", "not replaced by the older text");
  });

  test("a failed retry keeps the (same) text; only retry success or discard clears it", async () => {
    let fail = true;
    let release: (() => void)[] = [];
    const saves = new OverviewSaves(
      (_id, v) => new Promise<Project>((res, rej) => release.push(() => (fail ? rej(new Error("503")) : res(project(v, V2))))),
      () => {},
    );
    const answer = async () => {
      const r = release;
      release = [];
      r.forEach((f) => f());
      for (let k = 0; k < 5; k++) await tick();
    };
    const loaded = project("old");
    void saves.push(loaded, "mine", "edit");
    await answer();
    void saves.retry(loaded);
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "mine");
    fail = false;
    void saves.retry(loaded);
    await answer();
    assert.equal(saves.failedDraft(loaded.id), null);
    assert.equal(saves.shown(loaded), "mine");
  });
});

// ---- 4. linear heading and table-delimiter parsing ---------------------------------------------------

// The previous regexes, kept as oracles: the scans must agree with them on every short line.
const OLD_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const OLD_TABLE_SEP = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

describe("pass 4 · 4: Markdown block parsing is linear", () => {
  const best = (src: string) => {
    let b = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      parseMarkdown(src);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };

  test("headings with long internal space runs (was 56/226/898 ms at 8K/16K/32K)", () => {
    for (const shape of [(m: number) => `# a${" ".repeat(m)}a`, (m: number) => `## a${" ".repeat(m)}#x`, (m: number) => `# a${" \t".repeat(m / 2)}##`]) {
      const small = best(shape(32_000));
      const big = best(shape(128_000));
      assert.ok(big < 50 * SLACK, `${big.toFixed(1)}ms at 128K`);
      assert.ok(big < linearCeiling(small), `${small.toFixed(1)} → ${big.toFixed(1)}ms`);
    }
  });

  test("table delimiter rows with long space runs (found by the same audit)", () => {
    const shape = (m: number) => `a|b\n-${" ".repeat(m)}x`;
    const big = best(shape(128_000));
    assert.ok(big < 50 * SLACK, `${big.toFixed(1)}ms at 128K`);
  });

  test("every other block shape scales linearly too", () => {
    const shapes = [
      (m: number) => `-${" ".repeat(m)}x`, // hr
      (m: number) => `${"- ".repeat(m / 2)}x`,
      (m: number) => `${"> ".repeat(m / 2)}x`, // quote
      (m: number) => `- ${" ".repeat(m)}[x]`, // list item
      (m: number) => `~~~${" ".repeat(m)}\``, // fence
      (m: number) => `a|b\n${"|- ".repeat(m / 3)}x`,
    ];
    for (const shape of shapes) assert.ok(best(shape(128_000)) < 80, shape(8));
  });

  test("the scans agree with the old regexes on 200k random short lines", () => {
    const alpha = [" ", "\t", "#", "a", "-", ":", "|"];
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let k = 0; k < 200_000; k++) {
      let s = "";
      const len = Math.floor(rnd() * 14);
      for (let i = 0; i < len; i++) s += alpha[Math.floor(rnd() * alpha.length)];
      const h = OLD_HEADING.exec(s);
      assert.deepEqual(matchHeading(s), h ? { level: h[1].length, text: h[2] ?? "" } : null, JSON.stringify(s));
      assert.equal(isTableSep(s), OLD_TABLE_SEP.test(s), JSON.stringify(s));
    }
  });
});

// ---- 5. checkboxes toggle exactly the clicked item --------------------------------------------------

function taskItems(blocks: Block[], out: ListItem[] = []): ListItem[] {
  for (const b of blocks) {
    if (b.t === "quote") taskItems(b.c, out);
    if (b.t === "list")
      for (const it of b.items) {
        if (it.checked !== null) out.push(it);
        taskItems(it.c, out);
      }
  }
  return out;
}

/** Toggle every task item in turn (as a click would) and check only that one flips. */
function assertEachToggleExact(src: string) {
  const before = taskItems(parseMarkdown(src));
  assert.ok(before.length > 0);
  before.forEach((it, k) => {
    const next = setTaskChecked(src, it.line, !it.checked, it.box);
    assert.notEqual(next, src, `item ${k} toggles`);
    const after = taskItems(parseMarkdown(next));
    assert.deepEqual(
      after.map((x) => x.checked),
      before.map((x, j) => (j === k ? !x.checked : x.checked)),
      `toggling item ${k} flips it and nothing else: ${JSON.stringify(next)}`,
    );
  });
}

describe("pass 4 · 5: Markdown checkboxes modify exactly the clicked item", () => {
  test("mixed CR, LF and CRLF endings map to the same lines as the parser's", () => {
    const src = "intro\r- [ ] one\r\n- [x] two\n\r- [ ] three\r";
    assertEachToggleExact(src);
    const items = taskItems(parseMarkdown(src));
    const out = setTaskChecked(src, items[2].line, true, items[2].box);
    assert.equal(out, "intro\r- [ ] one\r\n- [x] two\n\r- [x] three\r", "endings preserved byte for byte");
  });

  test("nested checkboxes sharing a source line target their own marker", () => {
    assertEachToggleExact("- [ ] outer - [ ] not-nested\n- [ ] - [x] inner");
    assertEachToggleExact("- - [ ] only the inner is a task");
    assertEachToggleExact("> - [x] - [ ] quoted pair");
    assertEachToggleExact("1. [ ] - [ ] * [x] three deep");
  });

  test("the column scan matches the parser's notion of a checkbox", () => {
    assert.deepEqual(checkboxColumns("- [ ] - [x] y"), [2, 8]);
    assert.deepEqual(checkboxColumns("- -[ ] x"), [], "no space after the inner marker: not a list");
    assert.deepEqual(checkboxColumns("- [ ]x"), [], "no space after the box: not a task");
    assert.deepEqual(checkboxColumns("text - [ ] x"), []);
    assert.equal(setTaskChecked("- [ ] a", 0, true, 3), "- [ ] a", "no such box: unchanged");
  });
});

// ---- 6. the search query sync is not a navigation -----------------------------------------------------

describe("pass 4 · 6: typing in Search can't cancel a pending jump", () => {
  test("?s= / ?types= updates are query syncs; anything else navigates", () => {
    assert.ok(!isNavigation({ s: "plan" }));
    assert.ok(!isNavigation({ s: null, types: "note" }));
    assert.ok(isNavigation({ view: null, p: "prj_b", task: null }));
    assert.ok(isNavigation({ task: "tsk_x" }));
    assert.ok(isNavigation({ s: "x", view: "search" }), "mixed: a navigation");
  });

  test("pick a note (lookup pending) → the 150 ms debounce writes ?s= → the lookup still lands", () => {
    const nav = new Generation();
    const go = (patch: Record<string, string | null>) => isNavigation(patch) && nav.next();
    const lookup = nav.next(); // pick()
    go({ s: "plan", types: null }); // SearchView's debounced sync
    assert.ok(nav.isCurrent(lookup));
    go({ p: "prj_b", task: "tsk_t" }); // a real navigation still supersedes it
    assert.ok(!nav.isCurrent(lookup));
  });
});

// ---- 7. Assignments shows what was asked for ----------------------------------------------------------

describe("pass 4 · 7: Assignments never hides matching results", () => {
  const cancelled = [task({ status: "cancelled", assignees: [{ kind: "agent", name: "claude" }] }), task({ status: "cancelled", assignees: [] })];

  test("filtering for cancelled shows the cancelled tasks (was a blank view)", () => {
    const opts = assignmentsDisplay({ done: false, status: ["cancelled"] });
    assert.deepEqual(opts, { doneRows: "forced", includeCancelled: true });
    const groups = groupByAssignee(cancelled, { includeCancelled: opts.includeCancelled });
    const agent = groups.find((g) => g.key === "agent")!;
    assert.equal(agent.doneCount, 1);
    assert.equal(groups.find((g) => g.key === "unassigned")!.doneCount, 1);
    assert.equal(bucketRows(agent.buckets[0], opts.doneRows, undefined).list.length, 1);
  });

  test("by default cancelled tasks are left out without leaving empty buckets", () => {
    const groups = groupByAssignee(cancelled);
    assert.deepEqual(groups.map((g) => g.buckets.length), [0, 0, 0, 0]);
  });

  test("an explicit Done filter shows done rows even in a bucket the user folded earlier", () => {
    const done = task({ status: "done", assignees: [{ kind: "agent", name: "codex" }] });
    const b = groupByAssignee([done]).find((g) => g.key === "agent")!.buckets[0];
    const folded = false; // the user clicked "hide done" before filtering
    const forced = bucketRows(b, assignmentsDisplay({ done: false, status: ["done"] }).doneRows, folded);
    assert.deepEqual([forced.list.length, forced.canToggle], [1, false]);
    // Without the filter, the user's choice still rules ("show done" on, then folded).
    assert.equal(bucketRows(b, assignmentsDisplay({ done: true, status: [] }).doneRows, folded).list.length, 0);
    assert.equal(bucketRows(b, assignmentsDisplay({ done: true, status: [] }).doneRows, undefined).list.length, 1);
    assert.equal(bucketRows(b, assignmentsDisplay({ done: false, status: [] }).doneRows, undefined).list.length, 0);
  });
});

// ---- 8. search ranks once, on cached folded text ---------------------------------------------------------

describe("pass 4 · 8: Search keeps up with typing on large documents", () => {
  // Accented words too: folding them is the expensive path (Unicode normalization per char).
  const words = ["alpha", "bravo", "charlie", "délta", "echo", "foxtrot", "golf", "hôtel", "india", "juliet", "Café"];
  const bigBody = (k: number) => Array.from({ length: 8_000 }, (_, i) => words[(i * 7 + k) % words.length]).join(" ").slice(0, 48_000);
  const docs: SearchDoc[] = Array.from({ length: 100 }, (_, k) => ({
    type: "note" as const,
    id: `note_${k}`,
    projectId: "prj_aaaa1111",
    title: `Note ${k}`,
    body: `${bigBody(k)} needle${k % 3}`,
    meta: "",
  }));

  test("100 notes × 48 KB: keystrokes after the first reuse the folded bodies (was 487 ms)", () => {
    const time = (q: string) => {
      const t0 = performance.now();
      const { hits } = searchViewResults(docs, q, []);
      assert.ok(hits.length > 0, q);
      return performance.now() - t0;
    };
    // "nee…" matches no title (not even fuzzily, unlike "ne" ~ "Note"), so every keystroke
    // searches every body.
    time("nee"); // folds (and caches) all 4.8 MB once
    const before = foldStats.misses;
    const warm = ["need", "needl", "needle", "needle1", "needle2"].map(time);
    const worst = Math.max(...warm);
    assert.ok(worst < 30 * SLACK, `warm keystroke ${worst.toFixed(0)}ms`);
    // Deterministic (a time ratio flaked under parallel-suite load): warm keystrokes fold nothing.
    assert.equal(foldStats.misses - before, 0, "bodies are not re-folded");
  });

  test("one pass gives the same list and counts as the two passes did", () => {
    const mixed: SearchDoc[] = [
      ...docs.slice(0, 5),
      { type: "task", id: "t1", projectId: "p", title: "needle task", body: "", meta: "" },
      { type: "decision", id: "d1", projectId: "p", title: "D", body: "needle0 here", meta: "" },
    ];
    for (const types of [[], ["note"], ["task", "decision"]] as SearchType[][]) {
      const { hits, counts } = searchViewResults(mixed, "needle", types);
      assert.deepEqual(hits, searchDocs(mixed, "needle", { types: types.length ? types : undefined, limit: 200 }));
      const two: Record<string, number> = {};
      for (const h of searchDocs(mixed, "needle", { limit: 500 })) two[h.doc.type] = (two[h.doc.type] ?? 0) + 1;
      assert.deepEqual(counts, two);
    }
    assert.equal(rankDocs(mixed, "needle").length, searchDocs(mixed, "needle", { limit: 500 }).length);
  });

  test("folding stays index-preserving (ASCII fast path and accented text)", () => {
    const d: SearchDoc[] = [{ type: "note", id: "x", projectId: "p", title: "Ñandú", body: `${"x".repeat(300)} Café CRÈME`, meta: "" }];
    assert.equal(searchDocs(d, "nandu").length, 1);
    const [h] = searchDocs(d, "creme");
    assert.ok(h.snippet.includes("CRÈME"));
  });
});
