// Live preview's tables. The rule for which lines are being
// edited is index.ts's. Node names are @lezer/markdown's GFM table
// extension's (lang-markdown's markdownLanguage): Table, TableHeader,
// TableRow, TableCell, TableDelimiter.
//
// What is drawn:
// - A GFM table that no selection range touches is drawn as a table in
//   place of its markdown: a header row, then the body rows, each column
//   aligned as the delimiter row says (`:---` left, `:---:` centred, `---:`
//   right; `---` left, as Muya draws it). The delimiter row isn't drawn.
//   A body row with fewer cells than the header gets empty ones, and one
//   with more has the rest left out, as GFM renders them.
// - Cells render their inline formatting with the same code: the handlers
//   in inline.ts, through the same Builder interface as the rest of live
//   preview (index.ts, inlineDecorations), with every line counted as not
//   being edited. So emphasis, strikethrough and inline code hide their
//   marks, a link shows its text as a link (a reference link only if the
//   document defines its label), and an image is drawn (images.ts).
//   Escapes other than `\|` show as typed, as inline.ts has them. The bold,
//   italic and struck faces, which elsewhere CodeMirror's highlighter
//   gives the text, come from three rules in this file's theme, copied from
//   the default highlight style (@codemirror/language, defaultHighlightStyle),
//   since the highlighter only styles lines it draws.
// - A pipe escaped in a cell, `\|`, is drawn as `|`, also inside inline
//   code, as GFM renders it: the backslash is the table's syntax, not the
//   cell's. A cell with nothing between its pipes is drawn empty.
// - As soon as a selection range touches any line of the table (the same
//   rule as for a line being edited, applied to all the table's lines),
//   the whole table is its markdown, drawn and edited as text, with the
//   rest of live preview's rules for the lines being edited.
// - A table in a blockquote or a list item, at any depth, is drawn inside
//   it. What comes before the table on its first
//   line stays, drawn as live preview draws it there: a quote's `>`,
//   hidden, with the quote's rule and indent (blocks.ts), an item's bullet
//   or number, and indentation. The table is drawn after it on that line,
//   in place of the rest of its markdown, its later lines' `>`s and
//   indentation included. So a quoted table is drawn inside the quote's
//   rules, and an item's table at the item's indent, or after its marker
//   if it starts on the marker's line. A table wider than what is left of
//   that line goes onto a row of its own below the marker, as an image
//   does (images.ts).
//
// Clicking a drawn table puts the caret at the start of the clicked cell's
// text (after the pipe and one space, for an empty cell), or, if the click
// wasn't on a cell, at the start of the table's first line, or of its text
// on that line for a table in a container. The table is then its markdown,
// with the caret in that cell. If the cell's text starts inside a
// character, with a combining mark, the caret goes to that character's
// start. Shift or another modifier leaves the click to CodeMirror, which
// puts the caret at the table's start or end, whichever half was clicked.
// In a table without a leading pipe, a click on a later cell of a row with
// no text, ` | ` under `a | b`, gives the row its leading pipe as the caret
// goes there, as Tab does, so that what is typed is in that cell's column
// (../tableEdit.ts, "A leading pipe for an empty row"). That is
// an undo step of its own.
//
// A right-click on a drawn table opens the table menu
// (../tableMenu.ts) for the clicked cell, at the pointer, with the cell's
// row and column as the drawn table has them (the header's row is row 0,
// the body's first row 2, and the cell's index in its row the column), and
// the position of its text, as for a click, to find the table by. It
// changes nothing else: the browser doesn't move the caret for the right
// button's mousedown, so the table stays drawn, and the webview's own
// context menu doesn't open anywhere on the table, on a cell or not. The
// menu on a table's markdown, and from the keyboard, is tableMenu.ts's.
//
// The arrow keys. ArrowDown from the line above a drawn table, or ArrowUp
// from the line below, puts the caret on the table's first or last line,
// and the table becomes its markdown. The caret goes as near the x
// vertical motion is aiming for as the line allows, measured on the
// table's text as it is drawn, so an emoji or a CJK character counts as
// wide as it looks, and between two characters as CodeMirror counts them,
// never between the halves of an emoji. To measure it,
// `enterTable` first makes the table its markdown, in a transaction that
// only moves the head to the start of that line, and then aims: two
// transactions for one key press. Another press goes on through the
// table's lines and out, and the table is drawn again once the caret has
// left it. CodeMirror's own vertical motion skips block widgets
// (@codemirror/view, posAtCoords with scanY, which steps past a block
// that isn't text), so it would jump over a table at the top level; and
// it would put the caret before or after a table drawn on its first line
// (in a container), so at the end of its last line going down.
// `enterTable` (below) moves into the table instead.
// With Shift, the same, extending the selection. ArrowLeft and ArrowRight
// need nothing: they go from one line's end to the next line's start, which
// is the table's first line, or back to its last line's end. With more than
// one selection range, the keys are left to CodeMirror.
//
// The mechanism. A table at the top level of the document is drawn by a
// block widget that replaces its lines, from the first line's start to the
// last line's end. A table in a container is drawn by a widget in its first
// line, replacing from where the table starts on that line to its last
// line's end; the line keeps its line decoration and what live preview
// draws before the table (index.ts, blocks.ts). Live preview's other
// decorations inside a table's markdown aren't drawn: CodeMirror skips the
// ranges a replaced range covers (@codemirror/state, SpanCursor.next). Both
// widgets hide line breaks, which CodeMirror takes only from a state field,
// not a view plugin (index.ts). A state field can't see which lines are
// drawn, so the field keeps a decoration for every table in the parsed part
// of the document, drawn or not (`all`), and those no selection range
// touches (`drawn`), which it gives the view. Rendering never edits the
// document: the replaced text stays in the state as it is, and
// getMarkdown() returns it.
//
// Each widget keeps its table's rows: each row's text, without the `>`s and
// indentation before it on its line, and where each starts. It draws the
// table from those rows, parsed on their own by the editor's markdown
// parser, when CodeMirror draws it, so only tables in the drawn lines are
// laid out, and a table whose rows an edit doesn't change keeps its element
// (WidgetType.eq).
//
// The one thing a drawn table reads from the editor is the document's link
// definitions: whether a reference's label is
// defined, and a reference image's definition (references.ts). Each drawn
// table keeps the labels its cells asked about and the answers they got.
// Live preview's plugin brings its index of definitions up to date in each
// update that edits the document or brings a new tree, before CodeMirror
// draws, and then has the drawn tables check their answers
// (refreshTables). A table that would now get a different answer, because a
// definition was added, edited or removed, or because the tree now reaches
// one (a longer parse, or parseAll()), is drawn again in its element, and
// CodeMirror measures again. That is a lookup per label the drawn tables
// asked about; tables that aren't drawn are drawn with the answers of the
// time when CodeMirror draws them. While a drawn table's label isn't defined
// and the tree doesn't reach the end of the document, rendered() waits for
// as much of it as CodeMirror parses by itself, as for a reference in a line
// (index.ts, livePreviewParseTo).
//
// Speed: no pass over the whole document per keystroke. The 5 MB benchmark
// file has 1,003 tables. The field looks for tables only among the blocks
// the parser has parsed afresh. @lezer/markdown reuses the blocks of the
// previous tree that an edit didn't touch, as the same Tree objects, at
// their new positions (its FragmentCursor.takeNodes), and @lezer/common's
// own mixed-language parser tells reused nodes from new ones the same way,
// by identity (MixedParse.startInner, FragmentCursor.hasNode). The parser
// reads afresh a run of blocks around each edit, from the last block it
// can reuse before the edit to the first after it, and past the previous
// tree's end; it reuses everything else. So `scan` starts at each changed
// range, and at the previous tree's end, steps back over the blocks it
// hasn't seen, and forward until it reaches one it has, past the change,
// and records the tables among the blocks it hasn't seen. A blockquote or
// list built afresh can hold blocks the parser reused, such as the other
// items of a list an edit is in (references.ts, rebuilt), so `scan` goes
// into a container it hasn't seen and does the same among its blocks; a
// container it has seen was reused whole, and it doesn't go in. It goes
// from block to block with the tree's own sibling links, which step over
// the anonymous nodes that balance the blocks: those are rebuilt on every
// parse, and walking them went over every block in the document, 7,510
// nodes an edit with 3,000 tables, in the first version of this file.
// Tables in what was parsed afresh, or in what the edit changed, are
// dropped and found again; everywhere else they are mapped through the
// edit. The drawn set is brought up to date in those places and on the
// lines being edited before and after the transaction, not across the
// whole document (RangeSet.update with filterFrom and filterTo). An edit
// that changes blocks far from itself, such as an opening fence that makes
// the rest of the document code, makes the parser read all of them again,
// and `scan` visits them all; that's the parser's own work again. So does
// a list just before an edit, which the parser rebuilds whole, every item
// as a new node, on every keystroke (it never reuses a list as the last
// block before a change). But a table's header row has a `|`, so `scan`
// goes into a new container only if the region starts in it or its text
// has one: a read of its text, rather than a visit to each of its blocks.
// None of the 5 MB file's 2,835 top-level lists and quotes has one.
// Measured with probe scripts rather than tests (2026-11-09, the e2e
// harness, Chromium 156 and WebKit 27.2), counting the lookups in the set
// of seen nodes over 40 keystrokes: typing in a paragraph near the 5 MB
// file's middle, after parseAll(), with a six-item list before it, makes 4
// a keystroke (6 before `scan` went into containers), with one keystroke
// at 392 in WebKit; typing straight after a list of 3,000 items makes 3,
// against 6,003 when `scan` went into every new container, and
// view.dispatch() took 9.3 ms median in Chromium, 8.9 ms before `scan`
// went into containers and 10.4 ms when it went into every one. The 5 MB
// file's parseAll() in the open-time spec (5 runs, not a quiet machine):
// 527.9 ms median in Chromium and 518 ms in WebKit, against 527.3 and
// 515 ms before `scan` went into containers, and 572.6 and 577 ms when it
// went into every one.
// CodeMirror itself compares the old and new decorations on every update,
// and goes over each table's, since it never skips a chunk of a set that
// holds block or replace decorations (@codemirror/state, RangeSet.compare
// and findSharedChunks).
//
// A table in a part of the document the parser hasn't reached yet stays text
// until the parser gets there, and is drawn in the update that brings a tree
// covering it. A table that goes on past the end of a partial tree is drawn
// with the rows the tree has, and the rest of its lines stay text; the parser
// reads it afresh when it goes on, since it doesn't reuse a block on the last
// line of a partial tree (@lezer/markdown, takeNodes, fragEnd), so the longer
// tree's update draws it whole. While a tree is shorter than it was before an
// edit, tables past its end keep their decorations, mapped through the edit,
// until the parser reaches them again, as the highlighter keeps its marks
// (codemirror.ts).
//
// The set of seen nodes is shared by a state and the states made from it.
// A transaction never brings back a node made by a parse that was thrown
// away, since each state's parse starts from its own tree
// (@codemirror/language, ParseContext.changes), so a node seen in one
// state and reused in another was scanned there.
//
// Reuse check (2026-11-08; licences as published on npm):
// - @codemirror/* and @lezer/*: @lezer/markdown parses GFM tables;
//   nothing there draws one, and CodeMirror's vertical motion skips block
//   widgets.
// - codemirror-live-markdown 0.5.1-alpha.1 (MIT; tableField): a state
//   field that walks the whole tree on every change and every selection
//   change, splits each row's text on unescaped pipes, and draws cells as
//   plain text, aligned with inline styles. It replaces from the Table
//   node's start, not its first line's, and leaves vertical motion to
//   CodeMirror, which skips the table.
// - @atomic-editor/editor 0.6.2 (MIT; table-widget.js): an always-editable
//   table widget, rebuilt by parsing the whole document (ensureSyntaxTree
//   to its end) after any edit to a line with a pipe in it; an opening
//   fence above a table, which has no pipe, leaves the table drawn.
// - @yuya296/cm6-table-editor-vanilla 0.1.0 (MIT): a state field that walks
//   the whole tree on every transaction and hides the table's lines with
//   `display: none`.
// - MarkText's packages/desktop (fef2717a): its CodeMirror 5 source mode
//   draws no tables; Muya draws them as HTML. Taken from Muya's stylesheet:
//   the cell padding (6px 13px), the border colour (#e5e5e5), left-aligned
//   cells by default and bold header cells.
// None keeps its work to what changed, nor draws a table inside a quote or
// a list item with the container's markers kept, so this is written here:
// about 505 lines of code. No new dependency.
// For the caret's column entering a table (2026-11-09): none of the above
// enters a table with the arrow keys, and MarkText's source mode draws no
// table to enter. @codemirror/view 6.43's posAtCoords finds the position
// nearest an x on a drawn line, between grapheme clusters, so `aim` uses
// it once the table is text, rather than counting characters.
import { language, syntaxTree } from "@codemirror/language";
import {
  countColumn,
  EditorSelection,
  type EditorState,
  type Extension,
  Facet,
  findClusterBreak,
  findColumn,
  type Line,
  Prec,
  type Range,
  RangeSet,
  StateField,
  Text,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  WidgetType,
} from "@codemirror/view";

