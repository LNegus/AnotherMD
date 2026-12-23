// Live preview for the CodeMirror engine: Typora-style editing, where
// markdown syntax is hidden except where it is being edited. This file is
// the mechanism: which lines are being edited, and the view plugin that
// hides syntax and styles the text in the drawn lines. Each construct's
// part is in a file of its own beside it (inline.ts: headings, emphasis,
// strikethrough, inline code and links; blocks.ts: lists, task lists and
// blockquotes; code.ts: code blocks; images.ts: images; tables.ts: tables;
// linkTails.ts: where CommonMark reads a link's `(destination "title")`
// differently from the tree; html.ts: the safe subset of a document's raw
// HTML; gaps.ts: the blank lines between blocks, drawn as gaps of set
// heights; characters.ts: character references, `&nbsp;` and
// `&copy;`, drawn as their characters). Only codemirror.ts uses this
// folder.
//
// The rule for "being edited". A line is being edited if a selection range
// touches it: every line from the one holding the range's start to the one
// holding its end, both included. A bare cursor touches its own line. A range
// that ends at the very start of a line touches that line too. Focus doesn't
// matter: an editor without focus keeps its selection, and its lines stay
// shown as source, so clicking outside the editor (Open, Save) doesn't make
// the text move.
//
// On a line being edited, nothing is hidden: the syntax shows as the text it
// is, with CodeMirror's highlighting. Everywhere else, each construct hides
// its syntax, or draws it as something else, a bullet, a checkbox, an image,
// a table or a reference's character (see inline.ts, blocks.ts, code.ts,
// images.ts, tables.ts and characters.ts for what that is for each). An
// image stays drawn on a line being edited too, after its markdown
// (images.ts). Each piece of syntax is hidden or shown by
// the line it is on, so a construct that spans lines shows the syntax on its
// edited lines only. There are two exceptions: a fenced code block's fences,
// which show on both fence lines while any line of the block is being edited
// (code.ts), and a table, which is drawn as a table until any of its lines
// is being edited, and is then all its markdown (tables.ts); in a quote or a
// list item, its first line keeps what is drawn before it. The styling
// (heading sizes, link colour, the code background) is the same on and off
// the edited line, so moving the cursor only shows and hides syntax and
// moves nothing else, apart from a fenced block's fence lines, which are
// drawn smaller while their fences are hidden, a blank line between
// blocks, which is drawn as the gap between them while it isn't being
// edited (gaps.ts), and a table, which becomes its lines of text. An HTML
// block that draws something follows the table's rule, and an allowed
// pair of inline HTML tags the line's (html.ts).
//
// Hiding never changes the document. A hidden range is a replace decoration
// with no widget (Decoration.replace): CodeMirror leaves the text out of the
// DOM and keeps it in the state, so getMarkdown() is unchanged. A bullet, a
// checkbox, an image or a table is a replace decoration with a widget,
// drawn in place of the text in the same way; an image on a line being
// edited is a widget decoration after its markdown, which hides nothing. A
// selection's lines are being edited, so nothing in it is hidden either.
// The one thing that edits the document is a click on a task's checkbox
// (blocks.ts), which is a user action.
//
// Clicking a line that isn't being edited puts the caret where the pointer
// is in the text as drawn, then shows the line's syntax, which moves the text
// after it along. "Double clicks", below, keeps a double click on the word
// the user pointed at. Clicking a drawn table puts the caret at the start of
// the clicked cell's text (tables.ts).
//
// Speed. The plugin builds decorations for the drawn lines only (the view's
// visibleRanges), from the syntax tree, as CodeMirror's own highlighter does
// (@codemirror/language, TreeHighlighter). It rebuilds them when the
// document, the drawn lines, the syntax tree, or the set of edited lines
// changes; a cursor move within a line rebuilds nothing. Lines the parser
// hasn't reached yet get no decorations and show their syntax; the update
// that brings a longer tree rebuilds them. While the tree is shorter than the
// drawn lines after an edit that leaves the same lines being edited, the
// decorations already built are mapped through the edit instead, as the
// highlighter's are, so syntax doesn't flash up while the parser catches
// up.
//
// A construct can start above the drawn lines or end far below them: a link
// whose title runs over 450,000 lines did, in a test, where hiding all of
// it built 450,004 decorations and took over 100 ms an edit. So a handler
// works on the part of its node inside one drawn range at a time
// (Builder.from and .to): whatever it hides or styles, and any lines it
// walks, are cut to that range first. A node that overlaps two drawn ranges
// is handled once for each, for its part in each.
//
// Reference links are links only where the document defines their label
// (references.ts), and which brackets go together depends on which labels
// are (inline.ts). A handler asks with Builder.isDefined, which looks the
// label up in an index of definitions. The plugin builds the index the
// first time a reference is drawn, and then brings it up to date before
// each build, with work in proportion to the edit and to what the parser
// rebuilt. Where the tree hasn't reached, nothing counts as a definition,
// so a reference whose definition is there shows as typed until the
// parser gets there. If a drawn reference's label isn't defined and the
// tree doesn't reach the end of the document, the plugin says so
// (livePreviewParseTo), and rendered() waits for as much of the document
// as CodeMirror parses by itself (codemirror.ts). A drawn table's cells
// look labels up in the same index (definitionsOf), and once the plugin has
// brought the index up to date, it has the drawn tables whose cells it now
// answers differently drawn again (tables.ts, refreshTables).
//
// Where CommonMark may read text after a `]` as an inline link's
// destination and title and the tree doesn't, the inline handlers draw
// nothing in it (Builder.literal); nor where the tree has a destination
// and title that CommonMark may read as text, or a label with a backtick
// that then opens a code span ending after it, or where CommonMark opens
// a code span at the backticks after an escaped one and the tree doesn't,
// from there to the end of the paragraph. Before each drawn range is
// built, the plugin finds those parts in and near it (linkTails.ts,
// literalSpans): one pass over its text, and over up to 4,096 characters
// of its paragraphs on either side, for `](`, `][` and `\``. The
// paragraph holding its start is read from its own start too, once each
// time the parser parses it, and kept with its tree (linkTails.ts,
// farSpans).
//
// Emphasis and strikethrough keep their marks after brackets the tree has
// as a link's and CommonMark may read as text, as a delimiter in them can
// pair with one outside (Builder.looseMarks). Those places are found the
// first time a mark in the drawn range asks, over the same text
// (inline.ts, looseSpans).
//
// Pieces to draw. A line with more than MAX_LINE_PIECES
// decorations (limits.ts) gets none, and shows as typed: drawing one line
// of 100,000 entities held WebKit for 25 s. The parse limits
// (sectionLimits.ts) keep a paragraph within them to about 1,500 pieces of
// any one kind (500 links, each its `[`, its text and its `](…)`), which
// WebKit draws in a few tens of milliseconds, so this is the limit for a
// line they don't keep that low, as one that mixes kinds can be. It counts
// what this plugin draws, built for the drawn lines only, as before.
// Tables, drawn by tables.ts, aren't counted here.
//
// A view plugin can't hide a line break, or add block widgets (CodeMirror
// only takes those from a state field). Hidden ranges are split at line
// breaks, which stay. Tables, drawn in place of their markdown's lines,
// have a state field of their own (tables.ts), which uses
// this file's rule for the lines being edited, and draws each cell with
// the handlers here, through the same Builder (inlineDecorations, below).
// Code fences are hidden to an empty line and that line drawn smaller
// instead (code.ts).
//
// Reuse check (2026-11-06; licences as published on npm):
// - @codemirror/* and @lezer/*: @lezer/markdown gives the tree, with GFM
//   (lang-markdown's markdownLanguage), and lang-markdown highlights it.
//   Neither hides syntax.
// - @retronav/ixora 0.3.3 (Apache-2.0, last release 2023-04): view plugins
//   that hide marks in the visible ranges, and heading line classes. The
//   pattern here is the same. Not its code: it reveals a construct's syntax
//   when the selection touches that construct, not the line, and walks each
//   construct's subtree again with `node.toTree()`. SilverBullet (MIT, on
//   GitHub, active) forked it into a state field that walks the whole tree on
//   every transaction.
// - @atomic-editor/editor 0.6.2 (MIT, 2026-07) and its fork
//   @plannotator/atomic-editor: decorates the whole document on every
//   change, parsing all of it first (ensureSyntaxTree to the end), and comes
//   as a React editor with a CSS file.
// - codemirror-live-markdown 0.5.1-alpha.1 (MIT, 2026-01): walks the whole
//   tree, and for links the whole document as a string, on every update;
//   1.6 MB, bundling math and table rendering.
// - @yuya296/cm6-live-preview-core 0.1.0 (MIT, 2026-01): a state field
//   that goes through every line of the document on every update, finding
//   headings and lists with regexes.
// - MarkText's packages/desktop (fef2717a): its source mode is CodeMirror 5,
//   with no live preview; live preview is Muya's.
// None keeps to the drawn lines with the line rule above, so this is written
// here: about 420 lines of code, with inline.ts, and 310 more for
// references.ts. Lists, task lists and quotes have their own reuse check, in
// blocks.ts.
//
// Reference links (references.ts), checked 2026-11-06 in the published
// packages: ixora 0.3.3 hides only links that have a URL node (inline links
// and autolinks; plugins/link.js), and codemirror-live-markdown
// 0.5.1-alpha.1 renders only Link nodes whose text matches an inline link's
// regular expression (buildLinkDecorations). Both leave every reference
// link as typed, defined or not, so neither has definitions to reuse, nor
// regroups brackets by them. @lezer/markdown's Link node is the same for a
// defined and an undefined label. inline.ts takes every link's ranges from
// its nodes, and regroups them by which labels are defined.
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range, Text } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  type WidgetType,
} from "@codemirror/view";

