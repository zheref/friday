// M9 — regressions from Codex review pass 1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DueGroups, RecurringForm } from "../src/components/Recurring.tsx";
import { previewBackup } from "../src/lib/backup-preview.ts";
import { validateBackup } from "../src/lib/backup.ts";
import { isExternalUrl, spellOutHost } from "../src/lib/external-url.ts";
import { afterSave, panelKeys, type PanelState, VIEWING } from "../src/lib/inline-edit.ts";
import { DueList } from "../src/lib/recurring-due.ts";
import { recurringChanges, recurringForm } from "../src/lib/recurring-form.ts";
import { currentPeriod, type DueOccurrence, dueOccurrences, type RecurringItem } from "../src/lib/recurring.ts";
import { SKILL_VARIANTS } from "../src/lib/skill-variants.ts";
import { tempStore } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const TS = "2026-12-01T12:00:00.000Z";
const NOW = new Date("2026-12-29T15:00:00.000Z"); // a Tuesday
const item = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
  id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Report", notes: "old", cadence: "weekly", weekdays: [1], monthDay: null, timeOfDay: null, timezone: "UTC", active: true, scheduledSince: TS, createdAt: TS, updatedAt: TS, ...extra,
});
const row = (extra: Partial<DueOccurrence> = {}): DueOccurrence => ({ item: item(), periodKey: "2026-12-28", today: "2026-12-29", state: "overdue", occurrence: null, ...extra });

