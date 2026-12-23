import { expect, type Page, test } from "@playwright/test";
import { openHarness, shown, start, steps } from "./format.ts";

// A literal mark the press's own marks would pair with is escaped (decided
// on 2026-12-02; src/editor/formatInline.ts, "Escapes"). Italic on `5*3`
// writes `*5\*3*`, which reads as the user meant; the same press again,
// while the marks are remembered, gives back `5*3` exactly; and once they
// are forgotten (a reopen, an edit of a mark), the escaped `*` stays a
// literal `*`, and nothing the user typed moves. The backslash is the one
// character a press adds that isn't a mark. Which formats: bold and italic
// (`*`) and strikethrough (`~`); `_` never pairs with what a press writes,
// and code and link can't pair with the text inside. With the real keys, in
// the e2e harness.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The document's text, without the selection's marks. */
const text = async (page: Page) => (await shown(page)).replace(/[«»¦]/g, "");

/** Select `anchor` to `head`, as the user would with the mouse. */
const select = (page: Page, anchor: number, head: number) =>
  page.evaluate(
    async ({ anchor, head }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor, head }, userEvent: "select" });
    },
    { anchor, head },
  );

/** Mount `at` and press `key`, and give the document as shown(). */
async function pressed(page: Page, at: string, key: string) {
  await start(page, at);
  await page.keyboard.press(key);
  return shown(page);
}

const ITALIC = "Control+i";
const BOLD = "Control+b";
const STRIKE = "Control+Shift+X";

test("the first reported row: italic on 5*3 escapes the *, and after the file is opened again italic takes off only the marks", async ({
  page,
}) => {
  expect(await pressed(page, "The area is «5*3» square metres.", ITALIC)).toBe(
    "The area is *«5\\*3»* square metres.",
  );
  // Saved and opened again: a new editor with the text, and no memory of
  // the press. The tree reads the emphasis, and the `*` as an escape.
  const saved = await text(page);
  await start(page, saved.replace("*5\\*3*", "*«5\\*3»*"));
  expect(await page.evaluate(() => window.harness.formats().italic)).toBe(true);
  await page.keyboard.press(ITALIC);
  expect(await shown(page)).toBe("The area is «5\\*3» square metres.");
  // With a caret in it, the same.
  await start(page, "The area is *5¦\\*3* square metres.");
  await page.keyboard.press(ITALIC);
  expect(await text(page)).toBe("The area is 5\\*3 square metres.");
});

test("the second reported row: after the closing mark is deleted, italic again moves nothing the user typed", async ({
  page,
}) => {
  await pressed(page, "The area is «5*3» square metres.", ITALIC);
  expect(await text(page)).toBe("The area is *5\\*3* square metres.");
  // The closing `*` deleted: the pair is forgotten.
  await select(page, 18, 18);
  await page.keyboard.press("Backspace");
  expect(await text(page)).toBe("The area is *5\\*3 square metres.");
  await select(page, 13, 17);
  await page.keyboard.press(ITALIC);
  // The user's `*` is still escaped, where it was; the press's leftover
  // `*` is text, and the new marks go around the same text.
  expect(await shown(page)).toBe("The area is **«5\\*3»* square metres.");
});

test("italic, then italic again, on 5*3 gives back exactly 5*3; and Ctrl+Z takes off the marks and the backslash in one step", async ({
  page,
}) => {
  expect(await pressed(page, "The area is «5*3» square metres.", ITALIC)).toBe(
    "The area is *«5\\*3»* square metres.",
  );
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
  await page.keyboard.press(ITALIC);
  expect(await shown(page)).toBe("The area is «5*3» square metres.");
  expect(await steps(page)).toEqual({ undo: 2, redo: 0 });

  await start(page, "The area is «5*3» square metres.");
  await page.keyboard.press(ITALIC);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe("The area is 5*3 square metres.");
  expect(await steps(page)).toEqual({ undo: 0, redo: 1 });
  // Redone, and pressed again: still back to exactly what was typed.
  await page.keyboard.press("Control+y");
  expect(await text(page)).toBe("The area is *5\\*3* square metres.");
  await select(page, 13, 17);
  await page.keyboard.press(ITALIC);
  expect(await text(page)).toBe("The area is 5*3 square metres.");
});

