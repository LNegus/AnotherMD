import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type Action, openHarness } from "./format.ts";

// The formatting commands at the end of the 5 MB benchmark file, where the
// syntax tree doesn't reach (src/editor/format.ts, "The parse"): an action
// there, and Editor.formats(), read a tree parsed from near the caret, and
// never parse the 5 MB above it. Timed, as a record; the test's own limit
// is a loose one, since the machine is shared. And the marks a press wrote
// found again there, by the next press.
//
// What the actions parse is read in each action's own task, just before and
// just after it. A press scrolls the caret into view, and CodeMirror's
// background parse then parses on towards the view, in the page's idle time
// between the test's steps: in Chromium it reached the end of the file
// about a second after the first press (a probe on `0f4ed71`, 2026-12-02:
// no action or formats() call moved the tree), and so on a busy machine the
// old check, how far the tree reached after all four actions, found it
// parsed now and then.

/** The caret's place, counted back from the document's end. */
type FromEnd = number;

/** Put the selection `anchor` to `head` from the end, and say how far the tree reaches. */
async function select(page: Page, anchor: FromEnd, head: FromEnd = anchor) {
  return page.evaluate(
    async ({ anchor, head }) => {
      const { view, syntaxTree } = await window.harness.codeMirror();
      const { length } = view.state.doc;
      view.dispatch({ selection: { anchor: length - anchor, head: length - head } });
      return { length, parsed: syntaxTree(view.state).length };
    },
    { anchor, head },
  );
}

/** The document's last `chars` characters. */
const tail = (page: Page, chars: number) =>
  page.evaluate(async (chars) => {
    const { view } = await window.harness.codeMirror();
    const { doc } = view.state;
    return doc.sliceString(doc.length - chars);
  }, chars);

test("at the end of the 5 MB file, with the tree far short of it, an action and formats() read a tree parsed from near the caret", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors = await openHarness(page);
  // The benchmarks' own file (bench/gen-large.mjs), made afresh, with an
  // ending this test knows.
  const path = testInfo.outputPath("large-5mb.md");
  const root = join(import.meta.dirname, "..");
  execFileSync(process.execPath, [join(root, "bench", "gen-large.mjs"), "--out", path], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const END = "\n\nThe last paragraph has **bold words** and a plain word in it.\n\n- a last item\n";
  const text = readFileSync(path, "utf8") + END;
  expect(text.length).toBeGreaterThan(5_000_000);
  await page.evaluate((text) => window.harness.mount(text), text);

  const report: Record<string, string> = {};
  const round = (ms: number) => Math.round(ms * 10) / 10;
  /** How long formats() takes in the page, in ms, and what it gives. */
  const timedFormats = () =>
    page.evaluate(() => {
      const start = performance.now();
      const value = window.harness.formats();
      return { ms: performance.now() - start, value };
    });
  /**
   * How long `action` takes in the page, in ms, whether it changed the
   * text, and how much of the editor's tree it parsed: read in the same
   * task, so the background parse can't run in between, how many more
   * characters the tree reaches after it, and whether it made the parse
   * reach the end of the document.
   */
  const timedFormat = (action: Action) =>
    page.evaluate(async (action) => {
      const { view, syntaxTree, syntaxTreeAvailable } = await window.harness.codeMirror();
      const whole = () => syntaxTreeAvailable(view.state, view.state.doc.length);
      const tree = syntaxTree(view.state).length;
      const wholeBefore = whole();
      const start = performance.now();
      const value = await window.harness.format(action);
      const ms = performance.now() - start;
      return {
        ms,
        value,
        grew: syntaxTree(view.state).length - tree,
        parsedAll: !wholeBefore && whole(),
      };
    }, action);
  /** That `press` parsed nothing like the document above the caret. */
  const parsedLittle = (press: { grew: number; parsedAll: boolean }) => {
    expect(press.grew).toBeLessThan(1_000_000);
    expect(press.parsedAll).toBe(false);
  };
  // Loose: see the top. A parse of the whole file takes half a second
  // and more on a quiet machine (src/editor/markdownKeys.ts).
  const QUICK = 1000;

  // The caret in `plain`, in the last paragraph: nothing near it is parsed.
  const plain = END.length - END.indexOf("plain") - 2;
  let at = await select(page, plain);
  expect(at.length - at.parsed).toBeGreaterThan(4_000_000);

  // formats(), there and in the bold words, the first call and later ones.
  const first = await timedFormats();
  expect(first.value).toMatchObject({ bold: false, heading: 0, list: null });
  expect(first.ms).toBeLessThan(QUICK);
  const later: number[] = [];
  const bold = END.length - END.indexOf("bold") - 2;
  const item = END.length - END.indexOf("last item") - 2;
  for (let i = 0; i < 10; i += 1) {
    await select(page, [plain, bold, item][i % 3]);
    const read = await timedFormats();
    expect(read.value).toMatchObject({
      bold: i % 3 === 1,
      list: i % 3 === 2 ? "bullet" : null,
    });
    later.push(read.ms);
  }
  later.sort((a, b) => a - b);
  expect(later[5]).toBeLessThan(QUICK);
  report["formats()"] =
    `first ${round(first.ms)} ms; ten more: median ${round(later[5])}, max ${round(later[9])} ms`;
  // Reading changed nothing, and parsed nothing of the document above.
  // Nothing has scrolled the view from the top yet, so the background
  // parse goes no further than about 100,000 characters past it.
  at = await select(page, plain);
  expect(at.length - at.parsed).toBeGreaterThan(4_000_000);

  // An action: bold on the word, then off the bold words by a caret.
  let press = await timedFormat("bold");
  expect(press.value).toBe(true);
  expect(press.ms).toBeLessThan(QUICK);
  parsedLittle(press);
  report["bold on a word"] = `${round(press.ms)} ms`;
  expect(await tail(page, END.length + 4)).toBe(END.replace("plain", "**plain**"));
  await select(page, bold + 4);
  press = await timedFormat("bold");
  expect(press.value).toBe(true);
  expect(press.ms).toBeLessThan(QUICK);
  parsedLittle(press);
  report["bold off a span"] = `${round(press.ms)} ms`;
  expect(await tail(page, END.length)).toBe(
    END.replace("**bold words**", "bold words").replace("plain", "**plain**"),
  );
  // A heading and a list, on the last lines.
  await select(page, plain);
  press = await timedFormat("heading2");
  expect(press.value).toBe(true);
  expect(press.ms).toBeLessThan(QUICK);
  parsedLittle(press);
  report["heading 2"] = `${round(press.ms)} ms`;
  await select(page, 3);
  press = await timedFormat("numberedList");
  expect(press.value).toBe(true);
  expect(press.ms).toBeLessThan(QUICK);
  parsedLittle(press);
  report["numbered list"] = `${round(press.ms)} ms`;
  expect(await tail(page, 110)).toContain(
    "\n\n## The last paragraph has bold words and a **plain** word in it.\n\n1. a last item\n",
  );

  // Each was one undo step.
  const undo = await page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    return undoDepth(view.state);
  });
  expect(undo).toBe(4);
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Control+z");
  expect(await tail(page, END.length)).toBe(END);
  testInfo.annotations.push(
    ...Object.entries(report).map(([type, description]) => ({ type, description })),
  );
  console.log(`formatLarge (${testInfo.project.name}): ${JSON.stringify(report)}`);
  expect(errors).toEqual([]);
});

