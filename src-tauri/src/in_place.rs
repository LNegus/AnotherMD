// Writing into the file itself, so that it stays the same file.
//
// Save and Save As (save.rs) write the new text over the old, in the file
// the user picked, then cut the file to the new length. Nothing replaces
// the file, so it keeps everything the system knows about it besides its
// text: its permissions, its access-control list (POSIX ACLs on Linux,
// ACLs on macOS and Windows), its other extended attributes, its owner and
// its hard links. Through a symlink, the link's target gets the text and
// the link stays a link, as with any write. (Renaming a new file over the
// document, an earlier version, gave the text a different file, which
// lost the ACL.)
//
// This file is the mechanics: open the file and read its old text, write
// the new text over it, and, if that fails, put the old text back. save.rs
// wraps it in the rest of a save (since 2026-11-09): check the file hasn't
// changed since it was opened, keep a private recovery copy of the old
// text (recovery.rs), then write here, so that even if the app is killed
// part-way through, the old text survives in the copy.
//
// Reuse check (2026-11-09):
// - MarkText's packages/desktop (MIT, fef2717a) saves through the npm
//   package write-file-atomic (ISC): a new file renamed over the old one,
//   keeping only its mode and owner.
// - Rust crates: `tempfile` (`NamedTempFile::persist`) and
//   `atomic-write-file` also rename a new file over the old one. A write
//   in place needs only the standard library (`File::set_len`,
//   `write_all`, `sync_all`), so no new dependency.
//
// Only a regular file is written (`refuse_unless_file`, `read_old`). A pipe
// or a device at the path, put there by another program in an open
// document's place, or picked in a save dialog, is refused unopened, and
// what was opened is looked at again before it is read, in case something
// else took the file's place in between. A pipe opened for reading and
// writing never reads as ended, as the handle itself could still write to
// it, so reading its "old text" would leave the save waiting for ever,
// holding the documents' lock (document.rs), and every other tab's saves,
// keeps and closes with it. Save, Save As, an export (export.rs) and a
// recovery copy put back (recovery.rs) all write through here.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::time::Duration;

/// A file that exists, opened to be written in place, with the text it
/// held when it was opened.
pub(crate) struct Existing {
    file: File,
    /// The file's bytes as they were when it was opened.
    pub(crate) old: Vec<u8>,
}

/// Why `Existing::overwrite` failed.
#[derive(Debug)]
pub(crate) struct Failed {
    /// What stopped the write.
    pub(crate) error: io::Error,
    /// Set if putting the old text back failed too, with what stopped it:
    /// the file may then be damaged.
    pub(crate) put_back: Option<io::Error>,
}

/// How long, in all, to keep trying while another program has the file
/// open without letting others write it (Windows; W5), and how often.
const SHARING_WAIT: Duration = Duration::from_secs(2);
const SHARING_RETRY: Duration = Duration::from_millis(100);

/// Whether `error` says another program has the file open, or part of it
/// locked, and won't let this one write it: Windows'
/// ERROR_SHARING_VIOLATION (32) and ERROR_LOCK_VIOLATION (33). Other
/// systems don't lock files this way.
pub(crate) fn is_sharing_violation(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33))
}

/// Run `attempt` until it succeeds, fails for another reason, or the file
/// has been shared away from this program for `SHARING_WAIT` (Windows).
fn while_shared<T>(mut attempt: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let tries = SHARING_WAIT.as_millis() / SHARING_RETRY.as_millis();
    for _ in 1..tries {
        match attempt() {
            Err(e) if is_sharing_violation(&e) => std::thread::sleep(SHARING_RETRY),
            done => return done,
        }
    }
    attempt()
}

/// Why `open` and `create` refuse what is at a path that isn't a regular
/// file.
pub(crate) const NOT_A_FILE: &str = "it is a pipe, a device or a folder, not a regular file";

fn not_a_file() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, NOT_A_FILE)
}

