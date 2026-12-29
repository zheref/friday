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

// Resolved in M6 (was a test.todo from "M4 Convergence Backlog (Codex Pass 4)").
test("attachment lightbox traps keyboard focus and contains Escape, so it never closes an underlying unsaved task panel", async () => {
  const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
  // A tiny fake page: the task panel (with an unsaved editor) behind the lightbox.
  const doc = { activeElement: null as unknown };
  const el = (name: string) => ({ name, focus: () => void (doc.activeElement = el_[name]), getClientRects: () => ({ length: 1 }) });
  const el_: Record<string, ReturnType<typeof el>> = {};
  for (const n of ["prev", "next", "download", "close", "image", "body", "taskEditor"]) el_[n] = el(n);
  const lightbox = {
    focus: () => void (doc.activeElement = lightbox),
    isConnected: true,
    contains: (n: unknown) => n === lightbox || [el_.prev, el_.next, el_.download, el_.close, el_.image].includes(n as never),
    querySelectorAll: () => [el_.prev, el_.next, el_.download, el_.close],
  };
  let closedLightbox = 0;
  let closedTaskPanel = 0;
  const trap = createFocusTrap(lightbox, doc, { isTop: () => true, onEscape: () => closedLightbox++ });
  /** Capture at document (the trap), then — unless stopped — the workspace's window listener. */
  const press = (key: string, shiftKey = false) => {
    let stopped = false;
    trap.keydown({ key, shiftKey, preventDefault() {}, stopPropagation: () => void (stopped = true) });
    if (!stopped && key === "Escape" && !lightbox.contains(doc.activeElement)) closedTaskPanel++; // Workspace.onKey
  };

  el_.close.focus();
  press("Tab"); // past the last control…
  assert.equal(doc.activeElement, el_.prev, "…wraps to the first, never out to the task panel");
  press("Tab", true);
  assert.equal(doc.activeElement, el_.close, "Shift+Tab wraps back");

  // A click on the non-focusable image (or a control removed from the DOM) drops focus to <body>.
  doc.activeElement = el_.body;
  press("Escape");
  assert.equal(closedLightbox, 1, "Escape closes the lightbox");
  assert.equal(closedTaskPanel, 0, "and never reaches the task panel's Escape handler");

  doc.activeElement = el_.body;
  press("x"); // a workspace shortcut (toggle done) must not fire behind the modal
  assert.equal(doc.activeElement, el_.prev, "swallowed, and focus is back in the lightbox");

  trap.focusin({ target: el_.taskEditor });
  assert.equal(doc.activeElement, el_.prev, "focus moving to the panel behind is pulled back");

  const lb = att.slice(att.indexOf("function Lightbox("));
  assert.ok(lb.includes("useFocusTrap(dialog, onClose);"));
  assert.match(lb.slice(lb.indexOf("<div"), lb.indexOf("onKeyDown=")), /ref=\{dialog\}\s*tabIndex=\{-1\}/, "the image click keeps focus on the dialog");
});
