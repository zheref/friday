// M10 review, pass 2 — one describe per finding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Board } from "../src/components/Board.tsx";
import { OccurrenceRow } from "../src/components/Recurring.tsx";
import { BackupValidationError, validateBackup } from "../src/lib/backup.ts";
import { WorkspaceEpoch } from "../src/lib/client-store.ts";
import { type Draft, editDraft, openDraft, rebaseDraft, revertDraft, SaveGate } from "../src/lib/draft.ts";
import { type DueOccurrence, recordIsFinal, type RecurringItem } from "../src/lib/recurring.ts";
import { DueList, RecurringSignal, WRITING } from "../src/lib/recurring-due.ts";
import { saveText } from "../src/lib/recurring-form.ts";
import type { RecurringUpdate, Subtask, Task, ViewMode } from "../src/lib/storage/types.ts";
import { mustRename, progressText, SubtaskEdits } from "../src/lib/subtasks.ts";
import { ViewModes } from "../src/lib/view-mode.ts";
import { tempStore } from "./helpers.ts";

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
const subtask = (n: number, done = false): Subtask => ({ id: `sub_aaaa000${n}`, taskId: "tsk_aaaa1111", title: `Step ${n}`, done, position: n, createdAt: TS, updatedAt: TS });

/** The checklist as the panel wires it, on a real workspace epoch. */
function checklist() {
  const epoch = new WorkspaceEpoch();
  epoch.see("1");
  const s = { list: [subtask(0), subtask(1)], refreshed: 0, errors: [] as string[], sent: [] as string[] };
  const edits = new SubtaskEdits({ workspace: () => epoch, server: () => s.list, changed: noop, refresh: () => void s.refreshed++, failed: (e) => void s.errors.push(e.message) });
  epoch.subscribe(() => edits.reset());
  const tickIt = (n: number, job: Promise<unknown> = Promise.resolve()) =>
    edits.run(() => (s.sent.push(`tick ${n}`), job), { now: (l) => l.map((x) => (x.position === n ? { ...x, done: true } : x)) });
  return { epoch, s, edits, tickIt };
}

describe("1 [P1], 2 · the checklist while the workspace is replaced", () => {
  test("an edit made during recovery is refused, not queued until writes are allowed again", async () => {
    const { epoch, s, edits, tickIt } = checklist();
    const slow = deferred<void>();
    const first = tickIt(0, slow.promise);
    await tick();
    epoch.see("2");
    const during = tickIt(1);
    assert.equal(edits.shown[1].done, false, "and doesn't show");
    epoch.settle(epoch.generation);
    slow.resolve();
    assert.deepEqual([await first, await during], [false, false]);
    await tick();
    assert.deepEqual(s.sent, ["tick 0"]);
    assert.match(s.errors.join(), /just restored/);
    assert.equal(await tickIt(1), true, "once reloaded, edits work");
  });
  test("one queued before the replacement isn't sent either, even with no reset in between", async () => {
    const epoch = { generation: 0, stale: false };
    const errors: string[] = [];
    const edits = new SubtaskEdits({ workspace: () => epoch, server: () => [subtask(0)], changed: noop, refresh: noop, failed: (e) => void errors.push(e.message) });
    const slow = deferred<void>();
    let sent = 0;
    const jobs = [edits.run(() => slow.promise, {}), edits.run(async () => void sent++, {})];
    await tick();
    epoch.generation++;
    slow.resolve();
    assert.equal((await Promise.all(jobs))[1], false);
    assert.deepEqual([sent, errors.length], [0, 1]);
  });
  for (const [how, settle] of [["refused with the 409 that reveals it", (d: ReturnType<typeof deferred<void>>) => d.reject(new Error("409"))], ["answered late", (d: ReturnType<typeof deferred<void>>) => d.resolve()]] as const)
    test(`a request ${how} doesn't reload over the recovery`, async () => {
      const { epoch, s, tickIt } = checklist();
      const d = deferred<void>();
      const jobs = [tickIt(0, d.promise), tickIt(1)];
      await tick();
      epoch.see("2");
      settle(d);
      await Promise.all(jobs);
      assert.equal(s.refreshed, 0);
      epoch.settle(epoch.generation);
      await tickIt(0);
      assert.equal(s.refreshed, 1, "changes to the new one reload as always");
    });
  test("an ordinary failure still reloads", async () => {
    const { s, tickIt } = checklist();
    assert.equal(await tickIt(0, Promise.reject(new Error("offline"))), false);
    assert.equal(s.refreshed, 1);
  });
  test("the panel gives it the real workspace", () => assert.ok(read("components/Subtasks.tsx").includes("workspace: () => workspaceEpoch,")));
});

