import { useSyncExternalStore } from "react";
import { type Editor, type ImageURL, mount } from "./editor/index.ts";
import {
  type ExportKind,
  type ExportReport,
  exportTabClosed,
  runExport,
} from "./export/index.ts";
import {
  type AlreadyOpen,
  answerClose,
  askToSave,
  checkFiles,
  type CloseAs,
  closeDocument,
  type Conflict,
  discardUnsaved,
  type FileChange,
  keepUnsaved,
  type KeptDocument,
  listenForNotices,
  type Loaded,
  type LoadedDocument,
  newFile,
  openFile,
  openPassed,
  type RecoveryOffer,
  recoveryOffers,
  reloadDocument,
  type Reopened,
  reopenClosed,
  resolveRecovery,
  type RestoredSession,
  restoreSession,
  revealDocument,
  saveFile,
  saveFileAs,
  setModified,
  setTabs,
  type Unreadable,
} from "./files.ts";
import type { FileAction, FileNoticeState } from "./FileNotice.tsx";
import { linkAddress, openLink } from "./host.ts";
import { tauriImageURL } from "./images.ts";
import { type KeepFailure, Keeper } from "./keep.ts";
import { clearRecentFiles, openRecent } from "./recent.ts";
import { downloadNotice, updateClosing } from "./update.ts";
import { maximiseLook } from "./windowFrame.ts";
import { Watcher } from "./watch.ts";

// The document controller: the open
// tabs, each a Rust document with its own editor, and New, Open, Open
// Recent, Save, Save As and closing, for the menus, the tab bar, the
// shortcuts and the dev-only test bridge (src/App.tsx).
//
// The tabs are an ordered list, one of them active (`tabs`, `active`).
// Each has its own editor, mounted in an element of its own inside the
// container App renders (`host`), which keeps its text, undo history,
// selection and scroll position while another tab is shown
// (Editor.hide() and Editor.show()). Each has its own file label, modified
// flag and status line, and the window shows the active tab's. Whenever
// the order or the active tab changes, Rust hears of it (`set_tabs`, one
// call at a time, `tabsReporter()`), and titles the window from it. It
// hears each untitled tab's number with them (`untitledNumbers`), so the
// title and its questions about unsaved changes name the tab as the tab
// bar and the title row do: `Untitled 2`.
//
// Opening adds a tab at the end and makes it active: New, Open, Open
// Recent, restoring a recovery copy, and opening a file passed to the app
// on the command line or by the OS, or by a second launch of the app,
// which hands its file to this one. Each goes through
// `openWith()`, with a function that has Rust load the document
// (src/files.ts). If Rust has the file open already (one tab per
// file), it reads nothing, and its tab becomes active instead. Opening
// drops nothing, so it asks nothing.
//
// Reopening a closed tab (Ctrl+Shift+T, `reopenClosedTab()`) puts
// the most recently closed file back in a new tab where its tab was, made
// active: Rust keeps the files closed while it runs and reopens them from
// that list (`reopen_closed`, src-tauri/src/session.rs), and this side
// keeps where each tab was (`closed`). If that file is open again, its tab
// becomes active instead, and the file is off Rust's list too. Each press
// goes one further back.
//
// As the app starts (`start()`), in this order: the offers of the
// recovery copies saves left behind, each answered before the next step,
// so a restored copy is what its tab opens; then the tabs open at the last
// quit (`restore_session`), in order, with the same tab active, each at its
// top, unmodified or with the unsaved text kept for it, and the
// files that couldn't be opened named in the status line; then a file
// passed on the command line or by the OS, in a new tab or its own, made
// active. A tab opened during the start is kept, after the last session's,
// and stays active if the session doesn't have it.
//
// Closing a tab (its close button, `closeTab()`) asks about its unsaved
// changes first (`closeStep()`): Save, Don't Save or Cancel, in
// Rust's native dialog, with the tab shown. Then Rust forgets the document
// (`close_document`), and the tab to its right becomes active, or the one
// to its left if it was the last. A tab with nothing unsaved goes unasked
// only if Rust, reading its file as it closes, finds its text there
// ("Kept copies" below). A request to close the window or quit,
// which Rust passes on as a notice (`listen()`), asks nothing: it
// has every unsaved tab's text kept, and the window closes once it is all
// on disk (`closeRequested()`, and "Unsaved text, kept" below). Rust passes
// on every request, not only those it knows have unsaved changes: its
// flags hear of an edit only after the edit, and this side decides by the
// editors themselves. Until Rust has this side's channel, or if it
// refuses it, Rust can't pass a request on, so it asks itself: Close
// Without Saving, or Cancel.
//
// The tab menu's closes of several tabs (src/TabMenu.tsx, `closeTabs()`):
// Close others, Close to the right, Close saved and Close all. Each closes
// the tabs it names as it is picked, one at a time, left to right, each
// exactly as its close button would, question and all, and stops at the
// first tab that stays: Cancel, a save that fails or a cancelled Save As.
// Nothing is dropped without that tab's own Don't Save. One runs at a
// time; while it does, the menu's closes wait for it.
//
// Unsaved text, kept. Each tab's
// unsaved text is kept in a copy in Rust's private folder
// (src-tauri/src/keep.rs) after a pause in typing, by the keeper
// (src/keep.ts), which follows each tab from when it is mounted: every
// edit (Editor.onChange) gets a number, which the tab's saves carry, so
// that Rust drops a keep that arrives after newer text was kept or saved. A save that writes after its tab's text has gone back to
// what the file held before leaves that text unsaved with no edit to say
// so: it counts as one, so it is kept too (`written()`). If a keep fails,
// the tab's status line says so once, and the next pause tries again
// (`keepFailed()`). Closing the window keeps every unsaved tab's text
// first (`Keeper.flush()`), untitled tabs included, and asks only about a
// tab whose text couldn't be kept, as closing that tab would; Don't Save
// then removes its copy (`Reporter.drop()`). No document is closed in
// Rust for it. At the next start, after a close or a
// crash alike, Rust gives the copies back with the last session's tabs
// (`restore_session`), but for those whose file holds their text already,
// which it removes: each in its place, with its kept text, unsaved,
// at its top, its undo history starting there, and its copy still its
// own until it is saved or closed. The status line says how many came
// back; if such a tab's file has changed or gone since, the first check
// for outside changes says so, with the notice and the marker every such
// tab gets ("Outside changes" below), and its Save asks. One that can't be
// shown stays open in
// Rust, with its copy, and is shown when its file is next opened
// (`unshownKept`). Rust alone decides whether kept text is still its
// file's (src-tauri/src/document.rs, `add_kept`): text it gives back
// without its file, because another tab has that file open or its
// records don't confirm the text is that file's still, is shown as Rust
// has it, untitled, in a tab called Recovered, as Rust calls it in the
// window's title and its questions, which says which file the text was
// kept for. This side never makes such text a file's again: it reaches a
// file only through Save As, which asks before replacing one.
//
// Kept copies go in one place, on proof (decided on 2026-11-16).
// A copy is the only other place its tab's text is, so Rust removes one
// through one function only (src-tauri/src/document.rs,
// `Documents::remove_copy`), and only when the user has settled the text
// or a read of the file made for that purpose has just found it there:
// - a Save or Save As of the tab that wrote its text (`written()`);
// - Don't Save chosen for the tab: at its close (`closeStep()`,
//   `closeDocument` with `discard`), or as the window closes
//   (`Reporter.drop()`);
// - the close of a tab with nothing unsaved, where Rust reads the file in
//   the same step and finds the tab's text in it, byte for byte
//   (`closeTabNow()`, `closeDocument` with `unchanged` and that text); if
//   the file holds anything else, has gone or can't be read, the tab
//   doesn't close, and is asked about;
// - the next start, for a copy whose file holds its text.
// Nothing else removes one: not an undo back to the saved text, which
// only clears the tab's marker (`flag()`); not a reload, by itself or
// agreed to; not a check's reply; not a save or a keep that failed or was
// cancelled; not a window close, stopped or not. So a copy can outlive
// its tab's unsaved changes. The keeper then keeps the tab's text in its
// place after each pause, and as the window closes (src/keep.ts), so it
// never brings back text the tab no longer has: after an undo it holds
// the saved text again, which the next start finds in the file.
//
// Outside changes.
// Another program may change, move or delete a tab's file while it is
// open. Rust checks the open documents' files when the watcher asks
// (src/watch.ts: about every 2 s, and when the window gains focus; it
// starts once the start has opened its tabs), and replies with each file
// that has moved to a new state: `changed`, `gone` or `unchanged`
// (src-tauri/src/watch.rs). Each tab keeps what was last said of its file
// (`disk`), and `fileChanged()` decides what a change does:
// - A tab with no unsaved changes whose file changed reloads by itself
//   (`reloadSoon()`), with no bar and no marker: its status line says
//   "Reloaded: changed by another program." Never while it is being typed
//   in: the reload waits until the tab has been left alone for `QUIET_MS`,
//   and whether it still has no unsaved changes is decided when the
//   reload's turn comes. If it has by then, it is a tab with unsaved
//   changes whose file changed, below. If the reload fails, the status
//   line says why, and the tab gets the marker and the notice.
// - A tab with unsaved changes whose file changed is never reloaded
//   unasked. It gets a marker on its tab, and, while it is the active tab,
//   a notice above the editor (src/FileNotice.tsx), which is not a dialog:
//   Reload, which asks first, or Keep this text, which hides the notice
//   and changes nothing. From then on the change is the user's to settle
//   (`noticed`): the tab doesn't reload by itself, even with its changes
//   undone, until its file is as the tab knows it again, or it is reloaded
//   or saved. A further change shows the same notice again.
// - A tab whose file was moved or deleted counts as having unsaved changes
//   (`lost`), since its text is nowhere else: it shows the unsaved marker,
//   closing it asks, its text is kept like any unsaved tab's, but straight
//   away, and the notice offers Save As ("A file that went" below).
// A reload (`reloadHeld()`) waits for the tab's saves, and is one of its
// writes, so a Save asked for during it waits for the reloaded text. The
// tab is read-only from before the question, or from the start of a
// reload by itself, until the new text is in place. Rust reads the file,
// and makes it the document's saved text (`reload_document`); the editor
// then takes the text as one undo step (Editor.reload()), so Ctrl+Z brings
// back the text it replaced, unsaved, which is kept again after the next
// pause. A copy the tab had stays, and holds the reloaded text after the
// next pause. The app's own writes
// are never told as changes: Rust leaves them out, and a Save, a Save As
// or a reload that succeeds leaves the tab with nothing said of its file
// (`matches()`).
//
// Revert to Saved is the
// File menu's command, with no key, for the active tab while it has a file
// and unsaved changes (`DocumentState.revertible`). It is the notice's
// Reload without the question (`revert()`): the file as it is on disk now
// replaces the tab's text as one undo step, never merged with the steps
// around it, so Ctrl+Z brings the unsaved text back, which is why nothing
// is asked. It takes the same turn, hold and read as that Reload
// (`reloadHeld()`), so the kept copy, what is said of the file, and a
// file that has gone or can't be read go exactly as they do for it; only
// the status line's words are its own.
//
// Each tab's file work is its own (decided on 2026-11-15):
// nothing about one tab's file makes another tab wait, and typing waits
// for none of it.
// - Its Saves, Save As and reloads run one at a time
//   (`oneWriteAtATime()`), each a call to Rust about that tab's file, and
//   none is sent while Rust's close of the tab, which reads its file, is
//   on its way.
// - What the checks find for it waits in line too (`ahead`), and is heard
//   only once none of those calls is on its way (`hear()`), and then
//   against the tab as it is by then. A check's reply and a save's can
//   arrive in either order, whichever Rust did first, so each change says
//   how many of its document's saves and reloads it was found after
//   (`FileChange.after`), and each tab counts those it has heard succeed
//   (`era`): a change from before one of them is dropped, since it no
//   longer holds, and one from after is heard after it.
// - Its reloads, with their question, and its close take turns
//   (`tabAction()`), apart from the other tabs'. A reload is not one of
//   the window's actions (below): a file that is slow to read holds its
//   own tab's reload, saves and close, and nothing else.
//
// A file that went (decided on 2026-11-16). The moment any read
// finds a tab's file missing, the tab counts as unsaved (`lost`), and its
// text as it is then is kept, at once, whatever the keeper had settled
// before (`fileGone()`, `Keeper.protect()`). Any read: a check's reply
// that it has gone, Rust's read as the tab closes with nothing unsaved,
// or its refusal to close it because a check found the file gone before
// (`checked()`), a save's check (`writeOrAsk()`), or a reload
// (`reloadHeld()`). A file that read at the tab's close finds holding
// other bytes than the tab's counts the same: the tab's text is nowhere
// else. From then on only the user settles it: a Save or a
// Save As that writes the tab's text, the notice's Reload, which asks, or
// Don't Save as the tab or the window closes. Nothing else clears it
// (`matches()`), and no reply does:
// - A file that comes back at the path, with the bytes the tab knew or
//   with others, is a change in a tab with unsaved changes: the notice
//   offers Reload, which asks, and Keep this text (`fileBack()`,
//   `fileDiffers()`). The tab stays unsaved, and its copy stays.
// - Such a tab never reloads by itself. A tab reloads by itself only if
//   its file has stayed there since the tab was last loaded or saved,
//   which is decided when the reload's turn comes (`reloadHeld()`), and
//   again by Rust as it reloads, since the reply that told the file gone
//   may still be on its way (`reloadDocument`, with `alone`).
// - Nor does such a tab close unasked. With that reply still on its way
//   the tab may look as if it had nothing unsaved, so Rust decides this
//   too as it closes the document (`closeDocument`, with `unchanged`):
//   it refuses, whatever is at the path by then, and the tab is asked
//   about (`checked()`).
//
// No tab closes unasked on what the webview has heard (decided on
// 2026-11-17). Replies arrive in any order, so a tab that looks
// as if it had nothing unsaved closes only if Rust, in the step that
// closes its document, reads its file and finds the tab's text in it:
// the text the tab holds then, which goes with the close, compared with
// the file's bytes one by one, never by the length and checksum Save
// checks a file by, which two different texts can share (decided on
// 2026-11-18). Anything else, and Rust refuses, changing nothing:
// the tab stays, its text is kept at once, and it is asked about, as a
// tab with unsaved changes is (`checked()`).
//
// What a check found is only as new as its look, and nothing ever waits
// for one:
// - While something about a tab's file isn't known yet (`unsure()`: a
//   check that could tell of it is out, or failed, or what one found
//   hasn't been heard), the tab is taken as one with unsaved changes by
//   anything that would drop its text: closing it asks, and closing the
//   window keeps its text, which the next start brings back, or removes
//   if the file holds it. Neither waits for the check. So a check that is
//   slow, or never answers, holds nothing: not a close, not New or Open,
//   not typing.
// - Text kept for that reason stays kept, whatever the check says and
//   whether or not the window closes, as every copy does.
// While a step of a close request runs no check starts (the watcher is
// paused) and no reload does, and the checks stop once the window is
// going. What a check already out finds is still heard as it comes.
//
// A tab is read-only while it is asked about, and once the question is
// settled until it has gone or the close doesn't happen after all
// (`hold()`): typing into a tab about to be dropped would drop that too,
// unasked. Closing the window holds every tab, the unmodified ones too,
// until the window has gone, the close is stopped, or it waits for a
// tab's file between two steps.
//
// These actions (opening, reopening a closed tab, restoring the last
// session's tabs, closing a tab and close requests) run one at a time, in
// the order they were asked for (`oneActionAtATime()`), so a close request
// asks about every tab there is when its turn comes, and none adds a tab
// the window then takes with it. Once Rust has taken an answer to close
// the window, none runs at all. Switching tabs isn't one: it drops
// nothing, and it happens at once.
//
// None of them waits there for a tab's own file: a
// save or a reload that is slow to answer, or never does, holds its own
// tab's close and the window's, and no other tab's close, no New, no
// Open and no typing. So a tab's close and a close request each go in
// steps (`closeTabNow()`, `closeRequested()`): a step takes its turn
// among these actions, asks or answers, and ends; whatever it has to wait
// for of a tab's saves and reloads, the save chosen when asked included,
// and of Rust's close of a tab's document, which waits its turn behind
// any read of that tab's file, is waited for between steps, outside the
// line, with the tabs taking typing. The next step looks at the tabs as
// they are by then.
//
// Each tab's Save and Save As run one at a time, in the order they were
// asked for (`oneWriteAtATime()`). The question about a tab's unsaved
// changes waits for them first, as does closing it: a save already asked
// for decides whether anything is unsaved, and writes before Rust forgets
// the document.
//
// The unsaved-changes marker is each editor's (Editor.onModifiedChange).
// The controller shows it in the tab bar and the title row, and reports it to
// Rust, which titles the window with the active tab's (`set_modified`),
// and does nothing else with it.
//
// Questions for the user go through `ask()`, one at a time, which the
// prompt shows (src/Prompt.tsx): this file's, and whether to check for
// updates automatically (src/update.ts). The question about unsaved
// changes is the exception: Rust asks it, in a native dialog
// (src-tauri/src/unsaved.rs). The question about updates, which nothing
// the user does is waiting on, also waits for Rust's own dialogs and the
// actions that show them (`askIfFree()`). Save asks two
// (src-tauri/src/save.rs): when the file has changed on disk since it was
// opened or last saved (Overwrite or Cancel), and when it is gone (Save
// anyway, Save As or Cancel). Restoring a recovery copy is asked about as
// the app starts (`recover()`) and when a file that has one is opened
// (`openWith()`). Restore for a file that is open in a tab closes that tab
// first, asking if it has unsaved changes, then opens the restored file in
// a new tab (`restore()`). An offer counts as answered only once Restore
// or Delete has succeeded: Not now, a cancelled question, or a restore or
// delete that failed leaves it to be asked about again the next time its
// file is opened. The start asks about each offer once, though: the
// session's files, those of its tabs with kept text too, and the file
// passed in, opened just after, don't ask again about an offer the start
// has just asked about.

/** A tab, as the tab bar shows it. */
export interface TabState {
  /** Tells the tab apart from every other, for `activate()` and `closeTab()`. */
  readonly key: number;
  /**
   * Its file's name, or `Untitled`, with a number after it from the second
   * untitled tab on: `Untitled 2`. `Recovered`, numbered likewise, for
   * unsaved text that came back without its file.
   */
  readonly name: string;
  /** Its file, as Rust gave its path; null while untitled. */
  readonly path: string | null;
  /** Whether it has unsaved changes. */
  readonly modified: boolean;
  /** Whether it is the active tab, the one shown. */
  readonly active: boolean;
  /**
   * Whether its file has changed on disk, or gone (moved or deleted), in a
   * way the user is told of with a marker on the tab (src/TabBar.tsx).
   * Absent when there is nothing to tell.
   */
  readonly disk?: "changed" | "gone";
}

/** What the title row, the menus, the tab bar and the empty state show. */
export interface DocumentState {
  /** Whether a tab is open: false until the first Open or New. */
  readonly shown: boolean;
  /**
   * The active tab's file, as Rust gave its path, or its name in the tab
   * bar while it is untitled: `Untitled 2`.
   */
  readonly label: string;
  /** Whether the active tab has unsaved changes. */
  readonly modified: boolean;
  /**
   * Whether Revert to Saved acts on the active tab (`revert()`): it
   * has a file, and unsaved changes.
   */
  readonly revertible: boolean;
  /**
   * Whether one of the tab menu's closes of several tabs is under way
   * (`closeTabs()`): the menu's closes wait until it has finished.
   */
  readonly closingTabs: boolean;
  /**
   * What the active tab's last action did, if it says: `Saved just now`
   * (SAVED), `Save failed: …`. With no tab, what the last action did.
   */
  readonly status: string;
  /**
   * When the status was said, a number that grows each time a status line
   * is set, even to the words it had: what tells the status bar a
   * message is new, to show it for a while when the bar is hidden
   * (src/StatusBar.tsx). A tab shown again brings back its own.
   */
  readonly statusSaid: number;
  /**
   * The status line's tooltip, when it has more to say than the status:
   * an export's file and the images it left out, or the size a
   * save wrote. Null otherwise, when the tooltip is the status
   * itself.
   */
  readonly statusTip: string | null;
  /**
   * When the active tab was last saved while the app has been open, as
   * `Date.now()` had it; null if it hasn't been. The status bar says how
   * long ago while the status line says only SAVED, or nothing.
   */
  readonly savedAt: number | null;
  /** The question the user is being asked, if any (`ask()`). */
  readonly question: Question | null;
  /**
   * The active tab's notice that its file has changed on disk, or gone
   * (src/FileNotice.tsx), if it has one to show.
   */
  readonly notice: FileNoticeState | null;
  /** The tabs, in order. */
  readonly tabs: readonly TabState[];
}

/** A question for the user (`DocumentController.ask()`). */
export interface Question {
  /**
   * The file it is about, as Rust gave its path, if it names one: the
   * prompt shows its name first, then its folder, quieter, with the whole
   * path as the tooltip, and the message calls it this file.
   */
  readonly file?: string;
  /**
   * The question in a few words, for one that names no file: the prompt
   * shows it first, as the file's name would be, and is named by it.
   */
  readonly title?: string;
  readonly message: string;
  /** The answers, as the prompt's buttons, in order. */
  readonly choices: readonly string[];
  /**
   * The answer that changes nothing: it has the focus, and Escape gives it.
   * Null for a question every answer of which changes something: no button
   * has the focus as it opens, so Enter answers nothing, and Escape puts it
   * away unanswered (`ask()` resolves to null).
   */
  readonly safe: string | null;
}

