import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  expectTabs,
  label,
  lines,
  openTab,
  start,
  typeAtEnd,
} from "./appTabs.ts";
import {
  check,
  expectMarker,
  fileAt,
  notice,
  noticeButton,
  outside,
  RELOADED_ALONE,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import {
  categoryTab,
  editors,
  frames,
  screen,
  settings,
  showCategory,
  STORE,
  type Store,
} from "./settingsScreen.ts";
import { expectSaved } from "./saved.ts";

// The settings against outside changes: a tab's file changed by another
// program while the settings screen is open (src/Settings.tsx), or while
// the editor's text changes size (src/settings.ts), in the orders the two
// can come in. Whatever the order, the tab reloads or asks as it would
// with no screen, the screen stays as it was, and the text, the size and
// the undo history are each what the user would expect. The real App on
// the model of the Rust commands (e2e/rust.ts), with the model's `outside`
// standing in for the other program.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App, watching, with A open and unedited. */
async function openedA(page: Page) {
  errors = await start(page, { init: controlCalls });
  await watching(page);
  await openTab(page, A);
}

const control = (page: Page, role: "radio" | "button" | "switch", name: string) =>
  screen(page).getByRole(role, { name, exact: true });

/**
 * The status line, in the status bar, or in the bar by itself while the
 * bar is hidden: the screen has a status of its own, the size.
 */
const status = (page: Page) => page.locator(".status");

/** Hold the next reply of `cmd` in the model, after Rust has acted. */
const hold = (page: Page, cmd: string) =>
  page.evaluate((cmd) => {
    window.rustModel.hold = cmd;
  }, cmd);
/** Wait until Rust has acted on the held command: its reply is on its way. */
const held = (page: Page) =>
  page.waitForFunction(() => window.rustModel.hold === null);

test("a clean tab whose file changes while the screen is open reloads behind it, and the screen keeps the focus", async ({
  page,
}) => {
  await openedA(page);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await expect(control(page, "button", "Larger")).toBeFocused();

  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  // The screen is as it was, and nothing typed reaches the reloaded text.
  await expect(screen(page)).toBeVisible();
  await expect(control(page, "button", "Larger")).toBeFocused();
  await page.keyboard.type("x");
  await control(page, "button", "Larger").click();
  expect(await editors(page)).toMatchObject([
    { doc: "Changed outside\n", fontSize: "20px", undo: 1, redo: 0 },
  ]);
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md]"]);

  // Closed: the editor has the focus, and the reload is one undo step,
  // after whatever is typed now.
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("!");
  expect((await activeTab(page)).doc).toContain("!");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Changed outside\n");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Original A\n");
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  expect((await rust(page)).writes).toEqual([]);
  expect((await editors(page))[0].fontSize).toBe("20px");
});

