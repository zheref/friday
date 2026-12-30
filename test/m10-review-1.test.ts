// M10 review, pass 1 — one describe per finding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DueGroups } from "../src/components/Recurring.tsx";
import { BackupValidationError, validateBackup } from "../src/lib/backup.ts";
import { WorkspaceEpoch } from "../src/lib/client-store.ts";
import { openBlockers, withBlockers } from "../src/lib/history.ts";
import { type Editing, type InlineField, type PanelState, saveOpen, VIEWING } from "../src/lib/inline-edit.ts";
import { activeOccurrence, dueOccurrences, type RecurringItem, type RecurringOccurrence } from "../src/lib/recurring.ts";
import { closePane, DueList, RecurringSignal } from "../src/lib/recurring-due.ts";
import type { Subtask, TaskHistoryEntry, ViewMode } from "../src/lib/storage/types.ts";
import { closeSent, MAX_SUBTASKS, SubtaskEdits, withSubtask } from "../src/lib/subtasks.ts";
import { ViewModes } from "../src/lib/view-mode.ts";
import { isolateWorkspace, tempStore } from "./helpers.ts";

const TS = "2026-12-29T00:00:00.000Z";
const noop = () => {};
const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const tick = () => new Promise((r) => setTimeout(r));
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

describe("1 [P1] · a card's toggle never means a coming day", () => {
  const item: RecurringItem = { id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Check", notes: "", cadence: "daily", weekdays: [], monthDay: null, timeOfDay: null, timezone: "UTC", active: true, scheduledSince: TS, createdAt: TS, updatedAt: TS };
  const now = new Date("2026-12-29T12:00:00.000Z");
  const occ = (periodKey: string, status: "done" | "skipped"): RecurringOccurrence => ({ id: `occ_${periodKey}`, recurringItemId: item.id, periodKey, status, note: "keep me", actedAt: TS });
  for (const status of ["done", "skipped"] as const)
    test(`tomorrow ${status} ahead of time: today stays the one to toggle`, () => {
      const due = dueOccurrences([item], [occ("2026-12-30", status)], now, "week");
      const active = activeOccurrence(due)!;
      assert.deepEqual([active.periodKey, active.state], ["2026-12-29", "due"]);
      assert.equal(activeOccurrence(due.filter((d) => d.periodKey > d.today)), null, "and with nothing due, no toggle");
    });
  test("today done still gives today, to undo", () => {
    const due = dueOccurrences([item], [occ("2026-12-29", "done"), occ("2026-12-30", "done")], now, "week");
    assert.deepEqual([activeOccurrence(due)!.periodKey, activeOccurrence(due)!.state], ["2026-12-29", "done"]);
  });
});

const subtask = (n: number, done = false): Subtask => ({ id: `sub_aaaa000${n}`, taskId: "tsk_aaaa1111", title: `Step ${n}`, done, position: n, createdAt: TS, updatedAt: TS });
function setup() {
  const s = { list: [subtask(0), subtask(1)], refreshed: 0 };
  const edits = new SubtaskEdits({ workspace: () => ({ generation: 1, stale: false }), server: () => s.list, changed: noop, refresh: () => void s.refreshed++, failed: noop });
  const tickIt = (id: string) => (l: readonly Subtask[]) => l.map((x) => (x.id === id ? { ...x, done: true } : x));
  return { s, edits, tickIt };
}

describe("2 · cancelled subtask jobs release their place", () => {
  test("after a failure with one queued behind it, the next change syncs and lets go", async () => {
    const { s, edits, tickIt } = setup();
    const jobs = [edits.run(() => Promise.reject(new Error("offline")), { now: tickIt(s.list[0].id) }), edits.run(async () => {}, { now: tickIt(s.list[1].id) })];
    assert.deepEqual(await Promise.all(jobs), [false, false]);
    assert.equal(s.refreshed, 1, "what the server holds is asked for");
    assert.equal(await edits.run(async () => {}, { now: tickIt(s.list[0].id) }), true);
    assert.equal(s.refreshed, 2);
    s.list = [subtask(0, true), subtask(1)];
    edits.arrived();
    assert.equal(edits.shown, s.list, "the overlay is released");
  });
  test("after a reset too", async () => {
    const { s, edits, tickIt } = setup();
    const d = deferred<void>();
    const jobs = [edits.run(() => d.promise, { now: tickIt(s.list[0].id) }), edits.run(async () => {}, { now: tickIt(s.list[1].id) })];
    await tick();
    edits.reset();
    d.resolve();
    await Promise.all(jobs);
    await edits.run(async () => {}, { now: tickIt(s.list[0].id) });
    edits.arrived();
    assert.equal(edits.shown, s.list);
  });
});

describe("3 · a title corrected while its rename is saved is kept", () => {
  test("the editor closes only on what was sent", () => {
    const drafts = { a: "Fixed", b: "other" };
    assert.deepEqual(closeSent(drafts, "a", "Fixed"), { b: "other" });
    assert.equal(closeSent({ ...drafts, a: "Fixed again" }, "a", "Fixed").a, "Fixed again");
    assert.deepEqual(closeSent({}, "a", "Fixed"), {}, "cancelled meanwhile");
    assert.match(read("components/Subtasks.tsx"), /subtasks\.rename\(s\.id, text\)\)\) return;[^\n]*\n[^\n]*\n\s*setDrafts\(\(d\) => closeSent\(d, s\.id, sent\)\);/);
  });
});

