import { expect, test } from "@playwright/test";
import {
  A,
  activeTab,
  answer,
  B,
  C,
  closeButton,
  emptyState,
  expectTabs,
  FILES,
  label,
  lines,
  newTab,
  openTab,
  prompt,
  reopen,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import {
  check,
  expectMarker,
  fileAt,
  heldReplies,
  holdReplies,
  letReplies,
  outside,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { D, E, startWithFive } from "./tabBar.ts";
import { closedIds, menuEntries, openTabMenu, pick, tabMenu, tabMenuItem } from "./tabMenu.ts";

// The tab menu's closes (src/TabMenu.tsx; src/document.ts, `closeTabs()`)
// in the real App, on the model of the Rust commands (e2e/rust.ts): Close,
// Close others, Close to the right, Close saved and Close all, from a tab
// that isn't the active one too. Each closes the tabs it names as it is
// picked, one at a time, left to right, each as its close button would:
// a tab with unsaved changes is shown and asked about, in Rust's dialog,
// which the model stands in for. Cancel, a failed save and a cancelled
// Save As stop it there. And the orders: a question held, a close held on
// its way back, a tab opened or typed into meanwhile, another item picked
// meanwhile.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** What the status line says once a tab stops the item `item`. */
const STOPPED = (item: string) =>
  `${item} stopped here: this tab and the tabs after it stay open, and the unsaved changes are still here.`;

test("Close closes the tab clicked, not the active one, as its close button does", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await pick(page, "B.md", "Close");
  await expectTabs(page, ["A.md", "C.md", "D.md", "[E.md]"]);
  await expect(label(page)).toHaveAttribute("title", E);
  expect(await closedIds(page)).toEqual([2]);
  // With unsaved changes, it asks: Cancel keeps it.
  await tab(page, "C.md").click();
  await typeAtEnd(page, "!");
  await tab(page, "E.md").click();
  await answer(page, "cancel");
  await pick(page, "C.md", "Close");
  expect(await waitForQuestions(page, 1)).toEqual(["C.md"]);
  await expectTabs(page, ["A.md", "[C.md •]", "D.md", "E.md"]);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  expect(await closedIds(page)).toEqual([2]);
});

test("Close others, from a tab that isn't the active one, closes every other tab, left to right, and the tab clicked is active", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await pick(page, "B.md", "Close others");
  await expectTabs(page, ["[B.md]"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(lines(page).first()).toHaveText("Original B");
  expect((await activeTab(page)).focused).toBe(true);
  await waitForCount(page, "closes", 4);
  expect(await closedIds(page)).toEqual([1, 3, 4, 5]);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.tabs).toEqual([2]);
  expect(model.active).toBe(2);
});

test("Close to the right closes the tabs after the one clicked: the tab clicked is active if the active tab closed, or else the active tab stays", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // E, the active tab, among them: C is active.
  await pick(page, "C.md", "Close to the right");
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
  await expect(label(page)).toHaveAttribute("title", C);
  await waitForCount(page, "closes", 2);
  expect(await closedIds(page)).toEqual([4, 5]);
  // The active tab, A, not among them: it stays active.
  await tab(page, "A.md").click();
  await pick(page, "B.md", "Close to the right");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(label(page)).toHaveAttribute("title", A);
  await waitForCount(page, "closes", 3);
  expect(await closedIds(page)).toEqual([4, 5, 3]);
  // On the last tab, it's disabled.
  await openTabMenu(page, "B.md");
  expect(await menuEntries(page)).toContain("Close to the right*");
  await page.keyboard.press("Escape");
});

test("Close saved closes every tab with nothing unsaved, leaves those with unsaved changes and one whose file has gone, and the active tab is as closing it alone would leave it", async ({
  page,
}) => {
  errors = await start(page, {
    files: { [A]: "Original A\n", [B]: "Original B\n", [C]: "Original C\n", [D]: "Original D\n", [E]: "Original E\n" },
  });
  await page.evaluate(() => (window.rustModel.restored = true));
  await watching(page);
  for (const path of [A, B, C, D, E]) await openTab(page, path);
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await tab(page, "E.md").click();
  await typeAtEnd(page, "!");
  // C's file goes: its tab counts as unsaved.
  await outside.remove(page, C);
  await check(page);
  await expectMarker(page, "C.md", "gone");
  // D, which closes, active.
  await tab(page, "D.md").click();
  await expectTabs(page, ["A.md •", "B.md", "C.md •", "[D.md]", "E.md •"]);

  await pick(page, "A.md", "Close saved");
  // D's place goes to the tab after it, as closing D alone would leave it.
  await expectTabs(page, ["A.md •", "C.md •", "[E.md •]"]);
  await waitForCount(page, "closes", 2);
  expect(await closedIds(page)).toEqual([2, 4]);
  expect((await rust(page)).questions).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original E!");
  // Every tab left has unsaved changes: Close saved is disabled.
  await openTabMenu(page, "C.md");
  expect(await menuEntries(page)).toContain("Close saved*");
  await page.keyboard.press("Escape");
  expect(await fileAt(page, C)).toBe(null);
});

