import { handle, idParam, notFound, ok, readJson, RECURRING_FIELDS, recurringFields, requiredIfPresent } from "@/lib/api";
import { itemTimeline } from "@/lib/recurring";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

/** The item with its history (every period done or skipped, newest first) and its timeline (those, plus what is missed, due and next). */
export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Recurring item", "rec");
  const s = getStorage();
  const item = await s.getRecurring(id);
  if (!item) throw notFound("Recurring item");
  const history = await s.listOccurrences({ recurringItemId: id });
  return ok({ ...item, history, timeline: itemTimeline(item, history, new Date()) });
});

export const PATCH = handle<P>(async (req, { id }) => {
  idParam(id, "Recurring item", "rec");
  const b = await readJson(req, { allowed: RECURRING_FIELDS });
  const item = await getStorage().updateRecurring(id, { title: requiredIfPresent(b, "title", 300), ...recurringFields(b) });
  if (!item) throw notFound("Recurring item");
  return ok(item);
});

export const DELETE = handle<P>(async (_req, { id }) => {
  idParam(id, "Recurring item", "rec");
  if (!(await getStorage().deleteRecurring(id))) throw notFound("Recurring item");
  return ok({ id, deleted: true });
});
