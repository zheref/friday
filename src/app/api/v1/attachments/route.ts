import { HttpError, handle, ok, queryId, queryProject, readFormLimited, resolveProjectRef } from "@/lib/api";
import { maxUploadBytes } from "@/lib/attachments-config";
import { assertAllowedByDenylist } from "@/lib/denylist";
import { humanSize, normalizeMime } from "@/lib/files";
import { toSafeFilename } from "@/lib/limits";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID_RE = /^[a-z]{2,6}_[A-Za-z0-9_-]{4,64}$/;

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(
    await getStorage().listAttachments({ projectId: await queryProject(url), taskId: queryId(url, "taskId", "tsk") }),
  );
});

/** multipart/form-data: file (required), projectId (required), taskId (optional). */
export const POST = handle(async (req) => {
  if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    throw new HttpError(415, "Expected multipart/form-data with a 'file' field");
  }
  // Cap the whole multipart body (file + fields + boundaries) while streaming it in.
  const MAX_BYTES = maxUploadBytes();
  const form = await readFormLimited(req, MAX_BYTES + 64 * 1024);
  const file = form.get("file");
  const projectId = form.get("projectId");
  const taskId = form.get("taskId");
  if (!(file instanceof File)) throw new HttpError(400, '"file" is required');
  // As sent, and as storage will keep it ("ac\tme.txt" is stored as "acme.txt").
  const mimeType = normalizeMime(file.type, file.name);
  assertAllowedByDenylist([file.name, toSafeFilename(file.name), mimeType]);
  const project = await resolveProjectRef("projectId", typeof projectId === "string" ? projectId : "");
  if (taskId !== null && taskId !== "" && (typeof taskId !== "string" || !ID_RE.test(taskId) || !taskId.startsWith("tsk_"))) {
    throw new HttpError(400, '"taskId" must be an id like tsk_xxxxxxxx');
  }
  if (file.size > MAX_BYTES) throw new HttpError(413, `${file.name} is ${humanSize(file.size)} — the limit is ${humanSize(MAX_BYTES)}`);
  if (file.size === 0) throw new HttpError(400, `${file.name || "File"} is empty`);
  const att = await getStorage().createAttachment({
    projectId: project,
    taskId: typeof taskId === "string" && taskId ? taskId : null,
    filename: file.name,
    // No type from the browser (or a generic one): the extension decides. Never trusted for
    // rendering either way — the content route decides how a type may be served.
    mimeType,
    data: new Uint8Array(await file.arrayBuffer()),
  });
  return ok(att, 201);
});
