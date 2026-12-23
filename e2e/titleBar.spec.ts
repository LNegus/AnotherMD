import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, fullDisk } from "./appKeep.ts";
import {
  A,
  answer,
  B,
  expectAsked,
  expectTabs,
  FILES,
  label,
  lines,
  newTab,
  openTab,
  prompt,
  restart,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { FOLDED_LABEL_TEXT, menubar, menuTitle, openMenus } from "./menus.ts";
import { installRecent } from "./recentModel.ts";
import { answerPrompt, fileAt, outside } from "./outsideTabs.ts";
import { installRust, rust } from "./rust.ts";
import { openSettings, screen } from "./settingsScreen.ts";

// The title bar on Windows: the title row is the window's title bar
// (src/TitleRow.tsx), with Windows' own Minimise, Maximise and Close at its
// end (src/WindowButtons.tsx), in the app's chosen look. What it checks,
// with the page told it runs on Windows (`navigator.platform`): the
// buttons' sizes, places, symbols,
// names and colours at rest, under the pointer and pressed, and as Rust's
// own window over Maximise says on Windows 11 (`maximise` notices); that
// they're not in the Tab order and don't take the focus; the caption that
// Windows drags (`app-region`); a window that isn't active; what each
// button asks Tauri, and that Close is the same close as File > Exit's and
// the system's, asking about unsaved text and keeping every tab; the system
// menu from a right-click and Alt+Space; the dialogs under the title bar,
// with the window's buttons still working over them and the menus out of
// reach; AA contrast in both themes, 200% and high contrast. On macOS and
// Linux nothing changes (e2e/windowTop.spec.ts). In the real App on the
// model of the Rust commands (e2e/rust.ts).
//
// Not tested here: what Windows does itself (dragging, snapping, snap
// layouts, the system menu's own items, Alt+F4, resizing at the edges,
// two screens), which no browser can show; src-tauri/src/title_bar.rs
// tests Rust's window over Maximise and the system menu on Windows, in the
// Windows workflow; the rest is for a person to check on Windows.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The page told it runs on Windows, before it starts. */
const onWindows = () => Object.defineProperty(navigator, "platform", { get: () => "Win32" });

const FOLDER = "/Users/me/trips";
const NOTES = `${FOLDER}/trip-notes.md`;
const BUDGET = `${FOLDER}/budget-2026.md`;
const TRIP = {
  [NOTES]: "# Trip notes\n\nWe leave on **Friday**.\n",
  [BUDGET]: "# Budget\n",
};

/** The App on Windows in `theme`, with the notes and the budget open, the notes active. */
async function startOnWindows(page: Page, theme: "light" | "dark" = "light") {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...TRIP });
  await installRecent(page, [NOTES, BUDGET]);
  await page.addInitScript(onWindows);
  await page.addInitScript((theme) => localStorage.setItem("anothermd.theme", theme), theme);
  await page.goto("/");
  await expect(menubar(page)).toBeVisible();
  await page.waitForFunction(() => window.rustModel.listeners > 0);
  await openTab(page, BUDGET);
  await openTab(page, NOTES);
}

/** The active tab's text. */
const editor = (page: Page) => page.locator(".cm-content:visible");
const buttons = (page: Page) => page.locator(".window-button");
const minimise = (page: Page) => page.getByRole("button", { name: "Minimise", exact: true });
const maximise = (page: Page) =>
  page.getByRole("button", { name: /^(Maximise|Restore)$/ });
const close = (page: Page) => page.getByRole("button", { name: "Close", exact: true });

/** Where `selector`'s first element is, and how big. */
const box = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });

/** `selector`'s `nth` element's computed `properties`. */
const style = (page: Page, selector: string, properties: string[], nth = 0) =>
  page.locator(selector).nth(nth).evaluate(
    (element, properties) =>
      Object.fromEntries(properties.map((p) => [p, getComputedStyle(element).getPropertyValue(p)])),
    properties,
  );

/** A theme's colour, as the page computes it. */
const colour = (page: Page, property: string) =>
  page.evaluate((property) => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = `var(${property})`;
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, property);

