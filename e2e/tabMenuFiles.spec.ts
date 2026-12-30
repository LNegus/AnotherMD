import { expect, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  B,
  closeButton,
  expectTabs,
  label,
  lines,
  newTab,
  openTab,
  start,
  status,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import { clipboardModel, clipboardReads, clipboardWrites } from "./clipboardModel.ts";
import { findField } from "./find.ts";
import { check, expectMarker, outside } from "./outsideTabs.ts";
import { NOT_SHOWN, rust } from "./rust.ts";
import { focusedItem, menuEntries, openTabMenu, pick, tabMenu, tabMenuItem } from "./tabMenu.ts";

// The tab menu's file items (src/TabMenu.tsx): Copy path and Copy file
// name, which write the tab's path, as its tooltip shows it, or its file's
// name to the clipboard (src/clipboard.ts), and Reveal in File Explorer,
// which asks Rust, by the tab's document id, to show its file in its
// folder (src-tauri/src/reveal.rs), on Windows only. Each on a tab that
// isn't the active one, from the pointer and the keys; greyed out for an
// untitled tab; on a tab whose file has gone; what the status line says
// when the webview or Rust refuses; and the orders their answers can come
// in. The clipboard is the model's (e2e/clipboardModel.ts), but for the
// last test, which copies to the real one and pastes it back.
// e2e/clipboardRead.spec.ts checks that nothing else writes through the
// clipboard's writer.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A path with spaces, a comma and letters beyond ASCII, in a folder of its own. */
const ODD = "/fake/Ünïcode notes, 2026/Résumé, draft 2 – ç.md";
/** Its file's name, which its tab shows. */
const ODD_NAME = "Résumé, draft 2 – ç.md";

const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [ODD]: "Original odd\n",
};

/** Before the page's code runs: this is Windows. */
const onWindows = () => Object.defineProperty(navigator, "platform", { get: () => "Win32" });

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** The menu's entries on Windows, for a file's tab with nothing unsaved, not the last. */
const ON_WINDOWS = [
  "Close",
  "Close others",
  "Close to the right",
  "Close saved",
  "Close all",
  "|",
  "Copy path",
  "Copy file name",
  "Reveal in File Explorer",
  "|",
  "Revert to saved*",
  "Reopen closed tab",
];

/**
 * Start with `FILES`, ODD's tab then A's, A active, with the clipboard's
 * model. On a Mac (`mac`), Open's key is Cmd+O.
 */
async function startOnA(page: Page, init: (() => void)[] = [], mac = false) {
  errors = await start(page, { files: FILES, init: [clipboardModel, ...init] });
  for (const path of [ODD, A]) {
    await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
    await page.keyboard.press(mac ? "Meta+o" : "Control+o");
    await expect(label(page)).toHaveAttribute("title", path);
  }
  await expectTabs(page, [ODD_NAME, "[A.md]"]);
}

/** The Rust document id of the tab whose file is `path`. */
const idOf = async (page: Page, path: string) =>
  (await rust(page)).documents.find((doc) => doc.path === path)!.id;

/** Each `reveal_document` Rust was sent: its arguments, and what it did. */
const reveals = async (page: Page) => (await rust(page)).reveals;

/** Move the menu's focus down to `item`, from the keys. */
async function downTo(page: Page, item: string) {
  for (let i = 0; i < 12 && (await focusedItem(page)) !== item; i++)
    await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe(item);
}