import { MAX_LINE_PIECES } from "../limits.ts";
import { blocks, blocksTheme, taskClick, taskMouseDown } from "./blocks.ts";
import { characters, charactersTheme } from "./characters.ts";
import { code, codeTheme } from "./code.ts";
import { drawGaps, gapKeys, gapsTheme, isGapLine } from "./gaps.ts";
import { html, htmlBlocks, htmlEvents, htmlTheme } from "./html.ts";
import { imagesTheme } from "./images.ts";
import { inline, inlineTheme, looseSpans } from "./inline.ts";
import { literalSpans, overlaps } from "./linkTails.ts";
import {
  type Definition,
  Definitions,
  labelAt,
  type Lookup,
} from "./references.ts";
import {
  refreshTables,
  tables,
  tablesTheme,
  tablesUnsettled,
} from "./tables.ts";

/** A syntax tree (@lezer/common's Tree). */
export type Tree = ReturnType<typeof syntaxTree>;
/** A node of the syntax tree (@lezer/common's SyntaxNode). */
export type SyntaxNode = Tree["topNode"];

/**
 * What a construct's handler adds decorations through. Everything is cut to
 * the drawn range being built, [from, to], so a handler for a node that
 * runs on past it does no work for the part that isn't drawn.
 */
export interface Builder {
  readonly doc: Text;
  /** The drawn range being built: one of the view's visibleRanges. */
  readonly from: number;
  readonly to: number;
  /**
   * Hide [from, to) wherever it is on a line that isn't being edited. Split
   * at line breaks, which are never hidden.
   */
  hide(from: number, to: number): void;
  /**
   * Mark [from, to) with `deco`, whether or not its lines are being
   * edited.
   */
  mark(deco: Decoration, from: number, to: number): void;
  /**
   * Draw [from, to), which is on one line, as `deco`, a replace decoration
   * with a widget, if the line isn't being edited. Nothing if the range
   * isn't all in the drawn range.
   */
  replace(deco: Decoration, from: number, to: number): void;
  /**
   * Draw `widget` for [from, to), which is on one line: in place of the
   * text if the line isn't being edited, and after it if it is. Nothing if
   * the range isn't all in the drawn range.
   */
  preview(widget: WidgetType, from: number, to: number): void;
  /**
   * Give the line starting at `pos` the line decoration `deco`, whether or
   * not it is being edited. Nothing if the line isn't in the drawn range.
   */
  line(deco: Decoration, pos: number): void;
  /**
   * Whether any line from the one holding `from` to the one holding `to`
   * is being edited: for a construct whose syntax shows while any of its
   * lines is (code.ts).
   */
  editing(from: number, to: number): boolean;
  /**
   * The link label written in [from, to), between a link's brackets, as
   * CommonMark matches labels; "" if it is all whitespace, and null if it
   * can't be a label (references.ts, labelAt).
   */
  label(from: number, to: number): string | null;
  /** Whether the document defines `label`, a label from label(). */
  isDefined(label: string): boolean;
  /**
   * The definition of `label`, a label from label(): the first, if the
   * document defines it more than once. Null if it doesn't.
   */
  definition(label: string): Definition | null;
  /**
   * Whether any of [from, to) may be, to CommonMark, part of an inline
   * link's destination or title that the syntax tree doesn't have, or
   * follows, in its paragraph, a destination and title the tree has that
   * CommonMark may read as text, a backtick that opens a code span in a
   * label it may read as text, or backticks after an escaped one that
   * open a code span to CommonMark and not in the tree (linkTails.ts,
   * literalSpans). The inline handlers hide and style nothing there
   * (inline.ts).
   */
  literal(from: number, to: number): boolean;
  /**
   * Whether CommonMark may pair the marks of an emphasis or strikethrough
   * over [from, to) differently from the syntax tree, as it ends after a
   * link's or image's brackets that CommonMark may read as text, holding
   * a delimiter that may pair with one outside them (inline.ts,
   * looseSpans). Its marks are then shown.
   */
  looseMarks(from: number, to: number): boolean;
}

