// Recovery copies: steps 3 and 5 of a save (save.rs, since 2026-11-09).
//
// Before a save writes over a file (save.rs), it keeps a copy of the file's
// current bytes in a folder of the app's own, and removes the copy once the
// document's new text is on disk. Writing in place keeps the file the same
// file (in_place.rs), but if the app or the machine stops part-way, the
// file is left with part of the new text. The copy then still has the old
// text, and the next time the app starts, or opens that file, it offers to
// put it back.
//
// The folder is private to the user, never beside the document, where the
// copy could be readable by others, synced, or seen by other programs:
// Tauri's app_local_data_dir, then `recovery` (on Linux,
// ~/.local/share/com.lnegus.anothermd/recovery; on Windows, under the
// user's LocalAppData, whose access list lets in only the user and the
// system; on macOS, ~/Library/Application Support). On Unix the folder is
// made 0700 and each copy 0600: a folder found with wider permissions is
// narrowed, and one that isn't a folder of this user's is refused. A copy
// is flushed (`sync_all`), and so is the folder, before the document is
// touched; if any of that fails, the save writes nothing.
//
// A copy is one file, `<ms>-<pid>-<n>.copy`: a header (see `Header`) naming
// the document by its canonical path, then the document's bytes. The
// header's length and checksum of those bytes tell a complete copy from
// one cut short; a save starts writing the document only once its copy is
// complete and on disk, so a copy cut short means the document wasn't
// touched, and it is removed without asking. So is a copy whose document
// holds exactly its bytes (S14). The others are offered: numbered, the
// number being all the webview sends back (`resolve`), and restored over
// the document in place, or removed.
//
// Several copies of the app can run at once, and each looks through the
// folder when it starts and when it opens a file. While a save is under
// way, its copy is the only record of the file's old text, and until the
// save's first write the copy holds exactly what the file holds: what a
// scan removes without asking. So a save holds an exclusive lock on its
// copy, an OS file lock (`File::try_lock`: flock on Unix, LockFileEx on
// Windows), from just after making it until just after removing it, and
// the OS lets go of the lock if the app stops. A scan, a restore or a
// removal takes a copy's lock first (`Kept::lock`), passes over a copy
// whose lock it can't take, and removes only a copy whose lock it holds.
// It reads a copy through the handle that holds the lock, since on
// Windows the lock keeps every other handle out, even the app's own.
//
// The locks guard each copy, not the document. Within one running app
// that is enough: a save and a restore each hold the state's lock from
// start to finish (document.rs, `write_document` and `answer_offer`), so
// they never write the same file at once, and a restore leaves alone a
// file a tab has open. One app at a time is the rule (passed.rs,
// "A second launch"). Where two still run (session.rs, "Two copies of the
// app", says when), nothing keeps one's save apart from the other's
// restore, or save, of the same file: if they overlap, the file is left
// with part of each, and both recovery copies are removed. The document
// itself isn't locked against that: on Windows, a lock would keep other
// programs out of the user's file while it was held. It doesn't pass
// unseen, though it can pass quietly. A copy of the app whose save it was
// reads the file whole at its next check for outside changes, as after
// every save of its own, and finds it changed, as it would another
// program's change (watch.rs); a save before that check finds the
// same, and asks (save.rs, step 2). Then its tab, which has no unsaved
// changes just after a save, reloads the mixed file by itself once it
// has been left alone for about 2 s, and says so only on its status
// line: "Reloaded: changed by another program." (src/document.ts).
// The text it saved is one undo step back, and only while the tab stays
// open: Ctrl+Z brings it back, unsaved, to be saved again, but closing
// the tab doesn't ask, since by then its file holds its text. A tab with
// unsaved changes by then, or whose reload fails (the mixed bytes may
// not be UTF-8), keeps its text, and gets the marker and the notice
// instead.
//
// On Unix, a process the app starts (WebKitGTK starts its own) shares the
// app's open files, and so their locks, until it starts its program. For
// those moments a copy the app has just let go of still looks locked, so a
// scan passes over it and the next one offers it, and an answer to its
// offer fails, saying to try again. Neither removes anything.
//
// Two moments need a second look, both checked by `still_named`. A save
// makes its copy's file, then locks it, so a scan can lock it in between:
// it finds it empty, takes it for a copy cut short, and removes it; the
// save then finds its file gone and makes another, before writing any of
// it. And a scan can open a copy just before its save removes it, then
// lock it just after: it finds the name gone, and leaves it.
//
// Reuse check (2026-11-10): Vim's swap files and Sublime Text's hot exit
// keep an editor's unsaved text, not a file's text from before a save, and
// keep it next to the file (Vim) or in a format of their own. MarkText's
// packages/desktop (MIT, fef2717a) has no recovery copy. No Rust crate does
// this; the standard library has what it needs.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::in_place::{self, Created};

/// How every copy starts, then `VERSION`.
const MAGIC: &[u8] = b"anothermd recovery copy\n";
/// How a copy started before the app had its name: read as `MAGIC` is, so
/// a copy left then is still offered, and made again with `MAGIC` by the
/// scan that offers it (`Recovery::write_back`). The same length as
/// `MAGIC`, so the rest of the header is where it is in any copy.
const OLD_MAGIC: &[u8] = b"md-editor recovery copy\n";
const _: () = assert!(OLD_MAGIC.len() == MAGIC.len());
const VERSION: u8 = 1;
/// A copy's file-name extension. Nothing else in the folder is touched.
const EXTENSION: &str = "copy";

/// Where recovery copies are kept, and the leftover ones offered so far.
#[derive(Default)]
pub(crate) struct Recovery {
    /// The folder, or `None` if the app has no folder for its own data:
    /// then every save over an existing file refuses.
    dir: Option<PathBuf>,
    /// Each leftover copy offered, by the number the webview answers with.
    offered: Vec<(u64, PathBuf)>,
    last_offer: u64,
}

