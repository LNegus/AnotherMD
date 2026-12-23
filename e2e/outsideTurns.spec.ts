import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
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
  open,
  openTab,
  reopen,
  restart,
  rustTabs,
  settle,
  start,
  status,
  tab,
  tabStrip,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  check,
  fileAt,
  notice,
  outside,
  QUIET_MS,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";

// Rust's turn with a document, held by a slow read or write, holds only
// that document's tab (decided on 2026-11-16). Rust
// runs a document's keeps, saves, reloads and closes one at a time
// (src-tauri/src/keep.rs, `Keeping::turn`), and a keep that writes, or a
// close that reads the file, holds that turn meanwhile, which a slow drive
// can make long. Whatever of a tab's the App sends then answers only once
// that has ended. So nothing that waits for such an answer waits in the
// line the window's actions take turns in: Rust's close of a tab's document
// is sent in the tab's step and answered outside it. Here the model's turn
// is held (`rustModel.stall`), or a close is held on its way to Rust or
// back, and New, an Open, another tab's typing and close, and a window
// close are tried against it. The real App on the model of the Rust
// commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const A_COPY = { path: A, text: "Original A\n" };
/** What a tab whose file a close found gone says as it is asked about. */
const MISSING = "This tab's file no longer holds its text";
const CHANGED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;

/** The App, watching, with A and then B open, unedited; A is document 1. */
async function openedAB(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
  await openTab(page, B);
}

const alert = (page: Page) => page.getByRole("alert");

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

const closeAnswers = (page: Page) =>
  page.evaluate(() => window.rustModel.closeAnswers);

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/** New, by its button: a tab called Untitled is there, and active. */
async function newOpens(page: Page) {
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await expect(tab(page, "Untitled")).toBeVisible();
}

/**
 * The next call of `cmd` takes its document's turn in Rust and waits
 * there, as at a read of a slow drive, until `proceed()`.
 */
const stall = (page: Page, cmd: string) =>
  page.evaluate((cmd) => {
    window.rustModel.stall = cmd;
  }, cmd);

/** Wait until the call to stall has taken its document's turn. */
const stalled = (page: Page) =>
  page.waitForFunction(() => window.rustModel.stall === null);

/** The read the stalled call waited at ends. */
const proceed = (page: Page) =>
  page.evaluate(() => window.rustModel.proceed());

/** Each close Rust has made: of which document, how, and what came of it. */
const closes = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.closes.map(({ openId, result }, at) => ({
      id: openId,
      how: window.rustModel.closedAs[at],
      result,
    })),
  );

/** The copies kept for the file at `path`. */
const copiesOf = async (page: Page, path: string) =>
  (await copies(page)).filter((copy) => copy.path === path);

/** Every `set_tabs` Rust refused. */
const tabsRefused = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.tabsSet.filter(({ result }) => result !== "ok"),
  );

/** The tab bar, without the mark of the active tab. */
const names = async (page: Page) =>
  (await tabStrip(page)).map((name) => name.replace(/[[\]]/g, ""));

/**
 * A and B are open, B active. A has "!" typed at its end, and the keep of
 * that text, sent after its pause, stalls in A's turn in Rust: a write to
 * a slow drive. Whatever Rust is asked about A's document next waits its
 * turn behind it.
 */
async function keepStalled(page: Page) {
  await openedAB(page);
  await tab(page, "A.md").click();
  await stall(page, "keep_unsaved");
  await typeAtEnd(page, "!");
  await stalled(page);
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md •", "[B.md]"]);
}

// ---- A call that holds the turn (first seen with a look at a file that
// came back, which is no longer made).

