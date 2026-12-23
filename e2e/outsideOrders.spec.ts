import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  answer,
  closeButton,
  expectAsked,
  expectTabs,
  lines,
  openTab,
  restart,
  savePick,
  start,
  status,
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
  heldReplies,
  holdReplies,
  letReplies,
  notice,
  noticeButton,
  outside,
  QUIET_MS,
  RELOADED_ALONE,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A check's reply against a save's or a reload's, in every order the two
// can reach the App. Rust does a check and a save in one order, and the App
// may hear of them in the other. A change a check found before a save or a
// reload succeeded no longer holds, and one found after it does, and Rust
// says neither twice: so each change says how many of its document's saves
// and reloads it comes after (`after`), and the tab counts those it has
// heard succeed (src/document.ts, `fileChanged()`). Whatever the order: a
// file that has gone leaves its tab's text unsaved and kept, a change to a
// tab with unsaved changes shows its notice at that check, and the app's
// own writes show none. The real App on the model of the Rust commands
// (e2e/rust.ts), with calls held before Rust sees them (`defer`) and
// replies held after it has acted (`hold`; `holdReplies`, for several at
// once).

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

/** A check is asked for, and Rust answers it: its reply may be held. */
async function checked(page: Page) {
  const before = await checks(page);
  await focus(page);
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
}

/** Long enough for something that mustn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(300);

const alert = (page: Page) => page.getByRole("alert");

/** Type `text` at the end of the first line. */
async function typeMore(page: Page, text: string) {
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** Rust's close request; resolves once the window has closed. */
async function closeWindow(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
}

/** A's tab counts as unsaved because its file went, with `text` kept. */
async function expectGone(page: Page, text: string) {
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectMarker(page, "A.md", "gone");
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText(text);
  await expectCopies(page, [{ path: A, text: `${text}\n` }]);
}

// The save's reply used to clear what the
// checks had said, and with it the unsaved flag and the kept copy.
test("a save's reply that arrives after the checks found its file deleted: the tab counts as unsaved, its text is kept, closing asks, and a restart brings it back", async ({
  page,
}) => {
  await openedA(page, true);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  // Rust writes, removes the copy, and its reply is on its way.
  await hold(page, "save_file");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  expect(await copies(page)).toEqual([]);
  // Another program deletes the file, and a check finds it gone.
  await outside.remove(page, A);
  await check(page);
  // Found after the save, as Rust says.
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "gone", after: 1 },
  ]);
  // Until the save answers, the tab has its text as unsaved anyway.
  await settle(page);
  await expectTabs(page, ["[A.md •]"]);
  await release(page);

  await expectSaved(status(page), 12);
  await expectGone(page, "Original A!");
  // More checks say nothing else.
  await check(page, 3);
  await expectGone(page, "Original A!");
  expect(await reloads(page)).toEqual([]);
  // Closing the tab asks.
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  // Closing the window keeps its text, and the next start brings it back.
  await closeWindow(page);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe(null);
});

test("a save's reply and the reply that its file has gone since, heard one straight after the other, in either order: the tab counts as unsaved, and its text is kept", async ({
  page,
}) => {
  for (const order of [
    ["save_file", "check_files"],
    ["check_files", "save_file"],
  ]) {
    await openedA(page);
    await typeAtEnd(page, "!");
    await holdReplies(page, "save_file");
    await page.keyboard.press("Control+s");
    await heldReplies(page, 1);
    await outside.remove(page, A);
    await holdReplies(page, "save_file", "check_files");
    await checked(page);
    await heldReplies(page, 2);
    await letReplies(page, order);
    await holdReplies(page);

    await expectGone(page, "Original A!");
    await expectSaved(status(page), 12);
    await check(page);
    await expectGone(page, "Original A!");
  }
});

// The change used to be dropped, since the
// check was asked for before the save, and nothing said it again.
test("a check that reaches Rust after a save, with more typed since, and finds another program's change: the notice and the marker show at that check, and the text is untouched", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  // The check is asked for, and still on its way to Rust.
  await defer(page, "check_files");
  await focus(page);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await typeMore(page, "?");
  // Another program writes after the save; the check then finds it.
  await outside.change(page, A, "Changed after the save\n");
  await resume(page);

  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectMarker(page, "A.md", "changed");
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!?");
  // Through more checks: one notice, and never a reload.
  await check(page, 3);
  await expect(notice(page)).toHaveCount(1);
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);
  // Save asks, as ever.
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "has changed on disk");
  await answerPrompt(page, "Cancel");
  expect(await fileAt(page, A)).toBe("Changed after the save\n");
});

test("a check that reaches Rust after a Save has overwritten one change, and finds another made since: its notice shows, though the App heard of the save first", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await outside.change(page, A, "Changed first\n");
  await defer(page, "check_files");
  await focus(page);
  // Save meets the first change, and the user overwrites it.
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Overwrite");
  await expectSaved(status(page), 12);
  await typeMore(page, "?");
  await outside.change(page, A, "Changed again\n");
  await resume(page);

  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectMarker(page, "A.md", "changed");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "changed", after: 1 },
  ]);
});

