import { expect, type Page, test } from "@playwright/test";

// The table editor's operations (src/editor/tableEdit.ts):
// insert and delete a row or a column, and align a column, as edits to a
// GFM table's markdown. Each case gives a document with `¦` where the
// operation is asked for, and the document it has to leave, exactly: the
// operation changes only what it names, and the table is still a table
// there. One Ctrl+Z then gives back the document as it was, and leaves
// nothing more to undo.
// e2e/tableKeys.spec.ts has Tab, Shift+Tab and Enter.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
const doc = (...lines: string[]) => lines.join("\n");

interface Case {
  /** The document, with `¦` at the cell. */
  at: string;
  operation: string;
  /** The document after it; null if the operation isn't offered there. */
  gives: string | null;
  /** The column, where it isn't the one `¦` is in: a drawn cell's. */
  column?: number;
}

/**
 * Each case's operation, then Ctrl+Z. With `crlf`, on the same documents
 * with every line ending in CRLF. The document after an operation still
 * has the table, where it was, with the rows and columns the operation
 * leaves it.
 */
async function check(page: Page, cases: readonly Case[], crlf = false) {
  const errors = await openHarness(page);
  const file = (text: string) => (crlf ? text.replaceAll("\n", "\r\n") : text);
  for (const { at, operation, gives, column } of cases) {
    const text = at.replace("¦", "");
    const name = `${operation} at ${JSON.stringify(at)}`;
    const result = await page.evaluate(
      async ({ markdown, pos, operation, column }) => {
        window.harness.mount(markdown);
        await window.harness.rendered();
        const place = await window.harness.tablePlace(pos, column);
        const made = await window.harness.tableEdit(operation, pos, column);
        const { view, undoDepth } = await window.harness.codeMirror();
        view.focus();
        const table = place && (await window.harness.tablePlace(place.from));
        return {
          place,
          made,
          table: table && { from: table.from, rows: table.rows, columns: table.columns },
          after: await window.harness.getMarkdown(),
          steps: undoDepth(view.state),
        };
      },
      // A position in the editor's document, where a line break is one
      // character whatever the file has.
      { markdown: file(text), pos: at.indexOf("¦"), operation, column },
    );
    const { place } = result;
    expect(place, name).not.toBeNull();
    if (!place) continue;
    expect(place.operations.includes(operation), name).toBe(gives !== null);
    expect(result.made, name).toBe(gives !== null && gives !== text);
    expect(result.after, name).toBe(file(gives ?? text));
    expect(result.steps, name).toBe(gives === null || gives === text ? 0 : 1);
    const made = gives === null ? "" : operation;
    expect(result.table, name).toEqual({
      from: place.from,
      rows: place.rows + (made.startsWith("insertRow") ? 1 : made === "deleteRow" ? -1 : 0),
      columns:
        place.columns +
        (made.startsWith("insertColumn")
          ? 1
          : made === "deleteColumn" && place.column < place.columns
            ? -1
            : 0),
    });
    await page.keyboard.press("Control+z");
    const undone = await page.evaluate(async () => {
      const { view, undoDepth } = await window.harness.codeMirror();
      return {
        text: await window.harness.getMarkdown(),
        steps: undoDepth(view.state),
      };
    });
    expect(undone, name).toEqual({ text: file(text), steps: 0 });
  }
  expect(errors).toEqual([]);
}

/** A table of three columns and three body rows, with text around it. */
const table = (...rows: string[]) =>
  doc("Before.", "", ...rows, "", "After the table.", "");

const ROWS: readonly Case[] = [
  // Above and below the first, a middle and the last body row.
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 ¦| 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
    operation: "insertRowAbove",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "|  |  |  |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 ¦| 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
    operation: "insertRowBelow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "|  |  |  |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | ¦5 | 6 |", "| 7 | 8 | 9 |"),
    operation: "insertRowAbove",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "|  |  |  |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | ¦5 | 6 |", "| 7 | 8 | 9 |"),
    operation: "insertRowBelow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "|  |  |  |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9¦ |"),
    operation: "insertRowAbove",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "|  |  |  |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9¦ |"),
    operation: "insertRowBelow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |", "|  |  |  |"),
  },
  // Below the header or the delimiter row is the first body row; above
  // them there is nothing to offer.
  {
    at: table("| a | ¦b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "insertRowBelow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "|  |  |  |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :-¦--: | ---: |", "| 1 | 2 | 3 |"),
    operation: "insertRowBelow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "|  |  |  |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | ¦b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "insertRowAbove",
    gives: null,
  },
  {
    at: table("| a | b | c |", "| --- | :-¦--: | ---: |", "| 1 | 2 | 3 |"),
    operation: "insertRowAbove",
    gives: null,
  },
  // A table with no body row gets its first.
  {
    at: table("| a¦ | b |", "|---|---|"),
    operation: "insertRowBelow",
    gives: table("| a | b |", "|---|---|", "|  |  |"),
  },
  // Deleting the first, a middle and the last body row, and no other.
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "¦| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
    operation: "deleteRow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | ¦6 |", "| 7 | 8 | 9 |"),
    operation: "deleteRow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 7 | 8 | 9 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |", "| 7 | 8 | 9 |¦"),
    operation: "deleteRow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3¦ |"),
    operation: "deleteRow",
    gives: table("| a | b | c |", "| --- | :---: | ---: |"),
  },
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "deleteRow",
    gives: null,
  },
  {
    at: table("| a | b | c |", "| --¦- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "deleteRow",
    gives: null,
  },
  // A table at the very end of the document, with no line after it.
  {
    at: doc("| a | b |", "| - | - |", "| 1 | 2¦ |"),
    operation: "insertRowBelow",
    gives: doc("| a | b |", "| - | - |", "| 1 | 2 |", "|  |  |"),
  },
  {
    at: doc("| a | b |", "| - | - |", "| 1 | 2¦ |"),
    operation: "deleteRow",
    gives: doc("| a | b |", "| - | - |"),
  },
];

