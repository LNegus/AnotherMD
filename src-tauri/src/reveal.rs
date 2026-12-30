// Reveal in File Explorer: the tab menu's item that opens the folder of
// the file a tab has open in File Explorer, with that file selected.
//
// The page names the tab's document by the id Rust gave it, never by a
// path (`reveal_document`), and Rust takes the path it holds for that
// document (document.rs, `Documents::file_to_show`), the one the tab's
// tooltip shows. Showing that file is all it may do: it opens no other
// folder or file, starts no program itself, and reads, writes or changes
// no file. It looks only at whether the file is at its path, so that one
// moved or deleted since, a folder in its place, or one it can't reach (a
// folder it may not look in, or a drive or network share that isn't
// there) is refused with the reason rather than handed to the shell. It
// refuses too, changing nothing, an untitled document, which has no file,
// and an id that names no open document.
//
// On Windows the shell does the showing: Rust asks it to open the file's
// folder with the file selected (`SHOpenFolderAndSelectItems`), with the
// item made from the path Rust holds (`ILCreateFromPathW`, freed after the
// call). Explorer opens the folder in a window of its own, or selects the
// file in a window it has open there already. It is the call Chromium's
// ShowItemInFolder makes, which VS Code's Reveal in File Explorer goes
// through. Unlike `explorer.exe /select,<path>`, it starts no program, and
// a comma in the path is only a comma. It runs off the main thread, as a
// reload does, with COM set up on that thread for the call and taken down
// after it, so the window never waits on Explorer.
//
// Windows only for now: on macOS and Linux, whose builds aren't made yet,
// the page doesn't show the item, and the command refuses at once, doing
// nothing.
//
// Reuse check (2026-12-29):
// - tauri-plugin-opener (2.x, MIT or Apache-2.0), `reveal_item_in_dir`:
//   the same shell call, with a fallback that opens the folder through
//   ShellExecuteExW when the shell says the file isn't found. It is a
//   plugin, with commands and permissions of its own, and it takes paths;
//   the app dropped it from the template so that nothing takes a path from
//   the page. Its few lines aren't copied: they use the `windows` crate,
//   whose shell bindings this build doesn't compile, and its fallback
//   starts a program.
// - `open` (5.4.5, in the build for links): opens a file or link with its
//   program, and has nothing that selects a file in its folder.
// - MarkText's packages/desktop (MIT): Electron's `shell.showItemInFolder`,
//   which is Chromium's call above; nothing to take for Tauri.
// - Tauri itself has no command for it.
// So it is the app's own, on `windows-sys`, with three more of its
// features, which the dialog plugin's rfd already builds it with, so
// nothing new is compiled.

#[cfg(any(windows, test))]
use std::borrow::Cow;
#[cfg(any(windows, test))]
use std::io;
#[cfg(any(windows, test))]
use std::path::Path;
#[cfg(any(windows, test))]
use std::path::PathBuf;
#[cfg(any(windows, test))]
use std::sync::Mutex;

use tauri::{AppHandle, Runtime};

#[cfg(any(windows, test))]
use crate::document::{Documents, lock};
#[cfg(any(windows, test))]
use crate::watch::nothing_there;

/// The refusal on macOS and Linux, where the page doesn't offer it.
#[cfg(not(windows))]
const NOT_HERE: &str = "only Windows has it for now, so nothing was shown";

/// Reveal in File Explorer: open the folder of document `open_id`'s file
/// in File Explorer, with the file selected. Takes the document's id and
/// nothing else, never a path. Rejects, saying why and changing nothing,
/// if the document has been closed or is untitled, or if its file isn't
/// at its path any more (moved or deleted, or a folder in its place), or
/// can't be reached there (a folder it may not look in, or a drive or
/// network share that isn't there, with the system's reason), or if the
/// shell couldn't show it. Off the main thread, so the window doesn't wait
/// on Explorer. On macOS and Linux it rejects at once, doing nothing.
#[tauri::command]
pub async fn reveal_document<R: Runtime>(app: AppHandle<R>, open_id: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        use tauri::Manager;

        tauri::async_runtime::spawn_blocking(move || {
            reveal(
                &app.state::<Mutex<Documents>>(),
                open_id,
                reachable,
                native::select,
            )
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, open_id);
        Err(NOT_HERE.into())
    }
}

