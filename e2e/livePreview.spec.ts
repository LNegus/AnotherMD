import { expect, type Page, test } from "@playwright/test";

// Live preview in the CodeMirror engine (src/editor/livePreview/). Markdown
// syntax is hidden except on the lines being edited, every line a selection
// range touches, and rendering never changes the document.

const LINE = ".cm-content .cm-line";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.rendered();
  }, markdown);
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/** Each drawn line's text, as shown, and its height. */
const lines = (page: Page) =>
  page.locator(LINE).evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent ?? "",
      height: el.getBoundingClientRect().height,
    })),
  );
const texts = async (page: Page) => (await lines(page)).map((l) => l.text);

/** Click line `n` (0-based), with Shift to extend the selection. */
async function clickLine(page: Page, n: number, shift = false) {
  await page
    .locator(LINE)
    .nth(n)
    .click(shift ? { modifiers: ["Shift"] } : undefined);
  await rendered(page);
}

/**
 * Computed style of the element directly holding `text` in line `n`, and
 * whether it is inside an element with class `within`.
 */
const styleOf = (page: Page, n: number, text: string, within = "") =>
  page
    .locator(LINE)
    .nth(n)
    .evaluate(
      (line, { text, within }) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!(node as Text).data.includes(text)) continue;
          const el = node.parentElement!;
          const style = getComputedStyle(el);
          const holder = within ? el.closest(`.${within}`) : null;
          return {
            fontWeight: style.fontWeight,
            fontStyle: style.fontStyle,
            textDecorationLine: style.textDecorationLine,
            color: style.color,
            within: holder !== null,
            background: holder
              ? getComputedStyle(holder).backgroundColor
              : null,
          };
        }
        return null;
      },
      { text, within },
    );

/** The text of each link (live preview's link styling) in line `n`. */
const linkTexts = (page: Page, n: number) =>
  page
    .locator(LINE)
    .nth(n)
    .evaluate((line) =>
      [...line.querySelectorAll(".cm-lp-link")].map((el) => el.textContent),
    );

/** Line `n`'s font size over a plain line's (line `plain`). */
const sizeRatio = (page: Page, n: number, plain: number) =>
  page.locator(LINE).evaluateAll(
    (els, [n, plain]) =>
      parseFloat(getComputedStyle(els[n]).fontSize) /
      parseFloat(getComputedStyle(els[plain]).fontSize),
    [n, plain],
  );

interface Case {
  name: string;
  /** One line of markdown. */
  source: string;
  /** What the line shows off the lines being edited. */
  hidden: string;
  /** Checked on the line off and on the edited line. */
  styled?: (page: Page, line: number) => Promise<void>;
  /**
   * Lines for the end of the document, after a blank line: link reference
   * definitions. They show as typed.
   */
  end?: string[];
}

/** The accent, a link's colour. */
const LINK_BLUE = "rgb(15, 108, 189)";
const heading = (ratio: number) => async (page: Page, line: number) => {
  // Line 2 is "Middle", a plain paragraph.
  expect(await sizeRatio(page, line, 2)).toBeCloseTo(ratio, 3);
};

