import { expect, type Page, test } from "@playwright/test";

import {
  changes,
  getMarkdown,
  LINE,
  lineStart,
  mount,
  openHarness,
  press,
  rendered,
  select,
  texts,
} from "./livePreviewHtml.ts";

// Inline HTML in live preview (src/editor/livePreview/html.ts). Off the
// lines being edited, a pair of tags the safe-HTML reading pairs
// (src/html/) has its tags hidden and its content drawn as the element,
// with the Markdown inside it still drawn; on a line being edited the tags
// show as typed, and the element looks the same. `<br>` is a line break,
// `<img>` is drawn as a Markdown image is, and `<a href>` as a Markdown
// link is: a span, never an `<a>`. A tag that pairs with nothing, and every
// tag outside the allowlist, shows as its source. Drawing never changes the
// document.

/** The elements drawn as themselves in a line of text. */
const PHRASING = [
  "b", "i", "strong", "em", "u", "s", "strike", "del", "ins", "sub", "sup",
  "code", "kbd", "mark", "tt", "small", "q", "samp", "var", "abbr", "cite",
  "dfn", "time", "span", "bdo", "ruby",
];

/** What an element looks like: the properties its look can set. */
const LOOK = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "textDecorationLine",
  "textDecorationStyle", "backgroundColor", "color", "borderBottomWidth",
  "borderTopWidth", "paddingLeft", "verticalAlign", "position", "top", "bottom",
] as const;

/**
 * For line `n`: its text, the names of the elements a document's HTML put
 * in it, and, for the first `name` element in it, its text, its look, its
 * attributes and whether the text `bold` in it is drawn bold.
 */
const lineOf = (page: Page, n: number, name?: string) =>
  page.locator(LINE).nth(n).evaluate(
    (line, { name, LOOK }) => {
      // Not CodeMirror's own: its highlighting's spans have a class, and
      // a hidden range's is marked as no part of the text.
      const own = (element: Element) =>
        !element.matches("span[class], span[contenteditable], img.cm-widgetBuffer") ||
        element.matches(".cm-lp-link, .cm-lp-image, .cm-lp-html-void");
      const element = name
        ? line.querySelector(name === "span" ? "span:not([class]):not([contenteditable])" : name)
        : null;
      const style = element ? getComputedStyle(element) : null;
      const bold = element
        ? [...element.querySelectorAll("span")].find((span) => span.textContent === "bold")
        : undefined;
      return {
        text: line.textContent ?? "",
        elements: [...line.querySelectorAll("*")].filter(own).map((e) => e.localName),
        height: line.getBoundingClientRect().height,
        found: element && {
          text: element.textContent ?? "",
          look: Object.fromEntries(LOOK.map((property) => [property, style?.[property]])),
          attributes: Object.fromEntries(
            Array.from(element.attributes, (a) => [a.name, a.value]),
          ),
          bold: bold ? Number(getComputedStyle(bold).fontWeight) >= 700 : null,
        },
      };
    },
    { name, LOOK },
  );

/** `paragraphs`, each a paragraph of its own, then a last line for the caret. */
const paragraphs = (lines: string[]) => `${lines.join("\n\n")}\n\nend`;

