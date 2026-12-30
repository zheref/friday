// M10 — subtasks, each project's remembered layout, recurring timelines: storage, API, CLI, backups.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { validateBackup } from "../src/lib/backup.ts";
import { previewBackup } from "../src/lib/backup-preview.ts";
import { DENYLIST_MESSAGE } from "../src/lib/denylist.ts";
import { openBlockers } from "../src/lib/history.ts";
import { activeOccurrence, itemTimeline, type RecurringItem, type RecurringOccurrence, TIMELINE_MISSED } from "../src/lib/recurring.ts";
import type { Project, Subtask, Task } from "../src/lib/storage/types.ts";
import { MAX_SUBTASK_TITLE, MAX_SUBTASKS } from "../src/lib/subtasks.ts";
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
  return { status: res.status, text, data: json?.data, message: json?.error?.message as string | undefined };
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

const SUB = "tasks/[id]/subtasks";
const sub = (s: Subtask, tid = task.id) => ({ params: { id: tid, subtaskId: s.id } });
const add = async (...titles: string[]) => (await call("POST", SUB, { ...at, body: { titles } })).data as Subtask[];
const shown = async () => ((await call("GET", SUB, at)).data as Subtask[]).map((s) => `${s.position}${s.done ? "x" : "-"}${s.title}`);
const events = async () => (await iso.t.store.listHistory(task.id))!.filter((h) => h.kind === "event").map((h) => h.body).reverse();

