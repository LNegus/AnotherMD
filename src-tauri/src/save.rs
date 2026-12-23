// Save and Save As, in the steps they have taken since 2026-11-09.
//
// Every write of a document goes through `save`, in this order:
// 1. Open the file to be written over, and read what it holds
//    (`in_place::open`). A file that can't be written, read-only for one,
//    is refused here, with nothing changed (S2). So is a pipe or a device
//    at the path, unopened and unread: reading one could wait for ever.
// 2. For Save, check that nothing else has changed the file since it was
//    opened or last saved (`Expect::Unchanged`): its length first, which
//    tells most changes apart, then a checksum of its bytes. If it has
//    changed, or gone, nothing is written, and the webview asks the user
//    (S10, S11): agreeing passes back `agreed`, the state found, and only
//    that is written over. Save As doesn't check: its dialog asked before
//    replacing a file.
// 3. Keep a copy of the file's bytes in the app's private recovery folder,
//    on disk, locked so that another copy of the app running at the same
//    time leaves it alone (recovery.rs). If that fails, nothing is written
//    (S15).
// 4. Write the new text into the file itself, then flush it
//    (`Existing::overwrite`). It stays the same file, so it keeps its
//    permissions, ACLs, other extended attributes, owner, hard links and
//    symlinks (S3 to S8).
// 5. Remove the copy, now that the document's new text is on disk (S1).
//
// If the write fails (a full disk, say), the old text is put back from
// memory and the copy removed: the file is as it was, and the error says
// so (S12). If putting it back fails too, the copy stays, and the error
// says where. If the app or the machine stops during step 4, the copy
// stays, and the next start or open offers it (S13).
//
// An export (export.rs) is written through here too, as Save As is: onto a
// path picked in a save dialog, which asked before replacing a file.
//
// The size and mtime were the suggested quick first check. The
// length is used, and decides alone when it differs. The modification time
// isn't: it can't show the text unchanged (timestamps as coarse as two
// seconds, and tools that copy a file's time with its bytes) or changed
// (a program saving the same bytes again), and step 3 reads the whole file
// anyway, so the checksum decides.

use std::path::Path;

use crate::in_place::{self, Created, Existing, Failed};
use crate::recovery::{Recovery, checksum};

/// What a file held: enough to tell whether it holds the same bytes now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Fingerprint {
    len: u64,
    checksum: u64,
}

impl Fingerprint {
    pub(crate) fn of(bytes: &[u8]) -> Self {
        Fingerprint {
            len: bytes.len() as u64,
            checksum: checksum(bytes),
        }
    }

    /// Whether `bytes` are the bytes this was taken of: compared by length
    /// first, so a file whose length changed isn't read through again.
    pub(crate) fn matches(self, bytes: &[u8]) -> bool {
        self.len == bytes.len() as u64 && self.checksum == checksum(bytes)
    }

    /// Its length and checksum, as a kept copy's header records them
    /// (keep.rs).
    pub(crate) fn parts(self) -> (u64, u64) {
        (self.len, self.checksum)
    }

    /// The fingerprint a kept copy's header recorded (`parts`).
    pub(crate) fn from_parts(len: u64, checksum: u64) -> Self {
        Fingerprint { len, checksum }
    }
}

/// What a save found at its file, when it wasn't what it expected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Found {
    /// No file: moved or deleted since.
    Missing,
    /// A file holding something else.
    Changed(Fingerprint),
}

/// What a save may write over.
pub(crate) enum Expect {
    /// Whatever is there: Save As, whose dialog asked before replacing.
    Anything,
    /// The file as it was opened or last saved (`last`), or, if the user
    /// agreed to write over it, what an earlier save found instead.
    Unchanged {
        last: Option<Fingerprint>,
        agreed: Option<Found>,
    },
}

impl Expect {
    /// What is at the file, if this doesn't allow writing over it.
    fn refuses(&self, existing: Option<&Existing>) -> Option<Found> {
        let Expect::Unchanged { last, agreed } = self else {
            return None;
        };
        if let (Some(last), Some(existing)) = (last, existing)
            && last.matches(&existing.old)
        {
            return None;
        }
        let found = existing.map_or(Found::Missing, |existing| {
            Found::Changed(Fingerprint::of(&existing.old))
        });
        (*agreed != Some(found)).then_some(found)
    }
}

/// What `save` did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Saved {
    /// The file holds the bytes.
    Written(Fingerprint),
    /// Nothing was written: the file isn't as expected.
    Refused(Found),
}

