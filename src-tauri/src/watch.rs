// Outside changes (planned and decided on 2026-11-12).
//
// Another program may change, move or delete a file open in a tab while it
// is open. The webview asks Rust to check every open document's file
// (`check_files`) about every 2 s, and when the window gains focus
// (src/watch.ts), and to reload a document from its file
// (`reload_document`; document.rs) when the user agrees, or by itself for a
// tab with no unsaved changes.
//
// How it watches: by checking, not by OS notifications. A check looks only
// at the open documents' own files, by the path each has (document.rs). No
// folder is watched, no file is held open between checks, and nothing is
// added to the app's dependencies. A file on a network drive is checked the
// same way.
//
// What a check replies: each document whose file has moved to a new state
// since a reply last named it (`FileChange`).
// - `changed`: the file holds other bytes than the document's `disk`
//   fingerprint, the one Save checks (save.rs): what it was opened, last
//   saved or reloaded with. Once for each new content: the same bytes again
//   aren't, other bytes are, even after a reply said `changed`.
// - `gone`: nothing is at the path, at two looks `AGAIN` apart (100 ms)
//   within the one check: a check that finds nothing looks once more before
//   it replies (decided on 2026-11-17, as VS Code waits before it
//   takes a file for deleted). So an editor that saves by deleting the file
//   and writing it again is not taken for a delete: back at the second
//   look, or with no look in between, that's a change, or nothing. Still
//   missing, the file is gone from that reply on ('Gone, for good', below).
// - `unchanged`: after a reply said `changed` or `gone`, the file holds the
//   document's bytes again.
// A file that's there but can't be read just now (no permission, or locked
// by another program on Windows) isn't reported, at either look: the next
// check tries again. A file holding the document's
// bytes is never reported, whatever its modification time says. A document
// restored with kept unsaved text (keep.rs) is checked like any other, from
// its first check, against what its file held when the text was kept.
//
// What Save would find, only earlier: the same fingerprint, compared the
// same way, at the same path, followed through symlinks as Save's write
// follows it. Save's own check at save time is as it was (S10, S11), and
// still catches a change made after the last check.
//
// Cheap. A check reads each file's metadata (`Stamp`): its length and
// modification time; on Unix also its inode's change time, which every
// write sets, even one that puts the modification time back, and its device
// and inode, its identity, which a file written anew in its place doesn't
// have; on Windows its creation time (the file's index needs a handle of
// its own there, and std's accessor for it isn't stable). Only when that
// differs from the last look does it read the file whole, to take its
// fingerprint. A look is kept for the next check to go by only if the
// file's modification time was `SETTLE` old by then: a file system's times
// are only as fine as it keeps them (2 s on FAT), so a second write within
// the same tick as the look could leave the stamp as it was. A file written
// in the last `SETTLE` is read whole again, at the next check, until it has
// settled. (The inode's change time is compared, not waited on: a write
// that also sets the modification time back, within the same tick of the
// change time as the look before, can go unseen until the stamp next
// changes; Save's check still catches it. A clock set back only makes files
// settle later.) Opening and reloading take a look as they read (`read`),
// so a check of 20 open files that haven't changed lately costs 20 metadata
// reads, the first check included.
//
// Never in the way. `check_files` runs off the main thread, on the async
// runtime's blocking threads, one check at a time (`Checking`): a call made
// while one runs waits for it, then checks. A check holds the documents'
// lock only to note what to look at and to record what it found, never
// while it reads or waits to look again, and never takes a document's turn
// (keep.rs, `Keeping::turn`). So a slow or unanswering drive delays only the
// checks,
// never typing, switching tabs, saving, keeping or closing. Each file is
// opened for reading only, as std opens it, which on Windows shares it for
// reading, writing and deleting, and closed before the reply: another
// program can always write, rename or delete it. Only a regular file is
// read (`read_file`), by a check, a reload or an open: a pipe or a device
// put in its place is refused unread, so it can't leave a read waiting,
// and a reload holding its document's turn with it.
//
// Never the app's own writes. Each document's `Watch` counts the app's own
// writes and reads of its file (`era`). Save and Save As write with the
// documents' lock held throughout, so no check notes or records anything
// while they write; a reload reads its file with the document marked as
// being read, which checks skip. A check that noted a document before one
// of them, so that it may have read the file before or during it, drops
// what it found for that document. After each of them the document counts
// as unchanged, as the webview knows, and no reply says so. A recovery
// restore writes only a file no document has open (recovery.rs), and opens
// it as a new document, which no check noted before.
//
// Before or after. A check's reply and a save's or a reload's can reach the
// webview in either order, whichever came first here, and after one of
// those succeeds nothing is said twice or taken back: the webview can't
// tell what a check found before it, which no longer holds, from what one
// found after it, which does. So each change says how many of its
// document's saves and reloads had succeeded when the check recorded it
// (`FileChange::after`, counted by `Watch::matches`), and the webview,
// which counts their replies, knows which side of each the change is on
// (src/document.ts).
//
// Gone, for good. A file a check found missing at both its looks, or that
// a read of the app's own found missing (a close of a tab with nothing
// unsaved, a reload, a save's check: those count at once, with no second
// look), leaves its tab's text nowhere else, and the webview
// counts that tab as unsaved from then on, whatever comes back at the path
// (src/document.ts; decided on 2026-11-16): only a Save, a
// Save As or a Reload the user agreed to settles it. So each document's
// `Watch` remembers that its file went (`went`), until one of those
// succeeds (`matches`), and a reload that nobody asked for is refused
// while it does (`reload_document`, with `alone`): a tab reloads by itself
// only if its file has stayed there since it was last loaded or saved.
// So is a close that nobody was asked about (`close_document`, with
// `unchanged`): whatever is at the path by then, the document stays open,
// and the webview asks. The check's reply that told it gone may still be
// on its way to the webview then, so both refusals are made here, where
// it is known.
//
// That close is made only if the file, read in the same step, holds the
// document's saved text (decided on 2026-11-17). A file that
// holds other bytes then counts as gone from that read on too: the
// document's text is nowhere else, the close is refused, and the webview
// counts the tab as it does one whose file a read found missing. So no
// close drops a text on what the webview had or hadn't heard when it
// asked for it.
//
// After a read of the app's own found the file missing, or a close was
// refused for it, the next checks say again what they find
// (`Watch::untold`), so the webview's notice follows the file. No look
// and no reply removes the kept copy (document.rs,
// `Documents::remove_copy`).
//
// Reuse check (2026-11-13):
// - tauri-plugin-fs can watch files (its `watch` feature), but the webview
//   gives it the paths, and the webview never names a path, so that a
//   page can't name a file to read.
// - The `notify` crate: on Windows it can watch only a file's folder
//   (ReadDirectoryChangesW), and watching folders is ruled out; it
//   would be a new dependency, and its PollWatcher compares metadata much as
//   this does, but for paths the caller gives it, with a thread of its own.
// - MarkText's packages/desktop (MIT, f3b15b9) watches each open file with
//   chokidar (src/main/filesystem/watcher.ts), which on Linux and Windows
//   means its folder's notifications, or polling. Its renderer
//   (store/editor.ts, LISTEN_FOR_FILE_CHANGE) ignores a change that leaves
//   the text as the tab has it, reloads a tab with no unsaved changes
//   unasked, gives one with unsaved changes a notice with a Reload button,
//   and marks a tab whose file was removed as unsaved, with a notice. That
//   is the behaviour the app follows; no code is lifted, as it is
//   TypeScript in Electron's main process.
// - CodeMirror's own packages are for the webview's half: replacing a
//   document as one undo step is @codemirror/commands' `isolateHistory`.
//   Nothing here.
// The standard library has what this needs: `fs::metadata`, reading a
// file, and save.rs's fingerprint, with libc's flags for opening a file on
// Unix without waiting on a pipe (`open_to_read`).

use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::document::{self, Documents, Reloaded, lock};
use crate::page::Page;
use crate::save::Fingerprint;
use crate::unsaved::{Notices, tell_troubles};

/// How long a file must have been left alone before a look at it is kept
/// for the next check to go by (`Stamp::settled`): FAT's 2 s, the coarsest
/// modification time a file system the app may meet keeps.
const SETTLE: Duration = Duration::from_secs(2);

/// How long a check that found nothing at a document's path waits before
/// it looks again (`check`): only a file missing at both looks is gone. As
/// VS Code waits before it takes a file for deleted, long enough for an
/// editor that saves by deleting the file and writing it again.
const AGAIN: Duration = Duration::from_millis(100);

/// What a check found a document's file holds now (`FileChange`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Disk {
    /// Other bytes than the document's: other than the last reply said, too.
    Changed,
    /// Nothing at its path, at both of a check's looks (`AGAIN`): moved,
    /// renamed or deleted.
    Gone,
    /// The document's bytes again, after a reply said `Changed` or `Gone`.
    Unchanged,
}

/// A document whose file has moved to a new state since a reply last named
/// it, as `{ id, disk, after }`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileChange {
    pub(crate) id: u64,
    pub(crate) disk: Disk,
    /// How many of the document's own saves, Save As and reloads had
    /// succeeded when the check recorded this (`Watch::after`): it is what
    /// the file held after that many, and before the next.
    pub(crate) after: u64,
}

/// What the last reply that named a document said of its file: nothing yet
/// counts as unchanged, as the document's own text came from it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Told {
    #[default]
    Unchanged,
    /// Other bytes: these.
    Changed(Fingerprint),
    Gone,
    /// A read of the app's own found the file other than the replies
    /// said (`Watch::untold`): the next check that finds anything says it,
    /// whatever it is.
    Untold,
}

/// A file's metadata, which a check compares with the last look's to tell
/// whether the file may have changed without reading it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    /// The device and inode, the file's identity, and the inode's change
    /// time, seconds and nanoseconds.
    #[cfg(unix)]
    inode: (u64, u64, i64, i64),
    #[cfg(windows)]
    created: Option<SystemTime>,
}

impl Stamp {
    fn of(metadata: &Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Stamp {
            len: metadata.len(),
            modified: metadata.modified().ok(),
            #[cfg(unix)]
            inode: (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            ),
            #[cfg(windows)]
            created: metadata.created().ok(),
        }
    }

    /// Whether the file's modification time was `SETTLE` old at `looked`,
    /// when its metadata was read: a write since, in a later tick, changes
    /// this stamp. Not if it has none, or one after `looked`, as a network
    /// drive with its clock ahead gives: then it settles once the clock
    /// here passes it.
    fn settled(&self, looked: SystemTime) -> bool {
        self.modified.is_some_and(|modified| {
            looked
                .duration_since(modified)
                .is_ok_and(|age| age >= SETTLE)
        })
    }
}

/// A look at a file that the next check can go by: its stamp, and the
/// fingerprint of what it held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Seen {
    stamp: Stamp,
    held: Fingerprint,
}

/// What a look found at a document's path.
#[derive(Debug)]
enum Sight {
    /// Nothing: no file, or a folder on the way has gone.
    Nothing,
    /// Something it couldn't read: no permission, a file another program
    /// holds without sharing it (Windows), or something not a file.
    Unreadable,
    /// A file, and what it holds; `settled` if the next check can go by it.
    Holds { seen: Seen, settled: bool },
}

/// A document's file as the checks see it (see the top of this file). Every
/// document has one (document.rs).
#[derive(Debug, Default)]
pub(crate) struct Watch {
    /// Raised by each of the app's own writes and reads of the file: a
    /// check that noted the document before drops what it found.
    era: u64,
    /// How many times the app's own write or read has left the file as the
    /// document's (`matches`): each save, Save As and reload that succeeded.
    matched: u64,
    /// Whether a reload is reading the file now: checks skip the document.
    reading: bool,
    /// What the last reply that named the document said.
    told: Told,
    /// The last look the next check can go by.
    seen: Option<Seen>,
    /// Whether the file has gone since the app last wrote or read it whole
    /// (`matches`): a reply told it gone, or a read of the app's own found
    /// it missing (`missed`). No reload nobody asked for is made while it
    /// has (see the top of this file, 'Gone, for good').
    went: bool,
}

