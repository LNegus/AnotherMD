// The formatting commands that act on whole lines:
// headings, the three kinds of list, quote, and the fence Code puts around
// a selection that spans lines. format.ts has the commands' rules in full,
// the inline formats are formatInline.ts's, and this file says how a line
// is read.
//
// A line's markers. A block format acts on every line the selection
// touches, and what a line has already is where its markers are:
//
//     > > ⎵⎵ 1. [ ] ## text
//     └─┬─┘└┬┘└┬┘└─┬┘└┬┘
//     quotes │ list │ heading
//       indent    task box
//
// - the quote markers: each `>`, after up to three spaces, with the one
//   space after it;
// - the indentation after them;
// - a list marker (`-`, `+`, `*`, or up to nine digits and `.` or `)`)
//   with a space or the line's end after it;
// - after a list marker, a task's box (`[ ]`, `[x]` or `[X]`), likewise;
// - an ATX heading's `#`s, one to six, likewise: where a list marker ends,
//   or where the indentation does. On a task's line that is before its
//   box, since GFM has no heading after one.
// Each is a marker only where the syntax tree reads one there (a
// QuoteMark, a ListMark, a TaskMarker, an ATX heading's HeaderMark), or
// where a press of these commands wrote it and nothing has changed it
// since (formatMemory.ts). Text that only looks like one is text: `1999. `
// on a paragraph's second line, `2. ` after a quote's paragraph, `# ` in an
// indented code block. So a press never takes the user's own text for a
// marker to replace or take off, and the next press still finds what this
// one wrote where the tree doesn't read it (`- ` under a paragraph is a
// setext heading's underline; `# ` on a line four spaces in, once the
// line above is a heading, is code).
//
// The tree also says where the text isn't Markdown's: a line inside a
// fenced or an indented code block, an HTML block or a table, which these
// commands leave alone (but for a line of indented code a press made so,
// by writing a marker on the paragraph's line above it); that it is a
// thematic break; and that it belongs to a setext heading, whose `===` or
// `---` is on the line below. So the tree has to reach the lines, as for
// the inline formats (format.ts, "The parse").
import type { syntaxTree } from "@codemirror/language";
import {
  type ChangeDesc,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
  type Text,
} from "@codemirror/state";

import { type Written, type WrittenKind, writtenAt } from "./formatMemory.ts";

export type Tree = ReturnType<typeof syntaxTree>;
export type SyntaxNode = Tree["topNode"];

/** One change to the document: `insert` in place of `from` to `to`. */
export interface Change {
  from: number;
  to: number;
  insert: string;
}

/**
 * A mark an edit writes, for the commands to remember (formatMemory.ts):
 * the change that puts it in, and for a pair the change that puts in the
 * closing mark; or, where one change puts in both, as an empty pair's
 * does, how many of its characters are the opening mark.
 */
export interface WrittenMark {
  kind: WrittenKind;
  open: Change;
  close?: Change | number;
  /**
   * For a pair, the changes that put a backslash before each of the
   * user's own marks it would pair with, or join into a fence; for an
   * empty pair, those for a fence (formatInline.ts, "Escapes").
   */
  escapes?: Change[];
}

/** What a command does: its changes, and the selection after them. */
export interface Edit {
  changes: Change[];
  /** The marks its changes write. */
  writes: WrittenMark[];
  /**
   * Whether nothing the selection touches had the format: the edit puts
   * it on where there was none of it, and none of another that it
   * replaces. The same action again then takes off what this one put on
   * (formatCheck.ts).
   */
  fresh: boolean;
  /** The selection afterwards; `map` maps a position through the changes. */
  selection(map: ChangeDesc): EditorSelection;
}

/** A selection of `ranges`, with the range that was the main one as main. */
export function selectionOf(
  state: EditorState,
  ranges: readonly SelectionRange[],
): EditorSelection {
  return EditorSelection.create(ranges, state.selection.mainIndex);
}

