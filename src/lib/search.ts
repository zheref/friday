// Workspace search: one ranking for the command palette, the Search view and GET /api/v1/search.
// Pure and dependency-free, so the browser and the server rank results identically.
//
// Matching, per query token (all tokens must match a document):
//   * a substring of the title scores highest (more at a word start, most at the very start);
//   * otherwise a fuzzy subsequence of the title ("frdy" → "Friday"), scored by contiguity and
//     word starts;
//   * otherwise a substring of the body text (notes, task bodies, decision text, link notes).

import type { Decision, Note, Project, ProjectLink, Task } from "./storage/types";

/**
 * Case- and accent-insensitive form of one character (keeps a 1:1 index mapping for highlights).
 * Only an accent is dropped ("é" → "e"): when the decomposition leaves several letters — a
 * Hangul syllable (감 → ᄀ ᅡ ᆷ), a ligature — the character itself is kept, or distinct words
 * would fold together (감사, 고수 and 가사 all to "ᄀᄉ").
 */
function foldCharUncached(c: string): string {
  const letters = c.normalize("NFKD").replace(/\p{M}/gu, "");
  const f = (letters.length === 1 ? letters : c).toLowerCase();
  return f.length === 1 ? f : c; // "İ" lowercases to two code units: keep the length
}
// Per code unit: at most 65,536 entries, so bounded. Normalizing each char was most of the
// cost of folding non-Latin text (CJK bodies).
const charFolds = new Map<string, string>();
function foldChar(c: string): string {
  let f = charFolds.get(c);
  if (f === undefined) charFolds.set(c, (f = foldCharUncached(c)));
  return f;
}

/** Fold a string for matching. Same length as the input, so match indices map back onto it. */
export function fold(s: string): string {
  // Fast path: ASCII folds to plain lowercase (also length-preserving).
  if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
  // Build from parts and join once: `out += char` per char leaves a rope of one-char pieces
  // (tens of bytes per char) that a cache then retains — 500 × 8 KB bodies held ~220 MB.
  const parts: string[] = [];
  let run = 0; // start of the pending ASCII run
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 128) continue;
    if (run < i) parts.push(s.slice(run, i).toLowerCase());
    parts.push(foldChar(s[i]));
    run = i + 1;
  }
  if (run < s.length) parts.push(s.slice(run).toLowerCase());
  return parts.join("");
}

// Folded long texts (document bodies), so each keystroke doesn't re-fold every document. Keyed by
// the text itself: rebuilt document objects (after any edit) still hit the cache. An LRU (Map
// order, refreshed on every hit) whose room grows with the set being searched: a ranking pass
// walks every document in the same order, so a fixed cap below the document count would make
// each miss evict the next document needed — every keystroke re-folding everything. With room
// for twice the documents, every live body stays; stale texts (from edits) age out first.
// Each entry remembers the pass (ranking or filtering run) that last used it. When full, the
// oldest entry is evicted only if it is COLD — used neither in this pass nor the previous one;
// otherwise the new text is folded without being cached. Plain LRU thrashes on a working set
// just over capacity: a pass walks every document in the same order, so each insert evicts the
// next document needed (501 × 16K-char bodies against a 16M-char budget: 501 misses per
// keystroke). Protecting only the current pass wasn't enough: when the set of bodies a query
// needs changes ("a" → "ab" adds the one whose title stops matching), the first newcomer would
// evict last pass's entries that this pass hasn't reached yet, cascading. Two passes of warmth
// keep the resident set put; the overflow is re-folded, and texts nobody needs age out.
const foldCache = new Map<string, { f: string; pass: number }>();
const FOLD_CACHE_MIN = 4_000;
// Also bounded by weight (characters held, key + folded value): a few huge bodies must not pin
// unbounded memory just because the entry count is small. 16M chars ≈ 32 MB of UTF-16.
const FOLD_CACHE_MAX_CHARS = 16_000_000;
let foldCacheChars = 0;
let foldCacheMax = FOLD_CACHE_MIN;
let foldPass = 0;
// Each user of the cache (search ranking, task filtering) reserves room for its own set, so
// one never evicts the other's working set when they alternate on a keystroke.
const foldReservations = new Map<string, number>();

