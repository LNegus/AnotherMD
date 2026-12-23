// CommonMark's reading of an inline link's tail, `(destination "title")`,
// where @lezer/markdown reads it differently. Live preview
// takes every range it hides or styles for a link from the syntax tree
// (inline.ts). This file never supplies such a range:
// it only says where the tree's reading can't be trusted, and there live
// preview draws less, so the text shows as typed.
//
// Two places:
// - A tail the tree has and CommonMark hasn't. @lezer/markdown 1.8.1's
//   destination reader accepts an unclosed `(` (`[x]((/u )`), and its
//   other rules are looser than commonmark.js 0.31.2's too: tabs around the
//   destination and title, a `(` inside a `(…)` title, `\x0b` or `\x0c` in
//   a bare destination, and `\\>` read as an escaped `>` inside `<…>`.
//   CommonMark then has no inline link there: `[x]` is a shortcut
//   reference, and the tail is text. treeTail() reads each tail the tree
//   has, and inline.ts draws the link as an inline one only if CommonMark's
//   tail ends where the tree's does. A tail longer than MAX_TAIL that
//   CommonMark is still reading at MAX_TAIL can't be told either way, so
//   that link shows as typed.
//   CommonMark reads a tail like that as text, which the tree doesn't, and
//   what it makes of it can reach past the tail: a `*` in it can pair with
//   one around the link (`*a [x]((/u* ) b*` shows its last `*`), and a
//   backtick or a `<` in it can open a code span or an autolink that ends
//   after it, around a link the tree has there. The same goes for a tail
//   the tree has after a link whose text CommonMark takes as the label of
//   the link before it (`[a][b][c](/u)` with only `c` defined links `b`,
//   and `(/u)` is text). So literalSpans() takes each such tail as running
//   on to the end of its paragraph, and live preview draws nothing there.
// - A tail CommonMark may have and the tree hasn't: a `](` where the tree
//   has no inline link, as when the `]` is text (the tree read a `[label]`
//   inside the brackets as a link, so the outer `[` stopped counting:
//   `[x [y]](<http://e.x>)`), or a label's (`[x][x]([y])`). Whether
//   CommonMark has a link there depends on which `[` that `]` closes, and
//   matching brackets is the parser's work, so literalSpans() takes every
//   such `](` that is followed by a tail CommonMark would read, and live
//   preview hides and styles nothing in that tail (inline.ts). If
//   CommonMark has a link there, the tail is its destination and title,
//   which it doesn't show; if it hasn't, the tail is text, and is shown
//   as typed. Where the tree reads a construct from the tail's text that
//   runs on past it, as a code span from a backtick in it, CommonMark,
//   with that backtick in a destination, may pair the ones after it
//   differently; so then the rest of the paragraph is taken too.
//
// And one place where they may differ in a label after a `]`:
// - A label the tree has and CommonMark hasn't. The tree reads `[label]`
//   after a link's text as its label, defined or not, and nothing in it
//   as inline content. CommonMark takes it as the label only if the
//   document defines it; otherwise it reads `[label]` as text, and a
//   backtick in it can open a code span that ends after it, where the
//   tree pairs that backtick with another: in `[c][`]((/u` )`a` with no
//   label defined, CommonMark's code span is `]((/u`, and the last
//   backtick is text, where the tree has ` )` as a code span.
//   literalSpans() takes the paragraph from such a backtick to its end
//   (codeOpening()), and live preview draws nothing there.
//
// And one place where they differ in code spans:
// - A code span CommonMark opens and the tree doesn't, at the backticks
//   straight after an escaped one. @lezer/markdown 1.8.1 opens none at a
//   backtick that follows another (InlineCode), so that none opens inside
//   a run; but after `\``, the next backtick starts a run of its own.
//   CommonMark opens a code span there if a run of the same length
//   follows in the paragraph, and then pairs the backticks after it
//   differently from the tree: in `\``x` y`, its code span is `x`, and the
//   last backtick is text, where the tree has ` y` as a code span. And a
//   `]` or `*` in its code span closes nothing: `[\``x](u) y`` has no link
//   to CommonMark. literalSpans() takes the paragraph from such a run to
//   its end (escapedRun()), and live preview draws nothing there. That
//   covers a label after the run too, which codeOpening() reads as if
//   CommonMark reached it outside any code span.
//
// tailEnd() follows commonmark.js 0.31.2's parseCloseBracket and
// parseLinkDestination (lib/inlines.js; BSD-2-Clause), which differ from
// the spec in places: only spaces separate the parts, not tabs, and a bare
// destination ends at any whitespace character. Where they differ
// (micromark 4 follows the spec), commonmark.js is the stricter, so the
// text shows as typed. Its regular expressions also leave out NUL, which
// never reaches them: the block parser has replaced it with U+FFFD
// (CommonMark, 2.3), so here it is like any other character. Checked
// against commonmark.js on over 280,000 random tails.
//
// Reuse check (2026-11-09): @lezer/markdown exports no destination reader
// (parseURL is internal, and is the looser one); @codemirror/lang-markdown
// and the other @codemirror/* and @lezer/* packages have none; and the
// live-preview extensions in index.ts's reuse check take links from the
// tree as it is. MarkText (MIT, a520bef): packages/desktop edits through
// Muya, and Muya's packages/muya/src/inline/parser/linkDestination.ts has
// parseSrcAndTitle, a destination and title reader that follows the spec:
// it allows tabs between the parts and ends a bare destination at any
// control character, so it reads tails commonmark.js doesn't, and it
// reads a paragraph's text with its blockquote markers already gone.
// Adapting it to both would rewrite most of it.
import type { Text } from "@codemirror/state";

