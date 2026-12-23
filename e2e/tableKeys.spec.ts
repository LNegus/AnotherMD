import { expect, type Page, test } from "@playwright/test";

// Tab, Shift+Tab and Enter in a table's markdown (src/editor/tableEdit.ts,
// "The keys", bound by markdownKeys.ts). Tab and Shift+Tab go from cell to
// cell, selecting a cell's text or putting the caret in an empty one, and
// change no text; Tab after the last cell adds a row. Enter at a row's end
// adds a row below it, and on an empty last row leaves the table. Outside
// a table the keys do what they did.
// A document is written here with `¦` for the caret, or `«` and `»` around
// the selection, and read back the same way.
// e2e/tableEdit.spec.ts has the operations.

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

/** How many undo steps there are, and whether the editor has the focus. */
const status = (page: Page) =>
  page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    return { steps: undoDepth(view.state), focused: view.hasFocus };
  });

const text = (page: Page) => page.evaluate(() => window.harness.getMarkdown());

/**
 * Whether the editor takes `key` with the selection where it is: a
 * keydown it prevents the default of. One it doesn't is the browser's,
 * which for Tab moves the focus.
 */
const taken = (page: Page, key: string, shiftKey = false) =>
  page.evaluate(
    async ({ key, shiftKey }) => {
      const { view } = await window.harness.codeMirror();
      const event = new KeyboardEvent("keydown", {
        key,
        code: key,
        keyCode: key === "Tab" ? 9 : 13,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    },
    { key, shiftKey },
  );

const TABLE = ["| a | bb | c |", "| --- | --- | --- |", "| 1 |  | 3 |", "| 4 | 5 | 6 |", ""];
const lines = (index: number, to: string) =>
  doc(...TABLE.map((line, i) => (i === index ? to : line)));

test("Tab goes from cell to cell, past the delimiter row, and changes nothing", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, lines(0, "| a¦ | bb | c |"));
  expect(await press(page, "Tab")).toBe(lines(0, "| a | «bb» | c |"));
  // The selection's head is at its end, as a selection made by typing
  // Shift+End would have it.
  expect(
    await page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      const { anchor, head } = view.state.selection.main;
      return head > anchor;
    }),
  ).toBe(true);
  expect(await press(page, "Tab")).toBe(lines(0, "| a | bb | «c» |"));
  expect(await press(page, "Tab")).toBe(lines(2, "| «1» |  | 3 |"));
  // An empty cell: the caret, after its pipe and one space.
  expect(await press(page, "Tab")).toBe(lines(2, "| 1 | ¦ | 3 |"));
  expect(await press(page, "Tab")).toBe(lines(2, "| 1 |  | «3» |"));
  expect(await press(page, "Tab")).toBe(lines(3, "| «4» | 5 | 6 |"));
  expect(await press(page, "Tab")).toBe(lines(3, "| 4 | «5» | 6 |"));
  expect(await press(page, "Tab")).toBe(lines(3, "| 4 | 5 | «6» |"));
  expect(await status(page)).toEqual({ steps: 0, focused: true });
  expect(await text(page)).toBe(doc(...TABLE));
  expect(errors).toEqual([]);
});

