// Find and Replace, for the CodeMirror engine.
//
// The search itself is CodeMirror's own, @codemirror/search (6.7.2, MIT):
// its state (the query, and whether the panel is open), its cursors, which
// find a query's matches in the document's text, its commands (replaceNext,
// replaceAll, openSearchPanel, closeSearchPanel, and findNext and
// findPrevious past the counter's cap) and its highlighter, which marks
// the matches in the drawn lines only. They search the document, not the
// DOM, so a match is found wherever it is, drawn or not. What is here is
// what that package leaves to its user:
//
// - The panel. CodeMirror's own has no match counter and no way to add
//   one, and its class isn't exported, so this is a panel of the same
//   parts given to `search({ createPanel })`, as its documentation has it:
//   a find field, Previous and Next, a close button, a replace field,
//   Replace and Replace All, and the three options; with the counter. Two
//   rows, which fit a window 800 px wide, and wrap in a narrower one.
// - The counter ("3 of 12", as VS Code's find widget shows it). See "The
//   counter".
// - Which text the panel opens with. See "Opening".
// - Each Replace and Replace All as an undo step of its own. See
//   `ownUndoStep`.
// - The colours, from the page's theme (src/themes.css), in place of the
//   package's fixed ones. See `LOOK`.
// - Which lines a regular expression is read across, and what the replace
//   field's backslashes mean. See "The query".
// - Replace and Replace All with nothing to look for, and undo and redo
//   from the panel. See "Replacing".
// - The window's Edit > Undo, Redo and Select all with the focus in a
//   field. See "Edit's items".
//
// The query, as VS Code reads it (src/vs/editor/common/model/
// textModelSearch.ts and src/vs/editor/contrib/find/browser/
// replacePattern.ts, MIT; read 2026-11-26, no code taken):
// - A regular expression is matched a line at a time, so `\s`, `\D` and
//   `[^…]` never take a line break, unless it names one: a line break
//   itself, `\n`, `\r` or `\W` (VS Code's `isMultilineRegexSource`, which
//   counts `\W` in). So Replace All of `\s+$` with nothing takes the
//   spaces off the ends of lines and leaves the blank lines. CodeMirror
//   reads `\s`, `\D` and `[^` across lines as well (`RegExpCursor`'s
//   constructor) and offers no choice, so for those patterns the query is
//   this file's (`Query`), with a cursor of its own (`lineMatches`) in
//   place of CodeMirror's.
// - With the regular expression option on, the replace field's `\n`, `\t`
//   and `\\` are a line break, a tab and a backslash, and `$1`, `$&` and
//   `$$` are still a group, the match and a dollar sign. CodeMirror does
//   this for a query that isn't `literal`, and a regular expression's own
//   text is read by the RegExp, which `literal` doesn't touch; so the
//   option is off for a regular expression and on for plain text, whose
//   find and replace fields are taken as typed. CodeMirror reads `\r` as a
//   line break too, which VS Code leaves as typed.
//
// Exact letters. A plain search finds the letters typed,
// as VS Code's find does: `cafe` doesn't find `café`, `e` doesn't find
// `é`, and nor do `fi` and `2` find the ligature `ﬁ` and `²`.
// @codemirror/search's cursor compares the text after `normalize("NFKD")`,
// which splits `é` into `e` and an accent, so it finds all of them. Its
// Replace and Replace All left most of them alone, as matches that aren't
// `precise`, but the highlights, Next and the counter took them, so the
// counter still counted after a Replace All. So a plain query has a
// `test`, SearchQuery's own option, which every cursor that package makes
// for the query applies: the highlighter's, the commands' and the count's.
// It keeps a match only if its text is the query's (`exactly`), and only if
// it starts and ends between two characters, where the caret can be. The
// counter, the highlights, Next, Previous, Replace and Replace All then
// take the same matches. What that means for:
// - Upper and lower case. With Match case off they are alike, as before,
//   lowered as that package lowers them: the query as a whole, and the
//   document a code point at a time, so `κοσ` still finds the `ΚΟΣ` of
//   `ΚΟΣΜΟΣ` (see `lowerEach`). With Match case on they differ.
// - An accented letter stored as one code point (`é`, U+00E9) or as the
//   letter and then the accent (`e` and U+0301). Either way it is the same
//   letter, as Unicode has it (the two are canonically equivalent) and as
//   that package finds it. So `café` finds both, typed either way, and
//   `cafe` finds neither: in `cafe` and U+0301, a match of `cafe` would end
//   between the `e` and its accent, inside a character.
// - An accent typed by itself (U+0301): it finds nothing on a letter, since
//   it is part of that letter's character.
// Regular expressions are unchanged: their cursor compares code points.
//
// The keys. Find, Replace and the next and previous match are the app's
// shortcuts (src/shortcuts.ts: Ctrl+F, Ctrl+H, F3 and Ctrl+G, with Shift
// for previous), because they work wherever the focus is, the toolbar
// included, and the app's table hears a key wherever it is pressed. They
// reach the editor through Editor.find() (index.ts), which is `find()`
// here. So of @codemirror/search's own keymap (searchKeymap) only Escape
// is bound in the editor, by `findAndReplace()`: with the others bound
// there too, a key pressed in the text would run twice, once by each.
// Left out with them: Mod-Alt-g (go to line), since AltGr is Ctrl+Alt on
// Windows and types characters on many layouts, and Mod-Shift-l and Mod-d
// (select every match, select the next occurrence), which the app's table
// doesn't have. In the panel's fields, Enter goes to the next match and
// Shift+Enter to the previous one, and in the replace field Enter replaces,
// as in CodeMirror's panel and VS Code's.
//
// Opening. `find(view, "find")` opens the panel with the focus in the find
// field, and `"replace"` in the replace field; with the panel open already
// they only move the focus there. The find field's text is selected, so
// typing replaces it. What the panel searches for, when it opens:
// - the main selection, if it is not empty and all on one line (and no
//   longer than SEED_MAX): as text, so with the regular expression option
//   on, its special characters are escaped. CodeMirror's own rule takes a
//   selection over several lines too, which a one-line field can't hold;
// - otherwise the query last used, in any editor: the app has one find,
//   as VS Code has, so a word looked for in one tab is there to look for
//   in the next, with the options as they were left.
// With the focus already in the panel, the selection is left alone: it is
// usually the match Enter last went to.
//
// The counter. To the right of the find field: the selected match's place
// among the matches and how many there are ("3 of 12"), "? of 12" while
// the selection is not one of them, as VS Code has it, "No results" for
// none, "Invalid pattern" for a regular expression that isn't one, and
// nothing for an empty find field until Replace or Replace All is pressed
// (see "Replacing"). It is a live region, so a screen reader says what it
// says. Counting reads the whole
// document, so it is never done in a keystroke's own task:
// - It starts PAUSE_MS after the last change to the query or the document,
//   and a change while it runs stops it and starts the wait again. Until
//   it finishes, the counter keeps what it showed.
// - It runs a piece at a time (`Count`), in slices of about SLICE_MS, each
//   a task of its own, so a key pressed meanwhile waits for one slice. A
//   piece is whole lines: see `Count` for why the pieces find what one
//   pass would.
// - It stops at CAP matches: past that the counter shows "1,000+", in VS
//   Code's format (whose own limit is 19,999) at Firefox's limit. The cap
//   is only the counter's: Next, Previous and Replace All are CodeMirror's
//   commands, which read the document themselves.
// - Moving between matches counts nothing: the counter keeps the matches
//   it found (CAP at most), and looks the selection up among them.
// Only an open panel counts: a closed one is not there at all, so a
// keystroke with find closed does none of this.
//
// Next and previous. CodeMirror's findNext and findPrevious read the
// document from the selection until they come to a match, round its ends:
// in the 5 MB benchmark file that is a quarter of a second in the key's
// own task when the nearest match is far off or there is none (a plain
// search read 5 MB in 240 to 290 ms in Chromium 156 and 130 to 260 ms in
// WebKit 27.2, probe script, 2026-11-24), and a key held down queues one
// such read after another. So Enter, Shift+Enter, the Previous and Next
// buttons and Editor.find()'s "next" and "previous" go by the count
// instead (`FindPanel.go`): to the first counted match that starts at or
// after the selection's end, or the last that ends at or before its start,
// round the ends, which is where those commands go. That is a lookup, not
// a read. If the count isn't done, the step waits for it, and the count
// starts at once rather than after its pause: in a document of ordinary
// size it is done within the key's own task. Past CAP the count doesn't
// have every match, so there the step is CodeMirror's command, which does;
// with that many matches the next is rarely far. The two differ in one
// case: with the caret inside a match of a text that overlaps itself (`aa`
// in `aaaa`), CodeMirror's commands can stop at a match the highlighter
// and the count leave out; the count's never do. For any of this the panel
// has to be there, so "next" and "previous" open it if it is closed.
//
// Not cut into pieces: one very long line, and a regular expression that
// can match across lines (one with `\n` or `\W`: see "The query"; which
// CodeMirror reads from a copy of the text it grows as it goes). That one
// is counted with one cursor, which can be left only between matches, so a
// pattern with no match in a long document is one task for the whole of
// it.
//
// Replacing. Replace and Replace All, from their buttons and from Enter in
// the replace field, do nothing while the find field is empty or holds a
// regular expression that isn't one, and the counter says why at once:
// "Find is empty" until the query changes, or "Invalid pattern". (Beside
// the find field, which is what has to change; the replace row has no room
// for more at 800 px.) CodeMirror's commands would instead make the
// editor's selection the query and empty the replace field, so that the
// next press deleted what it found. Straight after a Replace or
// Replace All that changed the text, with the focus still in the panel,
// the editor's undo and redo keys (Ctrl+Z; Ctrl+Y and Ctrl+Shift+Z; Cmd on
// macOS) undo and redo the text, as they would in it. Typing in either
// field ends that: from then on, in a field, they are the field's own, as
// they were. On a button or a box, where the webview has nothing to undo,
// they are always the text's. Leaving the panel ends it too, but for the
// window's menus (see "Edit's items"). No key is added: these are the
// editor's own (src/editor/codemirror.ts).
//
// Edit's items. The window's Edit menu (src/AppMenus.tsx) runs Undo, Redo
// and Select all through Editor.edit() once it has given the focus back to
// where it was. With it in one of the panel's fields they act where their
// keys would (`fieldEdit`): Select all selects the field's text, and Undo
// and Redo are the field's own, but straight after a Replace, as above,
// when they are the text's. The menus' visit doesn't end that: they have
// the focus only while they are open, and give it back. Should a press
// with a menu open put the focus elsewhere first, coming back to the panel
// from there ends it, as leaving does.
//
// A field's own undo is the webview's, which a page reaches only through
// `document.execCommand`, and the webview keeps one list of undo steps for
// the whole page, the text's typing included: CodeMirror lets the webview
// type into its lines, and reads back what changed. Ctrl+Z gives a step of
// the text's to CodeMirror's history, through its `beforeinput` event, but
// in Chromium `execCommand("undo")` fires none, and undoes the step in the
// lines' elements behind CodeMirror's back, which can take out characters
// the history never would. So Edit's Undo runs it only while the field's
// own edit is known to be the list's last step (`ownUndo`), and Redo only
// while the field's undone edit is the last on the redo list (`ownRedo`).
// Otherwise they are disabled (Editor.history()) and do nothing, where
// Ctrl+Z in the field would undo the text's typing: the menu never changes
// the text from a field. Each edit's `input` event says where it was made
// (`heard`). The field's run of edits is known to be over once its text is
// back to what it was before the run began, as it is when every step of
// the run is undone; a step that left the text as it was ends the run
// early, which only disables Undo sooner. Typing anywhere else, an undo or
// a redo anywhere else, or the panel setting the field's text, forgets
// what was known.
//
// Reuse check (2026-11-24). @codemirror/search: used, as above. Its panel
// was tried first and is what this one copies, part for part. VS Code
// (MIT; src/vs/editor/contrib/find/browser/findWidget.ts and findModel.ts)
// for the counter's wording and its "+" past a limit; no code taken.
// MarkText's packages/desktop (MIT) has a search bar for Muya
// (src/renderer/src/components/search/index.vue) with a counter of its
// own, built on Muya's search, which finds matches by rendering them: for
// another engine, nothing to take. Line by line (2026-11-26): CodeMirror has no
// option to read a pattern a line at a time, nor a cursor that does so for
// any pattern (its line cursor is chosen by the pattern's text), and a
// `test` on the query can't stand in, since its cursor across lines stops
// at the first match a test turns down; so `lineMatches` is that line
// cursor's way of reading, written again, and `LineQuery` the parts of its
// RegExpQuery that use it (both @codemirror/search 6.7.2, MIT). VS Code,
// as above, for the rules. Exact letters (2026-12-02): @codemirror/search's
// cursor has no way to compare text without NFKD, and its `test` option,
// which sees each match, is how it lets a user turn matches down, so that
// is what `exactly` is; the characters' ends are @codemirror/state's
// findClusterBreak, by which the caret moves.
import { isolateHistory, redo, undo } from "@codemirror/commands";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import {
  CharCategory,
  EditorSelection,
  EditorState,
  type Extension,
  findClusterBreak,
  type Line,
  type SelectionRange,
  type StateCommand,
  type Text,
} from "@codemirror/state";
import {
  type Command,
  EditorView,
  keymap,
  type Panel,
  runScopeHandlers,
  type ViewUpdate,
} from "@codemirror/view";

