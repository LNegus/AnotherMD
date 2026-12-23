import { expect, type Page, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  A,
  activeTab,
  B,
  expectTabs,
  label,
  lines,
  marker,
  openTab,
  prompt,
  settle,
  start,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import { exportMenu } from "./exportApp.ts";
import { rust } from "./rust.ts";
import { openSettings, screen, sendKey, showCategory, switchFor } from "./settingsScreen.ts";

// The webview's own browser keys never act on the app's page
// (src/browserKeys.ts): on Windows, WebView2 reloaded the page on Ctrl+R
// and F5, closing every tab, and opened its own print and find on
// Ctrl+Shift+P, Ctrl+F and Ctrl+G. Their defaults are prevented wherever
// the focus is, which is all a page can do, and the app's own keys and the
// editor's are left as they were. In the App on the model of the Rust
// commands (e2e/rust.ts). Playwright's browsers neither reload nor print on
// these keys, so what is checked is that the page prevented them.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/**
 * The webview's own keys, as Playwright presses them: reload, print with
 * the system's dialog, find, the developer tools, downloads, view source,
 * zoom out with Shift, caret browsing, and back and forward.
 */
const BROWSER_KEYS = [
  "F5",
  "Control+F5",
  "Shift+F5",
  "Control+r",
  "Control+Shift+R",
  "Control+Shift+P",
  "Control+f",
  "F3",
  "Shift+F3",
  "Control+g",
  "Control+Shift+G",
  "Control+Shift+I",
  "Control+Shift+J",
  "Control+Shift+C",
  "Control+j",
  "Control+u",
  "Control+Shift+Minus",
  "F7",
  "F12",
  "Alt+ArrowLeft",
  "Alt+ArrowRight",
];

/**
 * The find keys among them. They are the app's own find's
 * (src/shortcuts.ts), which App.tsx prevents as it does every key of its
 * own: the webview's find bar still never shows, and the app's panel opens
 * instead, in the active tab, and takes the focus.
 */
const FIND_KEYS = ["Control+f", "F3", "Shift+F3", "Control+g", "Control+Shift+G"];

/** The app's own find panel (src/editor/search.ts), in any tab. */
const findPanel = (page: Page) => page.locator(".md-find");

/** The keyboard's own browser buttons, which Playwright's keyboard lacks. */
const BROWSER_BUTTONS = [
  "BrowserBack",
  "BrowserForward",
  "BrowserRefresh",
  "BrowserStop",
  "BrowserSearch",
  "BrowserFavorites",
  "BrowserHome",
];

/**
 * From now on, note whether the page prevented each keydown other than a
 * modifier's: a listener on the window added after the App's, so it hears
 * each key after them. And mark the page, so a reload would show.
 */
const noteKeys = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { prevented: boolean[]; marked: boolean };
    w.prevented = [];
    w.marked = true;
    window.addEventListener("keydown", (e) => {
      if (!["Control", "Shift", "Alt", "Meta"].includes(e.key)) w.prevented.push(e.defaultPrevented);
    });
  });

/**
 * Press each of `keys`, and give each with whether the page prevented it.
 * The page must still be the one `noteKeys` marked.
 */
async function press(page: Page, keys: readonly string[]): Promise<[string, boolean][]> {
  await page.evaluate(() => {
    (window as unknown as { prevented: boolean[] }).prevented.length = 0;
  });
  for (const key of keys) await page.keyboard.press(key);
  const prevented = await page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented);
  expect(prevented, "one keydown for each key").toHaveLength(keys.length);
  return keys.map((key, at) => [key, prevented[at]]);
}

/** `keys`, each prevented, or each not. */
const each = (keys: readonly string[], prevented: boolean) =>
  keys.map((key): [string, boolean] => [key, prevented]);

/** Which element has the focus, for a message. */
const focused = (page: Page) =>
  page.evaluate(() => {
    // The editor is in a shadow root (src/editor/codemirror.ts).
    const element = document.activeElement?.shadowRoot?.activeElement ?? document.activeElement;
    if (!element || element === document.body) return "body";
    if (element.closest(".cm-content")) return "editor";
    if (element instanceof HTMLInputElement) return `input ${element.type}`;
    // A button with an icon for its face is named by its label.
    const name = element.getAttribute("aria-label") ?? element.textContent;
    return `${element.tagName.toLowerCase()} ${name}`;
  });

