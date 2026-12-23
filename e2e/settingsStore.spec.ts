import { expect, type Page, test } from "@playwright/test";
import type { Settings } from "../src/settings.ts";
import { A, B, openTab, restart, start } from "./appTabs.ts";
import {
  closeSettings,
  DEFAULTS,
  dropDownValue,
  editors,
  kept,
  KEYS,
  NARROW,
  NORMAL,
  openSettings,
  screen,
  settings,
  showCategory,
  sizeShown,
  STORE,
  type Store,
  switchFor,
} from "./settingsScreen.ts";

// The settings store (src/settings.ts): the theme, spell check, the
// editor's text size, a PDF export's page, the editor's line width and
// whether the two bars show, each kept in the webview's localStorage under
// its own key. In the App on the model of the Rust commands (e2e/rust.ts),
// reading and calling the App's own instance of the store, which a spec
// imports into the page from the dev server.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

type Name = keyof Settings;

/** setSetting() in the page; resolves to what it threw, if it did. */
function set(page: Page, name: Name, value: Settings[Name]) {
  return page.evaluate(
    async ({ url, name, value }) => {
      const store = (await import(url)) as Store;
      try {
        store.setSetting(name, value);
        return null;
      } catch (error) {
        return String(error);
      }
    },
    { url: STORE, name, value },
  );
}

const theme = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.theme);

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
const CHANGED_KEPT = {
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

const NOTHING_KEPT = {
  theme: null,
  spellCheck: null,
  textSize: null,
  lineWidth: null,
  pageSize: null,
  pageMargins: null,
  formatBar: null,
  statusBar: null,
  checkUpdates: null,
};

test("every setting starts at its default, spell check off and the text at 16 px, and nothing is written until one is changed", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  expect(await settings(page)).toEqual(DEFAULTS);
  expect(await kept(page)).toEqual(NOTHING_KEPT);
  // The defaults are how the editor is by itself.
  await openTab(page, A);
  expect(await editors(page)).toMatchObject([
    { spellcheck: "false", fontSize: "16px" },
  ]);
  expect(await theme(page)).toBe("light");
  // Opening the screen, and closing it, writes nothing.
  await openSettings(page);
  await closeSettings(page);
  expect(await kept(page)).toEqual(NOTHING_KEPT);
  // The page an export gets is the export's default page
  // (src/export/page.ts, DEFAULT_PAGE).
  expect(
    await page.evaluate(
      async (url) => ((await import(url)) as Store).exportPage(),
      STORE,
    ),
  ).toEqual({ size: "a4", margins: "normal" });
});

test("a value set is applied at once, read back, kept under its own key, and still there after a reload", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  await openTab(page, A);

  // One at a time: each writes its own key and no other.
  const written: Record<string, string | null> = { ...NOTHING_KEPT };
  for (const name of Object.keys(CHANGED) as Name[]) {
    expect(await set(page, name, CHANGED[name])).toBeNull();
    written[name] = CHANGED_KEPT[name];
    expect(await kept(page), name).toEqual(written);
    expect((await settings(page))[name], name).toBe(CHANGED[name]);
  }
  expect(await settings(page)).toEqual(CHANGED);
  // Applied, with no reload: the theme, and the editor's two.
  expect(await theme(page)).toBe("dark");
  expect(await editors(page)).toMatchObject([
    { spellcheck: "true", fontSize: "18px" },
  ]);
  expect(
    await page.evaluate(
      async (url) => ((await import(url)) as Store).exportPage(),
      STORE,
    ),
  ).toEqual({ size: "letter", margins: "narrow" });

  // The app started again: the same values, applied from the start.
  await restart(page);
  expect(await settings(page)).toEqual(CHANGED);
  expect(await kept(page)).toEqual(CHANGED_KEPT);
  expect(await theme(page)).toBe("dark");
  await openTab(page, A);
  expect(await editors(page)).toMatchObject([
    { spellcheck: "true", fontSize: "18px" },
  ]);
  // The screen shows them.
  await openSettings(page);
  await showCategory(page, "Appearance");
  await expect(screen(page).getByRole("radio", { name: "Dark" })).toBeChecked();
  await expect(switchFor(page, "Formatting toolbar")).not.toBeChecked();
  await expect(switchFor(page, "Status bar")).not.toBeChecked();
  await showCategory(page, "Editor");
  await expect(switchFor(page, "Spell check")).toBeChecked();
  await expect(sizeShown(page)).toHaveText("18 px");
  await expect(dropDownValue(page, "Line width")).toHaveText("Wide");
  await showCategory(page, "PDF export");
  await expect(screen(page).getByRole("radio", { name: "Letter" })).toBeChecked();
  await expect(dropDownValue(page, "Margins")).toHaveText(NARROW);
  await closeSettings(page);

  // Back to the defaults: each is kept as its value, not removed.
  for (const name of Object.keys(DEFAULTS) as Name[])
    expect(await set(page, name, DEFAULTS[name])).toBeNull();
  expect(await kept(page)).toEqual({
    theme: "system",
    spellCheck: "false",
    textSize: "16",
    lineWidth: "medium",
    pageSize: "a4",
    pageMargins: "normal",
    formatBar: "true",
    statusBar: "true",
    checkUpdates: "false",
  });
  expect(await theme(page)).toBe("light");
  expect(await editors(page)).toMatchObject([
    { spellcheck: "false", fontSize: "16px" },
  ]);
  await restart(page);
  expect(await settings(page)).toEqual(DEFAULTS);
});

