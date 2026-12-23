// The table editor's operations and keys: edits to a GFM
// table's markdown, and Tab, Shift+Tab and Enter in it. The right-click
// menu that offers the operations is tableMenu.ts's,
// opened by livePreview/tables.ts on a drawn table.
//
// For the menu:
// - `tableAt(state, pos)` reads the table whose markdown has `pos` on one
//   of its lines, and `tablePlaceAt(state, pos)` the cell there too: the
//   row (0 the header, 1 the delimiter row, 2 the first body row) and the
//   column, from 0. For a click on the table's markdown, `pos` is where
//   the click is in the document. For a click on a drawn table, it is the
//   clicked cell's text's start, as tables.ts keeps it for each drawn cell
//   (CELL_AT, from the widget's start); but the row and the column are
//   better taken from the drawn cell itself (the header's `tr` is row 0,
//   the body's first is row 2, and the cell's `cellIndex` is the column),
//   since a cell the row doesn't have is drawn too, and has no text to be
//   at. A place is plain data: `{ table, row, column }`.
// - `tableOperations(place)` lists the operations that apply there, and
//   `columnAlignment(table, column)` gives a column's alignment now, for a
//   menu to mark.
// - `tableEdit(state, place, operation)` gives the transaction, to
//   dispatch as it is; null if the operation doesn't apply there, would
//   change nothing, the document is read-only, or the table wouldn't be
//   the same table after it ("A row stays a row"). It sets no selection:
//   the selection stays where it was, moved by the edit, so a drawn table
//   that no selection range touches stays drawn.
// For a click on a drawn cell (livePreview/tables.ts), `tableClickLead`
// gives the transaction that a click on a later cell of an empty row needs
// ("A leading pipe for an empty row"), or null where the click only puts
// the caret.
//
// The operations:
// - Insert a row above or below. The new row goes on a line of its own,
//   with the header's number of cells, all empty. It has a leading pipe if
//   the header row has one, and a trailing pipe likewise, and the line
//   starts as the delimiter row's line does, with the same `>`s and
//   indentation, so the row stays in the table's quote or list item. The
//   header's own line can't be copied, since it may hold a list item's
//   marker. Below the header or the delimiter row means the first body row.
//   Above them isn't offered: the row would take the header's place.
// - Delete a row: a body row, with its line. Not the header or the
//   delimiter row, without which there is no table.
// - Insert a column to the left or right: an empty cell in the header and
//   in each body row, and `---` in the delimiter row, with the spaces
//   around it that the cell beside it has. A row with fewer cells gets
//   empty ones up to the new one.
// - Delete a column: its cell in every row that has one, with one of the
//   pipes beside it. Not the table's only column. In a column past the
//   header's last, which GFM doesn't draw, it deletes those extra cells,
//   and it is the only operation offered there besides the rows'.
// - Align a column: only the colons of its cell in the delimiter row
//   change; the dashes stay as they are.
// A row that an operation would leave reading as another block gets a
// leading pipe ("A row stays a row").
// Each is one transaction, annotated to be an undo step of its own
// (`isolateHistory`, @codemirror/commands), so one undo gives back the
// table as it was. A new line is a line break in CodeMirror's document,
// which getMarkdown() writes as the file's line ending (codemirror.ts,
// "Line endings").
//
// How a table is read. From the syntax tree, as tables.ts draws it
// (@lezer/markdown's GFM table: Table, TableHeader, TableDelimiter,
// TableRow, TableCell), so a cell is a cell exactly where the drawn table
// has one: an escaped `\|` isn't a boundary, and a `|` in a code span is.
// A header or body row's pipes are its TableDelimiter nodes and its cells'
// texts its TableCell nodes. As the parser counts them (parseRow), what is
// between two pipes is a cell, and what is before the first pipe or after
// the last is one only if it has text; otherwise that pipe is the row's
// leading or trailing pipe. The delimiter row is one node, with no nodes
// for its pipes; it can hold nothing but `|`, `-`, `:` and spaces
// (@lezer/markdown, delimiterLine), so nothing in it is escaped, and its
// pipes are read from its text by the same rule. A table whose rows don't
// read as the parser has them isn't edited at all.
//
// Nothing else changes. An operation builds each row it changes from
// pieces of the row as it is, and new text between them, and the edit is
// only what is missing or new between those pieces: the other rows, cells
// and characters stay byte for byte, and nothing is realigned. What a new
// or deleted cell needs at a row's edge is part of it:
// - An empty cell has a pipe on both sides, because GFM reads a pipe with
//   nothing before it as the row's leading pipe, and one with nothing
//   after it as its trailing pipe. So an empty cell put at the start of
//   `a | b` gives `|  | a | b`, and at its end `a | b |  |`; without those
//   pipes the header would have one cell fewer than the delimiter row,
//   which is no table, and a body row's cells would be in other columns.
// - A row whose first cell is deleted starts with the next cell's text, if
//   it had no leading pipe; and one whose last is, ends with the cell
//   before's text, if it had no trailing pipe.
// - A row whose only cell is deleted keeps a pipe, since a blank line
//   would end the table there.
// - The header and delimiter rows of a table left with one column end in
//   a pipe (`a |` and `--- |`): without one, `a` over `---` is a heading,
//   and the parser takes `| ---` for no delimiter row.
//
// A row stays a row. In a table written without a
// leading pipe, what a row's first cell begins with begins its line, and
// Markdown reads some lines as another block, which ends the table there
// or leaves no table: with the first column deleted, `pears | - | none`
// would be `- | none`, a list item, and `a | # b` would be `# b`, a
// heading; with the second deleted, `-- | 2` would be `--`, which makes a
// heading of the rows above it; and `:-: | :-:` with its first alignment
// cleared would be `- | :-:`, a list item, and no delimiter row. So a row
// that an operation writes again, and that would then read as another
// block, gets a leading pipe: `| - | none`, `| # b`, `| --`,
// `| - | :-:`. A line that starts with a pipe is no other block, and a
// row's leading pipe is its own, whatever the other rows have, so that row
// alone changes, by one pipe more than the operation names, and every
// cell's text stays where it is. It is found in two steps:
// - By the line's start (startsBlock): a heading's `#`s, a quote's `>`, a
//   list item's marker, a code fence, an HTML block's start that ends a
//   table (a tag CommonMark names for a block, such as `<div>`, a
//   comment, `<?` or `<!`, or any other tag alone on its line), and a
//   line that is all a rule or a setext underline. These are CommonMark's
//   block starts, read a little more widely than @lezer/markdown reads
//   them inside a table (it takes `2.` for no list item there, and other
//   Markdown programs do): a pipe too many does no harm, and the file is
//   read the same elsewhere. A row that begins with an inline tag, as
//   `<kbd>Ctrl</kbd>+C | Copy` does, begins no block, and gets no pipe.
// - By reading the table as it would be (holds): the edit is made in a
//   state that is never shown, and the table is read there, by the same
//   parser. It has to be a table still, where it was, with the rows and
//   columns the operation leaves, and each row written again has to have
//   the texts it had, cell for cell. If it doesn't, every row the
//   operation writes again gets a leading pipe, and the table is read
//   once more. This is for what the line's start doesn't tell: a header
//   `[a]: /u|c`, say, is a link reference definition, and no header. If
//   the table still isn't the same table, the operation isn't made at
//   all, and tableEdit() gives null. A row with a cell that ends in `\`
//   came to that ("A backslash at a cell's end", below), and no
//   table is known that does now: in a check on 5,814 generated tables
//   (2026-12-02), of the 300,118 column operations and alignments, this
//   refused none that the code before this check (a35b867) made.
// Only the column operations and the alignments are read again: they are
// the ones that write rows again. A new row starts with a pipe or a space
// and a pipe, and a deleted row leaves the lines around it as they were.
// The reading parses the table again, and nothing before it; a column
// operation reads all the table's rows already. Measured with a probe
// script (2026-11-24, the e2e harness on the dev server, one run, other
// tests running): making a column operation's edit on a table of
// 2,000 rows took 11 to 17 ms in Chromium where it took 1 to 2 ms, and
// on one of 10,000 rows 58 to 87 ms (120 to 168 ms in WebKit) where it
// took 4 to 8 ms; an alignment there, 23 ms (30 ms in WebKit). That is
// once for each item picked in the menu; no key reads a table again.
//
// A backslash at a cell's end. The parser reads `\` as escaping
// the character after it, whatever that is (parseRow), so a space after a
// cell's last backslash is the cell's: in `C:\Notes\ |` the cell is
// `C:\Notes\ `. A pipe written after a cell that ends in `\`, as Insert
// column right on the last column writes ` |` after `C:\Notes\` in a row
// with no trailing pipe, so makes that space part of the cell. Nothing is
// added to the cell as the user wrote it, and its text is drawn as it was,
// with a space after it: in a column aligned right, the text sits a
// space's width further left, as it does in a table written with
// `| C:\Notes\ |`. So holds() reads a cell's text without a space or tab
// at its end that a backslash took in. The pipe can't go straight after
// the backslash: `C:\Notes\|` is an escaped pipe, and no cell's end.
//
// The keys, bound by markdownKeys.ts, on a tree that reaches the caret
// (its onParsedTree). Each acts only with one selection range, with its
// head (and its anchor, if it isn't a caret) on a line of a table's
// markdown, and is declined otherwise, so that outside a table the key
// does what it did.
// - Tab selects the next cell's text, or puts the caret in the cell if it
//   is empty: after its pipe and one space, as a click on a drawn empty
//   cell does (tables.ts). After a row's last cell comes the next row's
//   first; the delimiter row is skipped. After the table's last cell, Tab
//   adds a row below the last and goes to its first cell. Shift+Tab goes
//   the other way, and does nothing in the first cell. A move changes no
//   text, so it makes no undo step; but for one, into a later cell of an
//   empty row that has no leading pipe ("A leading pipe for an empty
//   row").
// - Enter with the caret at the end of a row, with nothing after it but
//   spaces, adds a row below it, with the caret in its first cell; at the
//   end of the header or of the delimiter row, that is the first body row.
//   Enter anywhere in the last row, if it is a body row with no text in
//   any cell, takes that row away and leaves a blank line and then an
//   empty line with the caret, both as far inside the table's quote or
//   list item as the table is: without the blank line, what is typed next
//   would be another row. Anywhere else, the key is declined. Shift+Enter
//   isn't bound, and stays a plain line break.
// - A selection is put between characters as CodeMirror counts them
//   (grapheme clusters, @codemirror/state's findClusterBreak), never
//   inside one: a cell's text can begin with a combining mark that belongs
//   to the space before it.
//
// Where Tab stops, in a table written without outer pipes. A cell that is
// drawn but that the row doesn't have, at its end, is still somewhere to
// type: in `1 | `, under the header `a | b`, the parser reads the pipe as
// trailing, and the second column's text goes after it. So the space
// after a row's last pipe is a stop when the header has no trailing pipe
// and the row has fewer cells than the header, or no cell at all. And a
// row with no text in it and no more pipes than the header, which an
// added row is, is read by its pipes as the header is written: under
// `a | b`, the new row ` | ` has two stops, before its pipe and after it,
// where the parser reads a leading pipe and no cells. That contradicts no
// drawn table, since every cell of such a row is drawn empty however its
// pipes are read. A row with one pipe more than the header has its
// leading pipe, and is read as the parser reads it: `|  | `, under
// `a | b`, has its first cell between its pipes and its second after
// them. Once a row has text, the parser's reading holds. A place's column
// is the stop's number, and the operations count the parser's cells,
// which differ only in such a row with no text.
//
// A leading pipe for an empty row. In the row ` | `,
// text typed at the first stop gives `x | `, and `x` is in the first
// column. But text typed at the second gives ` | x`, where the parser
// reads a leading pipe and one cell, so `x` would be drawn in the first
// column too: without a leading pipe, a row can't have an empty first
// cell. So a move, by Tab or Shift+Tab, to any stop of such a row but its
// first gives the row its leading pipe before the caret goes there:
// ` | ` becomes `|  | `, with the caret after the second pipe, and what is
// typed there, `|  | x`, is in the second column. The pipe and a space go
// in at the row's first stop, so that the first cell has a space on each
// side, as the cells of a row added with outer pipes have. That move
// changes text, so it is an undo step of its own, as a new row is: one
// undo takes the pipe away and puts the caret back. Nothing is added by a
// move to the row's first stop, so a row filled from its first cell on
// has no leading pipe, as the table's other rows have none; nor in a
// read-only document, where the caret just moves; nor in a row that has a
// leading pipe already. A click on a drawn table's cell does the same
// (tableClickLead(), for livePreview/tables.ts): a click on any
// cell of such a row but its first gives `|  | ` with the caret in that
// cell, in one undo step, and a click on its first cell only puts the
// caret, as before. Typing itself is as it was: nothing but Tab,
// Shift+Tab and a click on a drawn cell does this, so text typed after
// the pipe of ` | ` with the caret put there in the row's markdown is in
// the first column, as GFM has it.
//
// A table is read only when a key or the menu asks: the rows' nodes are
// listed, and a row's cells are read when they're needed, so Tab reads two
// rows of a long table and a column operation all of them. Nothing here
// runs on other keys. `tableAt` parses on as far as the line's end if the
// tree stops short of it, and past the table's last line if the tree
// stops there, so that the table's last row is known to be its last. It
// waits for that parse no longer than a key may (waiting.ts;
// limits.ts, MAX_KEY_WAIT_MS): in the 5 MB benchmark file, straight after
// it opened, finding its last table took 611 ms in Chromium and 884 ms in
// WebKit. Past that the table isn't read (tableRead() says so),
// so the keys act as they do outside a table, and the menu says the
// table isn't read yet (tableMenu.ts); the parse made so far is kept, for
// the next ask and the background parse to go on from.
//
// Reuse check (2026-11-19; licences as published on npm):
// - @codemirror/* and @lezer/*: @lezer/markdown parses the table, and
//   @codemirror/lang-markdown's commands (insertNewlineContinueMarkup,
//   deleteMarkupBackward) know lists and quotes only. `isolateHistory`
//   and `findClusterBreak` are CodeMirror's own, used here.
// - @susisu/mte-kernel 2.1.1 (MIT), the kernel of markdown-table-editor
//   and of Obsidian's Advanced Tables (@tgrosinger/md-advanced-tables
//   3.11.0, MIT): every operation completes and formats the table and
//   writes all its lines again, with the pipes realigned, which this file
//   rules out ("Nothing else changes"); and its own row splitter keeps a
//   `|` in a code span inside the cell, which GFM and the drawn table
//   don't.
// - codemirror-markdown-tables 1.0.1 (MIT): replaces the table with a
//   component whose cells are edited in place (out of scope), and
//   splits rows on `|`.
// - @yuya296/cm6-table-editor-vanilla 0.1.0 (MIT): its insert and delete
//   work on its own model of the table and write the whole table again as
//   `| a | b |` rows, split on `|`.
// - MarkText's packages/desktop (fef2717a): its table tools act on Muya's
//   blocks, not on text; its CodeMirror 5 source mode has none.
// None changes only the cells an operation names, so this is written
// here. No new dependency.
// For "A row stays a row" (2026-11-24): @lezer/markdown 1.8.1 has the
// tests for a block's start (isAtxHeading, isBulletList, isHTMLBlock and
// the rest, in its dist/index.js) but exports none of them, so
// startsBlock has them as patterns; reading the table back is the parser
// itself, through tableAt. The table packages above write a leading pipe
// on every row, with the whole table written again.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  findClusterBreak,
  type SelectionRange,
  type StateCommand,
  type Text,
  type TransactionSpec,
} from "@codemirror/state";

