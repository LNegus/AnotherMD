// Reference links and their definitions, for live preview's links
// (inline.ts), and reference images' sources (images.ts).
//
// `[text][label]`, `[label][]` and `[label]` are links only if the document
// defines the label, with a link reference definition (`[label]: url
// "title"`) anywhere in it. Labels match case-insensitively, with runs of
// spaces, tabs and line breaks counted as one space, and leading and
// trailing ones ignored (CommonMark 0.31.2, sections 4.7 and 6.3). Otherwise
// the brackets and label are plain text. @lezer/markdown doesn't match
// references to definitions: it makes every `[text]`, `[text][]` and
// `[text][label]` a Link node, defined or not. So live preview asks this
// module whether a label is defined (inline.ts decides which brackets go
// together, given the answers).
//
// The syntax tree decides what is a definition: a LinkReference node, whose
// LinkLabel holds the label. That rules out definition-shaped lines in code
// blocks and HTML blocks, lines that continue a paragraph, and labels with
// no destination after them. Where the tree hasn't reached, nothing counts
// as a definition: a reference whose only definition is past the end of the
// tree stays as typed until the parser gets there, and then becomes a link.
// In a document longer than CodeMirror parses by itself (codemirror.ts,
// "What `rendered()` waits for"), that may be never, unless the user
// scrolls there; and after an edit, CodeMirror reparses for 20 ms at most
// and cuts its tree where it got to (LanguageState.apply), so definitions
// past that point stop counting until the parser is back. Parsing to the
// end instead would make CodeMirror reparse to the end, incrementally,
// after every later keystroke (once the tree covers the whole document,
// LanguageState.apply parses to its end).
//
// Walking the tree, or the text, of the whole document on every keystroke
// to find the definitions is out (no whole-document pass per
// keystroke). So there is an index, which live preview builds the first
// time its drawn lines hold a reference, and then keeps up to date:
// - Its entries are the lines that look like a definition: after any
//   indentation, blockquote `>`s and list markers, `[`, up to 999
//   characters with no unescaped bracket and something other than
//   whitespace in them, then `]:`. Every definition @lezer/markdown finds
//   starts on such a line. Building it is one pass over the text, and one
//   over the tree's blocks (definitionsIn).
// - Each entry holds the label the tree defines there, if any, with that
//   definition's destination and title as written. The index counts the
//   entries defining each label, so asking whether a label is defined is
//   one lookup, whatever the answer (counting them each time, a label
//   with 350,000 definition-shaped lines in a code block cost a pass over
//   all of them per edit).
// - A reference image needs its label's definition: the first in the
//   document, as CommonMark has it, when there is more than one
//   (definition()). The index finds it by going through its entries in
//   order, up to the first that defines the label, and keeps it until an
//   entry defining that label is added or dropped; edits elsewhere, and
//   lookups of other labels, leave it. So the walk is once per label, and
//   again only after a definition of that label is edited.
// - An edit changes what the tree makes of a line only where the parser
//   built the tree anew. @lezer/markdown reuses every block it can from the
//   old tree, as the same objects, shifted (TreeFragment; it reuses whole
//   list items and the paragraphs of a blockquote too, but never a list or
//   an indented code block as the last block before a change or the tree's
//   end). So after each edit or new tree, the index reads again the lines
//   the edit touched (and up to 1,001 characters before them, for a label
//   that runs into the edit), finds the blocks built anew by walking the
//   new tree from each change, and from each tree's end, until a block it
//   reused (rebuilt()), and checks again the entries inside those blocks
//   only. That is in proportion to what the parser itself just did. Checked
//   in Node, on @codemirror/language 6.13.1 with @lezer/markdown 1.8.1: an
//   edit at the start of a 155 KB document rebuilt the edited paragraph and
//   the last block (a list), and reused the other 6,001; an edit in the
//   first item of a 3,000-item list rebuilt that item and the last.

// A label is read from the tree's LinkLabel, with the blockquote markers on
// its later lines (QuoteMark nodes) read as spaces, as @lezer/markdown and
// CommonMark do: `> [foo\n> bar]: /u` defines `foo bar`. A reference's
// label is read the same way (labelAt).
import {
  type ChangeDesc,
  type ChangeSet,
  type Range,
  RangeSet,
  RangeValue,
  type Text,
} from "@codemirror/state";

