import { expect, type Page, test } from "@playwright/test";

import {
  getMarkdown,
  LINE,
  lineStart,
  mount,
  openHarness,
  press,
  rendered,
  select,
} from "./livePreviewHtml.ts";

// The space between blocks (src/editor/livePreview/gaps.ts): a blank line
// between two blocks that isn't being edited is drawn as tall as the gap
// the look chosen on 2026-12-07 has there: 12 px under a block or a
// Heading 1, 6 px under a heading 2 to 6, and 24 px above a heading, the
// larger of the two. Its own style does it, its
// height: nothing is hidden or added, so the caret, a click, a selection
// and scrolling go by the lines' real places. A blank line being edited is
// a whole line. The arrow keys stop on every gap, however short. In the
// harness, in the editor alone.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The height of line `n` (0-based) of the document, as drawn. */
const heightOf = (page: Page, n: number) =>
  page.evaluate(async (n) => {
    const { view } = await window.harness.codeMirror();
    const line = view.state.doc.line(n + 1);
    const { node } = view.domAtPos(line.from);
    const element = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
    return element ? Math.round(element.getBoundingClientRect().height * 100) / 100 : NaN;
  }, n);

/** A sample document, as markdown, with a last line for the caret. */
const SAMPLE = [
  "# Trip notes",
  "",
  "We leave on **Friday morning**.",
  "",
  "Remember to bring the **spare charger** and the permit.",
  "",
  "## Checklist",
  "",
  "- [x] Tent and pegs",
  "- [ ] Stove and two gas canisters",
  "",
  "> The best view comes after the hardest climb.",
  "",
  "## Plan",
  "",
  "| Day | Distance |",
  "| --- | --- |",
  "| Friday | 14 km |",
  "",
  "end",
].join("\n");

test("the blank lines between a document's blocks are gaps: 12 px under a block or a Heading 1, 6 px under a Heading 2, 24 px above one", async ({
  page,
}) => {
  await mount(page, SAMPLE);
  const blanks = SAMPLE.split("\n").flatMap((text, n) => (text === "" ? [n] : []));
  const heights = await Promise.all(blanks.map((n) => heightOf(page, n)));
  expect(Object.fromEntries(blanks.map((n, i) => [n, heights[i]]))).toEqual({
    1: 12, // under the Heading 1
    3: 12, // between paragraphs
    5: 24, // above a Heading 2
    7: 6, // under a Heading 2
    10: 12, // under the list
    12: 24, // above a Heading 2, under the quote
    14: 6, // under a Heading 2, above the table
    18: 12, // under the table
  });
  // The blocks themselves as tall as ever: a line of text 28 px, a Heading
  // 1 30 px on lines 1.25 high, and a Heading 2 21 px on lines 1.3 high.
  expect(await heightOf(page, 0)).toBe(37.5);
  expect(await heightOf(page, 2)).toBe(28);
  expect(await heightOf(page, 6)).toBeCloseTo(27.3, 1);
});

test("a blank line being edited is a whole line, with the caret as tall as on any line, and its gap comes back once the caret leaves", async ({
  page,
}) => {
  const doc = "One\n\nTwo\n\n## Three\n\nend";
  await mount(page, doc);
  expect(await heightOf(page, 1)).toBe(12);
  expect(await heightOf(page, 3)).toBe(24);
  const caretHeight = () =>
    page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      const root = view.dom.getRootNode() as ShadowRoot;
      const caret = root.querySelector(".cm-cursor-primary");
      return caret ? Math.round(caret.getBoundingClientRect().height) : NaN;
    });
  await select(page, lineStart(doc, 0) + 1);
  const onText = await caretHeight();
  expect(onText).toBeGreaterThan(14);
  for (const n of [1, 3]) {
    await select(page, lineStart(doc, n));
    expect(await heightOf(page, n)).toBe(28);
    expect(await caretHeight()).toBe(onText);
  }
  await select(page, doc.length);
  expect(await heightOf(page, 1)).toBe(12);
  expect(await heightOf(page, 3)).toBe(24);
  // Nothing in the document changed: only how its lines are drawn.
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc);
});