test("Shift+Tab goes back the same way, and does nothing in the first cell", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, lines(3, "| 4 | 5 | 6¦ |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(3, "| 4 | «5» | 6 |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(3, "| «4» | 5 | 6 |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(2, "| 1 |  | «3» |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(2, "| 1 | ¦ | 3 |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(2, "| «1» |  | 3 |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(0, "| a | bb | «c» |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(0, "| a | «bb» | c |"));
  expect(await press(page, "Shift+Tab")).toBe(lines(0, "| «a» | bb | c |"));
  // In the first cell: nothing, and the focus stays in the editor.
  expect(await press(page, "Shift+Tab")).toBe(lines(0, "| «a» | bb | c |"));
  expect(await taken(page, "Tab", true)).toBe(true);
  expect(await shown(page)).toBe(lines(0, "| «a» | bb | c |"));
  expect(await status(page)).toEqual({ steps: 0, focused: true });
  expect(await text(page)).toBe(doc(...TABLE));
  expect(errors).toEqual([]);
});

test("Tab and Shift+Tab from between the cells, and from the delimiter row", async ({ page }) => {
  const errors = await openHarness(page);
  const cases: [at: string, key: string, gives: string][] = [
    // Before the leading pipe: the first cell is the next one.
    [lines(2, "¦| 1 |  | 3 |"), "Tab", lines(2, "| «1» |  | 3 |")],
    [lines(2, "¦| 1 |  | 3 |"), "Shift+Tab", lines(0, "| a | bb | «c» |")],
    // After the trailing pipe: the last cell is the one before.
    [lines(2, "| 1 |  | 3 |¦"), "Tab", lines(3, "| «4» | 5 | 6 |")],
    [lines(2, "| 1 |  | 3 |¦"), "Shift+Tab", lines(2, "| 1 |  | «3» |")],
    // In a cell, beside its text and inside it.
    [lines(0, "|¦ a | bb | c |"), "Tab", lines(0, "| a | «bb» | c |")],
    [lines(0, "| a | b¦b | c |"), "Tab", lines(0, "| a | bb | «c» |")],
    [lines(0, "| a | b¦b | c |"), "Shift+Tab", lines(0, "| «a» | bb | c |")],
    [lines(0, "| a | bb ¦| c |"), "Shift+Tab", lines(0, "| «a» | bb | c |")],
    // With a cell's text selected, backwards too, and with more.
    [lines(0, "| a | »bb« | c |"), "Tab", lines(0, "| a | bb | «c» |")],
    [lines(0, "| «a | bb» | c |"), "Tab", lines(0, "| a | bb | «c» |")],
    [lines(0, "| »a | bb« | c |"), "Tab", lines(0, "| a | «bb» | c |")],
    // From the delimiter row, which has no stop of its own.
    [lines(1, "| --- | -¦-- | --- |"), "Tab", lines(2, "| «1» |  | 3 |")],
    [lines(1, "| --- | -¦-- | --- |"), "Shift+Tab", lines(0, "| a | bb | «c» |")],
    [lines(0, "| a | bb | c¦ |"), "Tab", lines(2, "| «1» |  | 3 |")],
  ];
  for (const [at, key, gives] of cases) {
    // `»…«` is a selection made backwards: the head at its start.
    const backwards = at.includes("»") && at.indexOf("»") < at.indexOf("«");
    if (backwards) {
      const head = at.indexOf("»");
      const anchor = at.indexOf("«") - 1;
      await start(page, at.replace("»", "¦").replace("«", ""));
      await page.evaluate(
        async ({ anchor, head }) => {
          const { view } = await window.harness.codeMirror();
          view.dispatch({ selection: { anchor, head } });
        },
        { anchor, head },
      );
    } else await start(page, at);
    expect(await press(page, key), `${key} at ${JSON.stringify(at)}`).toBe(gives);
    expect(await status(page)).toEqual({ steps: 0, focused: true });
  }
  expect(errors).toEqual([]);
});

test("Tab in the last cell adds a row, as one undo step", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, lines(3, "| 4 | 5 | «6» |"));
  const added = doc(...TABLE.slice(0, 4), "| ¦ |  |  |", "");
  expect(await press(page, "Tab")).toBe(added);
  expect(await status(page)).toEqual({ steps: 1, focused: true });
  // The new row's cells are cells: typed text goes in the first, and Tab
  // goes on to the next.
  await page.keyboard.type("7");
  expect(await press(page, "Tab")).toBe(doc(...TABLE.slice(0, 4), "| 7 | ¦ |  |", ""));
  await page.keyboard.type("8");
  expect(await press(page, "Tab")).toBe(doc(...TABLE.slice(0, 4), "| 7 | 8 | ¦ |", ""));
  // Its last cell is the table's last: another row.
  expect(await press(page, "Tab")).toBe(
    doc(...TABLE.slice(0, 4), "| 7 | 8 |  |", "| ¦ |  |  |", ""),
  );
  // Each row is a step of its own, apart from the typing around it.
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc(...TABLE.slice(0, 4), "| 7 | 8 |  |", ""));
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc(...TABLE.slice(0, 4), "| 7 |  |  |", ""));
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc(...TABLE.slice(0, 4), "|  |  |  |", ""));
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc(...TABLE));
  expect(await status(page)).toEqual({ steps: 0, focused: true });
  expect(errors).toEqual([]);
});

test("Tab adds a row from the end of a table with no body row, and one at the document's end", async ({ page }) => {
  const errors = await openHarness(page);
  await start(page, doc("| a | b¦ |", "|---|---|"));
  expect(await press(page, "Tab")).toBe(doc("| a | b |", "|---|---|", "| ¦ |  |"));
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc("| a | b |", "|---|---|"));
  await start(page, doc("| a | b |", "|--¦-|---|"));
  expect(await press(page, "Tab")).toBe(doc("| a | b |", "|---|---|", "| ¦ |  |"));
  await start(page, doc("Text.", "", "| a | b |", "|---|---|", "| 1 | 2 |¦"));
  expect(await press(page, "Tab")).toBe(
    doc("Text.", "", "| a | b |", "|---|---|", "| 1 | 2 |", "| ¦ |  |"),
  );
  expect(errors).toEqual([]);
});

