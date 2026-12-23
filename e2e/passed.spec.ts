import { expect, type Page, test } from "@playwright/test";
import { expectOffered } from "./appTabs.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { installRecent, recentModel } from "./recentModel.ts";
import { active, installRust, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Opening a file passed to AnotherMD, in the real App (src/document.ts)
// with Tauri's IPC replaced by models of the Rust commands (e2e/rust.ts,
// e2e/recentModel.ts). The command line and the OS can't reach Playwright,
// so the model stands in for Rust's side of them (src-tauri/src/passed.rs,
// whose argument parsing and decisions are its `cargo test`s): a file named
// on the command line waits for the App to ask for it as it starts, and a
// file the OS passes (macOS's `Opened`) waits its turn after it at launch,
// and afterwards is told to the App through its channel for notices. The
// App never sends a path: it asks with no request, or with the number a
// notice gave it. Each file passed opens, in the order they came. A second
// launch's file (Windows and Linux) takes the same route:
// e2e/secondLaunch.spec.ts.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const MISSING = "/fake/gone/Missing.md";
const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [C]: "Original C\n",
};

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * Start the App with `passed` on the command line, or nothing. `before`
 * runs in the page before the App does, after the models are installed.
 */
async function start(
  page: Page,
  passed: string | null,
  before?: () => void,
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [], passed);
  await installRecent(page, []);
  if (before) await page.addInitScript(before);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");
const empty = (page: Page) => page.getByRole("heading", { name: "No file open" });
const firstLine = (page: Page) => page.locator(FIRST_BLOCK).first();
const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');

/** Each `open_passed` the App has made: what it sent, and what came of it. */
const passedOpens = async (page: Page) => (await rust(page)).passedOpens;

/** The App has asked, as it started, for the file waiting. */
async function asked(page: Page) {
  await page.waitForFunction(() => window.rustModel.passedOpens.length > 0);
}

/** The OS passes `path` to the App while it runs (macOS's `Opened`). */
const pass = (page: Page, path: string) =>
  page.evaluate((path) => window.rustModel.pass(path), path);

/** Open A through the dialog, and type "!" into it, unsaved. */
async function editA(page: Page) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", A);
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(marker(page)).toBeVisible();
  await expect.poll(async () => (await active(page))?.modified).toBe(true);
}

test("a file on the command line is shown as the App starts", async ({
  page,
}) => {
  await start(page, A);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(firstLine(page)).toHaveText("Original A");
  await expect(empty(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.title).toBe("A.md — AnotherMD");
  // Asked for once, with no path and no request, and read by Rust.
  expect(model.passedOpens).toEqual([{ args: { request: null }, result: A }]);
  expect(model.passed).toEqual([]);
  expect(model.notices).toEqual([]);
  // Through the open path every open takes, so it is a recent file.
  expect((await recentModel(page)).paths).toEqual([A]);

  // An open document like any other: Save writes back to it.
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  expect((await rust(page)).files[A]).toBe("Original A!\n");
});

test("with no file passed, the App starts with the empty state", async ({
  page,
}) => {
  await start(page, null);
  await asked(page);
  await expect(empty(page)).toBeVisible();
  await expect(label(page)).toHaveAttribute("title", "");
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.passedOpens).toEqual([
    { args: { request: null }, result: "none" },
  ]);
  expect(model.title).toBe("AnotherMD");
  expect(model.titles).toEqual([]);
  expect((await recentModel(page)).paths).toEqual([]);
});

test("a file on the command line that can't be read: nothing opens, and the App says why", async ({
  page,
}) => {
  await start(page, MISSING);
  const why = `${MISSING}: No such file or directory (os error 2)`;
  await expect(status(page)).toHaveText(`Open failed: ${why}`);
  await expect(empty(page)).toBeVisible();
  await expect(label(page)).toHaveAttribute("title", "");
  const model = await rust(page);
  expect(model.passedOpens).toEqual([{ args: { request: null }, result: why }]);
  // Nothing waits to be tried again, nothing is open, and no recent file
  // is recorded.
  expect(model.passed).toEqual([]);
  expect(model.id).toBe(0);
  expect(model.title).toBe("AnotherMD");
  expect((await recentModel(page)).paths).toEqual([]);

  // The App works as usual: Open shows A.
  await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(status(page)).toHaveText("");
});

test("macOS, at launch: a file the OS passes before the App asks opens after the command line's", async ({
  page,
}) => {
  // It used to take the command line's place, which was never read.
  await start(page, A, () => {
    window.rustModel.pass("/fake/B.md");
  });
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(firstLine(page)).toHaveText("Original B");
  await expect(page.locator(".tab-name")).toHaveText(["A.md", "B.md"]);
  const model = await rust(page);
  // The command line's by the request at start, and B by the notice that
  // followed it.
  expect(model.passedOpens).toEqual([
    { args: { request: null }, result: A },
    { args: { request: 2 }, result: B },
  ]);
  expect(model.notices).toEqual([{ kind: "open", request: 2 }]);
  expect(model.passed).toEqual([]);
  expect(model).toMatchObject({ tabs: [1, 2], active: 2 });
  expect((await recentModel(page)).paths).toEqual([B, A]);
});

test("macOS, while the App runs: a file the OS passes opens in a new tab", async ({
  page,
}) => {
  await start(page, null);
  await asked(page);
  await page.waitForFunction(() => window.rustModel.listeners > 0);
  await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", A);

  expect(await pass(page, B)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(firstLine(page)).toHaveText("Original B");
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.notices).toEqual([{ kind: "open", request: 1 }]);
  expect(model.passedOpens).toEqual([
    { args: { request: null }, result: "none" },
    { args: { request: 1 }, result: B },
  ]);
  // A stays open in its tab.
  expect(model).toMatchObject({ tabs: [1, 2], active: 2 });
  expect(model.title).toBe("B.md — AnotherMD");
  expect((await recentModel(page)).paths).toEqual([B, A]);
});

