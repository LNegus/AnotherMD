import {
  mount as mountCodeMirror,
  setLineWidth as setCodeMirrorLineWidth,
  setSpellCheck as setCodeMirrorSpellCheck,
  setTextSize as setCodeMirrorTextSize,
  setTheme as setCodeMirrorTheme,
} from "./codemirror.ts";
import type { Position, TextCounts } from "./counts.ts";
import { DEFAULT_ENGINE, type EngineId } from "./engines.ts";
import type { FormatAction, Formats } from "./format.ts";
import type { FindAction } from "./search.ts";
import type { Theme } from "./theme.ts";

export type { Theme };

// What the status bar reads (Editor.position() and
// Editor.count(), counts.ts).
export type { Counts, Position, TextCounts } from "./counts.ts";

// What Editor.find() can be asked for (search.ts).
export type { FindAction } from "./search.ts";

// What Editor.format() can be asked for, and what Editor.formats() says
// (format.ts).
export type { FormatAction, Formats } from "./format.ts";

/**
 * What Editor.edit() can be asked for (the Edit menu): undo, redo
 * and select all, as their keys do them.
 */
export type EditCommand = "undo" | "redo" | "selectAll";

// Where GFM's bare autolinks end, as the editor's parser reads them, for
// the exported page's links (autolinks.ts).
export { AUTOLINK_START, AutolinkEnds } from "./autolinks.ts";

// Live preview's look and its code highlighting, as plain data, for the
// exported page (look.ts).
export {
  type CodeRun,
  codeRuns,
  type Declarations,
  type Mark,
  markStyle,
  previewLook,
  type SyntaxRule,
  syntaxRules,
} from "./look.ts";

/**
 * The editor engine's whole public surface. Code outside `src/editor/` uses
 * only this file, and never imports an engine's packages directly. That way
 * the engine can be replaced (editor-specific code stays in one
 * module) without touching file handling or, later, tabs. The engine is
 * CodeMirror 6 (codemirror.ts).
 */
