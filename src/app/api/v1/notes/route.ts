import { handle, ok, queryProject, readJson, requiredProject, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  return ok(await getStorage().listNotes({ projectId: await queryProject(new URL(req.url)) }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: ["projectId", "title", "body"] });
  const note = await getStorage().createNote({
    projectId: await requiredProject(b, "projectId"),
    title: str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
  });
  return ok(note, 201);
});
