import { handle, idParam, isYmd, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Undo: the period is open again. */
export const DELETE = handle<{ id: string; periodKey: string }>(async (_req, { id, periodKey }) => {
  idParam(id, "Recurring item", "rec");
  if (!isYmd(periodKey) || !(await getStorage().clearOccurrence(id, periodKey))) throw notFound("Occurrence");
  return ok({ id, periodKey, deleted: true });
});
