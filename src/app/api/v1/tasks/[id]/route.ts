import {
  handle, idParam, notFound, ok, optionalProject, readJson, requiredIfPresent, TASK_FIELDS, taskFields,
} from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  const t = await getStorage().getTask(id);
  if (!t) throw notFound("Task");
  return ok(t);
});

export const PATCH = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const b = await readJson(req, { allowed: ["projectId", ...TASK_FIELDS] });
  const t = await getStorage().updateTask(id, {
    projectId: await optionalProject(b, "projectId"),
    title: requiredIfPresent(b, "title", 300),
    ...taskFields(b),
  });
  if (!t) throw notFound("Task");
  return ok(t);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  if (!(await getStorage().deleteTask(id))) throw notFound("Task");
  return ok({ id, deleted: true });
});
