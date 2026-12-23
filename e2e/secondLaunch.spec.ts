import { expect, type Page, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  C,
  closeButton,
  emptyState,
  expectTabs,
  FILES,
  flags,
  label,
  lines,
  marker,
  openTab,
  rustTabs,
  settle,
  status,
  tab,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import { controlCalls, fullDisk } from "./appKeep.ts";
import { installRust, rust } from "./rust.ts";

// One app at a time: a second launch of AnotherMD, as opening a `.md` file
// from Explorer while the app runs is, hands its file to the app running,
// which opens it in a new tab, or switches to its tab if it is open
// already, and brings its window to the front. In the real App
// (src/document.ts), with Tauri's IPC replaced by the model of the Rust
// commands (e2e/rust.ts). A second launch can't reach Playwright, so the
// model's `launch()` stands in for Rust's side of it
// (src-tauri/src/passed.rs, `on_second_launch`, whose reading of the
// second launch's command line and working directory is its `cargo
// test`s): the file waits in Rust, the App is told of it by a notice with
// a number and no path, and opens it with that number (`open_passed`).
//
// The second half tries the orders a hand-over can come in: before the
// App has asked or given its channel, while another open, a Save, a tab's
// close or the window's close is on its way, once that close is final
// (a new app opens it as this one exits: `exit()`), and a call that
// fails. In each, no tab's text is lost or written to another tab's file,
// nothing closes unasked, and each file handed over opens once, in its
// turn.

const MISSING = "/fake/gone/Missing.md";

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * Start the App with `passed` on its command line, or nothing. `init` runs
 * in the page once the model is in place, before the App starts.
 */
async function start(
  page: Page,
  {
    passed = null,
    init,
  }: { passed?: string | null; init?: (() => void) | (() => void)[] } = {},
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [], passed);
  for (const run of [init ?? []].flat()) await page.addInitScript(run);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

/** The App has asked for the file waiting as it started, and given its channel. */
async function running(page: Page) {
  await page.waitForFunction(
    () =>
      window.rustModel.passedOpens.length > 0 && window.rustModel.listeners > 0,
  );
}

/**
 * The App running, with A open in a tab and "!" typed into it, unsaved.
 * `init` is `start()`'s.
 */
async function runningWithA(page: Page, init?: (() => void)[]) {
  await start(page, { init });
  await running(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();
  await expect.poll(() => flags(page)).toEqual({ 1: true });
}

/** A second launch hands `path` over, or nothing. */
const launch = (page: Page, path: string | null) =>
  page.evaluate((path) => window.rustModel.launch(path), path);

/** What each `open_passed` came to: a path, `none` or a refusal. */
const opens = async (page: Page) =>
  (await rust(page)).passedOpens.map(({ args, result }) => ({
    request: args.request,
    result,
  }));

test("a second launch's file opens in a new tab at the end, made active, and the window comes to the front", async ({
  page,
}) => {
  await runningWithA(page);

  expect(await launch(page, B)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", B);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await expect(lines(page).first()).toHaveText("Original B");
  await expect(marker(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.raised).toBe(1);
  // The App was told a number, and sent only that back: no path.
  expect(model.notices).toEqual([{ kind: "open", request: 1 }]);
  expect(model.passedOpens).toEqual([
    { args: { request: null }, result: "none" },
    { args: { request: 1 }, result: B },
  ]);
  expect(model.passed).toEqual([]);
  // Opening drops nothing, so nothing was asked, and nothing was written.
  expect(model.questions).toEqual([]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FILES);
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 2, path: B },
    ],
    tabs: [1, 2],
    active: 2,
    title: "B.md — AnotherMD",
  });

  // A's tab still has its unsaved text.
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(marker(page)).toBeVisible();
});

test("a second launch's file that a tab has open switches to that tab, and Rust reads nothing", async ({
  page,
}) => {
  await runningWithA(page);
  await openTab(page, B);
  await openTab(page, C);
  await expectTabs(page, ["A.md •", "B.md", "[C.md]"]);
  // A changed outside the app meanwhile: a read would show it.
  await page.evaluate((A) => (window.rustModel.files[A] = "Changed A\n"), A);

  expect(await launch(page, A)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", A);
  await expectTabs(page, ["[A.md •]", "B.md", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(marker(page)).toBeVisible();
  const model = await rust(page);
  expect(model.raised).toBe(1);
  // No document was added.
  expect(model.id).toBe(3);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: B },
    { id: 3, path: C },
  ]);
  expect(model.questions).toEqual([]);
  expect(model.writes).toEqual([]);
  await expect.poll(() => rustTabs(page)).toMatchObject({
    tabs: [1, 2, 3],
    active: 1,
    title: "• A.md — AnotherMD",
  });
});