/**
 * Handlers by node name. For each drawn range, the plugin calls a node's
 * handler for every node of that name in or overlapping it.
 */
export type Handlers = Record<string, (node: SyntaxNode, b: Builder) => void>;

const HANDLERS: Handlers = { ...inline, ...blocks, ...code, ...html, ...characters };

/** From the start of a range's first line to the end of its last. */
interface Span {
  from: number;
  to: number;
}

/** The lines being edited, as spans of whole lines. See the rule above. */
function editedSpans(state: EditorState): Span[] {
  return state.selection.ranges.map((r) => ({
    from: state.doc.lineAt(r.from).from,
    to: state.doc.lineAt(r.to).to,
  }));
}

function sameSpans(a: readonly Span[], b: readonly Span[]): boolean {
  return (
    a.length === b.length &&
    a.every((s, i) => s.from === b[i].from && s.to === b[i].to)
  );
}

const HIDDEN = Decoration.replace({});

/** A drawn range, and where the one before it ended (-1 for the first). */
interface Drawn {
  from: number;
  to: number;
  previousTo: number;
}

/** What build() made: the decorations, and whether they may change. */
interface Built {
  decorations: DecorationSet;
  /**
   * A drawn reference's label isn't defined, and the tree doesn't reach the
   * end of the document: a longer tree may define it.
   */
  unsettled: boolean;
}