describe("subtasks · API", () => {
  test("one, several, with done; in order; carried by every answer that holds the task", async () => {
    const one = await call("POST", SUB, { ...at, body: { title: "  One " } });
    assert.equal(one.status, 201, one.text);
    assert.deepEqual([one.data.title, one.data.done, one.data.position, one.data.taskId], ["One", false, 0, task.id]);
    assert.equal((await call("POST", SUB, { ...at, body: { items: [{ title: "Two", done: true }, { title: "Three" }] } })).data.length, 2);
    assert.deepEqual(await shown(), ["0-One", "1xTwo", "2-Three"]);
    assert.equal((await call("GET", "tasks/[id]", at)).data.subtasks.length, 3);
    assert.equal((await call("GET", "tasks", { query: "" })).data[0].subtasks.length, 3);
    assert.equal((await call("GET", "projects/[id]", { params: { id: p.id }, query: "?include=context" })).data.tasks[0].subtasks.length, 3);
  });

  test("bad bodies are refused, and a refused list adds nothing", async () => {
    const long = "x".repeat(MAX_SUBTASK_TITLE + 1);
    for (const body of [{}, { title: "" }, { title: "  " }, { title: 1 }, { title: long }, { title: "a", done: "yes" }, { titles: [] }, { titles: ["ok", ""] }, { titles: ["ok", long] }, { items: [{ title: "ok" }, { name: "x" }] }, { title: "a", titles: ["b"] }, { title: "a", extra: 1 }]) {
      const r = await call("POST", SUB, { ...at, body });
      assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 60)}: ${r.text}`);
    }
    assert.deepEqual(await shown(), []);
    assert.equal((await call("POST", SUB, { params: { id: "tsk_missing1" }, body: { title: "a" } })).status, 404);
    assert.equal((await call("GET", SUB, { params: { id: "tsk_missing1" } })).status, 404);
  });

  test(`at most ${MAX_SUBTASKS} per task`, async () => {
    await add(...Array.from({ length: MAX_SUBTASKS }, (_, i) => `s${i}`));
    const r = await call("POST", SUB, { ...at, body: { title: "one too many" } });
    assert.ok(r.status >= 400 && r.status < 500, r.text);
    assert.equal((await shown()).length, MAX_SUBTASKS);
  });

  test("done, undone, rename, move, reorder, remove; the task's status is untouched", async () => {
    const [a, b, c] = await add("A", "B", "C");
    for (const s of [a, b, c]) assert.equal((await call("POST", `${SUB}/[subtaskId]/done`, sub(s))).data.done, true);
    assert.equal((await call("GET", "tasks/[id]", at)).data.status, "pending");
    assert.equal((await call("POST", `${SUB}/[subtaskId]/undone`, sub(a))).data.done, false);
    assert.equal((await call("PATCH", `${SUB}/[subtaskId]`, { ...sub(a), body: { title: "A2", position: 99 } })).data.position, 2);
    assert.deepEqual(await shown(), ["0xB", "1xC", "2-A2"]);
    for (const ids of [[a.id], [a.id, b.id, b.id], [a.id, b.id, "sub_missing1"], [], "x"]) assert.equal((await call("POST", `${SUB}/reorder`, { ...at, body: { ids } })).status, 400, JSON.stringify(ids));
    assert.equal((await call("POST", `${SUB}/reorder`, { ...at, body: { ids: [c.id, a.id, b.id] } })).status, 200);
    assert.deepEqual(await shown(), ["0xC", "1-A2", "2xB"]);
    assert.deepEqual((await call("DELETE", `${SUB}/[subtaskId]`, sub(a))).data, { id: a.id, deleted: true });
    assert.deepEqual(await shown(), ["0xC", "1xB"]);
    assert.equal((await call("DELETE", `${SUB}/[subtaskId]`, sub(a))).status, 404);
    for (const body of [{ position: -1 }, { position: 1.5 }, { done: 1 }, { taskId: "x" }]) assert.equal((await call("PATCH", `${SUB}/[subtaskId]`, { ...sub(b), body })).status, 400, JSON.stringify(body));
  });

  test("a subtask is reached only through its own task", async () => {
    const [a] = await add("A");
    const other = await iso.t.store.createTask({ projectId: p.id, title: "Other" });
    assert.equal((await call("PATCH", `${SUB}/[subtaskId]`, { ...sub(a, other.id), body: { done: true } })).status, 404);
    assert.equal((await call("POST", `${SUB}/[subtaskId]/done`, sub(a, other.id))).status, 404);
    assert.equal((await call("DELETE", `${SUB}/[subtaskId]`, sub(a, other.id))).status, 404);
    assert.deepEqual(await shown(), ["0-A"]);
  });

  test("history: added, done, reopened and removed; nothing for a change that changes nothing", async () => {
    const [a] = await add("A", "B");
    await call("POST", `${SUB}/[subtaskId]/done`, sub(a));
    await call("POST", `${SUB}/[subtaskId]/done`, sub(a));
    await call("PATCH", `${SUB}/[subtaskId]`, { ...sub(a), body: { title: "A2", position: 1 } });
    await call("POST", `${SUB}/[subtaskId]/undone`, sub(a));
    await call("DELETE", `${SUB}/[subtaskId]`, sub(a));
    assert.deepEqual((await events()).filter((e) => /ubtask/.test(e)), ["2 subtasks added: A; B", "Subtask done: A", "Subtask reopened: A2", "Subtask removed: A2"]);
  });

  test("denylist: a protected name in a title is refused everywhere, and stores nothing", async () => {
    const [a] = await add("A");
    const file = path.join(iso.t.dir, "deny.txt");
    const saved = process.env.FRIDAY_DENYLIST_FILE;
    process.env.FRIDAY_DENYLIST_FILE = file;
    fs.writeFileSync(file, "zorblatt\n");
    try {
      for (const r of [
        await call("POST", SUB, { ...at, body: { title: "Ask Zorblatt" } }),
        await call("POST", SUB, { ...at, body: { titles: ["fine", "ZORBLATT"] } }),
        await call("POST", SUB, { ...at, body: { items: [{ title: "zorblatt" }] } }),
        await call("PATCH", `${SUB}/[subtaskId]`, { ...sub(a), body: { title: "zorblatt" } }),
      ])
        assert.deepEqual([r.status, r.message], [422, DENYLIST_MESSAGE]);
      assert.deepEqual(await shown(), ["0-A"]);
    } finally {
      if (saved === undefined) delete process.env.FRIDAY_DENYLIST_FILE;
      else process.env.FRIDAY_DENYLIST_FILE = saved;
    }
  });

  test("Markdown: progress on every task, the checklist in order", async () => {
    const md = async () => (await call("GET", "tasks/[id]/export", at)).text;
    assert.match(await md(), /\*\*Progress:\*\* 0%/);
    const [a] = await add("Write [it]", "Test it", "Ship it");
    await call("POST", `${SUB}/[subtaskId]/done`, sub(a));
    const text = await md();
    assert.match(text, /\*\*Progress:\*\* 1\/3 subtasks \(33%\)/);
    assert.match(text, /## Subtasks\n+- \[x\] Write .*\n- \[ \] Test it\n- \[ \] Ship it/);
    assert.match((await call("GET", "projects/[id]/export", { params: { id: p.id } })).text, /1\/3 subtasks \(33%\)/);
  });

  test("deleting the task takes its subtasks", async () => {
    await add("A");
    await iso.t.store.deleteTask(task.id);
    assert.deepEqual((await iso.t.store.exportWorkspace("t")).subtasks, []);
  });
});

describe("viewMode", () => {
  const at = () => ({ params: { id: p.id } });
  test("list by default, saved, validated; switching it doesn't count as editing the project", async () => {
    assert.equal((await call("GET", "projects/[id]", at())).data.viewMode, "list");
    const { updatedAt } = (await iso.t.store.getProject(p.id))!; // adding a task touched it
    const r = await call("PATCH", "projects/[id]", { ...at(), body: { viewMode: "board" } });
    assert.deepEqual([r.data.viewMode, r.data.updatedAt], ["board", updatedAt]);
    assert.equal((await call("GET", "projects")).data[0].viewMode, "board");
    assert.equal((await call("PATCH", "projects/[id]", { ...at(), body: { name: "Renamed" } })).data.viewMode, "board");
    for (const viewMode of ["grid", "BOARD", 1]) assert.equal((await call("PATCH", "projects/[id]", { ...at(), body: { viewMode } })).status, 400, String(viewMode));
    assert.equal((await call("POST", "projects", { body: { name: "B", viewMode: "board" } })).data.viewMode, "board");
  });
});

describe("migration v9 and backups", () => {
  test("a v8 workspace opens with every row, no subtasks and lists; running it again changes nothing", async () => {
    const t = tempStore();
    try {
      const proj = await t.store.createProject({ name: "Atlas" });
      const old = await t.store.createTask({ projectId: proj.id, title: "Old", body: "kept" });
      const want = await t.store.getProject(proj.id);
      t.store.close();
      const raw = new DatabaseSync(t.dbPath);
      raw.exec("DROP TABLE task_subtasks; ALTER TABLE projects DROP COLUMN view_mode; PRAGMA user_version = 8");
      raw.close();
      assert.deepEqual(await t.reopen().getTask(old.id), old);
      assert.deepEqual(await t.store.getProject(proj.id), want);
      assert.equal((await t.store.health()).schemaVersion, 9);
      await t.store.addSubtasks(old.id, [{ title: "New" }]);
      await t.store.updateProject(proj.id, { viewMode: "board" });
      t.store.close();
      const again = new DatabaseSync(t.dbPath);
      again.exec("PRAGMA user_version = 8");
      again.close();
      assert.equal((await t.reopen().getTask(old.id))!.subtasks[0].title, "New");
      assert.equal((await t.store.getProject(proj.id))!.viewMode, "board");
    } finally {
      t.cleanup();
    }
  });

  test("round trip; a backup from before subtasks and layouts still restores; a bad one is refused", async () => {
    const t = tempStore();
    const u = tempStore();
    const v = tempStore();
    try {
      const proj = await t.store.createProject({ name: "Atlas", viewMode: "board" });
      const x = await t.store.createTask({ projectId: proj.id, title: "T" });
      await t.store.addSubtasks(x.id, [{ title: "A", done: true }, { title: "B" }]);
      const snap = JSON.parse(JSON.stringify(await t.store.exportWorkspace("0.1.0")));
      await u.store.importWorkspace(validateBackup(snap));
      const back = JSON.parse(JSON.stringify(await u.store.exportWorkspace("0.1.0")));
      assert.deepEqual({ ...back, exportedAt: "" }, { ...snap, exportedAt: "" });
      const preview = previewBackup(JSON.stringify(snap));
      assert.ok(preview.ok && preview.counts.subtasks === 2);

      const orphan = structuredClone(snap);
      orphan.subtasks[0].taskId = "tsk_missing1";
      assert.throws(() => validateBackup(orphan));
      const mode = structuredClone(snap);
      mode.projects[0].viewMode = "grid";
      assert.throws(() => validateBackup(mode));

      delete snap.subtasks;
      delete snap.projects[0].viewMode;
      await v.store.importWorkspace(validateBackup(snap));
      assert.equal((await v.store.getProject(proj.id))!.viewMode, "list");
      assert.deepEqual((await v.store.getTask(x.id))!.subtasks, []);
    } finally {
      for (const s of [t, u, v]) s.cleanup();
    }
  });
});

describe("recurring: what a card toggles, and an item's timeline", () => {
  const item: RecurringItem = { id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: "Check", notes: "", cadence: "daily", weekdays: [], monthDay: null, timeOfDay: null, timezone: "UTC", active: true, scheduledSince: "2026-12-01T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
  const now = new Date("2026-12-29T12:00:00.000Z");
  const occ = (periodKey: string, status: "done" | "skipped"): RecurringOccurrence => ({ id: `occ_${periodKey}`, recurringItemId: item.id, periodKey, status, note: null, actedAt: "2026-12-29T00:00:00.000Z" }) as RecurringOccurrence;

  test("a card acts on the latest period that has come, never on an upcoming one", () => {
    const row = (periodKey: string, state: "overdue" | "due" | "upcoming" | "done") => ({ periodKey, state, today: "2026-12-29" });
    assert.equal(activeOccurrence([row("2026-12-28", "overdue"), row("2026-12-29", "due"), row("2026-12-30", "upcoming")])!.periodKey, "2026-12-29");
    assert.equal(activeOccurrence([row("2026-12-30", "upcoming")]), null);
    assert.equal(activeOccurrence([]), null);
  });

  test("timeline: next, today, missed (at most a week of them) and everything recorded", () => {
    const rows = itemTimeline(item, [occ("2026-12-28", "done"), occ("2026-12-02", "skipped")], now);
    assert.deepEqual(rows.slice(0, 3).map((r) => [r.periodKey, r.state]), [["2026-12-30", "upcoming"], ["2026-12-29", "due"], ["2026-12-28", "done"]]);
    assert.equal(rows.filter((r) => r.state === "overdue").length, TIMELINE_MISSED);
    assert.deepEqual([rows.at(-1)!.periodKey, rows.at(-1)!.state], ["2026-12-02", "skipped"]);
    assert.deepEqual(itemTimeline({ ...item, active: false }, [occ("2026-12-28", "done")], now).map((r) => r.state), ["done"], "paused: only what was recorded");
  });

  test("the API's timeline follows a toggle", async () => {
    const r = await iso.t.store.createRecurring({ projectId: p.id, title: "Daily", cadence: "daily", timezone: "UTC" });
    const at = { params: { id: r.id } };
    const today = async () => (await call("GET", "recurring/[id]", at)).data.timeline.find((o: { periodKey: string; today: string }) => o.periodKey === o.today);
    const { periodKey, state } = await today();
    assert.equal(state, "due");
    await call("POST", "recurring/[id]/occurrences", { ...at, body: { status: "done", periodKey } });
    assert.equal((await today()).state, "done");
    await iso.t.store.clearOccurrence(r.id, periodKey);
    assert.equal((await today()).state, "due");
  });
});

test("open blockers: undeleted blocker entries of an unfinished task", () => {
  const list = [{ kind: "blocker" as const, deletedAt: null }, { kind: "blocker" as const, deletedAt: "x" }, { kind: "update" as const, deletedAt: null }];
  assert.equal(openBlockers(list, "ongoing").length, 1);
  assert.equal(openBlockers(list, "completed").length, 0);
});

describe("CLI", () => {
  const CLI = fileURLToPath(new URL("../bin/friday.mjs", import.meta.url));
  /** What the CLI sends, against a server that answers anything. */
  async function sent(...args: string[]) {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => (seen.push(`${req.method} ${req.url} ${body}`.trim()), res.setHeader("content-type", "application/json"), res.end('{"data":[]}')));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const code = await new Promise<number>((r) => execFile(process.execPath, [CLI, ...args, "--url", `http://127.0.0.1:${port}`], { env: { ...process.env, FRIDAY_ACCESS_TOKEN: "" } }, (e) => r(e ? Number(e.code) : 0)));
    server.close();
    return { code, seen };
  }
  const base = "/api/v1/tasks/tsk_aaaa1111/subtasks";
  for (const [args, want] of [
    [["subtasks", "list", "tsk_aaaa1111"], `GET ${base}`],
    [["subtask", "add", "tsk_aaaa1111", "A", "B"], `POST ${base} {"items":[{"title":"A"},{"title":"B"}]}`],
    [["subtask", "done", "tsk_aaaa1111", "sub_aaaa1111"], `POST ${base}/sub_aaaa1111/done`],
    [["subtask", "undone", "tsk_aaaa1111", "sub_aaaa1111"], `POST ${base}/sub_aaaa1111/undone`],
    [["subtask", "update", "tsk_aaaa1111", "sub_aaaa1111", "--title", "C", "--position", "0"], `PATCH ${base}/sub_aaaa1111 {"title":"C","position":0}`],
    [["subtask", "reorder", "tsk_aaaa1111", "sub_bbbb2222", "sub_aaaa1111"], `POST ${base}/reorder {"ids":["sub_bbbb2222","sub_aaaa1111"]}`],
    [["subtask", "remove", "tsk_aaaa1111", "sub_aaaa1111"], `DELETE ${base}/sub_aaaa1111`],
    [["project", "update", "atlas", "--view", "board"], `PATCH /api/v1/projects/atlas {"viewMode":"board"}`],
  ] as [string[], string][])
    test(args.join(" "), async () => {
      const { code, seen } = await sent(...args);
      assert.equal(code, 0);
      assert.equal(seen.at(-1), want);
    });
  test("usage errors reach no server", async () => {
    for (const args of [["subtasks", "add", "tsk_aaaa1111"], ["subtasks", "done", "tsk_aaaa1111"], ["subtasks", "update", "tsk_aaaa1111", "sub_aaaa1111"]]) assert.deepEqual(await sent(...args), { code: 2, seen: [] }, args.join(" "));
  });
});
