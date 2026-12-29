// Regression tests for the M3 review, pass 5. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Navigator, OverviewSaves } from "../src/lib/client-store.ts";
import { applyFormat, editorText } from "../src/lib/md-format.ts";
import { matchListItem, parseMarkdown } from "../src/lib/md-parse.ts";
import type { Project } from "../src/lib/storage/types.ts";
import { SLACK, linearCeiling } from "./timing.ts";

const V1 = "2026-12-29T10:00:00.000Z";
const tick = () => new Promise((r) => setTimeout(r, 0));
const project = (description: string) =>
  ({ id: "prj_aaaa1111", name: "A", description, status: "active", metadata: {}, createdAt: V1, updatedAt: V1 }) as Project;

/** OverviewSaves whose every save fails, answered when the test says so. */
function failing() {
  let release: (() => void)[] = [];
  const saves = new OverviewSaves(
    () => new Promise<Project>((_res, rej) => release.push(() => rej(new Error("503")))),
    () => {},
  );
  const answer = async () => {
    const r = release;
    release = [];
    r.forEach((f) => f());
    for (let k = 0; k < 5; k++) await tick();
  };
  return { saves, answer };
}

// ---- 1. failed overview drafts: edits replace, ticks don't --------------------------------------------

describe("pass 5 · 1: the newest failed TEXT edit is the one kept", () => {
  test("two consecutive failed text edits: the second (newer) text is kept", async () => {
    const { saves, answer } = failing();
    const loaded = project("old");
    void saves.push(loaded, "first draft", "edit");
    await answer();
    void saves.push(loaded, "first draft, revised and longer", "edit");
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "first draft, revised and longer");
  });

  test("a failed checkbox tick after a failed text edit doesn't replace it", async () => {
    const { saves, answer } = failing();
    const loaded = project("- [ ] a");
    void saves.push(loaded, "- [ ] a\n\nmy notes", "edit");
    await answer();
    void saves.push(loaded, "- [x] a", "toggle"); // built on the server's (shown) text
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [ ] a\n\nmy notes");
  });

  test("a tick queued on top of an edit fails with it: the batch had an edit, so its text is kept", async () => {
    const { saves, answer } = failing();
    const loaded = project("- [ ] a");
    void saves.push(loaded, "older failure", "edit");
    await answer();
    void saves.push(loaded, "- [ ] a\n\nnew text", "edit"); // in flight
    void saves.push(loaded, "- [x] a\n\nnew text", "toggle"); // queued, built on the new text
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [x] a\n\nnew text");
  });

  test("with no draft kept yet, even a failed tick is kept; retrying counts as an edit", async () => {
    const { saves, answer } = failing();
    const loaded = project("- [ ] a");
    void saves.push(loaded, "- [x] a", "toggle");
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [x] a");
    void saves.push(loaded, "edit after", "edit");
    await answer();
    void saves.retry(loaded); // retries "edit after"
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "edit after");
  });
});

// ---- 2. list markers + Unicode line separators ----------------------------------------------------------

