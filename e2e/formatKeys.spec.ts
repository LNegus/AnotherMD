import { expect, type Page, test } from "@playwright/test";
import { expectTabs, lines, newTab, activeTab } from "./appTabs.ts";
import { doc, type Key, keydown, openHarness, shown, start, steps } from "./format.ts";
import { startWithFive } from "./tabBar.ts";

// The formatting keys (src/editor/format.ts, "The keys"): Ctrl+B, Ctrl+I,
// Ctrl+K and Ctrl+Shift+X in the editor's keymap; Ctrl+Alt+1 to 6 and
// Ctrl+Alt+0 for headings and normal text, and Google Docs' Ctrl+Shift+7, 8
// and 9 for the lists, by the digit key's place on the keyboard. With the
// key events a US, a German and a macOS keyboard send, and in the App,
// where Ctrl+7 to Ctrl+9 still go to a tab.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () =>
  Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** Before the page's code runs: this is Windows. */
const onWindows = () =>
  Object.defineProperty(navigator, "platform", { get: () => "Win32" });

/** Mount `at`, send `key`, and give whether it was taken and the document. */
async function sent(page: Page, at: string, key: Key) {
  await start(page, at);
  const taken = await keydown(page, key);
  return { taken, doc: await shown(page) };
}

test("Ctrl+B, Ctrl+I, Ctrl+K and Ctrl+Shift+X format the selection, and again take it off", async ({
  page,
}) => {
  errors = await openHarness(page);
  for (const [key, on] of [
    ["Control+b", "a **«word»** b"],
    ["Control+i", "a *«word»* b"],
    ["Control+Shift+X", "a ~~«word»~~ b"],
  ] as const) {
    await start(page, "a «word» b");
    await page.keyboard.press(key);
    expect(await shown(page), key).toBe(on);
    expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
    await page.keyboard.press(key);
    expect(await shown(page), key).toBe("a «word» b");
  }
  await start(page, "a «word» b");
  await page.keyboard.press("Control+k");
  expect(await shown(page)).toBe("a [word](¦) b");
  // The address is typed where the caret is.
  await page.keyboard.type("http://a.b");
  expect(await shown(page)).toBe("a [word](http://a.b¦) b");
  await page.keyboard.press("Control+k");
  expect(await shown(page)).toBe("a word¦ b");

  // With Caps Lock on, the key is the capital letter.
  expect(
    await sent(page, "a «word» b", { key: "B", code: "KeyB", keyCode: 66, ctrlKey: true }),
  ).toEqual({ taken: true, doc: "a **«word»** b" });
  // The editor takes each key even where it changes nothing, so the
  // webview does nothing of its own with it.
  for (const key of [
    { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true },
    { key: "i", code: "KeyI", keyCode: 73, ctrlKey: true },
    { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true },
    { key: "X", code: "KeyX", keyCode: 88, ctrlKey: true, shiftKey: true },
  ])
    expect(await sent(page, "a `co¦de` b", key), key.key).toEqual({
      taken: true,
      doc: "a `co¦de` b",
    });
  // Not with Alt as well, or without Ctrl: those are other keys.
  expect(
    await sent(page, "a «word» b", { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true, altKey: true }),
  ).toMatchObject({ doc: "a «word» b" });
  // Ctrl+Shift+K is still CodeMirror's Delete Line. With Caps Lock on it
  // types `k`, as Ctrl+K does, and is Delete Line all the same.
  for (const key of ["K", "k"])
    expect(
      await sent(page, doc("one", "t¦wo", "three"), {
        key,
        code: "KeyK",
        keyCode: 75,
        ctrlKey: true,
        shiftKey: true,
      }),
      `Ctrl+Shift+${key}`,
    ).toEqual({ taken: true, doc: doc("one", "t¦hree") });
  // And Ctrl+Shift+B is no key of the editor's, either way.
  for (const key of ["B", "b"])
    expect(
      await sent(page, "a «word» b", { key, code: "KeyB", keyCode: 66, ctrlKey: true, shiftKey: true }),
    ).toEqual({ taken: false, doc: "a «word» b" });
  // Caps Lock with Ctrl+Shift+X types `x`.
  expect(
    await sent(page, "a «word» b", { key: "x", code: "KeyX", keyCode: 88, ctrlKey: true, shiftKey: true }),
  ).toEqual({ taken: true, doc: "a ~~«word»~~ b" });
});

