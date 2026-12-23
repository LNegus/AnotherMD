import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies } from "./appKeep.ts";
import {
  A,
  answer,
  closeButton,
  expectTabs,
  lines,
  openTab,
  restart,
  start,
  status,
  tabStrip,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import {
  answerPrompt,
  check,
  checks,
  expectMarker,
  fileAt,
  heldReplies,
  holdReplies,
  letReplies,
  notice,
  noticeButton,
  outside,
  QUIET_MS,
  reloads,
  watching,
} from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// A file that went, and something back at its path (decided on 2026-11-16):
// "a file reappearing at that path, with any content, is an outside change
// on an unsaved tab". A tab whose file went counts as unsaved, and its text
// is kept. Nothing a check says later takes that back: with the file there
// again, holding what the tab knew or other bytes, the tab stays unsaved,
// with its copy, and its notice offers Reload, which asks, and Keep this
// text. Only a Save, a Save As, a Reload the user agreed to or Don't Save
// settles it, and nothing reloads by itself. Here: the file back as it was,
// and each way of settling it; a stale `unchanged` reply,
// at a tab's close and the window's; the file back and then changed or gone
// again; and, across every order a check's answer can be late or never come
// in, the one rule: the text of a tab whose file has gone is in the tab or
// in a copy, and nothing closes it unasked. The real App on the model of
// the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const GONE = (name: string) =>
  `${name} was moved or deleted. Its text is only in this tab now.`;
const CHANGED = (name: string) =>
  `${name} has changed on disk, and this tab has unsaved changes.`;
const TEXT = "Original A\n";

/** The App, watching, with A open and unedited; its disk outlives it. */
async function openedA(page: Page) {
  errors = await start(page, { init: controlCalls, restarts: true });
  await watching(page);
  await openTab(page, A);
}

/** A's file has gone, its tab says so, and its text is kept. */
async function goneA(page: Page) {
  await openedA(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectCopies(page, [{ path: A, text: TEXT }]);
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

/** The window gains focus: a check is asked for, without waiting for it. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** Long enough for something that mustn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(300);

const alert = (page: Page) => page.getByRole("alert");

const closed = (page: Page) => page.evaluate(() => window.rustModel.closed);

/** Rust asks the webview to close the window. */
async function requestClose(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
}

/**
 * A check is asked for, and Rust answers it, with its reply held on its
 * way to the App: what it found.
 */
async function checkedHeld(page: Page, ...also: string[]) {
  await holdReplies(page, "check_files", ...also);
  const before = await checks(page);
  await focus(page);
  await heldReplies(page, 1);
  expect(await checks(page)).toBe(before + 1);
  return page.evaluate(() => window.rustModel.checks.at(-1));
}

/**
 * The rule, for a tab whose file isn't there: its text is in a copy, and
 * if the window is open, the tab is too.
 */
async function expectTextSafe(page: Page, text = TEXT) {
  expect(await fileAt(page, A)).toBe(null);
  expect(await copies(page)).toContainEqual({ path: A, text });
  if (!(await closed(page)))
    expect((await tabStrip(page)).join()).toContain("A.md");
}

/** A's file went, and is back as it was: the tab says so, and asks. */
async function backA(page: Page) {
  await goneA(page);
  await outside.putBack(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
}

// ---- Back as it was: the user's to settle.

test("a file put back as it was is a change in a tab with unsaved changes: the tab stays unsaved, with its copy and a notice that offers Reload and Keep this text, and nothing reloads by itself", async ({
  page,
}) => {
  await backA(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectMarker(page, "A.md", "changed");
  await expect(noticeButton(page, "Reload")).toBeVisible();
  await expect(noticeButton(page, "Keep this text")).toBeVisible();
  // Through further checks, and longer than a tab is left alone before it
  // reloads by itself.
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  expect(await copies(page)).toEqual([{ path: A, text: TEXT }]);
  // Closing it asks.
  await answer(page, "cancel");
  await closeButton(page, "A.md").click();
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
});

test("Reload on a file that came back as it was asks; agreed to, the tab has nothing unsaved again, and its copy goes when it closes, which reads the file", async ({
  page,
}) => {
  await backA(page);
  await noticeButton(page, "Reload").click();
  await expect(page.getByRole("dialog")).toContainText("Reload A.md from disk?");
  // Cancel changes nothing.
  await answerPrompt(page, "Cancel");
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  expect(await reloads(page)).toEqual([]);
  await noticeButton(page, "Reload").click();
  await answerPrompt(page, "Reload");
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await reloads(page)).toEqual([{ id: 1, result: A }]);
  // The reload removed nothing.
  await settle(page);
  expect(await copies(page)).toEqual([{ path: A, text: TEXT }]);
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.closedAs).toEqual(["unchanged"]);
  expect(await copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe(TEXT);
});

test("Save on a file that came back as it was writes without asking, and the tab has nothing unsaved again", async ({
  page,
}) => {
  await backA(page);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 11);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectTabs(page, ["[A.md]"]);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);
  await expectCopies(page, []);
  expect(await fileAt(page, A)).toBe(TEXT);
});

test("Keep this text on a file that came back hides the notice and settles nothing: the tab stays unsaved and marked, and Don't Save at its close drops it, and its copy", async ({
  page,
}) => {
  await backA(page);
  await noticeButton(page, "Keep this text").click();
  await expect(notice(page)).toHaveCount(0);
  await expectTabs(page, ["[A.md •]"]);
  await expectMarker(page, "A.md", "changed");
  await check(page);
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: TEXT }]);
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expectTabs(page, []);
  expect((await rust(page)).closedAs).toEqual(["discard"]);
  expect(await copies(page)).toEqual([]);
  expect(await fileAt(page, A)).toBe(TEXT);
});

