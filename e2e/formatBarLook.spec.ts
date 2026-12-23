import { expect, type Page, test } from "@playwright/test";
import { openTab, start } from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { choose } from "./menus.ts";
import { chooseTheme, closeSettings, openSettings, switchFor } from "./settingsScreen.ts";

// The formatting toolbar's look (src/FormatBar.tsx, src/index.css "The
// formatting toolbar"): one row at 800 pixels, the default window; in a
// narrower window more rows, with no button cut off; and in both themes,
// the theme's colours, with its text at WCAG AA contrast (4.5:1) and its
// icons at the 3:1 WCAG asks of a control's graphics, pressed or not. In
// the App on the model of the Rust commands (e2e/rust.ts).
//
// It has the app's chosen look: centred, in the editor's colour, its icons
// in the icons' grey and a pressed one in the accent, so the colours and
// the row's place here are that look's. That look is the one chosen on
// 2026-12-07: its sizes, spacing, order and colours, and its menus' look
// for the Heading menu. A 1-pixel line runs
// along its foot (decided on 2026-12-10), in the line colour of the tab
// strip's foot, inside its 44 pixels, and goes when the bar is turned off.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const FILE = "/fake/look.md";
const TEXT = "# A heading\n\nSome **bold** text.\n";

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });

/** Each of the bar's controls, where it is drawn, and the bar's own box. */
function layout(page: Page) {
  return page.evaluate(() => {
    const rect = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const barElement = document.querySelector(".format-bar")!;
    return {
      width: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      bar: rect(barElement),
      editors: rect(document.querySelector(".editors")!),
      buttons: [...barElement.querySelectorAll("button")].map((button) => ({
        name: button.getAttribute("aria-label"),
        ...rect(button),
        // Its content, whole: nothing cut off inside it.
        whole: button.scrollWidth <= button.clientWidth + 0.5,
      })),
    };
  });
}

test("at 800 pixels, the default window, the bar is one row, with every button whole", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, { files: { [FILE]: TEXT } });
  await openTab(page, FILE);
  const drawn = await layout(page);
  expect(drawn.buttons).toHaveLength(10);
  expect(new Set(drawn.buttons.map((b) => Math.round(b.top))).size).toBe(1);
  for (const b of drawn.buttons) {
    expect(b.left, b.name ?? "").toBeGreaterThanOrEqual(drawn.bar.left);
    expect(b.right, b.name ?? "").toBeLessThanOrEqual(drawn.bar.right);
    expect(b.whole, b.name ?? "").toBe(true);
  }
  // With room to spare, centred: as much room before the row as after it,
  // to the pixel.
  const before = drawn.buttons[0].left - drawn.bar.left;
  const after = drawn.bar.right - drawn.buttons.at(-1)!.right;
  expect(before + after).toBeGreaterThan(200);
  expect(Math.abs(before - after)).toBeLessThan(1);
  expect(drawn.pageWidth).toBe(drawn.width);
  // The Heading menu's button is the same whatever level it names, which
  // its tooltip and its name say, so the row doesn't shift as the caret
  // moves.
  const heading = bar(page).getByRole("button").first();
  const width = async () => (await heading.boundingBox())!.width;
  await page.getByText("Some").click();
  await expect(heading).toHaveAttribute("title", "Heading: Normal text");
  const normal = await width();
  await page.getByText("A heading").click();
  await expect(heading).toHaveAccessibleName("Heading: Heading 1");
  await expect(heading).toHaveAttribute("title", "Heading: Heading 1");
  expect(await width()).toBe(normal);
});

