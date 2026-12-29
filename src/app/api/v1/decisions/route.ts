import { ENUMS, handle, nullableDate, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  return ok(await getStorage().listDecisions({ projectId: url.searchParams.get("projectId") ?? undefined }));
});

export const POST = handle(async (req) => {
  const b = await readJson(req);
  const d = await getStorage().createDecision({
    projectId: str(b, "projectId", { required: true }),
    title: str(b, "title", { required: true, max: 300 }),
    status: oneOf(b, "status", ENUMS.DECISION_STATUSES),
    context: str(b, "context"),
    decision: str(b, "decision"),
    consequences: str(b, "consequences"),
    decidedAt: nullableDate(b, "decidedAt"),
  });
  return ok(d, 201);
});