/** What Editor.find() can be asked for (index.ts). */
export type FindAction = "find" | "replace" | "next" | "previous";

/** The most matches the counter counts. Past it, it shows "1,000+". */
export const CAP = 1000;
/** How long after a change to the query or the document a count starts, in ms. */
const PAUSE_MS = 200;
/** The longest one slice of a count aims to run, in ms. */
const SLICE_MS = 3;
/** How long one piece of a slice aims to take, in ms: `Count` sizes them. */
const PIECE_MS = 1.5;
/** A piece's length, in characters: the first one's, and the limits. */
const FIRST_PIECE = 8_000;
const SMALLEST_PIECE = 2_000;
const LARGEST_PIECE = 500_000;
/** The longest selection that becomes the query as the panel opens. */
const SEED_MAX = 1000;
/** How much of a match's line, either side of it, a screen reader is told. */
const ANNOUNCED = 30;

/**
 * The scroll that brings a match into view: CodeMirror's own, which moves
 * only as far as it must, with two lines of the text beyond the match
 * where it has 5 px.
 */
const reveal = (range: SelectionRange, view: EditorView) =>
  EditorView.scrollIntoView(range, {
    y: "nearest",
    yMargin: 2 * view.defaultLineHeight,
  });

/** A match: where it starts and ends in the document. */
interface Match {
  from: number;
  to: number;
}

