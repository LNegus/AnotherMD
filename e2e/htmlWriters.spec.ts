import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import { ATTACKS } from "./html/attacks.ts";
import type { Input, Result } from "./htmlPage.ts";
import { harness, HELPERS, type Helpers, opened, runAll, SETTLE, type Watch } from "./htmlRun.ts";

// The two writers (src/html/dom.ts, string.ts), in the harness page: they
// write the same tree, the DOM writer's two hooks are the only way an image
// or a link is made, and neither writes anything outside the allowlist,
// whatever pieces it is handed.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

test.afterEach(() => {
  expect(watch).toEqual({ ran: [], requests: [] });
});

const clean = (result: Result) => [...result.domViolations, ...result.htmlViolations];

/** HTML as documents have it, with its tags where HTML lets them be. */
const DOCUMENTS = [
  '<p align="center">\n  <img src="logo.png" alt="Logo" width="200" height="80">\n</p>',
  '<h1 align="center">Title <small>v2</small></h1>',
  '<div align="center">\n<a href="https://example.com/"><img src="https://example.com/badge.svg" alt="badge"></a>\n<a href="#install">Install</a> · <a href="docs/usage.md">Usage</a>\n</div>',
  "<details>\n<summary>Click to <b>expand</b></summary>\n<p>Hidden <i>text</i>.</p>\n<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n</details>",
  "<details open>\n<summary>Open</summary>\nShown\n</details>",
  "Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>, then <kbd>Enter</kbd>.",
  "H<sub>2</sub>O and E = mc<sup>2</sup>, <mark>marked</mark>, <u>under</u>, <ins>in</ins>, <del>out</del>, <s>struck</s>, <strike>too</strike>",
  "<b>bold <i>bold italic <code>code &lt;b&gt;</code></i></b> <strong>strong</strong> <em>em</em> <tt>tt</tt>",
  '<abbr title="HyperText Markup Language">HTML</abbr> <cite>Cite</cite> <dfn>dfn</dfn> <q>quote</q> <samp>samp</samp> <var>x</var> <small>small</small>',
  '<time datetime="2026-11-19">19 November</time> <span lang="fr" dir="ltr">bonjour</span> <bdo dir="rtl">abc</bdo> long<wbr>word',
  "<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp>字<rp>(</rp><rt>ji</rt><rp>)</rp></ruby>",
  "line one<br>line two<br/>line three<hr>after the rule",
  '<table border="1" cellpadding="4" cellspacing="0" width="100%">\n<caption>A table</caption>\n<thead>\n<tr><th align="left" colspan="2">Head</th></tr>\n</thead>\n<tbody>\n<tr><td rowspan="2" valign="top" width="40%">a</td><td align="right">b</td></tr>\n<tr><td>c</td></tr>\n</tbody>\n<tfoot>\n<tr><td colspan="2">foot</td></tr>\n</tfoot>\n</table>',
  '<table>\n<tbody>\n<tr>\n<td><img src="a.png" width="100"></td>\n<td><img src="b.png" width="100"></td>\n</tr>\n</tbody>\n</table>',
  '<ol start="3" type="a" reversed>\n<li value="10">ten</li>\n<li>nine\n<ul>\n<li>nested</li>\n</ul>\n</li>\n</ol>',
  "<dl>\n<dt>Term</dt>\n<dd>Description</dd>\n<dt>Other</dt>\n<dd>Another</dd>\n</dl>",
  '<blockquote>\n<p>Quoted <a href="https://example.com/q?a=1&amp;b=2" title="A &quot;title&quot;">link</a></p>\n</blockquote>',
  "<figure>\n<img src=\"./img/fig 1.png\" alt=\"A figure\">\n<figcaption>Figure 1: a <em>caption</em></figcaption>\n</figure>",
  "<pre>\nline one\n  line &lt;two&gt;\n</pre>",
  "<pre><code>if (a &lt; b &amp;&amp; c &gt; d) {\n  x();\n}\n</code></pre>",
  "<h2>Two</h2>\n<h3>Three</h3>\n<h4>Four</h4>\n<h5>Five</h5>\n<h6>Six</h6>",
  "<div>\n<div>\n<div>deep</div>\n</div>\n</div>",
  // End tags left out where HTML lets them be.
  "<ul>\n<li>one\n<li>two\n<li>three\n</ul>",
  "<p>one\n<p>two\n<p>three",
  "<dl><dt>a<dd>b<dt>c<dd>d</dl>",
  "<table><tbody><tr><td>a<td>b<tr><td>c<td>d</table>",
  "<p>before<ul><li>item</ul>",
  "<p>text<hr><p>more",
  "<h1>one<h2>two</h2>",
  // Text and what isn't allowed, between allowed elements.
  "<div>a &lt; b &amp; c<!-- a comment --><script>x</script></div>",
  "<p>5 < 6 and <b>7 > 6</b></p>",
  '<a href="mailto:a@example.com">mail</a> <a href="javascript:alert(1)">not a link</a> <a>nor this</a>',
  '<img src="https://example.com/a.png" alt="remote"> <img src="a.png" alt="local"> <img src="http://example.com/a.png" alt="refused"> <img alt="none">',
  "",
  "plain text only",
];