/**
 * `range` after an edit that put markers in or took them out: the same
 * text, with what was put in at either end left outside it.
 */
export function mapped(range: SelectionRange, map: ChangeDesc): SelectionRange {
  if (range.empty) return EditorSelection.cursor(map.mapPos(range.head, 1));
  const from = map.mapPos(range.from, 1);
  const to = Math.max(from, map.mapPos(range.to, -1));
  return range.anchor === range.from
    ? EditorSelection.range(from, to)
    : EditorSelection.range(to, from);
}

/** The first and last lines `range` touches, by number. */
export function touched(doc: Text, range: SelectionRange): [number, number] {
  const first = doc.lineAt(range.from).number;
  const last = doc.lineAt(range.to);
  // A selection that ends at a line's start has nothing of that line.
  return [
    first,
    !range.empty && range.to === last.from && last.number > first
      ? last.number - 1
      : last.number,
  ];
}

/** What the syntax tree says of a line. See "A line's markers". */
interface LineBlock {
  /** The fenced code block it is in. */
  fenced: SyntaxNode | null;
  /** The table it is a row of. */
  table: SyntaxNode | null;
  /** In an indented code block, or an HTML block. */
  other: boolean;
  /** In an indented code block. */
  indented: boolean;
  /** The thematic break it is. */
  rule: SyntaxNode | null;
  /** The setext heading it is a line of. */
  setext: SyntaxNode | null;
}

const CONTAINERS: ReadonlySet<string> = new Set([
  "Document",
  "Blockquote",
  "BulletList",
  "OrderedList",
  "ListItem",
]);

const OTHER: ReadonlySet<string> = new Set([
  "CodeBlock",
  "HTMLBlock",
  "CommentBlock",
  "ProcessingInstructionBlock",
]);

function lineBlock(tree: Tree, line: Line): LineBlock {
  const found: LineBlock = {
    fenced: null,
    table: null,
    other: false,
    indented: false,
    rule: null,
    setext: null,
  };
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      const { name } = node;
      if (CONTAINERS.has(name)) return true;
      if (name === "FencedCode") found.fenced = node.node;
      else if (name === "Table") found.table = node.node;
      else if (OTHER.has(name)) {
        found.other = true;
        if (name === "CodeBlock") found.indented = true;
      }
      else if (name === "HorizontalRule") found.rule = node.node;
      else if (name === "SetextHeading1" || name === "SetextHeading2")
        found.setext = node.node;
      return false;
    },
  });
  return found;
}

/**
 * Whether a block format leaves the line alone: code, fenced or indented,
 * an HTML block or a table. But for a line of indented code with a marker
 * a press wrote on it: whether a line is indented code depends on the
 * lines above it (a line four spaces in is the paragraph's above it, and
 * code once that paragraph is a heading), so the press that made it code
 * can still be taken back.
 */
const left = (a: Pick<Anatomy, "block" | "written">) =>
  a.block.fenced !== null ||
  a.block.table !== null ||
  (a.block.other && !(a.block.indented && a.written));

/** One quote marker, after up to three spaces. */
const QUOTE = /^[ \t]{0,3}>/;
const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const TASK_BOX = /^\[[ xX]\](?=[ \t]|$)/;
const HASHES = /^#{1,6}(?=[ \t]|$)/;
const SPACES = /^[ \t]*/;
/** A heading's closing `#`s, with the spaces before them. */
const CLOSING = /(?:^|[ \t]+)#+(?=[ \t]*$)/;

/** A stretch of a line, by its positions in the document. */
interface Span {
  from: number;
  to: number;
}

