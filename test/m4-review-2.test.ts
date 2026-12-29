// Regression tests for the M4 Codex review, pass 2 (the two P1s; the rest is in docs/BACKLOG.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { modalOpen } from "../src/lib/files.ts";

const read = (f: string) => readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8");
const att = read("Attachments.tsx");

describe("M4 pass 2 · P1 1: no upload is queued while a restored workspace loads; an old batch never refreshes", () => {
  test("add() refuses while workspaceEpoch.stale, before capturing the generation or queueing anything", () => {
    const add = att.slice(att.indexOf("const add = useCallback("), att.indexOf("return { items, add, dismiss, limits };"));
    const guard = add.indexOf("if (workspaceEpoch.stale) {");
    assert.ok(guard > 0, "guarded");
    assert.ok(guard < add.indexOf("const gen = workspaceEpoch.generation;"), "before the generation is captured");
    assert.ok(guard < add.indexOf("setItems("), "before any file is listed as queued");
    assert.ok(guard < add.indexOf("chain.current = chain.current.then("), "before anything is enqueued");
    assert.match(add.slice(guard, add.indexOf("const gen")), /toast\([^]*"error"\);\s*return;/);
  });

  test("the batch's onUploaded refresh runs only if its generation is still current", () => {
    const end = att.slice(att.lastIndexOf("chain.current = chain.current.then(() => {"));
    assert.match(end, /if \(workspaceEpoch\.stillCurrent\(gen\)\) latest\.current\.onUploaded\(\);/);
    assert.doesNotMatch(end.slice(0, end.indexOf("});")), /^\s*latest\.current\.onUploaded\(\);/m, "no unguarded call left");
  });
});

describe("M4 pass 2 · P1 2: a paste never uploads behind a modal overlay", () => {
  const doc = (open: boolean) => ({ querySelector: (sel: string) => (open && sel === '[aria-modal="true"]' ? ({} as Element) : null) });

  test("modalOpen sees any aria-modal dialog", () => {
    assert.equal(modalOpen(doc(true)), true);
    assert.equal(modalOpen(doc(false)), false);
  });

  test("the document paste handler bails out while one is open — before taking the paste", () => {
    const fn = att.slice(att.indexOf("function onDocumentPaste("), att.indexOf("/** ⌘V with files"));
    const check = fn.indexOf("if (modalOpen(document)) return;");
    assert.ok(check > 0);
    assert.ok(check < fn.indexOf("e.preventDefault();"), "the dialog's own fields still get a normal paste");
    assert.ok(check < fn.indexOf("top.current(files);"));
  });

  test("every overlay that can cover an uploader declares aria-modal (palette, bundle picker, lightbox, help)", () => {
    for (const [file, marker] of [
      ["CommandPalette.tsx", 'aria-label="Command palette"'],
      ["BundleDialog.tsx", 'aria-labelledby="bundle-title"'],
      ["Attachments.tsx", "aria-label={`Image: ${a.filename}`}"],
      ["Workspace.tsx", 'aria-label="Keyboard shortcuts"'],
    ] as const) {
      const src = read(file);
      const at = src.indexOf(marker);
      assert.ok(at > 0, `${file}: ${marker}`);
      const tag = src.slice(src.lastIndexOf("<div", at), src.indexOf(">", at));
      assert.match(tag, /role="dialog"/, file);
      assert.match(tag, /aria-modal="true"/, file);
    }
  });
});