const CASES: Case[] = [
  {
    name: "ATX heading 1",
    source: "# Heading one",
    hidden: "Heading one",
    styled: heading(1.875),
  },
  {
    name: "ATX heading 2 with a closing sequence",
    source: "## Heading two ##",
    hidden: "Heading two",
    styled: heading(1.3125),
  },
  {
    name: "ATX heading 3, a tab after the marks",
    source: "###\tHeading three",
    hidden: "Heading three",
    styled: heading(1.15),
  },
  { name: "ATX heading 4", source: "#### Four", hidden: "Four", styled: heading(1) },
  { name: "ATX heading 5", source: "##### Five", hidden: "Five", styled: heading(0.9) },
  { name: "ATX heading 6", source: "###### Six", hidden: "Six", styled: heading(0.85) },
  {
    name: "bold",
    source: "Some **bold** and __strong__ text",
    hidden: "Some bold and strong text",
    async styled(page, line) {
      expect(await styleOf(page, line, "bold")).toMatchObject({ fontWeight: "700" });
      expect(await styleOf(page, line, "strong")).toMatchObject({ fontWeight: "700" });
    },
  },
  {
    name: "italic",
    source: "Some *italic* and _em_ text",
    hidden: "Some italic and em text",
    async styled(page, line) {
      expect(await styleOf(page, line, "italic")).toMatchObject({ fontStyle: "italic" });
      expect(await styleOf(page, line, "em")).toMatchObject({ fontStyle: "italic" });
    },
  },
  {
    name: "nested emphasis",
    source: "Nested ***both*** and **bold *inner* bold**",
    hidden: "Nested both and bold inner bold",
    async styled(page, line) {
      expect(await styleOf(page, line, "both")).toMatchObject({
        fontWeight: "700",
        fontStyle: "italic",
      });
      expect(await styleOf(page, line, "inner")).toMatchObject({
        fontWeight: "700",
        fontStyle: "italic",
      });
    },
  },
  {
    name: "strikethrough",
    source: "Some ~~struck~~ text",
    hidden: "Some struck text",
    async styled(page, line) {
      expect(await styleOf(page, line, "struck")).toMatchObject({
        textDecorationLine: "line-through",
      });
    },
  },
  {
    name: "inline code, with a longer backtick run",
    source: "Code `one` and ``two ` ticks`` here",
    hidden: "Code one and two ` ticks here",
    async styled(page, line) {
      for (const text of ["one", "two ` ticks"]) {
        const style = await styleOf(page, line, text, "cm-lp-code");
        expect(style).toMatchObject({ within: true });
        expect(style?.background).not.toBe("rgba(0, 0, 0, 0)");
      }
    },
  },
  {
    name: "inline link with a title",
    source: 'A [link *em*](http://example.com "Title") here',
    hidden: "A link em here",
    async styled(page, line) {
      expect(await styleOf(page, line, "link", "cm-lp-link")).toMatchObject({
        within: true,
        color: LINK_BLUE,
      });
      expect(await styleOf(page, line, "em", "cm-lp-link")).toMatchObject({
        within: true,
        fontStyle: "italic",
      });
    },
  },
  {
    // Labels match whatever their case and runs of whitespace (CommonMark).
    name: "reference links, full, collapsed and shortcut, whose labels are defined",
    source: "Ref [full][Some  Ref] and [collapsed][] and [short] here",
    hidden: "Ref full and collapsed and short here",
    end: [
      "[some ref]: http://example.com/a",
      '[Collapsed]: /b "Title"',
      "[SHORT]: <c>",
    ],
    async styled(page, line) {
      for (const text of ["full", "collapsed", "short"])
        expect(await styleOf(page, line, text, "cm-lp-link")).toMatchObject({
          within: true,
          color: LINK_BLUE,
        });
    },
  },
  {
    // These once showed as "See 1 and text and none". Only the emphasis
    // inside the brackets hides its syntax.
    name: "references whose labels aren't defined stay as typed",
    source: "See [1] and [text][missing] and [none][] and [^2] and [*em*]",
    hidden: "See [1] and [text][missing] and [none][] and [^2] and [em]",
    end: ["[text]: /defined-but-not-the-label-used"],
    async styled(page, line) {
      for (const text of ["1", "text", "missing", "none", "^2"])
        expect(await styleOf(page, line, text, "cm-lp-link")).toMatchObject({
          within: false,
        });
      expect(await styleOf(page, line, "em", "cm-lp-link")).toMatchObject({
        within: false,
        fontStyle: "italic",
      });
    },
  },
  {
    // `[a][b][c]` with only `c` defined once showed "[a][b]c". CommonMark
    // groups the brackets by which labels are defined (spec 0.31.2, examples
    // 568 to 570): `[foo]` stays as typed and `bar` links to baz's
    // destination; `[pi][qu]` is a link and `[rho]` another.
    name: "consecutive bracket groups, grouped by which labels are defined",
    source: "One [foo][bar][baz] two [pi][qu][rho] three",
    hidden: "One [foo]bar two pirho three",
    end: ["[baz]: /1", "[qu]: /2", "[rho]: /3"],
    async styled(page, line) {
      expect(await linkTexts(page, line)).toEqual(["bar", "pi", "rho"]);
      for (const text of ["bar", "pi", "rho"])
        expect(await styleOf(page, line, text, "cm-lp-link")).toMatchObject({
          within: true,
          color: LINK_BLUE,
        });
    },
  },
  {
    // `[a][b](<foo\>)` once showed "[a]b", from a copy of the parser's
    // destination reader that missed the escaped `>`. And
    // `[link [foo [bar]]][ref]` showed "[link [foo [bar]]]ref", linking the
    // label. Links now come from the syntax tree only, and here it has no
    // link CommonMark has: it reads `[b]` as `[a]`'s label, so `(…)` is
    // text, and `[bar]` as a link, so the outer `[` isn't one. All of it
    // stays as typed, with no link and nothing hidden. CommonMark (0.31.2,
    // examples 493, 512 and 528) has no link in the first `(<foo\>)`
    // either, and links `b` in the next two and `link [foo [bar]]` in the
    // last two.
    name: "links the syntax tree doesn't have stay as typed",
    source:
      "See [a][b](<foo\\>). And [a][b](<foo\\>bar>) and [a][b](<foo\\<bar>). " +
      "And [link [foo [bar]]][ref] and [link [foo [bar]]](/uri).",
    hidden:
      "See [a][b](<foo\\>). And [a][b](<foo\\>bar>) and [a][b](<foo\\<bar>). " +
      "And [link [foo [bar]]][ref] and [link [foo [bar]]](/uri).",
    end: ["[ref]: /uri"],
    async styled(page, line) {
      expect(await linkTexts(page, line)).toEqual([]);
    },
  },
  {
    // The same destinations and brackets where the tree has the links, all
    // as CommonMark has them: escaped `>` and `<` inside `<…>`; `[bar]`
    // defined, so it is the link and the outer brackets are text (example
    // 512's case with `bar` a link); `\]` escaped, so `[ref]` is a link of
    // its own; and after a `]` that is text, `[d]` isn't defined, so it
    // isn't a label whatever the `]` closes, and it starts an inline link.
    name: "links the syntax tree has next to brackets that are text",
    source:
      "See [b](<foo\\>bar>) and [c](<foo\\<bar>) and [link [foo [bar]]](/uri) " +
      "and \\][ref] and x][d](/v).",
    hidden: "See b and c and [link [foo bar]](/uri) and \\]ref and x]d.",
    end: ["[bar]: /b", "[ref]: /r"],
    async styled(page, line) {
      expect(await linkTexts(page, line)).toEqual(["b", "c", "bar", "ref", "d"]);
      expect(await styleOf(page, line, "ref", "cm-lp-link")).toMatchObject({
        within: true,
        color: LINK_BLUE,
      });
    },
  },
  {
    name: "autolinks and a bare URL",
    source: "Auto <https://example.org> <me@example.org> https://bare.example.com",
    hidden: "Auto https://example.org me@example.org https://bare.example.com",
    async styled(page, line) {
      for (const text of [
        "https://example.org",
        "me@example.org",
        "https://bare.example.com",
      ])
        expect(await styleOf(page, line, text, "cm-lp-link")).toMatchObject({
          within: true,
          color: LINK_BLUE,
        });
    },
  },
  {
    name: "escaped characters stay as typed",
    source: "Escaped \\*not em\\* and \\`not code\\` and \\[not link\\](x)",
    hidden: "Escaped \\*not em\\* and \\`not code\\` and \\[not link\\](x)",
    async styled(page, line) {
      expect(await styleOf(page, line, "not em")).toMatchObject({
        fontStyle: "normal",
      });
      expect(await styleOf(page, line, "not code", "cm-lp-code")).toMatchObject({
        within: false,
      });
      expect(await styleOf(page, line, "not link", "cm-lp-link")).toMatchObject({
        within: false,
      });
    },
  },
];

