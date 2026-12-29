import { externalUrl, handle, idParam, notFound, ok, readJson, str } from "@/lib/api";
import { MAX_SESSION_LABEL } from "@/lib/external-url";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  const list = await getStorage().listSessions(id);
  if (!list) throw notFound("Task");
  return ok(list);
});

/** { url, label? }. The URL is a canonical link: stored as sent, never fetched. */
export const POST = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const b = await readJson(req, { allowed: ["url", "label"], links: ["url"] });
  const session = await getStorage().addSession(id, { url: externalUrl(b), label: str(b, "label", { max: MAX_SESSION_LABEL })?.trim() || null });
  if (!session) throw notFound("Task");
  return ok(session, 201);
});
