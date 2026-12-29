import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Attachment", "att");
  const a = await getStorage().getAttachment(id);
  if (!a) throw notFound("Attachment");
  return ok(a);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Attachment", "att");
  if (!(await getStorage().deleteAttachment(id))) throw notFound("Attachment");
  return ok({ id, deleted: true });
});