/** A line's markers. See "A line's markers". */
interface Anatomy {
  line: Line;
  block: LineBlock;
  /** Its first quote marker, the `>` itself. */
  quote: Span | null;
  /** Whether it starts with a quote marker. */
  quoted: boolean;
  /** Nothing but spaces after its quote markers. */
  blank: boolean;
  /** Where the indentation after the quote markers ends. */
  indentEnd: number;
  marker: (Span & { ordered: boolean }) | null;
  /** Where a heading's `#`s are, or go: after the list marker's spaces. */
  markerEnd: number;
  task: Span | null;
  heading: (Span & { level: number }) | null;
  /** Where the text after the heading's `#`s and their spaces starts. */
  headingEnd: number;
  /** Whether a press wrote a marker on it that is there still. */
  written: boolean;
  /** Whether a press wrote its heading's `#`s. */
  hashesWritten: boolean;
}

/**
 * Whether the syntax tree has a node `name` starting at `pos`: for
 * HeaderMark, an ATX heading's.
 */
function markAt(tree: Tree, pos: number, name: string): boolean {
  const node = tree.resolveInner(pos, 1);
  if (node.from !== pos || node.name !== name) return false;
  return name !== "HeaderMark" || (node.parent?.name.startsWith("ATXHeading") ?? false);
}

const BLOCK_MARKS: readonly WrittenKind[] = ["heading", "list", "quote"];

function anatomy(tree: Tree, line: Line, memory: readonly Written[]): Anatomy {
  const { text, from } = line;
  const block = lineBlock(tree, line);
  // A marker the tree reads, or one a press wrote.
  const marks = (pos: number, name: string, kind: WrittenKind) =>
    markAt(tree, pos, name) || writtenAt(memory, kind, pos);
  const written = memory.some(
    (mark) =>
      BLOCK_MARKS.includes(mark.kind) && mark.from >= from && mark.from <= line.to,
  );
  let at = 0;
  let quote: Span | null = null;
  for (let found = QUOTE.exec(text); found; found = QUOTE.exec(text.slice(at))) {
    const gt = at + found[0].length - 1;
    if (!marks(from + gt, "QuoteMark", "quote")) break;
    quote ??= { from: from + gt, to: from + gt + 1 };
    at = gt + 1;
    if (text[at] === " ") at += 1;
  }
  const quoted = quote !== null;
  const blank = /^[ \t]*$/.test(text.slice(at));
  const spaces = (pos: number) => SPACES.exec(text.slice(pos))?.[0].length ?? 0;
  at += spaces(at);
  const indentEnd = from + at;
  let marker: Anatomy["marker"] = null;
  let task: Span | null = null;
  const rest = text.slice(at);
  const listed = LIST_MARKER.exec(rest);
  const found = listed && marks(from + at, "ListMark", "list") ? listed : null;
  // `- ` under a paragraph is the paragraph's setext underline to
  // Markdown. Where Bullet list wrote it, on an empty line there, it is
  // the list marker the next press takes off.
  if (found && isUnderline(block, line)) block.setext = null;
  if (found) {
    marker = {
      from: from + at,
      to: from + at + found[0].length,
      ordered: /\d/.test(found[0]),
    };
    at += found[0].length;
    at += spaces(at);
    const box = TASK_BOX.exec(text.slice(at));
    if (box && marks(from + at, "TaskMarker", "list"))
      task = { from: from + at, to: from + at + box[0].length };
  }
  const markerEnd = from + at;
  const hashes = HASHES.exec(text.slice(at));
  let heading: Anatomy["heading"] = null;
  let headingEnd = markerEnd;
  const hashesWritten = hashes !== null && writtenAt(memory, "heading", markerEnd);
  if (hashes && marks(markerEnd, "HeaderMark", "heading")) {
    const to = at + hashes[0].length;
    heading = { from: markerEnd, to: from + to, level: hashes[0].length };
    headingEnd = from + to + spaces(to);
  }
  return {
    line,
    block,
    quote,
    quoted,
    blank,
    indentEnd,
    marker,
    markerEnd,
    task,
    heading,
    headingEnd,
    written,
    hashesWritten,
  };
}

/** Whether `line` is its setext heading's underline. */
function isUnderline(block: LineBlock, line: Line): boolean {
  const mark = block.setext?.lastChild;
  return (
    !!mark &&
    mark.name === "HeaderMark" &&
    mark.from >= line.from &&
    mark.from <= line.to
  );
}

