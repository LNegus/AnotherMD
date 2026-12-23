// The CodeMirror 6 engine: the markdown source with syntax highlighting.
// It keeps a file's line endings ("Line endings" below), hides markdown
// syntax except on the lines being edited (live preview; "Live preview"
// below), highlights fenced code blocks in their language
// (codeLanguages.ts), draws images (livePreview/images.ts), and draws
// tables (livePreview/tables.ts), in a light or a dark theme (theme.ts,
// and "Themes" below). Several can be mounted at once, one per tab, and
// hidden while another is shown ("Several editors, and hiding one"
// below). The app's settings can turn the webview's spell check on and
// change the text's size ("Spell check and the text size" below), and put
// the text in a centred column ("The line width" below). It has find and
// replace (search.ts) and the formatting commands (format.ts), and tells
// the status bar where the caret is and how much text there is ("The
// status bar" below, and counts.ts).
// It is the app's only engine; Muya, which the comments below compare it
// with, is an earlier engine that was removed. This file,
// blockNesting.ts, codeLanguages.ts, counts.ts, format.ts and its three
// files, inlineNesting.ts, markdownKeys.ts, search.ts, sectionLimits.ts,
// theme.ts and livePreview/ are the only ones in the app that import
// @codemirror/*.
// Versions are in package.json and pnpm-lock.yaml. Paths cited as
// @codemirror/... are those packages'
// dist/index.js at view 6.43.15, state 6.7.6, language 6.13.1, lang-markdown
// 6.5.2, commands 6.11.1, language-data 6.5.2 and theme-one-dark 6.1.3,
// which is what everything below was checked against (search.ts: search
// 6.7.2).
//
// Reuse check. MarkText's desktop app (packages/desktop at fef2717a, the
// commit the first benchmarks' Muya build came from) has a source-code
// mode, but it is built on CodeMirror 5 (`codemirror` ^5.65.21, in
// src/renderer/src/codeMirror/ and components/editorWithTabs/sourceCode.vue).
// CodeMirror 6 replaced that API, so none of its code carries over; two of
// its choices are reused below. @muyajs/core has no CodeMirror; it highlights
// code with Prism.
import {
  defaultKeymap,
  history,
  historyKeymap,
  invertedEffects,
  isolateHistory,
  redo,
  redoDepth,
  selectAll,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  forceParsing,
  syntaxTree,
  syntaxTreeAvailable,
} from "@codemirror/language";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  Text,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  type KeyBinding,
  keymap,
  ViewPlugin,
} from "@codemirror/view";

import { linearAutolinks } from "./autolinkParser.ts";
import { capBlockNesting } from "./blockNesting.ts";
import { codeLanguage, onLanguageLoaded } from "./codeLanguages.ts";
import { countInSlices, positionIn } from "./counts.ts";
import {
  format,
  formatKeymap,
  formatKeys,
  formatsOf,
  NO_FORMATS,
} from "./format.ts";
import { formatMemory } from "./formatMemory.ts";
import type { Editor, MountOptions } from "./index.ts";
import { capInlineNesting } from "./inlineNesting.ts";
import { Images, imagesOf, imagesPending } from "./livePreview/images.ts";
import { livePreview, livePreviewParseTo } from "./livePreview/index.ts";
import { linkClicks } from "./livePreview/links.ts";
import { markdownKeys } from "./markdownKeys.ts";
import { fieldEdit, fieldHistory, find, findAndReplace } from "./search.ts";
import { limitSections } from "./sectionLimits.ts";
import { type Theme, themeChange, themeExtension, themed } from "./theme.ts";

// Configuration. Where a CodeMirror default changes what the benchmarks
// measure, it is either kept or changed on purpose, and each is listed here.
//
// Kept, on purpose:
// - CodeMirror's own minimal editor: the `minimalSetup` of the `codemirror`
//   package (6.0.2), written out in SETUP so that package and the ones it
//   pulls in for basicSetup aren't needed. Special characters drawn as
//   placeholders, undo history, CodeMirror's own selection and caret,
//   a highlight style (CodeMirror's default one at first, now `themed`,
//   theme.ts, which draws the light theme as that did), default and history
//   keymaps. Muya also has
//   undo and handles Enter, Backspace and the arrow keys itself. Without the
//   keymap, CodeMirror would leave those keys to the browser's
//   contenteditable and have no undo, which isn't the editor the
//   benchmarks compare.
// - What basicSetup adds and minimalSetup doesn't is left out: line
//   numbers, folding, autocompletion, bracket closing and matching, lint.
//   Search was left out too, at first: see "Changed, on purpose". So was
//   the active-line highlight, until the look chosen on 2026-11-26 drew
//   the caret's line (theme.ts).
// - The line separator: CodeMirror's default, which splits lines at `\r\n`,
//   `\r` and `\n` (@codemirror/state, DefaultSplit). getMarkdown() no
//   longer joins them with CodeMirror's `\n`; see "Line endings" below.
// - The base theme, but for its font and line height, which are the
//   app's own (theme.ts, TEXT).
// - Scrolling. The editor is as tall as its content and `.editor-host`
//   (src/index.css) scrolls, as with Muya. CodeMirror still draws only the
//   lines in that scroller's visible area, plus a margin of about 1,000 px
//   split above and below (@codemirror/view, VP.Margin), and leaves the rest
//   out, as empty space of its estimated height.
// - markdown()'s other defaults (@codemirror/lang-markdown): HTML tags and
//   blocks are parsed with @codemirror/lang-html's parser (htmlTagLanguage),
//   Enter continues a list or quote and Backspace removes its markup
//   (markdownKeymap, bound by markdownKeys.ts rather than by markdown();
//   see "The markdown keymap and the parse" there), pasting a URL over a
//   selection makes a link, and HTML tag completions are offered to an
//   autocompleter, of which there is none.
//
// Changed, on purpose:
// - The grammar: GFM (`markdownLanguage`: tables, task lists,
//   strikethrough, autolinks, plus subscript, superscript and emoji)
//   instead of markdown()'s default, CommonMark, so it parses the syntax
//   Muya does. It has no front matter, math or footnotes, which Muya,
//   an earlier engine that was removed, parsed with the options the app
//   gave it; those stay plain text, and a mermaid fence stays a fenced
//   code block.
// - GFM's bare autolinks (`www.`, `http://`, an email address) are found by
//   our own parser, which gives the same links as @lezer/markdown's and
//   reads a long line once, where that one held the page for seconds
//   (autolinkParser.ts).
// - Lines wrap (EditorView.lineWrapping; CodeMirror's default is one line
//   per line, scrolling sideways). Muya wraps paragraphs, and so does
//   MarkText's CodeMirror source mode (`lineWrapping: true` in
//   sourceCode.vue).
// - mount() focuses the editor. Muya focuses itself in init() (its `focus`
//   option defaults to true); CodeMirror doesn't. As with Muya, the call does
//   nothing while `host` is hidden, which App's is during the first Open
//   (src/App.tsx), and so in every fresh page the benchmarks open.
// - The editor lives in a shadow root, not directly in `host`. See "Styles
//   and the CSP" below.
// - Live preview: see below.
// - `codeLanguages`: a fenced code block whose info string
//   names a language is parsed in it, so the highlight style colours
//   its tokens. Without it, a block's contents are one node of text.
//   The languages, and how an info string picks one, are in
//   codeLanguages.ts. Other than highlighting, this changes one key: Enter
//   inside such a block indents the new line by the language's rules
//   (insertNewlineAndIndent asks the language at the caret), where it copied
//   the line's indentation before.
// - Find and replace: @codemirror/search, with a panel of
//   the app's own and none of that package's keys but Escape (search.ts).
//   With find closed it adds a state field and a view plugin that marks
//   nothing.
// - The formatting keys (format.ts, "The keys"): Ctrl+B,
//   Ctrl+I, Ctrl+K and Ctrl+Shift+X in the keymap, ahead of CodeMirror's
//   own, and the digit keys for headings and lists in a handler of their
//   own. Mod-i goes from the default keymap, where it selected the parent
//   syntax node: in the app's shortcuts, italic
//   has it. A state field remembers the marks the commands write, for the
//   next press to take off (formatMemory.ts).

/**
 * The markdown language: GFM, with its bare autolinks read in one pass
 * (autolinkParser.ts), with fenced code blocks in their languages, and
 * without lang-markdown's keymap, which markdownKeys binds (markdownKeys.ts,
 * "The markdown keymap and the parse"). Exported for e2e's checks of those
 * (e2e/harness.ts).
 */
export const MARKDOWN: Extension = markdown({
  base: markdownLanguage,
  extensions: linearAutolinks,
  codeLanguages: codeLanguage,
  addKeymap: false,
});

/**
 * Redo's two keys, on every platform (the app's keyboard shortcuts):
 * Ctrl+Y and Ctrl+Shift+Z, with Cmd for Ctrl on macOS.
 * CodeMirror's history keymap has one or the other by platform: Ctrl+Y on
 * Windows, both on Linux, and Cmd+Shift+Z on macOS.
 */
const REDO_KEYS: readonly KeyBinding[] = [
  { key: "Mod-y", run: redo, preventDefault: true },
  { key: "Mod-Shift-z", run: redo, preventDefault: true },
];

// Before any markdown is parsed, in every markdown parser in the page:
// inline content nested past a limit stays text, where it used to overflow
// the parser's call stack (inlineNesting.ts), and so do quotes and
// lists nested past a limit, where a tree that deep used to overflow what
// reads it (blockNesting.ts); and an inline section too long, or
// with too many marks, to read quickly isn't read for inline markdown at
// all (sectionLimits.ts). Each limit is in limits.ts. The
// three wrap MarkdownParser's prototype in ways that don't depend on each
// other's order.
capInlineNesting();
capBlockNesting();
limitSections();

/**
 * CodeMirror's default keymap without Mod-i, select the parent syntax
 * node: the key is italic's (format.ts, "The keys").
 */
const DEFAULT_KEYS: readonly KeyBinding[] = defaultKeymap.filter(
  (binding) => binding.key !== "Mod-i",
);

const SETUP: Extension = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  themed,
  // Before the default keymap: its Escape closes find first (search.ts).
  findAndReplace(),
  keymap.of([
    ...REDO_KEYS,
    ...formatKeymap(MARKDOWN),
    ...DEFAULT_KEYS,
    ...historyKeymap,
  ]),
  MARKDOWN,
  markdownKeys(MARKDOWN),
  formatKeys(MARKDOWN),
  formatMemory,
  EditorView.lineWrapping,
  livePreview(),
];

// Live preview. Markdown syntax is hidden
// except on the lines being edited: every line a selection range touches,
// including the bare cursor's line. There it shows as text, highlighted as
// before. The code is in livePreview/: index.ts gives the rule in full and the
// mechanism, inline.ts says what is hidden for each inline construct (ATX
// headings' `#`s, emphasis and strikethrough delimiters, inline code's
// backticks, everything in a link but its text, and an autolink's `<` and `>`)
// and how each is styled, blocks.ts the same for lists, task lists and
// blockquotes (a bullet marker drawn as a bullet, a task's `[ ]` or `[x]` as a
// checkbox, a quote's `>`s hidden behind a rule per level, ordered lists'
// numbers as typed), and code.ts for code blocks (a background and code's
// font on every line; a fenced block's fence lines reduced to a thin strip with
// their text hidden, unless the selection is in the block), images.ts for
// images (drawn in place of their markdown, and after it on a line being
// edited; mount()'s `imageURL` says where each loads from), and tables.ts for
// tables (drawn as a table in place of their lines while no selection range
// touches any of them, with each cell's inline formatting; from a state field
// of their own, since they replace whole lines). A reference link
// (`[text][ref]`, `[text][]`, `[text]`) or image is drawn only if the document
// defines its label, and otherwise left as typed (livePreview/references.ts).
// The safe subset of a document's raw HTML is drawn too
// (livePreview/html.ts): a pair of allowed inline tags as its element around
// the text, with the tags hidden off the edited lines, and an allowed HTML
// block in place of its lines, by the tables' rule and from the tables'
// state field. What is allowed, and every element made of it, is src/html/'s;
// anything else shows as its source, as all raw HTML did before.
// Hiding uses decorations only, for the drawn lines only (tables: for the
// parsed part of the document, brought up to date where the parser parsed
// afresh), and never changes the document: getMarkdown() returns the same text
// with live preview as without it. The one edit live preview makes is a user's:
// a click on a task's checkbox toggles its `[ ]` or `[x]`. How it all looks
// is in theme.ts and the theme objects in livePreview/.

