import { expect, type Page, test } from "@playwright/test";

// A table's rows stay its rows (src/editor/tableEdit.ts, "A row stays a
// row"). In a table written without a leading pipe, a column deleted or an
// alignment cleared can leave a line that begins as another block:
// `- | none` is a list item, `# b` a heading, and a line that is only `--`
// makes a heading of the rows above it. The row then gets a leading pipe,
// and only that row. Each case gives a document with `¦` where the
// operation is asked for and the document it has to leave, exactly. The
// table is drawn before and after, with every cell's text where it was;
// one Ctrl+Z gives back the document, and the drawn table.
// e2e/tableEdit.spec.ts has the operations on other tables.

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

/** The drawn table's cells with column `column` taken out of each row. */
const without = (cells: string[][], column: number) =>
  cells.map((row) => row.filter((_, i) => i !== column));

/**
 * Each case's operation, then Ctrl+Z. With `crlf`, on the same documents
 * with every line ending in CRLF.
 */
async function check(page: Page, cases: readonly Case[], crlf = false) {
  const errors = await openHarness(page);
  const file = (text: string) => (crlf ? text.replaceAll("\n", "\r\n") : text);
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
      // A position in the editor's document, where a line break is one
      // character whatever the file has.
      { markdown: file(text), pos: at.indexOf("¦"), operation },
    );
    const { place, before } = result;
    expect(place, name).not.toBeNull();
    if (!place) continue;
    // The table as it was: one drawn table, with a row for each line but
    // the delimiter row's.
    expect(before.length, name).toBe(1);
    expect(before[0].length, name).toBe(place.rows - 1);
    expect(result.made, name).toBe(true);
    expect(result.text, name).toBe(file(gives));
    expect(result.steps, name).toBe(1);
    // Still that table, on the same lines, and drawn with the same text
    // in every cell.
    const deleted = operation === "deleteColumn";
    expect(result.now, name).toEqual({
      from: place.from,
      rows: place.rows,
      columns: place.columns - (deleted ? 1 : 0),
    });
    expect(result.after, name).toEqual([
      deleted ? without(before[0], place.column) : before[0],
    ]);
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
    expect(undone, name).toEqual({ text: file(text), steps: 0, tables: 1 });
  }
  expect(errors).toEqual([]);
}

// The four tables reported, as their reproductions have them.
const REPORTED: readonly Case[] = [
  {
    at: table("Name¦ | Stock | Note", "--- | --- | ---", "apples | 3 | fresh", "pears | - | none", "plums | 2 | ripe"),
    operation: "deleteColumn",
    gives: table("Stock | Note", "--- | ---", "3 | fresh", "| - | none", "2 | ripe"),
  },
  {
    at: table("a¦ | b", ":-: | :-:", "1 | 2"),
    operation: "alignNone",
    gives: table("a | b", "| - | :-:", "1 | 2"),
  },
  {
    at: table("Name | Value¦", "--- | ---", "x | 1", "-- | 2", "y | 3"),
    operation: "deleteColumn",
    gives: table("Name |", "--- |", "x", "| --", "y"),
  },
  {
    at: table("k¦ | v", "--- | ---", "a | # b"),
    operation: "deleteColumn",
    gives: table("v |", "--- |", "| # b"),
  },
];

