// The session: the files open in tabs, in tab order, and the active
// one, kept for the next start; and the files of the tabs closed while the
// app runs, to reopen them.
//
// The session. Every change to the open documents' files or the tabs saves
// it (`Documents::save_session`, document.rs): an open, a close, a Save As
// to another file and `set_tabs`, and a document gaining or losing the
// copy of its unsaved text (keep.rs). It is the tabs, in order,
// then any document with a file, or a copy, that isn't in a tab yet (one
// just opened, whose tab the webview hasn't given, or one restored with its
// kept text), in the order they were opened. Each tab has its file and its
// copy's name, if it has them. Untitled tabs with no copy aren't in it. If
// the active tab is left out, the tab after it is active in the session, or
// else the one before. A change that leaves the session as it was writes
// nothing: a keep that replaces a copy doesn't change its name.
//
// At the next start, `restore_session` opens its files, in order, through
// the open path every open takes (`open_from_session`, document.rs), as new
// documents, without making them the most recent files. It answers once per
// start: the session the file held at start, which the webview asks for
// after the recovery copies' offers. Until it has answered, nothing
// is written to the file, so an open during the start, such as a restored
// recovery copy's, can't put a session of one file in place of the last
// one before it has been restored.
//
// The page loaded again (decided on 2026-11-24).
// Rust keeps running when the webview's page loads again (Ctrl+R or F5 in
// a dev build, WebView2 starting its page again after its renderer
// crashed), and every page asks `restore_session` as it starts, with the
// generation Rust gave it (page.rs). The ask of a page newer than the live
// one takes the documents over, and nothing else does (`restore_when_idle`):
// - First, nothing older can start: the page is the live one from then on.
//   Then it waits until no keep, save, reload or close of a document an
//   older page opened holds or waits for that document's turn, so each of
//   those the page that went sent, even as it went (src/keep.ts,
//   `leave()`, which sends every tab's text, unsaved or not), ends first,
//   on disk.
// - Then, before it replies, any text Rust holds for those documents that
//   no keep could write is written to its copy (`Documents::write_held`):
//   no text is handed from page to page in memory while it can be written.
// - Then it takes those documents (`Documents::take`): they leave the open
//   documents, and every copy stays where it is, as it is, bound or loose.
// - And it brings them back from disk as a start does (`take_over`): the
//   session as Rust last had them (their files and copies, in tab order,
//   and the active tab), with their copies read from disk, each under a
//   new id. Before the last session has been restored (the page that went
//   was still asking about recovery copies), that comes next, as at start,
//   and those documents keep the places it gives their files. Unlike a
//   start, no copy is removed, nor are recovery copies looked for: a copy
//   whose file holds its text stays as the new document's own until a save
//   or a close settles it (`open_same`, `taking`), so a page that goes
//   before its reply reaches it can't leave the text only in a file that is
//   deleted next.
// - Last, the text Rust held that still can't be written (the disk is
//   full, say) comes back in tabs of their own, unsaved, with no copy yet
//   (`Documents::add_held`), as there is nowhere else it can be. Rust holds
//   it on in those documents until a keep writes it, or the user saves it
//   or chooses Don't Save, so a close asks about it as for any tab whose
//   text couldn't be kept (src/document.ts), and a page that goes before
//   its reply reaches it leaves it to the next take-over, as before.
// - The reply says, for each tab that came back from a document an older
//   page had, every id that document had (`Restored::previous`,
//   `Documents::came_back`). A close that page sent and that reached Rust
//   only after the take-over names a document no longer open, and closes
//   nothing; the page loaded again finishes it instead, by those ids, as
//   the page that went noted it (src/document.ts): a close the
//   user made stays made, through its own steps, which ask about anything
//   unsaved.
// Text that reaches Rust after its document went with its page is kept in
// a Recovered copy if it is newer than what the document had on disk then
// (document.rs, `Documents::keep_late`); until that can be written, Rust
// holds it, the window's close asks before dropping it (unsaved.rs,
// `answer`), and the next take-over brings it back in a tab, as above.
// Nothing a page that has gone sends changes what the live page has
// (page.rs).
//
// Kept unsaved text (keep.rs). The restore first takes the copies the
// runs of the app that have stopped left (`Unsaved::take_left`), after a
// normal close or a crash alike. A tab whose copy is among them comes back
// with its text, as a document with unsaved changes (`add_kept`), in its
// place, whether its file is unchanged, changed, gone or unreadable;
// nothing is written to the file. Its copy stays its own. A tab whose copy
// isn't among them (a running copy of the app has it, or it is gone or
// damaged) comes back from its file, as before, or not at all if it is
// untitled. A copy comes back as its file's unsaved text only if it is
// marked bound (keep.rs, 'A copy's mark'), and the session vouches for it,
// by naming it for a tab that has that file: a save that changes a
// document's file, or what its file holds, has the session stop naming the
// document's copy until the copy says so too (keep.rs). Every other copy
// comes back untitled, saying which file it was kept for, so its text
// reaches a file only through Save As: a copy the session names for an
// untitled tab, in that tab's place, and, after the session's tabs, a copy
// it names for another file (that tab comes back from its file) and the
// copies it doesn't name (a copy left by another copy of the app, or one
// that a save or a close left behind). But with no session to ask (it is
// missing, unreadable, malformed or of another version), the copy's own
// mark decides alone: a bound copy comes back as its file's unsaved text,
// and a loose one untitled. A copy whose file a document has open already
// comes back untitled too. A copy that isn't whole is neither restored nor
// removed: the reply says where it is.
//
// The reply keeps its first fields as they were (`opened`, `failed`,
// `active`), so a webview that knows nothing of kept text reads it as
// before: the kept tabs are only in the fields kept text added (`kept`,
// `tabs`, `activeTab`, `damaged`), and their documents stay open, with
// their copies, until the webview gives them tabs or closes them.
//
// The file is `session.json` in the app's config folder, beside the recent
// files, written whole as recent.rs writes its list (`write_whole`): to a
// new temporary file, flushed, then renamed over it, never through a file
// at the temporary name. Its folder is flushed then too, and it counts as
// written only once that has worked (`Session::save`). It is a JSON
// object, versioned so that later versions of the app can add to it:
//   { "version": 1, "tabs": [{ "path": "/notes/a.md" }, …], "active": 0 }
// `active` is the index of the active tab in `tabs`, or null. A tab's
// `path` is its file, absolute, and its `unsaved` is the name of its copy
// in the unsaved folder (keep.rs); an untitled tab with a copy has no
// `path`. A reader ignores fields it doesn't know, and a tab with neither
// is one it can't restore (the first reader restores only `path`). A
// change an older reader would misread needs a new version, which an
// older reader takes as no session.
// A missing, unreadable or malformed file is an empty session, never an
// error at start, and the next change replaces it. A path that isn't valid
// Unicode is left out of the file, as the recent files leave it.
//
// Two copies of the app. A second launch on Windows and Linux
// hands its file to the app running and exits, before it reads or writes
// the session (passed.rs, "A second launch"), so one copy is the rule. Two
// can still run, with the same session file, where that doesn't reach:
// - on Linux with no D-Bus session bus, where each launch is an app of its
//   own;
// - on macOS, which has no such plugin: the OS sends the files it opens to
//   the copy running, but the app's binary started by hand is another;
// - when neither copy can find the other: on Linux, each on a session bus
//   of its own, and on Windows, each in a login session of its own, as the
//   plugin's mutex is named for one session only.
// Each copy then keeps its own tabs, and each change writes the whole
// session, so the copy that changed its tabs last decides what the next
// start restores.
//
// The recently closed. `close_document` records the closed document's
// file, if it has one, as the most recently closed, in place of an earlier
// close of the same file. `reopen_closed` opens the most recently closed
// file through the open path, which makes it the most recent file as any
// open does, and takes it off the list. A file that is open again comes
// back as the document that has it (`alreadyOpen`), so the webview
// switches to its tab, and it is off the list all the same: the next
// reopen goes further back. A file that has gone is skipped and dropped.
// The list keeps the last 20, in memory only: it starts empty with each
// start.
//
// The webview never names a path, so a page can't name a file to read:
// Rust opens these files from its own records, as it does the recent
// files.
//
// Reuse check: Tauri's official plugins have nothing for tabs. Its store
// plugin (tauri-plugin-store) keeps JSON in the app's folders, but it would
// be a new dependency, and writing the file the way recent.rs does is a
// few lines. MarkText's desktop app (packages/desktop/src/main/
// applicationState at ce4fc73, MIT) keeps its windows' tabs in a state file
// with a schema version, written atomically, and reads a file it can't
// parse as a default state; it is Electron code, and has no list of closed
// tabs to reopen, so this is written afresh.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State};

use crate::document::{
    Documents, KeptDocument, Opened, lock, open_from_session, open_path, open_same,
};
use crate::keep::{Damaged, Left, is_copy_name};
use crate::page::Page;
use crate::recent::{same_file, write_whole_flushed};
use crate::unsaved::{Notices, tell_troubles};

/// The session's file, in the app's config folder.
const FILE_NAME: &str = "session.json";

