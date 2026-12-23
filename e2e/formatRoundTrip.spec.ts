import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openHarness } from "./format.ts";

// The formatting commands over the bench corpus, the feature document and
// text made of what looks like marks and isn't (src/editor/formatCheck.ts
// has the two properties and what they leave out):
// 1. An action at a selection that has none of its format, pressed
//    again, gives back the original text, character for character: at
//    once, and after an undo and a redo of the first press.
// 2. No press deletes anything but marks: never the user's own `*`,
//    `1999.` or `#`, as the tree reads them.
// Each file's text goes in as the file has it, so the CRLF fixture's line
// breaks are split as the editor splits them. What an action does in the
// editor itself is e2e/formatInline.spec.ts's, formatBlocks.spec.ts's and
// formatLookalikes.spec.ts's.

const root = join(import.meta.dirname, "..", "bench");
const FILES = [
  ...readdirSync(join(root, "corpus"))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => join("corpus", name)),
  "feature.md",
];

/** Selections tried per action, in each file. */
const PLACES = 250;

/**
 * Text that looks like marks where it isn't, by CommonMark: literal `*`,
 * `**`, `_` and `~` that a press's marks could pair with, list markers on
 * a paragraph's later lines, and code that starts like a heading or an
 * item.
 */
const LOOKALIKES = [
  "The area is 5*3 square metres, and 5**2 is 25.",
  "Call f(*x) here, or g(**y) there.",
  "Glob a**b path, a range a~~b here, and a~b too.",
  "A snake_case_name, __init__ and a*(b)*c stay as typed.",
  "Two backticks `` and one ` stay; so do a stray ] and [, and \\*.",
  "**Bold** and *italic* and ~~gone~~ and `code` are marks.",
  "",
  "It was founded in",
  "1999. It grew fast.",
  "We met on",
  "3) Friday.",
  "",
  "> a",
  "> 2. b",
  "",
  "- a",
  "  2020. b",
  "",
  "para",
  "",
  "    # install deps",
  "    2. step",
  "    > quoted",
  "",
  "****",
  "",
  "Title",
  "=====",
  "",
  "A line # with hashes #",
  "## Real heading ##",
  "",
  "| a*b | c~~d |",
  "| --- | --- |",
  "| 1*2 | x_y_z |",
  "",
  "<div>",
  "*not* touched",
  "</div>",
  "",
  "1. one",
  "   2) not a marker",
  "- [ ] task *a",
  "- [x]done",
  "",
].join("\n");

/** Selections tried per action in it. */
const LOOKALIKE_PLACES = 1500;

test("each action, at many selections that have none of its format and then again, gives back the text, after an undo and a redo too; and no press deletes anything but marks", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const errors = await openHarness(page);
  expect(FILES.length).toBeGreaterThan(15);
  const totals: Record<string, { added: number; other: number; pairs: number }> = {};
  const failures: string[] = [];
  const inputs = FILES.map((file) => ({
    file,
    text: readFileSync(join(root, file), "utf8"),
    places: PLACES,
  }));
  inputs.push({ file: "lookalikes", text: LOOKALIKES, places: LOOKALIKE_PLACES });
  for (const [index, { file, text, places }] of inputs.entries()) {
    const results = await page.evaluate(
      ({ text, seed, places }) => window.harness.formatRoundTrips(text, seed, places),
      { text, seed: index + 1, places },
    );
    for (const [action, result] of Object.entries(results)) {
      const total = (totals[action] ??= { added: 0, other: 0, pairs: 0 });
      total.added += result.added;
      total.other += result.other;
      total.pairs += result.pairs;
      failures.push(...result.failures.map((failure) => `${file}: ${failure}`));
    }
  }
  expect(failures).toEqual([]);
  // The check checked something: every action was tried at thousands of
  // selections, and all but normal text, which only takes a heading off,
  // put its marks in at hundreds of them and was pressed again.
  expect(Object.keys(totals)).toHaveLength(16);
  for (const [action, total] of Object.entries(totals)) {
    expect(total.added + total.other + total.pairs, action).toBe(
      PLACES * FILES.length + LOOKALIKE_PLACES,
    );
    expect(total.pairs, action).toBeGreaterThan(300);
    if (action === "paragraph") expect(total.added, action).toBe(0);
    else expect(total.added, action).toBeGreaterThan(1000);
  }
  test.info().annotations.push({
    type: "round trips",
    description: Object.entries(totals)
      .map(([action, total]) => `${action} ${total.added}`)
      .join(", "),
  });
  expect(errors).toEqual([]);
});
