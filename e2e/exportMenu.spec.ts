import { expect, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";

import { A, B, closeButton, label, lines, openTab, start, status, typeAtEnd } from "./appTabs.ts";
import {
  activeEditor,
  ENTRIES,
  entry,
  exportButton,
  exportMenu,
  waitForExports,
} from "./exportApp.ts";
import { rust } from "./rust.ts";

// The Export menu (src/ExportMenu.tsx): at the tab strip's end, before
// Settings, a button and a list of HTML…, PDF… and Print…, with the WAI-ARIA
// menu button's keys, disabled while no tab is open; and its two shortcuts
// (src/shortcuts.ts): Ctrl+Shift+E opens it on HTML…, and Ctrl+P is Print…,
// with the key's default prevented so the webview never prints the app's own
// window; Cmd for both on macOS. In the App on the model of the Rust commands
// (e2e/rust.ts). What the entries export is e2e/exportApp.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/**
 * Note each keydown's key and whether the App prevented its default: a
 * listener on the window added after the App's, so it hears it after.
 */
const noteKeys = (page: Page) =>
  page.evaluate(() => {
    const keys: { key: string; prevented: boolean }[] = [];
    (window as unknown as { keys: typeof keys }).keys = keys;
    window.addEventListener("keydown", (e) =>
      keys.push({ key: e.key, prevented: e.defaultPrevented }),
    );
  });

const noted = (page: Page) =>
  page.evaluate(() => (window as unknown as { keys: { key: string; prevented: boolean }[] }).keys);

/** The names of the tab strip's buttons, in order. */
const stripButtons = (page: Page) =>
  page
    .locator(".tab-strip .strip-button")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));

