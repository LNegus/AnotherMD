import type { Page } from "@playwright/test";

// A model of the Rust document commands (src-tauri/src/document.rs, many
// documents at once) in place of Tauri's IPC, for every spec of the real
// App that drives its files. It keeps the state Rust does: every open
// document (`documents`), each with its id, its file, what that file held
// when it was opened or last saved, what a refused Save found instead, and
// its modified flag; the last id given (`id`), which only counts up; the
// tabs and the active one, as the webview last gave them (`set_tabs`); and
// the window title Rust sets from the active document, with Rust's
// refusals. Opening adds a document, and only `close_document` removes one.
// One tab per file: opening a file a document has open gives that document
// back (`alreadyOpen`), reading nothing, and Save As onto it, or restoring
// a recovery copy over it, writes nothing. Paths are compared as text: the
// model has no symlinks or case-insensitive disks. Save writes only over
// what the file held then, or what the user agreed to (`overwrite`), as
// src-tauri/src/save.rs does; a test changes the file "on disk" in `files`.
// `offers` are the recovery copies (src-tauri/src/recovery.rs) the test
// starts with: `recovery_offers` gives them all, `open_file` a file's own,
// as does `restore_session` for each file and each tab with kept text, and
// `resolve_recovery` restores one into its file and opens it, or removes
// it. Dialogs answer from queues the test fills; each command's reply can
// be held, after the state change, until `release()`, a call can be
// deferred, before Rust sees it, until `resume()`, and a call can be
// refused before Rust sees it (`reject`).
// Asking about unsaved changes (src-tauri/src/unsaved.rs):
// `ask_to_save` records the name of the document it asks about, with the
// number the close gives, and answers from `answers`;
// `requestClose()` is a request to close the window, decided as Rust
// decides it, which tells the webview through the channel it gave
// `notices`, or asks Rust's own question, answered from `hereAnswers` (or,
// with `holdHere`, left up until `answerHere()`), and tells the webview
// whether one is up (a `question` notice, which `lateQuestions` holds until
// `sendLate()`), or,
// with no page to tell and no document open, closes the window;
// `answer_close` closes the window (`closed`) when the webview says to.
// Tauri's own `close` (`plugin:window|close`, File > Exit and the title
// bar's Close on Windows) makes the same request as `requestClose()`, as
// the window's close button does, and records it (`windowCloses`).
// The title bar on Windows (src-tauri/src/title_bar.rs): Tauri's
// own `minimize` and `toggle_maximize`, recorded (`windowActions`), the
// second of which maximises or restores the window (`maximised`), which
// changes its size, so the page hears of it as a resize; `is_maximized`,
// which says whether it is, as it is when Rust is asked; and
// `show_system_menu`, recorded with where it was to open
// (`systemMenus`). `maximiseLook()` is Rust's Maximise button on Windows
// 11 telling the page how to draw its own (a `maximise` notice).
// Reveal in File Explorer (src-tauri/src/reveal.rs), as on Windows:
// `reveal_document` looks a document's file up by its id and refuses,
// showing nothing, an untitled or closed document and a file not in
// `files`; each call is recorded with the arguments it came with and what
// it did (`reveals`), the path shown or the refusal.
// Files passed to the app (src-tauri/src/passed.rs): `passed` holds those
// waiting to be opened, in the order they came, starting with the file on
// the command line the App starts with, which waits for the App to ask for
// it (`open_passed` with no request); `pass()` is the OS passing one
// (macOS), which waits for that too if the App hasn't asked yet, and
// otherwise is told to the webview through its channel, at once or once
// there is one; and `launch()` is a second launch of the app (Windows and
// Linux) handing over its file, or none, which brings the window to the
// front (`raised`) and passes its file the same way. `open_passed` opens
// one as Rust does, by the rule `Passed::take` keeps: each file waits its
// own turn, and opens at most once, and none is taken once the window has
// closed (`Passed::close`). `exit()` is the app exiting (`on_exit`): a new
// app opens each file a second launch handed over that is still waiting
// (`newApps`), and each a second launch hands over from then on.
// The session and the recently closed tabs (src-tauri/src/session.rs):
// `session` is what Rust's session file holds, starting as the one the last
// start left, which waits for `restore_session` (`lastSession`). That opens
// its files in order, once per start, and until it has, nothing is written
// to the file; from then on an open, a close, a Save As and `set_tabs` each
// save the session, if it has changed: the tabs' files in tab order, then
// any document with a file but no tab yet, in the order opened, untitled
// ones left out, and the active tab's index (if the active tab is untitled,
// the next file tab, or else the one before). `close_document` puts a
// document's file at the front of `closedTabs`, in place of an earlier
// close of the same file, keeping 20, and `reopen_closed` takes the first
// that isn't gone (not in `files`) off it, dropping those on the way, and
// reopens it, or gives back the document that has it open (`alreadyOpen`).
// In the model a file fails to open only by being gone.
// Unsaved text kept as it's typed (src-tauri/src/keep.rs): `kept` is
// the unsaved folder, the copies Rust keeps, each named for the run of the
// app that keeps it (`run`); `keeping` is what each open document has kept
// (its copy's name, whether the copy is there, and the edit numbers of the
// copy and of the text last saved or found unchanged). `keep_unsaved` takes
// the text as raw bytes, with the document and its edit number in its
// headers, and keeps it, replacing the document's copy, unless the copy or
// the file has that edit's text or a later one; `failNextKeep` fails the
// next keep, keeping nothing new. A copy goes only as Rust lets one go
// (document.rs, `Documents::remove_copy`): Save and Save As remove it
// unless it holds a later edit's text, and so does `set_modified` with
// `discard` (Don't Save as the window closes); `close_document` removes
// it whatever it holds when its `how` is `discard`, or `unchanged` and
// the document's file holds its saved text, and otherwise leaves it; and
// a start removes a copy its file holds. Nothing else does: not
// `set_modified` without `discard`, nor a reload.
// `failRemoves` makes each removal fail, leaving the copy where it is,
// marked loose.
// A document's turn (keep.rs, `Keeping::turn`). Its keeps, saves,
// reloads, confirmations and closes take turns in Rust. The model's
// commands each act at once, so the turn shows only when one of them is
// made slow: `stall` makes the next call of a command take its document's
// turn and then wait, as at a read of a slow drive, before it does
// anything, until `proceed()`; every other command that takes that
// document's turn meanwhile waits behind it, in order.
// Each copy has a mark of its own, bound or `loose`: whether its file and
// what Save checks are its document's still. A keep writes it bound. A
// save marks it loose before it writes anything, and is refused, writing
// nothing, if it can't (`failMarks`); if the save then writes nothing, a
// copy that was bound is marked bound again. The session names each tab's
// copy (`unsaved`), untitled tabs included, but only while the copy is
// bound. A copy that stays through a Save or Save As is written again for
// the file saved to, checked against what was written (`rebind`), and
// bound again; `failNextRebind` fails that, and the copy stays as it was,
// loose, until a keep of its edit, which is wanted again, writes it whole.
// `failSession` fails each write of the session, which then holds what
// was last written. A record that can't be written (the session, a copy
// written again or removed) is told to the webview once, as a `trouble`
// notice, as the save, close, `set_modified`, `set_tabs` or keep that met
// it ends, or the next of them does (`troubles` meanwhile, and until there
// is a channel). `stopAt` stops the app, as
// a crash would, when a save or a close reaches that point (`reached` in
// document.rs): the disk stays as it was then, and no command does or
// answers anything more.
// What is written, and what is on disk. Rust counts a step as done only
// once it is flushed, and the model keeps the two apart where a flush can
// fail. `failFlushes` fails the flush of each mark: the mark is written,
// and reads as written, but the copy keeps the mark last flushed
// (`looseOnDisk`); the save is refused all the same, and every save writes
// the mark and flushes it again, whatever it reads as. `failFolderFlushes`
// fails each flush of the unsaved folder: a save is refused before it
// marks anything; a keep's copy is at its name, and is the document's, but
// the keep fails, and is wanted again for the same edit; a copy written
// again after a save is told of; and a copy removed isn't counted as gone,
// so its removal is tried again. `unflushed` is what each name changed
// since the last flush of the folder led to then. `failSessionFlushes`
// does the same for the session: it reads as written, isn't counted as
// written, and `sessionOnDisk` is the one last flushed. With `powerCut`
// set, the disk the next start finds is the one last flushed: each mark,
// each name and the session; without it (the app closed, or was killed),
// it is the disk as it reads, which has all reached the disk by then.
// `restore_session` takes the copies runs that have stopped left, as Rust
// does, removes each one whose file holds its text, or that is an untitled
// document's and empty (`open_same` in document.rs, once the tab is back
// from that file, and `Documents::discard_same`), and gives the others
// back as documents with unsaved changes (`kept`), in
// the session's tab order, then those it doesn't vouch for, in the order
// `kept` lists them. A copy comes back for its file only if it is bound,
// the session names it for a tab with that file (or there's no session to
// ask: none, or one of another version), and no document has the file
// open; every other copy comes back untitled, as Recovered, saying which
// file it was kept for (`keptFor`), its tab, if it has another file, from
// that file. A copy marked
// `running` is a running copy of the app's, left alone, and one marked
// `damaged` is reported, and neither restored nor removed. With `restarts`,
// the disk (`files`, `session`, `kept` and `offers`) outlives a reload of
// the page, which is then the app starting again: closed, or killed, with
// whatever Rust had written by then. It is kept in sessionStorage, which
// holds about 4 million characters in all in Chromium and WebKit.
// Pages and their generations (src-tauri/src/page.rs): each page
// asks `start_page` first and gets the next generation (`given`); every
// call carries it in the `anothermd-page` header. `restore_session` from a
// generation newer than the live one (`live`) takes the documents over;
// any other gets nothing (`gone`). New, every open, the tabs, the
// channel, the recovery offers and answers, the checks, the answers about
// closing, the recent files and the theme refuse a call from a generation
// older than the live one, changing nothing; each document is the page's
// that opened it (`page`). A keep or a save for a document that went with
// its page, reaching Rust after the take-over, is kept in a Recovered copy
// (loose, for its file) if it is newer than what its copy held as it went
// (document.rs's `keep_late`), and the live page is told. A keep marked
// `anothermd-leaving` is wanted with nothing unsaved too (keep.rs's
// `wanted_leaving`), but for an untitled document's empty text; a keep
// that fails holds its text (`held`), which the next take-over writes to
// the copy before it replies, or, if it still can't, gives back in a tab
// of its own (`held` in the reply), whose document holds it on. A copy
// whose folder couldn't be flushed since it was written stays so through a
// take-over (`Keeping::unsure`): the take-over flushes the folder, and if
// it can't, each document back from such a copy is unsure of it still, and
// flagged in the reply (`unflushed`), as text no copy has. Late text
// that can't be written is held for no document (`strays`), written in a
// Recovered copy at the next keep that writes, check or take-over, or
// given back in a tab by a take-over that can't write it either. A close
// answered to close asks Rust's own question instead if it would lose what
// the page that answered hasn't asked about: a document another page
// opened, held text no tab of the page shows, or unsaved text in a copy
// whose folder couldn't be flushed that no tab shows, or a stray
// (document.rs's `unsettled`); and with no page to tell, a stray counts as a document
// open. `failKeeps` fails every write of a copy while set, as
// `failNextKeep` does the next one.
// With `survives`, Rust itself outlives a reload of the page, as in the
// app, where Ctrl+R or F5 (in a dev build) or WebView2 starting its page
// again load the page again under a Rust still running: every document,
// copy, record and counter carries over, kept outside the page through a
// Playwright binding as the page starts to go (`beforeunload`, the last
// moment Chromium delivers one) and as it goes, and again after each call
// that reaches Rust after that, such as the keeps the App sends as it goes.
// So do the calls deferred and not yet resumed (`late`): still on their
// way, Rust takes each when `arrive()` is called, its reply going nowhere;
// `thenDefer` defers a second call once the first is. `restartNext` makes
// the next load the app starting again instead, with the disk as
// `restarts` keeps it. The take-over (session.rs's `take_over`) waits until
// no turn of a document an older page opened is taken or waited for, and
// gives up if a newer page has asked meanwhile; then it writes the text
// those documents hold, takes them (each copy left as it is, each
// remembered for late text), and brings them back from disk as a start
// does, in the order Rust had their tabs, under new ids: from their copies,
// bound and named, or their files, removing no copy (one whose file holds
// its text stays the new document's own) and offering no recovery copy.
// Before the last session has been restored, that follows, as at start.
// The tabs are as the reply has them until the page gives its own.
// `recovery_offers` offers nothing once the session has been restored.
// A new start of the app has none of the notes the App keeps in
// sessionStorage for a page loaded again (`APP_NOTES`).
// `image_file` resolves a source to the file of that name in
// the document's folder if `files` has one, standing in for Rust's checks,
// and `convertFileSrc` gives the dev server's URL for bench/feature.md's
// test pattern, whatever the path, with the path in its query (`?file=`),
// which the dev server ignores, so a test can tell which file an image
// was loaded as.
// The window's theme (src-tauri/src/theme.rs): `set_window_theme`
// records what the window's frame was told to be drawn as, in
// `windowThemes`: `true` dark, `false` light, `null` as the OS says.
// Outside changes (src-tauri/src/watch.rs): `check_files` looks at
// every open document's file in `files` and replies with each one whose
// file has moved to a new state since a reply last named it (`watching`):
// `changed` (other text than the document's `disk`, other than a reply last
// said), `gone` (no file, at both of the check's looks) or `unchanged` (its
// text again, after one of those). A check that finds no file for a
// document looks again before it replies, as Rust does (`AGAIN`, 100 ms):
// after `again` ms, or, with `holdAgain` set, once `lookAgain()` is called,
// so a spec can change the files between the two looks; `lookingAgain`
// counts the checks that have got that far. Only a file missing at both
// looks is gone; one back by the second is a change like any other, or
// none. A file already told gone gets no second look. A check notes the
// documents first, then
// reads their files, then records what it found, dropping a document the
// app has saved, reloaded or closed since it noted it, as Rust does: so a
// check made slow (`slow`, which waits at that file until `answer()`) lets
// specs race it against saves, reloads and closes, which go on meanwhile.
// Checks run one at a time: a call made while one runs waits for it, then
// checks. Each change says how many of its document's saves and reloads
// had succeeded when the check recorded it (`after`), as Rust's does. Each
// check's reply is in `checks`. `unreadable` makes a file
// unreadable to the next check or reload that reads it, once: a check tells
// nothing of it, at either look. `close_document` with
// `{ unchanged: text }` looks at a document's file now: it closes the
// document, removing its copy, only if the file holds `text`, what its tab
// holds, the texts themselves compared; it doesn't close it if the file
// holds other text, has gone or can't be read. Save and the checks go by a
// length and a checksum instead, as Rust's do (`sameFingerprint`), which
// two different texts can share. A file a
// check told gone, or that one of those reads didn't find the document's
// text in, or that a reload or a save's check found missing, counts as
// gone (`went`) until a save or a reload succeeds: the next checks say
// again what they find (`untold`), and a reload nobody asked for (`alone`)
// is refused, with `{ gone }`, whatever is at the path by then. So is a
// `close_document` with `unchanged`, which reads nothing then and doesn't
// close the document.
// `reload_document`
// reads a document's file as Rust does, and refuses, changing nothing, a
// file that is gone, unreadable or `notUtf8`, and an untitled or closed
// document; otherwise the text is the document's `disk`, `found` is
// cleared, it counts as unchanged, which no check tells, and its kept copy
// stays: marked loose first (refused, changing nothing, with
// `failMarks`), then written again for the text reloaded.
// `outside` is another program's hand on `files`: it changes a file,
// replaces one (deleted and written again), deletes one, moves one, or
// puts one back as it was before the first of those.
// HTML export (src-tauri/src/export.rs): `export_html` takes the
// document's id, the HTML in pieces (`chunks`) and the local images' sources
// to go between them (`images`), and refuses, before its dialog, counts
// that don't fit. Its save dialog suggests the document's name with `.html`
// in its folder (`exportDialogs`) and answers from `exportPicks`, none left
// being Cancel, which replies null; `holdExportDialog` keeps it up until
// `pick()`, while every other command goes on. Once it answers, a document
// closed meanwhile is refused, and so is a picked path that any open
// document has, its own included. Each image is then put in as Rust puts
// it: resolved for the document by Rust's two rules, as text (the model has
// no links), from the image files in `files`. The linked rule: the
// document's text as opened or last saved (`disk`) has it as an inline
// image, `![alt](source)`, a plain stand-in for Rust's `linked_images`
// with no reference images; it may be anywhere. The folder rule: its route
// stays inside the document's folder and goes through no name starting
// with `.`. Either way the file must be there, with an image's extension,
// readable (`unreadable`, once) and no larger than `imageLimit`. It goes in
// as a `data:` URI of its content type and its text's UTF-8 bytes
// (`dataUri` gives the same); any other goes in as its source, escaped for
// an attribute, and is named in the reply's `left` with Rust's reason, each
// source once. An untitled document's are all left. Images go in, in
// order, only while the file, in UTF-8 bytes, stays within `totalLimit`:
// from the first that would take it past, that one and every image after
// it are left, with Rust's reasons. The file is written to
// `files`, unless `failNextExport` fails it, and nothing else changes: no
// document, nor the session, the kept copies, the title or the checks, and
// e2e/recentModel.ts doesn't record it. Each export is in `exports`.
// `image_file` itself is as it was: it doesn't follow these rules.
// PDF export and Print… (src-tauri/src/pdf.rs): both print the page
// the webview itself shows in print, so the model looks at the page it is
// in: `printNow()` is what a print of it would show at that moment, the
// print view's export, images and `@page` rule (src/export/print.ts), or
// null with no view, when the app's own window would be printed.
// `export_pdf` takes the document's id and the page, `{ size, margins }`,
// and refuses anything else. As on Windows (`pdfExport` is `file`, the
// default): the same save dialog as `export_html`'s, suggesting the
// document's name with `.pdf` (`exportDialogs`), answered from
// `exportPicks` and held by `holdExportDialog`; cancel replies null. Then
// WebView2 prints the page, which `holdPrint` keeps going until
// `printed()` and `failNextPrint` fails, writing nothing. What the page
// showed as the print ended is in `prints`, and the file written holds
// `%PDF-1.7`, the page and that export's HTML (`modelPdf` gives the
// same), unless the path is an open document's, the document has closed
// or `failNextExport` fails the write. The reply is
// `{ written: { path, bytes } }`. As on macOS and Linux (`pdfExport` is
// `dialog`): a closed document is refused, then the system print dialog
// is asked for, which `failNextPrint` fails; what the page showed then is
// in `prints`, nothing is written, and the reply is `{ dialog: true }`.
// `print_export` asks for the same dialog on every platform, with no
// arguments. A dialog prints later, whenever the user answers it:
// `printNow()` is what it would print then. Each `export_pdf` is in
// `pdfExports`. Neither changes any document, the session, the kept
// copies, the title or the checks.
// Opening a link (src-tauri/src/links.rs): there is no command. The
// webview navigates its window to the app's own address that names a web
// or email link (src/host.ts, openLink()), and Rust's guard refuses the
// navigation and opens the link outside the app. The model takes the link
// in place of the navigation (`__mdTestOpenLink`, which only a dev build
// reads) and records it in `linksOpened`; the page never navigates.
// Updates (src-tauri/src/update.rs): `update` is what Rust has, and
// what a spec scripts. `update_info` gives the app's version and whether
// this build updates itself (`supported`, off by default, as in a debug
// build, macOS and Linux), asking nothing. With updates off, the
// other two are refused (`UPDATES_OFF`). `check_update` asks the source
// (`checks` counts it) and finds what `next` says, as Rust has compared it
// with the app's version already: a version and its notes, nothing
// (null), or a failure (`{ error }`), which changes nothing; `never`
// never answers until `finishCheck()`, which answers as `next` says then.
// A check while one runs gets that one's answer. `install_update`
// installs what the last check found: refused with nothing found, or
// while an install runs; then it sends the download's notices (`download`),
// waits with `holdDownload` until `finishDownload()`, as a download still
// on its way (for the progress line), and fails if `failDownload` says,
// asking nothing; then it asks to close
// the window, as Closing::request_update does: refused if the page hasn't
// answered the last close request, or there is no page to tell, and
// otherwise told to the page marked as an update's (`pending`). The
// page's answer is the update's: Cancel replies `cancelled`; close writes
// the strays, then drops the update if anything would be lost unasked
// (never Rust's own question), fails if `failStart` says, or starts the
// installer: `installed` records it, with the disk as the next start
// finds it at that moment, the window closes, and the reply is
// `installing`. `timeOutUpdate()` is Rust's time limit for that answer:
// the update is dropped, and a late answer changes nothing. A close
// request of the window's own while the update's waits asks Rust's own
// question, as for any close the page hasn't answered. Each reply, or
// refusal, is in `results`.

