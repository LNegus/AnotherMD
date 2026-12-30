import { Channel } from "@tauri-apps/api/core";

import { call } from "./ipc.ts";
import type { Page } from "./export/page.ts";

/**
 * The app's file access: nine of the ten Rust commands in
 * src-tauri/src/document.rs. None takes a path. Rust shows the dialogs and
 * remembers the path the user picked, so the webview can't name a file to
 * read or overwrite, and it names documents by the ids Rust gave it, and
 * recovery copies by numbers Rust gave out. The tenth, `image_file`, is
 * for a document's images (src/images.ts).
 *
 * Rust keeps every document opened, or started with New, until it is
 * closed (`closeDocument`), each with its own file, save check, unsaved
 * flag and images. Opening a file a document has open already gives
 * that document back (`AlreadyOpen`), reading nothing. `setTabs` tells Rust
 * which documents the tabs show, and which is active: the window title is
 * that one's.
 *
 * And asking before unsaved changes are dropped: the three commands
 * in src-tauri/src/unsaved.rs. Rust asks the question in its own dialog,
 * and tells the webview when the user asks to close the window or quit.
 *
 * And opening a file passed to the app: `open_passed`, in
 * src-tauri/src/passed.rs. Rust keeps each file passed on the command
 * line, by the OS, or by a second launch of the app, and tells the
 * webview about it by a number.
 *
 * And the session and the recently closed tabs: the two commands in
 * src-tauri/src/session.rs. Rust keeps the tabs' files for the next start,
 * and the files of the tabs closed while it runs, and reopens them from
 * its own records: the webview names no path.
 *
 * And each tab's unsaved text, kept as it's typed: `keepUnsaved`, in
 * src-tauri/src/keep.rs. Rust keeps a document's text in a copy in the
 * app's private folder, and gives it back with its tab at the next start
 * (`restoreSession`). src/keep.ts decides when to keep it. Each keep, Save
 * and Save As carries the webview's number for the edit whose text it has,
 * so that one arriving late never leaves older text kept (`edit`). Rust
 * removes a copy only once the user has settled its text, or a read of
 * its file has just found the text there: a Save or
 * Save As that wrote it, Don't Save (`closeDocument` with `discard`,
 * `discardUnsaved`), a close of a tab with nothing unsaved whose file
 * still holds its text (`closeDocument` with `unchanged`), and, at the
 * next start, a copy its file holds. Nothing else removes one: not
 * `setModified`, nor `reloadDocument`.
 *
 * And outside changes: the commands in src-tauri/src/watch.rs.
 * Rust checks the open documents' own files for changes other programs
 * have made (`checkFiles`), and reloads a document from its own file by its
 * id (`reloadDocument`). src/watch.ts decides when to check. A
 * reload nobody asked for is made only while the file has stayed there
 * since the document was last loaded or saved.
 *
 * And HTML export: `exportHtml`, in src-tauri/src/export.rs. The webview
 * renders a document's HTML (src/export/) and sends it by the document's
 * id; Rust asks where to save it in its own dialog, puts the document's
 * local images inside it and writes it. No path goes to Rust, and the one
 * that comes back is for display.
 *
 * And PDF export and Print…: `exportPdf` and `printExport`, in
 * src-tauri/src/pdf.rs. Both print the page the webview itself shows in
 * print, which src/export/print.ts fills with a tab's export first; call
 * them through that module, not from here. Neither sends a path.
 *
 * And Reveal in File Explorer: `revealDocument`, in
 * src-tauri/src/reveal.rs. Rust shows a document's own file in its
 * folder, by the document's id, on Windows.
 */

/** A document Rust has added: by Open, or by New. */
export interface LoadedDocument {
  /**
   * Which document this is. Saving its contents, reporting its unsaved
   * changes, asking about them, its images and closing it must pass it
   * back, and Rust refuses each once it has been closed. Save As keeps it.
   * Rust never gives an id twice.
   */
  id: number;
  /** Its file, for display only; nothing sends it back to Rust. Null while untitled. */
  path: string | null;
  /** The file's bytes as UTF-8, unchanged; empty for New. */
  contents: string;
  /**
   * Recovery copies of the file that a save stopped part-way left behind,
   * to offer to restore (`resolveRecovery`). Empty for most opens.
   */
  recovery: readonly RecoveryOffer[];
}

/**
 * A recovery copy (src-tauri/src/recovery.rs): the bytes a file held before
 * a save that the app didn't finish, kept in the app's own folder.
 */
export interface RecoveryOffer {
  /** What `resolveRecovery` takes back. */
  id: number;
  /** The file the copy is of, for display only. */
  path: string;
  /** When that save began, in milliseconds since 1970. */
  savedAt: number;
}

/**
 * A file Rust has open already, as document `alreadyOpen` (by `path`, for
 * display only): one tab per file. Nothing was read, and that document is
 * as it was. From `resolveRecovery`, nothing was restored either: the copy
 * is still on offer, to be answered again once that document has closed.
 */
export interface AlreadyOpen {
  alreadyOpen: number;
  path: string;
}

/**
 * A file that couldn't be read as text, but has recovery copies, to offer
 * as an open of a readable file does: a save cut off part-way can
 * leave a file so. No document was added, and nothing was written.
 */
export interface Unreadable {
  /** Why it couldn't be read: "not valid UTF-8 (…)". */
  unreadable: string;
  /** The file, for display only. */
  path: string;
  recovery: readonly RecoveryOffer[];
}

