import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, gate, letThrough, waiting } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  closeButton,
  expectAsked,
  expectTabs,
  FILES,
  lines,
  openTab,
  prompt,
  reloadPage,
  restart,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import {
  answerPrompt,
  check,
  expectMarker,
  fileAt,
  lastWrite,
  notice,
  outside,
  QUIET_MS,
  RELOADED_ALONE,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { expectCopies, REVERTED, revert } from "./revert.ts";
import { NOT_RELOADED, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// The orders things can arrive in around Revert to Saved: Revert against a
// save, typing, a second press, a keep, a switch of tabs, a tab's close,
// the window's close, a check's reply, a kill and a reload of the page,
// with each command held before Rust sees it (`gate`, `defer`) or its reply
// held after (`hold`), and let go in the orders that matter.
// Whatever the order: typed text is never lost unasked, nothing closes or
// is written over unasked, no keep of older text lands after a newer one,
// and a kill or a reload of the page loses nothing a keep had, nor the
// unsaved text of a Revert the page never finished. The real App on the
// model of the Rust commands (e2e/rust.ts), as e2e/revert.spec.ts is.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * The App, watching, with A open, "!" typed at the end of its first line,
 * and that text kept. With `restarts`, the model's disk outlives a reload
 * of the page, which is then the app starting again (`restart()`); with
 * `survives`, Rust itself does (`reloadPage()`).
 */
async function editedA(
  page: Page,
  { restarts = false, survives = false } = {},
) {
  errors = await start(page, { init: controlCalls, restarts, survives });
  await watching(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
}

/** Hold the next reply of `cmd` in the model, after Rust has acted. */
const hold = (page: Page, cmd: string) =>
  page.evaluate((cmd) => {
    window.rustModel.hold = cmd;
  }, cmd);
/** Let the held reply go. */
const release = (page: Page) => page.evaluate(() => window.rustModel.release());

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Rust's close request, which the App is told of. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/** Wait until the window has closed. */
async function closed(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
}

/** Defer the page's next call of `cmd` (`defer`), made by `then`. */
async function deferNext(page: Page, cmd: string, then: () => Promise<void>) {
  await page.evaluate((cmd) => (window.rustModel.defer = cmd), cmd);
  await then();
  await page.waitForFunction(() => window.rustModel.defer === null);
}

/** Rust takes the first call the page before left on its way: its reply. */
const arrive = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.arrive().then(
      (reply) => ({ reply }),
      (refusal: unknown) => ({ refusal: String(refusal) }),
    ),
  );

test("Revert pressed during a save waits for it: the save writes, so there is nothing left to revert, and nothing is read", async ({
  page,
}) => {
  await editedA(page);
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await revert(page);
  await settle(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");

  await letThrough(page, 0, true);
  await expectSaved(status(page), 12);
  await expectTabs(page, ["[A.md]"]);
  await settle(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe("Original A!\n");
});

test("Revert pressed during a save that asks and is cancelled: the save's question comes first, then Revert takes the file as it is on disk", async ({
  page,
}) => {
  await editedA(page);
  await gate(page, "save_file");
  await page.keyboard.press("Control+s");
  await waiting(page, 1);
  await revert(page);
  // Another program writes first: the save finds it, and asks.
  await outside.change(page, A, "Changed outside\n");
  await letThrough(page, 0, true);
  await expectAsked(page, A, "has changed on disk");
  expect(await reloads(page)).toEqual([]);
  await answerPrompt(page, "Cancel");

  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  await expect(prompt(page)).toHaveCount(0);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("typing during a Revert is refused, and what was typed before it is one undo back, whole", async ({
  page,
}) => {
  await editedA(page);
  await page.keyboard.type("?");
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  // Rust is reading the file: the tab is read-only meanwhile.
  await lines(page).first().click();
  await page.keyboard.type("refused");
  await page.keyboard.press("Enter");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await expectTabs(page, ["[A.md •]"]);

  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(REVERTED);
  // It takes typing again, and the text it had is one step back.
  await page.keyboard.type("x");
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect((await activeTab(page)).doc).toBe("Original A!?\n");
});

test("a Save pressed during a Revert waits for it, and writes the file's text, never the unsaved text", async ({
  page,
}) => {
  await editedA(page);
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  await page.keyboard.press("Control+s");
  await settle(page);
  expect((await rust(page)).writes).toEqual([]);

  await letThrough(page, 0, true);
  await expectSaved(status(page), 11);
  expect(await lastWrite(page)).toEqual({ contents: "Original A\n", result: A });
  expect(await fileAt(page, A)).toBe("Original A\n");
  await expect(prompt(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original A");
});

test("Revert pressed twice reads the file once, and nothing typed after it is reverted by the second press", async ({
  page,
}) => {
  await editedA(page);
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  await revert(page);
  await settle(page);
  expect(await waiting(page, 1)).toHaveLength(1);

  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("Original A");
  await page.keyboard.press("End");
  await page.keyboard.type(" typed after");
  await settle(page);
  await expect(lines(page).first()).toHaveText("Original A typed after");
  await expectTabs(page, ["[A.md •]"]);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
});

test("a keep of the unsaved text on its way when Revert lands is followed by one of the file's text: the copy ends with the file's text, and a kill then brings back the file, clean", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
  await gate(page, "keep_unsaved");
  await typeAtEnd(page, "!");
  // The pause ends, and the keep waits on its way to Rust.
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md]"]);

  // The keep reaches Rust after the reload, and is kept: a reload drops
  // no keep. The file's text follows it, after the pause.
  await letThrough(page, 0, true);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  expect(
    (await rust(page)).keeps.map(({ text, result }) => [text, result]),
  ).toEqual([
    ["Original A!\n", "kept"],
    ["Original A\n", "kept"],
  ]);

  // Killed: the next start finds the copy's text in the file, and removes it.
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([]);
});

test("a keep of the file's text on its way when Ctrl+Z brings the unsaved text back: the unsaved text's keep follows it, never the other way, and a kill brings the unsaved text back", async ({
  page,
}) => {
  await editedA(page, { restarts: true });
  await gate(page, "keep_unsaved");
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  // The copy follows the tab's text: its keep waits on its way to Rust.
  expect(await waiting(page, 1)).toEqual([{ cmd: "keep_unsaved", document: 1 }]);
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  // Longer than the pause: one keep at a time, so nothing more is sent.
  await page.waitForTimeout(1500);
  expect(await waiting(page, 1)).toHaveLength(1);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);

  await letThrough(page, 0, true);
  await expect
    .poll(async () =>
      (await rust(page)).keeps.map(({ text, result }) => [text, result]),
    )
    .toEqual([
      ["Original A!\n", "kept"],
      ["Original A\n", "kept"],
      ["Original A!\n", "kept"],
    ]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe(FILES[A]);
});

test("killed straight after Revert, before its pause has kept the file's text: the next start brings the unsaved text back", async ({
  page,
}) => {
  await editedA(page, { restarts: true });
  await gate(page, "keep_unsaved");
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await waiting(page, 1);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText("1 tab came back with unsaved changes");
  expect(await fileAt(page, A)).toBe(FILES[A]);
});

test("killed after Revert's pause, as after an undo back to the saved text: the copy holds the file's text, which the next start finds in the file, and removes", async ({
  page,
}) => {
  await editedA(page, { restarts: true });
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);

  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([]);
});

test("killed after Ctrl+Z, once its keep is in: the next start brings the unsaved text back", async ({
  page,
}) => {
  await editedA(page, { restarts: true });
  await revert(page);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
});

test("a Revert whose call fails changes nothing: the text, the marker and the copy stay, the status line says why, and Revert again works", async ({
  page,
}) => {
  await editedA(page);
  await page.evaluate(() => {
    window.calls.failCalls.reload_document = "the IPC channel closed";
  });
  await revert(page);
  await expect(status(page)).toHaveText(
    "Revert failed: the IPC channel closed",
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expect(notice(page)).toHaveCount(0);
  expect(await activeTab(page)).toMatchObject({ undo: 1 });
  await settle(page);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);

  await page.evaluate(() => {
    window.calls.failCalls = {};
  });
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(REVERTED);
});

test("a Revert whose reply comes after the user went to another tab: the text is replaced in its own tab, the focus and the typing stay in the tab shown, and its status waits in the reverted tab", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await watching(page);
  await openTab(page, A);
  await openTab(page, B);
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");

  await letThrough(page, 0, true);
  await expectTabs(page, ["A.md", "[B.md •]"]);
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original B??");
  expect(await activeTab(page)).toMatchObject({ focused: true });
  await expect(status(page)).toHaveText("");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(REVERTED);
});

test("a window close asked for during a Revert waits for it, and closes with nothing unsaved; the next start finds the file's text in the file", async ({
  page,
}) => {
  await editedA(page, { restarts: true });
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  await requestClose(page);
  await settle(page);
  expect((await rust(page)).closeAnswers).toEqual([]);

  await letThrough(page, 0, true);
  await closed(page);
  expect((await rust(page)).questions).toEqual([]);
  // The copy follows the tab's text as the window closes.
  expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([]);
});

test("a tab's close asked for during its Revert waits for it, and then, with nothing unsaved and its file holding its text, closes unasked", async ({
  page,
}) => {
  await editedA(page);
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);
  await closeButton(page, "A.md").click();
  await settle(page);
  await expectTabs(page, ["[A.md •]"]);
  expect((await rust(page)).questions).toEqual([]);

  await letThrough(page, 0, true);
  await expectTabs(page, []);
  expect((await rust(page)).questions).toEqual([]);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect(await fileAt(page, A)).toBe(FILES[A]);
});

test("a Revert that never answers holds only its own tab: another tab takes typing, and New opens one", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await watching(page);
  await openTab(page, A);
  await openTab(page, B);
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await gate(page, "reload_document");
  await revert(page);
  await waiting(page, 1);

  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["A.md •", "B.md •", "[Untitled]"]);
  await page.keyboard.type("typed at once");
  await expect(lines(page).first()).toHaveText("typed at once");

  await letThrough(page, 0, true);
  await expectTabs(page, ["A.md", "B.md •", "[Untitled •]"]);
});

test("a check's reply held across a Revert: no notice of the file Revert read, and a change made after it is still heard", async ({
  page,
}) => {
  await editedA(page);
  // The change and the hold in one go, so no check can read the change
  // between them and answer at once: whichever check reads it first, the
  // one the focus asks for or a scheduled one already on its way, has its
  // reply held. The watcher asks for one check at a time, so the focus may
  // start none; wait for the hold to be taken rather than for a count.
  await page.evaluate((path) => {
    window.rustModel.outside.change(path, "Changed outside\n");
    window.rustModel.hold = "check_files";
  }, A);
  await focus(page);
  await page.waitForFunction(() => window.rustModel.hold === null);
  await revert(page);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await release(page);
  await page.waitForTimeout(QUIET_MS + 600);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(lines(page).first()).toHaveText("Changed outside");

  await outside.change(page, A, "Changed later\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed later", {
    timeout: QUIET_MS + 3000,
  });
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  // Each is a step: back to the file Revert read, then the unsaved text.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
});

test.describe("a reload of the page", () => {
  test("with Revert's reply on its way: the page loaded again has the unsaved text, unsaved, from its copy", async ({
    page,
  }) => {
    await editedA(page, { survives: true });
    await hold(page, "reload_document");
    await revert(page);
    await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    expect(await fileAt(page, A)).toBe(FILES[A]);
    // Revert works from the page there now.
    await revert(page);
    await expect(lines(page).first()).toHaveText("Original A");
    await expectTabs(page, ["[A.md]"]);
  });

  test("with Revert on its way, reaching Rust before the page loaded again takes the documents over: the unsaved text comes back, unsaved", async ({
    page,
  }) => {
    await editedA(page, { survives: true });
    await deferNext(page, "reload_document", () => revert(page));
    await reloadPage(page, () => (window.rustModel.defer = "restore_session"));
    expect(await arrive(page)).toEqual({ reply: { text: FILES[A] } });
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  });

  test("with Revert on its way, reaching Rust after the page loaded again took the documents over: refused, and the unsaved text is back, unsaved", async ({
    page,
  }) => {
    await editedA(page, { survives: true });
    await deferNext(page, "reload_document", () => revert(page));
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    // Its document was taken over under a new id, and is closed.
    expect(await arrive(page)).toEqual({ refusal: NOT_RELOADED });
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  });

  test("after Ctrl+Z, inside the keep's pause: the unsaved text is kept as the page goes, and comes back", async ({
    page,
  }) => {
    await editedA(page, { survives: true });
    await revert(page);
    await expectCopies(page, [{ path: A, text: "Original A\n" }]);
    await page.keyboard.press("Control+z");
    await expect(lines(page).first()).toHaveText("Original A!");
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  });

  test("after Revert, inside its pause: the tab comes back with the file's text, as after an undo back to the saved text", async ({
    page,
  }) => {
    await editedA(page, { survives: true });
    await revert(page);
    await expect(lines(page).first()).toHaveText("Original A");
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    expect(await fileAt(page, A)).toBe(FILES[A]);
  });
});
