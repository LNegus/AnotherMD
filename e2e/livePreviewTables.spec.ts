import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Tables in the CodeMirror engine (src/editor/livePreview/tables.ts). A GFM
// table that no selection range touches is drawn as a table, with its
// header, body rows and column alignment, and its cells' inline formatting;
// with a selection range on any of its lines it is its markdown, as text. A
// click on a drawn table puts the caret in the clicked cell, and ArrowDown
// and ArrowUp enter it rather than skip it. A table in a blockquote or a
// list item is drawn inside it, after the markers on its first line, and a
// drawn cell's reference is drawn again when its definition changes or the
// parse reaches it. The arrow keys and a click put the caret between two
// characters, never inside one, such as between an emoji's two UTF-16 code
// units. Rendering never changes the document.

const ROOT = resolve(import.meta.dirname, "..");
const LINE = ".cm-content .cm-line";
const TABLE = ".cm-content .cm-lp-table";
const CORPUS = readFileSync(join(ROOT, "bench", "corpus", "02-gfm-table.md"), "utf8");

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
const parseAll = (page: Page) =>
  page.evaluate(async () => {
    await window.harness.parseAll();
    await window.harness.rendered();
  });

/** Each drawn line's text, with live preview's hidden syntax left out. */
const texts = (page: Page) =>
  page.locator(LINE).evaluateAll((els) => els.map((e) => e.textContent ?? ""));

interface DrawnCell {
  tag: string;
  text: string;
  /** Its computed text-align. */
  align: string;
}

/** Each drawn table: its rows of cells, header row first. */
const drawnTables = (page: Page) =>
  page.locator(TABLE).evaluateAll((tables) =>
    tables.map((table) =>
      [...table.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map(
          (cell): DrawnCell => ({
            tag: cell.tagName.toLowerCase(),
            text: cell.textContent ?? "",
            align: getComputedStyle(cell).textAlign,
          }),
        ),
      ),
    ),
  );

/** The rows' texts of drawn table `n`. */
const cellTexts = async (page: Page, n: number) =>
  (await drawnTables(page))[n].map((row) => row.map((c) => c.text));

/** The main selection, and whether the editor has focus. */
const selection = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { anchor, head } = view.state.selection.main;
    return { anchor, head, focus: view.hasFocus };
  });

/** Select [anchor, head] through the view, and wait for it to be drawn. */
async function select(page: Page, anchor: number, head = anchor) {
  await page.evaluate(
    async ({ anchor, head }) => {
      const { view } = await window.harness.codeMirror();
      view.focus();
      view.dispatch({ selection: { anchor, head } });
      await window.harness.rendered();
    },
    { anchor, head },
  );
}

/** Press `key` and wait for the editor to draw. */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await rendered(page);
}

/**
 * The tables the view draws in the whole document, in the drawn lines or
 * not: the decorations from tables.ts's state field, the only decorations
 * not from a view plugin. Each as where it starts and ends, whether it is
 * a block of its own, and its rows' text.
 */
const tableDecorations = (page: Page) =>
  page.evaluate(async () => {
    const { view, EditorView } = await window.harness.codeMirror();
    const found: [number, number, boolean, string][] = [];
    for (const source of view.state.facet(EditorView.decorations)) {
      if (typeof source === "function") continue;
      for (const range = source.iter(); range.value; range.next()) {
        const spec = range.value.spec as { block?: boolean; widget?: { markdown?: string } };
        if (spec.widget?.markdown !== undefined)
          found.push([range.from, range.to, !!spec.block, spec.widget.markdown]);
      }
    }
    return found;
  });

/** How many tables the view draws in the whole document. */
const tablesInState = async (page: Page) => (await tableDecorations(page)).length;

/** Where line `n` (0-based) of `markdown` starts. */
const lineStart = (markdown: string, n: number) =>
  markdown.split("\n").slice(0, n).join("\n").length + (n ? 1 : 0);

