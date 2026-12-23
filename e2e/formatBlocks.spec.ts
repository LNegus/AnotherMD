import { expect, test } from "@playwright/test";
import {
  doc,
  expectEach,
  format,
  formatsAt,
  on,
  openHarness,
  shown,
  start,
  steps,
} from "./format.ts";

// The formatting commands that act on whole lines (src/editor/format.ts and
// formatBlocks.ts): headings and normal text, the three kinds of list, and
// quote, through Editor.format() and Editor.formats().
// e2e/formatInline.spec.ts has the inline formats, and Code's fence.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("a heading's level goes on the caret's line, replaces the level it had, and comes off when pressed again", async ({
  page,
}) => {
  const levels = ["heading1", "heading2", "heading3", "heading4", "heading5", "heading6"] as const;
  for (const [i, action] of levels.entries()) {
    const hashes = "#".repeat(i + 1);
    await expectEach(page, action, [
      ["Ti¦tle", `${hashes} Ti¦tle`, "back"],
      // An empty line: the caret ends after the marker.
      ["¦", `${hashes} ¦`, "back"],
    ]);
    expect((await formatsAt(page, `${hashes} Ti¦tle`)).heading).toBe(i + 1);
  }
  expect((await formatsAt(page, "Ti¦tle")).heading).toBe(0);
  await expectEach(page, "heading3", [
    // Another level is replaced, and only its `#`s change.
    ["# Ti¦tle", "### Ti¦tle", "Ti¦tle"],
    ["###### Ti¦tle", "### Ti¦tle"],
    ["#   Ti¦tle", "###   Ti¦tle"],
    // A selection: every line with text, and not the blank ones.
    [doc("«one", "", "two", "three»"), doc("### «one", "", "### two", "### three»"), "back"],
    // Some of them that level already: the rest follow, and then all of
    // them come off.
    [doc("«### one", "## two", "three»"), doc("«### one", "### two", "### three»"), doc("«one", "two", "three»")],
    // Its closing `#`s go with it.
    ["### Ti¦tle ###", "Ti¦tle"],
  ]);
  // Normal text takes any level off, and does nothing to a line without.
  await expectEach(page, "paragraph", [
    ["## Ti¦tle", "Ti¦tle"],
    ["## Ti¦tle ##", "Ti¦tle"],
    [doc("«# one", "two", "### three»"), doc("«one", "two", "three»")],
    ["pla¦in", "pla¦in"],
    ["##¦", "¦"],
  ]);
});

test("a setext heading becomes an ATX one, and its underline goes", async ({ page }) => {
  await expectEach(page, "heading2", [
    // Level 1, by the caret on its text or on its underline.
    [doc("Ti¦tle", "=====", "", "text"), doc("## Ti¦tle", "", "text")],
    [doc("Title", "==¦===", "", "text"), doc("## Title¦", "", "text")],
    // Level 2 already: normal text.
    [doc("Ti¦tle", "-----", "", "text"), doc("Ti¦tle", "", "text")],
    // In a quote.
    [doc("> Ti¦tle", "> ===", "", "text"), doc("> ## Ti¦tle", "", "text")],
  ]);
  await expectEach(page, "paragraph", [
    [doc("Ti¦tle", "=====", "", "text"), doc("Ti¦tle", "", "text")],
  ]);
  expect((await formatsAt(page, doc("Ti¦tle", "=====")))).toMatchObject({ heading: 1 });
  expect((await formatsAt(page, doc("Ti¦tle", "-----")))).toMatchObject({ heading: 2 });
});

test("in a list item or a quote, a heading's #s go after their markers", async ({ page }) => {
  await expectEach(page, "heading2", [
    ["- an it¦em", "- ## an it¦em", "back"],
    ["1. an it¦em", "1. ## an it¦em", "back"],
    ["  - a nested it¦em", "  - ## a nested it¦em", "back"],
    ["> a qu¦ote", "> ## a qu¦ote", "back"],
    ["> - bo¦th", "> - ## bo¦th", "back"],
    // GFM has no heading after a task's box: before it.
    ["- [ ] a ta¦sk", "- ## [ ] a ta¦sk", "back"],
    // An empty item.
    ["- ¦", "- ## ¦", "back"],
    // An indented line keeps its indentation.
    ["   inden¦ted", "   ## inden¦ted", "back"],
  ]);
  expect(await formatsAt(page, "> - ## bo¦th")).toMatchObject({
    heading: 2,
    list: "bullet",
    quote: true,
  });
});

