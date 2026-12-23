import { expect, test } from "@playwright/test";
import {
  A,
  activeTab,
  answer,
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
  open,
  openTab,
  reopen,
  rustTabs,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { controlCalls, fullDisk } from "./appKeep.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Reopening a closed tab: Ctrl+Shift+T reopens the most recently closed
// file, from Rust's own list of the files closed while it runs
// (`reopen_closed`, src-tauri/src/session.rs), in a new tab where its tab
// was, made active, read again. Each press goes one further back. If that
// file is open again, its tab becomes active instead, and it is off the
// list. Rust skips files that have gone. With none left, the status line
// says so. An untitled tab closed with Don't Save can't come back.
// Driven in the real App, with Tauri's IPC replaced by the model of the
// Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const D = "/fake/D.md";
const FOUR = { ...FILES, [D]: "Original D\n" };
const NONE_LEFT = "No closed tab to reopen";

test("a closed tab comes back where it was, made active and focused, with its file read again", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await openTab(page, C);
  await tab(page, "B.md").click();
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["A.md", "[C.md]"]);
  // B changes on disk while it is closed.
  await page.evaluate((path) => (window.rustModel.files[path] = "B now\n"), B);

  await reopen(page);
  await expectTabs(page, ["A.md", "[B.md]", "C.md"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(lines(page).first()).toHaveText("B now");
  await expect(marker(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  expect((await activeTab(page)).focused).toBe(true);
  expect((await rust(page)).reopens).toEqual([B]);
  // A new document, in its place in Rust's tabs too.
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 3, path: C },
      { id: 4, path: B },
    ],
    tabs: [1, 4, 3],
    active: 4,
    title: "B.md — AnotherMD",
  });

  // An open tab like any other: Save writes it back to B.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 7);
  expect((await rust(page)).files[B]).toBe("B now!\n");
});

