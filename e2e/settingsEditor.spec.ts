import { expect, type Page, test } from "@playwright/test";
import type { Settings } from "../src/settings.ts";
import {
  A,
  activeTab,
  B,
  C,
  expectTabs,
  label,
  lines,
  newTab,
  openTab,
  restart,
  settle,
  start,
  typeAtEnd,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import {
  closeSettings,
  drawn,
  editors,
  frames,
  kept,
  mark,
  openSettings,
  screen,
  sendKey,
  settings,
  showCategory,
  sizeShown,
  STORE,
  type Store,
  switchFor,
  TEXT_SIZES,
} from "./settingsScreen.ts";

// What two of the settings do to the editors: spell check, which is the
// `spellcheck` attribute on every tab's editor content, and the editor's
// text size, with its shortcuts (Ctrl+=, Ctrl+−, Ctrl+0; src/shortcuts.ts)
// and the screen's buttons. In the App on the model of the Rust commands
// (e2e/rust.ts). The editor's own half, with no App, is
// e2e/editorSettings.spec.ts's.
//
// Not tested here, on any platform: the spell check itself. Playwright
// sees only the attribute; whether the webview then checks, and with which
// dictionaries, is the webview's and the system's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () =>
  Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

const size = async (page: Page) => (await settings(page)).textSize;

/** A document long enough to scroll, with a heading, code and a table. */
const LONG = [
  "# Title",
  "",
  "Some `code` here.",
  "",
  "| A | B |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  ...Array.from({ length: 200 }, (_, i) => `Paragraph ${i + 1} with some words in it.\n`),
].join("\n");
const LONG_PATH = "/fake/long.md";

/** Press Ctrl+Shift+= as a US keyboard sends it: the `+` key. */
async function pressPlus(page: Page, modifier = "Control") {
  await page.keyboard.down(modifier);
  await page.keyboard.down("Shift");
  await page.keyboard.press("+");
  await page.keyboard.up("Shift");
  await page.keyboard.up(modifier);
}

/**
 * A size in px, to a hundredth of a pixel: WebKit computes 1.9 em of 32 px
 * as 60.799999px.
 */
const px = (size: string) => `${Math.round(parseFloat(size) * 100) / 100}px`;

/** editors() with each heading's size in px(). */
const sized = async (page: Page) =>
  (await editors(page)).map((editor) => ({
    ...editor,
    headingSize: editor.headingSize === null ? null : px(editor.headingSize),
  }));

/** The font sizes of everything around the editors. */
function around(page: Page) {
  return page.evaluate(() => {
    const size = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).fontSize : "none";
    };
    return {
      html: size("html"),
      body: size("body"),
      titleRow: size(".title-row"),
      menuTitle: size(".menubar-title"),
      name: size(".title-name"),
      // The status, in the status bar while it shows, and the bar.
      status: size(".status"),
      statusBar: size(".status-bar"),
      tabBar: size(".tab-bar"),
      tab: size('.tab [role="tab"]'),
      // The editor's scroller, whose padding is in em.
      editorHost: size(".editor-host"),
      // Nothing is set on the page itself.
      htmlStyle: document.documentElement.getAttribute("style"),
      bodyStyle: document.body.getAttribute("style"),
    };
  });
}

/** The same for the two dialogs' text; the screen must be open. */
function dialogs(page: Page) {
  return page.evaluate(() => {
    const size = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).fontSize : "none";
    };
    return {
      screen: size("dialog.settings"),
      heading: size("dialog.settings h2"),
      label: size("dialog.settings label"),
      button: size("dialog.settings button"),
      output: size("dialog.settings output"),
      prompt: size("dialog.prompt"),
    };
  });
}

// ---------------------------------------------------------------- spell check

test("spell check is off by default, with spellcheck=false on each tab's editor, and On sets true in every tab, open or opened later", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await openTab(page, B);
  await mark(page);
  const before = await editors(page);
  expect(before).toMatchObject([
    { spellcheck: "false", shown: false, doc: "Original A edited\n" },
    { spellcheck: "false", shown: true, doc: "Original B\n" },
  ]);

  // On: the shown tab and the hidden one, at once.
  await openSettings(page);
  await showCategory(page, "Editor");
  const check = switchFor(page, "Spell check");
  await expect(check).not.toBeChecked();
  await check.check();
  expect(await editors(page)).toEqual(
    before.map((editor) => ({ ...editor, spellcheck: "true", marked: true })),
  );
  expect((await kept(page)).spellCheck).toBe("true");
  await closeSettings(page);

  // Tabs opened later: a file, and a new document.
  await openTab(page, C);
  await newTab(page);
  expect((await editors(page)).map((editor) => editor.spellcheck)).toEqual([
    "true",
    "true",
    "true",
    "true",
  ]);

  // Off: exactly as it was, in all four.
  await mark(page);
  const on = await editors(page);
  await openSettings(page);
  await showCategory(page, "Editor");
  await check.uncheck();
  expect(await editors(page)).toEqual(
    on.map((editor) => ({ ...editor, spellcheck: "false" })),
  );
  expect((await kept(page)).spellCheck).toBe("false");
  await closeSettings(page);
  // Nothing else about an editor's content changed either way: the first
  // two tabs are as they were before spell check was ever on.
  expect((await editors(page)).slice(0, 2)).toEqual(
    before.map((editor, i) => ({ ...editor, shown: false, marked: true, undo: before[i].undo })),
  );
  await expectTabs(page, ["A.md •", "B.md", "C.md", "[Untitled]"]);
  expect((await rust(page)).writes).toEqual([]);
});

