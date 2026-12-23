// Live preview's space between blocks: the blank lines between them, drawn
// as tall as the gap the app's look has there (since 2026-12-07), which
// works as CSS margins do. The mechanism, and the rule for which lines are
// being edited, are in index.ts.
//
// Markdown keeps blocks apart with blank lines, which the editor drew a
// whole line tall: 28 px at the default size, where the look has 12 px
// between paragraphs and 6 px under a heading. So a blank line that isn't
// being edited, between two blocks, is drawn as tall as that gap, with
// CSS's rule for two margins that meet: the larger of the space the block
// above leaves under it and the space the block below wants above it.
// - Under a Heading 1, and under any other block: 12 px. Under a heading
//   2 to 6: 6 px.
// - Above a heading: 24 px. Above any other block: nothing more.
// - With nothing above it in its block (the document's first lines, or a
//   list item's), it is as under a paragraph; with nothing below it, as
//   above one.
// In `em`, so the gaps grow with the text size, as the text does.
//
// Nothing is hidden and nothing is added: the line is still there, with
// what it holds, and only its own style changes, its height. So the caret,
// a click, a selection and scrolling go by its real place: CodeMirror
// measures a line's height from its element. Each line keeps its own
// gap, so two blank lines are two gaps. A blank line being edited, which
// the caret is on or a selection touches, is a whole line again, as
// syntax shows on a line being edited, so the caret is as tall there as on
// any line. Its height comes back as it stops being edited, as a code
// block's fence lines' does (code.ts).
//
// A blank line is one of spaces and tabs only, or, in a quote, of its
// `>`s and spaces, which hide off the lines being edited (blocks.ts): a
// quote's blank line keeps its rules. It is between blocks where the
// syntax tree has it straight inside the document, a list, a list item or
// a quote. Inside anything else it is content, a code block's or an HTML
// block's, and keeps its height.
//
// What it holds is clipped, as a fence line's is. Its spaces are in a mark,
// which looks like nothing, so CodeMirror never takes the line for the
// line of plain text it estimates heights from (code.ts, codeLines()). A
// line longer than MAX_BLANK can't be blank here: it shows as tall as it
// is, and only that many characters of a line are ever read.
//
// The arrow keys stop on a gap, as on any line: ArrowDown and ArrowUp, and
// with Shift. CodeMirror's vertical motion looks for the next line half a
// line of text past the caret (@codemirror/view, moveVertically), which is
// past a gap shorter than that, such as the 6 px under a heading 2 to 6:
// it would go from the heading to the block below, and back. `gapArrow`
// (below) puts the caret on the gap instead, as tables.ts's `enterTable`
// puts it on a table's line. The line is drawn whole first, being edited,
// and then the caret goes as near the x the motion aims for as that line
// allows, so a gap of spaces, or a quote's `>`, takes it as a whole blank
// line would. With more than one selection range, the keys are left to
// CodeMirror, as tables.ts leaves them.
//
// Reuse check (2026-12-08): @codemirror/* and @lezer/* draw no space
// between blocks; @lezer/markdown's tree has the blank lines between its
// block nodes, which is what is read here. No CodeMirror 6 live preview
// found does this: @retronav/ixora 0.3.3 (Apache-2.0),
// codemirror-live-markdown 0.5.1-alpha.1 (MIT) and Obsidian's (not open
// source) draw a blank line at the full height; MarkText's packages/desktop
// (MIT) draws blocks as HTML in Muya, with margins, and its CodeMirror 5
// source mode as lines. So this is written here: about 60 lines of code.
// Reuse check (2026-12-16), for the arrow keys: @codemirror/view's
// moveVertically takes a distance in pixels, but it still steps half a
// line of text at a time once past the caret's row, so no distance makes
// it stop on a short line; @codemirror/commands has no other vertical
// motion. tables.ts's `aim` is reused for where on the line the caret goes.
import {
  countColumn,
  EditorSelection,
  type Extension,
  findColumn,
  Prec,
  Transaction,
} from "@codemirror/state";
import { type Command, Decoration, type EditorView, keymap } from "@codemirror/view";

import { TEXT_SIZE, type ThemeSpec } from "../theme.ts";
import type { Builder, SyntaxNode, Tree } from "./index.ts";
import { aim } from "./tables.ts";

/** The gaps, in px at the default text size. */
export const GAPS = {
  /** Under a block, and under a Heading 1. */
  under: 12,
  /** Under a heading 2 to 6. */
  underHeading: 6,
  /** Above a heading. */
  aboveHeading: 24,
} as const;

type Gap = keyof typeof GAPS;
const GAP_NAMES = Object.keys(GAPS) as Gap[];

/** Each gap's line class. */
export const GAP_CLASSES: Record<Gap, string> = {
  under: "cm-lp-gap-under",
  underHeading: "cm-lp-gap-under-heading",
  aboveHeading: "cm-lp-gap-above-heading",
};

const GAP_LINES = Object.fromEntries(
  GAP_NAMES.map((gap) => [gap, Decoration.line({ class: GAP_CLASSES[gap] })]),
) as Record<Gap, Decoration>;
const GAP_DECORATIONS: ReadonlySet<Decoration> = new Set(Object.values(GAP_LINES));

/** Whether `decoration` is the one that draws a line as a gap. */
export const isGapLine = (decoration: Decoration) => GAP_DECORATIONS.has(decoration);
/** A blank line's spaces: see the top of this file. */
const GAP_TEXT = Decoration.mark({ class: "cm-lp-gap-text" });

/** The longest line, in characters, that can be a blank one here. */
const MAX_BLANK = 64;

/** `px` at the text's default size, in `em`. */
const em = (px: number) => `${px / TEXT_SIZE}em`;

