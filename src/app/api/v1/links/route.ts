import { ENUMS, handle, ok, oneOf, queryProject, readJson, requiredProject, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  return ok(await getStorage().listLinks({ projectId: await queryProject(new URL(req.url)) }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: ["fromProjectId", "toProjectId", "kind", "note"] });
  const link = await getStorage().createLink({
    fromProjectId: await requiredProject(b, "fromProjectId"),
    toProjectId: await requiredProject(b, "toProjectId"),
    kind: oneOf(b, "kind", ENUMS.LINK_KINDS),
    note: str(b, "note", { max: 2000 }),
  });
  return ok(link, 201);
});