test("bench/corpus/02-gfm-table.md: each table off the selection is drawn with its cells' text and alignment; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, CORPUS);
  // The caret is at the start, on the heading.
  const tables = await drawnTables(page);
  expect(tables).toHaveLength(3);
  // Header cells, then body cells, aligned by the delimiter row.
  const aligned = (tag: string, texts: string[]) =>
    texts.map((text, i) => ({ tag, text, align: ["left", "center", "right"][i] }));
  expect(tables[0]).toEqual([
    aligned("th", ["Left", "Centre", "Right"]),
    aligned("td", ["a", "b", "c"]),
    aligned("td", ["d", "e", "f"]),
  ]);
  // An escaped pipe, also in code; bold and italic, without their marks.
  // No alignment is left.
  expect(tables[1].map((row) => row.map((c) => c.text))).toEqual([
    ["Pipe", "Code"],
    ["a | b", "x | y"],
    ["bold", "italic"],
  ]);
  expect(tables[1].flat().map((c) => c.align)).toEqual(Array(6).fill("left"));
  // Empty cells, and uneven padding.
  expect(tables[2].map((row) => row.map((c) => c.text))).toEqual([
    ["One", "Two"],
    ["1", ""],
    ["", "2"],
  ]);
  // The cells' formatting: the faces, inline code's background, and the
  // header row's weight.
  const second = page.locator(TABLE).nth(1);
  const style = (selector: string, text: string, property: string) =>
    second
      .locator(selector, { hasText: text })
      .last()
      .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
  expect(await style("td span", "bold", "font-weight")).toBe("700");
  expect(await style("td span", "italic", "font-style")).toBe("italic");
  expect(await style(".cm-lp-code", "x | y", "background-color")).toBe(
    "rgba(0, 0, 0, 0.04)",
  );
  expect(await style("th", "Pipe", "font-weight")).toBe("600");
  // The tables' lines aren't drawn as lines.
  expect((await texts(page)).filter((t) => t.includes("|"))).toEqual([]);
  expect(await getMarkdown(page)).toBe(CORPUS);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a cell draws a link, a reference link whose label is defined, an image, and struck text as live preview does elsewhere; rendered() waits for the image", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc =
    "Intro\n\n| Link | Reference | Undefined | Image | Struck |\n| --- | --- | --- | --- | --- |\n" +
    "| [a](http://example.com/) | [b][r] | [c][none] | ![pattern](assets/feature-image.png) | ~~d~~ |\n\n" +
    "[r]: http://example.com/r\n";
  // As bench/feature.md, so the image loads from the dev server (e2e/
  // harness.ts, mountAt).
  await page.evaluate(async (md) => {
    window.harness.mountAt(md, "bench/feature.md");
    await window.harness.rendered();
  }, doc);
  expect(await cellTexts(page, 0)).toEqual([
    ["Link", "Reference", "Undefined", "Image", "Struck"],
    ["a", "b", "[c][none]", "", "d"],
  ]);
  const cell = (n: number) => page.locator(TABLE).locator("td").nth(n);
  expect(await cell(0).locator(".cm-lp-link").textContent()).toBe("a");
  expect(await cell(1).locator(".cm-lp-link").textContent()).toBe("b");
  expect(await cell(2).locator(".cm-lp-link").count()).toBe(0);
  // Loaded by the time rendered() resolved.
  expect(
    await cell(3)
      .locator(".cm-lp-image img")
      .evaluate((img: HTMLImageElement) => [img.complete, img.naturalWidth, img.alt]),
  ).toEqual([true, 120, "pattern"]);
  expect(
    await cell(4)
      .locator(".cm-lp-struck")
      .evaluate((el) => getComputedStyle(el).textDecorationLine),
  ).toBe("line-through");
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a table is its markdown while a selection range touches any of its lines, with live preview's rules on those lines", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, CORPUS);
  const lines = CORPUS.split("\n");
  // The second table: lines 9 to 12.
  const shown = [
    "| Pipe        | Code         |",
    "| ----------- | ------------ |",
    "| a \\| b      | x \\| y     |",
    "| bold    | italic     |",
  ];
  for (let n = 9; n <= 12; n++) {
    await select(page, lineStart(CORPUS, n) + 2);
    expect(await page.locator(TABLE).count()).toBe(2);
    const drawn = await texts(page);
    const at = drawn.indexOf("A table whose cells need escaping:") + 2;
    // The line being edited shows its syntax; the others hide it.
    expect(drawn.slice(at, at + 4)).toEqual(
      shown.map((line, i) => (i === n - 9 ? lines[n] : line)),
    );
  }
  // A range from the paragraph above into the table, and one ending at
  // the very start of its first line (index.ts's rule).
  for (const [anchor, head] of [
    [lineStart(CORPUS, 7) + 3, lineStart(CORPUS, 10) + 3],
    [lineStart(CORPUS, 7), lineStart(CORPUS, 9)],
  ]) {
    await select(page, anchor, head);
    expect(await page.locator(TABLE).count()).toBe(2);
    expect(await texts(page)).toContain(lines[11].replace("`x \\| y`", "x \\| y"));
  }
  // Off the table again, it is drawn again.
  await select(page, 0);
  expect(await page.locator(TABLE).count()).toBe(3);
  expect(await getMarkdown(page)).toBe(CORPUS);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("clicking a drawn table puts the caret at the start of the clicked cell's text, or of the table if not on a cell", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const cases: { table: number; cell: string; row: number; col: number; at: number }[] = [
    // A body cell, a header cell, an empty cell (after its pipe and one
    // space) and a cell with code.
    { table: 0, cell: "e", row: 2, col: 1, at: CORPUS.indexOf("e    |     f") },
    { table: 0, cell: "Right", row: 0, col: 2, at: CORPUS.indexOf("Right") },
    { table: 2, cell: "", row: 1, col: 1, at: CORPUS.indexOf("| 1 | |") + 6 },
    { table: 1, cell: "x | y", row: 1, col: 1, at: CORPUS.indexOf("`x \\| y`") },
  ];
  for (const c of cases) {
    await mount(page, CORPUS);
    await page
      .locator(TABLE)
      .nth(c.table)
      .locator("tr")
      .nth(c.row)
      .locator("th, td")
      .nth(c.col)
      .click();
    await rendered(page);
    expect(await selection(page), c.cell).toEqual({ anchor: c.at, head: c.at, focus: true });
    // That table is now its markdown.
    expect(await page.locator(TABLE).count(), c.cell).toBe(2);
  }
  // A cell whose text starts with a combining mark, which belongs to the
  // space before it: the start of that character, the space.
  const combining = "Intro\n\n| \u0301x | b |\n| - | - |\n| 1 | 2 |\n\nOutro\n";
  await mount(page, combining);
  await page.locator(TABLE).locator("th").first().click();
  await rendered(page);
  const space = combining.indexOf(" \u0301x");
  expect(await selection(page)).toEqual({ anchor: space, head: space, focus: true });
  expect(await getMarkdown(page)).toBe(combining);
  // On the table's padding, outside every cell.
  await mount(page, CORPUS);
  const box = (await page.locator(TABLE).first().boundingBox())!;
  await page.mouse.click(box.x + 2, box.y + 2);
  await rendered(page);
  const start = CORPUS.indexOf("| Left");
  expect(await selection(page)).toEqual({ anchor: start, head: start, focus: true });
  expect(await getMarkdown(page)).toBe(CORPUS);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

const ARROWS = "Intro text\n| a | b |\n| - | - |\n| 1 | 2 |\n\nOutro\n";

/**
 * Draw the editor's text in a monospace font: for the tests that count a
 * caret's place in characters, where vertical motion keeps its place in px
 * (tables.ts, aim()). In the text's own font a character's width depends on
 * the character, so a column above isn't the same column below; what they
 * check, that the caret goes between whole characters and as near the place
 * on screen as one is, is the same in any font. The font is the theme's
 * property (src/themes.css).
 */
const monospace = (page: Page) =>
  page.evaluate(() => document.documentElement.style.setProperty("--anothermd-font", "monospace"));

test("ArrowDown from the line above and ArrowUp from the line below enter a drawn table, go on through its lines and out", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await monospace(page);
  await mount(page, ARROWS);
  const lines = ARROWS.split("\n");
  const head = async () => (await selection(page)).head;
  const drawn = () => page.locator(TABLE).count();
  // From column 3 of the paragraph straight above it (a table can follow
  // a paragraph line): its first line, column 3.
  await select(page, 3);
  expect(await drawn()).toBe(1);
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(ARROWS, 1) + 3);
  expect(await drawn()).toBe(0);
  expect((await texts(page)).slice(1, 4)).toEqual(lines.slice(1, 4));
  // On through it, out, and on.
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(ARROWS, 2) + 3);
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(ARROWS, 3) + 3);
  expect(await drawn()).toBe(0);
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(ARROWS, 4));
  expect(await drawn()).toBe(1);
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(ARROWS, 5) + 3);
  // Back up: the blank line, then into the table's last line, in the
  // column vertical motion has kept aiming for since the first press.
  await press(page, "ArrowUp");
  expect(await head()).toBe(lineStart(ARROWS, 4));
  await press(page, "ArrowUp");
  expect(await head()).toBe(lineStart(ARROWS, 3) + 3);
  expect(await drawn()).toBe(0);
  await press(page, "ArrowUp");
  await press(page, "ArrowUp");
  await press(page, "ArrowUp");
  expect(await head()).toBe(3);
  expect(await drawn()).toBe(1);
  // With Shift, the selection extends into it.
  await select(page, 3);
  await press(page, "Shift+ArrowDown");
  expect(await selection(page)).toMatchObject({ anchor: 3, head: lineStart(ARROWS, 1) + 3 });
  expect(await drawn()).toBe(0);
  // ArrowRight from the end of the line above, and ArrowLeft from the
  // start of the line below.
  await select(page, lineStart(ARROWS, 1) - 1);
  await press(page, "ArrowRight");
  expect(await head()).toBe(lineStart(ARROWS, 1));
  expect(await drawn()).toBe(0);
  await select(page, lineStart(ARROWS, 4));
  expect(await drawn()).toBe(1);
  await press(page, "ArrowLeft");
  expect(await head()).toBe(lineStart(ARROWS, 4) - 1);
  expect(await drawn()).toBe(0);
  expect(await getMarkdown(page)).toBe(ARROWS);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a table at the start or end of the document is entered from the line below or above", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const table = "| a | b |\n| - | - |\n| 1 | 2 |";
  // At the end: ArrowDown from the line above.
  const last = `Intro\n\n${table}`;
  await mount(page, last);
  await press(page, "ArrowDown");
  expect((await selection(page)).head).toBe(lineStart(last, 1));
  expect(await page.locator(TABLE).count()).toBe(1);
  await press(page, "ArrowDown");
  expect((await selection(page)).head).toBe(lineStart(last, 2));
  expect(await page.locator(TABLE).count()).toBe(0);
  // At the start: ArrowUp from the line below.
  const first = `${table}\n\nOutro`;
  await mount(page, first);
  await select(page, lineStart(first, 4));
  expect(await page.locator(TABLE).count()).toBe(1);
  await press(page, "ArrowUp");
  expect((await selection(page)).head).toBe(lineStart(first, 3));
  await press(page, "ArrowUp");
  expect((await selection(page)).head).toBe(lineStart(first, 2));
  expect(await page.locator(TABLE).count()).toBe(0);
  expect(await getMarkdown(page)).toBe(first);
  expect(errors).toEqual([]);
});