const COLUMNS: readonly Case[] = [
  // To the left and right of the first, a middle and the last column,
  // asked for in the header, the delimiter row and a body row.
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "insertColumnLeft",
    gives: table("|  | a | b | c |", "| --- | --- | :---: | ---: |", "|  | 1 | 2 | 3 |", "|  | 4 | 5 | 6 |"),
  },
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "insertColumnRight",
    gives: table("| a |  | b | c |", "| --- | --- | :---: | ---: |", "| 1 |  | 2 | 3 |", "| 4 |  | 5 | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5¦ | 6 |"),
    operation: "insertColumnLeft",
    gives: table("| a |  | b | c |", "| --- | --- | :---: | ---: |", "| 1 |  | 2 | 3 |", "| 4 |  | 5 | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5¦ | 6 |"),
    operation: "insertColumnRight",
    gives: table("| a | b |  | c |", "| --- | :---: | --- | ---: |", "| 1 | 2 |  | 3 |", "| 4 | 5 |  | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | --¦-: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "insertColumnLeft",
    gives: table("| a | b |  | c |", "| --- | :---: | --- | ---: |", "| 1 | 2 |  | 3 |", "| 4 | 5 |  | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | --¦-: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "insertColumnRight",
    gives: table("| a | b | c |  |", "| --- | :---: | ---: | --- |", "| 1 | 2 | 3 |  |", "| 4 | 5 | 6 |  |"),
  },
  // The new cell of dashes has the spaces the one beside it has: none.
  {
    at: table("|a|b¦|", "|:-|-:|", "|1|2|"),
    operation: "insertColumnRight",
    gives: table("|a|b|  |", "|:-|-:|---|", "|1|2|  |"),
  },
  // Deleting the first, a middle and the last column.
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| ¦1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "deleteColumn",
    gives: table("| b | c |", "| :---: | ---: |", "| 2 | 3 |", "| 5 | 6 |"),
  },
  {
    at: table("| a | b¦ | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"),
    operation: "deleteColumn",
    gives: table("| a | c |", "| --- | ---: |", "| 1 | 3 |", "| 4 | 6 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6¦ |"),
    operation: "deleteColumn",
    gives: table("| a | b |", "| --- | :---: |", "| 1 | 2 |", "| 4 | 5 |"),
  },
  // Not the only column.
  {
    at: table("| ¦a |", "| --- |", "| 1 |"),
    operation: "deleteColumn",
    gives: null,
  },
  {
    at: table("| ¦a |", "| --- |", "| 1 |"),
    operation: "insertColumnRight",
    gives: table("| a |  |", "| --- | --- |", "| 1 |  |"),
  },
  // A cell with nothing in it, and one with no space in it.
  {
    at: table("| a || c |", "|---|---|---|", "| 1 |¦| 3 |"),
    operation: "deleteColumn",
    gives: table("| a | c |", "|---|---|", "| 1 | 3 |"),
  },
  {
    at: table("| a || c |", "|---|---|---|", "| 1 |¦| 3 |"),
    operation: "insertColumnLeft",
    gives: table("| a |  || c |", "|---|---|---|---|", "| 1 |  || 3 |"),
  },
];

