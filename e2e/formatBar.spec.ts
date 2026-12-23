import { expect, type Page, test } from "@playwright/test";
import { marked } from "./format.ts";
import type { Held } from "./formatBarPage.ts";
import { lines, newTab, openTab, start, waitForCount } from "./appTabs.ts";
import { closeSettings, KEYS, openSettings, switchFor } from "./settingsScreen.ts";

// The formatting toolbar (src/FormatBar.tsx): where it is, each button's
// name and key, each button doing what its key does as one undo step (the
// formatting commands, src/editor/format.ts), the editor keeping the focus
// and the selection through a press, its setting with the keys still
// working, and nothing done while the editor is read-only. In the App on
// the model of the Rust commands (e2e/rust.ts). What the buttons show as
// the caret moves, and the toolbar's keys, are
// e2e/formatBarState.spec.ts's; its look, e2e/formatBarLook.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

const PAGE = "/e2e/formatBarPage.ts";
type PageHelpers = typeof import("./formatBarPage.ts");

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });
const button = (page: Page, name: string) =>
  bar(page).getByRole("button", { name, exact: true });
const headingButton = (page: Page) => bar(page).getByRole("button", { name: /^Heading: / });
const menu = (page: Page) => page.getByRole("menu", { name: "Heading" });
const level = (page: Page, name: string) =>
  menu(page).getByRole("menuitemradio", { name, exact: true });

/** What the active tab's editor holds (e2e/formatBarPage.ts). */
const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

/** Select `anchor` to `head` in the active tab, and focus its editor. */
const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

/** Each button's name, in order, as Windows and Linux show it. */
const NAMES = [
  "Bold (Ctrl+B)",
  "Italic (Ctrl+I)",
  "Strikethrough (Ctrl+Shift+X)",
  "Code",
  "Link (Ctrl+K)",
  "Bullet list (Ctrl+Shift+8)",
  "Numbered list (Ctrl+Shift+7)",
  "Task list (Ctrl+Shift+9)",
  "Quote",
];

/** The Heading menu's levels, in order. */
const LEVELS = [
  "Normal text (Ctrl+Alt+0)",
  ...[1, 2, 3, 4, 5, 6].map((n) => `Heading ${n} (Ctrl+Alt+${n})`),
];

test("the bar is a row of its own between the tab bar and the editor, as wide as the window, only while a tab is open", async ({
  page,
}) => {
  errors = await start(page);
  await expect(bar(page)).toHaveCount(0);
  await newTab(page);
  await expect(bar(page)).toBeVisible();
  const box = await page.evaluate(() => {
    const rect = (selector: string) => {
      const { left, right, top, bottom } = document
        .querySelector(selector)!
        .getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return {
      tabs: rect(".tab-bar"),
      bar: rect(".format-bar"),
      editors: rect(".editors"),
      width: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
    };
  });
  expect(box.bar).toMatchObject({ left: 0, right: box.width });
  expect(box.bar.top).toBe(box.tabs.bottom);
  expect(box.editors.top).toBe(box.bar.bottom);
  // A row of 30-pixel buttons, 44 pixels high.
  expect(box.bar.bottom - box.bar.top).toBe(44);
  expect(box.pageWidth).toBe(box.width);

  // The last tab closed: no bar.
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("each button's tooltip and accessible name give its name and key, Code and Quote the name alone, and the Heading menu's levels theirs", async ({
  page,
}) => {
  errors = await start(page);
  await newTab(page);
  // In order: the Heading menu, then the rest.
  const names = await bar(page)
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")));
  expect(names).toEqual(["Heading: Normal text", ...NAMES]);
  for (const name of NAMES) {
    await expect(button(page, name)).toHaveAttribute("title", name);
    await expect(button(page, name)).toHaveAttribute("aria-pressed", "false");
  }
  await expect(button(page, "Bold (Ctrl+B)")).toHaveAttribute("aria-keyshortcuts", "Control+B");
  await expect(button(page, "Numbered list (Ctrl+Shift+7)")).toHaveAttribute(
    "aria-keyshortcuts",
    "Control+Shift+7",
  );
  await expect(button(page, "Code")).not.toHaveAttribute("aria-keyshortcuts", /./);
  // The Heading menu: its button, an H, names the line's level, and so does
  // its tooltip; each level gives its key, and shows it.
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Normal text");
  await expect(headingButton(page)).toHaveAttribute("title", "Heading: Normal text");
  await expect(headingButton(page)).toHaveText("");
  await expect(headingButton(page)).toHaveAttribute("aria-haspopup", "menu");
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  const levels = menu(page).getByRole("menuitemradio");
  expect(
    await levels.evaluateAll((items) =>
      items.map((item) => ({
        name: item.getAttribute("aria-label"),
        shown: item.textContent,
        keys: item.getAttribute("aria-keyshortcuts"),
      })),
    ),
  ).toEqual(
    LEVELS.map((name, n) => ({
      name,
      shown: `${name.replace(/ \(.*/, "")}Ctrl+Alt+${n}`,
      keys: `Control+Alt+${n}`,
    })),
  );
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
});

test("on macOS, the names give Cmd and Option for Ctrl and Alt", async ({ page }) => {
  errors = await start(page, {
    init: () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }),
  });
  // New by its button: on macOS the key is Cmd+N.
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await expect(bar(page)).toBeVisible();
  const names = await bar(page)
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("title")));
  expect(names).toEqual([
    "Heading: Normal text",
    ...NAMES.map((name) => name.replace("Ctrl", "Cmd")),
  ]);
  await expect(button(page, "Bold (Cmd+B)")).toHaveAttribute("aria-keyshortcuts", "Meta+B");
  await headingButton(page).click();
  await expect(level(page, "Heading 1 (Cmd+Option+1)")).toHaveText("Heading 1Cmd+Option+1");
  await expect(level(page, "Heading 1 (Cmd+Option+1)")).toHaveAttribute(
    "aria-keyshortcuts",
    "Meta+Alt+1",
  );
  await expect(level(page, "Normal text (Cmd+Option+0)")).toBeVisible();
});