// In WebKit, ArrowDown from column 3 of the line above a drawn table whose
// first cell was an emoji once put the caret between the emoji's two UTF-16
// code units, and Enter, Delete or Backspace there split it, leaving half
// of it on its own. The caret now goes between two characters as CodeMirror
// counts them (grapheme clusters): the boundary nearest the column on
// screen, with each character as wide as it is drawn
// (livePreviewTableColumn.spec.ts).

/** Whether `text` has half of a UTF-16 surrogate pair on its own. */
const loneSurrogate = (text: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

/** Where in `text` its grapheme clusters (user-perceived characters) start, and its end. */
const clusterStarts = (text: string) => [
  ...[...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].map((s) => s.index),
  text.length,
];

// A line straight after a table is one of its rows, as GFM has it, so the
// line below is after a blank line, which vertical motion goes through
// with its goal column kept.
const EMOJI = "above\n| 😀 | B |\n| - | - |\n| 😀 | d |\n\nbelow\n";

test("Enter, Delete or Backspace after ArrowDown or ArrowUp into a drawn table never splits a character", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await monospace(page);
  // From column 4 above or below, the caret goes after the emoji, which
  // is drawn about two columns wide (column 3 is near its middle): `|`,
  // the space and the emoji are 4 UTF-16 code units. Enter drops the
  // space after the caret (CodeMirror's insertNewlineAndIndent).
  const down = { keys: ["ArrowDown"], from: 4, line: 1 };
  const up = { keys: ["ArrowUp", "ArrowUp"], from: lineStart(EMOJI, 5) + 4, line: 3 };
  const cases = [
    { ...down, key: "Enter", row: "| 😀\n| B |" },
    { ...down, key: "Delete", row: "| 😀| B |" },
    { ...down, key: "Backspace", row: "|  | B |" },
    { ...up, key: "Enter", row: "| 😀\n| d |" },
    { ...up, key: "Delete", row: "| 😀| d |" },
    { ...up, key: "Backspace", row: "|  | d |" },
  ];
  for (const c of cases) {
    const name = `${c.keys.join(", ")}, then ${c.key}`;
    await mount(page, EMOJI);
    await select(page, c.from);
    expect(await page.locator(TABLE).count(), name).toBe(1);
    for (const key of c.keys) await press(page, key);
    const at = lineStart(EMOJI, c.line) + 4;
    expect(await selection(page), name).toEqual({ anchor: at, head: at, focus: true });
    expect(await page.locator(TABLE).count(), name).toBe(0);
    await press(page, c.key);
    const markdown = await getMarkdown(page);
    expect(loneSurrogate(markdown), name).toBe(false);
    const lines = EMOJI.split("\n");
    lines[c.line] = c.row;
    expect(markdown, name).toBe(lines.join("\n"));
  }
  expect(errors).toEqual([]);
});

