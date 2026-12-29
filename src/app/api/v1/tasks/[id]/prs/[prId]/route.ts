import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = handle<{ id: string; prId: string }>(async (_req, { id, prId }) => {
  idParam(id, "Task", "tsk");
  idParam(prId, "Pull request", "pr");
  if (!(await getStorage().removePr(id, prId))) throw notFound("Pull request");
  return ok({ id: prId, deleted: true });
});
