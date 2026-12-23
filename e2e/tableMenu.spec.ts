import { expect, type Locator, type Page, test } from "@playwright/test";

// The table menu (src/editor/tableMenu.ts, and livePreview/tables.ts for a
// drawn table): right-click a table, drawn or as its markdown, or press
// the menu key or Shift+F10 with the caret in its markdown, and a menu of
// the table editor's operations opens for that cell
// (src/editor/tableEdit.ts). Each item changes the document exactly as
// tableEdit() does at that cell, in one undo step, leaves the caret where
// it was and a drawn table drawn, and gives the focus back to the editor.
// The webview's own context menu never opens on a table, and elsewhere
// nothing changes.
// e2e/tableMenuApp.spec.ts has the menu in the App: with tabs, and the
// unsaved marker.

declare global {
  interface Window {
    /** Each contextmenu event that reached the window: its default prevented? */
    contextMenus: boolean[];
  }
}

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // Last on the way up, so it sees what the editor did with the event.
  await page.addInitScript(() => {
    window.contextMenus = [];
    window.addEventListener("contextmenu", (e) => window.contextMenus.push(e.defaultPrevented));
  });
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
const doc = (...lines: string[]) => lines.join("\n");

/** A table of three columns, aligned none, centre and right, and two body rows. */
const TABLE = ["| a | b | c |", "| --- | :---: | ---: |", "| 1 | 2 | 3 |", "| 4 | 5 | 6 |"];
const TEXT = doc("Before.", "", ...TABLE, "", "After.", "");
/** The caret's place, away from the table: in `After.`, after `Af`. */
const CARET = TEXT.indexOf("After.") + 2;

/** Mount `markdown` with the caret at `caret`, and wait for it to draw. */
async function mount(page: Page, markdown: string, caret = 0) {
  await page.evaluate(
    async ({ markdown, caret }) => {
      window.harness.mount(markdown);
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: caret } });
      view.focus();
      await window.harness.rendered();
    },
    { markdown, caret },
  );
}

/** The editor as a test sees it. */
function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    const { main } = view.state.selection;
    const tables = view.contentDOM.querySelectorAll(".cm-lp-table");
    return {
      text: await window.harness.getMarkdown(),
      anchor: main.anchor,
      head: main.head,
      steps: undoDepth(view.state),
      focused: view.hasFocus,
      // The drawn tables, each as its rows' cells' text, with each cell's
      // alignment class, if it has one.
      drawn: [...tables].map((table) =>
        [...table.querySelectorAll("tr")].map((row) =>
          [...row.children].map((cell) => {
            const align = /cm-lp-table-(\w+)/.exec(cell.className)?.[1];
            return align ? `${cell.textContent}:${align}` : (cell.textContent ?? "");
          }),
        ),
      ),
    };
  });
}

/**
 * What tableEdit() makes of `markdown` with the caret at `caret`, for
 * `operation` at the cell at `pos`, or at its `column`: the editor after
 * it, as snapshot() has it.
 */
async function expected(
  page: Page,
  markdown: string,
  caret: number,
  operation: string,
  pos: number,
  column?: number,
) {
  await mount(page, markdown, caret);
  await page.evaluate(
    ({ operation, pos, column }) => window.harness.tableEdit(operation, pos, column),
    { operation, pos, column },
  );
  await page.evaluate(() => window.harness.rendered());
  return snapshot(page);
}

const menu = (page: Page) => page.getByRole("menu", { name: "Table" });

/** The menu's item named `name`: an operation's, or an alignment's. */
const item = (page: Page, name: string) =>
  menu(page).locator("button").filter({ hasText: new RegExp(`^✓?${name}$`) });

const LABELS: Record<string, string> = {
  insertRowAbove: "Insert row above",
  insertRowBelow: "Insert row below",
  deleteRow: "Delete row",
  insertColumnLeft: "Insert column left",
  insertColumnRight: "Insert column right",
  deleteColumn: "Delete column",
  alignLeft: "Left",
  alignCenter: "Centre",
  alignRight: "Right",
  alignNone: "None",
};

/** The drawn cell whose text is `text`. */
const drawnCell = (page: Page, text: string) =>
  page.locator(".cm-lp-table").locator("th, td").filter({ hasText: new RegExp(`^${text}$`) });

