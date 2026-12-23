import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  DISK_FULL,
  failKeepsOf,
  gate,
  keeps,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  activeTab,
  answer,
  B,
  C,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
  openTab,
  restart,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Closing the window, or quitting, with unsaved tabs, in the App: nothing
// is asked. Once the saves in flight have finished, every tab goes
// read-only, each unsaved tab's text is handed to Rust to keep, untitled
// tabs included, and the window closes once every copy is on disk. The next
// start brings those tabs back (`restart()`: the model's disk outlives the
// reload). Only a tab whose text couldn't be kept is asked about: Save,
// Don't Save or Cancel. Then the orders the keeps, a save, the answer and
// other actions can come in, with each held back in turn (`gate`, and the
// model's `defer`, `hold` and `reject`). e2e/tabsQuit.spec.ts asks about
// every tab, with every keep failing.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A with CRLF line endings, which its kept text and its saves keep. */
const CRLF = { ...FILES, [A]: "Original A\r\nsecond line\r\n" };

const STAYS = "The window stays open, and the unsaved changes are still here.";
const NOT_KEPT = `The unsaved changes couldn't be kept: ${DISK_FULL}`;

/** Rust's close request, which the App is told of. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** A with "!" typed and B with "?" typed, B active, nothing kept yet. */
async function twoUnsaved(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await expectTabs(page, ["A.md •", "[B.md •]"]);
}

test("closing the window with four tabs asks nothing, and the next start brings back the three with anything in them, with their unsaved text exact", async ({
  page,
}) => {
  errors = await start(page, {
    files: CRLF,
    init: controlCalls,
    restarts: true,
  });
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await newTab(page);
  await page.keyboard.type("Draft");
  await page.keyboard.press("Enter");
  await page.keyboard.type("café 😀");
  await openTab(page, B);
  await newTab(page);
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md •", "Untitled •", "[B.md]", "Untitled 2"]);

  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  let model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  // Only the two with unsaved changes were kept, each exactly.
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A edited\r\nsecond line\r\n" },
    { path: null, text: "Draft\ncafé 😀" },
  ]);
  // No document is closed in Rust, which would remove its copy.
  expect(model.closes).toEqual([]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(CRLF);

  await restart(page);
  await expectTabs(page, ["A.md •", "Untitled •", "[B.md]"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(marker(page)).toBeHidden();
  await expect(lines(page).first()).toHaveText("Original B");
  await expect(status(page)).toHaveText(
    "2 tabs came back with unsaved changes",
  );
  model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.files).toEqual(CRLF);
  expect(model.writes).toEqual([]);
  // The restored copies stay their tabs' own.
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A edited\r\nsecond line\r\n" },
    { path: null, text: "Draft\ncafé 😀" },
  ]);
  await expect
    .poll(async () => (await rust(page)).title)
    .toBe("B.md — AnotherMD");

  // Each kept tab at its top, its undo history starting at the kept text.
  await tab(page, "Untitled").click();
  await expect(marker(page)).toBeVisible();
  expect(await activeTab(page)).toMatchObject({
    doc: "Draft\ncafé 😀",
    anchor: 0,
    head: 0,
    undo: 0,
    redo: 0,
  });
  await tab(page, "A.md").click();
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A edited\nsecond line\n",
    anchor: 0,
    undo: 0,
  });
  await expect(status(page)).toHaveText("");
  // Undo has nothing to undo, and the tab stays unsaved.
  await page.keyboard.press("Control+z");
  await expect(marker(page)).toBeVisible();
  expect((await rust(page)).files).toEqual(CRLF);

  // Its Save writes the kept text, CRLF and all, and asks nothing: the
  // file is as it was when the text was kept.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 32);
  await expect(marker(page)).toBeHidden();
  expect((await rust(page)).files).toEqual({
    ...CRLF,
    [A]: "Original A edited\r\nsecond line\r\n",
  });
  expect(await copies(page)).toEqual([{ path: null, text: "Draft\ncafé 😀" }]);
});

test("with nothing unsaved, the window closes without a keep", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await newTab(page);
  await requestClose(page);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await keeps(page)).toEqual([]);
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(status(page)).toHaveText("");
});

