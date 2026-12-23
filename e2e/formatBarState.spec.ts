import { expect, type Page, test } from "@playwright/test";
import type { Held } from "./formatBarPage.ts";
import { openTab, start } from "./appTabs.ts";

// The formatting toolbar (src/FormatBar.tsx): what its buttons show as the
// caret moves (pressed where the selection has the format, disabled where
// the action does nothing, and the Heading menu's button naming the line's
// level), and its keys: one stop for Tab, the arrow keys, Home and End
// along it, Enter and Space to press, Escape back to the editor, and the
// Heading menu's own. In the App on the model of the Rust commands
// (e2e/rust.ts).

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

const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

/** The buttons after the Heading menu, by their short names. */
const BUTTONS = {
  bold: "Bold (Ctrl+B)",
  italic: "Italic (Ctrl+I)",
  strikethrough: "Strikethrough (Ctrl+Shift+X)",
  code: "Code",
  link: "Link (Ctrl+K)",
  bullet: "Bullet list (Ctrl+Shift+8)",
  numbered: "Numbered list (Ctrl+Shift+7)",
  task: "Task list (Ctrl+Shift+9)",
  quote: "Quote",
} as const;
type Short = keyof typeof BUTTONS;
const ALL = Object.keys(BUTTONS) as Short[];

/** What the bar shows: the pressed and disabled buttons, and the level. */
interface Shows {
  pressed: Short[];
  disabled: Short[];
  /** The Heading menu's button's level; `disabled` if it is. */
  heading: string;
}

/** What the bar shows now. */
async function shows(page: Page): Promise<Shows> {
  const state = await bar(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((b) => ({
        name: b.getAttribute("aria-label") ?? "",
        pressed: b.getAttribute("aria-pressed") === "true",
        disabled: b.getAttribute("aria-disabled") === "true",
      })),
    );
  const by = (name: string) => state.find((b) => b.name === name)!;
  const heading = state.find((b) => b.name.startsWith("Heading: "))!;
  return {
    pressed: ALL.filter((short) => by(BUTTONS[short]).pressed),
    disabled: ALL.filter((short) => by(BUTTONS[short]).disabled),
    heading: heading.disabled ? "disabled" : heading.name.replace(/^Heading: /, ""),
  };
}

const DOC = [
  "# Title",
  "",
  "Plain **bold** and *italic* and ~~gone~~ and `code` and [link](http://a.b) end.",
  "",
  "- bullet",
  "",
  "1. numbered",
  "",
  "- [ ] task",
  "",
  "> quote",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "```js",
  "let x;",
  "```",
  "",
].join("\n");

const FILE = "/fake/state.md";

/** Where `word` starts in DOC, plus `by`. */
const at = (word: string, by = 1) => {
  const index = DOC.indexOf(word);
  if (index < 0) throw new Error(`no ${word}`);
  return index + by;
};

const NONE: Shows = { pressed: [], disabled: [], heading: "Normal text" };
const BLOCKS: Short[] = ["bullet", "numbered", "task", "quote"];

test("pressed where the selection has the format, disabled where it does nothing, and the line's level, as the caret moves", async ({
  page,
}) => {
  errors = await start(page, { files: { [FILE]: DOC } });
  await openTab(page, FILE);
  const spots: [string, number, Shows][] = [
    ["a heading", at("Title"), { ...NONE, heading: "Heading 1" }],
    ["plain text", at("Plain"), NONE],
    ["bold", at("bold"), { ...NONE, pressed: ["bold"] }],
    ["italic", at("italic"), { ...NONE, pressed: ["italic"] }],
    ["struck through", at("gone"), { ...NONE, pressed: ["strikethrough"] }],
    [
      "a code span",
      at("code`"),
      { ...NONE, pressed: ["code"], disabled: ["bold", "italic", "strikethrough", "link"] },
    ],
    ["a link's text", at("link]"), { ...NONE, pressed: ["link"] }],
    ["a bullet list", at("bullet"), { ...NONE, pressed: ["bullet"] }],
    ["a numbered list", at("numbered"), { ...NONE, pressed: ["numbered"] }],
    ["a task list", at("task"), { ...NONE, pressed: ["task"] }],
    ["a quote", at("quote"), { ...NONE, pressed: ["quote"] }],
    ["a table's row", at("| 1"), { ...NONE, disabled: BLOCKS, heading: "disabled" }],
    [
      "a fenced code block",
      at("let x"),
      {
        pressed: ["code"],
        disabled: ALL.filter((short) => short !== "code"),
        heading: "disabled",
      },
    ],
  ];
  for (const [where, offset, expected] of spots) {
    await select(page, offset);
    await expect.poll(() => shows(page), { message: where }).toEqual(expected);
  }
  // A selection across bold and plain text isn't all bold.
  await select(page, at("Plain", 0), at("bold", 6));
  await expect.poll(() => shows(page)).toEqual(NONE);
  // All of it bold is.
  await select(page, at("bold", 0), at("bold", 4));
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["bold"] });

  // By the keyboard: down from the heading to the line under it, and
  // along the plain line into bold. Down keeps the caret's place on
  // screen, and a heading's letters are wider than the text's, so the
  // caret goes down from the heading's start: from inside it, it lands
  // as far along the plain line as the heading's font puts it.
  await select(page, at("Title"));
  await expect.poll(() => shows(page)).toEqual({ ...NONE, heading: "Heading 1" });
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => shows(page)).toEqual(NONE);
  await page.keyboard.press("Home");
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowRight");
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["bold"] });
  await page.keyboard.press("End");
  await expect.poll(() => shows(page)).toEqual(NONE);
});