test("italic on 5*3, the marks forgotten by a reopen, then italic: the marks go, and the escaped * stays", async ({
  page,
}) => {
  await pressed(page, "«5*3»", ITALIC);
  expect(await text(page)).toBe("*5\\*3*");
  await start(page, "*«5\\*3»*");
  await page.keyboard.press(ITALIC);
  expect(await shown(page)).toBe("«5\\*3»");
  // Italic once more puts marks around it, and escapes nothing new.
  await page.keyboard.press(ITALIC);
  expect(await shown(page)).toBe("*«5\\*3»*");
});

test("each format whose marks can pair with the user's: bold's and italic's *, and strikethrough's ~, single or double", async ({
  page,
}) => {
  for (const [before, key, after] of [
    ["«5*3»", ITALIC, "*«5\\*3»*"],
    ["«f(*x)»", ITALIC, "*«f(\\*x)»*"],
    ["«a *b»", ITALIC, "*«a \\*b»*"],
    ["«5**2»", BOLD, "**«5\\*\\*2»**"],
    ["«a **b»", BOLD, "**«a \\*\\*b»**"],
    ["«a~~b»", STRIKE, "~~«a\\~\\~b»~~"],
    // A lone `~` and one of the closing `~~` read as subscript.
    ["«a~b»", STRIKE, "~~«a\\~b»~~"],
  ] as const) {
    expect(await pressed(page, before, key), `${key} on ${before}`).toBe(after);
    await page.keyboard.press(key);
    expect(await shown(page), `${key} again on ${after}`).toBe(before);
  }
});

test("only where needed: a mark that pairs with nothing, an escaped one, one of another format, and _, which never pairs with what a press writes, stay as typed", async ({
  page,
}) => {
  for (const [before, key, after] of [
    // Between spaces, a `*` can neither open nor close.
    ["«2 * 3»", ITALIC, "*«2 * 3»*"],
    ["«2 * 3»", BOLD, "**«2 * 3»**"],
    // Escaped already.
    ["«5\\*3»", ITALIC, "*«5\\*3»*"],
    // Pairs among themselves, inside the new marks.
    ["«5*3*4»", BOLD, "**«5*3*4»**"],
    // `_` and `~`, whatever they are to Markdown, never pair with `*`.
    ["«snake_case_name»", ITALIC, "*«snake_case_name»*"],
    ["«a _b»", ITALIC, "*«a _b»*"],
    ["«a __b»", BOLD, "**«a __b»**"],
    ["«a~b»", BOLD, "**«a~b»**"],
    // Nor `*` with `~~`.
    ["«5*3»", STRIKE, "~~«5*3»~~"],
    // Strikethrough's `_`.
    ["«a_b»", STRIKE, "~~«a_b»~~"],
  ] as const) {
    expect(await pressed(page, before, key), `${key} on ${before}`).toBe(after);
    await page.keyboard.press(key);
    expect(await shown(page), `${key} again on ${after}`).toBe(before);
  }
  // Code and link: a code span's backticks outnumber the text's, and a
  // link's brackets are checked, so neither pairs with the text inside.
  expect(await pressed(page, "«5*3_x~y»", "Control+k")).toBe("[5*3_x~y](¦)");
  await start(page, "«5*3_x~y»");
  await page.evaluate(() => window.harness.format("code"));
  expect(await text(page)).toBe("`5*3_x~y`");
});

test("a * outside the selection that a mark the press put in would pair with is escaped too, and the press again gives back what was typed", async ({
  page,
}) => {
  // The `*` after `c` is text: nothing opens before it. Italic on `a.`:
  // the closing `*`, between `.` and `b`, can only open, and would open
  // emphasis that the user's `*` closes.
  expect(await pressed(page, "«a.»b c*", ITALIC)).toBe("*«a.»*b c\\*");
  await page.keyboard.press(ITALIC);
  expect(await shown(page)).toBe("«a.»b c*");
});

// A `~` of the user's at a line's start that the press's `~~` would join
// into a run of three or more (decided on 2026-12-07): three `~` there open
// a fenced code block, and the line and everything below it would read as
// code. The press escapes that `~`, as it does one its marks would pair
// with: `~5 min` becomes `\~~~5~~ min`. The same press again, while the
// marks are remembered, gives back the text exactly. Where none of the
// run's first three `~` is the user's to escape, the press does nothing.

/** The fenced code blocks in the editor's document, parsed to its end. */
const fences = (page: Page) =>
  page.evaluate(async () => {
    const { view, forceParsing, syntaxTree } = await window.harness.codeMirror();
    forceParsing(view, view.state.doc.length, 5_000);
    let count = 0;
    syntaxTree(view.state).iterate({
      enter(node) {
        if (node.name === "FencedCode") count += 1;
      },
    });
    return count;
  });

