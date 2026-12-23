import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  answer,
  B,
  closeButton,
  expectAsked,
  expectTabs,
  FILES,
  flags,
  lines,
  marker,
  openTab,
  prompt,
  restart,
  rustTabs,
  savePick,
  start,
  status,
  tab,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  answerPrompt,
  check,
  checkBetween,
  expectMarker,
  fileAt,
  notice,
  noticeButton,
  outside,
  QUIET_MS,
  RELOADED,
  RELOADED_ALONE,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A tab whose file another program moves or deletes: its text is nowhere
// else now, so the tab counts as having unsaved changes, its text is kept,
// and the notice offers Save As. The real App on the model of the Rust
// commands (e2e/rust.ts), as e2e/outsideReload.spec.ts is. Rust tells of a
// file that has gone at the first check to find nothing there, once it has
// looked again 100 ms later and still found nothing (decided on
// 2026-11-17), so that an editor's save by delete and write is a change,
// not a delete.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const CHANGED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;

/** The App, watching, with A open and unedited. */
async function openedA(page: Page, restarts = false) {
  errors = await start(page, { init: controlCalls, restarts });
  await watching(page);
  await openTab(page, A);
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

const alert = (page: Page) => page.getByRole("alert");

/** Rust's close request; resolves once the window has closed. */
async function closeWindow(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
}

test("a file deleted: the tab counts as unsaved, with the marker, the notice and the window title, its text is kept without an edit, and closing it asks", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await tab(page, "A.md").click();
  await outside.remove(page, A);
  // Gone at the first check to find nothing, which looks twice.
  const looks = (await rust(page)).lookingAgain;
  await check(page);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "gone", after: 0 },
  ]);
  expect((await rust(page)).lookingAgain).toBe(looks + 1);

  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect(notice(page).getByRole("button")).toHaveText([
    "Save As…",
    "Keep this text",
  ]);
  await expectMarker(page, "A.md", "gone");
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(marker(page)).toBeVisible();
  await expect(lines(page).first()).toHaveText("Original A");
  // Rust hears, and titles the window with it.
  await expect.poll(() => flags(page)).toEqual({ 1: true, 2: false });
  await expect
    .poll(async () => (await rustTabs(page)).title)
    .toBe("• A.md — AnotherMD");
  // Kept straight away, with no edit to prompt it, and without waiting
  // for the 1 s pause that typing waits for.
  await expect
    .poll(() => copies(page), { timeout: 500 })
    .toEqual([{ path: A, text: "Original A\n" }]);
  expect(await reloads(page)).toEqual([]);

  // Closing the tab asks: Cancel keeps it, with everything as it was.
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(status(page)).toContainText("The tab stays open");
  await expect(alert(page)).toHaveText(GONE("A.md"));
  // Don't Save closes it, and its copy goes.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await expectCopies(page, []);
  await expect(notice(page)).toHaveCount(0);
  expect(await fileAt(page, A)).toBe(null);
});

test("a tab whose file went, in the background, shows only its markers until it's active", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await expectMarker(page, "A.md", "gone");
  await expect(notice(page)).toHaveCount(0);
  await tab(page, "A.md").click();
  await expect(alert(page)).toHaveText(GONE("A.md"));
});

test("closing the window keeps a deleted file's tab, and starting again brings it back, saying its file has gone", async ({
  page,
}) => {
  await openedA(page, true);
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  // At once, before the pause has kept it: the close keeps it.
  await closeWindow(page);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  await restart(page);

  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText("1 tab came back with unsaved changes");
  // The checks find it gone, and say so as for any tab.
  await expect(alert(page)).toHaveText(GONE("A.md"), {
    timeout: 3 * QUIET_MS,
  });
  await expectMarker(page, "A.md", "gone");
  expect(await fileAt(page, A)).toBe(null);
  // Save asks, as it does: Save anyway makes the file again.
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await answerPrompt(page, "Save anyway");
  await expectSaved(status(page), 11);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectCopies(page, []);
  expect(await fileAt(page, A)).toBe("Original A\n");
});

test("putting the file back as it was takes nothing back: the tab stays unsaved, with its copy, and its notice offers Reload, which asks, and Keep this text", async ({
  page,
}) => {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);

  await outside.putBack(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect(noticeButton(page, "Reload")).toBeVisible();
  await expect(noticeButton(page, "Keep this text")).toBeVisible();
  await expectMarker(page, "A.md", "changed");
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => flags(page)).toEqual({ 1: true });
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await reloads(page)).toEqual([]);
  // Reload asks, and agreed to, settles it: nothing unsaved, no notice.
  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await answerPrompt(page, "Reload");
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(marker(page)).toHaveCount(0);
  await expect.poll(() => flags(page)).toEqual({ 1: false });
  // The copy goes with the tab, whose close reads the file.
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.closedAs).toEqual(["unchanged"]);
  expect(await copies(page)).toEqual([]);
});

