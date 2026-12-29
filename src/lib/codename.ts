// Project codenames: the short public handle a project is known by outside this machine
// (API, CLI, corporate skill). Pure and client-safe. A codename never contains "_", so it can
// never be mistaken for a `prj_…` id: one parameter can carry either.

export const CODENAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const MAX_CODENAME = 63;
export const CODENAME_RULE = "lowercase letters, digits and hyphens, starting with a letter or digit (at most 63 characters)";
const PROJECT_ID_RE = /^prj_[A-Za-z0-9_-]{4,64}$/;

export const isCodename = (v: unknown): v is string => typeof v === "string" && CODENAME_RE.test(v);
export const isProjectId = (v: unknown): v is string => typeof v === "string" && PROJECT_ID_RE.test(v);
/** What a project parameter may hold: a `prj_…` id or a codename. */
export const isProjectRef = (v: unknown): boolean => isProjectId(v) || isCodename(v);

/** "Atlas — sync API" → "atlas-sync-api"; "project" when nothing usable is left. */
export function slugifyCodename(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_CODENAME)
    .replace(/-+$/, "");
  return slug || "project";
}

/** The name's codename, or the first free one of `-2`, `-3`, … when it is taken. */
export function deriveCodename(name: string, taken: (codename: string) => boolean): string {
  const base = slugifyCodename(name);
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, MAX_CODENAME - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
}