/**
 * What an open gives: a new document, the one that has its file, or, for a
 * file that couldn't be read, its recovery copies.
 */
export type Loaded = LoadedDocument | AlreadyOpen | Unreadable;

/** An open as Rust's commands reply (`Opened` in src-tauri/src/document.rs). */
export type Opened =
  | {
      kind: "opened";
      id: number;
      path: string;
      contents: string;
      recovery: RecoveryOffer[];
    }
  | { kind: "alreadyOpen"; id: number; path: string }
  | {
      kind: "unreadable";
      path: string;
      reason: string;
      recovery: RecoveryOffer[];
    };

export function loaded(opened: Opened): Loaded {
  if (opened.kind === "alreadyOpen")
    return { alreadyOpen: opened.id, path: opened.path };
  if (opened.kind === "unreadable") {
    const { path, reason, recovery } = opened;
    return { unreadable: reason, path, recovery };
  }
  const { id, path, contents, recovery } = opened;
  return { id, path, contents, recovery };
}

/**
 * Show the open dialog, and open the file picked: a new document, or the
 * one that has it open already, or, for a file that couldn't be read as
 * text but has recovery copies, those (`Unreadable`). `null` if the user
 * cancelled.
 */
export async function openFile(): Promise<Loaded | null> {
  const picked = await call<Opened | null>("open_file");
  return picked && loaded(picked);
}

/** New: Rust adds an empty, untitled document. */
export async function newFile(): Promise<LoadedDocument> {
  const id = await call<number>("new_file");
  return { id, path: null, contents: "", recovery: [] };
}

/**
 * Why Save wrote nothing: the file has changed since it was opened or last
 * saved, or is gone.
 */
export type Conflict = "changed" | "deleted";

/**
 * Write `contents`, taken from document `id`, to its file unchanged.
 * Resolves to the number of bytes written, or, writing nothing, to the
 * conflict found: the file changed or deleted since it was opened or last
 * saved. Called again with `overwrite`, once the user agrees, it writes over
 * what it found then, making the file again if it was gone, but not over a
 * newer change. Rejects, writing nothing, if the document has been closed,
 * if it is untitled, or if the write fails, which leaves the file as it
 * was.
 *
 * `edit` is the document's edit number for `contents` (src/keep.ts). Once
 * they are written, Rust removes the document's kept unsaved text unless it
 * is of a later edit, and keeps nothing older from then on. Kept text of a
 * later edit stays, kept from then on for the file as this save left it.
 * Without `edit`, the kept text goes whatever it holds.
 *
 * Before it writes anything, Rust marks the document's kept text as no
 * longer that of the file it was kept for, since the save changes what that
 * means. If it can't, it rejects, saying so, having written and changed
 * nothing: saving again is safe.
 */
export function saveFile(
  id: number,
  contents: string,
  overwrite = false,
  edit?: number,
): Promise<number | Conflict> {
  return call<number | Conflict>("save_file", {
    openId: id,
    contents,
    overwrite,
    ...numbered(edit),
  });
}

/**
 * `edit`, a document's edit number (src/keep.ts), as the commands that take
 * one have it: an optional `edit` argument. Without it, the arguments are
 * as they were before unsaved text was kept.
 */
function numbered(edit: number | undefined): { edit?: number } {
  return edit === undefined ? {} : { edit };
}

/** What Save As wrote. */
export interface SavedAs {
  bytes: number;
  /** The document's file from now on, for display only. */
  path: string;
}

/**
 * Show the save dialog and write `contents`, taken from document `id`, to
 * the file picked, unchanged; from then on, `saveFile` writes there. `null`
 * if the user cancelled, which writes and changes nothing. Rejects, writing
 * nothing, as `saveFile` does, apart from untitled documents, which it is
 * for, and if another document has the file picked open. `edit` is as for
 * `saveFile`.
 */
export async function saveFileAs(
  id: number,
  contents: string,
  edit?: number,
): Promise<SavedAs | null> {
  const saved = await call<[number, string] | null>("save_file_as", {
    openId: id,
    contents,
    ...numbered(edit),
  });
  return saved && { bytes: saved[0], path: saved[1] };
}

/**
 * Tell Rust whether document `id` has unsaved changes. Rust titles the
 * window with it while it is the active tab, and goes by it when it must
 * decide alone whether closing the window or quitting drops anything.
 * Rejects if the document has been closed.
 *
 * That is all it does: with none again (an undo back to the saved text),
 * the document's kept unsaved text stays where it is.
 */
export function setModified(id: number, modified: boolean): Promise<void> {
  return call<void>("set_modified", { openId: id, modified });
}

/**
 * The user chose Don't Save for document `id` as the window closes: Rust
 * removes its kept unsaved text, unless that is of a later edit than
 * `edit`, the document's edit number for the text they were asked about
 * (src/keep.ts), and records that it has no unsaved changes. The document
 * stays open, so the next start brings its tab back from its file. Rejects
 * if the document has been closed.
 */
export function discardUnsaved(id: number, edit: number): Promise<void> {
  return call<void>("set_modified", {
    openId: id,
    modified: false,
    discard: edit,
  });
}

