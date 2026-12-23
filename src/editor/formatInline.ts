// The inline formatting commands: bold, italic,
// strikethrough, code and link. format.ts has the commands' rules in full
// and formatBlocks.ts the ones that act on whole lines; this file says how
// the inline ones are worked out.
//
// Where a format goes. Inline Markdown lives in a paragraph, a heading, a
// table's cell or a task's text (a "holder" below), so a selection is cut
// into the piece of it in each holder, and each piece gets its own marks:
// marks never span a blank line or a cell's `|`. A piece is then:
// - trimmed of the spaces at its ends, and of what a line in the middle of
//   a paragraph starts with in a quote (`>`), and of a hard line break:
//   `**word** `, not `**word **`, which CommonMark doesn't read as bold;
// - widened to take in the whole of anything it cuts in two: half of an
//   emphasis, a link's address, an escape (`\*`), an HTML tag, an image, a
//   code span. `*a b* c` with `b* c` selected is bolded as `***a b* c**`,
//   since marks that cross don't nest.
// A caret is the word it is in (@codemirror/state's wordAt), if it is
// strictly inside one; otherwise a place for an empty pair.
//
// On or off. A piece has the format already, so that the press takes it
// off, if either holds. The first is looked for first:
// - A press wrote the format's marks around it, and they are there still
//   as it wrote them (formatMemory.ts): each end of the piece is just
//   inside its mark or just outside it. This is how a second press finds
//   what the first one wrote, whatever CommonMark makes of it: `a**(b)**c`
//   is no bold to CommonMark (the `**` before `(` can't open), and an
//   empty pair is no emphasis at all. The press then takes off those marks
//   and nothing else, and the backslashes it put in with them, but one
//   that keeps a fence from opening ("Escapes", below).
// - The syntax tree has all of its text in the format: it is inside a
//   span of it, or made of whole spans with nothing but spaces and other
//   formats' marks between them. The press then takes off the innermost
//   span around it, or those spans.
// Never by the characters around it alone: `snake_case` with `case`
// selected is no italic, and its `_`s are the user's. A caret has the
// format when it is strictly inside a span, or between the two marks of
// an empty pair a press wrote. All the pieces of all the selection's
// ranges decide together, as in Word: if every one has the format the
// press takes it off them all, and otherwise it puts it on those that
// haven't.
//
// What is never written, because Markdown would read it as something
// else, and the next press couldn't find it:
// - a mark straight after a backslash, which would escape it: the
//   backslash is taken into the piece, and one at its end left out;
// - three `~` or more at a line's start, which open a fenced code block
//   and would turn the rest of the document into code: no empty pair of
//   `~~` there, and a `~` of the user's that the press's marks would join
//   into such a run is escaped ("Escapes", below);
// - an empty pair where it would break a list marker or join the HTML
//   block above; a link straight after `]` or `!`, or around bracketed
//   text, which would be a reference, an image, or no link.
// (`****` alone on a line is a thematic break until something is typed in
// it; the next press still takes it out, as a pair a press wrote.)
//
// Putting it on never puts it inside itself: spans of the format that the
// piece holds or touches lose their marks, and the new marks go around
// them and the piece together, so `**a**b`, both selected, becomes
// `**ab**`.
//
// Escapes (decided on 2026-12-02). Marks put
// around text that holds a lone mark character can pair with it: italic
// on `5*3` as `*5*3*` reads as emphasis on `5` alone. The next press finds
// the marks it wrote (formatMemory.ts), but once they are forgotten (a
// reopen, an edit of a mark, 64 newer marks) a press reads the tree alone,
// takes the user's `*` for a mark and moves it: `*53**`. So a press puts a
// backslash before each of the user's own marks that its marks would pair
// with, and only those: italic on `5*3` writes `*5\*3*`, which reads as the
// user meant, and once forgotten the `*` stays a literal `*`. The
// backslash is the one character a press adds that isn't a mark (a
// deliberate exception); it is remembered with the pair and taken off with
// it, so the same press again gives back `5*3` exactly. One undo step
// takes off the marks and the backslashes together.
// - Which formats: those written as a pair of marks that the user's own
//   characters can pair with. Bold and italic write `*`, which pairs with
//   the user's `*`; strikethrough writes `~~`, which pairs with the user's
//   `~~` and, one `~` of it, with a lone `~` as subscript (`~~a~b~~` is
//   `~~a` and subscript `b`). Never `_`: no `_` pairs with `*` or `~`. Code
//   counts backticks (a run longer than any inside) and link checks its
//   brackets (`balanced`), so neither can pair with the text inside.
// - What pairs: the holder's text as it will be after the press is parsed
//   inline (@lezer/markdown's own parseInline, as the editor's tree reads
//   it), and a user's `*` or `~` that is one of a node's marks where
//   another of its marks is one the press put in is escaped. Then again on
//   the text with those escapes, since one escaped can leave the press's
//   mark to pair with the next, up to ESCAPE_ROUNDS times; if marks still
//   pair after that (only constructed text does), the press does nothing.
//   The user's own marks are the characters the tree reads as text: not
//   the tree's marks, an escape's (`\*`), a code span's or a URL's, nor a
//   mark a press wrote. One that pairs with nothing (`2 * 3`, between
//   spaces) is left as it is.
// - Anywhere in the holder: a mark the press put in can pair with a `*`
//   just outside the selection (italic on `5` of `5*3 and 4*` would read
//   as emphasis from `5` to `4`), and that one is escaped too. Inline
//   Markdown pairs nothing across holders.
// - Fences (decided on 2026-12-07). Three `~` or
//   more at a line's start open a fenced code block, and that line and
//   everything below it would read as code. Where the press's `~~` would
//   join the user's own `~` into such a run (strikethrough on `5` of
//   `~5 min`, as `~~~5~~ min`), the user's `~` is escaped:
//   `\~~~5~~ min`. One is enough: the first of the user's among the run's
//   first three, which leaves fewer than three before the backslash
//   (`~~it's`, with `it'` struck, is `\~~~~it'~~s`). A line's start is
//   where a fence could open: after nothing but the line's `>`s, list
//   markers and spaces, so not after a task's box, a heading's `#`s or a
//   table's `|`; on the holder's first line or a later one, since a fence
//   interrupts a paragraph. An empty pair counts here too (`~|5` becomes
//   `\~~~|~~5`), though nothing else is escaped for it: an empty pair's
//   marks beside the user's own can still join its run. Where none of
//   the run's first three is the user's to escape, as where it is
//   a subscript's mark (`~a~b` at a line's start), the press does
//   nothing. A later line indented four spaces or more past its block,
//   where no fence opens, is escaped all the same; the `~` still reads as
//   the user typed it.
// - Taking the marks off (2026-12-16). A press that takes off a pair it
//   wrote takes off its backslashes too, but not one whose `~` would then
//   join a run of three or more at its line's start: something since may
//   have put `~~` next to that `~`. A second press beside it does, as on
//   `~~\~~~~~5~~ min` (the `~` struck, then the `5`), and so does `~~`
//   typed before the backslash. The marks still come off, and the
//   backslash stays before the `~`: `\~~~5~~ min`, which reads as the user
//   typed it. So here, unlike anywhere else, taking the marks off doesn't
//   give back the text as it was before they went on. The first such
//   backslash on the line stays, then the next, while the line would open
//   a fence; where it would still, the press does nothing. Taking out a
//   pair's `~~` alone never makes a run longer, so the tree's marks, which
//   a press takes off with no backslash, never open one.
// `Element.children` isn't in @lezer/markdown's declaration (it is
// @internal), but is how the package reads an element's children; so does
// inlineNesting.ts, which says what an upgrade that renamed it would do.
import { language } from "@codemirror/language";
import {
  type ChangeDesc,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
  type Text,
} from "@codemirror/state";

