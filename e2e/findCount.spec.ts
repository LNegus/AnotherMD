import { expect, type Page, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  A,
  activeTab,
  B,
  C,
  expectTabs,
  lines,
  openTab,
  settle,
  start,
} from "./appTabs.ts";
import {
  counter,
  expectSelected,
  findButton,
  findField,
  findOption,
  findPanel,
  keyTimes,
  lineReads,
  median,
  parsedToView,
  placeOf,
  replaceField,
  selected,
  shownDoc,
  shownSelection,
  timeKeys,
  twoCounts,
} from "./find.ts";
import type { QuerySpec } from "./findPage.ts";

// Find's match counter (src/editor/search.ts, "The counter"): what it says,
// its cap of 1,000 and what still works past it, that counting in pieces
// finds what one pass does, and find in the 5 MB benchmark file, where
// nothing reads the whole document in a key's own task. The App on the
// model of the Rust commands (e2e/rust.ts), and the editor alone in the
// harness for the count itself.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** `n` lines, each with one `word`. */
const many = (n: number) =>
  `${Array.from({ length: n }, (_, i) => `item ${i + 1} word`).join("\n")}\n`;

/** The App with `files` (A, B and C) open, A's first, the caret at its start. */
async function opened(page: Page, files: Record<string, string>) {
  errors = await start(page, { files });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
}

test("the counter says the selected match's place and how many there are, 'No results' for none and nothing for an empty field, and counts again when the text changes", async ({
  page,
}) => {
  const text = many(12);
  await opened(page, { [A]: text });
  await page.keyboard.press("Control+f");
  await expect(counter(page)).toHaveText("");
  await page.keyboard.type("word");
  await expect(counter(page)).toHaveText("? of 12");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(counter(page)).toHaveText("3 of 12");
  await expectSelected(page, placeOf(text, "word", 2), "word");

  // None: said so, and Enter, F3 and the buttons go nowhere.
  await findField(page).fill("wordless");
  await expect(counter(page)).toHaveText("No results");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("F3");
  await findButton(page, "Next").click();
  await findButton(page, "Previous").click();
  await settle(page);
  expect(await selected(page)).toEqual({ from: placeOf(text, "word", 2), text: "word" });
  // An empty field: nothing.
  await findField(page).fill("");
  await expect(counter(page)).toHaveText("");
  await findField(page).press("Enter");
  await settle(page);
  expect(await selected(page)).toEqual({ from: placeOf(text, "word", 2), text: "word" });

  // The selection moved by hand: on a match it has its place, off one, none.
  await findField(page).fill("word");
  await expect(counter(page)).toHaveText("3 of 12");
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await expect(counter(page)).toHaveText("? of 12");
  await page.keyboard.press("End");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(counter(page)).toHaveText("1 of 12");

  // The text changes: typed, deleted, undone and redone.
  await page.keyboard.press("End");
  await page.keyboard.type(" word and a sword");
  await expect(counter(page)).toHaveText("? of 14");
  await findOption(page, "Whole word").check();
  await expect(counter(page)).toHaveText("? of 13");
  await findOption(page, "Whole word").uncheck();
  await expect(counter(page)).toHaveText("? of 14");
  await lines(page).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
  await expect(counter(page)).toHaveText("? of 13");
  await page.keyboard.press("Control+z");
  await expect(counter(page)).toHaveText("? of 14");
  await page.keyboard.press("Control+z");
  await expect(counter(page)).toHaveText("? of 12");
  await page.keyboard.press("Control+y");
  await expect(counter(page)).toHaveText("? of 14");
  await page.keyboard.press("Control+y");
  await expect(counter(page)).toHaveText("? of 13");
  // What is typed in the replace field counts nothing again, and changes
  // nothing in the text.
  await replaceField(page).fill("term");
  await settle(page);
  await expect(counter(page)).toHaveText("? of 13");
  expect((await activeTab(page)).doc).toBe(text.replace("item 1 word", "item 1 word word and a"));
});

