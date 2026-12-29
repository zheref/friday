import { handle, idParam, notFound, ok, readJson, requiredIfPresent, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Note", "note");
  const n = await getStorage().getNote(id);
  if (!n) throw notFound("Note");
  return ok(n);
});

export const PATCH = handle<P>(async (req, { id }) => {
  idParam(id, "Note", "note");
  const b = await readJson(req, { allowed: ["title", "body"] });
  const n = await getStorage().updateNote(id, { title: requiredIfPresent(b, "title", 300), body: str(b, "body") });
  if (!n) throw notFound("Note");
  return ok(n);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Note", "note");
  if (!(await getStorage().deleteNote(id))) throw notFound("Note");
  return ok({ id, deleted: true });
});
