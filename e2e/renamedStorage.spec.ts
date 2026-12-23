import { expect, type Page, test } from "@playwright/test";
import type { Settings } from "../src/settings.ts";
import { restart, start } from "./appTabs.ts";
import { kept, KEYS, settings } from "./settingsScreen.ts";

// What the app kept in the webview's storage under its working name moves
// to its name as the page starts (public/renamed-storage.js): every
// setting, and what a page notes for the page loaded after it. Each old
// key is read once, written under the new name and removed; a value under
// the new name already wins. Nothing reads a key under the old name: the
// script runs before public/theme.js and before the app's modules.

const OLD = "md-editor.";
const NEW = "anothermd.";

/** The key a setting was kept under before the rename. */
const oldKey = (key: string) => OLD + key.slice(NEW.length);

/** A value of each setting that isn't its default. */
const CHANGED: Settings = {
  theme: "dark",
  spellCheck: true,
  textSize: 18,
  lineWidth: "wide",
  pageSize: "letter",
  pageMargins: "narrow",
  formatBar: false,
  statusBar: false,
  checkUpdates: true,
};

/** CHANGED as localStorage keeps it. */
const CHANGED_KEPT: Record<keyof Settings, string> = {
  theme: "dark",
  spellCheck: "true",
  textSize: "18",
  lineWidth: "wide",
  pageSize: "letter",
  pageMargins: "narrow",
  formatBar: "false",
  statusBar: "false",
  checkUpdates: "true",
};

/**
 * Before the page's first load only (a reload keeps sessionStorage): put
 * `entries` in localStorage, as a copy of the app from before the rename
 * left them.
 */
function keptBefore(page: Page, entries: Record<string, string>) {
  return page.addInitScript((entries) => {
    if (sessionStorage.getItem("e2e.kept-before") !== null) return;
    sessionStorage.setItem("e2e.kept-before", "1");
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, entries);
}

/** Each of `keys`' values in localStorage now, by key. */
function stored(page: Page, keys: string[]) {
  return page.evaluate(
    (keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
    keys,
  );
}

const html = (page: Page) => page.locator("html");

test("every setting kept under the app's working name comes back under its name, moved once, and a page loaded again finds it there", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const before = Object.fromEntries(
    Object.entries(KEYS).map(([name, key]) => [oldKey(key), CHANGED_KEPT[name as keyof Settings]]),
  );
  await keptBefore(page, { ...before, "someone.else": "theirs" });
  const errors = await start(page);
  const olds = Object.keys(before);
  const gone = Object.fromEntries(olds.map((key) => [key, null]));

  expect(await settings(page)).toEqual(CHANGED);
  expect(await kept(page)).toEqual(CHANGED_KEPT);
  expect(await stored(page, olds)).toEqual(gone);
  expect(await stored(page, ["someone.else"])).toEqual({ "someone.else": "theirs" });
  await expect(html(page)).toHaveAttribute("data-theme", "dark");

  await restart(page);
  expect(await settings(page)).toEqual(CHANGED);
  expect(await kept(page)).toEqual(CHANGED_KEPT);
  expect(await stored(page, olds)).toEqual(gone);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  expect(errors).toEqual([]);
});

test("a setting kept under both names keeps the value under the app's name, and the old key goes", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await keptBefore(page, {
    [oldKey(KEYS.textSize)]: "18",
    [KEYS.textSize]: "20",
    [oldKey(KEYS.theme)]: "dark",
    [KEYS.lineWidth]: "wide",
    [oldKey(KEYS.statusBar)]: "false",
    [KEYS.statusBar]: "true",
  });
  const errors = await start(page);
  expect(await settings(page)).toMatchObject({
    textSize: 20,
    theme: "dark",
    lineWidth: "wide",
    statusBar: true,
  });
  expect(
    await stored(page, [
      oldKey(KEYS.textSize),
      oldKey(KEYS.theme),
      oldKey(KEYS.statusBar),
      KEYS.textSize,
      KEYS.theme,
      KEYS.lineWidth,
      KEYS.statusBar,
    ]),
  ).toEqual({
    [oldKey(KEYS.textSize)]: null,
    [oldKey(KEYS.theme)]: null,
    [oldKey(KEYS.statusBar)]: null,
    [KEYS.textSize]: "20",
    [KEYS.theme]: "dark",
    [KEYS.lineWidth]: "wide",
    [KEYS.statusBar]: "true",
  });
  expect(errors).toEqual([]);
});

// With the app's entry module blocked, only the page's two scripts run.
test("before the app's modules: the theme kept under the old name draws the first frame, a page's notes move too, and a key that can't be written under the new name stays for the next start", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  // A full storage, while the test says so: no key under the new name can
  // be written.
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the storage, below.
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (sessionStorage.getItem("e2e.full") !== null && key.startsWith("anothermd."))
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem("md-editor.theme", "dark");
    localStorage.setItem("md-editor.spell-check", "true");
    sessionStorage.setItem("md-editor.closes", '[{"id":1,"discard":false}]');
    sessionStorage.setItem("md-editor.answered-offers", "[3]");
    sessionStorage.setItem("e2e.full", "1");
  });
  await page.route("**/src/main.tsx", (route) => route.abort());

  // Full: nothing moves, nothing goes, and the theme comes from the OS.
  await page.reload();
  expect(await page.locator("#root").evaluate((el) => el.childElementCount)).toBe(0);
  await expect(html(page)).toHaveAttribute("data-theme", "light");
  const all = () =>
    page.evaluate(() => ({
      local: Object.fromEntries(
        Object.keys(localStorage)
          .sort()
          .map((key) => [key, localStorage.getItem(key)]),
      ),
      session: Object.fromEntries(
        Object.keys(sessionStorage)
          .filter((key) => !key.startsWith("e2e."))
          .sort()
          .map((key) => [key, sessionStorage.getItem(key)]),
      ),
    }));
  expect(await all()).toEqual({
    local: { "md-editor.spell-check": "true", "md-editor.theme": "dark" },
    session: {
      "md-editor.answered-offers": "[3]",
      "md-editor.closes": '[{"id":1,"discard":false}]',
    },
  });

  // Room again: the next load moves each, and the first frame is dark.
  await page.evaluate(() => sessionStorage.removeItem("e2e.full"));
  await page.reload();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  const moved = {
    local: { "anothermd.spell-check": "true", "anothermd.theme": "dark" },
    session: {
      "anothermd.answered-offers": "[3]",
      "anothermd.closes": '[{"id":1,"discard":false}]',
    },
  };
  expect(await all()).toEqual(moved);
  // And again: nothing changes.
  await page.reload();
  expect(await all()).toEqual(moved);
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
});
