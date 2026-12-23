// Not part of the app: e2e/harness.ts loads this for
// e2e/formatRoundTrip.spec.ts and e2e/formatFences.spec.ts, and it is
// here, not in e2e/, because only src/editor/ may import CodeMirror
// (eslint.config.js).
//
// Two properties of the formatting commands
// (format.ts), over many selections in a text: carets, words, parts of a
// line and several lines. No view: each press is the command on a state
// whose tree is parsed to the end, with the undo history and the marks the
// presses wrote (formatMemory.ts), as the editor's has. So one page tries
// thousands of presses in a few seconds. What a press does in the editor
// is the other specs'.
//
// 1. The round trip. An action that only puts marks in, pressed again,
//    takes out exactly what it put in, so the text is the same again,
//    character for character: straight away, and after the first press is
//    undone and redone. "Only puts marks in" is read from the first press
//    itself: nothing the selection touches had the format (`Edit.fresh`),
//    and its changes take nothing out. That leaves out the presses that
//    take a format off, that put it on the rest of a selection part of
//    which had it (the next press takes it off all of it), that replace
//    something (another list's marker, a heading's level, a setext
//    heading's underline) or that join a span the selection touches
//    (`**a**b`, with `b` selected, becomes `**ab**`), none of which a
//    second press can give back; and the presses that do nothing there.
//    And a press that makes text of an indented code block it was
//    pressed over: the block formats leave code alone, but a list item
//    put on the paragraph above takes the code below into it, as its
//    text, which the second press then reads as lines to give markers to.
//    One selection at a time: two at once can change what each other's
//    lines are (a fence around one ends the list the other is in), and
//    then the second press reads other blocks than the first.
// 2. Nothing but marks goes. Every character a press takes out is a
//    space or a line break, part of a mark the syntax tree reads (an
//    emphasis's `*`, a list's marker, a fence's language), or one a press
//    wrote and nothing has changed since: a mark, or a backslash it put
//    before the user's own `*` or `~` (formatInline.ts, "Escapes"). So no press deletes the user's
//    own text, a literal `*` or `1999.` included. For every press: the
//    first, the second, either of them with two selections, and a second
//    press with no memory of the first, which reads the tree alone, as a
//    press does once the marks it would find have been edited. Link is
//    left out: it makes `[](address)` of an address, and taking a link off
//    takes its address.
//
// And for e2e/formatFences.spec.ts, `fenceChecks`:
// Strikethrough at random in text whose lines start with the user's own
// `~`, where no press may make a line a fenced code block. And
// `fenceTriples`: three presses in a row, every way, in a few short
// texts, where the third can take the first's marks off.
import { history, redo, undo } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";

import {
  FORMAT_ACTIONS,
  type FormatAction,
  formatCommand,
  formatEdit,
} from "./format.ts";
import { formatMemory, type Written, writtenIn } from "./formatMemory.ts";

/** mulberry32: the same numbers for the same seed, in every browser. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `state` with its tree parsed to the end. */
function parsed(state: EditorState): EditorState {
  ensureSyntaxTree(state, state.doc.length, Infinity);
  return state.update({}).state;
}

/** What `command` dispatches on `state`, or null if it declines. */
function run(state: EditorState, command: StateCommand): Transaction | null {
  let dispatched: Transaction | null = null;
  command({
    state,
    dispatch(transaction) {
      dispatched = transaction;
    },
  });
  // Narrowed to null otherwise: the assignment is in a callback.
  const transaction = dispatched as Transaction | null;
  return transaction;
}

/**
 * What `action` dispatches on `state`, or null if it declines; with
 * `memory` in place of the marks the state remembers.
 */
const press = (state: EditorState, action: FormatAction, memory?: readonly Written[]) =>
  run(state, formatCommand(action, memory));

/** The editor's extensions that a press reads or writes, but the language. */
const EXTENSIONS: Extension = [
  formatMemory,
  history(),
  EditorState.allowMultipleSelections.of(true),
];

/** The syntax tree's nodes that are marks: see "Nothing but marks goes". */
const MARKS: ReadonlySet<string> = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "CodeInfo",
  "HeaderMark",
  "ListMark",
  "TaskMarker",
  "QuoteMark",
]);

/**
 * The first character `tr` takes out of `state` that is no mark, with the
 * text around it, or null: see "Nothing but marks goes". `memory` is what
 * the press remembered.
 */
