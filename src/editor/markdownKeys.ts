// The markdown keymap and the parse.
//
// lang-markdown's Enter and Backspace (markdownKeymap's
// insertNewlineContinueMarkup and deleteMarkupBackward) find the list or
// quote at the caret in the state's syntax tree. Past the end of the tree
// they find none and decline, so Enter falls through to the default
// keymap's insertNewlineAndIndent, a plain line break, and Backspace to
// deleteCharBackward, one character. On an empty item that leaves a `- `
// the user didn't ask for, where Enter ends the list otherwise. The tree
// can end before the caret's line in two ways (codemirror.ts, "What
// rendered() waits for"):
// - An edit's parse stops after 20 ms, and a busy machine can run out of
//   that before the parse gets back to the caret. The WebKit typing
//   benchmark's check of each key's line failed that way twice, at 1-minute
//   load averages of 4.5 and 8.8.
// - The background parse goes no further than 100,000 characters past the
//   viewport, and stops for a while once its 3 s budget is spent, so a caret
//   far below the view can be past it. So can one put at the end of a long
//   document a moment ago (Ctrl+End), until the background parse gets there.
//
// So markdown() is added without its keymap (codemirror.ts, `addKeymap:
// false`), and `markdownKeys` binds the same keys at the same precedence,
// with each command run on a tree that reaches the end of the caret's
// line, or of the viewport if that is further, which is what an edit's own
// parse aims for when the tree before it was partial (@codemirror/language,
// LanguageState.apply). When the tree already reaches there, as it nearly
// always does, that costs one comparison. Otherwise there are two ways to
// get the tree, and neither runs a command on a parse cut short, which
// would bring back the wrong edit; past MAX_KEY_WAIT_MS, the key acts as
// in plain text instead ("The wait", below).
//
// 1. Parse on. forceParsing parses on from where the tree stopped,
//    reusing the rest, and applies the longer tree with an empty
//    transaction, and the command runs on that state. This is used when
//    the tree stops within `NEAR` characters of where it has to reach, as
//    it does when an edit's parse ran out of time, and when 2 can't be.
//    From the top of the 5 MB benchmark file it is the whole document's
//    parse.
//
// 2. Parse from near the caret. When the tree stops further away
//    than `NEAR`, the command runs on a second state instead, one that is
//    never shown: its document is this one from a line near the caret on,
//    its selection the same one moved back by as much, and its tree parsed
//    from that line to where 1 would stop, or `NEAR` characters on if
//    that is nearer (the viewport can be far below the caret). Whatever
//    the command dispatches there (the changes, the selection, scrolling
//    into view and the user event, which is all these commands put in a
//    transaction, and a table key's mark that its edit is an undo step of
//    its own, tableEdit.ts) is dispatched to the view, moved forward again; if it
//    declines there, it declines. The editor's own tree is left as it was,
//    for the background parse to finish, so the next key before then goes
//    the same way. Enter's fallback, insertNewlineAndIndent, runs on the
//    second state too, since it reads the tree for a code block's
//    indentation in its language, which the editor's own tree doesn't have
//    yet.
//
// Measured with a probe script rather than a test (2026-11-16, the e2e
// harness on the dev server, three runs each, 1-minute load average 8 to
// 10, with other builds running): the first Enter straight after
// the caret is put at the end of the 5 MB benchmark file, with nothing
// past its first 3,000 characters parsed, took 591 to 611 ms in Chromium
// 156 and 664 to 741 ms in WebKit 27.2 with 1 alone, and 19 to 25 ms and
// 23 to 30 ms with 2. The second and third Enter took 30 to 36 ms with 2,
// of which up to 20 ms is the edit's own parse towards the viewport, which
// the first Enter scrolled to the caret; with 1 they took 40 to 65 ms.
//
// Where 2 may start. The parse from line L gives the nodes the whole
// parse gives from L on only if the whole parse has nothing open at L: no
// quote or list, and no paragraph, code block or HTML block. Then it is in
// the state it starts a document in, and reads the same lines. Call such an
// L, above the caret's line, a boundary. What the commands read is all at
// or after the nearest one: the nodes around the caret up to the first
// below the document node (getContext), the top-level block before the
// caret (contextNodeForDelete), the list items after it (renumberList), and
// the line before the caret's.
//
// `boundaryAbove` finds one, reading lines rather than parsing them. It
// starts at a top-level block the tree already has, which begins the
// document or follows a blank line, and reads each line from there to the
// caret's, keeping four things about @lezer/markdown's block parser
// (BlockContext.advance and readLine, DefaultSkipMarkup,
// DefaultBlockParsers, DefaultEndLeaf; 1.8.1):
// - `open`: inside a fenced code block or one of the five kinds of HTML
//   block that go on past blank lines to their own end (`<script`, `<pre`,
//   `<style` or `<textarea`; `<!--`; `<?`; `<!X`; `<![CDATA[`), at the top
//   level, and the line that ends it. Those are the only blocks a blank
//   line doesn't end at the top level (an indented code block ends at the
//   first line indented less). Every line up to its end is its text.
// - `closed`: no quote or list is open. A line that could begin with a
//   quote's or a list item's marker (`>`, `-`, `+`, `*` or a digit, after
//   up to three spaces) clears it. A line that starts at the margin with
//   anything else, after a blank line, sets it: a quote goes on only on a
//   line with its `>`, and a list item only on an indented one, unless the
//   line carries on a paragraph, which a blank line has ended. So does a
//   fence or one of those HTML blocks opening at the top level.
// - `fresh`: no paragraph or other block that ends at a blank line is
//   open, because the line before was blank, or ended the `open` block.
// - `html`: one of the other HTML blocks, which end at a blank line, may
//   be open at the top level: a line since the last blank one started with
//   `<`. Its lines are its text, whatever they look like.
// A line is a boundary when it opens a fence or HTML block of the five
// kinds at the top level, or when it follows `fresh` and starts a block at
// the top level: at the margin, or up to three spaces in while `closed`.
// Two lines can't be told by reading: what looks like a fence or such an
// HTML block's start while `html`, which may be the other HTML block's
// text; and one a space to three in while a list may be open, which is
// inside the list or at the top level by the list's indentation. (Indented
// further, or after a marker, it can't be at the top level, and inside a
// quote or list it ends with that.) For those `startsBlock` asks the
// parser itself: it parses the lines from the last boundary to that one
// alone, and sees whether the last block begins on it. Those parses may
// cover `ASK` characters between them; past that the scan stops with the
// boundary it has.
//
// If the nearest boundary found is more than `NEAR` characters above the
// end of the caret's line (a longer list, quote or code block than that,
// or a scan that stopped), 2 isn't used, and 1 is.
//
// e2e/markdownKeys.spec.ts compares the two ways key by key, in documents
// written to mislead the scan and in generated ones
// (markdownKeysCheck.ts).
//
// The wait. Neither way may hold a key for longer than
// MAX_KEY_WAIT_MS (limits.ts) in all, which waiting.ts counts: in the 5 MB
// benchmark file, Enter far past the tree paused for 0.5 to 0.7 s with 1
// (before 2 was added), and 1 still parses the whole document up
// to the caret when 2 can't be used. Past the wait,
// a key acts as in plain text, as it would if markdownKeys didn't bind it:
// the default keymap's Enter (insertNewlineAndIndent, which keeps the
// line's indentation where the tree doesn't reach) or Backspace, and Tab
// left to the browser. So Enter on an empty list item there can leave its
// `- `, the wrong edit 1 is there to fix, rather than hold the page. The parse
// made in the time is kept, for the next key and the background parse to
// go on from, so the next key soon finds the tree there. 1 parses as far
// as the caret's line first, and on to the viewport's end only in the time
// left, so a short wait spent on the lines below doesn't make the key act
// as in plain text; then only Enter's renumbering of an ordered list below
// the tree's end can be short.
//
// Not changed: items past where the tree reaches aren't in it, so Enter in
// an ordered list still renumbers only the items up to there, as
// CodeMirror's own parse leaves it. With 2 that is at least the items 1
// reaches, and up to 3,000 characters from the boundary when the second
// state's first parse has the time (@codemirror/language,
// LanguageState.init).
//
// Reuse check (2026-11-16): neither lang-markdown nor @codemirror/language
// has an option for either. forceParsing is @codemirror/language's own way
// to parse further on demand; lang-markdown's commands read the tree from
// the state (syntaxTree), so the tree has to be in a state.
// @codemirror/language starts a parse away from the top only for a
// StreamLanguage, which guesses the state at a line (its
// findStartInFragments); a Lezer parser always starts at the top, and
// @lezer/markdown's own way to parse part of a document (`ranges`) isn't
// reachable through a state's parse. No CodeMirror 6 markdown extension
// among those livePreview/index.ts lists parses from the middle. MarkText's
// desktop app has no CodeMirror 6 code (codemirror.ts, the reuse check at
// the top). The scan is about 70 lines, and copies @lezer/markdown 1.8.1's
// fence test and its first five HTML block patterns (isFencedCode,
// HTMLBlockStyle; MIT). No new dependency.
import { insertNewlineAndIndent, isolateHistory } from "@codemirror/commands";
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkup,
} from "@codemirror/lang-markdown";
import { DocInput, indentUnit, language, syntaxTree } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  type StateCommand,
  Text,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { type Command, keymap } from "@codemirror/view";

