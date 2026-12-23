import { expect, type Page, test } from "@playwright/test";

import { openTab, start as startApp, status } from "./appTabs.ts";
import { exportWith, tabAndRust } from "./exportApp.ts";
import { exported, harness, type Helpers, HELPERS, show } from "./exporting.ts";
import { readPdf } from "./pdf.ts";
import { open, replied, start, startPrint } from "./printing.ts";
import { rust } from "./rust.ts";

// Heading ids in an export (src/export/markdown.ts, "Heading ids"): each
// Markdown heading gets an `id` by GitHub's rule, so `[Setup](#setup)`, and
// a table of contents written by hand, reach their headings in the HTML
// page and in a PDF. The renderer in the harness page, the page it writes
// shown as a browser opens an exported file, HTML…, PDF… and Print… in the
// App on the model of the Rust commands (e2e/rust.ts), and Chromium's own
// PDF of the app's page with the print view in it.

/** A body's headings: each one's name, id (null with none) and text. */
type Heading = [name: string, id: string | null, text: string];

/** renderBody() on each of `texts`: its HTML, and its headings. */
function bodies(page: Page, texts: string[]) {
  return page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      return Promise.all(
        texts.map(async (text) => {
          const html = await helpers.joined((await helpers.renderParts(text)).body);
          const template = document.createElement("template");
          template.innerHTML = html;
          return {
            html,
            headings: [...template.content.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(
              (heading): Heading => [
                heading.localName,
                heading.getAttribute("id"),
                heading.textContent ?? "",
              ],
            ),
            /** Every `id` in the body, whatever has it. */
            ids: [...template.content.querySelectorAll("[id]")].map(
              (element) => `${element.localName}#${element.id}`,
            ),
          };
        }),
      );
    },
    { texts, url: HELPERS },
  );
}

const body = async (page: Page, text: string) => (await bodies(page, [text]))[0];

test("the reported case: the heading a link names has the id it names", async ({
  page,
}) => {
  await harness(page);
  expect((await body(page, "[Setup](#setup)\n\n## Setup\n")).html).toBe(
    '<p><a href="#setup">Setup</a></p>\n<h2 id="setup">Setup</h2>\n',
  );
});

/** A heading's Markdown, and the id GitHub's rule gives it (null: none). */
const RULE: [string, string | null][] = [
  ["# Setup", "setup"],
  ["## Getting Started", "getting-started"],
  // Punctuation is dropped, and each space is a hyphen of its own.
  ["# Hello, World!", "hello-world"],
  ["# What's new in v2.0?", "whats-new-in-v20"],
  ["# a - b", "a---b"],
  ["# spaced   out", "spaced---out"],
  ["# C++ & C#", "c--c"],
  ["# 1. Numbered (first)", "1-numbered-first"],
  ["# snake_case and kebab-case", "snake_case-and-kebab-case"],
  ["# MiXeD CaSe ÀÉÎ", "mixed-case-àéî"],
  // Letters and digits of any script stay; symbols and emoji go.
  ["# Über Café 数学 ñandú", "über-café-数学-ñandú"],
  ["# Emoji 🙂 here", "emoji--here"],
  ["# Price: $5 → €4 ©", "price-5--4-"],
  // The text is what the heading shows: no marks of Markdown's.
  ["# *emphasis* and `code` and [a link](https://example.com/)", "emphasis-and-code-and-a-link"],
  ["# Escaped \\*stars\\* &amp; entities &copy;", "escaped-stars--entities-"],
  ["# The $x^2$ term", "the-x2-term"],
  ["## Closed ##", "closed"],
  ["Setext one\n===", "setext-one"],
  ["Setext\ntwo lines\n---", "setexttwo-lines"],
  // An image adds nothing, and nor does a tag that is drawn; a tag shown
  // as text is text.
  ["# ![alt text](a.png) pictured", "-pictured"],
  ["# <b>Bold</b> and <kbd>key</kbd>", "bold-and-key"],
  ["# A <script> tag", "a-script-tag"],
  ["# Tab\there", "tabhere"],
  // Nothing left to name it by: no id.
  ["# !!!", null],
  ["# 🙂", null],
  ["# ![only an image](a.png)", null],
];

