import { expect, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  answer,
  B,
  expectTabs,
  label,
  lines,
  marker,
  openTab,
  prompt,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import { expectTold, FIVE, startWithFive, told } from "./tabBar.ts";
import { expectSaved } from "./saved.ts";

// The app's keyboard shortcuts for tabs (src/shortcuts.ts), and the table
// of shortcuts the app follows as a whole, in the App on the model of the
// Rust commands (e2e/rust.ts). Each is Ctrl with its key, and on macOS Cmd
// instead, never either, which the last tests check on a modelled macOS:
// the page is told it is on a Mac before any of its code runs, as
// CodeMirror and the app each ask once. Playwright's browsers say Linux
// otherwise.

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

/** The active tab's text has the focus, and no tab has unsaved changes. */
async function expectUntouched(page: Page) {
  expect((await activeTab(page)).focused).toBe(true);
  expect(
    await page.locator(".tab-modified").count(),
    "no shortcut typed anything",
  ).toBe(0);
}

test("Ctrl+Tab and Ctrl+PageDown go to the next tab, Ctrl+Shift+Tab and Ctrl+PageUp to the previous one, round the ends", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await lines(page).first().click();

  // From the last tab round to the first, and back.
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
  await expect(lines(page)).toHaveText(["Original A", ""]);
  await expectUntouched(page);
  await page.keyboard.press("Control+Shift+Tab");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expectUntouched(page);
  await page.keyboard.press("Control+PageDown");
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
  await expectUntouched(page);
  await page.keyboard.press("Control+PageUp");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expectUntouched(page);

  // Along the middle.
  await page.keyboard.press("Control+Shift+Tab");
  await page.keyboard.press("Control+PageUp");
  await expectTabs(page, ["A.md", "B.md", "[C.md]", "D.md", "E.md"]);
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]", "E.md"]);
  await page.keyboard.press("Control+PageDown");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expect(label(page)).toHaveAttribute("title", "/fake/E.md");
  await expectUntouched(page);
  // Rust hears of each, and titles the window.
  await expectTold(page, [1, 2, 3, 4, 5], 5);
  expect((await rust(page)).title).toBe("E.md — AnotherMD");

  // Held down, it keeps going. From a tab in the bar, too.
  await tab(page, "E.md").focus();
  await page.keyboard.down("Control");
  await page.keyboard.down("Tab");
  await page.keyboard.down("Tab");
  await page.keyboard.down("Tab");
  await page.keyboard.up("Tab");
  await page.keyboard.up("Control");
  await expectTabs(page, ["A.md", "B.md", "[C.md]", "D.md", "E.md"]);
  await expectUntouched(page);

  // With one tab, each stays on it.
  for (const name of ["A.md", "B.md", "D.md", "E.md"])
    await page.getByRole("button", { name: `Close ${name}`, exact: true }).click();
  await expectTabs(page, ["[C.md]"]);
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+PageUp");
  await expectTabs(page, ["[C.md]"]);
  await expectUntouched(page);
});