test("a check's reply from before a save and the save's own, heard one straight after the other, in either order: no notice of what the save wrote over", async ({
  page,
}) => {
  for (const order of [
    ["save_file", "check_files"],
    ["check_files", "save_file"],
  ]) {
    await openedA(page);
    await typeAtEnd(page, "!");
    await outside.change(page, A, "Changed outside\n");
    // Save meets the change first, and asks.
    await page.keyboard.press("Control+s");
    await expectAsked(page, A, "has changed on disk");
    // A check finds it too, and then the save writes over it.
    await holdReplies(page, "save_file", "check_files");
    await checked(page);
    await answerPrompt(page, "Overwrite");
    await heldReplies(page, 2);
    await typeMore(page, "?");
    await letReplies(page, order);
    await holdReplies(page);

    await expectSaved(status(page), 12);
    await settle(page);
    await expect(notice(page)).toHaveCount(0);
    await expectMarker(page, "A.md", null);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!?");
    await check(page);
    await expect(notice(page)).toHaveCount(0);
    expect(await reloads(page)).toEqual([]);
    expect(await fileAt(page, A)).toBe("Original A!\n");
  }
});

test("a reload's reply held while its file is deleted: the tab takes the text Rust read, then counts as unsaved, and the text kept is the reloaded text", async ({
  page,
}) => {
  await openedA(page);
  await hold(page, "reload_document");
  await outside.change(page, A, "First change\n");
  await check(page);
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  // Rust has read it; then it goes, and a check finds it gone.
  await outside.remove(page, A);
  await check(page);
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original A");
  await release(page);

  await expectGone(page, "First change");
  // The text the reload replaced is one undo away, as ever.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
});

test("a reload's reply and the reply that its file has gone since, heard one straight after the other: the text kept is the reloaded text, not the text it replaced", async ({
  page,
}) => {
  for (const order of [
    ["reload_document", "check_files"],
    ["check_files", "reload_document"],
  ]) {
    await openedA(page);
    await holdReplies(page, "reload_document");
    await outside.change(page, A, "First change\n");
    await check(page);
    await heldReplies(page, 1);
    await outside.remove(page, A);
    await check(page);
    await holdReplies(page, "reload_document", "check_files");
    await checked(page);
    await heldReplies(page, 2);
    await letReplies(page, order);
    await holdReplies(page);

    await expectGone(page, "First change");
    await check(page);
    await expectGone(page, "First change");
  }
});

test("the reply that a file changed again, heard at each point while the notice's Reload is being put in place: never a notice on the reloaded tab, which reloads again by itself", async ({
  page,
}) => {
  // Either reply first, and the other so many microtasks later: the
  // check's is heard before, while and after the editor takes the
  // reloaded text.
  // The App starts 18 times: 18 s in WebKit with nothing else running, and
  // past 30 s with several suites on the machine.
  test.setTimeout(180_000);
  const orders = [
    ["check_files", "reload_document"],
    ["reload_document", "check_files"],
  ];
  for (let turn = 0; turn < 2 * 9; turn += 1) {
    const order = orders[turn % 2];
    const apart = Math.floor(turn / 2);
    await openedA(page);
    await typeAtEnd(page, "!");
    await outside.change(page, A, "Changed outside\n");
    await check(page);
    await holdReplies(page, "reload_document");
    await noticeButton(page, "Reload").click();
    await answerPrompt(page, "Reload");
    await heldReplies(page, 1);
    await outside.change(page, A, "Changed again\n");
    await holdReplies(page, "reload_document", "check_files");
    await checked(page);
    await heldReplies(page, 2);
    await letReplies(page, order, apart);
    await holdReplies(page);

    await expect(lines(page).first()).toHaveText("Changed outside");
    await settle(page);
    const said = `${order[0]} first, ${apart} microtasks apart`;
    await expect(notice(page), said).toHaveCount(0);
    await expect(page.locator(".tab-disk"), said).toHaveCount(0);
    await expectTabs(page, ["[A.md]"]);
    // And the newer text, by itself, once the tab has been left alone.
    if (turn % 6 === 0) {
      await expect(lines(page).first()).toHaveText("Changed again", {
        timeout: QUIET_MS + 3000,
      });
      await expect(status(page)).toHaveText(RELOADED_ALONE);
    }
  }
});

