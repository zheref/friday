// Regression tests for the M3 review (Codex pass 1). Each suite names the finding it pins.
// (Pass 2's scenarios are in m3-review-2.test.ts.)
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { assigneesForChoice, assignOptions, currentChoice, groupByAssignee } from "../src/lib/assignments.ts";
import { deadlineBucket, deadlineDay, isTimeZone, matchesDue, ymdIn } from "../src/lib/dates.ts";
import { DEFAULT_FILTERS, filterTasks, withFinished } from "../src/lib/filters.ts";
import { MAX_BLOCKS, MAX_TABLE_CELLS, MAX_TABLE_COLS, parseMarkdown, type Block } from "../src/lib/md-parse.ts";
import { renderMarkdown } from "../src/lib/md-render.ts";
import { parseTaskQueryExtras, QueryError } from "../src/lib/query-params.ts";
import type { Decision, Note, Task } from "../src/lib/storage/types.ts";
import { EMPTY_INDEX_STATE, OverviewSaves, ProjectLoads, settlePart, startRound, summarize, TaskStore } from "../src/lib/client-store.ts";
import type { Project } from "../src/lib/storage/types.ts";
import { editDraft, openDraft, rebaseDraft } from "../src/lib/draft.ts";
import { cursorIndex, filterKey, moveCursor, resolveDeepLink, taskChanges } from "../src/lib/workspace-state.ts";

const TS = "2026-12-01T10:00:00.000Z";
let n = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `tsk_r${String(++n).padStart(5, "0")}`,
  projectId: "prj_aaaa1111",
  title: `Task ${n}`,
  body: "",
  status: "pending",
  priority: "medium",
  deadline: null,
  assignees: [],
  tickets: [], category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [],
  createdAt: TS,
  updatedAt: TS,
  ...over,
});
const note = (id: string, projectId: string): Note => ({ id, projectId, title: id, body: "", createdAt: TS, updatedAt: TS });

// ---- finding 2: cross-project note/decision navigation ------------------------------------------

describe("finding 2: a jump to another project's note keeps its target until that project loads", () => {
  const b = note("note_bbbb0001", "prj_bbbb2222");
  const link = { kind: "note" as const, item: b, projectId: b.projectId };

  test("while project A's context is still on screen the link WAITS (is not consumed)", () => {
    assert.equal(resolveDeepLink(link, "prj_aaaa1111", "note"), null);
    assert.equal(resolveDeepLink(link, null, "note"), null, "no context yet");
  });

  test("once B's context arrives the note opens", () => {
    assert.equal(resolveDeepLink(link, "prj_bbbb2222", "note"), b);
  });

  test("a note link never opens a decision, and no link means nothing to do", () => {
    assert.equal(resolveDeepLink(link, "prj_bbbb2222", "decision"), null);
    assert.equal(resolveDeepLink(null, "prj_bbbb2222", "note"), null);
  });
});

// ---- finding 3: stale context vs newer data ------------------------------------------------------