for (const c of CASES)
  test(`${c.name}: syntax hidden off the edited line, shown on it and in a selection across lines; the document unchanged`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    // The construct on lines 0, 4 and 8, plain lines between, then the
    // case's own lines, if any.
    const end = c.end ? ["", ...c.end] : [];
    const doc = `${[c.source, "", "Middle", "", c.source, "", "End", "", c.source, ...end].join("\n")}\n`;
    await mount(page, doc);
    const { source, hidden } = c;

    // The caret starts on line 0, so only line 0 shows its syntax.
    const atMount = await lines(page);
    expect(atMount.map((l) => l.text)).toEqual([
      source, "", "Middle", "", hidden, "", "End", "", hidden, ...end, "",
    ]);
    await c.styled?.(page, 0);
    await c.styled?.(page, 4);

    // The caret on a plain line: hidden everywhere.
    await clickLine(page, 2);
    expect(await texts(page)).toEqual([
      hidden, "", "Middle", "", hidden, "", "End", "", hidden, ...end, "",
    ]);

    // The caret on line 4: shown there only. Nothing else moves: every line
    // is as tall as with the caret at the start.
    await clickLine(page, 4);
    const onLine4 = await lines(page);
    expect(onLine4.map((l) => l.text)).toEqual([
      hidden, "", "Middle", "", source, "", "End", "", hidden, ...end, "",
    ]);
    expect(onLine4.map((l) => l.height)).toEqual(atMount.map((l) => l.height));
    await c.styled?.(page, 4);

    // A selection from "Middle" to "End" touches lines 2 to 6.
    await clickLine(page, 2);
    await clickLine(page, 6, true);
    expect(await texts(page)).toEqual([
      hidden, "", "Middle", "", source, "", "End", "", hidden, ...end, "",
    ]);

    // One from line 4 to line 8 shows both ends' syntax.
    await clickLine(page, 4);
    await clickLine(page, 8, true);
    expect(await texts(page)).toEqual([
      hidden, "", "Middle", "", source, "", "End", "", source, ...end, "",
    ]);

    // Rendering never edits the document.
    expect(await getMarkdown(page)).toBe(doc);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

test("a setext heading is drawn at its heading's size, and its underline stays", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\nSetext one\n===\n\nMiddle\n\nSetext two\n---\n";
  await mount(page, doc);
  const shown = ["Intro", "", "Setext one", "===", "", "Middle", "", "Setext two", "---", ""];
  expect(await texts(page)).toEqual(shown);
  expect(await sizeRatio(page, 2, 5)).toBeCloseTo(1.875, 3);
  expect(await sizeRatio(page, 3, 5)).toBe(1);
  expect(await sizeRatio(page, 7, 5)).toBeCloseTo(1.3125, 3);
  await clickLine(page, 2);
  expect(await texts(page)).toEqual(shown);
  expect(await sizeRatio(page, 2, 5)).toBeCloseTo(1.875, 3);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("constructs that span lines show their syntax on the edited lines only", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc =
    'Intro\n\nStart **bold\nstill bold** end\n\nA [link\ntext](http://example.com\n"Title") end\n';
  await mount(page, doc);
  expect(await texts(page)).toEqual([
    "Intro", "", "Start bold", "still bold end", "", "A link", "text", " end", "",
  ]);
  // The caret on the bold's first line shows its opening `**` only.
  await clickLine(page, 2);
  expect((await texts(page)).slice(2, 4)).toEqual(["Start **bold", "still bold end"]);
  // The link's destination line, all of it syntax, is shown when edited.
  await clickLine(page, 6);
  expect((await texts(page)).slice(5, 8)).toEqual([
    "A link", "text](http://example.com", " end",
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("clicking a link puts the caret in its text and shows its syntax, and opens nothing", async ({
  page,
  context,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\nA [link text](http://example.com/) here\n";
  await mount(page, doc);
  const url = page.url();
  const pages = context.pages().length;
  expect((await texts(page))[2]).toBe("A link text here");

  await page.locator(".cm-lp-link", { hasText: "link text" }).click();
  await rendered(page);
  expect((await texts(page))[2]).toBe("A [link text](http://example.com/) here");
  expect(page.url()).toBe(url);
  expect(context.pages().length).toBe(pages);
  expect(await getMarkdown(page)).toBe(doc);

  // The caret is in the link's text: a typed character lands between its
  // brackets.
  await page.keyboard.type("X");
  const typed = await getMarkdown(page);
  expect(typed.replace("X", "")).toBe(doc);
  const at = typed.indexOf("X");
  expect(at).toBeGreaterThan(typed.indexOf("["));
  expect(at).toBeLessThan(typed.indexOf("]"));
  expect(errors).toEqual([]);
});

test("typing on a line keeps its syntax shown, and leaving it hides it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, "Intro\n\nSome **bold** text\n");
  await clickLine(page, 2);
  await page.keyboard.press("End");
  await page.keyboard.type(" and *more*");
  await rendered(page);
  expect((await texts(page))[2]).toBe("Some **bold** text and *more*");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next");
  await rendered(page);
  expect((await texts(page)).slice(2, 4)).toEqual([
    "Some bold text and more",
    "Next",
  ]);
  expect(await getMarkdown(page)).toBe(
    "Intro\n\nSome **bold** text and *more*\nNext\n",
  );
  expect(errors).toEqual([]);
});

test("a CRLF document keeps its bytes with live preview on", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "# Title\r\n\r\nSome **bold** and `code` and [a link](u)\r\n";
  await mount(page, doc);
  await clickLine(page, 2);
  await clickLine(page, 0);
  expect(await texts(page)).toEqual(["# Title", "", "Some bold and code and a link", ""]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

/** The middle of `word`'s first occurrence in line `n`, as drawn. */
const wordCentre = (page: Page, n: number, word: string) =>
  page
    .locator(LINE)
    .nth(n)
    .evaluate((line, word) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const i = (node as Text).data.indexOf(word);
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + word.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      throw new Error(`${word} isn't drawn in line ${n}`);
    }, word);

// The first click shows the line's syntax and moves the text; the second must
// still select the word that was under the pointer (src/editor/livePreview/
// index.ts, "Double clicks").
test("double-clicking a word on a line whose syntax is hidden selects that word", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const [line, word] of [
    ["Some **bold** word here", "word"],
    ["## Heading words here", "words"],
    ["A [link](http://example.com/long/url) after here", "after"],
    ["Code `x` and ~~gone~~ then more", "more"],
    // A quote's `> ` and a task's checkbox.
    ["> > Quoted words here", "words"],
    ["- [ ] Task words here", "words"],
  ]) {
    const doc = `Intro\n\n${line}\n`;
    await mount(page, doc);
    const at = await wordCentre(page, 2, word);
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Z");
    expect(await getMarkdown(page)).toBe(doc.replace(word, "Z"));
  }
  // On a line already being edited, CodeMirror's own double click, which
  // selects the word under the pointer.
  const doc = "Intro\n\nSome **bold** word here\n";
  await mount(page, doc);
  await clickLine(page, 2);
  const at = await wordCentre(page, 2, "bold");
  await page.mouse.dblclick(at.x, at.y);
  await page.keyboard.type("Z");
  expect(await getMarkdown(page)).toBe(doc.replace("bold", "Z"));
  expect(errors).toEqual([]);
});

/**
 * Every decoration the view holds, from live preview, the highlighter and
 * the rest, and the drawn ranges. Through the harness's view (e2e/
 * harness.ts, codeMirror()).
 */
const decorations = (page: Page) =>
  page.evaluate(async () => {
    const { view, EditorView } = await window.harness.codeMirror();
    const drawn = view.visibleRanges.map(({ from, to }) => ({ from, to }));
    let total = 0;
    const outside: { from: number; to: number }[] = [];
    for (const source of view.state.facet(EditorView.decorations)) {
      const set = typeof source === "function" ? source(view) : source;
      for (const range = set.iter(); range.value; range.next()) {
        total += 1;
        const { from, to } = range;
        if (!drawn.some((r) => r.from <= from && to <= r.to))
          outside.push({ from, to });
      }
    }
    return { drawn, total, outside: outside.length, firstOutside: outside[0] };
  });

/** Insert `text` at `at` through the view: no selection change, no scroll. */
const insertAt = (page: Page, at: number, text: string) =>
  page.evaluate(
    async ({ at, text }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: { from: at, insert: text } });
    },
    { at, text },
  );

/** Delete [from, to) through the view, likewise. */
const deleteRange = (page: Page, from: number, to: number) =>
  page.evaluate(
    async ({ from, to }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: { from, to } });
    },
    { from, to },
  );

// A link whose title ran over 450,000 lines once got 450,004 decorations,
// 449,937 of them past the 67 lines drawn, and every edit took over 100 ms
// rebuilding them. Here each construct starts in the drawn lines and runs
// on LONG lines past them; then GROWN more lines go into it below the drawn
// lines, with the view held where it is. Decorations must stay inside the
// drawn lines throughout.
//
// Lists and quotes get the same: a quote, a nested one continued lazily, a
// list item's paragraph, and a list of LONG items. So do code blocks: a
// fenced block in a language, one in a quote, and an indented one.
//
// Each construct but the list is one block, which the parser reads in one
// piece. In WebKit, a paragraph of 20,000 lines took about 4 s to parse,
// and `rendered()`, which waits on CodeMirror's background parse, took from
// 8.5 s to over a minute, with live preview on or off. So the test parses
// with parseAll(), and keeps to 5,000 lines.
//
// Since the parse limits (src/editor/sectionLimits.ts), a paragraph longer
// than MAX_SECTION_LENGTH isn't read for inline markdown and shows as
// typed, so a link, a code span or bold running 5,000 lines on is no longer
// one. The constructs now run 450 lines past the start, still far past the
// drawn lines, and grow by 300, which keeps each paragraph within the
// limit.
const LONG = 450;
const GROWN = 300;
const LONG_CONSTRUCTS: {
  name: string;
  /** Line 2 starts the construct; `filler` is its repeated middle line. */
  start: string;
  filler: string;
  end: string;
  /** Lines 2 and 3 as drawn, with the caret on line 0. */
  shown: [string, string];
}[] = [
  // Live preview reads 4,096 characters of a link's tail (linkTails.ts).
  // This title is still going there, so whether CommonMark has a link here
  // can't be told, and it shows as typed.
  {
    name: "a link's title",
    start: '[x](url "title',
    filler: "more title",
    end: 'end")',
    shown: ['[x](url "title', "more title"],
  },
  {
    name: "a link's text",
    start: "[x",
    filler: "more text",
    end: "y](url)",
    shown: ["x", "more text"],
  },
  {
    name: "a code span",
    start: "`x",
    filler: "more code",
    end: "y`",
    shown: ["x", "more code"],
  },
  {
    name: "bold",
    start: "**x",
    filler: "more bold",
    end: "y**",
    shown: ["x", "more bold"],
  },
  {
    name: "a setext heading",
    start: "x",
    filler: "more heading",
    end: "===",
    shown: ["x", "more heading"],
  },
  {
    name: "a blockquote",
    start: "> x",
    filler: "> more quote",
    end: "> y",
    shown: ["x", "more quote"],
  },
  {
    name: "a nested blockquote, continued lazily",
    start: "> > x",
    filler: "more lazy",
    end: "y",
    shown: ["x", "more lazy"],
  },
  {
    name: "a list item's paragraph",
    start: "- x",
    filler: "  more item",
    end: "  y",
    shown: ["• x", "  more item"],
  },
  {
    name: "a list",
    start: "- x",
    filler: "- more",
    end: "- y",
    shown: ["• x", "• more"],
  },
  // Code blocks: the background on each line, the reduced fence, and the
  // language's highlighting.
  {
    name: "a fenced code block in a language",
    start: "```js",
    filler: "let x = 1;",
    end: "```",
    shown: ["", "let x = 1;"],
  },
  {
    name: "a fenced code block in a blockquote",
    start: "> ```js",
    filler: "> let x = 1;",
    end: "> ```",
    shown: ["", "let x = 1;"],
  },
  {
    name: "an indented code block",
    start: "    x",
    filler: "    more code",
    end: "    y",
    shown: ["    x", "    more code"],
  },
];

test("a construct running far past the drawn lines is decorated only where it is drawn, and stays so as it grows", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const c of LONG_CONSTRUCTS) {
    const middle = `${c.filler}\n`.repeat(LONG);
    const doc = `Intro\n\n${c.start}\n${middle}${c.end}\n`;
    await page.evaluate(async (md) => {
      window.harness.mount(md);
      await window.harness.parseAll();
      await window.harness.rendered();
    }, doc);
    expect((await texts(page)).slice(0, 4), c.name).toEqual([
      "Intro", "", ...c.shown,
    ]);
    const before = await decorations(page);
    expect(before.outside, `${c.name}: ${JSON.stringify(before)}`).toBe(0);
    // Nothing drawn past the construct's first few hundred lines.
    const lastDrawn = before.drawn[before.drawn.length - 1].to;
    const at = doc.length - c.end.length - 1;
    expect(lastDrawn, c.name).toBeLessThan(at);

    await insertAt(page, at, `${c.filler}\n`.repeat(GROWN));
    await page.evaluate(() => window.harness.parseAll());
    await rendered(page);
    const after = await decorations(page);
    expect(after.drawn, c.name).toEqual(before.drawn);
    expect(after.outside, `${c.name}: ${JSON.stringify(after)}`).toBe(0);
    expect(after.total, c.name).toBe(before.total);
    expect((await texts(page)).slice(0, 4), c.name).toEqual([
      "Intro", "", ...c.shown,
    ]);
    expect(await getMarkdown(page)).toBe(
      doc.slice(0, at) + `${c.filler}\n`.repeat(GROWN) + doc.slice(at),
    );
  }
  expect(errors).toEqual([]);
});

