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
  answer,
  closeButton,
  expectTabs,
  FILES,
  lines,
  marker,
  newTab,
  openTab,
  savePick,
  settle,
  start,
  status,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { rust, UNSAVED_FOLDER } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Unsaved text kept as it's typed, in the App: each tab's edits, saves and
// closes hooked to the keeper (src/keep.ts), against the model of the Rust
// commands (e2e/rust.ts). A tab's text is kept about a second after its
// last edit, in real time here: once per pause, not per keystroke. The copy
// goes when the tab is saved or closed, and never while it has unsaved
// text. An undo back to the saved text removes nothing, as a kept copy goes
// only on proof (e2e/outsideKept.spec.ts): the copy stays, and holds the
// tab's text again after the next pause. Then the orders a keep, a save, a
// close and a report of no unsaved changes can reach Rust in, with each
// held back in turn (`gate`), none of which may lose a copy of text the tab
// has, or leave one of text it no longer has for longer than a pause.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App, with A open and "!" typed at the end of its first line. */
async function editedA(page: Page) {
  errors = await start(page, { init: controlCalls });
  await openTab(page, A);
  await typeAtEnd(page, "!");
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

/** Longer than the pause after which a small document is kept. */
const pause = (page: Page) => page.waitForTimeout(1400);

test("a tab's text is kept once per pause, not per keystroke, for a file and an untitled tab, and no file is written", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  // Eight keystrokes, each well inside the pause after the last.
  await page.keyboard.type(" is typed", { delay: 40 });
  await waitForCount(page, "keeps", 1);
  expect(await keeps(page)).toEqual([
    { id: 1, text: "Original A is typed\n", result: "kept" },
  ]);
  // Nothing more without another edit.
  await pause(page);
  expect(await keeps(page)).toHaveLength(1);

  // The next pause keeps the latest text, in the same copy.
  await page.keyboard.type("!!", { delay: 40 });
  await waitForCount(page, "keeps", 2);
  await expectCopies(page, [{ path: A, text: "Original A is typed!!\n" }]);

  // An untitled tab's too.
  await newTab(page);
  await page.keyboard.type("Draft");
  await waitForCount(page, "keeps", 3);
  await expectCopies(page, [
    { path: A, text: "Original A is typed!!\n" },
    { path: null, text: "Draft" },
  ]);
  const model = await rust(page);
  expect(model.files).toEqual(FILES);
  // The session names each tab's copy.
  expect(model.session).toEqual({
    version: 1,
    tabs: [
      { path: A, unsaved: model.kept[0].name },
      { unsaved: model.kept[1].name },
    ],
    active: 1,
  });
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
});

test("undoing back to the saved text clears the marker and removes no copy: after the pause the copy holds the saved text, kept once", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  // The undo's keep waits at the gate until the copy has been looked at:
  // it comes a second after the undo, and on a busy machine the two waits
  // below took longer than that.
  await gate(page, "keep_unsaved");
  await page.keyboard.press("Control+z");
  await expect(marker(page)).toBeHidden();
  await expect
    .poll(async () => (await rust(page)).documents[0].modified)
    .toBe(false);
  // Rust has heard the tab has nothing unsaved, and the copy is as it was.
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await letThrough(page, 0, true);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await pause(page);
  expect(await keeps(page)).toHaveLength(2);
  expect((await rust(page)).session).toEqual({
    version: 1,
    tabs: [{ path: A, unsaved: expect.any(String) as unknown }],
    active: 0,
  });

  await page.keyboard.type("?");
  await expectCopies(page, [{ path: A, text: "Original A?\n" }]);
});