/// Make the file at `path` hold exactly `bytes`, if it holds what `expect`
/// allows writing over, keeping a copy of its old bytes in `recovery` until
/// the new ones are on disk. Fails, with a message for the user, if the
/// file can't be written, the copy can't be kept, or the write fails; the
/// file then holds what it held.
pub(crate) fn save(
    path: &Path,
    bytes: &[u8],
    expect: &Expect,
    recovery: &Recovery,
) -> Result<Saved, String> {
    let shown = path.display();
    let existing = in_place::open(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            format!("{shown}: the file can't be written ({e}); nothing was written")
        } else {
            format!("{shown}: {e}; nothing was written")
        }
    })?;
    if let Some(found) = expect.refuses(existing.as_ref()) {
        return Ok(Saved::Refused(found));
    }
    let existing = match existing {
        Some(existing) => existing,
        None => match in_place::create(path, bytes)
            .map_err(|e| format!("{shown}: {e}; nothing was written"))?
        {
            Created::New => return Ok(Saved::Written(Fingerprint::of(bytes))),
            // A symlink's missing target, created empty through it, or a
            // file that has appeared since `open`.
            Created::Existing(existing) => {
                if !existing.old.is_empty()
                    && let Some(found) = expect.refuses(Some(&existing))
                {
                    return Ok(Saved::Refused(found));
                }
                existing
            }
        },
    };
    overwrite(path, existing, bytes, recovery)?;
    Ok(Saved::Written(Fingerprint::of(bytes)))
}

