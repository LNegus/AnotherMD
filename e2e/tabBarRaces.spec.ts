import { expect, type Page, test } from "@playwright/test";
import {
  activeTab,
  answer,
  B,
  closeButton,
  expectTabs,
  label,
  lines,
  newTab,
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
import {
  dragOver,
  dragTo,
  expectTold,
  FIVE,
  startWithFive,
  tabBox,
  told,
} from "./tabBar.ts";

// Moving tabs and Ctrl+W against messages that arrive late, never or
// refused, in the App on the model of the Rust commands (e2e/rust.ts). A
// reply held (`hold`) has changed Rust's state and not yet come back; a
// call deferred (`defer`) hasn't reached Rust yet; a call refused
// (`reject`) never does. In each order, no tab's text is lost or written
// to another tab's file, nothing closes unasked, and Rust ends up with the
// tabs in the order the bar shows.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const hold = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.hold = command), command);
const defer = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.defer = command), command);
const reject = (page: Page, command: string) =>
  page.evaluate((command) => (window.rustModel.reject = command), command);
const release = (page: Page) => page.evaluate(() => window.rustModel.release());
const resume = (page: Page) => page.evaluate(() => window.rustModel.resume());

/** The session's files, for the tabs named by `letters`: `BCDEA`. */
const paths = (letters: string) =>
  [...letters].map((letter) => `/fake/${letter}.md`);

/** B has unsaved changes, and E is shown again. */
async function editB(page: Page) {
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await tab(page, "E.md").click();
  await expectTabs(page, ["A.md", "B.md •", "C.md", "D.md", "[E.md]"]);
}

for (const late of ["deferred", "held"] as const)
  test(`moves made while Rust's word of an earlier one is ${late}: it hears the last order, after the earlier one`, async ({
    page,
  }) => {
    errors = await startWithFive(page);
    const sets = (await rust(page)).tabsSet.length;
    await (late === "deferred" ? defer : hold)(page, "set_tabs");

    await dragTo(page, "A.md", "E.md");
    await expectTabs(page, ["B.md", "C.md", "D.md", "[E.md]", "A.md"]);
    // Two more moves while the first is on its way.
    await dragTo(page, "B.md", "D.md");
    await page.keyboard.press("Control+Shift+PageUp");
    await expectTabs(page, ["C.md", "D.md", "[E.md]", "B.md", "A.md"]);
    await settle(page);
    let model = await rust(page);
    expect(model.tabsSet).toHaveLength(late === "deferred" ? sets : sets + 1);

    await (late === "deferred" ? resume : release)(page);
    await expectTold(page, [3, 4, 5, 2, 1], 5);
    model = await rust(page);
    // The first order, then the last: the one between was never sent.
    expect(model.tabsSet.slice(sets)).toEqual([
      { ids: [2, 3, 4, 5, 1], active: 5, numbered: [], result: "ok" },
      { ids: [3, 4, 5, 2, 1], active: 5, numbered: [], result: "ok" },
    ]);
    expect(model.session?.tabs.map(({ path }) => path)).toEqual(paths("CDEBA"));
    expect(model.documents).toHaveLength(5);
    expect(model.writes).toEqual([]);
  });

test("a move Rust refuses to hear of stays in the bar, and the next change tells Rust the whole order", async ({
  page,
}) => {
  errors = await startWithFive(page);
  const sets = (await rust(page)).tabsSet.length;
  await page.evaluate(() => (window.rustModel.reject = "set_tabs"));

  await dragTo(page, "A.md", "E.md");
  await expectTabs(page, ["B.md", "C.md", "D.md", "[E.md]", "A.md"]);
  await settle(page);
  // Rust still has the old order, and nothing else changed.
  expect((await told(page)).tabs).toEqual([1, 2, 3, 4, 5]);
  expect((await rust(page)).tabsSet).toHaveLength(sets);
  await expect(lines(page)).toHaveText(["Original E", ""]);

  await page.keyboard.press("Control+1");
  await expectTold(page, [2, 3, 4, 5, 1], 2);
  expect((await told(page)).session).toEqual(paths("BCDEA"));
});