/// The version of the file this app writes, and the one it reads.
const VERSION: u32 = 1;

/// How many closed files the list keeps.
const CLOSED_LIMIT: usize = 20;

/// How long a page taking the documents over waits between looks for the
/// commands of the documents it takes to end (`restore_when_idle`).
const IDLE_WAIT: std::time::Duration = std::time::Duration::from_millis(5);

/// A tab, as the session file has it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Tab {
    /// Its file's absolute path, or `None` if it is untitled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    /// The name of its kept unsaved text's copy (keep.rs), if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unsaved: Option<String>,
}

/// The session file's contents: the tabs, in order, and the index of the
/// active one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Record {
    version: u32,
    tabs: Vec<Tab>,
    #[serde(default)]
    active: Option<usize>,
}

impl Record {
    /// The session of `tabs`: each one's file, `None` while it is untitled,
    /// the name of its kept unsaved text's copy, if it has one, and whether
    /// it is the active one. Tabs with neither are left out: untitled ones
    /// with nothing kept, and files whose path isn't valid Unicode, since
    /// the file is JSON text, unless they have a copy, which names the file
    /// itself. If the active tab is left out, the tab after it is active, or
    /// else the one before.
    pub(crate) fn of<'a>(
        tabs: impl IntoIterator<Item = (Option<&'a Path>, Option<&'a str>, bool)>,
    ) -> Self {
        let mut kept = Vec::new();
        let mut active = None;
        for (path, copy, is_active) in tabs {
            if is_active {
                active = Some(kept.len());
            }
            let path = path
                .and_then(|path| std::path::absolute(path).ok())
                .and_then(|path| path.into_os_string().into_string().ok());
            if path.is_some() || copy.is_some() {
                kept.push(Tab {
                    path,
                    unsaved: copy.map(str::to_owned),
                });
            }
        }
        let active = active.and_then(|at| {
            if at < kept.len() {
                Some(at)
            } else {
                kept.len().checked_sub(1)
            }
        });
        Record {
            version: VERSION,
            tabs: kept,
            active,
        }
    }
}

/// The session in the file at `file`, as the app last saved it. `None` if
/// the file is missing, unreadable, not JSON, or not a session of this
/// version. A tab whose path isn't absolute, which the app never writes,
/// can't be restored from its file, and one whose copy isn't named as
/// keep.rs names them, from its copy; an `active` that isn't one of the
/// tabs is none.
fn read_record(file: &Path) -> Option<Record> {
    let bytes = std::fs::read(file).ok()?;
    let mut record: Record = serde_json::from_slice(&bytes).ok()?;
    if record.version != VERSION {
        return None;
    }
    for tab in &mut record.tabs {
        if tab
            .path
            .as_deref()
            .is_some_and(|path| !Path::new(path).is_absolute())
        {
            tab.path = None;
        }
        // Only a copy's own name: never a path to anything else.
        if tab
            .unsaved
            .as_deref()
            .is_some_and(|name| !is_copy_name(name))
        {
            tab.unsaved = None;
        }
    }
    if record.active.is_some_and(|at| at >= record.tabs.len()) {
        record.active = None;
    }
    Some(record)
}

/// The session: the file it is kept in, if the app has a config folder,
/// and the last session, until it is restored.
#[derive(Default)]
pub(crate) struct Session {
    file: Option<PathBuf>,
    /// The session as the file held it at start, until `restore` takes it.
    last: Option<Record>,
    /// Whether `restore_session` has answered. Until it has, the file keeps
    /// the last session.
    restored: bool,
    /// What the file holds, as far as this app knows: as it was read at
    /// start, or last written. A session the same as it isn't written.
    written: Option<Record>,
}

impl Session {
    /// The session kept in `folder`, the app's config folder, as the app
    /// last left it. With no folder, nothing is kept for the next start.
    pub(crate) fn load(folder: Option<PathBuf>) -> Self {
        let file = folder.map(|folder| folder.join(FILE_NAME));
        let last = file.as_deref().and_then(read_record);
        Session {
            file,
            written: last.clone(),
            last,
            restored: false,
        }
    }

    /// Whether the last session has been restored: until then, a page
    /// taking the documents over restores it too (`take_over`).
    pub(crate) fn restored(&self) -> bool {
        self.restored
    }

    /// The session's file, for messages.
    pub(crate) fn shown(&self) -> String {
        self.file.as_deref().map_or_else(
            || "the app's config folder".into(),
            |file| file.display().to_string(),
        )
    }

    /// Keep `record` for the next start, if it isn't what the file holds
    /// already, and the last session has been restored. If the file can't
    /// be written, that is the error, and the next change writes it whole.
    /// It counts as written only once its folder has been flushed too
    /// (recent.rs, `write_whole_flushed`), so that it is there after a
    /// power cut. Until a write has worked, what the file holds isn't
    /// known, on disk or as it reads: so the next call writes its record
    /// whatever that is, the one before this one included.
    pub(crate) fn save(&mut self, record: Record) -> io::Result<()> {
        if !self.restored || self.written.as_ref() == Some(&record) {
            return Ok(());
        }
        let Some(file) = &self.file else {
            return Ok(());
        };
        let mut json = serde_json::to_vec_pretty(&record)?;
        json.push(b'\n');
        self.written = None;
        write_whole_flushed(file, &json)?;
        self.written = Some(record);
        Ok(())
    }
}

/// A file the last session had open that `restore_session` couldn't open.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Unopened {
    /// Its path, for display only.
    pub(crate) path: String,
    /// Why, as a sentence that names the file.
    pub(crate) reason: String,
}

/// `restore_session`'s reply.
#[derive(Serialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    /// Each file it opened, in tab order, as an open gives it: a new
    /// document, or the one that has the file open already (one opened
    /// during the start). Each document once. Not the tabs that came back
    /// with kept text, which are in `kept`.
    pub(crate) opened: Vec<Opened>,
    /// Each file it couldn't open, in tab order, and why.
    pub(crate) failed: Vec<Unopened>,
    /// The document that is the active tab, of those in `opened`: the
    /// session's active one, or, if that didn't come back in `opened`, the
    /// nearest after it that did, or else before it. `None` if none came
    /// back, or the session had no active tab.
    pub(crate) active: Option<u64>,
    /// Each tab that came back with its kept unsaved text (keep.rs),
    /// as a document with unsaved changes: the session's, in tab order,
    /// then the copies the session didn't vouch for: untitled, or, with no
    /// session to ask, their files' if they are marked bound.
    pub(crate) kept: Vec<KeptDocument>,
    /// Every tab that came back, `opened` and `kept` alike, by id, each
    /// once, in tab order: the session's tabs, then the copies the session
    /// didn't vouch for.
    pub(crate) tabs: Vec<u64>,
    /// The document that is the active tab, of all of `tabs`: as `active`,
    /// but counting the kept tabs too.
    pub(crate) active_tab: Option<u64>,
    /// Copies of kept text that aren't whole: neither restored nor removed.
    pub(crate) damaged: Vec<Damaged>,
    /// Whether this is a page loaded again, taking the documents over from
    /// one that has gone (`take_over`), not a start: for what the status
    /// line says. A webview that knows nothing of it reads the rest as ever.
    pub(crate) again: bool,
    /// Whether the page that asked has gone (page.rs): a page loaded since
    /// has taken the documents over, so this one gets nothing, and nothing
    /// has changed.
    pub(crate) gone: bool,
    /// For a page loaded again (`take_over`): each tab that came back from
    /// a document a page that has gone had, with the ids that document had
    /// (`Documents::came_back`), so the page can finish the closes the page
    /// before it had on their way (src/document.ts). Left out
    /// when there are none, as at a start, so a webview that knows nothing
    /// of it reads the rest as ever.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) previous: Vec<Previous>,
}

/// A tab that came back from a document a page that has gone had
/// (`Restored::previous`).
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Previous {
    /// Its id now.
    pub(crate) id: u64,
    /// Every id it had under pages that have gone, oldest first: the last
    /// is the one the page that went last knew it by, if that page had
    /// heard of it.
    pub(crate) was: Vec<u64>,
}

/// Open the files the last session had open, in tab order
/// (`open_from_session`), and say which one is active. Tabs whose unsaved
/// text was kept come back with that text (`Documents::add_kept`), and the
/// copies the session doesn't vouch for come back untitled, after them;
/// but with no session to ask, a copy marked bound comes back as its
/// file's.
/// But a copy whose file holds its text already, byte for byte, is removed
/// instead, and brings nothing back: its tab comes back from its file, in
/// the read that found the text there (`open_same`), and only then does
/// the copy go, so a file that goes missing during the start leaves the
/// text in the copy, which comes back as ever. A copy no tab comes back
/// from goes on a read of its file alone (`Documents::discard_same`).
/// Once per start: the last session is taken, so a second call opens
/// nothing, and from then on each change to the tabs saves the session.
pub(crate) fn restore(documents: &mut Documents) -> Restored {
    if documents.session.restored {
        return Restored::default();
    }
    let last = documents.session.last.take();
    let left = documents.unsaved.take_left();
    let restored = restore_from(documents, last.as_ref(), left, false);
    documents.session.restored = true;
    restored
}

