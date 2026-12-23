// Live preview's lists, task lists and blockquotes. The
// mechanism, and the rule for which lines are being edited, are in index.ts.
// Node names are @lezer/markdown's, with GFM (lang-markdown's
// markdownLanguage), whose task list extension gives Task and TaskMarker.
//
// What each construct hides or draws off the lines being edited, and how
// it's styled on and off them:
// - Bullet lists (`-`, `*`, `+`): the marker (ListMark) is drawn as a
//   bullet, `•`, one character like the marker. Everything else on the
//   line stays, so nested items stay indented as typed. In the text's font
//   a bullet is a little wider than a `-`, so an item's text moves
//   by the difference as its line is edited, as text does wherever syntax
//   shows. The marker, shown or
//   drawn, is in the list marker colour.
// - Ordered lists (`1.`, `1)`, any start number): nothing hidden. The
//   numbers stay as typed, in the list marker colour. Nothing renumbers.
// - Task lists (`- [ ]`, `- [x]` or `[X]`, also in ordered lists): the
//   `[ ]` or `[x]` (TaskMarker) and the space or tab after it are drawn as
//   a checkbox, ticked for `x` or `X`, with a gap after it before the
//   task's words. A bullet task shows no bullet: its marker and the spaces
//   after it are hidden, so it reads `☐ text` at the item's indent. An
//   ordered list's task keeps its number: `1. ☐ text`. Clicking the
//   checkbox toggles it (see "Toggling a task", below). On the edited line
//   the `- [ ]` keeps CodeMirror's highlighting.
//   A done task's text, from the first character after the box's space to
//   the end of its paragraph, is muted and struck through, on the
//   edited line too, as a heading keeps its size there.
// - Blockquotes: each `>` (QuoteMark) and the one space or tab after it,
//   if any. Every line of a quote, lazy continuation lines included, gets a
//   left rule and an indent for each level of quoting it is in, on the
//   edited line too, so `> > text` reads as `text` behind two rules. Its
//   text is muted and italic.
//   Lists, inline formatting and headings inside a quote render as they do
//   outside it.
// - Loose and tight lists, and items with more than one paragraph, keep
//   their layout: nothing here hides a line break, a blank line or
//   indentation.
//
// Rules are at the line's left edge, one per level, wherever the quote
// starts in the line. A quote inside a list item (`- item` then `  > quote`)
// keeps the item's indentation after its rules, rather than having its rule
// drawn at the `>`'s column. A rule there would need a style for each
// column, and a line's style can only come from a class in the theme
// (codemirror.ts, "Styles and the CSP"). Wrapped lines wrap to the line's
// indent, so a wrapped quote line keeps its rules and indent on every row; a
// wrapped list item wraps to the left edge, as it does without live
// preview.
//
// Toggling a task. A click on a checkbox changes the `[ ]` to `[x]`, or
// `[x]` or `[X]` to `[ ]`, in the document: one character, as one undo
// step of its own (isolateHistory), with the selection left where it was.
// The mousedown before it is taken too, so the caret doesn't move into the
// line, and the editor's focus doesn't change. The checkbox shows the
// document: its own toggle is cancelled, and the edit redraws it. It can't
// be reached with Tab; from the keyboard, a task is toggled by editing its
// `[ ]`.
//
// Reuse check (2026-11-06; licences as published on npm):
// - @lezer/markdown parses lists, task lists and quotes; nothing in
//   @codemirror/* draws them.
// - CodeMirror's decoration example (codemirror.net/examples/decoration,
//   MIT): a checkbox widget that lets the editor see its events
//   (ignoreEvent), and a view plugin's mousedown handler that finds its
//   position with posAtDOM and edits the text. The pattern is reused, with
//   the toggle on click so that the mousedown only keeps the caret where it
//   is.
// - @retronav/ixora 0.3.3 (Apache-2.0; plugins/list.js and
//   blockquote.js): replaces bullet markers with a widget (the marker's own
//   text, hidden, under a CSS `•`), and task markers with a checkbox whose
//   click listener edits the text at a position kept in the widget, as an
//   ordinary undo step; quotes get a line class, and each `>` is replaced by
//   a bordered widget. Not reused: a whole quote shows its `>`s while the
//   cursor is anywhere in it, not by line; it finds the `>`s with a regular
//   expression over the whole quote's text, wherever the quote ends; it
//   walks each task's subtree again (`node.toTree()`); and the editor
//   ignores the checkbox's mousedown (WidgetType's default), which nothing
//   then cancels.
// - codemirror-live-markdown 0.5.1-alpha.1 (MIT): marks ListMark and
//   QuoteMark with classes over the whole tree on every update; no bullets
//   or checkboxes.
// - MarkText's packages/desktop (fef2717a): its CodeMirror 5 source mode
//   draws no lists; Muya draws them as HTML lists. Taken from Muya's
//   stylesheet: nothing; its checkbox and quote rule are styled for its
//   HTML, not for a line of source.
// So this is written here: about 130 lines of code.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Decoration, type EditorView, WidgetType } from "@codemirror/view";