import {
  type Change,
  type Edit,
  fence,
  fenceLines,
  joins,
  mapped,
  selectionOf,
  type SyntaxNode,
  type Tree,
  type WrittenMark,
} from "./formatBlocks.ts";
import { linkAround, pairAround, type Written } from "./formatMemory.ts";

/** The inline formats. */
export type InlineKind = "bold" | "italic" | "strikethrough" | "code" | "link";

/** The formats that are a pair of marks around the text. */
type MarkKind = "bold" | "italic" | "strikethrough";

/** The syntax tree's node for each. */
const NODE: Record<InlineKind, string> = {
  bold: "StrongEmphasis",
  italic: "Emphasis",
  strikethrough: "Strikethrough",
  code: "InlineCode",
  link: "Link",
};

/** The mark each is written with. */
const MARK: Record<MarkKind, { write: string }> = {
  bold: { write: "**" },
  italic: { write: "*" },
  strikethrough: { write: "~~" },
};

interface Span {
  from: number;
  to: number;
}

/** The blocks that hold inline Markdown. */
const HOLDERS: ReadonlySet<string> = new Set([
  "Paragraph",
  "TableCell",
  "Task",
  "ATXHeading1",
  "ATXHeading2",
  "ATXHeading3",
  "ATXHeading4",
  "ATXHeading5",
  "ATXHeading6",
  "SetextHeading1",
  "SetextHeading2",
]);

/** The blocks that hold none, and nothing that does. */
const NO_INLINE: ReadonlySet<string> = new Set([
  "FencedCode",
  "CodeBlock",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
  "LinkReference",
  "HorizontalRule",
]);

/** A block that holds inline Markdown, and what is in it. */
interface Holder {
  node: SyntaxNode;
  /** Its inline text: without a heading's `#`s or a task's box. */
  from: number;
  to: number;
  /** The document from `from` to `to`. */
  text: string;
  /** What isn't text: a quote's `>` on a later line, a hard line break. */
  skips: Span[];
  /** The marks of the nodes in it: an emphasis's `*`s, a link's brackets. */
  marks: Span[];
  /** Every inline node in it, outermost first, but for marks. */
  nodes: SyntaxNode[];
  /** Set for a caret where an empty pair of `~~` would open a fence. */
  fence?: boolean;
}

/**
 * The text between a node's marks, for a node that has text Markdown is
 * read in: emphasis and the like, and a link's text. Null for the others,
 * which are one piece each: a code span, an escape, an image, a tag.
 */
function innerOf(node: SyntaxNode): Span | null {
  switch (node.name) {
    case "Emphasis":
    case "StrongEmphasis":
    case "Strikethrough":
    case "Subscript":
    case "Superscript": {
      const first = node.firstChild;
      const last = node.lastChild;
      return first && last && first.to <= last.from
        ? { from: first.to, to: last.from }
        : null;
    }
    case "Link": {
      const marks = node.getChildren("LinkMark");
      return marks.length >= 2 ? { from: marks[0].to, to: marks[1].from } : null;
    }
    default:
      return null;
  }
}

function holderOf(state: EditorState, node: SyntaxNode): Holder {
  const { doc } = state;
  let { from, to } = node;
  // Past the spaces after a box or a heading's `#`s: `[ ]**` would be no
  // box, and `#**` no heading.
  const pastSpaces = () => {
    while (from < to && /[ \t]/.test(doc.sliceString(from, from + 1))) from += 1;
  };
  if (node.name === "Task") {
    const box = node.firstChild;
    if (box?.name === "TaskMarker") {
      from = box.to;
      pastSpaces();
    }
  } else if (node.name.startsWith("ATX")) {
    const marks = node.getChildren("HeaderMark");
    const line = doc.lineAt(node.from);
    to = line.to;
    if (marks.length > 0) {
      from = marks[0].to;
      pastSpaces();
      if (marks.length > 1) to = Math.max(from, marks[marks.length - 1].from);
    }
  } else if (node.name.startsWith("Setext")) {
    const mark = node.lastChild;
    if (mark?.name === "HeaderMark") to = mark.from;
  }
  const skips: Span[] = [];
  const marks: Span[] = [];
  const nodes: SyntaxNode[] = [];
  const walk = (parent: SyntaxNode) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      const { name } = child;
      if (name === "QuoteMark" || name === "HardBreak")
        skips.push({ from: child.from, to: child.to });
      else if (name.endsWith("Mark")) marks.push({ from: child.from, to: child.to });
      else if (name !== "TaskMarker") {
        nodes.push(child);
        if (innerOf(child)) walk(child);
      }
    }
  };
  walk(node);
  return { node, from, to, text: doc.sliceString(from, to), skips, marks, nodes };
}

/** Whether the character at `pos` in `holder` is no text. */
function skipped(holder: Holder, pos: number): boolean {
  const ch = holder.text[pos - holder.from];
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    holder.skips.some((skip) => pos >= skip.from && pos < skip.to)
  );
}

/** `from` to `to` in `holder`, without what isn't text at its ends. */
function trimmed(holder: Holder, from: number, to: number): Span | null {
  from = Math.max(from, holder.from);
  to = Math.min(to, holder.to);
  while (from < to && skipped(holder, from)) from += 1;
  while (to > from && skipped(holder, to - 1)) to -= 1;
  return from < to ? { from, to } : null;
}

/** See "Where a format goes": `span`, widened over what it cuts in two. */
function widened(holder: Holder, span: Span): Span {
  let { from, to } = span;
  for (let again = true; again; ) {
    again = false;
    for (const node of holder.nodes) {
      if (to <= node.from || from >= node.to) continue;
      if (from <= node.from && to >= node.to) continue;
      const inner = innerOf(node);
      if (inner && from >= inner.from && to <= inner.to) continue;
      from = Math.min(from, node.from);
      to = Math.max(to, node.to);
      again = true;
    }
  }
  return trimmed(holder, from, to) ?? span;
}

