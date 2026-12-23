import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  C,
  closeButton,
  expectAsked,
  expectTabs,
  FILES,
  flags,
  lines,
  marker,
  openTab,
  prompt,
  restart,
  rustTabs,
  savePick,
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
  noticeButton,
  outside,
  QUIET_MS,
  RELOADED,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { type ModelOffer, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A tab with unsaved changes whose file another program changes is never
// reloaded without asking: it gets a marker on its tab and a notice above
// its editor, which isn't a dialog, with Reload, which asks first, and Keep
// this text. The real App on the model of the Rust commands (e2e/rust.ts),
// as e2e/outsideReload.spec.ts is.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const CHANGED_UNSAVED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;
const RELOAD_QUESTION = (name: string) =>
  `Reload ${name} from disk? This tab's unsaved changes will be replaced by the file's text.`;

/** The App, watching, with A open and "!" typed at the end of its first line. */
async function editedA(page: Page) {
  errors = await start(page, { init: controlCalls });
  await watching(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expectTabs(page, ["[A.md •]"]);
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

const alert = (page: Page) => page.getByRole("alert");

test("a tab with unsaved changes whose file changed shows the marker and the notice within one check, and isn't reloaded through several checks and writes, nor once its changes are undone", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);

  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  await expect(notice(page).getByRole("button")).toHaveText([
    "Reload",
    "Keep this text",
  ]);
  await expectMarker(page, "A.md", "changed");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  // It isn't a dialog: nothing is asked, and typing goes on.
  await expect(prompt(page)).toHaveCount(0);
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");

  // Several more writes, and several more checks: one notice, the same
  // text, and never a reload.
  for (const text of ["Again\n", "And again\n", "A third time\n"]) {
    await outside.change(page, A, text);
    await check(page);
    await expect(notice(page)).toHaveCount(1);
    await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  }
  await check(page);
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);

  // With its changes undone, the change is still the user's to settle.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md]"]);
  await page.waitForTimeout(QUIET_MS + 300);
  await outside.change(page, A, "A fourth time\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await reloads(page)).toEqual([]);
  await expectMarker(page, "A.md", "changed");
  // The notice says what the tab has now: no unsaved changes.
  await expect(alert(page)).toHaveText("A.md has changed on disk.");
  expect(await fileAt(page, A)).toBe("A fourth time\n");
});

test("Reload asks: Cancel leaves the text, the marker, the notice and the copy; Reload replaces the text, the copy holds the file's text after the pause, and Ctrl+Z brings the unsaved text back", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.change(page, A, "Changed outside\r\n");
  await check(page);
  await expect(notice(page)).toBeVisible();

  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toHaveText(
    new RegExp(RELOAD_QUESTION("A.md").replace(/[.?]/g, "\\$&")),
  );
  await expect(prompt(page).getByRole("button")).toHaveText([
    "Reload",
    "Cancel",
  ]);
  // Cancel is the safe answer: it has the focus, and Escape gives it.
  await expect(
    prompt(page).getByRole("button", { name: "Cancel" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expectMarker(page, "A.md", "changed");
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  expect(await reloads(page)).toEqual([]);
  await expect(status(page)).toHaveText("");
  // And the tab can be typed in again.
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await expectCopies(page, [{ path: A, text: "Original A!?\n" }]);

  // Reload: the file's text, with no unsaved changes. The copy isn't
  // removed for it, as a kept copy goes only on proof
  // (e2e/outsideKept.spec.ts): after the pause it holds the tab's text,
  // which is the file's.
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED);
  await expectTabs(page, ["[A.md]"]);
  await expect(marker(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectCopies(page, [{ path: A, text: "Changed outside\r\n" }]);
  expect(await flags(page)).toEqual({ 1: false });
  expect((await rust(page)).writes).toEqual([]);
  expect(await fileAt(page, A)).toBe("Changed outside\r\n");

  // One undo step: the unsaved text is back, unsaved, and kept again.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!?");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!?\n" }]);
  // Nothing is said of the file: it is as the tab was reloaded with.
  await expect(notice(page)).toHaveCount(0);
  // Redo is the file's text again, with nothing unsaved, and its bytes.
  await page.keyboard.press("Control+y");
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, [{ path: A, text: "Changed outside\r\n" }]);
  await page.keyboard.press("Control+s");
  expect(await lastWrite(page)).toEqual({
    contents: "Changed outside\r\n",
    result: A,
  });
});

test("the notice's Reload reloads at once, without asking, a tab that has no unsaved changes by its turn", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  await page.keyboard.press("Backspace");
  await expectTabs(page, ["[A.md]"]);

  await noticeButton(page, "Reload").click();
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(prompt(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(RELOADED);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  // The typing and the reload are each there to undo.
  expect((await activeTab(page)).undo).toBeGreaterThanOrEqual(2);
});

test("Keep this text hides the notice and changes nothing: the marker stays, Save asks, Overwrite writes and clears it, and a second change shows the notice again", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await noticeButton(page, "Keep this text").click();

  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", "changed");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  // The editor has the focus again: typing goes on.
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  // More checks of the same bytes say nothing new.
  await check(page);
  await expect(notice(page)).toHaveCount(0);

  // A later change, to other bytes: the notice again.
  await outside.change(page, A, "Changed again\n");
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  await noticeButton(page, "Keep this text").click();
  await expect(notice(page)).toHaveCount(0);

  // Save still asks before writing over the other program's change:
  // Cancel writes nothing.
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "has changed on disk");
  await expect(prompt(page).getByRole("button")).toHaveText([
    "Overwrite",
    "Cancel",
  ]);
  await answerPrompt(page, "Cancel");
  expect(await fileAt(page, A)).toBe("Changed again\n");
  await expectMarker(page, "A.md", "changed");
  await expectTabs(page, ["[A.md •]"]);
  // Overwrite writes, and the marker goes.
  await page.keyboard.press("Control+s");
  await answerPrompt(page, "Overwrite");
  await expectSaved(status(page), 13);
  expect(await fileAt(page, A)).toBe("Original A!?\n");
  await expectMarker(page, "A.md", null);
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, []);
  // And nothing comes back at the next checks.
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
});

test("the notice and the marker go when the file is back as the tab knows it", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  await outside.putBack(page, A);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  // Save writes without asking.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expect(prompt(page)).toHaveCount(0);
  // The same after Keep this text: the marker goes too.
  await page.keyboard.type("?");
  await outside.change(page, A, "Changed again\n");
  await check(page);
  await noticeButton(page, "Keep this text").click();
  await expectMarker(page, "A.md", "changed");
  await outside.change(page, A, "Original A!\n");
  await check(page);
  await expectMarker(page, "A.md", null);
  await expect(notice(page)).toHaveCount(0);
});