test.describe("keeping fails for one of two unsaved tabs: only that tab is asked about", () => {
  test("Cancel leaves the window open, both tabs editable, and the other tab's copy kept", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "cancel");
    await requestClose(page);
    await waitForCount(page, "closeAnswers", 1);
    let model = await rust(page);
    expect(model.questions).toEqual(["B.md"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
    expect(model.closed).toBe(false);
    await expect(status(page)).toHaveText(`${NOT_KEPT}. ${STAYS}`);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    for (const [name, text] of [
      ["B.md", "Original B?"],
      ["A.md", "Original A!"],
    ]) {
      await tab(page, name).click();
      await typeAtEnd(page, "+");
      await expect(lines(page).first()).toHaveText(`${text}+`);
    }
    // A's copy follows its text at the next pause, as before.
    await expect
      .poll(() => copies(page))
      .toEqual([{ path: A, text: "Original A!+\n" }]);
    model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.closes).toEqual([]);
  });

  test("Don't Save closes the window and leaves no copy of that tab, an older one included, so the next start brings back only the other", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await openTab(page, B);
    await typeAtEnd(page, "?");
    // B has a copy from its last pause; the disk fills; then more is typed.
    await expect
      .poll(() => copies(page))
      .toEqual([
        { path: A, text: "Original A!\n" },
        { path: B, text: "Original B?\n" },
      ]);
    await failKeepsOf(page, 2);
    await page.keyboard.type("?");
    await answer(page, "discard");
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual(["B.md"]);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    expect(model.files).toEqual(FILES);
    expect(model.closes).toEqual([]);

    await restart(page);
    // B's file is still one of the session's tabs: it comes back as saved.
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await expect(lines(page).first()).toHaveText("Original B");
    await expect(status(page)).toHaveText(
      "1 tab came back with unsaved changes",
    );
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("Don't Save for an untitled tab: the next start doesn't bring it back", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await newTab(page);
    await page.keyboard.type("Draft");
    await failKeepsOf(page, 2);
    await answer(page, "discard");
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual(["Untitled"]);
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
  });

  test("Save writes that tab, and the window closes; the next start brings back the other's unsaved text", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "save");
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual(["B.md"]);
    expect(model.files).toEqual({ ...FILES, [B]: "Original B?\n" });
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    await restart(page);
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await expect(lines(page).first()).toHaveText("Original B?");
  });

  test("Don't Save for one tab, then Cancel for the next: the window stays open, and the first tab's older copy is still there", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await openTab(page, B);
    await typeAtEnd(page, "?");
    const older = [
      { path: A, text: "Original A!\n" },
      { path: B, text: "Original B?\n" },
    ];
    await expect.poll(() => copies(page)).toEqual(older);
    // The disk fills, and more is typed in both.
    await failKeepsOf(page, "all");
    await page.keyboard.type("?");
    await tab(page, "A.md").click();
    await page.keyboard.type("!");
    await answer(page, "discard", "cancel");
    await requestClose(page);
    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    expect(model.questions).toEqual(["A.md", "B.md"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
    // Nothing was dropped: Don't Save takes effect only if the window closes.
    expect(await copies(page)).toEqual(older);
    expect(model.documents.map((doc) => doc.modified)).toEqual([true, true]);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
    // Killed now, both come back with what was kept.
    await restart(page);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B?");
  });

  test("a Save that fails leaves the window open, and says why", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "save");
    await page.evaluate(
      () => (window.rustModel.failNextWrite = "Permission denied"),
    );
    await requestClose(page);
    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
    expect(model.files).toEqual(FILES);
    await expect(status(page)).toHaveText(
      `Save failed: ${B}: Permission denied. ${STAYS}`,
    );
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText("Original B?+");
  });
});

test("typing while the window is closing and the text is being kept is refused, in every tab, and nothing typed before it is lost", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, B);
  await openTab(page, A);
  await gate(page, "keep_unsaved");
  // Typed, and the close asked for at once: no pause has kept any of it.
  await typeAtEnd(page, "abc");
  await requestClose(page);
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 2 }]);
  await page.keyboard.type("x");
  await expect(lines(page).first()).toHaveText("Original Aabc");
  await tab(page, "B.md").click();
  await typeAtEnd(page, "x");
  await expect(lines(page).first()).toHaveText("Original B");
  expect(await closed(page)).toBe(false);

  await letThrough(page, 0, true);
  await expect.poll(() => closed(page)).toBe(true);
  expect(await copies(page)).toEqual([{ path: A, text: "Original Aabc\n" }]);
  // Still read-only as the window goes.
  await typeAtEnd(page, "x");
  await expect(lines(page).first()).toHaveText("Original B");
  await restart(page);
  await expectTabs(page, ["[B.md]", "A.md •"]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original Aabc");
});