import { tableClickLead } from "../tableEdit.ts";
import { openTableMenu, tableMenu } from "../tableMenu.ts";
import { LINE_PADDING, TEXT_SIZE, type ThemeSpec } from "../theme.ts";
import type { SyntaxNode, Tree } from "./index.ts";
import type { Definition, Lookup } from "./references.ts";

/** From the start of a line to the end of a line, maybe another. */
interface Lines {
  from: number;
  to: number;
}

/**
 * What this file needs from index.ts, given to tables() so that imports
 * go one way only.
 */
export interface TableDeps {
  /** The lines being edited (index.ts's rule), as spans of whole lines. */
  editedSpans(state: EditorState): readonly Lines[];
  /**
   * Inline decorations for [from, to] of `tree`, a tree of `doc`, with no
   * line being edited, looking labels up in `lookup` (index.ts,
   * inlineDecorations).
   */
  inline(
    doc: Text,
    tree: Tree,
    from: number,
    to: number,
    lookup: Lookup,
  ): Range<Decoration>[];
  /**
   * The document's definitions, the index the rest of live preview looks
   * labels up in (index.ts, definitionsOf).
   */
  definitions(view: EditorView): Lookup;
  /**
   * Other blocks drawn in place of their lines as a table is
   * (html.ts's HTML blocks). They are found, kept and entered with the
   * tables, by the same field; what each draws is its own.
   */
  blocks?: readonly DrawnBlock[];
}

