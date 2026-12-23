import { expect, type Page, test } from "@playwright/test";
import { serverURL } from "../playwright.shared.ts";

// The dev-only test bridge, window.__mdTest (src/testBridge.ts), on the real
// App. playwright.config.ts serves the app with the bridge on the port in
// ANOTHERMD_BRIDGE_PORT (`pnpm dev --mode test-bridge`) and without it on the
// baseURL (`pnpm dev`). e2e/codemirror.spec.ts loads a document through the
// bridge and checks its timings; the bridge's tests of Muya's DOM, Muya's
// keystroke handling and Muya's deferred rendering went with Muya.
const BRIDGE = serverURL("ANOTHERMD_BRIDGE_PORT");

async function openApp(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(`${BRIDGE}/`);
  await page.waitForFunction(() => window.__mdTest !== undefined);
  return errors;
}

test("plain `pnpm dev` has no bridge and never requests it", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => "__mdTest" in window)).toBe(false);
  expect(requested.filter((url) => url.includes("testBridge"))).toEqual([]);
});

// Handing a multi-megabyte string to the page is not part of any bridge
// timing: loadMarkdown's timer starts once the string is in the page. This
// records what that handoff costs. Synthetic text, no rendering.
test("bridge: cost of sending a 5 MB string into the page", async ({
  page,
}, testInfo) => {
  await openApp(page);
  const line = "Lorem ipsum dolor sit amet, ünïcödé — 漢字 text. ";
  const text = line.repeat(Math.ceil((5 * 1024 * 1024) / line.length));
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const length = await page.evaluate((t) => t.length, text);
    samples.push(+(performance.now() - t0).toFixed(1));
    expect(length).toBe(text.length);
  }
  const t0 = performance.now();
  await page.evaluate((t) => t.length, "x");
  const empty = +(performance.now() - t0).toFixed(1);
  console.log(
    `[${testInfo.project.name}] page.evaluate round trip with a ${text.length}-char string (ms): ${JSON.stringify(samples)}; with a 1-char string: ${empty}`,
  );
});