const ALIGN: readonly Case[] = [
  // Each alignment, from none, in the first column: only the colons.
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "alignLeft",
    gives: table("| a | b | c |", "| :--- | :---: | ---: |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "alignCenter",
    gives: table("| a | b | c |", "| :---: | :---: | ---: |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "alignRight",
    gives: table("| a | b | c |", "| ---: | :---: | ---: |", "| 1 | 2 | 3 |"),
  },
  // The alignment it has already: nothing to do.
  {
    at: table("| ¦a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
    operation: "alignNone",
    gives: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |"),
  },
  // From centred, in a middle column, asked for in a body row.
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | ¦2 | 3 |"),
    operation: "alignLeft",
    gives: table("| a | b | c |", "| --- | :--- | ---: |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | ¦2 | 3 |"),
    operation: "alignRight",
    gives: table("| a | b | c |", "| --- | ---: | ---: |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---: |", "| 1 | ¦2 | 3 |"),
    operation: "alignNone",
    gives: table("| a | b | c |", "| --- | --- | ---: |", "| 1 | 2 | 3 |"),
  },
  // From right-aligned, in the last column, asked for in the delimiter row.
  {
    at: table("| a | b | c |", "| --- | :---: | ---¦: |", "| 1 | 2 | 3 |"),
    operation: "alignLeft",
    gives: table("| a | b | c |", "| --- | :---: | :--- |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---¦: |", "| 1 | 2 | 3 |"),
    operation: "alignCenter",
    gives: table("| a | b | c |", "| --- | :---: | :---: |", "| 1 | 2 | 3 |"),
  },
  {
    at: table("| a | b | c |", "| --- | :---: | ---¦: |", "| 1 | 2 | 3 |"),
    operation: "alignNone",
    gives: table("| a | b | c |", "| --- | :---: | --- |", "| 1 | 2 | 3 |"),
  },
  // The dashes stay as they are, however many, and so do the spaces.
  {
    at: table("|¦ a | b |", "|:----------|  -  |", "| 1 | 2 |"),
    operation: "alignRight",
    gives: table("| a | b |", "|----------:|  -  |", "| 1 | 2 |"),
  },
  {
    at: table("| a | b¦ |", "|:----------|  -  |", "| 1 | 2 |"),
    operation: "alignCenter",
    gives: table("| a | b |", "|:----------|  :-:  |", "| 1 | 2 |"),
  },
];

/** A pipe escaped in a cell, and a code span with one escaped and one not. */
const PIPES = ["| a \\| x | `p \\| q` | `r | s` |", "| --- | --- | --- | --- |", "| 1 \\| | 2 | 3 | 4 |"];

const ESCAPES: readonly Case[] = [
  // An escaped pipe is in its cell, in a code span too; a pipe in a code
  // span that isn't escaped ends the cell, as GFM has it.
  {
    at: table(PIPES[0].replace("\\| x", "\\|¦ x"), PIPES[1], PIPES[2]),
    operation: "deleteColumn",
    gives: table("| `p \\| q` | `r | s` |", "| --- | --- | --- |", "| 2 | 3 | 4 |"),
  },
  {
    at: table(PIPES[0].replace("\\| q", "\\|¦ q"), PIPES[1], PIPES[2]),
    operation: "deleteColumn",
    gives: table("| a \\| x | `r | s` |", "| --- | --- | --- |", "| 1 \\| | 3 | 4 |"),
  },
  {
    at: table(PIPES[0].replace("`r ", "`r¦ "), PIPES[1], PIPES[2]),
    operation: "deleteColumn",
    gives: table("| a \\| x | `p \\| q` | s` |", "| --- | --- | --- |", "| 1 \\| | 2 | 4 |"),
  },
  {
    at: table(PIPES[0].replace(" s`", " s¦`"), PIPES[1], PIPES[2]),
    operation: "deleteColumn",
    gives: table("| a \\| x | `p \\| q` | `r |", "| --- | --- | --- |", "| 1 \\| | 2 | 3 |"),
  },
  {
    at: table(PIPES[0], PIPES[1], PIPES[2].replace("1 \\|", "1 \\|¦")),
    operation: "insertColumnRight",
    gives: table(
      "| a \\| x |  | `p \\| q` | `r | s` |",
      "| --- | --- | --- | --- | --- |",
      "| 1 \\| |  | 2 | 3 | 4 |",
    ),
  },
  {
    at: table(PIPES[0].replace("\\| q", "\\|¦ q"), PIPES[1], PIPES[2]),
    operation: "insertColumnLeft",
    gives: table(
      "| a \\| x |  | `p \\| q` | `r | s` |",
      "| --- | --- | --- | --- | --- |",
      "| 1 \\| |  | 2 | 3 | 4 |",
    ),
  },
  {
    at: table(PIPES[0].replace("`r ", "`r¦ "), PIPES[1], PIPES[2]),
    operation: "insertColumnRight",
    gives: table(
      "| a \\| x | `p \\| q` | `r |  | s` |",
      "| --- | --- | --- | --- | --- |",
      "| 1 \\| | 2 | 3 |  | 4 |",
    ),
  },
  {
    at: table(PIPES[0], PIPES[1], PIPES[2].replace("1 \\|", "1 \\|¦")),
    operation: "insertRowBelow",
    gives: table(PIPES[0], PIPES[1], PIPES[2], "|  |  |  |  |"),
  },
  {
    at: table(PIPES[0], PIPES[1].replace("| --- |", "| -¦-- |"), PIPES[2]),
    operation: "alignCenter",
    gives: table(PIPES[0], "| :---: | --- | --- | --- |", PIPES[2]),
  },
  // A backslash before the escaping one: `\\|` is a backslash and a pipe
  // that ends the cell.
  {
    at: table("| a \\\\| b¦ |", "| --- | --- |", "| 1 \\\\| 2 |"),
    operation: "deleteColumn",
    gives: table("| a \\\\|", "| --- |", "| 1 \\\\|"),
  },
];

/** CJK, emoji, an emoji of several joined, and a combining mark. */
const WIDE = ["| 名前 | 😀 絵文字 | é |", "| --- | --- | --- |", "| 東京 | 👨‍👩‍👧 | é |", "| ́x | 🇯🇵 | 日本語のセル |"];

const WIDE_CASES: readonly Case[] = [
  {
    at: table(WIDE[0], WIDE[1], WIDE[2].replace("東京", "東¦京"), WIDE[3]),
    operation: "deleteColumn",
    gives: table("| 😀 絵文字 | é |", "| --- | --- |", "| 👨‍👩‍👧 | é |", "| 🇯🇵 | 日本語のセル |"),
  },
  {
    at: table(WIDE[0].replace("😀", "😀¦"), WIDE[1], WIDE[2], WIDE[3]),
    operation: "deleteColumn",
    gives: table("| 名前 | é |", "| --- | --- |", "| 東京 | é |", "| ́x | 日本語のセル |"),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2], WIDE[3].replace("日本語", "日本¦語")),
    operation: "deleteColumn",
    gives: table("| 名前 | 😀 絵文字 |", "| --- | --- |", "| 東京 | 👨‍👩‍👧 |", "| ́x | 🇯🇵 |"),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2].replace("👨‍👩‍👧", "👨‍👩‍👧¦"), WIDE[3]),
    operation: "insertColumnLeft",
    gives: table(
      "| 名前 |  | 😀 絵文字 | é |",
      "| --- | --- | --- | --- |",
      "| 東京 |  | 👨‍👩‍👧 | é |",
      "| ́x |  | 🇯🇵 | 日本語のセル |",
    ),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2].replace("👨‍👩‍👧", "👨‍👩‍👧¦"), WIDE[3]),
    operation: "insertColumnRight",
    gives: table(
      "| 名前 | 😀 絵文字 |  | é |",
      "| --- | --- | --- | --- |",
      "| 東京 | 👨‍👩‍👧 |  | é |",
      "| ́x | 🇯🇵 |  | 日本語のセル |",
    ),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2], WIDE[3].replace("́x", "́x¦")),
    operation: "insertColumnLeft",
    gives: table(
      "|  | 名前 | 😀 絵文字 | é |",
      "| --- | --- | --- | --- |",
      "|  | 東京 | 👨‍👩‍👧 | é |",
      "|  | ́x | 🇯🇵 | 日本語のセル |",
    ),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2].replace("é", "é¦"), WIDE[3]),
    operation: "insertRowAbove",
    gives: table(WIDE[0], WIDE[1], "|  |  |  |", WIDE[2], WIDE[3]),
  },
  {
    at: table(WIDE[0], WIDE[1], WIDE[2].replace("é", "é¦"), WIDE[3]),
    operation: "deleteRow",
    gives: table(WIDE[0], WIDE[1], WIDE[3]),
  },
  {
    at: table(WIDE[0].replace("é", "é¦"), WIDE[1], WIDE[2], WIDE[3]),
    operation: "alignRight",
    gives: table(WIDE[0], "| --- | --- | ---: |", WIDE[2], WIDE[3]),
  },
];

