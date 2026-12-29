import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Link", "lnk");
  const l = await getStorage().getLink(id);
  if (!l) throw notFound("Link");
  return ok(l);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Link", "lnk");
  if (!(await getStorage().deleteLink(id))) throw notFound("Link");
  return ok({ id, deleted: true });
});