import { tableEnter, tableNextCell, tablePreviousCell } from "./tableEdit.ts";
import { parsedWithin, parseWithin, waitingAtMost } from "./waiting.ts";

/**
 * How many characters past the tree's end a key parses by parsing on,
 * before the parse from near the caret is tried; and how many that parse
 * may cover. About 6 to 8 ms of parsing at the rates measured above.
 * Exported for the formatting commands, which get their tree the same
 * way (format.ts, "The parse").
 */
export const NEAR = 50_000;

/**
 * How many characters `boundaryAbove` may parse, over all the lines it
 * asks the parser about, before it stops with the boundary it has.
 */
const ASK = 50_000;

/** A line @lezer/markdown reads as empty: spaces and tabs only (`space`). */
const BLANK = /^[ \t]*$/;

/**
 * The indentation of a line a block at the top level can start on: up to
 * three spaces, and no tab, which counts as four.
 */
const BLOCK_INDENT = /^ {0,3}(?=[^ \t])/;

/** Where a quote's or a list item's marker could be. */
const MARKER = /^[>\-+*0-9]/;

/**
 * A code fence's opening line, from its first backtick or tilde
 * (@lezer/markdown, isFencedCode): three or more, and for backticks none
 * after them.
 */
const FENCE = /^(?:(`{3,})[^`]*|(~{3,}).*)$/;