test("a second launch with no file only brings the window to the front", async ({
  page,
}) => {
  await runningWithA(page);
  expect(await launch(page, null)).toBe("ignored");
  await settle(page);
  const model = await rust(page);
  expect(model.raised).toBe(1);
  expect(model.notices).toEqual([]);
  expect(model.passedOpens).toHaveLength(1);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText("");
});

test("a second launch's file that can't be read opens nothing and says why, and the next one opens", async ({
  page,
}) => {
  await runningWithA(page);
  expect(await launch(page, MISSING)).toBe("told");
  const why = `${MISSING}: No such file or directory (os error 2)`;
  await expect(status(page)).toHaveText(`Open failed: ${why}`);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  let model = await rust(page);
  expect(model.raised).toBe(1);
  // Nothing waits to be tried again, and no document was added.
  expect(model.passed).toEqual([]);
  expect(model.documents).toHaveLength(1);

  expect(await launch(page, B)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", B);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  model = await rust(page);
  expect(model.raised).toBe(2);
  expect(await opens(page)).toEqual([
    { request: null, result: "none" },
    { request: 1, result: why },
    { request: 2, result: B },
  ]);
});

// The orders a hand-over can come in.

test("three files opened at once: each opens in a tab of its own, in the order they came, while the user types on", async ({
  page,
}) => {
  await runningWithA(page);
  // B's reply is held: C and A are handed over while B's open is on.
  await page.evaluate(() => (window.rustModel.hold = "open_passed"));
  expect(await launch(page, B)).toBe("told");
  await page.waitForFunction(() => window.rustModel.passedOpens.length === 2);
  expect(await launch(page, C)).toBe("told");
  expect(await launch(page, A)).toBe("told");
  // Each waits its own turn: neither has reached Rust yet.
  await settle(page);
  expect(await opens(page)).toHaveLength(2);
  // The user types on in A meanwhile.
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");

  await page.evaluate(() => window.rustModel.release());
  // B, then C, each in a new tab; then A, which is open: its tab is shown.
  await expect
    .poll(() => opens(page))
    .toEqual([
      { request: null, result: "none" },
      { request: 1, result: B },
      { request: 2, result: C },
      { request: 3, result: A },
    ]);
  await expectTabs(page, ["[A.md •]", "B.md", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A!?");
  const model = await rust(page);
  expect(model.raised).toBe(3);
  expect(model.passed).toEqual([]);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: B },
    { id: 3, path: C },
  ]);
  expect(model.questions).toEqual([]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FILES);
  // Each of the new tabs has its own file's text.
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("Original B");
  await tab(page, "C.md").click();
  await expect(lines(page).first()).toHaveText("Original C");
});

test("the same file handed over twice before the first open reaches Rust opens one tab", async ({
  page,
}) => {
  await runningWithA(page);
  await page.evaluate(() => (window.rustModel.defer = "open_passed"));
  expect(await launch(page, B)).toBe("told");
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await launch(page, B)).toBe("told");
  await page.evaluate(() => window.rustModel.resume());
  await expect
    .poll(() => opens(page))
    .toEqual([
      { request: null, result: "none" },
      { request: 1, result: B },
      { request: 2, result: B },
    ]);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  const model = await rust(page);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: B },
  ]);
  expect(model.raised).toBe(2);
  await expect(status(page)).toHaveText("");
});