/// Have `show` show document `id`'s file, once it has been looked up by
/// its id and found at its path; refuse, without calling `show`, an id
/// that names no open document, an untitled one, and a file that isn't at
/// its path or can't be reached there (`there`). `reach` looks at the
/// path's drive or share when nothing is found at the path, and `show` is
/// the shell's call; the tests replace both. The documents' lock is let go
/// of before either runs, so nothing waits on it.
#[cfg(any(windows, test))]
fn reveal(
    state: &Mutex<Documents>,
    id: u64,
    reach: impl FnOnce(&Path) -> io::Result<()>,
    show: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let path = lock(state)?.file_to_show(id)?;
    there(&path, reach)?;
    show(&path)
}

/// Whether `root`, a drive's or a share's root folder, can be reached: its
/// metadata, following a link, or the system's reason it couldn't be read.
#[cfg(any(windows, test))]
fn reachable(root: &Path) -> io::Result<()> {
    std::fs::metadata(root).map(drop)
}

/// Whether a file is at `path`: refuses a folder there instead, and a path
/// whose metadata can't be read, saying why (`not_there`). Looks at the
/// path's metadata, following a link as the shell does, and opens nothing.
#[cfg(any(windows, test))]
fn there(path: &Path, reach: impl FnOnce(&Path) -> io::Result<()>) -> Result<(), String> {
    match std::fs::metadata(path) {
        Ok(found) if found.is_dir() => Err(format!("{} is a folder now", path.display())),
        Ok(_) => Ok(()),
        Err(e) => Err(not_there(path, &e, reach)),
    }
}

/// Why the file at `path` can't be shown, from `error`, what reading its
/// metadata gave. Nothing at the path (`nothing_there`) is a file moved or
/// deleted, unless the path's drive or share can't be reached either
/// (`reach`, given its root): Windows says a path isn't found when its
/// drive letter has nothing behind it, its drive has been unplugged or its
/// network share has gone, just as it does for a file that has gone, since
/// std reads ERROR_PATH_NOT_FOUND, ERROR_INVALID_DRIVE, ERROR_BAD_NETPATH
/// and ERROR_BAD_NET_NAME all as NotFound. Then, and for any other error,
/// such as no permission to look in the file's folder, the file couldn't
/// be reached, with the system's reason. A path with no root isn't looked
/// at again.
#[cfg(any(windows, test))]
fn not_there(
    path: &Path,
    error: &io::Error,
    reach: impl FnOnce(&Path) -> io::Result<()>,
) -> String {
    if !nothing_there(error) {
        return format!("{} couldn't be reached: {error}", path.display());
    }
    if let Some(root) = root(path)
        && let Err(e) = reach(root)
    {
        return format!(
            "{} couldn't be reached, as {} isn't available: {e}",
            path.display(),
            root.display()
        );
    }
    format!("{} was moved or deleted", path.display())
}

/// The root folder of the drive or share `path` is on: `C:\`,
/// `\\server\share\`, their `\\?\` forms, or `/`. None for a path with
/// no root.
#[cfg(any(windows, test))]
fn root(path: &Path) -> Option<&Path> {
    if path.has_root() {
        path.ancestors().last()
    } else {
        None
    }
}

/// `path` as the shell takes it. A tab that came back at a start with its
/// kept unsaved text has its file's canonical path, which on Windows
/// starts `\\?\`, and the shell makes no item from that. The same file
/// without it is `C:\…`, or `\\server\share\…` for `\\?\UNC\server\share\…`.
/// Any other path is as it is.
#[cfg(any(windows, test))]
fn for_shell(path: &Path) -> Cow<'_, Path> {
    let Some(rest) = path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) else {
        return Cow::Borrowed(path);
    };
    if let Some(share) = rest.strip_prefix(r"UNC\") {
        Cow::Owned(PathBuf::from(format!(r"\\{share}")))
    } else if rest.get(1..3) == Some(r":\") {
        Cow::Owned(PathBuf::from(rest))
    } else {
        Cow::Borrowed(path)
    }
}

