import { expect, test } from "@playwright/test";

// The theme variables: the editor's highlight styles, whose colours are
// the theme's custom properties (src/themes.css), draw every token as the
// two they took the place of did, CodeMirror's default style in the light
// theme and One Dark's in the dark one, but for what the editor's own look
// and the look chosen on 2026-12-07 changed on purpose: the same rule decides
// each part of its look (e2e/themeVariablesPage.ts).
test("the highlight styles draw every tag as the default style did in light and One Dark did in dark, but for the changes made on purpose", async ({
  page,
}) => {
  // Over 50,000 comparisons in the page: 15 s in WebKit with nothing else
  // running (1 to 3 s in Chromium), and past 30 s with several suites on
  // the machine.
  test.setTimeout(180_000);
  await page.goto("/e2e/harness.html");
  const { compared, found } = await page.evaluate(async (url) => {
    const helpers = (await import(url)) as typeof import("./themeVariablesPage.ts");
    return helpers.differences();
  }, "/e2e/themeVariablesPage.ts");
  expect(compared).toBeGreaterThan(50_000);
  expect(found.slice(0, 40)).toEqual([]);
});