/**
 * Whether `a` and `b` find the same matches: the same text and options,
 * whatever each replaces with.
 */
const sameSearch = (a: SearchQuery, b: SearchQuery) =>
  a.search === b.search &&
  a.caseSensitive === b.caseSensitive &&
  a.wholeWord === b.wholeWord &&
  a.regexp === b.regexp &&
  a.literal === b.literal;

/**
 * Whether `pattern`, a regular expression, is matched across lines (see
 * "The query"): VS Code's `isMultilineRegexSource`, which looks for a line
 * break, `\n`, `\r` or `\W`, and passes over whatever a backslash escapes,
 * so `\\n` is a backslash and an `n`. Any other pattern is matched a line
 * at a time, and no match of it holds a line break.
 */
function acrossLines(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "\n") return true;
    if (pattern[i] === "\\") {
      i++;
      if (pattern[i] === "n" || pattern[i] === "r" || pattern[i] === "W") return true;
    }
  }
  return false;
}

/**
 * Whether CodeMirror's cursor reads `pattern` across lines:
 * @codemirror/search 6.7.2's own test (RegExpCursor's constructor), which
 * picks its cursor. It says yes to every pattern `acrossLines` does, and
 * to `\s`, `\D` and `[^` as well, wherever they are.
 */
const codeMirrorAcrossLines = (pattern: string) =>
  /\\[sWDnr]|\n|\r|\[\^/.test(pattern);

/** The flags CodeMirror's cursors give a pattern, and `i` to ignore case. */
const FLAGS = "gmu";
/** How far back at a time Previous looks: CodeMirror's `FindPrev.ChunkSize`. */
const BACK_CHUNK = 10_000;
/** How far round the drawn lines the highlighter looks: its `RegExp.HighlightMargin`. */
const HIGHLIGHT_MARGIN = 250;

/** A regular expression's match, as CodeMirror's cursors give one. */
interface PatternMatch {
  from: number;
  to: number;
  /** Always true: CodeMirror's commands replace only a match that is. */
  precise: true;
  match: RegExpExecArray;
}

/** The whole character (grapheme) just before `index` in `text`, and just after it. */
const charBefore = (text: string, index: number) =>
  text.slice(findClusterBreak(text, index, false), index);
const charAfter = (text: string, index: number) =>
  text.slice(index, findClusterBreak(text, index));

/**
 * The whole-word test for a regular expression's match: CodeMirror's
 * (@codemirror/search 6.7.2, `regexpWordTest`), which looks at the
 * characters either side of each end of the match, in the line it is in.
 */
const wordTest =
  (categorize: (char: string) => CharCategory) =>
  ({ index, input, 0: found }: RegExpExecArray) => {
    const end = index + found.length;
    const word = (char: string) => categorize(char) === CharCategory.Word;
    return (
      !found.length ||
      ((!word(charBefore(input, index)) || !word(charAfter(input, index))) &&
        (!word(charAfter(input, end)) || !word(charBefore(input, end))))
    );
  };

/**
 * `offset` in `line`, moved past the second half of a surrogate pair, as
 * CodeMirror's cursors move a position (`toCharEnd`).
 */
function charEnd(line: string, offset: number): number {
  while (offset < line.length) {
    const code = line.charCodeAt(offset);
    if (code < 0xdc00 || code >= 0xe000) break;
    offset++;
  }
  return offset;
}

/**
 * `query`'s matches, a regular expression's, from `from` to `to` in
 * `state`'s document, read a line at a time whatever the pattern: the way
 * @codemirror/search 6.7.2's line cursor (`RegExpCursor`) reads, which
 * that package uses only for a pattern its test says holds no line break.
 * Each line is matched by itself, cut at `to`, and the first line from
 * `from` on, so `^` and a look-behind still see the line's start. After an
 * empty match the next is looked for a character on (never between the
 * halves of a surrogate pair), and an empty match where the last match
 * ended is passed over.
 */
export function* lineMatches(
  query: SearchQuery,
  state: EditorState,
  from: number,
  to: number,
): Generator<PatternMatch, void, undefined> {
  const { doc } = state;
  const re = new RegExp(query.search, FLAGS + (query.caseSensitive ? "" : "i"));
  const isWord = query.wholeWord
    ? wordTest(state.charCategorizer(state.selection.main.head))
    : null;
  /** `pos`, moved past the second half of a surrogate pair. */
  const whole = (pos: number, start: number, line: string) => {
    if (pos - start <= line.length) return start + charEnd(line, pos - start);
    // Past the line's end: the next line's start, or the document's end.
    if (pos >= doc.length) return pos;
    const next = doc.lineAt(pos);
    return next.from + charEnd(next.text, pos - next.from);
  };
  const first = doc.lineAt(from);
  const lines = doc.iterLines(first.number);
  let start = first.from;
  /** Where the next match may start. */
  let pos = whole(from, start, first.text);
  /** Where the last match given ended. */
  let last = -1;
  for (lines.next(); !lines.done && start <= to; lines.next()) {
    const line = lines.value;
    const text = start + line.length > to ? line.slice(0, to - start) : line;
    pos = Math.max(pos, start);
    while (pos <= to) {
      re.lastIndex = pos - start;
      const match = re.exec(text);
      if (!match) break;
      const matchFrom = start + match.index;
      const matchTo = matchFrom + match[0].length;
      pos = whole(matchTo + (matchFrom === matchTo ? 1 : 0), start, line);
      if ((matchFrom < matchTo || matchFrom > last) && (!isWord || isWord(match))) {
        last = matchTo;
        yield { from: matchFrom, to: matchTo, precise: true, match };
      }
      // An empty match at the line's end: the next is in the next line.
      if (matchFrom === start + text.length) break;
    }
    start += line.length + 1;
  }
}

/**
 * What @codemirror/search's state makes of a query and keeps (its
 * `QueryType`, which it doesn't export): the parts its commands and its
 * highlighter call.
 */
interface QueryType {
  readonly spec: SearchQuery;
  nextMatch(state: EditorState, curFrom: number, curTo: number): PatternMatch | null;
  prevMatch(state: EditorState, curFrom: number, curTo: number): PatternMatch | null;
  getReplacement(match: PatternMatch): string;
  matchAll(state: EditorState, limit: number): PatternMatch[] | null;
  highlight(
    state: EditorState,
    from: number,
    to: number,
    add: (from: number, to: number) => void,
  ): void;
}

/**
 * SearchQuery's own `create`, which makes its QueryType: @codemirror/search
 * calls it for each query put in the editor's state. It is internal to the
 * package, so not in its types.
 */
const createType = (
  SearchQuery.prototype as unknown as {
    create: (this: SearchQuery) => QueryType;
  }
).create;

/** The first of `matches`, or null. */
function firstOf(matches: Iterator<PatternMatch>): PatternMatch | null {
  const next = matches.next();
  return next.done ? null : next.value;
}

/**
 * The QueryType of a regular expression read a line at a time by this
 * file: @codemirror/search 6.7.2's `RegExpQuery`, step for step, with
 * `lineMatches` for its cursor. A replacement is made by CodeMirror's own
 * RegExpQuery for the same query (`own`), with its groups.
 */
class LineQuery implements QueryType {
  readonly spec: SearchQuery;
  private readonly own: QueryType;

  constructor(spec: SearchQuery, own: QueryType) {
    this.spec = spec;
    this.own = own;
  }

  private matches(state: EditorState, from: number, to: number) {
    return lineMatches(this.spec, state, from, to);
  }

  nextMatch(state: EditorState, curFrom: number, curTo: number) {
    return (
      firstOf(this.matches(state, curTo, state.doc.length)) ??
      firstOf(this.matches(state, 0, curFrom))
    );
  }

  /** The last match from `from` to `to`, read in ever larger pieces back from `to`. */
  private prevMatchInRange(state: EditorState, from: number, to: number) {
    for (let size = 1; ; size++) {
      const start = Math.max(from, to - size * BACK_CHUNK);
      let found: PatternMatch | null = null;
      for (const match of this.matches(state, start, to)) found = match;
      if (found && (start === from || found.from > start + 10)) return found;
      if (start === from) return null;
    }
  }

  prevMatch(state: EditorState, curFrom: number, curTo: number) {
    return (
      this.prevMatchInRange(state, 0, curFrom) ??
      this.prevMatchInRange(state, curTo, state.doc.length)
    );
  }

  getReplacement(match: PatternMatch) {
    return this.own.getReplacement(match);
  }

  matchAll(state: EditorState, limit: number) {
    const found: PatternMatch[] = [];
    for (const match of this.matches(state, 0, state.doc.length)) {
      if (found.length >= limit) return null;
      found.push(match);
    }
    return found;
  }

  highlight(
    state: EditorState,
    from: number,
    to: number,
    add: (from: number, to: number) => void,
  ) {
    const start = Math.max(0, from - HIGHLIGHT_MARGIN);
    const end = Math.min(to + HIGHLIGHT_MARGIN, state.doc.length);
    for (const match of this.matches(state, start, end)) add(match.from, match.to);
  }
}

/**
 * Whether `at` in `text`, a line, is between two characters, where the
 * caret can be: not inside a character made of several code points, such
 * as a letter and the accent after it, or an emoji and its joiner.
 * @codemirror/state's findClusterBreak, by which the caret moves, says
 * where each character ends.
 */
function between(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return true;
  // Quick, for most text: below U+0300 there is no accent, joiner, flag or
  // half of a surrogate pair, nothing that joins two code points.
  if (text.charCodeAt(at - 1) < 0x300 && text.charCodeAt(at) < 0x300) return true;
  return findClusterBreak(text, findClusterBreak(text, at, false)) === at;
}

/**
 * `text` in lower case a code point at a time, as @codemirror/search's
 * cursor lowers the document, each code point by itself. That is
 * `toLowerCase` on the whole but for the capital sigma, the one letter
 * whose lower case depends on the letters around it: `ς` at a word's end,
 * `σ` elsewhere. By itself it is `σ`. Lowered on the whole, the `ΚΟΣ` of
 * `ΚΟΣΜΟΣ` would be `κος`, not the `κοσ` that found it.
 */
const lowerEach = (text: string) => text.replace(/Σ/g, "σ").toLowerCase();

/**
 * The test a plain search's match has to pass (see "Exact letters"), for
 * SearchQuery's `test` option: `match`, the text from `from` to `to`, is
 * `search`'s letters, with upper and lower case alike unless
 * `caseSensitive`; and it starts and ends between two characters. Letters
 * are compared after `normalize("NFD")`, so an accented letter is the same
 * whether stored as one code point or two; @codemirror/search's own
 * comparison, after NFKD, also takes a ligature as its letters and `²` as
 * `2`, which this doesn't. Case is folded as that comparison folds it:
 * `search` lowered as a whole, and `match`, document text, a code point at
 * a time (`lowerEach`).
 */
function exactly(search: string, caseSensitive: boolean) {
  const split = search.normalize("NFD");
  const folded = caseSensitive ? split : split.toLowerCase();
  // The line of the last end looked at, and the document it is a line of:
  // a cursor's matches come in order, many to a line.
  let doc: Text | null = null;
  let line: Line | null = null;
  const at = (state: EditorState, pos: number) => {
    if (state.doc !== doc || !line || pos < line.from || pos > line.to) {
      doc = state.doc;
      line = doc.lineAt(pos);
    }
    return between(line.text, pos - line.from);
  };
  return (match: string, state: EditorState, from: number, to: number) => {
    if (match !== search) {
      const letters = match.normalize("NFD");
      if ((caseSensitive ? letters : lowerEach(letters)) !== folded) return false;
    }
    return at(state, from) && at(state, to);
  };
}

/** What the panel's query is made of. */
export interface QuerySpec {
  search: string;
  replace?: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regexp?: boolean;
}

/**
 * The panel's query: see "The query". A regular expression is not
 * `literal`, so its replacement's `\n`, `\t` and `\\` are read, and plain
 * text is, so both its fields are as typed. A regular expression that
 * CodeMirror would read across lines and VS Code wouldn't is read a line
 * at a time by this file: in the editor's search state, which
 * @codemirror/search makes from `create()`, and in `getCursor()`, which
 * the count reads. Plain text finds exact letters only, by its `test`
 * (see "Exact letters").
 */
export class Query extends SearchQuery {
  /** Whether this file reads it a line at a time, rather than CodeMirror. */
  private readonly lineOnly: boolean;

  constructor(spec: QuerySpec) {
    super({
      search: spec.search,
      replace: spec.replace,
      caseSensitive: spec.caseSensitive,
      wholeWord: spec.wholeWord,
      regexp: spec.regexp,
      literal: !spec.regexp,
      test: spec.regexp
        ? undefined
        : exactly(spec.search, Boolean(spec.caseSensitive)),
    });
    this.lineOnly =
      this.regexp &&
      this.valid &&
      !acrossLines(this.search) &&
      codeMirrorAcrossLines(this.search);
  }

  /**
   * SearchQuery's own comparison compares `test` too, which is one of its
   * own for each plain query: but it is made from the rest, so two queries
   * that are the same in the rest are the same query.
   */
  eq(other: SearchQuery): boolean {
    return other instanceof Query
      ? sameSearch(this, other) && this.replace === other.replace
      : super.eq(other);
  }

  getCursor(state: EditorState | Text, from = 0, to?: number) {
    if (!this.lineOnly) return super.getCursor(state, from, to);
    const whole =
      "doc" in state ? state : EditorState.create({ doc: state });
    return lineMatches(this, whole, from, to ?? whole.doc.length);
  }

  /** For @codemirror/search's state: see the class's comment. */
  create(): QueryType {
    const own = createType.call(this);
    return this.lineOnly ? new LineQuery(this, own) : own;
  }
}

/**
 * `query` as the panel's query. CodeMirror makes queries of its own: one
 * for a new editor's state, and one when its command opens the panel.
 */
const ours = (query: SearchQuery): Query =>
  query instanceof Query ? query : new Query(query);

/**
 * A count of `query`'s matches in `state`'s document, made a piece at a
 * time: run() goes on for about as long as it is given, until `done`.
 * `found` is then the matches in order, CAP at most, and `capped` whether
 * there are more. It counts what one pass of CodeMirror's cursor over the
 * whole document would (`SearchQuery.getCursor`), which is also what the
 * highlighter marks and what Replace All replaces.
 *
 * A piece is whole lines, about `size` characters of them, read with a
 * cursor of its own. That finds what one cursor would, because no match
 * crosses a line break and both of CodeMirror's cursors read a line at a
 * time: a plain search's text is one line (the panel's field holds no
 * line break, and the query is `literal`, so `\n` is not one), and a
 * regular expression that could match a line break is told apart
 * (`acrossLines`). A piece that started inside a line would differ: the
 * whole-word test looks at the character before a match only within the
 * text the cursor has read. So a line is never cut, and one very long line
 * is one piece, however long it takes.
 *
 * A query that can match across lines has one cursor for the whole
 * document, left between matches when the time is up.
 *
 * `size` follows the time the last piece took, towards PIECE_MS.
 * e2e/find.spec.ts compares the pieces' count with one pass's.
 */
export class Count {
  readonly found: Match[] = [];
  capped = false;
  done = false;
  /** Whether a match can cross a line break: one cursor, not pieces. */
  private readonly whole: boolean;
  private pos = 0;
  private size: number;
  private cursor: Iterator<Match> | null = null;
  readonly state: EditorState;
  readonly query: SearchQuery;

  constructor(state: EditorState, query: SearchQuery, firstPiece = FIRST_PIECE) {
    this.state = state;
    this.query = query;
    this.size = firstPiece;
    this.whole = query.regexp
      ? acrossLines(query.search)
      : !query.literal || /[\n\r]/.test(query.search);
    if (!query.valid) this.done = true;
  }

  /**
   * Count on for about `ms`, a piece at a time. With `fixedSize`, every
   * piece is as long as the first, for a test of where pieces end.
   */
  run(ms: number, fixedSize = false) {
    const until = performance.now() + ms;
    while (!this.done) {
      const start = performance.now();
      this.piece(until);
      const now = performance.now();
      if (!fixedSize) {
        // A clock that reads the same twice (WebKit's ticks once a
        // millisecond) says only that the piece was quick.
        const took = Math.max(now - start, 0.25);
        this.size = Math.round(
          Math.min(
            LARGEST_PIECE,
            Math.max(SMALLEST_PIECE, (this.size * PIECE_MS) / took),
          ),
        );
      }
      if (now >= until) break;
    }
  }

  /** Note a match. False once there are more than CAP, which ends the count. */
  private add({ from, to }: Match): boolean {
    if (this.found.length === CAP) {
      this.capped = true;
      this.done = true;
      return false;
    }
    this.found.push({ from, to });
    return true;
  }

  private piece(until: number) {
    if (this.whole) {
      this.cursor ??= this.query.getCursor(this.state);
      for (;;) {
        const next = this.cursor.next();
        if (next.done) {
          this.done = true;
          return;
        }
        if (!this.add(next.value) || performance.now() >= until) return;
      }
    }
    const { doc } = this.state;
    const to = doc.lineAt(Math.min(doc.length, this.pos + this.size)).to;
    const cursor = this.query.getCursor(this.state, this.pos, to);
    for (let next = cursor.next(); !next.done; next = cursor.next())
      if (!this.add(next.value)) return;
    this.pos = to + 1;
    if (to >= doc.length) this.done = true;
  }
}

/** `n` with a comma between its thousands: the counter's "1,000+". */
const grouped = (n: number) => n.toLocaleString("en-US");

/**
 * What the counter shows for a finished count: the place among `found` of
 * the match from `from` to `to`, the selection, and how many there are.
 */
export function counted(
  found: readonly Match[],
  capped: boolean,
  from: number,
  to: number,
): string {
  if (found.length === 0) return "No results";
  // `found` is in order, and no two matches start at the same place.
  let low = 0;
  let high = found.length - 1;
  let at = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (found[mid].from === from) {
      if (found[mid].to === to) at = mid;
      break;
    }
    if (found[mid].from < from) low = mid + 1;
    else high = mid - 1;
  }
  const total = capped ? `${grouped(CAP)}+` : grouped(found.length);
  return `${at < 0 ? "?" : grouped(at + 1)} of ${total}`;
}

