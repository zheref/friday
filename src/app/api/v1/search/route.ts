import { handle, HttpError, ok, resolveProjectRef } from "@/lib/api";
import { parseSearchQuery, QueryError } from "@/lib/query-params";
import { buildSearchDocs, searchDocs } from "@/lib/search";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/v1/search?q=…[&types=project,task,note,decision,link][&projectId=prj_… or codename][&limit=50]
// One ranked list across the workspace — the same ranking the command palette uses.
export const GET = handle(async (req) => {
  let query;
  try {
    query = parseSearchQuery(new URL(req.url).searchParams);
  } catch (e) {
    if (e instanceof QueryError) throw new HttpError(400, e.message);
    throw e;
  }
  if (query.projectId) query.projectId = await resolveProjectRef("projectId", query.projectId);
  const s = getStorage();
  const want = (t: string) => !query.types || query.types.includes(t as never);
  const [projects, tasks, notes, decisions, links] = await Promise.all([
    s.listProjects(),
    want("task") ? s.listTasks() : [],
    want("note") ? s.listNotes() : [],
    want("decision") ? s.listDecisions() : [],
    want("link") ? s.listLinks() : [],
  ]);
  const hits = searchDocs(buildSearchDocs({ projects, tasks, notes, decisions, links }), query.q, query);
  return ok(
    hits.map((h) => ({
      type: h.doc.type,
      id: h.doc.id,
      projectId: h.doc.projectId,
      title: h.doc.title,
      meta: h.doc.meta,
      snippet: h.snippet,
      score: Math.round(h.score),
    })),
  );
});
