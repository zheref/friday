// M7 — the API: id-or-codename everywhere, tickets, history, the denylist guard, exports, HTTPS.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { isHttps } from "../src/lib/auth.ts";
import { DENYLIST_MESSAGE, denylistPath, parseDenylist } from "../src/lib/denylist.ts";
import { taskToMarkdown } from "../src/lib/markdown.ts";
import type { Project, Task, TaskHistoryEntry } from "../src/lib/storage/types.ts";
import { isTicketUrl, parseTicketReference } from "../src/lib/tickets.ts";
import { DEFAULT_TLS_PORT, loadTlsConfig } from "../scripts/lib/tls-config.mjs";
import { isolateWorkspace } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = new URL("../src/app/api/v1/", import.meta.url);

/** Call the real route handler for `path` ("tasks/[id]/history", with its params). */
async function call(method: string, route: string, opts: { params?: Record<string, string>; query?: string; body?: unknown } = {}) {
  const mod = (await import(new URL(`${route}/route.ts`, API).href)) as Record<string, Handler>;
  const form = opts.body instanceof FormData;
  const req = new Request(`http://127.0.0.1/api/v1/x${opts.query ?? ""}`, {
    method,
    ...(opts.body === undefined ? {} : form ? { body: opts.body as FormData } : { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } }),
  });
  const res = await mod[method](req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(text);
  } catch {
    /* Markdown */
  }
  return { status: res.status, text, json, data: json?.data, message: json?.error?.message as string | undefined };
}

let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
before(async () => void (iso = await isolateWorkspace()));
after(() => iso.restore());

let p: Project;
let q: Project;
let task: Task;
beforeEach(async () => {
  for (const x of await iso.t.store.listProjects()) await iso.t.store.deleteProject(x.id);
  p = await iso.t.store.createProject({ name: "Atlas" });
  q = await iso.t.store.createProject({ name: "Borealis" });
  task = await iso.t.store.createTask({ projectId: p.id, title: "Wire it" });
});

