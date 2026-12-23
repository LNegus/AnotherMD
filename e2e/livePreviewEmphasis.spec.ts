import { expect, type Page, test } from "@playwright/test";

// Emphasis around brackets that @lezer/markdown's tree has as a link and
// CommonMark may read as text (src/editor/livePreview/inline.ts,
// looseSpans). The tree pairs the delimiters inside every link's brackets
// among themselves, defined or not; CommonMark does so only inside a link,
// so a `*` in brackets it reads as text can pair with one outside. Live
// preview then shows the emphasis's marks: it never hides a mark CommonMark
// shows, though it may show some CommonMark hides. Checked with the caret
// on "Intro", after parseAll() and rendered().
// commonmark.js 0.31.2's HTML is quoted beside each case, with `Intro`'s
// paragraph left out.

const LINE = ".cm-content .cm-line";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Mount `markdown` with the caret at its start, and parse all of it. */
async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.parseAll();
    await window.harness.rendered();
  }, markdown);
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/** Each drawn line as shown, the text of each link in it, and its images. */
const shown = (page: Page) =>
  page.locator(LINE).evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent ?? "",
      links: [...el.querySelectorAll(".cm-lp-link")].map((l) => l.textContent),
      images: el.querySelectorAll(".cm-lp-image").length,
    })),
  );

interface Case {
  name: string;
  /** Lines of markdown, from line 2. */
  source: string[];
  /** Link reference definitions, after a blank line. */
  end?: string[];
  /** The source lines as shown with the caret on line 0. */
  shows: string[];
  /** The text of each link in them, in order. */
  links?: string[];
}