test("the webview's own keys are prevented wherever the focus is, and do nothing of the webview's: no reload, print, find bar, export, closed tab or lost text", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await typeAtEnd(page, " typed");
  await expect(marker(page)).toBeVisible();
  await noteKeys(page);
  const before = await rust(page);

  /**
   * Each key, then each browser button, prevented with the focus where it
   * is. The find keys come last, one at a time: each opens the app's own
   * find, which takes the focus, so after each the panel is closed with
   * Escape and `refocus` puts the focus back where it was. With no
   * `refocus`, the find keys are to open nothing, and the focus to stay.
   */
  const expectAllPrevented = async (
    where: string,
    refocus: (() => Promise<unknown>) | null,
    keys = BROWSER_KEYS,
  ) => {
    expect(await focused(page)).toBe(where);
    const others = keys.filter((key) => !FIND_KEYS.includes(key));
    expect(await press(page, others), `with the focus on ${where}`).toEqual(each(others, true));
    for (const key of BROWSER_BUTTONS)
      expect(await sendKey(page, { key }), `${key} with the focus on ${where}`).toBe(true);
    for (const key of keys.filter((key) => FIND_KEYS.includes(key))) {
      expect(await focused(page), `before ${key}`).toBe(where);
      expect(await press(page, [key]), `with the focus on ${where}`).toEqual([[key, true]]);
      if (refocus) {
        await expect(findPanel(page), `${key} with the focus on ${where}`).toBeVisible();
        expect(await focused(page)).toBe("input text");
        await page.keyboard.press("Escape");
        await expect(findPanel(page)).toHaveCount(0);
        await refocus();
      } else await expect(findPanel(page)).toHaveCount(0);
    }
  };

  // In the editor, with unsaved text. Not Ctrl+U, which is the editor's
  // own there (CodeMirror's Undo Selection, which can undo typing too), as
  // the editor's test below has it.
  await lines(page).first().click();
  await page.keyboard.press("End");
  // Escape gives the focus back to the text by itself.
  await expectAllPrevented(
    "editor",
    () => Promise.resolve(),
    BROWSER_KEYS.filter((key) => key !== "Control+u"),
  );
  // Held down: each repeat too.
  await page.keyboard.down("F5");
  await page.keyboard.down("F5");
  await page.keyboard.down("F5");
  await page.keyboard.up("F5");
  expect(
    await page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented.slice(-3)),
  ).toEqual([true, true, true]);

  // On a button in the tab strip, where Backspace would once have gone back.
  const save = page.locator(".tab-strip").getByRole("button", { name: "New tab" });
  await save.focus();
  await expectAllPrevented("button New tab", () => save.focus());
  expect(await press(page, ["Backspace", "Shift+Backspace"])).toEqual(
    each(["Backspace", "Shift+Backspace"], true),
  );
  // On a tab in the bar.
  await tab(page, "A.md").focus();
  await expectAllPrevented("button A.md", () => tab(page, "A.md").focus());
  expect(await press(page, ["Backspace"])).toEqual(each(["Backspace"], true));
  // On nothing.
  const blur = () =>
    page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await blur();
  await expectAllPrevented("body", blur);
  expect(await press(page, ["Backspace"])).toEqual(each(["Backspace"], true));

  // In the Export menu, open. The focus going to find closes it, as the
  // focus going anywhere does, so it is opened again each time.
  const openMenu = async () => {
    await page.keyboard.press("Control+Shift+E");
    await expect(exportMenu(page)).toBeVisible();
  };
  await lines(page).first().click();
  await openMenu();
  await expectAllPrevented("button HTML…", openMenu);
  await expect(exportMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exportMenu(page)).toHaveCount(0);

  // In the settings screen, on its spell check switch: no text there either.
  await openSettings(page);
  await showCategory(page, "Editor");
  // The screen is modal: the find keys open nothing behind it.
  await switchFor(page, "Spell check").focus();
  await expectAllPrevented("button OffOn", null);
  expect(await press(page, ["Backspace"])).toEqual(each(["Backspace"], true));
  await expect(screen(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();

  await settle(page);
  // Nothing happened: the page is the same one, and so are the tabs, the
  // text, the settings and Rust's records.
  expect(await page.evaluate(() => (window as unknown as { marked?: boolean }).marked)).toBe(true);
  await expectTabs(page, ["A.md", "[B.md •]"]);
  expect((await activeTab(page)).doc).toBe("Original B typed\n");
  const after = await rust(page);
  expect(after.prints).toEqual([]);
  expect(after.exports).toEqual([]);
  expect(after.closes).toEqual([]);
  expect(after.writes).toEqual([]);
  expect(after.questions).toEqual([]);
  expect(after.tabsSet).toEqual(before.tabsSet);
  expect(after.documents).toEqual(before.documents);
});

