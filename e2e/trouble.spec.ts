import { expect, test } from "@playwright/test";
import { A, B, newTab, openTab, start, status } from "./appTabs.ts";
import { rust } from "./rust.ts";

// Rust's `trouble` notice in the App: when one of Rust's own records can't
// be written (which tabs are open, or a tab's kept unsaved text), the
// status line says so, once per trouble, and nothing else changes. Tauri's
// IPC is replaced by the model of the Rust commands (e2e/rust.ts), which
// tells of the trouble as Rust does (src-tauri/src/unsaved.rs,
// `tell_troubles`).

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await start(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const troubles = async (page: Parameters<typeof rust>[0]) =>
  (await rust(page)).notices.filter(
    (notice) => (notice as { kind?: string }).kind === "trouble",
  );

test("the status line says once that the tabs couldn't be recorded, and again only after they could be", async ({
  page,
}) => {
  await openTab(page, A);
  await expect(status(page)).not.toContainText("couldn't record");
  await page.evaluate(() => (window.rustModel.failSession = true));
  // Each of these changes the tabs, which can't be recorded.
  await openTab(page, B);
  await expect(status(page)).toContainText(
    "AnotherMD couldn't record which tabs are open",
  );
  await expect(status(page)).toContainText("any unsaved text it has kept");
  await newTab(page);
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".title-name")).toHaveAttribute("title", A);
  expect(await troubles(page)).toHaveLength(1);
  // The tabs are as the user left them, and the session as last written.
  expect((await rust(page)).session?.tabs).toEqual([{ path: A }]);

  // Writable again: the next change records all of them, and says nothing.
  await page.evaluate(() => (window.rustModel.failSession = false));
  await page.keyboard.press("Control+Tab");
  await expect
    .poll(async () => (await rust(page)).session?.tabs)
    .toEqual([{ path: A }, { path: B }]);
  expect(await troubles(page)).toHaveLength(1);
  // Trouble again is said again.
  await page.evaluate(() => (window.rustModel.failSession = true));
  await page.keyboard.press("Control+w");
  await expect.poll(() => troubles(page)).toHaveLength(2);
});
