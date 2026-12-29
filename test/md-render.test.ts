import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { applyFormat } from "../src/lib/md-format.ts";
import { parseMarkdown, safeHref, setTaskChecked } from "../src/lib/md-parse.ts";
import { renderMarkdown } from "../src/lib/md-render.ts";

const html = (src: string, opts = {}) => renderToStaticMarkup(createElement("div", null, ...renderMarkdown(src, opts)));

// React escapes "<", ">" and quotes in text, so every raw "<…>" in the output is a real element.
const realTags = (out: string) => [...out.matchAll(/<\/?([a-z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>/g)];
/** Every element name in the output. */
const tags = (out: string) => [...new Set(realTags(out).map((m) => m[1]))].sort();
/** Every attribute name on a real element. */
const attrs = (out: string) => [...new Set(realTags(out).flatMap((m) => [...m[2].replace(/="[^"]*"/g, "").matchAll(/[a-zA-Z-]+/g)].map((a) => a[0])))].sort();
const decode = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** Every href as the browser will read it. */
const hrefs = (out: string) => realTags(out).flatMap((m) => [...m[2].matchAll(/href="([^"]*)"/g)].map((h) => decode(h[1])));

/** Does following `href` from a page on this app stay on http(s)/mailto, on an origin it names openly? */
function safeTarget(href: string): boolean {
  const base = "http://friday.local/app/";
  const u = new URL(href, base);
  if (!["http:", "https:", "mailto:"].includes(u.protocol)) return false;
  // A relative href must stay on our own origin (no protocol-relative escape).
  if (!/^(https?:|mailto:)/i.test(href)) return u.origin === "http://friday.local";
  return true;
}

const ALLOWED_TAGS = new Set([
  "div", "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "del", "code", "pre", "blockquote", "hr",
  "ul", "ol", "li", "label", "input", "a", "table", "thead", "tbody", "tr", "th", "td",
]);
const ALLOWED_ATTRS = new Set(["referrerPolicy", "href", "target", "rel", "class", "type", "checked", "disabled", "readOnly", "start", "data-lang", "aria-label"]);

describe("markdown preview: supported syntax", () => {
  test("headings, emphasis, inline code, strike", () => {
    assert.equal(html("# Title **bold** *it* `x<y` ~~old~~"), "<div><h1>Title <strong>bold</strong> <em>it</em> <code>x&lt;y</code> <del>old</del></h1></div>");
    assert.equal(html("###### six"), "<div><h6>six</h6></div>");
    assert.equal(html("####### seven"), "<div><p>####### seven</p></div>");
  });

  test("paragraph line breaks are kept; blank lines split paragraphs", () => {
    assert.equal(html("one\ntwo\n\nthree"), "<div><p>one<br/>two</p><p>three</p></div>");
  });

  test("snake_case words and lone asterisks stay literal", () => {
    assert.equal(html("use snake_case_names and 2 * 3 * 4"), "<div><p>use snake_case_names and 2 * 3 * 4</p></div>");
  });

  test("bullet, ordered and nested lists", () => {
    assert.equal(html("- a\n- b\n  - c"), "<div><ul><li>a</li><li><p>b</p><ul><li>c</li></ul></li></ul></div>");
    assert.equal(html("3. x\n4. y"), '<div><ol start="3"><li>x</li><li>y</li></ol></div>');
  });

  test("task checkboxes are read-only unless a toggle handler is given", () => {
    const ro = html("- [ ] todo\n- [x] done");
    assert.match(ro, /<ul class="contains-task-list">/);
    assert.match(ro, /<li class="task"><label><input type="checkbox" readOnly="" disabled=""\/>todo<\/label><\/li>/);
    assert.match(ro, /<input type="checkbox" readOnly="" disabled="" checked=""\/>done/);
    const rw = html("- [ ] todo", { onToggleTask: () => {} });
    assert.doesNotMatch(rw, /disabled/);
    assert.match(rw, /aria-label="Mark done"/);
  });

  test("fenced code keeps its content verbatim (escaped) and its language", () => {
    assert.equal(html("```ts\nconst a = 1 < 2;\n  **not bold**\n```"), '<div><pre><code data-lang="ts">const a = 1 &lt; 2;\n  **not bold**</code></pre></div>');
    // An unclosed fence runs to the end, still as code.
    assert.equal(html("```\n# no heading"), "<div><pre><code># no heading</code></pre></div>");
  });

  test("GFM tables with alignment and escaped pipes", () => {
    const out = html("| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | x \\| y |");
    assert.match(out, /<thead><tr><th class="text-left">a<\/th><th class="text-center">b<\/th><th class="text-right">c<\/th><\/tr><\/thead>/);
    assert.match(out, /<td class="text-center"><strong>2<\/strong><\/td><td class="text-right">x \| y<\/td>/);
  });

  test("quotes and rules", () => {
    assert.equal(html("> quoted *text*\n\n---"), "<div><blockquote><p>quoted <em>text</em></p></blockquote><hr/></div>");
  });

  test("links: inline, autolinks and bare URLs (external ones open safely)", () => {
    assert.equal(
      html("[docs](https://example.com/a_(b)) <mailto:x@y.z> see https://example.com/path)."),
      '<div><p><a href="https://example.com/a_(b)" target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">docs</a> <a href="mailto:x@y.z" target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">mailto:x@y.z</a> see <a href="https://example.com/path" target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">https://example.com/path</a>).</p></div>',
    );
    assert.equal(html("[here](#notes) [rel](./x.md)"), '<div><p><a href="#notes">here</a> <a href="./x.md">rel</a></p></div>');
  });
});

describe("markdown preview: XSS-safe by construction", () => {
  const PAYLOADS = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "<iframe src=javascript:alert(1)></iframe>",
    '<a href="javascript:alert(1)">x</a>',
    "<svg onload=alert(1)>",
    "<style>body{display:none}</style>",
    "[x](javascript:alert(1))",
    "[x](JAVASCRIPT:alert(1))",
    "[x](  javascript:alert(1))",
    "[x](java\u0000script:alert(1))",
    "[x](java\nscript:alert(1))",
    "[x](jav&#x09;ascript:alert(1))",
    "[x](&#106;avascript:alert(1))",
    "[x](vbscript:msgbox(1))",
    "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    "[x](file:///etc/passwd)",
    "[x](//evil.example/phish)",
    "[x](\\\\evil.example)",
    "[x](/\\evil.example)",
    "[x](https://ok.example \"t\" onclick=alert(1))",
    "![x](javascript:alert(1))",
    '![x](https://tracker.example/pixel.gif "img")',
    "<javascript:alert(1)>",
    "[**x**](javascript:alert(1))",
    "`<script>`",
    "```\n</code></pre><script>alert(1)</script>\n```",
    "| <b>x</b> | y |\n|---|---|\n| <img src=x onerror=alert(1)> | z |",
    "- [ ] <img src=x onerror=alert(1)>",
    "> <script>alert(1)</script>",
    '[x](https://a.example/"onmouseover="alert(1))',
  ];

  for (const src of PAYLOADS) {
    test(`payload: ${JSON.stringify(src).slice(0, 60)}`, () => {
      const out = html(src);
      for (const t of tags(out)) assert.ok(ALLOWED_TAGS.has(t), `unexpected <${t}> in ${out}`);
      for (const a of attrs(out)) assert.ok(ALLOWED_ATTRS.has(a), `unexpected attribute ${a} in ${out}`);
      assert.doesNotMatch(out, /<(script|img|iframe|svg|style|object|embed)/i);
      for (const a of attrs(out)) assert.doesNotMatch(a, /^on/i, "no event-handler attributes");
      for (const href of hrefs(out)) assert.ok(safeTarget(href), `unsafe href ${href}`);
    });
  }

  test("raw HTML is shown as text, never parsed", () => {
    assert.equal(html("<b>hi</b>"), "<div><p>&lt;b&gt;hi&lt;/b&gt;</p></div>");
  });

  test("an unsafe link keeps its text but loses the link", () => {
    assert.equal(html("[click me](javascript:alert(1))"), "<div><p>click me</p></div>");
  });

  test("images never become <img> — they render as a plain link to the image", () => {
    assert.equal(html("![chart](https://x.example/c.png)"), '<div><p><a href="https://x.example/c.png" target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">🖼 chart</a></p></div>');
  });

  test("safeHref allowlist", () => {
    for (const ok of ["https://a.b", "http://a.b/c?d#e", "mailto:a@b.c", "#x", "/p", "./p", "../p", "p.md", "?q=1"]) assert.ok(safeHref(ok), ok);
    for (const bad of ["javascript:x", " JavaScript:x", "java\tscript:x", "data:x", "blob:x", "file:x", "//x", "\\\\x", "/\\x", "a:b", "http:", "https://"]) {
      assert.equal(safeHref(bad), null, bad);
    }
  });
});

describe("markdown preview: hostile input stays bounded", () => {
  test("deep nesting does not overflow the stack", () => {
    assert.doesNotThrow(() => html(`${"> ".repeat(5000)}x`));
    assert.doesNotThrow(() => html(`${"- ".repeat(3000)}x`));
    assert.doesNotThrow(() => html(`${"*".repeat(5000)}x${"*".repeat(5000)}`));
    assert.doesNotThrow(() => html(`${"[".repeat(5000)}x${"]".repeat(5000)}`));
  });

  test("pathological delimiters stay fast", () => {
    const t0 = performance.now();
    html("*a _b `c [d ".repeat(4000));
    html(`${"**".repeat(20000)}`);
    html(`${"[a](".repeat(5000)}`);
    html(`${"| a ".repeat(500)}|\n${"|---".repeat(500)}|\n${"| x ".repeat(500)}|\n`.repeat(20));
    assert.ok(performance.now() - t0 < 3000, `took ${Math.round(performance.now() - t0)}ms`);
  });

  test("never throws on arbitrary input", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const alphabet = "*_`[]()<>!#-+|:~\\ \n\tax1.>";
    for (let i = 0; i < 300; i++) {
      let s = "";
      for (let j = 0; j < 200; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
      const out = html(s);
      for (const t of tags(out)) assert.ok(ALLOWED_TAGS.has(t), t);
    }
  });
});

describe("markdown editing helpers", () => {
  test("toggling a checkbox rewrites only that source line", () => {
    const src = "intro\n- [ ] one\n  - [x] two\n> - [ ] quoted";
    const blocks = parseMarkdown(src);
    assert.equal(blocks[1].t, "list");
    const items = blocks[1].t === "list" ? blocks[1].items : [];
    assert.equal(items[0].line, 1);
    assert.equal(setTaskChecked(src, 1, true), "intro\n- [x] one\n  - [x] two\n> - [ ] quoted");
    assert.equal(setTaskChecked(src, 2, false), "intro\n- [ ] one\n  - [ ] two\n> - [ ] quoted");
    assert.equal(setTaskChecked(src, 3, true), "intro\n- [ ] one\n  - [x] two\n> - [x] quoted");
    assert.equal(setTaskChecked(src, 0, true), src, "not a task line");
    assert.equal(setTaskChecked(src, 99, true), src);
  });

  test("toolbar: bold/italic wrap, unwrap, and insert placeholders", () => {
    assert.deepEqual(applyFormat("bold", { text: "make it bold", start: 8, end: 12 }), { text: "make it **bold**", start: 10, end: 14 });
    assert.deepEqual(applyFormat("bold", { text: "make it **bold**", start: 10, end: 14 }), { text: "make it bold", start: 8, end: 12 });
    assert.deepEqual(applyFormat("bold", { text: "**x**", start: 0, end: 5 }), { text: "x", start: 0, end: 1 });
    assert.deepEqual(applyFormat("italic", { text: "", start: 0, end: 0 }), { text: "*italic text*", start: 1, end: 12 });
  });

  test("toolbar: code wraps inline; multi-line becomes a fence", () => {
    assert.deepEqual(applyFormat("code", { text: "run npm test", start: 4, end: 12 }), { text: "run `npm test`", start: 5, end: 13 });
    const r = applyFormat("code", { text: "a\nb\nc", start: 2, end: 5 });
    assert.equal(r.text, "a\n```\nb\nc\n```");
    assert.equal(r.text.slice(r.start, r.end), "b\nc");
  });

  test("toolbar: checklist toggles every selected line", () => {
    assert.equal(applyFormat("checklist", { text: "one\ntwo", start: 0, end: 7 }).text, "- [ ] one\n- [ ] two");
    assert.equal(applyFormat("checklist", { text: "- one\n2. two", start: 0, end: 12 }).text, "- [ ] one\n- [ ] two");
    assert.equal(applyFormat("checklist", { text: "- [ ] one\n- [x] two", start: 0, end: 19 }).text, "one\ntwo");
    assert.equal(applyFormat("checklist", { text: "", start: 0, end: 0 }).text, "- [ ] ");
  });

  test("toolbar: link selects the part to type next", () => {
    const a = applyFormat("link", { text: "see docs", start: 4, end: 8 });
    assert.equal(a.text, "see [docs](https://)");
    assert.equal(a.text.slice(a.start, a.end), "https://");
    const b = applyFormat("link", { text: "https://x.y", start: 0, end: 11 });
    assert.equal(b.text, "[link text](https://x.y)");
    assert.equal(b.text.slice(b.start, b.end), "link text");
  });

  test("toolbar output renders safely through the preview", () => {
    const r = applyFormat("link", { text: "javascript:alert(1)", start: 0, end: 19 });
    assert.doesNotMatch(html(r.text), /href="javascript/i);
  });
});
