import { expect, type Locator, type Page, test } from "@playwright/test";
import { expectTabs, label, lines, status, typeAtEnd } from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { choose } from "./menus.ts";
import { HOME, installRecent, recentModel } from "./recentModel.ts";
import { installRust, type ModelSession, rust } from "./rust.ts";

// The window with no file open (src/StartPage.tsx), in the app's chosen
// look: `No file open`, New tab and
// Open… with their keys, and the newest five recent files, each with its
// folder from the home folder. In the real App, on the models of the Rust
// commands (e2e/rust.ts) and of the recent files (e2e/recentModel.ts, whose
// home folder is HOME). Rust's own writing of a folder from the home folder
// is its `cargo test`s (src-tauri/src/recent.rs, `from_home`).

const NOTES = `${HOME}/Documents/trips/trip-notes.md`;
const BUDGET = `${HOME}/Documents/money/budget-2026.md`;
const READING = `${HOME}/OneDrive/notes/reading-list.md`;
const OUTSIDE = "/srv/shared/plans.md";
const AT_HOME = `${HOME}/todo.md`;
const GONE = `${HOME}/Documents/old/gone.md`;
const FILES: Record<string, string> = {
  [NOTES]: "# Trip notes\n",
  [BUDGET]: "# Budget\n",
  [READING]: "# Reading\n",
  [OUTSIDE]: "# Plans\n",
  [AT_HOME]: "# To do\n",
};

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * The App, with the recent files `recent` and, if given, the tabs the
 * last session left and a file passed on the command line. `init` runs in
 * the page before the App starts.
 */
async function boot(
  page: Page,
  {
    recent = [] as string[],
    session = null as ModelSession | null,
    passed = null as string | null,
    files = FILES,
    theme = null as "light" | "dark" | null,
    init = [] as (() => void)[],
  } = {},
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...files }, [], passed, session);
  await installRecent(page, recent);
  if (theme)
    await page.addInitScript((theme) => localStorage.setItem("anothermd.theme", theme), theme);
  for (const run of init) await page.addInitScript(run);
  await page.goto("/");
  await page.waitForFunction(() => window.rustModel.listeners > 0);
}

const startPage = (page: Page) => page.getByRole("region", { name: "No file open" });
const heading = (page: Page) => page.getByRole("heading", { name: "No file open" });
const newTab = (page: Page) => startPage(page).getByRole("button", { name: "New tab" });
const openButton = (page: Page) => startPage(page).getByRole("button", { name: "Open…" });
const recentHeading = (page: Page) => startPage(page).getByRole("heading", { name: "Recent" });
const rows = (page: Page) => startPage(page).getByRole("list", { name: "Recent" }).getByRole("button");
const row = (page: Page, path: string) => rows(page).and(page.locator(`[title="${path}"]`));
const tabs = (page: Page) => page.locator('[role="tab"]:not(dialog [role="tab"])');
const settingsButton = (page: Page) => page.locator(".tab-strip .settings-button");

/** Each recent file listed: its name, its folder as shown, and its tooltip. */
const listed = (page: Page) =>
  rows(page).evaluateAll((buttons) =>
    buttons.map((button) => ({
      name: button.querySelector(".start-file-name")?.textContent,
      folder: button.querySelector(".start-folder")?.textContent,
      tooltip: button.getAttribute("title"),
    })),
  );

const entry = (path: string, folder: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  folder,
  tooltip: path,
});

/** Open `path` with Ctrl+O, the open dialog picking it. */
async function openFile(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
}

