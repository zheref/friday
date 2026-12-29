// M8 — the corporate skill in the app: GET /api/v1/skill serves the repo's file, and the dialog
// shows, copies and downloads it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TASK_STATUSES } from "../src/lib/task-status.mjs";
import { isolateWorkspace } from "./helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
const FILE = read("skills/friday-corporate/SKILL.md");

describe("GET /api/v1/skill", () => {
  let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
  before(async () => void (iso = await isolateWorkspace()));
  after(() => iso.restore());
  const get = async (query = "", headers: Record<string, string> = {}) => {
    const { GET } = await import("../src/app/api/v1/skill/route.ts");
    return (GET as unknown as (r: Request, c: unknown) => Promise<Response>)(new Request(`http://127.0.0.1/api/v1/skill${query}`, { headers }), { params: Promise.resolve({}) });
  };

  test("the exact file, inline or as SKILL.md", async () => {
    let res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(res.headers.get("content-disposition"), null);
    assert.ok((await res.text()) === FILE);
    res = await get("?download=1");
    assert.equal(res.headers.get("content-disposition"), 'attachment; filename="SKILL.md"');
    assert.ok((await res.text()) === FILE);
  });

  test("read at request time, from the app's folder; a missing file is a 404", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-app-"));
    process.env.FRIDAY_APP_ROOT = root;
    try {
      assert.equal((await get()).status, 404);
      fs.mkdirSync(path.join(root, "skills/friday-corporate"), { recursive: true });
      for (const text of ["one", "two"]) {
        fs.writeFileSync(path.join(root, "skills/friday-corporate/SKILL.md"), text);
        assert.equal(await (await get()).text(), text);
      }
    } finally {
      delete process.env.FRIDAY_APP_ROOT;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("behind the access gate like every other route", async () => {
    const { resetAccessConfigForTests } = await import("../src/lib/auth.ts");
    process.env.FRIDAY_ACCESS_TOKEN = "test-token-0123456789";
    resetAccessConfigForTests();
    try {
      assert.equal((await get()).status, 401);
      assert.equal((await get("", { authorization: "Bearer test-token-0123456789" })).status, 200);
    } finally {
      delete process.env.FRIDAY_ACCESS_TOKEN;
      resetAccessConfigForTests();
    }
  });

  test("shipped with the build, and found whatever directory the server starts in", () => {
    assert.match(read("next.config.ts"), /outputFileTracingIncludes: \{ "\/api\/v1\/skill": \["\.\/skills\/friday-corporate\/SKILL\.md", "\.\/skills\/friday-alfred\/SKILL\.md"\] \}/);
    assert.ok(read("scripts/serve.mjs").includes("process.env.FRIDAY_APP_ROOT = root;"));
  });

  test("friday skill prints it, or writes it with --out", async () => {
    const server = http.createServer(async (req, res) => {
      const r = await get(new URL(req.url!, "http://x").search);
      res.writeHead(r.status, Object.fromEntries(r.headers)).end(await r.text());
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const out = path.join(iso.t.dir, "SKILL.md");
    const cli = (...args: string[]) =>
      new Promise<string>((ok, no) =>
        execFile(process.execPath, [path.join(ROOT, "bin/friday.mjs"), "skill", ...args, "--url", `http://127.0.0.1:${(server.address() as AddressInfo).port}`], (e, stdout) => (e ? no(e) : ok(stdout))),
      );
    try {
      assert.ok((await cli()) === FILE);
      await cli("--out", out);
      assert.ok(fs.readFileSync(out, "utf8") === FILE);
    } finally {
      server.close();
    }
  });
});

describe("the UI", () => {
  test("Agent skill: in the sidebar and the command palette; shortcuts pause while it's open", () => {
    const ws = read("src/components/Workspace.tsx");
    const nav = ws.slice(ws.indexOf('aria-label="Views"'), ws.indexOf('aria-label="Projects"'));
    assert.match(nav, /onClick=\{\(\) => setSkill\(true\)\}[\s\S]*?<Glyph icon=\{Bot\}[\s\S]*?Agent skill/);
    assert.ok(ws.includes('{ id: "agent-skill", label: "Agent skill'));
    assert.ok(ws.includes("skill || palette || bundle || backup || help) return;"));
  });

  test("the dialog traps focus, scrolls inside itself, and copies through the fallback-aware helper", async () => {
    const src = read("src/components/SkillDialog.tsx");
    for (const s of ["useFocusTrap(dialog, onClose)", "back?.focus?.()", "await copyText(text)", 'if (e.key === "Escape") onClose()']) assert.ok(src.includes(s), s);
    const { SkillDialog } = await import("../src/components/SkillDialog.tsx");
    const html = renderToStaticMarkup(createElement(SkillDialog, { onClose: () => {} }));
    assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="skill-title"/);
    assert.match(html, /<pre[^>]*class="[^"]*overflow-auto[^"]*whitespace-pre-wrap[^"]*font-mono/);
    assert.match(html, /<button class="btn" disabled="">[\s\S]*?Download<\/button>/, "nothing to save until it has loaded");
    assert.doesNotMatch(html, /<a [^>]*(download|\/api\/v1\/skill)/, "no link that saves a response nobody checked");
  });

  test("the board: six columns with a minimum width, scrolling sideways", async () => {
    const { Board } = await import("../src/components/Board.tsx");
    const html = renderToStaticMarkup(createElement(Board, { tasks: [], onMove: () => {}, onOpen: () => {} }));
    assert.deepEqual([...html.matchAll(/data-column="(\w+)"/g)].map((m) => m[1]), [...TASK_STATUSES]);
    assert.match(html, /auto-cols-\[minmax\(13rem,1fr\)\][^"]*overflow-x-auto/);
  });

  test("both skills and the API reference list the six statuses", () => {
    for (const f of ["skills/friday/SKILL.md", "skills/friday-corporate/SKILL.md", "skills/friday-alfred/SKILL.md", "docs/API.md"]) for (const s of TASK_STATUSES) assert.ok(read(f).includes(`\`${s}\``), `${f}: ${s}`);
  });
});