test("the bar's chosen look: 44 px high with its line, its buttons 34 by 30 px in its order, 2 px apart, in groups 18 px apart, the Heading menu an H and its arrow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  errors = await start(page, { files: { [FILE]: TEXT } });
  await openTab(page, FILE);
  await page.getByText("Some").click();
  await expect(bar(page).getByRole("button").first()).toHaveAccessibleName("Heading: Normal text");
  const drawn = await layout(page);
  expect(drawn.bar.bottom - drawn.bar.top).toBe(44);
  expect(drawn.buttons.map((b) => b.name)).toEqual([
    "Heading: Normal text",
    "Bold (Ctrl+B)",
    "Italic (Ctrl+I)",
    "Strikethrough (Ctrl+Shift+X)",
    "Code",
    "Link (Ctrl+K)",
    "Bullet list (Ctrl+Shift+8)",
    "Numbered list (Ctrl+Shift+7)",
    "Task list (Ctrl+Shift+9)",
    "Quote",
  ]);
  const sizes = drawn.buttons.map((b) => [b.right - b.left, b.bottom - b.top]);
  expect(sizes).toEqual([[46, 30], ...Array.from({ length: 9 }, () => [34, 30])]);
  // Where they were before the line was added: 7 px from the bar's top and
  // from its foot, 6 px above the line, which is the bar's last pixel. The
  // chosen look centres them in the 43 px above its line, at 6.5 px, which
  // Chromium draws on the same pixels.
  for (const b of drawn.buttons) {
    expect(b.top - drawn.bar.top, b.name ?? "").toBe(7);
    expect(drawn.bar.bottom - 1 - b.bottom, b.name ?? "").toBe(6);
  }
  // The line: 1 px along the bar's foot, its whole width, the editor
  // straight under it, so the text starts where it did.
  const line = await bar(page).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      top: style.borderTopWidth,
      bottom: `${style.borderBottomWidth} ${style.borderBottomStyle}`,
      left: style.borderLeftWidth,
      right: style.borderRightWidth,
    };
  });
  expect(line).toEqual({ top: "0px", bottom: "1px solid", left: "0px", right: "0px" });
  expect(drawn.bar).toMatchObject({ left: 0, right: 1100 });
  expect(drawn.editors.top).toBe(drawn.bar.bottom);
  // 2 px between buttons, and 18 between the groups: after the Heading
  // menu, and after Link.
  const gaps = drawn.buttons.slice(1).map((b, i) => b.left - drawn.buttons[i].right);
  expect(gaps).toEqual([18, 2, 2, 2, 2, 18, 2, 2, 2]);
  // Centred in the window: its 402 px row from 349 px.
  expect(drawn.buttons[0].left).toBe(349);
  // Each button's corners, and the H's icon and its 12 px arrow, 4 px apart.
  const look = await bar(page)
    .getByRole("button")
    .first()
    .evaluate((button) => {
      const [h, arrow] = [...button.querySelectorAll("svg")].map((svg) => svg.getBoundingClientRect());
      return {
        radius: getComputedStyle(button).borderTopLeftRadius,
        h: [h.width, h.height],
        arrow: [arrow.width, arrow.height],
        between: arrow.left - h.right,
      };
    });
  expect(look).toEqual({ radius: "5px", h: [16, 16], arrow: [12, 12], between: 4 });
});

test("turned off from View or in Settings, the bar's line goes with it, and the editor starts under the tab strip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  errors = await start(page, { files: { [FILE]: TEXT } });
  await openTab(page, FILE);
  const tops = () =>
    page.evaluate(() => ({
      strip: document.querySelector(".tab-strip")!.getBoundingClientRect().bottom,
      editors: document.querySelector(".editors")!.getBoundingClientRect().top,
      bars: document.querySelectorAll(".format-bar").length,
    }));
  // Shown: the editor under the bar, its line included.
  expect(await tops()).toEqual({ strip: 70, editors: 114, bars: 1 });

  await choose(page, "View", "Formatting toolbar");
  await expect(bar(page)).toHaveCount(0);
  expect(await tops()).toEqual({ strip: 70, editors: 70, bars: 0 });
  await choose(page, "View", "Formatting toolbar");
  await expect(bar(page)).toBeVisible();
  expect(await tops()).toEqual({ strip: 70, editors: 114, bars: 1 });

  await openSettings(page);
  await switchFor(page, "Formatting toolbar").uncheck();
  await closeSettings(page);
  await expect(bar(page)).toHaveCount(0);
  expect(await tops()).toEqual({ strip: 70, editors: 70, bars: 0 });
});

