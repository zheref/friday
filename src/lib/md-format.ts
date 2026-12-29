// Formatting-toolbar transforms for the Markdown editor. Pure: (text, selection) in,
// (text, selection) out — so every button is unit-testable without a DOM.

export type Format = "bold" | "italic" | "code" | "checklist" | "link";

export interface Edit {
  text: string;
  start: number;
  end: number;
}

const PLACEHOLDER: Record<Exclude<Format, "checklist">, string> = {
  bold: "bold text",
  italic: "italic text",
  code: "code",
  link: "link text",
};

/** Wrap the selection in `mark` (or unwrap it if it is already wrapped). */
function wrap({ text, start, end }: Edit, mark: string, placeholder: string): Edit {
  const sel = text.slice(start, end);
  // Already wrapped, inside or outside the selection → unwrap.
  if (sel.length >= mark.length * 2 && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(mark.length, -mark.length);
    return { text: text.slice(0, start) + inner + text.slice(end), start, end: start + inner.length };
  }
  if (text.slice(start - mark.length, start) === mark && text.slice(end, end + mark.length) === mark) {
    return { text: text.slice(0, start - mark.length) + sel + text.slice(end + mark.length), start: start - mark.length, end: end - mark.length };
  }
  const inner = sel || placeholder;
  return {
    text: text.slice(0, start) + mark + inner + mark + text.slice(end),
    start: start + mark.length,
    end: start + mark.length + inner.length,
  };
}

/** Expand a selection to whole lines. */
function lineRange(text: string, start: number, end: number): [number, number] {
  const a = text.lastIndexOf("\n", start - 1) + 1;
  let b = text.indexOf("\n", end > start && text[end - 1] === "\n" ? end - 1 : end);
  if (b === -1) b = text.length;
  return [a, b];
}

const TASK_PREFIX = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\]\s?/;
const LIST_PREFIX = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+/;

function checklist({ text, start, end }: Edit): Edit {
  const [a, b] = lineRange(text, start, end);
  const lines = text.slice(a, b).split("\n");
  const content = lines.filter((l) => l.trim());
  // Every non-empty line already a task → remove the checkboxes; otherwise add them.
  const allTasks = content.length > 0 && content.every((l) => TASK_PREFIX.test(l));
  const out = lines.map((l) => {
    if (!l.trim()) return lines.length === 1 ? "- [ ] " : l;
    if (allTasks) return l.replace(TASK_PREFIX, "$1");
    if (TASK_PREFIX.test(l)) return l;
    if (LIST_PREFIX.test(l)) return l.replace(LIST_PREFIX, "$1- [ ] ");
    return l.replace(/^(\s*)/, "$1- [ ] ");
  });
  const block = out.join("\n");
  const caret = a + block.length;
  return { text: text.slice(0, a) + block + text.slice(b), start: lines.length === 1 ? caret : a, end: caret };
}

function link({ text, start, end }: Edit): Edit {
  const sel = text.slice(start, end);
  const looksLikeUrl = /^https?:\/\/\S+$/i.test(sel);
  if (looksLikeUrl) {
    const label = PLACEHOLDER.link;
    const out = `[${label}](${sel})`;
    return { text: text.slice(0, start) + out + text.slice(end), start: start + 1, end: start + 1 + label.length };
  }
  const label = sel || PLACEHOLDER.link;
  const url = "https://";
  const out = `[${label}](${url})`;
  // Text given → select the URL to type over it; nothing selected → select the label.
  const urlAt = start + label.length + 3;
  return sel
    ? { text: text.slice(0, start) + out + text.slice(end), start: urlAt, end: urlAt + url.length }
    : { text: text.slice(0, start) + out + text.slice(end), start: start + 1, end: start + 1 + label.length };
}

/** The longest run of backticks in `s` (0 if none). */
const longestTicks = (s: string) => Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));

/**
 * Inline code that keeps the selection's own backticks: the delimiter is one backtick longer
 * than the longest run inside, and a space pads both sides when the text starts or ends with a
 * backtick (or has a space at both ends — one of each is stripped when read back). A selection
 * that is exactly one such code span is unwrapped.
 */
function inlineCode(e: Edit): Edit {
  const sel = e.text.slice(e.start, e.end);
  const spaced = sel.length > 1 && sel.startsWith(" ") && sel.endsWith(" ") && !!sel.trim();
  if (!sel.includes("`") && !spaced) return wrap(e, "`", PLACEHOLDER.code);
  const open = /^`+/.exec(sel)?.[0];
  if (open && sel.length > open.length * 2 && sel.endsWith(open) && !sel.endsWith("`" + open)) {
    let inner = sel.slice(open.length, -open.length);
    const runs = inner.match(/`+/g) ?? [];
    if (!runs.some((r) => r.length === open.length)) {
      if (inner.length > 1 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim()) inner = inner.slice(1, -1);
      return { text: e.text.slice(0, e.start) + inner + e.text.slice(e.end), start: e.start, end: e.start + inner.length };
    }
  }
  const fence = "`".repeat(longestTicks(sel) + 1);
  const pad = /^`|`$/.test(sel) || spaced ? " " : "";
  const at = e.start + fence.length + pad.length;
  return { text: e.text.slice(0, e.start) + fence + pad + sel + pad + fence + e.text.slice(e.end), start: at, end: at + sel.length };
}

function code(e: Edit): Edit {
  const sel = e.text.slice(e.start, e.end);
  if (!sel.includes("\n")) return inlineCode(e);
  // Multi-line → fenced block on its own lines.
  const before = e.text.slice(0, e.start);
  const after = e.text.slice(e.end);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const trail = after === "" || after.startsWith("\n") ? "" : "\n";
  const body = sel.replace(/\n$/, "");
  // Longer than any backtick run inside, so a ``` line in the selection can't close it early.
  const fence = "`".repeat(Math.max(3, longestTicks(body) + 1));
  const block = `${lead}${fence}\n${body}\n${fence}${trail}`;
  const at = e.start + lead.length + fence.length + 1;
  return { text: before + block + after, start: at, end: at + body.length };
}

/**
 * The text exactly as a <textarea> holds it: the DOM normalizes CRLF and CR to LF in
 * textarea.value, and selectionStart/End count in THAT text. Every editor operation (formatting,
 * list continuation, preview toggles) must run on this, never on raw CRLF source — or offsets
 * drift by one per earlier line ("a\r\nbc" + select "bc" → "a\r**\nb**c").
 */
export const editorText = (raw: string): string => raw.replace(/\r\n?/g, "\n");

export function applyFormat(kind: Format, e: Edit): Edit {
  const start = Math.max(0, Math.min(e.start, e.end, e.text.length));
  const end = Math.min(e.text.length, Math.max(e.start, e.end));
  const edit = { text: e.text, start, end };
  switch (kind) {
    case "bold":
      return wrap(edit, "**", PLACEHOLDER.bold);
    case "italic":
      return wrap(edit, "*", PLACEHOLDER.italic);
    case "code":
      return code(edit);
    case "checklist":
      return checklist(edit);
    case "link":
      return link(edit);
  }
}
