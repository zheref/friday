import { ENUMS, handle, ok, oneOf, queryId, readJson, requiredId, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  return ok(await getStorage().listLinks({ projectId: queryId(new URL(req.url), "projectId", "prj") }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: ["fromProjectId", "toProjectId", "kind", "note"] });
  const link = await getStorage().createLink({
    fromProjectId: requiredId(b, "fromProjectId", "prj"),
    toProjectId: requiredId(b, "toProjectId", "prj"),
    kind: oneOf(b, "kind", ENUMS.LINK_KINDS),
    note: str(b, "note", { max: 2000 }),
  });
  return ok(link, 201);
});
