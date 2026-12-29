import { ENUMS, handle, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(await getStorage().listLinks({ projectId: url.searchParams.get("projectId") ?? undefined }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req);
  const link = await getStorage().createLink({
    fromProjectId: str(b, "fromProjectId", { required: true }),
    toProjectId: str(b, "toProjectId", { required: true }),
    kind: oneOf(b, "kind", ENUMS.LINK_KINDS),
    note: str(b, "note", { max: 2000 }),
  });
  return ok(link, 201);
});