/// `restore`'s work: bring back the tabs of the session `last`, with the
/// copies in `left`, which the caller has taken. With `taking`, as a page
/// takes the documents over from a page that has gone (`take_over`): no
/// copy is removed (`open_same`), and no recovery copies are looked for.
fn restore_from(
    documents: &mut Documents,
    last: Option<&Record>,
    mut left: Left,
    taking: bool,
) -> Restored {
    let mut restored = Restored {
        damaged: std::mem::take(&mut left.damaged),
        ..Restored::default()
    };
    // What each tab came back as, by its index in the session: among
    // `opened` only (`came_back`), and among every tab (`all`).
    let mut came_back = Vec::new();
    let mut all = Vec::new();
    // Copies the session names, but not for the file their header has.
    let mut strays = Vec::new();
    for tab in last.iter().flat_map(|last| &last.tabs) {
        let path = tab.path.as_deref().map(PathBuf::from);
        let copy = tab.unsaved.as_deref().and_then(|name| left.take(name));
        // The tab from its file, already, if its own copy holds what the
        // file does (`open_same`).
        let mut same = None;
        if let Some(copy) = copy {
            // The session vouches for a copy by naming it for a tab with
            // the file the copy's header has (keep.rs): only then, and only
            // if the copy is marked bound, does it come back as that
            // file's. Otherwise a tab with a file comes back from its file,
            // and the copy untitled, as Recovered, after the tabs.
            let own = copy.bound
                && match (path.as_deref(), copy.file.as_deref()) {
                    (Some(path), Some(file)) => same_file(path) == same_file(file),
                    (None, None) => true,
                    _ => false,
                };
            // A copy whose file holds its text, as read now, brings
            // nothing back, and is removed: the tab's own once the tab is
            // back from that read, and an untitled tab's, which no file
            // brings back, on the read alone.
            same = match &path {
                Some(path) if own => open_same(documents, path.clone(), &copy, taking),
                _ => None,
            };
            if same.is_some() || (path.is_none() && documents.discard_same(&copy, taking)) {
                // Nothing of it to bring back.
            } else if own || path.is_none() {
                let kept = documents.add_kept(copy, own, !taking);
                came_back.push(None);
                all.push(Some(kept.id));
                restored.kept.push(kept);
                continue;
            } else {
                strays.push(copy);
            }
        }
        let Some(path) = path else {
            came_back.push(None);
            all.push(None);
            continue;
        };
        let opened = match same {
            Some(opened) => Ok(opened),
            None => open_from_session(documents, path.clone(), !taking),
        };
        // Each with its document: `open_from_session` gives a file it
        // couldn't read as an error.
        let opened = opened.and_then(|opened| match opened.id() {
            Some(id) => Ok((id, opened)),
            None => Err(format!("{}: couldn't be read as text", path.display())),
        });
        match opened {
            Ok((id, opened)) => {
                // The same file twice: one document. And a file that came
                // back with its kept text already is that tab's.
                if restored.kept.iter().any(|kept| kept.id == id) {
                    came_back.push(None);
                } else {
                    if !restored.opened.iter().any(|other| other.id() == Some(id)) {
                        restored.opened.push(opened);
                    }
                    came_back.push(Some(id));
                }
                all.push(Some(id));
            }
            Err(error) => {
                // A symlink whose file is gone counts as gone.
                let reason = if matches!(path.try_exists(), Ok(false)) {
                    format!(
                        "{} is no longer there: it was moved or deleted",
                        path.display()
                    )
                } else {
                    error
                };
                restored.failed.push(Unopened {
                    path: path.display().to_string(),
                    reason,
                });
                came_back.push(None);
                all.push(None);
            }
        }
    }
    // The copies the session doesn't vouch for, after its tabs: those it
    // names for another file, then those it doesn't name. Those it names
    // for another file come back untitled. So do those it doesn't name,
    // when there is a session to ask: it would name them if they were its
    // tabs' still. With none, missing, unreadable, malformed or of another
    // version, a copy's own mark is all there is to ask, and a bound one
    // comes back as its file's, unless a document has that file open
    // already (`add_kept`).
    let unvouched = strays.into_iter().map(|copy| (copy, false));
    let unnamed = left.copies.into_iter().map(|copy| (copy, last.is_none()));
    for (copy, own) in unvouched.chain(unnamed) {
        if documents.discard_same(&copy, taking) {
            continue;
        }
        let kept = documents.add_kept(copy, own, !taking);
        all.push(Some(kept.id));
        restored.kept.push(kept);
    }
    let active = last.and_then(|last| last.active);
    restored.active = active.and_then(|at| nearest(&came_back, at));
    restored.active_tab = active.and_then(|at| nearest(&all, at));
    for id in all.into_iter().flatten() {
        if !restored.tabs.contains(&id) {
            restored.tabs.push(id);
        }
    }
    restored
}

/// Page `page`, newer than the live one, takes the documents over (see the
/// top of this file), with nothing of theirs under way: the documents an
/// older page opened come back from disk under new ids, as `restore` brings
/// back a session, without removing a copy; then, if it hasn't been yet,
/// the last session is restored too (`restore`), and those documents keep
/// the places it gives their files. For a page loaded again, the tabs are
/// taken to be as the reply has them until the page gives its own
/// (`Documents::provisional_tabs`), and the session is saved, if that
/// changes it.
/// Text Rust holds that is on no disk is written first, each document's
/// to its copy (`Documents::write_held`). What still can't be comes back
/// in a tab of its own, after the rest (`Documents::add_held`), and so does
/// text that reached Rust late and can't be written in a Recovered copy
/// (`Documents::take_strays`): never held for no page, which a close could
/// then lose (unsaved.rs).
/// A copy whose folder couldn't be flushed since it was written (keep.rs,
/// `Keeping::unsure`), as a keep's, or `write_held`'s, can be read, but a
/// power cut could still take it: the folder is flushed then
/// (`Unsaved::flush`). If that fails too, each document that comes back
/// from such a copy is unsure of it still (`Documents::unsure_again`), and
/// the reply says so (`KeptDocument::unflushed`), so its tab keeps it as
/// text no copy has, and the window's close asks about it if it can't be.
/// The reply says which document each tab that came back from a document
/// an older page had came back from (`Restored::previous`), a tab of held
/// text's included: a document whose copy is older than the text Rust
/// held for it comes back twice, from its file or copy and in that tab,
/// and both came back from it.
fn take_over(documents: &mut Documents, page: u64) -> Restored {
    let older = documents.older_than(page);
    let again = documents.session.restored || !older.is_empty();
    for id in &older {
        documents.write_held(*id);
    }
    let mut taken = Restored::default();
    let mut held = Vec::new();
    let mut previous = Vec::new();
    if !older.is_empty() {
        let record = documents.record_of(&older);
        let took = documents.take(&older);
        held = took.held;
        let mut unsure = took.unsure;
        if !unsure.is_empty() && documents.unsaved.flush().is_ok() {
            unsure.clear();
        }
        let left = documents
            .unsaved
            .read_own(took.names.iter().map(String::as_str));
        // Written once they are all back, not as each comes back.
        let restored = std::mem::replace(&mut documents.session.restored, false);
        taken = restore_from(documents, Some(&record), left, true);
        documents.session.restored = restored;
        previous = documents.came_back(took.left, &taken.tabs);
        for id in documents.unsure_again(&unsure) {
            if let Some(kept) = taken.kept.iter_mut().find(|kept| kept.id == id) {
                kept.unflushed = true;
            }
        }
    }
    let mut back = if documents.session.restored {
        taken
    } else {
        let start = restore(documents);
        merge(start, taken)
    };
    // Text Rust holds that still can't be written comes back too, after
    // the rest, each in a tab of its own (`Documents::add_held`): the text
    // of the documents taken, and text that reached Rust late
    // (`take_strays`), which is written in a Recovered copy instead if it
    // can be now.
    held.extend(documents.take_strays());
    for held in held {
        // Held for a document taken, it came back from that one too.
        let was = held.was().to_vec();
        let kept = documents.add_held(held);
        if !was.is_empty() {
            previous.push((kept.id, was));
        }
        back.tabs.push(kept.id);
        back.kept.push(kept);
    }
    // Only for a page loaded again: at start, as ever, the session is left
    // as it was until the page gives its tabs.
    if again {
        documents.provisional_tabs(&back.tabs, back.active_tab);
        documents.save_session();
    }
    back.again = again;
    back.previous = previous
        .into_iter()
        .map(|(id, was)| Previous { id, was })
        .collect();
    back
}

