import { expect, type Page, test } from "@playwright/test";
import {
  A,
  answer,
  B,
  closeButton,
  emptyState,
  expectOffered,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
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
import { rust, type SaveChoice } from "./rust.ts";

// Tabs in the App: closing a tab with its close button. A tab with unsaved
// changes is shown and asked about first, in Rust's dialog, which the
// model stands in for (e2e/rust.ts): Save (Save As for an untitled tab),
// Don't Save or Cancel. Save closes it only if the save succeeds; Cancel,
// a failed save or a cancelled Save As keeps the tab, its text and its
// marker, and its status line says why. Once closed, the App tells Rust
// the tabs, then has it forget the document (`close_document`), and the
// tab to its right becomes active, or the one to its left if it was the
// last. The tab is read-only while it is asked about; other tabs aren't. A
// close waits for the tab's saves. Restore for a file that is open in a
// tab closes that tab first.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const STAYS = "The tab stays open, and the unsaved changes are still here.";

test("a tab without unsaved changes closes without a question, and the tab to its right, or else its left, becomes active", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await newTab(page);
  await expectTabs(page, ["A.md", "B.md", "[Untitled]"]);

  // A, the first: the tab to its right becomes active.
  await tab(page, "A.md").click();
  await closeButton(page, "A.md").click();
  await expectTabs(page, ["[B.md]", "Untitled"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(lines(page).first()).toHaveText("Original B");
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [
      { id: 2, path: B },
      { id: 3, path: null },
    ],
    tabs: [2, 3],
    active: 2,
    title: "B.md — AnotherMD",
  });

  // An inactive tab: the active one stays.
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["[B.md]"]);
  await expect(label(page)).toHaveAttribute("title", B);

  // The last tab: the window stays open, showing the empty state.
  await closeButton(page, "B.md").click();
  await expect(emptyState(page)).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(label(page)).toHaveAttribute("title", "");
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [],
    tabs: [],
    active: null,
    title: "AnotherMD",
  });
  const model = await rust(page);
  expect(model.questions).toEqual([]);
  expect(model.closed).toBe(false);
  expect(model.closes).toEqual([
    { openId: 1, result: "ok" },
    { openId: 3, result: "ok" },
    { openId: 2, result: "ok" },
  ]);
  // Rust heard of the tabs before each close, so the title went straight
  // to the next tab, and every call was taken. With no tab left, the title
  // is the app's, from the tabs and then from the close.
  expect(model.titles.slice(-2)).toEqual(["AnotherMD", "AnotherMD"]);
  expect(model.titles.slice(0, -2)).not.toContain("AnotherMD");
  expect(model.tabsSet.every(({ result }) => result === "ok")).toBe(true);
  expect(model.writes).toEqual([]);

  // And the App goes on as usual.
  await newTab(page);
  await expectTabs(page, ["[Untitled]"]);
});

interface Case {
  readonly name: string;
  /** A tab with unsaved changes, untitled or A, and B after it, active. */
  readonly untitled: boolean;
  readonly answer: SaveChoice;
  /** Before the close: what the save dialog picks, or the write's failure. */
  setup?(page: Page): Promise<void>;
  /** The status line of the tab, if it stays. */
  readonly stays: string | null;
  /** The files afterwards. */
  readonly files: Record<string, string>;
}