/** The holders `from` to `to` reaches into. */
function holdersIn(
  state: EditorState,
  tree: Tree,
  from: number,
  to: number,
): Holder[] {
  const found: Holder[] = [];
  tree.iterate({
    from,
    to,
    enter(node) {
      if (HOLDERS.has(node.name)) {
        found.push(holderOf(state, node.node));
        return false;
      }
      return !NO_INLINE.has(node.name);
    },
  });
  return found;
}

/**
 * The holder a caret at `pos` is in the text of; `"empty"` where there is
 * no holder and inline Markdown could start one (a blank line, an empty
 * list item or an empty cell); null where none can be: in a code block or
 * an HTML block, in a heading's `#`s.
 */
function holderAt(
  state: EditorState,
  tree: Tree,
  pos: number,
): Holder | "empty" | null {
  let none = false;
  for (const side of [-1, 1] as const) {
    const inner = tree.resolveInner(pos, side);
    // A table's delimiter row.
    if (inner.name === "TableDelimiter" && inner.parent?.name === "Table")
      none = true;
    for (let node: SyntaxNode | null = inner; node; node = node.parent) {
      if (NO_INLINE.has(node.name)) none = true;
      if (!HOLDERS.has(node.name)) continue;
      const holder = holderOf(state, node);
      if (pos >= holder.from && pos <= holder.to) return holder;
      none = true;
      break;
    }
  }
  return none ? null : "empty";
}

/** The innermost of `holder`'s nodes named `name` that `from` to `to` is in. */
function around(
  holder: Holder,
  name: string,
  from: number,
  to: number,
): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (const node of holder.nodes) {
    if (node.name !== name) continue;
    // A caret is in a node only strictly inside it.
    if (from === to ? node.from < from && to < node.to : node.from <= from && to <= node.to)
      found = node;
  }
  return found;
}

/** Whether `from` to `to` is inside a code span, and not the whole of it. */
function inCode(holder: Holder, from: number, to: number): boolean {
  const code = around(holder, "InlineCode", from, to);
  return code !== null && !(from === code.from && to === code.to && from < to);
}

/** Whether the character at `pos` is one of a piece that isn't marks. */
function inAtom(holder: Holder, pos: number): boolean {
  return holder.nodes.some(
    (node) => pos >= node.from && pos < node.to && innerOf(node) === null,
  );
}

/** Whether the character at `pos` is a backslash that escapes nothing yet. */
function loneBackslash(holder: Holder, pos: number): boolean {
  return (
    pos >= holder.from &&
    holder.text[pos - holder.from] === "\\" &&
    !inAtom(holder, pos)
  );
}

/**
 * `span` with a backslash just before it taken in, and one at its end
 * left out, with the spaces before that one: a mark written straight
 * after a backslash would be escaped by it, and be no mark. Null if
 * nothing is left.
 */
function unescaped(holder: Holder, span: Span, end = true): Span | null {
  let { from, to } = span;
  if (loneBackslash(holder, from - 1)) from -= 1;
  while (end && to > from && loneBackslash(holder, to - 1)) {
    const rest = trimmed(holder, from, to - 1);
    if (!rest) return null;
    to = rest.to;
  }
  return { from, to };
}

/**
 * Whether an empty pair can go at `pos`: not inside a piece that isn't
 * text, such as a link's address or an HTML tag.
 */
function placeable(holder: Holder, pos: number): boolean {
  if (loneBackslash(holder, pos - 1)) return false;
  return holder.nodes.every((node) => {
    if (pos <= node.from || pos >= node.to) return true;
    const inner = innerOf(node);
    return inner !== null && pos >= inner.from && pos <= inner.to;
  });
}

/** What a piece of the selection is to a format. */
interface Piece {
  /** Which of the selection's ranges it is a piece of. */
  range: number;
  /** Whether it has the format. */
  on: boolean;
  /** Its text; a place, for an empty pair. */
  from: number;
  to: number;
  /** The changes that take the format off it, if it is on. */
  off: Change[];
  /**
   * Those of `off` that take out the backslashes a press put in with the
   * marks, for a pair it wrote: one that keeps a fence from opening stays
   * (see "Escapes").
   */
  backslashes?: Change[];
  /** The changes that put it on, if it isn't. */
  add: Change[];
  /** The marks `add` writes, to remember. */
  writes: WrittenMark[];
  /**
   * Where the caret goes after `add`, for a piece that says: a position
   * before the changes, and how far past where it maps to.
   */
  caret?: { at: number; assoc: 1 | -1; plus: number };
  /** For lines Code fences: all of them, which no other piece can be in. */
  lines?: Span;
  /**
   * For text a pair of marks goes around: the holder it is in, and the
   * changes in `add` that put in the opening and the closing mark, for
   * "Escapes". For an empty pair, the one change that puts in both, and
   * no closing mark: it is checked for fences only.
   */
  pair?: { holder: Holder; open: Change; close: Change | null };
}

const cut = (from: number, to: number): Change => ({ from, to, insert: "" });
const put = (at: number, insert: string): Change => ({ from: at, to: at, insert });

/**
 * The piece `from` to `to` as on, if a press wrote the marks of `kind`
 * around it (see "On or off"): its changes take those marks off.
 */
function remembered(
  memory: readonly Written[],
  kind: Written["kind"],
  range: number,
  from: number,
  to: number,
): Piece | null {
  const pair = pairAround(memory, kind, from, to);
  if (!pair?.close) return null;
  // And the backslashes it put before the user's own marks (see
  // "Escapes"), which are the press's too.
  const backslashes = pair.escapes.map((escape) => cut(escape.from, escape.to));
  return {
    range,
    from,
    to,
    on: true,
    off: [cut(pair.from, pair.to), ...backslashes, cut(pair.close.from, pair.close.to)],
    backslashes,
    add: [],
    writes: [],
  };
}

/** The changes that take `node`'s marks off: its first and last child. */
function unmarked(node: SyntaxNode): Change[] {
  const first = node.firstChild;
  const last = node.lastChild;
  if (!first || !last || first.to > last.from) return [];
  return [cut(first.from, first.to), cut(last.from, last.to)];
}

