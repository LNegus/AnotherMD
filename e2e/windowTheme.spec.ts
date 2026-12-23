import { expect, type Page, test } from "@playwright/test";
import { openTab, start } from "./appTabs.ts";
import { rust } from "./rust.ts";
import { chooseTheme, openSettings, type ThemeLabel } from "./settingsScreen.ts";

// The window's frame follows the app's theme choice (src/theme.ts,
// src-tauri/src/theme.rs): the App tells Rust the choice, dark, light or
// the OS's, as it starts and whenever it changes, and Rust has Tauri draw
// the native title bar to match. In the App on the model of the Rust
// commands (e2e/rust.ts), which records what the window was told: `true`
// dark, `false` light, `null` as the OS says. The frame itself is the
// OS's, and can't be seen here.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const themes = async (page: Page) => (await rust(page)).windowThemes;
const pageTheme = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.theme);
/** In the settings screen, where the choice is. */
const choose = (page: Page, name: ThemeLabel) => chooseTheme(page, name);

test("the window is told the theme choice as the app starts and each time it changes, and System gives it back to the OS", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  // System, the default: as the OS says.
  await expect.poll(() => themes(page)).toEqual([null]);

  await choose(page, "Dark");
  await expect.poll(() => themes(page)).toEqual([null, true]);
  expect(await pageTheme(page)).toBe("dark");
  await choose(page, "Light");
  await expect.poll(() => themes(page)).toEqual([null, true, false]);
  await choose(page, "System");
  await expect.poll(() => themes(page)).toEqual([null, true, false, null]);

  // With System chosen, the OS changing its own theme changes the page,
  // and the window, which is following the OS already, is told nothing.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => pageTheme(page)).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => pageTheme(page)).toBe("light");
  expect(await themes(page)).toEqual([null, true, false, null]);
});

test("a choice kept from the last run is what the window is told at the start", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page, {
    init: () => localStorage.setItem("anothermd.theme", "dark"),
  });
  await expect.poll(() => themes(page)).toEqual([true]);
  expect(await pageTheme(page)).toBe("dark");
  // Chosen again, nothing more is sent; nor for opening the screen.
  await choose(page, "Dark");
  await openTab(page, "/fake/A.md");
  await openSettings(page);
  expect(await themes(page)).toEqual([true]);
});

test("if Rust refuses, or answers late, the page's theme changes all the same", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  await expect.poll(() => themes(page)).toEqual([null]);

  // Refused: the page is dark, and nothing is thrown.
  await page.evaluate(() => (window.rustModel.reject = "set_window_theme"));
  await choose(page, "Dark");
  await expect.poll(() => pageTheme(page)).toBe("dark");
  expect(await themes(page)).toEqual([null]);

  // The next choice is sent as usual. Its reply held, the page doesn't
  // wait for it, and the app goes on working.
  await page.evaluate(() => (window.rustModel.hold = "set_window_theme"));
  await choose(page, "Light");
  await expect.poll(() => pageTheme(page)).toBe("light");
  await expect.poll(() => themes(page)).toEqual([null, false]);
  await openTab(page, "/fake/A.md");
  await page.evaluate(() => window.rustModel.release());
  await choose(page, "Dark");
  await expect.poll(() => themes(page)).toEqual([null, false, true]);
});
