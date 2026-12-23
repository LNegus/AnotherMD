import { readdirSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

import { dataURL, exported, harness, type Helpers, HELPERS, show } from "./exporting.ts";
import { imagesSettled } from "./exportLook.ts";
import { ALLOWED, GLOBAL, OWN } from "./html/lists.ts";

// Export's renderer (src/export/render.ts), in the harness page, with no
// Tauri: it reads a document as the mounted live preview does, writes
// nothing of the document's as HTML but what src/html/'s allowlist
// rebuilds, and gives a page that stands alone. How the page looks is
// e2e/exportLook.spec.ts's, how it prints e2e/exportPrint.spec.ts's, and a
// document's HTML in it e2e/exportSafeHtml.spec.ts's.

const DOCUMENTS = [
  "bench/feature.md",
  // Where a renderer can read Markdown differently from live preview.
  "e2e/export/parity.md",
  ...readdirSync("bench/corpus")
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `bench/corpus/${name}`),
];

for (const path of DOCUMENTS)
  test(`${path}: the export has as many of each construct as live preview draws`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await harness(page);
    // After an empty first line, where the caret is: the cursor is outside
    // every block.
    const text = `\n${readFileSync(path, "utf8")}`;
    const { live, exported } = await page.evaluate(
      async ({ text, path, url }) => {
        const helpers = (await import(url)) as Helpers;
        window.harness.mountAt(text, path);
        await window.harness.rendered();
        const page = await helpers.render(text);
        return {
          live: await helpers.liveCounts(),
          exported: helpers.exportCounts(await helpers.joined(page)),
        };
      },
      { text, path, url: HELPERS },
    );
    const { headingLines, ...drawn } = live;
    // Live preview's Markdown and the document's HTML as it draws it
    // (e2e/exportPage.ts, liveCounts): the HTML's headings, links, images,
    // lists and tables are the export's too.
    expect(exported).toEqual(drawn);
    expect(headingLines).toBeGreaterThanOrEqual(
      drawn.headings.reduce((sum, n) => sum + n, 0),
    );
    expect(errors).toEqual([]);
  });

// Everything the renderer writes: the elements, and the attributes each may
// have. For Markdown, its own, a heading's `id` among them, which the renderer
// makes from the heading's text (e2e/exportHeadingIds.spec.ts); for a
// document's HTML, the allowlist's, as e2e/html/lists.ts lists it, and none of
// `style`, `class` or `id`.
const MARKDOWNS: Record<string, string[]> = {
  H1: ["id"], H2: ["id"], H3: ["id"], H4: ["id"], H5: ["id"], H6: ["id"],
  P: [], BR: [], HR: [], STRONG: [], EM: [], S: [],
  // A task's list item has a class, so it shows no bullet.
  UL: [], OL: ["class", "start"], LI: ["class"],
  INPUT: ["type", "tabindex", "aria-disabled", "checked"],
  BLOCKQUOTE: [], PRE: ["class"], CODE: [], SPAN: ["class"],
  A: ["href", "title"], IMG: ["src", "alt", "title"],
  TABLE: ["class"], THEAD: [], TBODY: [], TR: [], TH: ["class"], TD: ["class"],
};
const WRITTEN: Record<string, string[]> = { ...MARKDOWNS };
for (const name of ALLOWED) {
  const element = name.toUpperCase();
  WRITTEN[element] = [
    ...new Set([...(WRITTEN[element] ?? []), ...Object.keys(GLOBAL), ...Object.keys(OWN[name] ?? {})]),
  ];
}

