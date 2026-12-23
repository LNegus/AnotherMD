import { expect, type Page, test } from "@playwright/test";
import { copies } from "./appKeep.ts";
import {
  A,
  answer,
  closeButton,
  emptyState,
  expectOffered,
  expectTabs,
  FILES,
  lines,
  marker,
  openTab,
  prompt,
  reopen,
  restart,
  settle,
  start,
  status,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import { type ModelSession, rust, type SaveChoice } from "./rust.ts";

// When a recovery offer counts as answered: only once Restore or Delete has
// succeeded. A question Restore asks that is cancelled (such as Cancel on
// the question about the unsaved changes of the tab Restore closes), a
// restore that fails or a delete that fails leaves the offer to be asked
// about again in this session, the next time its file is opened. The start
// asks about each offer once: the session's files, opened just after, don't
// ask again. The real App, with Tauri's IPC replaced by the model of the
// Rust commands (e2e/rust.ts), whose `reject` makes a command fail with
// Rust's state, and the copy, as they were.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A save of A that AnotherMD didn't finish left a copy of what A held before. */
const OFFER = {
  id: 7,
  path: A,
  savedAt: Date.UTC(2026, 10, 9),
  contents: "A before\n",
};

const asked = (page: Page) => expectOffered(page, A);
const choose = (page: Page, choice: string) =>
  prompt(page).getByRole("button", { name: choice, exact: true }).click();

/** The model's recovery copies on offer, by id. */
const offers = async (page: Page) =>
  (await rust(page)).offers.map(({ id }) => id);

test("Restore, then Cancel on the question about the tab it closes; once the file is opened again, the offer is asked about again", async ({
  page,
}) => {
  // The start's look for copies is slow to answer: the user opens A,
  // whose own copy is asked about (Not now), and edits it.
  errors = await start(page, {
    offers: [OFFER],
    init: () => {
      window.rustModel.hold = "recovery_offers";
    },
  });
  await openTab(page, A);
  await asked(page);
  await choose(page, "Not now");
  await typeAtEnd(page, "!");
  await expect(marker(page)).toBeVisible();

  // The start's offer: Restore, which asks about A's changes: Cancel.
  await answer(page, "cancel");
  await page.evaluate(() => window.rustModel.release());
  await asked(page);
  await choose(page, "Restore");
  await expect(status(page)).toHaveText(
    "Cancelled. Restore didn't go ahead, and the unsaved changes are still here.",
  );
  await expect(lines(page).first()).toHaveText("Original A!");
  expect((await rust(page)).questions).toEqual(["A.md"]);
  expect(await offers(page)).toEqual([7]);

  // A closed (Don't Save) and opened again: its copy is asked about again.
  await answer(page, "discard");
  await closeButton(page, "A.md").click();
  await expect(emptyState(page)).toBeVisible();
  await openTab(page, A);
  await asked(page);
  await choose(page, "Restore");
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("A before");
  const model = await rust(page);
  expect(model.resolutions).toEqual([
    { offer: 7, restore: true, result: "alreadyOpen 1" },
    { offer: 7, restore: true, result: "alreadyOpen 2" },
    { offer: 7, restore: true, result: A },
  ]);
  expect(model.files[A]).toBe("A before\n");
  expect(model.offers).toEqual([]);
});

test("a Restore that fails; once the file is opened, the offer is asked about again", async ({
  page,
}) => {
  errors = await start(page, { offers: [OFFER] });
  await asked(page);
  await page.evaluate(() => (window.rustModel.reject = "resolve_recovery"));
  await choose(page, "Restore");
  await expect(status(page)).toHaveText(
    "Restore failed: Error: resolve_recovery was refused",
  );
  await expect(emptyState(page)).toBeVisible();
  expect(await offers(page)).toEqual([7]);

  await openTab(page, A);
  await expect(lines(page).first()).toHaveText("Original A");
  await asked(page);
  await choose(page, "Restore");
  await expect(lines(page).first()).toHaveText("A before");
  await expect(prompt(page)).toBeHidden();
  const model = await rust(page);
  expect(model.files[A]).toBe("A before\n");
  expect(model.offers).toEqual([]);

  // Answered now: A closed and opened again asks nothing.
  await closeButton(page, "A.md").click();
  await openTab(page, A);
  await settle(page);
  await expect(prompt(page)).toBeHidden();
});

test("a Delete that fails; once the file is opened, the offer is asked about again, and once deleted, never again", async ({
  page,
}) => {
  errors = await start(page, { offers: [OFFER] });
  await asked(page);
  await page.evaluate(() => (window.rustModel.reject = "resolve_recovery"));
  await choose(page, "Delete the copy");
  await expect(status(page)).toHaveText(
    "Deleting the recovery copy failed: Error: resolve_recovery was refused",
  );
  expect(await offers(page)).toEqual([7]);

  await openTab(page, A);
  await asked(page);
  await choose(page, "Delete the copy");
  await expect(status(page)).toHaveText(`Deleted the recovery copy of ${A}`);
  await expect(lines(page).first()).toHaveText("Original A");
  expect(await offers(page)).toEqual([]);

  await closeButton(page, "A.md").click();
  await openTab(page, A);
  await settle(page);
  await expect(prompt(page)).toBeHidden();
  expect((await rust(page)).files).toEqual(FILES);
});

const LAST: ModelSession = { version: 1, tabs: [{ path: A }], active: 0 };

test("Not now at the start isn't asked again as the tabs from last time reopen its file, but is when the file is opened again", async ({
  page,
}) => {
  errors = await start(page, { offers: [OFFER], session: LAST });
  await asked(page);
  await choose(page, "Not now");
  await expectTabs(page, ["[A.md]"]);
  await expect(lines(page).first()).toHaveText("Original A");
  await settle(page);
  await expect(prompt(page)).toBeHidden();

  // Closed, and reopened with Ctrl+Shift+T: an open, so it asks.
  await closeButton(page, "A.md").click();
  await reopen(page);
  await expectTabs(page, ["[A.md]"]);
  await asked(page);
  await choose(page, "Restore");
  await expect(lines(page).first()).toHaveText("A before");
  expect((await rust(page)).offers).toEqual([]);
});

test("with the start's look for copies refused, the tabs from last time ask about their files' copies as they reopen", async ({
  page,
}) => {
  errors = await start(page, {
    offers: [OFFER],
    session: LAST,
    init: () => {
      window.rustModel.reject = "recovery_offers";
    },
  });
  await expectTabs(page, ["[A.md]"]);
  await asked(page);
  await choose(page, "Not now");
  await expect(status(page)).toHaveText(
    "Couldn't look for recovery copies: Error: recovery_offers was refused",
  );
});

// A tab that comes back with its kept unsaved text is one of the session's
// tabs too: with the start's look refused, Rust gives it its file's copies
// as it gives an opened file's, so the copy is asked about once the tab is
// back, not only at the next start. Restore closes the tab first, asking
// about its unsaved changes, as for any tab.
const KEPT = "Kept unsaved text\n";

/**
 * Start with A's tab coming back with its kept text, and a copy of A on
 * offer, with the start's look for copies refused at the first start only;
 * resolves once the copy is asked about, after the tab is back.
 */
async function startKept(page: Page) {
  errors = await start(page, {
    offers: [{ ...OFFER, contents: "Recovery text\n" }],
    session: {
      version: 1,
      tabs: [{ path: A, unsaved: "earlier-1.unsaved" }],
      active: 0,
    },
    kept: [
      {
        name: "earlier-1.unsaved",
        path: A,
        text: KEPT,
        disk: FILES[A],
        owner: "earlier",
      },
    ],
    restarts: true,
    init: () => {
      if (sessionStorage.getItem("looked")) return;
      sessionStorage.setItem("looked", "yes");
      window.rustModel.reject = "recovery_offers";
    },
  });
  await asked(page);
  await expectTabs(page, ["[A.md •]"]);
  await expect(lines(page).first()).toHaveText("Kept unsaved text");
  await expect(status(page)).toContainText(
    "Couldn't look for recovery copies",
  );
}

test.describe("with the start's look for copies refused, a tab that comes back with kept text asks about its file's copy", () => {
  const CHOICES: {
    choice: "Not now" | "Delete the copy" | "Restore";
    /** The answer about the kept tab's unsaved changes, for Restore. */
    answer?: SaveChoice;
  }[] = [
    { choice: "Not now" },
    { choice: "Delete the copy" },
    { choice: "Restore", answer: "cancel" },
    { choice: "Restore", answer: "discard" },
    { choice: "Restore", answer: "save" },
  ];

  for (const { choice, answer: about } of CHOICES) {
    test(`${choice}${about ? `, then ${about} on the question about its unsaved changes` : ""}`, async ({
      page,
    }) => {
      await startKept(page);
      if (about) await answer(page, about);
      await choose(page, choice);

      const model = () => rust(page);
      if (choice === "Restore" && about !== "cancel") {
        // Don't Save drops the kept text, and Save writes it to A first, as
        // a close of the tab does; then the copy is restored into A, in a
        // tab of its own.
        await expectTabs(page, ["[A.md]"]);
        await expect(lines(page).first()).toHaveText("Recovery text");
        await expect(marker(page)).toBeHidden();
        expect(await copies(page)).toEqual([]);
        expect((await model()).files).toEqual({
          ...FILES,
          [A]: "Recovery text\n",
        });
        expect(await offers(page)).toEqual([]);
        expect((await model()).questions).toEqual(["A.md"]);
        expect(
          (await model()).writes.map(({ contents, result }) => ({
            contents,
            result,
          })),
        ).toEqual(about === "save" ? [{ contents: KEPT, result: A }] : []);
        return;
      }
      // Otherwise the kept text, its copy and the file are as they were.
      if (about === "cancel")
        await expect(status(page)).toContainText(
          "Cancelled. Restore didn't go ahead, and the unsaved changes are still here.",
        );
      if (choice === "Delete the copy")
        await expect(status(page)).toContainText(
          `Deleted the recovery copy of ${A}`,
        );
      await settle(page);
      await expect(prompt(page)).toBeHidden();
      await expectTabs(page, ["[A.md •]"]);
      await expect(lines(page).first()).toHaveText("Kept unsaved text");
      expect(await copies(page)).toEqual([{ path: A, text: KEPT }]);
      expect((await model()).files).toEqual(FILES);
      expect((await model()).writes).toEqual([]);
      expect(await offers(page)).toEqual(
        choice === "Delete the copy" ? [] : [7],
      );
      expect((await model()).questions).toEqual(about ? ["A.md"] : []);

      // The next start asks about it first, if it is still on offer.
      await restart(page);
      if (choice === "Delete the copy") {
        await expectTabs(page, ["[A.md •]"]);
        await settle(page);
        await expect(prompt(page)).toBeHidden();
      } else {
        await asked(page);
        await choose(page, "Not now");
        await expectTabs(page, ["[A.md •]"]);
        await settle(page);
        await expect(prompt(page)).toBeHidden();
      }
      await expect(lines(page).first()).toHaveText("Kept unsaved text");
    });
  }
});

// Orders around the question about a kept tab's copy. While it is up the
// prompt is modal, so only Rust can act; once Restore is chosen, the user
// can type again. The kept text, its copy and the file are never lost or
// written unasked.
test.describe("around the question about a kept tab's copy", () => {
  /** Close the window, as Rust asks the page; resolves once it has. */
  async function closeWindow(page: Page) {
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
  }

  test("the window is closed while it is up: the text is kept, and the next start asks first", async ({
    page,
  }) => {
    await startKept(page);
    await closeWindow(page);
    expect(await copies(page)).toEqual([{ path: A, text: KEPT }]);
    expect(await offers(page)).toEqual([7]);
    expect((await rust(page)).files).toEqual(FILES);
    expect((await rust(page)).writes).toEqual([]);
    await restart(page);
    await asked(page);
    await choose(page, "Not now");
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Kept unsaved text");
  });

  test("a second launch hands over its file while it is up: it waits for the start, then shows the tab, and nothing is asked twice", async ({
    page,
  }) => {
    await startKept(page);
    // The start asks for a file passed in only after the question.
    expect(await page.evaluate((A) => window.rustModel.launch(A), A)).toBe(
      "waiting",
    );
    await choose(page, "Not now");
    await page.waitForFunction(() => window.rustModel.passed.length === 0);
    await settle(page);
    await expect(prompt(page)).toBeHidden();
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Kept unsaved text");
    expect(await copies(page)).toEqual([{ path: A, text: KEPT }]);
    expect(await offers(page)).toEqual([7]);
    expect((await rust(page)).writes).toEqual([]);
  });

  test("Restore is slow to reach Rust, and the user types in the tab meanwhile: the question about its changes covers what was typed", async ({
    page,
  }) => {
    await startKept(page);
    await page.evaluate(() => (window.rustModel.defer = "resolve_recovery"));
    await choose(page, "Restore");
    await expect(prompt(page)).toBeHidden();
    await typeAtEnd(page, "!");
    await answer(page, "cancel");
    await page.evaluate(() => window.rustModel.resume());
    await expect(status(page)).toContainText(
      "Cancelled. Restore didn't go ahead, and the unsaved changes are still here.",
    );
    await expect(lines(page).first()).toHaveText("Kept unsaved text!");
    // The typed text is kept too, after the pause.
    await expect
      .poll(() => copies(page))
      .toEqual([{ path: A, text: "Kept unsaved text!\n" }]);
    const model = await rust(page);
    expect(model.questions).toEqual(["A.md"]);
    expect(model.files).toEqual(FILES);
    expect(model.writes).toEqual([]);
    expect(await offers(page)).toEqual([7]);
  });

  for (const about of ["cancel", "discard"] as const) {
    test(`Restore's question about the tab's unsaved changes is slow, and the window is closed meanwhile: ${about}`, async ({
      page,
    }) => {
      await startKept(page);
      await answer(page, about);
      await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
      await choose(page, "Restore");
      await waitForQuestions(page, 1);
      expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
        "webview",
      );
      await page.evaluate(() => window.rustModel.release());
      await expect
        .poll(() => page.evaluate(() => window.rustModel.closed))
        .toBe(true);
      // Nothing was restored over the file. Don't Save dropped the text,
      // as the user asked; Cancel kept it.
      const model = await rust(page);
      expect(model.files).toEqual(FILES);
      expect(model.writes).toEqual([]);
      expect(await offers(page)).toEqual([7]);
      expect(await copies(page)).toEqual(
        about === "cancel" ? [{ path: A, text: KEPT }] : [],
      );
      // Don't Save closed the tab, so the window left no tab for it.
      await restart(page);
      await asked(page);
      await choose(page, "Not now");
      if (about === "discard") {
        await expect(emptyState(page)).toBeVisible();
        return;
      }
      await expectTabs(page, ["[A.md •]"]);
      await expect(lines(page).first()).toHaveText("Kept unsaved text");
    });
  }
});
