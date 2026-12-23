// Live preview's character references: `&nbsp;`, `&amp;`,
// `&copy;`, `&#169;`, `&#xA9;`. The mechanism, and the rule for which
// lines are being edited, are in index.ts. Node names are
// @lezer/markdown's.
//
// What is drawn. Off the lines being edited, a reference is drawn as the
// character it stands for, as GitHub, Typora and the export show it; on
// a line being edited, it shows as typed. It is a replace decoration with
// a widget, as a bullet is (blocks.ts): the document keeps the reference
// as typed, so saving, copying, undo, find and the export see it so.
// `&nbsp;` is drawn as U+00A0, a space that doesn't break, with nothing
// to mark it.
//
// Which references. The parser's Entity node is any `&`, then `#` and
// digits, `#x` and hex digits, or letters, digits and `_`, then `;`.
// CommonMark (0.31.2, "Entity and numeric character references") reads
// fewer: a name in the HTML standard's table, 1 to 7 decimal digits, or 1
// to 6 hex digits. The rest, `&foo;` and `&#12345678;` among them, stay as
// typed. A number names its code point, but 0, and a number that isn't a
// Unicode scalar value (a surrogate, or past U+10FFFF), are U+FFFD. A name
// is decoded by the `entities` package (src/html/text.ts, decodeText), the
// table the export's markdown-it decodes with, and only if it is one
// whole reference: HTML would also decode the start of `&notit;` (as
// `&not`), which CommonMark leaves as typed. images.ts decodes an image's
// alt text, destination and title with the same function, reference().
//
// Where. The parser makes no Entity node in a code span, a code block,
// raw HTML, an autolink, a link's destination or title, or a reference
// definition, so none of those changes. A reference in a heading, a
// link's text, emphasis or a table's cell (tables.ts, through the same
// handlers) is drawn as one anywhere else is; in an image's alt text the
// image draws it (images.ts), and CodeMirror skips a replaced range
// inside another (@codemirror/state, SpanCursor.next). Where CommonMark
// may read the text differently from the tree (Builder.literal), as a
// code span that the tree doesn't have, a reference stays as typed, as
// every inline handler leaves that text.
//
// A line break, `&#10;` or `&#13;`, is drawn as a space, as a page shows
// it in a paragraph: a line of the editor can't hold a break.
//
// How it looks. The highlighter styles text by tokens: the reference as
// typed has a mark of its own with every face of what it is in (bold in
// `**a &amp; b**`) and the colour of a reference, and a widget in its
// place is in neither. So the widget takes the faces of what it is in
// from the tree (FACES): bold, italic, struck through, and a heading's
// weight, and in the dark theme its colour, as the highlight styles give
// them (../theme.ts, LIGHT_SYNTAX and DARK_SYNTAX), and not a reference's
// colour. A table's header row, shown as markdown, is a heading to them.
// Marks that aren't by token are around it, as they are around the text
// beside it: a drawn link's colour, an allowed HTML element (html.ts) and
// a find match. In a drawn table's cell, tables.ts's own faces are around
// it too, and a header cell's weight and colour are its.
//
// Each drawn reference is one piece toward MAX_LINE_PIECES (index.ts,
// "Pieces to draw"), so a line with more than that shows as typed.
//
// Reuse check (2026-12-14):
// - @codemirror/* and @lezer/*: @lezer/markdown makes the Entity node and
//   lang-markdown highlights it (tags.character); nothing draws it.
// - @retronav/ixora 0.3.3, codemirror-live-markdown 0.5.1-alpha.1,
//   @yuya296/cm6-live-preview-core 0.1.0 and @atomic-editor/editor 0.6.2
//   (index.ts's reuse check): none handles an Entity node, or decodes a
//   reference, in its published code.
// - MarkText's packages/desktop (fef2717a): its CodeMirror 5 source mode
//   draws none; Muya renders a document as HTML, where the browser
//   decodes them.
// - The `entities` package, already in the app (src/html/text.ts), has the
//   table: reused, with no second one.
// So this is written here: about 90 lines of code.
import { Decoration, WidgetType } from "@codemirror/view";

import { decodeText } from "../../html/index.ts";
import { HEADING_2_WEIGHT, type ThemeSpec } from "../theme.ts";
import type { Handlers, SyntaxNode } from "./index.ts";

/** What CommonMark reads as a character reference, after the `&`. */
const NUMERIC = /^#(?:[0-9]{1,7}|[xX][0-9a-fA-F]{1,6});$/;
const NAMED = /^[A-Za-z][A-Za-z0-9]{1,31};$/;

