import { expect, test } from "@playwright/test";
import { openHarness } from "./format.ts";

// No Strikethrough press makes a line a fenced code block
// (src/editor/formatInline.ts, "Escapes"), over many random presses in text
// whose lines start with the user's own `~` or `~~`: paragraphs and their
// later lines, quotes, list items and tasks, headings and tables
// (src/editor/formatCheck.ts, fenceChecks). Neither the press, nor the same
// press again on the tree alone, as after the file is opened again. A press
// that only puts marks in puts in nothing but `~` and the backslashes
// before the user's own `~`, and the same press again gives back the text.

/** Documents, and Strikethrough presses in each. */
const DOCUMENTS = 45;
const PLACES = 300;

test("no Strikethrough press, in thousands at random in text whose lines start with a ~, makes a line a code fence", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const errors = await openHarness(page);
  const result = await page.evaluate(
    ({ documents, places }) => window.harness.formatFenceChecks(1, documents, places),
    { documents: DOCUMENTS, places: PLACES },
  );
  test.info().annotations.push({
    type: "fence checks",
    description:
      `${result.carets} presses at a caret and ${result.selections} of a selection ` +
      `changed the text, ${result.escaped} with a backslash; ` +
      `${result.fences.length} made a fence`,
  });
  expect(result.fences.slice(0, 20)).toEqual([]);
  expect(result.failures.slice(0, 20)).toEqual([]);
  // The check checked something: most presses changed the text, and some
  // of them escaped a `~` of the user's.
  expect(result.carets + result.selections).toBeGreaterThan(DOCUMENTS * PLACES * 0.6);
  expect(result.escaped).toBeGreaterThan(100);
  expect(errors).toEqual([]);
});

// Three presses in a row, every way, in short texts whose lines start with
// a `~` (src/editor/formatCheck.ts, fenceTriples): at every selection;
// then at every selection of what that made, or with `~` or `~~` typed at
// every caret; then back at the first press's selection. The third can
// take the first press's marks off after the second put `~~` next to the
// `~` the first escaped; its backslash then stays, and no line opens a
// fence.

/** In a paragraph, a list item, a quote and on a paragraph's later line. */
const TEXTS = ["~5 min", "- ~5 x", "~~it's", "a\n~5 b", "~5 ~6", "> ~ab", "~a\n~b"];

test("no third Strikethrough press, after any first press and any second press or ~ typed, makes a line a code fence", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const errors = await openHarness(page);
  const result = await page.evaluate(
    (texts) => window.harness.formatFenceTriples(texts),
    TEXTS,
  );
  test.info().annotations.push({
    type: "three presses",
    description:
      `${result.firsts} first presses, ${result.sequences} sequences, ` +
      `${result.thirds} third presses changed the text; ${result.fences.length} made a fence`,
  });
  expect(result.fences.slice(0, 20)).toEqual([]);
  // The check checked something.
  expect(result.thirds).toBeGreaterThan(5_000);
  expect(errors).toEqual([]);
});