/** A question with an answer that changes nothing, which `ask()` always gets. */
export type SafeQuestion = Question & { readonly safe: string };

// Save's and the recovery copies' answers.
const OVERWRITE = "Overwrite";
const SAVE_ANYWAY = "Save anyway";
const SAVE_AS = "Save As…";
const CANCEL = "Cancel";
const RESTORE = "Restore";
const DELETE_COPY = "Delete the copy";
const NOT_NOW = "Not now";
const RELOAD = "Reload";

/**
 * How long a tab must have been left alone, with no edit, before it
 * reloads by itself, in ms: 2 s or so.
 */
export const QUIET_MS = 2000;

/** What the status line says of a tab that reloaded by itself. */
const RELOADED_ALONE = "Reloaded: changed by another program.";
/** What the status line says once the notice's Reload has reloaded a tab. */
const RELOADED = "Reloaded from disk";
/** What the status line says once Revert to Saved has reverted a tab. */
const REVERTED =
  "Reverted to the file on disk. Undo brings the unsaved changes back.";
/**
 * What the status line says of a tab with nothing unsaved that is asked
 * about all the same before it is dropped (`DocumentController.unsure()`).
 */
const UNSURE =
  "AnotherMD hasn't yet heard whether another program has moved or deleted this file, so it asks before dropping this tab's text";

/**
 * What the status line says of a tab with nothing unsaved whose file, read
 * as the tab was about to close, didn't hold the tab's text: it held other
 * bytes, wasn't there, or couldn't be read. Or which Rust didn't read,
 * because a check had already found it gone
 * (`DocumentController.checked()`).
 */
const MISSING =
  "This tab's file no longer holds its text (another program has changed, moved or deleted it, or it can't be read), so AnotherMD asks before dropping this tab's text";

/** Closing the window, or quitting, as the status line names it. */
const CLOSE = "Close";
/** Closing a tab, as the status line names it. */
const CLOSE_TAB = "Closing the tab";

/**
 * Which tabs one of the tab menu's closes of several tabs closes
 * (`DocumentController.closeTabs()`), from the tab clicked: every other
 * tab, the tabs after it, every tab with nothing unsaved, or every tab.
 */
export type TabsToClose = "others" | "right" | "saved" | "all";

/** Each of the tab menu's closes of several tabs, as the status line names it. */
const CLOSE_TABS: Readonly<Record<TabsToClose, string>> = {
  others: "Close others",
  right: "Close to the right",
  saved: "Close saved",
  all: "Close all",
};

/**
 * Has Rust load the next document, or give back the one that has its file
 * open already: `null` if the user cancelled.
 */
export type Loader = () => Promise<Loaded | null>;

/** Ends a hold on a tab (`DocumentController.hold()`). */
type Release = () => void;

/** A close of a tab, from step to step (`DocumentController.closeTabNow()`). */
interface Close {
  /** What closes it, as its status line names it. */
  readonly action: string;
  /** The hold that keeps the tab read-only, while it has one. */
  release: Release | null;
  /** Whether the answer was Don't Save: it goes as it is, unasked. */
  discarded: boolean;
  /** What its status line says is still here, if it doesn't close. */
  still: string;
  /** Where the tab was among the tabs when it left them. */
  index: number;
  /**
   * Rust's answer, on its way, to the close it was sent for a tab with
   * nothing unsaved (`closeStep()`, `check`): whether it closed.
   */
  checked: Promise<boolean> | null;
}

/**
 * What a step of closing a tab came to (`closeStep()`):
 * - `closed`: it has gone, and so has its document.
 * - `kept`: the user cancelled.
 * - `save`: the user chose Save.
 * - `wait`: a save or a reload of the tab's own is under way.
 * - `check`: it has nothing unsaved. Rust has been sent its close, for
 *   which it reads the tab's file, and closes the document unless the file
 *   has gone or can't be read (`Close.checked`).
 * - `drop`: the user chose Don't Save, and the tab has left the tabs. Rust
 *   has been sent its close.
 */
type CloseStep = "closed" | "kept" | "save" | "wait" | "check" | "drop";

/**
 * A request to close the window, from step to step
 * (`DocumentController.closeRequested()`).
 */
interface WindowClose {
  /** Its number, which the answer gives back to Rust. */
  readonly request: number;
  /**
   * The tabs whose text couldn't be kept and whose answer was Don't Save,
   * each with the number of its last edit then: an answer holds for that
   * text only.
   */
  readonly dropped: Map<Tab, number | undefined>;
}

/**
 * What a step of settling a close request came to (`closeRequestedNow()`):
 * - `settled`: it is answered, or can't be.
 * - `wait`: a save or a reload of some tab is under way, which decides
 *   what is unsaved. The caller waits for it, and comes back.
 * - `save`: the user chose Save for this tab. The caller saves it, and
 *   comes back; the tab is read-only until `release` is called.
 */
type WindowCloseStep =
  | "settled"
  | "wait"
  | { readonly save: Tab; readonly release: Release };

/**
 * How to open a file whose document Rust is still closing
 * (`DocumentController.openNow()`): once `after` has ended, with `load`.
 */
interface Reopening {
  readonly after: Promise<unknown>;
  readonly load: Loader;
}

/**
 * A recovery copy can't be restored yet: its file's document is being
 * closed. `after` ends when that is over (`DocumentController.restore()`).
 */
class StillClosing extends Error {
  readonly after: Promise<unknown>;
  constructor(after: Promise<unknown>) {
    super("its document is still closing");
    this.after = after;
  }
}

/** A tab closed while the app runs, for `reopenClosedTab()`. */
interface ClosedTab {
  /** The id its document had, which Rust's `reopen_closed` gives back. */
  readonly id: number;
  /** Its file, as Rust gave its path. */
  readonly path: string;
  /** Where it was in the tabs when it closed. */
  readonly index: number;
}

/** How many closed tabs are kept: as many as Rust keeps (session.rs). */
const CLOSED_LIMIT = 20;

/** No recovery offers. */
const NO_OFFERS: ReadonlySet<number> = new Set();

/** An open tab. */
interface Tab {
  readonly key: number;
  readonly editor: Editor;
  /** The element its editor is mounted in, inside the container. */
  readonly element: HTMLElement;
  /** The Rust document its contents came from, which saves pass back. */
  readonly id: number;
  /** Its file, as Rust shows it; null while untitled. */
  path: string | null;
  /**
   * Whether, while untitled, it is called Recovered, as Rust calls its
   * document: unsaved text that came back without the file it was kept for
   * (`KeptDocument.keptFor`).
   */
  readonly recovered: boolean;
  /** What the toolbar shows for it. */
  label: string;
  /**
   * Whether it has unsaved changes: its text differs from its saved text
   * (`edited`), or its file has gone, so that its text is nowhere else
   * (`lost`). See `flag()`.
   */
  modified: boolean;
  /**
   * Whether its editor's text differs from its saved text
   * (Editor.onModifiedChange).
   */
  edited: boolean;
  /** When it was last edited, by `performance.now()`: for `reloadSoon()`. */
  typed: number;
  /**
   * What the checks last said of its file, unless it is as the tab
   * knows it: it holds other bytes than the tab was opened, last saved or
   * reloaded with, or it has gone (moved or deleted).
   */
  disk: "changed" | "gone" | null;
  /**
   * Whether a read has found its file missing since the tab was last
   * loaded or saved (`fileGone()`): its text may be nowhere else, so it
   * counts as having unsaved changes, and never reloads by itself,
   * whatever is at the file's path since. Only a Save, a Save As or a
   * Reload the user agreed to clears it (`matches()`).
   */
  lost: boolean;
  /**
   * Whether what `disk` says is the user's to settle: the tab shows its
   * marker, and its notice while it is active, and doesn't reload by
   * itself.
   */
  noticed: boolean;
  /** Whether Keep this text has hidden its notice, until a later change. */
  dismissed: boolean;
  /**
   * How many of its own saves, Save As and reloads it has heard succeed:
   * after each, Rust counts its file as unchanged, and says nothing
   * (`matches()`). Rust counts them too, and says with each change how
   * many it was found after (`FileChange.after`).
   */
  era: number;
  /**
   * How many of its own calls to Rust about its file (a Save, a Save As
   * or a reload) are on their way, or answered with what follows not all
   * in place yet (the editor's saved text, the flag, the kept copy): see
   * `own()`.
   */
  own: number;
  /**
   * The changes checks found for it that haven't been heard yet, in the
   * order they came: each waits until none of the tab's own calls is on
   * its way, and is heard then, against the tab as it is by then
   * (`hear()`).
   */
  ahead: FileChange[];
  /**
   * How many checks had started (`Watcher.sent()`) when the last of its
   * own saves or reloads to succeed was sent to Rust; none, if it has had
   * none. What a check that started by then may still tell of the file,
   * the tab's close leaves to Rust's read of it: see `unsure()`.
   */
  since: number;
  /**
   * Its last reload or close asked for, each with its question. See
   * `tabAction()`.
   */
  acting: Promise<unknown>;
  /**
   * How many of its own saves, reloads and tab actions are waiting or
   * running: with none, its close needn't wait for it first
   * (`closeTab()`).
   */
  busy: number;
  /**
   * How many of its own saves and reloads are waiting their turn or
   * running (`oneWriteAtATime()`): file work a window close waits for,
   * outside the window's line (`working()`).
   */
  writes: number;
  /** Its wait to reload by itself, while it waits (`reloadSoon()`). */
  reloadTimer: ReturnType<typeof setTimeout> | null;
  /** Whether a reload by itself is waiting its turn (`reloadAlone()`). */
  queued: boolean;
  /** Whether the notice's Reload is waiting its turn, or running. */
  asked: boolean;
  /** Whether Revert to Saved is waiting its turn, or running (`revertTab()`). */
  reverting: boolean;
  /** Its status line: what its last action did, if it says (`note()`). */
  status: string;
  /**
   * When its status line was last set, as a count of every status line
   * set in the app (`note()`): told apart from one set to the same words
   * again.
   */
  said: number;
  /**
   * When it was last saved, as `Date.now()` had it, by a Save or Save As
   * since it opened (`written()`); null until then. See DocumentState.
   */
  savedAt: number | null;
  /**
   * Its status line's tooltip, while the status is the export's (`tell()`)
   * or a save's (`write()`, `writeAs()`).
   */
  tip: ExportReport | null;
  /** Tells Rust whether it is modified (`reporter()`). */
  readonly report: Reporter;
  /**
   * What its status line said when its unsaved text last couldn't be kept
   * after a pause, until a keep of it succeeds: said once (`keepFailed()`).
   */
  unkept: string | null;
  /** How many holds keep it read-only (`DocumentController.hold()`). */
  holds: number;
  /** Its last Save or Save As asked for. See `oneWriteAtATime()`. */
  writing: Promise<void>;
  /**
   * Whether Rust has been asked to close it as a tab with nothing unsaved,
   * and hasn't answered (`closeTabNow()`): it is still shown, read-only,
   * and Rust is told the tabs without it (`reportTabs()`), so the window's
   * title goes straight to the next tab if it closes.
   */
  leaving: boolean;
  /** Whether it has been closed: taken out of the tabs, its editor gone. */
  gone: boolean;
}

/**
 * A Save or Save As of `tab` on its way, and the troubles Rust has told of
 * in `tab`'s status line meanwhile (`trouble()`), in order.
 */
interface Hearing {
  readonly tab: Tab;
  readonly troubles: string[];
}

/**
 * What the status line says of a save that wrote its file (`writeOrAsk()`,
 * `writeAs()`): `Saved just now`, with the size it wrote as its tooltip,
 * `Saved 12 bytes`. While that is all it says, the status bar goes on to
 * say how long ago, as the minutes pass, without announcing it
 * (src/StatusBar.tsx). It once said `Saved 12 bytes` itself.
 */
export const SAVED = "Saved just now";

/** A save's tooltip: the size it wrote. */
const savedTip = (bytes: number) => `Saved ${bytes} bytes`;

const UNTITLED = "Untitled";
/** What Rust calls a document whose kept text came back without its file. */
const RECOVERED = "Recovered";

export class DocumentController {
  /** The element the tabs' editors are mounted in, once React has rendered it. */
  private readonly host: { readonly current: HTMLElement | null };
  /** The tabs, in order. */
  private tabs: Tab[] = [];
  /** The active tab, shown; null only with no tabs. */
  private active: Tab | null = null;
  /** The key the next tab gets. */
  private nextKey = 1;
  /** The status line with no tab to say it in. See `say()`. */
  private idleStatus = "";
  /** When it was last said, as `Tab.said` counts (`note()`). */
  private idleSaid = 0;
  /** How many times a status line has been set (`note()`). */
  private sayings = 0;
  /** Its tooltip, while it is an export's (`tell()`). */
  private idleTip: ExportReport | null = null;
  /** Tells Rust the tabs and the active one. See `reportTabs()`. */
  private readonly tabsReport = tabsReporter();
  /** The last action that may add or drop a tab. See `oneActionAtATime()`. */
  private acting: Promise<unknown> = Promise.resolve();
  /** Whether Rust has taken an answer to close the window, which is going. */
  private closing = false;
  /**
   * Whether one of the tab menu's closes of several tabs is under way
   * (`closeTabs()`).
   */
  private closingTabs = false;
  /**
   * How many times another tab has been made the active one by the user,
   * or by an open: anything but a close's question showing its tab and
   * `closeTabs()` itself, which leaves a tab chosen meanwhile shown.
   */
  private switched = 0;
  /**
   * Whether this page has told Rust to close the window, and hasn't heard
   * otherwise: the page may be told it goes (`beforeunload`) before Rust's
   * reply comes, and then keeps nothing as it goes (`start()`). Every tab's
   * text was kept or asked about by then, and a tab the user chose Don't
   * Save for keeps nothing again.
   */
  private windowGoing = false;
  /**
   * While a request to close the window is being settled: resolves when
   * it has been, whichever way. No tab's reload starts meanwhile
   * (`tabAction()`).
   */
  private settlingClose: Promise<void> | null = null;
  /** The tabs' actions that are running (`tabAction()`). */
  private readonly tabActions = new Set<Promise<unknown>>();
  /**
   * The documents Rust has been asked to close, whose answer hasn't come,
   * by id: each one's close is its tab's own file work, waited for outside
   * the window's line (`closeTabNow()`).
   */
  private readonly leaving = new Map<number, Promise<unknown>>();
  /**
   * The closes this page counts as made that Rust hasn't answered, by the
   * documents' ids: true for each after Don't Save, false for each with
   * nothing unsaved (`closeMade()`), from the moment nothing can stop its
   * being sent, and those the page before this one had on their way,
   * being finished here (`restoreTabsNow()`). Noted for the page loaded
   * after this one, as each changes (`noteCloses()`).
   */
  private readonly closesMade = new Map<number, boolean>();
  /**
   * The closes the page before this one noted as it went (`closesMade`),
   * by the ids it knew their documents by, until the tabs come back
   * (`restoreTabsNow()`), which finishes them; noted on until then, for
   * the page after this one, if this one goes first. Null once done.
   */
  private closesBefore: NotedClose[] | null = null;
  /**
   * The closes of tabs under way (`closeTabNow()`), by their documents'
   * ids, each until its tab has gone or stays: what a reopen of the last
   * closed tab waits for, and an open of a file whose document Rust is
   * still closing.
   */
  private readonly tabCloses = new Map<number, Promise<boolean>>();
  /** The last question asked, and how to answer the one shown. See `ask()`. */
  private asking: Promise<unknown> = Promise.resolve();
  private answerWith: ((choice: string | null) => void) | null = null;
  /**
   * The user's actions under way that may show one of Rust's own dialogs,
   * which the prompt's line doesn't see (`mayShowDialog()`): a tab's
   * close and a close request, which ask about unsaved changes and may
   * save; a Save or Save As, whose dialog picks the file; an Open; and an
   * export. Each until it has ended. And Rust's own question about
   * closing, while Rust says it is up (`rustAsks()`). What `askIfFree()`
   * waits for.
   */
  private readonly dialogWork = new Set<Promise<unknown>>();
  /**
   * Ends the work that stands for Rust's own question about closing in
   * `dialogWork`, while Rust says one is up (`rustAsks()`).
   */
  private rustAnswered: (() => void) | null = null;
  /**
   * Puts away the question `askIfFree()` shows, unanswered, while it is
   * shown: for an action that may show one of Rust's own dialogs and
   * starts beside it.
   */
  private withdrawFree: (() => void) | null = null;
  /** Whether `listen()` has run: once, as the app starts. */
  private listening = false;
  /** The saves on their way, each hearing troubles (`hearTroubles()`). */
  private readonly hearing = new Set<Hearing>();
  /** Whether `start()` has run: once, as the app starts. */
  private started = false;
  /**
   * Recovery offers answered, by a Restore or Delete that succeeded, so
   * none is asked about twice.
   */
  private readonly settled = new Set<number>();
  /**
   * Recovery offers whose question is up or waiting its turn, or whose
   * Restore or Delete is under way, so none is asked about twice at once:
   * an open of the file while the start's question about its copy is up
   * finds the copy too.
   */
  private readonly offering = new Set<number>();
  /**
   * The tabs closed while the app runs, most recently closed first, one
   * per file, as Rust keeps their files (`reopenClosedTab()`).
   */
  private closed: ClosedTab[] = [];
  /**
   * Keeps each tab's unsaved text after a pause in typing, and every tab's
   * as the window closes (src/keep.ts). See "Unsaved text, kept" above.
   */
  private readonly keeper = new Keeper({
    send: async (id, edit, bytes, leaving) => {
      const kept = await keepUnsaved(id, edit, bytes, leaving);
      this.keptAgain(id);
      return kept;
    },
    onError: (id, error) => this.keepFailed(id, error),
  });
  /**
   * The documents that came back with kept unsaved text at the start but
   * couldn't be shown (`restoreTabsNow()`), by id: open in Rust, where
   * their copies are, in no tab. None is ever closed unasked, which would
   * remove its copy: an open of its file shows it instead (`showKept()`).
   */
  private readonly unshownKept = new Map<number, KeptDocument>();
  /**
   * Checks the tabs' files for changes other programs make (src/watch.ts),
   * from the end of `start()` until the window closes. See "Outside
   * changes" above.
   */
  private readonly watcher = new Watcher({
    check: checkFiles,
    // As `checkFiles` gives them, with what each comes after.
    listener: (change) => this.fileChanged(change as FileChange),
    onError: (error) =>
      this.say(
        `Couldn't check the open files for changes made outside AnotherMD: ${String(error)}`,
      ),
  });
  private state: DocumentState = {
    shown: false,
    label: "",
    modified: false,
    revertible: false,
    closingTabs: false,
    status: "",
    statusSaid: 0,
    statusTip: null,
    savedAt: null,
    question: null,
    notice: null,
    tabs: [],
  };
  private readonly listeners = new Set<() => void>();

  constructor(host: { readonly current: HTMLElement | null }) {
    this.host = host;
  }

  /** For useSyncExternalStore: the current state, a new object per change. */
  readonly getState = (): DocumentState => this.state;

  /** For useSyncExternalStore: call `listener` after each state change. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * The number each untitled tab shows after its name, so several can be
   * told apart: `Untitled`, `Untitled 2`, `Untitled 3`. A tab keeps
   * its number while it is untitled, and a new one takes the lowest that
   * no open untitled tab has. Recovered tabs are numbered among themselves,
   * the same way. Brought up to date by `publish()` and `reportTabs()`,
   * which tells Rust the numbers.
   */
  private readonly untitledNumbers = new Map<Tab, number>();

  /**
   * The number `tab`'s name shows in the tab bar while it is untitled (2
   * for `Untitled 2`), or undefined if it shows none. For Rust's question
   * about its unsaved changes, which names it by this, since its close
   * may be asked before Rust has heard the tabs' numbers (`reportTabs()`).
   */
  private numberOf(tab: Tab): number | undefined {
    // A tab added since the last `publish()` takes its number here.
    numberUntitled(this.untitledNumbers, this.tabs);
    const number = this.untitledNumbers.get(tab) ?? 1;
    return tab.path === null && number > 1 ? number : undefined;
  }

  /**
   * `tab`'s name in the tab bar: its file's, or `Untitled` or `Recovered`
   * and its number.
   */
  private nameOf(tab: Tab): string {
    if (tab.path !== null) return fileName(tab.path);
    const name = tab.recovered ? RECOVERED : UNTITLED;
    const number = this.untitledNumbers.get(tab) ?? 1;
    return number === 1 ? name : `${name} ${number}`;
  }