describe("3 · one recurring write at a time, across screens", () => {
  test("the others are disabled before it is sent, refuse one of their own, and reload after it", async () => {
    const signal = new RecurringSignal();
    let rows = deferred<number[]>();
    const list = new DueList<number[]>({ fetch: () => rows.promise, generation: () => 1, changed: noop });
    rows.resolve([1]);
    await list.load();
    rows = deferred();
    const [pane, lane] = [noop.bind(null), () => void list.changed()];
    let shownBusy = false;
    signal.subscribe(pane);
    signal.subscribe(lane, () => (shownBusy = signal.writing));
    const d = deferred<string>();
    const skip = signal.write(pane, () => (assert.ok(shownBusy, "told before the request"), d.promise));
    let sent = 0;
    await assert.rejects(signal.write(lane, async () => void sent++), { message: WRITING });
    d.resolve("skipped");
    assert.equal(await skip, "skipped");
    assert.deepEqual([sent, signal.writing, list.ready], [0, false, false], "free again, but its rows are old");
    rows.resolve([2]);
    await tick();
    assert.equal(list.ready, true);
  });
  test("a failed write lets go, and is announced too", async () => {
    const signal = new RecurringSignal();
    let heard = 0;
    signal.subscribe(() => heard++);
    await assert.rejects(signal.write(noop, () => Promise.reject(new Error("offline"))), /offline/);
    assert.deepEqual([signal.writing, heard], [false, 1]);
  });
  test("every screen's controls follow it", () => {
    const src = read("components/Recurring.tsx");
    assert.ok(src.includes("busy: busy || signal.writing || !list.ready"));
    assert.ok(src.includes("if (signal.writing) return toast(WRITING"));
  });
});

describe("4 · a correction back to the original, typed while the save is on its way", () => {
  test("isn't taken for unchanged; it is sent once the first save has landed", async () => {
    let d: Draft<{ title: string; body: string }> = editDraft(openDraft({ title: "A", body: "" }), { title: "B" });
    const gate = new SaveGate();
    const sent: RecurringUpdate[] = [];
    let answer = deferred<boolean>();
    const save = async () => {
      const settled = await saveText(["title"], { draft: () => d, gate, send: (i) => (sent.push(i), answer.promise), refused: assert.fail });
      if (settled) d = revertDraft(d, settled);
      return settled;
    };
    const first = save();
    d = editDraft(d, { title: "A" });
    assert.equal(await save(), null, "the editor stays open");
    assert.equal(d.revs.title, 2);
    d = rebaseDraft(d, { title: "B", body: "" });
    answer.resolve(true);
    assert.deepEqual(await first, [], "typed in since: not settled");
    assert.equal(d.value.title, "A");
    answer = deferred();
    answer.resolve(true);
    assert.deepEqual(await save(), ["title"]);
    assert.deepEqual(sent, [{ title: "B" }, { title: "A" }]);
  });
  test("an empty title is refused; an unchanged one settles without a request; a failure keeps the draft", async () => {
    const why: string[] = [];
    const io = (title: string, ok = true) => ({ draft: () => editDraft(openDraft({ title: "A", body: "" }), { title }), gate: new SaveGate(), send: async () => (why.push("sent"), ok), refused: (w: string) => void why.push(w) });
    assert.equal(await saveText(["title"], io(" ")), null);
    assert.deepEqual(await saveText(["title"], io("A")), ["title"]);
    assert.equal(await saveText(["title"], io("B", false)), null);
    assert.deepEqual(why, ["Title can’t be empty", "sent"]);
  });
  test("the pane saves through it", () => assert.match(read("components/RecurringPanel.tsx"), /await saveText\(fields, \{\s*draft: \(\) => latest\.current,\s*gate,/));
});

describe("5 · a rename pressed twice", () => {
  test("only a title both shown and stored needs no request", () => {
    assert.equal(mustRename("B", "B", "A"), true, "B is on its way: nothing is confirmed");
    assert.equal(mustRename("A", "B", "A"), true, "back to A while B is on its way");
    assert.equal(mustRename("A", "A", "A"), false);
    assert.equal(mustRename("A", "A", undefined), true, "just added");
  });
  test("the second waits for the first, and fails with it, so the text is kept", async () => {
    const { edits, s } = checklist();
    const d = deferred<void>();
    const rename = () => edits.run(() => d.promise, { now: (l) => l.map((x) => (x.position ? x : { ...x, title: "B" })) });
    const both = [rename(), rename()];
    assert.equal(mustRename("B", edits.shown[0].title, s.list[0].title), true);
    d.reject(new Error("422"));
    assert.deepEqual(await Promise.all(both), [false, false]);
    assert.equal(edits.shown[0].title, "Step 0");
    assert.match(read("components/Subtasks.tsx"), /mustRename\(text, s\.title, subtasks\.storedTitle\(s\.id\)\) && !\(await subtasks\.rename\(s\.id, text\)\)\) return;/);
  });
});

describe("6 · a layout chosen offline is sent on reconnect", () => {
  test("without loading anything; only for the workspace it was chosen in", async () => {
    const kv = new Map<string, string>();
    const storage = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => void kv.set(k, v), removeItem: (k: string) => void kv.delete(k) };
    let up = false;
    let epoch = "5";
    const calls: string[] = [];
    const save = async (id: string, m: ViewMode) => {
      if (!up) throw new Error("offline");
      calls.push(`${id}:${m}`);
    };
    const modes = new ViewModes({ storage: () => storage, save, epoch: () => epoch, changed: noop });
    modes.seen([{ id: "a", viewMode: "list" }, { id: "b", viewMode: "list" }], modes.start());
    await modes.choose("a", "board");
    modes.retry();
    await tick();
    assert.equal(kv.get("friday:view:a"), "board*5", "still offline: kept");
    up = true;
    epoch = "6";
    modes.retry();
    await tick();
    assert.deepEqual(calls, []);
    epoch = "5";
    modes.retry();
    await tick();
    modes.retry();
    await tick();
    assert.deepEqual([calls, kv.get("friday:view:a")], [["a:board"], "board"]);
  });
  test("the online event does it", () => assert.match(read("components/Workspace.tsx"), /const on = \(\) => \([^\n]*modes\.retry\(\)\);[\s\S]{0,400}addEventListener\("online", on\)/));
});