test("Enter at a row's end adds a row below it", async ({ page }) => {
  const errors = await openHarness(page);
  const cases: [at: string, gives: string][] = [
    // A middle row and the last.
    [lines(2, "| 1 |  | 3 |¦"), doc(...TABLE.slice(0, 3), "| ¦ |  |  |", ...TABLE.slice(3))],
    [lines(3, "| 4 | 5 | 6 |¦"), doc(...TABLE.slice(0, 4), "| ¦ |  |  |", "")],
    // The header's and the delimiter row's: the first body row.
    [lines(0, "| a | bb | c |¦"), doc(...TABLE.slice(0, 2), "| ¦ |  |  |", ...TABLE.slice(2))],
    [lines(1, "| --- | --- | --- |¦"), doc(...TABLE.slice(0, 2), "| ¦ |  |  |", ...TABLE.slice(2))],
    // With spaces after the row, before them and after.
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |¦  ", ""),
      doc("| a | b |", "|---|---|", "| 1 | 2 |  ", "| ¦ |  |", ""),
    ],
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |  ¦", ""),
      doc("| a | b |", "|---|---|", "| 1 | 2 |  ", "| ¦ |  |", ""),
    ],
    // A table that ends the document.
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |¦"),
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "| ¦ |  |"),
    ],
    // An empty row that isn't the last.
    [
      doc("| a | b |", "|---|---|", "|  |  |¦", "| 1 | 2 |", ""),
      doc("| a | b |", "|---|---|", "|  |  |", "| ¦ |  |", "| 1 | 2 |", ""),
    ],
  ];
  for (const [at, gives] of cases) {
    const name = `Enter at ${JSON.stringify(at)}`;
    await start(page, at);
    expect(await press(page, "Enter"), name).toBe(gives);
    expect(await status(page), name).toEqual({ steps: 1, focused: true });
    await page.keyboard.press("Control+z");
    expect(await text(page), name).toBe(marked(at).text);
    expect(await status(page), name).toEqual({ steps: 0, focused: true });
  }
  expect(errors).toEqual([]);
});

test("Enter on an empty last row leaves the table", async ({ page }) => {
  const errors = await openHarness(page);
  const cases: [at: string, gives: string][] = [
    // Anywhere in the row: in its first cell, where a new row has the
    // caret, in another, and at its end.
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "| ¦ |  |", ""),
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "", "¦", ""),
    ],
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "|  | ¦ |", ""),
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "", "¦", ""),
    ],
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "|  |  |¦", ""),
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "", "¦", ""),
    ],
    // With text after the table, and with the table at the document's end.
    [
      doc("| a | b |", "|---|---|", "| ¦ |  |", "", "After.", ""),
      doc("| a | b |", "|---|---|", "", "¦", "", "After.", ""),
    ],
    [
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "| ¦ |  |"),
      doc("| a | b |", "|---|---|", "| 1 | 2 |", "", "¦"),
    ],
    // A row of one pipe, and one with no outer pipes.
    [
      doc("| a | b |", "|---|---|", "|¦", ""),
      doc("| a | b |", "|---|---|", "", "¦", ""),
    ],
    [
      doc("a | b", "--- | ---", "1 | 2", "¦ | ", ""),
      doc("a | b", "--- | ---", "1 | 2", "", "¦", ""),
    ],
  ];
  for (const [at, gives] of cases) {
    const name = `Enter at ${JSON.stringify(at)}`;
    await start(page, at);
    expect(await press(page, "Enter"), name).toBe(gives);
    expect(await status(page), name).toEqual({ steps: 1, focused: true });
    // What is typed next is a paragraph after the table, not a row of it.
    await page.keyboard.type("x");
    const after = await page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      return window.harness.tablePlace(view.state.selection.main.head);
    });
    expect(after, name).toBeNull();
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    expect(await text(page), name).toBe(marked(at).text);
  }
  // Enter twice at the end of the last row: a row, and then out.
  await start(page, doc("| a | b |", "|---|---|", "| 1 | 2 |¦", "", "After.", ""));
  expect(await press(page, "Enter")).toBe(
    doc("| a | b |", "|---|---|", "| 1 | 2 |", "| ¦ |  |", "", "After.", ""),
  );
  expect(await press(page, "Enter")).toBe(
    doc("| a | b |", "|---|---|", "| 1 | 2 |", "", "¦", "", "After.", ""),
  );
  expect(await status(page)).toEqual({ steps: 2, focused: true });
  expect(errors).toEqual([]);
});

test("Enter elsewhere in a row is a line break, as before", async ({ page }) => {
  const errors = await openHarness(page);
  const cases: [at: string, gives: string][] = [
    [lines(2, "| 1 ¦|  | 3 |"), doc(...TABLE.slice(0, 2), "| 1 ", "¦|  | 3 |", ...TABLE.slice(3))],
    [lines(0, "¦| a | bb | c |"), doc("", "¦| a | bb | c |", ...TABLE.slice(1))],
    // A row with text, at the end of its last cell but before its pipe.
    // (The line break takes the spaces after the caret with it, as
    // CodeMirror's insertNewlineAndIndent does anywhere.)
    [lines(3, "| 4 | 5 | 6¦ |"), doc(...TABLE.slice(0, 3), "| 4 | 5 | 6", "¦|", "")],
    // An empty row that isn't the last, not at its end.
    [
      doc("| a | b |", "|---|---|", "| ¦ |  |", "| 1 | 2 |", ""),
      doc("| a | b |", "|---|---|", "| ", "¦|  |", "| 1 | 2 |", ""),
    ],
    // A selection, even at a row's end.
    [lines(3, "| 4 | 5 | «6 |»"), doc(...TABLE.slice(0, 3), "| 4 | 5 | ", "¦", "")],
  ];
  for (const [at, gives] of cases) {
    await start(page, at);
    expect(await press(page, "Enter"), `Enter at ${JSON.stringify(at)}`).toBe(gives);
  }
  // Shift+Enter is a line break at a row's end too.
  await start(page, lines(3, "| 4 | 5 | 6 |¦"));
  expect(await press(page, "Shift+Enter")).toBe(doc(...TABLE.slice(0, 4), "¦", ""));
  expect(errors).toEqual([]);
});