for (const choice of ["discard", "cancel", "save"] as const)
  test(`a tab moved while it is asked about, then answered ${choice}: it is closed or kept as answered, in its new place`, async ({
    page,
  }) => {
    errors = await startWithFive(page);
    await editB(page);
    await answer(page, choice);
    await hold(page, "ask_to_save");
    await tab(page, "B.md").click({ button: "middle" });
    expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
    await expectTabs(page, ["A.md", "[B.md •]", "C.md", "D.md", "E.md"]);

    // Moved with the mouse and with the keys while the question is up.
    await dragTo(page, "B.md", "D.md");
    await expectTabs(page, ["A.md", "C.md", "D.md", "[B.md •]", "E.md"]);
    await page.keyboard.press("Control+Shift+PageDown");
    await expectTabs(page, ["A.md", "C.md", "D.md", "E.md", "[B.md •]"]);
    // Read-only while it is asked about: nothing typed gets in.
    await page.keyboard.type("lost?");
    expect((await activeTab(page)).doc).toBe("Original B edited\n");

    await release(page);
    if (choice === "cancel") {
      await expectTabs(page, ["A.md", "C.md", "D.md", "E.md", "[B.md •]"]);
      await expect(lines(page)).toHaveText(["Original B edited", ""]);
      await expectTold(page, [1, 3, 4, 5, 2], 2);
      const model = await rust(page);
      expect(model.closes).toEqual([]);
      expect(model.writes).toEqual([]);
      return;
    }
    await expectTabs(page, ["A.md", "C.md", "D.md", "[E.md]"]);
    await waitForCount(page, "closes", 1);
    await expectTold(page, [1, 3, 4, 5], 5);
    const model = await rust(page);
    expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
    // Saved to its own file and no other, or not at all.
    expect(model.writes.map(({ openId, contents, result }) => [openId, contents, result])).toEqual(
      choice === "save" ? [[2, "Original B edited\n", B]] : [],
    );
    expect(model.files).toEqual({
      ...FIVE,
      [B]: choice === "save" ? "Original B edited\n" : "Original B\n",
    });
    expect(model.session?.tabs.map(({ path }) => path)).toEqual(paths("ACDE"));
  });

test("Ctrl+W, then another tab shown and typed in before the answer arrives: only the tab asked about closes, and the typing stays", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await answer(page, "discard");
  await hold(page, "ask_to_save");
  await page.keyboard.press("Control+w");
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);

  // On to C, and typing there, while B's question is still out.
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["A.md", "B.md •", "[C.md]", "D.md", "E.md"]);
  await typeAtEnd(page, " typed meanwhile");
  // A second Ctrl+W, on C, waits its turn behind B's.
  await answer(page, "cancel");
  await page.keyboard.press("Control+w");
  await settle(page);
  expect((await rust(page)).questions).toEqual(["B.md"]);

  await release(page);
  // B has gone, unsaved as answered. C was asked about in its turn, and
  // stays, with what was typed.
  expect(await waitForQuestions(page, 2)).toEqual(["B.md", "C.md"]);
  await expectTabs(page, ["A.md", "[C.md •]", "D.md", "E.md"]);
  await expect(lines(page)).toHaveText(["Original C typed meanwhile", ""]);
  await expectTold(page, [1, 3, 4, 5], 3);
  const model = await rust(page);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  expect(model.writes).toEqual([]);
  expect(model.files).toEqual(FIVE);
});

test("Ctrl+W pressed twice before the first answer: one tab is asked about and closed, not the next one too", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await answer(page, "discard");
  await hold(page, "ask_to_save");
  await page.keyboard.press("Control+w");
  await page.keyboard.press("Control+w");
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);

  await release(page);
  await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
  await waitForCount(page, "closes", 1);
  await settle(page);
  // The second press was for B, which had gone by its turn: C stays.
  await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
  const model = await rust(page);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  expect(model.questions).toEqual(["B.md"]);
});

