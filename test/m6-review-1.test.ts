// M6 review pass 1 (Codex): the clipboard fallback inside a trapped dialog, --json --out never
// overwriting a file with a non-export, the palette letting go of focus before its action runs,
// the trap's place in Strict Mode's effect replay, and the delivery docs' smoke / migration /
// limits guidance.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ---- a fake DOM: one dialog with a button, the page body, and focus that fires focusin ---------

type Node = {
  name: string;
  parent: Node | null;
  children: Node[];
  attrs: Map<string, string>;
  role?: string;
  focus(): void;
  getClientRects(): { length: number };
  hasAttribute(n: string): boolean;
  setAttribute(n: string, v: string): void;
  closest(sel: string): Node | null;
  appendChild(n: unknown): unknown;
  contains(x: unknown): boolean;
  querySelectorAll(): Node[];
  isConnected: boolean;
};

function fakePage() {
  const listeners: ((e: { target: unknown }) => void)[] = [];
  const log: string[] = [];
  const doc = {
    activeElement: null as unknown,
    body: null as unknown as Node,
    copied: null as string | null,
    createElement: (_tag: "textarea") => {
      const ta = node("textarea") as Node & { value: string; style: Record<string, string>; select(): void; remove(): void };
      ta.value = "";
      ta.style = {};
      ta.select = () => {
        log.push(`select in ${ta.parent?.name}`);
        ta.focus();
      };
      ta.remove = () => {
        if (ta.parent) ta.parent.children = ta.parent.children.filter((c) => c !== ta);
        if (doc.activeElement === ta) doc.activeElement = doc.body;
        ta.parent = null;
        log.push("removed");
      };
      return ta;
    },
    execCommand: (_c: "copy") => {
      const a = doc.activeElement as { value?: string; name?: string };
      log.push(`copy with focus on ${a?.name}`);
      // A real copy needs the textarea's selection: focus must still be on it.
      if (a?.name !== "textarea") return false;
      doc.copied = a.value ?? "";
      return true;
    },
    focusin: (fn: (e: { target: unknown }) => void) => listeners.push(fn),
  };
  function node(name: string, role?: string): Node {
    const n: Node = {
      name,
      role,
      parent: null,
      children: [],
      attrs: new Map(),
      focus: () => {
        doc.activeElement = n;
        for (const l of listeners) l({ target: n });
      },
      getClientRects: () => ({ length: 1 }),
      hasAttribute: (a) => n.attrs.has(a),
      setAttribute: (a, v) => void n.attrs.set(a, v),
      closest: (sel) => {
        for (let p: Node | null = n; p; p = p.parent) if (sel === '[role="dialog"]' && p.role === "dialog") return p;
        return null;
      },
      appendChild: (c) => {
        const child = c as Node;
        child.parent = n;
        n.children.push(child);
        return c;
      },
      contains: (x) => {
        for (let p = x as Node | null; p; p = p.parent) if (p === n) return true;
        return false;
      },
      querySelectorAll: () => n.children.filter((c) => c.name !== "textarea"),
      isConnected: true,
    };
    return n;
  }
  const body = node("body");
  doc.body = body;
  const dialog = node("dialog", "dialog");
  body.appendChild(dialog);
  const button = node("copy-button");
  dialog.appendChild(button);
  const outside = node("outside");
  body.appendChild(outside);
  return { doc, body, dialog, button, outside, log, node };
}

