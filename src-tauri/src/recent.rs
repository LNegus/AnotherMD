// Recent files: the last 10 files opened or saved, most recent
// first, kept across restarts.
//
// Every open (`open_path` in document.rs: the open dialog's, a restored
// recovery copy's, a recent file's, and the command line's) and every
// write (`write_document`: Save and Save As) records its file here. The
// toolbar's Recent menu gets the list (`recent_files`), opens an entry
// (`open_recent`) and clears the list (`clear_recent_files`). The window
// with no file open lists the newest too, each with its folder
// written from the home folder (`from_home`).
//
// The webview names an entry by the path Rust gave it, and Rust opens only
// a path in its own list: the string is looked up there, and what is opened
// is the list's own path, never the webview's. An entry whose file is gone
// drops out when it is chosen.
//
// Paths are kept as the user picked them, not canonical: a file opened by a
// symlink, from the list too, keeps the folder its images are relative to.
// Two entries for the same file are found by their canonical paths, and on
// Windows by those paths ignoring case. Only paths that are valid Unicode
// are kept, since the list is JSON text; any other path is left out of it
// rather than changed.
//
// The list is one file in the app's config folder, a JSON array of path
// strings, most recent first. It is written whole, to a new temporary file
// beside it, flushed to disk, then renamed over it, so a crash leaves the
// old list or the new one, never part of one. The temporary file is made
// only where nothing is, so a file or symlink already at its name is never
// written through or removed (`create_temp`). A missing, unreadable or
// malformed file reads as an empty list, which the next change replaces
// with a fresh file. If the list can't be written, it is still kept in
// memory, and the next change writes it whole. Two copies of the app each
// keep their own list, and the one that changes it last writes the file.
//
// MarkText's desktop app keeps its recent documents the same way, as a JSON
// array of paths in its user-data folder, written through a temporary file
// (packages/desktop/src/main/menu/recentDocuments.ts at 56520f8, MIT). It
// compares paths exactly and doesn't flush, so this is written afresh.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::State;

use crate::document::{Documents, Opened, lock, open_path};
use crate::page::Page;

/// How many files the list keeps.
const LIMIT: usize = 10;

/// The list's file, in the app's config folder.
const FILE_NAME: &str = "recent-files.json";

/// The recent files: the paths, most recent first, and the file they are
/// kept in, if the app has a config folder.
#[derive(Default)]
pub(crate) struct Recent {
    file: Option<PathBuf>,
    entries: Vec<PathBuf>,
}

/// An entry, as the webview gets it.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct RecentFile {
    /// The file's path: shown in full as a tooltip, and what `open_recent`
    /// takes back to name the entry.
    path: String,
    /// Its name, which the menu lists.
    name: String,
    /// The folder it is in, which tells two files of the same name apart.
    folder: String,
    /// That folder as the window with no file open shows it: from
    /// the home folder, `Documents\trips`, when it is inside it; the home
    /// folder's own name when it is the home folder; and in full anywhere
    /// else (`from_home`).
    #[serde(rename = "fromHome")]
    from_home: String,
}

impl Recent {
    /// The list kept in `folder`, the app's config folder, as the app last
    /// left it. With no folder, the list lives in memory only.
    pub(crate) fn load(folder: Option<PathBuf>) -> Self {
        let file = folder.map(|folder| folder.join(FILE_NAME));
        let entries = file.as_deref().map(read_list).unwrap_or_default();
        Recent { file, entries }
    }

    #[cfg(test)]
    pub(crate) fn paths(&self) -> Vec<&PathBuf> {
        self.entries.iter().collect()
    }

    /// The entries, most recent first, for the menu and the window with no
    /// file open, each folder written from the user's home folder.
    pub(crate) fn listed(&self) -> Vec<RecentFile> {
        self.listed_from(std::env::home_dir().as_deref())
    }

    /// The entries, most recent first, each folder written from `home`.
    fn listed_from(&self, home: Option<&Path>) -> Vec<RecentFile> {
        self.entries
            .iter()
            .filter_map(|path| {
                let folder = path.parent()?;
                Some(RecentFile {
                    path: path.to_str()?.to_owned(),
                    name: path.file_name()?.to_string_lossy().into_owned(),
                    folder: folder.display().to_string(),
                    from_home: from_home(folder, home),
                })
            })
            .collect()
    }

    /// The entry the webview names `shown`, the path Rust gave it.
    pub(crate) fn find(&self, shown: &str) -> Option<&Path> {
        self.entries
            .iter()
            .find(|path| path.to_str() == Some(shown))
            .map(PathBuf::as_path)
    }

    /// `path` was just opened or written: make it the most recent, in place
    /// of any entry for the same file, and keep the newest `LIMIT`. A path
    /// that isn't valid Unicode is left out. The list is changed even if it
    /// can't be written, which is the error returned.
    pub(crate) fn record(&mut self, path: &Path) -> io::Result<()> {
        let path = std::path::absolute(path)?;
        if path.to_str().is_none() || self.entries.first() == Some(&path) {
            return Ok(());
        }
        let file = same_file(&path);
        self.entries.retain(|entry| same_file(entry) != file);
        self.entries.insert(0, path);
        self.entries.truncate(LIMIT);
        self.write()
    }

    /// Take `path` out of the list: its file is gone.
    pub(crate) fn remove(&mut self, path: &Path) -> io::Result<()> {
        self.entries.retain(|entry| entry != path);
        self.write()
    }

    /// Empty the list.
    pub(crate) fn clear(&mut self) -> io::Result<()> {
        self.entries.clear();
        self.write()
    }

    fn write(&self) -> io::Result<()> {
        let Some(file) = &self.file else {
            return Ok(());
        };
        let paths: Vec<&str> = self.entries.iter().filter_map(|p| p.to_str()).collect();
        let mut json = serde_json::to_vec_pretty(&paths)?;
        json.push(b'\n');
        write_whole(file, &json)
    }
}

/// The paths in the list file at `file`: absolute ones, without repeats,
/// at most `LIMIT`. Empty if the file is missing, unreadable, or not a JSON
/// array of strings.
fn read_list(file: &Path) -> Vec<PathBuf> {
    let Ok(bytes) = fs::read(file) else {
        return Vec::new();
    };
    let Ok(paths) = serde_json::from_slice::<Vec<String>>(&bytes) else {
        return Vec::new();
    };
    let mut entries: Vec<PathBuf> = Vec::new();
    for path in paths.into_iter().map(PathBuf::from) {
        if entries.len() == LIMIT {
            break;
        }
        let key = fold(path.as_os_str(), cfg!(windows));
        let repeat = entries
            .iter()
            .any(|entry| fold(entry.as_os_str(), cfg!(windows)) == key);
        if path.is_absolute() && !repeat {
            entries.push(path);
        }
    }
    entries
}

