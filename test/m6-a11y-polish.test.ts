// M6 — accessibility, focus traps, the M5 backlog polish (offline fallback, loopback writes,
// --json --out, stateless logout), test isolation, and the SQLite production pragmas.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";

import { GATE_ENV, isolateWorkspace, tempStore } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ---- a fake DOM just big enough for the trap -------------------------------------------------

function fakeModal(names: string[], opts: { hidden?: string[] } = {}) {
  const doc = { activeElement: null as unknown };
  const nodes: Record<string, { name: string; focus(): void; getClientRects(): { length: number } }> = {};
  for (const n of [...names, "outside"]) {
    nodes[n] = { name: n, focus: () => void (doc.activeElement = nodes[n]), getClientRects: () => ({ length: opts.hidden?.includes(n) ? 0 : 1 }) };
  }
  const container = {
    focus: () => void (doc.activeElement = container),
    isConnected: true,
    contains: (x: unknown) => x === container || names.some((n) => nodes[n] === x),
    querySelectorAll: () => names.map((n) => nodes[n]),
  };
  const key = (k: string, shiftKey = false) => {
    const e = { key: k, shiftKey, prevented: false, stopped: false, preventDefault: () => void (e.prevented = true), stopPropagation: () => void (e.stopped = true) };
    return e;
  };
  return { doc, nodes, container, key };
}

