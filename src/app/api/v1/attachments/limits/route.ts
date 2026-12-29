import { handle, ok } from "@/lib/api";
import { maxUploadBytes } from "@/lib/attachments-config";
import { INLINE_IMAGE_TYPES, TEXT_PREVIEW_BYTES } from "@/lib/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the upload UI tells people up front: the size cap and what previews inline. */
export const GET = handle(async () =>
  ok({ maxBytes: maxUploadBytes(), textPreviewBytes: TEXT_PREVIEW_BYTES, inlineImageTypes: [...INLINE_IMAGE_TYPES] }),
);
