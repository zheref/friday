// A small, strict Markdown parser for previews (task bodies, notes, project overviews).
//
// Safety by construction: the output is a tree of a few known node types, rendered with React
// elements (md-render.ts) — so text is always escaped and there is no path to raw HTML:
//   * HTML in the source is never parsed; "<script>" is just text.
//   * Link targets pass safeHref(): http(s), mailto, and plain relative/fragment URLs only.
//   * Images render as links (never <img>): a note can't make the browser fetch anything.
//   * Nesting depth and per-paragraph work are bounded, so hostile input can't blow the stack
//     or go quadratic.
//
// Supported: ATX headings, paragraphs (line breaks kept), **bold**, *italic*/_italic_,
// ~~strike~~, `code`, fenced code blocks, > quotes, nested - / 1. lists, - [ ] task items,
// GFM pipe tables (with alignment), [links](url), <autolinks>, bare https:// URLs, --- rules.

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong" | "em" | "del"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "br" };

export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  /** null = not a task item. */
  checked: boolean | null;
  /** 0-based source line of the item's marker (for toggling a checkbox). */
  line: number;
  /**
   * Which checkbox on that source line this is (0 = the first), for task items. Several can
   * share a line: "- [ ] a - [ ] b" is an item whose content is a nested task item.
   */
  box: number;
  c: Block[];
}

export type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: "paragraph"; c: Inline[] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

export const MAX_SOURCE = 200_000;
const MAX_BLOCK_DEPTH = 12;
const MAX_INLINE_DEPTH = 8;
/** Widest table rendered; extra columns are dropped. */
export const MAX_TABLE_COLS = 64;
/** Table cells per document; rows past the budget render as plain text. */
export const MAX_TABLE_CELLS = 10_000;
/** Blocks (paragraphs, list items, cells' parents…) per document; the rest renders as plain text. */
export const MAX_BLOCKS = 10_000;
/** Inline nodes (text runs, line breaks, emphasis, links…) per document; past it, plain text. */
export const MAX_INLINES = 20_000;
/** Paragraphs longer than this render as plain text (no inline parsing). */
const MAX_INLINE_SOURCE = 20_000;
/** How far ahead an opening delimiter looks for its closer. */
const SCAN_WINDOW = 1_000;

// ---- links ---------------------------------------------------------------------------

const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);

/**
 * A link target that is safe to put in href, or null. Browsers ignore tabs/newlines/controls
 * inside URLs ("java\nscript:"), so those are removed BEFORE the scheme is checked. Spaces
 * around it are trimmed; spaces inside it are part of the path ("<my file.md>") and are
 * percent-encoded — a space can't make a scheme ("java script:" has a ':' before any '/').
 */
