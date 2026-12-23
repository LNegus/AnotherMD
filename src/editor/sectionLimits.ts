// The parse limits, for the CodeMirror engine: an inline
// section too long, or with too many marks, to read quickly isn't read
// for inline markdown, so it shows as plain source. Only codemirror.ts
// uses this file; the numbers are limits.ts's.
//
// Why. @lezer/markdown (1.8.1) reads an inline section (a paragraph, a
// heading or a table cell) in one go, when the block parser reaches its
// end: the parse can stop between blocks and between lines, so typing and
// scrolling go on while the rest of a document is parsed, but not inside
// one section's inline content. And that read is quadratic for some
// inputs, because what matches one mark scans the marks and pieces before
// it in the section (`InlineContext.parts`): an emphasis closer scans back
// for its opener (resolveMarkers), a `]` for its `[` (LinkEnd), and each
// link found marks every `[` before it; an autolink inside a `[` asks
// whether one is open (hasOpenLink), and an unmatched run of backticks
// scans to the section's end for its partner. A section is parsed again
// on every key typed in it, so a long one held each key:
// - A paragraph of tens of thousands of `*` or `_` took 0.2 to
//   3 s a parse, and so a key, in Node, and 0.65 to 4.6 s a key in the
//   browsers.
// - One line of URLs each ended by a `]` (`[x ` then `http://
//   a.b/] ` repeated, 100,000 characters) took 367 to 627 ms a key.
// - One line of 100,000 `&lt;` (400,000 characters) parsed in
//   50 ms but took 25 s to draw in WebKit, with 100,000 entities to draw;
//   93 to 215 ms a key in both browsers.
// - Typing deep in a paragraph of a million characters with a
//   link on each line: the parser's own reparse of the paragraph took 64
//   to 817 ms a key, and live preview's reading of it for link tails up to
//   74 ms (livePreview/linkTails.ts, farSpans).
//
// The limits. A section longer than MAX_SECTION_LENGTH characters, or
// with more than MAX_SECTION_MARKS marks (MARKS: `*`, `_`, `~`, `^`, a
// backtick, `[`, `]`, `<`, `&` and `\`), parses to no inline nodes at
// all: neither the highlighter nor live preview has anything in it to
// colour, hide or draw, and it is the text as typed. Its block is parsed
// as before (a heading is still a heading, a list item still a list item),
// and the parse is linear in its length, and can stop between its lines.
// The count is made again each time the section is parsed, so the section
// is read again once an edit brings it back under both. Every quadratic
// read above is a mark matched against the marks and pieces before it, so
// a limit on both bounds them; the numbers are limits.ts's, with how they
// were measured.
//
// Where, as inlineNesting.ts: MarkdownParser.parseInline is the one way
// @lezer/markdown reads a section's inline content, and limitSections()
// wraps it on MarkdownParser's prototype, so every markdown parser in the
// page has the limits: the editor's own, a ```md fence's, and any
// configure() makes later. The wrapper counts before it calls the parse,
// so it doesn't matter which of it and inlineNesting.ts's wraps the other.
//
// Reuse check (2026-11-30):
// - @lezer/markdown has no limit on a section's size or marks, and no
//   option to leave a section unread; a MarkdownConfig's inline parser
//   sees one character at a time, after the section has started, and can't
//   stop the delimiters already found from being matched. Its issue
//   tracker has no report of the quadratic matching (searched
//   lezer-parser/markdown's issues for quadratic, slow, performance,
//   resolveMarkers and hasOpenLink: #57 asks for a public open-link
//   getter, for another reason).
// - markdown-it, which the export uses, bounds its emphasis matching with
//   CommonMark's openers_bottom (15.0.3, dist/markdown-it.mjs,
//   balance_pairs: `openersBottom`), which @lezer/markdown's
//   resolveMarkers would need in its own code; that isn't reachable from
//   outside it.
// - @codemirror/lang-markdown and @codemirror/language pass the parser
//   through and have no limit of their own.
// - MarkText's packages/desktop has no CodeMirror 6 or Lezer code
//   (codemirror.ts, the reuse check at the top).
// No new dependency.
import { markdownLanguage } from "@codemirror/lang-markdown";

import { overSectionLimits } from "./limits.ts";

/** @lezer/markdown's MarkdownParser, as far as this file reads it. */
interface InlineParser {
  parseInline: (this: InlineParser, text: string, offset: number) => unknown[];
  [LIMITED]?: true;
}

/** Set on a prototype limitSections() has wrapped. */
const LIMITED = Symbol.for("anothermd.sectionsLimited");

/**
 * Leave every markdown parser in the page's inline sections over the
 * parse limits unread. See the top of this file. Calling it again changes
 * nothing.
 */
export function limitSections(): void {
  const parser = Object.getPrototypeOf(markdownLanguage.parser) as InlineParser;
  if (parser[LIMITED]) return;
  const { parseInline } = parser;
  parser.parseInline = function (text, offset) {
    return overSectionLimits(text) ? [] : parseInline.call(this, text, offset);
  };
  parser[LIMITED] = true;
}
