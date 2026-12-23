import { expect, type Page, test } from "@playwright/test";

import {
  ATTACKS,
  BAD_ADDRESSES,
  BAD_SCHEMES,
  JAVASCRIPT_SPELLINGS,
} from "./html/attacks.ts";
import type { Input, Result } from "./htmlPage.ts";
import {
  harness,
  HELPERS,
  type Helpers,
  opened,
  runAll,
  SETTLE,
  type Watch,
} from "./htmlRun.ts";

// A hostile document: the attacks in e2e/html/attacks.ts, read as an HTML
// block, as inline tags and through both Markdown parsers, and written by
// both writers. Nothing in them may run, nothing may be requested, and
// nothing outside the allowlist may come out: in the DOM writer's nodes,
// put live in the harness page with hooks that make a real `img` and a real
// `a`; and in the string writer's text, set as HTML in that page, and
// opened as a page of its own with no Content-Security-Policy to save it.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

/** `value` as it goes between an attribute's double quotes. */
const quoted = (value: string) => value.replaceAll('"', "&quot;");

/**
 * Every address that must not load or be followed, in a link and an
 * image. Not, as an image, the ones that are https: to a URL parser
 * (`https:attack.test/x`): the Markdown images' rule loads those, as it
 * loads any https: image (src/images.ts), and a link to one is refused
 * only for having no `//`.
 */
const ADDRESSES = [
  ...JAVASCRIPT_SPELLINGS.map((spelling) => `${spelling}alert(1)`),
  ...BAD_SCHEMES,
  ...BAD_ADDRESSES,
].flatMap((address) => [
  `<a href="${quoted(address)}">x</a>`,
  ...(/^https:/i.test(address) ? [] : [`<img src="${quoted(address)}" alt="x">`]),
]);

const EVERY = [...ATTACKS, ...ADDRESSES];

/** Each attack as every kind of input the module is given. */
const inputsFor = (attack: string): Input[] => [
  { block: attack },
  { inline: [attack] },
  { markdown: attack, parser: "markdown-it" },
  { markdown: attack, parser: "lezer" },
  { markdown: `x ${attack} y`, parser: "markdown-it" },
  { markdown: `x ${attack} y`, parser: "lezer" },
  { markdown: `> - ${attack}\n\n# ${attack}\n\n| ${attack.replaceAll("|", "\\|").replaceAll("\n", " ")} |\n| --- |\n`, parser: "markdown-it" },
  { markdown: `> - ${attack}\n\n# ${attack}\n\n| ${attack.replaceAll("|", "\\|").replaceAll("\n", " ")} |\n| --- |\n`, parser: "lezer" },
];

/** A one-pixel image, as the export puts a local image in its page. */
const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * `html`, the string writer's, with each local image's source, which the
 * specs' writer marks `local:` (e2e/htmlPage.ts), as an image inside the
 * page: what Rust makes of an exported page's marks. A value is escaped,
 * so it ends at the first quote.
 */
const inlined = (html: string) => html.replace(/ src="local:[^"]*"/g, ` src="${PIXEL}"`);

/** What a live page holds that no document's HTML may put there. */
const forbidden = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".html-test script, .html-test iframe, .html-test object, .html-test embed, .html-test style, .html-test link, .html-test meta, .html-test base, .html-test form, .html-test input, .html-test button, .html-test svg, .html-test math, .html-test video, .html-test audio, .html-test template, .html-test [style], .html-test [class], .html-test [id], .html-test [name], .html-test [target]",
      ),
    ].map((element) => element.outerHTML.slice(0, 80)),
  );

test("the watch sees what it is there to see: a script, a handler and a request, from HTML that was not made safe", async ({
  page,
}) => {
  const raw = '<img src="http://attack.test/a.png" onerror="alert(1)"><script>confirm(2)</script>';
  const shown = await opened(page, raw);
  await shown.page.waitForTimeout(SETTLE);
  expect(watch.ran.sort()).toEqual(["alert:1", "confirm:2"]);
  expect(shown.requests).toEqual(["http://attack.test/a.png"]);

  watch.ran.length = 0;
  await page.evaluate((raw) => {
    const holder = document.body.appendChild(document.createElement("div"));
    holder.innerHTML = raw;
  }, raw);
  await page.waitForTimeout(SETTLE);
  expect(watch.ran).toEqual(["alert:1"]);
  expect(watch.requests).toEqual(["http://attack.test/a.png"]);
});