test("Ctrl+1 to Ctrl+8 go to that tab, and Ctrl+9 to the last one", async ({
  page,
}) => {
  const names = Array.from({ length: 10 }, (_, i) => `n${i + 1}.md`);
  errors = await start(page, {
    files: Object.fromEntries(names.map((name) => [`/fake/${name}`, name])),
  });
  for (const name of names) await openTab(page, `/fake/${name}`);

  for (const number of [1, 2, 3, 4, 5, 6, 7, 8]) {
    await page.keyboard.press(`Control+${number}`);
    await expect(label(page)).toHaveAttribute("title", `/fake/n${number}.md`);
    await expect(tab(page, `n${number}.md`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectUntouched(page);
  }
  // The last, which is the tenth here, not the ninth.
  await page.keyboard.press("Control+9");
  await expect(label(page)).toHaveAttribute("title", "/fake/n10.md");
  await expectUntouched(page);
  await expect(lines(page)).toHaveText(["n10.md"]);

  // With fewer tabs than the number, nothing changes; Ctrl+9 is still the
  // last. And Ctrl+0 is nothing.
  for (const name of names.slice(3))
    await page.getByRole("button", { name: `Close ${name}`, exact: true }).click();
  await expectTabs(page, ["n1.md", "n2.md", "[n3.md]"]);
  await page.keyboard.press("Control+1");
  await expectTabs(page, ["[n1.md]", "n2.md", "n3.md"]);
  await page.keyboard.press("Control+4");
  await page.keyboard.press("Control+8");
  await page.keyboard.press("Control+0");
  await expectTabs(page, ["[n1.md]", "n2.md", "n3.md"]);
  await page.keyboard.press("Control+9");
  await expectTabs(page, ["n1.md", "n2.md", "[n3.md]"]);
  await expectUntouched(page);
});

test("Ctrl+Shift+PageDown and Ctrl+Shift+PageUp move the active tab right and left, as far as the ends, and Rust hears each order", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await page.keyboard.press("Control+2");
  await lines(page).first().click();
  const sets = (await rust(page)).tabsSet.length;

  await page.keyboard.press("Control+Shift+PageDown");
  await expectTabs(page, ["A.md", "C.md", "[B.md]", "D.md", "E.md"]);
  await page.keyboard.press("Control+Shift+PageDown");
  await page.keyboard.press("Control+Shift+PageDown");
  await expectTabs(page, ["A.md", "C.md", "D.md", "E.md", "[B.md]"]);
  // At the end, it stays.
  await page.keyboard.press("Control+Shift+PageDown");
  await settle(page);
  await expectTabs(page, ["A.md", "C.md", "D.md", "E.md", "[B.md]"]);
  await expectTold(page, [1, 3, 4, 5, 2], 2);
  expect((await told(page)).session).toEqual(
    ["A", "C", "D", "E", "B"].map((name) => `/fake/${name}.md`),
  );

  // Held down, back along to the other end, and no further.
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 6; i++) await page.keyboard.down("PageUp");
  await page.keyboard.up("PageUp");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await expectTabs(page, ["[B.md]", "A.md", "C.md", "D.md", "E.md"]);
  await expectTold(page, [2, 1, 3, 4, 5], 2);

  const model = await rust(page);
  // One call per move that moved, every tab in each, the same one active.
  expect(model.tabsSet.slice(sets).map(({ ids }) => ids)).toEqual([
    [1, 3, 2, 4, 5],
    [1, 3, 4, 2, 5],
    [1, 3, 4, 5, 2],
    [1, 3, 4, 2, 5],
    [1, 3, 2, 4, 5],
    [1, 2, 3, 4, 5],
    [2, 1, 3, 4, 5],
  ]);
  expect(model.tabsSet.every(({ result }) => result === "ok")).toBe(true);
  expect(model.title).toBe("B.md — AnotherMD");
  await expect(lines(page)).toHaveText(["Original B", ""]);
  await expectUntouched(page);
});