test("a press shows at once: a format pressed after it goes on and not after it comes off, a list and a heading typed show too", async ({
  page,
}) => {
  const file = "/fake/press.md";
  errors = await start(page, { files: { [file]: "one two\n" } });
  await openTab(page, file);
  await select(page, 1);
  await expect.poll(() => shows(page)).toEqual(NONE);
  await button(page, BUTTONS.bold).click();
  await expect(button(page, BUTTONS.bold)).toHaveAttribute("aria-pressed", "true");
  await button(page, BUTTONS.italic).click();
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["bold", "italic"] });
  await button(page, BUTTONS.bold).click();
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["italic"] });
  await button(page, BUTTONS.numbered).click();
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["italic", "numbered"] });
  // Bullet list in its place.
  await button(page, BUTTONS.bullet).click();
  await expect.poll(() => shows(page)).toEqual({ ...NONE, pressed: ["italic", "bullet"] });
  expect((await held(page)).doc).toBe("- *o¦ne* two\n");
  // Typed: a heading's marks. (Five presses, five undo steps.)
  for (let i = 0; i < 5; i += 1) await page.keyboard.press("Control+z");
  await expect.poll(async () => (await held(page)).doc).toBe("o¦ne two\n");
  await page.keyboard.press("Home");
  await page.keyboard.type("## ");
  await expect.poll(() => shows(page)).toEqual({ ...NONE, heading: "Heading 2" });
  await page.keyboard.press("Backspace");
  await expect.poll(() => shows(page)).toEqual(NONE);
});