/**
 * A kind of block the field keeps with the tables (see "Speed", above):
 * found among the blocks the parser parsed afresh, drawn while no
 * selection range touches its lines, and entered with the arrow keys.
 */
export interface DrawnBlock {
  /** Its node's name. */
  readonly name: string;
  /**
   * A character every one has in its text, as a table has a `|`: a new
   * container without it isn't gone into to look for one.
   */
  readonly mark: string;
  /**
   * The decoration for `block`, a node of that name in a tree of `doc`: a
   * replace decoration from its first line's start if `top`, at the
   * document's top level, and from its own start in a container, to its
   * last line's end. Null for one that isn't drawn.
   */
  decoration(doc: Text, block: SyntaxNode, top: boolean): Range<Decoration> | null;
}

const DEPS = Facet.define<TableDeps, TableDeps | null>({
  combine: (values) => values[0] ?? null,
  static: true,
});

function deps(state: EditorState): TableDeps {
  const found = state.facet(DEPS);
  if (!found) throw new Error("livePreview/tables.ts: tables() isn't set up");
  return found;
}

const TABLE = "cm-lp-table";
/** A table in a container, drawn in its first line. */
const IN_LINE = `${TABLE}-in-line`;
const ALIGNED = { left: `${TABLE}-left`, center: `${TABLE}-center`, right: `${TABLE}-right` };
const STRONG = Decoration.mark({ class: "cm-lp-strong" });
const EMPHASIS = Decoration.mark({ class: "cm-lp-em" });
const STRUCK = Decoration.mark({ class: "cm-lp-struck" });
/** The faces for cells (see the top of this file), by node name. */
const FACES: Record<string, Decoration> = {
  StrongEmphasis: STRONG,
  Emphasis: EMPHASIS,
  Strikethrough: STRUCK,
};

/** The cells' text, in em of the editor's. */
const CELL_SIZE = 0.92;

/** `px` at the cells' default size, in their `em`. */
const cellEm = (px: number) => `${Math.round((px / (TEXT_SIZE * CELL_SIZE)) * 10000) / 10000}em`;

/**
 * A row's estimated height in px, for a table CodeMirror hasn't measured
 * yet: the padding, a border and a line of text, at the default text size.
 */
const ROW_PX = 37;

/**
 * Base theme rules for the classes above: the look chosen on 2026-11-26,
 * as changed on 2026-12-07. The cells' text is the editor's, a little
 * smaller, with 5 px above and below and 14 px either side at the default
 * size; there are only rules across, under each row, in the theme's colour
 * for lines (src/themes.css); and the header row is on code's background,
 * in semibold. Nothing above or below the table: the blank lines around it
 * are the gaps there, as around any block (gaps.ts).
 */