/** Where the character at `pos` is drawn, in the window. */
function coordsAt(page: Page, pos: number) {
  return page.evaluate(async (pos) => {
    const { view } = await window.harness.codeMirror();
    const at = view.coordsAtPos(pos, 1);
    if (!at) throw new Error(`nothing drawn at ${pos}`);
    return { x: at.left + 2, y: (at.top + at.bottom) / 2, bottom: at.bottom, left: at.left };
  }, pos);
}

/** Right-click the character at `pos` of the document's text. */
async function rightClickText(page: Page, pos: number) {
  const { x, y } = await coordsAt(page, pos);
  await page.mouse.click(x, y, { button: "right" });
}

/** The name of the menu item that has the focus, or null. */
function focusedItem(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector("#host, .doc-host:not([style*='none'])");
    const root = host?.firstElementChild?.shadowRoot;
    const active = root?.activeElement;
    return active?.closest(".cm-table-menu") ? (active.textContent ?? "").replace("✓", "") : null;
  });
}

/** Each enabled item of the open menu, by name. */
async function enabledItems(page: Page) {
  return menu(page)
    .locator("button:enabled")
    .evaluateAll((buttons) => buttons.map((b) => (b.textContent ?? "").replace("✓", "")));
}

/** The alignment items' names, with the checked one marked `*`. */
async function alignments(page: Page) {
  return menu(page)
    .getByRole("menuitemradio")
    .evaluateAll((items) =>
      items.map((i) => `${(i.textContent ?? "").replace("✓", "")}${i.getAttribute("aria-checked") === "true" ? "*" : ""}`),
    );
}

/** The table's cells in a cell's column: how a drawn table shows its alignment. */
interface Case {
  operation: string;
  /** The drawn cell right-clicked, by its text. */
  cell: string;
}

const EVERY: readonly Case[] = [
  { operation: "insertRowAbove", cell: "5" },
  { operation: "insertRowBelow", cell: "5" },
  { operation: "deleteRow", cell: "5" },
  { operation: "insertColumnLeft", cell: "5" },
  { operation: "insertColumnRight", cell: "5" },
  { operation: "deleteColumn", cell: "5" },
  { operation: "alignLeft", cell: "5" },
  // The column of `4` has no alignment: centre and right change it.
  { operation: "alignCenter", cell: "4" },
  { operation: "alignRight", cell: "4" },
  { operation: "alignNone", cell: "5" },
];

