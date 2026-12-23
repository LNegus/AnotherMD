import { expect, type Locator, type Page, test } from "@playwright/test";
import { choose as chooseMenu } from "./menus.ts";
import type { EditorSnapshot } from "./appTheme.ts";
import { textContrasts, type TextContrast } from "./contrast.ts";
import {
  chooseTheme,
  expectThemeChoice,
  settingsButton,
} from "./settingsScreen.ts";
import { expectSaved } from "./saved.ts";

// The light and dark themes. The real App and editor, with Tauri's IPC
// replaced by a model of the Rust commands, as app.spec.ts has it:
// `open_file` gives DOC, `save_file` keeps what it's given, and
// `image_file` refuses, so the document's image is drawn broken.
//
// The OS's setting is Playwright's emulated `prefers-color-scheme`, which
// a test can change while the page is open. The choice is the radio group
// labelled Theme, once on the toolbar and now in the settings screen
// (src/Settings.tsx): a test opens the screen from the tab strip's
// Settings button (once the toolbar's), chooses, and closes it
// (e2e/settingsScreen.ts). The choice is one of the store's settings now
// (src/settings.ts), under the key it always had. The built app, under the
// desktop CSP, is e2e/csp.spec.ts's: there the dark theme's styles, and
// the theme in the first frame, are checked too.

const PATH = "/fake/theme.md";
const DOC = [
  "# Title",
  "",
  "Body text with a [link](https://example.com/) and `inline code`.",
  "",
  // The contrast test's: links and inline code inside one another, and
  // inside a heading, in a level small enough for AA's 4.5:1 to apply.
  "Nested: [`code in a link`](https://example.com/).",
  "",
  "###### Small heading with `heading code`, a [heading link](https://example.com/) and [`linked heading code`](https://example.com/)",
  "",
  "- item",
  "- [ ] task",
  "",
  "> quoted",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "| A | B |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "![missing](missing.png)",
  "",
  // Enough to scroll.
  ...Array.from({ length: 80 }, (_, i) => `Filler paragraph ${i + 1}.\n`),
].join("\n");

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];
const KEY = "anothermd.theme";

interface ThemeTest {
  saves: string[];
}

declare global {
  interface Window {
    themeTest: ThemeTest;
    osChanged?: Promise<void>;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ({ path, doc }) => {
      const state: ThemeTest = { saves: [] };
      window.themeTest = state;
      const invoke = (cmd: string, args: { contents?: string }) => {
        // The page's generation (src-tauri/src/page.rs).
        if (cmd === "start_page") return Promise.resolve(1);
        if (cmd === "open_file")
          return Promise.resolve({
            kind: "opened",
            id: 1,
            path,
            contents: doc,
            recovery: [],
          });
        // The one tab (src-tauri/src/document.rs, `set_tabs`).
        if (cmd === "set_tabs") return Promise.resolve(null);
        // No file passed to the app (src-tauri/src/passed.rs).
        if (cmd === "open_passed") return Promise.resolve(null);
        if (cmd === "save_file" && typeof args.contents === "string") {
          state.saves.push(args.contents);
          return Promise.resolve(new TextEncoder().encode(args.contents).length);
        }
        if (cmd === "image_file")
          return Promise.reject(new Error("not an image file"));
        return Promise.reject(new Error(`unexpected command ${cmd}`));
      };
      Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke } });
    },
    { path: PATH, doc: DOC },
  );
});

const html = (page: Page) => page.locator("html");
const LABELS = { system: "System", light: "Light", dark: "Dark" } as const;
type Choice = keyof typeof LABELS;
/** Choose `choice` in the settings screen. */
const choose = (page: Page, choice: Choice) => chooseTheme(page, LABELS[choice]);
/** The settings screen has `choice` chosen. */
const expectChosen = (page: Page, choice: Choice) =>
  expectThemeChoice(page, LABELS[choice]);

/** Open DOC and wait until everything the look reads is drawn. */
async function openDoc(page: Page) {
  await chooseMenu(page, "File", "Open…");
  await expect(page.locator(".title-name")).toHaveAttribute("title", PATH);
  await expect(keyword(page)).toBeAttached();
  await expect(page.locator(".cm-lp-image-broken")).toBeAttached();
  await expect(page.locator(".cm-lp-table td").first()).toBeAttached();
}