impl Watch {
    /// An open or a reload read `held` from the file, whose stamp was
    /// `stamp` before it read it, if it had settled then (`read`): the next
    /// check needn't read it again unless that changes.
    pub(crate) fn read(&mut self, stamp: Option<Stamp>, held: Fingerprint) {
        self.seen = stamp.map(|stamp| Seen { stamp, held });
    }

    /// The app is about to write the file (Save, Save As): a check that
    /// noted the document before drops what it found.
    pub(crate) fn writing(&mut self) {
        self.era += 1;
    }

    /// The file holds the document's bytes, as a save or a reload left it:
    /// it counts as unchanged, and no reply says so. A check that noted the
    /// document before drops what it found.
    pub(crate) fn matches(&mut self) {
        self.era += 1;
        self.matched += 1;
        self.told = Told::Unchanged;
        self.seen = None;
        self.went = false;
    }

    /// Whatever the replies said so far, the next check to find anything
    /// says it again (`missed`): gone, if it finds nothing at both its
    /// looks, as ever.
    fn untold(&mut self) {
        self.told = Told::Untold;
        self.seen = None;
    }

    /// A read of the app's own found nothing at the path, or couldn't
    /// read what is there: a close of a tab with nothing unsaved, a
    /// reload, or a save's check that found the file gone. Or a close of
    /// a tab with nothing unsaved was refused: its read found other bytes
    /// than the document's (`Documents::confirm`), or nothing was read,
    /// because the file had gone before (`Documents::start_look`). The
    /// webview counts the tab as one whose file went from that reply on,
    /// so the file counts as gone here too (`went`), and the next checks
    /// say again what they find (`untold`).
    pub(crate) fn missed(&mut self) {
        self.went = true;
        self.untold();
    }

    /// Whether the file has gone since the app last wrote or read it whole
    /// (`Watch::went`): then no reload nobody asked for is made, and no
    /// close nobody was asked about.
    pub(crate) fn went(&self) -> bool {
        self.went
    }

    /// How many saves, Save As and reloads of the document have succeeded
    /// (`matches`), for a reply to say what it found comes after
    /// (`FileChange::after`).
    pub(crate) fn after(&self) -> u64 {
        self.matched
    }

    /// A reload starts reading the file: checks skip the document until it
    /// stops (`stop_reading`), and a check that noted it before drops what
    /// it found.
    pub(crate) fn start_reading(&mut self) {
        self.era += 1;
        self.reading = true;
    }

    pub(crate) fn stop_reading(&mut self) {
        self.era += 1;
        self.reading = false;
    }

    /// What a check is to look at for document `id`, whose file is at
    /// `path`: nothing while a reload reads it.
    pub(crate) fn due(&self, id: u64, path: &Path) -> Option<Due> {
        (!self.reading).then(|| Due {
            id,
            path: path.to_owned(),
            era: self.era,
            seen: self.seen,
            told_gone: self.told == Told::Gone,
        })
    }

    /// What a check found (`looked`), for a document whose fingerprint is
    /// `disk`: what to reply about it, if anything. Nothing if the app has
    /// written or read the file since the check noted it. A check that
    /// found nothing at the path found it so at both its looks (`check`),
    /// so the file is gone, from now on (`went`).
    pub(crate) fn found(&mut self, looked: Looked, disk: Option<Fingerprint>) -> Option<Disk> {
        if looked.era != self.era || self.reading {
            return None;
        }
        let now = match looked.sight {
            Sight::Unreadable => return None,
            Sight::Nothing => {
                self.seen = None;
                // Whether or not a reply says so again.
                self.went = true;
                Told::Gone
            }
            Sight::Holds { seen, settled } => {
                self.seen = settled.then_some(seen);
                if disk == Some(seen.held) {
                    Told::Unchanged
                } else {
                    Told::Changed(seen.held)
                }
            }
        };
        if std::mem::replace(&mut self.told, now) == now {
            return None;
        }
        Some(match now {
            // `now` is never `Untold`: only `untold` sets that.
            Told::Unchanged | Told::Untold => Disk::Unchanged,
            Told::Changed(_) => Disk::Changed,
            Told::Gone => Disk::Gone,
        })
    }
}

/// A document a check is to look at: its id, its file, the era it noted
/// (`Watch::era`), the last look it can go by, and whether the last reply
/// that named it told its file gone.
pub(crate) struct Due {
    id: u64,
    path: PathBuf,
    era: u64,
    seen: Option<Seen>,
    told_gone: bool,
}

/// What a check found for a document (`Due`).
pub(crate) struct Looked {
    pub(crate) id: u64,
    era: u64,
    sight: Sight,
    /// The file, to look at once more, if the look found nothing at its
    /// path and no reply has told it gone yet (`look_again`).
    again: Option<PathBuf>,
}

impl Due {
    /// Look at the file, with no lock held: its metadata, and, if that
    /// differs from the last look's, the file whole, through `read`.
    fn look(self, read: &impl Fn(&Path) -> io::Result<Vec<u8>>) -> Looked {
        let sight = look(&self.path, self.seen, read);
        // A file already told gone, and still not there, has nothing new
        // to tell: no second look, so a tab left open on a deleted file
        // doesn't make every check wait.
        let again = matches!(sight, Sight::Nothing) && !self.told_gone;
        Looked {
            id: self.id,
            era: self.era,
            sight,
            again: again.then_some(self.path),
        }
    }
}

impl Looked {
    /// Look once more at a file the first look found nothing of (`again`),
    /// with no lock held: what this look finds is what the check found.
    /// Nothing still: the file is gone. A file: it was deleted and written
    /// again, a change like any other, or none. Something that can't be
    /// read: nothing is told, and the next check looks.
    fn look_again(&mut self, read: &impl Fn(&Path) -> io::Result<Vec<u8>>) {
        if let Some(path) = self.again.take() {
            self.sight = look(&path, None, read);
        }
    }
}

/// Whether `error` says nothing is at the path: no file, or a folder on the
/// way gone or replaced by a file.
pub(crate) fn nothing_there(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

/// What is at `path`, following symlinks, as Save's write does. Reads its
/// metadata, and reads it whole through `read` only if that differs from
/// `seen`'s. The metadata is read first, so that a write after it shows in
/// the next look's.
fn look(path: &Path, seen: Option<Seen>, read: &impl Fn(&Path) -> io::Result<Vec<u8>>) -> Sight {
    let looked = SystemTime::now();
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(e) if nothing_there(&e) => return Sight::Nothing,
        Err(_) => return Sight::Unreadable,
    };
    // A folder, a pipe or a device: not read, as a pipe could hang.
    if !metadata.is_file() {
        return Sight::Unreadable;
    }
    let stamp = Stamp::of(&metadata);
    if let Some(seen) = seen
        && seen.stamp == stamp
    {
        return Sight::Holds {
            seen,
            settled: true,
        };
    }
    match read(path) {
        Ok(bytes) => Sight::Holds {
            seen: Seen {
                stamp,
                held: Fingerprint::of(&bytes),
            },
            settled: stamp.settled(looked),
        },
        Err(e) if nothing_there(&e) => Sight::Nothing,
        Err(_) => Sight::Unreadable,
    }
}

/// Read the file at `path` whole, as an open or a reload does
/// (`read_file`), with a look at its metadata first, as a check takes one:
/// its stamp, if the file had settled, for `Watch::read`.
pub(crate) fn read(path: &Path) -> io::Result<(Vec<u8>, Option<Stamp>)> {
    let looked = SystemTime::now();
    let (bytes, metadata) = read_file(path)?;
    let stamp = Some(Stamp::of(&metadata)).filter(|stamp| stamp.settled(looked));
    Ok((bytes, stamp))
}

/// Read the file at `path` whole, following symlinks, as `fs::read` does,
/// but only if it is a regular file, with its metadata as of before the
/// read. Anything else at the path (a folder, a pipe or a device, put
/// there by another program since the document was opened) is refused,
/// unread (`NOT_A_FILE`): a pipe with no writer would leave the read
/// waiting for one, holding the reload's turn (document.rs) or the check,
/// and a device such as /dev/zero would never end.
///
/// Looked at twice. By its path first, so that something else isn't even
/// opened: opening a device can do things of its own, and opening a pipe
/// lets a program waiting to write to it go on. Then by what was opened,
/// in case something else took the file's place in between; on Unix that
/// open doesn't wait for a pipe's writer (`open_to_read`).
pub(crate) fn read_file(path: &Path) -> io::Result<(Vec<u8>, Metadata)> {
    if !fs::metadata(path)?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, NOT_A_FILE));
    }
    document::reached("opening");
    let mut file = open_to_read(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, NOT_A_FILE));
    }
    // Sized by the file's metadata, and grown if it has grown since, as
    // `fs::read` does.
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok((bytes, metadata))
}

/// Why `read_file` refused what is at a path.
pub(crate) const NOT_A_FILE: &str = "not a regular file";

/// Open the file at `path` for reading only, as `File::open` does (on
/// Windows sharing it for reading, writing and deleting). On Unix also
/// with `O_NONBLOCK`, so that a pipe with no writer opens at once instead
/// of waiting for one, and `O_NOCTTY`, so that a terminal is never made the
/// app's. Regular files ignore `O_NONBLOCK` (open(2)), so reading one is as
/// it was. An export reads the images it puts inside its file this way too
/// (export.rs).
pub(crate) fn open_to_read(path: &Path) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(
        &mut options,
        libc::O_NONBLOCK | libc::O_NOCTTY,
    );
    options.open(path)
}

/// One check at a time (`check`), managed by the app (main.rs).
#[derive(Default)]
pub(crate) struct Checking(Mutex<()>);

/// Check every open document's file (see the top of this file), reading
/// files whole through `read` (`fs::read`, or a test's stand-in): the
/// documents whose files have moved to a new state since a reply last named
/// them, in the order they were opened. Waits for a check already running.
///
/// If a look found nothing at a document's path, and no reply has told its
/// file gone, the check waits `AGAIN`, once however many files are missing,
/// and looks at each of those again before it replies: only a file missing
/// at both looks is gone. It waits with no lock held, as it reads, and a
/// document the app writes, reads or closes meanwhile is dropped as ever
/// (`Watch::found`).
#[cfg(test)]
pub(crate) fn check(
    state: &Mutex<Documents>,
    checking: &Checking,
    read: impl Fn(&Path) -> io::Result<Vec<u8>>,
) -> Result<Vec<FileChange>, String> {
    check_for(state, checking, None, read)
}

/// `check`, for a request from `page` (page.rs): a page that has gone
/// checks nothing, so it can't use up a change the page there now is to be
/// told of. One that set off before a page took the documents over looks at
/// the documents it had, and what it finds of them is dropped, as they have
/// gone (`Documents::looked`).
pub(crate) fn check_for(
    state: &Mutex<Documents>,
    checking: &Checking,
    page: Option<Page>,
    read: impl Fn(&Path) -> io::Result<Vec<u8>>,
) -> Result<Vec<FileChange>, String> {
    let _one = checking.0.lock().unwrap_or_else(PoisonError::into_inner);
    let due = {
        let mut documents = lock(state)?;
        if let Some(page) = page {
            documents.for_page(page)?;
        }
        documents.due()
    };
    let mut looked: Vec<Looked> = due.into_iter().map(|due| due.look(&read)).collect();
    if looked.iter().any(|looked| looked.again.is_some()) {
        document::reached("looking again");
        thread::sleep(AGAIN);
        for looked in &mut looked {
            looked.look_again(&read);
        }
    }
    Ok(lock(state)?.looked(looked))
}

