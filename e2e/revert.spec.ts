import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, gate } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  expectTabs,
  FILES,
  flags,
  lines,
  marker,
  newTab,
  openTab,
  prompt,
  restart,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import {
  check,
  expectMarker,
  fileAt,
  lastWrite,
  notice,
  outside,
  reloads,
  watching,
} from "./outsideTabs.ts";
import {
  alert,
  expectCopies,
  GONE,
  NOTHING_THERE,
  REVERTED,
  expectRevertable,
  revert,
  revertFailed,
} from "./revert.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Revert to Saved: the toolbar's command beside Save and Save As, with no
// key, enabled only for a tab with a file and unsaved changes. The file as
// it is on disk now replaces the tab's text, unasked, as one undo step
// never merged with its neighbours, so Ctrl+Z brings the unsaved text back.
// The tab is then clean, with its disk state recorded as for a reload, and
// its kept copy goes as it does today when a tab returns to its saved text:
// it stays, holds the file's text after the pause, and the unsaved text
// again after Ctrl+Z. A gone or unreadable file changes nothing, and the
// status line says why. The real App on the model of the Rust commands
// (e2e/rust.ts).
// The orders things can arrive in are e2e/revertRaces.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App, watching, with A open and "!" typed at the end of its first line. */
async function editedA(page: Page, restarts = false) {
  errors = await start(page, { init: controlCalls, restarts });
  await watching(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expectTabs(page, ["[A.md •]"]);
}

/** Stop gating every command, and let each call waiting at the gate through. */
const openGate = (page: Page) =>
  page.evaluate(() => {
    window.calls.gate = [];
    for (const call of window.calls.waiting.splice(0)) call.go();
  });

/** Rust's close request; resolves once the window has closed. */
async function closeWindow(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
}

test("Revert to saved sits after Save and Save as… in File, and is enabled only for a tab with a file and unsaved changes: not with no tab, nor for a clean tab or Untitled", async ({
  page,
}) => {
  errors = await start(page);
  await page.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).click();
  const items = await page
    .getByRole("menu", { name: "File" })
    .locator(":scope > .menu-entry > [role=menuitem] .menu-label")
    .allTextContents();
  expect(items.indexOf("Revert to saved")).toBe(items.indexOf("Save as…") + 1);
  await page.keyboard.press("Escape");
  await expectRevertable(page, false);

  // Untitled, clean and with unsaved changes: it has no file to go back to.
  await newTab(page);
  await expectRevertable(page, false);
  await typeAtEnd(page, "draft");
  await expectTabs(page, ["[Untitled •]"]);
  await expectRevertable(page, false);

  // A file's tab: clean, then unsaved, then clean again by an undo.
  await openTab(page, A);
  await expectRevertable(page, false);
  await typeAtEnd(page, "!");
  await expectRevertable(page, true);
  await page.keyboard.press("Control+z");
  await expectTabs(page, ["Untitled •", "[A.md]"]);
  await expectRevertable(page, false);

  // It follows the active tab.
  await page.keyboard.type("?");
  await expectRevertable(page, true);
  await tab(page, "Untitled").click();
  await expectRevertable(page, false);
  await tab(page, "A.md").click();
  await expectRevertable(page, true);
  // And a save leaves nothing to revert.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expectRevertable(page, false);
  expect(await reloads(page)).toEqual([]);
});

test("Revert to Saved is disabled for a Recovered tab, whose text came back without its file", async ({
  page,
}) => {
  errors = await start(page, {
    session: { version: 1, tabs: [{ path: B }], active: 0 },
    // Kept for A, but not named by the session: it comes back untitled.
    kept: [
      {
        name: "earlier-1.unsaved",
        path: A,
        disk: FILES[A],
        text: "A kept\n",
        owner: "earlier",
      },
    ],
  });
  await expectTabs(page, ["[B.md]", "Recovered •"]);
  await tab(page, "Recovered").click();
  await expect(lines(page).first()).toHaveText("A kept");
  await expectRevertable(page, false);
});

test("Revert replaces the unsaved text with the file's, unasked, as one undo step: Ctrl+Z brings the unsaved text back with the steps before it, and Ctrl+Y the file's bytes", async ({
  page,
}) => {
  const saved = "Original A\r\nsecond\r\n";
  errors = await start(page, {
    files: { ...FILES, [A]: saved },
    init: controlCalls,
  });
  await watching(page);
  await openTab(page, A);
  // Two undo steps of the user's: apart, so CodeMirror doesn't join them.
  await typeAtEnd(page, " one");
  await lines(page).nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" two");
  await expect(lines(page)).toHaveText(["Original A one", "second two", ""]);
  expect(await activeTab(page)).toMatchObject({ undo: 2 });

  await revert(page);
  await expect(lines(page)).toHaveText(["Original A", "second", ""]);
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  await expect(marker(page)).toHaveCount(0);
  await expectRevertable(page, false);
  // Nothing asked, nothing written: the file was read, as for a reload.
  await expect(prompt(page)).toHaveCount(0);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect((await rust(page)).writes).toEqual([]);
  expect(await flags(page)).toEqual({ 1: false });
  // One step more, and the editor has the focus back, for Ctrl+Z.
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A\nsecond\n",
    undo: 3,
    focused: true,
  });

  await page.keyboard.press("Control+z");
  await expect(lines(page)).toHaveText(["Original A one", "second two", ""]);
  await expectTabs(page, ["[A.md •]"]);
  await expectRevertable(page, true);
  // The steps before it are all there.
  await page.keyboard.press("Control+z");
  await expect(lines(page)).toHaveText(["Original A one", "second", ""]);
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await expect(lines(page)).toHaveText(["Original A", "second", ""]);
  await expectTabs(page, ["[A.md]"]);
  // Save writes the file's own bytes, CRLF and all, without asking.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), saved.length);
  expect(await lastWrite(page)).toEqual({ contents: saved, result: A });
  await expect(prompt(page)).toHaveCount(0);
});

