// M5 — PWA install + offline: manifest, icons, the service worker's never-cache rules, the
// offline page and banner, writes refused offline, and the restore dialog's checks.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";

import { isolateWorkspace, tempStore } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

function pngSize(file: string) {
  const b = fs.readFileSync(path.join(ROOT, file));
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} is a PNG`);
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

describe("M5 · installable PWA metadata", () => {
  test("manifest: id, scope, standalone, theme, and 192/512/maskable icons whose files match their sizes", async () => {
    const m = (await import("../src/app/manifest.ts")).default();
    assert.equal(m.id, "/");
    assert.equal(m.start_url, "/");
    assert.equal(m.scope, "/");
    assert.equal(m.display, "standalone");
    assert.equal(m.theme_color, "#0b0d12");
    assert.equal(m.background_color, "#0b0d12");
    assert.ok(m.name && m.short_name && m.short_name.length <= 12);
    const icons = m.icons ?? [];
    const has = (sizes: string, purpose: string) => icons.some((i) => i.sizes === sizes && (i.purpose ?? "any") === purpose);
    assert.ok(has("192x192", "any") && has("512x512", "any") && has("512x512", "maskable"), JSON.stringify(icons));
    for (const i of icons) {
      if (i.type === "image/svg+xml") {
        // The scalable master (icons rework): sizes "any", and the file is a real SVG.
        assert.equal(i.sizes, "any");
        assert.match(read(path.join("public", i.src)), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512"/);
        continue;
      }
      assert.equal(i.type, "image/png");
      assert.equal(pngSize(path.join("public", i.src)), i.sizes, `${i.src} is really ${i.sizes}`);
    }
  });

  test("layout: apple-touch-icon (180×180), apple web-app capable, theme-color; app/icon.png exists", () => {
    const layout = read("src/app/layout.tsx");
    assert.ok(layout.includes('apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180"'));
    assert.match(layout, /appleWebApp: \{ capable: true, title: "Friday"/);
    assert.match(layout, /themeColor: "#0b0d12"/);
    assert.equal(pngSize("public/icons/apple-touch-icon.png"), "180x180");
    assert.equal(pngSize("src/app/icon.png"), "192x192");
  });

  test("offline page: static, no workspace data, a way back, and the SW registers in production only", () => {
    const page = read("src/app/offline/page.tsx");
    assert.match(page, /Friday is offline/);
    assert.ok(page.includes("<RetryButton />"));
    assert.ok(!/@\/lib\/(client|storage)|fetch\(/.test(page), "renders nothing from the workspace");
    const retry = read("src/app/offline/RetryButton.tsx");
    assert.ok(retry.includes("new URL(document.referrer).origin === location.origin"), "never bounces to another origin");
    const reg = read("src/components/ServiceWorker.tsx");
    assert.match(reg, /production/);
    assert.match(reg, /register\("\/sw\.js"/);
  });
});

// ---- the service worker, run for real in a vm with fake caches/fetch ------------------------

type Res = { ok: boolean; status: number; type: string; redirected: boolean; headers: Headers; body: string; clone(): Res };
const ORIGIN = "http://127.0.0.1:3000";
const mk = (status: number, headers: Record<string, string> = {}, body = "", extra: Partial<Res> = {}): Res => {
  const r: Res = { ok: status >= 200 && status < 300, status, type: "basic", redirected: false, headers: new Headers(headers), body, clone: () => r, ...extra };
  return r;
};
const urlOf = (req: string | { url: string }) => {
  const u = typeof req === "string" ? req : req.url;
  return u.startsWith("/") ? ORIGIN + u : u;
};

async function worker(respond: (url: string) => Res | Promise<Res>) {
  const stores = new Map<string, Map<string, Res>>();
  const store = (n: string) => (stores.has(n) ? stores.get(n)! : (stores.set(n, new Map()), stores.get(n)!));
  const caches = {
    open: async (n: string) => ({
      put: async (req: string | { url: string }, r: Res) => void store(n).set(urlOf(req), r),
      match: async (req: string | { url: string }) => store(n).get(urlOf(req)),
      keys: async () => [...store(n).keys()].map((url) => ({ url })),
      delete: async (req: string | { url: string }) => store(n).delete(urlOf(req)),
    }),
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
    match: async (req: string | { url: string }) => {
      for (const s of stores.values()) if (s.has(urlOf(req))) return s.get(urlOf(req));
    },
  };
  const listeners: Record<string, (e: unknown) => void> = {};
  const ctx = vm.createContext({
    self: { location: { origin: ORIGIN }, addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f), skipWaiting: async () => {}, clients: { claim: async () => {} } },
    caches,
    fetch: async (req: string | { url: string }) => respond(urlOf(req)),
    console: { warn() {}, log() {}, error() {} },
    URL, Headers, Request, Response, JSON, Promise,
  });
  vm.runInContext(read("public/sw.js"), ctx);
  await new Promise((r) => setImmediate(r));
  const cached = () => [...stores.values()].flatMap((s) => [...s.keys()].map((u) => u.slice(ORIGIN.length)));
  const fetchEvent = async (p: string, mode = "navigate") => {
    let pending: Promise<Res> | undefined;
    listeners.fetch({ request: { method: "GET", url: ORIGIN + p, mode }, respondWith: (pr: Promise<Res>) => (pending = pr) });
    return pending ? await pending : undefined;
  };
  const install = async () => {
    let w: Promise<unknown> | undefined;
    listeners.install({ waitUntil: (p: Promise<unknown>) => (w = p) });
    await w;
  };
  return { cached, fetchEvent, install, version: vm.runInContext("VERSION", ctx) as string };
}
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

describe("M5 · service worker never caches private responses", () => {
  test("the source states the rules: /api and /unlock network-only; private, no-store, redirected and gated answers never stored", () => {
    const sw = read("public/sw.js");
    assert.match(sw, /const VERSION = "friday-v9"/);
    assert.ok(sw.includes('pathname === "/unlock" || pathname.startsWith("/unlock/")'));
    assert.ok(sw.includes("!res.redirected"));
    assert.ok(sw.includes("/no-store|private/i"));
    assert.ok(sw.includes('res.headers.get("x-friday-auth") !== "required"'));
    assert.ok(!/addAll\(/.test(sw), "precache goes through storable(), not addAll");
  });

  test("install precaches the shell, offline page, manifest and every icon — but skips a precache URL answered by a redirect", async () => {
    const h = await worker((u) => (u === `${ORIGIN}/` ? mk(200, {}, "<home>", { redirected: true }) : mk(200, {}, u)));
    await h.install();
    const got = h.cached().sort();
    for (const p of ["/offline", "/manifest.webmanifest", "/favicon.ico", "/icons/friday.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-192.png", "/icons/maskable-512.png", "/icons/apple-touch-icon.png"]) {
      assert.ok(got.includes(p), `${p} precached`);
    }
    assert.ok(!got.includes("/"), "a redirected / (e.g. to /unlock) is not cached");
  });

  test("/unlock is never cached; offline it shows the offline page, never a stale sign-in page", async () => {
    let net: () => Res | Promise<Res> = () => mk(200, { "content-type": "text/html" }, "<unlock>");
    const h = await worker(() => net());
    assert.equal((await h.fetchEvent("/unlock"))!.body, "<unlock>");
    assert.equal((await h.fetchEvent("/unlock?next=/x"))!.body, "<unlock>");
    assert.deepEqual(h.cached(), [], "nothing stored for /unlock");
    net = () => mk(200, {}, "<offline page>");
    await h.install(); // precaches /offline (and the rest)
    net = offline;
    assert.equal((await h.fetchEvent("/unlock"))!.body, "<offline page>");
    assert.ok(!h.cached().includes("/unlock"));
  });

  for (const [what, res] of [
    ["cache-control: private", mk(200, { "cache-control": "private, max-age=60" }, "p")],
    ["cache-control: no-store", mk(200, { "cache-control": "no-store" }, "p")],
    ["x-friday-auth: required (a gated server)", mk(200, { "x-friday-auth": "required" }, "p")],
    ["a redirected response", mk(200, {}, "p", { redirected: true })],
    ["a non-200", mk(404, {}, "p")],
    ["an opaque cross-origin response", mk(200, {}, "p", { type: "opaque" })],
  ] as const) {
    test(`a page with ${what} is served but never cached`, async () => {
      const h = await worker(() => res);
      assert.equal((await h.fetchEvent("/projects"))!.body, "p");
      assert.deepEqual(h.cached(), []);
    });
  }

  test("a plain public page and hashed static assets still cache, and serve offline", async () => {
    let net: () => Res | Promise<Res> = () => mk(200, { "content-type": "text/html" }, "<shell>");
    const h = await worker(() => net());
    await h.fetchEvent("/");
    net = () => mk(200, { "content-type": "text/javascript" }, "js");
    await h.fetchEvent("/_next/static/chunks/a.js", "no-cors");
    assert.ok(h.cached().includes("/") && h.cached().includes("/_next/static/chunks/a.js"));
    net = offline;
    assert.equal((await h.fetchEvent("/"))!.body, "<shell>");
    assert.equal((await h.fetchEvent("/_next/static/chunks/a.js", "no-cors"))!.body, "js");
  });

  test("/api/* is network-only: never stored, 503 JSON offline", async () => {
    let net: () => Res | Promise<Res> = () => mk(200, { "content-type": "application/json" }, '{"data":[]}');
    const h = await worker(() => net());
    await h.fetchEvent("/api/v1/projects", "cors");
    assert.deepEqual(h.cached(), []);
    net = offline;
    const r = (await h.fetchEvent("/api/v1/projects", "cors")) as unknown as Response;
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("x-friday-offline"), "1");
  });
});

describe("M5 · offline in the app: banner + writes refused before sending", () => {
  test("writeBlocked: offline first, then a restore still loading, else null", async () => {
    const { writeBlocked, OFFLINE_WRITE_MESSAGE, STALE_WRITE_CLIENT_MESSAGE } = await import("../src/lib/client-store.ts");
    assert.equal(writeBlocked({ online: true, stale: false }), null);
    assert.equal(writeBlocked({ online: false, stale: false }), OFFLINE_WRITE_MESSAGE);
    assert.equal(writeBlocked({ online: false, stale: true }), OFFLINE_WRITE_MESSAGE);
    assert.equal(writeBlocked({ online: true, stale: true }), STALE_WRITE_CLIENT_MESSAGE);
    assert.match(OFFLINE_WRITE_MESSAGE, /offline/i);
  });

  test("client: every non-GET call and every upload checks writeRefusal() before fetch / XHR", () => {
    const src = read("src/lib/client.ts");
    assert.ok(src.includes("export const serverMaybeReachable = () =>"), "M6: loopback pages aren't blocked by navigator.onLine");
    const call = src.slice(src.indexOf("async function call<T>("));
    assert.ok(call.indexOf("writeRefusal(path)") < call.indexOf("await fetch("));
    const up = src.slice(src.indexOf("export function uploadWithProgress"));
    assert.ok(up.indexOf('writeRefusal("/attachments")') < up.indexOf("new XMLHttpRequest()"));
  });

  test("Workspace: a visible offline banner above every view; task edits refuse offline before the optimistic change", () => {
    const src = read("src/components/Workspace.tsx");
    assert.ok(src.includes("{offline && <OfflineBanner onRetry={() => void loadProjects()} />}"));
    assert.match(src, /function OfflineBanner[\s\S]*role="status"[\s\S]*Changes are paused/);
    const patch = src.slice(src.indexOf("if (!serverMaybeReachable()) {"));
    assert.ok(patch.indexOf("toast(OFFLINE_WRITE_MESSAGE") < patch.indexOf("store.begin(task, patch)"));
    const att = read("src/components/Attachments.tsx");
    const guard = att.indexOf("if (!serverMaybeReachable()) {");
    assert.ok(guard > 0 && guard < att.indexOf("const { target: to, limits: lim } = latest.current;"), "nothing queued offline");
  });
});

describe("M5 · restore dialog checks a file before anything is sent", () => {
  const snapshot = () => ({
    format: "friday-backup",
    version: 1,
    exportedAt: "2026-12-01T10:00:00.000Z",
    app: { name: "friday", version: "0.1.0", schemaVersion: 3 },
    projects: [{ id: "prj_aaaaaaaa", name: "A", description: "", status: "active", metadata: {}, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    tasks: [],
    notes: [],
    decisions: [],
    links: [],
    attachments: [],
  });

  test("size: empty and oversized files are refused with the limit named", async () => {
    const { checkBackupSize } = await import("../src/lib/backup-preview.ts");
    assert.match(checkBackupSize("b.json", 0, 1024)!, /empty/);
    assert.match(checkBackupSize("b.json", 3 * 1024 * 1024, 1024 * 1024)!, /3\.0 MB.*up to 1\.0 MB.*FRIDAY_MAX_BACKUP_MB/);
    assert.equal(checkBackupSize("b.json", 10, 1024), null);
  });

  test("JSON / format / schema: each failure has its own clear message; issues are listed", async () => {
    const { previewBackup } = await import("../src/lib/backup-preview.ts");
    const notJson = previewBackup("{nope");
    assert.equal(notJson.ok, false);
    assert.match((notJson as { error: string }).error, /isn’t valid JSON/);
    const other = previewBackup(JSON.stringify({ hello: 1 }));
    assert.match((other as { error: string }).error, /isn’t a Friday backup/);
    const broken = previewBackup(JSON.stringify({ ...snapshot(), projects: [{ id: "x" }] }));
    assert.equal(broken.ok, false);
    assert.match((broken as { error: string }).error, /can’t be restored: \d+ problem/);
    assert.ok(((broken as { issues: string[] }).issues ?? []).length > 0);
  });

  test("a valid backup: counts, exported date, and the same validator the server runs", async () => {
    const { previewBackup, describeCounts, isEmptyWorkspace } = await import("../src/lib/backup-preview.ts");
    const p = previewBackup(JSON.stringify(snapshot()));
    assert.ok(p.ok);
    if (!p.ok) return;
    assert.deepEqual(p.counts, { projects: 1, tasks: 0, notes: 0, decisions: 0, links: 0, attachments: 0 });
    assert.equal(describeCounts(p.counts), "1 project");
    assert.equal(describeCounts({ projects: 2, tasks: 14, notes: 0, decisions: 1, links: 0, attachments: 3 }), "2 projects, 14 tasks, 1 decision, 3 attachments");
    assert.equal(describeCounts({ projects: 0, tasks: 0, notes: 0, decisions: 0, links: 0, attachments: 0 }), "nothing");
    assert.equal(isEmptyWorkspace(p.counts), false);
    const src = read("src/lib/backup-preview.ts");
    assert.ok(src.includes('import { BackupValidationError, validateBackup, type WorkspaceSnapshot } from "./backup";'));
  });

  test("dialog: replace needs an explicit acknowledgement, names what's lost, explains attachments, reloads after", () => {
    const d = read("src/components/BackupDialog.tsx");
    assert.match(d, /role="dialog"\s+aria-modal="true"/);
    assert.ok(d.includes("This replaces your entire workspace."));
    assert.ok(d.includes("disabled={!gate.ok}"), "counted, current epoch, and (for replace) acknowledged");
    assert.ok(d.includes("api.restoreBackup(ready.text, replacing, countedEpoch)"));
    assert.ok(d.includes("onRestored(); // the workspace reloads under its new epoch"));
    assert.match(d, /restored only\s+if its file is still in this server’s attachments folder/);
    // Size is checked before reading inside readBackupFile (tested in the pass-1 block below).
    assert.ok(d.includes("await readBackupFile(f, limit ?? 100 * 1024 * 1024)"));
    const rb = read("src/lib/backup-preview.ts");
    assert.ok(rb.indexOf("checkBackupSize(file.name, file.size, maxBytes)") < rb.indexOf("await file.text()"));
    const ws = read("src/components/Workspace.tsx");
    assert.ok(ws.includes('{ id: "backup-restore", label: "Backup & restore…"'));
    assert.ok(ws.includes("{backup && <BackupDialog onClose={() => setBackup(false)} onRestored={() => void loadProjects()} />}"));
    assert.ok(ws.includes("palette || bundle || backup || help) return;"), "workspace shortcuts pause while it's open");
  });

  test("GET /api/v1/backup/limits reports the restore cap and format", async () => {
    const { GET } = await import("../src/app/api/v1/backup/limits/route.ts");
    // A temp workspace and no access gate: never the developer's ~/.friday-data or their env.
    const iso = await isolateWorkspace();
    const prev = process.env.FRIDAY_MAX_BACKUP_MB;
    process.env.FRIDAY_MAX_BACKUP_MB = "3";
    try {
      const res = await (GET as unknown as (r: Request) => Promise<Response>)(new Request("http://127.0.0.1/api/v1/backup/limits"));
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).data, { maxBytes: 3 * 1024 * 1024, format: "friday-backup", version: 1 });
    } finally {
      if (prev === undefined) delete process.env.FRIDAY_MAX_BACKUP_MB;
      else process.env.FRIDAY_MAX_BACKUP_MB = prev;
      await iso.restore();
    }
  });
});

describe("M5 pass 1 · P1: restore never traps the dialog; replace warns about attachment files", () => {
  const base = () => ({
    format: "friday-backup",
    version: 1,
    exportedAt: "2026-12-01T10:00:00.000Z",
    app: { name: "friday", version: "0.1.0", schemaVersion: 3 } as unknown,
    projects: [],
    tasks: [],
    notes: [],
    decisions: [],
    links: [],
    attachments: [],
  });

  for (const [what, app] of [
    ["missing app", undefined],
    ["null app", null],
    ["object-valued app.version", { name: "friday", version: { major: 1 }, schemaVersion: 3 }],
    ["numeric app.version", { name: "friday", version: 7, schemaVersion: 3 }],
  ] as const) {
    test(`${what}: previewed without throwing, version shown as unknown (a string)`, async () => {
      const { previewBackup } = await import("../src/lib/backup-preview.ts");
      const snap = base();
      if (app === undefined) delete (snap as { app?: unknown }).app;
      else snap.app = app;
      const p = previewBackup(JSON.stringify(snap));
      assert.ok(p.ok, JSON.stringify(p));
      if (!p.ok) return;
      assert.equal(typeof p.appVersion, "string");
      assert.equal(p.appVersion, "an unknown version");
      assert.equal(typeof p.exportedAt, "string");
    });
  }

  test("readBackupFile never throws: a failing read, an oversized file and junk all come back as recoverable errors", async () => {
    const { readBackupFile } = await import("../src/lib/backup-preview.ts");
    const failing = { name: "b.json", size: 10, text: () => Promise.reject(new Error("NotReadableError")) };
    const r1 = await readBackupFile(failing, 1024);
    assert.equal(r1.ok, false);
    assert.match((r1 as { error: string }).error, /Couldn’t read this file: NotReadableError/);
    let read = false;
    const big = { name: "b.json", size: 4096, text: async () => ((read = true), "{}") };
    assert.equal((await readBackupFile(big, 1024)).ok, false);
    assert.equal(read, false, "an oversized file is never read");
    assert.equal((await readBackupFile({ name: "j", size: 3, text: async () => "{x" }, 1024)).ok, false);
    const good = await readBackupFile({ name: "g.json", size: 10, text: async () => JSON.stringify(base()) }, 1024 * 1024);
    assert.ok(good.ok && good.text, "a valid file carries its text for the restore");
  });

  test("BackupDialog.choose: try/catch/finally always leaves the reading state", () => {
    const d = read("src/components/BackupDialog.tsx");
    const choose = d.slice(d.indexOf("async function choose("), d.indexOf("const replacing ="));
    assert.ok(choose.indexOf('setStep({ t: "reading"') < choose.indexOf("try {"));
    assert.match(choose, /try \{[\s\S]*await readBackupFile\(f,[\s\S]*\} catch \(e\) \{[\s\S]*\} finally \{\s*\/\/[^\n]*\n\s*setStep\(next\);/);
    assert.ok(!choose.includes("await f.text()"), "the read happens inside readBackupFile (never throws)");
  });

  test("replace confirmation says attachment files are permanently deleted and to copy the attachments folder first", () => {
    const d = read("src/components/BackupDialog.tsx");
    const replace = d.slice(d.indexOf("{replacing ? ("), d.indexOf("I understand everything"));
    assert.ok(replace.includes("Attachment files are permanently deleted from disk."));
    assert.ok(replace.includes("JSON backups don’t contain file contents"));
    assert.match(replace, /Copy your[\s\S]*FRIDAY_DATA_DIR\/attachments[\s\S]*folder somewhere safe before replacing/);
    assert.ok(d.includes("including attachment files, will be replaced"), "the acknowledgement names them too");
    assert.match(read("docs/API.md"), /Replace permanently deletes attachment files/);
  });
});

describe("M5 pass 2 · P1: a restore confirmation is only for the workspace that was counted", () => {
  test("restoreGate: counting, a changed epoch, or a missing acknowledgement all block; else ok", async () => {
    const { restoreGate } = await import("../src/lib/restore-guard.ts");
    const ok = { replacing: true, understood: true, countedEpoch: "4", currentEpoch: "4", counting: false, counted: true };
    assert.deepEqual(restoreGate(ok), { ok: true });
    assert.deepEqual(restoreGate({ ...ok, counting: true }), { ok: false, reason: "counting" });
    assert.deepEqual(restoreGate({ ...ok, counted: false }), { ok: false, reason: "counting" });
    assert.deepEqual(restoreGate({ ...ok, currentEpoch: "5" }), { ok: false, reason: "changed" }, "another import since counting");
    assert.deepEqual(restoreGate({ ...ok, countedEpoch: null }), { ok: false, reason: "changed" }, "voided, recount pending");
    assert.deepEqual(restoreGate({ ...ok, understood: false }), { ok: false, reason: "unconfirmed" });
    assert.deepEqual(restoreGate({ ...ok, replacing: false, understood: false }), { ok: true }, "an empty workspace needs no acknowledgement");
  });

  test("api.restoreBackup sends the COUNTED epoch as x-friday-epoch, not the latest one seen", async () => {
    const { api, workspaceEpoch } = await import("../src/lib/client.ts");
    const realFetch = globalThis.fetch;
    const sent: Record<string, string>[] = [];
    let epoch = "7";
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      sent.push({ ...(init.headers as Record<string, string>) });
      return new Response(JSON.stringify({ data: { mode: "replace", imported: {}, skippedAttachments: [] } }), {
        status: 201,
        headers: { "x-friday-epoch": epoch },
      });
    }) as typeof fetch;
    try {
      await api.restoreBackup("{}", true, "7"); // the first response sets the epoch this tab has seen
      assert.equal(workspaceEpoch.current, "7");
      epoch = "9";
      await api.restoreBackup("{}", true, "7");
      assert.equal(sent[1]["x-friday-epoch"], "7", "for the counted workspace");
      assert.equal(workspaceEpoch.current, "9");
      await api.restoreBackup("{}", true, "7");
      assert.equal(sent[2]["x-friday-epoch"], "7", "even after this tab has seen a newer epoch");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("server: a replace sent for an older epoch is refused (409) and changes nothing", async () => {
    const env = { FRIDAY_ACCESS_TOKEN: process.env.FRIDAY_ACCESS_TOKEN, FRIDAY_LAN_ENV_FILE: process.env.FRIDAY_LAN_ENV_FILE, FRIDAY_AUTH_LOOPBACK: process.env.FRIDAY_AUTH_LOOPBACK };
    delete process.env.FRIDAY_ACCESS_TOKEN;
    delete process.env.FRIDAY_LAN_ENV_FILE;
    delete process.env.FRIDAY_AUTH_LOOPBACK;
    const { resetAccessConfigForTests } = await import("../src/lib/auth.ts");
    resetAccessConfigForTests();
    const g = globalThis as { __fridayStorage?: unknown };
    const saved = g.__fridayStorage;
    const t = tempStore();
    g.__fridayStorage = t.store;
    try {
      const { GET, POST } = await import("../src/app/api/v1/backup/route.ts");
      const call = (method: "GET" | "POST", url: string, init: RequestInit = {}) =>
        ((method === "GET" ? GET : POST) as unknown as (r: Request) => Promise<Response>)(new Request(`http://127.0.0.1/api/v1/backup${url}`, { method, ...init }));
      await t.store.createProject({ name: "Counted" });
      const first = await call("GET", "");
      const counted = first.headers.get("x-friday-epoch")!;
      const snap = await first.text();
      // Another tab restores in the meantime (the dialog's confirmation was for `counted`).
      const other = await call("POST", "?mode=replace", { body: snap, headers: { "content-type": "application/json", "x-friday-epoch": counted } });
      assert.equal(other.status, 201, await other.clone().text());
      await t.store.createProject({ name: "Created after the other restore" });
      const late = await call("POST", "?mode=replace", { body: snap, headers: { "content-type": "application/json", "x-friday-epoch": counted } });
      assert.equal(late.status, 409, "the stale confirmation can't wipe the newer workspace");
      assert.ok(Number(late.headers.get("x-friday-epoch")) > Number(counted));
      const names = (await t.store.listProjects()).map((p) => p.name).sort();
      assert.deepEqual(names, ["Counted", "Created after the other restore"], "nothing was replaced");
    } finally {
      g.__fridayStorage = saved;
      t.cleanup();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      resetAccessConfigForTests();
    }
  });

  test("dialog: an epoch change unchecks the confirmation, re-counts, and says so; restore re-checks then sends countedEpoch", () => {
    const d = read("src/components/BackupDialog.tsx");
    const sub = d.slice(d.indexOf("workspaceEpoch.subscribe("), d.indexOf("return () => {", d.indexOf("workspaceEpoch.subscribe(")));
    assert.ok(sub.includes("setUnderstood(false);") && sub.includes("setCountedEpoch(null);") && sub.includes("void recount();"));
    assert.ok(sub.includes("if (!ownRestore.current) setChanged(true);"), "someone else's change is announced");
    assert.ok(d.includes("setCountedEpoch(workspaceEpoch.current);"), "counts are tied to the epoch they were read under");
    assert.ok(d.includes("if (workspaceEpoch.generation !== gen) continue;"), "a count that straddles a change is redone");
    // M6: busy moved above (the focus trap needs it first); restore() now ends at the render-time gate.
    const restore = d.slice(d.indexOf("async function restore()"), d.indexOf("\n  const gate = restoreGate({ replacing"));
    const gateAt = restore.indexOf("const gate = restoreGate({");
    const sendAt = restore.indexOf("await api.restoreBackup(ready.text, replacing, countedEpoch)");
    assert.ok(gateAt > 0 && sendAt > gateAt, "re-checked right before sending, with the counted epoch");
    assert.ok(restore.slice(gateAt, sendAt).includes('if (gate.reason === "changed")'));
    assert.match(restore.slice(sendAt), /setStep\(\{ t: "done", report \}\);\s*setUnderstood\(false\);/, "post-restore: confirmation reset");
    assert.match(restore, /e\.status === 409 && workspaceEpoch\.current !== countedEpoch\)[\s\S]*setUnderstood\(false\);[\s\S]*setChanged\(true\);[\s\S]*setStep\(ready\);[\s\S]*void recount\(\);/);
    assert.ok(d.includes("{WORKSPACE_CHANGED_MESSAGE}"));
  });
});

