import { expect, test } from "@playwright/test";
import {
  doc,
  expectEach,
  format,
  formats,
  formatsAt,
  on,
  openHarness,
  shown,
  start,
  steps,
} from "./format.ts";

// The inline formatting commands (src/editor/format.ts and
// formatInline.ts): bold, italic, strikethrough, code and link, through
// Editor.format() and Editor.formats(). e2e/formatBlocks.spec.ts has the
// headings, lists and quote, e2e/formatKeys.spec.ts the keys, and
// e2e/formatRoundTrip.spec.ts every action over the bench corpus.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const MARKS = [
  ["bold", "**"],
  ["italic", "*"],
  ["strikethrough", "~~"],
  ["code", "`"],
] as const;

test("a selection gets the marks around it, and the same action again takes them off", async ({
  page,
}) => {
  for (const [action, m] of MARKS) {
    await expectEach(page, action, [
      ["a «word» b", `a ${m}«word»${m} b`, "back"],
      // The whole of a paragraph, and of a document.
      ["«one two»", `${m}«one two»${m}`, "back"],
    ]);
    // formats() says so while it is on, and not once it is off.
    await start(page, "a «word» b");
    expect((await formats(page))[action]).toBe(false);
    await format(page, action);
    expect((await formats(page))[action]).toBe(true);
    await format(page, action);
    expect((await formats(page))[action]).toBe(false);
  }
});

test("with nothing selected, a format acts on the word the caret is in, and elsewhere puts in an empty pair that the next press takes out", async ({
  page,
}) => {
  for (const [action, m] of MARKS) {
    await expectEach(page, action, [
      // The caret stays where it was in the word.
      ["a wo¦rd b", `a ${m}wo¦rd${m} b`, "back"],
      // Between words, and at a word's start and end: a pair.
      ["a ¦ b", `a ${m}¦${m} b`, "back"],
      ["a ¦word", `a ${m}¦${m}word`, "back"],
      ["word¦ b", `word${m}¦${m} b`, "back"],
      // In an empty cell.
      [doc("|  ¦ | x |", "|--|--|"), doc(`|  ${m}¦${m} | x |`, "|--|--|"), "back"],
    ]);
    // In an empty list item and an empty quote; but see `~~` below.
    if (action !== "strikethrough")
      await expectEach(page, action, [
        ["- ¦", `- ${m}¦${m}`, "back"],
        ["> ¦", `> ${m}¦${m}`, "back"],
        ["- [ ] ¦", `- [ ] ${m}¦${m}`, "back"],
      ]);
    // In the pair a press put in, the format is on: the next press takes
    // it out. A pair typed by hand is no format, to Markdown or here.
    await start(page, "a ¦ b");
    await format(page, action);
    expect((await formats(page))[action]).toBe(true);
    await start(page, `a ${m}¦${m} b`);
    expect((await formats(page))[action]).toBe(false);
  }
  // On an empty line. `****` there is a thematic break to Markdown, and
  // the next press still takes it out.
  await expectEach(page, "bold", [["¦", "**¦**", "back"]]);
  await expectEach(page, "italic", [["¦", "*¦*", "back"]]);
  await expectEach(page, "code", [["¦", "`¦`", "back"]]);
  // `~~~~` at a line's start would open a fenced code block and turn the
  // rest of the document into code: no pair there.
  await expectEach(page, "strikethrough", [
    [doc("¦", "", "text"), doc("¦", "", "text")],
    ["- ¦", "- ¦"],
    ["> ¦text", "> ¦text"],
    ["a ¦", "a ~~¦~~", "back"],
  ]);
});