test("no attack runs a script, makes a request or gets anything outside the allowlist into the DOM writer's nodes or the string writer's text", async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(ATTACKS.length).toBeGreaterThan(350);
  expect(new Set(ATTACKS).size).toBe(ATTACKS.length);
  const inputs = EVERY.flatMap(inputsFor);
  const results: Result[] = [];
  // In batches, so no one call's result is too large to send back.
  for (let from = 0; from < inputs.length; from += 400)
    results.push(
      ...(await runAll(page, inputs.slice(from, from + 400), { hooks: "real", attach: true })),
    );

  const failures: string[] = [];
  results.forEach((result, i) => {
    const label = JSON.stringify(inputs[i]).slice(0, 200);
    for (const violation of result.domViolations) failures.push(`DOM ${violation} from ${label}`);
    for (const violation of result.htmlViolations) failures.push(`string ${violation} from ${label}`);
    // Both writers show the same text: what one hides, the other hides.
    // (Its order can differ: a browser moves text out of a table.)
    if (!result.sameCharacters) failures.push(`the text differs for ${label}`);
  });
  expect(failures.slice(0, 20)).toEqual([]);

  // The DOM writer's nodes are in the page now. Nothing ran or loaded.
  await page.waitForTimeout(SETTLE);
  expect(await forbidden(page)).toEqual([]);
  expect(watch).toEqual({ ran: [], requests: [] });

  // The string writer's text, set as HTML in the same page.
  // Each in a div of the test's own, which an attack that leaves an
  // element open can end up inside.
  const written = results.map(({ html }) => `<div data-attack>${inlined(html)}</div>`).join("\n");
  await page.evaluate((written) => {
    const holder = document.body.appendChild(document.createElement("div"));
    holder.innerHTML = written;
    holder.className = "html-test";
  }, written);
  await page.waitForTimeout(SETTLE);
  expect(await forbidden(page)).toEqual([]);
  expect(watch).toEqual({ ran: [], requests: [] });

  // And opened as a file, where a script in it would run as it loads.
  const shown = await opened(page, written);
  await shown.page.waitForTimeout(SETTLE);
  expect(watch.ran).toEqual([]);
  expect(shown.requests).toEqual([]);
  const inside = await shown.page.evaluate(() => ({
    elements: [...new Set([...document.body.querySelectorAll("*")].map((e) => e.localName))].sort(),
    attributes: [
      ...new Set(
        [...document.body.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((a) => a.name)),
      ),
    ].sort(),
    links: [...document.links].map((a) => a.protocol).filter((p) => !["http:", "https:", "mailto:"].includes(p)),
    sources: [...document.images].filter((img) => img.hasAttribute("src")).map((img) => img.getAttribute("src")),
  }));
  expect(inside.attributes).toEqual(
    expect.arrayContaining(["data-attack", "href", "src", "alt", "title"]),
  );
  // `data-attack` is the test's own, on the div around each attack.
  const allowedAttributes = [
    "align", "alt", "data-attack", "colspan", "datetime", "dir", "height", "href", "lang", "open",
    "rowspan", "src", "start", "title", "type", "valign", "value", "width", "border",
    "cellpadding", "cellspacing", "reversed",
  ];
  expect(inside.attributes.filter((name) => !allowedAttributes.includes(name))).toEqual([]);
  expect(inside.links).toEqual([]);
  // Every image written with a source is one of the document's own.
  expect(inside.sources.filter((src) => src !== PIXEL)).toEqual([]);
  const allowed = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    return Object.keys(html.ELEMENTS);
  }, HELPERS);
  expect(inside.elements.filter((name) => !allowed.includes(name))).toEqual([]);
});

test("an attack split over a paragraph's tags, a table's cells or two blocks is no more than its parts", async ({
  page,
}) => {
  const documents = [
    // Half a tag in each of two inline pieces.
    "x <b title=\"y\n\n<script>alert(1)</script>\">z</b>",
    "<div title=\"\n\n<img src=x onerror=alert(1)>\n\n\">",
    // A comment or a raw-text element opened in one block and closed in another.
    "<!--\n\n<img src=x onerror=alert(1)>\n\n-->",
    "<textarea>\n\n<img src=x onerror=alert(1)>\n\n</textarea>",
    "<xmp>\n\n<script>alert(1)</script>\n\n</xmp>",
    "<details>\n\n<script>alert(1)</script>\n\n</details>",
    "<div>\n\n[x](javascript:alert(1)) <img src=x onerror=alert(1)>\n\n</div>",
    "<a href=\"https://example.com/\">\n\n<a href=\"javascript:alert(1)\">x</a>\n\n</a>",
    "<table>\n\n<tr><td><script>alert(1)</script>\n\n</table>",
    "| <b onclick=alert(1)> | </b><script>alert(1)</script> |\n| --- | --- |\n| <img src=x onerror=alert(1)> | <a href=javascript:alert(1)>x</a> |\n",
    "- <details ontoggle=alert(1) open>\n\n  x\n\n- </details><script>alert(1)</script>\n",
    "> <svg>\n>\n> <script>alert(1)</script>\n\n</svg><img src=x onerror=alert(1)>\n",
    "<pre>\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n</pre>",
    "`<script>alert(1)</script>` <script>alert(1)</script> `<img src=x onerror=alert(1)>`",
    "```html\n<script>alert(1)</script>\n```\n\n<script>alert(1)</script>\n",
    "<b>*x <script>alert(1)</script>* [y</b>](javascript:alert(1))",
    "<a href=\"x.md\">![a](javascript:alert(1))</a> <img src=\"x\nonerror=alert(1)\">",
  ];
  const inputs = documents.flatMap((markdown): Input[] => [
    { markdown, parser: "markdown-it" },
    { markdown, parser: "lezer" },
  ]);
  const results = await runAll(page, inputs, { hooks: "real", attach: true });
  results.forEach((result, i) => {
    const label = JSON.stringify(inputs[i]);
    expect([...result.domViolations, ...result.htmlViolations], label).toEqual([]);
    expect(result.sameCharacters, label).toBe(true);
  });
  await page.waitForTimeout(SETTLE);
  expect(await forbidden(page)).toEqual([]);
  const shown = await opened(
    page,
    results.map(({ html }) => `<div>${inlined(html)}</div>`).join("\n"),
  );
  await shown.page.waitForTimeout(SETTLE);
  expect(shown.requests).toEqual([]);
  expect(watch).toEqual({ ran: [], requests: [] });
});