export const tablesTheme: ThemeSpec = {
  // Padding, not margins: CodeMirror measures a block widget's own box. On
  // either side, a line's padding (../theme.ts), so the table lines up
  // with the text. A table wider than the editor scrolls.
  [`.${TABLE}`]: { padding: `0 ${LINE_PADDING}px`, overflowX: "auto" },
  // In a line, which has its own padding. Its top on the top of what comes
  // before it on the line, such as a bullet; no wider than the line.
  [`.${TABLE}.${IN_LINE}`]: {
    display: "inline-block",
    verticalAlign: "top",
    maxWidth: "100%",
    boxSizing: "border-box",
    padding: "4px 0",
  },
  [`.${TABLE} table`]: { borderCollapse: "collapse", fontSize: `${CELL_SIZE}em` },
  [`.${TABLE} th, .${TABLE} td`]: {
    borderWidth: "0 0 1px",
    borderStyle: "solid",
    borderColor: "var(--anothermd-table-border)",
    padding: `${cellEm(5)} ${cellEm(14)}`,
    textAlign: "left",
  },
  [`.${TABLE} th`]: {
    fontWeight: "600",
    backgroundColor: "var(--anothermd-table-header-bg)",
  },
  [`.${TABLE} .${ALIGNED.center}`]: { textAlign: "center" },
  [`.${TABLE} .${ALIGNED.right}`]: { textAlign: "right" },
  [`.${TABLE} .cm-lp-strong`]: { fontWeight: "bold" },
  [`.${TABLE} .cm-lp-em`]: { fontStyle: "italic" },
  [`.${TABLE} .cm-lp-struck`]: { textDecoration: "line-through" },
};

type Align = keyof typeof ALIGNED | null;

/** A cell: where its text starts in the table's markdown, and its node. */
interface Cell {
  at: number;
  /** Its TableCell node; null for a cell with no text. */
  node: SyntaxNode | null;
}

/**
 * Each drawn cell's text's start, from the start of what its table's
 * widget replaces: for clicks.
 */
const CELL_AT = new WeakMap<Element, number>();

/** The columns' alignments, from the delimiter row's text. */
function alignments(row: string): Align[] {
  let text = row.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

/**
 * A header or body row's cells. The parser makes a TableCell only for a
 * cell with text, and a TableDelimiter for each pipe; as it counts them
 * (@lezer/markdown, parseRow), each pipe ends a cell, except a first pipe
 * with nothing before it, and text after the last pipe is a cell too.
 */
function cellsOf(row: SyntaxNode, doc: Text): Cell[] {
  const cells: Cell[] = [];
  let text: SyntaxNode | null = null;
  let afterPipe = -1;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableCell") {
      text = child;
    } else if (child.name === "TableDelimiter") {
      if (text) cells.push({ at: text.from, node: text });
      else if (afterPipe >= 0)
        cells.push({
          at: doc.sliceString(afterPipe, afterPipe + 1) === " " ? afterPipe + 1 : afterPipe,
          node: null,
        });
      text = null;
      afterPipe = child.to;
    }
  }
  if (text) cells.push({ at: text.from, node: text });
  return cells;
}

const sameDefinition = (a: Definition | null, b: Definition | null) =>
  a === b ||
  (a !== null && b !== null && a.destination === b.destination && a.title === b.title);

/**
 * A drawn table's questions about labels, and the answers it got (see the
 * top of this file). It asks the index only when a cell asks, since the
 * index is built the first time anything does (index.ts).
 */
class Asked implements Lookup {
  /** isDefined()'s answers, by label. */
  private readonly defined = new Map<string, boolean>();
  /** definition()'s answers, by label. */
  private readonly definitions = new Map<string, Definition | null>();
  private readonly source: () => Lookup;
  private index: Lookup | null = null;
  constructor(source: () => Lookup) {
    this.source = source;
  }
  isDefined(label: string) {
    const answer = (this.index ??= this.source()).isDefined(label);
    this.defined.set(label, answer);
    return answer;
  }
  definition(label: string) {
    const answer = (this.index ??= this.source()).definition(label);
    this.definitions.set(label, answer);
    return answer;
  }
  /** Whether `now` gives any of the answers differently. */
  changed(now: Lookup): boolean {
    for (const [label, answer] of this.defined)
      if (now.isDefined(label) !== answer) return true;
    for (const [label, answer] of this.definitions)
      if (!sameDefinition(now.definition(label), answer)) return true;
    return false;
  }
  /** Whether a label it asked about isn't defined. */
  undefinedLabel(): boolean {
    for (const answer of this.defined.values()) if (!answer) return true;
    return false;
  }
}

/** Each drawn table's element's widget, and what its cells asked. */
const DRAWN = new WeakMap<Element, { widget: TableWidget; asked: Asked }>();