for (const width of [400, 280]) {
  test(`in a window ${width} pixels wide, the bar wraps onto more rows, and no button is cut off or hidden`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 600 });
    errors = await start(page, { files: { [FILE]: TEXT } });
    await openTab(page, FILE);
    const drawn = await layout(page);
    expect(drawn.buttons).toHaveLength(10);
    expect(new Set(drawn.buttons.map((b) => Math.round(b.top))).size).toBeGreaterThan(1);
    for (const b of drawn.buttons) {
      expect(b.left, b.name ?? "").toBeGreaterThanOrEqual(0);
      expect(b.right, b.name ?? "").toBeLessThanOrEqual(width);
      expect(b.top, b.name ?? "").toBeGreaterThanOrEqual(drawn.bar.top);
      expect(b.bottom, b.name ?? "").toBeLessThanOrEqual(drawn.bar.bottom);
      expect(b.whole, b.name ?? "").toBe(true);
    }
    for (const b of drawn.buttons)
      await expect(bar(page).getByRole("button", { name: b.name!, exact: true })).toBeInViewport();
    expect(drawn.pageWidth).toBe(width);
    expect(drawn.editors.top).toBe(drawn.bar.bottom);
  });
}

/**
 * Each enabled button's icon: its colour, what is behind it, and the
 * contrast between them (WCAG 2's ratio), with whether it is pressed.
 */
