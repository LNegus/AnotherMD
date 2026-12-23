import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import type { Input, Result } from "./htmlPage.ts";
import { harness, HELPERS, type Helpers, run, runAll, type Watch } from "./htmlRun.ts";

// A document's text, and what of its HTML stays text (src/html/read.ts,
// text.ts), in the harness page: what isn't an allowed tag comes out
// exactly as typed from both writers, and character references decode as a
// browser decodes them.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

test.afterEach(() => {
  expect(watch).toEqual({ ran: [], requests: [] });
});

const clean = (result: Result) => [...result.domViolations, ...result.htmlViolations];

/** HTML that has no allowed tag and no character reference in it. */
const AS_TYPED = [
  // Tags outside the list, with what is in them.
  "<script>alert(1)</script>",
  '<iframe src="https://example.com/" width=100></iframe>',
  "<style>\n  b { color: red; }\n  a > b { x: y }\n</style>",
  "<script>if (a < b && c > d) { x = '</b>'; }</script>",
  "<script>document.write('<b>bold</b>')</script>",
  "<textarea><b>not bold</b>\n\n<i>nor this</i></textarea>",
  "<title>a <b>title</b></title>",
  "<xmp><b>x</b></xmp>",
  "<noscript><b>x</b></noscript>",
  "<SCRIPT>x</SCRIPT>",
  "<script>x</SCRIPT  >",
  "<script>never closed <b>x</b>",
  "<script>x</script >",
  "<font color=\"red\" face='x' size=3>",
  "<center>",
  "</center>",
  "<svg viewBox=\"0 0 1 1\"><path d=\"M0 0\"/></svg>",
  "<x-custom-element some-attribute>",
  "<user@example.com>",
  "<https://example.com/>",
  "<foo:bar>",
  // Comments, processing instructions, declarations and CDATA.
  "<!-- a comment -->",
  "<!-- a comment with <b>tags</b> and -- dashes -->",
  "<!---->",
  "<!-->",
  "<!--->",
  "<!-- never closed <b>x</b>",
  "<!--\nover\n\nlines\n-->",
  "<?php echo '<b>x</b>'; ?>",
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<? never closed <b>x</b>",
  "<!DOCTYPE html>",
  "<!doctype html PUBLIC \"-//W3C//DTD HTML 4.01//EN\">",
  "<!ELEMENT br EMPTY>",
  "<!x never closed <b>x</b",
  "<![CDATA[some <b>data</b> ]] > ]]>",
  "<![CDATA[never closed <b>x</b>",
  // A `<` that starts nothing.
  "<",
  "<<",
  "a < b",
  "a <b",
  "1 < 2 > 1",
  "x <= y >= z <> w",
  "<3",
  "< b>",
  "</ b>",
  "</>",
  "<>",
  "<!>",
  "<!->",
  "<1b>",
  "<-b>",
  "<b",
  "<b title=\"never closed",
  "<b title='never closed>",
  "</b",
  "a <b and no more",
  "tab\tand   spaces   and\nline\n\nbreaks\n",
  "quotes \" ' ` and > alone",
  "unicode: café 漢字 🎉    ",
  "\r\ncarriage\rreturns\r\n",
];

test("what isn't an allowed tag comes out byte for byte from both writers: a tag outside the list and its content, a comment, a processing instruction, a declaration, CDATA, and a < that starts nothing", async ({
  page,
}) => {
  const results = await runAll(page, AS_TYPED.map((block): Input => ({ block })), {
    hooks: "real",
    attach: true,
  });
  results.forEach((result, i) => {
    const source = AS_TYPED[i];
    const label = JSON.stringify(source);
    expect(clean(result), label).toEqual([]);
    expect(result.dom, label).toEqual([source]);
    expect(result.domText, label).toBe(source);
    expect(result.parsed, label).toEqual([source]);
    expect(result.open, label).toEqual([]);
  });

  // The same in the middle of allowed HTML, which is drawn around it.
  const around = await runAll(
    page,
    AS_TYPED.filter((source) => !source.includes("never closed") && !/<[^>]*$/.test(source)).map(
      (source): Input => ({ block: `<p><b>bold</b> ${source} <i>italic</i></p>` }),
    ),
  );
  around.forEach((result) => {
    expect(clean(result), result.html).toEqual([]);
    expect(result.domText, result.html).toBe(result.parsedText);
  });
});

