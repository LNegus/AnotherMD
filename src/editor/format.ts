// The formatting commands: bold, italic, strikethrough,
// code and link, headings and normal text, the three kinds of list, and
// quote. Each is one action on the editor's selection (Editor.format,
// index.ts), which the keys here and the toolbar run: a press
// puts the Markdown around the selection or at the caret, and a press
// where it is already takes it off. Editor.formats() says what the
// selection has, for the toolbar's buttons.
//
// The rules, in short:
// - Inline formats (formatInline.ts). A selection gets the marks around
//   it, with the spaces at its ends left outside; a caret strictly inside
//   a word acts on the word, and anywhere else puts in an empty pair with
//   the caret between (but no `~~~~` at a line's start, which would open
//   a fenced code block). Text that has the format loses it: only that
//   format's marks, `_` and `__` too, which are never written. A selection
//   over several paragraphs, list items, headings or cells is formatted
//   in each. In code, the others do nothing.
// - Code is a code span within a line, with more backticks than its text
//   has in a row, and a fence around the whole lines of a selection that
//   spans lines, with more backticks than any line between. In a fenced
//   code block it takes the fences off. In an indented code block it does
//   nothing: there is no mark to take off.
// - Link makes `[selection](|)`, or `[|](address)` of an http, https or
//   mailto address, and in a link leaves the link's text. A link with no
//   text leaves its address, so that the second press gives it back.
// - Block formats (formatBlocks.ts) act on every line the selection
//   touches that has text, or on the caret's line: a heading's `#`s, a
//   list item's marker, `>`. Headings replace one another, and a setext
//   heading becomes an ATX one; lists replace one another, and numbers
//   run from 1; Quote also takes the blank lines between. Each is taken
//   off by the same action when every line has it, and normal text takes
//   a heading off. Not in code, fenced or indented, HTML blocks or a
//   table's rows.
// - One action is one transaction, whatever the number of selection
//   ranges: one undo step that never joins the typing around it
//   (`isolateHistory`, as a reload's is, codemirror.ts), and changes only
//   the marks it names. Line breaks are CodeMirror's, written out as the
//   file's (codemirror.ts, "Line endings"). Nothing changes while the
//   document is read-only.
// - The selection stays on the same text, without the marks, so the next
//   press of the same action finds it and takes off what this one put on.
// - What is formatted already is read from the syntax tree, and from the
//   marks the presses wrote (formatMemory.ts), never from what the text
//   looks like: a press takes off only marks Markdown reads as the
//   format's, or marks a press wrote, so it never deletes the user's own
//   `*`, `_`, `1999.` or `#`. Pressed again, an action that put its marks
//   in takes off exactly those, byte for byte, whatever CommonMark makes
//   of them, and does so after an undo and a redo of it too.
//
// The parse. What is formatted already is read from the syntax tree, and
// in a long document the tree can end before the selection
// (markdownKeys.ts, "The markdown keymap and the parse"). So an action
// runs on a tree that reaches the end of the line after the selection's
// last (a setext heading's underline is on the next line), got the way
// markdownKeys.ts gets one: the tree the state has, if it reaches; that
// tree parsed on, if it stops within `NEAR` characters; and otherwise a
// second state, never shown, parsed from a line near the selection where
// nothing is open (`nearCaret`), whose edit is moved back to the document.
// A block is parsed whole or not at all (@lezer/markdown reads a
// paragraph, a table or a fenced block to its end before it looks at
// where to stop), so a tree that reaches a line has all of its block.
// formats() reads the same way, without a transaction, since it is called
// while the view updates: where the action would parse the editor's tree
// on, it asks the parser for the longer tree (waiting.ts, parsedWithin),
// which the editor's state takes with its next transaction. The second
// state has no memory of its own: the editor's remembered marks go to it
// moved, and those its press writes come back moved.
//
// The wait (the rule in waiting.ts). A press, and
// formats(), wait for the parser no longer than any other key:
// MAX_KEY_WAIT_MS (limits.ts) in all, which waiting.ts counts, whichever
// of the ways above it takes. In one long list (400,000
// items, no boundary in it) a press parsed the whole document on, and held
// the page for 2.2 s in Chromium and 2.7 s in WebKit.
// - Within the wait, a press acts as before, and formats() reads as before.
// - Past it, every action does nothing, and says the text didn't change.
//   Each reads from the tree whether the selection has its format already
//   (to take it off), whether it is in code, an HTML block or a table's
//   row (where it does nothing), and which `*`, `#` or `1.` are marks and
//   which are the user's text: run on a tree that stops short of the
//   selection, a press would put marks in code, put a format on twice, or
//   take the user's own characters for marks. Enter acts as in plain text
//   past its wait; for the formatting keys, plain text has no edit, so they
//   do nothing. The parse made in the wait is kept, in the editor's state,
//   for the next press and the background parse to go on from: a later
//   press acts once the tree is there.
// - Past it, formats() reads the tree the state has, short as it is, and
//   the marks the presses wrote: the toolbar shows that, and reads again
//   when the tree reaches the selection (codemirror.ts, "The status bar"),
//   as the background parse goes on.
// - A wait that ran out isn't waited again on the same state within
//   MAX_KEY_WAIT_MS (`gaveUp`): a press of the toolbar reads formats(),
//   runs its action and reads formats() again, one after the other in one
//   task, and each would otherwise wait as long again for the same parse.
//
// formats() reads the main selection range only, and no more than its
// first `SPAN` characters, so that it costs nothing that grows with the
// document or with a selection of all of it. e2e/formatLarge.spec.ts
// times both at the end of the 5 MB benchmark file.
//
// The keys (the app's shortcuts follow Word and Google Docs). Ctrl+B,
// Ctrl+I, Ctrl+K and Ctrl+Shift+X are in the editor's keymap
// (`formatKeymap`, codemirror.ts), before CodeMirror's own, whose Mod-i
// (select the parent syntax node) is taken out there. On macOS, Cmd.
// The others are a digit key with modifiers, and go by the key's place on
// the keyboard (`KeyboardEvent.code`), as the app's Ctrl+1 to Ctrl+9 do
// (src/shortcuts.ts), in a handler of their own ahead of every keymap
// (`formatKeys`), since a keymap goes by what a key types:
// - Ctrl+Shift+7, 8 and 9, Google Docs' keys: a numbered, a bullet and a
//   task list. Shift with those keys types `&`, `*` and `(` on a US
//   keyboard and `/`, `(` and `)` on a German one, where CodeMirror's own
//   Mod-/ (toggle comment) would otherwise take the first.
// - Ctrl+Alt+1 to 6, and Ctrl+Alt+0: a heading of that level, and normal
//   text. Only when the key types its digit. On Windows, AltGr is Ctrl
//   with Alt, and on many layouts AltGr with a digit types a character
//   (`}` for AltGr+0 on a German keyboard): that key is left alone, and
//   the character is typed. On macOS it is Cmd+Option with the key,
//   whatever Option makes it type, since nothing is typed with Cmd held.
//   So on a layout whose digit keys type something else unshifted
//   (AZERTY), the heading keys do nothing, and the toolbar's menu is the
//   way.
// A held key acts once: a format that went on and off again as the key
// repeated would be no use.
//
// Reuse check (2026-11-25; licences as published on npm, each package's
// dist read from its tarball).
// - @codemirror/* and @lezer/*: no formatting commands. Used here:
//   @lezer/markdown's tree for what is formatted, `EditorState.wordAt` for
//   the word at the caret, and `isolateHistory`. lang-markdown's one
//   inline command, pasting a URL over a selection (`pasteURLAsLink`),
//   stays as it is.
// - @github/markdown-toolbar-element 2.2.3 (MIT), GitHub's toolbar for a
//   textarea. No code taken: it works on a textarea's string and reads no
//   syntax. Its rules (`blockStyle`) are the model for four things here:
//   with nothing selected a format acts on the word (`expandSelectedText`);
//   a format comes off when the selection starts and ends with its marks,
//   after the selection is widened over marks just outside it; the spaces
//   at a selection's ends stay outside the marks (`trimFirst`); Code is a
//   fence when the selection spans lines (`blockPrefix`); and a selected
//   address becomes the link's address, with the caret in its text
//   (`scanFor`).
// - ink-mde 0.34.0 (MIT), an editor on CodeMirror 6. Its `format` has the
//   idea used here, the syntax tree's node of the format's kind at the
//   selection: with one, it puts back the node's text less the lengths of
//   the prefix and suffix (`unformat`), and without, it puts the prefix
//   and suffix at the selection's ends (`formatInline`). It is part of
//   ink's own editor, not an extension, and replaces a node's whole text,
//   where this changes only the marks; not taken.
// - md-editor-v3 7.1.1 (MIT), on CodeMirror 6: its toolbar wraps the
//   selected text in a prefix and suffix and has nothing that takes one
//   off (MdEditor.mjs, the table of `bold: ["**", "**", 2, -2]` and the
//   function after it). Nothing to take.
// - MarkText's packages/desktop (MIT; 95a14e5, 2026-11-23): its format
//   commands call Muya's own `format` (components/editorWithTabs/
//   editor.vue), which acts on Muya's blocks, not on Markdown text. Not
//   reusable here.
// No new dependency.
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeSet,
  EditorSelection,
  type EditorState,
  type Extension,
  Prec,
  type SelectionRange,
  type StateCommand,
  type Text,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, type KeyBinding } from "@codemirror/view";

