import { HttpError, handle, ok } from "@/lib/api";
import { seedSampleWorkspace } from "@/lib/seed";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/seed — load the sample workspace. Refuses (409) when projects already exist,
 * unless ?force=1, which ADDS the sample projects alongside existing ones (never deletes).
 */
export const POST = handle(async (req) => {
  const s = getStorage();
  const force = ["1", "true"].includes(new URL(req.url).searchParams.get("force") ?? "");
  if (!force && !(await s.isEmpty())) {
    throw new HttpError(409, "Workspace already has projects; pass ?force=1 to add the sample projects anyway");
  }
  const result = await seedSampleWorkspace(s);
  return ok(result, 201);
});
