import { handle, notFound, ok, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  const n = await getStorage().getNote(id);
  if (!n) throw notFound("Note");
  return ok(n);
});

export const PATCH = handle<P>(async (req, { id }) => {
  const b = await readJson(req);
  const n = await getStorage().updateNote(id, {
    title: b.title === undefined ? undefined : str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
  });
  if (!n) throw notFound("Note");
  return ok(n);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  if (!(await getStorage().deleteNote(id))) throw notFound("Note");
  return ok({ id, deleted: true });
});
