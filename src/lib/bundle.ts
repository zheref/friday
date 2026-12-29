import "server-only";

import { isProjectRef } from "./codename";
import { HttpError } from "./http-error";

/** At most this many ids in ?projectIds= (a query string, not a payload). */
export const MAX_BUNDLE_PROJECTS = 200;

/** `?projectIds=a,b` → the ids and/or codenames, de-duplicated in the order given; null when absent (= all). */
export function parseProjectIds(raw: string | null): string[] | null {
  if (raw === null) return null;
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, '"projectIds" must list at least one project id (omit it for all projects)');
  if (ids.length > MAX_BUNDLE_PROJECTS) throw new HttpError(400, `"projectIds" lists ${ids.length} projects — at most ${MAX_BUNDLE_PROJECTS}`);
  const bad = ids.find((id) => !isProjectRef(id));
  if (bad) throw new HttpError(400, `"projectIds": ${JSON.stringify(bad.slice(0, 80))} is not a project id like prj_xxxxxxxx or a codename`);
  return ids;
}