/** Fill `element` with `cell`'s text as live preview draws it. */
function fillCell(
  element: HTMLElement,
  view: EditorView,
  doc: Text,
  tree: Tree,
  cell: SyntaxNode,
  lookup: Lookup,
) {
  const { from, to } = cell;
  // Line decorations and widgets beside the text don't apply in a cell.
  const ranges = deps(view.state)
    .inline(doc, tree, from, to, lookup)
    .filter((r) => r.from < r.to);
  tree.iterate({
    from,
    to,
    enter(node) {
      const face = FACES[node.name];
      if (face && node.from >= from && node.to <= to)
        ranges.push(face.range(node.from, node.to));
    },
  });
  // The marks open where the text has got to, outermost first, each with
  // the element drawn for it. CodeMirror nests the marks of a line with
  // the last of `active` outermost, and keeps one element for a mark over
  // the spans it covers (@codemirror/view, ensureMarks): the same here,
  // so that an HTML element with a box of its own, a `<kbd>`, is one box
  // whatever is inside it (html.ts).
  const open: { mark: Decoration; element: Node }[] = [];
  /**
   * Close the marks that don't go on: all but the outermost `continued`
   * of `active`, as far as those are the ones open. Returns how many stay.
   */
  const keep = (active: readonly Decoration[], continued: number): number => {
    let kept = 0;
    while (
      kept < continued &&
      kept < open.length &&
      kept < active.length &&
      open[kept].mark === active[active.length - 1 - kept]
    )
      kept += 1;
    open.length = kept;
    return kept;
  };
  /** Where what is marked `active` goes; `continued` of them are open. */
  const parent = (active: readonly Decoration[], continued: number): Node => {
    const kept = keep(active, continued);
    for (let i = active.length - 1 - kept; i >= 0; i--) {
      const inside = open.length ? open[open.length - 1].element : element;
      // A link's marks carry its URL and tooltip too (links.ts), so a
      // Ctrl+click opens it in a drawn cell as in a line. An HTML
      // element's mark makes its own element (html.ts, cellElement).
      const spec = active[i].spec as {
        class?: string;
        attributes?: Readonly<Record<string, string>>;
        cellElement?: () => HTMLElement | null;
      };
      let wrap: HTMLElement | null = spec.cellElement?.() ?? null;
      if (!wrap && (spec.class || spec.attributes)) {
        wrap = document.createElement("span");
        if (spec.class) wrap.className = spec.class;
        for (const [name, value] of Object.entries(spec.attributes ?? {}))
          wrap.setAttribute(name, value);
      }
      // A mark that draws nothing has the element around it.
      open.push({ mark: active[i], element: wrap ? inside.appendChild(wrap) : inside });
    }
    return open.length ? open[open.length - 1].element : element;
  };
  RangeSet.spans([Decoration.set(ranges, true)], from, to, {
    span(spanFrom, spanTo, active, continued) {
      // Every `|` in a cell is escaped, since any other ends the cell, and
      // the escape is the table's: its backslash isn't drawn, also where a
      // span ends between the two.
      let text = doc.sliceString(spanFrom, spanTo).replaceAll("\\|", "|");
      if (text.endsWith("\\") && doc.sliceString(spanTo, spanTo + 1) === "|")
        text = text.slice(0, -1);
      parent(active, continued).appendChild(document.createTextNode(text));
    },
    point(_from, _to, deco, active, continued) {
      // A hidden range has no widget; an image has one (images.ts), and
      // an HTML `<br>` (html.ts).
      // Either ends the marks that end in it: two elements with the same
      // mark, one straight after the other, are two (`<kbd>a</kbd><kbd>`).
      const { widget } = deco.spec as { widget?: WidgetType };
      if (widget) parent(active, continued).appendChild(widget.toDOM(view));
      else keep(active, continued);
    },
  });
}

/**
 * Fill `wrap`, a drawn table's element, with `widget`'s table drawn (see
 * the top of this file), in place of whatever it holds.
 */
function fillTable(wrap: HTMLElement, view: EditorView, widget: TableWidget) {
  const asked = new Asked(() => deps(view.state).definitions(view));
  DRAWN.set(wrap, { widget, asked });
  const { markdown, offsets } = widget;
  const doc = Text.of(markdown.split("\n"));
  const tree = view.state.facet(language)?.parser.parse(markdown);
  const table = tree?.topNode.firstChild;
  if (!tree || table?.name !== "Table") {
    // On their own, a table's rows parse as the same table, so this
    // doesn't happen; if it did, the text would still show.
    wrap.textContent = markdown;
    return;
  }
  // Where `at`, in `markdown`, is in the document, from the widget's start.
  const inDocument = (at: number) => {
    const line = doc.lineAt(at);
    return offsets[line.number - 1] + at - line.from;
  };
  let aligns: Align[] = [];
  const rows: SyntaxNode[] = [];
  for (let child = table.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableHeader" || child.name === "TableRow") rows.push(child);
    else if (child.name === "TableDelimiter")
      aligns = alignments(doc.sliceString(child.from, child.to));
  }
  const element = document.createElement("table");
  const head = element.appendChild(document.createElement("thead"));
  const body = element.appendChild(document.createElement("tbody"));
  // The parser makes a table only if the header and delimiter rows have
  // the same number of cells.
  const columns = aligns.length;
  for (const row of rows) {
    const header = row.name === "TableHeader";
    const cells = cellsOf(row, doc);
    const tr = (header ? head : body).appendChild(document.createElement("tr"));
    for (let i = 0; i < columns; i++) {
      // A cell the row doesn't have: its end.
      const cell = cells[i] ?? { at: row.to, node: null };
      const td = tr.appendChild(document.createElement(header ? "th" : "td"));
      const align = aligns[i];
      if (align) td.className = ALIGNED[align];
      CELL_AT.set(td, inDocument(cell.at));
      if (cell.node) fillCell(td, view, doc, tree, cell.node, asked);
    }
  }
  wrap.replaceChildren(element);
}

/** A drawn table, in place of its markdown. */
class TableWidget extends WidgetType {
  /** Its rows' text, as the document has it, joined with `\n`. */
  readonly markdown: string;
  /** Where each row starts, from the start of what the widget replaces. */
  readonly offsets: readonly number[];
  /** A block of its own (at the top level), or in its first line. */
  readonly block: boolean;
  constructor(markdown: string, offsets: readonly number[], block: boolean) {
    super();
    this.markdown = markdown;
    this.offsets = offsets;
    this.block = block;
  }
  eq(other: TableWidget) {
    return (
      other.markdown === this.markdown &&
      other.block === this.block &&
      other.offsets.length === this.offsets.length &&
      other.offsets.every((offset, i) => offset === this.offsets[i])
    );
  }
  get estimatedHeight() {
    // Its rows but the delimiter row. CodeMirror estimates a line's height
    // itself.
    return this.block ? (this.offsets.length - 1) * ROW_PX : -1;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = this.block ? TABLE : `${TABLE} ${IN_LINE}`;
    fillTable(wrap, view, this);
    return wrap;
  }
  // Clicks reach the editor's handlers (clickTable, below).
  ignoreEvent() {
    return false;
  }
}

/** A Table node's children that are rows, one per line. */
const ROWS = new Set(["TableHeader", "TableDelimiter", "TableRow"]);