import {
  type Change,
  type Edit,
  headingEdit,
  lineFormats,
  listEdit,
  quoteEdit,
  type Tree,
  type WrittenMark,
} from "./formatBlocks.ts";
import { inCodeSpan, type InlineKind, inlinePlan } from "./formatInline.ts";
import {
  remember,
  remembers,
  shiftWritten,
  type Written,
  written,
  writtenIn,
} from "./formatMemory.ts";
import { MAX_KEY_WAIT_MS } from "./limits.ts";
import { NEAR, nearCaret } from "./markdownKeys.ts";
import { parsedWithin, parseWithin, waitingAtMost } from "./waiting.ts";

/** What Editor.format() can be asked for. */
export type FormatAction =
  | "bold"
  | "italic"
  | "strikethrough"
  | "code"
  | "link"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "heading6"
  | "paragraph"
  | "bulletList"
  | "numberedList"
  | "taskList"
  | "quote";

const INLINE: readonly InlineKind[] = [
  "bold",
  "italic",
  "strikethrough",
  "code",
  "link",
];

const BLOCK: readonly FormatAction[] = [
  "heading1",
  "heading2",
  "heading3",
  "heading4",
  "heading5",
  "heading6",
  "paragraph",
  "bulletList",
  "numberedList",
  "taskList",
  "quote",
];

