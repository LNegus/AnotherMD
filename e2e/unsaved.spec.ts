import { expect, type Page, test } from "@playwright/test";
import { controlCalls, DISK_FULL, fullDisk } from "./appKeep.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { active, installRust, rust, type SaveChoice } from "./rust.ts";

// Asking before unsaved changes are dropped, in the real App
// (src/document.ts) with Tauri's IPC replaced by the model of the Rust
// commands (e2e/rust.ts). A request to close the window meets each answer
// to Rust's question (Save, which succeeds, fails, or is an untitled
// document's Save As that is cancelled or not; Don't Save; Cancel), and
// must leave the right document, marker and files. The question itself is
// Rust's native dialog, which the model stands in for: it records the
// document the question named and gives the test's answer. So does Rust's
// own dialog, Close Without Saving or Cancel, for a close the webview
// doesn't answer or can't be told about. The close decision is a cargo test
// too (src-tauri/src/unsaved.rs).
//
// Before the app had tabs, New and Open replaced the document, so they
// asked too, and this spec ran each answer through them as well. Now they
// open a tab of their own and drop nothing, so they ask nothing: closing a
// tab asks instead (e2e/tabsClose.spec.ts), and closing the window asks
// about every unsaved tab (e2e/tabsQuit.spec.ts). Here, mostly with one
// tab.
//
// Then the races that each once dropped text
// unasked, as they stand with tabs: an edit typed once a close had gone
// ahead but before the window had gone, which the tab refuses until then
// (and accepts again if the close doesn't happen); an edit typed into a
// tab that New showed while a close, asked for before it was shown, was
// still under way (the actions run one at a time, each looking at the tabs
// there are when its turn comes, and none after Rust has taken a close);
// and a close request before Rust's flag had heard of the first edit,
// which Rust now passes on to the webview whatever the flag says. If the
// App hasn't given Rust its channel (it is on its way, or Rust refused
// it), Rust asks itself while any document is open, whatever the flags
// say, and closes at once only with none open.
// Opening no longer makes the tab shown read-only: what is typed into it
// while an open is under way is kept.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const T = "/fake/T.md";
const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [T]: "Tasks\n\n- [ ] task\n",
};

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES });
  // A close keeps each tab's unsaved text and asks nothing, unless the
  // text can't be kept. Here it never can, as on a full disk, so each close
  // asks, as every close once did.
  await page.addInitScript(controlCalls);
  await page.addInitScript(fullDisk);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  // The App has given Rust its channel for notices.
  await page.waitForFunction(() => window.rustModel.listeners > 0);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");
const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');
const firstLine = (page: Page) => page.locator(FIRST_BLOCK).first();
/** The close button of the one tab open. */
const closeTab = (page: Page) => page.getByRole("button", { name: /^Close / });

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
}

async function typeAtEnd(page: Page, text: string) {
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** The marker shows `modified`, and Rust's flag has caught up with it. */
async function expectModified(page: Page, modified: boolean) {
  if (modified) await expect(marker(page)).toBeVisible();
  else await expect(marker(page)).toBeHidden();
  await expect.poll(async () => (await active(page))?.modified).toBe(modified);
}

/** Answer Rust's next questions with `answers`, in turn. */
async function answer(page: Page, ...answers: SaveChoice[]) {
  await page.evaluate((answers) => {
    window.rustModel.answers.push(...answers);
  }, answers);
}

/** Set what the next save dialog returns: a path, or null to cancel. */
async function savePick(page: Page, path: string | null) {
  await page.evaluate((path) => window.rustModel.savePicks.push(path), path);
}

/** A's text with "!" typed, unsaved. The question names it `A.md`. */
async function editA(page: Page) {
  await open(page, A);
  await typeAtEnd(page, "!");
  await expectModified(page, true);
}

/** An untitled document with "Draft" typed, unsaved. */
async function editUntitled(page: Page) {
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await typeAtEnd(page, "Draft");
  await expectModified(page, true);
}

/** Wait until Rust has asked `n` questions, and return their names. */
async function waitForQuestions(page: Page, n: number) {
  await page.waitForFunction((n) => window.rustModel.questions.length >= n, n);
  return (await rust(page)).questions;
}

interface Route {
  readonly name: string;
  /** What the status line says didn't happen, when a save stops it. */
  readonly stopped: string;
  start(page: Page): Promise<void>;
  /** It has gone ahead. */
  wentAhead(page: Page): Promise<void>;
  /** It has finished without going ahead. */
  stayed(page: Page): Promise<void>;
}

/** Give a route that has nothing to show for not going ahead time to. */
const settle = (page: Page) => page.waitForTimeout(300);

// Now the only route here: New and Open no longer drop anything.
const CLOSE: Route = {
  name: "a request to close the window",
    stopped: "The window stays open",
    async start(page) {
      expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
        "webview",
      );
    },
    async wentAhead(page) {
      await expect.poll(async () => (await rust(page)).closed).toBe(true);
      expect((await rust(page)).closeAnswers).toEqual([
        { request: 1, close: true },
      ]);
    },
    async stayed(page) {
      await page.waitForFunction(
        () => window.rustModel.closeAnswers.length > 0,
      );
      const model = await rust(page);
      expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
      expect(model.closed).toBe(false);
      expect(model.pendingClose).toBeNull();
    },
};