describe("M6 pass 1 · P1: the plain-HTTP clipboard fallback works inside an open, trapped dialog", () => {
  test("the textarea mounts in the dialog, keeps focus through execCommand, is removed, and focus returns", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const { fallbackCopy } = await import("../src/lib/client.ts");
    const p = fakePage();
    const trap = createFocusTrap(p.dialog, p.doc, { isTop: () => true });
    p.doc.focusin((e) => trap.focusin(e));
    p.button.focus();
    assert.equal(fallbackCopy(p.doc, "# context"), true);
    assert.equal(p.doc.copied, "# context");
    assert.deepEqual(p.log, ["select in dialog", "copy with focus on textarea", "removed"]);
    assert.equal(p.doc.activeElement, p.button, "focus is back on the control that copied");
    assert.equal(p.dialog.children.some((c) => c.name === "textarea"), false, "nothing left behind");
  });

  test("with focus outside any dialog it falls back to <body>, and the allow marker keeps the trap off it", async () => {
    const { createFocusTrap, FOCUS_TRAP_ALLOW } = await import("../src/lib/focus-trap.ts");
    const { fallbackCopy } = await import("../src/lib/client.ts");
    const p = fakePage();
    const trap = createFocusTrap(p.dialog, p.doc, { isTop: () => true });
    p.doc.focusin((e) => trap.focusin(e));
    p.doc.activeElement = p.body; // e.g. focus was lost: nothing to find a dialog from
    assert.equal(fallbackCopy(p.doc, "x"), true, "the copy ran with focus still on the textarea");
    assert.deepEqual(p.log, ["select in body", "copy with focus on textarea", "removed"]);

    // The control: an unmarked element outside the dialog IS pulled back in, so the marker is what lets the copy run.
    const stray = p.node("stray");
    p.body.appendChild(stray);
    stray.focus();
    assert.equal(p.doc.activeElement, p.button, "trap still contains ordinary focus");
    const marked = p.node("marked");
    marked.setAttribute(FOCUS_TRAP_ALLOW, "");
    p.body.appendChild(marked);
    marked.focus();
    assert.equal(p.doc.activeElement, marked);
  });

  test("a failing execCommand still removes the textarea and restores focus", async () => {
    const { fallbackCopy } = await import("../src/lib/client.ts");
    const p = fakePage();
    p.doc.execCommand = () => {
      throw new Error("denied");
    };
    p.button.focus();
    assert.equal(fallbackCopy(p.doc, "x"), false);
    assert.equal(p.doc.activeElement, p.button);
    assert.ok(p.log.includes("removed"));
  });

  test("copyText uses the fallback; the textarea is hidden from assistive tech and read-only", () => {
    const src = read("src/lib/client.ts");
    assert.match(src, /catch \{\s*\/\/ Fallback for non-secure contexts[^\n]*\n\s*return fallbackCopy\(document/);
    assert.match(src, /ta\.setAttribute\(FOCUS_TRAP_ALLOW, ""\)/);
    assert.match(src, /ta\.setAttribute\("aria-hidden", "true"\)/);
    assert.match(src, /ta\.setAttribute\("readonly", ""\)/);
    assert.doesNotMatch(src, /document\.body\.appendChild\(ta\)/, "never straight onto <body> while a dialog has focus");
  });
});

// ---- CLI ---------------------------------------------------------------------------------------

describe("M6 pass 1 · P2: --json --out validates the export before touching the file", () => {
  async function server(body: string, type: string) {
    const srv = http.createServer((_req, r) => {
      r.setHeader("content-type", type);
      r.end(body);
    });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
  }
  const run = (cwd: string, args: string[]) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const p = spawn(process.execPath, [path.join(ROOT, "bin/friday.mjs"), ...args], {
        cwd,
        env: { PATH: process.env.PATH ?? "" } as unknown as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      p.stdout!.on("data", (d: Buffer) => (out += d));
      p.stderr!.on("data", (d: Buffer) => (err += d));
      p.on("close", (code: number | null) => done({ code: code ?? -1, out, err }));
    });

  for (const [label, body, type] of [
    ["an HTML 200 (a proxy or captive portal)", "<!doctype html><html><body>Sign in to Wi-Fi</body></html>", "text/html"],
    ["JSON without data", JSON.stringify({ ok: true }), "application/json"],
    ["data: null", JSON.stringify({ data: null }), "application/json"],
    ["data without markdown", JSON.stringify({ data: { projectIds: [] } }), "application/json"],
    ["markdown that isn't a string", JSON.stringify({ data: { markdown: 42 } }), "application/json"],
  ] as const) {
    test(`${label}: exit 1, an existing --out file untouched, a new one never created`, async () => {
      const s = await server(body, type);
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "friday-m6r1-"));
      try {
        fs.writeFileSync(path.join(cwd, "keep.json"), "PREVIOUS EXPORT\n");
        for (const args of [["projects", "export", "prj_aaaaaaaa"], ["tasks", "export", "tsk_aaaaaaaa"], ["bundle"]]) {
          const r = await run(cwd, [...args, "--json", "--out", "keep.json", "--url", s.url]);
          assert.equal(r.code, 1, `${args.join(" ")}: ${r.err}`);
          assert.match(r.err, /did not return a JSON export[\s\S]*Nothing was written/);
          assert.equal(r.out, "");
          assert.equal(fs.readFileSync(path.join(cwd, "keep.json"), "utf8"), "PREVIOUS EXPORT\n");
          const fresh = await run(cwd, [...args, "--json", "--out", "new.json", "--url", s.url]);
          assert.equal(fresh.code, 1);
          assert.equal(fs.existsSync(path.join(cwd, "new.json")), false);
        }
        const printed = await run(cwd, ["bundle", "--json", "--url", s.url]);
        assert.equal(printed.code, 1, "without --out it isn't printed as `undefined` either");
        assert.equal(printed.out, "");
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
        await s.close();
      }
    });
  }
});