/**
 * The character `text` stands for, given a reference as typed, from its
 * `&` to its `;`: one code point, or two for some names (`&NotEqualTilde;`).
 * Null if CommonMark doesn't read it as a reference.
 */
export function reference(text: string): string | null {
  const body = text.slice(1);
  if (NUMERIC.test(body)) {
    const hex = body[1] === "x" || body[1] === "X";
    const point = parseInt(body.slice(hex ? 2 : 1, -1), hex ? 16 : 10);
    // CommonMark: 0, or what isn't a Unicode scalar value, is U+FFFD.
    return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)
      ? "�"
      : String.fromCodePoint(point);
  }
  if (!NAMED.test(body)) return null;
  const decoded = decodeText(text);
  // A reference stands for one or two code points; anything longer is a
  // prefix decoded and the rest left as typed.
  return decoded !== text && [...decoded].length <= 2 ? decoded : null;
}

/** The class of a drawn reference's element, and of each of its faces. */
const CHARACTER = "cm-lp-character";
const STRONG = `${CHARACTER}-strong`;
const EMPHASIS = `${CHARACTER}-em`;
const STRUCK = `${CHARACTER}-struck`;
const HEADING = `${CHARACTER}-heading`;
const HEADING_2 = `${CHARACTER}-heading2`;

/** The faces a reference takes from what it is in, by node name. */
const FACES: Readonly<Record<string, string>> = {
  StrongEmphasis: STRONG,
  Emphasis: EMPHASIS,
  Strikethrough: STRUCK,
  ATXHeading1: HEADING,
  ATXHeading2: HEADING_2,
  ATXHeading3: HEADING,
  ATXHeading4: HEADING,
  ATXHeading5: HEADING,
  ATXHeading6: HEADING,
  SetextHeading1: HEADING,
  SetextHeading2: HEADING_2,
  // A table's header row, shown as its markdown (lang-markdown's GFM
  // highlighting, `TableHeader/...`).
  TableHeader: HEADING,
};

/** Where inline content starts: nothing above it gives a reference a face. */
const BLOCKS = new Set(["Paragraph", "TableRow"]);

/**
 * The rules for the faces, as the highlight styles have them. Where two
 * set the weight, the later rule wins, and the two styles have bold and a
 * heading 2's weight in a different order: in the light one bold comes
 * later, in the dark one the heading's. A heading's colour, the dark
 * style's, is below a drawn link's (inline.ts, `.cm-lp-link *`), which
 * the text in a link takes in a heading too.
 */
export const charactersTheme: ThemeSpec = {
  [`.${STRONG}`]: { fontWeight: "bold" },
  [`.${EMPHASIS}`]: { fontStyle: "italic" },
  [`.${STRUCK}`]: { textDecoration: "line-through" },
  [`.${HEADING}`]: { fontWeight: "bold" },
  [`.${HEADING_2}`]: { fontWeight: HEADING_2_WEIGHT },
  [`&light .${HEADING_2}.${STRONG}`]: { fontWeight: "bold" },
  [`&dark :where(.${HEADING})`]: { color: "var(--md-syntax-heading)" },
  [`&dark :where(.${HEADING_2})`]: { color: "var(--md-syntax-heading)" },
  // In a drawn table, a header cell has its own weight and colour, and
  // tables.ts's faces are around the reference.
  [`.cm-lp-table .${HEADING}`]: { fontWeight: "inherit", color: "inherit" },
};

/** The classes for the faces of `node`, an Entity node. */
function facesOf(node: SyntaxNode): string {
  const faces = new Set<string>();
  for (let up = node.parent; up && !BLOCKS.has(up.name); up = up.parent) {
    const face = FACES[up.name];
    if (face) faces.add(face);
    if (face === HEADING || face === HEADING_2) break;
  }
  return [CHARACTER, ...faces].join(" ");
}

/** A reference, off the lines being edited: the character it stands for. */
class Character extends WidgetType {
  readonly text: string;
  readonly classes: string;
  constructor(text: string, classes: string) {
    super();
    this.text = text;
    this.classes = classes;
  }
  eq(other: Character) {
    return other.text === this.text && other.classes === this.classes;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = this.classes;
    element.textContent = this.text;
    return element;
  }
  // A click on it is a click on the text: CodeMirror puts the caret there.
  ignoreEvent() {
    return false;
  }
}

export const characters: Handlers = {
  Entity(node, b) {
    if (b.literal(node.from, node.to)) return;
    const text = reference(b.doc.sliceString(node.from, node.to));
    if (text === null) return;
    const widget = new Character(text.replace(/[\n\r]/g, " "), facesOf(node));
    b.replace(Decoration.replace({ widget }), node.from, node.to);
  },
};