test("in a paragraph, both Markdown parsers' inline tags that aren't allowed come out as typed", async ({
  page,
}) => {
  const paragraphs = [
    "x <script>alert(1)</script> y",
    "x <iframe src=\"https://example.com/\"></iframe> y",
    "x <!-- a comment --> y <?pi?> z <!DOCTYPE html> w <![CDATA[c]]> v",
    "x <font color=red>red</font> and <b>bold</b> <center>",
    "a < b and c > d, <3, <>, </>, <b",
    "x <style>b{}</style> <svg/onload=alert(1)> y",
    "# A heading <script>x</script>",
    "| a <script>x</script> | b |\n| --- | --- |\n| <style>y</style> | <!-- z --> |",
  ];
  const inputs = paragraphs.flatMap((markdown): Input[] => [
    { markdown, parser: "markdown-it" },
    { markdown, parser: "lezer" },
  ]);
  const results = await runAll(page, inputs, { hooks: "real", attach: true });
  results.forEach((result, i) => {
    const input = inputs[i] as Extract<Input, { markdown: string }>;
    const label = JSON.stringify(input);
    expect(clean(result), label).toEqual([]);
    expect(result.sameText, label).toBe(true);
    // Every tag that isn't `b` is still there, as typed.
    const tags = (text: string) => text.match(/<[^<>]*>/g)?.filter((tag) => !/^<\/?b>$/.test(tag));
    expect(tags(result.domText), label).toEqual(tags(input.markdown));
  });
  // The editor's parser gives the source itself, less the drawn tags.
  expect(results[1].domText).toBe(paragraphs[0]);
  expect(results[7].domText).toBe(paragraphs[3].replace(/<\/?b>/g, ""));
});

/** The elements whose content HTML doesn't read as HTML (read.ts, RAW_TEXT). */
const RAW_TEXT = [
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript",
];

test("in a paragraph, a heading and a table cell, everything inside a script, a style and their kind stays source through both parsers and both writers: no element, image or link is made from it", async ({
  page,
}) => {
  /** `name`'s element, with allowed tags, two images and a link inside. */
  const element = (name: string) =>
    `<${name}><b>x</b> <img src="https://attack.test/a.png"> <img src=a.png> ` +
    `<a href="https://example.com/">y</a><br></${name}>`;
  /** [a document, the element in it, whether an `i` follows it]. */
  const documents: [string, string, boolean][] = RAW_TEXT.flatMap((name) => {
    const inside = element(name);
    const run = `before ${inside} after <i>z</i>`;
    return [
      [run, inside, true],
      [`# ${run}`, inside, true],
      [`| a | ${run} |\n| --- | --- |\n| b | c |`, inside, true],
    ] as [string, string, boolean][];
  });
  // Each element alone, and a script holding an image's tag, each between
  // `before ` and ` after`.
  const alone = [
    ...RAW_TEXT.map((name) => `before <${name}><b>x</b></${name}> after`),
    "before <script>const sample = '<img src=\"https://example.invalid/pixel.png\">';</script> after",
  ];
  for (const markdown of alone) documents.push([markdown, markdown.slice(7, -6), false]);

  const inputs = documents.flatMap(([markdown]): Input[] => [
    { markdown, parser: "markdown-it" },
    { markdown, parser: "lezer" },
  ]);
  const results = await runAll(page, inputs, { hooks: "real", attach: true });
  results.forEach((result, i) => {
    const [markdown, inside, italic] = documents[i >> 1];
    const label = JSON.stringify(inputs[i]);
    expect(clean(result), label).toEqual([]);
    expect(result.images, label).toEqual([]);
    expect(result.links, label).toEqual([]);
    // Only the `i` after it is drawn.
    const drawn = italic ? 1 : 0;
    expect(result.pieces.open ?? 0, label).toBe(drawn);
    expect(result.pieces.close ?? 0, label).toBe(drawn);
    expect(result.pieces.void ?? 0, label).toBe(0);
    expect(result.pieces.hidden ?? 0, label).toBe(0);
    if (italic) expect(result.html, label).toContain("<i>z</i>");
    // The element, exactly as typed, from both writers.
    expect(result.domText, label).toContain(inside);
    expect(result.sameText, label).toBe(true);
    // The editor's parser gives the source itself, less the drawn tags;
    // the export's, a paragraph's text and its end.
    if (i % 2 === 1) expect(result.domText, label).toBe(markdown.replace(/<\/?i>/g, ""));
    else if (alone.includes(markdown)) expect(result.domText, label).toBe(`${markdown}\n`);
  });
});