describe("pass 5 · 2: list-item parsing is linear, Unicode line separators included", () => {
  const best = (src: string) => {
    let b = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      parseMarkdown(src);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };

  test("marker + long blank run + U+2028/U+2029 (was 111 ms at 16K, 436 ms at 32K)", () => {
    for (const marker of ["-", "* ", "1.", "1)", "> - ", "- [ ]"])
      for (const sep of [" ", " "])
        for (const fill of [" ", "\t"]) {
          const small = best(`${marker}${fill.repeat(8_000)}${sep}x`);
          const big = best(`${marker}${fill.repeat(32_000)}${sep}x`);
          assert.ok(big < 40 * SLACK, `${JSON.stringify(marker + fill + sep)}: ${big.toFixed(1)}ms`);
          assert.ok(big < linearCeiling(small), `${small.toFixed(1)} → ${big.toFixed(1)}ms`);
        }
  });

  test("the scan agrees with the old list regex (with '.' widened to any character)", () => {
    // The old pattern, its `.` widened to [\s\S]: the meaning it was meant to have. (Literally,
    // it rejected any item containing U+2028/U+2029 — that, and the backtracking, was the bug.)
    const OLD = /^( {0,32})([-*+]|\d{1,9}[.)])([ \t]+|$)([\s\S]*)$/;
    const alpha = [" ", "\t", "-", "*", "+", "1", "9", ".", ")", "a", "\u2028", "\u2029", "["];
    let seed = 5;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let k = 0; k < 300_000; k++) {
      let s = "";
      const len = Math.floor(rnd() * 14);
      for (let i = 0; i < len; i++) s += alpha[Math.floor(rnd() * alpha.length)];
      const m = OLD.exec(s);
      assert.deepEqual(matchListItem(s), m ? [...m] : null, JSON.stringify(s));
    }
    assert.equal(matchListItem(`${" ".repeat(33)}- x`), null, "33 spaces: not an item");
    assert.deepEqual(matchListItem("1234567890. x"), null, "10 digits: not a marker");
  });

  test("an item containing U+2028 now parses as an item (with its text intact)", () => {
    const b = parseMarkdown("- a\u2028b")[0];
    assert.equal(b.t, "list");
    assert.deepEqual(b.t === "list" && b.items[0].c, [{ t: "paragraph", c: [{ t: "text", v: "a\u2028b" }] }]);
  });
});

// ---- 3. tab switches invalidate pending lookups ------------------------------------------------------------

describe("pass 5 · 3: switching tabs while a palette lookup is pending cancels it", () => {
  test("pick a note (lookup pending) → switch to the Decisions tab → the note lands: ignored", () => {
    const nav = new Navigator();
    const lookup = nav.lookup();
    nav.tab();
    assert.ok(!nav.isCurrent(lookup));
  });

  test("query-only URL syncs still don't cancel it; real navigations do", () => {
    const nav = new Navigator();
    const lookup = nav.lookup();
    nav.url({ s: "plan" });
    assert.ok(nav.isCurrent(lookup));
    nav.url({ p: "prj_b" });
    assert.ok(!nav.isCurrent(lookup));
  });
});

// ---- 4. formatting with CRLF source ------------------------------------------------------------------------

describe("pass 5 · 4: toolbar formatting is correct on CRLF source", () => {
  test('"a\\r\\nbc", select "bc" (textarea offsets 2–4) → bold wraps exactly "bc"', () => {
    const raw = "a\r\nbc";
    const text = editorText(raw); // what textarea.value holds
    assert.equal(text, "a\nbc");
    assert.equal(text.slice(2, 4), "bc", "the DOM's offsets address the normalized text");
    const r = applyFormat("bold", { text, start: 2, end: 4 });
    assert.equal(r.text, "a\n**bc**");
    assert.equal(r.text.slice(r.start, r.end), "bc", "and the selection is restored on it");
    // The bug: the same offsets applied to the raw CRLF source.
    assert.equal(applyFormat("bold", { text: raw, start: 2, end: 4 }).text, "a\r**\nb**c");
  });

  test("lone CR, mixed endings, and several lines before the selection", () => {
    const raw = "x\r\ny\rz\nlast word";
    const text = editorText(raw);
    assert.equal(text, "x\ny\nz\nlast word");
    const start = text.indexOf("word");
    const r = applyFormat("italic", { text, start, end: start + 4 });
    assert.ok(r.text.endsWith("last *word*") || r.text.endsWith("last _word_"), r.text);
    assert.equal(r.text.slice(0, 6), "x\ny\nz\n");
  });

  test("checklist on the second CRLF line converts that line only", () => {
    const text = editorText("one\r\ntwo\r\nthree");
    const at = text.indexOf("two");
    const r = applyFormat("checklist", { text, start: at, end: at + 3 });
    assert.equal(r.text, "one\n- [ ] two\nthree");
  });
});