describe("P1 · skills record only recurring work that was asked for or done", () => {
  for (const v of SKILL_VARIANTS)
    test(v, () => {
      const s = read(`skills/friday-${v}/SKILL.md`);
      assert.doesNotMatch(s, /mark each one done/);
      assert.match(s, /Touch recurring items only when the user asked/);
      for (const [url] of s.matchAll(/recurring\/due\?[^"]*/g)) assert.match(url, /projectId=/);
      const marks = [...s.matchAll(/\/occurrences" -d '(\{.*?\})'/g)];
      assert.ok(marks.length);
      for (const [, body] of marks) assert.ok(JSON.parse(body).periodKey);
    });
});

describe("P1 · editing sends only what the user changed", () => {
  const opened = recurringForm(item());
  test("one field, no field, and the days with a new cadence", () => {
    assert.deepEqual(recurringChanges(opened, { ...opened, notes: "new" }), { notes: "new" });
    assert.deepEqual(recurringChanges(opened, { ...opened }), {});
    assert.deepEqual(recurringChanges(opened, { ...opened, weekdays: [1, 4] }), { weekdays: [1, 4] });
    assert.deepEqual(recurringChanges(opened, { ...opened, cadence: "daily" }), { cadence: "daily" });
    assert.deepEqual(recurringChanges(opened, { ...opened, cadence: "monthly", monthDay: "31" }), { cadence: "monthly", monthDay: 31 });
    assert.deepEqual(recurringChanges(opened, { ...opened, timeOfDay: "09:00" }), { timeOfDay: "09:00" });
  });
  test("a new item sends everything", () => {
    assert.deepEqual(recurringChanges(null, { ...recurringForm(null), title: " New " }), { title: "New", notes: "", cadence: "weekly", weekdays: [1], timeOfDay: null, timezone: "America/Bogota", active: true });
  });
  test("notes saved over an agent's pause and new schedule keep both", async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      const rec = await t.store.createRecurring({ projectId: p.id, title: "Report", cadence: "weekly", weekdays: [1] });
      const form = recurringForm(rec);
      await t.store.updateRecurring(rec.id, { active: false, cadence: "daily" });
      const saved = (await t.store.updateRecurring(rec.id, recurringChanges(form, { ...form, notes: "mine" })))!;
      assert.deepEqual([saved.notes, saved.active, saved.cadence], ["mine", false, "daily"]);
    } finally {
      t.cleanup();
    }
  });
});

describe("P1 · a replaced workspace takes its rows away", () => {
  function setup() {
    const s = { generation: 0, calls: [] as { ok: (r: DueOccurrence[]) => void; no: (e: Error) => void }[] };
    const list = new DueList({ fetch: () => new Promise((ok, no) => s.calls.push({ ok, no })), generation: () => s.generation, changed: () => {} });
    return { s, list };
  }
  test("gone at once; a failed reload leaves nothing to act on; a good one brings the new rows", async () => {
    const { s, list } = setup();
    const first = list.load();
    s.calls[0].ok([row()]);
    await first;
    assert.equal(list.ready, true);
    s.generation = 1;
    assert.equal(list.ready, false, "even before the replacement is handled");
    const reload = list.replaced();
    assert.equal(list.due, null);
    s.calls[1].no(new Error("offline"));
    await reload;
    assert.deepEqual([list.due, list.ready, list.failed], [null, false, "offline"]);
    const retry = list.load();
    s.calls[2].ok([]);
    await retry;
    assert.deepEqual([list.due, list.ready, list.failed], [[], true, null]);
  });
  test("an answer from before the replacement is dropped, in either order", async () => {
    const { s, list } = setup();
    const old = list.load();
    s.generation = 1;
    s.calls[0].ok([row()]);
    await old;
    assert.equal(list.due, null);
    const older = list.load();
    const newer = list.replaced();
    s.calls[2].ok([]);
    await newer;
    s.calls[1].ok([row()]);
    await older;
    assert.deepEqual(list.due, []);
  });
  test("every action goes through the check", () => {
    const src = read("src/components/Recurring.tsx");
    assert.ok(src.includes("workspaceEpoch.subscribe(() => void list.replaced())"));
    assert.ok(src.includes('if (!list.ready) return toast(REPLACED, "error"), false;'));
    assert.ok(src.includes("busy: busy || signal.writing || !list.ready"));
  });
});

describe("P2 · paused and rescheduled items", () => {
  test("a paused item has no current period", () => {
    assert.equal(currentPeriod(item({ cadence: "daily", weekdays: [], active: false }), NOW), null);
    assert.equal(currentPeriod(item(), NOW), "2026-12-28");
  });
  const states = (i: RecurringItem, now = NOW) => dueOccurrences([i], [], now, "today").map((d) => `${d.periodKey} ${d.state}`);
  test("nothing was missed before the schedule started running", () => {
    assert.deepEqual(states(item({ cadence: "daily", weekdays: [], scheduledSince: "2026-12-29T08:00:00.000Z" })), ["2026-12-29 due"]);
    assert.deepEqual(states(item({ scheduledSince: "2026-12-29T08:00:00.000Z" })), []);
  });
  test("resuming or changing the days restarts it; other edits don't; the history stays", async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      const { id } = await t.store.createRecurring({ projectId: p.id, title: "Report", cadence: "daily", timezone: "UTC" });
      const age = () => {
        const raw = new DatabaseSync(t.dbPath);
        raw.prepare("UPDATE recurring_items SET scheduled_since = ?, created_at = ?").run(TS, TS);
        raw.close();
      };
      const since = async (change: Parameters<typeof t.store.updateRecurring>[1]) => (await t.store.updateRecurring(id, change))!.scheduledSince;
      age();
      await t.store.markOccurrence(id, { periodKey: "2026-12-10", status: "done" });
      for (const change of [{ notes: "x" }, { timeOfDay: "09:00" }, { active: true }, { cadence: "daily" as const }, { active: false }]) assert.equal(await since(change), TS, JSON.stringify(change));
      for (const change of [{ active: true }, { cadence: "weekly" as const, weekdays: [1] }, { weekdays: [1, 2] }, { timezone: "America/Bogota" }]) {
        age();
        assert.notEqual(await since(change), TS, JSON.stringify(change));
      }
      assert.equal((await t.store.listOccurrences({ recurringItemId: id })).length, 1);
      assert.ok(await t.store.markOccurrence(id, { periodKey: "2026-11-30", status: "done" }), "a named earlier day can still be recorded");
    } finally {
      t.cleanup();
    }
  });
  test("migration v8 from the first M9 build; backups keep the start, older ones use the creation date", async () => {
    const t = tempStore();
    try {
      const p = await t.store.createProject({ name: "Atlas" });
      const task = await t.store.createTask({ projectId: p.id, title: "T" });
      const rec = await t.store.createRecurring({ projectId: p.id, title: "Report", cadence: "daily" });
      const ticket = (await t.store.addTicket(task.id, { provider: "jira", key: "ABC-1", url: "https://acme.atlassian.net/browse/ABC-1" }))!;
      t.store.close();
      const raw = new DatabaseSync(t.dbPath);
      raw.exec("ALTER TABLE recurring_items DROP COLUMN scheduled_since; UPDATE task_tickets SET url = 'https:acme.atlassian.net/browse/ABC-1'; PRAGMA user_version = 7;");
      raw.close();
      t.reopen();
      assert.equal((await t.store.getRecurring(rec.id))!.scheduledSince, rec.createdAt);
      assert.equal((await t.store.listTickets(task.id))![0].url, ticket.url);

      await t.store.updateRecurring(rec.id, { cadence: "weekly", weekdays: [1] });
      const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("t")));
      const since = snap.recurringItems[0].scheduledSince;
      await t.store.importWorkspace(validateBackup(snap), { replace: true });
      assert.equal((await t.store.getRecurring(rec.id))!.scheduledSince, since);
      delete snap.recurringItems[0].scheduledSince;
      snap.tickets[0].url = "https:acme.atlassian.net/browse/ABC-1";
      await t.store.importWorkspace(validateBackup(snap), { replace: true });
      assert.equal((await t.store.getRecurring(rec.id))!.scheduledSince, rec.createdAt);
      assert.equal((await t.store.listTickets(task.id))![0].url, ticket.url);
    } finally {
      t.cleanup();
    }
  });
});