function unmarked(
  state: EditorState,
  tr: Transaction,
  memory: readonly Written[],
): string | null {
  const tree = syntaxTree(state);
  const { doc } = state;
  const wrote = (pos: number) =>
    memory.some(
      (mark) =>
        (mark.from <= pos && pos < mark.to) ||
        (mark.close !== null && mark.close.from <= pos && pos < mark.close.to) ||
        mark.escapes.some((escape) => escape.from <= pos && pos < escape.to),
    );
  let found: string | null = null;
  tr.changes.iterChanges((fromA, toA) => {
    for (let pos = fromA; pos < toA && found === null; pos += 1) {
      if (/\s/.test(doc.sliceString(pos, pos + 1)) || wrote(pos)) continue;
      let mark = false;
      for (let node: typeof tree.topNode | null = tree.resolveInner(pos, 1); node; node = node.parent)
        if (MARKS.has(node.name)) mark = true;
      if (!mark)
        found = `${JSON.stringify(doc.sliceString(pos, pos + 1))} at ${pos} in ${JSON.stringify(
          doc.sliceString(Math.max(0, pos - 20), pos + 20),
        )}`;
    }
  });
  return found;
}

/** A selection range somewhere in `state`'s document. */
function place(state: EditorState, next: () => number): SelectionRange {
  const { doc } = state;
  const at = Math.floor(next() * (doc.length + 1));
  const line = doc.lineAt(at);
  const kind = next();
  // A caret.
  if (kind < 0.25) return EditorSelection.cursor(at);
  // The word there.
  if (kind < 0.45) {
    const word = state.wordAt(at);
    return word ?? EditorSelection.cursor(at);
  }
  // Part of the line, or all of it.
  if (kind < 0.7) {
    const other = line.from + Math.floor(next() * (line.length + 1));
    return kind < 0.6
      ? EditorSelection.range(Math.min(at, other), Math.max(at, other))
      : EditorSelection.range(line.to, line.from);
  }
  // From here into one of the next three lines; or those lines whole.
  const last = doc.line(Math.min(doc.lines, line.number + 1 + Math.floor(next() * 3)));
  return kind < 0.85
    ? EditorSelection.range(at, last.from + Math.floor(next() * (last.length + 1)))
    : EditorSelection.range(line.from, last.to);
}

/**
 * Whether the indented code blocks in `state` from `from` to `to` are code
 * still after `tr`: see "The round trip".
 */
function codeStays(
  state: EditorState,
  tr: Transaction,
  after: EditorState,
  from: number,
  to: number,
): boolean {
  const next = syntaxTree(after);
  let stays = true;
  syntaxTree(state).iterate({
    from: state.doc.lineAt(from).from,
    to: state.doc.lineAt(to).to,
    enter(node) {
      if (!stays) return false;
      if (node.name !== "CodeBlock") return true;
      let code = false;
      const at = tr.changes.mapPos(node.from, 1);
      for (let found: typeof next.topNode | null = next.resolveInner(at, 1); found; found = found.parent)
        if (found.name === "CodeBlock") code = true;
      stays = code;
      return false;
    },
  });
  return stays;
}

/** What the check found for one action. */
export interface RoundTrips {
  /** The presses that only put marks in, each of which was pressed again. */
  added: number;
  /** The presses that did something else, or nothing. */
  other: number;
  /** The presses of two selections at once, checked for what they delete. */
  pairs: number;
  /** What didn't hold, to read. */
  failures: string[];
}

/**
 * Each action at `places` selections of `text`, generated from `seed`,
 * pressed twice where the first press only puts marks in. `markdown` is
 * the editor's markdown extension.
 */