describe("M5 pass 3 · P1: nothing from the old count can be confirmed while a recount runs", () => {
  test("recount clears the counts, epoch and confirmation first; the checkbox is disabled while counting; the tick is cleared again on arrival", () => {
    const d = read("src/components/BackupDialog.tsx");
    const recount = d.slice(d.indexOf("const recount = useCallback("), d.indexOf("useEffect(() => {", d.indexOf("const recount = useCallback(")));
    assert.match(recount, /setCounting\(true\);\s*setCurrent\(null\);\s*setCountedEpoch\(null\);\s*setUnderstood\(false\);\s*for \(let attempt/, "cleared before any request");
    const arrive = recount.slice(recount.indexOf("if (workspaceEpoch.generation !== gen) continue;"));
    assert.ok(arrive.indexOf("setUnderstood(false);") < arrive.indexOf("setCurrent(countsOf("), "a tick given during the count is dropped");
    assert.match(d, /type="checkbox"[\s\S]{0,80}checked=\{understood\}\s*disabled=\{counting\}/);
    assert.ok(d.includes("Counting this workspace before you can restore…"), "no stale counts shown meanwhile");
    // `replacing` is derived from `current`: with it cleared the replace panel (and its checkbox)
    // isn't rendered at all until the new counts arrive.
    assert.ok(d.includes("const replacing = current !== null && !isEmptyWorkspace(current);"));
  });
});