test("the reported case: strikethrough on the word after a line's first ~ escapes the ~, and opens no code block; strikethrough again gives back the text", async ({
  page,
}) => {
  const typed = "~about ten minutes\n\nThe next paragraph.";
  await start(page, "~ab¦out ten minutes\n\nThe next paragraph.");
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe("\\~~~about~~ ten minutes\n\nThe next paragraph.");
  expect(await fences(page)).toBe(0);
  expect(await page.evaluate(() => window.harness.formats().strikethrough)).toBe(true);
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe(typed);
  // The toolbar's press is the same command.
  await start(page, "~ab¦out ten minutes\n\nThe next paragraph.");
  expect(await page.evaluate(() => window.harness.format("strikethrough"))).toBe(true);
  expect(await text(page)).toBe("\\~~~about~~ ten minutes\n\nThe next paragraph.");
  expect(await page.evaluate(() => window.harness.format("strikethrough"))).toBe(true);
  expect(await text(page)).toBe(typed);
  // Ctrl+Z takes off the marks and the backslash in one step.
  await start(page, "~ab¦out ten minutes\n\nThe next paragraph.");
  await page.keyboard.press(STRIKE);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(typed);
});

test("in a list item, a quote, after an unclosed ~~, at a caret just after the ~, and on a paragraph's later line: no press opens a code block, and the press again gives back the text", async ({
  page,
}) => {
  for (const [before, after] of [
    // The pairing case: the user's `~` pairs with the press's marks, and is
    // escaped for that.
    ["«~5 min»", "~~\\«~5 min»~~"],
    ["~«5» min", "\\~~~«5»~~ min"],
    ["- ~«5» min", "- \\~~~«5»~~ min"],
    ["1. ~«5» min", "1. \\~~~«5»~~ min"],
    ["> ~«5» min", "> \\~~~«5»~~ min"],
    ["> - ~«5» min", "> - \\~~~«5»~~ min"],
    ["  ~«5» min", "  \\~~~«5»~~ min"],
    // An unclosed `~~`: the first `~` is enough.
    ["~~«it'»s", "\\~~~~«it'»~~s"],
    // An empty pair just after the `~`.
    ["~¦5 min", "\\~~~¦~~5 min"],
    ["- ~¦5 min", "- \\~~~¦~~5 min"],
    // A paragraph's later line, which a fence would interrupt; and a lazy
    // line of a quote's.
    ["Lunch takes\n~«5» min", "Lunch takes\n\\~~~«5»~~ min"],
    ["> Lunch takes\n~«5» min", "> Lunch takes\n\\~~~«5»~~ min"],
    ["> Lunch takes\n> ~«5» min", "> Lunch takes\n> \\~~~«5»~~ min"],
    ["- Lunch takes\n  ~«5» min", "- Lunch takes\n  \\~~~«5»~~ min"],
    // The closing mark after a `~` alone on a line.
    ["«Lunch\n~»", "~~«Lunch\n\\~»~~"],
    // A table's first cell, with no pipe before it.
    ["~«5» | b\n--- | ---\nc | d", "\\~~~«5»~~ | b\n--- | ---\nc | d"],
  ] as const) {
    expect(await pressed(page, before, STRIKE), `strikethrough on ${before}`).toBe(after);
    expect(await fences(page), `fences after strikethrough on ${before}`).toBe(0);
    await page.keyboard.press(STRIKE);
    expect(await shown(page), `strikethrough again on ${after}`).toBe(before);
  }
});

test("only where a fence would open: after a task's box, a heading's #, a pipe or a letter, and with a space between, the ~ stays as typed", async ({
  page,
}) => {
  for (const [before, after] of [
    ["- [ ] ~«5» min", "- [ ] ~~~«5»~~ min"],
    ["## ~«5» min", "## ~~~«5»~~ min"],
    ["| ~«5» | b |\n| --- | --- |", "| ~~~«5»~~ | b |\n| --- | --- |"],
    ["a ~«5» min", "a ~~~«5»~~ min"],
    ["~ «5» min", "~ ~~«5»~~ min"],
  ] as const) {
    expect(await pressed(page, before, STRIKE), `strikethrough on ${before}`).toBe(after);
    expect(await fences(page), `fences after strikethrough on ${before}`).toBe(0);
    await page.keyboard.press(STRIKE);
    expect(await shown(page), `strikethrough again on ${after}`).toBe(before);
  }
});

