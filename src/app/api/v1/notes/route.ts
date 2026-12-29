import { handle, ok, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(await getStorage().listNotes({ projectId: url.searchParams.get("projectId") ?? undefined }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req);
  const note = await getStorage().createNote({
    projectId: str(b, "projectId", { required: true }),
    title: str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
  });
  return ok(note, 201);
});