/**
 * How a document closes (`closeDocument`): what is known of its text,
 * which decides what becomes of its kept unsaved text.
 * - `discard`: the user chose Don't Save for it. The kept text goes.
 * - `{ unchanged: text }`: it has nothing unsaved, and nobody was asked.
 *   `text` is what its tab holds at that moment. Rust reads its file
 *   then, and compares the file's bytes with that text, byte for byte,
 *   never by a length and a checksum (decided on 2026-11-18).
 *   If they are the same, it closes, and the kept text goes. If the file
 *   holds other bytes, has gone or can't be read, it doesn't close, and
 *   nothing changes: its text may be nowhere else. Nor does it close, with
 *   nothing read, if the file has gone at any look since the document was
 *   last loaded or saved, whatever is at its path by now: a check's reply
 *   that told it gone may not have been heard yet. An untitled document
 *   has no file to read: it closes only if `text` is empty.
 * - `leave`: no tab shows it, so nobody can be asked. It closes, and its
 *   kept text stays, for the next start.
 */
export type CloseAs = "discard" | { unchanged: string } | "leave";

/**
 * Close document `id`, as `how` says: Rust forgets its file, its save
 * check, its flag and its images, which stop loading, and refuses `id`
 * from then on. Asks nothing: ask about unsaved changes first. Resolves to
 * whether it closed: `false` only for `unchanged`, when its file doesn't
 * hold the tab's text (it holds other bytes, has gone or can't be read),
 * or has gone since it was last loaded or saved, or the document is
 * untitled and its tab isn't empty, and then nothing has changed. Rejects
 * if it isn't open.
 */
export function closeDocument(id: number, how: CloseAs): Promise<boolean> {
  return call<boolean>("close_document", { openId: id, how });
}

/**
 * Tell Rust which documents the tabs show, `ids`, in order, and which one
 * is active, which must be one of them, or null with no tabs, and
 * `numbered`, each untitled tab whose name shows a number, with it:
 * `[7, 2]` for `Untitled 2`. Rust titles the window for the active one:
 * `• name — AnotherMD` while it has unsaved changes, or `AnotherMD` with
 * none; the name, and the one its questions about unsaved changes give, is
 * as the tab bar has it. Rejects, changing nothing, an id that isn't open
 * or is given twice, or a number for a document that isn't one of the tabs
 * or is numbered twice.
 */
export function setTabs(
  ids: readonly number[],
  active: number | null,
  numbered: readonly (readonly [id: number, number: number])[],
): Promise<void> {
  return call<void>("set_tabs", { ids, active, numbered });
}

/**
 * The recovery copies saves have left behind, for every file: asked once,
 * as the app starts. Copies the same as their file are removed unasked.
 */
export function recoveryOffers(): Promise<RecoveryOffer[]> {
  return call<RecoveryOffer[]>("recovery_offers");
}

/**
 * The user's answer to recovery offer `id`: `restore` puts the copy back
 * into its file and opens it, resolving to it; otherwise the copy is
 * removed, resolving to null. If a document has the file open, nothing is
 * restored: it resolves to that document (`AlreadyOpen`), and the copy is
 * still on offer once that document has closed.
 */
export async function resolveRecovery(
  id: number,
  restore: boolean,
): Promise<Loaded | null> {
  const opened = await call<Opened | null>("resolve_recovery", {
    offer: id,
    restore,
  });
  return opened && loaded(opened);
}

/**
 * Open a file passed to AnotherMD (src-tauri/src/passed.rs): on the
 * command line, by the OS through the file association for `.md` and
 * `.markdown`, or by a second launch of the app, which hands its file to
 * the one running. Rust keeps its path. `request` is the number of
 * the `open` notice that told of it; without one, as the app starts, it is
 * the first file no notice has told of. `null` if there is no such file:
 * none was passed, or it has been opened already. Rejects, saying why, if
 * the file can't be read.
 */
export async function openPassed(request?: number): Promise<Loaded | null> {
  const opened = await call<Opened | null>("open_passed", {
    request: request ?? null,
  });
  return opened && loaded(opened);
}

/** What the user chose when asked about unsaved changes (`askToSave`). */
export type SaveChoice = "save" | "discard" | "cancel";

/**
 * Ask whether to save document `id`'s unsaved changes before they are
 * dropped: Rust's native dialog, naming that document, with Save, Don't
 * Save and Cancel. Resolves to the answer; closing the dialog is Cancel.
 * Rejects, asking nothing, if the document has been closed. `number` is
 * the number its tab's name shows while it is untitled (2 for `Untitled
 * 2`), if any, so that the question names it as the tab bar does even
 * before Rust has heard the tabs' numbers (`setTabs`).
 */
export function askToSave(id: number, number?: number): Promise<SaveChoice> {
  return call<SaveChoice>("ask_to_save", {
    openId: id,
    number: number ?? null,
  });
}