test("spell check is kept across a reload, on the tabs that come back and on new ones", async ({
  page,
}) => {
  errors = await start(page, { restarts: true });
  await openTab(page, A);
  await openTab(page, B);
  await openSettings(page);
  await showCategory(page, "Editor");
  await switchFor(page, "Spell check").check();
  await closeSettings(page);

  await restart(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  expect((await settings(page)).spellCheck).toBe(true);
  // From the moment each editor is mounted.
  expect((await editors(page)).map((editor) => editor.spellcheck)).toEqual(["true", "true"]);
  await openTab(page, C);
  expect((await editors(page)).map((editor) => editor.spellcheck)).toEqual([
    "true",
    "true",
    "true",
  ]);
  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(switchFor(page, "Spell check")).toBeChecked();
  await switchFor(page, "Spell check").uncheck();
  await closeSettings(page);

  await restart(page);
  expect((await settings(page)).spellCheck).toBe(false);
  expect((await editors(page)).map((editor) => editor.spellcheck)).toEqual([
    "false",
    "false",
    "false",
  ]);
});

// ------------------------------------------------------------------ text size

test("Ctrl+= and Ctrl++ make the text one size larger, Ctrl+− one smaller and Ctrl+0 the default, with the number pad's keys too", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  expect(await size(page)).toBe(16);
  expect((await kept(page)).textSize).toBeNull();

  const steps: [string, () => Promise<unknown>, number][] = [
    ["Ctrl+=", () => page.keyboard.press("Control+="), 18],
    // Ctrl+Shift+= on a US keyboard: the `+` key, with Shift.
    ["Ctrl++ (Shift)", () => pressPlus(page), 20],
    // The same keys where the webview leaves Shift out of the key.
    ["Ctrl+Shift+=", () => page.keyboard.press("Control+Shift+="), 24],
    // `+` on a key of its own: another layout's, and the number pad's.
    ["Ctrl++ (own key)", () => sendKey(page, { key: "+", code: "BracketRight", ctrlKey: true }), 28],
    ["Ctrl+NumpadAdd", () => page.keyboard.press("Control+NumpadAdd"), 32],
    ["Ctrl+-", () => page.keyboard.press("Control+-"), 28],
    ["Ctrl+NumpadSubtract", () => page.keyboard.press("Control+NumpadSubtract"), 24],
    ["Ctrl+0", () => page.keyboard.press("Control+0"), 16],
    ["Ctrl+-", () => page.keyboard.press("Control+-"), 14],
    // The number pad's 0, with Num Lock on.
    ["Ctrl+Numpad0", () => sendKey(page, { key: "0", code: "Numpad0", ctrlKey: true }), 16],
    ["Ctrl+=", () => page.keyboard.press("Control+="), 18],
    // The `0` key by its code, whatever the layout puts on it (AZERTY: à).
    ["Ctrl+0 (AZERTY)", () => sendKey(page, { key: "à", code: "Digit0", ctrlKey: true }), 16],
    ["Ctrl+=", () => page.keyboard.press("Control+="), 18],
  ];
  for (const [name, press, expected] of steps) {
    await press();
    expect(await size(page), name).toBe(expected);
    expect((await editors(page))[0].fontSize, name).toBe(`${expected}px`);
    expect((await kept(page)).textSize, name).toBe(String(expected));
  }

  // Not these: with Alt (Ctrl+Alt+0 is reserved, for normal text), with
  // Shift where no `+` comes of it, with the other platform's key, with
  // both, with no modifier's key at all, or the number pad's 0 without
  // Num Lock, which is Insert.
  const not: [string, () => Promise<unknown>][] = [
    ["Ctrl+Alt+0", () => page.keyboard.press("Control+Alt+0")],
    ["Ctrl+Alt+Numpad0", () => sendKey(page, { key: "0", code: "Numpad0", ctrlKey: true, altKey: true })],
    ["Ctrl+Shift+0", () => page.keyboard.press("Control+Shift+0")],
    ["Ctrl+Alt+=", () => page.keyboard.press("Control+Alt+=")],
    ["Ctrl+Alt+-", () => page.keyboard.press("Control+Alt+-")],
    ["Ctrl+Shift+-", () => page.keyboard.press("Control+Shift+-")],
    ["Meta+=", () => page.keyboard.press("Meta+=")],
    ["Meta+-", () => page.keyboard.press("Meta+-")],
    ["Meta+0", () => page.keyboard.press("Meta+0")],
    ["Ctrl+Meta+=", () => page.keyboard.press("Control+Meta+=")],
    ["Ctrl+Insert", () => page.keyboard.press("Control+Numpad0")],
  ];
  for (const [name, press] of not) {
    await press();
    expect(await size(page), name).toBe(18);
  }
  await settle(page);
  expect(await size(page)).toBe(18);
  // None of it typed anything, and the editor kept the focus.
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", focused: true, undo: 0 });
  await expectTabs(page, ["[A.md]"]);
});