/// Refuse what is at `path`, following symlinks, if it isn't a regular
/// file, before it is opened: opening a device can do things of its own,
/// and opening a pipe lets a program waiting on its other end go on.
/// Nothing there, or something that can't be looked at, isn't refused here:
/// the open that follows says which.
fn refuse_unless_file(path: &Path) -> io::Result<()> {
    match fs::metadata(path) {
        Ok(metadata) if !metadata.is_file() => Err(not_a_file()),
        _ => Ok(()),
    }
}

/// How a file to be written in place is opened: for reading and writing.
/// On Unix also with `O_NONBLOCK`, so that a pipe or a device that took the
/// file's place after `refuse_unless_file` looked opens at once instead of
/// waiting for its other end, and `O_NOCTTY`, so that a terminal is never
/// made the app's. Regular files ignore `O_NONBLOCK` (open(2)), so reading
/// and writing one is as it was.
fn read_write() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(
        &mut options,
        libc::O_NONBLOCK | libc::O_NOCTTY,
    );
    options
}

/// Read the old text of `file`, just opened to be written in place, if it
/// is a regular file. Anything else is refused unread, by what was opened,
/// not by its path: something else may have taken the file's place since
/// `refuse_unless_file` looked.
fn read_old(mut file: File) -> io::Result<Existing> {
    if !file.metadata()?.is_file() {
        return Err(not_a_file());
    }
    let mut old = Vec::new();
    file.read_to_end(&mut old)?;
    Ok(Existing { file, old })
}

/// Open the file at `path` for reading and writing, following symlinks,
/// and read its text. `Ok(None)` if there is nothing to open: no file, or
/// a symlink to nothing. A folder fails here, and so does a file that
/// can't be written (read-only, or not this user's to change), with
/// nothing changed. Read access is needed too: without the old text, a
/// failed write couldn't be undone. A pipe or a device fails here too,
/// unopened and unread (`NOT_A_FILE`).
pub(crate) fn open(path: &Path) -> io::Result<Option<Existing>> {
    refuse_unless_file(path)?;
    crate::document::reached("opening to write");
    let opened = while_shared(|| read_write().open(path));
    let file = match opened {
        Ok(file) => file,
        Err(e)
            if e.kind() == io::ErrorKind::NotFound && path.parent().is_some_and(Path::is_dir) =>
        {
            return Ok(None);
        }
        Err(e) => return Err(e),
    };
    read_old(file).map(Some)
}

/// What `create` made.
pub(crate) enum Created {
    /// A new file at `path`, holding the bytes.
    New,
    /// `path` is a symlink to nothing, or a file appeared there since
    /// `open`: this is the file it names, now there, to be written in
    /// place like any other.
    Existing(Existing),
}

/// Create the file at `path`, where `open` found nothing, holding `bytes`.
/// If the write fails, the new file is removed again.
pub(crate) fn create(path: &Path, bytes: &[u8]) -> io::Result<Created> {
    // `create_new` succeeds only where nothing is, not even a symlink, so a
    // file removed after a failure is one this call made, holding nothing
    // of the user's.
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(new) => {
            let written = fill(&new, bytes);
            if let Err(e) = written {
                drop(new);
                let _ = fs::remove_file(path);
                return Err(e);
            }
            Ok(Created::New)
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            // A symlink to nothing: opening it with `create` creates its
            // target, as any write through it would (never a regular file
            // in the link's place, S9). Or something appeared since `open`.
            // Not a pipe or a device, as for `open`.
            refuse_unless_file(path)?;
            crate::document::reached("opening to write");
            let file = read_write().create(true).truncate(false).open(path)?;
            read_old(file).map(Created::Existing)
        }
        Err(e) => Err(e),
    }
}