/**
 * The HTML blocks a blank line doesn't end: how each starts, and the line
 * it ends on, which can be the one it starts on (@lezer/markdown,
 * HTMLBlockStyle's first five, in its order).
 */
const HTML_BLOCKS: readonly (readonly [start: RegExp, end: RegExp])[] = [
  [
    /^<(?:script|pre|style|textarea)(?:\s|>|$)/i,
    /<\/(?:script|pre|style|textarea)>/i,
  ],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
];

/**
 * If a block that goes on past blank lines starts at `rest`, a line
 * without its indentation: what the line that ends it matches, and
 * whether its first line can be that line.
 */
function opens(rest: string): { end: RegExp; atOnce: boolean } | null {
  const fence = FENCE.exec(rest);
  if (fence) {
    // As many of the same character or more, indented less than four
    // columns, and nothing after them (@lezer/markdown, FencedCode).
    const run = fence[1] ?? fence[2];
    return {
      end: new RegExp(`^ {0,3}${run[0]}{${run.length},}[ \\t]*$`),
      atOnce: false,
    };
  }
  if (rest[0] !== "<") return null;
  const html = HTML_BLOCKS.find(([start]) => start.test(rest));
  return html ? { end: html[1], atOnce: true } : null;
}

/**
 * The start of a top-level block in the state's tree that begins above
 * `line` and begins the document or follows a blank line, or 0. A block
 * that follows a line of text may be the rest of that line's paragraph (a
 * link reference definition's), which the parse from it would read
 * differently.
 */
function parsedBlockAbove(state: EditorState, line: Line): number {
  const { doc } = state;
  let node = syntaxTree(state).topNode.childBefore(line.from);
  for (let tries = 0; node && tries < 16; tries += 1) {
    const start = doc.lineAt(node.from);
    if (start.number === 1 || BLANK.test(doc.line(start.number - 1).text))
      return start.from;
    node = node.prevSibling;
  }
  return 0;
}

/**
 * Whether the block parser, started at the boundary `boundary`, starts a
 * top-level block on the line from `from` to `to`: the last block of the
 * lines up to it, parsed alone, begins on it.
 */
function startsBlock(
  state: EditorState,
  boundary: number,
  from: number,
  to: number,
): boolean {
  const parser = state.facet(language)?.parser;
  if (!parser) return false;
  const input = new DocInput(state.doc.slice(boundary, to));
  const last = parser.parse(input).topNode.lastChild;
  return last !== null && boundary + last.from >= from;
}