// Styles and the CSP.
//
// CodeMirror has no stylesheet file. Its base theme and the highlight style
// are CSS rules built at run time, which style-mod 4.1.4 adds to the root the
// view is in (@codemirror/view, EditorView.mountStyles; style-mod's
// StyleSet). For a Document root, style-mod writes a `<style>` element into
// `<head>`. The desktop CSP (src-tauri/tauri.conf.json) is `default-src
// 'self'`, with no `style-src`, nonce or hash, so it blocks that element as
// an inline style (`style-src-elem`). Mounted straight into `host`, the
// built app under that policy lost all of CodeMirror's rules: no
// highlighting, and `.cm-editor` drawn as a block instead of a flex column
// (reproduced in Chromium and WebKit).
//
// So the view is mounted in a shadow root, on a `<div>` that mount() puts in
// `host`. For a ShadowRoot, style-mod puts the same rules in a constructed
// CSSStyleSheet (`new CSSStyleSheet()`, `insertRule()`) and adds it to the
// root's `adoptedStyleSheets`. The CSP doesn't govern a constructed sheet, so
// the rules apply with the policy unchanged. e2e/csp.spec.ts checks the built
// app under the policy: no violation, and the same computed styles as
// without it. Not used: `EditorView.cspNonce`, which only puts a nonce on
// the `<style>` element; this policy has no nonce for it to match.
//
// What changes with the shadow root:
// - CodeMirror's DOM (`.cm-editor` and everything in it) is in the open
//   shadow root of `host`'s only child. `document.querySelector` doesn't
//   reach it; Playwright's CSS locators do, and so does
//   `host.firstElementChild.shadowRoot`. `host` itself stays the scroller:
//   CodeMirror steps from a shadow root to its host when it looks for
//   scrolling parents (@codemirror/view, visibleRect).
// - The page's CSS doesn't reach in, apart from inherited properties. The
//   app has no rules for CodeMirror's elements.
// - Reading the DOM selection. CodeMirror passes `root` (the shadow root)
//   to its selection code (@codemirror/view, getSelection,
//   DOMObserver.readSelectionRange). Chromium has `ShadowRoot.getSelection()`
//   and uses it. WebKit has none, so CodeMirror takes the document's
//   Selection and, while the editor has focus, reads each range from it with
//   `getComposedRanges(root)` (safariSelectionRangeHack, for a Safari shadow
//   DOM bug), where in a Document it reads the Selection's own anchor and
//   focus. Measured with a probe script rather than a test, in Playwright's
//   WebKit 27.2 on the built app: a click, End, a typed character,
//   Ctrl+Left, another, a double-click and a third made 28 such calls in one
//   run and 27 in another. Every one returned a range inside the shadow
//   root, and none fell back to the hack's `execCommand("indent")`. So in
//   WebKit, typing goes through those calls, which CodeMirror in a Document
//   doesn't make.

// Line endings.
//
// getMarkdown() gives a file whose lines all end in CRLF back with CRLF, LF
// with LF and CR with CR, byte for byte, whether or not it was edited. An
// unmodified document, whatever its line endings, comes back as the saved
// text itself (see "Unsaved changes").
//
// CodeMirror's document holds lines, not line-break characters
// (@codemirror/state, Text). Wherever text comes in, CodeMirror splits it
// into lines at `\r\n`, `\r` and `\n` (DefaultSplit): the text a state is
// created with, typed text read from the DOM (@codemirror/view,
// DOMReader.readTextNode), pasted and dropped text (doPaste, through
// `state.toText`), and what commands insert, such as Enter and the markdown
// keymap's list continuation, which insert `state.lineBreak`. A line ending
// is only chosen when lines are joined. So when the module creates a state,
// in mount() and setMarkdown(), it works out the text's line ending
// (`endingsOf`) and keeps it in the state (the `fileLineEnding` field),
// and getMarkdown() joins the lines with it. Every line break the user adds,
// with Enter, a list continuation, or a paste whatever its line endings,
// comes out as the file's. reload() ("Reloading" below) sets the
// field to the reloaded text's line ending, in the transaction that brings
// its lines, so undoing that step brings the old line ending back with the
// old lines.
//
// The file's line ending is the kind that ends the most lines; on a tie, LF,
// then CRLF, then CR. A text with no line break gets LF, as in CodeMirror.
//
// Mixed line endings: once the document is edited, every line break comes
// back as the kind that ends the most lines. Nothing else changes. The lines and their text are the same,
// and CodeMirror draws each as a line of its own; only the other kinds'
// line breaks change bytes. `a\r\nb\nc\r\n` comes back as `a\r\nb\r\nc\r\n`,
// and `a\nb\r\n` as `a\nb\n`. e2e/codemirror.spec.ts checks both.
//
// MarkText does the same at a different layer (packages/desktop/src/main/
// filesystem/markdown.ts at fef2717a: loadMarkdownFile converts the text to
// LF, and writeMarkdownFile converts each line break to the file's line
// ending). Its file's line ending is LF or CRLF, whichever is the only kind
// present; for a mixed file or one with neither, the user's preferred
// line ending, a setting this app doesn't have. A lone CR isn't a line
// break to it. Reused: one line ending per file, put back on the way out.
// Not reused: its code, which runs in Electron's main process around file
// I/O that here is Rust's and stays as it is.
//
// Not used: CodeMirror's `EditorState.lineSeparator` facet. Set to `\r\n`,
// it makes CodeMirror split at `\r\n` only, everywhere, as well as join
// with it, and a lone `\n` or `\r` stays inside a line as a character. LF
// text pasted into a CRLF file would become one line with `\n`s in it
// (doPaste splits with `state.toText`), which getMarkdown() would write out
// as LF, and which the view would draw on one line with a placeholder for
// each `\n` (highlightSpecialChars). A mixed file's other line breaks would
// be drawn the same way.
//
// Not changed: text copied out of the editor has LF line breaks whatever the
// file has (@codemirror/view, copiedRange joins with `state.lineBreak`).
//
// Cost: `endingsOf` finds each line break with indexOf, once per mount(),
// setMarkdown() and reload(). Typing doesn't run it. On the 5 MB benchmark file
// (67,520 line breaks), 11 calls in a row, with a probe script rather than a
// test (2026-11-06): median 1.3 ms in Chromium 156 and 1 ms in WebKit 27.2
// as LF, 2.3 ms and 2 ms converted to CRLF; the first call 2.5 ms and 2 ms
// as LF, 7.1 ms and 3 ms as CRLF. getMarkdown() joins with the file's line
// ending where it joined with `\n`, the same single pass.

// Themes. The app has one theme at a time, and every editor
// shows it. The colours are the page's (src/themes.css, by `data-theme` on
// <html>), which every editor follows by itself (theme.ts). setTheme() says
// whether that theme is dark, for the editors mounted now and for those
// mounted later, so a new mount() needs no option for it, and neither do
// the tabs. Until the first setTheme() it is light, CodeMirror's default.
// Why switching changes nothing but the look is in theme.ts. setMarkdown()
// makes its fresh state in the current theme.

let currentTheme: Theme = "light";
/** Every mounted view that isn't destroyed, hidden or not, for setTheme(). */
const views = new Set<EditorView>();

export function setTheme(theme: Theme) {
  if (theme === currentTheme) return;
  currentTheme = theme;
  for (const view of views) view.dispatch({ effects: themeChange(theme) });
}

// Spell check and the text size. Two of the app's settings
// (src/settings.ts), which every editor follows, as each follows the theme:
// setSpellCheck() and setTextSize() say what they are, for the editors
// mounted now and for those mounted later, and setMarkdown()'s fresh state
// has them too. Each is an extension in a Compartment, so a change is a
// transaction with no changes and no selection, which leaves the document,
// the selection and the undo history as they were and doesn't mount the
// editor again. Nothing here runs for a keystroke.
//
// An editor takes a change a microtask after the call, not in it, as its
// own methods wait (mount(), `afterPendingInput`): a dispatch discards
// typed text CodeMirror hasn't read from the DOM yet, and a key that types
// and a call that follows it in the same task would lose the key.
//
// - Spell check. CodeMirror puts `spellcheck="false"` on its content
//   (@codemirror/view, EditorView.updateAttrs), which is how it is until
//   the first setSpellCheck(true), and again after setSpellCheck(false):
//   the compartment is then empty. On adds `spellcheck="true"` through
//   EditorView.contentAttributes, which CodeMirror lets override its own.
//   The checking itself is the webview's, with the system's dictionaries;
//   this is only the attribute.
// - The text size. The editor's text has the size of a base theme's rule,
//   16 px (theme.ts, TEXT_SIZE; at first, a browser's 13 px for
//   `monospace`). Until the first setTextSize(), and after
//   setTextSize(null), it stays so: the compartment is empty. A size is a
//   theme of one rule, `font-size` in px on the editor's own element, made
//   once per size, which comes after the base theme's. Everything the
//   editor draws inherits it: the lines, and live preview's headings,
//   which are in em, code, tables, tasks' boxes and broken images. An image
//   keeps its size. The rule is in the editor's shadow root, so nothing
//   outside the editor changes size.
//
//   The text stays where it is on the screen. A larger size makes every
//   line above the caret taller, which would push the caret down and out
//   of view. So the change carries CodeMirror's own scroll effect
//   (EditorView.scrollIntoView), which CodeMirror applies in the measure
//   after the update, once it has read the new heights, so a change lays
//   the editor out once. What it holds in place (`place()`):
//   - the caret, if all of it is in view: its top, at its distance from
//     the top of what shows (`y: "start"`, with the distance as the
//     margin), or, in the lower half, its bottom at its distance from the
//     bottom (`y: "end"`), so a caret that grows doesn't grow out of view;
//   - otherwise the first line whose top is in view, at its distance from
//     the top.
//   It lands within a pixel or so: a scroll position is a whole number of
//   pixels, and the effect places the character, which sits a little lower
//   in a taller row. So that a run of changes doesn't creep by that much
//   each time, the next change holds the same place at the same distance
//   again, if the text is still where the last one put it, to within that
//   pixel, and the caret hasn't moved (`held`). A held place is a position
//   in the document it was found in, so it is kept for that document only:
//   after any change to the text (typing, a reload, a document set afresh)
//   the position may be another line's, or past the end of a shorter text,
//   where CodeMirror's coordsAtPos() throws, and the place is found anew.
//
//   The scroll can draw lines whose heights CodeMirror still has from
//   before the change, which then push the text away from where it was
//   put: a line width does that by hundreds of pixels (see "The line
//   width"). So the place is checked a frame later, once those lines are
//   measured, and put back if it isn't there, up to three times (holdAt()).
//
//   An editor scrolled to its top stays there, so those pixels don't
//   scroll the first line off: the effect is then the plain one, which
//   scrolls only as far as it must to keep the caret in view, and there is
//   none if the caret wasn't.
//
//   A hidden editor can't be measured, so hide() notes the same place and
//   show() puts it back, if the size or the line width has changed in
//   between, and again a frame later if it isn't there, since the first is
//   placed by heights from the other size (holdAt()).
//   When `host` isn't the scroller, as in the test harness, the place is
//   counted from the top of the window instead, and the window is what
//   scrolls.
//
// Reuse check (2026-11-16). Both are CodeMirror's own facets and its own
// scroll effect; nothing is added. @codemirror/view has no font-size
// option: its documentation has a theme set it, as here. MarkText's
// packages/desktop (MIT; 10363a3, 2026-11-14) keeps `fontSize` (16 by
// default) and `spellcheckerEnabled` (off by default) among its
// preferences (static/preference.json), and its editor component passes
// each to Muya when it changes (src/renderer/src/components/
// editorWithTabs/editor.vue: `setOptions({ fontSize })`, `setOptions({
// spellcheckEnabled })`), beside Electron's spell checker. The idea is
// the one here, an editor told of a setting; the code is for another
// engine and another shell.