/**
 * What Rust tells the webview (src-tauri/src/unsaved.rs, `Notice`):
 * - `close`: the user asked to close the window, or to quit. Answer it with
 *   `answerClose`, once any unsaved changes have been asked about. With
 *   `update`, it is an update's (`installUpdate`): answered the same way,
 *   and if the answer says close, the update's installer starts in place
 *   of the window only closing.
 * - `open`: a file was passed to AnotherMD (src-tauri/src/passed.rs), by
 *   the OS or by a second launch of the app. Open it with `openPassed`,
 *   giving `request` back. Rust keeps its path.
 * - `trouble`: one of Rust's own records couldn't be written: which
 *   tabs are open, or a tab's kept unsaved text written again or removed.
 *   `message` says which, why and what it means, for the status line. No
 *   file or text of the user's is affected, and each trouble is told once.
 * - `update`: an update's installer is downloading (`installUpdate`):
 *   `received` bytes so far, of `total`, or null if the server didn't say.
 *   At most about ten a second, and once at the end.
 * - `maximise`: how to draw the title bar's Maximise button
 *   (src/WindowButtons.tsx): on Windows 11, Rust's own window over it takes
 *   the pointer, for snap layouts, so the page can't see it there.
 * - `question`: whether one of Rust's own questions about closing is `up`
 *   (Close Without Saving, or Cancel): one it asks with no word from this
 *   side, at a second request to close while this side hasn't answered
 *   the first, or in place of closing on text this side didn't ask about.
 *   Sent as one shows and as one is answered, and when the channel is
 *   given while one is up. Not when the answer closes the window.
 */
export type Notice =
  | { kind: "close"; request: number; update?: true }
  | { kind: "open"; request: number }
  | { kind: "trouble"; message: string }
  | { kind: "update"; received: number; total: number | null }
  | { kind: "maximise"; look: MaximiseLook }
  | { kind: "question"; up: boolean };

/** How the Maximise button is drawn, as Rust's window over it sees the pointer. */
export type MaximiseLook = "rest" | "hover" | "pressed";

/**
 * From now on, Rust's notices go to `onNotice`, through a channel, which
 * needs no event permission. Once, as the app starts.
 */
export async function listenForNotices(
  onNotice: (notice: Notice) => void,
): Promise<void> {
  await call<void>("notices", { channel: new Channel<Notice>(onNotice) });
}

/**
 * Answer close request `request` (a `close` notice): `close` to close the
 * window now, nothing being unsaved, or the user having saved or chosen not
 * to; otherwise it stays open. Resolves to whether Rust is closing it,
 * which it isn't for an answer to any request but the one waiting, or, as
 * the window goes, never resolves.
 */
export function answerClose(request: number, close: boolean): Promise<boolean> {
  return call<boolean>("answer_close", { request, close });
}

/** The app's one window's label (src-tauri/src/unsaved.rs, `WINDOW`). */
const WINDOW = "main";

/**
 * Ask to close the window, exactly as its own close button does (File >
 * Exit): Tauri's `close`, the window's one `core:window:`
 * permission (`allow-close`). Rust stops the request as it stops the
 * button's (src-tauri/src/unsaved.rs), and tells the page with a `close`
 * notice, so unsaved changes are asked about, and every tab is kept for
 * the next start, before the window closes, if it does. Never Tauri's
 * `destroy`, which closes without asking, and which the window has no
 * permission for. Resolves once Rust has the request.
 */
export function closeWindow(): Promise<void> {
  return call<void>("plugin:window|close", { label: WINDOW });
}

// The title bar's other buttons, on Windows (src/WindowButtons.tsx),
// each with one of Tauri's own single permissions (capabilities/main.json).

/** Minimise the window: Tauri's `minimize` (`allow-minimize`). */
export function minimiseWindow(): Promise<void> {
  return call<void>("plugin:window|minimize", { label: WINDOW });
}

/**
 * Maximise the window, or restore it if it is maximised: Tauri's
 * `toggle_maximize` (`allow-toggle-maximize`).
 */
export function toggleMaximiseWindow(): Promise<void> {
  return call<void>("plugin:window|toggle_maximize", { label: WINDOW });
}

/** Whether the window is maximised: Tauri's `is_maximized` (`allow-is-maximized`). */
export function isWindowMaximised(): Promise<boolean> {
  return call<boolean>("plugin:window|is_maximized", { label: WINDOW });
}

/**
 * Open the window's system menu (Restore, Move, Size, Minimise, Maximise
 * and Close), as Windows' own title bar does: at the pointer, for a
 * right-click, or under the title bar's left end, for Alt+Space
 * (src-tauri/src/title_bar.rs). Windows carries out the choice; Close
 * asks to close the window as its X does.
 */
export function showSystemMenu(place: "pointer" | "caption"): Promise<void> {
  return call<void>("show_system_menu", { place });
}

/** A file the last session had open that Rust couldn't open again. */
export interface UnopenedFile {
  /** Its path, for display only. */
  path: string;
  /** Why: gone, unreadable or not UTF-8, as a sentence that names it. */
  reason: string;
}

/**
 * What a kept document's file holds now, compared with what it held
 * when its text was kept: the same, something else (Save asks first, as for
 * any file changed outside the app), nothing (moved or deleted; Save asks
 * too), or it couldn't be read. Rust only read it: nothing was written.
 * This is about the file on disk, not the tab: the tab has unsaved changes
 * whichever it is.
 */
export type KeptFile = "unchanged" | "changed" | "gone" | "unreadable";

/**
 * A tab that came back with its kept unsaved text
 * (src-tauri/src/keep.rs): always a document with unsaved changes, which
 * Rust has as modified already. Its text's copy stays until it is saved,
 * the user chooses Don't Save for it, or its file, read as its tab closes
 * with nothing unsaved or at the next start, holds that text byte for
 * byte. Having no unsaved changes again (an undo back to the saved text,
 * a reload) removes nothing
 * (src-tauri/src/document.rs, `Documents::remove_copy`).
 */
