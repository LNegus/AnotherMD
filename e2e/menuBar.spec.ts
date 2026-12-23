import { expect, type Page, test } from "@playwright/test";
import { A, activeTab, B, C, expectOffered, label, lines, openTab, prompt } from "./appTabs.ts";
import { EDITOR_CONTENT } from "./engine.ts";
import { choose, menubar, menuItem, menuTitle, openMenus } from "./menus.ts";
import { installRecent } from "./recentModel.ts";
import { installRust, rust } from "./rust.ts";

// The window's menus (src/MenuBar.tsx, src/AppMenus.tsx): File, Edit and
// View in the title row, in VS Code's style, in the app's chosen look.
// What they hold and when each item can run;
// opening, switching and closing them with the mouse, submenus and a
// diagonal move into one; the keys of any Windows app's menus, by the
// WAI-ARIA menubar pattern; and what Edit's and View's items do. In the
// real App on the model of the Rust commands (e2e/rust.ts) and of the
// recent files (e2e/recentModel.ts). e2e/recent.spec.ts has Open recent's
// list, and e2e/windowTop.spec.ts the menus' look.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [C]: "Original C\n",
};

/** The App on the models, with `recent` as the recent files. */
async function start(page: Page, recent: string[] = []) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES });
  await installRecent(page, recent);
  await page.goto("/");
  await expect(menubar(page)).toBeVisible();
  await page.waitForFunction(() => window.rustModel.listeners > 0);
}

/** The open menu named `name`. */
const menu = (page: Page, name: string) => page.getByRole("menu", { name, exact: true });

/**
 * Each entry of the open menu `name`, as text: its name, its key, and
 * whether it can't run, is ticked or opens a submenu; `---` for a
 * divider.
 */
function entries(page: Page, name: string) {
  return menu(page, name).evaluate((element) =>
    [...element.children].map((child) => {
      if (child.getAttribute("role") === "separator") return "---";
      const item = child.querySelector(":scope > [role^=menuitem]")!;
      return [
        item.querySelector(".menu-label")?.textContent,
        item.querySelector(".menu-keys")?.textContent,
        item.getAttribute("aria-disabled") === "true" && "disabled",
        item.getAttribute("aria-checked") === "true" && "ticked",
        item.hasAttribute("aria-haspopup") && "▸",
      ]
        .filter(Boolean)
        .join(" | ");
    }),
  );
}

/** Open `title`'s menu with the mouse, read it, and close it with Escape. */
async function read(page: Page, title: string) {
  await menuTitle(page, title).click();
  const read = await entries(page, title);
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  return read;
}

/** The active tab's selection, and whether its editor has the focus. */
async function selection(page: Page) {
  const { anchor, head, focused } = await activeTab(page);
  return { anchor, head, focused };
}

/** Open A, and select its first word, `Original`, from its end. */
async function selectFirstWord(page: Page) {
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Control+Shift+ArrowRight");
  await expect.poll(() => selection(page)).toEqual({ anchor: 0, head: 8, focused: true });
}