/**
 * The query last used, in any editor: what a panel opens with (see
 * "Opening"). Null until there is one.
 */
let lastQuery: Query | null = null;

/**
 * What the counter says for a query that can't be looked for: a pattern
 * that isn't one, and once Replace or Replace All is pressed, an empty
 * find field.
 */
const INVALID = "Invalid pattern";
const EMPTY = "Find is empty";

/** Each view's panel, while it is open. */
const panels = new WeakMap<EditorView, FindPanel>();

/** Every panel's find and replace fields. */
const FIELDS = new WeakSet<EventTarget>();
/** Each field's text as last known: after its last edit, or as its panel set it. */
const known = new WeakMap<HTMLInputElement, string>();
/** A field, and its text as it was before a run of its own edits. */
interface Run {
  readonly field: HTMLInputElement;
  readonly before: string;
}
/**
 * The field whose own edit is known to be the last step on the webview's
 * undo list, and its text before that run of its edits. See "Edit's items".
 */
let ownUndo: Run | null = null;
/**
 * The field whose own undone edit is known to be the last step on the
 * webview's redo list, and its text before those undos.
 */
let ownRedo: Run | null = null;
let hearing = false;

/** Keep `ownUndo` and `ownRedo` as each edit says. See "Edit's items". */
function heard(e: Event) {
  // A box's `input` is a plain Event: no text changed.
  if (!(e instanceof InputEvent)) return;
  const target = e.composedPath()[0];
  const field = target instanceof HTMLInputElement && FIELDS.has(target) ? target : null;
  const undoing = e.inputType === "historyUndo";
  const redoing = e.inputType === "historyRedo";
  if (e.type === "beforeinput") {
    // A step that isn't a field's, undone or redone: the text's, which
    // CodeMirror takes, and which WebKit moves to the other list though
    // CodeMirror cancels it, with no `input` after.
    if ((undoing || redoing) && !field) ownUndo = ownRedo = null;
    return;
  }
  if (!field) {
    ownUndo = ownRedo = null;
    return;
  }
  const before = known.get(field) ?? "";
  known.set(field, field.value);
  if (undoing) {
    // The step undone is the redo list's last now. The undo list's is
    // still the field's until its text is back to before the run.
    if (ownRedo?.field !== field) ownRedo = { field, before };
    if (ownUndo?.field !== field || field.value === ownUndo.before) ownUndo = null;
  } else if (redoing) {
    if (ownUndo?.field !== field) ownUndo = { field, before };
    if (ownRedo?.field !== field || field.value === ownRedo.before) ownRedo = null;
  } else {
    // An edit of its own: a new step, which empties the redo list.
    if (ownUndo?.field !== field) ownUndo = { field, before };
    ownRedo = null;
  }
}