export interface KeptDocument {
  id: number;
  /** Its file, for display only. Null if it is untitled. */
  path: string | null;
  /** Its text: the unsaved text kept, exactly. */
  contents: string;
  /** For a document with a file: what the file holds now. */
  file: KeptFile | null;
  /**
   * The file the text was kept for, for display only, when it came back
   * untitled, as a Recovered tab (Rust calls it Recovered in the window's
   * title and in its questions): another tab has that file open, or Rust's
   * records don't confirm that the text is still that file's (its copy
   * was marked as no longer the file's when a save began, as after a crash
   * part-way through one, or there was a session, and it didn't name it
   * for a tab with that file). Save then needs Save As, which starts at
   * this file and asks before replacing it, so the text reaches a file
   * only where the user picks.
   */
  keptFor: string | null;
  /**
   * Whether its text is on no disk: Rust held it, as no keep
   * could write it, and it couldn't be written either as this page took
   * the documents over. Rust holds it on, in this tab's document, which is
   * kept as a tab whose keep failed is: its text, as no copy has it, is
   * kept after its pause, and a close asks about it if that still can't
   * be done. Missing for text that was kept.
   */
  held?: boolean;
  /**
   * Whether its text came back from a copy whose folder couldn't be
   * flushed since the copy was written, even as this page took the
   * documents over: it reads back, but a power cut could still
   * take it. The tab is kept as for `held`: after its pause, which writes
   * the copy whole and flushes the folder, and a close asks about it if
   * that still can't be done. Missing for text safely kept.
   */
  unflushed?: boolean;
  /**
   * For a document with a file: the file's recovery copies, to offer to
   * restore, as an open gives them (`LoadedDocument.recovery`). Empty for
   * most, and always as a page takes the documents over.
   */
  recovery: readonly RecoveryOffer[];
}

/** A copy of kept text that isn't whole, which Rust left where it is. */
export interface DamagedCopy {
  /** Where it is, for display only. */
  path: string;
  /** Why it wasn't restored, as a sentence that names it. */
  reason: string;
}

/** The last session's tabs, as `restoreSession` reopened them. */
export interface RestoredSession {
  /**
   * Each file opened, in tab order, each document once: a new one, or the
   * one that has the file open already, opened since the app started. Not
   * the tabs that came back with kept text (`kept`). Never a file that
   * couldn't be read, which is among `failed`.
   */
  opened: (LoadedDocument | AlreadyOpen)[];
  /** Each file that couldn't be opened, in tab order. */
  failed: UnopenedFile[];
  /**
   * The document to make the active tab, of those in `opened`: the last
   * session's active one, or, if it didn't come back there, the nearest
   * after it that did, or else before it. Null if none came back, or none
   * was active.
   */
  active: number | null;
  /**
   * Each tab that came back with its kept unsaved text: the
   * session's, in tab order, then copies the session didn't vouch for,
   * untitled; but with no session, a copy still marked as its file's
   * comes back as that file's.
   */
  kept: KeptDocument[];
  /**
   * Every tab that came back, `opened` and `kept` alike, by id, each once,
   * in tab order: the session's, then copies the session didn't vouch for.
   */
  tabs: number[];
  /** The active tab of all of `tabs`, as `active` is of `opened`. */
  activeTab: number | null;
  /** Copies of kept text that aren't whole: not restored, not removed. */
  damaged: DamagedCopy[];
  /**
   * Whether this page has been loaded again (Ctrl+R, or WebView2 starting
   * its page again after a crash) while Rust kept running, and took the
   * documents over from the page before it: then the tabs are those
   * documents, brought back from disk as a start brings back a session.
   * Missing from older replies.
   */
  again?: boolean;
  /**
   * Whether Rust took this page for one that has gone (a page loaded since
   * has taken the documents over), and so gave it nothing. Missing from
   * older replies.
   */
  gone?: boolean;
  /**
   * For a page loaded again (`again`): each tab that came back from a
   * document a page that has gone had, by its id, with every id that
   * document had under those pages, oldest first. Missing when there are
   * none, and from older replies.
   */
  previous?: { id: number; was: number[] }[];
}

/**
 * Reopen the files the tabs had open when AnotherMD last ran, in tab order,
 * from Rust's record of them (src-tauri/src/session.rs), and the unsaved
 * text Rust kept for them, and for untitled tabs, after a normal
 * close or a crash alike. They don't become the most recent files, and
 * nothing is written to them. Until Rust has answered, it leaves the record
 * of the last session as it is; from then on, each change to the tabs
 * saves it.
 *
 * A page loaded again, with Rust still running, takes the documents the
 * page before it had over (`again`): Rust brings them back from disk, as
 * a start brings back the last session, from their files and their kept
 * copies, each under a new id, once every keep, save, reload and close the
 * page before it sent has ended. Rust knows the page by the generation it
 * sends with every request (src/ipc.ts): a page that has gone, whose ask
 * reaches Rust late, gets nothing (`gone`).
 */
export async function restoreSession(): Promise<RestoredSession> {
  const restored = await call<
    Omit<RestoredSession, "opened"> & { opened: Opened[] }
  >("restore_session");
  const opened: (LoadedDocument | AlreadyOpen)[] = [];
  for (const one of restored.opened) {
    const document = loaded(one);
    if (!("unreadable" in document)) opened.push(document);
  }
  return { ...restored, opened };
}