test("a tab with unsaved changes whose file changes while the screen is open gets its notice behind the screen, and is never reloaded unasked", async ({
  page,
}) => {
  await openedA(page);
  await typeAtEnd(page, "!");
  await expect.poll(() => copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  const before = await activeTab(page);
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();

  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  await expectMarker(page, "A.md", "changed");
  // The screen is on top and keeps the focus. The notice's buttons are
  // out of the keyboard's reach until it closes.
  await expect(screen(page)).toBeVisible();
  await expect(categoryTab(page, "Appearance")).toBeFocused();
  await showCategory(page, "Editor");
  await control(page, "switch", "Spell check").check();
  await control(page, "button", "Smaller").click();
  expect(await settings(page)).toMatchObject({ spellCheck: true, textSize: 14 });
  expect(await reloads(page)).toEqual([]);
  expect(await editors(page)).toMatchObject([
    { doc: "Original A!\n", fontSize: "14px", spellcheck: "true" },
  ]);

  // Closed: the tab is as it was, and the notice works.
  await control(page, "button", "Close").click();
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toEqual(before);
  await noticeButton(page, "Keep this text").click();
  await expect(notice(page)).toHaveCount(0);
  expect(await reloads(page)).toEqual([]);
  expect((await activeTab(page)).doc).toBe("Original A!\n");
  expect(await fileAt(page, A)).toBe("Changed outside\n");
  expect((await rust(page)).writes).toEqual([]);
});

test("the size and spell check changed while a reload is on its way: the tab has the reloaded text and both, and the reload is one undo step", async ({
  page,
}) => {
  await openedA(page);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await showCategory(page, "Editor");
  await hold(page, "reload_document");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await held(page);

  // Rust has read the file, and its reply hasn't come: the tab is
  // read-only meanwhile, and takes the settings all the same.
  await control(page, "button", "Larger").click();
  await control(page, "button", "Larger").click();
  await control(page, "switch", "Spell check").check();
  expect(await editors(page)).toMatchObject([
    { doc: "Original A\n", fontSize: "20px", spellcheck: "true", undo: 0 },
  ]);

  await page.evaluate(() => window.rustModel.release());
  await expect(lines(page).first()).toHaveText("Changed outside");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect(await editors(page)).toMatchObject([
    { doc: "Changed outside\n", fontSize: "20px", spellcheck: "true", undo: 1 },
  ]);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.press("Control+z");
  expect(await editors(page)).toMatchObject([
    { doc: "Original A\n", fontSize: "20px", spellcheck: "true" },
  ]);
});

for (const first of ["the reload's reply", "the size"] as const)
  test(`a reload's reply and a change of size in one turn of the page, ${first} first: the text is the file's and the size the new one`, async ({
    page,
  }) => {
    await openedA(page);
    await typeAtEnd(page, "x");
    await page.keyboard.press("Control+s");
    await expectSaved(status(page), 12);
    await hold(page, "reload_document");
    await outside.change(page, A, "Changed outside\n");
    // The tab was typed in a moment ago, so it reloads once it has been
    // left alone (src/document.ts).
    await check(page);
    await held(page);

    await page.evaluate(
      async ({ url, first }) => {
        const store = (await import(url)) as Store;
        if (first === "the size") store.setSetting("textSize", 20);
        window.rustModel.release();
        if (first !== "the size") store.setSetting("textSize", 20);
      },
      { url: STORE, first },
    );
    await expect(lines(page).first()).toHaveText("Changed outside");
    await expect(status(page)).toHaveText(RELOADED_ALONE);
    const [editor] = await editors(page);
    expect(editor).toMatchObject({ doc: "Changed outside\n", fontSize: "20px", redo: 0 });
    // The typed letter and the reload are steps of their own still.
    await lines(page).first().click();
    await page.keyboard.press("Control+z");
    expect((await activeTab(page)).doc).toBe("Original Ax\n");
    await page.keyboard.press("Control+z");
    expect((await activeTab(page)).doc).toBe("Original A\n");
    expect((await editors(page))[0].fontSize).toBe("20px");
  });

test("a hidden tab reloaded to a shorter text while the size changes is shown with the file's text, at the new size", async ({
  page,
}) => {
  const LONG = Array.from(
    { length: 200 },
    (_, i) => `Paragraph ${i + 1} with some words in it.\n`,
  ).join("\n");
  const LONG_PATH = "/fake/long.md";
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, {
    files: { [B]: "Original B\n", [LONG_PATH]: LONG },
    init: controlCalls,
  });
  await watching(page);
  await openTab(page, LONG_PATH);
  // The caret at the end, far down: the place a hidden tab is put back
  // to after a change of size (src/editor/codemirror.ts).
  await lines(page).first().click();
  await page.keyboard.press("Control+End");
  await frames(page);
  expect((await activeTab(page)).head).toBe(LONG.length);

  await openTab(page, B);
  await page.keyboard.press("Control+=");
  await outside.change(page, LONG_PATH, "Short now\n");
  await check(page);
  await expect.poll(() => reloads(page)).toEqual([{ id: 1, result: LONG_PATH }]);
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+=");
  expect((await settings(page)).textSize).toBe(24);

  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  await frames(page);
  await expect(lines(page).first()).toHaveText("Short now");
  await expect(status(page)).toHaveText(RELOADED_ALONE);
  expect(await editors(page)).toMatchObject([
    { doc: "Short now\n", shown: true, fontSize: "24px", undo: 1 },
    { doc: "Original B\n", shown: false, fontSize: "24px" },
  ]);
  // It takes typing, and the long text is one undo step back.
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(LONG);
});