test("Ctrl+W while the question can't be asked: the tab stays, with its text, and says why", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await typeAtEnd(page, " edited");
  await page.evaluate(() => (window.rustModel.reject = "ask_to_save"));
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("status")).toContainText(
    "Closing the tab stopped: couldn't ask about the unsaved changes",
  );
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md •]"]);
  await expect(lines(page)).toHaveText(["Original E edited", ""]);
  // Not read-only afterwards.
  await page.keyboard.type("!");
  await expect(lines(page)).toHaveText(["Original E edited!", ""]);
  expect((await rust(page)).closes).toEqual([]);
});

test("Ctrl+W while an open is on its way closes the tab that was showing when it was pressed, not the one the open shows", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await page.evaluate(() => {
    window.rustModel.files["/fake/F.md"] = "Original F\n";
    window.rustModel.openPicks.push("/fake/F.md");
    window.rustModel.hold = "open_file";
  });
  await page.keyboard.press("Control+o");
  await expect.poll(async () => (await rust(page)).documents.length).toBe(6);
  await page.keyboard.press("Control+w");
  await settle(page);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);

  await release(page);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[F.md]"]);
  await waitForCount(page, "closes", 1);
  await expectTold(page, [1, 2, 3, 4, 6], 6);
  expect((await rust(page)).closes).toEqual([{ openId: 5, result: "ok" }]);
  await expect(lines(page)).toHaveText(["Original F", ""]);
});

test("a tab opened under a drag ends the drag with nothing moved, and letting go afterwards does nothing", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await page.evaluate(
    () => (window.rustModel.files["/fake/F.md"] = "Original F\n"),
  );
  await dragOver(page, "A.md", "D.md");
  await expect(page.getByRole("tablist")).toHaveAttribute(
    "data-dragging",
    "true",
  );

  // The OS passes a file while the tab is in the air.
  expect(await page.evaluate(() => window.rustModel.pass("/fake/F.md"))).toBe(
    "told",
  );
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "E.md", "[F.md]"]);
  await expect(page.getByRole("tablist")).toHaveAttribute(
    "data-dragging",
    "false",
  );
  await page.mouse.up();
  await settle(page);
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "E.md", "[F.md]"]);
  await expectTold(page, [1, 2, 3, 4, 5, 6], 6);
  await expect(label(page)).toHaveAttribute("title", "/fake/F.md");
  // No tab is left drawn out of its place.
  expect(
    await page
      .locator(".tab")
      .evaluateAll((tabs) => tabs.filter((tab) => tab.style.transform).length),
  ).toBe(0);
});

test("a tab closing under a drag, its answer arriving late, ends the drag: the dragged tab isn't dropped at a place worked out for the old tabs", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await editB(page);
  await answer(page, "discard");
  await hold(page, "ask_to_save");
  await tab(page, "B.md").click({ button: "middle" });
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);

  await dragOver(page, "E.md", "A.md");
  await release(page);
  await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
  await page.mouse.up();
  await settle(page);
  await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
  await expectTold(page, [1, 3, 4, 5], 3);
  expect((await rust(page)).closes).toEqual([{ openId: 2, result: "ok" }]);
});

test("a move while its word to Rust is deferred, then a close: Rust hears the order with the tab, then without it, and only then forgets the document", async ({
  page,
}) => {
  errors = await startWithFive(page);
  const sets = (await rust(page)).tabsSet.length;
  await defer(page, "set_tabs");
  await dragTo(page, "A.md", "E.md");
  await tab(page, "C.md").click({ button: "middle" });
  // C has nothing unsaved, so it stays until Rust has heard of the tabs
  // without it, read its file and closed it.
  await settle(page);
  await expectTabs(page, ["B.md", "C.md", "D.md", "[E.md]", "A.md"]);
  let model = await rust(page);
  expect(model.tabsSet).toHaveLength(sets);
  expect(model.closes).toEqual([]);

  await resume(page);
  await waitForCount(page, "closes", 1);
  await expectTabs(page, ["B.md", "D.md", "[E.md]", "A.md"]);
  await expectTold(page, [2, 4, 5, 1], 5);
  model = await rust(page);
  expect(model.tabsSet.slice(sets)).toEqual([
    { ids: [2, 3, 4, 5, 1], active: 5, numbered: [], result: "ok" },
    { ids: [2, 4, 5, 1], active: 5, numbered: [], result: "ok" },
  ]);
  expect(model.closes).toEqual([{ openId: 3, result: "ok" }]);
  expect(model.session?.tabs.map(({ path }) => path)).toEqual(paths("BDEA"));
});