import type { SyntaxNode, Tree } from "./index.ts";

/** CommonMark's longest link label, in characters between the brackets. */
export const MAX_LABEL = 999;

const isBlank = (ch: number) => ch === 32 || ch === 9;
const isSpace = (ch: number) => isBlank(ch) || ch === 10 || ch === 13;

/**
 * A label as CommonMark matches it: trimmed, inner whitespace as one space,
 * and case-folded the way commonmark.js does it (lower case, then upper
 * case). Empty if it is all whitespace, which no label may be.
 */
export function normalizeLabel(raw: string): string {
  return raw
    .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
    .replace(/[ \t\r\n]+/g, " ")
    .toLowerCase()
    .toUpperCase();
}

/**
 * `text`, which is the document from `from` on, with each blockquote marker
 * in it (a QuoteMark node of `tree`) replaced by spaces, as @lezer/markdown
 * reads a block's text (Line.scrub). Only a line after the first can have
 * one.
 */
function withoutQuoteMarks(
  tree: Tree,
  text: string,
  from: number,
): string {
  if (!text.includes("\n")) return text;
  const to = from + text.length;
  let out = "";
  let at = from;
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name !== "QuoteMark" || node.from < at || node.to > to) return;
      out += text.slice(at - from, node.from - from);
      out += " ".repeat(node.to - node.from);
      at = node.to;
    },
  });
  return out + text.slice(at - from);
}

/**
 * The label written between a link's brackets at [from, to) of `doc`, as
 * CommonMark matches it (normalizeLabel), or null if it can't be a label:
 * over 999 characters, or with an unescaped bracket in it. Empty if it is
 * all whitespace, which matches no definition. Blockquote markers on its
 * later lines don't count (withoutQuoteMarks).
 */
export function labelAt(
  tree: Tree,
  doc: Text,
  from: number,
  to: number,
): string | null {
  if (to - from > MAX_LABEL) return null;
  const text = doc.sliceString(from, to);
  for (let i = 0, escaped = false; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (escaped) escaped = false;
    else if (ch === 92 /* \ */) escaped = true;
    else if (ch === 91 || ch === 93 /* [ ] */) return null;
  }
  return normalizeLabel(withoutQuoteMarks(tree, text, from));
}

/** A definition's destination and title, as written in the document. */
export interface Definition {
  /** The URL node's text: `<` and `>` included, if it has them. */
  readonly destination: string | null;
  /** The LinkTitle node's text, quotes or parentheses included. */
  readonly title: string | null;
}

/** What live preview asks about labels: Definitions, below, answers. */
export interface Lookup {
  /** Whether the document defines `label`, a label from labelAt(). */
  isDefined(label: string): boolean;
  /** Its definition, the first if there is more than one; null if none. */
  definition(label: string): Definition | null;
}

/** What the syntax tree made of a definition-shaped line. */
class Candidate extends RangeValue implements Definition {
  /** The label it defines, if the tree has a definition there. */
  readonly label: string | null;
  readonly destination: string | null;
  readonly title: string | null;
  constructor(
    label: string | null,
    destination: string | null = null,
    title: string | null = null,
  ) {
    super();
    this.label = label;
    this.destination = destination;
    this.title = title;
  }
  eq(other: RangeValue): boolean {
    return (
      other instanceof Candidate &&
      other.label === this.label &&
      other.destination === this.destination &&
      other.title === this.title
    );
  }
}

const NO_DEFINITION = new Candidate(null);

/**
 * The definition whose LinkLabel is `label`, a LinkReference's first
 * child: its label, destination and title. NO_DEFINITION if the label is
 * all whitespace or can't be a label.
 */
function definitionAt(tree: Tree, doc: Text, label: SyntaxNode): Candidate {
  const text = labelAt(tree, doc, label.from + 1, label.to - 1);
  if (!text) return NO_DEFINITION;
  let destination: string | null = null;
  let title: string | null = null;
  // After the label: `:`, then the URL, then the LinkTitle if any.
  for (let child = label.nextSibling; child; child = child.nextSibling)
    if (child.name === "URL") destination = doc.sliceString(child.from, child.to);
    else if (child.name === "LinkTitle")
      title = doc.sliceString(child.from, child.to);
  return new Candidate(text, destination, title);
}