test("while a question is up, the webview's own keys are prevented too, and the question stays", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, " typed");
  // Save finds the file changed on disk, and asks.
  await page.evaluate(() => (window.rustModel.files["/fake/A.md"] = "Other\n"));
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toContainText("has changed on disk");
  await noteKeys(page);
  await prompt(page).getByRole("button", { name: "Cancel" }).focus();

  expect(await press(page, BROWSER_KEYS)).toEqual(each(BROWSER_KEYS, true));
  expect(await press(page, ["Backspace"])).toEqual(each(["Backspace"], true));
  for (const key of BROWSER_BUTTONS) expect(await sendKey(page, { key }), key).toBe(true);
  await settle(page);
  await expect(prompt(page)).toContainText("has changed on disk");
  expect((await activeTab(page)).doc).toBe("Original A typed\n");
  expect((await rust(page)).files[A]).toBe("Other\n");
});

test("the editor keeps its own keys: Backspace deletes, Alt+Left and Alt+Right move by syntax, Ctrl+U undoes, and typing the letters types them", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: "one *two* three\n" } });
  await openTab(page, A);
  await noteKeys(page);
  await lines(page).first().click();
  await page.keyboard.press("End");

  // Backspace in the text deletes, as the editor's own key.
  await page.keyboard.press("Backspace");
  expect((await activeTab(page)).doc).toBe("one *two* thre\n");
  // Alt+Left: the editor moves over a syntax node, and the key is its own.
  const at = async () => (await activeTab(page)).head;
  const end = await at();
  expect(await press(page, ["Alt+ArrowLeft"])).toEqual(each(["Alt+ArrowLeft"], true));
  expect(await at(), "Alt+Left moved the caret").not.toEqual(end);
  expect(await press(page, ["Alt+ArrowRight"])).toEqual(each(["Alt+ArrowRight"], true));
  // At the document's start, where the editor's move does nothing, the
  // key is prevented all the same: the webview would go back.
  await page.keyboard.press("Control+Home");
  expect(await press(page, ["Alt+ArrowLeft"])).toEqual(each(["Alt+ArrowLeft"], true));

  // The letters of those keys, typed, are text: none prevented by the page
  // but by the editor's typing, and none lost.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("rfpgijcu");
  expect((await activeTab(page)).doc).toBe("one *two* thre\nrfpgijcu");

  // Ctrl+U, the webview's View Source, is the editor's Undo Selection
  // there, and still does that: it takes back the last thing done.
  expect(await press(page, ["Control+u"])).toEqual(each(["Control+u"], true));
  expect((await activeTab(page)).doc).toBe("one *two* thre\n");
});

test("keys that aren't the webview's are left alone: AltGr (Ctrl+Alt) with a letter, Cmd, and other F keys", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await noteKeys(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const keys = [
    "Control+Alt+r",
    "Control+Alt+f",
    "Control+Alt+p",
    "Meta+r",
    "Meta+Shift+P",
    "Meta+f",
    "Control+Shift+F",
    "Control+Shift+U",
    "Control+i",
    "Control+c",
    "F1",
    "F2",
    "F4",
    "F6",
    "F11",
    "ArrowLeft",
    "Shift+ArrowLeft",
    "Control+ArrowLeft",
  ];
  expect(await press(page, keys)).toEqual(each(keys, false));
});

test("on another layout, the key counts by where it is when its letter isn't Latin, as the webview reads it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // Russian: Ctrl with the keys of R, P, F and G, and Shift with I.
  for (const [key, code] of [
    ["к", "KeyR"],
    ["з", "KeyP"],
    ["а", "KeyF"],
    ["п", "KeyG"],
  ])
    expect(await sendKey(page, { key, code, ctrlKey: true }), `Ctrl+${key}`).toBe(true);
  expect(await sendKey(page, { key: "Ш", code: "KeyI", ctrlKey: true, shiftKey: true })).toBe(
    true,
  );
  // Without Ctrl, typing.
  expect(await sendKey(page, { key: "к", code: "KeyR" })).toBe(false);
  // A Latin layout goes by the letter, wherever it is: AZERTY's A is where
  // a US keyboard has Q, and its Q where the US A is; neither is the
  // webview's.
  expect(await sendKey(page, { key: "a", code: "KeyQ", ctrlKey: true })).toBe(false);
  expect(await sendKey(page, { key: "q", code: "KeyA", ctrlKey: true })).toBe(false);
  // Dvorak's R is where a US keyboard has O, and is reload there.
  expect(await sendKey(page, { key: "r", code: "KeyO", ctrlKey: true })).toBe(true);
});

