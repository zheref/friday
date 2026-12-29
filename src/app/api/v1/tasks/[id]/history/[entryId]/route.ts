import { ENUMS, handle, idParam, notFound, ok, oneOf, readJson, requiredIfPresent } from "@/lib/api";
import { MAX_HISTORY_BODY } from "@/lib/history";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string; entryId: string };

export const PATCH = handle<P>(async (req, { id, entryId }) => {
  idParam(id, "Task", "tsk");
  idParam(entryId, "History entry", "hst");
  const b = await readJson(req, { allowed: ["kind", "body"] });
  const entry = await getStorage().updateHistory(id, entryId, {
    kind: oneOf(b, "kind", ENUMS.USER_HISTORY_KINDS),
    body: requiredIfPresent(b, "body", MAX_HISTORY_BODY),
  });
  if (!entry) throw notFound("History entry");
  return ok(entry);
});

/** Soft delete: the entry keeps its place in ?includeDeleted=1 and in backups. */
export const DELETE = handle<P>(async (_req, { id, entryId }) => {
  idParam(id, "Task", "tsk");
  idParam(entryId, "History entry", "hst");
  if (!(await getStorage().deleteHistory(id, entryId))) throw notFound("History entry");
  return ok({ id: entryId, deleted: true });
});
