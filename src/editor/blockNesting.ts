// Block nesting, capped, for the CodeMirror engine. Only
// codemirror.ts uses this file.
//
// The crash. @lezer/markdown (1.8.1) parses blocks without recursion, and
// makes each container block (a quote, a list, a list item) a Tree of its
// own (CompositeBlock.toTree), with the blocks inside it as children. So a
// line of 20,000 `>`s parses, in about 60 ms in Node, into a tree 20,001
// levels deep: @lezer/common's buildTree flattens a tree past 2,500 levels
// (CutOff.Depth), but these trees are nested one in the next, not built in
// one go. Then what reads the tree with a call per level overflows the call
// stack: @lezer/highlight's highlighter (HighlightBuilder.highlightRange),
// which CodeMirror catches and logs as "CodeMirror plugin crashed", and
// live preview's tables (livePreview/tables.ts, visit), whose state field
// then throws on every edit there, so typing changes nothing. Measured on
// the e2e harness (2026-11-17), a document whose third line is N levels:
// - quotes (`>` N times, then ` a`): Chromium 156 logs the crash at 20,000
//   and a click on the line and one typed character leave the document
//   unchanged; WebKit 27.2 logs the crash at 20,000 and takes the typing.
//   Both open 4,000 without an error.
// - lists (`- ` or `1. ` N times, then `a`), two levels each: Chromium logs
//   the crash at 3,000, WebKit at 20,000. 20,000 took 3.3 s to open in
//   Chromium and 2.1 s in WebKit.
// - 20,000 quotes inside a ```md fence: the fence's parser is another
//   MarkdownParser (@codemirror/language-data's, which is lang-markdown's
//   markdown() with its defaults), and both browsers log the crash.
// - The export highlights a ```md fence with that parser and
//   @lezer/highlight's highlightCode (look.ts, codeRuns), which recurses
//   once per level too: renderExport() rejected with the RangeError, so
//   nothing was exported, for 20,000 quotes or list levels in a fence in
//   both browsers, and for 3,000 list levels in Chromium (2026-11-19).
//
// The cap. Blocks nest at most MAX_BLOCK_NESTING levels, a list level
// counting two (the list and its item), as the tree has them. The block
// parsers that open containers, Blockquote, BulletList and OrderedList,
// decline a line that would go deeper, and the parser goes on to the next
// one, ending with a paragraph: the line's marks past the cap are its text,
// every character of it in the document and shown as typed. So the preview
// shows more of the source there, never less, and no document has text
// hidden or dropped by it. A list's further items are siblings of the
// first, a level that already exists, and are never declined. 100 is
// markdown-it's default for the same protection (`maxNesting`, "Internal
// protection, recursion limit": src/presets/default.ts at a8c00d47, MIT),
// which counts a quote, a list and a list item a level each as this does
// (src/parser_block.ts, tokenize; StateBlock.push). Past it, markdown-it
// drops the rest of the block, where this keeps it as text. Hand-written
// markdown nests a few levels: a list in a list in a quote is five.
//
// Where. Every block parse of a MarkdownParser starts in its createParse,
// and the parse it makes reads the parser's `blockParsers` list at the
// start of each block. capBlockNesting() wraps createParse on
// MarkdownParser's prototype, so every parser in the page is capped: the
// editor's own, a ```md fence's, and any configure() makes later. The first
// time a parser starts a parse, the wrapper replaces the three in its list
// with capped ones, as configure() does for an extension's block parser of
// the same name. A parser configure() makes from a capped one starts with
// the capped parsers, and they aren't wrapped twice. The cap counts a
// block's depth with BlockContext's `depth` and `parentType()`, both public
// API.
//
// What this leans on, checked against @lezer/markdown 1.8.1 (the newest;
// pnpm-lock.yaml pins it): `createParse` and the parser names are public
// API (the names are the ones a MarkdownConfig's `remove`, `before` and
// `after` take); `blockNames` and `blockParsers` are not (they are
// @internal, so missing from index.d.ts), though they are how the
// package's own configure() reads and replaces a block parser by name. If
// an upgrade renames them, every parse throws a TypeError here, and every
// e2e test fails; if it renames the block parsers, nothing is capped, and
// e2e/blockNesting.spec.ts fails.
//
// Reuse check (2026-11-17):
// - @lezer/markdown has no nesting limit. A MarkdownConfig can replace a
//   block parser by name, but the built-in ones aren't exported, so a
//   replacement couldn't hand the line back to them, and rewriting them
//   needs the parser's internals (a list item's `blankFirstLine`,
//   `startContext`). A config also reaches only the parser it is given to:
//   language-data makes the ```md fence's in its load(), with no way to
//   pass one in. Its issue tracker has no report of this overflow
//   (searched lezer-parser/markdown, and the codemirror and lezer-parser
//   organisations for the error text; the reports found are about other
//   languages and the view).
// - @lezer/common's depth cut-off, above, applies within one buildTree.
// - @lezer/highlight (1.2.5, the newest) recurses once per level, with no
//   limit; @codemirror/lang-markdown and @codemirror/language pass the
//   parser through and have no limit of their own.
// - MarkText's packages/desktop has no CodeMirror 6 or Lezer code
//   (codemirror.ts, the reuse check at the top).
// Not done: making each reader that recurses per level iterative instead.
// Those outside this repository can't be changed, and a tree thousands of
// levels deep is slow to work with: 20,000 list levels parsed in about
// 1.7 s in Node, where the capped parse takes about 10 ms.
//
// Cost: three look-ups when a parser first starts a parse, then one
// comparison each time one of the three is tried, at the start of a block,
// and a parentType() call there one level short of the cap. Documents that
// nest less deeply than the cap parse into the same trees as before. The
// 5 MB benchmark file parsed into the same tree with and without the cap,
// in times within each other's spread: medians of 548 to 981 ms with it
// and 592 to 974 ms without, five runs of seven parses each (Node 24,
// 2026-11-17, with other builds running).
import { markdownLanguage } from "@codemirror/lang-markdown";