test("at the end of a long document, the second press takes off only what the first put in, after an undo and a redo too", async ({
  page,
}) => {
  // The marks a press wrote, read in the state parsed from near the caret
  // (src/editor/format.ts, "The parse"; formatMemory.ts).
  test.setTimeout(120_000);
  const errors = await openHarness(page);
  const END = "\n\nThe area is 5*3 square metres.\n\nIt was founded in\n1999. It grew fast.\n";
  await page.evaluate(async (end) => {
    window.harness.mount("A paragraph of a few words.\n\n".repeat(160_000) + end);
    (await window.harness.codeMirror()).view.focus();
  }, END);
  const star = END.length - END.indexOf("5*3");
  const year = END.length - END.indexOf("grew");
  const far = async () => {
    const at = await select(page, star, star - 3);
    return at.length - at.parsed;
  };
  expect(await far()).toBeGreaterThan(3_000_000);

  // Italic on `5*3`: `*5\*3*`, with the user's `*` escaped so the marks
  // don't pair with it (formatInline.ts, "Escapes"). Again: back.
  expect(await page.evaluate(() => window.harness.format("italic"))).toBe(true);
  expect(await tail(page, END.length + 3)).toBe(END.replace("5*3", "*5\\*3*"));
  expect(await page.evaluate(() => window.harness.formats().italic)).toBe(true);
  expect(await page.evaluate(() => window.harness.format("italic"))).toBe(true);
  expect(await tail(page, END.length)).toBe(END);
  // Undone and redone in between.
  await page.evaluate(() => window.harness.format("italic"));
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+y");
  expect(await tail(page, END.length + 3)).toBe(END.replace("5*3", "*5\\*3*"));
  expect(await page.evaluate(() => window.harness.format("italic"))).toBe(true);
  expect(await tail(page, END.length)).toBe(END);

  // `1999. ` on a paragraph's second line is its text: a numbered list
  // puts its marker before it, and takes only that off again.
  await select(page, year);
  await page.evaluate(() => window.harness.format("numberedList"));
  expect(await tail(page, END.length + 3)).toBe(END.replace("\n1999.", "\n1. 1999."));
  await page.evaluate(() => window.harness.format("numberedList"));
  expect(await tail(page, END.length)).toBe(END);
  expect(await far()).toBeGreaterThan(3_000_000);
  expect(errors).toEqual([]);
});