export function roundTrips(
  markdown: Extension,
  text: string,
  seed: number,
  places: number,
): Record<string, RoundTrips> {
  const next = random(seed);
  const base = parsed(
    EditorState.create({ doc: text, extensions: [markdown, EXTENSIONS] }),
  );
  const original = base.doc.toString();
  const results: Record<string, RoundTrips> = {};
  const show = (doc: string, a: number, b: number) =>
    JSON.stringify(doc.slice(Math.max(0, a - 30), b + 30));
  for (const action of FORMAT_ACTIONS) {
    const result: RoundTrips = { added: 0, other: 0, pairs: 0, failures: [] };
    results[action] = result;
    const marksOnly = action !== "link";
    for (let i = 0; i < places; i += 1) {
      const ranges = [place(base, next)];
      // Now and then two at once, for what they delete only.
      const pair = next() < 0.15;
      if (pair) ranges.push(place(base, next));
      const selection = EditorSelection.create(ranges);
      const start = base.update({ selection }).state;
      const first = press(start, action);
      const after = first ? parsed(first.state) : null;
      const second = after ? press(after, action) : null;
      // The same, with no memory of the first press: the tree alone.
      const bare = after ? press(after, action, []) : null;
      const { from, to } = selection.main;
      const at = `${action} at ${selection.ranges.map((r) => `${r.anchor}-${r.head}`).join(",")}`;
      const deleted = (
        name: string,
        state: EditorState | null,
        tr: Transaction | null,
        memory: readonly Written[],
      ) => {
        if (!marksOnly || !state || !tr) return;
        const what = unmarked(state, tr, memory);
        if (what) result.failures.push(`${at}: the ${name} press deletes ${what}`);
      };
      deleted("first", start, first, []);
      if (after) {
        deleted("second", after, second, writtenIn(after));
        deleted("second, on the tree alone,", after, bare, []);
      }
      if (pair) {
        result.pairs += 1;
        continue;
      }
      let adds = formatEdit(start, syntaxTree(start), action)?.fresh === true;
      first?.changes.iterChanges((a, b) => {
        if (b > a) adds = false;
      });
      if (!first || !after || !adds || !codeStays(start, first, after, from, to)) {
        result.other += 1;
        continue;
      }
      result.added += 1;
      const sel = first.newSelection.main;
      const back = second ? second.newDoc.toString() : first.newDoc.toString();
      if (back !== original)
        result.failures.push(
          `${at}: ${show(original, from, to)} became ` +
            `${show(first.newDoc.toString(), sel.from, sel.to)} and then ` +
            (second ? show(back, sel.from, sel.to) : "nothing changed"),
        );
      // Undone and redone, and then pressed again, with the selection put
      // back where the press left it: redo puts a caret after the text it
      // puts back, which for an empty pair is past it.
      const undone = run(after, undo);
      const redone = undone ? run(undone.state, redo) : null;
      const again = redone
        ? press(parsed(redone.state.update({ selection: first.newSelection }).state), action)
        : null;
      const end = again?.newDoc.toString();
      if (end !== original)
        result.failures.push(
          `${at}: after an undo and a redo, ${show(first.newDoc.toString(), sel.from, sel.to)} became ` +
            (again ? show(end ?? "", sel.from, sel.to) : "nothing changed"),
        );
    }
  }
  return results;
}

/** What the fence check found. */
export interface FenceChecks {
  /** The presses that changed the text: at a caret, and of a selection. */
  carets: number;
  selections: number;
  /** Of those, how many put in a backslash. */
  escaped: number;
  /** The presses after which a line is a fenced code block, to read. */
  fences: string[];
  /** Whatever else didn't hold, to read. */
  failures: string[];
}

/** The fenced code blocks in `state`'s document, parsed to its end. */
function fencedIn(state: EditorState): number {
  let count = 0;
  syntaxTree(parsed(state)).iterate({
    enter(node) {
      if (node.name === "FencedCode") count += 1;
    },
  });
  return count;
}

/**
 * A document of short blocks whose lines often start with a `~` or two,
 * the user's own: paragraphs and their later lines,
 * quotes, list items and tasks, headings and tables, with `*`, `_` and
 * backslashes among the words. None of its lines opens a fence.
 */
function tildeDocument(next: () => number): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
  const WORDS = ["5", "min", "about", "it's", "ten", "a", "b", "word", "f(x)", "2", "ok.", "x_y"];
  const MARKS = ["~", "~~", "*", "**", "_", "\\", "\\~", "~5", "a~b", "~~a~~"];
  const STARTS = ["~", "~~", "~ ", " ~", "~5 ", "~~it's ", "~about ", "\\~", ""];
  const text = () => {
    let out = next() < 0.7 ? pick(STARTS) : "";
    const count = 1 + Math.floor(next() * 5);
    for (let i = 0; i < count; i += 1) {
      out += next() < 0.3 ? pick(MARKS) : pick(WORDS);
      if (next() < 0.7) out += " ";
    }
    return out.trimEnd() || "a";
  };
  const lines = (prefix: string, later: string) => {
    const count = 1 + Math.floor(next() * 3);
    const out = [prefix + text()];
    for (let i = 1; i < count; i += 1) out.push((next() < 0.2 ? "" : later) + text());
    return out.join("\n");
  };
  const block = () => {
    const kind = next();
    if (kind < 0.3) return lines("", "");
    if (kind < 0.45) return lines("> ", "> ");
    if (kind < 0.6) return lines(pick(["- ", "* ", "1. ", "- [ ] "]), "  ");
    if (kind < 0.7) return lines("> - ", ">   ");
    if (kind < 0.8) return `${pick(["# ", "## "])}${text()}`;
    if (kind < 0.9) {
      const pipe = next() < 0.5 ? "| " : "";
      const row = () => `${pipe}${text()} | ${text()}${pipe ? " |" : ""}`;
      return [row(), `${pipe}--- | ---${pipe ? " |" : ""}`, row(), row()].join("\n");
    }
    // A paragraph and a later line: a list item's, or a lazy one.
    return `${text()}\n${pick(["", "  ", "   "])}${text()}`;
  };
  const blocks: string[] = [];
  const count = 3 + Math.floor(next() * 6);
  for (let i = 0; i < count; i += 1) blocks.push(block());
  return blocks.reduce((all, one) => all + (next() < 0.8 ? "\n\n" : "\n") + one);
}

