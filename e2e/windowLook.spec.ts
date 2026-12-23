import { expect, type Page, test } from "@playwright/test";
import { openTab, typeAtEnd } from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { installRecent } from "./recentModel.ts";
import { installRust, type ModelOffer } from "./rust.ts";

// The window's look: the one chosen on 2026-11-26, in the
// settings chosen with it (src/index.css, src/themes.css). What it adds
// that the other look specs don't check:
// - every new pair of colours the window draws, in both themes, at WCAG
//   AA: 4.5:1 for text, and 3:1 for an icon, the unsaved dot, the active
//   tab's underline, the focus outline and a field's lower edge (WCAG 2.1,
//   1.4.11), at rest and under the pointer;
// - the toolbar's icons, each with its name and key as its tooltip, its
//   name still its accessible name;
// - the toolbar, the tab bar, the formatting toolbar and the status bar
//   each on one row at 800 pixels, the default window, at their chosen
//   heights, with nothing cut off and nothing scrolling sideways.
// - the prompt, the app's own questions, in the settings screen's look,
//   its text at 4.5:1.
// e2e/formatBarLook.spec.ts, e2e/statusBar.spec.ts,
// e2e/settingsScreen.spec.ts, e2e/find.spec.ts, e2e/tableMenu.spec.ts and
// e2e/fileNotice.spec.ts check their own parts' colours and contrast. In
// the App on the model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const FOLDER = "/Users/me/notes";
const NOTES = `${FOLDER}/trip-notes.md`;
const BUDGET = `${FOLDER}/budget.md`;
const OTHER = "/Users/me/work/budget.md";
const FILES = {
  [NOTES]: "# Trip notes\n\nWe leave on **Friday**.\n",
  [BUDGET]: "# Budget\n",
  [OTHER]: "# Work budget\n",
};

/**
 * The App in `theme`, with the files open: the two of one name, told apart
 * by their folders, and then the notes, active, with unsaved changes.
 */
async function start(
  page: Page,
  theme: "light" | "dark",
  { offers = [] as ModelOffer[], recent = [] as string[] } = {},
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, offers);
  await installRecent(page, recent);
  await page.addInitScript((theme) => localStorage.setItem("anothermd.theme", theme), theme);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
}

async function openAll(page: Page) {
  for (const path of [BUDGET, OTHER, NOTES]) await openTab(page, path);
  await typeAtEnd(page, " Soon.");
  await expect(page.locator('.tab[data-modified="true"]')).toHaveCount(1);
}

/**
 * WCAG 2's contrast ratio of each pair `measure` names, in the page as it
 * is drawn now: a colour on what is behind it, each element's background
 * and its ancestors' over a white canvas, as e2e/contrast.ts reads them;
 * or a theme property's colour on a background.
 */
function ratios(page: Page, pairs: Record<string, Pair>) {
  return page.evaluate((pairs) => {
    const rgba = (css: string) => {
      const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? [];
      const [r, g, b, a = "1"] = parts.filter(Boolean);
      if (r === undefined) throw new Error(`not an rgb() colour: ${css}`);
      return [Number(r), Number(g), Number(b), Number(a)];
    };
    const over = (top: number[], below: number[]) =>
      [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3]));
    // In the page, or in an editor's shadow root (the find panel).
    const element = (selector: string) => {
      const found =
        document.querySelector(selector) ??
        [...document.querySelectorAll(".cm-host, *")]
          .map((host) => host.shadowRoot?.querySelector(selector))
          .find(Boolean);
      if (!found) throw new Error(`nothing is ${selector}`);
      return found;
    };
    const behind = (from: Element) => {
      const layers: number[][] = [];
      for (let node: Element | null = from; node; ) {
        layers.push(rgba(getComputedStyle(node).backgroundColor));
        node =
          node.parentElement ?? ((node.getRootNode() as Partial<ShadowRoot>).host || null);
      }
      let colour = [255, 255, 255];
      for (const layer of layers.reverse()) colour = over(layer, colour);
      return colour;
    };
    const property = (name: string) => {
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.color = `var(${name})`;
      const colour = rgba(getComputedStyle(probe).color);
      probe.remove();
      return colour;
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out: Record<string, number> = {};
    for (const [name, pair] of Object.entries(pairs)) {
      const on = pair.on;
      const background =
        typeof on === "string"
          ? behind(element(on))
          : over(property(on.property), behind(element(on.over)));
      const colour =
        "property" in pair
          ? over(property(pair.property), background)
          : over(
              rgba(
                getComputedStyle(element(pair.selector)).getPropertyValue(pair.css ?? "color"),
              ),
              background,
            );
      const [hi, lo] = [luminance(colour), luminance(background)].sort((x, y) => y - x);
      out[name] = (hi + 0.05) / (lo + 0.05);
    }
    return out;
  }, pairs);
}