/**
 * A pass over `n` long texts by `user` begins: make room for them (twice that: edits' stale
 * texts age out first), and start a new pass for the eviction rule above.
 */
export function reserveFoldCache(user: string, n: number) {
  foldPass++;
  foldReservations.set(user, n);
  let total = 0;
  for (const v of foldReservations.values()) total += v;
  foldCacheMax = Math.max(FOLD_CACHE_MIN, 2 * total);
}
/** Folds computed (cache misses) since start: lets tests prove warm searches re-fold nothing. */
export const foldStats = { misses: 0 };
/** What the fold cache holds now (entries, and characters counting key + value). */
export const foldCacheSize = () => ({ entries: foldCache.size, chars: foldCacheChars });

export function foldCached(s: string): string {
  if (s.length < 256) return fold(s);
  const hit = foldCache.get(s);
  if (hit !== undefined) {
    foldCache.delete(s); // refresh: most recently used last
    hit.pass = foldPass;
    foldCache.set(s, hit);
    return hit.f;
  }
  foldStats.misses++;
  const f = fold(s);
  const weight = 2 * s.length;
  if (weight > FOLD_CACHE_MAX_CHARS / 4) return f; // one text that big isn't worth evicting for
  while (foldCache.size >= foldCacheMax || foldCacheChars + weight > FOLD_CACHE_MAX_CHARS) {
    const [old, entry] = foldCache.entries().next().value!;
    if (entry.pass >= foldPass - 1) return f; // the oldest is still warm: don't thrash
    foldCacheChars -= 2 * old.length;
    foldCache.delete(old);
  }
  foldCache.set(s, { f, pass: foldPass });
  foldCacheChars += weight;
  return f;
}

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const isWordStart = (s: string, i: number) => i === 0 || !isWordChar(s[i - 1]) || (/\p{Ll}/u.test(s[i - 1]) && /\p{Lu}/u.test(s[i]));

export interface TokenMatch {
  score: number;
  /** Matched character indices in the ORIGINAL string (for highlighting). */
  indices: number[];
}

/**
 * Score one already-folded token against a text. `folded` must be fold(text). Returns null when
 * the token doesn't match. Substring matches always outrank fuzzy ones.
 */
export function matchToken(token: string, text: string, folded: string = fold(text), { fuzzy = true } = {}): TokenMatch | null {
  if (!token) return { score: 0, indices: [] };
  // Substring: prefer the earliest match that starts a word.
  let best = -1;
  for (let at = folded.indexOf(token); at !== -1; at = folded.indexOf(token, at + 1)) {
    if (best === -1) best = at;
    if (isWordStart(text, at)) {
      best = at;
      break;
    }
  }
  if (best !== -1) {
    const wordStart = isWordStart(text, best);
    const score = 1000 + (best === 0 ? 300 : wordStart ? 150 : 0) + token.length * 10 - Math.min(best, 100) - Math.min(text.length, 200) / 20;
    return { score, indices: Array.from({ length: token.length }, (_, k) => best + k) };
  }
  if (!fuzzy || token.length < 2) return null;
  // Fuzzy subsequence: try a plain left-to-right path and one that prefers word starts (it can
  // dead-end where the plain one succeeds: "frdy" in "Friday dashboard"); keep the better.
  let found: TokenMatch | null = null;
  for (const preferWordStart of [false, true]) {
    const indices = fuzzyPath(token, text, folded, preferWordStart);
    if (!indices) continue;
    const score = fuzzyScore(text, indices, token.length);
    if (score !== null && (!found || score > found.score)) found = { score, indices };
  }
  return found;
}

function fuzzyPath(token: string, text: string, folded: string, preferWordStart: boolean): number[] | null {
  const indices: number[] = [];
  let from = 0;
  for (const ch of token) {
    const next = folded.indexOf(ch, from);
    if (next === -1) return null;
    let at = next;
    if (preferWordStart) {
      // Bounded look-ahead for the same character at a word start.
      for (let j = next; j !== -1 && j < next + 32; j = folded.indexOf(ch, j + 1)) {
        if (isWordStart(text, j)) {
          at = j;
          break;
        }
      }
    }
    indices.push(at);
    from = at + 1;
  }
  return indices;
}

