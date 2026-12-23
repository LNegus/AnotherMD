import { expect, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  C,
  closeButton,
  expectOffered,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
  open,
  openTab,
  prompt,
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

// Tabs in the App: replies that arrive late, in the order the other tab
// specs don't try. A reply held (`hold`) has changed Rust's state and not
// yet come back; a call deferred (`defer`) hasn't reached Rust yet
// (e2e/rust.ts). In each, no tab's text is lost or written to another
// tab's file, and nothing closes unasked.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const DRAFT = "/fake/Draft.md";

test("closing a tab: Rust forgets its document only once its reply to the tabs without it is back, and New waits for that", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await waitForCount(page, "tabsSet", 2);

  await page.evaluate(() => (window.rustModel.hold = "set_tabs"));
  await closeButton(page, "B.md").click();
  await waitForCount(page, "tabsSet", 3);
  // B has nothing unsaved, so it stays until Rust has read its file and
  // closed it. New, asked for meanwhile, waits for the tabs to be told.
  await page.keyboard.press("Control+n");
  await settle(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  let model = await rust(page);
  expect(model.tabsSet.at(-1)).toEqual({
    ids: [1],
    active: 1,
    numbered: [],
    result: "ok",
  });
  expect(model.closes).toEqual([]);
  expect(model.documents).toHaveLength(2);

  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["A.md", "[Untitled]"]);
  await waitForCount(page, "closes", 1);
  model = await rust(page);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  // The title went from B to A, never through a closed document or none.
  expect(model.titles).not.toContain("AnotherMD");
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 3, path: null },
    ],
    tabs: [1, 3],
    active: 3,
    title: "Untitled — AnotherMD",
  });
});

test("a file opened again while its tab's close is on its way to Rust is read again once Rust has closed it", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await answer(page, "discard");
  await page.evaluate(() => (window.rustModel.defer = "close_document"));
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.waitForFunction(() => window.rustModel.defer === null);

  // Open A again while the close hasn't reached Rust, which still has A
  // open, and says so: the closed document isn't shown again, and the
  // open waits for the close.
  await open(page, A);
  await settle(page);
  let model = await rust(page);
  expect(model.openPicks).toEqual([]);
  expect(model.closes).toEqual([]);
  await expectTabs(page, ["[B.md]"]);
  // A changed on disk meanwhile: the open reads it.
  await page.evaluate((A) => (window.rustModel.files[A] = "Changed A\n"), A);

  await page.evaluate(() => window.rustModel.resume());
  await expect(label(page)).toHaveAttribute("title", A);
  await expectTabs(page, ["B.md", "[A.md]"]);
  await expect(lines(page).first()).toHaveText("Changed A");
  await expect(marker(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 2, path: B },
    { id: 3, path: A },
  ]);
  expect(model.writes).toEqual([]);
});

for (const untitled of [false, true]) {
  const name = untitled ? "Untitled" : "A.md";
  test(`${name}'s close answered Save after the user went to another tab and typed there saves only ${name}, to its own file`, async ({
    page,
  }) => {
    errors = await start(page);
    if (untitled) {
      await newTab(page);
      await typeAtEnd(page, "Draft");
    } else {
      await openTab(page, A);
      await typeAtEnd(page, "!");
    }
    await openTab(page, B);
    await answer(page, "save");
    if (untitled) await savePick(page, DRAFT);
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await closeButton(page, name).click();
    expect(await waitForQuestions(page, 1)).toEqual([name]);
    await expectTabs(page, [`[${name} •]`, "B.md"]);

    // The question's reply is on its way: the user goes to B and types.
    await tab(page, "B.md").click();
    await typeAtEnd(page, "?");
    await expect(lines(page).first()).toHaveText("Original B?");
    await page.evaluate(() => window.rustModel.release());

    // The asked tab is saved and closed; B stays shown, unsaved, as typed.
    await expectTabs(page, ["[B.md •]"]);
    await waitForCount(page, "closes", 1);
    await expect(lines(page).first()).toHaveText("Original B?");
    await expect(marker(page)).toBeVisible();
    const model = await rust(page);
    expect(
      model.writes.map(({ cmd, openId, contents, result }) => ({
        cmd,
        openId,
        contents,
        result,
      })),
    ).toEqual([
      untitled
        ? { cmd: "save_file_as", openId: 1, contents: "Draft", result: DRAFT }
        : { cmd: "save_file", openId: 1, contents: "Original A!\n", result: A },
    ]);
    expect(model.files).toEqual({
      ...FILES,
      ...(untitled ? { [DRAFT]: "Draft" } : { [A]: "Original A!\n" }),
    });
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect((await rustTabs(page)).title).toBe("• B.md — AnotherMD");
  });
}