test("the notice's Reload, its reply held while the file changes again: the tab takes the text Rust read, then the newer text by itself, each as one undo step", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await hold(page, "reload_document");
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  await outside.change(page, A, "Changed again\n");
  await check(page);
  await release(page);

  // The reloaded tab has no unsaved changes: no notice, another reload.
  await expect(lines(page).first()).toHaveText("Changed again", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectTabs(page, ["[A.md]"]);
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("a Save As's reply held while another program changes the new file: the tab is the new file's, and then reloads by itself", async ({
  page,
}) => {
  const NEW = "/fake/New.md";
  await openedA(page);
  await typeAtEnd(page, "!");
  await savePick(page, NEW);
  await hold(page, "save_file_as");
  await page.keyboard.press("Control+Shift+S");
  await waitForCount(page, "writes", 1);
  await outside.change(page, NEW, "Changed after the save\n");
  await check(page);
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md •]"]);
  await release(page);

  await expect(lines(page).first()).toHaveText("Changed after the save", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[New.md]"]);
  await expect(notice(page)).toHaveCount(0);
  // The file it had is as the save left it: untouched.
  expect(await fileAt(page, A)).toBe("Original A\n");
});

/**
 * A, edited, saved with the save's reply held, then deleted, and found
 * gone by a check: found after the save, as Rust says.
 */
async function savedThenGone(page: Page) {
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await hold(page, "save_file");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  await outside.remove(page, A);
  await check(page);
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "gone", after: 1 },
  ]);
}

// What a check found after a save waits for the save's reply. Whatever
// was asked for meanwhile goes by the tab as it is once both are heard.
test("a tab closed while its save's reply is held, its file gone since: closing asks, and its text is kept", async ({
  page,
}) => {
  await openedA(page);
  await savedThenGone(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  // The close waits for the save.
  await settle(page);
  await expectTabs(page, ["[A.md •]"]);
  await release(page);

  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectGone(page, "Original A!");
});

test("the window closed while a save's reply is held, its file gone since: its text is kept, and the next start brings it back", async ({
  page,
}) => {
  await openedA(page, true);
  await savedThenGone(page);
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  // The close waits for the save.
  await settle(page);
  expect(await page.evaluate(() => window.rustModel.closed)).toBe(false);
  await release(page);

  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe(null);
});

test("a tab typed in while its save's reply is held, its file changed since: the notice once the reply is heard, never a reload, and the text is untouched", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await hold(page, "save_file");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  await outside.change(page, A, "Changed after the save\n");
  await check(page);
  await typeMore(page, "?");
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await release(page);

  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectMarker(page, "A.md", "changed");
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!?");
  // Left alone, and through more checks: one notice, and never a reload.
  await page.waitForTimeout(QUIET_MS + 500);
  await check(page);
  await expect(notice(page)).toHaveCount(1);
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Changed after the save\n");
});

test("a file changed and put back, both while its save's reply is held: heard in that order after it, so nothing is said and nothing reloads", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await hold(page, "save_file");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  await outside.change(page, A, "Changed after the save\n");
  await check(page);
  await outside.change(page, A, "Original A!\n");
  await check(page);
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "changed", after: 1 },
    { id: 1, disk: "unchanged", after: 1 },
  ]);
  await release(page);

  await expectSaved(status(page), 12);
  await expectTabs(page, ["[A.md]"]);
  await page.waitForTimeout(QUIET_MS + 500);
  await expect(notice(page)).toHaveCount(0);
  await expectSaved(status(page), 12);
  expect(await reloads(page)).toEqual([]);
  await expectCopies(page, []);
});

test("a Save As's reply held while the new file is deleted: the tab is the new file's, counts as unsaved, and its text is kept", async ({
  page,
}) => {
  const NEW = "/fake/New.md";
  await openedA(page);
  await typeAtEnd(page, "!");
  await savePick(page, NEW);
  await hold(page, "save_file_as");
  await page.keyboard.press("Control+Shift+S");
  await waitForCount(page, "writes", 1);
  await outside.remove(page, NEW);
  await check(page);
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await release(page);

  await expect(alert(page)).toHaveText(GONE("New.md"));
  await expectMarker(page, "New.md", "gone");
  await expectTabs(page, ["[New.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectCopies(page, [{ path: NEW, text: "Original A!\n" }]);
  // The file it had is untouched.
  expect(await fileAt(page, A)).toBe("Original A\n");
});

// Rust counts a save or a reload before the last of its work, so one that
// fails there leaves Rust's count a step ahead of the App's, with nothing
// on its way to even them. The App then counts from where Rust is
// (`hear()`): otherwise every later change would wait for ever.
test("Rust's count of a tab's saves ahead of the App's, with nothing on its way: a change is heard all the same, without unsaved changes and with", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await page.evaluate(() => {
    for (const watch of window.rustModel.watching) watch.matched += 1;
  });
  await outside.change(page, A, "Changed once\n");
  await check(page);
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "changed", after: 1 },
  ]);
  await expect(lines(page).first()).toHaveText("Changed once", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);

  await typeMore(page, "!");
  await outside.change(page, A, "Changed twice\n");
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectMarker(page, "A.md", "changed");
  await expect(lines(page).first()).toHaveText("Changed once!");
  expect(await reloads(page)).toHaveLength(1);
});
