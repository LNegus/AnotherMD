import { expect, type Locator, type Page } from "@playwright/test";
import { expectTabs, openTab, start, tab } from "./appTabs.ts";
import { rust } from "./rust.ts";

// Shared by the tab bar's specs (e2e/tabBar*.spec.ts and
// e2e/tabShortcuts.spec.ts): five files to open, dragging a tab with the
// mouse, and what Rust was last told of the tabs.

export const D = "/fake/D.md";
export const E = "/fake/E.md";
export const FIVE = {
  "/fake/A.md": "Original A\n",
  "/fake/B.md": "Original B\n",
  "/fake/C.md": "Original C\n",
  [D]: "Original D\n",
  [E]: "Original E\n",
};

/**
 * Start the App with A to E open in that order, as documents 1 to 5, E
 * active, and Rust keeping the session (as it does once the last one has
 * been restored). Resolves to the list the page's errors are collected in.
 */
export async function startWithFive(
  page: Page,
  init?: (() => void) | (() => void)[],
) {
  const errors = await start(page, { files: FIVE, init });
  await page.evaluate(() => (window.rustModel.restored = true));
  for (const path of Object.keys(FIVE)) await openTab(page, path);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  return errors;
}

/** The whole of `name`'s tab: its name, its folder and its close button. */
export const tabBox = (page: Page, name: string): Locator =>
  page.locator(".tab").filter({ has: tab(page, name) });

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error("the tab isn't drawn");
  return found;
}

/**
 * Press `name`'s tab and drag it until it would take `target`'s place,
 * coming from the side it is on: its near edge just past the middle of
 * `target`. The mouse button is still down when this resolves.
 */
export async function dragOver(page: Page, name: string, target: string) {
  const from = await box(tabBox(page, name));
  const to = await box(tabBox(page, target));
  const y = from.y + from.height / 2;
  const x = from.x + 12;
  // The dragged tab's left edge lands just inside `target`'s, or its right
  // edge just inside `target`'s right.
  const dx =
    to.x < from.x
      ? to.x + 2 - from.x
      : to.x + to.width - 2 - (from.x + from.width);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + Math.sign(dx) * 8, y);
  await page.mouse.move(x + dx, y, { steps: 6 });
}

/** Drag `name`'s tab to `target`'s place, and let go. */
export async function dragTo(page: Page, name: string, target: string) {
  await dragOver(page, name, target);
  await page.mouse.up();
}

/** The tabs Rust was last told of, the active one, and the session's files. */
export async function told(page: Page) {
  const model = await rust(page);
  return {
    tabs: model.tabs,
    active: model.active,
    session: model.session?.tabs.map(({ path }) => path) ?? null,
  };
}

/** Rust has heard of the tabs `ids`, in that order, with `active` active. */
export async function expectTold(page: Page, ids: number[], active: number) {
  await expect
    .poll(async () => {
      const { tabs, active } = await told(page);
      return { tabs, active };
    })
    .toEqual({ tabs: ids, active });
}