test("with no tab open, the window has New tab and Open… with their keys, and the newest five recent files, each by name with its folder from the home folder", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES, BUDGET, READING, OUTSIDE, AT_HOME, GONE] });
  await expect(heading(page)).toBeVisible();
  await expect(heading(page)).toHaveText("No file open");

  // The two actions: their names, without their keys, which are their
  // `aria-keyshortcuts` and shown at their right.
  await expect(newTab(page)).toHaveAccessibleName("New tab");
  await expect(newTab(page)).toHaveAttribute("aria-keyshortcuts", "Control+N");
  await expect(newTab(page).locator(".start-key")).toHaveText("Ctrl+N");
  await expect(openButton(page)).toHaveAccessibleName("Open…");
  await expect(openButton(page)).toHaveAttribute("aria-keyshortcuts", "Control+O");
  await expect(openButton(page).locator(".start-key")).toHaveText("Ctrl+O");

  // Newest first, five of the six; inside the home folder from it, the
  // home folder itself by its name, and anywhere else in full.
  await expect(recentHeading(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(5);
  expect(await listed(page)).toEqual([
    entry(NOTES, "Documents/trips"),
    entry(BUDGET, "Documents/money"),
    entry(READING, "OneDrive/notes"),
    entry(OUTSIDE, "/srv/shared"),
    entry(AT_HOME, "me"),
  ]);
  await expect(rows(page).first()).toHaveAccessibleName("trip-notes.md, in Documents/trips");

  // Around it: the title row says AnotherMD alone; the strip has New tab,
  // Export, disabled, and Settings; no formatting toolbar or status bar.
  await expect(label(page)).toHaveText("AnotherMD");
  await expect(tabs(page)).toHaveCount(0);
  const plus = page.locator(".tab-strip").getByRole("button", { name: "New tab" });
  await expect(plus).toBeEnabled();
  // As the design draws it with no tab: 5 pixels from the window's edge.
  expect((await box(plus)).left).toBe(5);
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeDisabled();
  await expect(settingsButton(page)).toBeEnabled();
  await expect(page.locator(".format-bar")).toHaveCount(0);
  await expect(page.locator(".status-bar")).toHaveCount(0);
});

test("with no recent files there is no Recent heading, only the two actions", async ({ page }) => {
  await boot(page);
  await expect(newTab(page)).toBeVisible();
  await expect(openButton(page)).toBeVisible();
  await expect(recentHeading(page)).toHaveCount(0);
  await expect(startPage(page).getByRole("list")).toHaveCount(0);
});

test("New tab, Open… and a recent file run what File's New tab, Open… and Open recent do, by a click and by Tab and Enter", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES, BUDGET] });

  // New tab: an untitled tab, with the focus in its text.
  await newTab(page).click();
  await expectTabs(page, ["[Untitled]"]);
  await expect(startPage(page)).toHaveCount(0);
  await expect(page.locator(".cm-content:visible")).toBeFocused();
  await page.keyboard.press("Control+w");
  await expect(heading(page)).toBeVisible();

  // Open…: the open dialog's file.
  await page.evaluate((path) => window.rustModel.openPicks.push(path), READING);
  await openButton(page).click();
  await expect(label(page)).toHaveAttribute("title", READING);
  await page.keyboard.press("Control+w");

  // From the keys: the focus on New tab, as the tab closed with it in
  // its text, then Tab along Open… and the files, newest first, which
  // the open just put READING at the top of; Enter opens one, as Open
  // recent does.
  await expect(newTab(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(openButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(row(page, READING)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(row(page, NOTES)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(label(page)).toHaveAttribute("title", NOTES);
  await expect(lines(page).first()).toHaveText("# Trip notes");
  expect((await recentModel(page)).opens).toEqual([{ path: NOTES, result: NOTES }]);
  await page.keyboard.press("Control+w");

  // A click, and Enter on New tab.
  await row(page, BUDGET).click();
  await expect(label(page)).toHaveAttribute("title", BUDGET);
  await page.keyboard.press("Control+w");
  await expect(newTab(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectTabs(page, ["[Untitled]"]);
});

test("a recent file that has gone says so, drops out of the list, and opens nothing", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES, GONE, BUDGET] });
  await expect(rows(page)).toHaveCount(3);
  await row(page, GONE).click();
  await expect(status(page)).toHaveText(
    `Open Recent failed: ${GONE} is no longer there: it was moved or deleted, so it was taken off the recent files`,
  );
  await expect(page.locator(".status-message")).toHaveAttribute("data-shown", "true");
  expect(await listed(page)).toEqual([
    entry(NOTES, "Documents/trips"),
    entry(BUDGET, "Documents/money"),
  ]);
  await expect(tabs(page)).toHaveCount(0);
  await expect(heading(page)).toBeVisible();
});

test("the list follows what changes it while it shows: Clear recent files, and a file opened and closed", async ({
  page,
}) => {
  await boot(page, { recent: [BUDGET] });
  await expect(rows(page)).toHaveCount(1);
  await choose(page, "File", "Open recent", "Clear recent files");
  await expect(status(page)).toHaveText("Cleared the recent files");
  await expect(recentHeading(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);

  await openFile(page, NOTES);
  await page.keyboard.press("Control+w");
  expect(await listed(page)).toEqual([entry(NOTES, "Documents/trips")]);
});

test("as the last tab closes, the focus moves to New tab if it went with the tab, and stays where it was otherwise; not at the start", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES] });
  await expect(newTab(page)).toBeVisible();
  // At the start, nothing takes it.
  await expect(newTab(page)).not.toBeFocused();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  // Ctrl+W in the text.
  await openFile(page, NOTES);
  await expect(page.locator(".editors")).toBeVisible();
  await page.keyboard.press("Control+w");
  await expect(newTab(page)).toBeFocused();

  // The tab's own close button.
  await openFile(page, NOTES);
  await page.getByRole("button", { name: "Close trip-notes.md", exact: true }).click();
  await expect(newTab(page)).toBeFocused();

  // Ctrl+W on the tab, which goes with it.
  await openFile(page, NOTES);
  await tabs(page).first().focus();
  await page.keyboard.press("Control+w");
  await expect(newTab(page)).toBeFocused();

  // Ctrl+W with the focus on Settings: it stays there.
  await openFile(page, NOTES);
  await settingsButton(page).focus();
  await page.keyboard.press("Control+w");
  await expect(heading(page)).toBeVisible();
  await expect(settingsButton(page)).toBeFocused();

  // With another tab left, its text has it, as always.
  await openFile(page, NOTES);
  await openFile(page, BUDGET);
  await page.keyboard.press("Control+w");
  await expect(label(page)).toHaveAttribute("title", NOTES);
  await expect(page.locator(".cm-content:visible")).toBeFocused();
});