/** Base theme rules for the lines above. */
export const gapsTheme: ThemeSpec = Object.fromEntries(
  GAP_NAMES.map((gap) => [
    `.cm-line.${GAP_CLASSES[gap]}`,
    { height: em(GAPS[gap]), overflow: "hidden" },
  ]),
);

/** Where a blank line between blocks may be. */
const CONTAINERS = new Set(["Document", "BulletList", "OrderedList", "ListItem", "Blockquote"]);
/** A container's children that are its marks, not blocks. */
const MARKS = new Set(["ListMark", "QuoteMark"]);
const HEADING = /^(?:ATXHeading[1-6]|SetextHeading[12])$/;
const HEADING_1 = /^(?:ATXHeading1|SetextHeading1)$/;

/** A block's sibling before or after `pos`, past any marks. */
function sibling(container: SyntaxNode, pos: number, before: boolean): SyntaxNode | null {
  let node = before ? container.childBefore(pos) : container.childAfter(pos);
  while (node && MARKS.has(node.name)) node = before ? node.prevSibling : node.nextSibling;
  return node;
}

/** The gap a blank line between `above` and `below` is drawn as. */
function gapBetween(above: SyntaxNode | null, below: SyntaxNode | null): Gap {
  if (below && HEADING.test(below.name)) return "aboveHeading";
  if (above && HEADING.test(above.name) && !HEADING_1.test(above.name)) return "underHeading";
  return "under";
}

/**
 * Draw each blank line between blocks in the drawn range that isn't being
 * edited as its gap. See the top of this file.
 */
export function drawGaps(tree: Tree, b: Builder, isEdited: (lineFrom: number) => boolean) {
  for (let pos = b.from; pos <= b.to; ) {
    const line = b.doc.lineAt(pos);
    pos = line.to + 1;
    if (line.length > MAX_BLANK || isEdited(line.from)) continue;
    const text = line.text;
    if (!/^[ \t>]*$/.test(text)) continue;
    // The innermost node the line is in, from its end: its container, or
    // the last of a quote's marks on it, in the innermost quote.
    let at: SyntaxNode | null = tree.resolveInner(line.to, -1);
    if (at.name === "QuoteMark") at = at.parent;
    if (!at || !CONTAINERS.has(at.name)) continue;
    // A line of `>`s is blank only in a quote; anywhere else it is text.
    if (text.includes(">") && at.name !== "Blockquote") continue;
    const above = sibling(at, line.from, true);
    const below = sibling(at, line.to, false);
    b.line(GAP_LINES[gapBetween(above, below)], line.from);
    if (/^[ \t]+$/.test(text)) b.mark(GAP_TEXT, line.from, line.to);
  }
}

/**
 * ArrowDown, or ArrowUp without `forward`, with `extend` for Shift: onto
 * the line after or before the head's, if it is drawn as a gap and
 * CodeMirror's vertical motion would step over it. See the top of this
 * file. False, leaving the key to the next binding, otherwise.
 * `isGap(view, from)` says whether the line starting at `from` is drawn
 * as a gap now (index.ts).
 */
function gapArrow(
  forward: boolean,
  extend: boolean,
  isGap: (view: EditorView, from: number) => boolean,
): Command {
  return (view) => {
    const { state } = view;
    const { doc } = state;
    const { main } = state.selection;
    if (state.selection.ranges.length > 1 || (!extend && !main.empty)) return false;
    const from = doc.lineAt(main.head);
    const number = from.number + (forward ? 1 : -1);
    if (number < 1 || number > doc.lines) return false;
    const gap = doc.line(number);
    if (!isGap(view, gap.from)) return false;
    // On a wrapped line's other rows, the motion stays on the line.
    const target = view.moveVertically(main, forward);
    if (forward ? target.head <= gap.to : target.head >= gap.from) return false;
    // The x the motion aims for, in px from the content's left edge, as
    // tables.ts's `enterTable` has it.
    let goal = target.goalColumn ?? main.goalColumn;
    if (goal === undefined) {
      const left = view.coordsAtPos(main.head, main.assoc || 1)?.left;
      if (left !== undefined) goal = left - view.contentDOM.getBoundingClientRect().left;
    }
    // A selection, not a range: a transaction reads a range as an anchor
    // and a head, without its goal.
    const select = (head: number, goal?: number) =>
      EditorSelection.create([
        extend
          ? EditorSelection.range(main.anchor, head, goal)
          : EditorSelection.cursor(head, 0, undefined, goal),
      ]);
    // The gap a whole line first, being edited, so that there is text to
    // aim at; the history keeps the selection before the key from this
    // transaction, and leaves out the next, as `enterTable` does.
    view.dispatch({ selection: select(gap.from), userEvent: "select" });
    let head = goal === undefined ? null : aim(view, gap, forward, goal);
    if (head === null) {
      // Nothing laid out to measure: the head's column, in characters.
      const column = countColumn(from.text, state.tabSize, main.head - from.from);
      head = gap.from + findColumn(gap.text, column, state.tabSize);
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
 * The arrow keys onto the gaps, for index.ts's livePreview(): see the top
 * of this file. Before tables.ts's, so that a gap between a heading and a
 * table is a stop on the way into the table too.
 */
export function gapKeys(isGap: (view: EditorView, from: number) => boolean): Extension {
  return Prec.high(
    keymap.of([
      {
        key: "ArrowDown",
        run: gapArrow(true, false, isGap),
        shift: gapArrow(true, true, isGap),
      },
      {
        key: "ArrowUp",
        run: gapArrow(false, false, isGap),
        shift: gapArrow(false, true, isGap),
      },
    ]),
  );
}