test("a click lands where the pointer is, in the text after the gaps and on a gap itself", async ({
  page,
}) => {
  const doc = "First paragraph\n\nSecond paragraph\n\n## Heading\n\nThird paragraph here\n\n\nend";
  await mount(page, doc);
  /** Where `pos` is drawn, from CodeMirror and from the line's own text. */
  const at = (pos: number) =>
    page.evaluate(async (pos) => {
      const { view } = await window.harness.codeMirror();
      const coords = view.coordsAtPos(pos, 1);
      if (!coords) throw new Error("not drawn");
      return { x: coords.left, y: (coords.top + coords.bottom) / 2 };
    }, pos);
  const head = () =>
    page.evaluate(async () => (await window.harness.codeMirror()).view.state.selection.main.head);
  // Each paragraph's third letter, clicked on its left edge.
  for (const word of ["Second", "Third"]) {
    const pos = doc.indexOf(word) + 2;
    const { x, y } = await at(pos);
    await page.mouse.click(x + 1, y);
    await rendered(page);
    expect(await head(), word).toBe(pos);
  }
  // A gap's middle: the caret on that blank line, which is then a line.
  for (const n of [1, 3, 7, 8]) {
    await select(page, doc.length);
    const box = await page.evaluate(async (n) => {
      const { view } = await window.harness.codeMirror();
      const from = view.state.doc.line(n + 1).from;
      const block = view.lineBlockAt(from);
      const top = view.documentTop;
      return { y: top + (block.top + block.bottom) / 2, height: block.height };
    }, n);
    expect(box.height, `line ${n}`).toBeLessThan(28);
    const { x } = await at(lineStart(doc, 0));
    await page.mouse.click(x + 40, box.y);
    await rendered(page);
    expect(await head(), `line ${n}`).toBe(lineStart(doc, n));
    expect(await heightOf(page, n)).toBe(28);
  }
});

test("two blank lines are two gaps, and a selection across gaps draws over their lines, which are then whole lines", async ({
  page,
}) => {
  const doc = "One\n\n\nTwo\n\nThree\n\nend";
  await mount(page, doc);
  expect([await heightOf(page, 1), await heightOf(page, 2), await heightOf(page, 4)]).toEqual([
    12, 12, 12,
  ]);
  await select(page, 1, doc.indexOf("Three") + 2);
  expect([await heightOf(page, 1), await heightOf(page, 2), await heightOf(page, 4)]).toEqual([
    28, 28, 28,
  ]);
  const drawn = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const root = view.dom.getRootNode() as ShadowRoot;
    return [...root.querySelectorAll(".cm-selectionBackground")].reduce(
      (sum, rect) => sum + rect.getBoundingClientRect().height,
      0,
    );
  });
  // From the first line to the fifth, all five whole lines.
  expect(drawn).toBeGreaterThanOrEqual(5 * 28 - 1);
  // The gap below the selection stays one.
  expect(await heightOf(page, 6)).toBe(12);
});

test("a blank line inside a code block, or a drawn HTML block, is the block's content and keeps its height; a quote's blank line keeps its rule", async ({
  page,
}) => {
  const doc = [
    "```",
    "a",
    "",
    "b",
    "```",
    "",
    "    indented",
    "",
    "    code",
    "",
    "> quoted",
    ">",
    "> again",
    "",
    "- loose",
    "",
    "- list",
    "",
    "  second paragraph",
    "",
    "end",
  ].join("\n");
  await mount(page, doc);
  const code = await heightOf(page, 1);
  expect(await heightOf(page, 2)).toBe(code);
  expect(await heightOf(page, 7)).toBe(code);
  // Between the blocks: gaps.
  expect(await heightOf(page, 5)).toBe(12);
  expect(await heightOf(page, 9)).toBe(12);
  // A quote's own blank line, `>`: a gap, behind its rule.
  expect(await heightOf(page, 11)).toBe(12);
  const rule = await page.locator(LINE).nth(11).evaluate((line) => getComputedStyle(line).backgroundImage);
  expect(rule).toContain("linear-gradient");
  // Between a loose list's items, and between an item's paragraphs.
  expect(await heightOf(page, 15)).toBe(12);
  expect(await heightOf(page, 17)).toBe(12);
});