/** The kind of list item a line is, by its markers. */
export type ListKind = "bullet" | "numbered" | "task";

function listKind(a: Anatomy): ListKind | null {
  if (!a.marker) return null;
  if (a.task) return "task";
  return a.marker.ordered ? "numbered" : "bullet";
}

/** The level of the heading a line is, or is a line of; 0 for none. */
function headingLevel(a: Anatomy): number {
  if (a.block.setext) return a.block.setext.name === "SetextHeading1" ? 1 : 2;
  return a.heading?.level ?? 0;
}

/**
 * The lines the block formats act on: the lines the selection touches that
 * aren't blank, in order, each once; or, where a range touches only blank
 * lines, the line its head is on. Never a line of code, of an HTML block
 * or of a table (`left`).
 */
function targets(state: EditorState, tree: Tree, memory: readonly Written[]): Anatomy[] {
  const { doc } = state;
  const lines = new Map<number, Anatomy>();
  for (const range of state.selection.ranges) {
    const [first, last] = touched(doc, range);
    let any = false;
    for (let number = first; number <= last; number += 1) {
      const known = lines.get(number);
      const a = known ?? anatomy(tree, doc.line(number), memory);
      if (a.blank) continue;
      any = true;
      if (!known && !left(a)) lines.set(number, a);
    }
    if (any) continue;
    const head = doc.lineAt(range.head);
    const a = anatomy(tree, head, memory);
    if (!left(a) && !joins(doc, tree, head)) lines.set(head.number, a);
  }
  return [...lines.values()].sort((a, b) => a.line.number - b.line.number);
}

/**
 * Whether anything put on `line`, a blank line, would be a line of the
 * block above it: a table's next row, or more of an HTML block, both of
 * which go on until a blank line. A marker there would be no marker, and
 * the next press couldn't take it off.
 */
export function joins(doc: Text, tree: Tree, line: Line): boolean {
  if (line.number === 1) return false;
  const above = lineBlock(tree, doc.line(line.number - 1));
  return above.table !== null || (above.other && !above.indented);
}

/** The selection as the edit leaves it: on the same text. */
const keep = (state: EditorState) => (map: ChangeDesc) =>
  selectionOf(
    state,
    state.selection.ranges.map((range) => mapped(range, map)),
  );

/**
 * An edit of `changes`, whose insertions are markers of `kind` for the
 * commands to remember (formatMemory.ts). Not a marker put in place of
 * another, another level's `#`s or another list's marker: what was there
 * was the user's, or the tree's.
 */
function edit(
  state: EditorState,
  changes: Change[],
  fresh: boolean,
  kind: WrittenKind,
): Edit | null {
  if (changes.length === 0) return null;
  const writes = changes
    .filter((change) => change.insert.length > 0 && change.from === change.to)
    .map((open) => ({ kind, open }));
  return { changes, writes, fresh, selection: keep(state) };
}

/** The line break and line that end at `line`'s end: the whole of `line`. */
function wholeLine(doc: Text, line: Line): Change {
  // With the break before it, so that the line above keeps its own; or
  // with the one after it, on the first line.
  if (line.number > 1) return { from: line.from - 1, to: line.to, insert: "" };
  return {
    from: line.from,
    to: Math.min(line.to + 1, doc.length),
    insert: "",
  };
}

/**
 * Make each of the selection's lines a heading of `level`, or normal text
 * with 0; and normal text too if each is a heading of `level` already.
 */
