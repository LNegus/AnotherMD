import { expect, type Page, test } from "@playwright/test";

// Tab into a later cell of an empty row, in a table written without a
// leading pipe (src/editor/tableEdit.ts, "A leading pipe for an empty
// row"). Such a row is ` | ` under `a | b`. Text typed after its pipe
// would make it ` | x`, which GFM reads as a leading pipe and one cell, so
// `x` would be in the first column. Tab and Shift+Tab into any cell of the
// row but its first give the row its leading pipe first, `|  | `, and what
// is typed there stays in that cell.
// A document is written here with `¦` for the caret, or `«` and `»` around
// the selection, and read back the same way.
// e2e/tableKeys.spec.ts has the keys in other tables.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
const doc = (...lines: string[]) => lines.join("\n");

/** `at` without its marks, and the selection they give. */
function marked(at: string) {
  const caret = at.indexOf("¦");
  if (caret >= 0) return { text: at.replace("¦", ""), anchor: caret, head: caret };
  const anchor = at.indexOf("«");
  return {
    text: at.replace("«", "").replace("»", ""),
    anchor,
    head: at.indexOf("»") - 1,
  };
}

/**
 * Mount `at`, with the selection its marks give and the focus. With
 * `crlf`, every line ends in CRLF in the file.
 */
async function start(page: Page, at: string, crlf = false) {
  const { text, anchor, head } = marked(at);
  await page.evaluate(
    async ({ markdown, anchor, head }) => {
      window.harness.mount(markdown);
      await window.harness.rendered();
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor, head } });
      view.focus();
      await window.harness.rendered();
    },
    { markdown: crlf ? text.replaceAll("\n", "\r\n") : text, anchor, head },
  );
}

/** The editor's document, with the selection marked. */
const shown = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { from, to } = view.state.selection.main;
    const text = view.state.doc.toString();
    return from === to
      ? `${text.slice(0, from)}¦${text.slice(from)}`
      : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
  });

/** Press `key`, and give the document as shown(). */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  return shown(page);
}

/** Type `text`, and give the document as shown(). */
async function type(page: Page, text: string) {
  await page.keyboard.type(text);
  return shown(page);
}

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

const TOP = ["Before.", "", "a | b", "--- | ---", "1 | 2"];

test("text typed into the second cell of a new row is in the second column", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP.slice(0, 4), "1 | ¦2", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "¦ | ", ""));
  expect(await steps(page)).toBe(1);
  // Into the second cell: the row gets its leading pipe, as a step of
  // its own.
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | ¦", ""));
  expect(await steps(page)).toBe(2);
  expect(await column(page)).toBe(1);
  expect(await type(page, "x")).toBe(doc(...TOP, "|  | x¦", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  // Undo: the typing, then the pipe, then the row.
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc(...TOP, "|  | ", ""));
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc(...TOP, " | ", ""));
  await page.keyboard.press("Control+z");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc(...TOP, ""));
  expect(await steps(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("one Ctrl+Z takes the pipe away again, with the caret back in the first cell", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, "¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | ¦", ""));
  expect(await steps(page)).toBe(1);
  expect(await press(page, "Control+z")).toBe(doc(...TOP, "¦ | ", ""));
  expect(await steps(page)).toBe(0);
  // Redo leaves the caret where the edit moves it from, as CodeMirror's
  // history has it: in the row's first cell, now between two pipes.
  expect(await press(page, "Control+y")).toBe(doc(...TOP, "| ¦ | ", ""));
  expect(await column(page)).toBe(0);
  expect(await steps(page)).toBe(1);
  expect(errors).toEqual([]);
});