test("each item on a drawn table makes the table editor's edit at the cell clicked, in one undo step, with the table drawn and the caret where it was", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const { operation, cell } of EVERY) {
    const name = `${operation} on ${cell}`;
    // The cell's text is on its row's line: tableEdit() takes the row from
    // there, and the column given, as a drawn cell gives them.
    const pos = TEXT.indexOf(` ${cell} `) + 1;
    const column = ["1", "4"].includes(cell) ? 0 : ["2", "5"].includes(cell) ? 1 : 2;
    const want = await expected(page, TEXT, CARET, operation, pos, column);
    expect(want.text, name).not.toBe(TEXT);

    await mount(page, TEXT, CARET);
    await drawnCell(page, cell).click({ button: "right" });
    await expect(menu(page), name).toBeVisible();
    // Opening it changes nothing: the table is drawn, the caret is put.
    const open = await snapshot(page);
    expect(open.text, name).toBe(TEXT);
    expect([open.anchor, open.head], name).toEqual([CARET, CARET]);
    expect(open.drawn.length, name).toBe(1);

    await item(page, LABELS[operation]).click();
    await expect(menu(page), name).toHaveCount(0);
    const after = await snapshot(page);
    expect(after.text, name).toBe(want.text);
    expect(after.steps, name).toBe(1);
    // The caret is still in `After.`, after `Af`, wherever that is now.
    expect([after.anchor, after.head], name).toEqual([want.anchor, want.head]);
    expect(after.text.slice(after.head - 2, after.head + 4), name).toBe("After.");
    expect(after.focused, name).toBe(true);
    // Drawn, with the change.
    expect(after.drawn, name).toEqual(want.drawn);
    expect(after.drawn.length, name).toBe(1);

    await page.keyboard.press("Control+z");
    const undone = await snapshot(page);
    expect(undone.text, name).toBe(TEXT);
    expect(undone.steps, name).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("the items that can't apply to the cell are disabled, and the column's alignment is marked", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const all = Object.values(LABELS);
  await mount(page, TEXT, CARET);

  // A header cell: no row above it, and it can't be deleted.
  await drawnCell(page, "b").click({ button: "right" });
  expect(await enabledItems(page)).toEqual(all.filter((n) => n !== "Insert row above" && n !== "Delete row"));
  expect(await alignments(page)).toEqual(["Left", "Centre*", "Right", "None"]);
  await page.keyboard.press("Escape");

  // A body cell: everything; its column has no alignment.
  await drawnCell(page, "4").click({ button: "right" });
  expect(await enabledItems(page)).toEqual(all);
  expect(await alignments(page)).toEqual(["Left", "Centre", "Right", "None*"]);
  await page.keyboard.press("Escape");
  await drawnCell(page, "6").click({ button: "right" });
  expect(await alignments(page)).toEqual(["Left", "Centre", "Right*", "None"]);
  await page.keyboard.press("Escape");

  // The only column can't be deleted; `:---` is left.
  await mount(page, doc("Before.", "", "| x |", "| :--- |", "| 1 |", "", "After."), 0);
  await drawnCell(page, "1").click({ button: "right" });
  expect(await enabledItems(page)).toEqual(all.filter((n) => n !== "Delete column"));
  expect(await alignments(page)).toEqual(["Left*", "Centre", "Right", "None"]);
  await page.keyboard.press("Escape");
  await drawnCell(page, "x").click({ button: "right" });
  expect(await enabledItems(page)).toEqual(
    all.filter((n) => !["Insert row above", "Delete row", "Delete column"].includes(n)),
  );
  // The arrow keys, Home and End go over the disabled items.
  expect(await focusedItem(page)).toBe("Insert row below");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Insert column left");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  expect(await focusedItem(page)).toBe("None");
  await page.keyboard.press("Home");
  expect(await focusedItem(page)).toBe("Insert row below");
  await page.keyboard.press("End");
  expect(await focusedItem(page)).toBe("None");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Insert row below");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("in a read-only document every item is disabled, and Escape still closes the menu", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(async (text) => {
    window.harness.open("doc", text);
    await window.harness.editor("doc").setReadOnly(true);
    await window.harness.editor("doc").rendered();
  }, TEXT);
  await drawnCell(page, "5").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  expect(await enabledItems(page)).toEqual([]);
  await expect(menu(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.harness.editor("doc").getMarkdown())).toBe(TEXT);
  expect(errors).toEqual([]);
});

test("on the table's markdown, a right-click opens the menu for the cell under the pointer, and the caret stays", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // The caret in the cell `2`, so the table is its markdown.
  const caret = TEXT.indexOf(" 2 ") + 1;
  await mount(page, TEXT, caret);
  expect((await snapshot(page)).drawn).toEqual([]);

  // On the `5`: its row and column.
  const five = TEXT.indexOf(" 5 ") + 1;
  await rightClickText(page, five);
  await expect(menu(page)).toBeVisible();
  expect(await alignments(page)).toEqual(["Left", "Centre*", "Right", "None"]);
  const open = await snapshot(page);
  expect([open.anchor, open.head]).toEqual([caret, caret]);
  await item(page, "Delete row").click();
  await expect(menu(page)).toHaveCount(0);
  const after = await snapshot(page);
  expect(after.text).toBe(doc("Before.", "", ...TABLE.slice(0, 3), "", "After.", ""));
  expect([after.anchor, after.head]).toEqual([caret, caret]);
  expect(after.steps).toBe(1);
  expect(after.focused).toBe(true);
  expect(after.drawn).toEqual([]);

  // On the delimiter row, which is no body row.
  await rightClickText(page, TEXT.indexOf(":---:") + 2);
  await expect(menu(page)).toBeVisible();
  expect(await enabledItems(page)).toEqual(
    Object.values(LABELS).filter((n) => n !== "Insert row above" && n !== "Delete row"),
  );
  await item(page, "Insert column right").click();
  expect((await snapshot(page)).text).toBe(
    doc("Before.", "", "| a | b |  | c |", "| --- | :---: | --- | ---: |", "| 1 | 2 |  | 3 |", "", "After.", ""),
  );
  // Every right-click on the table had its default prevented.
  expect(await page.evaluate(() => window.contextMenus)).toEqual([true, true]);
  expect(errors).toEqual([]);
});

