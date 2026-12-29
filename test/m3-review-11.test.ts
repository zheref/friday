// Regression tests for the M3 review, pass 11. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { OverviewSaves } from "../src/lib/client-store.ts";
import { type Draft, type DraftAction, DraftSaver, draftReducer, editDraft, openDraft } from "../src/lib/draft.ts";
import { DEFAULT_FILTERS, filterTasks } from "../src/lib/filters.ts";
import { isComposing } from "../src/lib/keys.ts";
import { type Inline, parseMarkdown } from "../src/lib/md-parse.ts";
import { foldStats } from "../src/lib/search.ts";
import type { Project, Task } from "../src/lib/storage/types.ts";
import { taskChanges } from "../src/lib/workspace-state.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let k = 0; k < 5; k++) await tick();
};
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const TS = "2026-12-29T10:00:00.000Z";

// ---- 1. [P1] a stale save never touches the next record's draft ----------------------------------

describe("pass 11 · 1: a late answer for a closed editor leaves the next record's draft alone", () => {
  type F = { title: string; body: string };
  /** One editor component (one draft) reused across sessions, as useRecordEditor is. */
  function component() {
    let d: Draft<F> = openDraft({ title: "", body: "" });
    let session = 0;
    const act = (a: DraftAction<F>) => (d = draftReducer(d, a));
    const answers: (() => void)[] = [];
    const open = (r: F, id: string) => {
      const s = ++session;
      d = openDraft(r);
      return new DraftSaver<F>(
        {
          draft: () => d,
          create: () => Promise.reject(new Error("unused")),
          update: (_id, patch) => new Promise<F>((res) => answers.push(() => res({ ...r, ...patch }))),
          applied: (saved, sent) => {
            act({ t: "rebase", incoming: saved });
            act({ t: "confirm", sent });
          },
          alive: () => s === session,
        },
        id,
      );
    };
    return { open, close: () => ++session, edit: (p: Partial<F>) => act({ t: "edit", patch: p }), draft: () => d, answers };
  }

  test("save A (delayed) → cancel → open B, edit body → A answers: B's edit and fields survive", async () => {
    const c = component();
    const a = c.open({ title: "Note A", body: "a" }, "rec_a");
    c.edit({ body: "a2" });
    const p = a.save();
    await settle();
    c.close(); // Cancel
    c.open({ title: "Note B", body: "b" }, "rec_b");
    c.edit({ body: "b2" });
    c.answers[0](); // A's late answer
    assert.equal(await p, "stale");
    assert.deepEqual(c.draft().value, { title: "Note B", body: "b2" }, "B's fields untouched");
    assert.ok("body" in c.draft().revs, "B's edit revision kept: Save still sends it");
  });
});

// ---- 2. overview retry after a lost response -------------------------------------------------------

describe("pass 11 · 2: an overview Retry after a lost response always sends", () => {
  const project = { id: "prj_aaaa1111", name: "A", description: "[ ] a", status: "active", metadata: {}, createdAt: TS, updatedAt: TS } as Project;

  test("check (PATCH pending) → uncheck → the PATCH commits but its answer is lost → Retry sends the uncheck", async () => {
    const sent: string[] = [];
    const answers: ((lose: boolean) => void)[] = [];
    const errors: string[] = [];
    const saves = new OverviewSaves(
      (_id, v) =>
        new Promise<Project>((res, rej) => {
          sent.push(v);
          answers.push((lose) => (lose ? rej(new Error("lost")) : res({ ...project, description: v, updatedAt: `2026-12-29T10:00:0${sent.length}.000Z` })));
        }),
      (id) => errors.push(id),
    );
    void saves.push(project, "[x] a", "toggle");
    void saves.push(project, "[ ] a", "toggle"); // back to the old server text
    answers[0](true); // committed "[x] a", answer lost
    await settle();
    assert.equal(errors.length, 1);
    assert.equal(saves.failedDraft(project.id), "[ ] a");
    void saves.retry(project);
    await settle();
    assert.deepEqual(sent, ["[x] a", "[ ] a"], "Retry sent the uncheck even though it equals the old baseline");
    answers[1](false);
    await settle();
    assert.equal(saves.busy(project.id), false);
  });

  test("once a save succeeds, an unchanged value is skipped again", async () => {
    const sent: string[] = [];
    const saves = new OverviewSaves(async (_id, v) => (sent.push(v), { ...project, description: v, updatedAt: "2026-12-29T11:00:00.000Z" }), () => {});
    await saves.push(project, "[x] a", "toggle");
    await saves.push({ ...project, description: "[x] a", updatedAt: "2026-12-29T11:00:00.000Z" }, "[x] a", "toggle");
    assert.deepEqual(sent, ["[x] a"]);
  });
});

// ---- 3. the task panel after a lost response -------------------------------------------------------