test("Ctrl+I is italic, and no longer selects the parent syntax node", async ({ page }) => {
  errors = await openHarness(page);
  // CodeMirror's Mod-i would select the emphasis the caret is in, and
  // then the paragraph: the selection would grow, and the text not change.
  await start(page, "a **bold wo¦rd** b");
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe("a **bold *wo¦rd*** b");
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe("a **bold wo¦rd** b");
  // Where italic does nothing, the key selects nothing either.
  await start(page, doc("```", "co¦de", "```"));
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe(doc("```", "co¦de", "```"));
});

test("Ctrl+Alt+1 to 6 make a heading of that level, and Ctrl+Alt+0 normal text", async ({
  page,
}) => {
  errors = await openHarness(page);
  for (const level of [1, 2, 3, 4, 5, 6]) {
    await start(page, "Ti¦tle");
    await page.keyboard.press(`Control+Alt+${level}`);
    expect(await shown(page)).toBe(`${"#".repeat(level)} Ti¦tle`);
    await page.keyboard.press("Control+Alt+0");
    expect(await shown(page)).toBe("Ti¦tle");
  }
  await start(page, "## Ti¦tle");
  await page.keyboard.press("Control+Alt+2");
  expect(await shown(page)).toBe("Ti¦tle");
  // 7 to 9 are no levels; and Ctrl+0 alone is the app's text size.
  for (const key of ["Control+Alt+7", "Control+Alt+9", "Control+0", "Control+1"]) {
    await page.keyboard.press(key);
    expect(await shown(page), key).toBe("Ti¦tle");
  }
});

test("Ctrl+Shift+7, 8 and 9 make a numbered, a bullet and a task list, by the digit key, whatever Shift makes it type", async ({
  page,
}) => {
  errors = await openHarness(page);
  // Playwright's keyboard is a US one: Shift+7 is `&`.
  for (const [key, on] of [
    ["Control+Shift+7", "1. an it¦em"],
    ["Control+Shift+8", "- an it¦em"],
    ["Control+Shift+9", "- [ ] an it¦em"],
  ] as const) {
    await start(page, "an it¦em");
    await page.keyboard.press(key);
    expect(await shown(page), key).toBe(on);
    await page.keyboard.press(key);
    expect(await shown(page), key).toBe("an it¦em");
  }
  const layouts: Record<string, [string, string, string]> = {
    // What Shift with 7, 8 and 9 types.
    US: ["&", "*", "("],
    German: ["/", "(", ")"],
    // AZERTY's digit row types the digits with Shift.
    French: ["7", "8", "9"],
  };
  const made = ["1. an it¦em", "- an it¦em", "- [ ] an it¦em"];
  for (const [layout, keys] of Object.entries(layouts))
    for (const [i, key] of keys.entries())
      expect(
        await sent(page, "an it¦em", {
          key,
          code: `Digit${7 + i}`,
          keyCode: 55 + i,
          ctrlKey: true,
          shiftKey: true,
        }),
        `${layout} ${key}`,
      ).toEqual({ taken: true, doc: made[i] });
  // On a German keyboard Shift+7 is `/`, and Ctrl+/ is CodeMirror's
  // Toggle Comment: the list key comes first, and no comment is made.
  // Ctrl+/ itself, the key beside Shift on a US keyboard, still is one.
  expect(
    (await sent(page, "an it¦em", { key: "/", code: "Slash", keyCode: 191, ctrlKey: true })).doc,
  ).toContain("<!--");
  // The number pad's digits and other digits are no list keys.
  for (const key of [
    { key: "7", code: "Numpad7", keyCode: 103, ctrlKey: true, shiftKey: true },
    { key: "^", code: "Digit6", keyCode: 54, ctrlKey: true, shiftKey: true },
    { key: "&", code: "Digit7", keyCode: 55, shiftKey: true },
    { key: "&", code: "Digit7", keyCode: 55, ctrlKey: true, shiftKey: true, altKey: true },
    { key: "&", code: "Digit7", keyCode: 55, ctrlKey: true, metaKey: true, shiftKey: true },
  ])
    expect((await sent(page, "an it¦em", key)).doc, JSON.stringify(key)).toBe("an it¦em");
});