test("one tab's Save reply held while another tab is edited and saved: each file gets its own tab's text, and each marker follows its own", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await tab(page, "A.md").click();
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);

  // A's reply is on its way. B is edited and saved meanwhile, at once.
  await tab(page, "B.md").click();
  await typeAtEnd(page, "?");
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 2);
  await expect(marker(page)).toBeHidden();
  await expectTabs(page, ["A.md •", "[B.md]"]);

  // A, typed into before its reply: its marker stays once the reply comes.
  await tab(page, "A.md").click();
  await typeAtEnd(page, "+");
  await page.evaluate(() => window.rustModel.release());
  await expectSaved(status(page), null);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(lines(page).first()).toHaveText("Original A!+");
  await expect(marker(page)).toBeVisible();

  const model = await rust(page);
  expect(
    model.writes.map(({ openId, contents, result }) => ({
      openId,
      contents,
      result,
    })),
  ).toEqual([
    { openId: 1, contents: "Original A!\n", result: A },
    { openId: 2, contents: "Original B??\n", result: B },
  ]);
  expect(model.files).toEqual({
    ...FILES,
    [A]: "Original A!\n",
    [B]: "Original B??\n",
  });
  await expect
    .poll(async () => (await rust(page)).documents.map((d) => d.modified))
    .toEqual([true, false]);
});

test("two tabs' close buttons pressed one after the other: each is asked about in turn, and Cancel on the first doesn't stop the second", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await openTab(page, C);
  await answer(page, "cancel", "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await closeButton(page, "B.md").click();
  // B's close waits for A's question.
  await settle(page);
  expect((await rust(page)).questions).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]", "B.md •", "C.md"]);

  await page.evaluate(() => window.rustModel.release());
  // A stays, as typed; B, shown while asked, goes, and C, to its right,
  // is shown.
  await expectTabs(page, ["A.md •", "[C.md]"]);
  await waitForCount(page, "closes", 1);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "B.md"]);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  expect(model.files).toEqual(FILES);
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
});

test("a window close asked for while Restore is asking about the tab it closes waits, then asks about the tabs there are once that tab has gone; the restore follows it", async ({
  page,
}) => {
  const offer = {
    id: 7,
    path: A,
    savedAt: Date.UTC(2026, 10, 9),
    contents: "A before\n",
  };
  // The start's look for recovery copies is slow to answer: the user opens
  // A, which offers its copy too (Not now), and edits A and B.
  // No unsaved text can be kept, as on a full disk, so the close asks.
  errors = await start(page, {
    offers: [offer],
    init: [
      () => {
        window.rustModel.hold = "recovery_offers";
      },
      controlCalls,
      fullDisk,
    ],
  });
  await openTab(page, A);
  await expectOffered(page, A);
  await prompt(page).getByRole("button", { name: "Not now" }).click();
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await expectTabs(page, ["A.md •", "[B.md •]"]);

  // The start's offer: Restore, which asks about A first.
  await answer(page, "discard", "cancel");
  await page.evaluate(() => window.rustModel.release());
  await expectOffered(page, A);
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await prompt(page).getByRole("button", { name: "Restore" }).click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);

  // The window close, while A's question is up, waits its turn.
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await settle(page);
  expect((await rust(page)).questions).toEqual(["A.md"]);

  // Don't Save: A closes. The close, asked for before the restore's own
  // turn, asks about B, the one tab with unsaved changes: Cancel. Then
  // A's copy is restored in a new tab.
  await page.evaluate(() => window.rustModel.release());
  await waitForCount(page, "closeAnswers", 1);
  await expectTabs(page, ["B.md •", "[A.md]"]);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "B.md"]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.closed).toBe(false);
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
  expect(model.files).toEqual({ ...FILES, [A]: "A before\n" });
  await expect(lines(page).first()).toHaveText("A before");
  await expect(marker(page)).toBeHidden();
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("Original B?");
});