impl Existing {
    /// Make the file hold exactly `bytes`: write them over the old text
    /// from the start, cut the file to their length, and wait until the
    /// disk has them. If that fails, the bytes it had changed are put back
    /// and the file is cut back to its old length.
    pub(crate) fn overwrite(mut self, bytes: &[u8]) -> Result<(), Failed> {
        let Err(error) = self.file.rewind().and_then(|()| fill(&self.file, bytes)) else {
            return Ok(());
        };
        // How much of the old text may have changed. If the write stopped
        // part-way, everything before where it stopped. If every byte was
        // written, all of it: cutting the file to the new length may have
        // removed the old text's end.
        let changed = match self.file.stream_position() {
            Ok(stopped) if stopped < bytes.len() as u64 => self.old.len().min(stopped as usize),
            _ => self.old.len(),
        };
        let put_back = put_back(&self.file, &self.old, changed).err();
        Err(Failed { error, put_back })
    }
}

/// Write `bytes` at the start of `file`, where it must be positioned, cut
/// it to their length, and wait until the disk has them.
fn fill(mut file: &File, bytes: &[u8]) -> io::Result<()> {
    file.write_all(bytes)?;
    file.set_len(bytes.len() as u64)?;
    // Otherwise a save that reports success can still be lost, or left
    // part-written, by a power cut soon after.
    file.sync_all()
}

