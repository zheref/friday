// Regression tests for the M3 review, pass 12. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, test } from "node:test";

import { compareTasks, missingTask, OverviewSaves, overviewToSend, projectTaskList, reentersIndex, TaskStore, WorkspaceEpoch } from "../src/lib/client-store.ts";
import { deadlineToCommit } from "../src/lib/dates.ts";
import { draftReducer, editDraft, openDraft } from "../src/lib/draft.ts";
import { type Inline, parseMarkdown, safeHref } from "../src/lib/md-parse.ts";
import { fold, searchDocs, type SearchDoc } from "../src/lib/search.ts";
import type { Project, Task } from "../src/lib/storage/types.ts";
import { tempStore } from "./helpers.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const settle = async () => {
  for (let k = 0; k < 5; k++) await new Promise((r) => setTimeout(r, 0));
};
const TS = "2026-12-29T10:00:00.000Z";
const task = (o: Partial<Task>): Task =>
  ({ id: "tsk_aaaa1111", projectId: "prj_aaaa1111", title: "T", body: "", status: "pending", priority: "medium", assignees: [], deadline: null, createdAt: TS, updatedAt: TS, ...o }) as Task;

// ---- 1. [P1] a same-project jump reloads the context ------------------------------------------------

describe("pass 12 · 1: opening a result in the selected project reloads its context", () => {
  test("project, task and link results go through jump(), which reloads when it's the selected project", () => {
    const src = read("components/Workspace.tsx");
    const pick = src.slice(src.indexOf("const pick = useCallback("), src.indexOf("const clearDeepLink"));
    assert.ok(pick.includes("if (projectId === selectedRef.current) void loadCtx();"));
    assert.ok(pick.includes("jump(doc.id, null);"), "project overview");
    assert.ok(pick.includes("jump(doc.projectId, doc.id);"), "task");
    assert.ok(pick.includes("jump(doc.projectId, null);"), "link");
    assert.equal((pick.match(/nav\(\{ view: null, p: /g) ?? []).length, 2, "only jump() and the note/decision branch navigate");
  });
});

// ---- 2. re-entering a cross-project view reloads the index -------------------------------------------

describe("pass 12 · 2: moving between cross-project views reloads the index", () => {
  const e = (view: string, palette = false) => ({ view, palette });
  test("Deadlines → Assignments → Search, and ⌘K over any of them, reload", () => {
    assert.equal(reentersIndex(e("deadlines"), e("assignments")), true);
    assert.equal(reentersIndex(e("assignments"), e("search")), true);
    assert.equal(reentersIndex(e("search"), e("search", true)), true);
  });
  test("the first load, closing ⌘K and leaving for a project don't (the index effect / nothing)", () => {
    assert.equal(reentersIndex(e("project"), e("deadlines")), false, "wantIndex false → true: the index effect loads");
    assert.equal(reentersIndex(e("project"), e("project", true)), false);
    assert.equal(reentersIndex(e("search", true), e("search")), false);
    assert.equal(reentersIndex(e("search"), e("project")), false);
  });
  test("Workspace.tsx bumps the index on such a move", () => {
    assert.ok(read("components/Workspace.tsx").includes("if (reentersIndex(prev, { view, palette })) setIndexRev((r) => r + 1);"));
  });
});

// ---- 3. a restored overview equal to the old base is still sent ---------------------------------------

describe("pass 12 · 3: a restored overview draft is sent even when it matches the old base", () => {
  const project = { id: "prj_aaaa1111", name: "A", description: "A", status: "active", metadata: {}, createdAt: TS, updatedAt: TS } as Project;

  test("B fails (may have committed) → Edit restores B → change back to A → Save sends A", async () => {
    const sent: string[] = [];
    let fail = true;
    const saves = new OverviewSaves(
      async (_id, v) => {
        sent.push(v);
        if (fail) throw new Error("lost");
        return { ...project, description: v, updatedAt: "2026-12-29T11:00:00.000Z" };
      },
      () => {},
    );
    await saves.push(project, "B", "edit");
    assert.equal(saves.failedDraft(project.id), "B");
    fail = false;
    // The editor: opened from the shown text (A), restoring B, then edited back to A.
    let d = openDraft({ text: "A" });
    d = draftReducer(d, { t: "edit", patch: { text: "B" } });
    d = draftReducer(d, { t: "edit", patch: { text: "A" } });
    const text = overviewToSend(d, true);
    assert.equal(text, "A");
    saves.discard(project.id);
    await saves.push(project, text!, "edit");
    await settle();
    assert.deepEqual(sent, ["B", "A"], "A overwrites the B that may be on the server");
  });

  test("a normal (not restoring) editor still sends only real changes", () => {
    assert.equal(overviewToSend(editDraft(openDraft({ text: "A" }), { text: "A" }), false), undefined);
    assert.equal(overviewToSend(editDraft(openDraft({ text: "A" }), { text: "C" }), false), "C");
    assert.ok(read("components/Workspace.tsx").includes("const text = overviewToSend(d, restoring);"));
  });
});

// ---- 4. a replaced workspace starts the stores over ---------------------------------------------------

describe("pass 12 · 4: after an import replaces the workspace, restored records are accepted", () => {
  const stores: ReturnType<typeof tempStore>[] = [];
  after(() => stores.forEach((s) => s.cleanup()));

  test("the epoch persists across reopening and changes on every import", async () => {
    const t = tempStore();
    stores.push(t);
    const e1 = await t.store.workspaceEpoch();
    assert.match(e1, /^\d{13}$/, "milliseconds: ordered (pass 13)");
    assert.equal(await t.reopen().workspaceEpoch(), e1);
    await t.store.createProject({ name: "P" });
    const snap = await t.store.exportWorkspace("x");
    await t.store.importWorkspace(snap, { replace: true });
    const e2 = await t.store.workspaceEpoch();
    assert.ok(Number(e2) > Number(e1));
  });

  test("TaskStore: newer copy seen → epoch changes → reset → the restored (older) copy shows", () => {
    const store = new TaskStore();
    const epoch = new WorkspaceEpoch();
    epoch.subscribe(() => store.reset());
    assert.ok(epoch.see("100"));
    store.ingest([task({ title: "edited later", updatedAt: "2026-12-29T12:00:00.000Z" })]);
    const restored = task({ title: "restored", updatedAt: TS });
    assert.equal(store.view(restored).title, "edited later", "without a reset: rejected forever");
    assert.ok(epoch.see("200")); // the first answer after the import
    store.ingest([restored]);
    assert.equal(store.view(restored).title, "restored");
    assert.equal(epoch.see("100"), false, "a late GET from before the import is rejected");
    assert.ok(epoch.see(null), "responses without the header (non-API) pass");
  });

  test("the server sends the epoch (read before the route), the client checks it before using data", () => {
    const api = read("lib/api.ts");
    assert.ok(api.indexOf("epoch = await readEpoch();") < api.indexOf("res = await forWorkspace(sentFor"), "read before the route runs");
    assert.ok(api.includes('res.headers.set("x-friday-epoch", epoch);'));
    const client = read("lib/client.ts");
    assert.ok(client.indexOf('workspaceEpoch.see(res.headers.get("x-friday-epoch"))') < client.indexOf("json = text ? JSON.parse(text)"));
    const ws = read("components/Workspace.tsx");
    assert.match(ws, /workspaceEpoch\.subscribe\(\(\) => \{\s*store\.reset\(\);\s*overviews\.current!\.reset\(\);[\s\S]{0,200}void reloadReplaced\(\);/);
  });

  test("OverviewSaves.reset forgets newer server copies, so the restored overview shows", async () => {
    const p = { id: "prj_aaaa1111", name: "A", description: "old", status: "active", metadata: {}, createdAt: TS, updatedAt: TS } as Project;
    const saves = new OverviewSaves(async (_id, v) => ({ ...p, description: v, updatedAt: "2026-12-29T12:00:00.000Z" }), () => {});
    await saves.push(p, "newer", "edit");
    assert.equal(saves.shown(p), "newer");
    saves.reset();
    assert.equal(saves.shown(p), "old");
  });
});

// ---- 5. inline deadline: commit when editing finishes ---------------------------------------------------

describe("pass 12 · 5: the inline deadline commits after keyboard editing, not per segment", () => {
  test("deadlineToCommit: unchanged / incomplete → nothing; a full date → it; picker clear → null", () => {
    assert.equal(deadlineToCommit(null, "2027-01-05"), undefined);
    assert.equal(deadlineToCommit("2027-01-05", "2027-01-05"), undefined);
    assert.equal(deadlineToCommit("2027-02-09", "2027-01-05"), "2027-02-09");
    assert.equal(deadlineToCommit("", "2027-01-05"), undefined, "an incomplete typed date reverts");
    assert.equal(deadlineToCommit("", "2027-01-05", true), null, "the picker's clear");
    assert.equal(deadlineToCommit("", "", true), undefined);
  });

  test("Views.tsx keeps typed segments local and commits on Enter / blur / picker", () => {
    const src = read("components/Views.tsx");
    const input = src.slice(src.indexOf("function DeadlineInput"), src.indexOf("export function DeadlinesView"));
    assert.ok(input.includes("value={typed ?? day}"));
    assert.ok(input.includes("if (fromKey.current) setTyped(e.target.value);"), "keyboard segments stay local");
    assert.ok(input.includes("else commit(e.target.value, true);"), "picker commits at once");
    assert.ok(input.includes('if (e.key === "Enter") commit(e.currentTarget.value);'));
    assert.ok(input.includes("onBlur={(e) => typed !== null && commit(e.currentTarget.value)}"));
    assert.equal((input.match(/onPatch\(task, \{ deadline/g) ?? []).length, 2, "commit() and the × button only");
  });
});

// ---- 6. no links inside link labels ---------------------------------------------------------------------

describe("pass 12 · 6: an explicit link's label never contains another link", () => {
  const p = (src: string) => {
    const b = parseMarkdown(src)[0];
    return b.t === "paragraph" ? b.c : [];
  };
  test("[https://a.test](https://b.test) is one link to b.test, labelled with the text", () => {
    assert.deepEqual(p("[https://a.test](https://b.test)"), [{ t: "link", href: "https://b.test", c: [{ t: "text", v: "https://a.test" }] }]);
  });
  test("autolinks and nested links in a label become text; formatting stays", () => {
    assert.deepEqual(p("[<https://a.test> **b**](/x)"), [{ t: "link", href: "/x", c: [{ t: "text", v: "<https://a.test> " }, { t: "strong", c: [{ t: "text", v: "b" }] }] }]);
    assert.deepEqual(p("[see [*inner*](/i) here](/o)")[0], { t: "link", href: "/o", c: [{ t: "text", v: "see " }, { t: "em", c: [{ t: "text", v: "inner" }] }, { t: "text", v: " here" }] });
    assert.deepEqual(p("[_https://a.test_](/x)")[0], { t: "link", href: "/x", c: [{ t: "em", c: [{ t: "text", v: "https://a.test" }] }] });
  });
  test("outside labels nothing changed", () => {
    const links = (c: Inline[]) => c.filter((n) => n.t === "link").map((n) => (n as { href: string }).href);
    assert.deepEqual(links(p("https://a.test and <https://b.test> and [c](/c)")), ["https://a.test", "https://b.test", "/c"]);
  });
});

// ---- 7. Hangul and other multi-letter decompositions -----------------------------------------------------

describe("pass 12 · 7: folding keeps characters that decompose into several letters", () => {
  test("감사, 고수 and 가사 stay distinct; accents still fold", () => {
    assert.deepEqual(["감사", "고수", "가사"].map(fold), ["감사", "고수", "가사"]);
    assert.equal(fold("Café ÉCOLE"), "cafe ecole");
    for (const w of ["감사", "ﬁle", "İstanbul", "naïve"]) assert.equal(fold(w).length, w.length, "1:1 for highlights");
  });
  test("searching 감사 finds only 감사", () => {
    const docs = ["감사", "고수", "가사"].map((title, k) => ({ type: "note", id: `n${k}`, projectId: "p", title, body: "", meta: "" }) as SearchDoc);
    assert.deepEqual(searchDocs(docs, "감사").map((h) => h.doc.title), ["감사"]);
  });
});

// ---- 8. the project's task order after optimistic changes --------------------------------------------------

describe("pass 12 · 8: an optimistic change moves the task to the server's position", () => {
  test("raising a task's priority re-sorts it at once (status, priority, deadline, newest)", () => {
    const a = task({ id: "a", priority: "high" });
    const b = task({ id: "b", priority: "low" });
    const store = new TaskStore();
    store.begin(b, { priority: "urgent" });
    assert.deepEqual(projectTaskList([a, b], "prj_aaaa1111", store.view).map((t) => t.id), ["b", "a"]);
  });
  test("compareTasks mirrors the SQL ORDER BY", () => {
    const list = [
      task({ id: "done", status: "completed", priority: "urgent" }),
      task({ id: "todo-nodl", priority: "high" }),
      task({ id: "todo-late", priority: "high", deadline: "2027-03-01" }),
      task({ id: "todo-soon", priority: "high", deadline: "2027-01-01" }),
      task({ id: "blocked", status: "reviewing", priority: "low" }),
      task({ id: "ip-old", status: "ongoing", priority: "low" }),
      task({ id: "ip-new", status: "ongoing", priority: "low", updatedAt: "2026-12-29T12:00:00.000Z" }),
    ].sort(compareTasks);
    assert.deepEqual(list.map((t) => t.id), ["ip-new", "ip-old", "blocked", "todo-soon", "todo-late", "todo-nodl", "done"]);
    assert.ok(read("lib/storage/sqlite.ts").includes("t.deadline IS NULL, t.deadline, t.updated_at DESC"), "the order mirrored");
  });
});

// ---- 9. a missing ?task= is cleared ----------------------------------------------------------------------

describe("pass 12 · 9: a deep link to a missing task is cleared once the project has loaded", () => {
  const base = { openTaskId: "tsk_gone", found: false, ctxProjectId: "prj_a", selectedId: "prj_a", loading: false, failed: false };
  test("settled and absent → missing; anything unsettled waits", () => {
    assert.equal(missingTask(base), true);
    assert.equal(missingTask({ ...base, loading: true }), false, "a reload may bring it");
    assert.equal(missingTask({ ...base, ctxProjectId: "prj_old" }), false, "another project's context still on screen");
    assert.equal(missingTask({ ...base, ctxProjectId: null }), false);
    assert.equal(missingTask({ ...base, failed: true }), false, "offline: keep the link");
    assert.equal(missingTask({ ...base, found: true }), false);
    assert.equal(missingTask({ ...base, openTaskId: null }), false);
  });
  test("Workspace.tsx drops ?task= (with a toast) when it's missing", () => {
    const src = read("components/Workspace.tsx");
    assert.match(src, /if \(!taskMissing\) return;\s*toast\("That task no longer exists", "error"\);\s*nav\(\{ task: null \}\);/);
  });
});

// ---- 10. spaces in link destinations -----------------------------------------------------------------------

describe("pass 12 · 10: spaces in a link destination are percent-encoded, not dropped", () => {
  test("[notes](<my file.md>) links to my%20file.md", () => {
    assert.deepEqual(parseMarkdown("[notes](<my file.md>)")[0], { t: "paragraph", c: [{ t: "link", href: "my%20file.md", c: [{ t: "text", v: "notes" }] }] });
  });
  test("controls are still stripped before the scheme check; spaces can't hide a scheme", () => {
    assert.equal(safeHref("java\nscript:alert(1)"), null);
    assert.equal(safeHref("java script:alert(1)"), null);
    assert.equal(safeHref(" javascript:alert(1) "), null);
    assert.equal(safeHref("  /a b  "), "/a%20b");
    assert.equal(safeHref("https://x.test/a b"), "https://x.test/a%20b");
    assert.equal(safeHref("//evil"), null);
  });
});
