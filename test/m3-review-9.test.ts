// Regression tests for the M3 review, pass 9. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import v8 from "node:v8";
import { runInNewContext } from "node:vm";

import { assignmentsDisplay, groupByAssignee, hasAssignments } from "../src/lib/assignments.ts";
import { type Draft, DraftSaver, draftReducer, openDraft, type DraftAction } from "../src/lib/draft.ts";
import { DEFAULT_FILTERS, filterTasks, filterWithFinished, type TaskFilters } from "../src/lib/filters.ts";
import { FocusReturn } from "../src/lib/focus-return.ts";
import { type Inline, parseMarkdown } from "../src/lib/md-parse.ts";
import { foldCacheSize, foldCached, foldStats } from "../src/lib/search.ts";
import type { Task } from "../src/lib/storage/types.ts";
import { seeAllResults } from "../src/lib/workspace-state.ts";
import { SLACK, linearCeiling } from "./timing.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let k = 0; k < 5; k++) await tick();
};

// ---- 1. [P1] note/decision saves: the latest desired state always lands -------------------------

describe("pass 9 · 1: reverting during an in-flight save still saves the revert", () => {
  type F = { title: string; body: string };
  /** An editor (draft kept exactly as useRecordEditor keeps it) and a server answered by hand. */
  function harness(initial: F) {
    let d: Draft<F> = openDraft(initial);
    const act = (a: DraftAction<F>) => (d = draftReducer(d, a));
    let server = { ...initial };
    const sent: Partial<F>[] = [];
    const pending: (() => void)[] = [];
    let alive = true;
    const saver = new DraftSaver<F>(
      {
      draft: () => d,
      create: () => Promise.reject(new Error("not new")),
      update: (_id, patch) =>
        new Promise<F>((res) => {
          sent.push(patch);
          pending.push(() => {
            server = { ...server, ...patch };
            res({ ...server });
          });
        }),
      applied: (saved, revs) => {
        act({ t: "rebase", incoming: saved });
        act({ t: "confirm", sent: revs });
      },
      alive: () => alive,
      },
      "rec_1",
    );
    return {
      saver,
      edit: (patch: Partial<F>) => act({ t: "edit", patch }),
      answer: async () => {
        pending.shift()!();
        await settle();
      },
      get server() {
        return server;
      },
      sent,
      draft: () => d,
      close: () => (alive = false),
    };
  }

  test("A → B, save; revert to A, save before the answer: A is sent after B, the DB ends at A", async () => {
    const h = harness({ title: "T", body: "A" });
    h.edit({ body: "B" });
    const first = h.saver.save(); // B in flight
    await settle();
    h.edit({ body: "A" });
    assert.equal(await h.saver.save(), "queued", "the second save waits for the first");
    await h.answer(); // B lands; the queued save now diffs A against base B
    assert.deepEqual(h.sent, [{ body: "B" }, { body: "A" }]);
    await h.answer();
    assert.equal(await first, "done", "closes only once the latest state is saved");
    assert.equal(h.server.body, "A");
  });

  test("an edit typed during the save, without saving again, keeps the editor open (dirty)", async () => {
    const h = harness({ title: "T", body: "A" });
    h.edit({ body: "B" });
    const first = h.saver.save();
    await settle();
    h.edit({ body: "C" });
    await h.answer();
    assert.equal(await first, "dirty");
    assert.equal(h.server.body, "B");
    assert.equal(h.draft().value.body, "C", "the newer text is still the user's");
  });

  test("a second save with nothing new after the first is just done (no empty PATCH)", async () => {
    const h = harness({ title: "T", body: "A" });
    h.edit({ body: "B" });
    const first = h.saver.save();
    await settle();
    void h.saver.save(); // ⌘S twice, no change in between
    await h.answer();
    assert.equal(await first, "done");
    assert.deepEqual(h.sent, [{ body: "B" }]);
  });

  test("closing the editor (another record opened) stops a queued save", async () => {
    const h = harness({ title: "T", body: "A" });
    h.edit({ body: "B" });
    const first = h.saver.save();
    await settle();
    h.edit({ body: "A" });
    void h.saver.save();
    h.close();
    await h.answer();
    assert.equal(await first, "stale");
    assert.deepEqual(h.sent, [{ body: "B" }], "nothing sent for a record no longer open");
  });

  test("Sections.tsx saves notes and decisions through the editor's DraftSaver", () => {
    const src = readFileSync(new URL("../src/components/Sections.tsx", import.meta.url), "utf8");
    assert.equal((src.match(/await ed\.save\(\)/g) ?? []).length, 2);
    assert.ok(!/changes\(ed\.draft\)/.test(src), "no save diffs the rendered (possibly stale) draft");
    assert.equal((src.match(/if \(r === "done"\) ed\.closeIf\(s\)/g) ?? []).length, 2);
  });
});

