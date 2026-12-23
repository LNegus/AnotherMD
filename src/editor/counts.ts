// The status bar's figures: where the caret is, as a line
// and a column, and how many lines, characters and words the document
// has, and the selection. The app shows them (src/StatusBar.tsx), through
// Editor.position() and Editor.count() (index.ts), and decides when to ask:
// the position at every caret move, the counts after a pause.
//
// What counts: the text as written,
// Markdown's marks included.
// - A character is what the caret steps over in one move: a grapheme
//   cluster, as CodeMirror finds them (@codemirror/state, findClusterBreak).
//   So an emoji is one, flags and family emoji included, and so is a tab,
//   and so is a letter with its combining accents. Line breaks aren't
//   characters; spaces are.
// - A word is a run of characters between spaces with a letter or a digit
//   in it, so `#`, `-`, `>`, `|` and `**` on their own aren't words, and
//   `**bold**`, `1.` and `[x]` are. Each Chinese or Japanese character
//   (Han, Hiragana and Katakana) is a word of its own, as Word and Typora
//   count them, and it ends the run before it: `日本語abc` is four words.
//   A space is what JavaScript's `\s` is: Unicode's White_Space and the
//   byte order mark. A letter or a digit is `\p{L}` or `\p{N}`. Each
//   character is classed by its first code point.
// - Lines are the editor's: an empty document has one, and a document
//   ending in a line break has an empty last line.
// - Only ranges with something selected count for the selection, and with
//   none there are no selection counts. A range's lines run from its first
//   to its last, but a range ending at the start of a line doesn't take
//   that line, as CodeMirror's commands that act on the selected lines
//   don't: two whole lines selected with Shift+Down are two, and so all of
//   a document ending in a line break is one line short of its own. A
//   line two ranges share counts once.
// - A selection's characters and words are its text's, counted as if it
//   were all there is: half a word selected is a word. Several ranges add
//   up. (The editor keeps one range today: nothing turns on CodeMirror's
//   allowMultipleSelections.)
//
// Counting the whole of a large document takes time: 39 to 48 ms for the
// 5 MB benchmark file in Chromium and WebKit on this machine, counted
// alone, and 45 ms in WebKit and 120 to 140 ms in Chromium as the file
// opens, when CodeMirror's own work and garbage collection share the time
// (the status bar's benchmark). So it is done in pieces, and kept.
// CodeMirror's document is a tree of chunks of up to 32 lines
// (@codemirror/state, Text: `children`, null for a chunk of lines), which
// each version shares with the one before except along the path to what
// changed. The characters and words of each chunk and each branch,
// once counted, are kept against that object, so after an edit only the
// changed chunk is counted again, and the branches above it added up
// again from their children's. Line breaks are between chunks, never
// inside a line, and words and characters never span a line break, so
// each chunk's figures add up to the document's.
//
// The work is a generator, which a runner steps through until SLICE_MS
// have gone, then gives the page back and goes on in a task of its own
// (MessageChannel, which isn't held back to 4 ms between tasks as nested
// timeouts are). A step scans at most STEP_UNITS code units, so a 5 MB
// line is counted in pieces too. Before each slice the runner checks that
// the document and the selection are as they were: if not, the count is
// dropped, with the chunks it finished kept for the next one.
//
// Reuse check (2026-11-26). CodeMirror (@codemirror/state 6.7.6, view
// 6.43.15, commands 6.11.1): Text gives each line, `iterRange()`, the
// chunks (`children`) and findClusterBreak(); countColumn() counts a tab
// as up to the tab size, which isn't this column. No word count or status
// bar in @codemirror/* or @lezer/*, nor on codemirror.net's list of
// community extensions (docs/community, read 2026-11-26). Muya's
// wordCount() (@muyajs/core 0.2.0, MIT; the build the app vendored before
// Muya, an earlier engine, was removed), which MarkText shows, splits the
// whole text on whitespace, so `#` is a word there, and counts only U+4E00
// to U+9FA5 as Chinese, in one go: its idea of a CJK character as a word
// is used here, not its code.
// Intl.Segmenter, which both webviews have, finds graphemes and words, but
// on the 5 MB benchmark file its graphemes alone took 197 to 236 ms in
// Chromium and WebKit, five times this file's whole count, in one go; and
// its words are a dictionary's (a run of Chinese is a few words, not one
// per character), which isn't the rule above. Its grapheme count of that
// file is this file's, line breaks aside.
import { type EditorState, findClusterBreak, type Text } from "@codemirror/state";

/** How much a document, or a selection, has (src/editor/index.ts). */
export interface Counts {
  lines: number;
  characters: number;
  words: number;
}

/** What Editor.count() gives (src/editor/index.ts). */
export interface TextCounts {
  document: Counts;
  /** The selected text's, every range's added up; null with none selected. */
  selection: Counts | null;
}

