import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { assigneesForChoice, assignOptions, currentChoice, groupByAssignee, ownerLabel } from "../src/lib/assignments.ts";
import { adjacentColumn, columnFor, groupForBoard, isMove, KeyedSerialQueue, OptimisticTasks, type TaskPatch } from "../src/lib/board.ts";
import { addDays, daysBetween, deadlineBucket, deadlineDay, deadlineLabel, groupByDeadline, isYmd, localYmd, matchesDue } from "../src/lib/dates.ts";
import { activeFilterCount, DEFAULT_FILTERS, filterTasks, filtersFromParams, filtersToParams, matchesWho, type TaskFilters } from "../src/lib/filters.ts";
import { parseSearchQuery, parseTaskQueryExtras, QueryError } from "../src/lib/query-params.ts";
import { buildSearchDocs, fold, highlightRuns, makeSnippet, matchToken, searchDocs } from "../src/lib/search.ts";
import type { Assignee, Decision, Note, Project, ProjectLink, Task } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

const TODAY = "2026-12-29";
const TS = "2026-12-01T10:00:00.000Z";

let n = 0;
function task(over: Partial<Task> = {}): Task {
  n++;
  return {
    id: `tsk_t${String(n).padStart(4, "0")}`,
    projectId: "prj_aaaa1111",
    title: `Task ${n}`,
    body: "",
    status: "todo",
    priority: "medium",
    deadline: null,
    assignees: [],
    createdAt: TS,
    updatedAt: TS,
    ...over,
  };
}
const project = (id: string, name: string, description = ""): Project => ({ id, name, description, status: "active", metadata: {}, createdAt: TS, updatedAt: TS });
const filters = (over: Partial<TaskFilters> = {}): TaskFilters => ({ ...DEFAULT_FILTERS, ...over });
const ids = (ts: { id: string }[]) => ts.map((t) => t.id);

// ---- deadlines ------------------------------------------------------------------------

describe("deadline bucketing", () => {
  test("calendar arithmetic is whole days, across months, years and DST", () => {
    assert.equal(daysBetween("2026-12-29", "2027-01-05"), 7);
    assert.equal(daysBetween("2027-03-27", "2027-03-29"), 2); // EU DST switch
    assert.equal(daysBetween("2026-11-01", "2026-10-31"), -1);
    assert.equal(addDays("2026-12-29", 7), "2027-01-05");
    assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  });

  test("isYmd only accepts real calendar dates", () => {
    for (const ok of ["2026-12-29", "2028-02-29"]) assert.ok(isYmd(ok), ok);
    for (const bad of ["2027-02-29", "2026-13-01", "2026-00-10", "2026-1-01", "26-01-01", "2026-12-29T00:00:00Z", "", null]) assert.ok(!isYmd(bad), String(bad));
  });

  test("buckets: overdue / today / upcoming (≤7d) / later / none", () => {
    const cases: [string | null, string][] = [
      ["2026-12-28", "overdue"],
      ["2025-01-01", "overdue"],
      [TODAY, "today"],
      ["2026-12-30", "upcoming"],
      ["2027-01-05", "upcoming"], // exactly 7 days
      ["2027-01-06", "later"],
      [null, "none"],
      ["", "none"],
      ["not a date", "none"],
      ["2027-02-30", "none"],
    ];
    for (const [d, want] of cases) assert.equal(deadlineBucket(d, TODAY), want, String(d));
  });

  test("a datetime deadline falls on its LOCAL calendar day", () => {
    const local = new Date(2026, 11, 29, 23, 30); // 23:30 local time today
    assert.equal(deadlineDay(local.toISOString()), "2026-12-29");
    assert.equal(deadlineBucket(local.toISOString(), "2026-12-29"), "today");
    assert.equal(localYmd(new Date(2027, 0, 5, 0, 0)), "2027-01-05");
    assert.equal(deadlineDay("2026-12-29T99:00:00Z"), null);
  });

  test("groups sort by date, then priority, then title", () => {
    const a = task({ title: "b", deadline: "2026-12-30", priority: "low" });
    const b = task({ title: "a", deadline: "2026-12-30", priority: "urgent" });
    const c = task({ title: "c", deadline: "2026-12-31", priority: "urgent" });
    const d = task({ title: "late", deadline: "2026-12-01" });
    const e = task({ title: "none" });
    const g = groupByDeadline([a, c, d, b, e], TODAY);
    assert.deepEqual(ids(g.upcoming), ids([b, a, c]));
    assert.deepEqual(ids(g.overdue), ids([d]));
    assert.deepEqual(ids(g.none), ids([e]));
    assert.deepEqual(g.today, []);
    assert.deepEqual(g.later, []);
  });

  test("due filter values: week = today through +7 days", () => {
    assert.ok(matchesDue(TODAY, "week", TODAY));
    assert.ok(matchesDue("2027-01-05", "week", TODAY));
    assert.ok(!matchesDue("2027-01-06", "week", TODAY));
    assert.ok(!matchesDue("2026-12-28", "week", TODAY), "overdue is its own bucket");
    assert.ok(matchesDue(null, "none", TODAY));
    assert.ok(matchesDue("2026-12-28", "overdue", TODAY));
    assert.ok(matchesDue("anything", "all", TODAY));
  });

  test("labels count days for overdue and near deadlines", () => {
    assert.deepEqual(deadlineLabel("2026-12-26", TODAY), { text: "2026-12-26 · 3d overdue", tone: "text-danger" });
    assert.equal(deadlineLabel(TODAY, TODAY)?.text, "2026-12-29 · today");
    assert.equal(deadlineLabel("2026-12-30", TODAY)?.text, "2026-12-30 · tomorrow");
    assert.equal(deadlineLabel("2027-02-01", TODAY)?.tone, "text-muted");
    assert.equal(deadlineLabel(null, TODAY), null);
  });
});