/** Hear every edit on the page, from the first panel on. */
function hear() {
  if (hearing) return;
  hearing = true;
  window.addEventListener("beforeinput", heard, true);
  window.addEventListener("input", heard, true);
}

/** Set `field`'s text: what was known of its own edits goes. */
function setText(field: HTMLInputElement, text: string) {
  if (field.value === text) return;
  field.value = text;
  known.set(field, text);
  if (ownUndo?.field === field) ownUndo = null;
  if (ownRedo?.field === field) ownRedo = null;
}

/** Whether `node` is in the window's menus (src/MenuBar.tsx). */
const inMenus = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest('[role="menubar"]') != null;

/**
 * `made`, with `attrs` set on it and `children` in it. Each element is
 * made where it is used, by a name written there: nothing in src/editor/
 * makes an element by a name from anywhere else (e2e/
 * livePreviewHtmlSafety.spec.ts).
 */
function dressed<E extends HTMLElement>(
  made: E,
  attrs: Record<string, string>,
  ...children: (Node | string)[]
): E {
  for (const [name, value] of Object.entries(attrs))
    made.setAttribute(name, value);
  made.append(...children);
  return made;
}

/** The panel: see the top of this file. */
class FindPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  readonly searchField: HTMLInputElement;
  readonly replaceField: HTMLInputElement;
  private readonly caseBox: HTMLInputElement;
  private readonly wordBox: HTMLInputElement;
  private readonly regexpBox: HTMLInputElement;
  private readonly counter: HTMLElement;
  /**
   * Whether Replace or Replace All was pressed with the find field empty,
   * since the query last changed: the counter says so. See "Replacing".
   */
  private emptyPressed = false;
  /**
   * Whether the last edit made from the panel was a Replace or Replace All
   * that changed the text, with no typing in its fields since and the
   * focus not gone from it: undo and redo in a field are then the text's.
   * See "Replacing".
   */
  private replaced = false;
  /** The query the fields show. */
  private query: SearchQuery;
  /** The count: the one running, or the last one finished. */
  private count: Count | null = null;
  /** The wait before a count, or between two slices of one. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The steps asked for while the count wasn't done, to take when it is:
   * one more for each Next, one fewer for each Previous.
   */
  private steps = 0;
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    this.query = getSearchQuery(view.state);
    const field = (name: string, label: string) =>
      dressed(document.createElement("input"), {
        type: "text",
        name,
        class: "md-find-field",
        placeholder: label,
        "aria-label": label,
        autocomplete: "off",
        autocapitalize: "off",
        spellcheck: "false",
        // No form of the page's is this field's.
        form: "",
      });
    const box = (name: string) =>
      dressed(document.createElement("input"), {
        type: "checkbox",
        name,
        form: "",
      });
    const button = (name: string, text: string, run: Command) => {
      const made = dressed(
        document.createElement("button"),
        { type: "button", name },
        text,
      );
      made.addEventListener("click", () => {
        // WebKit on macOS gives a clicked button no focus, and takes it
        // from the field that had it: give it to the button, as the other
        // webviews do, so that the panel still hears the keys pressed
        // next (undo and redo after a Replace, Escape).
        if (!this.dom.contains(view.root.activeElement)) made.focus();
        run(view);
      });
      return made;
    };
    const option = (input: HTMLInputElement, text: string, title?: string) =>
      dressed(
        document.createElement("label"),
        title === undefined ? {} : { title },
        input,
        text,
      );
    const row = (...children: Node[]) =>
      dressed(
        document.createElement("div"),
        { class: "md-find-row" },
        ...children,
      );
    this.searchField = field("search", "Find");
    // What CodeMirror's commands look for, to select the field's text.
    this.searchField.setAttribute("main-field", "true");
    this.replaceField = field("replace", "Replace");
    this.caseBox = box("case");
    this.wordBox = box("word");
    this.regexpBox = box("regexp");
    // A live region, so a screen reader says the count. Not `role=status`:
    // the app's own status line is the window's one status.
    this.counter = dressed(document.createElement("span"), {
      class: "md-find-count",
      "aria-live": "polite",
    });
    const close = button("close", "×", closeSearchPanel);
    close.setAttribute("aria-label", "Close");
    this.dom = dressed(
      document.createElement("div"),
      { class: "md-find", role: "search", "aria-label": "Find and replace" },
      row(
        this.searchField,
        this.counter,
        button("previous", "Previous", () => this.go(-1)),
        button("next", "Next", () => this.go(1)),
        close,
      ),
      row(
        this.replaceField,
        button("replace", "Replace", () => this.replace(false)),
        button("replaceAll", "Replace All", () => this.replace(true)),
        dressed(
          document.createElement("span"),
          { class: "md-find-options" },
          option(this.caseBox, "Match case"),
          option(this.wordBox, "Whole word"),
          option(this.regexpBox, "Regex", "Regular expression"),
        ),
      ),
    );
    for (const input of [this.searchField, this.replaceField]) FIELDS.add(input);
    hear();
    this.show(this.query);
    // Typing in a field, the field's own undo and redo included, makes
    // those keys the field's again.
    const typed = () => {
      this.replaced = false;
      this.commit();
    };
    this.searchField.addEventListener("input", typed);
    this.replaceField.addEventListener("input", typed);
    for (const option of [this.caseBox, this.wordBox, this.regexpBox])
      option.addEventListener("change", () => this.commit());
    this.dom.addEventListener("keydown", (e) => this.keydown(e));
    // So does the focus going elsewhere: into the text, or to the toolbar.
    // Not the window losing it (no element has it then), nor a press on a
    // button WebKit doesn't give it to: the next key is still the panel's.
    // Nor the window's menus, which give it back; but coming back from
    // anywhere else, where they may have left it. See "Edit's items".
    const away = (to: EventTarget | null) => {
      if (to instanceof Node && !this.dom.contains(to) && !inMenus(to)) this.replaced = false;
    };
    this.dom.addEventListener("focusout", (e) => away(e.relatedTarget));
    this.dom.addEventListener("focusin", (e) => away(e.relatedTarget));
    panels.set(view, this);
    this.recount();
  }

  /** Put `query` in the fields. */
  private show(query: SearchQuery) {
    this.query = query;
    setText(this.searchField, query.search);
    setText(this.replaceField, query.replace);
    this.caseBox.checked = query.caseSensitive;
    this.wordBox.checked = query.wholeWord;
    this.regexpBox.checked = query.regexp;
  }

  /** Make what the fields hold the editor's query. */
  private commit() {
    const query = new Query({
      search: this.searchField.value,
      replace: this.replaceField.value,
      caseSensitive: this.caseBox.checked,
      wholeWord: this.wordBox.checked,
      regexp: this.regexpBox.checked,
    });
    if (query.eq(this.query)) return;
    this.query = query;
    lastQuery = query;
    // What Replace said goes at once; the count comes after its pause.
    if (this.emptyPressed) {
      this.emptyPressed = false;
      this.counter.textContent = "";
    }
    this.view.dispatch({ effects: setSearchQuery.of(query) });
  }

  /**
   * Replace, or with `all` Replace All: CodeMirror's command, if there is
   * something to look for. If there isn't, nothing changes, and the panel
   * says why. See "Replacing".
   */
  private replace(all: boolean): boolean {
    const { view } = this;
    const query = getSearchQuery(view.state);
    if (!query.valid) {
      // Said at once, whether or not the count has caught up.
      this.emptyPressed = !query.search;
      this.counter.textContent = query.search ? INVALID : EMPTY;
      return true;
    }
    const before = view.state.doc;
    (all ? replaceAll : replaceNext)(view);
    if (view.state.doc !== before) this.replaced = true;
    return true;
  }

  /**
   * Whether undo and redo, pressed in the panel with the focus on
   * `focused`, are the text's: straight after a Replace or Replace All, or
   * anywhere but in a field. See "Replacing".
   */
  historyIsText(focused: Element | null = this.view.root.activeElement): boolean {
    return this.replaced || !this.fieldOf(focused);
  }

  /** `focused`, if it is one of the panel's fields. */
  fieldOf(focused: Element | null): HTMLInputElement | null {
    if (focused === this.searchField) return this.searchField;
    return focused === this.replaceField ? this.replaceField : null;
  }

  private keydown(e: KeyboardEvent) {
    // A key that only ends a composition (an IME's Enter) is the IME's.
    if (e.isComposing || e.keyCode === 229) return;
    if (runScopeHandlers(this.view, e, "search-panel")) {
      e.preventDefault();
      return;
    }
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target === this.searchField) {
      e.preventDefault();
      this.go(e.shiftKey ? -1 : 1);
    } else if (e.target === this.replaceField && !e.shiftKey) {
      e.preventDefault();
      this.replace(false);
    }
  }

  update(update: ViewUpdate) {
    for (const tr of update.transactions)
      for (const effect of tr.effects)
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query))
          this.show(effect.value);
    if (
      update.docChanged ||
      !sameSearch(
        getSearchQuery(update.state),
        getSearchQuery(update.startState),
      )
    )
      this.recount();
    else if (update.selectionSet) this.say();
  }

  /**
   * Count again, once nothing has changed for PAUSE_MS. For a change to
   * the query or the document, which also drops any step still waiting
   * for the count: whoever asked for it has gone on to something else.
   */
  private recount() {
    clearTimeout(this.timer);
    this.count = null;
    this.steps = 0;
    this.timer = setTimeout(() => this.begin(), PAUSE_MS);
  }

  /** Start the count, with its first slice. */
  private begin() {
    clearTimeout(this.timer);
    this.count = new Count(this.view.state, getSearchQuery(this.view.state));
    this.slice();
  }

  /**
   * One slice of the count, and the next in a task of its own. When it is
   * done, the counter says so, and the steps that waited for it are taken.
   */
  private slice() {
    const { count } = this;
    if (!count) return;
    count.run(SLICE_MS);
    if (!count.done) {
      this.timer = setTimeout(() => this.slice(), 0);
      return;
    }
    this.say();
    const steps = this.steps;
    this.steps = 0;
    for (let taken = 0; taken < Math.abs(steps); taken++)
      this.step(steps > 0 ? 1 : -1);
  }

  /** The count, if it is done, and of this document and this query. */
  private counted(): Count | null {
    const { count, view } = this;
    return count?.done &&
      count.state.doc === view.state.doc &&
      sameSearch(count.query, getSearchQuery(view.state))
      ? count
      : null;
  }

  /**
   * Go to the next match (1) or the previous one (-1): see "Next and
   * previous" at the top of this file. If the count isn't done, the step
   * waits for it, and the count starts now rather than after its pause.
   */
  go(step: 1 | -1): boolean {
    if (this.counted()) this.step(step);
    else {
      this.steps += step;
      if (!this.count || this.count.done) this.begin();
    }
    return true;
  }

  /** Take one step, with the count done. */
  private step(step: 1 | -1) {
    const { view } = this;
    const count = this.counted();
    if (!count) return;
    const { found } = count;
    // More matches than were counted: CodeMirror's commands find the one
    // to go to in the document.
    if (count.capped) {
      (step > 0 ? findNext : findPrevious)(view);
      return;
    }
    if (found.length === 0) return;
    const { from, to } = view.state.selection.main;
    // `found` is in order and no two overlap, so their ends are in order
    // too. Next: the first match that starts at the selection's end or
    // after it. Previous: the last that ends at its start or before it.
    let low = 0;
    let high = found.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (step > 0 ? found[mid].from < to : found[mid].to <= from) low = mid + 1;
      else high = mid;
    }
    // Past either end of the document, round to the other.
    const match =
      step > 0
        ? (found[low] ?? found[0])
        : (found[low - 1] ?? found[found.length - 1]);
    if (match.from === from && match.to === to) return;
    const selection = EditorSelection.single(match.from, match.to);
    const line = view.state.doc.lineAt(match.from);
    view.dispatch({
      selection,
      effects: [
        reveal(selection.main, view),
        // For a screen reader, as CodeMirror's commands say it.
        EditorView.announce.of(
          `${view.state.phrase("current match")}. ${line.text.slice(
            Math.max(0, match.from - line.from - ANNOUNCED),
            match.to - line.from + ANNOUNCED,
          )} ${view.state.phrase("on line")} ${line.number}.`,
        ),
      ],
      userEvent: "select.search",
    });
    // As those commands do: typing in the find field replaces its text.
    if (view.root.activeElement === this.searchField) this.searchField.select();
  }

  /** Show the finished count, with the selection's place in it. */
  private say() {
    const count = this.counted();
    if (!count) return;
    const { query } = count;
    const { from, to } = this.view.state.selection.main;
    const text = !query.search
      ? this.emptyPressed
        ? EMPTY
        : ""
      : !query.valid
        ? INVALID
        : counted(count.found, count.capped, from, to);
    if (this.counter.textContent !== text) this.counter.textContent = text;
    this.searchField.setAttribute(
      "aria-invalid",
      String(Boolean(query.search) && !query.valid),
    );
  }

  destroy() {
    clearTimeout(this.timer);
    this.count = null;
    this.steps = 0;
    if (panels.get(this.view) === this) panels.delete(this.view);
  }
}

