import { expect, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  B,
  expectTabs,
  label,
  lines,
  marker,
  openTab,
  prompt,
  settle,
  start,
  tab,
} from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import {
  counter,
  expectSelected,
  findButton,
  findField,
  findOption,
  findPanel,
  placeOf,
  replaceField,
  selected,
} from "./find.ts";
import { check, notice, noticeButton, outside, watching } from "./outsideTabs.ts";
import { rust } from "./rust.ts";
import { closeSettings, openSettings } from "./settingsScreen.ts";

// Find and Replace (src/editor/search.ts, and its keys in
// src/shortcuts.ts), in the App on the model of the Rust commands
// (e2e/rust.ts): opening the panel from wherever the focus is, the next and
// previous match round the document's ends, the options, Replace and
// Replace All as one undo step each, Escape, what the panel opens looking
// for, a match in hidden Markdown, the keys on a modelled macOS and
// Windows, a panel per tab, and the panel's look. The counter's cap and the
// 5 MB file are in e2e/findCount.spec.ts, and the orders things can happen
// in are in e2e/findRaces.spec.ts.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Five `alpha`s, one a capital, one all capitals, one inside a word. */
const TEXT = "Alpha beta alpha\n\ngamma ALPHA alphabet\n\ndelta alpha.\n";
/** Where each is. */
const EVERY = [0, 1, 2, 3, 4].map((nth) => placeOf(TEXT.toLowerCase(), "alpha", nth));

/** The App with A open, holding `text`, and the caret at its start. */
async function opened(page: Page, text = TEXT, init?: () => void) {
  errors = await start(page, { files: { [A]: text, [B]: "Original B\n" }, init });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
}

/** The selection is the `nth` alpha, and the counter says so. */
async function expectAt(page: Page, nth: number) {
  await expectSelected(page, EVERY[nth], TEXT.slice(EVERY[nth], EVERY[nth] + 5));
  await expect(counter(page)).toHaveText(`${nth + 1} of 5`);
}

test("Ctrl+F opens find at its field; Enter, F3 and Ctrl+G go to the next match, and Shift with each to the previous one, round the document's ends", async ({
  page,
}) => {
  await opened(page);
  await page.keyboard.press("Control+f");
  await expect(findPanel(page)).toBeVisible();
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("");
  await expect(counter(page)).toHaveText("");

  // Typing what to look for counts the matches, and moves nothing.
  await page.keyboard.type("alpha");
  await expect(counter(page)).toHaveText("? of 5");
  expect(await selected(page)).toEqual({ from: 0, text: "" });

  // Forwards with each key, and round the end to the first.
  await page.keyboard.press("Enter");
  await expectAt(page, 0);
  await page.keyboard.press("Enter");
  await expectAt(page, 1);
  await page.keyboard.press("F3");
  await expectAt(page, 2);
  await page.keyboard.press("Control+g");
  await expectAt(page, 3);
  await page.keyboard.press("Enter");
  await expectAt(page, 4);
  await page.keyboard.press("Enter");
  await expectAt(page, 0);
  // Backwards with each, round the start to the last.
  await page.keyboard.press("Shift+Enter");
  await expectAt(page, 4);
  await page.keyboard.press("Shift+F3");
  await expectAt(page, 3);
  await page.keyboard.press("Control+Shift+G");
  await expectAt(page, 2);
  // The focus has stayed in the field, its text selected: typing replaces it.
  await expect(findField(page)).toBeFocused();
  expect(
    await findField(page).evaluate((field: HTMLInputElement) => [
      field.selectionStart,
      field.selectionEnd,
    ]),
  ).toEqual([0, 5]);

  // The buttons do the same.
  await findButton(page, "Next").click();
  await expectAt(page, 3);
  await findButton(page, "Previous").click();
  await expectAt(page, 2);
  // Held down, a key keeps going: three more, round the end.
  await page.keyboard.down("F3");
  await page.keyboard.down("F3");
  await page.keyboard.down("F3");
  await page.keyboard.up("F3");
  await expectAt(page, 0);

  // Finding changes nothing in the document.
  expect((await activeTab(page)).doc).toBe(TEXT);
  expect((await activeTab(page)).undo).toBe(0);
  await expectTabs(page, ["[A.md]"]);
  await expect(marker(page)).toHaveCount(0);
  expect((await rust(page)).writes).toEqual([]);
});

test("with the panel closed, F3 and Ctrl+G open it and go to the next match of what was last looked for, and the focus stays in the text", async ({
  page,
}) => {
  await opened(page);
  // Nothing to look for yet: F3 is Find.
  await page.keyboard.press("F3");
  await expect(findField(page)).toBeFocused();
  await page.keyboard.type("alpha");
  await page.keyboard.press("Enter");
  await expectAt(page, 0);
  await page.keyboard.press("Escape");
  await expect(findPanel(page)).toHaveCount(0);
  expect((await activeTab(page)).focused).toBe(true);

  await page.keyboard.press("F3");
  await expect(findPanel(page)).toBeVisible();
  await expectAt(page, 1);
  expect((await activeTab(page)).focused).toBe(true);
  await expect(findField(page)).toHaveValue("alpha");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+G");
  await expectAt(page, 0);
  expect((await activeTab(page)).focused).toBe(true);
  // Typing goes into the text, over the match, as over any selection.
  await page.keyboard.type("Omega");
  expect((await activeTab(page)).doc).toBe(`Omega${TEXT.slice(5)}`);
});