// ---- the palette lets go before its action moves focus -----------------------------------------

describe("M6 pass 1 · P2: the command palette releases its trap before running an action", () => {
  test("a released trap neither pulls focus back nor swallows keys", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const p = fakePage();
    let escapes = 0;
    const trap = createFocusTrap(p.dialog, p.doc, { isTop: () => true, onEscape: () => escapes++ });
    p.doc.focusin((e) => trap.focusin(e));
    p.button.focus();
    // Before: focus moved to the page (the new-project field) is pulled straight back.
    p.outside.focus();
    assert.equal(p.doc.activeElement, p.button);
    trap.release();
    assert.equal(trap.released, true);
    p.outside.focus();
    assert.equal(p.doc.activeElement, p.outside, "the action's focus move sticks");
    const e = { key: "Escape", prevented: false, stopped: false, preventDefault: () => void (e.prevented = true), stopPropagation: () => void (e.stopped = true) };
    trap.keydown(e);
    assert.deepEqual([escapes, e.prevented, e.stopped], [0, false, false], "keys reach the page again");
  });

  test("run() releases the trap BEFORE onClose and the action; useFocusTrap returns that release", () => {
    const pal = read("src/components/CommandPalette.tsx");
    assert.match(pal, /const releaseTrap = useFocusTrap\(dialog, onClose, \{ tab: false \}\);/);
    const run = pal.slice(pal.indexOf("function run(item"), pal.indexOf("function onKey("));
    const at = (s: string) => {
      const i = run.indexOf(s);
      assert.ok(i >= 0, s);
      return i;
    };
    assert.ok(at("releaseTrap();") < at("onClose();"));
    assert.ok(at("onClose();") < at("item.action.run()"));
    const hook = read("src/lib/focus-trap.ts");
    assert.match(hook, /return useCallback\(\(\) => releaseNow\.current\?\.\(\), \[\]\);/);
    // Releasing also leaves the modal stack, so a modal underneath becomes the top one again.
    const off = hook.slice(hook.indexOf("const off = () => {"), hook.indexOf("releaseNow.current = off;"));
    assert.match(off, /trap\.release\(\);[\s\S]*removeEventListener\("keydown"[\s\S]*removeEventListener\("focusin"[\s\S]*modalStack\.remove\(id\)/);
  });
});

// ---- Strict Mode: the trap is never on while a dialog gives focus back -------------------------

describe("M6 pass 1 · P3: closing a dialog restores focus to its trigger, Strict Mode included", () => {
  /** One dialog's two effects, replayed in React's order: layout before passive, both ways. */
  function replay() {
    const p = fakePage();
    const trigger = p.outside;
    trigger.focus();
    let trap: { focusin(e: { target?: unknown }): void; release(): void } | null = null;
    let back: Node | null = null;
    const listen = (e: { target: unknown }) => trap?.focusin(e);
    p.doc.focusin(listen);
    const trapOn = async () => {
      const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
      trap = createFocusTrap(p.dialog, p.doc, { isTop: () => true });
    };
    const trapOff = () => {
      trap?.release();
      trap = null;
    };
    const focusOn = () => {
      back = p.doc.activeElement as Node;
      p.button.focus();
    };
    const focusOff = () => back?.focus();
    return { p, trigger, trapOn, trapOff, focusOn, focusOff, back: () => back };
  }

  test("layout trap (what useFocusTrap now is): mount → Strict unmount → remount captures the real trigger", async () => {
    const r = replay();
    // React: layout mounts, then passive mounts. Strict replay: layout unmounts, passive unmounts, then both mount again.
    await r.trapOn();
    r.focusOn();
    r.trapOff();
    r.focusOff();
    assert.equal(r.p.doc.activeElement, r.trigger, "the replayed cleanup gives focus back for real");
    await r.trapOn();
    r.focusOn();
    assert.equal(r.back(), r.trigger, "so the remount captures the trigger, not the dialog");
    // Real close: the DOM goes, then layout cleanups, then passive ones.
    r.trapOff();
    r.focusOff();
    assert.equal(r.p.doc.activeElement, r.trigger);
  });

  test("the bug it fixes: a passive trap declared after the focus effect steals the replayed restore", async () => {
    const r = replay();
    r.focusOn();
    await r.trapOn();
    r.focusOff(); // passive cleanups in declaration order: the focus effect first, trap still on
    r.trapOff();
    assert.notEqual(r.p.doc.activeElement, r.trigger, "pulled back into the dialog");
    r.focusOn();
    assert.notEqual(r.back(), r.trigger, "…so the remount would 'restore' into the dialog on close");
  });

  test("useFocusTrap is a layout effect, declared before each dialog's focus-restoring effect", () => {
    const hook = read("src/lib/focus-trap.ts");
    const body = hook.slice(hook.indexOf("export function useFocusTrap("));
    assert.match(body, /useLayoutEffect\(\(\) => \{\s*const el = ref\.current;/);
    assert.doesNotMatch(body.slice(0, body.indexOf("return useCallback")), /\n  useEffect\(\(\) => \{\s*const el = ref\.current/);
    for (const [file, fn] of [
      ["src/components/Attachments.tsx", "function Lightbox("],
      ["src/components/BackupDialog.tsx", "export function BackupDialog("],
      ["src/components/BundleDialog.tsx", "export function BundleDialog("],
      ["src/components/Workspace.tsx", "function HelpOverlay("],
    ] as const) {
      const src = read(file);
      const c = src.slice(src.indexOf(fn));
      const trapAt = c.indexOf("useFocusTrap(dialog");
      const restoreAt = c.indexOf("const back = document.activeElement");
      assert.ok(trapAt > 0 && restoreAt > 0, file);
      assert.ok(trapAt < restoreAt, `${file}: the trap is declared before the focus-restoring effect`);
    }
    const pal = read("src/components/CommandPalette.tsx");
    assert.ok(pal.indexOf("useFocusTrap(dialog") < pal.indexOf("return () => ret.restore();"));
  });
});

// ---- docs ---------------------------------------------------------------------------------------

describe("M6 pass 1 · docs: smoke isolation, migration order, where the size limits come from", () => {
  test("README: the isolated smoke example unsets FRIDAY_URL and says why", () => {
    const md = read("README.md");
    assert.match(md, /npm run build && env -u FRIDAY_URL npm run smoke/);
    assert.match(md, /`FRIDAY_URL` changes what `npm run smoke` does[\s\S]{0,200}external mode/);
    assert.doesNotMatch(md, /\n\s*npm run build && npm run smoke/, "no un-isolated example left");
    // …and smoke really does switch on it, so the warning stays true.
    assert.match(read("scripts/smoke.mjs"), /if \(process\.env\.FRIDAY_URL\) \{/);
  });

  test("OPERATIONS: copy attachments/ into the destination BEFORE importing, then read skippedAttachments", () => {
    const ops = read("docs/OPERATIONS.md");
    const move = ops.slice(ops.indexOf("**Moving machines:**"), ops.indexOf("Never edit `friday.db`"));
    const copyAt = move.indexOf("Copy the source's `attachments/` folder into the destination `FRIDAY_DATA_DIR`");
    const importAt = move.indexOf("friday backup import");
    assert.ok(copyAt > 0 && importAt > copyAt, "copy first, import second");
    assert.match(move, /skipped for good/);
    assert.match(move, /`skippedAttachments`/);
    assert.doesNotMatch(ops, /restore the JSON and copy `attachments\/` alongside/);
    assert.doesNotMatch(read("README.md"), /restore the JSON and copy `attachments\/` alongside/);
    // The report field the docs name is the real one.
    assert.match(read("src/lib/backup.ts"), /skippedAttachments: \{ id: string; filename: string; reason: string \}\[\];/);
  });

  test("OPERATIONS: lan.env carries only the gate; limits go into the process env (lanctl's friday.env)", async () => {
    const ops = read("docs/OPERATIONS.md");
    assert.match(ops, /`lan\.env` is \*\*only\*\* for the access gate[\s\S]{0,160}`FRIDAY_ACCESS_TOKEN` and `FRIDAY_AUTH_LOOPBACK`/);
    assert.match(ops, /~\/Code\/Lan\/env\/friday\.env[\s\S]{0,200}lanctl run friday web/);
    assert.doesNotMatch(ops, /Optional limits, set in the same file/);
    assert.doesNotMatch(ops, /FRIDAY_MAX_ATTACHMENT_MB/, "the upload limit is FRIDAY_MAX_UPLOAD_MB");
    for (const name of ["FRIDAY_MAX_UPLOAD_MB", "FRIDAY_MAX_BUNDLE_MB", "FRIDAY_MAX_BACKUP_MB"]) {
      assert.ok(ops.includes(`\`${name}\``), name);
    }
    // What the docs claim, checked against the code: the env-file loader ignores limit keys…
    const { loadAccessConfig } = await import("../src/lib/access-config.mjs");
    const cfg = loadAccessConfig({ FRIDAY_LAN_ENV_FILE: "/x/lan.env" }, () => "FRIDAY_ACCESS_TOKEN=0123456789abcdef0123\nFRIDAY_MAX_UPLOAD_MB=1\n");
    assert.equal(cfg.token, "0123456789abcdef0123");
    assert.deepEqual(Object.keys(cfg).filter((k) => /max|limit/i.test(k)), []);
    // …and the limits read the process environment, never the env file.
    assert.match(read("src/lib/attachments-config.ts"), /process\.env\.FRIDAY_MAX_UPLOAD_MB[\s\S]*process\.env\.FRIDAY_MAX_BUNDLE_MB/);
    assert.match(read("src/lib/limits.ts"), /maxBackupBytes\(env: Record<string, string \| undefined> = process\.env\)/);
    for (const f of ["src/lib/attachments-config.ts", "src/lib/limits.ts"]) assert.doesNotMatch(read(f), /FRIDAY_LAN_ENV_FILE/);
  });
});