test("Copy path and Copy file name, on a tab that isn't the active one, put its path as its tooltip shows it, and its file's name, on the clipboard, and change nothing else", async ({
  page,
}) => {
  await startOnA(page);
  await typeAtEnd(page, "!");
  const before = await activeTab(page);
  expect(before.focused).toBe(true);
  await expect(tab(page, ODD_NAME)).toHaveAttribute("title", ODD);

  await openTabMenu(page, ODD_NAME);
  // Not Windows: no Reveal in File Explorer.
  expect(await menuEntries(page)).toEqual(ON_WINDOWS.filter((entry) => !entry.startsWith("Reveal")));
  await tabMenuItem(page, "Copy path").click();
  await expect(tabMenu(page)).toHaveCount(0);
  await expect.poll(() => clipboardWrites(page)).toEqual([ODD]);
  await pick(page, ODD_NAME, "Copy file name");
  await expect.poll(() => clipboardWrites(page)).toEqual([ODD, ODD_NAME]);

  // Nothing said, shown or changed, and the text has the focus again, as
  // it was.
  await expect(status(page)).toHaveText("");
  await expectTabs(page, [ODD_NAME, "[A.md •]"]);
  expect(await activeTab(page)).toEqual(before);
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  expect(await clipboardReads(page)).toEqual([]);
  expect(await reveals(page)).toEqual([]);

  // From the keys, with the focus on the tab, which it goes back to.
  await tab(page, ODD_NAME).focus();
  await page.keyboard.press("Shift+F10");
  await expect(tabMenu(page)).toHaveAttribute("aria-label", `Tab: ${ODD_NAME}`);
  await downTo(page, "Copy file name");
  await page.keyboard.press("Enter");
  await expect(tabMenu(page)).toHaveCount(0);
  await expect(tab(page, ODD_NAME)).toBeFocused();
  await page.keyboard.press("ContextMenu");
  await downTo(page, "Copy path");
  await page.keyboard.press("Space");
  await expect(tabMenu(page)).toHaveCount(0);
  await expect
    .poll(() => clipboardWrites(page))
    .toEqual([ODD, ODD_NAME, ODD_NAME, ODD]);
  await expect(status(page)).toHaveText("");
  await expectTabs(page, [ODD_NAME, "[A.md •]"]);
});

test("on Windows, Reveal in File Explorer asks Rust to show that tab's document, by its id and nothing else, and says nothing when it does", async ({
  page,
}) => {
  await startOnA(page, [onWindows]);
  await typeAtEnd(page, "!");
  const before = await activeTab(page);
  await openTabMenu(page, ODD_NAME);
  expect(await menuEntries(page)).toEqual(ON_WINDOWS);
  await tabMenuItem(page, "Reveal in File Explorer").click();
  await expect(tabMenu(page)).toHaveCount(0);
  const odd = await idOf(page, ODD);
  await expect.poll(() => reveals(page)).toEqual([{ args: { openId: odd }, result: ODD }]);
  await expect(status(page)).toHaveText("");
  await expectTabs(page, [ODD_NAME, "[A.md •]"]);
  expect(await activeTab(page)).toEqual(before);

  // From the keys, on the active tab.
  await tab(page, "A.md").focus();
  await page.keyboard.press("Shift+F10");
  await downTo(page, "Reveal in File Explorer");
  await page.keyboard.press("Enter");
  await expect(tab(page, "A.md")).toBeFocused();
  const a = await idOf(page, A);
  await expect
    .poll(() => reveals(page))
    .toEqual([
      { args: { openId: odd }, result: ODD },
      { args: { openId: a }, result: A },
    ]);
  await expect(status(page)).toHaveText("");
  // No clipboard, and nothing else of Rust's but the show.
  expect(await clipboardWrites(page)).toEqual([]);
  expect((await rust(page)).closes).toEqual([]);
});

for (const [system, init] of [
  ["Linux", []],
  ["macOS", [onMac]],
] as const)
  test(`on ${system}, where the platform isn't Windows, Reveal in File Explorer isn't in the menu at all`, async ({
    page,
  }) => {
    await startOnA(page, [...init], system === "macOS");
    await openTabMenu(page, ODD_NAME);
    expect(await menuEntries(page)).toEqual(
      ON_WINDOWS.filter((entry) => entry !== "Reveal in File Explorer"),
    );
    await expect(page.getByText("Reveal in File Explorer")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(tabMenu(page)).toHaveCount(0);
  });

test("for an untitled tab, Copy path, Copy file name and Reveal in File Explorer are greyed out, and the keys and the pointer do nothing with them", async ({
  page,
}) => {
  await startOnA(page, [onWindows]);
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await tab(page, "A.md").click();
  await openTabMenu(page, "Untitled");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right*",
    "Close saved",
    "Close all",
    "|",
    "Copy path*",
    "Copy file name*",
    "Reveal in File Explorer*",
    "|",
    "Revert to saved*",
    "Reopen closed tab",
  ]);
  for (const item of ["Copy path", "Copy file name", "Reveal in File Explorer"]) {
    await tabMenuItem(page, item).click({ force: true });
    await expect(tabMenu(page)).toBeVisible();
  }
  // The keys go past them, as past Revert to saved.
  await page.keyboard.press("Home");
  await downTo(page, "Close all");
  await page.keyboard.press("ArrowDown");
  expect(await focusedItem(page)).toBe("Reopen closed tab");
  await page.keyboard.press("Escape");
  await expect(tabMenu(page)).toHaveCount(0);
  await page.waitForTimeout(100);
  expect(await clipboardWrites(page)).toEqual([]);
  expect(await reveals(page)).toEqual([]);
  await expect(status(page)).toHaveText("");
  await expectTabs(page, [ODD_NAME, "[A.md]", "Untitled •"]);
});

