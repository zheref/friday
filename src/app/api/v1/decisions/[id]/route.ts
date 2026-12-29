import { ENUMS, handle, idParam, notFound, nullableDate, ok, oneOf, readJson, requiredIfPresent, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Decision", "dec");
  const d = await getStorage().getDecision(id);
  if (!d) throw notFound("Decision");
  return ok(d);
});

export const PATCH = handle<P>(async (req, { id }) => {
  idParam(id, "Decision", "dec");
  const b = await readJson(req, { allowed: ["title", "status", "context", "decision", "consequences", "decidedAt"] });
  const d = await getStorage().updateDecision(id, {
    title: requiredIfPresent(b, "title", 300),
    status: oneOf(b, "status", ENUMS.DECISION_STATUSES),
    context: str(b, "context"),
    decision: str(b, "decision"),
    consequences: str(b, "consequences"),
    decidedAt: nullableDate(b, "decidedAt"),
  });
  if (!d) throw notFound("Decision");
  return ok(d);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Decision", "dec");
  if (!(await getStorage().deleteDecision(id))) throw notFound("Decision");
  return ok({ id, deleted: true });
});
