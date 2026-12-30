// The open documents, many at once: each one's file, the tabs the webview
// shows them in, the window title, and the commands that open, start, save,
// save as and close them.
//
// Rust keeps every open document (`Documents`), by the id it gave the
// webview for it, and every change to them goes through one of these
// functions, which closing, the recent files, the files passed to the app
// and the tabs build on:
// - `open_path`: every open. The open dialog's (`open_file`), a restored
//   recovery copy's (`resolve_recovery`), a recent file's (`open_recent`,
//   recent.rs), and a file passed on the command line or by the file
//   association (`open_passed`, passed.rs). If a document has the file open
//   already, it says which, and reads nothing. Otherwise it reads the file,
//   adds a document for it with the next id, looks for recovery copies of
//   the file (recovery.rs), and makes it the most recent file (recent.rs).
//   A closed tab reopened (`reopen_closed`, session.rs) opens this way too,
//   and so do the last session's files at start (`restore_session`), but
//   those aren't made the most recent files (`open_from_session`).
// - `new_document`: New (`new_file`): adds an empty, untitled document.
// - `write_document`: every write. Save's (`save_file`) and Save As's
//   (`save_file_as`), both through save.rs. A write makes its file the
//   most recent one too.
// - `close_document`: the only way a document goes. Its file, if it has
//   one, becomes the most recently closed (session.rs). A document with
//   nothing unsaved has its file read first, and closes only if the file
//   holds, byte for byte, the text its tab holds then, which the webview
//   sends with the close, and hasn't gone at any look since the document
//   was last loaded or saved (`CloseAs::Unchanged`).
// - `keep_unsaved` (keep.rs): keeps a document's unsaved text in a copy of
//   its own. Keeps, saves and closes of a document take turns (`turn`),
//   and at start the copies a closed or crashed run left come back as
//   documents of their own (`add_kept`, from `restore_session`). A copy is
//   removed in one place only (`Documents::remove_copy`), which says who
//   may call it.
// - `Documents::take` (session.rs, `take_over`): a page loaded again takes
//   over the documents an older page opened (page.rs): they leave, each
//   copy left as it is, and come back from disk under new ids. Text that
//   reaches Rust for them later is kept in a Recovered copy
//   (`Documents::keep_late`), never in a file.
// - `reload_document` (watch.rs): reads a document's own file again,
//   by its id, and holds what it read as a save would leave it. It takes
//   the document's turn too. The checks for outside changes (watch.rs,
//   `check_files`) read the open documents' own files, by the paths kept
//   here (`due`), and record what they found (`looked`).
// Opening adds a document and leaves every other as it was. `set_modified`
// records what the webview says about a document's unsaved changes, and
// `set_tabs` which documents its tabs show, in what order, which one is
// active, whose name and unsaved-changes marker title the window, and the
// number each untitled tab's name shows (`Untitled 2`), as the tab bar
// shows it, so the title, the questions about unsaved changes and Rust's
// messages call it that too. The
// tabs' files are the session, kept for the next start (session.rs): an
// open, a close, a Save As to another file and `set_tabs` each save it.
// Closing the window never goes by the flags alone: they can be an edit
// behind (unsaved.rs).
//
// One tab per file: no two documents have the same file, compared by
// canonical path, or, for a file that isn't there, by the file a write to
// the path would make, through any link to nothing on the way, as a save
// follows it (`same_file`, recent.rs). Each document keeps the file it
// last read or wrote, which a link changed or the file deleted since
// doesn't change (`Document::file_id`), and is looked up by that and by
// where its path leads now (`holding`): by canonical path, or as the same
// file under another name, as a hard link names it (`file_key`, recent.rs),
// which no canonical path shows. Opening a file a document has
// open gives that document's id back, and reads nothing; Save As onto it,
// and restoring a recovery copy over it, write nothing. Save writes
// nothing if its path now leads to the file another document last read or
// wrote, as a link changed since can make it.
//
// The webview never sends a path to read or write. Rust reads and writes
// only files the user picked in a native dialog, chose from Rust's own
// recent-files list (recent.rs), or passed to the app on the command line
// or by the file association (passed.rs), or that Rust reopens from its own
// records of the tabs (session.rs), and restores a recovery copy
// only to the file it was taken of, by a number Rust gave the webview. It
// also reads an open document's own file again, to check it for outside
// changes or to reload it (watch.rs): no new kind of file becomes readable.
// On Windows, Reveal in File Explorer shows a document's own file in its
// folder, looked up here by the document's id (reveal.rs), and reads none.
// The title is set from Rust too, so the webview has no window permission.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{Runtime, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::images::{allowed_image, linked_images};
use crate::keep::{self, FileState, Keeping, LeftCopy, NotGone, NotKept, Plan, Unsaved, compare};
use crate::page::{GONE, Page, Pages};
use crate::recent::{Recent, file_key, same_file};
use crate::recovery::{Offer, Recovery, Resolved};
use crate::save::{self, Expect, Fingerprint, Found, Saved};
use crate::session::{Closed, Record, Session};
use crate::unsaved::{Notices, tell_troubles};
use crate::watch::{self, Due, FileChange, Looked, Stamp, Watch};

/// The app's name, after the document's in the window title. The same as
/// `productName` in tauri.conf.json, which titles the window until the
/// webview first says which tab is active (a test checks they agree).
const APP_NAME: &str = "AnotherMD";

/// What an untitled document is called: in the title, and, with `.md`, as
/// Save As's suggested file name.
const UNTITLED: &str = "Untitled";

/// What an untitled document is called while its text is kept unsaved text
/// that came back without its file (`Documents::add_kept`).
const RECOVERED: &str = "Recovered";

/// The refusal for an id that names no open document: it was closed, or
/// Rust never gave it.
pub(crate) const CLOSED: &str = "that document has been closed, so nothing was written";

/// The refusal for Save, and for images, in a document with no file yet.
pub(crate) const NO_FILE: &str = "the document is untitled: it has no file yet";

/// A reload's refusals (`reload_document`): for an id that names no open
/// document, and for a document with no file yet.
pub(crate) const NOT_RELOADED: &str = "that document has been closed, so it wasn't reloaded";
pub(crate) const NO_FILE_TO_RELOAD: &str = "the document is untitled: it has no file to reload";

/// Reveal in File Explorer's refusals (reveal.rs, `reveal_document`): for
/// an id that names no open document, and for a document with no file yet.
/// Only Windows has the command's lookup.
#[cfg(any(windows, test))]
pub(crate) const NOT_SHOWN: &str = "that document has been closed, so it wasn't shown";
#[cfg(any(windows, test))]
pub(crate) const NO_FILE_TO_SHOW: &str = "the document is untitled: it has no file to show";

/// One open document, which lives only on the Rust side.
///
/// `path` is its file, or `None` while it is untitled: after New, until a
/// Save As. It is the one path the document's contents can be written to:
/// the file the user picked in the open or save dialog, or chose outside
/// the webview (passed.rs, recent.rs). No command takes a path from the
/// webview, so a malicious document can't choose what to read or
/// overwrite. `disk` is what that file held when it was opened or last
/// saved, which Save checks it still holds (save.rs), and `found` is what a
/// save refused because of found there instead, which the user may agree
/// to write over (`save_file`'s `overwrite`).
///
/// `file_id` is the file the document last read or wrote, as `same_file`
/// (recent.rs) found it then: by the canonical path it had, not by
/// whatever `path` leads to now. It stays the document's when a link on
/// the way is changed to lead elsewhere, or the file is deleted or moved,
/// so no other document can take that file over (`holding`), and Save
/// can't write to it from another document's path (`Documents::write`).
///
/// `modified` is whether the document has changes its file doesn't, as the
/// webview last said (`set_modified`). The window title shows the active
/// document's. Each document starts unmodified; a save doesn't change it,
/// since the webview may have been edited during the write.
///
/// `linked` is the images the document links to ("Images" in images.rs):
/// the source of each image in the file as `open_path` read it
/// or a save last wrote it (`linked_images`). `image_file` resolves those
/// sources wherever they lead, and any other source only by the folder
/// rule: to an image file in the document's folder or below it,
/// reached without a link, and not hidden.
///
/// `images` is what the asset protocol may serve for this document: each
/// image file `image_file` has granted it, by the source it was resolved
/// from. A Save As to another file empties it, a save drops the files
/// whose source the document no longer links to, and closing the document
/// drops it all.
///
/// `keeping` is its kept unsaved text (keep.rs): its copy's name, whether
/// the copy is there, which edits it and the file hold, and the turn its
/// keeps, saves and close take.
///
/// `kept_for` is the file its text was kept for, while it is untitled
/// because that text came back at start without its file
/// (`Documents::add_kept`): it is called Recovered, and Save As starts at
/// that file, which the dialog asks before replacing. Nothing is ever
/// written there otherwise.
///
/// `watch` is its file as the checks for outside changes see it (watch.rs):
/// what the last reply about it said, the last look at it, and a count of
/// the app's own writes and reads of it, so that no check reports those.
///
/// `number` is the number its tab's name shows after `Untitled` or
/// `Recovered` while it is untitled (`Untitled 2`), as the webview last
/// gave it (`Documents::set_tabs`). The webview numbers them, so that the
/// title, the questions and Rust's messages name each tab as its tab bar
/// does. `None` is no number: the first untitled tab, a document with a
/// file, and one no tab has shown yet. A document whose tab has left the
/// tabs, as it closes, keeps the number it had, so that what its close
/// meets names it as its tab did.
///
/// `page` is the generation of the page that opened it (page.rs): a page
/// that takes the documents over takes every document an older page
/// opened (session.rs), and leaves those it opened itself.
///
/// `was` is every id it had before, oldest first, under pages that have
/// gone: a page that took the documents over brought it back under a new
/// id (`Documents::came_back`), from the document that had the id before,
/// or in a tab of the text Rust held for that one (`Documents::add_held`).
/// Empty for a document no take-over brought back. The page loaded again
/// finishes the closes the page before it had on their way by these
/// (src/document.ts), so a close the user made stays made.
struct Document {
    path: Option<PathBuf>,
    file_id: Option<OsString>,
    disk: Option<Fingerprint>,
    found: Option<Found>,
    modified: bool,
    linked: HashSet<String>,
    images: HashMap<String, PathBuf>,
    keeping: Keeping,
    kept_for: Option<PathBuf>,
    watch: Watch,
    number: Option<u32>,
    page: u64,
    was: Vec<u64>,
}

impl Document {
    fn new(file: Option<(PathBuf, Fingerprint)>, linked: HashSet<String>) -> Self {
        let (path, disk) = file.unzip();
        Document {
            file_id: path.as_deref().map(same_file),
            path,
            disk,
            found: None,
            modified: false,
            linked,
            images: HashMap::new(),
            keeping: Keeping::fresh(),
            kept_for: None,
            watch: Watch::default(),
            number: None,
            page: 0,
            was: Vec::new(),
        }
    }

    /// What it is called while it has no file: `Untitled`, or `Recovered`.
    fn untitled(&self) -> &'static str {
        if self.kept_for.is_some() {
            RECOVERED
        } else {
            UNTITLED
        }
    }

    /// Its file: where its contents may be saved, and what its images are
    /// relative to.
    fn file(&self) -> Result<&Path, String> {
        self.path.as_deref().ok_or_else(|| NO_FILE.into())
    }

    /// The file's name, or `Untitled`, or `Recovered`, with its tab's
    /// number if it has one (`Untitled 2`): in the title, and in the
    /// questions about unsaved changes (unsaved.rs).
    fn name(&self) -> String {
        self.named(self.number)
    }

    /// `name()`, with `number` as its tab's number.
    fn named(&self, number: Option<u32>) -> String {
        self.path.as_deref().and_then(Path::file_name).map_or_else(
            || match number {
                Some(number) => format!("{} {number}", self.untitled()),
                None => self.untitled().into(),
            },
            |name| name.to_string_lossy().into(),
        )
    }

    /// Its file's path, for display only, or, while it has none, its name
    /// (`Untitled 2`): what starts Rust's messages about it, which a tab
    /// other than its own may show, so they name it as its tab does.
    fn shown(&self) -> String {
        self.path
            .as_deref()
            .map_or_else(|| self.name(), |path| path.display().to_string())
    }

    /// The file now holds contents that link to `linked`
    /// (`linked_images`): a save wrote them. Images it no longer links to
    /// stop loading, folder-granted ones included, until `image_file`
    /// grants them again, which the folder rule still does for an image in
    /// the document's folder; ones it links to now can be resolved.
    fn saved(&mut self, linked: HashSet<String>) {
        self.images.retain(|source, _| linked.contains(source));
        self.linked = linked;
    }

    /// Save As's suggested file name, the current file's or `Untitled.md`,
    /// and the folder it starts in, the current file's if there is one. A
    /// Recovered document's are those of the file its text was kept for:
    /// only a suggestion, which the dialog asks before replacing.
    fn save_as_defaults(&self) -> (String, Option<PathBuf>) {
        match self.path.as_ref().or(self.kept_for.as_ref()) {
            Some(path) => (
                path.file_name().map_or_else(
                    || format!("{UNTITLED}.md"),
                    |name| name.to_string_lossy().into(),
                ),
                path.parent().map(Path::to_owned),
            ),
            None => (format!("{UNTITLED}.md"), None),
        }
    }

    /// Resolve `reference`, an image's source in the document, to an image
    /// file, and let the asset protocol serve it until the document is
    /// closed, or a save leaves it not linking to it. Returns its path. A
    /// source the document links to (`linked`) is resolved wherever it
    /// leads (`resolve_image`); any other only by the folder rule
    /// (`folder_image`; "Images" in images.rs): `allowed_image` is both
    /// rules. An untitled document has no folder, so it gets nothing.
    fn grant_image(&mut self, reference: &str) -> Result<PathBuf, String> {
        let image = allowed_image(self.file()?, &self.linked, reference)?;
        self.images.insert(reference.to_owned(), image.clone());
        Ok(image)
    }
}

/// Every open document, by id, and what is shared between them.
///
/// Ids number the documents: each open, and each New, gets the next one,
/// counting from 1, and none is ever given twice, even once its document
/// has closed. `open_file` and `new_file` return it, and every command
/// about the document needs it back. It isn't a secret: a wrong id can
/// only make a command refuse. Save As keeps the id: it is the same
/// document, in a new file.
///
/// `tabs` and `active` are the webview's tabs, as it last gave them
/// (`set_tabs`): which documents they show, in order, and which one is
/// active. A document is open from its open until `close_document`, in a
/// tab or not (one the webview hasn't shown yet, say).
///
/// `recovery` is where saves keep their recovery copies, and the leftover
/// copies offered to the webview (recovery.rs). `recent` is the recent
/// files (recent.rs): every open and write records its file there.
/// `session` keeps the tabs' files for the next start, and `closed` is the
/// files of the documents closed since the app started, to reopen
/// (session.rs). `unsaved` is where the documents' unsaved text is kept
/// (keep.rs). All are shared by every document.
///
/// `troubles` is what the webview hasn't been told yet about records that
/// couldn't be written: the session, or a kept copy written again or
/// removed (keep.rs). Each is a sentence for its status line, sent as a
/// notice once the command that met it is done (`tell_troubles`,
/// unsaved.rs). `session_told` is whether it has been told that the session
/// can't be written, so it is told once, until a write of it works again.
///
/// `pages` is the pages' generations (page.rs), and `creating` the
/// generation of the request whose command holds the lock now
/// (`for_page`), which each document added meanwhile is tagged with. `gone`
/// is each document a page took over from an older one (session.rs), by
/// the id it had, for text that reaches Rust for it later (`keep_late`).
/// `strays` is text Rust holds for no document: text that reached it late,
/// which it couldn't write yet, until it is written in a Recovered copy
/// (`write_strays`), or a page takes the documents over and gets it back
/// in a tab (`add_held`).
#[derive(Default)]
pub(crate) struct Documents {
    /// The last id given out.
    last: u64,
    open: BTreeMap<u64, Document>,
    tabs: Vec<u64>,
    active: Option<u64>,
    pub(crate) recovery: Recovery,
    pub(crate) recent: Recent,
    pub(crate) session: Session,
    pub(crate) closed: Closed,
    pub(crate) unsaved: Unsaved,
    pub(crate) troubles: Vec<String>,
    session_told: bool,
    pub(crate) pages: Pages,
    creating: u64,
    gone: HashMap<u64, Gone>,
    strays: Vec<Stray>,
}

/// A document that went with its page (`Documents::gone`): what text that
/// reaches Rust for it late is kept for.
struct Gone {
    file: Option<PathBuf>,
    baseline: Option<Fingerprint>,
    shown: String,
    /// The edit whose text its copy held as it went, which a page loaded
    /// since got back (session.rs), or the newest text kept for it since,
    /// late. Not what its file held, which another program may delete.
    kept: Option<u64>,
    /// The edit its file held as it went, as far as Rust knew: late text no
    /// newer than that is kept all the same, but nobody is told, if its
    /// file holds it still.
    clean: Option<u64>,
    /// The name of the Recovered copy its late text is kept in, once it has
    /// one: later text replaces it.
    late: Option<String>,
}

/// Text Rust holds for no open document (`Documents::strays`), until it is
/// written in a Recovered copy of its own (`write_strays`), or comes back
/// in a tab of a page that takes the documents over (`add_held`).
struct Stray {
    /// The id of the document that went with its page that the text
    /// reached Rust late for (`keep_late`).
    gone: u64,
    /// The copy's name, given at its first try, or the document's
    /// `Gone::late`.
    name: Option<String>,
    file: Option<PathBuf>,
    baseline: Option<Fingerprint>,
    shown: String,
    text: Vec<u8>,
    /// Whether the webview has been told it couldn't be written yet.
    told: bool,
    /// Whether it is its file's own text, which the file holds still, kept
    /// only in case the file goes: nothing is said once it is written.
    quiet: bool,
}

/// What the status line says of a stray (`Stray`).
const LATE: &str = "its last changes reached AnotherMD only after the page loaded again";

impl Stray {
    /// Whether its text is its file's own, which the file, read now,
    /// holds still: then it is on disk already.
    fn in_file(&self) -> bool {
        self.quiet
            && self.file.as_deref().is_some_and(|file| {
                std::str::from_utf8(&self.text).is_ok_and(|text| read_same(file, text).is_some())
            })
    }
}

/// Text Rust held for a document, which couldn't be written as a page took
/// the documents over (`Documents::take`, `take_strays`), for a tab of that
/// page (`add_held`): its file, if it had one, and the text.
pub(crate) struct Held {
    file: Option<PathBuf>,
    text: Vec<u8>,
    /// Every id the document it was held for had, oldest first, if it was
    /// one a page took over (`take`): what the document it comes back as
    /// remembers (`Document::was`). Empty for text that reached Rust late
    /// (`take_strays`), which was held for no document.
    was: Vec<u64>,
}

impl Held {
    /// Every id the document it was held for had (`was`).
    pub(crate) fn was(&self) -> &[u64] {
        &self.was
    }
}

/// Why `save_file` wrote nothing, for the webview to ask the user about:
/// the file has changed since it was opened or last saved, or is gone.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Conflict {
    Changed,
    Deleted,
}

/// `save_file`'s reply: the number of bytes written, or why nothing was.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(untagged)]
pub enum SaveReply {
    Written(usize),
    Conflict(Conflict),
}

/// A document's file, and the sources it links to as images
/// (`Documents::image_rules`).
pub(crate) type ImageRules = (PathBuf, HashSet<String>);

/// What a write did: wrote the file, whose path is given for display, or
/// nothing, because of a conflict.
pub(crate) type Written = Result<String, Conflict>;

/// What an open gave the webview, as `{ "kind": … }`.
// `Opened::Opened` is the kind the webview reads, "opened", by its name.
#[allow(clippy::enum_variant_names)]
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Opened {
    /// A new document: its id, its file's path, for display only, its
    /// contents, and leftover recovery copies of the file (recovery.rs) to
    /// offer.
    Opened {
        id: u64,
        path: String,
        contents: String,
        recovery: Vec<Offer>,
    },
    /// Document `id` has the file open already, by `path`, for display
    /// only. Nothing was read, and that document is as it was: the webview
    /// shows its tab. From `resolve_recovery`, it means nothing was
    /// restored either: the copy is still on offer, to be answered again
    /// once that document has closed.
    AlreadyOpen { id: u64, path: String },
    /// The file at `path`, for display only, couldn't be read as text, for
    /// `reason` ("not valid UTF-8 (…)"), but it has leftover recovery copies,
    /// to offer: a save cut off part-way can leave a file so. No
    /// document was added, the file isn't made a recent one, and nothing
    /// was written. Only an open the user asked for gives it (`open_path`).
    Unreadable {
        path: String,
        reason: String,
        recovery: Vec<Offer>,
    },
}

impl Opened {
    /// The document's id: the new one's, or the one that has the file open.
    /// `None` for a file that couldn't be read, which has no document.
    pub(crate) fn id(&self) -> Option<u64> {
        match self {
            Opened::Opened { id, .. } | Opened::AlreadyOpen { id, .. } => Some(*id),
            Opened::Unreadable { .. } => None,
        }
    }

    /// A new document's id, path, contents and recovery offers. Panics if
    /// a document had the file open already.
    #[cfg(test)]
    pub(crate) fn unpack(self) -> (u64, String, String, Vec<Offer>) {
        match self {
            Opened::Opened {
                id,
                path,
                contents,
                recovery,
            } => (id, path, contents, recovery),
            Opened::AlreadyOpen { id, .. } => panic!("open already, as document {id}"),
            Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
        }
    }
}

/// A document whose unsaved text came back at start (`add_kept`), as the
/// webview is told of it: a document with unsaved changes.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeptDocument {
    pub(crate) id: u64,
    /// Its file, for display only, or `None` if it is untitled.
    pub(crate) path: Option<String>,
    /// Its text: the unsaved text kept.
    pub(crate) contents: String,
    /// For a document with a file: whether the file still holds what it
    /// held when the text was kept, has changed, has gone or can't be read.
    pub(crate) file: Option<FileState>,
    /// The file the text was kept for, for display only, when it came back
    /// untitled, as a Recovered document: a document has that file open
    /// already, or the copy was marked loose, or the session didn't vouch
    /// for it (session.rs, `restore`).
    pub(crate) kept_for: Option<String>,
    /// Whether its text is on no disk: text Rust held, which couldn't be
    /// written as a page took the documents over (`add_held`). Its tab
    /// keeps it as text no copy has, so the window's close asks about it if
    /// it still can't be kept (src/document.ts). Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) held: bool,
    /// Whether its text came back from a copy whose folder couldn't be
    /// flushed since the copy was written, even as a page took the
    /// documents over (keep.rs, `Keeping::unsure`): a power cut could
    /// still take it. Its tab keeps it as text no copy has, as for `held`,
    /// so a keep of it is wanted, writes the copy whole and flushes the
    /// folder, and the window's close asks about it if that still fails.
    /// Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) unflushed: bool,
    /// For a document with a file: the file's recovery copies, as an open
    /// gives them (`Opened::Opened`), so they are offered even if the
    /// start's own look for copies (`recovery_offers`) failed. None for a
    /// page taking the documents over, as for its opens.
    pub(crate) recovery: Vec<Offer>,
}

