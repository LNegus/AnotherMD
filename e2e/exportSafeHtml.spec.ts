import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

import { ATTACKS, BAD_ADDRESSES, BAD_SCHEMES, JAVASCRIPT_SPELLINGS } from "./html/attacks.ts";
import { ALLOWED, GLOBAL, NEVER_ATTRIBUTES, OWN, VOID } from "./html/lists.ts";
import { dataURL, exported, harness, HELPERS, type Helpers, show, THEMES } from "./exporting.ts";
import { imagesSettled } from "./exportLook.ts";
import { harness as watched, HELPERS as HTML_HELPERS, type Helpers as HtmlHelpers, SETTLE } from "./htmlRun.ts";

// A document's HTML in the export (src/export/markdown.ts, "Raw HTML"), in
// the harness page: what src/html/'s allowlist allows is HTML in the page,
// with only its checked attributes, and the rest is text; an element left
// open by an HTML block stays open over the Markdown after it; HTML images
// go in as Markdown images do; the page stays inert, whatever the document;
// and each HTML case in e2e/export/parity.md is drawn as live preview's
// reading draws it. The look is the end of this file; the app's own export,
// PDF and print are e2e/exportSafeHtmlApp.spec.ts.

/** `value` as it goes between an attribute's double quotes. */
const quoted = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** ` name="value"` for each of `attributes`. */
const written = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${quoted(value)}"`)
    .join("");

/** What an element of each name needs inside it to be whole. */
const CONTENT: Record<string, string> = {
  table: "<tr><td>cell</td></tr>",
  thead: "<tr><td>cell</td></tr>",
  tbody: "<tr><td>cell</td></tr>",
  tfoot: "<tr><td>cell</td></tr>",
  tr: "<td>cell</td>",
  ul: "<li>item</li>",
  ol: "<li>item</li>",
  dl: "<dt>term</dt>",
  ruby: "base<rt>text</rt>",
  details: "<summary>summary</summary>shown",
};

/** What an element of each name must be inside to be drawn. */
function placed(name: string, element: string): string {
  if (["caption", "thead", "tbody", "tfoot"].includes(name)) return `<table>${element}</table>`;
  if (name === "tr") return `<table><tbody>${element}</tbody></table>`;
  if (name === "th" || name === "td") return `<table><tbody><tr>${element}</tr></tbody></table>`;
  if (name === "li") return `<ul>${element}</ul>`;
  if (name === "dt" || name === "dd") return `<dl>${element}</dl>`;
  if (name === "rt" || name === "rp") return `<ruby>base${element}</ruby>`;
  if (name === "summary") return `<details>${element}</details>`;
  if (name === "figcaption") return `<figure>${element}</figure>`;
  return element;
}

/** Each allowed attribute of `name`, with a value it keeps; its title is its name. */
const allowedOf = (name: string) => ({ ...GLOBAL, title: name, ...OWN[name] });

/**
 * `name` with each attribute it may have, and every attribute no element
 * may have, a URL on one that may have none among them.
 */
function markupOf(name: string): string {
  const never = Object.fromEntries(NEVER_ATTRIBUTES.map((attribute) => [attribute, "x"]));
  const urls = {
    ...(name === "a" ? {} : { href: "https://example.com/never" }),
    ...(name === "img" ? {} : { src: "https://example.com/never.png" }),
  };
  const attributes = written({ ...never, ...urls, ...allowedOf(name) });
  const element = VOID.includes(name)
    ? `<${name}${attributes}>`
    : `<${name}${attributes}>${CONTENT[name] ?? `${name} text`}</${name}>`;
  return placed(name, element);
}