test("the menu key and Shift+F10 open the menu for the cell at the caret, and the keys choose an item", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const caret = TEXT.indexOf(" 5 ") + 1;
  await mount(page, TEXT, caret);
  const at = await coordsAt(page, caret);

  await page.keyboard.press("ContextMenu");
  await expect(menu(page)).toBeVisible();
  // Under the caret, with the focus on the first item.
  const box = await menu(page).boundingBox();
  expect(Math.abs((box?.x ?? 0) - at.left)).toBeLessThan(2);
  expect(Math.abs((box?.y ?? 0) - at.bottom)).toBeLessThan(2);
  expect(await focusedItem(page)).toBe("Insert row above");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Insert row below");
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  let now = await snapshot(page);
  expect(now.text).toBe(doc("Before.", "", ...TABLE, "|  |  |  |", "", "After.", ""));
  expect([now.anchor, now.head, now.steps, now.focused]).toEqual([caret, caret, 1, true]);

  // Shift+F10, then Escape: nothing changes, and the editor has the focus.
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  expect(await alignments(page)).toEqual(["Left", "Centre*", "Right", "None"]);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  now = await snapshot(page);
  expect([now.anchor, now.head, now.steps, now.focused]).toEqual([caret, caret, 1, true]);
  // Typing goes on in the editor.
  await page.keyboard.type("x");
  expect((await snapshot(page)).text).toContain("| 4 | x5 | 6 |");

  // Space picks too.
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("End");
  expect(await focusedItem(page)).toBe("None");
  await page.keyboard.press("Space");
  await expect(menu(page)).toHaveCount(0);
  expect((await snapshot(page)).text).toContain("| --- | --- | ---: |");

  // Off the table, neither key opens it.
  await page.evaluate(async (pos) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: pos } });
  }, 2);
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("ContextMenu");
  await page.waitForTimeout(100);
  await expect(menu(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

/**
 * Make the window `size`, and wait until the page has heard of it: a
 * webview sends `resize` when it next draws, which may be after a click
 * made at once, and would close a menu that click opened.
 */
async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** Mount the table, and right-click its `5`. */
async function openOnFive(page: Page, markdown = TEXT) {
  await mount(page, markdown, markdown.indexOf("After.") + 2);
  await drawnCell(page, "5").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test("Escape, Tab, a click elsewhere, a scroll, a resize and an edit to the table close the menu", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const before = { text: TEXT, anchor: CARET, head: CARET };
  const unchanged = async () => {
    const now = await snapshot(page);
    expect({ text: now.text, anchor: now.anchor, head: now.head }).toEqual(before);
    expect(now.drawn.length).toBe(1);
    return now;
  };

  // Escape and Tab give the focus back to the editor.
  for (const key of ["Escape", "Tab"]) {
    await openOnFive(page);
    await page.keyboard.press(key);
    await expect(menu(page), key).toHaveCount(0);
    expect((await unchanged()).focused, key).toBe(true);
  }

  // A click elsewhere: the click does what it does there.
  await openOnFive(page);
  const { x, y } = await coordsAt(page, 3);
  await page.mouse.click(x, y);
  await expect(menu(page)).toHaveCount(0);
  const clicked = await snapshot(page);
  expect([clicked.text, clicked.focused]).toEqual([TEXT, true]);
  expect(clicked.head).toBeLessThan(TEXT.indexOf("|"));

  // A scroll of the window, with the wheel.
  const long = TEXT + "More.\n".repeat(200);
  await openOnFive(page, long);
  await page.mouse.move(10, 10);
  await page.mouse.wheel(0, 120);
  await expect(menu(page)).toHaveCount(0);
  expect((await snapshot(page)).focused).toBe(true);

  // The window resized.
  await openOnFive(page);
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: size.width - 100, height: size.height });
  // The menu closes when the page hears of it.
  await expect(menu(page)).toHaveCount(0);
  expect((await unchanged()).focused).toBe(true);
  await resize(page, size);

  // An edit elsewhere leaves it open, and the item still acts on the cell
  // clicked; an edit to the table's text closes it.
  await openOnFive(page);
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: 0, insert: "Edited. " } });
  });
  await expect(menu(page)).toBeVisible();
  await item(page, "Delete row").click();
  expect((await snapshot(page)).text).toBe(
    doc("Edited. Before.", "", ...TABLE.slice(0, 3), "", "After.", ""),
  );
  await openOnFive(page);
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const at = view.state.doc.toString().indexOf("| 6 |") + 3;
    view.dispatch({ changes: { from: at, insert: "0" } });
  });
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(async () => (await snapshot(page)).focused).toBe(true);
  expect((await snapshot(page)).text).toContain("| 4 | 5 | 60 |");
  expect(errors).toEqual([]);
});