/** What `tree` makes of the definition-shaped line whose `[` is at `pos`. */
function check(tree: Tree, doc: Text, pos: number): Candidate {
  if (pos >= tree.length) return NO_DEFINITION;
  const node = tree.resolve(pos, 1);
  if (
    node.name !== "LinkLabel" ||
    node.from !== pos ||
    node.parent?.name !== "LinkReference"
  )
    return NO_DEFINITION;
  return definitionAt(tree, doc, node);
}

/**
 * Where a definition's `[` could be on `line`: after indentation,
 * blockquote `>`s and list markers (`-`, `+`, `*`, or up to 9 digits and
 * `.` or `)`, followed by a space, tab or the line's end). -1 if what comes
 * after them isn't `[`.
 */
function bracketIn(line: string): number {
  let i = 0;
  for (;;) {
    while (i < line.length && isBlank(line.charCodeAt(i))) i += 1;
    const ch = line.charCodeAt(i);
    if (ch === 91 /* [ */) return i;
    if (ch === 62 /* > */) {
      i += 1;
      continue;
    }
    let end = i;
    if (ch === 45 || ch === 43 || ch === 42 /* - + * */) end = i + 1;
    else {
      while (end - i < 9 && line.charCodeAt(end) >= 48 && line.charCodeAt(end) <= 57)
        end += 1;
      const after = line.charCodeAt(end);
      if (end === i || (after !== 46 && after !== 41) /* . ) */) return -1;
      end += 1;
    }
    if (end < line.length && !isBlank(line.charCodeAt(end))) return -1;
    i = end;
  }
}

/**
 * Whether `text` has a definition-shaped label, `[label]:`, at `start`: no
 * unescaped `[` before the `]`, and something other than whitespace in it
 * (as @lezer/markdown reads a definition's label, parseLinkLabel).
 * Undefined if `text` ends before it can tell.
 */
function labelShaped(text: string, start: number): boolean | undefined {
  let content = false;
  const end = Math.min(text.length, start + MAX_LABEL + 2);
  for (let i = start + 1, escaped = false; i < end; i++) {
    const ch = text.charCodeAt(i);
    if (escaped) escaped = false;
    // A line's `]` at its end is followed by a line break, not `:`.
    else if (ch === 93 /* ] */)
      return content && text.charCodeAt(i + 1) === 58; /* : */
    else if (ch === 91 /* [ */) return false;
    else if (ch === 92 /* \ */) escaped = true;
    if (!isSpace(ch)) content = true;
  }
  return end - start > MAX_LABEL + 1 ? false : undefined;
}

/**
 * Index the definition-shaped lines from the one at `from` to the one at
 * `to` into `out`, each as `as` has it (check(), by default).
 */
function scan(
  doc: Text,
  tree: Tree,
  from: number,
  to: number,
  out: Range<Candidate>[],
  as = (pos: number) => check(tree, doc, pos),
) {
  const first = doc.lineAt(from);
  let pos = first.from;
  for (
    const lines = doc.iterLines(first.number, doc.lineAt(to).number + 1);
    !lines.next().done;
    pos += lines.value.length + 1
  ) {
    const line = lines.value;
    const at = bracketIn(line);
    if (at < 0) continue;
    // Most labels end on their line. One that doesn't is read on from the
    // document, as far as a label can go.
    const shaped =
      labelShaped(line, at) ??
      labelShaped(
        doc.sliceString(pos + at, Math.min(doc.length, pos + at + MAX_LABEL + 3)),
        0,
      );
    if (shaped) out.push(as(pos + at).range(pos + at));
  }
}

/**
 * Every definition in `tree` from `from` to `to`, by where its label
 * starts: one walk over the tree's blocks there, which doesn't go into
 * paragraphs, headings or code. As check() finds them one at a time, but
 * faster for many: for 450,000 definitions in Node, 266 ms went on
 * check()'s lookups alone.
 */
