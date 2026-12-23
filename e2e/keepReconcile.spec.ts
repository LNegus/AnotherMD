import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  gate,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  emptyState,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
  open,
  openTab,
  restart,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import { type ModelKept, type ModelSession, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// What is unsaved changing with no edit to say so, and kept text no tab
// shows, in the App, against the model of the Rust commands (e2e/rust.ts):
// - A Save, or Save As, that writes after its tab's text was undone back to
//   what the file held before: the tab has unsaved changes again once the
//   file holds what was written, and that text is kept, after a pause and
//   as the window closes, whenever the report that it had none arrives.
// - A window close waits for no report that a tab has nothing unsaved (a
//   kept copy goes only on proof, e2e/outsideKept.spec.ts): a report
//   removes no copy. A copy such a tab still has holds its text by the time
//   the window goes, which the next start finds in its file, and removes.
// - A document that came back with kept text but couldn't be shown is
//   never closed in Rust, which would remove its copy: an open of its file
//   shows it, with that text.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const D = "/fake/D.md";

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

/** Rust's close request, which the App is told of. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** The App, with A open, "!" typed at the end of its first line, and kept. */
async function keptA(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
}

/**
 * Save A, with the save held back before Rust sees it, and undo back to
 * what A's file holds meanwhile: nothing is unsaved until the save writes.
 */
async function undoDuringSave(page: Page) {
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.defer === null);
  await page.keyboard.press("Control+z");
  await expect(marker(page)).toBeHidden();
  await expect(lines(page).first()).toHaveText("Original A");
}

/** The save held back writes: A's file has "!", and its tab doesn't. */
async function saveWrites(page: Page) {
  await page.evaluate(() => window.rustModel.resume());
  await expectSaved(status(page), 12);
  await expect(marker(page)).toBeVisible();
  await expect(lines(page).first()).toHaveText("Original A");
}

/** The next start has A's tab with the undone text, unsaved, over the file as saved. */
async function undoCameBack(page: Page) {
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await expect(status(page)).toHaveText(
    "1 tab came back with unsaved changes",
  );
  const model = await rust(page);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  expect(model.kept).toMatchObject([
    { path: A, disk: "Original A!\n", text: "Original A\n" },
  ]);
}