  /** Show the tabs as they are now, and `question` if given. */
  private publish(question: Question | null = this.state.question) {
    const active = this.active;
    numberUntitled(this.untitledNumbers, this.tabs);
    const status = active?.status ?? this.idleStatus;
    // An export's tooltip, until something else is said.
    const tip = active ? active.tip : this.idleTip;
    this.state = {
      shown: active !== null,
      // An untitled tab's as the tab bar has it, number and all.
      label: active?.path === null ? this.nameOf(active) : (active?.label ?? ""),
      modified: active?.modified ?? false,
      revertible: active !== null && active.path !== null && active.modified,
      closingTabs: this.closingTabs,
      status,
      statusSaid: active ? active.said : this.idleSaid,
      statusTip: tip?.status === status ? tip.tip : null,
      savedAt: active?.savedAt ?? null,
      question,
      notice: this.noticeOf(active),
      tabs: this.tabs.map((tab) => ({
        key: tab.key,
        name: this.nameOf(tab),
        path: tab.path,
        modified: tab.modified,
        active: tab === active,
        // The marker: only once the change is the user's to settle.
        ...(tab.noticed && tab.disk !== null ? { disk: tab.disk } : {}),
      })),
    };
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * The notice `tab` shows while it is the active tab (src/FileNotice.tsx):
   * its file has changed on disk, with Reload and Keep this text, or gone,
   * with Save As and Keep this text. Null if it has none, or Keep this
   * text has hidden it.
   */
  private noticeOf(tab: Tab | null): FileNoticeState | null {
    if (!tab || tab.disk === null || !tab.noticed || tab.dismissed) return null;
    return {
      name: this.nameOf(tab),
      disk: tab.disk,
      modified: tab.modified,
      actions: tab.disk === "gone" ? ["saveAs", "keep"] : ["reload", "keep"],
    };
  }

  /**
   * Set `tab`'s status line, which the status bar shows while it is
   * active, without publishing it: the caller does.
   */
  private note(tab: Tab, status: string) {
    tab.status = status;
    tab.said = ++this.sayings;
  }

  /** Set `tab`'s status line, which the status bar shows while it is active. */
  private setStatus(tab: Tab, status: string) {
    this.note(tab, status);
    if (tab === this.active) this.publish();
  }

  /**
   * Say `status` in the active tab's status line, or, with no tab, in the
   * window's: for what an action that isn't about a tab did.
   * src/update.ts says through it what the quiet update check found, and
   * how an update ended while the settings screen was closed.
   */
  say(status: string) {
    if (this.active) this.setStatus(this.active, status);
    else {
      this.idleStatus = status;
      this.idleSaid = ++this.sayings;
      this.publish();
    }
  }

  /**
   * A link the user Ctrl+clicked in the active tab, whose URL is `url`:
   * a web or email link opens in the system's browser or mail app
   * (src/host.ts), and nothing else opens, which the status line says.
   */
  private openLink(url: string) {
    const link = linkAddress(url);
    if ("address" in link) openLink(link.address);
    else this.say(link.refused);
  }

  /** New: an empty, untitled tab. */
  newDocument(): Promise<void> {
    return this.openWith(newFile, "New");
  }

  /** Open: the file the user picks in the open dialog, in a new tab. */
  open(): Promise<void> {
    return this.mayShowDialog(this.openWith(openFile, "Open"));
  }

  /**
   * Open Recent: the file the recent files list as `path` (src/recent.ts).
   * If it is gone, Rust takes it off the list, and the status line says so.
   */
  openRecent(path: string): Promise<void> {
    return this.openWith(() => openRecent(path), "Open Recent");
  }

  /**
   * Open a file passed to AnotherMD on the command line, by the OS
   * through the file association, or by a second launch of the app
   * (src-tauri/src/passed.rs), which Rust keeps: the one Rust's `open`
   * notice number `request` told of, or, with no request, the first no
   * notice has told of. Nothing changes if there is no such file, and if
   * it can't be read, the status line says why. Files passed one after
   * another each open in their turn, as every open does (`openWith()`).
   */
  openPassed(request?: number): Promise<void> {
    return this.openWith(() => openPassed(request), "Open");
  }

  /**
   * As the app starts, in this order, each step once the last has
   * finished: offer to restore each recovery copy a save the app didn't
   * finish left behind (`recover()`), waiting for every answer, so a
   * restored copy is what its tab opens; reopen the tabs open at the last
   * quit (`restoreTabs()`); then open the file AnotherMD was started with,
   * if Rust has one waiting that it hasn't told this side about, in a new
   * tab, or in its own if the session reopened it, made active. Each offer
   * is asked about once in all this: the session's files and the file
   * passed in don't ask again about one the first step asked about. Then
   * the checks for outside changes start, with the tabs open. Runs
   * once, however often it is called (StrictMode runs effects twice in
   * development).
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    // The closes the page before this one had on their way as it went, if
    // this page is one loaded again: finished once the tabs come back.
    this.closesBefore = notedCloses();
    // As the page goes, loaded again (Ctrl+R, F5) or closed: every tab's
    // text is kept, unsaved or not (`Keeper.leave()`), for the page loaded
    // again, which Rust brings the documents back for from disk. First as
    // the page starts to go (`beforeunload`), while it is whole and its IPC
    // surest to reach Rust; then once more as it goes (`pagehide`), for any
    // text that event missed, as a page that is going may skip the first.
    const leave = () => {
      if (!this.windowGoing && !this.closing) this.keeper.leave();
    };
    addEventListener("beforeunload", leave);
    addEventListener("pagehide", leave);
    const asked = new Set<number>();
    await this.recover(asked);
    const note = await this.restoreTabs(asked);
    await this.openWith(() => openPassed(), "Open", asked);
    // The file passed in opened a tab of its own, perhaps: say there too
    // what the session's step said.
    const shown = this.active;
    if (note && shown && !shown.status.includes(note))
      this.setStatus(shown, [shown.status, note].filter(Boolean).join(". "));
    this.watcher.start();
  }

  /** Empty the recent files. */
  async clearRecent(): Promise<void> {
    try {
      await clearRecentFiles();
      this.say("Cleared the recent files");
    } catch (err) {
      this.say(`Clearing the recent files failed: ${String(err)}`);
    }
  }

  /**
   * Show the document `load` has Rust load in a new tab at the end, made
   * active, or, if Rust has its file open already, switch to that tab.
   * Every open goes through here. `action` names it in the status line if
   * `load` fails, which changes no tab. If the user cancels (`load` gives
   * null), nothing changes. Waits for the actions asked for before it
   * (`oneActionAtATime()`). Then asks about the file's recovery copies,
   * but not those in `asked`.
   */
  async openWith(
    load: Loader,
    action: string,
    asked: ReadonlySet<number> = NO_OFFERS,
  ): Promise<void> {
    let loader = load;
    for (;;) {
      const shown = await this.oneActionAtATime(() =>
        this.openNow(loader, action),
      );
      if (shown && "after" in shown) {
        // Its file's document is being closed: opened again once that is
        // over, waited for here, outside the window's line.
        await shown.after.catch(() => {});
        loader = shown.load;
        continue;
      }
      // A save of this file that the app didn't finish left a copy of what
      // it held before. Asked about once this open is done: Restore is
      // another one. So too for a file that couldn't be read as text,
      // which such a save can leave.
      if (shown) await this.offerRecovery(shown.recovery, asked);
      return;
    }
  }

  /**
   * `openWith()`, in its turn. Resolves to the document shown, if any, or
   * to how to open it once a close has ended (`Reopening`). A file that
   * couldn't be read as text, but has recovery copies (`Unreadable`), opens
   * no tab: the status line says so, and it resolves to the file, for its
   * copies to be asked about.
   *
   * Rust may say the file is open already in a document whose tab's close
   * is on its way to it (`leaving`): the tab has gone, or is about to. The
   * user asked for the file, so it is opened again once that close has
   * ended, and its text read again. Not waited for here, in the window's
   * line: the close can wait for a file that is slow to read. The caller
   * waits, and then opens the file by the path Rust gave for it, which is
   * on Rust's own list of recent files as every opened file is
   * (`openRecent`), or, for a recovery copy, restores again.
   */
  private async openNow(
    load: Loader,
    action: string,
  ): Promise<LoadedDocument | Unreadable | Reopening | null> {
    try {
      const next = await load();
      if (!next) return null;
      if ("unreadable" in next) {
        this.say(unreadableNote(action, next));
        return next;
      }
      if ("alreadyOpen" in next) {
        const after = this.closeOf(next.alreadyOpen);
        if (after) return { after, load: () => openRecent(next.path) };
        await this.alreadyOpen(next, action);
        return null;
      }
      return await this.showLoaded(next);
    } catch (err) {
      if (err instanceof StillClosing) return { after: err.after, load };
      this.say(`${action} failed: ${String(err)}`);
      return null;
    }
  }

  /**
   * The close of document `id`'s tab that is on its way to Rust, or has
   * just been answered, if there is one: resolves once it is over, and the
   * tab has gone or stays.
   */
  private closeOf(id: number): Promise<unknown> | undefined {
    if (!this.leaving.has(id)) return undefined;
    return this.tabCloses.get(id) ?? this.leaving.get(id);
  }

  /**
   * Show `next`, a document Rust has just loaded, in a new tab, at `at` in
   * the tabs (at the end if not given), made active. If it can't be shown,
   * because React hasn't rendered the container yet or the editor couldn't
   * be mounted, Rust closes it. Resolves to `next` if it is shown.
   */
  private async showLoaded(
    next: LoadedDocument,
    at?: number,
  ): Promise<LoadedDocument | null> {
    let tab: Tab | null;
    try {
      tab = this.addTab(
        next,
        tauriImageURL(next.id),
        next.path ?? UNTITLED,
        at,
      );
    } catch (err) {
      await forget(next.id);
      throw err;
    }
    if (!tab) await forget(next.id);
    return tab && next;
  }

  /**
   * `action`'s file is open already, as document `open.alreadyOpen` (one
   * tab per file): its tab becomes active. Rust read nothing, so its
   * text is as it was. A document that came back with kept unsaved text
   * and couldn't be shown then is shown now, with that text
   * (`showKept()`), and never closed. Throws if it still can't be shown. A
   * document whose tab has just closed, with Rust's close of it still on
   * its way (`leaving`), is left to that close, and the status line says
   * to open the file again. Any other document no tab shows is one Rust
   * loaded for an earlier page (as when the page has been loaded again):
   * it can't be shown, since Rust read nothing, so it is closed in Rust,
   * its kept copy left for the next start (`forget()`), and the status
   * line says to open the file again.
   */
  private async alreadyOpen(open: AlreadyOpen, action: string) {
    const tab =
      this.tabs.find((tab) => tab.id === open.alreadyOpen) ??
      this.showKept(open.alreadyOpen);
    if (tab) {
      this.activateTab(tab, true);
      return;
    }
    if (this.leaving.has(open.alreadyOpen)) {
      this.say(
        `${action}: ${open.path} is still closing; open it again once it has`,
      );
      return;
    }
    await forget(open.alreadyOpen);
    this.say(
      `${action}: ${open.path} was open but not shown, so it has been closed; open it again to show it`,
    );
  }

  /**
   * Restore recovery offer `offer`, as `openWith()`'s load. Rust restores
   * nothing over a file a document has open. If a tab has it open,
   * nothing is restored yet: `inTheWay` is called with that tab, which the
   * caller closes first, asking if it has unsaved changes, and restores
   * again as it goes (`answerOffer()`). A document with kept unsaved text
   * that no tab shows yet is shown first (`showKept()`), and is in the way
   * like any other; if it can't be shown, nothing is restored, and it
   * stays open, with its copy. Calls `restored` once Rust has put the copy
   * back into its file.
   */
  private async restore(
    offer: number,
    restored: () => void,
    inTheWay: (tab: Tab) => void,
  ): Promise<Loaded | null> {
    const first = await resolveRecovery(offer, true);
    if (first && !("alreadyOpen" in first)) restored();
    if (!first || !("alreadyOpen" in first)) return first;
    const tab =
      this.tabs.find((tab) => tab.id === first.alreadyOpen) ??
      this.showKept(first.alreadyOpen);
    if (tab) {
      inTheWay(tab);
      return null;
    }
    // Its tab has just closed, and Rust's close of it is on its way: not
    // waited for here, in the window's line (`openNow()`).
    const after = this.closeOf(first.alreadyOpen);
    if (after) throw new StillClosing(after);
    // No tab shows it: closed, its kept copy left for the next start.
    await closeDocument(first.alreadyOpen, "leave");
    const again = await resolveRecovery(offer, true);
    if (again && !("alreadyOpen" in again)) {
      restored();
      return again;
    }
    throw new Error(`${first.path} is open in another document`);
  }

  /**
   * Mount `next` in a new tab at `at` in the tabs (at the end if not
   * given), and make it active. `imageURL` says where its images load from
   * (src/images.ts), and `label` is what the toolbar shows for it. Returns
   * the tab, or null if React hasn't rendered the container yet. Throws if
   * the editor can't be mounted, leaving the tabs as they were. `kept` is
   * as for `mountTab()`.
   */
  private addTab(
    next: LoadedDocument,
    imageURL: ImageURL | undefined,
    label: string,
    at = this.tabs.length,
    kept: KeptDocument | null = null,
  ): Tab | null {
    const container = this.host.current;
    if (!container) return null;
    const previous = this.active;
    // Takes the focus from it, if it has it; the new editor takes it.
    previous?.editor.hide();
    let tab: Tab;
    try {
      tab = this.mountTab(container, next, imageURL, label, kept);
    } catch (err) {
      previous?.editor.show();
      throw err;
    }
    this.tabs.splice(at, 0, tab);
    this.active = tab;
    this.switched += 1;
    this.idleStatus = "";
    this.publish();
    void this.reportTabs();
    return tab;
  }

  /**
   * Show document `id` in a new tab at the end, made active, if it is one
   * that came back with kept unsaved text at the start and couldn't be
   * shown then (`unshownKept`): with that text, unsaved, as it would have
   * come back, its copy still its own. Its status line says so, and what
   * became of its file. Returns the tab, or undefined if
   * `id` isn't such a document. Throws if it still can't be shown: it
   * stays open in Rust, with its copy, for the next start.
   */
  private showKept(id: number): Tab | undefined {
    const kept = this.unshownKept.get(id);
    if (!kept) return undefined;
    const name = keptName(kept);
    let tab: Tab | null;
    try {
      tab = this.addTab(
        { id, path: kept.path, contents: kept.contents, recovery: [] },
        tauriImageURL(id),
        name,
        undefined,
        kept,
      );
      if (!tab) throw new Error("the window isn't drawn yet");
    } catch (err) {
      throw new Error(
        `${name}: its unsaved changes still couldn't be shown: ${String(err)}; they are still kept, for the next start`,
        { cause: err },
      );
    }
    this.unshownKept.delete(id);
    const note = keptNote(
      kept,
      this.tabs.some((other) => other !== tab && other.path === kept.keptFor),
    );
    const now = "These unsaved changes couldn't be shown before, and are shown now";
    this.setStatus(tab, [note, now].filter(Boolean).join(". "));
    return tab;
  }

  /**
   * A tab for `next`, mounted in an element of its own at the end of
   * `container`, shown and with the focus, as addTab() says, but in no
   * place in the tabs yet. Throws if the editor can't be mounted, leaving
   * nothing behind. With `kept`, its text is unsaved text Rust kept and
   * gave back for the document, not its file's: it starts with
   * unsaved changes, which Rust has as modified, and as a copy, already.
   * `kept.keptFor` then says whether it came back without its file, and is
   * called Recovered. The keeper follows the tab from here on, edit by
   * edit.
   */
  private mountTab(
    container: HTMLElement,
    next: LoadedDocument,
    imageURL: ImageURL | undefined,
    label: string,
    kept: KeptDocument | null = null,
  ): Tab {
    const unsaved = kept !== null;
    const element = document.createElement("div");
    element.className = "editor-host";
    container.append(element);
    let editor: Editor;
    try {
      editor = mount(element, next.contents, {
        imageURL,
        unsaved,
        openLink: (url) => this.openLink(url),
      });
    } catch (err) {
      element.remove();
      throw err;
    }
    const { id } = next;
    const tab: Tab = {
      key: this.nextKey++,
      editor,
      element,
      id,
      path: next.path,
      recovered: kept !== null && kept.keptFor !== null,
      label,
      modified: unsaved,
      edited: unsaved,
      typed: -Infinity,
      disk: null,
      lost: false,
      noticed: false,
      dismissed: false,
      era: 0,
      own: 0,
      ahead: [],
      since: 0,
      acting: Promise.resolve(),
      busy: 0,
      writes: 0,
      reloadTimer: null,
      queued: false,
      asked: false,
      reverting: false,
      status: "",
      said: 0,
      savedAt: null,
      tip: null,
      // Rust has a document it restored with kept text as modified.
      report: reporter(id, unsaved),
      unkept: null,
      holds: 0,
      writing: Promise.resolve(),
      leaving: false,
      gone: false,
    };
    editor.onModifiedChange((edited) => {
      tab.edited = edited;
      this.flag(tab);
    });
    // Id 0 is the test bridge's, which Rust never gave: nothing is kept.
    if (id !== 0) {
      this.keeper.add(id, {
        read: () => editor.getMarkdown(),
        readNow: () => editor.markdownNow(),
        length: next.contents.length,
        modified: unsaved,
        // Text Rust holds that no copy has yet, or that a copy has whose
        // folder couldn't be flushed, is kept after its pause, and asked
        // about as the window closes if it can't be.
        kept: unsaved && kept?.held !== true && kept?.unflushed !== true,
      });
      // After the modified listener, for the same edit (Editor.onChange):
      // `tab.modified` counts it.
      editor.onChange(() => {
        if (tab.gone) return;
        // For a reload by itself, which waits until it's left alone.
        tab.typed = performance.now();
        this.keeper.edited(id, editor.length(), tab.modified);
      });
    }
    return tab;
  }

  /**
   * Bring `tab`'s unsaved-changes flag up to date, and tell Rust and the
   * toolbar: it has unsaved changes while its text differs from its saved
   * text, or while its file has gone (`lost`). Telling Rust removes no
   * kept copy, whichever way the flag goes.
   */
  private flag(tab: Tab) {
    const was = tab.modified;
    tab.modified = tab.edited || tab.lost;
    if (tab.modified !== was) tab.report.tell(tab.modified);
    if (!tab.gone) this.publish();
  }

  /**
   * The number of `tab`'s last edit, as the keeper counts them, which its
   * saves carry (src/keep.ts).
   * Undefined for a tab the keeper doesn't follow: the test bridge's, or
   * one that has closed.
   */
  private editOf(tab: Tab): number | undefined {
    return tab.id === 0 || tab.gone ? undefined : this.keeper.edit(tab.id);
  }

  /**
   * `tab`'s text couldn't be kept after a pause in typing (a full disk,
   * say): its status line says so, with the error, once, until a keep of
   * it succeeds. The keeper tries again at its next pause, and as the
   * window closes, which asks about it if that fails too.
   */
  private keepFailed(id: number, error: unknown) {
    const tab = this.tabs.find((tab) => tab.id === id);
    if (!tab || tab.unkept !== null) return;
    tab.unkept = `The unsaved changes aren't being kept: ${String(error)}`;
    this.setStatus(tab, tab.unkept);
  }

  /** Document `id`'s text has been kept: its tab no longer says it isn't. */
  private keptAgain(id: number) {
    const tab = this.tabs.find((tab) => tab.id === id);
    if (!tab || tab.unkept === null) return;
    const said = tab.unkept;
    tab.unkept = null;
    if (tab.status === said) this.setStatus(tab, "");
  }

  /**
   * Give the active tab's editor the focus if nothing else has it, for App
   * once it shows the editors' container, which is hidden with no tab
   * open. A control that has it keeps it, as the Recent menu's button does
   * once a file is chosen from it.
   */
  focusActive() {
    const focused = document.activeElement;
    if (focused && focused !== document.body) return;
    this.active?.editor.show({ focus: true });
  }

  /** Switch to the tab `key` names, focusing its editor. */
  activate(key: number) {
    const tab = this.tabs.find((tab) => tab.key === key);
    if (tab) this.activateTab(tab, true);
  }

  /**
   * Switch to the tab `key` names, leaving the focus where it is: for the
   * tab bar's own keys, which keep it on the tab.
   */
  show(key: number) {
    const tab = this.tabs.find((tab) => tab.key === key);
    if (tab) this.activateTab(tab, false);
  }

  /**
   * Switch to the next tab (`by` 1) or the previous one (-1), wrapping
   * round from the last to the first and back, focusing its editor.
   */
  stepTab(by: 1 | -1) {
    const count = this.tabs.length;
    if (!this.active || count === 0) return;
    const index = this.tabs.indexOf(this.active);
    this.activateTab(this.tabs[(index + by + count) % count], true);
  }

  /**
   * Switch to tab `number`, counting from 1, or with 9 to the last one,
   * focusing its editor. Nothing changes if there is no such tab.
   */
  goToTab(number: number) {
    const tab = number === 9 ? this.tabs.at(-1) : this.tabs[number - 1];
    if (tab) this.activateTab(tab, true);
  }

  /**
   * Move the tab `key` names to place `to` among the tabs, counting from 0,
   * and tell Rust the new order, which is the session's. The active
   * tab stays the active one. It drops nothing and adds nothing, so, like
   * switching, it happens at once, whatever else is going on: a tab being
   * asked about or closed can still move.
   */
  moveTab(key: number, to: number) {
    const from = this.tabs.findIndex((tab) => tab.key === key);
    const target = Math.max(0, Math.min(to, this.tabs.length - 1));
    if (from === -1 || from === target) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(target, 0, tab);
    this.publish();
    void this.reportTabs();
  }

  /**
   * Move the active tab one place right (`by` 1) or left (-1), stopping at
   * the ends.
   */
  moveActiveTab(by: 1 | -1) {
    if (!this.active) return;
    this.moveTab(this.active.key, this.tabs.indexOf(this.active) + by);
  }

  /**
   * Give the active tab's editor the focus, as a click on its tab does:
   * for the tab bar, after a drag that took it.
   */
  focusEditor() {
    this.active?.editor.show({ focus: true });
  }

  /**
   * The tab menu's Reveal in File Explorer (src/TabMenu.tsx), for the tab
   * `key` names, which needn't be the active one: Rust opens its file's
   * folder in File Explorer with the file selected, named by the tab's
   * document id, never its path (`revealDocument`). Nothing changes in the
   * app, and one that works says nothing. One Rust refuses, as for a file
   * moved or deleted since, says why in the status line, naming the tab,
   * whichever tab is shown by then. An untitled tab has no file: nothing
   * is asked.
   */
  async reveal(key: number): Promise<void> {
    const tab = this.tabs.find((tab) => tab.key === key);
    if (!tab || tab.path === null) return;
    const name = this.nameOf(tab);
    try {
      await revealDocument(tab.id);
    } catch (err) {
      this.say(`Couldn't show ${name} in File Explorer: ${String(err)}`);
    }
  }

  /** Close the active tab, as `closeTab()` closes one. */
  async closeActiveTab(): Promise<void> {
    if (this.active) await this.closeTab(this.active.key);
  }

  /**
   * One of the tab menu's closes of several tabs (src/TabMenu.tsx), from
   * the tab `key` names, the one clicked: every other tab (`others`), the
   * tabs after it (`right`), every tab with nothing unsaved (`saved`), or
   * every tab (`all`). A tab whose file has gone counts as unsaved
   * (`Tab.lost`), so Close saved leaves it.
   *
   * The tabs it closes are those it names now, as it is picked, in their
   * order then: a tab opened meanwhile is never closed. They close one at
   * a time, left to right, each exactly as its close button closes it
   * (`closeTabNow()`), with that close's steps, its questions and Rust's
   * read of the file as it closes: a tab with unsaved changes is shown and
   * asked about, Save, Don't Save or Cancel, and so is one whose file,
   * Rust finds, no longer holds its text. Each waits for the one before to
   * be over, Rust's close of its document included. A tab Close saved
   * named that has unsaved changes by its turn stays, as it would have if
   * it had had them as Close saved was picked.
   *
   * Cancel, a save that fails or a cancelled Save As stops it there: that
   * tab stays shown, and it and the tabs not reached yet stay open, with
   * their text, while the tabs closed already stay closed, each for Reopen
   * closed tab to bring back. Its status line says why, as for one tab.
   * Once every tab it named has gone, the active tab is the one that was
   * active as it was picked, if that is still open, or else the one
   * closing that tab alone would have left: the nearest still open to its
   * right, or else to its left. That is the tab clicked, for Close others,
   * and for Close to the right when it closed the active tab; with no tab
   * left, the window shows its start page. A tab the user has shown
   * meanwhile, or one opened meanwhile, stays shown instead. The editor of
   * a tab made active here takes the focus, as after closing the active
   * tab.
   *
   * One runs at a time (`closingTabs`, which the menu shows its closes
   * disabled by): asked for while another is under way, it does nothing,
   * so no two of them close the same tabs at once. Resolves once it has
   * finished, or stopped.
   */
  async closeTabs(key: number, which: TabsToClose): Promise<void> {
    const clicked = this.tabs.find((tab) => tab.key === key);
    if (!clicked || this.closingTabs) return;
    const order = [...this.tabs];
    const at = order.indexOf(clicked);
    const named = order.filter((tab, index) => {
      if (which === "others") return tab !== clicked;
      if (which === "right") return index > at;
      if (which === "saved") return !tab.modified;
      return true;
    });
    if (named.length === 0) return;
    const was = this.active;
    const switched = this.switched;
    this.closingTabs = true;
    this.publish();
    try {
      for (const tab of named) {
        // Closed meanwhile (its close button, say), or no longer saved.
        if (tab.gone || (which === "saved" && tab.modified)) continue;
        // It stays: Cancel, a failed save, a cancelled Save As, or the
        // window is going. Shown, if it was asked about.
        if (!(await this.closeTabNow(tab, CLOSE_TABS[which]))) return;
      }
      // A tab chosen meanwhile, or opened, stays shown.
      if (this.switched !== switched) return;
      const shown = this.active;
      const next = was && !was.gone ? was : nearestOpen(order, was);
      if (next && !next.gone)
        this.activateTab(next, next !== shown || nothingFocused(), false);
    } finally {
      this.closingTabs = false;
      this.publish();
    }
  }

  /**
   * Show `tab`, as it was when it was last shown, in place of the active
   * tab, and tell Rust. With `focus`, its editor takes the focus. Unless
   * `chosen` is false, as for a close's question, it counts as the user's
   * choice (`switched`).
   */
  private activateTab(tab: Tab, focus: boolean, chosen = true) {
    if (tab.gone) return;
    const previous = this.active;
    if (previous !== tab) {
      previous?.editor.hide();
      this.active = tab;
      if (chosen) this.switched += 1;
    }
    // Shows a hidden editor; on the shown one, only focuses it.
    tab.editor.show({ focus });
    if (previous === tab) return;
    this.publish();
    void this.reportTabs();
  }

  /**
   * Close the tab `key` names, its close button: if it has unsaved changes,
   * ask first, Save, Don't Save or Cancel, with it shown. Save closes it
   * only if the save succeeds. Cancel, a save that fails or a cancelled
   * Save As keeps it, with its text and its marker, and its status line
   * says why. See `closeTabNow()`.
   */
  async closeTab(key: number): Promise<void> {
    const tab = this.tabs.find((tab) => tab.key === key);
    if (tab) await this.closeTabNow(tab, CLOSE_TAB);
  }

  /**
   * Close `tab`, asking about its unsaved changes first, for `action`:
   * closing it, or restoring a copy over its file. Resolves to whether it
   * closed, once Rust has closed its document too.
   *
   * It goes in steps (`closeStep()`), each one of the window's actions
   * (`oneActionAtATime()`) and one of the tab's (`tabAction()`), so that a
   * step never runs beside an open, another close or a close request, nor
   * beside a reload of the tab. A step asks, or takes the tab out of the
   * tabs, and does nothing else: no step waits for a file, nor for Rust's
   * turn with the tab's document, which a read of a slow file can hold.
   * Whatever of the tab's own file work a close has to wait for is waited
   * for here, between steps, with the window's line free:
   * - a save, a reload or another close of the tab under way, before the
   *   first step and whenever a step finds one, even as its turn comes;
   * - the save the user chose when asked, which is the tab's own save, as
   *   Save's;
   * - Rust's close of the document, which reads the tab's file first if
   *   nobody was asked (below), and takes the document's turn either way.
   * So a file that is slow to answer, or never does, holds its own tab's
   * close, and not a New, an Open or another tab's close asked for
   * meanwhile. After each wait the next step looks at the tab as it is by
   * then, and asks again about anything typed since.
   *
   * A tab with nothing unsaved is dropped unasked only once Rust has
   * read its file, as it closes, and found the tab's text in it, which
   * is sent with the close and compared byte for byte (decided from
   * 2026-11-16 to 2026-11-18; `closeDocument`, with `unchanged`),
   * all in one step of Rust's:
   * - the file holds the tab's text: Rust closes the document, and
   *   removes its kept copy, if it has one;
   * - the file holds other bytes, has gone or can't be read: the document
   *   stays open, the tab's text may be nowhere else, so the tab counts
   *   as one whose file went (`checked()`, `fileGone()`), and the next
   *   step asks about it, as the tab with unsaved changes it now is;
   * - before any of that, the file has gone at any look of Rust's since
   *   the tab was last loaded or saved, in a check whose reply may not
   *   have been heard yet: Rust reads nothing, and the document stays
   *   open, as in the last case, whatever is at the path by now.
   * So whether a tab closes unasked never rests on which replies the
   * webview has heard: Rust decides, by the file as it is then.
   * That close is sent in the tab's step and answered outside it
   * (`leave()`). The tab stays read-only and in its place until Rust has
   * answered, and leaves the tabs in a turn of the window's line of its
   * own. After Don't Save the tab leaves the tabs at once, in its step,
   * and Rust's close (`discard`), sent in that step too, is waited for
   * here.
   */
  private closeTabNow(tab: Tab, action: string): Promise<boolean> {
    const closing = this.closeTabSteps(tab, action).finally(() => {
      if (this.tabCloses.get(tab.id) === closing) this.tabCloses.delete(tab.id);
    });
    this.tabCloses.set(tab.id, closing);
    return this.mayShowDialog(closing);
  }

  /** `closeTabNow()`, step by step. */
  private async closeTabSteps(tab: Tab, action: string): Promise<boolean> {
    const close: Close = {
      action,
      release: null,
      discarded: false,
      still: "",
      index: -1,
      checked: null,
    };
    // Work of the tab's own under way: a save, a reload or a step of
    // another close of it, or Rust's close of its document asked for by
    // another close of it (a second press of its close button, say),
    // which decides whether there is still a tab to close.
    const busy = () =>
      (tab.busy > 0 || this.leaving.has(tab.id)) && !tab.gone;
    const step = (): Promise<CloseStep | null> => {
      // Work of the tab's own asked for while the step waited its turn
      // isn't waited for in the window's line either: with none, its turn
      // among the tab's actions comes at once.
      if (busy()) return Promise.resolve("wait");
      return this.tabAction(tab, () => this.closeStep(tab, close));
    };
    try {
      for (;;) {
        // The tab's own file work first, outside the window's line.
        while (busy())
          await Promise.allSettled([
            tab.acting,
            tab.writing,
            this.leaving.get(tab.id),
          ]);
        if (tab.gone) break;
        const done = await this.oneActionAtATime(step);
        // The window is going, or the tab has gone.
        if (done === null || done === "closed" || done === "drop") break;
        if (done === "kept") return false;
        if (done === "save" && !(await this.saveTab(tab))) {
          // The save's own status says why.
          this.setStatus(
            tab,
            `${tab.status}. ${stopped(action)}, ${close.still}.`,
          );
          return false;
        }
        // Nothing unsaved: Rust reads the file, and closes the document
        // only if it holds the tab's saved text (`checked()`). Closed,
        // the tab leaves the tabs, in a turn of the window's line.
        if (done === "check" && (await close.checked))
          await this.oneActionAtATime(() => this.dropClosed(tab, close));
        // Saved, checked, or its own work is under way: round again.
      }
      // Rust's close of its document, if it is still on its way.
      await this.leaving.get(tab.id);
      if (!tab.gone) return false;
      // As Rust records its file, now that it has: an untitled tab can't
      // come back.
      if (tab.path !== null && close.index !== -1)
        this.remember({ id: tab.id, path: tab.path, index: close.index });
      return true;
    } catch (err) {
      this.setStatus(
        tab,
        `${action} stopped: couldn't ask about the unsaved changes: ${String(err)}`,
      );
      return false;
    } finally {
      // Read-only still while the window goes, so nothing typed then is
      // lost with it.
      if (!this.closing) close.release?.();
    }
  }

  /**
   * Rust has been asked to close `tab`'s document, `how`, from within a
   * step of the tab's close (`closeStep()`), so that Rust has it before
   * anything an action after that step sends. The document counts as
   * leaving until the answer has come (`leaving`), so that a window close
   * waits for it, and an open that finds the document still open in Rust
   * doesn't take it for one no tab shows. Resolves to whether Rust closed
   * it: a call that fails proves nothing, and counts as not closed.
   *
   * `heard`, if given, is told the answer as it comes, before the
   * document stops counting as leaving: whatever looks at the tab once it
   * no longer does (a step of a window close, say) finds it as the answer
   * left it, with nothing in between.
   */
  private leave(
    tab: Tab,
    how: CloseAs,
    heard?: (closed: boolean) => void,
  ): Promise<boolean> {
    // Noted until it is answered, for a page loaded meanwhile to finish
    // (`closesMade`): sent from a page that goes before it reaches Rust,
    // it reaches Rust late, after the page loaded again took the document
    // over under a new id, and closes nothing. Noted already, as the tab
    // left the tabs or started to (`closeStep()`).
    this.closeMade(tab.id, how === "discard");
    const answered = closeDocument(tab.id, how)
      .catch(() => false)
      .then((closed) => {
        heard?.(closed);
        if (this.leaving.get(tab.id) === answered) this.leaving.delete(tab.id);
        this.closeAnswered(tab.id);
        return closed;
      });
    this.leaving.set(tab.id, answered);
    return answered;
  }

  /**
   * The close of document `id` is made, `discard` if after Don't Save:
   * noted (`closesMade`) until Rust has answered it (`closeAnswered()`).
   * As soon as nothing can stop its being sent (`closeStep()`): its tab
   * may have left the tabs already, and the page go before it is sent,
   * while Rust hears of the tabs without it.
   */
  private closeMade(id: number, discard: boolean) {
    if (this.closesMade.get(id) === discard) return;
    this.closesMade.set(id, discard);
    this.noteCloses();
  }

  /**
   * Rust has answered the close of document `id`, whichever way, or a
   * close the page before this one had on its way has been finished here,
   * whichever way: it is no longer noted (`closesMade`).
   */
  private closeAnswered(id: number) {
    if (this.closesMade.delete(id)) this.noteCloses();
  }

  /**
   * Note the closes this page counts as made that Rust hasn't answered
   * (`closesMade`), with those the page before it noted that this page
   * hasn't finished yet (`closesBefore`), for the page loaded after this
   * one (Ctrl+R or F5, or WebView2 starting its page again after a crash,
   * which may come with no warning): it finishes each. Never
   * any text: the ids, and whether each was Don't Save.
   */
  private noteCloses() {
    const closes: NotedClose[] = [
      ...(this.closesBefore ?? []),
      ...[...this.closesMade].map(([id, discard]) => ({ id, discard })),
    ];
    if (closes.length > 0) note(CLOSES_KEY, closes);
    else unnote(CLOSES_KEY);
  }

  /**
   * Finish, after Don't Save, the close of document `id`, which the page
   * before this one had on its way as it went: it came back here, and is
   * shown in no tab, so nothing can be typed in it (`restoreTabsNow()`).
   * Rust closes it, and its kept copy goes, as Don't Save had it. It counts
   * as leaving until Rust has answered, as a tab's close does, so an open
   * of its file waits for that, and opens the file again.
   */
  private dropNoted(id: number) {
    const answered = closeDocument(id, "discard")
      .catch(() => false)
      .then((closed) => {
        if (this.leaving.get(id) === answered) this.leaving.delete(id);
        this.closeAnswered(id);
        return closed;
      });
    this.leaving.set(id, answered);
  }

  /**
   * Rust has answered the close of `tab` as one with nothing unsaved
   * (`closeStep()`, `check`). Closed: the tab still shows, marked as
   * leaving, until its turn in the window's line takes it out
   * (`dropClosed()`); a tab that is leaving with no close of it on its way
   * is one whose document Rust has closed (`settleClose()`). Not closed:
   * its file holds other bytes than the tab's, has gone or can't be read,
   * or a check found it gone before, whatever is there now, or the call
   * failed. It stays, one of the tabs again, as Rust has them, and it is
   * a tab whose file went from this moment (`fileGone()`; decided on
   * 2026-11-16): unsaved, with its text kept now, before the
   * question that follows is answered, so a start after a crash brings it
   * back, and never reloaded unasked, whatever is at its path. Its status
   * line says why it is asked about.
   *
   * Rust doesn't say which it was. If the last the tab heard of its file
   * is that it holds other bytes, its notice goes on saying so, as for a
   * file that came back changed (`fileBack()`): a check's reply to that
   * effect may have passed Rust's answer here, and Rust says nothing
   * twice. Otherwise the notice says the file was moved or deleted, until
   * the next check says what is there (`fileDiffers()`).
   */
  private checked(tab: Tab, closed: boolean) {
    if (closed || tab.gone) return;
    tab.leaving = false;
    void this.reportTabs();
    this.note(tab, MISSING);
    const differs = tab.disk === "changed";
    this.fileGone(tab);
    if (differs) this.fileBack(tab);
  }

  /**
   * Rust has closed `tab`'s document, having found its text in its file
   * (`closeTabNow()`): take the tab out of the tabs, in a turn of the
   * window's line of its own, and tell Rust the tabs.
   */
  private async dropClosed(tab: Tab, close: Close): Promise<void> {
    if (tab.gone) return;
    close.index = this.tabs.indexOf(tab);
    this.removeTab(tab);
    await this.reportTabs();
  }

  /**
   * One step of closing `tab` (`closeTabNow()`), in the window's turn and
   * the tab's. Resolves to what became of it (`CloseStep`). Rejects if the
   * question couldn't be asked.
   *
   * With unsaved changes, the tab is asked about, in Rust's dialog: Save,
   * Don't Save or Cancel. So is a tab with none whose file's state isn't
   * known (`unsure()`): nothing here waits for a check, so one that is
   * still out, and may have found the file gone, counts against the tab.
   * Any other tab has nothing unsaved, as it is once it is read-only and
   * none of its own work is under way: the caller has Rust read its file,
   * and close it by what it finds (`check`). Unless that read finds the
   * tab's saved text in the file, the tab stays, and has unsaved changes
   * by the next step (`checked()`).
   *
   * Once the answer is Don't Save, the tab leaves the tabs, here, and
   * Rust is sent its close (`drop`), which the caller waits for: nothing
   * of a tab's file, nor of Rust's turn with its document, is waited for
   * in the window's line.
   */
  private async closeStep(tab: Tab, close: Close): Promise<CloseStep> {
    // A save or a reload of the tab under way. Its actions asked for
    // after this one (a Reload, say) wait behind it, and are dropped with
    // the tab if it goes.
    const working = () => tab.writes > 0;
    const wait = (): CloseStep => {
      if (!close.discarded) {
        close.release?.();
        close.release = null;
      }
      return "wait";
    };
    if (tab.gone) return "closed";
    if (working()) return wait();
    // Read-only from now, with everything typed before it counted.
    close.release ??= await this.hold(tab);
    if (tab.gone) return "closed";
    if (working()) return wait();
    // Id 0 is the test bridge's, which Rust never gave, and can't ask
    // about.
    if (tab.id === 0) {
      this.removeTab(tab);
      await this.reportTabs();
      return "closed";
    }
    if (!close.discarded) {
      // What the tab holds, for Rust to compare its file with if the tab
      // has nothing unsaved (below): read before the tab is looked at for
      // the last time, so that nothing is heard between that look and the
      // close being sent. A tab with nothing unsaved gives its saved text
      // as it is, with nothing put together (Editor.getMarkdown).
      const text =
        tab.modified || this.unsure(tab, true)
          ? null
          : await tab.editor.getMarkdown().catch(() => null);
      if (tab.gone) return "closed";
      if (working()) return wait();
      // Nothing unsaved, and nothing known against its file: Rust reads
      // it, and closes the document only if it holds the tab's text, the
      // file's bytes compared with the text sent here, which is the
      // tab's own, as it is now, read-only (decided on
      // 2026-11-18). First it hears of the tabs without this one, so the
      // title goes straight to the next tab.
      if (text !== null && !tab.modified && !this.unsure(tab, true)) {
        // Made from here: a page loaded before it is sent finishes it.
        this.closeMade(tab.id, false);
        tab.leaving = true;
        await this.reportTabs();
        // Sent from within the step, and answered outside it, as after
        // Don't Save, below.
        close.checked = this.leave(tab, { unchanged: text }, (closed) =>
          this.checked(tab, closed),
        );
        return "check";
      }
      // Nothing unsaved of its own, but its file may not hold its text:
      // its status line says why it is asked about.
      const why = tab.modified ? null : UNSURE;
      if (why !== null) this.setStatus(tab, why);
      close.still =
        why !== null
          ? "and its text is still here"
          : "and the unsaved changes are still here";
      this.activateTab(tab, false, false);
      const choice = await askToSave(tab.id, this.numberOf(tab));
      if (choice !== "discard") {
        // A save writes what there is, and anything typed while it does
        // is asked about again.
        close.release();
        close.release = null;
        if (choice === "save") return "save";
        if (close.action !== CLOSE)
          this.setStatus(
            tab,
            `Cancelled. ${stopped(close.action)}, ${close.still}.`,
          );
        return "kept";
      }
      close.discarded = true;
      if (tab.gone) return "closed";
      if (working()) return wait();
    }
    // Made from here, Don't Save as it was: the tab leaves the tabs now,
    // and a page loaded before its close is sent finishes it.
    this.closeMade(tab.id, true);
    close.index = this.tabs.indexOf(tab);
    this.removeTab(tab);
    // Before the close, so the title goes straight to the next tab.
    await this.reportTabs();
    // Sent from within the step, so that Rust has it before anything an
    // action after this one sends; answered outside it.
    void this.leave(tab, "discard");
    return "drop";
  }

  /**
   * Whether something about `tab`'s file isn't known yet, so that its text
   * may be nowhere but in the tab without the tab saying so:
   * - a check is out, or the last one failed, that may have found the
   *   file gone;
   * - a change a check found hasn't been heard yet (`ahead`), or one of
   *   the tab's own calls about its file is on its way.
   * An untitled tab has no file, so nothing of it is ever unknown.
   *
   * Which checks may have found it gone: any that is out. Rust tells of
   * a file gone at the one check that finds nothing at both its looks
   * (decided on 2026-11-17), and a check sent before one of the
   * tab's own saves or reloads may reach Rust after it, and tell what has
   * become of the file since: calls and replies arrive in any order. So
   * with `sinceSaved` false, any check that is out, or the last one
   * having failed, counts: closing the window keeps the tab's text
   * (`settleClose()`), since nothing reads the file then.
   *
   * With `sinceSaved`, only a check sent after the tab's last save or
   * reload to succeed was sent (`Tab.since`) counts: for the tab's own
   * close (`closeStep()`), which asks if the tab is unsure, and otherwise
   * has Rust read the file at that moment and close the document only if
   * it holds the tab's saved text, and has been there at every look of
   * Rust's since the tab was last loaded or saved (`leave()`,
   * `checked()`). Rust knows of every such look, a check's included,
   * whether or not its reply has been heard, so nothing an earlier check
   * out could tell is missed, and nothing here decides whether the tab's
   * text is dropped: asking early only spares a round trip. A tab just
   * saved by its close's own question closes without being asked about
   * twice while an earlier check is slow to answer.
   *
   * Nothing waits to find out: a tab that is unsure
   * is treated as one with unsaved changes by whatever would drop its
   * text.
   */
  private unsure(tab: Tab, sinceSaved: boolean): boolean {
    // Id 0 is the test bridge's, which Rust never gave, and never checks.
    if (tab.gone || tab.id === 0 || tab.path === null) return false;
    return (
      tab.ahead.length > 0 ||
      tab.own > 0 ||
      this.watcher.unheard(sinceSaved ? tab.since : 0)
    );
  }

  /**
   * Run `run`, an action on `tab` alone that may replace its text or drop
   * it (a reload, with its question, or its close), once every such
   * action asked for before it on that tab has finished. Not while a
   * request to close the window is being settled: it waits until that is
   * over, and doesn't run at all if by then the window is going, or the
   * tab has closed. Resolves to what `run` resolves to, or null if it
   * didn't run.
   *
   * Each tab has its own line, so one tab's reload, waiting for Rust to
   * read a slow file or for its question's answer, never holds another
   * tab's, nor the window's actions (`oneActionAtATime()`). A close
   * request waits for those running, as it waits for the saves, and then
   * settles the tabs as they are, each wait outside the window's line
   * (`closeRequested()`).
   */
  private tabAction<T>(tab: Tab, run: () => Promise<T>): Promise<T | null> {
    tab.busy += 1;
    const done = tab.acting.then(async () => {
      while (this.settlingClose) await this.settlingClose;
      if (this.closing || tab.gone) return null;
      const running = run();
      this.tabActions.add(running);
      try {
        return await running;
      } finally {
        this.tabActions.delete(running);
      }
    });
    // `run` doesn't reject, but one that did mustn't stop the rest.
    tab.acting = done
      .catch(() => {})
      .then(() => {
        tab.busy -= 1;
      });
    return done;
  }

  /**
   * `closed` has closed: the most recently closed, in place of an earlier
   * close of the same file, as Rust keeps them (`Closed::record`).
   */
  private remember(closed: ClosedTab) {
    this.closed = [
      closed,
      ...this.closed.filter((other) => other.path !== closed.path),
    ].slice(0, CLOSED_LIMIT);
  }

  /**
   * Reopen the most recently closed tab (Ctrl+Shift+T): its file, read
   * again, in a new tab where it was, made active, and then its recovery
   * copies asked about, as for any open. If that file is open again, its
   * tab becomes active instead. Each call goes one further back. Rust
   * decides which file that is, from its list (`reopen_closed`): it skips
   * the files that have gone, and takes a file that is open again off its
   * list as it gives it back. With none left, the status line says so.
   * Waits for the actions asked for before it (`oneActionAtATime()`), and
   * for the closes of tabs under way, so a close asked for before it has
   * reached Rust's list first.
   */
  async reopenClosedTab(): Promise<void> {
    // A tab's close under way reaches Rust's list first: waited for here,
    // outside the window's line.
    await Promise.allSettled([...this.tabCloses.values()]);
    const shown = await this.oneActionAtATime(() => this.reopenNow());
    if (shown) await this.offerRecovery(shown.recovery);
  }

  /**
   * `reopenClosedTab()`, in its turn. Resolves to the document shown, if
   * any, or to a file that couldn't be read as text, but has recovery
   * copies, for them to be asked about, as `openNow()` does.
   */
  private async reopenNow(): Promise<LoadedDocument | Unreadable | null> {
    let reopened: Reopened | null;
    try {
      reopened = await reopenClosed();
    } catch (err) {
      // A file Rust couldn't read is off its list, so the next reopen goes
      // further back; this list catches up then, below.
      this.say(`Reopen failed: ${String(err)}`);
      return null;
    }
    if (!reopened) {
      this.closed = [];
      this.say("No closed tab to reopen");
      return null;
    }
    // Rust skipped and dropped those closed after it that have gone, and
    // one it said it couldn't read is off its list. One closed while this
    // page wasn't there goes at the end.
    const at = this.closed.findIndex((tab) => tab.id === reopened.closed);
    const index = at === -1 ? this.tabs.length : this.closed[at].index;
    if (at !== -1) this.closed.splice(0, at + 1);
    const { document } = reopened;
    if ("unreadable" in document) {
      this.say(unreadableNote("Reopen", document));
      return document;
    }
    try {
      if ("alreadyOpen" in document) {
        await this.alreadyOpen(document, "Reopen");
        return null;
      }
      return await this.showLoaded(
        document,
        Math.min(index, this.tabs.length),
      );
    } catch (err) {
      this.say(`Reopen failed: ${String(err)}`);
      return null;
    }
  }

  /**
   * Take `tab` out of the tabs and tear its editor down. If it was active,
   * the tab to its right becomes active, or the one to its left if it was
   * the last, with the focus; with none, the empty state shows.
   */
  private removeTab(tab: Tab) {
    const index = this.tabs.indexOf(tab);
    if (index === -1) return;
    tab.gone = true;
    this.tabs.splice(index, 1);
    this.cancelReload(tab);
    // Nothing more is kept for it: Rust removes its copy as it closes.
    this.keeper.remove(tab.id);
    // Nor printed: its print view, if it has one, goes.
    exportTabClosed(tab.id);
    tab.editor.destroy();
    tab.element.remove();
    if (this.active === tab) {
      this.active = this.tabs[index] ?? this.tabs[index - 1] ?? null;
      this.active?.editor.show({ focus: true });
    }
    this.publish();
  }

  /**
   * Tell Rust the tabs, in order, the active one, which titles the window,
   * and the untitled tabs' numbers, which name them in the title and in
   * Rust's questions as the tab bar does. Resolves once Rust has heard of
   * them as they are now, or later, or refused. Id 0 is the test bridge's,
   * which Rust never gave, so its tab is left out. So is a tab Rust has
   * been asked to close as having nothing unsaved (`Tab.leaving`).
   */
  private reportTabs(): Promise<void> {
    const told = (tab: Tab) => tab.id !== 0 && !tab.leaving;
    const ids = this.tabs.filter(told).map((tab) => tab.id);
    // A tab added since the last `publish()` takes its number here.
    numberUntitled(this.untitledNumbers, this.tabs);
    const numbered: [number, number][] = [];
    for (const tab of this.tabs) {
      const number = this.untitledNumbers.get(tab) ?? 1;
      if (told(tab) && tab.path === null && number > 1)
        numbered.push([tab.id, number]);
    }
    // In place of a tab that is leaving: the one that becomes active if it
    // goes (`removeTab()`).
    let active = this.active;
    if (active?.leaving) {
      const index = this.tabs.indexOf(active);
      active =
        this.tabs.slice(index + 1).find(told) ??
        this.tabs.slice(0, index).reverse().find(told) ??
        null;
    }
    return this.tabsReport(
      ids,
      active && told(active) ? active.id : (ids[0] ?? null),
      numbered,
    );
  }

  /**
   * Run `run`, one of the window's actions, which may add or drop a tab
   * (an open, a reopen, the session's restore, closing a tab, or a close
   * request; not a reload, which is its tab's own, `tabAction()`), once every
   * one asked for before it has finished, or not at all if by then Rust has
   * taken an answer to close the window. Resolves to what `run` resolves
   * to, or null if it didn't run.
   *
   * Two at once could each ask about the tabs there were when it started,
   * and then drop one that the other showed meanwhile, with whatever had
   * been typed into it, unasked: a close answered for the
   * tabs there were, its answer on its way to Rust, would close the window
   * on a tab New showed meanwhile. One at a time, a close request asks
   * about every tab there is when its turn comes, each of which stays
   * read-only until it has gone. The window can still always close: while
   * a close request waits its turn, Rust asks itself at the next one
   * (src-tauri/src/unsaved.rs).
   */
  private oneActionAtATime<T>(run: () => Promise<T>): Promise<T | null> {
    const done = this.acting.then(() => (this.closing ? null : run()));
    // `run` doesn't reject, but one that did mustn't stop the rest.
    this.acting = done.catch(() => {});
    return done;
  }

  /**
   * Make `tab` read-only until the function this resolves to is called
   * (Editor.setReadOnly), for an action about to drop it. Holds count: it
   * can change again once every one has been released. Resolves once the
   * edits typed before the call have been applied, so `tab.modified`
   * counts them. A destroyed editor's tab has gone, which the caller
   * checks.
   */
  private async hold(tab: Tab): Promise<Release> {
    tab.holds += 1;
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      tab.holds -= 1;
      // Rejects once the editor is destroyed, when it doesn't matter.
      if (tab.holds === 0) tab.editor.setReadOnly(false).catch(() => {});
    };
    try {
      await tab.editor.setReadOnly(true);
    } catch {
      // Destroyed: closed meanwhile.
    }
    return release;
  }