test("a field that takes text keeps Backspace, and a box that doesn't, doesn't", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await noteKeys(page);
  // No dialog of the app's has a text field yet: one of each kind.
  await page.evaluate(() => {
    for (const type of ["text", "search", "checkbox", "radio"]) {
      const input = document.createElement("input");
      input.type = type;
      input.id = `field-${type}`;
      if (type === "text" || type === "search") input.value = "abc";
      document.body.append(input);
    }
    const area = document.createElement("textarea");
    area.id = "field-textarea";
    area.value = "abc";
    document.body.append(area);
    // And one in a shadow root, as the editor is, and a find in it would
    // be: outside the root, the key's target is the root's host.
    const host = document.createElement("div");
    document.body.append(host);
    const input = document.createElement("input");
    input.id = "field-shadow";
    input.value = "abc";
    host.attachShadow({ mode: "open" }).append(input);
  });
  for (const id of ["field-text", "field-search", "field-textarea", "field-shadow"]) {
    await page.locator(`#${id}`).focus();
    await page.keyboard.press("End");
    expect(await press(page, ["Backspace"]), id).toEqual(each(["Backspace"], false));
    await expect(page.locator(`#${id}`)).toHaveValue("ab");
  }
  for (const id of ["field-checkbox", "field-radio"]) {
    await page.locator(`#${id}`).focus();
    expect(await press(page, ["Backspace"]), id).toEqual(each(["Backspace"], true));
  }
});

test("reload, print and the developer tools are stopped before anything in the page hears them, so a listener that stops a key on its way can't let them through", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  // A button whose own listener stops every key there, noting whether it
  // was already prevented when it heard it.
  await page.evaluate(() => {
    const heard: boolean[] = [];
    (window as unknown as { heard: boolean[] }).heard = heard;
    const button = document.createElement("button");
    button.id = "stops-keys";
    button.textContent = "Stops keys";
    button.addEventListener("keydown", (e) => {
      if (!["Control", "Shift", "Alt", "Meta"].includes(e.key)) heard.push(e.defaultPrevented);
      e.stopPropagation();
    });
    document.body.append(button);
  });
  await page.locator("#stops-keys").focus();
  const keys = ["F5", "Control+r", "Control+Shift+R", "Control+Shift+P", "F12", "Control+Shift+I"];
  for (const key of keys) await page.keyboard.press(key);
  expect(await page.evaluate(() => (window as unknown as { heard: boolean[] }).heard)).toEqual(
    keys.map(() => true),
  );
});

test.describe("on a modelled macOS", () => {
  test("Cmd takes Ctrl's place, and Ctrl with a letter and Alt with an arrow are the system's own keys", async ({
    page,
  }) => {
    errors = await start(page, { init: onMac });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    await noteKeys(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Backspace first, on nothing: Cmd+F then opens the app's own find,
    // whose field takes the focus, and Backspace deletes there.
    const prevented = [
      "Backspace",
      "Meta+r",
      "Meta+Shift+R",
      "Meta+Shift+P",
      "Meta+f",
      "Meta+g",
      "Meta+Shift+I",
      "F5",
      "F12",
    ];
    expect(await press(page, prevented)).toEqual(each(prevented, true));
    const left = ["Control+r", "Control+f", "Control+p", "Alt+ArrowLeft", "Alt+ArrowRight"];
    expect(await press(page, left)).toEqual(each(left, false));
  });
});

test("WebView2's zoom stays off: no window turns Tauri's zoom keys on, so Ctrl+wheel can't zoom the page", async () => {
  // wry sets WebView2's IsZoomControlEnabled, which covers Ctrl+wheel and
  // the zoom keys, to the window's `zoomHotkeysEnabled`, false unless set.
  const config = JSON.parse(
    await readFile(join(resolve(import.meta.dirname, ".."), "src-tauri", "tauri.conf.json"), "utf8"),
  ) as { app: { windows: { zoomHotkeysEnabled?: boolean }[] } };
  expect(config.app.windows.length).toBeGreaterThan(0);
  for (const window of config.app.windows) expect(window.zoomHotkeysEnabled ?? false).toBe(false);
});