test("match case, whole word and regular expression", async ({ page }) => {
  await opened(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("alpha");
  await expect(counter(page)).toHaveText("? of 5");

  // Match case: not `Alpha`, nor `ALPHA`.
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 3");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[1], "alpha");
  await expect(counter(page)).toHaveText("1 of 3");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[3], "alpha");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[4], "alpha");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[1], "alpha");
  await findOption(page, "Match case").uncheck();
  await expect(counter(page)).toHaveText("2 of 5");

  // Whole word: not the `alpha` of `alphabet`.
  await findOption(page, "Whole word").check();
  await expect(counter(page)).toHaveText("2 of 4");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[2], "ALPHA");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[4], "alpha");
  await expect(counter(page)).toHaveText("4 of 4");
  // Both.
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("2 of 2");
  await findOption(page, "Match case").uncheck();
  await findOption(page, "Whole word").uncheck();

  // A plain search takes its text as typed: a pattern's signs are text.
  await findField(page).fill("alpha.");
  await expect(counter(page)).toHaveText("? of 1");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[4], "alpha.");
  await findField(page).fill("\\w");
  await expect(counter(page)).toHaveText("No results");

  // A regular expression.
  await findOption(page, "Regex").check();
  await findField(page).fill("al\\w+t\\b");
  await expect(counter(page)).toHaveText("? of 1");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[3], "alphabet");
  await expect(counter(page)).toHaveText("1 of 1");
  await findField(page).fill("^\\w+");
  await expect(counter(page)).toHaveText("? of 3");
  await findField(page).press("Enter");
  await expectSelected(page, placeOf(TEXT, "delta"), "delta");
  await findField(page).press("Enter");
  await expectSelected(page, 0, "Alpha");
  // `\s` stays in a line, as in VS Code; a pattern that names a line
  // break matches across lines, `\s` in it too.
  await findField(page).fill("alpha\\s+gamma");
  await expect(counter(page)).toHaveText("No results");
  await findField(page).fill("alpha\\n\\s*gamma");
  await expect(counter(page)).toHaveText("? of 1");
  await findField(page).press("Enter");
  await expectSelected(page, EVERY[1], "alpha\n\ngamma");
  // With match case, and with whole word.
  await findField(page).fill("a\\w+a");
  await expect(counter(page)).toHaveText("? of 6");
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 4");
  await findOption(page, "Whole word").check();
  await expect(counter(page)).toHaveText("? of 2");
  await findOption(page, "Match case").uncheck();
  await findOption(page, "Whole word").uncheck();

  // One that isn't a pattern: said so, and no key goes anywhere.
  const before = await selected(page);
  await findField(page).fill("al(pha");
  await expect(counter(page)).toHaveText("Invalid pattern");
  await expect(findField(page)).toHaveAttribute("aria-invalid", "true");
  await findField(page).press("Enter");
  await page.keyboard.press("F3");
  await settle(page);
  expect(await selected(page)).toEqual(before);
  await findField(page).fill("al(pha)");
  await expect(counter(page)).toHaveText("? of 5");
  await expect(findField(page)).toHaveAttribute("aria-invalid", "false");
  expect((await activeTab(page)).doc).toBe(TEXT);
});

test("Replace replaces the selected match and goes to the next, Replace All replaces every match, and each is one undo step", async ({
  page,
}) => {
  await opened(page);
  await page.keyboard.press("Control+h");
  await expect(findPanel(page)).toBeVisible();
  await expect(replaceField(page)).toBeFocused();
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");
  await expect(counter(page)).toHaveText("? of 5");

  // With no match selected, Replace goes to the first and changes nothing.
  await findButton(page, "Replace").click();
  await expectAt(page, 0);
  expect((await activeTab(page)).doc).toBe(TEXT);
  // Then it replaces that one, and selects the next.
  await findButton(page, "Replace").click();
  const once = `omega${TEXT.slice(5)}`;
  await expect.poll(async () => (await activeTab(page)).doc).toBe(once);
  await expectSelected(page, EVERY[1], "alpha");
  await expect(counter(page)).toHaveText("1 of 4");
  expect((await activeTab(page)).undo).toBe(1);
  await expectTabs(page, ["[A.md •]"]);
  // Enter in the replace field does the same.
  await replaceField(page).press("Enter");
  const twice = once.replace("beta alpha", "beta omega");
  await expect.poll(async () => (await activeTab(page)).doc).toBe(twice);
  await expectSelected(page, EVERY[2], "ALPHA");
  expect((await activeTab(page)).undo).toBe(2);

  // Replace All: the three left, wherever the selection is.
  await findButton(page, "Replace All").click();
  const all = "omega beta omega\n\ngamma omega omegabet\n\ndelta omega.\n";
  await expect.poll(async () => (await activeTab(page)).doc).toBe(all);
  await expect(counter(page)).toHaveText("No results");
  expect((await activeTab(page)).undo).toBe(3);

  // Escape, and one Ctrl+Z for each: Replace All's three come back at once.
  await page.keyboard.press("Escape");
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(twice);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(once);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(TEXT);
  await expectTabs(page, ["[A.md]"]);
  // And forwards again, a step each.
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Control+y");
  expect((await activeTab(page)).doc).toBe(all);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(TEXT);
});

