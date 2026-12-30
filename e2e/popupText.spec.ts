import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { menuTitle, openMenus } from "./menus.ts";
import { outside } from "./outsideTabs.ts";
import { installRust } from "./rust.ts";

// The letters in the window's pop-ups are smoothed as the text column's
// are: in colour, ClearType's way on Windows, where they were seen smoothed
// in grey, in the menus, the Heading list, Settings and the questions, and
// in the tab menu, which shares the menus' look.
//
// Chromium (WebView2, on Windows) draws a pop-up over the editor on a
// compositing layer of its own, as the editor's scroller is one once the
// document is longer than the window (as this one is), and
// smooths text in colour there only where it can tell the text is on an
// opaque background drawn in that layer (src/index.css, `.menu::before`,
// `.prompt` and `.settings-pane`). The check is the one the grey was seen
// by: in a picture of the window, the pixels of each pop-up's letters that
// aren't grey, against the text column's. Letters smoothed in grey have
// none.
//
// Chromium only: WebKit, Tauri's webview on macOS and Linux, composites
// otherwise, and this machine's smoothing in it isn't Windows'. Skipped
// where the text column itself has no coloured edges, as with smoothing
// in grey set for the whole system.

test.skip(({ browserName }) => browserName !== "chromium", "Chromium's compositing, WebView2's");

const PATH = "/Users/me/trips/trip-notes.md";
const TEXT = `# Trip notes

We leave on **Friday morning**. Pack the *light* tent, and check the forecast the night before.

Remember to bring the **spare charger** and the permit.

| Day | Distance | Camp |
|---|---|---|
| Friday | 14 km | Lake hut |
| Saturday | 19 km | Ridge saddle |

${"More notes, enough for the editor to scroll, as Chromium then composites its scroller.\n\n".repeat(30)}`;

/** The boxes of the text `locator`'s elements draw, in the page. */
function textBoxes(locator: Locator) {
  return locator.evaluateAll((roots) => {
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const b of range.getClientRects())
          if (b.width > 0 && b.height > 0)
            boxes.push({
              x: Math.floor(b.left),
              y: Math.floor(b.top),
              w: Math.ceil(b.width) + 1,
              h: Math.ceil(b.height) + 1,
            });
      }
    }
    return boxes;
  });
}

/**
 * Of the pixels in the boxes of `locator`'s text, in a picture of the
 * window, the share whose red, green and blue differ by more than 8 of
 * 255: a letter's edge smoothed in colour. Read in a blank page of its
 * own, `sheet`.
 */
async function colouredShare(page: Page, sheet: Page, locator: Locator) {
  const boxes = await textBoxes(locator);
  expect(boxes.length).toBeGreaterThan(0);
  const shot = await page.screenshot({ animations: "disabled" });
  return sheet.evaluate(
    async ({ src, boxes }) => {
      const image = new Image();
      await new Promise((loaded) => {
        image.onload = loaded;
        image.src = src;
      });
      const canvas = new OffscreenCanvas(image.width, image.height);
      const g = canvas.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(image, 0, 0);
      const data = g.getImageData(0, 0, image.width, image.height).data;
      const seen = new Uint8Array(image.width * image.height);
      let coloured = 0;
      let all = 0;
      for (const { x, y, w, h } of boxes)
        for (let j = Math.max(0, y); j < Math.min(image.height, y + h); j++)
          for (let i = Math.max(0, x); i < Math.min(image.width, x + w); i++) {
            const k = j * image.width + i;
            if (seen[k]) continue;
            seen[k] = 1;
            all++;
            const [r, gr, b] = [data[k * 4], data[k * 4 + 1], data[k * 4 + 2]];
            if (Math.max(r, gr, b) - Math.min(r, gr, b) > 8) coloured++;
          }
      return coloured / all;
    },
    { src: `data:image/png;base64,${shot.toString("base64")}`, boxes },
  );
}

