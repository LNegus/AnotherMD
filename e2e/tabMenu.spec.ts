import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  B,
  closeButton,
  expectTabs,
  label,
  lines,
  marker,
  newTab,
  openTab,
  start,
  status,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import { choose, menuTitle, openMenus } from "./menus.ts";
import { startWithFive, tabBox } from "./tabBar.ts";
import {
  contextMenus,
  focusedItem,
  menuEntries,
  noteContextMenus,
  openTabMenu,
  pick,
  tabMenu,
  tabMenuItem,
} from "./tabMenu.ts";

// The tab menu (src/TabMenu.tsx) in the real App, on the model of the Rust
// commands (e2e/rust.ts): what opens it and where, its items and which are
// disabled, its keys, where the focus goes, what closes it, and its look.
// e2e/tabMenuCloses.spec.ts has its closes.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Every item, in order, with nothing disabled but Revert to saved. */
const ALL_BUT_REVERT = [
  "Close",
  "Close others",
  "Close to the right",
  "Close saved",
  "Close all",
  "|",
  "Copy path",
  "Copy file name",
  "|",
  "Revert to saved*",
  "Reopen closed tab",
];

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not drawn");
  return box;
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1.5);

/**
 * Make the window `size`, and wait until the page has heard of it: a
 * webview sends `resize` when it next draws, which would close a menu
 * opened just after.
 */
async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** The element with the focus: a tab's name, a menu item's, or what it is. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element?.getAttribute("role") === "tab")
      return `tab ${element.querySelector(".tab-name")?.textContent}`;
    if (element?.closest(".editors")) return "editor";
    return element?.tagName.toLowerCase() ?? null;
  });

