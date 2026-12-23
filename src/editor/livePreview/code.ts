// Live preview's code blocks. The mechanism, and the rule
// for which lines are being edited, are in index.ts. Node names are
// @lezer/markdown's. Highlighting a fenced block in its language is the
// parser's work, not this file's (codeLanguages.ts).
//
// What it draws:
// - Every line of a fenced code block (FencedCode), fences included, and of
//   an indented one (CodeBlock), gets the code block look: a background
//   across the line and code's font, on the lines being edited too. The
//   look, chosen on 2026-11-26: code's background, code's font
//   (`--anothermd-code-font`, src/themes.css) a little smaller than the
//   text's on closer lines, and the block's first and last lines with 6 px
//   rounded corners. The caret's line in a block keeps the block's
//   background.
// - Fences: reduced, not hidden. While no selection range touches any line
//   of a fenced block, the opening fence's backticks or tildes and info
//   string, and the closing fence, are hidden (from the fence's first
//   backtick or tilde to the end of its line), and each fence line is drawn
//   half a line tall, an empty strip of background: the block's top and
//   bottom padding, half a line of code. As soon as
//   a selection range touches any line of the block, fences included, both
//   fence lines show as text, at full size, with CodeMirror's highlighting:
//   the rule is the block's, not each line's, so the language can be read
//   and changed while the code is edited. Hiding the fence lines outright
//   would mean hiding their line breaks too, which a view plugin can't do
//   (index.ts): it would need a state field, and that can't see which lines
//   are drawn.
//   A fence line that holds something before the fence other than
//   indentation and a quote's `>`s, a list item's marker (`- ```js`), keeps
//   its full height, so the marker isn't cut off; its fence text is still
//   hidden.
//   An unclosed block, which runs to the end of its container or of the
//   document, has only its opening fence to reduce.
// - Nothing inside a code block is rendered: none of inline.ts's or
//   blocks.ts's syntax is hidden or styled there, so `**`, `[a](b)`, `# `,
//   `- [ ]` and `>` show as typed. The markdown parser makes no inline
//   nodes in a code block's text, and a block parsed in its language,
//   markdown included (```md), has that tree mounted as an overlay, which
//   the plugin's walk over the tree doesn't enter (@lezer/common: iterate()
//   enters only mounts that aren't overlays). In a blockquote, each line's
//   `>` is still the quote's, and hides as blocks.ts says.
//
// Work stays in the drawn lines (index.ts, Speed): the background goes on
// the lines of the block inside the drawn range only, and each fence is
// hidden and reduced only where it is drawn.
//
// Reuse check (2026-11-06; licences as published on npm):
// - @codemirror/* and @lezer/*: lang-markdown parses fences and their info
//   string (FencedCode, CodeMark, CodeInfo, CodeText) and nests the
//   language (codeLanguages.ts); nothing there draws a block or hides a
//   fence.
// - @retronav/ixora 0.3.3 (Apache-2.0; plugins/code-block.js): a view
//   plugin that gives each of a block's lines in the viewport a class, with
//   the first and last rounded, and hides its CodeMarks and CodeInfo while
//   no selection range overlaps the block, leaving the fence lines empty at
//   full height. The pattern is reused: the rule is the block's, and the
//   look is line classes. Not its code: it walks each block's subtree again
//   (`node.toTree()`), filters all the viewport's lines once per block, and
//   rebuilds on every selection change.
// - codemirror-live-markdown 0.5.1-alpha.1 (MIT; codeBlockField): a state
//   field that walks the whole tree on every change and every selection
//   change, and off the block replaces the whole block with a widget
//   highlighted by its bundled highlight.js (lowlight), not the language's
//   CodeMirror parser.
// - MarkText's packages/desktop (fef2717a): its CodeMirror 5 source mode
//   draws code blocks as text; Muya draws them as HTML. Taken from Muya:
//   the background colour and the corners' radius.
// So this is written here: about 60 lines of code.
import { Decoration } from "@codemirror/view";

import { TEXT, type ThemeSpec } from "../theme.ts";
import type { Builder, Handlers, SyntaxNode } from "./index.ts";

const CODE_LINE = Decoration.line({ class: "cm-lp-codeblock" });
/** A code line's text: see codeLines(). */
const CODE_TEXT = Decoration.mark({ class: "cm-lp-codeblock-text" });
const FIRST_LINE = Decoration.line({ class: "cm-lp-codeblock-first" });
const LAST_LINE = Decoration.line({ class: "cm-lp-codeblock-last" });
/** A line drawn half as tall, with what it holds hidden: also html.ts's. */
export const FENCE_LINE = Decoration.line({ class: "cm-lp-fence" });
const RADIUS = "6px";
/** Code's line height, a little closer than the text's. */
const CODE_LINE_HEIGHT = 1.55;
/** Half a line of code: a fence line's height off the block being edited. */
export const FENCE_HEIGHT = `${CODE_LINE_HEIGHT / 2}em`;