// Before the app had tabs, a file passed while the App ran replaced the
// document, so Rust's question about unsaved changes came first. Now it
// opens in a tab of its own, which drops nothing, so nothing is asked.
test.describe("macOS, while the App runs, with unsaved changes", () => {
  test.beforeEach(async ({ page }) => {
    await start(page, null);
    await asked(page);
    await page.waitForFunction(() => window.rustModel.listeners > 0);
    await editA(page);
  });

  test("a file the OS passes opens in a new tab, asking nothing, and A keeps its changes", async ({
    page,
  }) => {
    expect(await pass(page, B)).toBe("told");
    await expect(label(page)).toHaveAttribute("title", B);
    await expect(firstLine(page)).toHaveText("Original B");
    await expect(marker(page)).toBeHidden();
    let model = await rust(page);
    expect(model).toMatchObject({ tabs: [1, 2], active: 2, questions: [] });
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);

    // A's tab still has its unsaved text, which can still change.
    await page.getByRole("tab", { name: "A.md" }).click();
    await expect(label(page)).toHaveAttribute("title", A);
    await expect(firstLine(page)).toHaveText("Original A!");
    await expect(marker(page)).toBeVisible();
    await page.keyboard.type("?");
    await expect(firstLine(page)).toHaveText("Original A!?");
    model = await rust(page);
    expect(model.documents.map(({ modified }) => modified)).toEqual([
      true,
      false,
    ]);
  });

  test("a file passed while the last one's open is on its way opens after it, each in a tab of its own", async ({
    page,
  }) => {
    // C used to take B's place, and B was never read.
    await page.evaluate(() => (window.rustModel.defer = "open_passed"));
    expect(await pass(page, B)).toBe("told");
    await page.waitForFunction(() => window.rustModel.defer === null);
    expect(await pass(page, C)).toBe("told");
    await page.evaluate(() => window.rustModel.resume());
    await expect(label(page)).toHaveAttribute("title", C);
    await expect(firstLine(page)).toHaveText("Original C");
    await expect(page.locator(".tab-name")).toHaveText(["A.md", "B.md", "C.md"]);
    await expect
      .poll(() => passedOpens(page))
      .toEqual([
        { args: { request: null }, result: "none" },
        { args: { request: 1 }, result: B },
        { args: { request: 2 }, result: C },
      ]);
    const model = await rust(page);
    expect(model).toMatchObject({ tabs: [1, 2, 3], active: 3, questions: [] });
    expect(model.writes).toEqual([]);
    expect((await recentModel(page)).paths).toEqual([C, B, A]);
  });
});

test("macOS: a file passed after the App asked but before its channel reached Rust is told once it does", async ({
  page,
}) => {
  await start(page, null, () => {
    window.rustModel.defer = "notices";
  });
  await asked(page);
  // The channel is on its way: the file waits.
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect((await rust(page)).listeners).toBe(0);
  expect(await pass(page, B)).toBe("waiting");
  await page.waitForTimeout(300);
  await expect(empty(page)).toBeVisible();

  // The channel arrives, and is told about B at once.
  await page.evaluate(() => window.rustModel.resume());
  await expect(label(page)).toHaveAttribute("title", B);
  const model = await rust(page);
  expect(model.notices).toEqual([{ kind: "open", request: 1 }]);
  expect(model.passedOpens).toEqual([
    { args: { request: null }, result: "none" },
    { args: { request: 1 }, result: B },
  ]);
});

for (const choice of ["Restore", "Not now"]) {
  test(`a recovery copy of the file on the command line is asked about once, before the file opens: ${choice}`, async ({
    page,
  }) => {
    // A save of A that AnotherMD didn't finish left a copy, so the App's
    // look for copies as it starts and the open of A each find it.
    errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await installRust(
      page,
      { ...FILES },
      [{ id: 7, path: A, savedAt: Date.UTC(2026, 10, 9), contents: "A before\n" }],
      A,
    );
    await page.goto("/");
    const prompt = page.getByRole("dialog");
    await expectOffered(page, A);
    // The start asks about the copies first: A isn't open yet.
    expect((await rust(page)).passedOpens).toEqual([]);
    await prompt.getByRole("button", { name: choice, exact: true }).click();
    const restored = choice === "Restore";
    await expect(firstLine(page)).toHaveText(
      restored ? "A before" : "Original A",
    );
    await expect(label(page)).toHaveAttribute("title", A);
    // Give a second question time to show.
    await page.waitForTimeout(300);
    await expect(prompt).toBeHidden();
    const model = await rust(page);
    // Restore put the copy back and opened A; the open of the file passed
    // in then found A open, so its tab stays, as the only one.
    expect(model.resolutions).toEqual(
      restored ? [{ offer: 7, restore: true, result: A }] : [],
    );
    expect(model.passedOpens).toEqual([
      { args: { request: null }, result: A },
    ]);
    expect(model.closes).toEqual([]);
    expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 1, path: A },
    ]);
    expect(model.tabs).toEqual([1]);
    expect(model.title).toBe("A.md — AnotherMD");
    expect(model.files[A]).toBe(restored ? "A before\n" : "Original A\n");
    expect(model.offers.map(({ id }) => id)).toEqual(restored ? [] : [7]);
    await expect(status(page)).toHaveText("");
  });
}
