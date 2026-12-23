import { expect, type Page, test } from "@playwright/test";
import { activeTab, A, answer, B, label, lines, openTab, start, status, tab } from "./appTabs.ts";
import { controlCalls, DISK_FULL, fullDisk } from "./appKeep.ts";
import { clipboardModel, clipboardReads, setClipboard } from "./clipboardModel.ts";
import { EDITOR_CONTENT } from "./engine.ts";
import { choose } from "./menus.ts";
import { rust } from "./rust.ts";

// Edit > Paste (decided on 2026-12-07): the page reads the clipboard's
// plain text (src/clipboard.ts) and pastes it where Ctrl+V would, as Ctrl+V
// does: in the text at the caret or over the selection, as one step to
// undo, its line breaks taken as Ctrl+V takes them and saved in the file's
// own line ending; or into the find field that has the focus. Then the
// orders a read can end in: text typed meanwhile, another tab shown, the
// tab closed, the field left, the window closing.
// The clipboard is the model's (e2e/clipboardModel.ts), but for the last
// test, which pastes from the real clipboard in Chromium, by the menu and
// by Ctrl+V, and compares them. e2e/clipboardRead.spec.ts checks that
// nothing else reads the clipboard.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A with CRLF line endings, which a paste's line breaks take. */
const FILES = {
  [A]: "Original A\r\nsecond line\r\n",
  [B]: "Original B\n",
};

/** The active tab's text, selection, undo depth and focus. */
async function editor(page: Page) {
  const { doc, anchor, head, undo, focused } = await activeTab(page);
  return { doc, anchor, head, undo, focused };
}

/** Select the active tab's first word, `Original`. */
async function selectFirstWord(page: Page) {
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Control+Shift+ArrowRight");
  await expect.poll(async () => (await editor(page)).head).toBe(8);
}

/** Wait until `n` reads wait for `release()`. */
const waitingReach = (page: Page, n: number) =>
  page.waitForFunction((n) => window.clipboardModel.waiting === n, n);

const release = (page: Page) => page.evaluate(() => window.clipboardModel.release());

test("Paste puts the clipboard's text over the selection and at the caret, each paste one step to undo, its line breaks as lines, saved in the file's CRLF", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await selectFirstWord(page);
  const undoBefore = (await editor(page)).undo;

  // Every kind of line break: each a line, as Ctrl+V makes it.
  await setClipboard(page, "Pasted\nmixed\r\nends\rhere");
  await choose(page, "Edit", "Paste");
  const pasted = "Pasted\nmixed\nends\nhere";
  await expect
    .poll(() => editor(page))
    .toEqual({
      doc: `${pasted} A\nsecond line\n`,
      anchor: pasted.length,
      head: pasted.length,
      undo: undoBefore + 1,
      focused: true,
    });
  expect(await clipboardReads(page)).toEqual(["readText"]);

  // One step to undo: the word is back, selected.
  await page.keyboard.press("Control+z");
  await expect
    .poll(() => editor(page))
    .toEqual({ doc: "Original A\nsecond line\n", anchor: 0, head: 8, undo: undoBefore, focused: true });
  await page.keyboard.press("Control+y");
  await expect.poll(async () => (await editor(page)).doc).toBe(`${pasted} A\nsecond line\n`);

  // At the caret, with nothing selected.
  await page.keyboard.press("End");
  await setClipboard(page, "!");
  await choose(page, "Edit", "Paste");
  await expect(lines(page).nth(3)).toHaveText("here A!");

  // Saved in the file's own line ending, as a typed line break is.
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await rust(page)).files[A])
    .toBe("Pasted\r\nmixed\r\nends\r\nhere A!\r\nsecond line\r\n");
});

test("Paste in the find field types the text there, and leaves the document alone", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await page.keyboard.press("Control+f");
  const field = page.locator(".md-find-field").first();
  await expect(field).toBeFocused();
  await page.keyboard.type("sec");
  await setClipboard(page, "ond");
  await choose(page, "Edit", "Paste");
  await expect(field).toHaveValue("second");
  await expect(field).toBeFocused();
  // The field's own undo has it, as Ctrl+V's text.
  expect((await editor(page)).doc).toBe("Original A\nsecond line\n");
  await expect(page.locator(".cm-searchMatch")).toHaveCount(1);
});

test("with no text on the clipboard, or a read the webview refuses, nothing is pasted, the selection stays, and the status bar says why", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await selectFirstWord(page);
  const before = await editor(page);

  // An image, say: no text. The selection isn't replaced by nothing.
  await setClipboard(page, "");
  await choose(page, "Edit", "Paste");
  await expect(status(page)).toHaveText("The clipboard has no text to paste");
  expect(await editor(page)).toEqual(before);

  await page.evaluate(() => (window.clipboardModel.refuse = "Read permission denied."));
  await setClipboard(page, "never");
  await choose(page, "Edit", "Paste");
  await expect(status(page)).toHaveText("Paste failed: NotAllowedError: Read permission denied.");
  expect(await editor(page)).toEqual(before);
  expect(await clipboardReads(page)).toEqual(["readText", "readText"]);
});

