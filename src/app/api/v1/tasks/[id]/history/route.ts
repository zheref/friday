import { csvParam, ENUMS, HttpError, handle, idParam, notFound, ok, oneOf, readJson, str } from "@/lib/api";
import { MAX_HISTORY_BODY, MAX_HISTORY_LIMIT } from "@/lib/history";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

/**
 * Newest first. ?kind=blocker,update  ?limit=1..500 (default: all)  ?includeDeleted=1
 * ?summary=1 answers { entries, blockers } instead: every live entry counted, every blocker listed.
 */
export const GET = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const url = new URL(req.url);
  if (["1", "true"].includes(url.searchParams.get("summary") ?? "")) {
    const summary = await getStorage().historySummary(id);
    if (!summary) throw notFound("Task");
    return ok(summary);
  }
  const raw = url.searchParams.get("limit");
  if (raw !== null && (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_HISTORY_LIMIT)) {
    throw new HttpError(400, `"limit" must be an integer from 1 to ${MAX_HISTORY_LIMIT}`);
  }
  const entries = await getStorage().listHistory(id, {
    kind: csvParam(url, "kind", ENUMS.HISTORY_KINDS),
    limit: raw === null ? undefined : Number(raw),
    includeDeleted: ["1", "true"].includes(url.searchParams.get("includeDeleted") ?? ""),
  });
  if (!entries) throw notFound("Task");
  return ok(entries);
});

export const POST = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const b = await readJson(req, { allowed: ["kind", "body"] });
  const entry = await getStorage().addHistory(id, {
    kind: oneOf(b, "kind", ENUMS.USER_HISTORY_KINDS),
    body: str(b, "body", { required: true, max: MAX_HISTORY_BODY }),
  });
  if (!entry) throw notFound("Task");
  return ok(entry, 201);
});
