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
  answer,
  B,
  closeButton,
  expectTabs,
  lines,
  newTab,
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
  checks,
  expectMarker,
  fileAt,
  heldReplies,
  holdReplies,
  letReplies,
  outside,
  QUIET_MS,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";

// Kept copies go only on proof (decided on 2026-11-16). A copy is the only
// other place its tab's text is, so Rust
// removes one only once the user has settled that text, or a read of the
// file made for that purpose has just found it there: a Save or Save As
// that wrote it, Don't Save, the close of a tab with nothing unsaved whose
// file, read as it closes, holds its text, and the next start, for a copy
// its file holds. Nothing else removes one: not an undo back to the saved
// text, not a check's reply, empty or late, not a reload, and not a window
// close, stopped or not. Here: text kept for a window close because a check
// was out; an undo back to the saved text, with the file going before the
// next check (the two orders with a file that came back are
// in e2e/outsideBack.spec.ts, where such a file is now the user's to
// settle), the read at a tab's close each way, and, across the orders a
// file can go in, the one rule: started again without a close, as after a
// crash, the app has every tab's text, in its file or in a copy that comes
// back. The real App on the model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const A_COPY = { path: A, text: "Original A\n" };

/** The App, watching, with A open and unedited; its disk outlives it. */
async function openedA(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
}

/**
 * A is open and unedited, and so is an untitled tab with "n" typed in it,
 * whose text can't be kept: a window close asks about that one, and
 * Cancel stops the close. An untitled tab has no file to be unsure of.
 */
async function openedAAndUnkept(page: Page) {
  await openedA(page);
  await newTab(page);
  await page.keyboard.type("n");
  await failKeepsOf(page, 2);
  await expectTabs(page, ["A.md", "[Untitled •]"]);
}

const alert = (page: Page) => page.getByRole("alert");

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

const closeAnswers = (page: Page) =>
  page.evaluate(() => window.rustModel.closeAnswers);

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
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

/** Whether Rust was ever told that A has no unsaved changes. */
const toldClean = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.reports.some(
      ({ openId, modified }) => openId === 1 && !modified,
    ),
  );

/**
 * With a check that never answers out, the window's close is asked for
 * and cancelled at the untitled tab's question: A's text was kept for it,
 * and the window stays open.
 */
async function closeCancelled(page: Page) {
  await answer(page, "cancel");
  await requestClose(page);
  await expect.poll(() => closeAnswers(page)).toEqual([
    { request: 1, close: false },
  ]);
}

/** The next start has A's tab back, unsaved, and says its file has gone. */
async function expectBackGone(page: Page) {
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(alert(page)).toHaveText(GONE("A.md"), {
    timeout: 3 * QUIET_MS,
  });
  expect(await fileAt(page, A)).toBe(null);
}

/** A's file has gone, its tab says so, and its text is kept. */
async function goneA(page: Page) {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
}

/** A is open, with "!" typed at its end, and that text kept. */
async function keptA(page: Page) {
  await openedA(page);
  await typeAtEnd(page, "!");
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Original A!\n" }]);
}

/** Each close Rust was asked for: how, and what came of it. */
const closes = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.closes.map(({ result }, at) => ({
      how: window.rustModel.closedAs[at],
      result,
    })),
  );

// ---- Text kept for a window close because a check was out.

test("an empty reply from a check that looked before the file was deleted, heard while the window closes, is no proof the file is there: the text kept for the close stays, and the next start brings it back", async ({
  page,
}) => {
  await openedA(page);
  // A check finds the file there, and says nothing; its reply is held,
  // and the file is deleted before it is heard.
  await page.evaluate(() => {
    window.rustModel.hold = "check_files";
  });
  await check(page);
  expect(await page.evaluate(() => window.rustModel.checks.at(-1))).toEqual(
    [],
  );
  await outside.remove(page, A);
  await gate(page, "keep_unsaved");
  await requestClose(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "keep_unsaved", document: 1 },
  ]);
  // The empty reply arrives during the close, and then the keep finishes.
  await page.evaluate(() => window.rustModel.release());
  await page.waitForTimeout(50);
  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([A_COPY]);

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectBackGone(page);
  expect(await copies(page)).toEqual([A_COPY]);
});

