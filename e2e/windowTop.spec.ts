import { expect, type Page, test } from "@playwright/test";
import { lines, openTab, typeAtEnd } from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { FOLDED_LABEL_TEXT, menubar, menuItem, menuTitle, openMenus } from "./menus.ts";
import { installRecent } from "./recentModel.ts";
import { installRust } from "./rust.ts";

// The top of the window: the title row, with the app's icon, the menus and
// the file's name, and the tab strip under it, in the app's chosen look,
// whose sizes and colours src/index.css and src/themes.css take. What it
// checks: the rows' heights and places at the look's two sizes, the tabs'
// and the strip's buttons', the menus' rows, colours and dividers, WCAG AA
// contrast for all of them in both themes, the name giving way and then
// the menus folding in a narrow window, and high contrast. In the real App
// on the model of the Rust commands (e2e/rust.ts).
// e2e/menuBar.spec.ts has what the menus do, e2e/tabBar.spec.ts and
// e2e/fileNotice.spec.ts what the tabs do.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const FOLDER = "/Users/me/trips";
const NOTES = `${FOLDER}/trip-notes.md`;
const BUDGET = `${FOLDER}/budget-2026.md`;
const OTHER = "/Users/me/work/budget-2026.md";
const LONG = `${FOLDER}/a-file-whose-name-is-far-too-long-for-any-tab-to-show-it-whole.md`;
const FILES = {
  [NOTES]: "# Trip notes\n\nWe leave on **Friday**.\n",
  [BUDGET]: "# Budget\n",
  [OTHER]: "# Work budget\n",
  [LONG]: "Long\n",
};

/** The App in `theme`, with the notes and the budget open, the notes active and unsaved. */
async function start(page: Page, theme: "light" | "dark" = "light") {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES });
  await installRecent(page, [NOTES, BUDGET]);
  await page.addInitScript((theme) => localStorage.setItem("anothermd.theme", theme), theme);
  await page.goto("/");
  await expect(menubar(page)).toBeVisible();
  await page.waitForFunction(() => window.rustModel.listeners > 0);
}

async function openBoth(page: Page) {
  await openTab(page, BUDGET);
  await openTab(page, NOTES);
  await typeAtEnd(page, " Soon.");
  await expect(page.locator('.tab[data-modified="true"]')).toHaveCount(1);
}

/** Where `selector`'s first element is, and how big. */
const box = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((element) => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  });

/** `selector`'s first element's computed `properties`. */
const style = (page: Page, selector: string, properties: string[]) =>
  page.locator(selector).first().evaluate(
    (element, properties) =>
      Object.fromEntries(properties.map((p) => [p, getComputedStyle(element).getPropertyValue(p)])),
    properties,
  );