function fuzzyScore(text: string, indices: number[], len: number): number | null {
  // Too scattered to be useful.
  const span = indices[indices.length - 1] - indices[0] + 1;
  if (span > len * 4 + 8) return null;
  let score = 300;
  for (let k = 0; k < indices.length; k++) {
    if (isWordStart(text, indices[k])) score += 25;
    if (k > 0 && indices[k] === indices[k - 1] + 1) score += 15;
    if (k > 0) score -= Math.min(indices[k] - indices[k - 1] - 1, 20);
  }
  return score - Math.min(indices[0], 50);
}

/**
 * The query's terms: every distinct one must match. None is ever dropped (a cap silently
 * ignored words past the eighth); queries are at most 200 characters at every entry point
 * (the palette, the Search view, GET /api/v1/search), so ≤ 100 terms.
 */
export function tokenize(query: string): string[] {
  return [...new Set(fold(query).split(/\s+/).filter(Boolean))];
}

// ---- documents ---------------------------------------------------------------------

export const SEARCH_TYPES = ["project", "task", "note", "decision", "link"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchDoc {
  type: SearchType;
  id: string;
  /** The project this belongs to (a link: its source project). */
  projectId: string;
  /** A link's target project (links belong to both ends when scoping a search). */
  otherProjectId?: string;
  title: string;
  /** Secondary searchable text (body, decision text, link note…). */
  body: string;
  /** Short context shown next to the title (project name, status…). */
  meta: string;
}

export interface SearchData {
  projects: Project[];
  tasks?: Task[];
  notes?: Note[];
  decisions?: Decision[];
  links?: ProjectLink[];
}

const LINK_KIND_LABEL = (k: string) => k.replace(/_/g, " ");

export function buildSearchDocs(data: SearchData): SearchDoc[] {
  const name = new Map(data.projects.map((p) => [p.id, p.name]));
  const docs: SearchDoc[] = [];
  for (const p of data.projects) docs.push({ type: "project", id: p.id, projectId: p.id, title: p.name, body: [p.description, p.codename].filter(Boolean).join("\n"), meta: p.status });
  for (const t of data.tasks ?? []) {
    docs.push({
      type: "task",
      id: t.id,
      projectId: t.projectId,
      title: t.title,
      body: [t.body, ...t.assignees.map((a) => `@${a.name}`), ...t.tickets.map((k) => k.key)].join("\n"),
      meta: name.get(t.projectId) ?? "",
    });
  }
  for (const n of data.notes ?? []) docs.push({ type: "note", id: n.id, projectId: n.projectId, title: n.title, body: n.body, meta: name.get(n.projectId) ?? "" });
  for (const d of data.decisions ?? []) {
    docs.push({
      type: "decision",
      id: d.id,
      projectId: d.projectId,
      title: d.title,
      body: [d.context, d.decision, d.consequences].join("\n"),
      meta: `${name.get(d.projectId) ?? ""} · ${d.status}`,
    });
  }
  for (const l of data.links ?? []) {
    const from = name.get(l.fromProjectId) ?? l.fromProjectId;
    const to = name.get(l.toProjectId) ?? l.toProjectId;
    docs.push({ type: "link", id: l.id, projectId: l.fromProjectId, otherProjectId: l.toProjectId, title: `${from} ${LINK_KIND_LABEL(l.kind)} ${to}`, body: l.note, meta: "link" });
  }
  return docs;
}

// ---- searching -----------------------------------------------------------------------

export interface SearchHit {
  doc: SearchDoc;
  score: number;
  /** Highlight indices into doc.title. */
  titleIndices: number[];
  /** A body excerpt around the first body match ("" when the title alone matched). */
  snippet: string;
  /** Highlight indices into `snippet`. */
  snippetIndices: number[];
}

export interface SearchOptions {
  types?: readonly SearchType[];
  projectId?: string;
  limit?: number;
}

/** Type order for ties: things you jump to most often first. */
const TYPE_WEIGHT: Record<SearchType, number> = { project: 30, task: 20, note: 10, decision: 10, link: 0 };

export function searchDocs(docs: SearchDoc[], query: string, opts: SearchOptions = {}): SearchHit[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  return rankDocs(docs, query, opts).slice(0, limit);
}

/** Every match, ranked (searchDocs without the limit). */
export function rankDocs(docs: SearchDoc[], query: string, opts: Omit<SearchOptions, "limit"> = {}): SearchHit[] {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  reserveFoldCache("search", docs.length);
  const hits: SearchHit[] = [];
  for (const doc of docs) {
    if (opts.types && !opts.types.includes(doc.type)) continue;
    if (opts.projectId && doc.projectId !== opts.projectId && doc.otherProjectId !== opts.projectId) continue;
    const ft = fold(doc.title);
    let fb: string | null = null;
    let score = 0;
    const titleIdx = new Set<number>();
    let bodyAt = -1;
    let ok = true;
    for (const tok of tokens) {
      const m = matchToken(tok, doc.title, ft);
      if (m) {
        score += m.score;
        m.indices.forEach((i) => titleIdx.add(i));
        continue;
      }
      fb ??= foldCached(doc.body);
      const at = fb.indexOf(tok);
      if (at === -1) {
        ok = false;
        break;
      }
      score += 200 - Math.min(at, 100) / 10;
      if (bodyAt === -1) bodyAt = at;
    }
    if (!ok) continue;
    score += TYPE_WEIGHT[doc.type];
    const { snippet, indices } = bodyAt === -1 ? { snippet: "", indices: [] } : makeSnippet(doc.body, tokens, bodyAt);
    hits.push({ doc, score, titleIndices: [...titleIdx].sort((a, b) => a - b), snippet, snippetIndices: indices });
  }
  hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title));
  return hits;
}

