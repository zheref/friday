import { handle, HttpError, markdownResponse, ok } from "@/lib/api";
import { maxBundleBytes } from "@/lib/attachments-config";
import { parseProjectIds } from "@/lib/bundle";
import { bundleToMarkdown } from "@/lib/markdown";
import { getStorage, type ProjectContext } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/export[?projectIds=a,b (ids or codenames), or ?projectId=a][&download][&format=json] — several projects (all when
 * projectIds is omitted, in sidebar order) as one Markdown bundle. Behind the access gate like
 * every API route; refused with 413 past FRIDAY_MAX_BUNDLE_MB (default 8) so a huge workspace
 * can't be pulled into memory and onto a clipboard at once.
 */
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const s = getStorage();
  const requested = parseProjectIds(url.searchParams.get("projectIds") ?? url.searchParams.get("projectId"));
  // Ids and codenames can name the same project: resolve first, then include each once.
  const resolved = requested && (await Promise.all(requested.map(async (ref) => {
    const id = await s.resolveProjectId(ref);
    if (!id) throw new HttpError(404, `Project ${ref} not found`);
    return id;
  })));
  const ids = resolved ? [...new Set(resolved)] : (await s.listProjects()).map((p) => p.id);
  const cap = maxBundleBytes();
  const ctxs: ProjectContext[] = [];
  let bytes = 0;
  for (const id of ids) {
    const ctx = await s.getProjectContext(id);
    if (!ctx) {
      if (requested) throw new HttpError(404, `Project ${id} not found`);
      continue; // deleted while listing
    }
    // A cheap running estimate (bodies dominate) so we stop early instead of building it all.
    for (const r of [...ctx.tasks, ...ctx.notes]) bytes += r.body.length;
    for (const d of ctx.decisions) bytes += d.context.length + d.decision.length + d.consequences.length;
    bytes += ctx.project.description.length;
    if (bytes > cap) throw tooLarge(cap);
    ctxs.push(ctx);
  }
  const md = bundleToMarkdown(ctxs);
  const size = Buffer.byteLength(md, "utf8");
  if (size > cap) throw tooLarge(cap, size);
  if (url.searchParams.get("format") === "json") return ok({ markdown: md, projectIds: ctxs.map((c) => c.project.id), bytes: size });
  const res = markdownResponse(md, ctxs.length === 1 ? `${ctxs[0].project.name}.md` : "friday-bundle.md", url.searchParams.has("download"));
  res.headers.set("x-friday-bundle-projects", String(ctxs.length));
  return res;
});

function tooLarge(cap: number, size?: number) {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  return new HttpError(413, `The bundle${size ? ` is ${mb(size)},` : " is"} over the ${mb(cap)} limit — pick fewer projects`, { maxBytes: cap });
}