/// What two paths to the same file have in common: the file's canonical
/// path; or, for a file that is gone (or not made yet), the file a write
/// to the path would make (`to_make`); or, if that can't be found either,
/// the path itself. On Windows, ignoring case. Also how Rust tells which
/// document has a file (document.rs, `holding`), so it must name the file
/// a save to the path writes. Two names of one file that no link joins, as
/// a hard link's are, have two canonical paths, so `holding` compares
/// their `file_key`s too.
pub(crate) fn same_file(path: &Path) -> OsString {
    let file = fs::canonicalize(path)
        .ok()
        .or_else(|| to_make(path))
        .unwrap_or_else(|| path.to_owned());
    fold(file.as_os_str(), cfg!(windows))
}

/// Which file a path names (`file_key`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileKey {
    volume: u64,
    file: u128,
}

/// Which file `path` names now, through any link on the way: the same for
/// every name the file has, a hard link's included (`ln notes.md
/// notes.html`), which `same_file` takes as two files. On Unix the device
/// and the inode; on Windows the volume's serial number and the file's
/// 128-bit id, which is unique on ReFS too, where the older 64-bit index
/// isn't. `None` if no file is there, or it can't be told which: on
/// Windows, a file system without file ids, such as FAT, which has no hard
/// links either.
///
/// Only compared with another file's key, looked up at the same time, and
/// never kept: once a file is deleted, its key can be another file's.
///
/// Its metadata is all that is read. On Unix nothing is opened, so a pipe
/// in the file's place can't hold this up.
#[cfg(unix)]
pub(crate) fn file_key(path: &Path) -> Option<FileKey> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::metadata(path).ok()?;
    Some(FileKey {
        volume: metadata.dev(),
        file: u128::from(metadata.ino()),
    })
}

/// `file_key` on Windows. std's `MetadataExt` has only the 64-bit index,
/// and only behind an unstable feature (`windows_by_handle`). Some drives
/// answer with an id of all zeros for every file, as WebDAV and some
/// virtual drives do for the older `GetFileInformationByHandle`, which
/// would make every file on them the same file: their keys are `None`
/// (`FileKey::trusted`), so their files are told apart by path.
#[cfg(windows)]
pub(crate) fn file_key(path: &Path) -> Option<FileKey> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx,
    };
    // Opened as std's own `fs::metadata` opens it: for no access at all,
    // which a file that can't be read allows too, sharing everything, so
    // no other program's open, write or delete is turned away meanwhile.
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    let mut info = FILE_ID_INFO::default();
    // SAFETY: `info` is a FILE_ID_INFO, of the size given, for the call to
    // fill, and the handle stays open until `file` drops, after the call.
    let filled = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut info).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if filled == 0 {
        return None;
    }
    FileKey::trusted(
        info.VolumeSerialNumber,
        u128::from_le_bytes(info.FileId.Identifier),
    )
}

impl FileKey {
    /// The key of the file Windows gives the id `file` on the volume whose
    /// serial number is `volume`, or `None` if `file` is all zeros. An id
    /// of zero is no file's own: it is what a drive that has no ids to give
    /// may answer for every file instead of failing, and then every file on
    /// it would have the same key, and opening a second file from it would
    /// show the first one's tab. The volume's serial number alone doesn't
    /// count: a drive with none may still give its files ids of their own.
    #[cfg(any(windows, test))]
    fn trusted(volume: u64, file: u128) -> Option<FileKey> {
        (file != 0).then_some(FileKey { volume, file })
    }
}

/// How many links `to_make` follows before it gives up, as Linux does
/// (MAXSYMLINKS): links that lead round in a loop.
const LINKS: u32 = 40;

/// The file a write to `path` makes, where there is no file to write
/// over: its folder's canonical path and its name, which is the file's
/// canonical path once it is made, and what it was while it was there. If
/// that name is a link to nothing, a write through it makes the file the
/// link names (in_place.rs, `create`), so this follows the link, and any
/// link to nothing that leads to, as the write does. `None` if no file
/// could be made: the folder can't be found, or the links go round.
fn to_make(path: &Path) -> Option<PathBuf> {
    let mut path = path.to_owned();
    for _ in 0..=LINKS {
        let (folder, name) = (path.parent()?, path.file_name()?);
        if folder.as_os_str().is_empty() {
            return None;
        }
        let folder = fs::canonicalize(folder).ok()?;
        let at = folder.join(name);
        match fs::read_link(&at) {
            // Relative to the link's own folder, as the system takes it.
            // On Windows, joining onto a canonical (`\\?\`) folder takes
            // any `..` out, which would otherwise be read as a name.
            Ok(target) => path = folder.join(target),
            Err(_) => return Some(at),
        }
    }
    None
}

/// `folder` written from `home`, the user's home folder, as the window
/// with no file open shows it: `Documents\trips` for the home folder's
/// own `Documents\trips`, and `me` for a home folder named `me`. A
/// folder outside it, or with no home folder known, is written in full.
/// The two are compared part by part, and on Windows as Windows compares
/// paths (`fold`), so a folder picked with its letters in another case,
/// or with the `\\?\` prefix, is still inside. Only for the eye: nothing
/// is opened by it.
fn from_home(folder: &Path, home: Option<&Path>) -> String {
    let whole = || folder.display().to_string();
    // A home folder that is a whole drive or `/` would leave a folder
    // inside it only its own parts.
    let Some((home, name)) = home.and_then(|home| Some((home, home.file_name()?))) else {
        return whole();
    };
    let windows = cfg!(windows);
    let mut parts = folder.components();
    let inside = home.components().all(|part| {
        parts
            .next()
            .is_some_and(|own| fold(own.as_os_str(), windows) == fold(part.as_os_str(), windows))
    });
    if !inside {
        return whole();
    }
    let rest: PathBuf = parts.collect();
    if rest.as_os_str().is_empty() {
        name.to_string_lossy().into_owned()
    } else {
        rest.display().to_string()
    }
}

/// `path`, compared as Windows compares paths if `windows`: without the
/// `\\?\` prefix that a canonical path has and the path as picked hasn't,
/// and in lower case. Elsewhere, unchanged.
fn fold(path: &OsStr, windows: bool) -> OsString {
    if !windows {
        return path.to_owned();
    }
    let path = path.to_string_lossy();
    let path = match path.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_owned(),
        },
        None => path.into_owned(),
    };
    path.to_lowercase().into()
}

/// How many names `create_temp` tries for the temporary file.
pub(crate) const TEMP_NAMES: u32 = 16;

/// Make `file` hold `bytes`, all or nothing: write them to a new temporary
/// file beside it (`create_temp`), flush that to disk, then rename it over
/// `file`. If any step fails, `file` is as it was, and the temporary file is
/// removed if this call made it. Nothing else is ever removed or written:
/// whatever was at a temporary name already is left as it was. The session
/// file (session.rs) is written this way too.
pub(crate) fn write_whole(file: &Path, bytes: &[u8]) -> io::Result<()> {
    // Already written whole either way, so for the list a folder that
    // couldn't be flushed changes nothing.
    put_whole(file, bytes).map(|_flushed| ())
}