/// What `Documents::take` took from a page that has gone.
pub(crate) struct Taken {
    /// The names of their copies.
    pub(crate) names: Vec<String>,
    /// Those of them whose folder couldn't be flushed since they were
    /// written (keep.rs, `Keeping::unsure`).
    pub(crate) unsure: Vec<String>,
    /// The text Rust holds for them that is on no disk.
    pub(crate) held: Vec<Held>,
    /// Each of them, for `came_back` to find what it came back as.
    pub(crate) left: Vec<TakenDocument>,
}

/// A document a page that has gone had, as `Documents::take` took it: what
/// the document a page taking the documents over brings back for it has
/// (`Documents::came_back`).
pub(crate) struct TakenDocument {
    /// The id it had, and those it had before that (`Document::was`).
    id: u64,
    was: Vec<u64>,
    /// Its file (`same_file`), if it has one.
    file: Option<OsString>,
    /// The name of its copy, if it has one: what a document with no file
    /// comes back from, untitled or Recovered.
    copy: Option<String>,
}

impl Documents {
    /// An app whose recovery copies are kept in `recovery`. The app sets
    /// its own as it starts (main.rs).
    #[cfg(test)]
    pub(crate) fn new(recovery: Recovery) -> Self {
        Documents {
            recovery,
            ..Documents::default()
        }
    }

    fn add(&mut self, mut document: Document) -> u64 {
        self.last += 1;
        document.page = self.creating;
        self.open.insert(self.last, document);
        self.last
    }

    /// Whether a request from `page` may change anything (page.rs,
    /// `Pages::allows`): it is the live page's, or a newer one's. If so,
    /// documents added from now on, under this hold of the lock, are that
    /// page's. Refuses, changing nothing, a request from a page that has
    /// gone. Each command that changes anything but a document named by
    /// id calls it, under the lock it changes it under.
    pub(crate) fn for_page(&mut self, page: Page) -> Result<(), String> {
        if !self.pages.allows(page) {
            return Err(GONE.into());
        }
        self.creating = page.0.unwrap_or_default();
        Ok(())
    }

    /// Add a document for the file at `path`, whose contents are
    /// `contents`. Returns its id. Every other document is as it was.
    pub(crate) fn add_file(&mut self, path: PathBuf, contents: &str) -> u64 {
        let disk = Fingerprint::of(contents.as_bytes());
        self.add(Document::new(Some((path, disk)), linked_images(contents)))
    }

    /// Document `id`'s file was read just now, with `stamp` the look taken
    /// (watch.rs, `read`): what it read is the document's text.
    fn looked_at(&mut self, id: u64, stamp: Option<Stamp>) {
        if let Some(document) = self.open.get_mut(&id)
            && let Some(disk) = document.disk
        {
            document.watch.read(stamp, disk);
        }
    }

    /// Add an empty, untitled document (New). Returns its id. Until a Save
    /// As, nothing can be written from it, and none of its images load.
    pub(crate) fn add_untitled(&mut self) -> u64 {
        self.add(Document::new(None, HashSet::new()))
    }

    /// Add the file at `path`, then close every other document and make
    /// it the one tab: what the single-document webview did on each open
    /// before tabs (src/document.ts).
    #[cfg(test)]
    pub(crate) fn replace(&mut self, path: PathBuf, contents: &str) -> u64 {
        let id = self.add_file(path, contents);
        self.only(id)
    }

    /// The same for an untitled document: the single-document webview's
    /// New, before tabs.
    #[cfg(test)]
    pub(crate) fn untitled(&mut self) -> u64 {
        let id = self.add_untitled();
        self.only(id)
    }

    /// Make document `id` the one tab, and close every other document.
    #[cfg(test)]
    pub(crate) fn only(&mut self, id: u64) -> u64 {
        self.set_tabs(vec![id], Some(id), &[]).unwrap();
        let others: Vec<u64> = self
            .open
            .keys()
            .filter(|other| **other != id)
            .copied()
            .collect();
        for other in others {
            self.close(other, true).unwrap();
        }
        id
    }

    /// Document `id`, if it is open: refuses an id whose document has been
    /// closed, or that Rust never gave.
    fn document(&self, id: u64) -> Result<&Document, String> {
        self.open.get(&id).ok_or_else(|| CLOSED.into())
    }

    fn document_mut(&mut self, id: u64) -> Result<&mut Document, String> {
        self.open.get_mut(&id).ok_or_else(|| CLOSED.into())
    }

    /// The file of document `id`, if it is open and has one: where its
    /// contents may be saved, and what its images are relative to.
    #[cfg(test)]
    pub(crate) fn file_of(&self, id: u64) -> Result<&Path, String> {
        self.document(id)?.file()
    }

    /// The file of document `id`, for Reveal in File Explorer (reveal.rs):
    /// the path Rust holds for it, which its tab's tooltip shows. Refuses
    /// an id whose document has been closed, or that Rust never gave, and
    /// an untitled document. Looks at nothing on disk, and changes nothing.
    #[cfg(any(windows, test))]
    pub(crate) fn file_to_show(&self, id: u64) -> Result<PathBuf, String> {
        let document = self.open.get(&id).ok_or(NOT_SHOWN)?;
        document.path.clone().ok_or_else(|| NO_FILE_TO_SHOW.into())
    }

    /// The open document, other than `except`, whose file is the one at
    /// `path` (`holding`).
    pub(crate) fn holding(&self, path: &Path, except: Option<u64>) -> Option<u64> {
        holding(&self.open, path, except)
    }

    /// The open document, other than `except`, that last read or wrote the
    /// file at `path` (its `file_id`).
    fn last_had(&self, path: &Path, except: u64) -> Option<u64> {
        last_had(&self.open, &same_file(path), Some(except))
    }

    /// Write `contents`, which link to `linked`, from document `id`,
    /// exactly as given (save.rs): to `target` (Save As), or to the
    /// document's file (Save, `None`). Refuses, writing nothing, if `id`
    /// isn't open, or, for Save, if it has no file yet, or if its path now
    /// leads to the file another document last read or wrote (a link on
    /// the way has changed since), or, for Save As, if another document
    /// has `target` open (`holding`). If the write fails, even
    /// part-way, nothing changes: the file gets back what it held, and this
    /// state is untouched. No other document changes either way.
    ///
    /// Save writes only over what the file held when it was opened or last
    /// saved. If something else has changed the file since, or it is gone,
    /// nothing is written, and the conflict is returned for the webview to
    /// ask about; `overwrite`, if the user agrees, writes over what was
    /// found then, and nothing newer. Save As writes over whatever is
    /// there: its dialog asked.
    ///
    /// Afterwards `target` is the document's file, and Save writes there.
    /// Its images are then resolved against the new file's folder: a Save As
    /// to another file empties `images`, rather than keeping files resolved
    /// against the old folder, and `linked` is the images `contents` links
    /// to, as for a save. Returns the file's path, for display only.
    ///
    /// The document's kept unsaved text's copy, if it has one, says which
    /// file it is for and what Save checks that file holds, and the save may
    /// change both. So before anything is written, the copy is marked loose
    /// on disk (keep.rs, `Unsaved::loosen`), and the session stops naming
    /// it: a start after a crash at any point from then on never gives the
    /// copy back as that file's. The mark is written and flushed whatever
    /// the copy reads as, and the folder flushed, at every save: neither
    /// what reads back nor what this state remembers is taken as being on
    /// disk. If that fails, the save is refused, and nothing is written:
    /// saving again is safe, and marks and flushes again (`unmarked`). If
    /// the save then writes nothing, a copy that was bound is right still:
    /// it is marked bound again, and the session names it again.
    pub(crate) fn write(
        &mut self,
        id: u64,
        target: Option<PathBuf>,
        contents: &str,
        linked: HashSet<String>,
        overwrite: bool,
    ) -> Result<Written, String> {
        let document = self.document(id)?;
        let (path, expect) = match target {
            Some(target) => {
                if self.holding(&target, Some(id)).is_some() {
                    return Err(format!(
                        "{} is open in another tab, so nothing was written: close that tab first, or save under another name",
                        target.display()
                    ));
                }
                (target, Expect::Anything)
            }
            None => {
                let path = document.file()?;
                // Not `holding`: a document whose link now leads here
                // can't stop this one saving to the file it has.
                if let Some(other) = self.last_had(path, id) {
                    return Err(format!(
                        "{} now leads to the file of another tab (document {other}), so nothing was written: save this one under another name",
                        path.display()
                    ));
                }
                let expect = Expect::Unchanged {
                    last: document.disk,
                    agreed: document.found.filter(|_| overwrite),
                };
                (path.to_owned(), expect)
            }
        };
        reached("marking");
        let shown = document.shown();
        let unbound = self.loosen_copy(id, "save", |folder, e| {
            format!(
                "{shown}: nothing was written, because the copy AnotherMD keeps of this tab's unsaved text, in {folder}, couldn't be marked first as no longer that of the file it was kept for: {e}. Nothing has changed, and saving again is safe"
            )
        })?;
        reached("writing");
        // Whatever comes of it, a check that noted the document before
        // drops what it found (watch.rs): it may read the file mid-write.
        self.document_mut(id)?.watch.writing();
        let saved = save::save(&path, contents.as_bytes(), &expect, &self.recovery);
        let written = match saved {
            Ok(Saved::Written(disk)) => disk,
            Ok(Saved::Refused(found)) => {
                let document = self.document_mut(id)?;
                document.found = Some(found);
                // The webview counts the tab as one whose file went from
                // this reply on (watch.rs, 'Gone, for good').
                if matches!(found, Found::Missing) {
                    document.watch.missed();
                }
                if unbound {
                    self.bind_again(id, "save");
                }
                return Ok(Err(match found {
                    Found::Missing => Conflict::Deleted,
                    Found::Changed(_) => Conflict::Changed,
                }));
            }
            Err(e) => {
                if unbound {
                    self.bind_again(id, "save");
                }
                return Err(e);
            }
        };
        let document = self.document_mut(id)?;
        let shown = path.display().to_string();
        document.file_id = Some(same_file(&path));
        if document.path.as_ref() == Some(&path) {
            document.saved(linked);
        } else {
            document.path = Some(path);
            document.linked = linked;
            document.images.clear();
        }
        document.disk = Some(written);
        document.found = None;
        // Its own write: not an outside change (watch.rs).
        document.watch.matches();
        // It has a file of its own now.
        document.kept_for = None;
        // A Save As to another file changes the session.
        self.save_session();
        Ok(Ok(shown))
    }

    /// Before document `id`'s file, or what Save checks that file holds,
    /// changes (a save, or a reload): its kept unsaved text's copy, if it
    /// has one, says which file it is for and what Save checks that file
    /// holds, so mark it loose on disk and flush it (keep.rs,
    /// `Unsaved::loosen`), whatever this state says of it, and stop the
    /// session naming it. Whatever this state says of the copy, it is the
    /// copy on disk that a start reads. Returns whether the copy was bound,
    /// to mark it bound again if nothing changes after all (`bind_again`).
    /// If it can't be marked, refuses with `refusal`'s sentence, given the
    /// copies' folder and the error, and nothing has changed (`unmarked`).
    /// `after` is what is about to change it, as `rebound` says: `save`, or
    /// `reload`.
    fn loosen_copy(
        &mut self,
        id: u64,
        after: &str,
        refusal: impl FnOnce(String, std::io::Error) -> String,
    ) -> Result<bool, String> {
        let copy = self.document(id)?.keeping.name().map(str::to_owned);
        if let Some(copy) = copy
            && let Err(e) = self.unsaved.loosen(&copy)
        {
            let refusal = refusal(self.unsaved.shown(), e);
            self.unmarked(id, &copy, after);
            return Err(refusal);
        }
        let unbound = self.document_mut(id)?.keeping.unbind();
        if unbound {
            self.save_session();
        }
        Ok(unbound)
    }

    /// Document `id`'s file, for a reload to read (`reload_document`),
    /// marked as being read, so that checks skip it meanwhile (watch.rs).
    /// Refuses a closed or untitled document, changing nothing.
    ///
    /// With `alone`, the reload is one nobody asked for, and is made only
    /// if the file has stayed there since the document was last loaded or
    /// saved (watch.rs, 'Gone, for good'): if it has gone since, the path
    /// comes back as an error, with nothing marked, and nothing is read.
    fn start_reload(&mut self, id: u64, alone: bool) -> Result<Result<PathBuf, PathBuf>, String> {
        let document = self.open.get_mut(&id).ok_or(NOT_RELOADED)?;
        let path = document.path.clone().ok_or(NO_FILE_TO_RELOAD)?;
        if alone && document.watch.went() {
            return Ok(Err(path));
        }
        document.watch.start_reading();
        Ok(Ok(path))
    }

    /// What a close of document `id` as one with nothing unsaved is to do
    /// first (`forget_document`, `Look`), `text` being what its tab holds.
    /// A document with a file has it read, and is marked as being read, as
    /// for a reload, so that checks skip it meanwhile (watch.rs). An
    /// untitled document has no file: its saved text is the empty
    /// document, so it closes only if its tab is empty.
    ///
    /// Nothing is to be read, and the document stays, if the file has gone
    /// since the document was last loaded or saved (watch.rs, 'Gone, for
    /// good'): the document's text may be nowhere else, whatever is at the
    /// path by now, its own bytes included, so it doesn't close unasked,
    /// as it doesn't reload unasked (`start_reload`). The check's reply
    /// that told the file gone may still be on its way to the webview,
    /// which is why the webview asked for this close. The next checks say
    /// again what they find (`Watch::missed`), so the webview's notice
    /// follows the file.
    fn start_look(&mut self, id: u64, text: &str) -> Look {
        let Some(document) = self.open.get_mut(&id) else {
            return Look::Close;
        };
        let Some(path) = document.path.clone() else {
            return if text.is_empty() {
                Look::Close
            } else {
                Look::Stay
            };
        };
        if document.watch.went() {
            document.watch.missed();
            return Look::Stay;
        }
        document.watch.start_reading();
        Look::Read(path)
    }

    /// A read of document `id`'s own found nothing at its file's path
    /// (`reload_document`): the file counts as gone, and the next checks
    /// say again what they find (watch.rs, `Watch::missed`).
    fn missed(&mut self, id: u64) {
        if let Some(document) = self.open.get_mut(&id) {
            document.watch.missed();
        }
    }

    /// A reload of document `id`, or a close's look, has stopped reading
    /// its file, having read it or not: checks look at it again.
    fn stop_reading(&mut self, id: u64) {
        if let Some(document) = self.open.get_mut(&id) {
            document.watch.stop_reading();
        }
    }

    /// Document `id`'s file, at `path`, holds `contents`, which link to
    /// `linked`, as a reload just read it, with `stamp` the look it took
    /// (watch.rs, `read`). The document holds them as a save would leave
    /// it: Save checks the file against them, `found` is cleared, its
    /// images follow them (`Document::saved`), and it counts as unchanged,
    /// which no check reports.
    ///
    /// Its kept copy stays (decided on 2026-11-16): a reload,
    /// asked for or not, removes none, since the text it replaces is in no
    /// file. The copy says what Save checks the file holds, which this
    /// changes, so it is marked loose first, and if that can't be done,
    /// nothing changes; then it is written again for what Save checks now
    /// (`rebind_copy`, after this), as a copy that stays through a save is
    /// (keep.rs, 'A copy through a save'). The webview keeps the reloaded
    /// text in its place after its pause (src/keep.ts). Refuses too,
    /// changing nothing, if `path` now leads to the file another document
    /// last read or wrote (a link on the way has changed since), as Save
    /// does.
    fn reload(
        &mut self,
        id: u64,
        path: &Path,
        contents: &str,
        linked: HashSet<String>,
        stamp: Option<Stamp>,
    ) -> Result<(), String> {
        let shown = self.document(id).map_err(|_| NOT_RELOADED)?.shown();
        if let Some(other) = self.last_had(path, id) {
            return Err(format!(
                "{} now leads to the file of another tab (document {other}), so it wasn't reloaded, and nothing was changed",
                path.display()
            ));
        }
        self.loosen_copy(id, "reload", |folder, e| {
            format!(
                "{shown}: it wasn't reloaded, because the copy AnotherMD keeps of this tab's unsaved text, in {folder}, couldn't be marked first as no longer that of the file as it was kept: {e}. Nothing has changed, and reloading again is safe"
            )
        })?;
        let document = self.document_mut(id)?;
        let disk = Fingerprint::of(contents.as_bytes());
        document.file_id = Some(same_file(path));
        document.saved(linked);
        document.disk = Some(disk);
        document.found = None;
        document.watch.matches();
        document.watch.read(stamp, disk);
        Ok(())
    }

    /// A look at document `id`'s file, at `path`, just now, for a close of
    /// a document with nothing unsaved (`forget_document`): `same` is
    /// whether the file, read then, held the text the document's tab
    /// holds, byte for byte (`read_same`). If it did, `true` comes back:
    /// the caller closes the document, in the same hold of the lock.
    ///
    /// Otherwise `false` comes back: nothing proves the document's text is
    /// anywhere but in its tab (decided on 2026-11-17). The file
    /// isn't there, can't be read, or holds other bytes, or `path` now
    /// leads to the file another document last read or wrote, as a reload
    /// refuses. Whichever it is, the file counts as gone from now on
    /// (`Watch::missed`), as the webview counts the tab, so nothing reloads
    /// or closes it unasked until the user settles it, and the next checks
    /// say again what they find.
    ///
    /// The bytes themselves decide, never what Save checks the file by (a
    /// length and a checksum, save.rs), which two different texts can
    /// share (decided on 2026-11-18).
    fn confirm(&mut self, id: u64, path: &Path, same: bool) -> Result<bool, String> {
        let other = self.last_had(path, id).is_some();
        let document = self.document_mut(id)?;
        if other || !same {
            document.watch.missed();
            return Ok(false);
        }
        Ok(true)
    }

    /// What a check for outside changes is to look at (watch.rs): every
    /// open document with a file, but one a reload is reading, in the order
    /// they were opened.
    pub(crate) fn due(&self) -> Vec<Due> {
        self.open
            .iter()
            .filter_map(|(id, document)| document.watch.due(*id, document.path.as_deref()?))
            .collect()
    }

    /// What a check found (watch.rs): the documents to tell the webview of.
    /// Those closed since, or written or read by the app since the check
    /// noted them, are left out.
    pub(crate) fn looked(&mut self, looked: Vec<Looked>) -> Vec<FileChange> {
        looked
            .into_iter()
            .filter_map(|looked| {
                let id = looked.id;
                let document = self.open.get_mut(&id)?;
                let disk = document.watch.found(looked, document.disk)?;
                let after = document.watch.after();
                Some(FileChange { id, disk, after })
            })
            .collect()
    }

    /// Document `id`'s file is the most recent one (recent.rs): it was just
    /// opened or written. If the list can't be saved, the open or write
    /// still stands, and the list is saved whole with its next change.
    fn record_recent(&mut self, id: u64) {
        if let Some(path) = self
            .open
            .get(&id)
            .and_then(|document| document.path.as_deref())
        {
            let _ = self.recent.record(path);
        }
    }

    /// Keep the tabs' files for the next start (session.rs): the tabs, in
    /// order, then any document with a file that isn't in a tab yet, in
    /// the order they were opened, each with its kept unsaved text's copy
    /// if it has one (keep.rs), and which one is active. Writes nothing
    /// if that is the session already. If it can't be saved, every document
    /// is as it was, the file holds the session last written, which a start
    /// restores safely (a copy comes back as a file's only if the copy says
    /// so itself, keep.rs), the next change saves the session whole, and
    /// the webview is told, once until a save of it works again
    /// (`troubles`).
    pub(crate) fn save_session(&mut self) {
        let untabbed = self.open.keys().filter(|id| !self.tabs.contains(id));
        let tabs = self.tabs.iter().chain(untabbed).filter_map(|id| {
            let document = self.open.get(id)?;
            Some((
                document.path.as_deref(),
                document.keeping.copy(),
                self.active == Some(*id),
            ))
        });
        let record = Record::of(tabs);
        match self.session.save(record) {
            Ok(()) => self.session_told = false,
            Err(e) => {
                let message = format!(
                    "AnotherMD couldn't record which tabs are open, in {}: {e}. If it stops before it can, the next start brings back the tabs it last recorded, and any unsaved text it has kept",
                    self.session.shown()
                );
                eprintln!("AnotherMD: {message}");
                if !std::mem::replace(&mut self.session_told, true) {
                    self.troubles.push(message);
                }
            }
        }
    }

    /// Trouble with document `id`'s copy, for the webview to be told: once,
    /// until the copy is written or removed again (`Keeping::tell`).
    fn copy_trouble(&mut self, id: u64, message: String) {
        eprintln!("AnotherMD: {message}");
        if self
            .open
            .get_mut(&id)
            .is_some_and(|document| document.keeping.tell())
        {
            self.troubles.push(message);
        }
    }

    /// Record the webview's word that document `id` has (`true`) or hasn't
    /// got changes its file doesn't. Refuses an id that isn't open.
    pub(crate) fn set_modified(&mut self, id: u64, modified: bool) -> Result<(), String> {
        self.document_mut(id)?.modified = modified;
        Ok(())
    }

    /// Document `id`'s turn (keep.rs, `Keeping::turn`): to hold through a
    /// keep, a save, a close, or a report that it has no unsaved changes,
    /// taken before this state's lock. Refuses an id that isn't open.
    pub(crate) fn turn(&self, id: u64) -> Result<Arc<Mutex<()>>, String> {
        Ok(self.document(id)?.keeping.turn())
    }

    /// What a keep of document `id`'s text as of edit `edit` writes (keep.rs):
    /// its copy's name, given now if it has had none, the folder, and its
    /// file and what that file held when it was opened or last saved.
    /// `None` if no keep is wanted: its copy, or its file, has the text of
    /// that edit or a newer one. Refuses an id that isn't open, and fails if
    /// the folder can't be made private or this app's lock can't be taken.
    ///
    /// `leaving` if the page sent the keep as it went (keep.rs, `keep`):
    /// then it is wanted with nothing unsaved too, unless the copy holds
    /// that edit already, or the document is untitled, has no copy and its
    /// text is `empty`, as a new one's is.
    pub(crate) fn plan_keep(
        &mut self,
        id: u64,
        edit: u64,
        leaving: bool,
        empty: bool,
    ) -> Result<Option<Plan>, String> {
        let document = self.document(id)?;
        let blank = empty && document.path.is_none() && !document.keeping.has_copy();
        let wanted = if leaving {
            !blank && document.keeping.wanted_leaving(edit)
        } else {
            document.keeping.wanted(edit)
        };
        if !wanted {
            return Ok(None);
        }
        let shown = document.shown();
        let given = document.keeping.name().map(str::to_owned);
        let folder = self.unsaved.shown();
        let failed = |e: std::io::Error| {
            format!("{shown}: its unsaved text couldn't be kept in {folder}: {e}")
        };
        let dir = self.unsaved.dir().map_err(failed)?;
        let name = match given {
            Some(name) => name,
            None => {
                let name = self.unsaved.name_for(id).map_err(failed)?;
                self.document_mut(id)?.keeping.set_name(name.clone());
                name
            }
        };
        let document = self.document(id)?;
        Ok(Some(Plan {
            dir,
            name,
            file: document.path.clone(),
            baseline: document.disk,
            shown: document.shown(),
        }))
    }

