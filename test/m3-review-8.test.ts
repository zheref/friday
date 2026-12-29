// Regression tests for the M3 review, pass 8. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_FILTERS, filterTasks, filterWithFinished, withFinished, type TaskFilters } from "../src/lib/filters.ts";
import { parseMarkdown, type Inline } from "../src/lib/md-parse.ts";
import { foldStats, rankDocs, type SearchDoc } from "../src/lib/search.ts";
import type { Task } from "../src/lib/storage/types.ts";
import { SLACK, linearCeiling, pairBest } from "./timing.ts";

// ---- 1. unmatched openers -----------------------------------------------------------------------

describe("pass 8 · 1: unmatched emphasis, code and brackets don't rescan overlapping windows", () => {
  const doc = (unit: string, size: number) =>
    unit
      .repeat(Math.ceil(size / unit.length))
      .slice(0, size)
      .match(/[\s\S]{1,16000}/g)!
      .join("\n\n");
  const best = (src: string) => {
    let b = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      parseMarkdown(src);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };

  // Each was 75–350 ms per 200 KB (every opener scanned a 1,000-char window to its end).
  for (const unit of ["*a ", "_a _", "[a", "[[a]", "![a", "[a\\]", "``a```", "**a **", "~~a ~~"]) {
    test(`200 KB of ${JSON.stringify(unit)}: fast and linear`, () => {
      const bigSrc = doc(unit, 200_000);
      const smallSrc = doc(unit, 50_000);
      const { small, big } = pairBest(() => parseMarkdown(smallSrc), () => parseMarkdown(bigSrc));
      assert.ok(big < 60 * SLACK, `${big.toFixed(1)}ms`);
      assert.ok(big < linearCeiling(small), `${small.toFixed(1)} → ${big.toFixed(1)}ms`);
    });
  }

  const nodes = (src: string) => {
    const b = parseMarkdown(src)[0];
    return b?.t === "paragraph" ? b.c : [];
  };
  const linksIn = (c: Inline[]): string[] => c.flatMap((n) => (n.t === "link" ? [n.href] : "c" in n && Array.isArray(n.c) ? linksIn(n.c as Inline[]) : []));

  test("after thousands of unmatched openers, real markup still renders", () => {
    const src = `${"[".repeat(5_000)} ${"_a _".repeat(2_000)} [ok](https://ok.example) **bold** \`code\``;
    const c = nodes(src);
    assert.deepEqual(linksIn(c), ["https://ok.example"]);
    assert.ok(c.some((n) => n.t === "strong"));
    assert.ok(c.some((n) => n.t === "code" && n.v === "code"));
  });

  test("a closer found after an earlier failed search is still found (the memo is opener-independent)", () => {
    // "*a *b*": the first "*" fails at " *" (follows a blank) and finds "b*" … both openers agree.
    assert.deepEqual(nodes("*a *b*"), [{ t: "em", c: [{ t: "text", v: "a *b" }] }]);
    assert.deepEqual(nodes("_x _y_"), [{ t: "em", c: [{ t: "text", v: "x _y" }] }]);
    assert.deepEqual(linksIn(nodes("[a [b](u) c")), ["u"]);
    assert.deepEqual(nodes("``a``` x ``"), [{ t: "code", v: "a``` x " }], "a ``` run is not a `` closer");
  });

  test("many links in one paragraph all render (well within the bracket budget)", () => {
    const src = Array.from({ length: 400 }, (_, k) => `[l${k}](https://x.example/${k})`).join(" and ");
    assert.equal(linksIn(nodes(src)).length, 400);
  });
});

// ---- 2. task filtering caches folded bodies, and runs once per Assignments render ----------------

describe("pass 8 · 2: task filtering re-folds nothing on warm keystrokes", () => {
  const V = "2026-12-29T10:00:00.000Z";
  const cjk = "项目计划需要在下周完成测试与发布，团队正在讨论接口设计和数据迁移方案。";
  const task = (k: number, body: string): Task =>
    ({
      id: `tsk_${String(k).padStart(8, "0")}`,
      projectId: "prj_aaaa1111",
      title: `Task ${k}`,
      body,
      status: k % 5 === 0 ? "completed" : "pending",
      priority: "medium",
      assignees: [{ kind: "person", name: `P${k % 7}` }],
      deadline: null,
      tags: [],
      metadata: {},
      createdAt: V,
      updatedAt: V,
    }) as unknown as Task;
  const tasks = Array.from({ length: 500 }, (_, k) => task(k, `${cjk.repeat(Math.ceil(8_000 / cjk.length)).slice(0, 8_000)} 标记${k % 3}`));
  const f = (q: string): TaskFilters => ({ ...DEFAULT_FILTERS, q });

  test("500 tasks × 8 KB of CJK text: after the first query, keystrokes fold no body (was ~690 ms each)", () => {
    filterTasks(tasks, f("标"), "2026-12-29"); // cold
    const before = foldStats.misses;
    let worst = 0;
    for (const q of ["标记", "标记1", "标记2", "计划 标记1"]) {
      const t0 = performance.now();
      const r = filterTasks(tasks, f(q), "2026-12-29");
      worst = Math.max(worst, performance.now() - t0);
      assert.ok(r.length > 0, q);
    }
    assert.equal(foldStats.misses - before, 0);
    assert.ok(worst < 60 * SLACK, `${worst.toFixed(0)}ms`);
  });

  test("filterWithFinished is one pass giving both of the old two calls' results", () => {
    for (const filters of [f(""), f("标记1"), { ...f(""), done: true }, { ...f(""), status: ["completed" as const] }, { ...f("p3") }]) {
      const { all, matching } = filterWithFinished(tasks, filters, "2026-12-29");
      assert.deepEqual(all, filterTasks(tasks, withFinished(filters), "2026-12-29"));
      assert.deepEqual(matching, filterTasks(tasks, filters, "2026-12-29"));
    }
  });

  test("text matching is unchanged: every word, across title, body and assignees", () => {
    const t = task(1, "Deploy the café service");
    assert.equal(filterTasks([t], f("cafe deploy"), "x").length, 1, "accents fold");
    assert.equal(filterTasks([t], f("task p1"), "x").length, 1, "title + assignee");
    assert.equal(filterTasks([t], f("@p1 person"), "x").length, 1);
    assert.equal(filterTasks([t], f("cafe missing"), "x").length, 0);
  });

  test("search and filtering share the cache without evicting each other", () => {
    const docs: SearchDoc[] = Array.from({ length: 1_000 }, (_, k) => ({ type: "note", id: `n${k}`, projectId: "p", title: `N${k}`, body: `note ${k} `.padEnd(400, "lorem "), meta: "" }));
    const many = Array.from({ length: 5_000 }, (_, k) => task(10_000 + k, `task body ${k} `.padEnd(400, "ipsum ")));
    rankDocs(docs, "zz");
    filterTasks(many, f("zz"), "x");
    const before = foldStats.misses;
    for (let k = 0; k < 3; k++) {
      rankDocs(docs, "zzz");
      filterTasks(many, f("zzz"), "x");
    }
    assert.equal(foldStats.misses - before, 0, "1,000 notes + 5,000 task bodies alternate: both stay cached");
  });
});
