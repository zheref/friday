import { ENUMS, HttpError, handle, idParam, notFound, ok, oneOf, readJson, str } from "@/lib/api";
import { assertAllowedByDenylist } from "@/lib/denylist";
import { getStorage } from "@/lib/storage";
import { isTicketUrl, MAX_TICKET_TITLE, MAX_TICKET_URL, parseTicketReference, TICKET_HINT } from "@/lib/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id }) => {
  idParam(id, "Task", "tsk");
  const tickets = await getStorage().listTickets(id);
  if (!tickets) throw notFound("Task");
  return ok(tickets);
});

/** { input, title? } — a pasted key or URL — or, explicitly, { provider, key, url?, title? }. */
export const POST = handle<P>(async (req, { id }) => {
  idParam(id, "Task", "tsk");
  const b = await readJson(req, { allowed: ["input", "provider", "key", "url", "title"] });
  const explicit = b.provider !== undefined || b.key !== undefined || b.url !== undefined;
  if (b.input !== undefined && explicit) throw new HttpError(400, 'Send either "input" or "provider" + "key" (+ "url"), not both');
  if (b.input === undefined && !explicit) throw new HttpError(400, `"input" is required: ${TICKET_HINT}`);

  const field = explicit ? "key" : "input";
  const provider = oneOf(b, "provider", ENUMS.TICKET_PROVIDERS);
  if (explicit && !provider) throw new HttpError(400, '"provider" is required with "key"');
  const ref = parseTicketReference(str(b, field, { required: true, max: MAX_TICKET_URL }));
  if (!ref) throw new HttpError(400, `"${field}" must be ${TICKET_HINT}`);
  if (provider && ref.provider !== provider) throw new HttpError(400, `"key" is not a ${provider} ticket`);
  const url = str(b, "url", { max: MAX_TICKET_URL })?.trim();
  if (url && !isTicketUrl(url)) throw new HttpError(400, '"url" must be an http(s) URL without credentials');

  assertAllowedByDenylist(ref); // parsing decodes: "ac%6De.test" in the input is "acme.test" here

  const ticket = await getStorage().addTicket(id, {
    provider: ref.provider,
    key: ref.key,
    url: url || ref.url,
    title: str(b, "title", { max: MAX_TICKET_TITLE })?.trim() || null,
  });
  if (!ticket) throw notFound("Task");
  return ok(ticket, 201);
});