for (const freed of ["Ctrl+Tab", "Open", "another reload"] as const)
  test(`a tab scrolled away from its caret, sized, then reloaded to a shorter text still takes the settings, and ${freed} works in it`, async ({
    page,
  }) => {
    // The place a change of size holds is then the first line in view,
    // far below the caret, and the reload leaves the caret where it was,
    // at the start: a place past the end of the text the tab has now
    // (src/editor/codemirror.ts, place()).
    const LONG = Array.from(
      { length: 400 },
      (_, i) => `Paragraph ${i + 1} with some words in it.\n`,
    ).join("\n");
    const LONG_PATH = "/fake/long.md";
    const SHORT = "Paragraph 1 with some words in it.\n";
    await page.setViewportSize({ width: 800, height: 600 });
    errors = await start(page, {
      files: { [A]: "Original A\n", [B]: "Original B\n", [LONG_PATH]: LONG },
      init: controlCalls,
    });
    await watching(page);
    await openTab(page, B);
    await openTab(page, LONG_PATH);
    await frames(page);
    // The caret stays at the start; the wheel takes the text far down.
    await page.mouse.move(400, 400);
    await page.mouse.wheel(0, 6000);
    await frames(page);
    expect((await activeTab(page)).head).toBe(0);
    await page.keyboard.press("Control+=");
    await frames(page);
    expect((await settings(page)).textSize).toBe(18);

    await outside.change(page, LONG_PATH, SHORT);
    await check(page);
    await expect.poll(() => reloads(page)).toEqual([{ id: 2, result: LONG_PATH }]);
    await expect(lines(page).first()).toHaveText(SHORT.trim());

    // Each size key reaches the tab, and so does spell check.
    for (const [key, size] of [
      ["Control+=", "20px"],
      ["Control+=", "24px"],
      ["Control+-", "20px"],
      ["Control+0", "16px"],
      ["Control+=", "18px"],
    ] as const) {
      await page.keyboard.press(key);
      await frames(page);
      expect((await editors(page))[1], key).toMatchObject({ doc: SHORT, fontSize: size });
    }
    await page.evaluate(async (url) => {
      ((await import(url)) as Store).setSetting("spellCheck", true);
    }, STORE);
    await frames(page);
    expect(await editors(page)).toMatchObject([
      { doc: "Original B\n", shown: false, fontSize: "18px", spellcheck: "true" },
      { doc: SHORT, shown: true, fontSize: "18px", spellcheck: "true", undo: 1 },
    ]);

    // And the tab can be left, and takes what comes next.
    if (freed === "Ctrl+Tab") {
      await page.keyboard.press("Control+Tab");
      await expect(label(page)).toHaveAttribute("title", B);
      await page.keyboard.press("Control+Tab");
      await expect(label(page)).toHaveAttribute("title", LONG_PATH);
    } else if (freed === "Open") {
      await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
      await page.keyboard.press("Control+o");
      await expect(label(page)).toHaveAttribute("title", A);
      await expectTabs(page, ["B.md", "long.md", "[A.md]"]);
    } else {
      await outside.change(page, LONG_PATH, "Shorter\n");
      await check(page);
      await expect(lines(page).first()).toHaveText("Shorter");
      await page.keyboard.press("Control+=");
      await frames(page);
      expect((await editors(page))[1]).toMatchObject({ doc: "Shorter\n", fontSize: "20px" });
    }
    await expect(status(page)).not.toContainText("RangeError");
    // The long text is still an undo step away.
    if (freed !== "Open") {
      await lines(page).first().click();
      for (let i = 0; i < (freed === "Ctrl+Tab" ? 1 : 2); i++)
        await page.keyboard.press("Control+z");
      expect((await activeTab(page)).doc).toBe(LONG);
    }
  });