export function headingEdit(
  state: EditorState,
  tree: Tree,
  level: number,
  memory: readonly Written[],
): Edit | null {
  const { doc } = state;
  // A setext heading is one heading, whichever of its lines is touched.
  const seen = new Set<number>();
  const lines = targets(state, tree, memory).filter((a) => {
    const { setext } = a.block;
    if (!setext) return true;
    if (seen.has(setext.from)) return false;
    seen.add(setext.from);
    return true;
  });
  if (lines.length === 0) return null;
  const off = level === 0 || lines.every((a) => headingLevel(a) === level);
  const hashes = "#".repeat(level);
  const changes: Change[] = [];
  for (const a of lines) {
    const { setext } = a.block;
    if (setext) {
      // Its underline goes, and its first line takes the `#`s.
      const mark = setext.lastChild;
      if (mark?.name === "HeaderMark")
        changes.push(wholeLine(doc, doc.lineAt(mark.from)));
      if (!off) {
        const first = anatomy(tree, doc.lineAt(setext.from), memory);
        changes.push(insertHashes(first, hashes));
      }
    } else if (a.heading) {
      if (off) {
        changes.push({ from: a.heading.from, to: a.headingEnd, insert: "" });
        const rest = doc.sliceString(a.headingEnd, a.line.to);
        const closing = CLOSING.exec(rest);
        // Only `#`s the tree reads as the heading's closing ones, and not
        // where a press wrote the opening ones: then they were the line's
        // text before it was a heading.
        if (
          closing &&
          !a.hashesWritten &&
          markAt(tree, a.headingEnd + closing.index + closing[0].indexOf("#"), "HeaderMark")
        )
          changes.push({
            from: a.headingEnd + closing.index,
            to: a.headingEnd + closing.index + closing[0].length,
            insert: "",
          });
      } else if (a.heading.level !== level) {
        changes.push({ from: a.heading.from, to: a.heading.to, insert: hashes });
      }
    } else if (!off) {
      changes.push(insertHashes(a, hashes));
    }
  }
  return edit(
    state,
    changes,
    !off && lines.every((a) => headingLevel(a) === 0),
    "heading",
  );
}

/** `hashes` and a space where `a`'s heading marker goes. */
function insertHashes(a: Anatomy, hashes: string): Change {
  // A list marker with nothing after it has no space yet.
  const bare = a.marker !== null && a.markerEnd === a.marker.to;
  return {
    from: a.markerEnd,
    to: a.markerEnd,
    insert: `${bare ? " " : ""}${hashes} `,
  };
}

/** How far apart two target lines can be and still be looked between. */
const GAP = 50;

/**
 * Make each of the selection's lines an item of a list of `kind`, or take
 * its marker off if each is one already.
 */
