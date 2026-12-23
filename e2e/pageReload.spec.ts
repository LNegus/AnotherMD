import { expect, type Page, test } from "@playwright/test";
import { keeps } from "./appKeep.ts";
import {
  A,
  answer,
  B,
  emptyState,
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
  reloadPage,
  settle,
  start,
  status,
  tab,
  tabStrip,
  typeAtEnd,
} from "./appTabs.ts";
import { check, expectMarker, notice, outside, watching } from "./outsideTabs.ts";
import { CLOSED, PAGE_GONE, rust } from "./rust.ts";

// The app's page loaded again while Rust runs on: Ctrl+R or F5 in a dev
// build, or WebView2 starting its page again after its renderer crashed.
// Each page has a generation from Rust (src-tauri/src/page.rs). As the page
// goes, every tab's text is kept, with nothing unsaved too
// (`Keeper.leave()`, src/keep.ts). The page loaded again takes the
// documents over, once nothing of theirs is under way: Rust writes what it
// holds of them to disk, and brings them back from disk as a start does
// (src-tauri/src/session.rs, `take_over`): the same tabs, in the same
// order, with the active one, unsaved text from kept copies, and the
// notices of files changed or gone. Nothing is written to a file, nothing
// is asked that wasn't still to ask, and nothing a page that has gone
// sends, however late, changes what the page there now has: its text is
// kept in a Recovered copy. On the model of the Rust commands (e2e/rust.ts)
// with `survives`: Rust's state, and the calls still on their way as the
// page went, outlive the reload.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Wait until one of Rust's kept copies holds `what`. */
async function keptCopy(page: Page, what: string, timeout = 10_000) {
  await expect
    .poll(
      async () => (await rust(page)).kept.some((copy) => copy.text === what),
      { timeout },
    )
    .toBe(true);
}

/** The copies Rust keeps, by their text, sorted. */
const keptTexts = async (page: Page) =>
  (await rust(page)).kept.map((copy) => copy.text).sort();

/** The Recovered copies Rust keeps: loose, as no document's. */
const recovered = async (page: Page) =>
  (await rust(page)).kept
    .filter((copy) => copy.loose === true)
    .map((copy) => ({ path: copy.path, text: copy.text }));

/**
 * Start the app again, closed or killed, with the disk as it is, as the
 * next load of the page (`restartNext` in e2e/rust.ts).
 */
async function restartApp(page: Page) {
  await page.evaluate(() => (window.rustModel.restartNext = true));
  await page.reload();
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  await page.waitForFunction(
    () => window.rustModel.restores > 0 && window.rustModel.listeners > 0,
  );
}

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

/** What the status line says of text that reached Rust late. */
const LATE = (name: string) =>
  `${name}: its last changes reached AnotherMD only after the page loaded again. They are kept now, in /data/unsaved, and the next start brings them back in a Recovered tab`;

const DISK_FULL = "No space left on device (os error 28)";

/** Two recovery copies a save left, of A.md and of B.md. */
const OFFERS = [
  { id: 7, path: A, savedAt: Date.UTC(2026, 10, 9), contents: "A before\n" },
  { id: 8, path: B, savedAt: Date.UTC(2026, 10, 10), contents: "B before\n" },
];

