import { ENUMS, handle, notFound, nullableDate, ok, oneOf, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  const d = await getStorage().getDecision(id);
  if (!d) throw notFound("Decision");
  return ok(d);
});

export const PATCH = handle<P>(async (req, { id }) => {
  const b = await readJson(req);
  const d = await getStorage().updateDecision(id, {
    title: b.title === undefined ? undefined : str(b, "title", { required: true, max: 300 }),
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
  if (!(await getStorage().deleteDecision(id))) throw notFound("Decision");
  return ok({ id, deleted: true });
});
