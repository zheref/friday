// M4 — attachments: what previews how, safe serving (no XSS through SVG/HTML), bounded text
// previews, upload validation. Pure rules first, then the real routes against a temp store.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import * as contentRoute from "../src/app/api/v1/attachments/[id]/content/route.ts";
import * as limitsRoute from "../src/app/api/v1/attachments/limits/route.ts";
import * as uploadRoute from "../src/app/api/v1/attachments/route.ts";
import {
  contentDisposition,
  normalizeMime,
  pastedFileName,
  previewKind,
  type ServeMode,
  servePolicy,
  TEXT_PREVIEW_BYTES,
  uploadProblem,
  utf8Prefix,
} from "../src/lib/files.ts";
import { isolateWorkspace, type TempStore } from "./helpers.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const call = (h: unknown, url: string, init?: RequestInit, params: Record<string, string> = {}) =>
  (h as Handler)(new Request(`http://127.0.0.1${url}`, init), { params: Promise.resolve(params) });

/** Types a browser would execute if served as themselves. */
const ACTIVE = ["image/svg+xml", "text/html", "text/html; charset=utf-8", "application/xhtml+xml", "text/xml", "application/xml", "text/javascript", "application/javascript"];
const MODES: ServeMode[] = ["view", "download", "text"];

describe("M4 · attachment kinds and serving policy (pure)", () => {
  test("previewKind: raster images inline; SVG/HTML are source text, never images or pages", () => {
    assert.equal(previewKind("image/png", "a.png"), "image");
    assert.equal(previewKind("image/webp", "a.webp"), "image");
    assert.equal(previewKind("image/svg+xml", "logo.svg"), "text");
    assert.equal(previewKind("text/html", "page.html"), "text");
    assert.equal(previewKind("application/pdf", "spec.pdf"), "pdf");
    assert.equal(previewKind("application/octet-stream", "main.ts"), "text", "code by extension");
    assert.equal(previewKind("application/json", "x.json"), "text");
    assert.equal(previewKind("text/markdown", "README.md"), "text");
    assert.equal(previewKind("application/zip", "a.zip"), "none");
    assert.equal(previewKind("image/tiff", "scan.tiff"), "none", "not an inline-safe image type");
  });

  test("no mode ever serves an active type as itself (XSS through uploads)", () => {
    for (const mime of ACTIVE) {
      for (const name of ["x.svg", "x.html", "x.xml", "x.js", "noext"]) {
        for (const mode of MODES) {
          const p = servePolicy(mime, name, mode);
          assert.ok(
            p.contentType === "application/octet-stream" || p.contentType === "text/plain; charset=utf-8",
            `${mime} ${name} ${mode} → ${p.contentType}`,
          );
          if (p.disposition === "inline") assert.match(p.csp, /sandbox/, `${mime} ${mode}: inline text is sandboxed`);
        }
      }
    }
  });

  test("view: images and PDFs inline as themselves, text as text/plain, the rest downloads", () => {
    assert.deepEqual(
      [servePolicy("image/png", "a.png", "view").contentType, servePolicy("image/png", "a.png", "view").disposition],
      ["image/png", "inline"],
    );
    const pdf = servePolicy("application/pdf", "a.pdf", "view");
    assert.equal(pdf.contentType, "application/pdf");
    assert.equal(pdf.disposition, "inline");
    assert.match(pdf.csp, /frame-ancestors 'none'/);
    assert.equal(servePolicy("text/markdown", "a.md", "view").contentType, "text/plain; charset=utf-8");
    const zip = servePolicy("application/zip", "a.zip", "view");
    assert.deepEqual([zip.contentType, zip.disposition], ["application/octet-stream", "attachment"]);
  });

  test("download is always an octet-stream attachment; text preview only for text kinds", () => {
    for (const [m, n] of [["image/png", "a.png"], ["application/pdf", "a.pdf"], ["text/plain", "a.txt"]]) {
      const p = servePolicy(m, n, "download");
      assert.deepEqual([p.contentType, p.disposition, p.status], ["application/octet-stream", "attachment", 200]);
    }
    assert.equal(servePolicy("application/zip", "a.zip", "text").status, 415);
    assert.equal(servePolicy("image/png", "a.png", "text").status, 415);
    assert.equal(servePolicy("text/plain", "a.log", "text").status, 200);
  });

  test("contentDisposition: no header injection, ASCII fallback, RFC 5987 UTF-8 name", () => {
    const evil = contentDisposition("attachment", 'a"b\\c\r\nSet-Cookie: x=1.txt');
    assert.doesNotMatch(evil, /[\r\n]/);
    assert.match(evil, /^attachment; filename="a_b_c__Set-Cookie: x=1\.txt"; filename\*=UTF-8''/);
    const intl = contentDisposition("inline", "résumé (1)'s.pdf");
    assert.ok(intl.endsWith("filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29%27s.pdf"), intl);
    assert.match(intl, /filename="r_sum_ \(1\)'s\.pdf"/);
    assert.equal(decodeURIComponent(intl.split("UTF-8''")[1]), "résumé (1)'s.pdf");
  });

  test("utf8Prefix never splits a multi-byte character", () => {
    const bytes = new TextEncoder().encode("aé€😀b".repeat(50));
    const strict = new TextDecoder("utf-8", { fatal: true });
    for (let max = 0; max <= 40; max++) {
      const cut = utf8Prefix(bytes, max);
      assert.ok(cut.byteLength <= max);
      assert.ok(cut.byteLength >= max - 3, "drops at most an incomplete sequence");
      assert.doesNotThrow(() => strict.decode(cut), `max ${max}`);
    }
    assert.equal(utf8Prefix(bytes, 1e9), bytes);
  });

  test("normalizeMime: the extension decides only when the browser gave nothing useful", () => {
    assert.equal(normalizeMime("", "shot.png"), "image/png");
    assert.equal(normalizeMime("application/octet-stream", "notes.md"), "text/markdown");
    assert.equal(normalizeMime("", "archive.unknownext"), "application/octet-stream");
    assert.equal(normalizeMime("Image/SVG+XML; charset=x", "a.svg"), "image/svg+xml", "kept (and served safely)");
    assert.equal(normalizeMime("not a type", "a.txt"), "text/plain");
  });

  test("uploadProblem and pastedFileName", () => {
    assert.match(uploadProblem({ name: "big.bin", size: 60 * 1024 * 1024 }, 50 * 1024 * 1024)!, /big\.bin is 60\.0 MB — the limit is 50\.0 MB/);
    assert.match(uploadProblem({ name: "e.txt", size: 0 }, 10)!, /empty/);
    assert.equal(uploadProblem({ name: "ok.txt", size: 5 }, 10), null);
    const at = new Date(2026, 11, 29, 9, 5, 7);
    assert.equal(pastedFileName("image.png", "image/png", at), "Pasted 2026-12-29 09.05.07.png");
    assert.equal(pastedFileName("", "image/jpeg", at), "Pasted 2026-12-29 09.05.07.jpg");
    assert.equal(pastedFileName("report.pdf", "application/pdf", at), "report.pdf");
  });
});