const routes: Route[] = [CLOSE];

for (const route of routes) {
  test.describe(route.name, () => {
    test("with nothing unsaved, goes ahead without asking", async ({
      page,
    }) => {
      await open(page, A);
      // Edited, then undone back to the text as opened: nothing unsaved.
      await typeAtEnd(page, "!");
      await expectModified(page, true);
      await page.keyboard.press("Control+z");
      await expectModified(page, false);
      // A close too: Rust tells the webview, which answers at once.
      await route.start(page);
      await route.wentAhead(page);
      const model = await rust(page);
      expect(model.questions).toEqual([]);
      expect(model.files).toEqual(FILES);
    });

    test("Save writes the document, then goes ahead", async ({ page }) => {
      await editA(page);
      await answer(page, "save");
      await route.start(page);
      await route.wentAhead(page);
      const model = await rust(page);
      expect(model.questions).toEqual(["A.md"]);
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
    });

    test("Save on an untitled document is Save As, then goes ahead", async ({
      page,
    }) => {
      await editUntitled(page);
      await answer(page, "save");
      await savePick(page, C);
      await route.start(page);
      await route.wentAhead(page);
      const model = await rust(page);
      expect(model.questions).toEqual(["Untitled"]);
      expect(model.saveDialogs).toEqual([{ name: "Untitled.md", folder: null }]);
      expect(model.files).toEqual({ ...FILES, [C]: "Draft" });
    });

    test("a Save that fails stops it, keeping the document and its marker", async ({
      page,
    }) => {
      await editA(page);
      await answer(page, "save");
      await page.evaluate(
        () => (window.rustModel.failNextWrite = "Permission denied"),
      );
      await route.start(page);
      await expect(status(page)).toHaveText(
        `Save failed: ${A}: Permission denied. ${route.stopped}, and the unsaved changes are still here.`,
      );
      await route.stayed(page);
      await expect(label(page)).toHaveAttribute("title", A);
      await expect(firstLine(page)).toHaveText("Original A!");
      await expectModified(page, true);
      const model = await rust(page);
      expect(model.questions).toEqual(["A.md"]);
      expect(model.files).toEqual(FILES);
      expect(model.closed).toBe(false);
    });

    test("a cancelled Save As stops it, keeping the document and its marker", async ({
      page,
    }) => {
      await editUntitled(page);
      await answer(page, "save");
      await savePick(page, null);
      await route.start(page);
      await expect(status(page)).toHaveText(
        `Save As cancelled: nothing was written. ${route.stopped}, and the unsaved changes are still here.`,
      );
      await route.stayed(page);
      await expect(label(page)).toHaveAttribute("title", "Untitled");
      await expect(firstLine(page)).toHaveText("Draft");
      await expectModified(page, true);
      const model = await rust(page);
      expect(model.questions).toEqual(["Untitled"]);
      expect(model.saveDialogs).toHaveLength(1);
      expect(model.writes).toEqual([]);
      expect(model.files).toEqual(FILES);
      expect(model.closed).toBe(false);
    });

    test("Don't Save goes ahead, and the file keeps what it had", async ({
      page,
    }) => {
      await editA(page);
      await answer(page, "discard");
      await route.start(page);
      await route.wentAhead(page);
      const model = await rust(page);
      expect(model.questions).toEqual(["A.md"]);
      expect(model.writes).toEqual([]);
      expect(model.files).toEqual(FILES);
    });

    test("Cancel changes nothing, and asks again next time", async ({
      page,
    }) => {
      await editA(page);
      await answer(page, "cancel");
      await route.start(page);
      await waitForQuestions(page, 1);
      await route.stayed(page);
      await expect(label(page)).toHaveAttribute("title", A);
      await expect(firstLine(page)).toHaveText("Original A!");
      await expectModified(page, true);
      // The status line says why it was asked about.
      await expect(status(page)).toHaveText(
        `The unsaved changes couldn't be kept: ${DISK_FULL}. The window stays open, and the unsaved changes are still here.`,
      );
      let model = await rust(page);
      expect(model.questions).toEqual(["A.md"]);
      expect(model.writes).toEqual([]);
      expect(model.files).toEqual(FILES);
      expect(model.closed).toBe(false);

      // Asked again, and this time Don't Save.
      await page.evaluate(() => (window.rustModel.closeAnswers = []));
      await answer(page, "discard");
      expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
        "webview",
      );
      await expect.poll(async () => (await rust(page)).closed).toBe(true);
      expect((await rust(page)).closeAnswers).toEqual([
        { request: 2, close: true },
      ]);
      model = await rust(page);
      expect(model.questions).toEqual(["A.md", "A.md"]);
      expect(model.files).toEqual(FILES);
    });
  });
}