test("a keep slow to write holds Rust's turn with that tab's document and nothing else: Don't Save at the tab's close takes the tab away at once, another tab takes typing and closes, and New opens a tab", async ({
  page,
}) => {
  await keepStalled(page);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  // Rust hasn't closed A's document: its close waits behind the keep.
  await settle(page);
  expect(await closes(page)).toEqual([]);

  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await newOpens(page);
  await expectTabs(page, ["B.md •", "[Untitled]"]);
  await page.keyboard.type("typed at once");
  await expect(lines(page).first()).toHaveText("typed at once");
  // B closes too, in its own turn.
  await answer(page, "discard");
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[Untitled •]"]);
  await expect
    .poll(() => closes(page))
    .toEqual([{ id: 2, how: "discard", result: "ok" }]);

  // The write ends: the keep answers, and then A's document closes, its
  // copy with it, as the user said.
  await proceed(page);
  await expect.poll(() => closes(page)).toEqual([
    { id: 2, how: "discard", result: "ok" },
    { id: 1, how: "discard", result: "ok" },
  ]);
  expect(await copiesOf(page, A)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A\n");
  await expectTabs(page, ["[Untitled •]"]);
  expect(await tabsRefused(page)).toEqual([]);
});

test("a file opened again while Rust's close of its tab waits behind a slow keep: New isn't held, and the file opens once the close has ended, read again", async ({
  page,
}) => {
  await keepStalled(page);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  // Rust still has A's document open: the Open waits for its close,
  // outside the line.
  await open(page, A);
  await settle(page);
  await expectTabs(page, ["[B.md]"]);
  await newOpens(page);
  await expectTabs(page, ["B.md", "[Untitled]"]);

  await proceed(page);
  await expectTabs(page, ["B.md", "Untitled", "[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(notice(page)).toHaveCount(0);
  const model = await rustTabs(page);
  expect(model.open.filter(({ path }) => path === A)).toHaveLength(1);
  expect(model.open.find(({ path }) => path === A)?.id).not.toBe(1);
  expect(await copiesOf(page, A)).toEqual([]);
  // The new tab is a tab like any other.
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("Save chosen at the close of a tab whose keep is slow to write: the save waits its turn in Rust, outside the line, New opens a tab, and then the tab is saved and closes", async ({
  page,
}) => {
  await keepStalled(page);
  await tab(page, "A.md").click();
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await settle(page);
  expect(await fileAt(page, A)).toBe("Original A\n");
  await newOpens(page);
  await expectTabs(page, ["A.md •", "B.md", "[Untitled]"]);

  await proceed(page);
  await expectTabs(page, ["B.md", "[Untitled]"]);
  expect(await fileAt(page, A)).toBe("Original A!\n");
  expect((await rust(page)).questions).toEqual(["A.md"]);
  await expect.poll(() => closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  expect(await copiesOf(page, A)).toEqual([]);
});

// ---- The read at an unasked close.

test("Rust's read of a file as its tab closes unasked, slow to answer, holds only that tab: it stays where it is, read-only, another tab takes typing, New opens a tab, and a second press of its close button asks Rust for nothing more", async ({
  page,
}) => {
  await openedAB(page);
  await stall(page, "close_document");
  await closeButton(page, "A.md").click();
  await stalled(page);
  await settle(page);
  // Still shown, and Rust has the tabs without it, for the title.
  await expectTabs(page, ["A.md", "[B.md]"]);
  expect((await rustTabs(page)).tabs).toEqual([2]);
  // It takes no typing while Rust reads.
  await tab(page, "A.md").click();
  await typeAtEnd(page, "x");
  await settle(page);
  await expect(lines(page).first()).toHaveText("Original A");
  // A second press, and Ctrl+W.
  await closeButton(page, "A.md").click();
  await page.keyboard.press("Control+w");

  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await newOpens(page);
  await expectTabs(page, ["A.md", "B.md •", "[Untitled]"]);
  expect(await closes(page)).toEqual([]);

  await proceed(page);
  await expectTabs(page, ["B.md •", "[Untitled]"]);
  await settle(page);
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  expect((await rust(page)).questions).toEqual([]);
  expect(await tabsRefused(page)).toEqual([]);
  expect((await rustTabs(page)).tabs).toEqual([2, 3]);
});

test("a window close asked for while Rust reads a file for its tab's close: it waits for that, holding nothing, and then closes with the tabs there are", async ({
  page,
}) => {
  await openedAB(page);
  await typeAtEnd(page, "?");
  await stall(page, "close_document");
  await closeButton(page, "A.md").click();
  await stalled(page);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original B?!");
  await newOpens(page);

  await proceed(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect((await rust(page)).questions).toEqual([]);
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  expect(await copies(page)).toEqual([{ path: B, text: "Original B?!\n" }]);
  // An untitled tab with nothing in it has nothing to come back with.
  await restart(page);
  await expect.poll(() => names(page)).toEqual(["B.md •"]);
});

test("a file deleted while its tab's close is on its way to Rust: Rust reads it as it closes, finds it gone, and the tab is asked about; Cancel keeps it, and it takes typing again", async ({
  page,
}) => {
  await openedAB(page);
  await check(page);
  await gate(page, "close_document", "check_files");
  await closeButton(page, "A.md").click();
  expect(await waiting(page, 1)).toEqual([
    { cmd: "close_document", document: null },
  ]);
  await outside.remove(page, A);
  await answer(page, "cancel");
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
  });
  await letThrough(page, 0, true);

  // It is a tab whose file went from that moment: unsaved, with its
  // notice. While it is asked about, its status line says why.
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expect(status(page)).toContainText(MISSING);
  await page.evaluate(() => window.rustModel.release());
  await expect(status(page)).toContainText("The tab stays open");
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  // One of the tabs again, as Rust has them.
  await expect.poll(async () => (await rustTabs(page)).tabs).toEqual([1, 2]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await tabsRefused(page)).toEqual([]);
});

test("the word that a file has gone, heard while its tab's close is on its way to Rust: the tab's text is kept, the close finds the file gone, and the tab is asked about, with its notice", async ({
  page,
}) => {
  await openedAB(page);
  await tab(page, "A.md").click();
  await gate(page, "close_document");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  // Deleted, and found gone by a check, with the close still on its way.
  await outside.remove(page, A);
  await check(page);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await answer(page, "cancel");
  await letThrough(page, 0, true);

  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
});

test("a file found changed while its tab's close is on its way to Rust: Rust's read doesn't find the tab's text, so the tab stays and is asked about, its text kept, and nothing reloads", async ({
  page,
}) => {
  await openedAB(page);
  await gate(page, "close_document");
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await letThrough(page, 0, true);
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("Rust's word that it didn't close a tab whose file holds other bytes, passed on its way by a check's reply that says so: the tab is asked about, and its notice says the file has changed, though Rust says that once", async ({
  page,
}) => {
  await openedAB(page);
  await check(page);
  await outside.change(page, A, "Changed outside\n");
  await page.evaluate(() => {
    window.rustModel.hold = "close_document";
  });
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  await expect.poll(() => closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  // The check comes after the close in Rust, and is heard before it.
  await check(page);
  expect((await rust(page)).checks.at(-1)).toEqual([
    { id: 1, disk: "changed", after: 0 },
  ]);
  expect(await reloads(page)).toEqual([]);
  await page.evaluate(() => window.rustModel.release());
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  // Nothing more is told, and nothing reloads.
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect((await rust(page)).checks.at(-1)).toEqual([]);
  expect(await reloads(page)).toEqual([]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect(lines(page).first()).toHaveText("Original A");
});

test("Rust's word that a close found the file gone, slow to come: New opens a tab meanwhile, and a window close asked for then waits for it, and keeps the tab's text for the next start", async ({
  page,
}) => {
  await openedAB(page);
  await check(page);
  await gate(page, "check_files");
  await outside.remove(page, A);
  await page.evaluate(() => {
    window.rustModel.hold = "close_document";
  });
  await closeButton(page, "A.md").click();
  await expect.poll(() => closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  await newOpens(page);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);

  // The word comes: the tab is asked about (Cancel, with no answer
  // given), and the window close, which waited, keeps its text.
  await page.evaluate(() => window.rustModel.release());
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([A_COPY]);
  await restart(page);
  await expect.poll(() => names(page)).toEqual(["A.md •", "B.md"]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(alert(page)).toHaveText(GONE("A.md"), {
    timeout: 3 * QUIET_MS,
  });
});

test("Rust's word that it didn't close a tab whose file holds other bytes, slow to come: a window close asked for meanwhile waits for it, and keeps the tab's text, which the next start brings back in its own tab", async ({
  page,
}) => {
  await openedAB(page);
  await check(page);
  await gate(page, "check_files");
  await outside.change(page, A, "Changed outside\n");
  await page.evaluate(() => {
    window.rustModel.hold = "close_document";
  });
  await closeButton(page, "A.md").click();
  await expect.poll(() => closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  await requestClose(page);
  await settle(page);
  expect(await closeAnswers(page)).toEqual([]);

  await page.evaluate(() => window.rustModel.release());
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([A_COPY]);
  expect(await reloads(page)).toEqual([]);
  await restart(page);
  await expect.poll(() => names(page)).toEqual(["A.md •", "B.md"]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await fileAt(page, A)).toBe("Changed outside\n");
});

test("a close Rust refuses to make proves nothing: the tab counts as one whose file went, is asked about, and Cancel keeps it", async ({
  page,
}) => {
  await openedAB(page);
  await page.evaluate(() => {
    window.rustModel.reject = "close_document";
  });
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(status(page)).toContainText("The tab stays open");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("the last closed tab reopened while Rust's close of it is on its way: the reopen waits for the close, and brings that tab back where it was", async ({
  page,
}) => {
  await openedAB(page);
  await gate(page, "close_document");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await reopen(page);
  await settle(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  await letThrough(page, 0, true);
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(lines(page).first()).toHaveText("Original A");
  const model = await rustTabs(page);
  expect(model.open.map(({ path }) => path).sort()).toEqual([A, B]);
  expect(model.open.find(({ path }) => path === A)?.id).not.toBe(1);
});

test("a file opened again while its tab's unasked close is on its way to Rust: it opens once Rust has closed it, in a tab of its own", async ({
  page,
}) => {
  await openedAB(page);
  await gate(page, "close_document");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await open(page, A);
  await settle(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  await letThrough(page, 0, true);
  await expectTabs(page, ["B.md", "[A.md]"]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await tabsRefused(page)).toEqual([]);
});

test("a keep of a tab's text still on its way as the tab closes unasked: Rust closes the document, its copy with it, and the keep that comes after is refused, leaving none", async ({
  page,
}) => {
  await openedAB(page);
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Original A!\n" }]);
  // Undone: the copy is to follow the text back, and its keep waits on
  // its way to Rust.
  await gate(page, "keep_unsaved");
  await page.keyboard.press("Control+z");
  await waiting(page, 1);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  expect(await copies(page)).toEqual([]);
  await letThrough(page, 0, true);
  await settle(page);
  expect(await copies(page)).toEqual([]);
  expect((await rust(page)).questions).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A\n");
});

test("Rust's word that a tab's document closed, slow to come, and its file opened again meanwhile: it opens in a tab of its own, and the old tab goes when the word comes", async ({
  page,
}) => {
  await openedAB(page);
  await page.evaluate(() => {
    window.rustModel.hold = "close_document";
  });
  await closeButton(page, "A.md").click();
  await expect.poll(() => closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  // Rust has closed document 1, so the file opens anew, beside the tab
  // that is still to hear of it.
  await open(page, A);
  await expect.poll(() => names(page)).toEqual(["A.md", "B.md", "A.md"]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("Original A!");

  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["B.md", "[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await settle(page);
  expect(await tabsRefused(page)).toEqual([]);
  const model = await rustTabs(page);
  expect(model.tabs).toEqual([2, 3]);
  expect((await rust(page)).questions).toEqual([]);
});

test("a file that can't be read as its tab closes unasked proves nothing: the tab counts as one whose file went, and is asked about, its text kept at once; Cancel keeps it, the next check says the file is there, and Reload, agreed to, settles it", async ({
  page,
}) => {
  await openedAB(page);
  await check(page);
  await page.evaluate((path) => {
    window.rustModel.unreadable.push(path);
  }, A);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expect(status(page)).toContainText("The tab stays open");
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  expect(await closes(page)).toEqual([
    { id: 1, how: "unchanged", result: "kept" },
  ]);
  // The check says the file holds what the tab knows. That takes nothing
  // back: the tab asks, and nothing reloads by itself.
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectTabs(page, ["[A.md •]", "B.md"]);
  expect(await copies(page)).toEqual([A_COPY]);
  await notice(page).getByRole("button", { name: "Reload", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Reload", exact: true })
    .click();
  await expectTabs(page, ["[A.md]", "B.md"]);
  // Then it closes unasked, once Rust has read its file again, and its
  // copy goes with it.
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  expect((await closes(page)).slice(1)).toEqual([
    { id: 1, how: "unchanged", result: "ok" },
  ]);
  expect(await copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Original A\n");
});

test("started again while a tab with a copy was closing, its file gone since: the copy's text comes back", async ({
  page,
}) => {
  await openedAB(page);
  await tab(page, "A.md").click();
  // Typed, kept and undone: the copy follows the text back.
  await typeAtEnd(page, "!");
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "Original A!\n" }]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => copies(page)).toEqual([A_COPY]);
  await check(page);
  await gate(page, "close_document", "check_files");
  await closeButton(page, "A.md").click();
  await waiting(page, 1);
  await outside.remove(page, A);

  // As after a crash: no close reached Rust.
  await restart(page);
  expect(await copies(page)).toEqual([A_COPY]);
  await expect.poll(async () => (await names(page)).length).toBe(2);
  const back = (await names(page)).find((name) => name.endsWith("•"));
  expect(back).toBeDefined();
  await tab(page, (back ?? "").replace(" •", "")).click();
  await expect(lines(page).first()).toHaveText("Original A");
});
