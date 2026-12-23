import { expect, type Locator, type Page, test } from "@playwright/test";
import { controlCalls, fullDisk } from "./appKeep.ts";
import {
  A,
  activeTab,
  answer,
  B,
  C,
  expectTabs,
  label,
  lines,
  marker,
  openTab,
  restart,
  savePick,
  settle,
  start,
  tab,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { rust } from "./rust.ts";
import {
  CATEGORIES,
  type CategoryName,
  categoryTab,
  chooseFrom,
  closeSettings,
  DEFAULTS,
  dropDown,
  dropDownValue,
  editors,
  kept,
  mark,
  NARROW,
  NORMAL,
  openSettings,
  panel,
  screen,
  settings,
  settingsButton,
  showCategory,
  sizeShown,
  switchFor,
  themeRadio,
} from "./settingsScreen.ts";

// The settings screen (src/Settings.tsx; the look chosen on 2026-12-07,
// with its categories at the side): a modal dialog, opened by the tab strip's
// Settings button, File's Settings and Ctrl+, (Cmd+, on macOS), where a
// change applies at once and is kept, and Close (the ✕), Escape or a click
// outside closes it. In the App on the model of the Rust commands
// (e2e/rust.ts). The store behind it is e2e/settingsStore.spec.ts's, what
// spell check and the text size do to the editors
// e2e/settingsEditor.spec.ts's, and its Updates category
// e2e/updateSettings.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () =>
  Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** Before the page's code runs: this is Windows. */
const onWindows = () =>
  Object.defineProperty(navigator, "platform", { get: () => "Win32" });

/** The prompt (src/Prompt.tsx): the app's other dialog. */
const prompt = (page: Page) => page.locator("dialog.prompt");

const control = (
  page: Page,
  role: "radio" | "button" | "switch" | "combobox" | "tab",
  name: string | RegExp,
) => screen(page).getByRole(role, { name, exact: typeof name === "string" });

/** The open drop-down's list, and its options. */
const list = (page: Page) => screen(page).getByRole("listbox");
const options = (page: Page) => list(page).getByRole("option");

const pageTheme = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.theme);

/** Whether the screen is open, as the app's shortcuts ask. */
const isOpen = (page: Page) =>
  page.evaluate(async (url) => {
    const { settingsScreen } = (await import(url)) as typeof import("../src/Settings.tsx");
    return settingsScreen.isOpen();
  }, "/src/Settings.tsx");

/** The shown category's rows: their names, and their lines of help. */
const rowNames = (page: Page) => panel(page).locator(".setting-name");
const rowHelp = (page: Page) => panel(page).locator(".setting-help");

test("the Settings button opens the screen: its categories at the side, Appearance first, a row per setting at its default in each, and Close", async ({
  page,
}) => {
  errors = await start(page, { init: onWindows });
  await expect(screen(page)).toBeHidden();
  await openSettings(page);
  await expect(screen(page).getByRole("heading", { level: 2 })).toHaveText("Settings");
  // The categories, as tabs, in their chosen order; Appearance is shown,
  // under its name.
  await expect(
    screen(page).getByRole("tablist", { name: "Settings" }).getByRole("tab"),
  ).toHaveText([...CATEGORIES]);
  await expect(categoryTab(page, "Appearance")).toHaveAttribute("aria-selected", "true");
  await expect(panel(page)).toHaveAccessibleName("Appearance");
  await expect(screen(page).getByRole("heading", { level: 3 })).toHaveText("Appearance");

  // Appearance: the theme, as joined buttons, and whether the two bars
  // show, each Off or On, both on. The chosen words, each control named
  // by its row and described by its help.
  await expect(rowNames(page)).toHaveText(["Theme", "Formatting toolbar", "Status bar"]);
  await expect(rowHelp(page)).toHaveText([
    "System matches Windows.",
    "Bold, lists, links and headings above your text.",
    "Cursor position and word count along the bottom.",
  ]);
  const theme = screen(page).getByRole("radiogroup", { name: "Theme" });
  await expect(theme.getByRole("radio")).toHaveText(["System", "Light", "Dark"]);
  await expect(theme).toHaveAccessibleDescription("System matches Windows.");
  await expect(themeRadio(page, "System")).toBeChecked();
  await expect(themeRadio(page, "Light")).not.toBeChecked();
  for (const name of ["Formatting toolbar", "Status bar"]) {
    await expect(switchFor(page, name)).toBeChecked();
    await expect(switchFor(page, name)).toBeEnabled();
  }
  await expect(switchFor(page, "Formatting toolbar")).toHaveAccessibleDescription(
    "Bold, lists, links and headings above your text.",
  );
  // Off and On are drawn, one switch to assistive technology.
  await expect(switchFor(page, "Status bar")).toHaveText("OffOn");

  // Editor: the text size, the line width, and spell check.
  await showCategory(page, "Editor");
  await expect(screen(page).getByRole("heading", { level: 3 })).toHaveText("Editor");
  await expect(rowNames(page)).toHaveText(["Text size", "Line width", "Spell check"]);
  await expect(rowHelp(page)).toHaveText([
    "Ctrl + and Ctrl − change it while you write.",
    "How far a line runs before it wraps.",
    "Underlines words that may be misspelled.",
  ]);
  const size = screen(page).getByRole("group", { name: "Text size" });
  // −, the size and +; no Reset at the default size.
  expect(
    await size.evaluate((el) =>
      [...el.querySelectorAll("button, output")].map(
        (child) => child.getAttribute("aria-label") ?? child.textContent,
      ),
    ),
  ).toEqual(["Smaller", "16 px", "Larger"]);
  await expect(control(page, "button", "Smaller")).toBeEnabled();
  await expect(control(page, "button", "Larger")).toBeEnabled();
  await expect(control(page, "button", "Reset")).toHaveCount(0);
  // The line width: a drop-down, closed, on Medium, whose list has the four.
  await expect(dropDown(page, "Line width")).toHaveAttribute("aria-expanded", "false");
  await expect(dropDownValue(page, "Line width")).toHaveText("Medium");
  await expect(dropDown(page, "Line width")).toHaveAccessibleDescription(
    "How far a line runs before it wraps.",
  );
  await dropDown(page, "Line width").click();
  await expect(list(page)).toHaveAccessibleName("Line width");
  await expect(options(page)).toHaveText(["Narrow", "Medium", "Wide", "Full width"]);
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(switchFor(page, "Spell check")).not.toBeChecked();

  // PDF export: the page size and the margins, with no help.
  await showCategory(page, "PDF export");
  await expect(rowNames(page)).toHaveText(["Page size", "Margins"]);
  await expect(rowHelp(page)).toHaveCount(0);
  await expect(
    screen(page).getByRole("radiogroup", { name: "Page size" }).getByRole("radio"),
  ).toHaveText(["A4", "Letter"]);
  await expect(control(page, "radio", "A4")).toBeChecked();
  await expect(dropDownValue(page, "Margins")).toHaveText(NORMAL);
  await dropDown(page, "Margins").click();
  await expect(options(page)).toHaveText([NORMAL, NARROW]);
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);

  // Updates, last: in a build that doesn't update itself, as the
  // model is by default, as debug builds, macOS and Linux are,
  // the version, a line saying so, and the two controls, disabled
  // (e2e/updateSettings.spec.ts has the rest).
  await showCategory(page, "Updates");
  await expect(rowNames(page)).toHaveText(["AnotherMD 0.1.0", "Check when AnotherMD starts"]);
  await expect(rowHelp(page)).toHaveText(["Updates aren't available in this build."]);
  await expect(control(page, "button", "Check for updates")).toBeDisabled();
  await expect(switchFor(page, "Check when AnotherMD starts")).toBeDisabled();
  await expect(panel(page).locator("button:enabled, [tabindex]")).toHaveCount(0);

  // Buttons only: no <select> or <input>. Close is the ✕, its key in its
  // tooltip, and there is nothing to confirm or call off.
  await expect(screen(page).locator("select, input")).toHaveCount(0);
  await expect(control(page, "button", "Close")).toHaveAttribute("title", "Close (Esc)");
  // A modal dialog, as the prompt is: the rest of the app is inert.
  expect(
    await screen(page).evaluate(
      (el) => el instanceof HTMLDialogElement && el.open && el.matches(":modal"),
    ),
  ).toBe(true);
  // The window's controls are under it, and can't be reached.
  expect(
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>(".tab-strip button");
      button?.focus();
      return document.activeElement === button;
    }),
  ).toBe(false);
  await closeSettings(page);
  expect(await settings(page)).toEqual(DEFAULTS);
});