describe("M6 · focus traps", () => {
  test("nextFocusIndex wraps both ways and starts at the right end from outside", async () => {
    const { nextFocusIndex } = await import("../src/lib/focus-trap.ts");
    assert.equal(nextFocusIndex(3, 2, false), 0);
    assert.equal(nextFocusIndex(3, 0, true), 2);
    assert.equal(nextFocusIndex(3, 1, false), 2);
    assert.equal(nextFocusIndex(3, -1, false), 0);
    assert.equal(nextFocusIndex(3, -1, true), 2);
    assert.equal(nextFocusIndex(0, 0, false), -1);
  });

  test("Tab cycles inside; hidden controls are skipped; an empty modal keeps focus on itself", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const m = fakeModal(["a", "b", "c"], { hidden: ["b"] });
    const trap = createFocusTrap(m.container, m.doc, { isTop: () => true });
    m.nodes.a.focus();
    const e = m.key("Tab");
    trap.keydown(e);
    assert.equal(m.doc.activeElement, m.nodes.c, "b is hidden");
    assert.ok(e.prevented, "the browser's own Tab order never runs");
    trap.keydown(m.key("Tab"));
    assert.equal(m.doc.activeElement, m.nodes.a, "wraps");
    const empty = fakeModal([]);
    const t2 = createFocusTrap(empty.container, empty.doc, { isTop: () => true });
    empty.container.focus();
    t2.keydown(empty.key("Tab"));
    assert.equal(empty.doc.activeElement, empty.container);
  });

  test("with focus outside: Escape closes the modal and never propagates; other keys are swallowed and focus returns", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const m = fakeModal(["a", "b"]);
    let closed = 0;
    const trap = createFocusTrap(m.container, m.doc, { isTop: () => true, onEscape: () => closed++ });
    m.doc.activeElement = m.nodes.outside;
    const esc = m.key("Escape");
    trap.keydown(esc);
    assert.deepEqual([closed, esc.stopped, esc.prevented], [1, true, true]);
    const x = m.key("x");
    m.doc.activeElement = m.nodes.outside;
    trap.keydown(x);
    assert.deepEqual([x.stopped, m.doc.activeElement], [true, m.nodes.a]);
    const tab = m.key("Tab");
    m.doc.activeElement = m.nodes.outside;
    trap.keydown(tab);
    assert.equal(m.doc.activeElement, m.nodes.a, "Tab from outside comes back in");
  });

  test("with focus inside, non-Tab keys are left to the modal's own handlers", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const m = fakeModal(["a"]);
    let closed = 0;
    const trap = createFocusTrap(m.container, m.doc, { isTop: () => true, onEscape: () => closed++ });
    m.nodes.a.focus();
    const esc = m.key("Escape");
    trap.keydown(esc);
    assert.deepEqual([closed, esc.stopped, esc.prevented], [0, false, false]);
  });

  test("focusin outside is pulled back; only the top modal traps; a closing (detached) modal traps nothing", async () => {
    const { createFocusTrap, ModalStack } = await import("../src/lib/focus-trap.ts");
    const stack = new ModalStack();
    const lower = stack.push();
    const upper = stack.push();
    const m = fakeModal(["a"]);
    const trapLower = createFocusTrap(m.container, m.doc, { isTop: () => stack.isTop(lower) });
    m.doc.activeElement = m.nodes.outside;
    trapLower.focusin({ target: m.nodes.outside });
    assert.equal(m.doc.activeElement, m.nodes.outside, "the lower modal leaves focus to the upper one");
    const trapUpper = createFocusTrap(m.container, m.doc, { isTop: () => stack.isTop(upper) });
    trapUpper.focusin({ target: m.nodes.outside });
    assert.equal(m.doc.activeElement, m.nodes.a);
    stack.remove(upper);
    assert.ok(stack.isTop(lower));
    m.container.isConnected = false;
    m.doc.activeElement = m.nodes.outside;
    trapLower.focusin({ target: m.nodes.outside });
    assert.equal(m.doc.activeElement, m.nodes.outside, "focus restored by the closing dialog isn't stolen back");
  });

  test("tab: false (the command palette) leaves Tab to the modal but still contains focus", async () => {
    const { createFocusTrap } = await import("../src/lib/focus-trap.ts");
    const m = fakeModal(["input", "retry"]);
    const trap = createFocusTrap(m.container, m.doc, { isTop: () => true, tab: false });
    m.nodes.input.focus();
    const tab = m.key("Tab");
    trap.keydown(tab);
    assert.deepEqual([tab.prevented, m.doc.activeElement], [false, m.nodes.input], "paletteTabTarget handles it");
    trap.focusin({ target: m.nodes.outside });
    assert.equal(m.doc.activeElement, m.nodes.input);
  });

  test("every modal uses the trap on a focusable (tabIndex -1) dialog root", () => {
    const uses = (file: string, call: string) => {
      const src = read(file);
      assert.ok(src.includes(call), `${file}: ${call}`);
      assert.match(src, /role="dialog"[\s\S]{0,200}ref=\{dialog\}\s*tabIndex=\{-1\}/, `${file}: dialog root`);
    };
    uses("src/components/Attachments.tsx", "useFocusTrap(dialog, onClose);");
    uses("src/components/BackupDialog.tsx", "useFocusTrap(dialog, () => !busy && onClose());");
    uses("src/components/BundleDialog.tsx", "useFocusTrap(dialog, onClose);");
    uses("src/components/CommandPalette.tsx", "useFocusTrap(dialog, onClose, { tab: false });");
    uses("src/components/Workspace.tsx", "useFocusTrap(dialog, onClose);");
    const trap = read("src/lib/focus-trap.ts");
    assert.ok(trap.includes('document.addEventListener("keydown", onKey, true);'), "capture phase: before any page handler");
    assert.ok(trap.includes('document.addEventListener("focusin", onFocus, true);'));
  });

  test("the help overlay takes focus, has a close button, and its Escape never reaches the workspace", () => {
    const ws = read("src/components/Workspace.tsx");
    const help = ws.slice(ws.indexOf("function HelpOverlay("));
    assert.ok(help.includes("closeBtn.current?.focus();") && help.includes("return () => back?.focus?.();"));
    assert.match(help, /onKeyDown=\{\(e\) => \{\s*e\.stopPropagation\(\);[^\n]*\n\s*if \(e\.key === "Escape"\) onClose\(\);/);
    assert.ok(help.includes('aria-label="Close keyboard shortcuts (Esc)"'));
    assert.ok(ws.includes("palette || bundle || backup || help) return;"), "workspace shortcuts pause while it's open");
  });
});

