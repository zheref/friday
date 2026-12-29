import { handle, idParam, markdownResponse, notFound, ok } from "@/lib/api";
import { projectToMarkdown } from "@/lib/markdown";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Project", "prj");
  const ctx = await getStorage().getProjectContext(id);
  if (!ctx) throw notFound("Project");
  const url = new URL(req.url);
  const md = projectToMarkdown(ctx);
  if (url.searchParams.get("format") === "json") return ok({ markdown: md, context: ctx });
  return markdownResponse(md, `${ctx.project.name}.md`, url.searchParams.has("download"));
});