export function safeHref(raw: string): string | null {
  const url = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, "")
    .trim()
    .replace(/ /g, "%20");
  if (!url || url.length > 2048) return null;
  // "\\evil" and "/\evil" are protocol-relative to a browser; "//evil" too.
  if (/^[\\/]{2}/.test(url) || url.startsWith("/\\") || url.startsWith("\\")) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (scheme) {
    if (!SAFE_SCHEMES.has(scheme[1].toLowerCase())) return null;
    if (scheme[1].toLowerCase() !== "mailto") {
      try {
        const u = new URL(url);
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      } catch {
        return null;
      }
    }
    return url;
  }
  // Relative: a ':' before any '/', '?' or '#' would be read as a scheme by some parsers.
  const firstSep = url.search(/[/?#]/);
  const colon = url.indexOf(":");
  if (colon !== -1 && (firstSep === -1 || colon < firstSep)) return null;
  return url;
}

export const isExternalHref = (href: string) => /^(https?:|mailto:)/i.test(href);

// ---- inline ----------------------------------------------------------------------------

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~<>"'$%&,/:;=?@^]/;

function pushText(out: Inline[], v: string) {
  if (!v) return;
  const last = out[out.length - 1];
  if (last?.t === "text") last.v += v;
  else out.push({ t: "text", v });
}

const isAlnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const isBlankChar = (c: string | undefined) => c === " " || c === "\t";
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/**
 * Closer searches for one inline run, linear in total: no opener rescans a window another one
 * already scanned. (Unmatched openers — "*" × 100k, "[" × 100k, "[](" × 5k, "``" of every
 * width — each used to rescan an overlapping window: O(n × window).)
 *
 * - Emphasis closers: whether position j closes `delim` depends only on j's neighbours, never on
 *   the opener, so after a search from `from` finds nothing below `upTo`, a later opener in
 *   that range resumes at `upTo` (dead-range memo).
 * - Code spans: every maximal backtick run is indexed by length once; an opener of n backticks
 *   binary-searches the runs of exactly n.
 * - Brackets and link-destination parens: whether a char is escaped depends only on the
 *   backslashes right before it (odd count = escaped), and those always lie after the opener
 *   (it's "[" or "("), so escapes are opener-independent. With a running depth P over the run,
 *   an opener's match is the first point where P drops below its level: "next smaller value",
 *   computed for every position in one right-to-left pass. (Brackets: see bracket() for the
 *   code-span rule.)
 */
class InlineScan {
  private s: string;
  private dead = new Map<string, { from: number; upTo: number }>();
  private nextAt = new Map<string, { q: number; r: number }>();
  private escaped?: Uint8Array;
  private runs?: Map<number, number[]>;
  private bracketDrop?: Int32Array;
  private scanWork = 0;
  private parenDrop?: Int32Array;
  private spaceAt?: Int32Array;
  constructor(s: string) {
    this.s = s;
  }

  /** s.indexOf(tok, f), memoized for forward-moving queries. */
  next(tok: string, f: number): number {
    const m = this.nextAt.get(tok);
    if (m && m.q <= f && (m.r === -1 || f <= m.r)) return m.r;
    const r = this.s.indexOf(tok, f);
    this.nextAt.set(tok, { q: f, r });
    return r;
  }

  /** The closing `delim` for an opener whose content starts at `from` (flanking rules). */
  emphasisCloser(delim: string, from: number): number {
    const s = this.s;
    const limit = Math.min(s.length, from + SCAN_WINDOW);
    // j === from (empty) is the only opener-dependent rule: skip it by starting one later.
    const d = this.dead.get(delim);
    let start = from + 1;
    if (d && d.from <= start && start < d.upTo) start = d.upTo;
    for (let j = start < limit ? this.next(delim, start) : -1; j !== -1 && j < limit; j = this.next(delim, j + 1)) {
      if (isSpace(s[j - 1])) continue; // closer must not follow whitespace
      if (delim[0] === "_" && isAlnum(s[j + delim.length])) continue; // snake_case_words
      if (s[j - 1] === "\\") continue;
      return j;
    }
    this.dead.set(delim, { from: from + 1, upTo: Math.max(limit, start) });
    return -1;
  }

  /** The closing run of exactly `n` backticks for a code span whose content starts at `from`. */
  codeCloser(n: number, from: number): number {
    const s = this.s;
    if (!this.runs) {
      this.runs = new Map();
      for (let i = 0; i < s.length; ) {
        if (s[i] !== "`") {
          i++;
          continue;
        }
        let k = i;
        while (s[k] === "`") k++;
        let list = this.runs.get(k - i);
        if (!list) this.runs.set(k - i, (list = []));
        list.push(i);
        i = k;
      }
    }
    const list = this.runs.get(n);
    if (!list) return -1;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    const j = list[lo];
    return j !== undefined && j < Math.min(s.length, from + SCAN_WINDOW * 5) ? j : -1;
  }

  /** escaped[y]: s[y] follows an odd run of backslashes. */
  private esc(): Uint8Array {
    if (!this.escaped) {
      const s = this.s;
      const e = new Uint8Array(s.length + 1);
      let run = 0;
      for (let y = 0; y < s.length; y++) {
        e[y] = run & 1;
        run = s[y] === "\\" ? run + 1 : 0;
      }
      this.escaped = e;
    }
    return this.escaped;
  }

  /**
   * For a depth step per char (+1, -1 or 0), drop[x] = the first q > x whose depth P(q) is
   * below P(x), or -1. Right to left with a stack of increasing P: O(n).
   */
  private static drops(n: number, step: (y: number) => number): Int32Array {
    const P = new Int32Array(n + 1);
    for (let y = 0; y < n; y++) P[y + 1] = P[y] + step(y);
    const drop = new Int32Array(n + 1).fill(-1);
    const stack: number[] = [];
    for (let x = n; x >= 0; x--) {
      while (stack.length && P[stack[stack.length - 1]] >= P[x]) stack.pop();
      if (stack.length) drop[x] = stack[stack.length - 1];
      stack.push(x);
    }
    return drop;
  }

  /**
   * Index of the "]" matching the "[" at `open` (within SCAN_WINDOW), or -1 — exactly what
   * scanning from `open` finds: escaped brackets don't count, and a code span (a run of n
   * backticks to the next run of exactly n, as the inline loop reads it) hides its brackets.
   *
   * Linear: bracket depth counting escapes only is precomputed (escapes are opener-independent),
   * and with no backtick between the opener and that answer the scan would find the same thing
   * — the common case, O(1). Only an opener with a backtick in range is scanned for real, and
   * that scanning is bounded by a few times the run's length in total; past it the escape-only
   * answer is used (still a sane match — valid links are never dropped).
   */
  bracket(open: number): number {
    const s = this.s;
    if (!this.bracketDrop) {
      const e = this.esc();
      this.bracketDrop = InlineScan.drops(s.length, (y) => (e[y] ? 0 : s[y] === "[" ? 1 : s[y] === "]" ? -1 : 0));
      this.scanWork = 8 * s.length + 8 * SCAN_WINDOW;
    }
    const limit = Math.min(s.length, open + SCAN_WINDOW);
    // The opener counts whatever its own escape state: depth is 1 just after it.
    const q = this.bracketDrop[open + 1];
    const fast = q !== -1 && q - 1 < limit ? q - 1 : -1;
    const tick = this.next("`", open + 1);
    if (tick === -1 || tick > (fast === -1 ? limit - 1 : fast) || this.scanWork <= 0) return fast;
    let depth = 0;
    let j = open;
    for (; j < limit; j++) {
      const c = s[j];
      if (c === "\\") j++;
      else if (c === "`") {
        // A code span exactly as the inline loop reads one: a run of n backticks closes at the
        // next run of exactly n ("[Use ``](x)`` syntax](/g)": the "](x)" is code, not the end).
        let n = 1;
        while (s[j + n] === "`") n++;
        const close = this.codeCloser(n, j + n);
        j = close !== -1 && close < limit ? close + n - 1 : j + n - 1;
      } else if (c === "[") depth++;
      else if (c === "]" && --depth === 0) break;
    }
    this.scanWork -= Math.min(j, limit) - open + 1;
    return j < limit ? j : -1;
  }

  /** Parse "(url)" or "(url "title")" starting at `open` (the "("). Returns url and end index. */
  linkDest(open: number): { url: string; end: number } | null {
    const s = this.s;
    let j = open + 1;
    while (s[j] === " ") j++;
    let url = "";
    if (s[j] === "<") {
      const close = this.next(">", j + 1);
      if (close === -1 || close - j > 2048) return null;
      url = s.slice(j + 1, close);
      j = close + 1;
    } else {
      const e = this.esc();
      if (!this.parenDrop) {
        this.parenDrop = InlineScan.drops(s.length, (y) => (e[y] ? 0 : s[y] === "(" ? 1 : s[y] === ")" ? -1 : 0));
        const sp = new Int32Array(s.length + 1).fill(-1);
        for (let y = s.length - 1; y >= 0; y--) sp[y] = !e[y] && /\s/.test(s[y]) ? y : sp[y + 1];
        this.spaceAt = sp;
      }
      // Scanning from `start`, the destination ends at the first of: the ")" taking the paren
      // depth below its starting level, an unescaped blank, or the 2,048-char window.
      const start = j;
      const limit = Math.min(s.length, start + 2048);
      const q = this.parenDrop[start];
      const blank = this.spaceAt![start];
      let stop = Math.min(q === -1 ? Infinity : q - 1, blank === -1 ? Infinity : blank);
      if (stop >= limit) {
        // The window ends first. (A backslash at its last char skips one more, as a scan would.)
        stop = limit;
        if (limit - 1 >= start && s[limit - 1] === "\\" && !e[limit - 1]) stop = limit + 1;
      }
      j = stop;
      url = s.slice(start, j);
    }
    while (s[j] === " ") j++;
    if (s[j] === '"' || s[j] === "'") {
      const close = this.next(s[j], j + 1);
      if (close === -1) return null;
      j = close + 1;
      while (s[j] === " ") j++;
    }
    if (s[j] !== ")") return null;
    return { url: url.replace(/\\(.)/g, "$1"), end: j + 1 };
  }
}

const MAX_BARE_URL = 2050;
const URL_STOP = new Set(["<", ">", '"', "'", "`"]);
const URL_TAIL_PUNCT = new Set([".", ",", ";", ":", "!", "?", "*", "_", "~"]);

/**
 * The bare http(s) URL starting at s[i] (at most MAX_BARE_URL chars, up to a blank or one of
 * <>"'`), its tail trimmed, or null. One forward and one backward pass: linear. (The regexes it
 * replaces retried a trailing-punctuation run from every char, and recounted every paren per
 * unbalanced ")" — quadratic in the URL's length.)
 */
export function scanBareUrl(s: string, i: number): string | null {
  return scanBareUrlRun(s, i).url;
}

/**
 * scanBareUrl, plus `runEnd`: where its forward scan stopped (a blank, a stop char, the window's
 * end). Trimming only drops punctuation and ")" — never an "h" — so no later URL can start
 * before runEnd except inside this run; after a rejected URL the caller skips to runEnd, so
 * each char is scanned O(1) times however many "https://" the run repeats.
 */
function scanBareUrlRun(s: string, i: number): { url: string | null; runEnd: number } {
  const head = s.slice(i, i + 8).toLowerCase();
  const n = head.startsWith("https://") ? 8 : head.startsWith("http://") ? 7 : 0;
  if (!n) return { url: null, runEnd: i + 1 };
  const limit = Math.min(s.length, i + MAX_BARE_URL);
  let e = i + n;
  while (e < limit && !URL_STOP.has(s[e]) && !/\s/.test(s[e])) e++;
  const runEnd = e;
  if (e === i + n) return { url: null, runEnd }; // nothing after the scheme
  // Trailing punctuation never belongs to the URL ("see https://x.y.").
  while (e > i + n && URL_TAIL_PUNCT.has(s[e - 1])) e--;
  // Drop unbalanced trailing ")" — "(see https://x.y/z)" shouldn't take the paren.
  let open = 0;
  let close = 0;
  for (let k = i; k < e; k++) {
    if (s[k] === "(") open++;
    else if (s[k] === ")") close++;
  }
  while (s[e - 1] === ")" && open < close) {
    e--;
    close--;
  }
  return { url: s.slice(i, e), runEnd };
}

/** `inLink`: inside an explicit link's label, where no other link may start (no nested <a>). */
function parseInline(s: string, depth = 0, inLink = false): Inline[] {
  const out = parseInlineNodes(s, depth, inLink);
  budget.inlines -= out.length;
  return out;
}

function parseInlineNodes(s: string, depth: number, inLink: boolean): Inline[] {
  const out: Inline[] = [];
  // Out of inline budget: the whole run is one text node (whitespace, newlines included).
  if (budget.inlines <= 0) {
    pushText(out, s);
    return out;
  }
  if (depth >= MAX_INLINE_DEPTH || s.length > MAX_INLINE_SOURCE) {
    const parts = s.split("\n");
    if (parts.length * 2 > budget.inlines) pushText(out, s);
    else
      parts.forEach((part, k) => {
        if (k) out.push({ t: "br" });
        pushText(out, part);
      });
    return out;
  }
  let i = 0;
  let noUrlBefore = 0; // inside a rejected bare-URL run (scanBareUrlRun)
  const scan = new InlineScan(s);
  let buf = "";
  const flush = () => {
    pushText(out, buf);
    buf = "";
  };
  while (i < s.length) {
    // Budget spent (children deduct their own): the rest of this run is plain text.
    if (out.length >= budget.inlines) {
      buf += s.slice(i);
      break;
    }
    const c = s[i];

    if (c === "\\" && i + 1 < s.length) {
      if (s[i + 1] === "\n") {
        flush();
        out.push({ t: "br" });
        i += 2;
        continue;
      }
      if (ESCAPABLE.test(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }
    }

    if (c === "\n") {
      flush();
      out.push({ t: "br" });
      i++;
      continue;
    }

    if (c === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      const fence = "`".repeat(n);
      const close = scan.codeCloser(n, i + n);
      if (close !== -1) {
        let v = s.slice(i + n, close).replace(/\n/g, " ");
        if (v.length > 1 && v.startsWith(" ") && v.endsWith(" ") && v.trim()) v = v.slice(1, -1);
        flush();
        out.push({ t: "code", v });
        i = close + n;
        continue;
      }
      buf += fence;
      i += n;
      continue;
    }

    if (c === "<" && !inLink) {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(s.slice(i, i + 2050));
      if (m) {
        const href = safeHref(m[1]);
        flush();
        if (href) out.push({ t: "link", href, c: [{ t: "text", v: m[1] }] });
        else pushText(out, m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (c === "[" || (c === "!" && s[i + 1] === "[")) {
      const image = c === "!";
      const open = image ? i + 1 : i;
      const close = scan.bracket(open);
      if (close !== -1 && s[close + 1] === "(") {
        const dest = scan.linkDest(close + 1);
        if (dest) {
          const label = s.slice(open + 1, close);
          const href = safeHref(dest.url);
          const children = image ? [{ t: "text" as const, v: label ? `🖼 ${label}` : "🖼 image" }] : parseInline(label, depth + 1, true);
          flush();
          // Inside another link's label, a link is just its label (formatting kept).
          if (href && !inLink) out.push({ t: "link", href, c: children });
          else out.push(...children); // unsafe target: keep the text, drop the link
          i = dest.end;
          continue;
        }
      }
    }

    if ((c === "h" || c === "H") && !inLink && !isAlnum(s[i - 1]) && i >= noUrlBefore) {
      const { url, runEnd } = scanBareUrlRun(s, i);
      const href = url && safeHref(url);
      if (url && href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: url }] });
        i += url.length;
        continue;
      }
      // Rejected (too long, unparseable, nothing after the scheme): the rest of this run is
      // text. Retrying at every "https://" inside it rescanned overlapping 2,050-char windows.
      noUrlBefore = runEnd;
    }

    if (c === "*" || c === "_" || (c === "~" && s[i + 1] === "~")) {
      const double = s[i + 1] === c;
      const delim = c === "~" ? "~~" : double ? c + c : c;
      const after = s[i + delim.length];
      const opens = !isSpace(after) && !(c === "_" && isAlnum(s[i - 1]));
      if (opens) {
        const close = scan.emphasisCloser(delim, i + delim.length);
        if (close !== -1) {
          flush();
          out.push({ t: c === "~" ? "del" : double ? "strong" : "em", c: parseInline(s.slice(i + delim.length, close), depth + 1, inLink) });
          i = close + delim.length;
          continue;
        }
      }
      buf += delim;
      i += delim.length;
      continue;
    }

    buf += c;
    i++;
  }
  flush();
  return out;
}

// ---- blocks ------------------------------------------------------------------------------

interface Line {
  s: string;
  n: number;
}

/**
 * An opening code fence: up to 3 spaces, 3+ backticks or tildes, then an info string with no
 * backtick; its first word is the language. A plain scan, not a regex: the old pattern's
 * overlapping repetitions backtracked quadratically on a long unmatched fence-like line.
 */
function matchFence(s: string): { indent: number; marks: string; lang: string } | null {
  let i = 0;
  while (i < 3 && s[i] === " ") i++;
  const ch = s[i];
  if (ch !== "`" && ch !== "~") return null;
  let j = i;
  while (s[j] === ch) j++;
  if (j - i < 3 || s.indexOf("`", j) !== -1) return null;
  let k = j;
  while (s[k] === " " || s[k] === "\t") k++;
  let e = k;
  while (e < s.length && !/\s/.test(s[e])) e++;
  return { indent: i, marks: s.slice(i, j), lang: s.slice(k, e) };
}
/**
 * An ATX heading: up to 3 spaces, 1–6 "#", then the end or whitespace and the text; trailing
 * whitespace and a closing "#" run (preceded by whitespace) are dropped. A plain scan: the old
 * regex's lazy text group backtracked against the trailing whitespace — quadratic in a run of
 * internal spaces.
 */
export function matchHeading(s: string): { level: number; text: string } | null {
  let i = 0;
  while (i < 3 && s[i] === " ") i++;
  let j = i;
  while (s[j] === "#") j++;
  const level = j - i;
  if (level < 1 || level > 6 || (j < s.length && !isBlankChar(s[j]))) return null;
  let e = s.length;
  while (e > j && isBlankChar(s[e - 1])) e--;
  let b = j;
  while (b < e && isBlankChar(s[b])) b++;
  // A closing "#" run goes only when whitespace separates it from text before it ("# a ##").
  let k = e;
  while (k > b && s[k - 1] === "#") k--;
  if (k < e && k > b && isBlankChar(s[k - 1])) {
    e = k;
    while (e > b && isBlankChar(s[e - 1])) e--;
  }
  return { level, text: s.slice(b, e) };
}
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
/**
 * A list item line: up to 32 spaces, a marker (-, *, + or 1–9 digits then . or ) ), then the end
 * or blanks and the item's text. Returns [line, indent, marker, gap, text] like the regex it
 * replaces. A plain scan: that regex's `(.*)$` can't cross U+2028/U+2029 (JS line terminators),
 * so a marker, a long blank run and such a character backtracked quadratically.
 */
export function matchListItem(s: string): [string, string, string, string, string] | null {
  let i = 0;
  while (i < 32 && s[i] === " ") i++;
  let j = i;
  if (s[j] === "-" || s[j] === "*" || s[j] === "+") j++;
  else {
    while (j - i < 9 && s[j] >= "0" && s[j] <= "9") j++;
    if (j === i || (s[j] !== "." && s[j] !== ")")) return null;
    j++;
  }
  let k = j;
  while (isBlankChar(s[k])) k++;
  if (k === j && j < s.length) return null; // the marker must be followed by blanks or the end
  return [s, s.slice(0, i), s.slice(i, j), s.slice(j, k), s.slice(k)];
}
const SEP_CELL = /^:?-+:?$/;
const trimBlank = (v: string) => {
  let a = 0;
  let b = v.length;
  while (a < b && isBlankChar(v[a])) a++;
  while (b > a && isBlankChar(v[b - 1])) b--;
  return v.slice(a, b);
};

/**
 * A table delimiter row ("| :-- | --: |"): up to 3 spaces, an optional leading and trailing
 * pipe, and cells of :?-+:? (padding allowed). Split-and-check instead of one regex: the old
 * pattern's cell padding and trailing padding overlapped — quadratic in a run of spaces.
 */
export function isTableSep(s: string): boolean {
  let i = 0;
  while (i < 3 && s[i] === " ") i++;
  if (s[i] === "|") i++;
  let rest = trimBlank(s.slice(i));
  if (rest.endsWith("|")) rest = rest.slice(0, -1);
  if (!rest) return false;
  return rest.split("|").every((c) => SEP_CELL.test(trimBlank(c)));
}

const isBlank = (s: string) => !s.trim();
const indentOf = (s: string) => s.length - s.trimStart().length;

function splitRow(row: string): string[] {
  let r = row.trim();
  if (r.startsWith("|")) r = r.slice(1);
  if (r.endsWith("|") && !r.endsWith("\\|")) r = r.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < r.length; i++) {
    if (r[i] === "\\" && r[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (r[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += r[i];
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: Line[], i: number): boolean {
  const head = lines[i]?.s;
  const sep = lines[i + 1]?.s;
  if (!head || !sep || !head.includes("|") || !isTableSep(sep) || !sep.includes("-")) return false;
  return splitRow(head).length === splitRow(sep).length;
}

function startsBlock(lines: Line[], i: number): boolean {
  const s = lines[i].s;
  return matchFence(s) !== null || matchHeading(s) !== null || HR.test(s) || QUOTE.test(s) || matchListItem(s) !== null || isTableStart(lines, i);
}

/**
 * Per-document work budget. Output size is bounded by these, not by the source length alone: a
 * 4 KB table header can otherwise ask for 100k cells, and every rendered node costs the browser.
 * Reset by parseMarkdown (parsing is synchronous, so one module-level budget is safe).
 */
const budget = { cells: MAX_TABLE_CELLS, blocks: MAX_BLOCKS, inlines: MAX_INLINES };
/** Task checkboxes seen so far per source line (reset per document, like the budget). */
const boxesOnLine = new Map<number, number>();

function parseBlocks(lines: Line[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const { s } = lines[i];
    if (isBlank(s)) {
      i++;
      continue;
    }

    // Too deep, or out of budget: everything below renders as one plain-text paragraph.
    if (depth >= MAX_BLOCK_DEPTH || budget.blocks <= 0) {
      out.push({ t: "paragraph", c: [{ t: "text", v: lines.slice(i).map((l) => l.s).join("\n") }] });
      break;
    }

    budget.blocks--;
    const fence = matchFence(s);
    if (fence) {
      const { indent, marks, lang } = fence;
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i].s);
        if (close && close[1][0] === marks[0] && close[1].length >= marks.length) {
          i++;
          break;
        }
        body.push(lines[i].s.slice(Math.min(indent, indentOf(lines[i].s))));
        i++;
      }
      out.push({ t: "code", lang: lang.slice(0, 32), v: body.join("\n") });
      continue;
    }

    const heading = matchHeading(s);
    if (heading) {
      out.push({ t: "heading", level: heading.level as 1 | 2 | 3 | 4 | 5 | 6, c: parseInline(heading.text) });
      i++;
      continue;
    }

    if (HR.test(s)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }

    if (isTableStart(lines, i) && budget.cells >= Math.min(splitRow(s).length, MAX_TABLE_COLS)) {
      const head = splitRow(s).slice(0, MAX_TABLE_COLS);
      const align: Align[] = splitRow(lines[i + 1].s)
        .slice(0, MAX_TABLE_COLS)
        .map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      budget.cells -= head.length;
      i += 2;
      const rows: Inline[][][] = [];
      // Every body row costs a full header's width of cells, however short it is in the source.
      while (i < lines.length && !isBlank(lines[i].s) && lines[i].s.includes("|") && budget.cells >= head.length) {
        const cells = splitRow(lines[i].s);
        rows.push(head.map((_, k) => parseInline(cells[k] ?? "", 1)));
        budget.cells -= head.length;
        i++;
      }
      out.push({ t: "table", align, head: head.map((h) => parseInline(h, 1)), rows });
      continue;
    }

    if (QUOTE.test(s)) {
      const inner: Line[] = [];
      while (i < lines.length && QUOTE.test(lines[i].s)) {
        inner.push({ s: lines[i].s.replace(QUOTE, ""), n: lines[i].n });
        i++;
      }
      out.push({ t: "quote", c: parseBlocks(inner, depth + 1) });
      continue;
    }

    const item = matchListItem(s);
    if (item) {
      const r = parseList(lines, i, depth);
      out.push(r.block);
      i = r.next;
      continue;
    }

    // Paragraph: until a blank line or the start of another block.
    const para: string[] = [s.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i].s) && !startsBlock(lines, i)) {
      para.push(lines[i].s.trim());
      i++;
    }
    out.push({ t: "paragraph", c: parseInline(para.join("\n")) });
  }
  return out;
}