let spellCheck = false;
const spelling = new Compartment();
const SPELL_CHECK: Extension = EditorView.contentAttributes.of({
  spellcheck: "true",
});
const spellingNow = (): Extension => (spellCheck ? SPELL_CHECK : []);

/** The text's size in px, or null for the browser's own. */
let textSize: number | null = null;
const sizing = new Compartment();
/** Each size's theme, made the first time the size is used. */
const sizeThemes = new Map<number, Extension>();
function sizingNow(): Extension {
  if (textSize === null) return [];
  let theme = sizeThemes.get(textSize);
  if (!theme) {
    theme = EditorView.theme({ "&": { fontSize: `${textSize}px` } });
    sizeThemes.set(textSize, theme);
  }
  return theme;
}

// The line width. A third setting every editor follows
// (src/settings.ts, `lineWidth`): the text in a centred column so many
// `em` of the editor's text wide, as Typora's is, or as wide as `host`
// (null), as before. setLineWidth() says which, for the editors
// mounted now and those mounted later, and an editor takes a change as it
// takes a text size (see "Spell check and the text size"): a microtask
// after the call, as a Compartment's, holding the text where it is on the
// screen, since a narrower column wraps more lines and pushes the caret
// down, as a larger size does. A hidden editor puts it back when shown.
//
// - The column is `.cm-content` itself: at most so many `em` wide, less
//   COLUMN_EDGE on each side, and centred by auto margins in
//   `.cm-scroller`, which stays as wide as `host`. An `em` is the
//   editor's own text size, so the column holds the same text at every
//   text size. At first the width was in `ch`, a `0`'s width, which differs
//   from font to font; since 2026-12-07 the column is given in px, 704 at
//   the default 16 px: its text is 680 px wide, a line's padding inside the
//   content (theme.ts, LINE_PADDING) and COLUMN_EDGE more, which the app's
//   host has as its own padding (src/index.css, `.editor-host`), so a
//   window narrower than the column keeps the text that far from its edges
//   too.
//   As the content is the column, CodeMirror measures it as it measures
//   any content: lines wrap at its width, the heights it estimates for
//   lines it hasn't drawn count the characters a row of it holds, and a
//   selection is drawn inside it. Everything a line draws stays in it: an
//   image is at most as wide as its line (livePreview/images.ts), and a
//   table wider than that scrolls sideways in it (livePreview/tables.ts).
//   For that, the column has no least width of its own: a flex item's is
//   its content's narrowest, which for a table of many columns is the
//   table's, and that would push the column, in a window narrower than
//   it, wider than the window. (At Full width such a table still makes the
//   whole editor scroll sideways, as before.) In a window narrower than
//   the column, the content fills it, as before.
//   The editor's background (`&`, theme.ts) is on both sides. `host` is
//   still the scroller, so its scroll bar is at its right edge, and the
//   wheel scrolls it anywhere over it.
// - A press beside the column. CodeMirror handles the mouse only on its
//   content (@codemirror/view, InputState.ensureHandlers listens on
//   contentDOM), and the space on either side isn't content. So a press of
//   the main button there, or in `host`'s own padding, is cancelled, which
//   keeps the focus from leaving the editor, and the same press is sent on
//   to the content (`pressBeside`), where CodeMirror's own handler takes it
//   as any press: the caret goes to the nearest place at that height,
//   which is the near end of the row there (posAtCoords takes the closest
//   place on the row), or the start or end of the document above or below
//   its text; a drag selects from there, and Shift, a double and a triple
//   press do as they do in the text. A press on a scroll bar is left
//   alone. This holds at Full width too, in `host`'s padding.
//
// Reuse check (2026-11-24). @codemirror/view has no width option, and no
// way to start its mouse selection but a mousedown on its content; the
// column is a theme, as the text size is. The other ways to make the space
// beside it content were tried on paper and not taken: padding on
// `.cm-content` makes CodeMirror draw a selected whole line across the
// window (its rectanglesForRange spans the content's box) and estimate
// unseen lines' heights for the window's width; padding on each line
// misses the block widgets, and is live preview's for quotes and lists.
// Typora's writing area is a `#write` whose themes set its `max-width`
// (theme.typora.io, Write Custom Theme). MarkText's packages/desktop
// (MIT; 95a14e5, 2026-11-23) has an `editorLineWidth` preference in `ch`,
// `px` or `%`, which src/renderer/src/util/theme.ts, setEditorWidth(),
// turns into a `--editorAreaWidth` custom property in a <style> it adds
// to the page, as a max-width for Muya's area: the same idea, for another
// engine, and by a <style> element the CSP here doesn't allow.

/** The column's width in `em`, or null for `host`'s whole width. */
let lineWidth: number | null = null;
/**
 * How far the column reaches past the content on each side, in px: the
 * 2 px between the caret line's background and the column's edge.
 */
const COLUMN_EDGE = 2;
const widening = new Compartment();
/** Each width's theme, made the first time the width is used. */
const widthThemes = new Map<number, Extension>();
function wideningNow(): Extension {
  if (lineWidth === null) return [];
  let theme = widthThemes.get(lineWidth);
  if (!theme) {
    theme = EditorView.theme({
      ".cm-content": {
        maxWidth: `calc(${lineWidth}em - ${2 * COLUMN_EDGE}px)`,
        minWidth: "0",
        marginLeft: "auto",
        marginRight: "auto",
      },
    });
    widthThemes.set(lineWidth, theme);
  }
  return theme;
}

/** Each mounted editor's way of taking a change to any of them. */
const followers = new Set<() => void>();

export function setSpellCheck(on: boolean) {
  if (on === spellCheck) return;
  spellCheck = on;
  for (const follow of [...followers]) follow();
}

export function setTextSize(px: number | null) {
  if (px === textSize) return;
  textSize = px;
  for (const follow of [...followers]) follow();
}

export function setLineWidth(ems: number | null) {
  if (ems === lineWidth) return;
  lineWidth = ems;
  for (const follow of [...followers]) follow();
}

/** Whether `event` is on `element`'s scroll bars, outside its client area. */
function onScrollBar(element: Element, event: MouseEvent) {
  const box = element.getBoundingClientRect();
  const x = event.clientX - box.left - element.clientLeft;
  const y = event.clientY - box.top - element.clientTop;
  return x < 0 || y < 0 || x >= element.clientWidth || y >= element.clientHeight;
}

/**
 * A press of the main button beside the column (see "The line width"):
 * on `host`'s own padding, or on CodeMirror's editor or scroller where
 * its content isn't. Cancelled, and sent on to the content as the same
 * press. A press of the right button there is cancelled and goes no
 * further: the browsers would put the caret at a place
 * of their own choosing nearby, dropping the selection, and the context
 * menu, which a cancelled press still opens, would then have nothing to
 * copy. So the caret and the selection stay as they are, as for a right
 * press on the selected text. Anything else is left as it is: a press on
 * the content or on something drawn in it, which CodeMirror has (the
 * table's own menu, too); the middle button; and a press on a scroll bar.
 */
function pressBeside(host: HTMLElement, view: EditorView, event: MouseEvent) {
  if ((event.button !== 0 && event.button !== 2) || event.defaultPrevented) return;
  const [target] = event.composedPath();
  if (target !== host && target !== view.dom && target !== view.scrollDOM) return;
  if (!(target instanceof Element) || onScrollBar(target, event)) return;
  event.preventDefault();
  if (event.button === 2) return;
  // Not composed: it stays in the shadow root, so the app, which has had
  // the press itself, doesn't see it twice, and nor does this listener.
  view.contentDOM.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      view: window,
      detail: event.detail,
      screenX: event.screenX,
      screenY: event.screenY,
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button,
      buttons: event.buttons,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
    }),
  );
}

/**
 * A place in the document, and where it is drawn in what shows of the
 * editor: its top `margin` px below the top (`start`), its bottom `margin`
 * px above the bottom (`end`), or just in view (`nearest`). See "Spell
 * check and the text size".
 */
interface Place {
  pos: number;
  y: "start" | "end" | "nearest";
  margin: number;
}

/** A line break as a file has it. */
type LineEnding = "\n" | "\r\n" | "\r";

/** Sets the line ending getMarkdown() joins lines with (fileLineEnding). */
const setLineEnding = StateEffect.define<LineEnding>();

/**
 * The line ending getMarkdown() joins lines with. See "Line endings". Each
 * state starts with its text's (`fileLineEnding.init`), and only reload()
 * changes it, as part of its undo step (`undoSerialisation`).
 */
const fileLineEnding = StateField.define<LineEnding>({
  create: () => "\n",
  update(lineEnding, tr) {
    for (const effect of tr.effects)
      if (effect.is(setLineEnding)) lineEnding = effect.value;
    return lineEnding;
  },
});

/**
 * What a document's text is known to be, beside its lines (exactText):
 * - a string: that text exactly, which its lines joined with its line
 *   ending aren't, as it has mixed line endings;
 * - `JOINED`: its lines joined with its line ending, exactly;
 * - null: not known, as after any edit. Then it is the saved text if its
 *   lines and line ending are the saved text's, and its lines joined with
 *   its line ending if not (see "Unsaved changes").
 */
type Exact = string | typeof JOINED | null;
const JOINED = Symbol("joined");

/** Sets what the document's text is known to be (exactText). */
const setExact = StateEffect.define<Exact>();

/**
 * What the document's text is known to be exactly (`Exact`), which only
 * reload() says, and the undo history after it: the text a reload brought,
 * or replaced and an undo brought back. Not known after any change to the
 * document: it is said of these lines only. See "Reloading".
 */
const exactText = StateField.define<Exact>({
  create: () => null,
  update(exact, tr) {
    if (tr.docChanged) exact = null;
    for (const effect of tr.effects)
      if (effect.is(setExact)) exact = effect.value;
    return exact;
  },
});

/**
 * Marks reload()'s own transaction, which is no edit of the user's.
 * `exact` is what the document's text was before it (`Exact`), which the
 * state may not say: an unmodified document's is its saved text.
 */
const reloading = Annotation.define<{ exact: Exact }>();

/**
 * Makes a change of line ending, and of what the text is known to be
 * (exactText), part of the undo history (@codemirror/commands,
 * invertedEffects): the step that changed one is undone with an effect
 * that sets it back, and redone with one that sets it again. So an edit to
 * a document whose exact text is known, which forgets it, brings it back
 * when it is undone.
 */
