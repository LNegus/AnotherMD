import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, gate, letThrough, waiting } from "./appKeep.ts";
import {
  A,
  activeTab,
  answer,
  B,
  expectTabs,
  label,
  lines,
  openTab,
  reopen,
  settle,
  start,
  waitForCount,
} from "./appTabs.ts";
import {
  counter,
  enterThen,
  findButton,
  findField,
  findOption,
  findPanel,
  replaceField,
  retypeThenReplace,
  shownDoc,
  shownSelection,
  typeThenFind,
} from "./find.ts";
import { check, fileAt, lastWrite, outside, watching } from "./outsideTabs.ts";

// The orders things can happen in around Find and Replace. Find sends Rust
// nothing, so the orders are between its own waits (the count runs in
// slices after a pause, and a step to the next match can wait for it) and
// everything else that goes on meanwhile: a reload that holds the tab
// read-only, a tab closed or switched, a change to the query or the text,
// text typed just before a command, and a save or a close straight after
// Replace All; and Replace pressed in the same task as the find field is
// emptied or made a pattern that isn't one, before the count. Whatever the
// order: typed text is never lost, nothing is replaced in a tab that is
// read-only or gone, and a step never lands on a match of a query or a text
// that has moved on. The App on the model of the Rust commands
// (e2e/rust.ts), and the editor alone in the harness for the one order that
// is a single task.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Long enough that its count is many slices: 1.6 MB, one `needle`, last. */
const LONG = `${Array.from(
  { length: 40_000 },
  (_, i) => `filler line ${i} with some words in it`,
).join("\n")}\nthe needle\n`;
const NEEDLE = LONG.indexOf("needle");

/** The App with A open, holding `text`, and B beside it. */
async function opened(page: Page, text: string) {
  errors = await start(page, {
    files: { [A]: text, [B]: "Original B\n" },
    init: controlCalls,
  });
  await watching(page);
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
}

test("Replace and Replace All during a reload change nothing, since the tab is read-only; finding still moves, and both act on the reloaded text after", async ({
  page,
}) => {
  await opened(page, "alpha alpha alpha\n");
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");
  await expect(counter(page)).toHaveText("? of 3");
  await gate(page, "reload_document");
  await outside.change(page, A, "alpha beta\n");
  await check(page);
  await waiting(page, 1);

  // Rust is reading the file: nothing replaces.
  await findButton(page, "Replace All").click();
  await findButton(page, "Replace").click();
  await findButton(page, "Replace").click();
  await replaceField(page).press("Enter");
  // Nor do undo and redo pressed in the panel, where they are the text's
  // on a button.
  await findButton(page, "Replace All").click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+y");
  await settle(page);
  expect((await activeTab(page)).doc).toBe("alpha alpha alpha\n");
  expect((await activeTab(page)).undo).toBe(0);
  await expect(replaceField(page)).toHaveValue("omega");
  // Going to a match changes no text, and still works.
  await findField(page).press("Enter");
  await expect(counter(page)).toHaveText("1 of 3");

  await letThrough(page, 0, true);
  await expect(lines(page).first()).toHaveText("alpha beta");
  // Counted again, for the reloaded text; the selection is still its first match.
  await expect(counter(page)).toHaveText("1 of 1");
  await findButton(page, "Replace All").click();
  await expect.poll(async () => (await activeTab(page)).doc).toBe("omega beta\n");
  await expectTabs(page, ["[A.md •]"]);
  // One step back is the Replace All, and one more the reload: from the
  // panel straight after it, and from the text.
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await activeTab(page)).doc).toBe("alpha beta\n");
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await activeTab(page)).doc).toBe("alpha alpha alpha\n");
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await expect.poll(async () => (await activeTab(page)).doc).toBe("omega beta\n");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("alpha beta\n");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("alpha alpha alpha\n");
  expect(await fileAt(page, A)).toBe("alpha beta\n");
});

test("Enter pressed before the count is done goes to the match once it is; a tab closed, or switched away from, while its count runs harms nothing", async ({
  page,
}) => {
  await opened(page, LONG);
  await openTab(page, B);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", A);

  // Typed and entered at once: the step waits for the count.
  await page.keyboard.press("Control+f");
  await page.keyboard.type("needle");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => shownSelection(page))
    .toEqual({ from: NEEDLE, text: "needle", focused: false });
  await expect(counter(page)).toHaveText("1 of 1");

  // A new query, entered, and the tab switched at once: the count goes on
  // in the hidden tab, and the other tab is untouched.
  await findField(page).fill("line 39999");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(findPanel(page)).toHaveCount(0);
  expect((await activeTab(page)).doc).toBe("Original B\n");
  await page.keyboard.type("typed in B ");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", A);
  await expect.poll(async () => (await shownSelection(page)).text).toBe("line 39999");
  await expect(counter(page)).toHaveText("1 of 1");

  // Entered, and the tab closed at once: nothing is left running.
  await findField(page).fill("needle");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["[B.md •]"]);
  await settle(page);
  expect((await activeTab(page)).doc).toBe("typed in B Original B\n");
  // B's own find works, and A comes back whole, with no panel.
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("needle");
  await expect(counter(page)).toHaveText("No results");
  await page.keyboard.press("Escape");
  await reopen(page);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(findPanel(page)).toHaveCount(0);
  expect(await shownDoc(page)).toBe(LONG);
});

