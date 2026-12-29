import { ENUMS, handle, metadata, notFound, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (req, { id }) => {
  const s = getStorage();
  const url = new URL(req.url);
  if (url.searchParams.get("include") === "context") {
    const ctx = await s.getProjectContext(id);
    if (!ctx) throw notFound("Project");
    return ok(ctx);
  }
  const p = await s.getProject(id);
  if (!p) throw notFound("Project");
  return ok(p);
});

export const PATCH = handle<P>(async (req, { id }) => {
  const b = await readJson(req);
  const p = await getStorage().updateProject(id, {
    name: b.name === undefined ? undefined : str(b, "name", { required: true, max: 200 }),
    description: str(b, "description"),
    status: oneOf(b, "status", ENUMS.PROJECT_STATUSES),
    metadata: metadata(b),
  });
  if (!p) throw notFound("Project");
  return ok(p);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  if (!(await getStorage().deleteProject(id))) throw notFound("Project");
  return ok({ id, deleted: true });
});