  /**
   * Take Rust's notices from now on: requests to close the window or quit
   * (`closeRequested()`), files passed to AnotherMD to open
   * (`openPassed()`), and whether Rust's own question about closing is up
   * (`rustAsks()`). How to draw the title bar's Maximise button goes to
   * src/windowFrame.ts. An update's download and its close request are
   * passed on to src/update.ts too: the close request is then
   * settled here as any other, once the update has closed the settings
   * screen. Runs once, however often it is called (StrictMode runs effects
   * twice in development).
   */
  async listen(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    try {
      await listenForNotices((notice) => {
        if (notice.kind === "close") {
          if (notice.update) updateClosing();
          void this.mayShowDialog(this.closeRequested(notice.request));
        } else if (notice.kind === "open") void this.openPassed(notice.request);
        else if (notice.kind === "trouble") this.trouble(notice.message);
        else if (notice.kind === "update") downloadNotice(notice);
        else if (notice.kind === "maximise") maximiseLook.set(notice.look);
        else if (notice.kind === "question") this.rustAsks(notice.up);
      });
    } catch {
      // Then Rust can't tell this side about a close, and decides alone,
      // as it does until the channel arrives: it asks itself (Close
      // Without Saving, or Cancel) while any document is open, as the
      // flags `set_modified` reports can be an edit behind, and closes at
      // once only with none open (src-tauri/src/unsaved.rs). Specs whose
      // IPC models have no channels come here too.
    }
  }