test("a right-click on a tab that isn't the active one opens its menu at the pointer, and changes nothing until an item is picked", async ({
  page,
}) => {
  errors = await startWithFive(page, noteContextMenus);
  await typeAtEnd(page, "!");
  const before = await activeTab(page);
  expect(before.focused).toBe(true);

  const box = await boxOf(tabBox(page, "B.md"));
  const x = Math.round(box.x + 40);
  const y = Math.round(box.y + box.height / 2);
  await page.mouse.click(x, y, { button: "right" });
  await expect(tabMenu(page)).toBeVisible();
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: B.md");
  await expect(tabMenu(page)).toHaveAttribute("role", "menu");
  const menu = await boxOf(tabMenu(page));
  near(menu.x, x);
  near(menu.y, y);
  expect(await menuEntries(page)).toEqual(ALL_BUT_REVERT);
  // Reopen closed tab shows its key, and names it for assistive technology.
  await expect(tabMenuItem(page, "Reopen closed tab").locator(".menu-keys")).toHaveText(
    "Ctrl+Shift+T",
  );
  await expect(tabMenuItem(page, "Reopen closed tab")).toHaveAttribute(
    "aria-keyshortcuts",
    "Control+Shift+T",
  );
  await expect(tabMenu(page).locator(".menu-keys")).toHaveCount(1);
  expect(await focusedItem(page)).toBe("Close");

  // Nothing shown, dragged or closed, and the webview's own menu stayed shut.
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
  await expect(page.locator('.tab[data-dragged="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.rustModel.closes)).toEqual([]);
  expect(await contextMenus(page)).toEqual([true]);

  // Escape: closed, and the text has the focus again, as it was.
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  expect(await activeTab(page)).toEqual(before);
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original E!?");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
});

test("the webview's own menu never opens on a tab, its close button or the menu, and a right-click on the strip's other buttons is left as it was", async ({
  page,
}) => {
  errors = await startWithFive(page, noteContextMenus);
  // On the close button: the menu of its tab, which stays open.
  await closeButton(page, "C.md").click({ button: "right" });
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: C.md");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  // On the menu itself: nothing.
  await tabMenuItem(page, "Close others").click({ button: "right" });
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: C.md");
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  expect(await contextMenus(page)).toEqual([true, true]);

  // New tab, Settings and the strip's empty part: as before, the
  // webview's.
  await page.getByRole("button", { name: "New tab" }).click({ button: "right" });
  await page.getByRole("button", { name: "Settings", exact: true }).click({ button: "right" });
  await page.locator(".strip-space").click({ button: "right" });
  await expect(tabMenu(page)).toHaveCount(0);
  expect(await contextMenus(page)).toEqual([true, true, false, false, false]);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
});

test("Shift+F10 and the Menu key on a focused tab open its menu below the tab, the keys move and pick, and Escape and Tab give the focus back to the tab", async ({
  page,
}) => {
  errors = await startWithFive(page, noteContextMenus);
  await tab(page, "E.md").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "D.md")).toBeFocused();

  await page.keyboard.press("Shift+F10");
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: D.md");
  const below = await boxOf(tabBox(page, "D.md"));
  const menu = await boxOf(tabMenu(page));
  near(menu.x, below.x);
  near(menu.y, below.y + below.height);
  // The first item, then through the enabled ones, round the ends, past
  // Revert to saved, which is disabled.
  expect(await focusedItem(page)).toBe("Close");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Close others");
  await page.keyboard.press("End");
  expect(await focusedItem(page)).toBe("Reopen closed tab");
  await page.keyboard.press("ArrowUp");
  expect(await focusedItem(page)).toBe("Copy file name");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Reopen closed tab");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Close");
  await page.keyboard.press("ArrowUp");
  expect(await focusedItem(page)).toBe("Reopen closed tab");
  await page.keyboard.press("Home");
  expect(await focusedItem(page)).toBe("Close");

  // Escape, and Tab: closed, with the focus on the tab, and nothing changed.
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  await expect(tab(page, "D.md")).toBeFocused();
  await page.keyboard.press("ContextMenu");
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: D.md");
  expect(await focusedItem(page)).toBe("Close");
  await page.keyboard.press("Tab");
  await expect(tabMenu(page)).toHaveCount(0);
  await expect(tab(page, "D.md")).toBeFocused();
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);

  // Enter picks: Close to the right closes E, the active tab, and D, the
  // tab the menu was for, is active.
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Close to the right");
  await page.keyboard.press("Enter");
  await expect(tabMenu(page)).toHaveCount(0);
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]"]);

  // Space picks too: Close, on C, from the keys, which isn't active.
  await tab(page, "D.md").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "C.md")).toBeFocused();
  await page.keyboard.press("ContextMenu");
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: C.md");
  await page.keyboard.press("Space");
  await expect(tabMenu(page)).toHaveCount(0);
  await expectTabs(page, ["A.md", "B.md", "[D.md]"]);
  // The focus, which was on the tab that closed, goes to the text.
  await expect.poll(() => focused(page)).toBe("editor");
  expect(await page.evaluate(() => window.rustModel.closes.map(({ openId }) => openId))).toEqual([
    5, 3,
  ]);

  // In the text, off a table, neither key opens a menu.
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("ContextMenu");
  await page.waitForTimeout(100);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Whatever contextmenu events the keys made on a tab, the webview's own
  // menu stayed shut there.
  const noted = await contextMenus(page);
  expect(noted.slice(0, -2).every(Boolean)).toBe(true);
});