test("Revert after another program changed the file, before any check said so: it takes what's on disk now, and no notice follows", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await revert(page);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  // The file is as the tab knows it now: the checks say nothing.
  await check(page, 2);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);

  // Ctrl+Z brings the unsaved text back, and Save writes it over the
  // file the tab was reverted to, without asking.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expect(prompt(page)).toHaveCount(0);
  expect(await fileAt(page, A)).toBe("Original A!\n");
});

test("Revert after another program changed the file, with the notice and the marker showing: it takes what's on disk now, unasked, and the notice and the marker go", async ({
  page,
}) => {
  await editedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(alert(page)).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await expectMarker(page, "A.md", "changed");
  // Changed again since that check: Revert reads the file as it is now.
  await outside.change(page, A, "Changed again\n");

  await revert(page);
  await expect(lines(page).first()).toHaveText("Changed again");
  await expect(prompt(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await check(page);
  await expect(notice(page)).toHaveCount(0);
  // The unsaved text is one undo away, with nothing said of the file.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expect(notice(page)).toHaveCount(0);
});

test("Revert on a file deleted since the last check: the text doesn't change, the status line says why, and the tab is one whose file went, its text kept at once", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await page.keyboard.type("?");
  const before = await activeTab(page);
  await outside.remove(page, A);

  await revert(page);
  await expect(status(page)).toHaveText(revertFailed(NOTHING_THERE(A)));
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A!?\n",
    undo: before.undo,
  });
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectMarker(page, "A.md", "gone");
  // Kept straight away, without waiting for a pause.
  await expectCopies(page, [{ path: A, text: "Original A!?\n" }]);
  expect(await fileAt(page, A)).toBeNull();
  expect((await rust(page)).writes).toEqual([]);
});

test("Revert on a file a check has found gone: still offered, it changes nothing and says why; once the file is back, it takes the file, and the tab is clean", async ({
  page,
}) => {
  await editedA(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectRevertable(page, true);

  await revert(page);
  await expect(status(page)).toHaveText(revertFailed(NOTHING_THERE(A)));
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);

  // Back, with other bytes: the tab stays unsaved until it's settled.
  await outside.change(page, A, "Back again\n");
  await check(page);
  await expect(alert(page)).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await revert(page);
  await expect(lines(page).first()).toHaveText("Back again");
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
});

test("Revert on a file that can't be read just now, or isn't UTF-8: the text doesn't change, the status line says why, and Revert again works once it can be read", async ({
  page,
}) => {
  await editedA(page);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  // No check meanwhile, which would take the one unreadable read itself.
  await gate(page, "check_files");
  await page.evaluate((A) => window.rustModel.unreadable.push(A), A);
  await revert(page);
  await expect(status(page)).toHaveText(
    revertFailed(
      `${A}: Permission denied (os error 13), so it wasn't reloaded, and nothing was changed`,
    ),
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expect(notice(page)).toHaveCount(0);
  await openGate(page);

  await page.evaluate((A) => window.rustModel.notUtf8.push(A), A);
  await revert(page);
  await expect(status(page)).toHaveText(
    revertFailed(
      `${A}: not valid UTF-8 (invalid utf-8 sequence of 1 bytes from index 0), so it wasn't reloaded, and nothing was changed`,
    ),
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  // Neither read was a step: the typing is the only one.
  expect(await activeTab(page)).toMatchObject({ undo: 1 });

  await page.evaluate(() => (window.rustModel.notUtf8 = []));
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
});

test("a kept copy before Revert stays through it, holds the file's text after the pause, and the unsaved text again after Ctrl+Z, which a window close keeps for the next start", async ({
  page,
}) => {
  await editedA(page, true);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);

  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  // Not removed, as a kept copy goes only on proof
  // (e2e/outsideKept.spec.ts): it follows the tab's text, as after an undo
  // back to the saved text.
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);

  await closeWindow(page);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText("1 tab came back with unsaved changes");
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
});

test("a tab restored with kept text reverts to its file, Ctrl+Z brings the kept text back, and Ctrl+Y the file's again, which the next start finds in the file", async ({
  page,
}) => {
  await editedA(page, true);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await closeWindow(page);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectRevertable(page, true);

  await revert(page);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(REVERTED);
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);
  // The kept text, which came back with no undo history, is one undo away.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await page.keyboard.press("Control+y");
  await expectTabs(page, ["[A.md]"]);
  await expectCopies(page, [{ path: A, text: "Original A\n" }]);

  await closeWindow(page);
  await restart(page);
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await copies(page)).toEqual([]);
  expect((await rust(page)).files).toEqual(FILES);
});

test("Revert acts on the active tab alone: another tab's unsaved text and copy stay as they are", async ({
  page,
}) => {
  await editedA(page);
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await expectCopies(page, [
    { path: A, text: "Original A!\n" },
    { path: B, text: "Original B?\n" },
  ]);
  await revert(page);
  await expect(lines(page).first()).toHaveText("Original B");
  await expectTabs(page, ["A.md •", "[B.md]"]);
  expect(await reloads(page)).toEqual([{ id: 2, result: B }]);
  await settle(page);
  await expectCopies(page, [
    { path: A, text: "Original A!\n" },
    { path: B, text: "Original B\n" },
  ]);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText("");
  await expectRevertable(page, true);
});