/**
 * The Builder the handlers add to: it puts their decorations in `out`, for
 * the drawn range in `drawn`, which the caller sets before each range.
 */
class Collect implements Builder {
  readonly doc: Text;
  readonly out: Range<Decoration>[] = [];
  drawn: Drawn = { from: 0, to: 0, previousTo: -1 };
  /** Whether a label was looked up and isn't defined. */
  undefinedLabel = false;
  /** For literal(): literalSpans() for the drawn range. */
  private literalSpans: Span[] = [];
  /**
   * For looseMarks(): looseSpans() for the drawn range, once an emphasis
   * or strikethrough in it asks.
   */
  private looseSpans: Span[] | null = null;
  private readonly tree: Tree;
  private readonly edited: readonly Span[];
  private readonly definitions: () => Lookup;

  constructor(
    doc: Text,
    tree: Tree,
    edited: readonly Span[],
    definitions: () => Lookup,
  ) {
    this.doc = doc;
    this.tree = tree;
    this.edited = edited;
    this.definitions = definitions;
  }

  get from() {
    return this.drawn.from;
  }
  get to() {
    return this.drawn.to;
  }
  private isEdited(lineFrom: number) {
    return this.edited.some((s) => s.from <= lineFrom && lineFrom <= s.to);
  }
  hide(from: number, to: number) {
    const end = Math.min(to, this.drawn.to);
    for (let pos = Math.max(from, this.drawn.from); pos < end; ) {
      const line = this.doc.lineAt(pos);
      const lineEnd = Math.min(end, line.to);
      if (lineEnd > pos && !this.isEdited(line.from))
        this.out.push(HIDDEN.range(pos, lineEnd));
      pos = line.to + 1;
    }
  }
  mark(deco: Decoration, from: number, to: number) {
    const start = Math.max(from, this.drawn.from);
    const end = Math.min(to, this.drawn.to);
    if (end > start) this.out.push(deco.range(start, end));
  }
  replace(deco: Decoration, from: number, to: number) {
    if (from < this.drawn.from || to > this.drawn.to) return;
    const line = this.doc.lineAt(from);
    if (to <= line.to && !this.isEdited(line.from))
      this.out.push(deco.range(from, to));
  }
  preview(widget: WidgetType, from: number, to: number) {
    if (from < this.drawn.from || to > this.drawn.to) return;
    const line = this.doc.lineAt(from);
    if (to > line.to) return;
    this.out.push(
      this.isEdited(line.from)
        ? Decoration.widget({ widget, side: 1 }).range(to)
        : Decoration.replace({ widget }).range(from, to),
    );
  }
  line(deco: Decoration, pos: number) {
    // A line starting where the range before ended was decorated there.
    const { drawn } = this;
    if (drawn.from <= pos && pos <= drawn.to && pos > drawn.previousTo)
      this.out.push(deco.range(pos));
  }
  editing(from: number, to: number) {
    // The spans are whole lines, so this is the same as comparing lines.
    return this.edited.some((s) => s.from <= to && from <= s.to);
  }
  label(from: number, to: number) {
    return labelAt(this.tree, this.doc, from, to);
  }
  isDefined(label: string) {
    const defined = this.definitions().isDefined(label);
    if (!defined) this.undefinedLabel = true;
    return defined;
  }
  definition(label: string) {
    return this.definitions().definition(label);
  }
  literal(from: number, to: number) {
    return overlaps(this.literalSpans, from, to);
  }
  looseMarks(from: number, to: number) {
    this.looseSpans ??= looseSpans(
      this.tree,
      this,
      this.drawn.from,
      this.drawn.to,
      this.literalSpans,
    );
    return overlaps(this.looseSpans, from, to);
  }
  /**
   * Draw the blank lines between blocks in the drawn range as gaps
   * (gaps.ts), after run().
   */
  gaps() {
    drawGaps(this.tree, this, (lineFrom) => this.isEdited(lineFrom));
  }
  /** Call the handlers for every node of `tree` in or overlapping `drawn`. */
  run(drawn: Drawn) {
    this.drawn = drawn;
    this.literalSpans = literalSpans(this.tree, this.doc, drawn.from, drawn.to, this);
    this.looseSpans = null;
    this.tree.iterate({
      from: drawn.from,
      to: drawn.to,
      enter: (ref) => {
        HANDLERS[ref.name]?.(ref.node, this);
      },
    });
  }
}