export interface Editor {
  /**
   * Replace the whole document. Edits typed before the call are applied to
   * the old document first, then discarded with it. Does not call `onChange`
   * listeners. A hidden editor (hide()) stays hidden, and show() shows the
   * new document from its top.
   */
  setMarkdown(markdown: string): Promise<void>;
  /**
   * The current document, serialised by the engine. Includes every edit
   * typed before the call, so saving straight after a keystroke keeps it.
   * While the document isn't modified (onModifiedChange), it is exactly
   * the saved text, as mount(), setMarkdown(), reload() or markSaved() was
   * given it, so a save without edits writes the file's own bytes.
   * Rejects if the editor is destroyed before it resolves.
   */
  getMarkdown(): Promise<string>;
  /**
   * getMarkdown()'s text, now, without waiting for anything: for a page
   * that is going (`pagehide`, src/keep.ts), which can't wait for a
   * promise. Edits typed before that have reached the document, as every
   * key's has by the time the page goes. Throws once the editor is
   * destroyed.
   */
  markdownNow(): string;
  /** Call `listener` after each user edit. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;
  /**
   * How long the text getMarkdown() would return is now, in UTF-16 code
   * units, without building it: for the app to decide how long to wait
   * before keeping a document's unsaved text (src/keep.ts), after
   * each edit, so it must cost nothing that grows with the document. Read
   * in an onChange() listener, it counts that edit. 0 once the editor is
   * destroyed.
   */
  length(): number;
  /**
   * Call `listener` each time the document becomes modified, or stops being
   * modified, with the new value. Returns an unsubscribe function. The
   * document is modified while it differs from the saved text: the text
   * mount() or setMarkdown() was given, until markSaved() names another. So
   * the first edit makes it modified, and an edit, undo or redo that brings
   * the text back to the saved text makes it unmodified again.
   * Each engine's module says how it compares, and what it can't detect.
   */
  onModifiedChange(listener: (modified: boolean) => void): () => void;
  /**
   * Call `listener` after any change to the selection or the document, at
   * most once a frame, in a frame callback: for the
   * status bar's position and its pause before counting (src/StatusBar.tsx),
   * and the formatting toolbar's buttons. Every change counts, the
   * user's and the app's: typing, a caret move, a click, find, a reload,
   * setMarkdown(). And after a change to anything else formats() reads:
   * setReadOnly(), either way, and formats() having more to read
   * where its last answer had to be read short, in a long document the
   * parse hadn't reached yet. Returns an unsubscribe function. A listener costs no
   * work that grows with the document, and with none, a change costs a
   * check. The engine's module says how (CodeMirror: codemirror.ts, "The
   * status bar").
   */
  onSelectionChange(listener: () => void): () => void;
  /**
   * Where the main selection's head is, now, counted from 1: its
   * line, and its column, which counts the characters from the line's
   * start the way the caret steps over them, so an emoji is one, and so
   * is a tab. Edits typed before the call that haven't reached the
   * document yet aren't in it; onSelectionChange() listeners read it after
   * they have. The work grows with the length of the head's line before
   * it, not the document's. Reads as before once the editor is destroyed.
   */
  position(): Position;
  /**
   * Count the document's lines, characters and words, and the selection's
   * (what counts is the engine's module's to say, by the app's
   * rule: CodeMirror's counts.ts). The counting runs in slices of a few
   * milliseconds, with the page given back between them, so a key never
   * waits long for it; and it keeps what it counted, so after an edit only
   * what changed is counted again. Calls `done` once with the counts of
   * the document and the selection as they were at the call: in the call
   * itself if the first slice finishes, as it does for a document counted
   * before, and otherwise from a task of its own. A count is dropped, and
   * `done` never called, if the document or the selection changes before
   * it finishes, if the editor is hidden (hide()) or destroyed, or if the
   * returned function is called first. Does nothing in a hidden or
   * destroyed editor. Changes nothing in the document.
   */
  count(done: (counts: TextCounts) => void): () => void;
  /**
   * `markdown`, which getMarkdown() returned, has been written to the
   * document's file: it is the saved text from now on. Edits typed since
   * that getMarkdown() call keep the document modified. Calls the
   * onModifiedChange() listeners if that changes whether it is. Does
   * nothing once the editor is destroyed.
   */
  markSaved(markdown: string): void;
  /**
   * Make the document `markdown`, its file's text as another program has
   * left it (src/document.ts), as one step in the undo history: undo
   * brings back the text it replaced, and the steps before it are all
   * still there. The step never merges with the one before or after it,
   * however close together they come. `markdown` is the saved text from
   * then on, exactly, with its line endings, so getMarkdown() returns it
   * and the document is unmodified; the onModifiedChange() listeners hear
   * of it only if it was modified before. After an undo of the step, the
   * document is modified, and getMarkdown() returns the text it had
   * before, exactly, line endings included. Unlike setMarkdown(), the
   * document's state isn't replaced: the caret and the scroll position
   * stay where they were, or as near as the new text allows, a hidden
   * editor (hide()) stays hidden as it was, and it works while the
   * document is read-only (setReadOnly()), which the app makes it for the
   * reload. Edits typed before the call are applied first, and are in the
   * history before the step. Does not call `onChange` listeners: the
   * reload is the app's, not an edit. Resolves to whether the text
   * changed: false, with no step added, only if getMarkdown() would have
   * returned `markdown` already, byte for byte. Rejects if the editor is
   * destroyed first. The engine's module says how (CodeMirror:
   * codemirror.ts, "Reloading").
   */
  reload(markdown: string): Promise<boolean>;
  /**
   * Stop the document changing (`true`), or let it change again (`false`).
   * While it is read-only, nothing changes it: not typing, pasting,
   * dropping or cutting, and not the engine's own widgets, such as a task
   * list's checkbox. The caret still moves, and getMarkdown() still reads.
   * The app makes it read-only while the document is about to be replaced
   * or closed, so nothing typed then is dropped with it
   * (src/document.ts). Edits typed before the call are applied first, so
   * onModifiedChange() listeners have heard of them when it resolves.
   * setMarkdown() leaves the document as this last left it. Rejects if the
   * editor is destroyed first.
   */
  setReadOnly(readOnly: boolean): Promise<void>;
  /**
   * Resolves once the engine has no rendering in progress. Engines finish
   * some of a document after `mount()` or an edit returns, for example
   * highlighting a code block once its language has loaded. Waits for the
   * next frame first, so work the engine deferred to a frame has started.
   * Never resolves while a part the engine started never finishes. Rejects
   * if the editor is destroyed first. Used by the dev-only test bridge.
   * The engine's module says exactly what it waits for: CodeMirror renders
   * only the part of the document in view (codemirror.ts). A hidden editor
   * (hide()) draws nothing new: it waits for what was drawn when it was
   * hidden, and for that to update.
   */
  rendered(): Promise<void>;
  /**
   * Parse whatever part of the document the engine hasn't parsed yet, now,
   * and resolve once its syntax tree covers the whole document. Includes
   * edits typed before the call. For timing the whole-document parse, which
   * `rendered()` doesn't wait for in an engine that parses only what's in
   * view. Rejects if the editor is destroyed first. Used by the dev-only
   * test bridge.
   */
  parseAll(): Promise<void>;
  /**
   * Forget every answer the ImageURL hook has given, URLs and refusals
   * alike, and draw again, with its new answers, the images in view that
   * didn't load: refused, or failed to load. With `"all"`, every
   * image in view is drawn again, the ones that loaded or are loading too.
   * Images drawn later ask it afresh. The app calls it after a save, which
   * can change what Rust lets load either way, and with `"all"` after a
   * Save As, after which the same source can name a file in another folder
   * (src/images.ts). Changes nothing in the document. Optional, for an
   * engine that doesn't use the hook; CodeMirror's has it.
   */
  retryImages?(which?: "broken" | "all"): void;
  /**
   * Find and Replace, in this editor's document: the
   * whole of it, drawn or not.
   * - `"find"` opens the editor's find panel with the focus in its find
   *   field, and `"replace"` with the focus in its replace field; with the
   *   panel open, each only moves the focus there. The panel opens
   *   looking for the selection, if there is one and it is on one line,
   *   and otherwise for what was last looked for, in any editor.
   * - `"next"` and `"previous"` select the next match after the selection
   *   or the previous one before it, going round the document's ends, and
   *   scroll it into view. They open the panel too, if it is closed, and
   *   the focus stays where it is; but with nothing to look for yet, they
   *   do what `"find"` does. In a long document the match may be selected
   *   a moment after the call, once the matches have been counted.
   * The app calls it for its find keys (src/shortcuts.ts), which work
   * wherever the focus is; everything else is the panel's own, Escape to
   * close it included. None of the four changes the document: only the
   * panel's Replace and Replace All do, each as one undo step, and
   * neither while the document is read-only (setReadOnly()). Does nothing
   * in a hidden editor (hide()) or a destroyed one. It acts a microtask
   * after the call, once any text typed before it has been applied. The
   * engine's module says how (CodeMirror: search.ts).
   */
  find(what: FindAction): void;
  /**
   * Run one formatting action on the selection, as its
   * key does: put the action's Markdown around the selection or at the
   * caret, or take it off where the selection has it already. The
   * actions: `"bold"`, `"italic"`, `"strikethrough"`, `"code"` and
   * `"link"`; `"heading1"` to `"heading6"`, and `"paragraph"` for normal
   * text; `"bulletList"`, `"numberedList"` and `"taskList"`; and
   * `"quote"`. With several selection ranges it acts on them all.
   *
   * One action is one step in the undo history, which never merges with
   * the typing before or after it, and it changes only the marks it
   * names: every other character stays, line endings included. Text that
   * only looks like a mark (a `*` in `5*3`, `1999.` on a paragraph's
   * second line) is never taken for one; where the marks put in would
   * pair with one, it gets a backslash before it, so that it stays text
   * (italic on `5*3` is `*5\*3*`), the one character an action adds
   * that isn't a mark. The selection stays on the same
   * text, so the same action again takes off exactly what it put on, also
   * after an undo and a redo of it. onChange() listeners hear of it, as of
   * typing.
   *
   * Resolves to whether the text changed: false, with nothing done, where
   * the action doesn't apply (in a code block, say), and always in a
   * hidden editor (hide()), a read-only one (setReadOnly()) or a destroyed
   * one. In a long document whose parse hasn't reached the selection, it
   * waits for the parser no longer than a key does, and past that does
   * nothing. It acts a microtask after the call, once any text typed before
   * it has been applied, and leaves the focus where it is: a toolbar's
   * button gives it back with show({ focus: true }). The engine's module
   * has the rules in full (CodeMirror: format.ts).
   */
  format(action: FormatAction): Promise<boolean>;
  /**
   * Undo, redo or select all, exactly as Ctrl+Z, Ctrl+Y and Ctrl+A do in
   * the editor (the Edit menu, src/AppMenus.tsx): undo and redo
   * step through the same history, and do nothing with nothing to undo or
   * redo, or while the document is read-only (setReadOnly()). With the
   * focus in a field of the editor's find panel, they act on the field, as
   * their keys do there: select all selects its text, and undo and redo
   * are its own, never the document's, but straight after a Replace, when
   * those keys are the document's too. The engine's module has the rules
   * (CodeMirror: search.ts, "Edit's items"). It acts a microtask after the
   * call, once any text typed before it has been applied, and leaves the
   * focus where it is. Does nothing in a hidden editor (hide()) or a
   * destroyed one.
   */
  edit(command: EditCommand): void;
  /**
   * Paste `text` as Ctrl+V pastes the same plain text (Edit >
   * Paste, src/AppMenus.tsx): at the caret or over the selection, as one
   * step to undo, with its line breaks taken as Ctrl+V takes them, and
   * through every rule the editor has for a paste (CodeMirror: its own
   * paste handler, given the text as a paste event's). Does nothing while
   * the document is read-only (setReadOnly()), as Ctrl+V does nothing
   * then. It acts a microtask after the call, once any text typed before
   * it has been applied, and leaves the focus where it is. Does nothing in
   * a hidden editor (hide()) or a destroyed one. It never reads the
   * clipboard: the caller gives it the text.
   */
  paste(text: string): void;
  /**
   * Whether edit() with `"undo"` and with `"redo"` would change anything
   * with the focus on `focused` (where it is now, if left out), for the
   * Edit menu's items, which give the focus back before they run: whether
   * the history has a step to undo, and one to redo; or, in a field of the
   * find panel where they are the field's own, whether the field has. False
   * for both once the editor is destroyed. Reads the state as it is,
   * without waiting for typed text.
   */
  history(focused?: Element | null): { readonly undo: boolean; readonly redo: boolean };
  /**
   * What the selection has already, for a toolbar's buttons:
   * - `bold`, `italic`, `strikethrough`, `code` and `link`: whether all of
   *   the selection's text has the format, or the caret is in text that
   *   has, so that format() with that action would take it off;
   * - `heading`: the level of the heading the caret's line is, 0 for
   *   normal text;
   * - `list`: the kind of list item the caret's line is, `"bullet"`,
   *   `"numbered"` or `"task"`, or null;
   * - `quote`: whether the caret's line is quoted;
   * - `disabled`: the actions that do nothing there. In a code span,
   *   bold, italic, strikethrough and link; in a fenced code block, all
   *   but code; on a table's row, headings, normal text, lists and quote;
   *   in an indented code block, an HTML block, and while the document is
   *   read-only (setReadOnly()), all of them.
   * It reads the main selection range (with several, the last one made),
   * and of a long selection only the start, so it costs nothing that
   * grows with the document: cheap enough to call whenever the selection
   * or the text changes. In a long document whose parse hasn't reached
   * the selection, it waits for the parser no longer than a key does, and
   * past that says what it can read without it; onSelectionChange()
   * listeners hear when there is more to read. It changes nothing
   * and dispatches nothing. On a destroyed editor, nothing is on and every
   * action is disabled.
   */
  formats(): Formats;
  /**
   * Take the editor off the screen while another is shown, as an inactive
   * tab's, keeping everything about it for show(): its text,
   * its undo and redo history, its selection, its scroll position and
   * whether it is modified. It hides `host` itself, after reading its
   * scroll position, so each editor needs a host of its own, and the app
   * mustn't hide a shown editor's host any other way. Takes the focus from
   * the editor if it has it. Rebuilds nothing, changes nothing in the
   * document, and calls no onChange() or onModifiedChange() listener.
   *
   * A hidden editor can't be typed in, but the app can still use the rest
   * of this interface: getMarkdown() returns its text as for a shown one,
   * markSaved() clears its marker if the text matches, setReadOnly()
   * holds while it's hidden, its onModifiedChange() listeners are called
   * as before, and destroy() tears it down. setTheme() reaches it, so it
   * is in the current theme when shown, and retryImages() has taken effect
   * by then. While hidden, it does no work beyond finishing what it had
   * started, and no work of its own for a keystroke in the shown editor:
   * at most a listener that sees the keystroke isn't its own and returns,
   * whatever the size of its document. The engine's module says exactly
   * what it does (CodeMirror: codemirror.ts, "Several editors, and hiding
   * one"). Does nothing if it's hidden already or destroyed.
   */
  hide(): void;
  /**
   * Put a hidden editor back on the screen as hide() left it: the same
   * text, undo and redo history, selection and scroll position, in the
   * current theme. So undo undoes this editor's last edit, never another
   * editor's. Shows `host` again. Rebuilds nothing, does not parse the
   * document again, and calls no onChange() or onModifiedChange() listener.
   * With `focus`, gives the editor the focus, with its caret and selection
   * where they were and without scrolling to them; without it, the focus
   * stays where it is. On an editor that isn't hidden, only focuses it, with
   * `focus`. Does nothing once the editor is destroyed.
   */
  show(options?: { focus?: boolean }): void;
  /**
   * Tear the engine down and leave `host` empty, and shown again if hide()
   * had hidden it. Leaves every other editor as it was, hidden or shown.
   */
  destroy(): void;
}