const CASES: Case[] = [
  {
    name: "Save, which succeeds, saves and closes it",
    untitled: false,
    answer: "save",
    stays: null,
    files: { ...FILES, [A]: "Original A!\n" },
  },
  {
    name: "Save, which fails, keeps it, its text and its marker",
    untitled: false,
    answer: "save",
    async setup(page) {
      await page.evaluate(
        () => (window.rustModel.failNextWrite = "Permission denied"),
      );
    },
    stays: `Save failed: ${A}: Permission denied. ${STAYS}`,
    files: FILES,
  },
  {
    name: "Save on an untitled tab is Save As, and closes it once written",
    untitled: true,
    answer: "save",
    async setup(page) {
      await savePick(page, "/fake/Draft.md");
    },
    stays: null,
    files: { ...FILES, "/fake/Draft.md": "Draft" },
  },
  {
    name: "Save As cancelled keeps it, its text and its marker",
    untitled: true,
    answer: "save",
    async setup(page) {
      await savePick(page, null);
    },
    stays: `Save As cancelled: nothing was written. ${STAYS}`,
    files: FILES,
  },
  {
    name: "Don't Save closes it, and its file keeps what it had",
    untitled: false,
    answer: "discard",
    stays: null,
    files: FILES,
  },
  {
    name: "Cancel keeps it, its text and its marker",
    untitled: false,
    answer: "cancel",
    stays: `Cancelled. ${STAYS}`,
    files: FILES,
  },
];

for (const c of CASES) {
  test(`closing a tab with unsaved changes: ${c.name}`, async ({ page }) => {
    errors = await start(page);
    const name = c.untitled ? "Untitled" : "A.md";
    const text = c.untitled ? "Draft" : "Original A!";
    if (c.untitled) {
      await newTab(page);
      await typeAtEnd(page, "Draft");
    } else {
      await openTab(page, A);
      await typeAtEnd(page, "!");
    }
    await expect(marker(page)).toBeVisible();
    await openTab(page, B);
    await expectTabs(page, [`${name} •`, "[B.md]"]);
    await c.setup?.(page);
    await answer(page, c.answer);

    // Asked about with the tab shown.
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    await closeButton(page, name).click();
    expect(await waitForQuestions(page, 1)).toEqual([name]);
    await expectTabs(page, [`[${name} •]`, "B.md"]);
    await expect(lines(page).first()).toHaveText(text);
    await expect
      .poll(async () => (await rust(page)).title)
      .toBe(`• ${name} — AnotherMD`);
    await page.evaluate(() => window.rustModel.release());

    const model = () => rust(page);
    if (c.stays === null) {
      await expectTabs(page, ["[B.md]"]);
      await expect(label(page)).toHaveAttribute("title", B);
      await expect.poll(async () => (await model()).closes).toEqual([
        { openId: 1, result: "ok" },
      ]);
      expect(await rustTabs(page)).toEqual({
        open: [{ id: 2, path: B }],
        tabs: [2],
        active: 2,
        title: "B.md — AnotherMD",
      });
    } else {
      await expect(status(page)).toHaveText(c.stays);
      await expectTabs(page, [`[${name} •]`, "B.md"]);
      await expect(lines(page).first()).toHaveText(text);
      await expect(marker(page)).toBeVisible();
      await settle(page);
      expect((await model()).closes).toEqual([]);
      expect((await rustTabs(page)).open).toHaveLength(2);
      // It can still change.
      await typeAtEnd(page, "+");
      await expect(lines(page).first()).toHaveText(`${text}+`);
    }
    expect((await model()).questions).toEqual([name]);
    expect((await model()).files).toEqual(c.files);
    expect((await model()).closed).toBe(false);

    if (c.answer !== "cancel") return;
    // Asked again next time: Don't Save closes it.
    await answer(page, "discard");
    await closeButton(page, name).click();
    await expectTabs(page, ["[B.md]"]);
    expect((await model()).questions).toEqual([name, name]);
    expect((await model()).files).toEqual(FILES);
  });
}

