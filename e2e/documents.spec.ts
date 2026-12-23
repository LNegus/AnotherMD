import { expect, type Page, test } from "@playwright/test";
import { expectOffered } from "./appTabs.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { activeDocument, CLOSED, installRust, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Rust keeps every open document (src-tauri/src/document.rs), and the App
// shows each in a tab of its own (src/document.ts): it reports the tabs and
// the active one to Rust (`set_tabs`), which titles the window, and has
// Rust close a document (`close_document`) only once its tab has closed.
// Opening a file a tab has open shows nothing new, as Rust reads nothing:
// its tab becomes active. The races here are between a tab being closed and
// calls about it still on their way: none may land text in another
// document's file, and the title ends on the active tab. Tauri's IPC is
// replaced by the model of the Rust commands (e2e/rust.ts). Opening,
// switching and closing tabs are e2e/tabsOpen.spec.ts's and
// e2e/tabsClose.spec.ts's.

const A = "/fake/A.md";
const B = "/fake/B.md";

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function start(
  page: Page,
  offers: Parameters<typeof installRust>[2] = [],
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { [A]: "Original A\n", [B]: "Original B\n" }, offers);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");
const firstLine = (page: Page) => page.locator(FIRST_BLOCK).first();
const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');
const prompt = (page: Page) => page.getByRole("dialog");
const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name, exact: false });
const closeButton = (page: Page, name: string) =>
  page.getByRole("button", { name: `Close ${name}`, exact: true });

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
}

async function typeAtEnd(page: Page, text: string) {
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** The documents Rust has open, by id and path, and the tabs. */
async function documents(page: Page) {
  const model = await rust(page);
  return {
    open: model.documents.map(({ id, path }) => ({ id, path })),
    tabs: model.tabs,
    active: model.active,
  };
}

test("each document opens in a tab of its own, and Rust closes one only once its tab has closed", async ({
  page,
}) => {
  await start(page);
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect
    .poll(() => documents(page))
    .toEqual({ open: [{ id: 1, path: A }], tabs: [1], active: 1 });
  expect((await rust(page)).title).toBe("A.md — AnotherMD");

  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await open(page, B);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect
    .poll(() => documents(page))
    .toEqual({
      open: [
        { id: 1, path: A },
        { id: 2, path: null },
        { id: 3, path: B },
      ],
      tabs: [1, 2, 3],
      active: 3,
    });
  let model = await rust(page);
  expect(model.tabsSet).toEqual([
    { ids: [1], active: 1, numbered: [], result: "ok" },
    { ids: [1, 2], active: 2, numbered: [], result: "ok" },
    { ids: [1, 2, 3], active: 3, numbered: [], result: "ok" },
  ]);
  expect(model.closes).toEqual([]);

  // The untitled tab closes, with nothing unsaved: the tabs first, so the
  // title stays on B, then the close.
  await closeButton(page, "Untitled").click();
  await expect.poll(async () => (await rust(page)).closes).toEqual([
    { openId: 2, result: "ok" },
  ]);
  model = await rust(page);
  expect(model.tabsSet.at(-1)).toEqual({
    ids: [1, 3],
    active: 3,
    numbered: [],
    result: "ok",
  });
  expect(await documents(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 3, path: B },
    ],
    tabs: [1, 3],
    active: 3,
  });
  expect(model.titles).toEqual([
    "A.md — AnotherMD",
    "Untitled — AnotherMD",
    "B.md — AnotherMD",
    "B.md — AnotherMD",
    "B.md — AnotherMD",
  ]);
});

test("opening a file a tab has open shows its tab, its text as it is, and Save still checks the file as opened", async ({
  page,
}) => {
  await start(page);
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();
  await expect
    .poll(async () => activeDocument(await rust(page))?.modified)
    .toBe(true);
  await open(page, B);
  await expect(label(page)).toHaveAttribute("title", B);
  // Changed on disk since: a read would show it.
  await page.evaluate((A) => (window.rustModel.files[A] = "Changed\n"), A);

  // Rust has the file open already, reads nothing, and gives A's document
  // back: its tab becomes active. Nothing is asked.
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(firstLine(page)).toHaveText("Original A!");
  await expect(marker(page)).toBeVisible();
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.id).toBe(2);
  expect(model.questions).toEqual([]);
  expect(model.closes).toEqual([]);
  await expect.poll(async () => (await rust(page)).active).toBe(1);
  expect(activeDocument(await rust(page))).toEqual({
    id: 1,
    path: A,
    disk: "Original A\n",
    found: null,
    modified: true,
  });
  expect((await rust(page)).title).toBe("• A.md — AnotherMD");

  // It can still change, and Save still checks it against the file as
  // opened: the change on disk is asked about.
  await page.keyboard.type("?");
  await expect(firstLine(page)).toHaveText("Original A!?");
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toContainText("has changed on disk");
});