/** Text with character references, of every kind and in every state. */
const REFERENCES = [
  "&amp; &lt; &gt; &quot; &apos; &copy; &nbsp; &hellip; &mdash; &eacute;",
  "&#169; &#xA9; &#XA9; &#0169; &#x000A9; &#38; &#60; &#62;",
  "&NotEqualTilde; &fjlig; &ThickSpace; &nvlt;",
  // With no `;`: only the old names decode.
  "&amp &lt &gt &quot &copy &reg &nbsp &eacute &AMP &LT",
  "&hellip &mdash &apos &NotEqualTilde",
  "&ampx &copyright &notit; &notin; &not; &lt= &amp=1 &amp;=1",
  "&#169 &#xA9 &#169x &#xA9g &#38;amp; &amp;amp;",
  // Numbers that name no character.
  "&#0; &#x0; &#128; &#x80; &#x9F; &#xD800; &#xDFFF; &#x110000; &#99999999999; &#xFFFFFFFFFF;",
  "&#1; &#11; &#127; &#xFDD0; &#xFFFF; &#x10FFFF;",
  "&#9; &#10; &#13; &#32;",
  // Not references.
  "& &; &#; &#x; &#xg; &# 1; &unknown; &Amp; &amp ; & amp; &&&",
  "AT&T, Q&A, a&b=c, x&#y",
  "a&amp;b&lt;c&gt;d&quot;e&#39;f",
  "&lt;script&gt;alert(1)&lt;/script&gt; &amp;lt;b&amp;gt;",
];