describe("P2 · the task panel", () => {
  const state = (extra: Partial<PanelState> = {}): PanelState => ({ revs: {}, editing: VIEWING, estimateText: null, ...extra });
  test("saving everything closes what was saved and keeps what came after", () => {
    const both = { title: true, body: true };
    assert.deepEqual(afterSave(state({ revs: { title: 1 }, editing: both, estimateText: "2h" }), state({ revs: { title: 1 }, editing: both, estimateText: "2h" })), { editing: VIEWING, estimateText: null });
    assert.deepEqual(afterSave(state({ revs: { priority: 1 } }), state({ revs: { priority: 1 }, estimateText: "2h 3" })), { editing: VIEWING, estimateText: "2h 3" });
    assert.deepEqual(afterSave(state(), state({ editing: { title: false, body: true } })).editing, { title: false, body: true }, "opened since");
    assert.deepEqual(afterSave(state({ revs: { body: 1 }, editing: both }), state({ revs: { body: 2 }, editing: both })).editing, { title: false, body: true }, "typed since");
    assert.deepEqual(afterSave(state({ editing: both }), state({ revs: { title: 1 }, editing: both })).editing, { title: true, body: false });
  });
  test("composition keys do nothing, and go no further", () => {
    const press = (key: string, extra: object = {}) => {
      const log: string[] = [];
      const e = { key, metaKey: false, ctrlKey: false, nativeEvent: {}, preventDefault: () => {}, stopPropagation: () => void log.push("stop"), ...extra };
      panelKeys(e, { save: () => void log.push("save"), escape: () => void log.push("escape") });
      return log;
    };
    assert.deepEqual(press("Escape"), ["stop", "escape"]);
    assert.deepEqual(press("Enter", { metaKey: true }), ["save"]);
    for (const ime of [{ nativeEvent: { isComposing: true } }, { keyCode: 229 }]) {
      assert.deepEqual(press("Escape", ime), ["stop"]);
      assert.deepEqual(press("Enter", { ctrlKey: true, ...ime }), ["stop"]);
    }
    assert.ok(read("src/components/Workspace.tsx").includes("if (isComposing({ nativeEvent: e, keyCode: e.keyCode })) return;"));
    assert.ok(read("src/components/TaskPanel.tsx").includes("panelKeys(e, {"));
  });
});

test("P2 · a link must spell its host out", () => {
  for (const url of ["https:github.com/acme/api/pull/42", "https:/github.com/acme/api/pull/42", "https:///github.com/acme/api/pull/42", "http:acme.example"]) assert.equal(isExternalUrl(url), false, url);
  for (const url of ["https://github.com/acme/api/pull/42", "HTTPS://acme.example"]) assert.equal(isExternalUrl(url), true, url);
  assert.equal(spellOutHost("https:github.com/acme/api/pull/42"), "https://github.com/acme/api/pull/42");
  for (const url of ["javascript:alert(1)", "https://acme.example/a?b#c"]) assert.equal(spellOutHost(url), url);
});

test("P2 · a timezone this browser doesn't know: still rendered, editable, and a backup with it previews", async () => {
  const unknown = item({ timezone: "America/Not_Yet_Known" });
  const html = renderToStaticMarkup(createElement(DueGroups, { due: [row({ item: unknown })], projects: [], busy: false, run: async () => true, onOpenProject: () => {} }));
  assert.ok(html.includes("Yesterday"));
  assert.match(renderToStaticMarkup(createElement(RecurringForm, { item: unknown, onSave: async () => true, onCancel: () => {} })), /value="America\/Not_Yet_Known"/);
  assert.doesNotMatch(read("src/components/Recurring.tsx"), /\bwallClock\b|\bisTimeZone\b/);
  const t = tempStore();
  try {
    const p = await t.store.createProject({ name: "Atlas" });
    await t.store.createRecurring({ projectId: p.id, title: "Report", cadence: "daily" });
    const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("t")));
    snap.recurringItems[0].timezone = unknown.timezone;
    assert.equal(previewBackup(JSON.stringify(snap)).ok, true);
    assert.throws(() => validateBackup(snap), /timezone must be an IANA/, "the server still checks");
  } finally {
    t.cleanup();
  }
});

test("P2 · the recurring form is closed to typing while it saves", () => {
  const src = read("src/components/Recurring.tsx");
  const form = src.slice(src.indexOf("export function RecurringForm"), src.indexOf("function ItemCard"));
  const fields = form.slice(form.indexOf("<fieldset disabled={saving}"), form.indexOf("</fieldset>"));
  assert.equal(fields.match(/<(input|select|textarea|button)\b/g)!.length, form.match(/<(input|select|textarea|button)\b/g)!.length);
  assert.ok(form.includes("if (!saving) onCancel();"));
});

test("P3 · --weekdays takes exact names only", () => {
  const run = (days: string) => spawnSync(process.execPath, [path.join(ROOT, "bin/friday.mjs"), "recurring", "create", "--project", "atlas", "--title", "x", "--cadence", "weekly", "--weekdays", days, "--url", "http://127.0.0.1:9"], { encoding: "utf8" });
  for (const bad of ["mon-fri", "monkey", "mond", "tues", "7"]) {
    const r = run(bad);
    assert.equal(r.status, 2, bad);
    assert.match(r.stderr, /--weekdays takes days/);
  }
  for (const good of ["mon,Thu", "monday,SUNDAY", "1,4"]) assert.equal(run(good).status, 3, `${good}: accepted, then no server`);
});
