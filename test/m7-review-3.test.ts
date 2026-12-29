// M7 Codex pass 3 — regression: assignees are checked against the denylist as they are stored.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { DENYLIST_MESSAGE } from "../src/lib/denylist.ts";
import type { Task } from "../src/lib/storage/types.ts";
import { isolateWorkspace } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = new URL("../src/app/api/v1/", import.meta.url);

async function call(method: string, route: string, opts: { params?: Record<string, string>; query?: string; body?: unknown } = {}) {
  const mod = (await import(new URL(`${route}/route.ts`, API).href)) as Record<string, Handler>;
  const body = opts.body === undefined ? {} : opts.body instanceof FormData ? { body: opts.body } : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } };
  const res = await mod[method](new Request(`http://127.0.0.1/api/v1/x${opts.query ?? ""}`, { method, ...body }), { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  const json = JSON.parse(text);
  return { status: res.status, text, json, data: json.data, message: json.error?.message as string | undefined, issues: json.error?.issues as string[] | undefined };
}

let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
let task: Task;
const savedList = process.env.FRIDAY_DENYLIST_FILE;
let list: string;
const deny = (...terms: string[]) => fs.writeFileSync(list, terms.join("\n"));
const store = () => iso.t.store;

before(async () => {
  iso = await isolateWorkspace();
  list = path.join(iso.t.dir, "deny.txt");
  process.env.FRIDAY_DENYLIST_FILE = list;
});
after(() => {
  process.env.FRIDAY_DENYLIST_FILE = savedList;
  iso.restore();
});
beforeEach(async () => {
  fs.rmSync(list, { recursive: true, force: true });
  for (const x of await store().listProjects()) await store().deleteProject(x.id);
  const p = await store().createProject({ name: "Atlas" });
  task = await store().createTask({ projectId: p.id, title: "Wire it" });
});

describe("P1 · assignees are checked after shorthand is expanded", () => {
  // Every way to say "self" that the request's own text doesn't reveal: all are stored as "me".
  const forms = [["self"], [{ kind: "self" }], [{ kind: "self", name: "" }], ["agent:claude", "self"]];

  test("“Me” on the list: creating and updating are refused, and nothing is stored", async () => {
    const projectId = task.projectId;
    deny("Me");
    for (const assignees of forms) {
      const created = await call("POST", "tasks", { body: { projectId, title: "Fix it", assignees } });
      assert.deepEqual([created.status, created.message], [422, DENYLIST_MESSAGE], JSON.stringify(assignees));
      const updated = await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { assignees } });
      assert.deepEqual([updated.status, updated.message], [422, DENYLIST_MESSAGE], JSON.stringify(assignees));
    }
    assert.deepEqual(await store().listTasks(), [task], "no task added, the existing one unchanged");
    assert.deepEqual(await store().listHistory(task.id), []);
    assert.equal((await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { assignees: ["agent:claude"] } })).status, 200);
  });

  test("without it, “self” still works", async () => {
    deny("zorblatt");
    const r = await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { assignees: ["self"] } });
    assert.deepEqual(r.data.assignees, [{ kind: "self", name: "me" }]);
  });
});
