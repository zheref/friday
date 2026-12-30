// M9 — the screens: tasks open read-only, compact chips, recurring items, the two-tab skill guide.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Board } from "../src/components/Board.tsx";
import { FilterBar } from "../src/components/FilterBar.tsx";
import { BodyField, type InlineFieldProps, TitleField } from "../src/components/InlineFields.tsx";
import { DueGroups, periodLabel, RecurringForm, RecurringLane } from "../src/components/Recurring.tsx";
import { SkillDialog, SkillGuide } from "../src/components/SkillDialog.tsx";
import { PrEditor, SessionEditor } from "../src/components/TaskLinks.tsx";
import { TaskPanel } from "../src/components/TaskPanel.tsx";
import { DEFAULT_FILTERS } from "../src/lib/filters.ts";
import type { DueOccurrence, RecurringItem } from "../src/lib/recurring.ts";
import type { Task } from "../src/lib/storage/types.ts";

const TS = "2026-12-29T00:00:00.000Z";
const LONG = "an-unbroken-word-".repeat(12);
const noop = () => {};
const task: Task = {
  id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "Wire it", body: "Some **body**\n\n- [ ] a step", status: "ongoing", priority: "high", deadline: null, assignees: [], tickets: [],
  category: LONG, effort: "M", estimateMinutes: 150, agent: LONG,
  subtasks: [], prs: [1, 2].map((n) => ({ id: `pr_aaaa000${n}`, taskId: "tsk_aaaa1111", provider: "github" as const, key: `${LONG}#${n}`, url: `https://github.com/acme/api/pull/${n}`, title: null, createdAt: TS })),
  sessions: [{ id: "ses_aaaa1111", taskId: "tsk_aaaa1111", label: null, url: "https://claude.ai/code/session_example", createdAt: TS }],
  createdAt: TS, updatedAt: TS,
};

