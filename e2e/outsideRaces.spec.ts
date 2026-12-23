import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  failKeepsOf,
  gate,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  activeTab,
  answer,
  B,
  closeButton,
  expectAsked,
  expectTabs,
  lines,
  openTab,
  prompt,
  restart,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import {
  answerPrompt,
  check,
  checks,
  expectMarker,
  fileAt,
  lastWrite,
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

// The orders things can arrive in around outside changes: a reload against
// a save, typing, a close and a keep, and a check's reply against the app's
// own writes, with each command held before Rust sees it (`gate`, `defer`),
// or its reply held after (`hold`), and let go in the orders that matter.
// More of a check's reply against a save's and a reload's are in
// e2e/outsideOrders.spec.ts. Whatever the order: typed text is never lost
// unasked, no file is written over unasked, and the app's own writes show
// no notice. The real App on the model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App, watching, with A open and unedited. */
async function openedA(page: Page, restarts = false) {
  errors = await start(page, { init: controlCalls, restarts });
  await watching(page);
  await openTab(page, A);
}

/** The App, watching, with A open, "!" typed in it, and its notice showing. */
async function noticedA(page: Page) {
  await openedA(page);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

/** Hold the next reply of `cmd` in the model, after Rust has acted. */
const hold = (page: Page, cmd: string) =>
  page.evaluate((cmd) => {
    window.rustModel.hold = cmd;
  }, cmd);
/** Let the held reply go. */
const release = (page: Page) => page.evaluate(() => window.rustModel.release());
/** Hold the next call of `cmd` before Rust sees it. */
const defer = (page: Page, cmd: string) =>
  page.evaluate((cmd) => {
    window.rustModel.defer = cmd;
  }, cmd);
/** Let the deferred call reach Rust. */
const resume = (page: Page) => page.evaluate(() => window.rustModel.resume());

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Long enough for something that mustn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(300);

const alert = (page: Page) => page.getByRole("alert");

test("a Reload asked for during a save waits for the save, which then asks its own question first", async ({
  page,
}) => {
  await noticedA(page);
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await noticeButton(page, "Reload").click();
  await settle(page);
  // Neither the question nor the reload, while the save is on its way.
  await expect(prompt(page)).toHaveCount(0);
  expect(await reloads(page)).toEqual([]);

  // The save finds the file changed, and asks: Cancel writes nothing.
  await letThrough(page, 0, true);
  await expectAsked(page, A, "has changed on disk");
  await answerPrompt(page, "Cancel");
  // Then the reload's question, about the same unsaved text.
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await expect(lines(page).first()).toHaveText("Original A!");
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  await expectCopies(page, [{ path: A, text: "Changed outside\n" }]);
});

test("a Reload asked for during a save that then writes reloads what was saved, and loses nothing", async ({
  page,
}) => {
  await noticedA(page);
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await noticeButton(page, "Reload").click();
  await letThrough(page, 0, true);
  await answerPrompt(page, "Overwrite");
  // Saved: nothing is unsaved by the reload's turn, so it asks nothing,
  // and the file holds the tab's text.
  await expect(status(page)).toHaveText(RELOADED);
  await expect(prompt(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  // No undo step for a reload of the tab's own text.
  const { undo } = await activeTab(page);
  await lines(page).first().click();
  for (let i = 0; i < undo; i++) await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
});

test("typing during a reload is refused, and nothing typed before it is lost", async ({
  page,
}) => {
  await noticedA(page);
  // Typed just before Reload: part of what the question is about.
  await page.keyboard.type("?");
  await gate(page, "reload_document");
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await waiting(page, 1);
  // Rust is reading the file: the tab is read-only meanwhile.
  await lines(page).first().click();
  await page.keyboard.type("lost?");
  await page.keyboard.press("Enter");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED);
  // It can be typed in again, and the text it had is one undo back,
  // whole, with nothing of what was refused.
  await page.keyboard.type("x");
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect((await activeTab(page)).doc).toBe("Original A!?\n");
});

test("typing during a reload by itself is refused, and the tab takes typing again once the text is in place", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await waiting(page, 1);
  await lines(page).first().click();
  await page.keyboard.type("refused");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md]"]);
  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(lines(page).first()).toHaveText("Changed outside!");
});

test("a Save pressed during a reload waits for it, and writes the reloaded text, never the old text over the other program's", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await waiting(page, 1);
  await page.keyboard.press("Control+s");
  await settle(page);
  expect((await rust(page)).writes).toEqual([]);
  await letThrough(page, 0, true);
  await expectSaved(status(page), 16);
  expect(await lastWrite(page)).toEqual({
    contents: "Changed outside\n",
    result: A,
  });
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  await expect(prompt(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Changed outside");
});

test("a tab closed while its Reload waits its turn is dropped from the reload", async ({
  page,
}) => {
  await noticedA(page);
  // Closing it asks; the question is up while Reload is pressed.
  await answer(page, "discard");
  await hold(page, "ask_to_save");
  await closeButton(page, "A.md").click();
  await waitForQuestions(page, 1);
  await noticeButton(page, "Reload").click();
  await release(page);
  await expectTabs(page, []);
  await settle(page);
  await expect(prompt(page)).toHaveCount(0);
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("a tab closed while it waits to reload by itself doesn't reload: its file doesn't hold its text, so closing asks, and after Don't Save nothing is said of it", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // Within the 2 s it waits to be left alone.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[B.md]"]);
  await page.waitForTimeout(QUIET_MS + 500);
  expect(await reloads(page)).toEqual([]);
  await expect(status(page)).toHaveText("");
  await expect(notice(page)).toHaveCount(0);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("the same, with Cancel: the tab stays, unsaved, saying its file has changed, and never reloads by itself", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  // The last the tab heard is that the file holds other bytes: so its
  // notice says, with no check since.
  await expect(notice(page)).toContainText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await page.waitForTimeout(QUIET_MS + 500);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("a Reload pressed twice asks once, and Cancel leaves no second question", async ({
  page,
}) => {
  await noticedA(page);
  // Twice in one go, before the first has asked anything.
  await noticeButton(page, "Reload").evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await answerPrompt(page, "Cancel");
  await settle(page);
  await expect(prompt(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await reloads(page)).toEqual([]);
});

test("a reload that fails (the file deleted after the notice): nothing changes, the copy stays, the status line says why, and the tab says at once that its file has gone", async ({
  page,
}) => {
  await noticedA(page);
  await outside.remove(page, A);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(status(page)).toHaveText(
    `Reload failed: ${A}: No such file or directory (os error 2), so it wasn't reloaded, and nothing was changed`,
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  // The reload's own read found no file: said now, before any check.
  await expect(alert(page)).toHaveText(
    "A.md was moved or deleted. Its text is only in this tab now.",
  );
  await expectMarker(page, "A.md", "gone");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  expect(await activeTab(page)).toMatchObject({ doc: "Original A!\n" });
  // The tab can be typed in again, and the checks say the same.
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await check(page);
  await expect(alert(page)).toHaveText(
    "A.md was moved or deleted. Its text is only in this tab now.",
  );
  await expectCopies(page, [{ path: A, text: "Original A!?\n" }]);
});

test("a reload that Rust can't read just now changes nothing, and Reload again works", async ({
  page,
}) => {
  await noticedA(page);
  await page.evaluate((A) => window.rustModel.unreadable.push(A), A);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(status(page)).toContainText("Permission denied");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expectCopies(page, [{ path: A, text: "Changed outside\n" }]);
});

test("a keep on its way when a tab is reloaded is followed by one of the reloaded text, whichever reaches Rust first", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "keep_unsaved");
  await typeAtEnd(page, "!");
  // The pause ends, and the keep waits on its way to Rust.
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  // The keep of the replaced text arrives after the reload, and is kept:
  // a reload drops no keep. The reloaded text follows it.
  await letThrough(page, 0, true);
  await expectCopies(page, [{ path: A, text: "Changed outside\n" }]);
  expect(
    (await rust(page)).keeps.map(({ text, result }) => [text, result]),
  ).toEqual([
    ["Original A!\n", "kept"],
    ["Changed outside\n", "kept"],
  ]);

  // The other way: a reload held on its way after the tab's text was
  // kept; the copy then holds the reloaded text.
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await expectCopies(page, [{ path: A, text: "Changed outside?\n" }]);
  await outside.change(page, A, "Changed again\n");
  await check(page);
  await gate(page, "reload_document");
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await waiting(page, 1);
  // Longer than the pause: the copy is as it was while the reload waits.
  await page.waitForTimeout(1500);
  expect(await copies(page)).toEqual([
    { path: A, text: "Changed outside?\n" },
  ]);
  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("Changed again");
  await expectCopies(page, [{ path: A, text: "Changed again\n" }]);
  await expectTabs(page, ["[A.md]"]);
});

test("a check's reply held while Save overwrites: no notice and no marker after the app's own save, and the text is the saved text", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await outside.change(page, A, "Changed outside\n");
  // Rust finds the change, and its reply is on its way.
  await hold(page, "check_files");
  const before = await checks(page);
  await focus(page);
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
  await expect(notice(page)).toHaveCount(0);
  // Save meets the change itself, and the user overwrites it.
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Overwrite");
  await expectSaved(status(page), 12);
  // The reply arrives: it is of the file as it was before the save.
  await release(page);
  await page.waitForTimeout(QUIET_MS + 600);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe("Original A!\n");
  await expectSaved(status(page), 12);
  // Nothing more at the next checks, and Save writes without asking.
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toHaveCount(0);
});

test("a check's reply held while Save overwrites, with more typed since: still no notice of the app's own save, and the text typed is untouched", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await outside.change(page, A, "Changed outside\n");
  await hold(page, "check_files");
  const before = await checks(page);
  await focus(page);
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Overwrite");
  await expectSaved(status(page), 12);
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await release(page);
  await page.waitForTimeout(QUIET_MS + 600);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);
  await expectTabs(page, ["[A.md •]"]);
});

test("a check that reaches Rust after a save, and finds another program's change made since, isn't lost: the tab reloads by itself", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  // The check is asked for, and still on its way to Rust.
  await defer(page, "check_files");
  await focus(page);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  // Another program writes after the save; the check then finds it.
  await outside.change(page, A, "Changed after the save\n");
  await resume(page);
  await expect(lines(page).first()).toHaveText("Changed after the save", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  // The saved text is one undo away.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("a save's reply held while another program changes the file after it: nothing is said until the reply, and the tab, saved, then reloads by itself", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  // Rust writes, and its reply is on its way.
  await hold(page, "save_file");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  await outside.change(page, A, "Changed after the save\n");
  await check(page);
  // Rust says the change comes after the save, so it waits for the
  // save's reply: until then the tab has its text as unsaved, untouched.
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await release(page);
  // Saved, so it has no unsaved changes: it reloads by itself.
  await expect(lines(page).first()).toHaveText("Changed after the save", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectTabs(page, ["[A.md]"]);
  // The saved text is one undo away.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("a check's reply that a file had gone, held while Save anyway writes it again: the tab is saved, and nothing says the file has gone", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await outside.remove(page, A);
  await check(page);
  await hold(page, "check_files");
  const before = await checks(page);
  await focus(page);
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Save anyway");
  await expectSaved(status(page), 12);
  await release(page);
  await page.waitForTimeout(QUIET_MS + 600);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectTabs(page, ["[A.md]"]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  await expectCopies(page, []);
});

test("a check's reply held across a reload by the notice: the reloaded tab shows no notice, and a change made after the reload still arrives", async ({
  page,
}) => {
  await noticedA(page);
  // A second change, found by a check whose reply is held.
  await outside.change(page, A, "Changed twice\n");
  await hold(page, "check_files");
  const before = await checks(page);
  await focus(page);
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed twice");
  await release(page);
  await page.waitForTimeout(QUIET_MS + 600);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(lines(page).first()).toHaveText("Changed twice");
  // A third change is told as ever.
  await outside.change(page, A, "Changed a third time\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed a third time");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
});

test("a reload's reply held while the file changes again: the tab takes the text Rust read, then the newer text by itself", async ({
  page,
}) => {
  await openedA(page);
  await hold(page, "reload_document");
  await outside.change(page, A, "First change\n");
  await check(page);
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  // Rust has read it; another change, and a check that finds it.
  await outside.change(page, A, "Second change\n");
  await check(page);
  await release(page);
  await expect(lines(page).first()).toHaveText("Second change", {
    timeout: QUIET_MS + 3000,
  });
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  // Each reload is a step: back to the first, then to the file as opened.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("First change");
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
});

test("a close request pauses the checks, and a cancelled close resumes them, with what a check found meanwhile", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  // B's text can't be kept, so the close asks about it, and waits.
  await failKeepsOf(page, 2);
  await answer(page, "cancel");
  await hold(page, "ask_to_save");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await waitForQuestions(page, 1);
  // While it is settled: no check, by the interval or by the focus.
  const during = await checks(page);
  await outside.change(page, A, "Changed during the close\n");
  await focus(page);
  await page.waitForTimeout(QUIET_MS + 600);
  expect(await checks(page)).toBe(during);
  expect(await reloads(page)).toEqual([]);

  // Cancel: the window stays open, and the checks go on, at once.
  await release(page);
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closeAnswers))
    .toEqual([{ request: 1, close: false }]);
  await expect.poll(() => checks(page)).toBeGreaterThan(during);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Changed during the close");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect((await rust(page)).closed).toBe(false);
});

test("a check running when the close is asked for doesn't hold it: the tab is asked about at once, and what the check finds is heard when it answers, with the text untouched", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await failKeepsOf(page, 1);
  await outside.change(page, A, "Changed outside\n");
  // The check is reading A, slowly, when the close is asked for.
  await page.evaluate((A) => {
    window.rustModel.slow = A;
  }, A);
  await focus(page);
  await page.waitForFunction(() => window.rustModel.slow === null);
  await answer(page, "cancel");
  await hold(page, "ask_to_save");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  // Asked about with the check still out: the close waits for no check.
  await waitForQuestions(page, 1);
  await expect(notice(page)).toHaveCount(0);
  // The check answers while the question is up: heard as it comes, and
  // never reloaded.
  await page.evaluate(() => window.rustModel.answer());
  await expect(page.getByRole("alert")).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await release(page);
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closeAnswers))
    .toEqual([{ request: 1, close: false }]);
  await expect(page.getByRole("alert")).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await reloads(page)).toEqual([]);
});