// The first column deleted: what the next cell begins with begins the
// line. Only a row that would be another block gets the pipe.
const FIRST_COLUMN: readonly Case[] = [
  {
    at: table(
      "Fruit¦ | Mark | Note",
      "--- | :-: | ---",
      "apples | - | a dash",
      "pears | + | a plus",
      "plums | * | a star",
      "figs | # | a hash",
      "limes | ## | two",
      "dates | 1. | a number",
      "kiwis | 2) | another",
      "nuts | > | a quote",
      "peas | ``` | a fence",
      "beans | ~~~ | a fence",
      "leeks | <div> | a tag",
      "kale | <!-- c --> | a comment",
      "corn | -5 | no block",
      "rice | 1.5 | no block",
      "oats | #tag | no block",
      "rye | *em* | no block",
      "chard | <https://example.com> | no block",
    ),
    operation: "deleteColumn",
    gives: table(
      "Mark | Note",
      ":-: | ---",
      "| - | a dash",
      "| + | a plus",
      "| * | a star",
      "| # | a hash",
      "| ## | two",
      "| 1. | a number",
      "| 2) | another",
      "| > | a quote",
      "| ``` | a fence",
      "| ~~~ | a fence",
      "| <div> | a tag",
      "| <!-- c --> | a comment",
      "-5 | no block",
      "1.5 | no block",
      "#tag | no block",
      "*em* | no block",
      "<https://example.com> | no block",
    ),
  },
  // The header and the delimiter row too: without the pipe, the header
  // would be a list item, and there would be no table at all.
  {
    at: table("Fruit¦ | - | Note", "--- | - | ---", "apples | 1 | fresh"),
    operation: "deleteColumn",
    gives: table("| - | Note", "| - | ---", "1 | fresh"),
  },
  {
    at: table("Fruit¦ | # Count | Note", ":-- | --: | ---", "apples | 1 | fresh"),
    operation: "deleteColumn",
    gives: table("| # Count | Note", "--: | ---", "1 | fresh"),
  },
  // With a trailing pipe and no leading one, and with no spaces.
  {
    at: table("a¦ | b | c |", "-- | - | - |", "1 | - | 3 |", "4 | 5 | 6 |"),
    operation: "deleteColumn",
    gives: table("b | c |", "| - | - |", "| - | 3 |", "5 | 6 |"),
  },
  {
    at: table("a¦|b|c", "-|-|-", "1|- x|3", "4|-|6", "7|-x|9"),
    operation: "deleteColumn",
    // `-|6` is no list item, without a space after its dash.
    gives: table("b|c", "-|-", "|- x|3", "-|6", "-x|9"),
  },
  // In a quote and in a list item, a row is what follows the marks.
  {
    at: doc("Before.", "", "> a¦ | b | c", "> -- | - | -", "> 1 | - | 3", "> 4 | > | 6", "> 7 | 8 | 9", "", "After.", ""),
    operation: "deleteColumn",
    gives: doc("Before.", "", "> b | c", "> | - | -", "> | - | 3", "> | > | 6", "> 8 | 9", "", "After.", ""),
  },
  {
    at: doc("Before.", "", "- a¦ | b | c", "  --- | --- | ---", "  1 | - | 3", "  4 | 5 | 6", "", "After.", ""),
    operation: "deleteColumn",
    gives: doc("Before.", "", "- b | c", "  --- | ---", "  | - | 3", "  5 | 6", "", "After.", ""),
  },
];

// A column deleted that leaves one: a row with nothing but its cell's
// text is a line of its own.
const ONE_COLUMN: readonly Case[] = [
  {
    at: table(
      "Key | Value¦",
      "--- | ---",
      "-- | two dashes",
      "-| one",
      "--- | a rule",
      "== | an underline",
      "= | one",
      "*** | stars",
      "_ _ _ | spaced",
      "___ | lines",
      "#| a hash",
      "+| a plus",
      "1.| a number",
      "<br>| a tag",
      "plain | text",
      "-x | no block",
    ),
    operation: "deleteColumn",
    gives: table(
      "Key |",
      "--- |",
      "| --",
      "| -",
      "| ---",
      "| ==",
      "| =",
      "| ***",
      "| _ _ _",
      "| ___",
      "| #",
      "| +",
      "| 1.",
      "| <br>",
      "plain",
      "-x",
    ),
  },
  // The first of two deleted: both ends of the row change.
  {
    at: table("Key¦ | Value", "--- | ---", "a | --", "b | # c", "d | e", "f | ```"),
    operation: "deleteColumn",
    gives: table("Value |", "--- |", "| --", "| # c", "e", "| ```"),
  },
];

// An alignment that takes the colon from before a cell of one dash.
const ALIGNED: readonly Case[] = [
  {
    at: table("a¦ | b", ":- | :-:", "1 | 2"),
    operation: "alignNone",
    gives: table("a | b", "| - | :-:", "1 | 2"),
  },
  {
    at: table("a¦ | b", ":- | :-:", "1 | 2"),
    operation: "alignRight",
    // `-:` is no list marker.
    gives: table("a | b", "-: | :-:", "1 | 2"),
  },
  {
    at: table("a¦ | b |", ":-: | - |", "1 | 2 |"),
    operation: "alignNone",
    gives: table("a | b |", "| - | - |", "1 | 2 |"),
  },
  {
    at: table("a¦ |", ":-: |", "1"),
    operation: "alignNone",
    gives: table("a |", "| - |", "1"),
  },
  // Not with more dashes, no space after the dash, or in another column.
  {
    at: table("a¦ | b", ":--: | :-:", "1 | 2"),
    operation: "alignNone",
    gives: table("a | b", "-- | :-:", "1 | 2"),
  },
  {
    at: table("a¦|b", ":-:|:-:", "1|2"),
    operation: "alignNone",
    gives: table("a|b", "-|:-:", "1|2"),
  },
  {
    at: table("a | b¦", ":-: | :-:", "1 | 2"),
    operation: "alignNone",
    gives: table("a | b", ":-: | -", "1 | 2"),
  },
  // In a quote.
  {
    at: doc("Before.", "", "> a¦ | b", "> :-: | -", "> 1 | 2", "", "After.", ""),
    operation: "alignNone",
    gives: doc("Before.", "", "> a | b", "> | - | -", "> 1 | 2", "", "After.", ""),
  },
];

