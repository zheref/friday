import { handle, idParam, newSubtasks, notFound, ok, readJson } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  const list = await getStorage().listSubtasks(id);
  if (!list) throw notFound("Task");
  return ok(list);
});

/** { title, done? } answers with the subtask; { titles: [] } or { items: [{ title, done? }] } with the list added. */
export const POST = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const { many, items } = newSubtasks(await readJson(req, { allowed: ["title", "done", "titles", "items"] }));
  const added = await getStorage().addSubtasks(id, items);
  if (!added) throw notFound("Task");
  return ok(many ? added : added[0], 201);
});