test("second launches as the app starts wait their turn after the command line's file", async ({
  page,
}) => {
  // Three files opened from Explorer at once, with the app not running:
  // the first launch is the app, with A on its command line, and the
  // others hand theirs over before the App has asked for anything.
  await start(page, {
    passed: A,
    init: () => {
      window.rustModel.launch("/fake/B.md");
      window.rustModel.launch("/fake/C.md");
    },
  });
  await expect(label(page)).toHaveAttribute("title", C);
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
  const model = await rust(page);
  expect(await opens(page)).toEqual([
    { request: null, result: A },
    { request: 2, result: B },
    { request: 3, result: C },
  ]);
  expect(model.notices).toEqual([
    { kind: "open", request: 2 },
    { kind: "open", request: 3 },
  ]);
  expect(model.raised).toBe(2);
  expect(model.passed).toEqual([]);
  await expect.poll(() => rustTabs(page)).toMatchObject({
    tabs: [1, 2, 3],
    active: 3,
  });
});

test("second launches before the App's channel has reached Rust wait for it, and then each opens", async ({
  page,
}) => {
  await start(page, {
    init: () => {
      window.rustModel.defer = "notices";
    },
  });
  await page.waitForFunction(
    () =>
      window.rustModel.passedOpens.length > 0 && window.rustModel.defer === null,
  );
  expect((await rust(page)).listeners).toBe(0);
  expect(await launch(page, B)).toBe("waiting");
  expect(await launch(page, C)).toBe("waiting");
  await settle(page);
  await expect(emptyState(page)).toBeVisible();
  expect((await rust(page)).notices).toEqual([]);

  // The channel arrives, and is told about both at once, in order.
  await page.evaluate(() => window.rustModel.resume());
  await expect(label(page)).toHaveAttribute("title", C);
  await expectTabs(page, ["B.md", "[C.md]"]);
  const model = await rust(page);
  expect(model.notices).toEqual([
    { kind: "open", request: 1 },
    { kind: "open", request: 2 },
  ]);
  expect(await opens(page)).toEqual([
    { request: null, result: "none" },
    { request: 1, result: B },
    { request: 2, result: C },
  ]);
});

test("if the App's channel never reaches Rust, a second launch's file waits and nothing else changes", async ({
  page,
}) => {
  await start(page, {
    init: () => {
      window.rustModel.reject = "notices";
    },
  });
  await page.waitForFunction(
    () =>
      window.rustModel.passedOpens.length > 0 &&
      window.rustModel.reject === null,
  );
  await openTab(page, A);
  await typeAtEnd(page, "!");
  expect(await launch(page, B)).toBe("waiting");
  await settle(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  const model = await rust(page);
  // The window still came to the front, and the file still waits in Rust.
  expect(model.raised).toBe(1);
  expect(model.notices).toEqual([]);
  expect(model.passed).toEqual([
    { path: B, number: 1, told: false, handed: true },
  ]);
});

test("typing in a tab while a second launch's file is on its way stays in that tab", async ({
  page,
}) => {
  await runningWithA(page);
  await page.evaluate(() => (window.rustModel.defer = "open_passed"));
  expect(await launch(page, B)).toBe("told");
  await page.waitForFunction(() => window.rustModel.defer === null);
  // The open hasn't reached Rust: A is still shown, and takes the typing.
  await page.keyboard.type(" more");
  await expect(lines(page).first()).toHaveText("Original A! more");

  await page.evaluate(() => window.rustModel.resume());
  await expect(label(page)).toHaveAttribute("title", B);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  // B is as its file has it, unmodified: none of the typing went to it.
  await expect(lines(page)).toHaveText(["Original B", ""]);
  await expect(marker(page)).toBeHidden();
  await expect.poll(() => flags(page)).toEqual({ 1: true, 2: false });
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A! more");
  const model = await rust(page);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FILES);
});