  /**
   * One of Rust's own records couldn't be written: `message` says
   * which, and Rust tells of each trouble once, so it is said now, in the
   * status line. Rust tells of it as the command that met it ends, just
   * before that command replies: a save on its way in the tab it is said
   * in says it again after its own words (`hearTroubles()`), or the reply
   * would hide it at once.
   */
  private trouble(message: string) {
    for (const hearing of this.hearing)
      if (hearing.tab === this.active) hearing.troubles.push(message);
    this.say(message);
  }

  /**
   * Hear the troubles Rust tells of in `tab`'s status line (`trouble()`)
   * while a Save or Save As of it is on its way, for its status line to
   * say after the save's own words. Gives the function that stops, and
   * gives them, in order.
   */
  private hearTroubles(tab: Tab): () => string[] {
    const hearing: Hearing = { tab, troubles: [] };
    this.hearing.add(hearing);
    return () => {
      this.hearing.delete(hearing);
      return hearing.troubles;
    };
  }

  /**
   * The user asked to close the window, or to quit (Rust's `close` notice,
   * number `request`). Nothing is asked: once
   * the saves in flight have finished, every tab goes read-only, each
   * unsaved tab whose kept copy is behind its text has that text kept
   * (`Keeper.flush()`), untitled tabs included, and once Rust says every
   * copy is on disk, and has heard of the tabs as they are, the window
   * closes. The next start brings those tabs back. Only a tab whose text
   * couldn't be kept is asked about, in tab order, shown while asked, as
   * closing it would be: Save, Don't Save or Cancel. Don't Save removes
   * its kept text, an older copy included, once every such tab is
   * answered. Cancel, or a save that fails or is cancelled, stops the
   * close: nothing closes, every tab can change again, and every copy
   * stays. If a question can't be asked, there's no answer, and Rust asks
   * itself at the next request (src-tauri/src/unsaved.rs): the window can
   * always close.
   *
   * It goes in steps (`closeRequestedNow()`), each one of the window's
   * actions (`oneActionAtATime()`), as a tab's close does
   * (`closeTabNow()`). A step holds the tabs read-only, has their text
   * kept, asks, and answers Rust; no step waits for a tab's file. What a
   * close has to wait for of the tabs' own file work is waited for here,
   * between steps, with the window's line free and every other tab
   * taking typing:
   * - the saves and reloads under way, before the first step and whenever
   *   a step finds one: each decides what is unsaved;
   * - the save the user chose when asked about a tab whose text couldn't
   *   be kept.
   * So a file that is slow to answer, or never does, holds the window's
   * close, as it must, and not a New, an Open, a tab's close or typing
   * meanwhile: Rust asks itself at the next request. After each wait the
   * next step settles the tabs there are by then, as they are by then.
   */
  private async closeRequested(request: number): Promise<void> {
    const close: WindowClose = { request, dropped: new Map() };
    for (;;) {
      // The tabs' own file work first, outside the window's line.
      await this.idle();
      const step = await this.oneActionAtATime(() =>
        this.closeRequestedNow(close),
      );
      // The window is going, or the request is settled.
      if (step === null || step === "settled") return;
      if (step === "wait") continue;
      const tab = step.save;
      const own = tab.modified;
      // Read-only while it is written, as from the start of a close:
      // nothing typed into it meanwhile is left to ask about.
      const saved = await this.saveTab(tab).finally(step.release);
      if (saved) continue;
      // The save's own status says why. The close stops: answered here,
      // since nothing closes, and no tab is held.
      this.setStatus(
        tab,
        `${tab.status}. ${stopped(CLOSE)}, and ${own ? "the unsaved changes are" : "its text is"} still here.`,
      );
      await answerClose(request, false).catch(() => {});
      return;
    }
  }

  /**
   * Whether a save, a reload or another action of some tab's own is under
   * way, or Rust's close of a tab's document (`leaving`): file work that
   * decides what is unsaved, which a window close
   * waits for (`idle()`). Not a tab's action that waits for a close
   * request to be settled before it starts (`tabAction()`).
   */
  private working(): boolean {
    return (
      this.tabActions.size > 0 ||
      this.leaving.size > 0 ||
      this.tabs.some((tab) => tab.writes > 0)
    );
  }

  /** Resolves once no tab's file work is under way (`working()`). */
  private async idle(): Promise<void> {
    while (this.working())
      await Promise.allSettled([
        ...this.tabActions,
        ...this.leaving.values(),
        ...this.tabs.map((tab) => tab.writing),
      ]);
  }

  /**
   * One step of `closeRequested()`, in its turn. No check for outside
   * changes starts while it runs, and no tab's reload does
   * (`tabAction()`). The checks go on when it ends with the window still
   * open, or stop for good once Rust has taken the answer to close it.
   *
   * Nothing here waits for a check: one that never
   * answers must not hold the window open. A check that is out when the
   * tabs are settled may have found a file gone, so each tab it could
   * tell of is taken as one with unsaved changes (`unsure()`): its text is
   * kept with the others', and comes back at the next start. What that
   * check finds, if it answers before the window goes, is heard as it
   * comes: a file found gone leaves its tab unsaved, and one found
   * changed reloads nothing under the step.
   */
  private async closeRequestedNow(close: WindowClose): Promise<WindowCloseStep> {
    // A save or a reload asked for while this waited its turn: not waited
    // for in the window's line.
    if (this.working()) return "wait";
    let settled = () => {};
    this.settlingClose = new Promise<void>((resolve) => (settled = resolve));
    this.watcher.pause();
    try {
      return await this.settleClose(close);
    } finally {
      this.settlingClose = null;
      settled();
      if (this.closing) this.watcher.stop();
      else this.watcher.resume();
    }
  }

  /** Settle a close request, as far as one step goes: see `closeRequested()`. */
  private async settleClose(asked: WindowClose): Promise<WindowCloseStep> {
    const { request, dropped } = asked;
    // Not a tab whose document Rust has closed, having found its text in
    // its file, and which is about to leave the tabs (`checked()`): no
    // close of a tab is on its way by now (`working()`), so a tab still
    // marked as leaving is one of those. Nothing of it is unsaved, and
    // Rust takes nothing more for it.
    const tabs = this.tabs.filter((tab) => !tab.leaving);
    // Every tab stays read-only until the window has gone, or the step
    // ends without it.
    const releases: Release[] = [];
    const releaseAll = () => {
      for (const release of releases) release();
    };
    // Every tab read-only, with everything typed before that counted.
    releases.push(...(await Promise.all(tabs.map((tab) => this.hold(tab)))));
    // A Save asked for meanwhile may have read its tab's text before the
    // last of what was typed, and decides what is unsaved: it finishes
    // before anything is kept, with the tabs free. If the text is since
    // back to what the file held before, it is unsaved once that Save has
    // written (`written()`), and nothing says so until then. Every Save
    // asked for from here on reads the text as it now stays, so it can
    // only leave its tab with nothing unsaved.
    if (this.working()) {
      releaseAll();
      return "wait";
    }
    // A tab with nothing unsaved whose file's state isn't known (a check
    // that could tell of it is out, say) may have its text nowhere else:
    // it is kept too (`Keeper.protect()`), and stays kept, whatever the
    // check says and whether or not the window closes. Not waited for:
    // see `closeRequestedNow()`.
    const unsure = new Set(
      tabs.filter((tab) => !tab.modified && this.unsure(tab, false)),
    );
    for (const tab of unsure)
      if (this.editOf(tab) !== undefined)
        this.keeper.protect(tab.id, tab.editor.length());
    // Each unsaved tab's text, as it is now, kept, and each copy that is
    // behind its tab's text brought up to date: every copy on disk, or
    // failed, when this resolves.
    const failures = await this.keeper.flush();
    const unkept = tabs.flatMap((tab) => {
      const failure = failures.find((failure) => failure.id === tab.id);
      return failure ? [{ tab, failure }] : [];
    });
    // An answer of Don't Save from an earlier step holds only for a tab
    // whose text still can't be kept, and is as it was then.
    for (const [tab, edit] of dropped)
      if (edit !== this.editOf(tab) || !unkept.some((one) => one.tab === tab))
        dropped.delete(tab);
    // Those whose text couldn't be kept are asked about, in tab order.
    let close = true;
    try {
      for (const { tab, failure } of unkept) {
        const answer = await this.settleUnkept(
          tab,
          failure,
          dropped,
          unsure.has(tab),
        );
        if (answer === "go") continue;
        if (answer === "stop") {
          close = false;
          break;
        }
        // Its save, chosen or asked for meanwhile, is the tab's own file
        // work: waited for with the other tabs free. They stay as they
        // are, their text kept, until the request is settled.
        if (answer === "wait") {
          releaseAll();
          return "wait";
        }
        const release = await this.hold(tab);
        releaseAll();
        return { save: tab, release };
      }
    } catch (err) {
      releaseAll();
      this.say(
        `Couldn't ask about the unsaved changes: ${String(err)}. Close the window again to close it without saving.`,
      );
      return "settled";
    }
    if (close) {
      // A Save asked for since the tabs went read-only writes before the
      // window goes, and is waited for with the tabs free.
      if (this.working()) {
        releaseAll();
        return "wait";
      }
      // Don't Save: the tab's kept text goes, an older copy included, so
      // the next start doesn't bring it back. Only now, with every tab
      // answered: a Cancel on a later tab leaves every copy where it is.
      // Nothing else is removed as the window closes: a copy of a tab
      // with nothing unsaved holds that tab's text by now (`flush()`),
      // which the next start finds in its file, or brings back.
      for (const tab of dropped.keys()) {
        const edit = this.editOf(tab);
        if (edit === undefined) continue;
        // Rust removes it in the document's turn, behind a Save of the
        // tab asked for a moment ago: that is waited for with the tabs
        // free, and the next step drops what is still to drop.
        if (this.working()) {
          releaseAll();
          return "wait";
        }
        // If Rust refuses, the copy stays, and comes back at the next
        // start: the window still closes.
        await tab.report.drop(edit).catch(() => {});
      }
      // Rust's record of the tabs is what the next start goes by: it gives
      // a copy back as its file's, in its place, only for a tab the record
      // has, and otherwise untitled, after the others. So the window goes
      // only once Rust has heard of the tabs as they are, or refused.
      await this.reportTabs();
    }
    let closing = false;
    this.windowGoing = close;
    try {
      closing = await answerClose(request, close);
    } catch {
      // Rust is going, or took no answer: either way, release below.
    } finally {
      if (!closing) this.windowGoing = false;
      // Read-only while the window goes, so nothing typed then is lost
      // with it, and no action asked for since runs (`oneActionAtATime()`):
      // one would show a tab that the window takes with it. If it stays
      // open, the tabs can change again.
      if (closing) this.closing = true;
      else {
        releaseAll();
        if (close) for (const tab of dropped.keys()) this.undrop(tab);
      }
    }
    return "settled";
  }