/** Where the main selection's head is, from 1 (src/editor/index.ts). */
export interface Position {
  line: number;
  column: number;
}

/** The longest a slice of counting runs before it gives the page back, in ms. */
export const SLICE_MS = 4;
/** The most code units counted between two looks at the clock. */
const STEP_UNITS = 8192;

// ------------------------------------------------------------ the position

/** Where `state`'s main selection's head is. */
export function positionIn(state: EditorState): Position {
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  return { line: line.number, column: clusters(line.text, head - line.from) + 1 };
}

/** How many characters (grapheme clusters) `text` has before `to`. */
function clusters(text: string, to: number): number {
  let count = 0;
  for (let i = 0; i < to; count++) i = clusterEnd(text, i);
  return count;
}

/**
 * Where the character (grapheme cluster) starting at `i` ends, as
 * findClusterBreak() has it, without the call for a code unit below
 * U+0300 followed by another: no such pair is ever one cluster there (none
 * is an extending character, a zero-width joiner or a surrogate).
 */
function clusterEnd(text: string, i: number): number {
  return text.charCodeAt(i) < 0x300 &&
    (i + 1 === text.length || text.charCodeAt(i + 1) < 0x300)
    ? i + 1
    : findClusterBreak(text, i);
}

// ------------------------------------------------------------ the counting

// What a character is, for words: by its first code point.
const UNKNOWN = 0;
const SPACE = 1;
/** A letter or a digit: `\p{L}` or `\p{N}`. */
const WORDY = 2;
/** Han, Hiragana or Katakana: a word by itself. */
const CJK = 3;
const OTHER = 4;

const SPACE_RE = /^\s$/u;
const CJK_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const WORDY_RE = /^[\p{L}\p{N}]$/u;

/** Each BMP code point's kind, filled in as each is first met. */
const kinds = new Uint8Array(0x10000);

function kindOf(code: number): number {
  if (code < 0x10000) {
    const known = kinds[code];
    if (known !== UNKNOWN) return known;
    return (kinds[code] = classify(code));
  }
  return classify(code);
}

function classify(code: number): number {
  const character = String.fromCodePoint(code);
  if (SPACE_RE.test(character)) return SPACE;
  // Before letters: Han and kana are letters too.
  if (CJK_RE.test(character)) return CJK;
  if (WORDY_RE.test(character)) return WORDY;
  return OTHER;
}

/** A running count of characters and words, line by line. */
class Tally {
  characters = 0;
  words = 0;
  /** Whether the run since the last space or CJK character has a letter or a digit. */
  private wordy = false;

  /**
   * Count `text` from `from`, a cluster's start, up to `to` or just past
   * it, to the end of the cluster `to` falls in. Returns where it stopped.
   */
  scan(text: string, from: number, to: number): number {
    let { characters, words, wordy } = this;
    let i = from;
    while (i < to) {
      const unit = text.charCodeAt(i);
      const end = clusterEnd(text, i);
      characters++;
      const kind = kindOf(
        unit >= 0xd800 && unit <= 0xdbff ? (text.codePointAt(i) ?? unit) : unit,
      );
      if (kind === WORDY) wordy = true;
      else if (kind === SPACE || kind === CJK) {
        if (wordy) words++;
        wordy = false;
        if (kind === CJK) words++;
      }
      i = end;
    }
    this.characters = characters;
    this.words = words;
    this.wordy = wordy;
    return i;
  }

  /** The line ends: the run before it is a word if it is wordy. */
  endLine() {
    if (this.wordy) this.words++;
    this.wordy = false;
  }
}

/** The characters and words of a chunk or branch of a document, once counted. */
interface Figures {
  readonly characters: number;
  readonly words: number;
}

/** Kept for each part of a document counted whole. See the top of this file. */
const counted = new WeakMap<Text, Figures>();

/** How much has been scanned since the last step. */
interface Steps {
  units: number;
}

/**
 * Add `text`'s characters and words from `from` to `to`, its own offsets,
 * to `into`, a step at a time: it yields once at least STEP_UNITS code
 * units have been scanned since the last step (`steps`). A part wholly
 * inside the range is taken from `counted` if it is there, and is kept
 * there once counted. Ranges start and end at a line's start or end, or
 * at a cluster's.
 */
function* tally(
  text: Text,
  from: number,
  to: number,
  into: Tally,
  steps: Steps,
): Generator<void, void> {
  if (from <= 0 && to >= text.length) {
    let figures = counted.get(text);
    if (!figures) {
      const whole = new Tally();
      yield* tallyParts(text, 0, text.length, whole, steps);
      figures = { characters: whole.characters, words: whole.words };
      counted.set(text, figures);
    }
    into.characters += figures.characters;
    into.words += figures.words;
    return;
  }
  yield* tallyParts(text, from, to, into, steps);
}