#[cfg(windows)]
mod native {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows_sys::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows_sys::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems};

    use super::for_shell;

    /// COM on this thread, for the shell's call: taken down again as it
    /// drops, if this set it up.
    struct Com {
        ours: bool,
    }

    impl Com {
        fn start() -> Result<Self, String> {
            let apartment = (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32;
            // SAFETY: no reserved pointer; a success is undone in `drop`.
            let result = unsafe { CoInitializeEx(std::ptr::null(), apartment) };
            if result >= 0 {
                // S_OK, or S_FALSE: set up on this thread already, and
                // counted once more, so it is undone just the same.
                Ok(Com { ours: true })
            } else if result == RPC_E_CHANGED_MODE {
                // Set up already, for the other kind of thread, where the
                // call works too; not this one's to take down.
                Ok(Com { ours: false })
            } else {
                Err(format!(
                    "Windows couldn't get ready to ask File Explorer (error {:#010X})",
                    result as u32
                ))
            }
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            if self.ours {
                // SAFETY: undoes the CoInitializeEx in `start`, on its thread.
                unsafe { CoUninitialize() };
            }
        }
    }

    /// The shell's item for a path, freed as it drops.
    struct Item(*mut ITEMIDLIST);

    impl Drop for Item {
        fn drop(&mut self) {
            // SAFETY: made by ILCreateFromPathW, and freed once.
            unsafe { ILFree(self.0) };
        }
    }

    /// Open the folder of the file at `path` in File Explorer, with the
    /// file selected.
    pub(super) fn select(path: &Path) -> Result<(), String> {
        let wide: Vec<u16> = for_shell(path)
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let _com = Com::start()?;
        // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call.
        let item = unsafe { ILCreateFromPathW(wide.as_ptr()) };
        if item.is_null() {
            return Err("File Explorer couldn't find it".into());
        }
        let item = Item(item);
        // With no items listed, the one given is the file itself: its
        // folder opens, with it selected.
        // SAFETY: `item.0` is a whole item list, alive until `item` drops.
        let result = unsafe { SHOpenFolderAndSelectItems(item.0, 0, std::ptr::null(), 0) };
        // Freed before COM is taken down.
        drop(item);
        if result < 0 {
            return Err(format!(
                "File Explorer didn't show it (error {:#010X})",
                result as u32
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{NO_FILE_TO_SHOW, NOT_SHOWN};
    use crate::testing::{TempDir, listing};
    use std::cell::RefCell;

    /// `reveal` of document `id`, with the shell's call replaced by one
    /// that notes each path it is asked to show, and checks that the
    /// documents' lock is free while it runs. Gives the result and the
    /// paths.
    fn reveal_noted(state: &Mutex<Documents>, id: u64) -> (Result<(), String>, Vec<PathBuf>) {
        reveal_reaching(state, id, reachable)
    }

    /// `reveal_noted`, with `reach` the look at the path's drive or share.
    fn reveal_reaching(
        state: &Mutex<Documents>,
        id: u64,
        reach: impl FnOnce(&Path) -> io::Result<()>,
    ) -> (Result<(), String>, Vec<PathBuf>) {
        let asked = RefCell::new(Vec::new());
        let result = reveal(state, id, reach, |path| {
            assert!(
                state.try_lock().is_ok(),
                "the lock is held while the shell shows it"
            );
            asked.borrow_mut().push(path.to_owned());
            Ok(())
        });
        (result, asked.into_inner())
    }

    /// What reveal mustn't change: the documents' ids, tabs and title, the
    /// folder's files and the file's bytes.
    fn as_now(
        state: &Mutex<Documents>,
        dir: &TempDir,
    ) -> (Vec<u64>, Vec<u64>, String, Vec<String>) {
        let documents = state.lock().unwrap();
        let (tabs, _) = documents.tabs();
        (
            documents.ids(),
            tabs.to_vec(),
            documents.title(),
            listing(&dir.0),
        )
    }

    #[test]
    fn a_file_tab_shows_the_path_it_holds_and_changes_nothing() {
        let dir = TempDir::new("reveal-file");
        // Spaces, a comma and letters beyond ASCII, as a path can have.
        let path = dir.file("Notes, drafts/Résumé 2 – ünïcode.md");
        let state = Mutex::new(Documents::default());
        let (a, b) = {
            let mut documents = state.lock().unwrap();
            let a = documents.add_file(path.clone(), "x");
            let b = documents.add_file(dir.file("other.md"), "x");
            documents.set_tabs(vec![a, b], Some(b), &[]).unwrap();
            (a, b)
        };
        let before = as_now(&state, &dir);
        // A tab that isn't the active one: its own file, and only that.
        assert_eq!(reveal_noted(&state, a), (Ok(()), vec![path.clone()]));
        assert_eq!(as_now(&state, &dir), before);
        assert_eq!(std::fs::read(&path).unwrap(), b"x");
        assert_eq!(
            reveal_noted(&state, b),
            (Ok(()), vec![dir.0.join("other.md")])
        );
    }

    #[test]
    fn an_untitled_or_closed_document_is_refused_and_nothing_is_shown() {
        let dir = TempDir::new("reveal-refused");
        let state = Mutex::new(Documents::default());
        let (untitled, closed) = {
            let mut documents = state.lock().unwrap();
            let untitled = documents.add_untitled();
            let closed = documents.add_file(dir.file("closed.md"), "x");
            documents
                .set_tabs(vec![untitled, closed], Some(untitled), &[])
                .unwrap();
            documents.close(closed, true).unwrap();
            (untitled, closed)
        };
        let before = as_now(&state, &dir);
        assert_eq!(
            reveal_noted(&state, untitled),
            (Err(NO_FILE_TO_SHOW.into()), vec![])
        );
        assert_eq!(
            reveal_noted(&state, closed),
            (Err(NOT_SHOWN.into()), vec![])
        );
        // An id Rust never gave.
        assert_eq!(reveal_noted(&state, 99), (Err(NOT_SHOWN.into()), vec![]));
        assert_eq!(as_now(&state, &dir), before);
    }

    #[test]
    fn a_file_that_has_gone_or_has_a_folder_in_its_place_is_refused() {
        let dir = TempDir::new("reveal-gone");
        let gone = dir.file("gone.md");
        let replaced = dir.file("replaced.md");
        let state = Mutex::new(Documents::default());
        let (a, b) = {
            let mut documents = state.lock().unwrap();
            (
                documents.add_file(gone.clone(), "x"),
                documents.add_file(replaced.clone(), "x"),
            )
        };
        std::fs::remove_file(&gone).unwrap();
        std::fs::remove_file(&replaced).unwrap();
        std::fs::create_dir(&replaced).unwrap();
        let before = as_now(&state, &dir);
        assert_eq!(
            reveal_noted(&state, a),
            (
                Err(format!("{} was moved or deleted", gone.display())),
                vec![]
            )
        );
        assert_eq!(
            reveal_noted(&state, b),
            (
                Err(format!("{} is a folder now", replaced.display())),
                vec![]
            )
        );
        assert_eq!(as_now(&state, &dir), before);
        // Back at its path: shown again.
        std::fs::write(&gone, b"x").unwrap();
        assert_eq!(reveal_noted(&state, a), (Ok(()), vec![gone]));
    }

    /// A file whose folder it may not look in (mode 000) is still there,
    /// so it isn't said to have gone: it couldn't be reached, with the
    /// system's reason. Nothing is shown and nothing changes, and once the
    /// folder can be looked in again, it is shown.
    #[cfg(unix)]
    #[test]
    fn a_file_in_a_folder_it_may_not_look_in_couldnt_be_reached() {
        use std::os::unix::fs::PermissionsExt;
        // Root may look in any folder.
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("reveal-locked");
        let path = dir.file("locked/notes.md");
        let locked = dir.0.join("locked");
        let state = Mutex::new(Documents::default());
        let id = state.lock().unwrap().add_file(path.clone(), "x");
        let before = as_now(&state, &dir);
        let mode = |bits| std::fs::Permissions::from_mode(bits);
        std::fs::set_permissions(&locked, mode(0o000)).unwrap();
        let refused = reveal_noted(&state, id);
        let error = std::fs::metadata(&path).unwrap_err();
        std::fs::set_permissions(&locked, mode(0o755)).unwrap();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            refused,
            (
                Err(format!("{} couldn't be reached: {error}", path.display())),
                vec![]
            )
        );
        assert_eq!(as_now(&state, &dir), before);
        assert_eq!(std::fs::read(&path).unwrap(), b"x");
        assert_eq!(reveal_noted(&state, id), (Ok(()), vec![path]));
    }

    /// A file that has gone from a drive or share that can't be reached
    /// either, as when a drive is unplugged: the look at its root (here
    /// replaced, as the root of a test's folder is always there) fails, so
    /// it couldn't be reached, with the reason the root gave, and isn't
    /// said to have been moved or deleted. Nothing is shown and nothing
    /// changes.
    #[test]
    fn a_file_whose_drive_isnt_there_couldnt_be_reached() {
        let dir = TempDir::new("reveal-drive");
        let path = dir.file("notes.md");
        let state = Mutex::new(Documents::default());
        let id = state.lock().unwrap().add_file(path.clone(), "x");
        std::fs::remove_file(&path).unwrap();
        let before = as_now(&state, &dir);
        let looked = RefCell::new(Vec::new());
        let refused = reveal_reaching(&state, id, |root| {
            looked.borrow_mut().push(root.to_owned());
            Err(io::Error::new(
                io::ErrorKind::NotFound,
                "The system cannot find the path specified.",
            ))
        });
        let root = root(&path).unwrap();
        assert_eq!(
            refused,
            (
                Err(format!(
                    "{} couldn't be reached, as {} isn't available: The system cannot find the path specified.",
                    path.display(),
                    root.display()
                )),
                vec![]
            )
        );
        assert_eq!(looked.into_inner(), vec![root.to_owned()]);
        assert_eq!(as_now(&state, &dir), before);
    }

    /// A real drive letter with nothing behind it: Windows says a file on
    /// it isn't found, as for a file that has gone, but its root can't be
    /// reached either, so it couldn't be reached. Nothing is shown and
    /// nothing changes. A machine with every letter from D to Z taken has
    /// none to try.
    #[cfg(windows)]
    #[test]
    fn a_file_on_a_drive_letter_with_nothing_behind_it_couldnt_be_reached() {
        let Some(drive) = ('D'..='Z')
            .rev()
            .map(|letter| PathBuf::from(format!(r"{letter}:\")))
            .find(|root| {
                std::fs::metadata(root).is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
            })
        else {
            return;
        };
        let path = drive.join(r"Notes\notes.md");
        let dir = TempDir::new("reveal-no-drive");
        let state = Mutex::new(Documents::default());
        let id = state.lock().unwrap().add_file(path.clone(), "x");
        let before = as_now(&state, &dir);
        // The file isn't found, so without the look at the root it would
        // be said to have been moved or deleted.
        assert_eq!(
            std::fs::metadata(&path).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        let why = std::fs::metadata(&drive).unwrap_err();
        assert_eq!(
            reveal_noted(&state, id),
            (
                Err(format!(
                    "{} couldn't be reached, as {} isn't available: {why}",
                    path.display(),
                    drive.display()
                )),
                vec![]
            )
        );
        assert_eq!(as_now(&state, &dir), before);
    }

    /// The refusal for each kind of error that reading the file's metadata
    /// can give, made from errors built here, so that every system checks
    /// the same messages: nothing there is moved or deleted, unless its
    /// root can't be reached; anything else couldn't be reached, with its
    /// reason, and its root isn't looked at.
    #[test]
    fn each_error_gives_its_own_refusal() {
        let path = Path::new("/Notes/notes.md");
        let refusal = |error: io::Error, root: Option<io::Error>| {
            let looked = RefCell::new(Vec::new());
            let said = not_there(path, &error, |at| {
                looked.borrow_mut().push(at.to_owned());
                root.map_or(Ok(()), Err)
            });
            (said, looked.into_inner())
        };
        let slash = || vec![PathBuf::from("/")];
        let gone = "/Notes/notes.md was moved or deleted".to_string();
        assert_eq!(
            refusal(io::ErrorKind::NotFound.into(), None),
            (gone.clone(), slash())
        );
        // A folder on the way gone, or a file in its place.
        assert_eq!(
            refusal(io::ErrorKind::NotADirectory.into(), None),
            (gone.clone(), slash())
        );
        assert_eq!(
            refusal(
                io::ErrorKind::NotFound.into(),
                Some(io::Error::new(
                    io::ErrorKind::NotFound,
                    "The network path was not found."
                ))
            ),
            (
                "/Notes/notes.md couldn't be reached, as / isn't available: The network path was not found."
                    .into(),
                slash()
            )
        );
        assert_eq!(
            refusal(
                io::Error::new(io::ErrorKind::PermissionDenied, "Access is denied."),
                None
            ),
            (
                "/Notes/notes.md couldn't be reached: Access is denied.".into(),
                vec![]
            )
        );
        // An error std has no kind for, as for a card reader with no card.
        assert_eq!(
            refusal(io::Error::other("The device is not ready."), None),
            (
                "/Notes/notes.md couldn't be reached: The device is not ready.".into(),
                vec![]
            )
        );
        // A path with no root: nothing more to look at.
        let looked = RefCell::new(false);
        let said = not_there(
            Path::new("notes.md"),
            &io::ErrorKind::NotFound.into(),
            |_| {
                *looked.borrow_mut() = true;
                Err(io::ErrorKind::NotFound.into())
            },
        );
        assert_eq!(
            (said.as_str(), looked.into_inner()),
            ("notes.md was moved or deleted", false)
        );
    }

    #[test]
    fn a_path_has_the_root_of_its_drive_or_share() {
        let root_of = |path: &str| root(Path::new(path)).map(Path::to_owned);
        assert_eq!(root_of("/tmp/a.md"), Some(PathBuf::from("/")));
        assert_eq!(root_of("a.md"), None);
        #[cfg(windows)]
        for (path, its_root) in [
            (r"C:\Notes\a.md", r"C:\"),
            (r"\\server\share\Notes\a.md", r"\\server\share\"),
            (r"\\?\C:\Notes\a.md", r"\\?\C:\"),
            (r"\\?\UNC\server\share\a.md", r"\\?\UNC\server\share\"),
        ] {
            assert_eq!(root_of(path), Some(PathBuf::from(its_root)));
        }
        #[cfg(windows)]
        assert_eq!(root_of(r"C:a.md"), None);
    }

    #[test]
    fn what_the_shell_says_when_it_fails_is_the_refusal() {
        let dir = TempDir::new("reveal-shell");
        let state = Mutex::new(Documents::default());
        let id = state.lock().unwrap().add_file(dir.file("a.md"), "x");
        let refused = reveal(&state, id, reachable, |_| {
            Err("File Explorer couldn't find it".into())
        });
        assert_eq!(refused, Err("File Explorer couldn't find it".into()));
    }

    #[test]
    fn the_shell_gets_a_canonical_path_without_its_verbatim_prefix() {
        let shell = |path: &str| for_shell(Path::new(path)).into_owned();
        assert_eq!(
            shell(r"\\?\C:\Notes\a, b.md"),
            PathBuf::from(r"C:\Notes\a, b.md")
        );
        assert_eq!(
            shell(r"\\?\UNC\server\share\é.md"),
            PathBuf::from(r"\\server\share\é.md")
        );
        // As it is: a path as picked, and a verbatim one with no drive.
        for path in [
            r"C:\Notes\a.md",
            r"\\server\share\a.md",
            r"\\?\Volume{0}\a.md",
            "/tmp/a, b.md",
        ] {
            assert_eq!(shell(path), PathBuf::from(path));
        }
    }
}