test("Ctrl+, opens it, with or without a tab, and Escape and Close close it", async ({
  page,
}) => {
  errors = await start(page);
  // With no tab open.
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  expect(await isOpen(page)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await isOpen(page)).toBe(false);

  // From the editor.
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await control(page, "button", "Close").click();
  await expect(screen(page)).toBeHidden();
  // The comma wasn't typed.
  expect((await activeTab(page)).doc).toBe("Original A\n");

  // Again and again: Escape closes it each time, and so does Close.
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(screen(page)).toBeHidden();
  }
  await openSettings(page);
  await closeSettings(page);
  expect(await isOpen(page)).toBe(false);
  // Shift, Alt or the other platform's key with it: no shortcut.
  for (const keys of ["Control+Shift+,", "Control+Alt+,", "Meta+,", "Control+Meta+,"])
    await page.keyboard.press(keys);
  await settle(page);
  await expect(screen(page)).toBeHidden();
});

test("on a modelled macOS, Cmd+, opens it and Ctrl+, doesn't", async ({ page }) => {
  errors = await start(page, { init: onMac });
  await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
  await page.keyboard.press("Meta+o");
  await expect(label(page)).toHaveAttribute("title", A);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await settle(page);
  await expect(screen(page)).toBeHidden();
  await page.keyboard.press("Meta+,");
  await expect(screen(page)).toBeVisible();
  // The help says macOS and Cmd.
  await expect(rowHelp(page).first()).toHaveText("System matches macOS.");
  await showCategory(page, "Editor");
  await expect(rowHelp(page).first()).toHaveText("Cmd + and Cmd − change it while you write.");
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).focused).toBe(true);
});

test("a browser closing the dialog by itself leaves the app knowing it is closed", async ({
  page,
}) => {
  // Chromium closes a dialog without asking at a second Escape with no
  // click or key in the page between; any browser might.
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await page.evaluate(() => document.querySelector<HTMLDialogElement>("dialog.settings")?.close());
  await expect(screen(page)).toBeHidden();
  await expect.poll(() => isOpen(page)).toBe(false);
  // The shortcuts run again, and the focus is back in the editor.
  await expect.poll(async () => (await activeTab(page)).focused).toBe(true);
  await page.keyboard.press("Control+=");
  expect((await settings(page)).textSize).toBe(18);
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
});

test("the focus goes to the shown category when it opens, and back where it was when it closes", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  // From the editor, with a selection: back to the editor, with it.
  await typeAtEnd(page, " edited");
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Shift+ArrowLeft");
  const before = await activeTab(page);
  expect(before).toMatchObject({ doc: "Original B edited\n", anchor: 17, head: 14, focused: true });
  await page.keyboard.press("Control+,");
  await expect(categoryTab(page, "Appearance")).toBeFocused();
  expect((await activeTab(page)).focused).toBe(false);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toEqual(before);
  // Typing goes on where it was: over the selection.
  await page.keyboard.type("ED");
  expect(await activeTab(page)).toMatchObject({ doc: "Original B ediED\n", head: 16 });

  // It opens on the category last shown, with the focus on it.
  await page.keyboard.press("Control+,");
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "Editor")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await expect(categoryTab(page, "Editor")).toBeFocused();
  await expect(panel(page)).toHaveAccessibleName("Editor");
  // Closed with Close: back to the editor too.
  await control(page, "button", "Close").click();
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).focused).toBe(true);

  // From the strip's button: back to the button.
  await settingsButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(categoryTab(page, "Editor")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settingsButton(page)).toBeFocused();
  expect((await activeTab(page)).focused).toBe(false);

  // From a tab in the tab bar: back to the tab.
  await tab(page, "A.md").focus();
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tab(page, "A.md")).toBeFocused();
  await expectTabs(page, ["A.md", "[B.md •]"]);

  // Reloaded: Appearance again, the first time.
  await restart(page);
  await page.keyboard.press("Control+,");
  await expect(categoryTab(page, "Appearance")).toBeFocused();
});

test("the categories: Up and Down move between them, showing each, round from the last to the first, as do Left, Right, Home and End; Tab goes on to the settings", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.keyboard.press("Control+,");
  /** The category shown, and the focus on its tab, the one Tab stops at. */
  const shows = async (name: CategoryName) => {
    await expect(categoryTab(page, name)).toBeFocused();
    await expect(categoryTab(page, name)).toHaveAttribute("aria-selected", "true");
    await expect(panel(page)).toHaveAccessibleName(name);
    await expect(screen(page).getByRole("heading", { level: 3 })).toHaveText(name);
    expect(
      await screen(page)
        .getByRole("tab")
        .evaluateAll((tabs) => tabs.map((t) => (t as HTMLElement).tabIndex)),
    ).toEqual(CATEGORIES.map((c) => (c === name ? 0 : -1)));
  };
  await shows("Appearance");
  for (const name of ["Editor", "PDF export", "Updates", "Appearance"] as const) {
    await page.keyboard.press("ArrowDown");
    await shows(name);
  }
  for (const name of ["Updates", "PDF export"] as const) {
    await page.keyboard.press("ArrowUp");
    await shows(name);
  }
  await page.keyboard.press("ArrowRight");
  await shows("Updates");
  await page.keyboard.press("ArrowLeft");
  await shows("PDF export");
  await page.keyboard.press("Home");
  await shows("Appearance");
  await page.keyboard.press("End");
  await shows("Updates");
  // A click shows one too.
  await categoryTab(page, "Editor").click();
  await shows("Editor");

  // Tab goes to the category's first setting, and Shift+Tab comes back.
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Smaller")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await shows("Editor");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(control(page, "radio", "A4")).toBeFocused();
  // Nothing changed, and the editor is as it was.
  expect(await settings(page)).toEqual(DEFAULTS);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", focused: true });
});

