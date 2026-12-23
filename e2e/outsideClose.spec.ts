import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  failKeepsOf,
  gate,
  waiting,
} from "./appKeep.ts";
import {
  A,
  answer,
  B,
  closeButton,
  expectAsked,
  expectTabs,
  lines,
  openTab,
  restart,
  start,
  status,
  tab,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  check,
  checks,
  expectMarker,
  fileAt,
  heldReplies,
  holdReplies,
  lastWrite,
  letReplies,
  notice,
  outside,
  QUIET_MS,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";

// Closing with a check for outside changes still out (decided on
// 2026-11-15): "uncertain means ask, and a close never waits on a check". A
// check that is out when a tab or the window closes may have found a file
// gone, which leaves its tab's text nowhere else. Nothing waits to find
// out: a check that is slow, or never answers, holds no close, no New and
// no typing. Instead each tab the check could tell of is taken as one with
// unsaved changes: closing it asks (Save, Don't Save or Cancel), and
// closing the window keeps its text, which the next start brings back. What
// the check finds, when it does answer, is heard as it comes. The orders:
// the reply held on its way back, the call held before Rust sees it, a
// check that fails, each against a tab's close and the window's, with a
// keep or a save on its way too. The real App on the model of the Rust
// commands (e2e/rust.ts), as e2e/outsideRaces.spec.ts is.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const CHANGED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;
/** What a tab asked about only because a check is out says. */
const UNSURE = "hasn't yet heard whether another program has moved or deleted";

/** The App, watching, with A open and unedited; its disk outlives it. */
async function openedA(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
}

/** Wait until the model's folder holds exactly `expected`, in any order. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  const sorted = (all: { path: string | null; text: string }[]) =>
    [...all].sort((a, b) => a.text.localeCompare(b.text));
  await expect.poll(async () => sorted(await copies(page))).toEqual(
    sorted(expected),
  );
}

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Long enough for something that mustn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(300);

const alert = (page: Page) => page.getByRole("alert");

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/**
 * A check is asked for, and Rust answers it, with its reply held on its
 * way to the App: what it found is the last of `rustModel.checks`.
 */
async function checkedHeld(page: Page) {
  await holdReplies(page, "check_files");
  const before = await checks(page);
  await focus(page);
  await heldReplies(page, 1);
  expect(await checks(page)).toBe(before + 1);
  return page.evaluate(() => window.rustModel.checks.at(-1));
}

/**
 * Let the held check's reply reach the App, and hold no more: none from
 * before it goes, so a check the watcher starts as that one ends isn't
 * held either.
 */
async function letCheckReply(page: Page) {
  await holdReplies(page);
  await letReplies(page, ["check_files"]);
}

/**
 * A check is asked for, and held before Rust sees it: it never answers,
 * unless `rustModel.resume()` lets it go.
 */
async function checkStalled(page: Page) {
  await page.evaluate(() => {
    window.rustModel.defer = "check_files";
  });
  await focus(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
}

/**
 * Let the stalled check reach Rust, and wait for its answer: the first
 * that Rust gives from here, since the watcher has one check out at a time
 * (src/watch.ts). The wait is for a check more, not for one more exactly:
 * the watcher's next check comes 2 s after that answer, and on a busy
 * machine the test can be that long in looking again, so a wait for the
 * exact number would never see it.
 */
async function letCheckGo(page: Page) {
  const before = await checks(page);
  await page.evaluate(() => window.rustModel.resume());
  await page.waitForFunction(
    (before) => window.rustModel.checks.length > before,
    before,
  );
}

/**
 * A's file is deleted, and the check that finds nothing there, at both
 * its looks, tells of it, in a reply still on its way to the App.
 *
 * The checks' replies are held from before the file goes, and each that
 * told nothing (one that looked before the file went) is let through,
 * until one tells of it. So it doesn't matter which check that is: the
 * watcher's own tick can come before the one asked for here, and would
 * otherwise tell of the file, unheld.
 */
async function goneFoundHeld(page: Page) {
  await holdReplies(page, "check_files");
  await outside.remove(page, A);
  for (;;) {
    await focus(page);
    await heldReplies(page, 1);
    const found = await page.evaluate(() => window.rustModel.checks.at(-1));
    if (found?.length) {
      expect(found).toEqual([{ id: 1, disk: "gone", after: 0 }]);
      return;
    }
    await letReplies(page, ["check_files"]);
  }
}

/** Let every call waiting at the gate through, and gate no more. */
const openGate = (page: Page) =>
  page.evaluate(() => {
    window.calls.gate = [];
    for (const call of window.calls.waiting.splice(0)) call.go();
  });

/** The next start has A's tab back, unsaved, with `text`, and says it has gone. */
async function expectBackGone(page: Page, text: string) {
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText(text);
  await expect(alert(page)).toHaveText(GONE("A.md"), {
    timeout: 3 * QUIET_MS,
  });
  expect(await fileAt(page, A)).toBe(null);
}

// ---- The window's close.

// A unedited, B edited, and
// the reply that A's file has gone is still out when the close is asked
// for. It arrives during the close, before the keeps have finished, or
// never.
for (const reply of ["arrives during the close", "never arrives"] as const) {
  test(`the reply that an unedited tab's file has gone, still out when the window closes, and which ${reply}: the close doesn't wait for it, the tab's text is kept, and the next start brings it back`, async ({
    page,
  }) => {
    await openedA(page);
    await openTab(page, B);
    await typeAtEnd(page, "!");
    await gate(page, "keep_unsaved");
    await goneFoundHeld(page);
    await requestClose(page);
    // Both are kept at once: B's unsaved text, and A's, which the check
    // that is out may have found gone.
    const keeping = await waiting(page, 2);
    expect(keeping.map(({ document }) => document).sort()).toEqual([1, 2]);
    if (reply === "arrives during the close") {
      await letCheckReply(page);
      await expectMarker(page, "A.md", "gone");
    }
    await openGate(page);

    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    await expectCopies(page, [
      { path: A, text: "Original A\n" },
      { path: B, text: "Original B!\n" },
    ]);
    expect(await reloads(page)).toEqual([]);
    await restart(page);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B!");
    await expectBackGone(page, "Original A");
  });
}

test("a check that never answers doesn't hold the window: it closes at once, with the text of each tab the check could tell of kept, and the next start brings them back", async ({
  page,
}) => {
  await openedA(page);
  // The file has gone, which only the check that never answers would say.
  await outside.remove(page, A);
  await check(page);
  const before = await checks(page);
  await checkStalled(page);
  await requestClose(page);

  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  // No check answered under the close, and none was waited for.
  expect(await checks(page)).toBe(before);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectBackGone(page, "Original A");
});

test("a tab kept only because a check was out, when the window stays open after all: its copy stays, with nothing looked at or reported, until the tab closes, which reads its file and finds its text there", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "!");
  // B's text can't be kept, so the close asks about it, and is cancelled.
  await failKeepsOf(page, 2);
  await answer(page, "cancel");
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
  });
  await checkStalled(page);
  await requestClose(page);
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  // Kept while the close is settled, with the check still out.
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await page.evaluate(() => window.rustModel.release());
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closeAnswers))
    .toEqual([{ request: 1, close: false }]);
  // The close being stopped takes nothing away
  // (e2e/outsideKept.spec.ts has the orders): the tab has
  // nothing unsaved, as before, and its copy stays.
  await settle(page);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await expectTabs(page, ["A.md", "[B.md •]"]);
  // The check answers: nothing had happened to A. It closes unasked, once
  // Rust has read its file, and the copy goes with it.
  await letCheckGo(page);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md •]"]);
  const model = await rust(page);
  expect(model.questions).toEqual(["B.md"]);
  expect(model.closedAs).toEqual(["unchanged"]);
  await expectCopies(page, []);
});

