import {
  assignees, csvParam, ENUMS, HttpError, handle, nullableDate, ok, oneOf, parseAssignee, queryId, readJson, requiredId, str,
} from "@/lib/api";
import { ASSIGNEE_KINDS, type AssigneeKind, getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TASK_FIELDS = ["projectId", "title", "body", "status", "priority", "deadline", "assignees"] as const;

export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const a = url.searchParams.get("assignee");
  let assignee;
  // ?assignee=agent (any agent) | agent:claude | person:Ana | self
  if (a) {
    if (a.includes(":")) assignee = parseAssignee(a);
    else if ((ASSIGNEE_KINDS as readonly string[]).includes(a)) assignee = { kind: a as AssigneeKind };
    else throw new HttpError(400, `"assignee" must be a kind (${ASSIGNEE_KINDS.join(", ")}) or kind:name`);
  }
  const q = url.searchParams.get("q") ?? undefined;
  if (q && q.length > 200) throw new HttpError(400, '"q" exceeds 200 characters');
  return ok(
    await getStorage().listTasks({
      projectId: queryId(url, "projectId", "prj"),
      status: csvParam(url, "status", ENUMS.TASK_STATUSES),
      assignee,
      q,
    }),
  );
});

export const POST = handle(async (req) => {
  const b = await readJson(req, { allowed: TASK_FIELDS });
  const task = await getStorage().createTask({
    projectId: requiredId(b, "projectId", "prj"),
    title: str(b, "title", { required: true, max: 300 }),
    body: str(b, "body"),
    status: oneOf(b, "status", ENUMS.TASK_STATUSES),
    priority: oneOf(b, "priority", ENUMS.TASK_PRIORITIES),
    deadline: nullableDate(b, "deadline"),
    assignees: assignees(b),
  });
  return ok(task, 201);
});