test("Ctrl+W closes the active tab: at once if it is saved, and asking first, Save, Don't Save or Cancel, if it isn't", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await lines(page).first().click();

  // Saved: gone, and the tab to its left is shown, with the focus.
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]"]);
  await waitForCount(page, "closes", 1);
  expect((await rust(page)).questions).toEqual([]);
  expect((await activeTab(page)).focused).toBe(true);

  // Unsaved: it asks. Cancel keeps the tab, its text and its marker.
  await typeAtEnd(page, " edited");
  await answer(page, "cancel");
  await page.keyboard.press("Control+w");
  expect(await waitForQuestions(page, 1)).toEqual(["D.md"]);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md •]"]);
  await expect(lines(page)).toHaveText(["Original D edited", ""]);
  expect((await rust(page)).closes).toHaveLength(1);

  // Save: written to its own file, then closed.
  await answer(page, "save");
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
  await waitForCount(page, "closes", 2);
  let model = await rust(page);
  expect(model.questions).toEqual(["D.md", "D.md"]);
  expect(model.writes).toEqual([
    {
      cmd: "save_file",
      openId: 4,
      contents: "Original D edited\n",
      overwrite: false,
      result: "/fake/D.md",
    },
  ]);
  expect(model.files).toEqual({ ...FIVE, "/fake/D.md": "Original D edited\n" });

  // Don't Save: closed, and nothing written.
  await typeAtEnd(page, " dropped");
  await answer(page, "discard");
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await waitForCount(page, "closes", 3);
  model = await rust(page);
  expect(model.writes).toHaveLength(1);
  expect(model.files["/fake/C.md"]).toBe("Original C\n");

  // Held down, it closes one tab, not one after another.
  await page.keyboard.down("Control");
  await page.keyboard.down("w");
  await page.keyboard.down("w");
  await page.keyboard.down("w");
  await page.keyboard.up("w");
  await page.keyboard.up("Control");
  await expectTabs(page, ["[A.md]"]);
  await settle(page);
  await expectTabs(page, ["[A.md]"]);

  // The last tab closes too, and with none open it does nothing.
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await waitForCount(page, "closes", 5);
  await page.keyboard.press("Control+w");
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Control+Shift+PageDown");
  await settle(page);
  model = await rust(page);
  expect(model.closes).toHaveLength(5);
  expect(model.documents).toEqual([]);
  expect(model.questions).toHaveLength(3);
});

test("while a question is up, the tab shortcuts do nothing", async ({ page }) => {
  errors = await startWithFive(page);
  // Save finds the file changed on disk, and asks.
  await typeAtEnd(page, " edited");
  await page.evaluate(() => (window.rustModel.files["/fake/E.md"] = "Other\n"));
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toContainText("has changed on disk");
  const sets = (await rust(page)).tabsSet.length;

  for (const keys of [
    "Control+w",
    "Control+Tab",
    "Control+PageUp",
    "Control+1",
    "Control+Shift+PageUp",
  ])
    await page.keyboard.press(keys);
  await settle(page);
  await expect(prompt(page)).toContainText("has changed on disk");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
  let model = await rust(page);
  expect(model.tabsSet).toHaveLength(sets);
  expect(model.questions).toEqual([]);
  expect(model.closes).toEqual([]);

  // Answered, they work again, and nothing was queued up meanwhile.
  await prompt(page).getByRole("button", { name: "Cancel" }).click();
  await expect(prompt(page)).toBeHidden();
  await settle(page);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
  await page.keyboard.press("Control+1");
  await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md •"]);
  model = await rust(page);
  expect(model.files["/fake/E.md"]).toBe("Other\n");
});

test("each shortcut is Ctrl alone: with Cmd, or with Alt, the keys do nothing, and the formatting keys are the editor's, no shortcut of the app's", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await page.keyboard.press("Control+3");
  await lines(page).first().click();
  await page.evaluate(() => window.rustModel.openPicks.push("/fake/A.md"));
  const before = await rust(page);

  for (const keys of [
    // Cmd is another platform's.
    "Meta+o",
    "Meta+n",
    "Meta+s",
    "Meta+w",
    "Meta+1",
    "Meta+PageDown",
    "Meta+Shift+PageDown",
    "Control+Meta+w",
    "Control+Meta+1",
    // Alt makes none.
    "Control+Alt+w",
    "Control+Alt+o",
  ])
    await page.keyboard.press(keys);
  // The formatting keys are the editor's (src/editor/format.ts,
  // and e2e/formatKeys.spec.ts for what they do there): with the focus
  // outside it, on a tab, the app does nothing with them.
  await tab(page, "C.md").focus();
  for (const keys of [
    // Headings and normal text.
    "Control+Alt+1",
    "Control+Alt+0",
    // Bold, italic, link and strikethrough.
    "Control+b",
    "Control+i",
    "Control+k",
    "Control+Shift+X",
    // The lists, which are the keys Ctrl+7 to Ctrl+9 go to a tab by.
    "Control+Shift+7",
    "Control+Shift+8",
    "Control+Shift+9",
  ])
    await page.keyboard.press(keys);
  await settle(page);

  await expectTabs(page, ["A.md", "B.md", "[C.md]", "D.md", "E.md"]);
  await expect(lines(page)).toHaveText(["Original C", ""]);
  const after = await rust(page);
  expect(after.tabsSet).toEqual(before.tabsSet);
  expect(after.documents).toEqual(before.documents);
  expect(after.closes).toEqual([]);
  expect(after.writes).toEqual([]);
  // The open dialog was never asked for: its pick is still waiting.
  expect(after.openPicks).toEqual(["/fake/A.md"]);
});

