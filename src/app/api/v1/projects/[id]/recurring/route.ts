import { handle, HttpError, ok, projectParam, readJson, RECURRING_FIELDS, recurringFields, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = handle<P>(async (_req, { id: ref }) => ok(await getStorage().listRecurring({ projectId: await projectParam(ref) })));

export const POST = handle<P>(async (req, { id: ref }) => {
  const projectId = await projectParam(ref);
  const b = await readJson(req, { allowed: RECURRING_FIELDS });
  const title = str(b, "title", { required: true, max: 300 });
  const { cadence, ...fields } = recurringFields(b);
  if (!cadence) throw new HttpError(400, '"cadence" is required: daily, weekly or monthly');
  return ok(await getStorage().createRecurring({ projectId, title, cadence, ...fields }), 201);
});
