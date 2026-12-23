import { expect, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";

import { A, B, lines, openTab, settle, start, status, typeAtEnd } from "./appTabs.ts";
import { activeEditor, entry, exportButton, exportMenu, waitForExports } from "./exportApp.ts";
import { rust } from "./rust.ts";

// The export shortcuts with the Export menu open (src/shortcuts.ts and
// src/ExportMenu.tsx, `closeToEditor`). Ctrl+P ran Print… and left the menu
// open over the editor, with the focus on one of its entries. Now each
// export shortcut closes the menu first and gives the active tab's editor
// the focus, its caret and selection as they were, however the menu was
// opened: Ctrl+P, which then prints, and Ctrl+Shift+E, which opened it, as
// a click on its button closes it. PDF… has no shortcut. Cmd for both on
// macOS. In the App on the model of the Rust commands (e2e/rust.ts), with
// Print…'s call held on its way to Rust and its reply held at Rust, while
// the user types. The menu's other keys are e2e/exportMenu.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** Open A, type in it, and select its first line backwards; its editor's state. */
async function typedAndSelected(page: Page) {
  await openTab(page, A);
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Shift+Home");
  const before = await activeEditor(page);
  expect(before).toMatchObject({ focused: true, selection: [{ anchor: 16, head: 0 }] });
  return before;
}

/** What Rust was asked to export or print, and what its dialogs did. */
async function exported(page: Page) {
  const model = await rust(page);
  return { exports: model.exports, pdfExports: model.pdfExports, prints: model.prints.length };
}

/** The menu is closed, its button says so, and the editor has `state`. */
async function closedToEditor(page: Page, state: Awaited<ReturnType<typeof activeEditor>>) {
  await expect(exportMenu(page)).toHaveCount(0);
  await expect(exportButton(page)).toHaveAttribute("aria-expanded", "false");
  expect(await activeEditor(page)).toEqual(state);
}

test("Ctrl+P with the menu open from Ctrl+Shift+E, on any entry: the menu closes, Print… runs once, and the editor has the focus back with its selection", async ({
  page,
}) => {
  errors = await start(page);
  const before = await typedAndSelected(page);

  // The menu open, the focus on an entry, Ctrl+P.
  for (const [moves, prints] of [
    [[], 1],
    [["ArrowDown"], 2],
    [["ArrowUp"], 3],
  ] as const) {
    await page.keyboard.press("Control+Shift+E");
    await expect(exportMenu(page)).toBeVisible();
    for (const key of moves) await page.keyboard.press(key);
    await page.keyboard.press("Control+p");
    await closedToEditor(page, before);
    const done = await waitForExports(page, "prints", prints);
    expect(done.map((print) => print.command)).toEqual(Array(prints).fill("print_export"));
    await expect(status(page)).toHaveText("Opened the print dialog");
  }
  await settle(page);
  expect(await exported(page)).toEqual({ exports: [], pdfExports: [], prints: 3 });

  // Typing goes on where it was: over the selection.
  await page.keyboard.type("Replaced");
  await expect(lines(page)).toHaveText(["Replaced", ""]);
});

test("opened by a click on its button, or with the focus on the button, the menu closes on Ctrl+P and the editor has the focus", async ({
  page,
}) => {
  errors = await start(page);
  const before = await typedAndSelected(page);

  await exportButton(page).click();
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.keyboard.press("Control+p");
  await closedToEditor(page, before);
  await waitForExports(page, "prints", 1);

  // The menu open, with the focus back on its button.
  await exportButton(page).click();
  await expect(exportMenu(page)).toBeVisible();
  await exportButton(page).focus();
  await expect(exportMenu(page)).toBeVisible();
  await page.keyboard.press("Control+p");
  await closedToEditor(page, before);
  await waitForExports(page, "prints", 2);
  await expect(status(page)).toHaveText("Opened the print dialog");

  // Without the menu, Ctrl+P leaves the focus where it is, as before.
  await exportButton(page).focus();
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 3);
  await expect(exportButton(page)).toBeFocused();
});

test("Ctrl+Shift+E with the menu open closes it, exporting nothing, and the editor has the focus; held down, it opens the menu once", async ({
  page,
}) => {
  errors = await start(page);
  const before = await typedAndSelected(page);

  // From the editor, and from the menu's last entry.
  await page.keyboard.press("Control+Shift+E");
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.keyboard.press("Control+Shift+E");
  await closedToEditor(page, before);
  await page.keyboard.press("Control+Shift+E");
  await page.keyboard.press("End");
  await expect(entry(page, "Print…")).toBeFocused();
  await page.keyboard.press("Control+Shift+E");
  await closedToEditor(page, before);

  // Opened by a click, it closes to the editor too.
  await exportButton(page).click();
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.keyboard.press("Control+Shift+E");
  await closedToEditor(page, before);

  // Held down: it opens, and the repeats leave it open.
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.down("E");
  await page.keyboard.down("E");
  await page.keyboard.down("E");
  await page.keyboard.up("E");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await expect(exportMenu(page)).toBeVisible();
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.keyboard.press("Escape");
  await closedToEditor(page, before);

  await settle(page);
  expect(await exported(page)).toEqual({ exports: [], pdfExports: [], prints: 0 });
  expect((await rust(page)).asked).toEqual([]);
  await page.keyboard.type("Replaced");
  await expect(lines(page)).toHaveText(["Replaced", ""]);
});

