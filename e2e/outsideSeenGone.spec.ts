import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  gate,
  keeps,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  answer,
  closeButton,
  expectAsked,
  expectTabs,
  FILES,
  lines,
  openTab,
  restart,
  start,
  status,
  tab,
  tabStrip,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  answerPrompt,
  check,
  checkBetween,
  checks,
  expectMarker,
  fileAt,
  heldReplies,
  holdReplies,
  letReplies,
  noticeButton,
  outside,
  QUIET_MS,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust, TWINS } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A file seen gone (decided on 2026-11-16). Two rules:
// 1. The moment any read finds a tab's file missing (a check, Rust's read
//    as the tab closes with nothing unsaved, a save's check, a reload),
//    the tab is unsaved and gone, and its text as it is then is written to
//    a kept copy at once, whatever the keeper had settled before. Only a
//    Save, a Save As, a Reload the user agreed to or Don't Save clears it.
// 2. A tab reloads by itself only if its file has stayed there since the
//    tab was last loaded or saved. Once it has been seen gone, whatever
//    comes back at its path is a change in a tab with unsaved changes: it
//    asks, and its kept copy is neither replaced nor removed unasked.
// And when a file counts as seen gone by a check (decided on 2026-11-17):
// at the first check to find nothing at its path, which looks again 100 ms
// later before it answers. Still nothing: gone, from that reply on, and
// both rules hold. Back by then: a change like any other
// (e2e/outsideGone.spec.ts).
// Here: each read that can find a file missing, after a save has left the
// keeper with nothing owed and no copy; a file found gone with a keep of
// the tab's text on its way, overtaken by a save or not; a reload by
// itself that Rust refuses because the file went, with the reply that said
// so still on its way; and, after any run of checks that find the file
// gone, back or changed, the one rule: started again without a close, as
// after a crash, the tab's text is there. The real App on the model of the
// Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const CHANGED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;
const A_COPY = { path: A, text: "Original A\n" };
const SAVED_COPY = { path: A, text: "Original A!\n" };

/** The App, watching, with A open and unedited; its disk outlives it. */
async function openedA(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
}

const alert = (page: Page) => page.getByRole("alert");

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/** Let every call waiting at the gate through, and gate no more. */
const openGate = (page: Page) =>
  page.evaluate(() => {
    window.calls.gate = [];
    for (const call of window.calls.waiting.splice(0)) call.go();
  });

/** Each `reload_document` that changed nothing, and why. */
const refusedReloads = async (page: Page) =>
  (await reloads(page)).filter(({ result }) => result !== A);

/** Each `reload_document` that put the file's text in a tab. */
const madeReloads = async (page: Page) =>
  (await reloads(page)).filter(({ result }) => result === A);

/**
 * Started again, with no close, as after a crash: A's tab is there, and
 * its first line is `text`.
 */
async function expectBackAfterCrash(page: Page, text: string) {
  await restart(page);
  await expect
    .poll(async () => (await tabStrip(page)).join())
    .toContain("A.md");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText(text);
}

/**
 * A tab saved with nothing owed, up to the file going. A has "!" typed
 * and saved; while the save was on its way "?" was typed and removed, so
 * the tab's latest edit is later than the one saved, with the same text.
 * The save has answered: nothing is unsaved, nothing was ever kept, and
 * the keeper owes nothing.
 */
