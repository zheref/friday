// M9 — link fields and their safety, planning fields, pull requests, sessions, recurring items.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, test } from "node:test";

import { validateBackup } from "../src/lib/backup.ts";
import { DENYLIST_MESSAGE } from "../src/lib/denylist.ts";
import { filterTasks, filtersFromParams, filtersToParams, activeFilterCount } from "../src/lib/filters.ts";
import { InlineEdit, type InlineField, VIEWING } from "../src/lib/inline-edit.ts";
import { parsePrUrl } from "../src/lib/prs.ts";
import { currentPeriod, dueOccurrences, isScheduledOn, type RecurringItem, type RecurringOccurrence } from "../src/lib/recurring.ts";
import type { Project, Task } from "../src/lib/storage/types.ts";
import { formatEstimate, parseEstimate } from "../src/lib/task-fields.ts";
import { openDraft, revertDraft } from "../src/lib/draft.ts";
import { isolateWorkspace, tempStore } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = new URL("../src/app/api/v1/", import.meta.url);

async function call(method: string, route: string, opts: { params?: Record<string, string>; query?: string; body?: unknown } = {}) {
  const mod = (await import(new URL(`${route}/route.ts`, API).href)) as Record<string, Handler>;
  const init = opts.body === undefined ? {} : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } };
  const res = await mod[method](new Request(`http://127.0.0.1/api/v1/x${opts.query ?? ""}`, { method, ...init }), { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    /* Markdown */
  }
  return { status: res.status, text, json, data: json?.data, message: json?.error?.message as string | undefined };
}

let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
before(async () => void (iso = await isolateWorkspace()));
after(() => iso.restore());
let p: Project;
let task: Task;
let at: { params: { id: string } };
beforeEach(async () => {
  for (const x of await iso.t.store.listProjects()) await iso.t.store.deleteProject(x.id);
  p = await iso.t.store.createProject({ name: "Atlas" });
  task = await iso.t.store.createTask({ projectId: p.id, title: "Wire it" });
  at = { params: { id: task.id } };
});

const UNSAFE = ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://acme.example/x", "//acme.example", "https:acme.example/x", "https:/acme.example/x", "acme.example/x", "https://user:pw@acme.example/x", ""];