/** The caption Windows drags by: `app-region`, where the browser has it. */
const region = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    const css = getComputedStyle(element);
    return css.getPropertyValue("app-region") || css.getPropertyValue("-webkit-app-region") || null;
  });

const TRANSPARENT = "rgba(0, 0, 0, 0)";

for (const [width, height] of [
  [1100, 680],
  [800, 600],
] as const)
  test(`at ${width} by ${height}, Minimise, Maximise and Close are Windows' own: 46 by 32, flush with the top and right edges, with Windows' symbols, names and tooltips`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await startOnWindows(page);
    await page.mouse.move(width / 2, height - 100);

    const row = await box(page, ".title-row");
    expect(row).toMatchObject({ top: 0, left: 0, width, height: 32 });
    const places = await buttons(page).evaluateAll((all) =>
      all.map((button) => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return { left, top, width, height };
      }),
    );
    expect(places).toEqual([
      { left: width - 138, top: 0, width: 46, height: 32 },
      { left: width - 92, top: 0, width: 46, height: 32 },
      { left: width - 46, top: 0, width: 46, height: 32 },
    ]);
    // Windows' own symbols, at 10 pixels, centred in the 32-pixel row.
    expect(await buttons(page).evaluateAll((all) => all.map((b) => b.textContent))).toEqual([
      "",
      "",
      "",
    ]);
    // WebKit writes the names unquoted.
    const font = await style(page, ".window-button", ["font-family"]);
    expect(font["font-family"].replaceAll('"', "")).toBe("Segoe Fluent Icons, Segoe MDL2 Assets");
    expect(
      await style(page, ".window-button", [
        "font-size",
        "line-height",
        "padding-left",
        "border-top-width",
        "border-top-left-radius",
        "background-color",
        "color",
      ]),
    ).toEqual({
      "font-size": "10px",
      "line-height": "32px",
      "padding-left": "0px",
      "border-top-width": "0px",
      "border-top-left-radius": "0px",
      "background-color": TRANSPARENT,
      color: await colour(page, "--md-text"),
    });
    // Names and tooltips, as Windows' own; not in the Tab order.
    for (const [button, name] of [
      [minimise(page), "Minimise"],
      [maximise(page), "Maximise"],
      [close(page), "Close"],
    ] as const) {
      await expect(button).toHaveAttribute("title", name);
      await expect(button).toHaveAttribute("tabindex", "-1");
    }
    // The menus and the name still fit beside them, whole at 1100.
    await expect(menubar(page).getByRole("menuitem")).toHaveCount(width >= 800 ? 3 : 1);
    const named = await box(page, ".title-name");
    expect(named.right).toBeLessThanOrEqual(width - 138);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });

test("the title row is the window's caption, which Windows drags by, but for its menus and buttons, which are the page's", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "app-region is Chromium's, as WebView2's is.");
  await startOnWindows(page);
  expect(await region(page, ".title-row")).toBe("drag");
  expect(await region(page, ".menubar")).toBe("no-drag");
  expect(await region(page, ".window-buttons")).toBe("no-drag");
  // Nothing under the row is a caption.
  expect(await region(page, ".tab-strip")).not.toBe("drag");
});