test("held down, Ctrl+= and Ctrl+− go on to the ends of the list and stop there", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  const hold = async (key: string, times: number) => {
    const seen: number[] = [];
    await page.keyboard.down("Control");
    for (let i = 0; i < times; i += 1) {
      // Down again without up: a repeat.
      await page.keyboard.down(key);
      seen.push(await size(page));
    }
    await page.keyboard.up(key);
    await page.keyboard.up("Control");
    return seen;
  };
  // From 16: five sizes up, then no further.
  expect(await hold("=", 10)).toEqual([18, 20, 24, 28, 32, 32, 32, 32, 32, 32]);
  expect((await editors(page))[0].fontSize).toBe("32px");
  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(screen(page).getByRole("button", { name: "Larger" })).toBeDisabled();
  await expect(sizeShown(page)).toHaveText("32 px");
  await closeSettings(page);

  await lines(page).first().click();
  expect(await hold("-", 13)).toEqual([28, 24, 20, 18, 16, 14, 13, 12, 11, 10, 10, 10, 10]);
  expect((await editors(page))[0].fontSize).toBe("10px");
  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(screen(page).getByRole("button", { name: "Smaller" })).toBeDisabled();
  await closeSettings(page);
  // The whole list, in order.
  expect(TEXT_SIZES).toEqual([10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32]);

  // Ctrl+0 doesn't repeat: held, it resets once, which is all it could do.
  await lines(page).first().click();
  expect(await hold("0", 3)).toEqual([16, 16, 16]);
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", undo: 0 });
});

test("the size changes the editor's text in every tab, and nothing else: not the title row's, the tab strip's or the dialogs'", async ({
  page,
}) => {
  errors = await start(page, {
    files: { [A]: "Original A\n", [B]: "Original B\n", [LONG_PATH]: LONG },
  });
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await openTab(page, LONG_PATH);
  await typeAtEnd(page, "!");
  // A selection in the shown tab.
  await page.keyboard.press("Shift+Home");
  await frames(page);
  await mark(page);
  const before = await sized(page);
  expect(before).toMatchObject([
    { shown: false, fontSize: "16px", headingSize: null, doc: "Original A edited\n" },
    // The caret is on the heading's line, drawn at its size, 1.875 em.
    { shown: true, fontSize: "16px", headingSize: "30px", anchor: 8, head: 0 },
  ]);
  const aroundBefore = await around(page);
  expect(aroundBefore).toMatchObject({
    html: "16px",
    body: "16px",
    editorHost: "16px",
    htmlStyle: null,
    bodyStyle: null,
  });
  await openSettings(page);
  await showCategory(page, "Editor");
  const dialogsBefore = await dialogs(page);
  await closeSettings(page);
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");

  // Up to the largest, and two presses more, which change nothing.
  for (let i = 0; i < 7; i += 1) await page.keyboard.press("Control+=");
  expect(await size(page)).toBe(32);
  await frames(page);
  const large = await sized(page);
  expect(large).toEqual([
    { ...before[0], fontSize: "32px", marked: true },
    // Live preview's heading with it: 1.875 em of 32 px.
    { ...before[1], fontSize: "32px", headingSize: "60px", marked: true, anchor: 0, head: 8 },
  ]);
  expect(await around(page)).toEqual(aroundBefore);
  await openSettings(page);
  await showCategory(page, "Editor");
  expect(await dialogs(page)).toEqual(dialogsBefore);
  await closeSettings(page);
  // Inline code, a table and a tab opened now are the size too: code at
  // 0.86 em of it, and a table's text at 0.92 em.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await frames(page);
  expect(
    await page.locator(".editor-host:visible").evaluate((host) => {
      const root = host.firstElementChild?.shadowRoot;
      const size = (selector: string) => {
        const element = root?.querySelector(selector);
        return element ? getComputedStyle(element).fontSize : "none";
      };
      return [size(".cm-lp-h1"), size(".cm-lp-code"), size(".cm-lp-table td")];
    }).then((sizes) => sizes.map(px)),
  ).toEqual(["60px", "27.52px", "29.44px"]);
  await openTab(page, B);
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual([
    "32px",
    "32px",
    "32px",
  ]);

  // Down to the smallest, and back to the default: as it was at first.
  for (let i = 0; i < 10; i += 1) await page.keyboard.press("Control+-");
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual([
    "10px",
    "10px",
    "10px",
  ]);
  expect(await around(page)).toEqual({ ...aroundBefore, name: aroundBefore.name });
  await page.keyboard.press("Control+0");
  await frames(page);
  expect((await sized(page)).slice(0, 2)).toEqual([
    { ...before[0], marked: true },
    {
      ...before[1],
      shown: false,
      marked: true,
      anchor: large[1].anchor,
      head: (await editors(page))[1].head,
    },
  ]);
  expect((await sized(page))[1].headingSize).toBe("30px");
  // Each tab's text is as it was, and still unsaved; nothing was written.
  await expectTabs(page, ["A.md •", "long.md •", "[B.md]"]);
  expect((await rust(page)).writes).toEqual([]);
});