test("three columns: each cell of the row holds what is typed in it, in any order", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["Before.", "", "a | b | c", "--- | --- | ---", "1 | 2 | 3"];
  await start(page, doc(...top.slice(0, 4), "1 | 2 | «3»", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "¦ |  | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "|  | ¦ | ", ""));
  expect(await column(page)).toBe(1);
  // The pipe is there now: the next moves change no text.
  const made = await steps(page);
  expect(await press(page, "Tab")).toBe(doc(...top, "|  |  | ¦", ""));
  expect(await column(page)).toBe(2);
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "|  | ¦ | ", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "| ¦ |  | ", ""));
  expect(await column(page)).toBe(0);
  expect(await press(page, "Tab")).toBe(doc(...top, "|  | ¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "|  |  | ¦", ""));
  expect(await steps(page)).toBe(made);
  // The last cell first, then the second, then the first.
  expect(await type(page, "z")).toBe(doc(...top, "|  |  | z¦", ""));
  expect(await column(page)).toBe(2);
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "|  | ¦ | z", ""));
  expect(await type(page, "y")).toBe(doc(...top, "|  | y¦ | z", ""));
  expect(await column(page)).toBe(1);
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "| ¦ | y | z", ""));
  expect(await type(page, "x")).toBe(doc(...top, "| x¦ | y | z", ""));
  expect(await column(page)).toBe(0);
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["x", "y", "z"],
  ]);
  // Only the middle cell: the first and the last stay empty.
  await start(page, doc(...top, "¦ |  | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "|  | ¦ | ", ""));
  expect(await type(page, "y")).toBe(doc(...top, "|  | y¦ | ", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["", "y", ""],
  ]);
  expect(errors).toEqual([]);
});

test("a row filled from its first cell has no leading pipe, as the table has none", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["Before.", "", "a | b | c", "--- | --- | ---", "1 | 2 | 3"];
  await start(page, doc(...top.slice(0, 4), "1 | 2 | «3»", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "¦ |  | ", ""));
  expect(await type(page, "4")).toBe(doc(...top, "4¦ |  | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | ¦ | ", ""));
  expect(await type(page, "5")).toBe(doc(...top, "4 | 5¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | ¦", ""));
  expect(await type(page, "6")).toBe(doc(...top, "4 | 5 | 6¦", ""));
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["4", "5", "6"],
  ]);
  // Into the first cell of an empty row, from the row above and back
  // from the second: nothing is added.
  await start(page, doc(...top.slice(0, 4), "1 | 2 | «3»", " |  | ", "7 | 8 | 9", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "¦ |  | ", "7 | 8 | 9", ""));
  expect(await steps(page)).toBe(0);
  expect(await press(page, "Shift+Tab")).toBe(doc(...top.slice(0, 4), "1 | 2 | «3»", " |  | ", "7 | 8 | 9", ""));
  expect(await steps(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("Shift+Tab into an empty row's last cell from the row below gives it the pipe too", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, " | ", "«3» | 4", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...TOP, "|  | ¦", "3 | 4", ""));
  expect(await steps(page)).toBe(1);
  expect(await column(page)).toBe(1);
  expect(await type(page, "x")).toBe(doc(...TOP, "|  | x¦", "3 | 4", ""));
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
    ["3", "4"],
  ]);
  // And on to the first cell, and back to the row above.
  await start(page, doc(...TOP, " | ", "«3» | 4", ""));
  await page.keyboard.press("Shift+Tab");
  expect(await press(page, "Shift+Tab")).toBe(doc(...TOP, "| ¦ | ", "3 | 4", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...TOP.slice(0, 4), "1 | «2»", "|  | ", "3 | 4", ""));
  expect(await steps(page)).toBe(1);
  expect(errors).toEqual([]);
});