test("three closed tabs come back in reverse order, each where it was", async ({
  page,
}) => {
  errors = await start(page, { files: FOUR });
  for (const path of [A, B, C, D]) await openTab(page, path);
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md]"]);
  // B (not the active tab), then D (the last, active), then A (the first).
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["A.md", "C.md", "[D.md]"]);
  await closeButton(page, "D.md").click();
  await expectTabs(page, ["A.md", "[C.md]"]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[C.md]"]);

  await reopen(page);
  await expectTabs(page, ["[A.md]", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await reopen(page);
  await expectTabs(page, ["A.md", "C.md", "[D.md]"]);
  await expect(lines(page).first()).toHaveText("Original D");
  await reopen(page);
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md"]);
  await expect(lines(page).first()).toHaveText("Original B");
  expect((await rust(page)).reopens).toEqual([A, D, B]);

  // None left: the status line says so, and the tabs stay as they are.
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md"]);
  const model = await rust(page);
  expect(model.reopens).toEqual([A, D, B, "none"]);
  expect(model.tabs).toEqual([5, 7, 3, 6]);
  expect(model.files).toEqual(FOUR);
});

test("a closed tab whose file has gone is skipped, and the one closed before it comes back", async ({
  page,
}) => {
  errors = await start(page);
  for (const path of [A, B, C]) await openTab(page, path);
  await closeButton(page, "A.md").click();
  await closeButton(page, "B.md").click();
  await expectTabs(page, ["[C.md]"]);
  await page.evaluate((path) => delete window.rustModel.files[path], B);

  await reopen(page);
  await expectTabs(page, ["[A.md]", "C.md"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect((await rust(page)).reopens).toEqual([A]);
  // B was dropped on the way: none left.
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  await expectTabs(page, ["[A.md]", "C.md"]);
  expect((await rust(page)).closedTabs).toEqual([]);
});

test("a closed file that's open again: its tab becomes active, and the next press goes further back", async ({
  page,
}) => {
  errors = await start(page);
  for (const path of [A, B, C]) await openTab(page, path);
  await closeButton(page, "B.md").click();
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[C.md]"]);
  // A, the last closed, is opened again from the open dialog, at the end.
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await tab(page, "C.md").click();
  await expectTabs(page, ["[C.md]", "A.md •"]);

  await reopen(page);
  await expectTabs(page, ["C.md", "[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  expect((await activeTab(page)).focused).toBe(true);
  await settle(page);
  // Nothing was read: A's tab is the one it was, edits and all.
  expect((await rust(page)).reopens).toEqual([A]);
  expect((await rust(page)).documents).toHaveLength(2);

  // Further back: B, as A is off the list.
  await reopen(page);
  await expectTabs(page, ["C.md", "[B.md]", "A.md •"]);
  expect((await rust(page)).reopens).toEqual([A, B]);
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
});

test("a closed file that's open again, behind one that has gone: its tab becomes active, and the one closed before it is next", async ({
  page,
}) => {
  errors = await start(page, { files: FOUR });
  for (const path of [A, B, C, D]) await openTab(page, path);
  for (const name of ["A.md", "B.md", "C.md"])
    await closeButton(page, name).click();
  await expectTabs(page, ["[D.md]"]);
  // B, closed before C, is opened again; then C goes.
  await openTab(page, B);
  await tab(page, "D.md").click();
  await page.evaluate((path) => delete window.rustModel.files[path], C);

  await reopen(page);
  await expectTabs(page, ["D.md", "[B.md]"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await settle(page);
  expect((await rust(page)).reopens).toEqual([B]);
  expect((await rust(page)).documents).toHaveLength(2);
  // Then A, where it was, before B.
  await reopen(page);
  await expectTabs(page, ["[A.md]", "D.md", "B.md"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  expect((await rust(page)).reopens).toEqual([B, A, "none"]);
});

test("a closed file whose tab became active as it's open again doesn't come back once that tab is saved under another name", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await closeButton(page, "A.md").click();
  await openTab(page, A);
  await reopen(page);
  await expectTabs(page, ["[A.md]"]);
  await settle(page);
  await savePick(page, D);
  await page.keyboard.press("Control+Shift+S");
  await expect(label(page)).toHaveAttribute("title", D);

  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  await expectTabs(page, ["[D.md]"]);
  const model = await rust(page);
  expect(model.reopens).toEqual([A, "none"]);
  expect(model.documents.map((doc) => doc.path)).toEqual([D]);
  expect(model.files[A]).toBe("Original A\n");
});

test("a closed file Rust has open in no tab, as one an earlier page loaded, is closed in Rust, and the next press reopens it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate((path) => {
    const rust = window.rustModel;
    rust.id += 1;
    rust.documents.push({
      id: rust.id,
      path,
      disk: rust.files[path],
      found: null,
      modified: false,
    });
  }, A);

  await reopen(page);
  await expect(status(page)).toHaveText(
    `Reopen: ${A} was open but not shown, so it has been closed; open it again to show it`,
  );
  await expectTabs(page, ["[B.md]"]);
  await reopen(page);
  await expectTabs(page, ["B.md", "[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  const model = await rust(page);
  expect(model.reopens).toEqual([A, A]);
  expect(model.documents.map((doc) => doc.path)).toEqual([B, A]);
});

test("with no tab closed, the status line says so; an untitled tab closed with Don't Save can't come back, and one saved can", async ({
  page,
}) => {
  errors = await start(page);
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  await expect(emptyState(page)).toBeVisible();
  expect((await rust(page)).reopens).toEqual(["none"]);

  await newTab(page);
  await typeAtEnd(page, "draft");
  await answer(page, "discard");
  await closeButton(page, "Untitled").click();
  await expect(emptyState(page)).toBeVisible();
  expect(await waitForQuestions(page, 1)).toEqual(["Untitled"]);
  await reopen(page);
  await expect(status(page)).toHaveText(NONE_LEFT);
  await expect(emptyState(page)).toBeVisible();

  // Saved As a file, it has one, so it comes back.
  const N = "/fake/N.md";
  await newTab(page);
  await typeAtEnd(page, "named");
  await savePick(page, N);
  await page.keyboard.press("Control+Shift+S");
  await expectSaved(status(page), 5);
  await closeButton(page, "N.md").click();
  await expect(emptyState(page)).toBeVisible();
  await reopen(page);
  await expectTabs(page, ["[N.md]"]);
  await expect(lines(page).first()).toHaveText("named");
  expect((await rust(page)).reopens).toEqual(["none", "none", N]);
  // The first tab in an empty window has the focus too, so typing goes
  // straight into it.
  await expect.poll(async () => (await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("!");
  await expect(lines(page).first()).toHaveText("!named");
});

test("a reopen Rust refuses says why, and the next one works", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => (window.rustModel.reject = "reopen_closed"));
  await reopen(page);
  await expect(status(page)).toHaveText(
    "Reopen failed: Error: reopen_closed was refused",
  );
  await expectTabs(page, ["[B.md]"]);
  await reopen(page);
  await expectTabs(page, ["[A.md]", "B.md"]);
  expect((await rust(page)).reopens).toEqual([A]);
});

test.describe("races", () => {
  test("a reopen whose reply is late: the user types, then opens a file, which waits; the reopened tab goes where it was, and nothing typed is lost", async ({
    page,
  }) => {
    errors = await start(page, { files: FOUR });
    for (const path of [A, B, C]) await openTab(page, path);
    await tab(page, "B.md").click();
    await closeButton(page, "B.md").click();
    await expectTabs(page, ["A.md", "[C.md]"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    await typeAtEnd(page, "!");
    await expect(marker(page)).toBeVisible();
    await open(page, D);
    await settle(page);
    // The open waits for the reopen.
    expect((await rust(page)).openPicks).toEqual([D]);
    await expectTabs(page, ["A.md", "[C.md •]"]);

    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md", "B.md", "C.md •", "[D.md]"]);
    await expect(label(page)).toHaveAttribute("title", D);
    await tab(page, "B.md").click();
    await expect(lines(page).first()).toHaveText("Original B");
    await expect(marker(page)).toBeHidden();
    await tab(page, "C.md").click();
    await expect(lines(page).first()).toHaveText("Original C!");
    await expect(marker(page)).toBeVisible();
    await expect.poll(async () => (await rust(page)).tabs).toEqual([1, 4, 3, 5]);
    expect((await rust(page)).files).toEqual(FOUR);
  });

  test("a reopen whose late reply is a file open again: the user types in that tab, saves it as another file and switches away; its tab becomes active, nothing typed is lost, and the file isn't reopened after", async ({
    page,
  }) => {
    errors = await start(page, { files: FOUR });
    for (const path of [A, B, C]) await openTab(page, path);
    await closeButton(page, "A.md").click();
    await openTab(page, A);
    await tab(page, "B.md").click();
    await expectTabs(page, ["[B.md]", "C.md", "A.md"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    // Rust has taken A off its list, and given back A's document, late.
    await tab(page, "A.md").click();
    await typeAtEnd(page, "!");
    await savePick(page, D);
    await page.keyboard.press("Control+Shift+S");
    await expect(label(page)).toHaveAttribute("title", D);
    await tab(page, "C.md").click();
    await typeAtEnd(page, "?");
    await expectTabs(page, ["B.md", "[C.md •]", "D.md"]);

    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["B.md", "C.md •", "[D.md]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    await expect(marker(page)).toBeHidden();
    await tab(page, "C.md").click();
    await expect(lines(page).first()).toHaveText("Original C?");
    await reopen(page);
    await expect(status(page)).toHaveText(NONE_LEFT);
    await expectTabs(page, ["B.md", "[C.md •]", "D.md"]);
    const model = await rust(page);
    expect(model.reopens).toEqual([A, "none"]);
    expect(model.files).toEqual({ ...FOUR, [D]: "Original A!\n" });
  });

  test("a reopen whose late reply is a file open again, with that tab's close asked for meanwhile: the close waits and asks; Cancel keeps the tab and its text, and once it is closed the file comes back", async ({
    page,
  }) => {
    errors = await start(page);
    await openTab(page, A);
    await openTab(page, B);
    await closeButton(page, "A.md").click();
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await tab(page, "B.md").click();
    await expectTabs(page, ["[B.md]", "A.md •"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    await answer(page, "cancel", "discard");
    await closeButton(page, "A.md").click();
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);
    await expectTabs(page, ["[B.md]", "A.md •"]);

    // The reopen first: A's tab becomes active. Then the close asks.
    await page.evaluate(() => window.rustModel.release());
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expectTabs(page, ["B.md", "[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect((await rust(page)).closes).toEqual([{ openId: 1, result: "ok" }]);

    // Closed with Don't Save, A is on the list again, and comes back as
    // its file has it.
    await closeButton(page, "A.md").click();
    await expectTabs(page, ["[B.md]"]);
    await reopen(page);
    await expectTabs(page, ["B.md", "[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await reopen(page);
    await expect(status(page)).toHaveText(NONE_LEFT);
    const model = await rust(page);
    expect(model.reopens).toEqual([A, A, "none"]);
    expect(model.files).toEqual(FILES);
  });

  test("a window close asked for while a reopen's reply is late waits, then asks about the tabs there are then", async ({
    page,
  }) => {
    // With no unsaved text kept, as on a full disk, so the close asks.
    errors = await start(page, { init: [controlCalls, fullDisk] });
    await openTab(page, A);
    await openTab(page, B);
    await closeButton(page, "A.md").click();
    await typeAtEnd(page, "?");
    await expectTabs(page, ["[B.md •]"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);
    expect((await rust(page)).closeAnswers).toEqual([]);

    await page.evaluate(() => window.rustModel.release());
    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    expect(model.questions).toEqual(["B.md"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
    expect(model.closed).toBe(false);
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B?");
    expect(model.files).toEqual(FILES);
  });

  test("a reopen pressed while a tab's close is still on its way to Rust waits for it, and reopens that tab", async ({
    page,
  }) => {
    errors = await start(page);
    await openTab(page, A);
    await openTab(page, B);
    await page.evaluate(() => (window.rustModel.defer = "close_document"));
    await closeButton(page, "B.md").click();
    await page.waitForFunction(() => window.rustModel.defer === null);
    await reopen(page);
    await settle(page);
    // B has nothing unsaved, so it stays until Rust has read its file and
    // closed it; the reopen waits for that.
    await expectTabs(page, ["A.md", "[B.md]"]);
    expect((await rust(page)).reopens).toEqual([]);
    expect((await rust(page)).closedTabs).toEqual([]);

    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["A.md", "[B.md]"]);
    const model = await rust(page);
    expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
    expect(model.reopens).toEqual([B]);
  });

  test("a reopen pressed while a tab's close is asking about its unsaved changes waits; Cancel keeps that tab, and the reopen brings back the one closed before", async ({
    page,
  }) => {
    errors = await start(page);
    for (const path of [A, B, C]) await openTab(page, path);
    await closeButton(page, "A.md").click();
    await typeAtEnd(page, "!");
    await expectTabs(page, ["B.md", "[C.md •]"]);

    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await answer(page, "cancel");
    await closeButton(page, "C.md").click();
    expect(await waitForQuestions(page, 1)).toEqual(["C.md"]);
    await reopen(page);
    await settle(page);
    expect((await rust(page)).reopens).toEqual([]);

    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md]", "B.md", "C.md •"]);
    await tab(page, "C.md").click();
    await expect(lines(page).first()).toHaveText("Original C!");
    const model = await rust(page);
    expect(model.reopens).toEqual([A]);
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect(model.files).toEqual(FILES);
  });

  test("Ctrl+Shift+T twice before the first reply: each tab comes back in turn, where it was", async ({
    page,
  }) => {
    errors = await start(page);
    for (const path of [A, B, C]) await openTab(page, path);
    await closeButton(page, "A.md").click();
    await closeButton(page, "C.md").click();
    await expectTabs(page, ["[B.md]"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    await reopen(page);
    await settle(page);
    expect((await rust(page)).reopens).toEqual([C]);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md]", "B.md", "C.md"]);
    expect((await rust(page)).reopens).toEqual([C, A]);
    await expect.poll(async () => (await rust(page)).tabs).toEqual([5, 2, 4]);
  });

  test("Ctrl+Shift+T twice before the first reply, which is a file open again: its tab becomes active, then the one closed before it comes back where it was", async ({
    page,
  }) => {
    errors = await start(page, { files: FOUR });
    for (const path of [A, B, C, D]) await openTab(page, path);
    await closeButton(page, "A.md").click();
    await closeButton(page, "B.md").click();
    await openTab(page, B);
    await tab(page, "C.md").click();
    await typeAtEnd(page, "?");
    await expectTabs(page, ["[C.md •]", "D.md", "B.md"]);

    await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
    await reopen(page);
    await waitForCount(page, "reopens", 1);
    await reopen(page);
    await settle(page);
    expect((await rust(page)).reopens).toEqual([B]);
    await expectTabs(page, ["[C.md •]", "D.md", "B.md"]);

    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md]", "C.md •", "D.md", "B.md"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await tab(page, "C.md").click();
    await expect(lines(page).first()).toHaveText("Original C?");
    const model = await rust(page);
    expect(model.reopens).toEqual([B, A]);
    expect(model.documents).toHaveLength(4);
    expect(model.files).toEqual(FOUR);
  });
});