test("the DOM writer's nodes and the string writer's text, as a browser parses it, are the same tree, for HTML whose tags are where HTML lets them be", async ({
  page,
}) => {
  const inputs = DOCUMENTS.flatMap((document): Input[] => [
    { block: document },
    { markdown: document, parser: "markdown-it" },
  ]);
  const results = await runAll(page, inputs);
  results.forEach((result, i) => {
    const label = JSON.stringify(inputs[i]);
    expect(clean(result), label).toEqual([]);
    expect(result.dom, label).toEqual(result.parsed);
    expect(result.domText, label).toBe(result.parsedText);
  });
  // Writing is canonical: the string writer's text, read again, is written the same.
  const again = await runAll(page, results.map(({ html }): Input => ({ block: html })));
  again.forEach((result, i) => {
    // But a local image's source, which the first writing gave the caller.
    if (!results[i].html.includes("local:")) expect(result.html, results[i].html).toBe(results[i].html);
  });
});

test("the DOM writer's two hooks are the only way an image or a link is made: it never makes an img or an a itself", async ({
  page,
}) => {
  const blocks = [
    ...DOCUMENTS,
    ...ATTACKS,
    '<a href="x.md">a</a><a href="https://example.com/">b</a><a href="javascript:x">c</a><a>d</a>',
    '<img src="a.png"><img src="https://example.com/a.png"><img src="javascript:x"><img>',
    '<A HREF="x.md"><IMG SRC="a.png"></A>',
    '<a href="x.md" title="t" lang="en" dir="ltr" align="left" onclick="x" target="_blank">a</a>',
    '<img src="a.png" alt="alt" title="t" width="10" height="20" align="right" onerror="x" srcset="b.png">',
  ];
  const out = await page.evaluate(
    async ({ blocks, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      let images = 0;
      let links = 0;
      let imagePieces = 0;
      let linkPieces = 0;
      let made = 0;
      const calls: unknown[] = [];
      const holder = document.createElement("div");
      for (const block of blocks) {
        const { pieces } = html.readBlock(block);
        for (const piece of pieces)
          if (piece.type === "void" && piece.element.name === "img") imagePieces += 1;
          else if (piece.type === "open" && piece.element.name === "a") linkPieces += 1;
        holder.appendChild(
          html.writeDom(pieces, document, {
            image(image, attributes) {
              images += 1;
              if (calls.length < 40 && block === blocks.at(-1)) calls.push({ image, attributes });
              const span = document.createElement("span");
              span.dataset.image = image.src;
              return span;
            },
            link(href, attributes) {
              links += 1;
              if (block === blocks.at(-2)) calls.push({ href, attributes });
              const span = document.createElement("span");
              span.dataset.link = href;
              return span;
            },
          }),
        );
        made += holder.querySelectorAll("img, a, [href], [src]").length;

        // A hook that draws nothing: the image is left out, and nothing
        // stands in for it.
        const none = html.writeDom(pieces, document, {
          image: () => null,
          link: (_href, _attributes, document) => document.createElement("span"),
        });
        made += none.querySelectorAll("img, a, [href], [src]").length;
      }
      return {
        images,
        links,
        imagePieces,
        linkPieces,
        made,
        imageSpans: holder.querySelectorAll("span[data-image]").length,
        linkSpans: holder.querySelectorAll("span[data-link]").length,
        calls,
        // Neither is made by createElement() either, nor a name off the list.
        refused: [
          html.createElement(document, { name: "a", attributes: [], href: "x.md" }),
          html.createElement(document, { name: "img", attributes: [] }),
          html.createElement(document, { name: "script" as "b", attributes: [] }),
          html.createElement(document, { name: "constructor" as "b", attributes: [] }),
        ],
        allowed: html.createElement(document, {
          name: "td",
          attributes: [["colspan", "2"], ["onclick", "x"], ["href", "x"], ["src", "x"], ["style", "x"]],
        })?.outerHTML,
      };
    },
    { blocks, url: HELPERS },
  );
  expect(out.made).toBe(0);
  expect(out.imagePieces).toBeGreaterThan(60);
  expect(out.linkPieces).toBeGreaterThan(15);
  expect(out.images).toBe(out.imagePieces);
  expect(out.links).toBe(out.linkPieces);
  expect(out.imageSpans).toBe(out.images);
  expect(out.linkSpans).toBe(out.links);
  expect(out.refused).toEqual([null, null, null, null]);
  expect(out.allowed).toBe('<td colspan="2"></td>');
  // What the hooks are given: the checked URL, and the other allowed
  // attributes, never a URL among them.
  expect(out.calls).toEqual([
    { href: "x.md", attributes: [["title", "t"], ["lang", "en"], ["dir", "ltr"], ["align", "left"]] },
    {
      image: { src: "a.png", source: { kind: "local", path: "a.png" } },
      attributes: [["alt", "alt"], ["title", "t"], ["width", "10"], ["height", "20"], ["align", "right"]],
    },
  ]);
});

test("neither writer writes anything outside the allowlist, whatever pieces it is handed", async ({
  page,
}) => {
  const out = await page.evaluate(async (url) => {
    const helpers = (await import(url)) as Helpers;
    const html = await helpers.html();
    type Pieces = Parameters<typeof html.writeString>[0];
    const bad = [["onclick", "alert(1)"], ["style", "color:red"], ["href", "javascript:alert(1)"], ["src", "http://attack.test/a.png"], ["class", "x"], ["id", "x"], ["title", "kept"]] as const;
    // Made by hand, as no reading makes them: names and attributes off
    // the list, URLs that were never checked, and tags that don't match.
    const pieces = [
      { type: "open", element: { name: "script", attributes: bad } },
      { type: "text", text: "alert(1)", source: false },
      { type: "close", name: "script" },
      { type: "void", element: { name: "iframe", attributes: [["src", "http://attack.test/"]] } },
      { type: "open", element: { name: "b", attributes: bad } },
      { type: "text", text: "bold", source: false },
      { type: "close", name: "b" },
      { type: "open", element: { name: "a", attributes: bad, href: "javascript:alert(1)" } },
      { type: "text", text: "link", source: false },
      { type: "close", name: "a" },
      { type: "open", element: { name: "a", attributes: [], href: " JaVa\tScript:alert(1)" } },
      { type: "close", name: "a" },
      { type: "open", element: { name: "a", attributes: [["href", "javascript:alert(1)"]] } },
      { type: "close", name: "a" },
      { type: "void", element: { name: "img", attributes: bad, image: { src: "javascript:alert(1)", source: { kind: "remote", url: "javascript:alert(1)" } } } },
      { type: "void", element: { name: "img", attributes: [], image: { src: "http://attack.test/a.png", source: { kind: "remote", url: "http://attack.test/a.png" } } } },
      { type: "void", element: { name: "img", attributes: [["src", "http://attack.test/a.png"]] } },
      // A void element opened, an element with content given as void.
      { type: "open", element: { name: "br", attributes: [] } },
      { type: "text", text: "in br", source: false },
      { type: "close", name: "br" },
      { type: "void", element: { name: "div", attributes: [] } },
      { type: "open", element: { name: "constructor", attributes: [] } },
      { type: "close", name: "__proto__" },
      { type: "open", element: { name: "td", attributes: [["colspan", "2"], ["onmouseover", "alert(1)"]] } },
      { type: "close", name: "td" },
      { type: "close", name: "script" },
      { type: "close", name: "div" },
    ] as unknown as Pieces;
    const written = html.writeString(pieces, { localImage: (src) => `local:${src}` });
    const holder = document.body.appendChild(document.createElement("div"));
    holder.className = "html-test";
    holder.appendChild(
      html.writeDom(pieces, document, {
        image(image, attributes) {
          const img = document.createElement("img");
          html.setAttributes(img, "img", attributes);
          if (image.source?.kind === "remote") img.setAttribute("src", image.source.url);
          return img;
        },
        link(href, attributes) {
          const a = document.createElement("a");
          html.setAttributes(a, "a", attributes);
          a.setAttribute("href", href);
          return a;
        },
      }),
    );
    return {
      written,
      writtenViolations: await helpers.htmlViolations(written),
      made: holder.innerHTML,
    };
  }, HELPERS);
  expect(out.written).toBe(
    'alert(1)<b title="kept">bold</b>link<img title="kept"><img><img>in br<td colspan="2"></td></div>',
  );
  expect(out.writtenViolations).toEqual([]);
  // The DOM writer makes the same of them, and its hooks, which here put
  // whatever address they are given straight into an `href` and a `src`,
  // are given none of these: each is judged again before a hook sees it.
  expect(out.made).toBe(
    'alert(1)<b title="kept">bold</b>link<img title="kept"><img><img>in br<td colspan="2"></td>',
  );
  await page.waitForTimeout(SETTLE);
});

test("a details is written open where its writer is told to, whatever the document says, and as written otherwise", async ({
  page,
}) => {
  const out = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    const hooks = {
      image: () => null,
      link: (_href: string, _attributes: unknown, document: Document) => document.createElement("span"),
    };
    const options = { localImage: () => null };
    return ["<details><summary>s</summary>x</details>", "<details open><summary>s</summary>x</details>", "<DETAILS OPEN=no>x</details>"].map((block) => {
      const { pieces } = html.readBlock(block);
      const dom = (openDetails: boolean) => {
        const holder = document.createElement("div");
        holder.appendChild(html.writeDom(pieces, document, hooks, { openDetails }));
        return holder.querySelector("details")?.outerHTML.replace(/>.*/s, ">");
      };
      return {
        written: html.writeString(pieces, options).replace(/>.*/s, ">"),
        writtenOpen: html.writeString(pieces, { ...options, openDetails: true }).replace(/>.*/s, ">"),
        made: dom(false),
        madeOpen: dom(true),
      };
    });
  }, HELPERS);
  const open = '<details open="">';
  expect(out).toEqual([
    { written: "<details>", writtenOpen: open, made: "<details>", madeOpen: open },
    { written: open, writtenOpen: open, made: open, madeOpen: open },
    { written: open, writtenOpen: open, made: open, madeOpen: open },
  ]);
});