test("a caret in text that has the format takes it off that span, and only that format's marks go", async ({
  page,
}) => {
  await expectEach(page, "bold", [
    ["a **bo¦ld** b", "a bo¦ld b"],
    // In the marks themselves.
    ["a *¦*bold** b", "a ¦bold b"],
    // Just outside the span is outside it: a pair.
    ["a **bold**¦", "a **bold****¦**", "back"],
    // Bold and italic: bold goes, italic stays.
    ["***«x»***", "*«x»*", "***«x»***"],
    ["***wo¦rd***", "*wo¦rd*"],
    // `__`, which the commands never write, comes off too; and goes on
    // again as `**`.
    ["__«x»__", "«x»", "**«x»**"],
    ["a __wo¦rd__ b", "a wo¦rd b"],
  ]);
  await expectEach(page, "italic", [
    ["a *ita¦lic* b", "a ita¦lic b"],
    ["***«x»***", "**«x»**", "***«x»***"],
    ["_«x»_", "«x»", "*«x»*"],
    ["a _wo¦rd_ b", "a wo¦rd b"],
    // Italic inside bold, and bold's `**` isn't italic's mark.
    ["**«x»**", "***«x»***", "back"],
    ["**a «b» c**", "**a *«b»* c**", "back"],
  ]);
  await expectEach(page, "strikethrough", [
    ["a ~~go¦ne~~ b", "a go¦ne b"],
    ["**~~«x»~~**", "**«x»**", "**~~«x»~~**"],
  ]);
  await expectEach(page, "code", [
    ["a `co¦de` b", "a co¦de b"],
    ["a «`code`» b", "a «code» b", "a `«code»` b"],
  ]);
  // A selection inside a span is all in the format: the span's marks go.
  await expectEach(page, "bold", [["**a «b» c**", "a «b» c"]]);
  expect(await formatsAt(page, "**a «b» c**")).toMatchObject({ bold: true, italic: false });
  expect(await formatsAt(page, "***wo¦rd***")).toMatchObject({ bold: true, italic: true });
});

test("the spaces at a selection's ends stay outside the marks", async ({ page }) => {
  await expectEach(page, "bold", [
    ["«word »x", "**«word»** x", "«word» x"],
    ["a« word »b", "a **«word»** b", "a «word» b"],
    // Nothing but spaces is nothing to format.
    ["a«  »b", "a«  »b"],
  ]);
  await expectEach(page, "italic", [["«  two words  »", "  *«two words»*  "]]);
  await expectEach(page, "strikethrough", [["x« y »z", "x ~~«y»~~ z"]]);
  await expectEach(page, "code", [["x« y »z", "x `«y»` z"]]);
});

test("a selection over part of a span gets the format once, never inside itself, and takes in what it would cut in two", async ({
  page,
}) => {
  await expectEach(page, "bold", [
    ["«**a**b»", "**«ab»**"],
    ["**a«b**c»", "**«abc»**"],
    ["«a **b** c»", "**«a b c»**", "«a b c»"],
    // A span it touches joins it.
    ["**a**«b»", "**a«b»**"],
    // Whole spans and the spaces between them are all bold: off.
    ["«**a** **b**»", "«a b»"],
    // Half of an emphasis: the whole of it, since marks that cross
    // don't nest.
    ["*a «b* c»", "**«*a b* c»**", "«*a b* c»"],
    // A link's address, an escape and a code span are taken whole.
    ["[te«xt](url) and» more", "**«[text](url) and»** more", "«[text](url) and» more"],
    ["a\\«* b» c", "a**«\\* b»** c", "a«\\* b» c"],
    ["x «a `b» c` y", "x **«a `b c`»** y", "x «a `b c`» y"],
  ]);
  // A mark never goes straight after a backslash, which would escape it.
  await expectEach(page, "bold", [
    ["a \\«macro» b", "a **«\\macro»** b", "a «\\macro» b"],
  ]);
  await expectEach(page, "italic", [["a \\ma¦cro b", "a *\\ma¦cro* b"]]);
  // Bold where CommonMark reads none (the `**` before `(` can't open):
  // the second press still takes the marks off.
  await expectEach(page, "bold", [["a«(b)»c", "a**«(b)»**c", "back"]]);
  await expectEach(page, "strikethrough", [["right«. Each» x", "right~~«. Each»~~ x", "back"]]);
});