/** `const` in the js block, highlighted once its language has loaded. */
const keyword = (page: Page) =>
  page.locator(".cm-lp-codeblock span", { hasText: /^const$/ });

/** DOC's first paragraph, with a plain link and plain inline code. */
const bodyLine = (page: Page) => page.locator(".cm-line", { hasText: "Body text" });

/** Call one of e2e/appTheme.ts's functions in the App's page. */
function inPage(page: Page, name: "snapshot"): Promise<EditorSnapshot>;
function inPage(page: Page, name: "markView" | "focusEditor"): Promise<void>;
function inPage(page: Page, name: string) {
  return page.evaluate(
    async ([url, name]) => {
      const helpers = (await import(url)) as Record<string, () => unknown>;
      return helpers[name]();
    },
    ["/e2e/appTheme.ts", name] as const,
  );
}

/**
 * Change the OS's setting to `scheme`, which must differ from what it is,
 * and wait until the page has seen it change.
 */
async function osChangesTo(page: Page, scheme: Theme) {
  await page.evaluate(() => {
    window.osChanged = new Promise<void>((resolve) =>
      matchMedia("(prefers-color-scheme: dark)").addEventListener(
        "change",
        () => resolve(),
        { once: true },
      ),
    );
  });
  await page.emulateMedia({ colorScheme: scheme });
  // The app's listener was added before this one, so it has run too.
  await page.evaluate(() => window.osChanged);
}

// What follows the theme: the page, the title
// row (once the toolbar), the status and the Settings button, a native
// control, where the theme choice was; the editor's text and caret; and
// each live preview element. The selection is checked where there is one,
// in the switching test. Playwright's CSS locators reach into the editor's
// shadow root.
const PROBES: Record<string, [(page: Page) => Locator, string[]]> = {
  page: [(p) => p.locator("html"), ["background-color", "color", "color-scheme"]],
  // The title row, in the frame's shade, with the text's colour.
  titleRow: [(p) => p.locator(".title-row"), ["background-color", "color"]],
  status: [(p) => p.getByRole("status"), ["color"]],
  choice: [settingsButton, ["color-scheme"]],
  editor: [(p) => p.locator(".cm-editor"), ["color", "background-color"]],
  caret: [(p) => p.locator(".cm-cursor").first(), ["border-left-color"]],
  heading: [
    (p) => p.locator(".cm-lp-h1 span", { hasText: "Title" }).last(),
    ["color"],
  ],
  link: [(p) => bodyLine(p).locator(".cm-lp-link"), ["color"]],
  code: [(p) => bodyLine(p).locator(".cm-lp-code"), ["background-color"]],
  bullet: [(p) => p.locator(".cm-lp-bullet").first(), ["color"]],
  task: [(p) => p.locator("input.cm-lp-task"), ["color-scheme"]],
  quote: [(p) => p.locator(".cm-line", { hasText: "quoted" }), ["background-image"]],
  codeLine: [(p) => p.locator(".cm-lp-codeblock").first(), ["background-color"]],
  keyword: [keyword, ["color"]],
  tableCell: [(p) => p.locator(".cm-lp-table td").first(), ["border-bottom-color"]],
  brokenImage: [
    (p) => p.locator(".cm-lp-image-broken"),
    ["color", "border-top-color"],
  ],
};