test("7 · the upload queue scrolls instead of pushing the tabs and Save out", () => {
  const tag = read("components/TaskPanel.tsx").match(/<div data-uploads className="([^"]*)">\s*<UploadQueue/)![1].split(" ");
  assert.ok(tag.includes("max-h-40") && tag.includes("overflow-y-auto"));
});

describe("8 · a day the schedule no longer includes is only shown", () => {
  const item: RecurringItem = { id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Report", notes: "", cadence: "weekly", weekdays: [2], monthDay: null, timeOfDay: null, timezone: "UTC", active: true, scheduledSince: TS, createdAt: TS, updatedAt: TS };
  const row = (periodKey: string, status: "done" | "skipped" | null): DueOccurrence => ({
    item, periodKey, today: "2026-12-30", state: status ?? "overdue",
    occurrence: status && { id: "occ_aaaa1111", recurringItemId: item.id, periodKey, status, note: "kept note", actedAt: TS },
  });
  const [MONDAY, TUESDAY] = ["2026-12-28", "2026-12-29"];
  const html = (d: DueOccurrence) => renderToStaticMarkup(createElement(OccurrenceRow, { due: d, busy: false, run: async () => true }));
  for (const status of ["done", "skipped"] as const)
    test(`${status} on a Monday, now on Tuesdays`, () => {
      const old = html(row(MONDAY, status));
      assert.doesNotMatch(old, /<button/);
      assert.ok(old.includes("kept note") && old.includes("Earlier schedule"));
      assert.match(html(row(TUESDAY, status)), /data-toggle-occurrence[\s\S]*Undo/);
    });
  test("only records are final", () => assert.deepEqual([row(MONDAY, "done"), row(TUESDAY, "done"), row(TUESDAY, null)].map(recordIsFinal), [true, false, false]));
});

test("9 · numbers SQLite couldn't read back are refused before a restore", async () => {
  const t = tempStore();
  try {
    const p = await t.store.createProject({ name: "Atlas" });
    const x = await t.store.createTask({ projectId: p.id, title: "T" });
    await t.store.addSubtasks(x.id, [{ title: "A" }]);
    await t.store.createAttachment({ projectId: p.id, filename: "f.txt", data: new Uint8Array([1]) });
    const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("t")));
    const refuses = (change: (s: typeof snap) => void, issue: RegExp) => {
      const s = structuredClone(snap);
      change(s);
      assert.throws(() => validateBackup(s), (e: unknown) => e instanceof BackupValidationError && issue.test(e.issues.join()));
    };
    for (const n of [10_000_000_000_000_000, Number.MAX_SAFE_INTEGER + 1, -1, 1.5]) {
      refuses((s) => (s.subtasks[0].position = n), /subtasks\[0\]\.position/);
      refuses((s) => (s.attachments[0].size = n), /attachments\[0\]\.size/);
    }
    snap.subtasks[0].position = Number.MAX_SAFE_INTEGER;
    await t.store.importWorkspace(validateBackup(snap), { replace: true });
    assert.equal((await t.store.getTask(x.id))!.subtasks[0].position, 0);
    await t.store.addSubtasks(x.id, [{ title: "B" }]);
    assert.deepEqual((await t.store.getTask(x.id))!.subtasks.map((s) => s.title), ["A", "B"]);
  } finally {
    t.cleanup();
  }
});

test("10 · a card's name says how far along it is", () => {
  const task = { id: "tsk_aaaa1111", projectId: "p", title: "Wire it", body: "", status: "ongoing", priority: "high", deadline: null, assignees: [], tickets: [], prs: [], sessions: [], category: null, effort: null, estimateMinutes: null, agent: null, subtasks: [subtask(0, true), subtask(1)], createdAt: TS, updatedAt: TS } as Task;
  const html = renderToStaticMarkup(createElement(Board, { tasks: [task, { ...task, id: "tsk_bbbb2222", title: "Plain", subtasks: [] }], onMove: noop, onOpen: noop }));
  assert.ok(html.includes('aria-label="Wire it, Ongoing, high priority, 1/2 subtasks done"'));
  assert.ok(html.includes('aria-label="Plain, Ongoing, high priority, 0% done"'));
  assert.equal(progressText({ status: "completed", subtasks: [] }), "100% done");
});