test("typing into a tab while it's being asked about is refused, and another tab can still be typed into", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await expectTabs(page, ["A.md •", "[B.md •]"]);

  await answer(page, "cancel");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await closeButton(page, "A.md").click();
  await waitForQuestions(page, 1);
  await expectTabs(page, ["[A.md •]", "B.md •"]);
  // A is read-only while the question is up: the answer is about A as the
  // user saw it, and nothing typed now can be dropped with it.
  await typeAtEnd(page, "x");
  await page.keyboard.press("Enter");
  await expect(lines(page)).toHaveText(["Original A!", ""]);
  // B isn't being closed: what is typed there is kept.
  await tab(page, "B.md").click();
  await typeAtEnd(page, "y");
  await expect(lines(page).first()).toHaveText("Original B?y");

  // Cancel: A stays, with its text, and can change again. B stays active.
  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["A.md •", "[B.md •]"]);
  await tab(page, "A.md").click();
  await expect(status(page)).toHaveText(`Cancelled. ${STAYS}`);
  await typeAtEnd(page, "z");
  await expect(lines(page).first()).toHaveText("Original A!z");
  const model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.closes).toEqual([]);
  expect(model.files).toEqual(FILES);
});

test.describe("a tab's close button pressed while its Save is in flight", () => {
  /** A with "!" typed and B open; A's Save on its way to Rust, then its close. */
  async function closeWhileSaving(page: Page, beforeClose?: () => Promise<void>) {
    errors = await start(page);
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await openTab(page, B);
    await tab(page, "A.md").click();
    await page.evaluate(() => (window.rustModel.defer = "save_file"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.rustModel.defer === null);
    await closeButton(page, "A.md").click();
    await beforeClose?.();
    // The close waits for the save: A is still open, and nothing is asked.
    await settle(page);
    await expectTabs(page, ["[A.md •]", "B.md"]);
    const model = await rust(page);
    expect(model.closes).toEqual([]);
    expect(model.questions).toEqual([]);
    expect(model.writes).toEqual([]);
  }

  test("the save writes first, and then the tab closes without a question", async ({
    page,
  }) => {
    await closeWhileSaving(page);
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[B.md]"]);
    await waitForCount(page, "closes", 1);
    const model = await rust(page);
    expect(model.writes).toEqual([
      {
        cmd: "save_file",
        openId: 1,
        contents: "Original A!\n",
        overwrite: false,
        result: A,
      },
    ]);
    expect(model.questions).toEqual([]);
    expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  });

  test("text typed after the save read A is asked about; Cancel keeps it", async ({
    page,
  }) => {
    await closeWhileSaving(page, async () => {
      // A isn't read-only until the close's turn: this is kept.
      await typeAtEnd(page, "?");
      await expect(lines(page).first()).toHaveText("Original A!?");
    });
    await answer(page, "cancel");
    await page.evaluate(() => window.rustModel.resume());
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expect(status(page)).toHaveText(`Cancelled. ${STAYS}`);
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("Original A!?");
    const model = await rust(page);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
    expect(model.closes).toEqual([]);
  });

  test("a save that fails is asked about; Don't Save closes the tab, writing nothing", async ({
    page,
  }) => {
    await closeWhileSaving(page, () =>
      page.evaluate(() => {
        window.rustModel.failNextWrite = "Permission denied";
      }),
    );
    await answer(page, "discard");
    await page.evaluate(() => window.rustModel.resume());
    expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
    await expectTabs(page, ["[B.md]"]);
    await waitForCount(page, "closes", 1);
    const model = await rust(page);
    expect(model.writes.map(({ result }) => result)).toEqual([
      `${A}: Permission denied`,
    ]);
    expect(model.files).toEqual(FILES);
  });
});

test.describe("Restore for a file that's open in a tab closes that tab first", () => {
  const OFFER = {
    id: 7,
    path: A,
    savedAt: Date.UTC(2026, 10, 9),
    contents: "A before\n",
  };

  const RESTORES: {
    name: string;
    /** The answer about A's "!", or null if A is unedited. */
    answer: SaveChoice | null;
    restored: boolean;
  }[] = [
    { name: "with nothing unsaved, unasked", answer: null, restored: true },
    { name: "Save saves it first", answer: "save", restored: true },
    { name: "Don't Save", answer: "discard", restored: true },
    { name: "Cancel restores nothing", answer: "cancel", restored: false },
  ];

  for (const r of RESTORES) {
    test(r.name, async ({ page }) => {
      // The start's look for recovery copies is slow to answer: the user
      // opens A, which offers its copy too (Not now), and edits it.
      errors = await start(page, {
        offers: [OFFER],
        init: () => {
          window.rustModel.hold = "recovery_offers";
        },
      });
      await openTab(page, A);
      await expectOffered(page, A);
      await prompt(page).getByRole("button", { name: "Not now" }).click();
      if (r.answer) {
        await typeAtEnd(page, "!");
        await expect(marker(page)).toBeVisible();
        await answer(page, r.answer);
      }
      await openTab(page, B);
      await expectTabs(page, [r.answer ? "A.md •" : "A.md", "[B.md]"]);

      // The start's offer, then: Restore.
      await page.evaluate(() => window.rustModel.release());
      await expectOffered(page, A);
      await prompt(page).getByRole("button", { name: "Restore" }).click();

      const model = () => rust(page);
      if (r.restored) {
        await expectTabs(page, ["B.md", "[A.md]"]);
        await expect(lines(page).first()).toHaveText("A before");
        await expect(marker(page)).toBeHidden();
        expect((await model()).resolutions).toEqual([
          { offer: 7, restore: true, result: "alreadyOpen 1" },
          { offer: 7, restore: true, result: A },
        ]);
        expect((await model()).closes).toEqual([{ openId: 1, result: "ok" }]);
        await expect.poll(() => rustTabs(page)).toEqual({
          open: [
            { id: 2, path: B },
            { id: 3, path: A },
          ],
          tabs: [2, 3],
          active: 3,
          title: "A.md — AnotherMD",
        });
        expect((await model()).files).toEqual({ ...FILES, [A]: "A before\n" });
        expect((await model()).offers).toEqual([]);
      } else {
        await expect(status(page)).toHaveText(
          "Cancelled. Restore didn't go ahead, and the unsaved changes are still here.",
        );
        await expectTabs(page, ["[A.md •]", "B.md"]);
        await expect(lines(page).first()).toHaveText("Original A!");
        await settle(page);
        expect((await model()).resolutions).toEqual([
          { offer: 7, restore: true, result: "alreadyOpen 1" },
        ]);
        expect((await model()).closes).toEqual([]);
        expect((await model()).files).toEqual(FILES);
        // Still on offer, in Rust.
        expect((await model()).offers.map(({ id }) => id)).toEqual([7]);
      }
      expect((await model()).questions).toEqual(r.answer ? ["A.md"] : []);
      if (r.answer === "save")
        expect((await model()).writes.map(({ contents }) => contents)).toEqual(
          ["Original A!\n"],
        );
      else expect((await model()).writes).toEqual([]);
    });
  }
});

test("a Save pressed while its tab's close question is up writes what was asked about, before the close", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await answer(page, "discard");
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await closeButton(page, "A.md").click();
  await waitForQuestions(page, 1);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  // The question is Rust's own dialog; a Save that reaches the App anyway
  // writes A as it is, read-only.
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["[B.md]"]);
  await waitForCount(page, "closes", 1);
  const model = await rust(page);
  expect(model.writes.map(({ openId, result }) => ({ openId, result }))).toEqual(
    [{ openId: 1, result: A }],
  );
  expect(model.files).toEqual({ ...FILES, [A]: "Original A!\n" });
  expect(model.closes).toEqual([{ openId: 1, result: "ok" }]);
});

test("if the question can't be asked, the tab stays, says why, and can change", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await page.evaluate(() => (window.rustModel.reject = "ask_to_save"));
  await closeButton(page, "A.md").click();
  await expect(status(page)).toHaveText(
    "Closing the tab stopped: couldn't ask about the unsaved changes: Error: ask_to_save was refused",
  );
  await expectTabs(page, ["[A.md •]"]);
  await typeAtEnd(page, "?");
  await expect(lines(page).first()).toHaveText("Original A!?");
  const model = await rust(page);
  expect(model.closes).toEqual([]);
  expect(model.files).toEqual(FILES);
});