test("each allowed element is exported, in an HTML block and inline, with each attribute it may have and none other", async ({
  page,
}) => {
  await harness(page);
  // In an HTML block each, and in a paragraph each.
  const text = [
    ...ALLOWED.map((name) => `<div>\n${markupOf(name)}\n</div>`),
    ...ALLOWED.map((name) => `Inline ${markupOf(name).replaceAll("\n", " ")} text.`),
  ].join("\n\n");
  const { html } = await exported(page, text);
  const found = await page.evaluate(
    async ({ html, names, url }) => {
      const helpers = (await import(url)) as Helpers;
      const parsed = new DOMParser().parseFromString(html, "text/html");
      return {
        elements: Object.fromEntries(
          names.map((name) => [
            name,
            [...parsed.querySelectorAll(`${name}[title="${name}"]`)].map((element) =>
              Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value])),
            ),
          ]),
        ),
        violations: await helpers.pageViolations(html, ""),
      };
    },
    { html, names: ALLOWED, url: HELPERS },
  );
  for (const name of ALLOWED)
    expect(found.elements[name], name).toEqual([allowedOf(name), allowedOf(name)]);
  expect(found.violations.body).toEqual([]);
  expect(found.violations.classes).toEqual([]);
});

test("what isn't allowed is its source, highlighted as HTML, and what is drawn keeps the text around it", async ({
  page,
}) => {
  await harness(page);
  const { html } = await exported(
    page,
    [
      "A <kbd>key</kbd>, <font color=red>unknown</font>, <b>unpaired and </i> stray, and <script>go()</script>.",
      "<div>\n<b>bold</b> <iframe src=\"https://example.com/\"></iframe> <!-- note --> after\n</div>",
      "<iframe src=\"https://example.com/\"></iframe>",
      "<!-- a comment on its own -->",
      "<foo>\nan unknown element\n</foo>",
      "</div>",
    ].join("\n\n"),
  );
  const shown = await page.evaluate((html) => {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    return {
      text: parsed.body.textContent ?? "",
      paragraphs: [...parsed.querySelectorAll("p")].map((p) => p.innerHTML),
      blocks: [...parsed.querySelectorAll("body > div")].map((div) => div.textContent),
      source: [...parsed.querySelectorAll("pre.md-html")].map((pre) => pre.textContent),
      kbd: parsed.querySelectorAll("kbd").length,
      b: [...parsed.querySelectorAll("b")].map((b) => b.textContent),
      highlighted: parsed.querySelectorAll("p span[class], div span[class]").length,
    };
  }, html);
  // In a paragraph: the pair drawn, the rest as typed.
  expect(shown.kbd).toBe(1);
  expect(shown.paragraphs[0].replace(/<\/?span[^>]*>/g, "")).toBe(
    "A <kbd>key</kbd>, &lt;font color=red&gt;unknown&lt;/font&gt;, &lt;b&gt;unpaired and &lt;/i&gt; stray, and &lt;script&gt;go()&lt;/script&gt;.",
  );
  // In a block that draws something: what isn't allowed is text in it.
  expect(shown.b).toEqual(["bold"]);
  expect(shown.blocks).toEqual([
    '\nbold <iframe src="https://example.com/"></iframe> <!-- note --> after\n',
  ]);
  // Highlighted as HTML, as it was before allowed HTML was drawn.
  expect(shown.highlighted).toBeGreaterThan(5);
  // A block with nothing allowed in it is its source, as every block was
  // before allowed HTML was drawn. One of nothing but end tags draws
  // nothing, as live preview hides it.
  expect(shown.source).toEqual([
    '<iframe src="https://example.com/"></iframe>',
    "<!-- a comment on its own -->",
    "<foo>\nan unknown element\n</foo>",
  ]);
  expect(shown.text.match(/<\/div>/g)).toBeNull();
});