/**
 * The main selection's text, if it is to be the query as the panel opens
 * (see "Opening"): not empty, on one line, SEED_MAX characters at most.
 */
function seed(state: EditorState): string | null {
  const { from, to, empty } = state.selection.main;
  if (empty || to - from > SEED_MAX) return null;
  if (state.doc.lineAt(from).to < to) return null;
  return state.sliceDoc(from, to);
}

/** `text` as a regular expression that matches it and nothing else. */
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/**
 * `view`'s panel, opened if it was closed, looking for `query` then. The
 * focus stays where it is.
 */
function shown(view: EditorView, query: SearchQuery): FindPanel | null {
  const open = panels.get(view);
  if (open) return open;
  // CodeMirror's command opens it with a query of its own choosing: the
  // selection, over several lines too, or else the editor's last. Even one
  // that looks for the same is CodeMirror's, which reads a pattern by its
  // own rule, so it is always replaced.
  openSearchPanel(view);
  view.dispatch({ effects: setSearchQuery.of(ours(query)) });
  return panels.get(view) ?? null;
}

/** Open the panel, or go to it: see "Opening". */
function open(view: EditorView, field: "find" | "replace") {
  const was = panels.get(view);
  const inPanel = Boolean(was?.dom.contains(view.root.activeElement));
  const base = ours(
    was ? getSearchQuery(view.state) : (lastQuery ?? getSearchQuery(view.state)),
  );
  const text = inPanel ? null : seed(view.state);
  const query =
    text === null
      ? base
      : new Query({
          search: base.regexp ? escaped(text) : text,
          replace: base.replace,
          caseSensitive: base.caseSensitive,
          wholeWord: base.wholeWord,
          regexp: base.regexp,
        });
  const panel = shown(view, query);
  if (!panel) return;
  if (text !== null) lastQuery = query;
  if (!query.eq(getSearchQuery(view.state)))
    view.dispatch({ effects: setSearchQuery.of(query) });
  const input = field === "replace" ? panel.replaceField : panel.searchField;
  input.focus();
  input.select();
}