test("a step that waits for the count is dropped when the query changes, when the panel closes, and when the text changes, in the same task", async ({
  page,
}) => {
  await opened(page, LONG);
  await page.keyboard.press("Control+f");
  await findField(page).fill("needle");
  await expect(counter(page)).toHaveText("? of 1");
  const start = { from: 0, text: "", focused: false };
  expect(await shownSelection(page)).toEqual(start);

  // Enter, then another query before the count is done: the Enter was for
  // the old one, and goes nowhere.
  await findField(page).fill("line 20000");
  await enterThen(page, "retype", "line 30000");
  await expect(counter(page)).toHaveText("? of 1");
  await settle(page);
  expect(await shownSelection(page)).toEqual(start);
  // The next Enter is the new query's.
  await findField(page).press("Enter");
  await expect(counter(page)).toHaveText("1 of 1");
  expect((await shownSelection(page)).text).toBe("line 30000");
  const there = await shownSelection(page);

  // Enter, then Escape: the panel is gone, and the selection stays.
  await findField(page).fill("line 100 ");
  await enterThen(page, "escape");
  await expect(findPanel(page)).toHaveCount(0);
  await settle(page);
  expect(await shownSelection(page)).toEqual({ ...there, focused: true });

  // Enter, then text typed in the document: it is typed where the caret
  // was, over the selection as any typing is, and the caret stays there.
  await page.keyboard.press("Control+f");
  await findField(page).fill("needle");
  await enterThen(page, "type", "TYPED");
  await expect(counter(page)).toHaveText("? of 1");
  await settle(page);
  const typed = LONG.replace("line 30000", "TYPED");
  expect(await shownDoc(page)).toBe(typed);
  expect((await shownSelection(page)).from).toBe(typed.indexOf("TYPED") + 5);
});

test("Replace pressed in the same task as the find field is emptied, or made a pattern that isn't one, changes nothing, and the counter says why at once and after the count", async ({
  page,
}) => {
  await opened(page, LONG);
  await page.keyboard.press("Control+h");
  await findField(page).fill("needle");
  await replaceField(page).fill("pin");
  await expect(counter(page)).toHaveText("? of 1");

  // Emptied, then each way of replacing, each in the task of its own change.
  for (const press of ["replaceAll", "replace", "Enter"] as const) {
    await findField(page).fill("needle");
    await expect(counter(page)).toHaveText("? of 1");
    expect(await retypeThenReplace(page, "", press), press).toBe("Find is empty");
    await settle(page);
    await expect(counter(page)).toHaveText("Find is empty");
  }
  await expect(replaceField(page)).toHaveValue("pin");
  expect(await shownDoc(page)).toBe(LONG);
  expect((await activeTab(page)).undo).toBe(0);

  // Not a pattern, the same.
  await findOption(page, "Regex").check();
  for (const press of ["replaceAll", "replace", "Enter"] as const) {
    await findField(page).fill("needle");
    await expect(counter(page)).toHaveText("? of 1");
    expect(await retypeThenReplace(page, "(needle", press), press).toBe("Invalid pattern");
    await settle(page);
    await expect(counter(page)).toHaveText("Invalid pattern");
  }
  await expect(replaceField(page)).toHaveValue("pin");
  expect(await shownDoc(page)).toBe(LONG);
  expect((await activeTab(page)).undo).toBe(0);

  // Something to look for typed in the same task: what Replace said goes,
  // and Replace All replaces it, once.
  await findField(page).fill("");
  await findButton(page, "Replace All").click();
  await expect(counter(page)).toHaveText("Find is empty");
  expect(await retypeThenReplace(page, "need(le)", "replaceAll")).toBe("");
  await expect(counter(page)).toHaveText("No results");
  expect(await shownDoc(page)).toBe(LONG.replace("needle", "pin"));
  expect((await activeTab(page)).undo).toBe(1);
});

test("text typed in the same task as a find command is in the document before the command acts", async ({
  page,
}) => {
  page.on("pageerror", (err) => errors.push(err.message));
  errors = [];
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  await page.evaluate(() => window.harness.mount("alpha alpha\n"));
  // The DOM has the character and CodeMirror hasn't read it: a command
  // that dispatched at once would throw it away.
  expect(await typeThenFind(page, "Z", "find")).toBe("Zalpha alpha\n");
  const field = page.getByRole("textbox", { name: "Find", exact: true });
  await expect(field).toBeFocused();
  await field.fill("alpha");
  expect(await typeThenFind(page, "Y", "next")).toBe("ZYalpha alpha\n");
  await expect.poll(async () => (await shownSelection(page)).text).toBe("alpha");
  expect(await typeThenFind(page, "X", "previous")).toBe("ZYXalpha\n".replace("alpha", " alpha"));
});

test("Replace All is an edit like typing: its text is kept unsaved, a save straight after writes it, and a close straight after asks and saves it", async ({
  page,
}) => {
  await opened(page, "alpha beta alpha\n");
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");
  await expect(counter(page)).toHaveText("? of 2");
  await findButton(page, "Replace All").click();
  await expectTabs(page, ["[A.md •]"]);
  // Kept, as typed text is, a moment after.
  await expect
    .poll(() => copies(page))
    .toEqual([{ path: A, text: "omega beta omega\n" }]);

  // Ctrl+S with the focus still on the panel's button.
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  expect(await lastWrite(page)).toEqual({ contents: "omega beta omega\n", result: A });
  await expectTabs(page, ["[A.md]"]);
  await expect.poll(() => copies(page)).toEqual([]);

  // Replace All and Ctrl+W at once: the question is about the replaced
  // text, and Save writes it.
  await findField(page).fill("omega");
  await replaceField(page).fill("pi");
  await expect(counter(page)).toHaveText("? of 2");
  await answer(page, "save");
  await findButton(page, "Replace All").click();
  await page.keyboard.press("Control+w");
  await waitForCount(page, "writes", 2);
  expect(await lastWrite(page)).toEqual({ contents: "pi beta pi\n", result: A });
  await expectTabs(page, []);
  expect(await fileAt(page, A)).toBe("pi beta pi\n");
});