test("on macOS and Linux the system's title bar stays: no buttons, no caption, and the dialogs' shade covers the whole window", async ({
  page,
}) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...TRIP });
  await page.goto("/");
  await expect(menubar(page)).toBeVisible();
  await expect(buttons(page)).toHaveCount(0);
  expect(await box(page, ".title-buttons")).toMatchObject({ width: 0 });
  await expect(page.locator(".title-row")).not.toHaveAttribute("data-own");
  expect(await page.evaluate(() => document.documentElement.dataset.titleBar)).toBeUndefined();
  await openSettings(page);
  expect(
    await screen(page).evaluate((dialog) => getComputedStyle(dialog, "::backdrop").top),
  ).toBe("0px");
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the buttons have Windows' colours at rest, under the pointer and pressed, Close red with a white symbol, at AA contrast`, async ({
    page,
  }, testInfo) => {
    await startOnWindows(page, theme);
    await page.mouse.move(500, 500);
    const WINDOWS = {
      light: { hover: "rgba(0, 0, 0, 0.04)", pressed: "rgba(0, 0, 0, 0.024)" },
      dark: { hover: "rgba(255, 255, 255, 0.06)", pressed: "rgba(255, 255, 255, 0.04)" },
    }[theme];
    const RED = "rgb(196, 43, 28)";
    const RED_PRESSED = "rgba(196, 43, 28, 0.9)";
    const WHITE = "rgb(255, 255, 255)";
    const text = await colour(page, "--md-text");
    const look = (nth: number) => style(page, ".window-button", ["background-color", "color"], nth);
    const ratios: Record<string, number> = {};
    const read = async (what: string, nth: number) => {
      for (const t of await textContrasts(buttons(page).nth(nth))) ratios[what] = t.ratio;
    };
    await read("at rest", 0);

    // Minimise and Maximise: a faint shade, the symbol as it was.
    for (const [nth, name] of [
      [0, "Minimise"],
      [1, "Maximise"],
    ] as const) {
      const at = (await buttons(page).nth(nth).boundingBox())!;
      await page.mouse.move(at.x + 23, at.y + 16);
      expect(await look(nth)).toEqual({ "background-color": WINDOWS.hover, color: text });
      await read(`${name} under the pointer`, nth);
      await page.mouse.down();
      expect(await look(nth)).toEqual({ "background-color": WINDOWS.pressed, color: text });
      await read(`${name} pressed`, nth);
      // Let go elsewhere: not a click.
      await page.mouse.move(500, 500);
      await page.mouse.up();
      expect(await look(nth)).toEqual({ "background-color": TRANSPARENT, color: text });
    }
    // Close: Windows' red, with a white symbol, and a little lighter pressed.
    const at = (await close(page).boundingBox())!;
    await page.mouse.move(at.x + 23, at.y + 16);
    expect(await look(2)).toEqual({ "background-color": RED, color: WHITE });
    await read("Close under the pointer", 2);
    await page.mouse.down();
    expect(await look(2)).toEqual({ "background-color": RED_PRESSED, color: WHITE });
    await read("Close pressed", 2);
    await page.mouse.move(500, 500);
    await page.mouse.up();
    expect(await look(2)).toEqual({ "background-color": TRANSPARENT, color: text });
    // Nothing was clicked.
    const model = await rust(page);
    expect(model.windowActions).toEqual([]);
    expect(model.windowCloses).toEqual([]);

    // On Windows 11, Rust's window over Maximise says how to draw it: the
    // same colours.
    await page.evaluate(() => window.rustModel.maximiseLook("hover"));
    await expect(maximise(page)).toHaveAttribute("data-look", "hover");
    expect(await look(1)).toEqual({ "background-color": WINDOWS.hover, color: text });
    await page.evaluate(() => window.rustModel.maximiseLook("pressed"));
    await expect(maximise(page)).toHaveAttribute("data-look", "pressed");
    expect(await look(1)).toEqual({ "background-color": WINDOWS.pressed, color: text });
    await read("Maximise pressed, as Rust says", 1);
    await page.evaluate(() => window.rustModel.maximiseLook("rest"));
    await expect(maximise(page)).not.toHaveAttribute("data-look");
    expect(await look(1)).toEqual({ "background-color": TRANSPARENT, color: text });

    // A window that isn't the active one: the symbols and the menus'
    // titles muted, as Windows mutes them, still at AA.
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(page.locator(".title-row")).toHaveAttribute("data-active", "false");
    const muted = await colour(page, "--md-frame-muted");
    expect(await look(0)).toEqual({ "background-color": TRANSPARENT, color: muted });
    expect(await style(page, ".menubar-title", ["color"])).toEqual({ color: muted });
    await read("inactive", 0);
    for (const t of await textContrasts(menubar(page))) ratios[`inactive ${t.text}`] = t.ratio;
    // But not a button under the pointer: Close is still white on red.
    await page.mouse.move(at.x + 23, at.y + 16);
    expect(await look(2)).toEqual({ "background-color": RED, color: WHITE });
    await page.mouse.move(500, 500);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator(".title-row")).toHaveAttribute("data-active", "true");
    expect(await look(0)).toEqual({ "background-color": TRANSPARENT, color: text });

    console.log(`[${testInfo.project.name}] ${theme} window buttons contrast: ${JSON.stringify(ratios)}`);
    expect(Object.keys(ratios).length).toBeGreaterThanOrEqual(9);
    // The symbols are text in an icon font: held to text's 4.5:1.
    for (const [what, ratio] of Object.entries(ratios))
      expect(ratio, `${theme}: ${what}`).toBeGreaterThanOrEqual(4.5);
  });