// The README pattern: a `details` opened in one HTML block and closed in
// another, with Markdown between.
const README = `# Project

<details>
<summary>Install</summary>

Run **this**:

\`\`\`sh
npm install
\`\`\`

- one
- two

</details>

<details open>
<summary>Usage</summary>

Shown as written.

</details>

After both.

> <details>
> <summary>In a quote</summary>
>
> Inside the quote.

Outside the quote.

- <details>
  <summary>In an item</summary>

  Inside the item.
- The next item.

<details>
<summary>Outer</summary>

<details>
<summary>Inner</summary>

Inner text.

</details>

Outer text.

</details>

<details>
<summary>Never closed</summary>

Runs to the end.
`;

/** Each `details` in `html`: open or not, its summary, and what is in it. */
function detailsIn(html: string) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return [...parsed.querySelectorAll("details")].map((details) => ({
    open: details.hasAttribute("open"),
    in: details.parentElement?.localName,
    children: [...details.children].map((child) =>
      child.localName === "summary" || child.localName === "p"
        ? `${child.localName}: ${child.textContent}`
        : child.localName === "pre"
          ? `pre.${child.className}`
          : child.localName,
    ),
  }));
}

test("the README's details pattern: one details around the Markdown up to its end tag, or to the end of its quote, item or document", async ({
  page,
}) => {
  await harness(page);
  const { html } = await exported(page, README);
  expect(await page.evaluate(detailsIn, html)).toEqual([
    {
      open: false,
      in: "body",
      children: ["summary: Install", "p: Run this:", "pre.md-code", "ul"],
    },
    { open: true, in: "body", children: ["summary: Usage", "p: Shown as written."] },
    { open: false, in: "blockquote", children: ["summary: In a quote", "p: Inside the quote."] },
    { open: false, in: "li", children: ["summary: In an item", "p: Inside the item."] },
    { open: false, in: "body", children: ["summary: Outer", "details", "p: Outer text."] },
    { open: false, in: "details", children: ["summary: Inner", "p: Inner text."] },
    { open: false, in: "body", children: ["summary: Never closed", "p: Runs to the end."] },
  ]);
  // What follows each end is outside it.
  const outside = await page.evaluate((html) => {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    return [...parsed.querySelectorAll("p")]
      .filter((p) => !p.closest("details"))
      .map((p) => `${p.parentElement?.localName}: ${p.textContent}`);
  }, html);
  expect(outside).toEqual(["body: After both.", "body: Outside the quote.", "li: The next item."]);

  // Printed, every one is open; nothing else changes.
  const printed = await page.evaluate(async (text) => {
    const { renderBody, joinChunks } = await import("../src/export/render.ts");
    const body = await renderBody(text, { openDetails: true });
    return joinChunks(body.chunks, body.images);
  }, README);
  const open = await page.evaluate(detailsIn, printed);
  expect(open.map((details) => details.open)).toEqual(open.map(() => true));
  expect(open.map(({ in: where, children }) => ({ where, children }))).toEqual(
    (await page.evaluate(detailsIn, html)).map(({ in: where, children }) => ({
      where,
      children,
    })),
  );
});