test.describe("a reload of the page", () => {
  test("brings back every tab with text, in order, with the active one, and asks nothing", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await newTab(page);
    await typeAtEnd(page, "first draft");
    await newTab(page);
    await newTab(page);
    await typeAtEnd(page, "third draft");
    // Untitled 2, empty, stays.
    await tab(page, "B.md").click();
    await typeAtEnd(page, " typed");
    await keptCopy(page, "Original B typed\n");
    await keptCopy(page, "first draft");
    await keptCopy(page, "third draft");
    const before = await rust(page);
    await expectTabs(page, [
      "A.md",
      "[B.md •]",
      "Untitled •",
      "Untitled 2",
      "Untitled 3 •",
    ]);

    await reloadPage(page);
    // An empty untitled tab has no text to bring back; the others are
    // numbered afresh, as at a start.
    await expectTabs(page, ["A.md", "[B.md •]", "Untitled •", "Untitled 2 •"]);
    await expect(label(page)).toHaveAttribute("title", B);
    await expect(marker(page)).toBeVisible();
    await expect(lines(page).first()).toHaveText("Original B typed");
    await expect(status(page)).toContainText(
      "3 tabs came back with unsaved changes",
    );
    await tab(page, "Untitled 2").click();
    await expect(lines(page).first()).toHaveText("third draft");
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(marker(page)).toBeHidden();
    const after = await rust(page);
    // Nothing written to a file, nothing asked, no copy removed; every
    // document under a new id, the new page's.
    expect(after.files).toEqual(FILES);
    expect(after.writes).toEqual([]);
    expect(after.questions).toEqual([]);
    await expect(prompt(page)).toBeHidden();
    const names = after.kept.map((copy) => copy.name);
    for (const copy of before.kept) expect(names).toContain(copy.name);
    const oldIds = before.documents.map((doc) => doc.id);
    expect(after.documents.map((doc) => doc.path)).toEqual([A, B, null, null]);
    for (const doc of after.documents) {
      expect(doc.id).toBeGreaterThan(Math.max(...oldIds));
      expect(after.pages[doc.id]).toBe(after.live);
    }
    expect(after.live).toBe(2);
    expect(after.title).toBe("A.md — AnotherMD");
  });

  test("brings back a tab whose file is gone with its text and its notice, twice over", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await watching(page);
    await outside.remove(page, A);
    await check(page);
    await tab(page, "A.md").click();
    await expect(notice(page)).toContainText("A.md was moved or deleted");
    await expectMarker(page, "A.md", "gone");
    await keptCopy(page, "Original A\n");
    const strip = await tabStrip(page);
    for (let reload = 0; reload < 2; reload++) {
      await reloadPage(page);
      await expectTabs(page, strip);
      await expect(lines(page).first()).toHaveText("Original A");
      await check(page);
      await expect(notice(page)).toContainText("A.md was moved or deleted");
      await expectMarker(page, "A.md", "gone");
      await expectMarker(page, "B.md", null);
    }
    const model = await rust(page);
    expect(model.files[A]).toBeUndefined();
    expect(model.writes).toEqual([]);
  });

  test("brings back a tab with unsaved changes whose file changed on disk, with its notice", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await watching(page);
    await typeAtEnd(page, " typed");
    await keptCopy(page, "Original A typed\n");
    await outside.change(page, A, "Changed A\n");
    await check(page);
    await expect(notice(page)).toContainText(
      "A.md has changed on disk, and this tab has unsaved changes.",
    );
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A typed");
    await expect(notice(page)).toContainText(
      "A.md has changed on disk, and this tab has unsaved changes.",
    );
    await expectMarker(page, "A.md", "changed");
    expect((await rust(page)).files[A]).toBe("Changed A\n");
  });

  test("the case reported: a 4 MB file typed in, past the keep's pause, then the page reloads and the file is opened again", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const todo = "/fake/TODO.md";
    let big = "# TODO\n";
    for (let i = 0; big.length < 4_300_000; i++)
      big += `- [ ] item ${i}: café \u{1f600}\n`;
    errors = await start(page, { files: { [todo]: big }, survives: true });
    await openTab(page, todo);
    await typeAtEnd(page, " typed before the reload");
    const typed = big.replace("# TODO\n", "# TODO typed before the reload\n");
    // Past the pause (about 4 s for 4 MB): kept.
    await keptCopy(page, typed, 30_000);
    await reloadPage(page);
    await expectTabs(page, ["[TODO.md •]"]);
    await expect(lines(page).first()).toHaveText(
      "# TODO typed before the reload",
    );
    // Opened again (Open Recent and Open alike): its tab, as it is.
    await open(page, todo);
    await settle(page);
    await expectTabs(page, ["[TODO.md •]"]);
    await expect(status(page)).not.toContainText("was open but not shown");
    await expect(lines(page).first()).toHaveText(
      "# TODO typed before the reload",
    );
    expect(await keptTexts(page)).toEqual([typed]);
    // And after the app starts again, as its file's.
    await restartApp(page);
    await expectTabs(page, ["[TODO.md •]"]);
    await expect(lines(page).first()).toHaveText(
      "# TODO typed before the reload",
    );
    const model = await rust(page);
    expect(model.files[todo]).toBe(big);
    expect(model.kept.map((copy) => [copy.path, copy.text === typed])).toEqual([
      [todo, true],
    ]);
  });

  test("inside the keep's pause loses nothing: what was typed is kept as the page goes", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " quick");
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A quick");
    expect(await keeps(page)).toEqual([
      expect.objectContaining({ text: "Original A quick\n", result: "kept" }),
    ]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("a tab with nothing unsaved whose file another program deleted, before any check noticed: back as a gone tab, with its text", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await openTab(page, B);
    await watching(page);
    await reloadPage(page, () => window.rustModel.outside.remove("/fake/A.md"));
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(notice(page)).toContainText("A.md was moved or deleted");
    await expectMarker(page, "A.md", "gone");
    await expectMarker(page, "B.md", null);
    const model = await rust(page);
    expect(model.files[A]).toBeUndefined();
    expect(model.writes).toEqual([]);
    expect(model.kept.map((copy) => copy.text)).toContain("Original A\n");
  });

  test("a tab with nothing unsaved whose file is deleted after the page went, before the page loaded again takes it over: back as a gone tab", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await reloadPage(page, () => (window.rustModel.defer = "restore_session"));
    await outside.remove(page, A);
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(notice(page)).toContainText("A.md was moved or deleted");
  });
});