/** Which element has the focus: a menu entry's text, `editor`, or its tag. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "body";
    if (element.closest(".cm-content")) return "editor";
    return element.getAttribute("role") === "menuitem"
      ? `menuitem ${element.querySelector(".menu-label")?.textContent ?? element.textContent}`
      : `${element.tagName.toLowerCase()} ${element.getAttribute("aria-label") ?? element.textContent}`;
  });

test("the Export menu is at the tab strip's end, before Settings, disabled with no tab open, where Ctrl+Shift+E and Ctrl+P do nothing but are still the App's", async ({
  page,
}) => {
  errors = await start(page);
  expect(await stripButtons(page)).toEqual(["New tab", "Export", "Settings"]);
  await expect(exportButton(page)).toBeDisabled();
  await expect(exportButton(page)).toHaveAttribute("aria-haspopup", "menu");
  await expect(exportButton(page)).toHaveAttribute("aria-expanded", "false");
  await noteKeys(page);
  await page.keyboard.press("Control+Shift+E");
  await page.keyboard.press("Control+p");
  await expect(exportMenu(page)).toHaveCount(0);
  expect(await noted(page)).toEqual([
    { key: "Control", prevented: false },
    { key: "Shift", prevented: false },
    { key: "E", prevented: true },
    { key: "Control", prevented: false },
    { key: "p", prevented: true },
  ]);
  const model = await rust(page);
  expect(model.prints).toEqual([]);
  expect(model.exports).toEqual([]);

  // A tab opens: the button is enabled, and the menu isn't open by itself.
  await openTab(page, A);
  await expect(exportButton(page)).toBeEnabled();
  await expect(exportMenu(page)).toHaveCount(0);
  // The last tab closes while the menu is open: it closes, disabled.
  await page.keyboard.press("Control+Shift+E");
  await expect(exportMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await closeButton(page, "A.md").click();
  await expect(exportButton(page)).toBeDisabled();
  await page.keyboard.press("Control+Shift+E");
  await expect(exportMenu(page)).toHaveCount(0);
});

test("by mouse: the menu opens under its button with HTML…, PDF… and Print…, and a click elsewhere or on the button closes it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await exportButton(page).click();
  await expect(exportMenu(page)).toBeVisible();
  await expect(exportButton(page)).toHaveAttribute("aria-expanded", "true");
  const menuId = await exportMenu(page).getAttribute("id");
  await expect(exportButton(page)).toHaveAttribute("aria-controls", menuId ?? "");
  await expect(exportMenu(page).locator("[role=menuitem] .menu-label")).toHaveText(ENTRIES);
  // Print…'s key after it, in the window's menus' way.
  await expect(entry(page, "Print…")).toHaveAttribute("aria-keyshortcuts", "Control+P");
  await expect(entry(page, "Print…").locator(".menu-keys")).toHaveText("Ctrl+P");
  // Under the button, over the editor, its right edge at the button's, at
  // the window's end.
  const button = (await exportButton(page).boundingBox())!;
  const menu = (await exportMenu(page).boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(Math.abs(menu.x + menu.width - (button.x + button.width))).toBeLessThan(1);
  await expect(entry(page, "HTML…")).toBeFocused();

  // A click on the editor closes it, and does nothing else: at the
  // line's start, left of the menu, which is at the window's end.
  await lines(page).first().click({ position: { x: 4, y: 4 } });
  await expect(exportMenu(page)).toHaveCount(0);
  await expect(exportButton(page)).toHaveAttribute("aria-expanded", "false");
  // The button opens and closes it.
  await exportButton(page).click();
  await expect(exportMenu(page)).toBeVisible();
  await exportButton(page).click();
  await expect(exportMenu(page)).toHaveCount(0);
  // Escape gives the focus back to the button.
  await exportButton(page).click();
  await entry(page, "PDF…").hover();
  await page.keyboard.press("Escape");
  await expect(exportMenu(page)).toHaveCount(0);
  await expect(exportButton(page)).toBeFocused();
  const model = await rust(page);
  expect([model.exports, model.pdfExports, model.prints]).toEqual([[], [], []]);
  await expect(lines(page)).toHaveText(["Original A", ""]);
});

test("by keyboard: Enter, Space and Down Arrow open it on HTML…, Up Arrow on Print…; the arrows, Home and End move round it; Escape and Tab close it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await exportButton(page).focus();
  for (const key of ["Enter", "Space", "ArrowDown"]) {
    await page.keyboard.press(key);
    await expect(exportMenu(page), key).toBeVisible();
    expect(await focused(page), key).toBe("menuitem HTML…");
    await page.keyboard.press("Escape");
    await expect(exportMenu(page)).toHaveCount(0);
    expect(await focused(page), key).toBe("button Export");
  }
  await page.keyboard.press("ArrowUp");
  expect(await focused(page)).toBe("menuitem Print…");
  const steps: [string, string][] = [
    ["ArrowDown", "HTML…"],
    ["ArrowDown", "PDF…"],
    ["ArrowDown", "Print…"],
    ["ArrowUp", "PDF…"],
    ["Home", "HTML…"],
    ["ArrowUp", "Print…"],
    ["End", "Print…"],
    ["Home", "HTML…"],
  ];
  for (const [key, to] of steps) {
    await page.keyboard.press(key);
    expect(await focused(page), key).toBe(`menuitem ${to}`);
  }
  // Tab takes the focus out of it, to the next control, which closes it.
  await page.keyboard.press("Tab");
  await expect(exportMenu(page)).toHaveCount(0);
  expect(await focused(page)).toBe("button Settings");
  const model = await rust(page);
  expect([model.exports, model.pdfExports, model.prints]).toEqual([[], [], []]);
});

test("Ctrl+Shift+E opens it from the editor on HTML…, and Escape gives the editor the focus back with its selection; Enter on an entry exports, and leaves the focus in the editor", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Shift+Home");
  const before = await activeEditor(page);
  expect(before.focused).toBe(true);
  expect(before.selection).toEqual([{ anchor: 16, head: 0 }]);

  await page.keyboard.press("Control+Shift+E");
  await expect(exportMenu(page)).toBeVisible();
  await expect(entry(page, "HTML…")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(exportMenu(page)).toHaveCount(0);
  expect(await activeEditor(page)).toEqual(before);

  // Down to Print…, Enter: the print dialog, and the editor has the
  // focus back, its selection as it was, so typing goes on.
  await page.keyboard.press("Control+Shift+E");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(exportMenu(page)).toHaveCount(0);
  expect((await waitForExports(page, "prints", 1)).map((p) => p.command)).toEqual([
    "print_export",
  ]);
  await expect(status(page)).toHaveText("Opened the print dialog");
  expect(await activeEditor(page)).toEqual(before);
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(lines(page)).toHaveText(["Original A typed!", ""]);

  // Space chooses too.
  await page.keyboard.press("Control+Shift+E");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");
  await waitForExports(page, "prints", 2);
  await expect(lines(page)).toHaveText(["Original A typed!", ""]);
  expect((await activeEditor(page)).focused).toBe(true);
});

test("Ctrl+P is Print… with the key's default prevented, from the editor or anywhere else, once per press", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: "# Print me\n", [B]: "B\n" } });
  await openTab(page, B);
  await openTab(page, A);
  await noteKeys(page);
  await page.keyboard.press("Control+p");
  const [print] = await waitForExports(page, "prints", 1);
  expect(print).toMatchObject({ command: "print_export", kind: "dialog" });
  expect(print.view?.text).toContain("Print me");
  expect((await noted(page)).filter(({ key }) => key === "p")).toEqual([
    { key: "p", prevented: true },
  ]);
  await expect(status(page)).toHaveText("Opened the print dialog");

  // From the strip's buttons too; and holding it down prints once.
  await exportButton(page).focus();
  await page.keyboard.down("Control");
  await page.keyboard.down("p");
  await page.keyboard.down("p");
  await page.keyboard.down("p");
  await page.keyboard.up("p");
  await page.keyboard.up("Control");
  await waitForExports(page, "prints", 2);
  await page.waitForTimeout(300);
  expect((await rust(page)).prints).toHaveLength(2);
  expect((await noted(page)).filter(({ key }) => key === "p").map((k) => k.prevented)).toEqual([
    true,
    true,
    true,
    true,
  ]);
  // Not Ctrl+Shift+P, nor Alt with it: those aren't the App's.
  await page.keyboard.press("Control+Alt+p");
  await page.waitForTimeout(300);
  expect((await rust(page)).prints).toHaveLength(2);
});

test.describe("on macOS", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(onMac);
  });

  test("Cmd+Shift+E opens the menu and Cmd+P is Print…; Ctrl+P is the editor's, which moves the caret up a line", async ({
    page,
  }) => {
    errors = await start(page, { files: { [A]: "one\ntwo\n" } });
    // Cmd+O is Open here: File's Open…, as appTabs.ts's Ctrl+O isn't.
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await choose(page, "File", "Open…");
    await expect(label(page)).toHaveAttribute("title", A);
    await lines(page).nth(1).click();
    await page.keyboard.press("End");
    await noteKeys(page);
    await page.keyboard.press("Control+Shift+E");
    await page.keyboard.press("Control+p");
    await page.waitForTimeout(300);
    await expect(exportMenu(page)).toHaveCount(0);
    expect((await rust(page)).prints).toEqual([]);
    // CodeMirror's Ctrl-p on macOS: the caret went up to the first line.
    expect((await activeEditor(page)).selection).toEqual([{ anchor: 3, head: 3 }]);

    await page.keyboard.press("Meta+Shift+E");
    await expect(exportMenu(page)).toBeVisible();
    await expect(entry(page, "HTML…")).toBeFocused();
    await page.keyboard.press("Escape");
    expect((await activeEditor(page)).focused).toBe(true);
    await page.keyboard.press("Meta+p");
    const [print] = await waitForExports(page, "prints", 1);
    expect(print.command).toBe("print_export");
    const meta = (await noted(page)).filter(({ key }) => key === "p" || key === "E");
    expect(meta.at(-1)).toEqual({ key: "p", prevented: true });
    expect(meta.at(-2)).toEqual({ key: "E", prevented: true });
  });
});