test("a Replace is an undo step of its own, apart from the typing just before it and just after it", async ({
  page,
}) => {
  await opened(page, "aaaa\n");
  await page.keyboard.press("Control+h");
  await findField(page).fill("a");
  await replaceField(page).fill("b");
  await expect(counter(page)).toHaveText("? of 4");
  // Typed in the text, then replaced at once.
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("x");
  await findButton(page, "Replace").click();
  await findButton(page, "Replace").click();
  await expect.poll(async () => (await activeTab(page)).doc).toBe("xbaaa\n");
  expect(await selected(page)).toEqual({ from: 2, text: "a" });
  // Then typed again at once, over the next match, which Replace left
  // selected right after the one it replaced: CodeMirror's history joins
  // typing to the change before it when the two touch and come within
  // half a second, with no move of the caret between. Escape moves none.
  await page.keyboard.press("Escape");
  await page.keyboard.type("y");
  expect((await activeTab(page)).doc).toBe("xbyaa\n");
  expect((await activeTab(page)).undo).toBe(3);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("xbaaa\n");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("xaaaa\n");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("aaaa\n");

  // The same after Replace All, with the caret left beside a replacement.
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+h");
  await findButton(page, "Replace All").click();
  await expect.poll(async () => (await activeTab(page)).doc).toBe("bbbb\n");
  await page.keyboard.press("Escape");
  await page.keyboard.type("z");
  expect((await activeTab(page)).doc).toBe("bbbbz\n");
  expect((await activeTab(page)).undo).toBe(2);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("bbbb\n");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("aaaa\n");
});

test("Replace with a regular expression puts its groups in, and a plain one takes the replacement as typed", async ({
  page,
}) => {
  await opened(page);
  await page.keyboard.press("Control+h");
  await findOption(page, "Regex").check();
  await findField(page).fill("(\\w+) (alpha)");
  await replaceField(page).fill("$2-$1 $& $$");
  await expect(counter(page)).toHaveText("? of 3");
  await findButton(page, "Replace All").click();
  const groups =
    "Alpha alpha-beta beta alpha $\n\nALPHA-gamma gamma ALPHA $ alphabet\n\nalpha-delta delta alpha $.\n";
  await expect.poll(async () => (await activeTab(page)).doc).toBe(groups);
  await findOption(page, "Regex").uncheck();
  await findField(page).fill("gamma");
  await replaceField(page).fill("$1 \\n");
  await findButton(page, "Replace All").click();
  await expect
    .poll(async () => (await activeTab(page)).doc)
    .toBe(groups.split("gamma").join("$1 \\n"));
  expect((await activeTab(page)).undo).toBe(2);
});

/** The active tab's document. */
const docOf = async (page: Page) => (await activeTab(page)).doc;

test("Replace and Replace All with the find field empty, or not a pattern, change nothing and keep the replace field, whatever is selected, and the counter says why", async ({
  page,
}) => {
  // The find field emptied, with the match Enter went to selected.
  const text = "alpha beta alpha\ngamma alpha\n";
  await opened(page, text);
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await findField(page).press("Enter");
  await expectSelected(page, 0, "alpha");
  await findField(page).fill("");
  await replaceField(page).fill("omega");
  for (const name of ["Replace All", "Replace All", "Replace", "Replace"]) {
    await findButton(page, name).click();
    await expect(counter(page)).toHaveText("Find is empty");
  }
  await replaceField(page).press("Enter");
  await settle(page);
  await expect(findField(page)).toHaveValue("");
  await expect(replaceField(page)).toHaveValue("omega");
  await expect(counter(page)).toHaveText("Find is empty");
  expect(await activeTab(page)).toMatchObject({ doc: text, undo: 0 });
  expect(await selected(page)).toEqual({ from: 0, text: "alpha" });
  // Something to look for again: the counter counts, and Replace All works.
  await findField(page).fill("alpha");
  await expect(counter(page)).toHaveText("1 of 3");
  await findButton(page, "Replace All").click();
  await expect.poll(() => docOf(page)).toBe("omega beta omega\ngamma omega\n");

  // A pattern that isn't one, with the match Enter went to selected.
  const dots = "a.c abc a.c\n";
  await opened(page, dots);
  await page.keyboard.press("Control+h");
  await findField(page).fill("a.c");
  await findField(page).press("Enter");
  await expectSelected(page, 0, "a.c");
  await findOption(page, "Regex").check();
  await findField(page).fill("(");
  await expect(counter(page)).toHaveText("Invalid pattern");
  await replaceField(page).fill("omega");
  await findButton(page, "Replace All").click();
  await findButton(page, "Replace All").click();
  await findButton(page, "Replace").click();
  await replaceField(page).press("Enter");
  await settle(page);
  await expect(findField(page)).toHaveValue("(");
  await expect(replaceField(page)).toHaveValue("omega");
  await expect(counter(page)).toHaveText("Invalid pattern");
  expect(await activeTab(page)).toMatchObject({ doc: dots, undo: 0 });
  expect(await selected(page)).toEqual({ from: 0, text: "a.c" });

  // Two lines selected, which the panel doesn't take as its query.
  const three = "line one\nline two\nline three\n";
  await opened(page, three);
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected(page, 0, "line one\nline two\n");
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("");
  await page.keyboard.type("X");
  await findButton(page, "Replace").click();
  await findButton(page, "Replace").click();
  await findButton(page, "Replace All").click();
  await settle(page);
  await expect(counter(page)).toHaveText("Find is empty");
  await expect(findField(page)).toHaveValue("");
  await expect(replaceField(page)).toHaveValue("X");
  expect(await activeTab(page)).toMatchObject({ doc: three, undo: 0 });
  await expectSelected(page, 0, "line one\nline two\n");
});