test("a report of no unsaved changes still on its way as the window closes takes nothing with it: the text kept for the close stays, and the next start brings it back", async ({
  page,
}) => {
  await openedA(page);
  // Typed and undone: the report that nothing is unsaved reaches Rust,
  // and its reply is held.
  await typeAtEnd(page, "!");
  await page.waitForFunction(() =>
    window.rustModel.reports.some((r) => r.openId === 1 && r.modified),
  );
  await holdReplies(page, "set_modified");
  await page.keyboard.press("Control+z");
  await heldReplies(page, 1);
  await expectTabs(page, ["[A.md]"]);
  await openTab(page, B);
  await typeAtEnd(page, "!");

  // A's file goes, and the check that would find it never reaches Rust.
  await gate(page, "check_files", "keep_unsaved");
  await outside.remove(page, A);
  await focus(page);
  await waiting(page, 1);
  await requestClose(page);
  expect(
    (await waiting(page, 3)).map(({ cmd, document }) => `${cmd} ${document}`),
  ).toEqual(["check_files null", "keep_unsaved 1", "keep_unsaved 2"]);
  // A's keep finishes, B's waits, and the old report's reply arrives.
  await letThrough(page, 1);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await letReplies(page, ["set_modified"]);
  await holdReplies(page);
  await page.waitForTimeout(200);
  expect(await copies(page)).toEqual([A_COPY]);

  // B's keep finishes, and the window closes, the check never heard.
  await letThrough(page, 1);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([
    A_COPY,
    { path: B, text: "Original B!\n" },
  ]);
  // No report ever carried anything to remove.
  expect(
    await page.evaluate(() =>
      window.rustModel.reports.filter((report) => "discard" in report),
    ),
  ).toEqual([]);

  await restart(page);
  await expectTabs(page, ["A.md •", "[B.md •]"]);
  await expectBackGone(page);
});

for (const end of [
  "the app is started again before the check answers",
  "the checks then find the file gone",
] as const) {
  test(`a close that is cancelled takes nothing away: the text it kept for a tab whose check was out stays, and nothing is reported; ${end}`, async ({
    page,
  }) => {
    await openedAAndUnkept(page);
    await outside.remove(page, A);
    await checkStalled(page);
    await closeCancelled(page);
    expect((await rust(page)).questions).toEqual(["Untitled"]);

    // Well past the pause after which unsaved text is kept.
    await page.waitForTimeout(1400);
    expect(await copies(page)).toEqual([A_COPY]);
    expect(await toldClean(page)).toBe(false);
    // The tab is as it was: nothing unsaved of its own.
    await expectTabs(page, ["A.md", "[Untitled •]"]);

    if (end === "the app is started again before the check answers") {
      // As after a crash: no close.
      await restart(page);
      await expectTabs(page, ["[A.md •]"]);
      await expectBackGone(page);
      expect(await copies(page)).toEqual([A_COPY]);
      return;
    }
    await letCheckGo(page);
    await check(page);
    await tab(page, "A.md").click();
    await expect(alert(page)).toHaveText(GONE("A.md"));
    await expectMarker(page, "A.md", "gone");
    expect(await copies(page)).toEqual([A_COPY]);
    // Closing it asks.
    await answer(page, "cancel");
    await closeButton(page, "A.md").click();
    expect(await waitForQuestions(page, 2)).toEqual(["Untitled", "A.md"]);
    await expectTabs(page, ["[A.md •]", "Untitled •"]);
  });
}