// What the rules for a line's start don't know is found by reading the
// table as it would be: here the header alone would be a link reference
// definition, `[a]: /u|c`, and no table's header. Every row written again
// then gets the pipe.
const UNFORESEEN: readonly Case[] = [
  {
    at: table("k¦|[a]: /u|c", "--|-|-", "1|2|3", "4|5|6"),
    operation: "deleteColumn",
    gives: table("|[a]: /u|c", "|-|-", "|2|3", "|5|6"),
  },
];

// With outer pipes, or a leading one, every line starts with a pipe
// already, and nothing is added.
const OUTER_PIPES: readonly Case[] = [
  {
    at: table("| Name¦ | Stock | Note |", "| --- | --- | --- |", "| apples | 3 | fresh |", "| pears | - | none |", "| plums | # | ripe |"),
    operation: "deleteColumn",
    gives: table("| Stock | Note |", "| --- | --- |", "| 3 | fresh |", "| - | none |", "| # | ripe |"),
  },
  {
    at: table("| Name¦ | Stock", "| --- | ---", "| pears | -", "| plums | 1."),
    operation: "deleteColumn",
    gives: table("| Stock |", "| --- |", "| -", "| 1."),
  },
  {
    at: table("| a¦ | b |", "| :-: | :-: |", "| 1 | 2 |"),
    operation: "alignNone",
    gives: table("| a | b |", "| - | :-: |", "| 1 | 2 |"),
  },
  {
    at: table("| Name | Value¦ |", "| --- | --- |", "| -- | 2 |", "| # | 3 |"),
    operation: "deleteColumn",
    gives: table("| Name |", "| --- |", "| -- |", "| # |"),
  },
];

test("the reported tables: each is still the table, drawn, with every cell's text", async ({ page }) => {
  await check(page, REPORTED);
});

test("the first column deleted: a row that would begin another block gets a leading pipe", async ({ page }) => {
  await check(page, FIRST_COLUMN);
});

test("a column deleted that leaves one: a row that is a rule, an underline or a mark alone gets a leading pipe", async ({ page }) => {
  await check(page, ONE_COLUMN);
});

test("an alignment cleared from a cell of one dash: the delimiter row gets a leading pipe", async ({ page }) => {
  await check(page, ALIGNED);
});

test("a header that would be read as something else: every row gets a leading pipe", async ({ page }) => {
  await check(page, UNFORESEEN);
});

test("tables with outer pipes are edited as before", async ({ page }) => {
  await check(page, OUTER_PIPES);
});

test("CRLF line endings: the same edits", async ({ page }) => {
  await check(page, [...REPORTED, ...FIRST_COLUMN.slice(0, 2), ...ALIGNED.slice(0, 2)], true);
});

/**
 * What a generated table's cells are made of, after its first column:
 * what begins a block, what nearly does, and plain text. None has a pipe.
 */
const TEXTS = [
  "-", "+", "*", "#", "##", "#######", "1.", "1)", "12.", ">", "```", "~~~", "--",
  "---", "==", "=", "***", "* * *", "___", "- x", "+ x", "* x", "# h", "1. x", "> q",
  "<div>", "</div>", "<br>", "<!-- c -->", "<?x", "<!X", "<a href='x'>", "<pre>",
  "[a]: /u", "[a]", "![i](x)", "-x", "#x", "1.x", "1", "a", "b c", "`x`", "*e*",
  "_", "\\-", "\\#", "&amp;", "    x", "\tx", ":-:", "-:", "",
] as const;