test("a heading's id is GitHub's: lower case, a hyphen for each space, punctuation dropped", async ({
  page,
}) => {
  await harness(page);
  const got = await bodies(
    page,
    RULE.map(([text]) => `${text}\n`),
  );
  RULE.forEach(([text, id], i) => {
    expect(
      got[i].headings.map(([, found]) => found),
      text,
    ).toEqual([id]);
  });
  // An id is all the heading gains, and one with none has no attribute.
  const at = (text: string) => got[RULE.findIndex(([source]) => source === text)].html;
  expect(at("# Hello, World!")).toBe('<h1 id="hello-world">Hello, World!</h1>\n');
  expect(at("# !!!")).toBe("<h1>!!!</h1>\n");
  expect(at("# *emphasis* and `code` and [a link](https://example.com/)")).toBe(
    '<h1 id="emphasis-and-code-and-a-link"><em>emphasis</em> and <code>code</code> and <a href="https://example.com/">a link</a></h1>\n',
  );
});

test("repeats get -1, -2 and so on, and no two headings share an id, whatever their levels or where they are", async ({
  page,
}) => {
  await harness(page);
  const text = [
    "# Setup",
    "## Setup",
    "### SETUP",
    "Setup\n---",
    // A heading whose own text is an id already given: still its own.
    "# Setup-1",
    "# Setup",
    "# Setup 1",
    "# Setup-1",
    // In a quote and in a list item: one count for the document.
    "> ## Setup",
    "- ## Setup\n\n  text",
    // One with no id between two that repeat.
    "# ???",
    "# Other",
    "# Other",
    "",
  ].join("\n\n");
  const { headings } = await body(page, text);
  expect(headings.map(([, id]) => id)).toEqual([
    "setup",
    "setup-1",
    "setup-2",
    "setup-3",
    "setup-1-1",
    "setup-4",
    "setup-1-2",
    "setup-1-3",
    "setup-5",
    "setup-6",
    null,
    "other",
    "other-1",
  ]);
  const ids = headings.map(([, id]) => id).filter((id) => id !== null);
  expect(new Set(ids).size).toBe(ids.length);
});

test("only the renderer names a heading: an id of the document's own HTML is never written, and its HTML headings have none", async ({
  page,
}) => {
  await harness(page);
  const text = [
    '<h2 id="mine">Raw heading</h2>',
    '<div id="block"><p id="para">text</p></div>',
    '# Markdown <span id="inline">with a span</span> and <a id="anchor" href="#mine">a link</a>',
    '<h1 id="markdown-with-a-span-and-a-link">Named as the one above</h1>',
    '<details id="d"><summary id="s">More</summary></details>',
    "## Raw heading",
    "",
  ].join("\n\n");
  const { ids, headings } = await body(page, text);
  // The two Markdown headings, and nothing else, whatever asked.
  expect(ids).toEqual(["h1#markdown-with-a-span-and-a-link", "h2#raw-heading"]);
  expect(headings).toEqual([
    ["h2", null, "Raw heading"],
    ["h1", "markdown-with-a-span-and-a-link", "Markdown with a span and a link"],
    ["h1", null, "Named as the one above"],
    ["h2", "raw-heading", "Raw heading"],
  ]);
});

const FILLER = (from: number) =>
  Array.from({ length: 40 }, (_, i) => `Paragraph ${from + i} of the filler.`).join("\n\n");

/** A document with a table of contents written by hand, some pages long. */
const DOC = [
  "# Field notes",
  "- [Setup](#setup)\n- [What's new in v2.0?](#whats-new-in-v20)\n- [Setup, again](#setup-1)\n- [Über Café](#über-café)\n- [Nowhere](#nowhere)\n- [The web](https://example.com/)",
  FILLER(0),
  "## Setup",
  FILLER(40),
  "## What's new in v2.0?",
  FILLER(80),
  "## Setup",
  FILLER(120),
  "### Über Café",
  "The end.",
  "",
].join("\n\n");

/** DOC's links to a heading: the link's text, and the heading's. */
const CONTENTS: [link: string, id: string, heading: string][] = [
  ["Setup", "setup", "Setup"],
  ["What's new in v2.0?", "whats-new-in-v20", "What's new in v2.0?"],
  ["Setup, again", "setup-1", "Setup"],
  ["Über Café", "über-café", "Über Café"],
];