test("where Ctrl+Alt with a digit types a character, as AltGr does on a German keyboard, the key is left to type it and no heading changes", async ({
  page,
}) => {
  await page.addInitScript(onWindows);
  errors = await openHarness(page);
  // On Windows AltGr is Ctrl with Alt. A German keyboard types these
  // with AltGr and the digit keys: 2 `²`, 3 `³`, 7 `{`, 8 `[`, 9 `]`, 0 `}`.
  const typed: [digit: number, key: string][] = [
    [0, "}"],
    [2, "²"],
    [3, "³"],
    [7, "{"],
    [8, "["],
    [9, "]"],
  ];
  for (const altGraph of [true, false])
    for (const [digit, key] of typed)
      expect(
        await sent(page, "## Ti¦tle", {
          key,
          code: `Digit${digit}`,
          keyCode: 48 + digit,
          ctrlKey: true,
          altKey: true,
          // AltGr itself, or Ctrl and Alt held, which Windows reads as it.
          modifierAltGraph: altGraph,
        }),
        `AltGr+${digit} types ${key}`,
      ).toEqual({ taken: false, doc: "## Ti¦tle" });
  // The character is typed: the webview's own input, which nothing stopped.
  await start(page, "## Ti¦tle");
  await keydown(page, { key: "}", code: "Digit0", keyCode: 48, ctrlKey: true, altKey: true, modifierAltGraph: true });
  await page.keyboard.insertText("}");
  expect(await shown(page)).toBe("## Ti}¦tle");
  // AltGr with a digit that types nothing there (1, 4, 5 and 6 on a
  // German keyboard) is Ctrl+Alt with it: the key is the digit.
  expect(
    await sent(page, "Ti¦tle", { key: "1", code: "Digit1", keyCode: 49, ctrlKey: true, altKey: true }),
  ).toEqual({ taken: true, doc: "# Ti¦tle" });
  // An AZERTY keyboard's digit keys type something else unshifted: no
  // heading key acts there.
  expect(
    await sent(page, "Ti¦tle", { key: "&", code: "Digit1", keyCode: 49, ctrlKey: true, altKey: true }),
  ).toEqual({ taken: false, doc: "Ti¦tle" });
});

test("a held key acts once", async ({ page }) => {
  errors = await openHarness(page);
  await start(page, "a «word» b");
  const b = { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true };
  expect(await keydown(page, b)).toBe(true);
  for (let i = 0; i < 3; i += 1) expect(await keydown(page, { ...b, repeat: true })).toBe(true);
  expect(await shown(page)).toBe("a **«word»** b");
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
  // Pressed again, it acts again.
  expect(await keydown(page, b)).toBe(true);
  expect(await shown(page)).toBe("a «word» b");
  const seven = { key: "&", code: "Digit7", keyCode: 55, ctrlKey: true, shiftKey: true };
  await keydown(page, seven);
  for (let i = 0; i < 3; i += 1) expect(await keydown(page, { ...seven, repeat: true })).toBe(true);
  expect(await shown(page)).toBe("1. a «word» b");
});

test("on macOS the keys are Cmd's, and Ctrl's stay CodeMirror's", async ({ page }) => {
  await page.addInitScript(onMac);
  errors = await openHarness(page);
  const cases: [Key, string][] = [
    [{ key: "b", code: "KeyB", keyCode: 66, metaKey: true }, "a **wo¦rd** b"],
    [{ key: "i", code: "KeyI", keyCode: 73, metaKey: true }, "a *wo¦rd* b"],
    [{ key: "k", code: "KeyK", keyCode: 75, metaKey: true }, "a [word](¦) b"],
    [{ key: "X", code: "KeyX", keyCode: 88, metaKey: true, shiftKey: true }, "a ~~wo¦rd~~ b"],
    // Option makes the digit keys type other characters, and with Cmd
    // held nothing is typed: by the key.
    [{ key: "¡", code: "Digit1", keyCode: 49, metaKey: true, altKey: true }, "# a wo¦rd b"],
    [{ key: "™", code: "Digit2", keyCode: 50, metaKey: true, altKey: true }, "## a wo¦rd b"],
    [{ key: "&", code: "Digit7", keyCode: 55, metaKey: true, shiftKey: true }, "1. a wo¦rd b"],
    [{ key: "*", code: "Digit8", keyCode: 56, metaKey: true, shiftKey: true }, "- a wo¦rd b"],
    [{ key: "(", code: "Digit9", keyCode: 57, metaKey: true, shiftKey: true }, "- [ ] a wo¦rd b"],
  ];
  for (const [key, on] of cases)
    expect(await sent(page, "a wo¦rd b", key), JSON.stringify(key)).toEqual({
      taken: true,
      doc: on,
    });
  expect(
    await sent(page, "## a wo¦rd b", { key: "º", code: "Digit0", keyCode: 48, metaKey: true, altKey: true }),
  ).toEqual({ taken: true, doc: "a wo¦rd b" });
  // Ctrl+B there moves the caret one character back, and Ctrl+K deletes
  // to the line's end, as in every Mac text field.
  expect(
    (await sent(page, "a wo¦rd b", { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true })).doc,
  ).toBe("a w¦ord b");
  expect(
    (await sent(page, "a wo¦rd b", { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true })).doc,
  ).toBe("a wo¦");
  for (const key of [
    { key: "1", code: "Digit1", keyCode: 49, ctrlKey: true, altKey: true },
    { key: "&", code: "Digit7", keyCode: 55, ctrlKey: true, shiftKey: true },
  ])
    expect((await sent(page, "a wo¦rd b", key)).doc).toBe("a wo¦rd b");
});