test("a list's marker goes on every line with text, replaces another kind's, and comes off when every line has it", async ({
  page,
}) => {
  await expectEach(page, "bulletList", [
    ["an it¦em", "- an it¦em", "back"],
    ["¦", "- ¦", "back"],
    [doc("«one", "two", "", "three»"), doc("- «one", "- two", "", "- three»"), "back"],
    // Another kind's marker is replaced; `*` and `+` are bullets already.
    ["1. o¦ne", "- o¦ne", "o¦ne"],
    ["- [x] o¦ne", "- o¦ne"],
    ["* o¦ne", "o¦ne"],
    [doc("«* one", "two»"), doc("«* one", "- two»")],
    // The text and its indentation stay.
    ["  - nes¦ted", "  nes¦ted", "  - nes¦ted"],
    [doc("- parent", "  «child", "  other»"), doc("- parent", "  - «child", "  - other»"), "back"],
    // In a quote, after its `>`.
    ["> qu¦ote", "> - qu¦ote", "back"],
    // A heading keeps its `#`s, after the marker.
    ["## Ti¦tle", "- ## Ti¦tle", "back"],
  ]);
  await expectEach(page, "numberedList", [
    ["an it¦em", "1. an it¦em", "back"],
    ["¦", "1. ¦", "back"],
    // In order from 1, at each depth of indentation, past a blank line.
    [
      doc("«one", "two", "  sub", "  sub", "three", "", "four»"),
      doc("1. «one", "2. two", "  1. sub", "  2. sub", "3. three", "", "4. four»"),
      "back",
    ],
    ["- o¦ne", "1. o¦ne", "o¦ne"],
    ["- [ ] o¦ne", "1. o¦ne"],
    // Numbered already, in any order: off.
    [doc("«3. one", "3. two»"), doc("«one", "two»")],
    // Some numbered: all of them, in order; `)` stays `)`.
    [doc("«7) one", "two»"), doc("«1) one", "2. two»")],
    ["> qu¦ote", "> 1. qu¦ote", "back"],
  ]);
  await expectEach(page, "taskList", [
    ["an it¦em", "- [ ] an it¦em", "back"],
    ["¦", "- [ ] ¦", "back"],
    [doc("«one", "two»"), doc("- [ ] «one", "- [ ] two»"), "back"],
    // A bullet gets a box, and a number becomes one.
    ["- o¦ne", "- [ ] o¦ne", "o¦ne"],
    ["2. o¦ne", "- [ ] o¦ne"],
    // A done task is a task: off, with its box.
    ["- [x] o¦ne", "o¦ne"],
    [doc("«- [x] one", "- two»"), doc("«- [x] one", "- [ ] two»")],
    ["> qu¦ote", "> - [ ] qu¦ote", "back"],
  ]);
  expect((await formatsAt(page, "- o¦ne")).list).toBe("bullet");
  expect((await formatsAt(page, "12. o¦ne")).list).toBe("numbered");
  expect((await formatsAt(page, "- [x] o¦ne")).list).toBe("task");
  expect((await formatsAt(page, "o¦ne")).list).toBe(null);
  // A thematic break and a setext heading's underline are no list items.
  expect((await formatsAt(page, "- - -¦")).list).toBe(null);
  await expectEach(page, "bulletList", [
    [doc("«Title", "=====»"), doc("- «Title", "=====»"), "back"],
    ["---¦", "---¦"],
  ]);
});

test("quote goes on every line, the blank ones between too, and one level comes off when every line has it", async ({
  page,
}) => {
  await expectEach(page, "quote", [
    ["a li¦ne", "> a li¦ne", "back"],
    ["¦", "> ¦", "back"],
    // One quote: the blank line between is quoted too, but not those at
    // the ends.
    [doc("«one", "", "two»"), doc("> «one", ">", "> two»"), "back"],
    [doc("«", "one", "two", "»", "after"), doc("«", "> one", "> two", "»", "after"), "back"],
    // Some quoted already: the rest follow.
    [doc("«> one", "two»"), doc("«> one", "> two»"), doc("«one", "two»")],
    // One level at a time.
    ["> > dee¦p", "> dee¦p", "dee¦p"],
    // A list item and a heading are quoted whole.
    ["- an it¦em", "> - an it¦em", "back"],
    ["## Ti¦tle", "> ## Ti¦tle", "back"],
    // A setext heading with its underline.
    [doc("Ti¦tle", "====="), doc("> Ti¦tle", "> ====="), "back"],
  ]);
  expect((await formatsAt(page, "> a li¦ne")).quote).toBe(true);
  expect((await formatsAt(page, "a li¦ne")).quote).toBe(false);
});