test("switching to another document closes the menu, and it doesn't come back", async ({ page }) => {
  const errors = await openHarness(page);
  await page.evaluate((text) => {
    window.harness.open("first", text);
    window.harness.open("second", "Second.\n");
    window.harness.show("first");
  }, TEXT);
  await page.evaluate(() => window.harness.editor("first").rendered());
  await drawnCell(page, "5").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await page.evaluate(() => window.harness.show("second"));
  await expect(menu(page)).toHaveCount(0);
  await page.evaluate(() => window.harness.show("first"));
  await page.waitForTimeout(100);
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.harness.editor("first").getMarkdown())).toBe(TEXT);
  expect(errors).toEqual([]);
});

test("the webview's own menu never opens on a table, and elsewhere nothing changes", async ({ page }) => {
  const errors = await openHarness(page);
  await mount(page, TEXT, CARET);
  const prevented = () => page.evaluate(() => window.contextMenus.splice(0));

  // A drawn cell, then the drawn table's edge, outside its cells: no menu
  // of either kind there.
  await drawnCell(page, "2").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  // The menu itself.
  await item(page, "Delete row").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  expect(await prevented()).toEqual([true, true]);
  await page.keyboard.press("Escape");
  const wrap = await page.locator(".cm-lp-table").boundingBox();
  if (!wrap) throw new Error("no drawn table");
  await page.mouse.click(wrap.x + 1, wrap.y + 1, { button: "right" });
  expect(await prevented()).toEqual([true]);
  await expect(menu(page)).toHaveCount(0);

  // A paragraph, with the caret or not: left alone.
  await rightClickText(page, 2);
  await rightClickText(page, CARET);
  expect(await prevented()).toEqual([false, false]);
  await expect(menu(page)).toHaveCount(0);
  expect((await snapshot(page)).text).toBe(TEXT);
  expect(errors).toEqual([]);
});

test("a table in a quote and in a list has the menu, drawn and as markdown", async ({ page }) => {
  const errors = await openHarness(page);
  const QUOTED = doc("Before.", "", "> Quote:", ">", "> | a | b |", "> | --- | --- |", "> | 1 | 2 |", "", "After.", "");
  const LISTED = doc("Before.", "", "- Item:", "", "  | a | b |", "  | --- | --- |", "  | 1 | 2 |", "", "After.", "");
  const ON_MARKER = doc("Before.", "", "- | a | b |", "  | --- | --- |", "  | 1 | 2 |", "", "After.", "");
  for (const text of [QUOTED, LISTED, ON_MARKER]) {
    const caret = text.indexOf("After.") + 2;
    for (const operation of ["insertRowBelow", "insertColumnLeft", "deleteColumn"]) {
      const name = `${operation} in ${JSON.stringify(text)}`;
      const want = await expected(page, text, caret, operation, text.indexOf("1 |"), 0);
      expect(want.text, name).not.toBe(text);
      await mount(page, text, caret);
      await drawnCell(page, "1").click({ button: "right" });
      await item(page, LABELS[operation]).click();
      const after = await snapshot(page);
      expect(after.text, name).toBe(want.text);
      expect([after.anchor, after.head, after.steps], name).toEqual([want.anchor, want.head, 1]);
      expect(after.drawn, name).toEqual(want.drawn);
      expect(after.drawn.length, name).toBe(1);
    }
    // As markdown, with the caret in it: the menu on the `2`.
    const two = text.indexOf("2 |");
    const want = await expected(page, text, two, "insertRowAbove", two);
    await mount(page, text, two);
    await rightClickText(page, two);
    await item(page, "Insert row above").click();
    const after = await snapshot(page);
    expect(after.text, text).toBe(want.text);
    expect([after.anchor, after.head, after.steps], text).toEqual([want.anchor, want.head, 1]);
  }
  expect(await page.evaluate(() => window.contextMenus.every((p) => p))).toBe(true);
  expect(errors).toEqual([]);
});

/** The colours an element is drawn in. */
function colours(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color, size: style.fontSize };
  });
}