test.describe("text undone back to what the file held, while a Save of the text before is on its way, is unsaved once the Save has written", () => {
  test("it is kept after a pause, and comes back after a kill", async ({
    page,
  }) => {
    await keptA(page);
    await undoDuringSave(page);
    // The undo left nothing unsaved, and removed nothing: the copy stays.
    await settle(page);
    expect(await copies(page)).toHaveLength(1);
    await saveWrites(page);
    await expectCopies(page, [{ path: A, text: "Original A\n" }]);
    expect((await rust(page)).documents[0].modified).toBe(true);
    await restart(page);
    await undoCameBack(page);
  });

  test("it is kept by a window close that comes before the pause ends", async ({
    page,
  }) => {
    await keptA(page);
    await undoDuringSave(page);
    await saveWrites(page);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual([]);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await undoCameBack(page);
  });

  test("it is kept by a window close asked for before the Save has written", async ({
    page,
  }) => {
    await keptA(page);
    await undoDuringSave(page);
    await requestClose(page);
    await settle(page);
    expect(await closed(page)).toBe(false);
    await page.evaluate(() => window.rustModel.resume());
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await undoCameBack(page);
  });

  test("the report that nothing was unsaved, arriving after the Save and after the keep, leaves the copy", async ({
    page,
  }) => {
    await keptA(page);
    await expect
      .poll(async () => (await rust(page)).reports.map((r) => r.modified))
      .toEqual([true]);
    // The undo's report waits, and the save writes first.
    await gate(page, "set_modified");
    await undoDuringSave(page);
    expect(await waiting(page, 1)).toEqual([
      { cmd: "set_modified", document: null },
    ]);
    await saveWrites(page);
    // The save removed the copy of what it wrote. The text as it is now is
    // kept as a later edit than the one the report waiting is of.
    await expectCopies(page, [{ path: A, text: "Original A\n" }]);
    await letThrough(page);
    // Then the report that it has unsaved changes again.
    await waiting(page, 1);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await letThrough(page, 0, true);
    await expect
      .poll(async () => (await rust(page)).documents[0].modified)
      .toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await undoCameBack(page);
  });

  test("with that report still on its way when the window closes, the close keeps the text and doesn't wait for it", async ({
    page,
  }) => {
    await keptA(page);
    await gate(page, "set_modified");
    await undoDuringSave(page);
    await waiting(page, 1);
    await saveWrites(page);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await undoCameBack(page);
  });

  test("redone to what the Save wrote, nothing is unsaved again: the copy holds what the file does, and the next start removes it and has the file as saved", async ({
    page,
  }) => {
    await keptA(page);
    await undoDuringSave(page);
    await saveWrites(page);
    await expectCopies(page, [{ path: A, text: "Original A\n" }]);
    await page.keyboard.press("Control+y");
    await expect(lines(page).first()).toHaveText("Original A!");
    await expect(marker(page)).toBeHidden();
    await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    await expect(marker(page)).toBeHidden();
    await expect(status(page)).toHaveText("");
    expect(await copies(page)).toEqual([]);
    expect((await rust(page)).files).toEqual({
      ...FILES,
      [A]: "Original A!\n",
    });
  });

  test("redone at once, and the window closed before the pause ends: nothing is kept, and the next start has the file as saved", async ({
    page,
  }) => {
    await keptA(page);
    await undoDuringSave(page);
    await saveWrites(page);
    await page.keyboard.press("Control+y");
    await expect(marker(page)).toBeHidden();
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([]);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    await expect(marker(page)).toBeHidden();
  });

  test("the Save fails after the undo: nothing is unsaved, the copy holds the saved text, and the file is as it was", async ({
    page,
  }) => {
    await keptA(page);
    await gate(page, "save_file");
    await page.keyboard.press("Control+s");
    await waiting(page, 1);
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await page.evaluate(() => {
      window.calls.failCalls.save_file = "the disk failed";
    });
    await letThrough(page, 0, true);
    await expect(status(page)).toHaveText("Save failed: the disk failed");
    await expect(marker(page)).toBeHidden();
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.keeps.map(({ text }) => text)).toEqual([
      "Original A!\n",
      "Original A\n",
    ]);
    expect(model.files).toEqual(FILES);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(marker(page)).toBeHidden();
    expect(await copies(page)).toEqual([]);
  });

  test("Save As of an untitled tab: the text undone to empty comes back unsaved, in the file's tab", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await newTab(page);
    await page.keyboard.type("x");
    await expectCopies(page, [{ path: null, text: "x" }]);
    await savePick(page, D);
    await page.evaluate(() => (window.rustModel.defer = "save_file_as"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await page.evaluate(() => window.rustModel.resume());
    await expectSaved(status(page), 1);
    await expect(label(page)).toHaveAttribute("title", D);
    await expect(marker(page)).toBeVisible();
    expect((await activeTab(page)).doc).toBe("");

    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([{ path: D, text: "" }]);
    await restart(page);
    await expectTabs(page, ["[D.md •]"]);
    expect((await activeTab(page)).doc).toBe("");
    expect((await rust(page)).files[D]).toBe("x");
  });

  test("a Save asked for while the close waits for another tab's Save, and undone: the close waits for it too, and keeps the text", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls, restarts: true });
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await openTab(page, B);
    await typeAtEnd(page, "?");
    // B's Save is on its way when the close is asked for, which waits for
    // it, with every tab still editable.
    await gate(page, "save_file");
    await page.keyboard.press("Control+s");
    await waiting(page, 1);
    await requestClose(page);
    // Meanwhile A is saved, and undone before that Save has written.
    await tab(page, "A.md").click();
    await expect(label(page)).toHaveAttribute("title", A);
    await page.keyboard.press("Control+s");
    await waiting(page, 2);
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await expect(lines(page).first()).toHaveText("Original A");
    // B's Save writes: the close goes on, but waits for A's.
    await letThrough(page);
    await waitForCount(page, "writes", 1);
    await settle(page);
    expect(await closed(page)).toBe(false);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await letThrough(page, 0, true);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.files).toEqual({
      ...FILES,
      [A]: "Original A!\n",
      [B]: "Original B?\n",
    });
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await restart(page);
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("Original A");
  });
});