test("outside a table, Tab, Shift+Tab and Enter do what they did", async ({ page }) => {
  const errors = await openHarness(page);
  const around = (at: string) =>
    doc("A paragraph | with a pipe.", "", ...TABLE, "- item", at, "");
  // Tab and Shift+Tab are the browser's: the editor doesn't take them, and
  // the document and the selection stay as they are.
  for (const at of [
    doc("A para¦graph | with a pipe.", "", ...TABLE),
    doc("A paragraph | with a pipe.", "¦", ...TABLE),
    doc(...TABLE.slice(0, 4), "¦"),
    doc(...TABLE, "¦Text after a blank line."),
    doc("```", "| a | b |", "|---|---|", "| 1 ¦| 2 |", "```", ""),
    doc("    | a | b |", "    |---|---|", "    | 1 ¦| 2 |", ""),
    doc("| a | b |", "| 1 ¦| 2 |", ""),
  ]) {
    const name = JSON.stringify(at);
    await start(page, at);
    expect(await taken(page, "Tab"), name).toBe(false);
    expect(await taken(page, "Tab", true), name).toBe(false);
    expect(await shown(page), name).toBe(at);
    expect(await status(page), name).toEqual({ steps: 0, focused: true });
  }
  // In a table, the editor takes them.
  await start(page, lines(2, "| 1¦ |  | 3 |"));
  expect(await taken(page, "Tab")).toBe(true);
  expect(await taken(page, "Tab", true)).toBe(true);
  // Enter still continues a list, ends one on an empty item, and breaks a
  // line.
  await start(page, around("- one¦"));
  expect(await press(page, "Enter")).toBe(around(doc("- one", "- ¦")));
  expect(await press(page, "Enter")).toBe(around(doc("- one", "¦")));
  await start(page, doc("A para¦graph | with a pipe.", "", ...TABLE));
  expect(await press(page, "Enter")).toBe(doc("A para", "¦graph | with a pipe.", "", ...TABLE));
  await start(page, doc("> quoted¦", "", ...TABLE));
  expect(await press(page, "Enter")).toBe(doc("> quoted", "> ¦", "", ...TABLE));
  expect(errors).toEqual([]);
});

test("with a selection that leaves the table, the keys are declined", async ({ page }) => {
  // (The editor keeps one selection range: it doesn't turn on CodeMirror's
  // allowMultipleSelections. The keys decline more than one all the same.)
  const errors = await openHarness(page);
  // A selection from a table's row to the text after the table.
  const after = doc(...TABLE.slice(0, 3), "| 4 | 5 | «6 |", "", "After».");
  await start(page, after);
  expect(await taken(page, "Tab")).toBe(false);
  expect(await taken(page, "Tab", true)).toBe(false);
  expect(await shown(page)).toBe(after);
  // And one from the text before it to a row.
  const before = doc("«Before.", "", "| a | b» |", "|---|---|", "");
  await start(page, before);
  expect(await taken(page, "Tab")).toBe(false);
  expect(await taken(page, "Tab", true)).toBe(false);
  expect(await shown(page)).toBe(before);
  // Enter replaces the selection with a line break, as anywhere.
  expect(await press(page, "Enter")).toBe(doc("", "¦ |", "|---|---|", ""));
  expect(errors).toEqual([]);
});