/**
 * The start of the nearest line above `line` found where the document's
 * parse has nothing open, or 0. See "Where 2 may start".
 */
function boundaryAbove(state: EditorState, line: Line): number {
  const { doc } = state;
  let boundary = parsedBlockAbove(state, line);
  const first = doc.lineAt(boundary).number;
  if (first >= line.number) return boundary;
  let closed = true;
  let fresh = true;
  let html = false;
  let open: RegExp | null = null;
  let asked = 0;
  let at = boundary;
  for (const text of doc.iterLines(first, line.number)) {
    const from = at;
    at += text.length + 1;
    if (open) {
      if (open.test(text)) {
        open = null;
        fresh = true;
      }
      continue;
    }
    if (BLANK.test(text)) {
      fresh = true;
      html = false;
      continue;
    }
    const indent = BLOCK_INDENT.exec(text)?.[0].length;
    const rest = indent === undefined ? "" : text.slice(indent);
    const opened = opens(rest);
    if (opened) {
      if (html || (indent !== 0 && !closed)) {
        // The lines so far don't say whether this one is at the top level.
        asked += from + text.length - boundary;
        if (asked > ASK) break;
        if (!startsBlock(state, boundary, from, from + text.length)) {
          fresh = false;
          continue;
        }
      }
      boundary = from;
      closed = true;
      html = false;
      fresh = opened.atOnce && opened.end.test(text);
      if (!fresh) open = opened.end;
      continue;
    }
    if (indent !== undefined) {
      if (rest[0] === "<") html = true;
      if (MARKER.test(rest)) closed = false;
      else if (fresh && (indent === 0 || closed)) {
        boundary = from;
        closed = true;
      }
    }
    fresh = false;
  }
  return boundary;
}

/** `selection`, with every position moved by `by`. */
function moved(selection: EditorSelection, by: number): EditorSelection {
  return EditorSelection.create(
    selection.ranges.map((range) =>
      range.empty
        ? EditorSelection.cursor(
            range.head + by,
            range.assoc,
            range.bidiLevel ?? undefined,
            range.goalColumn,
          )
        : EditorSelection.range(
            range.anchor + by,
            range.head + by,
            range.goalColumn,
            range.bidiLevel ?? undefined,
          ),
    ),
    selection.mainIndex,
  );
}

/**
 * What the first of `commands` not to decline dispatches, for `state`, when
 * run on a tree parsed from a boundary above the selection, as a
 * transaction for `state`; false if all decline; null if no boundary found
 * is within `near` characters of the end of the last range's line. The
 * tree reaches `to`, or `near` characters from the boundary if `to` is
 * further. `markdown` is the extension that gives `state` its tree. See
 * "Parse from near the caret". Exported for the comparison with the whole
 * parse (markdownKeysCheck.ts).
 */
export function nearCaret(
  state: EditorState,
  to: number,
  commands: readonly StateCommand[],
  markdown: Extension,
  near = NEAR,
): TransactionSpec | false | null {
  const { doc, selection } = state;
  const lines = selection.ranges.map((range) => doc.lineAt(range.from));
  // Positions in the second state are this state's less `by`. One thing
  // the commands do depends on a position itself, and not on what is
  // around it: insertNewlineAndIndent reads the caret's line up to the
  // caret's position in the document, where it means the caret's column
  // (@codemirror/commands 6.11.1, newlineAndIndent: `line.text.slice(0,
  // from)`). That is the whole line, as nearly everywhere in a document,
  // once the position is at least the line's length. So the second
  // document starts with a line of spaces as long as the longest line a
  // range is on, which puts every range that far in; and where a range is
  // nearer the top of this document than its line is long, the second
  // document is this one, from the top.
  const whole = selection.ranges.some((range, i) => range.from < lines[i].length);
  const from = whole ? 0 : boundaryAbove(state, lines[0]);
  const { ranges } = selection;
  const end = doc.lineAt(ranges[ranges.length - 1].to).to;
  if (end - from > near) return null;
  const upto = Math.max(end, Math.min(to, from + near));
  const pad = Math.max(...lines.map((line) => line.length));
  const by = from === 0 ? 0 : from - pad - 1;
  let second = EditorState.create({
    doc:
      from === 0
        ? doc
        : Text.of([" ".repeat(pad), ""]).append(doc.slice(from)),
    selection: moved(selection, -by),
    extensions: [
      markdown,
      // The rest of what the commands read from a state.
      EditorState.tabSize.of(state.tabSize),
      indentUnit.of(state.facet(indentUnit)),
      EditorState.readOnly.of(state.readOnly),
      EditorState.allowMultipleSelections.of(
        state.facet(EditorState.allowMultipleSelections),
      ),
    ],
  });
  // As forceParsing does: parse, then an empty transaction for the state
  // to take the tree. Past the key's wait, the commands aren't run on a
  // tree that stops short, and the key acts as in plain text (see "The
  // wait", above).
  if (!parsedWithin(second, upto - by)) return false;
  second = second.update({}).state;
  let dispatched: Transaction | null = null;
  const target = {
    state: second,
    dispatch(transaction: Transaction) {
      dispatched = transaction;
    },
  };
  if (!commands.some((command) => command(target))) return false;
  // Narrowed to null otherwise: the assignment is in a callback.
  const transaction = dispatched as Transaction | null;
  if (!transaction) return false;
  const changes: ChangeSpec[] = [];
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, insert) => {
    changes.push({ from: fromA + by, to: toA + by, insert });
  });
  // A table's key makes its edit an undo step of its own (tableEdit.ts).
  const isolate = transaction.annotation(isolateHistory);
  return {
    changes,
    selection: moved(transaction.newSelection, by),
    scrollIntoView: transaction.scrollIntoView,
    userEvent: transaction.annotation(Transaction.userEvent),
    ...(isolate ? { annotations: isolateHistory.of(isolate) } : {}),
  };
}