test("a save already in flight finishes first, and then nothing is asked", async ({
  page,
}) => {
  await editA(page);
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  // A close request while the save's reply is held: it waits for it.
  await CLOSE.start(page);
  await settle(page);
  expect((await rust(page)).closeAnswers).toEqual([]);
  await page.evaluate(() => window.rustModel.release());
  await CLOSE.wentAhead(page);
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
});

// A tab once could change while the close's Save was writing, and was
// asked about again. Now every tab is read-only from the start of a close,
// so there is nothing typed since to ask about.
test("text typed while a close's Save is writing is refused, and the window closes with what was saved", async ({
  page,
}) => {
  await editA(page);
  await answer(page, "save", "cancel");
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await CLOSE.start(page);
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  await page.keyboard.type("?");
  await page.evaluate(() => window.rustModel.release());
  await CLOSE.wentAhead(page);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(firstLine(page)).toHaveText("Original A!");
  await expectModified(page, false);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
});

test("a second close request while the question is up gets Rust's own question", async ({
  page,
}) => {
  await editA(page);
  await answer(page, "discard");
  // The question is up until release().
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await waitForQuestions(page, 1);
  // Unanswered: Rust asks itself, and tells the webview of no request,
  // only that its own question is up, and then, at Cancel, that it isn't.
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "here",
  );
  let model = await rust(page);
  expect(model.askedHere).toBe(1);
  expect(model.notices).toEqual([
    { kind: "close", request: 1 },
    { kind: "question", up: true },
    { kind: "question", up: false },
  ]);
  expect(model.closed).toBe(false);

  // The webview's answer, when it comes, still closes the window.
  await page.evaluate(() => window.rustModel.release());
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  model = await rust(page);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(model.files).toEqual(FILES);
});

test("a close request after a tab's close question was cancelled asks again", async ({
  page,
}) => {
  // The tab's Cancel and a close's question are separate: each asks.
  await editA(page);
  await answer(page, "cancel", "save");
  await closeTab(page).click();
  await waitForQuestions(page, 1);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "A.md"]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
});

/** Wait until Rust has added document `id`. */
async function waitForRust(page: Page, id: number) {
  await page.waitForFunction((id) => window.rustModel.id === id, id);
}