export function listEdit(
  state: EditorState,
  tree: Tree,
  kind: ListKind,
  memory: readonly Written[],
): Edit | null {
  const { doc } = state;
  // Not a setext heading's underline: it is no line of text. By its
  // text, too, since it is one only while the line above is no list item,
  // which this may be about to make it. Nor, for a bullet, a thematic
  // break of `-`s, which `- ` before it only makes longer.
  const lines = targets(state, tree, memory).filter(
    (a) =>
      !isUnderline(a.block, a.line) &&
      !/^(?:=+|-{2,})[ \t]*$/.test(doc.sliceString(a.indentEnd, a.line.to)) &&
      !(
        kind === "bullet" &&
        a.block.rule?.from === a.indentEnd &&
        doc.sliceString(a.indentEnd, a.indentEnd + 1) === "-"
      ),
  );
  if (lines.length === 0) return null;
  const changes: Change[] = [];
  const oneSpace = (pos: number) =>
    /^[ \t]$/.test(doc.sliceString(pos, pos + 1)) ? pos + 1 : pos;
  if (lines.every((a) => listKind(a) === kind)) {
    for (const a of lines) {
      const end = a.task ? a.task.to : (a.marker as Span).to;
      changes.push({ from: (a.marker as Span).from, to: oneSpace(end), insert: "" });
    }
    return edit(state, changes, false, "list");
  }
  // Numbers run from 1 at each depth of indentation, and start again
  // after a line of text that isn't one of these.
  let counters: { indent: number; count: number }[] = [];
  let before: Anatomy | null = null;
  const number = (a: Anatomy) => {
    if (before && interrupted(doc, before.line.number, a.line.number))
      counters = [];
    before = a;
    const indent = (a.marker?.from ?? a.indentEnd) - a.line.from;
    while (counters.length > 0 && counters[counters.length - 1].indent > indent)
      counters.pop();
    const top = counters.at(-1);
    if (top?.indent === indent) return (top.count += 1);
    counters.push({ indent, count: 1 });
    return 1;
  };
  for (const a of lines) {
    const n = kind === "numbered" ? number(a) : 0;
    const { marker, task } = a;
    // One of the kind already keeps its marker; a number is put in order.
    if (listKind(a) === kind && kind !== "numbered") continue;
    if (!marker) {
      const text = kind === "bullet" ? "- " : kind === "task" ? "- [ ] " : `${n}. `;
      changes.push({ from: a.indentEnd, to: a.indentEnd, insert: text });
      continue;
    }
    // The marker itself: a bullet's or a task's `-`, or a number.
    const had = doc.sliceString(marker.from, marker.to);
    const wanted =
      kind === "numbered"
        ? `${n}${marker.ordered ? had.slice(-1) : "."}`
        : marker.ordered
          ? "-"
          : had;
    if (wanted !== had)
      changes.push({ from: marker.from, to: marker.to, insert: wanted });
    // The task's box.
    if (kind === "task" && !task) {
      const bare = a.markerEnd === marker.to;
      changes.push({
        from: a.markerEnd,
        to: a.markerEnd,
        insert: bare ? " [ ] " : "[ ] ",
      });
    } else if (kind !== "task" && task) {
      changes.push({ from: task.from, to: oneSpace(task.to), insert: "" });
    }
  }
  return edit(state, changes, lines.every((a) => !a.marker), "list");
}

/** Whether a line of text lies between lines `from` and `to`. */
function interrupted(doc: Text, from: number, to: number): boolean {
  if (to - from > GAP) return true;
  for (let number = from + 1; number < to; number += 1)
    if (!/^[ \t>]*$/.test(doc.line(number).text)) return true;
  return false;
}

/** A line Quote acts on, and whether the selection touches it itself. */
interface QuoteLine {
  a: Anatomy;
  /** False for the rest of a setext heading the selection is on a line of. */
  own: boolean;
}

/** The lines Quote acts on, for each range: see quoteEdit. */
function quoteLines(
  state: EditorState,
  tree: Tree,
  memory: readonly Written[],
): QuoteLine[] {
  const { doc } = state;
  const lines = new Map<number, QuoteLine>();
  for (const range of state.selection.ranges) {
    let [first, last] = touched(doc, range);
    const read = (number: number) => anatomy(tree, doc.line(number), memory);
    // Not the blank lines at either end.
    while (first < last && read(first).blank) first += 1;
    while (last > first && read(last).blank) last -= 1;
    if (read(first).blank) first = last = doc.lineAt(range.head).number;
    // The whole of a setext heading, its underline too.
    const [ownFirst, ownLast] = [first, last];
    const above = read(first).block.setext;
    if (above) first = Math.min(first, doc.lineAt(above.from).number);
    const below = read(last).block.setext;
    if (below) last = Math.max(last, doc.lineAt(below.to).number);
    for (let number = first; number <= last; number += 1) {
      const own = number >= ownFirst && number <= ownLast;
      const known = lines.get(number);
      if (known) {
        known.own ||= own;
        continue;
      }
      const a = read(number);
      // A line of code that is in a quote is a line of the quote; one
      // that only starts with `>` is code.
      if (left(a)) {
        if (!a.quoted) continue;
      } else if (
        a.blank &&
        !a.quoted &&
        joins(doc, tree, a.line) &&
        !lines.has(number - 1)
      ) {
        // A `>` here would be more of the table or HTML block above.
        continue;
      }
      lines.set(number, { a, own });
    }
  }
  return [...lines.values()].sort((x, y) => x.a.line.number - y.a.line.number);
}