/**
 * A pair to measure: a colour, an element's (its `color`, or the CSS
 * property `css`) or a theme property's; on the background behind an
 * element, or a theme property's colour over that.
 */
type Pair = ({ selector: string; css?: string } | { property: string }) & {
  on: string | { property: string; over: string };
};

const ACTIVE = '.tab[data-active="true"]';
const INACTIVE = '.tab[data-active="false"]';

for (const theme of ["light", "dark"] as const)
  test(`${theme}: every new pair of colours in the window reaches WCAG AA, text 4.5:1 and icons, the unsaved dot, the underline, the focus outline and a field's edge 3:1, at rest and under the pointer`, async ({
    page,
  }, testInfo) => {
    await start(page, theme, { recent: [NOTES, OTHER] });
    await openAll(page);
    await page.mouse.move(1, 500);

    // At rest. The title row and the strip are the later design's
    // (e2e/windowTop.spec.ts has their sizes and the menus').
    const text = await ratios(page, {
      "title row: the file's name": { selector: ".title-name", on: ".title-row" },
      "title row: a menu's title": { selector: ".menubar-title", on: ".title-row" },
      "tab: a name": { selector: `${INACTIVE} .tab-name`, on: INACTIVE },
      "tab: a folder": { selector: `${INACTIVE} .tab-folder`, on: INACTIVE },
      "tab: the active one's name": { selector: `${ACTIVE} .tab-name`, on: ACTIVE },
      "title row: a menu's title under the pointer": {
        property: "--md-text",
        on: { property: "--md-frame-hover-bg", over: ".title-row" },
      },
    });
    const graphics = await ratios(page, {
      "strip: an icon": { selector: ".tab-new svg", on: ".tab-strip" },
      "strip: an icon under the pointer, in the text's colour": {
        property: "--md-text",
        on: { property: "--md-frame-hover-bg", over: ".tab-strip" },
      },
      "tab: a file's icon": { selector: `${INACTIVE} .tab-icon svg`, on: INACTIVE },
      "tab: the unsaved dot, on the active tab": {
        selector: `${ACTIVE} .tab-modified`,
        css: "background-color",
        on: ACTIVE,
      },
      "tab: the unsaved dot, on another": {
        property: "--md-frame-muted",
        on: ".tab-bar",
      },
      "tab: the cross, under the pointer": {
        property: "--md-text",
        on: { property: "--md-frame-hover-bg", over: ACTIVE },
      },
      "tab: the active one's underline, on it": { property: "--md-accent", on: ACTIVE },
      "tab: the underline, beside the other tabs": { property: "--md-accent", on: ".tab-bar" },
      "focus outline: on the title row": { property: "--md-accent", on: ".title-row" },
      "focus outline: on a tab": { property: "--md-accent", on: ".tab-bar" },
      "focus outline: on the active tab": { property: "--md-accent", on: ACTIVE },
      "focus outline: on the formatting toolbar": { property: "--md-accent", on: ".format-bar" },
      "focus outline: on the settings screen, the prompt and the notice": {
        property: "--md-accent",
        on: { property: "--md-settings-bg", over: ".app" },
      },
      "focus outline: on a button": {
        property: "--md-accent",
        on: { property: "--md-button-bg", over: ".app" },
      },
    });

    // Under the pointer, as drawn: a strip button, a tab that isn't the
    // active one, and the active tab's close button.
    await page.locator(".tab-new").hover();
    Object.assign(
      graphics,
      await ratios(page, {
        "strip: an icon under the pointer, as drawn": {
          selector: ".tab-new svg",
          on: ".tab-new",
        },
      }),
    );
    await page.locator(`${INACTIVE} .tab-name`).first().hover();
    Object.assign(
      text,
      await ratios(page, {
        "tab: a name under the pointer, as drawn": {
          selector: `${INACTIVE}:hover .tab-name`,
          on: `${INACTIVE}:hover`,
        },
      }),
    );
    await page.locator(`${ACTIVE} .tab-close`).hover();
    Object.assign(
      graphics,
      await ratios(page, {
        "tab: the cross under the pointer, as drawn": {
          selector: `${ACTIVE} .tab-close svg`,
          on: `${ACTIVE} .tab-close`,
        },
      }),
    );

    // The menus: Open recent's files, the first with the focus, so in the
    // colours under the pointer, then the Export menu's entries.
    await page.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Open recent", exact: true }).hover();
    const recent = page.getByRole("menu", { name: "Open recent" });
    await expect(recent.getByRole("menuitem", { name: /^trip-notes\.md/ })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    const recentTexts = await textContrasts(recent);
    // Reopen closed tab and its key, the files opened, most recent first,
    // the two of one name with their folders, and Clear recent files.
    expect(recentTexts.map((t) => t.text)).toEqual([
      "Reopen closed tab",
      "Ctrl+Shift+T",
      "trip-notes.md",
      "budget.md",
      "work",
      "budget.md",
      "notes",
      "Clear recent files",
    ]);
    recentTexts.forEach((t, i) => (text[`Open recent: ${t.text} (${i})`] = t.ratio));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const exportMenu = page.getByRole("menu", { name: "Export" });
    await expect(exportMenu.getByRole("menuitem").first()).toBeFocused();
    for (const t of await textContrasts(exportMenu)) text[`Export menu: ${t.text}`] = t.ratio;
    await page.keyboard.press("Escape");

    // The find panel's fields: the lower edge, which marks each as one.
    await page.keyboard.press("Control+f");
    await expect(page.locator(".md-find-field").first()).toBeFocused();
    Object.assign(
      graphics,
      await ratios(page, {
        "find panel: a field's lower edge": {
          selector: ".md-find-field",
          css: "border-bottom-color",
          on: ".cm-panels",
        },
        "find panel: the focus outline": { property: "--md-accent", on: ".cm-panels" },
      }),
    );
    await page.keyboard.press("Escape");

    console.log(
      `[${testInfo.project.name}] ${theme} window contrast: ${JSON.stringify({ text, graphics })}`,
    );
    expect(Object.keys(text)).toHaveLength(19);
    for (const [what, ratio] of Object.entries(text))
      expect(ratio, `${theme}: ${what}`).toBeGreaterThanOrEqual(4.5);
    expect(Object.keys(graphics)).toHaveLength(18);
    for (const [what, ratio] of Object.entries(graphics))
      expect(ratio, `${theme}: ${what}`).toBeGreaterThanOrEqual(3);
  });

/** The prompt's look: the settings screen's. */
const PROMPT_LOOK = {
  light: {
    background: "rgb(255, 255, 255)",
    border: "rgb(217, 217, 221)",
    shadow: "rgba(0, 0, 0, 0.24) 0px 16px 48px 0px",
    scrim: "rgba(20, 20, 25, 0.28)",
    muted: "rgb(105, 105, 105)",
    control: "rgb(239, 239, 241)",
    controlHover: "rgb(228, 228, 231)",
    accent: "rgb(15, 108, 189)",
  },
  dark: {
    background: "rgb(43, 43, 43)",
    border: "rgb(69, 69, 69)",
    shadow: "rgba(0, 0, 0, 0.55) 0px 16px 48px 0px",
    scrim: "rgba(0, 0, 0, 0.5)",
    muted: "rgb(166, 166, 166)",
    control: "rgb(56, 56, 56)",
    controlHover: "rgb(68, 68, 68)",
    accent: "rgb(98, 171, 245)",
  },
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the prompt has the settings screen's look, its file's name first and its folder after, quieter, and every piece of its text at 4.5:1, at rest and under the pointer`, async ({
    page,
  }) => {
    const offer = { id: 3, path: NOTES, savedAt: Date.UTC(2026, 10, 9), contents: "Before\n" };
    await start(page, theme, { offers: [offer] });
    const prompt = page.getByRole("dialog");
    await expect(prompt.locator(".prompt-file")).toHaveAttribute("title", NOTES);
    await expect(prompt).toHaveAccessibleName(/^trip-notes\.md, in \/Users\/me\/notes AnotherMD stopped part-way through saving this file, on /);
    const look = await prompt.evaluate((element) => {
      const style = (selector: string) => getComputedStyle(element.querySelector(selector) ?? element);
      const own = getComputedStyle(element);
      const button = style(".choices button");
      return {
        background: own.backgroundColor,
        border: own.borderTopColor,
        radius: own.borderTopLeftRadius,
        shadow: own.boxShadow,
        scrim: getComputedStyle(element, "::backdrop").backgroundColor,
        fontSize: own.fontSize,
        // Its heading, in the settings screen's title's style.
        heading: { size: style(".prompt-file-name").fontSize, weight: style(".prompt-file-name").fontWeight },
        // Its folder, as the screen's help lines.
        folder: { colour: style(".prompt-file-folder").color, size: style(".prompt-file-folder").fontSize },
        // Its buttons, the screen's button: no outline, 7-pixel corners,
        // the control's background, 13-pixel text.
        button: {
          border: button.borderTopColor,
          radius: button.borderTopLeftRadius,
          background: button.backgroundColor,
          size: button.fontSize,
          height: (element.querySelector(".choices button") as HTMLElement).getBoundingClientRect().height,
        },
      };
    });
    const want = PROMPT_LOOK[theme];
    expect(look).toEqual({
      background: want.background,
      border: want.border,
      radius: "10px",
      shadow: want.shadow,
      scrim: want.scrim,
      fontSize: "14px",
      heading: { size: "16px", weight: "600" },
      folder: { colour: want.muted, size: "12.5px" },
      button: {
        border: "rgba(0, 0, 0, 0)",
        radius: "7px",
        background: want.control,
        size: "13px",
        height: 33.5,
      },
    });
    // The answer that changes nothing is the default: it has the focus,
    // with the screen's focus outline.
    const safe = prompt.getByRole("button", { name: "Not now", exact: true });
    await expect(safe).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(safe).toBeFocused();
    expect(
      await safe.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
      }),
    ).toEqual(["solid", "2px", want.accent, "2px"]);

    const buttons = prompt.getByRole("button");
    await buttons.first().hover();
    await expect(buttons.first()).toHaveCSS("background-color", want.controlHover);
    const shown = await textContrasts(prompt);
    // The file's name and folder, the question, and each answer.
    expect(shown.map((t) => t.text)).toEqual([
      "trip-notes.md",
      FOLDER,
      expect.stringMatching(/^AnotherMD stopped part-way through saving this file, on /),
      "Restore",
      "Delete the copy",
      "Not now",
    ]);
    for (const { text, ratio } of shown)
      expect(ratio, `${theme}: ${text}`).toBeGreaterThanOrEqual(4.5);
  });

/** Each of the tab strip's buttons: its name, tooltip and key. */
const STRIP = [
  { name: "New tab", title: "New tab (Ctrl+N)", keys: "Control+N" },
  { name: "Export", title: "Export (Ctrl+Shift+E)", keys: "Control+Shift+E" },
  { name: "Settings", title: "Settings (Ctrl+,)", keys: "Control+," },
];

test("the strip's buttons are Lucide's icons, each with its name and key as its tooltip, and the Tab order goes from the menus to the tabs, then the buttons", async ({
  page,
}) => {
  await start(page, "light");
  await openAll(page);
  const drawn = await page.locator(".tab-strip .strip-button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const icons = [...button.querySelectorAll("svg")];
      return {
        name: button.getAttribute("aria-label"),
        title: button.getAttribute("title"),
        keys: button.getAttribute("aria-keyshortcuts"),
        // Lucide's, drawn in the colour of the text around them, and
        // hidden from assistive technology: the name is the button's.
        icons: icons.map((svg) => ({
          lucide: svg.classList.contains("lucide"),
          stroke: svg.getAttribute("stroke"),
          hidden: svg.getAttribute("aria-hidden"),
          width: svg.getBoundingClientRect().width,
        })),
      };
    }),
  );
  expect(drawn.map(({ name, title, keys }) => ({ name, title, keys }))).toEqual(STRIP);
  for (const button of drawn)
    expect(button.icons, button.name ?? "").toEqual([
      { lucide: true, stroke: "currentColor", hidden: "true", width: 16 },
    ]);
  for (const { name } of STRIP)
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(1);
  // One stop for the menus, one for the tabs, then each button.
  await page.getByRole("menubar").getByRole("menuitem", { name: "File" }).focus();
  const order: string[] = [];
  for (let i = 0; i < 2 + STRIP.length; i++) {
    order.push(
      await page.evaluate(() => {
        const focused = document.activeElement;
        return focused?.getAttribute("aria-label") ?? focused?.textContent ?? "";
      }),
    );
    await page.keyboard.press("Tab");
  }
  expect(order).toEqual(["File", "trip-notes.md", ...STRIP.map(({ name }) => name)]);
});

test("at 800 pixels, the title row, the tab strip, the formatting toolbar and the status bar are each one row, at the designs' heights, with nothing cut off and nothing scrolling sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await start(page, "light");
  await openAll(page);
  await page.keyboard.press("Control+s");
  await expect(page.locator(".status-bar .status")).toContainText("Saved");
  const drawn = await page.evaluate(() => {
    const box = (element: Element) => {
      const { left, right, top, bottom, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, height };
    };
    const rows = (selector: string, items: string) => {
      const parent = document.querySelector(selector)!;
      const children = [...parent.querySelectorAll<HTMLElement>(items)].filter(
        (child) => child.getBoundingClientRect().width > 0,
      );
      const boxes = children.map((child) => child.getBoundingClientRect());
      return {
        ...box(parent),
        // On one row: every item's box beside every other's, none below.
        oneRow:
          boxes.length > 0 &&
          Math.max(...boxes.map((b) => b.top)) < Math.min(...boxes.map((b) => b.bottom)),
        // Every item in the window, with nothing cut off inside it.
        inside: children.every((child) => {
          const { left, right } = child.getBoundingClientRect();
          return left >= 0 && right <= window.innerWidth;
        }),
        whole: children.every(
          (child) =>
            child.scrollWidth <= child.clientWidth + 0.5 &&
            child.scrollHeight <= child.clientHeight + 0.5,
        ),
      };
    };
    return {
      width: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      titleRow: rows(".title-row", ".title-icon, .menubar-title, .title-name"),
      tabs: rows(".tab-strip", ".tab, .strip-button"),
      formatBar: rows(".format-bar", "button"),
      statusBar: rows(".status-bar", ".status, .status-position, .status-counts > span"),
      editors: box(document.querySelector(".editors")!),
    };
  });
  expect(drawn.pageWidth).toBe(drawn.width);
  for (const part of ["titleRow", "tabs", "formatBar", "statusBar"] as const) {
    expect(drawn[part].oneRow, part).toBe(true);
    expect(drawn[part].inside, part).toBe(true);
    // A tab's name ends in an ellipsis where it is too long, as it always
    // has (e2e/tabBar.spec.ts): only the bars' own controls must be whole.
    if (part !== "tabs") expect(drawn[part].whole, part).toBe(true);
    expect(drawn[part].left, part).toBe(0);
    expect(drawn[part].right, part).toBe(drawn.width);
  }
  // The designs' heights: a 32-pixel title row and a 38-pixel tab strip; a
  // 44-pixel formatting toolbar, which includes the line along its foot;
  // and a 26-pixel bottom bar.
  expect(drawn.titleRow.top).toBe(0);
  expect(drawn.titleRow.height).toBe(32);
  expect(drawn.tabs.height).toBe(38);
  expect(drawn.formatBar.height).toBe(44);
  expect(drawn.statusBar.height).toBe(26);
  // In order down the window, the editor between the formatting toolbar
  // and the status bar.
  expect(drawn.tabs.top).toBe(drawn.titleRow.bottom);
  expect(drawn.formatBar.top).toBe(drawn.tabs.bottom);
  expect(drawn.editors.top).toBe(drawn.formatBar.bottom);
  expect(drawn.statusBar.top).toBe(drawn.editors.bottom);
  expect(drawn.statusBar.bottom).toBe(600);
});