for (const [choice, ends] of [
  ["cancel", "the window stays open, and the tab is as it was"],
  ["discard", "the window closes, with no copy of it"],
  ["save", "its text is written to its file, and the window closes"],
] as const) {
  test(`a tab the check that is out could tell of, whose text can't be kept as the window closes, is asked about; ${choice}: ${ends}`, async ({
    page,
  }) => {
    await openedA(page);
    await failKeepsOf(page, 1);
    await answer(page, choice);
    // Saved, the tab is one the check could still tell of: a check sent
    // before a save may reach Rust after it, and find the file gone
    // since. Its text still can't be kept, so it is asked about again,
    // and Don't Save then lets the window go, with the text in the file.
    if (choice === "save") await answer(page, "discard");
    await checkStalled(page);
    await requestClose(page);

    expect(await waitForQuestions(page, choice === "save" ? 2 : 1)).toEqual(
      choice === "save" ? ["A.md", "A.md"] : ["A.md"],
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closeAnswers))
      .toEqual([{ request: 1, close: choice !== "cancel" }]);
    expect(await copies(page)).toEqual([]);
    if (choice === "cancel") {
      expect(await closed(page)).toBe(false);
      await expectTabs(page, ["[A.md]"]);
      await expect(status(page)).toContainText(UNSURE);
      await expect(status(page)).toContainText("The window stays open");
      // It takes typing again.
      await typeAtEnd(page, "!");
      await expect(lines(page).first()).toHaveText("Original A!");
      return;
    }
    await expect.poll(() => closed(page)).toBe(true);
    if (choice === "save")
      expect(await lastWrite(page)).toEqual({
        contents: "Original A\n",
        result: A,
      });
    else expect(await lastWrite(page)).toBe(null);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
  });
}