// Before the app had tabs, New and Open made the document read-only once
// they went ahead, as it was about to be replaced. Now they replace
// nothing, so the tab shown can change while they are under way, and keeps
// what is typed.
test.describe("while an open is under way, the tab shown can still change", () => {
  for (const action of ["New", "Open"] as const) {
    test(`${action}: typing while Rust's reply is on its way is kept`, async ({
      page,
    }) => {
      await open(page, A);
      await page.evaluate(
        ([action, B]) => {
          if (action === "Open") window.rustModel.openPicks.push(B);
          window.rustModel.hold = action === "New" ? "new_file" : "open_file";
        },
        [action, B],
      );
      await page.keyboard.press(action === "New" ? "Control+n" : "Control+o");
      // Rust has made the next document; A is still shown.
      await waitForRust(page, 2);
      await typeAtEnd(page, "KEPT");
      await expect(firstLine(page)).toHaveText("Original AKEPT");
      await page.evaluate(() => window.rustModel.release());
      await expect(label(page)).toHaveAttribute("title", action === "New" ? "Untitled" : B);
      // A's tab keeps it, unsaved.
      await page.getByRole("tab", { name: "A.md" }).click();
      await expect(firstLine(page)).toHaveText("Original AKEPT");
      await expectModified(page, true);
      const model = await rust(page);
      expect(model.questions).toEqual([]);
      expect(model.writes).toEqual([]);
      expect(model.files).toEqual(FILES);
    });
  }

  test("an Open whose dialog is up, then cancelled or failing, leaves the tab as typed", async ({
    page,
  }) => {
    await open(page, A);
    // Open's dialog is up (its call deferred), and is then cancelled.
    await page.evaluate(() => (window.rustModel.defer = "open_file"));
    await page.keyboard.press("Control+o");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await typeAtEnd(page, "x");
    await expect(firstLine(page)).toHaveText("Original Ax");
    await page.evaluate(() => window.rustModel.resume());
    await expect(label(page)).toHaveAttribute("title", A);
    await typeAtEnd(page, "!");
    await expect(firstLine(page)).toHaveText("Original Ax!");
    await expectModified(page, true);

    // The open fails: the tab and its unsaved changes stay, and it can
    // change again.
    await page.evaluate(() =>
      window.rustModel.openPicks.push("/fake/missing.md"),
    );
    await page.keyboard.press("Control+o");
    await expect(status(page)).toHaveText(
      "Open failed: /fake/missing.md: No such file",
    );
    await typeAtEnd(page, "?");
    await expect(firstLine(page)).toHaveText("Original Ax!?");
    await expectModified(page, true);
    const model = await rust(page);
    expect(model.questions).toEqual([]);
    expect(model.files).toEqual(FILES);
  });
});

test.describe("once a close goes ahead, the tabs can't change until they are gone", () => {
  test("a task's checkbox can't change a tab while its close question is up", async ({
    page,
  }) => {
    await open(page, T);
    await typeAtEnd(page, "!");
    await expectModified(page, true);
    const box = page.locator("input.cm-lp-task");
    await expect(box).not.toBeChecked();
    await answer(page, "cancel");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await closeTab(page).click();
    await waitForQuestions(page, 1);
    await box.click();
    await expect(box).not.toBeChecked();
    await page.evaluate(() => window.rustModel.release());
    await expect(status(page)).toContainText("Cancelled.");
    // Cancelled: it can change again.
    await box.click();
    await expect(box).toBeChecked();
    expect((await rust(page)).files).toEqual(FILES);
  });

  test("a close the webview has answered: typing is refused until the window has gone", async ({
    page,
  }) => {
    await open(page, A);
    await page.evaluate(() => (window.rustModel.hold = "answer_close"));
    await CLOSE.start(page);
    await page.waitForFunction(() => window.rustModel.closeAnswers.length > 0);
    await typeAtEnd(page, "UNSAVED");
    await expect(firstLine(page)).toHaveText("Original A");
    await page.evaluate(() => window.rustModel.release());
    const model = await rust(page);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.closed).toBe(true);
    expect(model.questions).toEqual([]);
    expect(model.reports).toEqual([]);
  });

  test("while the question is up too, and if Rust then doesn't close, it can change again", async ({
    page,
  }) => {
    await editA(page);
    await answer(page, "discard");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await CLOSE.start(page);
    await waitForQuestions(page, 1);
    await typeAtEnd(page, "x");
    await expect(firstLine(page)).toHaveText("Original A!");
    // The request is no longer the one Rust waits for (as after the page
    // was loaded again), so Rust doesn't take the answer.
    await page.evaluate(() => {
      window.rustModel.pendingClose = null;
      window.rustModel.release();
    });
    await page.waitForFunction(() => window.rustModel.closeAnswers.length > 0);
    let model = await rust(page);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.closed).toBe(false);
    await typeAtEnd(page, "?");
    await expect(firstLine(page)).toHaveText("Original A!?");
    await expectModified(page, true);
    model = await rust(page);
    expect(model.files).toEqual(FILES);
  });
});

