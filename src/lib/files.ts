// Attachment file kinds: what previews how, and how the content route may serve it.
// Pure and client-safe — the server's serving policy and the UI's preview choice are one rule.
//
// Security model: a file's declared type is whatever the uploader said. Nothing that a browser
// would execute (HTML, SVG, XML, scripts) is ever served with a renderable type: text-like
// files are served as text/plain with nosniff and a sandboxing CSP, raster images and PDFs with
// their own type, and everything else as an octet-stream download.

export type PreviewKind = "image" | "pdf" | "text" | "none";

/** Raster image types safe to render inline (<img>, lightbox). Never SVG: it can carry script. */
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** Bytes of a text file the inline preview fetches: huge logs stay fast. */
export const TEXT_PREVIEW_BYTES = 256 * 1024;

export const DEFAULT_MAX_UPLOAD_MB = 50;

const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  svg: "image/svg+xml",
  html: "text/html",
  htm: "text/html",
};

/** Source-code and config extensions previewed as text. */
const TEXT_EXT = new Set(
  (
    "txt log md markdown mdx json jsonl ndjson csv tsv yml yaml toml ini cfg conf env xml svg html htm css scss less " +
    "js mjs cjs jsx ts tsx mts cts py rb go rs swift kt kts java c h cc cpp hpp cs php sh bash zsh fish ps1 sql " +
    "graphql gql proto lua r dart scala ex exs erl hs ml vue svelte astro tf hcl dockerfile makefile gitignore diff patch"
  ).split(" "),
);

const TEXT_MIME = /^(text\/[\w.+-]+|application\/(json|ld\+json|x-ndjson|xml|x-yaml|yaml|toml|javascript|x-javascript|typescript|x-sh|x-shellscript|sql|graphql))$/;

/** Lowercased extension, or the whole lowercased name for extensionless files like `Makefile`. */
export function extOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(dot + 1) : base).toLowerCase();
}

const bareMime = (mime: string) => mime.toLowerCase().split(";")[0].trim();

/**
 * The type to store for an upload: the browser's, unless it gave none (or a generic
 * octet-stream), in which case the extension decides. Capped at 255 chars.
 */
export function normalizeMime(mime: string, filename: string): string {
  const m = bareMime(mime ?? "");
  if (m && m !== "application/octet-stream" && /^[\w.+-]+\/[\w.+-]+$/.test(m)) return m.slice(0, 255);
  return EXT_MIME[extOf(filename)] ?? "application/octet-stream";
}

export function previewKind(mime: string, filename: string): PreviewKind {
  const m = bareMime(mime);
  if (INLINE_IMAGE_TYPES.has(m)) return "image";
  if (m === "application/pdf") return "pdf";
  if (TEXT_MIME.test(m) || m === "image/svg+xml" || TEXT_EXT.has(extOf(filename))) return "text";
  return "none";
}

/** Markdown files get a rendered preview (through the app's own safe renderer). */
export const isMarkdownFile = (mime: string, filename: string) =>
  bareMime(mime) === "text/markdown" || ["md", "markdown", "mdx"].includes(extOf(filename));

export const isJsonFile = (mime: string, filename: string) =>
  bareMime(mime) === "application/json" || extOf(filename) === "json";

// ---- serving policy -----------------------------------------------------------------

export type ServeMode = "view" | "download" | "text";

export interface ServePolicy {
  status: 200 | 415;
  contentType: string;
  disposition: "inline" | "attachment";
  csp: string;
}

const SANDBOX_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
// Chrome's built-in PDF viewer refuses to run in a sandboxed document; it renders the PDF in its
// own isolated viewer (no access to this origin's DOM or cookies), so PDFs drop `sandbox` but
// still may not be framed or load anything themselves.
const PDF_CSP = "default-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";

/**
 * How the content route answers for a file. `view` (the default) shows images, PDFs and
 * text inline; `text` is the bounded text preview; `download` always downloads. HTML, SVG and
 * every unknown type are never served with their own type.
 */
export function servePolicy(mime: string, filename: string, mode: ServeMode): ServePolicy {
  const kind = previewKind(mime, filename);
  const download: ServePolicy = { status: 200, contentType: "application/octet-stream", disposition: "attachment", csp: SANDBOX_CSP };
  if (mode === "download") return download;
  if (mode === "text") {
    return kind === "text"
      ? { status: 200, contentType: "text/plain; charset=utf-8", disposition: "inline", csp: SANDBOX_CSP }
      : { ...download, status: 415 };
  }
  if (kind === "image") return { status: 200, contentType: bareMime(mime), disposition: "inline", csp: SANDBOX_CSP };
  if (kind === "pdf") return { status: 200, contentType: "application/pdf", disposition: "inline", csp: PDF_CSP };
  if (kind === "text") return { status: 200, contentType: "text/plain; charset=utf-8", disposition: "inline", csp: SANDBOX_CSP };
  return download;
}

/** RFC 6266 Content-Disposition with an ASCII fallback and an RFC 5987 UTF-8 name. */
export function contentDisposition(disposition: "inline" | "attachment", filename: string): string {
  const ascii = Array.from(filename)
    .map((c) => (/^[\x20-\x7e]$/.test(c) && c !== '"' && c !== "\\" && c !== "%" ? c : "_"))
    .join("")
    .trim() || "file";
  // encodeURIComponent leaves ' ( ) * ! unescaped; RFC 5987's attr-char allows only "!" of those.
  const ext = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${ext}`;
}

/** Cut `data` to at most `max` bytes without splitting a UTF-8 sequence. */
export function utf8Prefix(data: Uint8Array, max: number): Uint8Array {
  if (data.byteLength <= max) return data;
  let end = max;
  // Step back over continuation bytes (10xxxxxx) to the start of the sequence at `end`…
  let back = 0;
  while (end > 0 && back < 4 && (data[end] & 0xc0) === 0x80) (end--, back++);
  return data.subarray(0, end);
}

// ---- uploads (client) ---------------------------------------------------------------

export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Why a file can't be uploaded, before sending it; null when it can. */
export function uploadProblem(file: { name: string; size: number }, maxBytes: number): string | null {
  if (file.size === 0) return `${file.name || "File"} is empty`;
  if (file.size > maxBytes) return `${file.name} is ${humanSize(file.size)} — the limit is ${humanSize(maxBytes)}`;
  return null;
}

/**
 * Clipboard images arrive as "image.png" (or nameless): give them a dated, unique-ish name so a
 * project's files stay tellable apart. Named files keep their name.
 */
export function pastedFileName(name: string, type: string, now: Date): string {
  if (name && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name;
  const ext = name ? extOf(name) : (Object.entries(EXT_MIME).find(([, m]) => m === bareMime(type))?.[0] ?? "bin");
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}`;
  return `Pasted ${stamp}.${ext}`;
}

/** Where a paste with files goes: the highest-priority target, the newest among equals. */
export function pasteTarget<T extends { priority: number }>(targets: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const t of targets) if (!best || t.priority >= best.priority) best = t;
  return best;
}

/** Any modal overlay open (palette, bundle picker, help, lightbox)? Pastes then aren't uploads. */
export const modalOpen = (doc: Pick<ParentNode, "querySelector">) => doc.querySelector('[aria-modal="true"]') !== null;