test("the string writer's text for a whole corpus, opened as a page, has only allowed elements and attributes, and every URL in it passes the rules", async ({
  page,
}) => {
  // What the export specs run on exported pages (e2e/htmlPage.ts,
  // htmlViolations), here on everything the specs have.
  const inputs = [...DOCUMENTS, ...ATTACKS].flatMap((document): Input[] => [
    { block: document },
    { markdown: document, parser: "markdown-it" },
  ]);
  const results = await runAll(page, inputs);
  const whole = results.map(({ html }) => `<section>${html}</section>`).join("\n");
  const violations = await page.evaluate(
    async ({ whole, url }) => {
      const helpers = (await import(url)) as Helpers;
      return {
        // The spec's own <section>s are the page's, not the document's.
        found: await helpers.htmlViolations(whole, {
          extra: { section: [] },
          localImage: (src) => src.startsWith(helpers.LOCAL),
        }),
        // And it finds what it is there to find.
        planted: await helpers.htmlViolations(
          '<p onclick="x" title="ok">x</p><script>x</script><a href="javascript:x">x</a><a href="//x.test/">x</a><img src="http://x.test/a.png"><img src="https://x.test/a.png"><td colspan="5000"></td><div align="middle" class="x"></div><svg></svg>',
        ),
      };
    },
    { whole, url: HELPERS },
  );
  expect(violations.found).toEqual([]);
  expect(violations.planted).toEqual([
    'p[onclick="x"]',
    "<SCRIPT>",
    'a[href="javascript:x"]',
    'a[href="//x.test/"]',
    'img[src="http://x.test/a.png"]',
    'div[align="middle"]',
    'div[class="x"]',
    "<svg>",
  ]);
  const shown = await opened(page, whole.replace(/ src="(local|https):[^"]*"/g, ""));
  await shown.page.waitForTimeout(SETTLE);
  expect(shown.requests).toEqual([]);
});

test("nothing in src/html/ names a way to give a browser HTML text to parse, or imports the editor's engine", () => {
  const files = readdirSync("src/html").filter((name) => name.endsWith(".ts"));
  expect(files.sort()).toEqual([
    "allowlist.ts", "dom.ts", "index.ts", "look.ts", "read.ts", "string.ts", "text.ts",
    "tokens.ts", "urls.ts",
  ]);
  const FORBIDDEN =
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|srcdoc|createContextualFragment|DOMParser|parseFromString|setHTML|eval\(|new Function|createHTMLDocument|\bsetAttributeNS\b|\bcreateElementNS\b|@codemirror|@lezer|\.\.\/editor/;
  // The code, without its comments, which say what it doesn't do.
  const code = (file: string) =>
    readFileSync(`src/html/${file}`, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
  for (const file of files) expect(FORBIDDEN.exec(code(file))?.[0], file).toBeUndefined();
  // The only call that makes an element, and the only two that set an
  // attribute: all in the DOM writer, which is the only file to touch a
  // document at all.
  const dom = code("dom.ts");
  expect(dom.match(/\.createElement\(/g)).toHaveLength(1);
  expect(dom.match(/\.setAttribute\(/g)).toHaveLength(2);
  for (const file of files.filter((name) => name !== "dom.ts"))
    expect(code(file), file).not.toMatch(
      /\.createElement\(|\.setAttribute\(|\.createTextNode\(|\.appendChild\(|\bdocument\./,
    );
});