/// A leftover copy, as the webview is told of it: which file it is from,
/// for display only, and when the save that left it began.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    /// What `resolve` (`resolve_recovery`) takes back.
    pub id: u64,
    pub path: String,
    /// Milliseconds since 1970.
    pub saved_at: u64,
}

/// A copy this process holds the lock on, until it is dropped: a save's,
/// from just after it is made until it is removed, or a leftover being
/// looked at, restored or removed. Dropped without `remove`, it stays in
/// the folder, unlocked, as when the app stops.
pub(crate) struct Kept {
    path: PathBuf,
    file: File,
}

/// What `Kept::lock` found at a copy's name.
enum Lock {
    Held(Kept),
    /// Locked already: a save's copy, or one another scan, restore or
    /// removal has.
    Busy,
    /// No copy there now.
    Gone,
}

impl Kept {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// Take the lock on the copy at `path`.
    fn lock(path: &Path) -> io::Result<Lock> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Lock::Gone),
            Err(e) => return Err(e),
        };
        match file.try_lock() {
            Ok(()) if still_named(path) => Ok(Lock::Held(Kept {
                path: path.to_owned(),
                file,
            })),
            // Removed by its save between our open and our lock.
            Ok(()) => Ok(Lock::Gone),
            Err(TryLockError::WouldBlock) => Ok(Lock::Busy),
            Err(TryLockError::Error(e)) => Err(e),
        }
    }

    /// The copy's bytes, read through the handle that holds the lock.
    fn read(&self) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        (&self.file).read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// Remove the copy while still holding its lock, so that no other
    /// process can take it in between; then let go of it.
    fn try_remove(self) -> io::Result<()> {
        fs::remove_file(&self.path)
    }

    /// The document has its new text, on disk: the copy goes. If it can't
    /// be removed, it is the same as the document, so the next scan removes
    /// it without asking.
    pub(crate) fn remove(self) {
        let shown = self.path.display().to_string();
        if let Err(e) = self.try_remove() {
            eprintln!("AnotherMD: couldn't remove {shown}: {e}");
        }
    }
}

/// Whether `path` still names the copy this process has just locked, so
/// that a file opened by that name can't be locked: false if a scan or the
/// copy's save has removed it since this process opened it.
pub(crate) fn still_named(path: &Path) -> bool {
    File::open(path).is_ok_and(|again| matches!(again.try_lock(), Err(TryLockError::WouldBlock)))
}

/// A copy's header: `MAGIC`, `VERSION`, then little-endian u64s and bytes.
struct Header {
    /// When the save began, in milliseconds since 1970.
    saved_at: u64,
    /// The document, canonical (symlinks resolved): the file whose bytes
    /// these are, whichever path it was saved by.
    document: PathBuf,
    /// The length of the bytes after the header, and their checksum.
    len: u64,
    checksum: u64,
}

impl Header {
    fn encode(&self) -> Vec<u8> {
        let path = path_bytes(&self.document);
        let mut out = Vec::with_capacity(MAGIC.len() + 1 + 32 + path.len());
        out.extend_from_slice(MAGIC);
        out.push(VERSION);
        out.extend(self.saved_at.to_le_bytes());
        out.extend((path.len() as u64).to_le_bytes());
        out.extend(path);
        out.extend(self.len.to_le_bytes());
        out.extend(self.checksum.to_le_bytes());
        out
    }
}

/// What a file in the folder turned out to be.
enum Parsed {
    /// A complete copy: its header, and where the document's bytes start.
    Copy(Header, usize),
    /// A copy cut short: its save never reached the document.
    CutShort,
    /// Not a copy this version of the app wrote: left alone.
    Other,
}

/// Reads a header's fields in turn: a recovery copy's, or a kept copy's
/// (keep.rs).
pub(crate) struct Cursor<'a> {
    bytes: &'a [u8],
    pub(crate) at: usize,
}

impl<'a> Cursor<'a> {
    /// Read `bytes` from `at` on.
    pub(crate) fn new(bytes: &'a [u8], at: usize) -> Self {
        Cursor { bytes, at }
    }

    pub(crate) fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let taken = self.bytes.get(self.at..self.at.checked_add(n)?)?;
        self.at += n;
        Some(taken)
    }

    pub(crate) fn number(&mut self) -> Option<u64> {
        self.take(8)
            .map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    }

    fn header(&mut self) -> Option<Header> {
        let saved_at = self.number()?;
        let path_len = usize::try_from(self.number()?).ok()?;
        let document = path_from(self.take(path_len)?)?;
        Some(Header {
            saved_at,
            document,
            len: self.number()?,
            checksum: self.number()?,
        })
    }
}

fn parse(bytes: &[u8]) -> Parsed {
    if bytes.len() < MAGIC.len() {
        return if MAGIC.starts_with(bytes) || OLD_MAGIC.starts_with(bytes) {
            Parsed::CutShort
        } else {
            Parsed::Other
        };
    }
    if !bytes.starts_with(MAGIC) && !bytes.starts_with(OLD_MAGIC) {
        return Parsed::Other;
    }
    let mut cursor = Cursor::new(bytes, MAGIC.len());
    match cursor.take(1) {
        None => return Parsed::CutShort,
        Some([VERSION]) => {}
        Some(_) => return Parsed::Other,
    }
    match cursor.header() {
        Some(header)
            if (bytes.len() - cursor.at) as u64 == header.len
                && checksum(&bytes[cursor.at..]) == header.checksum =>
        {
            Parsed::Copy(header, cursor.at)
        }
        _ => Parsed::CutShort,
    }
}

