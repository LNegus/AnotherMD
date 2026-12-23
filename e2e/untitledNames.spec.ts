import { expect, type Page, test } from "@playwright/test";
import { controlCalls, DISK_FULL, failKeepsOf } from "./appKeep.ts";
import {
  answer,
  closeButton,
  expectTabs,
  label,
  lines,
  newTab,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { rust, UNSAVED_FOLDER } from "./rust.ts";
import { expectTold } from "./tabBar.ts";

// An untitled tab's name as Rust gives it, in the App on the model of the
// Rust commands (e2e/rust.ts). The tab bar numbers untitled tabs
// (`Untitled 2`), and Rust hears the numbers with the tabs (`set_tabs`),
// which can be late. The question about a tab's unsaved changes is named
// by the number its close gives, so it never calls `Untitled 2` by the
// other tab's name, whatever Rust has heard; Rust's own messages about a
// document start with its numbered name, and a tab that leaves the tabs as
// it closes keeps it, so what its close meets names it too. A message
// about one tab may be shown in another's status line, so the name is all
// that says which it is about. In every order, no text is lost, and only
// the tab asked about closes.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const defer = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.defer = command), command);
const hold = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.hold = command), command);
const reject = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.reject = command), command);
const resume = (page: Page) => page.evaluate(() => window.rustModel.resume());
const release = (page: Page) => page.evaluate(() => window.rustModel.release());

/** The untitled documents' numbers as Rust has them, by id. */
const numbers = async (page: Page) =>
  Object.fromEntries(
    (await rust(page)).documents
      .filter(({ path, number }) => path === null && number !== undefined)
      .map(({ id, number }) => [id, number]),
  );

/** The trouble notices Rust has sent, by their messages. */
const troubles = async (page: Page) =>
  (await rust(page)).notices
    .filter((notice) => (notice as { kind?: string }).kind === "trouble")
    .map((notice) => (notice as { message: string }).message);

/** Rust's close request, which the App is told of. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/**
 * `Untitled`, with `first` typed and kept, and Rust told of it; `init` runs
 * in the page before the App starts.
 */
async function startUntitled(page: Page, init?: () => void) {
  const errors = await start(page, init ? { init } : {});
  await newTab(page);
  await typeAtEnd(page, "first");
  await expectTabs(page, ["[Untitled •]"]);
  await expectTold(page, [1], 1);
  await waitForCount(page, "keeps", 1);
  return errors;
}

/** New: `Untitled 2`, with `second` typed in it. */
async function second(page: Page) {
  await newTab(page);
  await typeAtEnd(page, "second");
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
}

const CANCELLED =
  "Cancelled. The tab stays open, and the unsaved changes are still here.";

// Rust's word of the tabs with Untitled 2 in them: still on its way
// (deferred), never to come (refused), or heard, its reply on its way (held).
for (const late of ["deferred", "refused", "held"] as const)
  test(`Untitled 2 closed while Rust's word of its number is ${late}, with Untitled open too: the question names Untitled 2, and Don't Save closes only it`, async ({
    page,
  }) => {
    errors = await startUntitled(page);
    await { deferred: defer, refused: reject, held: hold }[late](
      page,
      "set_tabs",
    );
    await second(page);
    const heard = late === "held" ? { 2: 2 } : {};
    expect(await numbers(page)).toEqual(heard);

    await answer(page, "cancel", "discard");
    await closeButton(page, "Untitled 2").click();
    expect(await waitForQuestions(page, 1)).toEqual(["Untitled 2"]);
    await expect(status(page)).toHaveText(CANCELLED);
    await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
    await expect(label(page)).toHaveAttribute("title", "Untitled 2");
    await expect(lines(page).first()).toHaveText("second");
    // Rust's record is as it was: only the question has the number.
    expect(await numbers(page)).toEqual(heard);
    expect((await rust(page)).title).toBe(
      late === "held" ? "• Untitled 2 — AnotherMD" : "• Untitled — AnotherMD",
    );

    await closeButton(page, "Untitled 2").click();
    expect(await waitForQuestions(page, 2)).toEqual([
      "Untitled 2",
      "Untitled 2",
    ]);
    // Don't Save waits for Rust to hear the tabs without it, then closes.
    if (late === "deferred") await resume(page);
    if (late === "held") await release(page);
    await waitForCount(page, "closes", 1);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("first");
    const model = await rust(page);
    expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
    expect(model.documents.map(({ id }) => id)).toEqual([1]);
    expect(model.writes).toEqual([]);
    expect(model.kept.map(({ text }) => text)).toEqual(["first"]);
    await expect
      .poll(async () => (await rust(page)).title)
      .toBe("• Untitled — AnotherMD");
  });