/// The last session restored (`start`), with the documents a page taking
/// the documents over before it was brought back from a page that had gone
/// (`taken`), as one reply. A file both have is the document taken, in the
/// session's place; the rest of `taken` follow the session's tabs.
fn merge(start: Restored, taken: Restored) -> Restored {
    let ids: Vec<u64> = taken.tabs.clone();
    let mut back = start;
    back.opened
        .retain(|opened| !matches!(opened, Opened::AlreadyOpen { id, .. } if ids.contains(id)));
    // Once each: a file both had, that is gone.
    for failed in taken.failed {
        if !back.failed.iter().any(|other| other.path == failed.path) {
            back.failed.push(failed);
        }
    }
    back.opened.extend(taken.opened);
    back.kept.extend(taken.kept);
    back.damaged.extend(taken.damaged);
    for id in taken.tabs {
        if !back.tabs.contains(&id) {
            back.tabs.push(id);
        }
    }
    let opened: Vec<u64> = back.opened.iter().filter_map(Opened::id).collect();
    back.active = back
        .active
        .filter(|id| opened.contains(id))
        .or(taken.active);
    back.active_tab = back.active_tab.or(taken.active_tab);
    back
}

/// The document the tab at `at` came back as, or else the nearest after it
/// that came back, or else before it.
fn nearest(came_back: &[Option<u64>], at: usize) -> Option<u64> {
    let (before, after) = came_back.split_at(at.min(came_back.len()));
    after
        .iter()
        .flatten()
        .next()
        .or_else(|| before.iter().rev().flatten().next())
        .copied()
}

/// A closed document's file.
struct ClosedTab {
    /// The id the document had.
    id: u64,
    /// Its file, by the path the document had.
    path: PathBuf,
    /// The file, as `same_file` found it at the close: two closes of one
    /// file are one entry.
    file: OsString,
}

/// The files of the documents closed while the app runs, most recently
/// closed first, at most `CLOSED_LIMIT`.
#[derive(Default)]
pub(crate) struct Closed(VecDeque<ClosedTab>);

impl Closed {
    /// Document `id`, whose file is at `path`, has closed: its file is the
    /// most recently closed, in place of an earlier close of the same file,
    /// and the oldest beyond the limit drop off.
    pub(crate) fn record(&mut self, id: u64, path: &Path) {
        let file = same_file(path);
        self.0.retain(|tab| tab.file != file);
        self.0.push_front(ClosedTab {
            id,
            path: path.to_owned(),
            file,
        });
        self.0.truncate(CLOSED_LIMIT);
    }

    #[cfg(test)]
    fn paths(&self) -> Vec<&Path> {
        self.0.iter().map(|tab| tab.path.as_path()).collect()
    }
}

/// `reopen_closed`'s reply: the reopened file, as an open gives it, and the
/// id its document had until it was closed, so the webview can put its tab
/// back where it was.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Reopened {
    closed: u64,
    #[serde(flatten)]
    opened: Opened,
}

/// Reopen the most recently closed file (`open_path`), and take it off the
/// list. If a document has that file open again, it is given back
/// (`AlreadyOpen`), reading nothing, for the webview to switch to its tab.
/// Files that have gone are skipped and dropped on the way. `None` if there
/// is none left. A file that is there but can't be opened (unreadable, not
/// UTF-8) is taken off the list too, and the error says why, so the next
/// reopen goes further back; but one that isn't UTF-8 and has recovery
/// copies is given back with them, to offer (`Opened::Unreadable`), off the
/// list too.
pub(crate) fn reopen(documents: &mut Documents) -> Result<Option<Reopened>, String> {
    while let Some(tab) = documents.closed.0.pop_front() {
        match open_path(documents, tab.path.clone()) {
            Ok(opened) => {
                return Ok(Some(Reopened {
                    closed: tab.id,
                    opened,
                }));
            }
            // A symlink whose file is gone counts as gone.
            Err(_) if matches!(tab.path.try_exists(), Ok(false)) => {}
            Err(error) => {
                return Err(format!(
                    "{error}; it was taken off the recently closed tabs"
                ));
            }
        }
    }
    Ok(None)
}

/// Open the files the last session had open, in tab order, as new
/// documents, without making them the most recent files (`restore`).
/// Returns `{ opened, failed, active, kept, tabs, activeTab, damaged }`:
/// each file opened, as `open_file` gives it (`{ kind: "opened", … }`, or
/// `{ kind: "alreadyOpen", … }` for a file opened during the start); each
/// file that couldn't be, as `{ path, reason }`; the id of the document
/// that is the active tab of those, or `null`; each tab that came back
/// with its kept unsaved text, as `{ id, path, contents, file, keptFor,
/// recovery }` (keep.rs), `recovery` being its file's recovery copies, as
/// an open gives them; every tab's id, in tab order; the active one of all
/// of them; and the copies that aren't whole, as `{ path, reason }`.
///
/// Asked by each page as it starts, with its generation (page.rs). The
/// first page of a run gets the last session. A page loaded again, newer
/// than the live one, takes the documents over (`take_over`, `again` set):
/// each document an older page opened comes back from disk, under a new id,
/// in the same fields, and `previous` says, as `{ id, was }`, every id each
/// one had before. A page that isn't newer than the live one has gone,
/// or is asking twice: it gets nothing, `gone` set, and nothing changes.
/// Waits off the async runtime's own threads, until nothing of the
/// documents it takes is under way (`restore_when_idle`).
#[tauri::command]
pub async fn restore_session<R: Runtime>(
    app: AppHandle<R>,
    page: Page,
) -> Result<Restored, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<Documents>>();
        let restored = restore_when_idle(&state, page);
        // Text that couldn't be kept, or is kept now, for the status line.
        tell_troubles(&state, &app.state::<Mutex<Notices>>());
        restored
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Page `page` asks for the documents (`restore_session`): if it is newer
/// than the live page, it is the live page from then on, so nothing older
/// starts, and once no keep, save, reload, close or report of a document
/// an older page opened holds or waits for its turn (`Documents::idle`),
/// looking again every `IDLE_WAIT` with the lock let go, it takes them
/// over (`take_over`). It gives up, with nothing taken and `gone` set, if a
/// page newer still has asked meanwhile, as this one has gone too; and so
/// does a page that isn't newer than the live one.
pub(crate) fn restore_when_idle(state: &Mutex<Documents>, page: Page) -> Result<Restored, String> {
    let gone = || Restored {
        gone: true,
        ..Restored::default()
    };
    let Some(generation) = page.0 else {
        return Ok(gone());
    };
    if !lock(state)?.pages.take_over(page) {
        return Ok(gone());
    }
    loop {
        let mut documents = lock(state)?;
        if documents.pages.live() != Some(generation) {
            return Ok(gone());
        }
        let older = documents.older_than(generation);
        if documents.idle(&older) {
            // What is opened from here on is this page's.
            documents.for_page(page)?;
            return Ok(take_over(&mut documents, generation));
        }
        drop(documents);
        std::thread::sleep(IDLE_WAIT);
    }
}