test("the buttons aren't in the Tab order, and a click on one leaves the focus in the text", async ({
  page,
}) => {
  await startOnWindows(page);
  await editor(page).click();
  await expect(editor(page)).toBeFocused();
  await minimise(page).click();
  await maximise(page).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Hi ");
  await expect(editor(page)).toContainText("Hi ");
  // Tab, many times, from the tab strip on: never a window button.
  await page.locator(".tab-new").focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => document.activeElement?.className ?? "")).not.toMatch(
      /window-button/,
    );
  }
});

test("Minimise and Maximise ask Tauri, and Maximise shows Restore while the window is maximised, however the window came to be", async ({
  page,
}) => {
  await startOnWindows(page);
  await expect.poll(async () => (await rust(page)).maximisedAsked).toBeGreaterThanOrEqual(1);
  await minimise(page).click();
  await expect.poll(async () => (await rust(page)).windowActions).toEqual([
    { action: "minimize", label: "main" },
  ]);

  await maximise(page).click();
  await expect(maximise(page)).toHaveAccessibleName("Restore");
  await expect(maximise(page)).toHaveAttribute("title", "Restore");
  await expect(maximise(page)).toHaveText("");
  await maximise(page).click();
  await expect(maximise(page)).toHaveAccessibleName("Maximise");
  await expect(maximise(page)).toHaveText("");
  let model = await rust(page);
  expect(model.windowActions).toEqual([
    { action: "minimize", label: "main" },
    { action: "toggle_maximize", label: "main" },
    { action: "toggle_maximize", label: "main" },
  ]);

  // Maximised by Windows (a double-click on the caption, Win+Up, Rust's
  // own button on Windows 11): the page hears only that its size changed.
  await page.evaluate(() => {
    window.rustModel.maximised = true;
    window.dispatchEvent(new Event("resize"));
  });
  await expect(maximise(page)).toHaveAccessibleName("Restore");
  await page.evaluate(() => {
    window.rustModel.maximised = false;
    window.dispatchEvent(new Event("resize"));
  });
  await expect(maximise(page)).toHaveAccessibleName("Maximise");
  model = await rust(page);
  expect(model.windowActions).toHaveLength(3);
});