/** A closed tab's file, reopened by `reopenClosed`. */
export interface Reopened {
  /** The id its document had until it was closed: where its tab was. */
  closed: number;
  /**
   * The new document for the file, or the one that has it open again
   * (`AlreadyOpen`), which read nothing, or, for a file that couldn't be
   * read, its recovery copies (`Unreadable`).
   */
  document: Loaded;
}

/**
 * Reopen the most recently closed file, as a new document, and take it off
 * Rust's list of closed files, which keeps the last 20 closed since
 * AnotherMD started. If a document has the file open again, it is given
 * back (`AlreadyOpen`), and the file is off the list all the same. Files
 * that have gone are skipped and dropped. Null if there is none left.
 * Rejects, saying why, if the file is there but can't be opened; it is
 * taken off the list all the same, so the next call goes further back.
 */
export async function reopenClosed(): Promise<Reopened | null> {
  const reopened = await call<(Opened & { closed: number }) | null>(
    "reopen_closed",
  );
  if (!reopened) return null;
  return { closed: reopened.closed, document: loaded(reopened) };
}

/**
 * The headers `keep_unsaved` takes the document and its edit number in, and
 * the one that says the page sent it as it went.
 */
export const KEEP_HEADERS = {
  document: "anothermd-document",
  edit: "anothermd-edit",
  leaving: "anothermd-leaving",
} as const;

/**
 * Keep document `id`'s unsaved text, `bytes` (its editor's text, encoded as
 * UTF-8, line endings as they are), as of its edit `edit` (src/keep.ts), in
 * Rust's private folder (src-tauri/src/keep.rs). Sent as the request's raw
 * body, not as JSON, so a large document costs no string escaping. Resolves
 * to `true` once the copy is on disk, or `false` if nothing needed keeping:
 * the copy, or the file, has the text of that edit or a later one already.
 * Rejects, saying why, if the document has been closed or the text can't
 * be kept; Rust then kept nothing new, and an earlier copy is still there.
 * Rejects too if the copy was written but its folder couldn't be flushed,
 * so that a power cut could still lose it: Rust then has the new copy, and
 * wants a keep of the same edit again.
 *
 * `leaving` as the page goes (src/keep.ts, `Keeper.leave()`): then Rust
 * keeps the text even if it has nothing unsaved, so that a page loaded
 * again brings it back from disk, should its file go first; and Rust holds
 * text it couldn't write, until it can (src-tauri/src/keep.rs).
 */
export function keepUnsaved(
  id: number,
  edit: number,
  bytes: Uint8Array,
  leaving = false,
): Promise<boolean> {
  return call<boolean>("keep_unsaved", bytes, {
    [KEEP_HEADERS.document]: String(id),
    [KEEP_HEADERS.edit]: String(edit),
    ...(leaving ? { [KEEP_HEADERS.leaving]: "1" } : {}),
  });
}

/**
 * What a check found has become of a document's file since a reply last
 * named it (src-tauri/src/watch.rs):
 * - `changed`: it holds other bytes than the document was opened, last
 *   saved or reloaded with, which Save checks it still holds, and other
 *   bytes than a reply last said. Save asks before writing over them.
 * - `gone`: nothing is at its path, at both of the check's looks, 100 ms
 *   apart: moved, renamed or deleted. Save asks before making it again.
 * - `unchanged`: after a reply said `changed` or `gone`, it holds the
 *   document's bytes again.
 */
export type FileDisk = "changed" | "gone" | "unchanged";

/** A document whose file has moved to a new state (`checkFiles`). */
export interface FileChange {
  id: number;
  disk: FileDisk;
  /**
   * How many of the document's own saves, Save As and reloads had
   * succeeded in Rust when the check recorded this: it is what the file
   * held after that many, and before the next. A check's reply and a
   * save's or a reload's arrive in either order, whichever Rust did first,
   * so a caller that counts those that have answered knows by this whether
   * the change is from before one of them (no longer so: Rust counts the
   * file as unchanged after each) or from after one whose answer is still
   * on its way.
   */
  after: number;
}

/**
 * Check every open document's file for changes other programs have made
 * since it was opened, last saved or reloaded. Resolves to each document
 * whose file has moved to a new state since a reply last named it, in the
 * order the documents were opened: empty if none has. Each state is told
 * once: the same bytes again aren't, other bytes are. The app's own Save,
 * Save As, recovery restore and `reloadDocument` are never told, and leave
 * the document counting as unchanged without saying so. A file that's
 * there but can't be read just now isn't told; the next check tries again.
 * A document restored with kept unsaved text is checked against what its
 * file held when the text was kept, from its first check.
 *
 * Rust reads each file's metadata, and the file whole only if that has
 * changed since its last look, holding no file open, with no lock that
 * would stop typing, saving, keeping or closing meanwhile, so a slow drive
 * delays only the checks. A call made while a check runs waits for it, then
 * checks: ask again only once the last call has answered.
 */
export function checkFiles(): Promise<FileChange[]> {
  return call<FileChange[]>("check_files");
}

/**
 * What `reloadDocument` resolves to: the file's `text`, or, with nothing
 * reloaded and nothing changed, why the file counts as `gone`.
 */
export type Reloaded = { readonly text: string } | { readonly gone: string };

