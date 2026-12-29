// Regression tests for the M3 review, pass 7. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { assignOptions, optionLabel, reassignLabel } from "../src/lib/assignments.ts";
import { parseMarkdown, type Inline } from "../src/lib/md-parse.ts";
import { SLACK, linearCeiling, pairBest } from "./timing.ts";

const best = (src: string) => {
  let b = Infinity;
  for (let k = 0; k < 3; k++) {
    const t0 = performance.now();
    parseMarkdown(src);
    b = Math.min(b, performance.now() - t0);
  }
  return b;
};
const paragraphs = (body: string) => body.match(/[\s\S]{1,16000}/g)!.join("\n\n");
const links = (src: string): string[] => {
  const out: string[] = [];
  const walk = (c: Inline[]) => c.forEach((n) => (n.t === "link" ? out.push(n.href) : "c" in n && Array.isArray(n.c) && walk(n.c as Inline[])));
  for (const b of parseMarkdown(src)) if (b.t === "paragraph") walk(b.c);
  return out;
};

// ---- 1. rejected URL runs are scanned once ----------------------------------------------------------

describe("pass 7 · 1: a rejected bare-URL run is scanned once, not per 'https://' in it", () => {
  test('199,940 chars of repeated "https://" (was 804 ms)', () => {
    const src = paragraphs("https://".repeat(24_993));
    const smallSrc = paragraphs("https://".repeat(6_250));
    // Linear: 4× the input costs about 4× the time, not 16×.
    const { small, big: ms } = pairBest(() => parseMarkdown(smallSrc), () => parseMarkdown(src));
    assert.ok(ms < 80 * SLACK, `${ms.toFixed(0)}ms`);
    assert.ok(ms < linearCeiling(small), `${small.toFixed(1)} → ${ms.toFixed(1)}ms`);
  });

  test("other rejected shapes: over-long hosts, unparseable URLs, a bare scheme", () => {
    for (const unit of ["https://" + "a".repeat(2_100), "https://[" + "h".repeat(50), "https:// "]) {
      const ms = best(paragraphs(unit.repeat(Math.ceil(180_000 / unit.length))));
      assert.ok(ms < 120 * SLACK, `${JSON.stringify(unit.slice(0, 12))}: ${ms.toFixed(0)}ms`);
    }
  });

  test("links still work around a rejected run", () => {
    const long = "https://" + "a".repeat(2_100);
    assert.deepEqual(links(`${long} then https://ok.example/x.`), ["https://ok.example/x"]);
    assert.deepEqual(links(`a https://one.example and (https://two.example/y)`), ["https://one.example", "https://two.example/y"]);
    assert.deepEqual(links(`${long}\nhttps://next.line/`), ["https://next.line/"], "a newline ends the run");
  });
});

// ---- 2. Assignments rows don't each render every option -------------------------------------------

describe("pass 7 · 2: the reassign picker mounts on demand", () => {
  test("a row at rest is labelled from its own assignees (no option list needed)", () => {
    assert.equal(reassignLabel({ assignees: [] }, "Sergio"), "Unassigned");
    assert.equal(reassignLabel({ assignees: [{ kind: "self", name: "me" }] }, "Sergio"), "Sergio (you)");
    assert.equal(reassignLabel({ assignees: [{ kind: "agent", name: "Claude" }] }, "Sergio"), "🤖 Claude");
    assert.equal(reassignLabel({ assignees: [{ kind: "person", name: "Ana" }] }, "Sergio"), "Ana");
    assert.equal(
      reassignLabel({ assignees: [{ kind: "person", name: "Ana" }, { kind: "agent", name: "Claude" }] }, "Sergio"),
      "2 assignees",
    );
  });

  test("the at-rest label matches the option the picker would select", () => {
    const tasks = [{ assignees: [{ kind: "person" as const, name: "Ana" }] }, { assignees: [{ kind: "agent" as const, name: "Claude" }] }];
    const opts = assignOptions(tasks);
    for (const t of tasks) {
      const o = opts.find((x) => x.name === t.assignees[0].name)!;
      assert.equal(reassignLabel(t, "S"), optionLabel(o, "S"));
    }
  });

  test("Views.tsx: the <select> of options renders only while picking", () => {
    // Structural check (JSX can't be imported in node:test): the options map sits after the
    // `if (!picking) return <button…>` early return, and nothing else maps options to <option>.
    const src = readFileSync(new URL("../src/components/Views.tsx", import.meta.url), "utf8");
    const reassign = src.slice(src.indexOf("function Reassign("), src.indexOf("export function AssignmentsView"));
    const rest = reassign.indexOf("if (!picking)");
    const select = reassign.indexOf("<select");
    assert.ok(rest !== -1 && select > rest, "the at-rest branch comes first");
    assert.ok(reassign.slice(rest, select).includes("<button"), "and renders a button, not the picker");
    assert.equal((src.match(/options\.map\(/g) ?? []).length, 1, "the only option list is the on-demand one");
  });
});