test("a check that failed leaves the files' state unknown: the window closes with the tabs' text kept, and the next start, finding it in the file, removes the copy", async ({
  page,
}) => {
  await openedA(page);
  await page.evaluate(() => {
    window.rustModel.reject = "check_files";
  });
  await focus(page);
  await expect(status(page)).toContainText("Couldn't check the open files");
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect((await rust(page)).questions).toEqual([]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  // The file was there all along: the start reads it, and the copy, which
  // holds the same bytes, goes. The tab comes back from its file.
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectCopies(page, []);
});

test("a check that failed, then one that succeeds: the tab closes unasked again", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await page.evaluate(() => {
    window.rustModel.reject = "check_files";
  });
  await focus(page);
  await expect(status(page)).toContainText("Couldn't check the open files");
  // Unknown: closing B asks.
  await closeButton(page, "B.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expect(status(page)).toContainText("The tab stays open");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await check(page);
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[A.md]"]);
  expect((await rust(page)).questions).toEqual(["B.md"]);
});

for (const order of [
  ["check_files", "save_file"],
  ["save_file", "check_files"],
]) {
  test(`a file found gone after a save whose reply is on its way too, both still out when the window closes, ${order[0]}'s first: the saved text is kept`, async ({
    page,
  }) => {
    await openedA(page);
    await typeAtEnd(page, "!");
    await holdReplies(page, "save_file");
    await page.keyboard.press("Control+s");
    await heldReplies(page, 1);
    await outside.remove(page, A);
    await holdReplies(page, "save_file", "check_files");
    await focus(page);
    await heldReplies(page, 2);
    // Found after the save, as Rust says.
    expect(await page.evaluate(() => window.rustModel.checks.at(-1))).toEqual([
      { id: 1, disk: "gone", after: 1 },
    ]);
    expect(await copies(page)).toEqual([]);
    await requestClose(page);
    // The close waits for the tab's own save, as ever; not for the check.
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await letReplies(page, [order[0]]);
    if (order[0] === "check_files") {
      // Heard only after the save it was found after: the close waits on.
      await settle(page);
      expect((await rust(page)).closeAnswers).toEqual([]);
      await letReplies(page, [order[1]]);
    }
    // With the save heard, the window closes, the check heard or not.
    await expect.poll(() => closed(page)).toBe(true);
    await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
    expect((await rust(page)).questions).toEqual([]);
    await holdReplies(page);
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    await expectBackGone(page, "Original A!");
  });
}

// The tab's text was kept for the close, because the check was out, and
// that copy stays. The tab itself has nothing unsaved, so once the close
// is cancelled it reloads by itself, as any such tab does: one undo step,
// and the copy then follows its text.
test("a file found changed by a check that answers while a close is settled reloads nothing under it; the close cancelled, the tab reloads by itself, and its copy follows its text", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await failKeepsOf(page, 2);
  await answer(page, "cancel");
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
  });
  await outside.change(page, A, "Changed outside\n");
  expect(await checkedHeld(page)).toEqual([
    { id: 1, disk: "changed", after: 0 },
  ]);
  await requestClose(page);
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await letCheckReply(page);
  await page.waitForTimeout(QUIET_MS + 300);
  expect(await reloads(page)).toEqual([]);

  await page.evaluate(() => window.rustModel.release());
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closeAnswers))
    .toEqual([{ request: 1, close: false }]);
  // The window stays: the reload that waited goes ahead.
  await expect
    .poll(() => reloads(page), { timeout: 3 * QUIET_MS })
    .toEqual([{ id: 1, result: A }]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expectTabs(page, ["[A.md]", "B.md •"]);
  await expect(notice(page)).toHaveCount(0);
  // The copy kept for the close is still there, and holds the tab's text
  // as it is now, after its pause.
  await expectCopies(page, [{ path: A, text: "Changed outside\n" }]);
  // Ctrl+Z brings back the text the reload replaced, unsaved, and kept.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]", "B.md •"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
});