/**
 * The Search view's results from ONE ranking pass: the hits to list (of the selected types, at
 * most `limit`) and the per-type counts for the type chips (over every type).
 */
export function searchViewResults(docs: SearchDoc[], query: string, types: readonly SearchType[], limit = 200): { hits: SearchHit[]; counts: Partial<Record<SearchType, number>> } {
  const all = rankDocs(docs, query);
  const counts: Partial<Record<SearchType, number>> = {};
  for (const h of all) counts[h.doc.type] = (counts[h.doc.type] ?? 0) + 1;
  const hits = (types.length ? all.filter((h) => types.includes(h.doc.type)) : all).slice(0, limit);
  return { hits, counts };
}

/** A single-line excerpt around `at` (a folded-body index), with every token occurrence highlighted. */
export function makeSnippet(body: string, tokens: string[], at: number, radius = 60): { snippet: string; indices: number[] } {
  const start = Math.max(0, at - radius);
  const end = Math.min(body.length, at + radius * 2);
  const raw = body.slice(start, end);
  // Collapse runs of whitespace (newlines included) to single spaces.
  let snippet = "";
  for (let i = 0; i < raw.length; i++) {
    const ws = /\s/.test(raw[i]);
    if (ws && (snippet.endsWith(" ") || snippet === "")) continue;
    snippet += ws ? " " : raw[i];
  }
  const lead = start > 0 ? "…" : "";
  const tail = end < body.length ? "…" : "";
  const folded = fold(snippet);
  const indices: number[] = [];
  for (const tok of tokens) {
    for (let i = folded.indexOf(tok); i !== -1; i = folded.indexOf(tok, i + tok.length)) {
      for (let k = 0; k < tok.length; k++) indices.push(lead.length + i + k);
    }
  }
  return { snippet: lead + snippet.trim() + tail, indices: [...new Set(indices)].sort((a, b) => a - b) };
}

/** Split text into [plain, highlighted, plain, …] runs for rendering. */
export function highlightRuns(text: string, indices: number[]): { text: string; hit: boolean }[] {
  if (!indices.length) return [{ text, hit: false }];
  const set = new Set(indices);
  const runs: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    const last = runs[runs.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else runs.push({ text: text[i], hit });
  }
  return runs;
}
