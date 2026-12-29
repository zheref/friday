import { handle, HttpError, markdownResponse } from "@/lib/api";
import { readSkill } from "@/lib/skill-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/skill — the corporate agent skill, exactly as the file in this checkout. ?download=1 → SKILL.md */
export const GET = handle(async (req) => {
  const body = await readSkill();
  if (body === null) throw new HttpError(404, "The skill file is missing on the server");
  return markdownResponse(body, "SKILL.md", new URL(req.url).searchParams.has("download"));
});