// ---- filters --------------------------------------------------------------------------

describe("task filters", () => {
  const me: Assignee = { kind: "self", name: "me" };
  const claude: Assignee = { kind: "agent", name: "claude" };
  const ana: Assignee = { kind: "person", name: "Ana" };
  const t1 = task({ title: "Wire the API", status: "in_progress", priority: "high", assignees: [me, claude], deadline: "2026-12-28" });
  const t2 = task({ title: "Design review", status: "todo", priority: "low", assignees: [ana], deadline: TODAY });
  const t3 = task({ title: "Ship release", status: "done", priority: "urgent", assignees: [claude], deadline: "2027-01-02" });
  const t4 = task({ title: "Refactor storage", status: "blocked", priority: "medium", body: "Blocked on the café migration", deadline: null });
  const t5 = task({ title: "Old idea", status: "cancelled", priority: "low" });
  const all = [t1, t2, t3, t4, t5];

  test("defaults hide finished tasks; done=1 shows them", () => {
    assert.deepEqual(ids(filterTasks(all, filters(), TODAY)), ids([t1, t2, t4]));
    assert.deepEqual(ids(filterTasks(all, filters({ done: true }), TODAY)), ids(all));
  });

  test("explicit statuses override the done toggle", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ status: ["done", "blocked"] }), TODAY)), ids([t3, t4]));
    assert.deepEqual(ids(filterTasks(all, filters({ status: ["cancelled"] }), TODAY)), ids([t5]));
  });

  test("priority is a set", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ priority: ["high", "urgent"], done: true }), TODAY)), ids([t1, t3]));
  });

  test("assignee type: self / agents / people / unassigned", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ who: "self" }), TODAY)), ids([t1]));
    assert.deepEqual(ids(filterTasks(all, filters({ who: "agent", done: true }), TODAY)), ids([t1, t3]));
    assert.deepEqual(ids(filterTasks(all, filters({ who: "person" }), TODAY)), ids([t2]));
    assert.deepEqual(ids(filterTasks(all, filters({ who: "unassigned" }), TODAY)), ids([t4]));
    assert.ok(matchesWho(t4, "all"));
  });

  test("deadline bucket filter", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ due: "overdue" }), TODAY)), ids([t1]));
    assert.deepEqual(ids(filterTasks(all, filters({ due: "today" }), TODAY)), ids([t2]));
    assert.deepEqual(ids(filterTasks(all, filters({ due: "week", done: true }), TODAY)), ids([t2, t3]));
    assert.deepEqual(ids(filterTasks(all, filters({ due: "none" }), TODAY)), ids([t4]));
  });

  test("text matches title, body and assignee names; accents and case folded; all words required", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ q: "API" }), TODAY)), ids([t1]));
    assert.deepEqual(ids(filterTasks(all, filters({ q: "cafe" }), TODAY)), ids([t4]));
    assert.deepEqual(ids(filterTasks(all, filters({ q: "@ana" }), TODAY)), ids([t2]));
    assert.deepEqual(ids(filterTasks(all, filters({ q: "claude wire" }), TODAY)), ids([t1]));
    assert.deepEqual(ids(filterTasks(all, filters({ q: "claude design" }), TODAY)), []);
  });

  test("filters combine (AND)", () => {
    assert.deepEqual(ids(filterTasks(all, filters({ who: "agent", priority: ["high"], due: "overdue" }), TODAY)), ids([t1]));
  });

  test("active filter count", () => {
    assert.equal(activeFilterCount(DEFAULT_FILTERS), 0);
    assert.equal(activeFilterCount(filters({ q: " x ", who: "agent", due: "week" })), 3);
    assert.equal(activeFilterCount(filters({ q: "   " })), 0);
  });
});