test("a late answer about whether the window is maximised never undoes a newer one", async ({
  page,
}) => {
  await startOnWindows(page);
  await expect.poll(async () => (await rust(page)).maximisedAsked).toBeGreaterThanOrEqual(1);
  const asked = (await rust(page)).maximisedAsked;
  // Asked while the window isn't maximised, and its answer held.
  await page.evaluate(() => {
    window.rustModel.hold = "plugin:window|is_maximized";
    window.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => (await rust(page)).maximisedAsked).toBe(asked + 1);
  // Then maximised, and asked again, answered at once.
  await maximise(page).click();
  await expect(maximise(page)).toHaveAccessibleName("Restore");
  // The first answer, "not maximised", comes last: it changes nothing.
  await page.evaluate(() => window.rustModel.release());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await expect(maximise(page)).toHaveAccessibleName("Restore");
});

test("a button whose request fails says so in the status line", async ({ page }) => {
  await startOnWindows(page);
  await page.evaluate(() => (window.rustModel.reject = "plugin:window|minimize"));
  await minimise(page).click();
  await expect(status(page)).toHaveText(/^Minimise failed: /);
  await page.evaluate(() => (window.rustModel.reject = "plugin:window|toggle_maximize"));
  await maximise(page).click();
  await expect(status(page)).toHaveText(/^Maximise failed: /);
  await expect(maximise(page)).toHaveAccessibleName("Maximise");
});

test("a right-click on the title bar's controls, and Alt+Space anywhere, open the window's system menu, and nothing else", async ({
  page,
}) => {
  await startOnWindows(page);
  await editor(page).click();
  await close(page).click({ button: "right" });
  await minimise(page).click({ button: "right" });
  await menuTitle(page, "Edit").click({ button: "right" });
  await expect.poll(async () => (await rust(page)).systemMenus).toEqual([
    "pointer",
    "pointer",
    "pointer",
  ]);
  // In an open menu, a right-click opens nothing.
  await menuTitle(page, "File").click();
  await openMenus(page).first().getByRole("menuitem").first().click({ button: "right" });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Alt+Space, in the text: under the title bar's left end, as Windows
  // opens it; no space typed, and Alt let go doesn't go to the menus.
  await editor(page).click();
  const before = await lines(page).allTextContents();
  await page.keyboard.down("Alt");
  await page.keyboard.press("Space");
  await page.keyboard.up("Alt");
  await expect.poll(async () => (await rust(page)).systemMenus).toEqual([
    "pointer",
    "pointer",
    "pointer",
    "caption",
  ]);
  expect(await lines(page).allTextContents()).toEqual(before);
  await expect(editor(page)).toBeFocused();
  await expect(openMenus(page)).toHaveCount(0);
  // Nothing closed or changed size.
  const model = await rust(page);
  expect(model.windowActions).toEqual([]);
  expect(model.windowCloses).toEqual([]);
});

test("the dialogs stay clear of the title bar: their shade starts under it, and they're centred in the room under it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await startOnWindows(page, "dark");
  await openSettings(page);
  const dialog = screen(page);
  expect(await dialog.evaluate((el) => getComputedStyle(el, "::backdrop").top)).toBe("32px");
  const at = (await dialog.boundingBox())!;
  // The design's 720 by 350, in the middle of the 648 pixels under the bar.
  expect(at.width).toBe(720);
  expect(at.height).toBe(350);
  expect(at.y).toBe(32 + (648 - 350) / 2);
  expect(at.x).toBe((1100 - 720) / 2);
  // The title bar is drawn as it was, unshaded.
  expect(await style(page, ".title-row", ["background-color"])).toEqual({
    "background-color": "rgb(42, 42, 42)",
  });
});

test("at 200% (a 1100 by 760 window, its text twice the size), the buttons stay whole at the right, and the menus fold before reaching them", async ({
  page,
}) => {
  // 200% is half as many CSS pixels.
  await page.setViewportSize({ width: 550, height: 380 });
  await startOnWindows(page);
  for (const button of [minimise(page), maximise(page), close(page)])
    await expect(button).toBeInViewport({ ratio: 1 });
  expect((await close(page).boundingBox())!.x).toBe(550 - 46);
  await expect(menubar(page).getByRole("menuitem")).toHaveCount(3);
  // Narrower still: the menus fold into one button, which stays clear of
  // the window's buttons.
  await page.setViewportSize({ width: 300, height: 380 });
  await expect(menubar(page).getByRole("menuitem", { name: FOLDED_LABEL_TEXT })).toBeVisible();
  const folded = await box(page, ".menubar");
  expect(folded.right).toBeLessThanOrEqual(300 - 138);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(300);
});

test("in high contrast (forced colours), a button under the pointer or pressed takes the system's highlight", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium emulates forced colours.");
  await page.emulateMedia({ forcedColors: "active" });
  await startOnWindows(page);
  for (const nth of [0, 2]) {
    const at = (await buttons(page).nth(nth).boundingBox())!;
    await page.mouse.move(at.x + 23, at.y + 16);
    const lit = await style(page, ".window-button", ["background-color", "color"], nth);
    expect(lit["background-color"]).not.toBe(TRANSPARENT);
    expect(lit["background-color"]).not.toBe(lit.color);
  }
  await page.mouse.move(500, 500);
  await page.evaluate(() => window.rustModel.maximiseLook("hover"));
  const lit = await style(page, ".window-button", ["background-color", "color"], 1);
  expect(lit["background-color"]).not.toBe(TRANSPARENT);
  expect(lit["background-color"]).not.toBe(lit.color);
});