/** tally()'s work for a part not taken whole: its children, or its lines. */
function* tallyParts(
  text: Text,
  from: number,
  to: number,
  into: Tally,
  steps: Steps,
): Generator<void, void> {
  const { children } = text;
  if (children) {
    // A line break between each child and the next.
    for (let i = 0, pos = 0; i < children.length && pos <= to; i++) {
      const child = children[i];
      const end = pos + child.length;
      if (from < end && to > pos) yield* tally(child, from - pos, to - pos, into, steps);
      pos = end + 1;
    }
    return;
  }
  // A chunk of lines: its lines, and the line breaks between them.
  const cursor = text.iterRange(Math.max(from, 0), Math.min(to, text.length));
  while (!cursor.next().done) {
    if (cursor.lineBreak) {
      into.endLine();
      // A line break is a unit too, so a run of empty lines, which the
      // cursor gives as line breaks alone, is counted in steps too.
      if (++steps.units >= STEP_UNITS) {
        steps.units = 0;
        yield;
      }
      continue;
    }
    const line = cursor.value;
    for (let at = 0; ; ) {
      const next = into.scan(line, at, Math.min(line.length, at + STEP_UNITS - steps.units));
      // (`steps.units` is below STEP_UNITS here, so this scans something.)
      steps.units += next - at;
      at = next;
      if (steps.units >= STEP_UNITS) {
        steps.units = 0;
        yield;
      }
      if (at >= line.length) break;
    }
  }
  into.endLine();
}

/**
 * Count `state`'s document and selection: the work, a step at a time,
 * then the counts. See the top of this file.
 */
function* countAll(state: EditorState): Generator<void, TextCounts> {
  const { doc, selection } = state;
  const steps: Steps = { units: 0 };
  const whole = new Tally();
  yield* tally(doc, 0, doc.length, whole, steps);
  const document: Counts = {
    lines: doc.lines,
    characters: whole.characters,
    words: whole.words,
  };
  const ranges = selection.ranges.filter((range) => !range.empty);
  if (ranges.length === 0) return { document, selection: null };
  const part = new Tally();
  for (const range of ranges) {
    // Each range counted as if it were all there is.
    const own = new Tally();
    yield* tally(doc, range.from, range.to, own, steps);
    part.characters += own.characters;
    part.words += own.words;
  }
  return {
    document,
    selection: {
      lines: selectedLines(doc, ranges),
      characters: part.characters,
      words: part.words,
    },
  };
}

/** How many lines `ranges` have text on (see the top of this file). */
function selectedLines(
  doc: Text,
  ranges: readonly { from: number; to: number }[],
): number {
  let lines = 0;
  // The last line counted: ranges come in order and don't overlap.
  let last = 0;
  for (const { from, to } of ranges) {
    const first = doc.lineAt(from).number;
    const end = doc.lineAt(to);
    const lastOfRange = end.from === to && to > from ? end.number - 1 : end.number;
    const start = Math.max(first, last + 1);
    if (lastOfRange >= start) lines += lastOfRange - start + 1;
    last = Math.max(last, lastOfRange);
  }
  return lines;
}

// ------------------------------------------------------------ the runner

/** Runs `then` in a task of its own, soon: see the top of this file. */
const soon = (() => {
  let channel: MessageChannel | null = null;
  const queue: (() => void)[] = [];
  return (then: () => void) => {
    if (!channel) {
      channel = new MessageChannel();
      channel.port1.onmessage = () => queue.shift()?.();
    }
    queue.push(then);
    channel.port2.postMessage(null);
  };
})();

/**
 * Count `state`'s document and selection in slices, and call `done` with
 * the counts: in this call, if the first slice finishes the work, as it
 * does for a document counted before. Stops for good, without calling
 * `done`, once `current()` is no longer a state with the same document and
 * selection, or is null, or once the returned function is called.
 */
export function countInSlices(
  state: EditorState,
  current: () => EditorState | null,
  done: (counts: TextCounts) => void,
): () => void {
  const work = countAll(state);
  let stopped = false;
  const slice = () => {
    if (stopped) return;
    const now = current();
    if (
      !now ||
      now.doc !== state.doc ||
      !now.selection.eq(state.selection)
    ) {
      stopped = true;
      return;
    }
    const start = performance.now();
    for (;;) {
      const step = work.next();
      if (step.done) {
        measure(start);
        stopped = true;
        done(step.value);
        return;
      }
      if (performance.now() - start >= SLICE_MS) break;
    }
    measure(start);
    soon(slice);
  };
  slice();
  return () => {
    stopped = true;
  };
}

/**
 * Dev-only: each slice as a User Timing measure, for the status bar's
 * benchmark. `__MD_TEST_BRIDGE__` is false in every build, so this is
 * empty there.
 */
function measure(start: number) {
  if (__MD_TEST_BRIDGE__)
    performance.measure(COUNT_MEASURE, { start, end: performance.now() });
}

/** The name of measure()'s entries. */
export const COUNT_MEASURE = "anothermd:count";