test("each tab keeps its text, selection and undo history through every size, and undo then undoes its own last edit", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " one");
  await openTab(page, B);
  await typeAtEnd(page, " two");
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Shift+ArrowLeft");
  await mark(page);
  const before = await editors(page);
  expect(before).toMatchObject([
    { doc: "Original A one\n", undo: 1, anchor: 14, head: 14 },
    { doc: "Original B two\n", undo: 1, anchor: 14, head: 11 },
  ]);

  const sizes: number[] = [];
  for (const keys of [
    ...Array.from({ length: 8 }, () => "Control+="),
    ...Array.from({ length: 12 }, () => "Control+-"),
    "Control+0",
    "Control+=",
  ]) {
    await page.keyboard.press(keys);
    sizes.push(await size(page));
    const now = await editors(page);
    expect(now, `${keys} to ${sizes.at(-1)}`).toEqual(
      before.map((editor) => ({
        ...editor,
        fontSize: `${sizes.at(-1)}px`,
        marked: true,
      })),
    );
  }
  expect(sizes).toEqual([
    18, 20, 24, 28, 32, 32, 32, 32, 28, 24, 20, 18, 16, 14, 13, 12, 11, 10, 10, 10, 16, 18,
  ]);
  // The size isn't an edit: no tab is more unsaved, and undo undoes the
  // typing, in this tab only.
  await page.keyboard.type("X");
  expect((await activeTab(page)).doc).toBe("Original B X\n");
  await page.keyboard.press("Control+z");
  expect(await activeTab(page)).toMatchObject({ doc: "Original B two\n", anchor: 14, head: 11 });
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Original B\n");
  await page.keyboard.press("Control+Tab");
  expect(await activeTab(page)).toMatchObject({ doc: "Original A one\n", undo: 1, head: 14 });
  expect(await size(page)).toBe(18);
});

test("the size is kept across a reload: the tabs that come back, and those opened after, have it from the start", async ({
  page,
}) => {
  errors = await start(page, { restarts: true });
  await openTab(page, A);
  await openTab(page, B);
  await lines(page).first().click();
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+=");
  expect(await kept(page)).toMatchObject({ textSize: "24" });

  await restart(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  expect(await size(page)).toBe(24);
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual(["24px", "24px"]);
  await openTab(page, C);
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual([
    "24px",
    "24px",
    "24px",
  ]);
  // The keys go on from there, and the screen shows it.
  await page.keyboard.press("Control+-");
  expect(await size(page)).toBe(20);
  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(sizeShown(page)).toHaveText("20 px");
  await closeSettings(page);
  await page.keyboard.press("Control+0");
  expect(await kept(page)).toMatchObject({ textSize: "16" });

  await restart(page);
  expect(await size(page)).toBe(16);
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual([
    "16px",
    "16px",
    "16px",
  ]);
});

test("the screen's Smaller, Larger and Reset change the size in every tab, as the keys do", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await typeAtEnd(page, " two");
  await mark(page);
  const before = await editors(page);
  await openSettings(page);
  await showCategory(page, "Editor");
  const shown = sizeShown(page);
  const button = (name: string) => screen(page).getByRole("button", { name, exact: true });

  await button("Larger").click();
  await expect(shown).toHaveText("18 px");
  await button("Larger").click();
  await expect(shown).toHaveText("20 px");
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual(["20px", "20px"]);
  await button("Smaller").click();
  await button("Smaller").click();
  await button("Smaller").click();
  await expect(shown).toHaveText("14 px");
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual(["14px", "14px"]);
  expect((await kept(page)).textSize).toBe("14");
  await expect(button("Reset")).toBeVisible();
  await button("Reset").click();
  await expect(shown).toHaveText("16 px");
  await expect(button("Reset")).toHaveCount(0);
  expect(await editors(page)).toEqual(before.map((editor) => ({ ...editor, marked: true })));
  await button("Larger").click();
  await closeSettings(page);

  // The keys and the buttons are one setting.
  await lines(page).first().click();
  await page.keyboard.press("Control+=");
  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(shown).toHaveText("20 px");
  await closeSettings(page);
  expect((await activeTab(page)).doc).toBe("Original B two\n");
});