test("HTML images go in as Markdown images do: a local one is marked for Rust, in order with the rest; a remote one stays a link; any other is drawn broken", async ({
  page,
}) => {
  const text = [
    '<img src="pics/one.png" alt="one"> then ![two](two.png) then <img src="three &amp; four.png" alt="three" width="40">',
    '<p align="center"><img src=./logo.png alt=logo height="30"></p>',
    '<img src="https://example.com/remote.png?a=1&amp;b=2" alt="remote">',
    '<img src="http://example.com/plain.png" alt="plain http"> <img src="file:///C:/a.png" alt="file"> <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="data"> <img src="//server/share/a.png" alt="network"> <img src="javascript:alert(1)" alt="script"> <img alt="none">',
    '| <img src="cell.png" alt="cell"> |\n| --- |',
    // A paragraph: a line that starts with `<script>` is an HTML block.
    'In a script <script><img src="in-a-script.png"></script> and in code `<img src="in-code.png">`.',
  ].join("\n\n");
  await harness(page);
  const { chunks, images } = await exported(page, text);
  expect(images).toEqual(["pics/one.png", "two.png", "three & four.png", "./logo.png", "cell.png"]);
  // Cut inside each local image's `src`, whichever wrote it.
  expect(chunks).toHaveLength(images.length + 1);
  for (const chunk of chunks.slice(0, -1)) expect(chunk).toMatch(/ src="$/);
  expect(chunks[0]).toMatch(/<img alt="one" src="$/);
  expect(chunks[2]).toMatch(/<img alt="three" width="40" src="$/);
  const all = chunks.join("");
  expect(all).toContain('<img alt="remote" src="https://example.com/remote.png?a=1&amp;b=2">');
  for (const alt of ["plain http", "file", "data", "network", "script", "none"])
    expect(all).toContain(`<img alt="${alt}">`);
  // Inside a `script` and in code, it is text.
  const shownText = await page.evaluate(
    (html) => new DOMParser().parseFromString(html, "text/html").body.textContent,
    all,
  );
  expect(shownText).toContain(
    'In a script <script><img src="in-a-script.png"></script> and in code <img src="in-code.png">.',
  );

  // As Rust writes it, with each local image inside: shown under the
  // page's own policy, which loads the remote one and nothing else.
  const local = dataURL("bench/assets/feature-image.png");
  const { html } = await exported(page, text, {}, images.map(() => local));
  const fetched: string[] = [];
  const shown = await show(page, html, {
    before: (opened) =>
      opened.route("**/*", (route) => {
        fetched.push(route.request().url());
        return route.request().url().startsWith("https://example.com/")
          ? route.fulfill({ path: "bench/assets/feature-image.png" })
          : route.abort();
      }),
  });
  await shown.evaluate(imagesSettled);
  expect(
    await shown.evaluate(() =>
      [...document.images].map((img) => `${img.alt}: ${img.naturalWidth > 0 ? "drawn" : "broken"}`),
    ),
  ).toEqual([
    "one: drawn",
    "two: drawn",
    "three: drawn",
    "logo: drawn",
    "remote: drawn",
    "plain http: broken",
    "file: broken",
    "data: broken",
    "network: broken",
    "script: broken",
    "none: broken",
    "cell: drawn",
  ]);
  expect(fetched).toEqual(["https://example.com/remote.png?a=1&b=2"]);
  await shown.close();
});

// The hostile corpus (e2e/html/attacks.ts), with the addresses no link or
// image may have, as e2e/htmlAttacks.spec.ts builds them.
const ADDRESSES = [
  ...JAVASCRIPT_SPELLINGS.map((spelling) => `${spelling}alert(1)`),
  ...BAD_SCHEMES,
  ...BAD_ADDRESSES,
].flatMap((address) => [
  `<a href="${address.replaceAll('"', "&quot;")}">x</a>`,
  ...(/^https:/i.test(address) ? [] : [`<img src="${address.replaceAll('"', "&quot;")}" alt="x">`]),
]);

/** An attack where a document can have it: a block, a paragraph, a quote's list, a heading and a cell. */
const documentOf = (attack: string) =>
  `${attack}\n\nx ${attack} y\n\n> - ${attack}\n\n# ${attack}\n\n| ${attack.replaceAll("|", "\\|").replaceAll("\n", " ")} |\n| --- |\n`;

/** A one-pixel image, as Rust puts a local image inside a page. */
const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** What the export's page has in its head (render.ts), its stylesheet's text left out. */
const HEAD = [
  '<meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'">`,
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="color-scheme" content="light dark">',
  "<title>Exported</title>",
  "<style>",
];

/**
 * What a live page holds that no document's HTML may put there. A heading's
 * `id` is the renderer's own, made from its text, which pageViolations()
 * checks the shape of.
 */
const forbidden = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "body script, body iframe, body object, body embed, body style, body link, body meta, body base, body form, body input:not([type=checkbox][tabindex='-1']), body button, body svg, body math, body video, body audio, body template, body [style], body [id]:not(h1, h2, h3, h4, h5, h6), body [name], body [target]",
      ),
    ].map((element) => element.outerHTML.slice(0, 80)),
  );

