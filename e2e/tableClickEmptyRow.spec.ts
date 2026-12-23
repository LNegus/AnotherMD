import { expect, type Page, test } from "@playwright/test";

// A click on a drawn empty cell of an empty row
// (src/editor/livePreview/tables.ts, and src/editor/tableEdit.ts, "A
// leading pipe for an empty row"). In a table written without a leading
// pipe, the row ` | `, which Tab at the table's end adds, is drawn with an
// empty cell in each column. Text typed after its pipe would make it
// ` | x`, which GFM reads as a leading pipe and one cell, in the first
// column. So a click on any of its cells but the first gives the row its
// leading pipe as the caret goes there, as Tab does, in one undo step:
// `|  | ¦`, and `x` typed there is in the second column. A row that has a
// leading pipe already, a row with text, a click on the first cell and a
// read-only document are as they were: the caret goes into the cell, and
// nothing changes.
// A document is written here with `¦` for the caret, and read back the
// same way. e2e/tableEmptyRow.spec.ts has Tab and Shift+Tab.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
const doc = (...lines: string[]) => lines.join("\n");

/** Mount `markdown`, with the caret at its start and the focus. */
async function start(page: Page, markdown: string) {
  await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    await window.harness.rendered();
  }, markdown);
}

/** The editor's document, with the caret marked. */
const shown = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    await window.harness.rendered();
    const { from, to } = view.state.selection.main;
    const text = view.state.doc.toString();
    return from === to
      ? `${text.slice(0, from)}¦${text.slice(from)}`
      : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
  });

/** How many undo steps there are. */
const steps = (page: Page) =>
  page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    return undoDepth(view.state);
  });

/** The column the caret is in, as the table editor reads it. */
const column = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const place = await window.harness.tablePlace(view.state.selection.main.head);
    return place && place.column;
  });

/** Click the drawn table's body row `row`, from 0, in column `cell`. */
async function clickCell(page: Page, row: number, cell: number) {
  await page.locator(".cm-lp-table tbody tr").nth(row).locator("td").nth(cell).click();
  return shown(page);
}

/**
 * The document's one table as it is drawn, with the caret out of it at
 * the document's start: each row's cells' text.
 */
const drawn = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 0 } });
    await window.harness.rendered();
    const tables = [...view.contentDOM.querySelectorAll(".cm-lp-table")];
    if (tables.length !== 1) return tables.length;
    return [...tables[0].querySelectorAll("tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent ?? ""),
    );
  });

/** The number of drawn tables. */
const tables = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    await window.harness.rendered();
    return view.contentDOM.querySelectorAll(".cm-lp-table").length;
  });

const TOP = ["Before.", "", "a | b", "--- | ---", "1 | 2"];
const END = ["", "After.", ""];

test("a click on the empty row's second cell, then x, is in the second column", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, " | ", ...END));
  expect(await tables(page)).toBe(1);
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, "|  | ¦", ...END));
  expect(await steps(page)).toBe(1);
  expect(await column(page)).toBe(1);
  await page.keyboard.type("x");
  expect(await shown(page)).toBe(doc(...TOP, "|  | x¦", ...END));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  // Undo: the typing, then the pipe.
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc(...TOP, "|  | ", ...END));
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc(...TOP, " | ", ...END));
  expect(await steps(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("one Ctrl+Z after the click gives back the row as it was, drawn again", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, " | ", ...END));
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, "|  | ¦", ...END));
  expect(await tables(page)).toBe(0);
  await page.keyboard.press("Control+z");
  // The caret goes back to where it was before the click, outside the
  // table, which is drawn again.
  expect(await shown(page)).toBe(doc("¦Before.", "", ...TOP.slice(2), " | ", ...END));
  expect(await steps(page)).toBe(0);
  expect(await tables(page)).toBe(1);
  expect(errors).toEqual([]);
});

test("the row Tab adds, clicked into once the caret has left it", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, ...END));
  // The caret into the last cell, and Tab: a new row, ` | `.
  await page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: at } });
  }, doc(...TOP).length);
  await page.keyboard.press("Tab");
  expect(await shown(page)).toBe(doc(...TOP, "¦ | ", ...END));
  // Elsewhere, so that the table is drawn, and back into the new row's
  // second cell.
  await page.locator(".cm-line", { hasText: "After." }).click();
  expect(await tables(page)).toBe(1);
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, "|  | ¦", ...END));
  await page.keyboard.type("x");
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  expect(errors).toEqual([]);
});

test("three columns: a click on the second or the third cell, each holding what is typed", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["Before.", "", "a | b | c", "--- | --- | ---", "1 | 2 | 3"];
  await start(page, doc(...top, " |  | ", ...END));
  expect(await clickCell(page, 1, 2)).toBe(doc(...top, "|  |  | ¦", ...END));
  expect(await steps(page)).toBe(1);
  expect(await column(page)).toBe(2);
  await page.keyboard.type("z");
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["", "", "z"],
  ]);
  await start(page, doc(...top, " |  | ", ...END));
  expect(await clickCell(page, 1, 1)).toBe(doc(...top, "|  | ¦ | ", ...END));
  expect(await column(page)).toBe(1);
  await page.keyboard.type("y");
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["", "y", ""],
  ]);
  expect(errors).toEqual([]);
});

test("in a quote, the pipe goes after the quote's mark", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["Before.", "", "> a | b", "> --- | ---", "> 1 | 2"];
  await start(page, doc(...top, ">  | ", ...END));
  expect(await clickCell(page, 1, 1)).toBe(doc(...top, "> |  | ¦", ...END));
  expect(await steps(page)).toBe(1);
  await page.keyboard.type("x");
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  expect(errors).toEqual([]);
});

test("unchanged: the first cell, a row with a leading pipe, a row with text, and a read-only document", async ({ page }) => {
  const errors = await openHarness(page);
  // The first cell: the caret after the pipe, as before, and `x` there is
  // in the first column.
  await start(page, doc(...TOP, " | ", ...END));
  expect(await clickCell(page, 1, 0)).toBe(doc(...TOP, " | ¦", ...END));
  expect(await steps(page)).toBe(0);
  await page.keyboard.type("x");
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["x", ""],
  ]);
  // A row with its leading pipe already.
  await start(page, doc(...TOP, "|  | ", ...END));
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, "|  | ¦", ...END));
  expect(await steps(page)).toBe(0);
  await page.keyboard.type("x");
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  // A row with text in its first cell: the second is after its pipe.
  await start(page, doc(...TOP, "3 | ", ...END));
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, "3 | ¦", ...END));
  expect(await steps(page)).toBe(0);
  // Read-only: the caret goes into the row, and nothing changes.
  await start(page, doc(...TOP, " | ", ...END));
  await page.evaluate(() => window.harness.setReadOnly(true));
  expect(await clickCell(page, 1, 1)).toBe(doc(...TOP, " | ¦", ...END));
  expect(await steps(page)).toBe(0);
  expect(errors).toEqual([]);
});
