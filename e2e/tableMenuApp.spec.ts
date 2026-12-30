import { expect, type Page, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  expectTabs,
  openTab,
  start,
  status,
  tab,
  waitForQuestions,
} from "./appTabs.ts";
import {
  check,
  fileAt,
  heldReplies,
  holdReplies,
  letReplies,
  notice,
  outside,
  RELOADED_ALONE,
  watching,
} from "./outsideTabs.ts";

// The table menu (src/editor/tableMenu.ts) in the real App, on the model
// of the Rust commands (e2e/rust.ts): an item's edit is
// the tab's own, so the tab has unsaved changes and Save writes it; a tab
// switch, by the keys or a click on a tab, closes the menu; and a
// right-click anywhere in the App but on a table is left to the webview,
// as before. And the orders in which the menu meets a reload by another
// program's change, and closing the tab: nothing the menu did is lost or
// written over, and an item never acts on a stale table.
// e2e/tableMenu.spec.ts has the menu itself.

declare global {
  interface Window {
    /** Each contextmenu event that reached the window: its default prevented? */
    contextMenus: boolean[];
  }
}

const TABLE_DOC = "Before.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n";

const menu = (page: Page) => page.getByRole("menu", { name: "Table" });
const drawnCell = (page: Page, text: string) =>
  page.locator(".cm-lp-table td").filter({ hasText: new RegExp(`^${text}$`) });

async function startWithTable(page: Page) {
  const errors = await start(page, {
    files: { [A]: TABLE_DOC, [B]: "Original B\n" },
    // Last on the way up, so it sees what the editor did with the event.
    init: () => {
      window.contextMenus = [];
      window.addEventListener("contextmenu", (e) => window.contextMenus.push(e.defaultPrevented));
    },
  });
  await watching(page);
  await openTab(page, A);
  await openTab(page, B);
  await tab(page, "A.md").click();
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(drawnCell(page, "3")).toBeVisible();
  return errors;
}

test("an item edits the active tab, which then has unsaved changes, and Save writes the edit", async ({
  page,
}) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(menu(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  // Still drawn, without the row.
  await expect(drawnCell(page, "3")).toHaveCount(0);
  await expect(drawnCell(page, "1")).toBeVisible();
  await page.keyboard.press("Control+s");
  await expectTabs(page, ["[A.md]", "B.md"]);
  expect(await page.evaluate((path) => window.rustModel.files[path], A)).toBe(
    "Before.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.\n",
  );
  expect(await page.evaluate(() => window.contextMenus)).toEqual([true]);
  expect(errors).toEqual([]);
});

test("Ctrl+Tab, Ctrl+Shift+Tab and a click on a tab close the menu, and it doesn't come back", async ({
  page,
}) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  // The focus is on the menu's first item: the App's keys still reach it.
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press("Control+Shift+Tab");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(drawnCell(page, "3")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);

  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md", "[B.md]"]);
  await expect(menu(page)).toHaveCount(0);
  await tab(page, "A.md").click();
  await expect(drawnCell(page, "3")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md]", "B.md"]);
  expect(await page.evaluate((path) => window.rustModel.files[path], A)).toBe(TABLE_DOC);
  expect(errors).toEqual([]);
});

test("a right-click anywhere in the App but on a table or a tab is left to the webview", async ({ page }) => {
  const errors = await startWithTable(page);
  await page.getByRole("button", { name: "New tab" }).click({ button: "right" });
  // A tab has a menu of its own (src/TabMenu.tsx), not the table's.
  await tab(page, "B.md").click({ button: "right" });
  await expect(page.locator(".tab-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tab-menu")).toHaveCount(0);
  await page.locator(".cm-line").filter({ hasText: "After." }).click({ button: "right" });
  await expect(menu(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.contextMenus)).toEqual([false, true, false]);
  await expectTabs(page, ["[A.md]", "B.md"]);
  expect(errors).toEqual([]);
});

/** The text of the active tab's editor. */
function editorText(page: Page) {
  return page.evaluate(async () => {
    const { viewIn } = await import("../src/editor/codemirror.ts");
    const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
      (h) => h.style.display !== "none",
    );
    return host ? (viewIn(host)?.view.state.doc.toString() ?? null) : null;
  });
}

