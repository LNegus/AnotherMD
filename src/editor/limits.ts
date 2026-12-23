// The robustness guard's limits, for the CodeMirror
// engine: every number that decides when live preview gives up on a
// block and shows it as plain source, in one place. docs/
// KNOWN-LIMITATIONS.md ("Limits") gives each as a rule a user can
// follow, with its number; a change here changes that line too.
//
// Plain source is the text as typed, with nothing hidden or drawn. No
// limit changes the text itself, and the line under the cursor shows its
// syntax as it always does. Each limit is read again on every parse or
// build, so a block shows as plain source only while it is over the
// limit, and is drawn again once an edit brings it back under.
//
// - Nesting: inline content, and quotes and lists,
//   nest at most 100 levels; past that, the rest of the line is text
//   (inlineNesting.ts, blockNesting.ts).
// - Parsing: an inline section (a paragraph,
//   a heading or a table cell) longer than MAX_SECTION_LENGTH, or with
//   more than MAX_SECTION_MARKS marks, isn't read for inline markdown at
//   all (sectionLimits.ts).
// - Drawing: a line live preview would draw more than
//   MAX_LINE_PIECES pieces on is left as typed (livePreview/index.ts).
// - Waiting: a key waits at most MAX_KEY_WAIT_MS for
//   the parser to reach what it reads (waiting.ts, for markdownKeys.ts
//   and tableEdit.ts).
//
// How each number was measured, in both browsers, is at its declaration.
// The two nesting limits are older than the rest, and kept as they were.

/**
 * How many levels inline content nests before the rest is left as text
 * (inlineNesting.ts). markdown-it's default for the same protection.
 */
export const MAX_INLINE_NESTING = 100;

/**
 * How many levels quotes and lists nest, a list level counting two, before
 * the rest of the line is left as text (blockNesting.ts). markdown-it's
 * default for the same protection.
 */
export const MAX_BLOCK_NESTING = 100;

// The parse limits, measured (2026-11-30, by a benchmark on the e2e
// harness, Chromium 156 and WebKit 27.2, at 1-minute load averages of 4 to
// 5 with other runs going). A paragraph at both limits, on one
// line, of each of ten inputs that cost most per character: nested
// emphasis (`*_`...`a`...
// `_*`), `a* ` repeated, links, entities, URLs each ended by a `]`
// (sectionLimits.ts), URLs or emoji followed by 1,000 `]`, `![a](` with no
// spaces, bare URLs (no marks) and plain words.
// - Typing at its end, 12 keys each, keydown to the next frame: at most
//   31 ms at the 95th percentile in WebKit, medians 8 to 14 ms. In
//   Chromium, at most 38 ms, but for one input, emoji before 1,000 `]`,
//   whose first key took 81 ms (86 and 103 ms in two earlier runs) and
//   the other eleven 18 ms at most; in a fresh page the same edit took 8
//   to 16 ms, and 2 to 3 ms from the second.
// - Opening it held the page for at most 43 ms in WebKit and 34 ms in
//   Chromium; 40 such paragraphs, at most 99 and 103 ms.
// - Its parse alone, in Node 24: at most 13.5 ms (the `![a](` input,
//   whose destinations are read to the next space), and 7 ms or less for
//   the rest. At twice the marks the most is 23 ms, and at twice the
//   length 31 ms, which with what the page does around a parse would
//   take a busy machine past 50 ms a key.
// - One character or one mark past either limit, the same inputs as
//   plain source: at most 33 ms a key at the 95th percentile in WebKit
//   and 43 ms in Chromium.
// Documents are far inside them: the longest section of the 5 MB
// benchmark file is 1,055 characters with 16 marks, and of a long
// Markdown document of 48,930 characters, 2,465 characters with 72.

/**
 * The longest inline section, in characters (UTF-16 code units, line
 * breaks included), that is read for inline markdown (sectionLimits.ts).
 */
export const MAX_SECTION_LENGTH = 10_000;

/**
 * The most marks an inline section may have and be read for inline
 * markdown (sectionLimits.ts). A mark is one of MARKS.
 */
export const MAX_SECTION_MARKS = 1_000;

/**
 * The characters that count as marks: each can start or end a piece of
 * inline markdown that @lezer/markdown matches against the others in its
 * section (emphasis, strikethrough, subscript, superscript, code, links,
 * images, HTML, autolinks in `<>`, entities and escapes).
 */
export const MARKS = "*_~^`[]<&\\";

/**
 * The most pieces live preview draws on one line: hidden ranges, marks,
 * widgets and line styles (livePreview/index.ts). Measured in WebKit,
 * which draws slowest, with the same bench: one line of 1,000 bare URLs
 * (1,000 pieces) held the page for 19 ms as it opened, and one of 500
 * links (1,500 pieces) for 27 ms, against 25 s for a line of 100,000
 * entities. The parse limits keep a paragraph to about 1,500 pieces of
 * any one kind, so this is for a line of several kinds.
 */
export const MAX_LINE_PIECES = 2_000;

/**
 * The longest a key waits for the parser, in milliseconds, before it acts
 * on what has been parsed (waiting.ts): a figure chosen, not measured. With
 * the same bench, in the 5 MB benchmark file straight after it opened,
 * finding its last table now gives up after 102 ms in both browsers,
 * where it took 611 to 884 ms.
 */
export const MAX_KEY_WAIT_MS = 100;

/** MARKS by character code, for over(). */
const IS_MARK = new Uint8Array(128);
for (const mark of MARKS) IS_MARK[mark.charCodeAt(0)] = 1;

/**
 * Whether `text`, an inline section's, is over the parse limits: longer
 * than MAX_SECTION_LENGTH, or with more than MAX_SECTION_MARKS marks.
 * Reads at most MAX_SECTION_LENGTH characters.
 */
export function overSectionLimits(text: string): boolean {
  if (text.length > MAX_SECTION_LENGTH) return true;
  let marks = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 128 && IS_MARK[code] && ++marks > MAX_SECTION_MARKS) return true;
  }
  return false;
}
