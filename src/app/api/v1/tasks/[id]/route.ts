import { assignees, ENUMS, handle, notFound, nullableDate, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  const t = await getStorage().getTask(id);
  if (!t) throw notFound("Task");
  return ok(t);
});

export const PATCH = handle<P>(async (req, { id }) => {
  const b = await readJson(req);
  const t = await getStorage().updateTask(id, {
    projectId: str(b, "projectId"),
    title: b.title === undefined ? undefined : str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
    status: oneOf(b, "status", ENUMS.TASK_STATUSES),
    priority: oneOf(b, "priority", ENUMS.TASK_PRIORITIES),
    deadline: nullableDate(b, "deadline"),
    assignees: assignees(b),
  });
  if (!t) throw notFound("Task");
  return ok(t);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  if (!(await getStorage().deleteTask(id))) throw notFound("Task");
  return ok({ id, deleted: true });
});
