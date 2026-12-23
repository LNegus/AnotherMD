import { expect, type Page, test } from "@playwright/test";
import { menubar } from "./menus.ts";
import { installRust } from "./rust.ts";

// The app's icon in the title row: the small drawings made for 16, 24 and
// 32 pixels (src-tauri/icons/README.md). The row draws it 16 pixels wide,
// and the screen's scale picks the drawing: 16 at 100%, 24 at 150% and 32
// at 200%, from the image's `srcset`. At 125% there is no 20-pixel
// drawing, and both browsers take the 24-pixel one, drawn smaller. Each is
// a file of the app's own, never a `data:` image, which the CSP blocks
// (e2e/csp.spec.ts loads it under the policy). In the real App on the
// model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function start(page: Page) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, {});
  await page.goto("/");
  await expect(menubar(page)).toBeVisible();
}

/**
 * The file the icon is drawn from, once loaded; its size as the page sees
 * it, which a `srcset` drawing's density divides (32 pixels at 2x is 16);
 * and its box.
 */
const drawn = (page: Page) =>
  page.locator(".title-icon").evaluate((img: HTMLImageElement) => {
    const { left, top, width, height } = img.getBoundingClientRect();
    return {
      file: img.complete && img.naturalWidth > 0 ? new URL(img.currentSrc).pathname.split("/").pop() : null,
      size: img.naturalWidth,
      box: { left, top, width, height },
    };
  });

for (const [scale, size] of [
  [1, 16],
  [1.25, 24],
  [1.5, 24],
  [2, 32],
] as const)
  test.describe(`at ${scale * 100}%`, () => {
    test.use({ deviceScaleFactor: scale });

    test(`the title row's icon is the ${size}-pixel drawing, drawn 16 pixels wide`, async ({
      page,
    }) => {
      await start(page);
      await expect.poll(async () => (await drawn(page)).file).toBe(`${size}x${size}.png`);
      expect(await drawn(page)).toEqual({
        file: `${size}x${size}.png`,
        size: 16,
        box: { left: 10, top: 8, width: 16, height: 16 },
      });
    });
  });

test("the icon's every drawing is a file of the app's own: 16 pixels, with 24 at 1.5x and 32 at 2x", async ({
  page,
}) => {
  await start(page);
  const icon = page.locator(".title-icon");
  const files = await icon.evaluate((img: HTMLImageElement) => ({
    src: img.getAttribute("src"),
    srcset: img.getAttribute("srcset"),
    alt: img.getAttribute("alt"),
  }));
  expect(files.alt).toBe("");
  expect(new URL(files.src ?? "", page.url()).pathname).toBe("/src-tauri/icons/16x16.png");
  const candidates = (files.srcset ?? "").split(",").map((candidate) => {
    const [url, density] = candidate.trim().split(/\s+/);
    return [new URL(url, page.url()).pathname, density];
  });
  expect(candidates).toEqual([
    ["/src-tauri/icons/24x24.png", "1.5x"],
    ["/src-tauri/icons/32x32.png", "2x"],
  ]);
});
