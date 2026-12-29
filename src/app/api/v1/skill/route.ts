import { handle, HttpError, markdownResponse } from "@/lib/api";
import { readSkill } from "@/lib/skill-file";
import { isSkillVariant, SKILL_VARIANTS } from "@/lib/skill-variants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/skill?variant=corporate|alfred — an agent skill, exactly as the file in this checkout. ?download=1 → SKILL.md */
export const GET = handle(async (req) => {
  const params = new URL(req.url).searchParams;
  const variant = params.get("variant") ?? "corporate";
  if (!isSkillVariant(variant)) throw new HttpError(400, `"variant" must be one of: ${SKILL_VARIANTS.join(", ")}`);
  const body = await readSkill(variant);
  if (body === null) throw new HttpError(404, "The skill file is missing on the server");
  return markdownResponse(body, "SKILL.md", params.has("download"));
});