describe("R1 · links", () => {
  test("only http(s) URLs, everywhere one is accepted", async () => {
    for (const url of UNSAFE) {
      assert.equal((await call("POST", "tasks/[id]/prs", { ...at, body: { url } })).status, 400, `pr ${url}`);
      assert.equal((await call("POST", "tasks/[id]/sessions", { ...at, body: { url } })).status, 400, `session ${url}`);
      if (url) assert.equal((await call("POST", "tasks/[id]/tickets", { ...at, body: { provider: "jira", key: "ABC-1", url } })).status, 400, `ticket ${url}`);
    }
    assert.deepEqual((await call("GET", "tasks/[id]", at)).data.tickets, []);
  });

  test("denylist: links pass on write, backup and restore; every free text field stays guarded", async () => {
    const file = path.join(iso.t.dir, "deny.txt");
    const saved = process.env.FRIDAY_DENYLIST_FILE;
    process.env.FRIDAY_DENYLIST_FILE = file;
    fs.writeFileSync(file, "zorblatt\n");
    const post = (route: string, body: unknown, params = at.params) => call("POST", route, { params, body });
    const blocked = async (r: ReturnType<typeof call>, what: string) => {
      const { status, message, text } = await r;
      assert.deepEqual([status, message], [422, DENYLIST_MESSAGE], `${what}: ${text}`);
    };
    try {
      const pr = "https://git.zorblatt.test/zorblatt/api/pull/42";
      const session = "https://ai.zorblatt.test/s/1?zorblatt=1#zorblatt";
      await blocked(post("tasks/[id]/prs", { url: pr, title: "Zorblatt login" }), "pr title");
      await blocked(post("tasks/[id]/sessions", { url: session, label: "Zorblatt" }), "session label");
      await blocked(post("tasks/[id]/tickets", { input: "https://zorblatt.test/browse/ABC-1", title: "Zorblatt" }), "ticket title");
      await blocked(call("PATCH", "tasks/[id]", { ...at, body: { category: "zorblatt" } }), "category");
      await blocked(call("PATCH", "tasks/[id]", { ...at, body: { agent: "Zorblatt bot" } }), "agent");
      await blocked(call("PATCH", "tasks/[id]", { ...at, body: { body: pr } }), "a link in a body is free text");
      await blocked(post("projects/[id]/tasks", { title: "Zorblatt" }, { id: "atlas" }), "task title");
      await blocked(post("projects/[id]/recurring", { title: "Zorblatt", cadence: "daily" }, { id: "atlas" }), "recurring title");
      await blocked(post("projects/[id]/recurring", { title: "x", notes: "Zorblatt", cadence: "daily" }, { id: "atlas" }), "recurring notes");

      assert.equal((await post("tasks/[id]/prs", { url: pr })).data.url, pr);
      assert.equal((await post("tasks/[id]/sessions", { url: session })).data.url, session);
      assert.equal((await post("tasks/[id]/tickets", { input: "https://zorblatt.test/browse/ABC-1" })).status, 201);
      assert.equal((await post("tasks/[id]/tickets", { provider: "jira", key: "ZORBLATT-9" })).status, 201);
      const item = (await post("projects/[id]/recurring", { title: "Report", cadence: "daily" }, { id: "atlas" })).data;
      await blocked(post("recurring/[id]/occurrences", { status: "done", note: "for Zorblatt" }, { id: item.id }), "occurrence note");

      const backup = await call("GET", "backup");
      assert.equal(backup.status, 200, backup.text);
      const restore = (body: unknown) => call("POST", "backup", { query: "?mode=replace", body });
      const bad = structuredClone(backup.json);
      bad.prs[0].title = "Zorblatt";
      await blocked(restore(bad), "restored pr title");
      const prose = structuredClone(backup.json);
      prose.tickets[0].key = "for Zorblatt only";
      assert.notEqual((await restore(prose)).status, 201, "prose in a link field isn't a link");
      assert.equal((await restore(backup.json)).status, 201);
      const back = (await call("GET", "tasks/[id]", at)).data;
      assert.deepEqual([back.prs[0].url, back.sessions[0].url, back.tickets.length], [pr, session, 2]);
    } finally {
      if (saved === undefined) delete process.env.FRIDAY_DENYLIST_FILE;
      else process.env.FRIDAY_DENYLIST_FILE = saved;
      fs.rmSync(file);
    }
  });
});

describe("R3 · view first, edit on request", () => {
  function panel(save: (fields: readonly InlineField[]) => Promise<boolean>) {
    const s = { editing: VIEWING, saving: false, reverted: [] as string[], saved: [] as string[] };
    const edit = new InlineEdit({
      editing: () => s.editing,
      setEditing: (e) => void (s.editing = e),
      saving: () => s.saving,
      revert: (f) => void s.reverted.push(f),
      save: (f) => (s.saved.push(...f), save(f)),
    });
    return { s, edit };
  }
  test("opens in view mode; Escape reverts without saving", () => {
    const { s, edit } = panel(async () => true);
    assert.deepEqual(s.editing, { title: false, body: false });
    edit.open("title");
    assert.deepEqual(s.editing, { title: true, body: false });
    assert.equal(edit.cancel("title"), true);
    assert.deepEqual([s.editing.title, s.reverted, s.saved], [false, ["title"], []]);
    assert.equal(edit.cancel("title"), false, "nothing open");
  });
  test("a save closes only its own editor; a failed one stays open; one in flight can't be cancelled", async () => {
    const { s, edit } = panel(async () => true);
    edit.open("title");
    edit.open("body");
    await edit.save("body");
    assert.deepEqual([s.editing, s.saved], [{ title: true, body: false }, ["body"]]);
    s.saving = true;
    assert.equal(edit.cancel("title"), false);
    const failing = panel(async () => false);
    failing.edit.open("body");
    assert.equal(await failing.edit.save("body"), false);
    assert.equal(failing.s.editing.body, true);
  });
  test("reverting a draft field drops its edit and keeps the others", () => {
    const d = openDraft({ title: "a", body: "b" });
    const edited = { ...d, value: { title: "x", body: "y" }, revs: { title: 1, body: 2 } };
    const r = revertDraft(edited, ["title"]);
    assert.deepEqual([r.value, r.revs], [{ title: "a", body: "y" }, { body: 2 }]);
  });
});