async function savedWithNothingOwed(page: Page) {
  await openedA(page);
  await holdReplies(page, "save_file");
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await heldReplies(page, 1);
  await page.keyboard.type("?");
  await page.keyboard.press("Backspace");
  await letReplies(page, ["save_file"]);
  await holdReplies(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  // Well past the pause: nothing was unsaved, so nothing was kept.
  await page.waitForTimeout(1300);
  expect(await keeps(page)).toEqual([]);
  expect(await copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
}

// ---- Rule 1: kept at once, whatever was settled before.

test("typed, Save on its way, typed and removed, then the file deleted: found gone by the checks, the tab's text is kept at once, and a start after a crash brings it back", async ({
  page,
}) => {
  await savedWithNothingOwed(page);
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  // Sent at once, not after a pause, and written.
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await keeps(page)).toEqual([
    { id: 1, text: "Original A!\n", result: "kept" },
  ]);
  expect(await fileAt(page, A)).toBe(null);
  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("the same, with the window closed while the check that would say so is out: the tab's text is kept for the close, and the next start brings it back", async ({
  page,
}) => {
  await savedWithNothingOwed(page);
  await outside.remove(page, A);
  await page.evaluate(() => {
    window.rustModel.defer = "check_files";
  });
  await focus(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect((await rust(page)).questions).toEqual([]);
  expect(await copies(page)).toEqual([SAVED_COPY]);
  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("the same, found gone by Rust's read as the tab closes: unsaved and gone at once, its text kept before the question is answered", async ({
  page,
}) => {
  await savedWithNothingOwed(page);
  await check(page);
  await gate(page, "check_files");
  await outside.remove(page, A);
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
  });
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectMarker(page, "A.md", "gone");
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  // With the question still up.
  await expectBackAfterCrash(page, "Original A!");
});

test("the same, found gone by a save's check: unsaved and gone at once, its text kept before Save's question is answered; Save anyway then writes it, and the copy goes", async ({
  page,
}) => {
  await savedWithNothingOwed(page);
  await check(page);
  await gate(page, "check_files");
  await outside.remove(page, A);
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  await answerPrompt(page, "Cancel");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([SAVED_COPY]);
  // A confirmed Save settles it.
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Save anyway");
  await expectSaved(status(page), 12);
  await expectTabs(page, ["[A.md]"]);
  await expect(alert(page)).toHaveCount(0);
  await expect.poll(() => copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
});

test("the same, found gone by a reload: nothing is reloaded, the tab is unsaved and gone at once, and its text is kept", async ({
  page,
}) => {
  await savedWithNothingOwed(page);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // The tab reloads by itself, once left alone: the call waits on its way.
  await page.waitForFunction(() => window.calls.waiting.length >= 1, null, {
    timeout: 3 * QUIET_MS,
  });
  await outside.remove(page, A);
  await letThrough(page, 0, true);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect(status(page)).toContainText("Reload failed");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await madeReloads(page)).toEqual([]);
  await expectBackAfterCrash(page, "Original A!");
});

test("a keep of the tab's latest text on its way when the file is found gone: no second one is owed, and the one on its way leaves the copy that a start after a crash brings back", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "keep_unsaved");
  await typeAtEnd(page, "!");
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  expect(await copies(page)).toEqual([]);
  await letThrough(page, 0, true);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await keeps(page)).toEqual([
    { id: 1, text: "Original A!\n", result: "kept" },
  ]);
  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("a keep of an edit on its way, a save of that edit, then the file found gone: Rust drops the keep that the save has overtaken, and the text is kept again, as a new edit", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "keep_unsaved");
  await typeAtEnd(page, "!");
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expectTabs(page, ["[A.md]"]);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  // The keep from before the save reaches Rust only now: of text a save
  // has written, so Rust keeps nothing for it. The one the file's going
  // asked for follows it.
  await letThrough(page, 0, true);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await keeps(page)).toEqual([
    { id: 1, text: "Original A!\n", result: "dropped" },
    { id: 1, text: "Original A!\n", result: "kept" },
  ]);
  expect(await fileAt(page, A)).toBe(null);
  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

// ---- The first check to find the file missing.

test("a file deleted, and the first check to find it missing: the tab is unsaved and gone at that check, its text is kept at once, and a start after a crash brings it back", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  const before = await checks(page);
  await check(page);
  // That one check, and no other.
  expect(await checks(page)).toBe(before + 1);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "gone", after: 0 },
  ]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page), { timeout: 500 }).toEqual([A_COPY]);

  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);
});

test("other bytes at its path after the first check to find it missing: no reload by itself, the tab's text and its copy are as they were, and a start after a crash brings the text back", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  await check(page);
  await outside.change(page, A, "Replacement after observed absence\n");
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);

  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await fileAt(page, A)).toBe("Replacement after observed absence\n");
});

test("other bytes at its path while the reply that it went is still on its way: once it is heard the tab is unsaved and gone, the next check's change asks, nothing reloads, and the text is kept", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  // Found gone, with the reply held; then other bytes, before it is
  // heard. The check after it says they are there.
  await holdReplies(page, "check_files");
  await outside.remove(page, A);
  await focus(page);
  await heldReplies(page, 1);
  await outside.change(page, A, "Replacement after observed absence\n");
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await madeReloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
});