test("a second launch while a tab's Save is on its way: the Save writes that tab's text to its own file, and the new tab is untouched", async ({
  page,
}) => {
  await runningWithA(page);
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.defer === null);

  // B opens while A's Save hasn't reached Rust, and the user types in B.
  expect(await launch(page, B)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", B);
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original B?");

  await page.evaluate(() => window.rustModel.resume());
  await expectTabs(page, ["A.md", "[B.md •]"]);
  const model = await rust(page);
  expect(model.writes).toEqual([
    {
      cmd: "save_file",
      openId: 1,
      contents: "Original A!\n",
      overwrite: false,
      result: A,
    },
  ]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  // B keeps what was typed, unsaved.
  await expect(lines(page).first()).toHaveText("Original B?");
  await expect(marker(page)).toBeVisible();
  await expect.poll(() => flags(page)).toEqual({ 1: false, 2: true });
});

test.describe("a second launch while a tab's close question is up waits for the answer", () => {
  test.beforeEach(async ({ page }) => {
    await runningWithA(page);
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  });

  /** Close A, and hand B over while A's question is up. */
  async function launchWhileAsking(page: Page) {
    await closeButton(page, "A.md").click();
    await waitForQuestions(page, 1);
    expect(await launch(page, B)).toBe("told");
    await settle(page);
    // B's open waits its turn: it hasn't reached Rust.
    expect(await opens(page)).toHaveLength(1);
    await expectTabs(page, ["[A.md •]"]);
    await page.evaluate(() => window.rustModel.release());
    await expect(label(page)).toHaveAttribute("title", B);
  }

  test("Cancel: the tab stays, with its text, and the file opens beside it", async ({
    page,
  }) => {
    await answer(page, "cancel");
    await launchWhileAsking(page);
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A!");
    // And it can change again.
    await page.keyboard.type("?");
    await expect(lines(page).first()).toHaveText("Original A!?");
    const model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);
  });

  test("Save: the tab's text goes to its own file, it closes, and the file opens", async ({
    page,
  }) => {
    await answer(page, "save");
    await launchWhileAsking(page);
    await expectTabs(page, ["[B.md]"]);
    await expect(lines(page).first()).toHaveText("Original B");
    const model = await rust(page);
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  });

  test("Don't Save: only the tab asked about closes, and the file opens", async ({
    page,
  }) => {
    await answer(page, "discard");
    await launchWhileAsking(page);
    await expectTabs(page, ["[B.md]"]);
    const model = await rust(page);
    expect(model.questions).toEqual(["A.md"]);
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);
  });
});

test("a second launch of a file whose tab's close is on its way to Rust reads it again once Rust has closed it", async ({
  page,
}) => {
  await runningWithA(page);
  await openTab(page, B);
  await answer(page, "discard");
  await page.evaluate(() => (window.rustModel.defer = "close_document"));
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.waitForFunction(() => window.rustModel.defer === null);

  // A is handed over while Rust still has the closed document, and says
  // so: that document isn't shown again, and the open waits for the close.
  expect(await launch(page, A)).toBe("told");
  await settle(page);
  expect(await opens(page)).toHaveLength(2);
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => window.rustModel.resume());
  await expect(label(page)).toHaveAttribute("title", A);
  await expectTabs(page, ["B.md", "[A.md]"]);
  // As its file has it: the user chose Don't Save for the text typed.
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(marker(page)).toBeHidden();
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 2, path: B },
    { id: 3, path: A },
  ]);
  expect(model.writes).toEqual([]);
});

test.describe("a second launch while the window's close is asking waits for it", () => {
  test.beforeEach(async ({ page }) => {
    // With no unsaved text kept, as on a full disk, so the close asks.
    await runningWithA(page, [controlCalls, fullDisk]);
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  });

  /** Ask to close the window, and hand B over while A's question is up. */
  async function launchWhileClosing(page: Page) {
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await waitForQuestions(page, 1);
    expect(await launch(page, B)).toBe("told");
    await settle(page);
    expect(await opens(page)).toHaveLength(1);
    await page.evaluate(() => window.rustModel.release());
  }

  test("Cancel: the window stays, every tab keeps its text, and the file opens", async ({
    page,
  }) => {
    await answer(page, "cancel");
    await launchWhileClosing(page);
    await expect(label(page)).toHaveAttribute("title", B);
    await expectTabs(page, ["A.md •", "[B.md]"]);
    const model = await rust(page);
    expect(model.closed).toBe(false);
    expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
    expect(model.files).toEqual(FILES);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A!");
  });

  // The save the user chose is A's own file work, which the close waits
  // for outside the window's line, so that a slow file holds up no other
  // tab: the file handed over opens meanwhile, and the close then settles
  // both tabs.
  test("Save: the file opens while the tab is saved, and the window closes with both, nothing unsaved", async ({
    page,
  }) => {
    await answer(page, "save");
    await launchWhileClosing(page);
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    await settle(page);
    const model = await rust(page);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.questions).toEqual(["A.md"]);
    // B was opened before the window went, and the next start has both.
    expect(await opens(page)).toHaveLength(2);
    expect(model.documents.map(({ path }) => path)).toEqual([A, B]);
    expect(model.session?.tabs).toEqual([{ path: A }, { path: B }]);
  });
});