test("each inline element of the allowlist is drawn as itself off the edited line, with the Markdown inside it drawn, and shows its tags as typed on it, looking the same", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Tall enough that every line is drawn, wherever the caret is: lines
  // are counted from the first.
  await page.setViewportSize({ width: 1280, height: 2400 });
  const errors = await openHarness(page);
  const source = (name: string) => `before <${name}>in **bold** it</${name}> after`;
  const doc = paragraphs(PHRASING.map(source));
  await mount(page, doc);
  for (const [i, name] of PHRASING.entries()) {
    const n = 2 * i;
    const off = await lineOf(page, n, name);
    expect(off.text, name).toBe("before in bold it after");
    expect(off.elements, name).toEqual([name]);
    expect(off.found?.text, name).toBe("in bold it");
    expect(off.found?.bold, name).toBe(true);

    // The caret on its line: the tags show, and nothing else changes.
    await select(page, lineStart(doc, n) + 3);
    const on = await lineOf(page, n, name);
    expect(on.text, name).toBe(source(name));
    expect(on.elements, name).toEqual([name]);
    expect(on.found?.text, name).toBe("in **bold** it");
    expect(on.found?.bold, name).toBe(true);
    expect(on.found?.look, name).toEqual(off.found?.look);
    expect(on.height, name).toBe(off.height);
    // The other lines stay drawn.
    const other = await lineOf(page, n === 0 ? 2 : n - 2);
    expect(other.text, name).toBe("before in bold it after");
  }
  await select(page, doc.length);
  expect(await texts(page)).toEqual(doc.split("\n").map((line) => line.replace(/<[^>]+>|\*\*/g, "")));
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("the elements with no Markdown twin have the safe-HTML look, in light and dark, and none makes its line taller", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const lines = [
    "a plain line",
    "<kbd>K</kbd> key",
    "<mark>M</mark> mark",
    "H<sub>2</sub>O and x<sup>2</sup>",
    "<u>u</u> <ins>ins</ins> <s>s</s> <strike>strike</strike> <del>del</del>",
    '<small>small</small> <abbr title="An abbreviation">abbr</abbr> <samp>no title</samp>',
    "<code>html code</code> and `md code`",
    "<b>b</b> <strong>strong</strong> <i>i</i> <em>em</em> <q>q</q>",
  ];
  await mount(page, paragraphs(lines));

  /** The look of each element named, and the theme's own colours. */
  const looks = () =>
    page.evaluate((LOOK) => {
      const content = document.querySelector("#host")?.firstElementChild?.shadowRoot;
      if (!content) throw new Error("no editor");
      const look = (selector: string) => {
        const element = content.querySelector(`.cm-content ${selector}`);
        if (!element) throw new Error(`no ${selector}`);
        const style = getComputedStyle(element);
        return Object.fromEntries(LOOK.map((p) => [p, style[p]])) as Record<
          (typeof LOOK)[number],
          string
        >;
      };
      const probe = document.body.appendChild(document.createElement("div"));
      const colour = (property: string) => {
        probe.style.color = `var(${property})`;
        return getComputedStyle(probe).color;
      };
      const out = {
        text: look(".cm-line"),
        kbd: look("kbd"),
        mark: look("mark"),
        sub: look("sub"),
        sup: look("sup"),
        u: look("u"),
        ins: look("ins"),
        s: look("s"),
        strike: look("strike"),
        del: look("del"),
        small: look("small"),
        abbr: look("abbr"),
        samp: look("samp"),
        code: look("code"),
        mdCode: look(".cm-lp-code:not(code)"),
        b: look("b"),
        strong: look("strong"),
        i: look("i"),
        em: look("em"),
        markBg: colour("--anothermd-mark-bg"),
        markText: colour("--anothermd-mark-text"),
        heights: [...content.querySelectorAll(".cm-content .cm-line")].map(
          (line) => line.getBoundingClientRect().height,
        ),
      };
      probe.remove();
      return out;
    }, LOOK);

  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(async (theme) => {
      window.harness.setTheme(theme);
      await window.harness.rendered();
    }, theme);
    const look = await looks();
    const size = parseFloat(look.text.fontSize);
    // A key: a box with a heavier lower edge, in smaller type.
    expect(look.kbd.borderTopWidth, theme).toBe("1px");
    expect(look.kbd.borderBottomWidth, theme).toBe("2px");
    expect(parseFloat(look.kbd.fontSize), theme).toBeCloseTo(size * 0.85, 1);
    expect(parseFloat(look.kbd.paddingLeft), theme).toBeGreaterThan(0);
    // A highlight, in the theme's colours.
    expect(look.mark.backgroundColor, theme).toBe(look.markBg);
    expect(look.mark.color, theme).toBe(look.markText);
    // Small text below and above the line.
    for (const script of [look.sub, look.sup]) {
      expect(parseFloat(script.fontSize), theme).toBeCloseTo(size * 0.75, 1);
      expect(script.position, theme).toBe("relative");
      expect(script.verticalAlign, theme).toBe("baseline");
    }
    expect(parseFloat(look.sub.bottom), theme).toBeLessThan(0);
    expect(parseFloat(look.sup.top), theme).toBeLessThan(0);
    for (const underlined of [look.u, look.ins])
      expect(underlined.textDecorationLine, theme).toBe("underline");
    for (const struck of [look.s, look.strike, look.del])
      expect(struck.textDecorationLine, theme).toBe("line-through");
    expect(parseFloat(look.small.fontSize), theme).toBeCloseTo(size * 0.85, 1);
    expect(look.abbr.textDecorationLine, theme).toBe("underline");
    expect(look.abbr.textDecorationStyle, theme).toBe("dotted");
    expect(look.samp.textDecorationLine, theme).toBe("none");
    // Inline code, as Markdown's.
    expect(look.code.backgroundColor, theme).toBe(look.mdCode.backgroundColor);
    expect(look.code.backgroundColor, theme).not.toBe("rgba(0, 0, 0, 0)");
    for (const bold of [look.b, look.strong]) expect(Number(bold.fontWeight), theme).toBe(700);
    for (const italic of [look.i, look.em]) expect(italic.fontStyle, theme).toBe("italic");
    // Every line is as tall as the plain one, and every blank line between
    // them the gap between two paragraphs, 12 px.
    const heights = `${theme}: ${look.heights.join(" ")}`;
    expect(new Set(look.heights.filter((_, i) => i % 2 === 0)).size, heights).toBe(1);
    expect(new Set(look.heights.filter((_, i) => i % 2 === 1)), heights).toEqual(new Set([12]));
  }
  // Light's highlight and dark's differ.
  expect(errors).toEqual([]);
});