test("a keep that fails says so once in the status line, the next pause tries again, and a keep that works clears it", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await openTab(page, A);
  const NOT_KEPT = `The unsaved changes aren't being kept: ${DISK_FULL}`;
  await failKeepsOf(page, 1);
  await typeAtEnd(page, "a");
  await expect(status(page)).toHaveText(NOT_KEPT);
  await expect(marker(page)).toBeVisible();
  await expect(lines(page).first()).toHaveText("Original Aa");

  // Something else is said; the next pause fails too, and isn't said again.
  await savePick(page, null);
  await page.keyboard.press("Control+Shift+S");
  await expect(status(page)).toHaveText(
    "Save As cancelled: nothing was written",
  );
  await page.keyboard.type("b");
  await page.waitForFunction(() => window.calls.refusedKeeps.length === 2);
  await settle(page);
  await expect(status(page)).toHaveText(
    "Save As cancelled: nothing was written",
  );
  expect(await copies(page)).toEqual([]);

  // The disk has room again: the next pause keeps everything typed.
  await failKeepsOf(page, 1, null);
  await page.keyboard.type("c");
  await expectCopies(page, [{ path: A, text: "Original Aabc\n" }]);

  // A later failure is said again, and a keep that works clears it.
  await failKeepsOf(page, 1);
  await page.keyboard.type("d");
  await expect(status(page)).toHaveText(NOT_KEPT);
  await failKeepsOf(page, 1, null);
  await page.keyboard.type("e");
  await expectCopies(page, [{ path: A, text: "Original Aabcde\n" }]);
  await expect(status(page)).toHaveText("");
  expect((await rust(page)).files).toEqual(FILES);
});

test("Rust's own refusal of a keep is said with the document's name and the folder", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await openTab(page, A);
  await page.evaluate(() => {
    window.rustModel.failNextKeep = "No space left on device (os error 28)";
  });
  await typeAtEnd(page, "a");
  await expect(status(page)).toHaveText(
    `The unsaved changes aren't being kept: ${A}: its unsaved text couldn't be kept in ${UNSAVED_FOLDER}: No space left on device (os error 28)`,
  );
});

test("typing during a keep, while the window stays open, isn't refused, and is kept at the next pause", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await openTab(page, A);
  await gate(page, "keep_unsaved");
  await typeAtEnd(page, "a");
  // The keep is on its way to Rust.
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await page.keyboard.type("b");
  await expect(lines(page).first()).toHaveText("Original Aab");
  // Its wait ends while the first keep is still on its way: one at a time.
  await pause(page);
  expect(await waiting(page, 1)).toHaveLength(1);
  await letThrough(page);
  await waiting(page, 1);
  await letThrough(page, 0, true);
  await expectCopies(page, [{ path: A, text: "Original Aab\n" }]);
  expect(await keeps(page)).toEqual([
    { id: 1, text: "Original Aa\n", result: "kept" },
    { id: 1, text: "Original Aab\n", result: "kept" },
  ]);
});

test("Save deletes the copy; text typed while the save is on its way stays unsaved, and is kept for the file as saved", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.defer === null);
  await page.keyboard.type("?");
  await page.evaluate(() => window.rustModel.resume());
  await expectSaved(status(page), 12);
  await expect(marker(page)).toBeVisible();
  // The copy of the saved text went with the save; the text typed since
  // is kept after its pause, against the file as the save left it.
  await expect
    .poll(async () => (await rust(page)).kept)
    .toMatchObject([{ path: A, disk: "Original A!\n", text: "Original A!?\n" }]);
  expect((await rust(page)).files).toEqual({ ...FILES, [A]: "Original A!\n" });

  // Saved with nothing typed since: no copy, and none comes after.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 13);
  await expect(marker(page)).toBeHidden();
  await expectCopies(page, []);
  await pause(page);
  expect(await copies(page)).toEqual([]);
});

test("text typed and deleted again while a save is on its way leaves its copy once the save clears the marker, holding what the file does", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.defer === null);
  // Two edits after the text the save read, back to that text. Kept, as
  // unsaved text, while the save is on its way.
  await page.keyboard.type("?");
  await page.keyboard.press("Backspace");
  await waitForCount(page, "keeps", 2);
  await page.evaluate(() => window.rustModel.resume());
  await expectSaved(status(page), 12);
  await expect(marker(page)).toBeHidden();
  // Nothing is unsaved. The copy of the later edit stays, as a save
  // leaves it, and it holds what the file now does: the next start
  // removes it.
  await pause(page);
  const model = await rust(page);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  expect(model.files[A]).toBe("Original A!\n");
  expect(model.documents[0].modified).toBe(false);
});

test("Save As deletes an untitled tab's copy, and later text is kept for the new file", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await newTab(page);
  await page.keyboard.type("Draft");
  await expectCopies(page, [{ path: null, text: "Draft" }]);
  await savePick(page, "/fake/Draft.md");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 5);
  await expectCopies(page, []);
  await page.keyboard.type("!");
  await expectCopies(page, [{ path: "/fake/Draft.md", text: "Draft!" }]);
});