describe("4 · an added subtask shows once", () => {
  test("a reload that brings it before its own answer", async () => {
    const { s, edits } = setup();
    const d = deferred<Subtask>();
    const job = edits.run(() => d.promise, { then: withSubtask });
    await tick();
    s.list = [...s.list, subtask(2)];
    edits.arrived();
    d.resolve(subtask(2));
    await job;
    assert.deepEqual(edits.shown.map((x) => x.position), [0, 1, 2]);
    assert.deepEqual(withSubtask([subtask(0)], subtask(1)).length, 2);
    assert.match(read("components/Subtasks.tsx"), /api\.addSubtask\(task\.id, title\), \{ then: withSubtask \}/);
  });
});

describe("5, 11 · a change on another recurring screen", () => {
  test("its rows can't be acted on until a reload succeeds, and its history reloads", async () => {
    let next = deferred<number[]>();
    const list = new DueList<number[]>({ fetch: () => next.promise, generation: () => 1, changed: noop });
    const first = list.load();
    next.resolve([1]);
    await first;
    assert.deepEqual([list.ready, list.revision], [true, 0]);

    // A poll already on its way when the news comes may carry the old rows.
    const old = (next = deferred());
    const poll = list.load();
    next = deferred();
    const signal = new RecurringSignal();
    signal.subscribe(() => void list.changed());
    signal.announce(noop);
    assert.deepEqual([list.due, list.ready, list.revision], [[1], false, 1]);
    old.resolve([1]);
    await poll;
    assert.equal(list.ready, false, "the old poll doesn't count");
    next.reject(new Error("offline"));
    await tick();
    assert.equal(list.ready, false);
    next = deferred();
    const retry = list.load();
    next.resolve([2]);
    await retry;
    assert.deepEqual([list.due, list.ready], [[2], true]);
  });
  test("every recurring screen hears it that way, and an open History follows the count", () => {
    const src = read("components/Recurring.tsx");
    assert.match(src, /const hear = useCallback\(\(\) => void list\.changed\(\), \[list\]\);/);
    assert.match(src, /signal\.subscribe\(hear, changed\)/);
    assert.match(src, /await signal\.write\(hear, job\);[\s\S]*finally \{\s*await list\.changed\(\);/);
    assert.match(src, /acted: list\.revision/);
    assert.match(src, /<History item=\{item\} rev=\{acted\} \/>/);
  });
  test("busy rows really are disabled", () => {
    const item = { id: "rec_aaaa1111", projectId: "p", title: "Check", timezone: "UTC" } as RecurringItem;
    const html = renderToStaticMarkup(createElement(DueGroups, { due: [{ item, periodKey: "2026-12-29", today: "2026-12-29", state: "due", occurrence: null }], projects: [], busy: true, run: async () => true, onOpenProject: noop }));
    assert.match(html, /<button[^>]*data-toggle-occurrence[^>]*disabled=""/);
  });
});

describe("6 · a late deletion closes only its own pane", () => {
  test("another item's pane, opened meanwhile, stays", () => {
    const other = { id: "rec_bbbb2222" };
    assert.equal(closePane("rec_aaaa1111")(other), other);
    assert.equal(closePane("rec_aaaa1111")({ id: "rec_aaaa1111" }), null);
    assert.equal(closePane("rec_aaaa1111")(null), null);
    assert.match(read("components/Workspace.tsx"), /setRecurring\(closePane\(recurringId\)\)[\s\S]*<RecurringPanel key=\{recurring\.id\}[^>]*onClose=\{closeOpened\}/);
  });
});

describe("7 · blockers and counts don't stop at the latest page", () => {
  test("a blocker followed by 200 comments", async () => {
    const iso = await isolateWorkspace();
    try {
      const { store } = iso.t;
      const p = await store.createProject({ name: "Atlas" });
      const task = await store.createTask({ projectId: p.id, title: "T" });
      const b = (await store.addHistory(task.id, { kind: "blocker", body: "Waiting" }))!;
      const gone = (await store.addHistory(task.id, { kind: "blocker", body: "Mistake" }))!;
      await store.deleteHistory(task.id, gone.id);
      for (let i = 0; i < 200; i++) await store.addHistory(task.id, { body: `c${i}` });
      const { GET } = await import("../src/app/api/v1/tasks/[id]/history/route.ts");
      const get = async (q: string, id = task.id) => {
        const res = await GET(new Request(`http://127.0.0.1/api/v1/x?${q}`), { params: Promise.resolve({ id }) });
        return { status: res.status, data: (await res.json()).data };
      };
      const latest = (await get("limit=200")).data;
      assert.ok(!latest.some((h: { id: string }) => h.id === b.id), "not on the page");
      const { data } = await get("summary=1");
      assert.equal(data.entries, (await store.listHistory(task.id))!.length);
      assert.ok(data.entries > 200);
      assert.deepEqual(data.blockers.map((h: { id: string }) => h.id), [b.id]);
      const open: TaskHistoryEntry[] = openBlockers(data.blockers as TaskHistoryEntry[], "ongoing");
      const shown = withBlockers<TaskHistoryEntry>(latest, open);
      assert.deepEqual([shown.length, shown.at(-1)!.id], [201, b.id], "listed, so it can be resolved");
      assert.equal(withBlockers(shown, data.blockers).length, 201, "once");
      assert.equal((await get("summary=1", "tsk_missing1")).status, 404);
    } finally {
      await iso.restore();
    }
  });
  test("the panel counts from the summary", () => {
    const src = read("components/TaskHistory.tsx");
    assert.ok(src.includes("openBlockers(loaded?.summary.blockers ?? [], task.status)"));
    assert.ok(src.includes("entries: loaded?.summary.entries ?? 0"));
  });
});

describe("8 · a restore keeps the checklist limit", () => {
  test(`${MAX_SUBTASKS} for each task pass, one more is refused by name`, async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      const [a, b] = [await t.store.createTask({ projectId: p.id, title: "A" }), await t.store.createTask({ projectId: p.id, title: "B" })];
      for (const x of [a, b]) await t.store.addSubtasks(x.id, Array.from({ length: MAX_SUBTASKS }, (_, i) => ({ title: `s${i}` })));
      const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("t")));
      validateBackup(snap);
      snap.subtasks.push({ ...snap.subtasks.find((s: Subtask) => s.taskId === a.id), id: "sub_extra111", position: MAX_SUBTASKS });
      assert.throws(() => validateBackup(snap), (e: unknown) => e instanceof BackupValidationError && e.issues.length === 1 && e.issues[0].includes(`${a.id} has 201 subtasks (limit 200)`));
    } finally {
      t.cleanup();
    }
  });
});