// ---- Between a check's two looks, 100 ms apart.

test("typed in while a check that found the file missing waits to look again: the typing goes on, and once the file is told gone the text kept is the text as typed", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  await checkBetween(page, async () => {
    await typeAtEnd(page, "!");
    await expect(lines(page).first()).toHaveText("Original A!");
  });
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await reloads(page)).toEqual([]);
  await expectBackAfterCrash(page, "Original A!");
});

test("the window closed while a check that found the file missing waits to look again: the tab's text is kept for the close, and the next start brings it back", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  await page.evaluate(() => (window.rustModel.holdAgain = true));
  const looking = (await rust(page)).lookingAgain;
  await focus(page);
  await page.waitForFunction(
    (looking) => window.rustModel.lookingAgain > looking,
    looking,
  );
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([A_COPY]);
  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
});

test("the tab closed while a check that found the file missing waits to look again: closing asks, and after Cancel the file is told gone, with the text kept", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  await answer(page, "cancel");
  await checkBetween(page, async () => {
    await closeButton(page, "A.md").click();
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  });
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await expectBackAfterCrash(page, "Original A");
});

test("a Save pressed while a check that found the file missing waits to look again: the save finds it gone and asks, the tab is unsaved and gone, and its text is kept", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await check(page);
  await outside.remove(page, A);
  await checkBetween(page, async () => {
    await page.keyboard.press("Control+s");
    await answerPrompt(page, "Cancel");
  });
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await fileAt(page, A)).toBe(null);
  await expectBackAfterCrash(page, "Original A!");
});

test("a reload by itself that reaches Rust while a check that found the file missing waits to look again: it finds nothing, nothing is reloaded, and the tab is unsaved and gone, with its text kept", async ({
  page,
}) => {
  await openedA(page);
  await gate(page, "reload_document");
  await outside.change(page, A, "First change\n");
  await check(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "reload_document", document: null },
  ]);
  await outside.remove(page, A);
  await checkBetween(page, async () => {
    await letThrough(page, 0, true);
    await expect.poll(() => refusedReloads(page)).toHaveLength(1);
  });
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect(lines(page).first()).toHaveText("Original A");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  expect(await madeReloads(page)).toEqual([]);
  // Whatever comes back, it asks.
  await outside.change(page, A, "Second hand\n");
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await madeReloads(page)).toEqual([]);
  await expectBackAfterCrash(page, "Original A");
});

// ---- A check sent before a save, which reaches Rust after it.

/**
 * A has "!" typed and saved, with a check that was sent before the save
 * reaching Rust only after it, and after the file has been deleted since:
 * it finds the file gone, and its reply is held on its way back.
 */
async function goneFoundByACheckSentBeforeTheSave(page: Page) {
  await openedA(page);
  await check(page);
  // Its reply is held from the call on, so before the call is made.
  await holdReplies(page, "check_files");
  await gate(page, "check_files");
  await focus(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "check_files", document: null },
  ]);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expect.poll(() => fileAt(page, A)).toBe("Original A!\n");
  await expectTabs(page, ["[A.md]"]);
  expect(await copies(page)).toEqual([]);
  await outside.remove(page, A);
  await letThrough(page, 0, true);
  await heldReplies(page, 1);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "gone", after: 1 },
  ]);
}

