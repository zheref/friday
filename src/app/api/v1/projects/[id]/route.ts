import { ENUMS, handle, idParam, metadata, notFound, ok, oneOf, readJson, requiredIfPresent, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (req, { id }) => {
  idParam(id, "Project", "prj");
  const s = getStorage();
  if (new URL(req.url).searchParams.get("include") === "context") {
    const ctx = await s.getProjectContext(id);
    if (!ctx) throw notFound("Project");
    return ok(ctx);
  }
  const p = await s.getProject(id);
  if (!p) throw notFound("Project");
  return ok(p);
});

export const PATCH = handle<P>(async (req, { id }) => {
  idParam(id, "Project", "prj");
  const b = await readJson(req, { allowed: ["name", "description", "status", "metadata"] });
  const p = await getStorage().updateProject(id, {
    name: requiredIfPresent(b, "name", 200),
    description: str(b, "description"),
    status: oneOf(b, "status", ENUMS.PROJECT_STATUSES),
    metadata: metadata(b),
  });
  if (!p) throw notFound("Project");
  return ok(p);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Project", "prj");
  if (!(await getStorage().deleteProject(id))) throw notFound("Project");
  return ok({ id, deleted: true });
});