describe("filter state ⇄ URL", () => {
  test("round-trips, and defaults leave no keys behind", () => {
    const f = filters({ q: "ship it", status: ["todo", "blocked"], priority: ["urgent"], who: "agent", due: "week", done: true });
    const p = filtersToParams(f, new URLSearchParams("p=prj_aaaa1111&view=deadlines"));
    assert.equal(p.get("p"), "prj_aaaa1111", "unrelated keys survive");
    assert.equal(p.get("view"), "deadlines");
    assert.deepEqual(filtersFromParams(p), f);
    const cleared = filtersToParams(DEFAULT_FILTERS, p);
    assert.equal(cleared.toString(), "p=prj_aaaa1111&view=deadlines");
  });

  test("hand-edited or hostile URLs degrade to defaults, never throw", () => {
    const f = filtersFromParams(new URLSearchParams("status=todo,nope,todo,<script>&priority=URGENT&who=root&due=yesterday&done=true&q=" + "x".repeat(500)));
    assert.deepEqual(f.status, ["todo"]);
    assert.deepEqual(f.priority, []);
    assert.equal(f.who, "all");
    assert.equal(f.due, "all");
    assert.equal(f.done, false, 'only "1" turns done on');
    assert.equal(f.q.length, 200);
  });
});

// ---- search ---------------------------------------------------------------------------