test("a check sent before a save reaches Rust after it and finds the file gone since, its reply still out as the window closes: the saved text is kept, and the next start brings it back", async ({
  page,
}) => {
  await goneFoundByACheckSentBeforeTheSave(page);
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([SAVED_COPY]);
  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("the same, its reply still out as the tab closes: Rust's read finds the file gone, closing asks, and the saved text is kept", async ({
  page,
}) => {
  await goneFoundByACheckSentBeforeTheSave(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectBackAfterCrash(page, "Original A!");
});

// ---- Seen gone by a check whose reply is still out, or is heard while
// the close is on its way, and something back at the path by the time the
// tab closes. The tab looks as if it had nothing unsaved, so
// its close is sent as one nobody was asked about. Rust has seen the file
// gone, and refuses it unread.

/** How each `close_document` was to close, and how it ended. */
const closes = async (page: Page) => {
  const model = await rust(page);
  return model.closes.map(({ result }, at) => ({
    how: model.closedAs[at],
    result,
  }));
};

test("a check sent before a save finds the file gone since, and other bytes are at its path by the time the tab closes, the check's reply still out: Rust refuses the close unread, closing asks, nothing reloads, and the saved text is kept", async ({
  page,
}) => {
  await goneFoundByACheckSentBeforeTheSave(page);
  await outside.change(page, A, "Someone else\n");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);

  // The reply is heard, and the next check says what is there now: it
  // asks, and nothing reloads by itself.
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  expect(await fileAt(page, A)).toBe("Someone else\n");

  await expectBackAfterCrash(page, "Original A!");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([SAVED_COPY]);
  expect(await fileAt(page, A)).toBe("Someone else\n");
});

test("the same, with the saved text back at its path by the time the tab closes: closing asks all the same, and Don't Save closes the tab, its copy gone with it and the file untouched", async ({
  page,
}) => {
  await goneFoundByACheckSentBeforeTheSave(page);
  await outside.change(page, A, "Original A!\n");
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, []);
  await expect
    .poll(() => closes(page))
    .toEqual([
      { how: "unchanged", result: "kept" },
      { how: "discard", result: "ok" },
    ]);
  await expect.poll(() => copies(page)).toEqual([]);
  // The reply names a tab that has closed: nothing comes of it.
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await check(page);
  await expectTabs(page, []);
  expect(await copies(page)).toEqual([]);
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
});

test("a close of a tab with nothing unsaved on its way to Rust when a check finds the file gone, and other bytes at its path before either is heard: Rust refuses the close unread, closing asks, and the text is kept; the Reload the user agrees to settles it, and the tab then closes unasked", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  // The close is sent with no check out, and waits on its way to Rust.
  await gate(page, "close_document");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  // Found gone by a check sent after it, whose reply is held.
  await holdReplies(page, "check_files");
  await outside.remove(page, A);
  await focus(page);
  await heldReplies(page, 1);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "gone", after: 0 },
  ]);
  await outside.change(page, A, "Someone else\n");
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  expect(await fileAt(page, A)).toBe("Someone else\n");

  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");

  // Reload asks, and with the user's agreement the file is the tab's
  // again: its close goes unasked from then on.
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Someone else");
  await expectTabs(page, ["[A.md]"]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  expect((await closes(page)).at(-1)).toEqual({
    how: "unchanged",
    result: "ok",
  });
});

test("the reply that the file went is heard while the close of its tab is on its way to Rust, and other bytes are at its path by the time Rust has the close: the tab stays, closing asks, and its text is in the tab and its copy", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await gate(page, "close_document");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  // Told gone, and heard: the text is kept while the close is still out.
  await outside.remove(page, A);
  await check(page);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await outside.change(page, A, "Someone else\n");
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([A_COPY]);
  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
});

test("a control with no save, so the check that found the file gone was sent after the tab's last save: closing asks while its reply is out, and once it is heard the tab is unsaved, its text kept, and a start brings it back", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await holdReplies(page, "check_files");
  await gate(page, "check_files");
  await focus(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "check_files", document: null },
  ]);
  await outside.remove(page, A);
  await letThrough(page, 0, true);
  await heldReplies(page, 1);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "gone", after: 0 },
  ]);
  await outside.change(page, A, "Someone else\n");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md]"]);
  // Asked about with the reply still out: no close was sent to Rust.
  expect(await closes(page)).toEqual([]);
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Someone else\n");
  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);
});

// ---- No close unasked but on Rust's read of the tab's own text (decided
// on 2026-11-17). The file is there, with other bytes that no check has
// told of, or that one has: the tab's text is nowhere else, whatever the
// webview had heard when the tab was closed.

/** A is open and unedited, its file changed since the last check. */
async function changedSinceTheLastCheck(page: Page) {
  await openedA(page);
  await check(page);
  await outside.change(page, A, "Someone else\n");
}

