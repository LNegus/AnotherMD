import { expect, type Page, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { A, activeTab, B, lines, openTab, start } from "./appTabs.ts";
import {
  counter,
  expectSelected,
  findButton,
  findField,
  findOption,
  findPanel,
  replaceField,
  shownDoc,
  twoCounts,
} from "./find.ts";
import type { QuerySpec } from "./findPage.ts";

// Find's exact letters (src/editor/search.ts, "Exact letters"): a plain
// search finds the letters typed, so `cafe` doesn't find `café` and `e`
// doesn't find `é`, and the counter, the highlights, Next, Previous,
// Replace and Replace All take the same matches. Before,
// @codemirror/search's comparison after NFKD found the accented letters,
// which Replace and Replace All then skipped: after a Replace All the
// counter still counted them. An accented letter is the same letter whether
// stored as one code point or as the letter and then the accent (U+0301),
// and a match never ends between a letter and its accent. In the App on the
// model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The App with A open, holding `text`, and the caret at its start. */
async function opened(page: Page, text: string) {
  errors = await start(page, { files: { [A]: text, [B]: "Original B\n" } });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
}

/** The text of each match the highlighter marks in the drawn lines. */
const highlighted = (page: Page) =>
  page.locator(".editor-host:visible .cm-searchMatch").allTextContents();

/** Open find at its replace field, looking for `search`, Match case as `matchCase`. */
async function replacing(page: Page, search: string, replace: string, matchCase = false) {
  await page.keyboard.press("Control+h");
  await expect(findPanel(page)).toBeVisible();
  await findField(page).fill(search);
  await findOption(page, "Match case").setChecked(matchCase);
  await replaceField(page).fill(replace);
}

/** The reported document. */
const CAFE = "cafe café CAFE resume résumé\n";

test("the reported steps: cafe finds cafe and CAFE, not café, and after Replace All nothing is counted or highlighted, and Replace changes nothing", async ({
  page,
}) => {
  await opened(page, CAFE);
  await replacing(page, "cafe", "tea");
  await expect(counter(page)).toHaveText("? of 2");
  await expect.poll(() => highlighted(page)).toEqual(["cafe", "CAFE"]);

  await findButton(page, "Replace All").click();
  await expect.poll(() => shownDoc(page)).toBe("tea café tea resume résumé\n");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);

  // Replace, again and again: nothing to replace, so nothing changes.
  for (let i = 0; i < 3; i++) await findButton(page, "Replace").click();
  expect(await shownDoc(page)).toBe("tea café tea resume résumé\n");
  await expect(counter(page)).toHaveText("No results");

  // One Ctrl+Z, from the panel, brings the two back.
  await page.keyboard.press("Control+z");
  await expect.poll(() => shownDoc(page)).toBe(CAFE);
  await expect(counter(page)).toHaveText("? of 2");
});

/** `e` in each word, and in two of them an accented `e` too. */
const MERE = "mere mère MERE MÈRE\n";

test("e finds only e, with Match case on and off, and Replace All replaces what was counted and highlighted", async ({
  page,
}) => {
  await opened(page, MERE);

  // Match case off: every e and E, and no è or È.
  await replacing(page, "e", "x");
  await expect(counter(page)).toHaveText("? of 6");
  await expect.poll(() => highlighted(page)).toEqual(["e", "e", "e", "E", "E", "E"]);
  await findButton(page, "Replace All").click();
  await expect.poll(() => shownDoc(page)).toBe("mxrx mèrx MxRx MÈRx\n");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => shownDoc(page)).toBe(MERE);

  // Match case on: the lower-case e only.
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 3");
  await expect.poll(() => highlighted(page)).toEqual(["e", "e", "e"]);
  await findButton(page, "Replace All").click();
  await expect.poll(() => shownDoc(page)).toBe("mxrx mèrx MERE MÈRE\n");
  await expect(counter(page)).toHaveText("No results");
  await page.keyboard.press("Control+z");
  await expect.poll(() => shownDoc(page)).toBe(MERE);
  await findField(page).fill("E");
  await expect(counter(page)).toHaveText("? of 3");
  await expect.poll(() => highlighted(page)).toEqual(["E", "E", "E"]);

  // Accented letters are found by typing them, in either case.
  await findField(page).fill("è");
  await expect(counter(page)).toHaveText("? of 1");
  await findOption(page, "Match case").uncheck();
  await expect(counter(page)).toHaveText("? of 2");
  await expect.poll(() => highlighted(page)).toEqual(["è", "È"]);

  // A regular expression is unchanged: `.` takes an accented letter.
  await findOption(page, "Regex").check();
  await findField(page).fill("m.re");
  await expect(counter(page)).toHaveText("? of 4");
});