/// `write_whole`, for a record that counts as written only once it would
/// survive a power cut too (the session, session.rs): fails as well if
/// `file` holds `bytes` but its folder couldn't be flushed since, so that
/// the rename may not survive one. The caller then can't say which of the
/// two the file holds on disk, and writes it again.
pub(crate) fn write_whole_flushed(file: &Path, bytes: &[u8]) -> io::Result<()> {
    put_whole(file, bytes)?.map_err(|e| {
        io::Error::new(
            e.kind(),
            format!(
                "it was written, but its folder couldn't be flushed, so a power cut could undo that: {e}"
            ),
        )
    })
}

/// Make `file` hold `bytes` (`write_whole`), then flush its folder, so the
/// rename itself survives a power cut. The outer result is whether `file`
/// holds `bytes`; the inner one, whether the folder was flushed since.
fn put_whole(file: &Path, bytes: &[u8]) -> io::Result<io::Result<()>> {
    let (Some(folder), Some(name)) = (file.parent(), file.file_name()) else {
        return Err(io::Error::other(format!("{}: not a file", file.display())));
    };
    fs::create_dir_all(folder)?;
    let (temp, out) = create_temp(folder, name)?;
    // Renaming over `file` replaces whatever is there, a symlink too, and
    // never writes through it.
    if let Err(e) = fill(out, bytes).and_then(|()| fs::rename(&temp, file)) {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    #[cfg(unix)]
    let flushed = File::open(folder).and_then(|folder| folder.sync_all());
    #[cfg(not(unix))]
    let flushed = Ok(());
    Ok(flushed)
}

/// The temporary file for the file `name` in `folder`: `.<name>.<this
/// process's id>.<n>.tmp`, so another copy of the app writing at the same
/// time uses another (within the app, the state's lock in document.rs lets
/// one write at a time).
fn temp_name(name: &OsStr, n: u32) -> OsString {
    let mut temp = OsString::from(".");
    temp.push(name);
    temp.push(format!(".{}.{n}.tmp", std::process::id()));
    temp
}

/// Make a new, empty temporary file for the file `name` in `folder`, and
/// return its path and the file. `create_new` makes a file only where there
/// is nothing, not even a symlink, so it never opens, follows or cuts short
/// anything already there: a name that is taken (one a crash left behind,
/// say, from a process that had this id) is passed over for the next.
fn create_temp(folder: &Path, name: &OsStr) -> io::Result<(PathBuf, File)> {
    let mut options = File::options();
    options.write(true).create_new(true);
    // The list, and the session, say which files the user works on:
    // theirs alone.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    for n in 0..TEMP_NAMES {
        let temp = folder.join(temp_name(name, n));
        match options.open(&temp) {
            Ok(file) => return Ok((temp, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        format!(
            "no temporary file could be made in {}: the {TEMP_NAMES} names tried are taken",
            folder.display()
        ),
    ))
}

/// Write `bytes` to `out`, flush them to disk, and close it.
fn fill(mut out: File, bytes: &[u8]) -> io::Result<()> {
    out.write_all(bytes)?;
    out.sync_all()
}

/// The recent files, most recent first: each one's path, name and folder,
/// for the toolbar's Recent menu.
#[tauri::command]
pub async fn recent_files(state: State<'_, Mutex<Documents>>) -> Result<Vec<RecentFile>, String> {
    Ok(lock(&state)?.recent.listed())
}

/// Open the recent file whose path, as `recent_files` gave it, is `path`
/// (`open_entry`). Returns it as `open_file` does: a new document, or the
/// one that has the file open already.
/// A page that has gone (page.rs) opens nothing.
#[tauri::command]
pub async fn open_recent(
    page: Page,
    path: String,
    state: State<'_, Mutex<Documents>>,
) -> Result<Opened, String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    open_entry(&mut documents, &path)
}

/// Empty the recent files. Not for a page that has gone (page.rs).
#[tauri::command]
pub async fn clear_recent_files(
    page: Page,
    state: State<'_, Mutex<Documents>>,
) -> Result<(), String> {
    let mut documents = lock(&state)?;
    documents.for_page(page)?;
    documents.recent.clear().map_err(|e| {
        format!(
            "the list is empty for now, but it couldn't be saved, so the files may be back when AnotherMD next starts ({e})"
        )
    })
}

/// Open the entry of the recent files that the webview names `shown`
/// (`open_path`, which makes it the most recent). Refuses, reading nothing,
/// a path that isn't in the list. If its file is gone, the entry drops out
/// of the list, and the error says so; but not if a document has it open,
/// which `open_path` gives back without reading it.
pub(crate) fn open_entry(open: &mut Documents, shown: &str) -> Result<Opened, String> {
    let Some(path) = open.recent.find(shown).map(Path::to_owned) else {
        return Err(format!(
            "{shown} isn't in the recent files, so it wasn't opened"
        ));
    };
    match open_path(open, path.clone()) {
        Ok(opened) => Ok(opened),
        // A symlink whose file is gone counts as gone.
        Err(_) if matches!(path.try_exists(), Ok(false)) => {
            // Out of the list in memory, even if the file can't be written.
            let _ = open.recent.remove(&path);
            Err(format!(
                "{shown} is no longer there: it was moved or deleted, so it was taken off the recent files"
            ))
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, listing};

    /// `folder`/sub/../`name`, with the `..` kept: another path to the
    /// file `folder`/`name`, if `folder`/sub is a folder. Built as text,
    /// and on Windows without the `\\?\` in front that a canonical path
    /// has (TempDir's are): joined onto that, `..` would be dropped, and
    /// written after it, it is a name like any other, not the folder above.
    fn roundabout(folder: &Path, name: &str) -> PathBuf {
        let folder = folder.display().to_string();
        let folder = folder.strip_prefix(r"\\?\").unwrap_or(&folder);
        PathBuf::from(format!(
            "{folder}{sep}sub{sep}..{sep}{name}",
            sep = std::path::MAIN_SEPARATOR
        ))
    }

    /// The list kept in `dir`, as a new start of the app reads it.
    fn restart(dir: &TempDir) -> Recent {
        Recent::load(Some(dir.0.clone()))
    }

    fn list_file(dir: &TempDir) -> PathBuf {
        dir.0.join(FILE_NAME)
    }

    #[test]
    fn most_recent_first_without_repeats() {
        let dir = TempDir::new("recent-order");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.file(name));
        let mut recent = Recent::default();
        for path in [&a, &b, &c] {
            recent.record(path).unwrap();
        }
        assert_eq!(recent.paths(), [&c, &b, &a]);

        // Again: moved to the top, not listed twice.
        recent.record(&a).unwrap();
        assert_eq!(recent.paths(), [&a, &c, &b]);
        recent.record(&a).unwrap();
        assert_eq!(recent.paths(), [&a, &c, &b]);
    }

    #[test]
    fn another_path_to_the_same_file_replaces_its_entry() {
        let dir = TempDir::new("recent-same-file");
        let a = dir.file("docs/a.md");
        dir.file("docs/sub/other.md");
        let b = dir.file("b.md");
        let mut recent = Recent::default();
        recent.record(&a).unwrap();
        recent.record(&b).unwrap();

        // By `..`: the same file, listed once, by the path used last. On
        // Windows, `record` takes the `..` out (`std::path::absolute`),
        // which leaves the path without `\\?\`: another path to it still.
        let around = roundabout(&dir.0.join("docs"), "a.md");
        assert!(around.exists());
        recent.record(&around).unwrap();
        assert_eq!(recent.paths(), [&std::path::absolute(&around).unwrap(), &b]);

        // And by a symlink.
        #[cfg(unix)]
        {
            let link = dir.0.join("link.md");
            std::os::unix::fs::symlink(&a, &link).unwrap();
            recent.record(&link).unwrap();
            assert_eq!(recent.paths(), [&link, &b]);
            recent.record(&a).unwrap();
            assert_eq!(recent.paths(), [&a, &b]);
        }
    }

    /// A hard link is the same file by `file_key`, though not by
    /// `same_file`; and so is a symlink, through which it is looked up. A
    /// copy, with the same bytes, is another file, and nothing has no key.
    #[test]
    fn a_hard_link_has_its_files_key_and_a_copy_doesnt() {
        let dir = TempDir::new("recent-file-key");
        let a = dir.file("a.md");
        fs::write(&a, "A\n").unwrap();
        let hard = dir.0.join("hard.md");
        fs::hard_link(&a, &hard).unwrap();
        let copy = dir.0.join("copy.md");
        fs::copy(&a, &copy).unwrap();

        assert!(file_key(&a).is_some());
        assert_eq!(file_key(&hard), file_key(&a));
        assert_ne!(same_file(&hard), same_file(&a));
        assert_ne!(file_key(&copy), file_key(&a));
        assert_eq!(file_key(&dir.0.join("gone.md")), None);
        #[cfg(unix)]
        {
            let link = dir.0.join("link.md");
            std::os::unix::fs::symlink(&hard, &link).unwrap();
            assert_eq!(file_key(&link), file_key(&a));
        }
    }

    /// Windows' answer for a file is trusted unless its file id is all
    /// zeros, which a drive with no ids to give may answer for every file:
    /// then the file has no key, and is compared by path. No drive the
    /// tests can reach answers zeros, so the check is tested on its own.
    #[test]
    fn an_all_zero_file_id_is_no_key_and_a_real_one_is_trusted() {
        assert_eq!(FileKey::trusted(0, 0), None);
        assert_eq!(FileKey::trusted(0x1234_abcd, 0), None);
        let real = FileKey::trusted(0x1234_abcd, 0x0002_0000_0000_1a2b);
        assert_eq!(
            real,
            Some(FileKey {
                volume: 0x1234_abcd,
                file: 0x0002_0000_0000_1a2b
            })
        );
        // A volume with no serial number may still give its files ids.
        assert_eq!(FileKey::trusted(0, 7), Some(FileKey { volume: 0, file: 7 }));
        // Real ids tell files apart, on one volume and across two.
        assert_ne!(FileKey::trusted(5, 1), FileKey::trusted(5, 2));
        assert_ne!(FileKey::trusted(5, 1), FileKey::trusted(6, 1));
    }

    /// A link to nothing is the file a write through it would make, as a
    /// save does (in_place.rs): by the link's own path, relative to the
    /// link's folder, through other links and folder links, and still once
    /// the file is made. Links in a loop don't hang.
    #[cfg(unix)]
    #[test]
    fn a_link_to_nothing_is_the_file_a_write_through_it_makes() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new("recent-dangling");
        let gone = dir.0.join("gone.md");
        let sub = dir.0.join("sub");
        fs::create_dir(&sub).unwrap();
        let folder_link = dir.0.join("folder");
        symlink(&sub, &folder_link).unwrap();
        let links = [
            ("absolute.md", gone.clone()),
            ("relative.md", PathBuf::from("gone.md")),
            ("around.md", PathBuf::from("sub/../gone.md")),
            ("chain.md", PathBuf::from("relative.md")),
            // In the linked folder, so `..` leads above sub, not above the
            // link.
            ("sub/up.md", PathBuf::from("../gone.md")),
        ];
        for (name, target) in &links {
            symlink(target, dir.0.join(name)).unwrap();
        }
        let through_folder = folder_link.join("up.md");
        let mut paths: Vec<PathBuf> = links.iter().map(|(name, _)| dir.0.join(name)).collect();
        paths.push(through_folder);
        for path in &paths {
            assert_eq!(same_file(path), same_file(&gone), "{}", path.display());
        }
        assert_ne!(same_file(&dir.0.join("sub/gone.md")), same_file(&gone));

        // Made through one of them, it is the same file, and still is.
        fs::write(&paths[3], "made").unwrap();
        assert_eq!(fs::read_to_string(&gone).unwrap(), "made");
        for path in &paths {
            assert_eq!(same_file(path), same_file(&gone), "{}", path.display());
        }

        // Round in a loop: no file, so the path itself.
        let (one, two) = (dir.0.join("one.md"), dir.0.join("two.md"));
        symlink(&two, &one).unwrap();
        symlink(&one, &two).unwrap();
        assert_eq!(same_file(&one), one.as_os_str());
        assert_ne!(same_file(&one), same_file(&two));
    }

    #[test]
    fn on_windows_case_and_the_verbatim_prefix_dont_count() {
        let fold = |path: &str, windows| fold(OsStr::new(path), windows);
        assert_eq!(fold(r"C:\Notes\A.md", true), fold(r"c:\notes\a.MD", true));
        assert_eq!(
            fold(r"\\?\C:\Notes\A.md", true),
            fold(r"C:\notes\a.md", true)
        );
        assert_eq!(
            fold(r"\\?\UNC\Server\Share\A.md", true),
            fold(r"\\server\share\a.md", true)
        );
        assert_ne!(fold(r"C:\Notes\A.md", true), fold(r"C:\Notes\B.md", true));
        // Elsewhere, case counts.
        assert_ne!(fold("/notes/A.md", false), fold("/notes/a.md", false));
        assert_eq!(fold("/notes/A.md", false), OsString::from("/notes/A.md"));
    }

    /// On Windows itself: the same file by a path in other case, and two
    /// files that are gone, by paths differing in case.
    #[cfg(windows)]
    #[test]
    fn on_windows_the_same_file_in_other_case_is_one_entry() {
        let dir = TempDir::new("recent-case");
        let a = dir.file("Notes.md");
        let shouted = dir.0.join("NOTES.MD");
        let mut recent = Recent::default();
        recent.record(&a).unwrap();
        recent.record(&shouted).unwrap();
        assert_eq!(recent.paths(), [&shouted]);

        let gone = dir.0.join("Gone.md");
        recent.record(&gone).unwrap();
        recent.record(&dir.0.join("gone.md")).unwrap();
        assert_eq!(recent.paths().len(), 2);
    }

    #[test]
    fn it_keeps_the_last_ten() {
        let dir = TempDir::new("recent-cap");
        let config = TempDir::new("recent-cap-config");
        let files: Vec<PathBuf> = (0..12).map(|i| dir.file(&format!("{i}.md"))).collect();
        let mut recent = restart(&config);
        for file in &files {
            recent.record(file).unwrap();
        }
        let newest: Vec<&PathBuf> = files.iter().rev().take(LIMIT).collect();
        assert_eq!(LIMIT, 10);
        assert_eq!(recent.paths(), newest);
        // And so does the file.
        assert_eq!(restart(&config).paths(), recent.paths());

        // An old one opened again comes back at the top, and the oldest of
        // the ten goes.
        recent.record(&files[0]).unwrap();
        assert_eq!(recent.paths()[0], &files[0]);
        assert_eq!(recent.paths().len(), LIMIT);
        assert!(!recent.paths().contains(&&files[2]));
        assert_eq!(restart(&config).paths(), recent.paths());
    }

    #[test]
    fn the_list_survives_a_restart() {
        let dir = TempDir::new("recent-restart");
        let config = TempDir::new("recent-restart-config");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let mut recent = restart(&config);
        assert!(recent.paths().is_empty());
        // Nothing written until something changes.
        assert!(!list_file(&config).exists());
        recent.record(&a).unwrap();
        recent.record(&b).unwrap();
        assert_eq!(restart(&config).paths(), [&b, &a]);

        // A file that is gone stays listed: the drive may come back. It
        // drops out when it is chosen (`open_entry`).
        fs::remove_file(&a).unwrap();
        let mut recent = restart(&config);
        assert_eq!(recent.paths(), [&b, &a]);
        recent.remove(&a).unwrap();
        assert_eq!(restart(&config).paths(), [&b]);
        recent.clear().unwrap();
        assert!(restart(&config).paths().is_empty());
        assert_eq!(fs::read_to_string(list_file(&config)).unwrap(), "[]\n");
    }

    #[test]
    fn the_config_folder_is_made_if_need_be() {
        let dir = TempDir::new("recent-new-folder");
        let config = dir.0.join("not/yet/made");
        let a = dir.file("a.md");
        let mut recent = Recent::load(Some(config.clone()));
        recent.record(&a).unwrap();
        assert_eq!(Recent::load(Some(config)).paths(), [&a]);
    }

    #[test]
    fn every_path_round_trips() {
        let dir = TempDir::new("recent-paths");
        let config = TempDir::new("recent-paths-config");
        let mut names = vec!["name with spaces.md", "ünïcødé 名前.md", "emoji 📝.md"];
        // Not file names on Windows.
        if cfg!(unix) {
            names.extend([
                "new\nline.md",
                "tab\tand\rreturn.md",
                "quote \" and backslash \\.md",
            ]);
        }
        let mut recent = restart(&config);
        let paths: Vec<PathBuf> = names.iter().map(|name| dir.file(name)).collect();
        for path in &paths {
            recent.record(path).unwrap();
        }
        let back = restart(&config);
        assert_eq!(back.paths(), recent.paths());
        assert_eq!(back.paths().len(), paths.len());
        for path in &paths {
            let shown = path.to_str().unwrap();
            assert_eq!(back.find(shown), Some(path.as_path()));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_path_that_isnt_unicode_is_left_out() {
        use std::os::unix::ffi::OsStrExt;
        let dir = TempDir::new("recent-not-unicode");
        let config = TempDir::new("recent-not-unicode-config");
        let a = dir.file("a.md");
        let latin1 = dir.0.join(std::ffi::OsStr::from_bytes(b"caf\xe9.md"));
        fs::write(&latin1, "x").unwrap();
        let mut recent = restart(&config);
        recent.record(&a).unwrap();
        recent.record(&latin1).unwrap();
        assert_eq!(recent.paths(), [&a]);
        assert_eq!(restart(&config).paths(), [&a]);
        assert!(
            serde_json::from_slice::<Vec<String>>(&fs::read(list_file(&config)).unwrap()).is_ok()
        );
    }

    #[test]
    fn a_corrupt_file_reads_as_an_empty_list_and_the_next_write_replaces_it() {
        let dir = TempDir::new("recent-corrupt");
        let a = dir.file("a.md");
        let corrupt: [&[u8]; 9] = [
            b"",
            b"[\"/half/a list",
            b"{\"files\": []}",
            b"\"/just/a/string.md\"",
            b"[1, 2]",
            b"[\"/a.md\", null]",
            b"null",
            b"\xff\xfe[\x00]\x00",
            b"\0\0\0\0",
        ];
        for bytes in corrupt {
            let config = TempDir::new("recent-corrupt-config");
            fs::write(list_file(&config), bytes).unwrap();
            let mut recent = restart(&config);
            assert!(recent.paths().is_empty(), "{bytes:?}");
            recent.record(&a).unwrap();
            assert_eq!(restart(&config).paths(), [&a], "{bytes:?}");
        }

        // Entries that can't have come from the app: relative ones, repeats
        // and more than ten are dropped, the rest kept.
        let config = TempDir::new("recent-corrupt-config");
        let mut paths: Vec<String> = vec!["".into(), "relative.md".into()];
        paths.extend((0..12).map(|i| dir.0.join(format!("{i}.md")).display().to_string()));
        paths.insert(3, paths[2].clone());
        fs::write(list_file(&config), serde_json::to_vec(&paths).unwrap()).unwrap();
        let expected: Vec<PathBuf> = (0..10).map(|i| dir.0.join(format!("{i}.md"))).collect();
        assert_eq!(
            restart(&config).paths(),
            expected.iter().collect::<Vec<_>>()
        );
    }

    #[test]
    fn a_list_file_that_cant_be_read_is_an_empty_list() {
        // A folder where the file should be: nothing to read, and nothing
        // can be written over it, which `record` reports while keeping the
        // list in memory.
        let dir = TempDir::new("recent-unreadable");
        let a = dir.file("a.md");
        let config = TempDir::new("recent-unreadable-config");
        fs::create_dir(list_file(&config)).unwrap();
        let mut recent = restart(&config);
        assert!(recent.paths().is_empty());
        assert!(recent.record(&a).is_err());
        assert_eq!(recent.paths(), [&a]);
        // No temporary file left behind.
        assert_eq!(listing(&config.0), [FILE_NAME]);

        // Not readable by its user: replaced whole on the next write.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let config = TempDir::new("recent-unreadable-mode");
            fs::write(list_file(&config), "[]").unwrap();
            fs::set_permissions(list_file(&config), fs::Permissions::from_mode(0o000)).unwrap();
            // Unless the tests run as root, who reads it anyway.
            if fs::read(list_file(&config)).is_err() {
                let mut recent = restart(&config);
                assert!(recent.paths().is_empty());
                recent.record(&a).unwrap();
                assert_eq!(restart(&config).paths(), [&a]);
            }
        }
    }

    #[test]
    fn the_write_replaces_the_file_whole_and_leaves_nothing_else() {
        let dir = TempDir::new("recent-whole");
        let config = TempDir::new("recent-whole-config");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let mut recent = restart(&config);
        recent.record(&a).unwrap();
        let before = fs::read(list_file(&config)).unwrap();

        // A reader holding the old file still reads all of it, and only
        // it: the new list went to another file, renamed over this one,
        // rather than being written into it.
        #[cfg(unix)]
        let held = File::open(list_file(&config)).unwrap();
        recent.record(&b).unwrap();
        #[cfg(unix)]
        {
            use std::io::Read;
            let mut old = Vec::new();
            (&held).read_to_end(&mut old).unwrap();
            assert_eq!(old, before);
        }
        assert_ne!(fs::read(list_file(&config)).unwrap(), before);
        assert_eq!(restart(&config).paths(), [&b, &a]);
        assert_eq!(listing(&config.0), [FILE_NAME]);

        // Only its user may read it.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(list_file(&config))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    /// The temporary names the list kept in `config` is written by, in
    /// the order they are tried.
    fn temp_names(config: &TempDir) -> Vec<PathBuf> {
        (0..TEMP_NAMES)
            .map(|n| config.0.join(temp_name(OsStr::new(FILE_NAME), n)))
            .collect()
    }

    #[test]
    fn whatever_is_at_a_temporary_name_is_left_as_it_was() {
        let dir = TempDir::new("recent-taken");
        let config = TempDir::new("recent-taken-config");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.file(name));
        let note = dir.0.join("note.md");
        fs::write(&note, "Irreplaceable user text\n").unwrap();
        let nowhere = dir.0.join("nowhere.md");
        let temps = temp_names(&config);
        // At the first names: a symlink to the user's note, a symlink to
        // nothing, then a file that isn't the app's.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&note, &temps[0]).unwrap();
            std::os::unix::fs::symlink(&nowhere, &temps[1]).unwrap();
        }
        let taken = if cfg!(unix) { 3 } else { 1 };
        let not_the_apps = &temps[taken - 1];
        fs::write(not_the_apps, "Not the app's\n").unwrap();
        let left_alone = || {
            assert_eq!(
                fs::read_to_string(&note).unwrap(),
                "Irreplaceable user text\n"
            );
            assert_eq!(fs::read_to_string(not_the_apps).unwrap(), "Not the app's\n");
            #[cfg(unix)]
            {
                assert_eq!(fs::read_link(&temps[0]).unwrap(), note);
                assert_eq!(fs::read_link(&temps[1]).unwrap(), nowhere);
            }
            assert!(fs::symlink_metadata(&nowhere).is_err());
        };

        // Written by the first free name, renamed into place: the list is
        // a file of its own, and nothing that was there has changed.
        let mut recent = restart(&config);
        recent.record(&a).unwrap();
        left_alone();
        assert!(fs::symlink_metadata(list_file(&config)).unwrap().is_file());
        assert_eq!(restart(&config).paths(), [&a]);
        let names = |temps: &[PathBuf]| -> Vec<String> {
            let mut names: Vec<String> = temps
                .iter()
                .map(|temp| temp.file_name().unwrap().to_string_lossy().into_owned())
                .chain([FILE_NAME.to_owned()])
                .collect();
            names.sort();
            names
        };
        assert_eq!(listing(&config.0), names(&temps[..taken]));

        // Every name taken: the list can't be written. Nothing is written
        // or removed, the file keeps the last list, and the list in memory
        // has b, for the next write.
        for temp in &temps[taken..] {
            fs::write(temp, "Taken\n").unwrap();
        }
        let before = fs::read(list_file(&config)).unwrap();
        let error = recent.record(&b).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists, "{error}");
        assert_eq!(recent.paths(), [&b, &a]);
        assert_eq!(fs::read(list_file(&config)).unwrap(), before);
        left_alone();
        for temp in &temps[taken..] {
            assert_eq!(fs::read_to_string(temp).unwrap(), "Taken\n");
        }
        assert_eq!(listing(&config.0), names(&temps));

        // A name free again: the next change writes the list whole.
        let last = temps.last().unwrap();
        fs::remove_file(last).unwrap();
        recent.record(&a).unwrap();
        assert_eq!(restart(&config).paths(), [&a, &b]);
        left_alone();
        assert_eq!(listing(&config.0), names(&temps[..temps.len() - 1]));

        // A symlink in the list file's place is read through, as any file
        // the app reads (here, the note: not a list), but the next list
        // replaces the link rather than being written through it.
        #[cfg(unix)]
        {
            let config = TempDir::new("recent-taken-link");
            std::os::unix::fs::symlink(&note, list_file(&config)).unwrap();
            let mut recent = restart(&config);
            assert!(recent.paths().is_empty());
            recent.record(&a).unwrap();
            assert!(fs::symlink_metadata(list_file(&config)).unwrap().is_file());
            assert_eq!(restart(&config).paths(), [&a]);
            left_alone();
        }
    }

    /// Set, to a folder, in the process `a_write_cut_off_*` starts.
    #[cfg(unix)]
    const CUT_OFF: &str = "ANOTHERMD_TEST_RECENT_CUT_OFF";

    /// A write stopped part-way, for real: the test runs itself again in a
    /// process that may write files of at most 1 KiB (`ulimit -f 2`, as in
    /// document.rs), with SIGXFSZ ignored, and records long paths there
    /// until the list is too big to write. The file still holds the list
    /// as the last write that fitted left it, whole, the list in memory has
    /// the path, for the next write, and no temporary file is left.
    #[cfg(unix)]
    #[test]
    fn a_write_cut_off_part_way_leaves_the_last_list_whole() {
        let long = "a-rather-long-folder-name-to-fill-the-list-quickly".repeat(2);
        let long = format!("{long}/{long}/{long}");
        if let Some(dir) = std::env::var_os(CUT_OFF) {
            // In the limited process.
            let dir = PathBuf::from(dir);
            let file = dir.join("config").join(FILE_NAME);
            let mut recent = Recent::load(Some(dir.join("config")));
            assert_eq!(recent.paths().len(), 1);
            for i in 0..LIMIT {
                let before = fs::read(&file).unwrap();
                let path = dir.join(format!("{long}/{i}.md"));
                if let Err(e) = recent.record(&path) {
                    assert!(e.to_string().contains("File too large"), "{e}");
                    assert_eq!(fs::read(&file).unwrap(), before);
                    assert_eq!(recent.paths()[0], &path);
                    return;
                }
            }
            panic!("every write fitted in 1 KiB");
        }
        let dir = TempDir::new("recent-cut-off");
        let a = dir.file("a.md");
        let config = dir.0.join("config");
        Recent::load(Some(config.clone())).record(&a).unwrap();
        let test = module_path!().split_once("::").unwrap().1;
        let output = crate::testing::rerun(
            &format!("{test}::a_write_cut_off_part_way_leaves_the_last_list_whole"),
            "trap '' XFSZ && ulimit -f 2",
            &[(CUT_OFF, dir.0.as_os_str())],
        );
        let printed = crate::testing::printed(&output);
        assert!(output.status.success(), "{printed}");
        // It ran the test, rather than finding nothing to run.
        assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
        // A list of the paths that fitted, with the first one last.
        let after = Recent::load(Some(config.clone()));
        assert!(after.paths().len() > 1);
        assert_eq!(after.paths().last(), Some(&&a));
        assert_eq!(listing(&config), [FILE_NAME]);
    }

    #[test]
    fn the_menu_gets_each_files_name_and_folder() {
        let dir = TempDir::new("recent-listed");
        let one = dir.file("one/README.md");
        let two = dir.file("two/README.md");
        let mut recent = Recent::default();
        recent.record(&one).unwrap();
        recent.record(&two).unwrap();
        let shown = |path: &Path| path.display().to_string();
        assert_eq!(
            recent.listed_from(Some(&dir.0)),
            [
                RecentFile {
                    path: shown(&two),
                    name: "README.md".into(),
                    folder: shown(&dir.0.join("two")),
                    from_home: "two".into(),
                },
                RecentFile {
                    path: shown(&one),
                    name: "README.md".into(),
                    folder: shown(&dir.0.join("one")),
                    from_home: "one".into(),
                },
            ]
        );
        // With the home folder elsewhere, or not known, each folder whole.
        let elsewhere = recent.listed_from(Some(&dir.0.join("one").join("deeper")));
        assert_eq!(elsewhere[1].from_home, shown(&dir.0.join("one")));
        assert_eq!(
            recent.listed_from(None)[0].from_home,
            shown(&dir.0.join("two"))
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn a_folder_is_written_from_the_home_folder() {
        let home = Some(Path::new("/Users/me"));
        let from =
            |folder: &str, home: Option<&str>| from_home(Path::new(folder), home.map(Path::new));
        assert_eq!(
            from_home(Path::new("/Users/me/Documents/trips"), home),
            "Documents/trips"
        );
        assert_eq!(
            from("/Users/me/Documents/trips", Some("/Users/me/")),
            "Documents/trips"
        );
        // The home folder itself, by its name.
        assert_eq!(from_home(Path::new("/Users/me"), home), "me");
        // Outside it, whole: a folder whose name only starts with the
        // home folder's is outside, and so is one in another case.
        assert_eq!(
            from_home(Path::new("/Users/meet/notes"), home),
            "/Users/meet/notes"
        );
        assert_eq!(
            from_home(Path::new("/Users/Me/notes"), home),
            "/Users/Me/notes"
        );
        assert_eq!(from_home(Path::new("/srv/notes"), home), "/srv/notes");
        assert_eq!(from_home(Path::new("/Users"), home), "/Users");
        // No home folder, or one that is the whole disk.
        assert_eq!(from("/Users/me/notes", None), "/Users/me/notes");
        assert_eq!(from("/Users/me/notes", Some("/")), "/Users/me/notes");
    }

    #[cfg(windows)]
    #[test]
    fn a_folder_is_written_from_the_home_folder() {
        let home = Some(Path::new(r"C:\Profiles\me"));
        let from = |folder: &str| from_home(Path::new(folder), home);
        assert_eq!(from(r"C:\Profiles\me\Documents\trips"), r"Documents\trips");
        assert_eq!(from(r"C:\Profiles\me\OneDrive\notes"), r"OneDrive\notes");
        // As Windows compares paths: in any case, and with `\\?\`.
        assert_eq!(from(r"c:\profiles\ME\Documents"), "Documents");
        assert_eq!(
            from(r"\\?\C:\Profiles\me\Documents\trips"),
            r"Documents\trips"
        );
        // The home folder itself, by its name.
        assert_eq!(from(r"C:\Profiles\me"), "me");
        // Outside it, whole.
        assert_eq!(from(r"C:\Profiles\meet\notes"), r"C:\Profiles\meet\notes");
        assert_eq!(from(r"D:\notes"), r"D:\notes");
        assert_eq!(from(r"\\server\share\notes"), r"\\server\share\notes");
        // No home folder, or one that is a whole drive.
        assert_eq!(from_home(Path::new(r"C:\notes"), None), r"C:\notes");
        assert_eq!(
            from_home(Path::new(r"C:\notes"), Some(Path::new(r"C:\"))),
            r"C:\notes"
        );
    }

    /// A window that keeps the last title it is given.
    #[derive(Default)]
    struct Title(std::cell::RefCell<String>);

    impl crate::document::TitleBar for Title {
        fn show_title(&self, title: &str) {
            title.clone_into(&mut self.0.borrow_mut());
        }
    }

    /// An app whose recent files are kept in `config`, and whose recovery
    /// copies go to a folder of their own.
    fn app(config: &TempDir, recovery: &TempDir) -> Documents {
        let mut open = Documents::new(crate::recovery::Recovery::at(Some(recovery.0.clone())));
        open.recent = restart(config);
        open
    }

    #[test]
    fn every_open_and_write_is_recorded_and_nothing_else() {
        use crate::document::{new_document, write_document};
        let dir = TempDir::new("recent-recorded");
        let config = TempDir::new("recent-recorded-config");
        let recovery = TempDir::new("recent-recorded-recovery");
        let a = dir.file("a.md");
        let b = dir.0.join("b.md");
        let c = dir.file("c.md");
        let state = Mutex::new(app(&config, &recovery));
        let window = Title::default();
        let paths = || -> Vec<PathBuf> {
            let open = state.lock().unwrap();
            open.recent.paths().into_iter().cloned().collect()
        };
        // As the single-document webview opened, before tabs: the opened
        // document is the only one.
        let open = |path: &Path| -> Result<u64, String> {
            let mut open = state.lock().unwrap();
            let (id, ..) = open_path(&mut open, path.to_owned())?.unpack();
            Ok(open.only(id))
        };

        // The open dialog's open, then Save As.
        let id = open(&a).unwrap();
        assert_eq!(paths(), std::slice::from_ref(&a));
        write_document(&window, &state, id, Some(b.clone()), "# B\n", false, None)
            .unwrap()
            .unwrap();
        assert_eq!(paths(), [b.clone(), a.clone()]);

        // Not New, an open that fails, or a refused save.
        let new = new_document(&state).unwrap();
        state.lock().unwrap().only(new);
        assert!(write_document(&window, &state, new, None, "typed", false, None).is_err());
        assert!(open(&dir.0.join("missing.md")).is_err());
        assert_eq!(paths(), [b.clone(), a.clone()]);

        // Save: its file back at the top.
        let id = open(&b).unwrap();
        open(&c).unwrap();
        assert_eq!(paths(), [c.clone(), b.clone(), a.clone()]);
        state.lock().unwrap().recent.clear().unwrap();
        // From b's document, closed when c's was shown: refused.
        assert!(write_document(&window, &state, id, None, "late", false, None).is_err());
        let id = open(&b).unwrap();
        state.lock().unwrap().recent.clear().unwrap();
        write_document(&window, &state, id, None, "saved", false, None)
            .unwrap()
            .unwrap();
        assert_eq!(paths(), std::slice::from_ref(&b));
        // Changed on disk since: Save writes nothing, and records nothing.
        state.lock().unwrap().recent.clear().unwrap();
        fs::write(&b, "changed elsewhere").unwrap();
        assert!(
            write_document(&window, &state, id, None, "mine", false, None)
                .unwrap()
                .is_err()
        );
        assert!(paths().is_empty());

        // Opening a file a document has open reads nothing, but the user
        // opened it: it is the most recent.
        state.lock().unwrap().recent.record(&a).unwrap();
        let again = open_path(&mut state.lock().unwrap(), b.clone()).unwrap();
        assert!(matches!(again, Opened::AlreadyOpen { id: same, .. } if same == id));
        assert_eq!(paths(), [b.clone(), a.clone()]);

        // All on disk, for the next start.
        open(&a).unwrap();
        open(&c).unwrap();
        assert_eq!(restart(&config).paths(), [&c, &a, &b]);
    }

    #[test]
    fn only_a_path_in_the_list_is_opened() {
        let dir = TempDir::new("recent-refuse");
        let config = TempDir::new("recent-refuse-config");
        let recovery = TempDir::new("recent-refuse-recovery");
        let a = dir.file("a.md");
        let b = dir.file("b.md");
        fs::write(&b, "B").unwrap();
        let mut open = app(&config, &recovery);
        open.recent.record(&a).unwrap();

        // A file that exists, but that the list doesn't have: refused, with
        // nothing read and nothing changed.
        let shown = b.display().to_string();
        let refused = open_entry(&mut open, &shown);
        assert_eq!(
            refused,
            Err(format!(
                "{shown} isn't in the recent files, so it wasn't opened"
            ))
        );
        assert!(open.file_of(1).is_err());
        assert_eq!(open.recent.paths(), [&a]);

        // Nor a path that only names the same file another way.
        std::fs::create_dir(dir.0.join("sub")).unwrap();
        let around = roundabout(&dir.0, "a.md");
        assert!(around.exists());
        let around = around.display().to_string();
        assert!(open_entry(&mut open, &around).is_err());
        assert!(open_entry(&mut open, "").is_err());

        // Cleared: refused too.
        open.recent.clear().unwrap();
        assert!(open_entry(&mut open, &a.display().to_string()).is_err());
        assert!(open.file_of(1).is_err());
    }

    #[test]
    fn opening_an_entry_opens_its_file_and_moves_it_to_the_top() {
        let dir = TempDir::new("recent-open");
        let config = TempDir::new("recent-open-config");
        let recovery = TempDir::new("recent-open-recovery");
        let a = dir.file("a.md");
        let b = dir.file("b.md");
        fs::write(&a, "# A\r\n").unwrap();
        let mut open = app(&config, &recovery);
        open.recent.record(&a).unwrap();
        open.recent.record(&b).unwrap();

        let (id, shown, contents, offers) = open_entry(&mut open, &a.display().to_string())
            .unwrap()
            .unpack();
        assert_eq!(
            (shown, contents),
            (a.display().to_string(), "# A\r\n".into())
        );
        assert!(offers.is_empty());
        assert_eq!(open.file_of(id), Ok(a.as_path()));
        assert_eq!(open.recent.paths(), [&a, &b]);
        assert_eq!(restart(&config).paths(), [&a, &b]);

        // Chosen again while it is open: its document, not read again.
        open.recent.record(&b).unwrap();
        assert_eq!(
            open_entry(&mut open, &a.display().to_string()),
            Ok(Opened::AlreadyOpen {
                id,
                path: a.display().to_string()
            })
        );
        assert_eq!(open.recent.paths(), [&a, &b]);
    }

    #[test]
    fn a_missing_file_says_so_and_drops_out_of_the_list() {
        let dir = TempDir::new("recent-missing");
        let config = TempDir::new("recent-missing-config");
        let recovery = TempDir::new("recent-missing-recovery");
        let a = dir.file("a.md");
        let b = dir.file("b.md");
        let mut open = app(&config, &recovery);
        open.recent.record(&a).unwrap();
        open.recent.record(&b).unwrap();
        let id = open_entry(&mut open, &b.display().to_string())
            .unwrap()
            .unpack()
            .0;

        fs::remove_file(&a).unwrap();
        let shown = a.display().to_string();
        assert_eq!(
            open_entry(&mut open, &shown),
            Err(format!(
                "{shown} is no longer there: it was moved or deleted, so it was taken off the recent files"
            ))
        );
        assert_eq!(open.recent.paths(), [&b]);
        assert_eq!(restart(&config).paths(), [&b]);
        // The document is still b's.
        assert_eq!(open.file_of(id), Ok(b.as_path()));

        // A file that is there but can't be opened stays listed.
        let binary = dir.0.join("binary.md");
        fs::write(&binary, [0xff, 0xfe]).unwrap();
        open.recent.record(&binary).unwrap();
        let error = open_entry(&mut open, &binary.display().to_string()).unwrap_err();
        assert!(error.contains("not valid UTF-8"), "{error}");
        assert_eq!(open.recent.paths(), [&binary, &b]);

        // A file gone from disk that a document has open isn't read, so
        // it stays listed: choosing it shows its document.
        fs::remove_file(&b).unwrap();
        assert!(matches!(
            open_entry(&mut open, &b.display().to_string()),
            Ok(Opened::AlreadyOpen { id: same, .. }) if same == id
        ));
        assert_eq!(open.recent.paths(), [&b, &binary]);
    }
}