test("a tab edited after its file went, and the file back as it was: it stays unsaved, with the notice; its changes undone, it is unsaved still, and its copy holds its text", async ({
  page,
}) => {
  await goneA(page);
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await outside.putBack(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectCopies(page, [{ path: A, text: TEXT }]);
  await expectTabs(page, ["[A.md •]"]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
});

// ---- Back, and then something else.

test("a file back as it was, and then changed by another program: the tab never reloads by itself, its text and its copy are as they were, and a start after a crash brings its text back", async ({
  page,
}) => {
  await backA(page);
  await outside.change(page, A, "Other bytes\n");
  await check(page);
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  expect(await reloads(page)).toEqual([]);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: TEXT }]);
  await restart(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await fileAt(page, A)).toBe("Other bytes\n");
});

test("a file back with other bytes: the notice says it changed, and Reload asks; Cancel keeps the tab's text and its copy", async ({
  page,
}) => {
  await goneA(page);
  await outside.change(page, A, "Other bytes\n");
  await check(page);
  await expect(alert(page)).toHaveText(CHANGED("A.md"));
  await page.waitForTimeout(QUIET_MS + 300);
  await check(page);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await reloads(page)).toEqual([]);
  await noticeButton(page, "Reload").click();
  await expect(page.getByRole("dialog")).toContainText("Reload A.md from disk?");
  await answerPrompt(page, "Cancel");
  await expect(lines(page).first()).toHaveText("Original A");
  await expectTabs(page, ["[A.md •]"]);
  expect(await copies(page)).toEqual([{ path: A, text: TEXT }]);
});

test("a file back as it was and gone again: the notice follows the file, and the tab is unsaved, with its copy, throughout", async ({
  page,
}) => {
  await backA(page);
  await outside.remove(page, A);
  await check(page);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectMarker(page, "A.md", "gone");
  await expectTabs(page, ["[A.md •]"]);
  await expectTextSafe(page);
});

// ---- Said to be back, and not there.

test("a stale reply that the file is back, the file deleted again before it arrives: nothing is taken away, and the tab stays unsaved, with its copy", async ({
  page,
}) => {
  await goneA(page);
  await outside.putBack(page, A);
  expect(await checkedHeld(page)).toEqual([
    { id: 1, disk: "unchanged", after: 0 },
  ]);
  await outside.remove(page, A);
  await letReplies(page, ["check_files"]);
  await holdReplies(page);
  await settle(page);
  await expectTabs(page, ["[A.md •]"]);
  await expectTextSafe(page);
  // The checks that follow say it has gone, again.
  await check(page);
  expect(await page.evaluate(() => window.rustModel.checks.at(-1))).toEqual([
    { id: 1, disk: "gone", after: 0 },
  ]);
  await expect(alert(page)).toHaveText(GONE("A.md"));
  await expectTabs(page, ["[A.md •]"]);
  await expectTextSafe(page);
});

// A stale `unchanged` reply, at a tab's close and at the window's.
for (const close of ["tab", "window"] as const) {
  test(`a stale reply that the file is back must not drop the only kept text at the ${close}'s close`, async ({
    page,
  }) => {
    await goneA(page);
    await outside.putBack(page, A);
    expect(await checkedHeld(page)).toEqual([
      { id: 1, disk: "unchanged", after: 0 },
    ]);
    await outside.remove(page, A);
    if (close === "window") await requestClose(page);
    await letReplies(page, ["check_files"]);
    await holdReplies(page);
    if (close === "tab") {
      await page.waitForTimeout(100);
      await closeButton(page, "A.md").click();
      // Asked, not dropped: Cancel, with no answer given.
      expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
      await settle(page);
      await expectTabs(page, ["[A.md •]"]);
      await expectTextSafe(page);
      return;
    }
    await expect.poll(() => closed(page)).toBe(true);
    expect((await rust(page)).questions).toEqual([]);
    await expectTextSafe(page);
    await restart(page);
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expectTextSafe(page);
  });
}

// ---- The rule, across the orders.