const CASES: Case[] = [
  // `*a [<em>b] c</em>`. This showed `a [*b] c`.
  {
    name: "a * in an undefined label pairs with one outside: the marks show",
    source: ["*a [*b] c*"],
    shows: ["*a [*b] c*"],
  },
  // `_a [<em>b] c</em>` and `**a [<strong>b] c</strong>`.
  {
    name: "the same with _",
    source: ["_a [_b] c_"],
    shows: ["_a [_b] c_"],
  },
  {
    name: "the same with **",
    source: ["**a [**b] c**"],
    shows: ["**a [**b] c**"],
  },
  // An emphasis after the brackets: `[<em>b] *c d</em> e*`, where the
  // tree has `*c d_ e*` as an emphasis. This showed `[_b] c d_ e`.
  {
    name: "a _ in an undefined label takes a delimiter from an emphasis after it",
    source: ["[_b] *c d_ e*"],
    shows: ["[_b] *c d_ e*"],
  },
  // `<em>a [x</em>] b* c*`: the tree pairs `b*` with the first `*`. This
  // showed `a [x*] b c*`.
  {
    name: "a * in an undefined label closes an emphasis from before it",
    source: ["*a [x*] b* c*"],
    shows: ["*a [x*] b* c*"],
  },
  // `<em>x [a</em>b*]` and `_<em>[</em>(u)*] y`: the tree pairs the two
  // `*` in the brackets, but the first can close an emphasis too, and
  // CommonMark pairs it with the `*` before the brackets. These showed
  // `*x [ab]` and `_*[(u)] y`.
  {
    name: "a * that opens an emphasis in an undefined label can close one from before it: the marks show",
    source: ["*x [a*b*]", "", "_*[*(u)*] y"],
    shows: ["*x [a*b*]", "", "_*[*(u)*] y"],
  },
  // `<em>a [<em>b</em>] c</em>` and `see [<em>em</em>] and
  // [<strong>strong</strong>] here`: the marks in the brackets pair among
  // themselves to CommonMark too, as the first of each pair can't close.
  {
    name: "an undefined label whose marks pair among themselves: every emphasis is drawn",
    source: ["*a [*b*] c*", "", "see [*em*] and [**strong**] here"],
    shows: ["a [b] c", "", "see [em] and [strong] here"],
  },
  // An image's alt, a label after a text, and a collapsed reference:
  // `*a ![<em>b] c</em>`, `*a [x][<em>b] c</em>` and `*a [<em>b][]
  // c</em>`.
  {
    name: "an undefined image, label or collapsed reference holding a *: the marks show",
    source: ["*a ![*b] c*", "", "*a [x][*b] c*", "", "*a [*b][] c*"],
    shows: ["*a ![*b] c*", "", "*a [x][*b] c*", "", "*a [*b][] c*"],
  },
  // The tree has `[y]` as a link, so the `[` before `x` is text to it,
  // but CommonMark links `x [y] b*`, and pairs that `*` only inside it:
  // `*a <a href="/u">x [y] b*</a>`. This showed `a [x [y] b](/u)`.
  {
    name: "an emphasis ending in a link CommonMark has from a [ the tree has as text: the marks show",
    source: ["*a [x [y] b*](/u)"],
    shows: ["*a [x [y] b*](/u)"],
  },
  // CommonMark has `(/u*)` as `[c]`'s destination, where the tree has text
  // whose `*` ends the first emphasis, and pairs the others differently:
  // `<em>a <em>b [a]<a href="/u*">c</a> *y c</em> x</em>`. This showed
  // `*a _b [a][c](/u*) y c_ x`.
  {
    name: "a * in a destination CommonMark has and the tree hasn't: the marks after it show",
    source: ["*a _b [a][c](/u*) *y c_ x*"],
    shows: ["*a _b [a][c](/u*) *y c_ x*"],
  },
  // Over two lines, and in a heading: `*a\n[<em>b] c</em>` and
  // `<h1>*a [<em>b] c</em></h1>`.
  {
    name: "an emphasis over two lines, or in a heading, shows its marks",
    source: ["*a", "[*b] c*", "", "# *a [*b] c*"],
    shows: ["*a", "[*b] c*", "", "*a [*b] c*"],
  },
  // Strikethrough is GFM's, which pairs `~~` by the same delimiter rules;
  // commonmark.js has none to check against.
  {
    name: "a strikethrough around an undefined label holding ~~ shows its marks",
    source: ["~~a [~~b] c~~"],
    shows: ["~~a [~~b] c~~"],
  },
  // Drawn as before. A defined label is a link to CommonMark too, which
  // pairs the delimiters inside it among themselves: `<em>a <a
  // href="/d">*b</a> c</em>`, and the same for an inline link.
  {
    name: "a defined label holding a *: the emphasis is drawn",
    source: ["*a [*b] c*", "", "*a [*b](/u) c*"],
    end: ["[*b]: /d"],
    shows: ["a *b c", "", "a *b c"],
    links: ["*b", "*b"],
  },
  // `<strong>bold <a href="/u">link</a></strong> and <em>see [1]
  // here</em>`, `<em>a [my_var] b</em>`, and `<em>a [*b] c</em> and
  // <em>d [<code>*</code>] e</em>`: no delimiter in the brackets.
  {
    name: "undefined labels with no delimiter in them: the emphasis is drawn",
    source: [
      "**bold [link](/u)** and *see [1] here*",
      "",
      "_a [my_var] b_",
      "",
      "*a [\\*b] c* and *d [`*`] e*",
    ],
    shows: ["bold link and see [1] here", "", "a [my_var] b", "", "a [\\*b] c and d [*] e"],
    links: ["link"],
  },
  // `<em>a</em> [<em>b] c</em>`: an emphasis ending before the brackets
  // pairs the same.
  {
    name: "an emphasis ending before an undefined label holding a * is drawn",
    source: ["*a* [*b] c*"],
    shows: ["a [*b] c*"],
  },
];