test("a table without outer pipes: Tab fills a new row cell by cell", async ({ page }) => {
  const errors = await openHarness(page);
  const top = ["a | b | c", "--- | --- | ---", "1 | 2 | 3"];
  await start(page, doc(...top.slice(0, 2), "¦1 | 2 | 3", ""));
  expect(await press(page, "Tab")).toBe(doc(...top.slice(0, 2), "1 | «2» | 3", ""));
  expect(await press(page, "Tab")).toBe(doc(...top.slice(0, 2), "1 | 2 | «3»", ""));
  // A new row has no outer pipes either. Its first cell is at the line's
  // start, and its last after the last pipe.
  expect(await press(page, "Tab")).toBe(doc(...top, "¦ |  | ", ""));
  await page.keyboard.type("4");
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | ¦ | ", ""));
  await page.keyboard.type("5");
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | ¦", ""));
  await page.keyboard.type("6");
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | 6", "¦ |  | ", ""));
  // Back into the row above, and forward again into the empty one, and
  // through its three cells. Past its first, the row gets a leading pipe,
  // so that what is typed in a cell stays in it
  // (e2e/tableEmptyRow.spec.ts).
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "4 | 5 | «6»", " |  | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | 6", "¦ |  | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | 6", "|  | ¦ | ", ""));
  expect(await press(page, "Tab")).toBe(doc(...top, "4 | 5 | 6", "|  |  | ¦", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "4 | 5 | 6", "|  | ¦ | ", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...top, "4 | 5 | 6", "| ¦ |  | ", ""));
  // Enter at a row's end, and on the empty last row.
  await start(page, doc(...top.slice(0, 2), "1 | 2 | 3¦", ""));
  expect(await press(page, "Enter")).toBe(doc(...top, "¦ |  | ", ""));
  expect(await press(page, "Enter")).toBe(doc(...top, "", "¦", ""));
  // A row that is short of its last cell: the cell is typed after the
  // row's last pipe, so Tab stops there.
  await start(page, doc("a | b", "--- | ---", "«1» | ", "3 | 4", ""));
  expect(await press(page, "Tab")).toBe(doc("a | b", "--- | ---", "1 | ¦", "3 | 4", ""));
  expect(await press(page, "Tab")).toBe(doc("a | b", "--- | ---", "1 | ", "«3» | 4", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc("a | b", "--- | ---", "1 | ¦", "3 | 4", ""));
  expect(errors).toEqual([]);
});