const OFFER = {
  id: 7,
  path: A,
  savedAt: Date.UTC(2026, 10, 9),
  contents: "A before\n",
};

test("a recovery copy of a file open in a tab is restored once Rust has closed it, in a new tab", async ({
  page,
}) => {
  await start(page, [OFFER]);
  await expectOffered(page, A);
  await prompt(page).getByRole("button", { name: "Not now" }).click();
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expectOffered(page, A);
  await prompt(page).getByRole("button", { name: "Restore" }).click();
  await expect(firstLine(page)).toHaveText("A before");
  const model = await rust(page);
  expect(model.resolutions).toEqual([
    { offer: 7, restore: true, result: "alreadyOpen 1" },
    { offer: 7, restore: true, result: A },
  ]);
  // Closed once, with its tab, before the restore.
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
  expect(await documents(page)).toEqual({
    open: [{ id: 2, path: A }],
    tabs: [2],
    active: 2,
  });
  expect(model.files[A]).toBe("A before\n");
  expect(model.title).toBe("A.md — AnotherMD");
});

test("if that restore then fails, the closed tab stays closed and the status line says why", async ({
  page,
}) => {
  await start(page, [OFFER]);
  await prompt(page).getByRole("button", { name: "Not now" }).click();
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  // The second answer is refused, after Rust has closed A.
  await page.evaluate(() => (window.rustModel.hold = "close_document"));
  await prompt(page).getByRole("button", { name: "Restore" }).click();
  await page.waitForFunction(() => window.rustModel.closes.length === 1);
  await page.evaluate(() => {
    window.rustModel.reject = "resolve_recovery";
    window.rustModel.release();
  });
  await expect(status(page)).toHaveText(
    "Restore failed: Error: resolve_recovery was refused",
  );
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await expect(label(page)).toHaveAttribute("title", "");
  const model = await rust(page);
  expect(await documents(page)).toEqual({ open: [], tabs: [], active: null });
  expect(model.title).toBe("AnotherMD");
  // Nothing was written, and the copy is still on offer.
  expect(model.files[A]).toBe("Original A\n");
  expect(model.offers.map((offer) => offer.id)).toEqual([7]);

  // The App works as usual: A opens again, and as the restore failed, its
  // copy is asked about again.
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(firstLine(page)).toHaveText("Original A");
  expect(await documents(page)).toEqual({
    open: [{ id: 2, path: A }],
    tabs: [2],
    active: 2,
  });
  await expectOffered(page, A);
});

// Races between a tab being closed and calls about it, or about the tabs,
// still on their way. Each defers a call before Rust sees it (`defer`), or
// holds a reply (`hold`), and checks that no text lands in another
// document's file, nothing is written once its document has closed, and
// the title ends on the active tab.

/** Wait until the model's `key` list has `n` entries. */
async function waitForCount(
  page: Page,
  key: "closes" | "tabsSet" | "reports" | "writes",
  n: number,
) {
  await page.waitForFunction(
    ({ key, n }) => window.rustModel[key].length === n,
    { key, n },
  );
}

/** Rust's state for the documents, the title, and the files. */
async function settled(page: Page) {
  const model = await rust(page);
  return {
    ...(await documents(page)),
    title: model.title,
    files: model.files,
  };
}

test("an edit's report from a tab closed with Don't Save, reaching Rust after it closed, leaves the title on the next tab", async ({
  page,
}) => {
  await start(page);
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await open(page, B);
  await expect(label(page)).toHaveAttribute("title", B);
  await tab(page, "A.md").click();
  await expect(label(page)).toHaveAttribute("title", A);
  // A's first edit: its report is still on its way to Rust.
  await page.evaluate(() => (window.rustModel.defer = "set_modified"));
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();
  await page.waitForFunction(() => window.rustModel.defer === null);

  // The App knows of the edit, so closing A asks: Don't Save.
  await page.evaluate(() => window.rustModel.answers.push("discard"));
  await closeButton(page, "A.md").click();
  await expect(label(page)).toHaveAttribute("title", B);
  await waitForCount(page, "closes", 1);

  await page.evaluate(() => window.rustModel.resume());
  await waitForCount(page, "reports", 1);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.reports).toEqual([
    { openId: 1, modified: true, result: CLOSED },
  ]);
  expect(await settled(page)).toEqual({
    open: [{ id: 2, path: B }],
    tabs: [2],
    active: 2,
    title: "B.md — AnotherMD",
    files: { [A]: "Original A\n", [B]: "Original B\n" },
  });
  expect(activeDocument(model)?.modified).toBe(false);
  await expect(marker(page)).toBeHidden();
});

