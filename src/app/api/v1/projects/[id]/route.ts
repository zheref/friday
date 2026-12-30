import { codename, ENUMS, handle, metadata, notFound, ok, oneOf, projectParam, readJson, requiredIfPresent, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (req, { id: ref }) => {
  const id = await projectParam(ref);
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

export const PATCH = handle<P>(async (req, { id: ref }) => {
  const id = await projectParam(ref);
  const b = await readJson(req, { allowed: ["name", "codename", "description", "status", "metadata", "viewMode"] });
  const p = await getStorage().updateProject(id, {
    name: requiredIfPresent(b, "name", 200),
    codename: codename(b),
    description: str(b, "description"),
    status: oneOf(b, "status", ENUMS.PROJECT_STATUSES),
    metadata: metadata(b),
    viewMode: oneOf(b, "viewMode", ENUMS.VIEW_MODES),
  });
  if (!p) throw notFound("Project");
  return ok(p);
});

export const DELETE = handle<P>(async (_req, { id: ref }) => {
  const id = await projectParam(ref);
  if (!(await getStorage().deleteProject(id))) throw notFound("Project");
  return ok({ id, deleted: true });
});