import { MAX_SECTION_LENGTH } from "../limits.ts";
import type { SyntaxNode, Tree } from "./index.ts";

/**
 * How much of a tail is read, from its `(`. A longer one, if CommonMark is
 * still reading it there, is taken as running on to the end of its
 * paragraph, whether the tree has it or not: what is in it, or after it
 * in the paragraph, shows as typed. Real destinations and titles are far
 * shorter; this keeps a long one (a 450,000-line title, say) from being
 * read on every keystroke.
 */
export const MAX_TAIL = 4096;

/**
 * tailEnd()'s answer for a tail still going at MAX_TAIL, or where the text
 * read goes on.
 */
export const UNFINISHED = -2;

/**
 * How many characters literalSpans() takes from the document for a drawn
 * range, reading tails the tree doesn't have: 64 tails of MAX_TAIL
 * characters, or more that are shorter, as each read is counted as the
 * characters tailEnd() took for it (Reads). `[note](not a link)` is read
 * for six characters and counts as CHUNK. Past that, each `](` it would
 * read after is taken as starting a tail that runs on to the end of its
 * inline container, so less is drawn, and a paragraph of thousands of `](`
 * costs no more than this and one more tail. Real documents have a few
 * such `](`, if any, in a screenful.
 */
const MAX_READ = 64 * MAX_TAIL;

/**
 * How many characters tailEnd() takes from the document at first, and at
 * least, if the text is that long. It takes twice as many each time it
 * reads past them. Most destinations and titles are shorter.
 */
const CHUNK = 64;

/**
 * How many characters have been taken from the document to read tails the
 * tree doesn't have, and what follows a label with a backtick
 * (codeOpening()) or the backticks after an escaped one (escapedRun()),
 * of MAX_READ.
 */
interface Reads {
  n: number;
}

/**
 * Nodes whose text @lezer/markdown parses as inline content: the
 * paragraphs, headings and table cells that links can be in.
 */
export const INLINE = new Set([
  "Paragraph",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
  "TableCell",
]);

/**
 * Nodes a `]` can be in, under its inline container, and still be a
 * bracket to CommonMark: the text of emphasis, links and images, a link's
 * own `]`, and the end of a label. Not in inline code, an autolink, HTML,
 * an escape (`\]`), or a destination or title the tree has.
 */
const BRACKET_IN = new Set([
  "Emphasis",
  "StrongEmphasis",
  "Strikethrough",
  "Superscript",
  "Subscript",
  "Link",
  "Image",
  "LinkMark",
  "LinkLabel",
]);