describe("workspace search", () => {
  const atlas = project("prj_atlas001", "Atlas Mobile", "The iOS + Android app");
  const api = project("prj_apis0001", "Platform API", "Change feed and auth");
  const tasks = [
    task({ id: "tsk_auth0001", projectId: api.id, title: "Rotate auth tokens", body: "Use the vault", assignees: [{ kind: "agent", name: "claude" }] }),
    task({ id: "tsk_sync0001", projectId: atlas.id, title: "Offline sync", body: "Needs the change feed from the API" }),
    task({ id: "tsk_frdy0001", projectId: atlas.id, title: "Friday dashboard polish" }),
  ];
  const notes: Note[] = [{ id: "note_meet0001", projectId: atlas.id, title: "Kickoff meeting", body: "Decided to defer the widget.\nRésumé of risks: auth.", createdAt: TS, updatedAt: TS }];
  const decisions: Decision[] = [
    { id: "dec_sqlt0001", projectId: api.id, title: "Use SQLite", status: "accepted", context: "Local first", decision: "node:sqlite, WAL mode", consequences: "", decidedAt: null, createdAt: TS, updatedAt: TS },
  ];
  const links: ProjectLink[] = [{ id: "lnk_dep00001", fromProjectId: atlas.id, toProjectId: api.id, kind: "depends_on", note: "Offline sync needs the change feed", createdAt: TS }];
  const docs = buildSearchDocs({ projects: [atlas, api], tasks, notes, decisions, links });

  test("documents cover every searchable type", () => {
    assert.deepEqual([...new Set(docs.map((d) => d.type))].sort(), ["decision", "link", "note", "project", "task"]);
    const link = docs.find((d) => d.type === "link")!;
    assert.equal(link.title, "Atlas Mobile depends on Platform API");
  });

  test("substring and prefix matches rank first; titles beat bodies", () => {
    const hits = searchDocs(docs, "sync");
    assert.equal(hits[0].doc.id, "tsk_sync0001");
    assert.deepEqual(hits[0].titleIndices, [8, 9, 10, 11]);
    const auth = searchDocs(docs, "auth").map((h) => h.doc.id);
    assert.equal(auth[0], "tsk_auth0001", "title match first");
    assert.ok(auth.includes("prj_apis0001"), "project description");
    assert.ok(auth.includes("note_meet0001"), "note body");
  });

  test("fuzzy subsequences find things you half-remember", () => {
    assert.equal(searchDocs(docs, "frdy")[0]?.doc.id, "tsk_frdy0001");
    assert.equal(searchDocs(docs, "atmob")[0]?.doc.id, "prj_atlas001");
    assert.deepEqual(searchDocs(docs, "zzqx"), []);
  });

  test("a substring match always outranks a fuzzy one", () => {
    const s = matchToken("api", "Platform API")!;
    const f = matchToken("api", "a pretty idea")!;
    assert.ok(s.score > f.score);
  });

  test("every word must match somewhere; accents and case fold", () => {
    assert.deepEqual(ids(searchDocs(docs, "resume risks").map((h) => h.doc)), ["note_meet0001"]);
    assert.deepEqual(ids(searchDocs(docs, "SQLITE wal").map((h) => h.doc)), ["dec_sqlt0001"]);
    assert.deepEqual(searchDocs(docs, "sqlite android"), []);
    assert.equal(fold("Ünïcödé"), "unicode");
    assert.equal(fold("Ünïcödé").length, "Ünïcödé".length);
  });

  test("assignee names and link notes are searchable", () => {
    assert.equal(searchDocs(docs, "@claude")[0]?.doc.id, "tsk_auth0001");
    assert.ok(searchDocs(docs, "change feed").some((h) => h.doc.type === "link"));
  });

  test("type and project scoping (a link belongs to both of its ends)", () => {
    assert.deepEqual([...new Set(searchDocs(docs, "feed", { types: ["link"] }).map((h) => h.doc.type))], ["link"]);
    const inApi = searchDocs(docs, "feed", { projectId: api.id }).map((h) => h.doc.type);
    assert.ok(inApi.includes("link"), "incoming link counts for the target project");
    assert.ok(!searchDocs(docs, "dashboard", { projectId: api.id }).length);
  });

  test("limits, empty queries and snippets", () => {
    assert.equal(searchDocs(docs, "a", { limit: 2 }).length, 2);
    assert.deepEqual(searchDocs(docs, "   "), []);
    const note = searchDocs(docs, "widget")[0];
    assert.equal(note.doc.id, "note_meet0001");
    assert.match(note.snippet, /widget/);
    assert.doesNotMatch(note.snippet, /\n/, "snippets are one line");
    const runs = highlightRuns(note.snippet, note.snippetIndices);
    assert.deepEqual(runs.filter((r) => r.hit).map((r) => r.text), ["widget"]);
    const long = makeSnippet(`${"x ".repeat(200)}needle${" y".repeat(200)}`, ["needle"], 400);
    assert.ok(long.snippet.startsWith("…") && long.snippet.endsWith("…"));
  });

  test("ranking is fast enough to run on every keystroke", () => {
    const many = Array.from({ length: 5000 }, (_, i) => task({ title: `Task number ${i} about ${i % 7 ? "sync" : "auth"}`, body: "lorem ipsum ".repeat(30) }));
    const big = buildSearchDocs({ projects: [atlas], tasks: many });
    const t0 = performance.now();
    for (const q of ["s", "sy", "syn", "sync", "sync 4", "nmbr"]) searchDocs(big, q);
    const ms = (performance.now() - t0) / 6;
    assert.ok(ms < 150, `${ms.toFixed(1)}ms per query`);
  });
});

// ---- board & optimistic updates -----------------------------------------------------------

describe("board columns", () => {
  test("cancelled lives in Done (hidden unless asked)", () => {
    const ts = [task({ status: "todo" }), task({ status: "cancelled" }), task({ status: "done" }), task({ status: "blocked" })];
    const cols = groupForBoard(ts);
    assert.deepEqual(Object.keys(cols), ["todo", "in_progress", "blocked", "done"]);
    assert.equal(cols.done.length, 1);
    assert.equal(groupForBoard(ts, { showCancelled: true }).done.length, 2);
    assert.equal(columnFor("cancelled"), "done");
  });

  test("keyboard moves step one column and stop at the edges", () => {
    assert.equal(adjacentColumn("todo", 1), "in_progress");
    assert.equal(adjacentColumn("todo", -1), null);
    assert.equal(adjacentColumn("done", 1), null);
    assert.equal(adjacentColumn("cancelled", -1), "blocked");
    assert.ok(!isMove(task({ status: "cancelled" }), "done"), "dropping a cancelled task on Done changes nothing");
    assert.ok(isMove(task({ status: "todo" }), "done"));
  });
});