test.describe("orders at a close", () => {
  test("the window closes only once every keep has answered, whichever answers first", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "keep_unsaved");
    await requestClose(page);
    expect(await waiting(page, 2)).toEqual([
      { cmd: "keep_unsaved", document: 1 },
      { cmd: "keep_unsaved", document: 2 },
    ]);
    // B's first.
    await letThrough(page, 1);
    await waitForCount(page, "keeps", 1);
    await settle(page);
    expect(await closed(page)).toBe(false);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await letThrough(page, 0);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([
      { path: B, text: "Original B?\n" },
      { path: A, text: "Original A!\n" },
    ]);
    expect((await rust(page)).questions).toEqual([]);
  });

  test("a keep already on its way from a pause is waited for, and the text typed since is kept before the window closes", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "a");
    await waiting(page, 1);
    await page.keyboard.type("b");
    await requestClose(page);
    await settle(page);
    // One keep of a tab at a time: the close's waits for the pause's.
    expect(await waiting(page, 1)).toHaveLength(1);
    await letThrough(page);
    await waiting(page, 1);
    expect(await closed(page)).toBe(false);
    await letThrough(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await keeps(page)).toEqual([
      { id: 1, text: "Original Aa\n", result: "kept" },
      { id: 1, text: "Original Aab\n", result: "kept" },
    ]);
    await restart(page);
    await expect(lines(page).first()).toHaveText("Original Aab");
  });

  test("a pause's keep that fails as the window closes is tried again by the close, which asks nothing if that one works", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "a");
    await waiting(page, 1);
    await requestClose(page);
    await page.evaluate(() => (window.rustModel.reject = "keep_unsaved"));
    await letThrough(page);
    await waiting(page, 1);
    await letThrough(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual([]);
    expect(await copies(page)).toEqual([{ path: A, text: "Original Aa\n" }]);
  });

  test("a Save in flight finishes first: its tab needs no keep, and the other's text is kept", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await tab(page, "A.md").click();
    await page.evaluate(() => (window.rustModel.defer = "save_file"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await requestClose(page);
    await settle(page);
    expect(await keeps(page)).toEqual([]);
    expect(await closed(page)).toBe(false);
    await page.evaluate(() => window.rustModel.resume());
    await expect.poll(() => closed(page)).toBe(true);
    expect(await keeps(page)).toEqual([
      { id: 2, text: "Original B?\n", result: "kept" },
    ]);
    expect((await rust(page)).files).toEqual({
      ...FILES,
      [A]: "Original A!\n",
    });
    await restart(page);
    await expectTabs(page, ["[A.md]", "B.md •"]);
  });

  test("a Save asked for while the text is being kept writes before the window closes, and leaves no copy of what it wrote", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await gate(page, "keep_unsaved", "save_file");
    await requestClose(page);
    await waiting(page, 1);
    await page.keyboard.press("Control+s");
    expect(await waiting(page, 2)).toEqual([
      { cmd: "keep_unsaved", document: 1 },
      { cmd: "save_file", document: null },
    ]);
    // The keep answers; the window waits for the save.
    await letThrough(page, 0);
    await waitForCount(page, "keeps", 1);
    await settle(page);
    expect(await closed(page)).toBe(false);
    await letThrough(page, 0);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).files).toEqual({
      ...FILES,
      [A]: "Original A!\n",
    });
    expect(await copies(page)).toEqual([]);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
  });

  test("New asked for while the text is being kept doesn't happen once the window closes", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "keep_unsaved");
    await requestClose(page);
    await waiting(page, 2);
    await page.keyboard.press("Control+n");
    await settle(page);
    await letThrough(page);
    await letThrough(page);
    await expect.poll(() => closed(page)).toBe(true);
    await settle(page);
    expect((await rust(page)).documents).toHaveLength(2);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
  });

  test("New asked for while a tab is asked about happens once the close is stopped", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "cancel");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await requestClose(page);
    await waitForQuestions(page, 1);
    await page.keyboard.press("Control+n");
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md •", "B.md •", "[Untitled]"]);
    await page.keyboard.type("typed");
    await expect(lines(page).first()).toHaveText("typed");
    expect(await closed(page)).toBe(false);
  });

  test("a second launch's file, Ctrl+W and Ctrl+Shift+T asked for while the text is being kept don't happen once the window closes", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "keep_unsaved");
    await requestClose(page);
    await waiting(page, 2);
    expect(await page.evaluate((C) => window.rustModel.launch(C), C)).toBe(
      "told",
    );
    await page.keyboard.press("Control+w");
    await page.keyboard.press("Control+Shift+t");
    await settle(page);
    await letThrough(page);
    await letThrough(page);
    await expect.poll(() => closed(page)).toBe(true);
    await settle(page);
    const model = await rust(page);
    expect(model.documents.map((doc) => doc.path)).toEqual([A, B]);
    expect(model.closes).toEqual([]);
    expect(model.questions).toEqual([]);
    // Only the start's own look for a file passed in.
    expect(model.passedOpens).toEqual([
      { args: { request: null }, result: "none" },
    ]);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A!\n" },
      { path: B, text: "Original B?\n" },
    ]);
  });

  test("a second launch's file asked for while a tab is asked about opens once the close is stopped", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "cancel");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await requestClose(page);
    await waitForQuestions(page, 1);
    expect(await page.evaluate((C) => window.rustModel.launch(C), C)).toBe(
      "told",
    );
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md •", "B.md •", "[C.md]"]);
    await typeAtEnd(page, "#");
    await expect(lines(page).first()).toHaveText("Original C#");
    expect(await closed(page)).toBe(false);
    // The tab asked about, and the other, can change again.
    await tab(page, "B.md").click();
    await typeAtEnd(page, "?");
    await expect(lines(page).first()).toHaveText("Original B??");
  });

  test("tabs Rust hasn't heard of when the window closes: the close waits until it has, so each comes back in its place, as its file's", async ({
    page,
  }) => {
    await twoUnsaved(page);
    // Rust's record of the tabs is behind from here: it has A and B.
    await gate(page, "set_tabs");
    await openTab(page, C);
    await typeAtEnd(page, "#");
    await page.keyboard.press("Control+Shift+PageUp");
    await expectTabs(page, ["A.md •", "[C.md •]", "B.md •"]);
    await requestClose(page);
    await expect
      .poll(() => copies(page))
      .toEqual([
        { path: A, text: "Original A!\n" },
        { path: B, text: "Original B?\n" },
        { path: C, text: "Original C#\n" },
      ]);
    await settle(page);
    expect(await closed(page)).toBe(false);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await letThrough(page, 0, true);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual([]);

    await restart(page);
    await expectTabs(page, ["A.md •", "[C.md •]", "B.md •"]);
    await expect(lines(page).first()).toHaveText("Original C#");
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("copies written but not yet safe from a power cut: the close asks, Cancel leaves them, and the next close keeps the same text again", async ({
    page,
  }) => {
    await twoUnsaved(page);
    // Each copy reaches its name, but the folder's flush fails, so each
    // keep fails (src-tauri/src/keep.rs).
    await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
    await answer(page, "cancel");
    await requestClose(page);
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["A.md"]);
    await expectTabs(page, ["[A.md •]", "B.md •"]);
    await expect(status(page)).toContainText("couldn't be kept");
    await expect(status(page)).toContainText(STAYS);
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A!\n" },
      { path: B, text: "Original B?\n" },
    ]);
    // The disk works again: the same edits are kept again, and nothing
    // is asked.
    await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
    const before = (await keeps(page)).length;
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual(["A.md"]);
    expect((await keeps(page)).slice(before)).toEqual([
      { id: 1, text: "Original A!\n", result: "kept" },
      { id: 2, text: "Original B?\n", result: "kept" },
    ]);
    await restart(page);
    await expectTabs(page, ["[A.md •]", "B.md •"]);
    await tab(page, "B.md").click();
    await expect(lines(page).first()).toHaveText("Original B?");
  });

  test("after Don't Save, if Rust doesn't take the answer, the window stays open with the tab and its text, which is kept again", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, 2);
    await answer(page, "discard");
    await page.evaluate(() => (window.rustModel.reject = "answer_close"));
    await requestClose(page);
    await expect
      .poll(async () => (await rust(page)).reports.at(-1))
      .toEqual({ openId: 2, modified: true, result: "ok" });
    let model = await rust(page);
    expect(model.closed).toBe(false);
    expect(model.questions).toEqual(["B.md"]);
    // Told to drop what it kept, for Don't Save; then as it is.
    expect(model.reports.slice(-2)).toEqual([
      { openId: 2, modified: false, discard: 1, result: "ok" },
      { openId: 2, modified: true, result: "ok" },
    ]);
    await expectTabs(page, ["A.md •", "[B.md •]"]);
    // The disk has room again: its text is kept at the next pause, though
    // nothing more is typed.
    await failKeepsOf(page, 2, null);
    await expect
      .poll(() => copies(page))
      .toEqual([
        { path: A, text: "Original A!\n" },
        { path: B, text: "Original B?\n" },
      ]);
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText("Original B?+");
    model = await rust(page);
    expect(model.files).toEqual(FILES);
    await expect
      .poll(async () => (await rust(page)).title)
      .toBe("• B.md — AnotherMD");
  });

  test("killed while the text is being kept: the next start has every copy that reached the disk", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "keep_unsaved");
    await requestClose(page);
    await waiting(page, 2);
    await letThrough(page, 0);
    await waitForCount(page, "keeps", 1);
    // Killed before B's keep reached Rust, and before the window closed.
    await restart(page);
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A!");
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("a keep that never answers: the App doesn't answer the close, and Rust asks itself at the next request", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "keep_unsaved");
    await requestClose(page);
    await waiting(page, 2);
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "here",
    );
    expect(await closed(page)).toBe(false);
  });
});