// ---- 2. filtering folds bodies lazily; the cache is bounded by weight ----------------------------

describe("pass 9 · 2: matching titles never fold bodies; the fold cache is bounded by size", () => {
  const V = "2026-12-29T10:00:00.000Z";
  const cjk = "项目计划需要在下周完成测试与发布，团队正在讨论接口设计和数据迁移方案。";
  const task = (k: number, body: string): Task =>
    ({ id: `tsk_${String(k).padStart(8, "0")}`, projectId: "prj_aaaa1111", title: `Task ${k}`, body, status: "todo", priority: "medium", assignees: [], deadline: null, tags: [], metadata: {}, createdAt: V, updatedAt: V }) as unknown as Task;
  const f = (q: string): TaskFilters => ({ ...DEFAULT_FILTERS, q });

  test('500 "Task i" × 8 KB CJK bodies, query "task": no body folded, fast (was 501 ms, +230 MB)', () => {
    const tasks = Array.from({ length: 500 }, (_, k) => task(k, `${cjk.repeat(300).slice(0, 8_000)}${k}·lazy`));
    const before = foldStats.misses;
    const t0 = performance.now();
    assert.equal(filterTasks(tasks, f("task"), "x").length, 500);
    const ms = performance.now() - t0;
    assert.equal(foldStats.misses - before, 0, "every title matched: bodies untouched");
    assert.ok(ms < 50 * SLACK, `${ms.toFixed(0)}ms`);
    assert.equal(filterTasks(tasks, f("task 迁移"), "x").length, 500, "a body word still matches");
  });

  test("the cache stays under its character budget however large the bodies", () => {
    const huge = Array.from({ length: 300 }, (_, k) => task(1_000 + k, `${k} `.padEnd(100_000, "数据")));
    filterTasks(huge, f("zzz"), "x"); // 30M chars of bodies
    const { chars } = foldCacheSize();
    assert.ok(chars <= 16_000_000, `${chars} chars held`);
  });

  test("folded bodies are flat strings: 500 × 8 KB of CJK, cached unsearched, retain MBs not hundreds", () => {
    // `out += char` built ropes of one-char pieces; cached before any search flattened them,
    // 500 × 8 KB bodies held ~219 MB. Parts joined once: ~6 MB.
    v8.setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const bodies = Array.from({ length: 500 }, (_, k) => `${cjk.repeat(300).slice(0, 8_000)}${k}·heap`);
    gc();
    const h0 = process.memoryUsage().heapUsed;
    for (const b of bodies) foldCached(b);
    gc();
    const grew = (process.memoryUsage().heapUsed - h0) / 1e6;
    assert.ok(grew < 40, `${grew.toFixed(0)} MB retained`);
  });
});

// ---- 3–5. linear link destinations, code spans and brackets ---------------------------------------