test.describe("an action asked for while another is under way waits its turn", () => {
  test("Open asked for while New's reply is on its way opens after it, and the untitled tab keeps what is typed meanwhile", async ({
    page,
  }) => {
    await open(page, A);
    await page.evaluate(() => (window.rustModel.hold = "new_file"));
    await page.keyboard.press("Control+n");
    await waitForRust(page, 2);
    // Open is asked for while A is still shown; its dialog would come up
    // with its call (deferred).
    await page.evaluate((B) => {
      window.rustModel.openPicks.push(B);
      window.rustModel.defer = "open_file";
    }, B);
    await page.keyboard.press("Control+o");
    await settle(page);
    // It waits for New: Rust hasn't seen its call.
    let model = await rust(page);
    expect(model.defer).toBe("open_file");
    expect(model.id).toBe(2);

    await page.evaluate(() => window.rustModel.release());
    await expect(label(page)).toHaveAttribute("title", "Untitled");
    // Open's turn: its dialog is up, and the untitled tab can change.
    await page.waitForFunction(() => window.rustModel.defer === null);
    await typeAtEnd(page, "Draft");
    await expectModified(page, true);

    await page.evaluate(() => window.rustModel.resume());
    await expect(label(page)).toHaveAttribute("title", B);
    await expect(firstLine(page)).toHaveText("Original B");
    model = await rust(page);
    expect(model.tabs).toEqual([1, 2, 3]);
    expect(model.questions).toEqual([]);
    expect(model.writes).toEqual([]);
    expect(model.documents.map(({ modified }) => modified)).toEqual([
      false,
      true,
      false,
    ]);
    expect(model.files).toEqual(FILES);
  });

  test("New asked for while a close answer is on its way to Rust doesn't happen once Rust takes it", async ({
    page,
  }) => {
    await open(page, A);
    await page.evaluate(() => (window.rustModel.defer = "answer_close"));
    await CLOSE.start(page);
    await page.waitForFunction(() => window.rustModel.defer === null);
    await page.keyboard.press("Control+n");
    await settle(page);
    // New waits for the close: A is still shown, and can't change.
    await expect(label(page)).toHaveAttribute("title", A);
    await typeAtEnd(page, "UNSAVED");
    await expect(firstLine(page)).toHaveText("Original A");

    await page.evaluate(() => window.rustModel.resume());
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    await settle(page);
    // The window is going with A, which had nothing unsaved; New never
    // showed a tab for it to take.
    await expect(label(page)).toHaveAttribute("title", A);
    await typeAtEnd(page, "UNSAVED");
    await expect(firstLine(page)).toHaveText("Original A");
    const model = await rust(page);
    expect(model.id).toBe(1);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.questions).toEqual([]);
    expect(model.writes).toEqual([]);
    expect(model.reports).toEqual([]);
    expect(model.files).toEqual(FILES);
  });

  test("New asked for while a close answer is on its way goes ahead if Rust doesn't take it", async ({
    page,
  }) => {
    await open(page, A);
    await page.evaluate(() => (window.rustModel.defer = "answer_close"));
    await CLOSE.start(page);
    await page.waitForFunction(() => window.rustModel.defer === null);
    await page.keyboard.press("Control+n");
    await settle(page);
    await expect(label(page)).toHaveAttribute("title", A);
    // The request is no longer the one Rust waits for (as after the page
    // was loaded again), so Rust doesn't take the answer.
    await page.evaluate(() => {
      window.rustModel.pendingClose = null;
      window.rustModel.resume();
    });
    await expect(label(page)).toHaveAttribute("title", "Untitled");
    await typeAtEnd(page, "Draft");
    await expectModified(page, true);
    const model = await rust(page);
    expect(model.closed).toBe(false);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.questions).toEqual([]);
  });

  test("a close request while New's reply is on its way waits for New, and asks about every tab there is then", async ({
    page,
  }) => {
    await editA(page);
    await answer(page, "discard");
    await page.evaluate(() => (window.rustModel.hold = "new_file"));
    await page.keyboard.press("Control+n");
    await waitForRust(page, 2);
    await CLOSE.start(page);
    await settle(page);
    // It waits for New.
    let model = await rust(page);
    expect(model.closeAnswers).toEqual([]);
    expect(model.questions).toEqual([]);

    await page.evaluate(() => window.rustModel.release());
    // A, unsaved, is asked about (Don't Save); the untitled tab New showed
    // has nothing unsaved; and the window closes.
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    model = await rust(page);
    expect(model.questions).toEqual(["A.md"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.files).toEqual(FILES);
  });

  test("a tab's close asked for while Open's dialog is up waits for it, and asks about the tab as it is then", async ({
    page,
  }) => {
    await editA(page);
    await answer(page, "cancel");
    // Open's dialog is up (its call deferred).
    await page.evaluate(() => (window.rustModel.defer = "open_file"));
    await page.keyboard.press("Control+o");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await closeTab(page).click();
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);
    // A isn't read-only until its close's turn: this is kept, and asked
    // about.
    await typeAtEnd(page, "?");
    await expect(firstLine(page)).toHaveText("Original A!?");

    // The dialog is cancelled: the close's turn. Cancel: A stays.
    await page.evaluate(() => window.rustModel.resume());
    await waitForQuestions(page, 1);
    await expect(status(page)).toContainText("Cancelled.");
    await expect(label(page)).toHaveAttribute("title", A);
    await expect(firstLine(page)).toHaveText("Original A!?");
    await expectModified(page, true);
    const model = await rust(page);
    expect(model.questions).toEqual(["A.md"]);
    expect(model.id).toBe(1);
    expect(model.files).toEqual(FILES);
  });
});