describe("M6 · landmarks, skip link, focus-visible, reduced motion", () => {
  test("a skip link is the first thing in the workspace and targets a focusable main", () => {
    const ws = read("src/components/Workspace.tsx");
    const root = ws.indexOf('<div className="flex h-dvh overflow-hidden">');
    const skip = ws.indexOf('<a href="#main" className="skip-link">', root);
    assert.ok(skip > root && skip < ws.indexOf("<nav", root), "before the sidebar");
    assert.ok(ws.includes('<main id="main" tabIndex={-1} aria-label="Content"'));
    assert.ok(ws.includes('<nav className="flex w-64 shrink-0 flex-col border-r border-line bg-surface/70" aria-label="Workspace">'));
    assert.ok(ws.includes('<h1 className="sr-only">{ctx.project.name}</h1>'), "the project view has a heading");
    const panel = read("src/components/TaskPanel.tsx");
    assert.match(panel, /<aside[\s\S]{0,300}aria-label="Task details"/);
    assert.ok(panel.includes("aria-pressed={shownStatus === s}"), "the status chips say which one is current");
    assert.ok(read("src/components/ui.tsx").includes('aria-live="polite"'), "toasts are announced");
    assert.match(read("src/app/layout.tsx"), /<html lang="en">/);
  });

  test("CSS: skip link hidden until focused, a focus ring everywhere (also in forced colors), motion off when reduced", () => {
    const css = read("src/app/globals.css");
    assert.match(css, /\.skip-link \{[\s\S]*?transform: translateY\(-200%\);/);
    assert.match(css, /\.skip-link:focus,\s*\.skip-link:focus-visible \{\s*transform: none;/);
    assert.match(css, /:focus-visible \{\s*outline: 2px solid var\(--color-cyan\);/);
    assert.match(css, /@media \(forced-colors: active\) \{\s*:focus-visible \{\s*outline: 2px solid CanvasText;/);
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    for (const rule of ["transition: none !important;", "animation: none !important;", "scroll-behavior: auto !important;"]) assert.ok(motion.includes(rule), rule);
  });

  test("icon-only buttons all have an accessible name", () => {
    for (const f of fs.readdirSync(path.join(ROOT, "src/components")).filter((x) => x.endsWith(".tsx"))) {
      const src = read(`src/components/${f}`);
      for (const m of src.matchAll(/<button\b([^>]*)>\s*([^<{]{1,3}|\{[^}]{0,20}\})\s*<\/button>/g)) {
        if (!/[A-Za-z]{3,}/.test(m[2])) assert.ok(m[1].includes("aria-label"), `${f}: <button${m[1].slice(0, 60)}>${m[2]}</button>`);
      }
    }
  });
});

// ---- offline fallback --------------------------------------------------------------------------

type Res = { ok: boolean; status: number; type: string; redirected: boolean; headers: Headers; body: string; clone(): Res };
const ORIGIN = "http://127.0.0.1:3000";
const res = (status: number, body = ""): Res => {
  const r: Res = { ok: status === 200, status, type: "basic", redirected: false, headers: new Headers(), body, clone: () => r };
  return r;
};

async function swWith(respond: (url: string) => Res | Promise<Res>, initial: Record<string, string[]> = {}) {
  const stores = new Map<string, Map<string, Res>>(Object.entries(initial).map(([n, urls]) => [n, new Map(urls.map((u) => [ORIGIN + u, res(200, "old")]))]));
  const store = (n: string) => (stores.has(n) ? stores.get(n)! : (stores.set(n, new Map()), stores.get(n)!));
  const key = (r: string | { url: string }) => {
    const u = typeof r === "string" ? r : r.url;
    return u.startsWith("/") ? ORIGIN + u : u;
  };
  let skipped = 0;
  const listeners: Record<string, (e: unknown) => void> = {};
  const ctx = vm.createContext({
    self: { location: { origin: ORIGIN }, addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f), skipWaiting: async () => void skipped++, clients: { claim: async () => {} } },
    caches: {
      open: async (n: string) => ({ put: async (r: string, v: Res) => void store(n).set(key(r), v), match: async (r: string) => store(n).get(key(r)), keys: async () => [], delete: async () => true }),
      keys: async () => [...stores.keys()],
      delete: async (n: string) => stores.delete(n),
      match: async () => undefined,
    },
    fetch: async (r: { url: string }) => respond(key(r)),
    console: { warn() {}, log() {}, error() {} },
    URL, Headers, Request, Response, JSON, Promise,
  });
  vm.runInContext(read("public/sw.js"), ctx);
  await new Promise((r) => setImmediate(r));
  const install = () => {
    let w: Promise<unknown> = Promise.resolve();
    listeners.install({ waitUntil: (p: Promise<unknown>) => (w = p) });
    return w;
  };
  return { stores, install, skipped: () => skipped, version: vm.runInContext("VERSION", ctx) as string };
}

describe("M6 · offline fallback survives a failed upgrade; the retry link works without JS", () => {
  test("install fails — no skipWaiting, its half-filled cache dropped, the old worker's caches kept — when /offline can't be stored", async () => {
    const old = { "friday-v7-shell": ["/", "/offline"], "friday-v7-static": ["/_next/static/a.js"] };
    const h = await swWith((u) => (u.endsWith("/offline") ? Promise.reject(new TypeError("Failed to fetch")) : res(200, u)), old);
    await assert.rejects(h.install(), /precache incomplete \(\/offline\)/);
    assert.equal(h.skipped(), 0, "the previous worker stays in charge");
    assert.ok(!h.stores.has(`${h.version}-shell`), "no half-filled new cache left behind");
    assert.ok(h.stores.has("friday-v7-shell") && h.stores.has("friday-v7-static"), "the old offline shell is untouched");
  });

  test("an optional asset failing (or / redirecting to /unlock) doesn't block the install", async () => {
    const h = await swWith((u) => (u.endsWith("/icons/maskable-512.png") ? res(500) : res(200, u)));
    await h.install();
    assert.equal(h.skipped(), 1);
    assert.ok(h.stores.get(`${h.version}-shell`)?.has(`${ORIGIN}/offline`));
  });

  test("the offline page's retry is a real link to / (works before hydration), enhanced to go back on click", () => {
    const btn = read("src/app/offline/RetryButton.tsx");
    assert.match(btn, /<a\s+href="\/"/);
    assert.ok(!btn.includes("<button"), "not a button that does nothing without JS");
    assert.ok(btn.includes("e.preventDefault();") && btn.includes("window.location.replace(back);"));
    assert.ok(btn.includes("new URL(document.referrer).origin === location.origin"), "never bounces to another origin");
    assert.ok(btn.includes("e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0"), "modified clicks stay plain links");
  });
});

describe("M6 · loopback writes aren't blocked by navigator.onLine", () => {
  test("isLoopbackHostname / serverMaybeReachable", async () => {
    const { isLoopbackHostname, serverMaybeReachable, writeBlocked } = await import("../src/lib/client-store.ts");
    for (const h of ["localhost", "LOCALHOST", "friday.localhost", "127.0.0.1", "127.1.2.3", "[::1]", "::1"]) assert.ok(isLoopbackHostname(h), h);
    for (const h of ["192.168.1.81", "friday.lan", "localhost.evil.com", "127.0.0.1.nip.io", "0.0.0.0"]) assert.ok(!isLoopbackHostname(h), h);
    assert.equal(serverMaybeReachable(false, "127.0.0.1"), true, "no Wi-Fi, server on this machine: go ahead");
    assert.equal(serverMaybeReachable(false, "192.168.1.81"), false, "no network, LAN server: refuse early");
    assert.equal(serverMaybeReachable(true, "192.168.1.81"), true);
    assert.equal(serverMaybeReachable(undefined, undefined), true);
    assert.equal(writeBlocked({ online: serverMaybeReachable(false, "localhost"), stale: false }), null);
  });

  test("every offline guard (writes, uploads, task edits, the banner) uses serverMaybeReachable", () => {
    const client = read("src/lib/client.ts");
    assert.ok(client.includes("writeBlocked({ online: serverMaybeReachable(),"));
    assert.ok(!client.includes("navigator.onLine !== false;"), "no navigator.onLine-only check left");
    const ws = read("src/components/Workspace.tsx");
    assert.ok(ws.includes("const off = () => !serverMaybeReachable() && setOffline(true);"), "a loopback workspace shows no offline banner");
    assert.ok(ws.includes("if (!serverMaybeReachable()) {"));
    assert.ok(read("src/components/Attachments.tsx").includes("if (!serverMaybeReachable()) {"));
  });
});

// ---- CLI: --json --out, stateless logout ------------------------------------------------------

describe("M6 · CLI", () => {
  async function fakeServer() {
    const seen: string[] = [];
    const srv = http.createServer((req, r) => {
      seen.push(`${req.method} ${req.url}`);
      r.setHeader("content-type", "application/json");
      if (req.url === "/api/v1/auth/logout") return r.end(JSON.stringify({ data: { authenticated: false } }));
      r.end(JSON.stringify({ data: { markdown: "# Project: X\n", projectIds: ["prj_aaaaaaaa"], bytes: 14 } }));
    });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
  }
  const run = (cwd: string, args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const p = spawn(process.execPath, [path.join(ROOT, "bin/friday.mjs"), ...args], {
        cwd,
        env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      p.stdout!.on("data", (d: Buffer) => (out += d));
      p.stderr!.on("data", (d: Buffer) => (err += d));
      p.on("close", (code: number | null) => done({ code: code ?? -1, out, err }));
    });

  test("--json --out writes the JSON envelope to the file (projects export, tasks export, bundle), nothing to stdout", async () => {
    const s = await fakeServer();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "friday-m6-"));
    try {
      for (const [args, file] of [
        [["projects", "export", "prj_aaaaaaaa"], "p.json"],
        [["tasks", "export", "tsk_aaaaaaaa"], "t.json"],
        [["bundle", "--projects", "prj_aaaaaaaa"], "b.json"],
      ] as const) {
        const r = await run(cwd, [...args, "--json", "--out", file, "--url", s.url]);
        assert.equal(r.code, 0, r.err);
        assert.equal(r.out, "", "stdout stays empty");
        assert.match(r.err, new RegExp(`wrote ${file}`));
        assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, file), "utf8")).markdown, "# Project: X\n");
      }
      assert.ok(s.seen.every((x) => x.includes("format=json")), "asked the server for JSON each time");
      const compact = await run(cwd, ["bundle", "--json", "--compact", "--out", "c.json", "--url", s.url]);
      assert.equal(compact.code, 0);
      assert.ok(!fs.readFileSync(path.join(cwd, "c.json"), "utf8").trim().includes("\n"), "--compact layout honoured in the file");
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      await s.close();
    }
  });

  test("auth logout says the CLI is stateless and how to stop authenticating — never a fake 'logged out'", async () => {
    const s = await fakeServer();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "friday-m6-"));
    try {
      const withToken = await run(cwd, ["auth", "logout", "--url", s.url], { FRIDAY_ACCESS_TOKEN: "t0ken-value-not-printed" });
      assert.equal(withToken.code, 0, withToken.err);
      const j = JSON.parse(withToken.out);
      assert.deepEqual([j.cliSession, j.tokenConfigured], [false, true]);
      assert.match(j.message, /stateless[\s\S]*can’t revoke|stateless[\s\S]*can't revoke/);
      assert.match(j.message, /unset FRIDAY_ACCESS_TOKEN/);
      assert.ok(!withToken.out.includes("t0ken-value-not-printed"), "the token is never echoed");
      assert.ok(!("authenticated" in j), "no claim that the session ended");
      const none = JSON.parse((await run(cwd, ["auth", "logout", "--url", s.url])).out);
      assert.equal(none.tokenConfigured, false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
      await s.close();
    }
  });
});