const undoSerialisation = invertedEffects.of((tr) => {
  const effects: StateEffect<unknown>[] = [];
  const ending = tr.startState.field(fileLineEnding);
  if (tr.state.field(fileLineEnding) !== ending)
    effects.push(setLineEnding.of(ending));
  const reload = tr.annotation(reloading);
  const exact = reload ? reload.exact : tr.startState.field(exactText);
  if (tr.state.field(exactText) !== exact) effects.push(setExact.of(exact));
  return effects;
});

/** Whether UTF-16 code unit `unit` is the first half of a surrogate pair. */
const highSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
/** Whether UTF-16 code unit `unit` is the second half of a surrogate pair. */
const lowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * The one change that turns `now` into `next`: what lies between the text
 * they share at the start and the text they share at the end. Null if they
 * are the same. Neither end falls inside a surrogate pair.
 */
function changeBetween(
  now: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (now === next) return null;
  const shortest = Math.min(now.length, next.length);
  let from = 0;
  while (from < shortest && now.charCodeAt(from) === next.charCodeAt(from))
    from += 1;
  if (from > 0 && highSurrogate(now.charCodeAt(from - 1))) from -= 1;
  let to = now.length;
  let nextTo = next.length;
  while (
    to > from &&
    nextTo > from &&
    now.charCodeAt(to - 1) === next.charCodeAt(nextTo - 1)
  ) {
    to -= 1;
    nextTo -= 1;
  }
  if (to < now.length && lowSurrogate(now.charCodeAt(to))) {
    to += 1;
    nextTo += 1;
  }
  return { from, to, insert: next.slice(from, nextTo) };
}

/**
 * `text`'s line ending (see "Line endings"), and whether its line endings
 * are mixed, of more than one kind: its lines joined with its line ending
 * aren't the text then.
 */
function endingsOf(text: string): { ending: LineEnding; mixed: boolean } {
  let crlf = 0;
  let cr = 0;
  let lf = 0;
  for (let i = text.indexOf("\r"); i >= 0; i = text.indexOf("\r", i + 1))
    if (text.charCodeAt(i + 1) === 10) crlf += 1;
    else cr += 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
    lf += 1;
  lf -= crlf;
  const mixed = Number(crlf > 0) + Number(cr > 0) + Number(lf > 0) > 1;
  if (lf >= crlf && lf >= cr) return { ending: "\n", mixed };
  return { ending: crlf >= cr ? "\r\n" : "\r", mixed };
}

// What `rendered()` waits for.
//
// CodeMirror draws only part of the document, and parses its syntax lazily.
//
// - Drawing. The view draws the lines in its viewport: the visible part of
//   the scroller plus the margin (see Scrolling above), and the lines of
//   the selection's ends if they are outside it. The constructor, and every
//   update, draw synchronously from estimated line heights. The view then
//   requests a measure for the next frame (requestAnimationFrame), reads the
//   real heights, and if that moves the viewport, draws again in the same
//   frame, up to 5 times (@codemirror/view, EditorView.measure). A measure
//   that changes the layout is an update of its own.
// - Parsing (@codemirror/language). Creating the state, in mount() and
//   setMarkdown(), parses the first 3,000 characters at most, for at most
//   20 ms (LanguageState.init). Each edit then parses up to the end of the
//   viewport, for at most 20 ms (LanguageState.apply). The rest is parsed
//   in the background (ParseWorker), in slices of up to 100 ms. A slice
//   waits 100 ms and then for an idle callback, at most 400 ms more. A
//   browser without requestIdleCallback, which includes Playwright's WebKit
//   27.2 (Chromium 156 has it), waits 500 ms. If the tree ends before the
//   viewport does, a slice parses only up to the viewport and applies that
//   tree; otherwise it parses on to 100,000 characters past the viewport's
//   end and applies the tree only once it gets there. It then stops. It
//   also stops once it has used 3 s of parse time in a 30 s chunk, and
//   starts a new chunk only while the editor has focus. So in a document
//   longer than the viewport plus 100,000 characters, CodeMirror never
//   parses the end by itself. A new tree is applied with an update.
//   An edit drops what the background parse has done since the last tree
//   it applied: the edit's parse starts from that tree (6.13.1,
//   ParseContext.changes, which reads the old fragments before it takes
//   the unfinished parse's tree). So while the tree ends before the
//   viewport does, as after a scroll far down a long document, each key
//   typed parses for 20 ms in its handler and the slices between keys are
//   lost. The typing benchmark measured it: in its WebKit runs with five
//   tabs open, the first 14 keys after the jump, each a frame late.
// - Highlighting. On an update that brings a new tree or moves the
//   viewport, the highlighter rebuilds the marks for the drawn lines from
//   the state's tree (@codemirror/language, TreeHighlighter). Lines past
//   the end of the tree are drawn without highlighting until a longer tree
//   arrives; while the tree is short, an edit only moves the marks along.
// - Code blocks' languages (codeLanguages.ts). The parser parses a fenced
//   code block in its language only once that language has loaded. Until
//   then it skips the block's text, which leaves a hole in the parse: the
//   text is drawn unhighlighted, and CodeMirror doesn't count the parse as
//   finished anywhere past the hole's start (`syntaxTreeAvailable`;
//   @codemirror/language, ParseContext.getSkippingParser, which cuts the
//   skipped ranges out of the parse's fragments, and isDone). The parse that
//   skips the block also starts loading the language: a chunk of its own,
//   with import(). Once it has loaded, CodeMirror parses again at the
//   background parse's next slice, 100 ms and an idle callback later (500 ms
//   without requestIdleCallback, as in WebKit). This module doesn't wait for
//   that: when a language loads,
//   `reparseOnLanguageLoad` (below) parses the drawn lines again at once if
//   they aren't parsed to their end, for at most 20 ms, as an edit does,
//   and applies the tree with an update. The parse reuses everything outside
//   the hole, so it parses the block, now in its language, and little else.
//   It goes on to the tree's end, if that is further, so the tree doesn't
//   shrink. If 20 ms isn't enough, the background parse finishes it. The
//   highlighter and live preview rebuild from the new tree in that update.
//   Measured with a probe script rather than a test (2026-11-06, the e2e
//   harness on the dev server, each document in a fresh page): mount() to
//   rendered() took 27 to 50 ms with one block in a language not loaded
//   yet, in Chromium 156 and WebKit 27.2, as for a document with no block.
//   Without the reparse it took 131 to 135 ms in Chromium and 548 to
//   550 ms in WebKit.
//   So a drawn block in a language that hasn't loaded holds rendered() back
//   by condition 2 below until it has loaded and the block is parsed in it.
//   So does any block before the drawn lines, back to the top of the
//   document, which the parse goes through to reach them. A block past the
//   drawn lines doesn't, but its language loads once the background parse
//   reaches it.
// - Live preview (livePreview/index.ts) works the same way, in the same
//   update: it rebuilds its decorations for the drawn lines from the
//   state's tree, synchronously, whenever the highlighter does and when the
//   lines being edited change. Lines past the end of the tree show their
//   syntax until a longer tree arrives. It loads nothing and waits for
//   nothing, so it adds nothing to wait for beyond the tree. Its bullets
//   and checkboxes (livePreview/blocks.ts) are widgets drawn in the same
//   update, from text and a form control, with no image, font or other
//   resource to load. Its heading sizes change line heights, which the
//   measure after the update picks up. Images are the exception, below.
//   Reference links look their labels up in its index of definitions,
//   which it brings up to date in the same update. Only the tree makes a
//   line a definition, so a reference whose definition is past the end of
//   the tree shows as typed, and becomes a link in the update that brings a
//   tree reaching the definition (livePreview/references.ts). That can be
//   the background parse's update, after the drawn lines are parsed: so
//   while a drawn reference's label is undefined and the tree doesn't reach
//   the end of the document, live preview asks for the tree to reach as far
//   as the background parse goes by itself, 100,000 characters past the
//   viewport, or the end of the document if nearer
//   (livePreview/index.ts, livePreviewParseTo). Past that, a definition
//   makes its references links only once the user scrolls there, or after
//   parseAll().
// - Images (livePreview/images.ts). An image's widget is drawn in the same
//   update as the rest, empty. It then asks the app's `imageURL` hook where
//   to load from (a promise, which in the app is a call to Rust), and loads
//   the image from there, or draws the broken state if the hook refuses or
//   the load fails. That is later than the update, by however long the
//   hook and the load take. When it has loaded or failed (settled), the
//   widget asks for a measure, since its line's height may have changed,
//   and tells `rendered()`. A widget's element exists only while its line is
//   drawn, so only the drawn lines' images are asked for, loaded and waited
//   for. retryImages() asks the hook again for the drawn images that didn't
//   load, or, with "all", for every drawn image, which are then waited for
//   in the same way.
// - Tables (livePreview/tables.ts) come from a state field, which finds
//   them in the state's tree in the same transaction that brings the tree,
//   and a drawn table's element is built synchronously when CodeMirror
//   draws it, from the table's text. So a table is drawn in the update
//   that brings a tree covering it, and condition 2 below covers it: a
//   table in the drawn lines is drawn by the time the tree reaches their
//   end. A table that goes on past the end of a partial tree is drawn with
//   the rows the tree has; its other lines are then past the tree's end,
//   and condition 2 waits for the longer tree, whose update draws the table
//   whole. A table at the top level replaces its lines with one block, whose
//   height CodeMirror estimates until the measure after the update
//   (condition 1), and which can bring more lines into the drawn range,
//   which condition 2 then checks; a table in a blockquote or a list item
//   is drawn in its first line, whose height that measure reads. An image
//   in a cell is an image widget like any other, and condition 3 waits for
//   it. A reference in a cell looks its label up in live preview's index of
//   definitions, as one in a line does. When the index changes, in an
//   update that edits the document or brings a longer tree, a drawn table
//   whose cells it now answers differently is drawn again in the same
//   update, and asks for a measure; and while a drawn cell's label isn't
//   defined, live preview asks for the tree to reach as far as for a line's
//   (livePreview/index.ts, livePreviewParseTo).
// - HTML (livePreview/html.ts). An inline element is a mark, and a `<br>` a
//   widget, built with the rest of live preview's decorations in the same
//   update. A drawn HTML block comes from the tables' state field and is
//   built when CodeMirror draws it, synchronously, from the block's text,
//   so it is covered as a table is. An `<img>`, in a line or in a block, is
//   an image widget like any other, and condition 3 waits for it.
//
// So `rendered()` resolves in the first task after a frame in which all
// three hold:
// 1. The view had no update since the last check, and at least one whole
//    frame has passed since then. Every update that draws requests a
//    measure for the next frame, so the measure for the last update has run
//    and changed nothing. The first check is a frame after the call.
// 2. The syntax tree in the editor state reaches the end of the last drawn
//    line (the end of `view.viewport` or of the last of
//    `view.visibleRanges`, whichever is later; the second includes a
//    selection end's line drawn outside the viewport), or further if live
//    preview asks (above), and CodeMirror's parser counts the parse as
//    finished up to there (`syntaxTreeAvailable`), which it doesn't while a
//    code block up to there waits for its language (above).
// 3. Every image drawn in the view has settled: loaded, or failed and drawn
//    broken (`imagesPending`). An image that settles after the last update
//    asks for a measure, so if its line changed height, that measure is an
//    update, and condition 1 gives it its frame.
// Then every drawn line is drawn from measured heights, and highlighted,
// code blocks in their language, live-previewed from a parse that covers
// it, and with its images loaded or broken. While condition 2 or 3 fails, it
// waits for the next update, or the next image to settle, before asking for
// a frame, so it adds no frames of its own while a language or an image
// loads or CodeMirror's parser waits for idle time.
//
// Not waited for: the background parse past the drawn lines (beyond what
// live preview asks for), which goes on after `rendered()` resolves and may
// never reach the end, and the languages of code blocks it reaches;
// parseAll() parses it at once, for timing the whole-document parse. Nor a
// measure that CodeMirror requests without an update: after the scroller is
// resized (50 ms later), or when fonts finish loading, which the test bridge
// waits for separately. If the background parse stops before it covers the
// drawn lines, or what live preview asks for (its 3 s budget spent, without
// focus), `rendered()` doesn't resolve until the parse goes on. Nor does it
// while a drawn block's language fails to load (its chunk can't be
// fetched): the next parse of that block tries the load again. Nor while a
// drawn image's request is answered neither way, such as a remote server
// that never replies, or while the `imageURL` hook's promise is pending:
// both wait for the browser or the hook. An image scrolled out of the
// drawn lines before it settles isn't waited for.