/**
 * Strikethrough at `places` selections in each of `documents` documents
 * generated from `seed` (tildeDocument): no
 * press makes a line a fenced code block, whether it reads the marks a
 * press wrote or, as after the file is opened again, the tree alone. And
 * a press that only puts marks in, and the backslashes before the user's
 * own `~`, puts in nothing else, and the same press again gives back the
 * text. `markdown` is the editor's markdown extension.
 */
export function fenceChecks(
  markdown: Extension,
  seed: number,
  documents: number,
  places: number,
): FenceChecks {
  const next = random(seed);
  const result: FenceChecks = {
    carets: 0,
    selections: 0,
    escaped: 0,
    fences: [],
    failures: [],
  };
  const show = (doc: string, a: number, b: number) =>
    JSON.stringify(doc.slice(Math.max(0, a - 30), b + 30));
  for (let d = 0; d < documents; d += 1) {
    let text = tildeDocument(next);
    let base = parsed(EditorState.create({ doc: text, extensions: [markdown, EXTENSIONS] }));
    // A line of the user's that opens a fence by itself, made by the
    // random text: another document.
    while (fencedIn(base) > 0) {
      text = tildeDocument(next);
      base = parsed(EditorState.create({ doc: text, extensions: [markdown, EXTENSIONS] }));
    }
    for (let i = 0; i < places; i += 1) {
      const range = place(base, next);
      const start = base.update({ selection: EditorSelection.create([range]) }).state;
      const first = press(start, "strikethrough");
      if (!first || !first.docChanged) continue;
      if (range.empty) result.carets += 1;
      else result.selections += 1;
      const at = `at ${range.anchor}-${range.head}`;
      const after = parsed(first.state);
      const made = after.doc.toString();
      const sel = first.newSelection.main;
      if (fencedIn(after) > 0)
        result.fences.push(`${at}: ${show(text, range.from, range.to)} became ${show(made, sel.from, sel.to)}`);
      // What it put in, where it only puts in.
      let inserts = true;
      let backslash = false;
      first.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (toA > fromA) inserts = false;
        const put = inserted.toString();
        if (put.includes("\\")) backslash = true;
        // Marks and backslashes, each backslash before a `~`.
        for (let k = 0; k < put.length; k += 1)
          if (put[k] !== "~" && !(put[k] === "\\" && made[fromB + k + 1] === "~"))
            result.failures.push(`${at}: the press put in ${JSON.stringify(put)} at ${fromB} in ${show(made, fromB, toB)}`);
      });
      if (backslash) result.escaped += 1;
      // The same press again, with the marks remembered.
      const fresh = formatEdit(start, syntaxTree(start), "strikethrough")?.fresh === true;
      if (inserts && fresh) {
        const again = press(after, "strikethrough");
        const back = again ? again.newDoc.toString() : made;
        if (back !== text)
          result.failures.push(`${at}: ${show(text, range.from, range.to)} became ${show(made, sel.from, sel.to)} and then ${show(back, sel.from, sel.to)}`);
        // Undone and redone, and pressed again where the press left the
        // selection: the backslashes are remembered again with the marks.
        const undone = backslash ? run(after, undo) : null;
        const redone = undone ? run(undone.state, redo) : null;
        const later = redone
          ? press(parsed(redone.state.update({ selection: first.newSelection }).state), "strikethrough")
          : null;
        if (backslash && later?.newDoc.toString() !== text)
          result.failures.push(`${at}: after an undo and a redo, ${show(made, sel.from, sel.to)} became ${later ? show(later.newDoc.toString(), sel.from, sel.to) : "nothing"}`);
      }
      // And on the tree alone, as after the file is opened again.
      const bare = press(after, "strikethrough", []);
      if (bare && fencedIn(bare.state) > 0)
        result.fences.push(`${at}, pressed again on the tree alone: ${show(made, sel.from, sel.to)} became ${show(bare.newDoc.toString(), sel.from, sel.to)}`);
    }
  }
  return result;
}