test("the disabled items: Close others with one tab, Close to the right on the last, Close saved while every tab has unsaved changes, and Revert to saved unless the tab has a file and unsaved changes", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTabMenu(page, "A.md");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others*",
    "Close to the right*",
    "Close saved*",
    "Close all",
    "|",
    "Copy path",
    "Copy file name",
    "|",
    "Revert to saved",
    "Reopen closed tab",
  ]);
  // A disabled item does nothing, and the menu stays open.
  await tabMenuItem(page, "Close saved").click({ force: true });
  await expect(tabMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");

  // An untitled tab, with unsaved changes, last.
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await openTabMenu(page, "Untitled");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right*",
    "Close saved*",
    "Close all",
    "|",
    "Copy path*",
    "Copy file name*",
    "|",
    "Revert to saved*",
    "Reopen closed tab",
  ]);
  await page.keyboard.press("Escape");
  // An untitled tab with nothing in it: Revert to saved is still disabled,
  // and Close saved can run.
  await newTab(page);
  await openTabMenu(page, "Untitled 2");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right*",
    "Close saved",
    "Close all",
    "|",
    "Copy path*",
    "Copy file name*",
    "|",
    "Revert to saved*",
    "Reopen closed tab",
  ]);
  await page.keyboard.press("Escape");
  // A file's tab with nothing unsaved, not the last.
  await openTab(page, B);
  await tab(page, "A.md").click();
  await openTabMenu(page, "B.md");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right*",
    "Close saved",
    "Close all",
    "|",
    "Copy path",
    "Copy file name",
    "|",
    "Revert to saved*",
    "Reopen closed tab",
  ]);
  await page.keyboard.press("Escape");
  await openTabMenu(page, "A.md");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right",
    "Close saved",
    "Close all",
    "|",
    "Copy path",
    "Copy file name",
    "|",
    "Revert to saved",
    "Reopen closed tab",
  ]);
  await page.keyboard.press("Escape");
  await expectTabs(page, ["[A.md •]", "Untitled •", "Untitled 2", "B.md"]);
});

test("Revert to saved, on a tab that isn't the active one, shows it and reverts it as File's does, and Undo brings the text back", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await pick(page, "A.md", "Revert to saved");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(
    "Reverted to the file on disk. Undo brings the unsaved changes back.",
  );
  await expect(marker(page)).toHaveCount(0);
  // Its text has the focus, so Ctrl+Z acts on it straight away.
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A!");
  await expectTabs(page, ["[A.md •]", "B.md"]);
  expect(await page.evaluate(() => window.rustModel.files)).toEqual({
    [A]: "Original A\n",
    [B]: "Original B\n",
    "/fake/C.md": "Original C\n",
  });
});

test("a press elsewhere, the window losing the focus, a scroll of the tab bar, a resize, and a tab opened, closed or moved close the menu", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await page.evaluate(() => (window.rustModel.files["/fake/F.md"] = "Original F\n"));
  const open = (name: string) => openTabMenu(page, name);

  // A press in the text: closed, and the press goes on there.
  await open("B.md");
  await lines(page).first().click();
  await expect(tabMenu(page)).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("editor");

  // The window losing the focus: closed, the focus given back for when it
  // comes back.
  await open("B.md");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(tabMenu(page)).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("editor");

  // A tab opened, by a second launch handing the app a file.
  await open("D.md");
  expect(await page.evaluate(() => window.rustModel.pass("/fake/F.md"))).toBe("told");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "E.md", "[F.md]"]);
  await expect(tabMenu(page)).toHaveCount(0);

  // A tab closed, and one moved: the app's keys, from the menu.
  await open("D.md");
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expect(tabMenu(page)).toHaveCount(0);
  await open("D.md");
  await page.keyboard.press("Control+Shift+PageUp");
  await expectTabs(page, ["A.md", "B.md", "C.md", "[E.md]", "D.md"]);
  await expect(tabMenu(page)).toHaveCount(0);

  // A right-click on another tab: its menu, in place of the first.
  await open("D.md");
  await open("E.md");
  await expect(tabMenu(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("editor");
  await expectTabs(page, ["A.md", "B.md", "C.md", "[E.md]", "D.md"]);

  // A scroll of the tab bar, too narrow for its tabs, and scrolled to its
  // end, past E, the active tab: C shows whole.
  await resize(page, { width: 700, height: 600 });
  await open("C.md");
  await page.locator(".tab-bar").evaluate((bar) => (bar.scrollLeft -= 60));
  await expect(tabMenu(page)).toHaveCount(0);

  // A resize.
  await open("C.md");
  await page.setViewportSize({ width: 760, height: 600 });
  await expect(tabMenu(page)).toHaveCount(0);
  await resize(page, { width: 760, height: 600 });

  await expectTabs(page, ["A.md", "B.md", "C.md", "[E.md]", "D.md"]);
});

