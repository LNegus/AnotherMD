import { expect, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";

import { activeTab, expectTabs, openTab, settle, start } from "./appTabs.ts";
import { editors, kept, sendKey, settings } from "./settingsScreen.ts";

// Ctrl+− on a layout whose `-` is on a digit key (src/shortcuts.ts,
// `keyOf`). AZERTY's 6 key types `-` unshifted, and the digit keys go to
// the tabs by their code, so Ctrl+− there went to tab 6 and the text
// stayed its size. Now a key that types `-` is Smaller Text, wherever it
// is, and the other digit keys still go to their tabs, on AZERTY and
// QWERTY alike. Tab 6 on AZERTY is Ctrl with the number pad's 6. In the
// App on the model of the Rust commands (e2e/rust.ts), with the key events
// each keyboard sends, as e2e/settingsEditor.spec.ts sends another
// layout's keys. Google Docs' list keys, Ctrl+Shift+7 to 9 by the digit
// key, are e2e/formatKeys.spec.ts's, AZERTY's included.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

const NAMES = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
const FILES = Object.fromEntries(NAMES.map((name) => [`/fake/${name}.md`, `Original ${name}\n`]));

/** The tab bar with the first `count` files open, tab `active` (1 on) shown. */
const strip = (active: number, count = NAMES.length) =>
  NAMES.slice(0, count).map((name, i) => (i === active - 1 ? `[${name}.md]` : `${name}.md`));

/** Open the first `count` files, each as a tab, in order. */
async function openFiles(page: Page, from: number, count: number) {
  for (const name of NAMES.slice(from, count)) await openTab(page, `/fake/${name}.md`);
  await expectTabs(page, strip(count, count));
}

/** The text size, as the store has it, kept, and on the shown editor. */
async function sizes(page: Page) {
  const shown = (await editors(page)).find((editor) => editor.shown);
  return {
    store: (await settings(page)).textSize,
    kept: (await kept(page)).textSize,
    editor: shown?.fontSize,
  };
}

const sized = (size: number) => ({ store: size, kept: String(size), editor: `${size}px` });

/** What AZERTY's digit keys type unshifted, from 1 to 9 and 0. */
const AZERTY = ["&", "é", '"', "'", "(", "-", "è", "_", "ç", "à"];
const azerty = (digit: number, init: Partial<KeyboardEventInit> = {}) => ({
  key: AZERTY[(digit + 9) % 10],
  code: `Digit${digit}`,
  ctrlKey: true,
  ...init,
});

test("on AZERTY, Ctrl+− (the 6 key, unshifted) makes the text smaller and changes no tab, with three tabs or seven", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  // Three tabs, then the key.
  await openFiles(page, 0, 3);
  expect(await sizes(page)).toEqual({ store: 16, kept: null, editor: "16px" });
  expect(await sendKey(page, azerty(6)), "taken").toBe(true);
  expect(await sizes(page)).toEqual(sized(14));
  await expectTabs(page, strip(3, 3));

  // With a tab 6 to go to, from tab 7: none is gone to, and held down,
  // the key goes on making the text smaller, as Ctrl+− does.
  await openFiles(page, 3, 7);
  expect(await sendKey(page, azerty(6))).toBe(true);
  expect(await sizes(page)).toEqual(sized(13));
  expect(await sendKey(page, azerty(6, { repeat: true }))).toBe(true);
  expect(await sendKey(page, azerty(6, { repeat: true }))).toBe(true);
  expect(await sizes(page)).toEqual(sized(11));
  await settle(page);
  await expectTabs(page, strip(7, 7));
  // It typed nothing, and the editor kept the focus.
  expect(await activeTab(page)).toMatchObject({ doc: "Original G\n", focused: true, undo: 0 });
  // Ctrl+= (AZERTY's own `=` key) and Ctrl+0 (its 0 key, `à`) as before.
  expect(await sendKey(page, { key: "=", code: "Equal", ctrlKey: true })).toBe(true);
  expect(await sizes(page)).toEqual(sized(12));
  expect(await sendKey(page, azerty(0))).toBe(true);
  expect(await sizes(page)).toEqual(sized(16));
  await expectTabs(page, strip(7, 7));
});