test("a regular expression is matched a line at a time unless it names a line break, as in VS Code: Replace All of \\s+$ takes the spaces off the ends of lines and keeps the blank lines", async ({
  page,
}) => {
  const text = "foo  \n\nbar\t\nbaz\n\n\nend  \n";
  await opened(page, text);
  await page.keyboard.press("Control+h");
  await findOption(page, "Regex").check();
  await findField(page).fill("\\s+$");
  await expect(counter(page)).toHaveText("? of 3");
  // The highlights and the steps find what the count found.
  const marks = page.locator(".editor-host:visible .cm-searchMatch");
  await expect(marks).toHaveCount(3);
  await findField(page).press("Enter");
  await expectSelected(page, 3, "  ");
  await expect(counter(page)).toHaveText("1 of 3");
  await findField(page).press("Enter");
  await expectSelected(page, placeOf(text, "\t"), "\t");
  // Replace finds the match it acts on and the next one by itself.
  await findButton(page, "Replace").click();
  const once = "foo  \n\nbar\nbaz\n\n\nend  \n";
  await expect.poll(() => docOf(page)).toBe(once);
  await expectSelected(page, placeOf(once, "end") + 3, "  ");
  await findButton(page, "Replace All").click();
  const trimmed = "foo\n\nbar\nbaz\n\n\nend\n";
  await expect.poll(() => docOf(page)).toBe(trimmed);
  await expect(counter(page)).toHaveText("No results");
  expect((await activeTab(page)).undo).toBe(2);
  // One that names a line break matches across lines, `\s` in it too.
  await findField(page).fill("\\n\\s*\\n");
  await expect(counter(page)).toHaveText("? of 2");
  await findField(page).press("Enter");
  await expectSelected(page, 3, "\n\n");
  await findField(page).press("Enter");
  await expectSelected(page, placeOf(trimmed, "baz") + 3, "\n\n\n");
  // An escaped backslash before an n is a backslash and an n.
  await findField(page).fill("\\\\n\\s*");
  await expect(counter(page)).toHaveText("No results");
  expect(await docOf(page)).toBe(trimmed);
});

test("straight after a Replace or Replace All, Ctrl+Z and Ctrl+Y in the panel undo and redo it in the text; once a field is typed in, or the focus has left, they are the field's again", async ({
  page,
}) => {
  const text = "alpha beta alpha\n";
  const all = "omega beta omega\n";
  await opened(page, text);
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");
  await findButton(page, "Replace All").click();
  await expect.poll(() => docOf(page)).toBe(all);
  await expect(findButton(page, "Replace All")).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(text);
  await expect(replaceField(page)).toHaveValue("omega");
  await page.keyboard.press("Control+y");
  await expect.poll(() => docOf(page)).toBe(all);
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(text);
  await page.keyboard.press("Control+Shift+Z");
  await expect.poll(() => docOf(page)).toBe(all);
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(text);
  await expect(findButton(page, "Replace All")).toBeFocused();
  await expect(findField(page)).toHaveValue("alpha");
  await expect(replaceField(page)).toHaveValue("omega");

  // With the keyboard alone, typed in the replace field first: Enter goes
  // to the first match, Enter again replaces it, and Ctrl+Z there undoes
  // that, not the field's typing.
  await replaceField(page).press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Backspace");
  await expect(replaceField(page)).toHaveValue("omega");
  await replaceField(page).press("Enter");
  await expectSelected(page, 0, "alpha");
  await replaceField(page).press("Enter");
  const once = "omega beta alpha\n";
  await expect.poll(() => docOf(page)).toBe(once);
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(text);
  await expect(replaceField(page)).toHaveValue("omega");
  await expect(replaceField(page)).toBeFocused();
  await page.keyboard.press("Control+y");
  await expect.poll(() => docOf(page)).toBe(once);

  // Typed in the field again: Ctrl+Z is the field's, and the text stays.
  await page.keyboard.type("x");
  await expect(replaceField(page)).toHaveValue("omegax");
  await page.keyboard.press("Control+z");
  await settle(page);
  expect(await docOf(page)).toBe(once);
  await expect(replaceField(page)).not.toHaveValue("omegax");

  // On a button the keys are always the text's.
  await findButton(page, "Next").click();
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(text);
  await page.keyboard.press("Control+y");
  await expect.poll(() => docOf(page)).toBe(once);

  // The focus gone to the text and back: in a field they are the field's.
  await replaceField(page).fill("omega");
  await findButton(page, "Replace All").click();
  await expect.poll(() => docOf(page)).toBe(all);
  await lines(page).first().click();
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();
  await page.keyboard.press("Control+z");
  await settle(page);
  expect(await docOf(page)).toBe(all);
  // And Escape, then Ctrl+Z in the text, undoes it as ever.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await expect.poll(() => docOf(page)).toBe(once);
});