test("the menu has the File menu's look and colours, light and dark, and its text size whatever the editor's", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // The editor's own text larger: the menu's stays.
  await page.evaluate(() => window.harness.setTextSize(24));
  // The File menu's: the design's menu colours, the item with the
  // focus in solid blue with white text.
  for (const [theme, background, outline, text] of [
    ["light", "rgb(255, 255, 255)", "rgb(206, 206, 206)", "rgb(43, 43, 43)"],
    ["dark", "rgb(31, 31, 31)", "rgb(69, 69, 69)", "rgb(227, 227, 227)"],
  ] as const) {
    await page.evaluate((theme) => window.harness.setTheme(theme), theme);
    await openOnFive(page);
    expect(await colours(menu(page)), theme).toEqual({ background, color: text, size: "13px" });
    const card = await menu(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        outline: style.borderTopColor,
        radius: style.borderTopLeftRadius,
        shadow: style.boxShadow,
      };
    });
    expect(card, theme).toEqual({
      outline,
      radius: "8px",
      shadow: "rgba(0, 0, 0, 0.36) 0px 2px 8px 0px",
    });
    expect(await colours(item(page, "Insert row above")), theme).toEqual({
      background: "rgb(15, 108, 189)",
      color: "rgb(255, 255, 255)",
      size: "13px",
    });
    expect((await colours(item(page, "Delete row"))).background, theme).toBe("rgba(0, 0, 0, 0)");
    // Each item a 24-pixel row, 4 pixels in from the card's sides, as wide
    // as the others, so the one under the pointer is marked across it.
    const rows = await menu(page)
      .locator("button")
      .evaluateAll((buttons) => {
        const card = buttons[0].closest(".cm-table-menu")!.getBoundingClientRect();
        return {
          widths: new Set(buttons.map((b) => b.getBoundingClientRect().width)).size,
          heights: [...new Set(buttons.map((b) => b.getBoundingClientRect().height))],
          inset: buttons[0].getBoundingClientRect().left - card.left,
        };
      });
    expect(rows, theme).toEqual({ widths: 1, heights: [24], inset: 5 });
    await page.keyboard.press("Escape");
  }
  expect(errors).toEqual([]);
});

test("at the window's edge the menu opens to the pointer's left or above it, or as near it as the window allows", async ({
  page,
}) => {
  const errors = await openHarness(page);
  /** Right-click the drawn cell `text`: where the pointer was, and the menu's box. */
  const rightClick = async (text: string) => {
    const cell = await drawnCell(page, text).boundingBox();
    if (!cell) throw new Error(`no cell ${text}`);
    // Whole pixels, as WebKit's events give them.
    const x = Math.round(cell.x + cell.width / 2);
    const y = Math.round(cell.y + cell.height / 2);
    await page.mouse.click(x, y, { button: "right" });
    const box = await menu(page).boundingBox();
    if (!box) throw new Error("no menu");
    await page.keyboard.press("Escape");
    return { x, y, box };
  };
  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1.5);
  // A wide middle column: the third is near a 600 px window's right edge.
  const wide = doc(
    "Before.",
    "",
    "| a | b | c |",
    "| --- | --- | --- |",
    `| 1 | ${"wide ".repeat(14)}| 3 |`,
    "",
    "After.",
  );

  // Room to the right and below: at the pointer.
  await resize(page, { width: 1000, height: 700 });
  await mount(page, TEXT, 0);
  let { x, y, box } = await rightClick("6");
  near(box.x, x);
  near(box.y, y);

  // No room below, but above: its bottom at the pointer.
  await mount(page, "Line.\n".repeat(13) + TEXT, 0);
  ({ x, y, box } = await rightClick("6"));
  expect(y + box.height).toBeGreaterThan(700);
  near(box.x, x);
  near(box.y + box.height, y);

  // No room to the right: its right edge at the pointer.
  await resize(page, { width: 600, height: 700 });
  await mount(page, wide, 0);
  ({ x, y, box } = await rightClick("3"));
  expect(x + box.width).toBeGreaterThan(600);
  near(box.x + box.width, x);
  near(box.y, y);

  // Room neither below nor above: against the window's bottom edge.
  await resize(page, { width: 600, height: 320 });
  await mount(page, TEXT, 0);
  ({ x, y, box } = await rightClick("6"));
  expect(y + box.height).toBeGreaterThan(320);
  expect(y - box.height).toBeLessThan(0);
  near(box.x, x);
  near(box.y + box.height, 320);
  expect(errors).toEqual([]);
});