/// Check every open document's file for changes made outside the app since
/// it was opened, last saved or reloaded: `[{ id, disk, after }]`, each
/// document whose file has moved to a new state since a reply last named
/// it, `disk` being `"changed"`, `"gone"` or `"unchanged"`, and `after` how
/// many of its saves and reloads had succeeded by then (see the top of
/// this file).
/// Empty if nothing has. Reads only the files the open documents have, and
/// writes nothing. Runs off the main thread, one check at a time.
///
/// Text Rust holds that no keep could write as a page went is tried again
/// here too, as the page checks every few seconds (document.rs,
/// `Documents::write_strays`).
#[tauri::command]
pub async fn check_files<R: Runtime>(
    app: AppHandle<R>,
    page: Page,
) -> Result<Vec<FileChange>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<Documents>>();
        let checked = check_for(
            &state,
            &app.state::<Checking>(),
            Some(page),
            |path: &Path| read_file(path).map(|(bytes, _)| bytes),
        );
        if checked.is_ok() {
            lock(&state)?.write_strays();
            tell_troubles(&state, &app.state::<Mutex<Notices>>());
        }
        checked
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reload document `open_id` from its file (`document::reload_document`):
/// `{ text }`, the file's bytes exactly, as an open gives them. From then
/// on the document holds them as a save would leave it: Save checks the
/// file against them, its images follow them, and it counts as unchanged.
/// Its kept unsaved text stays, written again for what Save checks now: a
/// reload removes none (keep.rs).
///
/// `{ gone }`, with the reason, and nothing changed, if nothing is at the
/// file's path; and, with `alone` (a reload nobody asked for, of a tab
/// with no unsaved changes), if the file has gone at any time since the
/// document was last loaded or saved, whatever is at its path now: the
/// webview then counts the tab as unsaved, and asks. Rejects, saying why
/// and changing nothing, if the file can't be read or isn't UTF-8, or the
/// document is untitled or closed. Runs off the main thread.
#[tauri::command]
pub async fn reload_document<R: Runtime>(
    app: AppHandle<R>,
    open_id: u64,
    alone: bool,
) -> Result<Reloaded, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<Documents>>();
        let reloaded = document::reload_document(&state, open_id, alone);
        // Its copy written again, or the session, may not be writable.
        tell_troubles(&state, &app.state::<Mutex<Notices>>());
        reloaded
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{
        CloseAs, Conflict, Opened, REACHED, TitleBar, Written, answer_offer, forget_document,
        new_document, open_path, reload_document, write_document,
    };
    use crate::keep::{Unsaved, header_of, keep};
    use crate::recovery::Recovery;
    use crate::session::Session;
    use crate::testing::{TWINS, TempDir, listing};
    use std::cell::Cell;
    use std::rc::Rc;
    use std::sync::mpsc;
    use std::time::Instant;

    /// A window whose title nothing looks at.
    struct NoTitle;

    impl TitleBar for NoTitle {
        fn show_title(&self, _: &str) {}
    }

    /// An app, as main.rs manages it: its documents, with their own data in
    /// a folder (kept copies, recovery copies and the session, as keep.rs's
    /// tests have them), and its one check at a time.
    struct App {
        state: Mutex<Documents>,
        checking: Checking,
        data: PathBuf,
    }

    fn start(dir: &TempDir) -> App {
        let data = dir.0.join("data");
        let mut documents = Documents::new(Recovery::at(Some(data.join("recovery"))));
        documents.unsaved = Unsaved::at(Some(data.join("unsaved")));
        documents.session = Session::load(Some(data.join("config")));
        App {
            state: Mutex::new(documents),
            checking: Checking::default(),
            data,
        }
    }

    impl App {
        /// Open `path`, as from the open dialog: its document's id.
        fn open(&self, path: &Path) -> u64 {
            match open_path(&mut self.state.lock().unwrap(), path.to_owned()).unwrap() {
                Opened::Opened { id, .. } => id,
                Opened::AlreadyOpen { id, .. } => panic!("open already, as {id}"),
                Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
            }
        }

        fn check(&self) -> Vec<FileChange> {
            self.check_with(|path: &Path| read_file(path).map(|(bytes, _)| bytes))
        }

        /// A check that reads files whole through `read`.
        fn check_with(&self, read: impl Fn(&Path) -> io::Result<Vec<u8>>) -> Vec<FileChange> {
            check(&self.state, &self.checking, read).unwrap()
        }

        /// A check during which `between` runs once, as another program
        /// would, after a look has found a file missing and before the
        /// check looks again (`check`): its reply, and whether it looked
        /// again at all.
        fn check_between(&self, between: impl FnOnce() + 'static) -> (Vec<FileChange>, bool) {
            let mut between = Some(between);
            let again = Rc::new(Cell::new(false));
            let looked_again = again.clone();
            REACHED.with(|reached| {
                *reached.borrow_mut() = Some(Box::new(move |point| {
                    if point == "looking again"
                        && let Some(between) = between.take()
                    {
                        looked_again.set(true);
                        between();
                    }
                }));
            });
            let checked = self.check();
            REACHED.with(|reached| *reached.borrow_mut() = None);
            (checked, again.get())
        }

        /// Save `text` from document `id` (`save_file`, with no edit number).
        fn save(&self, id: u64, text: &str) -> Written {
            write_document(&NoTitle, &self.state, id, None, text, false, None).unwrap()
        }

        fn save_as(&self, id: u64, target: &Path, text: &str) -> Written {
            let target = Some(target.to_owned());
            write_document(&NoTitle, &self.state, id, target, text, true, None).unwrap()
        }

        /// A reload the user asked for: the text, or why not, a file that
        /// isn't there included.
        fn reload(&self, id: u64) -> Result<String, String> {
            match reload_document(&self.state, id, false)? {
                Reloaded::Text(text) => Ok(text),
                Reloaded::Gone(why) => Err(why),
            }
        }

        /// A reload nobody asked for, as a tab with nothing unsaved makes.
        fn reload_alone(&self, id: u64) -> Result<Reloaded, String> {
            reload_document(&self.state, id, true)
        }

        fn copy_of(&self, id: u64) -> Option<String> {
            self.state.lock().unwrap().copy_of(id)
        }

        /// The copies of kept text in the app's folder, by name.
        fn copies(&self) -> Vec<String> {
            listing(&self.data.join("unsaved"))
                .into_iter()
                .filter(|name| crate::keep::is_copy_name(name))
                .collect()
        }
    }

    fn changed(id: u64) -> FileChange {
        FileChange {
            id,
            disk: Disk::Changed,
            after: 0,
        }
    }

    fn gone(id: u64) -> FileChange {
        FileChange {
            id,
            disk: Disk::Gone,
            after: 0,
        }
    }

    fn unchanged(id: u64) -> FileChange {
        FileChange {
            id,
            disk: Disk::Unchanged,
            after: 0,
        }
    }

    /// A close of a tab with nothing unsaved, which holds `text`.
    fn unasked(text: &str) -> CloseAs {
        CloseAs::Unchanged(text.to_owned())
    }

    /// `change`, as found after `after` of its document's saves and
    /// reloads (`FileChange::after`).
    fn after(after: u64, change: FileChange) -> FileChange {
        FileChange { after, ..change }
    }

    /// A reader standing in for a slow drive (`stopping_at`), with the
    /// channel it says it has stopped on, and the one to send it on with.
    type Stopping<R> = (R, mpsc::Receiver<()>, mpsc::Sender<()>);

    /// A reader standing in for a slow drive: its first read of `at` stops
    /// until `go` is sent, having said on `stopped` that it got there.
    /// Every other read is `fs::read`'s.
    ///
    /// The file is written again first, with the bytes it holds, so that
    /// the next check reads it whole however long the test has taken so
    /// far: a look at a file left alone for `SETTLE` is kept, and the file
    /// isn't read again until its stamp changes. Without it, a busy machine
    /// could leave the check reading nothing, and `stopped` never told.
    fn stopping_at(at: &Path) -> Stopping<impl Fn(&Path) -> io::Result<Vec<u8>> + Send> {
        fs::write(at, fs::read(at).unwrap()).unwrap();
        let (stopped_tx, stopped) = mpsc::channel();
        let (go, go_rx) = mpsc::channel::<()>();
        let at = at.to_owned();
        let first = Cell::new(true);
        let read = move |path: &Path| {
            if path == at && first.replace(false) {
                stopped_tx.send(()).unwrap();
                go_rx.recv().unwrap();
            }
            fs::read(path)
        };
        (read, stopped, go)
    }

    /// The file at `path` as if left alone for an hour: its modification
    /// time set that far back, so that a look at it is kept
    /// (`Stamp::settled`). Not by waiting: the clock may be set back
    /// meanwhile (WSL's is, now and then, by half a second or so).
    fn left_alone(path: &Path) {
        let then = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(then)
            .unwrap();
    }

    /// The 5 MB file (bench/gen-large.mjs), as save_fixtures.rs's S17 makes
    /// it, at `path`.
    fn five_mb(path: &Path, seed: Option<&str>) -> PathBuf {
        let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("../bench/gen-large.mjs");
        let mut command = std::process::Command::new("node");
        command.arg(generator).arg("--out").arg(path);
        if let Some(seed) = seed {
            command.arg("--seed").arg(seed);
        }
        let output = crate::testing::output(&mut command)
            .expect("the 5 MB file needs Node, to run bench/gen-large.mjs");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        path.to_owned()
    }

    /// Changed, changed again (the same length), then put back: each told
    /// once, with nothing between them.
    #[test]
    fn a_change_another_and_putting_it_back_are_each_told_once() {
        let dir = TempDir::new("watch-changes");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "as opened\n").unwrap();
        let id = app.open(&a);
        assert_eq!(app.check(), []);
        fs::write(&a, "changed 1\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.check(), []);
        fs::write(&a, "changed 2\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        fs::write(&a, "as opened\n").unwrap();
        assert_eq!(app.check(), [unchanged(id)]);
        assert_eq!(app.check(), []);
        // Changed again, to bytes told of before: a new state since the
        // last reply, so told again.
        fs::write(&a, "changed 2\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.check(), []);
    }

    /// The same bytes written again, which gives a newer modification time,
    /// and a file touched: nothing told, though both are read whole again.
    #[test]
    fn the_same_bytes_written_again_or_touched_are_not_told() {
        let dir = TempDir::new("watch-same");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "as opened\n").unwrap();
        let id = app.open(&a);
        let reads = Cell::new(0);
        let counted = |path: &Path| {
            reads.set(reads.get() + 1);
            fs::read(path)
        };
        fs::write(&a, "as opened\n").unwrap();
        assert_eq!(app.check_with(counted), []);
        let later = SystemTime::now() + Duration::from_secs(60);
        fs::File::options()
            .write(true)
            .open(&a)
            .unwrap()
            .set_modified(later)
            .unwrap();
        assert_eq!(app.check_with(counted), []);
        assert_eq!(reads.get(), 2);
        // Changed, then put back with a time far off: told, both times.
        fs::write(&a, "changed\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        fs::write(&a, "as opened\n").unwrap();
        let earlier = SystemTime::UNIX_EPOCH + Duration::from_secs(86_400);
        fs::File::options()
            .write(true)
            .open(&a)
            .unwrap()
            .set_modified(earlier)
            .unwrap();
        assert_eq!(app.check(), [unchanged(id)]);
        assert_eq!(app.check(), []);
    }

    /// Deleted: gone at the first check to find it missing, which looks
    /// twice, `AGAIN` apart, before it says so, and nothing after: a check
    /// of a file already told gone looks once, and doesn't wait. Back with
    /// its bytes, unchanged; back with others, changed.
    #[test]
    fn a_file_deleted_is_gone_at_the_check_that_misses_it_twice() {
        let dir = TempDir::new("watch-deleted");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "as opened\n").unwrap();
        let id = app.open(&a);
        fs::remove_file(&a).unwrap();
        let before = Instant::now();
        assert_eq!(app.check_between(|| ()), (vec![gone(id)], true));
        assert!(before.elapsed() >= AGAIN, "{:?}", before.elapsed());
        assert_eq!(app.check_between(|| ()), (vec![], false));
        assert_eq!(app.check(), []);
        fs::write(&a, "as opened\n").unwrap();
        assert_eq!(app.check(), [unchanged(id)]);
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [gone(id)]);
        fs::write(&a, "back, but other\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.check_between(|| ()), (vec![], false));
    }

    /// A check that finds some files missing, of several, tells the others
    /// as it found them at its first look, and looks again only at the
    /// missing ones: each is gone only if it is still missing then.
    #[test]
    fn a_check_looks_again_only_at_the_files_it_missed() {
        let dir = TempDir::new("watch-again");
        let app = start(&dir);
        let [a, b, c, d] = ["a.md", "b.md", "c.md", "d.md"].map(|name| dir.0.join(name));
        for path in [&a, &b, &c, &d] {
            fs::write(path, "as opened\n").unwrap();
        }
        let [first, second, third, _] = [&a, &b, &c, &d].map(|path| app.open(path));
        fs::write(&a, "changed\n").unwrap();
        fs::remove_file(&b).unwrap();
        fs::remove_file(&c).unwrap();
        let (back, late) = (c.clone(), a.clone());
        let (checked, again) = app.check_between(move || {
            fs::write(&back, "written again\n").unwrap();
            // Not looked at again: the next check tells this.
            fs::write(&late, "changed after the look\n").unwrap();
        });
        assert!(again);
        assert_eq!(checked, [changed(first), gone(second), changed(third)]);
        assert_eq!(app.check(), [changed(first)]);
    }

    /// Deleted and written again between two checks, as editors that save
    /// by replacing the file do: changed, or nothing if the bytes are the
    /// same. And a check whose first look finds nothing, and its second
    /// the file again, tells what the second found: never gone.
    #[test]
    fn a_file_deleted_and_written_again_is_a_change_or_nothing() {
        let dir = TempDir::new("watch-replaced");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let first = app.open(&a);
        let second = app.open(&b);
        fs::remove_file(&a).unwrap();
        fs::write(&a, "A, replaced\n").unwrap();
        fs::remove_file(&b).unwrap();
        fs::write(&b, "B\n").unwrap();
        assert_eq!(app.check(), [changed(first)]);
        assert_eq!(app.check(), []);
        fs::remove_file(&b).unwrap();
        let back = b.clone();
        let checked = app.check_between(move || fs::write(&back, "B\n").unwrap());
        assert_eq!(checked, (vec![], true));
        assert_eq!(app.check(), []);
        fs::remove_file(&b).unwrap();
        let back = b.clone();
        let checked = app.check_between(move || fs::write(&back, "B, replaced\n").unwrap());
        assert_eq!(checked, (vec![changed(second)], true));
        assert_eq!(app.check(), []);
        // Never gone: it reloads by itself.
        assert_eq!(
            app.reload_alone(second),
            Ok(Reloaded::Text("B, replaced\n".into()))
        );
    }

    /// Renamed away, or its folder moved: gone. Renamed back: unchanged.
    #[test]
    fn a_file_moved_away_is_gone() {
        let dir = TempDir::new("watch-moved");
        let app = start(&dir);
        let a = dir.0.join("notes/a.md");
        fs::create_dir_all(dir.0.join("notes")).unwrap();
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        fs::rename(&a, dir.0.join("notes/elsewhere.md")).unwrap();
        assert_eq!(app.check(), [gone(id)]);
        fs::rename(dir.0.join("notes/elsewhere.md"), &a).unwrap();
        assert_eq!(app.check(), [unchanged(id)]);
        fs::rename(dir.0.join("notes"), dir.0.join("moved")).unwrap();
        assert_eq!(app.check(), [gone(id)]);
        assert_eq!(app.check(), []);
    }

    /// A file that can't be read (mode 000): nothing told, then told once it
    /// can be read again. And one missing at a check's first look that
    /// can't be read at its second isn't gone.
    #[cfg(unix)]
    #[test]
    fn a_file_that_cant_be_read_is_told_once_it_can() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("watch-unreadable");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        fs::write(&a, "changed\n").unwrap();
        fs::set_permissions(&a, fs::Permissions::from_mode(0o000)).unwrap();
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        fs::set_permissions(&a, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.check(), []);
        // Nothing at the first look, unreadable at the second: nothing is
        // told, and it hasn't gone, so once it can be read it is a change
        // like any other, and reloads by itself.
        fs::remove_file(&a).unwrap();
        let back = a.clone();
        let checked = app.check_between(move || {
            fs::write(&back, "A, written again\n").unwrap();
            fs::set_permissions(&back, fs::Permissions::from_mode(0o000)).unwrap();
        });
        assert_eq!(checked, (vec![], true));
        assert_eq!(app.check(), []);
        fs::set_permissions(&a, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(
            app.reload_alone(id),
            Ok(Reloaded::Text("A, written again\n".into()))
        );
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [after(1, gone(id))]);

        // A file in a folder that can't be searched: its metadata can't be
        // read either. Never gone; told once the folder opens again.
        let locked = dir.0.join("locked");
        fs::create_dir(&locked).unwrap();
        let b = locked.join("b.md");
        fs::write(&b, "B\n").unwrap();
        let other = app.open(&b);
        fs::write(&b, "B, changed\n").unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(app.check(), [changed(other)]);
    }

    /// Save and Save As, each with a check stopped in its read of the file
    /// (noted before the write, read after it) and a check started while
    /// the save writes: none tells of the app's own write, nor does the
    /// check after.
    #[test]
    fn the_apps_own_saves_are_not_told() {
        let dir = TempDir::new("watch-saves");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let c = dir.0.join("c.md");
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let first = app.open(&a);
        let second = app.open(&b);

        // Save, with a check stopped in its read of the file.
        let (read, stopped, go) = stopping_at(&a);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            assert!(app.save(first, "A, saved\n").is_ok());
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(app.check(), []);

        // Save, with a check started as it writes: it waits for the
        // documents' lock, which the save holds as it writes.
        let (start_check, started) = mpsc::channel::<()>();
        let app = &app;
        thread::scope(|scope| {
            let checked = scope.spawn(move || {
                started.recv().unwrap();
                app.check()
            });
            REACHED.with(|reached| {
                *reached.borrow_mut() = Some(Box::new(move |point| {
                    if point == "writing" {
                        start_check.send(()).unwrap();
                        thread::sleep(Duration::from_millis(50));
                    }
                }));
            });
            assert!(app.save(first, "A, saved again\n").is_ok());
            REACHED.with(|reached| *reached.borrow_mut() = None);
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(app.check(), []);

        // Save As to another file, with a check stopped in its read of the
        // file it had.
        let (read, stopped, go) = stopping_at(&b);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            fs::write(&b, "B, changed outside\n").unwrap();
            assert!(app.save_as(second, &c, "C\n").is_ok());
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(app.check(), []);
        // Its new file is the one checked from now on.
        fs::write(&c, "C, changed outside\n").unwrap();
        assert_eq!(app.check(), [after(1, changed(second))]);

        // A save over a change the user agreed to write over: told before,
        // not after.
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [after(2, changed(first))]);
        assert_eq!(app.save(first, "mine\n"), Err(Conflict::Changed));
        let agreed = write_document(&NoTitle, &app.state, first, None, "mine\n", true, None);
        assert!(agreed.unwrap().is_ok());
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
    }

    /// Another copy of the app writing the file while a save writes it
    /// (recovery.rs, "The locks guard each copy"): the save ends with the
    /// file holding part of each, here as long as what it wrote, and with
    /// the save's own write the last, so its stamp is the one the save
    /// left. A reader giving those bytes stands in for such a file. The
    /// check after a save goes by no earlier look, so it reads the file
    /// whole, and tells of it as of any outside change.
    #[test]
    fn a_file_left_holding_other_bytes_than_a_save_wrote_is_told() {
        let dir = TempDir::new("watch-mixed");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        // Left alone, so the open's look is kept, and the check goes by it.
        left_alone(&a);
        let id = app.open(&a);
        let unread = |_: &Path| -> io::Result<Vec<u8>> { panic!("read whole, unchanged") };
        assert_eq!(app.check_with(unread), []);

        assert!(app.save(id, "BBBBBBBB\n").is_ok());
        let mixed = |_: &Path| Ok(b"OOOOBBBB\n".to_vec());
        assert_eq!(app.check_with(mixed), [after(1, changed(id))]);
    }

    /// Each change says how many of its document's saves, Save As and
    /// reloads had succeeded when the check recorded it, so the webview can
    /// tell what a check found before one of them from what it found after
    /// (src/document.ts). A save that was refused, a reload that failed and
    /// another document's saves don't count.
    #[test]
    fn a_change_says_how_many_saves_and_reloads_it_comes_after() {
        let dir = TempDir::new("watch-after");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let c = dir.0.join("c.md");
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let first = app.open(&a);
        let second = app.open(&b);

        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [after(0, changed(first))]);
        // Refused: no save yet.
        assert_eq!(app.save(first, "mine\n"), Err(Conflict::Changed));
        fs::write(&a, "A, changed again\n").unwrap();
        assert_eq!(app.check(), [after(0, changed(first))]);
        // A reload is one.
        assert_eq!(app.reload(first).unwrap(), "A, changed again\n");
        fs::write(&a, "A, a third time\n").unwrap();
        assert_eq!(app.check(), [after(1, changed(first))]);
        // A reload that fails isn't.
        fs::write(&a, [0xff]).unwrap();
        assert!(app.reload(first).is_err());
        assert_eq!(app.check(), [after(1, changed(first))]);
        // A save the user agreed to is the second.
        assert_eq!(app.save(first, "mine\n"), Err(Conflict::Changed));
        let agreed = write_document(&NoTitle, &app.state, first, None, "mine\n", true, None);
        assert!(agreed.unwrap().is_ok());
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [after(2, gone(first))]);
        fs::write(&a, "mine\n").unwrap();
        assert_eq!(app.check(), [after(2, unchanged(first))]);
        // A Save As is the third, and the other document has had none.
        assert!(app.save_as(first, &c, "mine, elsewhere\n").is_ok());
        fs::write(&c, "C, changed outside\n").unwrap();
        fs::write(&b, "B, changed outside\n").unwrap();
        assert_eq!(
            app.check(),
            [after(3, changed(first)), after(0, changed(second))]
        );

        // A check that noted the document before a save, and read its file
        // after it, tells nothing; the next tells what was changed after
        // the save, as after it.
        assert_eq!(app.save(second, "B 2\n"), Err(Conflict::Changed));
        let (read, stopped, go) = stopping_at(&b);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            let agreed = write_document(&NoTitle, &app.state, second, None, "B 2\n", true, None);
            assert!(agreed.unwrap().is_ok());
            fs::write(&b, "B, changed after the save\n").unwrap();
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(app.check(), [after(1, changed(second))]);
    }

    /// Whether `reply` says the file has gone (`Reloaded::Gone`).
    fn says_gone(reply: &Result<Reloaded, String>) -> bool {
        matches!(reply, Ok(Reloaded::Gone(_)))
    }

    /// A reload nobody asked for is made only while the file has stayed
    /// there since the document was last loaded or saved. Once the checks
    /// have told it gone, whatever comes back at its path is the user's to
    /// settle: the reload is refused, reading nothing and changing
    /// nothing, until a reload the user asked for, or a save, has made the
    /// file the document's again.
    #[test]
    fn a_reload_nobody_asked_for_is_refused_once_the_file_has_gone() {
        let dir = TempDir::new("watch-alone-gone");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        // There all along: it reloads by itself.
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(
            app.reload_alone(id),
            Ok(Reloaded::Text("A, changed outside\n".into()))
        );
        assert_eq!(
            keep(&app.state, id, 1, b"A, changed outside\n", false),
            Ok(true)
        );
        let copy = fs::read(app.data.join("unsaved").join(app.copy_of(id).unwrap())).unwrap();

        // Told gone, and other bytes there since: not by itself.
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [after(1, gone(id))]);
        fs::write(&a, "someone else's\n").unwrap();
        assert!(says_gone(&app.reload_alone(id)));
        // Nothing has changed: what Save checks, and the copy.
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Changed));
        let name = app.copy_of(id).unwrap();
        assert_eq!(fs::read(app.data.join("unsaved").join(name)).unwrap(), copy);
        // Nor once a reply has said what is there now, nor with the
        // document's own bytes back.
        assert_eq!(app.check(), [after(1, changed(id))]);
        assert!(says_gone(&app.reload_alone(id)));
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [after(1, unchanged(id))]);
        fs::write(&a, "someone else's, again\n").unwrap();
        assert_eq!(app.check(), [after(1, changed(id))]);
        assert!(says_gone(&app.reload_alone(id)));

        // The user's Reload settles it: from then on the file is the
        // document's, and it reloads by itself again.
        assert_eq!(app.reload(id).unwrap(), "someone else's, again\n");
        fs::write(&a, "a third hand\n").unwrap();
        assert_eq!(app.check(), [after(2, changed(id))]);
        assert_eq!(
            app.reload_alone(id),
            Ok(Reloaded::Text("a third hand\n".into()))
        );

        // A save the user agreed to settles it too.
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [after(3, gone(id))]);
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Deleted));
        let agreed = write_document(&NoTitle, &app.state, id, None, "mine\n", true, None);
        assert!(agreed.unwrap().is_ok());
        fs::write(&a, "a fourth hand\n").unwrap();
        assert_eq!(app.check(), [after(4, changed(id))]);
        assert_eq!(
            app.reload_alone(id),
            Ok(Reloaded::Text("a fourth hand\n".into()))
        );
    }

    /// A file missing at a check's first look and back at its second,
    /// `AGAIN` later, as an editor that saves by deleting and writing
    /// again leaves it, hasn't gone: it is a change, and the document
    /// reloads by itself. One still missing at the second look has gone,
    /// at that check: whatever is at its path by the next check, nothing
    /// reloads unasked (decided on 2026-11-17).
    #[test]
    fn a_file_missing_at_one_look_only_still_reloads_by_itself() {
        let dir = TempDir::new("watch-alone-once");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        fs::remove_file(&a).unwrap();
        let back = a.clone();
        let checked = app.check_between(move || fs::write(&back, "A, written again\n").unwrap());
        assert_eq!(checked, (vec![changed(id)], true));
        assert_eq!(
            app.reload_alone(id),
            Ok(Reloaded::Text("A, written again\n".into()))
        );

        // Missing at both looks of one check: gone, though other bytes
        // are back by the next check.
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [after(1, gone(id))]);
        fs::write(&a, "someone else's\n").unwrap();
        assert_eq!(app.check(), [after(1, changed(id))]);
        assert!(says_gone(&app.reload_alone(id)));
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Changed));
    }

    /// A close nobody was asked about is made only while the file has
    /// stayed there since the document was last loaded or saved, as a
    /// reload nobody asked for is. Once a check has told it gone, in a
    /// reply the webview may not have heard yet, or a read of the app's
    /// own has found it missing, the document stays open whatever is at
    /// its path by then: other bytes, or its own again. Nothing is read,
    /// its copy stays, and the next check says again what it finds. A
    /// reload the user asked for, or a save, settles it.
    #[test]
    fn a_close_nobody_was_asked_about_is_refused_once_the_file_has_gone() {
        let dir = TempDir::new("watch-close-gone");
        let app = start(&dir);
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let id = app.open(&a);
        let close = |id, text| forget_document(&NoTitle, &app.state, id, unasked(text));
        assert_eq!(keep(&app.state, id, 1, b"A\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let still_open = |app: &App| {
            assert_eq!(app.copies(), std::slice::from_ref(&copy));
            assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
            assert!(app.state.lock().unwrap().file_of(id).is_ok());
        };

        // Told gone, and other bytes there since.
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [gone(id)]);
        fs::write(&a, "someone else's\n").unwrap();
        assert_eq!(close(id, "A\n"), Ok(false));
        still_open(&app);
        // Nor once a reply has said what is there now.
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(close(id, "A\n"), Ok(false));
        still_open(&app);
        // Nor with the document's own bytes back: said again each time.
        fs::write(&a, "A\n").unwrap();
        assert_eq!(close(id, "A\n"), Ok(false));
        still_open(&app);
        assert_eq!(app.check(), [unchanged(id)]);
        assert_eq!(close(id, "A\n"), Ok(false));
        assert_eq!(app.check(), [unchanged(id)]);
        // Still gone: said again too, though the last reply said the same.
        fs::remove_file(&a).unwrap();
        assert_eq!(app.check(), [gone(id)]);
        assert_eq!(close(id, "A\n"), Ok(false));
        still_open(&app);
        assert_eq!(app.check(), [gone(id)]);
        // What Save checks is still what the document was opened with.
        fs::write(&a, "someone else's, again\n").unwrap();
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Changed));

        // The user's Reload settles it: the file is the document's again,
        // and it closes as any document whose file holds its text.
        assert_eq!(app.reload(id).unwrap(), "someone else's, again\n");
        assert_eq!(close(id, "someone else's, again\n"), Ok(true));
        assert!(app.state.lock().unwrap().file_of(id).is_err());
        assert_eq!(app.copies(), Vec::<String>::new());

        // Found missing by a read of the app's own, with no check having
        // said so: a save's check here.
        let other = app.open(&b);
        fs::remove_file(&b).unwrap();
        assert_eq!(app.save(other, "mine\n"), Err(Conflict::Deleted));
        fs::write(&b, "someone else's\n").unwrap();
        assert_eq!(close(other, "B\n"), Ok(false));
        assert!(app.state.lock().unwrap().file_of(other).is_ok());
        assert_eq!(app.check(), [changed(other)]);
        // A save the user agreed to settles it too, once Save has asked
        // about the file as it is now.
        assert_eq!(app.save(other, "mine\n"), Err(Conflict::Changed));
        let agreed = write_document(&NoTitle, &app.state, other, None, "mine\n", true, None);
        assert!(agreed.unwrap().is_ok());
        assert_eq!(close(other, "mine\n"), Ok(true));
    }

    /// A reload that finds nothing at the path says so apart from an
    /// error, and changes nothing. The file counts as gone from then on,
    /// with no check having said so, and the next checks say again what
    /// they find, though the last reply said the same.
    #[test]
    fn a_reload_that_finds_nothing_says_gone_and_the_checks_say_again() {
        let dir = TempDir::new("watch-reload-gone");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        fs::remove_file(&a).unwrap();
        // By itself, or asked for.
        let reply = app.reload_alone(id);
        assert!(says_gone(&reply), "{reply:?}");
        let reply = reload_document(&app.state, id, false);
        let Ok(Reloaded::Gone(why)) = &reply else {
            panic!("{reply:?}");
        };
        assert!(
            why.contains("wasn't reloaded, and nothing was changed"),
            "{why}"
        );
        // The same bytes back: told again, and not reloaded unasked.
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert!(says_gone(&app.reload_alone(id)));
        // Still what it was opened with, as Save checks.
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Changed));
        assert_eq!(app.reload(id).unwrap(), "A, changed outside\n");
        assert_eq!(app.check(), []);
    }

    /// A save's check that finds the file gone, and a close of a document
    /// with nothing unsaved that does, count it as gone too, with no check
    /// having said so: nothing reloads unasked after either, and the next
    /// checks say what they find.
    #[test]
    fn a_save_or_a_close_that_finds_the_file_gone_counts_it_as_gone() {
        let dir = TempDir::new("watch-missed");
        let app = start(&dir);
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let saved = app.open(&a);
        let closed = app.open(&b);

        fs::remove_file(&a).unwrap();
        assert_eq!(app.save(saved, "mine\n"), Err(Conflict::Deleted));
        fs::remove_file(&b).unwrap();
        assert_eq!(
            forget_document(&NoTitle, &app.state, closed, unasked("B\n")),
            Ok(false)
        );

        // Back as they were: said, since the webview has them as gone.
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        assert_eq!(app.check(), [unchanged(saved), unchanged(closed)]);
        // Changed since: nothing reloads by itself.
        fs::write(&a, "A, someone else's\n").unwrap();
        fs::write(&b, "B, someone else's\n").unwrap();
        assert_eq!(app.check(), [changed(saved), changed(closed)]);
        assert!(says_gone(&app.reload_alone(saved)));
        assert!(says_gone(&app.reload_alone(closed)));
        assert_eq!(app.reload(closed).unwrap(), "B, someone else's\n");
    }

    /// A document closed as having nothing unsaved has its file read
    /// first. If the file has gone or can't be read, it stays open, with
    /// its copy, every command still takes it, and the next checks say
    /// again what they find; it then stays open until a reload the user
    /// asked for, or a save, settles it. If the file holds its saved
    /// text, it closes, and its kept copy goes with it. If the file holds
    /// other bytes, it stays open too, with its copy, whether or not a
    /// check has told of them: nothing reloads it unasked from then on,
    /// and it closes once the user's Reload or Save has settled it.
    #[test]
    fn a_close_with_nothing_unsaved_reads_the_file_first() {
        let dir = TempDir::new("watch-close-unchanged");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        let close = || forget_document(&NoTitle, &app.state, id, unasked("A\n"));
        // Kept, though it has nothing unsaved: its file may have gone.
        assert_eq!(keep(&app.state, id, 1, b"A\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let still_open = |app: &App| {
            assert_eq!(app.copies(), std::slice::from_ref(&copy));
            assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
            assert!(app.state.lock().unwrap().file_of(id).is_ok());
        };

        // Gone, with no check having said so.
        fs::remove_file(&a).unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        assert_eq!(app.check(), [gone(id)]);

        // A folder in its place: it can't be read.
        fs::create_dir(&a).unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        fs::remove_dir(&a).unwrap();

        // Back as the document has it: it has gone since the document
        // was loaded, so it stays open still, until the user's Reload.
        fs::write(&a, "A\n").unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        assert_eq!(app.reload(id).unwrap(), "A\n");
        // As the document has it: closed, and the copy gone with it.
        assert_eq!(close(), Ok(true));
        assert_eq!(app.copies(), Vec::<String>::new());
        assert!(app.state.lock().unwrap().file_of(id).is_err());
        assert!(close().is_err());

        // An untitled document's saved text is the empty document: there
        // is no file to read, and it closes only if its tab is empty.
        let untitled = new_document(&app.state).unwrap();
        assert_eq!(keep(&app.state, untitled, 2, b"typed\n", false), Ok(true));
        assert_eq!(app.copies().len(), 1);
        assert_eq!(
            forget_document(&NoTitle, &app.state, untitled, unasked("typed\n")),
            Ok(false)
        );
        assert_eq!(app.copies().len(), 1);
        assert_eq!(keep(&app.state, untitled, 3, b"", false), Ok(true));
        assert_eq!(
            forget_document(&NoTitle, &app.state, untitled, unasked("")),
            Ok(true)
        );
        assert_eq!(app.copies(), Vec::<String>::new());

        // Other bytes in the file, which no check has told of: nothing
        // was read that holds the document's text, so it stays open, with
        // its copy as it was, still its file's.
        let b = dir.0.join("b.md");
        fs::write(&b, "B\n").unwrap();
        let other = app.open(&b);
        let close = || forget_document(&NoTitle, &app.state, other, unasked("B\n"));
        assert_eq!(keep(&app.state, other, 1, b"B\n", false), Ok(true));
        let copy = app.copy_of(other).unwrap();
        let unsaved = app.data.join("unsaved");
        let still_open = |app: &App| {
            assert_eq!(app.copies(), std::slice::from_ref(&copy));
            assert_eq!(app.copy_of(other).as_deref(), Some(&*copy));
            assert!(app.state.lock().unwrap().file_of(other).is_ok());
            assert_eq!(
                header_of(&unsaved, &copy).map(|(bound, _)| bound),
                Some(true)
            );
            assert!(fs::read(unsaved.join(&copy)).unwrap().ends_with(b"B\n"));
        };
        fs::write(&b, "B, changed outside\n").unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        // The check says what is there, and nothing reloads it unasked.
        assert_eq!(app.check(), [changed(other)]);
        assert!(says_gone(&app.reload_alone(other)));
        // Nor once a check has told of the other bytes, nor with other
        // bytes of the same length.
        assert_eq!(close(), Ok(false));
        fs::write(&b, "b\n").unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        // The document's own bytes again: it has counted as gone since
        // the first refusal, so the user settles it.
        fs::write(&b, "B\n").unwrap();
        assert_eq!(close(), Ok(false));
        still_open(&app);
        assert_eq!(app.reload(other).unwrap(), "B\n");
        assert_eq!(close(), Ok(true));
        assert!(app.state.lock().unwrap().file_of(other).is_err());
        assert_eq!(app.copies(), Vec::<String>::new());
    }

    /// No check tells of a file changed to another text of the same length
    /// and checksum (`TWINS`): a check goes by what Save checks. The close
    /// of a tab with nothing unsaved goes by the bytes, so it is refused
    /// all the same, and from then on the file counts as gone: nothing
    /// reloads it unasked, and the checks say what they find. With the
    /// tab's own text in the file, read then, the document closes.
    #[test]
    fn a_close_nobody_was_asked_about_compares_the_bytes_no_check_can_tell_apart() {
        let dir = TempDir::new("watch-close-twins");
        let app = start(&dir);
        let [mine, theirs] = TWINS;
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, mine).unwrap();
        fs::write(&b, mine).unwrap();
        let id = app.open(&a);
        let other = app.open(&b);
        let close = |id, text| forget_document(&NoTitle, &app.state, id, unasked(text));

        fs::write(&a, theirs).unwrap();
        assert_eq!(app.check(), []);
        assert_eq!(close(id, mine), Ok(false));
        assert!(app.state.lock().unwrap().file_of(id).is_ok());
        assert!(says_gone(&app.reload_alone(id)));
        assert_eq!(app.check(), [unchanged(id)]);
        assert_eq!(fs::read(&a).unwrap(), theirs.as_bytes());
        // The user's Reload brings the other text, and it closes on that.
        assert_eq!(app.reload(id).unwrap(), theirs);
        assert_eq!(close(id, mine), Ok(false));
        assert_eq!(app.reload(id).unwrap(), theirs);
        assert_eq!(close(id, theirs), Ok(true));

        // A tab that holds other text than its file, whatever the webview
        // took it for, stays too: the text compared is the tab's.
        assert_eq!(close(other, theirs), Ok(false));
        assert!(app.state.lock().unwrap().file_of(other).is_ok());
        assert_eq!(fs::read(&b).unwrap(), mine.as_bytes());
    }

    /// A close that reads the file takes the document's turn first, as a
    /// reload does, and reads with no lock held: a check goes on meanwhile,
    /// and tells nothing of the document, and a keep waits for the close,
    /// and is then refused.
    #[test]
    fn a_close_reading_holds_the_documents_turn_and_no_lock() {
        let dir = TempDir::new("watch-close-turn");
        let app = start(&dir);
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let id = app.open(&a);
        let other = app.open(&b);
        let app = &app;
        let (start, started) = mpsc::channel::<()>();
        thread::scope(|scope| {
            let meanwhile = scope.spawn(move || {
                started.recv().unwrap();
                fs::write(&b, "B, changed outside\n").unwrap();
                let checked = app.check();
                (checked, keep(&app.state, id, 1, b"typed\n", false))
            });
            REACHED.with(|reached| {
                *reached.borrow_mut() = Some(Box::new(move |point| {
                    if point == "confirming" {
                        start.send(()).unwrap();
                        thread::sleep(Duration::from_millis(100));
                    }
                }));
            });
            let closed = forget_document(&NoTitle, &app.state, id, unasked("A\n"));
            REACHED.with(|reached| *reached.borrow_mut() = None);
            assert_eq!(closed, Ok(true));
            let (checked, kept) = meanwhile.join().unwrap();
            assert_eq!(checked, [changed(other)]);
            assert!(kept.is_err(), "{kept:?}");
        });
        assert_eq!(app.copies(), Vec::<String>::new());
    }

    /// A document no tab shows is closed with its kept copy left where it
    /// is, marked loose: nobody was asked about its text.
    #[test]
    fn a_close_of_a_document_no_tab_shows_leaves_its_copy() {
        let dir = TempDir::new("watch-close-leave");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let unsaved = app.data.join("unsaved");
        assert_eq!(
            header_of(&unsaved, &copy).map(|(bound, _)| bound),
            Some(true)
        );
        assert_eq!(
            forget_document(&NoTitle, &app.state, id, CloseAs::Leave),
            Ok(true)
        );
        assert!(app.state.lock().unwrap().file_of(id).is_err());
        assert_eq!(app.copies(), std::slice::from_ref(&copy));
        assert_eq!(
            header_of(&unsaved, &copy).map(|(bound, _)| bound),
            Some(false)
        );
        assert!(fs::read(unsaved.join(&copy)).unwrap().ends_with(b"typed\n"));
    }

    /// A recovery copy restored over the file a document had, with a check
    /// stopped in its read of it: the document is closed first (a copy is
    /// restored only over a file no document has open), and the restore
    /// opens a new one, which no check noted. Nothing is told, by that
    /// check or the next.
    #[test]
    fn a_recovery_restore_is_not_told() {
        // Copies are locked and looked at again: no process may start
        // meanwhile (testing.rs).
        let _quiet = crate::testing::no_spawns();
        let dir = TempDir::new("watch-restore");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A, part-written\n").unwrap();
        // A save the app didn't finish left a copy of what A held before.
        drop(
            app.state
                .lock()
                .unwrap()
                .recovery
                .keep(&a, b"A before the save\n")
                .unwrap(),
        );
        let id = app.open(&a);
        let offer = app.state.lock().unwrap().recovery.offers(None).unwrap()[0].id;
        let (read, stopped, go) = stopping_at(&a);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            forget_document(&NoTitle, &app.state, id, CloseAs::Discard).unwrap();
            let restored = answer_offer(&mut app.state.lock().unwrap(), offer, true);
            assert!(matches!(restored, Ok(Some(Opened::Opened { .. }))));
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(fs::read(&a).unwrap(), b"A before the save\n");
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
    }

    /// A reload, with a check stopped in its read of the file, and a check
    /// made while the reload reads, which skips the document: nothing told.
    #[test]
    fn a_reload_is_not_told() {
        let dir = TempDir::new("watch-reload-told");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        let (read, stopped, go) = stopping_at(&a);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            fs::write(&a, "A, changed outside\n").unwrap();
            assert_eq!(app.reload(id).unwrap(), "A, changed outside\n");
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
        });
        assert_eq!(app.check(), []);

        // A check while the reload reads: it waits for nothing, and looks
        // at no file of that document.
        fs::write(&a, "A, changed again\n").unwrap();
        let (start_check, started) = mpsc::channel::<()>();
        let (done, checked) = mpsc::channel();
        let app = &app;
        thread::scope(|scope| {
            scope.spawn(move || {
                started.recv().unwrap();
                let reads = Cell::new(0);
                let found = app.check_with(|path: &Path| {
                    reads.set(reads.get() + 1);
                    fs::read(path)
                });
                done.send((found, reads.get())).unwrap();
            });
            let (finished, from_check) = mpsc::channel();
            REACHED.with(|reached| {
                *reached.borrow_mut() = Some(Box::new(move |point| {
                    if point == "reading" {
                        start_check.send(()).unwrap();
                        finished.send(checked.recv().unwrap()).unwrap();
                    }
                }));
            });
            assert_eq!(app.reload(id).unwrap(), "A, changed again\n");
            REACHED.with(|reached| *reached.borrow_mut() = None);
            assert_eq!(from_check.recv().unwrap(), (vec![], 0));
        });
        assert_eq!(app.check(), []);
    }

    /// A check stopped in its read of a file, as on a slow drive, holds
    /// neither the documents' lock nor a document's turn: a save of
    /// another document, a save of the same one, a keep and a close all
    /// finish meanwhile. A second check waits for it.
    #[test]
    fn a_check_reading_holds_neither_the_lock_nor_a_turn() {
        let dir = TempDir::new("watch-slow");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        let c = dir.0.join("c.md");
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        fs::write(&c, "C\n").unwrap();
        let first = app.open(&a);
        let second = app.open(&b);
        let third = app.open(&c);
        let app = &app;
        let (read, stopped, go) = stopping_at(&a);
        thread::scope(|scope| {
            let checked = scope.spawn(|| app.check_with(read));
            stopped.recv().unwrap();
            assert!(app.save(second, "B, saved\n").is_ok());
            assert!(app.save(first, "A, saved\n").is_ok());
            assert_eq!(keep(&app.state, first, 1, b"A, typed\n", false), Ok(true));
            forget_document(&NoTitle, &app.state, third, CloseAs::Discard).unwrap();
            assert!(new_document(&app.state).is_ok());
            // A second check waits for the first.
            let (done, waited) = mpsc::channel();
            scope.spawn(move || done.send(app.check()).unwrap());
            assert!(waited.recv_timeout(Duration::from_millis(200)).is_err());
            go.send(()).unwrap();
            assert_eq!(checked.join().unwrap(), []);
            assert_eq!(waited.recv().unwrap(), []);
        });
        assert_eq!(fs::read(&a).unwrap(), b"A, saved\n");
    }

    /// Files that haven't changed since they were opened, and had settled,
    /// aren't read whole, the first check included: a check of five costs
    /// five metadata reads. One changed is read, and told of.
    #[test]
    fn files_that_havent_changed_arent_read_whole() {
        let dir = TempDir::new("watch-cheap");
        let app = start(&dir);
        let files: Vec<PathBuf> = (0..5)
            .map(|n| {
                let file = dir.0.join(format!("{n}.md"));
                fs::write(&file, format!("file {n}\n")).unwrap();
                left_alone(&file);
                file
            })
            .collect();
        let ids: Vec<u64> = files.iter().map(|file| app.open(file)).collect();
        let read = std::cell::RefCell::new(Vec::new());
        let counted = |path: &Path| {
            read.borrow_mut().push(path.to_owned());
            fs::read(path)
        };
        for _ in 0..3 {
            assert_eq!(app.check_with(counted), []);
        }
        assert_eq!(*read.borrow(), Vec::<PathBuf>::new());
        fs::write(&files[2], "file 2, changed\n").unwrap();
        assert_eq!(app.check_with(counted), [changed(ids[2])]);
        assert_eq!(*read.borrow(), [files[2].clone()]);
        // Read whole again until it has settled; then not.
        assert_eq!(app.check_with(counted), []);
        assert_eq!(read.borrow().len(), 2);
        left_alone(&files[2]);
        assert_eq!(app.check_with(counted), []);
        assert_eq!(read.borrow().len(), 3);
        let reads = read.borrow().len();
        assert_eq!(app.check_with(counted), []);
        assert_eq!(app.check_with(counted), []);
        assert_eq!(read.borrow().len(), reads);
        assert!(read.borrow().iter().all(|path| *path == files[2]));
    }

    /// A reload gives the file's bytes exactly, CRLF kept; afterwards Save
    /// writes without a conflict, and no check tells of anything.
    #[test]
    fn a_reload_gives_the_files_exact_bytes_and_saves_go_by_them() {
        let dir = TempDir::new("watch-reload-bytes");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        fs::write(&a, "one\r\ntwo\r\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        // From here on, opens record the session (session.rs).
        crate::session::restore(&mut app.state.lock().unwrap());
        let id = app.open(&a);
        app.open(&b);
        let session = app.data.join("config/session.json");
        let recorded = fs::read(&session).unwrap();
        let recent = |app: &App| -> Vec<PathBuf> {
            let documents = app.state.lock().unwrap();
            documents.recent.paths().into_iter().cloned().collect()
        };
        assert_eq!(recent(&app), [b.clone(), a.clone()]);
        fs::write(&a, "\u{feff}one\r\nthree \r\n\r\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
        assert_eq!(app.reload(id).unwrap(), "\u{feff}one\r\nthree \r\n\r\n");
        assert_eq!(app.check(), []);
        // Neither the recent files nor the session changed.
        assert_eq!(recent(&app), [b.clone(), a.clone()]);
        assert_eq!(fs::read(&session).unwrap(), recorded);
        assert!(app.save(id, "mine\r\n").is_ok());
        assert_eq!(fs::read(&a).unwrap(), b"mine\r\n");
        assert_eq!(app.check(), []);
        // Reloaded after a save refused: what that save found is cleared,
        // so an `overwrite` agreed to before writes nothing over a newer
        // change.
        fs::write(&a, "outside 1\n").unwrap();
        assert_eq!(app.save(id, "mine 2\n"), Err(Conflict::Changed));
        assert_eq!(app.reload(id).unwrap(), "outside 1\n");
        fs::write(&a, "outside 2\n").unwrap();
        let agreed = write_document(&NoTitle, &app.state, id, None, "mine 2\n", true, None);
        assert_eq!(agreed.unwrap(), Err(Conflict::Changed));
        assert_eq!(fs::read(&a).unwrap(), b"outside 2\n");
    }

    /// The 5 MB file: its bytes exactly, and how long the reload took,
    /// printed (`cargo test -- --nocapture`).
    #[test]
    fn a_reload_of_the_5_mb_file_gives_its_bytes() {
        let dir = TempDir::new("watch-reload-5mb");
        let app = start(&dir);
        let a = five_mb(&dir.0.join("large-5mb.md"), None);
        let id = app.open(&a);
        five_mb(&a, Some("anothermd-second"));
        let bytes = fs::read(&a).unwrap();
        assert!(bytes.len() >= 5 * 1024 * 1024);
        assert_eq!(app.check(), [changed(id)]);
        let started = std::time::Instant::now();
        let text = app.reload(id).unwrap();
        let took = started.elapsed();
        assert_eq!(text.as_bytes(), bytes);
        eprintln!(
            "reload of {} bytes in {:.1} ms ({} build)",
            bytes.len(),
            took.as_secs_f64() * 1000.0,
            if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
        );
        assert_eq!(app.check(), []);
    }

    /// A reload removes no kept copy: the text it replaces in the tab is
    /// in no file. The copy stays, with its text, written again for the
    /// file as reloaded, and the reloaded text is kept in its place when
    /// the webview sends it, as a later edit.
    #[test]
    fn a_reload_leaves_the_kept_copy_until_later_text_is_kept() {
        let dir = TempDir::new("watch-reload-copy");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let unsaved = app.data.join("unsaved");
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.reload(id).unwrap(), "A, changed outside\n");
        assert_eq!(app.copies(), std::slice::from_ref(&copy));
        assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
        assert!(fs::read(unsaved.join(&copy)).unwrap().ends_with(b"typed\n"));
        assert_eq!(
            header_of(&unsaved, &copy),
            Some((true, Some(Fingerprint::of(b"A, changed outside\n"))))
        );
        assert_eq!(keep(&app.state, id, 1, b"late\n", false), Ok(false));
        assert_eq!(
            keep(&app.state, id, 2, b"A, changed outside\n", false),
            Ok(true)
        );
        assert!(
            fs::read(unsaved.join(&copy))
                .unwrap()
                .ends_with(b"A, changed outside\n")
        );
    }

    /// A copy stays through a reload written again for the reloaded file,
    /// bound, as after a save: a start would check the file against what
    /// the reload read. A keep no newer than it keeps nothing.
    #[test]
    fn a_copy_stays_for_the_reloaded_file() {
        let dir = TempDir::new("watch-reload-later");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 5, b"typed later\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let unsaved = app.data.join("unsaved");
        assert_eq!(
            header_of(&unsaved, &copy),
            Some((true, Some(Fingerprint::of(b"A\n"))))
        );
        fs::write(&a, "A, changed outside\n").unwrap();
        assert_eq!(app.reload(id).unwrap(), "A, changed outside\n");
        assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
        assert_eq!(
            header_of(&unsaved, &copy),
            Some((true, Some(Fingerprint::of(b"A, changed outside\n"))))
        );
        assert_eq!(keep(&app.state, id, 3, b"older\n", false), Ok(false));
    }

    /// A reload of a file that's gone, can't be read or isn't UTF-8 changes
    /// nothing: the error says why, the copy stays, bound, Save still
    /// checks the file against what it had, and the images it linked to
    /// still load.
    #[test]
    fn a_reload_that_cant_read_the_file_changes_nothing() {
        let dir = TempDir::new("watch-reload-fails");
        let app = start(&dir);
        let pictures = dir.0.join("pictures");
        fs::create_dir_all(&pictures).unwrap();
        fs::write(pictures.join("p.png"), b"png").unwrap();
        let a = dir.0.join("notes/a.md");
        fs::create_dir_all(dir.0.join("notes")).unwrap();
        let original = "![p](../pictures/p.png)\n";
        fs::write(&a, original).unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let copy = app.copy_of(id).unwrap();
        let unchanged_now = |app: &App| {
            assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
            assert_eq!(app.copies(), std::slice::from_ref(&copy));
            let mut documents = app.state.lock().unwrap();
            assert!(documents.grant_image(id, "../pictures/p.png").is_ok());
        };

        fs::remove_file(&a).unwrap();
        let refused = app.reload(id).unwrap_err();
        assert!(
            refused.contains("wasn't reloaded, and nothing was changed"),
            "{refused}"
        );
        unchanged_now(&app);

        fs::write(&a, b"not \xff UTF-8\n").unwrap();
        let refused = app.reload(id).unwrap_err();
        assert!(refused.contains("not valid UTF-8"), "{refused}");
        unchanged_now(&app);

        #[cfg(unix)]
        if crate::recovery::effective_uid() != 0 {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&a, fs::Permissions::from_mode(0o000)).unwrap();
            let refused = app.reload(id).unwrap_err();
            fs::set_permissions(&a, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(refused.contains("wasn't reloaded"), "{refused}");
            unchanged_now(&app);
        }

        // Save still checks against what was opened: the file now holds
        // something else.
        assert_eq!(app.save(id, "mine\n"), Err(Conflict::Changed));
        fs::write(&a, original).unwrap();
        assert!(app.save(id, "mine\n").is_ok());

        // And a reload that works makes the images follow the new text.
        fs::write(&a, "no pictures\n").unwrap();
        assert_eq!(app.reload(id).unwrap(), "no pictures\n");
        let granted = app
            .state
            .lock()
            .unwrap()
            .grant_image(id, "../pictures/p.png");
        assert!(granted.is_err());
    }

    /// A save, a keep or a close made while a reload reads the file waits
    /// for its turn: the save then checks the file against what the reload
    /// read, and writes without a conflict; a keep of the reload's edit or
    /// older keeps nothing; a close closes the reloaded document. And a
    /// reload made while one of them runs waits for it in turn.
    #[test]
    fn a_save_a_keep_or_a_close_waits_for_a_reload_reading() {
        let dir = TempDir::new("watch-reload-races");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        let app = &app;
        /// Reload document `id`, with `meanwhile` sent off to another
        /// thread once the reload is reading, and given time to reach the
        /// document's turn: what each returned.
        fn racing<T: Send>(
            app: &App,
            id: u64,
            meanwhile: impl FnOnce() -> T + Send,
        ) -> (Result<String, String>, T) {
            let (start, started) = mpsc::channel::<()>();
            thread::scope(|scope| {
                let other = scope.spawn(move || {
                    started.recv().unwrap();
                    meanwhile()
                });
                REACHED.with(|reached| {
                    *reached.borrow_mut() = Some(Box::new(move |point| {
                        if point == "reading" {
                            start.send(()).unwrap();
                            thread::sleep(Duration::from_millis(100));
                        }
                    }));
                });
                let reloaded = app.reload(id);
                REACHED.with(|reached| *reached.borrow_mut() = None);
                (reloaded, other.join().unwrap())
            })
        }

        fs::write(&a, "A, changed outside\n").unwrap();
        let (reloaded, saved) = racing(app, id, || app.save(id, "mine\n"));
        assert_eq!(reloaded.unwrap(), "A, changed outside\n");
        assert!(saved.is_ok());
        assert_eq!(fs::read(&a).unwrap(), b"mine\n");
        assert_eq!(app.check(), []);

        fs::write(&a, "A, changed again\n").unwrap();
        let (reloaded, kept) = racing(app, id, || keep(&app.state, id, 2, b"typed\n", false));
        assert_eq!(reloaded.unwrap(), "A, changed again\n");
        // Kept after the reload, for the file as reloaded: a reload drops
        // no keep, and removes no copy.
        assert_eq!(kept, Ok(true));
        let copy = app.copy_of(id).unwrap();
        let (bound, baseline) = crate::keep::header_of(&app.data.join("unsaved"), &copy).unwrap();
        assert!(bound);
        assert_eq!(baseline, Some(Fingerprint::of(b"A, changed again\n")));

        assert_eq!(keep(&app.state, id, 4, b"typed more\n", false), Ok(true));
        let (reloaded, closed) = racing(app, id, || {
            forget_document(&NoTitle, &app.state, id, CloseAs::Discard)
        });
        assert_eq!(reloaded.unwrap(), "A, changed again\n");
        assert_eq!(closed, Ok(true));
        assert_eq!(app.copies(), Vec::<String>::new());
        assert_eq!(app.reload(id), Err(document::NOT_RELOADED.into()));
        assert_eq!(app.check(), []);
    }

    /// `work`, run on a thread of its own and given 10 s: what it returned,
    /// or `None` if it was still waiting by then, as a read of a pipe with
    /// no writer would be. Not a scoped thread, which the test would wait
    /// for.
    #[cfg(unix)]
    fn within<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (done, finished) = mpsc::channel();
        thread::spawn(move || {
            let _ = done.send(work());
        });
        finished.recv_timeout(Duration::from_secs(10)).ok()
    }

    /// A pipe with no writer at `path`, as mkfifo(1) makes it.
    #[cfg(unix)]
    fn pipe_at(path: &Path) {
        let made =
            crate::testing::output(std::process::Command::new("mkfifo").arg(path)).expect("mkfifo");
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
    }

    /// A pipe or a device that another program puts in a document's file's
    /// place is refused unread, by a reload, a check and an open alike, and
    /// leaves none of them waiting. The reload refuses at once, saying why,
    /// changes nothing (the copy, the images and what Save checks are as
    /// they were), and gives the document's turn back, so a keep, a save
    /// and a close go on as before. What was written to a pipe stays in it.
    /// Nor can a pipe that takes the file's place between a reload's or a
    /// check's look at its path and its open. Unix only: Windows has no
    /// pipes or devices among a folder's files.
    #[cfg(unix)]
    #[test]
    fn a_pipe_or_a_device_in_the_files_place_is_refused_unread() {
        use std::io::Write;
        let dir = TempDir::new("watch-pipe");
        let app = std::sync::Arc::new(start(&dir));
        fs::write(dir.0.join("p.png"), b"png").unwrap();
        let a = dir.0.join("a.md");
        let original = "![p](p.png)\n";
        fs::write(&a, original).unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let refused_unread = |what: &str| {
            let reloading = {
                let app = app.clone();
                within(move || app.reload(id))
            };
            let refused = reloading
                .unwrap_or_else(|| panic!("the reload is left waiting on {what}"))
                .unwrap_err();
            assert!(
                refused.contains(NOT_A_FILE)
                    && refused.contains("wasn't reloaded, and nothing was changed"),
                "{refused}"
            );
            for _ in 0..2 {
                let app = app.clone();
                let checked = within(move || app.check());
                let checked =
                    checked.unwrap_or_else(|| panic!("the check is left waiting on {what}"));
                assert_eq!(checked, [], "{what}");
            }
            let opening = {
                let a = a.clone();
                within(move || open_path(&mut Documents::new(Recovery::at(None)), a).err())
            };
            let refused = opening
                .unwrap_or_else(|| panic!("the open is left waiting on {what}"))
                .unwrap();
            assert!(refused.contains(NOT_A_FILE), "{refused}");
        };

        // A pipe with no writer, which opening it would wait for. Another
        // program waits to open it for writing, as it may until a reader
        // comes: no reload, check or open lets it go, as none opens it.
        fs::remove_file(&a).unwrap();
        pipe_at(&a);
        let (opened_tx, opened) = mpsc::channel();
        let other = {
            let a = a.clone();
            thread::spawn(move || {
                let writer = fs::File::options().write(true).open(&a).unwrap();
                opened_tx.send(()).unwrap();
                writer
            })
        };
        refused_unread("a pipe with no writer");
        assert!(
            opened.recv_timeout(Duration::from_millis(500)).is_err(),
            "the pipe was opened, letting its writer go"
        );
        let reader = fs::File::open(&a).unwrap();
        drop((other.join().unwrap(), reader));
        // The reload gave its turn back: a keep of a later edit than the
        // copy's keeps.
        let keeping = {
            let app = app.clone();
            within(move || keep(&app.state, id, 2, b"typed again\n", false))
        };
        assert_eq!(
            keeping.expect("the keep is left waiting for the reload's turn"),
            Ok(true)
        );
        let copy = app.copy_of(id).unwrap();

        // A pipe with a writer, which reading it would take from.
        let mut writer = fs::File::options().read(true).write(true).open(&a).unwrap();
        writer.write_all(b"waiting\n").unwrap();
        refused_unread("a pipe with a writer");
        let mut waiting = [0; 8];
        writer.read_exact(&mut waiting).unwrap();
        assert_eq!(&waiting, b"waiting\n");
        drop(writer);

        // A device that never ends.
        fs::remove_file(&a).unwrap();
        std::os::unix::fs::symlink("/dev/zero", &a).unwrap();
        refused_unread("/dev/zero");

        // Put back, the file is as the document has it: nothing is told,
        // the copy and the images are as they were, and Save writes over
        // it without a conflict.
        fs::remove_file(&a).unwrap();
        fs::write(&a, original).unwrap();
        assert_eq!(app.check(), []);
        assert_eq!(app.copy_of(id).as_deref(), Some(&*copy));
        assert_eq!(app.copies(), std::slice::from_ref(&copy));
        assert!(app.state.lock().unwrap().grant_image(id, "p.png").is_ok());
        assert!(app.save(id, "mine\n").is_ok());
        assert_eq!(
            forget_document(&NoTitle, &app.state, id, CloseAs::Discard),
            Ok(true)
        );

        // A pipe put in the file's place after `read_file`'s first look
        // found a file there: opening it doesn't wait for a writer, and
        // what was opened isn't a file, so the second look refuses it.
        let id = app.open(&a);
        let reloading = {
            let (app, a) = (app.clone(), a.clone());
            within(move || {
                REACHED.with(|reached| {
                    *reached.borrow_mut() = Some(Box::new(move |point| {
                        if point == "opening" {
                            fs::remove_file(&a).unwrap();
                            pipe_at(&a);
                        }
                    }));
                });
                app.reload(id)
            })
        };
        let refused = reloading
            .expect("the reload is left waiting on a pipe that took the file's place")
            .unwrap_err();
        assert!(refused.contains(NOT_A_FILE), "{refused}");
        let keeping = {
            let app = app.clone();
            within(move || keep(&app.state, id, 2, b"typed\n", false))
        };
        assert_eq!(
            keeping.expect("the keep is left waiting for the reload's turn"),
            Ok(true)
        );

        // And a check that finds the file changed, and reads it, refuses it
        // the same way: nothing is told, and the check after tells the
        // change.
        fs::remove_file(&a).unwrap();
        fs::write(&a, "changed\n").unwrap();
        let checking = {
            let (app, a) = (app.clone(), a.clone());
            within(move || {
                REACHED.with(|reached| {
                    *reached.borrow_mut() = Some(Box::new(move |point| {
                        if point == "opening" {
                            fs::remove_file(&a).unwrap();
                            pipe_at(&a);
                        }
                    }));
                });
                app.check()
            })
        };
        let checked =
            checking.expect("the check is left waiting on a pipe that took the file's place");
        assert_eq!(checked, []);
        fs::remove_file(&a).unwrap();
        fs::write(&a, "changed\n").unwrap();
        assert_eq!(app.check(), [changed(id)]);
    }

    /// A copy that can't be marked loose (its file can't be written) stops
    /// the reload, as it stops a save: refused, saying so, with nothing
    /// changed, in the copy or in what Save checks. Reloading again works
    /// once the copy can be marked.
    #[cfg(unix)]
    #[test]
    fn a_copy_that_cant_be_marked_stops_the_reload() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("watch-reload-mark");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let name = app.copy_of(id).unwrap();
        let copy = app.data.join("unsaved").join(&name);
        let before = fs::read(&copy).unwrap();
        fs::write(&a, "A, changed outside\n").unwrap();
        fs::set_permissions(&copy, fs::Permissions::from_mode(0o400)).unwrap();
        let refused = app.reload(id).unwrap_err();
        assert!(refused.contains("it wasn't reloaded"), "{refused}");
        assert!(refused.contains("reloading again is safe"), "{refused}");
        assert_eq!(fs::read(&copy).unwrap(), before);
        assert_eq!(app.copy_of(id), Some(name.clone()));
        // What Save checks is as it was: the file is still a change.
        assert_eq!(app.check(), [changed(id)]);
        fs::set_permissions(&copy, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(app.reload(id).unwrap(), "A, changed outside\n");
        assert_eq!(app.copies(), [name]);
        assert_eq!(app.check(), []);
    }

    /// Untitled and closed documents are refused, as Save refuses them.
    #[test]
    fn untitled_and_closed_documents_are_refused() {
        let dir = TempDir::new("watch-reload-refused");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let untitled = new_document(&app.state).unwrap();
        assert_eq!(
            app.reload(untitled),
            Err(document::NO_FILE_TO_RELOAD.into())
        );
        let id = app.open(&a);
        forget_document(&NoTitle, &app.state, id, CloseAs::Discard).unwrap();
        assert_eq!(app.reload(id), Err(document::NOT_RELOADED.into()));
        assert_eq!(app.reload(99), Err(document::NOT_RELOADED.into()));
        // Neither is ever checked.
        assert_eq!(app.check(), []);
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
    }

    /// Windows: a file another program holds open without sharing it, after
    /// changing it, can't be read: nothing told, and never gone. Once it
    /// lets go, told.
    #[cfg(windows)]
    #[test]
    fn a_file_held_without_sharing_is_not_told() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = TempDir::new("watch-locked");
        let app = start(&dir);
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let id = app.open(&a);
        fs::write(&a, "changed\n").unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&a)
            .unwrap();
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        assert_eq!(app.check(), []);
        drop(held);
        assert_eq!(app.check(), [changed(id)]);
    }

    /// Rough figures, in a release build:
    ///
    ///   cargo test --release --manifest-path src-tauri/Cargo.toml watch_timing -- --ignored --nocapture
    ///
    /// Five files open, as in five tabs: a check with nothing changed,
    /// and with the 5 MB one changed before each, 20 of each; and 20
    /// reloads of the 5 MB file. Median and p95, in ms. Writes nothing
    /// outside the temp folder.
    #[test]
    #[ignore = "timings, run by hand"]
    fn watch_timing() {
        let dir = TempDir::new("watch-timing");
        let app = start(&dir);
        five_mb(&dir.0.join("large-5mb-second.md"), Some("anothermd-second"));
        for (bytes, name) in [
            ("1MB", "large-1mb.md"),
            ("512KB", "large-512kb.md"),
            ("64KB", "large-64kb.md"),
        ] {
            let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("../bench/gen-large.mjs");
            let output = crate::testing::output(
                std::process::Command::new("node")
                    .arg(generator)
                    .args(["--bytes", bytes, "--out"])
                    .arg(dir.0.join(name)),
            )
            .unwrap();
            assert!(output.status.success());
        }
        let large = five_mb(&dir.0.join("large-5mb.md"), None);
        for name in [
            "large-5mb-second.md",
            "large-1mb.md",
            "large-512kb.md",
            "large-64kb.md",
            "large-5mb.md",
        ] {
            left_alone(&dir.0.join(name));
            app.open(&dir.0.join(name));
        }
        let original = fs::read(&large).unwrap();
        let mut other = original.clone();
        other.extend_from_slice(b"\nedited outside\n");
        let figures = |samples: &mut Vec<f64>| {
            samples.sort_by(f64::total_cmp);
            let at = |q: f64| samples[((samples.len() as f64 * q).ceil() as usize).max(1) - 1];
            format!("median {:.3} ms, p95 {:.3} ms", at(0.5), at(0.95))
        };
        let timed = |f: &dyn Fn()| {
            let started = std::time::Instant::now();
            f();
            started.elapsed().as_secs_f64() * 1000.0
        };
        let mut unchanged: Vec<f64> = (0..20)
            .map(|_| timed(&|| assert_eq!(app.check(), [])))
            .collect();
        let mut changed_5mb: Vec<f64> = (0..20)
            .map(|n| {
                fs::write(&large, if n % 2 == 0 { &other } else { &original }).unwrap();
                timed(&|| assert_eq!(app.check().len(), 1))
            })
            .collect();
        let id = 5;
        let mut reloads: Vec<f64> = (0..20)
            .map(|n| {
                fs::write(&large, if n % 2 == 0 { &other } else { &original }).unwrap();
                timed(&|| {
                    app.reload(id).unwrap();
                })
            })
            .collect();
        eprintln!("check, 5 files, none changed: {}", figures(&mut unchanged));
        eprintln!(
            "check, 5 files, the 5 MB one changed: {}",
            figures(&mut changed_5mb)
        );
        eprintln!("reload of the 5 MB file: {}", figures(&mut reloads));
    }
}