describe("R4 · planning fields", () => {
  test("estimates", () => {
    for (const [text, minutes] of [["90m", 90], ["2h 30m", 150], ["2h30m", 150], ["1d 2h", 600], ["", null]] as const) assert.equal(parseEstimate(text), minutes, text);
    for (const text of ["soon", "-1h", "0m", "2x"]) assert.equal(parseEstimate(text), undefined, text);
    for (const m of [1, 59, 60, 150, 480, 600]) assert.equal(parseEstimate(formatEstimate(m)), m);
  });

  test("create, patch, clear, limits, filters, export", async () => {
    const r = await call("POST", "projects/[id]/tasks", { params: { id: "atlas" }, body: { title: "Two", category: " Backend ", effort: "M", estimate: "2h 30m", agent: "Claude Code" } });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.category, r.data.effort, r.data.estimateMinutes, r.data.agent], ["Backend", "M", 150, "Claude Code"]);
    assert.equal((await call("POST", "projects/[id]/tasks", { params: { id: "nope-nope" }, body: { title: "x" } })).status, 404);
    for (const query of ["?category=backend", "?effort=M,XL", "?agent=claude%20code"]) assert.deepEqual((await call("GET", "tasks", { query })).data.map((t: Task) => t.id), [r.data.id], query);
    assert.equal((await call("GET", "tasks", { query: "?effort=XXL" })).status, 400);
    const patch = (body: unknown) => call("PATCH", "tasks/[id]", { ...at, body });
    for (const body of [{ category: "x".repeat(65) }, { agent: "x".repeat(101) }, { effort: "xl!" }, { estimateMinutes: 1.5 }, { estimateMinutes: 0 }, { estimate: "soon" }, { estimate: "1h", estimateMinutes: 60 }])
      assert.equal((await patch(body)).status, 400, JSON.stringify(body).slice(0, 40));
    assert.equal((await patch({ estimateMinutes: 45, effort: "XS" })).data.estimateMinutes, 45);
    const cleared = (await patch({ estimate: "", effort: null })).data;
    assert.deepEqual([cleared.estimateMinutes, cleared.effort], [null, null]);
    for (const md of [(await call("GET", "tasks/[id]/export", { params: { id: r.data.id } })).text, (await call("GET", "projects/[id]/export", { params: { id: "atlas" } })).text, (await call("GET", "export")).text])
      for (const s of ["Backend", "2h 30m", "Claude Code"]) assert.ok(md.includes(s), s);
  });

  test("filters: in the URL, counted, applied", () => {
    const f = filtersFromParams(new URLSearchParams("category=Backend&effort=S,M&agent=codex"));
    assert.deepEqual([f.category, f.effort, f.agent, activeFilterCount(f)], ["Backend", ["S", "M"], "codex", 3]);
    assert.deepEqual(filtersFromParams(filtersToParams(f)), f);
    const mk = (id: string, extra: Partial<Task>) => ({ ...task, id, ...extra });
    const tasks = [mk("a", { category: "backend", effort: "S", agent: "Codex" }), mk("b", { category: "backend", effort: "L", agent: "Codex" }), mk("c", {})];
    assert.deepEqual(filterTasks(tasks, f, "2026-12-29").map((t) => t.id), ["a"]);
  });
});

describe("R5 · pull requests and sessions", () => {
  test("provider and key come from the URL", () => {
    for (const [url, provider, key] of [
      ["https://github.com/acme/api/pull/42", "github", "api#42"],
      ["https://github.com/acme/api/pull/42/files#diff", "github", "api#42"],
      ["https://gitlab.com/acme/team/api/-/merge_requests/7", "gitlab", "api#7"],
      ["https://bitbucket.org/acme/api/pull-requests/3", "bitbucket", "api#3"],
      ["https://dev.azure.com/acme/proj/_git/api/pullrequest/9", "azure_devops", "api#9"],
      ["https://review.acme.example/c/12", "other", "review.acme.example/c/12"],
    ] as const)
      assert.deepEqual(parsePrUrl(url), { provider, key }, url);
    assert.equal(parsePrUrl("javascript:alert(1)"), null);
  });

  test("stored as sent, listed on the task, 409 twice, recorded in the history, removable", async () => {
    for (const [kind, url] of [["prs", "https://github.com/acme/api/pull/42?w=1#x"], ["sessions", "https://claude.ai/code/session_example?a=1#b"]] as const) {
      const r = await call("POST", `tasks/[id]/${kind}`, { ...at, body: { url } });
      assert.deepEqual([r.status, r.data.url], [201, url]);
      assert.equal((await call("POST", `tasks/[id]/${kind}`, { ...at, body: { url } })).status, 409);
      assert.equal((await call("GET", "tasks/[id]", at)).data[kind].length, 1);
      const slot = kind === "prs" ? "prId" : "sessionId";
      const one = { params: { id: task.id, [slot]: r.data.id } };
      assert.equal((await call("DELETE", `tasks/[id]/${kind}/[${slot}]`, one)).status, 200);
      assert.equal((await call("DELETE", `tasks/[id]/${kind}/[${slot}]`, one)).status, 404);
    }
    assert.equal((await call("GET", "tasks/[id]/history", { ...at, query: "?kind=event" })).data.length, 4);
  });
});

