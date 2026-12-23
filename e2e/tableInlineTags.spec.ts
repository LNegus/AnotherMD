import { expect, type Page, test } from "@playwright/test";

// A row that begins with an inline HTML tag (src/editor/tableEdit.ts, "A
// row stays a row"). In a table written without a leading pipe, a column
// operation gives a row a leading pipe only if the row would otherwise
// begin another block. An HTML block that can end a table begins with one
// of CommonMark's start conditions 1 to 6: `<pre`, `<script`, `<style`,
// `<textarea`, a comment, `<?`, `<!` and a letter, CDATA, or a block tag
// such as `<div>`, `<table>` or `<p>`. Or with any other tag alone on its
// line, which cmark-gfm reads as an HTML block after a table's rows. A row
// that begins with `<kbd>Ctrl</kbd>+C`, `<b>`, `<span>`, `<a href=…>`,
// `<img …>` or `<br>` and goes on begins none, and gets no pipe.
// Each case gives a document with `¦` where the operation is asked for and
// the document it has to leave, exactly. The table is drawn before and
// after, with every cell's text where it was; one Ctrl+Z gives back the
// document. e2e/tableRowsStay.spec.ts has the other block starts.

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
  /** The document, with `¦` at the cell. */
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
        /** Each drawn table's rows, as their cells' text. */
        const drawn = () =>
          [...view.contentDOM.querySelectorAll(".cm-lp-table")].map((table) =>
            [...table.querySelectorAll("tr")].map((row) =>
              [...row.children].map((cell) => cell.textContent ?? ""),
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
    // The table as it was: one drawn table, with a row for each line but
    // the delimiter row's.
    expect(before.length, name).toBe(1);
    expect(before[0].length, name).toBe(place.rows - 1);
    expect(result.made, name).toBe(true);
    expect(result.text, name).toBe(gives);
    expect(result.steps, name).toBe(1);
    const inserted = operation === "insertColumnRight";
    const deleted = operation === "deleteColumn";
    expect(result.now, name).toEqual({
      from: place.from,
      rows: place.rows,
      columns: place.columns + (inserted ? 1 : deleted ? -1 : 0),
    });
    const want = before[0].map((cells) =>
      inserted
        ? [...cells.slice(0, place.column + 1), "", ...cells.slice(place.column + 1)]
        : deleted
          ? cells.filter((_, i) => i !== place.column)
          : cells,
    );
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

/** Rows that begin with an inline tag, and go on: no block begins. */
const INLINE = [
  "<kbd>Ctrl</kbd>+C | Copy",
  "<b>B</b> old | bold",
  "<span>s</span> | span",
  '<a href="https://example.com">link</a> | a link',
  '<img alt="logo" width="8"> | an image',
  "<br> line | a break",
];

// The reported table, and the other inline tags, in place: no row is
// written with a leading pipe, by a column put in or one taken out.
const IN_PLACE: readonly Case[] = [
  {
    at: table("Key | Action¦", "--- | ---", "<kbd>Ctrl</kbd>+C | Copy", "plain | x"),
    operation: "insertColumnRight",
    gives: table("Key | Action |  |", "--- | --- | ---", "<kbd>Ctrl</kbd>+C | Copy |  |", "plain | x |  |"),
  },
  {
    at: table("Key | Action¦", "--- | ---", ...INLINE, "plain | x"),
    operation: "insertColumnRight",
    gives: table(
      "Key | Action |  |",
      "--- | --- | ---",
      ...INLINE.map((row) => `${row} |  |`),
      "plain | x |  |",
    ),
  },
  {
    at: table("Key | Action¦", "--- | ---", ...INLINE, "plain | x"),
    operation: "deleteColumn",
    // `<img …>` is alone on its line now, an HTML block in cmark-gfm.
    gives: table(
      "Key |",
      "--- |",
      "<kbd>Ctrl</kbd>+C",
      "<b>B</b> old",
      "<span>s</span>",
      '<a href="https://example.com">link</a>',
      '| <img alt="logo" width="8">',
      "<br> line",
      "plain",
    ),
  },
];

// The first column deleted: the tag begins the line now. An inline tag
// gets no pipe; a block's start does, in any letter case.
const FIRST_COLUMN: readonly Case[] = [
  {
    at: table(
      "n¦ | Key | Action",
      "--- | --- | ---",
      ...INLINE.map((row, i) => `${i + 1} | ${row}`),
      "7 | <div> | a div",
      "8 | <pre> | pre",
      "9 | <table> | a table",
      "10 | <!-- c --> | a comment",
      '11 | <DIV class="x"> | upper case',
      "12 | </p> | a closing tag",
      "13 | <script> | a script",
    ),
    operation: "deleteColumn",
    gives: table(
      "Key | Action",
      "--- | ---",
      ...INLINE,
      "| <div> | a div",
      "| <pre> | pre",
      "| <table> | a table",
      "| <!-- c --> | a comment",
      '| <DIV class="x"> | upper case',
      "| </p> | a closing tag",
      "| <script> | a script",
    ),
  },
];

// A column deleted that leaves one: a tag alone on its line is an HTML
// block in cmark-gfm, and gets the pipe; with text after it, it doesn't.
const ALONE: readonly Case[] = [
  {
    at: table(
      "k | v¦",
      "--- | ---",
      "a | <span>",
      "b | </span>",
      "c | <br/>",
      "d | <b>x</b>",
      "e | <kbd>K</kbd> key",
      "f | <img alt=\"i\">",
    ),
    operation: "deleteColumn",
    gives: table("k |", "--- |", "a", "b", "c", "d", "e", "f"),
  },
  {
    at: table(
      "k¦ | v",
      "--- | ---",
      "a | <span>",
      "b | </span>",
      "c | <br/>",
      "d | <b>x</b>",
      "e | <kbd>K</kbd> key",
      "f | <img alt=\"i\">",
    ),
    operation: "deleteColumn",
    gives: table(
      "v |",
      "--- |",
      "| <span>",
      "| </span>",
      "| <br/>",
      "<b>x</b>",
      "<kbd>K</kbd> key",
      '| <img alt="i">',
    ),
  },
];

test("rows that begin with an inline tag get no leading pipe", async ({ page }) => {
  await check(page, IN_PLACE);
});

test("the first column deleted: an inline tag gets no pipe, a block's start gets one", async ({ page }) => {
  await check(page, FIRST_COLUMN);
});

test("a tag alone on its row's line gets a pipe; with text after it, none", async ({ page }) => {
  await check(page, ALONE);
});