test("with Regex on, the replace field's \\n, \\t and \\\\ are a line break, a tab and a backslash, and its groups still count; with it off, all are as typed", async ({
  page,
}) => {
  await opened(page, "a, b, c\n");
  await page.keyboard.press("Control+h");
  await findOption(page, "Regex").check();
  await findField(page).fill(", ");
  await replaceField(page).fill("\\n");
  await expect(counter(page)).toHaveText("? of 2");
  await findButton(page, "Replace All").click();
  await expect.poll(() => docOf(page)).toBe("a\nb\nc\n");
  // Typed: [\t$1\\$&\\n]
  await findField(page).fill("(b)");
  await replaceField(page).fill("[\\t$1\\\\$&\\\\n]");
  await findButton(page, "Replace All").click();
  const groups = "a\n[\tb\\b\\n]\nc\n";
  await expect.poll(() => docOf(page)).toBe(groups);
  // Replace, one, the same.
  await findField(page).fill("a");
  await replaceField(page).fill("\\t");
  await findButton(page, "Replace").click();
  await findButton(page, "Replace").click();
  await expect.poll(() => docOf(page)).toBe(`\t${groups.slice(1)}`);
  // Plain text: as typed.
  await findOption(page, "Regex").uncheck();
  await findField(page).fill("c");
  await replaceField(page).fill("\\n\\t\\\\$&");
  await findButton(page, "Replace All").click();
  await expect
    .poll(() => docOf(page))
    .toBe(`\t${groups.slice(1)}`.replace("c", () => "\\n\\t\\\\$&"));
  expect((await activeTab(page)).undo).toBe(4);
});

test("Escape closes the panel and puts the focus back in the text, from the panel and from the text", async ({
  page,
}) => {
  await opened(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("alpha");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expectAt(page, 1);
  // From the find field: the match stays selected, and typing is the text's.
  await page.keyboard.press("Escape");
  await expect(findPanel(page)).toHaveCount(0);
  expect((await activeTab(page)).focused).toBe(true);
  expect(await selected(page)).toEqual({ from: EVERY[1], text: "alpha" });
  // No match is marked any more.
  await expect(page.locator(".editor-host:visible .cm-searchMatch")).toHaveCount(0);

  // From the replace field, a button and a box.
  for (const focus of [
    () => replaceField(page).focus(),
    () => findButton(page, "Next").focus(),
    () => findOption(page, "Regex").focus(),
  ]) {
    await page.keyboard.press("Control+f");
    await expect(findPanel(page)).toBeVisible();
    await focus();
    await page.keyboard.press("Escape");
    await expect(findPanel(page)).toHaveCount(0);
    expect((await activeTab(page)).focused).toBe(true);
  }
  // The close button too.
  await page.keyboard.press("Control+f");
  await findButton(page, "Close").click();
  await expect(findPanel(page)).toHaveCount(0);
  expect((await activeTab(page)).focused).toBe(true);

  // From the text, with the panel open: it closes first, and the
  // selection is as it was. A second Escape is the editor's own.
  await page.keyboard.press("Control+f");
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Escape");
  await expect(findPanel(page)).toHaveCount(0);
  expect(await selected(page)).toEqual({ from: 0, text: "Al" });
  expect((await activeTab(page)).focused).toBe(true);
  expect((await activeTab(page)).doc).toBe(TEXT);
});

test("Ctrl+F, Ctrl+H, F3 and Ctrl+G work wherever the focus is: on a button, on a tab, on nothing and in the panel itself", async ({
  page,
}) => {
  await opened(page);
  const save = page.locator(".tab-strip").getByRole("button", { name: "New tab" });

  // On a button in the tab strip.
  await save.focus();
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await page.keyboard.type("alpha");
  await expect(counter(page)).toHaveText("? of 5");
  // The next match, with the focus left on the button.
  await save.focus();
  await page.keyboard.press("F3");
  await expectAt(page, 0);
  await page.keyboard.press("Control+g");
  await expectAt(page, 1);
  await page.keyboard.press("Shift+F3");
  await expectAt(page, 0);
  await expect(save).toBeFocused();
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();

  // On a tab in the bar.
  await tab(page, "A.md").focus();
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await tab(page, "A.md").focus();
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();

  // On nothing.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();

  // In the panel: from one field to the other, and its text selected.
  // (It is `Alpha` by now: the match F3 selected, taken as the query by
  // the Ctrl+H pressed on the toolbar.)
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("Alpha");
  await expect(counter(page)).toHaveText("1 of 5");
  await page.keyboard.type("beta");
  await expect(findField(page)).toHaveValue("beta");
  await expect(counter(page)).toHaveText("? of 1");

  // With the panel closed, from the toolbar: it opens.
  await page.keyboard.press("Escape");
  await save.focus();
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();
  expect((await activeTab(page)).doc).toBe(TEXT);
  await expectTabs(page, ["[A.md]"]);
});

test("with no tab open, while a question is asked and with the settings open, the find keys do nothing", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: TEXT } });
  const keys = ["Control+f", "Control+h", "F3", "Shift+F3", "Control+g", "Control+Shift+G"];
  // No tab.
  for (const key of keys) await page.keyboard.press(key);
  await settle(page);
  await expect(page.locator(".md-find")).toHaveCount(0);

  await watching(page);
  await openTab(page, A);
  // The settings screen.
  await openSettings(page);
  for (const key of keys) await page.keyboard.press(key);
  await settle(page);
  await expect(page.locator(".md-find")).toHaveCount(0);
  await closeSettings(page);

  // A question: Reload, with unsaved text.
  await lines(page).first().click();
  await page.keyboard.type("x");
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toBeVisible();
  for (const key of keys) await page.keyboard.press(key);
  await settle(page);
  await expect(page.locator(".md-find")).toHaveCount(0);
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toHaveCount(0);
  // Nothing was lost to any of it, and find works again.
  expect((await activeTab(page)).doc).toContain("x");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
});