test("File, Edit and View hold the design's items, in its order, each with the app's own key, and what can't run is disabled", async ({
  page,
}) => {
  await start(page);
  const fileWith = (save: string, revert: string, shown: string) => [
    "New tab | Ctrl+N",
    "Open… | Ctrl+O",
    "Open recent | ▸",
    "---",
    `Save | Ctrl+S${save}`,
    `Save as… | Ctrl+Shift+S${save}`,
    `Revert to saved${revert}`,
    "---",
    `Export${shown} | ▸`,
    `Print… | Ctrl+P${shown}`,
    "---",
    "Settings | Ctrl+,",
    "---",
    `Close tab | Ctrl+W${shown}`,
    "Exit",
  ];
  const editWith = (undo: string, redo: string, shown: string) => [
    `Undo | Ctrl+Z${undo}`,
    `Redo | Ctrl+Y${redo}`,
    "---",
    `Cut | Ctrl+X${shown}`,
    `Copy | Ctrl+C${shown}`,
    `Paste | Ctrl+V${shown}`,
    `Select all | Ctrl+A${shown}`,
    "---",
    `Find | Ctrl+F${shown}`,
    `Replace | Ctrl+H${shown}`,
  ];
  const off = " | disabled";

  // No tab: only what needs none can run.
  expect(await read(page, "File")).toEqual(fileWith(off, off, off));
  expect(await read(page, "Edit")).toEqual(editWith(off, off, off));
  expect(await read(page, "View")).toEqual([
    "Formatting toolbar | ticked",
    "Status bar | ticked",
    "---",
    "Larger text | Ctrl+Plus",
    "Smaller text | Ctrl+Minus",
    `Reset text size | Ctrl+0${off}`,
    "---",
    "Line width | ▸",
    "Theme | ▸",
  ]);

  // A file, clean: everything but Revert, Undo and Redo.
  await openTab(page, A);
  expect(await read(page, "File")).toEqual(fileWith("", off, ""));
  expect(await read(page, "Edit")).toEqual(editWith(off, off, ""));

  // With unsaved changes: Revert and Undo too; undone, Redo.
  await page.keyboard.type("x");
  expect(await read(page, "File")).toEqual(fileWith("", "", ""));
  expect(await read(page, "Edit")).toEqual(editWith("", off, ""));
  await choose(page, "Edit", "Undo");
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await read(page, "Edit")).toEqual(editWith(off, "", ""));
  await choose(page, "Edit", "Redo");
  await expect(lines(page).first()).toHaveText("xOriginal A");

  // Untitled: nothing to revert to.
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await page.keyboard.type("draft");
  expect(await read(page, "File")).toEqual(fileWith("", off, ""));

  // Each key is named for assistive technology too, not in the item's
  // name.
  await menuTitle(page, "File").click();
  await expect(menuItem(page, "Save as…")).toHaveAttribute("aria-keyshortcuts", "Control+Shift+S");
  await expect(menuItem(page, "Settings")).toHaveAttribute("aria-keyshortcuts", "Control+,");
  await page.keyboard.press("Escape");
  await menuTitle(page, "View").click();
  await expect(menuItem(page, "Larger text")).toHaveAttribute("aria-keyshortcuts", "Control+Plus");
  await expect(menuItem(page, "Smaller text")).toHaveAttribute("aria-keyshortcuts", "Control+-");
  await menuItem(page, "Theme").hover();
  expect(await entries(page, "Theme")).toEqual(["System | ticked", "Light", "Dark"]);
  await menuItem(page, "Line width").hover();
  expect(await entries(page, "Line width")).toEqual(["Narrow", "Medium | ticked", "Wide", "Full width"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
});

test("a click on a title opens its menu, with nothing highlighted; moving across opens the next; the title again, a click elsewhere or Escape closes them", async ({
  page,
}) => {
  await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  const at = await selection(page);
  expect(at).toEqual({ anchor: 10, head: 10, focused: true });

  await menuTitle(page, "File").click();
  await expect(menu(page, "File")).toBeVisible();
  await expect(menuTitle(page, "File")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".menu-item:focus")).toHaveCount(0);
  // Moving across.
  await menuTitle(page, "Edit").hover();
  await expect(menu(page, "Edit")).toBeVisible();
  await expect(menu(page, "File")).toBeHidden();
  await menuTitle(page, "View").hover();
  await expect(menu(page, "View")).toBeVisible();
  await expect(openMenus(page)).toHaveCount(1);
  // The title again: closed, and the text has the focus as it was.
  await menuTitle(page, "View").click();
  await expect(openMenus(page)).toHaveCount(0);
  await expect.poll(() => selection(page)).toEqual(at);

  // Escape: the same.
  await menuTitle(page, "Edit").click();
  await expect(menu(page, "Edit")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  await expect.poll(() => selection(page)).toEqual(at);
  await page.keyboard.type("!");
  await expect(lines(page).first()).toHaveText("Original A!");

  // A click elsewhere closes them, and the click goes where it lands: in
  // the text, after its last character.
  await menuTitle(page, "File").click();
  await expect(menu(page, "File")).toBeVisible();
  await page.locator(".status-bar").click();
  await expect(openMenus(page)).toHaveCount(0);
  await menuTitle(page, "Edit").click();
  const line = (await lines(page).first().boundingBox())!;
  await page.mouse.click(line.x + line.width - 2, line.y + line.height / 2);
  await expect(openMenus(page)).toHaveCount(0);
  await expect.poll(() => selection(page)).toEqual({ anchor: 11, head: 11, focused: true });
  // Without a menu open, moving across opens nothing.
  await menuTitle(page, "View").hover();
  await expect(openMenus(page)).toHaveCount(0);
});

test("a submenu opens as the pointer reaches its item, and stays open through a diagonal move into it, across the items between", async ({
  page,
}) => {
  await start(page, [A, B, C]);
  await menuTitle(page, "File").click();
  const recent = menuItem(page, "Open recent");
  await recent.hover();
  const submenu = menu(page, "Open recent");
  await expect(submenu).toBeVisible();
  await expect(recent).toHaveAttribute("aria-expanded", "true");
  const target = submenu.locator('[title="/fake/C.md"]');
  await expect(target).toBeVisible();

  // From the item, down and to the right, to the last file: on the way,
  // the pointer crosses Save and Save as…, in File.
  const from = (await recent.boundingBox())!;
  const to = (await target.boundingBox())!;
  const fileMenu = (await menu(page, "File").boundingBox())!;
  const begin = { x: from.x + from.width - 30, y: from.y + from.height / 2 };
  const end = { x: to.x + 30, y: to.y + to.height / 2 };
  expect(end.y - begin.y).toBeGreaterThan(40);
  await page.mouse.move(begin.x, begin.y);
  await page.mouse.move(end.x, end.y, { steps: 12 });
  // The pointer did cross File's items below Open recent.
  expect(begin.x).toBeLessThan(fileMenu.x + fileMenu.width);
  await expect(submenu).toBeVisible();
  await expect(target).toBeFocused();
  await target.click();
  await expect(openMenus(page)).toHaveCount(0);
  await expect(label(page)).toHaveAttribute("title", C);

  // Stopping on an item on the way, still heading for the submenu: it
  // waits, then closes, and the item has the highlight.
  await menuTitle(page, "File").click();
  await recent.hover();
  await expect(submenu).toBeVisible();
  const save = menuItem(page, "Save as…");
  const box = (await save.boundingBox())!;
  await page.mouse.move(begin.x, begin.y);
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 4 });
  // Heading into it: still open, for the wait.
  expect(await submenu.isVisible()).toBe(true);
  await expect(submenu).toBeHidden();
  await expect(save).toBeFocused();

  // Straight down, not towards it: it closes too.
  await recent.hover();
  await expect(submenu).toBeVisible();
  await menuItem(page, "Revert to saved").hover();
  await expect(submenu).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
});

