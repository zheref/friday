// M7 — components rendered for real (test/resolve-hooks.mjs compiles .tsx): nothing on a card or
// row can overflow it, and every status, priority, provider and history kind has its own glyph.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Board } from "../src/components/Board.tsx";
import { ProviderIcon, TaskStatusIcon } from "../src/components/icons.tsx";
import { HistoryBadge } from "../src/components/TaskHistory.tsx";
import { TicketEditor } from "../src/components/Tickets.tsx";
import { PriorityBadge } from "../src/components/ui.tsx";
import { DeadlinesView } from "../src/components/Views.tsx";
import { HISTORY_KINDS } from "../src/lib/history.ts";
import { type Task, TASK_PRIORITIES, TASK_STATUSES } from "../src/lib/storage/types.ts";

const LONG = "x".repeat(140);
const ts = "2026-12-01T10:00:00.000Z";
const task: Task = {
  id: "tsk_long1", projectId: "prj_a1b2", title: LONG, body: "", status: "pending", priority: "urgent", deadline: "2026-12-02",
  assignees: [{ kind: "agent", name: `agent${LONG}` }, { kind: "person", name: "b" }, { kind: "person", name: "c" }],
  category: null, effort: null, estimateMinutes: null, agent: null, sessions: [], prs: [], subtasks: [],
  tickets: ["1", "2", "3"].map((n) => ({ id: `tkt_${n}`, taskId: "tsk_long1", provider: "github" as const, key: `owner/${"r".repeat(90)}#${n}`, url: `https://github.com/o/r/issues/${n}`, title: null, createdAt: ts })),
  createdAt: ts, updatedAt: ts,
};
const noop = () => {};

/** The class lists of every element that contains `text` (outermost first). */
function ancestors(html: string, text: string): { tag: string; cls: string[] }[] {
  const stack: { tag: string; cls: string[] }[] = [];
  const re = /<(\/?)([a-z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/gi;
  for (const m of html.matchAll(re)) {
    if (m[5] !== undefined) {
      if (m[5].includes(text)) return [...stack];
    } else if (m[1]) stack.pop();
    else if (!m[4] && !["input", "br", "img"].includes(m[2])) stack.push({ tag: m[2], cls: (/class="([^"]*)"/.exec(m[3])?.[1] ?? "").split(" ") });
  }
  throw new Error(`"${text.slice(0, 30)}" is not rendered`);
}
const has = (cls: string[], ...want: string[]) => want.forEach((w) => assert.ok(cls.includes(w), `"${cls.join(" ")}" has ${w}`));

describe("M7 · board overflow", () => {
  const html = renderToStaticMarkup(createElement(Board, { tasks: [task], onMove: noop, onOpen: noop }));
  const card = (text: string) => {
    const path = ancestors(html, text);
    return path.slice(path.findIndex((e) => e.cls.includes("cursor-grab")));
  };

  test("a 140-character unbroken title wraps and clamps to two lines", () => {
    has(card(LONG).at(-1)!.cls, "line-clamp-2", "break-words", "[overflow-wrap:anywhere]", "min-w-0");
    assert.ok(!card(LONG).at(-1)!.cls.includes("truncate"));
  });

  test("the card and every container in it can shrink and clip", () => {
    for (const text of [`agent${LONG}`, "r".repeat(90), "urgent"]) {
      const chain = card(text);
      has(chain[0].cls, "min-w-0", "overflow-hidden");
      for (const el of chain) has(el.cls, "min-w-0");
      for (const el of chain.filter((e) => e.cls.includes("flex"))) has(el.cls, "overflow-hidden");
      has(chain.at(-1)!.cls, "truncate");
    }
    has(card("overdue").at(-1)!.cls, "max-w-full", "truncate", "min-w-0");
  });

  test("columns can't be widened by their cards", () => {
    assert.match(html, /<section[^>]*class="[^"]*\bmin-w-0\b/);
    assert.match(html, /<li class="min-w-0"><div role="button"/);
  });

  test("at most two ticket chips, then a count; chips on a card are not links (the card is a button)", () => {
    assert.equal(html.match(/data-provider="github"/g)!.length, 2);
    assert.ok(html.includes("+1"));
    assert.ok(!html.includes("<a "));
  });

  test("list rows: same clamp, ticket chip included", () => {
    const rows = renderToStaticMarkup(createElement(DeadlinesView, { tasks: [task], projects: [], owner: "You", onPatch: noop, onOpen: noop }));
    has(ancestors(rows, LONG).at(-1)!.cls, "line-clamp-2", "break-words", "[overflow-wrap:anywhere]", "min-w-0");
    has(ancestors(rows, LONG).find((e) => e.tag === "li")!.cls, "min-w-0", "overflow-hidden");
    assert.ok(rows.includes("data-ticket-chips"));
    const ws = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
    assert.ok(ws.includes("line-clamp-2 min-w-0 break-words [overflow-wrap:anywhere] flex-1 text-sm"), "TaskRow");
  });
});

describe("M7 · glyphs", () => {
  const distinct = (els: string[]) => assert.equal(new Set(els).size, els.length);
  test("one per status, priority, provider and history kind, at one stroke width", () => {
    distinct(TASK_STATUSES.map((status) => renderToStaticMarkup(createElement(TaskStatusIcon, { status }))));
    distinct(TASK_PRIORITIES.map((priority) => /<svg.*<\/svg>/.exec(renderToStaticMarkup(createElement(PriorityBadge, { priority })))![0]));
    distinct((["jira", "github"] as const).map((provider) => renderToStaticMarkup(createElement(ProviderIcon, { provider }))));
    const kinds = HISTORY_KINDS.map((kind) => renderToStaticMarkup(createElement(HistoryBadge, { kind })));
    assert.equal(kinds.length, 7);
    distinct(kinds.map((k) => /<svg.*<\/svg>/.exec(k)![0]));
    for (const k of kinds) assert.match(k, /stroke-width="1\.75"/);
  });
});

describe("M7 · task panel", () => {
  test("a linked ticket opens safely in a new tab; one without a URL is plain text", () => {
    const tickets = [task.tickets[0], { ...task.tickets[1], provider: "jira" as const, key: "ABC-1", url: null }];
    const html = renderToStaticMarkup(createElement(TicketEditor, { task: { ...task, tickets }, onChanged: noop }));
    assert.equal(html.match(/<a [^>]*target="_blank" rel="noopener noreferrer"/g)!.length, 1);
    assert.ok(html.includes("ABC-1") && html.includes('aria-label="Unlink ABC-1"'));
  });
  test("⌘/Ctrl+Enter in the composer doesn't reach the panel's own save shortcut", () => {
    const src = readFileSync(new URL("../src/components/TaskHistory.tsx", import.meta.url), "utf8");
    const key = src.slice(src.indexOf("const submitKey"), src.indexOf("/** The task's history"));
    assert.ok(key.includes("e.metaKey || e.ctrlKey") && key.includes("e.stopPropagation()"));
  });
});