/** ASCII punctuation: what a backslash escapes (CommonMark, 2.4). */
const ESCAPABLE = /[!-/:-@[-`{-~]/;

/** commonmark.js's whitespace character: space, tab, \n, \v, \f, \r. */
const isWhitespace = (ch: string) =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\v" || ch === "\f" || ch === "\r";

/**
 * Where CommonMark's inline-link tail that starts with the `(` at `from`
 * ends, just after its `)`, reading no further than `to`: the end of the
 * inline container, where the text ends (`textEnds`), or of the tail the
 * tree has, where it goes on. -1 if CommonMark reads no tail there, and
 * UNFINISHED if it is still going at MAX_TAIL from `from`, or at `to` if
 * the text goes on. The characters it takes from the document, no more
 * than MAX_TAIL, are added to `reads`, if given.
 *
 * The document's text has what CommonMark strips from a paragraph's lines:
 * blockquote markers and the indentation of continuation lines. So after
 * a line break, the spaces, tabs and `>`s that start the line are skipped.
 * A `>` there is a blockquote marker, unless the line is indented 4 columns
 * or more before it, when it's text (an indented line continues a
 * paragraph). Skipping that one can make a tail end where CommonMark's
 * doesn't, but only one the tree doesn't have (@lezer/markdown skips only
 * blockquote markers), so the only effect is that literalSpans() draws
 * less.
 */
export function tailEnd(
  doc: Text,
  from: number,
  to: number,
  textEnds: boolean,
  reads?: Reads,
): number {
  const capped = to - from > MAX_TAIL;
  const length = capped ? MAX_TAIL : to - from;
  // The text read, from `from`: as much of `length` as has been looked at.
  let text = "";
  // Whether the reading looked past `length`.
  let past = false;
  const at = (i: number) => {
    if (i >= text.length && text.length < length) {
      const more = doc.sliceString(
        from + text.length,
        from + Math.min(length, Math.max(i + 1, text.length * 2, CHUNK)),
      );
      text += more;
      if (reads) reads.n += more.length;
    }
    if (i < text.length) return text[i];
    past = true;
    return "";
  };
  const fail = () => (past && (capped || !textEnds) ? UNFINISHED : -1);
  // ` *(?:\n *)?`, commonmark.js's spnl, with what starts a line skipped.
  const spnl = (i: number) => {
    while (at(i) === " ") i += 1;
    if (at(i) === "\n") {
      i += 1;
      while (at(i) === " " || at(i) === "\t" || at(i) === ">") i += 1;
    }
    return i;
  };

  let i = spnl(1);
  // The destination.
  if (at(i) === "<") {
    // `<(?:[^<>\n\\]|\\.)*>`. If that doesn't match, it's not a
    // destination, and a bare one can't start with `<`.
    for (i += 1; ; ) {
      const ch = at(i);
      if (ch === ">") break;
      if (ch === "" || ch === "<" || ch === "\n") return fail();
      if (ch === "\\") {
        // `.` matches no line terminator.
        if (/^$|[\n\r\u2028\u2029]/.test(at(i + 1))) return fail();
        i += 2;
      } else i += 1;
    }
    i += 1;
  } else {
    // Bare: up to whitespace, or to a `)` that closes no `(`; empty only
    // if a `)` follows; and with every `(` closed.
    const start = i;
    let depth = 0;
    let ch: string;
    for (;;) {
      ch = at(i);
      if (ch === "") break;
      if (ch === "\\" && ESCAPABLE.test(at(i + 1))) i += 2;
      else if (ch === "(") {
        depth += 1;
        i += 1;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
        i += 1;
      } else if (isWhitespace(ch)) break;
      else i += 1;
    }
    if ((i === start && ch !== ")") || depth !== 0) return fail();
  }
  // The title, only after whitespace: `"…"`, `'…'` or `(…)`, where a
  // backslash escapes the character after it, and with no `(` in the last
  // kind. Then the `)`. (commonmark.js asks whether the character
  // before the title is whitespace. After a destination, which ends before
  // any, that is whether spnl skipped some: a line's `>` it skipped isn't
  // in CommonMark's text, so the character before the title isn't asked.)
  const destinationEnd = i;
  i = spnl(i);
  const open = at(i);
  if (i > destinationEnd && (open === '"' || open === "'" || open === "(")) {
    const close = open === "(" ? ")" : open;
    for (i += 1; ; ) {
      const ch = at(i);
      if (ch === close) break;
      if (ch === "" || (open === "(" && ch === "(")) return fail();
      if (ch === "\\" && at(i + 1) === "") return fail();
      i += ch === "\\" ? 2 : 1;
    }
    i = spnl(i + 1);
  } else i = spnl(i);
  return at(i) === ")" ? from + i + 1 : fail();
}

/** What CommonMark makes of a tail the tree has (treeTail()). */
export type TreeTail = "link" | "text" | "unknown";

/**
 * What CommonMark makes of `(…)` from `from` to `to`, which the tree has
 * as a link's or image's inline tail: "link" if it reads the same tail;
 * "text" if it reads none there, so the brackets before are a shortcut
 * reference, if anything, and the `(…)` is text; and "unknown" if it
 * reads a tail ending before `to`, or on past it, or is still reading at
 * MAX_TAIL, so it can't be told here.
 */
export function treeTail(doc: Text, from: number, to: number): TreeTail {
  const end = tailEnd(doc, from, to, false);
  return end === to ? "link" : end === -1 ? "text" : "unknown";
}

/** What literalSpans() asks about labels: the Builder's (index.ts). */
export interface Labels {
  label(from: number, to: number): string | null;
  isDefined(label: string): boolean;
}

/** A range of the document. */
export interface Span {
  from: number;
  to: number;
}

/**
 * The inline container whose text holds the `]` at `pos`, if CommonMark
 * may read that `]` as closing a link's text; null if it can't (see
 * BRACKET_IN).
 */
function bracketContainer(tree: Tree, pos: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
    if (INLINE.has(node.name)) return node;
    if (!BRACKET_IN.has(node.name)) return null;
  }
  return null;
}

/** The inline container holding `pos` (on `side` of it), if any. */
function containerAt(tree: Tree, pos: number, side: -1 | 1): SyntaxNode | null {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent)
    if (INLINE.has(node.name)) return node;
  return null;
}

/**
 * Whether a node of `tree` starts in [from, to) and ends after `to`: a
 * construct the tree reads from text that CommonMark may have as a
 * destination or title there, which ends after it. Such a node holds
 * `to`, so it is the innermost node there or one around it. (Not
 * tree.iterate(), which goes over every node beside the ones it enters,
 * in the whole paragraph and document, each time.)
 */
function crosses(tree: Tree, from: number, to: number): boolean {
  for (let node: SyntaxNode | null = tree.resolve(to, 1); node; node = node.parent)
    if (node.from >= from && node.from < to && node.to > to) return true;
  return false;
}

/**
 * Whether no `[` comes before `pos` in `container`, the inline container
 * holding it, so that a `]` at `pos` closes no `[` in CommonMark. Looked
 * for up to MAX_TAIL back; past that, the `]` may close one.
 */
export function nothingOpen(container: SyntaxNode, doc: Text, pos: number): boolean {
  return (
    pos - container.from <= MAX_TAIL &&
    !doc.sliceString(container.from, pos).includes("[")
  );
}

/**
 * Whether the text of `node`, a link or image the tree has, may be the
 * label of a link before it to CommonMark, which takes it when that label
 * is defined. That is a Link, not an Image, straight after a `]` that may
 * be a bracket to CommonMark: the end of a link or label the tree has, or
 * a `]` that is text and may close a `[` (nothingOpen()). What this reads
 * is all in the link's inline container, so its answer stays the same
 * while the container's tree does (farSpans()): the character before a
 * link that starts its container, which it reads too, is a line break, a
 * space, a block's marker or a table's `|`, never a `]`.
 */
function mayBeLabel(tree: Tree, doc: Text, node: SyntaxNode): boolean {
  const bracket = node.from - 1;
  if (node.name !== "Link" || bracket < 0 || doc.sliceString(bracket, node.from) !== "]")
    return false;
  const container = bracketContainer(tree, bracket);
  if (!container) return false;
  const kind = tree.resolveInner(bracket, 1).name;
  return kind === "LinkMark" || kind === "LinkLabel" || !nothingOpen(container, doc, bracket);
}

/**
 * Whether CommonMark may read the `(…)` that the tree has as an inline
 * link's or image's tail, from `paren`, its `(` LinkMark, as text (see
 * the top of this file): true if it doesn't read the same tail there
 * (treeTail()). If the link's text may be the label of a link before it
 * (mayBeLabel()), that label, for the caller to look up: the tail is text
 * if the document defines it.
 */
function textTail(
  tree: Tree,
  doc: Text,
  paren: SyntaxNode,
  labels: Labels,
): boolean | string {
  const node = paren.parent;
  const end = node?.lastChild;
  const open = node?.firstChild;
  const close = paren.prevSibling;
  // @lezer/markdown makes the `(` only with the `)`, so this isn't met.
  if (!node || !end || !open || !close || end.name !== "LinkMark" || end.from <= paren.from)
    return true;
  if (treeTail(doc, paren.from, end.to) !== "link") return true;
  if (!mayBeLabel(tree, doc, node)) return false;
  return labels.label(open.to, close.from) ?? false;
}

/**
 * The `(` of a `](`, the `[` of a `][` or the backtick of a `\`` that
 * literalSpans() reads, at `at` (`kind` is that character): the inline
 * container it's in, and for a `(`, its LinkMark if the tree has it as an
 * inline link's or image's tail; for a `[`, the LinkLabel the tree has
 * from it, after a link's or image's text; and for a backtick, the Escape
 * the tree has of it. Null for a `(` if the tree has no inline link there
 * and the `]` can't be a bracket to CommonMark (bracketContainer()), for a
 * `[` that starts no such label in the tree, and for a backtick that the
 * tree has no Escape of (it is in a code span, say), or that no backtick
 * follows.
 */
interface Paren {
  at: number;
  container: SyntaxNode;
  mark: SyntaxNode | null;
}

const LINKS = new Set(["Link", "Image"]);

function parenAt(tree: Tree, doc: Text, at: number, kind: string): Paren | null {
  if (kind === "`") {
    if (doc.sliceString(at + 1, at + 2) !== "`") return null;
    const escape = tree.resolveInner(at, 1);
    if (escape.name !== "Escape" || escape.to !== at + 1) return null;
    const container = containerAt(tree, at, 1);
    return container && { at, container, mark: escape };
  }
  const inner = tree.resolveInner(at, 1);
  if (kind === "[") {
    if (inner.name !== "LinkLabel" || inner.from !== at) return null;
    if (!LINKS.has(inner.parent?.name ?? "")) return null;
    const container = containerAt(tree, at, 1);
    return container && { at, container, mark: inner };
  }
  const mark = inner.name === "LinkMark" && inner.from === at ? inner : null;
  const container = mark ? containerAt(tree, at, 1) : bracketContainer(tree, at - 1);
  return container && { at, container, mark };
}

/**
 * Where each `](`, `][` and `\`` in `text` is, in order: the index of its
 * second character, the `(`, `[` or backtick.
 */
function* afterBrackets(text: string): Generator<number, void, undefined> {
  for (const m of text.matchAll(/\][([]|\\`/g)) yield m.index + 1;
}

/**
 * The lengths of the runs of backticks from `from` to the end of
 * `container`, in order, if that is no more than MAX_TAIL characters and
 * MAX_READ characters haven't been read yet: what it reads is added to
 * `reads`. Null otherwise, as any may be there.
 */
function backtickRuns(
  doc: Text,
  from: number,
  container: SyntaxNode,
  reads: Reads,
): number[] | null {
  if (reads.n >= MAX_READ || container.to - from > MAX_TAIL) return null;
  const rest = doc.sliceString(from, container.to);
  reads.n += rest.length;
  return Array.from(rest.matchAll(/`+/g), (m) => m[0].length);
}

/**
 * Whether CommonMark opens a code span at the run of backticks from
 * `from`, straight after an escaped backtick, in `container`, which the
 * tree never does there (see the top of this file): whether a run of the
 * same length follows in the container (CommonMark, 6.1). Past MAX_TAIL
 * characters, or MAX_READ, one may follow (backtickRuns()).
 */
function escapedRun(doc: Text, from: number, container: SyntaxNode, reads: Reads): boolean {
  const runs = backtickRuns(doc, from, container, reads);
  // The first is the run from `from` (parenAt() saw its first backtick).
  return !runs || runs.indexOf(runs[0], 1) > 0;
}

/**
 * Where CommonMark, reading the label `label` as text, opens a code span
 * that it closes after the label, in `container`: the start of that code
 * span's opening backticks, or -1 if there is none. A run of backticks
 * opens a code span if a run of the same length follows, and the first
 * such run closes it; otherwise the run is text (CommonMark, 6.1). A
 * backslash escapes a backtick only outside a code span, and the
 * backticks after an escaped one are a run of their own.
 *
 * The closing run is looked for in the rest of the container, if that is
 * no more than MAX_TAIL characters (backtickRuns()). Past that, or past
 * MAX_READ, a run of any length may follow. In a label with a `<`,
 * CommonMark may read an autolink or HTML, whose backticks open and close
 * nothing, so there the runs in the label aren't paired with each other:
 * the first one that a run after the label may close counts.
 *
 * This takes it that CommonMark reaches the label outside any code span,
 * as the tree does. Where it may not, after the backticks that follow an
 * escaped one, literalSpans() takes the rest of the container from there
 * (escapedRun()).
 */
function codeOpening(
  doc: Text,
  label: SyntaxNode,
  container: SyntaxNode,
  reads: Reads,
): number {
  const from = label.from + 1;
  const text = doc.sliceString(from, label.to - 1);
  if (!text.includes("`")) return -1;
  const paired = !text.includes("<");
  // The lengths of the runs after the label; null if any may follow.
  let after: Set<number> | null | undefined;
  const closesAfter = (n: number) => {
    if (after === undefined) {
      const runs = backtickRuns(doc, label.to, container, reads);
      after = runs && new Set(runs);
    }
    return !after || after.has(n);
  };
  const runs = /`+/g;
  for (let i = 0; i < text.length; ) {
    if (text[i] === "\\") i += 2;
    else if (text[i] !== "`") i += 1;
    else {
      let n = 1;
      while (text[i + n] === "`") n += 1;
      // The run that closes it in the label, if one does.
      let close = -1;
      runs.lastIndex = i + n;
      for (let m = paired ? runs.exec(text) : null; m; m = runs.exec(text))
        if (m[0].length === n) {
          close = m.index;
          break;
        }
      if (close >= 0) i = close + n;
      else if (closesAfter(n)) return from + i;
      else i += n;
    }
  }
  return -1;
}

/**
 * A label that a part of literalSpans() depends on: the part runs on to
 * the end of its container if the document defines the label, or, if not
 * `defined`, if it doesn't; and otherwise there is none.
 */
interface Depends {
  label: string;
  defined: boolean;
}

/**
 * A part literalSpans() takes: from `from` to `to`; to the end of its
 * container if `to` is UNFINISHED; or as a label says (Depends).
 */
interface Part {
  from: number;
  to: number | Depends;
}

/**
 * The part literalSpans() takes from `p`, if any.
 * - From a `(`: to where CommonMark's tail ends, or to the end of its
 *   container; for a tail the tree has, that can depend on whether the
 *   document defines a label (textTail()).
 * - From a `[` the tree has a label from: from the first backtick in it
 *   that opens a code span ending after the label, if CommonMark reads
 *   the label as text (codeOpening()), to the end of its container.
 *   CommonMark takes the label as one, reading nothing in it, only if the
 *   document defines it; and not then either if it takes the text before
 *   it as the label of the link before that (mayBeLabel()), and starts
 *   afresh from this `[`: whether it does isn't worked out here.
 * - From an escaped backtick: from the run of backticks after it, if
 *   CommonMark opens a code span there (escapedRun()), to the end of its
 *   container.
 */
function partAt(
  tree: Tree,
  doc: Text,
  p: Paren,
  labels: Labels,
  reads: Reads,
): Part | null {
  if (p.mark?.name === "Escape") {
    const from = p.mark.to;
    return escapedRun(doc, from, p.container, reads) ? { from, to: UNFINISHED } : null;
  }
  if (p.mark?.name === "LinkLabel") {
    const from = codeOpening(doc, p.mark, p.container, reads);
    if (from < 0) return null;
    const link = p.mark.parent;
    const label =
      link && !mayBeLabel(tree, doc, link) ? labels.label(p.mark.from + 1, p.mark.to - 1) : null;
    return { from, to: label === null ? UNFINISHED : { label, defined: false } };
  }
  if (p.mark) {
    const text = textTail(tree, doc, p.mark, labels);
    if (text === false) return null;
    return { from: p.at, to: text === true ? UNFINISHED : { label: text, defined: true } };
  }
  const tail =
    reads.n < MAX_READ ? tailEnd(doc, p.at, p.container.to, true, reads) : UNFINISHED;
  if (tail === -1) return null;
  // A construct of the tree's that starts in the tail and ends after it
  // isn't CommonMark's, so CommonMark may read what follows differently.
  return { from: p.at, to: tail >= 0 && crosses(tree, p.at, tail) ? UNFINISHED : tail };
}

/**
 * Where a part ending at `to` ends, with its label looked up: `to`,
 * UNFINISHED, or -1 if there is no part.
 */
const settled = (to: number | Depends, labels: Labels): number =>
  typeof to === "number" ? to : labels.isDefined(to.label) === to.defined ? UNFINISHED : -1;

/** Add `span` after `spans`, merged with the last if they overlap. */
function add(spans: Span[], span: Span) {
  const last = spans[spans.length - 1];
  if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
  else spans.push(span);
}

/**
 * What farSpans() has read of an inline container, from its start.
 * Positions are from the container's start, as a tree @lezer/markdown
 * keeps may be at another place in the document after an edit before it.
 */
interface Far {
  /**
   * Each `](`, `][` and `\`` whose first character is before this has
   * been read.
   */
  read: number;
  /**
   * What partAt() gave for each, in order, where it gave a part, and
   * `at`, where its `(`, `[` or backtick is. Reading stops after
   * UNFINISHED: what follows is in that part.
   */
  parts: (Part & { at: number })[];
  reads: Reads;
}

/**
 * Far, for each inline container read, by the tree of its block, and the
 * container's position in it: a paragraph or heading is a block of its own
 * (position 0), and a table cell is in its table's. @lezer/markdown builds
 * a block's tree again when it parses the block again, after an edit in
 * it, and keeps it, the same object, after an edit anywhere else. Every
 * part partAt() finds depends only on its container's text and tree, apart
 * from the definitions it leaves to the caller, so each container is read
 * at most once each time it is parsed.
 */
const FAR = new WeakMap<Tree, Map<number, Far>>();

/**
 * literalSpans()'s parts from the `(`s, `[`s and escaped backticks in
 * `container`, the inline container holding the start of the drawn range,
 * up to `limit`, where literalSpans() starts reading. That can be anywhere
 * in a paragraph, of 450,000 lines say. So the container is read from its
 * start once, as far as a drawn range has needed, and kept (FAR); a drawn
 * range further down reads on from there.
 * An edit in the container makes a new tree for it, which is read again;
 * an edit elsewhere doesn't. Only the labels are looked up each time, as a
 * definition anywhere in the document can change. Up to MAX_READ
 * characters are taken to read tails the tree doesn't have in the
 * container, and past that the rest of it is a part, as in literalSpans().
 */
function farSpans(
  tree: Tree,
  doc: Text,
  container: SyntaxNode,
  limit: number,
  labels: Labels,
): Span[] {
  // A container longer than an inline section is read (limits.ts) has no
  // inline nodes, so nothing in it is drawn, and it isn't read here
  // either: one of a million characters took up to 74 ms a key to read
  // from its start.
  if (container.to - container.from > MAX_SECTION_LENGTH) return [];
  let block: SyntaxNode | null = container;
  while (block && !block.tree) block = block.parent;
  // The top node has a tree, so this isn't met.
  if (!block?.tree) return [];
  let kept = FAR.get(block.tree);
  if (!kept) FAR.set(block.tree, (kept = new Map<number, Far>()));
  const base = container.from;
  let far = kept.get(base - block.from);
  if (!far) kept.set(base - block.from, (far = { read: 0, parts: [], reads: { n: 0 } }));
  if (far.read < limit - base && far.parts[far.parts.length - 1]?.to !== UNFINISHED) {
    const from = base + far.read;
    const text = doc.sliceString(from, limit + 1);
    for (const i of afterBrackets(text)) {
      if (from + i > limit) break;
      const p = parenAt(tree, doc, from + i, text[i]);
      if (!p || p.container.from !== base) continue;
      const part = partAt(tree, doc, p, labels, far.reads);
      if (!part) continue;
      const { to } = part;
      far.parts.push({
        at: p.at - base,
        from: part.from - base,
        to: typeof to === "number" && to >= 0 ? to - base : to,
      });
      if (to === UNFINISHED) break;
    }
    far.read = limit - base;
  }
  // New spans: literalSpans() extends the last.
  const spans: Span[] = [];
  for (const part of far.parts) {
    // Read for a drawn range further down: literalSpans() reads it here.
    if (base + part.at > limit) break;
    const end = settled(part.to, labels);
    if (end === -1) continue;
    const to = end >= 0 ? base + end : container.to;
    add(spans, { from: base + part.from, to });
    if (to === container.to) break;
  }
  return spans;
}

/**
 * The parts, in [from, to] of `doc` or near it, where live preview draws
 * nothing, as CommonMark may read them differently from `tree` (see the
 * top of this file). Sorted, and merged where they overlap:
 * - The tails CommonMark may read as an inline link's where `tree` has no
 *   inline link: from the `(` of each `](` that the tree doesn't have as
 *   an inline link's, where the `]` may be a bracket to CommonMark, to the
 *   end of what tailEnd() reads after it. A tail still going at MAX_TAIL
 *   runs on to the end of its inline container, and so does one that a
 *   construct of the tree's starts in and runs on past: a backtick in it,
 *   say, that the tree pairs with one after it, where CommonMark may pair
 *   that one with another.
 * - From the `(` of each tail the tree has that CommonMark may read as
 *   text (textTail()) to the end of its inline container.
 * - From the backtick that opens a code span ending after its label, in
 *   each label the tree has after a `]` that CommonMark may read as text
 *   (codeOpening()), to the end of its inline container.
 * - From each run of backticks straight after an escaped backtick that
 *   opens a code span to CommonMark, as a run of the same length follows
 *   (escapedRun()), to the end of its inline container.
 *
 * What is drawn in [from, to] can depend on a tail outside it, in the same
 * inline container: one that starts before `from` and reaches into it, or
 * runs on to the container's end, however far up it starts; one that an
 * emphasis reaching into the drawn range holds; one that starts just after
 * the last link drawn; or one that an emphasis starting there reaches
 * into. So the text is read from up to MAX_TAIL before `from` to up to
 * MAX_TAIL after `to`, within the inline containers at each end, and the
 * container holding `from` is read from its start too, once each time it
 * is parsed (farSpans()). Further than MAX_TAIL after `to`, a tail is
 * missed, and that part of the document is drawn as the tree has it, as
 * it would be if this file didn't exist; the drawn range then draws what
 * CommonMark may hide, as a destination or title, or an emphasis's mark
 * that CommonMark may not pair, but only where the tree's construct runs
 * on for more than MAX_TAIL past the drawn range. Past MAX_READ characters
 * taken to read tails the tree doesn't have, in the text read for the
 * drawn range, and as many again in the container holding `from`, before
 * that, the rest of each inline container with another `](` in it counts
 * as a tail. Each tail the tree has is read, but those don't overlap, so
 * together they are no longer than the text read and one more tail. So
 * is each label the tree has, and after one with a backtick that no run
 * in it closes, the rest of its container, if that is no more than
 * MAX_TAIL characters, which count towards MAX_READ. And so is the rest
 * of the container after each escaped backtick that backticks follow, on
 * the same terms.
 */
export function literalSpans(
  tree: Tree,
  doc: Text,
  from: number,
  to: number,
  labels: Labels,
): Span[] {
  const before = containerAt(tree, from, 1);
  const start = before && before.from < from ? Math.max(before.from, from - MAX_TAIL) : from;
  const after = containerAt(tree, to, -1);
  const end = Math.min(
    tree.length,
    after && after.to > to ? Math.min(after.to, to + MAX_TAIL) : to + 1,
  );
  const text = doc.sliceString(start, end);
  const spans =
    before && before.from < start ? farSpans(tree, doc, before, start, labels) : [];
  const reads = { n: 0 };
  for (const i of afterBrackets(text)) {
    const p = parenAt(tree, doc, start + i, text[i]);
    if (!p) continue;
    const last = spans[spans.length - 1];
    // In a part running on to the end of this container already.
    if (last && last.to >= p.container.to) continue;
    const part = partAt(tree, doc, p, labels, reads);
    if (!part) continue;
    const to = settled(part.to, labels);
    if (to === -1) continue;
    add(spans, { from: part.from, to: to === UNFINISHED ? p.container.to : to });
  }
  return spans;
}

/** Whether any of `spans` (from literalSpans()) overlaps [from, to). */
export function overlaps(spans: readonly Span[], from: number, to: number): boolean {
  // The first span ending after `from`.
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].to > from) hi = mid;
    else lo = mid + 1;
  }
  return lo < spans.length && spans[lo].from < to;
}