test.describe("on a modelled macOS", () => {
  test("Cmd+=, Cmd++, Cmd+− and Cmd+0 change the size, and Ctrl with them doesn't", async ({
    page,
  }) => {
    errors = await start(page, { init: onMac });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    await lines(page).first().click();
    await page.keyboard.press("End");

    for (const keys of ["Control+=", "Control+Shift+=", "Control+NumpadAdd"])
      await page.keyboard.press(keys);
    await pressPlus(page);
    await settle(page);
    expect(await size(page)).toBe(16);

    await page.keyboard.press("Meta+=");
    expect(await size(page)).toBe(18);
    await pressPlus(page, "Meta");
    expect(await size(page)).toBe(20);
    await page.keyboard.press("Meta+Shift+=");
    expect(await size(page)).toBe(24);
    await page.keyboard.press("Meta+NumpadAdd");
    expect(await size(page)).toBe(28);
    // Ctrl with the others: nothing.
    await page.keyboard.press("Control+-");
    await page.keyboard.press("Control+NumpadSubtract");
    await page.keyboard.press("Control+0");
    await settle(page);
    expect(await size(page)).toBe(28);
    await page.keyboard.press("Meta+-");
    expect(await size(page)).toBe(24);
    await page.keyboard.press("Meta+NumpadSubtract");
    expect(await size(page)).toBe(20);
    // Cmd+Option+0 is reserved there, as Ctrl+Alt+0 is elsewhere.
    await page.keyboard.press("Meta+Alt+0");
    await settle(page);
    expect(await size(page)).toBe(20);
    await page.keyboard.press("Meta+0");
    expect(await size(page)).toBe(16);
    expect((await editors(page))[0]).toMatchObject({ fontSize: "16px", doc: "Original A\n" });
    expect((await activeTab(page)).focused).toBe(true);
  });
});

test("a tab's exported HTML is the same at the largest text size as at the default", async ({
  page,
}) => {
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  await lines(page).first().click();
  /** The HTML export of the active tab's text, with the settings' page. */
  const exported = () =>
    page.evaluate(
      async ({ store, render, helpers }) => {
        const { exportPage, getSetting } = (await import(store)) as Store;
        const { renderExport } = (await import(
          render
        )) as typeof import("../src/export/render.ts");
        const { editors } = (await import(helpers)) as typeof import("./settingsPage.ts");
        const text = (await editors()).find((editor) => editor.shown)?.doc ?? "";
        const { chunks, images } = await renderExport(text, {
          title: "long",
          theme: "auto",
          page: exportPage(),
        });
        return { html: chunks.join("\u0000"), images, size: getSetting("textSize") };
      },
      { store: STORE, render: "/src/export/render.ts", helpers: "/e2e/settingsPage.ts" },
    );

  const atDefault = await exported();
  expect(atDefault.size).toBe(16);
  expect(atDefault.html).toContain("<h1");
  expect(atDefault.html).toContain("Paragraph 200 with some words in it.");

  for (let i = 0; i < 7; i += 1) await page.keyboard.press("Control+=");
  await frames(page);
  expect((await editors(page))[0].fontSize).toBe("32px");
  const atLargest = await exported();
  expect(atLargest.size).toBe(32);
  expect(atLargest.html).toBe(atDefault.html);
  expect(atLargest.images).toEqual(atDefault.images);
  // No size of the editor's setting is in it: its text has the size the
  // editor's has with no setting.
  expect(atLargest.html).not.toMatch(/\b32px\b/);

  for (let i = 0; i < 10; i += 1) await page.keyboard.press("Control+-");
  expect((await exported()).html).toBe(atDefault.html);
  // The page setting does reach it: that one is the export's.
  await page.evaluate(async (url) => {
    ((await import(url)) as Store).setSetting("pageSize", "letter");
  }, STORE);
  expect((await exported()).html).not.toBe(atDefault.html);
});