test("an element keeps the attributes the allowlist allows, and no other: no style, class, id or handler", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = paragraphs([
    '<abbr title="T &amp; t">a</abbr>',
    '<bdo dir="RTL">abc</bdo>',
    '<span lang="fr" title="x">s</span>',
    '<time datetime="2026-11-24">t</time>',
    '<span style="color:red" class="c" id="i" onclick="alert(1)" title="kept" data-x="1">styled</span>',
    '<kbd STYLE="position:fixed" Title="K">k</kbd>',
  ]);
  await mount(page, doc);
  const attributes = async (n: number, name: string) =>
    (await lineOf(page, 2 * n, name)).found?.attributes;
  expect(await attributes(0, "abbr")).toEqual({ title: "T & t" });
  expect(await attributes(1, "bdo")).toEqual({ dir: "rtl" });
  expect(await attributes(2, "span")).toEqual({ lang: "fr", title: "x" });
  expect(await attributes(3, "time")).toEqual({ datetime: "2026-11-24" });
  expect(await attributes(4, "span")).toEqual({ title: "kept" });
  expect(await attributes(5, "kbd")).toEqual({ title: "K" });
  expect((await lineOf(page, 8, "span")).found?.look.color).toBe(
    (await lineOf(page, 4, "span")).found?.look.color,
  );
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a tag that pairs with nothing, and every tag outside the allowlist, shows as its source", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const lines = [
    "an <b>unclosed start",
    "an unopened</b> end",
    "an <foo>unknown</foo> element",
    "a <script>alert(1)</script> script",
    'an <iframe src="https://example.com/"></iframe> frame',
    "a <!-- comment --> and <?pi?> and <!DOCTYPE html>",
    '<style>p{color:red}</style> <button onclick="alert(1)">press</button> <input value="x">',
    '<svg onload="alert(1)"><circle r="1"/></svg> <video src="x.mp4"></video>',
    "<b>bold <i>crossed</b> italic</i>",
    "a <script><b>in a script</b></script> then <b>bold</b>",
  ];
  const doc = paragraphs(lines);
  await mount(page, doc);
  const shown = await texts(page);
  // As typed: nothing hidden.
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7])
    expect(shown[2 * n], lines[n]).toBe(lines[n]);
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7])
    expect((await lineOf(page, 2 * n)).elements, lines[n]).toEqual([]);
  // Pairs nest and never cross: the `b` is one, and the `i`'s tags are
  // text.
  expect(shown[16]).toBe("bold <i>crossed italic</i>");
  expect((await lineOf(page, 16, "b")).found?.text).toBe("bold <i>crossed");
  expect((await lineOf(page, 16)).elements).toEqual(["b"]);
  // What is in a script is never drawn; what follows it is.
  expect(shown[18]).toBe("a <script><b>in a script</b></script> then bold");
  expect((await lineOf(page, 18, "b")).found?.text).toBe("bold");
  expect(
    await page.locator(".cm-content").locator("script, iframe, style, button, input, svg, video").count(),
  ).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a block-level element inside a paragraph has its tags hidden and its content left in the line; a link with no address the app allows is no link", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const lines = [
    'text <div align="center">in a div</div> after',
    "text <h2>heading</h2> <p>para</p> <li>item</li> after",
    'a <a href="javascript:alert(1)">script link</a> and <a>bare</a> and <a href="file:///etc/passwd">file</a>',
    "cells <td>with no table</td> here",
  ];
  const doc = paragraphs(lines);
  await mount(page, doc);
  const shown = await texts(page);
  expect(shown[0]).toBe("text in a div after");
  expect(shown[2]).toBe("text heading para item after");
  expect(shown[4]).toBe("a script link and bare and file");
  expect(shown[6]).toBe("cells with no table here");
  // A plain span stands for each block-level element, with nothing of it.
  expect((await lineOf(page, 0, "span")).found).toMatchObject({ text: "in a div", attributes: {} });
  expect((await lineOf(page, 0)).elements).toEqual(["span"]);
  expect((await lineOf(page, 2)).elements).toEqual(["span", "span", "span"]);
  for (const n of [4, 6]) expect((await lineOf(page, n)).elements).toEqual([]);
  expect(await page.locator(LINE).locator("div, h2, p, li, td, a").count()).toBe(0);
  expect(await page.locator(".cm-content [data-md-link]").count()).toBe(0);
  // On its line, each shows as typed.
  await select(page, lineStart(doc, 4) + 1);
  expect((await texts(page))[4]).toBe(lines[2]);
  expect(await page.locator(".cm-content [data-md-link]").count()).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("an HTML link is drawn as a Markdown link is: a span with the link's look and its address, never an <a>", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const lines = [
    'An <a href="https://example.com/a?b=1&amp;c=2" title="T">HTML *link*</a> here.',
    "A [Markdown link](https://example.com/md) here.",
    'A <a href="mailto:a@example.com">mail</a>, a <a href="other.md">relative</a> and a <a href="#top">fragment</a>.',
  ];
  const doc = paragraphs(lines);
  await mount(page, doc);
  const links = () =>
    page.locator(".cm-content .cm-lp-link").evaluateAll((els) =>
      els.map((el) => ({
        tag: el.localName,
        text: el.textContent,
        url: el.getAttribute("data-md-link"),
        title: el.getAttribute("title"),
        colour: getComputedStyle(el).color,
        underline: getComputedStyle(el).textDecorationLine,
      })),
    );
  const drawn = await links();
  expect(drawn.map(({ tag, text, url }) => [tag, text, url])).toEqual([
    ["span", "HTML link", "https://example.com/a?b=1&c=2"],
    ["span", "Markdown link", "https://example.com/md"],
    ["span", "mail", "mailto:a@example.com"],
    ["span", "relative", "other.md"],
    ["span", "fragment", "#top"],
  ]);
  // The look, and the tooltip, of a Markdown link.
  expect(drawn[0].colour).toBe(drawn[1].colour);
  expect(drawn[0].underline).toBe("underline");
  expect(drawn[0].title).toBe("https://example.com/a?b=1&c=2\nCtrl+click to open");
  expect((await texts(page))[0]).toBe("An HTML link here.");
  expect(await page.locator(".cm-content a").count()).toBe(0);

  // On its line the tags show, and carry the address too, for a Ctrl+click.
  await select(page, 1);
  expect((await texts(page))[0]).toBe(lines[0]);
  const carried = await page.locator(LINE).first().evaluate((line) => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const out: Record<string, string | null> = {};
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const link = node.parentElement?.closest("[data-md-link]");
      out[node.textContent ?? ""] = link ? link.getAttribute("data-md-link") : null;
    }
    return out;
  });
  const url = "https://example.com/a?b=1&c=2";
  expect(carried["An "]).toBeNull();
  expect(carried["a"]).toBe(url);
  expect(carried["HTML "]).toBe(url);
  expect(carried[" here."]).toBeNull();
  expect(await page.locator(".cm-content a").count()).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("<br> is a line break off the edited line, in a paragraph and in a table's cell; <wbr> and <hr> are drawn as themselves", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = [
    "one<br>two<br/>three<br />four",
    "",
    "plain",
    "",
    "| a | b |",
    "| --- | --- |",
    "| x<br>y | **z**<BR>w |",
    "",
    "long<wbr>word and a rule<hr>after",
    "",
    "end",
  ].join("\n");
  await mount(page, doc);
  const plain = (await lineOf(page, 2)).height;
  const first = await lineOf(page, 0);
  expect(first.text).toBe("onetwothreefour");
  expect(first.elements).toEqual(["span", "br", "span", "br", "span", "br"]);
  expect(first.height).toBeCloseTo(4 * plain, 0);
  // A cell's break.
  const cells = await page.locator(".cm-content .cm-lp-table td").evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent,
      breaks: el.querySelectorAll("br").length,
      rows: Math.round(
        (el.getBoundingClientRect().height - 2 * parseFloat(getComputedStyle(el).paddingTop)) /
          parseFloat(getComputedStyle(el).lineHeight),
      ),
    })),
  );
  expect(cells).toEqual([
    { text: "xy", breaks: 1, rows: 2 },
    { text: "zw", breaks: 1, rows: 2 },
  ]);
  const last = await lineOf(page, 5);
  expect(last.text).toBe("longword and a ruleafter");
  expect(last.elements).toEqual(["span", "wbr", "span", "hr"]);

  // On its line, the tags show and nothing breaks it.
  await select(page, 2);
  const on = await lineOf(page, 0);
  expect(on.text).toBe("one<br>two<br/>three<br />four");
  expect(on.elements).toEqual([]);
  expect(on.height).toBe(plain);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