test("Ctrl+6 on QWERTY still goes to tab 6, as Ctrl+1 to Ctrl+9 do; on AZERTY every digit key but 6 does, and Ctrl with the number pad's 6 goes to tab 6", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openFiles(page, 0, 9);

  // QWERTY, as Playwright's keyboard is: Ctrl+6 is tab 6, and the text
  // keeps its size.
  await page.keyboard.press("Control+6");
  await expectTabs(page, strip(6));
  await page.keyboard.press("Control+1");
  await expectTabs(page, strip(1));
  expect(await sendKey(page, { key: "6", code: "Digit6", ctrlKey: true })).toBe(true);
  await expectTabs(page, strip(6));
  // QWERTY's own `-` key, and the number pad's, are still Smaller Text.
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+NumpadSubtract");
  expect(await sizes(page)).toEqual(sized(13));
  await expectTabs(page, strip(6));
  await page.keyboard.press("Control+0");
  expect(await sizes(page)).toEqual(sized(16));

  // AZERTY: each digit key by its code, whatever it types unshifted, but
  // the 6 key, from tab 6 so that each one moves.
  for (const digit of [1, 2, 3, 4, 5, 7, 8, 9]) {
    await page.keyboard.press("Control+6");
    await expectTabs(page, strip(6));
    expect(await sendKey(page, azerty(digit)), `Ctrl+${AZERTY[digit - 1]}`).toBe(true);
    await expectTabs(page, strip(digit));
  }
  expect(await sizes(page)).toEqual(sized(16));
  // Tab 6: the number pad's 6, with Num Lock on.
  expect(await sendKey(page, { key: "6", code: "Numpad6", ctrlKey: true })).toBe(true);
  await expectTabs(page, strip(6));
  expect(await sizes(page)).toEqual(sized(16));

  // With Shift, AZERTY's 6 key types `6`: no tab and no size, as on
  // QWERTY, where Ctrl+Shift+6 is no app key either.
  await page.keyboard.press("Control+1");
  await expectTabs(page, strip(1));
  await sendKey(page, azerty(6, { key: "6", shiftKey: true }));
  await page.keyboard.press("Control+Shift+6");
  await settle(page);
  await expectTabs(page, strip(1));
  expect(await sizes(page)).toEqual(sized(16));
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n", undo: 0 });
});

test.describe("on macOS", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(onMac);
  });

  test("Cmd+− on AZERTY's 6 key makes the text smaller and changes no tab; Ctrl with it is no app key", async ({
    page,
  }) => {
    errors = await start(page, { files: FILES });
    // Cmd+O is Open here: the toolbar's button, as appTabs.ts's Ctrl+O isn't.
    for (const name of NAMES.slice(0, 7)) {
      await page.evaluate((path) => window.rustModel.openPicks.push(path), `/fake/${name}.md`);
      await choose(page, "File", "Open…");
      await expect(page.locator(".title-name")).toHaveAttribute("title", `/fake/${name}.md`);
    }
    await expectTabs(page, strip(7, 7));
    expect(await sendKey(page, azerty(6, { ctrlKey: false, metaKey: true }))).toBe(true);
    expect(await sizes(page)).toEqual(sized(14));
    await expectTabs(page, strip(7, 7));
    // Cmd with the 1 key is still tab 1, and with the number pad's 6, tab 6.
    expect(await sendKey(page, azerty(1, { ctrlKey: false, metaKey: true }))).toBe(true);
    await expectTabs(page, strip(1, 7));
    const numpad = { key: "6", code: "Numpad6", metaKey: true };
    expect(await sendKey(page, numpad)).toBe(true);
    await expectTabs(page, strip(6, 7));
    // Ctrl with the 6 key is not the App's on macOS: no size, no tab.
    await sendKey(page, azerty(6));
    await settle(page);
    expect(await sizes(page)).toEqual(sized(14));
    await expectTabs(page, strip(6, 7));
  });
});