import { LINE_PADDING, TEXT, TEXT_SIZE, type ThemeSpec } from "../theme.ts";
import type { Builder, Handlers, SyntaxNode } from "./index.ts";

/** A bullet list's marker, off the lines being edited. */
class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-lp-bullet";
    bullet.textContent = "•";
    return bullet;
  }
  // A click on it is a click on the text: CodeMirror puts the caret there.
  ignoreEvent() {
    return false;
  }
}

/**
 * A task's `[ ]` or `[x]` and the space after it, off the lines being
 * edited: the checkbox, in an element that holds the gap after it too, so
 * the caret after the widget is drawn where the words start, from either
 * side (a margin isn't part of an element's box, which CodeMirror reads).
 */
class TaskBox extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) {
    super();
    this.checked = checked;
  }
  eq(other: TaskBox) {
    return other.checked === this.checked;
  }
  toDOM() {
    const wrap = document.createElement("span");
    wrap.className = TASK_GAP;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = TASK_BOX;
    box.checked = this.checked;
    box.tabIndex = -1;
    wrap.append(box);
    return wrap;
  }
  // Clicks reach the plugin's handlers (index.ts, taskMouseDown and
  // taskClick, below); everything else is the checkbox's own.
  ignoreEvent(event: Event) {
    return event.type !== "mousedown" && event.type !== "click";
  }
}

const TASK_BOX = "cm-lp-task";
/** The element around a task's box, which holds the gap after it. */
const TASK_GAP = "cm-lp-task-gap";
const BULLET = Decoration.replace({ widget: new Bullet() });
const TASK_BOXES = [false, true].map((checked) =>
  Decoration.replace({ widget: new TaskBox(checked) }),
);
const LIST_MARK = Decoration.mark({ class: "cm-lp-list-mark" });
/** A done task's text. */
const DONE = Decoration.mark({ class: "cm-lp-task-done" });

/** Levels of quoting with a rule of their own; deeper ones get this many. */
const QUOTE_LEVELS = 8;
const QUOTE_LINES = Array.from({ length: QUOTE_LEVELS }, (_, i) =>
  Decoration.line({ class: `cm-lp-quote-${i + 1}` }),
);

// Geometry of a quote's rules, in px: a line's left padding (../theme.ts),
// each rule's width, and how far each level indents: the rule and the
// 16 px after it.
// Exported for the exported page's quotes (../look.ts).
export { LINE_PADDING };
export const RULE = 3;
export const QUOTE_INDENT = RULE + 16;
// The colours of list markers and of a quote's rules: the theme's
// (src/themes.css), muted greys, and a quote's text.
const MARKER_COLOUR = "var(--anothermd-list-marker)";
export const RULE_COLOUR = "var(--anothermd-quote-rule)";
export const QUOTE_TEXT = { color: "var(--anothermd-muted)", fontStyle: "italic" };

/** A quote line's indent, and where its rules go. */
function quoteLevel(level: number) {
  const levels = Array.from({ length: level }, (_, i) => i);
  return {
    paddingLeft: `${LINE_PADDING + level * QUOTE_INDENT}px`,
    backgroundPosition: levels
      .map((i) => `${LINE_PADDING + i * QUOTE_INDENT}px 0`)
      .join(", "),
    backgroundSize: `${RULE}px 100%`,
    backgroundRepeat: "no-repeat",
  };
}