/** Rows with fewer cells than the header, and one with more. */
const UNEVEN = ["| a | b | c |", "| --- | --- | --- |", "| 1 |", "| 1 | 2 | 3 | 4 | 5 |", "| 1 | 2", "|"];

const UNEVEN_CASES: readonly Case[] = [
  // A row with fewer cells gets empty ones up to the new column.
  {
    at: table(UNEVEN[0].replace("b", "b¦"), ...UNEVEN.slice(1)),
    operation: "insertColumnRight",
    gives: table(
      "| a | b |  | c |",
      "| --- | --- | --- | --- |",
      "| 1 |  |  |",
      "| 1 | 2 |  | 3 | 4 | 5 |",
      "| 1 | 2 |  |",
      "|  |  |  |",
    ),
  },
  {
    at: table(UNEVEN[0].replace("b", "b¦"), ...UNEVEN.slice(1)),
    operation: "insertColumnLeft",
    gives: table(
      "| a |  | b | c |",
      "| --- | --- | --- | --- |",
      "| 1 |  |",
      "| 1 |  | 2 | 3 | 4 | 5 |",
      "| 1 |  | 2",
      "|  |  |",
    ),
  },
  {
    at: table(UNEVEN[0].replace("a", "a¦"), ...UNEVEN.slice(1)),
    operation: "insertColumnLeft",
    gives: table(
      "|  | a | b | c |",
      "| --- | --- | --- | --- |",
      "|  | 1 |",
      "|  | 1 | 2 | 3 | 4 | 5 |",
      "|  | 1 | 2",
      "|  |",
    ),
  },
  {
    at: table(UNEVEN[0].replace("c", "c¦"), ...UNEVEN.slice(1)),
    operation: "insertColumnRight",
    gives: table(
      "| a | b | c |  |",
      "| --- | --- | --- | --- |",
      "| 1 |  |  |  |",
      "| 1 | 2 | 3 |  | 4 | 5 |",
      "| 1 | 2 |  |  |",
      "|  |  |  |  |",
    ),
  },
  // Deleting a column takes it from the rows that have it, and leaves the
  // others, and the cells past the header's last.
  {
    at: table(UNEVEN[0].replace("c", "c¦"), ...UNEVEN.slice(1)),
    operation: "deleteColumn",
    gives: table("| a | b |", "| --- | --- |", "| 1 |", "| 1 | 2 | 4 | 5 |", "| 1 | 2", "|"),
  },
  {
    at: table(UNEVEN[0].replace("b", "b¦"), ...UNEVEN.slice(1)),
    operation: "deleteColumn",
    gives: table("| a | c |", "| --- | --- |", "| 1 |", "| 1 | 3 | 4 | 5 |", "| 1", "|"),
  },
  // A row left with no cell keeps a pipe: a blank line would end the table.
  {
    at: table(UNEVEN[0].replace("a", "a¦"), ...UNEVEN.slice(1)),
    operation: "deleteColumn",
    gives: table("| b | c |", "| --- | --- |", "|", "| 2 | 3 | 4 | 5 |", "| 2", "|"),
  },
  // In a cell past the header's last, which GFM doesn't draw: that column
  // can be deleted, and the rows edited, and nothing else.
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "deleteColumn",
    gives: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], "| 1 | 2 | 3 | 5 |", UNEVEN[4], UNEVEN[5]),
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("5", "5¦"), UNEVEN[4], UNEVEN[5]),
    operation: "deleteColumn",
    gives: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], "| 1 | 2 | 3 | 4 |", UNEVEN[4], UNEVEN[5]),
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "insertColumnLeft",
    gives: null,
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "insertColumnRight",
    gives: null,
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "alignCenter",
    gives: null,
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "insertRowBelow",
    gives: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3], "|  |  |  |", UNEVEN[4], UNEVEN[5]),
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[3].replace("4", "4¦"), UNEVEN[4], UNEVEN[5]),
    operation: "deleteRow",
    gives: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], UNEVEN[4], UNEVEN[5]),
  },
  // A new row has the header's number of cells, whatever the row beside
  // it has.
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2].replace("1", "1¦"), ...UNEVEN.slice(3)),
    operation: "insertRowBelow",
    gives: table(UNEVEN[0], UNEVEN[1], UNEVEN[2], "|  |  |  |", ...UNEVEN.slice(3)),
  },
  // A drawn cell the row doesn't have: the third column, in a row of one
  // cell, as a click on the drawn table names it.
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2].replace("1 |", "1 |¦"), ...UNEVEN.slice(3)),
    column: 2,
    operation: "insertColumnLeft",
    gives: table(
      "| a | b |  | c |",
      "| --- | --- | --- | --- |",
      "| 1 |  |  |",
      "| 1 | 2 |  | 3 | 4 | 5 |",
      "| 1 | 2 |  |",
      "|  |  |  |",
    ),
  },
  {
    at: table(UNEVEN[0], UNEVEN[1], UNEVEN[2].replace("1 |", "1 |¦"), ...UNEVEN.slice(3)),
    column: 2,
    operation: "deleteColumn",
    gives: table("| a | b |", "| --- | --- |", "| 1 |", "| 1 | 2 | 4 | 5 |", "| 1 | 2", "|"),
  },
  // A body row with no pipe at all is a row of one cell.
  {
    at: table("| a | b |", "| - | - |", "on¦e"),
    operation: "insertColumnLeft",
    gives: table("|  | a | b |", "| --- | - | - |", "|  | one"),
  },
  {
    at: table("| a | b |", "| - | - |", "on¦e"),
    operation: "insertColumnRight",
    gives: table("| a |  | b |", "| - | --- | - |", "one |  |"),
  },
  {
    at: table("| a | b |", "| - | - |", "on¦e"),
    operation: "deleteColumn",
    gives: table("| b |", "| - |", "|"),
  },
];

