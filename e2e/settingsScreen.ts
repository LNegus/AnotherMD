import { expect, type Page } from "@playwright/test";
import type { Settings } from "../src/settings.ts";
import type { Drawn, EditorState } from "./settingsPage.ts";

// Shared by the specs that use the settings screen (src/Settings.tsx, with
// its categories at the side) or the store behind it (src/settings.ts):
// the theme specs, which once chose the theme on the toolbar, and the
// settings specs.

/** Where each setting is kept, in localStorage. */
export const KEYS: Record<keyof Settings, string> = {
  theme: "anothermd.theme",
  spellCheck: "anothermd.spell-check",
  textSize: "anothermd.text-size",
  lineWidth: "anothermd.line-width",
  pageSize: "anothermd.page-size",
  pageMargins: "anothermd.page-margins",
  formatBar: "anothermd.format-bar",
  statusBar: "anothermd.status-bar",
  checkUpdates: "anothermd.auto-check-updates",
};

export const DEFAULTS: Settings = {
  theme: "system",
  spellCheck: false,
  textSize: 16,
  lineWidth: "medium",
  pageSize: "a4",
  pageMargins: "normal",
  formatBar: true,
  statusBar: true,
  checkUpdates: false,
};

/** The sizes the editor's text can be, in px. */
export const TEXT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32];

/** The tab strip's Settings button (once the toolbar's). */
export const settingsButton = (page: Page) =>
  page.getByRole("button", { name: "Settings", exact: true });

/** The settings screen, while it is open. */
export const screen = (page: Page) =>
  page.getByRole("dialog", { name: "Settings" });

/** Open the settings screen from the tab strip's button. */
export async function openSettings(page: Page) {
  await settingsButton(page).click();
  await expect(screen(page)).toBeVisible();
}