/** Every image widget drawn, in order. */
const images = (page: Page) =>
  page.locator(".cm-content .cm-lp-image").evaluateAll((els) =>
    els.map((el) => {
      const img = el.querySelector("img");
      const box = img?.getBoundingClientRect();
      return {
        broken: el.classList.contains("cm-lp-image-broken"),
        text: el.textContent,
        title: img ? img.title : (el as HTMLElement).title,
        alt: img ? img.alt : null,
        path: img ? new URL(img.src).pathname : null,
        host: img ? new URL(img.src).host : null,
        width: box ? Math.round(box.width) : null,
        height: box ? Math.round(box.height) : null,
        line: el.closest(".cm-line")?.textContent ?? null,
      };
    }),
  );

test("an HTML <img> in a line is drawn as a Markdown image is: loaded through the image hook, with its alt, title, width and height, and after its tag on the edited line", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const lines = [
    'As it is: <img src="feature-image.png" alt="As it is" title="A title">',
    'Narrow: <img src="feature-image.png" width="60" alt="Narrow">',
    'Low: <img src="feature-image.png" height="20">',
    'Both: <img alt="Both" width="30" height="50" src="./feature-image.png">',
    'Half: <img src="feature-image.png" width="50%">',
    'text <IMG SRC=feature-image.png WIDTH=24> in a line',
    "![Markdown](feature-image.png)",
  ];
  const doc = paragraphs(lines);
  await mount(page, doc, undefined, "bench/assets/doc.md");
  const drawn = await images(page);
  const PATH = "/bench/assets/feature-image.png";
  expect(drawn.map(({ broken, path }) => [broken, path])).toEqual(
    lines.map(() => [false, PATH]),
  );
  // The pattern is 120 by 80.
  expect(drawn.map(({ width, height }) => [width, height])).toEqual([
    [120, 80],
    [60, 40],
    [30, 20],
    [30, 50],
    [drawn[4].width, drawn[4].height],
    [24, 16],
    [120, 80],
  ]);
  const lineWidth = await page.locator(LINE).first().evaluate((line) => {
    const style = getComputedStyle(line);
    return line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  });
  expect(drawn[4].width).toBeCloseTo(lineWidth / 2, -1);
  expect(drawn[4].height).toBeCloseTo(lineWidth / 3, -1);
  expect(drawn.map(({ alt, title }) => [alt, title])).toEqual([
    ["As it is", "A title"],
    ["Narrow", ""],
    ["", ""],
    ["Both", ""],
    ["", ""],
    ["", ""],
    ["Markdown", ""],
  ]);
  // In place of its tag.
  expect(drawn[0].line).toBe("As it is: ");
  expect(drawn[5].line).toBe("text  in a line");

  // On its line: the tag as typed, and the image after it.
  await select(page, lineStart(doc, 2) + 1);
  const on = await images(page);
  expect(on[1]).toEqual({ ...drawn[1], line: lines[1] });
  expect((await texts(page))[2]).toBe(lines[1]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("an HTML <img> the image rules refuse is drawn broken, and nothing is asked for it; a remote https image loads", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  const pixel = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  await page.route("https://remote.test/**", (route) =>
    route.fulfill({ contentType: "image/gif", body: pixel }),
  );
  const lines = [
    '<img src="http://plain.test/a.png" alt="Plain http">',
    '<img src="javascript:alert(1)" alt="A script">',
    '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Data">',
    '<img src="file:///etc/passwd" alt="A file">',
    '<img src="//other.test/a.png" alt="Another host">',
    '<img alt="No source">',
    '<img src="missing.png" alt="Missing" title="Gone">',
    '<img src="https://remote.test/a.gif" alt="Remote" width="10" height="10">',
  ];
  const doc = paragraphs(lines);
  await mount(page, doc, undefined, "bench/assets/doc.md");
  const drawn = await images(page);
  expect(drawn.map(({ broken, text }) => [broken, text])).toEqual([
    [true, "Plain http"],
    [true, "A script"],
    [true, "Data"],
    [true, "A file"],
    [true, "Another host"],
    [true, "No source"],
    [true, "Missing"],
    [false, ""],
  ]);
  expect(drawn[6].title).toBe("Gone");
  expect(drawn[7]).toMatchObject({ host: "remote.test", width: 10, height: 10, alt: "Remote" });
  // Only the file that isn't there and the remote image were asked for.
  const asked = requested.filter((url) => /\.(png|gif)|plain\.test|other\.test|passwd/.test(url));
  expect(asked.map((url) => new URL(url).pathname).sort()).toEqual([
    "/a.gif",
    "/bench/assets/missing.png",
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("inline HTML is drawn in a heading, a list item, a quote and a table's cell, where one element is one box whatever is inside it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = [
    "# Heading <kbd>K</kbd>",
    "",
    "- item <mark>marked</mark>",
    "",
    "> quote <u>under</u>",
    "",
    "<kbd>a</kbd><kbd>b</kbd> then <kbd>one **bold** box</kbd>",
    "",
    "| a | b |",
    "| --- | --- |",
    "| <kbd>a</kbd><kbd>b</kbd> | <kbd>one **bold** box</kbd> |",
    "| <ul><li>first</li><li>second <b>b</b></li></ul> | H<sub>2</sub>O <a href=\"https://example.com/c\">cell link</a> |",
    "",
    "end",
  ].join("\n");
  await mount(page, doc);
  expect((await texts(page)).slice(0, 7)).toEqual([
    "Heading K",
    "",
    "• item marked",
    "",
    "quote under",
    "",
    "ab then one bold box",
  ]);
  expect((await lineOf(page, 0, "kbd")).found?.text).toBe("K");
  expect((await lineOf(page, 2, "mark")).found?.text).toBe("marked");
  expect((await lineOf(page, 4, "u")).found?.text).toBe("under");
  const boxes = (selector: string) =>
    page.locator(selector).evaluateAll((els) => els.map((el) => el.textContent));
  expect(await boxes(`${LINE} kbd`)).toEqual(["K", "a", "b", "one bold box"]);
  expect(await boxes(".cm-content .cm-lp-table kbd")).toEqual(["a", "b", "one bold box"]);
  // In a cell, a list is a list.
  const cell = page.locator(".cm-content .cm-lp-table tbody tr").nth(1).locator("td");
  expect(await cell.nth(0).locator("ul > li").allTextContents()).toEqual(["first", "second b"]);
  expect(await cell.nth(0).locator("li b").count()).toBe(1);
  expect(await cell.nth(1).locator("sub").textContent()).toBe("2");
  expect(await cell.nth(1).locator("span.cm-lp-link").getAttribute("data-md-link")).toBe(
    "https://example.com/c",
  );
  expect(await page.locator(".cm-content a").count()).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a pair over two lines of a paragraph draws both, and each line shows only its own tag when edited", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "before <u>line one\nline two</u> after\n\nend";
  await mount(page, doc);
  expect((await texts(page)).slice(0, 2)).toEqual(["before line one", "line two after"]);
  expect((await lineOf(page, 0, "u")).found?.text).toBe("line one");
  expect((await lineOf(page, 1, "u")).found?.text).toBe("line two");
  await select(page, 2);
  expect((await texts(page)).slice(0, 2)).toEqual(["before <u>line one", "line two after"]);
  await select(page, doc.indexOf("two"));
  expect((await texts(page)).slice(0, 2)).toEqual(["before line one", "line two</u> after"]);
  expect((await lineOf(page, 0, "u")).found?.text).toBe("line one");
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("typing in and around an element edits its source, and it is drawn with the edit; undo brings the text back", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Press <kbd>Ctrl</kbd> now\n\nend";
  await mount(page, doc);
  await select(page, doc.indexOf("</kbd>"));
  await page.keyboard.type("+C");
  await rendered(page);
  expect((await texts(page))[0]).toBe("Press <kbd>Ctrl+C</kbd> now");
  expect((await lineOf(page, 0, "kbd")).found?.text).toBe("Ctrl+C");
  // A tag typed whole is drawn once the caret leaves its line.
  await press(page, "End");
  await page.keyboard.type(" and <mark>this</mark>");
  await select(page, await page.evaluate(() => window.harness.getMarkdown().then((m) => m.length)));
  expect((await texts(page))[0]).toBe("Press Ctrl+C now and this");
  expect((await lineOf(page, 0, "mark")).found?.text).toBe("this");
  expect(await getMarkdown(page)).toBe(
    "Press <kbd>Ctrl+C</kbd> now and <mark>this</mark>\n\nend",
  );
  // A start tag with its end tag deleted is text again.
  const end = (await getMarkdown(page)).indexOf("</mark>");
  await page.evaluate(async (end) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: end, to: end + 7 } });
    await window.harness.rendered();
  }, end);
  expect((await texts(page))[0]).toBe("Press Ctrl+C now and <mark>this");
  expect((await lineOf(page, 0)).elements).toEqual(["kbd"]);
  expect(errors).toEqual([]);
});