import { parsedWithin } from "./waiting.ts";

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree["topNode"];

/** A stretch of the document. */
interface Span {
  from: number;
  to: number;
}

/** A cell of a row, as the parser counts cells. */
interface Cell extends Span {
  // From the pipe before it, or the row's start, to the pipe after it, or
  // the row's end: its text and the spaces around it.
  /** Its text, without those spaces; null if it has none. */
  text: Span | null;
}

/** A row of a table: the header, the delimiter row or a body row. */
interface Row extends Span {
  // Its text on its line, after the line's `>`s and indentation.
  /** Where each of its pipes is. */
  pipes: readonly number[];
  cells: readonly Cell[];
  /** Its leading pipe: one with nothing before it. */
  lead: number | null;
  /** Its trailing pipe: one with nothing after it but spaces. */
  trail: number | null;
  /** Where the spaces after its last pipe start, or its end. */
  tail: number;
}

/** A column's alignment, as its cell in the delimiter row gives it. */
export type TableAlignment = "left" | "center" | "right" | null;

/** A GFM table in a document, as tableAt() read it. */
export interface Table extends Span {
  // From its header row's start to its last row's end.
  /** The document it was read in, which its positions are in. */
  readonly doc: Text;
  /** How many columns it has: the header's cells. */
  readonly columns: number;
  /** How many rows, with the header and the delimiter row: 2 or more. */
  readonly rows: number;
  /** The number of the line its header is on; each row has the next. */
  readonly firstLine: number;
  /** What the delimiter row's line starts with: `>`s and indentation. */
  readonly prefix: string;
  /** Each row's node, and its cells once they have been read. */
  readonly nodes: readonly SyntaxNode[];
  readonly read: (Row | undefined)[];
}