test("a tab's print view is the same at the largest text size as at the default", async ({
  page,
}) => {
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  await lines(page).first().click();
  const [{ id }] = (await rust(page)).documents;
  /**
   * The print view of the active tab's text (src/export/print.ts), as
   * Print… fills it, with the settings' page: what it holds, and how a
   * print draws it.
   */
  const printed = async () => {
    await page.evaluate(
      async ({ store, print, helpers, id }) => {
        const { exportPage } = (await import(store)) as Store;
        const { openPrintDialog } = (await import(
          print
        )) as typeof import("../src/export/print.ts");
        const { editors } = (await import(helpers)) as typeof import("./settingsPage.ts");
        const text = (await editors()).find((editor) => editor.shown)?.doc ?? "";
        await openPrintDialog({ id, text, page: exportPage() });
      },
      { store: STORE, print: "/src/export/print.ts", helpers: "/e2e/settingsPage.ts", id },
    );
    await page.emulateMedia({ media: "print" });
    const view = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>(".md-print-view");
      const shadow = host?.shadowRoot;
      if (!host || !shadow) throw new Error("the page has no print view");
      const sizeOf = (selector: string) => {
        const element = shadow.querySelector(selector);
        return element && getComputedStyle(element).fontSize;
      };
      return {
        html: shadow.innerHTML,
        display: getComputedStyle(host).display,
        height: host.getBoundingClientRect().height,
        heading: sizeOf("h1"),
        paragraph: sizeOf("p"),
        model: window.rustModel.printNow(),
      };
    });
    await page.emulateMedia({ media: null });
    return view;
  };

  const atDefault = await printed();
  expect(atDefault.display).toBe("block");
  expect(atDefault.height).toBeGreaterThan(1000);
  expect(atDefault.html).toContain("Paragraph 200 with some words in it.");
  expect(atDefault.heading).toMatch(/px$/);
  expect(atDefault.paragraph).toMatch(/px$/);
  expect(atDefault.model?.html).toContain("Paragraph 200 with some words in it.");

  for (let i = 0; i < 7; i += 1) await page.keyboard.press("Control+=");
  await frames(page);
  expect((await editors(page))[0].fontSize).toBe("32px");
  // The same text, drawn at the same sizes, to the same height.
  expect(await printed()).toEqual(atDefault);
  expect(atDefault.paragraph).not.toBe("32px");

  for (let i = 0; i < 10; i += 1) await page.keyboard.press("Control+-");
  await frames(page);
  expect((await editors(page))[0].fontSize).toBe("10px");
  expect(await printed()).toEqual(atDefault);
});

// -------------------------------------------------- where the text is drawn

/** The caret is in what shows of the editor. */
function expectCaretInView(at: Awaited<ReturnType<typeof drawn>>, when: string) {
  expect(at.caretTop, when).not.toBeNull();
  expect(at.caretTop ?? -1, when).toBeGreaterThanOrEqual(0);
  expect(at.caretBottom ?? Infinity, when).toBeLessThanOrEqual(at.height);
}

// A scroll position is a whole number of pixels, so a change can land a
// pixel or so off; a run of them no further, since each holds the place
// the first did.
const STEP = 2;
const RUN = 3;

for (const [where, fraction] of [
  ["upper", 0.2],
  ["lower", 0.9],
] as const)
  test(`the cursor stays in view, at the height it was, as the size changes: in the ${where} part of the window, in the middle of a long document`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    errors = await start(page, { files: { [LONG_PATH]: LONG } });
    await openTab(page, LONG_PATH);
    const host = page.locator(".editor-host:visible");
    await host.evaluate((el) => (el.scrollTop = 2500));
    await frames(page);
    // A click that far down what shows of the editor. Low in the window,
    // larger text above the caret would push it out at the bottom.
    const box = await host.boundingBox();
    if (!box) throw new Error("the editor isn't drawn");
    await page.mouse.click(box.x + 120, box.y + box.height * fraction);
    await frames(page);
    const before = await drawn(page);
    const { head } = await activeTab(page);
    expectCaretInView(before, "before");
    expect(Math.abs((before.caretTop ?? 0) - before.height * fraction)).toBeLessThan(40);
    expect(head).toBeGreaterThan(1000);

    let last = before;
    for (const keys of [
      ...Array.from({ length: 7 }, () => "Control+="),
      ...Array.from({ length: 10 }, () => "Control+-"),
      "Control+0",
    ]) {
      await page.keyboard.press(keys);
      await frames(page);
      const now = await drawn(page);
      const when = `${keys}, at ${await size(page)} px`;
      expectCaretInView(now, when);
      // Where it was: its top in the upper part, its bottom in the lower.
      const [was, is, first] =
        where === "upper"
          ? [last.caretTop, now.caretTop, before.caretTop]
          : [last.caretBottom, now.caretBottom, before.caretBottom];
      expect(Math.abs((is ?? 0) - (was ?? 0)), when).toBeLessThanOrEqual(STEP);
      expect(Math.abs((is ?? 0) - (first ?? 0)), when).toBeLessThanOrEqual(RUN);
      expect((await activeTab(page)).head, when).toBe(head);
      last = now;
    }
    // Back at the default, the document shows what it showed: the first
    // paragraph in view then is where it was, to the run's few pixels.
    // (Not its scroll position: the heights of the lines far above, which
    // were never drawn, are estimates, made afresh at each size, as a line
    // of text's; a blank line between blocks is drawn shorter than that, as
    // its gap, so the estimate above runs further from the drawn height.)
    expect(before.firstText).toMatch(/^Paragraph \d+ /);
    const topOf = async (text: string) => {
      const line = await page
        .locator(".editor-host:visible .cm-line", { hasText: text })
        .boundingBox();
      return line!.y - box.y;
    };
    expect(Math.abs((await topOf(before.firstText)) - before.firstTextTop)).toBeLessThanOrEqual(
      RUN,
    );

    // From the screen's buttons too, with the editor not focused.
    await openSettings(page);
    await showCategory(page, "Editor");
    for (let i = 0; i < 4; i += 1) {
      await screen(page).getByRole("button", { name: "Larger" }).click();
      await frames(page);
      const now = await drawn(page);
      expectCaretInView(now, `Larger ${i + 1}`);
      expect(
        Math.abs((now.caretTop ?? 0) - (last.caretTop ?? 0)),
        `Larger ${i + 1}`,
      ).toBeLessThanOrEqual(where === "upper" ? STEP : 20);
      last = now;
    }
    await closeSettings(page);
    expect((await activeTab(page)).head).toBe(head);
  });