const rule = (colour: string) => `linear-gradient(${colour}, ${colour})`;
/** Dark's code background, white at 5.3%, as the browsers give it. */
const WHITE_WASH = "rgba(255, 255, 255, 0.055)";
const LOOK: Record<Theme, Record<string, Record<string, string>>> = {
  // The page's white and light colour scheme were once the browser's
  // defaults, with nothing set; now the light theme names them
  // (src/themes.css). Around the editor, the design's look: the text
  // #2b2b2b on white, the title row in the frame's shade and the status
  // bar's text muted. The editor's are the design's look too
  // (e2e/csp.spec.ts checks the same values).
  light: {
    page: {
      "background-color": "rgb(255, 255, 255)",
      color: "rgb(43, 43, 43)",
      "color-scheme": "light",
    },
    titleRow: { "background-color": "rgb(245, 245, 246)", color: "rgb(43, 43, 43)" },
    status: { color: "rgb(105, 105, 105)" },
    choice: { "color-scheme": "light" },
    editor: { color: "rgb(43, 43, 43)", "background-color": "rgb(255, 255, 255)" },
    caret: { "border-left-color": "rgb(43, 43, 43)" },
    heading: { color: "rgb(43, 43, 43)" },
    link: { color: "rgb(15, 108, 189)" },
    code: { "background-color": "rgba(0, 0, 0, 0.04)" },
    bullet: { color: "rgb(107, 107, 107)" },
    task: { "color-scheme": "light" },
    quote: { "background-image": rule("rgb(214, 214, 217)") },
    codeLine: { "background-color": "rgba(0, 0, 0, 0.04)" },
    keyword: { color: "rgb(119, 0, 136)" },
    tableCell: { "border-bottom-color": "rgb(227, 227, 230)" },
    brokenImage: {
      color: "rgb(107, 107, 107)",
      "border-top-color": "rgb(154, 154, 154)",
    },
  },
  // Around the editor, the design's look: the page #1e1e1e, the title row
  // lighter, in the frame's shade. The editor's: the design's too.
  dark: {
    page: {
      "background-color": "rgb(30, 30, 30)",
      color: "rgb(227, 227, 227)",
      "color-scheme": "dark",
    },
    titleRow: {
      "background-color": "rgb(42, 42, 42)",
      color: "rgb(227, 227, 227)",
    },
    status: { color: "rgb(166, 166, 166)" },
    choice: { "color-scheme": "dark" },
    editor: {
      color: "rgb(227, 227, 227)",
      "background-color": "rgb(30, 30, 30)",
    },
    caret: { "border-left-color": "rgb(227, 227, 227)" },
    heading: { color: "rgb(227, 227, 227)" },
    link: { color: "rgb(98, 171, 245)" },
    code: { "background-color": WHITE_WASH },
    bullet: { color: "rgb(160, 160, 160)" },
    task: { "color-scheme": "dark" },
    quote: { "background-image": rule("rgb(74, 74, 74)") },
    codeLine: { "background-color": WHITE_WASH },
    keyword: { color: "rgb(198, 120, 221)" },
    tableCell: { "border-bottom-color": "rgb(58, 58, 58)" },
    brokenImage: {
      color: "rgb(160, 160, 160)",
      "border-top-color": "rgb(160, 160, 160)",
    },
  },
};

/** The selection's colour, with and without focus. */
const SELECTION = {
  light: { focused: "rgb(215, 212, 240)", unfocused: "rgb(217, 217, 217)" },
  dark: { focused: "rgb(62, 68, 81)", unfocused: "rgb(62, 68, 81)" },
};

/**
 * The same with no file open: the page, the title row and the window with
 * no file open.
 */
const EMPTY_PROBES = ["page", "titleRow", "choice"];
const emptyLook = (theme: Theme) => ({
  ...Object.fromEntries(EMPTY_PROBES.map((name) => [name, LOOK[theme][name]])),
  empty: { color: LOOK[theme].page.color },
});

async function computed(locator: Locator, properties: string[]) {
  return locator.evaluate(
    (el, properties) =>
      Object.fromEntries(
        properties.map((p) => [p, getComputedStyle(el).getPropertyValue(p)]),
      ),
    properties,
  );
}

async function look(page: Page) {
  const out: Record<string, Record<string, string>> = {};
  for (const [name, [probe, properties]] of Object.entries(PROBES))
    out[name] = await computed(probe(page), properties);
  return out;
}

async function lookEmpty(page: Page) {
  const out: Record<string, Record<string, string>> = {};
  for (const name of EMPTY_PROBES) {
    const [probe, properties] = PROBES[name];
    out[name] = await computed(probe(page), properties);
  }
  out.empty = await computed(page.locator(".start-page"), ["color"]);
  return out;
}

for (const [first, second] of [
  ["light", "dark"],
  ["dark", "light"],
] as const)
  test(`System follows the OS, ${first} at the start, then ${second} and back while the app is open`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.emulateMedia({ colorScheme: first });
    await page.goto("/");
    await expectChosen(page, "system");
    await expect(html(page)).toHaveAttribute("data-theme", first);
    expect(await lookEmpty(page)).toEqual(emptyLook(first));
    await osChangesTo(page, second);
    await expect(html(page)).toHaveAttribute("data-theme", second);
    expect(await lookEmpty(page)).toEqual(emptyLook(second));
    await osChangesTo(page, first);

    await openDoc(page);
    expect(await look(page)).toEqual(LOOK[first]);
    for (const scheme of [second, first]) {
      await osChangesTo(page, scheme);
      await expect(html(page)).toHaveAttribute("data-theme", scheme);
      expect(await look(page)).toEqual(LOOK[scheme]);
      expect((await inPage(page, "snapshot")).dark).toBe(scheme === "dark");
    }
    await expectChosen(page, "system");
    expect(errors).toEqual([]);
  });