test("ArrowDown and ArrowUp into a drawn table, with or without Shift, put the caret between characters from every column", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // An emoji (a surrogate pair), a family (emoji joined by U+200D), a
  // flag (two regional indicators), an e with a combining acute accent
  // (U+0301) and a CJK character, which is drawn two columns wide.
  const row = "| 😀 | 👩\u200d👩\u200d👧 | 🇳🇿 | e\u0301 | 漢 |";
  const plain = "x".repeat(32);
  const doc = `${plain}\n${row}\n| - | - | - | - | - |\n${row}\n\n${plain}\n`;
  const first = lineStart(doc, 1);
  const last = lineStart(doc, 3);
  const below = lineStart(doc, 5);
  const starts = clusterStarts(row);
  await mount(page, doc);
  for (let column = 0; column <= plain.length; column++) {
    for (const [keys, from, line] of [
      [["ArrowDown"], column, first],
      [["Shift+ArrowDown"], column, first],
      [["ArrowUp", "ArrowUp"], below + column, last],
      [["Shift+ArrowUp", "Shift+ArrowUp"], below + column, last],
    ] as const) {
      const name = `${keys.join(", ")} from column ${column}`;
      await select(page, from);
      expect(await page.locator(TABLE).count(), name).toBe(1);
      for (const key of keys) await press(page, key);
      const { anchor, head } = await selection(page);
      expect(anchor, name).toBe(keys[0].startsWith("Shift") ? from : head);
      expect(head - line, name).toBeGreaterThanOrEqual(0);
      expect(starts, `${name}: ${head - line}`).toContain(head - line);
      expect(await page.locator(TABLE).count(), name).toBe(0);
    }
  }
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("typing in a table edits its markdown, and the table is drawn with the edit once the caret leaves", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, ARROWS);
  await page.locator(TABLE).locator("td", { hasText: "2" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" **x** |");
  await rendered(page);
  const edited = ARROWS.replace("| 1 | 2 |", "| 1 | 2 | **x** |");
  expect(await getMarkdown(page)).toBe(edited);
  expect(await page.locator(TABLE).count()).toBe(0);
  await press(page, "ArrowDown");
  // The extra cell is left out, as GFM renders it.
  expect(await cellTexts(page, 0)).toEqual([
    ["a", "b"],
    ["1", "2"],
  ]);
  expect(await changes(page)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

// A drawn cell's reference follows its definition, without the table being
// entered.

/** The text of drawn table 0's first body cell, and whether it is a link. */
const firstCell = (page: Page) =>
  page
    .locator(TABLE)
    .first()
    .locator("td")
    .first()
    .evaluate((td) => [td.textContent, td.querySelector(".cm-lp-link") !== null]);

/** Dispatch `changes` through the view, leaving the caret where it is. */
async function edit(page: Page, changes: { from: number; to?: number; insert?: string }) {
  await page.evaluate(async (c) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: c });
    await window.harness.rendered();
  }, changes);
}

test("a drawn cell's reference link is drawn again when its definition is removed, added or edited elsewhere", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const definition = "[r]: /foo\n";
  const doc = `Intro\n\n| A | B |\n| - | - |\n| [a][r] | x |\n\n${definition}`;
  await mount(page, doc);
  expect(await firstCell(page)).toEqual(["a", true]);
  const at = doc.indexOf(definition);
  // Removed: the cell shows its brackets, with the caret still in the
  // intro, so the table was never entered.
  await edit(page, { from: at, to: at + definition.length });
  expect(await firstCell(page)).toEqual(["[a][r]", false]);
  // Added back.
  await edit(page, { from: at, insert: definition });
  expect(await firstCell(page)).toEqual(["a", true]);
  // Its label edited to another.
  await edit(page, { from: at + 1, to: at + 2, insert: "s" });
  expect(await firstCell(page)).toEqual(["[a][r]", false]);
  expect(await page.locator(TABLE).count()).toBe(1);
  expect(await getMarkdown(page)).toBe(doc.replace("[r]: /foo", "[s]: /foo"));
  expect(errors).toEqual([]);
});

