import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  expectTabs,
  FILES,
  lines,
  marker,
  openTab,
  prompt,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import {
  check,
  checks,
  expectMarker,
  fileAt,
  lastWrite,
  notice,
  noticeButton,
  outside,
  QUIET_MS,
  RELOADED,
  RELOADED_ALONE,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A tab with no unsaved changes whose file another program changes reloads
// by itself, as VS Code and Sublime Text do: the real App on the model of
// the Rust commands (e2e/rust.ts), with the model's `outside` standing in
// for the other program and the window's focus event for a check on demand.
// Tabs with unsaved changes, which ask, are e2e/outsideNotice.spec.ts's;
// files that go, e2e/outsideGone.spec.ts's; and the orders things can
// arrive in, e2e/outsideRaces.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App, watching, with A open and unedited. */
async function openedA(page: Page, files: Record<string, string> = FILES) {
  errors = await start(page, { files, init: controlCalls });
  await watching(page);
  await openTab(page, A);
}

/** No notice, and no marker on the tab called `name`. */
async function expectNothingSaid(page: Page, name: string) {
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, name, null);
}

/** Long enough for something that mustn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(300);

test("a clean tab whose file changed reloads within one check: the file's bytes, CRLF included, no notice, no marker, and Save writes without asking", async ({
  page,
}) => {
  await openedA(page);
  const changed = "Changed outside\r\nwith a second line\r\n";
  await outside.change(page, A, changed);
  await check(page);

  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[A.md]"]);
  await expect(marker(page)).toHaveCount(0);
  await expectNothingSaid(page, "A.md");
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  // Nothing was asked, and nothing written.
  await expect(prompt(page)).toHaveCount(0);
  expect((await rust(page)).writes).toEqual([]);
  expect(await copies(page)).toEqual([]);

  // Save writes the file's own bytes, without asking: Rust checks the
  // file against the reloaded text.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), changed.length);
  expect(await lastWrite(page)).toEqual({ contents: changed, result: A });
  await expect(prompt(page)).toHaveCount(0);
  expect(await fileAt(page, A)).toBe(changed);
});

test("Ctrl+Z after a reload by itself brings the old text back, marked unsaved, and it is kept after the pause", async ({
  page,
}) => {
  await openedA(page);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed outside");
  expect(await activeTab(page)).toMatchObject({ undo: 1, redo: 0 });

  await lines(page).first().click();
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  await expect(marker(page)).toBeVisible();
  // Kept, after the pause, as any unsaved text is.
  await expect.poll(() => copies(page)).toEqual([
    { path: A, text: "Original A\n" },
  ]);
  // The file is the other program's still, and Save asks nothing more
  // than it would: the file is as the tab was reloaded with.
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 11);
  expect(await fileAt(page, A)).toBe("Original A\n");
  await expect.poll(() => copies(page)).toEqual([]);
  await expectNothingSaid(page, "A.md");
});

test("a background tab reloads the same way, and says so once it's active", async ({
  page,
}) => {
  await openedA(page);
  await openTab(page, B);
  await outside.change(page, A, "A, changed in the background\r\n");
  await check(page);
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: A }]);
  // The active tab says nothing of it, and shows no marker for it.
  await expect(status(page)).toHaveText("");
  await expect(lines(page).first()).toHaveText("Original B");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await expectNothingSaid(page, "A.md");

  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("A, changed in the background");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[A.md]", "B.md"]);
  // And B's status line is its own still.
  await tab(page, "B.md").click();
  await expect(status(page)).toHaveText("");
  // The reloaded tab saves its file's bytes.
  await tab(page, "A.md").click();
  await page.keyboard.press("Control+s");
  expect(await lastWrite(page)).toEqual({
    contents: "A, changed in the background\r\n",
    result: A,
  });
});

test("a tab edited and saved within the last 2 s reloads only once it has been left alone that long", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  // By a clock that never steps: WSL's wall clock is set back now and
  // then, by a second or so.
  const edited = performance.now();
  await expectTabs(page, ["[A.md]"]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);

  // Clean, but just typed in: not yet.
  await page.waitForTimeout(600);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectNothingSaid(page, "A.md");
  // Then by itself, with no further check to prompt it.
  await expect(lines(page).first()).toHaveText("Changed outside", {
    timeout: QUIET_MS + 2000,
  });
  expect(performance.now() - edited).toBeGreaterThanOrEqual(QUIET_MS - 100);
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  await expectTabs(page, ["[A.md]"]);
  await expectNothingSaid(page, "A.md");
});

test("typing goes on putting the reload off, and it runs once the typing has stopped for 2 s", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // A key, and Backspace over it, every half second, for longer than the
  // wait: the tab has no unsaved changes after each, and is never left
  // alone.
  for (let i = 0; i < 6; i++) {
    await page.keyboard.type("x");
    await page.keyboard.press("Backspace");
    await expectTabs(page, ["[A.md]"]);
    await page.waitForTimeout(500);
    expect(await reloads(page)).toEqual([]);
  }
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(lines(page).first()).toHaveText("Changed outside", {
    timeout: QUIET_MS + 2000,
  });
  await expectNothingSaid(page, "A.md");
});

test("a tab that gets unsaved changes between the check and its reload's turn gets the notice instead, and its text is untouched", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // The reload waits for the tab to be left alone; typed in meanwhile.
  await page.keyboard.type("?");
  await expectTabs(page, ["[A.md •]"]);

  await expect(notice(page)).toBeVisible({ timeout: QUIET_MS + 2000 });
  await expect(page.getByRole("alert")).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await expectMarker(page, "A.md", "changed");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await reloads(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  // And it stays the user's to settle: back at the saved text, it still
  // doesn't reload by itself.
  await page.keyboard.press("Backspace");
  await expectTabs(page, ["[A.md]"]);
  await page.waitForTimeout(QUIET_MS + 500);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(notice(page)).toBeVisible();
});

test("rapid outside writes, across checks: a clean tab reloads each time, with one status line and no notice, and Ctrl+Z steps back through each to the text before the first", async ({
  page,
}) => {
  await openedA(page);
  // Two edits of the user's own, saved, and left alone. The caret moved
  // between them makes them two undo steps (@codemirror/commands, history:
  // a selection after an edit starts the next step). Waiting out the
  // 500 ms in which edits join didn't always: on a busy machine the keys
  // reached the editor late, and the two edits joined.
  await typeAtEnd(page, " one");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" two");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 19);
  const own = (await activeTab(page)).undo;
  expect(own).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(QUIET_MS);

  // As a git checkout or a formatter makes them: one after another, a
  // check between each.
  const writes = ["First write\n", "Second write\n", "Third write\n", "Fourth\r\nwrite\r\n"];
  for (const [index, text] of writes.entries()) {
    await outside.change(page, A, text);
    await check(page);
    await expect(lines(page).first()).toHaveText(text.split(/\r?\n/)[0]);
    await expect(status(page)).toHaveText(RELOADED_ALONE);
    await expect(page.getByRole("status")).toHaveCount(1);
    await expectNothingSaid(page, "A.md");
    await expectTabs(page, ["[A.md]"]);
    expect((await activeTab(page)).undo).toBe(own + index + 1);
  }
  expect((await reloads(page)).length).toBe(writes.length);

  // Back through each reload in turn.
  await lines(page).first().click();
  for (const text of ["Third write", "Second write", "First write", "Original A one two"]) {
    await page.keyboard.press("Control+z");
    await expect(lines(page).first()).toHaveText(text);
    await expectTabs(page, ["[A.md •]"]);
  }
  // And the user's own steps are all still there, down to the file as
  // opened.
  expect((await activeTab(page)).undo).toBe(own);
  for (let i = 0; i < own; i++) await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", undo: 0 });
  // Nothing was written, and nothing asked.
  expect((await rust(page)).writes.length).toBe(1);
  await expect(prompt(page)).toHaveCount(0);
});

test("several outside writes before one check are one reload, of the file as it is by then", async ({
  page,
}) => {
  await openedA(page);
  for (const text of ["one\n", "two\n", "three\n"])
    await outside.change(page, A, text);
  await check(page);
  await expect(lines(page).first()).toHaveText("three");
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  expect((await activeTab(page)).undo).toBe(1);
});

test("a file rewritten with the tab's own text: no undo step and no message", async ({
  page,
}) => {
  await openedA(page);
  // Written anew, with the same bytes.
  await outside.replace(page, A, FILES[A]);
  await check(page);
  await settle(page);
  expect(await reloads(page)).toEqual([]);
  await expect(status(page)).toHaveText("");
  expect(await activeTab(page)).toMatchObject({ undo: 0, redo: 0 });
  await expectNothingSaid(page, "A.md");
});

test("a file changed and put back while the tab waits to reload: nothing happens", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+z");
  await expectTabs(page, ["[A.md]"]);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // Put back before the tab has been left alone long enough.
  await outside.putBack(page, A);
  await check(page);
  await page.waitForTimeout(QUIET_MS + 500);
  expect(await reloads(page)).toEqual([]);
  await expect(status(page)).toHaveText("");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectNothingSaid(page, "A.md");
});

test("a file put back between the check and the reload: Rust reads the tab's own text, so no undo step and no message", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+z");
  const steps = (await activeTab(page)).undo;
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  // Back as it was, with no check to say so, before the reload's turn.
  await outside.putBack(page, A);
  await expect
    .poll(() => reloads(page), { timeout: QUIET_MS + 2000 })
    .toEqual([{ id: 1, result: A }]);
  await settle(page);
  await expect(status(page)).toHaveText("");
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A\n",
    undo: steps,
  });
  await expectTabs(page, ["[A.md]"]);
  await expectNothingSaid(page, "A.md");
});

test("a reload by itself that fails (the file made non-UTF-8): nothing changes, the status line says why, and the tab shows the marker and the notice", async ({
  page,
}) => {
  await openedA(page);
  await outside.change(page, A, "� not text any more");
  await page.evaluate((A) => window.rustModel.notUtf8.push(A), A);
  await check(page);

  await expect(status(page)).toContainText("Reload failed:");
  await expect(status(page)).toContainText(`${A}: not valid UTF-8`);
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md]"]);
  expect(await activeTab(page)).toMatchObject({ undo: 0 });
  await expectMarker(page, "A.md", "changed");
  // The tab has no unsaved changes, and the notice says so.
  await expect(page.getByRole("alert")).toHaveText("A.md has changed on disk.");
  await expect(notice(page).getByRole("button")).toHaveText([
    "Reload",
    "Keep this text",
  ]);
  expect(await copies(page)).toEqual([]);

  // It's the user's to settle now: no further try by itself.
  const tried = (await reloads(page)).length;
  await outside.change(page, A, "� other bytes");
  await check(page);
  await settle(page);
  expect((await reloads(page)).length).toBe(tried);
  // Once the file is text again, the notice's Reload reloads at once:
  // there are no unsaved changes to ask about.
  await outside.change(page, A, "Text again\n");
  await page.evaluate(() => (window.rustModel.notUtf8 = []));
  await check(page);
  await noticeButton(page, "Reload").click();
  await expect(lines(page).first()).toHaveText("Text again");
  await expect(prompt(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(RELOADED);
  await expectNothingSaid(page, "A.md");
});

test("nothing is reported about untitled tabs, and the checks go on at their interval", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls });
  await watching(page);
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["[Untitled]"]);
  const before = await checks(page);
  // By themselves, about every 2 s.
  await expect
    .poll(() => checks(page), { timeout: 3 * QUIET_MS })
    .toBeGreaterThan(before);
  expect((await rust(page)).checks.flat()).toEqual([]);
  await expectNothingSaid(page, "Untitled");
  await waitForCount(page, "tabsSet", 1);
});