test("a tab with nothing unsaved whose file holds other bytes no check has told of: Rust refuses its close, closing asks, its text is kept at once, nothing reloads by itself, and a start after a crash brings the text back", async ({
  page,
}) => {
  await changedSinceTheLastCheck(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  // The next check says what is there: it asks, and nothing reloads.
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await fileAt(page, A)).toBe("Someone else\n");
  // Closing asks again, and so does the window: the text is kept.
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 2)).toEqual(["A.md", "A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  expect((await closes(page)).length).toBe(1);

  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await fileAt(page, A)).toBe("Someone else\n");
});

test("the same, with Don't Save: the tab closes on the user's word, its copy goes with it, and the file is untouched", async ({
  page,
}) => {
  await changedSinceTheLastCheck(page);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, []);
  await expect
    .poll(() => closes(page))
    .toEqual([
      { how: "unchanged", result: "kept" },
      { how: "discard", result: "ok" },
    ]);
  await expect.poll(() => copies(page)).toEqual([]);
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Someone else\n");
});

test("the same, with Save: Save asks about the file as it is, Overwrite writes the tab's text, and the tab then closes with its copy gone", async ({
  page,
}) => {
  await changedSinceTheLastCheck(page);
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await answerPrompt(page, "Overwrite");
  await expectTabs(page, []);
  expect(await fileAt(page, A)).toBe("Original A\n");
  await expect.poll(() => copies(page)).toEqual([]);
  expect(await reloads(page)).toEqual([]);
  expect((await closes(page)).at(-1)).toEqual({
    how: "unchanged",
    result: "ok",
  });
});

