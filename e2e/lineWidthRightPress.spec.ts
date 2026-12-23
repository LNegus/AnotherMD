import { expect, type Page, test } from "@playwright/test";
import { activeTab, openTab, start } from "./appTabs.ts";
import type { Column, Row } from "./lineWidthPage.ts";
import { rust } from "./rust.ts";
import {
  chooseFrom,
  closeSettings,
  frames,
  openSettings,
  showCategory,
} from "./settingsScreen.ts";

// A right press beside the text column (src/editor/codemirror.ts,
// `pressBeside`): in the space either side of the column, at Narrow, Medium
// and Wide, and in the editor's padding at every width, Full width
// included, it leaves the caret and the selection as they are, and the
// context menu still opens (its event still fires, not cancelled), so that
// the menu acts on what was selected. Before, the browsers put the caret at
// a place of their own nearby: at a drawn table's height, on the blank line
// before the table; beside a selected word, at its line's end, with nothing
// left to copy. A left press there still puts the caret at the near end of
// the row (e2e/lineWidth.spec.ts has the rest of it), and a right press on
// a drawn table still opens the table's own menu. In the App on the model
// of the Rust commands (e2e/rust.ts).

declare global {
  interface Window {
    /** Each contextmenu event that reached the window: its default prevented? */
    besideMenus: boolean[];
  }
}

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const PAGE = "/e2e/lineWidthPage.ts";
type Helpers = typeof import("./lineWidthPage.ts");

const column = (page: Page): Promise<Column> =>
  page.evaluate(async (url) => ((await import(url)) as Helpers).column(), PAGE);

const rows = (page: Page, n: number): Promise<Row[]> =>
  page.evaluate(async ({ url, n }) => ((await import(url)) as Helpers).rows(n), {
    url: PAGE,
    n,
  });

type WidthName = "Narrow" | "Medium" | "Wide" | "Full width";

/** Choose a width as the user does: open the screen, choose, close it. */
async function chooseWidth(page: Page, name: WidthName) {
  await openSettings(page);
  await showCategory(page, "Editor");
  await chooseFrom(page, "Line width", name);
  await closeSettings(page);
  await frames(page);
}

/** The reported document: a paragraph, a table, then a quote, on line 9. */
const DOC =
  "# Probe\n\nA paragraph before the table, short.\n\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n\n> a quote\n";
const PATH = "/fake/probe.md";
const QUOTE_LINE = 9;
/** Where the quote's last word starts. */
const WORD = DOC.indexOf("quote");

/**
 * The App with the probe open at `width`, in a window 1,400 px wide, with
 * every contextmenu event that reaches the window noted: last on the way
 * up, so it sees what the editor did with the event.
 */
async function opened(page: Page, width: WidthName) {
  await page.setViewportSize({ width: 1400, height: 800 });
  errors = await start(page, {
    files: { [PATH]: DOC },
    init: () => {
      window.besideMenus = [];
      window.addEventListener("contextmenu", (e) => window.besideMenus.push(e.defaultPrevented));
    },
  });
  if (width !== "Medium") await chooseWidth(page, width);
  await openTab(page, PATH);
  await frames(page);
}

const menus = (page: Page) => page.evaluate(() => window.besideMenus);

const drawnTable = (page: Page) => page.locator(".editor-host:visible .cm-lp-table");

/** The drawn table's box. */
async function tableBox(page: Page) {
  const box = await drawnTable(page).boundingBox();
  if (!box) throw new Error("the table isn't drawn");
  return box;
}

/** A right press, down and up, at (`x`, `y`). */
const rightPress = (page: Page, x: number, y: number) =>
  page.mouse.click(x, y, { button: "right" });

/**
 * Where beside the text a press can be, from the left: beside the column
 * (not at Full width, where the column is the editor's whole width), and
 * in the editor's own padding.
 */
function besides(at: Column, full: boolean): [string, number][] {
  const padding: [string, number][] = [
    ["in the padding, left", at.hostLeft + 1],
    ["in the padding, right", at.hostRight - 1],
  ];
  return full
    ? padding
    : [
        ["beside the column, left", at.scrollerLeft + 30],
        ["beside the column, right", at.scrollerRight - 30],
        ...padding,
      ];
}

const middle = (row: Row) => (row.top + row.bottom) / 2;

for (const width of ["Narrow", "Medium", "Wide", "Full width"] as const) {
  test(`${width}: a right press beside the text leaves the caret and the selection where they were, and the context menu still opens`, async ({
    page,
  }) => {
    await opened(page, width);
    const at = await column(page);
    const full = width === "Full width";
    // At Narrow, Medium and Wide, room beside the column at 1,400 px.
    if (!full) expect(at.left - at.scrollerLeft).toBeGreaterThan(100);
    const [quote] = await rows(page, QUOTE_LINE);
    let menusBefore = 0;

    for (const [where, x] of besides(at, full)) {
      // The caret in the quote, inside its last word, and a right press
      // beside the text at the drawn table's height.
      await page.mouse.click(at.left + 1, middle(quote));
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowLeft");
      const caret = { anchor: WORD + 4, head: WORD + 4, focused: true };
      expect(await activeTab(page), where).toMatchObject(caret);
      const table = await tableBox(page);
      await rightPress(page, x, table.y + table.height / 2);
      // The menu's event, once, and not cancelled: the webview's menu opens.
      await expect.poll(() => menus(page), where).toEqual(Array(menusBefore + 1).fill(false));
      menusBefore += 1;
      expect(await activeTab(page), where).toMatchObject(caret);
      // The table is still drawn: the caret never went near it.
      await expect(drawnTable(page), where).toHaveCount(1);

      // The quote's last word selected, and a right press beside its line.
      await page.keyboard.press("End");
      await page.keyboard.press("Control+Shift+ArrowLeft");
      const word = { anchor: WORD + "quote".length, head: WORD, focused: true };
      expect(await activeTab(page), where).toMatchObject(word);
      await rightPress(page, x, middle(quote));
      await expect.poll(() => menus(page), where).toEqual(Array(menusBefore + 1).fill(false));
      menusBefore += 1;
      expect(await activeTab(page), where).toMatchObject(word);
    }

    // A left press beside the quote's line still puts the caret at the
    // near end of its row, as before.
    const [[, left], [, right]] = besides(at, full);
    await page.mouse.click(left, middle(quote));
    expect(await activeTab(page)).toMatchObject({
      anchor: quote.from,
      head: quote.from,
      focused: true,
    });
    await page.mouse.click(right, middle(quote));
    expect(await activeTab(page)).toMatchObject({
      anchor: quote.to,
      head: quote.to,
      focused: true,
    });

    // Nothing changed in the document, and nothing was written.
    expect(await activeTab(page)).toMatchObject({ doc: DOC });
    expect((await rust(page)).writes).toEqual([]);
  });
}

test("a right press on a drawn table still opens the table's own menu, with the caret where it was", async ({
  page,
}) => {
  await opened(page, "Medium");
  const [quote] = await rows(page, QUOTE_LINE);
  await page.mouse.click((await column(page)).left + 1, middle(quote));
  await page.keyboard.press("End");
  const caret = (await activeTab(page)).head;
  await drawnTable(page).locator("td").filter({ hasText: /^2$/ }).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Table" })).toBeVisible();
  expect(await activeTab(page)).toMatchObject({ anchor: caret, head: caret });
  // Its event cancelled, so the webview's own menu doesn't open.
  expect(await menus(page)).toEqual([true]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Table" })).toHaveCount(0);
  expect(await activeTab(page)).toMatchObject({ anchor: caret, head: caret, focused: true });
});