test("the hostile corpus, exported: the whole page has nothing outside the allowlist, and opening it runs nothing and requests nothing", async ({
  page,
}) => {
  test.setTimeout(600_000);
  const watch = await watched(page);
  // The export's modules, and the HTML highlighting's, loaded before the
  // watch starts: the dev server's own requests aren't counted.
  await page.evaluate(async (url) => {
    const helpers = (await import(url)) as Helpers;
    await helpers.pageViolations(await helpers.joined(await helpers.render("<script>x</script>\n\nx <style>y</style>")), "");
  }, HELPERS);
  watch.requests.length = 0;
  const every = [...ATTACKS, ...ADDRESSES];
  expect(every.length).toBeGreaterThan(450);
  // Each attack in a document of its own, and all of them in one.
  const documents = [...every.map(documentOf), every.join("\n\n")];
  const pages: string[] = [];
  const failures: string[] = [];
  for (let from = 0; from < documents.length; from += 50) {
    const batch = documents.slice(from, from + 50);
    const results = await page.evaluate(
      async ({ batch, url, pixel }) => {
        const helpers = (await import(url)) as Helpers;
        const out: { html: string; violations: Awaited<ReturnType<Helpers["pageViolations"]>> }[] = [];
        for (const text of batch) {
          const rendered = await helpers.render(text);
          const html = await helpers.joined(rendered, rendered.images.map(() => pixel));
          out.push({ html, violations: await helpers.pageViolations(html, pixel) });
        }
        return out;
      },
      { batch, url: HELPERS, pixel: PIXEL },
    );
    results.forEach(({ html, violations }, i) => {
      const label = JSON.stringify(batch[i]).slice(0, 160);
      if (JSON.stringify(violations.head) !== JSON.stringify(HEAD))
        failures.push(`head ${JSON.stringify(violations.head)} from ${label}`);
      for (const violation of violations.body) failures.push(`${violation} from ${label}`);
      for (const name of violations.classes) failures.push(`class ${name} from ${label}`);
      if (violations.bodyAttributes.join() !== "class=md-export")
        failures.push(`body ${violations.bodyAttributes.join()} from ${label}`);
      pages.push(html);
    });
  }
  expect(failures.slice(0, 20)).toEqual([]);
  expect(watch).toEqual({ ran: [], requests: [] });

  // Every page's body in one page, opened as a browser opens the file,
  // under its own policy and with the policy taken out: nothing runs,
  // nothing is requested, and nothing that could is in it.
  const bodies = pages.map((html) => html.slice(html.indexOf("<body"), html.lastIndexOf("</body>")).replace(/^<body[^>]*>/, ""));
  const whole = pages[0].replace(/<body class="md-export">[\s\S]*<\/body>/, () => `<body class="md-export">${bodies.join("\n")}</body>`);
  const policy = /<meta http-equiv="Content-Security-Policy"[^>]*>\n/;
  expect(whole).toMatch(policy);
  for (const html of [whole, whole.replace(policy, "")]) {
    const requests: string[] = [];
    const opened = await show(page, html, {
      before: (opened) =>
        opened.route("**/*", (route) => {
          requests.push(route.request().url());
          return route.abort();
        }),
    });
    await opened.waitForTimeout(SETTLE);
    // Click every summary, and every link that was given no address:
    // nothing runs or goes anywhere.
    await opened.evaluate(() => {
      for (const target of document.querySelectorAll<HTMLElement>("a:not([href]), summary"))
        target.click();
    });
    await opened.waitForTimeout(SETTLE);
    expect(requests).toEqual([]);
    expect(await forbidden(opened)).toEqual([]);
    expect(opened.url()).toBe("about:blank");
    await opened.close();
  }
  expect(watch.ran).toEqual([]);
});