/** `px` at the text's default size, in `em`: the same there, and scaled. */
const em = (px: number) => `${px / TEXT_SIZE}em`;

/** A quote line's rules, one per level, in `colour`. */
function quoteRules(level: number, colour: string) {
  return {
    backgroundImage: Array.from(
      { length: level },
      () => `linear-gradient(${colour}, ${colour})`,
    ).join(", "),
  };
}

/**
 * Base theme rules for the classes above: the look chosen on 2026-11-26, as
 * changed on 2026-12-07. A task's box is drawn here rather than by the
 * webview, which draws its own checkbox in each system's look: a 16 px box
 * with 4 px corners and a 1.5 px border, on the middle of the line, 10 px
 * before the task's words, and a done one filled with the accent, with a
 * tick. The tick is two borders of a box turned 45 degrees, since the
 * desktop CSP loads no image from `data:` (src-tauri/tauri.conf.json). A
 * quote's text is muted and italic.
 *
 * Everything about the box is in `em`, so it keeps that look at every text
 * size (10 to 32 px, src/settings.ts) and stays on the middle of the line:
 * its size, border, corners and gap are those above at the default size
 * (TEXT_SIZE), the border never thinner than 1 px. It sits on the line's
 * top, half the room the line has round it below that, so it is in the
 * middle of the line whatever the font's own ascent.
 */
export const blocksTheme: ThemeSpec = {
  ".cm-lp-list-mark, .cm-lp-bullet": { color: MARKER_COLOUR },
  [`.${TASK_GAP}`]: { paddingRight: em(10) },
  [`.${TASK_BOX}`]: {
    WebkitAppearance: "none",
    appearance: "none",
    position: "relative",
    boxSizing: "border-box",
    // The text's size, which a browser's own stylesheet gives an input
    // none of in Chromium (13.33 px there), so `em` is the text's.
    fontSize: "inherit",
    width: em(16),
    height: em(16),
    margin: "0",
    // Never under 1 px, which a browser would round to one device pixel
    // or none: at 10 px the scaled border is 0.94 px.
    border: `max(1px, ${em(1.5)}) solid var(--anothermd-task-border)`,
    borderRadius: em(4),
    backgroundColor: "transparent",
    verticalAlign: "top",
    top: `${(Number(TEXT.lineHeight) - 16 / TEXT_SIZE) / 2}em`,
    cursor: "pointer",
  },
  [`.${TASK_BOX}:checked`]: {
    borderColor: "var(--anothermd-accent)",
    backgroundColor: "var(--anothermd-accent)",
  },
  [`.${TASK_BOX}:checked::after`]: {
    content: '""',
    position: "absolute",
    // The tick: Lucide's `check` at 11 px in the 16 px box with a
    // stroke 3.2 of its 24 units wide, as two sides of a box.
    left: "37.5%",
    top: "16%",
    width: "25%",
    height: "50%",
    boxSizing: "border-box",
    borderStyle: "solid",
    borderColor: "var(--anothermd-task-tick)",
    borderWidth: "0 0.09em 0.09em 0",
    transform: "rotate(45deg)",
  },
  ".cm-lp-task-done": {
    color: "var(--anothermd-muted)",
    textDecoration: "line-through",
  },
  // `.cm-line` too, to come before the base theme's padding on `.cm-line`.
  ...Object.fromEntries(
    QUOTE_LINES.map((_, i) => [
      `.cm-line.cm-lp-quote-${i + 1}`,
      { ...quoteLevel(i + 1), ...quoteRules(i + 1, RULE_COLOUR), ...QUOTE_TEXT },
    ]),
  ),
};

const isBlank = (ch: string) => ch === " " || ch === "\t";