/** TABLE_DOC with a line added after `Before.`, away from the table. */
const ADDED = TABLE_DOC.replace("Before.\n", "Before.\nAdded outside.\n");

test("a reload of a change away from the table leaves the menu open, and its item acts on the reloaded table", async ({
  page,
}) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await outside.change(page, A, ADDED);
  await check(page);
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expect(menu(page)).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  expect(await editorText(page)).toBe(ADDED.replace("| 3 | 4 |\n", ""));
  await expectTabs(page, ["[A.md •]", "B.md"]);
  expect(errors).toEqual([]);
});

test("a reload of a change to the table closes the menu, and gives the editor the focus", async ({ page }) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  const changed = TABLE_DOC.replace("| 3 | 4 |", "| 3 | 5 |");
  await outside.change(page, A, changed);
  await check(page);
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator(".editor-host:visible .cm-content")).toBeFocused();
  expect(await editorText(page)).toBe(changed);
  await expectTabs(page, ["[A.md]", "B.md"]);
  expect(errors).toEqual([]);
});

test("an item picked while a reload is on its way changes nothing, and the reload lands whole", async ({
  page,
}) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  // Rust has read the changed file for the reload; the App hasn't heard.
  await holdReplies(page, "reload_document");
  await outside.change(page, A, ADDED);
  await check(page);
  await heldReplies(page, 1);
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(menu(page)).toHaveCount(0);
  // The App holds the tab read-only for the reload, as it does for typing
  // (src/document.ts, hold), so the item made no edit.
  expect(await editorText(page)).toBe(TABLE_DOC);
  await letReplies(page, ["reload_document"]);
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect(await editorText(page)).toBe(ADDED);
  await expectTabs(page, ["[A.md]", "B.md"]);
  // Now it can: the menu acts on the reloaded table.
  await holdReplies(page);
  await drawnCell(page, "3").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  expect(await editorText(page)).toBe(ADDED.replace("| 3 | 4 |\n", ""));
  await expectTabs(page, ["[A.md •]", "B.md"]);
  expect(await fileAt(page, A)).toBe(ADDED);
  expect(errors).toEqual([]);
});

test("a change on disk after an item's edit asks, and never reloads over the edit", async ({ page }) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert row below" }).click();
  await expectTabs(page, ["[A.md •]", "B.md"]);
  const edited = TABLE_DOC.replace("| 3 | 4 |\n", "| 3 | 4 |\n|  |  |\n");
  expect(await editorText(page)).toBe(edited);
  await outside.change(page, A, ADDED);
  await check(page);
  await expect(notice(page)).toBeVisible();
  await page.waitForTimeout(300);
  expect(await editorText(page)).toBe(edited);
  expect(errors).toEqual([]);
});

test("Ctrl+W with the menu open closes a clean tab; for one an item changed, an item picked while Rust asks changes nothing", async ({
  page,
}) => {
  const errors = await startWithTable(page);
  await drawnCell(page, "3").click({ button: "right" });
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["[B.md]"]);
  await expect(menu(page)).toHaveCount(0);

  await openTab(page, A);
  await expect(drawnCell(page, "3")).toBeVisible();
  await drawnCell(page, "3").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  const edited = TABLE_DOC.replace("| 3 | 4 |\n", "");
  await answer(page, "cancel");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await drawnCell(page, "1").click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Control+w");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  // Rust's question is its own window, which in the App takes the focus
  // and so closes the menu; the model has no window. The tab is read-only
  // while it asks (src/document.ts), so the item changes nothing that the
  // answer could then drop.
  await page.getByRole("menuitem", { name: "Insert row below" }).click();
  expect(await editorText(page)).toBe(edited);
  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["B.md", "[A.md •]"]);
  expect(await editorText(page)).toBe(edited);
  // And it can change again.
  await drawnCell(page, "1").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert row below" }).click();
  expect(await editorText(page)).toBe(edited.replace("| 1 | 2 |\n", "| 1 | 2 |\n|  |  |\n"));
  expect(await fileAt(page, A)).toBe(TABLE_DOC);
  expect(errors).toEqual([]);
});
