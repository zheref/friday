import { handle, HttpError, idParam, notFound, ok, readJson } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** { ids }: every subtask of the task, in the order wanted. */
export const POST = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const { ids } = await readJson(req, { allowed: ["ids"] });
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw new HttpError(400, '"ids" must be an array of subtask ids');
  const list = await getStorage().reorderSubtasks(id, ids);
  if (!list) throw notFound("Task");
  return ok(list);
});