/** In the page, before the App starts: note whether the page ever shows. */
function watchForStartPage() {
  const seen = window as unknown as { startPageSeen: boolean };
  seen.startPageSeen = false;
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (
          node instanceof Element &&
          (node.matches(".start-column") || node.querySelector(".start-column"))
        )
          seen.startPageSeen = true;
  }).observe(document, { childList: true, subtree: true });
}

const seen = (page: Page) =>
  page.evaluate(() => (window as unknown as { startPageSeen: boolean }).startPageSeen);

const session = (paths: string[], active: number | null): ModelSession => ({
  version: 1,
  tabs: paths.map((path) => ({ path })),
  active,
});

test("a start with tabs to bring back, or a file passed in, never shows the window with no file open on the way", async ({
  page,
}) => {
  await boot(page, {
    recent: [NOTES],
    session: session([NOTES, BUDGET], 1),
    init: [watchForStartPage],
  });
  await expectTabs(page, ["trip-notes.md", "[budget-2026.md]"]);
  // Nor after.
  await page.waitForTimeout(200);
  expect(await seen(page)).toBe(false);
});

test("a file passed in never shows it either, nor a start whose session is late", async ({
  page,
  context,
}) => {
  await boot(page, { recent: [NOTES], passed: READING, init: [watchForStartPage] });
  await expectTabs(page, ["[reading-list.md]"]);
  await page.waitForTimeout(200);
  expect(await seen(page)).toBe(false);

  // The session's reply held back: nothing shows while it is on its way.
  const late = await context.newPage();
  await boot(late, {
    session: session([NOTES], 0),
    init: [
      watchForStartPage,
      () => {
        window.rustModel.hold = "restore_session";
      },
    ],
  });
  await late.waitForTimeout(300);
  await expect(heading(late)).toHaveCount(0);
  expect(await seen(late)).toBe(false);
  await late.evaluate(() => window.rustModel.release());
  await expectTabs(late, ["[trip-notes.md]"]);
  await late.waitForTimeout(200);
  expect(await seen(late)).toBe(false);
});

test("a start whose tabs from last time have all gone shows it, once the start is done, and the status line names them", async ({
  page,
}) => {
  await boot(page, {
    recent: [NOTES],
    session: session([GONE], 0),
    init: [watchForStartPage],
  });
  await expect(heading(page)).toBeVisible();
  await expect(status(page)).toContainText("gone.md");
  expect(await listed(page)).toEqual([entry(NOTES, "Documents/trips")]);
});