async function start(page: Page, browser: Browser, theme: string) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.setViewportSize({ width: 1100, height: 680 });
  await installRust(page, { [PATH]: TEXT });
  // On Windows, where the grey was seen: the page draws the title bar.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { get: () => "Win32" }),
  );
  await page.addInitScript((theme) => localStorage.setItem("anothermd.theme", theme), theme);
  await page.goto("/");
  await page.waitForFunction(() => window.rustModel.listeners > 0);
  await page.evaluate((path) => window.rustModel.openPicks.push(path), PATH);
  await page.keyboard.press("Control+o");
  await expect(page.locator(".title-name")).toHaveAttribute("title", PATH);
  // A blank page of its own reads the pictures.
  const sheet = await browser.newPage();
  return { errors, sheet };
}

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the letters in the menus, the Heading list, Settings and its lists, a question, the table menu and the tab menu are smoothed as the text column's are`, async ({
    page,
    browser,
  }) => {
    const { errors, sheet } = await start(page, browser, theme);
    const away = () => page.mouse.move(1050, 600);
    await away();
    const column = await colouredShare(page, sheet, page.locator(".cm-content:visible"));
    test.skip(column === 0, "no letter in the text column is smoothed in colour here");

    const shares: Record<string, number> = {};
    const measure = async (what: string, locator: Locator) => {
      await away();
      shares[what] = await colouredShare(page, sheet, locator);
    };

    await menuTitle(page, "File").click();
    await expect(openMenus(page)).toHaveCount(1);
    await measure("the File menu", openMenus(page));
    await page.getByRole("menuitem", { name: "Open recent" }).hover();
    await expect(openMenus(page)).toHaveCount(2);
    await measure("Open recent", openMenus(page).nth(1));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(openMenus(page)).toHaveCount(0);

    await page.locator(".format-heading").click();
    await measure("the Heading list", page.locator(".format-menu"));
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await measure("Settings", settings.locator(".settings-side, .settings-title, .settings-body"));
    await settings.getByRole("tab", { name: "Editor", exact: true }).click();
    await settings.getByRole("combobox").first().click();
    await expect(page.locator(".setting-list")).toBeVisible();
    await measure("a list in Settings", page.locator(".setting-list"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    await page.locator(".cm-content:visible").getByText("Lake hut").click({ button: "right" });
    await expect(page.locator(".cm-table-menu")).toBeVisible();
    await measure("the table menu", page.locator(".cm-table-menu"));
    await page.keyboard.press("Escape");
    await expect(page.locator(".cm-table-menu")).toHaveCount(0);

    await page.locator(".tab-bar [role=tab]").first().click({ button: "right" });
    await expect(page.locator(".tab-menu")).toBeVisible();
    await measure("the tab menu", page.locator(".tab-menu"));
    await page.keyboard.press("Escape");
    await expect(page.locator(".tab-menu")).toHaveCount(0);

    await page.locator(".cm-content:visible").getByText("Remember to bring").click();
    await page.keyboard.type(" Soon.");
    await outside.change(page, PATH, "Changed by another program\n");
    await page.keyboard.press("Control+s");
    const question = page.locator("dialog.prompt");
    await expect(question.locator(".prompt-file")).toHaveAttribute("title", PATH);
    await measure("a question", question.locator(".prompt-body"));
    await question.getByRole("button", { name: "Cancel", exact: true }).click();

    console.log(`${theme}: the text column ${column.toFixed(3)}, ${JSON.stringify(shares)}`);
    // Smoothed in grey, a pop-up's letters have no coloured edge at all;
    // in colour, as many as the text column's, near enough: these are at
    // 1.0 to 1.9 times its share, and were at 0 before the fix, or, for the
    // Heading list, half of it.
    for (const [what, share] of Object.entries(shares))
      expect(share, `${theme}: ${what}`).toBeGreaterThan(column * 0.75);
    expect(errors).toEqual([]);
  });