/**
 * Find and Replace's commands, for Editor.find() (index.ts): open the panel
 * at the find field or at the replace field, or go to the next or the
 * previous match, round the document's ends. Next and previous open the
 * panel too, if it is closed, leaving the focus where it is: with nothing
 * to look for yet, at the find field, as `"find"` does.
 */
export function find(view: EditorView, what: FindAction) {
  if (what === "find" || what === "replace") {
    open(view, what);
    return;
  }
  const query = getSearchQuery(view.state);
  if (!query.valid) {
    if (!query.search || !panels.has(view)) open(view, "find");
    return;
  }
  shown(view, query)?.go(what === "next" ? 1 : -1);
}

/**
 * Undo or redo, pressed in `view`'s panel: the text's, if they are (see
 * "Replacing"), with the webview's own prevented. Otherwise the field's
 * own, which the webview does.
 */
const panelHistory =
  (command: StateCommand): Command =>
  (view) => {
    if (!panels.get(view)?.historyIsText()) return false;
    command(view);
    return true;
  };

/**
 * Edit > Undo, Redo or Select all with the focus in a field of `view`'s
 * panel, for Editor.edit() (codemirror.ts): see "Edit's items". False if
 * the focus isn't in one, or undo and redo there are the text's.
 */
export function fieldEdit(view: EditorView, command: "undo" | "redo" | "selectAll"): boolean {
  const panel = panels.get(view);
  const field = panel?.fieldOf(view.root.activeElement);
  if (!panel || !field) return false;
  if (command === "selectAll") {
    field.select();
    return true;
  }
  if (panel.historyIsText(field)) return false;
  // Deprecated, but the one way a page can ask for the webview's own undo
  // and redo, which are the field's keys'.
  if ((command === "undo" ? ownUndo : ownRedo)?.field === field) document.execCommand(command);
  return true;
}