test("in a fenced or an indented code block, an HTML block and a table's rows, headings, lists and quote do nothing", async ({
  page,
}) => {
  const actions = [
    ...(["heading1", "heading4", "paragraph", "bulletList"] as const),
    ...(["numberedList", "taskList", "quote"] as const),
  ];
  const places = [
    doc("```", "co¦de", "```"),
    doc("```", "«one", "two»", "```"),
    doc("| a | b |", "| - | - |", "| c¦ | d |"),
    doc("| a¦ | b |", "| - | - |", "| c | d |"),
    doc("<div>", "ht¦ml", "</div>"),
    // Indented code: a `#` or a number there is the code's, never a
    // marker to change or take off.
    doc("para", "", "    # install¦ deps"),
    doc("para", "", "    2. st¦ep"),
    doc("para", "", "    «# one", "    2. two»"),
    // An empty line that a marker would make a row of the table above,
    // or a line of the HTML block.
    doc("| a | b |", "| - | - |", "¦"),
    doc("<div>", "¦"),
  ];
  for (const at of places)
    for (const action of actions)
      expect(await on(page, action, at), `${action} on ${JSON.stringify(at)}`).toBe(at);
  const row = await formatsAt(page, doc("| a | b |", "| - | - |", "| c¦ | d |"));
  expect([...row.disabled].sort()).toEqual(
    [
      ...["heading1", "heading2", "heading3", "heading4", "heading5", "heading6"],
      ...["paragraph", "bulletList", "numberedList", "taskList", "quote"],
    ].sort(),
  );
  expect((await formatsAt(page, doc("<div>", "ht¦ml", "</div>"))).disabled).toHaveLength(16);
  // A selection over text and a code block: the text's lines only.
  await expectEach(page, "quote", [
    [
      doc("«one", "```", "code", "```", "two»"),
      doc("> «one", "```", "code", "```", "> two»"),
      "back",
    ],
  ]);
  await expectEach(page, "bulletList", [
    [
      doc("«one", "", "| a |", "| - |", "", "two»"),
      doc("- «one", "", "| a |", "| - |", "", "- two»"),
      "back",
    ],
  ]);
  // A line four spaces in under a paragraph is the paragraph's, and gets
  // the heading too. Once the line above is a heading it is code; the next
  // press still finds the `#` it put there, and takes it off.
  await expectEach(page, "heading1", [
    [doc("«para", "    more»"), doc("# «para", "    # more»"), "back"],
  ]);
});

test("in a CRLF document only the markers change, and each action is one undo step", async ({
  page,
}) => {
  const text = doc("one", "", "two", "three", "");
  for (const [action, after] of [
    ["heading2", doc("## one", "", "## two", "## three", "")],
    ["numberedList", doc("1. one", "", "2. two", "3. three", "")],
    ["quote", doc("> one", ">", "> two", "> three", "")],
  ] as const) {
    await start(page, doc("«one", "", "two", "three»", ""), true);
    await format(page, action);
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
      after.replaceAll("\n", "\r\n"),
    );
    expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
    await format(page, action);
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
      text.replaceAll("\n", "\r\n"),
    );
    expect(await steps(page)).toEqual({ undo: 2, redo: 0 });
    // Undo, twice, and redo.
    await page.keyboard.press("Control+z");
    expect((await shown(page)).replace(/[«»¦]/g, "")).toBe(after);
    await page.keyboard.press("Control+z");
    expect(await shown(page)).toBe(doc("«one", "", "two", "three»", ""));
    await page.keyboard.press("Control+Shift+Z");
    expect((await shown(page)).replace(/[«»¦]/g, "")).toBe(after);
    expect(await steps(page)).toEqual({ undo: 1, redo: 1 });
  }
  // A setext heading's underline, with its line break.
  await start(page, doc("Ti¦tle", "=====", "", "text", ""), true);
  await format(page, "heading1");
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
    "Title\r\n\r\ntext\r\n",
  );
});

test("live preview draws the result once the caret leaves the line", async ({ page }) => {
  await start(page, doc("a wo¦rd here", "", "other"));
  await format(page, "bold");
  await page.evaluate(() => window.harness.rendered());
  // On the caret's line the marks show.
  const first = page.locator(".cm-line").first();
  await expect(first).toHaveText("a **word** here");
  await page.keyboard.press("Control+End");
  await page.evaluate(() => window.harness.rendered());
  await expect(first).toHaveText("a word here");
  // Bold, by the highlighting.
  const weight = await first.evaluate((line) => {
    const word = [...line.querySelectorAll("span")].find((el) => el.textContent === "word");
    return word ? Number(getComputedStyle(word).fontWeight) : 0;
  });
  expect(weight).toBeGreaterThanOrEqual(600);
});