test("two tabs with unsaved changes, changed at once, each show theirs, and a background one shows only the marker until it's active", async ({
  page,
}) => {
  await editedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await openTab(page, C);
  await expectTabs(page, ["A.md •", "B.md •", "[C.md]"]);
  await outside.change(page, A, "A, changed\n");
  await outside.change(page, B, "B, changed\n");
  await check(page);

  // Both markers at once; C, the active tab, has nothing to say.
  await expectMarker(page, "A.md", "changed");
  await expectMarker(page, "B.md", "changed");
  await expectMarker(page, "C.md", null);
  await expect(notice(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Original C");

  await tab(page, "B.md").click();
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("B.md"));
  await expect(notice(page)).toHaveCount(1);
  await tab(page, "A.md").click();
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  await expect(notice(page)).toHaveCount(1);
  // Each is settled on its own: Keep in A leaves B's notice.
  await noticeButton(page, "Keep this text").click();
  await expect(notice(page)).toHaveCount(0);
  await tab(page, "B.md").click();
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("B.md"));
  // B reloaded: only B's text, marker and copy change.
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("B, changed");
  await expectTabs(page, ["A.md •", "[B.md]", "C.md"]);
  await expectMarker(page, "B.md", null);
  await expectMarker(page, "A.md", "changed");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(notice(page)).toHaveCount(0);
  await tab(page, "C.md").click();
  await expect(lines(page).first()).toHaveText("Original C");
  expect(await reloads(page)).toEqual([{ id: 2, result: B }]);
  expect((await rust(page)).writes).toEqual([]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
});

test("no notice after the app's own Save, Save As or Reload, at the checks that follow", async ({
  page,
}) => {
  await editedA(page);
  // Save.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  // Save As, to a new file, and then over a file that's there.
  await page.keyboard.type("?");
  await savePick(page, "/fake/New.md");
  await page.keyboard.press("Control+Shift+S");
  await expectSaved(status(page), 13);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "New.md", null);
  // Reload, by the notice.
  await page.keyboard.type("#");
  await outside.change(page, "/fake/New.md", "Changed outside\n");
  await check(page);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(status(page)).toHaveText(RELOADED);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "New.md", null);
  // Found after the Save and the Save As.
  expect((await rust(page)).checks.flat()).toEqual([
    { id: 1, disk: "changed", after: 2 },
  ]);
  // Nothing reloaded by itself either: once, by the notice.
  expect((await reloads(page)).length).toBe(1);
  await expect(lines(page).first()).toHaveText("Changed outside");
});