/** Every action. */
export const FORMAT_ACTIONS: readonly FormatAction[] = [...INLINE, ...BLOCK];

/** What Editor.formats() says of the selection. See index.ts. */
export interface Formats {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  code: boolean;
  link: boolean;
  heading: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  list: "bullet" | "numbered" | "task" | null;
  quote: boolean;
  disabled: readonly FormatAction[];
}

/** What formats() says where there is nothing to say: no editor. */
export const NO_FORMATS: Formats = {
  bold: false,
  italic: false,
  strikethrough: false,
  code: false,
  link: false,
  heading: 0,
  list: null,
  quote: false,
  disabled: FORMAT_ACTIONS,
};

/** How much of a selection formats() reads, in characters. */
const SPAN = 10_000;

const isInline = (action: FormatAction): action is InlineKind =>
  (INLINE as readonly string[]).includes(action);

/**
 * What `action` does to `state`'s selection, read on `tree`, which has to
 * reach it ("The parse"), and on the marks the presses wrote, `memory`;
 * null if it does nothing. Exported for the round-trip check
 * (formatCheck.ts).
 */
export function formatEdit(
  state: EditorState,
  tree: Tree,
  action: FormatAction,
  memory: readonly Written[] = writtenIn(state),
): Edit | null {
  if (isInline(action)) return inlinePlan(state, tree, action, memory).edit();
  switch (action) {
    case "paragraph":
      return headingEdit(state, tree, 0, memory);
    case "bulletList":
      return listEdit(state, tree, "bullet", memory);
    case "numberedList":
      return listEdit(state, tree, "numbered", memory);
    case "taskList":
      return listEdit(state, tree, "task", memory);
    case "quote":
      return quoteEdit(state, tree, memory);
    default:
      return headingEdit(state, tree, Number(action.slice(-1)), memory);
  }
}

/** A change by what it does, to tell two the same. */
const key = (change: Change) => `${change.from} ${change.to} ${change.insert}`;