test("a file found changed by a check still out when the window closes: nothing reloads, and the next start has the tab's text, unsaved, with the notice", async ({
  page,
}) => {
  await openedA(page);
  await outside.change(page, A, "Changed outside\n");
  expect(await checkedHeld(page)).toEqual([
    { id: 1, disk: "changed", after: 0 },
  ]);
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await reloads(page)).toEqual([]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await holdReplies(page);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(alert(page)).toHaveText(CHANGED("A.md"), {
    timeout: 3 * QUIET_MS,
  });
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

// ---- A tab's close.

test("a check that never answers holds nothing: closing a tab asks at once, New opens a tab, and typing goes on", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await gate(page, "check_files");
  await focus(page);
  await waiting(page, 1);
  // B has nothing unsaved, but the check could tell of it: asked, at
  // once, and Cancel (the model's answer with none given) keeps it.
  await closeButton(page, "B.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and its text is still here.",
  );
  // Typing in it goes on.
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original B!");
  // New isn't behind anything.
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await expectTabs(page, ["A.md", "B.md •", "[Untitled]"]);
  await page.keyboard.type("typed at once");
  await expect(lines(page).first()).toHaveText("typed at once");
  // Don't Save closes A, asked about too, with the check still out.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md •]", "Untitled •"]);
  expect((await rust(page)).questions).toEqual(["B.md", "A.md"]);
  // Still out: nothing waited for it.
  expect(await waiting(page, 1)).toEqual([
    { cmd: "check_files", document: null },
  ]);
  await openGate(page);
});

test("an untitled tab with nothing in it closes unasked with a check out: it has no file to be unsure of", async ({
  page,
}) => {
  await openedA(page);
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["A.md", "[Untitled]"]);
  await checkStalled(page);
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["[A.md]"]);
  expect((await rust(page)).questions).toEqual([]);
});