/** Two exact `e`s, at 2 and 9, among accented ones (see below). */
const SKIP = "é e é e\u0301 e é\n";
const EXACT = [2, 9];

test("Next and Previous skip an accented e, counted and past the counter's cap", async ({
  page,
}) => {
  await opened(page, SKIP);
  await page.keyboard.press("Control+f");
  await findField(page).fill("e");
  // The e at 6 has its accent after it, as a code point of its own.
  await expect(counter(page)).toHaveText("? of 2");
  await expect.poll(() => highlighted(page)).toEqual(["e", "e"]);
  for (const nth of [0, 1, 0]) {
    await page.keyboard.press("Enter");
    await expectSelected(page, EXACT[nth], "e");
    await expect(counter(page)).toHaveText(`${nth + 1} of 2`);
  }
  for (const nth of [1, 0, 1]) {
    await page.keyboard.press("Shift+Enter");
    await expectSelected(page, EXACT[nth], "e");
    await expect(counter(page)).toHaveText(`${nth + 1} of 2`);
  }
  // F3 and Shift+F3, and the buttons, the same.
  await page.keyboard.press("F3");
  await expectSelected(page, EXACT[0], "e");
  await findButton(page, "Next").click();
  await expectSelected(page, EXACT[1], "e");
  await findButton(page, "Previous").click();
  await expectSelected(page, EXACT[0], "e");
  await page.keyboard.press("Shift+F3");
  await expectSelected(page, EXACT[1], "e");
});

test("past the counter's cap, Next and Previous are CodeMirror's commands, and skip an accented e too", async ({
  page,
}) => {
  // 1,100 lines of an e between two é: 1,100 matches.
  const LINE = "é e é\n";
  const text = LINE.repeat(1100);
  await opened(page, text);
  await page.keyboard.press("Control+f");
  await findField(page).fill("e");
  await expect(counter(page)).toHaveText("? of 1,000+");
  await page.keyboard.press("Enter");
  await expectSelected(page, 2, "e");
  await page.keyboard.press("F3");
  await expectSelected(page, LINE.length + 2, "e");
  await page.keyboard.press("Shift+F3");
  await expectSelected(page, 2, "e");
  // Round the start, to the last line's.
  await page.keyboard.press("Shift+F3");
  await expectSelected(page, text.length - LINE.length + 2, "e");
  await page.keyboard.press("F3");
  await expectSelected(page, 2, "e");
  expect(new Set(await highlighted(page))).toEqual(new Set(["e"]));
  // Replace takes the selected match, and goes on to the next.
  await replaceField(page).fill("x");
  await findButton(page, "Replace").click();
  await expect.poll(() => shownDoc(page)).toBe(`é x é\n${LINE.repeat(1099)}`);
  await expectSelected(page, LINE.length + 2, "e");
});

/** `café` three ways: é as one code point, as e and U+0301, and no accent. */
const SPLIT = "café cafe\u0301 cafe\n";
const ONE = 0;
const TWO = 5;
const NONE = 11;