describe("R6 · recurring items", () => {
  const item = (extra: Partial<RecurringItem> = {}): RecurringItem => ({
    id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Report", notes: "", cadence: "daily", weekdays: [], monthDay: null, timeOfDay: null, timezone: "America/Bogota", active: true,
    createdAt: "2026-01-01T12:00:00.000Z", updatedAt: "2026-01-01T12:00:00.000Z", scheduledSince: extra.createdAt ?? "2026-01-01T12:00:00.000Z", ...extra,
  });
  const show = (i: RecurringItem, now: string, window: "today" | "week" = "today", occ: RecurringOccurrence[] = []) => dueOccurrences([i], occ, new Date(now), window).map((d) => `${d.periodKey} ${d.state}`);

  test("days are the item's own: 02:00 UTC is still yesterday in Bogotá", () => {
    const now = "2026-12-29T02:00:00.000Z";
    assert.equal(currentPeriod(item(), new Date(now)), "2026-12-28");
    assert.equal(currentPeriod(item({ timezone: "UTC" }), new Date(now)), "2026-12-29");
  });
  test("monthly on the 31st falls on the last day of shorter months", () => {
    const m = item({ cadence: "monthly", monthDay: 31 });
    for (const d of ["2026-02-28", "2028-02-29", "2026-04-30", "2026-12-31"]) assert.ok(isScheduledOn(m, d), d);
    for (const d of ["2028-02-28", "2026-12-30"]) assert.ok(!isScheduledOn(m, d), d);
  });
  test("overdue once its time has passed; only the latest missed day; a paused item has nothing", () => {
    const at9 = item({ timeOfDay: "09:00", createdAt: "2026-12-29T00:00:00.000Z", timezone: "UTC" });
    assert.deepEqual(show(at9, "2026-12-29T08:59:00.000Z"), ["2026-12-29 due"]);
    assert.deepEqual(show(at9, "2026-12-29T09:00:00.000Z"), ["2026-12-29 overdue"]);
    const weekly = item({ cadence: "weekly", weekdays: [1], timezone: "UTC" }); // 2026-12-28 is a Monday
    assert.deepEqual(show(weekly, "2026-12-30T12:00:00.000Z"), ["2026-12-28 overdue"]);
    assert.deepEqual(show(weekly, "2026-12-30T12:00:00.000Z", "week"), ["2026-12-28 overdue", "2027-01-04 upcoming"]);
    assert.deepEqual(show(item({ active: false }), "2026-12-30T12:00:00.000Z", "week"), []);
  });

  test("API: create, validate, done, replace, undo, history, pause; never a task", async () => {
    const proj = { params: { id: "atlas" } };
    for (const body of [{ title: "x", cadence: "weekly" }, { title: "x", cadence: "monthly" }, { title: "x", cadence: "daily", weekdays: [1] }, { title: "x", cadence: "hourly" }, { title: "x", cadence: "daily", timeOfDay: "25:00" }, { title: "x", cadence: "daily", timezone: "Mars/Olympus" }, { cadence: "daily" }])
      assert.equal((await call("POST", "projects/[id]/recurring", { ...proj, body })).status, 400, JSON.stringify(body));
    const r = await call("POST", "projects/[id]/recurring", { ...proj, body: { title: "Queue", cadence: "daily" } });
    assert.deepEqual([r.status, r.data.timezone, r.data.active], [201, "America/Bogota", true]);
    const one = { params: { id: r.data.id } };
    const due = async () => (await call("GET", "recurring/due", { query: "?projectId=atlas" })).data;
    assert.equal((await due())[0].state, "due");
    const mark = (body: unknown) => call("POST", "recurring/[id]/occurrences", { ...one, body });
    const done = await mark({ status: "done", note: "ok" });
    assert.equal(done.status, 201);
    assert.equal((await mark({ status: "skipped" })).status, 200, "replaced");
    assert.equal((await due())[0].state, "skipped");
    assert.equal((await call("GET", "recurring/[id]", one)).data.history.length, 1);
    const undo = { params: { id: r.data.id, periodKey: done.data.periodKey } };
    assert.equal((await call("DELETE", "recurring/[id]/occurrences/[periodKey]", undo)).status, 200);
    assert.equal((await call("DELETE", "recurring/[id]/occurrences/[periodKey]", undo)).status, 404);
    assert.equal((await call("PATCH", "recurring/[id]", { ...one, body: { active: false } })).data.active, false);
    assert.deepEqual(await due(), []);
    assert.equal((await call("GET", "tasks")).data.length, 1);
    assert.equal((await call("DELETE", "recurring/[id]", one)).status, 200);
    assert.equal((await call("GET", "recurring/[id]", one)).status, 404);
  });
});

