import { expect, type Locator, type Page } from "@playwright/test";

// Shared by the specs that use the window's menus (src/MenuBar.tsx and
// src/AppMenus.tsx): File, Edit and View in the title row, in the real App
// on the model of the Rust commands (e2e/rust.ts).

/** The menubar. */
export const menubar = (page: Page) => page.getByRole("menubar");

/** A title in the menubar: File, Edit or View. */
export const menuTitle = (page: Page, name: string) =>
  menubar(page).getByRole("menuitem", { name, exact: true });

/** An open menu's item named `name`, of any kind: plain, a tick or a choice. */
export const menuItem = (page: Page, name: string | RegExp): Locator => {
  const exact = typeof name === "string";
  return page
    .getByRole("menuitem", { name, exact })
    .or(page.getByRole("menuitemcheckbox", { name, exact }))
    .or(page.getByRole("menuitemradio", { name, exact }));
};

/** The open menus. */
export const openMenus = (page: Page) => page.getByRole("menu");

/**
 * Choose an item with the mouse: click the title, point at each submenu's
 * item on the way, and click the last. `File`, `Export`, `HTML…`.
 */
export async function choose(page: Page, title: string, ...path: string[]) {
  await menuTitle(page, title).click();
  for (const name of path.slice(0, -1)) await menuItem(page, name).hover();
  await menuItem(page, path[path.length - 1]).click();
  await expect(openMenus(page)).toHaveCount(0);
}

/** The one button the menus fold into in a narrow window (src/MenuBar.tsx). */
export const FOLDED_LABEL_TEXT = "Application menu";