test("a tab whose file has gone: Copy path still copies the path it had, and Reveal says in the status line that the file was moved or deleted", async ({
  page,
}) => {
  errors = await start(page, { files: FILES, init: [clipboardModel, onWindows] });
  await openTab(page, B);
  await openTab(page, A);
  await outside.remove(page, B);
  await check(page);
  await expectMarker(page, "B.md", "gone");
  await expectTabs(page, ["B.md •", "[A.md]"]);

  await openTabMenu(page, "B.md");
  expect(await menuEntries(page)).toEqual([
    "Close",
    "Close others",
    "Close to the right",
    // Every tab with unsaved changes but A.
    "Close saved",
    "Close all",
    "|",
    "Copy path",
    "Copy file name",
    "Reveal in File Explorer",
    "|",
    "Revert to saved",
    "Reopen closed tab",
  ]);
  await tabMenuItem(page, "Copy path").click();
  await expect.poll(() => clipboardWrites(page)).toEqual([B]);
  await pick(page, "B.md", "Copy file name");
  await expect.poll(() => clipboardWrites(page)).toEqual([B, "B.md"]);

  await pick(page, "B.md", "Reveal in File Explorer");
  await expect(status(page)).toHaveText(
    `Couldn't show B.md in File Explorer: ${B} was moved or deleted`,
  );
  const b = await idOf(page, B);
  expect(await reveals(page)).toEqual([
    { args: { openId: b }, result: `${B} was moved or deleted` },
  ]);
  // Nothing else changed: the tabs, the active one, the files.
  await expectTabs(page, ["B.md •", "[A.md]"]);
  const model = await rust(page);
  expect(model.files[B]).toBeUndefined();
  expect(model.files[A]).toBe("Original A\n");
  expect(model.closes).toEqual([]);
});

test("a copy the webview refuses says in the status line that the path or the name couldn't be copied, and changes nothing else", async ({
  page,
}) => {
  await startOnA(page);
  await typeAtEnd(page, "!");
  const before = await activeTab(page);
  await page.evaluate(() => (window.clipboardModel.refuseWrite = "Write permission denied."));
  await pick(page, ODD_NAME, "Copy path");
  await expect(status(page)).toHaveText(
    new RegExp(`^Couldn't copy the path of ${ODD_NAME}: NotAllowedError: Write permission denied\\.$`),
  );
  await page.evaluate(() => (window.clipboardModel.refuseWrite = "Not now."));
  await pick(page, ODD_NAME, "Copy file name");
  await expect(status(page)).toHaveText(
    new RegExp(`^Couldn't copy the file name of ${ODD_NAME}: NotAllowedError: Not now\\.$`),
  );
  // What a read gives is as it was: nothing was written.
  expect(await page.evaluate(() => window.clipboardModel.text)).toBe("");
  await expectTabs(page, [ODD_NAME, "[A.md •]"]);
  expect(await activeTab(page)).toEqual(before);
  // The next copy works, and says nothing more.
  await pick(page, ODD_NAME, "Copy path");
  await expect.poll(() => page.evaluate(() => window.clipboardModel.text)).toBe(ODD);
  expect(await clipboardWrites(page)).toEqual([ODD, ODD_NAME, ODD]);
});