for (const [os, chosen] of [
  ["dark", "light"],
  ["light", "dark"],
] as const)
  test(`${chosen === "light" ? "Light" : "Dark"} overrides the OS in ${os}, survives a reload, and System gives it back`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.emulateMedia({ colorScheme: os });
    await page.goto("/");
    await openDoc(page);
    expect(await look(page)).toEqual(LOOK[os]);

    await choose(page, chosen);
    await expect(html(page)).toHaveAttribute("data-theme", chosen);
    expect(await look(page)).toEqual(LOOK[chosen]);
    expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe(
      chosen,
    );
    // The OS changing, either way, doesn't move it.
    for (const scheme of [chosen, os]) {
      await osChangesTo(page, scheme);
      await expect(html(page)).toHaveAttribute("data-theme", chosen);
    }

    // A restart: the same choice, from the first frame's markup on
    // (public/theme.js; the first frame itself is csp.spec.ts's).
    await page.reload();
    await expectChosen(page, chosen);
    await expect(html(page)).toHaveAttribute("data-theme", chosen);
    expect(await lookEmpty(page)).toEqual(emptyLook(chosen));
    await openDoc(page);
    expect(await look(page)).toEqual(LOOK[chosen]);

    // System: the OS's again, live, and remembered.
    await choose(page, "system");
    await expect(html(page)).toHaveAttribute("data-theme", os);
    expect(await look(page)).toEqual(LOOK[os]);
    await page.reload();
    await expectChosen(page, "system");
    await expect(html(page)).toHaveAttribute("data-theme", os);
    await osChangesTo(page, chosen);
    await expect(html(page)).toHaveAttribute("data-theme", chosen);
    expect(errors).toEqual([]);
  });

// public/theme.js sets the theme before the app's modules run, from the
// same stored choice and by the same rule as src/theme.ts. With the app's
// entry module blocked, only it runs: each stored value, under each OS
// setting, gives the theme the app then shows and keeps.
test("public/theme.js alone gives the theme the app shows, for every stored choice and OS setting", async ({
  page,
}) => {
  for (const os of THEMES)
    for (const stored of [null, "system", "light", "dark", "sepia"]) {
      const expected = stored === "light" || stored === "dark" ? stored : os;
      await page.emulateMedia({ colorScheme: os });
      await page.goto("/");
      await page.evaluate(
        ([key, stored]) =>
          stored === null
            ? localStorage.removeItem(key)
            : localStorage.setItem(key, stored),
        [KEY, stored] as const,
      );
      // Only public/theme.js.
      await page.route("**/src/main.tsx", (route) => route.abort());
      await page.reload();
      const beforeApp = await html(page).getAttribute("data-theme");
      expect(await page.locator("#root").evaluate((el) => el.childElementCount)).toBe(0);
      await page.unroute("**/src/main.tsx");
      // The app.
      await page.reload();
      const chosen = stored === "light" || stored === "dark" ? stored : "system";
      await expectChosen(page, chosen);
      const app = await html(page).getAttribute("data-theme");
      expect({ os, stored, beforeApp, app }).toEqual({
        os,
        stored,
        beforeApp: expected,
        app: expected,
      });
    }
});