test("the reply that a tab's file has gone, still out when the tab is closed: asked at once; Cancel keeps the tab, and the reply, when it comes, leaves it unsaved, with its notice and its text kept; the file put back takes nothing back, and closing the tab asks again", async ({
  page,
}) => {
  await openedA(page);
  await goneFoundHeld(page);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md]"]);
  await expect(status(page)).toContainText("The tab stays open");
  await letCheckReply(page);

  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectMarker(page, "A.md", "gone");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  // The file put back takes nothing back: the tab is unsaved still, with
  // its copy, and its notice offers Reload.
  await outside.putBack(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await settle(page);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  // Closing the tab asks again; Don't Save drops it, and its copy.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "A.md"]);
  expect(model.closedAs).toEqual(["discard"]);
  await expectCopies(page, []);
});

test("the reply that a tab's file has gone, still out when the tab is closed, and Don't Save: the tab closes at once, as the user said, and the late reply does nothing", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await goneFoundHeld(page);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[B.md]"]);
  await letCheckReply(page);
  await settle(page);
  await expectTabs(page, ["[B.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectCopies(page, []);
  // The checks go on for the tab that is left.
  await outside.change(page, B, "B changed after the close\n");
  await check(page);
  await expect
    .poll(() => reloads(page), { timeout: 3 * QUIET_MS })
    .toEqual([{ id: 2, result: B }]);
  await expect(lines(page).first()).toHaveText("B changed after the close");
});

test("a file that has gone, which only a check still out would say, and Save at the tab's close: the save finds it gone and asks, and Cancel keeps the tab and its text", async ({
  page,
}) => {
  await openedA(page);
  await goneFoundHeld(page);
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectAsked(page, A, "is no longer on disk");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(status(page)).toContainText("nothing was written");
  // The save's own check found the file gone: the tab is unsaved from
  // that moment, with its text kept, before any check has said so.
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await fileAt(page, A)).toBe(null);
  await letCheckReply(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
});

test("Save at the close of a tab a stalled check could tell of writes its file, and the tab then closes without a second question: the file holds its text", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await checkStalled(page);
  await answer(page, "save");
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[A.md]"]);
  expect((await rust(page)).questions).toEqual(["B.md"]);
  expect(await lastWrite(page)).toEqual({
    contents: "Original B\n",
    result: B,
  });
  expect(await fileAt(page, B)).toBe("Original B\n");
});

for (const order of [
  ["check_files", "save_file"],
  ["save_file", "check_files"],
]) {
  test(`a file found gone after a save whose reply is on its way too, both still out as its tab closes, ${order[0]}'s first: closing asks, and the saved text is kept`, async ({
    page,
  }) => {
    await openedA(page);
    await typeAtEnd(page, "!");
    await holdReplies(page, "save_file");
    await page.keyboard.press("Control+s");
    await heldReplies(page, 1);
    await outside.remove(page, A);
    await holdReplies(page, "save_file", "check_files");
    await focus(page);
    await heldReplies(page, 2);
    expect(await page.evaluate(() => window.rustModel.checks.at(-1))).toEqual([
      { id: 1, disk: "gone", after: 1 },
    ]);
    await answer(page, "cancel");
    await closeButton(page, "A.md").click();
    // The close waits for the tab's own save, as ever.
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);
    await letReplies(page, [order[0]]);
    if (order[0] === "check_files") {
      await settle(page);
      expect((await rust(page)).questions).toEqual([]);
      await letReplies(page, [order[1]]);
    }
    // With the save heard, it is asked about: the check found it gone, or
    // is still out.
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expect(tab(page, "A.md")).toHaveCount(1);
    if (order[0] === "save_file") await letReplies(page, [order[1]]);
    await holdReplies(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(alert(page)).toHaveText(GONE("A.md"));
    await expect(lines(page).first()).toHaveText("Original A!");
    await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  });
}

test("a tab with unsaved changes and Don't Save closes with a check out, and the late reply does nothing", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await goneFoundHeld(page);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  await letCheckReply(page);
  await settle(page);
  await expectTabs(page, []);
  await expectCopies(page, []);
});