// Each HTML case in e2e/export/parity.md: its section's `###` parts.
const PARITY = readFileSync("e2e/export/parity.md", "utf8");
const SECTION = PARITY.slice(PARITY.indexOf("\n## Raw HTML\n"), PARITY.indexOf("\n## HTML around Markdown\n"));
const CASES = SECTION.split(/^### /m)
  .slice(1)
  .map((part) => {
    const end = part.indexOf("\n");
    return { name: part.slice(0, end), text: `${part.slice(end + 1).trim()}\n` };
  });

test("each HTML case in e2e/export/parity.md: the export draws the elements and the text that live preview's reading draws", async ({
  page,
}) => {
  expect(CASES.length).toBe(18);
  await harness(page);
  const kinds: Record<string, string> = {};
  for (const { name, text } of CASES) {
    const { node, live, exported } = await page.evaluate(
      async ({ text, url }) => {
        const helpers = (await import(url)) as Helpers;
        window.harness.mount(text);
        await window.harness.rendered();
        return helpers.htmlParity();
      },
      { text, url: HELPERS },
    );
    kinds[name] = node;
    expect(exported, name).toEqual(live);
    if (name !== "An end tag on its own") expect(live, name).not.toEqual([]);
  }
  // Each case is the kind of block it is there to be.
  expect(kinds).toEqual({
    "A block whose text isn't Markdown": "HTMLBlock",
    "A comment": "CommentBlock",
    "Preformatted text": "HTMLBlock",
    "Inline tags": "Paragraph",
    "More inline tags": "Paragraph",
    "Inline links and images": "Paragraph",
    "Tags that pair with nothing, and tags outside the list": "Paragraph",
    "Inline tags in a heading": "ATXHeading4",
    "A centred block, as READMEs have": "HTMLBlock",
    Headings: "HTMLBlock",
    Lists: "HTMLBlock",
    "A description list": "HTMLBlock",
    "A table": "HTMLBlock",
    "A quote, a figure, a rule and code": "HTMLBlock",
    Disclosures: "HTMLBlock",
    "A block with what isn't allowed in it": "HTMLBlock",
    "An end tag on its own": "HTMLBlock",
    "HTML in a table's cells": "TableCell",
  });
});

// The look (src/export/style.ts): each element with a Markdown twin looks
// like its twin, and each without one as the safe-HTML look
// (src/html/look.ts) draws it.

/** Pairs of an HTML element and its Markdown twin, each marked by its text. */
const TWINS = `Twins: <b>html-b</b> and **md-strong**, <strong>html-strong</strong>,
<i>html-i</i> and *md-em*, <em>html-em</em>, <del>html-del</del>, <strike>html-strike</strike>,
<s>html-s</s> and ~~md-s~~, <code>html-code</code> and \`md-code\`,
<a href="https://example.com/">html-a</a> and [md-a](https://example.com/).

<h2>html-h2</h2>

## md-h2

<pre><code>html-pre
</code></pre>

\`\`\`
md-pre
\`\`\`

<blockquote>html-blockquote</blockquote>

> md-blockquote

<ul>
<li>html-li</li>
</ul>

- md-li

<table>
<tr><th>html-th</th></tr>
<tr><td>html-td</td></tr>
</table>

| md-th |
| --- |
| md-td |
`;

/** The properties a twin must have the same values of. */
const TWIN_PROPERTIES = [
  "font-family", "font-size", "font-weight", "font-style", "color", "background-color",
  "text-decoration-line", "line-height", "padding-top", "padding-left", "padding-right",
  "margin-top", "margin-bottom", "margin-left", "border-top-width", "border-left-width",
  "border-left-color", "border-top-color", "border-top-left-radius", "list-style-type",
  "text-align", "display",
];

/** For each twin, the elements to compare, found by their text. */
const PAIRS: [html: string, markdown: string][] = [
  ["html-b", "md-strong"], ["html-strong", "md-strong"], ["html-i", "md-em"],
  ["html-em", "md-em"], ["html-del", "md-s"], ["html-strike", "md-s"], ["html-s", "md-s"],
  ["html-code", "md-code"], ["html-a", "md-a"], ["html-h2", "md-h2"], ["html-pre", "md-pre"],
  ["html-blockquote", "md-blockquote"], ["html-li", "md-li"], ["html-th", "md-th"],
  ["html-td", "md-td"],
];

for (const theme of THEMES)
  test(`${theme}: an HTML element with a Markdown twin looks like its twin`, async ({ page }) => {
    await harness(page);
    const { html } = await exported(page, TWINS, { theme });
    const shown = await show(page, html);
    const looks = await shown.evaluate(
      ({ pairs, properties }) => {
        /** The innermost element whose text is `text`, or the block around it. */
        const find = (text: string) => {
          const all = [...document.body.querySelectorAll("*")].filter(
            (element) => element.textContent?.trim() === text,
          );
          let found = all.at(-1);
          // A code block's text is in its `code`: the block is the `pre`.
          if (found?.localName === "code" && found.parentElement?.localName === "pre")
            found = found.parentElement;
          // A quote's text is in its paragraph, if it has one: the quote.
          if (found?.localName === "p" && found.parentElement?.localName === "blockquote")
            found = found.parentElement;
          if (!found) throw new Error(`no ${text}`);
          return found;
        };
        const look = (element: Element) => {
          const style = getComputedStyle(element);
          return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]));
        };
        return pairs.map(([html, markdown]) => ({
          html,
          name: find(html).localName,
          look: look(find(html)),
          twin: look(find(markdown)),
        }));
      },
      { pairs: PAIRS, properties: TWIN_PROPERTIES },
    );
    for (const { html, name, look, twin } of looks)
      expect(look, `${html} (${name})`).toEqual(twin);
    await shown.close();
  });