describe("finding 3: stale project context never overwrites newer task data", () => {
  test("out-of-order context loads: only the latest request may apply", () => {
    let selected = "prj_aaaa1111";
    const loads = new ProjectLoads(() => selected);
    const forA = loads.start();
    selected = "prj_bbbb2222";
    const forB = loads.start(); // the user switched to B before A answered
    assert.ok(!loads.accept(forA), "A's late answer is dropped");
    assert.ok(loads.accept(forB));
  });

  test("the task panel uses the NEWER of the context copy and the index copy", () => {
    const store = new TaskStore();
    const old = task({ title: "old", updatedAt: "2026-12-29T09:00:00.000Z" });
    const fresh = { ...old, title: "changed by an agent", updatedAt: "2026-12-29T10:00:00.000Z" };
    store.ingest([fresh]); // the index had the newer copy
    store.ingest([old]); // the context had the older one
    assert.equal(store.confirmedCopy(old), fresh);
    assert.equal(store.confirmedCopy(fresh), fresh);
  });

  test("Save sends ONLY the fields the user edited (the agent's change survives)", () => {
    const startedFrom = task({ title: "t", body: "agent text v1", priority: "low" });
    const agentUpdate = { ...startedFrom, body: "agent text v2", updatedAt: "2026-12-29T10:00:00.000Z" };
    let d = editDraft(openDraft(startedFrom), { priority: "urgent" }); // the user changes priority only
    d = rebaseDraft(d, agentUpdate); // the agent's edit arrives
    assert.equal(d.value.body, "agent text v2", "untouched field follows the newer copy");
    assert.equal(d.value.priority, "urgent", "the user's edit is kept");
    assert.deepEqual(taskChanges(d), { priority: "urgent" });
  });

  test("an edit that matches the latest copy sends nothing; an emptied deadline sends null", () => {
    const t = task({ deadline: "2027-01-01" });
    assert.deepEqual(taskChanges(editDraft(openDraft(t), { deadline: "2027-01-01" })), {});
    assert.deepEqual(taskChanges(editDraft(openDraft(t), { deadline: "" as unknown as null })), { deadline: null });
    assert.deepEqual(taskChanges(editDraft(openDraft(t), { assignees: [{ kind: "agent", name: "x" }] })), { assignees: [{ kind: "agent", name: "x" }] });
  });
});

// ---- finding 4: rapid overview checkbox toggles ---------------------------------------------------

describe("finding 4: overview saves coalesce, never lose a tick", () => {
  function harness(fail: (v: string) => boolean = () => false) {
    const sent: string[] = [];
    const errors: string[] = [];
    let release: (() => void)[] = [];
    let ver = 0;
    const saves = new OverviewSaves(
      (id, v) =>
        new Promise<Project>((res, rej) => {
          sent.push(v);
          release.push(() => (fail(v) ? rej(new Error("503")) : res({ ...project, description: v, updatedAt: `2026-12-29T10:00:00.${String(++ver).padStart(3, "0")}Z` })));
        }),
      (id) => errors.push(id),
    );
    const flush = async () => {
      for (let k = 0; k < 20; k++) {
        const r = release;
        release = [];
        r.forEach((f) => f());
        await new Promise((r2) => setTimeout(r2, 0));
      }
    };
    return { saves, sent, errors, flush };
  }
  const project = { id: "prj_aaaa1111", name: "A", description: "[ ] a [ ] b [ ] c", status: "active", metadata: {}, createdAt: TS, updatedAt: TS } as Project;

  test("two ticks before the first save finishes: the second save carries BOTH", async () => {
    const h = harness();
    void h.saves.push(project, "[x] a [ ] b [ ] c", "toggle");
    void h.saves.push(project, "[x] a [x] b [ ] c", "toggle");
    void h.saves.push(project, "[x] a [x] b [x] c", "toggle"); // coalesces with the previous queued value
    assert.ok(h.saves.busy(project.id));
    assert.equal(h.saves.shown(project), "[x] a [x] b [x] c", "shown at once");
    await h.flush();
    assert.deepEqual(h.sent, ["[x] a [ ] b [ ] c", "[x] a [x] b [x] c"], "one in flight, newest queued");
    assert.ok(!h.saves.busy(project.id));
    assert.equal(h.saves.shown(project), "[x] a [x] b [x] c", "the saved version beats the older loaded project");
  });

  test("a failed save restores the last confirmed value and drops what was built on it", async () => {
    const h = harness((v) => v === "[x] a [ ] b [ ] c");
    void h.saves.push(project, "[x] a [ ] b [ ] c", "toggle");
    void h.saves.push(project, "[x] a [x] b [ ] c", "toggle");
    await h.flush();
    assert.deepEqual(h.errors, [project.id]);
    assert.deepEqual(h.sent, ["[x] a [ ] b [ ] c"]);
    assert.equal(h.saves.shown(project), project.description);
  });

  test("re-sending the confirmed value is a no-op", async () => {
    const h = harness();
    void h.saves.push(project, project.description, "edit");
    await h.flush();
    assert.deepEqual(h.sent, []);
  });
});

// ---- finding 5: Markdown resource exhaustion --------------------------------------------------------