  /**
   * As the window closes, `tab`'s unsaved text couldn't be kept
   * (`failure`): ask about it, as closing it would (`closeStep()`), with
   * its status line saying why. Resolves to what the close does next:
   * - `go`: it may go on. Nothing of the tab is unsaved by now, or the
   *   answer is Don't Save, now or at an earlier step for the same text,
   *   which `dropped` has.
   * - `stop`: Cancel. The tab's status line says so.
   * - `save`: the answer is Save, which the caller makes, as the tab's
   *   own.
   * - `wait`: a Save of the tab asked for since is under way, and may
   *   write it.
   * Rejects if the question couldn't be asked. `unsure` is whether the
   * tab has nothing unsaved and was to be kept only because its file's
   * state isn't known. A tab with nothing unsaved whose file is known to
   * hold its text needs no keeping to close: a copy of it that couldn't
   * be brought up to date stays as it is.
   */
  private async settleUnkept(
    tab: Tab,
    failure: KeepFailure,
    dropped: Map<Tab, number | undefined>,
    unsure: boolean,
  ): Promise<"go" | "stop" | "save" | "wait"> {
    if (tab.gone) return "go";
    if (tab.writes > 0) return "wait";
    if (!(tab.modified || unsure) || dropped.has(tab)) return "go";
    // Changes of its own, or kept only because its file may have gone.
    const own = tab.modified;
    const why = own
      ? `The unsaved changes couldn't be kept: ${String(failure.error)}`
      : `${UNSURE}, and its text couldn't be kept: ${String(failure.error)}`;
    this.setStatus(tab, why);
    // The tab is read-only already, with the others.
    this.activateTab(tab, false);
    const choice = await askToSave(tab.id, this.numberOf(tab));
    if (choice === "save") return "save";
    if (choice === "discard") {
      dropped.set(tab, this.editOf(tab));
      return "go";
    }
    // Cancel says nothing of its own.
    if (tab.status === why)
      this.setStatus(
        tab,
        `${why}. ${stopped(CLOSE)}, and ${own ? "the unsaved changes are" : "its text is"} still here.`,
      );
    return "stop";
  }

  /**
   * `tab` was told to Rust as having no unsaved changes, for Don't Save
   * (`Reporter.drop()`), but the window stays open after all, with the tab
   * and its text: tell Rust what its editor holds, and have its text kept
   * again after a pause, as a new edit, since Rust keeps nothing older.
   */
  private undrop(tab: Tab) {
    if (this.editOf(tab) === undefined) return;
    this.keeper.edited(tab.id, tab.editor.length(), tab.modified);
    tab.report.tell(tab.modified);
  }

  /**
   * Ask the user `question`, once every question asked before it has been
   * answered. The prompt shows it (src/Prompt.tsx). Resolves to the answer,
   * one of its choices, or null if a question with no safe answer was put
   * away unanswered (`dismiss()`).
   */
  ask(question: SafeQuestion): Promise<string>;
  ask(question: Question): Promise<string | null>;
  ask(question: Question): Promise<string | null> {
    return this.inTurn(() => this.showQuestion(question));
  }

  /**
   * Ask `question` as `ask()` does, if, when its turn comes, `free()`
   * holds and none of Rust's own dialogs is up or may come of an action
   * under way (`dialogWork`): those are outside the prompt's line, and
   * the question mustn't show beside one. Otherwise asks nothing, and
   * resolves to undefined, for the caller to wait (`dialogsDone()`) and
   * ask again. Waiting is the caller's, outside the line, so that no
   * question an action asks before it ends waits behind this one. Once
   * shown, it is put away unanswered, resolving to undefined too, if such
   * an action starts after all: the prompt is modal, but a close request
   * comes from Rust.
   */
  askIfFree(
    question: Question,
    free: () => boolean,
  ): Promise<string | null | undefined> {
    return this.inTurn(async () => {
      if (this.dialogWork.size > 0 || !free()) return undefined;
      let withdrawn = false;
      this.withdrawFree = () => {
        withdrawn = true;
        this.settle(null);
      };
      try {
        const answer = await this.showQuestion(question);
        return withdrawn ? undefined : answer;
      } finally {
        this.withdrawFree = null;
      }
    });
  }

  /**
   * Resolves once none of Rust's own dialogs is up or may come of an
   * action under way (`dialogWork`): at once if none is.
   */
  async dialogsDone(): Promise<void> {
    while (this.dialogWork.size > 0)
      await Promise.allSettled([...this.dialogWork]);
  }

  /**
   * Rust says whether one of its own questions about closing is `up`
   * (src-tauri/src/unsaved.rs, `ask_here`): one it asks at a second
   * request to close while this side hasn't answered the first, or in
   * place of closing on text this side didn't ask about. Nothing this side
   * does shows it or waits for its answer: the request this side was told
   * about may have ended long before it is answered. So, while it is up, it
   * counts as an action that shows one of Rust's dialogs (`dialogWork`),
   * and the question `askIfFree()` shows steps aside for it, as it does
   * when the notice comes only after the reply that ended this side's
   * request.
   */
  private rustAsks(up: boolean): void {
    if (!up) {
      this.rustAnswered?.();
      this.rustAnswered = null;
    } else if (!this.rustAnswered)
      void this.mayShowDialog(
        new Promise<void>((resolve) => (this.rustAnswered = resolve)),
      );
  }

  /**
   * Note `work`, an action that may show one of Rust's own dialogs, until
   * it ends (`dialogWork`), and return it. The question `askIfFree()`
   * shows is put away, to be asked once `work` has ended.
   */
  private mayShowDialog<T>(work: Promise<T>): Promise<T> {
    this.dialogWork.add(work);
    this.withdrawFree?.();
    const ended = () => {
      this.dialogWork.delete(work);
    };
    work.then(ended, ended);
    return work;
  }

