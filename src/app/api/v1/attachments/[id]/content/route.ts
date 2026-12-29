import { handle, idParam, notFound } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Types safe to render inline; everything else is forced to download.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|text\/plain|application\/pdf)$/;

export const GET = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Attachment", "att");
  const file = await getStorage().readAttachment(id);
  if (!file) throw notFound("Attachment");
  const { meta, data } = file;
  const inline = INLINE.test(meta.mimeType) && !new URL(req.url).searchParams.has("download");
  return new Response(data as unknown as BodyInit, {
    headers: {
      "content-type": inline ? meta.mimeType : "application/octet-stream",
      "content-length": String(meta.size),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(meta.filename)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
    },
  });
});