/**
 * Reload document `id` from its file: resolves to its `text`, the file's
 * bytes as UTF-8, unchanged, line endings kept, as an open gives them. From
 * then on Rust holds them as a save would leave the document: Save checks
 * the file against them, its images follow them, and it counts as
 * unchanged, which no check tells. Its kept unsaved text stays, whatever
 * it holds, kept from then on for the file as reloaded: a reload removes
 * none, and the reloaded text is kept in its place by the next keep
 * (src/keep.ts). Rust doesn't change the
 * document's unsaved flag: report it (`setModified`) once the tab has the
 * text. Neither the recent files nor the tabs change.
 *
 * Resolves to `gone`, with the reason, and nothing changed, if nothing is
 * at the file's path. `alone` says the reload is one nobody asked for, of
 * a tab with no unsaved changes: then it resolves to `gone` too, reading
 * nothing, if the file has gone at any time since the document was last
 * loaded or saved, whatever is at its path now (decided on
 * 2026-11-16). Either way the tab's text may be nowhere else: it counts
 * as unsaved from then on.
 *
 * Rejects, saying why, with nothing changed (what Save checks, the kept
 * text and the images are as they were), if the file can't be read or
 * isn't UTF-8, if the document is untitled or has been closed, or if
 * Rust couldn't first mark its kept text as no longer that of the file as
 * it was kept (reloading again is safe).
 */
export function reloadDocument(id: number, alone: boolean): Promise<Reloaded> {
  return call<Reloaded>("reload_document", { openId: id, alone });
}

/**
 * Reveal in File Explorer (the tab menu's): Rust opens the folder of
 * document `id`'s file in File Explorer, with the file selected. The
 * document is named by its id, never its path: Rust takes the path it
 * holds. It opens nothing else, and reads, writes or changes no file.
 * Resolves once the shell has been asked. Rejects, saying why, with
 * nothing changed, if the document is untitled or has been closed, if its
 * file isn't at its path any more (moved or deleted, or a folder in its
 * place), or if the shell couldn't show it. Windows only: on macOS and
 * Linux it rejects at once, and the tab menu doesn't offer it.
 */
export function revealDocument(id: number): Promise<void> {
  return call<void>("reveal_document", { openId: id });
}

/** An image an export left as the document has it (`exportHtml`). */
export interface LeftImage {
  /** Its source, as the document has it and as it was sent. */
  source: string;
  /**
   * Why it didn't go inside the file, as a sentence that names it: the
   * document may not load it (it isn't linked from the document as last
   * saved, nor in its folder, or it is hidden or behind a link), it is
   * missing, isn't an image file, can't be read or is over 20 MB, or the
   * document is untitled, so it has no folder to find it in.
   */
  why: string;
}

/** What `exportHtml` wrote. */
export interface ExportedHtml {
  /** The file written, for display only; nothing sends it back to Rust. */
  path: string;
  /** How many bytes it holds. */
  bytes: number;
  /**
   * How many images went inside the file, as `data:` URIs: counted once
   * for each place an image is shown.
   */
  embedded: number;
  /**
   * The images left as written, each source once, in the order they first
   * come in `images`.
   */
  left: LeftImage[];
}

/**
 * Export document `id` as an HTML file. `chunks` are the file's HTML, in
 * pieces, and `images` are the local images' sources as the document has
 * them (what the editor gives src/images.ts): Rust writes `chunks[0]`,
 * then `images[0]`, then `chunks[1]`, and so on, so there must be exactly
 * one more chunk than images. Each image goes where the value of a quoted
 * `src` attribute goes: `chunks[i]` ends with `src="` and `chunks[i + 1]`
 * starts with the closing `"`. Send only local images this way; a remote
 * one (`https:`) stays in its chunk.
 *
 * Rust shows its save dialog, filtered to `.html` and `.htm`, suggesting
 * the document's name with `.html` in its folder (`Untitled.html` for an
 * untitled one); the dialog asks before replacing a file. `null` if the
 * user cancelled, which reads and writes nothing. Otherwise each image the
 * document may load, by the rules its images load by in the app
 * (src-tauri/src/images.rs: one it links to as last saved, or one in its
 * folder), goes inside the file as a `data:` URI with its content type.
 * Any other keeps its source, escaped for the attribute (`&`, `"`, `'`,
 * `<` and `>`), and is named in `left` with the reason: the export is
 * written all the same. An untitled document has no folder, so all its
 * images are left.
 *
 * Rejects, with a sentence saying why, having written nothing: if the
 * counts don't fit (before the dialog); if the document has been closed;
 * if the file picked is open in a tab, this document's own file included;
 * or if the write fails (a read-only file, a full disk), which leaves a
 * file that was to be replaced as it was.
 *
 * Changes nothing else: not the document's file, its unsaved changes, its
 * kept unsaved text or its images, nor the recent files or the tabs. The
 * exported file isn't opened.
 */
export function exportHtml(
  id: number,
  chunks: readonly string[],
  images: readonly string[],
): Promise<ExportedHtml | null> {
  return call<ExportedHtml | null>("export_html", {
    openId: id,
    chunks,
    images,
  });
}

/** A print dialog was opened, and the app wrote nothing. */
export interface PrintDialog {
  dialog: true;
}

/** What `exportPdf` did. */
export type PdfExport =
  | {
      /** Windows: the PDF was written. */
      written: {
        /** The file written, for display only; nothing sends it back to Rust. */
        path: string;
        /** How many bytes it holds. */
        bytes: number;
      };
    }
  /** macOS and Linux: the system print dialog opened, to save the PDF from. */
  | PrintDialog;