function definitionsIn(
  tree: Tree,
  doc: Text,
  from = 0,
  to = tree.length,
): Map<number, Candidate> {
  const found = new Map<number, Candidate>();
  tree.iterate({
    from,
    to,
    enter(ref) {
      if (ref.name === "LinkReference") {
        const label = ref.node.firstChild;
        const definition =
          label?.name === "LinkLabel" ? definitionAt(tree, doc, label) : null;
        if (label && definition?.label) found.set(label.from, definition);
        return false;
      }
      return ref.name === "Document" || CONTAINERS.has(ref.name);
    },
  });
  return found;
}

/** A range of the document. */
interface Span {
  from: number;
  to: number;
}

/**
 * Container blocks: @lezer/markdown can rebuild one and still reuse the
 * blocks inside it, so rebuilt() looks inside.
 */
const CONTAINERS = new Set(["Blockquote", "BulletList", "OrderedList", "ListItem"]);

/**
 * The blocks of `after` that the parser built anew rather than reused from
 * `before`, which `changes` turned into `after`'s document `doc`: from the
 * block before each change, and before each tree's end, on to the first
 * block at or after it that was reused. As spans of whole blocks, sorted
 * and merged. A block counts as reused if `before` holds the same Tree
 * object at the same place, mapped through `changes`.
 */