test("with an earlier Print…'s call still on its way to Rust: Ctrl+P with the menu open closes it and is ignored, and what's typed next goes into the editor", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: "Original A\n", [B]: "B\n" } });
  await openTab(page, A);
  await typeAtEnd(page, " one");
  await page.evaluate(() => (window.rustModel.defer = "print_export"));
  await page.keyboard.press("Control+p");
  await expect.poll(() => page.evaluate(() => window.rustModel.defer)).toBeNull();

  await page.keyboard.press("Control+Shift+E");
  await expect(exportMenu(page)).toBeVisible();
  await page.keyboard.press("Control+p");
  await expect(exportMenu(page)).toHaveCount(0);
  expect((await activeEditor(page)).focused).toBe(true);
  // Ignored, as a second export is (src/export/index.ts): it says nothing.
  await settle(page);
  await expect(status(page)).toHaveText("");
  expect((await rust(page)).prints).toEqual([]);
  await page.keyboard.type(" two");
  await expect(lines(page).first()).toHaveText("Original A one two");

  // The first print goes on, with the text from when it was asked for.
  await page.evaluate(() => window.rustModel.resume());
  const [print] = await waitForExports(page, "prints", 1);
  expect(print.view?.text).toContain("Original A one");
  expect(print.view?.text).not.toContain("two");
  await expect(status(page)).toHaveText("Opened the print dialog");
  await settle(page);
  expect((await rust(page)).prints).toHaveLength(1);
  expect((await activeEditor(page)).doc).toBe("Original A one two\n");
});

test("with Print…'s reply held at Rust: Ctrl+P with the menu open closes it at once, typing goes on in the editor meanwhile, and a menu opened again before the reply stays open", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: "Original A\n", [B]: "B\n" } });
  await openTab(page, B);
  await openTab(page, A);
  await typeAtEnd(page, " one");
  await page.evaluate(() => (window.rustModel.hold = "print_export"));
  await page.keyboard.press("Control+Shift+E");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Control+p");
  await expect(exportMenu(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.rustModel.hold)).toBeNull();
  expect((await activeEditor(page)).focused).toBe(true);
  await page.keyboard.type(" two");

  // The menu opened again while the reply waits: the reply leaves it be.
  await page.keyboard.press("Control+Shift+E");
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.evaluate(() => window.rustModel.release());
  await expect(status(page)).toHaveText("Opened the print dialog");
  await settle(page);
  await expect(exportMenu(page)).toBeVisible();
  await expect(entry(page, "HTML…")).toBeFocused();
  // And Ctrl+Shift+E closes it to the editor, which has what was typed.
  await page.keyboard.press("Control+Shift+E");
  await expect(exportMenu(page)).toHaveCount(0);
  await page.keyboard.type(" three");
  await expect(lines(page).first()).toHaveText("Original A one two three");
  const [print] = (await rust(page)).prints;
  expect(print.view?.text).toContain("Original A one");
  expect(print.view?.text).not.toContain("two");
  expect((await rust(page)).prints).toHaveLength(1);
});

test.describe("on macOS", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(onMac);
  });

  test("Cmd+P and Cmd+Shift+E with the menu open close it to the editor", async ({ page }) => {
    errors = await start(page, { files: { [A]: "one\ntwo\n" } });
    // Cmd+O is Open here: the toolbar's button, as appTabs.ts's Ctrl+O isn't.
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await choose(page, "File", "Open…");
    await lines(page).nth(1).click();
    await page.keyboard.press("End");
    const before = await activeEditor(page);
    expect(before.focused).toBe(true);

    await page.keyboard.press("Meta+Shift+E");
    await expect(entry(page, "HTML…")).toBeFocused();
    await page.keyboard.press("Meta+p");
    await closedToEditor(page, before);
    await waitForExports(page, "prints", 1);

    await page.keyboard.press("Meta+Shift+E");
    await expect(entry(page, "HTML…")).toBeFocused();
    await page.keyboard.press("Meta+Shift+E");
    await closedToEditor(page, before);
    await settle(page);
    expect((await rust(page)).prints).toHaveLength(1);
  });
});