/** A cell of a table: `row` 0 is the header and 1 the delimiter row. */
export interface TablePlace {
  table: Table;
  row: number;
  column: number;
}

/** The operations, in a menu's order. */
export const TABLE_OPERATIONS = [
  "insertRowAbove",
  "insertRowBelow",
  "deleteRow",
  "insertColumnLeft",
  "insertColumnRight",
  "deleteColumn",
  "alignLeft",
  "alignCenter",
  "alignRight",
  "alignNone",
] as const;

export type TableOperation = (typeof TABLE_OPERATIONS)[number];

const ALIGNS: Partial<Record<TableOperation, TableAlignment>> = {
  alignLeft: "left",
  alignCenter: "center",
  alignRight: "right",
  alignNone: null,
};

/** An empty cell, between its pipes: the caret goes between the two. */
const EMPTY = "  ";

/** A delimiter row's cell: dashes, with a colon at either end or none. */
const DELIMITER_CELL = /^:?-+:?$/;

const isSpace = (ch: string) => ch === " " || ch === "\t";

/** `node`'s row: its pipes, and its cells by the parser's rule. */
function readRow(doc: Text, node: SyntaxNode, delimiter: boolean): Row {
  const { from, to } = node;
  const pipes: number[] = [];
  // The text between each two pipes, and before the first and after the
  // last.
  const texts: (Span | null)[] = [null];
  if (delimiter) {
    const row = doc.sliceString(from, to);
    for (let i = 0; i < row.length; i++) {
      if (row[i] === "|") {
        pipes.push(from + i);
        texts.push(null);
      } else if (!isSpace(row[i])) {
        const text = (texts[texts.length - 1] ??= { from: from + i, to: 0 });
        text.to = from + i + 1;
      }
    }
  } else {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === "TableDelimiter") {
        pipes.push(child.from);
        texts.push(null);
      } else if (child.name === "TableCell") {
        texts[texts.length - 1] = { from: child.from, to: child.to };
      }
    }
  }
  const last = pipes.length;
  const cells: Cell[] = [];
  texts.forEach((text, i) => {
    if ((i > 0 && i < last) || text)
      cells.push({
        from: i === 0 ? from : pipes[i - 1] + 1,
        to: i === last ? to : pipes[i],
        text,
      });
  });
  const lead = last > 0 && !texts[0] ? pipes[0] : null;
  // A row that is one pipe and nothing else has it as its leading pipe.
  const trail =
    last > 0 && !texts[last] && !(last === 1 && lead !== null)
      ? pipes[last - 1]
      : null;
  return {
    from,
    to,
    pipes,
    cells,
    lead,
    trail,
    tail: last > 0 && !texts[last] ? pipes[last - 1] + 1 : to,
  };
}