/** A piece of `kind`, a format written as a pair of marks. */
function markPiece(
  holder: Holder,
  kind: MarkKind,
  range: number,
  span: Span,
  memory: readonly Written[],
): Piece | null {
  const empty = span.from === span.to;
  // The selection as the last press left it, or the text it put marks
  // around: one of them is what a second press finds. Even where the marks
  // made a code span (`****` put between two backticks): they are the
  // press's to take off.
  const asIs = remembered(memory, kind, range, span.from, span.to);
  if (asIs) return asIs;
  if (inCode(holder, span.from, span.to)) return null;
  const text = empty ? span : unescaped(holder, widened(holder, span));
  if (!text) return null;
  const { from, to } = text;
  const piece = { range, from, to, writes: [] };
  const hugged = remembered(memory, kind, range, from, to);
  if (hugged) return hugged;
  const spans = holder.nodes.filter((node) => node.name === NODE[kind]);
  const inside = around(holder, NODE[kind], from, to);
  if (inside) return { ...piece, on: true, off: unmarked(inside), add: [] };
  const { write } = MARK[kind];
  if (empty && (!placeable(holder, from) || holder.fence)) return null;
  if (empty) {
    const pair = put(from, write + write);
    return {
      ...piece,
      on: false,
      off: [],
      add: [pair],
      writes: [{ kind, open: pair, close: write.length }],
      caret: { at: from, assoc: -1, plus: write.length },
      pair: { holder, open: pair, close: null },
    };
  }
  // The spans of the format in it: all of its text, or not.
  const within = spans.filter((node) => node.from >= from && node.to <= to);
  const outer = within.filter(
    (node) => !within.some((other) => other !== node && other.from <= node.from && node.to <= other.to),
  );
  // Whether there is text from `a` to `b`: not spaces, nor other marks.
  const hasText = (a: number, b: number) => {
    for (let pos = a; pos < b; pos += 1)
      if (
        !skipped(holder, pos) &&
        !holder.marks.some((mark) => pos >= mark.from && pos < mark.to)
      )
        return true;
    return false;
  };
  let at = from;
  let covered = outer.length > 0;
  for (const node of outer) {
    if (hasText(at, node.from)) covered = false;
    at = node.to;
  }
  if (hasText(at, to)) covered = false;
  if (covered)
    return { ...piece, on: true, off: outer.flatMap(unmarked), add: [] };
  // Around it and the spans it touches, which lose their own marks.
  let start = from;
  let end = to;
  const taken = new Set<SyntaxNode>(within);
  for (let again = true; again; ) {
    again = false;
    for (const node of spans) {
      if (taken.has(node) || node.to < start || node.from > end) continue;
      // Not one it is inside of: that would be `around`.
      if (node.from <= start && node.to >= end) continue;
      taken.add(node);
      start = Math.min(start, node.from);
      end = Math.max(end, node.to);
      again = true;
    }
  }
  const open = put(start, write);
  const close = put(end, write);
  return {
    ...piece,
    on: false,
    off: [],
    add: [open, ...[...taken].flatMap(unmarked), close],
    writes: [{ kind, open, close }],
    pair: { holder, open, close },
  };
}

/** The longest run of backticks in `text`. */
function longestRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return longest;
}

/** The changes that take a code span's backticks off. */
function uncoded(state: EditorState, node: SyntaxNode): Change[] {
  const first = node.firstChild;
  const last = node.lastChild;
  if (!first || !last || first.to > last.from) return [];
  const text = state.doc.sliceString(first.to, last.from);
  // The space inside each end, where it is there for a backtick's sake.
  const inner = text.slice(1, -1);
  const padded =
    text.length >= 2 &&
    text.startsWith(" ") &&
    text.endsWith(" ") &&
    (inner.startsWith("`") || inner.endsWith("`"));
  return [
    cut(first.from, first.to + (padded ? 1 : 0)),
    cut(last.from - (padded ? 1 : 0), last.to),
  ];
}

/** A piece of inline code. */
function codePiece(
  state: EditorState,
  holder: Holder,
  range: number,
  span: Span,
  memory: readonly Written[],
): Piece | null {
  // As the last press left it, before anything the tree says: an empty
  // pair may have made a code span with two backticks further on, and
  // its marks aren't the pair's.
  const asIs = remembered(memory, "code", range, span.from, span.to);
  if (asIs) return asIs;
  // Widened as for the others: backticks inside an HTML tag or an
  // address make no code span.
  const { from, to } = span.from === span.to ? span : widened(holder, span);
  const piece = { range, from, to, writes: [] };
  const hugged = remembered(memory, "code", range, from, to);
  if (hugged) return hugged;
  const inside = around(holder, "InlineCode", from, to);
  if (inside) return { ...piece, on: true, off: uncoded(state, inside), add: [] };
  if (from === to) {
    if (!placeable(holder, from)) return null;
    const pair = put(from, "``");
    return {
      ...piece,
      on: false,
      off: [],
      add: [pair],
      writes: [{ kind: "code", open: pair, close: 1 }],
      caret: { at: from, assoc: -1, plus: 1 },
    };
  }
  // Around it and the code spans it reaches into or touches.
  const taken = holder.nodes.filter(
    (node) => node.name === "InlineCode" && node.from <= to && node.to >= from,
  );
  let start = Math.min(from, ...taken.map((node) => node.from));
  const end = Math.max(to, ...taken.map((node) => node.to));
  // A backslash before the backticks would escape the first of them.
  if (loneBackslash(holder, start - 1)) start -= 1;
  const cuts = taken.flatMap((node) => uncoded(state, node));
  // Its text as it will be, to count the backticks in.
  let text = "";
  let done = start;
  for (const { from: cutFrom, to: cutTo } of cuts) {
    text += state.doc.sliceString(done, cutFrom);
    done = cutTo;
  }
  text += state.doc.sliceString(done, end);
  const ticks = "`".repeat(longestRun(text) + 1);
  // CommonMark takes one space off each end, so a backtick at an end can
  // be told from the marks.
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  const open = put(start, ticks + pad);
  const close = put(end, pad + ticks);
  return {
    ...piece,
    on: false,
    off: [],
    add: [open, ...cuts, close],
    writes: [{ kind: "code", open, close }],
  };
}

/** An address a link can be made of by itself. */
const ADDRESS = /^(?:https?:\/\/|mailto:)\S+$/i;

/** A link that is one whatever the document defines: not a bare `[text]`. */
function isLink(node: SyntaxNode): boolean {
  return (
    node.name === "Link" &&
    (node.getChildren("LinkMark").length >= 3 || node.getChild("LinkLabel") !== null)
  );
}

/** The changes that leave a link's text and take the rest. */
function unlinked(state: EditorState, node: SyntaxNode): Change[] {
  const inner = innerOf(node);
  if (!inner) return [];
  const url = node.getChild("URL");
  // A link with no text is its address: `[](address)` was made of one.
  if (url && state.doc.sliceString(inner.from, inner.to).trim() === "") {
    const address = state.doc.sliceString(url.from, url.to);
    return [
      {
        from: node.from,
        to: node.to,
        insert: /^<.*>$/.test(address) ? address.slice(1, -1) : address,
      },
    ];
  }
  return [cut(node.from, inner.from), cut(inner.to, node.to)];
}