test("the gaps grow with the text size, as the text does", async ({ page }) => {
  const doc = "One\n\n## Two\n\nThree\n\nend";
  await page.evaluate(() => window.harness.setTextSize(32));
  await mount(page, doc);
  expect([await heightOf(page, 1), await heightOf(page, 3), await heightOf(page, 5)]).toEqual([
    48, 12, 24,
  ]);
  await page.evaluate(() => window.harness.setTextSize(null));
});

test("scrolling goes by the gaps' real heights: a line scrolled to is where CodeMirror says, and a click there lands in it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const blocks = Array.from({ length: 300 }, (_, i) =>
    i % 7 === 0 ? `## Heading ${i}` : `Paragraph ${i} with some words in it.`,
  );
  const doc = `${blocks.join("\n\n")}\n\nend`;
  await mount(page, doc, 0);
  for (const target of [150, 290, 40]) {
    const pos = doc.indexOf(`Paragraph ${target} `);
    const seen = await page.evaluate(async (pos) => {
      const { view, EditorView } = await window.harness.codeMirror();
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
      await window.harness.rendered();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const coords = view.coordsAtPos(pos, 1);
      const { node } = view.domAtPos(pos + 1);
      const line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
      const box = line?.getBoundingClientRect();
      return {
        coords: coords && { top: coords.top, left: coords.left },
        line: box && { top: box.top, bottom: box.bottom },
        inView: !!box && box.top >= 0 && box.bottom <= window.innerHeight,
      };
    }, pos);
    expect(seen.inView, `paragraph ${target}`).toBe(true);
    expect(seen.coords!.top).toBeGreaterThanOrEqual(seen.line!.top - 0.5);
    expect(seen.coords!.top).toBeLessThan(seen.line!.bottom);
    await page.mouse.click(seen.coords!.left + 1, seen.coords!.top + 4);
    await rendered(page);
    const head = await page.evaluate(
      async () => (await window.harness.codeMirror()).view.state.selection.main.head,
    );
    expect(head, `paragraph ${target}`).toBe(pos);
  }
});

// CodeMirror estimates the lines it hasn't drawn from one line's height:
// the first short line of plain text in view (livePreview/code.ts,
// codeLines()). A blank line of spaces drawn as a gap is never that line:
// its spaces are in a mark (gaps.ts), so the estimate stays a line of
// text's height.
test("CodeMirror's estimate of a line is a line of text's height, never a gap's, with blank lines of spaces in view", async ({
  page,
}) => {
  await mount(page, "   \n\n  \n# Heading\n\n```\ncode\n```\n\n## end");
  const seen = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const root = view.dom.getRootNode() as ShadowRoot;
    const gap = root.querySelector(".cm-lp-gap-above-heading");
    return {
      estimate: view.defaultLineHeight,
      gap: gap?.getBoundingClientRect().height ?? NaN,
    };
  });
  expect(seen.gap).toBe(24);
  expect(seen.estimate).toBeCloseTo(28, 0);
});

/** The caret's line, 1-based, and where the selection is. */
const caret = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { anchor, head } = view.state.selection.main;
    return { line: view.state.doc.lineAt(head).number, anchor, head };
  });

/**
 * The lines the caret is on as `key` is pressed `times` times, the line it
 * starts on first.
 */
async function walk(page: Page, key: string, times: number) {
  const seen = [(await caret(page)).line];
  for (let i = 0; i < times; i++) {
    await press(page, key);
    seen.push((await caret(page)).line);
  }
  return seen;
}

