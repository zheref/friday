// M4 — Notes, Decisions and cross-project Links: quick filter/sort, copy-as-Markdown,
// relationship labels both ways, duplicate and self-link prevention (UI rule = storage rule).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";

import { findDuplicateLink, linkLabel, linkProblem } from "../src/lib/links.ts";
import { decisionToMarkdown, noteToMarkdown } from "../src/lib/markdown.ts";
import { filterDecisions, filterNotes, matchesQuery } from "../src/lib/records.ts";
import { StorageError } from "../src/lib/storage/types.ts";
import type { Decision, Note } from "../src/lib/storage/types.ts";
import { tempStore, type TempStore } from "./helpers.ts";

const note = (id: string, title: string, body: string, createdAt: string, updatedAt: string): Note =>
  ({ id, projectId: "prj_aaaa1111", title, body, createdAt, updatedAt }) as Note;
const decision = (id: string, title: string, status: Decision["status"], decidedAt: string | null, createdAt: string, decision = ""): Decision =>
  ({ id, projectId: "prj_aaaa1111", title, status, context: "", decision, consequences: "", decidedAt, createdAt, updatedAt: createdAt }) as Decision;

describe("M4 · notes & decisions: quick filter and sort", () => {
  const notes = [
    note("nte_b", "Café research", "latency numbers", "2026-01-02T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
    note("nte_a", "meeting notes", "Discussed the CAFE launch", "2026-01-03T00:00:00.000Z", "2026-02-01T00:00:00.000Z"),
    note("nte_c", "Zebra", "nothing here", "2026-01-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
  ];

  test("filter matches title or body, accent- and case-insensitively, every term", () => {
    assert.deepEqual(filterNotes(notes, "cafe", "updated").map((n) => n.id), ["nte_b", "nte_a"]);
    assert.deepEqual(filterNotes(notes, "CAFÉ launch", "updated").map((n) => n.id), ["nte_a"]);
    assert.deepEqual(filterNotes(notes, "", "title").length, 3);
    assert.deepEqual(filterNotes(notes, "nope", "title"), []);
    assert.equal(matchesQuery("  ", "x"), true);
  });

  test("sorts: updated (ties by id), created, title (natural, case-insensitive); input untouched", () => {
    const before = notes.map((n) => n.id);
    assert.deepEqual(filterNotes(notes, "", "updated").map((n) => n.id), ["nte_b", "nte_c", "nte_a"]);
    assert.deepEqual(filterNotes(notes, "", "created").map((n) => n.id), ["nte_a", "nte_b", "nte_c"]);
    assert.deepEqual(filterNotes(notes, "", "title").map((n) => n.title), ["Café research", "meeting notes", "Zebra"]);
    assert.deepEqual(notes.map((n) => n.id), before);
  });

  test("decisions: status filter, decided-date sort (falls back to created), status order", () => {
    const ds = [
      decision("dec_1", "Use SQLite", "accepted", "2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "node:sqlite"),
      decision("dec_2", "Maybe Postgres", "proposed", null, "2026-03-01T00:00:00.000Z"),
      decision("dec_3", "Use Mongo", "rejected", "2026-01-15T00:00:00.000Z", "2026-01-10T00:00:00.000Z"),
    ];
    assert.deepEqual(filterDecisions(ds, "", "decided").map((d) => d.id), ["dec_2", "dec_1", "dec_3"]);
    assert.deepEqual(filterDecisions(ds, "", "status").map((d) => d.status), ["proposed", "accepted", "rejected"]);
    assert.deepEqual(filterDecisions(ds, "", "decided", "accepted").map((d) => d.id), ["dec_1"]);
    assert.deepEqual(filterDecisions(ds, "sqlite", "title").map((d) => d.id), ["dec_1"], "searches the decision text too");
    assert.deepEqual(filterDecisions(ds, "use", "title").map((d) => d.title), ["Use Mongo", "Use SQLite"]);
  });
});

describe("M4 · copy a note / decision as Markdown", () => {
  test("note: titled, with project, id and date; body headings nest under the title", () => {
    const md = noteToMarkdown(note("nte_x", "Research", "# Findings\n- a", "2026-01-01T00:00:00.000Z", "2026-02-03T00:00:00.000Z"), { id: "prj_p1", name: "Alpha" });
    assert.equal(md, "# Note: Research\n\n- **Project:** Alpha (`prj_p1`)\n\n_Updated 2026-02-03 · id `nte_x`_\n\n## Findings\n- a\n");
    assert.match(noteToMarkdown(note("nte_y", "Empty", "", "x", "2026-01-01")), /^# Note: Empty\n\n_Updated 2026-01-01 · id `nte_y`_\n\n_Empty\._\n$/);
  });

  test("decision: status, date, and only the sections that have text", () => {
    const d = { ...decision("dec_x", "Use SQLite", "accepted", "2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "node:sqlite"), context: "## Why\nlocal" };
    const md = decisionToMarkdown(d, { id: "prj_p1", name: "Alpha" });
    assert.ok(md.startsWith("# Decision: Use SQLite\n\n- **Project:** Alpha (`prj_p1`)\n\n- **Status:** accepted · **Decided:** 2026-02-01"));
    assert.match(md, /\*\*Context\*\*\n\n### Why\nlocal/);
    assert.match(md, /\*\*Decision\*\*\n\nnode:sqlite/);
    assert.doesNotMatch(md, /Consequences/);
  });
});

describe("M4 · cross-project links: labels, duplicates, self-links", () => {
  test("relationship labels read from this project, both ways", () => {
    assert.equal(linkLabel("depends_on", "out"), "depends on");
    assert.equal(linkLabel("depends_on", "in"), "is depended on by");
    assert.equal(linkLabel("blocks", "in"), "is blocked by");
    assert.equal(linkLabel("parent_of", "out"), "is the parent of");
    assert.equal(linkLabel("parent_of", "in"), "is a child of");
    assert.equal(linkLabel("relates_to", "in"), "relates to");
  });

  test("UI rule: self, same-direction duplicates, and reversed symmetric duplicates are refused", () => {
    const links = [
      { id: "lnk_1", fromProjectId: "A", toProjectId: "B", kind: "depends_on" as const },
      { id: "lnk_2", fromProjectId: "C", toProjectId: "A", kind: "relates_to" as const },
    ];
    assert.equal(linkProblem(links, "A", "A", "relates_to"), "A project cannot link to itself");
    assert.equal(linkProblem(links, "A", "B", "depends_on"), "Already linked (depends on)");
    assert.equal(linkProblem(links, "B", "A", "depends_on"), null, "B depends on A is a different (cyclic) fact");
    assert.equal(linkProblem(links, "A", "C", "relates_to"), "Already linked (relates to)", "relates_to reads both ways");
    assert.equal(linkProblem(links, "A", "B", "blocks"), null, "another kind between the same pair is fine");
    assert.equal(linkProblem(links, "A", "", "blocks"), "Choose a project to link");
    assert.equal(findDuplicateLink(links, "A", "C", "relates_to")?.id, "lnk_2");
  });

  describe("storage enforces the same rule", () => {
    let t: TempStore;
    beforeEach(() => (t = tempStore()));
    afterEach(() => t.cleanup());
    const conflict = (e: unknown) => e instanceof StorageError && e.code === "conflict";

    test("duplicate and reversed-symmetric links are conflicts; reversed directional is allowed; self is invalid", async () => {
      const a = await t.store.createProject({ name: "A" });
      const b = await t.store.createProject({ name: "B" });
      await t.store.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "depends_on" });
      await t.store.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "relates_to" });
      await assert.rejects(t.store.createLink({ fromProjectId: a.id, toProjectId: b.id, kind: "depends_on" }), (e) => conflict(e) && /already linked \(depends on\)/.test((e as Error).message));
      await assert.rejects(t.store.createLink({ fromProjectId: b.id, toProjectId: a.id, kind: "relates_to" }), conflict);
      await t.store.createLink({ fromProjectId: b.id, toProjectId: a.id, kind: "depends_on" });
      await assert.rejects(t.store.createLink({ fromProjectId: a.id, toProjectId: a.id }), (e) => e instanceof StorageError && e.code === "invalid");
      const ctx = (await t.store.getProjectContext(a.id))!;
      assert.equal(ctx.links.outgoing.length, 2);
      assert.equal(ctx.links.incoming.length, 1, "incoming links are listed on the target project");
      assert.equal(ctx.links.incoming[0].project?.name, "B");
    });
  });
});

describe("M4 · sections wiring (structural)", () => {
  const src = readFileSync(new URL("../src/components/Sections.tsx", import.meta.url), "utf8");

  test("Notes and Decisions use the rich Markdown editor, quick filter/sort, and copy-as-Markdown", () => {
    assert.ok((src.match(/<MarkdownEditor /g) ?? []).length >= 2);
    assert.match(src, /filterNotes\(ctx\.notes, query, sort\)/);
    assert.match(src, /filterDecisions\(ctx\.decisions, query, sort, status\)/);
    assert.match(src, /noteToMarkdown\(n, ctx\.project\)/);
    assert.match(src, /decisionToMarkdown\(d, ctx\.project\)/);
  });

  test("record rows don't nest a button inside a button", () => {
    // The old rows were one <button>; the copy control must be its sibling, not inside it.
    for (const open of ['onClick={() => userStart(n)} className="min-w-0', 'onClick={() => userStart(d)} className="min-w-0']) {
      const at = src.indexOf(open);
      assert.ok(at > 0, open);
      const inner = src.slice(at, src.indexOf("</button>", at));
      assert.doesNotMatch(inner, /<button/, open);
    }
    assert.match(src, /<\/button>\s*<button className="btn-ghost m-2 shrink-0 text-xs" onClick=\{\(\) => copy\(noteToMarkdown/);
  });

  test("Links: outgoing and incoming groups, jump to the other project, duplicates disabled in the picker", () => {
    assert.match(src, /group\("Outgoing"/);
    assert.match(src, /group\("Incoming"/);
    assert.match(src, /onClick=\{\(\) => onOpen\(l\.otherId\)\}/);
    assert.match(src, /disabled=\{linked\}/);
    assert.match(src, /disabled=\{!to \|\| !!problem/);
  });
});
