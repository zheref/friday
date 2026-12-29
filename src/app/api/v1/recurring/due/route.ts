import { handle, HttpError, ok, queryProject } from "@/lib/api";
import { addDays, ymdIn } from "@/lib/dates";
import { DUE_WINDOWS, dueOccurrences, type DueWindow, LOOKBACK_DAYS } from "@/lib/recurring";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?window=today|week (default today) &projectId= : what active items have due, each day read in its item's own timezone. */
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const window = url.searchParams.get("window") ?? "today";
  if (!(DUE_WINDOWS as readonly string[]).includes(window)) throw new HttpError(400, `"window" must be one of: ${DUE_WINDOWS.join(", ")}`);
  const projectId = await queryProject(url);
  const now = new Date();
  const s = getStorage();
  // Two extra days: a timezone can be a day behind UTC.
  const [items, occurrences] = await Promise.all([s.listRecurring({ projectId }), s.listOccurrences({ projectId, since: addDays(ymdIn(now, "UTC"), -LOOKBACK_DAYS - 2) })]);
  return ok(dueOccurrences(items, occurrences, now, window as DueWindow));
});
