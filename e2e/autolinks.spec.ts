import { expect, type Page, test } from "@playwright/test";

import { MAX_SECTION_LENGTH, overSectionLimits } from "../src/editor/limits.ts";

// GFM's bare autolinks in the editor (src/editor/autolinks.ts and
// autolinkParser.ts). @lezer/markdown's own Autolink parser read a long
// line again and again to find where a URL ends, and a parser can't be
// interrupted inside one line: a document with a line of `http://a.b/` and
// 100,000 `)` held the page for 9 to 12 seconds when it was opened, with no
// input and no paint. The editor's parser reads each line once, and finds
// the same links.

const LINE = ".cm-content .cm-line";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // A view plugin that throws is caught by CodeMirror and logged.
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  await defineBareURLs(page);
  return errors;
}

/**
 * Mount `text`, and give how long mount() held the page, in ms, and the
 * document's bare autolinks once all of it is parsed (bareURLs). With
 * `close`, the editor is destroyed before the page gets to draw it: for a
 * line so long that the drawing, which isn't the parser's, takes WebKit
 * many seconds.
 */
const open = (page: Page, text: string, close = false) =>
  page.evaluate(
    async ({ text, close }) => {
      const start = performance.now();
      window.harness.mount(text);
      const mounted = performance.now() - start;
      const found = await window.bareURLs();
      if (close) window.harness.destroy();
      return { mounted, ...found };
    },
    { text, close },
  );

/**
 * The mounted document's bare autolinks, as its tree has them once all of
 * it is parsed: each URL node's text, but for a link's destination and the
 * URL of `<http://…>`, which are a Link's and an Autolink's own. And how
 * far the tree reaches.
 */
const bareURLs = (page: Page) => page.evaluate(() => window.bareURLs());

declare global {
  interface Window {
    bareURLs: () => Promise<{ length: number; urls: string[] }>;
  }
}

/** Defines window.bareURLs in the page, for bareURLs() and open(). */
const defineBareURLs = (page: Page) =>
  page.evaluate(() => {
    window.bareURLs = async () => {
      await window.harness.parseAll();
      const { view, syntaxTree } = await window.harness.codeMirror();
      const tree = syntaxTree(view.state);
      const urls: string[] = [];
      const cursor = tree.cursor();
      do {
        if (cursor.name !== "URL") continue;
        const before = view.state.sliceDoc(cursor.from - 1, cursor.from);
        const parent = cursor.node.parent?.name;
        if (parent === "Autolink" || (parent === "Link" && before === "(")) continue;
        urls.push(view.state.sliceDoc(cursor.from, cursor.to));
      } while (cursor.next());
      return { length: tree.length, urls };
    };
  });