/** The left and right of `locator`'s box, and its width. */
const box = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error("not drawn");
  return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height, width: b.width, height: b.height };
};

test("a folder too long for its row is cut in the middle, keeping its last part, and a long name ends in an ellipsis; each row keeps to the column", async ({
  page,
}) => {
  const deep = `${HOME}/Documents/clients/a-client-with-a-very-long-name/2026/quarterly-reports/drafts/q3.md`;
  const long = `${HOME}/Documents/a-file-with-a-very-long-name-that-goes-on-and-on-and-on-and-on.md`;
  await boot(page, { recent: [deep, long, NOTES], files: { ...FILES, [deep]: "", [long]: "" } });
  await expect(rows(page)).toHaveCount(3);
  const column = await box(startPage(page).locator(".start-column"));
  expect(column.width).toBe(340);

  const folder = row(page, deep).locator(".start-folder");
  await expect(folder).toHaveText("Documents/clients/a-client-with-a-very-long-name/2026/quarterly-reports/drafts");
  const cut = await folder.evaluate((element) => {
    const [start, end] = [...element.children] as HTMLElement[];
    return {
      start: start.textContent,
      end: end.textContent,
      startCut: start.scrollWidth > start.clientWidth,
      startEllipsis: getComputedStyle(start).textOverflow,
      endWhole: end.scrollWidth <= end.clientWidth,
      startShown: start.clientWidth,
    };
  });
  expect(cut).toMatchObject({
    start: "Documents/clients/a-client-with-a-very-long-name/2026/quarterly-reports",
    end: "/drafts",
    startCut: true,
    startEllipsis: "ellipsis",
    endWhole: true,
  });
  // Some of its start still shows, before the ellipsis.
  expect(cut.startShown).toBeGreaterThan(20);
  await expect(row(page, deep)).toHaveAttribute("title", deep);

  const name = row(page, long).locator(".start-file-name");
  expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await name.evaluate((element) => getComputedStyle(element).textOverflow)).toBe("ellipsis");

  // Every row, and everything in it, inside the column, less its 10 px.
  for (const path of [deep, long, NOTES]) {
    const each = await box(row(page, path));
    expect(each).toMatchObject({ left: column.left, right: column.right, height: 28 });
    for (const part of [".start-file-name", ".start-folder"]) {
      const inner = await box(row(page, path).locator(part));
      expect(inner.left).toBeGreaterThanOrEqual(each.left + 10 - 0.5);
      expect(inner.right).toBeLessThanOrEqual(each.right - 10 + 0.5);
    }
  }
});

for (const [width, height] of [
  [1100, 680],
  [800, 600],
] as const)
  test(`at ${width} by ${height}, the column has the design's sizes and places`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await boot(page, { recent: [NOTES, BUDGET, READING] });
    await expect(rows(page)).toHaveCount(3);
    const room = await box(startPage(page));
    const strip = await box(page.locator(".tab-strip"));
    expect(room.top).toBe(strip.bottom);
    expect(room.bottom).toBe(height);
    const column = await box(startPage(page).locator(".start-column"));
    // 340 wide, in the middle of the window, and in the middle of the
    // room less the 40 pixels under it.
    expect(column.width).toBe(340);
    expect(column.left).toBe((width - 340) / 2);
    expect(Math.abs((column.top + column.bottom) / 2 - (room.top + room.bottom - 40) / 2)).toBeLessThanOrEqual(0.5);

    const style = (locator: Locator, properties: string[]) =>
      locator.evaluate(
        (element, properties) =>
          Object.fromEntries(properties.map((p) => [p, getComputedStyle(element).getPropertyValue(p)])),
        properties,
      );
    expect(await style(heading(page), ["font-size", "font-weight", "margin-bottom"])).toEqual({
      "font-size": "15px",
      "font-weight": "600",
      "margin-bottom": "14px",
    });
    for (const action of [newTab(page), openButton(page)]) {
      expect(await box(action)).toMatchObject({ left: column.left, width: 340, height: 32 });
      expect(await style(action, ["font-size", "padding-left", "padding-right", "border-top-left-radius"])).toEqual({
        "font-size": "14px",
        "padding-left": "10px",
        "padding-right": "10px",
        "border-top-left-radius": "6px",
      });
      // The icon at the left, 16 pixels; the key at the right, 12.
      const icon = await box(action.locator("svg"));
      expect(icon).toMatchObject({ width: 16, height: 16, left: column.left + 10 });
      const key = action.locator(".start-key");
      expect((await box(key)).right).toBeCloseTo(column.right - 10, 0);
      expect(await style(key, ["font-size"])).toEqual({ "font-size": "12px" });
    }
    expect((await box(openButton(page))).top).toBe((await box(newTab(page))).bottom);
    expect(await style(recentHeading(page), ["font-size", "font-weight", "margin-top", "margin-bottom", "margin-left"])).toEqual({
      "font-size": "12.5px",
      "font-weight": "600",
      "margin-top": "20px",
      "margin-bottom": "4px",
      "margin-left": "10px",
    });
    expect(await style(rows(page).first(), ["font-size"])).toEqual({ "font-size": "13.5px" });
    expect(await style(rows(page).first().locator(".start-folder"), ["font-size"])).toEqual({ "font-size": "12.5px" });
    // The folder 10 pixels after the name.
    const name = await box(rows(page).first().locator(".start-file-name"));
    const folder = await box(rows(page).first().locator(".start-folder"));
    expect(folder.left - name.right).toBeCloseTo(10, 0);
  });