/** `address` as a link's destination. */
function destination(address: string): string {
  let depth = 0;
  for (const ch of address) {
    if (ch === "(") depth += 1;
    else if (ch === ")" && (depth -= 1) < 0) break;
  }
  return depth !== 0 && !/[<>]/.test(address) ? `<${address}>` : address;
}

/** Whether the `[`s and `]`s of `from` to `to` pair up, outside its pieces. */
function balanced(holder: Holder, from: number, to: number): boolean {
  let depth = 0;
  for (let pos = from; pos < to; pos += 1) {
    const ch = holder.text[pos - holder.from];
    if (ch !== "[" && ch !== "]") continue;
    if (inAtom(holder, pos)) continue;
    depth += ch === "[" ? 1 : -1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** A piece of a link. */
function linkPiece(
  state: EditorState,
  holder: Holder,
  range: number,
  span: Span,
  caret: number | null,
  memory: readonly Written[],
): Piece | null {
  // A link a press wrote, whatever the tree makes of it now: `[]()` put
  // between two backticks is a code span's text.
  const wrote = linkAround(memory, span.from, span.to);
  if (wrote?.close)
    return {
      range,
      from: span.from,
      to: span.to,
      on: true,
      off: [cut(wrote.from, wrote.to), cut(wrote.close.from, wrote.close.to)],
      add: [],
      writes: [],
    };
  const links = holder.nodes.filter(isLink);
  const empty = span.from === span.to;
  const inside = links.filter((node) =>
    empty
      ? node.from < span.from && span.to < node.to
      : node.from < span.to && node.to > span.from,
  );
  if (inside.length > 0) {
    // The outermost: a link can't be in a link's text, but an image can.
    const outer = inside.filter(
      (node) => !inside.some((other) => other !== node && other.from <= node.from && node.to <= other.to),
    );
    return {
      range,
      from: span.from,
      to: span.to,
      on: true,
      off: outer.flatMap((node) => unlinked(state, node)),
      add: [],
      writes: [],
    };
  }
  if (inCode(holder, span.from, span.to)) return null;
  // An address the caret is in or beside is the whole of the piece.
  const beside =
    caret === null
      ? null
      : holder.nodes.find(
          (node) =>
            (node.name === "URL" || node.name === "Autolink") &&
            node.from <= caret &&
            caret <= node.to,
        );
  const text = beside ?? (empty ? span : unescaped(holder, widened(holder, span)));
  if (!text) return null;
  const { from, to } = text;
  const piece = { range, from, to, on: false, off: [], writes: [] };
  // After `]` the `[` would make a reference of the two (`[a][b]`), and
  // after `!` an image.
  const before = state.doc.sliceString(Math.max(0, from - 1), from);
  if (before === "]" || before === "!") return null;
  // Bracketed text in it would be read as a link of its own, and a link
  // can't hold another: `[a [b] c]()` is no link around `[b]`.
  if (
    holder.nodes.some(
      (node) => node.name === "Link" && node.from >= from && node.to <= to,
    )
  )
    return null;
  if (from === to && !placeable(holder, from)) return null;
  if (from === to) {
    const link = put(from, "[]()");
    return {
      ...piece,
      add: [link],
      writes: [{ kind: "link", open: link, close: 1 }],
      caret: { at: from, assoc: -1, plus: 1 },
    };
  }
  let address = state.doc.sliceString(from, to);
  const autolink = holder.nodes.find(
    (node) => node.name === "Autolink" && node.from === from && node.to === to,
  );
  const url = autolink?.getChild("URL");
  if (url) address = state.doc.sliceString(url.from, url.to);
  if (ADDRESS.test(address))
    return {
      ...piece,
      add: [{ from, to, insert: `[](${destination(address)})` }],
      caret: { at: from, assoc: -1, plus: 1 },
    };
  if (!balanced(holder, from, to)) return null;
  const open = put(from, "[");
  const close = put(to, "]()");
  return {
    ...piece,
    add: [open, close],
    writes: [{ kind: "link", open, close }],
    caret: { at: to, assoc: -1, plus: 2 },
  };
}

/** A range's lines fenced, or its fences taken off, as a piece. */
function fencePiece(
  state: EditorState,
  range: number,
  span: SelectionRange,
  lines: ReturnType<typeof fenceLines>,
): Piece | null {
  if (lines.other) return null;
  // On the lines' text: an end at the start of the line below would land
  // past the closing fence.
  const start = state.doc.line(lines.first).from;
  const end = state.doc.line(lines.last).to;
  const within = (pos: number) => Math.max(start, Math.min(pos, end));
  const piece = {
    range,
    from: within(span.from),
    to: within(span.to),
    lines: { from: start, to: end },
  };
  if (lines.fenced)
    return { ...piece, on: true, off: lines.fenced, add: [], writes: [] };
  const [open, close] = fence(state.doc, lines.first, lines.last);
  return {
    ...piece,
    on: false,
    off: [],
    add: [open, close],
    writes: [{ kind: "fence", open, close }],
  };
}

/**
 * Whether `range` is in a code span, where the other inline formats do
 * nothing: for Editor.formats().
 */
export function inCodeSpan(
  state: EditorState,
  tree: Tree,
  range: SelectionRange,
): boolean {
  if (range.empty) {
    const holder = holderAt(state, tree, range.from);
    return holder !== null && holder !== "empty" && inCode(holder, range.from, range.from);
  }
  const spans = holdersIn(state, tree, range.from, range.to).flatMap((holder) => {
    const span = trimmed(holder, range.from, range.to);
    return span ? [{ holder, span }] : [];
  });
  return (
    spans.length > 0 &&
    spans.every(({ holder, span }) => inCode(holder, span.from, span.to))
  );
}

/**
 * What a line has before its text starts: `>`s, a list marker and a
 * task's box, each list marker and box with a space after it.
 */
const STARTS_TEXT =
  /^(?:[ \t]*>|[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]|[ \t]*\[[ xX]\][ \t])*[ \t]*$/;

/**
 * Whether an empty pair of `~~` at `pos` would open a fenced code block:
 * it would be the first thing on its line, after the line's `>`s and list
 * markers. All of the document below it would turn into code until
 * something was typed in the pair, so Strikethrough does nothing there.
 */
function opensFence(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return /^(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)]|\[[ xX]\])(?=[ \t]|$))*[ \t]*$/.test(
    line.text.slice(0, pos - line.from),
  );
}

/** Whether `pos` is in a table. */
function isTableRow(tree: Tree, pos: number): boolean {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent)
    if (node.name === "Table") return true;
  return false;
}