/**
 * Base theme rules for the classes above. The background is the theme's
 * (src/themes.css): in the dark theme a white wash, where the light one is a
 * grey. The code's colours are the highlight style's (../theme.ts).
 */
export const codeTheme: ThemeSpec = {
  ".cm-lp-codeblock": {
    fontFamily: "var(--anothermd-code-font)",
    fontSize: "0.82em",
    lineHeight: String(CODE_LINE_HEIGHT),
    backgroundColor: "var(--anothermd-code-block-bg)",
  },
  // The caret's line (../theme.ts) has a background of its own, from a
  // theme, which comes after this base theme: this rule names one more
  // class, so it wins.
  ".cm-activeLine.cm-lp-codeblock": {
    backgroundColor: "var(--anothermd-code-block-bg)",
  },
  ".cm-lp-codeblock-first": {
    borderTopLeftRadius: RADIUS,
    borderTopRightRadius: RADIUS,
  },
  ".cm-lp-codeblock-last": {
    borderBottomLeftRadius: RADIUS,
    borderBottomRightRadius: RADIUS,
  },
  // Half a line, whatever the line holds: of the text's (html.ts's end
  // tag's line) and of code's (a fence's), which is within a third of a
  // pixel of the padding wanted above and below a code block, 0.8 em of
  // its size. The font size isn't reduced instead, because WebKit draws no
  // font smaller than 9 px. What it holds is hidden or blank (a list
  // item's indentation), and clipped.
  ".cm-lp-fence": {
    height: `${Number(TEXT.lineHeight) / 2}em`,
    overflow: "hidden",
  },
  ".cm-lp-codeblock.cm-lp-fence": { height: FENCE_HEIGHT },
};

/**
 * The code block look on every line of `node` in the drawn range, and a
 * mark over each one's text, which looks like nothing. A line of code is
 * shorter than a line of text, and CodeMirror estimates the lines
 * it hasn't drawn from one line's height: the first short line of plain
 * text in view (@codemirror/view, measureTextSize). If that could be a
 * line of code at one time and a line of text at another, each change
 * would have it estimate every line again, all of a large document's,
 * which took a key in the 5 MB file 55 ms in WebKit and left the view
 * unsettled. Text inside a mark isn't plain to it, so its sample is always
 * a line of text, or a line it makes itself, as tall.
 */
function codeLines(node: SyntaxNode, b: Builder) {
  const to = Math.min(node.to, b.to);
  for (let pos = Math.max(node.from, b.from); pos <= to; ) {
    const line = b.doc.lineAt(pos);
    b.line(CODE_LINE, line.from);
    if (line.to > line.from) b.mark(CODE_TEXT, line.from, line.to);
    pos = line.to + 1;
  }
  // b.line() does nothing for a line outside the drawn range.
  b.line(FIRST_LINE, b.doc.lineAt(node.from).from);
  b.line(LAST_LINE, b.doc.lineAt(node.to).from);
}

/** Indentation and quote marks: what may come before a fence that's reduced. */
export const PLAIN_PREFIX = /^[ \t>]*$/;

/** Hide a fence, a CodeMark, to its line's end, and reduce its line. */
function reduceFence(mark: SyntaxNode, b: Builder) {
  // A fence ends its line: an opening fence's info string runs to the end,
  // and a closing fence has only spaces or tabs after it.
  const line = b.doc.lineAt(mark.from);
  if (line.to < b.from || line.from > b.to) return;
  b.hide(mark.from, line.to);
  if (PLAIN_PREFIX.test(b.doc.sliceString(line.from, mark.from)))
    b.line(FENCE_LINE, line.from);
}

export const code: Handlers = {
  CodeBlock: codeLines,
  FencedCode(node, b) {
    codeLines(node, b);
    if (b.editing(node.from, node.to)) return;
    // Its children: the opening CodeMark, then the CodeInfo, CodeText and
    // a quote's QuoteMarks, and the closing CodeMark if it has one.
    const open = node.firstChild;
    if (open?.name !== "CodeMark") return;
    reduceFence(open, b);
    const close = node.lastChild;
    if (close && close.from > open.from && close.name === "CodeMark")
      reduceFence(close, b);
  },
};