test("character references in text and in attribute values decode as a browser's parser decodes them, once", async ({
  page,
}) => {
  const out = await page.evaluate(
    async ({ texts, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      const parser = new DOMParser();
      return texts.map((text) => {
        const browser = parser.parseFromString(
          `<div title="${text.replaceAll('"', "&quot;")}">${text}</div>`,
          "text/html",
        ).body.firstElementChild;
        return {
          text: [html.decodeText(text), browser?.textContent],
          attribute: [html.decodeAttribute(text), browser?.getAttribute("title")],
        };
      });
    },
    { texts: REFERENCES, url: HELPERS },
  );
  out.forEach(({ text, attribute }, i) => {
    expect(text[0], REFERENCES[i]).toBe(text[1]);
    // A reference to a double quote aside, which the test's own quoting adds.
    expect(attribute[0], REFERENCES[i]).toBe(attribute[1]);
  });

  // Through the reader and both writers, in text and in a title.
  const results = await runAll(
    page,
    REFERENCES.map((text): Input => ({ block: `<b title="${text}">${text}</b>` })),
  );
  results.forEach((result, i) => {
    const label = REFERENCES[i];
    const [made] = result.dom;
    expect(clean(result), label).toEqual([]);
    expect(made, label).toMatchObject({
      name: "b",
      attributes: { title: out[i].attribute[0] },
      children: out[i].text[0] ? [out[i].text[0]] : [],
    });
    expect(result.parsed, label).toEqual(result.dom);
  });
  // No reference decodes to U+0000, which the export's image marks are made of.
  for (const { text, attribute } of out) expect(`${text[0]}${attribute[0]}`).not.toContain("\0");
});

test("every named reference decodes as the browser's parser decodes it: with its semicolon and without, in text and in an attribute, before a letter and before =", async ({
  page,
}) => {
  // The names the `entities` package can write, from its own table.
  const table = readFileSync("node_modules/entities/dist/generated/encode-html.js", "utf8");
  const names = [...new Set(table.match(/[A-Za-z][A-Za-z0-9]*(?=;)/g))];
  expect(names.length).toBeGreaterThan(1400);
  const mismatches = await page.evaluate(
    async ({ names, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      const forms = names.flatMap((name) => [
        `&${name};`,
        `&${name}`,
        `&${name}x`,
        `&${name}=1`,
        `&${name};x`,
        `&${name.toLowerCase()};`,
        `&${name.toUpperCase()};`,
        `&${name.slice(0, -1)};`,
      ]);
      // One parse for them all: each in an element of its own.
      const page = new DOMParser().parseFromString(
        forms.map((form) => `<i title="${form}">${form}</i>`).join(""),
        "text/html",
      );
      const found: string[] = [];
      [...page.body.children].forEach((element, i) => {
        const text = html.decodeText(forms[i]);
        const attribute = html.decodeAttribute(forms[i]);
        if (text !== element.textContent) found.push(`text ${forms[i]}`);
        if (attribute !== element.getAttribute("title")) found.push(`attribute ${forms[i]}`);
      });
      return { found, compared: page.body.children.length, forms: forms.length };
    },
    { names, url: HELPERS },
  );
  expect(mismatches.compared).toBe(mismatches.forms);
  expect(mismatches.found).toEqual([]);
});

/** Text that HTML would read as something else if written as it is. */
const NASTY = [
  "<script>alert(1)</script>",
  "</b></div></body></html><script>alert(1)</script>",
  "a & b &amp; c &lt; d &#60; e",
  "\"double\" 'single' `back` =equals",
  "\"><img src=x onerror=alert(1)>",
  "' onmouseover='alert(1)",
  "` onmouseover=`alert(1)",
  "--> ]]> ?> */ </textarea> </title> </style> </script>",
  "line\nbreak\r\nand\rreturns\tand tabs",
  "\rleading return",
  "\nleading break",
  " leading and trailing spaces ",
  "",
  "   ﻿​",
  "🎉 漢字 café",
  "&",
  "<",
  ">",
  "&#0;&#x0;&Tab;",
  "x".repeat(100_000),
];

test("the string writer escapes every piece of text and every attribute value: a browser reads back exactly what the DOM writer was given", async ({
  page,
}) => {
  const out = await page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      const html = await helpers.html();
      return texts.map((text) => {
        const pieces: Parameters<typeof html.writeString>[0] = [
          { type: "open", element: { name: "b", attributes: [["title", text]] } },
          { type: "text", text, source: false },
          { type: "close", name: "b" },
          { type: "void", element: { name: "img", attributes: [["alt", text]], image: { src: "", source: null } } },
          { type: "text", text, source: true },
        ];
        const written = html.writeString(pieces, { localImage: () => null });
        const read = new DOMParser().parseFromString(written, "text/html").body;
        const [b, img] = read.children;
        return {
          written,
          elements: read.querySelectorAll("*").length,
          title: b.getAttribute("title"),
          text: b.textContent,
          alt: img.getAttribute("alt"),
          // What follows the image: a long text can be more than one node.
          after: read.textContent?.slice(b.textContent?.length),
        };
      });
    },
    { texts: NASTY, url: HELPERS },
  );
  out.forEach((read, i) => {
    const text = NASTY[i];
    const label = JSON.stringify(text.slice(0, 80));
    expect(read.elements, label).toBe(2);
    expect(read, label).toMatchObject({ title: text, text, alt: text, after: text });
    // Nothing a document wrote opens a tag or a reference, and no quote
    // of any kind is left in a value.
    const inside = read.written.replace(/<b title="|<\/b>|<img alt="|">/g, "");
    expect(inside, label).not.toMatch(/[<>]/);
    expect(inside.replace(/&(amp|lt|gt|quot|#39|#96|#13);/g, ""), label).not.toContain("&");
    for (const [, value] of read.written.matchAll(/(?:title|alt)="([^"]*)"/g))
      expect(value, label).not.toMatch(/['`]/);
  });
});

test("a line break straight after <pre> isn't content, as in HTML, in either writer", async ({
  page,
}) => {
  const cases: [string, string][] = [
    ["<pre>\nfoo</pre>", "foo"],
    ["<pre>\n\nfoo</pre>", "\nfoo"],
    ["<pre>foo\n</pre>", "foo\n"],
    ["<pre>\n</pre>", ""],
    ["<pre><b>\nfoo</b></pre>", "\nfoo"],
    ["<PRE>\n  a\n  b\n</PRE>", "  a\n  b\n"],
    ["<pre>&#10;foo</pre>", "\nfoo"],
    ["<div>\nfoo</div>", "\nfoo"],
  ];
  const results = await runAll(page, cases.map(([block]): Input => ({ block })));
  results.forEach((result, i) => {
    const [block, text] = cases[i];
    expect(clean(result), block).toEqual([]);
    expect(result.domText, JSON.stringify(block)).toBe(text);
    expect(result.parsedText, JSON.stringify(block)).toBe(text);
    expect(result.dom, block).toEqual(result.parsed);
  });
});

test("U+0000 never reaches the string writer's output from a document, so no document can forge the export's image marks; the caller's own mark passes", async ({
  page,
}) => {
  const mark = "\u00000\u0000";
  const blocks = [
    `a${mark}b`,
    `<b title="${mark}">${mark}</b>`,
    "&#0;0&#0; &#x0;0&#x0; &#00;0&#00;",
    `<img src="${mark}" alt="${mark}">`,
    `<img src="a.png${mark}">`,
    `<a href="x${mark}.md">${mark}</a>`,
    `<a href="${mark}">x</a>`,
    `<script>${mark}</script><!-- ${mark} -->`,
    `<b ${mark}="${mark}">x</b>`,
  ];
  const out = await page.evaluate(
    async ({ blocks, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      let images = 0;
      const options = { localImage: () => `\u0000${images++}\u0000` };
      return blocks.map((block) => {
        const { pieces } = html.readBlock(block);
        const written = html.writeString(pieces, options);
        return { written, marks: written.match(/\0\d+\0/g) ?? [], nul: written.split("\0").length - 1 };
      });
    },
    { blocks, url: HELPERS },
  );
  // Two images in them are local (a source's leading and trailing U+0000
  // are cleaned off, as a URL parser does): their marks, which the caller
  // made, are the only U+0000 written.
  expect(out.map(({ marks }) => marks.length)).toEqual([0, 0, 0, 1, 1, 0, 0, 0, 0]);
  expect(out.map(({ nul }) => nul)).toEqual([0, 0, 0, 2, 2, 0, 0, 0, 0]);
  expect(out[3].written).toBe(`<img alt="\uFFFD0\uFFFD" src="${mark}">`);
  expect(out[4].written).toBe('<img src="\u00001\u0000">');
  // The DOM writer keeps the document's text as it is.
  const dom = await run(page, { block: blocks[0] });
  expect(dom.domText).toBe(blocks[0]);
  expect(dom.parsedText).toBe("a�0�b");
});