/** A table written without its outer pipes. */
const BARE = ["a | b | c", "--- | :---: | ---", "1 | 2 | 3", "4 | 5 | 6"];

const BARE_CASES: readonly Case[] = [
  // A new row has no outer pipes either.
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "insertRowBelow",
    gives: table(BARE[0], BARE[1], BARE[2], " |  | ", BARE[3]),
  },
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "insertRowAbove",
    gives: table(BARE[0], BARE[1], " |  | ", BARE[2], BARE[3]),
  },
  {
    at: table(BARE[0], BARE[1], BARE[2], BARE[3].replace("6", "6¦")),
    operation: "insertRowBelow",
    gives: table(BARE[0], BARE[1], BARE[2], BARE[3], " |  | "),
  },
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "deleteRow",
    gives: table(BARE[0], BARE[1], BARE[3]),
  },
  // A middle column: nothing but the cell and one pipe.
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "insertColumnLeft",
    gives: table("a |  | b | c", "--- | --- | :---: | ---", "1 |  | 2 | 3", "4 |  | 5 | 6"),
  },
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "insertColumnRight",
    gives: table("a | b |  | c", "--- | :---: | --- | ---", "1 | 2 |  | 3", "4 | 5 |  | 6"),
  },
  {
    at: table(BARE[0], BARE[1], BARE[2].replace("2", "2¦"), BARE[3]),
    operation: "deleteColumn",
    gives: table("a | c", "--- | ---", "1 | 3", "4 | 6"),
  },
  // An empty cell at a row's edge needs a pipe outside it, or GFM reads
  // the one inside it as the row's leading or trailing pipe.
  {
    at: table(BARE[0].replace("a", "a¦"), ...BARE.slice(1)),
    operation: "insertColumnLeft",
    gives: table("|  | a | b | c", "--- | --- | :---: | ---", "|  | 1 | 2 | 3", "|  | 4 | 5 | 6"),
  },
  {
    at: table(BARE[0].replace("c", "c¦"), ...BARE.slice(1)),
    operation: "insertColumnRight",
    gives: table("a | b | c |  |", "--- | :---: | --- | ---", "1 | 2 | 3 |  |", "4 | 5 | 6 |  |"),
  },
  // A row that loses its first or last cell starts or ends with text.
  {
    at: table(BARE[0].replace("a", "a¦"), ...BARE.slice(1)),
    operation: "deleteColumn",
    gives: table("b | c", ":---: | ---", "2 | 3", "5 | 6"),
  },
  {
    at: table(BARE[0].replace("c", "c¦"), ...BARE.slice(1)),
    operation: "deleteColumn",
    gives: table("a | b", "--- | :---:", "1 | 2", "4 | 5"),
  },
  // And if the cell next to the deleted one is empty, its pipe becomes
  // the row's outer pipe.
  {
    at: table("a | b | c", "--- | --- | ---", "1¦ |  | 3", "4 | 5 | 6"),
    operation: "deleteColumn",
    gives: table("b | c", "--- | ---", "|  | 3", "5 | 6"),
  },
  {
    at: table("a | b | c", "--- | --- | ---", "1 |  | 3¦", "4 | 5 | 6"),
    operation: "deleteColumn",
    gives: table("a | b", "--- | ---", "1 |  |", "4 | 5"),
  },
  // Down to one column: the header and the delimiter row keep a pipe,
  // without which `a` over `---` is a heading.
  {
    at: table("a | b", "--- | ---", "1 | 2¦"),
    operation: "deleteColumn",
    gives: table("a |", "--- |", "1"),
  },
  {
    at: table("a | b", "--- | ---", "1¦ | 2"),
    operation: "deleteColumn",
    gives: table("b |", "--- |", "2"),
  },
  {
    at: table(BARE[0].replace("a", "a¦"), ...BARE.slice(1)),
    operation: "alignRight",
    gives: table(BARE[0], "---: | :---: | ---", BARE[2], BARE[3]),
  },
  {
    at: table(BARE[0].replace("c", "c¦"), ...BARE.slice(1)),
    operation: "alignCenter",
    gives: table(BARE[0], "--- | :---: | :---:", BARE[2], BARE[3]),
  },
  // A header with only one of the two.
  {
    at: table("| a | b", "| --- | ---", "| 1 | 2¦"),
    operation: "insertRowBelow",
    gives: table("| a | b", "| --- | ---", "| 1 | 2", "|  | "),
  },
  {
    at: table("a | b |", "--- | --- |", "1 | 2¦ |"),
    operation: "insertRowBelow",
    gives: table("a | b |", "--- | --- |", "1 | 2 |", " |  |"),
  },
  {
    at: table("| a | b", "| --- | ---", "| 1 | 2¦"),
    operation: "insertColumnRight",
    gives: table("| a | b |  |", "| --- | --- | ---", "| 1 | 2 |  |"),
  },
];