    /// Document `id`'s text as of edit `edit` is in its copy, at its
    /// name; `flushed` is whether its folder was flushed since, so that
    /// it is there after a power cut too (keep.rs, `NotKept::Unflushed`).
    /// The session names the copy if it is the document's first. A
    /// document that has closed since can't be (its close waits its turn),
    /// but if it has, the copy is left where it is: nothing removes a copy
    /// for tidiness (`remove_copy`), and the next start brings its text
    /// back, in a Recovered tab, unless its file holds it.
    pub(crate) fn kept(&mut self, id: u64, edit: u64, flushed: bool) -> Result<(), String> {
        let Some(document) = self.open.get_mut(&id) else {
            return Err(CLOSED.into());
        };
        if document.keeping.kept(edit, flushed) {
            self.save_session();
        }
        Ok(())
    }

    /// A keep of document `id`'s text `text`, as of edit `edit`, couldn't be
    /// written: Rust holds it (keep.rs, `Keeping::hold`) until it is on
    /// disk or saved. Nothing if the document isn't open.
    pub(crate) fn hold(&mut self, id: u64, edit: u64, text: &[u8]) {
        if let Some(document) = self.open.get_mut(&id) {
            document.keeping.hold(edit, text.to_vec());
        }
    }

    /// Text for document `id`, as of edit `edit`, that reached Rust after
    /// the document went with its page (`gone`; session.rs): if it is newer
    /// than what the document had on disk then, which the page loaded
    /// since got back, it is kept, in a Recovered copy of its own, never in
    /// the user's file nor in the copy of the document that page has now.
    /// Later text for it replaces it there. Returns whether it was kept;
    /// fails if it couldn't be written (Rust holds it, and writes it later:
    /// `write_strays`), and refuses, as for a document closed, if `id` is
    /// no document that went with its page: one the user closed, say,
    /// whose text isn't wanted.
    pub(crate) fn keep_late(&mut self, id: u64, edit: u64, text: &[u8]) -> Result<bool, String> {
        let gone = self.gone.get_mut(&id).ok_or(CLOSED)?;
        if gone.kept.is_some_and(|kept| kept >= edit) || std::str::from_utf8(text).is_err() {
            return Ok(false);
        }
        gone.kept = Some(edit);
        // Its file's own text, there still: kept, and nothing to tell.
        let quiet = gone.clean.is_some_and(|clean| clean >= edit)
            && gone.file.as_deref().is_some_and(|file| {
                std::str::from_utf8(text).is_ok_and(|t| read_same(file, t).is_some())
            });
        match self.strays.iter_mut().find(|stray| stray.gone == id) {
            // Still unwritten: this is newer.
            Some(stray) => {
                stray.text = text.to_vec();
                stray.quiet = quiet;
            }
            None => {
                let stray = Stray {
                    gone: id,
                    name: gone.late.clone(),
                    file: gone.file.clone(),
                    baseline: gone.baseline,
                    shown: gone.shown.clone(),
                    text: text.to_vec(),
                    told: false,
                    quiet,
                };
                self.strays.push(stray);
            }
        }
        self.write_strays();
        match self.strays.iter().find(|stray| stray.gone == id) {
            Some(stray) => Err(format!(
                "{}: its last changes reached AnotherMD only after the page loaded again, and couldn't be kept yet in {}",
                stray.shown,
                self.unsaved.shown()
            )),
            None => Ok(true),
        }
    }

    /// Write each text Rust holds for no open document (`strays`) in a
    /// Recovered copy of its own (`write_stray`), and tell the webview of
    /// each: where it is, or, once, that it can't be written yet, in which
    /// case Rust holds it still, tries again at the next keep that writes,
    /// check for outside changes or take-over, and asks before the window
    /// closes without it (`unsettled`, unsaved.rs). Under the documents'
    /// lock, as it is rare: only after a page has gone.
    pub(crate) fn write_strays(&mut self) {
        let folder = self.unsaved.shown();
        for mut stray in std::mem::take(&mut self.strays) {
            let Err(e) = self.write_stray(&mut stray) else {
                continue;
            };
            if !std::mem::replace(&mut stray.told, true) {
                let message = format!(
                    "{}: {LATE}, and couldn't be kept in {folder}: {e}. AnotherMD holds them, tries again, and asks before it closes without them",
                    stray.shown
                );
                eprintln!("AnotherMD: {message}");
                self.troubles.push(message);
            }
            self.strays.push(stray);
        }
    }

    /// Write `stray` in a Recovered copy of its own (keep.rs,
    /// `write_recovered`), and tell the webview where it is, unless it is
    /// its file's own text still (`Stray::quiet`). Fails, saying why, if it
    /// can't be written.
    fn write_stray(&mut self, stray: &mut Stray) -> std::io::Result<()> {
        let name = match &stray.name {
            Some(name) => Ok(name.clone()),
            None => {
                self.last += 1;
                self.unsaved.name_for(self.last)
            }
        };
        let written = name.and_then(|name| {
            stray.name = Some(name.clone());
            if let Some(gone) = self.gone.get_mut(&stray.gone) {
                gone.late = Some(name.clone());
            }
            keep::write_recovered(
                &self.unsaved.dir()?,
                &name,
                stray.file.as_deref(),
                stray.baseline,
                &stray.text,
            )
            .map_err(|(NotKept::Unwritten(e) | NotKept::Unflushed(e))| e)
        });
        written?;
        if !stray.quiet {
            self.troubles.push(format!(
                "{}: {LATE}. They are kept now, in {}, and the next start brings them back in a Recovered tab",
                stray.shown,
                self.unsaved.shown()
            ));
        }
        Ok(())
    }

    /// Add a document for text Rust held that couldn't be written as page
    /// `creating` took the documents over (session.rs, `take_over`): text
    /// no keep of a document it took could write (`take`), or text that
    /// reached Rust after its page had gone (`strays`). Rust hands it to
    /// the page in memory only as the last resort, as there is nowhere else
    /// it can be, and holds it on (`Keeping::holding`) until a keep of it
    /// writes it, the page saves it, or the user chooses Don't Save for it:
    /// a tab with unsaved changes whose text no copy has, which the page
    /// keeps as it keeps any tab whose keep failed, and the window's close
    /// asks about if it still can't be kept (src/document.ts). A page that
    /// goes before it has the tab leaves it to the next take-over. It is
    /// untitled: called Recovered, saying which file the text was for, if
    /// it was for one, as a Recovered copy of it would come back at the
    /// next start; its text then reaches a file only through Save As.
    pub(crate) fn add_held(&mut self, held: Held) -> KeptDocument {
        let Held { file, text, was } = held;
        let contents = String::from_utf8(text)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        let mut document = Document::new(None, HashSet::new());
        document.modified = true;
        document.keeping = Keeping::holding(contents.clone().into_bytes());
        document.kept_for.clone_from(&file);
        document.was = was;
        let id = self.add(document);
        KeptDocument {
            id,
            path: None,
            contents,
            file: None,
            kept_for: file.map(|file| file.display().to_string()),
            held: true,
            unflushed: false,
            recovery: Vec::new(),
        }
    }

    /// Rust's strays, as page `creating` takes the documents over: each is
    /// written in its Recovered copy if it can be now (`write_stray`), or
    /// dropped if it is its file's own text, which the file holds still;
    /// the rest, which can't be written, are given back to come back in
    /// tabs of that page (`add_held`).
    pub(crate) fn take_strays(&mut self) -> Vec<Held> {
        let mut held = Vec::new();
        for mut stray in std::mem::take(&mut self.strays) {
            if self.write_stray(&mut stray).is_err() && !stray.in_file() {
                held.push(Held {
                    file: stray.file,
                    text: stray.text,
                    was: Vec::new(),
                });
            }
        }
        held
    }