/** HTML with each element the safe-HTML look has a rule for. */
const LOOKS = `<div>
H<sub>2</sub>O x<sup>2</sup> <small>small</small> <kbd>Ctrl</kbd> <mark>marked</mark>
<u>u</u> <ins>ins</ins> <abbr title="Title">abbr</abbr>
<dl><dt>term</dt><dd>described</dd></dl>
<details><summary>closed</summary>hidden</details>
<details open><summary>open</summary>shown</details>
</div>
`;

/** The elements LOOKS has, by a selector each, and what to compare of each. */
const LOOKED: [selector: string, properties: string[], pseudo?: string][] = [
  ["sub", ["font-size", "line-height", "position", "vertical-align", "bottom"]],
  ["sup", ["font-size", "line-height", "position", "vertical-align", "top"]],
  ["small", ["font-size"]],
  ["kbd", ["font-family", "font-size", "padding-left", "border-top-width", "border-bottom-width", "border-top-color", "border-top-left-radius", "background-color"]],
  ["mark", ["background-color", "color"]],
  ["u", ["text-decoration-line"]],
  ["ins", ["text-decoration-line"]],
  ["abbr", ["text-decoration-line", "text-decoration-style"]],
  ["dl", ["margin-top", "margin-left"]],
  ["dt", ["font-weight"]],
  ["dd", ["margin-left"]],
  ["details", ["display"]],
  ["summary", ["display", "list-style-type", "list-style-position"]],
  ["details[open] > summary", ["list-style-type"]],
  ["summary", ["color"], "::marker"],
];