// What localStorage can hold that no setting can be: a value of the right
// kind that isn't offered, and a value of another type altogether.
const BAD: Record<string, Record<Name, string>> = {
  unknown: {
    theme: "sepia",
    spellCheck: "maybe",
    textSize: "15",
    lineWidth: "extra-wide",
    pageSize: "tabloid",
    pageMargins: "wide",
    formatBar: "maybe",
    statusBar: "hidden",
    checkUpdates: "never",
  },
  "of the wrong type": {
    theme: "1",
    spellCheck: "1",
    textSize: "large",
    lineWidth: "80",
    pageSize: "210",
    pageMargins: "true",
    formatBar: "1",
    statusBar: "on",
    checkUpdates: "1",
  },
  "nearly a value": {
    theme: "Dark",
    spellCheck: "TRUE",
    textSize: "14px",
    lineWidth: "Medium",
    pageSize: " a4",
    pageMargins: "",
    formatBar: "True",
    statusBar: "",
    checkUpdates: "True",
  },
  "a number that isn't a size": {
    theme: "dark ",
    spellCheck: "0",
    textSize: "13.5",
    lineWidth: "null",
    pageSize: "A4",
    pageMargins: "null",
    formatBar: "0",
    statusBar: "false ",
    checkUpdates: " true",
  },
};

for (const [what, bad] of Object.entries(BAD))
  test(`a stored value that is ${what} gives the default, and isn't rewritten`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    // Stored before the app's first start, then left alone: an init script
    // would store it again at every reload.
    errors = await start(page);
    await page.evaluate(
      ({ keys, bad }) => {
        for (const [name, key] of Object.entries(keys))
          localStorage.setItem(key, bad[name as keyof typeof bad]);
      },
      { keys: KEYS, bad },
    );
    await restart(page);

    expect(await settings(page)).toEqual(DEFAULTS);
    expect(await kept(page)).toEqual(bad);
    expect(await theme(page)).toBe("light");
    await openTab(page, A);
    expect(await editors(page)).toMatchObject([
      { spellcheck: "false", fontSize: "16px" },
    ]);
    // The screen shows the defaults, and showing them writes nothing.
    await openSettings(page);
    await showCategory(page, "Appearance");
    await expect(screen(page).getByRole("radio", { name: "System" })).toBeChecked();
    await expect(switchFor(page, "Formatting toolbar")).toBeChecked();
    await showCategory(page, "Editor");
    await expect(switchFor(page, "Spell check")).not.toBeChecked();
    await expect(sizeShown(page)).toHaveText("16 px");
    await expect(dropDownValue(page, "Line width")).toHaveText("Medium");
    await showCategory(page, "PDF export");
    await expect(screen(page).getByRole("radio", { name: "A4" })).toBeChecked();
    await expect(dropDownValue(page, "Margins")).toHaveText(NORMAL);
    await closeSettings(page);
    expect(await kept(page)).toEqual(bad);
    await restart(page);
    expect(await kept(page)).toEqual(bad);

    // Changing one setting writes that one, and leaves the others' as
    // they are.
    expect(await set(page, "pageSize", "letter")).toBeNull();
    expect(await kept(page)).toEqual({ ...bad, pageSize: "letter" });
    expect(await settings(page)).toEqual({ ...DEFAULTS, pageSize: "letter" });
  });

