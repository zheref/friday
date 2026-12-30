import { codename, csvParam, ENUMS, handle, metadata, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(await getStorage().listProjects({ status: csvParam(url, "status", ENUMS.PROJECT_STATUSES) }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: ["name", "codename", "description", "status", "metadata", "viewMode"] });
  const project = await getStorage().createProject({
    name: str(b, "name", { required: true, max: 200 }),
    codename: codename(b),
    description: str(b, "description"),
    status: oneOf(b, "status", ENUMS.PROJECT_STATUSES),
    metadata: metadata(b),
    viewMode: oneOf(b, "viewMode", ENUMS.VIEW_MODES),
  });
  return ok(project, 201);
});
