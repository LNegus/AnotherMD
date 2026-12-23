import { expect, type Page, test } from "@playwright/test";

// Editor.reload() (src/editor/index.ts, and "Reloading" in
// src/editor/codemirror.ts): the document becomes its file's text as
// another program left it, as one step in the undo history, with the
// history before it kept. Through the editor harness (e2e/harness.ts), with
// documents mounted as tabs (`open`), so a hidden one can be reloaded too.
// What the App does with it is e2e/outside*.spec.ts's.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const open = (page: Page, markdown: string, name = "doc") =>
  page.evaluate(({ name, markdown }) => window.harness.open(name, markdown), {
    name,
    markdown,
  });

const reload = (page: Page, markdown: string, name = "doc") =>
  page.evaluate(
    ({ name, markdown }) => window.harness.editor(name).reload(markdown),
    { name, markdown },
  );

const getMarkdown = (page: Page, name = "doc") =>
  page.evaluate((name) => window.harness.editor(name).getMarkdown(), name);

const events = (page: Page, name = "doc") =>
  page.evaluate((name) => window.harness.events(name), name);

/** The document's lines, selection and history, as CodeMirror has them. */
const snapshot = (page: Page, name = "doc") =>
  page.evaluate(async (name) => {
    const { view, undoDepth, redoDepth } =
      await window.harness.codeMirrorOf(name);
    const { main } = view.state.selection;
    return {
      doc: view.state.doc.toString(),
      anchor: main.anchor,
      head: main.head,
      undo: undoDepth(view.state),
      redo: redoDepth(view.state),
    };
  }, name);

const lines = (page: Page) => page.locator('[data-doc="doc"] .cm-line');

/** Click into line `n`, counting from 0, and go to its end. */
async function endOfLine(page: Page, n: number) {
  await lines(page).nth(n).click();
  await page.keyboard.press("End");
}

const undo = (page: Page) => page.keyboard.press("Control+z");
const redo = (page: Page) => page.keyboard.press("Control+y");

