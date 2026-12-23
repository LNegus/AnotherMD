// Live preview's inline half: headings, bold, italic,
// strikethrough, inline code and links. The mechanism, and the rule for
// which lines are being edited, are in index.ts. Node names are
// @lezer/markdown's, with GFM (lang-markdown's markdownLanguage).
//
// What each construct hides off the lines being edited, and how it's styled
// on and off them:
// - ATX headings (`#` to `######`): the opening `#`s and the spaces or tabs
//   after them, and a closing run of `#`s with the spaces or tabs before it.
//   The line is drawn at the heading's size, Muya's sizes (h1 1.875em to h6
//   1em, from @muyajs/core's stylesheet), on the edited line too.
// - Setext headings: nothing hidden. The text lines get the heading's size;
//   the `===` or `---` underline stays as it is.
// - Bold, italic and strikethrough: the `**`, `__`, `*`, `_` and `~~`
//   delimiters (EmphasisMark, StrikethroughMark), at any depth of nesting.
//   CodeMirror's highlighting already draws the text bold, italic or struck.
// - Inline code: the backtick runs at both ends, whatever their length. The
//   span, backticks included, gets a grey background.
// - Links, `[text](url "title")`, `[text][ref]`, `[text][]` and `[text]`:
//   everything but the text, so the `[`, and from the `]` to the link's end
//   (destination, title or label, and their brackets). The text is drawn as
//   a link. The last three are reference links, which are links only if the
//   document defines their label (`ref`, or the text for the other two)
//   somewhere, with `[ref]: url`. If it doesn't, nothing is hidden or
//   styled: `[1]` and `[text][missing]` show as typed, as CommonMark has
//   them, though what's inside the brackets (emphasis, code) still hides its
//   own syntax, unless CommonMark may pair an emphasis's marks differently
//   (below). How definitions are found is in references.ts.
//   Every range a link hides or styles is one of the syntax tree's
//   (@lezer/markdown's Link node and its LinkMark, LinkLabel, URL and
//   LinkTitle children), so what counts as a link's destination or label
//   is what the parser says (decided on
//   2026-11-06). The text read here is only a label's, to look it
//   up (references.ts, labelAt), a LinkMark's, to tell `]` from `(`, and
//   the character before a run of links (links(), below).
//   Which brackets go together depends on which labels are defined, and
//   @lezer/markdown groups them as if every label were (a Link node is
//   `[text]` with `(…)`, a label, or nothing after it). So links() below
//   takes a run of adjacent bracket groups from the tree and groups them
//   again the way CommonMark does (its appendix, "look for link or image";
//   commonmark.js parseCloseBracket): `[a][b][c]` with only `c` defined
//   shows `[a]`, then `b` as a link to c's destination.
// - Autolinks, `<https://…>` and `<a@b.c>`: the `<` and `>`. GFM's bare
//   URLs and addresses hide nothing. Both are drawn as links.
// - Images, `![alt](src)`, `![alt][ref]`, `![alt][]` and `![alt]`: their
//   brackets are grouped with a run's like a link's, below, and each image
//   is drawn as images.ts says. A reference image is one
//   only if the document defines its label, as for a link.
// - Not hidden: backslash escapes (`\*` shows as typed; the parser keeps it
//   out of the emphasis), subscript, superscript, emoji, HTML and link
//   reference definitions. Character references are drawn as their
//   characters (characters.ts).
// - Where CommonMark would make a link that the tree has no Link node for,
//   nothing is drawn, and it shows as typed. The tree reads every `[label]`
//   as a link, defined or not, so when one isn't defined it can be missing
//   a link CommonMark has:
//   - `[a][b](/u)` with `b` undefined: CommonMark links `b` to /u. The tree
//     has `[a][b]` as one Link, then `(/u)` as text.
//   - `[x [a] y](/u)` with `a` undefined: CommonMark links `x [a] y`. The
//     tree has `[a]` as the only link (a link can't hold another, so the
//     outer `[` stops counting) and the outer `]` as text.
//   - The same with a label after the outer `]`, `[x [a] y][ref]` (as in
//     CommonMark spec 0.31.2, example 528): the tree has `[a]`, then `]` as
//     text, then `[ref]` as a link of its own. Drawing `ref` as a link
//     there linked the wrong text, so after a `]` that is text, a run that
//     may start with such a label stays as typed (links(), below), unless
//     no `[` comes before that `]` in its paragraph, so that it closes
//     nothing: `x][ref]` links `ref`.
// - The tree's link and CommonMark's may differ in what follows a `]`
//   (linkTails.ts says how this is found):
//   - Where the tree has `(…)` as an inline link's tail and CommonMark
//     doesn't, as with an unclosed `(` in the destination, `[x]((/u )`, the
//     text is drawn as CommonMark has it: a shortcut reference if `x` is
//     defined (`x((/u )`, x linked), and otherwise as typed. The same for
//     an image. CommonMark reads that `(…)` as text, so from its `(` to the
//     end of the paragraph nothing is drawn, nor emphasis reaching into it:
//     what CommonMark makes of the text there can reach past it.
//   - Where the tree's tail is longer than linkTails.ts reads (MAX_TAIL)
//     and CommonMark is still reading it there, or CommonMark reads a tail
//     ending somewhere else, the link or image shows as typed, and so does
//     the rest of the paragraph.
//   - Where the tree has `[label]` as a link's label and CommonMark reads
//     it as text, as the document doesn't define it, a backtick in it can
//     open a code span that ends after it: `[c][`] a` b` c` is `[c][`, the
//     code span `] a`, and ` b` c`, where the tree has ` b` as the code
//     span. From that backtick to the end of the paragraph nothing is
//     drawn, nor emphasis reaching into it.
//   - Where CommonMark may read `(…)` after a `]` as an inline link's tail
//     and the tree doesn't, nothing in it is hidden or styled: in the
//     first two cases above, `[a][b](/u "*t*")` shows as typed, and so does
//     `[x [a] y](<http://e.x>)`, whose autolink would otherwise be drawn
//     as a link where CommonMark has the destination of `x [a] y`'s. Nor is
//     the text before the `]` drawn as a link of its own, nor emphasis
//     reaching into the tail, whose marks CommonMark may not pair.
// - The tree pairs the emphasis delimiters inside every link's brackets
//   among themselves, defined or not, and CommonMark pairs them so only
//   inside a link. Where it reads the brackets as text, a delimiter in
//   them can pair with one outside: `*a [*b] c*` with `b` undefined is
//   `*a [<em>b] c</em>`, where the tree has the first and last `*` as an
//   emphasis. So an emphasis or strikethrough ending after such brackets
//   in its paragraph shows its marks (looseSpans(), below), and so does
//   one ending after other places where the two may pair differently.
//
// A link's text is a <span>, not an <a>, so clicking it only puts the cursor
// there, which shows the link's syntax, and nothing ever navigates the
// page. Ctrl+click (Cmd+click on macOS) opens it instead: each
// link drawn here carries its URL for that, its text with a tooltip, and
// the rest of its markdown on a line being edited (links.ts says how).
import type { Text } from "@codemirror/state";
import { Decoration } from "@codemirror/view";