test("a drawn cell's reference image is drawn again when its definition's destination changes", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc =
    "Intro\n\n| Image |\n| - |\n| ![pattern][p] |\n\n[p]: assets/feature-image.png\n";
  // As bench/feature.md, so the image loads from the dev server.
  await page.evaluate(async (md) => {
    window.harness.mountAt(md, "bench/feature.md");
    await window.harness.rendered();
  }, doc);
  const image = page.locator(TABLE).locator("td .cm-lp-image");
  expect(
    await image.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth),
  ).toBe(120);
  const at = doc.indexOf("feature-image.png");
  await edit(page, { from: at, to: at + "feature-image".length, insert: "missing" });
  // rendered() waited for it to fail: drawn broken, as its alt text.
  expect(
    await image.evaluate((el: Element) => [el.className, el.textContent]),
  ).toEqual([
    "cm-lp-image cm-lp-image-broken",
    "pattern",
  ]);
  expect(errors).toEqual([]);
});

/** `n` characters of paragraphs. */
const filler = (n: number) => "Filler paragraph text.\n\n".repeat(Math.ceil(n / 24));

test("a drawn cell's reference becomes a link once the parse reaches its definition, and rendered() waits for that as far as CodeMirror parses by itself", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const table = "Intro\n\n| A | B |\n| - | - |\n| [a][r] | x |\n\n";
  // Past what CodeMirror parses by itself (codemirror.ts, "What
  // rendered() waits for"): the reference shows as typed until parseAll().
  const far = `${table}${filler(250_000)}[r]: /foo\n`;
  await mount(page, far);
  expect(await firstCell(page)).toEqual(["[a][r]", false]);
  await parseAll(page);
  expect(await firstCell(page)).toEqual(["a", true]);
  // Past the first parse but within what CodeMirror parses by itself:
  // drawn as a link by the time rendered() resolves.
  const near = `${table}${filler(20_000)}[r]: /foo\n`;
  await mount(page, near);
  expect(await firstCell(page)).toEqual(["a", true]);
  expect(await page.locator(TABLE).count()).toBe(1);
  expect(await getMarkdown(page)).toBe(near);
  expect(errors).toEqual([]);
});

// Tables in blockquotes and list items.
const QUOTED = "Intro\n\n> | a | b |\n> | :- | -: |\n> | **1** | 2 |\n\nOutro\n";
const IN_ITEM = "Intro\n\n- item\n\n  | a | b |\n  | :- | -: |\n  | **1** | 2 |\n\nOutro\n";
const ON_MARKER = "Intro\n\n- | a | b |\n  | :- | -: |\n  | **1** | 2 |\n\nOutro\n";
const QUOTED_ITEM = "Intro\n\n> 1. | a | b |\n>    | :- | -: |\n>    | **1** | 2 |\n\nOutro\n";

test("a table in a blockquote or a list item is drawn inside it, after what live preview draws before it on its first line; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // What is before the table is measured in characters.
  await monospace(page);
  const cases = [
    // What is drawn before the table on its line, in characters, and the
    // line's quote class.
    { doc: QUOTED, before: "", chars: 0, quote: true },
    { doc: IN_ITEM, before: "  ", chars: 2, quote: false },
    { doc: ON_MARKER, before: "• ", chars: 2, quote: false },
    { doc: QUOTED_ITEM, before: "1. ", chars: 3, quote: true },
  ];
  for (const c of cases) {
    await mount(page, c.doc);
    const tables = await drawnTables(page);
    expect(tables, c.doc).toEqual([
      [
        [
          { tag: "th", text: "a", align: "left" },
          { tag: "th", text: "b", align: "right" },
        ],
        [
          { tag: "td", text: "1", align: "left" },
          { tag: "td", text: "2", align: "right" },
        ],
      ],
    ]);
    const line = await page
      .locator(LINE)
      .filter({ has: page.locator(".cm-lp-table") })
      .evaluate((el) => {
        const table = el.querySelector(".cm-lp-table")!;
        const text = el.textContent ?? "";
        const style = getComputedStyle(el);
        const lineBox = el.getBoundingClientRect();
        const tableBox = table.getBoundingClientRect();
        return {
          before: text.slice(0, text.length - (table.textContent ?? "").length),
          quote: el.classList.contains("cm-lp-quote-1"),
          rule: style.backgroundImage.startsWith("linear-gradient"),
          // From the line's left edge to the table's, past its padding.
          offset: tableBox.left - lineBox.left - parseFloat(style.paddingLeft),
          // The line, and so a quote's rule, as tall as the table.
          tall: lineBox.height >= tableBox.height,
        };
      });
    const charWidth = await page.evaluate(
      async () => (await window.harness.codeMirror()).view.defaultCharacterWidth,
    );
    expect(line, c.doc).toMatchObject({
      before: c.before,
      quote: c.quote,
      rule: c.quote,
      tall: true,
    });
    expect(Math.abs(line.offset - c.chars * charWidth), c.doc).toBeLessThan(2);
    // The bold face in a cell.
    expect(
      await page
        .locator(TABLE)
        .locator(".cm-lp-strong")
        .evaluate((el) => [el.textContent, getComputedStyle(el).fontWeight]),
    ).toEqual(["1", "700"]);
    // Its lines aren't drawn as lines.
    expect((await texts(page)).filter((t) => t.includes("|")), c.doc).toEqual([]);
    expect(await getMarkdown(page)).toBe(c.doc);
    expect(await changes(page)).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("a table in a container is its markdown while a selection range touches any of its lines, its markers shown as live preview shows them", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const [doc, shown] of [
    [QUOTED, ["| a | b |", "| :- | -: |", "| 1 | 2 |"]],
    [IN_ITEM, ["  | a | b |", "  | :- | -: |", "  | 1 | 2 |"]],
    [QUOTED_ITEM, ["1. | a | b |", "   | :- | -: |", "   | 1 | 2 |"]],
  ] as const) {
    await mount(page, doc);
    const lines = doc.split("\n");
    const first = lines.findIndex((l) => l.includes("| a |"));
    for (let n = first; n < first + 3; n++) {
      await select(page, lineStart(doc, n) + lines[n].indexOf("|") + 1);
      expect(await page.locator(TABLE).count(), doc).toBe(0);
      const drawn = await texts(page);
      // The line being edited shows its syntax; the others hide it.
      expect(drawn.slice(first, first + 3), doc).toEqual(
        shown.map((line, i) => (i === n - first ? lines[n] : line)),
      );
    }
    await select(page, 0);
    expect(await page.locator(TABLE).count(), doc).toBe(1);
    expect(await getMarkdown(page)).toBe(doc);
  }
  expect(errors).toEqual([]);
});