    /// What closing the window now would lose that page `page`, whose
    /// answer says it may close, hasn't asked about (unsaved.rs, `answer`),
    /// by name: each document another page opened (one loaded since, say,
    /// whose tabs this page doesn't have), each document with unsaved text
    /// on no disk, or in a copy a power cut could still take (keep.rs,
    /// `Keeping::unkept`), that no tab of this page shows, and the text
    /// Rust holds for no document (`strays`) that isn't its file's own
    /// text, there still. Empty if there is nothing.
    pub(crate) fn unsettled(&self, page: Page) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        for (id, document) in &self.open {
            let other = page.0 != Some(document.page);
            let unshown = document.keeping.unkept() && !self.tabs.contains(id);
            if other || unshown {
                names.push(document.name());
            }
        }
        let strays = self.strays.iter().filter(|stray| !stray.in_file());
        names.extend(strays.map(|stray| stray.shown.clone()));
        names
    }

    /// Remove the copy `copy` from the copies' folder (keep.rs,
    /// `Unsaved::remove`). The one place a kept copy is deleted (decided on
    /// 2026-11-16): nothing else calls `Unsaved::remove`. A copy
    /// is the only other place its text is, so it goes only once the user
    /// has settled that text, or a read of its file made for that purpose
    /// has just found the text there. Its callers, and no others:
    /// - `clean`, after a Save or Save As has written the text of that
    ///   edit to the document's file (`write_document`), and after the
    ///   user chose Don't Save for a tab as the window closes
    ///   (`report_modified`, with `discard`);
    /// - `close`, for a tab the user chose Don't Save for
    ///   (`CloseAs::Discard`), and for a tab with nothing unsaved whose
    ///   file, read in that same step, holds the tab's text byte for byte
    ///   (`CloseAs::Unchanged`, `forget_document`);
    /// - `discard`, at start, for a copy a run that has stopped left,
    ///   whose text its file, read then, holds byte for byte: once the
    ///   tab the session had for it is back from that same read
    ///   (`open_same`), or, for a copy no tab comes back from, on that
    ///   read alone, or with the text in a tab already (`discard_same`;
    ///   session.rs, `restore`).
    ///
    /// Not a report that a document has no unsaved changes again (an undo
    /// back to the saved text), not a reload, not a check's reply, and not
    /// a keep or a save that failed or was cancelled.
    fn remove_copy(&self, copy: &str) -> Result<(), NotGone> {
        self.unsaved.remove(copy)
    }

    /// Document `id`'s text as of edit `edit` is in its file (a save wrote
    /// it), or the user chose Don't Save for it as the window closes: its
    /// copy goes (`remove_copy`), unless it holds newer text, and keeps no
    /// newer than that edit are dropped from now on (keep.rs,
    /// `Keeping::clean`). The session stops naming the copy. A
    /// copy that can't be removed is still there, and this state says so:
    /// it is marked loose, so that it never comes back as its file's
    /// unsaved text, removal is tried again at the document's next save
    /// or close, and the webview is told (`troubles`). The same goes
    /// for one that was removed, but whose folder couldn't be flushed
    /// since, so that a power cut could bring it back: it isn't counted as
    /// gone until a removal, tried again, has flushed the folder.
    pub(crate) fn clean(&mut self, id: u64, edit: Option<u64>) -> Result<(), String> {
        let document = self.document_mut(id)?;
        let Some(copy) = document.keeping.clean(edit) else {
            return Ok(());
        };
        match self.remove_copy(&copy) {
            Ok(()) => self.document_mut(id)?.keeping.gone(),
            Err(e) => {
                let left = self.left_behind(&copy, &e);
                let document = self.document_mut(id)?;
                document.keeping.stuck();
                let message = format!(
                    "{}: the copy AnotherMD kept of its unsaved text, in {}, is no longer needed, but {e}. {left}",
                    document.shown(),
                    self.unsaved.shown(),
                );
                self.copy_trouble(id, message);
            }
        }
        self.save_session();
        Ok(())
    }

    /// How a trouble's sentence ends, for the copy `copy` that isn't gone
    /// for good (keep.rs, `NotGone`): what becomes of it. One still there
    /// is marked loose, if it can be, so that it never comes back as its
    /// file's unsaved text.
    fn left_behind(&self, copy: &str, why: &NotGone) -> &'static str {
        match why {
            NotGone::Still(_) if self.unsaved.loosen(copy).is_ok() => {
                "It is still there, and the next start brings its text back in a Recovered tab"
            }
            NotGone::Still(_) => {
                "It is still there, and couldn't be marked either, so the next start may bring its text back, as unsaved changes"
            }
            NotGone::Unflushed(_) => {
                "A start after a power cut may bring its text back, as unsaved changes"
            }
        }
    }

    /// What document `id`'s copy is written again with (keep.rs, `rebind`),
    /// if it has one whose header isn't the document's: one that stayed
    /// through a save because it holds a later edit than the save wrote.
    /// Its file and what that file holds are the document's as the save
    /// left them.
    fn plan_rebind(&self, id: u64) -> Option<Plan> {
        let document = self.document(id).ok()?;
        Some(Plan {
            name: document.keeping.unbound()?.to_owned(),
            dir: self.unsaved.dir().ok()?,
            file: document.path.clone(),
            baseline: document.disk,
            shown: document.shown(),
        })
    }

    /// Document `id`'s copy is right for the file and the check the document
    /// has now, and marked bound: written again for them (`rebind`), or
    /// marked again after a save that wrote nothing (`bind_again`). The
    /// session names it again. With `unflushed`, it was written again, but
    /// its folder couldn't be flushed since (keep.rs,
    /// `NotKept::Unflushed`): the webview is told, and a keep of the edit
    /// it holds is wanted again. `after` is what it was written again
    /// after, as the webview is told: `save`, or `reload`.
    fn rebound(&mut self, id: u64, unflushed: Option<&std::io::Error>, after: &str) {
        if self
            .open
            .get_mut(&id)
            .is_some_and(|document| document.keeping.rebound(unflushed.is_none()))
        {
            self.save_session();
        }
        if let (Some(error), Ok(document)) = (unflushed, self.document(id)) {
            let message = format!(
                "{}: the copy AnotherMD keeps of this tab's unsaved text was written again after the {after}, but its folder, {}, couldn't be flushed: {error}. Until the text is kept again, a start after a power cut may bring it back as a Recovered tab, not as this file's",
                document.shown(),
                self.unsaved.shown()
            );
            self.copy_trouble(id, message);
        }
    }

    /// A save of document `id` couldn't mark its copy `copy` loose and
    /// flush it, and so wrote nothing; or a reload, which then changed
    /// nothing (`after`, as for `rebound`). The mark may have been written
    /// all the same, and not flushed: then the copy reads as loose now,
    /// though its header is the document's still. If this state has it
    /// bound, it is marked bound again, as after any save that writes
    /// nothing (`bind_again`); if that can't be done either, this state has
    /// it loose too, the session stops naming it, and the webview is told.
    fn unmarked(&mut self, id: u64, copy: &str, after: &str) {
        if !self.unsaved.reads_loose(copy) {
            return;
        }
        if self
            .open
            .get_mut(&id)
            .is_some_and(|document| document.keeping.unbind())
        {
            self.bind_again(id, after);
            self.save_session();
        }
    }

    /// A save of document `id` had its copy, which was bound, marked loose,
    /// and then wrote nothing (or a reload, which then changed nothing:
    /// `after`, as for `rebound`): the copy's header is the document's
    /// still, so mark it bound again. If that can't be written, the copy
    /// stays loose, in this state too, until a keep writes it whole, and
    /// the webview is told.
    fn bind_again(&mut self, id: u64, after: &str) {
        let Some(copy) = self
            .open
            .get(&id)
            .and_then(|document| document.keeping.unbound().map(str::to_owned))
        else {
            return;
        };
        match self.unsaved.bind(&copy) {
            Ok(()) => self.rebound(id, None, after),
            Err(e) => self.not_rebound(id, &e, after),
        }
    }

    /// Document `id`'s copy, loose since a save or a reload started,
    /// couldn't be marked bound again or written again (`rebind`): it stays
    /// loose, and the webview is told. `after` is as for `rebound`.
    fn not_rebound(&mut self, id: u64, error: &std::io::Error, after: &str) {
        let Ok(document) = self.document(id) else {
            return;
        };
        let message = format!(
            "{}: the copy AnotherMD keeps of this tab's unsaved text, in {}, couldn't be written again after the {after}: {error}. It is still there, as it was kept. Until the text is kept again, a start after a crash brings it back as a Recovered tab, not as this file's",
            document.shown(),
            self.unsaved.shown()
        );
        self.copy_trouble(id, message);
    }

    /// Every text Rust holds that is on no disk (`Keeping::hold`,
    /// `strays`), for the tests.
    #[cfg(test)]
    pub(crate) fn held_texts(&self) -> Vec<Vec<u8>> {
        let held = self.open.values().filter_map(|d| d.keeping.held_text());
        held.chain(self.strays.iter().map(|stray| stray.text.clone()))
            .collect()
    }

    /// The generation of the page that opened document `id`, for the
    /// tests.
    #[cfg(test)]
    pub(crate) fn page_of(&self, id: u64) -> Option<u64> {
        self.open.get(&id).map(|document| document.page)
    }

    /// The open documents' ids, for the tests.
    #[cfg(test)]
    pub(crate) fn ids(&self) -> Vec<u64> {
        self.open.keys().copied().collect()
    }

    /// The name of document `id`'s copy, while it has one, for the tests.
    #[cfg(test)]
    pub(crate) fn copy_of(&self, id: u64) -> Option<String> {
        self.document(id).ok()?.keeping.copy().map(str::to_owned)
    }

    /// Add a document for `copy`, unsaved text a closed or crashed run of the
    /// app kept (keep.rs), at start: a document with unsaved changes, whose
    /// text is the copy's, and whose copy it stays until it is saved or
    /// closed. It has the copy's file if the copy is marked bound, the
    /// session vouches that the copy is that file's still, or there is no
    /// session to ask (`own`: session.rs, `restore`), and no document has
    /// the file open, with what the file held when the text was kept as
    /// what Save checks the file still holds, so a file changed outside the
    /// app since makes the next Save ask (save.rs). Otherwise it is
    /// untitled, called Recovered, and the reply says which file the text
    /// was kept for: its text then reaches a file only through Save As,
    /// which starts at that file, and asks before replacing it. Either way
    /// it has unsaved changes, whatever its file holds. The file is read
    /// only to compare it: nothing is written to it, and it isn't made a
    /// recent file. A document with its file comes with the file's recovery
    /// copies if `offers`, as an open does (`offers_for`).
    pub(crate) fn add_kept(&mut self, copy: LeftCopy, own: bool, offers: bool) -> KeptDocument {
        let LeftCopy {
            name,
            bound,
            file,
            baseline,
            text,
        } = copy;
        let own = own && bound;
        let (file, kept_for) = match file {
            Some(file) if !own || self.holding(&file, None).is_some() => (None, Some(file)),
            file => (file, None),
        };
        // The copy is the document's, header and all, only if it came back
        // as what its header says, and says so itself.
        let bound = own && kept_for.is_none();
        // Images it links to are those of its file as kept, which only an
        // unchanged file still has; others load only by the folder rule
        // ("Images" in images.rs).
        let (state, linked) = match &file {
            Some(file) => {
                let (state, unchanged) = compare(file, baseline);
                (Some(state), unchanged.as_deref().map(linked_images))
            }
            None => (None, None),
        };
        let shown = file.as_deref().map(|file| file.display().to_string());
        let recovery = file
            .as_deref()
            .filter(|_| offers)
            .map(|file| self.offers_for(file))
            .unwrap_or_default();
        let mut document = Document::new(None, linked.unwrap_or_default());
        document.file_id = file.as_deref().map(same_file);
        document.disk = baseline.filter(|_| file.is_some());
        document.path = file;
        document.modified = true;
        document.keeping = Keeping::restored(name, bound);
        document.kept_for.clone_from(&kept_for);
        let id = self.add(document);
        KeptDocument {
            id,
            path: shown,
            contents: text,
            file: state,
            kept_for: kept_for.map(|file| file.display().to_string()),
            held: false,
            unflushed: false,
            recovery,
        }
    }

    /// The recovery copies of the file at `path`, to offer with it as it is
    /// opened or comes back. Copies are named by the file, whichever path it
    /// was saved by. Not finding them doesn't stop it: the next start looks
    /// again.
    fn offers_for(&mut self, path: &Path) -> Vec<Offer> {
        std::fs::canonicalize(path)
            .ok()
            .and_then(|file| self.recovery.offers(Some(&file)).ok())
            .unwrap_or_default()
    }

    /// At start, before `copy`, kept text a run that has stopped left, comes
    /// back as a document of its own (`add_kept`): whether nothing of it
    /// needs bringing back, in which case it is removed (`discard`), and
    /// `true` comes back. For a copy no tab of the session comes back
    /// from: the session's own tabs go through `open_same`. That is so
    /// only on proof made here, now (decided on 2026-11-16):
    /// - no document has the copy's file open, or one has, with nothing
    ///   unsaved, and the file, read now, holds the copy's text byte for
    ///   byte (`read_same`): no tab is to come back for the copy, and its
    ///   text is in its file, as a closed tab's is. A document that has
    ///   the file open with unsaved text of its own proves nothing, and
    ///   the file isn't read. Nor does what a document recorded of the
    ///   file as it read it, a length and a checksum (save.rs), which two
    ///   different texts can share (decided on 2026-11-18);
    /// - it was kept for an untitled document and is empty, as a new
    ///   document is.
    ///
    /// A copy stays behind when its tab stops having unsaved changes
    /// without a Save (an undo back to the saved text, a reload, a file
    /// that went and came back), and this is where it goes. Any other copy
    /// comes back, as ever: its file is gone, can't be read, or holds
    /// other bytes.
    ///
    /// With `taking` (a page taking the documents over, session.rs), a
    /// copy with a file isn't removed, even then, but left where it is,
    /// for the next start: the text is in its file now, but that may go
    /// before the page has the document. An untitled document's empty copy
    /// goes all the same: it holds nothing.
    pub(crate) fn discard_same(&mut self, copy: &LeftCopy, taking: bool) -> bool {
        let same = match &copy.file {
            Some(file) => {
                let unsaved = self
                    .holding(file, None)
                    .and_then(|id| self.open.get(&id))
                    .is_some_and(|document| document.modified);
                !unsaved && read_same(file, &copy.text).is_some()
            }
            None => copy.text.is_empty(),
        };
        if same && (!taking || copy.file.is_none()) {
            self.discard(copy);
        }
        same
    }

    /// Remove `copy`, which a run that has stopped left, at start
    /// (`remove_copy`): its text was just found in its file, or in a tab
    /// that came back from that file (`discard_same`, `open_same`). If it
    /// can't be removed it is left, and the next start tries again.
    fn discard(&self, copy: &LeftCopy) {
        if let Err(e) = self.remove_copy(&copy.name) {
            eprintln!(
                "AnotherMD: {} holds what its file does, and was to go, but {e}",
                copy.name
            );
        }
    }

    /// The documents a page older than `page` opened, which page `page`
    /// takes over (session.rs), oldest first.
    pub(crate) fn older_than(&self, page: u64) -> Vec<u64> {
        self.open
            .iter()
            .filter(|(_, document)| document.page < page)
            .map(|(id, _)| *id)
            .collect()
    }

    /// Whether no keep, save, reload, close or report of any of the
    /// documents `ids` holds its turn or waits for it (keep.rs,
    /// `Keeping::turn`): each command takes a share of the turn before it
    /// waits for it, under this state's lock, and lets it go once done.
    pub(crate) fn idle(&self, ids: &[u64]) -> bool {
        ids.iter()
            .filter_map(|id| self.open.get(id))
            .all(|document| Arc::strong_count(document.keeping.turn_ref()) == 1)
    }

    /// Write the text Rust holds for document `id` that no keep could write
    /// (keep.rs, `Keeping::hold`) to its copy, as a keep would, bound, now,
    /// under the lock: a page is taking the documents over (session.rs),
    /// and nothing of this document's is under way (`idle`). If it can't be
    /// written still, Rust goes on holding it.
    pub(crate) fn write_held(&mut self, id: u64) {
        let Some((edit, text)) = self
            .open
            .get_mut(&id)
            .and_then(|document| document.keeping.take_held())
        else {
            return;
        };
        let plan = match self.plan_keep(id, edit, true, false) {
            Ok(Some(plan)) => plan,
            Ok(None) => return,
            Err(_) => {
                self.hold(id, edit, &text);
                return;
            }
        };
        match keep::write_now(&plan, &text) {
            Ok(()) => drop(self.kept(id, edit, true)),
            Err(NotKept::Unflushed(_)) => drop(self.kept(id, edit, false)),
            Err(NotKept::Unwritten(_)) => self.hold(id, edit, &text),
        }
    }

    /// The session of the documents `ids` (session.rs, `Record::of`), as
    /// Rust has them: those in tabs in tab order, with the active one, then
    /// the rest in the order they were opened, each with its file and its
    /// copy, if the copy is its own.
    pub(crate) fn record_of(&self, ids: &[u64]) -> Record {
        let tabbed = self.tabs.iter().filter(|id| ids.contains(id));
        let untabbed = ids.iter().filter(|id| !self.tabs.contains(id));
        Record::of(tabbed.chain(untabbed).filter_map(|id| {
            let document = self.open.get(id)?;
            Some((
                document.path.as_deref(),
                document.keeping.copy(),
                self.active == Some(*id),
            ))
        }))
    }

    /// Take the documents `ids` from the page they were opened by, which
    /// has gone (session.rs): they leave the open documents and the tabs,
    /// unlike a close they aren't the recently closed, and every copy
    /// stays where it is, as it is, bound or loose, for the page taking
    /// them over to bring them back from. Each is remembered (`gone`), for
    /// text that reaches Rust for it late (`keep_late`). Returns the names
    /// of their copies, with those whose folder couldn't be flushed since
    /// they were written, for the documents that come back from them to be
    /// so too (`unsure_again`), and the text Rust holds for them that is on
    /// no disk (`write_held` failed), for the page taking them over to get
    /// back in tabs of its own (`add_held`): late text no newer than that
    /// is that page's already.
    pub(crate) fn take(&mut self, ids: &[u64]) -> Taken {
        let mut names = Vec::new();
        let mut unsure = Vec::new();
        let mut held = Vec::new();
        let mut left = Vec::new();
        for id in ids {
            let Some(mut document) = self.open.remove(id) else {
                continue;
            };
            let was = std::mem::take(&mut document.was);
            left.push(TakenDocument {
                id: *id,
                was: was.clone(),
                file: document.file_id.clone(),
                copy: document
                    .keeping
                    .name()
                    .filter(|_| document.keeping.has_copy())
                    .map(str::to_owned),
            });
            let shown = document.shown();
            if document.keeping.has_copy()
                && let Some(name) = document.keeping.name()
            {
                names.push(name.to_owned());
                if document.keeping.is_unsure() {
                    unsure.push(name.to_owned());
                }
            }
            let mut kept = document.keeping.in_copy();
            if let Some((edit, text)) = document.keeping.take_held() {
                kept = Some(kept.map_or(edit, |kept| kept.max(edit)));
                held.push(Held {
                    // A Recovered document's text was for the file it says.
                    file: document.path.clone().or(document.kept_for.clone()),
                    text,
                    // The document it comes back as came back from this one.
                    was: was.into_iter().chain([*id]).collect(),
                });
            }
            self.gone.insert(
                *id,
                Gone {
                    kept,
                    clean: document.keeping.clean_edit(),
                    file: document.path,
                    baseline: document.disk,
                    shown,
                    late: None,
                },
            );
        }
        self.tabs.retain(|id| self.open.contains_key(id));
        if self.active.is_some_and(|id| !self.open.contains_key(&id)) {
            self.active = None;
        }
        Taken {
            names,
            unsure,
            held,
            left,
        }
    }

    /// A page took the documents `left` over (session.rs, `take_over`),
    /// and brought back the documents `ids`, under new ids: which of `left`
    /// each came back from, if any, each of `left` once. One with a file
    /// came back as the document with that file, as there is one document
    /// a file; one with none, untitled or Recovered, as the document with
    /// no file that has its copy. A copy of a document with a file that
    /// comes back Recovered, as the session didn't vouch for it, came back
    /// from no document: its file's tab is that document. Each that came
    /// back from one remembers the ids that one had (`Document::was`), with
    /// its own last. Returns, for each of `ids` that came back from one of
    /// `left`, its id and those ids.
    pub(crate) fn came_back(
        &mut self,
        mut left: Vec<TakenDocument>,
        ids: &[u64],
    ) -> Vec<(u64, Vec<u64>)> {
        let mut back = Vec::new();
        for id in ids {
            let Some(document) = self.open.get_mut(id) else {
                continue;
            };
            let copy = document
                .keeping
                .name()
                .filter(|_| document.keeping.has_copy());
            let from = left.iter().position(|before| match &before.file {
                Some(file) => document.file_id.as_ref() == Some(file),
                None => {
                    document.file_id.is_none()
                        && before.copy.is_some()
                        && before.copy.as_deref() == copy
                }
            });
            let Some(from) = from else { continue };
            let before = left.swap_remove(from);
            let mut was = before.was;
            was.push(before.id);
            document.was.clone_from(&was);
            back.push((*id, was));
        }
        back
    }

    /// The copies `names` are at their names, but their folder hasn't been
    /// flushed since they were written, even as a page took the documents
    /// over (session.rs): each document that came back from one of them
    /// is unsure of it still (keep.rs, `Keeping::still_unsure`), so a keep
    /// of the edit it holds is wanted again, and the window's close asks
    /// about it if no tab shows it (`unsettled`). Returns their ids.
    pub(crate) fn unsure_again(&mut self, names: &[String]) -> Vec<u64> {
        let mut ids = Vec::new();
        for (id, document) in &mut self.open {
            let named = document
                .keeping
                .name()
                .is_some_and(|name| names.iter().any(|unsure| unsure == name));
            if named && document.keeping.has_copy() {
                document.keeping.still_unsure();
                ids.push(*id);
            }
        }
        ids
    }

    /// The tabs as a page just took the documents over (session.rs): `ids`,
    /// in order, then any tab the page has of its own, and the active one,
    /// until the page gives its tabs (`set_tabs`). So a page that goes
    /// before it has leaves them for the next in the same order.
    pub(crate) fn provisional_tabs(&mut self, ids: &[u64], active: Option<u64>) {
        let mut tabs: Vec<u64> = ids
            .iter()
            .copied()
            .filter(|id| self.open.contains_key(id))
            .collect();
        tabs.extend(self.tabs.iter().filter(|id| !ids.contains(id)));
        self.active = active
            .filter(|id| tabs.contains(id))
            .or(self.active)
            .or(tabs.first().copied());
        self.tabs = tabs;
    }

    /// A document that came back from its file as a page took the
    /// documents over, whose copy `copy` holds the same text (session.rs):
    /// the copy stays as its own (keep.rs, `Keeping::kept_clean`), so that
    /// it is still on disk if the page goes before it has the document,
    /// and its file is deleted. A save or a close settles it, as for any
    /// copy, and so does the next start.
    pub(crate) fn keep_clean_copy(&mut self, id: u64, copy: &LeftCopy) {
        if let Some(document) = self.open.get_mut(&id) {
            document.keeping = Keeping::kept_clean(copy.name.clone());
        }
    }

    /// Close document `id`: Rust forgets its file, its checks, its flag and
    /// its images, which the asset protocol stops serving, and it leaves
    /// the tabs and the session. If it was the active tab, none is until
    /// the webview says (`set_tabs`). Its file, if it has one, is the most
    /// recently closed, to reopen (session.rs). Every command given `id`
    /// from then on refuses. Refuses an id that isn't open.
    ///
    /// Its kept unsaved text (keep.rs) goes with it if `remove`
    /// (`remove_copy`): the user chose Don't Save, or its file was just
    /// read and holds its tab's text (`forget_document`). If the copy
    /// can't be removed, the document closes all the same; the copy is
    /// marked loose, so the next start brings its text back as a Recovered
    /// tab, never as its file's, and the webview is told (`troubles`). It
    /// is told too if the copy was removed, but its folder couldn't be
    /// flushed since: a start after a power cut may then bring it back.
    /// Without `remove` (`CloseAs::Leave`), the copy stays where it is,
    /// marked loose if it can be, for the next start to bring back in a
    /// Recovered tab, or to remove if its file holds its text by then.
    pub(crate) fn close(&mut self, id: u64, remove: bool) -> Result<(), String> {
        let document = self
            .open
            .remove(&id)
            .ok_or_else(|| format!("document {id} isn't open, so there was nothing to close"))?;
        if let Some(path) = &document.path {
            self.closed.record(id, path);
        }
        reached("removing");
        if let Some(copy) = document.keeping.name() {
            if !remove {
                // Not its file's any more: the session stops naming it.
                if let Err(e) = self.unsaved.loosen(copy) {
                    eprintln!("AnotherMD: {copy} couldn't be marked as it was left: {e}");
                }
            } else if let Err(e) = self.remove_copy(copy) {
                let message = format!(
                    "{}: as its tab closed, the copy AnotherMD kept of its unsaved text, in {}, was to go, but {e}. {}",
                    document.shown(),
                    self.unsaved.shown(),
                    self.left_behind(copy, &e)
                );
                eprintln!("AnotherMD: {message}");
                self.troubles.push(message);
            }
        }
        reached("removed");
        self.tabs.retain(|tab| *tab != id);
        if self.active == Some(id) {
            self.active = None;
        }
        self.save_session();
        Ok(())
    }

    /// The webview's tabs: the documents `ids` show, in order, and the
    /// active one, which must be one of them; none only with no tabs.
    /// `numbered` is each untitled tab whose name shows a number, with
    /// that number: `(id, 2)` for `Untitled 2`. Every other tab's name
    /// shows none. A document that isn't one of the tabs keeps the number
    /// it had: its tab has left them as it closes, and Rust's messages
    /// about its close still name it as its tab did. Refuses, changing
    /// nothing, an id that isn't open, one given twice, or a number for a
    /// document that isn't one of the tabs or is numbered twice. A
    /// document can be open without a tab.
    pub(crate) fn set_tabs(
        &mut self,
        ids: Vec<u64>,
        active: Option<u64>,
        numbered: &[(u64, u32)],
    ) -> Result<(), String> {
        let mut seen = HashSet::new();
        for id in &ids {
            if !self.open.contains_key(id) {
                return Err(format!(
                    "document {id} isn't open, so the tabs weren't changed"
                ));
            }
            if !seen.insert(*id) {
                return Err(format!(
                    "document {id} is in two tabs, so the tabs weren't changed"
                ));
            }
        }
        match active {
            Some(active) if !ids.contains(&active) => {
                return Err(format!(
                    "document {active} isn't one of the tabs, so it can't be the active one"
                ));
            }
            None if !ids.is_empty() => {
                return Err("one of the tabs must be active".into());
            }
            _ => {}
        }
        let mut numbers = HashMap::new();
        for (id, number) in numbered {
            if !seen.contains(id) {
                return Err(format!(
                    "document {id} is numbered but isn't one of the tabs, so the tabs weren't changed"
                ));
            }
            if numbers.insert(*id, *number).is_some() {
                return Err(format!(
                    "document {id} is numbered twice, so the tabs weren't changed"
                ));
            }
        }
        for (id, document) in &mut self.open {
            if seen.contains(id) {
                document.number = numbers.get(id).copied();
            }
        }
        self.tabs = ids;
        self.active = active;
        self.save_session();
        Ok(())
    }

    /// The tabs, in order, and the active one, as the webview last gave
    /// them, less the documents closed since.
    #[cfg(test)]
    pub(crate) fn tabs(&self) -> (&[u64], Option<u64>) {
        (&self.tabs, self.active)
    }

    /// The window title: the active document's name (`Document::name`),
    /// after `• ` while it has unsaved changes, then the app's name. Just
    /// the app's name with no active document: before the webview first
    /// gives its tabs, with none, or once the active one has closed.
    pub(crate) fn title(&self) -> String {
        let Some(document) = self.active.and_then(|id| self.open.get(&id)) else {
            return APP_NAME.into();
        };
        let marker = if document.modified { "• " } else { "" };
        format!("{marker}{} — {APP_NAME}", document.name())
    }

    /// Document `id`'s name (`Document::name`). Refuses an id that isn't
    /// open.
    pub(crate) fn name(&self, id: u64) -> Result<String, String> {
        Ok(self.document(id)?.name())
    }

    /// Document `id`'s name in the question about its unsaved changes
    /// (unsaved.rs, `ask_to_save`). `number`, if given, is its tab's
    /// number, as the close that asks has it, which names it in place of
    /// the one Rust last heard: a tab closed just after New may close
    /// before Rust hears of its number (`set_tabs`), and its question would
    /// otherwise call it plain `Untitled`, which may be another tab's name.
    pub(crate) fn asked_name(&self, id: u64, number: Option<u32>) -> Result<String, String> {
        let document = self.document(id)?;
        Ok(document.named(number.or(document.number)))
    }

    /// Whether no document is open, and Rust holds no text for none
    /// (`strays`): then closing the window drops no text. Reads nothing:
    /// it is asked on the main thread (unsaved.rs, `request_close`).
    pub(crate) fn is_empty(&self) -> bool {
        self.open.is_empty() && self.strays.is_empty()
    }

    /// The names of the documents that have unsaved changes, as the
    /// webview last said: those in tabs first, in tab order, then the
    /// others, oldest first; then the text Rust holds for no document
    /// (`strays`). For Rust's own question about closing (unsaved.rs),
    /// which goes by them only with no page to ask.
    pub(crate) fn modified(&self) -> Vec<String> {
        let tabs = self.tabs.iter().filter_map(|id| self.open.get(id));
        let others = self
            .open
            .iter()
            .filter(|(id, _)| !self.tabs.contains(id))
            .map(|(_, document)| document);
        tabs.chain(others)
            .filter(|document| document.modified)
            .map(Document::name)
            .chain(self.strays.iter().map(|stray| stray.shown.clone()))
            .collect()
    }

    /// Whether document `id` has unsaved changes, as Rust has it, for the
    /// tests.
    #[cfg(test)]
    pub(crate) fn is_modified(&self, id: u64) -> bool {
        self.document(id).is_ok_and(|document| document.modified)
    }

    /// Document `id`'s Save As defaults (`Document::save_as_defaults`).
    pub(crate) fn save_as_defaults(&self, id: u64) -> Result<(String, Option<PathBuf>), String> {
        Ok(self.document(id)?.save_as_defaults())
    }

    /// `AlreadyOpen` for document `id`, by its file's path, for display
    /// only.
    fn already_open(&self, id: u64) -> Result<Opened, String> {
        Ok(Opened::AlreadyOpen {
            id,
            path: self.document(id)?.shown(),
        })
    }

    /// Resolve `reference`, an image's source in document `id`, to an image
    /// file, and let the asset protocol serve it (`Document::grant_image`).
    /// Refuses an id that isn't open.
    pub(crate) fn grant_image(&mut self, id: u64, reference: &str) -> Result<PathBuf, String> {
        self.document_mut(id)?.grant_image(reference)
    }

    /// What decides which images document `id` may load (`grant_image`),
    /// for an export to put the same ones inside its file (export.rs): its
    /// file, and the sources it links to, as it was opened or last saved.
    /// `None` while it is untitled: it has no folder, so no images. Refuses
    /// an id that isn't open. Grants nothing, and changes nothing.
    pub(crate) fn image_rules(&self, id: u64) -> Result<Option<ImageRules>, String> {
        let document = self.document(id)?;
        Ok(document
            .path
            .clone()
            .map(|path| (path, document.linked.clone())))
    }

    /// Whether the asset protocol may serve `path`, which is canonical: an
    /// open document has been granted it.
    pub(crate) fn may_serve(&self, path: &Path) -> bool {
        self.open
            .values()
            .any(|document| document.images.values().any(|image| image == path))
    }

    /// A save of document `id` wrote contents that link to `linked`
    /// (`Document::saved`), for the tests.
    #[cfg(test)]
    pub(crate) fn saved(&mut self, id: u64, linked: HashSet<String>) {
        self.document_mut(id).unwrap().saved(linked);
    }
}

/// The document in `open`, other than `except`, whose file is the one at
/// `path`, compared as `same_file` (recent.rs) compares them: the one that
/// last read or wrote it (`last_had`), or else one whose path leads there
/// now, looked up afresh, as a link on the way may have changed. Or one
/// whose path names the same file now by another name, as a hard link
/// does (`file_key`): an export or a Save As there would replace that
/// document's file, and an open would give the file a second tab.
fn holding(open: &BTreeMap<u64, Document>, path: &Path, except: Option<u64>) -> Option<u64> {
    let file = same_file(path);
    last_had(open, &file, except).or_else(|| {
        let key = file_key(path);
        open.iter()
            .filter(|(id, _)| Some(**id) != except)
            .find(|(_, document)| {
                document.path.as_deref().is_some_and(|other| {
                    same_file(other) == file || (key.is_some() && file_key(other) == key)
                })
            })
            .map(|(id, _)| *id)
    })
}

/// The document in `open`, other than `except`, that last read or wrote
/// `file` (`same_file`), even if it has been deleted since.
fn last_had(open: &BTreeMap<u64, Document>, file: &OsString, except: Option<u64>) -> Option<u64> {
    open.iter()
        .filter(|(id, _)| Some(**id) != except)
        .find(|(_, document)| document.file_id.as_ref() == Some(file))
        .map(|(id, _)| *id)
}

/// Where the active document's title goes: the app's window, or a stand-in
/// in the tests. The functions below call it with the state's lock held, so
/// titles are set in the order the state changed. From a command, which
/// runs off the main thread, `set_title` only queues the change for the
/// main thread's event loop (tauri-runtime-wry 2.12.3, `send_user_message`),
/// so the lock isn't held while the window redraws.
pub(crate) trait TitleBar {
    fn show_title(&self, title: &str);
}

impl<R: Runtime> TitleBar for WebviewWindow<R> {
    fn show_title(&self, title: &str) {
        // Only a label: if the window can't take it (it is closing), the
        // documents are unaffected.
        let _ = self.set_title(title);
    }
}

pub(crate) fn lock(state: &Mutex<Documents>) -> Result<MutexGuard<'_, Documents>, String> {
    state.lock().map_err(|e| e.to_string())
}

/// Open the file at `path`, which the user chose outside the webview.
///
/// If a document has that file open already (`holding`), returns
/// `AlreadyOpen` with its id, reading nothing and changing no document;
/// `path` still becomes the most recent file (recent.rs), as the user
/// opened it.
///
/// Otherwise reads it, and adds a document for it with the next id.
/// Returns `Opened`: its id, its path for display only, its contents,
/// which are the file's bytes unchanged (no line-ending, BOM or whitespace
/// handling), and the leftover recovery copies of the file that differ
/// from it, to offer (recovery.rs; copies the same as the file are
/// removed). The file becomes the most recent one. Every open goes through
/// here: the open dialog's, a restored copy's, a recent file's, a closed
/// tab's reopened (session.rs), and one passed on the command line or by
/// the file association (passed.rs).
///
/// A file that isn't valid UTF-8 is refused, as a lossy decode would
/// replace bytes and then write the replacements on save. But its recovery
/// copies are looked for before its bytes are decoded: a save cut
/// off part-way, mid-character, leaves the file so, and its copy holds the
/// text it had before. If it has any, returns `Unreadable`, with them, to
/// offer as an open of a readable file does, adding no document and
/// writing nothing; otherwise the error says it isn't UTF-8, as ever.
///
/// The caller holds the state's lock, so the check, the read and the new
/// document happen under one lock: no other open of the same file, and no
/// Save As onto it, can come in between.
pub(crate) fn open_path(documents: &mut Documents, path: PathBuf) -> Result<Opened, String> {
    open_document(documents, path, true, true)
}

/// Open the file at `path`, which the last session had open in a tab, as
/// `open_path` does, but leave the recent files as they are: restoring the
/// session at start (session.rs) isn't the user opening a file.
///
/// Without `offers`, the file's recovery copies aren't looked for: a page
/// taking the documents over from a page that has gone (session.rs) brings
/// back a file that page had open, and was offered them for. A file that
/// isn't UTF-8 is an error, recovery copies or not: the start offers every
/// copy itself (`recovery_offers`), before it restores the session.
pub(crate) fn open_from_session(
    documents: &mut Documents,
    path: PathBuf,
    offers: bool,
) -> Result<Opened, String> {
    match open_document(documents, path, false, offers)? {
        Opened::Unreadable { path, reason, .. } => Err(unopened(&path, &reason)),
        opened => Ok(opened),
    }
}

/// Why the file at `path` (for display) wasn't opened: `reason`.
fn unopened(path: &str, reason: &str) -> String {
    format!("{path}: {reason}, so it wasn't opened, and nothing was changed")
}

/// `open_path`, making the file the most recent one if `recent`, and
/// looking for its recovery copies if `offers`. A new document changes the
/// session (session.rs).
fn open_document(
    documents: &mut Documents,
    path: PathBuf,
    recent: bool,
    offers: bool,
) -> Result<Opened, String> {
    if let Some(id) = documents.holding(&path, None) {
        if recent {
            let _ = documents.recent.record(&path);
        }
        return documents.already_open(id);
    }
    // With a look at its metadata first, so that a check for outside
    // changes needn't read it again (watch.rs).
    let (bytes, stamp) = watch::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    // Before the bytes are decoded: a file a save cut off mid-character
    // isn't UTF-8, and its copies are what it held before.
    let recovery = if offers {
        documents.offers_for(&path)
    } else {
        Vec::new()
    };
    // A lossy decode would replace bytes and then write the replacements on
    // save, so refuse the file instead.
    let contents = match String::from_utf8(bytes) {
        Ok(contents) => contents,
        Err(e) => {
            let shown = path.display().to_string();
            let reason = format!("not valid UTF-8 ({e})");
            if recovery.is_empty() {
                return Err(unopened(&shown, &reason));
            }
            return Ok(Opened::Unreadable {
                path: shown,
                reason,
                recovery,
            });
        }
    };
    Ok(add_opened(documents, path, contents, stamp, recent, recovery).1)
}