/**
 * Where an image in the document loads from. The app supplies it;
 * the engine calls it for each image it draws. `src` is the image's source
 * as markdown means it: the destination of `![alt](src)`, or of the
 * definition `![alt][ref]` refers to, without `<` and `>` around it, and
 * with backslash escapes and entity references decoded (`a\_b.png` and
 * `a&amp;b.png` are `a_b.png` and `a&b.png`). Percent escapes are left as
 * typed. Resolves to the URL to load it from, or to null if it mustn't load,
 * which the engine draws as a broken image. A rejection counts as null.
 * Calling it changes nothing in the document. The engine calls it once per
 * source per mount(), for images in the lines it draws, and once more per
 * source after each Editor.retryImages().
 */
export type ImageURL = (src: string) => Promise<string | null>;

/**
 * A link the user Ctrl+clicked (Cmd+clicked on macOS) to open it.
 * The app supplies it; the engine calls it once per such click on a link
 * it draws, with the link's URL as Markdown means it: an inline link's
 * destination, or that of the definition a reference link refers to,
 * without `<` and `>`, with backslash escapes and character references
 * decoded; an autolink's or a GFM bare URL's text, with `mailto:` before
 * an email address and `http://` before a bare `www.`; "" for a link with
 * no destination. Every scheme comes here, and relative URLs too: which
 * may open is the app's to say. The click itself moves no caret and adds
 * no selection range, and the engine opens nothing and navigates nothing
 * itself (the CodeMirror engine's livePreview/links.ts).
 */