describe("codenames in the API", () => {
  test("create: derived, explicit, 400 malformed, 409 taken", async () => {
    assert.equal((await call("POST", "projects", { body: { name: "Atlas" } })).data.codename, "atlas-2");
    assert.equal((await call("POST", "projects", { body: { name: "X", codename: "cobalt" } })).data.codename, "cobalt");
    assert.equal((await call("POST", "projects", { body: { name: "X", codename: "cobalt" } })).status, 409);
    for (const codename of ["Cobalt", "a_b", "", null, 7]) assert.equal((await call("POST", "projects", { body: { name: "X", codename } })).status, 400, String(codename));
  });

  test("GET / PATCH / DELETE / export of a project by id and by codename", async () => {
    for (const id of [p.id, "atlas"]) {
      assert.equal((await call("GET", "projects/[id]", { params: { id } })).data.id, p.id);
      assert.equal((await call("GET", "projects/[id]", { params: { id }, query: "?include=context" })).data.tasks.length, 1);
      assert.match((await call("GET", "projects/[id]/export", { params: { id } })).text, /# Project: Atlas[\s\S]*\*\*Codename:\*\* `atlas`/);
    }
    assert.equal((await call("PATCH", "projects/[id]", { params: { id: "atlas" }, body: { codename: "borealis" } })).status, 409);
    assert.equal((await call("PATCH", "projects/[id]", { params: { id: "atlas" }, body: { codename: "northstar" } })).data.id, p.id);
    assert.equal((await call("GET", "projects/[id]", { params: { id: "atlas" } })).status, 404);
    assert.deepEqual((await call("DELETE", "projects/[id]", { params: { id: "northstar" } })).data, { id: p.id, deleted: true });
  });

  test("projectId in bodies and queries: tasks, notes, decisions, links, attachments, search, export", async () => {
    const t2 = await call("POST", "tasks", { body: { projectId: "borealis", title: "Two" } });
    assert.equal(t2.data.projectId, q.id);
    assert.equal((await call("PATCH", "tasks/[id]", { params: { id: t2.data.id }, body: { projectId: "atlas" } })).data.projectId, p.id);
    for (const r of ["notes", "decisions"]) assert.equal((await call("POST", r, { body: { projectId: "atlas", title: "N" } })).data.projectId, p.id, r);
    const link = await call("POST", "links", { body: { fromProjectId: "atlas", toProjectId: q.id } });
    assert.deepEqual([link.data.fromProjectId, link.data.toProjectId], [p.id, q.id]);
    const fd = new FormData();
    fd.set("file", new File(["x"], "a.txt"));
    fd.set("projectId", "atlas");
    assert.equal((await call("POST", "attachments", { body: fd })).data.projectId, p.id);

    for (const [r, n] of [["tasks", 2], ["notes", 1], ["decisions", 1], ["links", 1], ["attachments", 1]] as const) {
      assert.equal((await call("GET", r, { query: "?projectId=atlas" })).data.length, n, r);
    }
    assert.equal((await call("GET", "search", { query: "?q=wire&projectId=atlas" })).data[0].id, task.id);
    const both = await call("GET", "export", { query: `?projectIds=borealis,atlas,${p.id}&format=json` });
    assert.deepEqual(both.data.projectIds, [q.id, p.id], "in order, each once");
    assert.deepEqual((await call("GET", "export", { query: "?projectId=atlas&format=json" })).data.projectIds, [p.id]);
  });

  test("an unknown codename is an error, never an empty list", async () => {
    assert.equal((await call("GET", "tasks", { query: "?projectId=atals" })).status, 400);
    assert.equal((await call("POST", "tasks", { body: { projectId: "atals", title: "x" } })).status, 400);
    assert.equal((await call("GET", "export", { query: "?projectIds=atals" })).status, 404);
    assert.equal((await call("GET", "projects/[id]", { params: { id: "../etc" } })).status, 404);
  });
});

describe("ticket references", () => {
  test("every supported form", () => {
    const cases: [string, string, string, string | null][] = [
      ["ABC-123", "jira", "ABC-123", null],
      ["  abc-123 ", "jira", "ABC-123", null],
      ["https://jira.example.com/browse/ABC-123", "jira", "ABC-123", "https://jira.example.com/browse/ABC-123"],
      ["https://example.com/jira/browse/ABC-123?focusedId=9#c", "jira", "ABC-123", "https://example.com/jira/browse/ABC-123"],
      ["owner/repo#45", "github", "owner/repo#45", "https://github.com/owner/repo/issues/45"],
      ["https://github.com/owner/re.po/issues/45", "github", "owner/re.po#45", "https://github.com/owner/re.po/issues/45"],
      ["https://github.com/owner/repo/pull/45/files?x=1", "github", "owner/repo#45", "https://github.com/owner/repo/pull/45"],
    ];
    for (const [input, provider, key, url] of cases) assert.deepEqual(parseTicketReference(input), { provider, key, url }, input);
  });
  test("anything else is null", () => {
    for (const bad of ["", "ABC", "ABC-0", "123-4", "owner/repo", "owner#4", "https://github.com/owner/repo", "https://example.com/x", "https://github.com.evil.test/o/r/issues/1",
      "javascript:alert(1)//browse/ABC-1", "https://user:pw@jira.example.com/browse/ABC-1", "x".repeat(5000)]) assert.equal(parseTicketReference(bad), null, bad.slice(0, 60));
    assert.ok(!isTicketUrl("javascript:alert(1)") && !isTicketUrl("https://x.test/a b") && isTicketUrl("http://jira.example.com/browse/A-1"));
  });
});

describe("tickets API", () => {
  const at = () => ({ params: { id: task.id } });
  test("add by input or explicitly, list, hydrate, 409, delete", async () => {
    const a = await call("POST", "tasks/[id]/tickets", { ...at(), body: { input: "https://jira.example.com/browse/ABC-1", title: " One " } });
    assert.equal(a.status, 201);
    assert.deepEqual([a.data.provider, a.data.key, a.data.title, a.data.taskId], ["jira", "ABC-1", "One", task.id]);
    const b = await call("POST", "tasks/[id]/tickets", { ...at(), body: { provider: "jira", key: "ABC-2", url: "https://jira.example.com/x/2" } });
    assert.equal(b.data.url, "https://jira.example.com/x/2");
    assert.equal((await call("POST", "tasks/[id]/tickets", { ...at(), body: { input: "abc-1" } })).status, 409);
    assert.equal((await call("GET", "tasks/[id]/tickets", at())).data.length, 2);
    assert.equal((await call("GET", "tasks/[id]", at())).data.tickets.length, 2);
    const del = { params: { id: task.id, ticketId: a.data.id } };
    assert.deepEqual((await call("DELETE", "tasks/[id]/tickets/[ticketId]", del)).data, { id: a.data.id, deleted: true });
    assert.equal((await call("DELETE", "tasks/[id]/tickets/[ticketId]", del)).status, 404);
  });
  test("bad requests", async () => {
    const bad = [{}, { input: "nope" }, { input: "ABC-1", provider: "jira" }, { key: "ABC-1" }, { provider: "gitlab", key: "ABC-1" }, { provider: "github", key: "ABC-1" },
      { provider: "jira", key: "ABC-1", url: "javascript:alert(1)" }, { input: "ABC-1", foo: 1 }];
    for (const body of bad) assert.equal((await call("POST", "tasks/[id]/tickets", { ...at(), body })).status, 400, JSON.stringify(body));
    for (const id of ["tsk_missing1", "nope"]) {
      assert.equal((await call("GET", "tasks/[id]/tickets", { params: { id } })).status, 404);
      assert.equal((await call("POST", "tasks/[id]/tickets", { params: { id }, body: { input: "ABC-1" } })).status, 404);
    }
  });
});

describe("history API", () => {
  test("add, list with filters, edit, soft delete, events", async () => {
    const at = { params: { id: task.id } };
    const c = await call("POST", "tasks/[id]/history", { ...at, body: { body: "hello" } });
    assert.deepEqual([c.status, c.data.kind], [201, "comment"]);
    await call("POST", "tasks/[id]/history", { ...at, body: { kind: "blocker", body: "stuck" } });
    await call("PATCH", "tasks/[id]", { ...at, body: { status: "reviewing" } });
    const list = async (query = "") => (await call("GET", "tasks/[id]/history", { ...at, query })).data as TaskHistoryEntry[];
    assert.deepEqual((await list()).map((h) => h.kind), ["event", "blocker", "comment"]);
    assert.deepEqual((await list("?kind=blocker,comment&limit=1")).map((h) => h.kind), ["blocker"]);
    for (const query of ["?limit=0", "?limit=x", "?limit=501", "?kind=rant"]) assert.equal((await call("GET", "tasks/[id]/history", { ...at, query })).status, 400, query);

    const on = (entryId: string) => ({ params: { id: task.id, entryId } });
    const event = (await list("?kind=event"))[0];
    assert.equal((await call("PATCH", "tasks/[id]/history/[entryId]", { ...on(event.id), body: { body: "x" } })).status, 400);
    assert.equal((await call("DELETE", "tasks/[id]/history/[entryId]", on(event.id))).status, 400);
    assert.equal((await call("PATCH", "tasks/[id]/history/[entryId]", { ...on(c.data.id), body: { kind: "note", body: "hi" } })).data.body, "hi");
    assert.equal((await call("PATCH", "tasks/[id]/history/[entryId]", { ...on(c.data.id), body: { kind: "event" } })).status, 400);
    assert.equal((await call("DELETE", "tasks/[id]/history/[entryId]", on(c.data.id))).data.deleted, true);
    assert.equal((await call("PATCH", "tasks/[id]/history/[entryId]", { ...on(c.data.id), body: { body: "x" } })).status, 404);
    assert.equal((await list()).length, 2);
    assert.equal((await list("?includeDeleted=1")).length, 3);
  });
  test("bad entries", async () => {
    for (const body of [{}, { body: "  " }, { body: "x", kind: "event" }, { body: "x".repeat(20_001) }]) {
      assert.equal((await call("POST", "tasks/[id]/history", { params: { id: task.id }, body })).status, 400);
    }
    assert.equal((await call("POST", "tasks/[id]/history", { params: { id: "tsk_missing1" }, body: { body: "x" } })).status, 404);
  });
});

describe("task export", () => {
  test("Ticket line and Catch up, end to end", async () => {
    await iso.t.store.addTicket(task.id, { provider: "jira", key: "ABC-1" });
    await iso.t.store.addTicket(task.id, { provider: "github", key: "o/r#2", url: "https://github.com/o/r/issues/2", title: "Two" });
    await iso.t.store.addHistory(task.id, { kind: "blocker", body: "stuck" });
    const md = (await call("GET", "tasks/[id]/export", { params: { id: task.id } })).text;
    const line = "- **Ticket:** ABC-1 (jira), [o/r#2](https://github.com/o/r/issues/2) (github) — Two";
    assert.ok(md.split("\n").slice(0, 5).includes(line), md);
    assert.match(md, /## Catch up\n\n\*\*Blockers\*\*\n\n- \*\*.* UTC · Blocker:\*\* stuck\n/);
    assert.ok((await call("GET", "projects/[id]/export", { params: { id: "atlas" } })).text.includes(line), "project export task headers too");
  });
  test("nothing extra without tickets or history; 10 latest, deleted left out, blockers first, bodies stay in their item", () => {
    const plain = taskToMarkdown(task, p);
    assert.ok(!plain.includes("Ticket:") && !plain.includes("Catch up"));
    const entry = (n: number, over: Partial<TaskHistoryEntry> = {}): TaskHistoryEntry => {
      const ts = `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`;
      return { id: `hst_${1000 + n}`, taskId: task.id, kind: "comment", body: `entry-${n}.`, createdAt: ts, updatedAt: ts, deletedAt: null, ...over };
    };
    const history = [entry(1, { kind: "blocker" }), ...Array.from({ length: 12 }, (_, i) => entry(i + 2)), entry(20, { deletedAt: "2026-12-02T00:00:00.000Z" }), entry(21, { body: "# Big\nline two" })];
    const md = taskToMarkdown(task, p, [], history);
    const [blockers, latest] = md.slice(md.indexOf("## Catch up"), md.indexOf("## Description")).split("**Latest activity**");
    assert.match(blockers, /entry-1\./);
    assert.equal(latest.match(/^- /gm)!.length, 10);
    assert.ok(!md.includes("entry-20.") && !latest.includes("entry-1."));
    assert.ok(latest.indexOf("Big") < latest.indexOf("entry-13."), "newest first");
    assert.ok(latest.includes("### Big\n  line two"));
    assert.equal(md, taskToMarkdown(task, p, [], [...history].reverse()), "deterministic");
  });
});

describe("privacy denylist", () => {
  const file = () => path.join(iso.t.dir, "deny.txt");
  async function withList(text: string | null, fn: () => Promise<void>) {
    const saved = process.env.FRIDAY_DENYLIST_FILE;
    process.env.FRIDAY_DENYLIST_FILE = file();
    if (text === null) fs.rmSync(file(), { force: true });
    else fs.writeFileSync(file(), text);
    try {
      await fn();
    } finally {
      process.env.FRIDAY_DENYLIST_FILE = saved;
      fs.rmSync(file(), { recursive: true, force: true });
    }
  }
  const blocked = (r: Awaited<ReturnType<typeof call>>, why: string) => {
    assert.equal(r.status, 422, `${why}: ${r.text}`);
    assert.equal(r.message, DENYLIST_MESSAGE);
    assert.doesNotMatch(r.text, /zorblatt/i, "never echoes the term");
  };

  test("the path, and the file format", () => {
    assert.match(denylistPath({}), /[/\\]\.config[/\\]friday[/\\]denylist\.txt$/);
    assert.equal(denylistPath({ FRIDAY_DENYLIST_FILE: "/x/y.txt" }), "/x/y.txt");
    assert.deepEqual(parseDenylist("\uFEFF# c\n\n  Zorblatt \r\nzorblatt\n #x\nTwo Words"), ["zorblatt", "two words"]);
  });

  test("every kind of write is checked, at any depth, whatever the case", () =>
    withList("# names\nZorblatt\n", async () => {
      const before = JSON.stringify(await iso.t.store.exportWorkspace("t").then((s) => ({ ...s, exportedAt: "" })));
      blocked(await call("POST", "projects", { body: { name: "The ZORBLATT site" } }), "name");
      blocked(await call("POST", "projects", { body: { name: "x", metadata: { a: { b: ["zorblatt"] } } } }), "metadata value");
      blocked(await call("PATCH", "projects/[id]", { params: { id: "atlas" }, body: { metadata: { "zorblatt-id": 1 } } }), "metadata key");
      blocked(await call("PATCH", "projects/[id]", { params: { id: "atlas" }, body: { codename: "zorblatt" } }), "codename");
      blocked(await call("POST", "tasks", { body: { projectId: "atlas", title: "x", assignees: ["person:Zorblatt PM"] } }), "assignee");
      blocked(await call("PATCH", "tasks/[id]", { params: { id: task.id }, body: { body: "see Zor\u0001blatt" } }), "control characters are stripped on store");
      blocked(await call("POST", "notes", { body: { projectId: "atlas", title: "x", body: "Zorblatt" } }), "note");
      blocked(await call("POST", "decisions", { body: { projectId: "atlas", title: "x", context: "Zorblatt" } }), "decision");
      blocked(await call("POST", "links", { body: { fromProjectId: "atlas", toProjectId: "borealis", note: "Zorblatt" } }), "link");
      blocked(await call("POST", "tasks/[id]/tickets", { params: { id: task.id }, body: { input: "https://jira.zorblatt.test/browse/A-1", title: "Zorblatt login" } }), "ticket title");
      blocked(await call("POST", "tasks/[id]/history", { params: { id: task.id }, body: { body: "Zorblatt" } }), "history");
      const fd = new FormData();
      fd.set("file", new File(["x"], "zorblatt.txt"));
      fd.set("projectId", "atlas");
      blocked(await call("POST", "attachments", { body: fd }), "filename");
      const snap = JSON.parse(before);
      snap.projects[0].description = "Zorblatt";
      blocked(await call("POST", "backup", { query: "?mode=replace", body: snap }), "restore");
      const now = JSON.stringify(await iso.t.store.exportWorkspace("t").then((s) => ({ ...s, exportedAt: "" })));
      assert.equal(now, before, "nothing was stored");
      assert.equal((await call("POST", "notes", { body: { projectId: "atlas", title: "fine" } })).status, 201);
    }));

  test("missing or empty: no check; an edited file applies at the next write", () =>
    withList(null, async () => {
      const write = async () => (await call("POST", "notes", { body: { projectId: "atlas", title: "Zorblatt" } })).status;
      assert.equal(await write(), 201);
      fs.writeFileSync(file(), "\n# nothing\n");
      assert.equal(await write(), 201);
      fs.writeFileSync(file(), "zorblatt\n");
      assert.equal(await write(), 422);
      fs.rmSync(file());
      assert.equal(await write(), 201);
    }));

  test("a list that exists but can't be read refuses writes instead of dropping the protection", () =>
    withList(null, async () => {
      fs.mkdirSync(file());
      const log = console.error;
      console.error = () => {};
      try {
        assert.equal((await call("POST", "notes", { body: { projectId: "atlas", title: "x" } })).status, 503);
        assert.equal((await call("GET", "notes")).status, 200, "reads go on");
      } finally {
        console.error = log;
      }
    }));
});

describe("HTTPS", () => {
  const files: Record<string, string> = { "/c.pem": "CERT", "/k.pem": "KEY", "/lan.env": "FRIDAY_TLS_CERT=/c.pem\nFRIDAY_TLS_KEY=/k.pem\nFRIDAY_TLS_PORT=4443\n" };
  const read = (f: string) => {
    if (!(f in files)) throw Object.assign(new Error("x"), { code: "ENOENT" });
    return files[f];
  };
  test("off by default; from env; from the LAN env file; env wins", () => {
    assert.equal(loadTlsConfig({}, read), null);
    assert.equal(loadTlsConfig({ FRIDAY_TLS_PORT: "1" }, read), null);
    assert.equal(DEFAULT_TLS_PORT, 3131);
    assert.deepEqual(loadTlsConfig({ FRIDAY_TLS_CERT: "/c.pem", FRIDAY_TLS_KEY: "/k.pem" }, read), { cert: "CERT", key: "KEY", port: 3131 });
    assert.deepEqual(loadTlsConfig({ FRIDAY_LAN_ENV_FILE: "/lan.env" }, read), { cert: "CERT", key: "KEY", port: 4443 });
    assert.equal(loadTlsConfig({ FRIDAY_LAN_ENV_FILE: "/lan.env", FRIDAY_TLS_PORT: "5555" }, read)!.port, 5555);
    assert.equal(loadTlsConfig({ FRIDAY_LAN_ENV_FILE: "/gone.env" }, read), null);
  });
  test("half-configured or unusable: says which setting", () => {
    assert.match(loadTlsConfig({ FRIDAY_TLS_CERT: "/c.pem" }, read)!.error!, /FRIDAY_TLS_KEY is not set/);
    assert.match(loadTlsConfig({ FRIDAY_TLS_CERT: "/no.pem", FRIDAY_TLS_KEY: "/k.pem" }, read)!.error!, /FRIDAY_TLS_CERT could not be read \(ENOENT\)/);
    assert.match(loadTlsConfig({ FRIDAY_TLS_CERT: "/c.pem", FRIDAY_TLS_KEY: "/k.pem", FRIDAY_TLS_PORT: "0" }, read)!.error!, /FRIDAY_TLS_PORT/);
  });
  test("cookies are Secure by the listener's stamp under serve.mjs, by the URL without it", () => {
    const req = (url: string, proto?: string) => new Request(url, { headers: proto ? { "x-forwarded-proto": proto } : {} });
    assert.equal(isHttps(req("http://x.test/", "https"), true), true);
    assert.equal(isHttps(req("https://x.test/", "http"), true), false);
    assert.equal(isHttps(req("http://x.test/", "https"), false), false, "a client's own header counts for nothing");
    assert.equal(isHttps(req("https://x.test/"), false), true);
  });
  test("serve.mjs overwrites all three headers on both listeners", () => {
    const src = fs.readFileSync(new URL("../scripts/serve.mjs", import.meta.url), "utf8");
    for (const s of ['req.headers["x-friday-remote-addr"] = remote;', 'req.headers["x-forwarded-for"] = remote;', 'req.headers["x-forwarded-proto"] = proto;', 'serve("http")', 'serve("https")']) assert.ok(src.includes(s), s);
  });
});

describe("PWA installability", () => {
  test("the manifest and worker have what Chrome requires", async () => {
    const m = (await import("../src/app/manifest.ts")).default();
    assert.ok(m.id && m.name && m.short_name && m.start_url);
    assert.equal(m.display, "standalone");
    for (const sizes of ["192x192", "512x512"]) {
      const icon = m.icons!.find((i) => i.sizes === sizes && i.type === "image/png" && i.purpose === "any");
      assert.ok(icon && fs.existsSync(new URL(`../public${icon.src}`, import.meta.url)), sizes);
    }
    assert.match(fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), /addEventListener\("fetch"/);
  });
});