/** `table`'s row `index`, read once. */
function rowOf(table: Table, index: number): Row {
  return (table.read[index] ??= readRow(
    table.doc,
    table.nodes[index],
    index === 1,
  ));
}

/** A Table node's children that are rows, one per line. */
const ROWS = new Set(["TableHeader", "TableDelimiter", "TableRow"]);

/** The Table node of `tree` that has `line` among its lines, if any. */
function tableNode(tree: Tree, line: Span): SyntaxNode | null {
  // Every row's node ends where its line does.
  for (
    let node: SyntaxNode | null = tree.resolveInner(line.to, -1);
    node;
    node = node.parent
  )
    if (node.name === "Table") return node;
  return null;
}

/** The table `node` is, a Table node of a tree of `doc`, if it reads. */
function readTable(doc: Text, node: SyntaxNode): Table | null {
  const nodes: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (ROWS.has(child.name)) nodes.push(child);
  const first = doc.lineAt(node.from);
  if (
    nodes.length < 2 ||
    nodes[0].name !== "TableHeader" ||
    nodes[1].name !== "TableDelimiter" ||
    doc.lineAt(node.to).number !== first.number + nodes.length - 1
  )
    return null;
  const delimiterLine = doc.line(first.number + 1);
  const table: Table = {
    doc,
    from: node.from,
    to: node.to,
    columns: 0,
    rows: nodes.length,
    firstLine: first.number,
    prefix: doc.sliceString(delimiterLine.from, nodes[1].from),
    nodes,
    read: [],
  };
  const header = rowOf(table, 0);
  const delimiter = rowOf(table, 1);
  // The parser makes a table only of a header and a delimiter row with
  // the same number of cells.
  if (
    header.cells.length === 0 ||
    header.cells.length !== delimiter.cells.length ||
    delimiter.cells.some(
      ({ text }) =>
        !text || !DELIMITER_CELL.test(doc.sliceString(text.from, text.to)),
    )
  )
    return null;
  return { ...table, columns: header.cells.length };
}

/** What tableRead() gives for a table the parser didn't reach in time. */
export const UNREAD = "unread";

/**
 * How long after a tableRead() found a table not read yet the same ask is
 * answered the same with no wait, in ms: the time a right-click's
 * mousedown and its contextmenu take between them, with the menu's own
 * ask.
 */
const GESTURE_MS = 300;

/**
 * The last tableRead() that found the table not read yet: its state and
 * position, where the parse had to reach, and when.
 */
let lastUnread: { state: EditorState; pos: number; upto: number; at: number } | null =
  null;

/**
 * The table whose markdown has `pos` on one of its lines, or null if
 * there is none. Parses on if the state's tree doesn't reach the end of
 * that line, or stops at the table's end, where the table may go on, for
 * as long as a key may wait (waiting.ts, parsedWithin()). UNREAD if the
 * parse didn't get there in that time, where the line has a pipe, which
 * every row of a table has; a line without one is no table's.
 *
 * A right-click asks twice, for its mousedown and for its menu, and then
 * the menu asks again: the same state and position asked again within
 * GESTURE_MS, while the parse still hasn't got where it had to, is UNREAD
 * again with no second wait. Asked later, it waits again, going on from
 * the parse made so far, so that each try gets further. The parse goes on
 * in a context the state shares, and can get there with no new state
 * (syntaxTreeAvailable), so that is asked.
 */
export function tableRead(
  state: EditorState,
  pos: number,
): Table | null | typeof UNREAD {
  if (
    lastUnread?.state === state &&
    lastUnread.pos === pos &&
    performance.now() - lastUnread.at < GESTURE_MS &&
    !syntaxTreeAvailable(state, lastUnread.upto)
  )
    return UNREAD;
  lastUnread = null;
  const read = readAt(state, pos);
  if (typeof read === "number") {
    lastUnread = { state, pos, upto: read, at: performance.now() };
    return UNREAD;
  }
  return read;
}

/**
 * readAt() for tableRead(): the table, null, or where the parse had to
 * reach and didn't in time.
 */
function readAt(state: EditorState, pos: number): Table | null | number {
  const { doc } = state;
  const line = doc.lineAt(pos);
  let tree = syntaxTree(state);
  if (tree.length < line.to) {
    const longer = parsedWithin(state, line.to);
    if (!longer) return line.text.includes("|") ? line.to : null;
    tree = longer;
  }
  for (;;) {
    const node = tableNode(tree, line);
    if (!node) return null;
    const end = doc.lineAt(node.to).to;
    // A tree that stops at the table's last line may not have its last
    // rows: the line after it has to be parsed, to be no row of it.
    if (tree.length > end || tree.length >= doc.length)
      return readTable(doc, node);
    const upto = Math.min(doc.length, end + 2);
    const longer = parsedWithin(state, upto);
    if (!longer) return upto;
    if (longer.length <= tree.length) return readTable(doc, node);
    tree = longer;
  }
}

/**
 * tableRead(), with null for a table that isn't read yet: for the keys,
 * which then act as they do outside a table, and for an edit, which then
 * isn't made.
 */
export function tableAt(state: EditorState, pos: number): Table | null {
  const table = tableRead(state, pos);
  return table === UNREAD ? null : table;
}

/** `table`'s row with `pos` on its line, or -1. */
function rowAt(table: Table, pos: number): number {
  const index = table.doc.lineAt(pos).number - table.firstLine;
  return index >= 0 && index < table.rows ? index : -1;
}

/**
 * The start of the character `at` is inside, or with `end`, its end; `at`
 * itself if it is between two characters, as CodeMirror counts them
 * (grapheme clusters).
 */