/** The pieces of range `index` of `ranges`, for `kind`. */
function piecesOf(
  state: EditorState,
  tree: Tree,
  kind: InlineKind,
  range: SelectionRange,
  index: number,
  memory: readonly Written[],
): Piece[] {
  const { doc } = state;
  let { from, to } = range;
  if (kind === "code") {
    // Past the spaces at its ends, to see whether it spans lines.
    const text = doc.sliceString(from, to);
    const lead = text.length - text.trimStart().length;
    // Nothing but spaces and line breaks is nothing to fence.
    const some = lead < text.length;
    if (some) {
      from += lead;
      to -= text.length - text.trimEnd().length;
    }
    // Backticks a press put around it: a code span that took in more
    // than one line, as one can that is widened over emphasis that does,
    // is taken off as a code span, not fenced.
    const asIs =
      remembered(memory, "code", index, range.from, range.to) ??
      remembered(memory, "code", index, from, to);
    if (asIs) return [asIs];
    const across = some && doc.lineAt(from).number !== doc.lineAt(to).number;
    const lines = fenceLines(
      state,
      tree,
      across ? EditorSelection.range(from, to) : range,
      memory,
    );
    // In a fenced code block Code takes the fences off; a selection that
    // spans lines gets them, or loses them.
    if (lines.fenced || lines.other || across) {
      const piece = fencePiece(state, index, range, lines);
      return piece ? [piece] : [];
    }
    from = range.from;
    to = range.to;
  }
  const piece = (holder: Holder, span: Span, caret: number | null) => {
    if (kind === "code") return codePiece(state, holder, index, span, memory);
    if (kind === "link") return linkPiece(state, holder, index, span, caret, memory);
    return markPiece(holder, kind, index, span, memory);
  };
  if (range.empty) {
    const holder = holderAt(state, tree, from);
    if (holder === null) {
      // An empty pair a press wrote that Markdown reads as a block of its
      // own: `****` alone on a line is a thematic break.
      const stray =
        kind === "link" ? null : remembered(memory, kind, index, from, from);
      return stray ? [stray] : [];
    }
    if (holder === "empty") {
      const line = doc.lineAt(from);
      const table = isTableRow(tree, from);
      // Not where what is put would be more of an HTML block above.
      if (line.length === 0 && joins(doc, tree, line) && !isTableRow(tree, line.from - 1))
        return [];
      // Only where text could start: after the line's markers, with
      // nothing after it. Not in a list marker, or before one.
      if (
        !table &&
        !(
          STARTS_TEXT.test(line.text.slice(0, from - line.from)) &&
          /^[ \t]*$/.test(line.text.slice(from - line.from))
        )
      )
        return [];
      // A holder of nothing, for the empty pair that starts one.
      const none: Holder = {
        node: tree.topNode,
        from,
        to: from,
        text: "",
        skips: [],
        marks: [],
        nodes: [],
        fence: kind === "strikethrough" && opensFence(state, from),
      };
      const made = piece(none, { from, to: from }, null);
      return made ? [made] : [];
    }
    // The word the caret is strictly inside, if it is no code span's.
    const word = state.wordAt(from);
    const span =
      word && word.from < from && from < word.to && !inCode(holder, from, from)
        ? (trimmed(holder, word.from, word.to) ?? { from, to: from })
        : { from, to: from };
    if (kind === "strikethrough" && span.from === span.to)
      holder.fence = opensFence(state, from);
    const made = piece(holder, span, from);
    return made ? [made] : [];
  }
  const holders = holdersIn(state, tree, from, to);
  const spans = holders.flatMap((holder) => {
    const span = trimmed(holder, from, to);
    return span ? [{ holder, span }] : [];
  });
  // A link is one holder's: its text can't span two.
  if (kind === "link" && spans.length !== 1) return [];
  return spans.flatMap(({ holder, span }) => {
    const made = piece(holder, span, null);
    return made ? [made] : [];
  });
}

/** What a format is to the selection, and the edit that toggles it. */
export interface InlinePlan {
  /** Whether all of the selection has the format: the press takes it off. */
  on: boolean;
  /** Whether the press does anything. */
  any: boolean;
  /** The edit, or null if there is nothing to do. */
  edit(): Edit | null;
}

/**
 * `kind` for `ranges` of `state`, read on `tree`, which reaches the end of
 * the last range's line. See the top of this file.
 */
export function inlinePlan(
  state: EditorState,
  tree: Tree,
  kind: InlineKind,
  memory: readonly Written[],
  ranges: readonly SelectionRange[] = state.selection.ranges,
): InlinePlan {
  const pieces = ranges.flatMap((range, index) =>
    piecesOf(state, tree, kind, range, index, memory),
  );
  const any = pieces.length > 0;
  const on = any && pieces.every((piece) => piece.on);
  return {
    on,
    any,
    edit() {
      if (!any) return null;
      if (on) {
        const off = pieces.flatMap((piece) => piece.off);
        // Taking `~~` out never makes a run of `~` longer, but taking out
        // the backslash before a `~` can. Only strikethrough escapes a `~`.
        const changes =
          kind === "strikethrough"
            ? unfenced(state.doc, off, pieces.flatMap((piece) => piece.backslashes ?? []))
            : off;
        if (!changes) return null;
        return {
          fresh: false,
          changes,
          writes: [],
          selection: (map) =>
            selectionOf(state, ranges.map((range) => mapped(range, map))),
        };
      }
      const adding = merged(pieces.filter((piece) => !piece.on));
      const escapes = escapesFor(state, kind, adding, memory);
      if (!escapes) return null;
      return {
        fresh: pieces.every((piece) => !piece.on),
        // The backslashes after the marks, so that one put in where a mark
        // goes in too goes after it, next to the character it escapes.
        changes: [
          ...adding.flatMap((piece) => piece.add),
          ...[...escapes.values()].flat(),
        ],
        writes: adding.flatMap((piece) =>
          piece.writes.map((mark) => {
            const own = escapes.get(piece);
            return own ? { ...mark, escapes: own } : mark;
          }),
        ),
        selection: (map) =>
          selectionOf(
            state,
            ranges.map((range, index) => after(range, index, pieces, adding, map)),
          ),
      };
    },
  };
}

/**
 * The pieces to put the format on, without those another one covers: a
 * caret in or beside a piece, or the same word twice.
 */
function merged(pieces: readonly Piece[]): Piece[] {
  const kept: Piece[] = [];
  const fenced = pieces.flatMap((piece) => (piece.lines ? [piece.lines] : []));
  for (const piece of [...pieces].sort((a, b) => a.from - b.from || b.to - a.to)) {
    // Not a code span on a line another range's fence goes around.
    if (
      !piece.lines &&
      fenced.some((lines) => piece.from >= lines.from && piece.to <= lines.to)
    )
      continue;
    // Nor one that another holds or runs into: two selections in one word.
    const last = kept.at(-1);
    if (last && piece.from <= last.to && (piece.to <= last.to || piece.from < last.to))
      continue;
    kept.push(piece);
  }
  return kept;
}

