// Regression test for the M4 Codex review, pass 3 (the P1; the rest is in docs/BACKLOG.md):
// a file dropped on the image lightbox must never upload to the task or project behind it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const att = readFileSync(new URL("../src/components/Attachments.tsx", import.meta.url), "utf8");

describe("M4 pass 3 · P1: no drop uploads behind the lightbox (or any modal)", () => {
  test("the lightbox swallows every drag event: stopPropagation + preventDefault", () => {
    const fn = att.slice(att.indexOf("const swallowDrag ="), att.indexOf("function Lightbox("));
    assert.match(fn, /e\.stopPropagation\(\);/, "portal events don't bubble to the enclosing drop targets");
    assert.match(fn, /e\.preventDefault\(\);/, "the browser doesn't open the file either");
    const lb = att.slice(att.indexOf("function Lightbox("));
    const root = lb.slice(lb.indexOf("<div"), lb.indexOf("onKeyDown="));
    assert.match(root, /aria-modal="true"/, "this is the lightbox's root element");
    for (const ev of ["onDragEnter", "onDragOver", "onDragLeave", "onDrop"]) assert.match(root, new RegExp(`${ev}=\\{swallowDrag\\}`), ev);
  });

  test("useFileDrop: while a modal is open, no drop zone highlights and no drop uploads", () => {
    const hook = att.slice(att.indexOf("export function useFileDrop("), att.indexOf("export function DropOverlay("));
    const enter = hook.slice(hook.indexOf("onDragEnter:"), hook.indexOf("onDragOver:"));
    assert.ok(enter.indexOf("if (modalOpen(document)) return;") < enter.indexOf("setDragging(true)"));
    const drop = hook.slice(hook.indexOf("onDrop:"));
    const guard = drop.indexOf("if (modalOpen(document)) return;");
    assert.ok(guard > 0 && guard < drop.indexOf("onFiles("), "checked before the files are handed to the uploader");
    assert.ok(drop.indexOf("e.preventDefault()") < guard, "still prevents the browser from opening the file");
  });
});

// Deferred to the M6 accessibility pass (docs/BACKLOG.md, "M4 Convergence Backlog (Codex Pass 4)").
test.todo("attachment lightbox traps keyboard focus and contains Escape, so it never closes an underlying unsaved task panel");