// Closing: the title bar's Close makes the same request as File > Exit
// (e2e/menuExit.spec.ts) and the system's own (Alt+F4, the system menu's
// Close, the taskbar's), which Rust stops and decides alike (`requestClose()`
// in the model; src-tauri/src/unsaved.rs).

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** A with "!" typed, B unedited and active, and an untitled tab with "Draft". */
async function threeTabs(page: Page) {
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md •", "[B.md]", "Untitled •"]);
}

test("Close, with several tabs, asks nothing, keeps every unsaved tab's text, and the next start brings the tabs back", async ({
  page,
}) => {
  errors = await start(page, { init: [onWindows, controlCalls], restarts: true });
  await threeTabs(page);
  await close(page).click();
  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A!\n" },
    { path: null, text: "Draft" },
  ]);
  expect(model.writes).toEqual([]);
  expect(model.closes).toEqual([]);
  expect(model.files).toEqual(FILES);

  await restart(page);
  await expectTabs(page, ["A.md •", "[B.md]", "Untitled •"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");
});

test("Close, when the unsaved text can't be kept, asks about each unsaved tab; Cancel keeps the window open with every tab and its text, and Close again with Don't Save closes it", async ({
  page,
}) => {
  errors = await start(page, { init: [onWindows, controlCalls, fullDisk] });
  await threeTabs(page);

  await answer(page, "cancel");
  await close(page).click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await waitForCount(page, "closeAnswers", 1);
  let model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.closed).toBe(false);
  await expectTabs(page, ["[A.md •]", "B.md", "Untitled •"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Original A!+");

  await answer(page, "discard", "discard");
  await close(page).click();
  await expect.poll(() => closed(page)).toBe(true);
  model = await rust(page);
  expect(model.windowCloses).toHaveLength(2);
  expect(model.questions).toEqual(["A.md", "A.md", "Untitled"]);
  expect(model.closeAnswers).toEqual([
    { request: 1, close: false },
    { request: 2, close: true },
  ]);
  expect(model.files).toEqual(FILES);
  expect(model.writes).toEqual([]);
});

test("Close, Alt+F4 and the system menu's Close are one close: a second while the first is unanswered has Rust ask, and typing meanwhile is kept", async ({
  page,
}) => {
  errors = await start(page, { init: [onWindows, controlCalls, fullDisk] });
  await threeTabs(page);
  // The page's question about A is up (the first close), unanswered.
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await close(page).click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  // Alt+F4 or the taskbar's Close meanwhile: Windows' request, which the
  // page hasn't answered the last of, so Rust asks itself; Cancel.
  const outcome = await page.evaluate(() => window.rustModel.requestClose());
  expect(outcome).toBe("here");
  let model = await rust(page);
  expect(model.askedHere).toBe(1);
  expect(model.closed).toBe(false);
  // Then the page's question is answered Cancel: every tab stays, with its
  // text, and typing goes on.
  await page.evaluate(() => window.rustModel.release());
  await waitForCount(page, "closeAnswers", 1);
  model = await rust(page);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  await expectTabs(page, ["[A.md •]", "B.md", "Untitled •"]);
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(model.writes).toEqual([]);
});

test("Close on its way to Rust while the user types: what was typed meanwhile is kept, and the next start has it", async ({
  page,
}) => {
  errors = await start(page, { init: [onWindows, controlCalls], restarts: true });
  await openTab(page, A);
  // The click's request held before Rust sees it.
  await page.evaluate(() => (window.rustModel.defer = "plugin:window|close"));
  await close(page).click();
  await typeAtEnd(page, " late");
  await expect(lines(page).first()).toHaveText("Original A late");
  expect(await closed(page)).toBe(false);
  await page.evaluate(() => window.rustModel.resume());
  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A late\n" }]);
  expect(model.writes).toEqual([]);

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A late");
});

// While a dialog is open: the title bar stays
// clear, and Minimise, Maximise and Close still work, Close through the
// same close as always, while the menus stay out of reach. The dialog
// draws a set of the window's buttons of its own over the title bar's
// (src/WindowButtons.tsx, `WindowButtonsOverDialog`). Each click here is
// the pointer's, where the title bar's buttons are drawn, so it reaches
// whatever the page shows there.

/** The title bar's own buttons. */
const ownButtons = (page: Page) => page.locator(".title-row .window-button");
/** The open dialog's set, over the title bar's. */
const overDialog = (page: Page) => page.locator("dialog[open] .dialog-window-buttons .window-button");

/** The middle of the title bar's `nth` button: Minimise, Maximise, Close. */
async function buttonAt(page: Page, nth: number) {
  const at = (await ownButtons(page).nth(nth).boundingBox())!;
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
}

/** A click of the pointer on the title bar's `nth` button. */
async function press(page: Page, nth: number, button: "left" | "right" = "left") {
  const { x, y } = await buttonAt(page, nth);
  await page.mouse.click(x, y, { button });
}

/**
 * The open dialog's buttons lie exactly over the title bar's, with their
 * names, symbols and colours, on the title bar's colour, for the pointer
 * only: hidden from assistive technology, which the dialog's own controls
 * keep to themselves.
 */
async function expectOverTheTitleBar(page: Page) {
  await expect(overDialog(page)).toHaveCount(3);
  await expect(page.locator("dialog[open] .dialog-window-buttons")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  for (const name of ["Minimise", "Maximise", "Restore"])
    await expect(page.getByRole("dialog").getByRole("button", { name, exact: true })).toHaveCount(0);
  for (let i = 0; i < 3; i++) {
    const own = ownButtons(page).nth(i);
    const over = overDialog(page).nth(i);
    expect(await over.boundingBox()).toEqual(await own.boundingBox());
    await expect(over).toHaveAttribute("aria-label", (await own.getAttribute("aria-label"))!);
    await expect(over).toHaveText((await own.textContent())!);
    await expect(over).toHaveAttribute("tabindex", "-1");
    const looks = ["color", "background-color", "font-family", "font-size"];
    expect(await style(page, "dialog[open] .window-button", looks, i)).toEqual(
      await style(page, ".title-row .window-button", looks, i),
    );
  }
  expect(await style(page, "dialog[open] .dialog-window-buttons", ["background-color"])).toEqual(
    await style(page, ".title-row", ["background-color"]),
  );
}

/** A click on File's title, where it is drawn: no menu opens. */
async function fileOutOfReach(page: Page) {
  const file = (await page.locator(".menubar-title", { hasText: "File" }).boundingBox())!;
  await page.mouse.click(file.x + file.width / 2, file.y + file.height / 2);
  await expect(openMenus(page)).toHaveCount(0);
}

test("with Settings open, the title bar stays clear, Minimise, Maximise and Close still work, Close as always, and the menus stay out of reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  errors = await start(page, { init: [onWindows, controlCalls], restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openSettings(page);
  const chosen = screen(page).getByRole("tab", { selected: true });
  await expect(chosen).toBeFocused();
  await expectOverTheTitleBar(page);
  // Settings' own Close is the only one there.
  await expect(screen(page).getByRole("button", { name: "Close", exact: true })).toHaveClass(
    "settings-close",
  );
  expect(await screen(page).evaluate((el) => getComputedStyle(el, "::backdrop").top)).toBe("32px");

  // An inactive window mutes them as it does the title bar's.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(overDialog(page).first()).toHaveCSS("color", await colour(page, "--md-frame-muted"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(overDialog(page).first()).toHaveCSS("color", await colour(page, "--md-text"));

  // Under the pointer, Close is Windows' red, with a white symbol.
  const closeAt = await buttonAt(page, 2);
  await page.mouse.move(closeAt.x, closeAt.y);
  await expect(overDialog(page).nth(2)).toHaveCSS("background-color", "rgb(196, 43, 28)");
  await expect(overDialog(page).nth(2)).toHaveCSS("color", "rgb(255, 255, 255)");

  await press(page, 0);
  await press(page, 1);
  await expect.poll(async () => (await rust(page)).windowActions).toEqual([
    { action: "minimize", label: "main" },
    { action: "toggle_maximize", label: "main" },
  ]);
  // Restore, in both sets.
  await expect(page.locator('.window-maximise[aria-label="Restore"]')).toHaveCount(2);
  await expect(overDialog(page).nth(1)).toHaveText("");
  // Settings stays open, with the focus where it was.
  await expect(screen(page)).toBeVisible();
  await expect(chosen).toBeFocused();

  // The menus stay out of reach, and the click closes nothing.
  await fileOutOfReach(page);
  await expect(screen(page)).toBeVisible();
  // A right-click on the buttons opens the system menu, as on the title bar.
  await press(page, 2, "right");
  await expect.poll(async () => (await rust(page)).systemMenus).toEqual(["pointer"]);
  await expect(screen(page)).toBeVisible();
  expect((await rust(page)).windowCloses).toEqual([]);

  // Close: the window's close request, as ever. Nothing is asked, the
  // unsaved text is kept, and the next start brings it back.
  await press(page, 2);
  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FILES);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
});