function parseList(lines: Line[], start: number, depth: number): { block: Block; next: number } {
  const first = matchListItem(lines[start].s)!;
  const ordered = /\d/.test(first[2]);
  const kindOf = (marker: string) => (/\d/.test(marker) ? `o${marker.slice(-1)}` : `b${marker}`);
  const kind = kindOf(first[2]);
  const items: ListItem[] = [];
  let i = start;
  let contentIndent = 0;
  let cur: { lines: Line[]; line: number; checked: boolean | null; box: number } | null = null;
  const finish = () => {
    if (cur) items.push({ checked: cur.checked, line: cur.line, box: cur.box, c: parseBlocks(cur.lines, depth + 1) });
    cur = null;
  };

  while (i < lines.length) {
    const line = lines[i];
    const m = matchListItem(line.s);
    // A sibling item: same list kind, indented less than the current item's content.
    if (m && kindOf(m[2]) === kind && (!cur || m[1].length < contentIndent)) {
      // Out of block budget: end the list here; the caller renders the rest as plain text.
      if (cur && budget.blocks <= 0) break;
      finish();
      budget.blocks--;
      const gap = m[3].length;
      contentIndent = m[1].length + m[2].length + (m[4] === "" ? 1 : gap > 4 ? 1 : gap);
      let text = m[4];
      let checked: boolean | null = null;
      const task = /^\[([ xX])\](?:[ \t]+|$)/.exec(text);
      if (task) {
        checked = task[1] !== " ";
        text = text.slice(task[0].length);
      }
      // Checkboxes are numbered per source line in document order: an outer item is created
      // before its content (and any nested item on the same line) is parsed.
      let box = -1;
      if (checked !== null) {
        box = boxesOnLine.get(line.n) ?? 0;
        boxesOnLine.set(line.n, box + 1);
      }
      cur = { lines: [{ s: text, n: line.n }], line: line.n, checked, box };
      i++;
      continue;
    }
    if (!cur) break;
    if (isBlank(line.s)) {
      // Consume the whole run of blank lines in ONE pass (re-scanning it from every blank line
      // was quadratic), then keep it only if the list continues after it.
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j].s)) j++;
      const nextLine = lines[j];
      const nm = nextLine && matchListItem(nextLine.s);
      if (nextLine && (indentOf(nextLine.s) >= contentIndent || (nm && kindOf(nm[2]) === kind && nm[1].length < contentIndent))) {
        // One blank is enough to mark the gap (a loose item); the rest add nothing.
        (cur as { lines: Line[] }).lines.push({ s: "", n: line.n });
        i = j;
        continue;
      }
      break;
    }
    if (indentOf(line.s) >= contentIndent) {
      (cur as { lines: Line[] }).lines.push({ s: line.s.slice(contentIndent), n: line.n });
      i++;
      continue;
    }
    // Lazy continuation of the item's paragraph.
    const prev = (cur as { lines: Line[] }).lines;
    if (!startsBlock(lines, i) && prev.length && !isBlank(prev[prev.length - 1].s)) {
      prev.push({ s: line.s.trim(), n: line.n });
      i++;
      continue;
    }
    break;
  }
  finish();
  const startNum = ordered ? Math.min(Number.parseInt(first[2], 10), 1e9) : 1;
  return { block: { t: "list", ordered, start: startNum, items }, next: i };
}