test("a close before Rust's flag has heard of the first edit still asks", async ({
  page,
}) => {
  await open(page, A);
  // The edit's report is still on its way: Rust's flag says nothing is
  // unsaved.
  await page.evaluate(() => (window.rustModel.defer = "set_modified"));
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect((await active(page))?.modified).toBe(false);

  // Rust passes the request on, and the webview, which has the edit, asks.
  // Cancel: the window stays, with the edit.
  await answer(page, "cancel", "save");
  await CLOSE.start(page);
  await CLOSE.stayed(page);
  await expect(firstLine(page)).toHaveText("Original A!");
  await expect(marker(page)).toBeVisible();

  // Asked again, Save: the edit is written, then the window closes.
  await page.evaluate(() => (window.rustModel.closeAnswers = []));
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md", "A.md"]);
  expect(model.closeAnswers).toEqual([{ request: 2, close: true }]);
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  await page.evaluate(() => window.rustModel.resume());
});

test.describe("with no page to tell, Rust asks about a close while a document is open", () => {
  // The App gives Rust its channel for notices as it starts (src/document.ts,
  // `listen()`), and lets the user edit meanwhile, or if Rust refuses it.
  // Until then Rust has only the flags `set_modified` keeps, which can be an
  // edit behind: it asks its own question while any document is open, and
  // closes the window at once only with none open
  // (src-tauri/src/unsaved.rs).
  const REGISTRATIONS = [
    {
      name: "the App's channel still on its way to Rust",
      setup: () => {
        window.rustModel.defer = "notices";
      },
      arrived: () => window.rustModel.defer === null,
    },
    {
      name: "the App's channel refused",
      setup: () => {
        window.rustModel.reject = "notices";
      },
      arrived: () => window.rustModel.reject === null,
    },
  ];
  type Registration = (typeof REGISTRATIONS)[number];

  /** Load the App again, with Rust not yet, or never, having its channel. */
  async function startWithoutChannel(page: Page, registration: Registration) {
    await page.addInitScript(registration.setup);
    await page.reload();
    await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
    await page.waitForFunction(registration.arrived);
    expect((await rust(page)).listeners).toBe(0);
  }

  const requestClose = (page: Page) =>
    page.evaluate(() => window.rustModel.requestClose());

  /** Rust's own question has been asked `n` times, and the window is open. */
  async function expectAskedHere(page: Page, n: number) {
    const model = await rust(page);
    expect(model.askedHere).toBe(n);
    expect(model.closed).toBe(false);
    // The App wasn't told, and asked nothing.
    expect(model.notices).toEqual([]);
    expect(model.questions).toEqual([]);
  }

  /** Close Without Saving: the window closes, and nothing was written. */
  async function closeWithoutSaving(page: Page, n: number) {
    await page.evaluate(() => window.rustModel.hereAnswers.push("close"));
    expect(await requestClose(page)).toBe("here");
    const model = await rust(page);
    expect(model.askedHere).toBe(n);
    expect(model.closed).toBe(true);
    expect(model.writes).toEqual([]);
    expect(model.files).toEqual(FILES);
  }

  for (const registration of REGISTRATIONS) {
    test.describe(registration.name, () => {
      test("a close with an edit Rust's flag has heard of asks; Cancel keeps the edit", async ({
        page,
      }) => {
        await startWithoutChannel(page, registration);
        await open(page, A);
        await typeAtEnd(page, "!");
        await expectModified(page, true);

        // Cancel: the window stays, with the edit, which can still change.
        expect(await requestClose(page)).toBe("here");
        await expectAskedHere(page, 1);
        await expect(firstLine(page)).toHaveText("Original A!");
        await expect(marker(page)).toBeVisible();
        await page.keyboard.type("?");
        await expect(firstLine(page)).toHaveText("Original A!?");

        await closeWithoutSaving(page, 2);
      });

      test("with no document open, a close closes at once, asking nothing", async ({
        page,
      }) => {
        await startWithoutChannel(page, registration);
        expect((await rust(page)).documents).toEqual([]);

        expect(await requestClose(page)).toBe("close");
        const model = await rust(page);
        expect(model.closed).toBe(true);
        expect(model.askedHere).toBe(0);
        expect(model.notices).toEqual([]);
        expect(model.questions).toEqual([]);
        expect(model.files).toEqual(FILES);
      });

      test("with a document open and every flag clear, a close still asks", async ({
        page,
      }) => {
        await startWithoutChannel(page, registration);
        await open(page, A);
        await expectModified(page, false);

        // Cancel: the window stays.
        expect(await requestClose(page)).toBe("here");
        await expectAskedHere(page, 1);
        await expect(firstLine(page)).toHaveText("Original A");

        await closeWithoutSaving(page, 2);
      });

      // An edit whose report hasn't reached Rust yet, typed before the
      // App's channel has: Rust's flag says nothing is unsaved, and there
      // is no page to ask, so Rust asks rather than drop it.
      test("a close before Rust's flag has heard of the first edit asks; Cancel keeps the edit", async ({
        page,
      }) => {
        await startWithoutChannel(page, registration);
        await open(page, A);
        await page.evaluate(() => (window.rustModel.defer = "set_modified"));
        await typeAtEnd(page, "!");
        await expect(marker(page)).toBeVisible();
        await page.waitForFunction(() => window.rustModel.defer === null);
        expect((await active(page))?.modified).toBe(false);

        // Cancel, with the report still on its way: the window stays, with
        // the edit, and nothing is written.
        expect(await requestClose(page)).toBe("here");
        await expectAskedHere(page, 1);
        await expect(firstLine(page)).toHaveText("Original A!");
        await expect(marker(page)).toBeVisible();
        expect((await rust(page)).files).toEqual(FILES);

        // Asked again before the report arrives: the same.
        expect(await requestClose(page)).toBe("here");
        await expectAskedHere(page, 2);
        await expect(firstLine(page)).toHaveText("Original A!");

        // The report arrives: the edit can still change, and Rust's
        // question still comes before any close.
        await page.evaluate(() => window.rustModel.resume());
        await expectModified(page, true);
        await page.keyboard.type("?");
        await expect(firstLine(page)).toHaveText("Original A!?");
        expect(await requestClose(page)).toBe("here");
        await expectAskedHere(page, 3);

        // Only Close Without Saving, the user's choice, drops it.
        await closeWithoutSaving(page, 4);
      });
    });
  }

  test("once the App's channel reaches Rust, the App is told of the next close again", async ({
    page,
  }) => {
    await startWithoutChannel(page, REGISTRATIONS[0]);
    await open(page, A);
    await typeAtEnd(page, "!");
    await expectModified(page, true);
    expect(await requestClose(page)).toBe("here");
    await expectAskedHere(page, 1);

    // The channel arrives. The App asks about the edit: Don't Save, and
    // it says close.
    await page.evaluate(() => window.rustModel.resume());
    await page.waitForFunction(() => window.rustModel.listeners === 1);
    await answer(page, "discard");
    expect(await requestClose(page)).toBe("webview");
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    const model = await rust(page);
    expect(model.askedHere).toBe(1);
    expect(model.questions).toEqual(["A.md"]);
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.files).toEqual(FILES);
  });
});