function outsideCharacter(doc: Text, at: number, end = false): number {
  const line = doc.lineAt(at);
  for (let i = 0; ; ) {
    const next = findClusterBreak(line.text, i);
    if (next === i || line.from + next > at)
      return line.from + (end && line.from + i < at ? next : i);
    i = next;
  }
}

/** Where Tab stops: a cell's text to select, or where the caret goes. */
interface Stop extends Span {
  /** How many of the row's pipes are before it. */
  after: number;
  /**
   * Where the row needs a leading pipe before text is typed at this stop
   * (see "A leading pipe for an empty row"), if it does.
   */
  lead?: number;
}

/** A row's leading pipe where it had none, and the space after it. */
const LEAD = "| ";

/** Where the caret goes in an empty cell that starts at `from`. */
function caretIn(doc: Text, from: number, to: number): number {
  return from < to && doc.sliceString(from, from + 1) === " " ? from + 1 : from;
}

/**
 * Row `index`'s stops, in order (see "Where Tab stops"). The delimiter
 * row has none.
 */
function stopsOf(table: Table, index: number): Stop[] {
  if (index === 1) return [];
  const { doc } = table;
  const header = rowOf(table, 0);
  const row = rowOf(table, index);
  const stops: Stop[] = [];
  // A row with no text, read by its pipes as the header is written: it
  // has no more pipes than the header, so its first isn't a leading one.
  let lead: number | undefined;
  if (
    row.lead !== null &&
    header.lead === null &&
    row.pipes.length <= header.pipes.length &&
    row.cells.every((cell) => !cell.text)
  ) {
    // Before the pipe, and before the space an added row has there, so
    // that text typed there has that space after it.
    const line = doc.lineAt(row.from);
    const spaced =
      row.from - 1 >= line.from + table.prefix.length &&
      doc.sliceString(row.from - 1, row.from) === " ";
    lead = spaced ? row.from - 1 : row.from;
    stops.push({ from: lead, to: lead, after: 0 });
  }
  row.cells.forEach((cell, i) => {
    // Each cell but the first follows a pipe, and so does the first if the
    // row has a leading pipe.
    const after = row.lead === null ? i : i + 1;
    if (cell.text) {
      stops.push({
        from: outsideCharacter(doc, cell.text.from),
        to: outsideCharacter(doc, cell.text.to, true),
        after,
      });
    } else {
      const at = caretIn(doc, cell.from, cell.to);
      stops.push({ from: at, to: at, after, lead });
    }
  });
  // What is after the last pipe, if that isn't a cell.
  const tail = row.trail !== null || row.cells.length === 0;
  if (
    tail &&
    (stops.length === 0 ||
      (header.trail === null && stops.length < table.columns))
  ) {
    const at = caretIn(doc, row.tail, row.to);
    stops.push({ from: at, to: at, after: row.pipes.length, lead });
  }
  return stops;
}

/**
 * Where `pos`, on row `index`'s line, is among the row's stops: the stop
 * it is in, if any, and how many stops are before it. A position at a
 * pipe is in the cell the pipe ends.
 */
function among(table: Table, index: number, pos: number) {
  const row = rowOf(table, index);
  const stops = stopsOf(table, index);
  const after = row.pipes.filter((pipe) => pipe < pos).length;
  const before = stops.filter((stop) => stop.after < after).length;
  return { stops, before, inside: stops[before]?.after === after };
}

/**
 * The table and the cell at `pos`, or null if `pos` isn't on a line of a
 * table's markdown. On the delimiter row, the column is that of the cell
 * of dashes there. Before a row's first cell, it is the first, and after
 * its last, the last.
 */
export function tablePlaceAt(state: EditorState, pos: number): TablePlace | null {
  const place = tablePlaceRead(state, pos);
  return place === UNREAD ? null : place;
}

/**
 * tablePlaceAt(), or UNREAD where tableRead() is: for the menu, which says
 * the table isn't read yet.
 */
export function tablePlaceRead(
  state: EditorState,
  pos: number,
): TablePlace | null | typeof UNREAD {
  const table = tableRead(state, pos);
  if (!table || table === UNREAD) return table;
  const row = rowAt(table, pos);
  if (row < 0) return null;
  if (row === 1) {
    const { cells } = rowOf(table, 1);
    const column = cells.findIndex((cell) => pos <= cell.to);
    return { table, row, column: column < 0 ? cells.length - 1 : column };
  }
  const { stops, before, inside } = among(table, row, pos);
  const column = inside ? before : Math.max(0, before - 1);
  return { table, row, column: Math.min(column, Math.max(0, stops.length - 1)) };
}

/** The alignment of `table`'s column `column`, from 0. */
export function columnAlignment(table: Table, column: number): TableAlignment {
  const text = rowOf(table, 1).cells[column]?.text;
  if (!text) return null;
  const left = table.doc.sliceString(text.from, text.from + 1) === ":";
  const right = table.doc.sliceString(text.to - 1, text.to) === ":";
  return left && right ? "center" : right ? "right" : left ? "left" : null;
}

/** The operations that apply at `place`, in TABLE_OPERATIONS' order. */
export function tableOperations(place: TablePlace): TableOperation[] {
  const { table, row, column } = place;
  if (row < 0 || row >= table.rows || column < 0) return [];
  const body = row >= 2;
  const drawn = column < table.columns;
  // A column past the header's last: the rows that have a cell there.
  const extra = !drawn && body && column < rowOf(table, row).cells.length;
  return TABLE_OPERATIONS.filter((operation) => {
    switch (operation) {
      case "insertRowAbove":
      case "deleteRow":
        return body;
      case "insertRowBelow":
        return true;
      case "deleteColumn":
        return drawn ? table.columns > 1 : extra;
      default:
        return drawn;
    }
  });
}

/** A piece of a row as it will be: a stretch of it as it is, or new text. */
type Piece = Span | string;

/** A cell of a row as it will be: one it has, or a new one's text. */
type Item = Cell | string;

const isBlank = (item: Item) =>
  typeof item === "string" ? item.trim() === "" : item.text === null;

