import { handle, idParam, notFound, ok } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = handle<{ id: string; ticketId: string }>(async (_req, { id, ticketId }) => {
  idParam(id, "Task", "tsk");
  idParam(ticketId, "Ticket", "tkt");
  if (!(await getStorage().removeTicket(id, ticketId))) throw notFound("Ticket");
  return ok({ id: ticketId, deleted: true });
});