impl Recovery {
    /// Copies kept in `dir`, or, with `None`, nowhere, so that saves over
    /// an existing file refuse.
    pub(crate) fn at(dir: Option<PathBuf>) -> Self {
        Recovery {
            dir,
            ..Recovery::default()
        }
    }

    /// The folder, for messages.
    pub(crate) fn shown(&self) -> String {
        self.dir.as_deref().map_or_else(
            || "the app's data folder".into(),
            |dir| dir.display().to_string(),
        )
    }

    /// The folder, made if need be, private to the user (`private_folder`).
    fn folder(&self) -> io::Result<&Path> {
        private_folder(self.dir.as_deref())
    }

    /// Keep a copy of `old`, the bytes the file at `document` holds, before
    /// a save writes over them: locked from before its first byte until it
    /// is removed or dropped, written, flushed, and its folder flushed too,
    /// so that it is on disk before the document changes. If that fails,
    /// nothing is left behind.
    pub(crate) fn keep(&self, document: &Path, old: &[u8]) -> io::Result<Kept> {
        let dir = self.folder()?;
        let header = Header {
            saved_at: now(),
            document: fs::canonicalize(document)?,
            len: old.len() as u64,
            checksum: checksum(old),
        };
        let kept = create_locked(dir, header.saved_at)?;
        let mut file = &kept.file;
        let written = file
            .write_all(&header.encode())
            .and_then(|()| file.write_all(old))
            .and_then(|()| file.sync_all())
            .and_then(|()| sync_folder(dir));
        match written {
            Ok(()) => Ok(kept),
            Err(e) => {
                let _ = kept.try_remove();
                Err(e)
            }
        }
    }

    /// The leftover copies: of `document` (canonical), or of every file.
    /// Removes, without asking, copies cut short and copies whose document
    /// holds exactly their bytes. Offers the rest, oldest first, each by a
    /// number that stays the same while it is offered.
    pub(crate) fn offers(&mut self, document: Option<&Path>) -> io::Result<Vec<Offer>> {
        let Some(dir) = self.dir.clone() else {
            return Ok(Vec::new());
        };
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        };
        let mut offers = Vec::new();
        for entry in entries.flatten() {
            let copy = entry.path();
            if copy
                .extension()
                .is_none_or(|extension| extension != EXTENSION)
            {
                continue;
            }
            // A save's copy, or one another copy of the app is looking at,
            // restoring or removing; or gone since the listing, or
            // unreadable now: left alone.
            let Ok(Lock::Held(kept)) = Kept::lock(&copy) else {
                continue;
            };
            let Ok(bytes) = kept.read() else {
                continue;
            };
            let (header, start) = match parse(&bytes) {
                Parsed::Other => continue,
                Parsed::CutShort => {
                    self.discard(kept);
                    continue;
                }
                Parsed::Copy(header, start) => (header, start),
            };
            if document.is_some_and(|document| document != header.document) {
                continue;
            }
            if fs::read(&header.document).is_ok_and(|now| now == bytes[start..]) {
                self.discard(kept);
                continue;
            }
            let copy = if bytes.starts_with(OLD_MAGIC) {
                self.write_back(&dir, kept, &header, &bytes[start..])
            } else {
                copy
            };
            offers.push(Offer {
                id: self.number(copy),
                path: header.document.display().to_string(),
                saved_at: header.saved_at,
            });
        }
        offers.sort_by_key(|offer| (offer.saved_at, offer.id));
        Ok(offers)
    }

    /// The number `copy` is offered by: the one it already has, or the next.
    fn number(&mut self, copy: PathBuf) -> u64 {
        if let Some((id, _)) = self.offered.iter().find(|(_, offered)| *offered == copy) {
            return *id;
        }
        self.last_offer += 1;
        self.offered.push((self.last_offer, copy));
        self.last_offer
    }

    /// Make the copy `old`, which this process holds the lock on and which
    /// was left before the app had its name, again with today's header: a
    /// new copy with the same header and bytes, made as `keep` makes one
    /// (locked, written, flushed, and its folder flushed), and only then
    /// the old one removed, so that one of them is whole at every moment.
    /// The copy to offer: the new one, by the number the old one had if it
    /// was offered already; or, if the new one can't be made whole or the
    /// old one can't be removed, the old one, as it is, and the next scan
    /// tries again. A power cut before the old one's removal is on disk
    /// can leave both, the same bytes offered twice, never neither.
    fn write_back(&mut self, dir: &Path, old: Kept, header: &Header, bytes: &[u8]) -> PathBuf {
        let old_path = old.path().to_owned();
        let new = match create_locked(dir, header.saved_at) {
            Ok(new) => new,
            Err(e) => {
                eprintln!(
                    "AnotherMD: couldn't make {} again with today's header: {e}",
                    old_path.display()
                );
                return old_path;
            }
        };
        let mut file = &new.file;
        let written = file
            .write_all(&header.encode())
            .and_then(|()| file.write_all(bytes))
            .and_then(|()| file.sync_all())
            .and_then(|()| sync_folder(dir))
            .and_then(|()| old.try_remove());
        if let Err(e) = written {
            eprintln!(
                "AnotherMD: couldn't make {} again with today's header: {e}",
                old_path.display()
            );
            let _ = new.try_remove();
            return old_path;
        }
        let _ = sync_folder(dir);
        let new_path = new.path().to_owned();
        for (_, offered) in &mut self.offered {
            if *offered == old_path {
                offered.clone_from(&new_path);
            }
        }
        new_path
    }

    /// Stop offering `copy`.
    fn withdraw(&mut self, copy: &Path) {
        self.offered.retain(|(_, offered)| offered != copy);
    }

    /// Remove a copy whose lock this process holds, and stop offering it.
    fn discard(&mut self, kept: Kept) {
        let copy = kept.path().to_owned();
        let _ = kept.try_remove();
        self.withdraw(&copy);
    }

    /// The user's answer to offer `id`: put the copy's bytes back in its
    /// file (`restore`), which the copy guards until they are on disk, then
    /// remove it; or just remove it. Returns the restored file, to be
    /// opened. A copy that can't be restored stays offered, and so does a
    /// copy of a file an open document has (`open`, given the file's
    /// canonical path, says which): nothing is written over a file open in
    /// a tab, whose document would no longer match it.
    pub(crate) fn resolve(
        &mut self,
        id: u64,
        restore: bool,
        open: impl FnOnce(&Path) -> Option<u64>,
    ) -> Result<Resolved, String> {
        let copy = self
            .offered
            .iter()
            .find(|(offered, _)| *offered == id)
            .map(|(_, copy)| copy.clone())
            .ok_or("that recovery copy isn't on offer: it was dealt with already")?;
        let shown = copy.display();
        let kept = match Kept::lock(&copy).map_err(|e| format!("{shown}: {e}"))? {
            Lock::Held(kept) => kept,
            Lock::Busy => {
                return Err(format!(
                    "{shown}: another copy of AnotherMD is using this recovery copy; \
                     try again in a moment"
                ));
            }
            // Another copy of the app dealt with it.
            Lock::Gone if restore => {
                self.withdraw(&copy);
                return Err(format!("{shown}: this recovery copy is gone"));
            }
            Lock::Gone => {
                self.withdraw(&copy);
                return Ok(Resolved::Removed);
            }
        };
        if !restore {
            kept.try_remove().map_err(|e| format!("{shown}: {e}"))?;
            self.withdraw(&copy);
            return Ok(Resolved::Removed);
        }
        let bytes = kept.read().map_err(|e| format!("{shown}: {e}"))?;
        let Parsed::Copy(header, start) = parse(&bytes) else {
            return Err(format!("{shown}: not a complete recovery copy"));
        };
        if let Some(document) = open(&header.document) {
            return Ok(Resolved::Open(document));
        }
        restore_into(&header.document, &bytes[start..]).map_err(|e| {
            format!(
                "{}: {e}; its recovery copy is still kept, in {shown}",
                header.document.display()
            )
        })?;
        // If it can't be removed, it is the same as the file now, and the
        // next scan removes it.
        self.discard(kept);
        Ok(Resolved::Restored(header.document))
    }
}