for (const choice of ["Cancel", "Overwrite"] as const) {
  test(`with a question open, Minimise, Maximise and Close still work; Close waits for the answer, a second has Rust ask, and ${choice} lets the close go on, keeping the text`, async ({
    page,
  }) => {
    errors = await start(page, { init: [onWindows, controlCalls] });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await outside.change(page, A, "Changed outside\n");
    await page.keyboard.press("Control+s");
    await expectAsked(page, A, "has changed on disk");
    const cancel = prompt(page).getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeFocused();
    await expectOverTheTitleBar(page);

    await press(page, 0);
    await press(page, 1);
    await expect.poll(async () => (await rust(page)).windowActions).toEqual([
      { action: "minimize", label: "main" },
      { action: "toggle_maximize", label: "main" },
    ]);
    await expect(page.locator('.window-maximise[aria-label="Restore"]')).toHaveCount(2);
    await expect(cancel).toBeFocused();

    // Close: Rust hears it and passes it on, and the page waits for the
    // save the question is part of. Nothing closes under the question.
    await press(page, 2);
    await expect.poll(async () => (await rust(page)).windowCloses).toEqual([
      { label: "main", outcome: "webview" },
    ]);
    await expectAsked(page, A, "has changed on disk");
    await expect(cancel).toBeFocused();
    // Again, with the first unanswered: Rust asks itself, as it does at
    // Alt+F4's; Cancel there.
    await press(page, 2);
    await expect.poll(async () => (await rust(page)).askedHere).toBe(1);
    let model = await rust(page);
    expect(model.windowCloses).toEqual([
      { label: "main", outcome: "webview" },
      { label: "main", outcome: "here" },
    ]);
    expect(model.closed).toBe(false);
    expect(model.closeAnswers).toEqual([]);
    await expectAsked(page, A, "has changed on disk");
    await expect(cancel).toBeFocused();
    // The menus stay out of reach.
    await fileOutOfReach(page);
    await expectAsked(page, A, "has changed on disk");

    // The question answered: the save ends, and the first close goes on.
    await answerPrompt(page, choice);
    await expect.poll(() => closed(page)).toBe(true);
    model = await rust(page);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.questions).toEqual([]);
    if (choice === "Cancel") {
      // Nothing written over the other program's change; the text kept.
      expect(await fileAt(page, A)).toBe("Changed outside\n");
      expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    } else {
      expect(await fileAt(page, A)).toBe("Original A!\n");
      expect(await copies(page)).toEqual([]);
    }
  });
}

test("Close from over a question, on its way to Rust while the question is answered and the user types: the close goes on, and keeps what was typed", async ({
  page,
}) => {
  errors = await start(page, { init: [onWindows, controlCalls], restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await outside.change(page, A, "Changed outside\n");
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "has changed on disk");
  // The click's request held before Rust sees it.
  await page.evaluate(() => (window.rustModel.defer = "plugin:window|close"));
  await press(page, 2);
  await expect.poll(() => page.evaluate(() => window.rustModel.defer)).toBeNull();
  await answerPrompt(page, "Cancel");
  await expect(prompt(page)).toBeHidden();
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await closed(page)).toBe(false);
  await page.evaluate(() => window.rustModel.resume());
  await expect.poll(() => closed(page)).toBe(true);
  const model = await rust(page);
  expect(model.windowCloses).toEqual([{ label: "main", outcome: "webview" }]);
  expect(model.questions).toEqual([]);
  expect(await copies(page)).toEqual([{ path: A, text: "Original A!?\n" }]);
  expect(await fileAt(page, A)).toBe("Changed outside\n");

  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!?");
});