/**
 * `commands[0]`, one of lang-markdown's, run on a syntax tree that reaches
 * the end of the last selection range's line and of the viewport. The
 * rest are the default keymap's for the same key that read the tree; they
 * run after it only on the second state, since on the view the keymap runs
 * them itself.
 */
function onParsedTree(
  markdown: Extension,
  commands: readonly [StateCommand, ...StateCommand[]],
): Command {
  return (view) =>
    waitingAtMost(() => {
      const { state } = view;
      const { ranges } = state.selection;
      const caretLine = state.doc.lineAt(ranges[ranges.length - 1].to).to;
      const to = Math.max(view.viewport.to, caretLine);
      const unparsed = to - syntaxTree(state).length;
      if (unparsed > NEAR) {
        const edit = nearCaret(state, to, commands, markdown);
        if (edit) view.dispatch(edit);
        if (edit !== null) return edit !== false;
      }
      // The caret's line first, which the commands can't do without, and
      // as in plain text if that isn't parsed in the key's wait; then on
      // to the viewport's end, in what is left of it (see "The wait",
      // above).
      if (unparsed > 0) {
        const tree = () => syntaxTree(view.state).length;
        if (tree() < caretLine && !parseWithin(view, caretLine)) return false;
        if (tree() < to) parseWithin(view, to);
      }
      return commands[0](view);
    });
}

/**
 * Enter in a table's markdown (tableEdit.ts), and lang-markdown's Enter
 * anywhere else: one command, so that a key far past the tree parses from
 * near the caret once for both.
 */
const enter: StateCommand = (target) =>
  tableEnter(target) || insertNewlineContinueMarkup(target);

/**
 * lang-markdown's keymap (markdownKeymap at 6.5.2: Enter and Backspace), at
 * the precedence markdown() adds it with, each command run by
 * onParsedTree. `markdown` is the markdown() extension the editor's state
 * has, added with `addKeymap: false`.
 *
 * And the table editor's keys (tableEdit.ts, "The keys"):
 * Enter, and Tab and Shift+Tab, which nothing else binds. Each reads the
 * table at the caret from the tree, so it runs by onParsedTree too, and
 * declines outside a table's markdown: Enter then goes on as before, and
 * Tab and Shift+Tab are left to the browser, which moves the focus. In
 * the second state the whole of the caret's table is there, since a table
 * is one block, and the document goes on to its end. The second state's
 * tree may stop before the table's end; tableEdit.ts parses on there.
 */
export function markdownKeys(markdown: Extension): Extension {
  return Prec.high(
    keymap.of([
      {
        key: "Enter",
        run: onParsedTree(markdown, [enter, insertNewlineAndIndent]),
      },
      { key: "Backspace", run: onParsedTree(markdown, [deleteMarkupBackward]) },
      {
        key: "Tab",
        run: onParsedTree(markdown, [tableNextCell]),
        shift: onParsedTree(markdown, [tablePreviousCell]),
      },
    ]),
  );
}