function rebuilt(
  before: Tree,
  after: Tree,
  changes: ChangeDesc,
  doc: Text,
): Span[] {
  const back = changes.invertedDesc;
  const reused = (node: SyntaxNode) => {
    const { tree } = node;
    if (!tree) return false;
    const pos = back.mapPos(node.from, 1);
    for (let old: SyntaxNode | null = before.resolve(pos, 1); old?.from === pos; old = old.parent)
      if (old.tree === tree) return true;
    return false;
  };
  const spans: Span[] = [];
  // Whether the next block built anew continues the last span.
  let joined = false;
  const oldEnd = changes.mapPos(before.length, 1);
  // The blocks under `parent`, from the one ending after `start`, until
  // one at or after `at` that was reused. Returns whether it found one.
  // Past the old tree's end, nothing was reused: the rest of `parent` is
  // one span, without a look at its blocks.
  const walk = (parent: SyntaxNode, start: number, at: number): boolean => {
    for (let node = parent.childAfter(start); node; node = node.nextSibling) {
      if (node.from >= oldEnd) {
        if (joined) spans[spans.length - 1].to = parent.to;
        else spans.push({ from: node.from, to: parent.to });
        joined = true;
        return false;
      }
      if (reused(node)) {
        joined = false;
        if (node.from >= at) return true;
      } else if (CONTAINERS.has(node.name)) {
        // Whether or not it finds a reused block inside, go on with the
        // next one here: the container's end may have changed.
        walk(node, start, at);
      } else {
        if (joined) spans[spans.length - 1].to = node.to;
        else spans.push({ from: node.from, to: node.to });
        joined = true;
      }
    }
    return false;
  };
  // Each change's start, the old tree's end (the parser rebuilds the block
  // it cut off there), and the new tree's (likewise).
  const points: number[] = [];
  changes.iterChangedRanges((_fromA, _toA, fromB) => points.push(fromB));
  points.push(oldEnd, after.length);
  for (const at of points) {
    if (at > after.length) continue;
    joined = false;
    // A block's ending depends on the line after it (a setext underline, a
    // definition's title), so start with the block holding the line before.
    walk(after.topNode, Math.max(0, doc.lineAt(at).from - 1), at);
  }
  // A shorter tree: what is past its end is unparsed now.
  if (after.length < oldEnd) spans.push({ from: after.length, to: oldEnd });
  spans.sort((a, b) => a.from - b.from);
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

/** The index above, for one editor's document. */
export class Definitions implements Lookup {
  /** The definition-shaped lines, at their `[`. */
  private set: RangeSet<Candidate>;
  /** The tree they were last checked against. */
  private tree: Tree;
  /** How many lines of the index define each label. */
  private readonly labels = new Map<string, number>();
  /**
   * The first entry defining each label definition() has been asked for,
   * until an entry defining that label is added or dropped.
   */
  private readonly first = new Map<string, Candidate>();

  private constructor(set: RangeSet<Candidate>, tree: Tree) {
    this.set = set;
    this.tree = tree;
    for (const cursor = set.iter(); cursor.value; cursor.next())
      this.count(cursor.value, 1);
  }

  /**
   * Index the whole of `doc`: one pass over its lines, and one over the
   * blocks of `tree`.
   */
  static of(doc: Text, tree: Tree): Definitions {
    const found = definitionsIn(tree, doc);
    const out: Range<Candidate>[] = [];
    scan(doc, tree, 0, doc.length, out, (pos) => found.get(pos) ?? NO_DEFINITION);
    return new Definitions(RangeSet.of(out), tree);
  }

  /** Whether the document defines `label` (normalised), going by the tree. */
  isDefined(label: string): boolean {
    return this.labels.has(label);
  }

  /**
   * The definition of `label` (normalised), going by the tree: the first in
   * the document if there is more than one, as in CommonMark. Null if the
   * document doesn't define it.
   */
  definition(label: string): Definition | null {
    if (!this.labels.has(label)) return null;
    let first = this.first.get(label);
    if (!first) {
      for (const cursor = this.set.iter(); cursor.value; cursor.next())
        if (cursor.value.label === label) {
          first = cursor.value;
          break;
        }
      if (first) this.first.set(label, first);
    }
    return first ?? null;
  }

  private count(line: Candidate, by: number) {
    if (line.label === null) return;
    // An entry for this label added or dropped: it may be the first now.
    this.first.delete(line.label);
    const n = (this.labels.get(line.label) ?? 0) + by;
    if (n) this.labels.set(line.label, n);
    else this.labels.delete(line.label);
  }

  /**
   * Bring the index up to date with `changes`, which turned `before` into
   * `after`, and with `tree`, the tree for `after`. First the lines the
   * changes touched, and those within 1,001 characters before each, are
   * read again: their entries are dropped before the rest are mapped
   * through the changes (RangeSet.map drops a range an edit covers
   * whatever its MapMode, without saying so, which would leave it
   * counted). Then the entries in blocks the parser rebuilt are checked
   * again (rebuilt()). Returns false if there was nothing to do: no change
   * and the same tree.
   */
  update(changes: ChangeSet, before: Text, after: Text, tree: Tree): boolean {
    if (changes.empty && tree === this.tree) return false;
    const old = this.tree;
    this.tree = tree;
    const windows: Span[] = [];
    changes.iterChangedRanges((fromA, toA) => {
      const from = before.lineAt(Math.max(0, fromA - MAX_LABEL - 2)).from;
      const to = before.lineAt(toA).to;
      const last = windows[windows.length - 1];
      if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
      else windows.push({ from, to });
    });
    let set = this.set;
    for (const { from, to } of windows) {
      const inside = (pos: number) => from <= pos && pos <= to;
      set.between(from, to, (pos, _to, value) => {
        if (inside(pos)) this.count(value, -1);
      });
      set = set.update({
        filterFrom: from,
        filterTo: to,
        filter: (pos) => !inside(pos),
      });
    }
    // Every window starts at a line's start and ends at a line's end, with
    // the changes in it, so it maps to whole lines of `after`.
    const add: Range<Candidate>[] = [];
    for (const { from, to } of windows)
      scan(after, tree, changes.mapPos(from, -1), changes.mapPos(to, 1), add);
    for (const range of add) this.count(range.value, 1);
    set = set.map(changes).update({ add });
    for (const span of rebuilt(old, tree, changes, after))
      set = this.recheck(set, span, after);
    this.set = set;
    return true;
  }

  /** Check the entries in `span` against the tree again. */
  private recheck(
    set: RangeSet<Candidate>,
    { from, to }: Span,
    doc: Text,
  ): RangeSet<Candidate> {
    const changed: Range<Candidate>[] = [];
    const found = definitionsIn(this.tree, doc, from, to);
    set.between(from, to, (pos, _to, value) => {
      if (pos < from || pos >= to) return;
      const now = found.get(pos) ?? NO_DEFINITION;
      if (now.eq(value)) return;
      this.count(value, -1);
      this.count(now, 1);
      changed.push(now.range(pos));
    });
    if (!changed.length) return set;
    const at = new Set(changed.map((range) => range.from));
    return set.update({
      filterFrom: from,
      filterTo: to,
      filter: (pos) => !at.has(pos),
      add: changed,
    });
  }
}