test("the same, with the Reload the user agrees to after Cancel: the file's text is the tab's, and the tab then closes unasked, holding what the file does", async ({
  page,
}) => {
  await changedSinceTheLastCheck(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Someone else");
  await expectTabs(page, ["[A.md]"]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  expect((await closes(page)).at(-1)).toEqual({
    how: "unchanged",
    result: "ok",
  });
  expect(await fileAt(page, A)).toBe("Someone else\n");
});

test("a tab saved, its file then given other bytes of the same length while its close is on its way to Rust: the close is refused, closing asks, and the saved text is kept", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expect.poll(() => fileAt(page, A)).toBe("Original A!\n");
  await expectTabs(page, ["[A.md]"]);
  await check(page);
  await gate(page, "close_document");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  await outside.change(page, A, "Original A?\n");
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([SAVED_COPY]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  await expectBackAfterCrash(page, "Original A!");
  expect(await fileAt(page, A)).toBe("Original A?\n");
});

test("a tab that reloaded by itself, its file changed again before the next check: its close is refused too, and the reloaded text is kept", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.change(page, A, "Changed once\n");
  await page.waitForTimeout(QUIET_MS + 100);
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed once");
  await expectTabs(page, ["[A.md]"]);
  await check(page);
  await outside.change(page, A, "Changed twice\n");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Changed once\n" }]);
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect((await madeReloads(page)).length).toBe(1);
  await expect(lines(page).first()).toHaveText("Changed once");
  await expectBackAfterCrash(page, "Changed once");
});

// ---- The file's bytes, never their length and checksum (decided on
// 2026-11-18). Save and the checks tell a changed
// file by a length and a checksum, which two different texts can share
// (`TWINS`): no check tells of one put in place of the other, in Rust or in
// the model. A close nobody was asked about goes by the text itself: the
// tab's own, which it sends with the close, against what the file holds
// then.

for (const baseline of ["loaded", "saved"] as const)
  test(`another text of the same length and checksum put in the file of a tab with nothing unsaved, its text ${baseline === "loaded" ? "as loaded" : "as last saved"}: no check tells of it, Rust refuses the close by the bytes, closing asks, the text is kept at once, nothing reloads, and a start after a crash brings the text back`, async ({
    page,
  }) => {
    const [mine, theirs] = TWINS;
    const first = mine.trimEnd();
    // Saved: the file has the text less its last letter, which is typed
    // and saved.
    const loaded = baseline === "loaded" ? mine : `${first.slice(0, -1)}\n`;
    errors = await start(page, {
      files: { ...FILES, [A]: loaded },
      init: controlCalls,
      restarts: true,
    });
    await watching(page);
    await openTab(page, A);
    if (baseline === "saved") {
      await typeAtEnd(page, first.slice(-1));
      await page.keyboard.press("Control+s");
      await expect.poll(() => fileAt(page, A)).toBe(mine);
    }
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText(first);
    await check(page);

    await outside.change(page, A, theirs);
    await check(page);
    expect((await rust(page)).checks.at(-1)).toEqual([]);
    await expectTabs(page, ["[A.md]"]);
    await expect(alert(page)).toHaveCount(0);

    await answer(page, "cancel");
    await closeButton(page, "A.md").click();
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expectTabs(page, ["[A.md •]"]);
    await expect.poll(() => copies(page)).toEqual([{ path: A, text: mine }]);
    expect((await closes(page)).at(-1)).toEqual({
      how: "unchanged",
      result: "kept",
    });
    // What Rust compared the file with: the tab's own text.
    expect((await rust(page)).closedWith.at(-1)).toBe(mine);
    // Nothing reloads by itself afterwards, and the text stays.
    await check(page);
    await page.waitForTimeout(QUIET_MS + 300);
    await check(page);
    expect(await reloads(page)).toEqual([]);
    await expect(lines(page).first()).toHaveText(first);
    expect(await fileAt(page, A)).toBe(theirs);
    // Closing asks again, with no close sent.
    const sent = (await closes(page)).length;
    await closeButton(page, "A.md").click();
    expect(await waitForQuestions(page, 2)).toEqual(["A.md", "A.md"]);
    await expectTabs(page, ["[A.md •]"]);
    expect((await closes(page)).length).toBe(sent);

    await expectBackAfterCrash(page, first);
    await expectTabs(page, ["[A.md •]"]);
    expect(await copies(page)).toEqual([{ path: A, text: mine }]);
    expect(await fileAt(page, A)).toBe(theirs);
  });

test("the other text of the same length and checksum put in a tab's file while the tab's close is on its way to Rust: the close is refused by the bytes, closing asks, and the text is kept and comes back", async ({
  page,
}) => {
  const [mine, theirs] = TWINS;
  errors = await start(page, {
    files: { ...FILES, [A]: mine },
    init: controlCalls,
    restarts: true,
  });
  await watching(page);
  await openTab(page, A);
  await check(page);
  await gate(page, "close_document");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  await outside.change(page, A, theirs);
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([{ path: A, text: mine }]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  await expectBackAfterCrash(page, mine.trimEnd());
  expect(await copies(page)).toEqual([{ path: A, text: mine }]);
  expect(await fileAt(page, A)).toBe(theirs);
});

test("a check sent before a save reaches Rust after it, with the other text of the saved text's length and checksum in the file since: the check tells nothing, its reply still out as the tab closes, and Rust refuses the close by the bytes; closing asks, and the saved text is kept and comes back", async ({
  page,
}) => {
  const [mine, theirs] = TWINS;
  const first = mine.trimEnd();
  errors = await start(page, {
    files: { ...FILES, [A]: `${first.slice(0, -1)}\n` },
    init: controlCalls,
    restarts: true,
  });
  await watching(page);
  await openTab(page, A);
  await check(page);
  // Its reply is held from the call on, so before the call is made.
  await holdReplies(page, "check_files");
  await gate(page, "check_files");
  await focus(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "check_files", document: null },
  ]);
  await typeAtEnd(page, first.slice(-1));
  await page.keyboard.press("Control+s");
  await expect.poll(() => fileAt(page, A)).toBe(mine);
  await expectTabs(page, ["[A.md]"]);
  await outside.change(page, A, theirs);
  await letThrough(page, 0, true);
  await heldReplies(page, 1);
  expect((await rust(page)).checks.at(-1)).toEqual([]);

  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([{ path: A, text: mine }]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  // The reply is heard: it says nothing, and nothing reloads.
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText(first);
  await expectTabs(page, ["[A.md •]"]);

  await expectBackAfterCrash(page, first);
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: mine }]);
  expect(await fileAt(page, A)).toBe(theirs);
});