test.describe("a window close waits for no report that a tab has nothing unsaved: its copy holds its text by then, and the next start removes it", () => {
  /** The next start: A's tab from its file, `text`, nothing unsaved, no copy. */
  async function cameBackClean(page: Page, text: string) {
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText(text);
    await expect(marker(page)).toBeHidden();
    await expect(status(page)).toHaveText("");
    expect(await copies(page)).toEqual([]);
  }

  test("text kept, then undone, with the report late: the window closes without it, and the next start has the file as it is", async ({
    page,
  }) => {
    await keptA(page);
    await gate(page, "set_modified");
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await expect(lines(page).first()).toHaveText("Original A");
    await waiting(page, 1);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    // The undone text is nowhere any more: the copy holds the tab's.
    expect(await copies(page)).toEqual([{ path: A, text: "Original A\n" }]);
    await cameBackClean(page, "Original A");
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("text kept, then undone, and the app killed before the pause ends: the undone text comes back, unsaved, and nothing is lost", async ({
    page,
  }) => {
    await keptA(page);
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A!");
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("text typed, kept and deleted again while a Save is on its way: the window closes with the copy holding what the file does", async ({
    page,
  }) => {
    await keptA(page);
    await expect
      .poll(async () => (await rust(page)).reports.map((r) => r.modified))
      .toEqual([true]);
    await page.evaluate(() => (window.rustModel.defer = "save_file"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await page.keyboard.type("?");
    await waitForCount(page, "keeps", 2);
    await page.keyboard.press("Backspace");
    // The save writes an earlier edit than the tab's last, so Rust leaves
    // the copy of what was typed since.
    await page.evaluate(() => window.rustModel.resume());
    await expectSaved(status(page), 12);
    await expect(marker(page)).toBeHidden();
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!?\n" }]);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!\n" }]);
    await cameBackClean(page, "Original A!");
  });

  test("a Save's own report late, with nothing typed since: the window closes without it, as the Save removed the copy", async ({
    page,
  }) => {
    await keptA(page);
    await expect
      .poll(async () => (await rust(page)).reports.map((r) => r.modified))
      .toEqual([true]);
    await gate(page, "set_modified");
    await page.keyboard.press("Control+s");
    await expectSaved(status(page), 12);
    await waiting(page, 1);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect(await copies(page)).toEqual([]);
    await cameBackClean(page, "Original A!");
  });

  test("Rust refuses the report: the window closes all the same, and nothing of the tab's is lost or brought back", async ({
    page,
  }) => {
    await keptA(page);
    await openTab(page, B);
    await page.evaluate(() => {
      window.calls.failCalls.set_modified = "the disk failed";
    });
    await tab(page, "A.md").click();
    await page.keyboard.press("Control+z");
    await expect(marker(page)).toBeHidden();
    await tab(page, "B.md").click();
    await typeAtEnd(page, "?");
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A\n" },
      { path: B, text: "Original B?\n" },
    ]);
    await restart(page);
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(marker(page)).toBeHidden();
    expect(await copies(page)).toEqual([{ path: B, text: "Original B?\n" }]);
  });
});

/** A's tab, with a copy of unsaved text an earlier run left for it. */
const SESSION: ModelSession = {
  version: 1,
  tabs: [{ path: A, unsaved: "earlier-1.unsaved" }],
  active: 0,
};
const KEPT: ModelKept[] = [
  {
    name: "earlier-1.unsaved",
    path: A,
    text: "My only unsaved text\n",
    disk: FILES[A],
    owner: "earlier",
  },
];
const ONLY_COPY = [{ path: A, text: "My only unsaved text\n" }];
const NOT_SHOWN = `Couldn't reopen 1 tab from last time: ${A}: its unsaved changes couldn't be shown: Error: no shadow root; they are still kept, for the next start`;
const SHOWN_NOW =
  "These unsaved changes couldn't be shown before, and are shown now";

declare global {
  interface Window {
    /** How many more editor mounts fail (`failMounts`, `failFirstMount`). */
    mountsFail: number;
  }
}

/**
 * In the page, before the App starts: every editor mount fails, until the
 * test sets `window.mountsFail` to 0. Not after a restart.
 */
function failMounts() {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the element, below.
  const attach = Element.prototype.attachShadow;
  window.mountsFail =
    sessionStorage.getItem("mountsFailed") === null ? Infinity : 0;
  Element.prototype.attachShadow = function (options) {
    const host = this.parentElement?.classList.contains("editor-host");
    if (host && window.mountsFail > 0) {
      window.mountsFail -= 1;
      sessionStorage.setItem("mountsFailed", "yes");
      throw new Error("no shadow root");
    }
    return attach.call(this, options);
  };
}

/** As `failMounts`, but only the first editor mount fails. */
function failFirstMount() {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the element, below.
  const attach = Element.prototype.attachShadow;
  window.mountsFail = sessionStorage.getItem("mountsFailed") === null ? 1 : 0;
  Element.prototype.attachShadow = function (options) {
    const host = this.parentElement?.classList.contains("editor-host");
    if (host && window.mountsFail > 0) {
      window.mountsFail -= 1;
      sessionStorage.setItem("mountsFailed", "yes");
      throw new Error("no shadow root");
    }
    return attach.call(this, options);
  };
}

test.describe("kept text that came back but couldn't be shown is never closed in Rust", () => {
  test("its file passed on the command line shows it, with the kept text, and it is kept on from there", async ({
    page,
  }) => {
    errors = await start(page, {
      passed: A,
      session: SESSION,
      kept: KEPT,
      init: [controlCalls, failFirstMount],
      restarts: true,
    });
    await waitForCount(page, "passedOpens", 1);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("My only unsaved text");
    await expect(status(page)).toHaveText(`${SHOWN_NOW}. ${NOT_SHOWN}`);
    let model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 1, path: A },
    ]);
    expect(await copies(page)).toEqual(ONLY_COPY);
    expect(model.files).toEqual(FILES);

    // Its copy is still its own: the next edit replaces it.
    await typeAtEnd(page, "!");
    await expectCopies(page, [{ path: A, text: "My only unsaved text!\n" }]);
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("My only unsaved text!");
    model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.files).toEqual(FILES);
  });

  test("opening its file shows it once it can be shown; until then the open fails, and the copy stays", async ({
    page,
  }) => {
    errors = await start(page, {
      session: SESSION,
      kept: KEPT,
      init: [controlCalls, failMounts],
      restarts: true,
    });
    await expect(status(page)).toHaveText(NOT_SHOWN);
    await expect(emptyState(page)).toBeVisible();

    await open(page, A);
    await expect(status(page)).toHaveText(
      `Open failed: Error: ${A}: its unsaved changes still couldn't be shown: Error: no shadow root; they are still kept, for the next start`,
    );
    await expect(emptyState(page)).toBeVisible();
    expect((await rust(page)).closes).toEqual([]);
    expect(await copies(page)).toEqual(ONLY_COPY);

    await page.evaluate(() => {
      window.mountsFail = 0;
    });
    await open(page, A);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("My only unsaved text");
    await expect(status(page)).toHaveText(SHOWN_NOW);
    const model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.tabs).toEqual([1]);
    expect(await copies(page)).toEqual(ONLY_COPY);

    // Opened again, it is its tab, as any open file's.
    await openTab(page, B);
    await open(page, A);
    await expectTabs(page, ["[A.md •]", "B.md"]);
    expect((await rust(page)).closes).toEqual([]);
  });

  test("never shown, it outlives a window close, and the next start brings it back", async ({
    page,
  }) => {
    errors = await start(page, {
      session: SESSION,
      kept: KEPT,
      init: [controlCalls, failMounts],
      restarts: true,
    });
    await expect(status(page)).toHaveText(NOT_SHOWN);
    await page.evaluate(() => {
      window.mountsFail = 0;
    });
    await openTab(page, B);
    await requestClose(page);
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).closes).toEqual([]);
    expect(await copies(page)).toEqual(ONLY_COPY);
    await restart(page);
    await expect(tab(page, "A.md")).toBeVisible();
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("My only unsaved text");
    await expect(marker(page)).toBeVisible();
    expect(await copies(page)).toEqual(ONLY_COPY);
  });
});