/** What begins another block, at a line's start. */
const BLOCK_STARTS: readonly RegExp[] = [
  // A heading: `#` to `######`, and a space or the line's end.
  /^#{1,6}(?:[ \t]|$)/,
  // A quote.
  /^>/,
  // A list item: `-`, `+`, `*`, `1.` or `1)`, and a space or the line's end.
  /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/,
  // A code fence.
  /^(?:`{3,}|~{3,})/,
  // A line of nothing else: a rule (`---`, `* * *`, `___`), or the
  // underline of a setext heading (`--`, `=`), which would make a heading
  // of the rows above it.
  /^[-*_=][-*_= \t]*$/,
  // An HTML block that can interrupt a paragraph: CommonMark's start
  // conditions 1 to 6, `<pre`, `<script`, `<style` or `<textarea`, a
  // comment, `<?`, `<!` and a letter, CDATA, or one of the block tags
  // CommonMark names (0.30's list, which @lezer/markdown has, and
  // 0.31's `search`). Not an inline tag such as `<kbd>`, `<b>`,
  // `<span>`, `<a href=…>`, `<img …>` or `<br>`, nor an autolink.
  /^<(?:(?:pre|script|style|textarea)(?:[ \t>]|$)|!--|\?|![A-Za-z]|!\[CDATA\[|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t>]|\/>|$))/i,
  // Condition 7, any other tag, but only alone on its line: it can't
  // interrupt a paragraph, but a table isn't one in cmark-gfm, whose
  // tables end there (blocks.c, open_new_blocks); @lezer/markdown reads
  // the line as a row. So `<br>` alone gets the pipe, and
  // `<kbd>Ctrl</kbd>+C | Copy` doesn't.
  /^(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t][^<>]*)?\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>)[ \t]*$/,
];

/**
 * Whether a line that starts with `text` may be read as another block
 * than a table's row (see "A row stays a row"): what CommonMark and GFM
 * begin a block with, and a little more, since a leading pipe too many
 * does no harm.
 */
const startsBlock = (text: string) => BLOCK_STARTS.some((start) => start.test(text));

/** A row's text as its `pieces` make it. */
const textOf = (doc: Text, pieces: readonly Piece[]) =>
  pieces
    .map((piece) =>
      typeof piece === "string" ? piece : doc.sliceString(piece.from, piece.to),
    )
    .join("");

/**
 * `row` with `items` for its cells, as pieces (see "Nothing else
 * changes"). The cells it keeps are in the order it has them. With
 * `closed`, a row of one cell ends in a pipe. With `led`, it has a
 * leading pipe whatever it starts with.
 */
function rebuilt(
  doc: Text,
  row: Row,
  items: readonly Item[],
  closed: boolean,
  led: boolean,
): Piece[] {
  const own = (pipe: number): Piece => ({ from: pipe, to: pipe + 1 });
  const spaces = { from: row.tail, to: row.to };
  if (items.length === 0) {
    // One pipe, so that the line isn't blank.
    const pipe = row.lead ?? row.trail;
    return [pipe === null ? "|" : own(pipe), spaces];
  }
  const first = items[0];
  const lead = led || row.lead !== null || isBlank(first);
  const trail =
    row.trail !== null ||
    isBlank(items[items.length - 1]) ||
    (closed && items.length === 1);
  const pieces: Piece[] = [];
  /** Whether the last piece is a pipe that isn't one of the row's. */
  let added = false;
  if (lead) {
    if (row.lead !== null) pieces.push(own(row.lead));
    // A cell that wasn't the row's first begins it now: the pipe before it.
    else if (typeof first !== "string" && first.from > row.from)
      pieces.push(own(first.from - 1));
    else {
      pieces.push("|");
      added = true;
    }
  }
  /** The pipe to put after the last cell, if one is needed. */
  let pipe: Piece = "|";
  items.forEach((item, i) => {
    if (i > 0) {
      pieces.push(pipe);
      added = typeof pipe === "string";
    }
    const starts = i === 0 && !lead;
    const ends = i === items.length - 1 && !trail;
    if (typeof item === "string") {
      // New text that starts or ends the row does so without spaces.
      pieces.push(starts ? item.trimStart() : ends ? item.trimEnd() : item);
      pipe = "|";
      return;
    }
    // A row that starts or ends with a cell does so with the cell's text.
    const from = starts && item.text ? item.text.from : item.from;
    const to = ends && item.text && item.to < row.to ? item.text.to : item.to;
    // The row's first cell had no pipe before it, and so no space either.
    if (added && row.lead === null && item.from === row.from) pieces.push(" ");
    pieces.push({ from, to });
    // The row's own pipe after the cell; at the row's end, a new one.
    if (item.to < row.to) pipe = own(item.to);
    else pipe = to > from && !isSpace(doc.sliceString(to - 1, to)) ? " |" : "|";
  });
  if (trail) pieces.push(pipe);
  pieces.push(spaces);
  return pieces;
}

/**
 * The changes that make `row` its `pieces`, which are in the row's order:
 * what is between two pieces of the row goes, and new text comes in where
 * it is. Null if the pieces aren't in order, which is a mistake here.
 */
function changesOf(row: Row, pieces: readonly Piece[]): ChangeSpec[] | null {
  const changes: ChangeSpec[] = [];
  let at = row.from;
  let insert = "";
  for (const piece of pieces) {
    if (typeof piece === "string") {
      insert += piece;
      continue;
    }
    if (piece.from === piece.to && piece.from <= at) continue;
    if (piece.from < at || piece.to > row.to) return null;
    if (piece.from > at || insert) changes.push({ from: at, to: piece.from, insert });
    insert = "";
    at = piece.to;
  }
  if (at < row.to || insert) changes.push({ from: at, to: row.to, insert });
  return changes;
}

/**
 * The changes that give `row` the cells `items`, as rebuilt() has them,
 * with a leading pipe if the row would read as another block without one
 * (see "A row stays a row"), or with `led`.
 */
function remade(
  doc: Text,
  row: Row,
  items: readonly Item[],
  closed: boolean,
  led: boolean,
): ChangeSpec[] | null {
  let pieces = rebuilt(doc, row, items, closed, led);
  if (!led && row.lead === null && startsBlock(textOf(doc, pieces)))
    pieces = rebuilt(doc, row, items, closed, true);
  return changesOf(row, pieces);
}

/** The text of each of `items`, as a row with them is to be read. */
const textsOf = (doc: Text, items: readonly Item[]) =>
  items.map((item) =>
    typeof item === "string"
      ? item.trim()
      : item.text
        ? doc.sliceString(item.text.from, item.text.to)
        : "",
  );

/** A new row for `table`, with no text, and where its first cell is in it. */
function emptyRow(table: Table): { text: string; caret: number } {
  const header = rowOf(table, 0);
  const lead = header.lead !== null;
  const trail = header.trail !== null;
  // Without an outer pipe, the cell at that edge is the one space between
  // its pipe and what is typed there.
  const cells = Array.from({ length: table.columns }, (_, i) =>
    (i === 0 && !lead) || (i === table.columns - 1 && !trail) ? " " : EMPTY,
  );
  return {
    text: `${lead ? "|" : ""}${cells.join("|")}${trail ? "|" : ""}`,
    caret: lead ? 2 : 0,
  };
}

/**
 * A new row below `table`'s row `index`, or below the delimiter row if
 * that is the header: the change, and where its first cell is in the
 * document once it is made.
 */
function rowBelow(state: EditorState, table: Table, index: number) {
  const { text, caret } = emptyRow(table);
  const { to } = table.doc.line(table.firstLine + Math.max(index, 1));
  return {
    changes: { from: to, insert: state.lineBreak + table.prefix + text },
    // The line break is one position in the document, whatever it is in
    // the file.
    caret: to + 1 + table.prefix.length + caret,
  };
}

/**
 * A new cell of dashes for the delimiter row `row`, with the spaces around
 * it that `cell` beside it has. A cell at the row's start or end, with no
 * pipe there, has them on one side only; the new one gets them on both.
 */
function dashes(doc: Text, row: Row, cell: Cell): string {
  const { text } = cell;
  if (!text) return "---";
  let before = doc.sliceString(cell.from, text.from);
  let after = doc.sliceString(text.to, cell.to);
  if (cell.from === row.from && row.lead === null) before = after;
  if (cell.to === row.to && row.trail === null) after = before;
  return `${before}---${after}`;
}

/** What a table has to read as, once an operation has written its rows. */
interface Reading {
  rows: number;
  columns: number;
  /** Each row the operation writes again: its number, and its cells' texts. */
  cells: Map<number, string[]>;
}

/** An operation's changes, and the reading to check them by, if it has one. */
interface Made {
  changes: ChangeSpec[];
  reads?: Reading;
}

/**
 * The changes for `operation` at `place`; null if it can't be made. With
 * `led`, every row it writes again has a leading pipe.
 */
function changesFor(
  state: EditorState,
  place: TablePlace,
  operation: TableOperation,
  led: boolean,
): Made | null {
  const { table, row, column } = place;
  const { doc } = table;
  const line = (index: number) => doc.line(table.firstLine + index);
  // A new row has a pipe or a space before any text, and a deleted one
  // leaves the others as they were: no row is written again.
  switch (operation) {
    case "insertRowAbove":
      return { changes: [rowBelow(state, table, row - 1).changes] };
    case "insertRowBelow":
      return { changes: [rowBelow(state, table, row).changes] };
    case "deleteRow":
      return { changes: [{ from: line(row - 1).to, to: line(row).to }] };
    case "insertColumnLeft":
    case "insertColumnRight": {
      const at = operation === "insertColumnLeft" ? column : column + 1;
      const changes: ChangeSpec[] = [];
      const cells = new Map<number, string[]>();
      for (let i = 0; i < table.rows; i++) {
        const its = rowOf(table, i);
        const have = its.cells;
        // The delimiter row has every column, so `at` is at most its end.
        const fill =
          i === 1
            ? dashes(doc, its, have[Math.min(column, have.length - 1)])
            : EMPTY;
        const items: Item[] = [
          ...have.slice(0, at),
          ...Array.from({ length: Math.max(0, at - have.length) }, () => EMPTY),
          fill,
          ...have.slice(at),
        ];
        const made = remade(doc, its, items, false, led);
        if (!made) return null;
        changes.push(...made);
        cells.set(i, textsOf(doc, items));
      }
      return {
        changes,
        reads: { rows: table.rows, columns: table.columns + 1, cells },
      };
    }
    case "deleteColumn": {
      const changes: ChangeSpec[] = [];
      const cells = new Map<number, string[]>();
      for (let i = 0; i < table.rows; i++) {
        const its = rowOf(table, i);
        if (column >= its.cells.length) continue;
        const items = its.cells.filter((_, j) => j !== column);
        const made = remade(doc, its, items, i < 2, led);
        if (!made) return null;
        changes.push(...made);
        cells.set(i, textsOf(doc, items));
      }
      // A column past the header's last isn't one of the table's.
      const columns = column < table.columns ? table.columns - 1 : table.columns;
      return { changes, reads: { rows: table.rows, columns, cells } };
    }
    default: {
      const delimiter = rowOf(table, 1);
      const text = delimiter.cells[column]?.text;
      const align = ALIGNS[operation];
      if (!text || align === undefined) return null;
      const now = columnAlignment(table, column);
      const left = (a: TableAlignment) => a === "left" || a === "center";
      const right = (a: TableAlignment) => a === "right" || a === "center";
      const changes: ChangeSpec[] = [];
      if (left(now) && !left(align))
        changes.push({ from: text.from, to: text.from + 1 });
      if (!left(now) && left(align)) changes.push({ from: text.from, insert: ":" });
      if (right(now) && !right(align))
        changes.push({ from: text.to - 1, to: text.to });
      if (!right(now) && right(align)) changes.push({ from: text.to, insert: ":" });
      if (changes.length === 0) return { changes };
      // The cell and the row as they will be: `- | ---`, a cell of one
      // dash without its colons, is a list item.
      const cell =
        (left(align) ? ":" : "") +
        doc.sliceString(text.from, text.to).replaceAll(":", "") +
        (right(align) ? ":" : "");
      const written =
        doc.sliceString(delimiter.from, text.from) +
        cell +
        doc.sliceString(text.to, delimiter.to);
      if (delimiter.lead === null && (led || startsBlock(written)))
        changes.unshift({ from: delimiter.from, insert: LEAD });
      const texts = textsOf(doc, delimiter.cells);
      texts[column] = cell;
      return {
        changes,
        reads: {
          rows: table.rows,
          columns: table.columns,
          cells: new Map([[1, texts]]),
        },
      };
    }
  }
}

/** What makes a transaction an undo step of its own, and an edit. */
const STEP = {
  annotations: isolateHistory.of("full"),
  userEvent: "input.table",
} as const;

/**
 * A cell's text as holds() compares it: without a space or a tab at its
 * end that a backslash took in (see "A backslash at a cell's end"). The
 * parser ends a cell's text at a space only if no backslash escapes it, so
 * a space there always follows one that does.
 */
const unescaped = (text: string) => text.replace(/\\[ \t]$/, "\\");

/**
 * Whether `table` reads as `reads` once `edit` is made in `state`: still a
 * table, where it was, with those rows and columns, and with those texts
 * in the cells of each row written again, column by column. Cells with no
 * text at a row's end aren't counted: they are drawn the same, there or
 * not; nor is a space a backslash takes in at a cell's end (unescaped()).
 * The document as it would be is parsed for this, as far as the
 * table's end; what is before the table is parsed already, and isn't
 * parsed again.
 */
function holds(
  state: EditorState,
  table: Table,
  edit: TransactionSpec,
  reads: Reading,
): boolean {
  const next = state.update(edit).state;
  const now = tableAt(next, table.from);
  if (
    !now ||
    now.from !== table.from ||
    now.rows !== reads.rows ||
    now.columns !== reads.columns
  )
    return false;
  for (const [index, texts] of reads.cells) {
    const { cells } = rowOf(now, index);
    for (let i = Math.max(cells.length, texts.length) - 1; i >= 0; i--) {
      const text = cells[i]?.text;
      const has = text ? now.doc.sliceString(text.from, text.to) : "";
      if (unescaped(has) !== unescaped(texts[i] ?? "")) return false;
    }
  }
  return true;
}

/**
 * The transaction that makes `operation` at `place`, a place in `state`'s
 * document: one undo step, which changes only what the operation names
 * (see the top of this file), and leaves the selection to be moved by the
 * edit. Null if the operation doesn't apply there (tableOperations),
 * would change nothing, the document is read-only, or the table wouldn't
 * be the same table after it (see "A row stays a row").
 */
export function tableEdit(
  state: EditorState,
  place: TablePlace,
  operation: TableOperation,
): TransactionSpec | null {
  if (
    state.readOnly ||
    place.table.doc !== state.doc ||
    !tableOperations(place).includes(operation)
  )
    return null;
  // As written first; then, if the table doesn't read as it has to, with
  // a leading pipe on every row written again.
  for (const led of [false, true]) {
    const made = changesFor(state, place, operation, led);
    if (!made?.changes.length) return null;
    const edit = { changes: made.changes, ...STEP };
    if (!made.reads || holds(state, place.table, edit, made.reads)) return edit;
  }
  return null;
}

/** The table a key acts in, and the row its head is on. */
function keyPlace(state: EditorState): { table: Table; row: number; main: SelectionRange } | null {
  const { selection } = state;
  if (selection.ranges.length !== 1) return null;
  const { main } = selection;
  const table = tableAt(state, main.head);
  if (!table) return null;
  const row = rowAt(table, main.head);
  if (row < 0 || (!main.empty && rowAt(table, main.anchor) < 0)) return null;
  return { table, row, main };
}

/**
 * A move to `stop`: its text selected, or the caret in it. Where what is
 * typed there would be read in another column, the row gets its leading
 * pipe first (see "A leading pipe for an empty row"), as an undo step of
 * its own; not in a read-only document, where nothing is typed.
 */
function moveTo(state: EditorState, stop: Stop): TransactionSpec {
  if (stop.lead === undefined || state.readOnly)
    return {
      selection: EditorSelection.single(stop.from, stop.to),
      scrollIntoView: true,
      userEvent: "select",
    };
  return {
    changes: { from: stop.lead, insert: LEAD },
    // The stop is after the pipe, and has no text to select.
    selection: EditorSelection.cursor(stop.from + LEAD.length),
    scrollIntoView: true,
    ...STEP,
  };
}

/**
 * A click on a drawn table's cell (livePreview/tables.ts), in column
 * `column` of the row on `pos`'s line, `pos` being where that cell's text
 * starts as the click has it. Where text typed in that cell would be read
 * in the first column, the transaction that gives the row its leading
 * pipe and puts the caret in the cell, as Tab does (see "A leading pipe
 * for an empty row"): an undo step of its own. Null anywhere else, and in
 * a read-only document, where the click just puts the caret.
 */
export function tableClickLead(
  state: EditorState,
  pos: number,
  column: number,
): TransactionSpec | null {
  if (state.readOnly || column < 1) return null;
  const table = tableAt(state, pos);
  const row = table ? rowAt(table, pos) : -1;
  if (!table || row < 0) return null;
  const stop = stopsOf(table, row)[column];
  return stop?.lead === undefined ? null : moveTo(state, stop);
}

/** A new row below `table`'s row `index`, with the caret in its first cell. */
function addRow(state: EditorState, table: Table, index: number): TransactionSpec {
  const { changes, caret } = rowBelow(state, table, index);
  return {
    changes,
    selection: EditorSelection.cursor(caret),
    scrollIntoView: true,
    ...STEP,
  };
}

/** Tab in a table's markdown: to the next cell, or a new row. */
export const tableNextCell: StateCommand = ({ state, dispatch }) => {
  const place = keyPlace(state);
  if (!place) return false;
  const { table, row, main } = place;
  const { stops, before, inside } = among(table, row, main.head);
  let next: Stop | undefined = stops[inside ? before + 1 : before];
  for (let i = row + 1; !next && i < table.rows; i++) next = stopsOf(table, i)[0];
  if (next) dispatch(state.update(moveTo(state, next)));
  else if (!state.readOnly)
    dispatch(state.update(addRow(state, table, table.rows - 1)));
  return true;
};

/** Shift+Tab in a table's markdown: to the cell before, if there is one. */
export const tablePreviousCell: StateCommand = ({ state, dispatch }) => {
  const place = keyPlace(state);
  if (!place) return false;
  const { table, row, main } = place;
  const { stops, before } = among(table, row, main.head);
  let previous: Stop | undefined = stops[before - 1];
  for (let i = row - 1; !previous && i >= 0; i--) previous = stopsOf(table, i).pop();
  if (previous) dispatch(state.update(moveTo(state, previous)));
  return true;
};

/**
 * Enter in a table's markdown: a new row, at a row's end; out of the
 * table, on its last row if that has no text. Declined anywhere else.
 */
export const tableEnter: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const place = keyPlace(state);
  if (!place?.main.empty) return false;
  const { table, row, main } = place;
  const { doc } = table;
  const line = doc.lineAt(main.head);
  if (
    row >= 2 &&
    row === table.rows - 1 &&
    rowOf(table, row).cells.every((cell) => !cell.text)
  ) {
    const blank = table.prefix.trimEnd();
    dispatch(
      state.update({
        changes: {
          from: line.from,
          to: line.to,
          insert: blank + state.lineBreak + table.prefix,
        },
        selection: EditorSelection.cursor(
          line.from + blank.length + 1 + table.prefix.length,
        ),
        scrollIntoView: true,
        ...STEP,
      }),
    );
    return true;
  }
  if (doc.sliceString(main.head, line.to).trim() !== "") return false;
  dispatch(state.update(addRow(state, table, row)));
  return true;
};