/**
 * A button, or a Heading menu's level, its key, and a document to press
 * it in: with `«` and `»` around the selection, or `¦` for the caret. A
 * button with no key has what it should make instead.
 */
interface Case {
  name: string;
  /** The level's name, for the Heading menu. */
  level?: string;
  key?: string;
  at: string;
  makes?: string;
}

const CASES: Case[] = [
  { name: "Bold (Ctrl+B)", key: "Control+b", at: "a «word» b" },
  { name: "Italic (Ctrl+I)", key: "Control+i", at: "a «word» b" },
  { name: "Strikethrough (Ctrl+Shift+X)", key: "Control+Shift+X", at: "a «word» b" },
  { name: "Link (Ctrl+K)", key: "Control+k", at: "a «word» b" },
  // With nothing selected, the word at the caret.
  { name: "Bold (Ctrl+B)", key: "Control+b", at: "a wo¦rd b" },
  // Off again where it is on.
  { name: "Italic (Ctrl+I)", key: "Control+i", at: "a *wo¦rd* b" },
  { name: "Code", at: "a «word» b", makes: "a `«word»` b" },
  // Across lines, a fence.
  { name: "Code", at: "«one\ntwo»\n", makes: "```\n«one\ntwo»\n```\n" },
  { name: "Bullet list (Ctrl+Shift+8)", key: "Control+Shift+8", at: "one¦\ntwo\n" },
  { name: "Numbered list (Ctrl+Shift+7)", key: "Control+Shift+7", at: "«one\ntwo»\n" },
  { name: "Task list (Ctrl+Shift+9)", key: "Control+Shift+9", at: "- one¦\n" },
  { name: "Quote", at: "one¦\ntwo\n", makes: "> one¦\ntwo\n" },
  ...[0, 1, 2, 3, 4, 5, 6].map(
    (n): Case => ({
      name: "Heading",
      level: LEVELS[n],
      key: `Control+Alt+${n}`,
      at: n === 0 ? "## A ti¦tle\n" : "A ti¦tle\n",
    }),
  ),
  // A heading of the line's own level: off, as its key takes it off.
  { name: "Heading", level: LEVELS[2], key: "Control+Alt+2", at: "## A ti¦tle\n" },
];

/** Press `c`'s button, or choose its level from the Heading menu. */
async function pressButton(page: Page, c: Case) {
  if (!c.level) {
    await button(page, c.name).click();
    return;
  }
  await headingButton(page).click();
  await level(page, c.level).click();
  await expect(menu(page)).toHaveCount(0);
}