function build(
  view: EditorView,
  tree: Tree,
  edited: readonly Span[],
  definitions: () => Definitions,
): Built {
  const { doc } = view.state;
  const builder = new Collect(doc, tree, edited, definitions);
  let previousTo = -1;
  for (const { from, to } of view.visibleRanges) {
    builder.run({ from, to, previousTo });
    builder.gaps();
    previousTo = to;
  }
  return {
    decorations: Decoration.set(withinPieces(doc, builder.out), true),
    unsettled: builder.undefinedLabel && tree.length < doc.length,
  };
}

/**
 * `out` without the decorations on lines that have more than
 * MAX_LINE_PIECES of them, which are then drawn as typed (see "Pieces to
 * draw", above). A decoration is on the line where it starts.
 */
function withinPieces(doc: Text, out: Range<Decoration>[]): Range<Decoration>[] {
  if (out.length <= MAX_LINE_PIECES) return out;
  const pieces = new Map<number, number>();
  let over = false;
  for (const { from } of out) {
    const line = doc.lineAt(from).number;
    const count = (pieces.get(line) ?? 0) + 1;
    pieces.set(line, count);
    if (count > MAX_LINE_PIECES) over = true;
  }
  if (!over) return out;
  return out.filter(
    ({ from }) => (pieces.get(doc.lineAt(from).number) ?? 0) <= MAX_LINE_PIECES,
  );
}