test("in the exported page, each link of a table of contents written by hand reaches its heading", async ({
  page,
}) => {
  await harness(page);
  const { html } = await exported(page, DOC);
  const shown = await show(page, html);
  await shown.setViewportSize({ width: 900, height: 600 });
  const headings = await shown.evaluate(() =>
    [...document.querySelectorAll("h2, h3")].map((heading) => heading.id),
  );
  expect(headings).toEqual(CONTENTS.map(([, id]) => id));
  for (const [link, id, heading] of CONTENTS) {
    await shown.evaluate(() => window.scrollTo(0, 0));
    await shown.getByRole("link", { name: link, exact: true }).click();
    // The page is at the heading the link names: it is the page's target,
    // and it is in view, where before it was pages below.
    await expect
      .poll(
        () =>
          shown.evaluate(() => {
            const target = document.querySelector(":target");
            const box = target?.getBoundingClientRect();
            return {
              id: target?.id,
              text: target?.textContent,
              // Within a pixel of the window's top edge, or below it.
              inView: box !== undefined && box.top > -1 && box.bottom <= window.innerHeight,
              scrolled: window.scrollY > 600,
              hash: decodeURIComponent(location.hash),
            };
          }),
        { message: link },
      )
      .toEqual({ id, text: heading, inView: true, scrolled: true, hash: `#${id}` });
  }
  // A link to no heading goes nowhere, as before.
  await shown.evaluate(() => window.scrollTo(0, 0));
  await shown.getByRole("link", { name: "Nowhere" }).click();
  expect(await shown.evaluate(() => document.querySelector(":target"))).toBeNull();
  expect(await shown.evaluate(() => window.scrollY)).toBe(0);
  await shown.close();
});

