// M10 — the screens: tabs, progress, subtasks, board scrolling, remembered layouts, recurring cards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Board } from "../src/components/Board.tsx";
import { DueGroups, OccurrenceToggle } from "../src/components/Recurring.tsx";
import { TaskPanel } from "../src/components/TaskPanel.tsx";
import { TaskProgress } from "../src/components/ui.tsx";
import { dragTo, edgeStep, maxScroll, overflows, thumb, wheelStep } from "../src/lib/board-scroll.ts";
import { clearSent, editDraft, openDraft, rebaseDraft, revertDraft } from "../src/lib/draft.ts";
import type { DueOccurrence, RecurringItem } from "../src/lib/recurring.ts";
import { DueList, RecurringSignal } from "../src/lib/recurring-due.ts";
import type { Subtask, Task } from "../src/lib/storage/types.ts";
import { moveSubtask, SubtaskEdits, taskProgress } from "../src/lib/subtasks.ts";
import { tabForKey } from "../src/lib/tabs.ts";
import { ViewModes, viewModeParam } from "../src/lib/view-mode.ts";
import { settledFields } from "../src/lib/workspace-state.ts";

const TS = "2026-12-29T00:00:00.000Z";
const noop = () => {};
const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const tick = () => new Promise((r) => setTimeout(r));
const subtask = (n: number, done = false): Subtask => ({ id: `sub_aaaa000${n}`, taskId: "tsk_aaaa1111", title: `Step ${n}`, done, position: n, createdAt: TS, updatedAt: TS });
const task: Task = { id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "Wire it", body: "Text", status: "ongoing", priority: "high", deadline: null, assignees: [], tickets: [], prs: [], sessions: [], category: null, effort: null, estimateMinutes: null, agent: null, subtasks: [subtask(0, true), subtask(1)], createdAt: TS, updatedAt: TS };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

describe("progress", () => {
  test("subtasks decide it; without any, whether the task is completed", () => {
    const of = (status: Task["status"], ...done: boolean[]) => taskProgress({ status, subtasks: done.map((d) => ({ done: d })) });
    assert.deepEqual(of("ongoing"), { done: 0, total: 0, percent: 0, label: "0%" });
    assert.equal(of("completed").percent, 100);
    assert.deepEqual(of("ongoing", true, false, true), { done: 2, total: 3, percent: 67, label: "2/3" });
    assert.equal(of("completed", false, false).percent, 0, "completing the task ticks nothing");
  });
  test("a labelled bar, on cards too", () => {
    const html = renderToStaticMarkup(createElement(TaskProgress, { task }));
    assert.match(html, /role="progressbar"/);
    assert.match(html, /aria-valuenow="50"/);
    assert.match(renderToStaticMarkup(createElement(Board, { tasks: [task, { ...task, id: "tsk_bbbb2222", subtasks: [] }], onMove: noop, onOpen: noop })), /progressbar[\s\S]*progressbar/);
  });
});

describe("the task panel's tabs", () => {
  const html = renderToStaticMarkup(createElement(TaskPanel, { task, shownStatus: "ongoing", attachments: null, onClose: noop, onChanged: noop, onPatch: async () => true }));
  test("three tabs, one selected; every panel stays mounted, so drafts survive a switch", () => {
    const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g)!;
    assert.equal(tabs.length, 3);
    assert.equal(tabs.filter((t) => t.includes('aria-selected="true"')).length, 1);
    assert.equal(tabs.filter((t) => t.includes('tabindex="0"')).length, 1);
    const panels = html.match(/<div[^>]*role="tabpanel"[^>]*>/g)!;
    assert.equal(panels.length, 3);
    assert.equal(panels.filter((p) => / hidden=/.test(p)).length, 2);
    for (const s of ["New subtask", "Pull requests", "AI sessions", "Category"]) assert.ok(html.includes(s), `${s} is mounted`);
  });
  test("title, status and progress come before the tabs", () => {
    const at = html.indexOf('role="tablist"');
    for (const s of [">Wire it<", 'role="progressbar"', 'aria-pressed="true"']) assert.ok(html.indexOf(s) > 0 && html.indexOf(s) < at, s);
  });
  test("arrow keys wrap; Home and End; other keys are left alone", () => {
    const tabs = ["a", "b", "c"];
    assert.deepEqual(["ArrowRight", "ArrowLeft", "Home", "End", "x"].map((k) => tabForKey(tabs, "c", k)), ["a", "b", "a", "c", null]);
    assert.equal(tabForKey(tabs, "a", "ArrowLeft"), "c");
  });
});