/**
 * Every kind of gap, a short one under a Heading 2 and a Heading 3 among
 * them, in a quote and above a table too, with a line of text to end on.
 */
const EVERY_GAP = [
  "# Trip notes",
  "",
  "We leave on **Friday morning**.",
  "",
  "## Checklist",
  "",
  "- [x] Tent and pegs",
  "- [ ] Stove and gas",
  "",
  "> ## A quoted heading",
  ">",
  "> The best view comes after the hardest climb.",
  "",
  "### Plan",
  "",
  "| Day | Distance |",
  "| --- | --- |",
  "| Friday | 14 km |",
  "",
  "end",
].join("\n");

test("ArrowDown and ArrowUp stop on every line, each gap included, however short: under a Heading 2 or 3, in a quote and above a table, at every text size", async ({
  page,
}) => {
  const lines = EVERY_GAP.split("\n").length;
  const down = Array.from({ length: lines }, (_, i) => i + 1);
  for (const size of [10, 16, 24]) {
    await page.evaluate((size) => window.harness.setTextSize(size), size);
    await mount(page, EVERY_GAP);
    // The short ones are drawn short: shorter than a line of text's half.
    for (const n of [5, 10, 14]) {
      const height = await page.evaluate(async (n) => {
        const { view } = await window.harness.codeMirror();
        return view.lineBlockAt(view.state.doc.line(n + 1).from).height;
      }, n);
      expect(height, `line ${n + 1} at ${size} px`).toBeLessThan(size / 2);
    }
    await select(page, 0);
    expect(await walk(page, "ArrowDown", lines), `down at ${size} px`).toEqual([...down, lines]);
    expect(await walk(page, "ArrowUp", lines), `up at ${size} px`).toEqual([
      ...[...down].reverse(),
      1,
    ]);
    // Only the caret moved.
    expect(await getMarkdown(page)).toBe(EVERY_GAP);
  }
  await page.evaluate(() => window.harness.setTextSize(null));
});

test("Shift with ArrowDown and ArrowUp extends the selection a line at a time across a short gap", async ({
  page,
}) => {
  const doc = "Text\n\n## Heading\n\nBelow\n\nend";
  await mount(page, doc);
  await select(page, lineStart(doc, 2));
  expect(await walk(page, "Shift+ArrowDown", 2)).toEqual([3, 4, 5]);
  expect((await caret(page)).anchor).toBe(lineStart(doc, 2));
  expect(await walk(page, "Shift+ArrowUp", 4)).toEqual([5, 4, 3, 2, 1]);
  expect((await caret(page)).anchor).toBe(lineStart(doc, 2));
});

test("across a short gap the caret keeps the column it was going down or up in, and a wrapped heading's rows come first", async ({
  page,
}) => {
  const doc = "Paragraph one here\n\n## Head\n\nParagraph two here";
  await mount(page, doc);
  await select(page, 10);
  expect(await walk(page, "ArrowDown", 4)).toEqual([1, 2, 3, 4, 5]);
  expect((await caret(page)).head).toBe(lineStart(doc, 4) + 10);
  expect(await walk(page, "ArrowUp", 4)).toEqual([5, 4, 3, 2, 1]);
  expect((await caret(page)).head).toBe(10);

  // A heading that wraps: down from its first row goes to its second, then
  // to the gap; up from the line below goes to the gap, then the last row.
  await page.setViewportSize({ width: 500, height: 700 });
  const long = `## ${"A long heading that wraps ".repeat(4).trim()}\n\nBelow`;
  await mount(page, long);
  await select(page, 3);
  const rows = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const line = view.state.doc.line(1);
    return view.lineBlockAt(line.from).height / view.defaultLineHeight;
  });
  expect(rows).toBeGreaterThan(2);
  await press(page, "ArrowDown");
  expect((await caret(page)).line).toBe(1);
  await select(page, long.length);
  expect(await walk(page, "ArrowUp", 2)).toEqual([3, 2, 1]);
  expect((await caret(page)).head).toBeGreaterThan(20);
});