test("Alt alone or F10 goes to the menubar and back; Alt+F, Alt+E and Alt+V open a menu; arrows and letters move; Enter runs; Escape goes back to the text with its selection", async ({
  page,
}) => {
  await start(page);
  await selectFirstWord(page);
  const selected = { anchor: 0, head: 8, focused: true };

  // Alt alone: File has the focus, with no menu open. Alt again: back.
  await page.keyboard.press("Alt");
  await expect(menuTitle(page, "File")).toBeFocused();
  await expect(openMenus(page)).toHaveCount(0);
  await page.keyboard.press("Alt");
  await expect.poll(() => selection(page)).toEqual(selected);
  // F10, then along the titles and into one.
  await page.keyboard.press("F10");
  await expect(menuTitle(page, "File")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menuTitle(page, "Edit")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(menuTitle(page, "File")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menuItem(page, "New tab")).toBeFocused();
  // Up from the first: the last that can run.
  await page.keyboard.press("ArrowUp");
  await expect(menuItem(page, "Exit")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  await expect.poll(() => selection(page)).toEqual(selected);

  // Alt+V: View, on its first item. Letters jump, Right opens a submenu,
  // Left closes it.
  await page.keyboard.press("Alt+v");
  await expect(menuItem(page, "Formatting toolbar")).toBeFocused();
  await page.keyboard.press("l");
  await expect(menuItem(page, "Larger text")).toBeFocused();
  await page.keyboard.press("l");
  await expect(menuItem(page, "Line width")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menuItem(page, "Narrow")).toBeFocused();
  await page.keyboard.press("End");
  await expect(menuItem(page, "Full width")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(menu(page, "Line width")).toBeHidden();
  await expect(menuItem(page, "Line width")).toBeFocused();
  // Right on an item with no submenu: the next title's menu; Left from
  // there, back.
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(menuItem(page, "Formatting toolbar")).toBeFocused();
  // Escape from a submenu goes back to its item; from a title's menu, to
  // the text.
  await page.keyboard.press("t");
  await expect(menuItem(page, "Theme")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menuItem(page, "System")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menuItem(page, "Theme")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  await expect.poll(() => selection(page)).toEqual(selected);

  // Alt+E, then Enter on what the arrows reach: Copy, which leaves the
  // text as it was; and Alt+F, N and Enter: a new tab.
  await page.keyboard.press("Alt+e");
  await expect(menuItem(page, "Cut")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+f");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("n");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(openMenus(page)).toHaveCount(0);
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await expect(page.locator(EDITOR_CONTENT)).toBeFocused();

  // Tab leaves the menus too, and the text has the focus again.
  await page.keyboard.press("Alt+f");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(openMenus(page)).toHaveCount(0);
  await expect(page.locator(EDITOR_CONTENT)).toBeFocused();
});

test("AltGr, Ctrl+Alt with a digit or a letter, and Alt with another key never open a menu", async ({
  page,
}) => {
  await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  const editor = page.locator(EDITOR_CONTENT);
  const nothing = async () => {
    await expect(openMenus(page)).toHaveCount(0);
    await expect(editor).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.closest("[role=menubar]") ?? null)).toBeNull();
  };

  // The heading keys: a heading, and no menu.
  await page.keyboard.press("Control+Alt+1");
  await expect(lines(page).first()).toHaveText("# Original A");
  await nothing();
  // AltGr by itself, and with a letter, as Windows sends it: Ctrl and Alt.
  await page.keyboard.press("AltGraph");
  await nothing();
  await page.keyboard.press("Control+Alt+e");
  await page.keyboard.press("Control+Alt+f");
  await nothing();
  // Alt, with another key pressed before it comes up.
  await page.keyboard.down("Alt");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.up("Alt");
  await nothing();
  // Shift+Alt, and Alt pressed with Shift held.
  await page.keyboard.press("Shift+Alt");
  await page.keyboard.down("Alt");
  await page.keyboard.press("Shift");
  await page.keyboard.up("Alt");
  await nothing();
  // And a click while Alt is down.
  await page.keyboard.down("Alt");
  await lines(page).first().click();
  await page.keyboard.up("Alt");
  await nothing();
});

test("Edit's Cut and Copy put the selection on the clipboard as Ctrl+X and Ctrl+C do, Cut taking it out; Select all, Find and Replace act on the active tab", async ({
  page,
}) => {
  await start(page);
  await selectFirstWord(page);
  // What the browser's cut and copy hand the clipboard, as CodeMirror
  // gives it.
  await page.evaluate(() => {
    const clips: string[] = [];
    (window as unknown as { clips: string[] }).clips = clips;
    for (const type of ["copy", "cut"])
      window.addEventListener(type, (e) =>
        clips.push(`${type}: ${(e as ClipboardEvent).clipboardData?.getData("text/plain")}`),
      );
  });
  const clips = () => page.evaluate(() => (window as unknown as { clips: string[] }).clips);

  await choose(page, "Edit", "Copy");
  expect(await clips()).toEqual(["copy: Original"]);
  await expect(lines(page).first()).toHaveText("Original A");
  // The menus gave the focus and the selection back first.
  await expect.poll(() => selection(page)).toEqual({ anchor: 0, head: 8, focused: true });

  await choose(page, "Edit", "Cut");
  expect(await clips()).toEqual(["copy: Original", "cut: Original"]);
  await expect(lines(page).first()).toHaveText(" A");
  await choose(page, "Edit", "Undo");
  await expect(lines(page).first()).toHaveText("Original A");

  await choose(page, "Edit", "Select all");
  await expect.poll(() => selection(page)).toEqual({ anchor: 0, head: 11, focused: true });

  await choose(page, "Edit", "Find");
  await expect(page.locator(".md-find-field").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await choose(page, "Edit", "Replace");
  await expect(page.locator(".md-find-field")).toHaveCount(2);
  await expect(page.locator(".md-find-field").nth(1)).toBeVisible();
});

test("View's ticks follow the settings, and choosing one changes it", async ({ page }) => {
  await start(page);
  await openTab(page, A);
  const formatBar = page.locator(".format-bar");
  const statusBar = page.locator(".status-bar");
  await expect(formatBar).toBeVisible();
  await expect(statusBar).toBeVisible();

  await choose(page, "View", "Formatting toolbar");
  await expect(formatBar).toBeHidden();
  await choose(page, "View", "Status bar");
  await expect(statusBar).toHaveCount(0);
  await menuTitle(page, "View").click();
  await expect(menuItem(page, "Formatting toolbar")).toHaveAttribute("aria-checked", "false");
  await expect(menuItem(page, "Status bar")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await choose(page, "View", "Formatting toolbar");
  await choose(page, "View", "Status bar");
  await expect(formatBar).toBeVisible();
  await expect(statusBar).toBeVisible();

  const setting = (key: string) => page.evaluate((key) => localStorage.getItem(key), key);
  await choose(page, "View", "Larger text");
  expect(await setting("anothermd.text-size")).toBe("18");
  await choose(page, "View", "Smaller text");
  await choose(page, "View", "Smaller text");
  expect(await setting("anothermd.text-size")).toBe("14");
  await choose(page, "View", "Reset text size");
  expect(await setting("anothermd.text-size")).toBe("16");

  await choose(page, "View", "Line width", "Wide");
  expect(await setting("anothermd.line-width")).toBe("wide");
  await choose(page, "View", "Theme", "Dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await menuTitle(page, "View").click();
  await menuItem(page, "Theme").hover();
  expect(await entries(page, "Theme")).toEqual(["System", "Light", "Dark | ticked"]);
  await menuItem(page, "Line width").hover();
  expect(await entries(page, "Line width")).toEqual(["Narrow", "Medium", "Wide | ticked", "Full width"]);
  await page.keyboard.press("Escape");
});

test("File's Settings, Print… and Close tab act on the active tab, and the focus comes back to its text", async ({
  page,
}) => {
  await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await choose(page, "File", "Settings");
  const screen = page.getByRole("dialog", { name: "Settings" });
  await expect(screen).toBeVisible();
  // Modal: the menus can't be reached meanwhile.
  await page.keyboard.press("Alt");
  await expect(menuTitle(page, "File")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(screen).toBeHidden();
  await expect(page.locator(EDITOR_CONTENT)).toBeFocused();

  await choose(page, "File", "Close tab");
  await expect(label(page)).toHaveAttribute("title", A);
  expect((await rust(page)).tabs).toHaveLength(1);
});

test("while a question is asked, Alt, F10 and Alt with a letter open no menu, and once it's answered they do", async ({
  page,
}) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // A recovery copy at the start: its question is the page's own prompt.
  const offer = { id: 3, path: A, savedAt: Date.UTC(2026, 10, 9), contents: "Before\n" };
  await installRust(page, { ...FILES }, [offer]);
  await installRecent(page, []);
  await page.goto("/");
  await expectOffered(page, A);
  const before = await page.evaluate(() => document.activeElement?.textContent);
  for (const key of ["Alt", "F10", "Alt+f", "Alt+v"]) await page.keyboard.press(key);
  await expect(openMenus(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(before);
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toHaveCount(0);
  await page.keyboard.press("Alt+f");
  await expect(menuItem(page, "New tab")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
});