  /** Run `run` once every question asked before it has been answered. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const done = this.asking.then(run);
    this.asking = done;
    return done;
  }

  /** Show `question`: resolves to its answer (`settle()`). */
  private showQuestion(question: Question): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      this.answerWith = resolve;
      this.publish(question);
    });
  }

  /** The user's answer to the question shown: one of its choices. */
  answer(choice: string) {
    if (this.state.question?.choices.includes(choice)) this.settle(choice);
  }

  /**
   * The question shown is put away without a choice, with Escape or by the
   * browser: its safe answer, or, if it has none, no answer.
   */
  dismiss() {
    if (this.state.question) this.settle(this.state.question.safe);
  }

  private settle(choice: string | null) {
    const resolve = this.answerWith;
    if (!resolve) return;
    this.answerWith = null;
    this.publish(null);
    resolve(choice);
  }

  /**
   * As the app starts: offer to restore each recovery copy that a save the
   * app didn't finish left behind (src-tauri/src/recovery.rs), one at a
   * time, and resolve once each has been answered and its Restore or
   * Delete has finished. Adds each offer it asks about to `asked`.
   */
  private async recover(asked: Set<number>): Promise<void> {
    let offers: RecoveryOffer[];
    try {
      offers = await recoveryOffers();
    } catch (err) {
      this.say(`Couldn't look for recovery copies: ${String(err)}`);
      return;
    }
    // A page loaded again as the app started, before the session came
    // back: the offers the page before it had answered, Not now included,
    // aren't asked about again, here or as the session's files open. Rust
    // offers none once the session is back (document.rs, `start_offers`).
    const answered = new Set(
      noted(ANSWERED_KEY).filter((id): id is number => Number.isInteger(id)),
    );
    for (const id of answered) asked.add(id);
    await this.offerRecovery(offers, answered, asked, (id) => {
      answered.add(id);
      note(ANSWERED_KEY, [...answered]);
    });
  }

  /**
   * Ask about each of `offers` but those in `skip`: Restore puts the copy
   * back into its file and opens it in a new tab (through `openWith()`),
   * Delete the copy removes it, and Not now leaves it for the next start or
   * open. An offer counts as answered once its Restore or Delete has
   * succeeded, and isn't asked about again. Not now, a question Restore
   * asks that is cancelled, or a Restore or Delete that fails leaves it to
   * be asked about the next time its file is opened. An
   * offer being asked about, or whose answer is under way, is skipped too.
   * Each offer asked about is added to `asked`, if given, and given to
   * `answered` once its question is answered, before the answer is acted
   * on.
   */
  private async offerRecovery(
    offers: readonly RecoveryOffer[],
    skip: ReadonlySet<number> = NO_OFFERS,
    asked?: Set<number>,
    answered?: (id: number) => void,
  ) {
    for (const offer of offers) {
      const { id } = offer;
      if (skip.has(id) || this.settled.has(id) || this.offering.has(id))
        continue;
      this.offering.add(id);
      asked?.add(id);
      try {
        const choice = await this.ask(recoveryQuestion(offer));
        answered?.(id);
        await this.answerOffer(offer, choice);
      } finally {
        this.offering.delete(id);
      }
    }
  }

  /**
   * Act on `choice`, the answer to recovery offer `offer`.
   *
   * Restore for a file that is open in a tab closes that tab first, as its
   * close button would (`closeTabNow()`), and then restores, as an open of
   * its own. The close's waits are not part of an open: a save it waits
   * for, of a file that is slow to answer, or Rust's close of the document,
   * holds no other tab's close, and no New or Open. If the tab isn't closed
   * (Cancel, or a save that didn't happen), nothing is restored, and its
   * status line says why. A tab that has the file open again by the time
   * the restore's turn comes is closed likewise.
   */
  private async answerOffer(offer: RecoveryOffer, choice: string) {
    if (choice === RESTORE) {
      // The tab in the way of the last try, if one was.
      const way: Tab[] = [];
      const load = () =>
        this.restore(
          offer.id,
          () => this.settled.add(offer.id),
          (tab) => way.push(tab),
        );
      for (;;) {
        await this.openWith(load, RESTORE);
        const tab = way.pop();
        if (!tab || !(await this.closeTabNow(tab, RESTORE))) return;
      }
    } else if (choice === DELETE_COPY) {
      try {
        await resolveRecovery(offer.id, false);
        this.settled.add(offer.id);
        this.say(`Deleted the recovery copy of ${offer.path}`);
      } catch (err) {
        this.say(`Deleting the recovery copy failed: ${String(err)}`);
      }
    }
  }

  /**
   * As the app starts, after the recovery offers: reopen the tabs open at
   * the last quit (`restore_session`), in order, each at its top and
   * unmodified, ahead of any tab opened since the app started, with the
   * last session's active tab made active. A file the session has that is
   * open already (the user opened it, or restored its recovery copy, as
   * the app started) moves its tab into the session's place for it. A tab
   * the session doesn't have stays active if it is. Then asks about the
   * recovery copies of the reopened files, and of the files of the tabs
   * that came back with kept text, but not those in `asked`, which the
   * start has just asked about: if the start couldn't look for them, these
   * are still asked about. Resolves to what it said in the status
   * line, if anything: which files couldn't be opened, after what the
   * status line said with no tab open, which the tabs would hide. Waits for
   * the actions asked for before it (`oneActionAtATime()`).
   */
  private async restoreTabs(asked: ReadonlySet<number>): Promise<string> {
    const done = await this.oneActionAtATime(() => this.restoreTabsNow());
    if (!done) return "";
    // The closes of tabs with nothing unsaved that the page before this
    // one had on their way: each goes through its own steps, as its close
    // button's does, in the window's line, and asks about anything unsaved.
    for (const tab of done.closing)
      void this.closeTabNow(tab, CLOSE_TAB).finally(() =>
        this.closeAnswered(tab.id),
      );
    for (const shown of done.shown)
      await this.offerRecovery(shown.recovery, asked);
    return done.note;
  }

  /**
   * `restoreTabs()`, in its turn: the documents shown, kept text's
   * included, the note, and the tabs whose close the page before this one
   * had on their way, for `restoreTabs()` to finish.
   *
   * A page loaded again finishes the closes the page before it noted as
   * it went (`noteCloses()`): each was sent to Rust, and Rust
   * hadn't answered, so it may have reached Rust only after this page took
   * the documents over, under new ids, and closed nothing. Rust says which
   * document each tab came back from (`previous`). One after Don't Save
   * isn't shown, and Rust closes it, as the user chose (`dropNoted()`):
   * its text is what that answer was about, or older, as nothing could be
   * typed in its tab after it. One with nothing unsaved is shown, and
   * closed as its close button closes it (`restoreTabs()`): only if its
   * file holds its text, or else once the user has been asked. A close
   * that did reach Rust in time closed its document, which doesn't come
   * back, or, finding its file changed, left it, and then its tab comes
   * back with that text, unsaved, and is asked about. Either way, nothing
   * else closes.
   */
  private async restoreTabsNow(): Promise<{
    shown: LoadedDocument[];
    note: string;
    closing: Tab[];
  }> {
    // What the status line says with no tab open (a recovery copy that
    // couldn't be looked for, say), which the tabs about to open would
    // hide: said again with them. Read again once Rust has replied, for
    // what it told meanwhile (a page loaded again: text it couldn't keep).
    let earlier = this.active ? "" : this.idleStatus;
    // After what the active tab says of itself, if anything: a tab that
    // came back with kept text says what became of its file.
    const tell = (said: string) => {
      const note = [earlier, said].filter(Boolean).join(". ");
      const own = this.active?.status ?? "";
      if (note) this.say([own, note].filter(Boolean).join(". "));
      return note;
    };
    let restored: RestoredSession;
    try {
      restored = await restoreSession();
      // The session is back: Rust offers no recovery copy again.
      unnote(ANSWERED_KEY);
      if (!this.active) earlier = this.idleStatus;
    } catch (err) {
      const note = tell(
        `Couldn't reopen the tabs from last time: ${String(err)}`,
      );
      return { shown: [], note, closing: [] };
    }
    // Rust took this page for one that has gone: a page loaded since has
    // the tabs. Only a page that has gone gets this, and nobody sees it.
    if (restored.gone === true)
      return { shown: [], note: tell(PAGE_GONE), closing: [] };
    // The closes the page before this one had on their way, by the
    // documents they came back as: true after Don't Save. Finished from
    // now on, and noted as this page's (`closesMade`), each until it is.
    const finishing = new Map<number, boolean>();
    for (const { id, was } of restored.previous ?? []) {
      const close = this.closesBefore?.find((close) => was.includes(close.id));
      if (close) finishing.set(id, close.discard);
    }
    this.closesBefore = null;
    for (const [id, discard] of finishing) this.closesMade.set(id, discard);
    this.noteCloses();
    const dropping: number[] = [];
    const closing: Tab[] = [];
    // Rust's reasons each name the file.
    const failed = restored.failed.map((file) => file.reason);
    const container = this.host.current;
    // Every document that came back, by id: a file's, or kept text's.
    const back = new Map<
      number,
      LoadedDocument | AlreadyOpen | KeptDocument
    >();
    for (const loaded of restored.opened)
      back.set("alreadyOpen" in loaded ? loaded.alreadyOpen : loaded.id, loaded);
    for (const kept of restored.kept) back.set(kept.id, kept);
    const shown: LoadedDocument[] = [];
    // Mounted, placed and the active one shown in one go, with nothing
    // awaited in between: each new editor takes the focus as it mounts, so
    // a key pressed in between would go nowhere. Rust closes the files'
    // documents that can't be shown once that is done. A document with
    // kept text is never closed for that: closing it removes its copy. It
    // stays open in Rust, in no tab, where the session names its copy, and
    // comes back at the next start, or when its file is next opened
    // (`unshownKept`).
    const unshown: number[] = [];
    const session: Tab[] = [];
    /** The tab each document that came back is shown in, by its id. */
    const tabOf = new Map<number, Tab>();
    /** The tabs that came back with kept text, to say what became of each. */
    const keptTabs: { tab: Tab; kept: KeptDocument }[] = [];
    const previous = this.active;
    const focused = document.activeElement;
    const inEditor = container !== null && container.contains(focused);
    // In tab order; any the order leaves out, after.
    for (const id of new Set([...restored.tabs, ...back.keys()])) {
      const came = back.get(id);
      if (!came) continue;
      // Closed after Don't Save, by the page before this one: not shown.
      if (finishing.get(id) === true) {
        dropping.push(id);
        continue;
      }
      if ("alreadyOpen" in came) {
        const tab = this.tabs.find((tab) => tab.id === came.alreadyOpen);
        if (tab) {
          session.push(tab);
          tabOf.set(id, tab);
        } else {
          // Loaded for an earlier page, so Rust read nothing (alreadyOpen()).
          unshown.push(came.alreadyOpen);
          failed.push(
            `${came.path} was open but not shown, so it has been closed; open it again to show it`,
          );
        }
        continue;
      }
      const kept = "keptFor" in came ? came : null;
      const next: LoadedDocument =
        "keptFor" in came
          ? {
              id,
              path: came.path,
              contents: came.contents,
              recovery: came.recovery,
            }
          : came;
      const name = kept ? keptName(kept) : (next.path ?? UNTITLED);
      try {
        if (!container) throw new Error("the window isn't drawn yet");
        const tab = this.mountTab(
          container,
          next,
          tauriImageURL(next.id),
          name,
          kept,
        );
        tab.editor.hide();
        session.push(tab);
        tabOf.set(id, tab);
        if (kept) keptTabs.push({ tab, kept });
        if (finishing.get(id) === false) closing.push(tab);
        shown.push(next);
      } catch (err) {
        if (kept) {
          // An open of its file shows it, and nothing closes it unasked.
          this.unshownKept.set(id, kept);
          failed.push(
            `${name}: its unsaved changes couldn't be shown: ${String(err)}; they are still kept, for the next start`,
          );
        } else {
          unshown.push(next.id);
          if (container) failed.push(`${name}: ${String(err)}`);
        }
      }
    }
    const placed = new Set(session);
    this.tabs = [...session, ...this.tabs.filter((tab) => !placed.has(tab))];
    // Each kept tab says what became of its file, now that every tab that
    // could have that file is in place.
    for (const { tab, kept } of keptTabs)
      this.note(
        tab,
        keptNote(
          kept,
          this.tabs.some((other) => other.path === kept.keptFor),
        ),
      );
    const wanted =
      restored.activeTab === null ? undefined : tabOf.get(restored.activeTab);
    const next =
      previous && !placed.has(previous)
        ? previous
        : (wanted ?? previous ?? this.tabs.at(0) ?? null);
    if (next !== previous) previous?.editor.hide();
    this.active = next;
    // A tab newly shown takes the focus, as an open's does. Mounting took
    // it from wherever it was: give it back there, if a tab stays shown.
    if (next !== previous || inEditor) next?.editor.show({ focus: true });
    else if (focused instanceof HTMLElement) focused.focus();
    if (session.length > 0) this.idleStatus = "";
    this.publish();
    void this.reportTabs();
    for (const id of unshown) await forget(id);
    // Sent from within the step, after the tabs, and answered outside it.
    for (const id of dropping) this.dropNoted(id);
    // A close to finish whose tab couldn't be shown: one with nothing
    // unsaved was closed just now, and kept text is left to the next start.
    for (const id of finishing.keys())
      if (!dropping.includes(id) && !closing.some((tab) => tab.id === id))
        this.closeAnswered(id);
    const said = [
      sessionNote(failed, restored.again === true),
      unsavedNote(keptTabs.length),
      damagedNote(restored.damaged.map((copy) => copy.reason)),
    ];
    return { shown, note: tell(said.filter(Boolean).join(". ")), closing };
  }

  /**
   * For the dev-only test bridge (src/testBridge.ts): show `markdown` in a
   * fresh editor, in a tab of its own, in place of the bridge's last one,
   * whose editor is destroyed first. `imageURL` says where its images load
   * from. Its document has id 0, which Rust never gives, so nothing about
   * it is sent to Rust. Returns the editor, or null if React hasn't
   * rendered the container yet.
   */
  showBridge(markdown: string, imageURL?: ImageURL): Editor | null {
    const previous = this.tabs.find((tab) => tab.id === 0);
    if (previous) {
      // Gone before the new one mounts, so there is one load path, and no
      // other tab is shown in between.
      previous.gone = true;
      this.tabs = this.tabs.filter((tab) => tab !== previous);
      if (this.active === previous) this.active = null;
      previous.editor.destroy();
      previous.element.remove();
    }
    const tab = this.addTab(
      { id: 0, path: null, contents: markdown, recovery: [] },
      imageURL,
      "(test bridge)",
    );
    if (!tab) this.publish();
    return tab?.editor ?? null;
  }

  /**
   * The active tab's editor, or null with no tab: for the find keys
   * (src/shortcuts.ts, Editor.find), and the dev-only test bridge
   * (src/testBridge.ts).
   */
  activeEditor(): Editor | null {
    return this.active?.editor ?? null;
  }

  /**
   * For the dev-only test bridge (src/testBridge.ts): the keeper's hooks
   * for the tabs' benchmarks, to hear of each keep and to turn keeping off.
   */
  bridgeKeeping(): Pick<Keeper, "observe" | "setEnabled"> {
    return {
      observe: (observer) => this.keeper.observe(observer),
      setEnabled: (on) => this.keeper.setEnabled(on),
    };
  }

  /**
   * Export the active tab (src/export/index.ts): as an HTML file,
   * as a PDF, or to the system print dialog, from its text as it is now,
   * unsaved changes included. Its status line says what happened, or, if
   * it closed meanwhile, the one shown by then. While one export is under
   * way another is ignored, and nothing else waits for it: typing,
   * switching tabs, saving and closing tabs go on. Changes nothing about
   * the tab: not its text, selection, undo history, unsaved marker, kept
   * copy or file.
   */
  async exportActive(kind: ExportKind): Promise<void> {
    const tab = this.active;
    if (!tab) return;
    const report = await this.mayShowDialog(
      runExport(kind, {
        id: tab.id,
        path: tab.path,
        name: this.nameOf(tab),
        read: () => tab.editor.getMarkdown(),
        closed: () => tab.gone,
      }),
    );
    if (report) this.tell(tab.gone ? this.active : tab, report);
  }

  /**
   * Say an export's `report` in `tab`'s status line, or with no tab, the
   * toolbar's, with its tooltip.
   */
  private tell(tab: Tab | null, report: ExportReport) {
    if (tab) {
      tab.tip = report;
      this.setStatus(tab, report.status);
    } else {
      this.idleTip = report;
      this.say(report.status);
    }
  }

  /**
   * Save: the active tab, to its file. Save on an untitled tab is Save As.
   * Resolves to whether it wrote.
   */
  save(): Promise<boolean> {
    return this.saveTab(this.active);
  }

  /** Save `saving`, as `save()` saves the active tab. */
  private saveTab(saving: Tab | null): Promise<boolean> {
    return this.oneWriteAtATime(saving, (saving) =>
      saving.path === null ? this.writeAs(saving) : this.write(saving),
    );
  }

  /**
   * Save As: the active tab, to a file the user picks in the save dialog,
   * which from then on is the tab's. Cancelling writes nothing and changes
   * nothing. Resolves to whether it wrote.
   */
  saveAs(): Promise<boolean> {
    return this.oneWriteAtATime(this.active, (saving) => this.writeAs(saving));
  }

  /**
   * Run `run` for `saving`, the active tab when the save was asked for,
   * once every earlier Save, Save As and reload of that tab has finished,
   * and Rust's close of the tab, if one is on its way, has answered
   * (`leave()`): the tab's one line for its calls to Rust about its file,
   * so that none of them and no read for a close are at Rust at once, and
   * their replies can't be taken for one another's. Resolves
   * to whether it wrote: false, with nothing to save. Two writes in flight
   * at once could reach Rust's lock in either order (Tauri runs each
   * command on its own thread), and their replies come back in either
   * order: the file could end up with the older text while markSaved()
   * last heard the newer, clearing the marker over unsaved text. One at a
   * time, the file gets the last text asked for, and the marker follows
   * the writes in order. A Save pressed during Save As's dialog waits for
   * it, so it writes to the file picked, or, if that was cancelled, asks
   * again. Each tab's writes go to its own file, so another tab's needn't
   * wait.
   */
  private oneWriteAtATime(
    saving: Tab | null,
    run: (saving: Tab) => Promise<boolean>,
  ): Promise<boolean> {
    // Take the tab, with its editor and id, when the save is asked for, not
    // when its turn comes: switching tabs meanwhile mustn't make it a save
    // of another tab. Its id makes Rust write it to its own file, or, once
    // Rust has closed it, refuse it, never writing it over another's.
    if (!saving) return Promise.resolve(false);
    // `run` doesn't reject: write() and writeAs() catch their errors for
    // the status line.
    saving.busy += 1;
    saving.writes += 1;
    // After Rust's close of it that is on its way, too: it reads the
    // tab's file, and decides whether there is still a tab to save.
    const wrote = Promise.all([
      saving.writing,
      this.leaving.get(saving.id),
    ]).then(() => run(saving));
    saving.writing = wrote
      .catch(() => {})
      .then(() => {
        saving.busy -= 1;
        saving.writes -= 1;
      });
    return this.mayShowDialog(wrote);
  }

  private async write(saving: Tab): Promise<boolean> {
    const heard = this.hearTroubles(saving);
    let result: Written;
    try {
      result = await this.writeOrAsk(saving, heard);
    } catch (err) {
      result = { wrote: false, status: `Save failed: ${String(err)}` };
    }
    // Stopped either way: a Save As that has set the status line said
    // them itself, having taken this hearing.
    const troubles = heard();
    if (result.status !== null) {
      const status = [result.status, ...troubles].join(". ");
      if (result.tip) saving.tip = { status, tip: [result.tip, ...troubles].join(". ") };
      this.setStatus(saving, status);
    }
    return result.wrote;
  }

  /**
   * Save `saving`, asking the user if its file has changed or gone since
   * it was opened or last saved, which Rust found and wrote nothing.
   * Resolves to whether it wrote, and the status line's text, or null once
   * Save As has set it. `heard` is the save's hearing (`hearTroubles()`),
   * which a Save As from the question takes over: a trouble told of while
   * the question waits, as when the text kept for a file gone couldn't be
   * recorded, is said after the Save As's words, and once.
   */
  private async writeOrAsk(
    saving: Tab,
    heard: () => string[],
  ): Promise<Written> {
    // Includes the last keystroke even when Ctrl+S follows it immediately.
    const contents = await saving.editor.getMarkdown();
    // The edit `contents` is as of, read with it.
    let edit = this.editOf(saving);
    let overwrite = false;
    for (;;) {
      const reply = await this.own(
        saving,
        () => saveFile(saving.id, contents, overwrite, edit),
        (reply) => typeof reply === "number",
        () => this.written(saving, contents, edit, "broken"),
      );
      if (typeof reply === "number")
        return { wrote: true, status: SAVED, tip: savedTip(reply) };
      // Rust found the file gone, and wrote nothing: the tab's text is
      // nowhere else, whatever is answered next. Kept at once, which may
      // give the same text a new number (`protect()`): with nothing typed
      // since `contents` was read, that is its number from here on, so a
      // Save anyway that writes it takes the copy with it.
      if (reply === "deleted" && !saving.gone) {
        const latest = this.editOf(saving) === edit;
        this.fileGone(saving);
        if (latest) edit = this.editOf(saving);
      }
      const choice = await this.ask(conflictQuestion(saving.label, reply));
      if (choice === SAVE_AS)
        return { wrote: await this.writeAs(saving, heard), status: null };
      if (choice === CANCEL)
        return {
          wrote: false,
          status:
            reply === "changed"
              ? "Save cancelled: the file changed on disk, and nothing was written"
              : "Save cancelled: the file is no longer on disk, and nothing was written",
        };
      // Overwrite, or Save anyway: over what Rust found, and nothing newer,
      // which it asks about in turn.
      overwrite = true;
    }
  }

  /**
   * Save As `saving`. `heard` is the hearing of the Save this is the end
   * of (`writeOrAsk()`), with the troubles it has heard so far; a Save As
   * of its own starts one.
   */
  private async writeAs(
    saving: Tab,
    heard = this.hearTroubles(saving),
  ): Promise<boolean> {
    let result: string;
    let tip: string | null = null;
    let wrote = false;
    try {
      const contents = await saving.editor.getMarkdown();
      const edit = this.editOf(saving);
      const saved = await this.own(
        saving,
        () => saveFileAs(saving.id, contents, edit),
        (saved) => saved !== null,
        (saved) => {
          if (!saved) return;
          saving.path = saved.path;
          saving.label = saved.path;
          this.written(saving, contents, edit, "all");
        },
      );
      if (saved) {
        result = SAVED;
        tip = savedTip(saved.bytes);
        wrote = true;
      } else {
        result = "Save As cancelled: nothing was written";
      }
    } catch (err) {
      result = `Save As failed: ${String(err)}`;
    }
    const troubles = heard();
    const status = [result, ...troubles].join(". ");
    this.note(saving, status);
    if (tip) saving.tip = { status, tip: [tip, ...troubles].join(". ") };
    // The tab bar shows its new name, even while another tab is active.
    if (!saving.gone) this.publish();
    return wrote;
  }

  /**
   * `tab`'s file now holds `contents`, its text as of its edit `edit`.
   * `images` is which of the images in view to ask Rust about again: the
   * ones that didn't load, after a Save, or all of them, after a Save As.
   */
  private written(
    tab: Tab,
    contents: string,
    edit: number | undefined,
    images: "broken" | "all",
  ) {
    const unsaved = tab.modified;
    tab.savedAt = Date.now();
    // The saved text, so the marker clears unless the tab has been edited
    // since getMarkdown().
    tab.editor.markSaved(contents);
    // Its file is there, and as the tab knows it (`own()`): a tab whose
    // file had gone no longer counts as unsaved for that, which the
    // editor, whose own flag may be as it was, doesn't say.
    this.flag(tab);
    // Nothing up to that edit needs keeping, and Rust has removed its
    // copy of anything up to it (src/keep.ts). With the marker clear,
    // edits since have brought the text back to what was written: nothing
    // needs keeping, unless one of them was kept, whose copy then follows
    // the text.
    if (edit !== undefined && this.editOf(tab) !== undefined) {
      this.keeper.saved(tab.id, edit, tab.modified);
      // The other way round: edits since had brought the text back to
      // what the file held before this save, so the tab had no unsaved
      // changes. Now that the file holds what was written, the same text
      // is unsaved, with no edit to say so (Editor.markSaved()). It counts
      // as a new edit, numbered after the one the save wrote, so its text
      // is kept after a pause, and as the window closes.
      if (tab.modified && !unsaved)
        this.keeper.edited(tab.id, tab.editor.length(), true);
    }
    // Rust now lets load the images these contents link to, resolved
    // against the file's folder, and of the others only those in that folder
    // or below it that aren't hidden (src/images.ts): forget what it said
    // before, and ask again for the images that didn't load. A Save As can
    // have moved the document to another folder, where the same source names
    // another file: so after one, ask again for every image in view, the
    // loaded ones too, which still show the old folder's.
    tab.editor.retryImages?.(images);
  }

  /**
   * Have Rust write or read `tab`'s own file with `call` (a Save, a Save
   * As or a reload), counted as on its way until it has
   * answered and what follows is in place. `matched` says whether its
   * reply means Rust now holds the file as the tab's: then nothing is
   * said of the file any more (`matches()`), from the moment the reply
   * arrives, and `then` puts in place what follows from it (the editor's
   * saved text, the flag, the kept copy). What the checks found meanwhile
   * waits (`ahead`), and is heard after (`hear()`), against the tab as it
   * is then. If the reply doesn't mean that, what a check found meanwhile
   * stands, and is heard now.
   */
  private async own<T>(
    tab: Tab,
    call: () => Promise<T>,
    matched: (reply: T) => boolean,
    then: (reply: T) => void | Promise<void>,
  ): Promise<T> {
    tab.own += 1;
    // The checks started so far: what one of them may tell of the file
    // after this call, if it succeeds, the tab's close leaves to Rust's
    // read (`unsure()`).
    const sent = this.watcher.sent();
    try {
      const reply = await call();
      if (matched(reply)) {
        this.matches(tab, sent);
        await then(reply);
      }
      return reply;
    } finally {
      tab.own -= 1;
      this.hear(tab);
    }
  }

  /**
   * A check found that a document's file has moved to a new state
   * (src/watch.ts gives each change here, in order). Nothing for a
   * document that has closed since, or that no tab shows. It joins the
   * tab's line (`ahead`), and is heard in its turn (`hear()`), never
   * acted on as it arrives.
   */
  private fileChanged(change: FileChange) {
    const tab = this.tabs.find((tab) => tab.id === change.id);
    if (!tab) return;
    tab.ahead.push(change);
    this.hear(tab);
  }

  /**
   * Hear the changes waiting for `tab` (`ahead`), in the order they came,
   * unless one of the tab's own calls to Rust about its file is on its
   * way or being put in place (`own()`): then they wait for it, and are
   * heard when it is done.
   *
   * Each is decided against the tab as it is now, not as it was when the
   * check looked. Rust never tells of the app's own writes: a Save, a Save
   * As or a reload that succeeds leaves the file counting as unchanged
   * (`matches()`). But a check and one of those can pass
   * each other on their way, and their replies can arrive in either
   * order, whichever Rust did first. So the change says how many of them
   * Rust had done when it found it (`after`), and the tab knows how many
   * it has heard succeed (`era`):
   * - As many: the change is of the file as the tab knows it, and is
   *   heard.
   * - Fewer: it was found before one the tab has heard of since, which
   *   left the file the tab's, as Rust has it too. It is stale, and
   *   dropped: Rust starts again from unchanged after each, so the next
   *   check says what still holds.
   * - More, with none on its way: Rust counts one before the last of its
   *   work (removing the kept copy), so one that failed there answered as
   *   a failure. The tab counts from where Rust is.
   * What is heard never takes a tab's protection away: a file said to be
   * back after it went is the user's to settle (`fileBack()`).
   */
  private hear(tab: Tab) {
    if (tab.own > 0) return;
    const waiting = tab.ahead;
    tab.ahead = [];
    if (tab.gone) return;
    for (const change of waiting) {
      if (change.after > tab.era) tab.era = change.after;
      if (change.after < tab.era) continue;
      if (change.disk === "unchanged") this.fileBack(tab);
      else if (change.disk === "gone") this.fileGone(tab);
      else this.fileDiffers(tab);
    }
  }

  /**
   * A check found that `tab`'s file holds what the tab knows again, after
   * it changed or went.
   *
   * For a tab whose file went (`lost`), that takes nothing back (decided
   * on 2026-11-16): a file reappearing at the path, with any
   * bytes, these included, is a change in a tab with unsaved changes. The
   * tab stays unsaved, with its copy, and its notice now offers Reload,
   * which asks, and Keep this text. Reloading it, or saving it, settles
   * it; the look is only as new as the check, and the file may have gone
   * again since.
   *
   * For any other tab the marker and the notice go, and a reload by
   * itself that waited is off. If the file has changed again since the
   * look, the next check says so.
   */
  private fileBack(tab: Tab) {
    if (tab.lost) {
      this.cancelReload(tab);
      tab.disk = "changed";
      tab.noticed = true;
      tab.dismissed = false;
    } else this.forgetChange(tab);
    this.publish();
  }

  /**
   * A read has just found `tab`'s file missing: moved or deleted. Whichever
   * read it was: a check's reply, Rust's read as the tab closed with
   * nothing unsaved (`checked()`), a save's check (`writeOrAsk()`) or a
   * reload (`reloadHeld()`). Its text is nowhere else now, so from this
   * moment it counts as having unsaved changes (`lost`), and shows its
   * marker and its notice, with Save As; a notice of this that Keep this
   * text has hidden stays hidden.
   *
   * Its text as it is now is kept straight away (`protect()`), every
   * time, whatever the keeper had settled before. The copy stays,
   * following the tab's text, until the tab is saved or closed, whatever
   * becomes of the file. And the tab stays `lost` until the user settles
   * it (`matches()`): nothing a check says later takes that back.
   */
  private fileGone(tab: Tab) {
    this.cancelReload(tab);
    if (tab.disk !== "gone") tab.dismissed = false;
    tab.disk = "gone";
    tab.noticed = true;
    tab.lost = true;
    this.protect(tab);
    this.flag(tab);
  }

  /**
   * Have `tab`'s text as it is now kept at once, without waiting for an
   * edit or for a pause to end: its file has gone. As a new edit unless a
   * keep of its latest is still owed, since a text that was settled only
   * because the file held it has no copy (`Keeper.protect()`). Nothing for
   * a tab the keeper doesn't follow.
   */
  private protect(tab: Tab) {
    if (this.editOf(tab) === undefined) return;
    this.keeper.protect(tab.id, tab.editor.length());
    this.keeper.keepNow(tab.id);
  }

  /**
   * `tab`'s file holds other bytes than the tab knows. With unsaved
   * changes (its own, or because its file went: `lost`), or once the
   * change is the user's to settle, the tab shows its marker and its
   * notice, again if Keep this text had hidden it: these are other bytes
   * than it was hidden for. With none, it reloads by itself, once it has
   * been left alone.
   */
  private fileDiffers(tab: Tab) {
    tab.disk = "changed";
    tab.dismissed = false;
    if (tab.noticed || tab.modified) {
      this.cancelReload(tab);
      tab.noticed = true;
      this.publish();
    } else this.reloadSoon(tab);
  }

  /**
   * Nothing is said of `tab`'s file any more: no marker, no notice, and
   * no reload waiting.
   */
  private forgetChange(tab: Tab) {
    this.cancelReload(tab);
    tab.disk = null;
    tab.noticed = false;
    tab.dismissed = false;
  }

  /**
   * One of `tab`'s own writes or reloads has succeeded: Rust holds its
   * file as the tab's, as of the moment it did it, counts it as
   * unchanged, and says nothing of it, so neither does the tab, whatever
   * the checks said before: the tab drops what was found before it
   * (`hear()`). `sent` is how many checks had started when the call was
   * sent, for `unsure()`.
   *
   * The one place a tab whose file went stops counting as unsaved for
   * that (`lost`): the user has saved it, or agreed to reload it. A
   * reload by itself never gets here for such a tab (`reloadHeld()`).
   */
  private matches(tab: Tab, sent: number) {
    tab.era += 1;
    tab.since = sent;
    this.forgetChange(tab);
    tab.lost = false;
  }

  /** Stop `tab`'s wait to reload by itself, if it waits. */
  private cancelReload(tab: Tab) {
    if (tab.reloadTimer !== null) clearTimeout(tab.reloadTimer);
    tab.reloadTimer = null;
  }

  /**
   * Reload `tab` by itself: once it has been left alone for `QUIET_MS`,
   * with no edit, saved or not, so never under the user's hands, and then
   * in its turn among the tab's own actions (`tabAction()`,
   * `reloadAlone()`). One wait, and one
   * turn, however many changes come meanwhile: the reload reads the file
   * as it is by then. Not while Rust's close of the tab is on its way
   * (`Tab.leaving`): the tab is about to go, and Rust, reading the file as
   * it closes, decides by what the file holds then. If the tab stays
   * after all, its file didn't hold its text, and it counts as one whose
   * file went (`checked()`). And never for a tab whose file went (`lost`).
   */
  private reloadSoon(tab: Tab) {
    this.cancelReload(tab);
    if (tab.gone || tab.queued || tab.leaving || tab.lost) return;
    const wait = QUIET_MS - (performance.now() - tab.typed);
    if (wait > 0) {
      tab.reloadTimer = setTimeout(() => {
        tab.reloadTimer = null;
        this.reloadSoon(tab);
      }, wait);
      return;
    }
    tab.queued = true;
    void this.tabAction(tab, () => this.reloadAlone(tab)).then((ran) => {
      // The window is going, or the tab has: it didn't run.
      if (ran === null) tab.queued = false;
    });
  }

  /**
   * `reloadSoon()`, in its turn. Whether `tab` still has no unsaved
   * changes is decided now, with everything typed so far counted and the
   * tab read-only: if it has some, its text isn't touched, and the change
   * is the user's to settle, with the marker and the notice. Nothing
   * happens if the tab has closed, if its file is as it knows it again or
   * has gone, or if it was edited while this waited, which waits again.
   */
  private async reloadAlone(tab: Tab): Promise<void> {
    tab.queued = false;
    // A save on its way decides whether anything is unsaved.
    await tab.writing;
    const release = await this.hold(tab);
    try {
      if (tab.gone || tab.noticed || tab.disk !== "changed") return;
      // Rust's close of it is on its way (`reloadSoon()`).
      if (tab.leaving) return;
      if (tab.modified) {
        tab.noticed = true;
        this.publish();
        return;
      }
      if (performance.now() - tab.typed < QUIET_MS) {
        this.reloadSoon(tab);
        return;
      }
      await this.reloadHeld(tab, true);
    } finally {
      release();
    }
  }

  /**
   * What the active tab's notice's buttons do (src/FileNotice.tsx):
   * - `reload`: reload the tab from its file (`reloadTab()`), which asks
   *   first if it has unsaved changes.
   * - `keep`: Keep this text. The notice goes, and nothing else changes:
   *   the marker stays while the file differs, Save still asks, and a
   *   later change shows the notice again.
   * - `saveAs`: Save As, as the toolbar's.
   * When the notice goes with the button that was pressed, which had the
   * focus, the tab's editor takes it, if the tab is still the one shown.
   */
  async fileAction(action: FileAction): Promise<void> {
    const tab = this.active;
    if (!tab) return;
    let done: boolean;
    if (action === "saveAs") done = await this.saveAs();
    else if (action === "reload") done = await this.reloadTab(tab);
    else {
      tab.dismissed = true;
      this.publish();
      done = true;
    }
    if (done && tab === this.active && !tab.gone)
      tab.editor.show({ focus: true });
  }

  /**
   * The notice's Reload: replace `tab`'s text with its file's, as one undo
   * step (`reloadHeld()`). With unsaved changes it asks first, with the
   * tab shown: Reload or Cancel, and Cancel changes nothing. With none
   * when its turn comes, it reloads at once. Waits for the tab's actions
   * asked for before it (`tabAction()`), and for the tab's saves; the tab
   * is read-only from before the question until the new text is in place,
   * or the reload doesn't happen, so nothing typed meanwhile is dropped
   * unasked. Nothing happens if the tab has closed by its turn, or if a
   * Reload of it is waiting or running already. Resolves to whether it
   * reloaded.
   */
  private async reloadTab(tab: Tab): Promise<boolean> {
    if (tab.asked) return false;
    tab.asked = true;
    try {
      const reloaded = await this.tabAction(tab, async () => {
        // A save on its way decides whether anything is unsaved.
        await tab.writing;
        const release = await this.hold(tab);
        try {
          if (tab.gone) return false;
          if (tab.modified) {
            this.activateTab(tab, false);
            const choice = await this.ask(reloadQuestion(this.nameOf(tab)));
            if (choice !== RELOAD || tab.gone || this.closing) return false;
          }
          return await this.reloadHeld(tab, false);
        } finally {
          release();
        }
      });
      return reloaded === true;
    } finally {
      tab.asked = false;
    }
  }

  /**
   * Revert to Saved: replace the active tab's text with its
   * file's, as it is on disk now, as one undo step (`reloadHeld()`), and
   * ask nothing, since Ctrl+Z brings the unsaved text back. Only for a tab
   * with a file and unsaved changes (`DocumentState.revertible`); nothing
   * happens for any other. See `revertTab()` for its turn.
   *
   * Then, if the tab is still the one shown and the focus is still where
   * the press left it, or nowhere, as when the pressed button is disabled
   * once the tab has nothing unsaved, the tab's editor takes the focus, so
   * that Ctrl+Z, which is the editor's, acts on it straight away. Focus
   * taken elsewhere meanwhile stays there. Resolves to whether it
   * reverted.
   */
  async revert(): Promise<boolean> {
    const tab = this.active;
    if (!tab || tab.path === null || !tab.modified) return false;
    const pressed = document.activeElement;
    const reverted = await this.revertTab(tab);
    const focused = document.activeElement;
    if (
      tab === this.active &&
      !tab.gone &&
      (focused === pressed || focused === null || focused === document.body)
    )
      tab.editor.show({ focus: true });
    return reverted;
  }

  /**
   * `revert()`'s work on `tab`, in the notice's Reload's turn and hold
   * (`reloadTab()`): it waits for the tab's actions asked for before it
   * (`tabAction()`) and for its saves, and holds the tab read-only until
   * the file's text is in place or nothing has changed, so nothing typed
   * meanwhile is replaced unseen. It asks nothing, and does nothing if by
   * its turn the tab has closed or has no unsaved changes left (a save or
   * an undo has settled them): there is nothing to revert. A press while
   * one of the tab's Reverts is waiting or running is dropped, so two
   * quick presses revert once, never over what was typed after the first.
   * Resolves to whether it reverted.
   */
  private async revertTab(tab: Tab): Promise<boolean> {
    if (tab.reverting) return false;
    tab.reverting = true;
    try {
      const reverted = await this.tabAction(tab, async () => {
        // A save on its way decides whether anything is unsaved.
        await tab.writing;
        const release = await this.hold(tab);
        try {
          if (tab.gone || !tab.modified) return false;
          return await this.reloadHeld(tab, false, true);
        } finally {
          release();
        }
      });
      return reverted === true;
    } finally {
      tab.reverting = false;
    }
  }

  /**
   * Reload `tab`, which the caller holds read-only, from its file: by
   * itself (`alone`), or by the notice's Reload, already agreed to, or by
   * Revert to Saved (`revert`), which goes as that Reload does and says so
   * in its own words in the status line. One of
   * the tab's writes (`oneWriteAtATime()`): it waits for the saves asked
   * for before it, and a Save asked for during it waits for it, and then
   * writes the reloaded text, never the text it replaced over the file it
   * came from.
   *
   * A reload by itself is decided once more when its turn among the
   * tab's writes comes: a save that was ahead of it may have settled the
   * change, left the tab with unsaved changes, or found the file gone.
   * It goes ahead only for a tab with nothing unsaved whose file is still
   * said to have changed, and Rust refuses it if the file has gone at any
   * time since the tab was last loaded or saved (`reloadDocument`, with
   * `alone`), which a reply still on its way may not have said yet.
   *
   * Rust reads the file and makes its text the document's saved text
   * (`reload_document`). The editor then takes the text as one undo step
   * (Editor.reload()), which is no edit to the keeper, so it is told of
   * one here, once the text is in place: the reloaded text has a number
   * of its own. Rust removes no kept copy for a reload, agreed to or not
   * (decided on 2026-11-16): a copy the tab has holds the text
   * the reload replaced, until the keeper puts the reloaded text in its
   * place after its pause, as it does for any tab with a copy and no
   * unsaved changes (src/keep.ts). Undoing the step is an edit like any
   * other: unsaved, and kept after its pause. If the file already holds
   * the tab's text, nothing changes, and a reload by itself says nothing.
   *
   * If Rust finds nothing at the file's path, or refuses a reload by
   * itself because the file went, nothing changes, the status line says
   * why, and the tab is one whose file went from then on (`fileGone()`):
   * unsaved, with its text kept at once. If Rust can't reload it for
   * another reason (the file can't be read or isn't UTF-8), nothing
   * changes, and the status line says why. A reload by itself then leaves
   * the change to the user, with the marker and the notice. Resolves to
   * whether it reloaded.
   */
  private reloadHeld(
    tab: Tab,
    alone: boolean,
    revert = false,
  ): Promise<boolean> {
    // What the status line calls a reload that changed nothing.
    const failed = revert ? "Revert failed" : "Reload failed";
    return this.oneWriteAtATime(tab, async () => {
      if (tab.gone || tab.id === 0) return false;
      if (alone) {
        // Settled by a save meanwhile, or the user's to settle by now.
        if (tab.disk !== "changed" || tab.noticed) return false;
        if (tab.modified) {
          tab.noticed = true;
          this.publish();
          return false;
        }
      }
      let reloaded = false;
      try {
        const reply = await this.own(
          tab,
          () => reloadDocument(tab.id, alone),
          (reply) => "text" in reply,
          async (reply) => {
            if (!("text" in reply) || tab.gone) return;
            // Its file is there, and the tab's (`own()`), so the tab has
            // no unsaved changes once its editor has the text.
            let changed: boolean;
            try {
              changed = await tab.editor.reload(reply.text);
            } catch {
              // Destroyed: closed with the window.
              return;
            }
            if (this.editOf(tab) !== undefined)
              this.keeper.edited(tab.id, tab.editor.length(), false);
            if (revert) this.note(tab, REVERTED);
            else if (!alone) this.note(tab, RELOADED);
            else if (changed) this.note(tab, RELOADED_ALONE);
            this.flag(tab);
            // Rust lets load the images the reloaded text links to.
            tab.editor.retryImages?.("broken");
            reloaded = true;
          },
        );
        if ("gone" in reply && !tab.gone) {
          // Rust's reason names the file, and says nothing was changed.
          this.note(tab, `${failed}: ${reply.gone}`);
          // What a check has said of the file since it went stands (it
          // was heard as the reply came, `own()`): the text is kept anew.
          if (tab.lost) {
            this.protect(tab);
            this.publish();
          } else this.fileGone(tab);
        }
      } catch (err) {
        if (tab.gone) return false;
        if (alone) {
          // Whatever the checks said, or didn't: the user's to settle.
          tab.disk ??= "changed";
          tab.noticed = true;
        }
        // Rust's reason names the file, and says nothing was changed.
        this.note(tab, `${failed}: ${String(err)}`);
        this.publish();
        return false;
      }
      return reloaded;
    });
  }

  /** Destroy every tab's editor, when App unmounts. */
  close() {
    this.watcher.stop();
    for (const tab of this.tabs) {
      tab.gone = true;
      this.cancelReload(tab);
      this.keeper.remove(tab.id);
      tab.editor.destroy();
      tab.element.remove();
    }
    this.tabs = [];
    this.active = null;
  }
}