test("Close all closes every tab, to the window with no tabs, and Reopen closed tab brings the files back in their places", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await pick(page, "C.md", "Close all");
  await expect(emptyState(page)).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await waitForCount(page, "closes", 5);
  expect(await closedIds(page)).toEqual([1, 2, 3, 4, 5]);
  expect((await rust(page)).tabs).toEqual([]);

  // Ctrl+Shift+T, four times, and the menu's own Reopen closed tab.
  await reopen(page);
  await expectTabs(page, ["[E.md]"]);
  await reopen(page);
  await expectTabs(page, ["[D.md]", "E.md"]);
  await reopen(page);
  await expectTabs(page, ["[C.md]", "D.md", "E.md"]);
  await pick(page, "E.md", "Reopen closed tab");
  await expectTabs(page, ["[B.md]", "C.md", "D.md", "E.md"]);
  await reopen(page);
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
  await expect(lines(page).first()).toHaveText("Original A");
  // None left.
  await pick(page, "B.md", "Reopen closed tab");
  await expect(status(page)).toHaveText("No closed tab to reopen");
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
});

test("each tab with unsaved changes is asked about in turn, shown: Save saves and closes it, Don't Save closes it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await openTab(page, C);
  await expectTabs(page, ["A.md •", "B.md", "Untitled •", "[C.md]"]);

  await answer(page, "save", "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await pick(page, "B.md", "Close all");
  // A first, shown while it is asked about.
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md", "Untitled •", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await page.evaluate(() => window.rustModel.release());
  await expect(emptyState(page)).toBeVisible();
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "Untitled"]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  expect(model.closes.map(({ result }) => result)).toEqual(["ok", "ok", "ok", "ok"]);
});

test("Cancel stops Close all there: that tab, shown, and the tabs after it stay open, the tabs closed before it stay closed, and the status line says why", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "C.md").click();
  await typeAtEnd(page, "!");
  await tab(page, "E.md").click();
  await answer(page, "cancel");
  await pick(page, "D.md", "Close all");
  expect(await waitForQuestions(page, 1)).toEqual(["C.md"]);
  await expectTabs(page, ["[C.md •]", "D.md", "E.md"]);
  await expect(status(page)).toHaveText(`Cancelled. ${STOPPED("Close all")}`);
  await expect(lines(page).first()).toHaveText("Original C!");
  await settle(page);
  expect(await closedIds(page)).toEqual([1, 2]);
  expect((await rust(page)).questions).toEqual(["C.md"]);
  // C can still change, and the closed ones come back.
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original C!?");
  await reopen(page);
  await expectTabs(page, ["[B.md]", "C.md •", "D.md", "E.md"]);
  await reopen(page);
  await expectTabs(page, ["[A.md]", "B.md", "C.md •", "D.md", "E.md"]);
});

test("a save that fails stops Close others there, and a cancelled Save As stops Close to the right", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await openTab(page, C);
  await page.evaluate(() => (window.rustModel.failNextWrite = "Permission denied"));
  await answer(page, "save");
  await pick(page, "C.md", "Close others");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expect(status(page)).toHaveText(
    `Save failed: ${A}: Permission denied. ${STOPPED("Close others")}`,
  );
  await expectTabs(page, ["[A.md •]", "B.md", "C.md"]);
  await settle(page);
  expect(await closedIds(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A\n");

  // An untitled tab at the end: B and C close, and its Save As is
  // cancelled.
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await savePick(page, null);
  await answer(page, "save");
  await pick(page, "A.md", "Close to the right");
  expect(await waitForQuestions(page, 2)).toEqual(["A.md", "Untitled"]);
  await expect(status(page)).toHaveText(
    `Save As cancelled: nothing was written. ${STOPPED("Close to the right")}`,
  );
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
  await expect(lines(page).first()).toHaveText("Draft");
  expect(await closedIds(page)).toEqual([2, 3]);
});

test("a tab with nothing unsaved whose file, Rust finds as it closes, no longer holds its text is asked about too", async ({
  page,
}) => {
  errors = await start(page);
  await watching(page);
  await openTab(page, A);
  await openTab(page, B);
  await check(page);
  // Changed since the last check, which hasn't told of it.
  await outside.change(page, B, "Someone else\n");
  await answer(page, "discard");
  await pick(page, "A.md", "Close all");
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expect(emptyState(page)).toBeVisible();
  const model = await rust(page);
  expect(model.closes).toEqual([
    { openId: 1, result: "ok" },
    { openId: 2, result: "kept" },
    { openId: 2, result: "ok" },
  ]);
  expect(await fileAt(page, B)).toBe("Someone else\n");
});

test("while a close of several tabs waits on a question, the menu's closes are disabled, so another item closes nothing twice and skips no question", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await openTab(page, C);
  await typeAtEnd(page, "!");
  await answer(page, "discard", "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await pick(page, "C.md", "Close all");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);

  // Rust's dialog is its own window, which the model has none of: the
  // page can still be used, and its menu opened.
  await openTabMenu(page, "B.md");
  expect(await menuEntries(page)).toEqual([
    "Close*",
    "Close others*",
    "Close to the right*",
    "Close saved*",
    "Close all*",
    "|",
    "Copy path",
    "Copy file name",
    "|",
    "Revert to saved*",
    "Reopen closed tab",
  ]);
  await tabMenuItem(page, "Close others").click({ force: true });
  await tabMenuItem(page, "Close all").click({ force: true });
  await expect(tabMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);

  await page.evaluate(() => window.rustModel.release());
  await expect(emptyState(page)).toBeVisible();
  const model = await rust(page);
  // Each asked about once, and closed once.
  expect(model.questions).toEqual(["A.md", "C.md"]);
  expect(model.closes.map(({ openId }) => openId)).toEqual([1, 2, 3]);
  // And the menu's closes work again.
  await openTab(page, A);
  await openTabMenu(page, "A.md");
  expect(await menuEntries(page)).toContain("Close all");
  await page.keyboard.press("Escape");
});

test("a tab opened while Close all is under way is never closed, and stays shown", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // Rust has closed A, and its answer is on its way back.
  await holdReplies(page, "close_document");
  await pick(page, "C.md", "Close all");
  await heldReplies(page, 1);
  await newTab(page);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "E.md", "[Untitled]"]);
  await holdReplies(page);
  await letReplies(page, ["close_document"]);
  await expectTabs(page, ["[Untitled]"]);
  await waitForCount(page, "closes", 5);
  expect(await closedIds(page)).toEqual([1, 2, 3, 4, 5]);
  await settle(page);
  await expectTabs(page, ["[Untitled]"]);
  expect((await rust(page)).documents.map(({ id }) => id)).toEqual([6]);
});

