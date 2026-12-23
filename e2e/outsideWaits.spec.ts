import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  failKeepsOf,
  fullDisk,
  gate,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  answer,
  B,
  closeButton,
  expectOffered,
  expectTabs,
  lines,
  openTab,
  prompt,
  restart,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  check,
  fileAt,
  lastWrite,
  outside,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";

// A close never holds the other tabs for one tab's own file (decided on
// 2026-11-15): "a slow or unreachable file in tab A
// never delays anything in tab B, typing included". A tab's close, a
// Restore's close of the tab in its way, and a request to close the window
// each wait for a tab's saves and reloads, the Save chosen when asked
// included, outside the line the window's actions take turns in. So while
// that save or reload is on its way, or if it never answers, New opens a
// tab, another tab closes, and every other tab takes typing; when it
// answers, the close goes on, with the tabs as they are by then. Here each
// such call waits at a gate before Rust sees it, as a file that is slow to
// answer does. The real App on the model of the Rust commands
// (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A save of A that AnotherMD didn't finish left a copy of what A held before. */
const OFFER = {
  id: 7,
  path: A,
  savedAt: Date.UTC(2026, 10, 9),
  contents: "A before\n",
};

/** The App, watching; its disk outlives it. */
async function started(page: Page, init: (() => void)[] = [controlCalls]) {
  errors = await start(page, { init, restarts: true });
  await watching(page);
}

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

const closeAnswers = (page: Page) =>
  page.evaluate(() => window.rustModel.closeAnswers);

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/**
 * A check is asked for, and held before Rust sees it: it never answers.
 * Closing a tab it could tell of asks.
 */
async function checkStalled(page: Page) {
  await page.evaluate(() => {
    window.rustModel.defer = "check_files";
  });
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await page.waitForFunction(() => window.rustModel.defer === null);
}

/** New, by its button: a tab called Untitled is there, and active. */
async function newOpens(page: Page) {
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await expect(tab(page, "Untitled")).toBeVisible();
}

/** The next call waiting at the gate fails before Rust sees it. */
async function refuseNext(page: Page, cmd: string) {
  await page.evaluate((cmd) => {
    window.rustModel.reject = cmd;
  }, cmd);
  await letThrough(page, 0, true);
}

// ---- A tab's close.

test("a Save chosen as a tab closes, slow to answer, holds only that tab's close: another tab takes typing and closes, and New opens a tab", async ({
  page,
}) => {
  await started(page);
  await openTab(page, B);
  await openTab(page, A);
  // A check that never answers, so that closing A asks.
  await checkStalled(page);
  await gate(page, "save_file");
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([{ cmd: "save_file", document: null }]);

  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await answer(page, "discard");
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[A.md]"]);
  await newOpens(page);
  await expectTabs(page, ["A.md", "[Untitled]"]);
  expect((await rust(page)).questions).toEqual(["A.md", "B.md"]);

  // The save answers: A closes, with no second question.
  await letThrough(page, 0, true);
  await expectTabs(page, ["[Untitled]"]);
  expect(await lastWrite(page)).toEqual({
    contents: "Original A\n",
    result: A,
  });
  expect((await rust(page)).questions).toEqual(["A.md", "B.md"]);
});

test("a Save chosen as a tab closes that then fails: the tab stays, and says so, and what was done meanwhile stands", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await gate(page, "save_file");
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await newOpens(page);

  await refuseNext(page, "save_file");
  await tab(page, "A.md").click();
  await expect(status(page)).toContainText("Save failed");
  await expect(status(page)).toContainText(
    "The tab stays open, and the unsaved changes are still here.",
  );
  await expectTabs(page, ["[A.md •]", "Untitled"]);
  expect(await fileAt(page, A)).toBe("Original A\n");
  // It takes typing again.
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
});

test("a reload of a tab that starts while its close waits its turn, and is slow to answer, holds only that close: New opens a tab once the turn comes", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await openTab(page, B);
  await typeAtEnd(page, "!");
  await gate(page, "reload_document");
  // B's question is up, and A's close waits behind it.
  await answer(page, "cancel");
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
  });
  await closeButton(page, "B.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await closeButton(page, "A.md").click();
  // A's file changes, and A starts to reload by itself.
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "reload_document", document: null },
  ]);

  // B's question is answered: A's close doesn't keep the turn it gets.
  await page.evaluate(() => window.rustModel.release());
  await newOpens(page);
  await expectTabs(page, ["A.md", "B.md •", "[Untitled]"]);

  // The reload answers, and A, with nothing unsaved, closes.
  await answer(page, "discard");
  await letThrough(page, 0, true);
  await expectTabs(page, ["B.md •", "[Untitled]"]);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
});