test("each button does what its key does, the three lists and the Heading menu's levels included, as one undo step, and leaves the focus in the editor", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const files = Object.fromEntries(
    CASES.map((c, i) => [`/fake/case-${i}.md`, marked(c.at).text]),
  );
  errors = await start(page, { files });
  for (const [i, c] of CASES.entries()) {
    const label = `${c.level ?? c.name} on ${JSON.stringify(c.at)}`;
    const { text, anchor, head } = marked(c.at);
    await openTab(page, `/fake/case-${i}.md`);
    const before = await held(page);
    expect(before.undo, label).toBe(0);

    let made = c.makes;
    if (c.key) {
      // By its key.
      await select(page, anchor, head);
      await page.keyboard.press(c.key);
      const keyed = await held(page);
      expect(keyed.doc, label).not.toBe(c.at);
      expect(keyed.undo, label).toBe(1);
      made = keyed.doc;
      await page.keyboard.press("Control+z");
      await expect.poll(async () => marked((await held(page)).doc).text, label).toBe(text);
    }

    // By its button: the same text and selection, in one undo step, and
    // the editor has the focus after it.
    await select(page, anchor, head);
    await pressButton(page, c);
    await expect.poll(async () => (await held(page)).doc, label).toBe(made);
    const pressed = await held(page);
    expect(pressed.undo, label).toBe(1);
    expect(pressed.focused, label).toBe(true);
    // One Ctrl+Z takes all of it back.
    await page.keyboard.press("Control+z");
    await expect.poll(async () => marked((await held(page)).doc).text, label).toBe(text);
    expect((await held(page)).undo, label).toBe(0);
  }
});

test("Strikethrough's button, taking a strikethrough off, keeps its backslash where the ~ would otherwise make ~~~ at the line's start", async ({
  page,
}) => {
  // The key's cases are e2e/formatEscapes.spec.ts's. Each starts with a
  // `~` of the user's at the line's start, which the first press escapes;
  // something beside it since puts `~~` next to that `~`; and the last
  // press takes the first press's marks off, but not its backslash.
  const rest = "\n\nThe next paragraph.";
  const files = {
    "/fake/struck-twice.md": `~5 min${rest}`,
    "/fake/empty-pair.md": `~5 min${rest}`,
    "/fake/typed-before.md": `~5 min${rest}`,
  };
  errors = await start(page, { files });
  const strike = button(page, "Strikethrough (Ctrl+Shift+X)");
  const textOf = async () => marked((await held(page)).doc).text;
  /**
   * Select `anchor` to `head`, press the button, wait for the text to
   * change, and give the document with the selection.
   */
  const pressAt = async (anchor: number, head: number) => {
    const before = await textOf();
    await select(page, anchor, head);
    await strike.click();
    await expect.poll(textOf).not.toBe(before);
    const after = await held(page);
    expect(after.focused).toBe(true);
    return after.doc;
  };

  // The `~` struck, then the `5` after it, then the `~` again.
  await openTab(page, "/fake/struck-twice.md");
  await pressAt(0, 1);
  expect(await textOf()).toBe(`~~\\~~~5 min${rest}`);
  await pressAt(6, 7);
  expect(await textOf()).toBe(`~~\\~~~~~5~~ min${rest}`);
  expect(await pressAt(3, 4)).toBe(`\\«~»~~5~~ min${rest}`);

  // An empty pair just after the `~`, then the `5`, then the caret back
  // in the pair.
  await openTab(page, "/fake/empty-pair.md");
  expect(await pressAt(1, 1)).toBe(`\\~~~¦~~5 min${rest}`);
  await pressAt(6, 7);
  expect(await textOf()).toBe(`\\~~~~~~~5~~ min${rest}`);
  expect(await pressAt(4, 4)).toBe(`\\~¦~~5~~ min${rest}`);

  // `~~` typed at the line's start, before the backslash.
  await openTab(page, "/fake/typed-before.md");
  await pressAt(1, 2);
  expect(await textOf()).toBe(`\\~~~5~~ min${rest}`);
  await select(page, 0);
  await page.keyboard.type("~~");
  await expect.poll(textOf).toBe(`~~\\~~~5~~ min${rest}`);
  expect(await pressAt(6, 7)).toBe(`~~\\~«5» min${rest}`);
});