/**
 * The decoration for `table`, a Table node of a tree of `doc`: a block
 * from its first line's start at the top level, and from the table's start
 * in a container; to its last line's end.
 */
function tableDecoration(doc: Text, table: SyntaxNode, block: boolean): Range<Decoration> {
  const from = block ? doc.lineAt(table.from).from : table.from;
  const to = doc.lineAt(table.to).to;
  const rows: string[] = [];
  const offsets: number[] = [];
  for (let row = table.firstChild; row; row = row.nextSibling)
    if (ROWS.has(row.name)) {
      rows.push(doc.sliceString(row.from, row.to));
      offsets.push(row.from - from);
    }
  const widget = new TableWidget(rows.join("\n"), offsets, block);
  return Decoration.replace({ widget, block }).range(from, to);
}

/**
 * Blocks that hold blocks, which the parser can build afresh around blocks
 * it reuses (references.ts).
 */
const CONTAINERS = new Set(["Blockquote", "BulletList", "OrderedList", "ListItem"]);
/** A container's markers that are nodes of their own in it, not blocks. */
const MARKS = new Set(["QuoteMark", "ListMark"]);

/**
 * Whether `doc` has a `|` in [from, to), or one of `others`' marks
 * (DrawnBlock.mark).
 */
function hasMark(doc: Text, from: number, to: number, others: readonly DrawnBlock[]): boolean {
  for (const text = doc.iterRange(from, to); !text.next().done; ) {
    if (text.value.includes("|")) return true;
    for (const other of others) if (text.value.includes(other.mark)) return true;
  }
  return false;
}

/** What scan() works with. */
interface Scan {
  readonly doc: Text;
  /** The nodes scanned so far, in this scan and the ones before it. */
  readonly seen: WeakSet<object>;
  /** The containers this scan has gone into, which it may go into again. */
  readonly entered: Set<object>;
  readonly found: Range<Decoration>[];
  readonly fresh: Lines[];
  /** The other blocks looked for with the tables (TableDeps.blocks). */
  readonly others: readonly DrawnBlock[];
  /** The span in `fresh` of the run of new blocks just visited, if any. */
  run: Lines | null;
}

/**
 * Record the tables among the blocks the parser made afresh in `tree`
 * around each of `regions` (see Speed, above): from the first new block of
 * the run the region's start is in or after, on through the region and
 * past it until a block that isn't new. A block is new if it isn't in
 * `seen`. Adds the blocks it visits to `seen`, a decoration for each table
 * to `found`, and to `fresh`, the span of each run of new blocks, with the
 * blank lines and container markers between them.
 */
function scan(
  tree: Tree,
  regions: readonly Lines[],
  doc: Text,
  seen: WeakSet<object>,
  found: Range<Decoration>[],
  fresh: Lines[],
  others: readonly DrawnBlock[],
) {
  const s: Scan = { doc, seen, entered: new Set(), found, fresh, others, run: null };
  for (const region of regions) {
    if (region.from > tree.length) break;
    s.run = null;
    visit(tree.topNode, region, s);
  }
}

/**
 * scan()'s work among the blocks in `parent`, going into new containers.
 * True if it stopped at a block it had seen, past the region: the end of
 * the region's scan.
 */
function visit(parent: SyntaxNode, region: Lines, s: Scan): boolean {
  // @lezer/markdown makes every block a Tree; one in a buffer, which it
  // doesn't make, would count as new every time. A container this scan has
  // gone into may hold new blocks around another region. A container's
  // markers are never seen, and count as new without a lookup.
  const isNew = (block: SyntaxNode) =>
    MARKS.has(block.name) ||
    !block.tree ||
    !s.seen.has(block.tree) ||
    s.entered.has(block.tree);
  // The block before the region's start, and the new ones before it, back
  // to one that isn't: visited first, without being looked up again. The
  // parser rebuilds a list before an edit whole (see Speed, above), so in a
  // long list that is every item.
  const start = parent.childBefore(region.from) ?? parent.firstChild;
  const back: SyntaxNode[] = [];
  for (let block = start; block && isNew(block); block = block.prevSibling)
    back.push(block);
  // A run doesn't go on over the blocks before these, unvisited.
  if ((back.length ? back[back.length - 1] : start)?.prevSibling) s.run = null;
  /** Visit `block`, new or not; true to stop. */
  const step = (block: SyntaxNode, isNewBlock: boolean): boolean => {
    if (!isNewBlock) {
      s.run = null;
      return block.from > region.to;
    }
    if (MARKS.has(block.name)) return false;
    const { tree } = block;
    if (tree) s.seen.add(tree);
    if (CONTAINERS.has(block.name)) {
      if (tree) s.entered.add(tree);
      // A table's header row has a `|`, so a container without one holds
      // no table, and isn't gone into unless the region starts in it; the
      // other blocks looked for have a mark of their own (an HTML block's
      // `<`). Reading its text is cheaper than going through its blocks: a
      // list the parser rebuilt whole, or the parser's longer tree, has
      // many.
      if (
        (block.to < region.from || block.from > region.from) &&
        !hasMark(s.doc, block.from, block.to, s.others)
      )
        return false;
      return visit(block, region, s);
    }
    if (s.run) s.run.to = block.to;
    else s.fresh.push((s.run = { from: block.from, to: block.to }));
    const top = parent.name === "Document";
    if (block.name === "Table") s.found.push(tableDecoration(s.doc, block, top));
    else {
      const drawn = s.others.find((other) => other.name === block.name);
      const decoration = drawn?.decoration(s.doc, block, top);
      if (decoration) s.found.push(decoration);
    }
    return false;
  };
  for (let i = back.length - 1; i >= 0; i--) if (step(back[i], true)) return true;
  for (let block = back.length ? back[0].nextSibling : start; block; block = block.nextSibling)
    if (step(block, isNew(block))) return true;
  return false;
}