/**
 * For a table's cells (tables.ts): the decorations the handlers make for
 * [from, to] of `tree`, a tree of `doc`, with no line being edited, so all
 * the syntax they hide is hidden. Reference labels are looked up in
 * `lookup` (tables.ts gives it the document's definitions, through
 * definitionsOf, below).
 */
function inlineDecorations(
  doc: Text,
  tree: Tree,
  from: number,
  to: number,
  lookup: Lookup,
): Range<Decoration>[] {
  const builder = new Collect(doc, tree, [], () => lookup);
  builder.run({ from, to, previousTo: -1 });
  return builder.out;
}

/**
 * For tables.ts: the document's definitions, from the plugin's index, as
 * for the rest of live preview (built now if it isn't yet).
 */
function definitionsOf(view: EditorView): Lookup {
  return (
    view.plugin(PLUGIN)?.definitions() ??
    Definitions.of(view.state.doc, syntaxTree(view.state))
  );
}

class LivePreview {
  decorations: DecorationSet;
  /** See Built. */
  unsettled: boolean;
  private tree: Tree;
  private edited: Span[];
  /** The index of definitions (references.ts), once a reference is drawn. */
  private definitionIndex: Definitions | null = null;
  /** The index, built if it isn't yet. For tables.ts's cells too. */
  readonly definitions: () => Definitions;
  /** The end of the drawn lines when the decorations were last built. */
  private decoratedTo: number;
  /**
   * Where a click put the caret, if that click changed which lines are
   * being edited and nothing has moved the selection since. See "Double
   * clicks" below.
   */
  clickedTo: number | null = null;

  constructor(view: EditorView) {
    this.definitions = () =>
      (this.definitionIndex ??= Definitions.of(
        view.state.doc,
        syntaxTree(view.state),
      ));
    this.tree = syntaxTree(view.state);
    this.edited = editedSpans(view.state);
    ({ decorations: this.decorations, unsettled: this.unsettled } = build(
      view,
      this.tree,
      this.edited,
      this.definitions,
    ));
    this.decoratedTo = view.viewport.to;
  }

  update(update: ViewUpdate) {
    const tree = syntaxTree(update.state);
    // Before anything is built from it (references.ts). Then the drawn
    // tables whose cells it now answers differently are drawn again
    // (tables.ts); before CodeMirror draws, so new ones are drawn with it.
    if (
      this.definitionIndex?.update(
        update.changes,
        update.startState.doc,
        update.state.doc,
        tree,
      )
    )
      refreshTables(update.view, this.definitionIndex);
    const edited = editedSpans(update.state);
    const { changes } = update;
    const before = this.edited.map((s) => ({
      from: changes.mapPos(s.from, -1),
      to: changes.mapPos(s.to, 1),
    }));
    const editedChanged = !sameSpans(before, edited);
    if (update.selectionSet || update.docChanged) {
      const { main } = update.state.selection;
      const clicked = update.transactions.some((tr) =>
        tr.isUserEvent("select.pointer"),
      );
      this.clickedTo =
        clicked && editedChanged && main.empty ? main.head : null;
    }
    const { viewport } = update.view;
    const decoratedTo = changes.mapPos(this.decoratedTo, 1);
    if (
      update.docChanged &&
      !editedChanged &&
      tree.length < viewport.to &&
      decoratedTo >= viewport.to
    ) {
      // The tree stops short of the drawn lines (see Speed, above).
      this.decorations = this.decorations.map(changes);
      this.edited = edited;
      this.decoratedTo = decoratedTo;
    } else if (
      update.docChanged ||
      update.viewportChanged ||
      editedChanged ||
      tree !== this.tree
    ) {
      this.tree = tree;
      this.edited = edited;
      ({ decorations: this.decorations, unsettled: this.unsettled } = build(
        update.view,
        tree,
        edited,
        this.definitions,
      ));
      this.decoratedTo = viewport.to;
    }
  }
}