for (const [width, height] of [
  [1100, 680],
  [800, 600],
] as const)
  test(`at ${width} by ${height}, the title row and the tab strip have the design's sizes and places, with nothing cut off or scrolling sideways`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    await openBoth(page);
    await page.mouse.move(width / 2, height - 100);

    const row = await box(page, ".title-row");
    expect(row).toMatchObject({ top: 0, left: 0, width, height: 32 });
    expect(await style(page, ".title-row", ["font-size", "padding-left"])).toEqual({
      "font-size": "12px",
      "padding-left": "10px",
    });
    // The icon, 16 pixels, 6 before the menus.
    const icon = await box(page, ".title-icon");
    expect(icon).toMatchObject({ left: 10, width: 16, height: 16, top: 8 });
    // Each title 22 pixels high, 13-pixel text, 8 pixels either side.
    const file = await box(page, '.menubar-title[data-title="0"]');
    expect(file).toMatchObject({ left: 32, top: 5, height: 22 });
    expect(await style(page, ".menubar-title", ["font-size", "padding-left", "padding-right", "border-top-left-radius"])).toEqual({
      "font-size": "13px",
      "padding-left": "8px",
      "padding-right": "8px",
      "border-top-left-radius": "5px",
    });
    // The name, in the middle of the row, whole.
    const name = page.locator(".title-name");
    await expect(name).toHaveText("trip-notes.md - AnotherMD");
    await expect(name).toHaveAttribute("title", NOTES);
    const named = await box(page, ".title-name");
    expect(Math.abs((named.left + named.right) / 2 - width / 2)).toBeLessThanOrEqual(1);
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // The strip: 38 pixels, a line above it and one along its foot.
    const strip = await box(page, ".tab-strip");
    expect(strip).toMatchObject({ top: 32, left: 0, width, height: 38 });
    expect(await style(page, ".tab-strip", ["font-size", "border-top-width", "border-bottom-width"])).toEqual({
      "font-size": "13px",
      "border-top-width": "1px",
      "border-bottom-width": "1px",
    });
    // The tabs: 36 pixels, at least 164 wide; the active one a pixel
    // taller, over the line at the foot, which it joins the area below at.
    const tabs = await page.locator(".tab").evaluateAll((tabs) =>
      tabs.map((tab) => {
        const { left, right, top, bottom, width, height } = tab.getBoundingClientRect();
        return { left, right, top, bottom, width, height, active: tab.getAttribute("data-active") === "true" };
      }),
    );
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(tab.top).toBe(33);
      expect(tab.height).toBe(tab.active ? 37 : 36);
      expect(tab.width).toBeGreaterThanOrEqual(164);
    }
    expect(tabs[0].left).toBe(0);
    expect(tabs[1].left).toBe(tabs[0].right);
    const active = tabs.find((tab) => tab.active)!;
    expect(active.bottom).toBe(strip.bottom);
    expect(await style(page, '.tab[data-active="true"]', ["background-color"])).toEqual(
      await style(page, ".editor-host", ["background-color"]),
    );
    // Its underline: the accent, 2 pixels, its whole width, at its foot.
    const underline = await page.locator('.tab[data-active="true"]').evaluate((tab) => {
      const after = getComputedStyle(tab, "::after");
      return { height: after.height, bottom: after.bottom, left: after.left, right: after.right };
    });
    expect(underline).toEqual({ height: "2px", bottom: "0px", left: "0px", right: "0px" });
    // In a tab: 12 pixels, the icon, 8, the name; the close button's box,
    // 20 pixels, 8 from its end.
    // (The second tab: the first has the strip's line before it too.)
    const parts = await page.locator(".tab").nth(1).evaluate((tab) => {
      const at = (selector: string) => tab.querySelector(selector)!.getBoundingClientRect();
      const tabBox = tab.getBoundingClientRect();
      return {
        // From inside its border: the first tab has one on its left too.
        icon: at(".tab-icon").left - tabBox.left - tab.clientLeft,
        iconWidth: at(".tab-icon").width,
        name: at(".tab-name").left - at(".tab-icon").right,
        close: tabBox.right - at(".tab-close").right - 1,
        closeWidth: at(".tab-close").width,
      };
    });
    expect(parts).toEqual({ icon: 12, iconWidth: 16, name: 8, close: 8, closeWidth: 20 });

    // New tab after the last tab; Export and Settings at the end: 34 by 30
    // pixels, 4 pixels down, 2 apart, the last 6 from the edge.
    const plus = await box(page, ".tab-new");
    expect(plus).toMatchObject({ left: tabs[1].right + 2, top: 37, width: 34, height: 30 });
    const settings = await box(page, ".settings-button");
    expect(settings).toMatchObject({ right: width - 6, top: 37, width: 34, height: 30 });
    const exported = await box(page, ".tab-strip .export .strip-button");
    expect(exported).toMatchObject({ right: settings.left - 4, top: 37, width: 34, height: 30 });

    // The formatting toolbar under the strip, and nothing wider than the window.
    expect((await box(page, ".format-bar")).top).toBe(70);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });

test("the menus have VS Code's rows: 24 pixels, the whole row in solid blue with white text, keys quieter and 52 pixels on, dividers their whole width", async ({
  page,
}) => {
  await start(page);
  await openTab(page, NOTES);
  await menuTitle(page, "File").click();
  const file = page.getByRole("menu", { name: "File" });
  await expect(file).toBeVisible();
  const menu = await file.evaluate((menu) => {
    const s = getComputedStyle(menu);
    const r = menu.getBoundingClientRect();
    return {
      top: r.top,
      left: r.left,
      minWidth: s.minWidth,
      padding: s.padding,
      radius: s.borderTopLeftRadius,
      border: s.borderTopWidth,
      fontSize: s.fontSize,
      // Its shadow is drawn behind it, by its ::before, the
      // box inside its border spread by that pixel, the border drawn
      // again over it (src/index.css, `.menu::before`).
      shadow: getComputedStyle(menu, "::before").boxShadow,
      ring: ((o) => [o.outlineWidth, o.outlineStyle, o.outlineColor])(
        getComputedStyle(menu, "::before"),
      ),
      background: s.backgroundColor,
    };
  });
  expect(menu).toEqual({
    // 3 pixels under its title, which is 5 pixels down the row.
    top: 30,
    left: 32,
    minWidth: "180px",
    padding: "4px 0px",
    radius: "8px",
    border: "1px",
    fontSize: "13px",
    shadow: "rgba(0, 0, 0, 0.36) 0px 2px 8px 1px",
    ring: ["1px", "solid", "rgb(206, 206, 206)"],
    background: "rgb(255, 255, 255)",
  });
  const rows = await file.locator(":scope > .menu-entry > .menu-item").evaluateAll((items) =>
    items.map((item) => {
      const s = getComputedStyle(item);
      const r = item.getBoundingClientRect();
      return { height: r.height, padding: `${s.paddingLeft} ${s.paddingRight}`, radius: s.borderTopLeftRadius };
    }),
  );
  expect(new Set(rows.map((row) => JSON.stringify(row)))).toEqual(
    new Set([JSON.stringify({ height: 24, padding: "26px 26px", radius: "4px" })]),
  );
  // Inset 4 pixels from the card's sides; a divider, the card's whole width.
  const inset = await file.evaluate((menu) => {
    const card = menu.getBoundingClientRect();
    const item = menu.querySelector(".menu-item")!.getBoundingClientRect();
    const divider = menu.querySelector(".menu-separator")!.getBoundingClientRect();
    const s = getComputedStyle(menu.querySelector(".menu-separator")!);
    return {
      item: [item.left - card.left, card.right - item.right],
      divider: [divider.left - card.left, card.right - divider.right],
      dividerLine: s.borderTopWidth,
      dividerMargin: s.marginTop,
    };
  });
  expect(inset).toEqual({ item: [5, 5], divider: [1, 1], dividerLine: "1px", dividerMargin: "5px" });

  // Highlighted: solid blue, white text, the key at full strength.
  await menuItem(page, "Save as…").hover();
  const lit = await style(page, ".menu-item:focus", ["background-color", "color"]);
  expect(lit).toEqual({ "background-color": "rgb(15, 108, 189)", color: "rgb(255, 255, 255)" });
  expect(await style(page, ".menu-item:focus .menu-keys", ["opacity", "padding-left"])).toEqual({
    opacity: "1",
    "padding-left": "52px",
  });
  expect(await style(page, ".menu-item:not(:focus) .menu-keys", ["opacity"])).toEqual({ opacity: "0.7" });
  // A submenu: beside its item, its first row level with it.
  await menuItem(page, "Open recent").hover();
  const parent = await menuItem(page, "Open recent").boundingBox();
  const submenu = await page.getByRole("menu", { name: "Open recent" }).boundingBox();
  const fileBox = await file.boundingBox();
  expect(submenu!.x).toBe(fileBox!.x + fileBox!.width - 4);
  expect(submenu!.y + 5).toBe(parent!.y);
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the title row, the strip and the menus are the design's colours, with text at 4.5:1 and icons, the dot, the underline and the focus outline at 3:1`, async ({
    page,
  }, testInfo) => {
    await start(page, theme);
    await openBoth(page);
    await page.mouse.move(500, 500);
    const DESIGN = {
      light: { frame: "rgb(245, 245, 246)", muted: "rgb(105, 105, 105)", menu: "rgb(255, 255, 255)", line: "rgb(227, 227, 230)" },
      dark: { frame: "rgb(42, 42, 42)", muted: "rgb(166, 166, 166)", menu: "rgb(31, 31, 31)", line: "rgb(58, 58, 58)" },
    }[theme];
    expect(await style(page, ".title-row", ["background-color"])).toEqual({ "background-color": DESIGN.frame });
    expect(await style(page, ".tab-strip", ["background-color", "border-top-color"])).toEqual({
      "background-color": DESIGN.frame,
      "border-top-color": DESIGN.line,
    });
    // The formatting toolbar has the same line along its foot.
    expect(await style(page, ".format-bar", ["border-bottom-color", "border-bottom-width"])).toEqual({
      "border-bottom-color": DESIGN.line,
      "border-bottom-width": "1px",
    });
    expect(await style(page, ".title-name", ["color"])).toEqual({ color: DESIGN.muted });
    expect(await style(page, '.tab[data-active="false"]', ["color"])).toEqual({ color: DESIGN.muted });
    expect(await style(page, ".tab-new", ["color"])).toEqual({ color: DESIGN.muted });

    const ratios: Record<string, number> = {};
    for (const t of await textContrasts(page.locator(".title-row")))
      ratios[`title row: ${t.text}`] = t.ratio;
    for (const t of await textContrasts(page.locator(".tab-bar")))
      ratios[`tab: ${t.text}`] = t.ratio;
    await menuTitle(page, "Edit").hover();
    for (const t of await textContrasts(page.locator(".menubar-title").nth(1)))
      ratios[`title under the pointer: ${t.text}`] = t.ratio;
    for (const title of ["File", "Edit", "View"]) {
      await menuTitle(page, title).click();
      // The first item highlighted, the rest at rest: keys included.
      await page.keyboard.press("ArrowDown");
      for (const t of await textContrasts(page.getByRole("menu", { name: title })))
        ratios[`${title}: ${t.text}`] = t.ratio;
      await page.keyboard.press("Escape");
    }
    console.log(`[${testInfo.project.name}] ${theme} window top contrast: ${JSON.stringify(ratios)}`);
    // Every name in the title row and on the tabs, and every item that can
    // run, read. Disabled items are exempt (WCAG 1.4.3).
    expect(Object.keys(ratios).length).toBeGreaterThan(30);
    for (const [what, ratio] of Object.entries(ratios)) {
      if (/Revert to saved|Redo|Reset text size/.test(what)) continue;
      expect(ratio, `${theme}: ${what}`).toBeGreaterThanOrEqual(4.5);
    }

    // The graphics: on what they're drawn on.
    const graphics = await page.evaluate(() => {
      const rgb = (css: string) => (/rgba?\(([^)]*)\)/.exec(css)?.[1] ?? "").split(/[\s,/]+/).map(Number);
      const lum = (c: number[]) => {
        const [r, g, b] = c.slice(0, 3).map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const over = (top: number[], below: number[]) => {
        const a = top[3] ?? 1;
        return [0, 1, 2].map((i) => top[i] * a + below[i] * (1 - a));
      };
      const ratio = (a: number[], b: number[]) => {
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      };
      const bg = (selector: string) => rgb(getComputedStyle(document.querySelector(selector)!).backgroundColor);
      const prop = (name: string) => {
        const probe = document.body.appendChild(document.createElement("span"));
        probe.style.color = `var(${name})`;
        const c = rgb(getComputedStyle(probe).color);
        probe.remove();
        return c;
      };
      const frame = bg(".tab-strip");
      const activeBg = bg('.tab[data-active="true"]');
      const hover = prop("--md-frame-hover-bg");
      const muted = prop("--md-frame-muted");
      const text = prop("--md-text");
      const accent = prop("--md-accent");
      const crossAt = (colour: number[], on: number[]) => ratio(over([...colour, 0.8], on), on);
      return {
        "strip icons": ratio(muted, frame),
        "strip icon under the pointer": ratio(text, hover),
        "the tab icon, inactive": ratio(muted, frame),
        "the unsaved dot, on the active tab": ratio(muted, activeBg),
        "the unsaved dot, on another": ratio(muted, frame),
        "a cross, on the active tab": crossAt(prop("--md-tab-active-text"), activeBg),
        "a cross, on a tab under the pointer": crossAt(muted, frame),
        "the underline": ratio(accent, activeBg),
        "the focus outline, on the frame": ratio(accent, frame),
        "the focus outline, on a title under the pointer": ratio(accent, hover),
      };
    });
    console.log(`[${testInfo.project.name}] ${theme} window top graphics: ${JSON.stringify(graphics)}`);
    for (const [what, ratio] of Object.entries(graphics))
      expect(ratio, `${theme}: ${what}`).toBeGreaterThanOrEqual(3);
  });