/** WCAG 2's contrast ratio of two `rgb()` colours. */
function ratio(a: string, b: string) {
  const luminance = (css: string) => {
    const [r, g, bl] = (/rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,]+/) ?? []).map(Number).map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const COLOURS = {
  light: {
    bg: "rgb(255, 255, 255)",
    text: "rgb(43, 43, 43)",
    muted: "rgb(105, 105, 105)",
    accent: "rgb(15, 108, 189)",
    hover: "rgb(235, 235, 238)",
  },
  dark: {
    bg: "rgb(30, 30, 30)",
    text: "rgb(227, 227, 227)",
    muted: "rgb(166, 166, 166)",
    accent: "rgb(98, 171, 245)",
    hover: "rgb(54, 54, 54)",
  },
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the design's colours, with text at 4.5:1 and icons and the focus outline at 3:1, at rest and under the pointer`, async ({
    page,
  }) => {
    await boot(page, { recent: [NOTES, BUDGET], theme });
    await expect(rows(page)).toHaveCount(2);
    const c = COLOURS[theme];
    const colour = (locator: Locator, property = "color") =>
      locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), property);
    expect(await colour(startPage(page), "background-color")).toBe(c.bg);
    expect(await colour(heading(page))).toBe(c.muted);
    expect(await colour(newTab(page))).toBe(c.accent);
    expect(await colour(newTab(page).locator("svg"), "stroke")).toBe(c.accent);
    expect(await colour(newTab(page).locator(".start-key"))).toBe(c.muted);
    expect(await colour(recentHeading(page))).toBe(c.muted);
    expect(await colour(rows(page).first().locator(".start-file-name"))).toBe(c.text);
    expect(await colour(rows(page).first().locator(".start-folder"))).toBe(c.muted);

    // Every word, at rest; then each row under the pointer.
    const atRest = await textContrasts(startPage(page));
    expect(atRest.length).toBeGreaterThanOrEqual(9);
    for (const t of atRest) expect(t.ratio, JSON.stringify(t.text)).toBeGreaterThanOrEqual(4.5);
    for (const each of [newTab(page), openButton(page), rows(page).first(), rows(page).nth(1)]) {
      await each.hover();
      await expect.poll(() => colour(each, "background-color")).toBe(c.hover);
      for (const t of await textContrasts(each))
        expect(t.ratio, `under the pointer: ${JSON.stringify(t.text)}`).toBeGreaterThanOrEqual(4.5);
    }
    // The icons, in the accent, at rest and under the pointer; and the
    // focus outline, in the accent too, around a row from the keys.
    expect(ratio(c.accent, c.bg)).toBeGreaterThanOrEqual(3);
    expect(ratio(c.accent, c.hover)).toBeGreaterThanOrEqual(3);
    await page.mouse.move(5, 300);
    await newTab(page).focus();
    await page.keyboard.press("Tab");
    await expect(openButton(page)).toBeFocused();
    expect(await colour(openButton(page), "outline-style")).toBe("solid");
    expect(await colour(openButton(page), "outline-color")).toBe(c.accent);
  });