export type LinkHook = (url: string) => void;

/** What mount() can be given besides the document. */
export interface MountOptions {
  /** Without it, no image loads: every image is drawn as a broken image. */
  imageURL?: ImageURL;
  /** Without it, a Ctrl+click on a link does nothing. */
  openLink?: LinkHook;
  /**
   * The document is unsaved text, not a file's (a tab that comes
   * back with the unsaved text kept for it, src/document.ts). It starts
   * modified, with no saved text to compare it with, so it stays modified
   * whatever is typed or undone, until markSaved() names the text a save
   * wrote; setMarkdown() and reload() name one too. Its undo history starts
   * at the text given, as any mount()'s does.
   */
  unsaved?: boolean;
}

/**
 * The engine this build uses, as ANOTHERMD_ENGINE names it (engines.ts).
 * There is one: CodeMirror 6.
 */
export const engine: EngineId = DEFAULT_ENGINE;

/**
 * Render `markdown` into `host`, replacing whatever `host` held. `host` stays
 * in the document and stays the caller's element; the engine lives inside it.
 * Several editors can be mounted at once, one per tab, each in a host of its
 * own. Mounting one leaves every other editor as it was,
 * except that the new one takes the focus; Editor.hide() takes the others
 * off the screen.
 */
export const mount: (
  host: HTMLElement,
  markdown: string,
  options?: MountOptions,
) => Editor = mountCodeMirror;