/**
 * Make a PDF of document `id` from the page this webview shows in print:
 * its print view, which must already hold the document's export, with its
 * images loaded (src/export/print.ts, whose `exportAsPdf` does both and
 * then calls this). `page` is the paper the view was laid out for, which
 * Rust takes with each call: it keeps no settings.
 *
 * On Windows, Rust shows its save dialog, filtered to `.pdf`, suggesting
 * the document's name with `.pdf` in its folder (`Untitled.pdf` for an
 * untitled one); the dialog asks before replacing a file. `null` if the
 * user cancelled, which prints and writes nothing. Otherwise WebView2
 * prints this webview to a PDF, at `page`'s size and margins, with
 * backgrounds and without its own header and footer, and Rust writes it:
 * `{ written: { path, bytes } }`. The view must stay as it is until then.
 *
 * On macOS and Linux, Rust opens the system print dialog on this webview
 * and replies `{ dialog: true }` at once, before the user answers it: the
 * user saves the PDF from the dialog (Save as PDF, Print to File), and the
 * app writes nothing. The view's `@page` rule gives the size and margins,
 * which the dialog may change. The view must stay until the user is done
 * with the dialog, which nothing tells the webview.
 *
 * Rejects, with a sentence saying why, having written nothing: if the
 * document has been closed; if `page` isn't a page; on Windows, if the
 * file picked is open in a tab, this document's own file included, or if
 * the print or the write fails, which leaves a file that was to be
 * replaced as it was; elsewhere, if the dialog can't be opened.
 *
 * Changes nothing else: not the document's file, its unsaved changes, its
 * kept unsaved text or its images, nor the recent files or the tabs.
 */
export function exportPdf(id: number, page: Page): Promise<PdfExport | null> {
  return call<PdfExport | null>("export_pdf", { openId: id, page });
}

/**
 * Print…: open the system print dialog on the page this webview shows in
 * print: its print view, which must already hold the export, with its
 * images loaded (src/export/print.ts, whose `openPrintDialog` does both
 * and then calls this). It names no document and no file, and the view
 * already has the page's size and margins, in its `@page` rule, which the
 * dialog may change. On Windows it is the system's own print dialog, with
 * the printers and Microsoft Print to PDF; on macOS and Linux, the one
 * `exportPdf` opens there.
 *
 * Replies `{ dialog: true }` once the dialog has been asked for, before
 * the user answers it and before anything is printed: the view must stay
 * until the user is done with the dialog, which nothing tells the webview.
 * The app writes nothing: the dialog and the OS do, and they ask before
 * replacing a file. Rejects, saying why, if the dialog can't be opened.
 * Changes nothing about any document.
 */
export function printExport(): Promise<PrintDialog> {
  return call<PrintDialog>("print_export");
}

// Updates (src-tauri/src/update.rs). Rust asks one fixed address of
// its own, checks the installer's signature against its own key, and
// starts the installer itself: the webview passes no address, version or
// path. Every sentence Rust refuses with says why, and what was changed
// (nothing, unless the reply says otherwise).

/** `updateInfo()`'s reply. */
export interface UpdateInfo {
  /** The app's version. */
  current: string;
  /**
   * Whether this build updates itself: a release build on Windows.
   * Otherwise `checkUpdate` and `installUpdate` are refused, and nothing
   * is asked.
   */
  supported: boolean;
}

/** What `checkUpdate()` found: a version higher than the app's. */
export interface FoundUpdate {
  version: string;
  /**
   * The release's notes, from the network: show them as text, never as
   * HTML or Markdown. At most 2,000 characters, the last an ellipsis if
   * cut; empty if there are none.
   */
  notes: string;
}

/**
 * How `installUpdate()` ended, when it replies: `cancelled` at the
 * question about a tab whose text couldn't be kept (the window stays as it
 * was), or `installing` (the installer has started and the app is ending,
 * so this rarely arrives).
 */
export type UpdateEnd = "cancelled" | "installing";

/** The app's version, and whether this build updates itself. Asks nothing. */
export function updateInfo(): Promise<UpdateInfo> {
  return call<UpdateInfo>("update_info");
}

/**
 * Ask whether there's a newer version: what was found, or null if there's
 * nothing newer. Takes up to about 15 seconds; a call while one runs gets
 * that one's answer. Rejects with a sentence if this build doesn't update
 * itself, or the check failed; nothing changes then.
 */
export function checkUpdate(): Promise<FoundUpdate | null> {
  return call<FoundUpdate | null>("check_update");
}

/**
 * Install what the last `checkUpdate()` found. Rust downloads it, telling
 * of its progress (`update` notices), checks its signature, and then asks
 * to close the window (a `close` notice marked `update`), which the page
 * answers as any close: every unsaved tab's text kept, asking only about a
 * tab whose can't be. If the answer says close, the installer starts and
 * the app ends; it starts again once installed, with its tabs and their
 * text. Rejects with a sentence if nothing was found, an install is under
 * way, the download fails or doesn't verify, the window couldn't be asked
 * or didn't answer, or the installer couldn't be started: in each case
 * the window stays as it was.
 */
export function installUpdate(): Promise<UpdateEnd> {
  return call<UpdateEnd>("install_update");
}