test("closing one unsaved tab still asks: Cancel keeps the tab and its copy, and Don't Save deletes the copy with the tab", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);

  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  await expectCopies(page, []);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "A.md"]);
  expect(model.files).toEqual(FILES);
  expect(model.session).toEqual({ version: 1, tabs: [], active: null });
});

test("closing one unsaved tab with Save writes it and deletes its copy", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await answer(page, "save");
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  await expectCopies(page, []);
  expect((await rust(page)).files).toEqual({ ...FILES, [A]: "Original A!\n" });
});

test.describe("orders a keep and what ends it can reach Rust in", () => {
  test("a keep on its way when the tab is saved arrives after the save, and leaves no copy", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "!");
    await waiting(page, 1);
    await page.keyboard.press("Control+s");
    await expectSaved(status(page), 12);
    await letThrough(page, 0, true);
    await waitForCount(page, "keeps", 1);
    expect(await keeps(page)).toEqual([
      { id: 1, text: "Original A!\n", result: "dropped" },
    ]);
    await pause(page);
    expect(await copies(page)).toEqual([]);
    await expect(marker(page)).toBeHidden();
  });

  test("a keep on its way when the tab is closed with Don't Save is refused, and one whose reply is late leaves no copy", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "!");
    await waiting(page, 1);
    await answer(page, "discard");
    await closeButton(page, "A.md").click();
    await expectTabs(page, []);
    await waitForCount(page, "closes", 1);
    await letThrough(page, 0, true);
    await waitForCount(page, "keeps", 1);
    expect((await rust(page)).keeps[0].result).toContain("has been closed");
    expect(await copies(page)).toEqual([]);

    // Its reply late: Rust has the copy, and the close removes it.
    await openTab(page, A);
    await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
    await typeAtEnd(page, "?");
    await waitForCount(page, "keeps", 2);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A?\n" }]);
    await answer(page, "discard");
    await closeButton(page, "A.md").click();
    await expectTabs(page, []);
    await expectCopies(page, []);
    await page.evaluate(() => window.rustModel.release());
    await settle(page);
    expect(await copies(page)).toEqual([]);
    expect(errors).toEqual([]);
    await expect(status(page)).toHaveText("");
  });

  test("a keep on its way when the text is undone back to the saved text arrives after the report, is kept, and is followed by a keep of the saved text", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "!");
    await waiting(page, 1);
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await expect
      .poll(async () => (await rust(page)).reports.map((r) => r.modified))
      .toEqual([true, false]);
    await letThrough(page, 0, true);
    await waitForCount(page, "keeps", 2);
    expect((await keeps(page)).map(({ text, result }) => [text, result])).toEqual(
      [
        ["Original A!\n", "kept"],
        ["Original A\n", "kept"],
      ],
    );
    await pause(page);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    expect(await keeps(page)).toHaveLength(2);
  });

  test("a report of no unsaved changes removes no copy, however late it arrives: the copy follows the tab's text", async ({
    page,
  }) => {
    await editedA(page);
    await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
    // Undone: the report of no unsaved changes is on its way.
    await gate(page, "set_modified");
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    expect(await waiting(page, 1)).toEqual([
      { cmd: "set_modified", document: null },
    ]);
    // Typed again, and kept, before that report arrives.
    await page.keyboard.type("?");
    await waitForCount(page, "keeps", 2);
    await expectCopies(page, [{ path: A, text: "Original A?\n" }]);
    // Undone again. Only now does the first report arrive, and nothing
    // goes for it: the copy holds the saved text after the pause.
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await letThrough(page, 0, true);
    await settle(page);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A?\n" }]);
    await expectCopies(page, [{ path: A, text: "Original A\n" }]);
    await expect
      .poll(async () => (await rust(page)).documents[0].modified)
      .toBe(false);
  });

  test("a save on its way when later text is kept arrives after the keep, and leaves that copy for the file as saved", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await gate(page, "save_file");
    await page.keyboard.press("Control+s");
    await waiting(page, 1);
    await page.keyboard.type("?");
    // Both the text the save read and the text typed since are kept while
    // the save is on its way.
    await expectCopies(page, [{ path: A, text: "Original A!?\n" }]);
    await letThrough(page, 0, true);
    await expectSaved(status(page), 12);
    await expect(marker(page)).toBeVisible();
    await pause(page);
    expect((await rust(page)).kept).toMatchObject([
      { path: A, disk: "Original A!\n", text: "Original A!?\n" },
    ]);
  });
});
