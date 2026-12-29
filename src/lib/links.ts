// Cross-project link wording and duplicate rules. Pure and client-safe: the storage adapter
// and the Links section agree on what counts as "already linked".
import type { LinkKind, ProjectLink } from "./storage/types";

/** Kinds that read the same both ways: A relates to B ⇔ B relates to A. */
export const SYMMETRIC_LINK_KINDS: ReadonlySet<string> = new Set<LinkKind>(["relates_to", "duplicates"]);

/** "This project <verb> <other>" — outgoing. */
export const LINK_VERB: Record<LinkKind, string> = {
  relates_to: "relates to",
  depends_on: "depends on",
  blocks: "blocks",
  duplicates: "duplicates",
  parent_of: "is the parent of",
};

/** "This project <verb> <other>" — incoming (the inverse relationship, from this side). */
export const LINK_INVERSE_VERB: Record<LinkKind, string> = {
  relates_to: "relates to",
  depends_on: "is depended on by",
  blocks: "is blocked by",
  duplicates: "duplicates",
  parent_of: "is a child of",
};

export type LinkDirection = "out" | "in";

/** The relationship as read from the current project: "depends on", "is blocked by"… */
export const linkLabel = (kind: LinkKind, dir: LinkDirection) => (dir === "out" ? LINK_VERB : LINK_INVERSE_VERB)[kind];

/** The existing link a new from → to (kind) link would duplicate, if any. */
export function findDuplicateLink(
  links: Pick<ProjectLink, "id" | "fromProjectId" | "toProjectId" | "kind">[],
  from: string,
  to: string,
  kind: LinkKind,
) {
  return (
    links.find(
      (l) =>
        l.kind === kind &&
        ((l.fromProjectId === from && l.toProjectId === to) || (SYMMETRIC_LINK_KINDS.has(kind) && l.fromProjectId === to && l.toProjectId === from)),
    ) ?? null
  );
}

/** Why from → to (kind) can't be linked, or null. */
export function linkProblem(links: Parameters<typeof findDuplicateLink>[0], from: string, to: string, kind: LinkKind): string | null {
  if (!to) return "Choose a project to link";
  if (from === to) return "A project cannot link to itself";
  if (findDuplicateLink(links, from, to, kind)) return `Already linked (${LINK_VERB[kind]})`;
  return null;
}