for (const theme of THEMES)
  test(`${theme}: an HTML element with no Markdown twin looks as the safe-HTML look draws it`, async ({
    page,
  }) => {
    await harness(page);
    // As e2e/htmlLook.spec.ts draws it: live preview's font and line, the
    // theme's values, and the look's rules.
    const drawn = await page.evaluate(
      async ({ sample, looked, theme, url }) => {
        const html = await ((await import(url)) as HtmlHelpers).html();
        await import("../src/themes.css");
        document.documentElement.dataset.theme = theme;
        const style = document.head.appendChild(document.createElement("style"));
        style.textContent =
          ".look-test{font:16px/1.75 var(--anothermd-font);color:var(--anothermd-text);background:var(--anothermd-bg);width:600px}" +
          html.lookCSS(".look-test");
        const holder = document.body.appendChild(document.createElement("div"));
        holder.className = "look-test";
        holder.appendChild(
          html.writeDom(html.readBlock(sample).pieces, document, {
            image: () => null,
            link: (_href, _attributes, document) => document.createElement("span"),
          }),
        );
        return looked.map(([selector, properties, pseudo]) => {
          const element = holder.querySelector(selector);
          if (!element) throw new Error(`no ${selector}`);
          const computed = getComputedStyle(element, pseudo);
          return properties.map((name) => `${selector}${pseudo ?? ""} ${name}: ${computed.getPropertyValue(name)}`);
        });
      },
      { sample: LOOKS, looked: LOOKED, theme, url: HTML_HELPERS },
    );
    const { html } = await exported(page, LOOKS, { theme });
    const shown = await show(page, html);
    const looks = await shown.evaluate((looked) => looked.map(([selector, properties, pseudo]) => {
      const element = document.querySelector(`body ${selector}`);
      if (!element) throw new Error(`no ${selector}`);
      const computed = getComputedStyle(element, pseudo);
      return properties.map((name) => `${selector}${pseudo ?? ""} ${name}: ${computed.getPropertyValue(name)}`);
    }), LOOKED);
    expect(looks).toEqual(drawn);
    await shown.close();
  });

test("the document's align, width and height are drawn: a centred paragraph, a centred table, an aligned cell, a sized image", async ({
  page,
}) => {
  await harness(page);
  const text = [
    '<p align="center">centred</p>',
    '<table align="center"><tr><td align="right" width="200">right</td><th>head</th></tr></table>',
    '<img src="https://example.com/a.png" alt="sized" width="40" height="30"> <img src="https://example.com/a.png" alt="wide" width="80">',
  ].join("\n\n");
  const { html } = await exported(page, text);
  const shown = await show(page, html, {
    before: (opened) =>
      opened.route("https://example.com/**", (route) =>
        route.fulfill({ path: "bench/assets/feature-image.png" }),
      ),
  });
  await shown.evaluate(imagesSettled);
  const out = await shown.evaluate(() => {
    const table = getComputedStyle(document.querySelector("table") as Element);
    const [sized, wide] = [...document.images].map((img) => [img.width, img.height]);
    return {
      paragraph: getComputedStyle(document.querySelector("p") as Element).textAlign,
      cell: getComputedStyle(document.querySelector("td") as Element).textAlign,
      cellWidth: Math.round((document.querySelector("td") as HTMLElement).getBoundingClientRect().width),
      head: getComputedStyle(document.querySelector("th") as Element).textAlign,
      // Centred: as much room on its left as on its right.
      sides: [parseFloat(table.marginLeft), parseFloat(table.marginRight)],
      sized,
      wide,
    };
  });
  expect(out).toMatchObject({ cell: "right", head: "left", sized: [40, 30] });
  // `-webkit-center` in Chromium and WebKit, which is how they compute it.
  expect(out.paragraph).toMatch(/center$/);
  expect(out.cellWidth).toBeGreaterThanOrEqual(200);
  expect(out.sides[0]).toBeGreaterThan(100);
  expect(out.sides[0]).toBeCloseTo(out.sides[1], 0);
  // With no height of its own, an image keeps its shape (120 by 80).
  expect(out.wide[0]).toBe(80);
  expect(out.wide[1]).toBeCloseTo(53.33, 0);
  await shown.close();
});