/**
 * Quote each of the selection's lines, the blank lines between them too,
 * so that they are one quote; or take one level of `>` off, if each line
 * with text is quoted already. The lines the selection touches decide
 * which; the rest of a setext heading it is on a line of follows.
 */
export function quoteEdit(
  state: EditorState,
  tree: Tree,
  memory: readonly Written[],
): Edit | null {
  const all = quoteLines(state, tree, memory);
  const lines = all.map(({ a }) => a);
  if (lines.length === 0) return null;
  const own = all.filter((line) => line.own).map(({ a }) => a);
  const withText = own.filter((a) => !a.blank);
  // Inside code, as in a quote's fenced code block, Quote does nothing,
  // as the other block formats don't.
  if (withText.length > 0 && withText.every((a) => left(a))) return null;
  const off = (withText.length > 0 ? withText : own).every((a) => a.quoted);
  const changes: Change[] = [];
  for (const a of lines) {
    const { text, from } = a.line;
    if (off) {
      if (!a.quote) continue;
      const { from: at } = a.quote;
      changes.push({
        from: at,
        to: at + (state.doc.sliceString(at + 1, at + 2) === " " ? 2 : 1),
        insert: "",
      });
    } else if (!a.quoted) {
      // An empty line between quoted lines gets no space to trail.
      const bare = text.length === 0 && lines.length > 1;
      changes.push({ from, to: from, insert: bare ? ">" : "> " });
    }
  }
  return edit(state, changes, !off && lines.every((a) => !a.quoted), "quote");
}

/** What a line of the selection is, for Editor.formats(). */
export interface LineFormats {
  heading: number;
  list: ListKind | null;
  quote: boolean;
  /**
   * The block it is in, if that is one whose lines aren't Markdown's: a
   * fenced or an indented code block, an HTML block, or a table.
   */
  block: "fenced" | "indented" | "html" | "table" | null;
}

/** The markers of the line `pos` is on. */
export function lineFormats(
  state: EditorState,
  tree: Tree,
  pos: number,
  memory: readonly Written[],
): LineFormats {
  const a = anatomy(tree, state.doc.lineAt(pos), memory);
  const { block } = a;
  const code = left(a);
  return {
    heading: code ? 0 : headingLevel(a),
    list: code ? null : listKind(a),
    quote: !code && a.quoted,
    // A line a press made indented code (`left`) is still the press's.
    block: !code
      ? null
      : block.fenced
      ? "fenced"
      : block.indented
        ? "indented"
        : block.other
          ? "html"
          : block.table
            ? "table"
            : null,
  };
}

// The fence, for Code on a selection that spans lines (formatInline.ts).

/** The start of a line that can be a fence's too: `>`s and indentation. */
const PREFIX = /^(?:[ \t]*>[ ]?)*[ \t]*/;

/** A range's lines, for Code. */
export interface FenceLines {
  /** The first and last line, by number. */
  first: number;
  last: number;
  /**
   * The changes that take their fences off: the fence lines a press wrote
   * just above and below them (formatMemory.ts), or the fenced code
   * blocks the lines are in, if every line with text is in one. Null if
   * they aren't fenced.
   */
  fenced: Change[] | null;
  /** In an indented code block or an HTML block, where Code does nothing. */
  other: boolean;
}

/**
 * The lines `range` touches, for Code: whether they are fenced, and how
 * to take the fences off.
 */