import type { ThemeSpec } from "../theme.ts";
import { destination, drawImage } from "./images.ts";
import type { Builder, Handlers, SyntaxNode, Tree } from "./index.ts";
import {
  INLINE,
  MAX_TAIL,
  nothingOpen,
  type Span,
  type TreeTail,
  treeTail,
} from "./linkTails.ts";
import { autolinkURL, bareURL, linkSyntax, linkText } from "./links.ts";

const HEADING_LINES = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-lp-h${level}` }),
);
const CODE = Decoration.mark({ class: "cm-lp-code" });

/**
 * Base theme rules for the classes above: the look chosen on 2026-11-26,
 * as changed on 2026-12-07. The colours are the theme's (src/themes.css).
 * - A heading is in the text's font, bold (the highlight style's,
 *   ../theme.ts), on close lines, so a long one wraps close. A heading 1
 *   and 2 are 30 px on lines 1.25 high, and 21 px on lines 1.3 high, at the
 *   default 16 px. The rest step down from there to a heading 4 at the
 *   text's size and a 6 a little under it, as GitHub's do, on lines 1.25
 *   high.
 * - Inline code is in code's font, a little smaller than the text so it
 *   looks the same size, on code's background, with a little room on
 *   either side.
 * - A link is the accent colour, underlined thinly a little below the
 *   text.
 * Dark's inline code has a wash of white, as the layers above the editor
 * do there: every text colour on it reaches 4.5:1 (src/themes.css).
 */
export const inlineTheme: ThemeSpec = {
  ".cm-lp-h1": { fontSize: "1.875em", lineHeight: "1.25" },
  ".cm-lp-h2": { fontSize: "1.3125em", lineHeight: "1.3" },
  ".cm-lp-h3": { fontSize: "1.15em", lineHeight: "1.25" },
  ".cm-lp-h4": { fontSize: "1em", lineHeight: "1.25" },
  ".cm-lp-h5": { fontSize: "0.9em", lineHeight: "1.25" },
  ".cm-lp-h6": { fontSize: "0.85em", lineHeight: "1.25" },
  ".cm-lp-code": {
    fontFamily: "var(--anothermd-code-font)",
    fontSize: "0.86em",
    padding: "0.12em 0.35em",
    borderRadius: "4px",
    backgroundColor: "var(--anothermd-inline-code-bg)",
  },
  ".cm-lp-link, .cm-lp-link *": { color: "var(--anothermd-link)" },
  ".cm-lp-link": {
    textDecoration: "underline",
    textDecorationThickness: "1px",
    textUnderlineOffset: "2px",
  },
};

const isBlank = (ch: string) => ch === " " || ch === "\t";

function atxHeading(level: number) {
  return (node: SyntaxNode, b: Builder) => {
    const line = b.doc.lineAt(node.from);
    b.line(HEADING_LINES[level - 1], line.from);
    const open = node.firstChild;
    if (open?.name !== "HeaderMark") return;
    // The spaces or tabs after the opening marks and before the closing
    // ones, looked for up to the drawn range's ends only (index.ts, Speed).
    let openTo = open.to;
    const blankAt = (pos: number) => isBlank(b.doc.sliceString(pos, pos + 1));
    while (openTo < Math.min(line.to, b.to) && blankAt(openTo)) openTo += 1;
    b.hide(open.from, openTo);
    const close = node.lastChild;
    if (close && close.from > open.from && close.name === "HeaderMark") {
      let closeFrom = close.from;
      while (closeFrom > Math.max(openTo, b.from) && blankAt(closeFrom - 1))
        closeFrom -= 1;
      b.hide(Math.max(closeFrom, openTo), close.to);
    }
  };
}

function setextHeading(level: number) {
  return (node: SyntaxNode, b: Builder) => {
    // Every line before the underline's, in the drawn range.
    const underline = node.lastChild;
    const textTo = b.doc.lineAt(underline ? underline.from : node.to).from - 1;
    const to = Math.min(textTo, b.to);
    for (let pos = Math.max(node.from, b.from); pos <= to; ) {
      const line = b.doc.lineAt(pos);
      b.line(HEADING_LINES[level - 1], line.from);
      pos = line.to + 1;
    }
  };
}

/**
 * An emphasis or strikethrough mark, unless CommonMark may pair its
 * construct's marks differently from the tree: where the construct
 * reaches into a tail CommonMark may read as a link's (Builder.literal),
 * or ends after a link's brackets that CommonMark may read as text, with
 * a delimiter in them (Builder.looseMarks, looseSpans()). Then neither
 * mark is hidden.
 */
function hideMark(node: SyntaxNode, b: Builder) {
  const pair = node.parent ?? node;
  if (!b.literal(pair.from, pair.to) && !b.looseMarks(pair.from, pair.to))
    b.hide(node.from, node.to);
}

/**
 * The `]` that ends a link's text. After it come only `(`, the destination,
 * the title and `)`, or a label, so it is found within five children from
 * the end, however many the text has.
 */
function closingBracket(node: SyntaxNode, b: Builder): SyntaxNode | null {
  let child = node.lastChild;
  for (let n = 0; child && n < 5; n++, child = child.prevSibling)
    if (child.name === "LinkMark" && b.doc.sliceString(child.from, child.to) === "]")
      return child;
  return null;
}

const NOT_BARE_URL = new Set(["Link", "Image", "Autolink", "LinkReference"]);

/** A `[…]`, or an image's `![…]`, in a run of them (see links()). */
interface Group {
  /** The Link or Image node it is part of. */
  node: SyntaxNode;
  /** From the `[` or `![` to the `]`, both included. */
  from: number;
  to: number;
  /** Where the text inside the brackets starts. */
  text: number;
  /** An image's: grouped like a link's, and drawn by images.ts. */
  image: boolean;
  /** A label after a link's text in the tree (`[ref]` or `[]`). */
  label: boolean;
  /**
   * For a link's text that the tree has `(…)` after, as its inline tail:
   * what CommonMark makes of that (treeTail()), and where it ends, the end
   * of its closing `)` LinkMark. Null and -1 for any other group.
   */
  tail: TreeTail | null;
  tailTo: number;
}

const RUN = new Set(["Link", "Image"]);

/**
 * Whether `node`, a Link or Image, has `(…)` after its text that the tree
 * reads as its inline tail and CommonMark may not (treeTail()). Then
 * CommonMark may have that `(…)` as text, which ends a run.
 */
function brokenTail(node: SyntaxNode, b: Builder): boolean {
  const after = closingBracket(node, b)?.nextSibling;
  const end = node.lastChild;
  return (
    after?.name === "LinkMark" &&
    end?.name === "LinkMark" &&
    end.from > after.from &&
    treeTail(b.doc, after.from, end.to) !== "link"
  );
}

/**
 * Whether `next` is a Link or Image straight after `node`, another one,
 * with no text between them to CommonMark either (brokenTail()).
 */
const adjacent = (node: SyntaxNode | null, next: SyntaxNode | null, b: Builder) =>
  node !== null &&
  next !== null &&
  RUN.has(node.name) &&
  RUN.has(next.name) &&
  node.to === next.from &&
  !brokenTail(node, b);

/**
 * A Link or Image node's groups, from its children: its text, then its
 * label if it has one. After the text's `]`, the tree has one of:
 * - `(`, the URL and LinkTitle if any, and `)`, all LinkMarks but those
 *   two (an inline link: @lezer/markdown makes the `(` only when it found
 *   the `)` too), with what CommonMark makes of that tail;
 * - a LinkLabel, `[ref]` or `[]`;
 * - nothing.
 * None if the tree doesn't have it like that, which ends a run there.
 */
function groupsOf(node: SyntaxNode, b: Builder): Group[] {
  const open = node.firstChild;
  if (open?.name !== "LinkMark" || open.from !== node.from) return [];
  const close = closingBracket(node, b);
  if (!close || close.from < open.to) return [];
  const image = node.name === "Image";
  const after = close.nextSibling;
  let tail: TreeTail | null = null;
  let tailTo = -1;
  if (after?.name === "LinkMark") {
    const end = node.lastChild;
    if (end?.name !== "LinkMark" || end.from <= after.from) return [];
    tail = treeTail(b.doc, after.from, end.to);
    tailTo = end.to;
  }
  const text = { node, from: node.from, to: close.to, text: open.to, image, label: false, tail, tailTo };
  if (after?.name !== "LinkLabel") return [text];
  const label = { node, from: after.from, to: after.to, text: after.from + 1, image: false, label: true, tail: null, tailTo: -1 };
  return [text, label];
}

/**
 * Whether the character before `node` is a `]` that the tree has as text:
 * not an escaped one (`\]`, an Escape node), and not the end of a link or
 * image before it, which would be in the same run.
 */
function afterTextBracket(node: SyntaxNode, b: Builder): boolean {
  if (b.doc.sliceString(node.from - 1, node.from) !== "]") return false;
  const prev = node.prevSibling;
  return !(prev && prev.to === node.from && prev.name === "Escape");
}

/**
 * Whether no `[` comes before `pos` in the paragraph, heading or table
 * cell that holds `node`, so that a `]` at `pos` closes no `[` in
 * CommonMark (linkTails.ts, nothingOpen()).
 */
function closesNothing(node: SyntaxNode, pos: number, b: Builder): boolean {
  let container = node.parent;
  while (container && !INLINE.has(container.name)) container = container.parent;
  return container !== null && nothingOpen(container, b.doc, pos);
}

/** How many links back a run is followed to its start; past that, as typed. */
const MAX_RUN = 64;

/**
 * A run of links and images, each straight after the one before, grouped
 * again the way CommonMark groups brackets once it knows which labels are
 * defined. The tree's Link and Image nodes give the groups: each one's
 * text, and its label if it has one. From the run's first group, left to
 * right, a group `g` is:
 * - with `(…)` after it in the tree that CommonMark reads as an inline
 *   link's tail too, an inline link, whatever the labels;
 * - with `(…)` after it in the tree that CommonMark may read as another
 *   tail, or not be done reading at MAX_TAIL ("unknown"), as typed;
 * - with `(…)` after it in the tree that CommonMark reads as text, a
 *   shortcut reference if its text is a defined label (below);
 * - if the next group is a label, and not `[]`: a link with that label if
 *   it is defined, and otherwise `[g]` as typed, and the next group starts
 *   afresh (CommonMark doesn't try `[g]` on its own when a label follows);
 * - if the next group is `[]`: a link with g's text as its label, if
 *   defined; otherwise as typed, and `[]` starts afresh;
 * - otherwise, a link if its text is a defined label (a shortcut), unless
 *   a `(` follows that may start an inline link's tail to CommonMark,
 *   which the tree doesn't have (Builder.literal): then CommonMark may link
 *   the text to a destination the tree has as text, so it stays as typed.
 * Nothing is drawn that reaches into such a tail.
 * A run straight after a `]` that the tree has as text needs care. In
 * CommonMark, that `]` can close a `[` the tree doesn't have (see the top
 * of this file), and the run's first group is then the label of a link
 * from that `[`: in `[link [foo [bar]]][ref]` with `bar` undefined, the
 * link is `link [foo [bar]]`, with `[ref]` as its label, not a link of its
 * own (spec example 528). That happens when the first group is `[]` or a
 * defined label, and the `]` closes a `[`.
 * Which `[` it closes, if any, is a matter of matching brackets in the
 * text, which is the parser's work, so when the first group is `[]` or a
 * defined label, the run stays as typed, as the outer link does, unless
 * no `[` comes before the `]` in its paragraph (closesNothing()): then it
 * closes nothing, and CommonMark starts afresh from the first group, as
 * this does: `x][ref]` links `ref`. When the first group is neither,
 * CommonMark starts afresh from it whatever the `]` closes, as this does:
 * `x][b](/u)` with `b` undefined links `b` to /u.
 * Called for each Link or Image node in a drawn range, it does the run once,
 * for the first of them; a run starting above the drawn range is followed
 * back to its start, up to MAX_RUN nodes, as each group depends on the
 * ones before.
 */
function links(node: SyntaxNode, b: Builder) {
  // Done with the one before, which was in the drawn range too.
  if (adjacent(node.prevSibling, node, b) && node.from >= b.from) return;
  const head = runHead(node, b);
  if (head) for (const d of plan(head, b, b.to).drawings) draw(d, b);
}

/**
 * The first Link or Image node of the run that `node` is in (see links()),
 * or null if that is more than MAX_RUN nodes back.
 */
function runHead(node: SyntaxNode, b: Builder): SyntaxNode | null {
  let head = node;
  for (let n = 0, prev = head.prevSibling; adjacent(prev, head, b); n++) {
    if (n === MAX_RUN || !prev) return null;
    head = prev;
    prev = head.prevSibling;
  }
  return head;
}

/**
 * A link or image that links() draws: from group `g` to `to`, the end of
 * its tail or label. `label` is a reference's, which the document
 * defines; none for an inline link or image.
 */
interface Drawing {
  g: Group;
  to: number;
  label?: string | null;
}

/**
 * The groups of the run from `head`, up to the first starting after `to`:
 * the last one drawn may depend on it.
 */
function groupsFrom(head: SyntaxNode, b: Builder, to: number): Group[] {
  const groups: Group[] = [];
  for (let at: SyntaxNode | null = head; at; ) {
    const own = groupsOf(at, b);
    if (!own.length) break;
    groups.push(...own);
    if (at.from > to) break;
    const next: SyntaxNode | null = at.nextSibling;
    at = adjacent(at, next, b) ? next : null;
  }
  return groups;
}

/**
 * The groups of the run from `head` (groupsFrom()), and those links() draws
 * of the ones starting up to `to`, in order. No two of those overlap.
 */
function plan(
  head: SyntaxNode,
  b: Builder,
  to: number,
): { groups: Group[]; drawings: Drawing[] } {
  const groups = groupsFrom(head, b, to);
  const drawings: Drawing[] = [];
  const defined = (label: string | null) => !!label && b.isDefined(label);
  // See links(). An image's `![` can't be a label, whatever is before it.
  const first = groups[0];
  if (
    first &&
    !first.image &&
    afterTextBracket(head, b) &&
    (first.to - first.from === 2 || defined(b.label(first.text, first.to - 1))) &&
    !closesNothing(head, head.from - 1, b)
  )
    return { groups, drawings };
  for (let i = 0; i < groups.length && groups[i].from <= to; ) {
    const g = groups[i];
    const next: Group | undefined = groups[i + 1];
    if (g.tail === "link") drawings.push({ g, to: g.tailTo });
    if (g.tail === "link" || g.tail === "unknown") {
      i += 1;
      continue;
    }
    if (next && !next.image) {
      const collapsed = next.label && next.to - next.from === 2;
      const label = collapsed
        ? b.label(g.text, g.to - 1)
        : b.label(next.text, next.to - 1);
      // `[]`, or a label: `[text][label]` (an image's `![…]` isn't one).
      if (collapsed || label !== null) {
        if (defined(label)) {
          drawings.push({ g, to: next.to, label });
          i += 2;
        } else i += 1;
        continue;
      }
    }
    // A tail the tree has that CommonMark reads as text is a part
    // Builder.literal() covers, from its `(`, but not one CommonMark may
    // read as a link's here.
    const label = b.label(g.text, g.to - 1);
    if (defined(label) && (g.tail === "text" || !b.literal(g.to, g.to + 1)))
      drawings.push({ g, to: g.to, label });
    i += 1;
  }
  return { groups, drawings };
}

/** Whether `d` is drawn: not if it reaches into a part Builder.literal() covers. */
const drawn = (d: Drawing, b: Builder) => !b.literal(d.g.from, d.to);

function draw(d: Drawing, b: Builder) {
  const { g, to, label } = d;
  if (!drawn(d, b)) return;
  if (g.image) {
    const definition = label ? b.definition(label) : null;
    if (label === undefined || definition)
      drawImage(g.node, g.text, g.to - 1, to, definition ?? undefined, b);
    return;
  }
  const url = linkURL(d, b);
  b.mark(linkSyntax(url), g.from, to);
  b.hide(g.from, g.text);
  b.mark(linkText(url), g.text, g.to - 1);
  b.hide(g.to - 1, to);
}

/**
 * The URL of `d`, a link links() draws: its destination as markdown means
 * it (images.ts, destination()), an inline link's own or its label's
 * definition's; "" for one with none, as `[a]()`.
 */
function linkURL(d: Drawing, b: Builder): string {
  if (d.label) return destination(b.definition(d.label)?.destination ?? "");
  // An inline link's last children: `(`, the URL and the LinkTitle if
  // any, and `)` (groupsOf()).
  const beforeClose = d.g.node.lastChild?.prevSibling ?? null;
  const url = beforeClose?.name === "LinkTitle" ? beforeClose.prevSibling : beforeClose;
  return url?.name === "URL" ? destination(b.doc.sliceString(url.from, url.to)) : "";
}

/** The characters emphasis and strikethrough delimiter runs are made of. */
const DELIMITER = /[*_~]/;

/** A letter or a digit. */
const WORD = /[\p{L}\p{N}]/u;

/** The nodes of delimiters the tree has paired. */
const PAIRED = new Set(["EmphasisMark", "StrikethroughMark"]);

/** The nodes a `*`, `_` or `~` inside isn't a delimiter in. */
const OPAQUE = new Set(["Escape", "InlineCode"]);

/** CommonMark's whitespace and punctuation, around a delimiter run (6.2). */
const SPACE = /^\s?$/u;
const PUNCTUATION = /^[\p{P}\p{S}]$/u;

/**
 * Where the run of `ch` ending at `at` starts. Read a piece at a time,
 * each twice as long as the one before: a run can be as long as its line.
 */
function runStart(doc: Text, at: number, ch: string): number {
  for (let size = 64; at > 0; size *= 2) {
    const text = doc.sliceString(Math.max(0, at - size), at);
    let rest = text.length;
    while (rest > 0 && text[rest - 1] === ch) rest -= 1;
    at -= text.length - rest;
    if (rest > 0) break;
  }
  return at;
}

/** Where the run of `ch` starting at `at` ends, read as runStart() does. */
function runEnd(doc: Text, at: number, ch: string): number {
  for (let size = 64; at < doc.length; size *= 2) {
    const text = doc.sliceString(at, Math.min(doc.length, at + size));
    let n = 0;
    while (n < text.length && text[n] === ch) n += 1;
    at += n;
    if (n < text.length) break;
  }
  return at;
}

/**
 * The `*`, `_` and `~` in [from, to) that CommonMark may read as
 * delimiters: where the first one is in each run that has one, in order.
 * That is one that isn't escaped, isn't in a code span, and isn't in a
 * run of `_` with a letter or digit on each side, as in `my_var`, which
 * can't open or close an emphasis (CommonMark, 6.2). Others count, in
 * HTML or an autolink say, as the tree's reading of those may differ from
 * CommonMark's. If `unpaired`, only one that may pair with a delimiter
 * outside the brackets it is in counts: one the tree hasn't paired, or
 * the opening mark of a pair, in a run that can close one too
 * (CommonMark, 6.2: right-flanking, which for a run that can open means
 * no whitespace before it, and punctuation after it if there is
 * punctuation before). In brackets CommonMark reads as text, such a run
 * comes up as a closer first, and pairs with an opener before the
 * brackets if there is one: `*x [a*b*]` is `<em>x [a</em>b*]`.
 *
 * Each character of [from, to) is read once, however long its delimiter
 * runs are: a run's ends and what is around them are found once for the
 * run, and the tree's nodes in [from, to) are walked once, as far as the
 * caller reads on.
 */
function* delimiters(
  tree: Tree,
  doc: Text,
  from: number,
  to: number,
  unpaired: boolean,
): Generator<number, void, undefined> {
  const text = doc.sliceString(from, to);
  if (!DELIMITER.test(text)) return;
  // The escapes and code spans (`opens` null) and the paired marks in
  // [from, to), in order: what a delimiter is in, if not text. Walked
  // from the innermost node at `from`, or the escape or code span it is
  // in, and not from the top of the tree: that passes every node before
  // `from` at each level.
  let top = tree.resolveInner(from, 1);
  for (let up = top.parent; up && !INLINE.has(up.name); up = up.parent)
    if (OPAQUE.has(up.name)) top = up;
  const c = top.cursor();
  let first = true;
  let more = true;
  const next = () => {
    let found: { from: number; to: number; opens: boolean | null } | null = null;
    while (!found && more && c.from < to) {
      const opaque = OPAQUE.has(c.name);
      if (opaque) found = { from: c.from, to: c.to, opens: null };
      else if (PAIRED.has(c.name))
        found = { from: c.from, to: c.to, opens: c.from === c.node.parent?.from };
      // Not into an escape or a code span. Of the first node's children,
      // none before `from`.
      if (opaque) more = c.next(false);
      else if (first) more = c.childAfter(from) || c.next(false);
      else more = c.next();
      first = false;
    }
    return found;
  };
  let node = next();
  for (const m of text.matchAll(/\*+|_+|~+/g)) {
    const ch = m[0][0];
    const start = from + m.index;
    const end = start + m[0].length;
    // The whole run, where it goes on outside [from, to).
    const runFrom = start === from ? runStart(doc, start, ch) : start;
    const runTo = end === to ? runEnd(doc, end, ch) : end;
    if (
      ch === "_" &&
      runFrom > 0 &&
      WORD.test(doc.sliceString(runFrom - 1, runFrom)) &&
      WORD.test(doc.sliceString(runTo, runTo + 1))
    )
      continue;
    // Whether the run can close, worked out if a mark in it asks.
    let closes: boolean | null = null;
    for (let at = start; at < end; at++) {
      while (node && node.to <= at) node = next();
      if (node && node.from <= at) {
        if (node.opens === null) continue;
        if (unpaired) {
          if (!node.opens) continue;
          if (closes === null) {
            // Whole characters, not halves of a surrogate pair.
            const before = [...doc.sliceString(Math.max(0, runFrom - 2), runFrom)].pop() ?? "";
            const after = [...doc.sliceString(runTo, runTo + 2)][0] ?? "";
            closes = !SPACE.test(before) && (!PUNCTUATION.test(before) || PUNCTUATION.test(after));
          }
          if (!closes) continue;
        }
      }
      yield at;
      break;
    }
  }
}

/** Whether any of `sorted`, positions in order, is in [from, to). */
function within(sorted: readonly number[], from: number, to: number): boolean {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] >= from) hi = mid;
    else lo = mid + 1;
  }
  return lo < sorted.length && sorted[lo] < to;
}

/** The paragraph, heading or table cell holding `node`, if any. */
function containerOf(node: SyntaxNode | null): SyntaxNode | null {
  while (node && !INLINE.has(node.name)) node = node.parent;
  return node;
}

/**
 * Nodes that a `[` straight inside is text in, to the tree: not a link's
 * or image's own bracket, nor in code, an escape, an autolink or HTML.
 */
const TEXT_IN = new Set([
  ...INLINE,
  "Emphasis",
  "StrongEmphasis",
  "Strikethrough",
  "Superscript",
  "Subscript",
  "Link",
  "Image",
]);

/**
 * Where the first `[` that the tree has as text is in `text`, the text of
 * one inline container from `from`: one whose innermost node is in
 * TEXT_IN, or a GFM bare URL, which is text to CommonMark. The nodes
 * there are walked once, in order, up to that `[`, with those that hold
 * the `[` being looked at in `open`, innermost last. Looking each `[` up
 * from the top of the tree instead passes its container's children before
 * it each time, which adds up in a table cell of 20,000 links.
 */
function firstTextBracket(tree: Tree, text: string, from: number): number {
  let at = text.indexOf("[");
  if (at < 0) return Infinity;
  const start = tree.resolveInner(from, 1);
  const open: { name: string; to: number }[] = [];
  for (let up: SyntaxNode | null = start; up; up = up.parent) {
    open.push({ name: up.name, to: up.to });
    if (INLINE.has(up.name)) break;
  }
  open.reverse();
  const c = start.cursor();
  // None of its children holds `from`: on from the first one after it.
  let more = c.childAfter(from) || c.next(false);
  for (; at >= 0; at = text.indexOf("[", at + 1)) {
    const pos = from + at;
    for (; more && c.from <= pos; more = c.next()) {
      while (open.length > 1 && open[open.length - 1].to <= c.from) open.pop();
      open.push({ name: c.name, to: c.to });
    }
    while (open.length > 1 && open[open.length - 1].to <= pos) open.pop();
    const inner = open[open.length - 1].name;
    const bare = inner === "URL" && !NOT_BARE_URL.has(open[open.length - 2]?.name ?? "");
    if (bare || TEXT_IN.has(inner)) return pos;
  }
  return Infinity;
}

/**
 * What looseSpans() reads of an inline container, for its links and
 * images, found once for all of them.
 */
interface Part {
  /**
   * Where the first `[` the tree has as text is, in the text looseSpans()
   * reads; Infinity if none.
   */
  bracket: number;
  /**
   * [from, to): where its delimiters are read, which is up to MAX_TAIL
   * further each way than the text looseSpans() reads, for the brackets
   * that reach out of that.
   */
  from: number;
  to: number;
  /** Where each run of `*`, `_` and `~` characters starts, in order. */
  runs: number[];
  /** delimiters() for it, those that may pair outside; once a group asks. */
  loose: number[] | null;
}

/** Part for `box`, an inline container, where looseSpans() reads [from, to]. */
function partOf(tree: Tree, doc: Text, box: SyntaxNode, from: number, to: number): Part {
  const wide = {
    from: Math.max(box.from, from - MAX_TAIL),
    to: Math.min(box.to, to + MAX_TAIL),
  };
  const text = doc.sliceString(wide.from, wide.to);
  const near = Math.max(box.from, from);
  const read = text.slice(near - wide.from, Math.min(box.to, to) - wide.from);
  const runs = Array.from(text.matchAll(/[*_~]+/g), (m) => wide.from + m.index);
  return { ...wide, bracket: firstTextBracket(tree, read, near), runs, loose: null };
}

/**
 * A run that looseSpans() is reading (plan()), and how far it has got:
 * the first group and the first drawing not yet behind the node being
 * read. `to` is where the last of its nodes ends.
 */
interface Reading {
  groups: Group[];
  drawings: Drawing[];
  group: number;
  drawing: number;
  to: number;
}

/**
 * The parts of [from, to] where emphasis and strikethrough keep their
 * marks (Builder.looseMarks), as CommonMark may pair their delimiters
 * differently from the tree: in a paragraph, heading or table cell, from
 * the first place below where the tree and CommonMark may differ about
 * which characters are delimiters, or about which can pair, to the
 * container's end. Sorted, and merged where they overlap.
 *
 * The tree pairs the delimiters inside every Link or Image node's brackets
 * among themselves (@lezer/markdown's LinkEnd), as CommonMark does inside
 * a link's text. But CommonMark has no link there unless the label is
 * defined, and then the brackets are text, which changes what can pair:
 * - A delimiter in the brackets can pair with one outside them: `*a [*b]
 *   c*`, with `b` undefined, is `*a [<em>b] c</em>` to commonmark.js
 *   0.31.2, where the tree has the first and last `*` as an emphasis.
 * - The tree's link stops every `[` before it from opening a link, and
 *   CommonMark's text doesn't, so CommonMark may have a link from a `[`
 *   the tree has as text, whose delimiters pair only among themselves:
 *   `*a [x [y] b*](/u)` is `*a <a href="/u">x [y] b*</a>`.
 * - And where CommonMark has a link's destination or title that the tree
 *   has as text (linkTails.ts), a delimiter in it is the tree's only:
 *   `*z [a][c](/u*)` gives the tree's `*` an emphasis to end, and
 *   CommonMark's first `*` is then free to pair with one after it.
 * A delimiter taken can be one an emphasis after it had in the tree, and
 * when two delimiters pair, CommonMark drops those between them, of any
 * kind: `[_b] *c d_ e*` is `[<em>b] *c d</em> e*`, where the tree has `*c
 * d_ e*` as an emphasis. So every emphasis or strikethrough ending after
 * the first of these places in its container may be paired differently,
 * and its marks are shown. One ending before it is paired the same:
 * CommonMark pairs each closing delimiter with the nearest opening one
 * before it that it can pair with, closers left to right, and the
 * delimiters before that place are the tree's.
 * For the same reason, brackets whose delimiters the tree pairs all among
 * themselves are paired the same by CommonMark, which comes to each of
 * their closers before any after them, and finds the same opener, with
 * none left over to pair outside: `[*em*]` is `[<em>em</em>]`. Unless one
 * of their openers can close too (delimiters()): CommonMark then tries it
 * as a closer first, with the openers before the brackets.
 * The places are, in each container:
 * - each group that links() doesn't draw and that holds a delimiter the
 *   tree hasn't paired, or an opening one that can close too
 *   (delimiters()), from its `[`;
 * - for each group that links() doesn't draw, the first `[` before it
 *   that the tree has as text, from there;
 * - each of `literal` (literalSpans() for the drawn range) that ends
 *   before its container does, and so is a tail CommonMark may read that
 *   the tree doesn't have, and that holds a delimiter, from its `(`. One
 *   running to the container's end shows every mark after its start
 *   already (Builder.literal).
 * A group links() draws is a link or image to CommonMark too, which pairs
 * the delimiters in its text among themselves, as the tree does. Where
 * links() can't tell what CommonMark makes of a group, it draws nothing,
 * and the group counts here.
 *
 * A place outside the drawn range [from, to] can change an emphasis in
 * it, so this reads as far as literalSpans() does for it: from up to
 * MAX_TAIL before `from` to up to MAX_TAIL after `to`, within the inline
 * containers at each end. Further away, in a paragraph longer than that,
 * a place is missed, and an emphasis after it is drawn as the tree has
 * it, as it was before this. Brackets that reach out of the text read
 * are read for delimiters up to MAX_TAIL further, and count as holding
 * one if they reach further still: brackets that long are rare, and
 * reading each to its end, every time something is drawn, is what a
 * paragraph of one must not cost. A run is followed back from its first
 * group read as links() does, so up to MAX_RUN nodes; past that, links()
 * draws none of it, so all of it counts.
 *
 * The text read is gone through once, however many links and images it
 * has, and however deep they are in each other. What they ask of their
 * container is found once for it (Part). A run is grouped once, when its
 * first node is come to, and its nodes after that take their groups from
 * it in order (Reading); the runs inside one of its nodes are read before
 * its next node, so the runs being read are kept, innermost last.
 */
export function looseSpans(
  tree: Tree,
  b: Builder,
  drawnFrom: number,
  drawnTo: number,
  literal: readonly Span[],
): Span[] {
  const { doc } = b;
  const top = containerOf(tree.resolveInner(drawnFrom, 1));
  const from = top && top.from < drawnFrom ? Math.max(top.from, drawnFrom - MAX_TAIL) : drawnFrom;
  const bottom = containerOf(tree.resolveInner(drawnTo, -1));
  const to = Math.min(
    tree.length,
    bottom && bottom.to > drawnTo ? Math.min(bottom.to, drawnTo + MAX_TAIL) : drawnTo + 1,
  );
  const spans: Span[] = [];
  for (const span of literal) {
    const container = containerOf(tree.resolveInner(span.from, 1));
    if (
      container &&
      span.to < container.to &&
      !delimiters(tree, doc, span.from, span.to, false).next().done
    )
      spans.push({ from: span.from, to: container.to });
  }
  const found: Span[] = [];
  // The container last entered, and what is read of it, once a link or
  // image in it asks.
  let container: SyntaxNode | null = null;
  let part: Part | null = null;
  const readings: Reading[] = [];
  /** The run `node` is in, at its groups: nodes are asked about in order. */
  const reading = (node: SyntaxNode): Reading => {
    // Done with the runs ending before it.
    while (readings.length && readings[readings.length - 1].to <= node.from) readings.pop();
    // The innermost run left holds it: as one of its nodes, or inside one.
    const last = readings[readings.length - 1];
    if (last) {
      const { groups } = last;
      while (last.group < groups.length && groups[last.group].node.to <= node.from)
        last.group += 1;
      if (last.group < groups.length && groups[last.group].node.from === node.from)
        return last;
    }
    const head = runHead(node, b);
    const { groups, drawings } = head
      ? plan(head, b, to)
      : { groups: groupsFrom(node, b, to), drawings: [] };
    let group = 0;
    while (group < groups.length && groups[group].node.from < node.from) group += 1;
    const end = groups.length ? groups[groups.length - 1].node.to : node.to;
    const run = { groups, drawings, group, drawing: 0, to: end };
    readings.push(run);
    return run;
  };
  tree.iterate({
    from,
    to,
    enter: (ref) => {
      // Inside a part already found, which runs to its container's end.
      const last = found[found.length - 1];
      if (last && ref.from < last.to) return false;
      // A container is entered before what is in it, and none is inside
      // another: the last one entered is this node's, if it has one.
      if (INLINE.has(ref.name)) {
        container = ref.node;
        part = null;
      }
      if (!RUN.has(ref.name)) return undefined;
      const node = ref.node;
      const box = container;
      if (!box || box.to <= node.from) return undefined;
      const read = (part ??= partOf(tree, doc, box, from, to));
      // Most links have no text `[` before them, nor a delimiter in their
      // brackets: those aren't grouped.
      const close = closingBracket(node, b);
      const after = close?.nextSibling;
      const end = after?.name === "LinkLabel" ? after.to : (close?.to ?? node.from);
      if (
        read.bracket > node.from &&
        read.from <= node.from &&
        end <= read.to &&
        !within(read.runs, node.from, end)
      )
        return undefined;
      const run = reading(node);
      for (let i = run.group; i < run.groups.length; i++) {
        const g = run.groups[i];
        if (g.node.from !== node.from || g.from > to) break;
        const { drawings } = run;
        while (run.drawing < drawings.length && drawings[run.drawing].to <= g.from)
          run.drawing += 1;
        const d = run.drawing < drawings.length ? drawings[run.drawing] : null;
        if (d && d.g.from <= g.from && drawn(d, b)) continue;
        let at = read.bracket;
        if (read.bracket >= g.from) {
          // Brackets that reach further than is read may hold one there.
          if (read.from <= g.text && g.to - 1 <= read.to) {
            read.loose ??= [...delimiters(tree, doc, read.from, read.to, true)];
            if (!within(read.loose, g.text, g.to - 1)) continue;
          }
          at = g.from;
        }
        found.push({ from: at, to: box.to });
        return false;
      }
      return undefined;
    },
  });
  // Both sorted; merged, as each runs to its container's end.
  const all = [...spans, ...found].sort((x, y) => x.from - y.from);
  const merged: Span[] = [];
  for (const span of all) {
    const last = merged[merged.length - 1];
    if (last && span.from < last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

export const inline: Handlers = {
  ATXHeading1: atxHeading(1),
  ATXHeading2: atxHeading(2),
  ATXHeading3: atxHeading(3),
  ATXHeading4: atxHeading(4),
  ATXHeading5: atxHeading(5),
  ATXHeading6: atxHeading(6),
  SetextHeading1: setextHeading(1),
  SetextHeading2: setextHeading(2),
  EmphasisMark: hideMark,
  StrikethroughMark: hideMark,
  InlineCode(node, b) {
    if (b.literal(node.from, node.to)) return;
    b.mark(CODE, node.from, node.to);
    // Its only children: the backtick runs at each end.
    const open = node.firstChild;
    const close = node.lastChild;
    if (open?.name === "CodeMark") b.hide(open.from, open.to);
    if (close && close.from > node.from && close.name === "CodeMark")
      b.hide(close.from, close.to);
  },
  Link: links,
  Image: links,
  Autolink(node, b) {
    if (b.literal(node.from, node.to)) return;
    for (let child = node.firstChild; child; child = child.nextSibling)
      if (child.name === "LinkMark") b.hide(child.from, child.to);
    const url = node.getChild("URL");
    if (!url) return;
    const href = autolinkURL(b.doc.sliceString(url.from, url.to));
    b.mark(linkSyntax(href), node.from, node.to);
    b.mark(linkText(href), url.from, url.to);
  },
  URL(node, b) {
    // GFM's bare URLs. The others are a link's, autolink's, image's or
    // definition's.
    if (!NOT_BARE_URL.has(node.parent?.name ?? "") && !b.literal(node.from, node.to))
      b.mark(linkText(bareURL(b.doc.sliceString(node.from, node.to))), node.from, node.to);
  },
};
