import { ENUMS, handle, nullableDate, ok, oneOf, queryId, readJson, requiredId, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  return ok(await getStorage().listDecisions({ projectId: queryId(new URL(req.url), "projectId", "prj") }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: ["projectId", "title", "status", "context", "decision", "consequences", "decidedAt"] });
  const d = await getStorage().createDecision({
    projectId: requiredId(b, "projectId", "prj"),
    title: str(b, "title", { required: true, max: 300 }),
    status: oneOf(b, "status", ENUMS.DECISION_STATUSES),
    context: str(b, "context"),
    decision: str(b, "decision"),
    consequences: str(b, "consequences"),
    decidedAt: nullableDate(b, "decidedAt"),
  });
  return ok(d, 201);
});
