import { expect, test } from "@playwright/test";
import {
  A,
  activeTab,
  B,
  C,
  closeButton,
  emptyState,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
  openTab,
  rustTabs,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Tabs in the App: opening and switching. New and Open add a tab at the
// end, made active, and opening a file that is open already switches to
// its tab, reading nothing. Each tab keeps its own editor, so switching
// keeps its text, selection and undo history, and Save writes only the
// active tab's file. The App tells Rust the tabs and the active one
// (`set_tabs`), and the model titles the window from it as Rust does
// (src-tauri/src/document.rs, Documents::title). Tauri's IPC is replaced
// by the model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await start(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("New and Open each add a tab at the end, made active, and Rust hears of the tabs", async ({
  page,
}) => {
  await expect(emptyState(page)).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);

  await newTab(page);
  await expectTabs(page, ["[Untitled]"]);
  await openTab(page, A);
  await expectTabs(page, ["Untitled", "[A.md]"]);
  await openTab(page, B);
  await expectTabs(page, ["Untitled", "A.md", "[B.md]"]);
  await expect(emptyState(page)).toBeHidden();
  await expect(lines(page)).toHaveText(["Original B", ""]);

  // Each tab is named by its file, with its path as the tooltip.
  const tablist = page.getByRole("tablist", { name: "Open files" });
  await expect(tablist.getByRole("tab")).toHaveCount(3);
  await expect(tab(page, "A.md")).toHaveAttribute("title", A);
  await expect(tab(page, "Untitled")).toHaveAttribute("title", "Untitled");
  await expect(tab(page, "B.md")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "A.md")).toHaveAttribute("aria-selected", "false");

  const model = await rust(page);
  expect(model.tabsSet).toEqual([
    { ids: [1], active: 1, numbered: [], result: "ok" },
    { ids: [1, 2], active: 2, numbered: [], result: "ok" },
    { ids: [1, 2, 3], active: 3, numbered: [], result: "ok" },
  ]);
  expect(await rustTabs(page)).toEqual({
    open: [
      { id: 1, path: null },
      { id: 2, path: A },
      { id: 3, path: B },
    ],
    tabs: [1, 2, 3],
    active: 3,
    title: "B.md — AnotherMD",
  });
  // Opening dropped nothing: nothing was asked or closed.
  expect(model.questions).toEqual([]);
  expect(model.closes).toEqual([]);
});