// Double clicks. The first click of a double click on a line that isn't
// being edited shows that line's syntax, which moves the text after the
// syntax along. The second click then lands on whatever is under the pointer
// now, and CodeMirror would select that word instead: double-clicking "word"
// in `Some **bold** word` selected `bold**`, and "after" in
// `A [link](http://example.com) after`, "http" (Chromium and WebKit). So
// when the first click changed the lines being edited, the second selects
// the word at the caret the first one left, which is where the user
// pointed. Dragging after it doesn't extend the selection word by word, as
// it does after any other double click, and a double click with a modifier
// key, or with no word at the caret, is left to CodeMirror.
function doubleClick(this: LivePreview, event: MouseEvent, view: EditorView) {
  const at = this.clickedTo;
  const { main } = view.state.selection;
  if (
    at === null ||
    event.detail !== 2 ||
    event.button !== 0 ||
    event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !main.empty ||
    main.head !== at
  )
    return false;
  const word = view.state.wordAt(at);
  if (!word) return false;
  event.preventDefault();
  view.dispatch({
    selection: { anchor: word.from, head: word.to },
    userEvent: "select.pointer",
  });
  return true;
}

// Next to the empty element a hidden range is drawn as, CodeMirror puts a
// zero-width image (`.cm-widgetBuffer`, against cursor bugs in browsers),
// 1em tall and on the baseline (@codemirror/view's base theme). Where the
// font's rounded ascent plus half the leading is under 1em, that image made
// the line taller: an h4 line was 23 px with its `####` hidden and 22.75 px
// with it shown, in Chromium. Aligned to the text's bottom instead, it ends
// where the text does and starts 1em above, inside the line. The caret is
// never next to it: a hidden range is never on a line being edited.
const BUFFER_THEME = {
  ".cm-line .cm-widgetBuffer": { verticalAlign: "text-bottom" },
};

const PLUGIN = ViewPlugin.fromClass(LivePreview, {
  decorations: (v) => v.decorations,
  eventHandlers: {
    // A mousedown on a task's checkbox first: it moves nothing.
    mousedown(event, view) {
      return taskMouseDown(event) || doubleClick.call(this, event, view);
    },
    click: taskClick,
  },
});

/** Whether the line starting at `from` is drawn as a gap now (gaps.ts). */
function drawnAsGap(view: EditorView, from: number): boolean {
  let gap = false;
  view.plugin(PLUGIN)?.decorations.between(from, from, (at, _to, decoration) => {
    if (at === from && isGapLine(decoration)) {
      gap = true;
      return false;
    }
  });
  return gap;
}

/**
 * How far past the viewport CodeMirror's background parse goes by itself
 * (@codemirror/language, Work.MaxParseAhead).
 */
const MAX_PARSE_AHEAD = 100_000;

/**
 * For rendered() (codemirror.ts): where the syntax tree must reach before
 * live preview's drawn lines are final, beyond the drawn lines themselves;
 * 0 if nowhere. While a drawn reference's label isn't defined and the tree
 * doesn't reach the end of the document, a longer tree may make it a link
 * (references.ts), in a line or in a drawn table's cell (tables.ts).
 * CodeMirror's background parse goes on by itself to 100,000 characters
 * past the viewport, so as far as that, or the end of the document if
 * nearer; past that, nothing changes until the user scrolls there, or
 * parseAll().
 */
export function livePreviewParseTo(view: EditorView): number {
  const { doc } = view.state;
  const unsettled =
    view.plugin(PLUGIN)?.unsettled ||
    (syntaxTree(view.state).length < doc.length && tablesUnsettled(view));
  return unsettled
    ? Math.min(doc.length, view.viewport.to + MAX_PARSE_AHEAD)
    : 0;
}

/** Live preview, for codemirror.ts's setup. */
export function livePreview(): Extension {
  return [
    PLUGIN,
    // The arrow keys onto a gap, before tables.ts's onto a table.
    gapKeys(drawnAsGap),
    // A state field of its own, for its block widgets (tables.ts), and
    // for a drawn HTML block's (html.ts).
    tables({
      editedSpans,
      inline: inlineDecorations,
      definitions: definitionsOf,
      blocks: [htmlBlocks],
    }),
    htmlEvents,
    // A base theme: style-mod puts it in the shadow root's constructed
    // sheet, with CodeMirror's own (codemirror.ts, "Styles and the CSP").
    EditorView.baseTheme({
      ...inlineTheme,
      ...blocksTheme,
      ...codeTheme,
      ...imagesTheme,
      ...tablesTheme,
      ...htmlTheme,
      ...gapsTheme,
      ...charactersTheme,
      ...BUFFER_THEME,
    }),
  ];
}
