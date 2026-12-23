import { expect, type Page, test } from "@playwright/test";

// The caret's column on screen when ArrowDown or ArrowUp enters a drawn
// table (src/editor/livePreview/tables.ts, enterTable). The caret goes as
// near the x vertical motion aims for as the table's line allows, measured
// on the table's text as drawn, so an emoji or a CJK character counts as
// wide as it is drawn, not as one character of the editor's font. It lands
// between two characters (grapheme clusters), never inside one. Moving the
// caret never changes the document.
//
// "As near as the line allows" is checked as: within one character's
// width of the x the caret left, the width of the character between the
// caret and that x; or at the line's end, if that x is past it.

const PLAIN = "x".repeat(32);

/** A line of x's, a table, a blank line, and a line of x's again. */
const tableBetween = (header: string, body: string) =>
  `${PLAIN}\n${header}\n| - | - |\n${body}\n\n${PLAIN}\n`;

const DOCS = [
  // From column 8 of the line above, the caret once
  // went in before B, 4.2 columns right of where it was in Chromium, and
  // 4.3 in WebKit.
  { name: "emoji", doc: tableBetween("| 😀😀😀😀 | B |", "| 😀😀😀😀 | d |") },
  { name: "CJK", doc: tableBetween("| 漢字漢字 | 中文 |", "| 日本語です | かな |") },
  // An emoji joined by U+200D, a flag, an e with a combining acute accent
  // and narrow text between them.
  {
    name: "mixed",
    doc: tableBetween("| a😀b 👩\u200d👩\u200d👧 | 🇳🇿 c |", "| e\u0301 漢 x | 😀 |"),
  },
];

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Where line `n` (0-based) of `markdown` starts. */
const lineStart = (markdown: string, n: number) =>
  markdown.split("\n").slice(0, n).join("\n").length + (n ? 1 : 0);

/**
 * Put the caret at `pos` through the view, wait for the editor to draw,
 * and give the caret's x on screen and how many tables are drawn.
 */
const placeCaret = (page: Page, pos: number) =>
  page.evaluate(async (pos) => {
    const { view } = await window.harness.codeMirror();
    view.focus();
    view.dispatch({ selection: { anchor: pos } });
    await window.harness.rendered();
    return {
      x: view.coordsAtPos(pos, 1)!.left,
      drawn: view.contentDOM.querySelectorAll(".cm-lp-table").length,
    };
  }, pos);

/**
 * The main selection, and on the head's line: where it starts and ends,
 * where its grapheme clusters start, the head's x on screen, and the x of
 * the character boundaries on each side of the head (null at the line's
 * start or end).
 */
const caret = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { anchor, head } = view.state.selection.main;
    const line = view.state.doc.lineAt(head);
    const starts = [
      ...[...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(line.text)].map(
        (s) => s.index,
      ),
      line.length,
    ];
    const at = head - line.from;
    const xAt = (offset: number) =>
      view.coordsAtPos(line.from + offset, offset === 0 ? 1 : -1)!.left;
    const before = starts.filter((s) => s < at).pop();
    const after = starts.find((s) => s > at);
    return {
      anchor,
      head,
      from: line.from,
      starts,
      x: xAt(at),
      prev: before === undefined ? null : xAt(before),
      next: after === undefined ? null : xAt(after),
      drawn: view.contentDOM.querySelectorAll(".cm-lp-table").length,
    };
  });

for (const { name, doc } of DOCS) {
  test(`ArrowDown and ArrowUp into a table with ${name} text keep the caret's column on screen, between characters, with or without Shift`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate(async (md) => {
      window.harness.mount(md);
      await window.harness.rendered();
    }, doc);
    const first = lineStart(doc, 1);
    const last = lineStart(doc, 3);
    const below = lineStart(doc, 5);
    for (let column = 0; column <= PLAIN.length; column++) {
      for (const [keys, from, line] of [
        [["ArrowDown"], column, first],
        [["Shift+ArrowDown"], column, first],
        // Through the blank line, which keeps vertical motion's goal.
        [["ArrowUp", "ArrowUp"], below + column, last],
        [["Shift+ArrowUp", "Shift+ArrowUp"], below + column, last],
      ] as const) {
        const label = `${keys.join(", ")} from column ${column}`;
        const start = await placeCaret(page, from);
        expect(start.drawn, label).toBe(1);
        for (const key of keys) {
          await page.keyboard.press(key);
          await page.evaluate(() => window.harness.rendered());
        }
        const end = await caret(page);
        const at = `${label}: offset ${end.head - line}, x ${start.x} to ${end.x}`;
        expect(end.from, at).toBe(line);
        expect(end.anchor, at).toBe(keys[0].startsWith("Shift") ? from : end.head);
        expect(end.starts, at).toContain(end.head - line);
        expect(end.drawn, at).toBe(0);
        // The caret and the x it left are at most as far apart as the
        // character between them is wide; there's none if that x is past
        // the line's end.
        if (start.x > end.x) {
          if (end.next !== null) expect(start.x - end.x, at).toBeLessThanOrEqual(end.next - end.x);
        } else if (start.x < end.x) {
          expect(end.prev, at).not.toBeNull();
          expect(end.x - start.x, at).toBeLessThanOrEqual(end.x - end.prev!);
        }
      }
    }
    expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc);
    expect(await page.evaluate(() => window.harness.changes())).toBe(0);
    expect(errors).toEqual([]);
  });
}

test("undoing the selection after ArrowDown or ArrowUp into a table puts back the one before the key", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const { doc } = DOCS[0];
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.rendered();
  }, doc);
  // To aim, enterTable first puts the head at the start of the table's
  // line; that selection isn't one to undo to. ArrowUp from the blank line
  // below the table, as one press: two in a row within 500 ms are one
  // step in the history.
  const blank = lineStart(doc, 4);
  for (const [key, from] of [
    ["ArrowDown", 8],
    ["Shift+ArrowDown", 8],
    ["ArrowUp", blank],
    ["Shift+ArrowUp", blank],
  ] as const) {
    await placeCaret(page, from);
    await page.keyboard.press(key);
    await page.evaluate(() => window.harness.rendered());
    expect((await caret(page)).drawn, key).toBe(0);
    // Mod-u, CodeMirror's undoSelection (historyKeymap).
    await page.keyboard.press("ControlOrMeta+u");
    await page.evaluate(() => window.harness.rendered());
    const undone = await caret(page);
    expect({ anchor: undone.anchor, head: undone.head }, key).toEqual({ anchor: from, head: from });
  }
  expect(await page.evaluate(() => window.harness.getMarkdown())).toBe(doc);
  expect(await page.evaluate(() => window.harness.changes())).toBe(0);
  expect(errors).toEqual([]);
});