// CodeMirror's own history keys differ by platform, and have Ctrl+Shift+Z
// only on Linux, which Playwright's browsers say they are on: so on a
// modelled Windows as well, the app's main platform.
for (const [where, init] of [
  ["", undefined],
  [" on a modelled Windows", onWindows],
] as const)
  test(`redo is Ctrl+Y and Ctrl+Shift+Z, after undo's Ctrl+Z${where}`, async ({
    page,
  }) => {
    errors = await start(page, { init });
    await openTab(page, A);
    await typeAtEnd(page, " edited");
    await expect(marker(page)).toBeVisible();

    for (const redo of ["Control+y", "Control+Shift+z"]) {
      await page.keyboard.press("Control+z");
      await expect(lines(page)).toHaveText(["Original A", ""]);
      await expect(marker(page)).toBeHidden();
      await page.keyboard.press(redo);
      await expect(lines(page)).toHaveText(["Original A edited", ""]);
      await expect(marker(page)).toBeVisible();
    }
    expect((await activeTab(page)).doc).toBe("Original A edited\n");
  });

test.describe("on a modelled macOS", () => {
  test("Ctrl+O splits the line, as CodeMirror has it there, and opens nothing; Cmd+O opens, and cancelling its dialog changes nothing", async ({
    page,
  }) => {
    errors = await start(page, { init: onMac });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    await lines(page).first().click();
    await page.keyboard.press("End");

    // Ctrl+O: CodeMirror's split-line, and no open dialog, whose pick is
    // still waiting.
    await page.evaluate((path) => window.rustModel.openPicks.push(path), B);
    await page.keyboard.press("Control+o");
    await expect(lines(page)).toHaveText(["Original A", "", ""]);
    await settle(page);
    expect((await rust(page)).openPicks).toEqual([B]);
    await expectTabs(page, ["[A.md •]"]);
    // The caret stayed where it was, before the new line.
    expect(await activeTab(page)).toMatchObject({
      doc: "Original A\n\n",
      head: 10,
    });
    await page.keyboard.press("Meta+z");
    await expect(lines(page)).toHaveText(["Original A", ""]);
    await expect(marker(page)).toBeHidden();

    // Cmd+O with the dialog cancelled: the editor is as it was, and Cmd+S
    // saves what was opened, with no line added.
    await page.evaluate(() => (window.rustModel.openPicks.length = 0));
    await page.keyboard.press("Meta+o");
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page)).toHaveText(["Original A", ""]);
    await page.keyboard.press("Meta+s");
    await expectSaved(status(page), 11);
    const model = await rust(page);
    expect(model.writes).toEqual([
      {
        cmd: "save_file",
        openId: 1,
        contents: "Original A\n",
        overwrite: false,
        result: A,
      },
    ]);
    expect(model.files[A]).toBe("Original A\n");
  });

  test("Ctrl+N moves down a line, as CodeMirror has it there, and starts no document; Cmd+N does", async ({
    page,
  }) => {
    errors = await start(page, {
      files: { [A]: "First\nSecond\nThird\n" },
      init: onMac,
    });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    await lines(page).first().click();
    await page.keyboard.press("Home");
    expect((await activeTab(page)).head).toBe(0);

    await page.keyboard.press("Control+n");
    await settle(page);
    // On the second line, and no new tab.
    expect(await activeTab(page)).toMatchObject({
      doc: "First\nSecond\nThird\n",
      head: 6,
    });
    await expectTabs(page, ["[A.md]"]);
    expect((await rust(page)).documents).toHaveLength(1);

    await page.keyboard.press("Meta+n");
    await expectTabs(page, ["A.md", "[Untitled]"]);
    expect((await rust(page)).documents).toHaveLength(2);
  });

  test("the tab shortcuts are Cmd with their keys, and Ctrl with them does nothing, but Ctrl+Tab stays Ctrl", async ({
    page,
  }) => {
    errors = await start(page, { files: FIVE, init: onMac });
    for (const path of Object.keys(FIVE)) {
      await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
      await page.keyboard.press("Meta+o");
      await expect(label(page)).toHaveAttribute("title", path);
    }
    await lines(page).first().click();

    // Ctrl with the keys: no shortcut of the app's.
    for (const keys of [
      "Control+w",
      "Control+1",
      "Control+9",
      "Control+PageUp",
      "Control+Shift+PageUp",
      "Control+s",
      "Meta+Tab",
      "Meta+Shift+Tab",
    ])
      await page.keyboard.press(keys);
    await settle(page);
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
    let model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.writes).toEqual([]);

    // Cmd with them.
    await page.keyboard.press("Meta+1");
    await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
    await page.keyboard.press("Meta+9");
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
    await page.keyboard.press("Meta+PageUp");
    await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]", "E.md"]);
    await page.keyboard.press("Meta+PageDown");
    await page.keyboard.press("Meta+PageDown");
    await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
    await page.keyboard.press("Meta+Shift+PageDown");
    await expectTabs(page, ["B.md", "[A.md]", "C.md", "D.md", "E.md"]);
    await page.keyboard.press("Meta+Shift+PageUp");
    await expectTabs(page, ["[A.md]", "B.md", "C.md", "D.md", "E.md"]);
    // Ctrl+Tab, where Cmd+Tab is the OS's.
    await page.keyboard.press("Control+Tab");
    await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
    await page.keyboard.press("Control+Shift+Tab");
    await page.keyboard.press("Control+Shift+Tab");
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);

    // Cmd+W closes, asking about unsaved changes first.
    await typeAtEnd(page, " edited");
    await answer(page, "cancel");
    await page.keyboard.press("Meta+w");
    expect(await waitForQuestions(page, 1)).toEqual(["E.md"]);
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
    await savePick(page, "/fake/Copy.md");
    await page.keyboard.press("Meta+Shift+s");
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[Copy.md]"]);
    await page.keyboard.press("Meta+w");
    await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]"]);
    model = await rust(page);
    expect(model.files["/fake/Copy.md"]).toBe("Original E edited\n");
    expect(model.files["/fake/E.md"]).toBe("Original E\n");

    // Reopening the closed tab is Cmd+Shift+T, and not Ctrl+Shift+T.
    await page.keyboard.press("Control+Shift+T");
    await settle(page);
    await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]"]);
    expect((await rust(page)).reopens).toEqual([]);
    await page.keyboard.press("Meta+Shift+T");
    await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[Copy.md]"]);
    expect((await rust(page)).reopens).toEqual(["/fake/Copy.md"]);
  });

  test("redo is Cmd+Y and Cmd+Shift+Z there", async ({ page }) => {
    errors = await start(page, { init: onMac });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    await typeAtEnd(page, " edited");

    for (const redo of ["Meta+y", "Meta+Shift+z"]) {
      await page.keyboard.press("Meta+z");
      await expect(lines(page)).toHaveText(["Original A", ""]);
      await page.keyboard.press(redo);
      await expect(lines(page)).toHaveText(["Original A edited", ""]);
    }
  });
});