test("a reload makes the document the given text exactly, unmodified, as one undo step, and calls no onChange listener", async ({
  page,
}) => {
  await open(page, "one\ntwo\nthree\n");
  expect(await reload(page, "one\nTWO and more\nthree\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("one\nTWO and more\nthree\n");
  // Unmodified before and after: no listener heard anything.
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  expect(await snapshot(page)).toMatchObject({ undo: 1, redo: 0 });
  // Undo brings back the text it replaced, modified now.
  await endOfLine(page, 0);
  await undo(page);
  expect(await getMarkdown(page)).toBe("one\ntwo\nthree\n");
  expect(await events(page)).toEqual({ changes: 1, modified: [true] });
  expect(await snapshot(page)).toMatchObject({ undo: 0, redo: 1 });
  // Redo is the reloaded text again: the saved text, so unmodified.
  await redo(page);
  expect(await getMarkdown(page)).toBe("one\nTWO and more\nthree\n");
  expect(await events(page)).toEqual({ changes: 2, modified: [true, false] });
});

test("a reload of a modified document clears its marker, and undo brings the unsaved text back, modified", async ({
  page,
}) => {
  await open(page, "one\ntwo\n");
  await endOfLine(page, 0);
  await page.keyboard.type(" typed");
  expect(await events(page)).toMatchObject({ modified: [true] });
  const typed = (await snapshot(page)).undo;
  expect(await reload(page, "from the file\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("from the file\n");
  // Heard once that it's no longer modified, and of no edit.
  const after = await events(page);
  expect(after.modified).toEqual([true, false]);
  expect(await snapshot(page)).toMatchObject({ undo: typed + 1, redo: 0 });
  await undo(page);
  expect(await getMarkdown(page)).toBe("one typed\ntwo\n");
  expect((await events(page)).modified).toEqual([true, false, true]);
  // The typing before the reload is still there to undo, down to the
  // text as opened, which isn't the saved text any more.
  for (let i = 0; i < typed; i++) await undo(page);
  expect(await getMarkdown(page)).toBe("one\ntwo\n");
  expect((await events(page)).modified).toEqual([true, false, true]);
  expect(await snapshot(page)).toMatchObject({ undo: 0 });
});

test("reloads in a row, and a reload straight after typing, are each a step of their own", async ({
  page,
}) => {
  await open(page, "start\n");
  await endOfLine(page, 0);
  // Typing, then three reloads at once: within CodeMirror's 500 ms for
  // joining steps, and in the same place.
  await page.keyboard.type("!");
  expect(
    await page.evaluate(async () => {
      const editor = window.harness.editor("doc");
      const results = [];
      for (const text of ["start!1\n", "start!12\n", "start!123\n"])
        results.push(await editor.reload(text));
      return results;
    }),
  ).toEqual([true, true, true]);
  // And typing straight after the last.
  await page.keyboard.type("?");
  expect((await snapshot(page)).undo).toBe(5);
  const steps = [];
  for (let i = 0; i < 5; i++) {
    await undo(page);
    steps.push(await getMarkdown(page));
  }
  expect(steps).toEqual([
    "start!123\n",
    "start!12\n",
    "start!1\n",
    "start!\n",
    "start\n",
  ]);
});

test("a reload with the text the document holds adds no step and changes nothing", async ({
  page,
}) => {
  await open(page, "same\r\ntext\r\n");
  expect(await reload(page, "same\r\ntext\r\n")).toBe(false);
  expect(await snapshot(page)).toMatchObject({ undo: 0, redo: 0 });
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  // The same for unsaved text the file turns out to hold: no step, but
  // it is the saved text now.
  await endOfLine(page, 0);
  await page.keyboard.type("!");
  const typed = (await snapshot(page)).undo;
  expect(await reload(page, "same!\r\ntext\r\n")).toBe(false);
  expect(await snapshot(page)).toMatchObject({ undo: typed });
  expect((await events(page)).modified).toEqual([true, false]);
  expect(await getMarkdown(page)).toBe("same!\r\ntext\r\n");
});

test("the reloaded text keeps the file's line endings, CRLF for LF and back, and undo brings the old ones back", async ({
  page,
}) => {
  await open(page, "a\nb\nc\n");
  expect(await reload(page, "a\r\nB\r\nc\r\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("a\r\nB\r\nc\r\n");
  // A line break typed now is the file's.
  await endOfLine(page, 1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  expect(await getMarkdown(page)).toBe("a\r\nB\r\nx\r\nc\r\n");
  // Back past the reload: the old lines, with the old line ending.
  const steps = (await snapshot(page)).undo;
  for (let i = 0; i < steps; i++) await undo(page);
  expect(await getMarkdown(page)).toBe("a\nb\nc\n");
  expect((await events(page)).modified.at(-1)).toBe(true);
});

test("a reload that changes only the line endings is a step too, and undoing it leaves the document modified", async ({
  page,
}) => {
  await open(page, "a\nb\n");
  expect(await reload(page, "a\r\nb\r\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("a\r\nb\r\n");
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  expect(await snapshot(page)).toMatchObject({ doc: "a\nb\n", undo: 1 });
  await endOfLine(page, 0);
  await undo(page);
  // The same lines, with LF again: not what the file holds.
  expect(await getMarkdown(page)).toBe("a\nb\n");
  expect(await events(page)).toEqual({ changes: 1, modified: [true] });
  await redo(page);
  expect(await getMarkdown(page)).toBe("a\r\nb\r\n");
  expect(await events(page)).toEqual({ changes: 2, modified: [true, false] });
});

test("a file with mixed line endings comes back byte for byte while unmodified", async ({
  page,
}) => {
  await open(page, "a\nb\nc\n");
  const mixed = "a\r\nb\nc\r\nd\n";
  expect(await reload(page, mixed)).toBe(true);
  expect(await getMarkdown(page)).toBe(mixed);
  // The very same bytes again: nothing, and no step.
  const before = (await snapshot(page)).undo;
  expect(await reload(page, mixed)).toBe(false);
  expect((await snapshot(page)).undo).toBe(before);
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
});

// Every reload that changes the bytes is a step, and its undo brings back
// the bytes it replaced.
test("a reload that changes only which lines end how, between two texts with mixed line endings, is a step, and undo brings back the replaced text byte for byte", async ({
  page,
}) => {
  const first = "a\r\nb\nc\r\nd\n";
  const second = "a\nb\r\nc\nd\r\n";
  await open(page, first);
  expect(await reload(page, second)).toBe(true);
  expect(await getMarkdown(page)).toBe(second);
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  expect(await snapshot(page)).toMatchObject({
    doc: "a\nb\nc\nd\n",
    undo: 1,
    redo: 0,
  });
  await endOfLine(page, 0);
  await undo(page);
  // The same lines, with the line breaks the replaced text had: not what
  // the file holds now.
  expect(await getMarkdown(page)).toBe(first);
  expect(await events(page)).toEqual({ changes: 1, modified: [true] });
  expect(await snapshot(page)).toMatchObject({ undo: 0, redo: 1 });
  await redo(page);
  expect(await getMarkdown(page)).toBe(second);
  expect(await events(page)).toEqual({ changes: 2, modified: [true, false] });
  // And again, one step each.
  expect(await reload(page, first)).toBe(true);
  expect(await reload(page, second)).toBe(true);
  expect(await snapshot(page)).toMatchObject({ undo: 3 });
  await undo(page);
  expect(await getMarkdown(page)).toBe(first);
  await undo(page);
  expect(await getMarkdown(page)).toBe(second);
  await undo(page);
  expect(await getMarkdown(page)).toBe(first);
  expect(await snapshot(page)).toMatchObject({ undo: 0 });
});

test("a reload from mixed line endings to one kind, or back, with the same lines, is a step that undo takes back exactly", async ({
  page,
}) => {
  // Two CRLF and one LF: CRLF ends the most lines.
  const mixed = "a\r\nb\nc\r\n";
  const plain = "a\r\nb\r\nc\r\n";
  await open(page, mixed);
  expect(await reload(page, plain)).toBe(true);
  expect(await getMarkdown(page)).toBe(plain);
  expect(await snapshot(page)).toMatchObject({ undo: 1 });
  expect(await reload(page, mixed)).toBe(true);
  expect(await getMarkdown(page)).toBe(mixed);
  expect(await snapshot(page)).toMatchObject({ undo: 2 });
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  await endOfLine(page, 0);
  await undo(page);
  expect(await getMarkdown(page)).toBe(plain);
  expect((await events(page)).modified).toEqual([true]);
  await undo(page);
  expect(await getMarkdown(page)).toBe(mixed);
  // The mixed text is the saved text, as reloaded last: unmodified again.
  expect((await events(page)).modified).toEqual([true, false]);
  await redo(page);
  await redo(page);
  expect(await getMarkdown(page)).toBe(mixed);
  expect(await snapshot(page)).toMatchObject({ undo: 2, redo: 0 });
});

test("undoing a reload that replaced a text with mixed line endings brings it back byte for byte, and so does undoing an edit made after that", async ({
  page,
}) => {
  const mixed = "one\r\ntwo\nthree\r\nfour\n";
  await open(page, mixed);
  expect(await reload(page, "something else\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("something else\n");
  await endOfLine(page, 0);
  await undo(page);
  expect(await getMarkdown(page)).toBe(mixed);
  expect((await events(page)).modified).toEqual([true]);
  // An edit joins the lines with one line ending, as an edit of such a
  // file always has (LF on a tie)...
  await endOfLine(page, 0);
  await page.keyboard.type("!");
  expect(await getMarkdown(page)).toBe("one!\ntwo\nthree\nfour\n");
  // ...and undoing the edit brings the exact text back.
  await undo(page);
  expect(await getMarkdown(page)).toBe(mixed);
  expect((await events(page)).modified).toEqual([true]);
  // Saved as it is, it is the saved text.
  await page.evaluate(async () => {
    const editor = window.harness.editor("doc");
    editor.markSaved(await editor.getMarkdown());
  });
  expect((await events(page)).modified).toEqual([true, false]);
  expect(await getMarkdown(page)).toBe(mixed);
  // The edit redone and taken out by hand: the saved text's lines again,
  // so the saved text, as for any file with mixed line endings.
  await redo(page);
  expect(await getMarkdown(page)).toBe("one!\ntwo\nthree\nfour\n");
  await page.keyboard.press("Backspace");
  expect(await getMarkdown(page)).toBe(mixed);
  expect((await events(page)).modified).toEqual([true, false, true, false]);
});

test("a reload to mixed line endings, undone, saved and redone, gives the reloaded text exactly, modified", async ({
  page,
}) => {
  const mixed = "a\r\nb\nc\r\nd\n";
  await open(page, "a\nb\nc\nd\n");
  expect(await reload(page, mixed)).toBe(true);
  expect(await snapshot(page)).toMatchObject({ undo: 1 });
  await endOfLine(page, 0);
  await undo(page);
  expect(await getMarkdown(page)).toBe("a\nb\nc\nd\n");
  await page.evaluate(async () => {
    const editor = window.harness.editor("doc");
    editor.markSaved(await editor.getMarkdown());
  });
  expect((await events(page)).modified).toEqual([true, false]);
  await redo(page);
  expect(await getMarkdown(page)).toBe(mixed);
  expect((await events(page)).modified).toEqual([true, false, true]);
  // The length the keeper goes by is the exact text's.
  expect(
    await page.evaluate(() => window.harness.editor("doc").length()),
  ).toBe(mixed.length);
});

test("the caret stays where it was when the change is elsewhere, and undo puts the selection back", async ({
  page,
}) => {
  await open(page, "first\nsecond\nthird\nfourth\n");
  // The caret at the end of the second line: 12.
  await endOfLine(page, 1);
  expect(await snapshot(page)).toMatchObject({ anchor: 12, head: 12 });
  // A change after it leaves it where it is.
  await reload(page, "first\nsecond\nthird\nFOURTH line\n");
  expect(await snapshot(page)).toMatchObject({ anchor: 12, head: 12 });
  // A change before it moves it with its text.
  await reload(page, "a new first line\nsecond\nthird\nFOURTH line\n");
  expect(await snapshot(page)).toMatchObject({ anchor: 23, head: 23 });
  // Typing goes on at the caret.
  await page.keyboard.type("!");
  expect(await getMarkdown(page)).toBe(
    "a new first line\nsecond!\nthird\nFOURTH line\n",
  );
  // Undo the typing, then the reload: the caret is back where it was.
  await undo(page);
  await undo(page);
  expect(await snapshot(page)).toMatchObject({
    doc: "first\nsecond\nthird\nFOURTH line\n",
    anchor: 12,
    head: 12,
  });
});

test("a caret inside the replaced text ends where the replacement starts, and astral characters are never split", async ({
  page,
}) => {
  // Two emoji that share their first half (U+1F600 and U+1F601).
  await open(page, "say \u{1F600} here\n");
  await endOfLine(page, 0);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  expect(await reload(page, "say \u{1F601} there\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("say \u{1F601} there\n");
  const { head } = await snapshot(page);
  // Not between the two halves of the emoji.
  expect(head).not.toBe(5);
  await undo(page);
  expect(await getMarkdown(page)).toBe("say \u{1F600} here\n");
});

test("a read-only document reloads, stays read-only, and refuses undo until it's let go", async ({
  page,
}) => {
  await open(page, "held\n");
  await endOfLine(page, 0);
  await page.evaluate(() => window.harness.editor("doc").setReadOnly(true));
  expect(await reload(page, "held, and reloaded\n")).toBe(true);
  expect(await getMarkdown(page)).toBe("held, and reloaded\n");
  // Still read-only: nothing typed lands, and undo does nothing.
  await page.keyboard.type("x");
  await undo(page);
  expect(await getMarkdown(page)).toBe("held, and reloaded\n");
  expect(await events(page)).toEqual({ changes: 0, modified: [] });
  await page.evaluate(() => window.harness.editor("doc").setReadOnly(false));
  await undo(page);
  expect(await getMarkdown(page)).toBe("held\n");
});

test("text typed just before a reload is applied first, and is in the history before the reload's step", async ({
  page,
}) => {
  await open(page, "typed\n");
  await endOfLine(page, 0);
  // Typed into the DOM and reloaded in the same task: CodeMirror hasn't
  // read the typing yet when reload() is called.
  const result = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirrorOf("doc");
    const line = view.contentDOM.querySelector(".cm-line");
    const text = line?.firstChild;
    if (!(text instanceof Text)) throw new Error("no text to type into");
    text.appendData("!");
    return window.harness.editor("doc").reload("the file's\n");
  });
  expect(result).toBe(true);
  expect(await getMarkdown(page)).toBe("the file's\n");
  await undo(page);
  expect(await getMarkdown(page)).toBe("typed!\n");
  await undo(page);
  expect(await getMarkdown(page)).toBe("typed\n");
});

test("a hidden document reloads where it is, and is shown as it was, with the new text", async ({
  page,
}) => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
  await open(page, `${long}\n`);
  await page.evaluate(() => window.harness.editor("doc").rendered());
  // Scrolled down, and drawn there from measured heights, then hidden
  // behind another document.
  await page.evaluate(() => {
    window.harness.host("doc").scrollTop = 3000;
  });
  await page.evaluate(() => window.harness.editor("doc").rendered());
  const top = await page.evaluate(
    () => window.harness.host("doc").scrollTop,
  );
  expect(top).toBeGreaterThan(1000);
  await page.evaluate(() => window.harness.open("other", "other\n"));
  await page.evaluate(() => window.harness.show("other"));
  expect(await reload(page, `${long}\nand one more\n`)).toBe(true);
  expect(await getMarkdown(page)).toBe(`${long}\nand one more\n`);
  // Still hidden; shown again, it is where it was scrolled to.
  expect(
    await page.evaluate(() => window.harness.host("doc").style.display),
  ).toBe("none");
  await page.evaluate(() => window.harness.show("doc"));
  await page.evaluate(() => window.harness.editor("doc").rendered());
  expect(
    await page.evaluate(() => window.harness.host("doc").scrollTop),
  ).toBe(top);
  expect(await snapshot(page)).toMatchObject({ undo: 1 });
});

test("a document mounted as unsaved text is unmodified once reloaded, and modified again after undo", async ({
  page,
}) => {
  await page.evaluate(async (url) => {
    const module = (await import(
      /* @vite-ignore */ url
    )) as typeof import("../src/editor/index.ts");
    const host = document.createElement("div");
    host.id = "own";
    document.body.append(host);
    const modified: boolean[] = [];
    const editor = module.mount(host, "kept text\n", { unsaved: true });
    editor.onModifiedChange((now) => modified.push(now));
    Object.assign(window, { own: { editor, modified } });
  }, "/src/editor/index.ts");
  type Own = {
    own: {
      editor: import("../src/editor/index.ts").Editor;
      modified: boolean[];
    };
  };
  expect(
    await page.evaluate(() =>
      (window as unknown as Own).own.editor.reload("the file's text\n"),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() => (window as unknown as Own).own.modified),
  ).toEqual([false]);
  await page.locator("#own .cm-line").first().click();
  await undo(page);
  expect(
    await page.evaluate(() =>
      (window as unknown as Own).own.editor.getMarkdown(),
    ),
  ).toBe("kept text\n");
  expect(
    await page.evaluate(() => (window as unknown as Own).own.modified),
  ).toEqual([false, true]);
});

test("a save of text read before an undone reload still names it, with the line ending it was read in", async ({
  page,
}) => {
  await open(page, "a\nb\n");
  await reload(page, "a\r\nB\r\n");
  await endOfLine(page, 0);
  // Back to the old lines, in LF: read for a save, then the reload is
  // redone before the save's reply names what it wrote.
  await undo(page);
  const read = await getMarkdown(page);
  expect(read).toBe("a\nb\n");
  await redo(page);
  await page.evaluate(
    (read) => window.harness.editor("doc").markSaved(read),
    read,
  );
  // The document holds the reloaded lines, which aren't what was saved.
  expect((await events(page)).modified.at(-1)).toBe(true);
  expect(await getMarkdown(page)).toBe("a\r\nB\r\n");
  // Undone again, it is the saved text, LF and all.
  await undo(page);
  expect((await events(page)).modified.at(-1)).toBe(false);
  expect(await getMarkdown(page)).toBe("a\nb\n");
});