for (const choice of ["cancel", "discard"] as const)
  test(`tabs moved while the window's close asks about one, then answered ${choice}: nothing is dropped unasked`, async ({
    page,
  }) => {
    // With no unsaved text kept, as on a full disk, so the close asks.
    errors = await startWithFive(page, [controlCalls, fullDisk]);
    await editB(page);
    await answer(page, choice);
    await hold(page, "ask_to_save");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
    await expectTabs(page, ["A.md", "[B.md •]", "C.md", "D.md", "E.md"]);

    await page.keyboard.press("Control+Shift+PageUp");
    await dragTo(page, "E.md", "A.md");
    await expectTabs(page, ["[B.md •]", "E.md", "A.md", "C.md", "D.md"]);
    // Every tab is read-only while the window may be going.
    await page.keyboard.type("lost?");
    expect((await activeTab(page)).doc).toBe("Original B edited\n");

    await release(page);
    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    expect(model.closeAnswers).toEqual([
      { request: 1, close: choice === "discard" },
    ]);
    expect(model.closed).toBe(choice === "discard");
    expect(model.questions).toEqual(["B.md"]);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FIVE);
    await expectTold(page, [2, 5, 1, 3, 4], 2);
    if (choice === "discard") return;
    // Still open: B's text is there, and can be typed into again.
    await expectTabs(page, ["[B.md •]", "E.md", "A.md", "C.md", "D.md"]);
    await typeAtEnd(page, "!");
    await expect(lines(page)).toHaveText(["Original B edited!", ""]);
  });

for (const late of ["deferred", "held"] as const)
  test(`tabs moved while a reopen is ${late}: the reopened tab takes its old place among the tabs as they are then, and Rust hears that order`, async ({
    page,
  }) => {
    errors = await startWithFive(page);
    await tab(page, "B.md").click();
    await page.keyboard.press("Control+w");
    await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
    await waitForCount(page, "closes", 1);
    await (late === "deferred" ? defer : hold)(page, "reopen_closed");

    await page.keyboard.press("Control+Shift+T");
    // On its way: the tabs still move, by key and by dragging.
    await page.keyboard.press("Control+Shift+PageDown");
    await dragTo(page, "A.md", "E.md");
    await expectTabs(page, ["D.md", "[C.md]", "E.md", "A.md"]);
    await typeAtEnd(page, " edited");
    await settle(page);
    await expectTabs(page, ["D.md", "[C.md •]", "E.md", "A.md"]);

    await (late === "deferred" ? resume : release)(page);
    await expectTabs(page, ["D.md", "[B.md]", "C.md •", "E.md", "A.md"]);
    await expect(lines(page)).toHaveText(["Original B", ""]);
    await expect
      .poll(async () => (await told(page)).session)
      .toEqual(paths("DBCEA"));
    const model = await rust(page);
    expect(model.reopens).toEqual([B]);
    expect(model.writes).toEqual([]);
    await tab(page, "C.md").click();
    await expect(lines(page)).toHaveText(["Original C edited", ""]);
  });

test("Ctrl+W, then Ctrl+Shift+T before Rust has heard of the close: the tab closes, and then the same one comes back", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await defer(page, "close_document");
  await page.keyboard.press("Control+w");
  await page.keyboard.press("Control+Shift+T");
  await settle(page);
  // B has nothing unsaved, so it stays until Rust has read its file and
  // closed it; the reopen waits for that, and reopens nothing else.
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
  expect((await rust(page)).reopens).toEqual([]);
  expect((await rust(page)).closes).toEqual([]);

  await resume(page);
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
  const model = await rust(page);
  expect(model.reopens).toEqual([B]);
  expect(model.closes).toEqual([{ openId: 2, result: "ok" }]);
  await expect
    .poll(async () => (await told(page)).session)
    .toEqual(paths("ABCDE"));
});