/** `spans`, sorted, with those that overlap or touch merged. */
function merged(spans: readonly Lines[]): Lines[] {
  const out: Lines[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

const touches = (spans: readonly Lines[], from: number, to: number) =>
  spans.some((s) => s.from <= to && from <= s.to);

const sameLines = (a: readonly Lines[], b: readonly Lines[]) =>
  a.length === b.length && a.every((s, i) => s.from === b[i].from && s.to === b[i].to);

/** The field's value. */
interface Tables {
  /** Every table found, drawn or not. */
  all: DecorationSet;
  /** Those no selection range touches: what the view draws. */
  drawn: DecorationSet;
  /** The tree they were found in. */
  tree: Tree;
  /** The lines being edited when `drawn` was made. */
  edited: readonly Lines[];
  /** The nodes scanned so far (see Speed, above). */
  seen: WeakSet<object>;
}

const TABLES = StateField.define<Tables>({
  create(state) {
    const tree = syntaxTree(state);
    const seen = new WeakSet<object>();
    const found: Range<Decoration>[] = [];
    const dependencies = deps(state);
    scan(
      tree,
      [{ from: 0, to: tree.length }],
      state.doc,
      seen,
      found,
      [],
      dependencies.blocks ?? [],
    );
    const all = Decoration.set(found, true);
    const edited = dependencies.editedSpans(state);
    const drawn = all.update({ filter: (from, to) => !touches(edited, from, to) });
    return { all, drawn, tree, edited, seen };
  },
  update(value, tr) {
    const { state, changes } = tr;
    const tree = syntaxTree(state);
    const edited = deps(state).editedSpans(state);
    if (!tr.docChanged && tree === value.tree && sameLines(value.edited, edited))
      return value;
    // Where the tables may have changed: what the edit changed, and what
    // the parser parsed afresh around it and past the previous tree's end.
    const changed: Lines[] = [];
    changes.iterChangedRanges((_fromA, _toA, from, to) => changed.push({ from, to }));
    const found: Range<Decoration>[] = [];
    if (tree !== value.tree) {
      const regions = [...changed];
      const end = changes.mapPos(value.tree.length, 1);
      if (tree.length > end) regions.push({ from: end, to: tree.length });
      scan(
        tree,
        merged(regions),
        state.doc,
        value.seen,
        found,
        changed,
        deps(state).blocks ?? [],
      );
    }
    let all = value.all.map(changes);
    for (const s of merged(changed))
      all = all.update({ filterFrom: s.from, filterTo: s.to, filter: () => false });
    all = all.update({ add: found, sort: true });
    // Where what is drawn may have changed: there, and on the lines being
    // edited before the transaction and after it.
    const regions = [...changed, ...edited];
    for (const s of value.edited)
      regions.push({ from: changes.mapPos(s.from, -1), to: changes.mapPos(s.to, 1) });
    let drawn = value.drawn.map(changes);
    for (const r of merged(regions)) {
      const add: Range<Decoration>[] = [];
      all.between(r.from, r.to, (from, to, deco) => {
        if (!touches(edited, from, to)) add.push(deco.range(from, to));
      });
      drawn = drawn.update({ filterFrom: r.from, filterTo: r.to, filter: () => false, add });
    }
    return { all, drawn, tree, edited, seen: value.seen };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.drawn),
});

/**
 * For index.ts, when its index of definitions has changed: draw again
 * each drawn table that `definitions` now answers differently (see the top
 * of this file).
 */
export function refreshTables(view: EditorView, definitions: Lookup) {
  let redrawn = false;
  for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>(`.${TABLE}`)) {
    const drawn = DRAWN.get(wrap);
    if (drawn?.asked.changed(definitions)) {
      fillTable(wrap, view, drawn.widget);
      redrawn = true;
    }
  }
  // Its height may have changed.
  if (redrawn) view.requestMeasure();
}

/**
 * For rendered() (index.ts, livePreviewParseTo): whether a drawn table's
 * cell asked about a label that isn't defined.
 */
export function tablesUnsettled(view: EditorView): boolean {
  for (const wrap of view.contentDOM.querySelectorAll(`.${TABLE}`))
    if (DRAWN.get(wrap)?.asked.undefinedLabel()) return true;
  return false;
}

/**
 * ArrowDown and ArrowUp, with `extend` for Shift: into a drawn table that
 * CodeMirror's vertical motion would skip or land beside (see the top of
 * this file). False, leaving the key to CodeMirror, if there is none.
 */
function enterTable(forward: boolean, extend: boolean) {
  return (view: EditorView): boolean => {
    const { state } = view;
    const { doc } = state;
    const { main } = state.selection;
    if (state.selection.ranges.length > 1 || (!extend && !main.empty)) return false;
    const target = view.moveVertically(main, forward);
    // The nearest drawn table whose lines are between the head's line and
    // where it would go, that line included: the motion may land before a
    // table that starts after a container's markers on its line.
    let table = null as Lines | null;
    const reach = doc.lineAt(target.head);
    state.field(TABLES).drawn.between(
      forward ? main.head : reach.from,
      forward ? reach.to : main.head,
      (from, to) => {
        const start = doc.lineAt(from).from;
        if (forward ? start > main.head && start <= target.head : to < main.head && to >= target.head) {
          table = { from, to };
          if (forward) return false;
        }
      },
    );
    if (!table) return false;
    // The x vertical motion aims for (its goal, in px from the content's
    // left edge). When the motion runs off the document's end or start it
    // keeps none, so the one it aimed for: an earlier press's, or the
    // head's.
    let goal = target.goalColumn ?? main.goalColumn;
    if (goal === undefined) {
      const left = view.coordsAtPos(main.head, main.assoc || 1)?.left;
      if (left !== undefined) goal = left - view.contentDOM.getBoundingClientRect().left;
    }
    const line = doc.lineAt(forward ? table.from : table.to);
    const select = (head: number, goal?: number) =>
      extend
        ? EditorSelection.range(main.anchor, head, goal)
        : EditorSelection.cursor(head, 0, undefined, goal);
    // The table as its markdown first, with the head on the line, so that
    // its text is laid out to aim at. The history keeps the selection
    // before the key from this transaction, to undo to, and leaves out the
    // next (@codemirror/commands, history: addToHistory false).
    view.dispatch({ selection: select(line.from), userEvent: "select" });
    let head = goal === undefined ? null : aim(view, line, forward, goal);
    if (head === null) {
      // Nothing laid out to measure: the head's column counted in
      // characters, as the first version did.
      const from = doc.lineAt(main.head);
      const column = countColumn(from.text, state.tabSize, main.head - from.from);
      head = line.from + findColumn(line.text, column, state.tabSize);
    }
    view.dispatch({
      selection: select(head, goal),
      scrollIntoView: true,
      userEvent: "select",
      annotations: Transaction.addToHistory.of(false),
    });
    return true;
  };
}

/**
 * Where on `line`, now laid out as text, the caret goes for `goal` (px from
 * the content's left edge): on its first row on screen going down, its last
 * going up, as CodeMirror's vertical motion does on a wrapped line. The
 * position CodeMirror's posAtCoords finds nearest that x there, which it
 * picks from between characters as it counts them (grapheme clusters,
 * @codemirror/state's findClusterBreak), so a wide character (an emoji, a
 * CJK character) counts as wide as it is drawn. Then the start of the
 * character it's in, if it's inside one, where a decoration splits one: a
 * caret between the two halves of an emoji is where Enter, Delete or
 * Backspace split it. Null if the line isn't drawn.
 */
export function aim(view: EditorView, line: Line, forward: boolean, goal: number): number | null {
  const row = view.coordsAtPos(forward ? line.from : line.to, forward ? 1 : -1);
  if (!row) return null;
  const at = view.posAtCoords(
    { x: view.contentDOM.getBoundingClientRect().left + goal, y: (row.top + row.bottom) / 2 },
    false,
  );
  return characterStart(view.state.doc, Math.min(Math.max(at, line.from), line.to));
}

/**
 * The start of the character `at` is in, as CodeMirror counts characters
 * (grapheme clusters, @codemirror/state's findClusterBreak), or `at` if one
 * starts there. A cell's text can start inside one: with a combining mark
 * after the space that follows its pipe, which belongs to the space.
 */
function characterStart(doc: Text, at: number): number {
  const line = doc.lineAt(at);
  for (let i = 0; ; ) {
    const next = findClusterBreak(line.text, i);
    if (next === i || line.from + next > at) return line.from + i;
    i = next;
  }
}

/** A plain click on a drawn table: the caret into it (see the top). */
function clickTable(event: MouseEvent, view: EditorView): boolean {
  const { target } = event;
  if (
    event.button !== 0 ||
    event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(target instanceof Element)
  )
    return false;
  const table = target.closest(`.${TABLE}`);
  if (!table || !view.contentDOM.contains(table)) return false;
  const cell = target.closest("th, td");
  const at = characterStart(
    view.state.doc,
    view.posAtDOM(table) + ((cell && CELL_AT.get(cell)) ?? 0),
  );
  // A later cell of an empty row may need the row's leading pipe first
  // (../tableEdit.ts, tableClickLead); only a cell drawn empty is asked
  // about.
  const lead =
    cell instanceof HTMLTableCellElement && cell.cellIndex > 0 && !cell.firstChild
      ? tableClickLead(view.state, at, cell.cellIndex)
      : null;
  view.dispatch(lead ?? { selection: { anchor: at }, userEvent: "select.pointer" });
  view.focus();
  event.preventDefault();
  return true;
}

/**
 * The drawn table `target` is in, and the cell, if it is in one; null if it
 * isn't in a drawn table of `view`'s.
 */
function drawnAt(view: EditorView, target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const table = target.closest(`.${TABLE}`);
  if (!table || !view.contentDOM.contains(table)) return null;
  const cell = target.closest("th, td");
  return { table, cell: cell && table.contains(cell) ? cell : null };
}

/** The right button's mousedown on a drawn table: the caret stays put. */
function rightDownOnTable(event: MouseEvent, view: EditorView): boolean {
  if (event.button !== 2 || !drawnAt(view, event.target)) return false;
  event.preventDefault();
  return true;
}

/**
 * A right-click on a drawn table: the table menu for the cell clicked, and
 * never the webview's own menu (see the top of this file).
 */
function menuOnTable(event: MouseEvent, view: EditorView): boolean {
  const drawn = drawnAt(view, event.target);
  if (!drawn) return false;
  event.preventDefault();
  const { table, cell } = drawn;
  const row = cell?.parentElement;
  if (cell instanceof HTMLTableCellElement && row instanceof HTMLTableRowElement) {
    openTableMenu(
      view,
      {
        pos: view.posAtDOM(table) + (CELL_AT.get(cell) ?? 0),
        row: row.parentElement?.tagName === "THEAD" ? 0 : row.sectionRowIndex + 2,
        column: cell.cellIndex,
      },
      { x: event.clientX, y: event.clientY },
    );
  }
  return true;
}

/** Tables, for index.ts's livePreview(). */
export function tables(dependencies: TableDeps): Extension {
  return [
    DEPS.of(dependencies),
    TABLES,
    // Before the default keymap's ArrowUp and ArrowDown (codemirror.ts).
    Prec.high(
      keymap.of([
        { key: "ArrowDown", run: enterTable(true, false), shift: enterTable(true, true) },
        { key: "ArrowUp", run: enterTable(false, false), shift: enterTable(false, true) },
      ]),
    ),
    EditorView.domEventHandlers({
      mousedown: (event, view) => rightDownOnTable(event, view) || clickTable(event, view),
      contextmenu: menuOnTable,
    }),
    // After those, so that a drawn table's events are theirs.
    tableMenu,
  ];
}