/** Counts the view's updates, for `rendered()`. One per mount(). */
interface UpdateCount {
  updates: number;
  /** Called after every update, when an image settles, and on destroy(). */
  listeners: Set<() => void>;
}

function counting(count: UpdateCount): Extension {
  // Every update reaches every view plugin: transactions, and measures that
  // changed the layout (@codemirror/view, EditorView.update and measure).
  return ViewPlugin.define(() => ({
    update() {
      count.updates += 1;
      notify(count);
    },
  }));
}

function notify(count: UpdateCount) {
  for (const listener of [...count.listeners]) listener();
}

/** The end of the last line the view has drawn. */
function drawnTo(view: EditorView): number {
  let to = view.viewport.to;
  for (const range of view.visibleRanges) to = Math.max(to, range.to);
  return to;
}

/** Condition 2 above. */
function highlightedAsDrawn(view: EditorView): boolean {
  const to = Math.max(drawnTo(view), livePreviewParseTo(view));
  return (
    syntaxTreeAvailable(view.state, to) && syntaxTree(view.state).length >= to
  );
}

/**
 * How long the parse after a language loads may take, in ms: what
 * CodeMirror gives an edit's (@codemirror/language, Work.Apply).
 */
const REPARSE_MS = 20;

/**
 * When a code block's language has loaded, parse the drawn lines again at
 * once, rather than at the background parse's next idle callback. See
 * "Code blocks' languages" above.
 */
const reparseOnLanguageLoad = ViewPlugin.define((view) => ({
  destroy: onLanguageLoaded(() => {
    if (highlightedAsDrawn(view)) return;
    const to = Math.max(
      drawnTo(view),
      livePreviewParseTo(view),
      syntaxTree(view.state).length,
    );
    // Parses, then applies the tree with an empty transaction if it changed.
    forceParsing(view, to, REPARSE_MS);
  }),
}));

function whenRendered(
  view: EditorView,
  count: UpdateCount,
  isDestroyed: () => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = count.updates;
    // A task after the next frame, as the Muya module checked.
    const afterNextFrame = () =>
      requestAnimationFrame(() => setTimeout(check, 0));
    function check() {
      if (isDestroyed()) {
        reject(new Error("the editor was destroyed"));
      } else if (count.updates !== seen) {
        // Condition 1: an update since the last check. Give its measure a
        // frame.
        seen = count.updates;
        afterNextFrame();
      } else if (!highlightedAsDrawn(view) || imagesPending(view)) {
        // Conditions 2 and 3. Only an update brings a longer tree: the
        // parser's own, or an edit's. An image tells the listeners when it
        // settles.
        const next = () => {
          count.listeners.delete(next);
          afterNextFrame();
        };
        count.listeners.add(next);
      } else {
        resolve();
      }
    }
    afterNextFrame();
  });
}

/**
 * The view mount() put in `host`, with @codemirror/view's EditorView class
 * for its facets; null if there is none. Not part of the Editor interface,
 * and the app doesn't use it: it is for e2e/harness.ts, whose CodeMirror
 * tests need what the interface doesn't give, live preview's decorations
 * past the drawn lines and edits away from the caret.
 */
export function viewIn(
  host: HTMLElement,
): { view: EditorView; EditorView: typeof EditorView } | null {
  const content =
    host.firstElementChild?.shadowRoot?.querySelector<HTMLElement>(
      ".cm-content",
    );
  const view = content ? EditorView.findFromDOM(content) : null;
  return view ? { view, EditorView } : null;
}

// Read-only (Editor.setReadOnly). The app stops the document
// changing while it is about to be replaced or closed (src/document.ts).
// - EditorState.readOnly: CodeMirror ignores typed text and puts the DOM
//   back (@codemirror/view, DOMChange and DOMObserver.flush), ignores
//   pastes, drops and cuts (handlers.paste, drop, cut), and its commands do
//   nothing. The caret still moves.
// - A change filter that refuses every change: some changes don't go
//   through those, such as a task list's checkbox, which dispatches its
//   own edit (livePreview/blocks.ts, taskClick).
// Both come from a state field, so locking and unlocking change only that
// field and the two facets read from it, not the state's configuration, as
// reconfiguring a compartment would. While the document isn't read-only,
// the filter isn't there at all.
//
// Reuse check: these are CodeMirror's own facets. Its other switch,
// EditorView.editable, makes the content non-editable in the DOM, which
// hides the caret and can take the focus from it; the app unlocks within
// moments when a replacement doesn't happen, and the caret should be where
// it was.

/** Sets whether the document is read-only (readOnlyField). */
const setReadOnlyEffect = StateEffect.define<boolean>();

/** Whether the document is read-only. See "Read-only". */
const readOnlyField = StateField.define<boolean>({
  create: () => false,
  update(readOnly, tr) {
    for (const effect of tr.effects)
      if (effect.is(setReadOnlyEffect)) readOnly = effect.value;
    return readOnly;
  },
  provide: (field) => [
    EditorState.readOnly.from(field),
    EditorState.changeFilter.computeN([field], (state) =>
      state.field(field) ? [() => false] : [],
    ),
  ],
});

// Unsaved changes.
//
// The document is modified while its text differs from the saved text: the
// text mount() or setMarkdown() was given, or the one markSaved() last named
// (Editor.onModifiedChange). It is checked after every update that changes
// the document, against CodeMirror's own copy of the saved text, a `Text`.
// A `Text` is a tree of lines. A change builds new nodes only along the path
// to the lines it touches, and the new tree keeps the old one's other
// subtrees and lines, the very same objects (@codemirror/state,
// TextNode.replace). `Text.eq` compares lengths and line counts first, and
// for nearly every keystroke, which adds or removes characters, stops
// there. When both match, it skips the subtrees the two documents share at
// the start and at the end, by identity, and compares the text between,
// stopping at the first difference (scanIdentical). So a document that
// differs from the saved text is told apart at its first change, and one an
// undo has brought back to it compares about the lines the undone edits
// touched. The one case that compares more is rare: text brought back to
// the saved text by separate edits far apart, not by undo. Then that
// keystroke compares the text between them.
//
// Measured with a probe script, not a test, in Node 24 on the 5 MB
// benchmark file (2026-11-09): the check after each of 200 characters typed
// at its midpoint, median 0.0002 ms and at most 0.003 ms; after undoing them
// all, 0.011 ms; the same comparison of two equal documents that share no
// structure, which is the most it can cost, 5 ms. markSaved()'s check of a
// candidate, which serialises it, 8.5 ms, once per save.
//
// For that, the saved text has to be a document the current one descends
// from, not the same text built afresh. markSaved() gets a string, what
// getMarkdown() returned, so getMarkdown() keeps the last few documents it
// serialised (SAVE_CANDIDATES), and markSaved() takes the newest that
// serialises to that string, comparing lengths first. Only if none does
// (more reads than that in between) is the saved text built from the
// string, which then compares in full whenever the length and line count
// match.
//
// While the document is unmodified, getMarkdown() returns the saved text
// itself, as a string (`savedText`), not the document joined again. The two
// differ only for a file with mixed line endings (see "Line endings"),
// whose document is its lines, without their line breaks: an unedited
// save, or one after edits undone back to the saved text, then writes the
// file's own bytes.
//
// A document mounted as unsaved text (MountOptions.unsaved) has no
// saved text until markSaved() or reload() names one: it is modified until
// then, whatever is typed or undone, and nothing is compared.
//
// The saved text has a line ending too (`savedEnding`): the one its lines
// are joined with. It differs from the state's only after reload() has
// changed the state's and that step has been undone, or redone after a
// save in between; the document is then modified even if its lines are the
// saved text's, unless it is a single line, which has no line break to
// differ in. Comparing the two is one comparison of two short strings.
// Likewise a document whose text is known exactly (`exactText`, see
// "Reloading") and whose lines are the saved text's is modified unless
// that text is the saved text: one comparison of two strings, made only by
// an update that changes the document, the line ending or what is known,
// while an exact text with mixed line endings is.
//
// Reloading (Editor.reload). The app replaces a tab's text
// with its file's when another program has changed the file
// (src/document.ts). reload() makes the document the given text by one
// transaction, in the state the view has, so the undo history before it
// stays, and it is one step in that history:
// - The change is the part of the text that differs: what lies between
//   the text the two share at the start and at the end (`changeBetween`),
//   compared as CodeMirror holds them, lines joined with `\n`. So the
//   history keeps only that part, the parser reuses the rest of its tree,
//   and the selection and the scroll position stay where they were unless
//   they were inside it: a caret inside the replaced part ends at its
//   start. Nothing is scrolled into view.
// - `isolateHistory.of("full")` (@codemirror/commands) keeps the step from
//   merging with the one before or after it, however close in time: two
//   reloads in a row, or a reload just after typing, are each undone on
//   their own.
// - The reloaded text's line ending becomes the state's, by an effect in
//   the same transaction, which `undoSerialisation` makes part of the
//   step. A reload that changes only the line endings (LF to CRLF, say) is
//   a step with that effect alone.
// - A text with mixed line endings isn't its lines joined with one line
//   ending, so the state says what a document's text is exactly, beside
//   its lines (`exactText`): that text, or its lines joined with its line
//   ending. The step sets it for the reloaded text, and undoing the step
//   sets it back for the text the reload replaced, which the transaction
//   carries (`reloading`), as the state may not say it: an unmodified
//   document's is its saved text. So Ctrl+Z brings back the replaced text
//   byte for byte, and a reload that changes only which lines end how,
//   between two texts with mixed line endings, or to or from one, is a
//   step too, with that effect alone. Any edit forgets it, so an edit of a
//   text with mixed line endings joins its lines with one, as it always
//   has, and undoing the edit brings the exact text back.
// - `filter: false`: the app reloads a tab while it holds it read-only
//   (see "Read-only"), and the change filter there refuses every change
//   that asks to be filtered. Undo and redo dispatch the same way, and
//   stay refused while read-only by `EditorState.readOnly`, which their
//   commands check.
// - The transaction is annotated (`reloading`), so the update listener
//   leaves it alone: no onChange() listener hears of it, as none hears of
//   setMarkdown(), and the reloaded text is named the saved text before
//   the modified check runs, so a document that was unmodified hears
//   nothing, and one that was modified hears once that it no longer is.
// If the text is already the document's, byte for byte, nothing is
// dispatched, so there is no undo step. Every other reload is one step.
// After an undo of the step, the document is the text it had before,
// exactly, and modified: the lines it had, joined with the line ending it
// had, or its exact text. An edit after that leaves "Unsaved changes" to
// say what the text is, as for any edited document: one edited back to the
// saved text's lines, with its line ending, is the saved text again.
//
// Reuse check (2026-11-13). @codemirror/commands has the parts:
// `isolateHistory` for a step of its own, and `invertedEffects` for an
// effect that undo reverts. Nothing in @codemirror/* replaces a document
// by its difference from another: @codemirror/merge has a diff, but it is
// a package this app doesn't have, for showing two versions side by side
// (which the app doesn't do), and one common prefix and suffix is a few lines.
// MarkText's packages/desktop (MIT, f3b15b9) reloads a tab by setting its
// whole markdown again (store/editor.ts, LISTEN_FOR_FILE_CHANGE), which
// drops the undo history; not reused.
//
// Reuse check. CodeMirror 6 has no clean or dirty marker of its own:
// @codemirror/commands' history counts undo and redo events (undoDepth,
// redoDepth), which can't tell when the text is back to what was saved, and
// nothing replaced CodeMirror 5's changeGeneration() and isClean().
// MarkText's desktop app (fef2717a) marks a tab unsaved whenever its
// markdown string differs from the previous one, and unmarks it only on a
// save (packages/desktop/src/renderer/src/store/editor.ts, `markdown !==
// oldMarkdown`): a whole-document comparison per change, which this avoids.