test("a selection across blocks is formatted block by block: marks never span a blank line or a cell's pipe", async ({
  page,
}) => {
  await expectEach(page, "bold", [
    // Paragraphs.
    [doc("«one", "", "two»"), doc("**«one**", "", "**two»**"), "back"],
    // A heading, a list's items and a quote.
    [
      doc("# «Title", "", "- item", "- [ ] task", "", "> quote»"),
      doc("# **«Title**", "", "- **item**", "- [ ] **task**", "", "> **quote»**"),
      "back",
    ],
    // A table's cells; the delimiter row is left alone.
    [
      doc("| «a | b |", "| - | - |", "| c | d» |"),
      doc("| **«a** | **b** |", "| - | - |", "| **c** | **d»** |"),
      "back",
    ],
    // Part of it bold already: the rest joins it, and then all of it
    // comes off.
    [
      doc("«**one**", "", "two»"),
      doc("«**one**", "", "**two»**"),
      doc("«one", "", "two»"),
    ],
    // A code block between two paragraphs is left as it is.
    [
      doc("«one", "", "```", "code", "```", "", "two»"),
      doc("**«one**", "", "```", "code", "```", "", "**two»**"),
      "back",
    ],
  ]);
  // The lines of one paragraph are one piece, in a quote too.
  await expectEach(page, "italic", [
    [doc("«one", "two»"), doc("*«one", "two»*"), "back"],
    [doc("> «one", "> two» x"), doc("> *«one", "> two»* x"), "back"],
  ]);
  // In a list item and in a quote, by the caret.
  await expectEach(page, "strikethrough", [
    ["- an it¦em", "- an ~~it¦em~~", "back"],
    ["> a qu¦ote", "> a ~~qu¦ote~~", "back"],
    ["1. «one» two", "1. ~~«one»~~ two", "back"],
  ]);
});

test("in code, bold, italic, strikethrough and link do nothing, and formats() says they can't apply", async ({
  page,
}) => {
  const others = ["bold", "italic", "strikethrough", "link"] as const;
  const blocks = [
    ...["heading1", "heading2", "heading3", "heading4", "heading5", "heading6"],
    ...["paragraph", "bulletList", "numberedList", "taskList", "quote"],
  ];
  const places = [
    // A code span: by a caret, a word, and a selection.
    "a `co¦de` b",
    "a `some «code» here` b",
    // A fenced code block and an indented one.
    doc("```js", "co¦de", "```"),
    doc("```", "«some code»", "```"),
    doc("text", "", "    inden¦ted code"),
  ];
  for (const at of places)
    for (const action of others)
      expect(await on(page, action, at), `${action} on ${JSON.stringify(at)}`).toBe(at);

  // A code span: the inline formats but code.
  let read = await formatsAt(page, "a `co¦de` b");
  expect(read.code).toBe(true);
  expect([...read.disabled].sort()).toEqual([...others].sort());
  // A fenced code block: everything but code.
  read = await formatsAt(page, doc("```js", "co¦de", "```"));
  expect(read.code).toBe(true);
  expect([...read.disabled].sort()).toEqual([...others, ...blocks].sort());
  // An indented one: everything. Code has no mark to take off there, and
  // its lines are code, which the block formats leave alone.
  read = await formatsAt(page, doc("text", "", "    inden¦ted code"));
  expect(read.code).toBe(true);
  expect([...read.disabled].sort()).toEqual([...others, ...blocks, "code"].sort());
  // Outside code, nothing is disabled.
  expect((await formatsAt(page, "a wo¦rd b")).disabled).toEqual([]);

  // Around a whole code span is not in it.
  await expectEach(page, "bold", [["a «`code`» b", "a **«`code`»** b", "back"]]);
});