/** Close the settings screen with its Close button, the ✕ at its top right. */
export async function closeSettings(page: Page) {
  await screen(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(screen(page)).toBeHidden();
}

/** The screen's categories, in their order: a tab each. */
export const CATEGORIES = ["Appearance", "Editor", "PDF export", "Updates"] as const;
export type CategoryName = (typeof CATEGORIES)[number];

/** A category's tab. The screen must be open. */
export const categoryTab = (page: Page, name: CategoryName) =>
  screen(page).getByRole("tab", { name, exact: true });

/** The shown category's settings. */
export const panel = (page: Page) => screen(page).getByRole("tabpanel");

/** Show a category, with a click on its tab. The screen must be open. */
export async function showCategory(page: Page, name: CategoryName) {
  await categoryTab(page, name).click();
  await expect(categoryTab(page, name)).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toHaveAccessibleName(name);
}

/** The category each setting is in, by the name of its row. */
export const CATEGORY_OF = {
  Theme: "Appearance",
  "Formatting toolbar": "Appearance",
  "Status bar": "Appearance",
  "Text size": "Editor",
  "Line width": "Editor",
  "Spell check": "Editor",
  "Page size": "PDF export",
  Margins: "PDF export",
  "Check when AnotherMD starts": "Updates",
} as const satisfies Record<string, CategoryName>;

/** Show the category a setting is in. The screen must be open. */
export const showSetting = (page: Page, name: keyof typeof CATEGORY_OF) =>
  showCategory(page, CATEGORY_OF[name]);

/** A setting that is Off or On, as its switch. Its category must be shown. */
export const switchFor = (page: Page, name: string) =>
  screen(page).getByRole("switch", { name, exact: true });

/** A drop-down, by its setting's name. Its category must be shown. */
export const dropDown = (page: Page, name: "Line width" | "Margins") =>
  screen(page).getByRole("combobox", { name, exact: true });

/** The value a drop-down shows. */
export const dropDownValue = (page: Page, name: "Line width" | "Margins") =>
  dropDown(page, name).locator(".setting-select-value");

/** Choose a drop-down's value with the pointer. Its category must be shown. */
export async function chooseFrom(page: Page, name: "Line width" | "Margins", value: string) {
  await dropDown(page, name).click();
  await screen(page).getByRole("listbox").getByRole("option", { name: value, exact: true }).click();
  await expect(screen(page).getByRole("listbox")).toHaveCount(0);
  await expect(dropDownValue(page, name)).toHaveText(value);
}

/** The text size as the screen shows it. Editor must be shown. */
export const sizeShown = (page: Page) => screen(page).locator(".setting-steps output");

/** The margins, as the drop-down names them. */
export const NORMAL = "Normal, 25.4 mm";
export const NARROW = "Narrow, 12.7 mm";

export type ThemeLabel = "System" | "Light" | "Dark";

/** The screen's radio for a theme. The screen must be open, on Appearance. */
export const themeRadio = (page: Page, name: ThemeLabel) =>
  screen(page)
    .getByRole("radiogroup", { name: "Theme" })
    .getByRole("radio", { name });

/** Choose a theme as the user does: open the screen, choose, close it. */
export async function chooseTheme(page: Page, name: ThemeLabel) {
  await openSettings(page);
  await showCategory(page, "Appearance");
  await themeRadio(page, name).click();
  await expect(themeRadio(page, name)).toBeChecked();
  await closeSettings(page);
}

/** The screen shows `name` as the chosen theme. Opens it, and closes it. */
export async function expectThemeChoice(page: Page, name: ThemeLabel) {
  await openSettings(page);
  await showCategory(page, "Appearance");
  await expect(themeRadio(page, name)).toBeChecked();
  await closeSettings(page);
}

/** src/settings.ts, the App's own instance of it. */
export type Store = typeof import("../src/settings.ts");
export const STORE = "/src/settings.ts";

/** Every setting's value, as the store has it. */
export function settings(page: Page): Promise<Settings> {
  return page.evaluate(async (url) => {
    const store = (await import(url)) as Store;
    return {
      theme: store.getSetting("theme"),
      spellCheck: store.getSetting("spellCheck"),
      textSize: store.getSetting("textSize"),
      lineWidth: store.getSetting("lineWidth"),
      pageSize: store.getSetting("pageSize"),
      pageMargins: store.getSetting("pageMargins"),
      formatBar: store.getSetting("formatBar"),
      statusBar: store.getSetting("statusBar"),
      checkUpdates: store.getSetting("checkUpdates"),
    };
  }, STORE);
}

/** What localStorage holds under each setting's key; null for nothing. */
export function kept(page: Page): Promise<Record<keyof Settings, string | null>> {
  return page.evaluate(
    (keys) =>
      Object.fromEntries(
        Object.entries(keys).map(([name, key]) => [name, localStorage.getItem(key)]),
      ) as Record<keyof Settings, string | null>,
    KEYS,
  );
}

const PAGE = "/e2e/settingsPage.ts";
type Helpers = typeof import("./settingsPage.ts");

/** Every tab's editor, in the order the tabs were opened (settingsPage.ts). */
export function editors(page: Page): Promise<EditorState[]> {
  return page.evaluate(async (url) => ((await import(url)) as Helpers).editors(), PAGE);
}

/** Remember every tab's view, for `marked` in editors() (settingsPage.ts). */
export function mark(page: Page): Promise<void> {
  return page.evaluate(async (url) => ((await import(url)) as Helpers).mark(), PAGE);
}

/** Where the shown editor's text is on the screen (settingsPage.ts). */
export function drawn(page: Page): Promise<Drawn> {
  return page.evaluate(async (url) => ((await import(url)) as Helpers).drawn(), PAGE);
}

/** Two frames: CodeMirror measures in the first after a change. */
export const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

/**
 * A key as a keyboard sends it, where Playwright's own layout can't: the
 * number pad's digits with Num Lock on, or another layout's keys. Resolves
 * to whether the page took it (called preventDefault()).
 */
export function sendKey(
  page: Page,
  key: Pick<KeyboardEventInit, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat">,
): Promise<boolean> {
  return page.evaluate((key) => {
    const target =
      document.activeElement?.shadowRoot?.activeElement ?? document.activeElement ?? document.body;
    return !target.dispatchEvent(
      new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true, composed: true }),
    );
  }, key);
}