test("past 1,000 matches the counter says '1,000+', and next and previous still go to every match, round the ends", async ({
  page,
}) => {
  const text = many(1500);
  await opened(page, { [A]: text, [B]: many(1000), [C]: many(1001) });
  await page.keyboard.press("Control+f");
  await page.keyboard.type("word");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await page.keyboard.press("Enter");
  await expect(counter(page)).toHaveText("1 of 1,000+");
  await expectSelected(page, placeOf(text, "word"), "word");
  await page.keyboard.press("F3");
  await expect(counter(page)).toHaveText("2 of 1,000+");
  // Back round the start, to matches the count never reached.
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await expectSelected(page, text.lastIndexOf("word"), "word");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await page.keyboard.press("Shift+F3");
  await expectSelected(page, text.lastIndexOf("word", text.lastIndexOf("word") - 1), "word");
  await page.keyboard.press("Control+g");
  await page.keyboard.press("Control+g");
  await expectSelected(page, placeOf(text, "word"), "word");
  await expect(counter(page)).toHaveText("1 of 1,000+");
  expect((await activeTab(page)).doc).toBe(text);

  // Exactly 1,000: every one has its place, the last too.
  await openTab(page, B);
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("word");
  await expect(counter(page)).toHaveText("? of 1,000");
  await page.keyboard.press("Shift+Enter");
  await expect(counter(page)).toHaveText("1,000 of 1,000");
  await page.keyboard.press("Enter");
  await expect(counter(page)).toHaveText("1 of 1,000");
  // One more is past the cap.
  await openTab(page, C);
  await page.keyboard.press("Control+f");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
});

test("Replace All past the cap replaces every match in the document, as one undo step, and Replace works on a match the count never reached", async ({
  page,
}) => {
  const text = many(1500);
  await opened(page, { [A]: text });
  await page.keyboard.press("Control+h");
  await findField(page).fill("word");
  await replaceField(page).fill("term");
  await expect(counter(page)).toHaveText("? of 1,000+");

  // The last match of all: Replace it alone.
  await findField(page).press("Shift+Enter");
  await expectSelected(page, text.lastIndexOf("word"), "word");
  await findButton(page, "Replace").click();
  const last = `${text.slice(0, text.lastIndexOf("word"))}term\n`;
  await expect.poll(async () => (await activeTab(page)).doc).toBe(last);
  expect((await activeTab(page)).undo).toBe(1);
  await expect(counter(page)).toHaveText("1 of 1,000+");

  // Replace All: the other 1,499.
  await findButton(page, "Replace All").click();
  const all = text.split("word").join("term");
  await expect.poll(async () => (await activeTab(page)).doc).toBe(all);
  await expect(counter(page)).toHaveText("No results");
  expect((await activeTab(page)).undo).toBe(2);
  expect(all.split("term").length - 1).toBe(1500);
  await expectTabs(page, ["[A.md •]"]);

  // One Ctrl+Z brings all 1,499 back, and another the last one.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(last);
  await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe(text);
  await expectTabs(page, ["[A.md]"]);
});

/** A document with what could trip a count made in pieces. */
function awkward(): string {
  const words = [
    "foo", "Foo", "FOO", "foofoo", "aaaa", "aa", "aaa", "bar", "ﬁnd", "find", "x😀foo", "foo😀",
    "İstanbul", "a.b", "fo", "o", "food", "(foo)", "foo-bar", "bár", "fi", "xfoo", "foox",
    "_foo_", "é", "é", "😀😀", "f", "oo",
  ];
  let seed = 20261124;
  const next = (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed % below;
  };
  const out: string[] = [];
  for (let line = 0; line < 500; line++) {
    const count = next(4) === 0 ? 0 : next(14);
    out.push(Array.from({ length: count }, () => words[next(words.length)]).join(next(5) ? " " : ""));
  }
  // One long line, and the document ends without a line break.
  out.push(Array.from({ length: 1200 }, () => words[next(words.length)]).join(" "));
  out.push("foo");
  return out.join("\n");
}