test("an accent typed as a code point of its own after the letter: the same letter, so café finds it either way and cafe never does", async ({
  page,
}) => {
  await opened(page, SPLIT);
  await page.keyboard.press("Control+f");

  // cafe: only the one with no accent. In `cafe` and U+0301 a match would
  // end between the e and its accent, inside a character.
  await findField(page).fill("cafe");
  await expect(counter(page)).toHaveText("? of 1");
  await expect.poll(() => highlighted(page)).toEqual(["cafe"]);
  await page.keyboard.press("Enter");
  await expectSelected(page, NONE, "cafe");
  await findOption(page, "Whole word").check();
  await expect(counter(page)).toHaveText("1 of 1");
  await findOption(page, "Whole word").uncheck();

  // e: the same, only the one with no accent.
  await findField(page).fill("e");
  await expect(counter(page)).toHaveText("? of 1");

  // café, typed with é as one code point, or as e and U+0301: both.
  // The second time, the match the first time left selected is one of them.
  for (const [typed, place] of [
    ["café", "?"],
    ["cafe\u0301", "2"],
  ]) {
    await findField(page).fill(typed);
    await expect(counter(page), typed).toHaveText(`${place} of 2`);
    await expect.poll(() => highlighted(page), typed).toEqual(["café", "cafe\u0301"]);
    await page.keyboard.press("Enter");
    await expectSelected(page, ONE, "café");
    await page.keyboard.press("Enter");
    await expectSelected(page, TWO, "cafe\u0301");
    await expect(counter(page), typed).toHaveText("2 of 2");
  }
  // In capitals, with Match case off; not with it on.
  await findField(page).fill("CAFÉ");
  await expect(counter(page)).toHaveText("2 of 2");
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("No results");
  await findOption(page, "Match case").uncheck();

  // The accent by itself: part of its letter's character, so nothing.
  await findField(page).fill("\u0301");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);

  // Replace on the match that is e and U+0301 replaces the whole of it,
  // and Replace All the rest of what was counted.
  await findField(page).fill("café");
  await replaceField(page).fill("tea");
  await findField(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expectSelected(page, TWO, "cafe\u0301");
  await expect(counter(page)).toHaveText("2 of 2");
  // It goes on to the next match, round the end: the first.
  await findButton(page, "Replace").click();
  await expect.poll(() => shownDoc(page)).toBe("café tea cafe\n");
  await expectSelected(page, ONE, "café");
  await expect(counter(page)).toHaveText("1 of 1");
  await findButton(page, "Replace All").click();
  await expect.poll(() => shownDoc(page)).toBe("tea tea cafe\n");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);
  expect((await activeTab(page)).undo).toBe(2);
});

test("the count in pieces finds what one pass does, with accents at the ends of lines and pieces", async ({
  page,
}) => {
  // e, then é, then e and U+0301; a line that starts with an accent alone;
  // capitals; and an é by itself. Repeated, so that pieces end all over.
  const block = ["e é e\u0301", "\u0301e", "É e E", "é", ""].join("\n");
  const text = block.repeat(40);
  await opened(page, text);
  /** Where an exact e or E is, in one block, with Match case off and on. */
  const off = [0, 8, 12, 14];
  const on = [0, 8, 12];
  for (const [spec, inBlock] of [
    [{ search: "e" }, off],
    [{ search: "e", caseSensitive: true }, on],
    [{ search: "e", wholeWord: true }, off],
  ] as [QuerySpec, number[]][]) {
    const expected = Array.from({ length: 40 }, (_, i) =>
      inBlock.map((at): [number, number] => [i * block.length + at, i * block.length + at + 1]),
    ).flat();
    for (const piece of [1, 7, 30, 500]) {
      const counts = await twoCounts(page, spec, piece);
      expect(counts.pass, JSON.stringify(spec)).toEqual(expected);
      expect(counts.pieces, `${JSON.stringify(spec)} in pieces of ${piece}`).toEqual(expected);
    }
  }
});

// ------------------------------------------------- upper and lower case

/** Capital sigmas inside and at the end of a word, and an accented `ό`. */
const GREEK = "ΚΟΣΜΟΣ κοσμος κόσμος\n";