describe("storage", () => {
  test("migration v7 keeps every row, and running it again changes nothing", async () => {
    const t = tempStore();
    try {
      const proj = await t.store.createProject({ name: "Atlas" });
      const old = await t.store.createTask({ projectId: proj.id, title: "Old", body: "kept", assignees: [{ kind: "self", name: "me" }] });
      await t.store.addTicket(old.id, { provider: "jira", key: "ABC-1" });
      const want = await t.store.getTask(old.id);
      t.store.close();
      const raw = new DatabaseSync(t.dbPath);
      raw.exec("DROP TABLE recurring_occurrences; DROP TABLE recurring_items; DROP TABLE task_sessions; DROP TABLE task_prs;");
      for (const c of ["category", "effort", "estimate_minutes", "agent"]) raw.exec(`ALTER TABLE tasks DROP COLUMN ${c}`);
      raw.exec("PRAGMA user_version = 6");
      raw.close();
      assert.deepEqual(await t.reopen().getTask(old.id), want);
      assert.equal((await t.store.health()).schemaVersion, 9);
      await t.store.updateTask(old.id, { category: "Backend" });
      t.store.close();
      const again = new DatabaseSync(t.dbPath);
      again.exec("PRAGMA user_version = 6");
      again.close();
      assert.equal((await t.reopen().getTask(old.id))!.category, "Backend");
    } finally {
      t.cleanup();
    }
  });

  test("a backup carries everything new, and one from before still restores", async () => {
    const t = tempStore();
    const u = tempStore();
    try {
      const proj = await t.store.createProject({ name: "Atlas" });
      const x = await t.store.createTask({ projectId: proj.id, title: "T", category: "Backend", effort: "L", estimateMinutes: 90, agent: "Codex" });
      await t.store.addPr(x.id, { provider: "github", key: "api#42", url: "https://github.com/acme/api/pull/42" });
      await t.store.addSession(x.id, { url: "https://claude.ai/code/session_example", label: "Fix" });
      const rec = await t.store.createRecurring({ projectId: proj.id, title: "Daily", cadence: "daily", timezone: "UTC" });
      await t.store.markOccurrence(rec.id, { periodKey: new Date().toISOString().slice(0, 10), status: "done", note: "ok" });
      const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("0.1.0")));
      await u.store.importWorkspace(validateBackup(snap));
      const back = JSON.parse(JSON.stringify(await u.store.exportWorkspace("0.1.0")));
      assert.deepEqual({ ...back, exportedAt: "" }, { ...snap, exportedAt: "" });
      for (const k of ["sessions", "prs", "recurringItems", "recurringOccurrences"]) delete snap[k];
      for (const k of ["category", "effort", "estimateMinutes", "agent"]) delete snap.tasks[0][k];
      const legacy = validateBackup(snap);
      assert.ok(legacy);
    } finally {
      t.cleanup();
      u.cleanup();
    }
  });

  test("a backup with an unsafe link is refused", async () => {
    await iso.t.store.addPr(task.id, { provider: "github", key: "api#42", url: "https://github.com/acme/api/pull/42" });
    const snap = JSON.parse(JSON.stringify(await iso.t.store.exportWorkspace("t")));
    snap.prs[0].url = "javascript:alert(1)";
    assert.throws(() => validateBackup(snap));
  });
});