test("the answers coming late: a copy or a Reveal refused after another tab is shown says so there, one that works says nothing, and text typed meanwhile stays", async ({
  page,
}) => {
  await startOnA(page, [onWindows]);
  await openTab(page, B);
  await tab(page, "A.md").click();

  // A copy whose answer waits while B is shown and typed in, then is
  // refused: said in B's status line, which is the one shown.
  await page.evaluate(() => {
    window.clipboardModel.holdWrites = true;
    window.clipboardModel.refuseWrite = "Too late.";
  });
  await pick(page, ODD_NAME, "Copy path");
  await expect.poll(() => page.evaluate(() => window.clipboardModel.writesWaiting)).toBe(1);
  await tab(page, "B.md").click();
  await typeAtEnd(page, "!");
  await page.evaluate(() => window.clipboardModel.releaseWrite());
  await expect(status(page)).toHaveText(/^Couldn't copy the path of .*: NotAllowedError: Too late\.$/);
  await expect(lines(page).first()).toHaveText("Original B!");

  // One that waits and works: nothing said, in any tab.
  await tab(page, "A.md").click();
  await expect(status(page)).toHaveText("");
  await pick(page, ODD_NAME, "Copy file name");
  await expect.poll(() => page.evaluate(() => window.clipboardModel.writesWaiting)).toBe(1);
  await typeAtEnd(page, "?");
  await page.evaluate(() => window.clipboardModel.releaseWrite());
  await expect.poll(() => page.evaluate(() => window.clipboardModel.text)).toBe(ODD_NAME);
  await expect(status(page)).toHaveText("");
  await expect(lines(page).first()).toHaveText("Original A?");

  // A Reveal whose reply Rust holds while B is shown: the show is made,
  // and nothing is said.
  await page.evaluate(() => (window.rustModel.hold = "reveal_document"));
  await pick(page, ODD_NAME, "Reveal in File Explorer");
  await expect.poll(async () => (await reveals(page)).length).toBe(1);
  await tab(page, "B.md").click();
  await page.evaluate(() => window.rustModel.release());
  await page.waitForTimeout(100);
  await expect(status(page)).toHaveText(/^Couldn't copy the path/);
  await tab(page, "A.md").click();
  await expect(status(page)).toHaveText("");

  // A Reveal still on its way to Rust when its tab is closed: Rust finds
  // no such document, shows nothing, and the tab shown says so.
  await page.evaluate(() => (window.rustModel.defer = "reveal_document"));
  await pick(page, ODD_NAME, "Reveal in File Explorer");
  await closeButton(page, ODD_NAME).click();
  await expectTabs(page, ["[A.md •]", "B.md •"]);
  await page.evaluate(() => window.rustModel.resume());
  await expect(status(page)).toHaveText(
    `Couldn't show ${ODD_NAME} in File Explorer: ${NOT_SHOWN}`,
  );
  const shown = await reveals(page);
  expect(shown.map(({ result }) => result)).toEqual([ODD, NOT_SHOWN]);

  // A Reveal of a file deleted while its call was on its way.
  await page.evaluate(() => (window.rustModel.defer = "reveal_document"));
  await pick(page, "B.md", "Reveal in File Explorer");
  await outside.remove(page, B);
  await page.evaluate(() => window.rustModel.resume());
  await expect(status(page)).toHaveText(
    `Couldn't show B.md in File Explorer: ${B} was moved or deleted`,
  );
  // Every text typed is where it was typed.
  await expect(lines(page).first()).toHaveText("Original A?");
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("Original B!");
});

test("a Reveal that Rust never answers holds nothing up: its tab closes, and so does the window", async ({
  page,
}) => {
  await startOnA(page, [onWindows]);
  await typeAtEnd(page, "!");
  await page.evaluate(() => (window.rustModel.hold = "reveal_document"));
  await pick(page, ODD_NAME, "Reveal in File Explorer");
  await expect.poll(async () => (await reveals(page)).length).toBe(1);
  await closeButton(page, ODD_NAME).click();
  await expectTabs(page, ["[A.md •]"]);
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  // The window's close keeps A's unsaved text, as ever, and closes.
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
  await expect.poll(() => page.evaluate(() => window.rustModel.closed)).toBe(true);
  expect(await page.evaluate(() => window.rustModel.asked)).toEqual([]);
  const kept = await page.evaluate(
    (path) => window.rustModel.kept.find((copy) => copy.path === path)?.text ?? null,
    A,
  );
  expect(kept).toBe("Original A!?\n");
});

test("with the real clipboard, Copy path and Copy file name paste back exactly, and a write the browser refuses says so", async ({
  page,
  context,
  browserName,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, ODD);
  await openTab(page, A);
  if (browserName === "chromium") {
    // Playwright's headless Chromium refuses a page's clipboard writes
    // unless the test grants them: a real refusal.
    await pick(page, ODD_NAME, "Copy path");
    await expect(status(page)).toHaveText(
      new RegExp(`^Couldn't copy the path of ${ODD_NAME}: NotAllowedError: `),
    );
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  // Pasted with Ctrl+V into the find field, the browser's own paste.
  const pasted = async () => {
    await lines(page).first().click();
    await page.keyboard.press("Control+f");
    await expect(findField(page)).toBeFocused();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+v");
    const value = await findField(page).inputValue();
    await page.keyboard.press("Escape");
    return value;
  };
  await pick(page, ODD_NAME, "Copy path");
  await expect.poll(pasted).toBe(ODD);
  await pick(page, ODD_NAME, "Copy file name");
  await expect.poll(pasted).toBe(ODD_NAME);
});