test("a window that closes stops the checks: nothing reloads, and the next start reads the file as the other program left it", async ({
  page,
}) => {
  await openedA(page, true);
  await outside.change(page, A, "Changed as the window closed\n");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
  const after = await checks(page);
  await focus(page);
  await page.waitForTimeout(QUIET_MS + 600);
  expect(await checks(page)).toBe(after);
  expect(await reloads(page)).toEqual([]);
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Changed as the window closed");
  expect(await copies(page)).toEqual([]);
});

test("a close asked for while a tab reloads waits for the reload, and the window closes with nothing unsaved", async ({
  page,
}) => {
  await openedA(page, true);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await gate(page, "reload_document");
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await waiting(page, 1);
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await settle(page);
  expect((await rust(page)).closeAnswers).toEqual([]);
  await letThrough(page, 0, true);
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
  // Reloaded, with the user's agreement: the copy holds the reloaded
  // text, which the next start finds in the file, and removes.
  expect(await copies(page)).toEqual([{ path: A, text: "Changed outside\n" }]);
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Changed outside");
  expect(await copies(page)).toEqual([]);
});

test("a check that fails says so once, and the next check finds what it missed", async ({
  page,
}) => {
  await openedA(page);
  await outside.change(page, A, "Changed outside\n");
  await page.evaluate(() => {
    window.rustModel.reject = "check_files";
  });
  await focus(page);
  await expect(status(page)).toHaveText(
    "Couldn't check the open files for changes made outside AnotherMD: Error: check_files was refused",
  );
  await expect(lines(page).first()).toHaveText("Original A");
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
});