test("code: more backticks than the text has, a space inside where a backtick is at an end, and a fence around lines", async ({
  page,
}) => {
  await expectEach(page, "code", [
    ["x «a`b» y", "x ``«a`b»`` y", "back"],
    ["x «a``b`c» y", "x ```«a``b`c»``` y", "back"],
    ["x «`a» y", "x `` «`a» `` y", "back"],
    ["x «a`» y", "x `` «a`» `` y", "back"],
    // Over part of a code span: once, never inside itself.
    ["«`a`b»", "`«ab»`"],
    // A selection across lines: the whole lines, fenced.
    [doc("x «one", "two» y"), doc("```", "x «one", "two» y", "```"), "back"],
    [doc("«one", "", "two»"), doc("```", "«one", "", "two»", "```"), "back"],
    // With more backticks than any run inside.
    [
      doc("«a ``` b", "c»"),
      doc("````", "«a ``` b", "c»", "````"),
      "back",
    ],
    // In a quote and in a list item, the fence is in it too.
    [doc("> «one", "> two»"), doc("> ```", "> «one", "> two»", "> ```"), "back"],
    [
      doc("- a", "", "  «one", "  two»"),
      doc("- a", "", "  ```", "  «one", "  two»", "  ```"),
      "back",
    ],
    // In a fenced code block, by a caret or a selection, the fences go
    // and the text stays.
    [doc("before", "```js", "co¦de", "more", "```", "after"), doc("before", "co¦de", "more", "after")],
    [doc("~~~", "«one", "two»", "~~~"), doc("«one", "two»")],
    // An indented code block has no mark to take off.
    [doc("text", "", "    inden¦ted"), doc("text", "", "    inden¦ted")],
  ]);
  expect(await formatsAt(page, doc("```", "x «one", "two» y", "```"))).toMatchObject({
    code: true,
  });
});

test("link: the selection becomes the text, an address the address, and in a link the text stays", async ({
  page,
}) => {
  await expectEach(page, "link", [
    // The caret is where the address goes.
    ["a «some text» b", "a [some text](¦) b", "a some text¦ b"],
    // The word at the caret; elsewhere an empty link, which the next
    // press takes out.
    ["a wo¦rd b", "a [word](¦) b", "a word¦ b"],
    ["a ¦ b", "a [¦]() b", "back"],
    ["¦", "[¦]()", "back"],
    // An address: the caret is in the text. A link with no text gives
    // its address back.
    ["see «https://example.com/a?b=c» x", "see [¦](https://example.com/a?b=c) x", "see https://example.com/a?b=c¦ x"],
    ["«http://a.b»", "[¦](http://a.b)"],
    ["«mailto:me@example.com»", "[¦](mailto:me@example.com)"],
    // By the caret, in or at the end of one.
    ["see http://a.b/c¦ x", "see [¦](http://a.b/c) x"],
    ["see <http://a¦.b> x", "see [¦](http://a.b) x"],
    // Parentheses that don't pair up.
    ["«http://a.b/c)»", "[¦](<http://a.b/c)>)", "http://a.b/c)¦"],
    // In a link, inline or a reference: the text stays, and a
    // reference's definition too.
    ["a [te¦xt](http://a.b \"title\") b", "a te¦xt b"],
    ["a [«text»](url) b", "a «text» b"],
    [doc("a [te¦xt][ref] b", "", "[ref]: /url"), doc("a te¦xt b", "", "[ref]: /url")],
    [doc("a [te¦xt][] b", "", "[text]: /url"), doc("a te¦xt b", "", "[text]: /url")],
    // A selection that reaches into one takes that link off.
    ["«a [text](url)» b", "«a text» b"],
    // An image is no link: it becomes a link's text.
    ["![a¦lt](src.png)", "[![alt](src.png)](¦)"],
    // Across two blocks, a link is nothing.
    [doc("«one", "", "two»"), doc("«one", "", "two»")],
    // Text with a bracket that doesn't pair up, or right after `]` or
    // `!`, would be no link.
    ["«a]b»", "«a]b»"],
    ["[x]«y»", "[x]«y»"],
    ["wow!«y»", "wow!«y»"],
  ]);
  expect(await formatsAt(page, "a [te¦xt](url) b")).toMatchObject({ link: true });
  expect(await formatsAt(page, "a [text](¦) b")).toMatchObject({ link: true });
  expect(await formatsAt(page, "a te¦xt b")).toMatchObject({ link: false });
  // Bare brackets are no link.
  expect(await formatsAt(page, "array[¦0]")).toMatchObject({ link: false });
});