test("text typed into a tab after Close all was picked, before its turn, is asked about and never dropped; for Close saved, the tab stays", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await holdReplies(page, "close_document");
  await pick(page, "E.md", "Close all");
  await heldReplies(page, 1);
  // A is still there, read-only, until Rust's answer comes: B takes typing.
  await tab(page, "B.md").click();
  await typeAtEnd(page, "!");
  await expectTabs(page, ["A.md", "[B.md •]", "C.md", "D.md", "E.md"]);
  await answer(page, "cancel");
  await holdReplies(page);
  await letReplies(page, ["close_document"]);
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expect(status(page)).toHaveText(`Cancelled. ${STOPPED("Close all")}`);
  await expectTabs(page, ["[B.md •]", "C.md", "D.md", "E.md"]);
  await expect(lines(page).first()).toHaveText("Original B!");

  // Close saved: the same, and B, unsaved by its turn, stays unasked.
  await holdReplies(page, "close_document");
  await pick(page, "E.md", "Close saved");
  await heldReplies(page, 1);
  await tab(page, "D.md").click();
  await typeAtEnd(page, "?");
  await holdReplies(page);
  await letReplies(page, ["close_document"]);
  await expectTabs(page, ["B.md •", "[D.md •]"]);
  await settle(page);
  expect((await rust(page)).questions).toEqual(["B.md"]);
  expect(await closedIds(page)).toEqual([1, 3, 5]);
  await expect(lines(page).first()).toHaveText("Original D?");
});

test("a tab's close button pressed while Close others is under way closes it once, and Close others goes on past it", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await holdReplies(page, "close_document");
  await pick(page, "E.md", "Close others");
  await heldReplies(page, 1);
  // C, not reached yet, by its own close button: Rust closes it too, its
  // answer held as well.
  await closeButton(page, "C.md").click();
  await heldReplies(page, 2);
  await holdReplies(page);
  await letReplies(page, ["close_document", "close_document"]);
  await expectTabs(page, ["[E.md]"]);
  await waitForCount(page, "closes", 4);
  const ids = await closedIds(page);
  expect([...ids].sort()).toEqual([1, 2, 3, 4]);
  expect(new Set(ids).size).toBe(4);
  expect((await rust(page)).questions).toEqual([]);
  await expect(prompt(page)).toHaveCount(0);
});

test("a window close asked for while Close all waits on a question goes next, keeping the unsaved text, and Close all goes no further", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await openTab(page, C);
  await typeAtEnd(page, "?");
  await answer(page, "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await pick(page, "B.md", "Close all");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  // The window close waits for the question.
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
  await settle(page);
  expect((await rust(page)).closed).toBe(false);

  // Don't Save: A goes, then the window, with C's text kept, and B and C
  // never closed in Rust, so the next start brings them back.
  await page.evaluate(() => window.rustModel.release());
  await expect.poll(() => page.evaluate(() => window.rustModel.closed)).toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
  expect(model.kept.map(({ path, text }) => ({ path, text }))).toEqual([
    { path: C, text: "Original C?\n" },
  ]);
  expect(model.files).toEqual(FILES);
});