test("counting in pieces finds what one pass of the query's cursor does: plain text, whole words, and regular expressions in a line and across lines", async ({
  page,
}) => {
  page.on("pageerror", (err) => errors.push(err.message));
  errors = [];
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  await page.evaluate((text) => window.harness.mount(text), awkward());
  const plain = ["foo", "aa", "a", "fi", "😀", "o", " ", "é", "i", "foo ", "a.b", "FOO"];
  const patterns = [
    "fo+", "^", "$", "a*", "\\bfoo\\b", "(?<=x)foo", ".", "foo$", "^foo", "(a)(a)", "😀+",
    // In a line too, as VS Code reads them, though CodeMirror's own cursor
    // would read them across lines (src/editor/search.ts, "The query").
    "o\\s+f", "[^a]o", "\\s+$", "\\D+", "\\s*",
    // Across lines: they name a line break, or are `\W`.
    "foo\\n", "\\n\\n+", "\\W",
  ];
  const queries: QuerySpec[] = [];
  for (const search of plain)
    for (const caseSensitive of [false, true])
      for (const wholeWord of [false, true]) queries.push({ search, caseSensitive, wholeWord });
  for (const search of patterns)
    for (const caseSensitive of [false, true])
      for (const wholeWord of [false, true])
        queries.push({ search, caseSensitive, wholeWord, regexp: true });
  let some = 0;
  let capped = 0;
  for (const query of queries)
    for (const piece of [1, 37, 1000]) {
      const counts = await twoCounts(page, query, piece);
      const what = `${JSON.stringify(query)} in pieces of ${piece}`;
      expect(counts.pieces.length, what).toBe(counts.pass.length);
      expect(counts.pieces, what).toEqual(counts.pass);
      expect(counts.piecesCapped, what).toBe(counts.passCapped);
      if (counts.pass.length > 0) some += 1;
      if (counts.passCapped) capped += 1;
    }
  // The comparison compared something: most find matches, and some are capped.
  expect(some).toBeGreaterThan(queries.length * 2);
  expect(capped).toBeGreaterThan(10);
});

test("a regular expression read a line at a time finds what CodeMirror's line cursor finds with the same pattern, in the whole document and in part of it, and only one that names a line break or is \\W crosses one", async ({
  page,
}) => {
  page.on("pageerror", (err) => errors.push(err.message));
  errors = [];
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  const text = awkward();
  await page.evaluate((text) => window.harness.mount(text), text);
  // Ranges that start and end mid-line, at a line's start and end, and
  // in the long line: the cursor cuts a line at the range's end.
  const longLine = text.lastIndexOf("\n", text.length - 5) - 3000;
  const ranges: [number, number][] = [
    [0, text.length],
    [1, text.length - 1],
    [17, 4001],
    [placeOf(text, "\n", 9) + 1, placeOf(text, "\n", 40)],
    [Math.floor(text.length / 2), text.length],
    [longLine, longLine + 1500],
    [500, 501],
    [1000, 1000],
  ];
  const patterns = [
    // CodeMirror reads these a line at a time itself.
    "fo+", "^", "$", "a*", "\\bfoo\\b", "(?<=x)foo", ".", "foo$", "^foo", "(a)(a)", "😀+", "f|",
    // CodeMirror's cursor would read these across lines; VS Code doesn't.
    "o\\s+f", "[^a]o", "\\s+$", "\\s*", "\\D+", "[^o]*$", "\\S\\s\\S", "\\\\n",
  ];
  let some = 0;
  for (const search of patterns)
    for (const caseSensitive of [false, true])
      for (const wholeWord of [false, true]) {
        const query = { search, caseSensitive, wholeWord };
        for (const read of await lineReads(page, query, ranges)) {
          const what = `${JSON.stringify(query)} in ${JSON.stringify(read.range)}`;
          expect(read.codemirror, what).toBeNull();
          expect(read.query, what).toBeNull();
          expect(read.crossing, what).toBeNull();
          if (read.found > 0) some += 1;
        }
      }
  expect(some).toBeGreaterThan(patterns.length * 4 * 4);

  // One that names a line break, or is `\W`, is read across lines.
  for (const search of ["\\W+", "o\\n", "\\s\\n"]) {
    const { pass } = await twoCounts(page, { search, regexp: true }, 1000);
    const spans = pass.map(([from, to]) => text.slice(from, to));
    expect(spans.some((span) => span.includes("\n")), search).toBe(true);
  }
});

