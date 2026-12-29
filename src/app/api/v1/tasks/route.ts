import { assignees, csvParam, ENUMS, handle, nullableDate, ok, oneOf, parseAssignee, readJson, str } from "@/lib/api";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const a = url.searchParams.get("assignee");
  return ok(
    await getStorage().listTasks({
      projectId: url.searchParams.get("projectId") ?? undefined,
      status: csvParam(url, "status", ENUMS.TASK_STATUSES),
      // ?assignee=agent (any agent) | agent:claude | person:Ana | self
      assignee: a ? (a.includes(":") ? parseAssignee(a) : { kind: parseAssignee(`${a}:any`).kind }) : undefined,
      q: url.searchParams.get("q") ?? undefined,
    }),
  );
});

export const POST = handle(async (req) => {
  const b = await readJson(req);
  const task = await getStorage().createTask({
    projectId: str(b, "projectId", { required: true }),
    title: str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
    status: oneOf(b, "status", ENUMS.TASK_STATUSES),
    priority: oneOf(b, "priority", ENUMS.TASK_PRIORITIES),
    deadline: nullableDate(b, "deadline"),
    assignees: assignees(b),
  });
  return ok(task, 201);
});