test("Match case off lowers the document a letter at a time, as before: κοσ finds the ΚΟΣ of ΚΟΣΜΟΣ, and Replace All replaces what was counted", async ({
  page,
}) => {
  // @codemirror/search lowers each letter of the document by itself, so
  // the capital sigma of ΚΟΣ is σ, though ΚΟΣ lowered as a whole, with its
  // sigma last, is κος. Its accented ό keeps κόσμος out.
  await opened(page, GREEK);
  await replacing(page, "κοσ", "x");
  await expect(counter(page)).toHaveText("? of 2");
  await expect.poll(() => highlighted(page)).toEqual(["ΚΟΣ", "κοσ"]);
  await findField(page).focus();
  await page.keyboard.press("Enter");
  await expectSelected(page, 0, "ΚΟΣ");
  await expect(counter(page)).toHaveText("1 of 2");

  await findButton(page, "Replace All").click();
  await expect.poll(() => shownDoc(page)).toBe("xΜΟΣ xμος κόσμος\n");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => shownDoc(page)).toBe(GREEK);

  // With Match case on, only the lower-case one.
  await findOption(page, "Match case").check();
  await expect(counter(page)).toHaveText("? of 1");
  await expect.poll(() => highlighted(page)).toEqual(["κοσ"]);
  await findOption(page, "Match case").uncheck();

  // σ finds both capital sigmas of ΚΟΣΜΟΣ, the last one too, and each σ;
  // not ς, a letter of its own, as before.
  await findField(page).fill("σ");
  await expect(counter(page)).toHaveText("? of 4");
  await expect.poll(() => highlighted(page)).toEqual(["Σ", "Σ", "σ", "σ"]);
});

/**
 * Each of `specs`' matches in the shown editor, as [from, to]: by `Query`,
 * and by @codemirror/search's own SearchQuery, which `Query` extends, with
 * no test, keeping only the matches it marks `precise`.
 */
function bothWays(page: Page, specs: QuerySpec[]) {
  return page.evaluate(
    async ({ urls, specs }) => {
      const { Query } = (await import(urls.search)) as typeof import("../src/editor/search.ts");
      const { viewIn } = (await import(urls.codemirror)) as typeof import("../src/editor/codemirror.ts");
      const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
        (element) => element.style.display !== "none",
      );
      const view = host && viewIn(host)?.view;
      if (!view) throw new Error("no editor is shown");
      const SearchQuery = Object.getPrototypeOf(Query) as typeof import("@codemirror/search").SearchQuery;
      return specs.map((spec) => {
        const ours: [number, number][] = [];
        const cursor = new Query(spec).getCursor(view.state);
        for (let next = cursor.next(); !next.done; next = cursor.next()) {
          ours.push([next.value.from, next.value.to]);
        }
        const theirs: [number, number][] = [];
        const plain = new SearchQuery({ ...spec, literal: true }).getCursor(view.state);
        for (let next = plain.next(); !next.done; next = plain.next()) {
          const { from, to, precise } = next.value as { from: number; to: number; precise?: boolean };
          if (precise) theirs.push([from, to]);
        }
        return { spec, ours, theirs };
      });
    },
    { urls: { search: "/src/editor/search.ts", codemirror: "/src/editor/codemirror.ts" }, specs },
  );
}

test("on text with no accents, a plain search finds what CodeMirror's own search replaces, with Match case and Whole word on and off", async ({
  page,
}) => {
  // Greek with capital sigmas inside, at the end of and alone as words;
  // German's ß and its capital ẞ; Turkish's dotless ı. Nothing here has an
  // accent or a compatibility form, so exact letters change nothing.
  await opened(
    page,
    "ΚΟΣΜΟΣ κοσμος ΚΟΣ κος ΟΔΟΣ Σ σ ς ΣΜ σμ ΑΣΑ ασα\nstraße STRASSE Straẞe ı I i Iı\n",
  );
  const searches = [
    "κοσ", "ΚΟΣ", "κος", "Σ", "σ", "ς", "οσ", "ΟΣ", "ος", "ΣΜ", "σμ", "ΑΣ", "ασα",
    "ß", "ẞ", "ss", "ı", "I", "i", "straße", "STRAẞE",
  ];
  const specs = searches.flatMap((search) =>
    [false, true].flatMap((caseSensitive) =>
      [false, true].map((wholeWord): QuerySpec => ({ search, caseSensitive, wholeWord })),
    ),
  );
  const found = await bothWays(page, specs);
  for (const { spec, ours, theirs } of found) {
    expect(ours, JSON.stringify(spec)).toEqual(theirs);
  }
  // Among them, κοσ finds the ΚΟΣ of ΚΟΣΜΟΣ, κοσ, and ΚΟΣ as a word.
  expect(found[0].ours).toEqual([
    [0, 3],
    [7, 10],
    [14, 17],
  ]);
  // Most of them find something, so the two are compared on matches.
  expect(found.filter(({ ours }) => ours.length > 0).length).toBeGreaterThan(specs.length / 2);
});