/** In a blockquote; in a nested list item; in a quote in a list item. */
const QUOTED = ["> Quoted.", ">", "> | a | b |", "> | --- | --- |", "> | 1 | 2 |", "> | 3 | 4 |", "", "After."];
const NESTED = ["- outer", "  - | a | b |", "    | --- | --- |", "    | 1 | 2 |", "    | 3 | 4 |", "  - next", ""];
const DEEP = ["1. > > | a | b |", "   > > | --- | --- |", "   > > | 1 | 2 |", ""];

const edited = (lines: readonly string[], index: number, to: string) =>
  doc(...lines.map((line, i) => (i === index ? to : line)));
const without = (lines: readonly string[], index: number) =>
  doc(...lines.filter((_, i) => i !== index));
const withLine = (lines: readonly string[], index: number, line: string) =>
  doc(...lines.slice(0, index), line, ...lines.slice(index));

const CONTAINED: readonly Case[] = [
  // A new row keeps the quote's `>`.
  {
    at: edited(QUOTED, 4, "> | 1¦ | 2 |"),
    operation: "insertRowBelow",
    gives: withLine(QUOTED, 5, "> |  |  |"),
  },
  {
    at: edited(QUOTED, 4, "> | 1¦ | 2 |"),
    operation: "insertRowAbove",
    gives: withLine(QUOTED, 4, "> |  |  |"),
  },
  {
    at: edited(QUOTED, 5, "> | 3 | 4¦ |"),
    operation: "insertRowBelow",
    gives: withLine(QUOTED, 6, "> |  |  |"),
  },
  {
    at: edited(QUOTED, 2, "> | a¦ | b |"),
    operation: "insertRowBelow",
    gives: withLine(QUOTED, 4, "> |  |  |"),
  },
  {
    at: edited(QUOTED, 4, "> | 1¦ | 2 |"),
    operation: "deleteRow",
    gives: without(QUOTED, 4),
  },
  {
    at: edited(QUOTED, 5, "> | 3 | 4¦ |"),
    operation: "deleteRow",
    gives: without(QUOTED, 5),
  },
  {
    at: edited(QUOTED, 4, "> | 1¦ | 2 |"),
    operation: "insertColumnLeft",
    gives: doc("> Quoted.", ">", "> |  | a | b |", "> | --- | --- | --- |", "> |  | 1 | 2 |", "> |  | 3 | 4 |", "", "After."),
  },
  {
    at: edited(QUOTED, 4, "> | 1¦ | 2 |"),
    operation: "deleteColumn",
    gives: doc("> Quoted.", ">", "> | b |", "> | --- |", "> | 2 |", "> | 4 |", "", "After."),
  },
  {
    at: edited(QUOTED, 4, "> | 1 | 2¦ |"),
    operation: "alignRight",
    gives: edited(QUOTED, 3, "> | --- | ---: |"),
  },
  // With the caret before the row, among the quote's marks.
  {
    at: edited(QUOTED, 4, ">¦ | 1 | 2 |"),
    operation: "insertColumnRight",
    gives: doc("> Quoted.", ">", "> | a |  | b |", "> | --- | --- | --- |", "> | 1 |  | 2 |", "> | 3 |  | 4 |", "", "After."),
  },
  // A table that starts on a nested item's marker's line: a new row has
  // the item's indentation, as the delimiter row's line has, not the
  // marker.
  {
    at: edited(NESTED, 3, "    | 1 | 2¦ |"),
    operation: "insertRowBelow",
    gives: withLine(NESTED, 4, "    |  |  |"),
  },
  {
    at: edited(NESTED, 1, "  - | a¦ | b |"),
    operation: "insertRowBelow",
    gives: withLine(NESTED, 3, "    |  |  |"),
  },
  {
    at: edited(NESTED, 4, "    | 3 | 4¦ |"),
    operation: "insertRowBelow",
    gives: withLine(NESTED, 5, "    |  |  |"),
  },
  {
    at: edited(NESTED, 3, "    | 1 | 2¦ |"),
    operation: "insertRowAbove",
    gives: withLine(NESTED, 3, "    |  |  |"),
  },
  {
    at: edited(NESTED, 3, "    | 1 | 2¦ |"),
    operation: "deleteRow",
    gives: without(NESTED, 3),
  },
  {
    at: edited(NESTED, 1, "  - | a¦ | b |"),
    operation: "insertColumnLeft",
    gives: doc("- outer", "  - |  | a | b |", "    | --- | --- | --- |", "    |  | 1 | 2 |", "    |  | 3 | 4 |", "  - next", ""),
  },
  {
    at: edited(NESTED, 1, "  - | a | b¦ |"),
    operation: "deleteColumn",
    gives: doc("- outer", "  - | a |", "    | --- |", "    | 1 |", "    | 3 |", "  - next", ""),
  },
  {
    at: edited(NESTED, 1, "  - | a | b¦ |"),
    operation: "alignCenter",
    gives: edited(NESTED, 2, "    | --- | :---: |"),
  },
  // Two quotes deep in an ordered item.
  {
    at: edited(DEEP, 2, "   > > | 1 | 2¦ |"),
    operation: "insertRowBelow",
    gives: withLine(DEEP, 3, "   > > |  |  |"),
  },
  {
    at: edited(DEEP, 0, "1. > > | a¦ | b |"),
    operation: "insertRowBelow",
    gives: withLine(DEEP, 2, "   > > |  |  |"),
  },
  {
    at: edited(DEEP, 0, "1. > > | a¦ | b |"),
    operation: "insertColumnRight",
    gives: doc("1. > > | a |  | b |", "   > > | --- | --- | --- |", "   > > | 1 |  | 2 |", ""),
  },
  {
    at: edited(DEEP, 2, "   > > | 1¦ | 2 |"),
    operation: "deleteColumn",
    gives: doc("1. > > | b |", "   > > | --- |", "   > > | 2 |", ""),
  },
  // A table without outer pipes in a quote.
  {
    at: doc("> a | b", "> --- | ---", "> 1 | 2¦", ""),
    operation: "insertRowBelow",
    gives: doc("> a | b", "> --- | ---", "> 1 | 2", ">  | ", ""),
  },
];