test.describe("what is on its way as the page goes", () => {
  test("a save reaching Rust before the take-over writes, and is what comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " saving");
    await deferNext(page, "save_file", () => page.keyboard.press("Control+s"));
    await reloadPage(page, () => (window.rustModel.defer = "restore_session"));
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    expect(await arrive(page)).toEqual({ reply: "Original A saving\n".length });
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A saving");
    expect((await rust(page)).files[A]).toBe("Original A saving\n");
  });

  test("a save reaching Rust after the take-over writes no file: its text is in a Recovered copy, and the tab is back from the text kept as the page went", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " saving");
    await deferNext(page, "save_file", () => page.keyboard.press("Control+s"));
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A saving");
    expect((await rust(page)).late).toEqual([{ cmd: "save_file" }]);
    // No newer than what the page went with, which came back: nothing to
    // keep, and nothing written.
    expect(await arrive(page)).toEqual({
      refusal: `${PAGE_GONE}: nothing was written to the file, and its text is kept`,
    });
    const model = await rust(page);
    expect(model.files[A]).toBe(FILES[A]);
    expect(await recovered(page)).toEqual([]);
    await expect(marker(page)).toBeVisible();
    // Saved from the page there now.
    await page.keyboard.press("Control+s");
    await expect(marker(page)).toBeHidden();
    expect((await rust(page)).files[A]).toBe("Original A saving\n");
  });

  test("a save that holds its document's turn as the page loads again is waited for", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " saving");
    await deferNext(page, "save_file", () => page.keyboard.press("Control+s"));
    await reloadPage(page, () => {
      window.rustModel.defer = "restore_session";
      window.rustModel.stall = "save_file";
    });
    // The save reaches Rust, and waits at a slow drive with the turn.
    await page.evaluate(() => void window.rustModel.arrive());
    await page.evaluate(() => window.rustModel.resume());
    await settle(page);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await page.evaluate(() => window.rustModel.proceed());
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A saving");
    expect((await rust(page)).files[A]).toBe("Original A saving\n");
  });

  test("a keep that holds its document's turn as the page loads again is waited for, and its text comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " kept slowly");
    await reloadPage(page, () => {
      window.rustModel.defer = "keep_unsaved";
      window.rustModel.thenDefer = "restore_session";
      window.rustModel.stall = "keep_unsaved";
    });
    expect((await rust(page)).late).toEqual([{ cmd: "keep_unsaved" }]);
    await page.evaluate(() => void window.rustModel.arrive().catch(() => {}));
    await page.evaluate(() => window.rustModel.resume());
    await settle(page);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await page.evaluate(() => window.rustModel.proceed());
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A kept slowly");
    expect(await keptTexts(page)).toEqual(["Original A kept slowly\n"]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  // A close on its way as the page goes, arriving late, closes nothing,
  // and the page loaded again finishes it: e2e/pageReloadOrders.spec.ts.

  test("the page's last keep, reaching Rust only after the take-over, is kept in a Recovered copy, and the status line says so", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " one");
    await keptCopy(page, "Original A one\n");
    await typeAtEnd(page, " two");
    await reloadPage(page, () => (window.rustModel.defer = "keep_unsaved"));
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A one");
    // The page there now types, and keeps.
    await typeAtEnd(page, " three");
    await keptCopy(page, "Original A one three\n");
    expect(await arrive(page)).toEqual({ reply: true });
    expect(await recovered(page)).toEqual([
      { path: A, text: "Original A one two\n" },
    ]);
    await expect(status(page)).toContainText(LATE(A));
    // Nothing of the page there now changed: its tab, its copy, its file.
    await expect(lines(page).first()).toHaveText("Original A one three");
    expect(await keptTexts(page)).toEqual([
      "Original A one three\n",
      "Original A one two\n",
    ]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
    // The next start brings the late text back, in a Recovered tab.
    await restartApp(page);
    await expectTabs(page, ["[A.md •]", "Recovered •"]);
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A one two");
  });

  test("a clean tab's text sent as the page went, after its file was deleted, reaching Rust after the take-over: kept in a Recovered copy", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await reloadPage(page, () => {
      window.rustModel.outside.remove("/fake/A.md");
      window.rustModel.defer = "keep_unsaved";
    });
    // Its file gone and no copy: no tab, and the status line names it.
    await expect(emptyState(page)).toBeVisible();
    await expect(status(page)).toContainText("Couldn't bring back 1 tab");
    expect(await arrive(page)).toEqual({ reply: true });
    expect(await recovered(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await expect(status(page)).toContainText(LATE(A));
    await restartApp(page);
    await expectTabs(page, ["[Recovered •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
  });

  test("a keep that failed, then a reload with nothing typed since: the edit comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await page.evaluate((error) => (window.rustModel.failNextKeep = error), DISK_FULL);
    await typeAtEnd(page, " typed");
    await expect(status(page)).toContainText(DISK_FULL);
    // The disk has room again, and nothing was typed since.
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A typed");
    expect(await keptTexts(page)).toEqual(["Original A typed\n"]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("every keep failing, the one sent as the page goes too: Rust holds the text, writes it before the page loaded again gets it, and it comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await page.evaluate((error) => (window.rustModel.failNextKeep = error), DISK_FULL);
    await typeAtEnd(page, " typed");
    await expect(status(page)).toContainText(DISK_FULL);
    await reloadPage(
      page,
      () => (window.rustModel.failNextKeep = "No space left on device (os error 28)"),
    );
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A typed");
    expect(
      (await keeps(page)).filter((keep) => keep.result !== "kept").length,
    ).toBe(2);
    expect(await keptTexts(page)).toEqual(["Original A typed\n"]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("a disk that fails at the take-over too: the text comes back in a Recovered tab of its own, which the window's close asks about until the disk takes writes", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await page.evaluate((error) => (window.rustModel.failKeeps = error), DISK_FULL);
    await typeAtEnd(page, " typed");
    await expect(status(page)).toContainText(DISK_FULL);
    await reloadPage(page);
    // A from its file, then the text Rust held, which no copy has.
    await expectTabs(page, ["[A.md]", "Recovered •"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A typed");
    expect(await keptTexts(page)).toEqual([]);
    // Closing the window while the disk is still full asks about it.
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["Recovered"]);
    expect((await rust(page)).closed).toBe(false);
    await expect(lines(page).first()).toHaveText("Original A typed");
    // The disk takes writes again: the close keeps it, and goes.
    await page.evaluate(() => (window.rustModel.failKeeps = null));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect(await keptTexts(page)).toEqual(["Original A typed\n"]);
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("an untitled draft no keep could write, the page loaded again, then the window closed while writes still fail: the draft comes back, and the close asks", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await newTab(page);
    await page.evaluate((error) => (window.rustModel.failKeeps = error), DISK_FULL);
    await typeAtEnd(page, "draft");
    await expect(status(page)).toContainText(DISK_FULL);
    await reloadPage(page);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    // Cancel: the window stays, with the draft.
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["Untitled"]);
    expect((await rust(page)).closed).toBe(false);
    await expect(lines(page).first()).toHaveText("draft");
    // Only the user's own Don't Save lets it go.
    await answer(page, "discard");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect((await rust(page)).questions).toEqual(["Untitled", "Untitled"]);
    expect((await rust(page)).askedHere).toBe(0);
  });

  test("the page's last keep, reaching Rust after the take-over with the disk full: the window's close asks Rust's own question, and the next page gets it back in a tab", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " one");
    await keptCopy(page, "Original A one\n");
    await typeAtEnd(page, " two");
    await reloadPage(page, () => (window.rustModel.defer = "keep_unsaved"));
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A one");
    await page.evaluate((error) => (window.rustModel.failKeeps = error), DISK_FULL);
    expect(await arrive(page)).toEqual({
      refusal: `${A}: its last changes reached AnotherMD only after the page loaded again, and couldn't be kept yet in /data/unsaved`,
    });
    await expect(status(page)).toContainText(
      "AnotherMD holds them, tries again, and asks before it closes without them",
    );
    // The page has nothing to ask about, and answers to close: Rust asks
    // itself instead, and Cancel keeps the window open.
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: true }]);
    expect((await rust(page)).askedHere).toBe(1);
    expect((await rust(page)).closed).toBe(false);
    // The next page to take over gets it back, in a tab of its own.
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]", "Recovered •"]);
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A one two");
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });
});