/** What a check finds: a version higher than the app's, and its notes. */
export interface ModelFound {
  version: string;
  notes: string;
}

/** The updates (src-tauri/src/update.rs), as a spec scripts them. */
export interface ModelUpdate {
  /** Whether this build updates itself. */
  supported: boolean;
  /** The app's version. */
  current: string;
  /**
   * What the next check finds: a version (Rust found it higher than the
   * app's), nothing, a failure's sentence, or no answer (`never`) until
   * `finishCheck()`.
   */
  next: ModelFound | null | { error: string } | "never";
  /** What the last check that answered found. */
  found: ModelFound | null;
  /** How many checks asked the source. */
  checks: number;
  /** The download's notices, in order, sent as each install downloads. */
  download: { received: number; total: number | null }[];
  /** The next download fails with this sentence, after its notices. */
  failDownload: string | null;
  /**
   * The next download waits after its notices until `finishDownload()`:
   * still on its way, as a slow one is between two notices.
   */
  holdDownload: boolean;
  /** Whether an install is under way. */
  installing: boolean;
  /** The update's close request, while it waits for its answer. */
  pending: number | null;
  /** The next start of the installer fails with this, as Windows says it. */
  failStart: string | null;
  /**
   * Each start of the installer: the version, and the disk as the next
   * start of the app would find it at that moment.
   */
  installed: {
    version: string;
    disk: {
      files: Record<string, string>;
      session: ModelSession | null;
      kept: ModelKept[];
    };
  }[];
  /** Each `install_update`'s reply, or its refusal. */
  results: string[];
}

/** A leftover recovery copy, as the model keeps it. */
export interface ModelOffer {
  id: number;
  path: string;
  savedAt: number;
  /** The file's text from before the save, which Restore puts back. */
  contents: string;
}

/** The question about unsaved changes, answered. */
export type SaveChoice = "save" | "discard" | "cancel";

/** A copy of kept unsaved text in the unsaved folder (keep.rs). */
export interface ModelKept {
  /** Its name in the folder: `<run>-<id>.unsaved`. */
  name: string;
  /** The file it was kept for; null if untitled. */
  path: string | null;
  /**
   * What that file held when its document opened it or last saved it,
   * which a Save after a restore checks the file still holds; null if
   * untitled.
   */
  disk: string | null;
  /** The text kept. */
  text: string;
  /** The run of the app that keeps it (`RustModel.run`). */
  owner: string;
  /**
   * Its mark: a save of its document started after it was written, so its
   * file and check may not be its document's. Bound if absent.
   */
  loose?: boolean;
  /**
   * Its mark as last flushed, while a mark written since hasn't been
   * (`failFlushes`): what a power cut leaves it with.
   */
  looseOnDisk?: boolean;
  /** Another copy of the app, still running, keeps it: a start leaves it alone. */
  running?: boolean;
  /** It isn't whole: a start says where it is, and neither restores nor removes it. */
  damaged?: boolean;
}

/** What an open document has kept (`Keeping` in keep.rs). */
export interface ModelKeeping {
  id: number;
  /** Its copy's name, once it has had one. */
  copy: string | null;
  /** Whether that copy is in the folder now. */
  hasCopy: boolean;
  /**
   * Whether the copy is marked bound, its file and what Save checks being
   * its document's, so the session names it: no save has started since it
   * was kept or written again.
   */
  bound: boolean;
  /** Whether the webview has been told of trouble with the copy. */
  told?: boolean;
  /**
   * Whether the copy is at its name, but the folder couldn't be flushed
   * since (`Keeping::unsure`): a keep of the edit it holds is wanted again.
   */
  unsure?: boolean;
  /** The edit whose text the copy holds, or held last. */
  kept: number | null;
  /** The last edit whose text was saved, or found to have no unsaved changes. */
  clean: number | null;
  /** The latest text a keep couldn't write, with its edit (`Keeping::hold`). */
  held?: { edit: number; text: string } | null;
}

/** The session file's contents (`Record` in session.rs). */
export interface ModelSession {
  version: number;
  /**
   * The tabs, in order: each one's file, and its kept text's copy, by
   * name. A tab with neither is one Rust can't restore.
   */
  tabs: { path?: string; unsaved?: string }[];
  /** The index of the active tab in `tabs`, or null. */
  active: number | null;
}

/** What the checks for outside changes have of a document (`Watch` in watch.rs). */
export interface ModelWatch {
  id: number;
  /**
   * What the last reply that named it said; `unchanged` if none has, and
   * `untold` once a read of the app's own has found the file other than
   * the replies said (`Watch::untold`): the next check that finds anything
   * says it.
   */
  told: "unchanged" | "gone" | "untold" | { changed: string };
  /** Raised by each of the app's own writes and reads of its file. */
  era: number;
  /** How many of its saves, Save As and reloads have succeeded. */
  matched: number;
  /**
   * Whether its file has gone since the last of those (`Watch::went`): a
   * reply told it gone, or a read of the app's own found it missing.
   */
  went: boolean;
}

/** A document whose file has moved to a new state, as `check_files` replies. */
export interface ModelFileChange {
  id: number;
  disk: "changed" | "gone" | "unchanged";
  /**
   * How many of the document's saves, Save As and reloads had succeeded
   * when the check recorded this (`FileChange::after` in watch.rs).
   */
  after: number;
}

/** What a print of the page shows: the print view (src/export/print.ts). */
export interface PrintedView {
  /** The export inside the view: its root element's HTML. */
  html: string;
  /** The same, as text. */
  text: string;
  /**
   * Each image in it: the source it has (empty with none), and whether it
   * has loaded, has failed (or has no source), or is still loading, which
   * must never be printed.
   */
  images: { src: string; state: "loaded" | "failed" | "loading" }[];
  /** The page's `@page` rule with a size, as the document has it. */
  page: string | null;
  /** The page's title, which the PDF takes as its own. */
  title: string;
}

/** One print of the page, or one print dialog asked for. */
export interface ModelPrint {
  command: "export_pdf" | "print_export";
  /**
   * `pdf`: WebView2 printed the page to a PDF, with no dialog. `dialog`:
   * a print dialog was asked for, which prints later.
   */
  kind: "pdf" | "dialog";
  /** `export_pdf`'s document and page. */
  openId: number | null;
  page: unknown;
  /**
   * What the page showed then: null with no print view, when the app's
   * own window would be printed.
   */
  view: PrintedView | null;
}

/** Another program's hand on the model's files (`RustModel.outside`). */
export interface ModelOutside {
  /** Write `text` into the file at `path`, made if it isn't there. */
  change(path: string, text: string): void;
  /** Delete the file at `path`, and write `text` there anew. */
  replace(path: string, text: string): void;
  /** Delete the file at `path`. */
  remove(path: string): void;
  /** Rename the file at `from` to `to`, replacing any there. */
  move(from: string, to: string): void;
  /**
   * Put the file at `path` back as it was before the first of these
   * changed it, or remove it if it wasn't there then.
   */
  putBack(path: string): void;
}

/** An open document, as the model keeps it (`Document` in document.rs). */
export interface ModelDocument {
  id: number;
  /** Its file; null while untitled. */
  path: string | null;
  /** What its file held when it was opened or last saved; null if untitled. */
  disk: string | null;
  /** What a refused Save last found instead (null: no file), which `overwrite` may write over. */
  found: { contents: string | null } | null;
  modified: boolean;
  /**
   * The file its text was kept for, while it is untitled because that text
   * came back at start without its file: it is called Recovered.
   */
  keptFor?: string | null;
  /**
   * The number its tab's name shows while it is untitled, as the webview
   * last gave it (`set_tabs`): 2 for `Untitled 2`. None if not given. A
   * document no tab shows any more, as it closes, keeps it.
   */
  number?: number;
}

export interface RustModel {
  /** The file system: path to contents. */
  files: Record<string, string>;
  /** Every open document, in the order they were opened. */
  documents: ModelDocument[];
  /** The tabs, as the webview last gave them, less documents closed since. */
  tabs: number[];
  /** The active tab, whose document titles the window. */
  active: number | null;
  /**
   * Each `close_document`, with its result: `ok`, `kept` (it was to close
   * as `unchanged`, and its file didn't hold its text, so it stays open)
   * or the refusal.
   */
  closes: { openId: unknown; result: string }[];
  /**
   * How each `close_document` was to close (`how`), in the same order:
   * `unchanged` for `{ unchanged: text }`.
   */
  closedAs: unknown[];
  /**
   * The text each `close_document` came with, in the same order: what the
   * tab held, for `{ unchanged: text }`, and null otherwise.
   */
  closedWith: (string | null)[];
  /** Each `set_tabs`, with its result: `ok` or the refusal. */
  tabsSet: {
    ids: unknown;
    active: unknown;
    numbered: unknown;
    result: string;
  }[];
  /** The recovery copies on offer. */
  offers: ModelOffer[];
  /** How many times `recovery_offers` was called: once, as the App starts. */
  recoveryChecks: number;
  /** Each `resolve_recovery`, with its result: the path restored, `removed`, or the refusal. */
  resolutions: { offer: unknown; restore: unknown; result: string }[];
  /** What the open dialog returns, one per `open_file`; empty means cancel. */
  openPicks: string[];
  /** What the save dialog returns, one per `save_file_as`; null or empty means cancel. */
  savePicks: (string | null)[];
  /** What each save dialog suggested: a file name, in a folder or none. */
  saveDialogs: { name: string; folder: string | null }[];
  /** The last id Rust gave: ids count up from 1, and none is given twice. */
  id: number;
  /** The window title Rust last set, and every one it set, in order. */
  title: string;
  titles: string[];
  /** Each `save_file` and `save_file_as` that reached the write or was refused. */
  writes: {
    cmd: string;
    openId: unknown;
    contents: string;
    /** `save_file`'s `overwrite`; not there for `save_file_as`. */
    overwrite?: unknown;
    /** The path written to, the conflict (`changed`, `deleted`), or the refusal. */
    result: string;
  }[];
  /**
   * Each `set_modified`, with its result: `ok` or the refusal. `discard`
   * is there only when it was sent: Don't Save as the window closes.
   */
  reports: {
    openId: unknown;
    modified: unknown;
    discard?: unknown;
    result: string;
  }[];
  /** Each `image_file` reference, in order. */
  asked: string[];
  /** Fail the next write with this error, writing nothing. */
  failNextWrite: string | null;
  /** Hold the next reply of this command until `release()`. */
  hold: string | null;
  release: () => void;
  /**
   * Recent::record: called with the file each open by the user and each
   * write makes the most recent one, as the command runs, before its
   * reply can be held: Rust records it under the lock the command holds.
   * e2e/recentModel.ts sets it, and keeps the list; until then it does
   * nothing.
   */
  recent: (path: string) => void;
  /**
   * Defer the next call of this command, before Rust sees it, until
   * `resume()`: as if the call were still on its way.
   */
  defer: string | null;
  resume: () => void;
  /**
   * Refuse the next call of this command before Rust sees it, as Tauri
   * does a call it can't make: the webview gets an error, and Rust's
   * state doesn't change.
   */
  reject: string | null;
  /**
   * The next call of this command takes its document's turn (keep.rs,
   * `Keeping::turn`) and waits there, before it does anything, until
   * `proceed()`: a read of a slow drive, with the turn held. Every other
   * keep, save, reload, confirmation and close of that document waits
   * behind it meanwhile; nothing else does.
   */
  stall: string | null;
  proceed: () => void;
  /** Each `ask_to_save` question: the name of the document it asked about. */
  questions: string[];
  /** The answer to each `ask_to_save` question, in turn; none left is Cancel. */
  answers: SaveChoice[];
  /** How many channels the webview has given `notices`: one per page. */
  listeners: number;
  /** Each notice sent to the webview through its channel. */
  notices: unknown[];
  /** The close request the webview was told about and hasn't answered. */
  pendingClose: number | null;
  /** Each `answer_close`, as sent. */
  closeAnswers: { request: unknown; close: unknown }[];
  /** How many times Rust asked itself: Close Without Saving, or Cancel. */
  askedHere: number;
  /**
   * The answer to each of Rust's own questions, in turn: `close` is Close
   * Without Saving, which closes the window, writing nothing. None left is
   * Cancel.
   */
  hereAnswers: ("close" | "cancel")[];
  /**
   * Whether each of Rust's own questions stays up until `answerHere()`, as
   * the native dialog does (`show_with_result`), not answered at once
   * from `hereAnswers`.
   */
  holdHere: boolean;
  /** How many of Rust's own questions are up (Notices::asking). */
  hereUp: number;
  /**
   * Answer the first of Rust's own questions still up, held by
   * `holdHere`: `close` is Close Without Saving.
   */
  answerHere: (answer: "close" | "cancel") => void;
  /**
   * Whether each `question` notice (whether one of Rust's own questions is
   * up) waits until `sendLate()`: then it reaches the webview after the
   * reply to a command sent meanwhile, as a channel's message and a
   * command's reply can cross on the way.
   */
  lateQuestions: boolean;
  /** Send the `question` notices `lateQuestions` held, in order. */
  sendLate: () => void;
  /** Whether the window has closed. */
  closed: boolean;
  /**
   * Each call of Tauri's own `close` (`plugin:window|close`, File > Exit),
   * with the label it named and what the request it made came to, as
   * `requestClose()` gives it: a request to close the window, as the
   * window's close button makes.
   */
  windowCloses: { label: unknown; outcome: "webview" | "here" | "close" }[];
  /**
   * Each call of Tauri's own `minimize` and `toggle_maximize` (the title
   * bar's buttons on Windows), with the label it named.
   */
  windowActions: { action: "minimize" | "toggle_maximize"; label: unknown }[];
  /** Whether the window is maximised. */
  maximised: boolean;
  /** How many times Tauri's `is_maximized` was asked. */
  maximisedAsked: number;
  /** Where each `show_system_menu` was to open the system menu. */
  systemMenus: unknown[];
  /**
   * Each `reveal_document`, with every argument it came with, and what it
   * did: the path it showed in File Explorer, or the refusal.
   */
  reveals: { args: Record<string, unknown>; result: string }[];
  /**
   * Rust's Maximise button on Windows 11 telling the page how to draw its
   * own (title_bar.rs): a `maximise` notice through the page's channel.
   */
  maximiseLook: (look: "rest" | "hover" | "pressed") => void;
  /**
   * A request to close the window (Closing::request): `webview` (told it),
   * `here` (Rust asks itself: it hasn't had the last one's answer, or has
   * no page to tell and a document is open, whatever its flag says), or
   * `close` (no page to tell, and no document open: the window closes).
   */
  requestClose: () => "webview" | "here" | "close";
  /**
   * The files passed to the app that haven't been opened, in the order
   * they came, as Rust keeps them: `handed` if a second launch handed it
   * over.
   */
  passed: { path: string; number: number; told: boolean; handed: boolean }[];
  /** How many files have been passed, the command line's included. */
  passes: number;
  /**
   * Each `open_passed`, with the arguments the webview sent and its result:
   * the path opened, `none`, or the refusal.
   */
  passedOpens: { args: Record<string, unknown>; result: string }[];
  /**
   * The OS passes `path` to the App (macOS's `Opened`): `told` (a notice
   * went to the webview), or `waiting` (no page to tell yet).
   */
  pass: (path: string) => "told" | "waiting";
  /**
   * A second launch of the app hands over its file, or `null` for none
   * (Windows and Linux, `on_second_launch`): the window comes to the
   * front, and the file is passed as `pass()` does. `ignored` with no file.
   * Once the app is exiting (`exit()`), a new app opens it: `newApp`.
   */
  launch: (path: string | null) => "told" | "waiting" | "ignored" | "newApp";
  /**
   * The app exits, its window gone (Windows and Linux, `on_exit`): it
   * gives up its lock, and a new app opens each file a second launch
   * handed over that is still waiting.
   */
  exit: () => void;
  /** The files Rust started a new app for, in order (`start_app`). */
  newApps: string[];
  /** How many times Rust brought the window to the front: once per second launch. */
  raised: number;
  /** What the session file holds: as the last start left it, or as Rust last wrote it. */
  session: ModelSession | null;
  /** The session the last start left, until `restore_session` takes it. */
  lastSession: ModelSession | null;
  /** Whether `restore_session` has answered: until then, nothing is written to the file. */
  restored: boolean;
  /** How many times Rust wrote the session file. */
  sessionWrites: number;
  /** The files of the documents closed, most recently closed first, at most 20. */
  closedTabs: { id: number; path: string }[];
  /** How many times `restore_session` was called. */
  restores: number;
  /**
   * Each `reopen_closed`, with its result: the path reopened, or found open
   * again, or `none`.
   */
  reopens: string[];
  /** Each `set_window_theme`, as sent: dark, light (`false`) or the OS's (`null`). */
  windowThemes: unknown[];
  /** This run of the app's name for its copies of kept text. */
  run: string;
  /** The copies of kept unsaved text in Rust's folder (keep.rs). */
  kept: ModelKept[];
  /** What each open document has kept, by its id. */
  keeping: ModelKeeping[];
  /**
   * Each `keep_unsaved`, with the document, its edit number, the text, and
   * its result: `kept`, `dropped` (nothing newer to keep), or the refusal.
   */
  keeps: { openId: unknown; edit: unknown; text: string; result: string }[];
  /** Fail the next keep with this error, keeping nothing new. */
  failNextKeep: string | null;
  /** Fail every write of a copy with this error while set. */
  failKeeps: string | null;
  /** The last generation `start_page` gave (page.rs). */
  given: number;
  /** The generation of the page that took the documents over last. */
  live: number | null;
  /** The generation of the page that opened each open document, by its id. */
  pages: Record<number, number>;
  /**
   * Every id each open document had under pages that have gone, oldest
   * first, by its id (`Document::was`): those a take-over brought back.
   */
  was: Record<number, number[]>;
  /**
   * With `survives`, the calls of the page before that were still on
   * their way when it went (`defer`), in order, which Rust hasn't seen yet.
   * `arrive()` has Rust take the first, now, as if it reached it late: its
   * reply goes nowhere, but is given to the caller.
   */
  late: { cmd: string }[];
  arrive: () => Promise<unknown>;
  /**
   * With `survives`: the next load of the page is the app starting again,
   * closed or killed, with the disk as it is, not a reload.
   */
  restartNext: boolean;
  /**
   * Once a call is deferred, defer the next call of this command too
   * (`defer`, set from this): two calls on their way at once.
   */
  thenDefer: string | null;
  /**
   * Fail the next writing-again of a copy that stays through a save
   * (keep.rs's `rebind`): the copy stays as it was, unbound and unnamed.
   */
  failNextRebind: boolean;
  /** Fail every removal of a copy while set: the copy stays in the folder. */
  failRemoves: boolean;
  /**
   * Fail every marking of a copy while set (`Unsaved::loosen` and `bind`):
   * a save of a document whose copy is bound is refused, writing nothing.
   */
  failMarks: boolean;
  /** Fail every write of the session file while set. */
  failSession: boolean;
  /**
   * Fail the flush of every mark while set: the mark is written, and reads
   * as written, but isn't on disk (`ModelKept.looseOnDisk`).
   */
  failFlushes: boolean;
  /**
   * Fail every flush of the unsaved folder while set: copies written,
   * written again or removed since are as they read, but not on disk
   * (`unflushed`).
   */
  failFolderFlushes: boolean;
  /**
   * Fail every flush of the session's folder while set: the session reads
   * as written, but isn't on disk (`sessionOnDisk`), and isn't counted as
   * written.
   */
  failSessionFlushes: boolean;
  /**
   * What each name in the unsaved folder that has changed since the folder
   * was last flushed led to then: a copy, or nothing.
   */
  unflushed: Record<string, ModelKept | null>;
  /** The session last flushed, while one written since hasn't been. */
  sessionOnDisk?: ModelSession | null;
  /**
   * The app stops by a power cut: the next start finds the disk as it was
   * last flushed, not as it reads.
   */
  powerCut: boolean;
  /** What the webview is still to be told: records Rust couldn't write. */
  troubles: string[];
  /**
   * Stop the app, as a crash would, when a save reaches this point
   * (`marking`, `writing`, `written`, `cleaned`, `rebinding`, `rebound`) or
   * a close does (`removing`, `removed`).
   */
  stopAt: string | null;
  /** Whether the app has stopped at `stopAt`: nothing more happens. */
  stopped: boolean;
  /** What the checks for outside changes have of each open document. */
  watching: ModelWatch[];
  /** Each `check_files` reply, in order. */
  checks: ModelFileChange[][];
  /**
   * Each `reload_document`, with its result: the path reloaded, or the
   * refusal.
   */
  reloads: { openId: unknown; result: string }[];
  /**
   * Files the next check or reload that reads them can't read, once each:
   * no permission, or another program holds them without sharing them.
   */
  unreadable: string[];
  /**
   * Files whose bytes aren't UTF-8, while listed: a reload refuses them,
   * and so does an open, unless the file has recovery copies.
   */
  notUtf8: string[];
  /**
   * The next check waits at this file, once it has noted the documents and
   * before it reads it, until `answer()`: a slow or unanswering drive. It
   * holds no lock meanwhile, so every other command goes on.
   */
  slow: string | null;
  answer: () => void;
  /**
   * How long, in ms, a check that found no file for a document waits
   * before it looks again (watch.rs's `AGAIN`).
   */
  again: number;
  /**
   * The next check that finds no file for a document waits, before it
   * looks again, until `lookAgain()`, not for `again` ms: a spec changes
   * the files between the two looks.
   */
  holdAgain: boolean;
  lookAgain: () => void;
  /** How many checks have found a file missing and gone on to look again. */
  lookingAgain: number;
  /** Another program changing, replacing, deleting, moving or putting back files. */
  outside: ModelOutside;
  /**
   * What the export's save dialog returns, one per `export_html`; null, or
   * none left, means cancel.
   */
  exportPicks: (string | null)[];
  /** What each export's save dialog suggested, and its filter. */
  exportDialogs: {
    name: string;
    folder: string | null;
    filter: string;
    extensions: string[];
  }[];
  /**
   * Each `export_html`, with its result: the path written, `cancelled`, or
   * the refusal.
   */
  exports: { openId: unknown; images: unknown; result: string }[];
  /**
   * The largest image an export puts inside its file, in bytes: Rust's
   * 20 MB, unless a test lowers it.
   */
  imageLimit: number;
  /**
   * The largest an export's images take its file, in bytes: Rust's
   * 200 MB, unless a test lowers it.
   */
  totalLimit: number;
  /** Fail the next export's write with this error, writing nothing. */
  failNextExport: string | null;
  /**
   * Keep the next export's save dialog up until `pick()`: it holds no
   * lock meanwhile, so every other command goes on.
   */
  holdExportDialog: boolean;
  pick: () => void;
  /**
   * How `export_pdf` makes a PDF: `file`, as on Windows, written to the
   * file the save dialog picks; or `dialog`, as on macOS and Linux, the
   * system print dialog.
   */
  pdfExport: "file" | "dialog";
  /** Each print of the page, and each print dialog asked for, in order. */
  prints: ModelPrint[];
  /**
   * What a print of the page would show now: what an open print dialog
   * prints, if the user answers it now.
   */
  printNow: () => PrintedView | null;
  /**
   * Each `export_pdf`, with its result: the path written, `dialog`,
   * `cancelled`, or the refusal.
   */
  pdfExports: { openId: unknown; page: unknown; result: string }[];
  /**
   * Fail the next print with this error: WebView2's print to PDF, writing
   * nothing, or the print dialog, which then doesn't open.
   */
  failNextPrint: string | null;
  /**
   * Keep WebView2's next print to PDF going until `printed()`: the save
   * dialog has answered, and every other command goes on meanwhile.
   */
  holdPrint: boolean;
  printed: () => void;
  /**
   * Each link the webview asked Rust to open, in order: the address its
   * navigation names (src/host.ts, openLink()), which Rust's guard refuses
   * and opens outside the app (src-tauri/src/links.rs). The page doesn't
   * navigate.
   */
  linksOpened: string[];
  /** The updates (src-tauri/src/update.rs): see the top of this file. */
  update: ModelUpdate;
  /** A check that doesn't answer (`never`) answers now, as `next` says. */
  finishCheck: () => void;
  /** A download held (`holdDownload`) goes on now. */
  finishDownload: () => void;
  /**
   * The update's close request has waited too long: dropped, unanswered,
   * and `install_update` refused.
   */
  timeOutUpdate: () => void;
}