describe("optimistic task updates (regression: overlapping mutations)", () => {
  const server = (t: Task, patch: TaskPatch, stamp: string): Task => ({ ...t, ...patch, updatedAt: stamp });

  test("two overlapping patches that both FAIL end at the original value", () => {
    const o = new OptimisticTasks();
    const a = task({ status: "todo" });
    const p1 = o.begin(a, { status: "in_progress" });
    const p2 = o.begin(p1.display, { status: "done" });
    assert.equal(p2.display.status, "done");
    assert.equal(o.fail(a.id, p1.seq)?.status, "done", "the newer pending patch still shows");
    assert.equal(o.fail(a.id, p2.seq)?.status, "todo", "not the intermediate in_progress");
    assert.equal(o.pending(a.id), 0);
  });

  test("status then deadline, both SUCCEED in order: both changes stay", () => {
    const o = new OptimisticTasks();
    const a = task({ status: "todo", deadline: null });
    const p1 = o.begin(a, { status: "done" });
    const p2 = o.begin(p1.display, { deadline: "2027-01-01" });
    // The first answer predates the second patch: it must not drop the pending deadline.
    const s1 = server(a, { status: "done" }, "2026-12-29T10:00:00.001Z");
    const after1 = o.succeed(a.id, p1.seq, s1)!;
    assert.equal(after1.status, "done");
    assert.equal(after1.deadline, "2027-01-01");
    const s2 = server(s1, { deadline: "2027-01-01" }, "2026-12-29T10:00:00.002Z");
    assert.deepEqual(o.succeed(a.id, p2.seq, s2), s2);
  });

  test("first fails, second succeeds; and first succeeds, second fails", () => {
    const o = new OptimisticTasks();
    const a = task({ status: "todo", priority: "low" });
    const p1 = o.begin(a, { status: "blocked" });
    const p2 = o.begin(p1.display, { priority: "urgent" });
    const shown = o.fail(a.id, p1.seq)!;
    assert.deepEqual([shown.status, shown.priority], ["todo", "urgent"]);
    const s2 = server(a, { priority: "urgent" }, "2026-12-29T10:00:00.003Z");
    assert.deepEqual(o.succeed(a.id, p2.seq, s2), s2);

    const b = task({ status: "todo", priority: "low" });
    const q1 = o.begin(b, { status: "in_progress" });
    const q2 = o.begin(q1.display, { priority: "high" });
    const sb = server(b, { status: "in_progress" }, "2026-12-29T10:00:00.004Z");
    o.succeed(b.id, q1.seq, sb);
    assert.deepEqual(o.fail(b.id, q2.seq), sb, "keeps the confirmed status, drops the failed priority");
  });

  test("REVERSED response order: an older answer after a newer one is ignored", () => {
    const o = new OptimisticTasks();
    const a = task({ status: "todo" });
    const p1 = o.begin(a, { status: "in_progress" });
    const p2 = o.begin(p1.display, { status: "done" });
    const s2 = server(a, { status: "done" }, "2026-12-29T10:00:00.006Z");
    assert.equal(o.succeed(a.id, p2.seq, s2)?.status, "done");
    const s1 = server(a, { status: "in_progress" }, "2026-12-29T10:00:00.005Z");
    // p1's ledger entry is gone; a late answer for it can't move the card back.
    assert.equal(o.succeed(a.id, p1.seq, s1), null);
  });

  test("a refresh during a pending patch replays the patch on the fresh copy", () => {
    const o = new OptimisticTasks();
    const a = task({ status: "todo", title: "old" });
    o.begin(a, { status: "done" });
    const fresh = { ...a, title: "renamed by an agent", updatedAt: "2026-12-29T11:00:00.000Z" };
    const shown = o.overlayAll([fresh])[0];
    assert.equal(shown.status, "done", "the pending move survives the refresh");
    assert.equal(shown.title, "renamed by an agent", "and so does the newer server data");
    const untouched = task();
    assert.equal(o.overlayAll([untouched])[0], untouched);
  });

  test("assignee patches replay by value", () => {
    const o = new OptimisticTasks();
    const a = task();
    const p = o.begin(a, { assignees: [{ kind: "agent", name: "codex" }] });
    assert.deepEqual(p.display.assignees, [{ kind: "agent", name: "codex" }]);
    assert.deepEqual(o.fail(a.id, p.seq)?.assignees, []);
  });

  test("a task's PATCHes run one at a time, in submission order, even when one fails", async () => {
    const q = new KeyedSerialQueue();
    const log: string[] = [];
    const job = (name: string, ms: number, fail = false) => () =>
      new Promise<string>((res, rej) => setTimeout(() => (log.push(name), fail ? rej(new Error(name)) : res(name)), ms));
    const r = await Promise.allSettled([q.run("t1", job("a1", 30, true)), q.run("t1", job("a2", 1)), q.run("t2", job("b1", 5)), q.run("t1", job("a3", 1))]);
    assert.deepEqual(log, ["b1", "a1", "a2", "a3"], "t1 serialized; t2 independent");
    assert.deepEqual(r.map((x) => x.status), ["rejected", "fulfilled", "fulfilled", "fulfilled"]);
  });
});