test("the panel opens looking for a selection on one line, and otherwise for what was last looked for", async ({
  page,
}) => {
  await opened(page);
  // A word selected: it is the query, and the match the counter is at.
  await page.keyboard.press("Control+ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+Shift+ArrowRight");
  expect(await selected(page)).toEqual({ from: 6, text: "beta" });
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("beta");
  await expect(counter(page)).toHaveText("1 of 1");
  // Typing replaces it.
  await page.keyboard.type("alpha");
  await expect(findField(page)).toHaveValue("alpha");
  await expect(counter(page)).toHaveText("? of 5");

  // With the panel open and the focus in the text: a new selection is the
  // query, for Ctrl+H too.
  await lines(page).first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+End");
  expect(await selected(page)).toEqual({ from: placeOf(TEXT, "delta"), text: "delta alpha." });
  await page.keyboard.press("Control+h");
  await expect(replaceField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("delta alpha.");
  await expect(counter(page)).toHaveText("1 of 1");

  // With the focus in the panel, the selection (the match) is left alone.
  await findField(page).fill("alpha");
  await findField(page).press("Enter");
  await findField(page).press("Enter");
  await expect(counter(page)).toHaveText("2 of 5");
  await replaceField(page).focus();
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha");
  await expect(counter(page)).toHaveText("2 of 5");

  // No selection: what was looked for last.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha");
  await expect(counter(page)).toHaveText("? of 5");
  // A selection over more than one line isn't a query.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha");

  // With the regular expression option on, a selection is still text.
  await findOption(page, "Regex").check();
  await lines(page).first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowLeft");
  expect((await selected(page)).text).toBe("alpha.");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha\\.");
  await expect(counter(page)).toHaveText("1 of 1");
  expect((await activeTab(page)).doc).toBe(TEXT);
});

test("a match in hidden Markdown shows when it is selected: a link's address, and a drawn table's cell", async ({
  page,
}) => {
  const text =
    "Intro line.\n\nSee [the docs](https://example.com/needle-page) here.\n\n" +
    "| Name | Kind |\n| --- | --- |\n| haystack | needle cell |\n\nLast needle.\n";
  await opened(page, text);
  const content = page.locator(".editor-host:visible .cm-content");
  // Drawn: the address is not in the DOM, and the table is a table.
  await expect(content).not.toContainText("needle-page");
  await expect(content.locator("table")).toHaveCount(1);

  await page.keyboard.press("Control+f");
  await page.keyboard.type("needle");
  // All three are counted, drawn or not.
  await expect(counter(page)).toHaveText("? of 3");
  await page.keyboard.press("Enter");
  await expectSelected(page, placeOf(text, "needle"), "needle");
  await expect(counter(page)).toHaveText("1 of 3");
  // The link's line shows its source, with the match marked in it.
  await expect(content).toContainText("[the docs](https://example.com/needle-page)");
  await expect(content.locator(".cm-searchMatch-selected")).toHaveText("needle");

  await page.keyboard.press("Enter");
  await expectSelected(page, placeOf(text, "needle", 1), "needle");
  // The table shows its Markdown, and the link is drawn again.
  await expect(content.locator("table")).toHaveCount(0);
  await expect(content).toContainText("| haystack | needle cell |");
  await expect(content).not.toContainText("needle-page");
  await expect(content.locator(".cm-searchMatch-selected")).toHaveText("needle");

  await page.keyboard.press("Enter");
  await expectSelected(page, placeOf(text, "needle", 2), "needle");
  await expect(content.locator("table")).toHaveCount(1);
  expect((await activeTab(page)).doc).toBe(text);
});

test.describe("on a modelled macOS", () => {
  /** Before the page's code runs: this is a Mac. */
  const onMac = () =>
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

  test("Cmd takes Ctrl's place, Replace is Cmd+Option+F, and Ctrl with the same keys is not find's", async ({
    page,
  }) => {
    errors = await start(page, { files: { [A]: TEXT }, init: onMac });
    await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
    await page.keyboard.press("Meta+o");
    await expect(label(page)).toHaveAttribute("title", A);
    const save = page.locator(".tab-strip").getByRole("button", { name: "New tab" });
    await save.focus();

    // Ctrl with a letter is the system's own there, and Cmd+H hides the app.
    for (const key of ["Control+f", "Control+h", "Control+g", "Meta+h", "Control+Alt+f"])
      await page.keyboard.press(key);
    await settle(page);
    await expect(page.locator(".md-find")).toHaveCount(0);

    await page.keyboard.press("Meta+f");
    await expect(findField(page)).toBeFocused();
    await page.keyboard.type("alpha");
    await expect(counter(page)).toHaveText("? of 5");
    await page.keyboard.press("Meta+g");
    await expect(counter(page)).toHaveText("1 of 5");
    await page.keyboard.press("F3");
    await expect(counter(page)).toHaveText("2 of 5");
    await page.keyboard.press("Meta+Shift+G");
    await expect(counter(page)).toHaveText("1 of 5");
    await page.keyboard.press("Shift+F3");
    await expect(counter(page)).toHaveText("5 of 5");

    // Replace: Cmd+Option+F.
    await page.keyboard.press("Meta+Alt+f");
    await expect(replaceField(page)).toBeFocused();
    // As a Mac's keyboard sends it: Option makes the F key type `ƒ`.
    await save.focus();
    await page.evaluate(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ƒ",
          code: "KeyF",
          metaKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await expect(replaceField(page)).toBeFocused();
    expect((await activeTab(page)).doc).toBe(TEXT);

    // Undo and redo in the panel straight after Replace All: Cmd+Z, and
    // Cmd+Shift+Z or Cmd+Y.
    await page.keyboard.type("omega");
    await findButton(page, "Replace All").click();
    const replaced = TEXT.replace(/alpha/gi, "omega");
    await expect.poll(async () => (await activeTab(page)).doc).toBe(replaced);
    await page.keyboard.press("Meta+z");
    await expect.poll(async () => (await activeTab(page)).doc).toBe(TEXT);
    await page.keyboard.press("Meta+Shift+Z");
    await expect.poll(async () => (await activeTab(page)).doc).toBe(replaced);
    await page.keyboard.press("Meta+z");
    await expect.poll(async () => (await activeTab(page)).doc).toBe(TEXT);
    await page.keyboard.press("Meta+y");
    await expect.poll(async () => (await activeTab(page)).doc).toBe(replaced);
    await expect(replaceField(page)).toHaveValue("omega");
  });
});

test.describe("on a modelled Windows", () => {
  /** Before the page's code runs: this is Windows. */
  const onWindows = () =>
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });

  test("Ctrl+Alt with a find key, which is AltGr there, is not find's, and Ctrl+H is Replace", async ({
    page,
  }) => {
    await opened(page, TEXT, onWindows);
    for (const key of ["Control+Alt+f", "Control+Alt+g", "Control+Alt+h", "Alt+F3", "Control+F3"])
      await page.keyboard.press(key);
    await settle(page);
    await expect(page.locator(".md-find")).toHaveCount(0);
    expect(await selected(page)).toEqual({ from: 0, text: "" });
    await page.keyboard.press("Control+h");
    await expect(replaceField(page)).toBeFocused();
    await page.keyboard.press("Control+f");
    await expect(findField(page)).toBeFocused();
    expect((await activeTab(page)).doc).toBe(TEXT);
  });
});