test("switching the theme keeps the document's bytes, the selection, the scroll position and undo, and doesn't mount the editor again", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await openDoc(page);
  // An edit to undo, and a selection: the edit's last 4 characters.
  await page.locator(".cm-line", { hasText: "Body text" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!!");
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Shift+ArrowLeft");
  const lineEnd = DOC.indexOf("`inline code`.") + "`inline code`.".length;
  const edited = `${DOC.slice(0, lineEnd)}!!${DOC.slice(lineEnd)}`;
  const scroller = page.locator(".editor-host");
  // Each key above asks CodeMirror to scroll the caret into view, which it
  // does in the next frame's measure (@codemirror/view, EditorView.measure).
  // Let that frame run first: on a busy machine it could otherwise come
  // after the scroll below, and scroll back up to the caret.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await scroller.evaluate((el) => (el.scrollTop = 150));
  await inPage(page, "markView");
  const before = await inPage(page, "snapshot");
  expect(before).toEqual({
    doc: edited,
    selection: [{ anchor: lineEnd + 2, head: lineEnd - 2 }],
    undo: 1,
    dark: false,
    sameView: true,
  });
  const scrollTop = await scroller.evaluate((el) => el.scrollTop);
  expect(scrollTop).toBe(150);

  // Each way of switching: the choice, both ways, then the OS through
  // System, both ways.
  const switches: [string, () => Promise<unknown>, Theme][] = [
    ["Dark", () => choose(page, "dark"), "dark"],
    ["Light", () => choose(page, "light"), "light"],
    [
      "System, with the OS dark",
      async () => {
        await page.emulateMedia({ colorScheme: "dark" });
        await choose(page, "system");
      },
      "dark",
    ],
    ["the OS light", () => osChangesTo(page, "light"), "light"],
  ];
  for (const [name, action, theme] of switches) {
    await action();
    await expect(html(page), name).toHaveAttribute("data-theme", theme);
    expect(await inPage(page, "snapshot"), name).toEqual({
      ...before,
      dark: theme === "dark",
    });
    expect(await scroller.evaluate((el) => el.scrollTop), name).toBe(scrollTop);
    await expect(page.locator(".cm-editor"), name).toHaveCount(1);
    // The selection is still drawn, in the theme's colour: CodeMirror's
    // base theme's in light, which differs with focus, One Dark's in dark.
    const editor = page.locator(".cm-editor");
    const focused = await editor.evaluate((el) =>
      el.classList.contains("cm-focused"),
    );
    expect(
      await computed(page.locator(".cm-selectionBackground").first(), [
        "background-color",
      ]),
      name,
    ).toEqual({
      "background-color": SELECTION[theme][focused ? "focused" : "unfocused"],
    });
  }

  // The document's bytes: what Save writes.
  await page.keyboard.press("Control+s");
  await expectSaved(page.getByRole("status"), new TextEncoder().encode(edited).length);
  expect(await page.evaluate(() => window.themeTest.saves)).toEqual([edited]);
  // Undo still has the edit.
  await inPage(page, "focusEditor");
  await page.keyboard.press("Control+z");
  expect((await inPage(page, "snapshot")).doc).toBe(DOC);
  expect(errors).toEqual([]);
});

const contrastGroup = (t: TextContrast) =>
  [t.block, t.link && "link", t.code && "code"].filter(Boolean).join(" ");

for (const theme of THEMES)
  test(`${theme}: body text, headings, links and inline code reach WCAG AA contrast, 4.5:1, also inside one another`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/");
    const emptyState = await textContrasts(page.locator(".start-heading"));
    await openDoc(page);
    // The caret to the blank line between the heading and the body text,
    // so no line measured is being edited: their syntax is hidden.
    await inPage(page, "focusEditor");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(".cm-lp-h1")).toHaveText("Title");
    await expect(page.locator(".cm-lp-h6")).toHaveText(
      "Small heading with heading code, a heading link and linked heading code",
    );
    await expect(page.locator(".cm-line", { hasText: "Nested" })).toHaveText(
      "Nested: code in a link.",
    );
    const texts = await textContrasts(
      page
        .locator(".cm-line")
        .filter({ hasText: /^(Title|Body text|Nested|Small heading)/ }),
    );
    // Every combination DOC has, so none is left out unmeasured.
    const lowest: Record<string, number> = {};
    for (const t of texts)
      lowest[contrastGroup(t)] = Math.min(lowest[contrastGroup(t)] ?? Infinity, t.ratio);
    lowest["empty state"] = Math.min(...emptyState.map((t) => t.ratio));
    console.log(`[${testInfo.project.name}] ${theme} contrast: ${JSON.stringify(lowest)}`);
    expect(Object.keys(lowest).sort()).toEqual(
      [
        "h1",
        "body",
        "body link",
        "body code",
        "body link code",
        "h6",
        "h6 code",
        "h6 link",
        "h6 link code",
        "empty state",
      ].sort(),
    );
    for (const t of [...emptyState, ...texts])
      expect(t.ratio, `${contrastGroup(t)}: ${JSON.stringify(t.text)}`).toBeGreaterThanOrEqual(4.5);
  });