// ---- assignments ------------------------------------------------------------------------

describe("assignments grouping and reassignment", () => {
  const me: Assignee = { kind: "self", name: "Sam" };
  const t1 = task({ status: "todo", assignees: [me, { kind: "agent", name: "claude" }] });
  const t2 = task({ status: "done", assignees: [{ kind: "agent", name: "Claude" }] });
  const t3 = task({ status: "in_progress", assignees: [{ kind: "agent", name: "codex" }] });
  const t4 = task({ status: "blocked", assignees: [{ kind: "person", name: "Ana" }] });
  const t5 = task({ status: "todo", assignees: [] });
  const t6 = task({ status: "cancelled", assignees: [] });
  const groups = groupByAssignee([t1, t2, t3, t4, t5, t6]);
  const g = (k: string) => groups.find((x) => x.key === k)!;

  test("groups: You / AI agents / People / Unassigned, with open vs done counts", () => {
    assert.deepEqual(groups.map((x) => x.key), ["self", "agent", "person", "unassigned"]);
    assert.deepEqual([g("self").openCount, g("self").doneCount], [1, 0]);
    assert.deepEqual([g("agent").openCount, g("agent").doneCount], [2, 1]);
    assert.deepEqual([g("person").openCount, g("person").doneCount], [1, 0]);
    assert.deepEqual([g("unassigned").openCount, g("unassigned").doneCount], [1, 0], "cancelled counts in neither");
  });

  test("agents are bucketed by name, case-insensitively, busiest first", () => {
    const names = g("agent").buckets.map((b) => [b.name, b.open.length, b.done.length]);
    assert.deepEqual(names, [["claude", 1, 1], ["codex", 1, 0]]);
  });

  test("a multi-assignee task shows under each assignee but counts once per group", () => {
    const multi = task({ assignees: [{ kind: "agent", name: "a" }, { kind: "agent", name: "b" }] });
    const ag = groupByAssignee([multi]).find((x) => x.key === "agent")!;
    assert.equal(ag.buckets.length, 2);
    assert.equal(ag.openCount, 1);
  });

  test("reassign options come from the workspace; self and unassigned first", () => {
    const opts = assignOptions([t1, t2, t3, t4]);
    assert.deepEqual(opts.map((o) => o.value), ["self", "unassigned", "agent:claude", "agent:codex", "person:ana"]);
  });

  test("choices map to assignee lists (and keep the owner's own name)", () => {
    assert.equal(currentChoice(t5), "unassigned");
    assert.equal(currentChoice(t3), "agent:codex");
    assert.equal(currentChoice(t1), "", "several assignees");
    assert.deepEqual(assigneesForChoice("unassigned", t1), []);
    assert.deepEqual(assigneesForChoice("self", t1), [{ kind: "self", name: "Sam" }]);
    assert.deepEqual(assigneesForChoice("self", t5), [{ kind: "self", name: "me" }]);
    assert.deepEqual(assigneesForChoice("person:Ana Ruiz", t5), [{ kind: "person", name: "Ana Ruiz" }]);
    assert.deepEqual(assigneesForChoice("agent:claude:v2", t5), [{ kind: "agent", name: "claude:v2" }]);
    for (const bad of ["", "root:x", "agent:", ":x", `agent:${"x".repeat(121)}`]) assert.equal(assigneesForChoice(bad, t5), null, bad);
  });

  test("owner label: the owner's own self-name, else You", () => {
    assert.equal(ownerLabel([t1]), "Sam");
    assert.equal(ownerLabel([task({ assignees: [{ kind: "self", name: "me" }] })]), "You");
    assert.equal(ownerLabel([]), "You");
  });
});