test("several selections are formatted together, as one edit", async ({ page }) => {
  // The editor keeps one selection range, so this runs the command on a
  // state that allows several (e2e/harness.ts, formatOn).
  const at = (text: string) => {
    const ranges: { anchor: number; head: number }[] = [];
    let plain = "";
    let open = 0;
    for (const ch of text) {
      if (ch === "¦") ranges.push({ anchor: plain.length, head: plain.length });
      else if (ch === "«") open = plain.length;
      else if (ch === "»") ranges.push({ anchor: open, head: plain.length });
      else plain += ch;
    }
    return { plain, ranges };
  };
  const press = async (action: Parameters<typeof format>[1], text: string) => {
    const { plain, ranges } = at(text);
    const result = await page.evaluate(
      ({ plain, ranges, action }) => window.harness.formatOn(plain, ranges, action),
      { plain, ranges, action },
    );
    if (!result) return null;
    let out = result.text;
    const marks: [number, string][] = [];
    for (const { anchor, head } of result.ranges) {
      if (anchor === head) marks.push([anchor, "¦"]);
      else marks.push([Math.min(anchor, head), "«"], [Math.max(anchor, head), "»"]);
    }
    marks.sort((a, b) => b[0] - a[0] || (a[1] === "«" ? -1 : 1));
    for (const [pos, mark] of marks) out = out.slice(0, pos) + mark + out.slice(pos);
    return out;
  };
  expect(await press("bold", "«one» two «three»")).toBe("**«one»** two **«three»**");
  expect(await press("bold", "**«one»** two **«three»**")).toBe("«one» two «three»");
  // Some of them bold already: the others join them.
  expect(await press("bold", "**«one»** two «three»")).toBe("**«one»** two **«three»**");
  // A caret in a word, a selection, and a caret between words.
  expect(await press("italic", "o¦ne «two» ¦ four")).toBe("*o¦ne* *«two»* *¦* four");
  // Two carets in one word are one piece.
  expect(await press("bold", "wo¦r¦d")).toBe("**wo¦r¦d**");
  expect(await press("bold", "**wo¦r¦d**")).toBe("wo¦r¦d");
  expect(await press("code", "«one» two «three»")).toBe("`«one»` two `«three»`");
  expect(await press("link", "«one» two «three»")).toBe("[one](¦) two [three](¦)");
  expect(await press("heading2", doc("o¦ne", "two", "th¦ree"))).toBe(
    doc("## o¦ne", "two", "## th¦ree"),
  );
  expect(await press("bulletList", doc("o¦ne", "two", "th¦ree"))).toBe(
    doc("- o¦ne", "two", "- th¦ree"),
  );
  expect(await press("quote", doc("o¦ne", "two", "th¦ree"))).toBe(
    doc("> o¦ne", "two", "> th¦ree"),
  );
});

test("in a CRLF document only the marks change, and every line ending stays CRLF", async ({
  page,
}) => {
  const text = doc("one two", "", "three", "four", "");
  for (const [action, at, after] of [
    ["bold", doc("one «two", "", "three»", "four", ""), doc("one **two**", "", "**three**", "four", "")],
    ["code", doc("one two", "", "«three", "four»", ""), doc("one two", "", "```", "three", "four", "```", "")],
    ["link", doc("one «two»", "", "three", "four", ""), doc("one [two]()", "", "three", "four", "")],
  ] as const) {
    await start(page, at, true);
    await format(page, action);
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
      after.replaceAll("\n", "\r\n"),
    );
    // And off again: the file's own bytes.
    if (action === "link") continue;
    await format(page, action);
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(
      text.replaceAll("\n", "\r\n"),
    );
  }
});