test("Restore over a file open in a tab, with Save chosen for that tab and slow to answer: New opens a tab meanwhile, and then the tab closes and its copy is restored", async ({
  page,
}) => {
  // The start's look for copies is slow to answer: the user opens A,
  // whose own copy is asked about (Not now), and edits it.
  errors = await start(page, {
    offers: [OFFER],
    init: [
      () => {
        window.rustModel.hold = "recovery_offers";
      },
      controlCalls,
    ],
  });
  await openTab(page, A);
  await expectOffered(page, A);
  await prompt(page).getByRole("button", { name: "Not now" }).click();
  await typeAtEnd(page, "!");

  // The start's offer: Restore, which asks about A's changes: Save.
  await answer(page, "save");
  await gate(page, "save_file");
  await page.evaluate(() => window.rustModel.release());
  await expectOffered(page, A);
  await prompt(page).getByRole("button", { name: "Restore" }).click();
  await waiting(page, 1);
  await newOpens(page);
  await expectTabs(page, ["A.md •", "[Untitled]"]);

  await letThrough(page, 0, true);
  await expectTabs(page, ["Untitled", "[A.md]"]);
  await expect(lines(page).first()).toHaveText("A before");
  const model = await rust(page);
  expect(model.files[A]).toBe("A before\n");
  expect(model.offers).toEqual([]);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.resolutions).toEqual([
    { offer: 7, restore: true, result: "alreadyOpen 1" },
    { offer: 7, restore: true, result: A },
  ]);
});

// ---- The window's close.

test("a window close asked for while a save is slow to answer waits for it without holding anything: the tabs take typing, New opens a tab and a tab's close asks, and then the window closes with all of it kept", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await openTab(page, B);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);

  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await answer(page, "cancel");
  await closeButton(page, "B.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await newOpens(page);
  await page.keyboard.type("n");
  await expectTabs(page, ["A.md •", "B.md •", "[Untitled •]"]);
  expect(await closeAnswers(page)).toEqual([]);

  // The save answers: the close settles the tabs there are by now.
  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await closeAnswers(page)).toEqual([{ request: 1, close: true }]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect(await copies(page)).toEqual([
    { path: B, text: "Original B?\n" },
    { path: null, text: "n" },
  ]);
  await restart(page);
  await expectTabs(page, ["A.md", "B.md •", "[Untitled •]"]);
});

test("a window close asked for while a reload is slow to answer waits for it without holding anything: New opens a tab, and then the window closes", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await openTab(page, B);
  await gate(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await waiting(page, 1);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);

  await newOpens(page);
  await typeAtEnd(page, "n");
  expect(await closeAnswers(page)).toEqual([]);

  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect(await copies(page)).toEqual([{ path: null, text: "n" }]);
  await restart(page);
  await expectTabs(page, ["A.md", "B.md", "[Untitled •]"]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Changed outside");
});

test("a Save chosen as the window closes, slow to answer, holds that tab read-only and nothing else: another tab takes typing, New opens a tab, and then the window closes with what was typed kept", async ({
  page,
}) => {
  await started(page);
  await openTab(page, B);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  // A's text can't be kept, so the close asks about it: Save.
  await failKeepsOf(page, 2);
  await answer(page, "save");
  await gate(page, "save_file");
  await requestClose(page);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await waiting(page, 1);

  // A is being written: what is typed into it is refused.
  await page.keyboard.type("x");
  await settle(page);
  await expect(lines(page).first()).toHaveText("Original A!");
  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await newOpens(page);
  await expectTabs(page, ["B.md •", "A.md •", "[Untitled]"]);
  expect(await closeAnswers(page)).toEqual([]);

  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await closeAnswers(page)).toEqual([{ request: 1, close: true }]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect(await copies(page)).toEqual([{ path: B, text: "Original B?\n" }]);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  await restart(page);
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("Original B?");
});

test("a Save chosen as the window closes that then fails stops the close: the window stays open, the tab says why, and it takes typing again", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await failKeepsOf(page, 1);
  await answer(page, "save");
  await gate(page, "save_file");
  await requestClose(page);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await waiting(page, 1);

  await refuseNext(page, "save_file");
  await expect.poll(() => closeAnswers(page)).toEqual([
    { request: 1, close: false },
  ]);
  expect(await closed(page)).toBe(false);
  await expect(status(page)).toContainText("Save failed");
  await expect(status(page)).toContainText(
    "The window stays open, and the unsaved changes are still here.",
  );
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await expectTabs(page, ["[A.md •]"]);
});