/**
 * `changes` in the order CodeMirror maps positions through as the
 * commands mean them: by place, and what is put in at a place before what
 * is taken out from there on, so that a position at the place ends after
 * the one and where the other was. Each change once.
 */
function ordered(changes: readonly Change[]): Change[] {
  const seen = new Set<string>();
  return changes
    .filter((change) => {
      if (seen.has(key(change))) return false;
      seen.add(key(change));
      return true;
    })
    .sort((a, b) => a.from - b.from || a.to - a.from - (b.to - b.from));
}

/**
 * The marks `writes` puts in, where they are once `list`, the edit's
 * changes in order, are made.
 */
function writtenBy(list: readonly Change[], writes: readonly WrittenMark[]): Written[] {
  // Where each change's text goes: changes apply in order, each at its
  // place in the document before them all.
  const placed = new Map<string, { from: number; to: number }>();
  let by = 0;
  for (const change of list) {
    const from = change.from + by;
    placed.set(key(change), { from, to: from + change.insert.length });
    by += change.insert.length - (change.to - change.from);
  }
  const marks: Written[] = [];
  for (const { kind, open, close, escapes = [] } of writes) {
    const at = placed.get(key(open));
    if (!at) continue;
    const backslashes = escapes.flatMap((escape) => placed.get(key(escape)) ?? []);
    if (typeof close === "number") {
      const split = at.from + close;
      marks.push(
        written(kind, { from: at.from, to: split }, { from: split, to: at.to }, backslashes),
      );
    } else if (close) {
      const end = placed.get(key(close));
      if (end) marks.push(written(kind, at, end, backslashes));
    } else {
      marks.push(written(kind, at));
    }
  }
  return marks;
}

/** What a press dispatches, and the marks it writes. */
interface Press {
  spec: TransactionSpec;
  changes: ChangeSet;
  writes: Written[];
}

/** `action` on `state`, read on `tree` and `memory`; null if it does nothing. */
function press(
  state: EditorState,
  tree: Tree,
  action: FormatAction,
  memory: readonly Written[],
): Press | null {
  const edit = formatEdit(state, tree, action, memory);
  if (!edit) return null;
  const list = ordered(edit.changes);
  const changes = state.changes(list);
  if (changes.empty) return null;
  return {
    changes,
    writes: writtenBy(list, edit.writes),
    spec: {
      changes,
      selection: edit.selection(changes),
      scrollIntoView: true,
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
    },
  };
}

/**
 * `action` on the state's selection, as a command: false, with nothing
 * dispatched, if it changes nothing there or the document is read-only.
 * It reads the state's syntax tree, which has to reach the selection
 * ("The parse"): `format` sees to that; and the marks the state remembers
 * (formatMemory.ts), which it remembers what it writes with, or `memory`
 * in their place. Exported for the round-trip check (formatCheck.ts).
 */
export function formatCommand(
  action: FormatAction,
  memory?: readonly Written[],
): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const done = press(state, syntaxTree(state), action, memory ?? writtenIn(state));
    if (!done) return false;
    // In the same spec as the changes, so that the marks' positions are
    // read as the document's after them, as the selection's are.
    dispatch(
      state.update({
        ...done.spec,
        effects: remembers(state) ? remember.of(done.writes) : [],
      }),
    );
    return true;
  };
}

/** How far the tree has to reach for a selection that ends at `to`. */
function reach(doc: Text, to: number): number {
  const line = doc.lineAt(to);
  return line.number < doc.lines ? doc.line(line.number + 1).to : line.to;
}

/** When a wait last ran out on each state, by performance.now(). */
const ranOut = new WeakMap<EditorState, number>();

/**
 * Whether a wait for the parser ran out on `state` less than
 * MAX_KEY_WAIT_MS ago, so that another isn't started for the same parse
 * ("The wait").
 */
function gaveUp(state: EditorState): boolean {
  const at = ranOut.get(state);
  return at !== undefined && performance.now() - at < MAX_KEY_WAIT_MS;
}

/**
 * Run `action` on the view's selection, on a tree that reaches it ("The
 * parse"), or do nothing if the parser doesn't get there within the wait
 * ("The wait"). Whether the document changed. `markdown` is the extension
 * that gives the state its tree.
 */