/**
 * Whether Edit > Undo and Redo would change anything with the focus on
 * `focused`, a field of `view`'s panel, for Editor.history()
 * (codemirror.ts): whether the field has an edit of its own to undo, and
 * one to redo. See "Edit's items". Null if `focused` isn't such a field,
 * or undo and redo there are the text's.
 */
export function fieldHistory(
  view: EditorView,
  focused: Element | null,
): { readonly undo: boolean; readonly redo: boolean } | null {
  const panel = panels.get(view);
  const field = panel?.fieldOf(focused);
  if (!panel || !field || panel.historyIsText(field)) return null;
  return { undo: ownUndo?.field === field, redo: ownRedo?.field === field };
}

/**
 * Each Replace and Replace All is an undo step of its own
 * (@codemirror/commands, isolateHistory). CodeMirror's history never joins
 * either to the change before it, but it joins typing to the change before
 * that when the two touch and come within half a second, with no move of
 * the caret between: a character typed over the next match straight after
 * a Replace (Escape, then the key), or beside a replacement after Replace
 * All, would be undone along with it. Both commands mark their transaction
 * `input.replace`, and nothing else in the editor does.
 */
const ownUndoStep = EditorState.transactionExtender.of((tr) =>
  tr.isUserEvent("input.replace")
    ? { annotations: isolateHistory.of("full") }
    : null,
);

/**
 * The panel's look, and the matches'. The colours are the page's theme's
 * (src/themes.css): the rules for `.cm-panels` and `.cm-searchMatch` have
 * the selectors of the base themes' rules they take the place of
 * (@codemirror/view's and @codemirror/search's, `&light …` and `&dark …`),
 * as theme.ts's do. The fields and the buttons are drawn as the settings
 * screen's buttons are (src/index.css), in the theme's colours rather than
 * the webview's own, which a page can't read back to check their contrast;
 * the boxes are the webview's, in the page's `color-scheme`, ticked in the
 * accent. The panel's text is the toolbar's size, whatever the size of the
 * editor's text (`rem`, not `em`). It has the window's look: the
 * frame's shade, as a strip across the top of the text, buttons outlined
 * on a button's background, and fields with a lower edge in the icons'
 * grey, which reaches 3:1 where their outline, a hairline, doesn't, as
 * Fluent 2's fields have it; all with the window's 6-pixel radius. A
 * match has a background and a text colour of its own, in place of the
 * base theme's see-through background under the text's own colour: a
 * heading's or a link's colour on a match's background could not reach AA
 * contrast in the dark theme. A mark of the highlighter's can be inside
 * another decoration's element or around it, so its colour is also that
 * of everything inside it.
 *
 * Where it is. CodeMirror keeps a top panel at the top of what shows of
 * the editor as the text scrolls under it (`position: sticky`). The app's
 * scroller has padding (src/index.css, `.editor-host`), and a sticky
 * element stops at the padding's inner edge, so the text would show again
 * above the panel on its way out. `::before` covers whatever is above the
 * panel in the scroller, in the editor's background, which the scroller's
 * padding has too, whatever the padding is: so the panel stays
 * where it opened and nothing moves behind it.
 */
const LOOK = EditorView.theme({
  ".cm-panels": {
    backgroundColor: "var(--md-find-bg)",
    color: "var(--md-text)",
  },
  ".cm-panels-top": { borderBottom: "1px solid var(--md-border)" },
  ".cm-panels-top::before": {
    content: '""',
    position: "absolute",
    left: "0",
    right: "0",
    bottom: "100%",
    height: "100vh",
    backgroundColor: "var(--anothermd-bg)",
  },
  ".md-find": {
    padding: "0.35em 0.5em",
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    fontSize: "0.9rem",
    lineHeight: "1.4",
  },
  ".md-find-row": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.3em 0.5em",
  },
  ".md-find-row + .md-find-row": { marginTop: "0.3em" },
  ".md-find input, .md-find button": { font: "inherit", margin: "0" },
  ".md-find-field": {
    flex: "0 1 16em",
    minWidth: "6em",
    boxSizing: "border-box",
    padding: "0.2em 0.4em",
    border: "1px solid var(--md-border-strong)",
    borderBottomColor: "var(--md-icon)",
    borderRadius: "6px",
    backgroundColor: "var(--md-bg)",
    color: "var(--md-text)",
  },
  ".md-find button": {
    padding: "0.2em 0.7em",
    border: "1px solid var(--md-border-strong)",
    borderRadius: "6px",
    backgroundColor: "var(--md-button-bg)",
    color: "var(--md-text)",
    whiteSpace: "nowrap",
  },
  ".md-find button:hover": { backgroundColor: "var(--md-button-hover-bg)" },
  ".md-find input:focus-visible, .md-find button:focus-visible": {
    outline: "2px solid var(--md-accent)",
    outlineOffset: "1px",
  },
  ".md-find input[type=checkbox]": { accentColor: "var(--md-accent)" },
  ".md-find-count": {
    minWidth: "6.5em",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  // At the row's far end: the close button, and the options.
  ".md-find button[name=close], .md-find-options": { marginLeft: "auto" },
  ".md-find-options": {
    display: "flex",
    flexWrap: "wrap",
    gap: "0.3em 0.75em",
  },
  ".md-find label": {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.25em",
    whiteSpace: "nowrap",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--md-find-match-bg)",
    color: "var(--md-find-match-text)",
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "var(--md-find-match-selected-bg)",
    color: "var(--md-find-match-selected-text)",
  },
  // Whatever is drawn inside a match takes its colours too: a highlight
  // style's token, a heading, a link, inline code with its background.
  "& .cm-content .cm-searchMatch *": {
    color: "inherit",
    backgroundColor: "transparent",
  },
});

/**
 * Find and Replace, for an editor's state: CodeMirror's search with the
 * panel above, at the editor's top; Escape, in the text or in the panel,
 * to close it, which gives the focus back to the text if the panel had it
 * (first among the editor's Escape bindings, so it closes the panel before
 * it does anything to the selection); and the rest of this file.
 */
export function findAndReplace(): Extension {
  return [
    search({
      top: true,
      literal: true,
      createPanel: (view) => new FindPanel(view),
      scrollToMatch: reveal,
    }),
    keymap.of([
      { key: "Escape", run: closeSearchPanel, scope: "editor search-panel" },
      // The editor's undo and redo keys, in the panel (codemirror.ts).
      { key: "Mod-z", run: panelHistory(undo), scope: "search-panel" },
      { key: "Mod-y", run: panelHistory(redo), scope: "search-panel" },
      { key: "Mod-Shift-z", run: panelHistory(redo), scope: "search-panel" },
    ]),
    ownUndoStep,
    LOOK,
  ];
}
