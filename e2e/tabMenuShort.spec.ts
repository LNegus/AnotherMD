import { expect, type Page, test } from "@playwright/test";
import { A, B, C, expectTabs, openTab, start, tab, typeAtEnd } from "./appTabs.ts";
import { focusedItem, menuEntries, openTabMenu, tabMenu } from "./tabMenu.ts";

// The tab menu (src/TabMenu.tsx) in a window shorter than it, as a window
// resized that short is, in the real App on the model of the Rust commands
// (e2e/rust.ts). The menu is never taller than the window, its items
// scroll, and every item can be reached: by the keys, which bring the item
// they move the focus to into view, and by the pointer, an item under it
// taking the focus and coming into view, and the wheel scrolling the items
// and leaving the menu open. On Windows, where Reveal in File Explorer is
// in it, so that it is at its tallest. e2e/tabMenu.spec.ts has where it
// opens in a window that holds it.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const HEIGHT = 200;

/** A's menu, with A's text changed and B saved: every item, none disabled. */
const ALL = [
  "Close",
  "Close others",
  "Close to the right",
  "Close saved",
  "Close all",
  "|",
  "Copy path",
  "Copy file name",
  "Reveal in File Explorer",
  "|",
  "Revert to saved",
  "Reopen closed tab",
];

/** Its items, in order. */
const ITEMS = ALL.filter((entry) => entry !== "|");

/** Before the page's code runs: this is Windows. */
const onWindows = () => Object.defineProperty(navigator, "platform", { get: () => "Win32" });

/**
 * A window 1000 by 200, on Windows, with A's tab, its text changed, then
 * B's, and C's closed, for Reopen closed tab to bring back; A active.
 */
async function startShort(page: Page) {
  await page.setViewportSize({ width: 1000, height: HEIGHT });
  errors = await start(page, { init: onWindows });
  await openTab(page, A);
  await openTab(page, B);
  await openTab(page, C);
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await tab(page, "A.md").click();
  await typeAtEnd(page, " changed");
  await expectTabs(page, ["[A.md •]", "B.md"]);
}

interface Box {
  readonly top: number;
  readonly bottom: number;
}

/** The menu as drawn, and its item `name`. */
interface Drawn {
  /** The menu's box. */
  readonly menu: Box;
  /** Each box in it that scrolls, the menu too if it does. */
  readonly scrollers: { scrollTop: number; scrollHeight: number; clientHeight: number }[];
  /** The item's box, and its middle across. */
  readonly item: Box & { readonly x: number };
  /**
   * The part of the window the item can be seen in: inside every box
   * around it, up to the menu, that clips what it holds, and inside the
   * window.
   */
  readonly seen: Box;
}

function drawn(page: Page, name: string): Promise<Drawn> {
  return tabMenu(page).evaluate((menu, name) => {
    const scrollers = [menu, ...menu.querySelectorAll("*")]
      .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY))
      .map(({ scrollTop, scrollHeight, clientHeight }) => ({
        scrollTop,
        scrollHeight,
        clientHeight,
      }));
    const item = [...menu.querySelectorAll('[role="menuitem"]')].find(
      (element) => element.querySelector(".menu-label")?.textContent === name,
    );
    if (!item) throw new Error(`no item ${name}`);
    let top = 0;
    let bottom = document.documentElement.clientHeight;
    for (let around = item.parentElement; around; around = around.parentElement) {
      if (getComputedStyle(around).overflowY !== "visible") {
        // What it clips to: its box inside its border, less a scrollbar.
        const box = around.getBoundingClientRect();
        top = Math.max(top, box.top + around.clientTop);
        bottom = Math.min(bottom, box.top + around.clientTop + around.clientHeight);
      }
      if (around === menu) break;
    }
    const box = item.getBoundingClientRect();
    const own = menu.getBoundingClientRect();
    return {
      menu: { top: own.top, bottom: own.bottom },
      scrollers,
      item: { top: box.top, bottom: box.bottom, x: box.left + box.width / 2 },
      seen: { top, bottom },
    };
  }, name);
}

/** Whether `item` is whole in `seen`. */
const whole = ({ item, seen }: Drawn) =>
  item.top >= seen.top - 0.5 && item.bottom <= seen.bottom + 0.5;

/** `name` has the focus, and shows whole. */
async function expectFocusedAndWhole(page: Page, name: string) {
  expect(await focusedItem(page)).toBe(name);
  await expect.poll(async () => whole(await drawn(page, name)), name).toBe(true);
}

