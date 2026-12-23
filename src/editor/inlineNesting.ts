// Inline nesting, capped, for the CodeMirror engine. Only
// codemirror.ts uses this file.
//
// The crash. @lezer/markdown (1.8.1) parses a paragraph's inline content
// into Elements, nested as the markdown nests, without recursion
// (InlineContext.resolveMarkers), then writes them into a tree's buffer with
// two calls per level of nesting (Element.writeTo and Buffer.writeElements
// call each other). `**` 10,000 times, a word, and `**` 10,000 times again
// is 10,000 StrongEmphasis elements, one inside the next, and writing them
// overflows the call stack. The RangeError leaves the parse through whatever
// started it: mount(), so the document doesn't open; a paste or setMarkdown(),
// so the edit isn't applied; or the background parse, as an unhandled error.
// Measured on the e2e harness (2026-11-16), a paragraph of N levels:
// - emphasis in one run of marks (`**`...`a`...`**`, the case found first):
//   Chromium 156 throws at 10,000 levels and opens 2,000; WebKit 27.2
//   opens 10,000, takes 5.6 s over a click and one typed character there,
//   and throws at 20,000.
// - emphasis with a word per level (`*a *a ... a* a*`), strikethrough the
//   same way (`~~a ~~a ... a~~ a~~`) and images (`![![...a]]`): both
//   browsers throw at 20,000 levels and open 4,000.
// - the same paragraph inside a ```md fence: the fence's parser is another
//   MarkdownParser (@codemirror/language-data's, which is lang-markdown's
//   markdown() with its defaults), and it throws the same way.
// Short of the overflow such a tree is slow to work with: @lezer/common
// flattens a tree below 2,500 levels (buildTree, CutOff.Depth), and in a
// paragraph that deep a click and one typed character took 0.4 to 2.3 s.
//
// The cap. Inline content nests at most MAX_INLINE_NESTING levels. An
// element at the last level keeps its own marks and its other children that
// have no children (an EmphasisMark, an Escape, a link's URL), and loses the
// ones that have: what they covered is that element's plain text, with every
// character of it in the document and shown as typed. So the preview shows
// more of the source there, never less, and no document has text hidden or
// dropped by it. 100 is markdown-it's default for the same protection
// (`maxNesting`, "Internal protection, recursion limit": src/presets/
// default.ts at a8c00d47, MIT; its CommonMark preset uses 20), which also
// leaves content past the limit as text. Hand-written markdown nests a few
// levels: a link in bold in a table cell is three.
//
// Where. MarkdownParser.parseInline is the one way @lezer/markdown turns
// text into inline Elements: its paragraph, both heading, table cell and
// task parsers all call it on their parser (dist/index.js, the five
// `parser.parseInline(` calls) and write what it returns. capInlineNesting()
// wraps that method on MarkdownParser's prototype, so every parser in the
// page is capped: the editor's own, a ```md fence's, and any configure()
// makes later. The wrapper prunes what parseInline returned, level by level
// with no recursion, before anything writes it.
//
// What this leans on, checked against @lezer/markdown 1.8.1 (the newest;
// pnpm-lock.yaml pins it): `parseInline(text, offset): Element[]` is public
// API; `Element.children` is not (its declaration is @internal, so it is
// missing from index.d.ts), though it is how the package's own code reads
// an element's children. If an upgrade renames it, every parse throws a
// TypeError here, and e2e/inlineNesting.spec.ts fails with the rest.
//
// Reuse check (2026-11-16):
// - @lezer/markdown has no nesting limit, and no option, hook or extension
//   point that sees an inline section's finished Elements. A MarkdownConfig
//   inline parser sees one character at a time, before delimiters are
//   matched, and can't tell `*a* *b*` 1,000 times (no nesting) from 1,000
//   levels without matching them itself. Its issue tracker has no report of
//   this overflow (searched lezer-parser/markdown and the codemirror
//   organisation for the error text and for nesting).
// - @lezer/common's buildTree has the depth cut-off above, but it runs after
//   the write that overflows.
// - @codemirror/lang-markdown and @codemirror/language pass the parser
//   through and have no limit of their own.
// - MarkText's packages/desktop has no CodeMirror 6 or Lezer code
//   (codemirror.ts, the reuse check at the top).
// Not done: catching the RangeError and showing the document unparsed. How
// deep a stack can go depends on what called the parser, so the same
// document would open or not by the route it arrived, and a tree just short
// of the overflow is the slow one measured above.
//
// Cost: one pass over each inline section's elements. Over the 5 MB
// benchmark file's 41,475 sections that is 0.4 to 1.1 ms in all, of a parse
// of about 460 ms (Node 24, 2026-11-16, with other builds running).
//
// Not covered here: block nesting. `>` 20,000 times on one line parses
// (each block is a tree of its own), and then what reads the tree with a
// call per level overflows instead: @lezer/highlight's highlightRange
// ("CodeMirror plugin crashed") and livePreview/tables.ts. blockNesting.ts
// caps that; the two caps are independent.
import { markdownLanguage } from "@codemirror/lang-markdown";

import { MAX_INLINE_NESTING } from "./limits.ts";

/** @lezer/markdown's Element, as far as this file reads and writes it. */
interface InlineElement {
  /** Empty for a node with no children, and for a ready-made tree. */
  children: readonly InlineElement[];
}

/** @lezer/markdown's MarkdownParser, likewise. */
interface InlineParser {
  parseInline: (
    this: InlineParser,
    text: string,
    offset: number,
  ) => InlineElement[];
  [CAPPED]?: true;
}

/** Set on a prototype capInlineNesting() has wrapped. */
const CAPPED = Symbol.for("anothermd.inlineNestingCapped");

/**
 * Prune `elements`, an inline section's, to MAX_INLINE_NESTING levels: an
 * element at that level loses its children that have children. In place.
 */
function capNesting(elements: readonly InlineElement[]): void {
  // `level` is the elements `depth` levels down; from the second level on,
  // only those with children.
  let level = elements;
  for (let depth = 1; level.length > 0; depth++) {
    const below: InlineElement[] = [];
    for (const element of level)
      for (const child of element.children)
        if (child.children.length > 0) below.push(child);
    if (depth === MAX_INLINE_NESTING) {
      if (below.length > 0)
        for (const element of level)
          element.children = element.children.filter(
            (child) => child.children.length === 0,
          );
      return;
    }
    level = below;
  }
}

/**
 * Cap how deep every markdown parser in the page nests inline content. See
 * the top of this file. Calling it again changes nothing.
 */
export function capInlineNesting(): void {
  const parser = Object.getPrototypeOf(markdownLanguage.parser) as InlineParser;
  if (parser[CAPPED]) return;
  const { parseInline } = parser;
  parser.parseInline = function (text, offset) {
    const elements = parseInline.call(this, text, offset);
    capNesting(elements);
    return elements;
  };
  parser[CAPPED] = true;
}