// ---- API query parameters -----------------------------------------------------------------

describe("API query parameters (GET /tasks, GET /search)", () => {
  const p = (s: string) => new URLSearchParams(s);
  const err = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof QueryError && re.test((e as Error).message));

  test("tasks: priority, due, today and assignee=none", () => {
    const now = new Date(2026, 11, 29, 12);
    assert.deepEqual(parseTaskQueryExtras(p(""), now), { priority: undefined, due: undefined, today: "2026-12-29", tz: undefined, unassigned: false });
    assert.deepEqual(parseTaskQueryExtras(p("priority=high,urgent,high&due=week&today=2027-01-02&assignee=none"), now), {
      priority: ["high", "urgent"],
      due: "week",
      today: "2027-01-02",
      tz: undefined,
      unassigned: true,
    });
    assert.equal(parseTaskQueryExtras(p("due=all"), now).due, undefined);
    assert.equal(parseTaskQueryExtras(p("assignee=agent"), now).unassigned, false);
  });

  test("tasks: invalid values are a 400, never silently ignored", () => {
    err(() => parseTaskQueryExtras(p("priority=critical")), /priority/);
    err(() => parseTaskQueryExtras(p("priority=")), /priority/);
    err(() => parseTaskQueryExtras(p("due=soon")), /due/);
    err(() => parseTaskQueryExtras(p("today=2027-02-30")), /today/);
    err(() => parseTaskQueryExtras(p("today=tomorrow")), /today/);
  });

  test("search: q required and bounded; types, projectId and limit validated", () => {
    assert.deepEqual(parseSearchQuery(p("q=%20sync%20")), { q: "sync", types: undefined, projectId: undefined, limit: 50 });
    assert.deepEqual(parseSearchQuery(p("q=x&types=task,note&projectId=prj_abcd1234&limit=200")), { q: "x", types: ["task", "note"], projectId: "prj_abcd1234", limit: 200 });
    err(() => parseSearchQuery(p("")), /required/);
    err(() => parseSearchQuery(p("q=%20%20")), /required/);
    err(() => parseSearchQuery(p(`q=${"x".repeat(201)}`)), /200/);
    err(() => parseSearchQuery(p("q=x&types=task,secret")), /types/);
    err(() => parseSearchQuery(p("q=x&projectId=tsk_abcd1234")), /projectId/);
    for (const l of ["0", "201", "-1", "1.5", "abc", "99999"]) err(() => parseSearchQuery(p(`q=x&limit=${l}`)), /limit/);
  });
});

describe("storage: new task filters (priority, unassigned)", () => {
  let ts: TempStore;
  beforeEach(() => (ts = tempStore()));
  afterEach(() => ts.cleanup());

  test("priority and unassigned filter in SQL, combined with the existing ones", async () => {
    const s = ts.store;
    const prj = await s.createProject({ name: "P" });
    const a = await s.createTask({ projectId: prj.id, title: "a", priority: "urgent", assignees: [{ kind: "agent", name: "claude" }] });
    const b = await s.createTask({ projectId: prj.id, title: "b", priority: "high" });
    const c = await s.createTask({ projectId: prj.id, title: "c", priority: "low", status: "done" });
    const set = async (f: Parameters<typeof s.listTasks>[0]) => (await s.listTasks(f)).map((t) => t.title).sort();
    assert.deepEqual(await set({ priority: ["urgent", "high"] }), ["a", "b"]);
    assert.deepEqual(await set({ unassigned: true }), ["b", "c"]);
    assert.deepEqual(await set({ unassigned: true, status: ["done"] }), ["c"]);
    assert.deepEqual(await set({ priority: ["urgent"], assignee: { kind: "agent" } }), ["a"]);
    assert.deepEqual(await set({ priority: ["low"], unassigned: true, projectId: prj.id }), ["c"]);
    void a;
    void b;
    void c;
  });
});