// ---- test isolation & production storage -----------------------------------------------------

describe("M6 · tests never touch the developer's workspace or inherit their access gate", () => {
  test("the test loader starts every process with no inherited gate, limits or URL, and a temp data dir", () => {
    // test/register.mjs runs before any test file (npm test passes --import to every child).
    for (const name of [...GATE_ENV, "FRIDAY_MAX_UPLOAD_MB", "FRIDAY_MAX_BUNDLE_MB", "FRIDAY_MAX_BACKUP_MB", "FRIDAY_URL"]) {
      assert.equal(process.env[name], undefined, `${name} leaked in from the shell`);
    }
    const dir = process.env.FRIDAY_DATA_DIR!;
    assert.ok(dir.startsWith(fs.realpathSync(os.tmpdir())) || dir.startsWith(os.tmpdir()), dir);
    assert.ok(path.basename(dir).startsWith("friday-test-data-"));
    assert.notEqual(path.resolve(dir), path.join(os.homedir(), ".friday-data"));
    const loader = fs.readFileSync("test/register.mjs", "utf8");
    assert.match(loader, /process\.on\("exit", \(\) => rmSync\(dataDir/);
  });

  test("isolateWorkspace: temp store + FRIDAY_DATA_DIR, gate env cleared, everything restored after", async () => {
    const before = { dir: process.env.FRIDAY_DATA_DIR, token: process.env.FRIDAY_ACCESS_TOKEN, storage: (globalThis as { __fridayStorage?: unknown }).__fridayStorage };
    process.env.FRIDAY_ACCESS_TOKEN = "inherited-from-the-shell";
    const iso = await isolateWorkspace();
    try {
      for (const k of GATE_ENV) assert.equal(process.env[k], undefined, k);
      assert.ok(process.env.FRIDAY_DATA_DIR!.startsWith(os.tmpdir()), "never ~/.friday-data");
      assert.equal((globalThis as { __fridayStorage?: unknown }).__fridayStorage, iso.t.store);
      const { getAccessConfig } = await import("../src/lib/auth.ts");
      assert.equal(getAccessConfig().token, null, "the cached config was reset: gate off");
    } finally {
      await iso.restore();
    }
    assert.equal(process.env.FRIDAY_ACCESS_TOKEN, "inherited-from-the-shell");
    assert.equal(process.env.FRIDAY_DATA_DIR, before.dir);
    assert.equal((globalThis as { __fridayStorage?: unknown }).__fridayStorage, before.storage);
    if (before.token === undefined) delete process.env.FRIDAY_ACCESS_TOKEN;
    else process.env.FRIDAY_ACCESS_TOKEN = before.token;
    (await import("../src/lib/auth.ts")).resetAccessConfigForTests();
  });

  test("the M5 backup-limits test and the CLI integration suite run inside isolateWorkspace", () => {
    const pwa = read("test/m5-pwa.test.ts");
    const lim = pwa.slice(pwa.indexOf('test("GET /api/v1/backup/limits reports'), pwa.indexOf("describe(", pwa.indexOf('test("GET /api/v1/backup/limits reports')));
    assert.ok(lim.indexOf("await isolateWorkspace()") < lim.indexOf("await (GET as"), "isolated before the route runs");
    assert.ok(lim.includes("await iso.restore();"));
    const cli = read("test/m5-cli.test.ts");
    assert.match(cli, /beforeEach\(async \(\) => \{\s*iso = await isolateWorkspace\(\);/);
    assert.match(cli, /afterEach\(async \(\) => \{\s*await iso\.restore\(\);/);
    assert.ok(!cli.includes("tempStore()"), "no hand-rolled half isolation left");
  });

  test("SQLite runs in WAL with foreign keys and a busy timeout on the live connection", async () => {
    const t = tempStore();
    try {
      const db = (t.store as unknown as { db: { prepare(sql: string): { get(): Record<string, unknown> } } }).db;
      assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
      assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
      assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout, 5000);
      // synchronous stays at SQLite's FULL default (2): durability over a little write speed.
      assert.equal(db.prepare("PRAGMA synchronous").get().synchronous, 2);
    } finally {
      t.cleanup();
    }
  });
});