test("rows: inserted above and below, and deleted, at the first, a middle and the last", async ({ page }) => {
  await check(page, ROWS);
});

test("columns: inserted left and right, and deleted, at the first, a middle and the last", async ({ page }) => {
  await check(page, COLUMNS);
});

test("alignment: only the delimiter row's colons change", async ({ page }) => {
  await check(page, ALIGN);
});

test("an escaped pipe stays in its cell, and a code span's pipe ends one unless it's escaped", async ({ page }) => {
  await check(page, ESCAPES);
});

test("CJK, emoji and combining marks: columns are counted in cells", async ({ page }) => {
  await check(page, WIDE_CASES);
});

test("rows with fewer cells than the header, and with more", async ({ page }) => {
  await check(page, UNEVEN_CASES);
});

test("a table without outer pipes", async ({ page }) => {
  await check(page, BARE_CASES);
});

test("a table in a quote, in a nested list item, and in quotes in an item", async ({ page }) => {
  await check(page, CONTAINED);
});

test("CRLF line endings: new lines are the file's", async ({ page }) => {
  await check(
    page,
    [...ROWS, ...COLUMNS, ...ALIGN, ...UNEVEN_CASES, ...BARE_CASES, ...CONTAINED],
    true,
  );
});

test("an operation is an undo step of its own, between the typing around it", async ({ page }) => {
  const errors = await openHarness(page);
  const before = doc("| a | b |", "| --- | --- |", "| 1 | 2 |", "");
  await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 3 } });
    view.focus();
  }, before);
  const text = () => page.evaluate(() => window.harness.getMarkdown());
  await page.keyboard.type("xy");
  const typed = doc("| axy | b |", "| --- | --- |", "| 1 | 2 |", "");
  expect(await text()).toBe(typed);
  // Straight after the typing, with the caret in the cell.
  expect(await page.evaluate(() => window.harness.tableEdit("insertColumnRight", 5))).toBe(true);
  const inserted = doc("| axy |  | b |", "| --- | --- | --- |", "| 1 |  | 2 |", "");
  expect(await text()).toBe(inserted);
  // The caret stays where it was, in the cell, and typing goes on there.
  await page.keyboard.type("z");
  expect(await text()).toBe(inserted.replace("axy", "axyz"));
  await page.keyboard.press("Control+z");
  expect(await text()).toBe(inserted);
  await page.keyboard.press("Control+z");
  expect(await text()).toBe(typed);
  await page.keyboard.press("Control+z");
  expect(await text()).toBe(before);
  // And redo brings each back, one at a time.
  await page.keyboard.press("Control+y");
  expect(await text()).toBe(typed);
  await page.keyboard.press("Control+y");
  expect(await text()).toBe(inserted);
  expect(errors).toEqual([]);
});