// ------------------------------------------------------ the 5 MB file

/**
 * `spec`'s matches in the shown editor, all at once: by the counter's
 * `Count`, which stops past its cap, or with `pass` by one pass of the
 * query's cursor over every match. The time it took, and what it found.
 */
function countAll(page: Page, spec: QuerySpec, pass = false) {
  return page.evaluate(
    async ({ urls, spec, pass }) => {
      const { Count, Query } = (await import(urls.search)) as typeof import("../src/editor/search.ts");
      const { viewIn } = (await import(urls.codemirror)) as typeof import("../src/editor/codemirror.ts");
      const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
        (element) => element.style.display !== "none",
      );
      const view = host && viewIn(host)?.view;
      if (!view) throw new Error("no editor is shown");
      const query = new Query(spec);
      const start = performance.now();
      if (pass) {
        let found = 0;
        const cursor = query.getCursor(view.state);
        for (let next = cursor.next(); !next.done; next = cursor.next()) found += 1;
        return { ms: Math.round(performance.now() - start), found, capped: false };
      }
      const count = new Count(view.state, query);
      count.run(1e9);
      return {
        ms: Math.round(performance.now() - start),
        found: count.found.length,
        capped: count.capped,
      };
    },
    { urls: { search: "/src/editor/search.ts", codemirror: "/src/editor/codemirror.ts" }, spec, pass },
  );
}

test("in the 5 MB file: Replace All of e with E, Match case on, leaves nothing counted or highlighted, and the count still runs a piece at a time", async ({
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
  // Accented letters, each one code point, and no e with an accent of its
  // own after it: so every e is a match.
  expect(text).toContain("é");
  expect(/e\p{M}/u.test(text)).toBe(false);
  const every = text.split("e").length - 1;
  await opened(page, text);
  await replacing(page, "e", "E", true);
  await expect(counter(page)).toHaveText("? of 1,000+");
  const spec: QuerySpec = { search: "e", caseSensitive: true };
  const countBefore = await countAll(page, spec);
  const passBefore = await countAll(page, spec, true);

  // The click's own task: CodeMirror's Replace All, and the view's update.
  const replaceAll = await findButton(page, "Replace All").evaluate((button: HTMLElement) => {
    const start = performance.now();
    button.click();
    return Math.round(performance.now() - start);
  });
  // Then, until the counter has its answer (or 20 s): the longest the
  // page went without running a task of its own, which a count read in
  // one task would make 130 ms and more (src/editor/search.ts, "Next and
  // previous"); and how long the answer took, its pause of 200 ms in.
  const after = await counter(page).evaluate(
    (element) =>
      new Promise<{ text: string | null; ms: number; longestGap: number }>((resolve) => {
        const start = performance.now();
        let last = start;
        let longestGap = 0;
        const tick = () => {
          const now = performance.now();
          longestGap = Math.max(longestGap, now - last);
          last = now;
          if (element.textContent === "No results" || now - start > 20_000)
            resolve({
              text: element.textContent,
              ms: Math.round(now - start),
              longestGap: Math.round(longestGap),
            });
          else setTimeout(tick, 0);
        };
        setTimeout(tick, 0);
      }),
  );
  const countAfter = await countAll(page, spec);
  const report = {
    every,
    "Replace All, the click's task (ms)": replaceAll,
    "count before, all at once": countBefore,
    "every match before, one pass of the cursor": passBefore,
    "count after, all at once": countAfter,
    "the counter's answer after Replace All": after,
    "a count with no match, all at once (zzzqqq)": await countAll(page, { search: "zzzqqq" }),
  };
  console.log(`[${testInfo.project.name}] Replace All of e with E in the 5 MB file:\n${JSON.stringify(report, null, 2)}`);

  // Every match the cursor finds is one Replace All replaces.
  expect(passBefore.found).toBe(every);
  expect(after.text).toBe("No results");
  await expect(counter(page)).toHaveText("No results");
  await expect.poll(() => highlighted(page)).toEqual([]);
  expect(countAfter).toEqual(expect.objectContaining({ found: 0, capped: false }));
  expect(await shownDoc(page)).toBe(text.split("e").join("E"));
});