export const blocks: Handlers = {
  ListMark(node, b) {
    b.mark(LIST_MARK, node.from, node.to);
    // ListMark's parent is a ListItem, and its parent the list.
    if (node.parent?.parent?.name !== "BulletList") return;
    // A task's: hidden, up to its box, which is on the same line.
    const task = node.nextSibling;
    if (task?.name === "Task" && b.doc.lineAt(task.from).from <= node.from)
      b.hide(node.from, task.from);
    else b.replace(BULLET, node.from, node.to);
  },
  TaskMarker(node, b) {
    // `[ ]`, `[x]` or `[X]`: the parser takes nothing else. Then the
    // space or tab it needs, if it has one there: not at the end of the
    // document, or of a line, where it may have none.
    const checked = b.doc.sliceString(node.from + 1, node.from + 2) !== " ";
    const after = b.doc.sliceString(node.to, node.to + 1);
    b.replace(TASK_BOXES[checked ? 1 : 0], node.from, isBlank(after) ? node.to + 1 : node.to);
  },
  Task(node, b) {
    // Its TaskMarker, then its paragraph's text, up to the paragraph's
    // end: a list nested in the item isn't in it. Handled here rather than
    // at the marker, so the part of a long task in the drawn range is
    // marked even when its marker is above it.
    const marker = node.firstChild;
    if (marker?.name !== "TaskMarker") return;
    if (b.doc.sliceString(marker.from + 1, marker.from + 2) === " ") return;
    // From the text, not the spaces or tabs between the box and it, which
    // the parser requires (at least one) and a line-through would cross.
    // Looked for on the marker's line, in the drawn range, only.
    const lineEnd = Math.min(b.doc.lineAt(marker.to).to, node.to, b.to);
    let from = Math.max(marker.to, b.from);
    while (from < lineEnd && isBlank(b.doc.sliceString(from, from + 1))) from += 1;
    b.mark(DONE, from, node.to);
  },
  QuoteMark(node, b) {
    const after = b.doc.sliceString(node.to, node.to + 1);
    b.hide(node.from, isBlank(after) ? node.to + 1 : node.to);
  },
  Blockquote(node: SyntaxNode, b: Builder) {
    // Its level, counted up to one past the deepest with a class of its
    // own. A quote deeper than that adds nothing: its lines are in its
    // ancestor's at that level, which gave them that class. So a line of
    // thousands of `>`s costs a few steps per quote, not one per ancestor,
    // and gets one class per level up to the deepest.
    let level = 1;
    for (let up = node.parent; up && level <= QUOTE_LEVELS; up = up.parent)
      if (up.name === "Blockquote") level += 1;
    if (level > QUOTE_LEVELS) return;
    const deco = QUOTE_LINES[level - 1];
    // Its lines in the drawn range only (index.ts, Speed). A nested quote
    // is a node of its own, and adds its level's class to its lines; a
    // deeper level's rules include the shallower ones'.
    const to = Math.min(node.to, b.to);
    for (let pos = Math.max(node.from, b.from); pos <= to; ) {
      const line = b.doc.lineAt(pos);
      b.line(deco, line.from);
      pos = line.to + 1;
    }
  },
};

const onTaskBox = (event: Event): event is Event & { target: HTMLElement } =>
  event.target instanceof HTMLInputElement &&
  event.target.classList.contains(TASK_BOX);

/**
 * For the plugin's mousedown handler: true for a mousedown on a checkbox,
 * which CodeMirror then cancels, so the caret and focus stay as they are.
 */
export const taskMouseDown = (event: MouseEvent) => onTaskBox(event);

/**
 * For the plugin's click handler: toggles a clicked checkbox's task in the
 * document. True for any click on a checkbox, which CodeMirror then cancels,
 * so the checkbox doesn't toggle itself; the edit redraws it.
 */
export function taskClick(event: MouseEvent, view: EditorView): boolean {
  if (!onTaskBox(event)) return false;
  const pos = view.posAtDOM(event.target);
  const marker = syntaxTree(view.state).resolveInner(pos, 1);
  if (marker.name === "TaskMarker" && marker.from === pos) {
    const checked = view.state.doc.sliceString(pos + 1, pos + 2) !== " ";
    view.dispatch({
      changes: { from: pos + 1, to: pos + 2, insert: checked ? " " : "x" },
      annotations: isolateHistory.of("full"),
      userEvent: "input.toggle",
    });
  }
  return true;
}