test("a close that is cancelled, with the file there all along: the copy kept for it stays, and goes when the tab closes, which reads the file", async ({
  page,
}) => {
  await openedAAndUnkept(page);
  await checkStalled(page);
  await closeCancelled(page);
  await page.waitForTimeout(300);
  expect(await copies(page)).toEqual([A_COPY]);
  await expectTabs(page, ["A.md", "[Untitled •]"]);
  // With the check still out, A's close asks: Don't Save.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[Untitled •]"]);
  expect((await rust(page)).questions).toEqual(["Untitled", "A.md"]);
  expect(await closes(page)).toEqual([{ how: "discard", result: "ok" }]);
  expect(await copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A\n");
});

test("text kept for a window close that was cancelled, the check answered since: the tab closes unasked once Rust has read its file, and the copy goes with it", async ({
  page,
}) => {
  await openedAAndUnkept(page);
  await checkStalled(page);
  await closeCancelled(page);
  await letCheckGo(page);
  expect(await copies(page)).toEqual([A_COPY]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[Untitled •]"]);
  expect((await rust(page)).questions).toEqual(["Untitled"]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "ok" }]);
  expect(await copies(page)).toEqual([]);
});

// ---- An undo back to the saved text.

for (const when of ["before the pause ends", "after the pause"] as const) {
  test(`an undo back to the saved text removes no copy: the file gone before the next check, and the app started again ${when}, the tab's text comes back`, async ({
    page,
  }) => {
    await keptA(page);
    await gate(page, "check_files");
    await outside.remove(page, A);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() =>
      window.rustModel.reports.some((r) => r.openId === 1 && !r.modified),
    );
    await expectTabs(page, ["[A.md]"]);
    // Rust has heard that the tab has nothing unsaved: the copy is there.
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    if (when === "after the pause")
      await expect.poll(() => copies(page)).toEqual([A_COPY]);
    expect(await fileAt(page, A)).toBe(null);

    // As after a crash: no close.
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    // What the tab held, or, within a pause of the undo, what it held
    // one edit before.
    await expect(lines(page).first()).toHaveText(
      when === "after the pause" ? "Original A" : "Original A!",
    );
  });
}

// ---- The read at a tab's close.

test("a tab with nothing unsaved whose file was deleted since the last check: closing it reads the file, finds it gone, and asks; Cancel keeps it, and a window close then keeps its text", async ({
  page,
}) => {
  await openedA(page);
  await check(page);
  await outside.remove(page, A);
  // No check is out, and none has said anything: the tab looks sound.
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expect(status(page)).toContainText("The tab stays open");
  // Unsaved, and gone, from the moment Rust found the file gone, and its
  // text kept then.
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  // It takes typing again.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Backspace");
  await expect(lines(page).first()).toHaveText("Original A");

  // Before any check has said what became of the file, the window
  // closes: the tab's text is kept, and the next start brings it back.
  await gate(page, "check_files");
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  expect(await copies(page)).toEqual([A_COPY]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectBackGone(page);
});

test("a tab with nothing unsaved whose file was deleted since the last check: asked at its close, Don't Save drops it, and Save asks where to", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await check(page);
  await outside.remove(page, A);
  await outside.remove(page, B);
  await answer(page, "discard", "save");
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[A.md]"]);
  expect(await closes(page)).toEqual([
    { how: "unchanged", result: "kept" },
    { how: "discard", result: "ok" },
  ]);
  // A: Save, which finds the file gone, and asks; Save anyway writes it.
  await closeButton(page, "A.md").click();
  await answerPrompt(page, "Save anyway");
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual(["B.md", "A.md"]);
  expect(await fileAt(page, A)).toBe("Original A\n");
  expect(await fileAt(page, B)).toBe(null);
  expect((await closes(page)).slice(2)).toEqual([
    { how: "unchanged", result: "kept" },
    { how: "unchanged", result: "ok" },
  ]);
});

test("a tab with a copy and nothing unsaved, its file holding its text: it closes unasked, and the copy goes with it", async ({
  page,
}) => {
  await keptA(page);
  await page.keyboard.press("Control+z");
  await expectTabs(page, ["[A.md]"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual([]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "ok" }]);
  expect(await copies(page)).toEqual([]);
});