test("rows with fewer cells than the header, and with more", async ({ page }) => {
  const errors = await openHarness(page);
  const rows = ["| a | b |", "|---|---|"];
  // Tab stops at the cells a row has, the ones GFM doesn't draw too.
  await start(page, doc(...rows, "| «1» |", "| 2 | 3 | 4 |", "|", "| 5 | 6 |", ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 1 |", "| «2» | 3 | 4 |", "|", "| 5 | 6 |", ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 1 |", "| 2 | «3» | 4 |", "|", "| 5 | 6 |", ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 1 |", "| 2 | 3 | «4» |", "|", "| 5 | 6 |", ""));
  // A row of one pipe has one place to type: after it.
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 1 |", "| 2 | 3 | 4 |", "|¦", "| 5 | 6 |", ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 1 |", "| 2 | 3 | 4 |", "|", "| «5» | 6 |", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...rows, "| 1 |", "| 2 | 3 | 4 |", "|¦", "| 5 | 6 |", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...rows, "| 1 |", "| 2 | 3 | «4» |", "|", "| 5 | 6 |", ""));
  // A new row has the header's cells, whatever the last row has.
  await start(page, doc(...rows, "| 2 | 3 | «4» |", ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| 2 | 3 | 4 |", "| ¦ |  |", ""));
  expect(errors).toEqual([]);
});

test("escaped pipes and code spans: a cell is selected whole", async ({ page }) => {
  const errors = await openHarness(page);
  const rows = ["| a \\| x | `p \\| q` | `r | s` |", "| - | - | - | - |"];
  await start(page, doc("¦| a \\| x | `p \\| q` | `r | s` |", rows[1], ""));
  expect(await press(page, "Tab")).toBe(doc("| «a \\| x» | `p \\| q` | `r | s` |", rows[1], ""));
  expect(await press(page, "Tab")).toBe(doc("| a \\| x | «`p \\| q`» | `r | s` |", rows[1], ""));
  expect(await press(page, "Tab")).toBe(doc("| a \\| x | `p \\| q` | «`r» | s` |", rows[1], ""));
  expect(await press(page, "Tab")).toBe(doc("| a \\| x | `p \\| q` | `r | «s`» |", rows[1], ""));
  expect(await press(page, "Tab")).toBe(doc(...rows, "| ¦ |  |  |  |", ""));
  expect(errors).toEqual([]);
});

test("CJK, emoji and combining marks: a selection is never inside a character", async ({ page }) => {
  const errors = await openHarness(page);
  const rows = ["| 名前 | 😀 絵文字 | é |", "| --- | --- | --- |", "| 東京 | 👨‍👩‍👧 | é |", "| ́x | 🇯🇵 |  |"];
  const row = (index: number, to: string) =>
    doc(...rows.map((line, i) => (i === index ? to : line)), "");
  await start(page, row(0, "¦| 名前 | 😀 絵文字 | é |"));
  expect(await press(page, "Tab")).toBe(row(0, "| «名前» | 😀 絵文字 | é |"));
  expect(await press(page, "Tab")).toBe(row(0, "| 名前 | «😀 絵文字» | é |"));
  expect(await press(page, "Tab")).toBe(row(0, "| 名前 | 😀 絵文字 | «é» |"));
  expect(await press(page, "Tab")).toBe(row(2, "| «東京» | 👨‍👩‍👧 | é |"));
  // Three people joined into one family: eight UTF-16 units, one character.
  expect(await press(page, "Tab")).toBe(row(2, "| 東京 | «👨‍👩‍👧» | é |"));
  expect(await press(page, "Tab")).toBe(row(2, "| 東京 | 👨‍👩‍👧 | «é» |"));
  // A cell whose text starts with a combining mark, which belongs to the
  // space before it: the selection starts before that space.
  expect(await press(page, "Tab")).toBe(row(3, "|« ́x» | 🇯🇵 |  |"));
  expect(await press(page, "Tab")).toBe(row(3, "| ́x | «🇯🇵» |  |"));
  expect(await press(page, "Tab")).toBe(row(3, "| ́x | 🇯🇵 | ¦ |"));
  expect(await press(page, "Shift+Tab")).toBe(row(3, "| ́x | «🇯🇵» |  |"));
  expect(await press(page, "Shift+Tab")).toBe(row(3, "|« ́x» | 🇯🇵 |  |"));
  expect(await press(page, "Shift+Tab")).toBe(row(2, "| 東京 | 👨‍👩‍👧 | «é» |"));
  // Typing over a selected cell replaces its text and nothing else.
  expect(await press(page, "Shift+Tab")).toBe(row(2, "| 東京 | «👨‍👩‍👧» | é |"));
  await page.keyboard.type("大阪");
  expect(await shown(page)).toBe(row(2, "| 東京 | 大阪¦ | é |"));
  // Enter at the end of a row of wide characters, and Tab in its last cell.
  await start(page, doc(...rows.slice(0, 3), "| ́x | 🇯🇵 |  |¦", ""));
  expect(await press(page, "Enter")).toBe(doc(...rows, "| ¦ |  |  |", ""));
  await start(page, doc(...rows.slice(0, 2), "| 東京 | 👨‍👩‍👧 | é¦ |"));
  expect(await press(page, "Tab")).toBe(doc(...rows.slice(0, 3), "| ¦ |  |  |"));
  expect(errors).toEqual([]);
});

test("a table in a quote and in a nested list item keeps its marks on a new row", async ({ page }) => {
  const errors = await openHarness(page);
  const quoted = ["> Quoted.", ">", "> | a | b |", "> | --- | --- |", "> | 1 | 2 |"];
  await start(page, doc(...quoted.slice(0, 4), "> | 1 | «2» |", "", "After.", ""));
  expect(await press(page, "Tab")).toBe(doc(...quoted, "> | ¦ |  |", "", "After.", ""));
  // Out of the table, and still in the quote.
  expect(await press(page, "Enter")).toBe(doc(...quoted, ">", "> ¦", "", "After.", ""));
  expect(await status(page)).toEqual({ steps: 2, focused: true });
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(doc(...quoted, "", "After.", ""));
  await start(page, doc(...quoted.slice(0, 4), "> | 1 | 2 |¦", "", "After.", ""));
  expect(await press(page, "Enter")).toBe(doc(...quoted, "> | ¦ |  |", "", "After.", ""));
  // Among the quote's marks, before the row: the row's first cell is next.
  await start(page, doc(...quoted.slice(0, 4), ">¦ | 1 | 2 |", ""));
  expect(await press(page, "Tab")).toBe(doc(...quoted.slice(0, 4), "> | «1» | 2 |", ""));
  expect(await press(page, "Shift+Tab")).toBe(doc(...quoted.slice(0, 2), "> | a | «b» |", ...quoted.slice(3), ""));

  // A table that starts on a nested item's marker's line.
  const nested = ["- outer", "  - | a | b |", "    | --- | --- |", "    | 1 | 2 |"];
  await start(page, doc(nested[0], "  - | a | b¦ |", ...nested.slice(2), "  - next", ""));
  expect(await press(page, "Tab")).toBe(doc(...nested.slice(0, 3), "    | «1» | 2 |", "  - next", ""));
  expect(await press(page, "Tab")).toBe(doc(...nested.slice(0, 3), "    | 1 | «2» |", "  - next", ""));
  expect(await press(page, "Tab")).toBe(doc(...nested, "    | ¦ |  |", "  - next", ""));
  // Out of the table, and still in the item: a blank line, and a line at
  // the item's indentation.
  expect(await press(page, "Enter")).toBe(doc(...nested, "", "    ¦", "  - next", ""));
  await page.keyboard.type("x");
  expect(
    await page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      return window.harness.tablePlace(view.state.selection.main.head);
    }),
  ).toBeNull();
  await start(page, doc(nested[0], "  - | a | b |¦", ...nested.slice(2), "  - next", ""));
  expect(await press(page, "Enter")).toBe(
    doc(...nested.slice(0, 3), "    | ¦ |  |", "    | 1 | 2 |", "  - next", ""),
  );

  // Two quotes deep in an ordered item.
  const deep = ["1. > > | a | b |", "   > > | --- | --- |"];
  await start(page, doc("1. > > | a | «b» |", deep[1], ""));
  expect(await press(page, "Tab")).toBe(doc(...deep, "   > > | ¦ |  |", ""));
  expect(await press(page, "Enter")).toBe(doc(...deep, "   > >", "   > > ¦", ""));
  expect(errors).toEqual([]);
});