/** Walk an element tree built by a hook-free component. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function find(node: any, match: (props: any, type: any) => boolean): any {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) return node.map((n) => find(n, match)).find(Boolean) ?? null;
  if (node.props && match(node.props, node.type)) return node;
  return find(node.props?.children, match);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const key = (k: string, extra: any = {}) => ({ key: k, nativeEvent: {}, target: { tagName: "INPUT" }, preventDefault: noop, stopPropagation: noop, ...extra });

describe("R3 · the task panel opens read-only", () => {
  test("no title input or body editor, but a pencil for each", () => {
    const html = renderToStaticMarkup(createElement(TaskPanel, { task, shownStatus: "ongoing", attachments: null, onClose: noop, onChanged: noop, onPatch: async () => true }));
    assert.match(html, /<h2[^>]*>Wire it<\/h2>/);
    assert.match(html, /<strong>body<\/strong>/);
    for (const s of ['aria-label="Edit title"', 'aria-label="Edit body"']) assert.ok(html.includes(s), s);
    for (const s of ['aria-label="Title"', 'aria-label="Save title"', 'aria-label="Save body"', "autofocus"]) assert.ok(!html.includes(s), s);
    for (const s of ["Category", "Agent", "Effort", "Estimate", "Pull requests", "AI sessions", 'value="2h 30m"']) assert.ok(html.includes(s), s);
  });

  for (const [name, Field, saveKey] of [["title", TitleField, key("Enter")], ["body", BodyField, key("Enter", { metaKey: true })]] as const) {
    test(`${name}: click or pencil edits; Escape cancels; Save and its key save`, () => {
      const log: string[] = [];
      const props = (editing: boolean): InlineFieldProps => ({ editing, value: "text", saving: false, onEdit: () => log.push("edit"), onChange: noop, onSave: () => log.push("save"), onCancel: () => log.push("cancel") });
      const view = Field(props(false));
      find(view, (p) => String(p.className).includes("cursor-text")).props.onClick({ target: { closest: () => null } });
      find(view, (p) => String(p.className).includes("cursor-text")).props.onClick({ target: { closest: () => ({}) } }); // a link in it
      find(view, (p) => p.what === name).props.onEdit();
      assert.deepEqual(log.splice(0), ["edit", "edit"]);
      const edit = Field(props(true));
      edit.props.onKeyDown(key("Escape"));
      edit.props.onKeyDown(key("Escape", { nativeEvent: { isComposing: true } }));
      edit.props.onKeyDown(saveKey);
      edit.props.onKeyDown({ ...saveKey, nativeEvent: { isComposing: true } });
      find(edit, (p) => p.keys).props.onSave();
      assert.deepEqual(log, ["cancel", "save", "save"]);
      assert.match(renderToStaticMarkup(edit), new RegExp(`aria-label="Save ${name}"`));
    });
  }
});

describe("R4, R5 · chips and links", () => {
  test("cards: every long value truncates, one PR and a count, no links", () => {
    const html = renderToStaticMarkup(createElement(Board, { tasks: [task], onMove: noop, onOpen: noop }));
    assert.ok(!html.includes("<a "));
    assert.ok(html.includes("line-clamp-2") && html.includes("M · 2h 30m") && html.includes("+1"));
    const spans = [...html.matchAll(/<span class="([^"]*)">an-unbroken/g)].map((m) => m[1].split(" "));
    assert.equal(spans.length, 3, "category, agent, pull request");
    for (const c of spans) for (const want of ["min-w-0", "max-w-full", "truncate"]) assert.ok(c.includes(want), want);
  });
  test("panel links open in a new tab, without a referrer or opener", () => {
    for (const E of [PrEditor, SessionEditor]) {
      const html = renderToStaticMarkup(createElement(E, { task, onChanged: noop }));
      const links = html.match(/<a [^>]*>/g)!;
      assert.equal(links.length, E === PrEditor ? 2 : 1);
      for (const a of links) assert.match(a, /target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"/);
    }
  });
  test("the filter bar offers the categories and agents in use", () => {
    const html = renderToStaticMarkup(createElement(FilterBar, { filters: { ...DEFAULT_FILTERS, agent: "Gone" }, onChange: noop, owner: "me", open: true, onOpenChange: noop, categories: ["Backend"], agents: [] }));
    for (const s of ["Filter by category", ">Backend</option>", ">XL</button>", 'selected="">Gone']) assert.ok(html.includes(s), s);
  });
});

describe("R6 · recurring", () => {
  const item: RecurringItem = { id: "rec_aaaa1111", projectId: "prj_aaaa1111", title: LONG, notes: "", cadence: "weekly", weekdays: [1, 4], monthDay: null, timeOfDay: "09:00", timezone: "UTC", active: true, scheduledSince: TS, createdAt: TS, updatedAt: TS };
  test("the lane: its own section, schedule shown, add and edit and delete", () => {
    const html = renderToStaticMarkup(createElement(RecurringLane, { projectId: item.projectId, items: [item], onChanged: noop }));
    for (const s of ['aria-label="Recurring"', "Weekly on Mon, Thu · 09:00", "New recurring item", `Edit ${LONG}`, `Delete ${LONG}`, "History", "line-clamp-2"]) assert.ok(html.includes(s), s);
    assert.ok(!html.includes("data-column"));
  });
  test("the due view: grouped, with Done and Skip while open and Undo after", () => {
    const row = (periodKey: string, state: DueOccurrence["state"]): DueOccurrence => ({ item, periodKey, today: "2026-12-29", state, occurrence: state === "done" ? { id: "occ_aaaa1111", recurringItemId: item.id, periodKey, status: "done", note: "All green", actedAt: TS } : null });
    const html = renderToStaticMarkup(createElement(DueGroups, { due: [row("2026-12-24", "overdue"), row("2026-12-28", "done")], projects: [], busy: false, run: async () => true, onOpenProject: noop }));
    const [open, done] = html.split('aria-label="Done and skipped"');
    assert.ok(open.includes("Overdue") && open.includes("Done: ") && open.includes("Skip: ") && !open.includes("Undo"));
    assert.ok(done.includes("Undo") && done.includes("All green") && !done.includes("Skip: "));
  });
  test("labels and form", () => {
    assert.deepEqual(["2026-12-29", "2026-12-28", "2026-12-30", "2027-01-04"].map((d) => periodLabel(d, "2026-12-29")), ["Today", "Yesterday", "Tomorrow", "Mon, Jan 4"]);
    assert.match(renderToStaticMarkup(createElement(RecurringForm, { item, onSave: async () => true, onCancel: noop })), /aria-pressed="true"[^>]*>Mon</);
  });
  test("reachable from the sidebar, the palette and g r; the lane sits beside the board", () => {
    const ws = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
    for (const s of ['["recurring", "Today / This Week", null]', 'id: "go-recurring"', 'r: "recurring"', "<RecurringLane key={ctx.project.id}", "<RecurringDueView"]) assert.ok(ws.includes(s), s);
  });
});

describe("R2 · agent skill screen", () => {
  test("two tabs, Corporate first; the guide and buttons are there while the preview loads", () => {
    const html = renderToStaticMarkup(createElement(SkillDialog, { onClose: noop }));
    assert.match(html, /role="tab" aria-selected="true"[^>]*>Corporate AI</);
    assert.match(html, /role="tab" aria-selected="false"[^>]*>Alfred \(Intranet AI\)</);
    assert.equal(html.match(/<button class="btn[^"]*" disabled=""/g)!.length, 2, "Copy and Download wait for the text");
    assert.match(html, /<footer class="[^"]*shrink-0/);
    assert.match(html, /max-h-\[92dvh\]/);
  });
  test("each guide has its five steps", () => {
    const guide = (variant: "corporate" | "alfred") => renderToStaticMarkup(createElement(SkillGuide, { variant }));
    for (const v of ["corporate", "alfred"] as const) {
      const html = guide(v);
      assert.equal(html.match(/<h3/g)!.length, 5);
      for (const s of ["FRIDAY_URL", "FRIDAY_TOKEN", "/api/v1/health", "/api/v1/projects", "recurring"]) assert.ok(html.includes(s), `${v}: ${s}`);
    }
    for (const s of ["https://192.168.1.81:3131", "https://192.168.1.84:8443/", "~/.config/friday/lan.env", "certificate", "Nozarashi"]) assert.ok(guide("alfred").includes(s), s);
    assert.ok(!guide("corporate").includes("192.168."));
  });
  test("the route: corporate by default, alfred on request, 400 for anything else", async () => {
    const { GET } = await import("../src/app/api/v1/skill/route.ts");
    const get = (q: string) => (GET as unknown as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://127.0.0.1/api/v1/skill${q}`), { params: Promise.resolve({}) });
    for (const [q, name] of [["", "corporate"], ["?variant=corporate", "corporate"], ["?variant=alfred", "alfred"]]) assert.match(await (await get(q)).text(), new RegExp(`^---\nname: friday-${name}\n`));
    for (const q of ["?variant=other", "?variant=../friday"]) assert.equal((await get(q)).status, 400);
  });
});
