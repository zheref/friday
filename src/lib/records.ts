// Quick filtering and sorting for the Notes and Decisions sections. Pure and client-safe.
import { fold, tokenize } from "./search";
import type { Decision, DecisionStatus, Note } from "./storage/types";

export const NOTE_SORTS = ["updated", "created", "title"] as const;
export type NoteSort = (typeof NOTE_SORTS)[number];
export const DECISION_SORTS = ["decided", "title", "status"] as const;
export type DecisionSort = (typeof DECISION_SORTS)[number];

export const SORT_LABEL: Record<NoteSort | DecisionSort, string> = {
  updated: "Recently updated",
  created: "Newest first",
  title: "Title A–Z",
  decided: "Recently decided",
  status: "Status",
};

/** Every query term appears (accent- and case-insensitively) in one of the texts. */
export function matchesQuery(query: string, ...texts: string[]): boolean {
  const terms = tokenize(query);
  if (!terms.length) return true;
  const hay = fold(texts.join("\n"));
  return terms.every((t) => hay.includes(t));
}

const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });

export function filterNotes(notes: Note[], query: string, sort: NoteSort): Note[] {
  const hits = notes.filter((n) => matchesQuery(query, n.title, n.body));
  const cmp: Record<NoteSort, (a: Note, b: Note) => number> = {
    updated: (a, b) => desc(a.updatedAt, b.updatedAt),
    created: (a, b) => desc(a.createdAt, b.createdAt),
    title: byTitle,
  };
  return hits.sort((a, b) => cmp[sort](a, b) || byId(a, b));
}

const STATUS_RANK: Record<DecisionStatus, number> = { proposed: 0, accepted: 1, superseded: 2, rejected: 3 };

export function filterDecisions(decisions: Decision[], query: string, sort: DecisionSort, status: DecisionStatus | "all" = "all"): Decision[] {
  const hits = decisions.filter((d) => (status === "all" || d.status === status) && matchesQuery(query, d.title, d.context, d.decision, d.consequences));
  const when = (d: Decision) => d.decidedAt ?? d.createdAt;
  const cmp: Record<DecisionSort, (a: Decision, b: Decision) => number> = {
    decided: (a, b) => desc(when(a), when(b)),
    title: byTitle,
    status: (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || desc(when(a), when(b)),
  };
  return hits.sort((a, b) => cmp[sort](a, b) || byId(a, b));
}