/** Range `index` after the format was put on `adding`. */
function after(
  range: SelectionRange,
  index: number,
  pieces: readonly Piece[],
  adding: readonly Piece[],
  map: ChangeDesc,
): SelectionRange {
  const own = pieces.filter((piece) => piece.range === index);
  // A caret that the edit places: in an empty pair, or a link's address.
  const placed = own.find((piece) => piece.caret && adding.includes(piece));
  if (placed?.caret) {
    const { at, assoc, plus } = placed.caret;
    return EditorSelection.cursor(map.mapPos(at, assoc) + plus);
  }
  // A caret at the end of text the marks went around stays inside them.
  if (range.empty && adding.some((piece) => piece.to === range.head && piece.from < piece.to))
    return EditorSelection.cursor(map.mapPos(range.head, -1));
  if (range.empty || own.length === 0) return mapped(range, map);
  // On the text the marks went around.
  const from = map.mapPos(Math.min(...own.map((piece) => piece.from)), 1);
  const to = Math.max(from, map.mapPos(Math.max(...own.map((piece) => piece.to)), -1));
  return range.anchor <= range.head
    ? EditorSelection.range(from, to)
    : EditorSelection.range(to, from);
}

/** The character each kind's marks are written with. */
const MARK_CHAR: Record<MarkKind, string> = { bold: "*", italic: "*", strikethrough: "~" };

/**
 * How many times a press reads its marks' holder again for the user's
 * marks they pair with, before it gives up and does nothing (see
 * "Escapes").
 */
const ESCAPE_ROUNDS = 16;

/** @lezer/markdown's Element, as far as this file reads it. */
interface InlineElement {
  readonly type: number;
  readonly from: number;
  readonly to: number;
  /** Not in its declaration, but how the package reads it: see "Escapes". */
  readonly children?: readonly InlineElement[];
}

/** @lezer/markdown's MarkdownParser, as far as this file reads it. */
interface InlineParser {
  parseInline(text: string, offset: number): InlineElement[];
  readonly nodeSet: { readonly types: readonly { readonly name: string }[] };
}

/**
 * `text`, which starts at `offset` in the document, with `changes` made,
 * which are in the order `ordered()` in format.ts gives them: the text,
 * where each change's insert starts in it, and where a character of `text`
 * that no change takes out goes.
 */
function rewritten(text: string, offset: number, changes: readonly Change[]) {
  let out = "";
  let done = 0;
  const at = new Map<Change, number>();
  for (const change of changes) {
    out += text.slice(done, change.from - offset);
    at.set(change, out.length);
    out += change.insert;
    done = change.to - offset;
  }
  out += text.slice(done);
  const place = (pos: number) => {
    let by = 0;
    for (const change of changes) {
      if (change.from > pos) break;
      if (change.to <= pos) by += change.insert.length - (change.to - change.from);
    }
    return pos - offset + by;
  };
  return { text: out, at, place };
}

/**
 * What a line can have before the text a fence could open at: `>`s, list
 * markers and spaces. Not a task's box: `- [ ] ~~~` is a task.
 */
const BEFORE_FENCE = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))*[ \t]*$/;

/**
 * Whether a fence could open at `pos`: what is before it on its line is
 * BEFORE_FENCE. Read a little at a time, up to the first character no
 * line marker has, which in a table's row is soon.
 */
function fenceCanOpen(doc: Text, pos: number): boolean {
  const line = doc.lineAt(pos);
  let before = "";
  for (let from = line.from; from < pos; from += 64) {
    const part = doc.sliceString(from, Math.min(pos, from + 64));
    if (/[^ \t>\-+*\d.)]/.test(part)) return false;
    before += part;
  }
  return BEFORE_FENCE.test(before);
}

/** A character a line's `>`s, list markers and spaces are made of. */
const MARKER = /[ \t>\-+*\d.)]/;

/**
 * Whether `head`, the start of a line, opens a fence of `~`: three or
 * more after what BEFORE_FENCE allows.
 */
function opensTildeFence(head: string): boolean {
  let start = 0;
  while (start < head.length && MARKER.test(head[start])) start += 1;
  return head.startsWith("~~~", start) && BEFORE_FENCE.test(head.slice(0, start));
}

/**
 * The start of `line` once `cuts`, changes that only take text out, are
 * made: up to three characters past the first that no line marker has,
 * which is all opensTildeFence reads. Read a little at a time, as
 * fenceCanOpen reads, so a long line costs no more than a short one.
 */
function headAfter(doc: Text, line: Line, cuts: readonly Change[]): string {
  const inside = cuts
    .filter((cut) => cut.from >= line.from && cut.to <= line.to)
    .sort((a, b) => a.from - b.from);
  let head = "";
  let start = -1;
  let next = 0;
  for (let from = line.from; from < line.to; from += 64) {
    const part = doc.sliceString(from, Math.min(line.to, from + 64));
    for (let i = 0; i < part.length; i += 1) {
      const pos = from + i;
      while (next < inside.length && inside[next].to <= pos) next += 1;
      if (next < inside.length && inside[next].from <= pos) continue;
      head += part[i];
      if (start < 0 && !MARKER.test(part[i])) start = head.length - 1;
      if (start >= 0 && head.length >= start + 3) return head;
    }
  }
  return head;
}

/**
 * `cuts`, which take strikethrough off, without those of `backslashes`,
 * the backslashes a press put in with the marks, whose `~` would
 * otherwise join a run of three or more at a line's start, which opens a
 * fence: the first of them on the line stays, then the next, until it
 * opens none. Null if it opens one still (see "Escapes").
 */
function unfenced(
  doc: Text,
  cuts: readonly Change[],
  backslashes: readonly Change[],
): Change[] | null {
  let kept = [...cuts];
  const numbers = new Set(backslashes.map((cut) => doc.lineAt(cut.from).number));
  for (const number of numbers) {
    const line = doc.line(number);
    // Already a fence's start, which the tree reads as none: a later line
    // indented four spaces or more past its block. Nothing the press
    // takes out makes it one.
    if (opensTildeFence(headAfter(doc, line, []))) continue;
    const own = backslashes
      .filter((cut) => cut.from >= line.from && cut.to <= line.to)
      .sort((a, b) => a.from - b.from);
    for (const cut of own) {
      if (!opensTildeFence(headAfter(doc, line, kept))) break;
      kept = kept.filter((change) => change.from !== cut.from || change.to !== cut.to);
    }
    if (opensTildeFence(headAfter(doc, line, kept))) return null;
  }
  return kept;
}

/**
 * Where each line of `text`, a holder's text as @lezer/markdown reads it,
 * starts, where a fence could open: the first, if `first`, and each after
 * a line break.
 */