test("each tab has a panel of its own, which stays as it was left, and a panel opens with what was last looked for in any tab", async ({
  page,
}) => {
  await opened(page);
  await openTab(page, B);
  await expectTabs(page, ["A.md", "[B.md]"]);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("Original");
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 1");

  // A has no panel until it is asked for; it then looks for the same.
  await page.keyboard.press("Control+Shift+Tab");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(findPanel(page)).toHaveCount(0);
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("Original");
  await expect(findOption(page, "Match case")).toBeChecked();
  await expect(counter(page)).toHaveText("No results");
  await findField(page).fill("alpha");
  await expect(counter(page)).toHaveText("? of 3");
  await findField(page).press("Enter");
  await expect(counter(page)).toHaveText("1 of 3");

  // B's is as it was left, and counts B's text.
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["A.md", "[B.md]"]);
  await expect(findField(page)).toHaveValue("Original");
  await expect(counter(page)).toHaveText("? of 1");
  // The focus is in the text after a switch, and F3 goes on from there.
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.press("F3");
  await expectSelected(page, 0, "Original");
  await expect(counter(page)).toHaveText("1 of 1");
  // Closed and opened again, it looks for what A's did.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("alpha");
  await expect(counter(page)).toHaveText("No results");

  // And A's still has its match.
  await page.keyboard.press("Control+Shift+Tab");
  await expect(findField(page)).toHaveValue("alpha");
  await expect(counter(page)).toHaveText("1 of 3");
  expect((await activeTab(page)).doc).toBe(TEXT);
  await expectTabs(page, ["[A.md]", "B.md"]);
});

/**
 * The panel's background and text in each theme (src/themes.css): the
 * frame's shade and the text's colour.
 */
const PANEL = {
  light: { bg: "rgb(245, 245, 246)", text: "rgb(43, 43, 43)" },
  dark: { bg: "rgb(42, 42, 42)", text: "rgb(227, 227, 227)" },
};
/**
 * A match's colours, and the selected one's, in each theme: a tint of the
 * accent, and the accent itself.
 */
