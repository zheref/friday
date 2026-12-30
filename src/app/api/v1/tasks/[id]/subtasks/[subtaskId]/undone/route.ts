import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Mark it undone; one that already is stays as it was. No body. */
export const POST = handle<{ id: string; subtaskId: string }>(async (_req, { id, subtaskId }) => {
  idParam(id, "Task", "tsk");
  idParam(subtaskId, "Subtask", "sub");
  const s = await getStorage().updateSubtask(id, subtaskId, { done: false });
  if (!s) throw notFound("Subtask");
  return ok(s);
});