test("past 1,000 matches of a pattern read a line at a time, next and previous go to every match round the ends, Replace takes the one selected, and Replace All keeps the blank lines", async ({
  page,
}) => {
  // Trailing spaces on every line but the blank ones: 1,350 matches.
  const text = `${Array.from({ length: 1500 }, (_, i) => (i % 10 === 9 ? "" : `item ${i + 1}  `)).join("\n")}\n`;
  const ends = [...text.matchAll(/ +$/gm)].map((m) => m.index);
  expect(ends).toHaveLength(1350);
  await opened(page, { [A]: text, [B]: "b\n", [C]: "c\n" });
  await page.keyboard.press("Control+h");
  await findOption(page, "Regex").check();
  await findField(page).fill("\\s+$");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await findField(page).press("Enter");
  await expectSelected(page, ends[0], "  ");
  await expect(counter(page)).toHaveText("1 of 1,000+");
  // Back round the start, to matches the count never reached.
  await findField(page).press("Shift+Enter");
  await expectSelected(page, ends[1349], "  ");
  await page.keyboard.press("Shift+F3");
  await expectSelected(page, ends[1348], "  ");
  // Replace: the selected one, then the next.
  await replaceField(page).fill("!");
  await findButton(page, "Replace").click();
  await expect.poll(async () => (await activeTab(page)).doc).toBe(
    `${text.slice(0, ends[1348])}!${text.slice(ends[1348] + 2)}`,
  );
  await expectSelected(page, ends[1349] - 1, "  ");
  await page.keyboard.press("Control+g");
  await expectSelected(page, ends[0], "  ");
  // Replace All: every one, the blank lines kept, one undo step.
  await replaceField(page).fill("");
  await findButton(page, "Replace All").click();
  const trimmed = text.replace(/ +$/gm, "").replace("item 1498\n", "item 1498!\n");
  await expect.poll(async () => (await activeTab(page)).doc).toBe(trimmed);
  expect((await activeTab(page)).undo).toBe(2);
});