test("a tab with a copy and nothing unsaved, its file changed since the last check: Rust's read doesn't find its text, so it doesn't close unasked; Cancel leaves it unsaved with its copy, and the next start brings its text back in its own tab", async ({
  page,
}) => {
  await keptA(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await check(page);
  await outside.change(page, A, "Changed outside\n");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  expect(await closes(page)).toEqual([{ how: "unchanged", result: "kept" }]);
  // Nothing read holds the tab's text: the copy isn't removed.
  expect(await copies(page)).toEqual([A_COPY]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

// ---- Started again without a close: every tab's text is there.

/**
 * Each leaves A's file gone, with the app not having closed anything:
 * what A's tab must come back holding at the next start.
 */
const CRASHES: Record<string, (page: Page) => Promise<string>> = {
  "typed, kept and undone, the copy brought up to date, then the file deleted":
    async (page) => {
      await keptA(page);
      await page.keyboard.press("Control+z");
      await expect.poll(() => copies(page)).toEqual([A_COPY]);
      await outside.remove(page, A);
      return "Original A";
    },
  "found gone, put back and told so, typed in and undone, then deleted again":
    async (page) => {
      await goneA(page);
      await outside.putBack(page, A);
      await check(page);
      await expectTabs(page, ["[A.md •]"]);
      await typeAtEnd(page, "?");
      await expect
        .poll(() => copies(page))
        .toEqual([{ path: A, text: "Original A?\n" }]);
      await page.keyboard.press("Control+z");
      await expect.poll(() => copies(page)).toEqual([A_COPY]);
      await gate(page, "check_files");
      await outside.remove(page, A);
      return "Original A";
    },
  "found gone, put back with other text, reloaded as agreed, then deleted":
    async (page) => {
      await goneA(page);
      await outside.change(page, A, "Other text\n");
      await check(page);
      await page
        .locator(".file-notice")
        .getByRole("button", { name: "Reload", exact: true })
        .click();
      await answerPrompt(page, "Reload");
      await expect(lines(page).first()).toHaveText("Other text");
      await expect
        .poll(() => copies(page))
        .toEqual([{ path: A, text: "Other text\n" }]);
      await gate(page, "check_files");
      await outside.remove(page, A);
      return "Other text";
    },
  "typed and kept, reloaded as agreed, and the file deleted before the pause ends":
    async (page) => {
      await keptA(page);
      await outside.change(page, A, "Other text\n");
      await check(page);
      await page
        .locator(".file-notice")
        .getByRole("button", { name: "Reload", exact: true })
        .click();
      await gate(page, "check_files", "keep_unsaved");
      await answerPrompt(page, "Reload");
      await expect(lines(page).first()).toHaveText("Other text");
      await outside.remove(page, A);
      // The copy still holds the text the reload replaced.
      return "Original A!";
    },
  "kept for a window close that was cancelled, the check still out, then deleted":
    async (page) => {
      await openedAAndUnkept(page);
      await checkStalled(page);
      await closeCancelled(page);
      expect(await copies(page)).toEqual([A_COPY]);
      await outside.remove(page, A);
      return "Original A";
    },
  "asked about at its close because its file had gone, the question still up":
    async (page) => {
      await openedA(page);
      await check(page);
      await outside.remove(page, A);
      await gate(page, "check_files");
      await page.evaluate(() => {
        window.rustModel.hold = "ask_to_save";
      });
      await closeButton(page, "A.md").click();
      expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
      // Kept as soon as Rust's read found the file gone, with nobody
      // having answered.
      await expect.poll(() => copies(page)).toEqual([A_COPY]);
      return "Original A";
    },
  "asked about at its close because its file had gone, and cancelled, then a window close cancelled too":
    async (page) => {
      await openedAAndUnkept(page);
      await check(page);
      await outside.remove(page, A);
      await gate(page, "check_files");
      await answer(page, "cancel");
      await closeButton(page, "A.md").click();
      expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
      await closeCancelled(page);
      expect(await copies(page)).toEqual([A_COPY]);
      return "Original A";
    },
};

for (const [name, crash] of Object.entries(CRASHES)) {
  test(`started again without a close, the tab's text is there: ${name}`, async ({
    page,
  }) => {
    const text = await crash(page);
    expect(await fileAt(page, A)).toBe(null);
    await restart(page);
    // Back, with unsaved changes: its text is in no file.
    await expect
      .poll(async () =>
        (await tabStrip(page)).map((name) => name.replace(/[[\]]/g, "")),
      )
      .toContain("A.md •");
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText(text);
    expect(await fileAt(page, A)).toBe(null);
  });
}