const FILLER = Array.from({ length: 300 }, (_, i) => `Filler line ${i}.`).join(
  "\n",
);

// References with no definition once lost their brackets. A reference is a
// link only while a definition of its label exists, here 300 lines below
// the drawn ones, and following edits made there without scrolling to them.
test("a reference is a link while the document defines its label, wherever the definition is", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc =
    `Intro\n\nSee [ref] and [Other  label][] here.\n\n${FILLER}\n\n` +
    "[REF]: /url\n> [other label]: /o 'Title'\n";
  await mount(page, doc);
  const linked = "See ref and Other  label here.";
  expect((await texts(page))[2]).toBe(linked);
  await page.evaluate(() => window.harness.parseAll());
  await rendered(page);
  expect((await texts(page))[2]).toBe(linked);
  for (const text of ["ref", "Other  label"])
    expect(await styleOf(page, 2, text, "cm-lp-link")).toMatchObject({
      within: true,
      color: LINK_BLUE,
    });
  const { drawn } = await decorations(page);
  const definition = doc.indexOf("[REF]");
  expect(drawn[drawn.length - 1].to).toBeLessThan(definition);

  // `x[REF]: /url` defines nothing.
  await insertAt(page, definition, "x");
  await rendered(page);
  expect((await texts(page))[2]).toBe("See [ref] and Other  label here.");
  expect(await styleOf(page, 2, "ref", "cm-lp-link")).toMatchObject({
    within: false,
  });
  await deleteRange(page, definition, definition + 1);
  await rendered(page);
  expect((await texts(page))[2]).toBe(linked);

  // Nor does a label with no destination after it, which only the syntax
  // tree tells apart: `[REF]:`.
  const destination = doc.indexOf(" /url");
  await deleteRange(page, destination, destination + 5);
  await rendered(page);
  expect((await texts(page))[2]).toBe("See [ref] and Other  label here.");
  await insertAt(page, destination, " /url");
  await rendered(page);
  expect((await texts(page))[2]).toBe(linked);

  // The blockquote's definition, given another label.
  const other = doc.indexOf("other label]");
  await insertAt(page, other, "an ");
  await rendered(page);
  expect((await texts(page))[2]).toBe("See ref and [Other  label][] here.");
  await deleteRange(page, other, other + 3);
  await rendered(page);
  expect((await texts(page))[2]).toBe(linked);

  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a definition-shaped line in a code block, or continuing a paragraph, defines nothing", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc =
    "Intro\n\nSee [code] and [para] and [quoted] and [listed].\n\n" +
    "```\n[code]: /c\n```\n\nText\n[para]: /p\n\n> [quoted]: /q\n\n- [listed]: /l\n";
  await mount(page, doc);
  await page.evaluate(() => window.harness.parseAll());
  await rendered(page);
  expect((await texts(page))[2]).toBe(
    "See [code] and [para] and quoted and listed.",
  );
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("typing a definition makes the references to it links, and deleting it makes them text again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\nSee [ref] here.\n\nEnd\n";
  await mount(page, doc);
  expect((await texts(page))[2]).toBe("See [ref] here.");
  await clickLine(page, 4);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("[Ref]: /u");
  await rendered(page);
  expect((await texts(page))[2]).toBe("See ref here.");
  expect(await getMarkdown(page)).toBe(`${doc.slice(0, -1)}\n\n[Ref]: /u\n`);
  for (let i = 0; i < "[Ref]: /u".length; i++)
    await page.keyboard.press("Backspace");
  await rendered(page);
  expect((await texts(page))[2]).toBe("See [ref] here.");
  expect(errors).toEqual([]);
});