test("opening a file that's already open switches to its tab without reading it again", async ({
  page,
}) => {
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();
  await openTab(page, B);
  await openTab(page, C);
  // Both changed on disk since: a read would show it. The checks for
  // outside changes are held on their way, as by a slow drive, so it is
  // the open that would have read them: a check would reload B, which has
  // no unsaved changes (e2e/outsideReload.spec.ts).
  await page.evaluate(
    ([A, B]) => {
      window.rustModel.defer = "check_files";
      window.rustModel.files[A] = "Changed A\n";
      window.rustModel.files[B] = "Changed B\n";
    },
    [A, B],
  );

  // Open: A's tab becomes active, with its text as typed, unsaved.
  await openTab(page, A);
  await expectTabs(page, ["[A.md •]", "B.md", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(marker(page)).toBeVisible();
  await expect.poll(() => rustTabs(page)).toMatchObject({
    tabs: [1, 2, 3],
    active: 1,
    title: "• A.md — AnotherMD",
  });

  // A file passed to the app while it runs (macOS) that a tab has open: the
  // same.
  expect(await page.evaluate((B) => window.rustModel.pass(B), B)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", B);
  await expectTabs(page, ["A.md •", "[B.md]", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original B");

  const model = await rust(page);
  // No document was added: Rust read nothing.
  expect(model.id).toBe(3);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: B },
    { id: 3, path: C },
  ]);
  expect(model.passedOpens.map(({ result }) => result)).toEqual(["none", B]);
  expect(model.questions).toEqual([]);
});

test("two tabs edited separately: switching keeps each one's text, selection and undo history, and each Save writes only its own file", async ({
  page,
}) => {
  await openTab(page, A);
  await typeAtEnd(page, " one");
  // A selection to keep: the last three characters typed.
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Shift+ArrowLeft");
  const a = await activeTab(page);
  expect(a).toMatchObject({
    doc: "Original A one\n",
    anchor: 14,
    head: 11,
    redo: 0,
    focused: true,
  });
  expect(a.undo).toBeGreaterThan(0);

  await openTab(page, B);
  await typeAtEnd(page, " two");
  await expect(lines(page).first()).toHaveText("Original B two");
  const b = await activeTab(page);
  expect(b).toMatchObject({ doc: "Original B two\n", anchor: 14, head: 14 });

  // Clicking A's tab shows A as it was, with the focus.
  await tab(page, "A.md").click();
  await expectTabs(page, ["[A.md •]", "B.md •"]);
  await expect(label(page)).toHaveAttribute("title", A);
  expect(await activeTab(page)).toEqual(a);
  // Typing replaces A's selection: the focus and the caret are A's.
  await page.keyboard.type("1");
  await expect(lines(page).first()).toHaveText("Original A 1");

  // Undo undoes A's own edits, back to A as opened, never B's. (How many
  // presses that takes depends on how CodeMirror groups typing by time.)
  for (let i = 0; i < 10; i += 1) {
    if ((await activeTab(page)).doc === FILES[A]) break;
    await page.keyboard.press("Control+z");
  }
  expect((await activeTab(page)).doc).toBe(FILES[A]);
  // Nothing more to undo there: A's history never had B's edits.
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(FILES[A]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(marker(page)).toBeHidden();
  await expectTabs(page, ["[A.md]", "B.md •"]);
  // Redo brings back the first of them.
  await page.keyboard.press("Control+Shift+z");
  await expect(lines(page).first()).not.toHaveText("Original A");
  await expect(marker(page)).toBeVisible();
  const redone = await activeTab(page);

  await tab(page, "B.md").click();
  expect(await activeTab(page)).toEqual(b);
  await tab(page, "A.md").click();
  expect(await activeTab(page)).toMatchObject({ doc: redone.doc });

  // Save in A writes A's text to A, and nothing else.
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  await expect(marker(page)).toBeHidden();
  await expectSaved(status(page), null);
  await expectTabs(page, ["[A.md]", "B.md •"]);

  // Save in B writes B's text to B, and nothing else.
  await tab(page, "B.md").click();
  await expect(status(page)).toHaveText("");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 2);
  await expect(marker(page)).toBeHidden();
  await expectTabs(page, ["A.md", "[B.md]"]);

  const model = await rust(page);
  expect(model.writes).toEqual([
    {
      cmd: "save_file",
      openId: 1,
      contents: redone.doc,
      overwrite: false,
      result: A,
    },
    {
      cmd: "save_file",
      openId: 2,
      contents: "Original B two\n",
      overwrite: false,
      result: B,
    },
  ]);
  expect(model.files).toEqual({
    ...FILES,
    [A]: redone.doc,
    [B]: "Original B two\n",
  });
  // Each tab's status line is its own.
  await tab(page, "A.md").click();
  await expectSaved(status(page), null);
});

test("the modelled window title follows the active tab and its marker", async ({
  page,
}) => {
  const title = async () => (await rust(page)).title;
  await openTab(page, A);
  await openTab(page, B);
  await expect.poll(title).toBe("B.md — AnotherMD");

  await typeAtEnd(page, "?");
  await expect.poll(title).toBe("• B.md — AnotherMD");
  await tab(page, "A.md").click();
  await expect.poll(title).toBe("A.md — AnotherMD");
  await expect(marker(page)).toBeHidden();
  await typeAtEnd(page, "!");
  await expect.poll(title).toBe("• A.md — AnotherMD");
  await tab(page, "B.md").click();
  await expect.poll(title).toBe("• B.md — AnotherMD");
  await expect(marker(page)).toBeVisible();

  // Saved, B's marker clears, in the title too; A's stays.
  await page.keyboard.press("Control+s");
  await expect.poll(title).toBe("B.md — AnotherMD");
  await expectTabs(page, ["A.md •", "[B.md]"]);

  // New: the untitled tab's title, then B's again.
  await newTab(page);
  await expect.poll(title).toBe("Untitled — AnotherMD");
  await tab(page, "B.md").click();
  await expect.poll(title).toBe("B.md — AnotherMD");

  // Closing B, which has nothing unsaved, shows the tab to its right.
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["A.md •", "[Untitled]"]);
  await expect.poll(title).toBe("Untitled — AnotherMD");
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(title).toBe("• A.md — AnotherMD");

  // The title never named a closed document, nor went blank in between.
  const model = await rust(page);
  expect(model.titles).not.toContain("AnotherMD");
  expect(model.tabsSet.every(({ result }) => result === "ok")).toBe(true);
  expect(model.closes).toEqual([
    { openId: 2, result: "ok" },
    { openId: 3, result: "ok" },
  ]);
});

test("switching tabs quickly ends with Rust on the last tab shown, one call at a time", async ({
  page,
}) => {
  await openTab(page, A);
  await openTab(page, B);
  await openTab(page, C);
  await waitForCount(page, "tabsSet", 3);

  // The first switch's call is on its way to Rust while three more clicks
  // land: Rust hears of the first, then only the last.
  await page.evaluate(() => (window.rustModel.defer = "set_tabs"));
  await tab(page, "A.md").click();
  await page.waitForFunction(() => window.rustModel.defer === null);
  await tab(page, "B.md").click();
  await tab(page, "C.md").click();
  await tab(page, "A.md").click();
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md", "[B.md]", "C.md"]);
  let model = await rust(page);
  expect(model.tabsSet).toHaveLength(3);

  await page.evaluate(() => window.rustModel.resume());
  await waitForCount(page, "tabsSet", 5);
  model = await rust(page);
  expect(model.tabsSet.slice(3)).toEqual([
    { ids: [1, 2, 3], active: 1, numbered: [], result: "ok" },
    { ids: [1, 2, 3], active: 2, numbered: [], result: "ok" },
  ]);
  expect(model.title).toBe("B.md — AnotherMD");
});

test("the tab bar scrolls sideways when the tabs don't fit, keeping the active tab in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  const paths = Array.from(
    { length: 12 },
    (_, i) => `/fake/a-long-file-name-number-${String(i + 1).padStart(2, "0")}.md`,
  );
  await page.evaluate((paths) => {
    for (const path of paths) window.rustModel.files[path] = `${path}\n`;
  }, paths);
  for (const path of paths) await openTab(page, path);

  const bar = page.getByRole("tablist");
  const widths = await bar.evaluate((bar) => ({
    scroll: bar.scrollWidth,
    client: bar.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(widths.scroll).toBeGreaterThan(widths.client);
  // The page itself doesn't scroll sideways: only the bar does.
  expect(widths.page).toBeLessThanOrEqual(640);
  const last = tab(page, "a-long-file-name-number-12.md");
  await expect(last).toBeInViewport();

  // The first tab, chosen by the keyboard, is scrolled into view too.
  await tab(page, "a-long-file-name-number-01.md").focus();
  await page.keyboard.press("Enter");
  await expect(label(page)).toHaveAttribute("title", paths[0]);
  await expect(tab(page, "a-long-file-name-number-01.md")).toBeInViewport();
});