test("a table with a trailing pipe and no leading one", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["Before.", "", "a | b |", "--- | --- |", "1 | 2 |"];
  await start(page, doc(...top.slice(0, 4), "1 | «2» |", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "¦ |  |", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "|  | ¦ |", ""));
  expect(await column(page)).toBe(1);
  expect(await type(page, "x")).toBe(doc(...top, "|  | x¦ |", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  expect(errors).toEqual([]);
});

test("in a quote and in a list item, the pipe goes after the marks", async ({ page }) => {
  const errors = await openHarness(page);
  const quote = ["Before.", "", "> a | b", "> --- | ---", "> 1 | 2"];
  await start(page, doc(...quote.slice(0, 4), "> 1 | «2»", "", "After.", ""));
  expect(await press(page, "Tab")).toBe(doc(...quote, "> ¦ | ", "", "After.", ""));
  expect(await press(page, "Tab")).toBe(doc(...quote, "> |  | ¦", "", "After.", ""));
  expect(await type(page, "x")).toBe(doc(...quote, "> |  | x¦", "", "After.", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  const item = ["Before.", "", "- a | b", "  --- | ---", "  1 | 2"];
  await start(page, doc(...item.slice(0, 4), "  1 | «2»", "", "After.", ""));
  expect(await press(page, "Tab")).toBe(doc(...item, "  ¦ | ", "", "After.", ""));
  expect(await press(page, "Tab")).toBe(doc(...item, "  |  | ¦", "", "After.", ""));
  expect(await type(page, "x")).toBe(doc(...item, "  |  | x¦", "", "After.", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  expect(errors).toEqual([]);
});

test("rows written by hand: one pipe alone, and fewer pipes than the header", async ({ page }) => {
  const errors = await openHarness(page);
  // A pipe with no spaces around it.
  await start(page, doc(...TOP, "¦|", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "| |¦", ""));
  expect(await type(page, "x")).toBe(doc(...TOP, "| |x¦", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
    ["", "x"],
  ]);
  // One pipe under three columns: its second cell is after the pipe.
  const top = ["Before.", "", "a | b | c", "--- | --- | ---", "1 | 2 | 3"];
  await start(page, doc(...top, "¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "|  | ¦", ""));
  expect(await type(page, "y")).toBe(doc(...top, "|  | y¦", ""));
  expect(await column(page)).toBe(1);
  expect(await drawn(page)).toEqual([
    ["a", "b", "c"],
    ["1", "2", "3"],
    ["", "y", ""],
  ]);
  // A row that has its leading pipe is read as it is written: its cells
  // are between its pipes, and nothing is added.
  await start(page, doc(...TOP, "| ¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | ¦", ""));
  expect(await steps(page)).toBe(0);
  expect(await press(page, "Shift+Tab")).toBe(doc(...TOP, "| ¦ | ", ""));
  expect(await column(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("Enter on the row still leaves the table, with its pipe or without", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, "¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | ¦", ""));
  expect(await press(page, "Enter")).toBe(doc(...TOP, "", "¦", ""));
  expect(await drawn(page)).toEqual([
    ["a", "b"],
    ["1", "2"],
  ]);
  // And Tab at its last cell, with text in it, adds the next row as the
  // table is written.
  await start(page, doc(...TOP, "|  | x¦", ""));
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | x", "¦ | ", ""));
  expect(errors).toEqual([]);
});

test("tables with a leading pipe: Tab through an empty row changes no text", async ({ page }) => {
  const errors = await openHarness(page);
  for (const [header, delimiter, row, stops] of [
    ["| a | b |", "| --- | --- |", "| 1 | «2» |", ["| ¦ |  |", "|  | ¦ |"]],
    ["| a | b", "| --- | ---", "| 1 | «2»", ["| ¦ | ", "|  | ¦"]],
  ] as const) {
    const top = ["Before.", "", header, delimiter];
    await start(page, doc(...top, row, ""));
    const filled = row.replace("«", "").replace("»", "");
    expect(await press(page, "Tab")).toBe(doc(...top, filled, stops[0], ""));
    expect(await steps(page)).toBe(1);
    expect(await press(page, "Tab")).toBe(doc(...top, filled, stops[1], ""));
    expect(await press(page, "Shift+Tab")).toBe(doc(...top, filled, stops[0], ""));
    expect(await press(page, "Tab")).toBe(doc(...top, filled, stops[1], ""));
    expect(await steps(page)).toBe(1);
    expect(await type(page, "x")).toBe(doc(...top, filled, stops[1].replace("¦", "x¦"), ""));
    expect(await column(page)).toBe(1);
    expect(await steps(page)).toBe(2);
  }
  expect(errors).toEqual([]);
});

test("CRLF line endings: the file gets the pipe and nothing else", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc(...TOP, "¦ | ", ""), true);
  expect(await press(page, "Tab")).toBe(doc(...TOP, "|  | ¦", ""));
  await page.keyboard.type("x");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
    doc(...TOP, "|  | x", "").replaceAll("\n", "\r\n"),
  );
  expect(errors).toEqual([]);
});

test("a read-only document: Tab moves into the cell, and no pipe is added", async ({ page }) => {
  const errors = await openHarness(page);
  const markdown = doc(...TOP, " | ", "");
  const result = await page.evaluate(async (markdown) => {
    window.harness.open("locked", markdown);
    await window.harness.editor("locked").rendered();
    await window.harness.editor("locked").setReadOnly(true);
    const { view } = await window.harness.codeMirrorOf("locked");
    const tab = (at: number, shiftKey = false) => {
      view.dispatch({ selection: { anchor: at } });
      view.focus();
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        code: "Tab",
        keyCode: 9,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      return `${event.defaultPrevented} ${view.state.selection.main.head - markdown.lastIndexOf(" | ")}`;
    };
    return {
      // From the row's first cell, and back from the document's end.
      forward: tab(markdown.lastIndexOf(" | ")),
      back: tab(markdown.length, true),
      text: await window.harness.editor("locked").getMarkdown(),
    };
  }, markdown);
  // After the pipe and its space, where the move went before.
  expect(result).toEqual({ forward: "true 3", back: "false 4", text: markdown });
  expect(errors).toEqual([]);
});

/** About 230,000 characters of short paragraphs, ending in a blank line. */
const FAR = `Intro\n\n${Array.from(
  { length: 6_000 },
  (_, i) => `Paragraph ${i}, a line of plain text.\n`,
).join("\n")}\n`;

test("far past the end of the syntax tree, Tab still gives the row its pipe, as one undo step", async ({ page }) => {
  // The key runs on a tree parsed from near the caret
  // (src/editor/markdownKeys.ts, "Parse from near the caret").
  const errors = await openHarness(page);
  for (const [at, shiftKey, gives] of [
    [doc("a | b", "--- | ---", "1 | 2", "¦ | ", ""), false, doc("a | b", "--- | ---", "1 | 2", "|  | ¦", "")],
    [doc("a | b", "--- | ---", " | ", "«3» | 4", ""), true, doc("a | b", "--- | ---", "|  | ¦", "3 | 4", "")],
  ] as const) {
    const { text, anchor, head } = marked(at);
    await page.goto("/e2e/harness.html");
    await page.waitForFunction(() => "harness" in window);
    const result = await page.evaluate(
      async ({ markdown, top, anchor, head, shiftKey }) => {
        window.harness.mount(markdown);
        await window.harness.rendered();
        const { view, syntaxTree, undoDepth } = await window.harness.codeMirror();
        // Without scrolling there, so that the parse stays near the top.
        view.dispatch({ selection: { anchor: top + anchor, head: top + head } });
        view.focus();
        const parsed = syntaxTree(view.state).length;
        const event = new KeyboardEvent("keydown", {
          key: "Tab",
          code: "Tab",
          keyCode: 9,
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        view.contentDOM.dispatchEvent(event);
        const { from } = view.state.selection.main;
        const doc = view.state.doc.toString();
        return {
          parsed,
          taken: event.defaultPrevented,
          sameTop: doc.startsWith(markdown.slice(0, top)),
          shown: `${doc.slice(top, from)}¦${doc.slice(from)}`,
          steps: undoDepth(view.state),
        };
      },
      { markdown: FAR + text, top: FAR.length, anchor, head, shiftKey },
    );
    // The tree stopped well short of the table.
    expect(result.parsed).toBeLessThan(FAR.length - 50_000);
    expect(result).toEqual({
      parsed: result.parsed,
      taken: true,
      sameTop: true,
      shown: gives,
      steps: 1,
    });
    await page.keyboard.press("Control+z");
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(FAR + text);
  }
  expect(errors).toEqual([]);
});