test("CRLF line endings: a new row's line break is the file's", async ({ page }) => {
  const errors = await openHarness(page);
  const crlf = (...rows: string[]) => rows.join("\r\n");
  await start(page, lines(3, "| 4 | 5 | «6» |"), true);
  await page.keyboard.press("Tab");
  expect(await text(page)).toBe(crlf(...TABLE.slice(0, 4), "|  |  |  |", ""));
  expect(await shown(page)).toBe(doc(...TABLE.slice(0, 4), "| ¦ |  |  |", ""));
  await page.keyboard.type("7");
  // Out of the table from a new row at its end.
  await start(page, lines(3, "| 4 | 5 | 6 |¦"), true);
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe(crlf(...TABLE.slice(0, 4), "|  |  |  |", ""));
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe(crlf(...TABLE.slice(0, 4), "", "", ""));
  expect(await shown(page)).toBe(doc(...TABLE.slice(0, 4), "", "¦", ""));
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(crlf(...TABLE));
  expect(errors).toEqual([]);
});

test("a read-only document: Tab moves, and nothing is added", async ({ page }) => {
  const errors = await openHarness(page);
  const result = await page.evaluate(async (markdown) => {
    window.harness.open("locked", markdown);
    await window.harness.editor("locked").rendered();
    await window.harness.editor("locked").setReadOnly(true);
    const { view } = await window.harness.codeMirrorOf("locked");
    const key = (key: string, at: number) => {
      view.dispatch({ selection: { anchor: at } });
      view.focus();
      const event = new KeyboardEvent("keydown", {
        key,
        code: key,
        keyCode: key === "Tab" ? 9 : 13,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      const { from, to } = view.state.selection.main;
      return `${event.defaultPrevented} ${view.state.sliceDoc(from, to)}`;
    };
    const end = markdown.lastIndexOf("|") + 1;
    return {
      move: key("Tab", 3),
      last: key("Tab", end),
      enter: key("Enter", end).split(" ")[0],
      text: await window.harness.editor("locked").getMarkdown(),
    };
  }, doc("| a | b |", "|---|---|", "| 1 | 2 |"));
  expect(result).toEqual({
    move: "true b",
    // Taken, so the focus stays, and nothing is added.
    last: "true ",
    enter: "false",
    text: doc("| a | b |", "|---|---|", "| 1 | 2 |"),
  });
  expect(errors).toEqual([]);
});

/** About 230,000 characters of short paragraphs, ending in a blank line. */
const TOP = `Intro\n\n${Array.from(
  { length: 6_000 },
  (_, i) => `Paragraph ${i}, a line of plain text.\n`,
).join("\n")}\n`;

/**
 * `key` with the selection as `at` marks it, in a table that follows TOP,
 * far past where the parse has reached: what the document after TOP is
 * then, shown as shown(), and how far the tree reached before the key.
 * The key runs on a tree parsed from near the caret
 * (src/editor/markdownKeys.ts, "Parse from near the caret").
 */
async function far(page: Page, at: string, key: string, shiftKey = false) {
  const { text, anchor, head } = marked(at);
  // In a page not yet scrolled: a key scrolls to the caret, and WebKit
  // keeps the host's scroll position for the next document mounted, which
  // is then parsed up to there (e2e/markdownKeys.spec.ts).
  const errors = await openHarness(page);
  const result = await page.evaluate(
    async ({ markdown, top, anchor, head, key, shiftKey }) => {
      window.harness.mount(markdown);
      await window.harness.rendered();
      const { view, syntaxTree, undoDepth } = await window.harness.codeMirror();
      // Without scrolling there, so that the parse stays near the top.
      view.dispatch({ selection: { anchor: top + anchor, head: top + head } });
      view.focus();
      const parsed = syntaxTree(view.state).length;
      const event = new KeyboardEvent("keydown", {
        key,
        code: key,
        keyCode: key === "Tab" ? 9 : 13,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      const { from, to } = view.state.selection.main;
      const doc = view.state.doc.toString();
      return {
        parsed,
        taken: event.defaultPrevented,
        sameTop: doc.startsWith(markdown.slice(0, top)),
        shown:
          from === to
            ? `${doc.slice(top, from)}¦${doc.slice(from)}`
            : `${doc.slice(top, from)}«${doc.slice(from, to)}»${doc.slice(to)}`,
        steps: undoDepth(view.state),
      };
    },
    { markdown: TOP + text, top: TOP.length, anchor, head, key, shiftKey },
  );
  expect(result.sameTop).toBe(true);
  // The tree stopped well short of the table.
  expect(result.parsed).toBeLessThan(TOP.length - 50_000);
  expect(errors).toEqual([]);
  return { taken: result.taken, shown: result.shown, steps: result.steps };
}

test("far past the end of the syntax tree, the keys read the table at the caret", async ({ page }) => {
  expect(await far(page, lines(0, "| a¦ | bb | c |"), "Tab")).toEqual({
    taken: true,
    shown: lines(0, "| a | «bb» | c |"),
    steps: 0,
  });
  expect(await far(page, lines(2, "| «1» |  | 3 |"), "Tab", true)).toEqual({
    taken: true,
    shown: lines(0, "| a | bb | «c» |"),
    steps: 0,
  });
  expect(await far(page, lines(3, "| 4 | 5 | «6» |"), "Tab")).toEqual({
    taken: true,
    shown: doc(...TABLE.slice(0, 4), "| ¦ |  |  |", ""),
    steps: 1,
  });
  expect(await far(page, lines(2, "| 1 |  | 3 |¦"), "Enter")).toEqual({
    taken: true,
    shown: doc(...TABLE.slice(0, 3), "| ¦ |  |  |", ...TABLE.slice(3)),
    steps: 1,
  });
  expect(
    await far(page, doc(...TABLE.slice(0, 4), "| ¦ |  |  |", "", "After.", ""), "Enter"),
  ).toEqual({
    taken: true,
    shown: doc(...TABLE.slice(0, 4), "", "¦", "", "After.", ""),
    steps: 1,
  });
  // In a quote in a list item, where the parse from near the caret starts
  // at the list.
  expect(
    await far(page, doc("- > | a | b |", "  > |---|---|", "  > | 1 | 2 |¦", "", "After.", ""), "Enter"),
  ).toEqual({
    taken: true,
    shown: doc("- > | a | b |", "  > |---|---|", "  > | 1 | 2 |", "  > | ¦ |  |", "", "After.", ""),
    steps: 1,
  });
  // Outside a table there, the keys are declined as anywhere, and Enter
  // does what it did.
  expect(await far(page, doc(...TABLE, "After¦.", ""), "Tab")).toEqual({
    taken: false,
    shown: doc(...TABLE, "After¦.", ""),
    steps: 0,
  });
  expect(await far(page, doc(...TABLE, "- item¦", ""), "Enter")).toEqual({
    taken: true,
    shown: doc(...TABLE, "- item", "- ¦", ""),
    steps: 1,
  });
  expect(await far(page, lines(2, "| 1 ¦|  | 3 |"), "Enter")).toEqual({
    taken: true,
    shown: doc(...TABLE.slice(0, 2), "| 1 ", "¦|  | 3 |", ...TABLE.slice(3)),
    steps: 1,
  });
});

test("far past the tree, a new row is still an undo step apart from the typing before it", async ({ page }) => {
  const errors = await openHarness(page);
  const markdown = TOP + doc(...TABLE);
  const result = await page.evaluate(
    async ({ markdown, at }) => {
      window.harness.mount(markdown);
      await window.harness.rendered();
      const { view, syntaxTree, undoDepth } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: at } });
      view.focus();
      // A character typed, and Enter straight after it, in the same task.
      view.dispatch({
        changes: { from: at, insert: "x" },
        selection: { anchor: at + 1 },
        userEvent: "input.type",
      });
      const parsed = syntaxTree(view.state).length;
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
      return { parsed, steps: undoDepth(view.state), tail: view.state.sliceDoc(at - 13) };
    },
    { markdown, at: markdown.length - 1 },
  );
  expect(result.parsed).toBeLessThan(TOP.length - 50_000);
  // The row's end is where the typed character is, so Enter adds a row.
  expect(result.tail).toBe(doc("| 4 | 5 | 6 |x", "|  |  |  |", ""));
  expect(result.steps).toBe(2);
  await page.keyboard.press("Control+z");
  expect((await text(page)).endsWith(doc("| 4 | 5 | 6 |x", ""))).toBe(true);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(markdown);
  expect(errors).toEqual([]);
});

test("a long table: Tab at its end adds a row after its last, past the drawn lines", async ({ page }) => {
  const errors = await openHarness(page);
  const rows = Array.from({ length: 3_000 }, (_, i) => `| ${i} | row ${i} |`);
  const markdown = doc("| n | text |", "| --- | --- |", ...rows, "", "After.", "");
  const result = await page.evaluate(async (markdown) => {
    window.harness.mount(markdown);
    await window.harness.rendered();
    const { view } = await window.harness.codeMirror();
    const key = (key: string, at: number) => {
      view.dispatch({ selection: { anchor: at } });
      view.focus();
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code: key,
          keyCode: key === "Tab" ? 9 : 13,
          bubbles: true,
          cancelable: true,
        }),
      );
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(view.state.doc.lineAt(from).from, to);
    };
    // From the header, at the document's top, and from the last row.
    const first = key("Tab", 3);
    const last = key("Tab", markdown.indexOf("row 2999"));
    return {
      first,
      last,
      tail: view.state.sliceDoc(markdown.indexOf("| 2999 |")),
      place: await window.harness.tablePlace(3),
    };
  }, markdown);
  expect(result.first).toBe("| n | text");
  expect(result.last).toBe("| ");
  expect(result.tail).toBe(doc("| 2999 | row 2999 |", "|  |  |", "", "After.", ""));
  expect(result.place).toEqual(expect.objectContaining({ rows: 3_003, columns: 2 }));
  expect(errors).toEqual([]);
});