test("an edit to a new tab before Rust has the tabs titles the window once they arrive", async ({
  page,
}) => {
  await start(page);
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await waitForCount(page, "tabsSet", 1);

  // B is shown, but its tab is still on its way to Rust: A is still the
  // active one there.
  await page.evaluate(() => (window.rustModel.defer = "set_tabs"));
  await open(page, B);
  await expect(label(page)).toHaveAttribute("title", B);
  await page.waitForFunction(() => window.rustModel.defer === null);
  await typeAtEnd(page, "?");
  await expect(marker(page)).toBeVisible();
  await waitForCount(page, "reports", 1);
  const model = await rust(page);
  expect(model.reports).toEqual([{ openId: 2, modified: true, result: "ok" }]);
  expect(model.title).toBe("A.md — AnotherMD");

  await page.evaluate(() => window.rustModel.resume());
  await waitForCount(page, "tabsSet", 2);
  expect(await settled(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 2, path: B },
    ],
    tabs: [1, 2],
    active: 2,
    title: "• B.md — AnotherMD",
    files: { [A]: "Original A\n", [B]: "Original B\n" },
  });

  // B's edit saves to B, and clears the marker.
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  expect((await rust(page)).writes[0]).toMatchObject({
    openId: 2,
    contents: "Original B?\n",
    result: B,
  });
  await expect
    .poll(async () => (await rust(page)).title)
    .toBe("B.md — AnotherMD");
});

test("Save As onto the file of another tab writes nothing until Rust has closed that tab's document", async ({
  page,
}) => {
  await start(page);
  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await open(page, B);
  await expect(label(page)).toHaveAttribute("title", B);
  await typeAtEnd(page, "?");

  // Save As B onto A's file: Rust refuses, as A's tab has it open.
  await page.evaluate((A) => window.rustModel.savePicks.push(A), A);
  await page.keyboard.press("Control+Shift+s");
  await waitForCount(page, "writes", 1);
  const refusal = `${A} is open in another tab, so nothing was written: close that tab first, or save under another name`;
  expect((await rust(page)).writes).toEqual([
    {
      cmd: "save_file_as",
      openId: 2,
      contents: "Original B?\n",
      result: refusal,
    },
  ]);
  await expect(status(page)).toHaveText(`Save As failed: ${refusal}`);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(firstLine(page)).toHaveText("Original B?");
  await expect(marker(page)).toBeVisible();

  // A's tab is closed, but its close is still on its way to Rust, which
  // reads A's file before it drops a tab nobody was asked about: the tab
  // is still there, and the same Save As is still refused.
  await page.evaluate(() => (window.rustModel.defer = "close_document"));
  await closeButton(page, "A.md").click();
  await page.waitForFunction(() => window.rustModel.defer === null);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.evaluate((A) => window.rustModel.savePicks.push(A), A);
  await page.keyboard.press("Control+Shift+s");
  await waitForCount(page, "writes", 2);
  expect((await rust(page)).writes[1].result).toBe(refusal);
  expect((await rust(page)).files).toEqual({
    [A]: "Original A\n",
    [B]: "Original B\n",
  });

  // Once A has closed, the same Save As writes B's text to A's file.
  await page.evaluate(() => window.rustModel.resume());
  await waitForCount(page, "closes", 1);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.evaluate((A) => window.rustModel.savePicks.push(A), A);
  await page.keyboard.press("Control+Shift+s");
  await waitForCount(page, "writes", 3);
  await expect(label(page)).toHaveAttribute("title", A);
  await expectSaved(status(page), 12);
  await expect(marker(page)).toBeHidden();
  // The marker's report clears the title after the write.
  await expect
    .poll(() => settled(page))
    .toEqual({
      open: [{ id: 2, path: A }],
      tabs: [2],
      active: 2,
      title: "A.md — AnotherMD",
      files: { [A]: "Original B?\n", [B]: "Original B\n" },
    });
});

test("a file Rust has open that no tab shows is closed, and opens again", async ({
  page,
}) => {
  await start(page);
  // As after the page has been loaded again: Rust still has A open, as
  // document 1, which this page has never shown.
  await page.evaluate((A) => {
    const rust = window.rustModel;
    rust.id = 1;
    rust.documents.push({
      id: 1,
      path: A,
      disk: "Original A\n",
      found: null,
      modified: false,
    });
  }, A);

  await open(page, A);
  await expect(status(page)).toHaveText(
    `Open: ${A} was open but not shown, so it has been closed; open it again to show it`,
  );
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  expect(await documents(page)).toEqual({ open: [], tabs: [], active: null });
  expect((await rust(page)).closes).toEqual([{ openId: 1, result: "ok" }]);

  await open(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(firstLine(page)).toHaveText("Original A");
  expect(await documents(page)).toEqual({
    open: [{ id: 2, path: A }],
    tabs: [2],
    active: 2,
  });
});