test("a document at its top stays at its top, unless the cursor would leave the window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  await lines(page).first().click();
  await frames(page);
  for (const keys of [
    ...Array.from({ length: 7 }, () => "Control+="),
    ...Array.from({ length: 10 }, () => "Control+-"),
    "Control+0",
  ]) {
    await page.keyboard.press(keys);
    await frames(page);
    const now = await drawn(page);
    expect(now.scrollTop, keys).toBe(0);
    expectCaretInView(now, keys);
  }

  // The caret low in the window, the document still at its top: larger
  // text pushes it past the bottom, and the document scrolls just enough.
  const paragraph = page.locator(".editor-host:visible .cm-line", {
    hasText: /^Paragraph \d+ /,
  });
  await paragraph.nth(3).click();
  await frames(page);
  const low = await drawn(page);
  expect(low.scrollTop).toBe(0);
  expect(low.caretTop ?? 0).toBeGreaterThan(low.height / 2);
  for (let i = 0; i < 7; i += 1) {
    await page.keyboard.press("Control+=");
    await frames(page);
    expectCaretInView(await drawn(page), `Ctrl+= ${i + 1}`);
  }
  expect((await drawn(page)).scrollTop).toBeGreaterThan(0);
});

test("with the cursor out of view, the first line in view stays the first as the size changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  await lines(page).first().click();
  // Scrolled away from the caret, which is at the top, to a line's top.
  const target = page.locator(".editor-host:visible .cm-line", { hasText: /^Paragraph 60 / });
  await page.locator(".editor-host:visible").evaluate((el) => (el.scrollTop = 2600));
  await frames(page);
  await target.evaluate((line) => {
    const host = line.getRootNode() as ShadowRoot;
    const scroller = host.host.parentElement;
    if (scroller)
      scroller.scrollTop +=
        line.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
  await frames(page);
  const before = await drawn(page);
  const { head } = await activeTab(page);
  expect(before.firstLine).toBe("Paragraph 60 with some words in it.");
  // The caret is far above what shows, in the first line.
  expect(before.caretBottom ?? 0).toBeLessThan(-1000);
  expect(head).toBeLessThan(8);

  /**
   * How far below the top of what shows the line's top is, and its text's:
   * the scroll holds the text, its first character (src/editor/
   * codemirror.ts, "Spell check and the text size"), and the space above
   * the text in the line grows with the size, a few pixels at the largest
   * on lines 1.75 high.
   */
  const topOf = () =>
    target.evaluate((line) => {
      const scroller = (line.getRootNode() as ShadowRoot).host.parentElement;
      const text = document.createRange();
      const first = line.firstChild;
      if (!scroller || !first) return { line: NaN, text: NaN };
      text.setStart(first, 0);
      text.setEnd(first, 1);
      const top = scroller.getBoundingClientRect().top;
      return {
        line: line.getBoundingClientRect().top - top,
        text: text.getBoundingClientRect().top - top,
      };
    });
  const first = await topOf();
  expect(Math.abs(first.line)).toBeLessThanOrEqual(1);
  let last = first.text;
  for (const keys of [
    ...Array.from({ length: 7 }, () => "Control+="),
    ...Array.from({ length: 10 }, () => "Control+-"),
    "Control+0",
  ]) {
    await page.keyboard.press(keys);
    await frames(page);
    // The line is still at the top of what shows, its text where it was.
    const top = (await topOf()).text;
    expect(Math.abs(top - last), keys).toBeLessThanOrEqual(STEP);
    expect(Math.abs(top - first.text), keys).toBeLessThanOrEqual(RUN);
    last = top;
  }
  // The caret didn't move, and nothing scrolled to it.
  expect((await activeTab(page)).head).toBe(head);
  expect((await drawn(page)).scrollTop).toBeGreaterThan(2000);
});

test("a tab hidden while the size changes shows its cursor where it was, when it is shown again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, { files: { [A]: "Original A\n", [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  await page.locator(".editor-host:visible").evaluate((el) => (el.scrollTop = 2500));
  await frames(page);
  const box = await page.locator(".editor-host:visible").boundingBox();
  if (!box) throw new Error("the editor isn't drawn");
  await page.mouse.click(box.x + 120, box.y + box.height * 0.3);
  await frames(page);
  const before = await drawn(page);
  const { head } = await activeTab(page);
  expectCaretInView(before, "before");
  // In the upper part of what shows, where its top is what is kept.
  expect(before.caretTop ?? 0).toBeLessThan(before.height / 2 - 20);

  // Another tab, where the size changes, and back.
  await openTab(page, A);
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Control+=");
  expect(await size(page)).toBe(24);
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  await frames(page);
  let now = await drawn(page);
  expectCaretInView(now, "shown at 24 px");
  expect(Math.abs((now.caretTop ?? 0) - (before.caretTop ?? 0))).toBeLessThanOrEqual(STEP);
  expect(await activeTab(page)).toMatchObject({ head, focused: true });
  expect((await editors(page)).map((editor) => editor.fontSize)).toEqual(["24px", "24px"]);

  // Hidden and shown with no change between: exactly where it was.
  const scrolled = now.scrollTop;
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  expect((await drawn(page)).scrollTop).toBe(scrolled);

  // Changed and changed back while hidden: the size it was hidden at, so
  // it is shown as it was hidden.
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+Tab");
  await frames(page);
  expect((await drawn(page)).scrollTop).toBe(scrolled);

  // And through the screen, from the other tab, down to the smallest.
  await page.keyboard.press("Control+Tab");
  await openSettings(page);
  await showCategory(page, "Editor");
  for (let i = 0; i < 8; i += 1)
    await screen(page).getByRole("button", { name: "Smaller" }).click();
  await closeSettings(page);
  expect(await size(page)).toBe(10);
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  await frames(page);
  now = await drawn(page);
  expectCaretInView(now, "shown at 10 px");
  expect(Math.abs((now.caretTop ?? 0) - (before.caretTop ?? 0))).toBeLessThanOrEqual(2 * STEP);
  expect((await activeTab(page)).head).toBe(head);
});