test("the toolbar is one stop for Tab: the arrow keys, Home and End move along it, Enter and Space press and keep the focus, Escape goes back to the editor", async ({
  page,
}) => {
  const file = "/fake/keys.md";
  errors = await start(page, { files: { [file]: "one word two\n" } });
  await openTab(page, file);
  await select(page, 4, 8);
  // Shift+Tab from the editor: the bar's stop, its first control.
  await page.keyboard.press("Shift+Tab");
  await expect(headingButton(page)).toBeFocused();
  const tabbable = () =>
    bar(page)
      .locator("button[tabindex='0']")
      .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label")));
  expect(await tabbable()).toEqual(["Heading: Normal text"]);
  const order = Object.values(BUTTONS);
  for (const name of order) {
    await page.keyboard.press("ArrowRight");
    await expect(button(page, name)).toBeFocused();
  }
  // Round from the end to the start, and back.
  await page.keyboard.press("ArrowRight");
  await expect(headingButton(page)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(button(page, BUTTONS.quote)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(headingButton(page)).toBeFocused();
  await page.keyboard.press("End");
  await expect(button(page, BUTTONS.quote)).toBeFocused();
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowLeft");
  await expect(button(page, BUTTONS.bold)).toBeFocused();
  expect(await tabbable()).toEqual([BUTTONS.bold]);

  // Enter presses, and the button keeps the focus; so does Space.
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await held(page)).doc).toBe("one **«word»** two\n");
  await expect(button(page, BUTTONS.bold)).toBeFocused();
  await expect(button(page, BUTTONS.bold)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press(" ");
  await expect.poll(async () => (await held(page)).doc).toBe("one ***«word»*** two\n");
  await expect(button(page, BUTTONS.italic)).toBeFocused();
  expect((await held(page)).focused).toBe(false);

  // Escape: back to the editor, with the selection as it was.
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await held(page)).focused).toBe(true);
  expect((await held(page)).doc).toBe("one ***«word»*** two\n");
  await page.keyboard.type("text");
  expect((await held(page)).doc).toBe("one ***text¦*** two\n");

  // Tab leaves the bar; Shift+Tab comes back to the control it left.
  await page.keyboard.press("Shift+Tab");
  await expect(button(page, BUTTONS.italic)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect.poll(async () => (await held(page)).focused).toBe(true);

  // A disabled button keeps its place: in a code span, Bold is reached,
  // and pressing it does nothing.
  await page.keyboard.press("Control+a");
  await page.keyboard.type("a `code` b");
  await select(page, 4);
  await expect(button(page, BUTTONS.bold)).toBeDisabled();
  await page.keyboard.press("Shift+Tab");
  await expect(button(page, BUTTONS.italic)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(button(page, BUTTONS.bold)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press(" ");
  await page.waitForTimeout(300);
  expect((await held(page)).doc).toBe("a `c¦ode` b");
});

test("the Heading menu by the keyboard: Enter, Space, Down or Up opens it on the line's level, the arrows, Home and End move, Enter chooses, Escape closes, and the focus goes back to its button", async ({
  page,
}) => {
  const file = "/fake/menu-keys.md";
  errors = await start(page, { files: { [file]: "A title\n" } });
  await openTab(page, file);
  await select(page, 3);
  await page.keyboard.press("Shift+Tab");
  await expect(headingButton(page)).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(menu(page)).toBeVisible();
  await expect(headingButton(page)).toHaveAttribute("aria-expanded", "true");
  await expect(level(page, "Normal text (Ctrl+Alt+0)")).toBeFocused();
  await expect(level(page, "Normal text (Ctrl+Alt+0)")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Heading 2 (Ctrl+Alt+2)")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(async () => (await held(page)).doc).toBe("## A t¦itle\n");
  await expect(headingButton(page)).toBeFocused();
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Heading 2");
  await expect(headingButton(page)).toHaveAttribute("aria-expanded", "false");

  // Enter opens it on the line's level now.
  await page.keyboard.press("Enter");
  await expect(level(page, "Heading 2 (Ctrl+Alt+2)")).toBeFocused();
  await expect(level(page, "Heading 2 (Ctrl+Alt+2)")).toHaveAttribute("aria-checked", "true");
  await expect(level(page, "Normal text (Ctrl+Alt+0)")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("End");
  await expect(level(page, "Heading 6 (Ctrl+Alt+6)")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Normal text (Ctrl+Alt+0)")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(level(page, "Heading 6 (Ctrl+Alt+6)")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(level(page, "Normal text (Ctrl+Alt+0)")).toBeFocused();
  // Escape: closed, nothing changed, and the focus on its button.
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(headingButton(page)).toBeFocused();
  expect((await held(page)).doc).toBe("## A t¦itle\n");

  // Space and Up open it too; Space chooses.
  await page.keyboard.press(" ");
  await expect(level(page, "Heading 2 (Ctrl+Alt+2)")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await expect(level(page, "Heading 2 (Ctrl+Alt+2)")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press(" ");
  await expect.poll(async () => (await held(page)).doc).toBe("# A t¦itle\n");
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Heading 1");
  // One undo step each.
  expect((await held(page)).undo).toBe(2);

  // Tab from the menu closes it.
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(menu(page)).toHaveCount(0);
  // Escape from its button, back to the editor.
  await page.keyboard.press("Shift+Tab");
  await expect(headingButton(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await held(page)).focused).toBe(true);
  expect((await held(page)).doc).toBe("# A t¦itle\n");
});

test("the Heading menu by the mouse: its levels with the line's ticked, a level chosen, closed by a press elsewhere, and disabled on a table's row", async ({
  page,
}) => {
  const file = "/fake/menu-mouse.md";
  const text = "Some text\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
  errors = await start(page, { files: { [file]: text } });
  await openTab(page, file);
  await select(page, 2);
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  const ticked = () =>
    menu(page)
      .locator("[aria-checked='true']")
      .evaluateAll((items) => items.map((i) => i.getAttribute("aria-label")));
  expect(await ticked()).toEqual(["Normal text (Ctrl+Alt+0)"]);
  // The tick is drawn on that one only.
  await expect(menu(page).locator(".format-level-check svg")).toHaveCount(1);
  await level(page, "Heading 4 (Ctrl+Alt+4)").click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(async () => (await held(page)).doc).toBe(`#### So¦me text${text.slice(9)}`);
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Heading 4");
  await headingButton(page).click();
  expect(await ticked()).toEqual(["Heading 4 (Ctrl+Alt+4)"]);
  // Pressed again, the button closes it.
  await headingButton(page).click();
  await expect(menu(page)).toHaveCount(0);
  expect((await held(page)).focused).toBe(true);
  // A press elsewhere in the bar closes it too.
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  await page.locator(".format-bar").click({ position: { x: 790, y: 10 } });
  await expect(menu(page)).toHaveCount(0);

  // On a table's row: disabled, and it doesn't open.
  await select(page, text.indexOf("| 1") + 2);
  await expect(headingButton(page)).toBeDisabled();
  await headingButton(page).click({ force: true });
  await page.waitForTimeout(200);
  await expect(menu(page)).toHaveCount(0);
});