/** How many of getMarkdown()'s documents markSaved() can recognise. */
const SAVE_CANDIDATES = 4;

/** `doc`'s length once getMarkdown() joins its lines with `lineEnding`. */
function serialisedLength(doc: Text, lineEnding: LineEnding): number {
  return doc.length + (lineEnding.length - 1) * (doc.lines - 1);
}

// Several editors, and hiding one. Each tab has an editor of
// its own, mounted in a host of its own, and only the active tab's is shown
// (Editor.hide and Editor.show in index.ts).
//
// A hidden editor keeps its view. hide() hides `host` with an inline
// `display: none`, which no stylesheet overrides, and show() puts back the
// inline value it had. Neither touches the editor's state, which holds the
// document, the undo history, the selection, the syntax tree and live
// preview's fields, and its drawn lines stay the same elements. So a switch
// rebuilds nothing, parses nothing and dispatches no transaction:
// e2e/tabs.spec.ts finds each state the same object after switches. No
// update listener runs for a switch, so no onChange() or onModifiedChange()
// listener does. The focus moving in and out is an update without a
// transaction, which the listener ignores, as it ignores every update that
// leaves the document as it was. Undo is the focused editor's own history
// field, so after show({ focus: true }) Ctrl+Z undoes that editor's last
// edit.
//
// Scrolling. `host` is the scroller (see Scrolling above). Chromium 156
// and WebKit 27.2 read a `display: none` element's scrollTop and
// scrollLeft as 0, then give the old values back once it's shown again
// (probe script, 2026-11-11). A browser that dropped them instead would
// show the document's top. So hide() reads the scroll position of `host`,
// and of CodeMirror's own scroller, before it hides anything, and show()
// sets them back synchronously, before the next frame is drawn. If `host`
// was hidden already, some other way, there is nothing to read, and show()
// leaves the browser's own values alone. CodeMirror's scrollSnapshot()
// can't do this: it reads and sets only its own scroller's position
// (@codemirror/view, EditorView.scrollSnapshot and DocView.scrollIntoView),
// which never scrolls vertically here.
//
// While a view is hidden, CodeMirror finds it out of view and stops
// measuring it, and keeps its viewport as it was (@codemirror/view,
// ViewState.measure and viewportIsAppropriate). An update while it's
// hidden, such as setTheme()'s, draws the same lines again. show() asks for
// a measure, which runs before the next frame is drawn rather than when
// the browser reports the editor in view again. That measure finds the
// lines as they were, unless the window's width changed while the editor
// was hidden, which rewraps them. Then CodeMirror keeps the line at the
// top in place only if the editor has the focus, as when a shown editor's
// window is resized (EditorView.measure, for a scroller outside the
// editor). show({ focus: true }) gives it the focus before that measure.
//
// What a hidden editor costs. Every view listens for the document's
// `selectionchange` (@codemirror/view, DOMObserver). Each keystroke in the
// shown editor moves the selection, and a hidden view's listener reads it,
// finds it outside its own content and returns: no update, no measure and
// no DOM write. That is a hidden editor's whole share of a keystroke, the
// same for any document size. Its other observers (mutations of its own
// content, its size, its place in the window) see nothing change while it
// is hidden. The background parse (see "What `rendered()` waits for")
// goes on to the end of the 3 s chunk it had started, at most, and applies
// its tree with a transaction that leaves the document as it was. It
// starts no new chunk, since that needs the focus (@codemirror/language,
// ParseWorker.work). setTheme(), setReadOnly(), setMarkdown(),
// parseAll() and retryImages() act on a hidden editor at once: an update
// draws the same lines again out of view, and retryImages() asks the hook
// again for the drawn images and loads them, so they have loaded, failed
// or are loading when the editor is shown.
//
// Why a view per editor, rather than a state per tab given a view when it
// is shown (EditorView.setState, or a new view with EditorViewConfig's
// scrollTo). Rough figures from probe scripts, not tests, in Chromium 156
// and WebKit 27.2 on this machine (2026-11-11), with the 5 MB benchmark
// file in the e2e harness:
// - Switching to it from a small document, after it was hidden while
//   scrolled to its middle, with the focus, median of 5: the switch (hide()
//   of the small one, then show()) returned in 4.4 ms and 5 ms, and the
//   first frame after it had painted 18.6 ms and 19 ms after it began, with
//   the same scrollTop and the same line at the top. A new view on the same
//   state, scrolled to that line with scrollTo, was built as fast (3.5 ms
//   and 5 ms), but its first frame had painted only 33.2 ms and 40 ms
//   after. It had the same line at the top, but its scrollTop was 67 px
//   and 66 px short, from heights estimated afresh.
// - The JS heap, in Chromium, after garbage collection: 6.6 MiB with
//   nothing mounted; 19.1 MiB with one 5 MB editor as opened, and 45.7 MiB
//   once it was parsed whole (parseAll()); 57.3 MiB with a second, hidden
//   one as opened, and 80.9 MiB with both parsed whole. The document and
//   its syntax tree, which both ways keep, are nearly all of it. A hidden
//   view's drawn lines (41 lines, 121 elements) are the browser's, outside
//   the JS heap.
// - What a hidden view adds to the state the other way would keep, from a
//   later probe (2026-11-16; the same Chromium, the code as it was
//   by then; five runs, within 0.01 MiB of each other). With both editors
//   parsed whole the JS heap was 79.30 MiB. A further view on the hidden
//   editor's state, drawn (37 lines, 100 elements) and then hidden, made
//   it 79.54 MiB, and 79.35 MiB once that view was destroyed and a WeakRef
//   to it was empty: about 0.2 MiB for the view. Blink's own heap, where
//   its elements are, grew by 0.05 MiB with it (CDP's
//   embedderHeapUsedSize). With the hidden editor closed and only its
//   state's document and syntax tree kept, the JS heap was 78.32 MiB, so
//   everything else of that editor (its view, the rest of its state and
//   mount()'s own objects) was 1.0 MiB. Closing an editor and keeping its
//   whole state measures none of this, though the first probe read it
//   that way: the state's extensions hold mount()'s callbacks, which
//   reach the view, so the destroyed view stays in the heap (79.35 MiB,
//   and the WeakRef still held it).
// - Typing in the 5 MB file with a second 5 MB editor mounted, then hidden
//   (the typing benchmark with that added, one run each): keystroke
//   to after the next frame, median 15.7 ms and p95 16.9 ms in Chromium,
//   15 ms and 16 ms in WebKit. The spec as it is, run just after:
//   15.8 ms and 16.6 ms, and 14 ms and 16.05 ms.
// So a view per editor shows a tab in one frame, at the scroll position
// it kept, without loading its images again, for about 0.2 MiB of JS heap
// a tab and no measurable typing cost.
//
// Reuse check (2026-11-11). @codemirror/state and @codemirror/view: an
// EditorState holds a document's text, history, selection and syntax tree
// apart from its view, which is what makes either way possible;
// EditorView.setState, EditorView.scrollSnapshot and EditorViewConfig's
// scrollTo are the other way's parts, and scrollSnapshot's limit is above.
// Nothing in @codemirror/* or @lezer/* hides and shows a view. MarkText's
// packages/desktop (MIT; ce4fc73, 2026-11-10) keeps one Muya editor for all
// tabs: a switch rebuilds the document from the tab's markdown
// (setContent), then puts back that tab's cursor, its undo history
// (setHistory) and its scrollTop
// (src/renderer/src/components/editorWithTabs/editor.vue,
// setMarkdownToEditor). Not reused: rebuilding on every switch, which
// parses the document again each time, where a switch here rebuilds
// nothing (above). Reused: keeping each tab's scrollTop and setting it
// back.

// The status bar.
//
// onSelectionChange()'s listeners are called from a frame callback, at
// most once a frame, after any transaction that changes the document or
// sets the selection, the user's or the app's (a reload's, find's), and
// after setMarkdown(), whose new state reaches no update listener. With no
// listener, a transaction costs a check of the listeners' size. They are
// called for a hidden editor too, whose document a reload can change.
//
// And after the two other changes to what formats() says, for the
// formatting toolbar (src/FormatBar.tsx), which reads it when they
// are called:
// - setReadOnly(), either way: a close's question or a reload holds the
//   tab read-only, and formats() disables every action then.
//   Without this, a read in the hold left the toolbar all disabled after
//   it, until the caret next moved.
// - The syntax tree reaching where the last formats() needed it, when
//   that read had to make do with a tree that stopped short (format.ts,
//   "The wait"). Until another formats(), each update costs a
//   look at the tree's length.
// The status bar's listener shows the caret's place again then, and
// counts again after its pause, which finds nothing changed.
//
// position() and count() read the view's state, and count() counts it in
// slices (counts.ts, which says what counts). A count stops, its `done`
// uncalled, as soon as a slice finds the state's document or selection
// changed, or the editor hidden or destroyed: hidden editors count
// nothing.