test("a click puts the caret in the clicked cell of a table in a container, and ArrowDown and ArrowUp enter it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await monospace(page);
  // A cell on a later line, whose position counts the `>`s and
  // indentation before it.
  for (const doc of [QUOTED, IN_ITEM, ON_MARKER, QUOTED_ITEM]) {
    await mount(page, doc);
    await page.locator(TABLE).locator("td").nth(1).click();
    await rendered(page);
    const at = doc.indexOf("2 |");
    expect(await selection(page), doc).toEqual({ anchor: at, head: at, focus: true });
    expect(await page.locator(TABLE).count(), doc).toBe(0);
    // Off a cell: the start of the table's text on its first line.
    await mount(page, doc);
    const box = (await page.locator(TABLE).boundingBox())!;
    await page.mouse.click(box.x + box.width - 1, box.y + 1);
    await rendered(page);
    const start = doc.indexOf("| a");
    expect(await selection(page), doc).toEqual({ anchor: start, head: start, focus: true });
  }
  // The arrow keys, with a quoted line straight above and below.
  const doc = "Intro\n\n> quote\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n>\n> after\n";
  await mount(page, doc);
  const head = async () => (await selection(page)).head;
  /** The line (0-based) the caret is on. */
  const line = async () => doc.slice(0, await head()).split("\n").length - 1;
  const drawn = () => page.locator(TABLE).count();
  await select(page, lineStart(doc, 2) + 4);
  expect(await drawn()).toBe(1);
  await press(page, "ArrowDown");
  expect(await head()).toBe(lineStart(doc, 3) + 4);
  expect(await drawn()).toBe(0);
  // On through it, in the column on screen: the `>` of a line not being
  // edited is hidden, as on any quoted line (blocks.ts).
  await press(page, "ArrowDown");
  expect(await line()).toBe(4);
  await press(page, "ArrowDown");
  expect(await line()).toBe(5);
  expect(await drawn()).toBe(0);
  // Out, onto the `>` line, and back up into the last line.
  await press(page, "ArrowDown");
  expect(await line()).toBe(6);
  expect(await drawn()).toBe(1);
  await press(page, "ArrowUp");
  expect(await head()).toBe(lineStart(doc, 5) + 4);
  expect(await drawn()).toBe(0);
  // From the line below the `>` line: the `>` line, then the table.
  await select(page, lineStart(doc, 7) + 4);
  expect(await drawn()).toBe(1);
  await press(page, "ArrowUp");
  await press(page, "ArrowUp");
  expect(await head()).toBe(lineStart(doc, 5) + 4);
  expect(await drawn()).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("after edits in and around tables in containers, the tables drawn are those a fresh state draws", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const block = (i: number) =>
    [
      `| t${i} | x |\n| - | - |\n| c | y |\n`,
      `> | q${i} | x |\n> | - | - |\n> | c | y |\n`,
      `- item ${i}\n\n  | l${i} | x |\n  | - | - |\n  | c | y |\n`,
      `- | m${i} | x |\n  | - | - |\n- next\n`,
      `> - quoted item ${i}\n>\n>   | n${i} | x |\n>   | - | - |\n`,
      `Paragraph ${i} with [a][r] in it.\n`,
    ][i % 6];
  const doc = `Intro\n\n${Array.from({ length: 60 }, (_, i) => block(i)).join("\n")}\n[r]: /r\n`;
  await mount(page, doc);
  // Rounds of 10 edits from that text, in a fixed random sequence, after
  // the intro's line, so the caret at the start stays off every table:
  // insertions and deletions, one or two in a transaction (two give scan()
  // two regions). After each round, the tables drawn are compared with
  // those of a fresh state of the same text.
  const result = await page.evaluate(async (base) => {
    const { view, EditorView } = await window.harness.codeMirror();
    const tables = () => {
      const found: string[] = [];
      for (const source of view.state.facet(EditorView.decorations)) {
        if (typeof source === "function") continue;
        for (const range = source.iter(); range.value; range.next()) {
          const spec = range.value.spec as {
            block?: boolean;
            widget?: { markdown?: string; offsets?: number[] };
          };
          if (spec.widget?.markdown !== undefined)
            found.push(
              JSON.stringify([range.from, range.to, !!spec.block, spec.widget.markdown, spec.widget.offsets]),
            );
        }
      }
      return found;
    };
    let seed = 30;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const inserts = ["> ", "- ", "  ", "|", " | z", "\n", "\n\n", "```\ncode\n```\n", "1. ", "word",
      "| a | b |\n| - | - |\n| 1 | 2 |\n", "> | q | r |\n> | - | - |\n", "[r]: /s\n"];
    /** A random insertion or deletion in [from, to). */
    const change = (from: number, to: number) => {
      const at = from + random(Math.max(1, to - from));
      return random(3) === 0
        ? { from: at, to: Math.min(to, at + 1 + random(12)) }
        : { from: at, insert: inserts[random(inserts.length)] };
    };
    const mismatches: { round: number; incremental: string[]; fresh: string[] }[] = [];
    let compared = 0;
    let inContainers = 0;
    for (let round = 0; round < 40; round++) {
      await window.harness.setMarkdown(base);
      await window.harness.parseAll();
      for (let i = 0; i < 10; i++) {
        const { length } = view.state.doc;
        if (random(4) === 0) {
          const middle = 6 + random(Math.max(1, length - 6));
          view.dispatch({ changes: [change(6, middle), change(middle, length)] });
        } else view.dispatch({ changes: change(6, length) });
        if (random(4) === 0) await window.harness.parseAll();
      }
      await window.harness.parseAll();
      const incremental = tables();
      await window.harness.setMarkdown(view.state.doc.toString());
      await window.harness.parseAll();
      const fresh = tables();
      compared += fresh.length;
      inContainers += fresh.filter((t) => (JSON.parse(t) as unknown[])[2] === false).length;
      if (JSON.stringify(incremental) !== JSON.stringify(fresh))
        mismatches.push({ round, incremental, fresh });
    }
    return { mismatches, compared, inContainers };
  }, doc);
  expect(result.mismatches).toEqual([]);
  // It compared tables, some of them in containers.
  expect(result.compared).toBeGreaterThan(1_000);
  expect(result.inContainers).toBeGreaterThan(500);
  expect(errors).toEqual([]);
});