// Where a bare autolink ends: GFM's own examples (the spec's "Autolinks
// (extension)"), and the ends this parser reads by its own code. One
// paragraph each, in one document.
const ENDS: [text: string, urls: string[]][] = [
  ["www.commonmark.org", ["www.commonmark.org"]],
  ["Visit www.commonmark.org/help for information.", ["www.commonmark.org/help"]],
  ["Visit www.commonmark.org.", ["www.commonmark.org"]],
  ["Visit www.commonmark.org/a.b.", ["www.commonmark.org/a.b"]],
  ["www.google.com/search?q=Markup+(business)", ["www.google.com/search?q=Markup+(business)"]],
  ["www.google.com/search?q=Markup+(business)))", ["www.google.com/search?q=Markup+(business)"]],
  ["(www.google.com/search?q=Markup+(business))", ["www.google.com/search?q=Markup+(business)"]],
  ["(www.google.com/search?q=Markup+(business)", ["www.google.com/search?q=Markup+(business)"]],
  ["www.google.com/search?q=(business))+ok", ["www.google.com/search?q=(business))+ok"]],
  ["www.google.com/search?q=commonmark&hl=en", ["www.google.com/search?q=commonmark&hl=en"]],
  ["www.google.com/search?q=commonmark&hl;", ["www.google.com/search?q=commonmark"]],
  ["www.a.b/c&#38;&#x26;&amp;.", ["www.a.b/c"]],
  ["www.a.b/c&#3g;", ["www.a.b/c&#3g;"]],
  ["www.commonmark.org/he<lp", ["www.commonmark.org/he"]],
  ["http://commonmark.org", ["http://commonmark.org"]],
  ["(Visit https://encrypted.google.com/search?q=Markup+(business))", ["https://encrypted.google.com/search?q=Markup+(business)"]],
  ["http://a.b:8080/c?!.,:*_~", ["http://a.b:8080/c"]],
  ["foo@bar.baz", ["foo@bar.baz"]],
  ["hello@mail+xyz.example isn't valid, but hello+xyz@mail.example is.", ["hello+xyz@mail.example"]],
  ["a.b-c_d@a.b", ["a.b-c_d@a.b"]],
  ["a.b-c_d@a.b.", ["a.b-c_d@a.b"]],
  ["a.b-c_d@a.b-", []],
  ["a.b-c_d@a.b_", []],
  ["mailto:foo@bar.baz", ["mailto:foo@bar.baz"]],
  ["xmpp:foo@bar.baz/txt@bin.com", ["xmpp:foo@bar.baz/txt@bin.com"]],
  ["xmpp:foo@bar.baz/txt/bin", ["xmpp:foo@bar.baz/txt"]],
  // A domain's last two words may have no `_`; the ones before them may.
  ["www.a_b.c and www.a.b_c and http://a_b", []],
  ["www.a_b.c.d", ["www.a_b.c.d"]],
  ["www.www.www.a_b.c", []],
  ["www.www.www.a.b", ["www.www.www.a.b"]],
  // Not inside a word, and a domain needs two words.
  ["awww.a.b and xhttp://a.b and www.a and http://a", []],
  // Inside a link's text, a URL ends at the `]` that closes it.
  ["[see www.a.b/c](d) and [www.a.b/[x]y](d)", ["www.a.b/c", "www.a.b/[x]y"]],
  ["[www.a.b/[c](d)", ["www.a.b/[c](d)"]],
  // Or at a `[` that nothing in the URL closes.
  ["[www.a.b/[c d](e)", ["www.a.b/"]],
  // With no `[` open, a `]` is part of the URL.
  ["www.a.b/c]d and www.a.b/[c", ["www.a.b/c]d", "www.a.b/[c"]],
  // Not a bare autolink: a link's destination, and `<…>`.
  ["[x](http://a.b/c) and <http://a.b/d>", []],
];

test("a bare autolink ends where GFM ends it", async ({ page }) => {
  const errors = await openHarness(page);
  const text = ENDS.map(([paragraph]) => paragraph).join("\n\n");
  const found = await open(page, text);
  expect(found.length).toBe(text.length);
  expect(found.urls).toEqual(ENDS.flatMap(([, urls]) => urls));
  // Each paragraph alone gives its own URLs too.
  for (const [paragraph, urls] of ENDS)
    expect((await open(page, paragraph)).urls, paragraph).toEqual(urls);
  expect(errors).toEqual([]);
});

// The same tree as @lezer/markdown's own parser gives, node for node
// (src/editor/autolinksCheck.ts): for the paragraphs above, for the long
// lines below at a length the other parser still reads quickly, and for
// generated texts.
const SHORT = 300;

test("the editor's parser reads this file's texts as @lezer/markdown's own does", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const texts = [
    ...ENDS.map(([paragraph]) => paragraph),
    ENDS.map(([paragraph]) => paragraph).join("\n\n"),
    ENDS.map(([paragraph]) => paragraph).join(" "),
    ENDS.map(([paragraph]) => paragraph).join(""),
    ...LONG.flatMap(({ line }) => [line(SHORT), `[${line(SHORT)}`, `a [b](c) ${line(SHORT)}]`]),
  ];
  const result = await page.evaluate((t) => window.harness.autolinksCheck(t), texts);
  expect(result.differences).toEqual([]);
  expect(result.texts).toBe(texts.length);
  expect(errors).toEqual([]);
});

