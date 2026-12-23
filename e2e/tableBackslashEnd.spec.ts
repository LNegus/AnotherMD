import { expect, type Page, test } from "@playwright/test";

// A column operation after a cell that ends in a backslash
// (src/editor/tableEdit.ts, "A backslash at a cell's end"). In a table whose
// rows have no trailing pipe, an operation that writes a pipe after a cell
// ending in `\`, as `C:\Notes\` does, writes ` |`, and the parser reads
// the space as escaped, and the cell's: `C:\Notes\ `. The operation is
// made all the same, with nothing added to the cell the user wrote (no
// second backslash), and every cell's text where it was. One Ctrl+Z gives
// back the table. The same tables with a trailing pipe on every row, and a
// cell ending in an escaped pipe `\|`, are edited as before.
// Each case gives a document with `¦` where the operation is asked for,
// the operation, and the document it has to leave, exactly.
// e2e/tableRowsStay.spec.ts has the other rows a column operation writes.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
const doc = (...lines: string[]) => lines.join("\n");

/** A table, with text around it: the caret starts in the text before. */
const table = (...rows: string[]) =>
  doc("Before.", "", ...rows, "", "After the table.", "");

interface Case {
  /** The document, with `¦` in the row and the cell the operation names. */
  at: string;
  operation: string;
  /** The document after it. */
  gives: string;
}

/** Each case's operation, then Ctrl+Z. */
async function check(page: Page, cases: readonly Case[]) {
  const errors = await openHarness(page);
  for (const { at, operation, gives } of cases) {
    const text = at.replace("¦", "");
    const name = `${operation} at ${JSON.stringify(at)}`;
    const result = await page.evaluate(
      async ({ markdown, pos, operation }) => {
        window.harness.mount(markdown);
        await window.harness.rendered();
        const { view, undoDepth } = await window.harness.codeMirror();
        // Each drawn table's rows, as their cells' text, without a space
        // at a cell's end: a cell that ends in `\` and has a pipe written
        // after it reads with the space the backslash took in, drawn after
        // its text (src/editor/tableEdit.ts, "A backslash at a cell's
        // end").
        const drawn = () =>
          [...view.contentDOM.querySelectorAll(".cm-lp-table")].map((table) =>
            [...table.querySelectorAll("tr")].map((row) =>
              [...row.children].map((cell) => (cell.textContent ?? "").trimEnd()),
            ),
          );
        const place = await window.harness.tablePlace(pos);
        const before = drawn();
        const made = await window.harness.tableEdit(operation, pos);
        await window.harness.rendered();
        view.focus();
        const now = place && (await window.harness.tablePlace(place.from));
        return {
          place,
          before,
          made,
          after: drawn(),
          now: now && { from: now.from, rows: now.rows, columns: now.columns },
          text: await window.harness.getMarkdown(),
          steps: undoDepth(view.state),
        };
      },
      { markdown: text, pos: at.indexOf("¦"), operation },
    );
    const { place, before } = result;
    expect(place, name).not.toBeNull();
    if (!place) continue;
    expect(before.length, name).toBe(1);
    expect(result.made, name).toBe(true);
    expect(result.text, name).toBe(gives);
    expect(result.steps, name).toBe(1);
    // Still that table, drawn with every cell's text where it was: an
    // empty column where one was put in, and none where one was taken out.
    const inserted = operation.startsWith("insertColumn");
    const deleted = operation === "deleteColumn";
    const put = operation === "insertColumnLeft" ? place.column : place.column + 1;
    expect(result.now, name).toEqual({
      from: place.from,
      rows: place.rows,
      columns: place.columns + (inserted ? 1 : deleted ? -1 : 0),
    });
    const want = before[0].map((cells) => {
      // A row's cells as drawn: the header's number of them.
      if (inserted) return [...cells.slice(0, put), "", ...cells.slice(put)];
      if (deleted) return cells.filter((_, i) => i !== place.column);
      return cells;
    });
    expect(result.after, name).toEqual([want]);
    await page.keyboard.press("Control+z");
    const undone = await page.evaluate(async () => {
      const { view, undoDepth } = await window.harness.codeMirror();
      await window.harness.rendered();
      return {
        text: await window.harness.getMarkdown(),
        steps: undoDepth(view.state),
        tables: view.contentDOM.querySelectorAll(".cm-lp-table").length,
      };
    });
    expect(undone, name).toEqual({ text, steps: 0, tables: 1 });
  }
  expect(errors).toEqual([]);
}

// The reported table, with a leading pipe and without one.
const REPORTED: readonly Case[] = [
  {
    at: table("| Folder | Path¦", "| --- | ---", "| Notes | C:\\Notes\\", "| Temp | C:\\Temp"),
    operation: "insertColumnRight",
    gives: table(
      "| Folder | Path |  |",
      "| --- | --- | ---",
      "| Notes | C:\\Notes\\ |  |",
      "| Temp | C:\\Temp |  |",
    ),
  },
  {
    at: table("Folder | Path¦", "--- | ---", "Notes | C:\\Notes\\", "Temp | C:\\Temp"),
    operation: "insertColumnRight",
    gives: table("Folder | Path |  |", "--- | --- | ---", "Notes | C:\\Notes\\ |  |", "Temp | C:\\Temp |  |"),
  },
];

