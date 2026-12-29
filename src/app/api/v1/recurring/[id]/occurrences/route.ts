import { ENUMS, handle, HttpError, idParam, isYmd, notFound, ok, oneOf, readJson, str } from "@/lib/api";
import { currentPeriod, MAX_OCCURRENCE_NOTE } from "@/lib/recurring";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** { status: "done" | "skipped", periodKey?, note? }. Without a periodKey: the period due now. 201 new, 200 replaced. */
export const POST = handle<{ id: string }>(async (req, { id }) => {
  idParam(id, "Recurring item", "rec");
  const b = await readJson(req, { allowed: ["status", "periodKey", "note"] });
  const status = oneOf(b, "status", ENUMS.OCCURRENCE_STATUSES);
  if (!status) throw new HttpError(400, '"status" is required: done or skipped');
  if (b.periodKey !== undefined && !isYmd(b.periodKey as string)) throw new HttpError(400, '"periodKey" must be a calendar date (YYYY-MM-DD)');
  const s = getStorage();
  const item = await s.getRecurring(id);
  if (!item) throw notFound("Recurring item");
  const periodKey = (b.periodKey as string | undefined) ?? currentPeriod(item, new Date());
  if (!periodKey) throw new HttpError(400, `${item.active ? "Nothing is due yet" : "This item is paused, so nothing is due"}: name the day with "periodKey" (YYYY-MM-DD)`);
  const r = await s.markOccurrence(id, { periodKey, status, note: str(b, "note", { max: MAX_OCCURRENCE_NOTE })?.trim() || null });
  if (!r) throw notFound("Recurring item");
  return ok(r.occurrence, r.created ? 201 : 200);
});