describe("9 · an offline layout choice belongs to its workspace", () => {
  function browser(kv: Map<string, string>, epoch: WorkspaceEpoch, up: boolean) {
    const calls: string[] = [];
    const storage = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => void kv.set(k, v), removeItem: (k: string) => void kv.delete(k) };
    const save = async (id: string, m: ViewMode) => {
      if (!up) throw new Error("offline");
      calls.push(`${id}:${m}`);
    };
    return { calls, modes: new ViewModes({ storage: () => storage, save, epoch: () => epoch.current, changed: noop }) };
  }
  for (const [name, stored, later, want] of [
    ["the same workspace: sent", null, "5", { mode: "board", calls: ["a:board"] }],
    ["restored while the browser was closed: dropped", null, "6", { mode: "list", calls: [] }],
    ["one from before epochs were kept: dropped", "board*", "5", { mode: "list", calls: [] }],
  ] as const)
    test(name, async () => {
      const kv = new Map<string, string>();
      const before = new WorkspaceEpoch();
      before.see("5");
      await browser(kv, before, false).modes.choose("a", "board");
      if (stored) kv.set("friday:view:a", stored);

      const after = new WorkspaceEpoch(); // reopened: whatever it sees first is the current one
      const { modes, calls } = browser(kv, after, true);
      assert.equal(modes.mode("a"), "board", "shown until the server answers");
      after.see(later);
      modes.seen([{ id: "a", viewMode: "list" }], modes.start());
      await tick();
      assert.deepEqual({ mode: modes.mode("a"), calls }, want);
      assert.equal(kv.get("friday:view:a"), want.mode, "and nothing is left to send");
    });
});

describe("10 · a shortcut save keeps what was opened or typed since", () => {
  const run = async (during: (s: { state: PanelState }) => void, stored = true) => {
    const s = { state: { revs: { title: 1 }, editing: { title: true, body: false } as Editing, estimateText: null } as PanelState };
    const sent: InlineField[][] = [];
    const still = await saveOpen(() => s.state, async (fields) => (sent.push([...fields]), during(s), stored));
    return { still, sent };
  };
  test("notes opened during the title's save stay open; the title closes", async () => {
    const { still, sent } = await run((s) => void (s.state = { ...s.state, revs: { title: 1, body: 2 }, editing: { title: true, body: true } }));
    assert.deepEqual([still, sent], [{ title: false, body: true }, [["title"]]]);
  });
  test("a title typed in again stays open", async () => assert.deepEqual((await run((s) => void (s.state = { ...s.state, revs: { title: 2 } }))).still, { title: true, body: false }));
  test("nothing since: back to viewing; a failed save changes nothing", async () => {
    assert.deepEqual((await run(noop)).still, VIEWING);
    assert.equal((await run(noop, false)).still, null);
    assert.equal(await saveOpen(() => ({ revs: {}, editing: VIEWING, estimateText: null }), async () => true), null);
  });
  test("the pane saves through it", () => assert.match(read("components/RecurringPanel.tsx"), /saveOpen\(now, async \(open\) => \(await save\(open\)\) !== null\)/));
});