/** How far the menu's items are scrolled. */
const scrolled = async (page: Page) => (await drawn(page, ITEMS[0])).scrollers[0].scrollTop;

test("in a window shorter than the menu, the menu fits in the window and scrolls, and the keys bring each item they move to into view", async ({
  page,
  browserName,
}) => {
  await startShort(page);
  await openTabMenu(page, "A.md");
  expect(await menuEntries(page)).toEqual(ALL);

  // Whole in the window, with one box that scrolls, which the window cuts:
  // the last item is below its foot.
  const first = await drawn(page, "Close");
  expect(first.menu.top).toBeGreaterThanOrEqual(0);
  expect(first.menu.bottom).toBeLessThanOrEqual(HEIGHT);
  expect(first.scrollers).toHaveLength(1);
  const [scroller] = first.scrollers;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  expect(scroller.scrollTop).toBe(0);
  expect(whole(await drawn(page, "Reopen closed tab"))).toBe(false);

  // It covers the title row, which on Windows is the window's caption, so
  // it is the page's there, as the row's own menus are: a click on an item
  // reaches it. `app-region` is Chromium's, as WebView2's is.
  const row = await page.locator(".title-row").boundingBox();
  expect(row && first.menu.top < row.y + row.height).toBe(true);
  if (browserName === "chromium")
    expect(
      await tabMenu(page).evaluate((menu) => getComputedStyle(menu).getPropertyValue("app-region")),
    ).toBe("no-drag");

  // The first item has the focus as it opens. Down through every item,
  // and round to the first again.
  await expectFocusedAndWhole(page, "Close");
  for (const name of [...ITEMS.slice(1), ITEMS[0]]) {
    await page.keyboard.press("ArrowDown");
    await expectFocusedAndWhole(page, name);
  }
  expect(await scrolled(page)).toBe(0);

  // End, Home, and End again.
  await page.keyboard.press("End");
  await expectFocusedAndWhole(page, "Reopen closed tab");
  expect(await scrolled(page)).toBeGreaterThan(0);
  await page.keyboard.press("Home");
  await expectFocusedAndWhole(page, "Close");
  expect(await scrolled(page)).toBe(0);
  await page.keyboard.press("End");
  await expectFocusedAndWhole(page, "Reopen closed tab");

  // Up through every item, and round from the first to the last.
  for (const name of [...ITEMS.slice(0, -1).reverse(), ITEMS.at(-1)!]) {
    await page.keyboard.press("ArrowUp");
    await expectFocusedAndWhole(page, name);
  }

  // Nothing ran.
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md •]", "B.md"]);
});

test("in a window shorter than the menu, an item under the pointer comes into view, the wheel scrolls the menu and leaves it open, and a click on its last item runs it", async ({
  page,
}) => {
  await startShort(page);
  await openTabMenu(page, "A.md");

  // The first item the window's foot cuts: the pointer on the part of it
  // that shows gives it the focus, and it comes into view whole.
  let cut: { name: string; drawn: Drawn } | undefined;
  for (const name of ITEMS) {
    const at = await drawn(page, name);
    if (!whole(at)) {
      cut = { name, drawn: at };
      break;
    }
  }
  if (!cut) throw new Error("no item is cut");
  const { item, seen } = cut.drawn;
  expect(item.top).toBeLessThan(seen.bottom - 4);
  await page.mouse.move(item.x, (item.top + seen.bottom) / 2);
  await expectFocusedAndWhole(page, cut.name);
  expect(await scrolled(page)).toBeGreaterThan(0);

  // The wheel, over the menu, scrolls it to its end: Reopen closed tab
  // shows whole, and the menu stays open.
  const box = await tabMenu(page).boundingBox();
  if (!box) throw new Error("not drawn");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  expect(whole(await drawn(page, "Reopen closed tab"))).toBe(false);
  const before = await scrolled(page);
  await page.mouse.wheel(0, 400);
  await expect.poll(async () => whole(await drawn(page, "Reopen closed tab"))).toBe(true);
  expect(await scrolled(page)).toBeGreaterThan(before);
  await expect(tabMenu(page)).toHaveCount(1);

  // A click where it shows, from the pointer alone, runs it: C is back.
  const last = await drawn(page, "Reopen closed tab");
  await page.mouse.click(last.item.x, (last.item.top + last.item.bottom) / 2);
  await expect(tabMenu(page)).toHaveCount(0);
  await expectTabs(page, ["A.md •", "B.md", "[C.md]"]);
});
