// Render parsed Markdown (md-parse.ts) as React elements. Plain .ts with createElement (no JSX)
// so node:test can render it to static markup and assert on the exact HTML produced.
//
// Only a fixed allowlist of elements and attributes is ever created; text always goes through
// React's escaping; hrefs were already vetted by safeHref().

import { createElement as h, type ReactNode } from "react";

import { type Block, type Inline, isExternalHref, type ListItem, parseMarkdown } from "./md-parse";

export interface RenderOptions {
  /** Make task checkboxes interactive: called with the item's source line and its new state. */
  onToggleTask?: (line: number, checked: boolean, box: number) => void;
}

const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
const ALIGN_CLASS = { left: "text-left", center: "text-center", right: "text-right" } as const;

function inline(nodes: Inline[], key = "i"): ReactNode[] {
  return nodes.map((n, k) => {
    const id = `${key}.${k}`;
    switch (n.t) {
      case "text":
        return n.v;
      case "br":
        return h("br", { key: id });
      case "code":
        return h("code", { key: id }, n.v);
      case "strong":
      case "em":
      case "del":
        return h(n.t, { key: id }, inline(n.c, id));
      case "link":
        return isExternalHref(n.href)
          ? h("a", { key: id, href: n.href, target: "_blank", rel: "noopener noreferrer nofollow", referrerPolicy: "no-referrer" }, inline(n.c, id))
          : h("a", { key: id, href: n.href }, inline(n.c, id));
    }
  });
}

function listItem(item: ListItem, key: string, opts: RenderOptions): ReactNode {
  // Tight items (a single paragraph) render their text directly, without a <p>.
  if (item.checked === null) {
    const content = item.c.length === 1 && item.c[0].t === "paragraph" ? inline(item.c[0].c, key) : blocks(item.c, opts, key);
    return h("li", { key }, content);
  }
  const box = h("input", {
    type: "checkbox",
    checked: item.checked,
    ...(opts.onToggleTask
      ? { onChange: () => opts.onToggleTask!(item.line, !item.checked, item.box), "aria-label": item.checked ? "Mark not done" : "Mark done" }
      : { readOnly: true, disabled: true }),
  });
  // The label holds the checkbox and the item's first paragraph; nested blocks follow it.
  const [first, ...rest] = item.c;
  const head = first?.t === "paragraph" ? inline(first.c, `${key}.l`) : [];
  const tail = first?.t === "paragraph" ? rest : item.c;
  return h("li", { key, className: "task" }, h("label", null, box, head), blocks(tail, opts, key));
}

function blocks(nodes: Block[], opts: RenderOptions, key = "b"): ReactNode[] {
  return nodes.map((b, k) => {
    const id = `${key}.${k}`;
    switch (b.t) {
      case "heading":
        return h(HEADING_TAGS[b.level - 1], { key: id }, inline(b.c, id));
      case "paragraph":
        return h("p", { key: id }, inline(b.c, id));
      case "code":
        return h("pre", { key: id }, h("code", b.lang ? { "data-lang": b.lang } : null, b.v));
      case "quote":
        return h("blockquote", { key: id }, blocks(b.c, opts, id));
      case "hr":
        return h("hr", { key: id });
      case "list": {
        const items = b.items.map((it, j) => listItem(it, `${id}.${j}`, opts));
        const cls = b.items.some((it) => it.checked !== null) ? "contains-task-list" : undefined;
        return b.ordered
          ? h("ol", { key: id, start: b.start !== 1 ? b.start : undefined, className: cls }, items)
          : h("ul", { key: id, className: cls }, items);
      }
      case "table":
        return h(
          "div",
          { key: id, className: "table-wrap" },
          h(
            "table",
            null,
            h("thead", null, h("tr", null, b.head.map((c, j) => h("th", { key: j, className: b.align[j] ? ALIGN_CLASS[b.align[j]!] : undefined }, inline(c, `${id}.h${j}`))))),
            h(
              "tbody",
              null,
              b.rows.map((row, r) =>
                h("tr", { key: r }, row.map((c, j) => h("td", { key: j, className: b.align[j] ? ALIGN_CLASS[b.align[j]!] : undefined }, inline(c, `${id}.${r}.${j}`)))),
              ),
            ),
          ),
        );
    }
  });
}

/** Markdown source → React nodes. */
export function renderMarkdown(src: string, opts: RenderOptions = {}): ReactNode[] {
  return blocks(parseMarkdown(src), opts);
}
