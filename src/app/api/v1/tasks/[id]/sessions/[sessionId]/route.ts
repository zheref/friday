import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = handle<{ id: string; sessionId: string }>(async (_req, { id, sessionId }) => {
  idParam(id, "Task", "tsk");
  idParam(sessionId, "Session", "ses");
  if (!(await getStorage().removeSession(id, sessionId))) throw notFound("Session");
  return ok({ id: sessionId, deleted: true });
});