test("the question about Reload is up while the file is put back: the notice goes, and Reload still does what was asked", async ({
  page,
}) => {
  await noticedA(page);
  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await outside.putBack(page, A);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(RELOADED);
  await expectTabs(page, ["[A.md]"]);
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("typing in another tab goes on while a background tab reloads, and lands in that tab alone", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await waiting(page, 1);
  // A is being reloaded, read-only; B takes typing as ever.
  await typeAtEnd(page, " typed meanwhile");
  await expect(lines(page).first()).toHaveText("Original B typed meanwhile");
  await letThrough(page, 0, true);
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  await expectTabs(page, ["A.md", "[B.md •]"]);
  await expect(lines(page).first()).toHaveText("Original B typed meanwhile");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
});

test("a reload by itself doesn't wait for another tab's question: it reloads while the question is up, and a tab typed in is left alone", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  // B's close question is up, holding the window's actions.
  await answer(page, "cancel");
  await hold(page, "ask_to_save");
  await closeButton(page, "B.md").click();
  await waitForQuestions(page, 1);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // A's file is A's own business: it reloads, with B still asked about.
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  expect((await rust(page)).questions).toEqual(["B.md"]);
  await release(page);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await expect(lines(page).first()).toHaveText("Original B?");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("the notice's Reload, reached after the user has gone to another tab, asks with its own tab shown", async ({
  page,
}) => {
  await noticedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  // A's own save is on its way, so its Reload waits its turn behind it.
  await tab(page, "A.md").click();
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await noticeButton(page, "Reload").click();
  await tab(page, "B.md").click();
  // B, not waiting for A's file, can be typed in meanwhile.
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B??");
  // The save finds the file changed, and asks; then the reload asks.
  await letThrough(page, 0, true);
  await expectAsked(page, A, "has changed on disk");
  await answerPrompt(page, "Cancel");
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await expectTabs(page, ["[A.md •]", "B.md •"]);
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  // Only A changed.
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("Original B??");
  await expectTabs(page, ["A.md", "[B.md •]"]);
});

test("a deleted file's tab whose keep is on its way when the file comes back: the tab stays unsaved, the copy is kept, and the window closes with it", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "keep_unsaved");
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  // The keep of the unedited text, sent at once, waits on its way.
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await outside.putBack(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  await letThrough(page, 0, true);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  expect((await rust(page)).keeps.at(-1)).toMatchObject({ result: "kept" });
  // And the window closes, asking nothing, with that copy as it is.
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.files[A]).toBe("Original A\n");
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
});