test("in the app: HTML…, PDF… and Print… give the same ids; the view's anchors are the page's only new ids, and go with the view", async ({
  page,
}) => {
  const path = "/notes/fields.md";
  // A heading named as the app's own root element is: its id is taken.
  const text = `${DOC}\n## Root\n\n[To the root](#root)\n`;
  const errors = await startApp(page, { files: { [path]: text } });
  await openTab(page, path);
  const before = await tabAndRust(page);
  const own = await page.evaluate(() =>
    [...document.querySelectorAll("[id]")].map((element) => element.id),
  );
  expect(own).toContain("root");
  await exportWith(page, "HTML…", "/out/fields.html");
  await expect(status(page)).toHaveText("Exported fields.html");
  await exportWith(page, "PDF…", "/out/fields.pdf");
  await expect(status(page)).toHaveText("Exported fields.pdf");
  // The PDF is written and the view gone (as on Windows): so are its ids.
  expect(
    await page.evaluate(() => [...document.querySelectorAll("[id]")].map((element) => element.id)),
  ).toEqual(own);
  await exportWith(page, "Print…");
  await expect(status(page)).toHaveText("Opened the print dialog");

  const model = await rust(page);
  const pages = [
    model.files["/out/fields.html"],
    ...model.prints.map((print) => print.view?.html ?? ""),
  ];
  const ids = await page.evaluate(
    (pages) =>
      pages.map((html) =>
        [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("[id]")].map(
          (element) => `${element.localName}#${element.id}`,
        ),
      ),
    pages,
  );
  const expected = [
    "h1#field-notes",
    "h2#setup",
    "h2#whats-new-in-v20",
    "h2#setup-1",
    "h3#über-café",
    "h2#root",
  ];
  expect(ids).toEqual([expected, expected, expected]);

  // The view Print… left: the host has an anchor for each heading id but
  // the one the app's page has already, each a link to itself, drawn at
  // the start of its heading by a slot.
  const view = await page.evaluate(() => {
    const host = document.querySelector(".md-print-view");
    const root = host?.shadowRoot;
    if (!host || !root) throw new Error("no print view");
    return {
      anchors: [...host.children].map((anchor) => ({
        name: anchor.localName,
        id: anchor.id,
        href: anchor.getAttribute("href"),
        at: root.querySelector(`slot[name="${anchor.slot}"]`)?.parentElement?.id,
        first: root.querySelector(`slot[name="${anchor.slot}"]`)?.previousSibling === null,
      })),
      slots: root.querySelectorAll("slot").length,
      // The app's own element is still the page's `root`.
      root: document.getElementById("root")?.localName,
    };
  });
  const anchored = expected.slice(0, -1).map((id) => id.slice(id.indexOf("#") + 1));
  expect(view.anchors).toEqual(
    anchored.map((id) => ({ name: "a", id, href: `#${id}`, at: id, first: true })),
  );
  expect(view.slots).toBe(anchored.length);
  expect(view.root).toBe("div");
  // Printed again, the new view has its own anchors: the old view's,
  // gone with it, don't count as ids the page has already.
  await exportWith(page, "Print…");
  await expect.poll(async () => (await rust(page)).prints.length).toBe(3);
  await expect(status(page)).toHaveText("Opened the print dialog");
  expect(
    await page.evaluate(() =>
      [...(document.querySelector(".md-print-view")?.children ?? [])].map((anchor) => anchor.id),
    ),
  ).toEqual(anchored);
  expect(await page.locator(".md-print-view").count()).toBe(1);
  // Exporting changed nothing about the tab or its text.
  expect(await tabAndRust(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test("Chromium's PDF of the app's page: each link to a heading goes to it, as in the PDF of the exported page alone", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "page.pdf() is Chromium's");
  const options = { preferCSSPageSize: true, printBackground: true };
  // The exported page alone, light, as the view is.
  await harness(page);
  const { html } = await exported(page, DOC, { theme: "light" });
  const alone = await show(page, html);
  const own = readPdf(await alone.pdf(options));
  await alone.close();

  await start(page, { "/notes/fields.md": DOC });
  const id = await open(page, "/notes/fields.md");
  await startPrint(page, "print", { id, text: DOC });
  expect(await replied(page)).toEqual({ dialog: true });
  const app = readPdf(await page.pdf(options));

  // Four links to a heading, each with its place named in the PDF; the
  // link to no heading isn't one, and the link to the web is a URL.
  // A name is the link's fragment as a URL has it, per cent signs and
  // all, and a PDF writes a per cent sign as `#25`.
  const names = (name: string) =>
    decodeURIComponent(
      name.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      ),
    );
  expect(app.jumps.map((jump) => names(jump.name))).toEqual(CONTENTS.map(([, id]) => id));
  expect(app.links.map((link) => link.url)).toEqual(["https://example.com/"]);
  const round = (n: number) => Math.round(n * 100) / 100;
  const places = (pdf: typeof app) =>
    pdf.jumps.map((jump) => {
      const to = pdf.destinations.find((destination) => destination.name === jump.name);
      return {
        name: jump.name,
        from: [jump.page, round(jump.left), round(jump.top), round(jump.right), round(jump.bottom)],
        to: to && [to.page, round(to.left), round(to.top)],
      };
    });
  // The same links, in the same places, to the same places as the page
  // alone: on its heading's page, at the heading's top.
  expect(places(app)).toEqual(places(own));
  for (const { to } of places(app)) expect(to).toBeDefined();
  const pages = places(app).map(({ to }) => to?.[0] ?? 0);
  expect(pages[0]).toBeGreaterThan(1);
  expect([...pages].sort((a, b) => a - b)).toEqual(pages);
  expect(new Set(pages).size).toBeGreaterThan(2);
  // And the two PDFs are the same pages of text: the anchors move nothing.
  expect(app.pages.map((p) => p.text)).toEqual(own.pages.map((p) => p.text));
});

test("thousands of headings with the same text are each numbered on from the last, not counted up from 1", async ({
  page,
}) => {
  await harness(page);
  const count = 50_000;
  const result = await page.evaluate(
    async ({ count, url }) => {
      const helpers = (await import(url)) as Helpers;
      await helpers.renderParts("# warm up\n");
      const from = performance.now();
      const { body } = await helpers.renderParts("# Same\n".repeat(count));
      const ms = performance.now() - from;
      const ids = [...body.chunks.join("").matchAll(/<h1 id="([^"]*)">/g)].map(([, id]) => id);
      return { ms, count: ids.length, unique: new Set(ids).size, last: ids.at(-1) };
    },
    { count, url: HELPERS },
  );
  expect(result).toMatchObject({ count, unique: count, last: `same-${count - 1}` });
  // Under a second when each is numbered on from the last; minutes when
  // each is counted up from 1.
  expect(result.ms).toBeLessThan(15_000);
  test.info().annotations.push({ type: "time", description: `${Math.round(result.ms)} ms` });
});