import { MAX_BLOCK_NESTING } from "./limits.ts";

/** @lezer/markdown's BlockContext, as far as this file reads it. */
interface BlockContext {
  /** The open blocks around the line's next block, the Document included. */
  readonly depth: number;
  /** The innermost open block's type. */
  parentType(): { readonly name: string };
}

/** A block parser: false to decline the line, as @lezer/markdown's are. */
type BlockParse = (cx: BlockContext, line: unknown) => boolean | null;

/** @lezer/markdown's MarkdownParser, likewise. */
interface BlockParser {
  readonly blockNames: readonly string[];
  readonly blockParsers: (BlockParse | undefined)[];
  createParse: (this: BlockParser, ...args: unknown[]) => unknown;
  [CAPPED]?: true;
}

/**
 * The block parsers that open containers, and the list type each opens
 * with its item, if any: its further items open only an item.
 */
const OPENERS: readonly [name: string, list: string | null][] = [
  ["Blockquote", null],
  ["BulletList", "BulletList"],
  ["OrderedList", "OrderedList"],
];

/** Set on a prototype capBlockNesting() has wrapped. */
const CAPPED = Symbol.for("anothermd.blockNestingCapped");

/** The parsers whose block parsers are capped. */
const cappedParsers = new WeakSet<BlockParser>();

/** The capped block parsers. */
const cappedParses = new WeakSet<BlockParse>();

/**
 * `parse`, the block parser that opens `list` or a quote, declining a line
 * where what it opens would nest past MAX_BLOCK_NESTING.
 */
function capped(parse: BlockParse, list: string | null): BlockParse {
  const result: BlockParse = (cx, line) => {
    // The blocks around what it would open, the Document not counted. A
    // quote, and a further item in the innermost list, open one level; a
    // new list opens two. A further item never needs room: its list's
    // first item, one level deeper than the list, fitted.
    const around = cx.depth - 1;
    if (around >= MAX_BLOCK_NESTING) return false;
    if (
      list !== null &&
      around + 2 > MAX_BLOCK_NESTING &&
      cx.parentType().name !== list
    )
      return false;
    return parse(cx, line);
  };
  cappedParses.add(result);
  return result;
}

/** Cap the block parsers of `parser` that open containers, once. */
function capParser(parser: BlockParser): void {
  if (cappedParsers.has(parser)) return;
  cappedParsers.add(parser);
  const { blockNames, blockParsers } = parser;
  for (const [name, list] of OPENERS) {
    const i = blockNames.indexOf(name);
    const parse = blockParsers[i];
    if (parse && !cappedParses.has(parse)) blockParsers[i] = capped(parse, list);
  }
}

/**
 * Cap how deep every markdown parser in the page nests blocks. See the top
 * of this file. Calling it again changes nothing.
 */
export function capBlockNesting(): void {
  const parser = Object.getPrototypeOf(markdownLanguage.parser) as BlockParser;
  if (parser[CAPPED]) return;
  const { createParse } = parser;
  parser.createParse = function (...args) {
    capParser(this);
    return createParse.apply(this, args);
  };
  parser[CAPPED] = true;
}