declare global {
  interface Window {
    rustModel: RustModel;
  }
}

/** Rust's refusal for an id whose document isn't open (document.rs). */
export const CLOSED = "that document has been closed, so nothing was written";

/** Rust's refusal for Save, or images, in an untitled document. */
export const NO_FILE = "the document is untitled: it has no file yet";

/** Rust's refusal for a reload of a document that isn't open (document.rs). */
export const NOT_RELOADED =
  "that document has been closed, so it wasn't reloaded";

/** Rust's refusal for a reload of an untitled document. */
export const NO_FILE_TO_RELOAD =
  "the document is untitled: it has no file to reload";

/** Rust's refusal for Reveal in File Explorer of a document that isn't open (document.rs). */
export const NOT_SHOWN = "that document has been closed, so it wasn't shown";

/** Rust's refusal for Reveal in File Explorer of an untitled document. */
export const NO_FILE_TO_SHOW = "the document is untitled: it has no file to show";

/** Rust's refusal for an export of an untitled document's images (export.rs). */
export const NO_FOLDER =
  "the document is untitled, so it has no folder to find the image in: save it first";

/**
 * The class of the print view's element (src/export/print.ts, PRINT_VIEW,
 * which this can't import: that module loads a stylesheet).
 * e2e/printView.spec.ts checks the two agree.
 */
export const PRINT_VIEW = "md-print-view";

/**
 * What `export_pdf` writes for a print that showed `html`, a print view's
 * export, on `page`: the model's stand-in for the PDF.
 */
export const modelPdf = (page: { size: string; margins: string }, html: string) =>
  `%PDF-1.7\n${page.size} ${page.margins}\n${html}\n%%EOF\n`;

/** What it writes with no print view: WebView2 prints the app's window. */
export const NO_PRINT_VIEW = "(no print view: the app's own window)";

/** The largest image an export puts inside its file: 20 MB (export.rs). */
export const IMAGE_LIMIT = 20 * 1024 * 1024;

/** The largest an export's images take its file: 200 MB (export.rs). */
export const TOTAL_LIMIT = 200 * 1024 * 1024;

/**
 * The `data:` URI an export puts in for an image file of `contentType`
 * that holds `contents` in `files`: its text's UTF-8 bytes, in base64.
 */
export const dataUri = (contentType: string, contents: string) =>
  `data:${contentType};base64,${Buffer.from(contents, "utf8").toString("base64")}`;

/** Where the model's unsaved folder is, for the paths of damaged copies. */
export const UNSAVED_FOLDER = "/data/unsaved";

/**
 * Two different texts that Save and the checks can't tell apart, in Rust
 * and here: one length, twelve bytes, and one checksum (Rust's
 * `testing::TWINS`). For what must go by a
 * file's text itself: closing a tab unasked, and removing a kept copy.
 */
export const TWINS = ["4PCV*)Pz1Lw\n", "m,v+<<32q`F\n"] as const;

/** update.rs's refusals, as the webview gets them. */
export const UPDATES_OFF =
  "AnotherMD doesn't update itself in this build, so nothing was asked or changed.";
export const NO_UPDATE_FOUND =
  "There's no update to install: check for updates first.";
export const UPDATE_BUSY = "An update is being installed already.";
export const UPDATE_WINDOW_CLOSING =
  "The update wasn't installed: the window is closing already, and hasn't answered yet. Nothing was changed.";
export const UPDATE_NO_PAGE =
  "The update wasn't installed: AnotherMD's window couldn't be asked to keep its tabs' text first. Nothing was changed.";
export const UPDATE_NO_ANSWER =
  "The update wasn't installed: AnotherMD's window didn't finish keeping its tabs' text within 5 minutes. Nothing was closed.";
export const UPDATE_DROPPED =
  "The update wasn't installed: the window was asked to close again before it had answered for the update. Nothing was closed for it.";
/** update.rs's refusal when the installer can't be started. */
export const installerNotStarted = (version: string, why: string) =>
  `The installer for AnotherMD ${version} couldn't be started: ${why}. AnotherMD stays open, as it was.`;
/** update.rs's refusal when closing would lose what the page didn't keep. */
export const updateUnsettled = (names: string[]) =>
  `The update wasn't installed: closing now would lose ${names.join(", ")}, which the window hasn't kept. AnotherMD stays open.`;
const UPDATE_SENTENCES = {
  off: UPDATES_OFF,
  nothing: NO_UPDATE_FOUND,
  busy: UPDATE_BUSY,
  windowClosing: UPDATE_WINDOW_CLOSING,
  noPage: UPDATE_NO_PAGE,
  noAnswer: UPDATE_NO_ANSWER,
  dropped: UPDATE_DROPPED,
};

/** Where a page's disk is kept between loads, with `restarts`. */
const DISK = "anothermd-e2e-rust-disk";
/**
 * What the App notes in sessionStorage for the page loaded after it
 * (src/document.ts), which a new start of the app doesn't have.
 */
const APP_NOTES = ["anothermd.answered-offers", "anothermd.closes"];
/**
 * With `survives`, what the page that goes says the next load is, before
 * the App's own handlers note anything: a reload under a Rust still
 * running, or the app starting again (`restartNext`).
 */
const NEXT_LOAD = "anothermd-e2e-next-load";
/** page.rs's GONE: the refusal for a call from a page that has gone. */
export const PAGE_GONE =
  "this page has been loaded again since it sent this, so nothing was changed";

/** The active document, as `model` has it, or null with none. */
export const activeDocument = (model: RustModel) =>
  model.documents.find((doc) => doc.id === model.active) ?? null;

/**
 * Before the page loads: replace Tauri's IPC with the model. `kept` is the
 * copies of kept unsaved text the last start left; with `restarts`, the
 * disk outlives a reload, which is the app starting again (see the top of
 * this file).
 */
