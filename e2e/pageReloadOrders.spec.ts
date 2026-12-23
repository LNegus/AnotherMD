import { expect, type Page, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  expectTabs,
  FILES,
  lines,
  newTab,
  openTab,
  reloadPage,
  settle,
  start,
  status,
  typeAtEnd,
} from "./appTabs.ts";
import { outside, watching } from "./outsideTabs.ts";
import { PAGE_GONE, rust } from "./rust.ts";

// More orders around a reload of the page: a file
// passed to the app, told to the page that went, opens in the page loaded
// again, whose channel for notices a late one from the page that went never
// takes the place of; and a tab's close made as the page went, on its way
// to Rust or about to be, stays made in the page loaded again, which
// finishes it through the close's own steps, and closes nothing else, a tab
// of text Rust held for its document included. On the model of the Rust
// commands (e2e/rust.ts) with `survives`: Rust's state, and the calls still
// on their way as the page went, outlive the reload.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Wait until the page's next call of `cmd` is deferred (`defer`). */
async function deferNext(page: Page, cmd: string, then: () => Promise<void>) {
  await page.evaluate((cmd) => (window.rustModel.defer = cmd), cmd);
  await then();
  await page.waitForFunction(() => window.rustModel.defer === null);
}

/** Rust takes the first call the page before left on its way: its reply. */
const arrive = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.arrive().then(
      (reply) => ({ reply }),
      (refusal: unknown) => ({ refusal: String(refusal) }),
    ),
  );

/** The OS passes `path` to the app (macOS), as it runs. */
const pass = (page: Page, path: string) =>
  page.evaluate((path) => window.rustModel.pass(path), path);

/** The copies Rust keeps, by their text, sorted. */
const keptTexts = async (page: Page) =>
  (await rust(page)).kept.map((copy) => copy.text).sort();

/** The documents Rust has open: their files, sorted. */
const documents = async (page: Page) =>
  (await rust(page)).documents.map((doc) => doc.path).sort();

test.describe("a file passed to the app as the page loads again", () => {
  test("told to the page that went, whose request is on its way: the page loaded again opens it, and the late request takes nothing", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await deferNext(page, "open_passed", async () => {
      expect(await pass(page, B)).toBe("told");
    });
    await reloadPage(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    await expect(lines(page).first()).toHaveText("Original B");
    expect(await arrive(page)).toEqual({ refusal: PAGE_GONE });
    await settle(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    const model = await rust(page);
    expect(model.passed).toEqual([]);
    expect(await documents(page)).toEqual([A, B]);
    // Taken once: by the page loaded again.
    expect(
      model.passedOpens.filter((open) => open.result === B),
    ).toEqual([{ args: { request: 1 }, result: B }]);
  });

  test("told to the page that went, whose request reaches Rust before the page loaded again takes the documents over: opened once, and its tab comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await deferNext(page, "open_passed", async () => {
      expect(await pass(page, B)).toBe("told");
    });
    // The page loaded again neither listens nor asks for its tabs yet.
    await page.evaluate(() => {
      window.rustModel.hold = "recovery_offers";
      window.rustModel.defer = "notices";
    });
    await page.reload();
    await page.waitForFunction(
      () => window.rustModel.defer === null && window.rustModel.hold === null,
    );
    expect(await arrive(page)).toEqual({
      reply: expect.objectContaining({ kind: "opened", path: B }) as unknown,
    });
    await page.evaluate(() => {
      window.rustModel.resume();
      window.rustModel.release();
    });
    await expectTabs(page, ["[A.md]", "B.md"]);
    await settle(page);
    expect((await rust(page)).passed).toEqual([]);
    expect(await documents(page)).toEqual([A, B]);
  });

  test("told to the page that went, after the page loaded again opened it: the late request takes nothing, and it opens once", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await deferNext(page, "open_passed", async () => {
      expect(await pass(page, B)).toBe("told");
    });
    // The page loaded again listens, and opens B.md, before it asks for
    // its tabs; the page that went's request arrives after that.
    await reloadPage(page, () => (window.rustModel.hold = "recovery_offers"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    await expect
      .poll(async () => (await rust(page)).passedOpens.at(-1)?.result)
      .toBe(B);
    expect(await arrive(page)).toEqual({ reply: null });
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md", "[B.md]"]);
    await settle(page);
    expect(await documents(page)).toEqual([A, B]);
  });

  test("passed while no page listens, between the page going and the page loaded again giving its channel: it opens there", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await page.evaluate(() => (window.rustModel.defer = "notices"));
    await page.reload();
    await page.waitForFunction(() => window.rustModel.defer === null);
    expect(await pass(page, B)).toBe("waiting");
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["A.md", "[B.md]"]);
    await settle(page);
    expect(await documents(page)).toEqual([A, B]);
  });

  test("the channel the page that went gave reaches Rust only after the page loaded again gave its own, before it takes the documents over: the page loaded again keeps its channel, and a file passed then opens there", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    // A page that goes as it starts: its channel is on its way.
    await page.evaluate(() => (window.rustModel.defer = "notices"));
    await page.reload();
    await page.waitForFunction(() => window.rustModel.defer === null);
    // The page loaded after it gives its channel, and is slow to ask for
    // its tabs; only then does the late channel reach Rust.
    await reloadPage(page, () => (window.rustModel.hold = "recovery_offers"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    const late = await arrive(page);
    // Told to the page loaded again, as its channel is still Rust's.
    await pass(page, B);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md", "[B.md]"]);
    await expect(lines(page).first()).toHaveText("Original B");
    await settle(page);
    expect((await rust(page)).passed).toEqual([]);
    expect(await documents(page)).toEqual([A, B]);
    expect(late).toEqual({ refusal: PAGE_GONE });
  });
});