export function fenceLines(
  state: EditorState,
  tree: Tree,
  range: SelectionRange,
  memory: readonly Written[],
): FenceLines {
  const { doc } = state;
  let [first, last] = touched(doc, range);
  // The fence a press put around these lines, whatever the tree makes of
  // it now.
  const start = doc.line(first).from;
  const end = doc.line(last).to;
  const pair = memory.find(
    (mark) => mark.kind === "fence" && mark.to === start && mark.close?.from === end,
  );
  if (pair?.close)
    return {
      first,
      last,
      fenced: [
        { from: pair.from, to: pair.to, insert: "" },
        { from: pair.close.from, to: pair.close.to, insert: "" },
      ],
      other: false,
    };
  const nodes = new Map<number, SyntaxNode>();
  let all = true;
  let other = true;
  let any = false;
  for (let number = first; number <= last; number += 1) {
    const line = doc.line(number);
    const block = lineBlock(tree, line);
    if (block.fenced) nodes.set(block.fenced.from, block.fenced);
    if (/^[ \t]*$/.test(line.text) && first !== last) continue;
    any = true;
    if (!block.fenced) all = false;
    if (!block.other) other = false;
  }
  if (any && all && nodes.size > 0) {
    const changes: Change[] = [];
    for (const node of nodes.values()) changes.push(...unfenced(doc, node));
    return { first, last, fenced: changes, other: false };
  }
  // A fenced block or a table the lines reach into is fenced whole.
  for (const number of [first, last]) {
    const block = lineBlock(tree, doc.line(number));
    const node = block.fenced ?? block.table;
    if (!node) continue;
    first = Math.min(first, doc.lineAt(node.from).number);
    last = Math.max(last, doc.lineAt(node.to).number);
  }
  return { first, last, fenced: null, other: any && other };
}

/** `line` and the line break after it. */
function wholeLineAfter(doc: Text, line: Line): Change {
  return line.number < doc.lines
    ? { from: line.from, to: line.to + 1, insert: "" }
    : wholeLine(doc, line);
}

/** The changes that take a fenced code block's fences off. */
function unfenced(doc: Text, node: SyntaxNode): Change[] {
  const marks = node.getChildren("CodeMark");
  const open = marks[0];
  if (!open) return [];
  const changes: Change[] = [];
  const first = doc.lineAt(open.from);
  // The line, unless something of a list's is on it before the fence.
  if (/^(?:[ \t]*>[ ]?)*[ \t]*$/.test(doc.sliceString(first.from, open.from)))
    changes.push(wholeLineAfter(doc, first));
  else changes.push({ from: open.from, to: first.to, insert: "" });
  const close = marks.length > 1 ? marks[marks.length - 1] : null;
  if (close) {
    const last = doc.lineAt(close.from);
    if (last.number > first.number) {
      // Not the same line break twice, around a block with no lines.
      const whole = wholeLine(doc, last);
      const before = changes[0];
      changes.push(
        whole.from < before.to ? { ...whole, from: last.from } : whole,
      );
    }
  }
  return changes;
}

/** The changes that put a fence around lines `first` to `last`. */
export function fence(doc: Text, first: number, last: number): Change[] {
  let prefix: string | null = null;
  let run = 2;
  // The fewest `>`s any line starts with: a line with fewer ends the
  // quote the others are in, and a fence in that quote with it.
  let quotes = Infinity;
  for (let number = first; number <= last; number += 1) {
    const { text } = doc.line(number);
    for (const ticks of text.match(/`+/g) ?? [])
      run = Math.max(run, ticks.length);
    const start = PREFIX.exec(text)?.[0] ?? "";
    quotes = Math.min(quotes, start.split(">").length - 1);
    // A blank line says nothing of how far in the others start.
    if (start.length === text.length) continue;
    if (prefix === null) prefix = start;
    else {
      let same = 0;
      while (same < prefix.length && prefix[same] === start[same]) same += 1;
      prefix = prefix.slice(0, same);
    }
  }
  prefix ??= "";
  // No more of it than the `>`s every line has, and the space after them.
  let kept = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== ">") continue;
    if (kept === quotes) {
      prefix = prefix.slice(0, i);
      break;
    }
    kept += 1;
  }
  const line = `${prefix}${"`".repeat(run + 1)}`;
  const from = doc.line(first).from;
  const to = doc.line(last).to;
  return [
    { from, to: from, insert: `${line}\n` },
    { from: to, to, insert: `\n${line}` },
  ];
}