/** What a page is made of, for the tests of what it may hold. */
function inventory() {
  const unknown: string[] = [];
  for (const element of document.body.querySelectorAll("*")) {
    const allowed = WRITTEN_IN_PAGE[element.tagName] as string[] | undefined;
    if (!allowed) unknown.push(`<${element.tagName.toLowerCase()}>`);
    for (const { name } of element.attributes)
      if (!allowed?.includes(name)) unknown.push(`${element.tagName.toLowerCase()}[${name}]`);
  }
  return {
    unknown,
    head: [...document.head.children].map((element) => element.outerHTML.replace(/<style>[\s\S]*<\/style>/, "<style>")),
    bodyClass: document.body.className,
    hrefs: [...document.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    sources: [...document.querySelectorAll("img")].map((img) => img.getAttribute("src")),
    text: document.body.innerText,
    bold: [...document.querySelectorAll("b")].map((b) => b.textContent),
    visible: getComputedStyle(document.body).display,
    pwned: (window as { pwned?: unknown }).pwned ?? null,
  };
}
declare const WRITTEN_IN_PAGE: Record<string, string[]>;

/** inventory() of `page`, once its images have loaded or failed. */
async function inventoryOf(page: Page) {
  await page.evaluate(
    (written) => Object.assign(window, { WRITTEN_IN_PAGE: written }),
    WRITTEN,
  );
  await page.evaluate(imagesSettled);
  return page.evaluate(inventory);
}

// Every way a document might get script into its export. Each would set
// window.pwned if it ran.
const HOSTILE = `# Title <script>window.pwned = 1</script>

<script>window.pwned = 2</script>

<img src=x onerror="window.pwned = 3">

Inline <img src=x onerror="window.pwned = 4"> and <b onclick="window.pwned = 5" onmouseover="window.pwned = 5">bold</b>.

[a link](javascript:window.pwned=6) and <javascript:window.pwned=7> and [mixed case](JaVaScRiPt:window.pwned=6)

![an image](javascript:window.pwned=8) ![quoted](x"onerror="window.pwned=9) ![alt "onerror="window.pwned=9](x.png)

<iframe src="javascript:window.pwned = 10" srcdoc="<script>parent.pwned = 10</script>"></iframe>

<style>body { display: none }</style>

<svg onload="window.pwned = 11"><script>window.pwned = 11</script></svg>

\`\`\`html
</code></pre><script>window.pwned = 12</script>
\`\`\`

\`\`\`"><script>window.pwned=12</script>
code
\`\`\`

[a reference][ref] and [another][vb] and [entities](&#106;avascript&colon;window.pwned=13) and [tab](java&Tab;script:window.pwned=13)

[ref]: javascript:window.pwned=13 "a title"
[vb]: vbscript:window.pwned=13

<a href="javascript:window.pwned = 14">a raw link</a> [with a title](https://example.com '"><script>window.pwned=14</script>')

| <script>window.pwned = 15</script> | \`<script>window.pwned = 15</script>\` |
| --- | --- |
| <img src=x onerror="window.pwned = 16"> | [cell](data:text/html,<script>window.pwned=16</script>) |

</style><script>window.pwned = 17</script>

<!-- --><script>window.pwned = 18</script><!-- -->

<div title="</pre><script>window.pwned = 19</script>">

- [x] <input onfocus="window.pwned = 20" autofocus>
- <details open ontoggle="window.pwned = 20">

<base href="javascript:window.pwned = 21//"><meta http-equiv="refresh" content="0;url=javascript:window.pwned=21"><link rel="stylesheet" href="https://example.com/x.css">

<form action="javascript:window.pwned = 22"><button autofocus>go</button></form>

www.example.com/<script>window.pwned=23</script> and https://example.com/"onmouseover="window.pwned=23
`;

const HOSTILE_TITLE = `</title><script>window.pwned = 24</script>`;

for (const policy of ["under the page's own policy", "with its policy taken out"])
  test(`raw HTML, script, event handlers and javascript: links come out as text or inert, ${policy}`, async ({
    page,
  }) => {
    await harness(page);
    const { html } = await exported(page, HOSTILE, { title: HOSTILE_TITLE });
    // Without the policy, nothing but the escaping stands between the
    // document and the page.
    const meta = /<meta http-equiv="Content-Security-Policy"[^>]*>\n/;
    expect(html).toMatch(meta);
    // What the page fetches: its images' sources, and nothing else. (An
    // image whose source is `javascript:` is a failed image, not a script.)
    const fetched: string[] = [];
    const shown = await show(page, policy.startsWith("under") ? html : html.replace(meta, ""), {
      before: (opened) =>
        opened.route("**/*", (route) => {
          fetched.push(`${route.request().resourceType()} ${route.request().url()}`);
          return route.abort();
        }),
    });
    const found = await inventoryOf(shown);
    // No element or attribute but the renderer's own: no <script>, no
    // handler, no <iframe>, <style>, <svg>, <base>, <meta>, <link>, <form>.
    expect(found.unknown).toEqual([]);
    expect(found.pwned).toBeNull();
    // The document's HTML that the allowlist hasn't is there, as text.
    for (const source of [
      "Title <script>window.pwned = 1</script>",
      "<script>window.pwned = 2</script>",
      "<style>body { display: none }</style>",
      "</code></pre><script>window.pwned = 12</script>",
      "</style><script>window.pwned = 17</script>",
      '<form action="javascript:window.pwned = 22"><button autofocus>go</button></form>',
    ])
      expect(found.text).toContain(source);
    // What it has is drawn, without its handlers, and a link to javascript:
    // is its text alone.
    for (const drawn of ["<img src=x", "<b onclick", "bold</b>", '<a href="javascript:'])
      expect(found.text).not.toContain(drawn);
    expect(found.text).toContain("a raw link");
    expect(found.bold).toEqual(["bold"]);
    expect(found.visible).toBe("block");
    // A link goes to an http(s) or mailto address or nowhere.
    expect(found.hrefs.length).toBeGreaterThanOrEqual(9);
    for (const href of found.hrefs)
      if (href !== null)
        expect(["http:", "https:", "mailto:"], href).toContain(
          new URL(href, "https://base.example/").protocol,
        );
    expect(found.hrefs.filter((href) => href === null).length).toBeGreaterThanOrEqual(7);
    // The title is text too.
    expect(await shown.title()).toBe(HOSTILE_TITLE);
    for (const request of fetched) expect(request).toMatch(/^image /);
    // Clicking a link that was given no address, or a task's checkbox,
    // runs nothing, goes nowhere and ticks nothing.
    const ticked = () =>
      shown.locator("input").evaluateAll((boxes) =>
        boxes.map((box) => (box as HTMLInputElement).checked),
      );
    const before = await ticked();
    expect(before).toEqual([true]);
    for (const target of await shown.locator("a:not([href]), input").all())
      await target.click({ force: true });
    expect(shown.url()).toBe("about:blank");
    expect(await ticked()).toEqual(before);
    expect((await shown.evaluate(inventory)).pwned).toBeNull();
  });

test("a link is written with its address only if it is http(s), mailto, relative or a fragment", async ({
  page,
}) => {
  const links: [markdown: string, href: string | null][] = [
    ["[a](https://example.com/a?b=c&d=e#f)", "https://example.com/a?b=c&d=e#f"],
    ["[a](http://example.com)", "http://example.com"],
    ["[a](HTTPS://EXAMPLE.COM/Path)", "HTTPS://EXAMPLE.COM/Path"],
    ["[a](mailto:someone@example.com)", "mailto:someone@example.com"],
    ["[a](other.md)", "other.md"],
    ["[a](../up/other%20file.md)", "../up/other%20file.md"],
    ["[a](<a file.md>)", "a%20file.md"],
    ["[a](/absolute/path)", "/absolute/path"],
    ["[a](#fragment)", "#fragment"],
    ["[a](?query=1)", "?query=1"],
    ["[a](//example.com/network)", "//example.com/network"],
    ["<https://example.com/angle>", "https://example.com/angle"],
    ["<someone@example.com>", "mailto:someone@example.com"],
    ["www.example.com", "http://www.example.com"],
    ["[a](javascript:alert(1))", null],
    ["[a](JAVASCRIPT:alert(1))", null],
    ["[a](vbscript:x)", null],
    ["[a](data:text/html,x)", null],
    ["[a](file:///etc/passwd)", null],
    ["[a](C:\\Notes\\me\\a.md)", null],
    ["[a](ftp://example.com/file)", null],
    ["[a](tel:+123)", null],
    ["[a](blob:https://example.com/1)", null],
    ["<xmpp:someone@example.com>", null],
    ["[a]()", ""],
  ];
  await harness(page);
  const { html } = await exported(page, links.map(([markdown]) => markdown).join("\n\n"));
  const shown = await show(page, html);
  expect((await inventoryOf(shown)).hrefs).toEqual(links.map(([, href]) => href));
});

test("local images are listed in order with the page cut at each, and other sources stay as written", async ({
  page,
}) => {
  const text = [
    '![one](pics/one.png "A title") text ![two](<two words.png>)',
    "![remote](https://example.com/remote.png?a=1&b=2) ![plain http](http://example.com/plain.png)",
    "![data](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7) ![file](file:///C:/pics/a.png) ![network](//server/share/a.png) ![empty]()",
    "| ![drive](C:\\pics\\three.png) |\n| --- |\n| ![again](pics/one.png) |",
    "> - [![linked](in%20a/link.png)](https://example.com)",
  ].join("\n\n");
  await harness(page);
  const { chunks, images } = await exported(page, text);
  expect(images).toEqual([
    "pics/one.png",
    "two words.png",
    "C:\\pics\\three.png",
    "pics/one.png",
    "in%20a/link.png",
  ]);
  // One more chunk than images, cut inside each one's `src`.
  expect(chunks).toHaveLength(images.length + 1);
  for (const chunk of chunks.slice(0, -1)) expect(chunk).toMatch(/<img src="$/);
  expect(chunks[1]).toMatch(/^" alt="one" title="A title"> text <img src="$/);
  expect(chunks[2]).toMatch(/^" alt="two">/);
  expect(chunks[5]).toMatch(/^" alt="linked"><\/a>/);
  expect(chunks.join("")).not.toContain("\0");
  // The others, as written.
  const all = chunks.join("");
  for (const source of [
    "https://example.com/remote.png?a=1&amp;b=2",
    "http://example.com/plain.png",
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "file:///C:/pics/a.png",
    "//server/share/a.png",
    "",
  ])
    expect(all).toContain(`<img src="${source}" alt=`);

  // Joined with a data: URL for each local image, as Rust writes the
  // page, it shows them, and the remote one, under its own policy; that
  // refuses http: and file:, and no request is made for them.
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
  const drawn = await shown.evaluate(() =>
    [...document.images].map((img) => `${img.alt}: ${img.naturalWidth}`),
  );
  expect(drawn).toEqual([
    "one: 120",
    "two: 120",
    "remote: 120",
    "plain http: 0",
    "data: 1",
    "file: 0",
    "network: 0",
    "empty: 0",
    "drive: 120",
    "again: 120",
    "linked: 120",
  ]);
  expect(fetched).toEqual(["https://example.com/remote.png?a=1&b=2"]);
});

test("the export finds the image sources the editor and Rust find (e2e/image-sources.md)", async ({
  page,
}) => {
  const sources = readFileSync("e2e/image-sources.txt", "utf8").split("\n").filter(Boolean);
  await harness(page);
  const { images } = await exported(page, readFileSync("e2e/image-sources.md", "utf8"));
  expect([...new Set(images)].sort()).toEqual([...sources].sort());
});

test("the page stands alone: one stylesheet, no script, nothing from elsewhere, every rule under one class", async ({
  page,
}) => {
  await harness(page);
  // Without its front matter, whose title would title the page in place
  // of the file's name (e2e/exportFrontMatter.spec.ts).
  const text = readFileSync("bench/feature.md", "utf8").replace(/^---\n[^]*?\n---\n/, "");
  expect(text.startsWith("\n# Feature document\n")).toBe(true);
  for (const [theme, scheme] of [
    ["auto", "light dark"],
    ["light", "light"],
    ["dark", "dark"],
  ] as const) {
    const { html } = await exported(page, text, { theme, title: 'Tom & "Jerry" <1>' });
    expect(html.startsWith("<!doctype html>\n<html>\n<head>\n")).toBe(true);
    expect(html.endsWith("</body>\n</html>\n")).toBe(true);
    // Nothing from elsewhere in the stylesheet, and no style on an element.
    expect(html).not.toMatch(/@import|@font-face|url\(|\sstyle="/);
    const shown = await show(page, html);
    const found = await inventoryOf(shown);
    expect(found.head).toEqual([
      '<meta charset="utf-8">',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'">`,
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<meta name="color-scheme" content="${scheme}">`,
      "<title>Tom &amp; \"Jerry\" &lt;1&gt;</title>",
      "<style>",
    ]);
    expect(found.bodyClass).toBe("md-export");
    expect(found.unknown).toEqual([]);
    // Every rule's every selector is under the root class; the at-rules
    // that can't be are the page's size and the list counter.
    const rules = await shown.evaluate(() => {
      const unscoped: string[] = [];
      let count = 0;
      const walk = (list: CSSRuleList) => {
        for (const rule of list) {
          if (rule instanceof CSSStyleRule) {
            count += 1;
            for (const selector of rule.selectorText.split(","))
              if (!/^\.md-export(?![\w-])/.test(selector.trim())) unscoped.push(rule.selectorText);
          } else if (rule instanceof CSSMediaRule) walk(rule.cssRules);
          else if (!/^@(page|counter-style md-export-paren)\b/.test(rule.cssText))
            unscoped.push(rule.cssText);
        }
      };
      for (const sheet of document.styleSheets) walk(sheet.cssRules);
      return { sheets: document.styleSheets.length, count, unscoped };
    });
    expect(rules.sheets).toBe(1);
    expect(rules.count).toBeGreaterThan(50);
    expect(rules.unscoped).toEqual([]);
    await shown.close();
  }
  // A tab with no file.
  expect((await exported(page, text, { title: "" })).html).toContain("<title>Untitled</title>");
});

test("the body and the stylesheet alone, in another page: its rules reach nothing outside its root", async ({
  page,
}) => {
  await harness(page);
  const text = "# Heading\n\nA paragraph with `code`.\n\n![image](a.png)\n";
  const result = await page.evaluate(
    async ({ text, url }) => {
      const helpers = (await import(url)) as Helpers;
      const { body, styles, root } = await helpers.renderParts(text, { theme: "dark" });
      const look = (element: Element) => {
        const style = getComputedStyle(element);
        return [style.fontFamily, style.fontSize, style.color, style.backgroundColor, style.margin].join(" | ");
      };
      // Something of the page's own, before and after.
      const outside = document.body.appendChild(document.createElement("div"));
      outside.innerHTML = "<h1>Outside</h1><p>Text <code>code</code></p>";
      const before = [...outside.querySelectorAll("*")].map(look);
      // As the print view does (src/export/print.ts): a constructed
      // stylesheet, which the app's policy allows, and the body in an
      // element with the root's class.
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      const inside = document.body.appendChild(document.createElement("div"));
      inside.className = root;
      inside.innerHTML = await helpers.joined(body, ["/bench/assets/feature-image.png"]);
      const heading = inside.querySelector("h1");
      const image = inside.querySelector("img");
      return {
        root,
        chunks: body.chunks.length,
        images: body.images,
        html: inside.innerHTML,
        before,
        after: [...outside.querySelectorAll("*")].map(look),
        heading: heading && getComputedStyle(heading).fontSize,
        background: getComputedStyle(inside).backgroundColor,
        src: image?.getAttribute("src"),
      };
    },
    { text, url: HELPERS },
  );
  expect(result.root).toBe("md-export");
  expect(result.chunks).toBe(2);
  expect(result.images).toEqual(["a.png"]);
  expect(result.html).toBe(
    '<h1 id="heading">Heading</h1>\n<p>A paragraph with <code>code</code>.</p>\n<p><img src="/bench/assets/feature-image.png" alt="image"></p>\n',
  );
  expect(parseFloat(result.heading ?? "")).toBeCloseTo(30, 2);
  expect(result.background).toBe("rgb(30, 30, 30)");
  expect(result.after).toEqual(result.before);
});

// A render waits for each code block's language to load, and one parser
// serves every render. Two renders started together, before either
// language has loaded, must not take each other's images or highlighting.
test("exports started together each give what they give alone, while their code's languages are still loading", async ({
  page,
}) => {
  await harness(page);
  const a =
    "# A\n\n```rust\nfn ferris() { let x = 1; }\n```\n\n![one](one.png)\n\n" +
    "<details>\n<summary>A's</summary>\n\n<script>a()</script> <img src=\"a.png\">\n";
  const b =
    "# B\n\n![two](two.png)\n\n```python\ndef adder(x):\n    return x\n```\n\n" +
    '<div onclick="x()">raw <img src="html.png"> <style>b {}</style></div>\n\n![three](sub/three.png)\n';
  const { together, alone, printed } = await page.evaluate(
    async ({ a, b, url }) => {
      const helpers = (await import(url)) as Helpers;
      const { renderBody } = await import("../src/export/render.ts");
      const together = await Promise.all([
        helpers.render(a),
        helpers.render(b),
        helpers.render(a, { theme: "dark" }),
        // The print view's, with every `details` open.
        renderBody(a, { openDetails: true }),
      ]);
      const alone = [
        await helpers.render(a),
        await helpers.render(b),
        await helpers.render(a, { theme: "dark" }),
        await renderBody(a, { openDetails: true }),
      ];
      return { together, alone, printed: alone[3].chunks.join("") };
    },
    { a, b, url: HELPERS },
  );
  expect(together).toEqual(alone);
  expect(alone[0].images).toEqual(["one.png", "a.png"]);
  expect(alone[1].images).toEqual(["two.png", "html.png", "sub/three.png"]);
  expect(alone[2].images).toEqual(["one.png", "a.png"]);
  expect(alone[0].chunks.join("")).toContain("<details>");
  expect(printed).toContain('<details open="">');
  // Each has its own code, highlighted, and nothing of the other's.
  const [first, second] = together.map((page) => page.chunks.join(""));
  expect(first).toContain('<span class="');
  expect(second).toContain('<span class="');
  expect(first).toContain("ferris");
  expect(first).not.toContain("adder");
  expect(second).toContain("adder");
  expect(second).not.toContain("ferris");
});

// Bare autolinks on one long line (src/export/markdown.ts, UrlEnds). Each
// of these lines took from seconds to minutes to export, all of it on the
// page's one thread, when each URL read the line again from its start for
// the `[` before it, a URL's end was read again for each `)` or entity
// taken off it, a domain again for each `www.` in it, and a long word of a
// domain again from each of its letters. Each takes well under a second
// now. The limit is far above that, for a busy machine, and far below what
// they took.
const LINE_LIMIT = 5000;
const LONG_LINES: { name: string; line: string; links: number; first: string | null }[] = [
  {
    name: "20,000 URLs",
    line: "see http://example.com/a/b ".repeat(20_000),
    links: 20_000,
    first: "http://example.com/a/b",
  },
  {
    name: "40,000 www. addresses",
    line: "www.example.com ".repeat(40_000),
    links: 40_000,
    first: "http://www.example.com",
  },
  {
    name: "40,000 URLs, each after a [ that stays open",
    line: "[http://a.b ".repeat(40_000),
    links: 40_000,
    first: "http://a.b",
  },
  {
    name: "a URL and 200,000 )",
    line: `http://a.b/${")".repeat(200_000)}`,
    links: 1,
    first: "http://a.b/",
  },
  {
    // markdown-it reads `&amp;` as `&`, so the URL ends in 100,000 `&amp;`.
    name: "a URL and 100,000 entities",
    line: `http://a.b/${"&amp;amp;".repeat(100_000)}`,
    links: 1,
    first: "http://a.b/",
  },
  {
    name: "50,000 www. before a domain with a _",
    line: `${"www.".repeat(50_000)}a_b.c`,
    links: 0,
    first: null,
  },
  {
    name: "a domain of two 150,000-letter words",
    line: `http://${"a".repeat(150_000)}.${"b".repeat(150_000)}.c`,
    links: 1,
    first: `http://${"a".repeat(150_000)}.${"b".repeat(150_000)}.c`,
  },
  {
    name: "40,000 URLs inside 40,000 open [, each ending at a ]",
    line: `${"[".repeat(40_000)}${"www.a.b/]".repeat(40_000)}`,
    links: 40_000,
    first: "http://www.a.b/",
  },
];

for (const c of LONG_LINES)
  test(`one line of ${c.name}: the export finds its links without holding the page`, async ({
    page,
  }) => {
    await harness(page);
    const { took, links, first } = await page.evaluate(
      async ({ line, url }) => {
        const helpers = (await import(url)) as Helpers;
        // The parser made before the clock starts.
        await helpers.render("http://example.com");
        const start = performance.now();
        const { chunks } = await helpers.render(line);
        const took = performance.now() - start;
        const hrefs = [...chunks.join("").matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);
        return { took, links: hrefs.length, first: hrefs[0] ?? null };
      },
      { line: c.line, url: HELPERS },
    );
    expect(took).toBeLessThan(LINE_LIMIT);
    expect(links).toBe(c.links);
    expect(first).toBe(c.first);
  });