/// Steps 3 to 5: keep a copy of the file's old bytes, write the new ones
/// over them, and remove the copy. An empty file has no text to keep.
fn overwrite(
    path: &Path,
    existing: Existing,
    bytes: &[u8],
    recovery: &Recovery,
) -> Result<(), String> {
    let shown = path.display();
    let kept = if existing.old.is_empty() {
        None
    } else {
        let kept = recovery.keep(path, &existing.old).map_err(|e| {
            format!(
                "{shown}: nothing was written, because a recovery copy of the file \
                 couldn't be kept in {}: {e}",
                recovery.shown()
            )
        })?;
        Some(kept)
    };
    match existing.overwrite(bytes) {
        Ok(()) => {
            if let Some(kept) = kept {
                kept.remove();
            }
            Ok(())
        }
        Err(Failed {
            error,
            put_back: None,
        }) => {
            if let Some(kept) = kept {
                kept.remove();
            }
            Err(format!("{shown}: {error}; the file was left as it was"))
        }
        Err(Failed {
            error,
            put_back: Some(also),
        }) => {
            let damaged = format!(
                "{shown}: {error}; putting the file's earlier text back failed too ({also}), \
                 so the file may be damaged"
            );
            Err(match kept {
                Some(kept) => format!(
                    "{damaged}. Its earlier text is kept in {}, and AnotherMD offers to \
                     restore it when the file is next opened.",
                    kept.path().display()
                ),
                None => damaged,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, listing};
    use std::fs;

    fn unchanged(text: &[u8]) -> Expect {
        Expect::Unchanged {
            last: Some(Fingerprint::of(text)),
            agreed: None,
        }
    }

    #[test]
    fn a_fingerprint_matches_only_the_same_bytes() {
        let a = Fingerprint::of(b"same length");
        assert!(a.matches(b"same length"));
        assert!(!a.matches(b"Same length"));
        assert!(!a.matches(b"same length!"));
        assert!(Fingerprint::of(b"").matches(b""));
    }

    /// Two different texts can share a fingerprint: it shows a file
    /// changed, never that a file holds a text. What needs that proof
    /// compares the bytes (document.rs, `read_same`).
    #[test]
    fn two_texts_can_share_a_fingerprint() {
        let [one, other] = crate::testing::TWINS.map(str::as_bytes);
        assert_ne!(one, other);
        assert_eq!(Fingerprint::of(one), Fingerprint::of(other));
        assert!(Fingerprint::of(one).matches(other));
    }

    /// S1 at this level: the bytes, a copy kept while writing and removed
    /// after, and nothing beside the document.
    #[test]
    fn a_save_keeps_a_copy_while_it_writes_and_removes_it_after() {
        let dir = TempDir::new("save-plain");
        let recovery_dir = TempDir::new("save-plain-recovery");
        let recovery = Recovery::at(Some(recovery_dir.0.clone()));
        let file = dir.0.join("plain.md");
        fs::write(&file, "old text\n").unwrap();
        let saved = save(&file, b"new\r\n", &unchanged(b"old text\n"), &recovery);
        assert_eq!(saved, Ok(Saved::Written(Fingerprint::of(b"new\r\n"))));
        assert_eq!(fs::read(&file).unwrap(), b"new\r\n");
        assert_eq!(listing(&dir.0), ["plain.md"]);
        // The folder was made for the copy, which is gone.
        assert!(recovery_dir.0.is_dir());
        assert!(listing(&recovery_dir.0).is_empty());
    }

    /// S10: changed since it was opened. Nothing is written, and the
    /// change found can be agreed to, once: a further change is refused
    /// again.
    #[test]
    fn a_file_changed_since_is_written_over_only_as_agreed() {
        let dir = TempDir::new("save-changed");
        let recovery = Recovery::at(Some(dir.0.join("recovery")));
        let file = dir.0.join("plain.md");
        fs::write(&file, "changed outside\n").unwrap();
        let expect = unchanged(b"as opened\n");
        let found = Found::Changed(Fingerprint::of(b"changed outside\n"));
        assert_eq!(
            save(&file, b"mine", &expect, &recovery),
            Ok(Saved::Refused(found))
        );
        assert_eq!(fs::read(&file).unwrap(), b"changed outside\n");

        fs::write(&file, "changed again\n").unwrap();
        let agreed = Expect::Unchanged {
            last: Some(Fingerprint::of(b"as opened\n")),
            agreed: Some(found),
        };
        let again = Found::Changed(Fingerprint::of(b"changed again\n"));
        assert_eq!(
            save(&file, b"mine", &agreed, &recovery),
            Ok(Saved::Refused(again))
        );
        assert_eq!(fs::read(&file).unwrap(), b"changed again\n");

        let agreed = Expect::Unchanged {
            last: Some(Fingerprint::of(b"as opened\n")),
            agreed: Some(again),
        };
        assert!(matches!(
            save(&file, b"mine", &agreed, &recovery),
            Ok(Saved::Written(_))
        ));
        assert_eq!(fs::read(&file).unwrap(), b"mine");
        // Changed back to what was opened: not a change.
        fs::write(&file, "as opened\n").unwrap();
        assert!(matches!(
            save(&file, b"mine", &expect, &recovery),
            Ok(Saved::Written(_))
        ));
    }

    /// S11: gone since. Nothing is written until the user agrees, and then
    /// the file is made again; if a file has appeared meanwhile, that is a
    /// change, and is refused.
    #[test]
    fn a_file_gone_since_is_made_again_only_as_agreed() {
        let dir = TempDir::new("save-gone");
        let recovery = Recovery::at(Some(dir.0.join("recovery")));
        let file = dir.0.join("gone.md");
        let expect = unchanged(b"as opened\n");
        assert_eq!(
            save(&file, b"mine", &expect, &recovery),
            Ok(Saved::Refused(Found::Missing))
        );
        assert!(!file.exists());
        let agreed = Expect::Unchanged {
            last: Some(Fingerprint::of(b"as opened\n")),
            agreed: Some(Found::Missing),
        };
        fs::write(&file, "appeared").unwrap();
        assert!(matches!(
            save(&file, b"mine", &agreed, &recovery),
            Ok(Saved::Refused(Found::Changed(_)))
        ));
        fs::remove_file(&file).unwrap();
        assert!(matches!(
            save(&file, b"mine", &agreed, &recovery),
            Ok(Saved::Written(_))
        ));
        assert_eq!(fs::read(&file).unwrap(), b"mine");
        // Save As writes whatever is there, or isn't.
        fs::write(&file, "anything").unwrap();
        assert!(matches!(
            save(&file, b"as", &Expect::Anything, &recovery),
            Ok(Saved::Written(_))
        ));
        assert_eq!(fs::read(&file).unwrap(), b"as");
    }

    /// S15 at this level: no copy, no write. An empty file has no text to
    /// copy, so it is written.
    #[test]
    fn no_copy_no_write() {
        let dir = TempDir::new("save-no-copy");
        let file = dir.0.join("plain.md");
        fs::write(&file, "old\n").unwrap();
        let nowhere = Recovery::at(None);
        let refused = save(&file, b"new", &Expect::Anything, &nowhere).unwrap_err();
        assert!(refused.contains("nothing was written"), "{refused}");
        assert!(refused.contains("recovery copy"), "{refused}");
        assert_eq!(fs::read(&file).unwrap(), b"old\n");
        let empty = dir.0.join("empty.md");
        fs::write(&empty, "").unwrap();
        assert!(save(&empty, b"new", &Expect::Anything, &nowhere).is_ok());
        assert_eq!(fs::read(&empty).unwrap(), b"new");
        assert_eq!(listing(&dir.0), ["empty.md", "plain.md"]);
    }
}