test("a long name ends in an ellipsis with its path in the tooltip; two of one name keep their folders; the dot is grey and turns into the close button under the pointer", async ({
  page,
}) => {
  await start(page);
  await openTab(page, LONG);
  await openTab(page, BUDGET);
  await openTab(page, OTHER);
  const long = page.locator(".tab").first();
  const name = long.locator(".tab-name");
  expect(await name.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(long.getByRole("tab")).toHaveAttribute("title", LONG);
  await expect(page.locator(".tab-folder")).toHaveText(["trips", "work"]);

  // The dot: grey, in the close button's box, which shows under the pointer.
  await typeAtEnd(page, "!");
  const active = page.locator('.tab[data-active="true"]');
  const dot = active.locator(".tab-modified");
  await page.mouse.move(500, 500);
  expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    await page.evaluate(() => getComputedStyle(document.querySelector(".title-name")!).color),
  );
  const close = active.locator(".tab-close");
  const [d, c] = [await dot.boundingBox(), await close.boundingBox()];
  expect(Math.abs(d!.x + d!.width / 2 - (c!.x + c!.width / 2))).toBeLessThan(1);
  expect(await close.locator("svg").evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  await active.hover();
  await expect(dot).toHaveCSS("opacity", "0");
  await expect(close.locator("svg")).toHaveCSS("opacity", "0.8");
});

test("too narrow for the name, it gives way first; too narrow for the menus, they fold into one button, which opens them, from the keys too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await start(page);
  await openTab(page, NOTES);
  const name = page.locator(".title-name");
  await expect(name).toBeVisible();

  // The name, cut short, then gone, before the menus would fold: in a
  // window 40 pixels short of room for it whole, centred clear of the
  // menus by 12 pixels.
  const whole = await name.evaluate((el) => el.scrollWidth);
  const menusRight = (await box(page, ".menubar")).right;
  await page.setViewportSize({ width: Math.round(2 * (menusRight + 12) + whole - 40), height: 600 });
  await expect(name).toBeVisible();
  await expect.poll(() => name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const menusEnd = (await box(page, ".menubar")).right;
  expect((await box(page, ".title-name")).left).toBeGreaterThanOrEqual(menusEnd + 12);
  await page.setViewportSize({ width: 360, height: 600 });
  await expect(name).toBeHidden();
  await expect(menuTitle(page, "File")).toBeVisible();
  await expect(menubar(page).getByRole("menuitem")).toHaveCount(3);

  // The menus folded.
  await page.setViewportSize({ width: 150, height: 600 });
  const folded = menubar(page).getByRole("menuitem", { name: FOLDED_LABEL_TEXT });
  await expect(folded).toBeVisible();
  await expect(menubar(page).locator(":scope > .menubar-entry")).toHaveCount(1);
  await folded.click();
  const app = page.getByRole("menu", { name: FOLDED_LABEL_TEXT });
  await expect(app.locator(":scope > .menu-entry > [role=menuitem]")).toHaveText(["File", "Edit", "View"]);
  await menuItem(page, "Edit").hover();
  await expect(page.getByRole("menu", { name: "Edit" })).toBeVisible();
  // On a narrow window the submenu goes where there's room: in the window.
  const edit = (await page.getByRole("menu", { name: "Edit" }).boundingBox())!;
  expect(edit.x + edit.width).toBeLessThanOrEqual(150 + 0.5);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  // Alt+V, folded: View's submenu, on its first item.
  await lines(page).first().click();
  await page.keyboard.press("Alt+v");
  await expect(menuItem(page, "Formatting toolbar")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menuItem(page, "View")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);

  // Wide again: three titles, and the name.
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(menubar(page).getByRole("menuitem")).toHaveCount(3);
  await expect(name).toBeVisible();
});

test("at 200% (a 1100 by 760 window, its text twice the size), the menus open whole in the window, and the strip's tabs scroll", async ({
  page,
}) => {
  // 200% is half as many CSS pixels.
  await page.setViewportSize({ width: 550, height: 380 });
  await start(page);
  await openBoth(page);
  await openTab(page, LONG);
  await expect(menubar(page).getByRole("menuitem")).toHaveCount(3);
  for (const title of ["File", "Edit", "View"]) {
    await menuTitle(page, title).click();
    const opened = (await page.getByRole("menu", { name: title }).boundingBox())!;
    expect(opened.y + opened.height).toBeLessThanOrEqual(380);
    expect(opened.x + opened.width).toBeLessThanOrEqual(550);
    await page.keyboard.press("Escape");
  }
  await menuTitle(page, "View").click();
  await menuItem(page, "Theme").hover();
  const theme = (await page.getByRole("menu", { name: "Theme" }).boundingBox())!;
  expect(theme.x + theme.width).toBeLessThanOrEqual(550);
  await page.keyboard.press("Escape");
  // The tabs scroll, and the strip's buttons stay in view.
  expect(await page.locator(".tab-bar").evaluate((bar) => bar.scrollWidth > bar.clientWidth)).toBe(true);
  await expect(page.locator(".settings-button")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".tab-new")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(550);
});

test("in high contrast (forced colours), the highlighted item, the open title, the active tab's underline and the unsaved dot keep a system colour", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium emulates forced colours.");
  await page.emulateMedia({ forcedColors: "active" });
  await start(page);
  await openBoth(page);
  const transparent = "rgba(0, 0, 0, 0)";
  const underline = await page
    .locator('.tab[data-active="true"]')
    .evaluate((tab) => getComputedStyle(tab, "::after").backgroundColor);
  expect(underline).not.toBe(transparent);
  const dot = await page.locator(".tab-modified").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(dot).not.toBe(transparent);
  await menuTitle(page, "File").click();
  await page.keyboard.press("ArrowDown");
  const lit = await style(page, ".menu-item:focus", ["background-color", "color"]);
  expect(lit["background-color"]).not.toBe(transparent);
  expect(lit["background-color"]).not.toBe(lit.color);
  await page.keyboard.press("Escape");
});