describe("pass 11 · 3: the task panel never says Saved over a save whose outcome is unknown", () => {
  const task = { id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "T", body: "A", status: "pending", priority: "medium", assignees: [], deadline: null, createdAt: TS, updatedAt: TS } as unknown as Task;

  test("save B over A, revert to A, B's answer lost: the reverted body is still a change to send", () => {
    const d = editDraft(editDraft(openDraft(task), { body: "B" }), { body: "A" });
    assert.deepEqual(taskChanges(d), {}, "without uncertainty: looks saved");
    assert.deepEqual(taskChanges(d, new Set(["body"])), { body: "A" }, "uncertain: Save stays on and sends A");
    assert.deepEqual(taskChanges(openDraft(task), new Set(["body"])), {}, "untouched fields are never sent");
  });

  test("TaskPanel.tsx marks a failed save's fields uncertain and clears them on success", () => {
    const src = read("components/TaskPanel.tsx");
    assert.ok(src.includes("const edits = taskChanges(d, uncertain);"));
    assert.ok(src.includes("else setUncertain((u) => new Set([...u, ...keys]));"));
    assert.ok(src.includes("setUncertain((u) => new Set([...u].filter((k) => !keys.includes(k))));"));
  });
});

// ---- 4. the fold cache when the matching set shifts --------------------------------------------------

describe("pass 11 · 4: the fold cache doesn't thrash when title matches change between keystrokes", () => {
  test('501 × 16K bodies, titles "Acme", "T1".."T500": "a", "ab", "a", "ad" miss ~1 after the first', () => {
    const tasks = Array.from(
      { length: 501 },
      (_, k) => ({ id: `tsk_${String(k).padStart(8, "0")}`, projectId: "prj_aaaa1111", title: k ? `T${k}` : "Acme", body: `${k}·shift `.padEnd(16_000, "数据 "), status: "pending", priority: "medium", assignees: [], deadline: null, createdAt: TS, updatedAt: TS }) as unknown as Task,
    );
    const misses = ["a", "ab", "a", "ad", "a", "abc"].map((q) => {
      const before = foldStats.misses;
      filterTasks(tasks, { ...DEFAULT_FILTERS, q }, "x");
      return foldStats.misses - before;
    });
    assert.ok(misses[0] >= 400, `cold: ${misses[0]}`);
    for (const m of misses.slice(1)) assert.ok(m <= 5, `warm misses: ${misses.join(", ")}`);
  });
});

// ---- 5. code spans with "]" inside link labels -------------------------------------------------------

describe("pass 11 · 5: a code span in a link label hides its brackets, matched by run length", () => {
  const first = (src: string) => {
    const b = parseMarkdown(src)[0];
    return b.t === "paragraph" ? b.c[0] : undefined;
  };

  test("[Use ``](https://example.org)`` syntax](/guide) links to /guide, with the code inside", () => {
    const l = first("[Use ``](https://example.org)`` syntax](/guide)") as Extract<Inline, { t: "link" }>;
    assert.equal(l.t, "link");
    assert.equal(l.href, "/guide");
    assert.deepEqual(l.c, [{ t: "text", v: "Use " }, { t: "code", v: "](https://example.org)" }, { t: "text", v: " syntax" }]);
  });

  test("single ticks, unmatched runs and the pass-10 title case still parse right", () => {
    assert.equal((first("[a `]` b](/x)") as { href: string }).href, "/x");
    // An unmatched `` is literal (as in the inline loop): the label ends at the first "]".
    assert.deepEqual(first("[a ``]` b](/y)"), { t: "text", v: "[a ``]` b](/y)" });
    const p = parseMarkdown('[A](/a "Use ` here") [Guide](/guide)')[0];
    assert.deepEqual(p.t === "paragraph" && p.c.filter((n) => n.t === "link").map((n) => (n as { href: string }).href), ["/a", "/guide"]);
  });
});

// ---- 6. Search refreshes projects -------------------------------------------------------------------

describe("pass 11 · 6: opening Search or ⌘K refreshes the project list", () => {
  test("Workspace.tsx: every index round reloads /projects (not only after a failure)", () => {
    const src = read("components/Workspace.tsx");
    const effect = src.slice(src.indexOf("const wantIndex ="), src.indexOf("const retryIndex"));
    assert.match(effect, /\n {4}(?:if \(!recovering\.current\) )?void loadProjects\(\);/);
    assert.ok(!src.includes("projectsFailedRef"), "unconditional");
    assert.ok(src.includes("if (!wantIndexRef.current) loadProjects();"), "refresh doesn't fetch it twice");
  });
});

// ---- 7. IME composition ---------------------------------------------------------------------------------

describe("pass 11 · 7: Enter that confirms an IME composition doesn't activate a result", () => {
  test("isComposing: composition events and Safari's keyCode 229", () => {
    assert.equal(isComposing({ nativeEvent: { isComposing: true }, keyCode: 13 }), true);
    assert.equal(isComposing({ nativeEvent: { isComposing: false }, keyCode: 229 }), true);
    assert.equal(isComposing({ nativeEvent: { isComposing: false }, keyCode: 13 }), false);
  });

  test("the palette and the Search view ignore composing keys", () => {
    assert.ok(read("components/CommandPalette.tsx").includes("if (isComposing(e)) return;"));
    assert.ok(read("components/SearchView.tsx").includes('e.key === "Enter" && !isComposing(e) && hits[0]'));
  });
});