test("with storage that can't be read or written, every setting is its default, and a change still applies until the app closes", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page, {
    init: () => {
      const refuse = () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      };
      Storage.prototype.getItem = refuse;
      Storage.prototype.setItem = refuse;
    },
  });
  expect(await settings(page)).toEqual(DEFAULTS);
  expect(await theme(page)).toBe("light");
  await openTab(page, A);

  // Each change applies, and is read back, though none can be kept.
  for (const name of Object.keys(CHANGED) as Name[])
    expect(await set(page, name, CHANGED[name])).toBeNull();
  expect(await settings(page)).toEqual(CHANGED);
  expect(await theme(page)).toBe("dark");
  expect(await editors(page)).toMatchObject([
    { spellcheck: "true", fontSize: "18px" },
  ]);
  // From the screen and the shortcuts too.
  await page.keyboard.press("Control+=");
  expect((await settings(page)).textSize).toBe(20);
  await openSettings(page);
  await showCategory(page, "Appearance");
  await screen(page).getByRole("radio", { name: "Light" }).check();
  await closeSettings(page);
  expect(await theme(page)).toBe("light");
  // A tab opened later has them.
  await openTab(page, B);
  expect(await editors(page)).toMatchObject([
    { spellcheck: "true", fontSize: "20px" },
    { spellcheck: "true", fontSize: "20px" },
  ]);

  // The app started again: the defaults.
  await restart(page);
  expect(await settings(page)).toEqual(DEFAULTS);
});

test("with storage that can be read but not written, a kept value is read, and a change applies without being kept", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  // A size that isn't the default: 13, which once was.
  expect(await set(page, "textSize", 13)).toBeNull();
  // From now on the disk is full.
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
  await restart(page);
  expect(await settings(page)).toEqual({ ...DEFAULTS, textSize: 13 });

  expect(await set(page, "textSize", 24)).toBeNull();
  expect(await set(page, "theme", "dark")).toBeNull();
  expect(await settings(page)).toEqual({ ...DEFAULTS, textSize: 24, theme: "dark" });
  expect(await theme(page)).toBe("dark");
  await openTab(page, A);
  expect(await editors(page)).toMatchObject([{ fontSize: "24px" }]);
  expect(await kept(page)).toEqual({ ...NOTHING_KEPT, textSize: "13" });

  await restart(page);
  expect(await settings(page)).toEqual({ ...DEFAULTS, textSize: 13 });
});

