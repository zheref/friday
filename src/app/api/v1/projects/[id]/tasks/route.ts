import { handle, ok, projectParam, readJson, str, TASK_FIELDS, taskFields } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /tasks with the project in the path. */
export const POST = handle<{ id: string }>(async (req, { id: ref }) => {
  const projectId = await projectParam(ref);
  const b = await readJson(req, { allowed: TASK_FIELDS });
  return ok(await getStorage().createTask({ projectId, title: str(b, "title", { required: true, max: 300 }), ...taskFields(b) }), 201);
});