describe("SubtaskEdits", () => {
  const setup = (list = [subtask(0), subtask(1)]) => {
    const s = { list: list as Subtask[], refreshed: 0, errors: [] as string[] };
    const edits = new SubtaskEdits({ workspace: () => ({ generation: 1, stale: false }), server: () => s.list, changed: noop, refresh: () => s.refreshed++, failed: (e) => s.errors.push(e.message) });
    return { s, edits };
  };
  const tickIt = (id: string) => (l: readonly Subtask[]) => l.map((x) => (x.id === id ? { ...x, done: true } : x));

  test("a change shows at once, and stays until the reload brings it", async () => {
    const { s, edits } = setup();
    const d = deferred<void>();
    const job = edits.run(() => d.promise, { now: tickIt(s.list[0].id) });
    assert.equal(edits.shown[0].done, true);
    edits.arrived(); // a poll from before the save
    assert.equal(edits.shown[0].done, true);
    d.resolve();
    assert.equal(await job, true);
    assert.deepEqual([edits.shown[0].done, s.refreshed], [true, 1]);
    s.list = [subtask(0, true), subtask(1)];
    edits.arrived();
    assert.equal(edits.shown, s.list);
  });
  test("one request at a time, in order; one refresh at the end", async () => {
    const { s, edits } = setup();
    const log: string[] = [];
    const [a, b] = [deferred<void>(), deferred<void>()];
    const jobs = [edits.run(() => (log.push("a"), a.promise), { now: tickIt(s.list[0].id) }), edits.run(() => (log.push("b"), b.promise), { now: tickIt(s.list[1].id) })];
    await tick();
    assert.deepEqual(log, ["a"]);
    assert.ok(edits.shown.every((x) => x.done));
    a.resolve();
    b.resolve();
    await Promise.all(jobs);
    assert.deepEqual([log, s.refreshed], [["a", "b"], 1]);
  });
  test("a failure shows the server's list again and drops what was queued behind it", async () => {
    const { s, edits } = setup();
    let sent = 0;
    const bad = edits.run(() => Promise.reject(new Error("offline")), { now: tickIt(s.list[0].id) });
    const next = edits.run(async () => void sent++, { now: tickIt(s.list[1].id) });
    assert.deepEqual([await bad, await next, sent, s.errors], [false, false, 0, ["offline"]]);
    assert.equal(edits.shown, s.list);
    assert.equal(await edits.run(async () => 1, {}), true, "and the next change is sent");
  });
  test("a replaced workspace drops everything, and says nothing about an old answer", async () => {
    const { s, edits } = setup();
    const d = deferred<void>();
    const job = edits.run(() => d.promise, { now: tickIt(s.list[0].id) });
    await tick();
    edits.reset();
    assert.equal(edits.shown, s.list);
    d.reject(new Error("gone"));
    assert.equal(await job, false);
    assert.deepEqual(s.errors, []);
  });
  test("moving clamps and keeps the rest in order", () => {
    const l = [0, 1, 2].map((n) => subtask(n));
    const order = (id: number, to: number) => moveSubtask(l, l[id].id, to).map((x) => x.position).join("");
    assert.deepEqual([order(0, 2), order(2, -4), order(1, 9), order(1, 1)], ["120", "201", "021", "012"]);
  });
});

