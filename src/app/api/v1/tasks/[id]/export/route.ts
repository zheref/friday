import { handle, idParam, markdownResponse, notFound, ok } from "@/lib/api";
import { taskToMarkdown } from "@/lib/markdown";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const s = getStorage();
  const task = await s.getTask(id);
  if (!task) throw notFound("Task");
  const [project, attachments, history] = await Promise.all([s.getProject(task.projectId), s.listAttachments({ taskId: id }), s.listHistory(id)]);
  const md = taskToMarkdown(task, project, attachments, history ?? []);
  const url = new URL(req.url);
  if (url.searchParams.get("format") === "json") return ok({ markdown: md, task });
  return markdownResponse(md, `${task.title}.md`, url.searchParams.has("download"));
});