function countBlocks(blocks: Block[]): { blocks: number; cells: number } {
  let b = 0;
  let c = 0;
  const walk = (bs: Block[]) => {
    for (const x of bs) {
      b++;
      if (x.t === "quote") walk(x.c);
      if (x.t === "list") for (const it of x.items) walk(it.c);
      if (x.t === "table") c += x.head.length + x.rows.reduce((s, r) => s + r.length, 0);
    }
  };
  walk(blocks);
  return { blocks: b, cells: c };
}

describe("finding 5: Markdown work is bounded by output budgets, not just source length", () => {
  test("a wide header cannot multiply short rows into 100k cells", () => {
    const src = `${"|a".repeat(1000)}|\n${"|-".repeat(1000)}|\n${"|\n".repeat(1100)}`;
    assert.ok(src.length < 10_000);
    const t0 = performance.now();
    const { cells } = countBlocks(parseMarkdown(src));
    assert.ok(cells <= MAX_TABLE_CELLS, `${cells} cells`);
    const table = parseMarkdown(src)[0];
    assert.equal(table.t, "table");
    assert.equal(table.t === "table" && table.head.length, MAX_TABLE_COLS, "columns capped");
    assert.ok(performance.now() - t0 < 1000);
  });

  test("the cell budget is per document, across many tables", () => {
    const one = `${"|a".repeat(64)}|\n${"|-".repeat(64)}|\n${"|x\n".repeat(50)}\n`;
    const { cells } = countBlocks(parseMarkdown(one.repeat(40)));
    assert.ok(cells <= MAX_TABLE_CELLS, `${cells} cells`);
  });

  test("long runs of blank lines inside a list are linear", () => {
    const src = `- a\n${"\n".repeat(150_000)}  b\n- c`;
    const t0 = performance.now();
    const blocks = parseMarkdown(src);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${ms.toFixed(0)}ms (was quadratic)`);
    assert.equal(blocks[0].t, "list");
    assert.equal(blocks[0].t === "list" && blocks[0].items.length, 2, "the gap still belongs to the list");
  });

  test("many separate runs of blanks in a list stay linear too", () => {
    const src = `- a\n${"\n\n\n\n  x\n".repeat(30_000)}`;
    const t0 = performance.now();
    parseMarkdown(src);
    assert.ok(performance.now() - t0 < 1000);
  });

  test("block count is capped; the remainder is plain text", () => {
    const { blocks } = countBlocks(parseMarkdown("p\n\n".repeat(60_000)));
    assert.ok(blocks <= MAX_BLOCKS + 1, `${blocks} blocks`);
    const items = countBlocks(parseMarkdown("- x\n".repeat(50_000)));
    assert.ok(items.blocks <= MAX_BLOCKS * 2 + 2, `${items.blocks}`);
  });

  test("budgets reset per document (a big render doesn't starve the next one)", () => {
    parseMarkdown(`${"|a".repeat(64)}|\n${"|-".repeat(64)}|\n${"|x\n".repeat(2000)}`);
    const html = renderToStaticMarkup(createElement("div", null, ...renderMarkdown("| a |\n|---|\n| 1 |")));
    assert.match(html, /<td>1<\/td>/);
  });
});

// ---- finding 6: timezones ---------------------------------------------------------------------------

describe("finding 6: datetime deadlines use the viewer's timezone everywhere", () => {
  const dl = "2026-12-30T02:00:00.000Z"; // 21:00 on Dec 29 in Bogotá (UTC−5)

  test("the same instant falls on the viewer's own calendar day", () => {
    assert.equal(deadlineDay(dl, "America/Bogota"), "2026-12-29");
    assert.equal(deadlineDay(dl, "UTC"), "2026-12-30");
    assert.equal(deadlineDay(dl, "Asia/Tokyo"), "2026-12-30");
    assert.equal(deadlineDay("2026-12-30", "America/Bogota"), "2026-12-30", "date-only never shifts");
    assert.equal(ymdIn(new Date("2027-01-01T04:59:59.000Z"), "America/Bogota"), "2026-12-31");
  });

  test("due=today agrees with the caller, not the server: Bogotá includes, UTC excludes", () => {
    assert.ok(matchesDue(dl, "today", "2026-12-29", "America/Bogota"));
    assert.ok(!matchesDue(dl, "today", "2026-12-29", "UTC"));
    assert.equal(deadlineBucket(dl, "2026-12-29", "UTC"), "upcoming");
  });

  test("the API takes ?tz=, validates it, and defaults ?today= to the date THERE", () => {
    const now = new Date("2026-12-30T02:00:00.000Z");
    const p = (s: string) => parseTaskQueryExtras(new URLSearchParams(s), now);
    assert.deepEqual([p("tz=America/Bogota").today, p("tz=America/Bogota").tz], ["2026-12-29", "America/Bogota"]);
    assert.equal(p("tz=UTC").today, "2026-12-30");
    assert.equal(p("tz=UTC&today=2026-12-01").today, "2026-12-01", "an explicit today wins");
    assert.equal(p("").tz, undefined);
    for (const bad of ["Mars/Olympus", "../../etc/passwd", "", "x".repeat(65), "America/Bogota;rm"]) {
      assert.throws(() => p(`tz=${encodeURIComponent(bad)}`), QueryError, bad);
      assert.ok(!isTimeZone(bad), bad);
    }
  });

  test("the task editor's date field shows the same day as the Deadlines view", () => {
    // TaskPanel renders deadlineDay(draft.deadline) (local zone), as the Deadlines view does —
    // not deadline.slice(0, 10), which is the UTC date.
    const local = new Date(2026, 11, 29, 21, 0).toISOString();
    assert.equal(deadlineDay(local), "2026-12-29");
    assert.equal(deadlineDay(local), deadlineDay(local, Intl.DateTimeFormat().resolvedOptions().timeZone));
  });
});

// ---- finding 7: index loading ------------------------------------------------------------------------

describe("finding 7: the workspace index loads in independent parts", () => {
  const ok = (value: unknown[]) => ({ ok: true as const, value });
  const bad = { ok: false as const };
  const round = (prev = EMPTY_INDEX_STATE, n = prev.round + 1) => startRound(prev, n);
  const settleAll = (ix: typeof EMPTY_INDEX_STATE, r: Record<"tasks" | "notes" | "decisions" | "links", { ok: true; value: unknown[] } | { ok: false }>) =>
    (Object.keys(r) as (keyof typeof r)[]).reduce((acc, k) => settlePart(acc, acc.round, k, r[k]), ix);

  test("a failed /links still lets the task views render", () => {
    const ix = settleAll(round(), { tasks: ok([task()]), notes: ok([]), decisions: ok([]), links: bad });
    assert.ok(ix.data.tasks);
    assert.equal(summarize(ix), "partial", "search knows it's incomplete");
    assert.equal(ix.data.links, null);
  });

  test("a failed retry keeps the previous data; a successful one clears the failure", () => {
    const t = task();
    const first = settleAll(round(), { tasks: ok([t]), notes: ok([]), decisions: ok([]), links: ok([]) });
    const second = settleAll(round(first), { tasks: bad, notes: ok([]), decisions: ok([]), links: ok([]) });
    assert.deepEqual(second.data.tasks, [t], "stale beats nothing");
    assert.equal(second.status.tasks, "failed");
    const third = settleAll(round(second), { tasks: ok([t]), notes: ok([]), decisions: ok([]), links: ok([]) });
    assert.equal(summarize(third), "complete");
  });

  test("tasks failing on the first load is a visible error, not endless loading", () => {
    const ix = settleAll(round(), { tasks: bad, notes: bad, decisions: bad, links: bad });
    assert.equal(ix.data.tasks, null);
    assert.equal(ix.status.tasks, "failed");
    assert.equal(summarize(ix), "partial");
  });
});

// ---- finding 8: keyboard cursor --------------------------------------------------------------------

describe("finding 8: opening a task doesn't move the keyboard cursor", () => {
  test("?task= (and ?p=, ?view=) don't change the filter key", () => {
    const base = new URLSearchParams("p=prj_aaaa1111&who=agent&due=week");
    const opened = new URLSearchParams(base);
    opened.set("task", "tsk_x0000005");
    assert.equal(filterKey(opened), filterKey(base));
    opened.set("view", "deadlines");
    assert.equal(filterKey(opened), filterKey(base));
    opened.set("due", "today");
    assert.notEqual(filterKey(opened), filterKey(base), "a real filter change does");
  });

  test("the cursor follows a task id: j×4, open, close, x hits the fifth task", () => {
    const list = Array.from({ length: 8 }, () => task());
    let sel: string | null = null;
    for (let i = 0; i < 4; i++) sel = moveCursor(list, sel, 1);
    assert.equal(cursorIndex(list, sel), 4);
    // Opening/closing re-renders the list (new array, same tasks): the cursor stays put.
    const rerendered = list.map((t) => ({ ...t }));
    assert.equal(rerendered[cursorIndex(rerendered, sel)].id, list[4].id);
  });

  test("the cursor survives rows above it disappearing, and clamps at the ends", () => {
    const list = Array.from({ length: 5 }, () => task());
    const sel = list[3].id;
    assert.equal(cursorIndex(list.slice(2), sel), 1, "still on the same task");
    assert.equal(cursorIndex(list, "tsk_gone"), 0);
    assert.equal(moveCursor(list, list[4].id, 1), list[4].id);
    assert.equal(moveCursor(list, null, -1), list[0].id);
    assert.equal(moveCursor([], null, 1), null);
  });
});

// ---- finding 9: assignment counts -------------------------------------------------------------------

describe("finding 9: Assignments counts done tasks by default", () => {
  const claude = { kind: "agent" as const, name: "claude" };
  const tasks = [task({ assignees: [claude] }), ...Array.from({ length: 5 }, () => task({ status: "completed", assignees: [claude] }))];

  test("one open + five done reads 1 open · 5 done (not 0 done)", () => {
    const g = groupByAssignee(filterTasks(tasks, withFinished(DEFAULT_FILTERS), "2026-12-29")).find((x) => x.key === "agent")!;
    assert.deepEqual([g.openCount, g.doneCount], [1, 5]);
    assert.equal(g.buckets[0].done.length, 5, "the per-agent reveal has rows to show");
  });

  test("an explicit status filter keeps its meaning", () => {
    const f = withFinished({ ...DEFAULT_FILTERS, status: ["pending"] });
    assert.deepEqual(f.status, ["pending"]);
    assert.equal(f.done, false);
    const g = groupByAssignee(filterTasks(tasks, f, "2026-12-29")).find((x) => x.key === "agent")!;
    assert.deepEqual([g.openCount, g.doneCount], [1, 0]);
  });
});

// ---- finding 10: canonical assignee identity --------------------------------------------------------

describe("finding 10: reassign picker values are canonical (case-insensitive)", () => {
  const lower = task({ assignees: [{ kind: "agent", name: "claude" }] });
  const upper = task({ assignees: [{ kind: "agent", name: "Claude" }] });
  const opts = assignOptions([lower, upper]);

  test("claude and Claude are one option, and both tasks select it", () => {
    const agents = opts.filter((o) => o.kind === "agent");
    assert.equal(agents.length, 1);
    assert.equal(currentChoice(lower), agents[0].value);
    assert.equal(currentChoice(upper), agents[0].value, "previously agent:Claude matched no option");
    assert.ok(opts.some((o) => o.value === currentChoice(upper)));
  });

  test("display keeps the original spelling; reassigning keeps the task's own spelling", () => {
    assert.equal(opts.find((o) => o.kind === "agent")!.name, "claude");
    assert.deepEqual(assigneesForChoice("agent:claude", upper, opts), [{ kind: "agent", name: "Claude" }]);
    const fresh = task({ assignees: [{ kind: "person", name: "Ana" }] });
    assert.deepEqual(assigneesForChoice("agent:claude", fresh, opts), [{ kind: "agent", name: "claude" }], "picker spelling for a new assignee");
    const withAna = assignOptions([task({ assignees: [{ kind: "person", name: "Ana María" }] })]);
    assert.deepEqual(assigneesForChoice("person:ana maría", task(), withAna), [{ kind: "person", name: "Ana María" }]);
  });
});