/**
 * Tell every editor, those mounted now and those mounted later, hidden ones
 * included (Editor.hide()), that the page's theme is `theme`.
 * The app calls it whenever its theme changes (src/theme.ts),
 * having set `data-theme` on <html>: the editors take their colours from
 * the page's theme themselves, as custom properties (src/themes.css),
 * and this says whether that theme is dark. Until the first call,
 * editors are light. Changes nothing in any document, and keeps each
 * editor's selection, scroll position and undo history: the editor isn't
 * mounted again. The engine's module says how it themes itself
 * (CodeMirror's: theme.ts).
 */
export const setTheme: (theme: Theme) => void = setCodeMirrorTheme;

/**
 * Turn the webview's own spell check on or off in every editor, those
 * mounted now and those mounted later, hidden ones included.
 * The app calls it with its setting (src/settings.ts). Off until
 * the first call, as the engine has it by itself. It only says whether the
 * webview may check the text: the checking and its dictionaries are the
 * webview's. Changes nothing in any document, and keeps each editor's
 * selection, scroll position and undo history: the editor isn't mounted
 * again. An editor takes it a microtask after the call, once any text
 * typed before it has been applied.
 */
export const setSpellCheck: (on: boolean) => void = setCodeMirrorSpellCheck;

/**
 * Draw every editor's text `px` pixels high, those mounted now and those
 * mounted later, hidden ones included; or with null, at the engine's own
 * size, which is how it is until the first call. The app
 * calls it with its setting (src/settings.ts). Everything the editor draws
 * of the text follows, live preview's headings included, and nothing
 * outside the editor does. Changes nothing in any document, and keeps each
 * editor's selection and undo history: the editor isn't mounted again. The
 * text stays where it is on the screen: the caret if it is in view, and
 * otherwise the first line in view, in a hidden editor once it is shown.
 * An editor takes it a microtask after the call, once any text typed
 * before it has been applied. The engine's module says how (CodeMirror's:
 * codemirror.ts, "Spell check and the text size").
 */
export const setTextSize: (px: number | null) => void = setCodeMirrorTextSize;

/**
 * Put every editor's text in a column `ems` wide, in `em` of its text,
 * centred in its host, those mounted now and those mounted later, hidden
 * ones included; or with null, across the host's whole width, which is how
 * it is until the first call. The app calls it with its
 * setting (src/settings.ts). The width is the column's, in `em` of the
 * editor's text, so the column holds the same text at every text size
 * (setTextSize()): at the default 16 px, 44 is 704 px.
 * What the editor draws in a line stays in the column, and
 * the space beside it is the editor's, in its background: the host still
 * scrolls, with its scroll bar at its edge, and a press there acts as a
 * press at that height in the text, at the near end of the row there.
 * Nothing outside the editor changes, and nor does an export. Changes
 * nothing in any document, and keeps each editor's selection and undo
 * history: the editor isn't mounted again. The text stays where it is on
 * the screen, as for setTextSize(). An editor takes it a microtask after
 * the call, once any text typed before it has been applied. The engine's
 * module says how (CodeMirror's: codemirror.ts, "The line width").
 */
export const setLineWidth: (ems: number | null) => void =
  setCodeMirrorLineWidth;