// In each, A's file is not there at the end, whatever the app has heard
// by then: the last thing another program did was delete it. Then the
// tab's close button, or a request to close the window. Whatever is late
// or never comes, A's text must be in a copy, and the tab still open or
// brought back by the next start.
const ORDERS: Record<string, (page: Page) => Promise<void>> = {
  "deleted, and the check that found it missing is waiting to look again":
    async (page) => {
      await openedA(page);
      await check(page);
      await outside.remove(page, A);
      const looking = await page.evaluate(() => {
        window.rustModel.holdAgain = true;
        return window.rustModel.lookingAgain;
      });
      await focus(page);
      await page.waitForFunction(
        (looking) => window.rustModel.lookingAgain > looking,
        looking,
      );
    },
  "deleted, and the check that finds it gone is out": async (page) => {
    await openedA(page);
    await outside.remove(page, A);
    expect(await checkedHeld(page)).toEqual([
      { id: 1, disk: "gone", after: 0 },
    ]);
  },
  "deleted, and the check that would find it gone hasn't reached Rust":
    async (page) => {
      await openedA(page);
      await outside.remove(page, A);
      await page.evaluate(() => {
        window.rustModel.defer = "check_files";
      });
      await focus(page);
      await page.waitForFunction(() => window.rustModel.defer === null);
    },
  "deleted, and the check that would find it gone fails": async (page) => {
    await openedA(page);
    await outside.remove(page, A);
    await page.evaluate(() => {
      window.rustModel.reject = "check_files";
    });
    await focus(page);
    await expect(status(page)).toContainText("Couldn't check the open files");
  },
  "found gone, put back, deleted again, and the reply that it is back is out":
    async (page) => {
      await goneA(page);
      await outside.putBack(page, A);
      await checkedHeld(page);
      await outside.remove(page, A);
    },
  "found gone, put back, deleted again, and the reply that it is back has just arrived":
    async (page) => {
      await goneA(page);
      await outside.putBack(page, A);
      await checkedHeld(page);
      await outside.remove(page, A);
      await letReplies(page, ["check_files"]);
    },
  "found gone, back with other bytes and told so, then deleted again":
    async (page) => {
      await goneA(page);
      await outside.change(page, A, "Other bytes\n");
      await check(page);
      await expect(alert(page)).toHaveText(CHANGED("A.md"));
      await outside.remove(page, A);
    },
  "found gone, put back, told back and found gone again": async (page) => {
    await goneA(page);
    await outside.putBack(page, A);
    await check(page);
    await expect(alert(page)).toHaveText(CHANGED("A.md"));
    await outside.remove(page, A);
    await check(page);
  },
  "found gone, put back, changed, put back again, each told, then deleted":
    async (page) => {
      await goneA(page);
      await outside.putBack(page, A);
      await check(page);
      await outside.change(page, A, "Other bytes\n");
      await check(page);
      await outside.putBack(page, A);
      await check(page);
      await page.waitForTimeout(QUIET_MS + 300);
      await check(page);
      await outside.remove(page, A);
    },
  "saved, deleted and found gone, with the save's reply and the check's still out":
    async (page) => {
      await openedA(page);
      await holdReplies(page, "save_file");
      await page.keyboard.press("Control+s");
      await heldReplies(page, 1);
      await outside.remove(page, A);
      await holdReplies(page, "save_file", "check_files");
      await focus(page);
      await heldReplies(page, 2);
      expect((await rust(page)).checks.at(-1)).toEqual([
        { id: 1, disk: "gone", after: 1 },
      ]);
      // The save's reply first: the check's is still out.
      await letReplies(page, ["save_file"]);
    },
};

for (const [name, order] of Object.entries(ORDERS)) {
  for (const close of ["tab", "window"] as const) {
    test(`no text lost, nothing closed unasked: ${name}, then the ${close} is closed`, async ({
      page,
    }) => {
      await order(page);
      expect(await fileAt(page, A)).toBe(null);
      if (close === "tab") {
        // Cancel, with no answer given: asked, and kept.
        await answer(page, "cancel");
        await closeButton(page, "A.md").click();
        expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
        await settle(page);
        expect((await tabStrip(page)).join()).toContain("A.md");
        // What is still out arrives late: the text is still there.
        await holdReplies(page);
        await page.evaluate(() => {
          for (const reply of window.replies?.held.splice(0) ?? []) reply.go();
          if (window.rustModel.defer === null) window.rustModel.resume();
          window.rustModel.lookAgain();
        });
        await check(page);
        await expect(lines(page).first()).toHaveText("Original A");
        await expectTabs(page, ["[A.md •]"]);
        await expectCopies(page, [{ path: A, text: TEXT }]);
        return;
      }
      await requestClose(page);
      await expect.poll(() => closed(page)).toBe(true);
      expect((await rust(page)).questions).toEqual([]);
      await expectTextSafe(page);
      await restart(page);
      await expectTabs(page, ["[A.md •]"]);
      await expect(lines(page).first()).toHaveText("Original A");
      await expectTextSafe(page);
    });
  }
}