test("a file that goes while Save As is on its way to another file: the tab is the new file's, and nothing says the old one has gone", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await gate(page, "save_file_as");
  await page.evaluate(() => window.rustModel.savePicks.push("/fake/New.md"));
  await page.keyboard.press("Control+Shift+S");
  await waiting(page, 1);
  // The old file goes, and the checks find it, while the dialog is up:
  // what they found waits for the Save As, which decides whose file the
  // tab's is.
  await outside.remove(page, A);
  await check(page);
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await letThrough(page, 0, true);
  await expectSaved(status(page), 12);
  await expectTabs(page, ["[New.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await page.waitForTimeout(QUIET_MS + 600);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "New.md", null);
  await expectTabs(page, ["[New.md]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, "/fake/New.md")).toBe("Original A!\n");
});

test("a file that goes while a Save As that is then cancelled is up: the tab says so once the dialog has gone, and its text is kept", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "save_file_as");
  await page.keyboard.press("Control+Shift+S");
  await waiting(page, 1);
  await outside.remove(page, A);
  await check(page);
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  // Meanwhile nothing would drop the tab unasked: closing it asks.
  await letThrough(page, 0, true);
  await expect(page.getByRole("alert")).toHaveText(
    "A.md was moved or deleted. Its text is only in this tab now.",
  );
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
});

test("a reload that never answers holds only its own tab: another tab takes typing, New opens one and a tab closes, and its own close waits without holding what is asked for after it", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // A's reload by itself is on its way to Rust, which doesn't answer.
  expect((await waiting(page, 1)).map(({ cmd }) => cmd)).toEqual([
    "reload_document",
  ]);
  // B, at once: typing, New, and a close.
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original B!");
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["A.md", "B.md •", "[Untitled]"]);
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["A.md", "[B.md •]"]);
  // A's own close waits for A's reload: it is A's file.
  await closeButton(page, "A.md").click();
  await settle(page);
  await expect(tab(page, "A.md")).toHaveCount(1);
  expect((await rust(page)).questions).toEqual([]);
  // But a New asked for after it isn't behind it.
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["A.md", "B.md •", "[Untitled]"]);
  await page.keyboard.type("typed at once");
  await expect(lines(page).first()).toHaveText("typed at once");
  // Rust answers: A is reloaded, and then closes, with nothing to ask.
  await letThrough(page, 0, true);
  await expectTabs(page, ["B.md •", "[Untitled •]"]);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect((await rust(page)).questions).toEqual([]);
});