test("one transaction that makes tables in two items of one list draws both", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // Each item has a header row and no delimiter row, so no table yet.
  const items = Array.from({ length: 20 }, (_, i) => `- Item ${i}.\n\n  | h${i} | x |\n`);
  const doc = `Intro\n\n${items.join("\n")}`;
  await mount(page, doc);
  await parseAll(page);
  expect(await tablesInState(page)).toBe(0);
  // A delimiter row in items 3 and 15: scan() goes into the list for the
  // first, and must go into it again for the second.
  const after = (i: number) => doc.indexOf(`| h${i} | x |\n`) + `| h${i} | x |\n`.length;
  await page.evaluate(
    async (at) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: at.map((from) => ({ from, insert: "  | - | - |\n" })) });
      await window.harness.parseAll();
      await window.harness.rendered();
    },
    [after(3), after(15)],
  );
  const incremental = await tableDecorations(page);
  expect(incremental.map((t) => t[3])).toEqual(["| h3 | x |\n| - | - |", "| h15 | x |\n| - | - |"]);
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    await window.harness.setMarkdown(view.state.doc.toString());
    await window.harness.parseAll();
  });
  expect(await tableDecorations(page)).toEqual(incremental);
  expect(errors).toEqual([]);
});

/** `n` tables, each with a paragraph after it. */
const manyTables = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `| h${i} | x |\n| --- | :-: |\n| c${i} | y |\n\nParagraph ${i}.\n`,
  ).join("\n");

test("an opening fence above tables makes them code, and removing it draws them again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = `Intro\n\n${manyTables(200)}`;
  await mount(page, doc);
  await parseAll(page);
  expect(await tablesInState(page)).toBe(200);
  // Through the view, with the caret left at the start: an unclosed fence
  // after the intro makes the rest of the document a code block.
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: 7, insert: "```\n" } });
  });
  await parseAll(page);
  expect(await tablesInState(page)).toBe(0);
  expect(await page.locator(TABLE).count()).toBe(0);
  expect((await texts(page))[3]).toBe("| h0 | x |");
  // A closing fence after the first 50 tables: the rest are tables again.
  const fifty = 7 + 4 + manyTables(50).length;
  await page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: at, insert: "```\n" } });
  }, fifty);
  await parseAll(page);
  expect(await tablesInState(page)).toBe(150);
  // Without either fence, all of them.
  await page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: [{ from: 7, to: 11 }, { from: at, to: at + 4 }] });
  }, fifty);
  await parseAll(page);
  expect(await tablesInState(page)).toBe(200);
  expect(await cellTexts(page, 0)).toEqual([
    ["h0", "x"],
    ["c0", "y"],
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a table the parser hasn't reached is text until it does", async ({ page }) => {
  const errors = await openHarness(page);
  // About 900,000 characters: past what CodeMirror parses by itself
  // (codemirror.ts, "What rendered() waits for"). The caret is in the
  // intro, so no table is its markdown.
  const doc = `Intro\n\n${manyTables(20_000)}`;
  await mount(page, doc);
  const before = await tablesInState(page);
  expect(before).toBeGreaterThan(0);
  expect(before).toBeLessThan(20_000);
  await parseAll(page);
  expect(await tablesInState(page)).toBe(20_000);
  expect(errors).toEqual([]);
});