test("the window closing while Rust has yet to hear of Untitled 2's number: its text can't be kept, and the question names it as the bar does", async ({
  page,
}) => {
  errors = await startUntitled(page, controlCalls);
  await defer(page, "set_tabs");
  await second(page);
  await failKeepsOf(page, 2);
  await answer(page, "cancel");

  await requestClose(page);
  await waitForCount(page, "closeAnswers", 1);
  let model = await rust(page);
  expect(model.questions).toEqual(["Untitled 2"]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.closed).toBe(false);
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expect(status(page)).toHaveText(
    `The unsaved changes couldn't be kept: ${DISK_FULL}. The window stays open, and the unsaved changes are still here.`,
  );
  expect(await numbers(page)).toEqual({});

  await resume(page);
  await expect.poll(() => numbers(page)).toEqual({ 2: 2 });
  for (const [name, text] of [
    ["Untitled 2", "second"],
    ["Untitled", "first"],
  ]) {
    await tab(page, name).click();
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText(`${text}+`);
  }
  model = await rust(page);
  expect(model.closes).toEqual([]);
  expect(model.writes).toEqual([]);
});

test("a keep of Untitled 2 that fails is said with its own name, not the other tab's", async ({
  page,
}) => {
  errors = await startUntitled(page);
  await second(page);
  await expectTold(page, [1, 2], 2);
  await page.evaluate(() => {
    window.rustModel.failNextKeep = "No space left on device (os error 28)";
  });
  await typeAtEnd(page, "!");
  await expect(status(page)).toHaveText(
    `The unsaved changes aren't being kept: Untitled 2: its unsaved text couldn't be kept in ${UNSAVED_FOLDER}: No space left on device (os error 28)`,
  );
  await tab(page, "Untitled").click();
  await expect(status(page)).toHaveText("");
  expect((await rust(page)).kept.map(({ text }) => text)).toEqual(["first"]);
});

for (const late of [false, true])
  test(`Don't Save on Untitled 2${late ? ", made before Rust has heard its number," : ""} whose kept copy can't be removed: the other tab's status line names Untitled 2`, async ({
    page,
  }) => {
    errors = await startUntitled(page);
    if (late) await defer(page, "set_tabs");
    await second(page);
    await waitForCount(page, "keeps", 2);
    await page.evaluate(() => (window.rustModel.failRemoves = true));

    await answer(page, "discard");
    await closeButton(page, "Untitled 2").click();
    expect(await waitForQuestions(page, 1)).toEqual(["Untitled 2"]);
    if (late) await resume(page);
    await waitForCount(page, "closes", 1);
    await expectTabs(page, ["[Untitled •]"]);
    // Told as the close ends, in the tab shown now, which isn't the one
    // it is about.
    const said =
      /^Untitled 2: as its tab closed, the copy AnotherMD kept of its unsaved text, in \/data\/unsaved, was to go, but /;
    await expect(status(page)).toHaveText(said);
    const told = await troubles(page);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(said);
    await expect(lines(page).first()).toHaveText("first");
    const model = await rust(page);
    expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
    expect(model.writes).toEqual([]);
    // Left where it is, as the message says, beside Untitled's own.
    expect(model.kept.map(({ text }) => text).sort()).toEqual([
      "first",
      "second",
    ]);
  });

test("Don't Save on Untitled 2, then New before its close reaches Rust: the new tab, Untitled 2 too, keeps its text, and only the old one closes", async ({
  page,
}) => {
  errors = await startUntitled(page);
  await second(page);
  await waitForCount(page, "keeps", 2);
  await page.evaluate(() => (window.rustModel.failRemoves = true));
  await defer(page, "close_document");

  await answer(page, "discard");
  await closeButton(page, "Untitled 2").click();
  expect(await waitForQuestions(page, 1)).toEqual(["Untitled 2"]);
  await expectTabs(page, ["[Untitled •]"]);
  // The number is free in the bar again, while Rust still has the
  // document closing.
  await newTab(page);
  await typeAtEnd(page, "third");
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
  await expectTold(page, [1, 3], 3);
  expect(await numbers(page)).toEqual({ 2: 2, 3: 2 });

  await resume(page);
  await waitForCount(page, "closes", 1);
  // About the tab that closed, as it says.
  await expect(status(page)).toHaveText(
    /^Untitled 2: as its tab closed, the copy AnotherMD kept of its unsaved text/,
  );
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
  await expect(lines(page).first()).toHaveText("third");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("first");
  const model = await rust(page);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  expect(model.documents.map(({ id }) => id)).toEqual([1, 3]);
  expect(model.writes).toEqual([]);
  await expect
    .poll(async () =>
      (await rust(page)).kept.map(({ text }) => text).sort(),
    )
    .toEqual(["first", "second", "third"]);
});