/// Add a document for the file at `path`, which no document has open and
/// which was just read: it holds `contents`, and `stamp` is the look taken
/// as it was read (watch.rs, `read`); `recovery` is its recovery copies, to
/// offer. The rest of `open_document`. Gives the new document's id too.
fn add_opened(
    documents: &mut Documents,
    path: PathBuf,
    contents: String,
    stamp: Option<Stamp>,
    recent: bool,
    recovery: Vec<Offer>,
) -> (u64, Opened) {
    let shown = path.display().to_string();
    let id = documents.add_file(path, &contents);
    documents.looked_at(id, stamp);
    if recent {
        documents.record_recent(id);
    }
    documents.save_session();
    let opened = Opened::Opened {
        id,
        path: shown,
        contents,
        recovery,
    };
    (id, opened)
}

/// The file at `path`, read now, if it holds `text` byte for byte: its
/// bytes, and the look taken as it was read (watch.rs, `read`). Read as a
/// check reads it, so a pipe or a device in its place is refused unread,
/// and nothing is written to it. A file of another length can't hold the
/// text, and isn't read at all.
fn read_same(path: &Path, text: &str) -> Option<(Vec<u8>, Option<Stamp>)> {
    if std::fs::metadata(path).ok()?.len() != text.len() as u64 {
        return None;
    }
    watch::read(path)
        .ok()
        .filter(|(bytes, _)| bytes == text.as_bytes())
}

/// At start, bring back the tab the last session had for the file at
/// `path`, whose kept unsaved text is `copy`, from its file, if the file
/// holds the copy's text byte for byte: then nothing of the copy needs
/// bringing back, the tab has nothing unsaved, as `open_from_session`
/// gives it, and the copy is removed (`Documents::discard`). `None`, with
/// nothing changed, if the file holds anything else, has gone or can't be
/// read: the copy then comes back as the tab's unsaved text, as ever
/// (`Documents::add_kept`).
///
/// One read does both. The bytes compared with the copy are the bytes the
/// tab comes back with, and the copy goes only once the document is there
/// to give them: so whatever another program does to the file meanwhile,
/// the text is in the tab or in the copy, never in neither (decided on
/// 2026-11-17). Were the file compared first and opened after, a
/// file deleted in between would leave no tab and no copy. A start with
/// unsaved text kept reads no file twice.
///
/// If a document has the file open already (one opened during the start),
/// the tab is that document's, and the copy goes only if that document
/// has nothing unsaved and the file, read now, holds the copy's text byte
/// for byte (`Documents::discard_same`).
///
/// With `taking` (a page taking the documents over from a page that has
/// gone, session.rs), the copy isn't removed, and no recovery copies are
/// looked for: the copy stays as the new document's own
/// (`Documents::keep_clean_copy`), and, with a document that had the file
/// open already, where it is, for the next start.
pub(crate) fn open_same(
    documents: &mut Documents,
    path: PathBuf,
    copy: &LeftCopy,
    taking: bool,
) -> Option<Opened> {
    if let Some(id) = documents.holding(&path, None) {
        let opened = documents.already_open(id).ok()?;
        return documents.discard_same(copy, taking).then_some(opened);
    }
    reached("comparing");
    let (bytes, stamp) = read_same(&path, &copy.text)?;
    // The copy's text, which is UTF-8, byte for byte.
    let contents = String::from_utf8(bytes).ok()?;
    let recovery = if taking {
        Vec::new()
    } else {
        documents.offers_for(&path)
    };
    let (id, opened) = add_opened(documents, path, contents, stamp, false, recovery);
    reached("restored");
    if taking {
        documents.keep_clean_copy(id, copy);
    } else {
        documents.discard(copy);
    }
    Some(opened)
}

/// Add an empty, untitled document. Returns its id.
#[cfg(test)]
pub(crate) fn new_document(state: &Mutex<Documents>) -> Result<u64, String> {
    Ok(lock(state)?.add_untitled())
}

/// Wait for document `id`'s turn (keep.rs, `Keeping::turn`), before taking
/// the state's lock: a keep of it writing its copy finishes first. `None`
/// if it isn't open, which the command then refuses as it always has.
fn turn(state: &Mutex<Documents>, id: u64) -> Result<Option<Arc<Mutex<()>>>, String> {
    Ok(lock(state)?.turn(id).ok())
}

/// For the tests: what is called at each point a save reaches (`reached`).
#[cfg(test)]
pub(crate) type Reached = Option<Box<dyn FnMut(&str)>>;

#[cfg(test)]
thread_local! {
    /// For the tests: called with the name of each point a save reaches on
    /// this thread (`reached`), so that a test can stop it there as a crash
    /// would, leaving the disk as it is at that point (keep.rs's tests).
    pub(crate) static REACHED: std::cell::RefCell<Reached> =
        const { std::cell::RefCell::new(None) };
}

/// A save has reached `point`: `marking` (its document's copy is about to
/// be marked loose), `writing` (the user's file is about to be written),
/// `written`, `cleaned` (a copy with no later edit has been removed),
/// `rebinding` (a copy that stayed is about to be written again) and
/// `rebound`. And a close: `removing` (its document's copy is about to be
/// removed) and `removed`. And a read of a file by an open, a reload or a
/// check (watch.rs, `read_file`): `opening` (its path has been looked at,
/// and it is about to be opened). And a check that found a file missing
/// (watch.rs, `check`): `looking again` (it is about to wait, then look
/// once more). And a start bringing a tab back from a file that may hold
/// its kept copy's text (`open_same`): `comparing` (the file is about to
/// be read) and `restored` (the tab is back from it, and the copy is about
/// to be removed). And a write in place (in_place.rs), a save's or an
/// export's: `opening to write` (its path has been looked at, and it is
/// about to be opened). Nothing outside the tests.
pub(crate) fn reached(_point: &str) {
    #[cfg(test)]
    REACHED.with(|reached| {
        if let Some(reached) = reached.borrow_mut().as_mut() {
            reached(_point);
        }
    });
}

/// Write `contents`, from document `id`, to `target` or the document's file
/// (`Documents::write`), make the file the most recent one (recent.rs), and
/// title `window`, as the document may be the active one. Returns the
/// file's path, for display only, or the conflict that stopped Save. Save
/// and Save As both write through here. `edit` is the webview's number for
/// the edit `contents` has the text of: once they are written, the
/// document's kept unsaved text goes, unless it is newer (keep.rs); then it
/// stays, written again for the file and the contents just saved, or, if
/// that fails, as it is, marked loose, and the webview is told
/// (`Documents::troubles`).
pub(crate) fn write_document(
    window: &impl TitleBar,
    state: &Mutex<Documents>,
    id: u64,
    target: Option<PathBuf>,
    contents: &str,
    overwrite: bool,
    edit: Option<u64>,
) -> Result<Written, String> {
    // Before the lock, which image requests wait for.
    let linked = linked_images(contents);
    let turn = turn(state, id)?;
    let _turn = turn
        .as_deref()
        .map(|turn| turn.lock().unwrap_or_else(PoisonError::into_inner));
    // Held through the write, so no other document can take the file
    // part-way.
    let mut documents = lock(state)?;
    let written = documents.write(id, target, contents, linked, overwrite)?;
    if written.is_ok() {
        reached("written");
        documents.clean(id, edit)?;
        reached("cleaned");
        documents.record_recent(id);
        window.show_title(&documents.title());
        rebind_copy(state, documents, id, "save");
    }
    Ok(written)
}

/// After a save or a reload of document `id` (`after`: `save`, or
/// `reload`), with `documents` the state's lock: a copy that stayed holds a
/// later edit, kept for the file as it was before, and is marked loose:
/// write it again, bound, for the file and what Save checks it holds now.
/// Outside the lock, as a keep writes, and within the document's turn,
/// which the caller holds. The save or the reload stands whatever comes of
/// it, and so does the copy: if it can't be written again it stays as it
/// is, loose, text that is in no file, until a keep replaces it (keep.rs),
/// and the webview is told.
fn rebind_copy(
    state: &Mutex<Documents>,
    documents: MutexGuard<'_, Documents>,
    id: u64,
    after: &str,
) {
    let Some(plan) = documents.plan_rebind(id) else {
        return;
    };
    drop(documents);
    reached("rebinding");
    let rebound = keep::rebind(&plan);
    if !matches!(rebound, Err(NotKept::Unwritten(_))) {
        reached("rebound");
    }
    if let Ok(mut documents) = lock(state) {
        match &rebound {
            Ok(()) => documents.rebound(id, None, after),
            Err(NotKept::Unflushed(e)) => documents.rebound(id, Some(e), after),
            Err(NotKept::Unwritten(e)) => documents.not_rebound(id, e, after),
        }
    }
}

/// Reload document `id` from its file (watch.rs): its text, the
/// file's bytes exactly, as an open reads them (no line-ending, BOM or
/// whitespace handling). The document then holds them as a save would leave
/// it (`Documents::reload`): Save checks the file against them, its images
/// follow them, and it counts as unchanged. Its kept copy, if it has one,
/// stays, written again for what Save checks now: no reload removes one
/// (`Documents::remove_copy`).
///
/// Refuses, changing nothing (what Save checks, the copy and the images are
/// as they were), if the document is closed or untitled, as Save refuses
/// it, or if its file can't be read or isn't UTF-8, saying why.
///
/// If nothing is at the file's path, nothing changes either, and the reply
/// says so (`Reloaded::Gone`), apart from an error, since the webview then
/// counts the tab as one whose file went: unsaved, with its text kept at
/// once. The file counts as gone here too, and the next checks say again
/// what they find (`Watch::missed`). With `alone`, a reload nobody asked
/// for, the reply is the same if the file has gone at any time since the
/// document was last loaded or saved, whatever is at its path now, and
/// nothing is read: a tab reloads by itself only if its file has stayed
/// there (watch.rs, 'Gone, for good').
/// A pipe or a device in the file's place is refused unread, so it can't
/// leave the reload waiting with the turn held (watch.rs, `read_file`).
/// Changes neither the recent files nor the tabs.
///
/// Takes the document's turn, with its keeps, saves and close (keep.rs,
/// `Keeping::turn`), so its file stays the one it has throughout. Reads the
/// file outside the state's lock, as a keep writes, with the document
/// marked as being read, so that no check for outside changes reports the
/// reload (watch.rs).
pub(crate) fn reload_document(
    state: &Mutex<Documents>,
    id: u64,
    alone: bool,
) -> Result<Reloaded, String> {
    let turn = lock(state)?.turn(id).map_err(|_| NOT_RELOADED)?;
    let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
    let path = match lock(state)?.start_reload(id, alone)? {
        Ok(path) => path,
        Err(path) => {
            return Ok(Reloaded::Gone(format!(
                "{} was moved or deleted while this tab was open, so it wasn't reloaded without asking, and nothing was changed",
                path.display()
            )));
        }
    };
    reached("reading");
    let unchanged = "so it wasn't reloaded, and nothing was changed";
    let read = match watch::read(&path) {
        Err(e) if watch::nothing_there(&e) => {
            let mut documents = lock(state)?;
            documents.stop_reading(id);
            documents.missed(id);
            return Ok(Reloaded::Gone(format!(
                "{}: {e}, {unchanged}",
                path.display()
            )));
        }
        read => read,
    };
    let read = read
        .map_err(|e| format!("{}: {e}, {unchanged}", path.display()))
        .and_then(|(bytes, stamp)| {
            // A lossy decode would replace bytes, and a save would write
            // the replacements, as for an open.
            let contents = String::from_utf8(bytes)
                .map_err(|e| format!("{}: not valid UTF-8 ({e}), {unchanged}", path.display()))?;
            // Before the lock, which image requests wait for.
            let linked = linked_images(&contents);
            Ok((contents, linked, stamp))
        });
    let mut documents = lock(state)?;
    documents.stop_reading(id);
    let (contents, linked, stamp) = read?;
    documents.reload(id, &path, &contents, linked, stamp)?;
    rebind_copy(state, documents, id, "reload");
    Ok(Reloaded::Text(contents))
}

/// What `reload_document` replies, as `{ text }` or `{ gone }`.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Reloaded {
    /// The file's text, which the document now holds as its saved text.
    Text(String),
    /// Nothing was reloaded, and nothing has changed, for this reason:
    /// nothing is at the file's path, or the reload was one nobody asked
    /// for and the file has gone since the document was last loaded or
    /// saved (watch.rs, 'Gone, for good'). The file counts as gone from
    /// now on.
    Gone(String),
}

/// Record whether document `id` has unsaved changes, and title `window` to
/// match. That is all a report does: one that says a document has no
/// unsaved changes again (an undo back to the saved text) leaves its kept
/// copy where it is (`Documents::remove_copy`).
///
/// With `discard`, the user chose Don't Save for the document as the
/// window closes, for its text up to that edit of the webview's: its kept
/// unsaved text goes, unless it is of a later edit (keep.rs), and the
/// document stays open, for the next start to bring its tab back from its
/// file. In the document's turn, with its keeps.
pub(crate) fn report_modified(
    window: &impl TitleBar,
    state: &Mutex<Documents>,
    id: u64,
    modified: bool,
    discard: Option<u64>,
) -> Result<(), String> {
    let turn = match discard {
        Some(_) => turn(state, id)?,
        None => None,
    };
    let _turn = turn
        .as_deref()
        .map(|turn| turn.lock().unwrap_or_else(PoisonError::into_inner));
    let mut documents = lock(state)?;
    documents.set_modified(id, modified)?;
    if discard.is_some() {
        documents.clean(id, discard)?;
    }
    window.show_title(&documents.title());
    Ok(())
}

/// How a document closes (`forget_document`, `close_document`): what the
/// webview knows of its text, which decides what becomes of its kept copy.
/// From the webview it is `"discard"`, `{ "unchanged": text }` or
/// `"leave"`.
#[derive(Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum CloseAs {
    /// The user chose Don't Save for it. Its kept copy goes with it.
    Discard,
    /// It has nothing unsaved, and nobody was asked. With it comes the
    /// text its tab holds at that moment. Its file is read now, and the
    /// document closes only if the file holds that text, byte for byte:
    /// its kept copy, if it has one, goes with it. If the file holds other
    /// bytes, has gone or can't be read, the document's text may be
    /// nowhere else: it doesn't close, and nothing changes. Nor does it
    /// close, and nothing is read, if the file has gone at any look since
    /// the document was last loaded or saved, whatever is at its path by
    /// now (watch.rs, 'Gone, for good').
    /// An untitled document's saved text is the empty document, which no
    /// file holds: there is nothing to read, and it closes only if the
    /// text given is empty.
    Unchanged(String),
    /// No tab shows it, so nobody can be asked about it (the page was
    /// loaded again, say). It closes, and its kept copy stays, for the
    /// next start.
    Leave,
}

/// What a close of a document with nothing unsaved does first
/// (`Documents::start_look`).
enum Look {
    /// Read the document's file, here, and close the document only if it
    /// holds the tab's text.
    Read(PathBuf),
    /// Close it, with nothing to read: it is untitled, and its tab is
    /// empty. Or it isn't open, which `Documents::close` refuses.
    Close,
    /// Leave it open, with nothing read.
    Stay,
}

/// Close document `id` (`Documents::close`) as `how` says, and title
/// `window` to match. Returns whether it closed: always, but for
/// `CloseAs::Unchanged`, where the document's file is read first (decided
/// on 2026-11-16), here, in the document's turn, outside the
/// state's lock, with the document marked as being read, as a reload
/// reads it:
/// - The file holds the text the document's tab holds, which came with
///   the close, byte for byte (`read_same`): the document closes and its
///   kept copy goes, in the same hold of the lock as the look is
///   recorded, so nothing comes between the proof and its use.
/// - Anything else (decided on 2026-11-17): the file holds
///   other bytes, has gone or can't be read. Nothing proves the
///   document's text is anywhere but in its tab, whatever the webview had
///   heard when it asked for this close, so the document stays open, with
///   its copy, its file counts as gone (`Watch::missed`), `false` comes
///   back, and the webview counts the tab as one whose file went: unsaved,
///   its text kept at once, and asked about.
///
/// The proof is the bytes (decided on 2026-11-18): the file's,
/// compared one by one with the tab's own text as it is then. What Save
/// checks the file by, a length and a checksum (save.rs), decides nothing
/// here: two different texts can share both, and a file changed from one
/// to the other would pass for unchanged, and the tab's text go with
/// nobody asked. Nor does what Rust recorded of the document's saved text
/// decide: the text compared is the tab's.
///
/// Before any of that, a document whose file has gone at any look since
/// it was last loaded or saved (`Documents::start_look`) stays open, as
/// in the last case, with nothing read: a check may have told the file
/// gone in a reply the webview hasn't heard yet, and what is at the path
/// since, the document's own bytes included, is no proof that the file
/// has held them all along. An untitled document has no file to hold its
/// text, so it closes only if its tab is empty, and stays open, with
/// nothing changed, if not.
pub(crate) fn forget_document(
    window: &impl TitleBar,
    state: &Mutex<Documents>,
    id: u64,
    how: CloseAs,
) -> Result<bool, String> {
    let turn = turn(state, id)?;
    let _turn = turn
        .as_deref()
        .map(|turn| turn.lock().unwrap_or_else(PoisonError::into_inner));
    let mut looked = None;
    if let CloseAs::Unchanged(text) = &how {
        // In a statement of its own: the lock isn't held while reading.
        let look = lock(state)?.start_look(id, text);
        match look {
            Look::Read(path) => {
                reached("confirming");
                let same = read_same(&path, text).is_some();
                looked = Some((path, same));
            }
            Look::Close => {}
            Look::Stay => return Ok(false),
        }
    }
    let mut documents = lock(state)?;
    if let Some((path, same)) = looked {
        documents.stop_reading(id);
        if !documents.confirm(id, &path, same)? {
            return Ok(false);
        }
    }
    documents.close(id, how != CloseAs::Leave)?;
    window.show_title(&documents.title());
    Ok(true)
}

/// Record the webview's tabs and the untitled ones' numbers
/// (`Documents::set_tabs`), and title `window` for the active one.
#[cfg(test)]
pub(crate) fn show_tabs(
    window: &impl TitleBar,
    state: &Mutex<Documents>,
    ids: Vec<u64>,
    active: Option<u64>,
    numbered: &[(u64, u32)],
) -> Result<(), String> {
    show_tabs_in(window, &mut *lock(state)?, ids, active, numbered)
}

/// `show_tabs`, with the state's lock held already.
fn show_tabs_in(
    window: &impl TitleBar,
    documents: &mut Documents,
    ids: Vec<u64>,
    active: Option<u64>,
    numbered: &[(u64, u32)],
) -> Result<(), String> {
    documents.set_tabs(ids, active, numbered)?;
    window.show_title(&documents.title());
    Ok(())
}

/// Show the native open dialog, filtered to `.md` and `.markdown`, and open
/// the picked file (`open_path`).
///
/// Returns `{ kind: "opened", id, path, contents, recovery }` for a new
/// document, `{ kind: "alreadyOpen", id, path }` if document `id` has the
/// file open already, or `null` if the user cancels. `id` goes back to the
/// other commands. `path` is for display only. `recovery` is the file's
/// leftover recovery copies, for the webview to offer to restore
/// (`resolve_recovery`). Every other document stays as it was.
///
/// Async so it runs off the main thread: `blocking_pick_file` needs the main
/// thread's event loop free to run the dialog.
///
/// Refuses a request from a page that has gone (page.rs), before the
/// dialog and again after it, opening nothing.
#[tauri::command]
pub async fn open_file(
    window: WebviewWindow,
    page: Page,
    state: State<'_, Mutex<Documents>>,
) -> Result<Option<Opened>, String> {
    lock(&state)?.for_page(page)?;
    let Some(picked) = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    open_path(&mut documents, path).map(Some)
}

/// New: add an empty, untitled document. It has no path, links to no
/// images, and has no folder for the folder rule to grant images in. Returns
/// its id. Save on it needs Save As first. Every other document stays as it
/// was. Refuses a request from a page that has gone (page.rs).
#[tauri::command]
pub async fn new_file(page: Page, state: State<'_, Mutex<Documents>>) -> Result<u64, String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    Ok(documents.add_untitled())
}