test("generated tables without a leading pipe: every column operation leaves the table, with every cell's text", async ({ page }) => {
  test.slow();
  const errors = await openHarness(page);
  const result = await page.evaluate(
    async ({ texts, tables }) => {
      // mulberry32, seeded: the same tables on every run.
      let seed = 252;
      const random = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)];
      const failures: string[] = [];
      let tried = 0;
      let made = 0;
      for (let n = 0; n < tables; n++) {
        const columns = 2 + Math.floor(random() * 3);
        const trail = random() < 0.3 ? " |" : "";
        const between = random() < 0.2 ? "|" : " | ";
        const marks = pick(["", "", "", "> ", "- "]);
        // What follows a list item's first line is indented as its text.
        const next = marks === "- " ? "  " : marks;
        // The first column is plain, and its delimiter cell no list
        // marker, so that the table is one as it is written; the columns
        // after it begin the rows once it is deleted.
        const row = (first: string, rest: readonly string[]) =>
          [first, ...rest].join(between) + trail;
        const rest = <T,>(from: readonly T[]) =>
          Array.from({ length: columns - 1 }, () => pick(from));
        const dashes = ["-", "--", "---", ":-", "-:", ":-:", ":--:"] as const;
        const lines = [
          marks + row(pick(["a", "Name", "x y"]), rest(texts).map((text) => text || "h")),
          next + row(pick(dashes.slice(1)), rest(dashes)),
          ...Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
            next + row(pick(["1", "b", "", "c d", "-x"]), rest(texts)),
          ),
        ];
        const markdown = `Before.\n\n${lines.join("\n")}\n\nAfter.\n`;
        window.harness.mount(markdown);
        await window.harness.rendered();
        const { view } = await window.harness.codeMirror();
        const drawn = () =>
          [...view.contentDOM.querySelectorAll(".cm-lp-table")].map((table) =>
            [...table.querySelectorAll("tr")].map((row) =>
              [...row.children].map((cell) => cell.textContent ?? ""),
            ),
          );
        const from = markdown.indexOf(lines[0]) + marks.length;
        const place = await window.harness.tablePlace(from);
        const before = drawn();
        // Only a table that is one as it is written: a generated row may
        // begin another block itself.
        if (
          !place ||
          place.rows !== lines.length ||
          place.columns !== columns ||
          before.length !== 1 ||
          before[0].length !== lines.length - 1
        )
          continue;
        tried++;
        for (let column = 0; column < columns; column++) {
          for (const operation of [
            "deleteColumn",
            "alignNone",
            "alignLeft",
            "alignRight",
            "alignCenter",
            "insertColumnLeft",
            "insertColumnRight",
          ]) {
            // An alignment is the delimiter row's alone: for the first
            // two columns, where the row's start is.
            if (operation.startsWith("align") && column > 1) continue;
            if (operation.startsWith("insert") && column > 0) continue;
            if (!(await window.harness.tableEdit(operation, from, column))) {
              // Declined only where it would change nothing.
              const { alignment } = (await window.harness.tablePlace(from, column)) ?? {};
              const same = operation === `align${alignment ? alignment[0].toUpperCase() + alignment.slice(1) : "None"}`;
              if (!same) failures.push(`${operation} ${column} declined:\n${lines.join("\n")}`);
              continue;
            }
            made++;
            await window.harness.rendered();
            const now = await window.harness.tablePlace(from);
            const after = drawn();
            const text = await window.harness.getMarkdown();
            const at = operation === "insertColumnLeft" ? column : column + 1;
            const want = operation.startsWith("insert")
              ? before[0].map((cells) => [...cells.slice(0, at), "", ...cells.slice(at)])
              : operation === "deleteColumn"
                ? before[0].map((cells) => cells.filter((_, i) => i !== column))
                : before[0];
            if (
              !now ||
              now.from !== place.from ||
              now.rows !== lines.length ||
              after.length !== 1 ||
              JSON.stringify(after[0]) !== JSON.stringify(want)
            )
              failures.push(`${operation} ${column}:\n${lines.join("\n")}\ngave:\n${text}`);
            view.dispatch({
              changes: { from: 0, to: view.state.doc.length, insert: markdown },
              selection: { anchor: 0 },
            });
          }
        }
      }
      return { failures, tried, made };
    },
    { texts: TEXTS, tables: 40 },
  );
  expect(result.failures).toEqual([]);
  // Most generated tables are tables, and most operations change them.
  expect(result.tried).toBeGreaterThan(30);
  expect(result.made).toBeGreaterThan(result.tried * 8);
  expect(errors).toEqual([]);
});