// A short row that ends in `\`: a column put in at its end, or past it.
const SHORT_ROW: readonly Case[] = [
  {
    at: table("a | b¦ | c", "--- | --- | ---", "x | C:\\Notes\\", "y | 2 | 3"),
    operation: "insertColumnRight",
    gives: table("a | b |  | c", "--- | --- | --- | ---", "x | C:\\Notes\\ |  |", "y | 2 |  | 3"),
  },
  {
    at: table("a | b | c¦", "--- | --- | ---", "x | C:\\Notes\\", "y | 2 | 3"),
    operation: "insertColumnLeft",
    gives: table("a | b |  | c", "--- | --- | --- | ---", "x | C:\\Notes\\ |  |", "y | 2 |  | 3"),
  },
  {
    at: table("a | b | c¦", "--- | --- | ---", "x | C:\\Notes\\", "y | 2 | 3"),
    operation: "insertColumnRight",
    gives: table("a | b | c |  |", "--- | --- | --- | ---", "x | C:\\Notes\\ |  |  |", "y | 2 | 3 |  |"),
  },
  // With a leading pipe, and asked for from the short row itself.
  {
    at: table("| a | b | c", "| --- | --- | ---", "| x | C:\\Notes\\¦", "| y | 2 | 3"),
    operation: "insertColumnRight",
    gives: table("| a | b |  | c", "| --- | --- | --- | ---", "| x | C:\\Notes\\ |  |", "| y | 2 |  | 3"),
  },
];

// A column deleted that leaves a header of one cell ending in `\`: the
// header ends in a pipe, as every one-column header does.
const ONE_COLUMN: readonly Case[] = [
  {
    at: table("x¦ | a\\", "--- | ---", "1 | 2"),
    operation: "deleteColumn",
    gives: table("a\\ |", "--- |", "2"),
  },
  {
    at: table("x¦ | a\\", "--- | ---", "1 | b\\", "3 | 4"),
    operation: "deleteColumn",
    gives: table("a\\ |", "--- |", "b\\", "4"),
  },
];

// Unchanged: the same tables with a trailing pipe on every row, where the
// space before it is the cell's already, and a cell that ends in an
// escaped pipe, which is no cell's end.
const UNCHANGED: readonly Case[] = [
  {
    at: table("| Folder | Path¦ |", "| --- | --- |", "| Notes | C:\\Notes\\ |", "| Temp | C:\\Temp |"),
    operation: "insertColumnRight",
    gives: table(
      "| Folder | Path |  |",
      "| --- | --- | --- |",
      "| Notes | C:\\Notes\\ |  |",
      "| Temp | C:\\Temp |  |",
    ),
  },
  {
    at: table("a | b | c¦ |", "--- | --- | --- |", "x | C:\\Notes\\ |", "y | 2 | 3 |"),
    operation: "insertColumnRight",
    gives: table("a | b | c |  |", "--- | --- | --- | --- |", "x | C:\\Notes\\ |  |  |", "y | 2 | 3 |  |"),
  },
  {
    at: table("x¦ | a\\ |", "--- | --- |", "1 | 2 |"),
    operation: "deleteColumn",
    gives: table("a\\ |", "--- |", "2 |"),
  },
  {
    at: table("| Folder | Path¦", "| --- | ---", "| Notes | C:\\Notes\\|", "| Temp | C:\\Temp"),
    operation: "insertColumnRight",
    gives: table(
      "| Folder | Path |  |",
      "| --- | --- | ---",
      "| Notes | C:\\Notes\\| |  |",
      "| Temp | C:\\Temp |  |",
    ),
  },
  {
    at: table("x¦ | a\\|", "--- | ---", "1 | 2"),
    operation: "deleteColumn",
    gives: table("a\\| |", "--- |", "2"),
  },
];

test("Insert column right from the menu, after a cell that ends in a backslash", async ({ page }) => {
  const errors = await openHarness(page);
  const text = table("| Folder | Path", "| --- | ---", "| Notes | C:\\Notes\\", "| Temp | C:\\Temp");
  await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    await window.harness.rendered();
  }, text);
  await page.locator(".cm-lp-table th").filter({ hasText: /^Path$/ }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Table" });
  await menu.locator("button").filter({ hasText: /^Insert column right$/ }).click();
  await expect(menu).toBeHidden();
  const after = await page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    await window.harness.rendered();
    return {
      text: await window.harness.getMarkdown(),
      steps: undoDepth(view.state),
      caret: view.state.selection.main.head,
      cells: [...view.contentDOM.querySelectorAll(".cm-lp-table tr")].map((row) =>
        [...row.children].map((cell) => (cell.textContent ?? "").trimEnd()),
      ),
    };
  });
  expect(after).toEqual({
    text: table(
      "| Folder | Path |  |",
      "| --- | --- | ---",
      "| Notes | C:\\Notes\\ |  |",
      "| Temp | C:\\Temp |  |",
    ),
    steps: 1,
    caret: 0,
    cells: [
      ["Folder", "Path", ""],
      ["Notes", "C:\\Notes\\", ""],
      ["Temp", "C:\\Temp", ""],
    ],
  });
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(text);
  expect(errors).toEqual([]);
});

test("the reported table, with a leading pipe and without: Insert column right on the last column", async ({ page }) => {
  await check(page, REPORTED);
});

test("a short row that ends in a backslash: a column put in at its end, or past it", async ({ page }) => {
  await check(page, SHORT_ROW);
});

test("a column deleted that leaves a header of one cell ending in a backslash", async ({ page }) => {
  await check(page, ONE_COLUMN);
});

test("unchanged: trailing pipes on every row, and a cell ending in an escaped pipe", async ({ page }) => {
  await check(page, UNCHANGED);
});