/** What a save did: whether it wrote, and what the status line says. */
interface Written {
  readonly wrote: boolean;
  /** Null once Save As has set it. */
  readonly status: string | null;
  /** Its tooltip, if it has more to say: a save's size. */
  readonly tip?: string;
}

/** What didn't happen when the question stopped `action`, for the status line. */
function stopped(action: string): string {
  if (action === CLOSE) return "The window stays open";
  if (action === CLOSE_TAB) return "The tab stays open";
  // One of the tab menu's closes of several tabs, stopped at this tab:
  // every tab after it is one it hadn't reached, or one it doesn't close.
  if (Object.values(CLOSE_TABS).includes(action))
    return `${action} stopped here: this tab and the tabs after it stay open`;
  return `${action} didn't go ahead`;
}

/**
 * Of `order`, the tabs as they were, the nearest still open to the right
 * of `from`, or else to its left: the tab that closing `from` alone would
 * leave active. Null if none of them is open.
 */
function nearestOpen(order: readonly Tab[], from: Tab | null): Tab | null {
  const at = from ? order.indexOf(from) : -1;
  return (
    order.slice(at + 1).find((tab) => !tab.gone) ??
    order
      .slice(0, Math.max(at, 0))
      .reverse()
      .find((tab) => !tab.gone) ??
    null
  );
}

/** Whether nothing in the page has the focus. */
function nothingFocused(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body;
}

/**
 * What the status line says about the last session's files that didn't
 * come back, each named, with why: `failed`. Empty if none.
 */
function sessionNote(failed: readonly string[], again = false): string {
  if (failed.length === 0) return "";
  const tabs = failed.length === 1 ? "1 tab" : `${failed.length} tabs`;
  return again
    ? `Couldn't bring back ${tabs} as the page loaded again: ${failed.join("; ")}`
    : `Couldn't reopen ${tabs} from last time: ${failed.join("; ")}`;
}

/** What a page that has gone says, if it says anything (`restoreTabsNow()`). */
const PAGE_GONE =
  "AnotherMD loaded this page again, and its tabs are in the page loaded since";

/**
 * What a page notes for the page loaded after it (Ctrl+R or F5, or
 * WebView2 starting its page again after a crash), in sessionStorage, which
 * that load keeps and a new start of the app doesn't have: the recovery
 * offers the start asked about and had answered, by Rust's numbers, so that
 * a page loaded again before the session came back doesn't ask about them
 * again. Never any text.
 */
const ANSWERED_KEY = "anothermd.answered-offers";

/**
 * And the closes the page had on their way to Rust as it went, which the
 * page loaded after it finishes (`DocumentController.noteCloses()`).
 */
const CLOSES_KEY = "anothermd.closes";

/** A close noted for the page loaded after this one (`CLOSES_KEY`). */
interface NotedClose {
  /** The id of the document it closes, as the page that noted it knew it. */
  id: number;
  /** Whether it was after Don't Save; if not, it had nothing unsaved. */
  discard: boolean;
}

/** The closes the page before this one noted (`CLOSES_KEY`), if any. */
function notedCloses(): NotedClose[] {
  return noted(CLOSES_KEY).filter(
    (close): close is NotedClose =>
      typeof close === "object" &&
      close !== null &&
      Number.isInteger((close as NotedClose).id) &&
      typeof (close as NotedClose).discard === "boolean",
  );
}

/** What is noted under `key`: none if nothing is, or it can't be read. */
function noted(key: string): unknown[] {
  try {
    const items: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

/** Note `items` under `key`, if sessionStorage lets it. */
function note(key: string, items: unknown[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Nothing noted: a page loaded again asks as if none had been.
  }
}

/** Forget what is noted under `key`. */
function unnote(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing to forget.
  }
}

/**
 * Bring `numbers` up to date with `tabs`: forget the tabs that have gone or
 * have a file now, and give each untitled tab without a number the lowest
 * one no other of its name (Untitled, or Recovered) has, in the order they
 * were opened.
 */
function numberUntitled(numbers: Map<Tab, number>, tabs: readonly Tab[]) {
  for (const tab of [...numbers.keys()])
    if (tab.gone || tab.path !== null || !tabs.includes(tab))
      numbers.delete(tab);
  const unnumbered = tabs
    .filter((tab) => tab.path === null && !numbers.has(tab))
    .sort((a, b) => a.key - b.key);
  for (const tab of unnumbered) {
    const taken = new Set(
      [...numbers]
        .filter(([other]) => other.recovered === tab.recovered)
        .map(([, number]) => number),
    );
    let number = 1;
    while (taken.has(number)) number += 1;
    numbers.set(tab, number);
  }
}

/** What the status line says of `count` tabs that came back with kept text. */
function unsavedNote(count: number): string {
  if (count === 0) return "";
  return `${count === 1 ? "1 tab" : `${count} tabs`} came back with unsaved changes`;
}

/**
 * What the status line says of the copies of kept text that weren't
 * restored, each named by Rust, with where it is: `reasons`. Empty if none.
 */
function damagedNote(reasons: readonly string[]): string {
  if (reasons.length === 0) return "";
  const copies =
    reasons.length === 1 ? "1 kept copy" : `${reasons.length} kept copies`;
  return `Couldn't restore ${copies} of unsaved changes: ${reasons.join("; ")}`;
}

/**
 * What a document that came back with kept text is called: its file, or
 * Untitled, or Recovered if the text came back without its file.
 */
function keptName(kept: KeptDocument): string {
  return kept.path ?? (kept.keptFor !== null ? RECOVERED : UNTITLED);
}

/**
 * What a tab that came back with its kept text says of its file, if Rust
 * couldn't read it to compare: its Save asks before writing over a file
 * that changed or went (Rust checks, src-tauri/src/save.rs). A file that
 * has changed or gone since the text was kept is said by the notice and
 * the marker instead, as for any tab, once the checks for outside
 * changes find it, at the first check. Or, of text that came back without
 * its file, in a Recovered
 * tab, which file it was kept for, and why it isn't that file's tab:
 * another tab has the file (`open`), or Rust's records don't confirm the
 * text is that file's still, as after a save the app didn't finish. First,
 * if the copy it came back from is in a folder Rust couldn't flush
 * (`unflushed`), that a power cut could still lose it, until it is kept
 * again.
 */
function keptNote(kept: KeptDocument, open: boolean): string {
  const note = keptFileNote(kept, open);
  if (kept.unflushed !== true) return note;
  const unflushed =
    "These unsaved changes are kept in a folder AnotherMD couldn't flush, so a power cut could still lose them. AnotherMD keeps them again, and asks about them before it closes if it still can't";
  return [unflushed, note].filter(Boolean).join(". ");
}

/**
 * `keptNote()`, but for what it says of a copy whose folder couldn't be
 * flushed: what became of the file, or why the text came back without it.
 */
function keptFileNote(kept: KeptDocument, open: boolean): string {
  if (kept.held === true) {
    const recovered =
      kept.keptFor === null
        ? ""
        : `. They were for ${kept.keptFor}, so they came back in a ${RECOVERED} tab: Save As starts at that file, and asks before replacing it`;
    return `These unsaved changes couldn't be kept on disk as the page loaded again, so AnotherMD holds them, keeps them once it can, and asks about them before it closes${recovered}`;
  }
  if (kept.keptFor !== null) {
    const why = open
      ? "which is open in another tab"
      : "but AnotherMD's records don't confirm they are still that file's";
    return `These unsaved changes were kept for ${kept.keptFor}, ${why}. They came back in a ${RECOVERED} tab: Save As starts at that file, and asks before replacing it`;
  }
  const path = kept.path ?? UNTITLED;
  if (kept.file === "unreadable")
    return `${path} couldn't be read to compare it with these unsaved changes: Save will ask if it has changed`;
  return "";
}

/** The last part of `path`, after its last `/` or `\`. */
function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** What Save asks when Rust finds `path` changed or gone. */
function conflictQuestion(path: string, conflict: Conflict): SafeQuestion {
  return conflict === "changed"
    ? {
        file: path,
        message:
          "This file has changed on disk since it was opened or last saved. Overwrite it with this document? The changes made on disk will be lost.",
        choices: [OVERWRITE, CANCEL],
        safe: CANCEL,
      }
    : {
        file: path,
        message:
          "This file is no longer on disk: it was moved or deleted after it was opened or last saved. Save it there anyway, or Save As somewhere else?",
        choices: [SAVE_ANYWAY, SAVE_AS, CANCEL],
        safe: CANCEL,
      };
}

/**
 * What the notice's Reload asks of a tab called `name` that has unsaved
 * changes.
 */
function reloadQuestion(name: string): SafeQuestion {
  return {
    message: `Reload ${name} from disk? This tab's unsaved changes will be replaced by the file's text.`,
    choices: [RELOAD, CANCEL],
    safe: CANCEL,
  };
}

/** What is asked about a recovery copy. */
/**
 * What the status line says of `file`, which `action` couldn't open as it
 * couldn't be read as text, but which has recovery copies.
 */
function unreadableNote(action: string, file: Unreadable): string {
  return `${action}: ${file.path} couldn't be read as text: ${file.unreadable}, so it wasn't opened, and nothing was changed. A save AnotherMD didn't finish may have left it so: a recovery copy of what it held before is kept`;
}

function recoveryQuestion(offer: RecoveryOffer): SafeQuestion {
  const when = new Date(offer.savedAt).toLocaleString();
  return {
    file: offer.path,
    message: `AnotherMD stopped part-way through saving this file, on ${when}, so it may hold only part of that save. A copy of the file as it was before the save was kept. Restore that copy over the file?`,
    choices: [RESTORE, DELETE_COPY, NOT_NOW],
    safe: NOT_NOW,
  };
}

/** Tells Rust whether a document is modified (`reporter()`). */
interface Reporter {
  /** The document is modified now, or isn't. */
  tell(modified: boolean): void;
  /**
   * The user chose Don't Save for the document as the window closes: Rust
   * removes its kept text up to its edit `edit`, an older copy included
   * (`discardUnsaved`, src-tauri/src/keep.rs), and has it as having no
   * unsaved changes. After the report on its way, if any. Rejects if Rust
   * refuses. If the window stays open after all, `tell()` says again what
   * the editor holds.
   */
  drop(edit: number): Promise<void>;
}

/**
 * Tells Rust whether document `id` is modified (src/files.ts,
 * `setModified`), for the window's title and for Rust's own close
 * (src-tauri/src/unsaved.rs). One call at a time: two calls in flight
 * could reach Rust in either order, leaving the earlier value in the
 * window title. While one is in flight, only the latest value is kept, and
 * sent after it if it differs from what Rust last heard. Rust starts each
 * document as `modified`: unmodified, but for one restored with its kept
 * unsaved text. A call Rust refuses, because the document has been closed
 * by then, is dropped. Id 0 is the test bridge's, which Rust never
 * numbered, so nothing is sent for it.
 *
 * A report removes no kept text, whatever it says (decided on
 * 2026-11-16): only `drop()` does, for Don't Save.
 */
function reporter(id: number, modified: boolean): Reporter {
  if (id === 0) return { tell() {}, drop: () => Promise.resolve() };
  // What Rust last heard.
  let told = modified;
  let wanted = modified;
  /** The call on its way, or the calls `send()` is making. */
  let sending: Promise<void> | null = null;
  async function send() {
    try {
      // After the edit that changed the flag is all in place.
      await Promise.resolve();
      while (told !== wanted) {
        const value = wanted;
        await setModified(id, value);
        told = value;
      }
    } catch {
      // Refused: its document has closed. Only a later report can matter.
    } finally {
      sending = null;
    }
  }
  return {
    tell(modified) {
      wanted = modified;
      sending ??= send();
    },
    async drop(edit) {
      while (sending) await sending;
      const dropping = discardUnsaved(id, edit).then(() => {
        told = false;
      });
      // Holds `send()` off until Rust has heard.
      const held = dropping.then(
        () => {},
        () => {},
      );
      sending = held;
      try {
        await dropping;
      } finally {
        if (sending === held) sending = null;
      }
    },
  };
}

/** The untitled tabs whose names show a number, each as `[id, number]`. */
type Numbered = readonly (readonly [id: number, number: number])[];

/**
 * Tells Rust which documents the tabs show, in order, which is active, and
 * the untitled ones' numbers (src/files.ts, `setTabs`), as `reporter()`
 * tells it whether one is modified: one call at a time, as two in flight
 * could reach Rust in either order and leave the older tabs, and the older
 * title. While one is in flight, only the latest tabs are kept, and sent
 * after it if they differ from what Rust last heard. Rust starts with no
 * tabs. A call Rust refuses, because a document in it has been closed by
 * then, is dropped: a later call has the tabs without it. The function
 * returned resolves once Rust has heard of the tabs given, or later ones,
 * or refused them.
 */
function tabsReporter(): (
  ids: readonly number[],
  active: number | null,
  numbered: Numbered,
) => Promise<void> {
  const key = (
    ids: readonly number[],
    active: number | null,
    numbered: Numbered,
  ) => {
    const numbers = numbered.map((pair) => pair.join(":")).join(",");
    return `${ids.join(",")}/${String(active)}/${numbers}`;
  };
  let told = key([], null, []);
  let wanted = {
    ids: [] as readonly number[],
    active: null as number | null,
    numbered: [] as Numbered,
  };
  // Whether `send()` is running, set and cleared in the same task as its
  // checks, so no change is left unsent between its last check and its end.
  let sending = false;
  let sent: Promise<void> = Promise.resolve();
  async function send() {
    try {
      for (;;) {
        const { ids, active, numbered } = wanted;
        const value = key(ids, active, numbered);
        if (value === told) return;
        try {
          await setTabs(ids, active, numbered);
        } catch {
          // Refused: Rust keeps the tabs it last heard of, until the next
          // change.
        }
        told = value;
      }
    } finally {
      sending = false;
    }
  }
  return (ids, active, numbered) => {
    wanted = { ids, active, numbered };
    if (!sending) {
      sending = true;
      sent = send();
    }
    return sent;
  };
}

/**
 * Close document `id` in Rust, which forgets it: one no tab shows, so
 * nobody can be asked about it. Its kept copy, if it has one, is left for
 * the next start (`closeDocument`, with `leave`). If Rust refuses (it
 * isn't open), there is nothing to close.
 */
async function forget(id: number) {
  await closeDocument(id, "leave").catch(() => {});
}

/** `controller`'s state, re-rendering the component when it changes. */
export function useDocumentState(controller: DocumentController): DocumentState {
  return useSyncExternalStore(controller.subscribe, controller.getState);
}