describe("board scrolling", () => {
  const b = { scrollLeft: 0, scrollWidth: 1308, clientWidth: 660 };
  const wheel = (e: object, box = b, vertical = true) => wheelStep({ deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, ...e }, box, vertical);
  test("the scrollbar covers the whole range, and only shows when the columns don't fit", () => {
    assert.equal(maxScroll(b), 648);
    assert.ok(overflows(b) && !overflows({ ...b, clientWidth: 1307 }) && !overflows({ ...b, clientWidth: 1400 }));
    assert.equal(thumb(b).left, 0);
    const end = thumb({ ...b, scrollLeft: 648 });
    assert.ok(Math.abs(end.left + end.width - 1) < 1e-9);
    assert.equal(dragTo(b, 0, 10_000, 600), 648);
    assert.equal(dragTo(b, 648, -10_000, 600), 0);
  });
  test("Shift+wheel goes sideways; a plain wheel only when nothing scrolls down; the rest is the browser's", () => {
    assert.equal(wheel({ deltaY: 100, shiftKey: true }), 100);
    assert.equal(wheel({ deltaY: 100 }), 0, "the page scrolls down");
    assert.equal(wheel({ deltaY: 100 }, b, false), 100);
    assert.equal(wheel({ deltaY: 3, deltaMode: 1, shiftKey: true }), 48);
    assert.equal(wheel({ deltaX: 80, deltaY: 5 }, b, false), 0, "trackpad");
    assert.equal(wheel({ deltaY: 100, shiftKey: true, ctrlKey: true }), 0, "zoom");
    assert.equal(wheel({ deltaY: 100, shiftKey: true }, { ...b, scrollLeft: 648 }), 0, "at the end");
    assert.equal(wheel({ deltaY: 100, shiftKey: true }, { ...b, clientWidth: 1400 }), 0, "nothing to scroll");
  });
  test("a card dragged to an edge scrolls that way", () => {
    assert.ok(edgeStep(10, 0, 600) < 0 && edgeStep(595, 0, 600) > 0);
    assert.equal(edgeStep(300, 0, 600), 0);
  });
});

describe("remembered layouts", () => {
  function setup(stored: Record<string, string> = {}, save: (id: string, m: string) => Promise<unknown> = async () => {}) {
    const kv = new Map(Object.entries(stored));
    const calls: string[] = [];
    const storage = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => void kv.set(k, v), removeItem: (k: string) => void kv.delete(k) };
    const modes = new ViewModes({ storage: () => storage, save: (id, m) => (calls.push(`${id}:${m}`), save(id, m)), epoch: () => "1", changed: noop });
    return { kv, calls, modes };
  }
  test("?mode= counts only when it names a layout", () => assert.deepEqual(["list", "board", "grid", null].map(viewModeParam), ["list", "board", null, null]));
  test("each project has its own; the server's wins over this browser's copy", async () => {
    const { modes, kv, calls } = setup({ "friday:view:a": "board" });
    assert.deepEqual([modes.mode("a"), modes.mode("b")], ["board", "list"]);
    modes.seen([{ id: "a", viewMode: "list" }, { id: "b", viewMode: "board" }], modes.start());
    assert.deepEqual([modes.mode("a"), modes.mode("b"), kv.get("friday:view:b")], ["list", "board", "board"]);
    await modes.choose("a", "board");
    assert.deepEqual([calls, modes.mode("a"), modes.mode("b")], [["a:board"], "board", "board"]);
  });
  test("a load that began before the save doesn't undo it", async () => {
    const { modes } = setup();
    const at = modes.start();
    await modes.choose("a", "board");
    modes.seen([{ id: "a", viewMode: "list" }], at);
    assert.equal(modes.mode("a"), "board");
  });
  test("chosen offline: kept through a reload, sent when the server answers", async () => {
    let up = false;
    const save = async () => { if (!up) throw new Error("offline"); };
    const one = setup({}, save);
    await one.modes.choose("a", "board");
    const two = setup(Object.fromEntries(one.kv), save);
    assert.equal(two.modes.mode("a"), "board");
    up = true;
    two.modes.seen([{ id: "a", viewMode: "list" }], two.modes.start());
    await tick();
    assert.deepEqual([two.calls, two.modes.mode("a"), two.kv.get("friday:view:a")], [["a:board"], "board", "board"]);
  });
  test("switching back and forth ends on the last choice, sent last", async () => {
    const d = deferred<void>();
    const { modes, calls } = setup({}, () => d.promise);
    const job = modes.choose("a", "board");
    void modes.choose("a", "list");
    d.resolve();
    await job;
    assert.deepEqual([calls, modes.mode("a")], [["a:board", "a:list"], "list"]);
  });
  test("a replaced workspace forgets them; storage that throws is survived", () => {
    const { modes } = setup({ "friday:view:a": "board" });
    modes.mode("a");
    modes.reset();
    assert.equal(modes.mode("a"), "list");
    const broken = new ViewModes({ storage: () => { throw new Error("denied"); }, save: async () => {}, epoch: () => null, changed: noop });
    void broken.choose("a", "board");
    assert.equal(broken.mode("a"), "board");
  });
});

