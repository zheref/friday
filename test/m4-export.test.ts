// M4 — copy-paste-all bundles: complete, deterministic Markdown for a task, a project and
// several projects; GET /api/v1/export (selection, validation, auth gate, size cap).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import * as exportRoute from "../src/app/api/v1/export/route.ts";
import * as projectExport from "../src/app/api/v1/projects/[id]/export/route.ts";
import * as taskExport from "../src/app/api/v1/tasks/[id]/export/route.ts";
import { resetAccessConfigForTests } from "../src/lib/auth.ts";
import { bundleQuery, toggleAll } from "../src/lib/bundle-select.ts";
import { bundleToMarkdown, codeSpan, projectToMarkdown, taskToMarkdown } from "../src/lib/markdown.ts";
import type { ProjectContext } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const call = (h: unknown, url: string, headers: Record<string, string> = {}, params: Record<string, string> = {}) =>
  (h as Handler)(new Request(`http://127.0.0.1${url}`, { headers }), { params: Promise.resolve(params) });

let t: TempStore;
let saved: unknown;
const g = globalThis as { __fridayStorage?: unknown };
beforeEach(() => {
  t = tempStore();
  saved = g.__fridayStorage;
  g.__fridayStorage = t.store;
});
afterEach(() => {
  g.__fridayStorage = saved;
  t.cleanup();
});

async function workspace() {
  const s = t.store;
  const a = await s.createProject({ name: "Alpha", description: "# Goal\nShip **it**." });
  const b = await s.createProject({ name: "Beta", status: "paused" });
  const task = await s.createTask({
    projectId: a.id,
    title: "Wire the API",
    status: "in_progress",
    priority: "high",
    deadline: "2026-12-31",
    assignees: [{ kind: "agent", name: "codex" }, { kind: "self", name: "me" }],
    body: "## Acceptance\n- [ ] works",
  });
  await s.createTask({ projectId: a.id, title: "Done thing", status: "done" });
  await s.createTask({ projectId: b.id, title: "Beta task" });
  await s.createNote({ projectId: a.id, title: "Research", body: "# H1 in note\nbody" });
  await s.createDecision({ projectId: a.id, title: "Use SQLite", context: "ctx", decision: "node:sqlite", consequences: "one file" });
  await s.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "depends_on", note: "needs auth" });
  await s.createAttachment({ projectId: a.id, taskId: task.id, filename: "spec`v2`.txt", mimeType: "text/plain", data: new TextEncoder().encode("x") });
  await s.createAttachment({ projectId: a.id, filename: "logo.png", mimeType: "image/png", data: new Uint8Array([1, 2]) });
  return { a, b, task };
}

const shuffled = (c: ProjectContext): ProjectContext => ({
  ...c,
  tasks: [...c.tasks].reverse(),
  notes: [...c.notes].reverse(),
  decisions: [...c.decisions].reverse(),
  attachments: [...c.attachments].reverse(),
  links: { outgoing: [...c.links.outgoing].reverse(), incoming: [...c.links.incoming].reverse() },
});

