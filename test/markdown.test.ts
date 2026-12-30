import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { projectToMarkdown, taskToMarkdown } from "../src/lib/markdown.ts";
import type { Attachment, Project, Task } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

const project: Project = {
  id: "prj_abc123",
  codename: "atlas",
  name: "Atlas",
  description: "# Goals\nShip it.",
  status: "active",
  metadata: { repo: "~/Code/atlas", stage: 2 },
  viewMode: "list",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
};

const task: Task = {
  id: "tsk_abc123",
  projectId: project.id,
  title: "Wire API",
  body: "# Details\n```md\n# not a heading inside a fence\n```\n## Sub",
  status: "ongoing",
  priority: "high",
  deadline: "2027-01-15",
  assignees: [{ kind: "self", name: "me" }, { kind: "agent", name: "claude" }],
  tickets: [], category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [],
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
};

const att: Attachment = {
  id: "att_abc123",
  projectId: project.id,
  taskId: task.id,
  filename: "spec.pdf",
  mimeType: "application/pdf",
  size: 2048,
  sha256: "0".repeat(64),
  createdAt: "2026-12-03T10:00:00.000Z",
};

describe("taskToMarkdown", () => {
  test("header, fields, demoted body headings, fenced code untouched, attachments", () => {
    const md = taskToMarkdown(task, project, [att]);
    assert.ok(md.startsWith("# Task: Wire API\n"));
    assert.match(md, /- \*\*Project:\*\* Atlas \(`prj_abc123`\)/);
    assert.match(md, /- \*\*Status:\*\* Ongoing/);
    assert.match(md, /- \*\*Deadline:\*\* 2027-01-15/);
    assert.match(md, /- \*\*Assignees:\*\* me \(self\), claude \(agent\)/);
    assert.match(md, /^## Description$/m);
    assert.match(md, /^### Details$/m, "body h1 demoted below ## Description");
    assert.match(md, /^#### Sub$/m);
    assert.match(md, /^# not a heading inside a fence$/m, "code fences are left alone");
    assert.match(md, /`spec\.pdf` — 2\.0 KB, application\/pdf/);
    assert.ok(md.endsWith("\n"));
  });

  test("empty body and missing project degrade gracefully", () => {
    const md = taskToMarkdown({ ...task, body: "", assignees: [], deadline: null }, null);
    assert.match(md, /_No description\._/);
    assert.match(md, /- \*\*Project:\*\* `prj_abc123`/);
    assert.match(md, /- \*\*Assignees:\*\* unassigned/);
    assert.match(md, /- \*\*Deadline:\*\* —/);
    assert.doesNotMatch(md, /## Attachments/);
  });
});

describe("projectToMarkdown", () => {
  let t: TempStore;
  beforeEach(() => {
    t = tempStore();
  });
  afterEach(() => t.cleanup());

  test("full context: metadata, tasks grouped by status in order, decisions, notes, links, files", async () => {
    const s = t.store;
    const p = await s.createProject({ name: "Atlas", description: "Overview", metadata: { repo: "~/a", flags: { x: 1 } } });
    const other = await s.createProject({ name: "API" });
    await s.createTask({ projectId: p.id, title: "Todo one" });
    await s.createTask({ projectId: p.id, title: "Doing", status: "ongoing" });
    await s.createTask({ projectId: p.id, title: "Stuck", status: "reviewing" });
    await s.createTask({ projectId: p.id, title: "Finished", status: "completed" });
    await s.createDecision({ projectId: p.id, title: "Use SQLite", context: "ctx", decision: "dec", consequences: "cons" });
    await s.createNote({ projectId: p.id, title: "Research", body: "# H1 in note" });
    await s.createLink({ fromProjectId: p.id, toProjectId: other.id, kind: "depends_on", note: "needs feed" });
    await s.createAttachment({ projectId: p.id, filename: "brief.txt", mimeType: "text/plain", data: new TextEncoder().encode("hi") });

    const md = projectToMarkdown((await s.getProjectContext(p.id))!);
    assert.ok(md.startsWith("# Project: Atlas\n"));
    assert.match(md, /- \*\*Tasks:\*\* 3 open \/ 4 total · \*\*Notes:\*\* 1 · \*\*Decisions:\*\* 1/);
    assert.match(md, /^## Metadata$/m);
    assert.match(md, /- \*\*repo:\*\* ~\/a/);
    assert.match(md, /- \*\*flags:\*\* `\{"x":1\}`/);
    const order = ["### Ongoing (1)", "### Reviewing (1)", "### Pending (1)", "### Completed (1)"].map((h) => md.indexOf(h));
    assert.ok(order.every((i) => i > 0), "every status group present");
    assert.deepEqual([...order].sort((a, b) => a - b), order, "groups in workflow order");
    assert.match(md, /\*\*Context\*\*\n\nctx/);
    assert.match(md, /^#### H1 in note$/m, "note headings demoted under ### title");
    assert.match(md, /this \*\*depends on\*\* → API/);
    assert.match(md, /^## Attachments$/m);
    assert.match(md, /_Exported from Friday · as of \d{4}-\d\d-\d\dT/);
  });

  test("empty project renders placeholders, no links/attachments sections", async () => {
    const p = await t.store.createProject({ name: "Empty" });
    const md = projectToMarkdown((await t.store.getProjectContext(p.id))!);
    for (const s of ["_No description._", "_No tasks._", "_No decisions recorded._", "_No notes._"]) assert.ok(md.includes(s), s);
    assert.doesNotMatch(md, /## Linked projects|## Attachments|## Metadata/);
  });
});