describe("M4 · attachment routes (real handlers, temp store)", () => {
  let t: TempStore;
  let iso: Awaited<ReturnType<typeof isolateWorkspace>>;
  // M6: a temp workspace AND the access gate off, whatever the developer's shell exports.
  beforeEach(async () => {
    iso = await isolateWorkspace();
    t = iso.t;
  });
  afterEach(() => iso.restore());

  async function upload(projectId: string, name: string, type: string, body: string | Uint8Array) {
    const fd = new FormData();
    fd.set("file", new File([body as BlobPart], name, { type }));
    fd.set("projectId", projectId);
    const res = await call(uploadRoute.POST, "/api/v1/attachments", { method: "POST", body: fd });
    return { res, json: (await res.json()) as { data?: { id: string; mimeType: string }; error?: { message: string } } };
  }
  const content = (id: string, q = "") => call(contentRoute.GET, `/api/v1/attachments/${id}/content${q}`, undefined, { id });

  test("an SVG with script is stored but served as sandboxed text/plain, or as a download", async () => {
    const p = await t.store.createProject({ name: "P" });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>';
    const { res, json } = await upload(p.id, "logo.svg", "image/svg+xml", svg);
    assert.equal(res.status, 201);
    const id = json.data!.id;
    const view = await content(id);
    assert.equal(view.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(view.headers.get("x-content-type-options"), "nosniff");
    assert.match(view.headers.get("content-security-policy")!, /default-src 'none'.*sandbox/);
    assert.equal(view.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(await view.text(), svg, "bytes unchanged — only the type is safe");
    const dl = await content(id, "?download");
    assert.equal(dl.headers.get("content-type"), "application/octet-stream");
    assert.match(dl.headers.get("content-disposition")!, /^attachment; filename="logo\.svg"/);
  });

  test("HTML claiming to be a PNG is served as image/png with nosniff (never rendered as a page)", async () => {
    const p = await t.store.createProject({ name: "P" });
    const html = await upload(p.id, "page.html", "text/html", "<script>alert(1)</script>");
    assert.equal((await content(html.json.data!.id)).headers.get("content-type"), "text/plain; charset=utf-8");
    const fake = await upload(p.id, "fake.png", "image/png", "<html><script>alert(1)</script></html>");
    const r = await content(fake.json.data!.id);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-security-policy")!, /sandbox/);
  });

  test("a real PNG previews inline; a PDF opens inline in the browser viewer", async () => {
    const p = await t.store.createProject({ name: "P" });
    const png = await upload(p.id, "shot.png", "image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]));
    const r = await content(png.json.data!.id);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.match(r.headers.get("content-disposition")!, /^inline;/);
    const pdf = await upload(p.id, "spec.pdf", "application/pdf", "%PDF-1.4\n%%EOF\n");
    const rp = await content(pdf.json.data!.id);
    assert.equal(rp.headers.get("content-type"), "application/pdf");
    assert.match(rp.headers.get("content-disposition")!, /^inline;/);
    assert.equal((await content(pdf.json.data!.id, "?download")).headers.get("content-type"), "application/octet-stream");
  });

  test("?preview=text: bounded to 256 KB, valid UTF-8, says it's truncated and how big the file is", async () => {
    const p = await t.store.createProject({ name: "P" });
    const big = "é".repeat(200_000); // 400,000 bytes, every char two bytes
    const { json } = await upload(p.id, "huge.log", "text/plain", big);
    const r = await content(json.data!.id, "?preview=text");
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-friday-truncated"), "1");
    assert.equal(r.headers.get("x-friday-total-bytes"), "400000");
    const bytes = new Uint8Array(await r.arrayBuffer());
    assert.ok(bytes.byteLength <= TEXT_PREVIEW_BYTES && bytes.byteLength >= TEXT_PREVIEW_BYTES - 3);
    assert.equal(Number(r.headers.get("content-length")), bytes.byteLength);
    assert.ok(new TextDecoder("utf-8", { fatal: true }).decode(bytes).startsWith("éé"));
    const small = await upload(p.id, "a.json", "application/json", '{"a":1}');
    const rs = await content(small.json.data!.id, "?preview=text");
    assert.equal(rs.headers.get("x-friday-truncated"), "0");
    assert.equal(await rs.text(), '{"a":1}');
  });

  test("?preview=text refuses binary kinds with 415 and a clear message", async () => {
    const p = await t.store.createProject({ name: "P" });
    const { json } = await upload(p.id, "a.zip", "application/zip", "PK\u0003\u0004");
    const r = await content(json.data!.id, "?preview=text");
    assert.equal(r.status, 415);
    assert.match(((await r.json()) as { error: { message: string } }).error.message, /a\.zip has no text preview/);
  });

  test("storage reads only the prefix a preview needs", async () => {
    const p = await t.store.createProject({ name: "P" });
    const a = await t.store.createAttachment({ projectId: p.id, filename: "x.txt", mimeType: "text/plain", data: new TextEncoder().encode("0123456789") });
    assert.equal(new TextDecoder().decode((await t.store.readAttachment(a.id, { maxBytes: 4 }))!.data), "0123");
    assert.equal(new TextDecoder().decode((await t.store.readAttachment(a.id, { maxBytes: 99 }))!.data), "0123456789");
    assert.equal(new TextDecoder().decode((await t.store.readAttachment(a.id))!.data), "0123456789");
  });

  test("upload: empty files refused, missing types inferred from the extension, size message names the file", async () => {
    const p = await t.store.createProject({ name: "P" });
    const empty = await upload(p.id, "empty.txt", "text/plain", "");
    assert.equal(empty.res.status, 400);
    assert.match(empty.json.error!.message, /empty\.txt is empty/);
    const untyped = await upload(p.id, "notes.md", "", "# hi");
    assert.equal(untyped.json.data!.mimeType, "text/markdown");
    const prev = process.env.FRIDAY_MAX_UPLOAD_MB;
    process.env.FRIDAY_MAX_UPLOAD_MB = "0.0001"; // ~104 bytes
    try {
      const big = await upload(p.id, "big.txt", "text/plain", "x".repeat(500));
      assert.equal(big.res.status, 413);
      assert.match(big.json.error!.message, /big\.txt is 500 B — the limit is 104 B/);
    } finally {
      if (prev === undefined) delete process.env.FRIDAY_MAX_UPLOAD_MB;
      else process.env.FRIDAY_MAX_UPLOAD_MB = prev;
    }
  });

  test("GET /attachments/limits tells the UI the cap and what previews inline (never SVG)", async () => {
    // The default cap, whatever the developer's shell exports (M6: was read from the inherited env).
    const prev = process.env.FRIDAY_MAX_UPLOAD_MB;
    delete process.env.FRIDAY_MAX_UPLOAD_MB;
    let r: Response;
    try {
      r = await call(limitsRoute.GET, "/api/v1/attachments/limits");
    } finally {
      if (prev !== undefined) process.env.FRIDAY_MAX_UPLOAD_MB = prev;
    }
    const { data } = (await r.json()) as { data: { maxBytes: number; textPreviewBytes: number; inlineImageTypes: string[] } };
    assert.equal(data.maxBytes, 50 * 1024 * 1024);
    assert.equal(data.textPreviewBytes, TEXT_PREVIEW_BYTES);
    assert.ok(data.inlineImageTypes.includes("image/png"));
    assert.ok(!data.inlineImageTypes.includes("image/svg+xml"));
  });
});

describe("M4 · paste routing and upload wiring (structural)", () => {
  test("a paste goes to the highest-priority target, newest among equals", async () => {
    const { pasteTarget } = await import("../src/lib/files.ts");
    const files = { priority: 0, n: "files" };
    const panel = { priority: 1, n: "panel" };
    const later = { priority: 0, n: "later files" };
    assert.equal(pasteTarget([files, panel, later])?.n, "panel", "the task panel wins over a Files tab mounted after it");
    assert.equal(pasteTarget([files, later])?.n, "later files");
    assert.equal(pasteTarget([]), undefined);
  });

  test("task panel and Files tab both take drops, ⌘V and the picker through one uploader", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (f: string) => readFileSync(new URL(`../src/components/${f}`, import.meta.url), "utf8");
    const panel = read("TaskPanel.tsx");
    const sections = read("Sections.tsx");
    for (const src of [panel, sections]) {
      assert.match(src, /useUploader\(/);
      assert.match(src, /useFileDrop\(uploader\.add\)/);
      assert.match(src, /usePasteFiles\(uploader\.add/);
      assert.match(src, /<UploadQueue items=\{uploader\.items\}/);
      assert.match(src, /<AttachmentList/);
      assert.match(src, /uploadHint\(uploader\.limits\)/, "size/type rules shown up front");
    }
    assert.match(panel, /usePasteFiles\(uploader\.add, \{ priority: 1 \}\)/);
    const att = read("Attachments.tsx");
    assert.doesNotMatch(att, /dangerouslySetInnerHTML|<iframe|<object|<embed/, "nothing renders attachment bytes as a document");
    assert.match(att, /createPortal\(/, "the lightbox escapes the panel's stacking context");
  });
});