test("a tab with nothing unsaved sends its own text with its close, byte for byte as its file has it: a byte-order mark, mixed line endings and no last line break, typed in and put back as it was, and it closes unasked", async ({
  page,
}) => {
  const text = "\ufeffOne\r\ntwo\nthree\r\nfour";
  errors = await start(page, {
    files: { ...FILES, [A]: text },
    init: controlCalls,
    restarts: true,
  });
  await watching(page);
  await openTab(page, A);
  await lines(page).nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.press("Backspace");
  await expectTabs(page, ["[A.md]"]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual([]);
  expect((await closes(page)).at(-1)).toEqual({
    how: "unchanged",
    result: "ok",
  });
  expect((await rust(page)).closedWith.at(-1)).toBe(text);
  expect(await fileAt(page, A)).toBe(text);
  await expect.poll(() => copies(page)).toEqual([]);
});

// ---- Rule 2: never reloaded unasked once seen gone.

test("a close that found the file gone, cancelled, and other bytes at its path before any check says it went: no reload by itself, the tab's text and its copy are as they were, and a start after a crash brings the text back", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await gate(page, "close_document", "check_files");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  await outside.remove(page, A);
  await answer(page, "cancel");
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  // Unsaved and gone from the close's read, not only unsure.
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page)).toEqual([A_COPY]);

  // Other bytes, before a check has found the file gone.
  await outside.change(page, A, "Replacement outside\n");
  await openGate(page);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);

  await expectBackAfterCrash(page, "Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await fileAt(page, A)).toBe("Replacement outside\n");
});

for (const heard of [
  "heard while the reload is on its way",
  "still on its way when the reload reaches Rust",
] as const) {
  test(`a reload by itself on its way when the file goes and other bytes come back, the reply that it went ${heard}: Rust refuses it, nothing is reloaded, and the tab is unsaved, with its text kept`, async ({
    page,
  }) => {
    await openedA(page);
    await gate(page, "reload_document");
    await outside.change(page, A, "First change\n");
    await check(page);
    expect(await waiting(page, 1)).toEqual([
      { cmd: "reload_document", document: null },
    ]);
    // Gone, and told gone, with the reload not yet at Rust.
    await outside.remove(page, A);
    if (heard === "heard while the reload is on its way") await check(page);
    else {
      await holdReplies(page, "check_files");
      const before = await checks(page);
      await focus(page);
      await heldReplies(page, 1);
      expect(await checks(page)).toBe(before + 1);
    }
    expect(await page.evaluate(() => window.rustModel.checks.at(-1))).toEqual([
      { id: 1, disk: "gone", after: 0 },
    ]);
    await outside.change(page, A, "Second hand\n");
    await letThrough(page, 0, true);

    await expect
      .poll(() => refusedReloads(page))
      .toEqual([
        {
          id: 1,
          result: `${A} was moved or deleted while this tab was open, so it wasn't reloaded without asking, and nothing was changed`,
        },
      ]);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect.poll(() => copies(page)).toEqual([A_COPY]);
    if (heard !== "heard while the reload is on its way") {
      await letReplies(page, ["check_files"]);
      await holdReplies(page);
    }
    // The checks say what is there now, and the tab asks.
    await check(page);
    await expect(alert(page)).toHaveText(CHANGED("A.md"));
    await page.waitForTimeout(QUIET_MS + 300);
    await check(page);
    expect(await madeReloads(page)).toEqual([]);
    await expect(lines(page).first()).toHaveText("Original A");
    expect(await copies(page)).toEqual([A_COPY]);
    await expectBackAfterCrash(page, "Original A");
    await expectTabs(page, ["[A.md •]"]);
  });
}

test("a reload by itself waiting behind a Save that finds the file gone: it doesn't go ahead, whatever comes back at the path", async ({
  page,
}) => {
  await openedA(page);
  // Typed in and undone: nothing unsaved, and not left alone yet.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Backspace");
  await expectTabs(page, ["[A.md]"]);
  await outside.change(page, A, "First change\n");
  await check(page);
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await outside.remove(page, A);
  // The reload's wait ends, and it waits for the save.
  await page.waitForTimeout(QUIET_MS + 300);
  await gate(page, "check_files");
  await letThrough(page, 0);
  await expectAsked(page, A, "is no longer on disk");
  await outside.change(page, A, "Second hand\n");
  await answerPrompt(page, "Cancel");
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await openGate(page);
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([A_COPY]);
});