test("a listener is called once per change, with the new value, only for its own setting, and not after it unsubscribes", async ({
  page,
}) => {
  errors = await start(page);
  const heard = await page.evaluate(async (url) => {
    const store = (await import(url)) as Store;
    const heard: string[] = [];
    const stops = [
      store.onSettingChange("theme", (value) => heard.push(`theme ${value}`)),
      store.onSettingChange("spellCheck", (value) => heard.push(`spellCheck ${value}`)),
      store.onSettingChange("textSize", (value) => heard.push(`textSize ${value}`)),
      store.onSettingChange("pageSize", (value) => heard.push(`pageSize ${value}`)),
      store.onSettingChange("pageMargins", (value) => heard.push(`pageMargins ${value}`)),
      store.onSettingChange("lineWidth", (value) => heard.push(`lineWidth ${value}`)),
      store.onSettingChange("formatBar", (value) => heard.push(`formatBar ${value}`)),
      store.onSettingChange("statusBar", (value) => heard.push(`statusBar ${value}`)),
    ];
    // A second listener on one setting: each is called once.
    const stopSecond = store.onSettingChange("textSize", (value) =>
      heard.push(`textSize again ${value}`),
    );
    // The same listener added twice is two listeners, each removed alone.
    const twice = (value: string) => heard.push(`pageSize twice ${value}`);
    const stopTwiceA = store.onSettingChange("pageSize", twice);
    const stopTwiceB = store.onSettingChange("pageSize", twice);

    store.setSetting("theme", "dark");
    // The value it has already: no change, so no call.
    store.setSetting("theme", "dark");
    store.setSetting("spellCheck", false);
    store.setSetting("spellCheck", true);
    store.setSetting("textSize", 14);
    store.stepTextSize(1);
    store.stepTextSize(-1);
    store.resetTextSize();
    // At the default already.
    store.resetTextSize();
    store.setSetting("pageSize", "letter");
    stopTwiceA();
    store.setSetting("pageSize", "a4");
    stopTwiceB();
    store.setSetting("pageMargins", "narrow");
    store.setSetting("lineWidth", "narrow");
    store.setSetting("lineWidth", "narrow");
    store.setSetting("formatBar", false);
    store.setSetting("statusBar", false);
    store.setSetting("statusBar", true);
    heard.push("—");

    // Unsubscribed: nothing more is heard, by those. Twice is harmless.
    stopSecond();
    stopSecond();
    store.setSetting("textSize", 20);
    for (const stop of stops) stop();
    store.setSetting("theme", "light");
    store.setSetting("textSize", 24);
    store.setSetting("pageSize", "letter");
    store.setSetting("lineWidth", "full");
    return heard;
  }, STORE);
  expect(heard).toEqual([
    "theme dark",
    "spellCheck true",
    "textSize 14",
    "textSize again 14",
    "textSize 16",
    "textSize again 16",
    "textSize 14",
    "textSize again 14",
    "textSize 16",
    "textSize again 16",
    "pageSize letter",
    "pageSize twice letter",
    "pageSize twice letter",
    "pageSize a4",
    "pageSize twice a4",
    "pageMargins narrow",
    "lineWidth narrow",
    "formatBar false",
    "statusBar false",
    "statusBar true",
    "—",
    "textSize 20",
  ]);
  // The changes after the listeners left were made all the same.
  expect(await settings(page)).toEqual({
    theme: "light",
    spellCheck: true,
    textSize: 24,
    lineWidth: "full",
    pageSize: "letter",
    pageMargins: "narrow",
    formatBar: false,
    statusBar: true,
    checkUpdates: false,
  });
});

test("a listener hears a change after it is applied and kept, and one that sets another setting is heard in turn", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  const heard = await page.evaluate(
    async ({ url, keys }) => {
      const store = (await import(url)) as Store;
      const heard: unknown[] = [];
      store.onSettingChange("theme", (value) => {
        heard.push({
          value,
          read: store.getSetting("theme"),
          applied: document.documentElement.dataset.theme,
          kept: localStorage.getItem(keys.theme),
        });
        // A change from inside a listener.
        store.setSetting("pageSize", "letter");
      });
      store.onSettingChange("pageSize", (value) =>
        heard.push({ value, kept: localStorage.getItem(keys.pageSize) }),
      );
      store.setSetting("theme", "dark");
      return heard;
    },
    { url: STORE, keys: KEYS },
  );
  expect(heard).toEqual([
    { value: "dark", read: "dark", applied: "dark", kept: "dark" },
    { value: "letter", kept: "letter" },
  ]);
});

test("a value the setting can't take is refused, and changes nothing", async ({
  page,
}) => {
  errors = await start(page);
  await set(page, "textSize", 16);
  const before = await kept(page);
  const refused = await page.evaluate(async (url) => {
    const store = (await import(url)) as Store;
    const calls = [
      () => store.setSetting("textSize", 15 as never),
      () => store.setSetting("textSize", "16" as never),
      () => store.setSetting("pageSize", "tabloid" as never),
      () => store.setSetting("spellCheck", "true" as never),
      () => store.setSetting("theme", undefined as never),
    ];
    let heard = 0;
    store.onSettingChange("textSize", () => (heard += 1));
    store.onSettingChange("pageSize", () => (heard += 1));
    const errors = calls.map((call) => {
      try {
        call();
        return "accepted";
      } catch (error) {
        return (error as Error).name;
      }
    });
    return { errors, heard };
  }, STORE);
  expect(refused).toEqual({
    errors: ["RangeError", "RangeError", "RangeError", "RangeError", "RangeError"],
    heard: 0,
  });
  expect(await settings(page)).toEqual({ ...DEFAULTS, textSize: 16 });
  expect(await kept(page)).toEqual(before);
});