test("the menu has the File menu's look, in both themes", async ({ page }) => {
  errors = await startWithFive(page);
  /** The menu's card, its items and its separator, as drawn. */
  const look = (menu: Locator) =>
    menu.evaluate((element) => {
      const style = (e: Element) => getComputedStyle(e);
      const card = style(element);
      const item = element.querySelector(".menu-item")!;
      const separator = element.querySelector(".menu-separator")!;
      const disabled = element.querySelector('.menu-item[aria-disabled="true"]');
      return {
        background: card.backgroundColor,
        border: card.borderTopColor,
        radius: card.borderTopLeftRadius,
        color: card.color,
        font: `${card.fontSize} ${card.fontFamily}`,
        padding: card.paddingTop,
        before: getComputedStyle(element, "::before").boxShadow,
        height: item.getBoundingClientRect().height,
        itemPadding: style(item).paddingLeft,
        focus: {
          background: style(element.querySelector(".menu-item:focus") ?? item).backgroundColor,
          color: style(element.querySelector(".menu-item:focus") ?? item).color,
        },
        separator: style(separator).borderTopColor,
        faded: disabled ? style(disabled).opacity : null,
      };
    });
  for (const theme of ["Light", "Dark"]) {
    await choose(page, "View", "Theme", theme);
    // File, with the focus on its first item, and Revert to saved faded.
    await menuTitle(page, "File").focus();
    await page.keyboard.press("Enter");
    await expect(openMenus(page)).toHaveCount(1);
    const file = await look(openMenus(page).first());
    await page.keyboard.press("Escape");
    await openTabMenu(page, "B.md");
    const menu = await look(tabMenu(page));
    await page.keyboard.press("Escape");
    expect(menu, theme).toEqual(file);
    expect(menu.faded, theme).toBe("0.45");
  }
});

test("at a window edge the menu opens to the pointer's left, or as near the pointer as the window allows, and in a window shorter than it, it is as tall as the window", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // A narrow window, with A active, so the bar shows its start: D runs to
  // near the window's right edge.
  await resize(page, { width: 640, height: 600 });
  await tab(page, "A.md").click();
  const d = await boxOf(tabBox(page, "D.md"));
  const bar = await boxOf(page.locator(".tab-bar"));
  const x = Math.round(Math.min(d.x + d.width, bar.x + bar.width) - 15);
  const y = Math.round(d.y + d.height / 2);
  await page.mouse.click(x, y, { button: "right" });
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: D.md");
  let menu = await boxOf(tabMenu(page));
  expect(x + menu.width).toBeGreaterThan(640);
  expect(x - menu.width).toBeGreaterThan(0);
  near(menu.x + menu.width, x);
  near(menu.y, y);
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);

  // A window too short for it below the pointer, and above: against the
  // window's foot. Just taller than the menu, whatever its items make it.
  const height = Math.ceil(menu.height) + 10;
  await resize(page, { width: 1000, height });
  const a = await boxOf(tabBox(page, "A.md"));
  const ax = Math.round(a.x + 20);
  const ay = Math.round(a.y + a.height / 2);
  await page.mouse.click(ax, ay, { button: "right" });
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: A.md");
  menu = await boxOf(tabMenu(page));
  expect(ay + menu.height).toBeGreaterThan(height);
  expect(ay - menu.height).toBeLessThan(0);
  near(menu.x, ax);
  near(menu.y + menu.height, height);
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);

  // A window shorter than the menu: as tall as the window, from its top,
  // still at the pointer's right. Its items scroll
  // (e2e/tabMenuShort.spec.ts).
  const short = Math.floor(menu.height) - 60;
  await resize(page, { width: 1000, height: short });
  const a2 = await boxOf(tabBox(page, "A.md"));
  const sx = Math.round(a2.x + 20);
  await page.mouse.click(sx, Math.round(a2.y + a2.height / 2), { button: "right" });
  await expect(tabMenu(page)).toHaveAttribute("aria-label", "Tab: A.md");
  menu = await boxOf(tabMenu(page));
  near(menu.x, sx);
  near(menu.y, 0);
  near(menu.height, short);
  await page.keyboard.press("Escape");
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
});