/// Reopen the most recently closed file that hasn't gone (`reopen`).
/// Returns it as `open_file` does (`{ kind: "opened", id, path, contents,
/// recovery }`, or `{ kind: "alreadyOpen", id, path }` if a document has
/// it open again) plus `closed`, the id its document had, or `null` if
/// there is none left. Rejects, saying why, if the file is there but can't
/// be opened; it is taken off the list all the same.
///
/// A page that has gone (page.rs) reopens nothing, and the list stays.
#[tauri::command]
pub async fn reopen_closed(
    page: Page,
    state: State<'_, Mutex<Documents>>,
) -> Result<Option<Reopened>, String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    reopen(&mut documents)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::document::{
        CloseAs, TitleBar, forget_document, new_document, report_modified, show_tabs,
        write_document,
    };
    use crate::keep::FileState;
    use crate::recent::Recent;
    use crate::recovery::{Offer, Recovery};
    use crate::testing::{TempDir, listing};

    /// A window whose title nothing looks at.
    struct NoTitle;

    impl TitleBar for NoTitle {
        fn show_title(&self, _: &str) {}
    }

    /// An app starting with its config folder, for the session and the
    /// recent files, in `config`, and its recovery copies in `recovery`.
    fn start(config: &TempDir, recovery: &TempDir) -> Mutex<Documents> {
        let mut open = Documents::new(Recovery::at(Some(recovery.0.clone())));
        open.session = Session::load(Some(config.0.clone()));
        open.recent = Recent::load(Some(config.0.clone()));
        Mutex::new(open)
    }

    fn session_file(config: &TempDir) -> PathBuf {
        config.0.join(FILE_NAME)
    }

    /// The session the next start finds in `config`: each tab's path, and
    /// the active tab's index. Empty if there is none.
    fn saved(config: &TempDir) -> (Vec<String>, Option<usize>) {
        read_record(&session_file(config)).map_or((Vec::new(), None), |record| {
            let paths = record.tabs.into_iter().filter_map(|tab| tab.path).collect();
            (paths, record.active)
        })
    }

    /// Write the session the last start left, of the files at `paths`, and
    /// the active one, by its index.
    fn leave(config: &TempDir, paths: &[&Path], active: Option<usize>) {
        let tabs = paths.iter().enumerate();
        let record = Record::of(tabs.map(|(i, path)| (Some(*path), None, Some(i) == active)));
        assert_eq!(record.tabs.len(), paths.len());
        fs::write(session_file(config), serde_json::to_vec(&record).unwrap()).unwrap();
    }

    fn shown(path: &Path) -> String {
        path.display().to_string()
    }

    /// Open `path` as the open dialog does: the document's id.
    fn open(state: &Mutex<Documents>, path: &Path) -> u64 {
        open_path(&mut state.lock().unwrap(), path.to_owned())
            .unwrap()
            .id()
            .unwrap()
    }

    fn restore_now(state: &Mutex<Documents>) -> Restored {
        restore(&mut state.lock().unwrap())
    }

    fn reopen_now(state: &Mutex<Documents>) -> Result<Option<Reopened>, String> {
        reopen(&mut state.lock().unwrap())
    }

    /// The path a reply opened or found open, and its document's id.
    fn opened(opened: &Opened) -> (String, u64) {
        match opened {
            Opened::Opened { id, path, .. } | Opened::AlreadyOpen { id, path } => {
                (path.clone(), *id)
            }
            Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
        }
    }

    #[test]
    fn the_session_is_saved_on_each_kind_of_change_and_read_at_the_next_start() {
        let dir = TempDir::new("session-changes");
        let config = TempDir::new("session-changes-config");
        let recovery = TempDir::new("session-changes-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let c = dir.0.join("c.md");
        let window = NoTitle;
        let state = start(&config, &recovery);
        // No session yet: nothing to restore, and nothing written.
        assert_eq!(restore_now(&state), Restored::default());
        assert!(!session_file(&config).exists());

        // An open: its file is in the session before its tab is.
        let first = open(&state, &a);
        assert_eq!(saved(&config), (vec![shown(&a)], None));
        let second = open(&state, &b);
        assert_eq!(saved(&config), (vec![shown(&a), shown(&b)], None));
        // The tabs: their order, and the active one.
        show_tabs(&window, &state, vec![second, first], Some(first), &[]).unwrap();
        assert_eq!(saved(&config), (vec![shown(&b), shown(&a)], Some(1)));
        // A Save As to another file: that file, where its tab is.
        write_document(&window, &state, second, Some(c.clone()), "C\n", false, None)
            .unwrap()
            .unwrap();
        assert_eq!(saved(&config), (vec![shown(&c), shown(&a)], Some(1)));
        // A close, of the active tab: none is active until the tabs say.
        forget_document(&window, &state, first, CloseAs::Discard).unwrap();
        assert_eq!(saved(&config), (vec![shown(&c)], None));
        show_tabs(&window, &state, vec![second], Some(second), &[]).unwrap();
        assert_eq!(saved(&config), (vec![shown(&c)], Some(0)));

        // What leaves the session as it was writes nothing: a Save, an
        // unsaved-changes report, New, an open of a file open already, and
        // the same tabs again.
        fs::write(session_file(&config), "untouched").unwrap();
        write_document(&window, &state, second, None, "C again\n", false, None)
            .unwrap()
            .unwrap();
        report_modified(&window, &state, second, true, None).unwrap();
        let new = new_document(&state).unwrap();
        assert_eq!(open(&state, &c), second);
        show_tabs(&window, &state, vec![second], Some(second), &[]).unwrap();
        // Nor does an untitled tab, even active: it isn't in the session,
        // and the active one falls to c, as it was.
        show_tabs(&window, &state, vec![new, second], Some(new), &[]).unwrap();
        assert_eq!(
            fs::read_to_string(session_file(&config)).unwrap(),
            "untouched"
        );
        // A change writes the whole session again.
        let b_again = open(&state, &b);
        assert_eq!(saved(&config), (vec![shown(&c), shown(&b)], Some(0)));
        show_tabs(
            &window,
            &state,
            vec![second, new, b_again],
            Some(b_again),
            &[],
        )
        .unwrap();
        assert_eq!(saved(&config), (vec![shown(&c), shown(&b)], Some(1)));

        // The next start opens them, in order, with the same one active.
        drop(state);
        let state = start(&config, &recovery);
        let restored = restore_now(&state);
        let paths: Vec<String> = restored.opened.iter().map(|o| opened(o).0).collect();
        assert_eq!(paths, [shown(&c), shown(&b)]);
        assert!(restored.failed.is_empty());
        assert_eq!(restored.active, Some(opened(&restored.opened[1]).1));
        assert_eq!(
            fs::read_to_string(&c).unwrap(),
            "C again\n",
            "a restore writes nothing"
        );
    }

    #[test]
    fn untitled_tabs_are_left_out_and_the_active_one_falls_to_a_neighbour() {
        let dir = TempDir::new("session-untitled");
        let [a, b] = [dir.0.join("a.md"), dir.0.join("b.md")];
        let (a, b) = (Some(a.as_path()), Some(b.as_path()));
        let tabs =
            |record: Record| -> (usize, Option<usize>) { (record.tabs.len(), record.active) };
        // Untitled, a, untitled (active), b: the one after it.
        let record = Record::of([
            (None, None, false),
            (a, None, false),
            (None, None, true),
            (b, None, false),
        ]);
        assert_eq!(tabs(record.clone()), (2, Some(1)));
        assert_eq!(record.tabs[1].path, Some(shown(b.unwrap())));
        // The last tab, untitled and active: the one before it.
        assert_eq!(
            tabs(Record::of([
                (a, None, false),
                (b, None, false),
                (None, None, true)
            ])),
            (2, Some(1))
        );
        // The first, untitled and active: the next.
        assert_eq!(
            tabs(Record::of([(None, None, true), (a, None, false)])),
            (1, Some(0))
        );
        // Only untitled tabs: an empty session.
        assert_eq!(
            tabs(Record::of([(None, None, true), (None, None, false)])),
            (0, None)
        );
        assert_eq!(tabs(Record::of([])), (0, None));
        // No active tab (none given yet).
        assert_eq!(
            tabs(Record::of([(a, None, false), (b, None, false)])),
            (2, None)
        );
    }

    /// A path that isn't valid Unicode can't be in the JSON file: left out,
    /// as an untitled tab is.
    #[cfg(unix)]
    #[test]
    fn a_path_that_isnt_unicode_is_left_out() {
        use std::os::unix::ffi::OsStrExt;
        let dir = TempDir::new("session-not-unicode");
        let a = dir.0.join("a.md");
        let latin1 = dir.0.join(std::ffi::OsStr::from_bytes(b"caf\xe9.md"));
        let record = Record::of([
            (Some(latin1.as_path()), None, true),
            (Some(a.as_path()), None, false),
        ]);
        assert_eq!(
            record.tabs,
            [Tab {
                path: Some(shown(&a)),
                unsaved: None,
            }]
        );
        assert_eq!(record.active, Some(0));
    }

    #[test]
    fn a_missing_empty_or_malformed_session_is_empty_and_the_next_change_replaces_it() {
        let dir = TempDir::new("session-malformed");
        let recovery = TempDir::new("session-malformed-recovery");
        let a = dir.file("a.md");
        let path = serde_json::to_string(&shown(&a)).unwrap();
        let malformed: Vec<Vec<u8>> = [
            "".to_owned(),
            "{".to_owned(),
            "null".to_owned(),
            "[]".to_owned(),
            format!("[{path}]"),
            "{}".to_owned(),
            r#"{"version": 1}"#.to_owned(),
            r#"{"tabs": []}"#.to_owned(),
            format!(r#"{{"version": 2, "tabs": [{{"path": {path}}}], "active": 0}}"#),
            format!(r#"{{"version": 0, "tabs": [{{"path": {path}}}]}}"#),
            format!(r#"{{"version": "1", "tabs": [{{"path": {path}}}]}}"#),
            format!(r#"{{"version": 1, "tabs": [{path}]}}"#),
            format!(r#"{{"version": 1, "tabs": {{"path": {path}}}}}"#),
            r#"{"version": 1, "tabs": [{"path": 3}]}"#.to_owned(),
            format!(r#"{{"version": 1, "tabs": [{{"path": {path}}}], "active": -1}}"#),
            format!(r#"{{"version": 1, "tabs": [{{"path": {path}}}], "active": "0"}}"#),
        ]
        .into_iter()
        .map(String::into_bytes)
        .chain([b"\xff\xfe{\x00}\x00".to_vec(), b"\0\0\0\0".to_vec()])
        .collect();
        for bytes in &malformed {
            let config = TempDir::new("session-malformed-config");
            fs::write(session_file(&config), bytes).unwrap();
            let state = start(&config, &recovery);
            let shown_bytes = String::from_utf8_lossy(bytes);
            assert_eq!(restore_now(&state), Restored::default(), "{shown_bytes}");
            assert!(state.lock().unwrap().is_empty(), "{shown_bytes}");
            // The next change writes a session of its own over it.
            open(&state, &a);
            assert_eq!(saved(&config), (vec![shown(&a)], None), "{shown_bytes}");
        }

        // Missing: empty, and nothing is written until something changes.
        let config = TempDir::new("session-missing-config");
        let state = start(&config, &recovery);
        assert_eq!(restore_now(&state), Restored::default());
        assert!(listing(&config.0).is_empty());

        // Unreadable (a folder in its place): empty. Nothing can be saved
        // over it, which changes no document: the open still opens.
        let config = TempDir::new("session-unreadable-config");
        fs::create_dir(session_file(&config)).unwrap();
        let state = start(&config, &recovery);
        assert_eq!(restore_now(&state), Restored::default());
        let id = open(&state, &a);
        assert!(state.lock().unwrap().file_of(id).is_ok());
        // No temporary file left behind: the folder, and the recent files.
        assert_eq!(listing(&config.0), ["recent-files.json", FILE_NAME]);
    }

    /// What a later version may add (kept text, say): fields this
    /// version doesn't know are passed over, and a tab with no path, or a
    /// relative one, which the app never writes, isn't restored. The active
    /// index is still by the file's own tabs.
    #[test]
    fn fields_it_doesnt_know_are_passed_over() {
        let dir = TempDir::new("session-later");
        let config = TempDir::new("session-later-config");
        let recovery = TempDir::new("session-later-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let json = serde_json::json!({
            "version": 1,
            "tabs": [
                { "path": shown(&a), "kept": { "copy": "1.md", "fingerprint": "x" } },
                { "kept": { "copy": "2.md" } },
                { "path": "relative.md" },
                { "path": shown(&b) },
            ],
            "active": 1,
            "windows": [{ "x": 0 }],
        });
        fs::write(session_file(&config), json.to_string()).unwrap();
        let state = start(&config, &recovery);
        let restored = restore_now(&state);
        let paths: Vec<String> = restored.opened.iter().map(|o| opened(o).0).collect();
        assert_eq!(paths, [shown(&a), shown(&b)]);
        assert!(restored.failed.is_empty());
        // The active tab was the untitled one: the next one restored.
        assert_eq!(restored.active, Some(opened(&restored.opened[1]).1));

        // An active index past the tabs is none.
        let json =
            serde_json::json!({ "version": 1, "tabs": [{ "path": shown(&a) }], "active": 5 });
        fs::write(session_file(&config), json.to_string()).unwrap();
        let state = start(&config, &recovery);
        let restored = restore_now(&state);
        assert_eq!(restored.opened.len(), 1);
        assert_eq!(restored.active, None);
    }

    #[test]
    fn restoring_opens_the_files_in_order_and_names_those_that_cant_be() {
        // A recovery copy is locked and looked at again: no process may
        // start meanwhile (testing.rs).
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("session-restore");
        let config = TempDir::new("session-restore-config");
        let recovery = TempDir::new("session-restore-recovery");
        let a = dir.0.join("a.md");
        fs::write(&a, "# A\r\n").unwrap();
        let gone = dir.0.join("gone.md");
        let binary = dir.0.join("binary.md");
        fs::write(&binary, [0xff, 0xfe, b'#']).unwrap();
        let c = dir.0.join("c.md");
        fs::write(&c, "C, part-saved\n").unwrap();
        leave(&config, &[&a, &gone, &binary, &c], Some(1));
        let state = start(&config, &recovery);
        // A save the app didn't finish left a copy of what c held before.
        drop(
            state
                .lock()
                .unwrap()
                .recovery
                .keep(&c, b"C before\n")
                .unwrap(),
        );

        let restored = restore_now(&state);
        let [first, second] = &restored.opened[..] else {
            panic!("two files opened: {restored:?}");
        };
        let Opened::Opened {
            id: a_id,
            path,
            contents,
            recovery: offers,
        } = first
        else {
            panic!("a new document for a");
        };
        assert_eq!((path, contents), (&shown(&a), &"# A\r\n".to_owned()));
        assert!(offers.is_empty());
        let Opened::Opened {
            id: c_id,
            contents,
            recovery: offers,
            ..
        } = second
        else {
            panic!("a new document for c");
        };
        assert!(c_id > a_id);
        assert_eq!(contents, "C, part-saved\n");
        // Its recovery copy is offered, as an open offers it.
        assert_eq!(offers.len(), 1);
        assert_eq!(offers[0].path, shown(&c));
        // Each that couldn't be opened, with why.
        assert_eq!(
            restored.failed,
            [
                Unopened {
                    path: shown(&gone),
                    reason: format!(
                        "{} is no longer there: it was moved or deleted",
                        shown(&gone)
                    ),
                },
                Unopened {
                    path: shown(&binary),
                    reason: restored.failed[1].reason.clone(),
                },
            ]
        );
        assert!(restored.failed[1].reason.contains("not valid UTF-8"));
        // The active tab's file is gone: the next that opened, past
        // binary, which didn't.
        assert_eq!(restored.active, Some(*c_id));
        // The documents are open, untitled by no tab yet, and nothing was
        // written to any file.
        let open = state.lock().unwrap();
        assert_eq!(open.file_of(*a_id), Ok(a.as_path()));
        assert_eq!(open.file_of(*c_id), Ok(c.as_path()));
        assert_eq!(open.tabs(), (&[][..], None));
        assert_eq!(fs::read(&a).unwrap(), b"# A\r\n");
        assert_eq!(fs::read(&binary).unwrap(), [0xff, 0xfe, b'#']);
        assert_eq!(fs::read_to_string(&c).unwrap(), "C, part-saved\n");
        assert!(!gone.exists());
    }

    #[test]
    fn a_session_answers_once_per_start() {
        let dir = TempDir::new("session-once");
        let config = TempDir::new("session-once-config");
        let recovery = TempDir::new("session-once-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        leave(&config, &[&a, &b], Some(0));
        let state = start(&config, &recovery);
        let restored = restore_now(&state);
        assert_eq!(restored.opened.len(), 2);
        let first = opened(&restored.opened[0]).1;
        assert_eq!(restored.active, Some(first));

        // Again: nothing opened, nothing named.
        assert_eq!(restore_now(&state), Restored::default());
        // Not even once its documents have closed.
        for id in restored.opened.iter().map(|o| opened(o).1) {
            state.lock().unwrap().close(id, true).unwrap();
        }
        assert_eq!(restore_now(&state), Restored::default());
        assert!(state.lock().unwrap().is_empty());
    }

    #[test]
    fn a_restore_leaves_the_recent_files_as_they_were() {
        let dir = TempDir::new("session-recent");
        let config = TempDir::new("session-recent-config");
        let recovery = TempDir::new("session-recent-recovery");
        let [a, b, c, x] = ["a.md", "b.md", "c.md", "x.md"].map(|name| dir.file(name));
        leave(&config, &[&a, &b, &c], Some(2));
        let state = start(&config, &recovery);
        {
            let mut open = state.lock().unwrap();
            open.recent.record(&a).unwrap();
            open.recent.record(&x).unwrap();
        }
        // A file opened during the start, before the restore: the user
        // opened it, so it is the most recent.
        let opened_first = open(&state, &c);
        let recent = || -> Vec<PathBuf> {
            let open = state.lock().unwrap();
            open.recent.paths().into_iter().cloned().collect()
        };
        assert_eq!(recent(), [c.clone(), x.clone(), a.clone()]);

        let restored = restore_now(&state);
        // a isn't moved up, b isn't added, and c, open already, comes back
        // as its document, and isn't recorded again.
        assert_eq!(recent(), [c.clone(), x.clone(), a.clone()]);
        assert_eq!(Recent::load(Some(config.0.clone())).paths(), [&c, &x, &a]);
        assert_eq!(
            restored.opened.last(),
            Some(&Opened::AlreadyOpen {
                id: opened_first,
                path: shown(&c),
            })
        );
        assert_eq!(restored.opened.len(), 3);
        assert_eq!(restored.active, Some(opened_first));
    }

    #[test]
    fn the_file_keeps_the_last_session_until_it_has_been_restored() {
        let dir = TempDir::new("session-kept");
        let config = TempDir::new("session-kept-config");
        let recovery = TempDir::new("session-kept-recovery");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.file(name));
        leave(&config, &[&a, &b], Some(1));
        let before = fs::read(session_file(&config)).unwrap();
        let window = NoTitle;
        let state = start(&config, &recovery);

        // During the start, before the restore: an open (a restored
        // recovery copy's, say), its tab and its close leave the file as
        // the last session left it.
        let early = open(&state, &c);
        show_tabs(&window, &state, vec![early], Some(early), &[]).unwrap();
        forget_document(&window, &state, early, CloseAs::Discard).unwrap();
        let early = open(&state, &c);
        show_tabs(&window, &state, vec![early], Some(early), &[]).unwrap();
        assert_eq!(fs::read(session_file(&config)).unwrap(), before);

        // The restore opens the last session's files, and the tab opened
        // during the start stays open.
        let restored = restore_now(&state);
        let ids: Vec<u64> = restored.opened.iter().map(|o| opened(o).1).collect();
        assert_eq!(ids.len(), 2);
        assert_eq!(fs::read(session_file(&config)).unwrap(), before);
        // From then on, each change saves it.
        show_tabs(
            &window,
            &state,
            vec![early, ids[0], ids[1]],
            Some(ids[1]),
            &[],
        )
        .unwrap();
        assert_eq!(
            saved(&config),
            (vec![shown(&c), shown(&a), shown(&b)], Some(2))
        );
    }

    /// A second launch that isn't handed to the app running (the top of
    /// this file says when) is another copy of the app, with tabs of its
    /// own, and both keep the session in the same file: each change writes
    /// it whole, so the copy whose tabs changed last decides what the next
    /// start restores.
    #[test]
    fn with_two_copies_of_the_app_the_last_change_wins() {
        let dir = TempDir::new("session-two");
        let config = TempDir::new("session-two-config");
        let [recovery_one, recovery_two] =
            ["session-two-recovery-1", "session-two-recovery-2"].map(TempDir::new);
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let window = NoTitle;
        let one = start(&config, &recovery_one);
        restore_now(&one);
        let in_one = open(&one, &a);
        show_tabs(&window, &one, vec![in_one], Some(in_one), &[]).unwrap();
        // The second copy starts, and restores the first one's tab too.
        let two = start(&config, &recovery_two);
        let restored = restore_now(&two);
        assert_eq!(restored.opened.len(), 1);
        let in_two = opened(&restored.opened[0]).1;
        let b_in_two = open(&two, &b);
        show_tabs(&window, &two, vec![in_two, b_in_two], Some(b_in_two), &[]).unwrap();
        assert_eq!(saved(&config), (vec![shown(&a), shown(&b)], Some(1)));
        // The first copy closes its tab: its session, with none, is saved.
        forget_document(&window, &one, in_one, CloseAs::Discard).unwrap();
        show_tabs(&window, &one, vec![], None, &[]).unwrap();
        assert_eq!(saved(&config), (vec![], None));
    }

    #[test]
    fn the_session_file_is_written_whole_beside_the_recent_files_and_only_its_user_reads_it() {
        let dir = TempDir::new("session-whole");
        let config = TempDir::new("session-whole-config");
        let recovery = TempDir::new("session-whole-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let state = start(&config, &recovery);
        restore_now(&state);
        open(&state, &a);
        let before = fs::read(session_file(&config)).unwrap();

        // A reader holding the old file still reads all of it: the new
        // session went to another file, renamed over this one.
        #[cfg(unix)]
        let held = fs::File::open(session_file(&config)).unwrap();
        open(&state, &b);
        #[cfg(unix)]
        {
            use std::io::Read;
            let mut old = Vec::new();
            (&held).read_to_end(&mut old).unwrap();
            assert_eq!(old, before);
        }
        assert_ne!(fs::read(session_file(&config)).unwrap(), before);
        // The session and the recent files, and no temporary file.
        let mut names = vec![FILE_NAME, "recent-files.json"];
        names.sort_unstable();
        assert_eq!(listing(&config.0), names);
        let json: serde_json::Value =
            serde_json::from_slice(&fs::read(session_file(&config)).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "version": 1,
                "tabs": [{ "path": shown(&a) }, { "path": shown(&b) }],
                "active": null,
            })
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(session_file(&config))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn every_path_round_trips() {
        let dir = TempDir::new("session-paths");
        let config = TempDir::new("session-paths-config");
        let recovery = TempDir::new("session-paths-recovery");
        let mut names = vec!["name with spaces.md", "ünïcødé 名前.md", "emoji 📝.md"];
        // Not file names on Windows.
        if cfg!(unix) {
            names.extend(["new\nline.md", "quote \" and backslash \\.md"]);
        }
        let paths: Vec<PathBuf> = names.iter().map(|name| dir.file(name)).collect();
        let refs: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
        leave(&config, &refs, Some(names.len() - 1));
        let state = start(&config, &recovery);
        let restored = restore_now(&state);
        let back: Vec<String> = restored.opened.iter().map(|o| opened(o).0).collect();
        let expected: Vec<String> = paths.iter().map(|path| shown(path)).collect();
        assert_eq!(back, expected);
        assert_eq!(
            restored.active,
            Some(opened(restored.opened.last().unwrap()).1)
        );
    }

    #[test]
    fn the_replies_shapes() {
        let restored = Restored {
            opened: vec![
                Opened::Opened {
                    id: 3,
                    path: "/notes/a.md".into(),
                    contents: "A\n".into(),
                    recovery: Vec::new(),
                },
                Opened::AlreadyOpen {
                    id: 1,
                    path: "/notes/b.md".into(),
                },
            ],
            failed: vec![Unopened {
                path: "/notes/gone.md".into(),
                reason: "/notes/gone.md is no longer there: it was moved or deleted".into(),
            }],
            active: Some(1),
            kept: vec![
                KeptDocument {
                    id: 5,
                    path: Some("/notes/c.md".into()),
                    contents: "C typed\r\n".into(),
                    file: Some(FileState::Changed),
                    kept_for: None,
                    held: false,
                    unflushed: false,
                    recovery: vec![Offer {
                        id: 2,
                        path: "/notes/c.md".into(),
                        saved_at: 1_700_000_000_000,
                    }],
                },
                KeptDocument {
                    id: 6,
                    path: None,
                    contents: "A typed\n".into(),
                    file: None,
                    kept_for: Some("/notes/a.md".into()),
                    held: false,
                    unflushed: false,
                    recovery: Vec::new(),
                },
            ],
            tabs: vec![3, 5, 1, 6],
            active_tab: Some(5),
            damaged: vec![Damaged {
                path: "/data/unsaved/1-2-0-7.unsaved".into(),
                reason: "it isn't whole".into(),
            }],
            again: true,
            gone: false,
            previous: vec![Previous {
                id: 3,
                was: vec![1, 2],
            }],
        };
        assert_eq!(
            serde_json::to_value(&restored).unwrap(),
            serde_json::json!({
                "opened": [
                    { "kind": "opened", "id": 3, "path": "/notes/a.md", "contents": "A\n", "recovery": [] },
                    { "kind": "alreadyOpen", "id": 1, "path": "/notes/b.md" },
                ],
                "failed": [{
                    "path": "/notes/gone.md",
                    "reason": "/notes/gone.md is no longer there: it was moved or deleted",
                }],
                "active": 1,
                "kept": [
                    {
                        "id": 5, "path": "/notes/c.md", "contents": "C typed\r\n", "file": "changed", "keptFor": null,
                        "recovery": [{ "id": 2, "path": "/notes/c.md", "savedAt": 1_700_000_000_000_u64 }],
                    },
                    { "id": 6, "path": null, "contents": "A typed\n", "file": null, "keptFor": "/notes/a.md", "recovery": [] },
                ],
                "tabs": [3, 5, 1, 6],
                "activeTab": 5,
                "damaged": [{ "path": "/data/unsaved/1-2-0-7.unsaved", "reason": "it isn't whole" }],
                "again": true,
                "gone": false,
                "previous": [{ "id": 3, "was": [1, 2] }],
            })
        );
        // With none, as at a start, `previous` is left out: the reply is as
        // it was before the field was added.
        let start = serde_json::to_value(Restored::default()).unwrap();
        assert!(start.get("previous").is_none(), "{start}");
        assert_eq!(start["again"], false);
        let reopened = Reopened {
            closed: 2,
            opened: Opened::Opened {
                id: 4,
                path: "/notes/a.md".into(),
                contents: "A\n".into(),
                recovery: Vec::new(),
            },
        };
        assert_eq!(
            serde_json::to_value(&reopened).unwrap(),
            serde_json::json!({
                "closed": 2, "kind": "opened", "id": 4, "path": "/notes/a.md", "contents": "A\n", "recovery": [],
            })
        );
    }

    // The recently closed.

    /// What a reopen gave: the closed document's id, the new one's, the
    /// file's path and its contents.
    fn reopened(reply: Option<Reopened>) -> (u64, u64, String, String) {
        let Some(Reopened {
            closed,
            opened: Opened::Opened {
                id, path, contents, ..
            },
        }) = reply
        else {
            panic!("a file reopened: {reply:?}");
        };
        (closed, id, path, contents)
    }

    #[test]
    fn closed_files_reopen_newest_first_and_the_last_twenty_are_kept() {
        let dir = TempDir::new("closed-order");
        let config = TempDir::new("closed-order-config");
        let recovery = TempDir::new("closed-order-recovery");
        let files: Vec<PathBuf> = (0..22)
            .map(|i| {
                let path = dir.0.join(format!("{i}.md"));
                fs::write(&path, format!("{i}\n")).unwrap();
                path
            })
            .collect();
        let state = start(&config, &recovery);
        let ids: Vec<u64> = files.iter().map(|file| open(&state, file)).collect();
        for id in &ids {
            state.lock().unwrap().close(*id, true).unwrap();
        }
        assert_eq!(CLOSED_LIMIT, 20);
        assert_eq!(state.lock().unwrap().closed.paths().len(), CLOSED_LIMIT);

        // The last closed first, each with the id it had, as a new
        // document; then the one before; back to the twentieth from last.
        for i in (2..22).rev() {
            let (closed, id, path, contents) = reopened(reopen_now(&state).unwrap());
            assert_eq!(closed, ids[i]);
            assert!(id > ids[21]);
            assert_eq!((path, contents), (shown(&files[i]), format!("{i}\n")));
            assert_eq!(state.lock().unwrap().file_of(id), Ok(files[i].as_path()));
        }
        // None left: the two oldest dropped off.
        assert_eq!(reopen_now(&state), Ok(None));
        assert_eq!(reopen_now(&state), Ok(None));
    }

    #[test]
    fn reopening_skips_files_gone_and_gives_back_one_open_again() {
        let dir = TempDir::new("closed-skip");
        let config = TempDir::new("closed-skip-config");
        let recovery = TempDir::new("closed-skip-recovery");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.file(name));
        let state = start(&config, &recovery);
        let ids: Vec<u64> = [&a, &b, &c].iter().map(|file| open(&state, file)).collect();
        for id in &ids {
            state.lock().unwrap().close(*id, true).unwrap();
        }
        // c has gone, and b is open again, from the open dialog.
        fs::remove_file(&c).unwrap();
        let b_again = open(&state, &b);
        // So b, past c, as the document that has it: nothing read.
        assert_eq!(
            reopen_now(&state),
            Ok(Some(Reopened {
                closed: ids[1],
                opened: Opened::AlreadyOpen {
                    id: b_again,
                    path: shown(&b),
                },
            }))
        );
        // Then a, the one before.
        let (closed, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, ids[0]);
        // They were dropped on the way: none left.
        assert_eq!(reopen_now(&state), Ok(None));
        // c, back again, isn't in the list any more; b, closed again, is.
        fs::write(&c, "x").unwrap();
        state.lock().unwrap().close(b_again, true).unwrap();
        let (closed, _, path, _) = reopened(reopen_now(&state).unwrap());
        assert_eq!((closed, path), (b_again, shown(&b)));
        assert_eq!(reopen_now(&state), Ok(None));
    }

    /// A file open again, once given back, is off the list: a Save As that
    /// moves its document to another file doesn't bring it back.
    #[test]
    fn a_file_open_again_is_off_the_list_once_given_back() {
        let dir = TempDir::new("closed-again");
        let config = TempDir::new("closed-again-config");
        let recovery = TempDir::new("closed-again-recovery");
        let [a, d] = ["a.md", "d.md"].map(|name| dir.file(name));
        let state = start(&config, &recovery);
        let first = open(&state, &a);
        state.lock().unwrap().close(first, true).unwrap();
        let again = open(&state, &a);
        let reply = reopen_now(&state).unwrap();
        assert!(matches!(
            reply,
            Some(Reopened { closed, opened: Opened::AlreadyOpen { id, .. } })
                if closed == first && id == again
        ));
        write_document(&NoTitle, &state, again, Some(d.clone()), "D\n", false, None)
            .unwrap()
            .unwrap();
        assert_eq!(reopen_now(&state), Ok(None));
    }

    /// A symlink whose file has gone counts as gone, as for the recent
    /// files.
    #[cfg(unix)]
    #[test]
    fn a_closed_link_whose_file_has_gone_is_skipped() {
        let dir = TempDir::new("closed-link");
        let config = TempDir::new("closed-link-config");
        let recovery = TempDir::new("closed-link-recovery");
        let a = dir.file("a.md");
        let target = dir.file("target.md");
        let link = dir.0.join("link.md");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let state = start(&config, &recovery);
        let first = open(&state, &a);
        let second = open(&state, &link);
        state.lock().unwrap().close(first, true).unwrap();
        state.lock().unwrap().close(second, true).unwrap();
        fs::remove_file(&target).unwrap();
        let (closed, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, first);
        assert_eq!(reopen_now(&state), Ok(None));
    }

    #[test]
    fn untitled_documents_arent_recorded_and_a_file_closed_twice_is_listed_once() {
        let dir = TempDir::new("closed-once");
        let config = TempDir::new("closed-once-config");
        let recovery = TempDir::new("closed-once-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let state = start(&config, &recovery);
        // An untitled document closed (after Don't Save) can't come back.
        let new = new_document(&state).unwrap();
        state.lock().unwrap().close(new, true).unwrap();
        assert_eq!(reopen_now(&state), Ok(None));

        // a closed, opened from the dialog, closed again: once, by its last
        // document, newest first, ahead of b.
        let first_b = open(&state, &b);
        let first = open(&state, &a);
        state.lock().unwrap().close(first, true).unwrap();
        state.lock().unwrap().close(first_b, true).unwrap();
        let second = open(&state, &a);
        state.lock().unwrap().close(second, true).unwrap();
        assert_eq!(
            state.lock().unwrap().closed.paths(),
            [a.as_path(), b.as_path()]
        );
        let (closed, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, second);
        let (closed, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, first_b);
        assert_eq!(reopen_now(&state), Ok(None));

        // By another path to the same file: one entry, by the path closed
        // last.
        fs::create_dir(dir.0.join("sub")).unwrap();
        let around = {
            let folder = shown(&dir.0);
            let folder = folder.strip_prefix(r"\\?\").unwrap_or(&folder).to_owned();
            PathBuf::from(format!(
                "{folder}{s}sub{s}..{s}a.md",
                s = std::path::MAIN_SEPARATOR
            ))
        };
        let open_a = state.lock().unwrap().holding(&a, None).unwrap();
        state.lock().unwrap().close(open_a, true).unwrap();
        assert_eq!(state.lock().unwrap().closed.paths(), [a.as_path()]);
        let by_around = open(&state, &around);
        state.lock().unwrap().close(by_around, true).unwrap();
        assert_eq!(state.lock().unwrap().closed.paths(), [around.as_path()]);
    }

    #[test]
    fn a_closed_file_that_cant_be_read_says_why_and_the_next_reopen_goes_further_back() {
        let dir = TempDir::new("closed-unreadable");
        let config = TempDir::new("closed-unreadable-config");
        let recovery = TempDir::new("closed-unreadable-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let state = start(&config, &recovery);
        let first = open(&state, &a);
        let second = open(&state, &b);
        state.lock().unwrap().close(first, true).unwrap();
        state.lock().unwrap().close(second, true).unwrap();
        fs::write(&b, [0xff, 0xfe]).unwrap();

        let error = reopen_now(&state).unwrap_err();
        assert!(error.contains("not valid UTF-8"), "{error}");
        assert!(
            error.contains("taken off the recently closed tabs"),
            "{error}"
        );
        assert_eq!(fs::read(&b).unwrap(), [0xff, 0xfe]);
        let (closed, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, first);
        assert_eq!(reopen_now(&state), Ok(None));
    }

    /// A closed file that a save left not UTF-8, keeping a recovery copy of
    /// what it held before (a save whose write and put-back both failed,
    /// save.rs), is given back with that copy, to offer, and is off
    /// the list; nothing is written, and no document is added.
    #[test]
    fn a_closed_file_left_not_utf8_with_a_recovery_copy_offers_it_on_reopen() {
        // Copies are locked and looked at again: no process may start
        // meanwhile (testing.rs).
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("closed-damaged");
        let config = TempDir::new("closed-damaged-config");
        let recovery = TempDir::new("closed-damaged-recovery");
        let a = dir.0.join("a.md");
        fs::write(&a, "éé").unwrap();
        let state = start(&config, &recovery);
        let id = open(&state, &a);
        state.lock().unwrap().close(id, true).unwrap();
        drop(
            state
                .lock()
                .unwrap()
                .recovery
                .keep(&a, "éé".as_bytes())
                .unwrap(),
        );
        fs::write(&a, b"B\xa9\xc3\xa9").unwrap();

        let Ok(Some(Reopened {
            closed,
            opened:
                Opened::Unreadable {
                    path,
                    recovery: offers,
                    ..
                },
        })) = reopen_now(&state)
        else {
            panic!("its recovery copy offered");
        };
        assert_eq!(closed, id);
        assert_eq!(path, a.display().to_string());
        assert_eq!(offers.len(), 1);
        assert_eq!(fs::read(&a).unwrap(), b"B\xa9\xc3\xa9");
        assert!(state.lock().unwrap().ids().is_empty());
        assert_eq!(reopen_now(&state), Ok(None));
    }

    #[test]
    fn a_reopened_file_is_the_most_recent_and_is_in_the_session() {
        let dir = TempDir::new("closed-recent");
        let config = TempDir::new("closed-recent-config");
        let recovery = TempDir::new("closed-recent-recovery");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let window = NoTitle;
        let state = start(&config, &recovery);
        restore_now(&state);
        let first = open(&state, &a);
        let second = open(&state, &b);
        show_tabs(&window, &state, vec![first, second], Some(second), &[]).unwrap();
        forget_document(&window, &state, first, CloseAs::Discard).unwrap();
        assert_eq!(saved(&config), (vec![shown(&b)], Some(0)));
        state.lock().unwrap().recent.record(&b).unwrap();

        let (closed, id, ..) = reopened(reopen_now(&state).unwrap());
        assert_eq!(closed, first);
        // An open, by the user: the most recent file, and in the session,
        // after the tabs until the webview puts it back in its place.
        assert_eq!(state.lock().unwrap().recent.paths()[0], &a);
        assert_eq!(saved(&config), (vec![shown(&b), shown(&a)], Some(0)));
        show_tabs(&window, &state, vec![id, second], Some(id), &[]).unwrap();
        assert_eq!(saved(&config), (vec![shown(&a), shown(&b)], Some(0)));
    }
}