export function format(
  view: EditorView,
  action: FormatAction,
  markdown: Extension,
): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const before = state.doc;
  const { ranges } = state.selection;
  const to = reach(state.doc, ranges[ranges.length - 1].to);
  const unparsed = to - syntaxTree(state).length;
  if (unparsed > 0 && gaveUp(state)) return false;
  return waitingAtMost(() => {
    if (unparsed > NEAR) {
      // The second state is the end of this document, with a line of its
      // own above (nearCaret): positions in it are this one's less `by`.
      let writes: Written[] = [];
      let ran = false;
      const second: StateCommand = ({ state: target, dispatch }) => {
        ran = true;
        const by = state.doc.length - target.doc.length;
        const memory = shiftWritten(writtenIn(state), -by, target.doc.length);
        const done = press(target, syntaxTree(target), action, memory);
        if (!done) return false;
        writes = shiftWritten(done.writes, by, done.changes.newLength + by);
        dispatch(target.update(done.spec));
        return true;
      };
      const edit = nearCaret(state, to, [second], markdown);
      if (edit) view.dispatch({ ...edit, effects: remember.of(writes) });
      // Declined there, or (the press never ran) past the wait.
      if (edit === false && !ran) ranOut.set(state, performance.now());
      if (edit !== null) return view.state.doc !== before;
    }
    if (unparsed > 0 && !parseWithin(view, to)) {
      ranOut.set(view.state, performance.now());
      return false;
    }
    formatCommand(action)({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
    return view.state.doc !== before;
  });
}

/**
 * formats() for `range` of `state`, on a tree that reaches it and the
 * marks the presses wrote; or past the wait, on the tree the state has.
 */
function read(
  state: EditorState,
  tree: Tree,
  range: SelectionRange,
  memory: readonly Written[],
): Formats {
  const line = lineFormats(state, tree, range.head, memory);
  const has = (kind: InlineKind) => inlinePlan(state, tree, kind, memory, [range]).on;
  const disabled: FormatAction[] = [];
  // An indented code block has no mark for Code to take off, and its
  // lines are code, which the block formats leave alone (formatBlocks.ts).
  if (state.readOnly || line.block === "html" || line.block === "indented")
    disabled.push(...FORMAT_ACTIONS);
  else if (line.block === "fenced")
    disabled.push(...FORMAT_ACTIONS.filter((action) => action !== "code"));
  else if (line.block === "table") disabled.push(...BLOCK);
  else if (inCodeSpan(state, tree, range))
    disabled.push("bold", "italic", "strikethrough", "link");
  return {
    bold: has("bold"),
    italic: has("italic"),
    strikethrough: has("strikethrough"),
    code: has("code") || line.block === "indented",
    link: has("link"),
    heading: line.heading as Formats["heading"],
    list: line.list,
    quote: line.quote,
    disabled,
  };
}

/**
 * What the state's main selection range has ("formats() reads"), on a
 * tree that reaches it, without a transaction; past the wait, on the tree
 * the state has, and then `short` is told how far the tree has to reach
 * for it ("The wait"). `markdown` is the extension that gives the state
 * its tree.
 */
export function formatsOf(
  state: EditorState,
  markdown: Extension,
  short?: (upto: number) => void,
): Formats {
  const { main, ranges } = state.selection;
  // A long selection's start, with the head at its start.
  const range =
    main.to - main.from > SPAN
      ? EditorSelection.range(main.from + SPAN, main.from)
      : main;
  const to = reach(state.doc, range.to);
  const tree = syntaxTree(state);
  const memory = writtenIn(state);
  if (to <= tree.length) return read(state, tree, range, memory);
  const found = gaveUp(state)
    ? null
    : waitingAtMost(() => {
        if (to - tree.length > NEAR) {
          // The second state's selection is this one's, so make it the
          // range.
          const single =
            ranges.length === 1 && range === main
              ? state
              : state.update({ selection: EditorSelection.create([range]) }).state;
          let near: Formats | null = null;
          const ran = nearCaret(
            single,
            to,
            [
              (target) => {
                const second = target.state;
                const by = state.doc.length - second.doc.length;
                near = read(
                  second,
                  syntaxTree(second),
                  second.selection.main,
                  shiftWritten(memory, -by, second.doc.length),
                );
                return false;
              },
            ],
            markdown,
          );
          // Narrowed to null otherwise: the assignment is in a callback.
          const formats = near as Formats | null;
          if (formats) return formats;
          // Its parse ran out of time.
          if (ran !== null) return null;
        }
        const parsed = parsedWithin(state, to);
        return parsed ? read(state, parsed, range, memory) : null;
      });
  if (found) return found;
  if (!gaveUp(state)) ranOut.set(state, performance.now());
  short?.(to);
  return read(state, tree, range, memory);
}

/**
 * Whether this is macOS, as CodeMirror tells (@codemirror/view,
 * `browser.mac`) and the app does (src/shortcuts.ts, MAC): there Cmd
 * takes Ctrl's place.
 */
const MAC = /Mac/.test(navigator.platform);

/**
 * Each view's last keydown: whether it was a held key's repeat, and
 * whether Shift was down. A keymap's command isn't given its event.
 */
const lastKey = new WeakMap<EditorView, { repeat: boolean; shift: boolean }>();

/** The digit keys with Ctrl and Shift, by the digit. */
const LIST_KEYS: Readonly<Record<string, FormatAction>> = {
  7: "numberedList",
  8: "bulletList",
  9: "taskList",
};

/** The digit keys with Ctrl and Alt, by the digit. */
const HEADING_KEYS: Readonly<Record<string, FormatAction>> = {
  0: "paragraph",
  1: "heading1",
  2: "heading2",
  3: "heading3",
  4: "heading4",
  5: "heading5",
  6: "heading6",
};

/**
 * The action `e`, a keydown, is the digit key for, if any. See "The
 * keys". Exported for e2e (e2e/harness.ts).
 */
export function digitKey(e: KeyboardEvent): FormatAction | null {
  const digit = /^Digit([0-9])$/.exec(e.code)?.[1];
  if (digit === undefined) return null;
  // Ctrl, or on macOS Cmd, and never both.
  if (e.ctrlKey === e.metaKey || (MAC ? e.ctrlKey : e.metaKey)) return null;
  // AltGr types a character.
  if (e.getModifierState("AltGraph")) return null;
  if (e.shiftKey && !e.altKey)
    return Object.hasOwn(LIST_KEYS, digit) ? LIST_KEYS[digit] : null;
  if (!e.altKey || e.shiftKey) return null;
  // Ctrl with Alt is AltGr on Windows: only a key that types its digit.
  if (!MAC && e.key !== digit) return null;
  return Object.hasOwn(HEADING_KEYS, digit) ? HEADING_KEYS[digit] : null;
}

/**
 * The digit keys, and what tells a held key from a pressed one, for
 * `formatKeymap` too. `markdown` is the extension that gives the state
 * its tree. See "The keys".
 */
export function formatKeys(markdown: Extension): Extension {
  return [
    EditorView.domEventObservers({
      keydown(e, view) {
        lastKey.set(view, { repeat: e.repeat, shift: e.shiftKey });
      },
    }),
    Prec.high(
      EditorView.domEventHandlers({
        keydown(e, view) {
          const action = digitKey(e);
          if (!action) return false;
          if (!e.repeat) format(view, action, markdown);
          // The editor's, whether or not it changed anything.
          return true;
        },
      }),
    ),
  ];
}

/**
 * The letter keys, for the editor's keymap. Each is the editor's whether
 * or not it changes anything, so that the webview does nothing of its own
 * with it. See "The keys".
 *
 * Each only with Shift as its name has it. A keymap takes a letter key
 * by the letter it types, without looking at Shift, since Shift is what
 * makes it a capital; so with Caps Lock on, Ctrl+Shift+K, which types
 * `k`, would be Ctrl+K's, and never reach CodeMirror's Delete Line.
 */
export function formatKeymap(markdown: Extension): readonly KeyBinding[] {
  const key = (name: string, action: FormatAction): KeyBinding => ({
    key: name,
    run(view) {
      const last = lastKey.get(view);
      if (last && last.shift !== name.includes("Shift-")) return false;
      if (!last?.repeat) format(view, action, markdown);
      return true;
    },
  });
  return [
    key("Mod-b", "bold"),
    key("Mod-i", "italic"),
    key("Mod-k", "link"),
    key("Mod-Shift-x", "strikethrough"),
  ];
}
