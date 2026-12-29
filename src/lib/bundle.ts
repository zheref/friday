import "server-only";

import { HttpError } from "./api";

/** At most this many ids in ?projectIds= (a query string, not a payload). */
export const MAX_BUNDLE_PROJECTS = 200;
const PROJECT_ID = /^prj_[A-Za-z0-9_-]{4,64}$/;

/** `?projectIds=a,b` → the ids, de-duplicated in the order given; null when absent (= all). */
export function parseProjectIds(raw: string | null): string[] | null {
  if (raw === null) return null;
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, '"projectIds" must list at least one project id (omit it for all projects)');
  if (ids.length > MAX_BUNDLE_PROJECTS) throw new HttpError(400, `"projectIds" lists ${ids.length} projects — at most ${MAX_BUNDLE_PROJECTS}`);
  const bad = ids.find((id) => !PROJECT_ID.test(id));
  if (bad) throw new HttpError(400, `"projectIds": ${JSON.stringify(bad.slice(0, 80))} is not a project id like prj_xxxxxxxx`);
  return ids;
}