function iconContrasts(page: Page) {
  return bar(page).evaluate((element) => {
    const rgba = (css: string) => {
      const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? [];
      const [r, g, b, a = "1"] = parts.filter(Boolean);
      return [Number(r), Number(g), Number(b), Number(a)];
    };
    const over = (top: number[], below: number[]) =>
      [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3]));
    const behind = (from: Element) => {
      const layers: number[][] = [];
      for (let node: Element | null = from; node; node = node.parentElement)
        layers.push(rgba(getComputedStyle(node).backgroundColor));
      let colour = [255, 255, 255];
      for (const layer of layers.reverse()) colour = over(layer, colour);
      return colour;
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...element.querySelectorAll("button:not([aria-disabled='true']) svg")].map(
      (svg) => {
        const button = svg.closest("button")!;
        const background = behind(button);
        const colour = over(rgba(getComputedStyle(svg).color), background);
        const [hi, lo] = [luminance(colour), luminance(background)].sort((x, y) => y - x);
        return {
          name: button.getAttribute("aria-label"),
          pressed: button.getAttribute("aria-pressed") === "true",
          stroke: svg.getAttribute("stroke"),
          ratio: (hi + 0.05) / (lo + 0.05),
        };
      },
    );
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: the bar is in the theme's colours, its text reaches AA contrast and its icons 3:1, pressed or not, and the Heading menu's too`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    errors = await start(page, { files: { [FILE]: TEXT } });
    await chooseTheme(page, theme === "light" ? "Light" : "Dark");
    await openTab(page, FILE);
    // The caret in bold text: Bold pressed.
    await page.getByText("bold").click();
    const bold = bar(page).getByRole("button", { name: "Bold (Ctrl+B)" });
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    const look = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const variable = (name: string) => root.getPropertyValue(name).trim();
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const barStyle = style(".format-bar");
      const pressed = style(".format-bar [aria-pressed='true']");
      const plain = style(".format-bar [aria-label='Italic (Ctrl+I)']");
      return {
        background: barStyle.backgroundColor,
        // The line along its foot: the window's line colour, the same as
        // along the tab strip's foot.
        line: `${barStyle.borderBottomWidth} ${barStyle.borderBottomStyle} ${barStyle.borderBottomColor}`,
        stripLine: style(".tab-strip").borderBottomColor,
        text: plain.color,
        pressedBackground: pressed.backgroundColor,
        pressedText: pressed.color,
        variables: {
          background: variable("--md-format-bar-bg"),
          line: variable("--md-frame-border"),
          pressedBackground: variable("--md-format-button-pressed-bg"),
          pressedText: variable("--md-format-button-pressed-text"),
          text: variable("--md-format-icon"),
        },
      };
    });
    // The chosen look: the editor's background, its line (`--border`) along
    // the foot, its muted grey for the icons (`--muted`), and a pressed one
    // on its `--hover` in the accent.
    expect(look).toEqual(
      theme === "light"
        ? {
            background: "rgb(255, 255, 255)",
            line: "1px solid rgb(227, 227, 230)",
            stripLine: "rgb(227, 227, 230)",
            text: "rgb(105, 105, 105)",
            pressedBackground: "rgb(233, 233, 236)",
            pressedText: "rgb(15, 108, 189)",
            variables: {
              background: "#fff",
              line: "#e3e3e6",
              pressedBackground: "#e9e9ec",
              pressedText: "#0f6cbd",
              text: "#696969",
            },
          }
        : {
            background: "rgb(30, 30, 30)",
            line: "1px solid rgb(58, 58, 58)",
            stripLine: "rgb(58, 58, 58)",
            text: "rgb(166, 166, 166)",
            pressedBackground: "rgb(54, 54, 54)",
            pressedText: "rgb(98, 171, 245)",
            variables: {
              background: "#1e1e1e",
              line: "#3a3a3a",
              pressedBackground: "#363636",
              pressedText: "#62abf5",
              text: "#a6a6a6",
            },
          },
    );

    // The icons: drawn in the icons' colour, and readable.
    const icons = await iconContrasts(page);
    // Ten buttons' icons, and the Heading menu's arrow.
    expect(icons).toHaveLength(11);
    expect(icons.filter((icon) => icon.pressed).map((icon) => icon.name)).toEqual([
      "Bold (Ctrl+B)",
    ]);
    for (const icon of icons) {
      expect(icon.stroke, icon.name ?? "").toBe("currentColor");
      expect(icon.ratio, `${theme}: ${icon.name}`).toBeGreaterThanOrEqual(3);
    }
    // No text: the Heading menu's level is in its name and its tooltip.
    expect(await textContrasts(bar(page))).toEqual([]);

    // The menu: each level and its key, and the one with the focus, the
    // whole row in the selection's blue with white text, as the app's
    // menus draw it.
    await bar(page).getByRole("button", { name: /^Heading: / }).click();
    const menu = page.getByRole("menu", { name: "Heading" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
    const shown = await textContrasts(menu);
    expect(shown).toHaveLength(14);
    for (const { text: item, ratio } of shown)
      expect(ratio, `${theme}: ${item}`).toBeGreaterThanOrEqual(4.5);
    const menuLook = await menu.evaluate((element) => {
      const style = getComputedStyle(element);
      const focused = element.querySelector("[role=menuitemradio]")!;
      const row = focused.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        background: style.backgroundColor,
        border: `${style.borderTopWidth} ${style.borderTopColor}`,
        radius: style.borderTopLeftRadius,
        // Drawn behind it, by its ::before (src/index.css,
        // `.menu::before`).
        shadow: getComputedStyle(element, "::before").boxShadow,
        fontSize: style.fontSize,
        focused: getComputedStyle(focused).backgroundColor,
        focusedText: getComputedStyle(focused).color,
        row: [row.height, row.left - box.left, getComputedStyle(focused).borderTopLeftRadius],
        widest: box.width >= 180,
      };
    });
    expect(menuLook).toEqual({
      ...(theme === "light"
        ? { background: "rgb(255, 255, 255)", border: "1px rgb(206, 206, 206)" }
        : { background: "rgb(31, 31, 31)", border: "1px rgb(69, 69, 69)" }),
      radius: "8px",
      shadow: "rgba(0, 0, 0, 0.36) 0px 2px 8px 1px",
      fontSize: "13px",
      focused: "rgb(15, 108, 189)",
      focusedText: "rgb(255, 255, 255)",
      // A row 24 px high, 4 px in from the menu's border, 4 px round.
      row: [24, 5, "4px"],
      widest: true,
    });
  });
}

test("at 200% text size (the browser's own, 32 pixels), the Heading menu's text and rows grow with it, the status bar's too, and nothing is cut off", async ({
  page,
  browserName,
}) => {
  // Playwright sets the browser's text size in Chromium only, through its
  // DevTools protocol, as a user's setting does (as
  // e2e/settingsScreen.spec.ts does).
  test.skip(browserName !== "chromium", "the text size is set through Chromium's DevTools");
  await page.setViewportSize({ width: 1100, height: 680 });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
  errors = await start(page, { files: { [FILE]: TEXT } });
  await openTab(page, FILE);
  await page.getByText("Some").click();
  // The bar: its buttons whole, on one row.
  const drawn = await layout(page);
  for (const b of drawn.buttons) expect(b.whole, b.name ?? "").toBe(true);
  expect(new Set(drawn.buttons.map((b) => Math.round(b.top))).size).toBe(1);
  // The menu: twice the text, each row as tall as it needs, none cut off.
  await bar(page).getByRole("button", { name: /^Heading: / }).click();
  const menu = page.getByRole("menu", { name: "Heading" });
  await expect(menu).toBeVisible();
  const rows = await menu.getByRole("menuitemradio").evaluateAll((items) =>
    items.map((item) => ({
      font: getComputedStyle(item).fontSize,
      height: item.getBoundingClientRect().height,
      whole: item.scrollWidth <= item.clientWidth + 0.5 && item.scrollHeight <= item.clientHeight + 0.5,
    })),
  );
  expect(rows).toHaveLength(7);
  for (const row of rows) expect(row).toEqual({ font: "26px", height: 48, whole: true });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  // The status bar: its text twice as large, on lines as tall as it needs.
  const status = await page.locator(".status-bar").evaluate((element) => ({
    font: getComputedStyle(element).fontSize,
    height: element.getBoundingClientRect().height,
    parts: [...element.querySelectorAll(".status-position, .status-counts > span")].map((part) => {
      const box = part.getBoundingClientRect();
      const bar = element.getBoundingClientRect();
      return box.top >= bar.top && box.bottom <= bar.bottom && box.right <= bar.right;
    }),
  }));
  expect(status.font).toBe("24px");
  expect(status.height).toBeGreaterThanOrEqual(36);
  expect(status.parts).toEqual([true, true, true]);
});

test("Windows' high contrast (forced colours): a pressed button, the Heading menu's open button and the menu's row with the focus are in the system's highlight, and the line is the system's, as the tab strip's is", async ({
  page,
  browserName,
}) => {
  // Playwright emulates forced colours in Chromium only, which is what
  // Windows' WebView2 is.
  test.skip(browserName !== "chromium", "forced colours are Chromium's");
  await page.emulateMedia({ forcedColors: "active" });
  errors = await start(page, { files: { [FILE]: TEXT } });
  await openTab(page, FILE);
  await page.getByText("bold").click();
  const bold = bar(page).getByRole("button", { name: "Bold (Ctrl+B)" });
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  const highlight = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.setProperty("forced-color-adjust", "none");
    probe.style.setProperty("background-color", "Highlight");
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
  const background = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await background(bold)).toBe(highlight);
  expect(await background(bar(page).getByRole("button", { name: "Italic (Ctrl+I)" }))).not.toBe(
    highlight,
  );
  // The line along its foot: still drawn, in the colour the system gives
  // the window's other lines, such as the tab strip's foot, and not the
  // bar's background.
  const lines = await page.evaluate(() => {
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    const bar = style(".format-bar");
    return {
      bar: `${bar.borderBottomWidth} ${bar.borderBottomStyle}`,
      colour: bar.borderBottomColor,
      strip: style(".tab-strip").borderBottomColor,
      background: bar.backgroundColor,
    };
  });
  expect(lines.bar).toBe("1px solid");
  expect(lines.colour).toBe(lines.strip);
  expect(lines.colour).not.toBe(lines.background);
  const heading = bar(page).getByRole("button", { name: /^Heading: / });
  await heading.click();
  const menu = page.getByRole("menu", { name: "Heading" });
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  expect(await background(heading)).toBe(highlight);
  expect(await background(menu.getByRole("menuitemradio").first())).toBe(highlight);
  expect(await background(menu.getByRole("menuitemradio").nth(1))).not.toBe(highlight);
  await page.keyboard.press("Escape");
});