test.describe("a tab's close on its way as the page loads again", () => {
  test("a tab with nothing unsaved: it stays closed, and the late close closes nothing else", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    expect(await documents(page)).toEqual([A]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    expect(await documents(page)).toEqual([A]);
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.questions).toEqual([]);
    // A's own copy, kept as the page went, which its file holds.
    expect(await keptTexts(page)).toEqual(["Original A\n"]);
  });

  test("after Don't Save: it stays closed, unshown, and its kept text goes, as the user chose", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await typeAtEnd(page, " typed");
    await expect.poll(() => keptTexts(page)).toEqual(["Original B typed\n"]);
    await answer(page, "discard");
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await expectTabs(page, ["[A.md]"]);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    expect(await keptTexts(page)).toEqual(["Original A\n"]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.questions).toEqual(["B.md"]);
  });

  test("an untitled draft after Don't Save: it stays closed, and its kept text goes", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await newTab(page);
    await page.keyboard.type("draft");
    await expect.poll(() => keptTexts(page)).toEqual(["draft"]);
    await answer(page, "discard");
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    expect(await keptTexts(page)).toEqual(["Original A\n"]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
  });

  test("after Don't Save, the page going while Rust's reply to the tabs without it is on its way, before its close is sent: it stays closed", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await typeAtEnd(page, " typed");
    await expect.poll(() => keptTexts(page)).toEqual(["Original B typed\n"]);
    await answer(page, "discard");
    await page.evaluate(() => (window.rustModel.hold = "set_tabs"));
    await page.keyboard.press("Control+w");
    await page.waitForFunction(() => window.rustModel.hold === null);
    await expectTabs(page, ["[A.md]"]);
    expect((await rust(page)).closes).toEqual([]);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    expect(await keptTexts(page)).toEqual(["Original A\n"]);
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.questions).toEqual(["B.md"]);
  });

  test("a tab with nothing unsaved, the page going while Rust's reply to the tabs without it is on its way, before its close is sent: it stays closed", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await page.evaluate(() => (window.rustModel.hold = "set_tabs"));
    await page.keyboard.press("Control+w");
    await page.waitForFunction(() => window.rustModel.hold === null);
    expect((await rust(page)).closes).toEqual([]);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.questions).toEqual([]);
  });

  test("an untitled draft whose text Rust holds, as the disk takes no copy, after Don't Save: it stays closed, and Rust holds its text no more", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await newTab(page);
    await page.evaluate(
      () => (window.rustModel.failKeeps = "No space left on device (os error 28)"),
    );
    await page.keyboard.type("draft");
    await expect(status(page)).toContainText("No space left on device");
    await answer(page, "discard");
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await expectTabs(page, []);
    await reloadPage(page);
    await expect.poll(() => documents(page)).toEqual([]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await settle(page);
    await expectTabs(page, []);
    const model = await rust(page);
    expect(model.keeping).toEqual([]);
    expect(model.questions).toEqual(["Untitled"]);
  });

  test("a file's tab whose newer text Rust holds, as the disk takes no more copies, after Don't Save: neither its file's tab nor its held text's comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, B);
    await typeAtEnd(page, " typed");
    await expect.poll(() => keptTexts(page)).toEqual(["Original B typed\n"]);
    await page.evaluate(
      () => (window.rustModel.failKeeps = "No space left on device (os error 28)"),
    );
    await typeAtEnd(page, " more");
    await expect(status(page)).toContainText("No space left on device");
    await answer(page, "discard");
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await expectTabs(page, []);
    await reloadPage(page);
    await expect.poll(() => documents(page)).toEqual([]);
    await settle(page);
    await expectTabs(page, []);
    const model = await rust(page);
    expect(model.keeping).toEqual([]);
    expect(model.files).toEqual(FILES);
    expect(await keptTexts(page)).toEqual([]);
  });

  test("its close reaching Rust before the page loaded again takes the documents over: it closes then, and nothing is closed twice", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await reloadPage(page, () => (window.rustModel.hold = "recovery_offers"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    expect(await arrive(page)).toEqual({ reply: true });
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md]"]);
    await settle(page);
    expect(await documents(page)).toEqual([A]);
    expect(
      (await rust(page)).closes.map((close) => close.result),
    ).toEqual(["ok"]);
  });

  test("the page loaded again going before its reply reaches it: the page after it finishes the close", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await reloadPage(page, () => (window.rustModel.hold = "restore_session"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("its file changed by another program meanwhile: the tab comes back with its text, unsaved, and the close asks; Cancel keeps it", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await outside.change(page, B, "Changed elsewhere\n");
    await reloadPage(page);
    await expect.poll(async () => (await rust(page)).questions).toEqual([
      "B.md",
    ]);
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B");
    await settle(page);
    const model = await rust(page);
    expect(model.files[B]).toBe("Changed elsewhere\n");
    expect(await keptTexts(page)).toEqual(["Original A\n", "Original B\n"]);
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await expect(lines(page).first()).toHaveText("Original B");
  });

  test("the page loaded again going while its own finish of the close is on its way: the page after it finishes it, and neither late close closes anything", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    // The page loaded again sends its finish of the close, which is on its
    // way as it goes too.
    await reloadPage(page, () => (window.rustModel.defer = "close_document"));
    await page.waitForFunction(() => window.rustModel.defer === null);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await expect.poll(() => documents(page)).toEqual([A]);
    for (let i = 0; i < 2; i++)
      expect(await arrive(page)).toEqual({
        refusal: expect.stringContaining("isn't open") as unknown as string,
      });
    await settle(page);
    await expectTabs(page, ["[A.md]"]);
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("the late close arriving while the tab that stays is typed in: it closes nothing, and what was typed is kept", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await deferNext(page, "close_document", () =>
      page.keyboard.press("Control+w"),
    );
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await typeAtEnd(page, " typed");
    expect(await arrive(page)).toEqual({
      refusal: expect.stringContaining("isn't open") as unknown as string,
    });
    await expect
      .poll(() => keptTexts(page))
      .toContain("Original A typed\n");
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A typed");
    expect(await documents(page)).toEqual([A]);
  });
});

test.describe("a check for outside changes on its way as the page loads again", () => {
  test("the page that went's check, reaching Rust after the take-over and before the page loaded again's first: refused, and the page loaded again hears of the change, and reloads its clean tab", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await watching(page);
    await deferNext(page, "check_files", async () => {
      await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    });
    await reloadPage(page, () => (window.rustModel.defer = "check_files"));
    await page.waitForFunction(() => window.rustModel.defer === null);
    await expectTabs(page, ["[A.md]"]);
    await outside.change(page, A, "Changed elsewhere\n");
    expect(await arrive(page)).toEqual({ refusal: PAGE_GONE });
    await page.evaluate(() => window.rustModel.resume());
    // Before the fix, the late check used up what the change was to tell,
    // and the tab went on showing the old text, unmarked.
    await expect(lines(page).first()).toHaveText("Changed elsewhere");
    await expect(status(page)).toHaveText(
      "Reloaded: changed by another program.",
    );
    await expectTabs(page, ["[A.md]"]);
    expect((await rust(page)).checks.at(-1)).toEqual([
      expect.objectContaining({ disk: "changed" }),
    ]);
  });
});