describe("pass 9 · 3–5: link destinations, code spans and brackets are linear and exact", () => {
  const best = (src: string) => {
    let b = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      parseMarkdown(src);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };
  const linksIn = (c: Inline[]): string[] => c.flatMap((n) => (n.t === "link" ? [n.href] : "c" in n && Array.isArray(n.c) ? linksIn(n.c as Inline[]) : []));
  const links = (src: string) => parseMarkdown(src).flatMap((b) => (b.t === "paragraph" ? linksIn(b.c) : []));

  test('3: ("[](" × 5000 + blank line) × 13 (was 911–969 ms)', () => {
    const ms = best(("[](".repeat(5000) + "\n\n").repeat(13));
    const small = best(("[](".repeat(1250) + "\n\n").repeat(13));
    assert.ok(ms < 150 * SLACK, `${ms.toFixed(0)}ms`);
    assert.ok(ms < linearCeiling(small), `${small.toFixed(1)} → ${ms.toFixed(1)}ms`);
  });

  test("3: unclosed <dest> and titles don't rescan to the end of the run either", () => {
    for (const unit of ["[](<", '[](a "', "[](a '"]) {
      const ms = best((unit.repeat(3_000) + "\n\n").repeat(13));
      assert.ok(ms < 150 * SLACK, `${JSON.stringify(unit)}: ${ms.toFixed(0)}ms`);
    }
  });

  test("3: destinations parse exactly as before", () => {
    assert.deepEqual(links("[a](https://x.example/a_(b)) [c](<https://y.example/q r>) [d](/e \"t\")"), [
      "https://x.example/a_(b)",
      "https://y.example/q%20r", // a path space is percent-encoded (pass 12; it used to be dropped)
      "/e",
    ]);
    assert.deepEqual(links("[a](/x\\)y) [b](/p\\ q)"), ["/x)y", "/p%20q"], "escaped ) and blank stay in the destination (safeHref encodes the blank)");
    assert.deepEqual(links("[a](/x y) [b](/ok)"), ["/ok"], "an unescaped blank without a title ends it: not a link");
  });

  test("4: 180 code-fence widths × 12 paragraphs (was 135 ms)", () => {
    const unit = Array.from({ length: 180 }, (_, k) => `a${"`".repeat(k + 1)}`).join("");
    const ms = best(Array(12).fill(unit).join("\n\n"));
    assert.ok(ms < 40 * SLACK, `${ms.toFixed(0)}ms`);
  });

  test("4: code spans still close on exactly their own width", () => {
    const first = (src: string) => (parseMarkdown(src)[0] as { c: Inline[] }).c;
    assert.deepEqual(first("``a`b`` x"), [{ t: "code", v: "a`b" }, { t: "text", v: " x" }]);
    assert.deepEqual(first("`a``b`"), [{ t: "code", v: "a``b" }]);
    assert.deepEqual(first("```a``"), [{ t: "text", v: "```a``" }], "no run of exactly three: text");
  });

  test('5: "[" × 100 then [docs](/docs) renders the link (the budget had dropped it)', () => {
    assert.deepEqual(links(`${"[".repeat(100)} [docs](/docs)`), ["/docs"]);
    assert.deepEqual(links(`${"[".repeat(20_000).match(/.{1,15000}/g)!.join("\n\n")} [docs](/docs)`), ["/docs"]);
  });

  test("5: unmatched [ runs stay fast — with no budget", () => {
    for (const unit of ["[a", "[[a]", "![a", "[a\\]", "[`]`"]) {
      const ms = best((unit.repeat(Math.ceil(15_000 / unit.length)) + "\n\n").repeat(13));
      assert.ok(ms < 60 * SLACK, `${JSON.stringify(unit)}: ${ms.toFixed(0)}ms`);
    }
    // A long paragraph of links: all of them, far past where the old budget ran out.
    const many = Array.from({ length: 300 }, (_, k) => `${"[".repeat(20)}[l${k}](/u${k})`).join(" ");
    assert.equal(links(many).length, 300);
  });

  test("5: brackets inside code spans or escaped don't count; nested labels do", () => {
    assert.deepEqual(links("[`a]`](/code)"), ["/code"]);
    assert.deepEqual(links("[a\\]b](/esc)"), ["/esc"]);
    assert.deepEqual(links("[a [b] c](/nest)"), ["/nest"]);
  });
});

// ---- 6. Assignments: cancelled tasks counted ⇔ shown -----------------------------------------------

describe("pass 9 · 6: Assignments shows exactly what its summary counts", () => {
  const V = "2026-12-29T10:00:00.000Z";
  const cancelled = { id: "tsk_c0000001", projectId: "prj_aaaa1111", title: "Dropped", body: "", status: "cancelled", priority: "medium", assignees: [{ kind: "person", name: "Ana" }], deadline: null, createdAt: V, updatedAt: V } as unknown as Task;

  test('one cancelled task + "Include done": counted 1, and shown', () => {
    const filters = { ...DEFAULT_FILTERS, done: true };
    const { all, matching } = filterWithFinished([cancelled], { ...filters, who: "all" }, "2026-12-29");
    assert.equal(matching.length, 1, "the summary counts it");
    const groups = groupByAssignee(all, { includeCancelled: assignmentsDisplay(filters).includeCancelled });
    assert.ok(hasAssignments(groups), "so a group shows it");
    assert.equal(groups.reduce((n, g) => n + g.doneCount, 0), 1);
  });

  test("Include done off: counted 0, and the empty state shows (no blank page)", () => {
    const { all, matching } = filterWithFinished([cancelled], { ...DEFAULT_FILTERS, who: "all" }, "2026-12-29");
    assert.equal(matching.length, 0);
    assert.equal(all.length, 1, "the view still receives it…");
    const groups = groupByAssignee(all, { includeCancelled: assignmentsDisplay(DEFAULT_FILTERS).includeCancelled });
    assert.ok(!hasAssignments(groups), "…but renders nothing: the empty state is shown");
  });

  test("explicit statuses decide alone", () => {
    assert.equal(assignmentsDisplay({ done: true, status: ["todo"] }).includeCancelled, false);
    assert.equal(assignmentsDisplay({ done: false, status: ["cancelled"] }).includeCancelled, true);
  });

  test("Views.tsx shows the empty state from the rendered groups, not the raw task list", () => {
    const src = readFileSync(new URL("../src/components/Views.tsx", import.meta.url), "utf8");
    const view = src.slice(src.indexOf("export function AssignmentsView"));
    assert.ok(view.includes("if (!hasAssignments(groups)) return <Empty>"));
  });
});

// ---- 7. palette focus restoration --------------------------------------------------------------------

describe("pass 9 · 7: closing the palette returns focus to where it was", () => {
  test("captured before the palette input takes focus; restored on close; cancelled by actions", () => {
    let focused = "note-textarea";
    const el = (name: string) => ({ focus: () => (focused = name) });
    const ret = new FocusReturn(el("note-textarea")); // first render: the editor still has focus
    focused = "palette-input"; // then the mount effect focuses the input
    ret.restore(); // Escape
    assert.equal(focused, "note-textarea");
    ret.restore(); // StrictMode's double cleanup: harmless
    assert.equal(focused, "note-textarea");
    const r2 = new FocusReturn(el("x"));
    focused = "palette-input";
    r2.cancel(); // an action moved focus on purpose
    r2.restore();
    assert.equal(focused, "palette-input");
  });

  test("CommandPalette.tsx: no autoFocus; the target is captured in the first render", () => {
    const src = readFileSync(new URL("../src/components/CommandPalette.tsx", import.meta.url), "utf8");
    assert.ok(!/\bautoFocus\b/.test(src), "autoFocus would win the race against the capture");
    assert.ok(/useState\(\(\) => new FocusReturn/.test(src), "captured in a lazy state initializer (during render)");
    assert.ok(!/useEffect\(\(\) => \{\s*restore\.current = document\.activeElement/.test(src));
  });
});

// ---- 8. "See all results" resets the type filter ----------------------------------------------------

describe('pass 9 · 8: "See all results" never keeps a stale type filter', () => {
  test("the patch clears ?types= and opens Search with the query", () => {
    const p = seeAllResults("deploy");
    assert.deepEqual(p, { view: "search", s: "deploy", task: null, types: null });
    const url = new URLSearchParams("view=search&types=note&s=old");
    for (const [k, v] of Object.entries(p)) (v === null ? url.delete(k) : url.set(k, v));
    assert.equal(url.get("types"), null);
    assert.equal(url.get("s"), "deploy");
  });

  test("Workspace.tsx wires the palette's See all to it", () => {
    const src = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
    assert.ok(src.includes("onSeeAll={(s) => nav(seeAllResults(s))}"));
  });
});