test("each action is one undo step, never joined to the typing around it, and redo brings it back", async ({
  page,
}) => {
  await start(page, "a word¦");
  await page.keyboard.type(" typed");
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 });
  // Straight after typing, and straight before more of it.
  await page.keyboard.press("Shift+Control+ArrowLeft");
  expect(await format(page, "bold")).toBe("a word **«typed»**");
  expect(await steps(page)).toEqual({ undo: 2, redo: 0 });
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  expect(await steps(page)).toEqual({ undo: 3, redo: 0 });
  expect(await shown(page)).toBe("a word **typed** more¦");

  await page.keyboard.press("Control+z");
  expect(await shown(page)).toBe("a word **typed**¦");
  // The step itself: the marks go, and the selection is as it was.
  await page.keyboard.press("Control+z");
  expect(await shown(page)).toBe("a word «typed»");
  await page.keyboard.press("Control+y");
  expect((await shown(page)).replace(/[«»¦]/g, "")).toBe("a word **typed**");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await shown(page)).toBe("a word¦");
  expect(await steps(page)).toEqual({ undo: 0, redo: 3 });

  // Two actions in a row are two steps, and a selection over several
  // blocks is one.
  await start(page, doc("«one", "", "two»"));
  await format(page, "bold");
  await format(page, "italic");
  expect(await steps(page)).toEqual({ undo: 2, redo: 0 });
  await page.keyboard.press("Control+z");
  expect(await shown(page)).toBe(doc("**«one**", "", "**two»**"));
  await page.keyboard.press("Control+z");
  expect(await shown(page)).toBe(doc("«one", "", "two»"));
  // The listeners hear of each as an edit.
  expect(await page.evaluate(() => window.harness.changes())).toBe(4);
});

test("format() says whether the text changed, and does nothing while the document is read-only, in a hidden editor or a destroyed one", async ({
  page,
}) => {
  await start(page, "a «word» b");
  expect(await page.evaluate(() => window.harness.format("bold"))).toBe(true);
  // Nothing to do: in code.
  await start(page, "a `co¦de` b");
  expect(await page.evaluate(() => window.harness.format("bold"))).toBe(false);
  expect(await steps(page)).toEqual({ undo: 0, redo: 0 });

  // Read-only: every action, and formats() says none applies.
  await start(page, "a «word» b");
  await page.evaluate(() => window.harness.setReadOnly(true));
  const all = (await formats(page)).disabled;
  expect(all).toHaveLength(16);
  for (const action of all) {
    expect(
      await page.evaluate((action) => window.harness.format(action), action),
      action,
    ).toBe(false);
    expect(await shown(page)).toBe("a «word» b");
  }
  // The keys too.
  for (const key of ["Control+b", "Control+i", "Control+k", "Control+Shift+X"])
    await page.keyboard.press(key);
  for (const key of ["Control+Alt+1", "Control+Shift+7", "Control+Shift+8"])
    await page.keyboard.press(key);
  expect(await shown(page)).toBe("a «word» b");
  expect(await steps(page)).toEqual({ undo: 0, redo: 0 });
  expect(await page.evaluate(() => window.harness.changes())).toBe(0);
  await page.evaluate(() => window.harness.setReadOnly(false));
  expect(await format(page, "bold")).toBe("a **«word»** b");

  // Hidden, and destroyed.
  const results = await page.evaluate(async () => {
    window.harness.open("one", "a word b");
    const { view } = await window.harness.codeMirrorOf("one");
    view.dispatch({ selection: { anchor: 2, head: 6 } });
    const editor = window.harness.editor("one");
    window.harness.hide("one");
    const hidden = await editor.format("bold");
    const text = view.state.doc.toString();
    // formats() still reads a hidden editor.
    const read = editor.formats();
    window.harness.show("one");
    const shown = await editor.format("bold");
    const after = view.state.doc.toString();
    // An action asked for, and the editor destroyed before it runs.
    const late = editor.format("italic");
    window.harness.close("one");
    return {
      hidden,
      text,
      disabled: read.disabled.length,
      shown,
      after,
      late: await late,
      destroyed: await editor.format("bold"),
      none: editor.formats(),
    };
  });
  expect(results).toMatchObject({
    hidden: false,
    text: "a word b",
    disabled: 0,
    shown: true,
    after: "a **word** b",
    late: false,
    destroyed: false,
  });
  expect(results.none).toMatchObject({ bold: false, heading: 0, list: null, quote: false });
  expect(results.none.disabled).toHaveLength(16);
});