test("a label running over lines in a blockquote matches the same label on one line", async ({
  page,
}) => {
  // The index once read this definition's label as "foo > bar". Blockquote
  // markers aren't part of a label (src/editor/livePreview/references.ts),
  // in a definition or a reference.
  const errors = await openHarness(page);
  const doc =
    "Intro\n\nSee [foo bar] and [Baz Qux].\n\n> [foo\n> bar]: /u\n\n" +
    "> See [baz\n> qux] too.\n\n[baz qux]: /b\n";
  await mount(page, doc);
  // The quotes' `>`s are hidden too (src/editor/livePreview/blocks.ts); the
  // definition shows as typed.
  expect((await texts(page)).slice(2, 10)).toEqual([
    "See foo bar and Baz Qux.", "", "[foo", "bar]: /u", "",
    "See baz", "qux too.", "",
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

// CodeMirror parses only up to 100,000 characters past the drawn lines by
// itself (src/editor/codemirror.ts), and nothing counts as a definition
// until the parser has reached it (src/editor/livePreview/references.ts).
const FAR_FILLER = Array.from(
  { length: 8_000 },
  (_, i) => `Filler line ${i}, long enough to fill the parse.`,
).join("\n");

// Past the end of the parse, a definition-shaped line once counted as a
// definition, so `[ref]` read "ref" with its only definition in a code
// block, or with no destination, until parseAll().
test("past the end of the parse, a reference stays as typed until the parser reaches a definition of it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const [tail, linked] of [
    ["```\n[ref]: /u\n```\n", false],
    ["[ref]:\n", false],
    ["[ref]: /u\n", true],
  ] as const) {
    const doc = `Intro\n\nSee [ref].\n\n${FAR_FILLER}\n\n${tail}`;
    expect(doc.length).toBeGreaterThan(390_000);
    await mount(page, doc);
    expect((await texts(page))[2], tail).toBe("See [ref].");
    // Nothing changes by itself: the background parse stops short of it.
    await page.waitForTimeout(1_000);
    await rendered(page);
    expect((await texts(page))[2], tail).toBe("See [ref].");
    await page.evaluate(() => window.harness.parseAll());
    await rendered(page);
    expect((await texts(page))[2], tail).toBe(linked ? "See ref." : "See [ref].");
    expect(await getMarkdown(page)).toBe(doc);
  }
  expect(errors).toEqual([]);
});

// The background parse reaches this definition by itself after the drawn
// lines are parsed, which makes `[near]` a link: rendered() waits for it
// (src/editor/codemirror.ts, "What `rendered()` waits for").
test("rendered() waits for a definition the background parse reaches by itself", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = `Intro\n\nSee [near] and [none].\n\n${FAR_FILLER.slice(0, 80_000)}\n\n[near]: /n\n`;
  await mount(page, doc);
  expect((await texts(page))[2]).toBe("See near and [none].");
  const { drawn } = await decorations(page);
  expect(drawn[drawn.length - 1].to).toBeLessThan(doc.indexOf("[near]:") - 70_000);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

/**
 * How many times RangeSet.between() called back during one edit at `at`
 * through the view: once per entry of a range set it went over, which
 * includes live preview's index of definitions (references.ts). Wraps
 * @codemirror/state's RangeSet.prototype.between, reached through a
 * decoration set, for the edit only.
 */
const betweenCallbacks = (page: Page, at: number, text: string) =>
  page.evaluate(
    async ({ at, text }) => {
      const { view, EditorView } = await window.harness.codeMirror();
      const source = view.state.facet(EditorView.decorations)[0];
      const set = typeof source === "function" ? source(view) : source;
      const proto = Object.getPrototypeOf(set) as typeof set;
      // Called with its `this` below, and put back after the edit.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const original = proto.between;
      let calls = 0;
      proto.between = function (this: typeof set, from, to, f) {
        original.call(this, from, to, (...args) => {
          calls += 1;
          return f(...args);
        });
      };
      try {
        view.dispatch({ changes: { from: at, insert: text } });
      } finally {
        proto.between = original;
      }
      return calls;
    },
    { at, text },
  );

// With a reference whose label had only invalid definitions, each in a code
// block, every edit once went over all of them, 350,000 in one measured
// document. Here the drawn lines stay where they are while the invalid
// definitions grow from 1,000 to 50,000; an edit at the top goes over the
// same few entries either way.
test("an edit's work on an undefined reference doesn't grow with the definition-shaped lines that don't define it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const invalid = (n: number) => "[missing]: /u\n".repeat(n);
  const doc = `Intro\n\nSee [missing].\n\n\`\`\`\n${invalid(1_000)}\`\`\`\n`;
  await mount(page, doc);
  await page.evaluate(() => window.harness.parseAll());
  await rendered(page);
  expect((await texts(page))[2]).toBe("See [missing].");
  const small: number[] = [];
  for (const ch of "abc") small.push(await betweenCallbacks(page, 0, ch));
  await rendered(page);
  const before = await decorations(page);

  // 49,000 more, below the drawn lines, at the block's end (the three
  // letters typed at the start come before it), without scrolling.
  await insertAt(page, doc.lastIndexOf("```") + 3, invalid(49_000));
  await page.evaluate(() => window.harness.parseAll());
  await rendered(page);
  expect((await decorations(page)).drawn).toEqual(before.drawn);
  const large: number[] = [];
  for (const ch of "def") large.push(await betweenCallbacks(page, 0, ch));
  await rendered(page);
  expect((await texts(page))[2]).toBe("See [missing].");
  expect(Math.max(...large), JSON.stringify({ small, large })).toBeLessThanOrEqual(
    Math.max(...small),
  );
  expect(Math.max(...large), JSON.stringify({ small, large })).toBeLessThan(50);
  expect((await getMarkdown(page)).length).toBe(
    3 + 3 + doc.length + invalid(49_000).length,
  );
  expect(errors).toEqual([]);
});