test("a deleted file's tab that was edited keeps its unsaved changes when the file comes back as it was, and Save then writes them without asking", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);

  await outside.putBack(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  // The file is as the tab knew it, so Save has nothing to ask.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectCopies(page, []);
  // And an unedited one that is edited, then undone, while its file is
  // gone still counts as unsaved.
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.type("?");
  await page.keyboard.press("Backspace");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
});

test("putting it back changed gives the changed notice, and Reload asks, even if the tab wasn't edited", async ({
  page,
}) => {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await outside.change(page, A, "Back, with other text\n");
  await check(page);

  await expect(alert(page)).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await expect(notice(page).getByRole("button")).toHaveText([
    "Reload",
    "Keep this text",
  ]);
  await expectMarker(page, "A.md", "changed");
  // Still unsaved: its text is in no file.
  await expectTabs(page, ["[A.md •]"]);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");

  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await answerPrompt(page, "Cancel");
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Back, with other text");
  await expect(status(page)).toHaveText(RELOADED);
  await expectTabs(page, ["[A.md]"]);
  // A reload removes no copy: it holds the reloaded text after the pause.
  await expectCopies(page, [{ path: A, text: "Back, with other text\n" }]);
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => flags(page)).toEqual({ 1: false });
  // The text it had is one undo away.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
});

test("a file deleted and written again, as an editor's save can do, is a change, not a delete: missing at a check's first look and back by its second, and with no look in between", async ({
  page,
}) => {
  await openedA(page);
  // Deleted, seen missing by a check's first look, and written again with
  // other bytes before its second, 100 ms later: one reload by itself.
  await outside.remove(page, A);
  await checkBetween(page, () =>
    outside.change(page, A, "Saved by another editor\n"),
  );
  await expect(lines(page).first()).toHaveText("Saved by another editor");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  expect(await copies(page)).toEqual([]);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect((await rust(page)).watching).toMatchObject([{ id: 1, went: false }]);
  // One step in the undo history: Ctrl+Z brings the replaced text back,
  // unsaved, and redo the reloaded text.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  // Nothing before it to undo: the reload was one step.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await page.keyboard.press("Control+y");
  await expect(lines(page).first()).toHaveText("Saved by another editor");
  await expectTabs(page, ["[A.md]"]);
  // Deleted and written again with no check in between.
  await page.waitForTimeout(QUIET_MS);
  await outside.replace(page, A, "And saved again\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("And saved again");
  await expectTabs(page, ["[A.md]"]);
  expect(
    (await rust(page)).checks.flat().map((change) => change.disk),
  ).toEqual(["changed", "changed"]);
});

test("Save in a tab whose file went asks Save anyway, Save As or Cancel; Save anyway writes it and clears the notice and the markers", async ({
  page,
}) => {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));

  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await expect(prompt(page).getByRole("button")).toHaveText([
    "Save anyway",
    "Save As…",
    "Cancel",
  ]);
  await answerPrompt(page, "Cancel");
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  expect(await fileAt(page, A)).toBe(null);

  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Save anyway");
  await expectSaved(status(page), 11);
  expect(await fileAt(page, A)).toBe("Original A\n");
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, []);
  await expect.poll(() => flags(page)).toEqual({ 1: false });
  await check(page);
  await expect(notice(page)).toHaveCount(0);
});

test("the notice's Save As is the toolbar's: the tab moves to the file picked, and has nothing unsaved; cancelled, nothing changes", async ({
  page,
}) => {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  // Cancelled in the dialog.
  await savePick(page, null);
  await noticeButton(page, "Save As…").click();
  await expect(status(page)).toHaveText("Save As cancelled: nothing was written");
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);

  await savePick(page, "/fake/Moved.md");
  await noticeButton(page, "Save As…").click();
  await expectSaved(status(page), 11);
  await expectTabs(page, ["[Moved.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "Moved.md", null);
  expect(await fileAt(page, "/fake/Moved.md")).toBe("Original A\n");
  expect(await fileAt(page, A)).toBe(null);
  await expectCopies(page, []);
  expect((await rust(page)).saveDialogs.at(-1)).toEqual({
    name: "A.md",
    folder: "/fake",
  });
});

test("Keep this text on a deleted file's tab hides the notice, and the tab stays unsaved, marked and kept", async ({
  page,
}) => {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await noticeButton(page, "Keep this text").click();
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", "gone");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  // Typing goes on, and is kept.
  await page.keyboard.type("!");
  await expectCopies(page, [{ path: A, text: "!Original A\n" }]);
  expect(FILES[A]).toBe("Original A\n");
});

test("a file that goes while its clean tab waits to reload is a file gone: the tab is unsaved, with its own text", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
});