test("in high contrast (forced colours), a row under the pointer takes the system's highlight, and the focus outline stays", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await boot(page, { recent: [NOTES] });
  const system = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.cssText = "forced-color-adjust:none;background-color:Highlight;color:HighlightText";
    const style = getComputedStyle(probe);
    const out = { background: style.backgroundColor, text: style.color };
    probe.remove();
    return out;
  });
  for (const each of [newTab(page), rows(page).first()]) {
    await each.hover();
    await expect
      .poll(() => each.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe(system.background);
    expect(await each.evaluate((element) => getComputedStyle(element).color)).toBe(system.text);
  }
  await expect(rows(page).first().locator(".start-folder")).toHaveCSS("color", system.text);
  await page.mouse.move(5, 300);
  await newTab(page).focus();
  await page.keyboard.press("Tab");
  await expect(openButton(page)).toHaveCSS("outline-style", "solid");
});

// Races: the list's reply, and the opens the page starts, in the orders
// that matter.

test("a list that comes after a newer one is dropped: Clear recent files while the page's last ask is on its way", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES, GONE, BUDGET] });
  await expect(rows(page)).toHaveCount(3);
  // The gone file's refusal makes the page ask again, and that list,
  // NOTES and BUDGET, is held.
  await page.evaluate(() => (window.rustModel.hold = "recent_files"));
  await row(page, GONE).click();
  await expect(status(page)).toContainText("is no longer there");
  await page.waitForFunction(() => window.rustModel.hold === null);
  // Then the list is cleared, and the page's next ask has it empty.
  await choose(page, "File", "Open recent", "Clear recent files");
  await expect(status(page)).toHaveText("Cleared the recent files");
  await expect(recentHeading(page)).toHaveCount(0);
  // The held list, older, comes last: it is dropped.
  await page.evaluate(() => window.rustModel.release());
  await page.waitForTimeout(200);
  await expect(recentHeading(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);
});

/**
 * In the page, before the App starts: hold every list of the recent files
 * until `releaseLists()`. Every one, not only the next (the model's
 * `hold`): in development React asks twice as the page first shows.
 */
function holdLists() {
  const page = window as unknown as {
    releaseLists: () => void;
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args: unknown, options?: unknown) => Promise<unknown>;
    };
  };
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  page.releaseLists = release;
  const internals = page.__TAURI_INTERNALS__;
  const invoke = internals.invoke;
  internals.invoke = async (cmd, args, options) => {
    const reply = invoke(cmd, args, options);
    if (cmd === "recent_files") {
      reply.catch(() => {});
      await gate;
    }
    return reply;
  };
}

test("a list that comes after a tab has opened is dropped, and says nothing", async ({ page }) => {
  await boot(page, { recent: [NOTES], init: [holdLists] });
  await expect(newTab(page)).toBeVisible();
  await expect(recentHeading(page)).toHaveCount(0);
  await page.keyboard.press("Control+n");
  await expectTabs(page, ["[Untitled]"]);
  await page.keyboard.type("Kept");
  await page.evaluate(() => (window as unknown as { releaseLists: () => void }).releaseLists());
  await page.waitForTimeout(200);
  await expect(startPage(page)).toHaveCount(0);
  await expect(lines(page).first()).toHaveText("Kept");
  await expect(status(page)).toHaveText("");
});

test("a recent file chosen twice while its open is on its way opens one tab; New tab pressed meanwhile opens after it, and keeps what is typed", async ({
  page,
}) => {
  await boot(page, { recent: [NOTES, BUDGET] });
  await expect(rows(page)).toHaveCount(2);
  await page.evaluate(() => (window.rustModel.hold = "open_recent"));
  await row(page, NOTES).click();
  await page.waitForFunction(() => window.rustModel.hold === null);
  // Still shown while the open is on its way.
  await row(page, NOTES).click();
  await newTab(page).click();
  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["trip-notes.md", "[Untitled]"]);
  await page.keyboard.type("Typed meanwhile");
  await expect(lines(page).first()).toHaveText("Typed meanwhile");
  await page.locator('[role="tab"]', { hasText: "trip-notes.md" }).click();
  await expect(lines(page).first()).toHaveText("# Trip notes");
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("# Trip notes!");
  expect((await rust(page)).documents.map((doc) => doc.path)).toEqual([NOTES, null]);
});
