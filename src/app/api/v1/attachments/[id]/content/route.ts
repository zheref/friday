import { handle, HttpError, idParam, notFound } from "@/lib/api";
import { contentDisposition, type ServeMode, servePolicy, TEXT_PREVIEW_BYTES, utf8Prefix } from "@/lib/files";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The file's bytes. Default: images, PDFs and text-like files inline (text always as
 * text/plain); `?download`: always a download; `?preview=text`: the first 256 KB of a text-like
 * file as UTF-8 text (x-friday-truncated says whether there is more). HTML, SVG and unknown
 * types are never served with a type a browser would render — see lib/files.ts.
 */
export const GET = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Attachment", "att");
  const url = new URL(req.url);
  const mode: ServeMode = url.searchParams.has("download") ? "download" : url.searchParams.get("preview") === "text" ? "text" : "view";
  const meta = await getStorage().getAttachment(id);
  if (!meta) throw notFound("Attachment");
  const policy = servePolicy(meta.mimeType, meta.filename, mode);
  if (policy.status === 415) throw new HttpError(415, `${meta.filename} has no text preview — download it instead`);
  const file = await getStorage().readAttachment(id, mode === "text" ? { maxBytes: TEXT_PREVIEW_BYTES + 4 } : {});
  if (!file) throw notFound("Attachment content");
  const truncated = mode === "text" && meta.size > TEXT_PREVIEW_BYTES;
  const data = mode === "text" ? utf8Prefix(file.data, TEXT_PREVIEW_BYTES) : file.data;
  return new Response(data as unknown as BodyInit, {
    headers: {
      "content-type": policy.contentType,
      "content-length": String(data.byteLength),
      "content-disposition": contentDisposition(policy.disposition, meta.filename),
      "x-content-type-options": "nosniff",
      "content-security-policy": policy.csp,
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, no-store",
      ...(mode === "text" ? { "x-friday-truncated": truncated ? "1" : "0", "x-friday-total-bytes": String(meta.size) } : {}),
    },
  });
});