test("a press keeps the editor's focus and selection throughout, and the caret is in the editor after it, where typing goes on", async ({
  page,
}) => {
  const file = "/fake/focus.md";
  errors = await start(page, { files: { [file]: "a word b\n" } });
  await openTab(page, file);
  await select(page, 2, 6);
  // Anything in the toolbar that takes the focus, as it happens.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { focusSeen: string[] }).focusSeen = seen;
    document.addEventListener("focusin", (e) => {
      const target = e.target as Element;
      if (target.closest(".format-bar")) seen.push(target.outerHTML.slice(0, 60));
    });
  });
  await button(page, "Bold (Ctrl+B)").click();
  await expect.poll(async () => (await held(page)).doc).toBe("a **«word»** b\n");
  expect((await held(page)).focused).toBe(true);
  await button(page, "Italic (Ctrl+I)").click();
  await expect.poll(async () => (await held(page)).doc).toBe("a ***«word»*** b\n");
  expect(await page.evaluate(() => (window as unknown as { focusSeen: string[] }).focusSeen)).toEqual([]);
  // Typing replaces the selection, in the editor.
  await page.keyboard.type("text");
  expect((await held(page)).doc).toBe("a ***text¦*** b\n");

  // Link, with the caret then in its address, which is typed there.
  await select(page, 0, 1);
  await button(page, "Link (Ctrl+K)").click();
  await expect.poll(async () => (await held(page)).doc).toBe("[a](¦) ***text*** b\n");
  await page.keyboard.type("http://a.b");
  expect((await held(page)).doc).toBe("[a](http://a.b¦) ***text*** b\n");

  // The Heading menu takes the focus while it is open, and gives it back
  // to the editor, with the caret where it was.
  await select(page, "[a](http://a.b) ***text*** b".length);
  await headingButton(page).click();
  await expect(level(page, LEVELS[0])).toBeFocused();
  await level(page, LEVELS[3]).click();
  await expect.poll(async () => (await held(page)).doc).toBe("### [a](http://a.b) ***text*** b¦\n");
  expect((await held(page)).focused).toBe(true);
  await page.keyboard.type("!");
  expect((await held(page)).doc).toBe("### [a](http://a.b) ***text*** b!¦\n");
  // Closed by a press anywhere else: the editor has the focus again. At the
  // line's start, which the menu doesn't cover: under the centred bar, it
  // is over the middle of the first line.
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  await lines(page).first().click({ position: { x: 2, y: 2 } });
  await expect(menu(page)).toHaveCount(0);
  expect((await held(page)).focused).toBe(true);
});

test("with the bar hidden in Settings, the keys still work, and its switch brings it back as the selection is", async ({
  page,
}) => {
  const file = "/fake/hidden.md";
  errors = await start(page, { files: { [file]: "one word\n" } });
  await openTab(page, file);
  await expect(bar(page)).toBeVisible();
  await openSettings(page);
  const check = switchFor(page, "Formatting toolbar");
  await expect(check).toBeChecked();
  await check.uncheck();
  await closeSettings(page);
  await expect(bar(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.formatBar)).toBe("false");

  // The keys, with no bar.
  await select(page, 4, 8);
  await page.keyboard.press("Control+b");
  await expect.poll(async () => (await held(page)).doc).toBe("one **«word»**\n");
  await page.keyboard.press("Control+Alt+2");
  await expect.poll(async () => (await held(page)).doc).toBe("## one **«word»**\n");
  await page.keyboard.press("Control+Alt+0");
  await page.keyboard.press("Control+Shift+8");
  await expect.poll(async () => (await held(page)).doc).toBe("- one **«word»**\n");

  // Back, showing what the selection has now.
  await openSettings(page);
  await check.check();
  await closeSettings(page);
  await expect(bar(page)).toBeVisible();
  await expect(button(page, "Bold (Ctrl+B)")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "Bullet list (Ctrl+Shift+8)")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button(page, "Italic (Ctrl+I)")).toHaveAttribute("aria-pressed", "false");
});

test("while the active editor is read-only, as its tab closes, the buttons and the Heading menu do nothing", async ({
  page,
}) => {
  const file = "/fake/closing.md";
  errors = await start(page, { files: { [file]: "one word\n" } });
  await openTab(page, file);
  await select(page, 4, 8);
  // Rust's answer to the close is held: the tab stays, read-only, until
  // it comes.
  await page.evaluate(() => (window.rustModel.hold = "close_document"));
  await page.keyboard.press("Control+w");
  await waitForCount(page, "closes", 1);
  await expect(bar(page)).toBeVisible();
  // Pressed. The buttons are drawn again only when the selection or the
  // text changes, so they may or may not show yet that they do nothing:
  // forced, so that Playwright doesn't wait for a disabled one to be
  // enabled. The Heading menu opens only if its button isn't disabled.
  for (const name of ["Bold (Ctrl+B)", "Code", "Bullet list (Ctrl+Shift+8)", "Quote"])
    await button(page, name).click({ force: true });
  await headingButton(page).click({ force: true });
  if ((await menu(page).count()) > 0) await level(page, LEVELS[1]).click({ force: true });
  await expect(menu(page)).toHaveCount(0);
  // And the keys and typing.
  await page.keyboard.press("Control+i");
  await page.keyboard.type("x");
  await page.waitForTimeout(300);
  expect((await held(page)).doc).toBe("one «word»\n");
  expect((await held(page)).undo).toBe(0);
  // Once the selection moves, every button shows it does nothing.
  await page.keyboard.press("ArrowLeft");
  for (const name of NAMES) await expect(button(page, name)).toBeDisabled();
  await expect(headingButton(page)).toBeDisabled();
  await headingButton(page).click({ force: true });
  await page.waitForTimeout(100);
  await expect(menu(page)).toHaveCount(0);
  await page.evaluate(() => window.rustModel.release());
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});