/**
 * Calls of WeakSet's `has` while `text` is inserted at `at`: tables.ts's
 * scan makes one per node it visits. And `parsed`: whether CodeMirror
 * finished the edit's parse in the transaction.
 *
 * CodeMirror stops an edit's parse once it has taken 20 ms, by `Date.now()`
 * (@codemirror/language, Work.Apply and ParseContext.work). The scan then
 * sees a tree that ends partway, and the rest of it only at a later update,
 * so what an edit visits would depend on how busy the machine is. The clock
 * stands still while the edit is dispatched, so the parse always finishes
 * there, as it does on a machine with nothing else to do, and the count is
 * the same however long it took.
 */
const visitsForEdit = (page: Page, at: number, text: string) =>
  page.evaluate(
    async ({ at, text }) => {
      const { view, syntaxTreeAvailable } = await window.harness.codeMirror();
      // Called with its `this` below, and put back after the edit.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const original = WeakSet.prototype.has;
      let calls = 0;
      WeakSet.prototype.has = function (this: WeakSet<WeakKey>, value: WeakKey) {
        calls += 1;
        return original.call(this, value);
      };
      // Put back after the edit too.
      const clock = Date.now;
      const now = clock();
      Date.now = () => now;
      try {
        view.dispatch({ changes: { from: at, insert: text } });
      } finally {
        Date.now = clock;
        WeakSet.prototype.has = original;
      }
      return { calls, parsed: syntaxTreeAvailable(view.state, view.state.doc.length) };
    },
    { at, text },
  );

// The 5 MB benchmark file has 1,003 tables. An edit must not go over all of
// them, nor over the whole document's blocks (tables.ts, Speed): with the
// tables at the top level, each in a blockquote, or each in an item of one
// list, which the parser rebuilds around an edit in one item while reusing
// the others.
const LAYOUTS: Record<string, (n: number) => string> = {
  "at the top level": manyTables,
  "each in a blockquote": (n) =>
    Array.from(
      { length: n },
      (_, i) => `> | h${i} | x |\n> | --- | :-: |\n> | c${i} | y |\n\nParagraph ${i}.\n`,
    ).join("\n"),
  "each in an item of one list": (n) =>
    Array.from(
      { length: n },
      (_, i) => `- Item ${i}.\n\n  | h${i} | x |\n  | --- | :-: |\n  | c${i} | y |\n`,
    ).join("\n"),
};

for (const [layout, tablesOf] of Object.entries(LAYOUTS))
  test(`an edit's work on tables doesn't grow with the number of tables in the document, ${layout}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const visits: Record<number, number[]> = {};
    for (const n of [100, 3_000]) {
      const doc = `Intro\n\n${tablesOf(n)}`;
      await mount(page, doc);
      await parseAll(page);
      expect(await tablesInState(page)).toBe(n);
      visits[n] = [];
      // In the intro, and in the first table's header cell, with the caret
      // elsewhere so the table stays drawn.
      const cell = doc.indexOf("h0") + 1;
      for (const [at, ch] of [[2, "a"], [3, "b"], [cell, "c"], [cell + 1, "d"]] as const)
        visits[n].push((await visitsForEdit(page, at, ch)).calls);
      await rendered(page);
      expect(await tablesInState(page)).toBe(n);
    }
    const detail = JSON.stringify(visits);
    expect(Math.max(...visits[3_000]), detail).toBeLessThanOrEqual(
      Math.max(...visits[100]) + 20,
    );
    expect(Math.max(...visits[3_000]), detail).toBeLessThan(200);
    expect(errors).toEqual([]);
  });

// The parser rebuilds a list just before an edit whole, every item as a new
// node; `scan` reads such a list's text for a `|` rather than going through
// its items (tables.ts, Speed). That rebuild is most of an edit's time with
// 3,000 items: view.dispatch() took 10 to 18 ms in Chromium (2026-11-09),
// and CodeMirror stops an edit's parse at 20 ms. On a busy machine it
// stopped some partway through the list, and the next update with a longer
// tree went through the items the stopped parse built, which `scan` hadn't
// seen: the parser's own work again (tables.ts, Speed), and not what this
// test measures. When that update was the next edit, it made 3,004 lookups.
// So each edit's parse is finished in its transaction, however long it
// takes (visitsForEdit), and every edit is counted. One whose parse stopped
// all the same fails the test: its count wouldn't be an edit's own.
test("an edit just after a long list doesn't go through the list's items", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const visits: Record<number, number[]> = {};
  for (const n of [100, 3_000]) {
    const items = Array.from({ length: n }, (_, i) => `- Item ${i}.`).join("\n");
    const doc = `Intro\n\n${items}\n\nAfter the list.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n`;
    await mount(page, doc);
    await parseAll(page);
    // The caret, and so the view, at the paragraph after the list, so that
    // CodeMirror parses each edit there at once.
    const at = doc.indexOf("After") + 2;
    await page.evaluate(async (at) => {
      const { view } = await window.harness.codeMirror();
      view.focus();
      view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
      await window.harness.rendered();
    }, at);
    visits[n] = [];
    for (let i = 0; i < 4; i++) {
      const { calls, parsed } = await visitsForEdit(page, at + i, "x");
      expect(parsed, `edit ${i} of ${n} items: its parse stopped`).toBe(true);
      visits[n].push(calls);
    }
    await rendered(page);
    expect(await tablesInState(page)).toBe(1);
  }
  const detail = JSON.stringify(visits);
  expect(Math.max(...visits[3_000]), detail).toBeLessThanOrEqual(
    Math.max(...visits[100]) + 20,
  );
  expect(Math.max(...visits[3_000]), detail).toBeLessThan(200);
  expect(errors).toEqual([]);
});