test("an operation on a drawn table leaves it drawn, and the selection where it was", async ({ page }) => {
  const errors = await openHarness(page);
  const markdown = doc("Text.", "", "| a | b |", "| --- | --- |", "| 1 | 2 |", "", "End.", "");
  const result = await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const { view } = await window.harness.codeMirror();
    const drawn = () => view.contentDOM.querySelectorAll(".cm-lp-table").length;
    const cells = () =>
      [...view.contentDOM.querySelectorAll(".cm-lp-table tr")].map((row) =>
        [...row.children].map((cell) => cell.textContent),
      );
    const before = drawn();
    // The second body cell, as tables.ts gives a drawn cell's place.
    const made = await window.harness.tableEdit("insertRowBelow", markdown.indexOf("2"));
    await window.harness.rendered();
    return {
      before,
      made,
      after: drawn(),
      cells: cells(),
      head: view.state.selection.main.head,
      text: await window.harness.getMarkdown(),
    };
  }, markdown);
  expect(result).toEqual({
    before: 1,
    made: true,
    after: 1,
    cells: [
      ["a", "b"],
      ["1", "2"],
      ["", ""],
    ],
    head: 0,
    text: doc("Text.", "", "| a | b |", "| --- | --- |", "| 1 | 2 |", "|  |  |", "", "End.", ""),
  });
  expect(errors).toEqual([]);
});

test("where a position is in a table, and what applies there", async ({ page }) => {
  const errors = await openHarness(page);
  const markdown = doc(
    "Text | with a pipe.",
    "",
    "> | a \\| x | `p | q` |  |",
    "> | :--- | ---: | :-: | - |",
    "> | 1 | 2 | 3 | 4 | 5 |",
    "> | 6 |",
    "",
    "After.",
  );
  const places = await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const at = async (text: string, offset = 0) => {
      const place = await window.harness.tablePlace(markdown.indexOf(text) + offset);
      return place && `${place.row},${place.column} ${place.alignment} ${place.operations.join(" ")}`;
    };
    return {
      outside: await at("Text"),
      blank: await at("\n\n", 1),
      after: await at("After"),
      marks: await at("> | a"),
      escaped: await at("\\| x", 2),
      span: await at("`p"),
      spanEnd: await at("q`"),
      empty: await at("|  |", 2),
      rowEnd: await at("|  |", 4),
      delimiter: await at(":---"),
      delimiterLast: await at("| - |", 5),
      body: await at("| 3 |", 2),
      extra: await at("| 5 |", 2),
      short: await at("| 6 |", 2),
      shortEnd: await at("| 6 |", 5),
      shape: await window.harness.tablePlace(markdown.indexOf("| 6 |")),
    };
  }, markdown);
  const columns = "insertColumnLeft insertColumnRight deleteColumn alignLeft alignCenter alignRight alignNone";
  expect(places).toEqual({
    outside: null,
    blank: null,
    after: null,
    marks: `0,0 left insertRowBelow ${columns}`,
    escaped: `0,0 left insertRowBelow ${columns}`,
    span: `0,1 right insertRowBelow ${columns}`,
    spanEnd: `0,2 center insertRowBelow ${columns}`,
    empty: `0,3 null insertRowBelow ${columns}`,
    rowEnd: `0,3 null insertRowBelow ${columns}`,
    delimiter: `1,0 left insertRowBelow ${columns}`,
    delimiterLast: `1,3 null insertRowBelow ${columns}`,
    body: `2,2 center insertRowAbove insertRowBelow deleteRow ${columns}`,
    extra: "2,4 null insertRowAbove insertRowBelow deleteRow deleteColumn",
    short: `3,0 left insertRowAbove insertRowBelow deleteRow ${columns}`,
    shortEnd: `3,0 left insertRowAbove insertRowBelow deleteRow ${columns}`,
    shape: expect.objectContaining({ rows: 4, columns: 4 }),
  });
  expect(errors).toEqual([]);
});

test("a place read before the document changed gives no edit", async ({ page }) => {
  // As when the document changes under an open menu: the place's
  // positions are the old document's.
  const errors = await openHarness(page);
  const markdown = doc("| a | b |", "| --- | --- |", "| 1 | 2 |", "");
  const result = await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const stale = await window.harness.tableEdit("deleteColumn", 3, undefined, "\nx");
    const text = await window.harness.getMarkdown();
    const fresh = await window.harness.tableEdit("deleteColumn", 3);
    return { stale, text, fresh, after: await window.harness.getMarkdown() };
  }, markdown);
  expect(result).toEqual({
    stale: false,
    text: `${markdown}\nx`,
    fresh: true,
    after: doc("| b |", "| --- |", "| 2 |", "", "x"),
  });
  expect(errors).toEqual([]);
});