/// Write `contents`, which the webview got from document `open_id`, to its
/// file, exactly as given. Refuses if the document has been closed, or is
/// untitled, or, writing nothing, if its path now leads to the file another
/// document last read or wrote (a link on the way has changed since).
/// Returns the number of bytes written. From then on, the
/// document's linked images are the ones `contents` links to ("Images" in
/// images.rs).
///
/// If the file has changed since it was opened or last saved, or is gone,
/// writes nothing and returns `"changed"` or `"deleted"`, for the webview
/// to ask the user. Called again with `overwrite`, it writes over what it
/// found then (making the file again if it was gone), but not over a newer
/// change, which it returns in the same way.
///
/// `edit`, if given, is the webview's number for the edit whose text
/// `contents` is (keep.rs): once it is written, the document's kept
/// unsaved text goes, unless it holds a newer edit's, and a keep no newer
/// than it that arrives later keeps nothing. Without it, the kept text goes
/// whatever it holds.
///
/// A save of a document that went with its page (page.rs), reaching Rust
/// after the page loaded since took the documents over, writes nothing to
/// the file, and keeps `contents` in a Recovered copy instead, if it is
/// newer than what the document had on disk (`Documents::keep_late`).
#[tauri::command]
pub async fn save_file(
    window: WebviewWindow,
    open_id: u64,
    contents: String,
    overwrite: bool,
    edit: Option<u64>,
    state: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<SaveReply, String> {
    let written = save_or_late(&window, &state, open_id, None, &contents, overwrite, edit);
    tell_troubles(&state, &notices);
    Ok(match written? {
        Ok(_) => SaveReply::Written(contents.len()),
        Err(conflict) => SaveReply::Conflict(conflict),
    })
}

/// Save As: show the native save dialog, filtered to `.md` and `.markdown`,
/// suggesting document `open_id`'s file name, or `Untitled.md`, in its
/// folder. Write `contents`, from that document, exactly as given, to the
/// picked file, which from then on is the document's: Save writes there,
/// its images resolve against its folder, the folder rule grants images in
/// that folder instead of the old one, and the title shows its name if it
/// is the active tab. The id stays the same.
///
/// Returns `[bytes written, path]`, `path` for display only, or `null` if
/// the user cancels, which writes and changes nothing. Refuses, before the
/// dialog and again after it, if the document has been closed. Refuses,
/// writing nothing, a file another document has open: Rust says so, and
/// the user can close that tab or pick another name. The dialog asks before
/// replacing an existing file, and the path is written as picked: no
/// extension is added, since the dialog hasn't asked about replacing that
/// other name.
///
/// `edit` is the webview's number for the edit whose text `contents` is,
/// as for `save_file`.
///
/// Async so it runs off the main thread, as `open_file` is.
///
/// As for `save_file`, a Save As of a document that went with its page
/// writes nothing, and keeps `contents` in a Recovered copy instead, with
/// no dialog if the page had gone before it was shown.
#[tauri::command]
pub async fn save_file_as(
    window: WebviewWindow,
    open_id: u64,
    contents: String,
    edit: Option<u64>,
    state: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<Option<(usize, String)>, String> {
    // Not held while the dialog is up: image requests and the title's
    // updates wait for the lock.
    let defaults = lock(&state)?.save_as_defaults(open_id);
    let (name, folder) = defaults.map_err(|e| {
        let late = saved_late(&state, open_id, &contents, edit, e);
        tell_troubles(&state, &notices);
        late
    })?;
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", &["md", "markdown"])
        .set_file_name(name);
    if let Some(folder) = folder {
        dialog = dialog.set_directory(folder);
    }
    let Some(picked) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    // Save As never conflicts: it writes over whatever is there.
    let written = save_or_late(&window, &state, open_id, Some(path), &contents, true, edit);
    tell_troubles(&state, &notices);
    let shown = written?.map_err(|_| "the file changed while it was being saved".to_string())?;
    Ok(Some((contents.len(), shown)))
}

/// `write_document`, for a Save or a Save As: for a document that went with
/// its page (page.rs), `contents` is kept in a Recovered copy instead, if it
/// is newer than what the document had on disk (`saved_late`), and nothing
/// is written to any file.
pub(crate) fn save_or_late(
    window: &impl TitleBar,
    state: &Mutex<Documents>,
    id: u64,
    target: Option<PathBuf>,
    contents: &str,
    overwrite: bool,
    edit: Option<u64>,
) -> Result<Written, String> {
    write_document(window, state, id, target, contents, overwrite, edit)
        .map_err(|e| saved_late(state, id, contents, edit, e))
}

/// `error`, which a save of document `id` refused with, as the webview is
/// told it: if the document went with its page (page.rs), `contents`, as of
/// edit `edit`, is kept, in a Recovered copy (`Documents::keep_late`), and
/// the reply says so.
fn saved_late(
    state: &Mutex<Documents>,
    id: u64,
    contents: &str,
    edit: Option<u64>,
    error: String,
) -> String {
    if error != CLOSED {
        return error;
    }
    let Ok(mut documents) = lock(state) else {
        return error;
    };
    match documents.keep_late(id, edit.unwrap_or(u64::MAX), contents.as_bytes()) {
        Err(e) if e == CLOSED => error,
        Err(e) => e,
        Ok(_) => format!("{GONE}: nothing was written to the file, and its text is kept"),
    }
}

/// The webview's word that document `open_id` has (`true`) or hasn't got
/// unsaved changes: changes its file, or for an untitled one the empty
/// document, doesn't have. Rust keeps it, and titles the window `• name`
/// while the active document's is `true`. Refuses, changing nothing, a
/// document that has been closed.
///
/// A report removes no kept unsaved text (keep.rs): with none again (an
/// undo back to the saved text), the document's copy stays. `discard`, if
/// given, says the user chose Don't Save for the document as the window
/// closes: it is the webview's number for the last edit in the text they
/// were asked about, and the copy goes unless it holds a later edit's.
#[tauri::command]
pub async fn set_modified(
    window: WebviewWindow,
    open_id: u64,
    modified: bool,
    discard: Option<u64>,
    state: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<(), String> {
    let reported = report_modified(&window, &state, open_id, modified, discard);
    tell_troubles(&state, &notices);
    reported
}

/// Close document `open_id`: Rust forgets its file, its checks, its flag
/// and its images, which the asset protocol stops serving, and it leaves
/// the tabs. If it was the active tab, the window is titled `AnotherMD`
/// until the webview gives its tabs again. Every command given `open_id`
/// from then on refuses, writing nothing. Refuses a document that isn't
/// open. Asks nothing: the webview asks about unsaved changes first.
///
/// `how` says what the webview knows of its text (`CloseAs`): `discard`
/// (the user chose Don't Save: its kept unsaved text goes with it),
/// `{ unchanged: text }` (it has nothing unsaved, and `text` is what its
/// tab holds: Rust reads its file, and closes it, removing its kept text,
/// only if the file holds that text byte for byte), or `leave` (no tab
/// shows it: it closes, and its kept text stays for the next start).
/// Returns whether it closed: `false` only for `unchanged`, when the file
/// doesn't hold the tab's text (it holds other bytes, has gone or can't
/// be read), or has gone at any look since the document was last loaded
/// or saved, or the document is untitled and its tab isn't empty, and
/// then nothing has changed.
#[tauri::command]
pub async fn close_document(
    window: WebviewWindow,
    open_id: u64,
    how: CloseAs,
    state: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<bool, String> {
    let closed = forget_document(&window, &state, open_id, how);
    tell_troubles(&state, &notices);
    closed
}

/// The webview's tabs: the documents `ids` show, in order, and the active
/// one, `active`, which must be one of them, or `null` with no tabs, and
/// `numbered`, each untitled tab whose name shows a number in the tab bar,
/// as `[id, number]`: `[7, 2]` for `Untitled 2`. The window is titled for
/// the active document, as `• name — AnotherMD`, or `AnotherMD` with none,
/// and the questions about unsaved changes name each document so too.
/// Refuses, changing nothing, an id that isn't open or is given twice, or
/// a number for a document that isn't one of the tabs.
///
/// Refuses, changing nothing, the tabs of a page that has gone (page.rs).
#[tauri::command]
pub async fn set_tabs(
    window: WebviewWindow,
    page: Page,
    ids: Vec<u64>,
    active: Option<u64>,
    numbered: Vec<(u64, u32)>,
    state: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<(), String> {
    let shown = lock(&state).and_then(|mut documents| {
        documents.for_page(page)?;
        show_tabs_in(&window, &mut documents, ids, active, &numbered)
    });
    // An open's trouble too: every open is followed by its tab.
    tell_troubles(&state, &notices);
    shown
}

/// The recovery copies saves have left behind (recovery.rs): when the app
/// stopped part-way through a save. Copies the same as their file are
/// removed without asking; the others are returned, oldest first, for the
/// webview to offer to restore (`resolve_recovery`). The webview asks once,
/// as it starts; `open_file` gives an opened file's own.
///
/// None once a page has taken the documents over (session.rs): a page
/// loaded again after that is no start, and the page before it was
/// offered them. A page that has gone gets none, and changes nothing
/// (page.rs).
#[tauri::command]
pub async fn recovery_offers(
    page: Page,
    state: State<'_, Mutex<Documents>>,
) -> Result<Vec<Offer>, String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    start_offers(&mut documents)
}

/// The recovery copies to offer as the app starts (`recovery_offers`):
/// none once the session has been restored.
pub(crate) fn start_offers(documents: &mut Documents) -> Result<Vec<Offer>, String> {
    if documents.session.restored() {
        return Ok(Vec::new());
    }
    documents
        .recovery
        .offers(None)
        .map_err(|e| format!("looking for recovery copies: {e}"))
}

/// The user's answer to recovery offer `offer`: `restore` puts the copy's
/// bytes back into the file it was taken of, then opens the file
/// (`open_path`), returning it as `open_file` does; otherwise the copy is
/// removed, and this returns `null`. If a document has that file open,
/// nothing is restored: this returns `{ kind: "alreadyOpen", id }`, and
/// the copy stays on offer until that document has closed.
///
/// A page that has gone (page.rs) restores and removes nothing: the copy
/// stays on offer.
#[tauri::command]
pub async fn resolve_recovery(
    page: Page,
    offer: u64,
    restore: bool,
    state: State<'_, Mutex<Documents>>,
) -> Result<Option<Opened>, String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    answer_offer(&mut documents, offer, restore)
}

/// The user's answer to recovery offer `offer` (`Recovery::resolve`): if
/// the copy was restored, open its file (`open_path`) and return it. A
/// copy of a file a document has open isn't restored.
pub(crate) fn answer_offer(
    documents: &mut Documents,
    offer: u64,
    restore: bool,
) -> Result<Option<Opened>, String> {
    let open = &documents.open;
    let resolved = documents
        .recovery
        .resolve(offer, restore, |file| holding(open, file, None))?;
    match resolved {
        Resolved::Removed => Ok(None),
        Resolved::Restored(file) => open_path(documents, file).map(Some),
        Resolved::Open(id) => documents.already_open(id).map(Some),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    /// An app whose recovery copies go to a folder of their own, removed
    /// with the returned `TempDir`.
    fn with_recovery(name: &str) -> (TempDir, Documents) {
        let dir = TempDir::new(&format!("{name}-recovery"));
        let open = Documents::new(Recovery::at(Some(dir.0.clone())));
        (dir, open)
    }

    #[test]
    fn nothing_open_saves_nowhere() {
        let open = Documents::default();
        assert_eq!(open.file_of(0), Err(CLOSED.to_string()));
        assert_eq!(open.file_of(1), Err(CLOSED.to_string()));
    }

    #[test]
    fn save_goes_only_to_the_file_its_contents_came_from() {
        let mut open = Documents::default();
        let a = open.replace(PathBuf::from("A.md"), "");
        assert_eq!(open.file_of(a), Ok(Path::new("A.md")));

        let b = open.replace(PathBuf::from("B.md"), "");
        // A has closed: contents meant for it that arrive late find no
        // document.
        assert!(open.file_of(a).is_err());
        assert_eq!(open.file_of(b), Ok(Path::new("B.md")));
    }

    #[test]
    fn a_file_closed_and_opened_again_is_a_new_document() {
        let mut open = Documents::default();
        let first = open.replace(PathBuf::from("A.md"), "");
        let second = open.replace(PathBuf::from("A.md"), "");
        assert!(second > first);
        assert!(open.file_of(first).is_err());
        assert_eq!(open.file_of(second), Ok(Path::new("A.md")));
    }

    #[test]
    fn only_granted_images_are_served_and_closing_a_document_drops_them() {
        let dir = TempDir::new("scope");
        let a = dir.file("a/notes.md");
        let b = dir.file("b/notes.md");
        let a_image = dir.file("a/pic.png");
        let other = dir.file("a/other.png");
        let b_image = dir.file("b/pic.png");
        // Each document links to its own pic.png, and to notes.md.
        let doc = "![](pic.png) ![](notes.md)\n";
        let mut open = Documents::default();
        assert!(open.grant_image(0, "pic.png").is_err());

        let first = open.replace(a.clone(), doc);
        assert_eq!(open.grant_image(first, "pic.png"), Ok(a_image.clone()));
        assert!(open.may_serve(&a_image));
        // Another image in the same folder: not unless asked for.
        assert!(!open.may_serve(&other));
        assert!(!open.may_serve(&dir.0.join("a")));
        // A refused reference grants nothing.
        assert!(open.grant_image(first, "notes.md").is_err());
        assert!(!open.may_serve(&a));

        // Another file in its place: the first one's images stop being
        // served, and its editor can't ask for more.
        let second = open.replace(b, doc);
        assert!(!open.may_serve(&a_image));
        assert!(open.grant_image(first, "pic.png").is_err());
        assert_eq!(open.grant_image(second, "pic.png"), Ok(b_image.clone()));
        assert!(open.may_serve(&b_image));
        assert!(!open.may_serve(&a_image));

        // Reopening the first file grants its images again.
        let third = open.replace(a, doc);
        assert!(!open.may_serve(&b_image));
        assert_eq!(open.grant_image(third, "pic.png"), Ok(a_image.clone()));
        assert!(open.may_serve(&a_image));
    }

    #[test]
    fn a_save_changes_which_images_are_linked() {
        // Outside the document's folder, so only the linked rule grants
        // them (images.rs, "Images").
        let dir = TempDir::new("save");
        let doc = dir.file("docs/notes.md");
        let a = dir.file("a.png");
        let b = dir.file("b.png");
        let mut open = Documents::default();
        let id = open.replace(doc, "![a](../a.png)\n");
        assert_eq!(open.grant_image(id, "../a.png"), Ok(a.clone()));
        // Typed since the open: not linked until it is saved.
        assert!(open.grant_image(id, "../b.png").is_err());

        // Saved with b in place of a: b can be resolved, and a stops loading.
        open.saved(id, linked_images("![b](../b.png)\n"));
        assert!(!open.may_serve(&a));
        assert!(open.grant_image(id, "../a.png").is_err());
        assert_eq!(open.grant_image(id, "../b.png"), Ok(b.clone()));
        assert!(open.may_serve(&b));

        // a put back and saved: linked again, but not served until it is
        // resolved again, which the app asks for after every save
        // (src/document.ts).
        open.saved(id, linked_images("![a](../a.png) ![b](../b.png)\n"));
        assert!(!open.may_serve(&a));
        assert_eq!(open.grant_image(id, "../a.png"), Ok(a.clone()));
        assert!(open.may_serve(&a));
        open.saved(id, linked_images("![b](../b.png)\n"));
        assert!(!open.may_serve(&a));

        // The same file by two sources: served while either is linked.
        open.saved(id, linked_images("![b](../b.png) ![b again](./../b.png)\n"));
        assert_eq!(open.grant_image(id, "./../b.png"), Ok(b.clone()));
        open.saved(id, linked_images("![b again](./../b.png)\n"));
        assert!(open.may_serve(&b));
        open.saved(id, linked_images("No images now.\n"));
        assert!(!open.may_serve(&b));
        assert!(open.grant_image(id, "./../b.png").is_err());
    }

    /// A window that records each title it is given.
    #[derive(Default)]
    struct Titles(std::cell::RefCell<Vec<String>>);

    impl TitleBar for Titles {
        fn show_title(&self, title: &str) {
            self.0.borrow_mut().push(title.to_owned());
        }
    }

    impl Titles {
        fn last(&self) -> Option<String> {
            self.0.borrow().last().cloned()
        }

        fn count(&self) -> usize {
            self.0.borrow().len()
        }
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    /// Another path to `name` in `folder`, by way of its folder `sub` and
    /// `..`. Without the `\\?\` a canonical path has on Windows, which
    /// would take `..` as a name.
    fn roundabout(folder: &Path, name: &str) -> PathBuf {
        let folder = folder.display().to_string();
        let folder = folder.strip_prefix(r"\\?\").unwrap_or(&folder);
        PathBuf::from(format!(
            "{folder}{sep}sub{sep}..{sep}{name}",
            sep = std::path::MAIN_SEPARATOR
        ))
    }

    #[test]
    fn new_alongside_a_file_has_no_file_and_a_closed_documents_save_is_refused() {
        let dir = TempDir::new("new");
        let a = dir.file("notes.md");
        dir.file("pic.png");
        let mut open = Documents::default();
        let first = open.replace(a.clone(), "![](pic.png)\n");
        assert!(open.grant_image(first, "pic.png").is_ok());
        open.set_modified(first, true).unwrap();

        // New adds a document, and leaves the first as it was.
        let new = open.add_untitled();
        assert_ne!(new, first);
        assert_eq!(open.file_of(first), Ok(a.as_path()));
        assert!(open.may_serve(&dir.0.join("pic.png")));
        // The untitled document has no file to save to, links to no
        // images, and gets none from the folder rule.
        assert_eq!(
            open.write(new, None, "typed\n", HashSet::new(), false),
            Err(NO_FILE.to_string())
        );
        assert_eq!(open.grant_image(new, "pic.png"), Err(NO_FILE.to_string()));
        open.set_tabs(vec![first, new], Some(new), &[]).unwrap();
        assert_eq!(open.title(), "Untitled — AnotherMD");

        // The first closed: its contents arriving after are refused, and
        // its file is left as it was, its images no longer served.
        open.close(first, true).unwrap();
        let refused = open.write(first, None, "late\n", HashSet::new(), false);
        assert_eq!(refused, Err(CLOSED.to_string()));
        assert_eq!(read(&a), "x");
        assert!(open.set_modified(first, true).is_err());
        assert!(open.grant_image(first, "pic.png").is_err());
        assert!(!open.may_serve(&dir.0.join("pic.png")));
        assert_eq!(open.title(), "Untitled — AnotherMD");
        // And a Save As from it, too.
        let elsewhere = dir.0.join("elsewhere.md");
        assert!(
            open.write(
                first,
                Some(elsewhere.clone()),
                "late\n",
                HashSet::new(),
                true
            )
            .is_err()
        );
        assert!(!elsewhere.exists());
    }

    #[test]
    fn after_save_as_save_writes_to_the_new_file_under_the_same_id() {
        let dir = TempDir::new("save-as");
        let a = dir.file("a.md");
        let b = dir.0.join("b.md");
        let (_recovery, mut open) = with_recovery("save-as");
        let id = open.replace(a.clone(), "x");

        let shown = open.write(id, Some(b.clone()), "first\r\n", HashSet::new(), false);
        assert_eq!(shown, Ok(Ok(b.display().to_string())));
        assert_eq!(read(&b), "first\r\n");
        assert_eq!(open.file_of(id), Ok(b.as_path()));
        assert_eq!(open.title(), "b.md — AnotherMD");

        assert_eq!(
            open.write(id, None, "second\n", HashSet::new(), false),
            Ok(Ok(b.display().to_string()))
        );
        assert_eq!(read(&b), "second\n");
        assert_eq!(read(&a), "x");
        // a is no longer any document's: it can be opened again.
        assert_eq!(open.holding(&a, None), None);
        assert_eq!(open.holding(&b, None), Some(id));
    }

    #[test]
    fn save_as_gives_an_untitled_document_its_file() {
        let dir = TempDir::new("untitled-save-as");
        let c = dir.0.join("c.markdown");
        let (_recovery, mut open) = with_recovery("untitled-save-as");
        let id = open.untitled();
        assert_eq!(
            open.save_as_defaults(id),
            Ok(("Untitled.md".to_string(), None))
        );

        assert!(
            open.write(id, Some(c.clone()), "new\n", HashSet::new(), false)
                .is_ok_and(|written| written.is_ok())
        );
        assert_eq!(read(&c), "new\n");
        assert_eq!(open.title(), "c.markdown — AnotherMD");
        assert_eq!(
            open.save_as_defaults(id),
            Ok(("c.markdown".to_string(), Some(dir.0.clone())))
        );
        assert!(
            open.write(id, None, "newer\n", HashSet::new(), false)
                .is_ok_and(|written| written.is_ok())
        );
        assert_eq!(read(&c), "newer\n");
        assert_eq!(open.save_as_defaults(id + 1), Err(CLOSED.to_string()));
    }

    /// A file whose name is as long as most file systems allow, less a
    /// little (240 bytes of 255): Save and Save As write it. A writer that
    /// put a file of a longer name beside it, as the old one did, couldn't
    /// (`File name too long`). Nothing is left beside it, and the recovery
    /// copies, in a folder of their own, go once each write is done.
    #[test]
    fn save_and_save_as_write_a_file_with_a_long_name() {
        use crate::testing::listing;
        let dir = TempDir::new("long-name");
        let name = format!("{}.md", "n".repeat(237));
        assert_eq!(name.len(), 240);
        let long = dir.file(&name);
        std::fs::write(&long, "OLD TEXT\n").unwrap();
        let (recovery, mut open) = with_recovery("long-name");

        // Save, over the text it opened with.
        let id = open.replace(long.clone(), "OLD TEXT\n");
        assert_eq!(
            open.write(id, None, "NEW TEXT\n", HashSet::new(), false),
            Ok(Ok(long.display().to_string()))
        );
        assert_eq!(read(&long), "NEW TEXT\n");

        // Save As from another file onto it, which the dialog asked to
        // replace, once it has no tab of its own.
        let other = dir.file("other.md");
        std::fs::write(&other, "other\n").unwrap();
        let from = open.replace(other.clone(), "other\n");
        assert_eq!(open.holding(&long, None), None);
        assert_eq!(
            open.write(
                from,
                Some(long.clone()),
                "SAVED AS\n",
                HashSet::new(),
                false
            ),
            Ok(Ok(long.display().to_string()))
        );
        assert_eq!(read(&long), "SAVED AS\n");
        assert_eq!(open.file_of(from), Ok(long.as_path()));

        // Save As from an untitled document to a new file of that length,
        // then Save there.
        let fresh = dir.0.join(format!("{}.md", "m".repeat(237)));
        let untitled = open.untitled();
        assert!(
            open.write(
                untitled,
                Some(fresh.clone()),
                "new\n",
                HashSet::new(),
                false
            )
            .is_ok_and(|written| written.is_ok())
        );
        assert_eq!(read(&fresh), "new\n");
        assert!(
            open.write(untitled, None, "newer\n", HashSet::new(), false)
                .is_ok_and(|written| written.is_ok())
        );
        assert_eq!(read(&fresh), "newer\n");

        let mut expected = vec![name, fresh.file_name().unwrap().to_string_lossy().into()];
        expected.push("other.md".into());
        expected.sort();
        assert_eq!(listing(&dir.0), expected);
        assert_eq!(listing(&recovery.0), Vec::<String>::new());
    }

    #[test]
    fn a_failed_save_as_changes_nothing() {
        let dir = TempDir::new("failed-save-as");
        let a = dir.file("a.md");
        dir.file("pic.png");
        let mut open = Documents::default();
        let id = open.replace(a.clone(), "![](pic.png)\n");
        let pic = open.grant_image(id, "pic.png").unwrap();
        open.set_modified(id, true).unwrap();

        let nowhere = dir.0.join("missing-folder/b.md");
        let failed = open.write(id, Some(nowhere.clone()), "text\n", HashSet::new(), false);
        assert!(
            failed
                .unwrap_err()
                .starts_with(&nowhere.display().to_string())
        );
        assert_eq!(open.file_of(id), Ok(a.as_path()));
        assert!(open.may_serve(&pic));
        assert_eq!(open.grant_image(id, "pic.png"), Ok(pic));
        assert_eq!(open.title(), "• a.md — AnotherMD");
    }

    /// Set, to a folder, in the process `a_write_cut_off_part_way_*` starts.
    #[cfg(unix)]
    const CUT_OFF: &str = "ANOTHERMD_TEST_CUT_OFF";

    /// S12, a full disk, for real: the test runs itself again in a process
    /// that may write files of at most 1 KiB (`ulimit -f 2`, in /bin/sh's
    /// 512-byte or 1,024-byte blocks), with SIGXFSZ ignored, so a longer
    /// write gets "File too large" once it reaches the limit, as a full
    /// disk would stop it. Save As over a short file and to a new one, and
    /// Save, each fail with a clear error after the recovery copy was kept.
    /// Every file keeps its text, the copies are cleaned up, nothing else
    /// is left in the folder, and the document is still the first file's,
    /// unsaved. (A write stopped inside the old text is in_place.rs's
    /// `a_write_cut_off_part_way_puts_the_old_text_back`: its recovery copy
    /// couldn't be written under the same limit.)
    #[cfg(unix)]
    #[test]
    fn a_write_cut_off_part_way_leaves_the_file_as_it_was() {
        use crate::testing::listing;
        if let Some(dir) = std::env::var_os(CUT_OFF) {
            // In the limited process.
            let dir = PathBuf::from(dir);
            let a = dir.join("docs/a.md");
            let mut open = Documents::new(Recovery::at(Some(dir.join("recovery"))));
            let id = open.replace(a.clone(), "A, as the user left it\n");
            open.set_modified(id, true).unwrap();
            let long = "new text\n".repeat(8 * 1024);
            let targets = [
                (Some(dir.join("docs/b.md")), "the file was left as it was"),
                // Made, then removed again.
                (Some(dir.join("docs/new.md")), "nothing was written"),
                (None, "the file was left as it was"),
            ];
            for (target, said) in targets {
                let error = open
                    .write(id, target, &long, HashSet::new(), false)
                    .unwrap_err();
                assert!(error.contains("File too large"), "{error}");
                assert!(error.contains(said), "{error}");
                assert!(!error.contains("damaged"), "{error}");
                assert_eq!(open.file_of(id), Ok(a.as_path()));
                assert_eq!(open.title(), "• a.md — AnotherMD");
            }
            return;
        }
        let dir = TempDir::new("cut-off");
        let docs = dir.0.join("docs");
        std::fs::create_dir(&docs).unwrap();
        let a = docs.join("a.md");
        let b = docs.join("b.md");
        std::fs::write(&a, "A, as the user left it\n").unwrap();
        std::fs::write(&b, "ORIGINAL USER FILE\n").unwrap();
        let test = module_path!().split_once("::").unwrap().1;
        let output = crate::testing::rerun(
            &format!("{test}::a_write_cut_off_part_way_leaves_the_file_as_it_was"),
            "trap '' XFSZ && ulimit -f 2",
            &[(CUT_OFF, dir.0.as_os_str())],
        );
        let printed = crate::testing::printed(&output);
        assert!(output.status.success(), "{printed}");
        // It ran the test, rather than finding nothing to run.
        assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
        assert_eq!(read(&a), "A, as the user left it\n");
        assert_eq!(read(&b), "ORIGINAL USER FILE\n");
        assert_eq!(listing(&docs), ["a.md", "b.md"]);
        // The copies of a and b were kept, then removed.
        assert!(dir.0.join("recovery").is_dir());
        assert!(listing(&dir.0.join("recovery")).is_empty());
    }

    #[test]
    fn after_save_as_to_another_folder_images_resolve_against_it() {
        let dir = TempDir::new("save-as-images");
        let a = dir.file("a/notes.md");
        let a_pic = dir.file("a/pic.png");
        let b_pic = dir.file("b/pic.png");
        let b_new = dir.file("b/new.png");
        let c_only = dir.file("c/other.png");
        let (_recovery, mut open) = with_recovery("save-as-images");
        let id = open.replace(a, "![](pic.png)\n");
        assert_eq!(open.grant_image(id, "pic.png"), Ok(a_pic.clone()));
        assert!(open.may_serve(&a_pic));

        // Save As into b/, with an image typed since the open.
        let contents = "![](pic.png) ![](new.png)\n";
        open.write(
            id,
            Some(dir.0.join("b/notes.md")),
            contents,
            linked_images(contents),
            false,
        )
        .unwrap()
        .unwrap();
        // Nothing resolved against a/ is served any more.
        assert!(!open.may_serve(&a_pic));
        // The same sources now name b/'s files, and the typed one is linked.
        assert_eq!(open.grant_image(id, "pic.png"), Ok(b_pic.clone()));
        assert_eq!(open.grant_image(id, "new.png"), Ok(b_new.clone()));
        assert!(open.may_serve(&b_pic) && open.may_serve(&b_new));
        assert!(!open.may_serve(&a_pic));

        // Save As into c/, which has neither: nothing is served, and the
        // sources don't resolve.
        open.write(
            id,
            Some(dir.0.join("c/notes.md")),
            contents,
            linked_images(contents),
            false,
        )
        .unwrap()
        .unwrap();
        assert!(!open.may_serve(&b_pic) && !open.may_serve(&b_new));
        assert!(open.grant_image(id, "pic.png").is_err());
        assert!(!open.may_serve(&c_only));

        // Save As over the same file is a save: what is still linked stays.
        open.write(
            id,
            Some(dir.0.join("b/notes.md")),
            contents,
            linked_images(contents),
            false,
        )
        .unwrap()
        .unwrap();
        assert_eq!(open.grant_image(id, "pic.png"), Ok(b_pic.clone()));
        let only_pic = "![](pic.png)\n";
        open.write(
            id,
            Some(dir.0.join("b/notes.md")),
            only_pic,
            linked_images(only_pic),
            false,
        )
        .unwrap()
        .unwrap();
        assert!(open.may_serve(&b_pic));
        // new.png, no longer linked, stops being served, until it is asked
        // for again: then the folder rule grants it, as it is beside the
        // document.
        assert!(!open.may_serve(&b_new));
        assert_eq!(open.grant_image(id, "new.png"), Ok(b_new));
    }

    #[test]
    fn the_title_shows_the_file_and_unsaved_changes() {
        let mut open = Documents::default();
        assert_eq!(open.title(), "AnotherMD");
        assert!(open.set_modified(0, true).is_err());
        assert_eq!(open.title(), "AnotherMD");

        let a = open.replace(PathBuf::from("/docs/notes.md"), "");
        assert_eq!(open.title(), "notes.md — AnotherMD");
        open.set_modified(a, true).unwrap();
        assert_eq!(open.title(), "• notes.md — AnotherMD");
        open.set_modified(a, false).unwrap();
        assert_eq!(open.title(), "notes.md — AnotherMD");
        open.set_modified(a, true).unwrap();

        // A save leaves the flag to the webview, which may have been edited
        // during the write.
        let dir = TempDir::new("title");
        let file = dir.file("t.md");
        let recovery = TempDir::new("title-recovery");
        open.recovery = Recovery::at(Some(recovery.0.clone()));
        let b = open.replace(file, "x");
        open.set_modified(b, true).unwrap();
        open.write(b, None, "y", HashSet::new(), false)
            .unwrap()
            .unwrap();
        assert_eq!(open.title(), "• t.md — AnotherMD");

        // Each document starts unmodified, and a closed one's word is
        // refused.
        let c = open.replace(PathBuf::from("/docs/other.md"), "");
        assert_eq!(open.title(), "other.md — AnotherMD");
        assert!(open.set_modified(b, true).is_err());
        assert_eq!(open.title(), "other.md — AnotherMD");
        open.set_modified(c, true).unwrap();
        open.untitled();
        assert_eq!(open.title(), "Untitled — AnotherMD");
        assert!(open.set_modified(c, true).is_err());
    }

    #[test]
    fn every_change_to_the_active_document_titles_the_window_and_a_refusal_doesnt() {
        let dir = TempDir::new("titles");
        let a = dir.file("a.md");
        std::fs::write(&a, "# A\r\n").unwrap();
        let state = Mutex::new(Documents::default());
        let window = Titles::default();

        let open = |path: PathBuf| open_path(&mut state.lock().unwrap(), path);
        let Opened::Opened {
            id,
            path,
            contents,
            recovery,
        } = open(a.clone()).unwrap()
        else {
            panic!("a new document");
        };
        assert_eq!(
            (path, contents),
            (a.display().to_string(), "# A\r\n".into())
        );
        assert!(recovery.is_empty());
        // Opening adds a document; the webview's tabs make it active.
        assert_eq!(window.count(), 0);
        show_tabs(&window, &state, vec![id], Some(id), &[]).unwrap();
        assert_eq!(window.last().unwrap(), "a.md — AnotherMD");
        report_modified(&window, &state, id, true, None).unwrap();
        assert_eq!(window.last().unwrap(), "• a.md — AnotherMD");

        let b = dir.0.join("b.md");
        let shown = write_document(&window, &state, id, Some(b.clone()), "# B\n", false, None);
        assert_eq!(shown, Ok(Ok(b.display().to_string())));
        assert_eq!(window.last().unwrap(), "• b.md — AnotherMD");
        report_modified(&window, &state, id, false, None).unwrap();
        assert_eq!(window.last().unwrap(), "b.md — AnotherMD");

        let new = new_document(&state).unwrap();
        show_tabs(&window, &state, vec![id, new], Some(new), &[]).unwrap();
        assert_eq!(window.last().unwrap(), "Untitled — AnotherMD");
        forget_document(&window, &state, id, CloseAs::Discard).unwrap();
        assert_eq!(window.last().unwrap(), "Untitled — AnotherMD");
        let titles = window.count();
        // Refused: a closed document's report, save or close, a save with
        // no file, tabs with a closed document, and an open that fails.
        // None of them retitles the window.
        assert!(report_modified(&window, &state, id, true, None).is_err());
        assert!(write_document(&window, &state, id, None, "late", false, None).is_err());
        assert!(write_document(&window, &state, new, None, "typed", false, None).is_err());
        assert!(forget_document(&window, &state, id, CloseAs::Discard).is_err());
        assert!(show_tabs(&window, &state, vec![id], Some(id), &[]).is_err());
        assert!(open(dir.0.join("missing.md")).is_err());
        std::fs::write(dir.0.join("binary.md"), [0xff, 0xfe]).unwrap();
        assert!(open(dir.0.join("binary.md")).is_err());
        assert_eq!(window.count(), titles);
        assert_eq!(read(&b), "# B\n");
        // And the untitled document is still open, and active.
        assert!(report_modified(&window, &state, new, true, None).is_ok());
        assert_eq!(window.last().unwrap(), "• Untitled — AnotherMD");
        // Closing the active document leaves no title but the app's,
        // until the webview gives its tabs again.
        forget_document(&window, &state, new, CloseAs::Discard).unwrap();
        assert_eq!(window.last().unwrap(), "AnotherMD");
    }

    // Many documents at once, one to a tab.

    /// `open_path`, for a file no document has open: the new document's
    /// id and contents.
    fn open_new(open: &mut Documents, path: &Path) -> (u64, String) {
        match open_path(open, path.to_owned()).unwrap() {
            Opened::Opened { id, contents, .. } => (id, contents),
            Opened::AlreadyOpen { id, .. } => panic!("open already, as {id}"),
            Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
        }
    }

    #[test]
    fn two_documents_each_save_only_to_their_own_file_with_their_own_check() {
        let dir = TempDir::new("two-documents");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        std::fs::write(&a, "A as opened\n").unwrap();
        std::fs::write(&b, "B as opened\n").unwrap();
        let (_recovery, mut open) = with_recovery("two-documents");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &b);
        assert_ne!(first, second);
        open.set_tabs(vec![first, second], Some(second), &[])
            .unwrap();

        // Each save writes its own text to its own file, and nothing else.
        assert_eq!(
            open.write(first, None, "A saved\n", HashSet::new(), false),
            Ok(Ok(a.display().to_string()))
        );
        assert_eq!(
            open.write(second, None, "B saved\n", HashSet::new(), false),
            Ok(Ok(b.display().to_string()))
        );
        assert_eq!(
            (read(&a), read(&b)),
            ("A saved\n".into(), "B saved\n".into())
        );

        // A's file changes on disk: A's save asks, and writes nothing; B's
        // doesn't ask, and writes.
        std::fs::write(&a, "A changed elsewhere\n").unwrap();
        assert_eq!(
            open.write(first, None, "A again\n", HashSet::new(), false),
            Ok(Err(Conflict::Changed))
        );
        assert_eq!(
            open.write(second, None, "B again\n", HashSet::new(), false),
            Ok(Ok(b.display().to_string()))
        );
        assert_eq!(read(&a), "A changed elsewhere\n");
        assert_eq!(read(&b), "B again\n");
        // Agreeing writes over what A's save found, and still only A.
        assert_eq!(
            open.write(first, None, "A again\n", HashSet::new(), true),
            Ok(Ok(a.display().to_string()))
        );
        assert_eq!(
            (read(&a), read(&b)),
            ("A again\n".into(), "B again\n".into())
        );

        // B's file gone: B's save says so, and A's is unaffected.
        std::fs::remove_file(&b).unwrap();
        assert_eq!(
            open.write(second, None, "B once more\n", HashSet::new(), false),
            Ok(Err(Conflict::Deleted))
        );
        assert!(!b.exists());
        assert!(
            open.write(first, None, "A once more\n", HashSet::new(), false)
                .unwrap()
                .is_ok()
        );
        assert_eq!(read(&a), "A once more\n");

        // Each keeps its own flag; the title is the active one's.
        open.set_modified(first, true).unwrap();
        assert_eq!(open.title(), "b.md — AnotherMD");
        open.set_tabs(vec![first, second], Some(first), &[])
            .unwrap();
        assert_eq!(open.title(), "• a.md — AnotherMD");
    }

    #[test]
    fn opening_a_file_already_open_gives_its_id_and_reads_nothing() {
        let dir = TempDir::new("already-open");
        let a = dir.0.join("a.md");
        std::fs::write(&a, "A as opened\n").unwrap();
        let config = TempDir::new("already-open-config");
        let (_recovery, mut open) = with_recovery("already-open");
        open.recent = Recent::load(Some(config.0.clone()));
        let (id, contents) = open_new(&mut open, &a);
        assert_eq!(contents, "A as opened\n");
        open.set_modified(id, true).unwrap();
        let other = dir.0.join("other.md");
        std::fs::write(&other, "other\n").unwrap();
        open_new(&mut open, &other);

        // The file now holds what can't be read as UTF-8: a read would
        // fail. And it is no longer what A was opened with: A's check
        // would see that.
        std::fs::write(&a, [0xff, 0xfe, b'#']).unwrap();
        let again = open_path(&mut open, a.clone()).unwrap();
        assert_eq!(
            again,
            Opened::AlreadyOpen {
                id,
                path: a.display().to_string()
            }
        );
        // The user opened it, so it is the most recent file.
        assert_eq!(open.recent.paths(), [&a, &other]);
        // By another path to the same file too: `..`, and on Unix a
        // symlink. The reply gives the document's own path.
        std::fs::create_dir(dir.0.join("sub")).unwrap();
        let around = roundabout(&dir.0, "a.md");
        assert_eq!(open_path(&mut open, around).unwrap(), again);
        #[cfg(unix)]
        {
            let link = dir.0.join("link.md");
            std::os::unix::fs::symlink(&a, &link).unwrap();
            assert_eq!(open_path(&mut open, link).unwrap(), again);
        }

        // No new document, and the old one is as it was: its flag, and
        // its check, which still finds the file changed.
        assert_eq!(open.open.len(), 2);
        assert_eq!(open.last, 2);
        open.set_tabs(vec![id], Some(id), &[]).unwrap();
        assert_eq!(open.title(), "• a.md — AnotherMD");
        assert_eq!(
            open.write(id, None, "mine\n", HashSet::new(), false),
            Ok(Err(Conflict::Changed))
        );

        // Once its document has closed, the file opens anew, as it is now.
        open.close(id, true).unwrap();
        std::fs::write(&a, "A now\n").unwrap();
        let (reopened, contents) = open_new(&mut open, &a);
        assert!(reopened > 2);
        assert_eq!(contents, "A now\n");
    }

    #[test]
    fn save_as_onto_another_documents_file_writes_nothing() {
        let dir = TempDir::new("save-as-open");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        std::fs::write(&a, "A\n").unwrap();
        std::fs::write(&b, "B\n").unwrap();
        let (_recovery, mut open) = with_recovery("save-as-open");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &b);
        let untitled = open.add_untitled();

        for (id, target) in [
            (first, b.clone()),
            (untitled, b.clone()),
            (second, a.clone()),
        ] {
            let refused = open
                .write(id, Some(target.clone()), "over\n", HashSet::new(), true)
                .unwrap_err();
            assert!(refused.contains("open in another tab"), "{refused}");
            assert!(refused.contains("nothing was written"), "{refused}");
        }
        // By another path to the same file, too.
        std::fs::create_dir(dir.0.join("sub")).unwrap();
        let around = roundabout(&dir.0, "b.md");
        assert!(
            open.write(first, Some(around), "over\n", HashSet::new(), true)
                .is_err()
        );
        assert_eq!((read(&a), read(&b)), ("A\n".into(), "B\n".into()));
        assert_eq!(open.file_of(first), Ok(a.as_path()));
        assert_eq!(open.file_of(untitled), Err(NO_FILE.to_string()));

        // Onto its own file, it is a save; once B has closed, B's file is
        // free.
        assert!(
            open.write(first, Some(a.clone()), "A as\n", HashSet::new(), true)
                .unwrap()
                .is_ok()
        );
        open.close(second, true).unwrap();
        assert!(
            open.write(
                untitled,
                Some(b.clone()),
                "was untitled\n",
                HashSet::new(),
                true
            )
            .unwrap()
            .is_ok()
        );
        assert_eq!(
            (read(&a), read(&b)),
            ("A as\n".into(), "was untitled\n".into())
        );
        assert_eq!(open.holding(&b, None), Some(untitled));
    }

    /// A hard link to a document's file is that file by another name,
    /// which its canonical path doesn't show: opening it gives
    /// the document's id, and Save As onto it from another document writes
    /// nothing. From the document itself, it is a Save As to its own file.
    /// A name given a file of its own since is no longer the document's.
    #[test]
    fn a_hard_link_to_another_documents_file_is_that_file() {
        let dir = TempDir::new("hard-link");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        std::fs::write(&a, "A\n").unwrap();
        std::fs::write(&b, "B\n").unwrap();
        let a_link = dir.0.join("a-link.md");
        let b_link = dir.0.join("b-link.md");
        std::fs::hard_link(&a, &a_link).unwrap();
        std::fs::hard_link(&b, &b_link).unwrap();
        let (_recovery, mut open) = with_recovery("hard-link");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &b);
        let untitled = open.add_untitled();
        assert_eq!(open.holding(&a_link, None), Some(first));
        assert_eq!(open.holding(&b_link, None), Some(second));
        assert_eq!(open.holding(&a_link, Some(first)), None);

        // The file now holds what can't be read as UTF-8: a read would
        // fail.
        std::fs::write(&a, [0xff, 0xfe, b'#']).unwrap();
        assert_eq!(
            open_path(&mut open, a_link.clone()).unwrap(),
            Opened::AlreadyOpen {
                id: first,
                path: a.display().to_string()
            }
        );
        assert_eq!(open.open.len(), 3);
        std::fs::write(&a, "A\n").unwrap();

        for (id, target) in [(first, &b_link), (untitled, &b_link), (second, &a_link)] {
            let refused = open
                .write(id, Some(target.clone()), "over\n", HashSet::new(), true)
                .unwrap_err();
            assert!(refused.contains("open in another tab"), "{refused}");
            assert!(refused.contains("nothing was written"), "{refused}");
        }
        assert_eq!((read(&a), read(&b)), ("A\n".into(), "B\n".into()));
        assert_eq!(open.file_of(first), Ok(a.as_path()));
        assert_eq!(open.file_of(second), Ok(b.as_path()));
        assert_eq!(open.file_of(untitled), Err(NO_FILE.to_string()));

        // Onto its own file by the other name: the file has the text, by
        // both names, and is still the document's by both.
        assert!(
            open.write(first, Some(a_link.clone()), "A as\n", HashSet::new(), true)
                .unwrap()
                .is_ok()
        );
        assert_eq!(read(&a), "A as\n");
        assert_eq!(open.file_of(first), Ok(a_link.as_path()));
        assert_eq!(open.holding(&a, None), Some(first));
        assert!(save(&mut open, first, "A saved\n", false).unwrap().is_ok());
        assert_eq!(read(&a), "A saved\n");

        // Another program gives B's other name a file of its own: that
        // file is no document's, and B's is as it was.
        std::fs::remove_file(&b_link).unwrap();
        std::fs::write(&b_link, "on its own\n").unwrap();
        assert_eq!(open.holding(&b_link, None), None);
        assert!(
            open.write(
                untitled,
                Some(b_link.clone()),
                "was untitled\n",
                HashSet::new(),
                true
            )
            .unwrap()
            .is_ok()
        );
        assert_eq!(
            (read(&b), read(&b_link)),
            ("B\n".into(), "was untitled\n".into())
        );
        assert!(save(&mut open, second, "B saved\n", false).unwrap().is_ok());
        assert_eq!(read(&b), "B saved\n");
    }

    /// A save from document `id`, as the webview asks for it: Save, or,
    /// with `overwrite`, once the user has agreed to write over a change.
    fn save(open: &mut Documents, id: u64, text: &str, overwrite: bool) -> Result<Written, String> {
        open.write(id, None, text, HashSet::new(), overwrite)
    }

    #[cfg(unix)]
    #[test]
    fn a_save_through_a_link_changed_to_another_documents_file_writes_nothing() {
        // A is open through a link, B by its own path. Both files hold the
        // same bytes, so A's check can't tell them apart.
        let dir = TempDir::new("link-moved");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let link = dir.0.join("link.md");
        std::fs::write(&a, "Same\n").unwrap();
        std::fs::write(&b, "Same\n").unwrap();
        std::os::unix::fs::symlink(&a, &link).unwrap();
        let (_recovery, mut open) = with_recovery("link-moved");
        let (first, _) = open_new(&mut open, &link);
        let (second, _) = open_new(&mut open, &b);

        // Then something else points the link at B's file.
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&b, &link).unwrap();

        for overwrite in [false, true] {
            let refused = save(&mut open, first, "A edited\n", overwrite).unwrap_err();
            assert!(refused.contains("file of another tab"), "{refused}");
            assert!(refused.contains("nothing was written"), "{refused}");
        }
        assert_eq!((read(&a), read(&b)), ("Same\n".into(), "Same\n".into()));
        // B still saves to its own file, and A still can't, nor Save As
        // onto it.
        assert_eq!(
            save(&mut open, second, "B edited\n", false),
            Ok(Ok(b.display().to_string()))
        );
        assert!(save(&mut open, first, "A edited\n", true).is_err());
        assert!(
            open.write(first, Some(b.clone()), "A as\n", HashSet::new(), true)
                .is_err()
        );
        assert_eq!((read(&a), read(&b)), ("Same\n".into(), "B edited\n".into()));
        // Each file is still its own document's: opening either reads
        // nothing.
        assert_eq!(open.holding(&a, None), Some(first));
        assert_eq!(open.holding(&b, None), Some(second));

        // Once B has closed, the link's file is no other document's, and
        // A's save goes by its own check there, as any save does: the file
        // isn't what A read.
        open.close(second, true).unwrap();
        assert_eq!(
            save(&mut open, first, "A edited\n", false),
            Ok(Err(Conflict::Changed))
        );
        assert_eq!(
            save(&mut open, first, "A edited\n", true),
            Ok(Ok(link.display().to_string()))
        );
        assert_eq!((read(&a), read(&b)), ("Same\n".into(), "A edited\n".into()));
        // From then on, A's file is the one it wrote.
        assert_eq!(open.holding(&a, None), None);
        assert_eq!(open.holding(&b, None), Some(first));
    }

    #[test]
    fn save_as_onto_a_deleted_file_another_document_had_writes_nothing() {
        // B is open by another path to its file, which is then deleted:
        // it is still B's.
        let dir = TempDir::new("deleted-held");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        std::fs::write(&a, "A\n").unwrap();
        std::fs::write(&b, "B\n").unwrap();
        std::fs::create_dir(dir.0.join("sub")).unwrap();
        let around = roundabout(&dir.0, "b.md");
        let (_recovery, mut open) = with_recovery("deleted-held");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &around);
        let untitled = open.add_untitled();
        std::fs::remove_file(&b).unwrap();

        for id in [first, untitled] {
            for target in [&b, &around] {
                let refused = open
                    .write(id, Some(target.clone()), "over\n", HashSet::new(), true)
                    .unwrap_err();
                assert!(refused.contains("open in another tab"), "{refused}");
            }
        }
        assert!(!b.exists());
        assert_eq!(read(&a), "A\n");
        assert_eq!(open.file_of(first), Ok(a.as_path()));
        assert_eq!(open.holding(&b, None), Some(second));

        // B's own save asks about the deletion, and makes its file again
        // if the user agrees.
        assert_eq!(
            save(&mut open, second, "B again\n", false),
            Ok(Err(Conflict::Deleted))
        );
        assert!(save(&mut open, second, "B again\n", true).unwrap().is_ok());
        assert_eq!(read(&b), "B again\n");

        // Once B has closed, its file is free.
        open.close(second, true).unwrap();
        assert!(
            open.write(first, Some(b.clone()), "A as\n", HashSet::new(), true)
                .unwrap()
                .is_ok()
        );
        assert_eq!(read(&b), "A as\n");
        assert_eq!(open.holding(&b, None), Some(first));
        assert_eq!(open.holding(&a, None), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_deleted_file_a_document_had_through_a_link_is_still_its() {
        // B is open through a link, and its file is deleted: the link now
        // leads nowhere, so only what B last read says the file is B's.
        // Save As onto it, or a restore over it, would give two documents
        // one file again, through B's link.
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("deleted-linked");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let link = dir.0.join("link.md");
        std::fs::write(&a, "A\n").unwrap();
        std::fs::write(&b, "B, part-written\n").unwrap();
        std::os::unix::fs::symlink(&b, &link).unwrap();
        let (_recovery, mut open) = with_recovery("deleted-linked");
        // A save of b.md the app didn't finish left a copy.
        drop(open.recovery.keep(&b, b"B as it was\n").unwrap());
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &link);
        std::fs::remove_file(&b).unwrap();

        let refused = open
            .write(first, Some(b.clone()), "over\n", HashSet::new(), true)
            .unwrap_err();
        assert!(refused.contains("open in another tab"), "{refused}");
        let offer = open.recovery.offers(None).unwrap()[0].id;
        assert_eq!(
            answer_offer(&mut open, offer, true),
            Ok(Some(Opened::AlreadyOpen {
                id: second,
                path: link.display().to_string()
            }))
        );
        assert!(!b.exists());
        assert_eq!(open.holding(&b, None), Some(second));
    }

    #[cfg(unix)]
    #[test]
    fn save_as_through_a_link_to_another_documents_deleted_file_writes_nothing() {
        // A link to B's file, which is then deleted: a write through the
        // link would make B's file again, with A's text.
        let dir = TempDir::new("as-dangling");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        std::fs::write(&a, "A original\n").unwrap();
        std::fs::write(&b, "B original\n").unwrap();
        let (_recovery, mut open) = with_recovery("as-dangling");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &b);
        let untitled = open.add_untitled();
        // By its full path, relative to its folder, and through two links.
        let link = dir.0.join("link.md");
        let relative = dir.0.join("relative.md");
        let chain = dir.0.join("chain.md");
        std::os::unix::fs::symlink(&b, &link).unwrap();
        std::fs::create_dir(dir.0.join("sub")).unwrap();
        std::os::unix::fs::symlink("sub/../b.md", &relative).unwrap();
        std::os::unix::fs::symlink("relative.md", &chain).unwrap();
        std::fs::remove_file(&b).unwrap();

        for id in [first, untitled] {
            for target in [&link, &relative, &chain] {
                assert_eq!(open.holding(target, None), Some(second));
                let refused = open
                    .write(id, Some(target.clone()), "A edited\n", HashSet::new(), true)
                    .unwrap_err();
                assert!(refused.contains("open in another tab"), "{refused}");
                assert!(refused.contains("nothing was written"), "{refused}");
            }
        }
        assert!(!b.exists());
        assert_eq!(read(&a), "A original\n");
        assert_eq!(open.file_of(first), Ok(a.as_path()));
        assert_eq!(open.file_of(untitled), Err(NO_FILE.to_string()));

        // Once B has closed, Save As through the link makes the file it
        // names, as any write through a link does, and it is A's.
        open.close(second, true).unwrap();
        assert_eq!(
            open.write(first, Some(link.clone()), "A as\n", HashSet::new(), false),
            Ok(Ok(link.display().to_string()))
        );
        assert!(link.is_symlink());
        assert_eq!(read(&b), "A as\n");
        assert_eq!(open.holding(&b, None), Some(first));
        assert_eq!(open.holding(&a, None), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_through_a_link_changed_to_another_documents_deleted_file_writes_nothing() {
        // A is open through a link; B's file is deleted, and the link then
        // points at it. A's save finds its file gone, and agreeing would
        // make B's file again, with A's text.
        let dir = TempDir::new("save-dangling");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let link = dir.0.join("link.md");
        std::fs::write(&a, "A original\n").unwrap();
        std::fs::write(&b, "B original\n").unwrap();
        std::os::unix::fs::symlink(&a, &link).unwrap();
        let (_recovery, mut open) = with_recovery("save-dangling");
        let (first, _) = open_new(&mut open, &link);
        let (second, _) = open_new(&mut open, &b);

        std::fs::remove_file(&b).unwrap();
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink("b.md", &link).unwrap();

        for overwrite in [false, true] {
            let refused = save(&mut open, first, "A edited\n", overwrite).unwrap_err();
            assert!(refused.contains("file of another tab"), "{refused}");
            assert!(refused.contains("nothing was written"), "{refused}");
        }
        assert!(!b.exists());
        assert_eq!(read(&a), "A original\n");
        assert_eq!(open.holding(&a, None), Some(first));
        assert_eq!(open.holding(&b, None), Some(second));
        assert_eq!(open.holding(&link, None), Some(second));

        // B's own save still asks about the deletion, and makes its file
        // again if the user agrees.
        assert_eq!(
            save(&mut open, second, "B again\n", false),
            Ok(Err(Conflict::Deleted))
        );
        assert!(save(&mut open, second, "B again\n", true).unwrap().is_ok());
        assert_eq!(read(&b), "B again\n");
        assert!(save(&mut open, first, "A edited\n", true).is_err());

        // Once B has closed, A's save goes by its own check: what A read
        // isn't what the link's file holds.
        open.close(second, true).unwrap();
        assert_eq!(
            save(&mut open, first, "A edited\n", false),
            Ok(Err(Conflict::Changed))
        );
        assert_eq!(
            save(&mut open, first, "A edited\n", true),
            Ok(Ok(link.display().to_string()))
        );
        assert_eq!(
            (read(&a), read(&b)),
            ("A original\n".into(), "A edited\n".into())
        );
    }

    #[test]
    fn restoring_a_copy_over_an_open_file_writes_nothing_until_it_closes() {
        // Copies are locked and looked at again: no process may start
        // meanwhile (testing.rs).
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("restore-open");
        let a = dir.0.join("a.md");
        std::fs::write(&a, "A, part-written\n").unwrap();
        let (_recovery, mut open) = with_recovery("restore-open");
        // A save the app didn't finish left a copy of what A held before.
        drop(open.recovery.keep(&a, b"A before the save\n").unwrap());
        let (id, _) = open_new(&mut open, &a);
        let offers = open.recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 1);
        let offer = offers[0].id;

        // Restore while A is open: nothing is written, and the reply says
        // which document has it. The copy is still on offer.
        assert_eq!(
            answer_offer(&mut open, offer, true),
            Ok(Some(Opened::AlreadyOpen {
                id,
                path: a.display().to_string()
            }))
        );
        assert_eq!(read(&a), "A, part-written\n");
        assert_eq!(open.open.len(), 1);
        assert_eq!(open.recovery.offers(None).unwrap(), offers);

        // Closed, then answered again: restored, and opened anew.
        open.close(id, true).unwrap();
        let Some(Opened::Opened {
            id: restored,
            contents,
            ..
        }) = answer_offer(&mut open, offer, true).unwrap()
        else {
            panic!("restored and opened");
        };
        assert!(restored > id);
        assert_eq!(contents, "A before the save\n");
        assert_eq!(read(&a), "A before the save\n");
        assert!(open.recovery.offers(None).unwrap().is_empty());
    }

    /// The same with the file open by another name, a hard link.
    #[test]
    fn restoring_a_copy_over_a_file_open_by_a_hard_link_writes_nothing() {
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("restore-hard-link");
        let a = dir.0.join("a.md");
        let link = dir.0.join("link.md");
        std::fs::write(&a, "A, part-written\n").unwrap();
        std::fs::hard_link(&a, &link).unwrap();
        let (_recovery, mut open) = with_recovery("restore-hard-link");
        drop(open.recovery.keep(&a, b"A before the save\n").unwrap());
        let (id, _) = open_new(&mut open, &link);
        let offers = open.recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 1);

        assert_eq!(
            answer_offer(&mut open, offers[0].id, true),
            Ok(Some(Opened::AlreadyOpen {
                id,
                path: link.display().to_string()
            }))
        );
        assert_eq!(read(&a), "A, part-written\n");
        assert_eq!(open.open.len(), 1);
        assert_eq!(open.recovery.offers(None).unwrap(), offers);
    }

    /// A save cut off mid-character can leave a file that isn't UTF-8:
    /// eight `é`, whose first byte was written over with `B`, leaving
    /// `0xA9`, the rest of the old character. Opening it offers its
    /// recovery copy, looked for before the bytes are decoded, and writes
    /// nothing: no document, no recent file, and the file and the copy as
    /// they were. Restore then puts the copy back, and opens the file.
    #[test]
    fn opening_a_file_a_save_cut_off_mid_character_offers_its_recovery_copy() {
        use crate::testing::listing;
        // Copies are locked and looked at again: no process may start
        // meanwhile (testing.rs).
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("open-damaged");
        let a = dir.0.join("a.md");
        let intact = "é".repeat(8);
        std::fs::write(&a, &intact).unwrap();
        let (recovery, mut open) = with_recovery("open-damaged");
        // A save the app didn't finish left a copy of what A held before,
        // and wrote one byte over the first character.
        drop(open.recovery.keep(&a, intact.as_bytes()).unwrap());
        let mut damaged = intact.clone().into_bytes();
        damaged[0] = b'B';
        assert_eq!(damaged[1], 0xA9);
        std::fs::write(&a, &damaged).unwrap();
        let copies = listing(&recovery.0);
        assert_eq!(copies.len(), 1);

        let Ok(Opened::Unreadable {
            path,
            reason,
            recovery: offers,
        }) = open_path(&mut open, a.clone())
        else {
            panic!("its recovery copy offered");
        };
        assert_eq!(path, a.display().to_string());
        assert!(reason.starts_with("not valid UTF-8 ("), "{reason}");
        // The very offer the start's own look gives, by the same number.
        assert_eq!(offers.len(), 1);
        assert_eq!(open.recovery.offers(None).unwrap(), offers);
        // Nothing written, and nothing opened.
        assert_eq!(std::fs::read(&a).unwrap(), damaged);
        assert_eq!(listing(&recovery.0), copies);
        assert!(open.open.is_empty());
        assert!(open.recent.listed().is_empty());
        // Asked again, the same.
        assert!(matches!(
            open_path(&mut open, a.clone()),
            Ok(Opened::Unreadable { recovery, .. }) if recovery == offers
        ));

        // Restore: the copy goes back into the file, which opens.
        let Some(Opened::Opened { contents, .. }) =
            answer_offer(&mut open, offers[0].id, true).unwrap()
        else {
            panic!("restored and opened");
        };
        assert_eq!(contents, intact);
        assert_eq!(read(&a), intact);
        assert!(listing(&recovery.0).is_empty());
    }

    /// A file that isn't UTF-8 with no recovery copy is refused, as ever,
    /// and so is one whose copy was deleted. A tab the last session had for
    /// it is refused too, copy or not (`open_from_session`): the start
    /// offers every copy itself.
    #[test]
    fn a_file_that_isnt_utf8_with_no_recovery_copy_is_refused() {
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("open-not-utf8");
        let a = dir.0.join("a.md");
        let mut damaged = "é".repeat(8).into_bytes();
        damaged[0] = b'B';
        std::fs::write(&a, &damaged).unwrap();
        let (_recovery, mut open) = with_recovery("open-not-utf8");
        let refused = open_path(&mut open, a.clone()).unwrap_err();
        assert!(refused.contains("not valid UTF-8"), "{refused}");
        assert!(refused.contains("nothing was changed"), "{refused}");
        assert!(open.open.is_empty());

        drop(open.recovery.keep(&a, "é".repeat(8).as_bytes()).unwrap());
        let refused = open_from_session(&mut open, a.clone(), true).unwrap_err();
        assert!(refused.contains("not valid UTF-8"), "{refused}");
        assert!(refused.contains("nothing was changed"), "{refused}");
        let Ok(Opened::Unreadable { recovery, .. }) = open_path(&mut open, a.clone()) else {
            panic!("its recovery copy offered");
        };
        assert_eq!(answer_offer(&mut open, recovery[0].id, false), Ok(None));
        let refused = open_path(&mut open, a.clone()).unwrap_err();
        assert!(refused.contains("not valid UTF-8"), "{refused}");
        assert_eq!(std::fs::read(&a).unwrap(), damaged);
        assert!(open.open.is_empty());
    }

    #[test]
    fn closing_a_document_refuses_its_id_and_stops_its_images_only() {
        let dir = TempDir::new("close");
        let a = dir.file("a/notes.md");
        let b = dir.file("b/notes.md");
        let a_pic = dir.file("a/pic.png");
        let b_pic = dir.file("b/pic.png");
        let (_recovery, mut open) = with_recovery("close");
        let (first, _) = open_new(&mut open, &a);
        let (second, _) = open_new(&mut open, &b);
        assert_eq!(open.grant_image(first, "pic.png"), Ok(a_pic.clone()));
        assert_eq!(open.grant_image(second, "pic.png"), Ok(b_pic.clone()));
        open.set_tabs(vec![first, second], Some(first), &[])
            .unwrap();

        open.close(first, true).unwrap();
        // Its images stop being served; the other's still are.
        assert!(!open.may_serve(&a_pic));
        assert!(open.may_serve(&b_pic));
        // Every command with its id refuses, and writes nothing.
        assert_eq!(
            open.write(first, None, "late\n", HashSet::new(), false),
            Err(CLOSED.to_string())
        );
        let elsewhere = dir.0.join("elsewhere.md");
        assert!(
            open.write(
                first,
                Some(elsewhere.clone()),
                "late\n",
                HashSet::new(),
                true
            )
            .is_err()
        );
        assert!(!elsewhere.exists());
        assert_eq!(read(&a), "x");
        assert!(open.set_modified(first, true).is_err());
        assert!(open.grant_image(first, "pic.png").is_err());
        assert!(open.name(first).is_err());
        assert!(open.asked_name(first, Some(2)).is_err());
        assert!(open.save_as_defaults(first).is_err());
        assert!(open.close(first, true).is_err());
        assert!(
            open.set_tabs(vec![first, second], Some(second), &[])
                .is_err()
        );
        // It left the tabs, and was the active one: none is now.
        assert_eq!(open.tabs(), (&[second][..], None));
        assert_eq!(open.title(), "AnotherMD");
        // Its file is no one's: it can be opened again.
        assert_eq!(open.holding(&a, None), None);
        assert_eq!(open.name(second), Ok("notes.md".into()));
        // An id Rust never gave refuses too.
        assert!(open.close(99, true).is_err());
        assert!(open.set_modified(99, true).is_err());
    }

    #[test]
    fn the_tabs_title_the_window_and_unknown_ids_are_refused() {
        let mut open = Documents::default();
        let a = open.add_file(PathBuf::from("/docs/a.md"), "");
        let b = open.add_file(PathBuf::from("/docs/b.md"), "");
        let new = open.add_untitled();
        // Opening makes no tab active: the webview says which.
        assert_eq!(open.tabs(), (&[][..], None));
        assert_eq!(open.title(), "AnotherMD");

        open.set_tabs(vec![b, a, new], Some(a), &[]).unwrap();
        assert_eq!(open.tabs(), (&[b, a, new][..], Some(a)));
        assert_eq!(open.title(), "a.md — AnotherMD");
        // Only the active document's marker shows.
        open.set_modified(b, true).unwrap();
        assert_eq!(open.title(), "a.md — AnotherMD");
        open.set_modified(a, true).unwrap();
        assert_eq!(open.title(), "• a.md — AnotherMD");
        open.set_tabs(vec![a, b, new], Some(new), &[]).unwrap();
        assert_eq!(open.title(), "Untitled — AnotherMD");
        open.set_tabs(vec![a, b, new], Some(b), &[]).unwrap();
        assert_eq!(open.title(), "• b.md — AnotherMD");

        // Refused, changing nothing: an id that isn't open, one given
        // twice, an active one that isn't a tab, or none active.
        for (ids, active) in [
            (vec![a, 99], Some(a)),
            (vec![a, b, a], Some(a)),
            (vec![a, b], Some(new)),
            (vec![a, b], Some(99)),
            (vec![a, b], None),
            (vec![], Some(a)),
            (vec![0], Some(0)),
        ] {
            assert!(
                open.set_tabs(ids.clone(), active, &[]).is_err(),
                "{ids:?} {active:?}"
            );
            assert_eq!(open.tabs(), (&[a, b, new][..], Some(b)));
            assert_eq!(open.title(), "• b.md — AnotherMD");
        }
        // Fewer tabs than documents: one not shown yet stays open.
        open.set_tabs(vec![new], Some(new), &[]).unwrap();
        assert_eq!(open.file_of(a), Ok(Path::new("/docs/a.md")));
        // No tabs: the app's name.
        open.set_tabs(vec![], None, &[]).unwrap();
        assert_eq!(open.title(), "AnotherMD");
        // The modified documents, tabs first in tab order, then the rest.
        open.set_tabs(vec![b, new], Some(new), &[]).unwrap();
        open.set_modified(new, true).unwrap();
        assert_eq!(open.modified(), ["b.md", "Untitled", "a.md"]);
    }

    #[test]
    fn untitled_tabs_are_named_with_the_numbers_the_webview_gives_them() {
        let mut open = Documents::default();
        let a = open.add_file(PathBuf::from("/docs/a.md"), "");
        let first = open.add_untitled();
        let second = open.add_untitled();
        let recovered = open.add_untitled();
        open.open.get_mut(&recovered).unwrap().kept_for = Some(PathBuf::from("/docs/b.md"));
        let other = open.add_untitled();

        open.set_tabs(
            vec![first, a, second, recovered],
            Some(second),
            &[(second, 2), (recovered, 3)],
        )
        .unwrap();
        assert_eq!(open.title(), "Untitled 2 — AnotherMD");
        assert_eq!(open.name(first), Ok("Untitled".into()));
        assert_eq!(open.name(recovered), Ok("Recovered 3".into()));
        open.set_modified(second, true).unwrap();
        assert_eq!(open.title(), "• Untitled 2 — AnotherMD");
        // In the questions too: the one asked in turn, and Rust's own.
        open.set_modified(first, true).unwrap();
        assert_eq!(open.name(second), Ok("Untitled 2".into()));
        assert_eq!(open.modified(), ["Untitled", "Untitled 2"]);
        // And in Rust's messages about them, which any tab may show.
        let shown = |open: &Documents, id| open.document(id).unwrap().shown();
        assert_eq!(shown(&open, first), "Untitled");
        assert_eq!(shown(&open, second), "Untitled 2");
        assert_eq!(shown(&open, recovered), "Recovered 3");
        assert_eq!(
            shown(&open, a),
            PathBuf::from("/docs/a.md").display().to_string()
        );
        // A document with a file is named by it, whatever number it's given.
        open.set_tabs(vec![first, a, second], Some(a), &[(a, 4), (second, 2)])
            .unwrap();
        assert_eq!(open.title(), "a.md — AnotherMD");
        assert_eq!(open.asked_name(a, Some(5)), Ok("a.md".into()));
        // One that has left the tabs, as it closes, keeps its tab's name,
        // which its close's messages call it.
        assert_eq!(open.name(recovered), Ok("Recovered 3".into()));
        assert_eq!(shown(&open, recovered), "Recovered 3");

        // Refused, changing nothing: a number for a document that isn't
        // one of the tabs, open or not, or for one numbered twice.
        for numbered in [
            vec![(other, 3)],
            vec![(99, 3)],
            vec![(second, 3), (second, 4)],
        ] {
            assert!(
                open.set_tabs(vec![first, a, second], Some(second), &numbered)
                    .is_err(),
                "{numbered:?}"
            );
            assert_eq!(open.tabs(), (&[first, a, second][..], Some(a)));
            assert_eq!(open.name(second), Ok("Untitled 2".into()));
            assert_eq!(open.name(other), Ok("Untitled".into()));
        }
        // Tabs given with no numbers name every untitled one plainly.
        open.set_tabs(vec![first, a, second], Some(second), &[])
            .unwrap();
        assert_eq!(open.title(), "• Untitled — AnotherMD");
        assert_eq!(shown(&open, second), "Untitled");
    }

    /// Rust's messages about an untitled document, which the webview may
    /// show in another tab's status line, name it as its tab does: a keep
    /// that fails, for `Untitled 2` beside `Untitled`, and the same once
    /// its tab has left the tabs, as it does before its close is sent.
    #[test]
    fn a_failed_keep_names_the_numbered_tab_it_is_about() {
        // No folder for the app's data: every keep fails.
        let mut open = Documents {
            unsaved: Unsaved::at(None),
            ..Documents::default()
        };
        let first = open.add_untitled();
        let second = open.add_untitled();
        open.set_tabs(vec![first, second], Some(second), &[(second, 2)])
            .unwrap();
        let state = Mutex::new(open);
        let kept = |id| keep::keep(&state, id, 1, b"typed", false).unwrap_err();
        let error = kept(second);
        assert!(
            error.starts_with("Untitled 2: its unsaved text couldn't be kept in "),
            "{error}"
        );
        assert!(kept(first).starts_with("Untitled: "));
        lock(&state)
            .unwrap()
            .set_tabs(vec![first], Some(first), &[])
            .unwrap();
        assert!(kept(second).starts_with("Untitled 2: "));
    }

    /// A tab closed just after New, before Rust has heard of its number
    /// (`set_tabs`): the close gives it with the question, which names
    /// the tab as the tab bar does, not as the other tab is called.
    #[test]
    fn the_question_names_a_tab_by_the_number_its_close_gives() {
        let mut open = Documents::default();
        let first = open.add_untitled();
        let second = open.add_untitled();
        let recovered = open.add_untitled();
        open.open.get_mut(&recovered).unwrap().kept_for = Some(PathBuf::from("/docs/b.md"));
        open.set_tabs(vec![first], Some(first), &[]).unwrap();
        assert_eq!(open.name(second), Ok("Untitled".into()));
        assert_eq!(open.asked_name(second, Some(2)), Ok("Untitled 2".into()));
        assert_eq!(
            open.asked_name(recovered, Some(2)),
            Ok("Recovered 2".into())
        );
        // Only the question: Rust's own record waits for the tabs.
        assert_eq!(open.document(second).unwrap().shown(), "Untitled");
        open.set_tabs(vec![first, second], Some(second), &[(second, 2)])
            .unwrap();
        // None given is the number Rust last heard.
        assert_eq!(open.asked_name(second, None), Ok("Untitled 2".into()));
        assert_eq!(open.title(), "Untitled 2 — AnotherMD");
        assert!(open.asked_name(99, Some(2)).is_err());
    }

    #[test]
    fn the_app_name_is_tauri_confs_product_name() {
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains(&format!("\"productName\": \"{APP_NAME}\"")));
        assert!(conf.contains(&format!("\"title\": \"{APP_NAME}\"")));
    }
}