/// What became of an answer to an offer (`Recovery::resolve`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Resolved {
    /// The copy was removed: the user said so, or another copy of the app
    /// dealt with it.
    Removed,
    /// The copy was put back into this file, which is to be opened.
    Restored(PathBuf),
    /// Nothing was written: this open document has the file. The copy is
    /// still offered.
    Open(u64),
}

/// `dir`, made if need be, private to the user: on Unix 0700, a folder of
/// this user's, not a symlink. A folder found with wider permissions is
/// narrowed; one that isn't a folder, or is another user's, is refused.
/// Shared by the recovery copies and the kept unsaved text (keep.rs), each
/// in a folder of its own. `None`: the system gave the app no folder for
/// its own data.
pub(crate) fn private_folder(dir: Option<&Path>) -> io::Result<&Path> {
    let dir =
        dir.ok_or_else(|| io::Error::other("the system gave the app no folder for its own data"))?;
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)?;
    }
    #[cfg(unix)]
    let builder = {
        let mut builder = fs::DirBuilder::new();
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
    };
    #[cfg(not(unix))]
    let builder = fs::DirBuilder::new();
    match builder.create(dir) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let found = fs::symlink_metadata(dir)?;
    if !found.is_dir() {
        return Err(io::Error::other(format!(
            "{} isn't a folder",
            dir.display()
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if found.uid() != effective_uid() {
            return Err(io::Error::other(format!(
                "{} belongs to another user",
                dir.display()
            )));
        }
        // Narrowed, never widened: a folder made read-only stays so.
        if found.mode() & 0o077 != 0 {
            fs::set_permissions(dir, fs::Permissions::from_mode(found.mode() & 0o700))?;
        }
    }
    Ok(dir)
}

/// Make a new, empty copy file in `dir`, named for `saved_at`, this process
/// and a count, and lock it. If a scan took the file before the lock (see
/// the top of this file), it is left to that scan, and another is made.
fn create_locked(dir: &Path, saved_at: u64) -> io::Result<Kept> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    for _ in 0..5 {
        let path = dir.join(format!(
            "{saved_at}-{}-{}.{EXTENSION}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let file = options.open(&path)?;
        match file.try_lock() {
            Ok(()) if still_named(&path) => return Ok(Kept { path, file }),
            Ok(()) | Err(TryLockError::WouldBlock) => {}
            Err(TryLockError::Error(e)) => {
                // Empty, and this save's own: nothing in it to keep.
                drop(file);
                let _ = fs::remove_file(&path);
                return Err(e);
            }
        }
    }
    Err(io::Error::other(
        "another copy of AnotherMD kept removing the recovery copy as it was made",
    ))
}

/// Make the file at `document` hold `bytes`, in place (in_place.rs).
fn restore_into(document: &Path, bytes: &[u8]) -> io::Result<()> {
    let existing = match in_place::open(document)? {
        Some(existing) => existing,
        None => match in_place::create(document, bytes)? {
            Created::New => return Ok(()),
            Created::Existing(existing) => existing,
        },
    };
    existing.overwrite(bytes).map_err(|failed| failed.error)
}

/// A 64-bit FNV-1a hash of `bytes`. The same in every version and on every
/// system, so a copy written before an update still checks out after it,
/// which std's own hashers don't promise. Not for adversaries: it tells a
/// complete copy from one cut short, and a file from the same file changed.
pub(crate) fn checksum(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// Milliseconds since 1970.
pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

#[cfg(unix)]
pub(crate) fn effective_uid() -> u32 {
    unsafe extern "C" {
        safe fn geteuid() -> u32;
    }
    geteuid()
}

/// Flush `dir`, so that a new file in it survives a power cut. Windows
/// can't open a folder as a file without extra flags, and NTFS logs the new
/// entry with the file's own flush.
pub(crate) fn sync_folder(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

#[cfg(unix)]
pub(crate) fn path_bytes(path: &Path) -> Vec<u8> {
    std::os::unix::ffi::OsStrExt::as_bytes(path.as_os_str()).to_vec()
}

#[cfg(unix)]
pub(crate) fn path_from(bytes: &[u8]) -> Option<PathBuf> {
    Some(PathBuf::from(
        <std::ffi::OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(bytes),
    ))
}

#[cfg(windows)]
pub(crate) fn path_bytes(path: &Path) -> Vec<u8> {
    std::os::windows::ffi::OsStrExt::encode_wide(path.as_os_str())
        .flat_map(u16::to_le_bytes)
        .collect()
}

#[cfg(windows)]
pub(crate) fn path_from(bytes: &[u8]) -> Option<PathBuf> {
    let (units, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
        return None;
    }
    let wide: Vec<u16> = units.iter().map(|&unit| u16::from_le_bytes(unit)).collect();
    Some(<std::ffi::OsString as std::os::windows::ffi::OsStringExt>::from_wide(&wide).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, listing, no_spawns};

    /// No document has the file open (`Recovery::resolve`).
    fn none(_: &Path) -> Option<u64> {
        None
    }

    #[test]
    fn a_copy_reads_back_as_written_and_one_cut_short_doesnt() {
        let dir = TempDir::new("recovery-format");
        let document = dir.file("notes.md");
        let recovery = Recovery::at(Some(dir.0.join("recovery")));
        // Dropped, so unlocked, before it is read: on Windows the lock
        // keeps out every handle but its own.
        let copy = recovery
            .keep(&document, b"old\r\ntext\0")
            .unwrap()
            .path()
            .to_owned();
        let bytes = fs::read(copy).unwrap();
        let Parsed::Copy(header, start) = parse(&bytes) else {
            panic!("not a copy");
        };
        assert_eq!(header.document, document);
        assert_eq!(&bytes[start..], b"old\r\ntext\0");
        assert!(header.saved_at > 0);
        // Every length short of the whole, and a changed byte, are cut short.
        for len in 0..bytes.len() {
            assert!(matches!(parse(&bytes[..len]), Parsed::CutShort), "{len}");
        }
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(matches!(parse(&changed), Parsed::CutShort));
        // Another program's file, or a later version's copy: not ours.
        assert!(matches!(parse(b"something else entirely"), Parsed::Other));
        let mut later = bytes.clone();
        later[MAGIC.len()] = VERSION + 1;
        assert!(matches!(parse(&later), Parsed::Other));
    }

    #[test]
    fn the_checksum_is_fnv_1a() {
        assert_eq!(checksum(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(checksum(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(checksum(b"foobar"), 0x8594_4171_f739_67e8);
    }

    /// S16: the folder is 0700 and each copy 0600, both the user's. A
    /// folder found wider is narrowed; nothing is put beside the document.
    #[cfg(unix)]
    #[test]
    fn the_folder_and_the_copies_are_private() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = TempDir::new("recovery-private");
        let document = dir.file("docs/notes.md");
        let folder = dir.0.join("data/recovery");
        let recovery = Recovery::at(Some(folder.clone()));
        let kept = recovery.keep(&document, b"old").unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().mode() & 0o777;
        assert_eq!(mode(&folder), 0o700);
        assert_eq!(mode(kept.path()), 0o600);
        assert_eq!(fs::metadata(&folder).unwrap().uid(), effective_uid());
        assert_eq!(fs::metadata(kept.path()).unwrap().uid(), effective_uid());
        assert_eq!(listing(&dir.0.join("docs")), ["notes.md"]);
        kept.remove();
        assert!(listing(&folder).is_empty());

        fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
        recovery.keep(&document, b"old").unwrap().remove();
        assert_eq!(mode(&folder), 0o700);
    }

    /// S15's causes, each refused with nothing left behind: no folder for
    /// the app's data, a folder the user can't write, a file in its place,
    /// and a symlink in its place.
    #[test]
    fn a_folder_that_cant_take_a_copy_refuses() {
        let dir = TempDir::new("recovery-refuses");
        let document = dir.file("notes.md");
        assert!(Recovery::at(None).keep(&document, b"old").is_err());
        let file = dir.file("a-file");
        assert!(
            Recovery::at(Some(file.clone()))
                .keep(&document, b"old")
                .is_err()
        );
        assert_eq!(fs::read(&file).unwrap(), b"x");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let read_only = dir.0.join("read-only");
            fs::create_dir(&read_only).unwrap();
            fs::set_permissions(&read_only, fs::Permissions::from_mode(0o500)).unwrap();
            let refused = Recovery::at(Some(read_only.clone())).keep(&document, b"old");
            assert_eq!(
                refused.err().unwrap().kind(),
                io::ErrorKind::PermissionDenied
            );
            assert!(listing(&read_only).is_empty());

            let elsewhere = dir.0.join("elsewhere");
            fs::create_dir(&elsewhere).unwrap();
            let link = dir.0.join("link");
            std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
            assert!(Recovery::at(Some(link)).keep(&document, b"old").is_err());
            assert!(listing(&elsewhere).is_empty());
        }
    }

    /// S14 and S13's offer: a copy the same as its file goes without a
    /// word, as does one cut short; one that differs is offered, with its
    /// file and time, under the same number each time it is scanned.
    #[test]
    fn leftovers_the_same_as_their_file_go_and_the_others_are_offered() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-offers");
        let folder = dir.0.join("recovery");
        let same = dir.file("same.md");
        let differs = dir.file("differs.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        // Kept and never removed, but let go of, as when the app stops
        // mid-save.
        recovery.keep(&same, b"x").unwrap();
        let left = recovery
            .keep(&differs, b"before")
            .unwrap()
            .path()
            .to_owned();
        let cut = recovery
            .keep(&differs, b"cut short")
            .unwrap()
            .path()
            .to_owned();
        let bytes = fs::read(&cut).unwrap();
        fs::write(&cut, &bytes[..bytes.len() - 1]).unwrap();
        fs::write(dir.0.join("someone-else.txt"), "not ours").unwrap();
        fs::write(folder.join("other.copy"), "not ours either").unwrap();

        let offers = recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 1);
        assert_eq!(offers[0].path, differs.display().to_string());
        let saved_at = fs::read(&left).unwrap();
        let Parsed::Copy(header, _) = parse(&saved_at) else {
            panic!()
        };
        assert_eq!(offers[0].saved_at, header.saved_at);
        // Only the offered copy, and the file that isn't one, are left.
        let name = left.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(listing(&folder), [name.as_str(), "other.copy"]);
        // The same number on a second scan, and none for another file.
        assert_eq!(recovery.offers(None).unwrap(), offers);
        assert_eq!(recovery.offers(Some(&differs)).unwrap(), offers);
        assert!(recovery.offers(Some(&same)).unwrap().is_empty());
        // No folder yet: nothing to offer, and none made.
        let mut fresh = Recovery::at(Some(dir.0.join("none-yet")));
        assert!(fresh.offers(None).unwrap().is_empty());
        assert!(!dir.0.join("none-yet").exists());
    }

    #[test]
    fn restoring_puts_the_bytes_back_and_discarding_only_removes_the_copy() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-resolve");
        let folder = dir.0.join("recovery");
        let a = dir.file("a.md");
        let b = dir.file("b.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        recovery.keep(&a, b"A before\r\n").unwrap();
        recovery.keep(&b, b"B before\n").unwrap();
        fs::write(&a, "A, part-written").unwrap();
        fs::remove_file(&b).unwrap();
        let offers = recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 2);
        let id_of = |path: &Path| {
            offers
                .iter()
                .find(|offer| offer.path == path.display().to_string())
                .unwrap()
                .id
        };

        assert_eq!(
            recovery.resolve(id_of(&a), true, none),
            Ok(Resolved::Restored(a.clone()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"A before\r\n");
        // A missing file is made again.
        assert_eq!(
            recovery.resolve(id_of(&b), true, none),
            Ok(Resolved::Restored(b.clone()))
        );
        assert_eq!(fs::read(&b).unwrap(), b"B before\n");
        assert!(listing(&folder).is_empty());
        // Each answer once.
        assert!(recovery.resolve(id_of(&a), true, none).is_err());

        recovery.keep(&a, b"kept").unwrap();
        fs::write(&a, "the user's choice").unwrap();
        let offer = recovery.offers(None).unwrap()[0].id;
        assert_eq!(recovery.resolve(offer, false, none), Ok(Resolved::Removed));
        assert_eq!(fs::read(&a).unwrap(), b"the user's choice");
        assert!(listing(&folder).is_empty());
        assert!(recovery.resolve(offer, false, none).is_err());
    }

    /// Within one process: while a save holds its copy, a scan neither
    /// removes it, though it is the same as the file (S14's rule), nor
    /// offers it once the file has changed. Let go of, as when the app
    /// stops, it is offered.
    #[test]
    fn a_copy_a_save_holds_is_neither_removed_nor_offered() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-held");
        let folder = dir.0.join("recovery");
        let document = dir.0.join("notes.md");
        fs::write(&document, "before").unwrap();
        let kept = Recovery::at(Some(folder.clone()))
            .keep(&document, b"before")
            .unwrap();
        let name = listing(&folder);
        assert_eq!(name.len(), 1);
        // Another copy of the app, starting and opening the file.
        let mut other = Recovery::at(Some(folder.clone()));
        assert!(other.offers(None).unwrap().is_empty());
        assert!(other.offers(Some(&document)).unwrap().is_empty());
        assert_eq!(listing(&folder), name);
        // The save's first write.
        fs::write(&document, "part-written").unwrap();
        assert!(other.offers(None).unwrap().is_empty());
        assert_eq!(listing(&folder), name);

        drop(kept);
        let offers = other.offers(None).unwrap();
        assert_eq!(offers.len(), 1);
        assert_eq!(
            other.resolve(offers[0].id, true, none),
            Ok(Resolved::Restored(document.clone()))
        );
        assert_eq!(fs::read(&document).unwrap(), b"before");
        assert!(listing(&folder).is_empty());
    }

    /// A copy of a file an open document has isn't restored. It
    /// stays offered, untouched, until the document has closed.
    #[test]
    fn a_copy_of_a_file_a_document_has_open_is_not_restored() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-open");
        let mut recovery = Recovery::at(Some(dir.0.join("recovery")));
        let document = dir.0.join("notes.md");
        fs::write(&document, "before").unwrap();
        drop(recovery.keep(&document, b"before").unwrap());
        fs::write(&document, "part-written").unwrap();
        let offers = recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 1);
        let canonical = fs::canonicalize(&document).unwrap();
        let open = |file: &Path| (file == canonical).then_some(4);
        assert_eq!(
            recovery.resolve(offers[0].id, true, open),
            Ok(Resolved::Open(4))
        );
        assert_eq!(fs::read(&document).unwrap(), b"part-written");
        assert_eq!(recovery.offers(None).unwrap(), offers);
        // Removing it doesn't write over the file, so it goes.
        assert_eq!(
            recovery.resolve(offers[0].id, false, open),
            Ok(Resolved::Removed)
        );
        assert!(recovery.offers(None).unwrap().is_empty());
        assert_eq!(fs::read(&document).unwrap(), b"part-written");
    }

    /// A copy still being written, which a scan would take for one cut
    /// short, is left alone while its save holds it, and removed once
    /// nothing does.
    #[test]
    fn a_copy_being_written_is_left_alone() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-being-written");
        let folder = dir.0.join("recovery");
        fs::create_dir(&folder).unwrap();
        let copy = folder.join("1-2-3.copy");
        let mut writing = File::create(&copy).unwrap();
        writing.try_lock().unwrap();
        writing.write_all(&MAGIC[..4]).unwrap();
        let mut recovery = Recovery::at(Some(folder.clone()));
        assert!(recovery.offers(None).unwrap().is_empty());
        assert_eq!(listing(&folder), ["1-2-3.copy"]);
        drop(writing);
        assert!(recovery.offers(None).unwrap().is_empty());
        assert!(listing(&folder).is_empty());
    }

    /// `still_named`: a lock is on the copy its name leads to only while
    /// that name still leads to the locked file.
    #[test]
    fn a_lock_on_a_copy_whose_name_has_gone_is_on_nothing() {
        let dir = TempDir::new("recovery-still-named");
        let copy = dir.0.join("1-2-3.copy");
        fs::write(&copy, "x").unwrap();
        let held = File::open(&copy).unwrap();
        held.try_lock().unwrap();
        assert!(still_named(&copy));
        fs::remove_file(&copy).unwrap();
        assert!(!still_named(&copy));
        // Gone; or, on a Windows that keeps a removed name until its last
        // handle closes, refused.
        assert!(!matches!(Kept::lock(&copy), Ok(Lock::Held(_) | Lock::Busy)));
        // Another file under the name, which nothing holds.
        #[cfg(unix)]
        {
            fs::write(&copy, "y").unwrap();
            assert!(!still_named(&copy));
        }
    }

    /// The copy at `copy` as the app wrote it before it had its name: the
    /// same bytes, under `OLD_MAGIC`.
    fn left_before_the_name(copy: &Path) {
        let mut bytes = fs::read(copy).unwrap();
        assert!(bytes.starts_with(MAGIC));
        bytes[..OLD_MAGIC.len()].copy_from_slice(OLD_MAGIC);
        fs::write(copy, bytes).unwrap();
    }

    /// A copy under the header from before the app had its name reads as
    /// one under today's: whole, cut short, or a later version's.
    #[test]
    fn a_copy_under_the_old_header_reads_as_one_under_today_s() {
        let dir = TempDir::new("recovery-old-format");
        let document = dir.file("notes.md");
        let recovery = Recovery::at(Some(dir.0.join("recovery")));
        let copy = recovery
            .keep(&document, b"old\r\ntext\0")
            .unwrap()
            .path()
            .to_owned();
        left_before_the_name(&copy);
        let bytes = fs::read(copy).unwrap();
        let Parsed::Copy(header, start) = parse(&bytes) else {
            panic!("not a copy");
        };
        assert_eq!(header.document, document);
        assert_eq!(&bytes[start..], b"old\r\ntext\0");
        for len in 0..bytes.len() {
            assert!(matches!(parse(&bytes[..len]), Parsed::CutShort), "{len}");
        }
        let mut later = bytes.clone();
        later[MAGIC.len()] = VERSION + 1;
        assert!(matches!(parse(&later), Parsed::Other));
    }

    /// A copy left before the app had its name is offered, made again with
    /// today's header, and restored from that; one cut short, or the same
    /// as its file, goes without asking, as any copy does.
    #[test]
    fn a_copy_left_before_the_name_is_offered_and_made_again_with_today_s_header() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-old-offered");
        let folder = dir.0.join("recovery");
        let a = dir.file("a.md");
        let same = dir.file("same.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        let old = recovery
            .keep(&a, b"A before\r\n")
            .unwrap()
            .path()
            .to_owned();
        let same_copy = recovery.keep(&same, b"x").unwrap().path().to_owned();
        let cut = recovery.keep(&a, b"cut short").unwrap().path().to_owned();
        for copy in [&old, &same_copy, &cut] {
            left_before_the_name(copy);
        }
        let bytes = fs::read(&cut).unwrap();
        fs::write(&cut, &bytes[..bytes.len() - 1]).unwrap();
        fs::write(&a, "A, part-written").unwrap();
        let before = fs::read(&old).unwrap();

        let offers = recovery.offers(None).unwrap();
        assert_eq!(offers.len(), 1);
        assert_eq!(offers[0].path, a.display().to_string());
        let Parsed::Copy(header, _) = parse(&before) else {
            panic!()
        };
        assert_eq!(offers[0].saved_at, header.saved_at);
        // One copy left: a new one, its bytes the old one's under today's
        // header.
        let left = listing(&folder);
        assert_eq!(left.len(), 1);
        let new = folder.join(&left[0]);
        assert_ne!(new, old);
        let mut expected = before.clone();
        expected[..MAGIC.len()].copy_from_slice(MAGIC);
        assert_eq!(fs::read(&new).unwrap(), expected);
        // The same number on the next scan, with nothing made again.
        assert_eq!(recovery.offers(None).unwrap(), offers);
        assert_eq!(listing(&folder), left);

        assert_eq!(
            recovery.resolve(offers[0].id, true, none),
            Ok(Resolved::Restored(a.clone()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"A before\r\n");
        assert!(listing(&folder).is_empty());
    }

    /// A copy left before the app had its name that can't be made again
    /// stays as it is, offered, and restores from that; the next scan that
    /// can make it again does, keeping the number it was offered by.
    #[cfg(unix)]
    #[test]
    fn a_copy_left_before_the_name_that_cant_be_made_again_is_offered_as_it_is() {
        use std::os::unix::fs::PermissionsExt;
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-old-stays");
        let folder = dir.0.join("recovery");
        let a = dir.file("a.md");
        let b = dir.file("b.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        let old_a = recovery.keep(&a, b"A before").unwrap().path().to_owned();
        let old_b = recovery.keep(&b, b"B before").unwrap().path().to_owned();
        left_before_the_name(&old_a);
        left_before_the_name(&old_b);
        fs::write(&a, "A, part-written").unwrap();
        fs::write(&b, "B, part-written").unwrap();
        let before_b = fs::read(&old_b).unwrap();

        // A folder nothing new can be made in.
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        let offers = recovery.offers(None).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(offers.len(), 2);
        let mut names = listing(&folder);
        let mut expected: Vec<String> = [&old_a, &old_b]
            .iter()
            .map(|copy| copy.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        names.sort();
        expected.sort();
        assert_eq!(names, expected);
        let id_of = |path: &Path| {
            offers
                .iter()
                .find(|offer| offer.path == path.display().to_string())
                .unwrap()
                .id
        };
        // Restored from the copy under the old header.
        assert_eq!(
            recovery.resolve(id_of(&a), true, none),
            Ok(Resolved::Restored(a.clone()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"A before");

        // The next scan makes b's again, offered by the number it had.
        assert_eq!(
            recovery.offers(None).unwrap(),
            offers
                .iter()
                .filter(|offer| offer.id == id_of(&b))
                .cloned()
                .collect::<Vec<_>>()
        );
        let left = listing(&folder);
        assert_eq!(left.len(), 1);
        let new = folder.join(&left[0]);
        assert_ne!(new, old_b);
        let mut expected = before_b;
        expected[..MAGIC.len()].copy_from_slice(MAGIC);
        assert_eq!(fs::read(&new).unwrap(), expected);
        assert_eq!(
            recovery.resolve(id_of(&b), true, none),
            Ok(Resolved::Restored(b.clone()))
        );
        assert_eq!(fs::read(&b).unwrap(), b"B before");
        assert!(listing(&folder).is_empty());
    }

    /// A save holds its copy (today's header) while a copy of the same
    /// file, left before the app had its name, is scanned: the save's copy
    /// is left alone, and the old one is offered and made again.
    #[test]
    fn a_save_s_copy_is_left_alone_while_an_old_copy_of_its_file_is_made_again() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-old-beside-save");
        let folder = dir.0.join("recovery");
        let a = dir.file("a.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        let old = recovery.keep(&a, b"A long ago").unwrap().path().to_owned();
        left_before_the_name(&old);
        fs::write(&a, "A before").unwrap();
        // A save under way: its copy held, its first write made.
        let saving = recovery.keep(&a, b"A before").unwrap();
        fs::write(&a, "A, part-written").unwrap();
        let held = saving.path().to_owned();
        // On Windows the save's lock keeps every other handle out, and its
        // own handle only writes, so the copy is known there by its name,
        // its lock and its length. Unix locks don't keep readers out.
        let held_len = fs::metadata(&held).unwrap().len();
        #[cfg(unix)]
        let held_bytes = fs::read(&held).unwrap();

        let offers = recovery.offers(Some(&a)).unwrap();
        assert_eq!(offers.len(), 1);
        assert!(!old.exists());
        assert!(matches!(Kept::lock(&held), Ok(Lock::Busy)));
        assert_eq!(fs::metadata(&held).unwrap().len(), held_len);
        #[cfg(unix)]
        assert_eq!(fs::read(&held).unwrap(), held_bytes);
        assert_eq!(listing(&folder).len(), 2);
        // The save done: its copy goes, and the old text is still offered.
        fs::write(&a, "A saved").unwrap();
        saving.remove();
        assert_eq!(recovery.offers(None).unwrap(), offers);
        assert_eq!(
            recovery.resolve(offers[0].id, true, none),
            Ok(Resolved::Restored(a.clone()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"A long ago");
        assert!(listing(&folder).is_empty());
    }

    /// The answer to an offer whose copy another copy of the app holds (its
    /// scan, or its own answer) fails, saying so, and stays on offer; one
    /// whose copy another copy of the app has removed is withdrawn.
    #[test]
    fn answering_for_a_copy_in_use_elsewhere_fails_and_can_be_tried_again() {
        let _quiet = no_spawns();
        let dir = TempDir::new("recovery-busy");
        let folder = dir.0.join("recovery");
        let a = dir.file("a.md");
        let mut recovery = Recovery::at(Some(folder.clone()));
        let copy = recovery.keep(&a, b"A before").unwrap().path().to_owned();
        fs::write(&a, "A, part-written").unwrap();
        let offer = recovery.offers(None).unwrap()[0].id;

        let elsewhere = File::open(&copy).unwrap();
        elsewhere.try_lock().unwrap();
        for restore in [true, false] {
            let error = recovery.resolve(offer, restore, none).unwrap_err();
            assert!(error.contains("another copy of AnotherMD"), "{error}");
        }
        assert_eq!(fs::read(&a).unwrap(), b"A, part-written");
        assert!(copy.exists());
        drop(elsewhere);
        assert_eq!(
            recovery.resolve(offer, true, none),
            Ok(Resolved::Restored(a.clone()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"A before");

        recovery.keep(&a, b"kept").unwrap();
        fs::write(&a, "changed").unwrap();
        let offers = recovery.offers(None).unwrap();
        let copy = listing(&folder);
        // Restored or removed by another copy of the app.
        fs::remove_file(folder.join(&copy[0])).unwrap();
        let error = recovery.resolve(offers[0].id, true, none).unwrap_err();
        assert!(error.contains("gone"), "{error}");
        assert!(recovery.resolve(offers[0].id, false, none).is_err());
        assert_eq!(fs::read(&a).unwrap(), b"changed");
    }
}