test("a drag let go over another tab's close button closes nothing", async ({
  page,
}) => {
  errors = await startWithFive(page);
  const from = await tabBox(page, "A.md").boundingBox();
  const close = await tabBox(page, "E.md").locator(".tab-close").boundingBox();
  if (!from || !close) throw new Error("not drawn");
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + 12, y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, y);
  await page.mouse.move(close.x + close.width / 2, close.y + close.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await settle(page);
  await expect(page.locator('[role="tab"]')).toHaveCount(5);
  const model = await rust(page);
  expect(model.closes).toEqual([]);
  expect(model.documents).toHaveLength(5);
});

// Untitled tabs' numbers reach Rust with its word of the tabs
// (`set_tabs`), so they are as late as it is. Until it has heard, Rust
// names a tab as it last heard: plainly, if it has yet to hear its number.
// The question about a tab's unsaved changes doesn't wait: its close gives
// the number (e2e/untitledNames.spec.ts).

const title = async (page: Page) => (await rust(page)).title;

/** The untitled tabs' numbers as Rust has them, by document id. */
const numbers = async (page: Page) =>
  Object.fromEntries(
    (await rust(page)).documents
      .filter(({ path, number }) => path === null && number !== undefined)
      .map(({ id, number }) => [id, number]),
  );

/** One untitled tab, with `first` typed in it, and Rust told of it. */
async function startUntitled(page: Page) {
  const errors = await start(page);
  await newTab(page);
  await typeAtEnd(page, "first");
  await expectTabs(page, ["[Untitled •]"]);
  await expectTold(page, [1], 1);
  return errors;
}

for (const late of ["deferred", "held", "refused"] as const)
  test(`untitled tabs opened while Rust's word of the tabs is ${late}: it ends with each one's number, and titles the window as the bar names the tab`, async ({
    page,
  }) => {
    errors = await startUntitled(page);
    const sets = (await rust(page)).tabsSet.length;
    await { deferred: defer, held: hold, refused: reject }[late](
      page,
      "set_tabs",
    );

    await newTab(page);
    await typeAtEnd(page, "second");
    await newTab(page);
    await typeAtEnd(page, "third");
    // The bar and the toolbar never wait for Rust.
    await expectTabs(page, ["Untitled •", "Untitled 2 •", "[Untitled 3 •]"]);
    await expect(label(page)).toHaveAttribute("title", "Untitled 3");
    await settle(page);
    if (late === "deferred") await resume(page);
    if (late === "held") await release(page);

    await expectTold(page, [1, 2, 3], 3);
    await expect.poll(() => title(page)).toBe("• Untitled 3 — AnotherMD");
    expect(await numbers(page)).toEqual({ 2: 2, 3: 3 });
    const model = await rust(page);
    // One call at a time, each with the numbers of the tabs it names. A
    // refused call is never sent again: the next one has what it had.
    const one = { ids: [1, 2], active: 2, numbered: [[2, 2]], result: "ok" };
    const both = {
      ids: [1, 2, 3],
      active: 3,
      numbered: [
        [2, 2],
        [3, 3],
      ],
      result: "ok",
    };
    expect(model.tabsSet.slice(sets)).toEqual(
      late === "refused" ? [both] : [one, both],
    );
    expect(model.closes).toEqual([]);
    for (const [name, text] of [
      ["Untitled", "first"],
      ["Untitled 2", "second"],
      ["Untitled 3", "third"],
    ]) {
      await tab(page, name).click();
      await expect(lines(page).first()).toHaveText(text);
    }
  });

test("a numbered untitled tab closed before Rust has heard its number: it is asked about once, named as the bar names it, and its text stays", async ({
  page,
}) => {
  errors = await startUntitled(page);
  await defer(page, "set_tabs");
  await newTab(page);
  await typeAtEnd(page, "second");
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);

  await answer(page, "cancel", "cancel");
  await closeButton(page, "Untitled 2").click();
  // Asked by the document's id, so it is the right tab's question, shown
  // over that tab. Rust has yet to hear the tab's number, which the close
  // gives with the question.
  expect(await waitForQuestions(page, 1)).toEqual(["Untitled 2"]);
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
  await expect(lines(page).first()).toHaveText("second");

  await resume(page);
  await expectTold(page, [1, 2], 2);
  await expect.poll(() => title(page)).toBe("• Untitled 2 — AnotherMD");
  await closeButton(page, "Untitled 2").click();
  expect(await waitForQuestions(page, 2)).toEqual(["Untitled 2", "Untitled 2"]);
  await expectTabs(page, ["Untitled •", "[Untitled 2 •]"]);
  await typeAtEnd(page, "!");
  await expect(lines(page).first()).toHaveText("second!");
  const model = await rust(page);
  expect(model.closes).toEqual([]);
  expect(model.writes).toEqual([]);
});