/** Parse Markdown into blocks. Never throws; input beyond MAX_SOURCE is ignored. */
export function parseMarkdown(src: string): Block[] {
  // CRLF, CR and LF each end one line — the same rule setTaskChecked uses to find a line.
  const text = src.slice(0, MAX_SOURCE).replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
  boxesOnLine.clear();
  budget.cells = MAX_TABLE_CELLS;
  budget.blocks = MAX_BLOCKS;
  budget.inlines = MAX_INLINES;
  return parseBlocks(
    text.split("\n").map((s, n) => ({ s, n })),
    0,
  );
}

// ---- editing helpers -----------------------------------------------------------------------

/**
 * Where each task checkbox on one source line starts (the index of its "["), in order. Walks the
 * line's leading structure the way the parser nests it: quote markers, list markers (each
 * followed by whitespace or the end), and after a list marker an optional "[ ]"/"[x]" box
 * (followed by whitespace or the end), which may itself be followed by another list marker.
 */
export function checkboxColumns(line: string): number[] {
  const out: number[] = [];
  let i = 0;
  for (;;) {
    while (isBlankChar(line[i])) i++;
    if (line[i] === ">") {
      i++;
      continue;
    }
    // A list marker: -, *, + or 1–9 digits followed by . or )
    let j = i;
    if (line[j] === "-" || line[j] === "*" || line[j] === "+") j++;
    else {
      while (j - i < 9 && line[j] >= "0" && line[j] <= "9") j++;
      if (j === i || (line[j] !== "." && line[j] !== ")")) return out;
      j++;
    }
    if (j < line.length && !isBlankChar(line[j])) return out;
    while (isBlankChar(line[j])) j++;
    i = j;
    const isBox = line[i] === "[" && (line[i + 1] === " " || line[i + 1] === "x" || line[i + 1] === "X") && line[i + 2] === "]";
    if (isBox && (i + 3 >= line.length || isBlankChar(line[i + 3]))) {
      out.push(i);
      i += 3;
    }
  }
}

/**
 * Set checkbox number `box` (default the first) on source line `line` (0-based) to `checked`.
 * Lines are split exactly as the parser splits them (CRLF, CR or LF each end a line) and every
 * line ending is preserved. Returns the source unchanged if there is no such checkbox.
 */
export function setTaskChecked(src: string, line: number, checked: boolean, box = 0): string {
  const parts = src.split(/(\r\n|\r|\n)/); // lines at even indexes, their endings between
  const k = line * 2;
  if (line < 0 || k >= parts.length) return src;
  const at = checkboxColumns(parts[k])[box];
  if (at === undefined) return src;
  parts[k] = `${parts[k].slice(0, at + 1)}${checked ? "x" : " "}${parts[k].slice(at + 2)}`;
  return parts.join("");
}