test("text typed in the same task as format() is in the document the action reads", async ({
  page,
}) => {
  // As a key that types and a toolbar button's handler in one task: the
  // action waits for the typed text to be applied, and loses none of it.
  await start(page, "a wor¦");
  const result = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    // Typed text arrives as a DOM change, which CodeMirror reads in a
    // microtask.
    const { node, offset } = view.domAtPos(view.state.selection.main.head);
    (node as Text).insertData(offset, "d");
    const changed = await window.harness.format("bold");
    return { changed, text: view.state.doc.toString() };
  });
  expect(result).toEqual({ changed: true, text: "a **word**" });
});

test("format() beside the editor's other calls: each acts in the order it was asked for", async ({
  page,
}) => {
  // Every call that changes the editor acts a microtask after it is made,
  // in the order made (src/editor/codemirror.ts, afterPendingInput). So
  // what an action finds is what the calls before it left.
  const text = () =>
    page.evaluate(async () => (await window.harness.codeMirror()).view.state.doc.toString());

  // Asked for, then made read-only in the same task: it acts first.
  await start(page, "a «word» b");
  let result = await page.evaluate(async () => {
    const formatted = window.harness.format("bold");
    const locked = window.harness.setReadOnly(true);
    await locked;
    return formatted;
  });
  expect(result).toBe(true);
  expect(await text()).toBe("a **word** b");
  // Made read-only, then asked for: nothing changes, then or once it is
  // unlocked. The action isn't kept for later.
  result = await page.evaluate(async () => {
    const formatted = window.harness.format("bold");
    await window.harness.setReadOnly(false);
    return formatted;
  });
  expect(result).toBe(false);
  expect(await text()).toBe("a **word** b");
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 });

  // Asked for, then the document reloaded, then asked for again: the
  // first is a step of the old text's, the reload another, and the second
  // acts on the new text.
  const order = await page.evaluate(async () => {
    window.harness.open("doc", "one two");
    const editor = window.harness.editor("doc");
    const { view } = await window.harness.codeMirrorOf("doc");
    view.dispatch({ selection: { anchor: 5 } });
    const first = editor.format("bold");
    const reloaded = editor.reload("three four five");
    const second = editor.format("italic");
    const results = [await first, await reloaded, await second];
    const after = view.state.doc.toString();
    const { undoDepth } = await window.harness.codeMirrorOf("doc");
    const depth = undoDepth(view.state);
    // Asked for, and the tab switched away before it acts: nothing.
    const hiddenFirst = editor.format("strikethrough");
    window.harness.hide("doc");
    const late = await hiddenFirst;
    const hidden = view.state.doc.toString();
    window.harness.close("doc");
    return { results, after, depth, late, hidden };
  });
  expect(order.results).toEqual([true, true, true]);
  // Bold went on `two`; the reload replaced all of the text, which
  // leaves the caret at its start (Editor.reload); and italic, with the
  // caret before a word, put its empty pair there.
  expect(order.after).toBe("**three four five");
  expect(order.depth).toBe(3);
  expect(order.late).toBe(false);
  expect(order.hidden).toBe(order.after);
});