export function mount(
  host: HTMLElement,
  markdownText: string,
  options: MountOptions = {},
): Editor {
  const count: UpdateCount = { updates: 0, listeners: new Set() };
  const changeListeners = new Set<() => void>();
  const modifiedListeners = new Set<(modified: boolean) => void>();
  // See "The status bar".
  const selectionListeners = new Set<() => void>();
  let selectionFrame = 0;
  function selectionChanged() {
    if (selectionFrame !== 0 || selectionListeners.size === 0) return;
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = 0;
      if (destroyed) return;
      for (const listener of [...selectionListeners]) listener();
    });
  }
  // How far the tree has to reach for the last formats(), if that read
  // made do with a shorter one; 0 otherwise. See "The status bar".
  let formatsShort = 0;
  // Kept across setMarkdown(): the URL each source got stays good while the
  // same file is open, which a new mount() is for (src/document.ts), until
  // a save (retryImages()).
  const images = new Images(options.imageURL, () => notify(count));
  const extensions: Extension = [
    SETUP,
    imagesOf(images),
    linkClicks(options.openLink),
    counting(count),
    reparseOnLanguageLoad,
    // See "The status bar". Every change, the user's or not; and the two
    // others formats() reads.
    EditorView.updateListener.of((update) => {
      let changed =
        update.docChanged ||
        update.selectionSet ||
        update.startState.field(readOnlyField) !== update.state.field(readOnlyField);
      if (formatsShort !== 0 && syntaxTree(update.state).length >= formatsShort) {
        formatsShort = 0;
        changed = true;
      }
      if (changed) selectionChanged();
    }),
    // Only user input changes the document through an update:
    // setMarkdown() replaces the state instead, which calls no update
    // listener (@codemirror/view, EditorView.setState).
    // A step that only changes the line ending or the exact text
    // (reload()'s, undone or redone) changes the text getMarkdown() gives
    // too. reload()'s own transaction is none of the user's: see
    // "Reloading".
    EditorView.updateListener.of((update) => {
      if (
        !update.docChanged &&
        update.startState.field(fileLineEnding) ===
          update.state.field(fileLineEnding) &&
        update.startState.field(exactText) === update.state.field(exactText)
      )
        return;
      if (update.transactions.some((tr) => tr.annotation(reloading))) return;
      checkModified(update.state);
      for (const listener of [...changeListeners]) listener();
    }),
    exactText,
    undoSerialisation,
  ];
  // See "Read-only". setMarkdown()'s fresh state keeps it.
  let readOnly = false;
  const create = (doc: string, ending: LineEnding) =>
    EditorState.create({
      doc,
      extensions: [
        extensions,
        fileLineEnding.init(() => ending),
        themeExtension(currentTheme),
        spelling.of(spellingNow()),
        sizing.of(sizingNow()),
        widening.of(wideningNow()),
        readOnlyField.init(() => readOnly),
      ],
    });

  // In a shadow root, so CodeMirror's styles apply under the CSP (see
  // "Styles and the CSP"). A new element each time: a shadow root can't be
  // removed, and destroy() leaves `host` empty.
  host.replaceChildren();
  const root = host
    .appendChild(document.createElement("div"))
    .attachShadow({ mode: "open" });
  const endings = endingsOf(markdownText);
  const initial = create(markdownText, endings.ending);
  const view = new EditorView({ parent: root, root, state: initial });
  views.add(view);
  view.focus();
  // See "The line width".
  const beside = (event: MouseEvent) => pressBeside(host, view, event);
  host.addEventListener("mousedown", beside);

  // See "Unsaved changes". `reads` is getMarkdown()'s last few documents,
  // the newest last, each with the line ending it was joined with, or the
  // exact text it had instead (exactText): a string.
  // Mounted as unsaved text (MountOptions.unsaved), there is no saved text
  // until markSaved(), reload() or setMarkdown() names one: `saved` is
  // null, and the document is modified whatever it holds.
  // `savedMixed` is whether the saved text's line endings are mixed, so
  // that it isn't its lines joined with `savedEnding` (see "Reloading").
  let saved: Text | null = options.unsaved ? null : initial.doc;
  let savedText = markdownText;
  let savedEnding = endings.ending;
  let savedMixed = endings.mixed;
  let modified = saved === null;
  let reads: { doc: Text; ending: LineEnding; exact: string | null }[] = [];
  /** `state`'s exact text, if it has one: a string (`Exact`). */
  const exactOf = (state: EditorState) => {
    const exact = state.field(exactText);
    return typeof exact === "string" ? exact : null;
  };
  function checkModified(state: EditorState) {
    const { doc } = state;
    const exact = state.field(exactText);
    // With the saved text's lines: modified if its exact text isn't the
    // saved text; or if it is its lines joined with its line ending, and
    // the saved text isn't that; or, when its text isn't known (as after
    // an edit), only if its line ending isn't the saved text's.
    const now =
      saved === null ||
      !(doc.length === saved.length && doc.eq(saved)) ||
      (typeof exact === "string"
        ? exact !== savedText
        : (exact === JOINED && savedMixed) ||
          (doc.lines > 1 && state.field(fileLineEnding) !== savedEnding));
    if (now === modified) return;
    modified = now;
    for (const listener of [...modifiedListeners]) listener(now);
  }

  // While hide() has hidden the editor: what show() puts back (see "Several
  // editors, and hiding one"). `display` is `host`'s inline display before
  // hide(). `scroll` is the scroll position of `host` and of CodeMirror's
  // own scroller, or null if `host` was hidden already and had none to read.
  // `place`, `textSize` and `lineWidth` are for a text size or a line width
  // changed while it is hidden (see "Spell check and the text size", and
  // "The line width"): what place() found, and the size and width the text
  // was drawn at then.
  let hidden: {
    display: string;
    scroll: { top: number; left: number; innerTop: number; innerLeft: number } | null;
    place: Place | null;
    textSize: number | null;
    lineWidth: number | null;
  } | null = null;

  // The place the last change of text size held, and the document and
  // where the caret was then. See "Spell check and the text size".
  let held: { at: Place; head: number; doc: Text } | null = null;
  /** How far from where it was put a place can be drawn and still be there, in px. */
  const HELD_WITHIN = 1.5;
  // While holdAt() is still putting a place back: its own token.
  let holding: object | null = null;

  // See "Spell check and the text size". Null while `host` has no box, and
  // at the top with the caret out of view, where nothing is to be done.
  function place(): Place | null {
    const shows = showing();
    if (!shows) return null;
    const { doc } = view.state;
    const { head } = view.state.selection.main;
    // Where the last change put it, still: that place again, as it was.
    // In the same document only (a state keeps its Text until a change
    // makes another): `held.at.pos` means nothing in any other.
    if (held && held.doc === doc && held.head === head && (holding || isAt(held.at)))
      return held.at;
    const at = placeNow(shows.top, shows.bottom, shows.hostTop, head);
    held = at && { at, head, doc };
    return at;
  }
  // What shows of the editor, from `top` to `bottom`, and `host`'s own
  // top. Null while `host` has no box.
  function showing() {
    if (host.getClientRects().length === 0) return null;
    const box = host.getBoundingClientRect();
    return {
      top: Math.max(box.top, 0),
      bottom: Math.min(box.bottom, window.innerHeight),
      hostTop: box.top,
    };
  }
  // Whether `at` is drawn where it was found, to within HELD_WITHIN: never
  // for a place only kept in view (`nearest`). In the document it was
  // found in only.
  function isAt(at: Place) {
    const shows = showing();
    if (!shows || at.y === "nearest" || at.pos > view.state.doc.length) return false;
    const drawn = view.coordsAtPos(at.pos);
    return (
      drawn !== null &&
      Math.abs(
        (at.y === "start" ? drawn.top - shows.top : shows.bottom - drawn.bottom) -
          at.margin,
      ) <= HELD_WITHIN
    );
  }
  // Put `at` back where it was found, as the effect does, and then, a
  // frame at a time, again until it stays there (at most `tries` more
  // times), while the document and the caret are as they were: the effect
  // places the text by the lines CodeMirror has drawn, and the scroll then
  // draws others, whose heights it had from before the change, measured
  // or estimated. A narrower or wider column changes how many rows every
  // line wraps to, and CodeMirror estimates the lines it hasn't drawn
  // again only when the line height changes (@codemirror/view,
  // HeightOracle.refresh), so the lines drawn above the caret, measured at
  // last, push it hundreds of pixels away (Narrow to Full width, in a
  // document of long paragraphs). Once they are measured, the next pass
  // puts it back, and the lines that one draws are mostly measured
  // already.
  // `effects` go in the first pass's transaction, which is the change's.
  // A change while the last is still being held stops that one, and holds
  // the same place (`holding`, in place()), not wherever the text had got
  // to in between.
  function holdAt(at: Place, effects: StateEffect<unknown>[] = [], tries = 3) {
    const token = {};
    holding = null;
    view.dispatch({ effects: [...effects, backTo(at)] });
    // As the transaction left them, which is what `at` is a place in.
    const { doc } = view.state;
    const { head } = view.state.selection.main;
    if (at.y === "nearest") return;
    holding = token;
    const again = (left: number) =>
      requestAnimationFrame(() => {
        if (holding !== token) return;
        if (
          destroyed ||
          hidden ||
          left === 0 ||
          view.state.doc !== doc ||
          view.state.selection.main.head !== head ||
          isAt(at)
        ) {
          holding = null;
          return;
        }
        view.dispatch({ effects: backTo(at) });
        again(left - 1);
      });
    again(tries);
  }
  // What shows of the editor is from `top` to `bottom`, and `host`'s own
  // top is at `hostTop`.
  function placeNow(
    top: number,
    bottom: number,
    hostTop: number,
    head: number,
  ): Place | null {
    const atTop = host.scrollTop === 0 && hostTop >= 0;
    const caret = view.coordsAtPos(head);
    if (caret && caret.top >= top && caret.bottom <= bottom) {
      // CodeMirror's own margin, as for any move of the caret.
      if (atTop) return { pos: head, y: "nearest", margin: 5 };
      return caret.top + caret.bottom < top + bottom
        ? { pos: head, y: "start", margin: caret.top - top }
        : { pos: head, y: "end", margin: bottom - caret.bottom };
    }
    if (atTop) return null;
    // The first line whose top shows. A line cut off by the top grows
    // upwards, out of view, and so moves nothing that is in view; unless
    // it fills the view, and then it is the one. A line cut off by less
    // than HELD_WITHIN is one put at the top, a pixel out, since a scroll
    // position is a whole number of pixels and a line's top needn't be:
    // that line shows, and holding the next would push it up a row or
    // more as it wraps to more of them.
    let line = view.lineBlockAtHeight(top - view.documentTop);
    const next =
      line.to < view.state.doc.length ? view.lineBlockAt(line.to + 1) : null;
    if (
      view.documentTop + line.top < top - HELD_WITHIN &&
      next &&
      view.documentTop + next.top < bottom
    )
      line = next;
    const start = view.coordsAtPos(line.from);
    return {
      pos: line.from,
      y: "start",
      margin: (start ? start.top : view.documentTop + line.top) - top,
    };
  }
  /** The effect that puts `at` back where place() found it. */
  const backTo = ({ pos, y, margin }: Place) =>
    EditorView.scrollIntoView(
      EditorSelection.cursor(Math.min(pos, view.state.doc.length)),
      { y, yMargin: margin },
    );
  // What the state has of the three settings, which `follow` brings up to
  // what they are now. See "Spell check and the text size", and "The line
  // width". Each is noted only once the dispatch has returned: if anything
  // here throws, the state doesn't have the setting, and the next change
  // brings it.
  let spelled = spellCheck;
  let sized = textSize;
  let widened = lineWidth;
  const follow = () =>
    queueMicrotask(() => {
      if (destroyed) return;
      const spell = spellCheck;
      const size = textSize;
      const width = lineWidth;
      const effects: StateEffect<unknown>[] = [];
      if (spelled !== spell) effects.push(spelling.reconfigure(spellingNow()));
      let at: Place | null = null;
      if (sized !== size || widened !== width) {
        // Read before the text moves, where it still is.
        at = hidden ? null : place();
        if (sized !== size) effects.push(sizing.reconfigure(sizingNow()));
        if (widened !== width) effects.push(widening.reconfigure(wideningNow()));
      }
      if (effects.length === 0) return;
      if (at) holdAt(at, effects);
      else view.dispatch({ effects });
      spelled = spell;
      sized = size;
      widened = width;
    });
  followers.add(follow);

  // CodeMirror applies typed text when a MutationObserver reports the DOM
  // change, in the microtask the change queued (@codemirror/view,
  // DOMObserver). A dispatch before then discards the unread change
  // (EditorView.update clears the observer), and setState() would leave it
  // to be read against the new document. So every method waits a microtask
  // first: a then() queued after the change runs after it.
  let destroyed = false;
  function afterPendingInput<T>(then: () => T): Promise<T> {
    return Promise.resolve().then(() => {
      if (destroyed) throw new Error("the editor was destroyed");
      return then();
    });
  }

  /** getMarkdown()'s text, as it is now. */
  function markdown(): string {
    // In the file's line ending (see "Line endings").
    const { doc } = view.state;
    // The saved text's own bytes while there is nothing to save (see
    // "Unsaved changes").
    if (!modified) return savedText;
    // For markSaved() (see "Unsaved changes").
    const ending = view.state.field(fileLineEnding);
    const exact = exactOf(view.state);
    const last = reads.at(-1);
    if (last?.doc !== doc || last.ending !== ending || last.exact !== exact)
      reads = [...reads.slice(1 - SAVE_CANDIDATES), { doc, ending, exact }];
    return exact ?? doc.sliceString(0, doc.length, ending);
  }

  return {
    setMarkdown(md) {
      // A fresh state, as mount() makes: new undo history, caret at the
      // start, parse from the start. Muya's setContent() also clears its
      // history.
      return afterPendingInput(() => {
        const { ending, mixed } = endingsOf(md);
        view.setState(create(md, ending));
        // The fresh state has the settings as they are now.
        spelled = spellCheck;
        sized = textSize;
        widened = lineWidth;
        // setState() redraws without an update (see whenRendered), and
        // the update listeners hear nothing of the new document and
        // selection (see "The status bar").
        count.updates += 1;
        notify(count);
        selectionChanged();
        // The given text is the saved text (see "Unsaved changes").
        reads = [];
        saved = view.state.doc;
        savedText = md;
        savedEnding = ending;
        savedMixed = mixed;
        checkModified(view.state);
        // A hidden editor is shown at the new document's top, as mount()
        // shows one, not where the old document was scrolled to.
        if (hidden) {
          hidden.scroll = { top: 0, left: 0, innerTop: 0, innerLeft: 0 };
          hidden.place = null;
        }
      });
    },
    getMarkdown() {
      return afterPendingInput(markdown);
    },
    markdownNow() {
      if (destroyed) throw new Error("the editor was destroyed");
      return markdown();
    },
    length() {
      if (destroyed) return 0;
      // As getMarkdown() reads it: the saved text while unmodified.
      if (!modified) return savedText.length;
      const { doc } = view.state;
      return (
        exactOf(view.state)?.length ??
        serialisedLength(doc, view.state.field(fileLineEnding))
      );
    },
    onChange(listener) {
      const handler = () => listener();
      changeListeners.add(handler);
      return () => {
        changeListeners.delete(handler);
      };
    },
    onModifiedChange(listener) {
      const handler = (now: boolean) => listener(now);
      modifiedListeners.add(handler);
      return () => {
        modifiedListeners.delete(handler);
      };
    },
    onSelectionChange(listener) {
      const handler = () => listener();
      selectionListeners.add(handler);
      return () => {
        selectionListeners.delete(handler);
      };
    },
    position() {
      return positionIn(view.state);
    },
    count(done) {
      // See "The status bar". Nothing for a hidden editor, or once it is
      // hidden or destroyed.
      if (destroyed || hidden) return () => {};
      return countInSlices(
        view.state,
        () => (destroyed || hidden ? null : view.state),
        done,
      );
    },
    markSaved(md) {
      if (destroyed) return;
      // The saved text already, as getMarkdown() returns it while the
      // document is unmodified: `saved` stays the document it came from.
      // Or the first saved text of a document mounted as unsaved text.
      if (saved === null || md !== savedText) {
        // The newest document getMarkdown() serialised to `md`, or else one
        // built from it, as CodeMirror splits text (see "Line endings").
        const read = [...reads].reverse().find(({ doc, ending, exact }) =>
          exact !== null
            ? exact === md
            : serialisedLength(doc, ending) === md.length &&
              doc.sliceString(0, doc.length, ending) === md,
        );
        if (read) {
          saved = read.doc;
          savedEnding = read.ending;
          // Only a text with mixed line endings is ever an exact text.
          savedMixed = read.exact !== null;
        } else {
          const { ending, mixed } = endingsOf(md);
          saved = Text.of(md.split(/\r\n?|\n/));
          savedEnding = ending;
          savedMixed = mixed;
        }
        savedText = md;
      }
      checkModified(view.state);
    },
    reload(md) {
      // See "Reloading". After pending input, so text typed before the
      // call is in the document the change is worked out against, and in
      // the undo history before the reload's step.
      return afterPendingInput(() => {
        const { state } = view;
        const { ending, mixed } = endingsOf(md);
        const now = state.field(fileLineEnding);
        // What the text getMarkdown() gives is now, and is to be: an
        // exact text, with mixed line endings, or the lines joined with
        // the line ending. An unmodified document's is its saved text.
        const exactNow: Exact = modified
          ? (exactOf(state) ?? JOINED)
          : savedMixed
            ? savedText
            : JOINED;
        const exactNext: Exact = mixed ? md : JOINED;
        // As CodeMirror holds text: lines, joined with `\n`.
        const changes = changeBetween(
          state.doc.toString(),
          md.includes("\r") ? md.replace(/\r\n?/g, "\n") : md,
        );
        // Whether the text differs at all. With the same lines, that is
        // by its exact text, if either has one (a text with mixed line
        // endings is never one without), or else by its line ending,
        // unless it is a single line, which has no line break to show it.
        const changed =
          changes !== null ||
          exactNow !== exactNext ||
          (exactNext === JOINED && ending !== now && state.doc.lines > 1);
        if (changed) {
          const effects: StateEffect<unknown>[] = [setExact.of(exactNext)];
          if (ending !== now) effects.push(setLineEnding.of(ending));
          view.dispatch({
            ...(changes ? { changes } : {}),
            effects,
            annotations: [
              isolateHistory.of("full"),
              reloading.of({ exact: exactNow }),
            ],
            filter: false,
          });
        }
        // The given text is the saved text, byte for byte.
        reads = [];
        saved = view.state.doc;
        savedText = md;
        savedEnding = ending;
        savedMixed = mixed;
        checkModified(view.state);
        return changed;
      });
    },
    setReadOnly(value) {
      // After pending input, so typed text is applied before the document
      // stops changing, and the dispatch doesn't discard it.
      return afterPendingInput(() => {
        readOnly = value;
        if (view.state.field(readOnlyField) !== value)
          view.dispatch({ effects: setReadOnlyEffect.of(value) });
      });
    },
    rendered() {
      return whenRendered(view, count, () => destroyed);
    },
    retryImages(which) {
      if (!destroyed) images.retry(view, which);
    },
    find(what) {
      // After pending input, as every method that dispatches. Not in a
      // hidden editor, which can take no focus: the app asks the shown one.
      void afterPendingInput(() => {
        if (!hidden) find(view, what);
      }).catch(() => {
        // Destroyed first: nothing to find in.
      });
    },
    format(action) {
      // After pending input, as every method that dispatches, so text
      // typed before the call is in the document the action reads. Not in
      // a hidden editor: the app asks the shown one.
      return afterPendingInput(() =>
        hidden ? false : format(view, action, MARKDOWN),
      ).catch(() => false);
    },
    edit(command) {
      // After pending input, as every method that dispatches. The commands
      // the keys run (historyKeymap, REDO_KEYS and the default keymap's
      // Mod-a), which do nothing in a read-only state themselves; or, in
      // the find panel's field, the field's (search.ts).
      void afterPendingInput(() => {
        if (hidden || fieldEdit(view, command)) return;
        const run = command === "undo" ? undo : command === "redo" ? redo : selectAll;
        run(view);
      }).catch(() => {
        // Destroyed first: nothing to edit.
      });
    },
    paste(text) {
      // CodeMirror's own paste (@codemirror/view, handlers.paste and
      // doPaste), which it doesn't export: it takes a paste event's
      // text/plain, so it is given one. Not a trusted event, which it
      // doesn't ask for, and which a page can't make; the browser does
      // nothing of its own with an untrusted paste. So the paste is
      // Ctrl+V's: the clipboard input filters, pasteURLAsLink, a line per
      // selection, a whole line copied by itself put above the caret's,
      // the `input.paste` user event (its own undo step), and nothing at
      // all while read-only.
      void afterPendingInput(() => {
        if (hidden) return;
        const data = new DataTransfer();
        data.setData("text/plain", text);
        view.contentDOM.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        );
      }).catch(() => {
        // Destroyed first: nothing to paste into.
      });
    },
    history(focused = view.root.activeElement) {
      if (destroyed) return { undo: false, redo: false };
      return (
        fieldHistory(view, focused) ?? {
          undo: undoDepth(view.state) > 0,
          redo: redoDepth(view.state) > 0,
        }
      );
    },
    formats() {
      if (destroyed) return NO_FORMATS;
      // See "The status bar".
      formatsShort = 0;
      return formatsOf(view.state, MARKDOWN, (upto) => {
        formatsShort = upto;
      });
    },
    parseAll() {
      // Synchronously, from wherever the parse had got to, with no time
      // limit; then applies the tree with an update. Right after mount(),
      // that is everything past the first 3,000 characters at most.
      return afterPendingInput(() => {
        const end = view.state.doc.length;
        if (!syntaxTreeAvailable(view.state, end))
          forceParsing(view, end, Infinity);
      });
    },
    hide() {
      if (destroyed || hidden) return;
      // Read before hiding: a hidden element's scroll position reads as 0.
      // No boxes means `host`, or an element it is in, is hidden already.
      const inner = view.scrollDOM;
      hidden = {
        display: host.style.display,
        scroll:
          host.getClientRects().length === 0
            ? null
            : {
                top: host.scrollTop,
                left: host.scrollLeft,
                innerTop: inner.scrollTop,
                innerLeft: inner.scrollLeft,
              },
        place: place(),
        textSize: sized,
        lineWidth: widened,
      };
      // Whatever has the focus in the editor, its content or a widget,
      // loses it now, rather than whenever the browser notices it's hidden.
      const focused = root.activeElement;
      if (focused instanceof HTMLElement) focused.blur();
      host.style.display = "none";
    },
    show({ focus = false } = {}) {
      if (destroyed) return;
      if (hidden) {
        const {
          display,
          scroll,
          place: was,
          textSize: sizeThen,
          lineWidth: widthThen,
        } = hidden;
        hidden = null;
        host.style.display = display;
        if (scroll) {
          // The lines drawn before hide() are still there, so the scroll
          // range is what it was, and these land where they did.
          host.scrollTop = scroll.top;
          host.scrollLeft = scroll.left;
          view.scrollDOM.scrollTop = scroll.innerTop;
          view.scrollDOM.scrollLeft = scroll.innerLeft;
        }
        // Before the next frame draws, rather than when the browser
        // reports the editor in view again.
        view.requestMeasure();
        // The text changed size, or the column width, while it was hidden,
        // so its lines are other heights now: the same text where it was,
        // not the same offset.
        // Every height the view has is from the other size or width, so
        // the first pass lands by those, which can be lines out; the next,
        // a frame on, by the lines measured then (holdAt()).
        if (was && (sizeThen !== sized || widthThen !== widened)) holdAt(was);
      }
      if (focus) view.focus();
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(selectionFrame);
      selectionFrame = 0;
      selectionListeners.clear();
      views.delete(view);
      followers.delete(follow);
      host.removeEventListener("mousedown", beside);
      view.destroy();
      host.replaceChildren();
      // `host` as the caller gave it: shown, if hide() had hidden it.
      if (hidden) host.style.display = hidden.display;
      hidden = null;
      // Let a waiting rendered() see it.
      notify(count);
    },
  };
}