test.describe("text no copy could take, and closing the window, as the page loads again", () => {
  /** An untitled draft whose keep failed: the disk is full from now on. */
  async function draftOnAFullDisk(page: Page) {
    errors = await start(page, { survives: true });
    await newTab(page);
    await page.evaluate((error) => (window.rustModel.failKeeps = error), DISK_FULL);
    await typeAtEnd(page, "draft");
    await expect(status(page)).toContainText(DISK_FULL);
  }

  test("the page loaded again going before its reply reaches it: the page after it gets the draft back, in a tab", async ({
    page,
  }) => {
    await draftOnAFullDisk(page);
    await reloadPage(page, () => (window.rustModel.hold = "restore_session"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await reloadPage(page);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    expect(await keptTexts(page)).toEqual([]);
  });

  test("a close request while the take-over's reply is on its way: the close waits for the tabs, and asks about the draft", async ({
    page,
  }) => {
    await draftOnAFullDisk(page);
    await reloadPage(page, () => (window.rustModel.hold = "restore_session"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[Untitled •]"]);
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["Untitled"]);
    expect((await rust(page)).closed).toBe(false);
    await expect(lines(page).first()).toHaveText("draft");
  });

  test("a page's answer to close, reaching Rust only after the page loaded again took over and typed: it closes nothing", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await page.evaluate(() => (window.rustModel.defer = "answer_close"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await page.waitForFunction(() => window.rustModel.defer === null);
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    await typeAtEnd(page, " typed");
    await keptCopy(page, "Original A typed\n");
    expect(await arrive(page)).toEqual({ refusal: PAGE_GONE });
    expect((await rust(page)).closed).toBe(false);
    await expect(lines(page).first()).toHaveText("Original A typed");
    // The page there now is told of the next request, and asks nothing:
    // its text is kept.
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect((await rust(page)).questions).toEqual([]);
  });
});

test.describe("a copy whose folder couldn't be flushed, as the page loads again", () => {
  /**
   * An untitled draft whose keep wrote its copy, but couldn't flush the
   * copies' folder: the copy reads back, and a power cut could still take
   * it. The folder fails every flush from now on.
   */
  async function draftInAnUnflushedFolder(page: Page) {
    errors = await start(page, { survives: true });
    await newTab(page);
    await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
    await typeAtEnd(page, "draft");
    await expect(status(page)).toContainText("couldn't be flushed");
    expect(Object.keys((await rust(page)).unflushed)).toHaveLength(1);
  }

  /**
   * The page loaded again keeps its one tab after its pause, as text no
   * copy has, and the folder still can't be flushed: the keep fails again.
   */
  async function keptAgainAndUnflushed(page: Page) {
    const id = await page.evaluate(() => window.rustModel.documents[0]?.id);
    await expect
      .poll(async () =>
        (await keeps(page)).filter((keep) => keep.id === id).map((keep) => keep.result),
      )
      .toEqual([expect.stringContaining("couldn't be flushed")]);
  }

  /** The window is told to close, and the user cancels the question. */
  async function closeAsksAndCancel(page: Page) {
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["Untitled"]);
    expect((await rust(page)).closed).toBe(false);
    await expect(lines(page).first()).toHaveText("draft");
  }

  /**
   * The window closes, and nothing is left unflushed; then a power cut,
   * with the app gone (nothing more reaches Rust), and the app started
   * again with the disk as it was last flushed: the draft is back.
   */
  async function closedThenPowerCut(page: Page) {
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect((await rust(page)).unflushed).toEqual({});
    await page.evaluate(() => {
      window.rustModel.stopped = true;
      window.rustModel.powerCut = true;
    });
    await restartApp(page);
    expect(await keptTexts(page)).toEqual(["draft"]);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
  }

  test("the page loaded again keeps the draft again, the close asks while the folder still can't be flushed, and once it can, a close and a power cut lose nothing", async ({
    page,
  }) => {
    await draftInAnUnflushedFolder(page);
    await reloadPage(page);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    await keptAgainAndUnflushed(page);
    await closeAsksAndCancel(page);
    // The folder takes flushes again: the close keeps the draft, and goes.
    await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await closedThenPowerCut(page);
  });

  test("the folder takes flushes again after the reload, before the close, which keeps the draft again, and a power cut loses nothing", async ({
    page,
  }) => {
    await draftInAnUnflushedFolder(page);
    await reloadPage(page);
    await expectTabs(page, ["[Untitled •]"]);
    await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect((await rust(page)).questions).toEqual([]);
    await closedThenPowerCut(page);
  });

  test("the folder takes flushes again before the take-over: it flushes it before it replies, and the tab comes back kept", async ({
    page,
  }) => {
    await draftInAnUnflushedFolder(page);
    // What the page sends as it goes reaches Rust only after it takes over.
    await reloadPage(page, () => {
      window.rustModel.failFolderFlushes = false;
      window.rustModel.defer = "keep_unsaved";
    });
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    expect((await rust(page)).unflushed).toEqual({});
    // The close has nothing to keep, and asks nothing.
    const id = await page.evaluate(() => window.rustModel.documents[0]?.id);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect((await keeps(page)).filter((keep) => keep.id === id)).toEqual([]);
    expect((await rust(page)).questions).toEqual([]);
    await closedThenPowerCut(page);
  });

  test("text Rust held, which the take-over writes to its copy, but can't flush the folder of: the tab is kept again, and the close asks", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await newTab(page);
    await page.evaluate((error) => (window.rustModel.failKeeps = error), DISK_FULL);
    await typeAtEnd(page, "draft");
    await expect(status(page)).toContainText(DISK_FULL);
    // The page loaded again asks for its tabs once the disk takes the copy,
    // and not the folder's flush.
    await deferNext(page, "restore_session", () => reloadPage(page));
    await page.evaluate(() => {
      window.rustModel.failKeeps = null;
      window.rustModel.failFolderFlushes = true;
      window.rustModel.resume();
    });
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    expect(await keptTexts(page)).toEqual(["draft"]);
    expect(Object.keys((await rust(page)).unflushed)).toHaveLength(1);
    await keptAgainAndUnflushed(page);
    await closeAsksAndCancel(page);
    await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await closedThenPowerCut(page);
  });

  test("the page loaded again going before its reply reaches it: the page after it keeps the draft again, and the close asks", async ({
    page,
  }) => {
    await draftInAnUnflushedFolder(page);
    await reloadPage(page, () => (window.rustModel.hold = "restore_session"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await reloadPage(page);
    await expectTabs(page, ["[Untitled •]"]);
    await expect(lines(page).first()).toHaveText("draft");
    await keptAgainAndUnflushed(page);
    await closeAsksAndCancel(page);
  });
});

test.describe("pages that go before their tabs come back, and asks that arrive late", () => {
  test("a clean tab whose file was deleted, the page loaded again going before its reply reaches it: the page after it brings the tab back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await watching(page);
    await reloadPage(page, () => {
      window.rustModel.outside.remove("/fake/A.md");
      window.rustModel.hold = "restore_session";
    });
    await page.waitForFunction(() => window.rustModel.hold === null);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(notice(page)).toContainText("A.md was moved or deleted");
    const model = await rust(page);
    expect(model.files[A]).toBeUndefined();
    expect(model.writes).toEqual([]);
  });

  test("a clean tab whose file is deleted after the take-over, its page going before the reply reaches it: the page after it brings the tab back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await reloadPage(page, () => (window.rustModel.hold = "restore_session"));
    await page.waitForFunction(() => window.rustModel.hold === null);
    await outside.remove(page, A);
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(notice(page)).toContainText("A.md was moved or deleted");
  });

  test("a keep that failed, the one sent as the page went too, the page loaded again going before its reply reaches it: the page after it brings the edit back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " one");
    await keptCopy(page, "Original A one\n");
    await page.evaluate((error) => (window.rustModel.failNextKeep = error), DISK_FULL);
    await typeAtEnd(page, " two");
    await expect(status(page)).toContainText(DISK_FULL);
    await reloadPage(page, () => {
      window.rustModel.failNextKeep = "No space left on device (os error 28)";
      window.rustModel.hold = "restore_session";
    });
    await page.waitForFunction(() => window.rustModel.hold === null);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    // Written before the reply, though no keep could write it.
    expect(await keptTexts(page)).toEqual(["Original A one two\n"]);
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A one two");
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("the first page's ask for its tabs, reaching Rust only after the page loaded again was given them and typed: it gets nothing, and changes nothing", async ({
    page,
  }) => {
    errors = await start(page, {
      survives: true,
      session: { version: 1, tabs: [{ path: A }], active: 0 },
      // The first page's only: the page loaded again has Rust as the first
      // left it, the call deferred and on its way.
      init: () => {
        window.rustModel.defer = "restore_session";
      },
    });
    await page.waitForFunction(() => window.rustModel.defer === null);
    await reloadPage(page);
    expect((await rust(page)).late).toEqual([{ cmd: "restore_session" }]);
    await expectTabs(page, ["[A.md]"]);
    await typeAtEnd(page, " typed");
    await keptCopy(page, "Original A typed\n");
    const before = await rust(page);
    expect(await arrive(page)).toEqual({
      reply: expect.objectContaining({ gone: true, tabs: [], opened: [] }),
    });
    const after = await rust(page);
    expect(after.documents).toEqual(before.documents);
    expect(after.live).toBe(before.live);
    // The page there now still has its tabs, under the ids it knows.
    await typeAtEnd(page, " more");
    await keptCopy(page, "Original A typed more\n");
    await expect(status(page)).not.toContainText("closed");
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A typed more");
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("a page loaded again whose ask reaches Rust only after the page after it took the documents over: it gets nothing, and nothing typed is lost", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " one");
    await keptCopy(page, "Original A one\n");
    await reloadPage(page, () => (window.rustModel.defer = "restore_session"));
    await settle(page);
    // No tab yet, and not the window with no file open, while the
    // start is on its way.
    await expectTabs(page, []);
    await expect(emptyState(page)).toBeHidden();
    await reloadPage(page);
    expect((await rust(page)).late).toEqual([{ cmd: "restore_session" }]);
    await expectTabs(page, ["[A.md •]"]);
    await typeAtEnd(page, " two");
    await keptCopy(page, "Original A one two\n");
    expect(await arrive(page)).toEqual({
      reply: expect.objectContaining({ gone: true, tabs: [], kept: [] }),
    });
    await typeAtEnd(page, " three");
    await keptCopy(page, "Original A one two three\n");
    await reloadPage(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A one two three");
    expect((await rust(page)).files[A]).toBe(FILES[A]);
  });

  test("calls from a page that has gone, reaching Rust after the take-over, change nothing: its tabs, New and an open are refused", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await deferNext(page, "new_file", () => page.keyboard.press("Control+n"));
    await reloadPage(page);
    await expectTabs(page, ["[A.md]"]);
    const before = await rust(page);
    expect(before.late).toEqual([{ cmd: "new_file" }]);
    expect(await arrive(page)).toEqual({ refusal: PAGE_GONE });
    // And the tabs or an open, from the page that went (its generation).
    const gone = await page.evaluate(async () => {
      const call = (cmd: string, args: Record<string, unknown>) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (c: string, a: unknown, o: unknown) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__
          .invoke(cmd, args, { headers: { "anothermd-page": "1" } })
          .then(
            () => "done",
            (e: unknown) => String(e),
          );
      window.rustModel.openPicks.push("/fake/B.md");
      return [
        await call("set_tabs", { ids: [], active: null, numbered: [] }),
        await call("open_file", {}),
        await call("check_files", {}),
      ];
    });
    expect(gone).toEqual([PAGE_GONE, PAGE_GONE, PAGE_GONE]);
    const after = await rust(page);
    expect(after.documents).toEqual(before.documents);
    expect(after.tabs).toEqual(before.tabs);
    expect(after.active).toBe(before.active);
    await expectTabs(page, ["[A.md]"]);
  });

  test("a keep for a tab the user closed with Don't Save, reaching Rust late: nothing is kept", async ({
    page,
  }) => {
    errors = await start(page, { survives: true });
    await openTab(page, A);
    await typeAtEnd(page, " typed");
    await keptCopy(page, "Original A typed\n");
    await answer(page, "discard");
    await page.keyboard.press("Control+w");
    await expect(emptyState(page)).toBeVisible();
    await reloadPage(page);
    await expect(emptyState(page)).toBeVisible();
    expect(await keptTexts(page)).toEqual([]);
    // As a late keep of it would arrive: refused.
    const refused = await page.evaluate(() =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (c: string, a: unknown, o: unknown) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__
        .invoke("keep_unsaved", new TextEncoder().encode("Original A typed more\n"), {
          headers: {
            "anothermd-document": "1",
            "anothermd-edit": "9",
            "anothermd-page": "1",
          },
        })
        .then(
          () => "kept",
          (e: unknown) => String(e),
        ),
    );
    expect(refused).toBe(CLOSED);
    expect(await keptTexts(page)).toEqual([]);
  });
});

test.describe("the start's recovery questions and a reload", () => {
  test("asks nothing the page before it had answered: a recovery copy left for later isn't offered again", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: [OFFERS[0]] });
    await expectOffered(page, A);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expect(prompt(page)).toBeHidden();
    await openTab(page, B);
    await reloadPage(page);
    await expectTabs(page, ["[B.md]"]);
    await settle(page);
    await expect(prompt(page)).toBeHidden();
    // Opened by the user again: asked again, as ever.
    await open(page, A);
    await expectOffered(page, A);
  });

  test("a reload while the start asks about recovery copies asks only what was still to ask", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: OFFERS });
    await expectOffered(page, A);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectOffered(page, B);
    await reloadPage(page);
    await expectOffered(page, B);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expect(prompt(page)).toBeHidden();
    await settle(page);
    await expect(prompt(page)).toBeHidden();
  });

  test("a reload while the start asks about recovery copies, after one was restored: its tab comes back, and only the rest is asked", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: OFFERS });
    await expectOffered(page, A);
    await prompt(page).getByRole("button", { name: "Restore" }).click();
    await expectOffered(page, B);
    await expectTabs(page, ["[A.md]"]);
    await reloadPage(page);
    await expectOffered(page, B);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expect(prompt(page)).toBeHidden();
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("A before");
    expect((await rust(page)).files[A]).toBe("A before\n");
  });

  test("a Restore on its way as the page goes, reaching Rust before the page loaded again takes the documents over: its tab comes back", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: OFFERS });
    await expectOffered(page, A);
    await deferNext(page, "resolve_recovery", () =>
      prompt(page).getByRole("button", { name: "Restore" }).click(),
    );
    await reloadPage(page);
    // A was answered: only B is asked about.
    await expectOffered(page, B);
    expect(await arrive(page)).toEqual({
      reply: expect.objectContaining({ kind: "opened", path: A }) as unknown,
    });
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("A before");
    expect((await rust(page)).files[A]).toBe("A before\n");
  });

  test("a Restore on its way as the page goes, reaching Rust after the page loaded again took the documents over: refused, its copy stays on offer", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: [OFFERS[0]] });
    await expectOffered(page, A);
    await deferNext(page, "resolve_recovery", () =>
      prompt(page).getByRole("button", { name: "Restore" }).click(),
    );
    await reloadPage(page);
    await settle(page);
    await expect(prompt(page)).toBeHidden();
    expect(await arrive(page)).toEqual({ refusal: PAGE_GONE });
    const model = await rust(page);
    expect(model.files[A]).toBe(FILES[A]);
    expect(model.offers.map((offer) => offer.id)).toEqual([7]);
    // Asked about again as its file opens.
    await open(page, A);
    await expectOffered(page, A);
  });

  test("the app started again asks about every recovery copy again, whatever the page before a reload had answered", async ({
    page,
  }) => {
    errors = await start(page, { survives: true, offers: [OFFERS[0]] });
    await expectOffered(page, A);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expect(prompt(page)).toBeHidden();
    await reloadPage(page);
    await settle(page);
    await expect(prompt(page)).toBeHidden();
    await page.evaluate(() => (window.rustModel.restartNext = true));
    await page.reload();
    await expectOffered(page, A);
  });
});