for (const c of CASES)
  test(`${c.name}; the document unchanged`, async ({ page }) => {
    const errors = await openHarness(page);
    const end = c.end ? ["", ...c.end] : [];
    const doc = `${["Intro", "", ...c.source, ...end].join("\n")}\n`;
    await mount(page, doc);
    const lines = (await shown(page)).slice(2, 2 + c.source.length);
    expect(lines.map((l) => l.text)).toEqual(c.shows);
    expect(lines.flatMap((l) => l.links)).toEqual(c.links ?? []);
    expect(lines.reduce((n, l) => n + l.images, 0)).toBe(0);

    // On the line being edited, the syntax shows as typed.
    await page.locator(LINE).nth(2).click();
    await rendered(page);
    expect((await shown(page))[2].text).toBe(c.source[0]);

    expect(await getMarkdown(page)).toBe(doc);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

test("a drawn table's cell: an undefined label holding a * shows the emphasis's marks, and the next cell's are drawn", async ({
  page,
}) => {
  // commonmark.js has no tables; in a paragraph, the first cell's text is
  // `*a [<em>b] c</em>`.
  const errors = await openHarness(page);
  const doc = "Intro\n\n| a | b |\n| - | - |\n| *a [*b] c* | *d* |\n";
  await mount(page, doc);
  const cells = await page
    .locator(".cm-content .cm-lp-table td")
    .evaluateAll((tds) => tds.map((td) => td.textContent));
  expect(cells).toEqual(["*a [*b] c*", "d"]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("an edit that defines the label draws the emphasis and the link, and one that undoes it shows the marks again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n*a [*b] c*\n\n[*x]: /d\n";
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({ text: "*a [*b] c*", links: [] });
  // Edited through the view, so the caret stays on line 0.
  const at = doc.lastIndexOf("x");
  const edit = (change: { from: number; to: number; insert: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: at, to: at + 1, insert: "b" });
  expect((await shown(page))[2]).toMatchObject({ text: "a *b c", links: ["*b"] });
  await edit({ from: at, to: at + 1, insert: "x" });
  expect((await shown(page))[2]).toMatchObject({ text: "*a [*b] c*", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

// Brackets that take long to read if their delimiters are read more than
// once each (inline.ts, delimiters): a `_` of a long run was read with
// the whole run, and brackets inside brackets once for each pair around
// them. Typing a letter on another line then held the page for seconds;
// it takes a few milliseconds. The limits are far above that, for a busy
// machine, and far below what it took.
const OPEN_LIMIT = 5000;
const EDIT_LIMIT = 1000;

//
// Since the parse limits (src/editor/sectionLimits.ts), a paragraph with
// more than MAX_SECTION_MARKS marks isn't read for inline markdown, and
// shows as typed: the 20,000 `_` and the 1,500 images. The run of `_` is
// checked within the limits too.
const LONG: { name: string; line: string; shows: string }[] = [
  // `<em>x [a_…_b] y</em>`: a run of `_` inside a word is no delimiter.
  {
    name: "a run of 900 _ inside a word, in an undefined label",
    line: `*x [a${"_".repeat(900)}b] y*`,
    shows: `x [a${"_".repeat(900)}b] y`,
  },
  {
    name: "a run of 20,000 _ inside a word, in an undefined label",
    line: `*x [a${"_".repeat(20000)}b] y*`,
    shows: `*x [a${"_".repeat(20000)}b] y*`,
  },
  // `<em>x ![* ![* … ]] y</em>`: no image is defined, and every `*` in
  // them is escaped. An escape is shown as typed. Past the 100th level of
  // inline nesting the images and their escapes are text in the tree
  // (src/editor/inlineNesting.ts), so the tree has a `*` it hasn't paired
  // in brackets, and the emphasis keeps its marks (e2e/inlineNesting.spec.ts
  // has where that starts).
  {
    name: "1,500 undefined images inside each other, an escaped * in each",
    line: `*x ${"![\\* ".repeat(1500)}${"]".repeat(1500)} y*`,
    shows: `*x ${"![\\* ".repeat(1500)}${"]".repeat(1500)} y*`,
  },
];

for (const c of LONG)
  test(`${c.name}: opening it and typing above it don't hold the page, and the line shows as expected`, async ({
    page,
  }) => {
    // Tall enough that CodeMirror draws all of a line this long, which it
    // draws only around what shows of it (@codemirror/view, a long line's
    // gaps).
    await page.setViewportSize({ width: 1280, height: 4000 });
    const errors = await openHarness(page);
    const doc = `Intro\n\n${c.line}\n`;
    const opened = await page.evaluate(async (md) => {
      const start = performance.now();
      window.harness.mount(md);
      await window.harness.parseAll();
      await window.harness.rendered();
      return performance.now() - start;
    }, doc);
    expect(opened).toBeLessThan(OPEN_LIMIT);
    expect((await shown(page))[2].text).toBe(c.shows);
    expect(await getMarkdown(page)).toBe(doc);
    expect(await changes(page)).toBe(0);

    // A letter into `Intro`, through the view: the dispatch draws the
    // preview again before it returns.
    const edited = await page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      const start = performance.now();
      view.dispatch({ changes: { from: 1, insert: "z" } });
      const took = performance.now() - start;
      await window.harness.rendered();
      return took;
    });
    expect(edited).toBeLessThan(EDIT_LIMIT);
    expect((await shown(page))[2].text).toBe(c.shows);
    expect(await getMarkdown(page)).toBe(`Izntro\n\n${c.line}\n`);
    expect(await changes(page)).toBe(1);
    expect(errors).toEqual([]);
  });

// A table cell is drawn whole, however long it is, so what looseSpans()
// reads for it isn't bounded by what is on screen. Each cell here took
// seconds to draw when it had an emphasis in it, which is what asks for
// looseSpans(): every link looked through all the groups of its run, a
// run was grouped again after each image in it that holds a link, and
// brackets with a label after them were read again for each pair inside
// them. The same cell without the emphasis never asks, so it is the
// measure: drawing the cell with the emphasis must not take several
// times as long, whatever the machine is doing. It took 12 to 51 times
// as long, and takes about 1.5 times.
//
// Since the parse limits (src/editor/sectionLimits.ts), a cell with more
// than MAX_SECTION_MARKS marks isn't read for inline markdown, so those
// cells (20,000 labels, 10,000 images, 2,500 images) are drawn as typed.
// The cells here are the most of each kind within the limits.
const CELLS: { name: string; links: string }[] = [
  // The cells, within the limits.
  { name: "300 undefined labels, a _ inside a word in each", links: "[a_b]".repeat(300) },
  {
    name: "190 undefined images, each holding an undefined label",
    links: "![[a_b]]".repeat(190),
  },
  {
    name: "160 undefined images inside each other, a label after each",
    links: `${"![\\* ".repeat(160)}${"][l]".repeat(160)}`,
  },
];

for (const c of CELLS)
  test(`a table cell of ${c.name}: opening it and returning to the preview take no longer for an emphasis before them`, async ({
    page,
  }) => {
    test.setTimeout(120000);
    const errors = await openHarness(page);
    // The table is drawn, the caret goes into its heading, which shows
    // its source, and back to `Intro`, which draws it again: three times,
    // for the shortest of each. Each dispatch draws before it returns.
    const visit = async (cell: string) => {
      const doc = `Intro\n\n| Heading |\n| --- |\n| ${cell} |\n`;
      const opened = await page.evaluate(async (md) => {
        const start = performance.now();
        window.harness.mount(md);
        await window.harness.parseAll();
        await window.harness.rendered();
        return performance.now() - start;
      }, doc);
      expect(opened).toBeLessThan(OPEN_LIMIT);
      const times = await page.evaluate(async (md) => {
        const { view } = await window.harness.codeMirror();
        const tables = () => view.contentDOM.querySelectorAll(".cm-lp-table").length;
        const out = { into: Infinity, back: Infinity, source: true, drawn: tables() === 1 };
        for (let i = 0; i < 3; i++) {
          let start = performance.now();
          view.dispatch({ selection: { anchor: md.indexOf("Heading") } });
          out.into = Math.min(out.into, performance.now() - start);
          await window.harness.rendered();
          out.source &&= tables() === 0;
          start = performance.now();
          view.dispatch({ selection: { anchor: 1 } });
          out.back = Math.min(out.back, performance.now() - start);
          await window.harness.rendered();
          out.drawn &&= tables() === 1;
        }
        return out;
      }, doc);
      expect(times).toMatchObject({ source: true, drawn: true });
      const cells = await page
        .locator(".cm-content .cm-lp-table td")
        .evaluateAll((tds) => tds.map((td) => td.textContent));
      expect(await getMarkdown(page)).toBe(doc);
      expect(await changes(page)).toBe(0);
      return { ...times, cells };
    };
    // `<em>x</em>` and the brackets as typed: the emphasis ends before
    // them, and none of them holds a delimiter that can pair with it.
    const marked = await visit(`*x* ${c.links}`);
    expect(marked.cells).toEqual([`x ${c.links}`]);
    const plain = await visit(`x ${c.links}`);
    expect(plain.cells).toEqual([`x ${c.links}`]);
    expect(marked.into).toBeLessThan(3 * plain.into + 100);
    expect(marked.back).toBeLessThan(3 * plain.back + 100);
    expect(errors).toEqual([]);
  });