test("after the file is opened again, strikethrough takes off only the marks, and the escaped ~ stays; on a subscript at a line's start, which no backslash keeps from opening a fence, the press does nothing", async ({
  page,
}) => {
  await pressed(page, "~«5» min", STRIKE);
  expect(await text(page)).toBe("\\~~~5~~ min");
  await start(page, "\\~~~«5»~~ min");
  expect(await page.evaluate(() => window.harness.formats().strikethrough)).toBe(true);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe("\\~«5» min");
  expect(await fences(page)).toBe(0);
  // Strikethrough once more puts marks around it, and escapes nothing new.
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe("\\~~~«5»~~ min");
  expect(await fences(page)).toBe(0);

  // `~a~` is a subscript: its first `~` is a mark, not text, and `~~`
  // before it would open a fence.
  await start(page, "«~a~b ten» minutes");
  expect(await page.evaluate(() => window.harness.format("strikethrough"))).toBe(false);
  expect(await shown(page)).toBe("«~a~b ten» minutes");
  expect(await fences(page)).toBe(0);
});

// Taking the marks off takes their backslash off too, but not where the
// user's `~` would then join a run of three or more at the line's start,
// which would open a fenced code block: a press beside it since, or `~~`
// typed before the backslash, can have put `~~` next to the `~`. The
// marks still come off, and the backslash stays before the `~`, which
// still reads as the user typed it.

/** After the line, a paragraph that a fence above would make code. */
const REST = "\n\nThe next paragraph.";

test("taking a strikethrough off keeps its backslash where the ~ would otherwise open a code block: after a second press beside it, or ~~ typed before it", async ({
  page,
}) => {
  // The `~` struck, then the `5` after it, then the `~` again.
  await start(page, `«~»5 min${REST}`);
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe(`~~\\~~~5 min${REST}`);
  await select(page, 6, 7);
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe(`~~\\~~~~~5~~ min${REST}`);
  await select(page, 3, 4);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`\\«~»~~5~~ min${REST}`);
  expect(await fences(page)).toBe(0);
  expect(await page.evaluate(() => window.harness.formats().strikethrough)).toBe(false);
  // One undo step gives the marks back, and the backslash where it was.
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(`~~\\~~~~~5~~ min${REST}`);

  // An empty pair just after the `~`, then the `5`, then the caret back
  // in the pair.
  await start(page, `~¦5 min${REST}`);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`\\~~~¦~~5 min${REST}`);
  await select(page, 6, 7);
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe(`\\~~~~~~~5~~ min${REST}`);
  await select(page, 4, 4);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`\\~¦~~5~~ min${REST}`);
  expect(await fences(page)).toBe(0);

  // `~~` typed at the line's start, before the backslash.
  await start(page, `~«5» min${REST}`);
  await page.keyboard.press(STRIKE);
  expect(await text(page)).toBe(`\\~~~5~~ min${REST}`);
  await select(page, 0, 0);
  await page.keyboard.type("~~");
  expect(await text(page)).toBe(`~~\\~~~5~~ min${REST}`);
  await select(page, 6, 7);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`~~\\~«5» min${REST}`);
  expect(await fences(page)).toBe(0);
  expect(await page.evaluate(() => window.harness.formats().strikethrough)).toBe(false);
});

test("taking a strikethrough off still takes its backslash off where no run of three ~ is left at the line's start", async ({
  page,
}) => {
  // The same press again, while the marks are remembered.
  await start(page, `~«5» min${REST}`);
  await page.keyboard.press(STRIKE);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`~«5» min${REST}`);
  // One `~` typed before the backslash leaves two at the line's start.
  await start(page, `~«5» min${REST}`);
  await page.keyboard.press(STRIKE);
  await select(page, 0, 0);
  await page.keyboard.type("~");
  await select(page, 5, 6);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`~~«5» min${REST}`);
  expect(await fences(page)).toBe(0);
  // A space typed between the line's start and the backslash.
  await start(page, `~«5» min${REST}`);
  await page.keyboard.press(STRIKE);
  await select(page, 0, 0);
  await page.keyboard.type("~~ ");
  await select(page, 7, 8);
  await page.keyboard.press(STRIKE);
  expect(await shown(page)).toBe(`~~ ~«5» min${REST}`);
  expect(await fences(page)).toBe(0);
});