const MATCH = {
  light: { bg: "rgb(207, 228, 247)", selected: "rgb(15, 108, 189)" },
  dark: { bg: "rgb(38, 79, 120)", selected: "rgb(98, 171, 245)" },
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the panel and the matches are in the theme's colours, at AA contrast, and fit a window 800 px wide`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await page.emulateMedia({ colorScheme: theme });
    // A match in each kind of text that has a colour of its own.
    const text =
      "# Heading needle\n\nBody needle, a [link needle](https://example.com/), `code needle`, " +
      "**bold needle** and <mark>marked needle</mark>.\n\n```js\nconst needle = \"needle\"; // needle\n```\n\n" +
      "Last line, the caret's: needle [needle](https://example.com/needle) `needle`\n";
    await opened(page, text);
    // On the last line, which then shows its source, the link's address
    // too; the first match after the caret is that line's first.
    await page.keyboard.press("Control+End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Control+f");
    await page.keyboard.type("needle");
    await expect(counter(page)).toHaveText("? of 13");
    await page.keyboard.press("Enter");
    await expect(counter(page)).toHaveText("10 of 13");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);

    // The panel: its colours, and its text's contrast.
    const colours = await findPanel(page).evaluate((panel) => {
      const style = getComputedStyle(panel.parentElement!);
      return { bg: style.backgroundColor, text: style.color };
    });
    expect(colours).toEqual(PANEL[theme]);
    const texts = await textContrasts(findPanel(page));
    expect(texts.map((t) => t.text)).toEqual([
      "10 of 13",
      "Previous",
      "Next",
      "×",
      "Replace",
      "Replace All",
      "Match case",
      "Whole word",
      "Regex",
    ]);
    for (const t of texts) expect(t.ratio, t.text).toBeGreaterThanOrEqual(4.5);

    // The matches: every one drawn is in the match's colours, whatever
    // the text's own, and the selected one in its own.
    const marks = page.locator(".editor-host:visible .cm-searchMatch");
    await expect(marks).toHaveCount(13);
    const drawn = await marks.evaluateAll((marks) =>
      marks.map((mark) => ({
        selected: mark.classList.contains("cm-searchMatch-selected"),
        bg: getComputedStyle(mark).backgroundColor,
      })),
    );
    expect(drawn.filter((mark) => mark.selected)).toHaveLength(1);
    for (const mark of drawn)
      expect(mark.bg).toBe(mark.selected ? MATCH[theme].selected : MATCH[theme].bg);
    const matched = await textContrasts(marks);
    expect(matched.map((t) => t.text).join("")).toBe("needle".repeat(13));
    const lowest = Math.min(...matched.map((t) => t.ratio), ...texts.map((t) => t.ratio));
    console.log(`[${testInfo.project.name}] ${theme} find contrast: lowest ${lowest.toFixed(2)}`);
    for (const t of matched) expect(t.ratio, `a match in ${t.block}`).toBeGreaterThanOrEqual(4.5);

    // 800 px: each row on one line, nothing wider than the window, and
    // the panel's text 0.9 of the page's size (14.4 pixels), whatever the
    // editor's.
    const layout = () =>
      findPanel(page).evaluate((panel) => {
        const host = panel.closest(".cm-editor")!.getRootNode() as ShadowRoot;
        const scroller = host.host.parentElement!;
        return {
          rows: [...panel.querySelectorAll(".md-find-row")].map((row) => {
            const tops = [...row.children].map((child) => {
              const box = child.getBoundingClientRect();
              return Math.round(box.top + box.height / 2);
            });
            return Math.max(...tops) - Math.min(...tops);
          }),
          overflow: scroller.scrollWidth - scroller.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          right: Math.max(
            ...[...panel.querySelectorAll("input, button, label")].map(
              (control) => control.getBoundingClientRect().right,
            ),
          ),
          fontSize: getComputedStyle(panel).fontSize,
        };
      });
    const wide = await layout();
    expect(wide.rows.every((spread) => spread <= 2), JSON.stringify(wide)).toBe(true);
    expect(wide.overflow).toBe(0);
    expect(wide.pageOverflow).toBe(0);
    expect(wide.right).toBeLessThanOrEqual(800);
    expect(wide.fontSize).toBe("14.4px");
    // What the counter says when Replace has nothing to look for: in the
    // same colours, at AA contrast, and still on one line.
    await findField(page).fill("");
    await findButton(page, "Replace All").click();
    await expect(counter(page)).toHaveText("Find is empty");
    const said = await textContrasts(counter(page));
    expect(said.map((t) => t.text)).toEqual(["Find is empty"]);
    for (const t of said) expect(t.ratio, t.text).toBeGreaterThanOrEqual(4.5);
    const empty = await layout();
    expect(empty.rows.every((spread) => spread <= 2), JSON.stringify(empty)).toBe(true);
    expect(empty.overflow).toBe(0);
    expect(empty.right).toBeLessThanOrEqual(800);
    // Narrower still, its rows wrap, and nothing is cut off.
    await page.setViewportSize({ width: 420, height: 600 });
    const narrow = await layout();
    expect(narrow.overflow).toBe(0);
    expect(narrow.pageOverflow).toBe(0);
    expect(narrow.right).toBeLessThanOrEqual(420);
    expect((await activeTab(page)).doc).toBe(text);
  });

test("the panel stays at the top of the editor as the text scrolls, and a match found far away is drawn clear of it", async ({
  page,
}) => {
  const text = Array.from({ length: 400 }, (_, i) =>
    i === 300 ? "the needle is here" : `line ${i} of the haystack`,
  ).join("\n");
  await page.setViewportSize({ width: 800, height: 600 });
  await opened(page, `${text}\n`);
  await page.keyboard.press("Control+f");
  const at = async () => {
    const box = await findPanel(page).boundingBox();
    return box && { top: Math.round(box.y), bottom: Math.round(box.y + box.height) };
  };
  const before = await at();
  await page.keyboard.type("needle");
  await expect(counter(page)).toHaveText("? of 1");
  await page.keyboard.press("Enter");
  await expect(counter(page)).toHaveText("1 of 1");
  const match = page.locator(".editor-host:visible .cm-searchMatch-selected");
  await expect(match).toHaveText("needle");
  // CodeMirror draws the match where the unscrolled text has it, then
  // scrolls it into view at its next measure, in an animation frame: wait
  // for that scroll before reading where anything is.
  await expect(match).toBeInViewport();
  // The panel hasn't moved, and the match is below it, in view.
  expect(await at()).toEqual(before);
  const box = await match.boundingBox();
  expect(box!.y).toBeGreaterThan(before!.bottom);
  expect(box!.y + box!.height).toBeLessThan(600);
  // Nothing of the text shows above the panel.
  const above = await page.evaluate((top) => {
    const hosts = [...document.querySelectorAll<HTMLElement>(".editor-host")];
    const host = hosts.find((host) => host.style.display !== "none")!;
    const box = host.getBoundingClientRect();
    const root = host.firstElementChild!.shadowRoot!;
    const found = root.elementFromPoint(box.left + box.width / 2, (box.top + top) / 2);
    return found?.className ?? null;
  }, before!.top);
  expect(above).toContain("cm-panels");
});