test("a Save pressed while Rust's close of the tab is on its way waits for it: the close finds the file gone, the save then finds it gone too, and the tab stays, unsaved, with its text kept", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await gate(page, "close_document", "check_files");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(300);
  // Not sent while the close is out: Rust has had no save.
  expect((await rust(page)).writes).toEqual([]);
  await outside.remove(page, A);
  await answer(page, "cancel");
  await letThrough(page, 0, true);
  await expectAsked(page, A, "is no longer on disk");
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await answerPrompt(page, "Cancel");
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await fileAt(page, A)).toBe(null);
});

// ---- The rule, across runs of checks.

/** What another program does to A's file, and the checks that find it. */
const HANDS: Record<string, (page: Page) => Promise<void>> = {
  gone: async (page) => {
    await outside.remove(page, A);
    await check(page);
  },
  "missing at a check's first look only": async (page) => {
    await outside.remove(page, A);
    await checkBetween(page, () => outside.putBack(page, A));
  },
  back: async (page) => {
    await outside.putBack(page, A);
    await check(page);
  },
  changed: async (page) => {
    await outside.change(page, A, "Someone else's\n");
    await check(page);
  },
  "changed again": async (page) => {
    await outside.change(page, A, "Someone else's, again\n");
    await check(page);
  },
  "found gone by a close, cancelled": async (page) => {
    await gate(page, "check_files");
    await outside.remove(page, A);
    await answer(page, "cancel");
    const asked = (await rust(page)).questions.length;
    await closeButton(page, "A.md").click();
    await waitForQuestions(page, asked + 1);
    await openGate(page);
  },
  "found gone by a save, cancelled": async (page) => {
    await gate(page, "check_files");
    await outside.remove(page, A);
    await page.keyboard.press("Control+s");
    await answerPrompt(page, "Cancel");
    await openGate(page);
  },
};

/**
 * Runs of those, each starting with the file seen gone: from then on
 * nothing may reload, and A's text is Original A, in the tab and after a
 * crash.
 */
const RUNS: (keyof typeof HANDS)[][] = [
  ["gone"],
  ["gone", "back"],
  ["gone", "changed"],
  ["gone", "back", "changed"],
  ["gone", "back", "gone"],
  ["gone", "changed", "back"],
  ["gone", "changed", "changed again"],
  ["gone", "back", "changed", "back"],
  ["gone", "changed", "gone", "back"],
  ["gone", "back", "gone", "changed"],
  ["gone", "back", "missing at a check's first look only", "changed"],
  ["found gone by a close, cancelled", "back", "changed"],
  ["found gone by a close, cancelled", "changed", "back"],
  ["found gone by a close, cancelled", "gone", "changed again"],
  ["found gone by a save, cancelled", "back", "changed"],
  ["found gone by a save, cancelled", "changed", "gone"],
];

for (const run of RUNS) {
  test(`after ${run.join(", then ")}: nothing reloads by itself, and started again without a close, the tab's text is there`, async ({
    page,
  }) => {
    await openedA(page);
    await check(page);
    for (const hand of run) await HANDS[hand](page);
    // Left alone for longer than a tab waits to reload by itself.
    await page.waitForTimeout(QUIET_MS + 300);
    await check(page);
    expect(await madeReloads(page)).toEqual([]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expectTabs(page, ["[A.md •]"]);
    await expect.poll(() => copies(page)).toEqual([A_COPY]);
    await expectBackAfterCrash(page, "Original A");
  });
}

test("a tab that reloaded by itself while its file stayed there, and whose file then went and came back changed: it reloaded once, never again, and a start after a crash has the text it had", async ({
  page,
}) => {
  await openedA(page);
  await outside.change(page, A, "Someone else's\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Someone else's", {
    timeout: 3 * QUIET_MS,
  });
  await expectTabs(page, ["[A.md]"]);
  await outside.remove(page, A);
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Someone else's\n" }]);
  await outside.change(page, A, "Someone else's, again\n");
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await madeReloads(page)).toEqual([{ id: 1, result: A }]);
  await expect(lines(page).first()).toHaveText("Someone else's");
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectBackAfterCrash(page, "Someone else's");
  expect(await fileAt(page, A)).toBe("Someone else's, again\n");
});
