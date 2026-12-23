import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, DISK_FULL, fullDisk } from "./appKeep.ts";
import {
  A,
  answer,
  B,
  expectTabs,
  FILES,
  label,
  lines,
  newTab,
  openTab,
  restart,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { choose, menuItem, menuTitle, openMenus } from "./menus.ts";
import { rust } from "./rust.ts";

// File > Exit (decided on 2026-12-07): Tauri's own `close` for the window
// (core:window:allow-close; src/files.ts, `closeWindow`), which Rust stops
// and decides exactly as it does a click on the window's close button. The
// model's `plugin:window|close` stands in for it, and makes the same
// request as `requestClose()`, the close button's. So Exit asks what the
// close button asks: nothing while every unsaved tab's text can be kept,
// and the next start brings every tab back (e2e/keepClose.spec.ts); and
// about each tab whose text couldn't be kept, where Cancel leaves the
// window open with every tab and its text (e2e/tabsQuit.spec.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const STAYS = "The window stays open, and the unsaved changes are still here.";
const NOT_KEPT = `The unsaved changes couldn't be kept: ${DISK_FULL}`;

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** A with "!" typed, B unedited and active, and an untitled tab with "Draft". */
async function threeTabs(page: Page) {
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md •", "[B.md]", "Untitled •"]);
}

test("Exit, from the keys, closes the window as its close button does: with several tabs it asks nothing, keeps every unsaved tab's text, and the next start brings the tabs back", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await threeTabs(page);

  // Alt+F, then End: Exit, the last item.
  await page.keyboard.press("Alt+f");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("End");
  await expect(menuItem(page, "Exit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(openMenus(page)).toHaveCount(0);

  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  // One close request, the close button's, which the page was told of.
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A!\n" },
    { path: null, text: "Draft" },
  ]);
  // Nothing written, and no document closed in Rust, which would remove
  // its copy.
  expect(model.writes).toEqual([]);
  expect(model.closes).toEqual([]);
  expect(model.files).toEqual(FILES);

  await restart(page);
  await expectTabs(page, ["A.md •", "[B.md]", "Untitled •"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");
});

test("Exit, when the unsaved text can't be kept, asks about each unsaved tab; Cancel keeps the window open with every tab and its text, and Exit again with Don't Save closes it", async ({
  page,
}) => {
  errors = await start(page, { init: [controlCalls, fullDisk] });
  await threeTabs(page);

  await answer(page, "cancel");
  await choose(page, "File", "Exit");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await waitForCount(page, "closeAnswers", 1);
  let model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.closed).toBe(false);
  expect(model.writes).toEqual([]);
  // Every tab stays, with its text; the one asked about is shown, and says
  // why, and every tab can change again.
  await expectTabs(page, ["[A.md •]", "B.md", "Untitled •"]);
  await expect(status(page)).toHaveText(`${NOT_KEPT}. ${STAYS}`);
  await expect(lines(page).first()).toHaveText("Original A!");
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Original A!+");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");

  // Again, Don't Save for both: the window closes, writing nothing.
  await answer(page, "discard", "discard");
  await menuTitle(page, "File").click();
  await menuItem(page, "Exit").click();
  await expect.poll(() => closed(page)).toBe(true);
  model = await rust(page);
  expect(model.windowCloses).toEqual([
    { label: "main", outcome: "webview" },
    { label: "main", outcome: "webview" },
  ]);
  expect(model.questions).toEqual(["A.md", "A.md", "Untitled"]);
  expect(model.closeAnswers).toEqual([
    { request: 1, close: false },
    { request: 2, close: true },
  ]);
  expect(model.files).toEqual(FILES);
  expect(model.writes).toEqual([]);
});

test("Exit with no tab open closes the window at once", async ({ page }) => {
  errors = await start(page);
  await choose(page, "File", "Exit");
  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
});
