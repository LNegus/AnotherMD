import { expect, type Locator, type Page } from "@playwright/test";
import { tab } from "./appTabs.ts";

// Shared by the tab menu's specs (e2e/tabMenu*.spec.ts): the menu a
// right-click on a tab opens (src/TabMenu.tsx), in the real App on the
// model of the Rust commands (e2e/rust.ts).

declare global {
  interface Window {
    /** Each contextmenu event that reached the window: its default prevented? */
    contextMenus: boolean[];
  }
}

/** For `start()`'s `init`: note each contextmenu event that reaches the window. */
export function noteContextMenus() {
  window.contextMenus = [];
  // Last on the way up, so it sees what the App did with the event.
  window.addEventListener("contextmenu", (e) => window.contextMenus.push(e.defaultPrevented));
}

/** The contextmenu events noted, each with whether its default was prevented. */
export const contextMenus = (page: Page) => page.evaluate(() => window.contextMenus);

/** The tab menu, while it is open. */
export const tabMenu = (page: Page): Locator => page.locator(".tab-menu");

/** Its item called `name`. */
export const tabMenuItem = (page: Page, name: string): Locator =>
  tabMenu(page).getByRole("menuitem", { name, exact: true });

/** The menu's items, in order, as text: `*` after a disabled one, `|` for a separator. */
export function menuEntries(page: Page): Promise<string[]> {
  return tabMenu(page)
    .locator('[role="menuitem"], [role="separator"]')
    .evaluateAll((entries) =>
      entries.map((entry) =>
        entry.getAttribute("role") === "separator"
          ? "|"
          : `${entry.querySelector(".menu-label")?.textContent ?? ""}${
              entry.getAttribute("aria-disabled") === "true" ? "*" : ""
            }`,
      ),
    );
}

/** The name of the item with the focus, or null if none has it. */
export const focusedItem = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    return focused?.getAttribute("role") === "menuitem"
      ? (focused.querySelector(".menu-label")?.textContent ?? null)
      : null;
  });

/** Right-click `name`'s tab, and wait for its menu. */
export async function openTabMenu(page: Page, name: string) {
  await tab(page, name).click({ button: "right" });
  await expect(tabMenu(page)).toBeVisible();
  await expect(tabMenu(page)).toHaveAttribute("aria-label", `Tab: ${name}`);
}

/** Right-click `name`'s tab and click its menu's item `item`. */
export async function pick(page: Page, name: string, item: string) {
  await openTabMenu(page, name);
  await tabMenuItem(page, item).click();
  await expect(tabMenu(page)).toHaveCount(0);
}

/** Each `close_document` Rust was sent, by its document's id, in order. */
export const closedIds = (page: Page) =>
  page.evaluate(() => window.rustModel.closes.map(({ openId }) => openId));
