import { HttpError, handle, ok, queryId, readFormLimited } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = Number(process.env.FRIDAY_MAX_UPLOAD_MB ?? 50) * 1024 * 1024;
const ID_RE = /^[a-z]{2,6}_[A-Za-z0-9_-]{4,64}$/;

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(
    await getStorage().listAttachments({ projectId: queryId(url, "projectId", "prj"), taskId: queryId(url, "taskId", "tsk") }),
  );
});

/** multipart/form-data: file (required), projectId (required), taskId (optional). */
export const POST = handle(async (req) => {
  if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    throw new HttpError(415, "Expected multipart/form-data with a 'file' field");
  }
  // Cap the whole multipart body (file + fields + boundaries) while streaming it in.
  const form = await readFormLimited(req, MAX_BYTES + 64 * 1024);
  const file = form.get("file");
  const projectId = form.get("projectId");
  const taskId = form.get("taskId");
  if (!(file instanceof File)) throw new HttpError(400, '"file" is required');
  if (typeof projectId !== "string" || !ID_RE.test(projectId) || !projectId.startsWith("prj_")) {
    throw new HttpError(400, '"projectId" must be an id like prj_xxxxxxxx');
  }
  if (taskId !== null && taskId !== "" && (typeof taskId !== "string" || !ID_RE.test(taskId) || !taskId.startsWith("tsk_"))) {
    throw new HttpError(400, '"taskId" must be an id like tsk_xxxxxxxx');
  }
  if (file.size > MAX_BYTES) throw new HttpError(413, `File exceeds ${MAX_BYTES / 1024 / 1024} MB`);
  const att = await getStorage().createAttachment({
    projectId,
    taskId: typeof taskId === "string" && taskId ? taskId : null,
    filename: file.name,
    mimeType: file.type.slice(0, 255),
    data: new Uint8Array(await file.arrayBuffer()),
  });
  return ok(att, 201);
});