test("in the 5 MB file: typing a query, going to a match and typing in the text each take a key no longer than they do in a small file, and Replace All past the cap is one undo step", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  // The benchmarks' own file (bench/gen-large.mjs), made afresh.
  const path = testInfo.outputPath("large-5mb.md");
  const root = join(import.meta.dirname, "..");
  execFileSync(process.execPath, [join(root, "bench", "gen-large.mjs"), "--out", path], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const text = readFileSync(path, "utf8");
  expect(text.length).toBeGreaterThan(5_000_000);
  const TOKEN = "BENCHMIDPOINT";
  await opened(page, { [A]: text });
  await timeKeys(page);
  const report: Record<string, string> = {};
  /** The keys pressed since the last call: none took the page long. */
  const quick = async (what: string, keys: number) => {
    const times = await keyTimes(page);
    expect(times, what).toHaveLength(keys);
    const work = times.map((t) => t.work);
    const frame = times.map((t) => t.frame);
    const round = (ms: number) => Math.round(ms * 10) / 10;
    report[what] =
      `work median ${round(median(work))} max ${round(Math.max(...work))} ms; ` +
      `to the frame after: median ${round(median(frame))} max ${round(Math.max(...frame))} ms`;
    // A read of the whole document in the key's task takes 130 ms and up
    // (src/editor/search.ts, "Next and previous"). The median, so that one
    // pause on a busy machine doesn't decide it.
    expect(median(work), `${what}: ${report[what]}`).toBeLessThan(50);
  };

  // Open find and type a query, a key at a time.
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await page.keyboard.type(TOKEN, { delay: 40 });
  await quick("open find and type a query", 1 + TOKEN.length);
  // Counted after a pause, the whole file: one match, 2.6 MB in.
  await expect(counter(page)).toHaveText("? of 1");
  await page.keyboard.press("Enter");
  const at = text.indexOf(TOKEN);
  await expect.poll(() => shownSelection(page)).toEqual({ from: at, text: TOKEN, focused: false });
  await expect(counter(page)).toHaveText("1 of 1");
  // Drawn there, though it was nowhere near the lines on screen.
  await expect(page.locator(".editor-host:visible .cm-searchMatch-selected")).toHaveText(TOKEN);
  // Next and previous with one match, and with none: no read of the file.
  await keyTimes(page);
  for (const key of ["Enter", "Shift+Enter", "F3", "Shift+F3", "Control+g"])
    await page.keyboard.press(key, { delay: 40 });
  await quick("next and previous with one match", 5);
  await findField(page).fill("zzzqqq");
  await expect(counter(page)).toHaveText("No results");
  await keyTimes(page);
  for (const key of ["Enter", "Shift+Enter", "F3", "Shift+F3", "Control+g"])
    await page.keyboard.press(key, { delay: 40 });
  await quick("next and previous with no match", 5);
  expect(await shownSelection(page)).toEqual({ from: at, text: TOKEN, focused: false });

  // A common word: past the cap, and the next one is found from here.
  await findField(page).fill("the");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await findField(page).press("Enter");
  const next = text.toLowerCase().indexOf("the", at + TOKEN.length);
  await expect
    .poll(async () => (await shownSelection(page)).from)
    .toBe(next);

  // Replace All, past the cap: every one in the file, and one Ctrl+Z.
  await replaceField(page).fill("THE!");
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 1,000+");
  const every = text.split("the").length - 1;
  expect(every).toBeGreaterThan(10_000);
  await findButton(page, "Replace All").click();
  await expect(counter(page)).toHaveText("No results");
  expect(await shownDoc(page)).toBe(text.split("the").join("THE!"));
  await page.keyboard.press("Escape");
  await expect(findPanel(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  expect(await shownDoc(page)).toBe(text);
  await expectTabs(page, ["[A.md]"]);

  // Typing in the text with find open and a query in it.
  await page.keyboard.press("Control+f");
  await findOption(page, "Match case").uncheck();
  await findField(page).fill(TOKEN);
  await expect(counter(page)).toHaveText("? of 1");
  await findField(page).press("Enter");
  await expect(counter(page)).toHaveText("1 of 1");
  await page.locator(".editor-host:visible .cm-searchMatch-selected").click();
  // The end of the row the match is drawn in, in the middle of the file,
  // once the parse has got there: until then a key typed there waits for
  // it, with find or without (the typing benchmark measured it).
  await page.keyboard.press("End");
  await expect.poll(() => parsedToView(page), { timeout: 60_000 }).toBe(true);
  await keyTimes(page);
  const typed = " typed with find open";
  await page.keyboard.type(typed, { delay: 40 });
  await quick("type in the text with find open", typed.length);
  await expect(counter(page)).toHaveText("? of 1");
  // It is in the text once, in the match's paragraph, and nothing else changed.
  const now = await shownDoc(page);
  const where = now.indexOf(typed);
  expect(where).toBeGreaterThan(at);
  expect(where).toBeLessThan(text.indexOf("\n", at));
  expect(now.slice(0, where) + now.slice(where + typed.length)).toBe(text);
  // The same again with find closed, to read the two side by side.
  await page.keyboard.press("Escape");
  await expect(findPanel(page)).toHaveCount(0);
  await keyTimes(page);
  await page.keyboard.type(" typed with it closed", { delay: 40 });
  await quick("type in the text with find closed", typed.length);
  console.log(`[${testInfo.project.name}] find in the 5 MB file (${every} replaced):\n${JSON.stringify(report, null, 2)}`);
});
