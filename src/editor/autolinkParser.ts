// GFM's bare autolinks in the editor's parser, read in one pass,
// for the CodeMirror engine. Only codemirror.ts uses this file: it gives
// linearAutolinks to markdown() as an extension.
//
// What it replaces, and why: @lezer/markdown's own Autolink parser, whose
// end rules read a long line again and again, so that opening a document
// with one such line held the page for seconds to minutes (autolinks.ts
// has the lines and the times). This one finds the same links, by the same
// rules, and makes the same URL node of each.
//
// How. A MarkdownConfig's inline parser that has the name of one the
// parser already has takes its place, at its place in the order
// (@lezer/markdown 1.8.1, MarkdownParser.configure: `inlineParsers[found] =
// spec.parse`). The package's documentation doesn't promise that. If an
// upgrade adds this one beside the first instead, the first still reads
// every link, and e2e/autolinks.spec.ts's long lines take their seconds
// again and fail.
//
// Only the editor's own parser is changed. A ```md fence's is another
// parser (@codemirror/language-data's, CommonMark), which has no bare
// autolinks.
import type { markdown } from "@codemirror/lang-markdown";

import { AUTOLINK_START, AutolinkEnds } from "./autolinks.ts";

/** @lezer/markdown's MarkdownExtension, which lang-markdown passes on. */
type MarkdownExtension = NonNullable<
  NonNullable<Parameters<typeof markdown>[0]>["extensions"]
>;

const START = new RegExp(AUTOLINK_START, "y");
const WORD = /\w/;

/**
 * Each inline section's AutolinkEnds, by its InlineContext: the parser
 * makes one context for a section and reads it from start to end.
 */
const sections = new WeakMap<object, AutolinkEnds>();

/**
 * @lezer/markdown's Autolink parser (dist/index.js, Autolink), with its
 * end rules replaced by autolinks.ts's.
 */
export const linearAutolinks: MarkdownExtension = {
  parseInline: [
    {
      name: "Autolink",
      parse(cx, _next, absolute) {
        const from = absolute - cx.offset;
        if (from && WORD.test(cx.text[from - 1])) return -1;
        START.lastIndex = from;
        const start = START.exec(cx.text);
        if (!start) return -1;
        let ends = sections.get(cx);
        if (!ends) sections.set(cx, (ends = new AutolinkEnds(cx.text)));
        const end = ends.end(start, () => cx.hasOpenLink);
        if (end < 0) return -1;
        cx.addElement(cx.elt("URL", absolute, end + cx.offset));
        return end + cx.offset;
      },
    },
  ],
};
