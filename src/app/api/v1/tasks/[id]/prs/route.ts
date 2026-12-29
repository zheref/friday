import { externalUrl, handle, HttpError, idParam, notFound, ok, readJson, str } from "@/lib/api";
import { isPrKey, MAX_PR_KEY, MAX_PR_TITLE, parsePrUrl } from "@/lib/prs";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  const list = await getStorage().listPrs(id);
  if (!list) throw notFound("Task");
  return ok(list);
});

/** { url, key?, title? }. Provider and key come from the URL; it is stored as sent, never fetched. */
export const POST = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const b = await readJson(req, { allowed: ["url", "key", "title"], links: ["url", "key"] });
  const url = externalUrl(b);
  const parsed = parsePrUrl(url)!; // null only for a URL externalUrl() refuses
  const key = str(b, "key", { max: MAX_PR_KEY })?.trim() || parsed.key;
  if (!isPrKey(key)) throw new HttpError(400, '"key" must be a short reference without spaces, like api#42');
  const pr = await getStorage().addPr(id, { provider: parsed.provider, key, url, title: str(b, "title", { max: MAX_PR_TITLE })?.trim() || null });
  if (!pr) throw notFound("Task");
  return ok(pr, 201);
});