/** What the three-press check found. */
export interface FenceTriples {
  /** The first presses that changed the text. */
  firsts: number;
  /** The sequences of a first press, a second step and a third press. */
  sequences: number;
  /** Of those, how many third presses changed the text. */
  thirds: number;
  /** The presses after which a line is a fenced code block, to read. */
  fences: string[];
}

/**
 * Strikethrough three times in each of `texts`, every way: at every
 * selection; then at every selection of what that made, or with `~` or
 * `~~` typed at every caret; then back at the first press's selection,
 * as the user would select the same text again. No press makes a line a
 * fenced code block, the third least of all, which can take the first
 * press's marks off after something beside them put `~~` next to the `~`
 * that press escaped. `markdown` is the editor's markdown extension.
 */
export function fenceTriples(markdown: Extension, texts: readonly string[]): FenceTriples {
  const result: FenceTriples = { firsts: 0, sequences: 0, thirds: 0, fences: [] };
  const every = (length: number) => {
    const ranges: SelectionRange[] = [];
    for (let from = 0; from <= length; from += 1)
      for (let to = from; to <= length; to += 1) ranges.push(EditorSelection.range(from, to));
    return ranges;
  };
  const at = (state: EditorState, range: SelectionRange) =>
    state.update({ selection: EditorSelection.create([range]) }).state;
  const show = (state: EditorState) => {
    const { from, to } = state.selection.main;
    const text = state.doc.toString();
    return JSON.stringify(
      from === to
        ? `${text.slice(0, from)}¦${text.slice(from)}`
        : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`,
    );
  };
  for (const text of texts) {
    const base = parsed(EditorState.create({ doc: text, extensions: [markdown, EXTENSIONS] }));
    for (const range of every(base.doc.length)) {
      const start = at(base, range);
      const first = press(start, "strikethrough");
      if (!first || !first.docChanged) continue;
      result.firsts += 1;
      const one = parsed(first.state);
      const steps: { name: string; tr: Transaction }[] = [];
      for (const other of every(one.doc.length)) {
        const before = at(one, other);
        const second = press(before, "strikethrough");
        if (second?.docChanged) steps.push({ name: `pressed at ${show(before)}`, tr: second });
      }
      for (let pos = 0; pos <= one.doc.length; pos += 1)
        for (const typed of ["~", "~~"])
          steps.push({
            name: `${typed} typed at ${pos}`,
            tr: one.update({
              changes: { from: pos, insert: typed },
              selection: EditorSelection.cursor(pos + typed.length),
              userEvent: "input.type",
            }),
          });
      const back = first.newSelection.main;
      for (const { name, tr } of steps) {
        const two = parsed(tr.state);
        const made = `${show(start)} became ${show(one)}, then ${name}`;
        if (fencedIn(two) > 0) {
          // A fence typed is the user's; a press's is a failure.
          if (name.startsWith("pressed")) result.fences.push(`${made}: ${show(two)}`);
          continue;
        }
        result.sequences += 1;
        const from = tr.changes.mapPos(back.from, 1);
        const again = back.empty
          ? EditorSelection.cursor(tr.changes.mapPos(back.head, -1))
          : EditorSelection.range(from, Math.max(from, tr.changes.mapPos(back.to, -1)));
        const before = at(two, again);
        const third = press(before, "strikethrough");
        if (!third || !third.docChanged) continue;
        result.thirds += 1;
        const three = parsed(third.state);
        if (fencedIn(three) > 0)
          result.fences.push(`${made}, then pressed at ${show(before)}: ${show(three)}`);
      }
    }
  }
  return result;
}

/**
 * `action` on a state of `text` whose selection is `ranges`, which can be
 * several: the editor doesn't allow more than one range
 * (`EditorState.allowMultipleSelections` is off), so several are tried
 * here, on a state that does. The text and the ranges afterwards; null if
 * the action does nothing there.
 */
export function pressed(
  markdown: Extension,
  text: string,
  ranges: readonly { anchor: number; head: number }[],
  action: FormatAction,
): { text: string; ranges: { anchor: number; head: number }[] } | null {
  const state = parsed(
    EditorState.create({
      doc: text,
      selection: EditorSelection.create(
        ranges.map(({ anchor, head }) => EditorSelection.range(anchor, head)),
      ),
      extensions: [markdown, EXTENSIONS],
    }),
  );
  const transaction = press(state, action);
  if (!transaction) return null;
  return {
    text: transaction.newDoc.toString(),
    ranges: transaction.newSelection.ranges.map(({ anchor, head }) => ({
      anchor,
      head,
    })),
  };
}