test("every control works by keyboard alone, and each change applies at once", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+,");
  await expect(categoryTab(page, "Appearance")).toBeFocused();

  // The theme: Tab stops at the chosen one, and the arrow keys move the
  // choice, round from one end to the other.
  await page.keyboard.press("Tab");
  await expect(themeRadio(page, "System")).toBeFocused();
  expect(await pageTheme(page)).toBe("dark");
  await page.keyboard.press("ArrowRight");
  await expect(themeRadio(page, "Light")).toBeFocused();
  await expect(themeRadio(page, "Light")).toBeChecked();
  expect(await pageTheme(page)).toBe("light");
  await page.keyboard.press("ArrowRight");
  await expect(themeRadio(page, "Dark")).toBeChecked();
  expect(await pageTheme(page)).toBe("dark");
  await page.keyboard.press("ArrowRight");
  await expect(themeRadio(page, "System")).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(themeRadio(page, "Dark")).toBeChecked();
  await page.keyboard.press("ArrowLeft");
  await expect(themeRadio(page, "Light")).toBeFocused();
  await expect(themeRadio(page, "Light")).toBeChecked();
  expect(await pageTheme(page)).toBe("light");

  // The two bars: Space flips each, and Enter too.
  await page.keyboard.press("Tab");
  await expect(switchFor(page, "Formatting toolbar")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(switchFor(page, "Formatting toolbar")).not.toBeChecked();
  await page.keyboard.press("Enter");
  await expect(switchFor(page, "Formatting toolbar")).toBeChecked();
  await page.keyboard.press("Space");
  await expect(switchFor(page, "Formatting toolbar")).not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(switchFor(page, "Status bar")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(switchFor(page, "Status bar")).not.toBeChecked();
  // Then Close, and back to the category.
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Close")).toBeFocused();
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+Tab");
  await expect(categoryTab(page, "Appearance")).toBeFocused();

  // Editor. The text size: Smaller and Larger, with Enter and Space, and
  // Reset, before them once the size isn't the default.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Smaller")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sizeShown(page)).toHaveText("14 px");
  await page.keyboard.press("Space");
  await expect(sizeShown(page)).toHaveText("13 px");
  expect(await editors(page)).toMatchObject([{ fontSize: "13px" }]);
  await expect(control(page, "button", "Smaller")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Larger")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sizeShown(page)).toHaveText("14 px");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(control(page, "button", "Reset")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sizeShown(page)).toHaveText("16 px");
  // Reset has gone: the focus is on a button that works.
  await expect(control(page, "button", "Reset")).toHaveCount(0);
  await expect(control(page, "button", "Smaller")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Larger")).toBeFocused();

  // The line width: the keys open its list on the chosen value, move, and
  // choose; Escape closes it, choosing nothing, and leaves the screen open.
  await page.keyboard.press("Tab");
  const width = dropDown(page, "Line width");
  await expect(width).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(width).toHaveAttribute("aria-expanded", "true");
  const active = () =>
    width.evaluate((el) => {
      const id = el.getAttribute("aria-activedescendant");
      return id ? document.getElementById(id)?.textContent : null;
    });
  expect(await active()).toBe("Medium");
  await page.keyboard.press("ArrowDown");
  expect(await active()).toBe("Wide");
  await page.keyboard.press("Enter");
  await expect(list(page)).toHaveCount(0);
  await expect(dropDownValue(page, "Line width")).toHaveText("Wide");
  expect((await settings(page)).lineWidth).toBe("wide");
  await page.keyboard.press("Space");
  expect(await active()).toBe("Wide");
  await page.keyboard.press("End");
  expect(await active()).toBe("Full width");
  await page.keyboard.press("Space");
  await expect(dropDownValue(page, "Line width")).toHaveText("Full width");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  expect(await active()).toBe("Narrow");
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(screen(page)).toBeVisible();
  await expect(width).toBeFocused();
  await expect(dropDownValue(page, "Line width")).toHaveText("Full width");
  // Alt+Down opens it too, and Tab chooses and moves on.
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("ArrowUp");
  expect(await active()).toBe("Wide");
  await page.keyboard.press("Tab");
  await expect(list(page)).toHaveCount(0);
  await expect(dropDownValue(page, "Line width")).toHaveText("Wide");

  // Spell check.
  await expect(switchFor(page, "Spell check")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(switchFor(page, "Spell check")).toBeChecked();
  expect(await editors(page)).toMatchObject([{ spellcheck: "true" }]);

  // PDF export: the page size, and the margins, by a letter.
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+Tab");
  await expect(categoryTab(page, "Editor")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(control(page, "radio", "A4")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(control(page, "radio", "Letter")).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(dropDown(page, "Margins")).toBeFocused();
  await page.keyboard.press("n");
  expect(
    await dropDown(page, "Margins").evaluate(
      (el) => document.getElementById(el.getAttribute("aria-activedescendant") ?? "")?.textContent,
    ),
  ).toBe(NARROW);
  await page.keyboard.press("Enter");
  await expect(dropDownValue(page, "Margins")).toHaveText(NARROW);

  // Updates, in a build that doesn't update itself: nothing to reach but
  // Close.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(categoryTab(page, "PDF export")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(control(page, "button", "Close")).toBeFocused();

  expect(await settings(page)).toEqual({
    theme: "light",
    spellCheck: true,
    textSize: 16,
    lineWidth: "wide",
    pageSize: "letter",
    pageMargins: "narrow",
    formatBar: false,
    statusBar: false,
    checkUpdates: false,
  });
  expect(await kept(page)).toEqual({
    theme: "light",
    spellCheck: "true",
    textSize: "16",
    lineWidth: "wide",
    pageSize: "letter",
    pageMargins: "narrow",
    formatBar: "false",
    statusBar: "false",
    checkUpdates: null,
  });
  await page.keyboard.press("Enter");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", focused: true });
});

test("a drop-down's list: a click chooses, and a click elsewhere, on the screen or outside it, closes it choosing nothing and leaves the screen open", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openSettings(page);
  await showCategory(page, "Editor");
  const width = dropDown(page, "Line width");

  // Opened by a click, on the chosen value, ticked; closed by another.
  await width.click();
  await expect(options(page)).toHaveCount(4);
  await expect(list(page).getByRole("option", { name: "Medium" }).locator("svg")).toHaveCount(1);
  await expect(list(page).locator("svg")).toHaveCount(1);
  await expect(list(page).getByRole("option", { name: "Medium" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await width.click();
  await expect(list(page)).toHaveCount(0);

  // A click on a value chooses it, and the focus stays on the drop-down.
  await chooseFrom(page, "Line width", "Narrow");
  await expect(width).toBeFocused();
  expect((await settings(page)).lineWidth).toBe("narrow");
  // The pointer over a value makes it the active one.
  await width.click();
  await list(page).getByRole("option", { name: "Wide" }).hover();
  await expect(list(page).getByRole("option", { name: "Wide" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // A click elsewhere on the screen closes it, choosing nothing.
  await screen(page).locator(".setting-name", { hasText: "Spell check" }).click();
  await expect(list(page)).toHaveCount(0);
  await expect(dropDownValue(page, "Line width")).toHaveText("Narrow");
  // So does a click outside the screen, which then leaves the screen
  // open; the next one closes it.
  await width.click();
  await expect(list(page)).toBeVisible();
  await page.mouse.click(5, 300);
  await expect(list(page)).toHaveCount(0);
  await settle(page);
  await expect(screen(page)).toBeVisible();
  // The screen scrolling closes it too, and so does the window resizing.
  await width.click();
  await screen(page).locator(".settings-body").evaluate((el) => {
    el.scrollTop = 1;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(list(page)).toHaveCount(0);
  await width.click();
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(list(page)).toHaveCount(0);
  expect((await settings(page)).lineWidth).toBe("narrow");
  await page.mouse.click(5, 300);
  await expect(screen(page)).toBeHidden();
  // Back to the button that opened it.
  await expect(settingsButton(page)).toBeFocused();
});

test("the list opens under its drop-down, or over it where there is no room below, inside the window, and as wide as the drop-down at least", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page);
  await openSettings(page);
  await showCategory(page, "PDF export");
  const box = async (locator: Locator) => {
    const b = await locator.boundingBox();
    if (!b) throw new Error("not drawn");
    return b;
  };
  await dropDown(page, "Margins").click();
  let button = await box(dropDown(page, "Margins"));
  let drawn = await box(list(page));
  expect(drawn.y).toBeGreaterThan(button.y + button.height);
  expect(drawn.width).toBeGreaterThanOrEqual(button.width - 0.5);
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");

  // In a short window, over it, scrolling if it must.
  await page.setViewportSize({ width: 800, height: 260 });
  await showCategory(page, "Editor");
  const width = dropDown(page, "Line width");
  await width.scrollIntoViewIfNeeded();
  await width.click();
  button = await box(width);
  drawn = await box(list(page));
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  expect(drawn.y + drawn.height).toBeLessThanOrEqual(button.y + 0.5);
  // Every value can be reached with the keys.
  await page.keyboard.press("End");
  await expect(list(page).getByRole("option", { name: "Full width" })).toBeInViewport({
    ratio: 1,
  });
  await page.keyboard.press("Enter");
  await expect(dropDownValue(page, "Line width")).toHaveText("Full width");
});

test("a click outside the screen closes it, as Escape does; a press that begins or ends on the screen doesn't", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " typed");
  const before = await activeTab(page);
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  const box = await screen(page).boundingBox();
  if (!box) throw new Error("not drawn");

  // A drag from a row's name to outside the screen.
  await page.mouse.move(box.x + 250, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 3 });
  await page.mouse.up();
  await settle(page);
  await expect(screen(page)).toBeVisible();
  // And one from outside to the screen.
  await page.mouse.move(5, 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 250, box.y + 80, { steps: 3 });
  await page.mouse.up();
  await settle(page);
  await expect(screen(page)).toBeVisible();
  // A click on the screen, anywhere but a control, does nothing.
  await page.mouse.click(box.x + box.width - 60, box.y + box.height - 20);
  await page.mouse.click(box.x + 1, box.y + 1);
  await settle(page);
  await expect(screen(page)).toBeVisible();
  expect(await settings(page)).toEqual(DEFAULTS);

  // A click outside it, above, beside or below: closed, the editor as it was.
  for (const [x, y] of [
    [5, 5],
    [box.x - 5, box.y + 50],
    [box.x + 100, box.y + box.height + 5],
  ]) {
    await page.mouse.click(x, y);
    await expect(screen(page)).toBeHidden();
    expect(await isOpen(page)).toBe(false);
    expect(await activeTab(page)).toEqual(before);
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  await page.keyboard.type("!");
  expect((await activeTab(page)).doc).toBe("Original A typed!\n");
});

test("Smaller and Larger stop at the ends of the list, disabled, and the focus moves to the other; Reset shows only while the size isn't the default", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openSettings(page);
  await showCategory(page, "Editor");
  const sizes: string[] = [];
  await control(page, "button", "Larger").focus();
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Enter");
    sizes.push((await sizeShown(page).textContent()) ?? "");
  }
  expect(sizes).toEqual(["18 px", "20 px", "24 px", "28 px", "32 px"]);
  await expect(control(page, "button", "Larger")).toBeDisabled();
  await expect(control(page, "button", "Smaller")).toBeFocused();
  await expect(control(page, "button", "Reset")).toBeVisible();
  expect(await editors(page)).toMatchObject([{ fontSize: "32px" }]);

  sizes.length = 0;
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press("Enter");
    sizes.push((await sizeShown(page).textContent()) ?? "");
  }
  expect(sizes).toEqual([
    "28 px",
    "24 px",
    "20 px",
    "18 px",
    "16 px",
    "14 px",
    "13 px",
    "12 px",
    "11 px",
    "10 px",
  ]);
  await expect(control(page, "button", "Smaller")).toBeDisabled();
  await expect(control(page, "button", "Larger")).toBeFocused();
  expect(await editors(page)).toMatchObject([{ fontSize: "10px" }]);
  // With the pointer too; a click on a disabled button does nothing.
  await control(page, "button", "Smaller").click({ force: true });
  await expect(sizeShown(page)).toHaveText("10 px");
  // Reset is before the steps, so they don't move as it comes and goes.
  const larger = await control(page, "button", "Larger").boundingBox();
  await control(page, "button", "Reset").click();
  await expect(sizeShown(page)).toHaveText("16 px");
  await expect(control(page, "button", "Reset")).toHaveCount(0);
  await expect(control(page, "button", "Smaller")).toBeEnabled();
  await expect(control(page, "button", "Larger")).toBeEnabled();
  expect(await control(page, "button", "Larger").boundingBox()).toEqual(larger);
  expect(await editors(page)).toMatchObject([{ fontSize: "16px" }]);
  // At the default by another way, the shortcut's: no Reset either.
  await control(page, "button", "Larger").click();
  await expect(control(page, "button", "Reset")).toBeVisible();
  await control(page, "button", "Smaller").click();
  await expect(control(page, "button", "Reset")).toHaveCount(0);
});

test("a switch flips with a click anywhere on it, on Off or on On", async ({ page }) => {
  errors = await start(page);
  await openTab(page, A);
  await openSettings(page);
  const bar = switchFor(page, "Status bar");
  const box = await bar.boundingBox();
  if (!box) throw new Error("not drawn");
  // On: a click on On, then on Off, then in the middle.
  await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
  await expect(bar).not.toBeChecked();
  expect((await settings(page)).statusBar).toBe(false);
  await page.mouse.click(box.x + 8, box.y + box.height / 2);
  await expect(bar).toBeChecked();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(bar).not.toBeChecked();
  await expect(page.locator(".status-bar")).toHaveCount(0);
  await bar.click();
  await expect(bar).toBeChecked();
  await expect(page.locator(".status-bar")).toBeVisible();
});

test("what the screen changes is kept across a reload, and shown when it opens again", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  await openSettings(page);
  await themeRadio(page, "Dark").check();
  await switchFor(page, "Formatting toolbar").uncheck();
  await switchFor(page, "Status bar").uncheck();
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await control(page, "button", "Larger").click();
  await switchFor(page, "Spell check").check();
  await chooseFrom(page, "Line width", "Narrow");
  await showCategory(page, "PDF export");
  await control(page, "radio", "Letter").check();
  await chooseFrom(page, "Margins", NARROW);
  // Kept as each is changed, not when the screen closes.
  const changed = {
    theme: "dark",
    spellCheck: "true",
    textSize: "20",
    lineWidth: "narrow",
    pageSize: "letter",
    pageMargins: "narrow",
    formatBar: "false",
    statusBar: "false",
    checkUpdates: null,
  };
  expect(await kept(page)).toEqual(changed);

  // Reloaded with the screen still open: the app starts with it closed.
  await restart(page);
  await expect(screen(page)).toBeHidden();
  expect(await pageTheme(page)).toBe("dark");
  await openSettings(page);
  await expect(themeRadio(page, "Dark")).toBeChecked();
  await expect(switchFor(page, "Formatting toolbar")).not.toBeChecked();
  await expect(switchFor(page, "Status bar")).not.toBeChecked();
  await showCategory(page, "Editor");
  await expect(sizeShown(page)).toHaveText("20 px");
  await expect(switchFor(page, "Spell check")).toBeChecked();
  await expect(dropDownValue(page, "Line width")).toHaveText("Narrow");
  await expect(control(page, "button", "Reset")).toBeVisible();
  await showCategory(page, "PDF export");
  await expect(control(page, "radio", "Letter")).toBeChecked();
  await expect(dropDownValue(page, "Margins")).toHaveText(NARROW);

  // Changed back, and reloaded again.
  await control(page, "radio", "A4").check();
  await chooseFrom(page, "Margins", NORMAL);
  await showCategory(page, "Editor");
  await control(page, "button", "Reset").click();
  await switchFor(page, "Spell check").uncheck();
  await chooseFrom(page, "Line width", "Medium");
  await showCategory(page, "Appearance");
  await themeRadio(page, "System").check();
  await switchFor(page, "Formatting toolbar").check();
  await switchFor(page, "Status bar").check();
  await closeSettings(page);
  await restart(page);
  expect(await settings(page)).toEqual(DEFAULTS);
  expect(await pageTheme(page)).toBe("light");
  expect(await kept(page)).toEqual({
    theme: "system",
    spellCheck: "false",
    textSize: "16",
    lineWidth: "medium",
    pageSize: "a4",
    pageMargins: "normal",
    formatBar: "true",
    statusBar: "true",
    checkUpdates: null,
  });
});

test("no shortcut runs while the screen is open, and nothing typed reaches the editor", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  // An edit to undo, and one undone, to redo.
  await typeAtEnd(page, " edited");
  await page.keyboard.press("Enter");
  await page.keyboard.type("more");
  await page.keyboard.press("Control+z");
  await expectTabs(page, ["A.md", "[B.md •]"]);
  const before = await activeTab(page);
  expect(before.undo).toBeGreaterThan(0);
  expect(before.redo).toBeGreaterThan(0);
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();

  // An open's pick and a save's are waiting, if any were to start.
  await page.evaluate((path) => window.rustModel.openPicks.push(path), C);
  await savePick(page, "/fake/Copy.md");
  for (const keys of [
    "Control+n",
    "Control+o",
    "Control+s",
    "Control+Shift+s",
    "Control+w",
    "Control+Shift+T",
    "Control+Tab",
    "Control+Shift+Tab",
    "Control+PageUp",
    "Control+Shift+PageUp",
    "Control+1",
    "Control+=",
    "Control+NumpadAdd",
    "Control+-",
    "Control+0",
    // Its own: it doesn't close the screen, or open a second.
    "Control+,",
    // The editor's own, which it must not hear of: undo and redo.
    "Control+z",
    "Control+y",
    "Control+Shift+z",
    // And keys that would change its text.
    "Backspace",
    "Delete",
    "Control+Backspace",
  ])
    await page.keyboard.press(keys);
  await page.keyboard.type("typed");
  await settle(page);
  // From each kind of control in turn, since the browsers differ in what a
  // key does by where the focus is: a category, a button, a switch, a
  // radio button, a drop-down with its list open, and Close.
  const each: [CategoryName, Locator][] = [
    ["Editor", categoryTab(page, "Editor")],
    ["Editor", control(page, "button", "Larger")],
    ["Editor", switchFor(page, "Spell check")],
    ["PDF export", control(page, "radio", "A4")],
    ["PDF export", control(page, "button", "Close")],
  ];
  for (const [category, focused] of each) {
    await showCategory(page, category);
    await focused.focus();
    for (const keys of ["Control+z", "Control+y", "Backspace", "Delete", "x"])
      await page.keyboard.press(keys);
  }
  await showCategory(page, "Editor");
  await dropDown(page, "Line width").click();
  await expect(list(page)).toBeVisible();
  for (const keys of ["Control+z", "Control+y", "Backspace", "Delete", "x", "Control+s"])
    await page.keyboard.press(keys);
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await settle(page);

  await expect(screen(page)).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await expectTabs(page, ["A.md", "[B.md •]"]);
  const model = await rust(page);
  expect(model.writes).toEqual([]);
  expect(model.closes).toEqual([]);
  expect(model.reopens).toEqual([]);
  expect(model.openPicks).toEqual([C]);
  expect(model.savePicks).toEqual(["/fake/Copy.md"]);
  expect(model.documents.map(({ path }) => path)).toEqual([A, B]);
  expect(await settings(page)).toEqual(DEFAULTS);
  await expect(sizeShown(page)).toHaveText("16 px");

  // Closed: the editor is as it was, and the shortcuts run again.
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toEqual(before);
  await page.keyboard.press("Control+=");
  expect((await settings(page)).textSize).toBe(18);
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["[A.md]", "B.md •"]);
  await page.keyboard.press("Control+o");
  await expectTabs(page, ["A.md", "B.md •", "[C.md]"]);
});

test("the editor's text, selection and undo history are unchanged after the screen closes, whatever it changed", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " one");
  await openTab(page, B);
  // Two undo steps, and a selection.
  await typeAtEnd(page, " two");
  await page.keyboard.press("Enter");
  await page.keyboard.type("three");
  await page.keyboard.press("Shift+Home");
  await mark(page);
  const before = await editors(page);
  expect(before).toMatchObject([
    { doc: "Original A one\n", shown: false, undo: 1 },
    { doc: "Original B two\nthree\n", shown: true, anchor: 20, head: 15 },
  ]);
  expect(before[1].undo).toBeGreaterThanOrEqual(2);

  await page.keyboard.press("Control+,");
  await themeRadio(page, "Dark").check();
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await control(page, "button", "Larger").click();
  await switchFor(page, "Spell check").check();
  await showCategory(page, "PDF export");
  await control(page, "radio", "Letter").check();
  await chooseFrom(page, "Margins", NARROW);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();

  // Both tabs: the same text, selection and history, in the same views.
  const after = await editors(page);
  expect(after).toEqual(
    before.map((editor) => ({
      ...editor,
      spellcheck: "true",
      fontSize: "20px",
      marked: true,
    })),
  );
  expect(await activeTab(page)).toMatchObject({ focused: true, anchor: 20, head: 15 });
  await expectTabs(page, ["A.md •", "[B.md •]"]);
  // Nothing was saved, closed or opened for it.
  const model = await rust(page);
  expect(model.writes).toEqual([]);
  expect(model.closes).toEqual([]);
  expect(model.documents.map(({ path }) => path)).toEqual([A, B]);

  // Undo undoes this tab's own edits, as many steps as it had, and the
  // other tab's are left alone.
  for (let i = 0; i < before[1].undo; i += 1) await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Original B\n");
  await expect(marker(page)).toBeHidden();
  await page.keyboard.press("Control+y");
  expect((await activeTab(page)).doc).not.toBe("Original B\n");
  expect((await editors(page))[0]).toMatchObject({ doc: "Original A one\n", undo: 1 });
});

/**
 * Each colour of the screen, as computed: the chosen ones, in rgb() as the
 * browser gives them.
 */
const LOOK = {
  light: {
    background: "rgb(255, 255, 255)",
    text: "rgb(43, 43, 43)",
    border: "rgb(217, 217, 221)",
    side: "rgb(246, 246, 247)",
    divider: "rgb(227, 227, 230)",
    muted: "rgb(105, 105, 105)",
    chosenCategory: "rgb(233, 233, 236)",
    accent: "rgb(15, 108, 189)",
    control: "rgb(239, 239, 241)",
    controlOn: "rgb(255, 255, 255)",
    scrim: "rgba(20, 20, 25, 0.28)",
    scheme: "light",
  },
  dark: {
    background: "rgb(43, 43, 43)",
    text: "rgb(227, 227, 227)",
    border: "rgb(69, 69, 69)",
    side: "rgb(36, 36, 36)",
    divider: "rgb(58, 58, 58)",
    muted: "rgb(166, 166, 166)",
    chosenCategory: "rgb(54, 54, 54)",
    accent: "rgb(98, 171, 245)",
    control: "rgb(56, 56, 56)",
    controlOn: "rgb(77, 77, 77)",
    scrim: "rgba(0, 0, 0, 0.5)",
    scheme: "dark",
  },
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the screen is in its chosen colours, and every piece of its text reaches WCAG AA contrast, 4.5:1, in each category, with a list open and under the pointer`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme });
    errors = await start(page, { init: onWindows });
    await openTab(page, A);
    await openSettings(page);

    const colours = await screen(page).evaluate((el) => {
      const style = (selector: string) => {
        const found = el.querySelector(selector);
        if (!found) throw new Error(`no ${selector}`);
        return getComputedStyle(found);
      };
      const own = getComputedStyle(el);
      return {
        background: own.backgroundColor,
        text: own.color,
        border: own.borderTopColor,
        side: style(".settings-side").backgroundColor,
        divider: style(".settings-side").borderRightColor,
        muted: style('[role="tab"][aria-selected="false"]').color,
        chosenCategory: style('[role="tab"][aria-selected="true"]').backgroundColor,
        accent: style('[role="tab"][aria-selected="true"] svg').color,
        control: style(".setting-switch").backgroundColor,
        controlOn: style('.setting-switch[aria-checked="true"] span:last-child').backgroundColor,
        scrim: getComputedStyle(el, "::backdrop").backgroundColor,
        scheme: own.colorScheme,
        fontSize: own.fontSize,
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
      };
    });
    expect(colours).toEqual({ ...LOOK[theme], fontSize: "14px", width: 720, height: 350 });

    const lowest: number[] = [];
    /**
     * Every piece of the screen's text, AA, but a disabled control's: then,
     * on Windows, the symbols of the window's buttons it draws over the
     * title bar's (src/WindowButtons.tsx), on the title bar's colour.
     */
    const readable = async (expected: string[]) => {
      const texts = await textContrasts(screen(page));
      expect(texts.map((t) => t.text)).toEqual([...expected, "\ue921", "\ue922", "\ue8bb"]);
      const disabled = await screen(page)
        .locator(":disabled, [aria-disabled='true']")
        .evaluateAll((els) => els.flatMap((el) => [...el.querySelectorAll("*"), el].map((e) => e.textContent)));
      for (const t of texts) {
        if (disabled.includes(t.text)) continue;
        expect(t.ratio, JSON.stringify(t.text)).toBeGreaterThanOrEqual(4.5);
        lowest.push(t.ratio);
      }
    };
    const side = ["Settings", ...CATEGORIES];
    const onOff = ["Off", "On"];
    // Appearance, with another category under the pointer.
    await categoryTab(page, "Editor").hover();
    await readable([
      ...side,
      "Appearance",
      "Theme",
      "System matches Windows.",
      "System",
      "Light",
      "Dark",
      "Formatting toolbar",
      "Bold, lists, links and headings above your text.",
      ...onOff,
      "Status bar",
      "Cursor position and word count along the bottom.",
      ...onOff,
    ]);
    // Editor, with Reset showing and the line width's list open, a value
    // active in it, and the text size's step under the pointer.
    await showCategory(page, "Editor");
    await control(page, "button", "Larger").click();
    await control(page, "button", "Smaller").hover();
    await dropDown(page, "Line width").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await readable([
      ...side,
      "Editor",
      "Text size",
      "Ctrl + and Ctrl − change it while you write.",
      "Reset",
      "18",
      " px",
      "Line width",
      "How far a line runs before it wraps.",
      "Medium",
      "Narrow",
      "Medium",
      "Wide",
      "Full width",
      "Spell check",
      "Underlines words that may be misspelled.",
      ...onOff,
    ]);
    await page.keyboard.press("Escape");
    // PDF export.
    await showCategory(page, "PDF export");
    await readable([...side, "PDF export", "Page size", "A4", "Letter", "Margins", NORMAL]);
    // Updates, in a build that doesn't update itself: its disabled
    // controls are exempt (e2e/updateSettings.spec.ts measures the rest).
    await showCategory(page, "Updates");
    await expect(rowNames(page).first()).toHaveText("AnotherMD 0.1.0");
    await readable([
      ...side,
      "Updates",
      "AnotherMD 0.1.0",
      "Updates aren't available in this build.",
      "Check for updates",
      "Check when AnotherMD starts",
      ...onOff,
    ]);
    console.log(
      `[${testInfo.project.name}] ${theme} settings screen contrast: lowest ${Math.min(...lowest)}`,
    );
  });

test("the screen fits the default window, 800 by 600, with nothing to scroll and Close in view, in every category", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page);
  await openSettings(page);
  // 720 by 350, in the middle of the window.
  expect(await screen(page).boundingBox()).toEqual({ x: 40, y: 125, width: 720, height: 350 });
  for (const name of CATEGORIES) {
    await showCategory(page, name);
    await expect(control(page, "button", "Close")).toBeInViewport({ ratio: 1 });
    expect(
      await screen(page).evaluate((el) =>
        [el, ...el.querySelectorAll(".settings-side, .settings-body")].map(
          (part) => part.scrollHeight > part.clientHeight || part.scrollWidth > part.clientWidth,
        ),
      ),
    ).toEqual([false, false, false]);
    for (const each of await panel(page).locator("button, [role='radio'], output").all())
      await expect(each).toBeInViewport({ ratio: 1 });
  }
  await expect(control(page, "button", "Check for updates")).toBeInViewport({ ratio: 1 });
});

test("in a window narrower than about 760 pixels the categories are a row across the top, and at 400 by 300 nothing is cut off: the right side scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 600 });
  errors = await start(page);
  await openSettings(page);
  /** Where each part is: the categories' tops, the settings', and Close's. */
  const layout = () =>
    screen(page).evaluate((el) => {
      const box = (selector: string) => {
        const found = el.querySelector(selector);
        if (!found) throw new Error(`no ${selector}`);
        return found.getBoundingClientRect();
      };
      const tabs = [...el.querySelectorAll('[role="tab"]')].map((t) => t.getBoundingClientRect());
      const dialog = el.getBoundingClientRect();
      return {
        dialog: { left: dialog.left, right: dialog.right, top: dialog.top, bottom: dialog.bottom },
        tabTops: [...new Set(tabs.map((t) => Math.round(t.top)))].length,
        tabsAbove: tabs.every((t) => t.bottom <= box(".settings-body").top),
        tabsLeft: tabs.every((t) => t.right <= box(".settings-body").left + 0.5),
        titleShown: getComputedStyle(el.querySelector(".settings-title") ?? el).display !== "none",
        closeTopRight:
          box(".settings-close").top - dialog.top < 20 && dialog.right - box(".settings-close").right < 20,
        sideways: [el, ...el.querySelectorAll(".settings-side, .settings-body")].some(
          (part) => part.scrollWidth > part.clientWidth,
        ),
      };
    });
  // At 760, the side.
  expect(await layout()).toMatchObject({ tabsLeft: true, titleShown: true, closeTopRight: true });
  // Narrower: a row across the top, under the title, with Close at the right.
  await page.setViewportSize({ width: 740, height: 600 });
  expect(await layout()).toMatchObject({
    tabTops: 1,
    tabsAbove: true,
    titleShown: false,
    closeTopRight: true,
    sideways: false,
  });

  // 400 by 300, the default window at 200% text: inside the window, every
  // category and Close in view, and the right side scrolls to each control.
  await page.setViewportSize({ width: 400, height: 300 });
  const small = await layout();
  expect(small).toMatchObject({ tabsAbove: true, closeTopRight: true, sideways: false });
  expect(small.dialog.left).toBeGreaterThanOrEqual(0);
  expect(small.dialog.right).toBeLessThanOrEqual(400);
  expect(small.dialog.top).toBeGreaterThanOrEqual(0);
  expect(small.dialog.bottom).toBeLessThanOrEqual(300);
  for (const name of CATEGORIES) await expect(categoryTab(page, name)).toBeInViewport({ ratio: 1 });
  await expect(control(page, "button", "Close")).toBeInViewport({ ratio: 1 });
  for (const name of CATEGORIES) {
    await showCategory(page, name);
    const body = panel(page);
    for (const each of await body.locator(".setting-row").all()) {
      await each.scrollIntoViewIfNeeded();
      await expect(each).toBeInViewport({ ratio: 1 });
    }
    if (name === "Editor")
      expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  }
  // Each control works there.
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await expect(sizeShown(page)).toHaveText("18 px");
  await switchFor(page, "Spell check").click();
  await expect(switchFor(page, "Spell check")).toBeChecked();
  await chooseFrom(page, "Line width", "Wide");
  await control(page, "button", "Close").click();
  await expect(screen(page)).toBeHidden();
});

test("at 200% text size (the browser's own, 32 pixels), the screen grows with it and puts its categories across the top: nothing is cut off, and every setting can be reached and works", async ({
  page,
  browserName,
}) => {
  // Playwright sets the browser's text size in Chromium only, through its
  // DevTools protocol, as a user's setting does: rem and the media
  // query's em both follow it.
  test.skip(browserName !== "chromium", "the text size is set through Chromium's DevTools");
  await page.setViewportSize({ width: 1100, height: 680 });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
  errors = await start(page);
  await openSettings(page);
  expect(await screen(page).evaluate((el) => getComputedStyle(el).fontSize)).toBe("28px");
  const drawn = await screen(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const body = el.querySelector(".settings-body")?.getBoundingClientRect();
    const tabs = [...el.querySelectorAll('[role="tab"]')].map((t) => t.getBoundingClientRect());
    return {
      inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      across: !!body && tabs.every((t) => t.bottom <= body.top),
      sideways: [el, ...el.querySelectorAll(".settings-side, .settings-body")].some(
        (part) => part.scrollWidth > part.clientWidth,
      ),
    };
  });
  expect(drawn).toEqual({ inside: true, across: true, sideways: false });
  for (const name of CATEGORIES) await expect(categoryTab(page, name)).toBeInViewport({ ratio: 1 });
  await expect(control(page, "button", "Close")).toBeInViewport({ ratio: 1 });
  for (const name of CATEGORIES) {
    await showCategory(page, name);
    for (const each of await panel(page).locator(".setting-row").all()) {
      await each.scrollIntoViewIfNeeded();
      await expect(each).toBeInViewport({ ratio: 1 });
    }
  }
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await expect(sizeShown(page)).toHaveText("18 px");
  await chooseFrom(page, "Line width", "Wide");
  await expect(list(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
});

test("Windows' high contrast (forced colours): the chosen category, theme and half of Off and On are in the system's highlight, and each control has its border", async ({
  page,
  browserName,
}) => {
  // Playwright emulates forced colours in Chromium only, which is what
  // Windows' WebView2 is.
  test.skip(browserName !== "chromium", "forced colours are Chromium's");
  await page.emulateMedia({ forcedColors: "active" });
  errors = await start(page);
  await openSettings(page);
  const look = await screen(page).evaluate((el) => {
    const style = (selector: string) => {
      const found = el.querySelector(selector);
      if (!found) throw new Error(`no ${selector}`);
      return getComputedStyle(found);
    };
    const highlight = (() => {
      const probe = document.createElement("span");
      probe.style.setProperty("forced-color-adjust", "none");
      probe.style.setProperty("color", "Highlight");
      el.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    })();
    return {
      highlight,
      chosenTab: style('[role="tab"][aria-selected="true"]').backgroundColor,
      otherTab: style('[role="tab"][aria-selected="false"]').backgroundColor,
      chosenTheme: style('[role="radio"][aria-checked="true"]').backgroundColor,
      otherTheme: style('[role="radio"][aria-checked="false"]').backgroundColor,
      on: style('.setting-switch[aria-checked="true"] span:last-child').backgroundColor,
      off: style('.setting-switch[aria-checked="true"] span:first-child').backgroundColor,
      borders: [".setting-segments", ".setting-switch", ".settings-tabs button"].map(
        (selector) => style(selector).borderTopWidth,
      ),
    };
  });
  expect(look.chosenTab).toBe(look.highlight);
  expect(look.chosenTheme).toBe(look.highlight);
  expect(look.on).toBe(look.highlight);
  expect(look.otherTab).not.toBe(look.highlight);
  expect(look.otherTheme).not.toBe(look.highlight);
  expect(look.off).not.toBe(look.highlight);
  expect(look.borders).toEqual(["1px", "1px", "1px"]);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
});

test("while the prompt asks a question, neither Ctrl+, nor the button opens the screen", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " mine");
  await page.evaluate((path) => (window.rustModel.files[path] = "Changed outside\n"), A);
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toBeVisible();
  await expect(prompt(page)).toContainText("has changed on disk");

  await page.keyboard.press("Control+,");
  await page.keyboard.press("Control+=");
  await settle(page);
  await expect(screen(page)).toBeHidden();
  expect(await isOpen(page)).toBe(false);
  expect(await settings(page)).toEqual(DEFAULTS);
  // The button is under the prompt, inert: a click doesn't reach it, and
  // it can't take the focus.
  await expect(settingsButton(page).click({ timeout: 500 })).rejects.toThrow();
  expect(
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>(".settings-button");
      button?.focus();
      return document.activeElement === button;
    }),
  ).toBe(false);
  await settle(page);
  expect(await isOpen(page)).toBe(false);

  // Answered: the screen opens again, and nothing was written meanwhile.
  await prompt(page).getByRole("button", { name: "Cancel" }).click();
  await expect(prompt(page)).toBeHidden();
  expect((await rust(page)).files[A]).toBe("Changed outside\n");
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
});

// Orders in which something else happens while the screen is open, or as
// it opens or closes. In each, nothing typed is lost, nothing is closed or
// written without asking, and the focus ends where typing goes.

test("a question that comes while the screen is open is asked over it, and the screen is still there once it is answered", async ({
  page,
}) => {
  // The window is asked to close with a tab whose text can't be kept and
  // whose file has gone: the App's own question (as menuExit.spec.ts).
  errors = await start(page, { init: [controlCalls, fullDisk] });
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  const before = await activeTab(page);
  await page.keyboard.press("Control+,");
  await themeRadio(page, "Dark").check();
  await expect(themeRadio(page, "Dark")).toBeFocused();

  await page.evaluate((path) => {
    delete window.rustModel.files[path];
  }, A);
  await answer(page, "save");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
  await waitForQuestions(page, 1);
  await expect(prompt(page)).toBeVisible();
  await expect(prompt(page)).toContainText("is no longer on disk");
  // The prompt is on top, with its safe answer focused; the screen is
  // under it, and its controls can't be used meanwhile.
  await expect(prompt(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await page.keyboard.press("Control+,");
  await page.keyboard.press("Control+=");
  // A click outside both is the prompt's, which only an answer closes:
  // the screen stays under it.
  await page.mouse.click(5, 5);
  await settle(page);
  await expect(prompt(page)).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  // Escape answers the question, safely, and leaves the screen open.
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toBeHidden();
  await expect(screen(page)).toBeVisible();
  // The status line, in the status bar: not the screen's own.
  await expect(page.locator(".status")).toContainText("Save cancelled");
  const model = await rust(page);
  expect(model.closed).toBe(false);
  expect(model.writes.filter((write) => write.result === A)).toEqual([]);
  expect(await settings(page)).toEqual({ ...DEFAULTS, theme: "dark" });

  // The screen works as before, with the focus back on its control.
  await expect(themeRadio(page, "Dark")).toBeFocused();
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  expect((await settings(page)).textSize).toBe(18);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toEqual(before);
  await page.keyboard.type("!");
  expect((await activeTab(page)).doc).toBe("Original A edited!\n");
});

test("a file a second launch hands over while the screen is open opens behind it, and closing the screen gives its editor the focus", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await showCategory(page, "Editor");
  await control(page, "button", "Larger").click();
  await switchFor(page, "Spell check").check();

  expect(await page.evaluate((path) => window.rustModel.launch(path), B)).toBe("told");
  await expectTabs(page, ["A.md •", "[B.md]"]);
  // The screen keeps the focus, and typing reaches neither editor.
  await expect(screen(page)).toBeVisible();
  await expect(switchFor(page, "Spell check")).toBeFocused();
  await page.keyboard.type("x");
  // The tab opened under the screen has the settings changed before it.
  expect(await editors(page)).toMatchObject([
    { doc: "Original A edited\n", shown: false, fontSize: "18px", spellcheck: "true" },
    { doc: "Original B\n", shown: true, fontSize: "18px", spellcheck: "true" },
  ]);

  // Closed: the focus goes to the tab that is active now, not the one
  // that had it, which is hidden.
  await control(page, "button", "Close").click();
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("new ");
  expect(await editors(page)).toMatchObject([
    { doc: "Original A edited\n" },
    { doc: "new Original B\n" },
  ]);
  await expectTabs(page, ["A.md •", "[B.md •]"]);
});

test("a tab opened under the screen from no tabs gets the focus when the screen closes", async ({
  page,
}) => {
  errors = await start(page);
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  expect(await page.evaluate((path) => window.rustModel.launch(path), A)).toBe("told");
  await expectTabs(page, ["[A.md]"]);
  await expect(categoryTab(page, "Appearance")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  await expect.poll(async () => (await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("typed ");
  expect((await activeTab(page)).doc).toBe("typed Original A\n");
});

test("keys pressed as the screen closes go to the editor, at the caret, and none is lost", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " and");
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  // Escape and the next keys with nothing between them.
  await page.keyboard.press("Escape");
  await page.keyboard.type(" more");
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A and more\n",
    head: 19,
    focused: true,
  });
  // And as it opens: the keys after Ctrl+, go to the screen, not the text.
  await page.keyboard.press("Control+,");
  await page.keyboard.type("lost?");
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect((await activeTab(page)).doc).toBe("Original A and more\n");
  await page.keyboard.type("!");
  expect((await activeTab(page)).doc).toBe("Original A and more!\n");
});

test("opened again straight after Escape or Close, it stays open: the dialog's late close event doesn't shut it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  // By hand, as fast as the keys go. The dialog's `close` event comes a
  // task after it closed, which can be after the next Ctrl+, opened it.
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Control+,");
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  await settle(page);
  await expect(screen(page)).toBeVisible();
  expect(await isOpen(page)).toBe(true);
  await expect(categoryTab(page, "Appearance")).toBeFocused();
  // With Close, and Enter on it.
  for (let i = 0; i < 3; i += 1) {
    await control(page, "button", "Close").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+,");
  }
  await settle(page);
  await expect(screen(page)).toBeVisible();
  await expect(categoryTab(page, "Appearance")).toBeFocused();

  // Closed and opened again inside one task, which no key can do: the
  // page never draws it closed, so it is simply still open, once, and
  // closes as usual.
  for (const close of ["cancel", "click"]) {
    await page.evaluate((close) => {
      const dialog = document.querySelector<HTMLDialogElement>("dialog.settings");
      if (close === "cancel")
        dialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
      else [...(dialog?.querySelectorAll("button") ?? [])].at(-1)?.click();
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: ",", code: "Comma", ctrlKey: true, bubbles: true }),
      );
    }, close);
    await settle(page);
    await expect(screen(page)).toBeVisible();
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    expect(await isOpen(page)).toBe(true);
    expect(
      await screen(page).evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await isOpen(page)).toBe(false);
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", focused: true });
});

test("opened twice at once, by the button and the key, it is one screen, which one Escape closes", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(".settings-button");
    button?.click();
    button?.click();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", code: "Comma", ctrlKey: true, bubbles: true }),
    );
  });
  await expect(screen(page)).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await isOpen(page)).toBe(false);
  // Opened and closed in the same task: closed, with no error.
  await page.evaluate(async (url) => {
    const { settingsScreen } = (await import(url)) as typeof import("../src/Settings.tsx");
    settingsScreen.open();
    settingsScreen.close();
    settingsScreen.close();
  }, "/src/Settings.tsx");
  await settle(page);
  await expect(screen(page)).toBeHidden();
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
});