for (const seed of [1, 2, 3])
  test(`the editor's parser reads generated texts as @lezer/markdown's own does, seed ${seed}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const result = await page.evaluate(
      (seed) => window.harness.autolinksCheck({ seed, documents: 20_000 }),
      seed,
    );
    expect(result.differences).toEqual([]);
    expect(result.texts).toBe(20_000);
    // The check has something to check: about 28,000 URL nodes a seed.
    expect(result.urls).toBeGreaterThan(20_000);
    expect(errors).toEqual([]);
  });

// One long line. On @lezer/markdown's own parser, opening each of the
// first four at this length held the page for 7 seconds to minutes, all of
// it inside mount(), and each key typed into the line held it again
// (2026-11-19, Chromium 156: 11.8 s for the first, 7.1 s for the
// `www.` one, and over two minutes each for the other two; WebKit 27.2: 9.1 s
// for the first). The fifth took WebKit over three minutes;
// Chromium's pattern matcher reads it once. The sixth took 0.6 s, and 6 to
// 8 s at four times the length. The last is the everyday shape, which was
// never slow at this length: 0.2 s. Each opens in under a tenth of a second
// now, at four times the length too. The limit is far above that, for a
// busy machine, and below what the first six took at one length or the
// other.
//
// Since the parse limits (src/editor/sectionLimits.ts), a line that long,
// or with more marks than MAX_SECTION_MARKS, isn't read for inline markdown
// at all, so it opens as plain source, with no autolinks in it; the tests
// check that too. The parser's own reading is checked on the longest line
// of each shape within the limits.
const LIMIT = 5000;
const LENGTH = 100_000;

/**
 * The longest `line` within the parse limits, with room for the four
 * characters typed before it.
 */
function withinLimits(line: (length: number) => string): number {
  let length = MAX_SECTION_LENGTH;
  while (overSectionLimits(`see ${line(length)}`)) length = Math.floor(length * 0.99);
  return length;
}

interface Long {
  name: string;
  /** The line, about `length` characters long. */
  line: (length: number) => string;
  /** Its bare autolinks: how many, and the first. */
  urls: (length: number) => number;
  first: string | null;
}

const LONG: Long[] = [
  {
    name: "a URL and 100,000 )",
    line: (n) => `http://a.b/${")".repeat(n)}`,
    urls: () => 1,
    first: "http://a.b/",
  },
  {
    name: "a URL in parentheses, 50,000 deep",
    line: (n) => `${"(".repeat(n / 2)}http://a.b/${")".repeat(n / 2)}`,
    urls: () => 1,
    first: "http://a.b/",
  },
  {
    name: "a URL and 25,000 entities",
    line: (n) => `http://a.b/${"&lt;".repeat(n / 4)}`,
    urls: () => 1,
    first: "http://a.b/",
  },
  {
    name: "25,000 www. before a domain with a _",
    line: (n) => `${"www.".repeat(n / 4)}a_b.c_d`,
    urls: () => 0,
    first: null,
  },
  {
    name: "a domain of two 50,000-letter words",
    line: (n) => `http://${"a".repeat(n / 2)}.${"b".repeat(n / 2)}.c`,
    urls: () => 1,
    first: null,
  },
  {
    name: "11,000 URLs, each ending at a [ inside one open [",
    line: (n) => `[${"www.a.b/[".repeat(Math.floor(n / 9))}`,
    urls: (n) => Math.floor(n / 9),
    first: "www.a.b/",
  },
  {
    name: "9,000 URLs",
    line: (n) => "http://a.b ".repeat(Math.floor(n / 11)),
    urls: (n) => Math.floor(n / 11),
    first: "http://a.b",
  },
];

for (const { name, line, urls, first } of LONG)
  test(`one line of ${name}: the document opens and takes typing without holding the page`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const within = withinLimits(line);
    for (const length of [within, LENGTH]) {
      const text = line(length);
      // Within the limits, its autolinks are read; past them, it is plain
      // source, with none.
      const read = length === within;
      const expected = read ? urls(length) : 0;
      // mount() parses the first lines before it returns: nothing else runs
      // in the page until it has.
      const found = await open(page, text);
      expect(found.mounted).toBeLessThan(LIMIT);
      expect(found.length).toBe(text.length);
      expect(found.urls).toHaveLength(expected);
      if (read && first !== null) expect(found.urls[0]).toBe(first);

      // Typing at the line's start parses the line again, once for each key.
      // Each key is timed on its own, as opening is, and so is the click that
      // shows the line's source: the old parser held the page for seconds at
      // every key, but timed together, five steps of a busy machine's delays
      // came to the limit (5,000 ms, in Chromium, for the entities' line).
      await page.evaluate(() => window.harness.rendered());
      const steps = [
        () => page.locator(LINE).first().click({ position: { x: 5, y: 5 } }),
        ...Array.from("see ", (key) => () => page.keyboard.type(key)),
      ];
      const took: number[] = [];
      for (const step of steps) {
        const start = Date.now();
        await step();
        await page.evaluate(() => window.harness.rendered());
        took.push(Date.now() - start);
      }
      expect(Math.max(...took), JSON.stringify(took)).toBeLessThan(LIMIT);
      expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(`see ${text}`);
      const after = await bareURLs(page);
      expect(after.length).toBe(text.length + 4);
      expect(after.urls).toHaveLength(expected);
    }

    // Four times as long, it opens as readily, as plain source.
    const longer = line(4 * LENGTH);
    const all = await open(page, longer, true);
    expect(all.mounted).toBeLessThan(LIMIT);
    expect(all.length).toBe(longer.length);
    expect(all.urls).toHaveLength(0);
    expect(errors).toEqual([]);
  });