describe("M4 · deterministic, complete Markdown", () => {
  test("project export: byte-identical across calls and input orderings; no wall clock", async () => {
    const { a } = await workspace();
    const ctx = (await t.store.getProjectContext(a.id))!;
    const one = projectToMarkdown(ctx);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(projectToMarkdown(ctx), one, "no timestamp of the moment of export");
    assert.equal(projectToMarkdown(shuffled(ctx)), one, "explicit orderings, not the storage's");
    const latest = [ctx.project.updatedAt, ...ctx.tasks.map((x) => x.updatedAt), ...ctx.attachments.map((x) => x.createdAt)].sort().at(-1)!;
    assert.ok(one.endsWith(`_Exported from Friday · as of ${latest}_\n`), "as of the newest change it contains");
  });

  test("project export covers tasks, bodies, assignments, deadlines, notes, decisions, links, attachments", async () => {
    const { a } = await workspace();
    const md = projectToMarkdown((await t.store.getProjectContext(a.id))!);
    for (const s of [
      "# Project: Alpha",
      "## Overview",
      "### Goal", // description demoted
      "### In progress (1)",
      "#### Wire the API",
      "- **Deadline:** 2026-12-31",
      "- **Assignees:** codex (agent), me (self)",
      "##### Acceptance", // task body demoted under its heading
      "**Attachments**",
      "- ``spec`v2`.txt`` — 1 B, text/plain",
      "## Decisions log",
      "**Consequences**",
      "## Notes",
      "#### H1 in note",
      "## Linked projects",
      "this **depends on** → Beta",
      "— needs auth",
      "## Attachments",
      "`logo.png`",
    ]) {
      assert.ok(md.includes(s), `missing: ${s}`);
    }
  });

  test("task export is complete and deterministic", async () => {
    const { a, task } = await workspace();
    const atts = await t.store.listAttachments({ taskId: task.id });
    const md = taskToMarkdown(task, await t.store.getProject(a.id), atts);
    assert.equal(taskToMarkdown(task, await t.store.getProject(a.id), [...atts].reverse()), md);
    for (const s of ["# Task: Wire the API", "- **Project:** Alpha", "- **Status:** In progress", "- **Priority:** high", "- **Deadline:** 2026-12-31", "codex (agent)", "## Description", "### Acceptance", "## Attachments"]) {
      assert.ok(md.includes(s), s);
    }
  });

  test("codeSpan survives backticks; titles with newlines stay one heading", () => {
    assert.equal(codeSpan("plain"), "`plain`");
    assert.equal(codeSpan("a`b"), "``a`b``");
    assert.equal(codeSpan("`x`"), "`` `x` ``");
    assert.equal(codeSpan("a``b"), "```a``b```");
  });

  test("bundle: summary, contents in the given order, each project one level down", async () => {
    const { a, b } = await workspace();
    const ctxs = [(await t.store.getProjectContext(b.id))!, (await t.store.getProjectContext(a.id))!];
    const md = bundleToMarkdown(ctxs);
    assert.ok(md.startsWith("# Friday context bundle\n"));
    assert.match(md, /- \*\*Projects:\*\* 2 · \*\*Tasks:\*\* 2 open \/ 3 total · \*\*Notes:\*\* 1 · \*\*Decisions:\*\* 1/);
    assert.match(md, /1\. Beta \(`prj_[^`]+`\) — paused, 1 open task\n2\. Alpha \(`prj_[^`]+`\) — active, 1 open task/);
    assert.ok(md.indexOf("## Project: Beta") < md.indexOf("## Project: Alpha"));
    assert.match(md, /^### Tasks$/m);
    assert.match(md, /^##### Wire the API$/m);
    assert.doesNotMatch(md, /^# Project:/m, "no second top-level title");
    assert.equal((md.match(/_Exported from Friday/g) ?? []).length, 1, "one footer for the whole bundle");
    assert.equal(bundleToMarkdown(ctxs.map(shuffled)), md, "deterministic");
    assert.match(bundleToMarkdown([]), /_No projects\._/);
  });

  test("selection helpers: all → no ids (short URL); toggle all over the visible rows", () => {
    assert.deepEqual(bundleQuery(["prj_a", "prj_b"], 2), { all: true, search: "" });
    assert.deepEqual(bundleQuery(["prj_b"], 2), { all: false, search: "projectIds=prj_b" });
    assert.deepEqual([...toggleAll(new Set(["x"]), ["a", "b"])].sort(), ["a", "b", "x"]);
    assert.deepEqual([...toggleAll(new Set(["a", "b", "x"]), ["a", "b"])], ["x"]);
  });
});

describe("M4 · GET /api/v1/export (multi-project bundle route)", () => {
  const get = (q = "", headers: Record<string, string> = {}) => call(exportRoute.GET, `/api/v1/export${q}`, headers);

  test("all projects when projectIds is omitted; the order given otherwise, de-duplicated", async () => {
    const { a, b } = await workspace();
    const all = await get();
    assert.equal(all.status, 200);
    assert.equal(all.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(all.headers.get("x-friday-bundle-projects"), "2");
    const text = await all.text();
    assert.ok(text.includes("## Project: Alpha") && text.includes("## Project: Beta"));
    const some = await (await get(`?projectIds=${b.id},${a.id},${b.id}`)).text();
    assert.ok(some.indexOf("## Project: Beta") < some.indexOf("## Project: Alpha"));
    assert.equal((some.match(/## Project: Beta/g) ?? []).length, 1);
    const one = await get(`?projectIds=${a.id}`);
    assert.doesNotMatch(await one.text(), /Project: Beta/);
  });

  test("?download names the file; ?format=json returns markdown + ids + size", async () => {
    const { a } = await workspace();
    assert.equal((await get("?download")).headers.get("content-disposition"), 'attachment; filename="friday-bundle.md"');
    const j = (await (await get(`?projectIds=${a.id}&format=json`)).json()) as { data: { markdown: string; projectIds: string[]; bytes: number } };
    assert.deepEqual(j.data.projectIds, [a.id]);
    assert.equal(j.data.bytes, Buffer.byteLength(j.data.markdown));
  });

  test("validation: empty, malformed, too many, and unknown ids — precise 4xx", async () => {
    const { a } = await workspace();
    const msg = async (r: Response) => ((await r.json()) as { error: { message: string } }).error.message;
    let r = await get("?projectIds=");
    assert.equal(r.status, 400);
    assert.match(await msg(r), /at least one project id/);
    r = await get(`?projectIds=${a.id},../etc`);
    assert.equal(r.status, 400);
    assert.match(await msg(r), /"\.\.\/etc" is not a project id/);
    r = await get(`?projectIds=${Array.from({ length: 201 }, (_, i) => `prj_x${String(i).padStart(4, "0")}`).join(",")}`);
    assert.equal(r.status, 400);
    assert.match(await msg(r), /201 projects — at most 200/);
    r = await get(`?projectIds=${a.id},prj_missing1`);
    assert.equal(r.status, 404);
    assert.match(await msg(r), /Project prj_missing1 not found/);
  });

  test("size cap: past FRIDAY_MAX_BUNDLE_MB it refuses with 413 and says what to do", async () => {
    const p = await t.store.createProject({ name: "Big" });
    await t.store.createNote({ projectId: p.id, title: "huge", body: "x".repeat(20_000) });
    const prev = process.env.FRIDAY_MAX_BUNDLE_MB;
    process.env.FRIDAY_MAX_BUNDLE_MB = "0.01"; // ~10 KB
    try {
      const r = await get();
      assert.equal(r.status, 413);
      const body = (await r.json()) as { error: { message: string; details: { maxBytes: number } } };
      assert.match(body.error.message, /over the 0\.0 MB limit — pick fewer projects/);
      assert.equal(body.error.details.maxBytes, 10485);
    } finally {
      if (prev === undefined) delete process.env.FRIDAY_MAX_BUNDLE_MB;
      else process.env.FRIDAY_MAX_BUNDLE_MB = prev;
    }
    assert.equal((await get()).status, 200, "the default cap (8 MB) admits it");
  });

  test("auth gate: with a token configured, every export route needs it (401 → 200 with Bearer)", async () => {
    const { a, task } = await workspace();
    const keys = ["FRIDAY_ACCESS_TOKEN", "FRIDAY_AUTH_LOOPBACK", "FRIDAY_LAN_ENV_FILE"] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.FRIDAY_ACCESS_TOKEN = "m4-test-token-m4-test-token";
    process.env.FRIDAY_AUTH_LOOPBACK = "1"; // loopback must authenticate too
    delete process.env.FRIDAY_LAN_ENV_FILE;
    resetAccessConfigForTests();
    try {
      const routes: [unknown, string, Record<string, string>][] = [
        [exportRoute.GET, "/api/v1/export", {}],
        [projectExport.GET, `/api/v1/projects/${a.id}/export`, { id: a.id }],
        [taskExport.GET, `/api/v1/tasks/${task.id}/export`, { id: task.id }],
      ];
      for (const [h, url, params] of routes) {
        const denied = await call(h, url, {}, params);
        assert.equal(denied.status, 401, url);
        assert.doesNotMatch(await denied.text(), /Alpha|Wire the API/, "nothing leaks in the refusal");
        assert.equal((await call(h, url, { authorization: "Bearer wrong" }, params)).status, 401);
        const okRes = await call(h, url, { authorization: "Bearer m4-test-token-m4-test-token" }, params);
        assert.equal(okRes.status, 200, url);
        assert.match(okRes.headers.get("cache-control") ?? "", /no-store/, "gated responses are never cached");
      }
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
      resetAccessConfigForTests();
    }
  });
});