test("a Save asked for while the window's close has the text kept, slow to answer: the close steps aside for it, the tabs take typing again and New opens a tab, and then the window closes", async ({
  page,
}) => {
  await started(page);
  await openTab(page, B);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await gate(page, "keep_unsaved", "save_file");
  await requestClose(page);
  expect(await waiting(page, 1)).toEqual([
    { cmd: "keep_unsaved", document: 2 },
  ]);
  // Save, with the tabs read-only for the close; then the keep finishes.
  await page.keyboard.press("Control+s");
  expect(
    (await waiting(page, 2)).map(({ cmd }) => cmd),
  ).toEqual(["keep_unsaved", "save_file"]);
  await letThrough(page, 0, true);
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Original A!\n" }]);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);

  // The close waits for the save with nothing held.
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await newOpens(page);
  await expectTabs(page, ["B.md", "A.md •", "[Untitled]"]);

  // The save writes the text it read; what was typed since is kept.
  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await closeAnswers(page)).toEqual([{ request: 1, close: true }]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!?\n" }]);
  expect((await rust(page)).questions).toEqual([]);
  await restart(page);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!?");
});

test("a check still out as the window's close steps aside for a Save, whose word that a file has gone comes meanwhile: the tab stays unsaved, and the window closes with its text kept", async ({
  page,
}) => {
  await started(page);
  await openTab(page, A);
  await openTab(page, B);
  await typeAtEnd(page, "!");
  // B's text can't be kept, so the close asks about it: Save.
  await failKeepsOf(page, 2);
  await answer(page, "save");
  // A's file goes, and the check that will find it gone never reaches
  // Rust until it is let go.
  await outside.remove(page, A);
  await gate(page, "check_files", "save_file");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await waiting(page, 1);
  await requestClose(page);
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  expect((await waiting(page, 2)).map(({ cmd }) => cmd)).toEqual([
    "check_files",
    "save_file",
  ]);
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Original A\n" }]);

  // The check answers between the close's two steps.
  await letThrough(page, 0, true);
  await expectTabs(page, ["A.md •", "[B.md •]"]);
  await expect(tab(page, "A.md").locator(".tab-disk")).toHaveAttribute(
    "data-disk",
    "gone",
  );
  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  expect(await fileAt(page, B)).toBe("Original B!\n");
  await restart(page);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A");
});

for (const typed of [false, true]) {
  test(`Don't Save for one tab and Save for the next as the window closes, the save slow to answer${typed ? ", and the first tab typed in meanwhile: it is asked about again, for its text as it is now" : ": the first tab isn't asked about twice, and the window closes"}`, async ({
    page,
  }) => {
    // Nothing can be kept, as on a full disk, so the close asks.
    await started(page, [controlCalls, fullDisk]);
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await openTab(page, B);
    await typeAtEnd(page, "?");
    await answer(page, "discard", "save", "cancel");
    await gate(page, "save_file");
    await requestClose(page);
    expect(await waitForQuestions(page, 2)).toEqual(["A.md", "B.md"]);
    await waiting(page, 1);

    if (typed) {
      await tab(page, "A.md").click();
      await typeAtEnd(page, "x");
      await expect(lines(page).first()).toHaveText("Original A!x");
    }
    await letThrough(page, 0, true);
    await expect.poll(() => closeAnswers(page)).toEqual([
      { request: 1, close: !typed },
    ]);
    const model = await rust(page);
    expect(model.files[B]).toBe("Original B?\n");
    expect(model.questions).toEqual(
      typed ? ["A.md", "B.md", "A.md"] : ["A.md", "B.md"],
    );
    if (typed) {
      // Nothing of A was dropped for the answer its older text got.
      expect(model.closed).toBe(false);
      await expectTabs(page, ["[A.md •]", "B.md"]);
      await expect(lines(page).first()).toHaveText("Original A!x");
    } else await expect.poll(() => closed(page)).toBe(true);
  });
}

test("a window close asked for while a tab's close waits for the Save chosen for it: neither holds New, and once the save answers the window closes with nothing lost", async ({
  page,
}) => {
  await started(page);
  await openTab(page, B);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await gate(page, "save_file");
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);
  await newOpens(page);
  await page.keyboard.type("n");

  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await closeAnswers(page)).toEqual([{ request: 1, close: true }]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect(await copies(page)).toEqual([{ path: null, text: "n" }]);
  expect((await rust(page)).questions).toEqual(["A.md"]);
});
