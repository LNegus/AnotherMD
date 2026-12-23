import { expect, type Page, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  closeButton,
  expectTabs,
  FILES,
  label,
  lines,
  newTab,
  openTab,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { controlCalls, DISK_FULL, fullDisk } from "./appKeep.ts";
import { rust, type SaveChoice } from "./rust.ts";

// Tabs in the App: closing the window, or quitting, with several tabs
// whose unsaved text can't be kept. Rust passes the request on (its close
// notice, which the model's `requestClose()` stands in for). The App keeps
// each unsaved tab's text and closes without asking
// (e2e/keepClose.spec.ts), and asks only about a tab whose text couldn't
// be kept. So here every keep fails, as on a full disk, and the App asks
// about each tab with unsaved changes in turn, in tab order, showing each
// one while asking: Save (Save As for an untitled tab), Don't Save or
// Cancel. Cancel, or a save that fails or is cancelled, at any point stops
// the close and closes nothing, and tabs saved already stay saved. The
// window closes only once every unsaved tab is answered. Every tab is
// read-only from the start of the close, not only from its own answer as
// it once was, until the window has gone, or the close is stopped. With no
// unsaved tab, it closes without asking.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const DRAFT = "/fake/Draft.md";
const STAYS = "The window stays open, and the unsaved changes are still here.";
/** What a tab asked about says, until its answer says something else. */
const NOT_KEPT = `The unsaved changes couldn't be kept: ${DISK_FULL}`;

/**
 * Three tabs: A with "!" typed, B unedited and active, and an untitled tab
 * with "Draft" typed.
 */
async function threeTabs(page: Page) {
  errors = await start(page, { init: [controlCalls, fullDisk] });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await newTab(page);
  await typeAtEnd(page, "Draft");
  await tab(page, "B.md").click();
  await expectTabs(page, ["A.md •", "[B.md]", "Untitled •"]);
  await expect
    .poll(async () => (await rust(page)).documents.map((d) => d.modified))
    .toEqual([true, false, true]);
}

/** Rust's close request, which the App is told of. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

type First = "save" | "save fails" | "discard" | "cancel";
type Second = "save" | "save fails" | "Save As cancelled" | "discard" | "cancel";

const FIRSTS: First[] = ["save", "save fails", "discard", "cancel"];
const SECONDS: Second[] = [
  "save",
  "save fails",
  "Save As cancelled",
  "discard",
  "cancel",
];

/** What each answer stands for in the model. */
const choice = (a: First | Second): SaveChoice =>
  a === "discard" ? "discard" : a === "cancel" ? "cancel" : "save";

const combos: [First, Second | null][] = FIRSTS.flatMap((first) =>
  first === "save" || first === "discard"
    ? SECONDS.map((second): [First, Second | null] => [first, second])
    : [[first, null]],
);

for (const [first, second] of combos) {
  const name = second
    ? `A: ${first}, then the untitled tab: ${second}`
    : `A: ${first}`;
  test(`closing the window with two unsaved tabs of three, ${name}`, async ({
    page,
  }) => {
    await threeTabs(page);
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await answer(page, choice(first), ...(second ? [choice(second)] : []));
    await requestClose(page);

    // A is asked about first, shown while asked.
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expectTabs(page, ["[A.md •]", "B.md", "Untitled •"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    await expect
      .poll(async () => (await rust(page)).title)
      .toBe("• A.md — AnotherMD");
    if (first === "save fails")
      await page.evaluate(
        () => (window.rustModel.failNextWrite = "Permission denied"),
      );
    if (second) await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await page.evaluate(() => window.rustModel.release());

    if (second) {
      // Then the untitled tab, shown while asked; B, unedited, is skipped.
      expect(await waitForQuestions(page, 2)).toEqual(["A.md", "Untitled"]);
      await expectTabs(page, [
        first === "save" ? "A.md" : "A.md •",
        "B.md",
        "[Untitled •]",
      ]);
      await expect(lines(page).first()).toHaveText("Draft");
      await expect
        .poll(async () => (await rust(page)).title)
        .toBe("• Untitled — AnotherMD");
      if (second === "save" || second === "save fails")
        await savePick(page, DRAFT);
      if (second === "Save As cancelled") await savePick(page, null);
      if (second === "save fails")
        await page.evaluate(
          () => (window.rustModel.failNextWrite = "Permission denied"),
        );
      await page.evaluate(() => window.rustModel.release());
    }

    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    const closes =
      (first === "save" || first === "discard") &&
      (second === "save" || second === "discard");
    expect(model.closeAnswers).toEqual([{ request: 1, close: closes }]);
    expect(model.closed).toBe(closes);
    expect(model.questions).toEqual(second ? ["A.md", "Untitled"] : ["A.md"]);
    // Nothing is closed in Rust: the window takes every document with it.
    expect(model.closes).toEqual([]);
    expect(model.files).toEqual({
      ...FILES,
      ...(first === "save" ? { [A]: "Original A!\n" } : {}),
      ...(second === "save" ? { [DRAFT]: "Draft" } : {}),
    });

    if (closes) {
      // Read-only until the window has gone: nothing typed now is lost
      // with it.
      await tab(page, "B.md").click();
      await typeAtEnd(page, "lost?");
      await expect(lines(page).first()).toHaveText("Original B");
      return;
    }

    // Stopped: every tab stays, with its text, the tab asked about last is
    // shown and says why, and every tab can change again.
    const stoppedAt = second ? "Untitled" : "A.md";
    const why: Record<First | Second, string> = {
      save: "",
      discard: "",
      // Cancel says why the tab was asked about.
      cancel: `${NOT_KEPT}. ${STAYS}`,
      "save fails":
        second === "save fails"
          ? `Save As failed: ${DRAFT}: Permission denied. ${STAYS}`
          : `Save failed: ${A}: Permission denied. ${STAYS}`,
      "Save As cancelled": `Save As cancelled: nothing was written. ${STAYS}`,
    };
    await expect(status(page)).toHaveText(why[second ?? first]);
    await expectTabs(page, [
      first === "save" ? "A.md" : "A.md •",
      "B.md",
      "Untitled •",
    ].map((t) => (t.startsWith(stoppedAt) ? `[${t}]` : t)));
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText(
      stoppedAt === "A.md" ? "Original A!+" : "Draft+",
    );
    await tab(page, "B.md").click();
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText("Original B+");
    expect((await rust(page)).closed).toBe(false);
  });
}

test("with no unsaved tab, the window closes without asking", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await newTab(page);
  // Edited, then undone back to the text as opened: nothing unsaved.
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+z");
  await expectTabs(page, ["[A.md]", "B.md", "Untitled"]);
  await requestClose(page);
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  const model = await rust(page);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(model.questions).toEqual([]);
  expect(model.files).toEqual(FILES);
});

test("after a Cancel on the second tab, the next close asks again from the first", async ({
  page,
}) => {
  await threeTabs(page);
  await answer(page, "discard", "cancel");
  await requestClose(page);
  await waitForCount(page, "closeAnswers", 1);
  expect((await rust(page)).closeAnswers).toEqual([
    { request: 1, close: false },
  ]);
  await expectTabs(page, ["A.md •", "B.md", "[Untitled •]"]);

  // A's Don't Save didn't drop it: asked again, Save, then Don't Save.
  await answer(page, "save", "discard");
  await requestClose(page);
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "Untitled", "A.md", "Untitled"]);
  expect(model.closeAnswers).toEqual([
    { request: 1, close: false },
    { request: 2, close: true },
  ]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
});

test("while the second tab is asked about, no tab can change; after Cancel, each can", async ({
  page,
}) => {
  await threeTabs(page);
  await answer(page, "discard", "cancel");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await requestClose(page);
  await waitForQuestions(page, 1);
  await page.evaluate(() => {
    window.rustModel.hold = "ask_to_save";
    window.rustModel.release();
  });
  await waitForQuestions(page, 2);
  await expectTabs(page, ["A.md •", "B.md", "[Untitled •]"]);
  // The untitled tab, asked about; A, answered Don't Save; B, unasked.
  await typeAtEnd(page, "x");
  await expect(lines(page).first()).toHaveText("Draft");
  for (const [name, text] of [
    ["A.md", "Original A!"],
    ["B.md", "Original B"],
  ]) {
    await tab(page, name).click();
    await typeAtEnd(page, "x");
    await expect(lines(page).first()).toHaveText(text);
  }

  await page.evaluate(() => window.rustModel.release());
  await waitForCount(page, "closeAnswers", 1);
  for (const [name, text] of [
    ["A.md", "Original A!"],
    ["B.md", "Original B"],
    ["Untitled", "Draft"],
  ]) {
    await tab(page, name).click();
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText(`${text}+`);
  }
  const model = await rust(page);
  expect(model.closed).toBe(false);
  expect(model.files).toEqual(FILES);
});

test.describe("an action asked for while the window close is asking waits its turn", () => {
  test("an Open doesn't happen once the window closes", async ({ page }) => {
    await threeTabs(page);
    await answer(page, "discard", "discard");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await requestClose(page);
    await waitForQuestions(page, 1);
    // Open while A's question is up: the dialog would come with its call.
    await page.evaluate(
      (C) => window.rustModel.openPicks.push(C),
      "/fake/C.md",
    );
    await page.keyboard.press("Control+o");
    await settle(page);
    await page.evaluate(() => window.rustModel.release());
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    await settle(page);
    // The window took the three tabs; the Open never reached Rust.
    const model = await rust(page);
    expect(model.openPicks).toEqual(["/fake/C.md"]);
    expect(model.documents).toHaveLength(3);
    await expectTabs(page, ["A.md •", "B.md", "[Untitled •]"]);
  });

  test("an Open happens once the close is stopped", async ({ page }) => {
    await threeTabs(page);
    await answer(page, "cancel");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await requestClose(page);
    await waitForQuestions(page, 1);
    await page.evaluate(
      (C) => window.rustModel.openPicks.push(C),
      "/fake/C.md",
    );
    await page.keyboard.press("Control+o");
    await page.evaluate(() => window.rustModel.release());
    await expect(label(page)).toHaveAttribute("title", "/fake/C.md");
    await expectTabs(page, ["A.md •", "B.md", "Untitled •", "[C.md]"]);
    expect((await rust(page)).closeAnswers).toEqual([
      { request: 1, close: false },
    ]);
  });

  test("a close request while a tab's close question is up waits for it, then asks about the tabs left", async ({
    page,
  }) => {
    await threeTabs(page);
    await answer(page, "discard", "discard");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await closeButton(page, "A.md").click();
    await waitForQuestions(page, 1);
    await requestClose(page);
    await settle(page);
    expect((await rust(page)).questions).toEqual(["A.md"]);
    await page.evaluate(() => window.rustModel.release());
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    const model = await rust(page);
    // A was closed by its button; the window asked about the untitled tab.
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect(model.questions).toEqual(["A.md", "Untitled"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.files).toEqual(FILES);
  });

  test("a close request while a tab's Save is in flight waits for it, and asks about what is still unsaved", async ({
    page,
  }) => {
    await threeTabs(page);
    await tab(page, "A.md").click();
    await page.evaluate(() => (window.rustModel.defer = "save_file"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await answer(page, "discard");
    await requestClose(page);
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);
    await page.evaluate(() => window.rustModel.resume());
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    const model = await rust(page);
    // A was saved by its Save, so only the untitled tab was asked about.
    expect(model.questions).toEqual(["Untitled"]);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  });
});

test("if the second question can't be asked, nothing closes, the App doesn't answer, and every tab can change", async ({
  page,
}) => {
  await threeTabs(page);
  await answer(page, "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await requestClose(page);
  await waitForQuestions(page, 1);
  await page.evaluate(() => {
    window.rustModel.reject = "ask_to_save";
    window.rustModel.release();
  });
  await expect(status(page)).toHaveText(
    "Couldn't ask about the unsaved changes: Error: ask_to_save was refused. Close the window again to close it without saving.",
  );
  await settle(page);
  let model = await rust(page);
  // No answer: Rust asks itself at the next request.
  expect(model.closeAnswers).toEqual([]);
  expect(model.closed).toBe(false);
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "here",
  );
  for (const [name, text] of [
    ["A.md", "Original A!"],
    ["B.md", "Original B"],
    ["Untitled", "Draft"],
  ]) {
    await tab(page, name).click();
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText(`${text}+`);
  }
  model = await rust(page);
  expect(model.closed).toBe(false);
  expect(model.files).toEqual(FILES);
});