function lineStarts(text: string, first: boolean): number[] {
  const starts = first ? [0] : [];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/**
 * Whether a mark put in at `at` in `text`, a holder's text as
 * @lezer/markdown reads it, would be in a run of `~` at the start of its
 * line: a `~` just before it or at it, and nothing but spaces and other
 * `~`s between it and the line's start, where a fence could open. `first`
 * says whether one could at the start of the holder's first line.
 */
function atFenceStart(text: string, first: () => boolean, at: number): boolean {
  if (text[at - 1] !== "~" && text[at] !== "~") return false;
  const start = at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0;
  let pos = start;
  while (pos < at && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  while (pos < at && text[pos] === "~") pos += 1;
  return pos === at && (start > 0 || first());
}

/**
 * The backslashes to put before the user's own marks in the pieces'
 * holders, by the piece whose marks they would pair with, or join into a
 * fence; null if they don't settle, or no backslash keeps the fence from
 * opening (see "Escapes").
 */
function escapesFor(
  state: EditorState,
  kind: InlineKind,
  pieces: readonly Piece[],
  memory: readonly Written[],
): Map<Piece, Change[]> | null {
  const escapes = new Map<Piece, Change[]>();
  if (!(kind in MARK_CHAR)) return escapes;
  const char = MARK_CHAR[kind as MarkKind];
  const parser = state.facet(language)?.parser as unknown as InlineParser | undefined;
  if (!parser || typeof parser.parseInline !== "function") return escapes;
  const byHolder = new Map<Holder, Piece[]>();
  for (const piece of pieces) {
    if (!piece.pair) continue;
    const list = byHolder.get(piece.pair.holder) ?? [];
    list.push(piece);
    byHolder.set(piece.pair.holder, list);
  }
  const wrote = (pos: number) =>
    memory.some(
      (mark) =>
        (pos >= mark.from && pos < mark.to) ||
        (mark.close !== null && pos >= mark.close.from && pos < mark.close.to),
    );
  for (const [holder, own] of byHolder) {
    // As @lezer/markdown reads the holder (BlockContext's `scrub`): a
    // quote's `>` on a later line is a space to it.
    let text = holder.text;
    for (const skip of holder.skips)
      if (text[skip.from - holder.from] === ">")
        text =
          text.slice(0, skip.from - holder.from) +
          " ".repeat(skip.to - skip.from) +
          text.slice(skip.to - holder.from);
    // Each change once, as the edit makes them (format.ts, `ordered`): two
    // pieces can take the same span's marks off.
    const seen = new Set<string>();
    const marks = own
      .flatMap((piece) => piece.add)
      .filter((change) => {
        const key = `${change.from} ${change.to} ${change.insert}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    // Whether the holder's first line starts where a fence could open:
    // after nothing but a line's `>`s and list markers. Read once, if
    // asked.
    let opens: boolean | undefined;
    const first = () => (opens ??= fenceCanOpen(state.doc, holder.from));
    // Whether a mark the press puts in could join a `~` into a run at a
    // line's start: then the runs there are read for fences.
    const fences =
      char === "~" &&
      marks.some(
        (change) =>
          change.insert !== "" && atFenceStart(text, first, change.from - holder.from),
      );
    // The pieces a pair of marks goes around, whose marks can pair with
    // the user's: not an empty pair ("Fences", at the top of this file).
    const pairs = own.filter((piece) => piece.pair!.close !== null);
    // The user's own marks: characters Markdown reads as text, and no
    // press wrote, that a mark could be made of.
    const literal: number[] = [];
    if (pairs.length > 0 || fences)
      for (let i = holder.text.indexOf(char); i >= 0; i = holder.text.indexOf(char, i + 1)) {
        const pos = holder.from + i;
        if (
          !holder.marks.some((mark) => pos >= mark.from && pos < mark.to) &&
          !skipped(holder, pos) &&
          !inAtom(holder, pos) &&
          !wrote(pos)
        )
          literal.push(pos);
      }
    if (literal.length === 0 && !fences) continue;
    const escaped = new Map<number, Piece>();
    let settled = false;
    for (let round = 0; round < ESCAPE_ROUNDS && !settled; round += 1) {
      const changes = [
        ...marks,
        ...[...escaped.keys()].map((pos) => put(pos, "\\")),
      ].sort((a, b) => a.from - b.from || a.to - a.from - (b.to - b.from));
      const after = rewritten(text, holder.from, changes);
      // Where each piece's marks are, and each literal not yet escaped.
      const ours = own.flatMap((piece) => {
        const { open, close } = piece.pair!;
        return (close ? [open, close] : [open]).map((mark) => {
          const from = after.at.get(mark)!;
          return { piece, from, to: from + mark.insert.length, pair: close !== null };
        });
      });
      const users = new Map<number, number>();
      for (const pos of literal) if (!escaped.has(pos)) users.set(after.place(pos), pos);
      let found = false;
      // A node whose marks are one of ours and one of the user's.
      const visit = (elements: readonly InlineElement[]) => {
        for (const element of elements) {
          const children = element.children ?? [];
          if (children.length === 0) continue;
          const nodeMarks = children.filter((child) =>
            parser.nodeSet.types[child.type].name.endsWith("Mark"),
          );
          const withOurs = ours.find(
            (mark) =>
              mark.pair &&
              nodeMarks.some((child) => child.from < mark.to && child.to > mark.from),
          );
          if (withOurs)
            for (const child of nodeMarks)
              for (let at = child.from; at < child.to; at += 1) {
                const pos = users.get(at);
                if (pos === undefined) continue;
                escaped.set(pos, withOurs.piece);
                found = true;
              }
          visit(children);
        }
      };
      if (pairs.length > 0 && users.size > 0) visit(parser.parseInline(after.text, 0));
      // A run of three `~` or more at a line's start that one of ours is
      // in: the first of the user's `~` among its first three is escaped,
      // which leaves fewer than three before the backslash.
      if (fences)
        for (const start of lineStarts(after.text, first())) {
          let from = start;
          while (after.text[from] === " " || after.text[from] === "\t") from += 1;
          let to = from;
          while (after.text[to] === "~") to += 1;
          if (to - from < 3) continue;
          const mark = ours.find((mark) => mark.from < to && mark.to > from);
          if (!mark) continue;
          let at = from;
          while (at < from + 3 && !users.has(at)) at += 1;
          // None of them is the user's to escape: the press does nothing.
          if (at === from + 3) return null;
          escaped.set(users.get(at)!, mark.piece);
          found = true;
        }
      settled = !found;
    }
    if (!settled) return null;
    for (const [pos, piece] of escaped) {
      const list = escapes.get(piece) ?? [];
      list.push(put(pos, "\\"));
      escapes.set(piece, list);
    }
  }
  for (const list of escapes.values()) list.sort((a, b) => a.from - b.from);
  return escapes;
}
