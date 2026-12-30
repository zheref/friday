import { boolean, handle, HttpError, idParam, notFound, ok, readJson, subtaskTitle } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string; subtaskId: string };

export const PATCH = handle<P>(async (req, { id, subtaskId }) => {
  idParam(id, "Task", "tsk");
  idParam(subtaskId, "Subtask", "sub");
  const b = await readJson(req, { allowed: ["title", "done", "position"] });
  const position = b.position as number | undefined;
  if (position !== undefined && !(Number.isInteger(position) && position >= 0)) throw new HttpError(400, '"position" must be a whole number, 0 for the first');
  const s = await getStorage().updateSubtask(id, subtaskId, { title: subtaskTitle(b), done: boolean(b, "done"), position });
  if (!s) throw notFound("Subtask");
  return ok(s);
});

export const DELETE = handle<P>(async (_req, { id, subtaskId }) => {
  idParam(id, "Task", "tsk");
  idParam(subtaskId, "Subtask", "sub");
  if (!(await getStorage().removeSubtask(id, subtaskId))) throw notFound("Subtask");
  return ok({ id: subtaskId, deleted: true });
});