test("text typed while the clipboard is read stays, and the paste goes after it, at the caret", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.evaluate(() => (window.clipboardModel.hold = true));
  await setClipboard(page, "[pasted]");
  await choose(page, "Edit", "Paste");
  await waitingReach(page, 1);
  await page.keyboard.type(" typed");
  await expect(lines(page).first()).toHaveText("Original A typed");
  await release(page);
  await expect(lines(page).first()).toHaveText("Original A typed[pasted]");
  // Two steps to undo: the paste, then the typing.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A typed");
});

test("another tab shown, or the tab closed, while the clipboard is read: nothing is pasted anywhere, and the next Paste pastes", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await openTab(page, B);
  await page.evaluate(() => (window.clipboardModel.hold = true));
  await setClipboard(page, "[lost?]");

  // B's Paste, then A shown before the clipboard answers.
  await choose(page, "Edit", "Paste");
  await waitingReach(page, 1);
  await tab(page, "A.md").click();
  await expect(label(page)).toHaveAttribute("title", A);
  await release(page);
  await waitingReach(page, 0);
  await page.waitForTimeout(100);
  expect((await editor(page)).doc).toBe("Original A\nsecond line\n");
  await tab(page, "B.md").click();
  expect((await editor(page)).doc).toBe("Original B\n");

  // B's Paste, then B closed (nothing unsaved: no question).
  await choose(page, "Edit", "Paste");
  await waitingReach(page, 1);
  await page.keyboard.press("Control+w");
  await expect(label(page)).toHaveAttribute("title", A);
  await release(page);
  await waitingReach(page, 0);
  await page.waitForTimeout(100);
  expect((await editor(page)).doc).toBe("Original A\nsecond line\n");
  await expect(page.locator('[role="tab"]')).toHaveCount(1);

  // And with nothing in the way, A's Paste pastes.
  await page.evaluate(() => (window.clipboardModel.hold = false));
  await setClipboard(page, "Now ");
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await choose(page, "Edit", "Paste");
  await expect(lines(page).first()).toHaveText("Now Original A");
  expect(await clipboardReads(page)).toHaveLength(3);
});

test("the find field left while the clipboard is read: nothing is pasted, in the field or the text", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: clipboardModel });
  await openTab(page, A);
  await page.keyboard.press("Control+f");
  const field = page.locator(".md-find-field").first();
  await expect(field).toBeFocused();
  await page.evaluate(() => (window.clipboardModel.hold = true));
  await setClipboard(page, "[lost?]");
  await choose(page, "Edit", "Paste");
  await waitingReach(page, 1);
  await lines(page).first().click();
  await expect(page.locator(EDITOR_CONTENT)).toBeFocused();
  await release(page);
  await waitingReach(page, 0);
  await page.waitForTimeout(100);
  await expect(field).toHaveValue("");
  expect((await editor(page)).doc).toBe("Original A\nsecond line\n");
});

test("a paste whose read ends while the window is closing changes nothing the close is asking about, and after Cancel the text is as it was", async ({
  page,
}) => {
  // Every keep fails, so the close asks about A, read-only while it asks.
  errors = await start(page, { files: FILES, init: [controlCalls, fullDisk, clipboardModel] });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.evaluate(() => (window.clipboardModel.hold = true));
  await setClipboard(page, "[late]");
  await choose(page, "Edit", "Paste");
  await waitingReach(page, 1);

  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await answer(page, "cancel");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
  await page.waitForFunction(() => window.rustModel.questions.length === 1);
  await release(page);
  await waitingReach(page, 0);
  await page.waitForTimeout(100);
  expect((await editor(page)).doc).toBe("Original A!\nsecond line\n");
  await page.evaluate(() => window.rustModel.release());
  await expect(status(page)).toContainText(`The unsaved changes couldn't be kept: ${DISK_FULL}`);
  expect((await rust(page)).closed).toBe(false);
  expect((await editor(page)).doc).toBe("Original A!\nsecond line\n");
  // Editable again: a Paste now pastes.
  await page.evaluate(() => (window.clipboardModel.hold = false));
  await choose(page, "Edit", "Paste");
  await expect(lines(page).first()).toHaveText("Original A![late]");
});

test("with the real clipboard, Edit > Paste pastes what Ctrl+V pastes, exactly as Ctrl+V does", async ({
  page,
  context,
  browserName,
}) => {
  // Playwright grants a page clipboard reads in Chromium only; WebView2,
  // on Windows, is Chromium.
  test.skip(browserName !== "chromium", "clipboard permissions are Chromium's in Playwright");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  errors = await start(page, { files: FILES });
  await openTab(page, A);
  const text = "one\ntwo\r\nthree\rfour [link](https://example.com)";
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);

  await selectFirstWord(page);
  const before = await editor(page);
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await editor(page)).doc).not.toBe(before.doc);
  const byKeys = await editor(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => editor(page)).toEqual(before);

  await choose(page, "Edit", "Paste");
  await expect.poll(() => editor(page)).toEqual(byKeys);
  expect(byKeys.doc).toBe("one\ntwo\nthree\nfour [link](https://example.com) A\nsecond line\n");
  await page.keyboard.press("Control+z");
  await expect.poll(() => editor(page)).toEqual(before);
});