// ------------------------------------------------- other things happening

test("typing straight before and after a size change is all kept, in order, as one history", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  // Keys with nothing between them: text, the shortcut, text.
  await page.keyboard.type(" one");
  await page.keyboard.press("Control+=");
  await page.keyboard.type(" two");
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+-");
  await page.keyboard.type(" three");
  await page.keyboard.press("Control+0");
  expect(await activeTab(page)).toMatchObject({
    doc: "Original A one two three\n",
    head: 24,
    focused: true,
  });
  // In one task: the key that types and the key that sizes, before the
  // editor has read the first.
  await page.evaluate(() => {
    document.execCommand("insertText", false, "!");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, bubbles: true }),
    );
  });
  await expect.poll(async () => (await activeTab(page)).doc).toBe("Original A one two three!\n");
  expect(await size(page)).toBe(18);
  // Undo takes the typing back, never the size.
  const { undo } = await activeTab(page);
  for (let i = 0; i < undo; i += 1) await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Original A\n");
  expect(await size(page)).toBe(18);
  expect((await editors(page))[0].fontSize).toBe("18px");
});

test("a tab whose open is still on its way when the size and spell check change is mounted with both", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await lines(page).first().click();
  // B's open is held in Rust.
  await page.evaluate((path) => {
    window.rustModel.hold = "open_file";
    window.rustModel.openPicks.push(path);
  }, B);
  await page.keyboard.press("Control+o");
  await page.waitForFunction(() => window.rustModel.hold === null);
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+=");
  await page.evaluate(async (url) => {
    ((await import(url)) as Store).setSetting("spellCheck", true);
  }, STORE);
  await expectTabs(page, ["[A.md]"]);

  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["A.md", "[B.md]"]);
  expect(await editors(page)).toMatchObject([
    { doc: "Original A\n", fontSize: "20px", spellcheck: "true" },
    { doc: "Original B\n", fontSize: "20px", spellcheck: "true" },
  ]);
  // And one closed and reopened.
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["[A.md]"]);
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+Shift+T");
  await expectTabs(page, ["A.md", "[B.md]"]);
  expect(await editors(page)).toMatchObject([
    { fontSize: "18px", spellcheck: "true" },
    { fontSize: "18px", spellcheck: "true" },
  ]);
});

test("with no tab open the keys still change the size, for the tabs to come", async ({
  page,
}) => {
  errors = await start(page);
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+=");
  expect(await size(page)).toBe(20);
  await openTab(page, A);
  expect(await editors(page)).toMatchObject([{ fontSize: "20px" }]);
  // Closed, changed, and another opened.
  await page.keyboard.press("Control+w");
  await expectTabs(page, []);
  await page.keyboard.press("Control+0");
  await openTab(page, B);
  expect(await editors(page)).toMatchObject([{ fontSize: "16px", doc: "Original B\n" }]);
  const all: Settings = await settings(page);
  expect(all.textSize).toBe(16);
});