test("no notice after a recovery copy is restored over a tab's file", async ({
  page,
}) => {
  const offer: ModelOffer = {
    id: 7,
    path: A,
    savedAt: Date.UTC(2026, 10, 12, 9, 0),
    contents: "A, as it was before the save\n",
  };
  errors = await start(page, { offers: [offer], init: controlCalls });
  await answerPrompt(page, "Restore");
  await expect(lines(page).first()).toHaveText("A, as it was before the save");
  await watching(page);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  expect(await reloads(page)).toEqual([]);
  expect((await rust(page)).checks.flat()).toEqual([]);
  await expectTabs(page, ["[A.md]"]);
});

test("a restored tab whose file changed shows the notice, never reloads by itself, and its Reload asks", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
  // Outside the app, before the next start.
  await outside.change(page, A, "Changed outside\n");
  await restart(page);

  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  // The first check says so, by the notice and the marker, in place of a
  // line of the status line's own.
  await expect(alert(page)).toHaveText(CHANGED_UNSAVED("A.md"));
  await expectMarker(page, "A.md", "changed");
  await expect(status(page)).toHaveText("1 tab came back with unsaved changes");
  // Never by itself.
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);

  // Its Reload asks, since the tab has unsaved text.
  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await answerPrompt(page, "Cancel");
  await expect(lines(page).first()).toHaveText("Original A!");
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, [{ path: A, text: "Changed outside\n" }]);
  await expect(notice(page)).toHaveCount(0);
  // The kept text is one undo away.
  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("closing a tab takes its notice and its marker with it, and a tab reopened starts with neither", async ({
  page,
}) => {
  await editedA(page);
  await openTab(page, B);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expectMarker(page, "A.md", "changed");
  // Closing it asks about its unsaved changes, as ever: Don't Save.
  await page.evaluate(() => window.rustModel.answers.push("discard"));
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  // Reopened, it has the file's text as it is now, and nothing to say.
  await page.keyboard.press("Control+Shift+T");
  await expect(lines(page).first()).toHaveText("Changed outside");
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  expect(await reloads(page)).toEqual([]);
  expect((await rustTabs(page)).open.map((doc) => doc.path)).toEqual([B, A]);
});

test("Save As from a tab whose file changed clears its notice and marker, and the old file is left as the other program wrote it", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  await savePick(page, "/fake/Elsewhere.md");
  await page.keyboard.press("Control+Shift+S");
  await expectSaved(status(page), 12);
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[Elsewhere.md]"]);
  await expectMarker(page, "Elsewhere.md", null);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  expect(await fileAt(page, "/fake/Elsewhere.md")).toBe("Original A!\n");
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  expect(FILES[A]).toBe("Original A\n");
});