test("in the App, Ctrl+7 to Ctrl+9 still go to a tab, and Ctrl+Shift+7 to 9 make lists in the tab shown and never change tab", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // Nine tabs: A to E, and four untitled ones.
  for (let i = 0; i < 4; i += 1) await newTab(page);
  const names = ["A.md", "B.md", "C.md", "D.md", "E.md", "Untitled", "Untitled 2", "Untitled 3"];
  // With `edited`, the active tab has unsaved changes.
  const strip = (active: number, edited = false) =>
    [...names, "Untitled 4"].map((name, i) =>
      i === active ? `[${name}${edited ? " •" : ""}]` : name,
    );
  await page.keyboard.press("Control+1");
  await expectTabs(page, strip(0));
  await lines(page).first().click();

  // Without Shift: tab 7, tab 8 and the last one.
  await page.keyboard.press("Control+7");
  await expectTabs(page, strip(6));
  await page.keyboard.press("Control+8");
  await expectTabs(page, strip(7));
  await page.keyboard.press("Control+9");
  await expectTabs(page, strip(8));
  expect(await page.locator(".tab-modified").count(), "no key typed anything").toBe(0);

  // With Shift, in tab 1: the lists, each in its own undo step, and the
  // same tab stays shown.
  await page.keyboard.press("Control+1");
  await expectTabs(page, strip(0));
  await lines(page).first().click();
  expect((await activeTab(page)).doc).toBe("Original A\n");
  for (const [key, on] of [
    ["Control+Shift+7", "1. Original A\n"],
    ["Control+Shift+8", "- Original A\n"],
    ["Control+Shift+9", "- [ ] Original A\n"],
  ] as const) {
    await page.keyboard.press(key);
    await expectTabs(page, strip(0, true));
    expect((await activeTab(page)).doc, key).toBe(on);
    // Off again: the saved text, so nothing is unsaved.
    await page.keyboard.press(key);
    await expectTabs(page, strip(0));
    expect((await activeTab(page)).doc, key).toBe("Original A\n");
  }
  // As a German keyboard sends them: Shift with 7, 8 and 9 types `/`, `(`
  // and `)`.
  const german = ["/", "(", ")"];
  const made = ["1. Original A\n", "- Original A\n", "- [ ] Original A\n"];
  for (const [i, key] of german.entries()) {
    const press = () =>
      page.evaluate(
        ({ key, i }) => {
          const target = document.activeElement?.shadowRoot?.activeElement ?? document.activeElement;
          const event = new KeyboardEvent("keydown", {
            key,
            code: `Digit${7 + i}`,
            keyCode: 55 + i,
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          target?.dispatchEvent(event);
          return event.defaultPrevented;
        },
        { key, i },
      );
    expect(await press(), key).toBe(true);
    await expect.poll(async () => (await activeTab(page)).doc, { message: key }).toBe(made[i]);
    await expectTabs(page, strip(0, true));
    expect(await press(), key).toBe(true);
    await expect.poll(async () => (await activeTab(page)).doc).toBe("Original A\n");
    await expectTabs(page, strip(0));
  }
  // The other formatting keys act in the tab too, and the app takes none.
  await page.keyboard.press("Control+b");
  await page.keyboard.press("Control+Alt+2");
  expect((await activeTab(page)).doc).not.toBe("Original A\n");
  expect((await activeTab(page)).doc).toContain("## ");
  await expectTabs(page, strip(0, true));
});