export async function installRust(
  page: Page,
  files: Record<string, string>,
  offers: ModelOffer[] = [],
  passed: string | null = null,
  session: ModelSession | null = null,
  disk: { kept?: ModelKept[]; restarts?: boolean; survives?: boolean } = {},
) {
  if (disk.survives) {
    // Rust as the last page left it, outside the page, where a reload
    // doesn't reach: given as that page went, and taken as the next starts.
    let carried: string | null = null;
    await page.exposeBinding("__rustCarry", (_source, json: string) => {
      carried = json;
    });
    await page.exposeFunction("__rustCarried", () => carried);
  }
  await page.addInitScript(
    ({
      files: givenFiles,
      offers: givenOffers,
      passed,
      session: givenSession,
      givenKept,
      restarts,
      survives,
      diskKey,
      appNotes,
      nextLoadKey,
      pageGone,
      unsavedFolder,
      closed,
      noFile,
      notReloaded,
      noFileToReload,
      notShown,
      noFileToShow,
      noFolder,
      imageLimit,
      totalLimit,
      pattern,
      printViewClass,
      noPrintView,
      updateSentences,
    }) => {
      // A new start of the app, not a reload under a Rust still running,
      // as the page before says as it goes (`carry`): none of what a page
      // notes for the page loaded after it (src/document.ts), forgotten
      // before the App starts.
      const reload =
        survives && sessionStorage.getItem(nextLoadKey) === "reload";
      sessionStorage.removeItem(nextLoadKey);
      if (!reload) for (const key of appNotes) sessionStorage.removeItem(key);
      // The disk as the last run of the app left it, with `restarts`.
      const stored = restarts ? sessionStorage.getItem(diskKey) : null;
      const last = stored
        ? (JSON.parse(stored) as {
            files: Record<string, string>;
            offers: ModelOffer[];
            session: ModelSession | null;
            kept: ModelKept[];
          })
        : {
            files: givenFiles,
            offers: givenOffers,
            session: givenSession,
            kept: givenKept,
          };
      const { files, offers, session } = last;
      const rust: RustModel = {
        files,
        documents: [],
        tabs: [],
        active: null,
        closes: [],
        closedAs: [],
        closedWith: [],
        tabsSet: [],
        offers,
        recoveryChecks: 0,
        resolutions: [],
        openPicks: [],
        savePicks: [],
        saveDialogs: [],
        id: 0,
        title: "AnotherMD",
        titles: [],
        writes: [],
        reports: [],
        asked: [],
        failNextWrite: null,
        hold: null,
        release: () => {},
        recent: () => {},
        defer: null,
        resume: () => {},
        thenDefer: null,
        reject: null,
        stall: null,
        proceed: () => {},
        questions: [],
        answers: [],
        listeners: 0,
        notices: [],
        pendingClose: null,
        closeAnswers: [],
        askedHere: 0,
        hereAnswers: [],
        holdHere: false,
        hereUp: 0,
        answerHere: () => {},
        lateQuestions: false,
        sendLate: () => {},
        closed: false,
        windowCloses: [],
        windowActions: [],
        maximised: false,
        maximisedAsked: 0,
        systemMenus: [],
        reveals: [],
        maximiseLook: () => {},
        requestClose: () => "here",
        // Passed::from_args: the command line's file is the first.
        passed:
          passed === null
            ? []
            : [{ path: passed, number: 1, told: false, handed: false }],
        passes: passed === null ? 0 : 1,
        passedOpens: [],
        pass: () => "waiting",
        launch: () => "ignored",
        exit: () => {},
        newApps: [],
        raised: 0,
        // Session::load: a session of another version is none.
        session,
        lastSession: session?.version === 1 ? session : null,
        restored: false,
        sessionWrites: 0,
        closedTabs: [],
        restores: 0,
        reopens: [],
        windowThemes: [],
        // Rust's owner name: its start, its process and a count.
        run: `${Date.now()}-${Math.floor(Math.random() * 1e6)}-0`,
        kept: last.kept,
        keeping: [],
        keeps: [],
        failNextKeep: null,
        failKeeps: null,
        given: 0,
        live: null,
        pages: {},
        was: {},
        late: [],
        arrive: () => Promise.reject(new Error("no call is on its way")),
        restartNext: false,
        failNextRebind: false,
        failRemoves: false,
        failMarks: false,
        failSession: false,
        failFlushes: false,
        failFolderFlushes: false,
        failSessionFlushes: false,
        unflushed: {},
        powerCut: false,
        troubles: [],
        stopAt: null,
        stopped: false,
        watching: [],
        checks: [],
        reloads: [],
        unreadable: [],
        notUtf8: [],
        slow: null,
        answer: () => {},
        again: 100,
        holdAgain: false,
        lookAgain: () => {},
        lookingAgain: 0,
        outside: {
          change: () => {},
          replace: () => {},
          remove: () => {},
          move: () => {},
          putBack: () => {},
        },
        exportPicks: [],
        exportDialogs: [],
        exports: [],
        imageLimit,
        totalLimit,
        failNextExport: null,
        holdExportDialog: false,
        pick: () => {},
        pdfExport: "file",
        prints: [],
        printNow: () => null,
        pdfExports: [],
        failNextPrint: null,
        holdPrint: false,
        printed: () => {},
        linksOpened: [],
        update: {
          supported: false,
          current: "0.1.0",
          next: null,
          found: null,
          checks: 0,
          download: [{ received: 4096, total: 4096 }],
          failDownload: null,
          holdDownload: false,
          installing: false,
          pending: null,
          failStart: null,
          installed: [],
          results: [],
        },
        finishCheck: () => {},
        finishDownload: () => {},
        timeOutUpdate: () => {},
      };
      window.rustModel = rust;
      // Opening a link: the guard's part, in place of the navigation
      // (src/host.ts, openLink(), in a dev build).
      Object.assign(window, {
        __mdTestOpenLink: (address: string) => rust.linksOpened.push(address),
      });
      // The disk as the next run of the app finds it: as it reads, or, after
      // a power cut, as it was last flushed.
      const diskNow = () => {
        let kept = rust.kept;
        let session = rust.session;
        if (rust.powerCut) {
          // The disk as last flushed: each changed name leads to what it
          // led to then, each copy has the mark last flushed, and the
          // session is the one last flushed.
          const back = Object.values(rust.unflushed).flatMap((copy) =>
            copy === null ? [] : [copy],
          );
          kept = rust.kept
            .flatMap((copy) =>
              copy.name in rust.unflushed
                ? back.filter((old) => old.name === copy.name)
                : [copy],
            )
            .concat(
              back.filter((old) => !rust.kept.some((c) => c.name === old.name)),
            )
            .map((copy) => ({
              ...copy,
              loose: copy.looseOnDisk ?? copy.loose,
            }));
          if (rust.sessionOnDisk !== undefined) session = rust.sessionOnDisk;
        }
        return {
          files: rust.files,
          offers: rust.offers,
          session,
          kept: kept.map((copy) => {
            const plain = { ...copy };
            delete plain.looseOnDisk;
            return plain;
          }),
        };
      };
      // The disk, kept for the next run of the app.
      const persist = () => {
        if (!restarts) return;
        sessionStorage.setItem(diskKey, JSON.stringify(diskNow()));
      };
      addEventListener("pagehide", persist);
      const name = (path: string | null) =>
        path === null ? "Untitled" : path.slice(path.lastIndexOf("/") + 1);
      // Document::name: its file's, or Untitled, or Recovered, with its
      // tab's number if it has one.
      const nameOf = (doc: ModelDocument) => {
        if (doc.path !== null) return name(doc.path);
        const untitled = doc.keptFor ? "Recovered" : "Untitled";
        return doc.number === undefined ? untitled : `${untitled} ${doc.number}`;
      };
      // Document::shown, which starts Rust's messages about a document:
      // its file's path, or its name, number and all.
      const shownOf = (doc: ModelDocument) => doc.path ?? nameOf(doc);
      const folder = (path: string) => path.slice(0, path.lastIndexOf("/"));
      // Documents::title: the active document's.
      const retitle = () => {
        const doc = rust.documents.find((d) => d.id === rust.active);
        rust.title = doc
          ? `${doc.modified ? "• " : ""}${nameOf(doc)} — AnotherMD`
          : "AnotherMD";
        rust.titles.push(rust.title);
      };
      // Tauri rejects with Rust's error string, not an Error.
      function refuse(message: string): never {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- as Tauri does.
        throw message;
      }
      // Documents::document. Tauri rejects a call missing an argument
      // before Rust runs.
      const current = (openId: unknown) => {
        if (typeof openId !== "number") refuse("missing required key openId");
        return rust.documents.find((d) => d.id === openId) ?? refuse(closed);
      };
      // `holding`: the open document, other than `except`, whose file is
      // `path`.
      const holding = (path: string, except: number | null = null) =>
        rust.documents.find((d) => d.path === path && d.id !== except);
      // Opened::AlreadyOpen.
      const alreadyOpen = (doc: ModelDocument) => ({
        kind: "alreadyOpen",
        id: doc.id,
        path: doc.path,
      });
      // Keeping: what document `id` has kept.
      const keepingOf = (id: number) =>
        rust.keeping.find((keeping) => keeping.id === id);
      // A document added: nothing kept, and its text, edit 0, needs none.
      // One restored from the copy `restored` has it, bound or not.
      const follow = (
        id: number,
        restored: string | null = null,
        bound = false,
      ) =>
        rust.keeping.push({
          id,
          copy: restored,
          hasCopy: restored !== null,
          bound: restored !== null && bound,
          kept: restored === null ? null : 0,
          clean: restored === null ? 0 : null,
        });
      // document.rs's `reached`: the app stops here if told to, as a crash
      // would, with the disk as it is.
      const reached = (point: string) => {
        if (rust.stopAt !== point) return;
        rust.stopped = true;
        persist();
        throw new Error(`stopped at ${point}`);
      };
      // The copy `name` in the folder, if it is there.
      const copyNamed = (name: string | null) =>
        rust.kept.find((copy) => copy.name === name);
      // The name `name` in the unsaved folder is about to change: what it
      // leads to now is what it led to when the folder was last flushed,
      // unless it has changed since then already.
      const changing = (name: string) => {
        if (name in rust.unflushed) return;
        const copy = copyNamed(name);
        rust.unflushed[name] = copy ? { ...copy } : null;
      };
      // keep.rs's `flush_folder`: whether the unsaved folder was flushed.
      // Once it is, every name in it is on disk as it reads.
      const flushFolder = () => {
        if (rust.failFolderFlushes) return false;
        rust.unflushed = {};
        return true;
      };
      // Unsaved::remove: `gone` once it is removed and the folder flushed.
      // One that can't be removed is `still` where it was; one removed,
      // with the folder not flushed since, may be back after a power cut
      // (`unflushed`). The folder is flushed even if no copy was there.
      const removeCopy = (name: string) => {
        if (copyNamed(name)) {
          if (rust.failRemoves) return "still";
          changing(name);
          rust.kept = rust.kept.filter((copy) => copy.name !== name);
        }
        return flushFolder() ? "gone" : "unflushed";
      };
      // keep.rs's `NotGone`, as it is said.
      const notGone = (why: "still" | "unflushed") =>
        why === "still"
          ? "it couldn't be removed: it is in use"
          : "it was removed, but its folder couldn't be flushed: the disk failed";
      // Unsaved::loosen and Unsaved::bind: whether the mark was written and
      // flushed. Marking loose flushes the folder first, copy or no copy.
      // The mark is written and flushed whatever the copy reads as: one
      // written before, and not flushed, reads as written.
      const mark = (name: string, loose: boolean) => {
        if (loose && !flushFolder()) return false;
        const copy = copyNamed(name);
        if (!copy) return true;
        if (rust.failMarks) return false;
        if (rust.failFlushes) {
          // Written, not flushed: on disk it is as it was last flushed.
          copy.looseOnDisk ??= copy.loose ?? false;
          copy.loose = loose;
          return false;
        }
        copy.loose = loose;
        delete copy.looseOnDisk;
        return true;
      };
      // What becomes of the copy `name`, which isn't gone for good
      // (Documents::left_behind): one still there is marked loose, if it
      // can be.
      const leftBehind = (name: string, why: "still" | "unflushed") =>
        why === "unflushed"
          ? "A start after a power cut may bring its text back, as unsaved changes"
          : mark(name, true)
            ? "It is still there, and the next start brings its text back in a Recovered tab"
            : "It is still there, and couldn't be marked either, so the next start may bring its text back, as unsaved changes";
      // Documents::copy_trouble: told once for a document, until its copy
      // is written or removed again.
      const copyTrouble = (keeping: ModelKeeping, message: string) => {
        if (keeping.told) return;
        keeping.told = true;
        rust.troubles.push(message);
      };
      // Keeping::clean: the text of `edit` is in the file, or unchanged.
      const clean = (doc: ModelDocument, edit: unknown) => {
        const keeping = keepingOf(doc.id);
        if (!keeping) return;
        const at = typeof edit === "number" ? edit : keeping.kept;
        if (at === null) return;
        keeping.clean = Math.max(keeping.clean ?? at, at);
        // Keeping::settle_held.
        if (keeping.held && keeping.held.edit <= at) keeping.held = null;
        if (keeping.kept !== null && keeping.kept > at) return;
        // The name, tried again if it couldn't be removed before.
        if (keeping.copy !== null) {
          const gone = removeCopy(keeping.copy);
          if (gone === "gone") {
            keeping.hasCopy = false;
            keeping.told = false;
            keeping.unsure = false;
          } else {
            // Keeping::stuck: not gone for good, and not the document's.
            const left = leftBehind(keeping.copy, gone);
            keeping.hasCopy = true;
            copyTrouble(
              keeping,
              `${shownOf(doc)}: the copy AnotherMD kept of its unsaved text, in ${unsavedFolder}, is no longer needed, but ${notGone(gone)}. ${left}`,
            );
          }
          keeping.bound = false;
          saveSession();
        }
      };
      // Documents::not_rebound: the copy couldn't be marked bound again, or
      // written again, after a save or a reload (`after`).
      const notRebound = (
        doc: ModelDocument,
        keeping: ModelKeeping,
        after: string,
      ) =>
        copyTrouble(
          keeping,
          `${shownOf(doc)}: the copy AnotherMD keeps of this tab's unsaved text, in ${unsavedFolder}, couldn't be written again after the ${after}: it is in use. It is still there, as it was kept. Until the text is kept again, a start after a crash brings it back as a Recovered tab, not as this file's`,
        );
      // Documents::loosen_copy: before a save or a reload (`after`) changes
      // what the copy's header says, the copy is marked loose
      // (Unsaved::loosen), or nothing changes, refused with `refusal`; the
      // session stops naming it (Keeping::unbind). Whether it was bound.
      const loosenCopy = (
        doc: ModelDocument,
        after: string,
        refusal: string,
      ) => {
        const keeping = keepingOf(doc.id);
        if (keeping && keeping.copy !== null && !mark(keeping.copy, true)) {
          // Documents::unmarked: the mark may have been written all the
          // same, and not flushed. A copy this state has bound is then
          // marked bound again, as after any save that writes nothing.
          if (
            copyNamed(keeping.copy)?.loose &&
            keeping.hasCopy &&
            keeping.bound
          ) {
            keeping.bound = false;
            if (mark(keeping.copy, false)) {
              keeping.bound = true;
              keeping.told = false;
              keeping.unsure = false;
            } else {
              notRebound(doc, keeping, after);
            }
            saveSession();
          }
          refuse(refusal);
        }
        const unbound = keeping?.hasCopy === true && keeping.bound;
        if (keeping && unbound) {
          keeping.bound = false;
          saveSession();
        }
        return unbound;
      };
      // document.rs's `rebind_copy`, keep.rs's `rebind`: a copy that stayed
      // through a save or a reload (`after`) holds a later edit. It is
      // written again, bound, for the file, and the contents, just saved or
      // reloaded; if that fails it stays as it was, loose.
      const rebindCopy = (
        doc: ModelDocument,
        path: string,
        contents: string,
        after: string,
      ) => {
        const keeping = keepingOf(doc.id);
        const later =
          keeping !== undefined &&
          keeping.kept !== null &&
          (keeping.clean === null || keeping.kept > keeping.clean);
        if (!keeping?.hasCopy || keeping.bound || !later) return;
        const copy = copyNamed(keeping.copy);
        const failed = rust.failNextRebind;
        rust.failNextRebind = false;
        reached("rebinding");
        if (copy && !failed) {
          // Written anew, bound, and moved over its name; then the folder
          // is flushed, or the webview told that it wasn't.
          changing(copy.name);
          copy.path = path;
          copy.disk = contents;
          copy.loose = false;
          delete copy.looseOnDisk;
          const flushed = flushFolder();
          reached("rebound");
          keeping.bound = true;
          keeping.unsure = !flushed;
          if (flushed) keeping.told = false;
          else
            copyTrouble(
              keeping,
              `${path}: the copy AnotherMD keeps of this tab's unsaved text was written again after the ${after}, but its folder, ${unsavedFolder}, couldn't be flushed: the disk failed. Until the text is kept again, a start after a power cut may bring it back as a Recovered tab, not as this file's`,
            );
        } else {
          notRebound(doc, keeping, after);
        }
      };
      // recovery.rs's `checksum`: FNV-1a, 64 bits, of `text`'s UTF-8
      // bytes, as sixteen hex digits. Four 16-bit limbs, low first, since
      // a number holds 53 bits; times the prime 2^40 + 0x1b3.
      const checksum = (text: string) => {
        let [a, b, c, d] = [0x2325, 0x8422, 0x9ce4, 0xcbf2];
        for (const byte of new TextEncoder().encode(text)) {
          a ^= byte;
          const low = a * 0x1b3;
          const mid = b * 0x1b3 + (low >>> 16);
          const high = c * 0x1b3 + (mid >>> 16) + ((a << 8) & 0xffff);
          const top =
            d * 0x1b3 + (high >>> 16) + (a >>> 8) + ((b << 8) & 0xffff);
          [a, b, c, d] = [low, mid, high, top].map((limb) => limb & 0xffff);
        }
        return [d, c, b, a]
          .map((limb) => limb.toString(16).padStart(4, "0"))
          .join("");
      };
      // save.rs's `Fingerprint`, which Save and the checks go by: whether
      // `now`, what a file holds, has the length and the checksum of
      // `then`, what it held. So two different texts can pass for the
      // same, as in Rust; what needs to know that a file holds a text
      // compares the texts (`close_document`, and a start's
      // `discardSame`). A file that isn't there has neither.
      const sameFingerprint = (now: string | null, then: string | null) =>
        now === then ||
        (now !== null &&
          then !== null &&
          new TextEncoder().encode(now).length ===
            new TextEncoder().encode(then).length &&
          checksum(now) === checksum(then));
      // watch.rs's `Watch`: what the checks have of document `id`, made as
      // it is first needed, counting as unchanged.
      const watchOf = (id: number) => {
        let watch = rust.watching.find((w) => w.id === id);
        if (!watch) {
          watch = {
            id,
            told: "unchanged",
            era: 0,
            matched: 0,
            went: false,
          };
          rust.watching.push(watch);
        }
        return watch;
      };
      // Watch::matches: the file holds the document's text, as the app's
      // own save or reload left it; no reply says so.
      const matches = (id: number) => {
        const watch = watchOf(id);
        watch.era += 1;
        watch.matched += 1;
        watch.told = "unchanged";
        watch.went = false;
      };
      // Watch::missed: a read of the app's own found no file, or couldn't
      // read it. It counts as gone, and the next checks say again what
      // they find.
      const missed = (id: number) => {
        const watch = watchOf(id);
        watch.went = true;
        watch.told = "untold";
      };
      // Whether `path` is one the next read can't read (`unreadable`):
      // taken off the list if so.
      const unreadableOnce = (path: string) => {
        const at = rust.unreadable.indexOf(path);
        if (at !== -1) rust.unreadable.splice(at, 1);
        return at !== -1;
      };
      // Checks run one at a time (watch.rs's `Checking`): the last one's
      // end.
      let checking = Promise.resolve();
      // Another program's hand on the files. `before` is what each file
      // held before the first change since it was last put back.
      const before = new Map<string, string | undefined>();
      const touch = (path: string) => {
        if (!before.has(path)) before.set(path, rust.files[path]);
      };
      rust.outside = {
        change(path, text) {
          touch(path);
          rust.files[path] = text;
        },
        replace(path, text) {
          touch(path);
          delete rust.files[path];
          rust.files[path] = text;
        },
        remove(path) {
          touch(path);
          delete rust.files[path];
        },
        move(from, to) {
          const text = rust.files[from];
          if (text === undefined) throw new Error(`${from}: no file to move`);
          touch(from);
          touch(to);
          delete rust.files[from];
          rust.files[to] = text;
        },
        putBack(path) {
          if (!before.has(path)) return;
          const text = before.get(path);
          before.delete(path);
          if (text === undefined) delete rust.files[path];
          else rust.files[path] = text;
        },
      };
      // Whether the webview has been told the session can't be written.
      let sessionTold = false;
      // Session::written: what the file holds, as far as Rust knows.
      let written =
        rust.lastSession === null ? null : JSON.stringify(rust.lastSession);
      // Documents::save_session, by Record::of: once the last session has
      // been restored, and only if it has changed.
      const saveSession = () => {
        if (!rust.restored) return;
        const untabbed = rust.documents.filter(
          (d) => !rust.tabs.includes(d.id),
        );
        const tabbed = rust.tabs.flatMap((id) =>
          rust.documents.filter((d) => d.id === id),
        );
        const tabs: { path?: string; unsaved?: string }[] = [];
        let active: number | null = null;
        for (const doc of [...tabbed, ...untabbed]) {
          if (doc.id === rust.active) active = tabs.length;
          const keeping = keepingOf(doc.id);
          const copy =
            keeping?.hasCopy && keeping.bound ? keeping.copy : null;
          if (doc.path !== null || copy !== null)
            tabs.push({
              ...(doc.path === null ? {} : { path: doc.path }),
              ...(copy === null ? {} : { unsaved: copy }),
            });
        }
        if (active !== null && active >= tabs.length)
          active = tabs.length > 0 ? tabs.length - 1 : null;
        const next = { version: 1, tabs, active };
        if (JSON.stringify(next) === written) return;
        // Session::save: until a write has worked, and been flushed, what
        // the file holds isn't known, so the next change writes it
        // whatever it is. Told once, until a write of it works again.
        written = null;
        const failed = rust.failSession
          ? "it is read-only"
          : rust.failSessionFlushes
            ? "it was written, but its folder couldn't be flushed, so a power cut could undo that: the disk failed"
            : null;
        if (failed !== null) {
          if (!rust.failSession) {
            // Written, not flushed: on disk it is the one last flushed.
            if (rust.sessionOnDisk === undefined)
              rust.sessionOnDisk = rust.session;
            rust.session = next;
          }
          if (!sessionTold)
            rust.troubles.push(
              `AnotherMD couldn't record which tabs are open, in /config/session.json: ${failed}. If it stops before it can, the next start brings back the tabs it last recorded, and any unsaved text it has kept`,
            );
          sessionTold = true;
          return;
        }
        sessionTold = false;
        written = JSON.stringify(next);
        rust.session = next;
        delete rust.sessionOnDisk;
        rust.sessionWrites += 1;
      };
      // session.rs's `nearest`: the document the tab at `at` came back as,
      // or the nearest after it that did, or else before it.
      const nearest = (cameBack: (number | null)[], at: number) =>
        cameBack.slice(at).find((id) => id !== null) ??
        cameBack
          .slice(0, at)
          .reverse()
          .find((id) => id !== null) ??
        null;
      // page.rs: the generation a call carries, and whether a call from it
      // may change anything (`Pages::allows`). `creating` is the generation
      // of the call that adds documents now (`Documents::for_page`).
      let creating = 0;
      // Document::page: each document added is the page's whose call adds it.
      const adding = (id: number) => (rust.pages[id] = creating);
      const pageOfDoc = (id: number) => rust.pages[id] ?? 0;
      const generationOf = (options: unknown) => {
        const value = new Headers(
          (options as { headers?: HeadersInit } | undefined)?.headers,
        ).get("anothermd-page");
        return value !== null && /^\d+$/.test(value) ? Number(value) : null;
      };
      const allows = (page: number | null): page is number =>
        page !== null &&
        page <= rust.given &&
        (rust.live === null || page >= rust.live);
      // Documents::gone: each document a page took over from an older one,
      // by the id it had, for text that reaches Rust for it late.
      type Gone = {
        file: string | null;
        disk: string | null;
        shown: string;
        kept: number | null;
        clean: number | null;
        late: string | null;
      };
      let gone = new Map<number, Gone>();
      // Documents::strays: text Rust holds for no open document, which
      // reached it late.
      type Stray = {
        gone: number;
        name: string | null;
        file: string | null;
        disk: string | null;
        shown: string;
        text: string;
        told: boolean;
        quiet: boolean;
      };
      let strays: Stray[] = [];
      // A write of a copy that fails, as `failNextKeep` and `failKeeps` say:
      // the error, or null.
      const copyFails = () => {
        const failure = rust.failNextKeep ?? rust.failKeeps;
        rust.failNextKeep = null;
        return failure;
      };
      // Keeping::hold: a keep of `text` couldn't be written.
      const hold = (keeping: ModelKeeping, edit: number, text: string) => {
        const behind =
          (keeping.held !== undefined &&
            keeping.held !== null &&
            keeping.held.edit > edit) ||
          (keeping.hasCopy && keeping.kept !== null && keeping.kept >= edit) ||
          (keeping.clean !== null && keeping.clean > edit);
        if (!behind) keeping.held = { edit, text };
      };
      const late =
        "its last changes reached AnotherMD only after the page loaded again";
      // Stray::in_file: its file's own text, which its file holds still.
      const inFile = (stray: Stray) =>
        stray.quiet && stray.file !== null && rust.files[stray.file] === stray.text;
      // Documents::write_stray: in a Recovered copy of its own, loose, for
      // its file. Null if it was written, or the error.
      const writeStray = (stray: Stray): string | null => {
        if (stray.name === null) {
          rust.id += 1;
          stray.name = `${rust.run}-${rust.id}.unsaved`;
        }
        const was = gone.get(stray.gone);
        if (was) was.late = stray.name;
        const failure = copyFails();
        if (failure !== null) return failure;
        const name = stray.name;
        changing(name);
        const copy: ModelKept = {
          name,
          path: stray.file,
          disk: stray.disk,
          text: stray.text,
          owner: rust.run,
          loose: true,
        };
        const at = rust.kept.findIndex((kept) => kept.name === name);
        if (at === -1) rust.kept.push(copy);
        else rust.kept[at] = copy;
        flushFolder();
        if (!stray.quiet)
          rust.troubles.push(
            `${stray.shown}: ${late}. They are kept now, in ${unsavedFolder}, and the next start brings them back in a Recovered tab`,
          );
        return null;
      };
      // Documents::write_strays: each text held for no open document.
      const writeStrays = () => {
        const waiting = strays;
        strays = [];
        for (const stray of waiting) {
          const failure = writeStray(stray);
          if (failure === null) continue;
          if (!stray.told)
            rust.troubles.push(
              `${stray.shown}: ${late}, and couldn't be kept in ${unsavedFolder}: ${failure}. AnotherMD holds them, tries again, and asks before it closes without them`,
            );
          stray.told = true;
          strays.push(stray);
        }
      };
      // Text Rust held that couldn't be written as a page took the
      // documents over, for a tab of that page (Documents::add_held).
      // `was`: every id the document it was held for had, if a page took
      // it over (Held::was), for the document it comes back as.
      type Held = { file: string | null; text: string; was: number[] };
      // Documents::take_strays: written now if they can be, or dropped if
      // their files hold them; the rest given back, for tabs.
      const takeStrays = () => {
        const held: Held[] = [];
        const waiting = strays;
        strays = [];
        for (const stray of waiting)
          if (writeStray(stray) !== null && !inFile(stray))
            held.push({ file: stray.file, text: stray.text, was: [] });
        return held;
      };
      // Documents::keep_late: text for a document that went with its page,
      // reaching Rust after the take-over.
      const keepLate = (id: number, edit: number, text: string) => {
        const was = gone.get(id) ?? refuse(closed);
        if (was.kept !== null && was.kept >= edit) return false;
        was.kept = edit;
        const quiet =
          was.clean !== null &&
          was.clean >= edit &&
          was.file !== null &&
          rust.files[was.file] === text;
        const waiting = strays.find((stray) => stray.gone === id);
        if (waiting) {
          waiting.text = text;
          waiting.quiet = quiet;
        } else
          strays.push({
            gone: id,
            name: was.late,
            file: was.file,
            disk: was.disk,
            shown: was.shown,
            text,
            told: false,
            quiet,
          });
        writeStrays();
        if (strays.some((stray) => stray.gone === id))
          refuse(
            `${was.shown}: its last changes reached AnotherMD only after the page loaded again, and couldn't be kept yet in ${unsavedFolder}`,
          );
        return true;
      };
      // Documents::offers_for: the recovery copies of the file at `path`,
      // as an open, or a tab coming back with kept text, gives them.
      const offersOf = (path: string) =>
        rust.offers
          .filter((offer) => offer.path === path)
          .map(({ id, path, savedAt }) => ({ id, path, savedAt }));
      // `restore_session`'s reply.
      type Reply = {
        opened: { id: number }[];
        failed: { path: string; reason: string }[];
        active: number | null;
        kept: {
          id: number;
          path: string | null;
          contents: string;
          file: string | null;
          keptFor: string | null;
          held?: boolean;
          unflushed?: boolean;
          recovery: { id: number; path: string; savedAt: number }[];
        }[];
        tabs: number[];
        activeTab: number | null;
        damaged: { path: string; reason: string }[];
      };
      const emptyReply = (): Reply => ({
        opened: [],
        failed: [],
        active: null,
        kept: [],
        tabs: [],
        activeTab: null,
        damaged: [],
      });
      // A copy that isn't whole, said and left.
      const damagedCopy = (copy: ModelKept) => {
        const path = `${unsavedFolder}/${copy.name}`;
        return {
          path,
          reason: `${path}: this kept unsaved text is damaged: it doesn't match its length or checksum, so it wasn't restored; it is still there`,
        };
      };
      // session.rs's `restore_from`: the tabs of the session `last`, with the
      // copies `left`. With `taking`, as a page takes the documents over:
      // no copy is removed, and no recovery copies are offered.
      const restoreFrom = (
        last: ModelSession | null,
        left: ModelKept[],
        taking: boolean,
      ) => {
        const reply = emptyReply();
        // Documents::add_kept: for its file only if it is marked bound,
        // the session vouches for it (`own`) and no document has the
        // file open. Otherwise untitled, as Recovered.
        const addKept = (copy: ModelKept, vouched: boolean) => {
          const own = vouched && !copy.loose;
          const untitled =
            copy.path !== null && (!own || holding(copy.path) !== undefined);
          const path = untitled ? null : copy.path;
          rust.id += 1;
          adding(rust.id);
          rust.documents.push({
            id: rust.id,
            path,
            disk: path === null ? null : copy.disk,
            found: null,
            modified: true,
            ...(untitled ? { keptFor: copy.path } : {}),
          });
          follow(rust.id, copy.name, own && !untitled);
          const now = path === null ? undefined : rust.files[path];
          reply.kept.push({
            id: rust.id,
            path,
            contents: copy.text,
            file:
              path === null
                ? null
                : now === undefined
                  ? "gone"
                  : // keep.rs's `compare`: by the fingerprint.
                    sameFingerprint(now, copy.disk)
                    ? "unchanged"
                    : "changed",
            keptFor: untitled ? copy.path : null,
            recovery: path === null || taking ? [] : offersOf(path),
          });
          return rust.id;
        };
        // Documents::discard_same, for a copy no tab comes back from:
        // one whose file holds its text now, the texts themselves
        // compared, unless a document has that file open with unsaved
        // text of its own, or that is an untitled document's and
        // empty, brings nothing back, and is removed; but as a page takes
        // the documents over, one with a file is left where it is.
        const discardSame = (copy: ModelKept) => {
          const holder = copy.path === null ? undefined : holding(copy.path);
          const same =
            copy.path === null
              ? copy.text === ""
              : !holder?.modified && rust.files[copy.path] === copy.text;
          if (same && (!taking || copy.path === null)) removeCopy(copy.name);
          return same;
        };
        // Copies the session names, but not for their file.
        const strayCopies: ModelKept[] = [];
        const cameBack: (number | null)[] = [];
        const all: (number | null)[] = [];
        for (const tab of last?.tabs ?? []) {
          const copy = left.find((copy) => copy.name === tab.unsaved);
          if (copy) left.splice(left.indexOf(copy), 1);
          // The session vouches for a copy it names for a tab with the
          // copy's file, or an untitled tab for an untitled copy.
          const own =
            copy !== undefined &&
            !copy.loose &&
            (tab.path ?? null) === copy.path;
          // As a page takes the documents over, the copy of a tab that
          // comes back from its file stays its own (`keep_clean_copy`).
          let keepClean: ModelKept | null = null;
          if (copy) {
            // A copy whose file holds its text brings nothing back.
            // The tab's own goes once the tab is back from the read
            // that found the text there (document.rs's `open_same`):
            // here the tab is opened just below, from the same files,
            // with nothing in between. An untitled tab's goes on the
            // read alone.
            const same =
              own && typeof copy.path === "string"
                ? holding(copy.path)
                  ? discardSame(copy)
                  : rust.files[copy.path] === copy.text &&
                    (taking ? (keepClean = copy) : removeCopy(copy.name), true)
                : tab.path === undefined && discardSame(copy);
            if (same) {
              // Nothing of it to bring back.
            } else if (own || tab.path === undefined) {
              cameBack.push(null);
              all.push(addKept(copy, own));
              continue;
            } else {
              strayCopies.push(copy);
            }
          }
          const path = tab.path;
          if (typeof path !== "string" || !path.startsWith("/")) {
            cameBack.push(null);
            all.push(null);
          } else if (rust.files[path] === undefined && !holding(path)) {
            reply.failed.push({
              path,
              reason: `${path} is no longer there: it was moved or deleted`,
            });
            cameBack.push(null);
            all.push(null);
          } else {
            const opened = openPath(path, "No such file", false, !taking);
            // Never a file that couldn't be read, which openPath refuses
            // for the session (open_from_session).
            const id = opened.id ?? refuse(`${path}: not opened`);
            if (keepClean !== null && opened.kind === "opened") {
              const keeping = keepingOf(id);
              if (keeping)
                Object.assign(keeping, {
                  copy: keepClean.name,
                  hasCopy: true,
                  bound: true,
                  kept: 0,
                  clean: 0,
                });
            }
            if (reply.kept.some((kept) => kept.id === id)) {
              cameBack.push(null);
            } else {
              if (!reply.opened.some((other) => other.id === id))
                reply.opened.push({ ...opened, id });
              cameBack.push(id);
            }
            all.push(id);
          }
        }
        // The copies the session doesn't vouch for, after its tabs:
        // those it names for another file, untitled, then the rest,
        // untitled too, unless there's no session to ask: then a copy
        // marked bound comes back as its file's.
        for (const copy of strayCopies)
          if (!discardSame(copy)) all.push(addKept(copy, false));
        for (const copy of left)
          if (!discardSame(copy)) all.push(addKept(copy, last === null));
        const at = last?.active;
        if (typeof at === "number" && at < cameBack.length) {
          reply.active = nearest(cameBack, at);
          reply.activeTab = nearest(all, at);
        }
        for (const id of all)
          if (id !== null && !reply.tabs.includes(id)) reply.tabs.push(id);
        return reply;
      };
      // session.rs's `restore`, once per start: the last session, with the
      // copies of runs that have stopped, now this run's (Unsaved::take_left);
      // damaged ones said, and left.
      const restoreStart = () => {
        if (rust.restored) return emptyReply();
        const last = rust.lastSession;
        rust.lastSession = null;
        const left: ModelKept[] = [];
        const damaged: Reply["damaged"] = [];
        for (const copy of rust.kept) {
          if (copy.running || copy.owner === rust.run) continue;
          if (copy.damaged) {
            damaged.push(damagedCopy(copy));
            continue;
          }
          copy.owner = rust.run;
          left.push(copy);
        }
        const reply = restoreFrom(last, left, false);
        reply.damaged.unshift(...damaged);
        rust.restored = true;
        return reply;
      };
      // Documents::record_of: the session of the documents `docs`, as Rust
      // has them.
      const recordOf = (docs: ModelDocument[]): ModelSession => {
        const ids = docs.map((doc) => doc.id);
        const tabbed = rust.tabs.filter((id) => ids.includes(id));
        const order = [...tabbed, ...ids.filter((id) => !tabbed.includes(id))];
        const tabs: { path?: string; unsaved?: string }[] = [];
        let active: number | null = null;
        for (const id of order) {
          const doc = docs.find((d) => d.id === id);
          if (!doc) continue;
          if (id === rust.active) active = tabs.length;
          const keeping = keepingOf(id);
          const copy = keeping?.hasCopy && keeping.bound ? keeping.copy : null;
          if (doc.path !== null || copy !== null)
            tabs.push({
              ...(doc.path === null ? {} : { path: doc.path }),
              ...(copy === null ? {} : { unsaved: copy }),
            });
        }
        if (active !== null && active >= tabs.length)
          active = tabs.length > 0 ? tabs.length - 1 : null;
        return { version: 1, tabs, active };
      };
      // Documents::write_held: the text a document holds, written to its
      // copy as a keep would, bound, before a page takes it over.
      const writeHeld = (doc: ModelDocument) => {
        const keeping = keepingOf(doc.id);
        const held = keeping?.held;
        if (!keeping || !held) return;
        keeping.held = null;
        if (keeping.hasCopy && keeping.kept !== null && keeping.kept >= held.edit)
          return;
        if (copyFails() !== null) {
          keeping.held = held;
          return;
        }
        const name = keeping.copy ?? `${rust.run}-${doc.id}.unsaved`;
        keeping.copy = name;
        changing(name);
        const copy: ModelKept = {
          name,
          path: doc.path,
          disk: doc.disk,
          text: held.text,
          owner: rust.run,
        };
        const at = rust.kept.findIndex((kept) => kept.name === name);
        if (at === -1) rust.kept.push(copy);
        else rust.kept[at] = copy;
        keeping.unsure = !flushFolder();
        keeping.kept = held.edit;
        keeping.hasCopy = true;
        keeping.bound = true;
      };
      // Documents::take: the documents `docs` leave, each copy as it is,
      // each remembered for late text; the text held of them, given back
      // for tabs of the page taking them over.
      const takeDocs = (docs: ModelDocument[]) => {
        const left: ModelKept[] = [];
        const damaged: Reply["damaged"] = [];
        const held: Held[] = [];
        // The copies whose folder couldn't be flushed since they were
        // written (Keeping::unsure).
        const unsure: string[] = [];
        for (const doc of docs) {
          const keeping = keepingOf(doc.id);
          const shown = shownOf(doc);
          if (keeping?.hasCopy && keeping.copy !== null) {
            const copy = copyNamed(keeping.copy);
            if (copy?.damaged) damaged.push(damagedCopy(copy));
            else if (copy) left.push(copy);
            if (keeping.unsure === true) unsure.push(keeping.copy);
          }
          let kept = keeping?.hasCopy ? keeping.kept : null;
          if (keeping?.held) {
            kept = Math.max(kept ?? 0, keeping.held.edit);
            held.push({
              file: doc.path ?? doc.keptFor ?? null,
              text: keeping.held.text,
              was: [...(rust.was[doc.id] ?? []), doc.id],
            });
          }
          gone.set(doc.id, {
            file: doc.path,
            disk: doc.disk,
            shown,
            kept,
            clean: keeping?.clean ?? null,
            late: null,
          });
        }
        const ids = docs.map((doc) => doc.id);
        rust.documents = rust.documents.filter((d) => !ids.includes(d.id));
        rust.keeping = rust.keeping.filter((k) => !ids.includes(k.id));
        rust.watching = rust.watching.filter((w) => !ids.includes(w.id));
        rust.tabs = rust.tabs.filter((id) => !ids.includes(id));
        if (rust.active !== null && ids.includes(rust.active)) rust.active = null;
        return { left, damaged, held, unsure };
      };
      // Documents::add_held: an untitled document, Recovered if the text
      // was for a file, with unsaved changes and no copy, which holds the
      // text as its edit 0; given back after the rest of `reply`.
      const addHeld = ({ file, text, was }: Held, reply: Reply) => {
        rust.id += 1;
        adding(rust.id);
        if (was.length > 0) rust.was[rust.id] = was;
        rust.documents.push({
          id: rust.id,
          path: null,
          disk: null,
          found: null,
          modified: true,
          ...(file !== null ? { keptFor: file } : {}),
        });
        rust.keeping.push({
          id: rust.id,
          copy: null,
          hasCopy: false,
          bound: false,
          kept: null,
          clean: null,
          held: { edit: 0, text },
        });
        reply.kept.push({
          id: rust.id,
          path: null,
          contents: text,
          file: null,
          keptFor: file,
          held: true,
          recovery: [],
        });
        reply.tabs.push(rust.id);
      };
      // session.rs's `merge`: the last session restored, with what a page
      // took over before it, as one reply.
      const merge = (start: Reply, taken: Reply): Reply => {
        const ids = taken.tabs;
        const opened = start.opened.filter(
          (o) => !("kind" in o && o.kind === "alreadyOpen" && ids.includes(o.id)),
        );
        const failed = [...start.failed];
        for (const f of taken.failed)
          if (!failed.some((other) => other.path === f.path)) failed.push(f);
        const tabs = [...start.tabs];
        for (const id of taken.tabs) if (!tabs.includes(id)) tabs.push(id);
        const all = [...opened, ...taken.opened];
        const fromFiles = new Set(all.map((o) => o.id));
        return {
          opened: all,
          failed,
          active:
            start.active !== null && fromFiles.has(start.active)
              ? start.active
              : taken.active,
          kept: [...start.kept, ...taken.kept],
          tabs,
          activeTab: start.activeTab ?? taken.activeTab,
          damaged: [...start.damaged, ...taken.damaged],
        };
      };
      // session.rs's `take_over`.
      const takeOver = (page: number) => {
        const older = rust.documents.filter((doc) => pageOfDoc(doc.id) < page);
        const again = rust.restored || older.length > 0;
        for (const doc of older) writeHeld(doc);
        let taken = emptyReply();
        const held: Held[] = [];
        let previous: { id: number; was: number[] }[] = [];
        if (older.length > 0) {
          const record = recordOf(older);
          // Documents::take's `left`: each document taken, for
          // `came_back`.
          const before = older.map((doc) => {
            const keeping = keepingOf(doc.id);
            return {
              id: doc.id,
              was: rust.was[doc.id] ?? [],
              path: doc.path,
              copy: keeping?.hasCopy ? keeping.copy : null,
            };
          });
          const took = takeDocs(older);
          const { left, damaged } = took;
          held.push(...took.held);
          // Unsaved::flush: a copy whose folder couldn't be flushed since
          // it was written is on disk once this works.
          const unsure = took.unsure.length > 0 && !flushFolder() ? took.unsure : [];
          // Written once they are all back, not as each comes back.
          const restored = rust.restored;
          rust.restored = false;
          taken = restoreFrom(record, left, true);
          taken.damaged.unshift(...damaged);
          rust.restored = restored;
          previous = cameBack(before, taken.tabs);
          // Documents::unsure_again: each document back from such a copy is
          // unsure of it still, and the reply says so.
          for (const keeping of rust.keeping) {
            if (!keeping.hasCopy || keeping.copy === null) continue;
            if (!unsure.includes(keeping.copy)) continue;
            keeping.unsure = true;
            const kept = taken.kept.find((one) => one.id === keeping.id);
            if (kept) kept.unflushed = true;
          }
        }
        const back = rust.restored ? taken : merge(restoreStart(), taken);
        // What still can't be written comes back in tabs of its own.
        held.push(...takeStrays());
        for (const one of held) {
          addHeld(one, back);
          // Held for a document taken, it came back from that one too.
          if (one.was.length > 0) previous.push({ id: rust.id, was: one.was });
        }
        // Documents::provisional_tabs, for a page loaded again only.
        if (again) {
          const tabs = back.tabs.filter((id) =>
            rust.documents.some((d) => d.id === id),
          );
          tabs.push(...rust.tabs.filter((id) => !back.tabs.includes(id)));
          rust.active =
            (back.activeTab !== null && tabs.includes(back.activeTab)
              ? back.activeTab
              : null) ??
            rust.active ??
            tabs[0] ??
            null;
          rust.tabs = tabs;
          saveSession();
        }
        // Restored::previous, left out when empty.
        return {
          ...back,
          again,
          gone: false,
          ...(previous.length > 0 ? { previous } : {}),
        };
      };
      // Documents::came_back: which of the documents a page took over,
      // `before`, each of `ids` came back from, each once: one with a file
      // as the document with that file, one with none as the document with
      // no file that has its copy. Each remembers the ids that one had.
      const cameBack = (
        before: {
          id: number;
          was: number[];
          path: string | null;
          copy: string | null;
        }[],
        ids: number[],
      ) => {
        const left = [...before];
        const back: { id: number; was: number[] }[] = [];
        for (const id of ids) {
          const doc = rust.documents.find((d) => d.id === id);
          if (!doc) continue;
          const keeping = keepingOf(id);
          const copy = keeping?.hasCopy ? keeping.copy : null;
          const at = left.findIndex((one) =>
            one.path !== null
              ? doc.path === one.path
              : doc.path === null && one.copy !== null && one.copy === copy,
          );
          if (at === -1) continue;
          const [one] = left.splice(at, 1);
          const was = [...one.was, one.id];
          rust.was[id] = was;
          back.push({ id, was });
        }
        return back;
      };
      // document.rs's `saved_late`: a save of a document that went with its
      // page keeps its text in a Recovered copy, and writes no file. Null for
      // any other save.
      const savedLate = (openId: unknown, text: string, edit: unknown) => {
        if (
          typeof openId !== "number" ||
          rust.documents.some((d) => d.id === openId) ||
          !gone.has(openId)
        )
          return null;
        try {
          keepLate(openId, typeof edit === "number" ? edit : Number.MAX_SAFE_INTEGER, text);
        } catch (refusal) {
          return String(refusal);
        }
        return `${pageGone}: nothing was written to the file, and its text is kept`;
      };
      const held = async (cmd: string) => {
        if (rust.hold !== cmd) return;
        rust.hold = null;
        await new Promise<void>((resolve) => (rust.release = resolve));
      };
      // Keeping::turn: the end of the line for each document whose turn
      // is taken or waited for. `cmd`, a command about document `openId`,
      // takes its turn: nothing to wait for if the turn is free and the
      // command isn't to stall there (`stall`), so it acts at once, as
      // every command of the model does. Otherwise it gets its place in
      // the line: `ready` resolves once those before it have ended, and,
      // if it stalls, `proceed()` has been called; `done` ends its turn.
      const turns = new Map<number, Promise<void>>();
      const takeTurn = (cmd: string, openId: unknown) => {
        if (typeof openId !== "number") return null;
        const stall = rust.stall === cmd;
        const earlier = turns.get(openId);
        if (!stall && !earlier) return null;
        if (stall) rust.stall = null;
        let done = () => {};
        const mine = new Promise<void>((resolve) => (done = resolve));
        turns.set(openId, mine);
        void mine.then(() => {
          if (turns.get(openId) === mine) turns.delete(openId);
        });
        const ready = (earlier ?? Promise.resolve()).then(() =>
          stall
            ? new Promise<void>((resolve) => (rust.proceed = resolve))
            : undefined,
        );
        return { ready, done };
      };
      // A command that takes its document's turn, as `takeTurn` gives it:
      // `act` runs at once if there is nothing to wait for, and otherwise
      // in its turn, with the disk kept and the troubles told as it ends
      // (`run` did both too early).
      const inTurn = async <T>(
        cmd: string,
        openId: unknown,
        act: () => T,
      ): Promise<T> => {
        const turn = takeTurn(cmd, openId);
        if (!turn) return act();
        await turn.ready;
        try {
          if (rust.stopped) return await new Promise<never>(() => {});
          return act();
        } finally {
          turn.done();
          if (telling.has(cmd)) tellTroubles();
          persist();
        }
      };
      // open_path: the document that has `path` open already, or a new
      // one for it, read from `files`, or `missing` if it isn't there.
      // Either way the file is the most recent one, as the user opened it
      // (open_document), unless `recent` is false (open_from_session).
      const openPath = (
        path: string,
        missing: string,
        recent = true,
        offered = true,
      ) => {
        const open = holding(path);
        if (open) {
          if (recent) rust.recent(path);
          return alreadyOpen(open);
        }
        const contents = rust.files[path] ?? refuse(`${path}: ${missing}`);
        // A file whose bytes aren't UTF-8 (`notUtf8`) has its recovery
        // copies looked for before its bytes are decoded: an open the user
        // asked for gives them back, adding no document, and otherwise it
        // is refused, as an open from the session always is.
        if (rust.notUtf8.includes(path)) {
          const reason =
            "not valid UTF-8 (invalid utf-8 sequence of 1 bytes from index 0)";
          const recovery = offered ? offersOf(path) : [];
          if (!recent || recovery.length === 0)
            refuse(
              `${path}: ${reason}, so it wasn't opened, and nothing was changed`,
            );
          return { kind: "unreadable", path, reason, recovery };
        }
        rust.id += 1;
        adding(rust.id);
        rust.documents.push({
          id: rust.id,
          path,
          disk: contents,
          found: null,
          modified: false,
        });
        follow(rust.id);
        const offers = offered ? offersOf(path) : [];
        if (recent) rust.recent(path);
        saveSession();
        return {
          kind: "opened",
          id: rust.id,
          path,
          contents,
          recovery: offers,
        };
      };
      // OpenFile::write, through write_document: the path written, or,
      // for Save, the conflict found (save.rs).
      const write = (
        cmd: string,
        openId: unknown,
        contents: string,
        target: string | null,
        overwrite: unknown,
        edit: unknown,
      ): string => {
        const record = (result: string) =>
          rust.writes.push(
            cmd === "save_file"
              ? { cmd, openId, contents, overwrite, result }
              : { cmd, openId, contents, result },
          );
        try {
          const doc = current(openId);
          if (typeof overwrite !== "boolean")
            refuse("missing required key overwrite");
          if (target !== null && holding(target, doc.id))
            refuse(
              `${target} is open in another tab, so nothing was written: close that tab first, or save under another name`,
            );
          const path = target ?? doc.path ?? refuse(noFile);
          // The document's copy is marked loose before anything is
          // written (Unsaved::loosen), or nothing is; the session stops
          // naming it (Keeping::unbind). If nothing is written after all, a
          // copy that was bound is marked bound again, and named again.
          const keeping = keepingOf(doc.id);
          const shown = shownOf(doc);
          reached("marking");
          const unbound = loosenCopy(
            doc,
            "save",
            `${shown}: nothing was written, because the copy AnotherMD keeps of this tab's unsaved text, in ${unsavedFolder}, couldn't be marked first as no longer that of the file it was kept for: it is in use. Nothing has changed, and saving again is safe`,
          );
          const unwritten = () => {
            if (!keeping || !unbound || keeping.copy === null) return;
            if (!mark(keeping.copy, false))
              return notRebound(doc, keeping, "save");
            keeping.bound = true;
            keeping.told = false;
            keeping.unsure = false;
            saveSession();
          };
          reached("writing");
          // Whatever comes of it, a check that noted the document before
          // drops what it found (watch.rs).
          watchOf(doc.id).era += 1;
          if (target === null) {
            const now = rust.files[path] ?? null;
            // save.rs's `Expect::refuses`: by the fingerprint, of the file
            // as last saved, and of what the user agreed to write over.
            const agreed =
              overwrite &&
              doc.found !== null &&
              (doc.found.contents === null
                ? now === null
                : sameFingerprint(now, doc.found.contents));
            if (
              (now === null || !sameFingerprint(now, doc.disk)) &&
              !agreed
            ) {
              doc.found = { contents: now };
              // Documents::write: a save's check that found the file gone.
              if (now === null) missed(doc.id);
              unwritten();
              const conflict = now === null ? "deleted" : "changed";
              record(conflict);
              return conflict;
            }
          }
          const failure = rust.failNextWrite;
          rust.failNextWrite = null;
          if (failure !== null) {
            unwritten();
            refuse(`${path}: ${failure}`);
          }
          rust.files[path] = contents;
          doc.path = path;
          doc.disk = contents;
          doc.found = null;
          delete doc.keptFor;
          // Its own write: not an outside change (watch.rs).
          matches(doc.id);
          saveSession();
          reached("written");
          clean(doc, edit);
          reached("cleaned");
          // Documents::record_recent, in write_document.
          rust.recent(path);
          rebindCopy(doc, path, contents, "save");
          retitle();
          saveSession();
          record(path);
          return path;
        } catch (refusal) {
          record(String(refusal));
          throw refusal;
        }
      };
      const bytes = (contents: string) =>
        new TextEncoder().encode(contents).length;
      // Tauri's callbacks, which a Channel registers to take its messages.
      const callbacks = new Map<number, (data: unknown) => void>();
      let callbackIds = 0;
      const transformCallback = (
        callback: (data: unknown) => void,
        once = false,
      ) => {
        callbackIds += 1;
        const id = callbackIds;
        callbacks.set(id, (data) => {
          if (once) callbacks.delete(id);
          callback(data);
        });
        return id;
      };
      const unregisterCallback = (id: number) => callbacks.delete(id);
      // Notices (unsaved.rs, Notices): the channel the webview gave, as
      // its callback's id, numbered by `listener`, and the generation of
      // the page that gave it.
      let channel: number | null = null;
      let listener = 0;
      let channelPage = 0;
      let sentOnChannel = 0;
      const send = (notice: unknown) => {
        const callback = channel === null ? undefined : callbacks.get(channel);
        if (!callback) return null;
        rust.notices.push(notice);
        callback({ message: notice, index: sentOnChannel });
        sentOnChannel += 1;
        return listener;
      };
      // title_bar.rs: Rust's Maximise button telling the page how to draw
      // its own.
      rust.maximiseLook = (look) => {
        send({ kind: "maximise", look });
      };
      // Notices::asking: the webview told whether any of Rust's own
      // questions is up, as one shows and as one is answered.
      const lateNotices: unknown[] = [];
      const asking = (up: boolean) => {
        rust.hereUp = Math.max(0, rust.hereUp + (up ? 1 : -1));
        const notice = { kind: "question", up: rust.hereUp > 0 };
        if (rust.lateQuestions) lateNotices.push(notice);
        else send(notice);
      };
      rust.sendLate = () => {
        for (const notice of lateNotices.splice(0)) send(notice);
      };
      // ask_here: Close Without Saving closes the window (close_now), and
      // tells the webview nothing more, as the page goes with it.
      const heldHere: ((answer: "close" | "cancel") => void)[] = [];
      rust.answerHere = (answer) => {
        const answered = heldHere.shift();
        if (!answered) throw new Error("none of Rust's own questions is up");
        answered(answer);
      };
      const askHere = () => {
        rust.askedHere += 1;
        asking(true);
        const answered = (answer: "close" | "cancel") => {
          if (answer === "close") rust.closed = true;
          else asking(false);
        };
        if (rust.holdHere) heldHere.push(answered);
        else answered(rust.hereAnswers.shift() ?? "cancel");
        return "here" as const;
      };
      // Closing::request. With no page to tell, Rust asks while any
      // document is open: its flag can be an edit behind.
      let requests = 0;
      let pendingListener = 0;
      rust.requestClose = () => {
        if (rust.pendingClose !== null && pendingListener === listener)
          return askHere();
        const request = requests + 1;
        const sentOn = send({ kind: "close", request });
        if (sentOn === null) {
          // Documents::is_empty: no document, and no text held for none.
          if (rust.documents.length > 0 || strays.length > 0) return askHere();
          rust.closed = true;
          return "close";
        }
        // A page loaded since is told afresh: an update's request the page
        // before was told of is dropped, unanswered.
        if (rust.update.pending !== null)
          endUpdate({ error: updateSentences.dropped });
        requests = request;
        rust.pendingClose = request;
        pendingListener = sentOn;
        return "webview";
      };
      // update.rs: how the install waiting for its close request's answer
      // ends (`UpdateClose`), and the version it installs.
      type UpdateEnd = { ok: "cancelled" | "installing" } | { error: string };
      let updateWaiter: ((end: UpdateEnd) => void) | null = null;
      let installingVersion = "";
      const endUpdate = (end: UpdateEnd) => {
        const waiter = updateWaiter;
        updateWaiter = null;
        rust.update.pending = null;
        waiter?.(end);
      };
      // Closing::request_update: never Rust's own question. The request's
      // number, or why it wasn't made.
      const requestUpdateClose = (): number | string => {
        if (rust.pendingClose !== null && pendingListener === listener)
          return updateSentences.windowClosing;
        const request = requests + 1;
        const sentOn = send({ kind: "close", request, update: true });
        if (sentOn === null) return updateSentences.noPage;
        requests = request;
        rust.pendingClose = request;
        pendingListener = sentOn;
        rust.update.pending = request;
        return request;
      };
      // close_and_install's time limit: the request is dropped.
      rust.timeOutUpdate = () => {
        if (rust.update.pending === null) return;
        if (rust.pendingClose === rust.update.pending) rust.pendingClose = null;
        endUpdate({ error: updateSentences.noAnswer });
      };
      // check_update: the check that is asking, which every call meanwhile
      // waits for.
      let updateCheck: Promise<ModelFound | null> | null = null;
      // Passed::asked: whether the App has asked for the file waiting as it
      // started.
      let asked = false;
      // Passed::tell: tell the webview about each file waiting that it
      // hasn't been told about, in order, if the App has asked as it
      // started, and there is a page to tell. A notice that can't be sent
      // leaves its file, and those after it, untold.
      const tell = () => {
        if (!asked) return;
        for (const waiting of rust.passed) {
          if (waiting.told) continue;
          if (send({ kind: "open", request: waiting.number }) === null) return;
          waiting.told = true;
        }
      };
      // Passed::pass: after the files waiting already.
      const pass = (path: string, handed: boolean) => {
        rust.passes += 1;
        const waiting = { path, number: rust.passes, told: false, handed };
        rust.passed.push(waiting);
        tell();
        return waiting.told ? "told" : "waiting";
      };
      rust.pass = (path) => pass(path, false);
      // Passed::exited: whether the app is exiting.
      let exited = false;
      // passed.rs's `on_second_launch`: its file, if it has one, is passed,
      // and the window comes to the front, file or not. Once the app is
      // exiting, a new app opens it, and no window comes forward.
      rust.launch = (path) => {
        if (path !== null && exited) {
          rust.newApps.push(path);
          return "newApp";
        }
        const passed = path === null ? "ignored" : pass(path, true);
        rust.raised += 1;
        return passed;
      };
      // passed.rs's `on_exit` (Passed::exit): the files a second launch
      // handed over that are still waiting each go to a new app, in order.
      rust.exit = () => {
        exited = true;
        rust.newApps.push(
          ...rust.passed.filter(({ handed }) => handed).map(({ path }) => path),
        );
        rust.passed = rust.passed.filter(({ handed }) => !handed);
      };
      // images.rs's `IMAGE_TYPES`: the content type of an image file, by
      // its extension, in any case.
      const imageType = (path: string) => {
        const types: Record<string, string> = {
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          gif: "image/gif",
          webp: "image/webp",
          svg: "image/svg+xml",
        };
        const file = name(path);
        const dot = file.lastIndexOf(".");
        return dot <= 0 ? undefined : types[file.slice(dot + 1).toLowerCase()];
      };
      // images.rs's `linked_images`, as far as the model goes: the source
      // of each inline image, `![alt](source)` or `![alt](<source>)`.
      const linkedImages = (markdown: string) =>
        new Set(
          [...markdown.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]*)>|([^\s)]+))/g)].map(
            (match) => match[1] ?? match[2],
          ),
        );
      // images.rs's `decode`: the source with its `%XX` escapes decoded,
      // any other `%` kept; a network path is refused.
      const decodeSource = (reference: string) => {
        const bytes: number[] = [];
        const utf8 = new TextEncoder().encode(reference);
        const hex = (byte: number | undefined) =>
          byte === undefined ? NaN : parseInt(String.fromCharCode(byte), 16);
        for (let i = 0; i < utf8.length; i += 1) {
          const [high, low] = [hex(utf8[i + 1]), hex(utf8[i + 2])];
          if (utf8[i] === 0x25 && !Number.isNaN(high) && !Number.isNaN(low)) {
            bytes.push(high * 16 + low);
            i += 2;
          } else {
            bytes.push(utf8[i]);
          }
        }
        let decoded: string;
        try {
          decoded = new TextDecoder("utf-8", { fatal: true }).decode(
            new Uint8Array(bytes),
          );
        } catch {
          refuse("the image's path isn't UTF-8");
        }
        if (/^[/\\]{2}/.test(decoded))
          refuse(`${decoded}: a network path, which images can't use`);
        return decoded;
      };
      // images.rs's `resolve_image`, as text: the image file the source
      // names from the document's folder, `.` and `..` resolved, or the
      // source itself if it is absolute.
      const resolveImage = (document: string, reference: string) => {
        const decoded = decodeSource(reference);
        const names = decoded.startsWith("/")
          ? []
          : folder(document).split("/").filter(Boolean);
        for (const part of decoded.split("/")) {
          if (part === "..") names.pop();
          else if (part !== "" && part !== ".") names.push(part);
        }
        const image = `/${names.join("/")}`;
        if (rust.files[image] === undefined)
          refuse(`${decoded}: No such file or directory (os error 2)`);
        if (imageType(image) === undefined)
          refuse(`${image}: not an image file`);
        return image;
      };
      // images.rs's `folder_image`, with `route`: the source's route stays
      // inside the document's folder all the way, through nothing hidden.
      const folderImage = (document: string, reference: string) => {
        const decoded = decodeSource(reference);
        const outside = `${decoded}: outside the document's folder`;
        const prefix = `${folder(document)}/`;
        let below = decoded;
        if (decoded.startsWith("/"))
          below = decoded.startsWith(prefix)
            ? decoded.slice(prefix.length)
            : refuse(outside);
        let depth = 0;
        for (const part of below.split("/")) {
          if (part === "" || part === ".") continue;
          if (part === "..") {
            if (depth === 0) refuse(outside);
            depth -= 1;
          } else if (part.startsWith(".")) {
            refuse(`${decoded}: hidden, by its name or a folder's`);
          } else {
            depth += 1;
          }
        }
        return resolveImage(document, reference);
      };
      // images.rs's `allowed_image`: the linked rule for a source the
      // document has as an image, as opened or last saved, and the folder
      // rule for any other.
      const allowedImage = (doc: ModelDocument, reference: string) => {
        if (doc.path === null) refuse(noFolder);
        if (linkedImages(doc.disk ?? "").has(reference))
          return resolveImage(doc.path, reference);
        try {
          return folderImage(doc.path, reference);
        } catch (refused) {
          refuse(
            `${reference}: not an image the document links to, as it was opened or last saved, nor one in its folder that may load without a link: ${String(refused)}`,
          );
        }
      };
      // export.rs's `data_uri`: the image file as a `data:` URI, read only
      // if it is no larger than the limit.
      const imageUri = (image: string) => {
        if (unreadableOnce(image))
          refuse(`${image}: Permission denied (os error 13)`);
        const utf8 = new TextEncoder().encode(rust.files[image]);
        if (utf8.length > rust.imageLimit)
          refuse(
            `${image}: over ${Math.floor(rust.imageLimit / (1024 * 1024))} MB, so it was left as a link`,
          );
        let binary = "";
        for (const byte of utf8) binary += String.fromCharCode(byte);
        return `data:${imageType(image)};base64,${btoa(binary)}`;
      };
      // export.rs's `escape_attribute`.
      const escapeAttribute = (source: string) =>
        source
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#39;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
      // export.rs's `fill`: the chunks, with each image between them, put
      // in as a `data:` URI or left as written, each source resolved once,
      // and every image left from the first that would take the file, in
      // UTF-8 bytes, past `totalLimit`.
      const fill = (doc: ModelDocument, chunks: string[], images: string[]) => {
        const bytes = (text: string) => new TextEncoder().encode(text).length;
        const megabytes = Math.floor(rust.totalLimit / (1024 * 1024));
        const overTotal = (image: string) =>
          `${image}: with it, the file would be over ${megabytes} MB, so it was left as a link, and so was every image after it`;
        const afterTotal = (image: string) =>
          `${image}: an image before it would have taken the file over ${megabytes} MB, so it was left as a link`;
        // What the file holds after each image if every image after it is
        // left.
        const after: number[] = [];
        let tail = bytes(chunks[images.length]);
        for (let at = images.length - 1; at >= 0; at--) {
          after[at] = tail;
          tail += bytes(escapeAttribute(images[at])) + bytes(chunks[at]);
        }
        const put = new Map<string, string | null>();
        const listed = new Set<string>();
        const left: { source: string; why: string }[] = [];
        let embedded = 0;
        let html = "";
        let size = 0;
        let full = false;
        const write = (text: string) => {
          html += text;
          size += bytes(text);
        };
        images.forEach((source, at) => {
          write(chunks[at]);
          const fits = (uri: string) => size + uri.length + after[at] <= rust.totalLimit;
          const before = put.get(source);
          if (before === null) {
            write(escapeAttribute(source));
            return;
          }
          let why: string;
          try {
            const image = allowedImage(doc, source);
            if (before !== undefined && !full) {
              if (fits(before)) {
                write(before);
                embedded += 1;
                return;
              }
              full = true;
              why = overTotal(image);
            } else if (full) {
              why = afterTotal(image);
            } else {
              const uri = imageUri(image);
              if (fits(uri)) {
                put.set(source, uri);
                write(uri);
                embedded += 1;
                return;
              }
              full = true;
              why = overTotal(image);
            }
          } catch (refused) {
            why = String(refused);
          }
          write(escapeAttribute(source));
          if (!listed.has(source)) {
            listed.add(source);
            left.push({ source, why });
          }
          if (!put.has(source)) put.set(source, null);
        });
        write(chunks[images.length]);
        return { html, embedded, left };
      };
      // export.rs's `refuse_open_file`: a document that has closed, or a
      // path an open document has, its own included.
      const refuseOpenFile = (openId: number, path: string) => {
        if (!rust.documents.some((d) => d.id === openId)) refuse(closed);
        const open = holding(path);
        if (!open) return;
        const never =
          "so nothing was written: an export never replaces a file that is open in a tab.";
        refuse(
          open.id === openId
            ? `${path} is this document's own file, ${never} Export under another name`
            : `${path} is open in another tab, ${never} Close that tab first, or export under another name`,
        );
      };
      // What a print of the page shows now: the print view's export, or
      // null with none.
      rust.printNow = () => {
        const root = document.querySelector(`body > .${printViewClass}`)
          ?.shadowRoot?.firstElementChild;
        if (!root) return null;
        const rules = document.adoptedStyleSheets.flatMap((sheet) =>
          [...sheet.cssRules].map((rule) => rule.cssText),
        );
        return {
          html: root.innerHTML,
          text: root.textContent ?? "",
          images: [...root.querySelectorAll("img")].map((image) => ({
            src: image.getAttribute("src") ?? "",
            state: !image.complete
              ? "loading"
              : image.naturalWidth > 0
                ? "loaded"
                : "failed",
          })),
          page:
            rules.find((rule) => /^@page\b[^{]*\{[^}]*\bsize\s*:/.test(rule)) ??
            null,
          title: document.title,
        };
      };
      // pdf.rs's `Page`: `{ size, margins }`, and nothing else.
      const pageOf = (page: unknown) => {
        const refused = "invalid args `page` for command `export_pdf`";
        if (typeof page !== "object" || page === null || Array.isArray(page))
          refuse(`${refused}: not a page`);
        const given = page as Record<string, unknown>;
        const { size, margins } = given;
        if (size !== "a4" && size !== "letter")
          refuse(`${refused}: unknown size, expected \`a4\` or \`letter\``);
        if (margins !== "normal" && margins !== "narrow")
          refuse(
            `${refused}: unknown margins, expected \`normal\` or \`narrow\``,
          );
        const unknown = Object.keys(given).find(
          (key) => key !== "size" && key !== "margins",
        );
        if (unknown !== undefined)
          refuse(`${refused}: unknown field \`${unknown}\``);
        return { size: size as string, margins: margins as string };
      };
      // pdf.rs's `open_dialog`: the print dialog asked for, on the page as
      // it is now.
      const askForPrintDialog = (
        command: ModelPrint["command"],
        openId: number | null,
        page: unknown,
      ) => {
        const failure = rust.failNextPrint;
        rust.failNextPrint = null;
        if (failure !== null)
          refuse(`the print dialog couldn't be opened: ${failure}`);
        rust.prints.push({
          command,
          kind: "dialog",
          openId,
          page,
          view: rust.printNow(),
        });
        return { dialog: true };
      };
      const commands: Record<
        string,
        (args: Record<string, unknown>, options?: unknown) => Promise<unknown>
      > = {
        // page.rs's `start_page`.
        start_page() {
          rust.given += 1;
          return Promise.resolve(rust.given);
        },
        async open_file() {
          const path = rust.openPicks.shift();
          if (path === undefined) return null;
          const reply = openPath(path, "No such file");
          await held("open_file");
          return reply;
        },
        // recent.rs's `open_recent`, for the specs that don't have
        // e2e/recentModel.ts over this model, which keeps Rust's list and
        // answers this itself: the file at `path` opened as any is, with
        // no list to refuse it by. The App opens a file this way again
        // once a close of its document that was on its way has ended.
        async open_recent({ path }) {
          if (typeof path !== "string") refuse("missing required key path");
          const reply = openPath(
            path,
            "No such file or directory (os error 2)",
          );
          await held("open_recent");
          return reply;
        },
        // recent.rs's `recent_files`, for those specs too: no recent
        // files. The window with no file open asks for them.
        recent_files() {
          return Promise.resolve([]);
        },
        async new_file() {
          rust.id += 1;
          const id = rust.id;
          adding(rust.id);
          rust.documents.push({
            id,
            path: null,
            disk: null,
            found: null,
            modified: false,
          });
          follow(id);
          await held("new_file");
          return id;
        },
        async save_file({ openId, contents, overwrite, edit }) {
          const text = String(contents);
          const late = savedLate(openId, text, edit);
          if (late !== null) {
            await held("save_file");
            refuse(late);
          }
          const written = await inTurn("save_file", openId, () =>
            write("save_file", openId, text, null, overwrite, edit),
          );
          await held("save_file");
          return written === "changed" || written === "deleted"
            ? written
            : bytes(text);
        },
        async save_file_as({ openId, contents, edit }) {
          const late = savedLate(openId, String(contents), edit);
          if (late !== null) {
            await held("save_file_as");
            refuse(late);
          }
          const doc = current(openId);
          // A Recovered document's start at the file its text was kept for.
          const from = doc.path ?? doc.keptFor ?? null;
          rust.saveDialogs.push(
            from === null
              ? { name: "Untitled.md", folder: null }
              : { name: name(from), folder: folder(from) },
          );
          const picked = rust.savePicks.shift();
          if (picked === undefined || picked === null) return null;
          const text = String(contents);
          const path = await inTurn("save_file_as", openId, () =>
            write("save_file_as", openId, text, picked, true, edit),
          );
          await held("save_file_as");
          return [bytes(text), path];
        },
        // document.rs's `report_modified`. A report removes no copy: only
        // `discard` does, Don't Save as the window closes, in the
        // document's turn.
        async set_modified({ openId, modified, discard }) {
          let result = "ok";
          const report = () => {
            try {
              const doc = current(openId);
              if (typeof modified !== "boolean")
                refuse("missing required key modified");
              if (
                discard !== undefined &&
                discard !== null &&
                typeof discard !== "number"
              )
                refuse("invalid type for discard");
              doc.modified = modified;
              if (typeof discard === "number") clean(doc, discard);
              retitle();
            } catch (refusal) {
              result = String(refusal);
            }
            rust.reports.push(
              typeof discard === "number"
                ? { openId, modified, discard, result }
                : { openId, modified, result },
            );
          };
          if (typeof discard === "number")
            await inTurn("set_modified", openId, report);
          else report();
          if (result !== "ok") refuse(result);
          await held("set_modified");
          return null;
        },
        // document.rs's `forget_document`, and Documents::close.
        async close_document({ openId, how }) {
          let result = "ok";
          // `{ unchanged: text }`: the text the document's tab holds.
          const unchanged =
            typeof how === "object" &&
            how !== null &&
            typeof (how as { unchanged?: unknown }).unchanged === "string"
              ? (how as { unchanged: string }).unchanged
              : null;
          await inTurn("close_document", openId, () => {
            try {
              if (typeof openId !== "number")
                refuse("missing required key openId");
              if (how !== "discard" && how !== "leave" && unchanged === null)
                refuse("invalid value for how");
              const index = rust.documents.findIndex((d) => d.id === openId);
              if (index === -1)
                refuse(
                  `document ${openId} isn't open, so there was nothing to close`,
                );
              const doc = rust.documents[index];
              // With nothing unsaved, its file is read now, and the
              // document closes only if the file holds the text its tab
              // holds, which came with the close: the texts themselves
              // are compared, never their fingerprints (`read_same`).
              // Gone, unreadable, or other bytes: it doesn't close, and
              // nothing changes but that the file counts as gone, and
              // what the checks say next (Watch::missed). Before that, a
              // file that has gone since the document was last loaded or
              // saved (Watch::went) isn't read at all: the document
              // doesn't close, whatever is at the path by now
              // (Documents::start_look). An untitled document has no
              // file to read: it closes only if its tab is empty, and
              // nothing changes if not.
              const remove = how !== "leave";
              if (unchanged !== null && doc.path === null) {
                if (unchanged !== "") {
                  result = "kept";
                  return;
                }
              } else if (unchanged !== null && doc.path !== null) {
                if (
                  watchOf(doc.id).went ||
                  rust.files[doc.path] === undefined ||
                  unreadableOnce(doc.path) ||
                  rust.files[doc.path] !== unchanged
                ) {
                  missed(doc.id);
                  result = "kept";
                  return;
                }
              }
              rust.documents.splice(index, 1);
              // Its kept text goes with it (tried again if it couldn't be
              // removed before), unless nothing says its text is settled:
              // then it stays, marked loose. A copy that can't be removed
              // is marked loose, and the webview told.
              const keeping = keepingOf(doc.id);
              reached("removing");
              if (keeping && keeping.copy !== null) {
                if (!remove) mark(keeping.copy, true);
                else {
                  const gone = removeCopy(keeping.copy);
                  if (gone !== "gone")
                    rust.troubles.push(
                      `${shownOf(doc)}: as its tab closed, the copy AnotherMD kept of its unsaved text, in ${unsavedFolder}, was to go, but ${notGone(gone)}. ${leftBehind(keeping.copy, gone)}`,
                    );
                }
              }
              reached("removed");
              rust.keeping = rust.keeping.filter((k) => k.id !== doc.id);
              rust.watching = rust.watching.filter((w) => w.id !== doc.id);
              // Closed::record.
              if (doc.path !== null)
                rust.closedTabs = [
                  { id: doc.id, path: doc.path },
                  ...rust.closedTabs.filter((tab) => tab.path !== doc.path),
                ].slice(0, 20);
              rust.tabs = rust.tabs.filter((tab) => tab !== openId);
              if (rust.active === openId) rust.active = null;
              retitle();
              saveSession();
            } catch (refusal) {
              result = String(refusal);
            } finally {
              rust.closes.push({ openId, result });
              rust.closedAs.push(unchanged === null ? how : "unchanged");
              rust.closedWith.push(unchanged);
            }
          });
          if (result !== "ok" && result !== "kept") refuse(result);
          await held("close_document");
          return result === "ok";
        },
        // Documents::set_tabs.
        async set_tabs({ ids, active, numbered }) {
          let result = "ok";
          try {
            if (!Array.isArray(ids)) refuse("missing required key ids");
            if (!Array.isArray(numbered))
              refuse("missing required key numbered");
            if (active !== null && typeof active !== "number")
              refuse("invalid type for active");
            const seen = new Set<unknown>();
            for (const id of ids as unknown[]) {
              if (!rust.documents.some((d) => d.id === id))
                refuse(
                  `document ${String(id)} isn't open, so the tabs weren't changed`,
                );
              if (seen.has(id))
                refuse(
                  `document ${String(id)} is in two tabs, so the tabs weren't changed`,
                );
              seen.add(id);
            }
            if (active !== null && !seen.has(active))
              refuse(
                `document ${String(active)} isn't one of the tabs, so it can't be the active one`,
              );
            if (active === null && seen.size > 0)
              refuse("one of the tabs must be active");
            const numbers = new Map<number, number>();
            for (const pair of numbered as unknown[]) {
              const [id, number] = pair as [number, number];
              if (!seen.has(id))
                refuse(
                  `document ${String(id)} is numbered but isn't one of the tabs, so the tabs weren't changed`,
                );
              if (numbers.has(id))
                refuse(
                  `document ${String(id)} is numbered twice, so the tabs weren't changed`,
                );
              numbers.set(id, number);
            }
            // A document no tab shows, as it closes, keeps its number.
            for (const doc of rust.documents) {
              if (!seen.has(doc.id)) continue;
              const number = numbers.get(doc.id);
              if (number === undefined) delete doc.number;
              else doc.number = number;
            }
            rust.tabs = [...(ids as number[])];
            rust.active = active;
            retitle();
            saveSession();
          } catch (refusal) {
            result = String(refusal);
          }
          rust.tabsSet.push({ ids, active, numbered, result });
          if (result !== "ok") refuse(result);
          await held("set_tabs");
          return null;
        },
        async recovery_offers() {
          rust.recoveryChecks += 1;
          // None once the session is back (document.rs, `start_offers`).
          const offers = rust.restored
            ? []
            : rust.offers.map(({ id, path, savedAt }) => ({
                id,
                path,
                savedAt,
              }));
          await held("recovery_offers");
          return offers;
        },
        async resolve_recovery({ offer, restore }) {
          const record = (result: string) =>
            rust.resolutions.push({ offer, restore, result });
          const index = rust.offers.findIndex((o) => o.id === offer);
          if (index === -1 || typeof restore !== "boolean") {
            const refusal =
              "that recovery copy isn't on offer: it was dealt with already";
            record(refusal);
            refuse(refusal);
          }
          // Recovery::resolve: nothing is restored over a file a document
          // has open, and the copy stays on offer.
          const open = restore ? holding(rust.offers[index].path) : undefined;
          if (open) {
            record(`alreadyOpen ${open.id}`);
            await held("resolve_recovery");
            return alreadyOpen(open);
          }
          const [copy] = rust.offers.splice(index, 1);
          let reply = null;
          if (restore) {
            rust.files[copy.path] = copy.contents;
            // The copy's text, which is UTF-8.
            rust.notUtf8 = rust.notUtf8.filter((path) => path !== copy.path);
            reply = openPath(copy.path, "No such file");
          }
          record(restore ? copy.path : "removed");
          await held("resolve_recovery");
          return reply;
        },
        async ask_to_save({ openId, number }) {
          const doc = current(openId);
          if (
            number !== undefined &&
            number !== null &&
            typeof number !== "number"
          )
            refuse("invalid type for number");
          // Documents::asked_name: the number the close gives, if any, or
          // the one Rust last heard.
          rust.questions.push(
            nameOf(typeof number === "number" ? { ...doc, number } : doc),
          );
          const answer = rust.answers.shift() ?? "cancel";
          await held("ask_to_save");
          return answer;
        },
        async notices({ channel: given }, options) {
          // The Channel object, which Tauri sends as its callback's id.
          const id = (given as { id?: unknown } | undefined)?.id;
          if (typeof id !== "number") refuse("missing required key channel");
          // Notices::listen_from: an older page's channel, reaching Rust
          // after a newer page's, which may not have taken the documents
          // over yet, changes nothing.
          const page = generationOf(options) ?? 0;
          if (page < channelPage) refuse(pageGone);
          channelPage = page;
          channel = id;
          listener += 1;
          rust.listeners = listener;
          sentOnChannel = 0;
          // Notices::listen: a page loaded while one of Rust's own
          // questions is up is told at once.
          if (rust.hereUp > 0) send({ kind: "question", up: true });
          // Passed::listening: a new channel is a page loaded again, told
          // again about every file still waiting.
          for (const waiting of rust.passed) waiting.told = false;
          tell();
          // tell_troubles, which `run` calls once this returns.
          await held("notices");
          return null;
        },
        async answer_close({ request, close }, options) {
          rust.closeAnswers.push({ request, close });
          if (typeof request !== "number") refuse("missing required key request");
          if (typeof close !== "boolean") refuse("missing required key close");
          let closing = false;
          if (rust.pendingClose === request) {
            rust.pendingClose = null;
            // An update's request: its answer is the update's (update.rs).
            const update = rust.update.pending === request;
            if (!close && update) endUpdate({ ok: "cancelled" });
            if (close) {
              writeStrays();
              // Documents::unsettled: what closing would lose that the
              // page hasn't asked about. Then Rust asks itself.
              const page = generationOf(options);
              // Keeping::unkept: text on no disk, or in a copy newer than
              // its file whose folder couldn't be flushed since.
              const unkept = (keeping: ModelKeeping | undefined) =>
                !!keeping?.held ||
                (keeping?.unsure === true &&
                  keeping.hasCopy &&
                  keeping.kept !== null &&
                  (keeping.clean === null || keeping.kept > keeping.clean));
              const unsettled = [
                ...rust.documents
                  .filter(
                    (doc) =>
                      pageOfDoc(doc.id) !== page ||
                      (unkept(keepingOf(doc.id)) && !rust.tabs.includes(doc.id)),
                  )
                  .map(nameOf),
                ...strays.filter((stray) => !inFile(stray)).map((stray) => stray.shown),
              ];
              if (update) {
                // Never Rust's own question: the update is dropped. Or the
                // installer starts, with everything on disk, and the app
                // ends.
                const why = rust.update.failStart;
                rust.update.failStart = null;
                if (unsettled.length > 0)
                  endUpdate({
                    error: `The update wasn't installed: closing now would lose ${unsettled.join(", ")}, which the window hasn't kept. AnotherMD stays open.`,
                  });
                else if (why !== null)
                  endUpdate({
                    error: `The installer for AnotherMD ${installingVersion} couldn't be started: ${why}. AnotherMD stays open, as it was.`,
                  });
                else {
                  rust.update.installed.push({
                    version: installingVersion,
                    disk: structuredClone(diskNow()),
                  });
                  closing = true;
                  rust.closed = true;
                  endUpdate({ ok: "installing" });
                }
              } else if (unsettled.length > 0) askHere();
              else {
                closing = true;
                rust.closed = true;
              }
            }
          }
          await held("answer_close");
          return closing;
        },
        // Tauri's own `close` (core:window:allow-close, File > Exit): the
        // window's close request (Window::close emits CloseRequested), which
        // Rust stops and decides as it does the close button's.
        async "plugin:window|close"({ label }) {
          if (label !== "main") refuse(`window not found: ${String(label)}`);
          rust.windowCloses.push({ label, outcome: rust.requestClose() });
          await held("plugin:window|close");
          return null;
        },
        // The title bar's other buttons on Windows: Tauri's own
        // minimize, toggle_maximize and is_maximized. Maximising or
        // restoring changes the window's size, which the page hears of as
        // a resize, before Rust answers.
        async "plugin:window|minimize"({ label }) {
          if (label !== "main") refuse(`window not found: ${String(label)}`);
          rust.windowActions.push({ action: "minimize", label });
          await held("plugin:window|minimize");
          return null;
        },
        async "plugin:window|toggle_maximize"({ label }) {
          if (label !== "main") refuse(`window not found: ${String(label)}`);
          rust.windowActions.push({ action: "toggle_maximize", label });
          rust.maximised = !rust.maximised;
          window.dispatchEvent(new Event("resize"));
          await held("plugin:window|toggle_maximize");
          return null;
        },
        async "plugin:window|is_maximized"({ label }) {
          if (label !== "main") refuse(`window not found: ${String(label)}`);
          rust.maximisedAsked += 1;
          // As it is when Rust is asked, however late the answer comes.
          const maximised = rust.maximised;
          await held("plugin:window|is_maximized");
          return maximised;
        },
        // title_bar.rs, `show_system_menu`: where to open it, `pointer` or
        // `caption`, and nothing else.
        async show_system_menu({ place }) {
          if (place !== "pointer" && place !== "caption")
            refuse(
              `invalid args \`place\` for command \`show_system_menu\`: unknown variant \`${String(place)}\`, expected \`pointer\` or \`caption\``,
            );
          rust.systemMenus.push(place);
          await held("show_system_menu");
          return null;
        },
        // reveal.rs's `reveal_document`, on Windows: the document's file,
        // by its id, shown if it is there; nothing else is ever shown.
        async reveal_document(args) {
          const { openId } = args;
          const record = (result: string) =>
            rust.reveals.push({ args: { ...args }, result });
          try {
            if (typeof openId !== "number") refuse("missing required key openId");
            const doc =
              rust.documents.find((d) => d.id === openId) ?? refuse(notShown);
            const path = doc.path ?? refuse(noFileToShow);
            if (rust.files[path] === undefined)
              refuse(`${path} was moved or deleted`);
            record(path);
          } catch (refusal) {
            record(String(refusal));
            throw refusal;
          }
          await held("reveal_document");
          return null;
        },
        async open_passed(args) {
          // An Option: missing is None, as null is.
          const request = args.request ?? null;
          const record = (result: string) =>
            rust.passedOpens.push({ args: { ...args }, result });
          if (request !== null && typeof request !== "number")
            refuse("invalid type for request");
          // Passed::take: none once the window has closed (`close_now`
          // marks them closed): the file stays waiting, for a new app.
          if (rust.closed) {
            record("none");
            await held("open_passed");
            return null;
          }
          // Then the file the request's notice told of, or, with no
          // request, the first no notice has told of. Then the others
          // waiting are told.
          if (request === null) asked = true;
          const index = rust.passed.findIndex((waiting) =>
            request === null ? !waiting.told : waiting.number === request,
          );
          const [waiting] = index < 0 ? [] : rust.passed.splice(index, 1);
          tell();
          if (!waiting) {
            record("none");
            await held("open_passed");
            return null;
          }
          let reply;
          try {
            reply = openPath(
              waiting.path,
              "No such file or directory (os error 2)",
            );
          } catch (refusal) {
            record(String(refusal));
            throw refusal;
          }
          record(waiting.path);
          await held("open_passed");
          return reply;
        },
        // session.rs's `restore_session`: the first page of a run restores
        // the last session (`restore`), and a page loaded again, newer than
        // the live one, takes the documents over (`take_over`). Its opens
        // leave the recent files alone (open_from_session).
        async restore_session(_args, options) {
          rust.restores += 1;
          const page = generationOf(options);
          // Pages::take_over.
          if (
            page === null ||
            page > rust.given ||
            (rust.live !== null && page <= rust.live)
          ) {
            await held("restore_session");
            return { ...emptyReply(), again: false, gone: true };
          }
          rust.live = page;
          // restore_when_idle: until no turn of a document an older page
          // opened is taken or waited for; given up if a newer page asks.
          for (;;) {
            if (rust.live !== page) {
              await held("restore_session");
              return { ...emptyReply(), again: false, gone: true };
            }
            const busy = rust.documents
              .filter((doc) => pageOfDoc(doc.id) < page)
              .flatMap((doc) => turns.get(doc.id) ?? []);
            if (busy.length === 0) break;
            await Promise.all(busy);
          }
          creating = page;
          const reply = takeOver(page);
          await held("restore_session");
          return reply;
        },
        // keep.rs's `keep`, as `keep_unsaved` takes it: the text as raw
        // bytes, with the document and the edit number in the headers.
        async keep_unsaved(body, options) {
          const headers = new Headers(
            (options as { headers?: HeadersInit } | undefined)?.headers,
          );
          const record = (openId: unknown, edit: unknown, text: string) =>
            (result: string) =>
              rust.keeps.push({ openId, edit, text, result });
          const number = (name: string) => {
            const value = headers.get(name);
            return value !== null && /^\d+$/.test(value) ? Number(value) : null;
          };
          const openId = number("anothermd-document");
          const edit = number("anothermd-edit");
          const leaving = headers.has("anothermd-leaving");
          let text = "";
          let done = record(openId, edit, text);
          // Documents::keep_late: for a document that went with its page.
          if (
            typeof openId === "number" &&
            edit !== null &&
            body instanceof Uint8Array &&
            !rust.documents.some((d) => d.id === openId) &&
            gone.has(openId)
          ) {
            let late: string;
            try {
              late = new TextDecoder("utf-8", { fatal: true }).decode(body);
            } catch {
              return false;
            }
            done = record(openId, edit, late);
            try {
              const kept = keepLate(openId, edit, late);
              done(kept ? "kept late" : "dropped");
              await held("keep_unsaved");
              return kept;
            } catch (refusal) {
              done(String(refusal));
              throw refusal;
            }
          }
          // Why the keep fails though its copy is at its name.
          let unflushed: string | null = null;
          // Whether a keep was wanted: false if its copy, or its file, has
          // that edit's text or a later one.
          const keep = () => {
            if (!(body instanceof Uint8Array))
              refuse("keep_unsaved takes the text as the request's raw bytes");
            if (openId === null)
              refuse("missing or invalid header anothermd-document");
            if (edit === null) refuse("missing or invalid header anothermd-edit");
            const doc = current(openId);
            const shown = shownOf(doc);
            try {
              text = new TextDecoder("utf-8", { fatal: true }).decode(body);
            } catch {
              refuse(`${shown}: the text sent isn't valid UTF-8, so it wasn't kept`);
            }
            done = record(openId, edit, text);
            const keeping = keepingOf(doc.id);
            if (!keeping) throw new Error(`no keeping for ${doc.id}`);
            // Keeping::wanted: newer than the copy, or as new as a copy
            // that is unbound, or whose folder couldn't be flushed, which
            // the keep then writes whole.
            const again =
              (keeping.hasCopy && !keeping.bound) || keeping.unsure === true;
            let wanted =
              (keeping.kept === null ||
                edit > keeping.kept ||
                (edit === keeping.kept && again)) &&
              (keeping.clean === null || edit > keeping.clean);
            // Keeping::wanted_leaving: sent as the page went, it is kept
            // with nothing unsaved too, unless the copy has that edit, or
            // it is an untitled document's empty text.
            if (leaving) {
              const there =
                keeping.kept === edit &&
                keeping.hasCopy &&
                keeping.bound &&
                keeping.unsure !== true;
              const blank = text === "" && doc.path === null && !keeping.hasCopy;
              wanted =
                !blank &&
                (wanted ||
                  (!there && (keeping.kept === null || edit >= keeping.kept)));
            }
            if (!wanted) {
              done("dropped");
              return false;
            }
            const failure = copyFails();
            if (failure !== null) {
              hold(keeping, edit, text);
              refuse(
                `${shown}: its unsaved text couldn't be kept in ${unsavedFolder}: ${failure}`,
              );
            }
            const name = keeping.copy ?? `${rust.run}-${doc.id}.unsaved`;
            keeping.copy = name;
            const copy: ModelKept = {
              name,
              path: doc.path,
              disk: doc.disk,
              text,
              owner: rust.run,
            };
            changing(name);
            const at = rust.kept.findIndex((kept) => kept.name === name);
            if (at === -1) rust.kept.push(copy);
            else rust.kept[at] = copy;
            // The copy is at its name, and the document's; the keep has
            // worked only if the folder was flushed since.
            const flushed = flushFolder();
            keeping.kept = edit;
            keeping.hasCopy = true;
            keeping.bound = true;
            keeping.told = false;
            keeping.unsure = !flushed;
            if (keeping.held && keeping.held.edit <= edit) keeping.held = null;
            saveSession();
            if (!flushed)
              unflushed = `${shown}: its unsaved text was kept in ${unsavedFolder}, but that folder couldn't be flushed, so a power cut could still lose it: the disk failed`;
            done(unflushed ?? "kept");
            return true;
          };
          const kept = await inTurn("keep_unsaved", openId, () => {
            try {
              return keep();
            } catch (refusal) {
              done(String(refusal));
              throw refusal;
            }
          });
          // A keep that wrote: the disk takes writes, so what Rust holds
          // for no document is written too.
          if (kept) writeStrays();
          await held("keep_unsaved");
          if (unflushed !== null) refuse(unflushed);
          return kept;
        },
        // session.rs's `reopen`.
        async reopen_closed() {
          let reply = null;
          let reopened = "none";
          for (
            let tab = rust.closedTabs.shift();
            tab;
            tab = rust.closedTabs.shift()
          ) {
            if (!holding(tab.path) && rust.files[tab.path] === undefined)
              continue;
            reply = { closed: tab.id, ...openPath(tab.path, "No such file") };
            reopened = tab.path;
            break;
          }
          rust.reopens.push(reopened);
          await held("reopen_closed");
          return reply;
        },
        // watch.rs's `check`: the documents noted, their files read with
        // no lock held, those not there looked at once more after a wait,
        // then what was found recorded, less the documents the app has
        // written, reloaded or closed since they were noted.
        async check_files() {
          const earlier = checking;
          let done = () => {};
          checking = new Promise<void>((resolve) => (done = resolve));
          await earlier;
          const changes: ModelFileChange[] = [];
          try {
            const due = rust.documents.flatMap((doc) =>
              doc.path === null
                ? []
                : [
                    {
                      id: doc.id,
                      path: doc.path,
                      era: watchOf(doc.id).era,
                      toldGone: watchOf(doc.id).told === "gone",
                    },
                  ],
            );
            // watch.rs's `look`.
            const look = (path: string) => {
              const text = rust.files[path];
              return text === undefined
                ? ("nothing" as const)
                : unreadableOnce(path)
                  ? ("unreadable" as const)
                  : { text };
            };
            const looked: {
              id: number;
              era: number;
              sight: ReturnType<typeof look>;
              /** The file to look at again: one not there, and not told gone. */
              again: string | null;
            }[] = [];
            for (const { id, path, era, toldGone } of due) {
              if (rust.slow === path) {
                // A slow drive: the read waits, and everything else goes on.
                rust.slow = null;
                await new Promise<void>((resolve) => (rust.answer = resolve));
              }
              const sight = look(path);
              const again = sight === "nothing" && !toldGone ? path : null;
              looked.push({ id, era, sight, again });
            }
            if (looked.some(({ again }) => again !== null)) {
              // Only a file missing at both looks is gone. No lock is held
              // meanwhile, so every other command goes on.
              rust.lookingAgain += 1;
              if (rust.holdAgain) {
                rust.holdAgain = false;
                await new Promise<void>(
                  (resolve) => (rust.lookAgain = resolve),
                );
              } else {
                await new Promise((resolve) => setTimeout(resolve, rust.again));
              }
              for (const found of looked)
                if (found.again !== null) found.sight = look(found.again);
            }
            for (const { id, era, sight } of looked) {
              const doc = rust.documents.find((d) => d.id === id);
              const watch = watchOf(id);
              if (!doc || watch.era !== era) continue;
              let now: ModelWatch["told"];
              if (sight === "unreadable") {
                // Not told.
                continue;
              } else if (sight === "nothing") {
                // Missing at both looks, or told gone already. Whether or
                // not a reply says so again.
                watch.went = true;
                now = "gone";
              } else {
                // Watch::found: by the fingerprint, as Save checks.
                now = sameFingerprint(sight.text, doc.disk)
                  ? "unchanged"
                  : { changed: sight.text };
              }
              if (JSON.stringify(now) === JSON.stringify(watch.told)) continue;
              watch.told = now;
              changes.push({
                id,
                disk: typeof now === "string" ? now : "changed",
                after: watch.matched,
              });
            }
            rust.watching = rust.watching.filter((w) =>
              rust.documents.some((d) => d.id === w.id),
            );
            rust.checks.push(changes);
          } finally {
            done();
          }
          // What Rust holds for no document, tried again at each check.
          writeStrays();
          await held("check_files");
          return changes;
        },
        // document.rs's `reload_document`: `{ text }`, or `{ gone }` if no
        // file is there, or if nobody asked for the reload (`alone`) and
        // the file has gone since the document was last loaded or saved.
        async reload_document({ openId, alone }) {
          const reply = await inTurn("reload_document", openId, () => {
            let path: string;
            let now: string;
            try {
              if (typeof openId !== "number")
                refuse("missing required key openId");
              if (typeof alone !== "boolean")
                refuse("missing required key alone");
              const doc =
                rust.documents.find((d) => d.id === openId) ??
                refuse(notReloaded);
              path = doc.path ?? refuse(noFileToReload);
              const unchanged = "so it wasn't reloaded, and nothing was changed";
              const gone = (why: string) => {
                rust.reloads.push({ openId, result: why });
                return { gone: why };
              };
              // Documents::start_reload: nothing is read.
              if (alone && watchOf(doc.id).went)
                return gone(
                  `${path} was moved or deleted while this tab was open, so it wasn't reloaded without asking, and nothing was changed`,
                );
              const there = rust.files[path];
              if (there === undefined) {
                missed(doc.id);
                return gone(
                  `${path}: No such file or directory (os error 2), ${unchanged}`,
                );
              }
              now = there;
              if (unreadableOnce(path))
                refuse(`${path}: Permission denied (os error 13), ${unchanged}`);
              if (rust.notUtf8.includes(path))
                refuse(
                  `${path}: not valid UTF-8 (invalid utf-8 sequence of 1 bytes from index 0), ${unchanged}`,
                );
              // Its copy stays, whatever it holds: marked loose first, or
              // nothing changes; then written again for the text reloaded.
              // No reload removes one.
              loosenCopy(
                doc,
                "reload",
                `${path}: it wasn't reloaded, because the copy AnotherMD keeps of this tab's unsaved text, in ${unsavedFolder}, couldn't be marked first as no longer that of the file as it was kept: it is in use. Nothing has changed, and reloading again is safe`,
              );
              doc.disk = now;
              doc.found = null;
              matches(doc.id);
              rebindCopy(doc, path, now, "reload");
              // Documents::rebound: the session names the copy again.
              saveSession();
            } catch (refusal) {
              rust.reloads.push({ openId, result: String(refusal) });
              throw refusal;
            }
            rust.reloads.push({ openId, result: path });
            return { text: now };
          });
          await held("reload_document");
          return reply;
        },
        // export.rs's `export_html`.
        async export_html({ openId, chunks, images }) {
          const record = (result: string) =>
            rust.exports.push({ openId, images, result });
          let reply;
          try {
            if (typeof openId !== "number")
              refuse("missing required key openId");
            const strings = (given: unknown, key: string) => {
              if (!Array.isArray(given)) refuse(`missing required key ${key}`);
              const items = given as unknown[];
              if (!items.every((item) => typeof item === "string"))
                refuse(`invalid type for ${key}`);
              return items;
            };
            const pieces = strings(chunks, "chunks");
            const sources = strings(images, "images");
            // check_counts, before the dialog.
            if (pieces.length !== sources.length + 1)
              refuse(
                `the export came as ${pieces.length} pieces of HTML with ${sources.length} images to go between them, and there must be exactly one more piece than images, so nothing was written`,
              );
            // pick_export_path: the dialog suggests the document's name
            // with `.html`, in its folder; a Recovered document's are those
            // of the file its text was kept for.
            const asked = current(openId);
            const from = asked.path ?? asked.keptFor ?? null;
            const stem = (file: string) =>
              file.lastIndexOf(".") > 0
                ? file.slice(0, file.lastIndexOf("."))
                : file;
            rust.exportDialogs.push({
              name: `${stem(name(from))}.html`,
              folder: from === null ? null : folder(from),
              filter: "HTML",
              extensions: ["html", "htm"],
            });
            if (rust.holdExportDialog) {
              rust.holdExportDialog = false;
              await new Promise<void>((resolve) => (rust.pick = resolve));
            }
            const picked = rust.exportPicks.shift() ?? null;
            if (picked === null) {
              record("cancelled");
              return null;
            }
            // Once the dialog has answered: the document may have closed,
            // and its file, or the file picked, may be another's by now.
            refuseOpenFile(openId, picked);
            const filled = fill(current(openId), pieces, sources);
            // write_export, which checks again as it writes.
            refuseOpenFile(openId, picked);
            const failure = rust.failNextExport;
            rust.failNextExport = null;
            if (failure !== null)
              refuse(
                `${picked}: ${failure}; ${picked in rust.files ? "the file was left as it was" : "nothing was written"}`,
              );
            rust.files[picked] = filled.html;
            // The dialog may have been up: the disk is kept again here.
            persist();
            reply = {
              path: picked,
              bytes: bytes(filled.html),
              embedded: filled.embedded,
              left: filled.left,
            };
            record(picked);
          } catch (refusal) {
            record(String(refusal));
            throw refusal;
          }
          await held("export_html");
          return reply;
        },
        // pdf.rs's `export_pdf`.
        async export_pdf({ openId, page }) {
          const record = (result: string) =>
            rust.pdfExports.push({ openId, page, result });
          let reply;
          try {
            if (typeof openId !== "number")
              refuse("missing required key openId");
            const paper = pageOf(page);
            if (rust.pdfExport === "dialog") {
              // pdf_by_dialog: a closed document is refused first.
              current(openId);
              reply = askForPrintDialog("export_pdf", openId, page);
              record("dialog");
            } else {
              // pick_export_path, as `export_html`'s, for `.pdf`.
              const asked = current(openId);
              const from = asked.path ?? asked.keptFor ?? null;
              const stem = (file: string) =>
                file.lastIndexOf(".") > 0
                  ? file.slice(0, file.lastIndexOf("."))
                  : file;
              rust.exportDialogs.push({
                name: `${stem(name(from))}.pdf`,
                folder: from === null ? null : folder(from),
                filter: "PDF",
                extensions: ["pdf"],
              });
              if (rust.holdExportDialog) {
                rust.holdExportDialog = false;
                await new Promise<void>((resolve) => (rust.pick = resolve));
              }
              const picked = rust.exportPicks.shift() ?? null;
              if (picked === null) {
                record("cancelled");
                return null;
              }
              refuseOpenFile(openId, picked);
              // print_to_file: WebView2 prints the page, off every lock.
              if (rust.holdPrint) {
                rust.holdPrint = false;
                await new Promise<void>((resolve) => (rust.printed = resolve));
              }
              const unprinted = rust.failNextPrint;
              rust.failNextPrint = null;
              if (unprinted !== null)
                refuse(
                  `the PDF couldn't be made: ${unprinted}, so nothing was written`,
                );
              const view = rust.printNow();
              rust.prints.push({
                command: "export_pdf",
                kind: "pdf",
                openId,
                page,
                view,
              });
              const pdf = `%PDF-1.7\n${paper.size} ${paper.margins}\n${view?.html ?? noPrintView}\n%%EOF\n`;
              // write_export, which checks as it writes.
              refuseOpenFile(openId, picked);
              const failure = rust.failNextExport;
              rust.failNextExport = null;
              if (failure !== null)
                refuse(
                  `${picked}: ${failure}; ${picked in rust.files ? "the file was left as it was" : "nothing was written"}`,
                );
              rust.files[picked] = pdf;
              // The dialog may have been up: the disk is kept again here.
              persist();
              reply = { written: { path: picked, bytes: bytes(pdf) } };
              record(picked);
            }
          } catch (refusal) {
            record(String(refusal));
            throw refusal;
          }
          await held("export_pdf");
          return reply;
        },
        // pdf.rs's `print_export`: no arguments.
        async print_export() {
          const reply = askForPrintDialog("print_export", null, null);
          await held("print_export");
          return reply;
        },
        // update.rs's `update_info`: asks nothing.
        async update_info() {
          const reply = {
            current: rust.update.current,
            supported: rust.update.supported,
          };
          await held("update_info");
          return reply;
        },
        // update.rs's `check_update`: one check at a time.
        async check_update() {
          if (!rust.update.supported) refuse(updateSentences.off);
          updateCheck ??= (() => {
            rust.update.checks += 1;
            const asked =
              rust.update.next === "never"
                ? new Promise<void>((resolve) => (rust.finishCheck = resolve))
                : Promise.resolve();
            return asked.then(() => {
              updateCheck = null;
              rust.finishCheck = () => {};
              const next = rust.update.next;
              if (next === "never") refuse("AnotherMD couldn't check for updates: the check stopped. Nothing was changed.");
              if (next !== null && "error" in next) refuse(next.error);
              rust.update.found = next === null ? null : { ...next };
              return rust.update.found;
            });
          })();
          const reply = await updateCheck;
          await held("check_update");
          return reply;
        },
        // update.rs's `install_update`.
        async install_update() {
          const update = rust.update;
          try {
            if (!update.supported) refuse(updateSentences.off);
            if (update.installing) refuse(updateSentences.busy);
            if (update.found === null) refuse(updateSentences.nothing);
            update.installing = true;
            installingVersion = update.found.version;
            try {
              for (const { received, total } of update.download)
                send({ kind: "update", received, total });
              if (update.holdDownload) {
                update.holdDownload = false;
                await new Promise<void>((resolve) => (rust.finishDownload = resolve));
                rust.finishDownload = () => {};
              }
              const failed = update.failDownload;
              update.failDownload = null;
              if (failed !== null) refuse(failed);
              const request = requestUpdateClose();
              if (typeof request === "string") refuse(request);
              const ended = await new Promise<UpdateEnd>(
                (resolve) => (updateWaiter = resolve),
              );
              if ("error" in ended) refuse(ended.error);
              update.results.push(ended.ok);
              await held("install_update");
              return ended.ok;
            } finally {
              update.installing = false;
            }
          } catch (refusal) {
            if (typeof refusal === "string") update.results.push(refusal);
            throw refusal;
          }
        },
        // theme.rs's `set_window_theme`. An Option: missing is None.
        async set_window_theme(args) {
          const dark = args.dark ?? null;
          if (dark !== null && typeof dark !== "boolean")
            refuse("invalid type for dark");
          rust.windowThemes.push(dark);
          await held("set_window_theme");
          return null;
        },
        async image_file({ openId, reference }) {
          const doc = current(openId);
          const ref = String(reference);
          rust.asked.push(ref);
          const path = doc.path ?? refuse(noFile);
          const image = `${folder(path)}/${ref}`;
          if (rust.files[image] === undefined) refuse(`${image}: No such file`);
          await held("image_file");
          return image;
        },
      };
      // unsaved.rs's `tell_troubles`: the records Rust couldn't write, told
      // as the command that met them ends; those that can't be sent wait.
      const tellTroubles = () => {
        rust.troubles = rust.troubles.filter(
          (message) => send({ kind: "trouble", message }) === null,
        );
      };
      // The commands that tell of troubles as they end, as in Rust: a
      // save, a report of no unsaved changes, a close, the tabs (which
      // follow every open), a keep, the channel being given, a reload, and
      // an answer to close.
      const telling = new Set([
        "save_file",
        "save_file_as",
        "set_modified",
        "close_document",
        "set_tabs",
        "keep_unsaved",
        "notices",
        "reload_document",
        "restore_session",
        "check_files",
        "answer_close",
      ]);
      // The commands that change what the live page has, other than a
      // document named by id, which refuse a call from a page that has gone
      // (page.rs, `Documents::for_page`).
      const fenced = new Set([
        "open_file",
        "new_file",
        "open_recent",
        "clear_recent_files",
        "open_passed",
        "reopen_closed",
        "set_tabs",
        "notices",
        "answer_close",
        "check_files",
        "recovery_offers",
        "resolve_recovery",
        "set_window_theme",
        "install_update",
      ]);
      // A command, then its troubles told, and the disk kept as it left
      // it. Once the app has stopped (`stopAt`), nothing happens, and
      // nothing is answered.
      const run = (
        cmd: string,
        command: (args: Record<string, unknown>, options?: unknown) => Promise<unknown>,
        args: Record<string, unknown>,
        options: unknown,
      ) => {
        if (rust.stopped) return new Promise<never>(() => {});
        if (fenced.has(cmd)) {
          const page = generationOf(options);
          // Tauri rejects with Rust's error string, not an Error.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- as Tauri does.
          if (!allows(page)) return Promise.reject(pageGone);
          creating = page;
        }
        const reply = command(args, options);
        if (rust.stopped) {
          // The command stopped the app part-way: it never answers.
          reply.catch(() => {});
          return new Promise<never>(() => {});
        }
        if (telling.has(cmd)) tellTroubles();
        persist();
        return reply;
      };
      // A call deferred (`defer`) and not resumed yet: still on its way.
      type Call = { cmd: string; args: Record<string, unknown>; options?: unknown };
      let onItsWay: Call | null = null;
      // With `survives`, the calls the page before left on their way.
      let lateCalls: Call[] = [];
      const invokeNow = (
        cmd: string,
        args: Record<string, unknown>,
        options?: unknown,
      ) => {
        const command = commands[cmd];
        if (!command) throw new Error(`unexpected command ${cmd}`);
        if (rust.reject === cmd) {
          rust.reject = null;
          return Promise.reject(new Error(`${cmd} was refused`));
        }
        if (rust.defer !== cmd) return run(cmd, command, args, options);
        rust.defer = rust.thenDefer;
        rust.thenDefer = null;
        const call = { cmd, args, options };
        onItsWay = call;
        return new Promise<void>((resolve) => (rust.resume = resolve)).then(
          () => {
            if (onItsWay === call) onItsWay = null;
            return run(cmd, command, args, options);
          },
        );
      };
      // With `survives` (Rust runs on while the page is loaded again): what
      // Rust has, carried out of the page as it goes, and again after each
      // call that reaches Rust after that, which `Keeper.leave()` sends.
      // Bytes go as arrays; functions, and the hooks for another program's
      // hand, stay with each page.
      const pack = (value: unknown) =>
        JSON.stringify(value, (_key, item: unknown) =>
          item instanceof Uint8Array ? { bytes: [...item] } : item,
        );
      const unpack = (json: string): unknown =>
        JSON.parse(json, (_key, item: unknown) =>
          item !== null &&
          typeof item === "object" &&
          Array.isArray((item as { bytes?: unknown }).bytes) &&
          Object.keys(item).length === 1
            ? new Uint8Array((item as { bytes: number[] }).bytes)
            : item,
        );
      let hidden = false;
      const carry = () => {
        if (!survives) return;
        const restart = rust.restartNext;
        sessionStorage.setItem(nextLoadKey, restart ? "restart" : "reload");
        const data = Object.fromEntries(
          Object.entries(rust).filter(
            ([key, value]) => typeof value !== "function" && key !== "outside",
          ),
        );
        const late = [...lateCalls, ...(onItsWay ? [onItsWay] : [])];
        const local = {
          written,
          sessionTold,
          listener,
          channelPage,
          requests,
          pendingListener,
          asked,
          exited,
          creating,
          gone: [...gone],
          strays,
        };
        (window as unknown as { __rustCarry: (json: string) => void }).__rustCarry(
          pack(restart ? { restart, disk: diskNow() } : { data, local, late }),
        );
      };
      // Rust as the page before left it, before this page's first call.
      const takeCarried = async () => {
        const json = await (
          window as unknown as { __rustCarried: () => Promise<string | null> }
        ).__rustCarried();
        if (json === null) return;
        const carried = unpack(json) as
          | { restart: true; disk: ReturnType<typeof diskNow> }
          | {
              data: Partial<RustModel>;
              local: {
                written: string | null;
                sessionTold: boolean;
                listener: number;
                channelPage: number;
                requests: number;
                pendingListener: number;
                asked: boolean;
                exited: boolean;
                creating: number;
                gone: [number, Gone][];
                strays: Stray[];
              };
              late: Call[];
            };
        if ("restart" in carried) {
          // The app starting again, with the disk as the last run left it.
          const { files, offers, session, kept } = carried.disk;
          Object.assign(rust, { files, offers, session, kept });
          rust.lastSession = session?.version === 1 ? session : null;
          written = rust.lastSession === null ? null : JSON.stringify(rust.lastSession);
          return;
        }
        Object.assign(rust, carried.data);
        ({
          written,
          sessionTold,
          listener,
          channelPage,
          requests,
          pendingListener,
          asked,
          exited,
          creating,
          strays,
        } = carried.local);
        gone = new Map(carried.local.gone);
        rust.restartNext = false;
        lateCalls = carried.late;
        rust.late = lateCalls.map(({ cmd }) => ({ cmd }));
      };
      rust.arrive = () => {
        const call = lateCalls.shift();
        rust.late = lateCalls.map(({ cmd }) => ({ cmd }));
        if (!call) return Promise.reject(new Error("no call is on its way"));
        const command = commands[call.cmd];
        if (!command) throw new Error(`unexpected command ${call.cmd}`);
        // The page before's callbacks went with it: a channel it gave
        // takes what is sent through it, and nobody hears it, as Tauri may
        // accept a send to a page that has gone.
        const args =
          "channel" in call.args
            ? { ...call.args, channel: { id: transformCallback(() => {}) } }
            : call.args;
        return run(call.cmd, command, args, call.options);
      };
      const ready = survives ? takeCarried() : null;
      // Carried as the page starts to go (`beforeunload`, the last moment
      // Chromium's bindings reach Playwright), and as it goes (`pagehide`).
      // Each is before the App's own handlers (`Keeper.leave()`), whose
      // keeps are carried as they reach Rust.
      for (const going of ["beforeunload", "pagehide"])
        if (survives)
          addEventListener(going, () => {
            hidden = true;
            carry();
          });
      const invoke = (
        cmd: string,
        args: Record<string, unknown>,
        options?: unknown,
      ) => {
        if (!ready) return invokeNow(cmd, args, options);
        if (hidden) {
          // As the page goes: Rust takes it, and it is carried with the rest.
          const reply = invokeNow(cmd, args, options);
          carry();
          return reply;
        }
        return ready.then(() => invokeNow(cmd, args, options));
      };
      const convertFileSrc = (path: string) =>
        `${location.origin}${pattern}?file=${encodeURIComponent(path)}`;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          invoke,
          convertFileSrc,
          transformCallback,
          unregisterCallback,
        },
      });
    },
    {
      files,
      offers,
      passed,
      session,
      givenKept: disk.kept ?? [],
      restarts: disk.restarts ?? false,
      survives: disk.survives ?? false,
      diskKey: DISK,
      appNotes: APP_NOTES,
      nextLoadKey: NEXT_LOAD,
      pageGone: PAGE_GONE,
      unsavedFolder: UNSAVED_FOLDER,
      closed: CLOSED,
      noFile: NO_FILE,
      notReloaded: NOT_RELOADED,
      noFileToReload: NO_FILE_TO_RELOAD,
      notShown: NOT_SHOWN,
      noFileToShow: NO_FILE_TO_SHOW,
      noFolder: NO_FOLDER,
      imageLimit: IMAGE_LIMIT,
      totalLimit: TOTAL_LIMIT,
      printViewClass: PRINT_VIEW,
      noPrintView: NO_PRINT_VIEW,
      updateSentences: UPDATE_SENTENCES,
      pattern: "/bench/assets/feature-image.png",
    },
  );
}

/** The model's state, read from the page. */
export const rust = (page: Page) => page.evaluate(() => window.rustModel);

/** The active document, as the model has it, read from the page. */
export const active = async (page: Page) => activeDocument(await rust(page));
