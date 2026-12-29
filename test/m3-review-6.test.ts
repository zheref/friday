// Regression tests for the M3 review, pass 6. Each suite replays a scenario the review reproduced.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Navigator, OverviewSaves, editorChange } from "../src/lib/client-store.ts";
import { parseMarkdown, scanBareUrl } from "../src/lib/md-parse.ts";
import { foldStats, rankDocs, type SearchDoc } from "../src/lib/search.ts";
import type { Project } from "../src/lib/storage/types.ts";
import { SLACK, linearCeiling } from "./timing.ts";

const V1 = "2026-12-29T10:00:00.000Z";
const tick = () => new Promise((r) => setTimeout(r, 0));
const project = (description: string) =>
  ({ id: "prj_aaaa1111", name: "A", description, status: "active", metadata: {}, createdAt: V1, updatedAt: V1 }) as Project;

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

// ---- 1. preview checkbox ticks inside the overview editor ---------------------------------------

describe("pass 6 · 1: a preview tick in the overview editor can't overwrite the kept failed draft", () => {
  test("what an editor save is: typed or restored → edit; only preview-ticked → toggle", () => {
    assert.equal(editorChange(true, false), "edit");
    assert.equal(editorChange(false, true), "edit", "ticks in the restored failed text are built on the user's writing");
    assert.equal(editorChange(true, true), "edit");
    assert.equal(editorChange(false, false), "toggle");
  });

  test("failed writing kept → open the editor on the shown text → tick in Preview → save fails: the writing survives", async () => {
    const { saves, answer } = failing();
    const loaded = project("- [ ] a");
    void saves.push(loaded, "- [ ] a\n\nmy long unsaved notes", "edit");
    await answer();
    // The editor opened from the shown (server's) text; the user only ticked in its preview.
    void saves.push(loaded, "- [x] a", editorChange(false, false));
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "- [ ] a\n\nmy long unsaved notes");
  });

  test("but text typed in the editor is the newer writing, and replaces it", async () => {
    const { saves, answer } = failing();
    const loaded = project("x");
    void saves.push(loaded, "old writing", "edit");
    await answer();
    void saves.push(loaded, "new writing", editorChange(true, false));
    await answer();
    assert.equal(saves.failedDraft(loaded.id), "new writing");
  });
});

// ---- 2. a record opened by hand cancels a pending palette lookup --------------------------------

describe("pass 6 · 2: opening a note/decision by hand cancels a pending palette lookup", () => {
  test("pick a note in the palette (lookup pending) → open another note on the same tab → the lookup is stale", () => {
    const nav = new Navigator();
    const lookup = nav.lookup();
    nav.record();
    assert.ok(!nav.isCurrent(lookup));
  });

  test("a later lookup is current again", () => {
    const nav = new Navigator();
    nav.record();
    assert.ok(nav.isCurrent(nav.lookup()));
  });
});

// ---- 3. bare URL tails are linear -----------------------------------------------------------------

describe("pass 6 · 3: bare-URL matching is linear", () => {
  // The old implementation, for the differential check.
  const BARE_URL = /^https?:\/\/[^\s<>"'`]+/i;
  const oldTrim = (url: string) => {
    let u = url.replace(/[.,;:!?*_~]+$/, "");
    while (u.endsWith(")") && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
    return u;
  };
  const oldScan = (s: string, i: number) => {
    const m = BARE_URL.exec(s.slice(i, i + 2050));
    return m ? oldTrim(m[0]) : null;
  };

  test("agrees with the old regexes on 200k random strings", () => {
    const alpha = ["h", "t", "p", "s", ":", "/", "H", "T", "P", "S", ".", ",", ")", "(", "_", "~", "!", " ", "<", "a", " "];
    let seed = 6;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const prefixes = ["http://", "https://", "HTTPS://", "Http://", "http:/", "htp://", ""];
    for (let k = 0; k < 200_000; k++) {
      let s = prefixes[Math.floor(rnd() * prefixes.length)];
      const len = Math.floor(rnd() * 12);
      for (let i = 0; i < len; i++) s += alpha[Math.floor(rnd() * alpha.length)];
      assert.equal(scanBareUrl(s, 0), oldScan(s, 0), JSON.stringify(s));
    }
    // And past the 2050-char window.
    for (const tail of ["a".repeat(3000), ".".repeat(3000), ")".repeat(3000), "(".repeat(1500) + ")".repeat(1500)]) {
      const s = `https://x/${tail} end`;
      assert.equal(scanBareUrl(s, 0), oldScan(s, 0));
    }
  });

  test("86,528 chars of worst-case URL tails parse fast, at the same cost per char as plain URLs", () => {
    const doc = (url: string) =>
      (url + " ")
        .repeat(60)
        .slice(0, 86_528)
        .match(/[\s\S]{1,16000}/g)!
        .join("\n\n");
    const time = (src: string) => {
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        parseMarkdown(src);
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    const plain = time(doc("https://x/" + "a".repeat(2030)));
    for (const tail of [".".repeat(2030) + "a", ")".repeat(2030), ".,;:!?*_~".repeat(225) + "a", ").".repeat(1015) + "a"]) {
      const ms = time(doc("https://x/" + tail));
      assert.ok(ms < 40 * SLACK, `${JSON.stringify(tail.slice(0, 6))}…: ${ms.toFixed(1)}ms`);
      assert.ok(ms < linearCeiling(plain, 6), `${ms.toFixed(1)}ms vs plain ${plain.toFixed(1)}ms`);
    }
  });

  test("trimming is unchanged: trailing punctuation and an unbalanced ) are left out", () => {
    const link = (src: string) => {
      const b = parseMarkdown(src)[0];
      const n = b?.t === "paragraph" ? b.c.find((x) => x.t === "link") : undefined;
      return n && n.t === "link" ? n.href : null;
    };
    assert.equal(link("see https://x.y/z."), "https://x.y/z");
    assert.equal(link("(see https://x.y/z)"), "https://x.y/z");
    assert.equal(link("https://en.wikipedia.org/wiki/A_(b)"), "https://en.wikipedia.org/wiki/A_(b)");
  });
});

// ---- 4. the fold cache never thrashes -----------------------------------------------------------

describe("pass 6 · 4: warm searches never re-fold bodies, past 4,000 documents too", () => {
  const docsOf = (n: number, salt: string): SearchDoc[] =>
    Array.from({ length: n }, (_, k) => ({
      type: "note",
      id: `n${k}`,
      projectId: "p",
      title: `Note ${k}`,
      body: `${salt} body ${k} `.padEnd(300, "lorem ipsum dolor sit amet "),
      meta: "",
    }));

  for (const n of [4_001, 9_000]) {
    test(`${n} notes: the second keystroke folds nothing (was: the whole cache cleared at 4,000)`, () => {
      const docs = docsOf(n, `s${n}`);
      rankDocs(docs, "zzz"); // cold: folds every body
      const before = foldStats.misses;
      rankDocs(docs, "zzzz");
      rankDocs(docs, "zzzzz");
      assert.equal(foldStats.misses - before, 0);
    });
  }

  test("after an edit, the live bodies are all cached again", () => {
    const docs = docsOf(100, "edit");
    for (let round = 0; round < 50; round++) {
      docs[0] = { ...docs[0], body: `${docs[0].body.slice(0, 280)}${round}`.padEnd(300, "x") };
      rankDocs(docs, "zzz");
    }
    const before = foldStats.misses;
    rankDocs(docs, "zzzz");
    assert.equal(foldStats.misses - before, 0, "the live bodies are all still cached");
  });
});