test("an untitled tab closed and another opened while Rust's word of the tabs is deferred: each tab keeps the number the bar gave it, and Rust hears those", async ({
  page,
}) => {
  errors = await start(page);
  await newTab(page);
  await newTab(page);
  await typeAtEnd(page, "second");
  await expectTabs(page, ["Untitled", "[Untitled 2 •]"]);
  await expectTold(page, [1, 2], 2);

  await defer(page, "set_tabs");
  // Nothing unsaved, so the first stays until Rust has closed it, and its
  // number is taken until then: the new tab is the third.
  await closeButton(page, "Untitled").click();
  await page.keyboard.press("Control+n");
  await settle(page);
  await expectTabs(page, ["Untitled", "[Untitled 2 •]"]);
  expect((await rust(page)).closes).toEqual([]);

  await resume(page);
  await expectTabs(page, ["Untitled 2 •", "[Untitled 3]"]);
  await expectTold(page, [2, 3], 3);
  await expect(label(page)).toHaveAttribute("title", "Untitled 3");
  await expect.poll(() => title(page)).toBe("Untitled 3 — AnotherMD");
  expect(await numbers(page)).toEqual({ 2: 2, 3: 3 });
  expect((await rust(page)).closes).toEqual([{ openId: 1, result: "ok" }]);
  await tab(page, "Untitled 2").click();
  await expect(lines(page).first()).toHaveText("second");
  await expect.poll(() => title(page)).toBe("• Untitled 2 — AnotherMD");
});

for (const late of ["deferred", "held"] as const)
  test(`a numbered untitled tab saved under a name while Rust's word of the tabs is ${late}, then New: the new tab takes its number, and Rust names each as the bar does`, async ({
    page,
  }) => {
    errors = await startUntitled(page);
    await newTab(page);
    await typeAtEnd(page, "second");
    await expectTold(page, [1, 2], 2);
    await (late === "deferred" ? defer : hold)(page, "set_tabs");
    // A switch away and back: the word of the first is the late one, and
    // the one of the second waits behind it.
    await tab(page, "Untitled").click();
    await tab(page, "Untitled 2").click();

    await savePick(page, "/fake/Second.md");
    await page.keyboard.press("Control+s");
    await expectTabs(page, ["Untitled •", "[Second.md]"]);
    await newTab(page);
    await expectTabs(page, ["Untitled •", "Second.md", "[Untitled 2]"]);
    await expect(label(page)).toHaveAttribute("title", "Untitled 2");
    await settle(page);
    // Rust still has the saved tab's old number, and names it by its file.
    let model = await rust(page);
    expect(model.documents.map(({ id, path, number }) => [id, path, number]))
      .toEqual([
        [1, null, undefined],
        [2, "/fake/Second.md", 2],
        [3, null, undefined],
      ]);
    expect(model.files["/fake/Second.md"]).toBe("second");

    await (late === "deferred" ? resume : release)(page);
    await expectTold(page, [1, 2, 3], 3);
    await expect.poll(() => title(page)).toBe("Untitled 2 — AnotherMD");
    expect(await numbers(page)).toEqual({ 3: 2 });
    await tab(page, "Second.md").click();
    await expect.poll(() => title(page)).toBe("Second.md — AnotherMD");
    await expect(label(page)).toHaveAttribute("title", "/fake/Second.md");
    await tab(page, "Untitled").click();
    await expect.poll(() => title(page)).toBe("• Untitled — AnotherMD");
    await expect(lines(page).first()).toHaveText("first");
    model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.writes).toHaveLength(1);
  });