// Once Rust has taken an answer to close the window, the close is final:
// Rust destroys the window, and the app exits. A file handed over from
// then on is opened by neither the window going nor anyone, as it was,
// until the app gives up its lock: as it exits (`exit()`), a new app opens
// each file still waiting, and each handed over after that.
test.describe("a second launch once the window's close is final opens in a new app", () => {
  test("the App, told of it while Rust's answer is on its way, never asks for it", async ({
    page,
  }) => {
    await runningWithA(page);
    await page.evaluate(() => (window.rustModel.hold = "answer_close"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    expect(await launch(page, B)).toBe("told");
    await settle(page);
    await page.evaluate(() => window.rustModel.release());
    await settle(page);
    // Only the start's: the open waits behind the close, which takes it.
    expect(await opens(page)).toHaveLength(1);
    let model = await rust(page);
    expect(model.passed.map(({ path }) => path)).toEqual([B]);
    expect(model.newApps).toEqual([]);
    await page.evaluate(() => window.rustModel.exit());
    expect(await launch(page, C)).toBe("newApp");
    model = await rust(page);
    expect(model.newApps).toEqual([B, C]);
    expect(model.passed).toEqual([]);
    // Once, for B: C's launch found the window gone.
    expect(model.raised).toBe(1);
    expect(model.documents.map(({ path }) => path)).toEqual([A]);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);
  });

  test("a request for it that reaches Rust once the window has gone by Rust's own question takes nothing", async ({
    page,
  }) => {
    // With no unsaved text kept, as on a full disk, so the close asks, and
    // the App's open of B waits behind that question.
    await runningWithA(page, [controlCalls, fullDisk]);
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await waitForQuestions(page, 1);
    expect(await launch(page, B)).toBe("told");
    // The user closes the window again, and tells Rust's own question to
    // close it: the window goes.
    await page.evaluate(() => window.rustModel.hereAnswers.push("close"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "here",
    );
    expect((await rust(page)).closed).toBe(true);
    // The page lives on in the model, where the window would be gone: its
    // question's answer comes, and its open of B reaches Rust after all.
    await answer(page, "cancel");
    await page.evaluate(() => window.rustModel.release());
    await expect.poll(async () => (await opens(page)).length).toBe(2);
    expect(await opens(page)).toEqual([
      { request: null, result: "none" },
      { request: 1, result: "none" },
    ]);
    let model = await rust(page);
    expect(model.passed.map(({ path }) => path)).toEqual([B]);
    expect(model.documents.map(({ path }) => path)).toEqual([A]);
    await page.evaluate(() => window.rustModel.exit());
    model = await rust(page);
    expect(model.newApps).toEqual([B]);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);
  });

  test("with no channel to tell, the file waits while Rust closes the window, and a new app opens it", async ({
    page,
  }) => {
    await start(page, {
      init: () => {
        window.rustModel.reject = "notices";
      },
    });
    await page.waitForFunction(
      () =>
        window.rustModel.passedOpens.length > 0 &&
        window.rustModel.reject === null,
    );
    expect(await launch(page, B)).toBe("waiting");
    // No page to tell and no document open: Rust closes the window.
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "close",
    );
    await page.evaluate(() => window.rustModel.exit());
    const model = await rust(page);
    expect(model.newApps).toEqual([B]);
    expect(model.passed).toEqual([]);
    expect(await opens(page)).toHaveLength(1);
    expect(model.documents).toEqual([]);
  });
});

test("an open the App can't make says so, and changes no tab; the next file handed over opens", async ({
  page,
}) => {
  await runningWithA(page);
  await page.evaluate(() => (window.rustModel.reject = "open_passed"));
  expect(await launch(page, B)).toBe("told");
  await expect(status(page)).toHaveText(
    "Open failed: Error: open_passed was refused",
  );
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await page.keyboard.type("?");
  await expect(lines(page).first()).toHaveText("Original A!?");

  expect(await launch(page, C)).toBe("told");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectTabs(page, ["A.md •", "[C.md]"]);
  const model = await rust(page);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: C },
  ]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FILES);
});