/// Put the first `changed` bytes of `old` back at the start of `file`, make
/// it `old`'s length again, and wait until the disk has it. The bytes after
/// `changed` are still the old ones: the write didn't reach them.
fn put_back(mut file: &File, old: &[u8], changed: usize) -> io::Result<()> {
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&old[..changed])?;
    // A write that stopped inside the old text left the length as it was.
    if file.metadata()?.len() != old.len() as u64 {
        file.set_len(old.len() as u64)?;
    }
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, listing};

    /// Write `bytes` to `path` as save.rs does, minus the check and the
    /// recovery copy.
    fn write(path: &Path, bytes: &[u8]) -> Result<(), Failed> {
        let failed = |error| Failed {
            error,
            put_back: None,
        };
        let existing = match open(path).map_err(failed)? {
            Some(existing) => existing,
            None => match create(path, bytes).map_err(failed)? {
                Created::New => return Ok(()),
                Created::Existing(existing) => existing,
            },
        };
        existing.overwrite(bytes)
    }

    #[test]
    fn writes_exactly_the_bytes_and_leaves_nothing_else() {
        let dir = TempDir::new("in-place-bytes");
        let file = dir.file("notes.md");
        write(&file, b"one\r\ntwo\n\xef\xbb\xbf").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"one\r\ntwo\n\xef\xbb\xbf");
        // Shorter than before: nothing of the old text is left at the end.
        write(&file, b"1").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"1");
        // A new file.
        let new = dir.0.join("new.md");
        write(&new, b"").unwrap();
        assert_eq!(fs::read(&new).unwrap(), b"");
        assert_eq!(listing(&dir.0), ["new.md", "notes.md"]);
    }

    #[test]
    fn open_reads_the_old_text_and_finds_nothing_where_nothing_is() {
        let dir = TempDir::new("in-place-open");
        let file = dir.file("notes.md");
        fs::write(&file, "old\r\n").unwrap();
        assert_eq!(open(&file).unwrap().unwrap().old, b"old\r\n");
        assert!(open(&dir.0.join("missing.md")).unwrap().is_none());
        // A missing folder isn't "nothing there to save over": it fails.
        let missing = dir.0.join("missing/notes.md");
        assert_eq!(
            open(&missing).err().unwrap().kind(),
            io::ErrorKind::NotFound
        );
    }

    #[test]
    fn a_folder_or_a_missing_folder_fails_and_changes_nothing() {
        let dir = TempDir::new("in-place-not-a-file");
        let folder = dir.0.join("folder");
        fs::create_dir(&folder).unwrap();
        assert!(write(&folder, b"text").is_err());
        assert!(folder.is_dir());
        let missing = dir.0.join("missing/notes.md");
        assert_eq!(
            write(&missing, b"text").unwrap_err().error.kind(),
            io::ErrorKind::NotFound
        );
        assert_eq!(listing(&dir.0), ["folder"]);
        assert!(listing(&folder).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_keeps_pointing_at_the_file_which_gets_the_text() {
        let dir = TempDir::new("in-place-through-symlink");
        let real = dir.file("real/notes.md");
        let link = dir.0.join("link.md");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write(&link, b"through the link").unwrap();
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read_to_string(&real).unwrap(), "through the link");
        assert_eq!(listing(&dir.0), ["link.md", "real"]);
        assert_eq!(listing(&dir.0.join("real")), ["notes.md"]);
    }

    /// A symlink to nothing, as when the file it names was deleted or not
    /// made yet: the write makes that file through it, and the link stays a
    /// link, never a regular file in its place. If that file can't be made,
    /// its folder missing, the write fails and the link is as it was.
    #[cfg(unix)]
    #[test]
    fn a_symlink_to_nothing_stays_a_symlink_and_the_file_it_names_is_made() {
        let dir = TempDir::new("in-place-dangling");
        let link = dir.0.join("link.md");
        std::os::unix::fs::symlink("missing.md", &link).unwrap();
        assert!(open(&link).unwrap().is_none());
        write(&link, b"NEW PRIVATE TEXT\n").unwrap();
        assert!(link.is_symlink());
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("missing.md"));
        assert_eq!(
            fs::read(dir.0.join("missing.md")).unwrap(),
            b"NEW PRIVATE TEXT\n"
        );

        let nowhere = dir.0.join("nowhere.md");
        std::os::unix::fs::symlink("gone/missing.md", &nowhere).unwrap();
        assert_eq!(
            write(&nowhere, b"text").unwrap_err().error.kind(),
            io::ErrorKind::NotFound
        );
        assert!(nowhere.is_symlink());
        assert_eq!(
            fs::read_link(&nowhere).unwrap(),
            Path::new("gone/missing.md")
        );
        assert_eq!(listing(&dir.0), ["link.md", "missing.md", "nowhere.md"]);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_keeps_its_permissions_and_a_read_only_one_isnt_written() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("in-place-permissions");
        let private = dir.file("private.md");
        fs::set_permissions(&private, fs::Permissions::from_mode(0o600)).unwrap();
        write(&private, b"secret").unwrap();
        let mode = fs::metadata(&private).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        // In a folder the user can write, so a rename over it would work.
        let read_only = dir.file("read-only.md");
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o444)).unwrap();
        let refused = write(&read_only, b"new").unwrap_err();
        assert_eq!(refused.error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read_to_string(&read_only).unwrap(), "x");
        assert_eq!(listing(&dir.0), ["private.md", "read-only.md"]);
    }

    /// The same file, not a new one in its place: so everything kept with
    /// it, which no test here can name (ACLs, extended attributes, the
    /// owner; see the save fixtures, S4 to S6), is kept too. A hard link to
    /// it sees the new text.
    #[cfg(unix)]
    #[test]
    fn the_file_stays_the_same_file_and_its_hard_links_see_the_text() {
        use std::os::unix::fs::MetadataExt;
        let dir = TempDir::new("in-place-same-file");
        let file = dir.file("notes.md");
        let other_name = dir.0.join("other-name.md");
        fs::hard_link(&file, &other_name).unwrap();
        let before = fs::metadata(&file).unwrap();
        write(&file, b"new text").unwrap();
        let after = fs::metadata(&file).unwrap();
        assert_eq!((after.dev(), after.ino()), (before.dev(), before.ino()));
        assert_eq!(after.nlink(), 2);
        assert_eq!(fs::read_to_string(&other_name).unwrap(), "new text");
    }

    /// Set, to a folder, in the process `a_write_cut_off_*` starts.
    #[cfg(unix)]
    const CUT_OFF: &str = "ANOTHERMD_TEST_IN_PLACE_CUT_OFF";

    /// Writes the file system stops part-way, for real: the
    /// test runs itself again in a process that may write files of at most
    /// 1 KiB (`ulimit -f 2`), with SIGXFSZ ignored, so a longer write gets
    /// "File too large" once it reaches the limit. Over a short file, the
    /// write went past its end, which is cut off again; over a 4,400-byte
    /// file, it stopped inside it, and only the start it had changed is put
    /// back (writing back all of it would hit the limit too); a new file is
    /// removed again. Every file keeps its text, nothing else is left, and
    /// putting back never fails.
    #[cfg(unix)]
    #[test]
    fn a_write_cut_off_part_way_puts_the_old_text_back() {
        if let Some(dir) = std::env::var_os(CUT_OFF) {
            // In the limited process.
            let dir = std::path::PathBuf::from(dir);
            let long = "new text\n".repeat(8 * 1024);
            for name in ["b.md", "c.md", "new.md"] {
                let failed = write(&dir.join(name), long.as_bytes()).unwrap_err();
                assert!(
                    failed.error.to_string().contains("File too large"),
                    "{failed:?}"
                );
                assert!(failed.put_back.is_none(), "{failed:?}");
            }
            return;
        }
        let dir = TempDir::new("in-place-cut-off");
        let b = dir.0.join("b.md");
        let c = dir.0.join("c.md");
        let c_text = "longer than the limit\n".repeat(200);
        fs::write(&b, "ORIGINAL USER FILE\n").unwrap();
        fs::write(&c, &c_text).unwrap();
        let test = module_path!().split_once("::").unwrap().1;
        let output = crate::testing::rerun(
            &format!("{test}::a_write_cut_off_part_way_puts_the_old_text_back"),
            "trap '' XFSZ && ulimit -f 2",
            &[(CUT_OFF, dir.0.as_os_str())],
        );
        let printed = crate::testing::printed(&output);
        assert!(output.status.success(), "{printed}");
        assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
        assert_eq!(fs::read_to_string(&b).unwrap(), "ORIGINAL USER FILE\n");
        assert_eq!(fs::read_to_string(&c).unwrap(), c_text);
        assert_eq!(listing(&dir.0), ["b.md", "c.md"]);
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

    #[cfg(unix)]
    fn is_pipe(path: &Path) -> bool {
        use std::os::unix::fs::FileTypeExt;
        fs::symlink_metadata(path).unwrap().file_type().is_fifo()
    }

    /// Run `work` on a thread of its own, calling `at_open` each time a
    /// write in place has looked at a path and is about to open it
    /// (`opening to write`), and wait at most a minute for it: `None` if it
    /// hasn't finished by then, as when it is left reading a pipe. The test
    /// then fails, and leaves the thread behind. A write that is refused
    /// finishes at once, so the limit only has to hold on a busy machine.
    #[cfg(unix)]
    fn within<T: Send + 'static>(
        mut at_open: impl FnMut() + Send + 'static,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            crate::document::REACHED.with(|reached| {
                *reached.borrow_mut() = Some(Box::new(move |point| {
                    if point == "opening to write" {
                        at_open();
                    }
                }));
            });
            let _ = done.send(work());
        });
        finished.recv_timeout(Duration::from_secs(60)).ok()
    }

    /// What `open` and `create` refused `path` with.
    #[cfg(unix)]
    fn refusals(path: &Path) -> [io::Error; 2] {
        let created = match create(path, b"new text") {
            Err(e) => e,
            Ok(_) => panic!("{}: created", path.display()),
        };
        [open(path).err().expect("opened"), created]
    }

    /// A pipe or a device where a file is to be written is refused by its
    /// path, before anything opens it: opening a pipe for reading and
    /// writing works at once, and reading it then never ends.
    /// Through a symlink too. Nothing is made, removed or written.
    #[cfg(unix)]
    #[test]
    fn a_pipe_or_a_device_is_refused_unopened() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = TempDir::new("in-place-pipe");
        let pipe = dir.0.join("pipe.md");
        pipe_at(&pipe);
        let link = dir.0.join("link.md");
        std::os::unix::fs::symlink(&pipe, &link).unwrap();
        let null = dir.0.join("null.md");
        std::os::unix::fs::symlink("/dev/null", &null).unwrap();
        let opens = std::sync::Arc::new(AtomicUsize::new(0));
        let refused = {
            let (opens, paths) = (opens.clone(), [pipe.clone(), link, null]);
            within(
                move || {
                    opens.fetch_add(1, Ordering::SeqCst);
                },
                move || {
                    paths
                        .iter()
                        .flat_map(|path| refusals(path))
                        .collect::<Vec<_>>()
                },
            )
        };
        let refused = refused.expect("left waiting on a pipe");
        assert_eq!(refused.len(), 6);
        for error in refused {
            assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
            assert_eq!(error.to_string(), NOT_A_FILE);
        }
        // Each was refused before its open.
        assert_eq!(opens.load(Ordering::SeqCst), 0);
        assert!(is_pipe(&pipe));
        assert_eq!(listing(&dir.0), ["link.md", "null.md", "pipe.md"]);
    }

    /// A pipe put in the file's place after the look at its path found a
    /// file there, or nothing, is opened, without waiting for its other
    /// end, and then refused by what was opened, unread.
    #[cfg(unix)]
    #[test]
    fn a_pipe_that_takes_the_files_place_as_it_is_opened_is_refused_unread() {
        let dir = TempDir::new("in-place-pipe-swapped");
        // The pipe is made beforehand, beside the path, and renamed into
        // its place at the open: starting mkfifo(1) there could take up
        // much of `within`'s time on a busy machine.
        let swap = |path: &Path| {
            let path = path.to_owned();
            let mut made = Some(path.with_extension("pipe"));
            pipe_at(made.as_ref().unwrap());
            move || {
                if let Some(made) = made.take() {
                    fs::rename(made, &path).expect("put the pipe in place");
                }
            }
        };
        // `open`: a file was there.
        let file = dir.file("notes.md");
        let opening = {
            let file = file.clone();
            within(swap(&file), move || open(&file).err())
        };
        let refused = opening
            .expect("left reading a pipe")
            .expect("opened a pipe");
        assert_eq!(refused.to_string(), NOT_A_FILE);
        assert!(is_pipe(&file));
        // Nothing was there, and the pipe appears before `open` opens the
        // path (1). Or `open` found nothing, a file appeared before
        // `create` could make one, and the pipe takes that file's place
        // before `create` opens it (2).
        for at in [1, 2] {
            let new = dir.0.join(format!("new-{at}.md"));
            let writing = {
                let (new, mut swap, mut opens) = (new.clone(), swap(&new), 0);
                let at_open = move || {
                    opens += 1;
                    if opens == at {
                        swap();
                    }
                };
                within(at_open, move || match open(&new) {
                    Ok(None) => {
                        fs::write(&new, "appeared").unwrap();
                        create(&new, b"new text").err()
                    }
                    Ok(Some(_)) => panic!("opened a pipe"),
                    Err(e) => Some(e),
                })
            };
            let refused = writing
                .expect("left reading a pipe")
                .expect("wrote to a pipe");
            assert_eq!(refused.to_string(), NOT_A_FILE, "{at}");
            assert!(is_pipe(&new), "{at}");
        }
        assert_eq!(listing(&dir.0), ["new-1.md", "new-2.md", "notes.md"]);
    }

    /// Sharing violations are Windows' alone, so elsewhere nothing waits.
    #[test]
    fn only_a_windows_sharing_violation_is_waited_out() {
        let sharing = io::Error::from_raw_os_error(32);
        assert_eq!(is_sharing_violation(&sharing), cfg!(windows));
        assert!(!is_sharing_violation(&io::Error::from(
            io::ErrorKind::PermissionDenied
        )));
        let mut tries = 0;
        let result: io::Result<()> = while_shared(|| {
            tries += 1;
            Err(io::Error::from(io::ErrorKind::PermissionDenied))
        });
        assert!(result.is_err());
        assert_eq!(tries, 1);
    }
}