describe("recurring cards", () => {
  const item: RecurringItem = { id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Check the queue", notes: "", cadence: "daily", weekdays: [], monthDay: null, timeOfDay: null, timezone: "UTC", active: true, scheduledSince: TS, createdAt: TS, updatedAt: TS };
  const due = (state: DueOccurrence["state"]): DueOccurrence => ({ item, periodKey: "2026-12-29", today: "2026-12-29", state, occurrence: null });
  test("the toggle is a pressed or unpressed button named after the item and its day", () => {
    const html = (s: DueOccurrence["state"]) => renderToStaticMarkup(createElement(OccurrenceToggle, { due: due(s), busy: false, run: (async () => true) as never }));
    assert.match(html("due"), /aria-pressed="false" aria-label="Done: Check the queue, Today"/);
    assert.match(html("done"), /aria-pressed="true" aria-label="Done: Check the queue, Today"/);
  });
  test("the due view has toggle, Skip and a title that opens the pane", () => {
    const html = renderToStaticMarkup(createElement(DueGroups, { due: [due("due")], projects: [], busy: false, run: (async () => true) as never, onOpenProject: noop, onOpen: noop } as never));
    assert.match(html, /data-toggle-occurrence/);
    assert.match(html, />\s*Skip\s*</);
    assert.match(html, /<button[^>]*data-open-recurring[^>]*><span[^>]*>Check the queue</);
  });
  test("controls get a pointer: Tailwind's reset leaves buttons with the arrow", () => {
    const css = read("app/globals.css");
    assert.match(css, /@layer base[\s\S]*button[^{}]*\{\s*cursor: pointer/);
  });
});

describe("M9 backlog", () => {
  test("a field put back to its original value lets go when its editor closes", () => {
    let d = openDraft({ title: "A", body: "x" });
    d = editDraft(editDraft(d, { title: "B" }), { title: "A" });
    assert.equal(rebaseDraft(d, { title: "Newer", body: "x" }).value.title, "A", "the bug: a later change is ignored");
    assert.deepEqual(settledFields(d, {}), ["title"]);
    d = revertDraft(d, settledFields(d, {}));
    assert.equal(rebaseDraft(d, { title: "Newer", body: "x" }).value.title, "Newer");
    assert.deepEqual(settledFields(editDraft(d, { title: "B", body: "y" }), { title: "B" }, (k) => k !== "body"), []);
  });
  test("the lane loads its items together with what is due", () => assert.match(read("components/Recurring.tsx"), /Promise\.all\(\[[^\]]*recurringDue\([^\]]*recurringItems\(/));
  test("after a failed refresh the rows stay but can't be acted on", async () => {
    let fail = false;
    const list = new DueList<number[]>({ fetch: async () => { if (fail) throw new Error("offline"); return [1]; }, generation: () => 1, changed: noop });
    await list.load();
    assert.equal(list.ready, true);
    fail = true;
    await list.load();
    assert.deepEqual([list.due, list.ready], [[1], false]);
    fail = false;
    await list.load();
    assert.equal(list.ready, true);
  });
  test("a link typed while another is being added isn't cleared", () => {
    assert.equal(clearSent("https://a.example")("https://a.example"), "");
    assert.equal(clearSent("https://a.example")("https://b.example"), "https://b.example");
  });
  test("the other recurring screens hear of a change, not the one that made it", () => {
    const s = new RecurringSignal();
    const log: string[] = [];
    const a = () => void log.push("a");
    s.subscribe(a);
    const off = s.subscribe(() => log.push("b"));
    s.announce(a);
    off();
    s.announce(a);
    assert.deepEqual(log, ["b"]);
  });
});
