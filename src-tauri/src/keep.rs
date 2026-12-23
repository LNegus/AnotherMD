// Unsaved text, kept as it's typed (decided on 2026-11-10 and
// 2026-11-11).
//
// Each document with unsaved changes has its text kept in a copy of its own
// in the app's private folder, so that closing the window, quitting, a
// crash or a power cut loses at most the typing since the last pause, and
// the text comes back with its tab at the next start. The webview decides
// when (src/keep.ts: after a pause in typing, and at close); Rust decides
// where, how, and when a copy goes.
//
// Where. `unsaved`, beside `recovery`, in Tauri's app_local_data_dir (on
// Windows under LocalAppData), never next to the user's files, made private
// by the recovery folder's own code (recovery.rs, `private_folder`): on
// Unix 0700, narrowed if wider, refused if it isn't a folder, is a symlink
// or is another user's. Each copy is 0600.
//
// How. One copy per document, `<owner>-<id>.unsaved`: a header (`Header`)
// with the copy's mark, bound or loose (below); the document's file, by
// canonical path, or none if untitled; the
// fingerprint of what that file held when it was opened or last saved
// (save.rs's `Fingerprint`, which Save checks the file against); and the
// text's length and checksum. Then the editor's bytes exactly as sent, line
// endings kept. A keep writes it under a new name (`<copy>.tmp`), flushes
// it, moves it over the copy's own name and flushes the folder, so a copy
// is whole or absent, and the old one goes only once the new one is on
// disk. A copy whose length or checksum doesn't match is never shown as
// text: a start says where it is, and leaves it.
//
// Keeping (`keep_unsaved`). The webview sends the bytes as the request's
// raw body, not as JSON, with the document's id and an edit number in two
// headers. It replies once the copy is on disk, or with the error, having
// kept nothing new for that document: its earlier copy, if it had one, is
// still there. It runs off the main thread, and holds the documents' lock
// only to look and to record, never while it writes, so a slow disk stalls
// no other command. Keeps, saves and closes of one document take turns
// (`Keeping::turn`), whichever thread runs them. The edit number is the
// webview's, raised with every edit to the tab, from 0 for the text Rust
// gave it for the document (its file's, empty for a new one, or the kept
// text it came back with), which needs no keep; text the webview has from
// anywhere else is edit 1 or later. A keep carries the number
// of the last edit in its text, and Save and Save As carry the number of
// the text they saved. A keep no newer than the copy, or than the last
// text saved, keeps nothing (`Keeping::wanted`), so a keep that arrives
// late never puts older text in place of newer, nor leaves a copy of text
// already saved.
//
// The page going (decided on 2026-11-24). A keep the
// page sends as it goes (`anothermd-leaving`, src/keep.ts's `leave()`) is
// wanted with nothing unsaved too (`Keeping::wanted_leaving`), so that the
// page loaded again, which brings the documents back from disk
// (session.rs), finds each tab's text there even if another program
// deletes its file first. Text a keep can't write is held
// (`Keeping::hold`) until a newer keep or a save makes it stale, or the
// user closes its tab, as it may be nowhere else once the page has gone:
// the take-over writes it before anything else, and, if that fails too,
// Rust holds it for no document until it can write it in a Recovered copy
// (document.rs, `Documents::write_strays`). A keep for a document that
// went with its page, reaching Rust after the take-over, is kept in a
// Recovered copy if it is newer than what the document's copy held
// (`keep_or_late`, `Documents::keep_late`). None of that removes a copy.
//
// When a copy goes (decided on 2026-11-16). Only once the user
// has settled its text, or a read of its file made for that purpose has
// just found the text there, and only through one function
// (`Documents::remove_copy`, document.rs, which lists its callers):
// - its document is saved (Save or Save As), once the write is on disk;
// - the user chose Don't Save for its tab, closing the tab
//   (`close_document`) or the window (`set_modified`, with `discard`);
// - its tab is closed with nothing unsaved, and its file, read in that
//   step, holds the tab's text, byte for byte (`close_document`,
//   `unchanged`); a file that holds anything else leaves the copy, and
//   the tab, where they are;
// - at the next start, if the file it was kept for holds its text, byte
//   for byte: once its tab is back from the read that found it there
//   (`document::open_same`), or, with no tab to come back from it, on
//   that read alone (`Documents::discard_same`). Not as a page loaded
//   again takes the documents over (session.rs): the copy then stays, the
//   new document's own, or where it is, for the next start.
// Nothing else removes one: not a report that its document has no unsaved
// changes again (an undo back to the saved text), not a reload, not a
// check for outside changes (watch.rs), not a file that went and came
// back, not a keep or a save that failed or was cancelled, not a
// restore, which leaves the copy as its tab's own, and not closing the
// window or quitting, cancelled or not, the webview's close or Rust's own
// (unsaved.rs), which close no document. So a copy can outlive its tab's
// unsaved changes. The webview then keeps the tab's text in its place, as
// it changes (src/keep.ts), so the copy never brings back text the tab no
// longer has, and the next start, finding it the same as its file,
// removes it.
//
// A copy's mark. A copy says in its header whether it is its file's still:
// bound, or loose. A keep writes it bound, with the file and the check its
// document has then. Only a save changes either of those, so before a save
// writes anything to the user's file, the document's copy is marked loose
// where it lies (`Unsaved::loosen`): one byte of its header, written in
// place and flushed, which needs no room on the disk and no new file. If
// the mark can't be written and flushed, the save is refused, having
// written nothing: the copy is never left saying it is a file's while a
// save changes what that means. A loose copy never comes back as a file's
// unsaved text (below), so a start after a crash at any point of a save
// finds the copy loose, or bound with the header a keep or `rebind` wrote
// for the document as it was when it stopped. Never bound and wrong.
//
// What is on disk, and what only seems to be. A power cut leaves what was
// flushed, which isn't always what reads back: a mark that was written but
// whose flush failed reads as written, and may never have reached the disk.
// So nothing is taken as on disk for reading so. Every save writes the
// loose mark and flushes it, whatever the copy's mark reads as and whatever
// this app remembers of it, and writes the user's file only once that
// flush has worked; a flush that failed is followed by the write again,
// not by another flush alone, since the system may no longer hold the
// bytes as unwritten. Before that, every save flushes the folder (on Unix),
// whether or not a copy is at the document's name, so that after a power
// cut the name leads to the copy there now, or to none if it was removed,
// and never to one before it that is still marked bound. And a keep whose
// copy is at its name, but whose folder couldn't be flushed since, fails,
// saying so: the copy is the document's, and a keep of the same edit is
// wanted again (`Keeping::unsure`), until one is flushed. A keep flushes
// the folder the copies' folder is in as well, every time, since it may
// have made the copies' folder. A copy counts as gone only once the folder
// has been flushed after its removal (`Unsaved::remove`), and the session
// as written only once its folder has been (session.rs). In each case what
// is tried again is the whole step, write and flush. A flush that reports
// success is believed; nothing here can do better than that.
//
// A copy through a save. If the save writes nothing (refused, or failed),
// a copy that was bound is right still, and is marked bound again
// (`Unsaved::bind`). Once the save has written, a copy with no later edit
// than the save wrote goes. One that holds a later edit stays, and is
// written again whole (`rebind`), bound, with the file saved to and what
// the save wrote, in the same turn. If it can't be written again, it stays
// as it is, loose: its text was kept, and is in no file, so it is never
// removed for that. The next keep of the document's text, which the webview
// sends after every such save (src/keep.ts), is then wanted even for the
// edit the copy holds, and writes the copy whole. A copy that should go but
// can't be removed (after a save or a close) is marked loose instead, and
// removal is tried again at the document's next save or close. So is one
// that was removed, but
// whose folder couldn't be flushed since (`NotGone::Unflushed`).
//
// Nothing here is given up silently. A record that can't be written (a
// copy's mark, a copy written again or removed, the session) leaves what
// Rust has in memory saying what is on disk, not what should be, so the
// step is tried again; and the webview is told, once, for its status line
// (`Notice::Trouble`, unsaved.rs; `Documents::troubles`, document.rs).
//
// Which file a copy comes back for. A start (session.rs, `restore`) gives a
// copy back as its file's unsaved text, with the header's fingerprint as
// what Save checks, only if the copy is bound and the session vouches for
// it too: it names the copy for a tab that has the same file. Any other
// copy with a file (a loose one, one the session doesn't name, or names for
// another file or an untitled tab) comes back as an untitled document
// called Recovered, saying which file it was kept for, so its text can only
// reach a file through Save As, which asks. The session names a document's
// copy only while it is bound, so both records must agree; but only the
// copy's own mark is relied on, since the session is another file, in
// another folder, which may not be writable when the copy is. A copy a
// session doesn't name (one another copy of the app kept, or one a close
// with Don't Save couldn't remove) comes back untitled even if no
// document has its file open. With no session to ask (missing, unreadable,
// malformed or of another version; decided on 2026-11-22), the
// mark alone decides: a bound copy comes back as its file's, unless a
// document has that file open already, since only a save or a reload
// changes its header's file or check, and each marks it loose first; a
// loose one comes back untitled. Every document that comes back with kept
// text has unsaved changes, whatever its file holds.
//
// The session (session.rs) names each tab's copy, in tab order, untitled
// tabs included. A copy keeps its name from keep to keep, so the session is
// written when a tab gains or loses one, not on every keep; and a copy is
// on disk before the session names it.
//
// Two copies of the app (session.rs says when). Each running copy
// owns the copies it keeps: their names start with its owner name,
// `<start ms>-<pid>-<n>`, and it holds an OS lock (`File::try_lock`, as
// recovery.rs's copies have) on the file `<owner>.owner` from its first keep
// until it stops; the OS lets go of it then, whether the app closed or
// crashed. A start (`Unsaved::take_left`) takes the copies of every owner
// whose lock it can take, and holds that lock from then on, so a third copy
// of the app starting leaves them alone. It never reads, moves or removes
// the copies of an owner whose lock is held. The same text can come back in
// two windows that way, but it is never lost.
//
// Reuse check (2026-11-12): Tauri's official plugins keep no text like
// this (tauri-plugin-store keeps JSON settings, with no header, checksum or
// locks). MarkText's packages/desktop (MIT, ce4fc73) keeps no unsaved text:
// it asks about each unsaved tab when the window closes. VS Code's hot exit
// (MIT) keeps a backup of each unsaved editor in its user data folder and
// restores it at the next start, which is the behaviour asked for here, but
// it is TypeScript in Electron's main process, so no code is lifted. No
// Rust crate does this; the standard library has what it needs, and the
// folder, checksum and lock code is recovery.rs's.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, Runtime};

use crate::document::{CLOSED, Documents, lock};
use crate::recovery::{
    Cursor, checksum, now, path_bytes, path_from, private_folder, still_named, sync_folder,
};
use crate::save::Fingerprint;
use crate::unsaved::{Notices, tell_troubles};

/// How every copy starts, then `VERSION`.
const MAGIC: &[u8] = b"anothermd unsaved text\n";
/// How a copy started before the app had its name: read as `MAGIC` is, so
/// text kept then still comes back, and written again with `MAGIC` by the
/// start that takes it (`take_left`). The same length as `MAGIC`, so the
/// rest of the header, the mark included, is where it is in any copy.
const OLD_MAGIC: &[u8] = b"md-editor unsaved text\n";
const _: () = assert!(OLD_MAGIC.len() == MAGIC.len());
const VERSION: u8 = 1;
/// A copy's mark, the byte after `VERSION`: bound, its header's file and
/// check are its document's; or loose, a save of its document has started
/// since they were written. Any byte but `BOUND` is read as loose.
const BOUND: u8 = 1;
const LOOSE: u8 = 0;
/// Where the mark is in a copy.
const MARK_AT: usize = MAGIC.len() + 1;
/// A copy's file-name extension.
const COPY: &str = "unsaved";
/// What a copy being written is called meanwhile: its name, then this.
const TEMP: &str = "tmp";
/// An owner's lock file's extension.
const OWNER: &str = "owner";

/// `keep_unsaved`'s request headers: the document's id, and the number of
/// the last edit in the text.
const DOCUMENT_HEADER: &str = "anothermd-document";
const EDIT_HEADER: &str = "anothermd-edit";
/// Present on a keep the page sent as it went (src/keep.ts, `leave()`).
const LEAVING_HEADER: &str = "anothermd-leaving";

/// Whether a document's copy is in the folder, and whether its header is
/// the document's: what is on disk, as far as this app knows, which changes
/// only once the disk has.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kept {
    /// No copy: none was kept, or it was removed.
    No,
    /// A copy marked bound, whose header has the document's file and what
    /// Save checks: written by a keep or a `rebind`, with no save since.
    /// The session names it.
    Bound,
    /// A copy marked loose before a save of the document started, so its
    /// header may have the file, or the check, the document had then; or
    /// one that came back at start without its file; or one that couldn't
    /// be removed. The session doesn't name it.
    Unbound,
}

/// What a document has kept, and how its keeps take turns. Every document
/// has one (document.rs).
pub(crate) struct Keeping {
    /// Held through each keep, save and close of the document, and through
    /// each report that it has no unsaved changes, so that they run one at a
    /// time: a copy is never written while it is being removed, nor removed
    /// while it is being written. Taken before the documents' lock, never
    /// while holding it.
    turn: Arc<Mutex<()>>,
    /// Its copy's name in the folder: given at its first keep, or the one it
    /// came back from at start.
    name: Option<String>,
    /// Whether the copy is in the folder now, and is the document's still.
    copy: Kept,
    /// The edit whose text the copy holds, or held last.
    kept: Option<u64>,
    /// The newest edit whose text is in the file (saved) or was found to
    /// have no unsaved changes. A new document's text, edit 0, is its
    /// file's, or empty and untitled: nothing to keep.
    clean: Option<u64>,
    /// Whether the webview has been told that the copy couldn't be written
    /// again or removed, so it is told once, until that works again.
    told: bool,
    /// Whether the copy is at its name, but the folder couldn't be flushed
    /// since it was moved there (`NotKept::Unflushed`): after a power cut
    /// the name may lead to the copy before it, or to none, so a keep of
    /// the edit it holds is wanted again.
    unsure: bool,
    /// The latest text a keep couldn't write (`NotKept::Unwritten`), with
    /// its edit, while nothing newer is kept or saved: Rust holds it, as it
    /// may be nowhere else once the page has gone (page.rs), until it is on
    /// disk or saved (`Documents::take_over`, session.rs).
    held: Option<(u64, Vec<u8>)>,
}

impl Keeping {
    /// A document just opened or started: nothing kept, nothing to keep.
    pub(crate) fn fresh() -> Self {
        Keeping {
            turn: Arc::default(),
            name: None,
            copy: Kept::No,
            kept: None,
            clean: Some(0),
            told: false,
            unsure: false,
            held: None,
        }
    }

    /// A document that came back from its file as a page took the
    /// documents over (session.rs), whose copy, `name`, holds what the file
    /// does: its edit 0, its file's text, is kept and has no unsaved
    /// changes. The copy stays its own until a save, a close or the next
    /// start settles it, as a copy does that outlives its tab's unsaved
    /// changes (see the top of this file).
    pub(crate) fn kept_clean(name: String) -> Self {
        Keeping {
            name: Some(name),
            copy: Kept::Bound,
            kept: Some(0),
            ..Keeping::fresh()
        }
    }

    /// A document whose text, `text`, is on no disk: Rust held it, and it
    /// couldn't be written as a page took the documents over
    /// (`Documents::add_held`). Its edit 0, unsaved, is held, with no copy
    /// yet, until a keep writes it, a save, or Don't Save.
    pub(crate) fn holding(text: Vec<u8>) -> Self {
        Keeping {
            clean: None,
            held: Some((0, text)),
            ..Keeping::fresh()
        }
    }

    /// A document whose text came back from the copy `name` (restored at
    /// start): its edit 0, unsaved, is kept already. `bound` is whether it
    /// came back as its file's, or as the untitled document it was, from a
    /// copy marked bound; otherwise the copy isn't the document's, header
    /// and all, until a keep writes it whole.
    pub(crate) fn restored(name: String, bound: bool) -> Self {
        Keeping {
            turn: Arc::default(),
            name: Some(name),
            copy: if bound { Kept::Bound } else { Kept::Unbound },
            kept: Some(0),
            clean: None,
            told: false,
            unsure: false,
            held: None,
        }
    }

    pub(crate) fn turn(&self) -> Arc<Mutex<()>> {
        self.turn.clone()
    }

    /// The turn itself, to count who has a share of it.
    pub(crate) fn turn_ref(&self) -> &Arc<Mutex<()>> {
        &self.turn
    }

    /// Whether a keep of the text of `edit` is wanted: it is newer than the
    /// text last saved or found unchanged, and newer than the copy, or as
    /// new as a copy that is unbound, or whose folder couldn't be flushed,
    /// which that keep then writes whole.
    pub(crate) fn wanted(&self, edit: u64) -> bool {
        let again = self.copy == Kept::Unbound || self.unsure;
        let newer = self
            .kept
            .is_none_or(|kept| edit > kept || (edit == kept && again));
        newer && self.clean.is_none_or(|clean| edit > clean)
    }

    /// Whether a keep of the text of `edit` that the page sent as it went
    /// (`keep`, `leaving`) is wanted: as any keep is, and, unsaved or not,
    /// unless the copy holds that edit already, bound and flushed, or a
    /// newer one. So a tab with nothing unsaved is kept too, its file's
    /// text: if its file goes before the page loaded since takes the
    /// documents over, the text is still on disk (session.rs).
    pub(crate) fn wanted_leaving(&self, edit: u64) -> bool {
        let there = self.kept == Some(edit) && self.copy == Kept::Bound && !self.unsure;
        self.wanted(edit) || (!there && self.kept.is_none_or(|kept| edit >= kept))
    }

    /// Whether the document has a copy in the folder, its own or not.
    pub(crate) fn has_copy(&self) -> bool {
        self.name.is_some() && self.copy != Kept::No
    }

    /// The newest edit whose text was saved, or found unchanged.
    pub(crate) fn clean_edit(&self) -> Option<u64> {
        self.clean
    }

    /// The edit whose text the copy holds, while it is in the folder. Not
    /// the file's: a file can be deleted by another program, and a copy is
    /// only ever removed as this file says.
    pub(crate) fn in_copy(&self) -> Option<u64> {
        self.kept.filter(|_| self.copy != Kept::No)
    }

    /// A keep of the text `text` of `edit` couldn't be written: Rust holds
    /// it, in place of older text it held, unless its copy has that edit or
    /// a newer one already, or a save has written a newer one since. Text
    /// as new as the last save is held too: a keep of it is the page's, as
    /// it went (`wanted_leaving`), and its file may have gone.
    pub(crate) fn hold(&mut self, edit: u64, text: Vec<u8>) {
        let behind = self.held.as_ref().is_some_and(|(held, _)| *held > edit)
            || self.in_copy().is_some_and(|kept| kept >= edit)
            || self.clean.is_some_and(|clean| clean > edit);
        if !behind {
            self.held = Some((edit, text));
        }
    }

    /// The text Rust holds that no keep could write, with its edit, unless
    /// the copy has caught up with it: taken, for the caller to write.
    pub(crate) fn take_held(&mut self) -> Option<(u64, Vec<u8>)> {
        let held = self.held.take()?;
        self.in_copy()
            .is_none_or(|kept| held.0 > kept)
            .then_some(held)
    }

    /// Whether the copy is at its name, but its folder couldn't be flushed
    /// since it was moved there (`unsure`): a page taking the documents
    /// over carries that to the document that comes back from the copy
    /// (`Documents::take`, `unsure_again`), as a power cut could still
    /// take it.
    pub(crate) fn is_unsure(&self) -> bool {
        self.unsure && self.has_copy()
    }

    /// The copy the document came back from as a page took the documents
    /// over (session.rs) is at its name, but its folder hasn't been flushed
    /// since it was moved there: a keep of the edit it holds is wanted
    /// again, as before the take-over.
    pub(crate) fn still_unsure(&mut self) {
        self.unsure = true;
    }

    /// Whether the document has text with unsaved changes that is on no
    /// disk, or that a power cut could still take: text Rust holds that no
    /// keep could write (`hold`), or a copy newer than its file whose
    /// folder couldn't be flushed since (`unsure`). To ask about before the
    /// window closes, if no tab shows the document (`Documents::unsettled`).
    pub(crate) fn unkept(&self) -> bool {
        let unsaved = self
            .in_copy()
            .is_some_and(|kept| self.clean.is_none_or(|clean| kept > clean));
        self.held.is_some() || (self.unsure && unsaved)
    }

    /// The text Rust holds, for the tests.
    #[cfg(test)]
    pub(crate) fn held_text(&self) -> Option<Vec<u8>> {
        self.held.as_ref().map(|(_, text)| text.clone())
    }

    /// Text is in the copy, or saved, as of `edit`: what Rust held of it or
    /// before it is stale.
    fn settle_held(&mut self, edit: u64) {
        if self.held.as_ref().is_some_and(|(held, _)| *held <= edit) {
            self.held = None;
        }
    }

    /// The copy's name while the copy is the document's, header and all:
    /// for the session, which vouches for it by naming it.
    pub(crate) fn copy(&self) -> Option<&str> {
        self.name.as_deref().filter(|_| self.copy == Kept::Bound)
    }

    /// The copy's name while its header isn't the document's, and it holds
    /// text newer than the file has: to write it again (`rebind`), or to
    /// mark it bound again (`Unsaved::bind`). Not a copy that is only still
    /// there because it couldn't be removed.
    pub(crate) fn unbound(&self) -> Option<&str> {
        let later = self
            .kept
            .is_some_and(|kept| self.clean.is_none_or(|clean| kept > clean));
        self.name
            .as_deref()
            .filter(|_| self.copy == Kept::Unbound && later)
    }

    /// The name the next keep writes to, if the document has had one.
    pub(crate) fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    pub(crate) fn set_name(&mut self, name: String) {
        self.name = Some(name);
    }

    /// The copy of `edit` is at its name, marked bound, with the document's
    /// file and check in its header; `flushed` is whether its folder was
    /// flushed since, so that it is there after a power cut too. Returns
    /// whether the session is to name it from now on: the document has just
    /// gained it, or it was unbound.
    pub(crate) fn kept(&mut self, edit: u64, flushed: bool) -> bool {
        self.kept = Some(edit);
        self.unsure = !flushed;
        self.told = false;
        self.settle_held(edit);
        std::mem::replace(&mut self.copy, Kept::Bound) != Kept::Bound
    }

    /// The copy, if there is one, is marked loose on disk
    /// (`Unsaved::loosen`): a save is about to write the document's file,
    /// or the copy couldn't be removed. Returns whether that is news, so
    /// the session stops naming it.
    pub(crate) fn unbind(&mut self) -> bool {
        self.copy == Kept::Bound && {
            self.copy = Kept::Unbound;
            true
        }
    }

    /// The copy is marked bound on disk again, and its header is the
    /// document's: written again (`rebind`), or marked again
    /// (`Unsaved::bind`) after the save that unbound it wrote nothing.
    /// `flushed` is false if it was written again but its folder couldn't
    /// be flushed since, which the caller tells of. Returns whether that is
    /// news, so the session names it.
    pub(crate) fn rebound(&mut self, flushed: bool) -> bool {
        self.unsure = !flushed;
        if flushed {
            self.told = false;
        }
        self.copy == Kept::Unbound && {
            self.copy = Kept::Bound;
            true
        }
    }

    /// The text of `edit` is in the document's file now (a save wrote it),
    /// or the user chose Don't Save for it as the window closes
    /// (`Documents::clean`, document.rs): never only that the document has
    /// no unsaved changes again. Keeps no newer than it are dropped from now
    /// on, and the copy is to go if it holds no newer text: returns its
    /// name, to remove (then `gone`, or `stuck`). Without a number (a
    /// webview that doesn't send one), the copy is to go, and keeps no newer
    /// than it are dropped.
    pub(crate) fn clean(&mut self, edit: Option<u64>) -> Option<String> {
        // No number, and nothing kept: nothing to remove or drop.
        let edit = edit.or(self.kept)?;
        self.clean = Some(self.clean.map_or(edit, |clean| clean.max(edit)));
        self.settle_held(edit);
        if self.kept.is_some_and(|kept| kept > edit) {
            // The copy has newer text than the file: it stays.
            return None;
        }
        // The copy's name, or the one a copy had that couldn't be removed
        // before, to try again.
        self.name.clone()
    }

    /// The copy has been removed, or wasn't there to remove.
    pub(crate) fn gone(&mut self) {
        self.copy = Kept::No;
        self.told = false;
        self.unsure = false;
    }

    /// The copy was to go, and isn't gone for good: it couldn't be removed,
    /// so it is still in the folder, and isn't the document's (the caller
    /// marks it loose, if it can); or it was removed, but the folder
    /// couldn't be flushed since, so it may be back after a power cut.
    /// Removal is tried again at the document's next save, undo or close.
    pub(crate) fn stuck(&mut self) {
        self.copy = Kept::Unbound;
    }

    /// Whether the webview is to be told of trouble with the copy: only the
    /// first time, until a keep or a `rebind` writes it, or it goes.
    pub(crate) fn tell(&mut self) -> bool {
        !std::mem::replace(&mut self.told, true)
    }
}

/// What a keep writes, as `Documents::plan_keep` finds it, or what a copy
/// that stays through a save is written again with (`Documents::plan_rebind`).
pub(crate) struct Plan {
    pub(crate) dir: PathBuf,
    pub(crate) name: String,
    /// The document's file as it has it, made canonical for the header.
    pub(crate) file: Option<PathBuf>,
    pub(crate) baseline: Option<Fingerprint>,
    /// The document, for messages.
    pub(crate) shown: String,
}

impl Plan {
    /// The document's file, made canonical, as a copy's header has it.
    fn canonical_file(&self) -> Option<PathBuf> {
        let file = self.file.as_ref()?;
        Some(fs::canonicalize(file).unwrap_or_else(|_| file.clone()))
    }
}

/// A copy's header: `MAGIC`, `VERSION`, the mark, then flags, little-endian
/// u64s and bytes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Header {
    /// The mark: whether `file` and `baseline` are the document's still
    /// (see the top of this file). Every copy is written bound.
    bound: bool,
    /// The document's file, canonical, or `None` if it was untitled.
    file: Option<PathBuf>,
    /// What that file held when the document opened it or last saved it.
    baseline: Option<Fingerprint>,
    /// The length of the text after the header, and its checksum.
    len: u64,
    checksum: u64,
}

impl Header {
    fn of(file: Option<PathBuf>, baseline: Option<Fingerprint>, text: &[u8]) -> Self {
        Header {
            bound: true,
            file,
            baseline,
            len: text.len() as u64,
            checksum: checksum(text),
        }
    }

    fn encode(&self) -> Vec<u8> {
        let mut out = Vec::from(MAGIC);
        out.push(VERSION);
        debug_assert_eq!(out.len(), MARK_AT);
        out.push(if self.bound { BOUND } else { LOOSE });
        match &self.file {
            Some(file) => {
                let path = path_bytes(file);
                out.push(1);
                out.extend((path.len() as u64).to_le_bytes());
                out.extend(path);
            }
            None => out.push(0),
        }
        match self.baseline.map(Fingerprint::parts) {
            Some((len, sum)) => {
                out.push(1);
                out.extend(len.to_le_bytes());
                out.extend(sum.to_le_bytes());
            }
            None => out.push(0),
        }
        out.extend(self.len.to_le_bytes());
        out.extend(self.checksum.to_le_bytes());
        out
    }
}

/// What a file at a copy's name turned out to be.
#[derive(Debug)]
enum Parsed {
    /// A whole copy: its header, and where the text starts.
    Copy(Header, usize),
    /// One of ours that isn't whole: cut short, or its bytes don't match
    /// its checksum.
    Damaged,
    /// Not a copy this version of the app wrote: left alone.
    Other,
}

/// Whether `bytes` start with a copy's header's first line, today's or the
/// one from before the app had its name (`OLD_MAGIC`).
fn starts_as_copy(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC) || bytes.starts_with(OLD_MAGIC)
}

fn parse(bytes: &[u8]) -> Parsed {
    if !starts_as_copy(bytes) {
        return if MAGIC.starts_with(bytes) || OLD_MAGIC.starts_with(bytes) {
            Parsed::Damaged
        } else {
            Parsed::Other
        };
    }
    let mut cursor = Cursor::new(bytes, MAGIC.len());
    match cursor.take(1) {
        None => return Parsed::Damaged,
        Some([VERSION]) => {}
        Some(_) => return Parsed::Other,
    }
    let header = (|| {
        let bound = cursor.take(1)? == [BOUND];
        let file = match cursor.take(1)? {
            [0] => None,
            [1] => {
                let len = usize::try_from(cursor.number()?).ok()?;
                Some(path_from(cursor.take(len)?)?)
            }
            _ => return None,
        };
        let baseline = match cursor.take(1)? {
            [0] => None,
            [1] => Some(Fingerprint::from_parts(cursor.number()?, cursor.number()?)),
            _ => return None,
        };
        Some(Header {
            bound,
            file,
            baseline,
            len: cursor.number()?,
            checksum: cursor.number()?,
        })
    })();
    match header {
        Some(header)
            if (bytes.len() - cursor.at) as u64 == header.len
                && checksum(&bytes[cursor.at..]) == header.checksum =>
        {
            Parsed::Copy(header, cursor.at)
        }
        _ => Parsed::Damaged,
    }
}

/// An owner of copies (see the top of this file): its name, and its lock
/// file, locked while this app holds it.
struct Owner {
    name: String,
    _lock: File,
}

/// The folder of kept copies, this app's owner name once it has kept
/// something, and the owners whose copies it took at start.
#[derive(Default)]
pub(crate) struct Unsaved {
    /// `None` if the app has no folder for its own data: then every keep
    /// fails, saying so.
    dir: Option<PathBuf>,
    owner: Option<Owner>,
    taken: Vec<Owner>,
}

/// A copy a closed or crashed copy of the app left, which this one has
/// taken (`Unsaved::take_left`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LeftCopy {
    /// Its name in the folder, which its document keeps.
    pub(crate) name: String,
    /// Its mark: whether `file` and `baseline` were its document's still
    /// when the app that kept it stopped. Not if a save of the document
    /// had started and hadn't written the copy again.
    pub(crate) bound: bool,
    pub(crate) file: Option<PathBuf>,
    pub(crate) baseline: Option<Fingerprint>,
    pub(crate) text: String,
}

/// A copy that isn't whole, which a start leaves where it is.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Damaged {
    /// Where it is, for display only.
    pub(crate) path: String,
    /// Why it wasn't restored, as a sentence that names it.
    pub(crate) reason: String,
}

/// What a start found in the folder (`Unsaved::take_left`).
#[derive(Debug, Default)]
pub(crate) struct Left {
    /// The whole copies, now this app's, oldest owner first, each owner's
    /// in the order its documents were opened.
    pub(crate) copies: Vec<LeftCopy>,
    /// Copies that aren't whole: not restored, not removed.
    pub(crate) damaged: Vec<Damaged>,
}

impl Left {
    /// Take copy `name` out, if it was found whole.
    pub(crate) fn take(&mut self, name: &str) -> Option<LeftCopy> {
        let at = self.copies.iter().position(|copy| copy.name == name)?;
        Some(self.copies.remove(at))
    }
}

/// A file in the folder, by what its name says.
enum Entry<'a> {
    /// A copy of `owner`'s, numbered `n`.
    Copy { owner: &'a str, n: u64 },
    /// A copy of `owner`'s being written, or that a keep stopped part-way.
    Temp { owner: &'a str },
    /// `owner`'s lock file.
    Owner { owner: &'a str },
}

/// What the file `name` is, if it is one of the folder's.
fn entry(name: &str) -> Option<Entry<'_>> {
    if let Some(owner) = name.strip_suffix(&format!(".{OWNER}")) {
        return owner_name(owner).then_some(Entry::Owner { owner });
    }
    if let Some(copy) = name.strip_suffix(&format!(".{COPY}.{TEMP}")) {
        let (owner, _) = copy_name(copy)?;
        return Some(Entry::Temp { owner });
    }
    let (owner, n) = copy_name(name.strip_suffix(&format!(".{COPY}"))?)?;
    Some(Entry::Copy { owner, n })
}

/// The numbers in an owner name, `<start ms>-<pid>-<n>`, if it is one.
fn owner_numbers(owner: &str) -> Option<[u64; 3]> {
    let mut parts = owner.split('-').map(|part| {
        (!part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            .then(|| part.parse().ok())
            .flatten()
    });
    let numbers = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(numbers)
}

fn owner_name(owner: &str) -> bool {
    owner_numbers(owner).is_some()
}

/// A copy's name without its extension, `<owner>-<n>`: the owner, and n.
fn copy_name(stem: &str) -> Option<(&str, u64)> {
    let (owner, n) = stem.rsplit_once('-')?;
    let n = n
        .parse()
        .ok()
        .filter(|_| n.bytes().all(|b| b.is_ascii_digit()))?;
    owner_name(owner).then_some((owner, n))
}

/// A copy's name, as the session may give it: a file name of the folder's.
pub(crate) fn is_copy_name(name: &str) -> bool {
    matches!(entry(name), Some(Entry::Copy { .. }))
}

impl Unsaved {
    /// Copies kept in `dir`, or, with `None`, nowhere: every keep fails.
    pub(crate) fn at(dir: Option<PathBuf>) -> Self {
        Unsaved {
            dir,
            ..Unsaved::default()
        }
    }

    /// The folder, for messages.
    pub(crate) fn shown(&self) -> String {
        self.dir.as_deref().map_or_else(
            || "the app's data folder".into(),
            |dir| dir.display().to_string(),
        )
    }

    /// The folder, where a keep writes (`write_copy`, which makes it
    /// private), if the app has one. Touches nothing on disk.
    pub(crate) fn dir(&self) -> io::Result<PathBuf> {
        self.dir
            .clone()
            .ok_or_else(|| io::Error::other("the system gave the app no folder for its own data"))
    }

    /// Flush the folder, and the folder it is in, as a keep does
    /// (`write_copy`): every copy at its name now is there after a power
    /// cut too. For a page taking the documents over, before it replies
    /// (session.rs): a copy whose folder couldn't be flushed since it was
    /// written is safe once this works.
    pub(crate) fn flush(&self) -> io::Result<()> {
        let dir = self.dir()?;
        flush_folder(&dir).and_then(|()| flush_parent(&dir))
    }

    /// The name of a copy for document `id`, which hasn't had one: under this
    /// app's owner name, made, with its lock, at the first call.
    pub(crate) fn name_for(&mut self, id: u64) -> io::Result<String> {
        Ok(format!("{}-{id}.{COPY}", self.owner()?))
    }

    /// This app's owner name. The first call makes its lock file and locks
    /// it, until the app stops. If a start elsewhere takes the file between
    /// the two (it finds it unlocked and with no copies, and removes it), it
    /// is left to that start, and another name is made.
    fn owner(&mut self) -> io::Result<&str> {
        if self.owner.is_none() {
            let dir = private_folder(self.dir.as_deref())?;
            let start = now();
            let mut made = None;
            for n in 0..5 {
                let name = format!("{start}-{}-{n}", std::process::id());
                let path = dir.join(format!("{name}.{OWNER}"));
                let file = match private_file().open(&path) {
                    Ok(file) => file,
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(e),
                };
                match file.try_lock() {
                    Ok(()) if still_named(&path) => {
                        made = Some(Owner { name, _lock: file });
                        break;
                    }
                    Ok(()) | Err(TryLockError::WouldBlock) => {}
                    Err(TryLockError::Error(e)) => {
                        drop(file);
                        let _ = fs::remove_file(&path);
                        return Err(e);
                    }
                }
            }
            self.owner = Some(made.ok_or_else(|| {
                io::Error::other("another copy of AnotherMD kept taking this one's lock file")
            })?);
        }
        Ok(&self.owner.as_ref().unwrap().name)
    }

    /// Remove the copy `name`, and flush the folder, so that it is gone
    /// after a power cut too. A copy that can't be removed stays, and comes
    /// back at the next start: its text is lost to no one. That is the
    /// error (`NotGone::Still`), for the caller to record that the copy is
    /// still there. One that isn't there is removed already, but the folder
    /// is flushed all the same: it may have been removed before, with the
    /// folder's flush failing then (`NotGone::Unflushed`), and nothing but
    /// a flush that works says that it is gone for good.
    pub(crate) fn remove(&self, name: &str) -> Result<(), NotGone> {
        let Some(dir) = &self.dir else { return Ok(()) };
        match fs::remove_file(dir.join(name)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(NotGone::Still(e)),
            _ => {}
        }
        match flush_folder(dir) {
            // No folder: no copies.
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            flushed => flushed.map_err(NotGone::Unflushed),
        }
    }

    /// Mark the copy `name` loose, where it lies, and flush it: a save of
    /// its document is about to write the user's file, after which the
    /// copy's header may no longer be the document's (see the top of this
    /// file). On Unix the folder is flushed first, whether or not a copy is
    /// at the name, so that after a power cut too the name leads to the
    /// copy there now, or to none, and not to one before it. The mark is
    /// written and flushed even if the copy reads as loose already: a mark
    /// written before, whose flush failed, reads so, and may not be on
    /// disk. Nothing to mark if no copy is there, or the file isn't a copy
    /// a start would read. Fails if the folder can't be flushed, or the
    /// mark can't be written and flushed: then a copy may still say it is
    /// its file's after a power cut, and the save must not go on.
    pub(crate) fn loosen(&self, name: &str) -> io::Result<()> {
        let Some(dir) = &self.dir else { return Ok(()) };
        mark(dir, name, LOOSE)
    }

    /// Whether the copy `name` reads as marked loose now, as a start would
    /// find it if the app stopped here: for a save whose `loosen` failed,
    /// which may have written the mark all the same. False if no copy can
    /// be read there.
    pub(crate) fn reads_loose(&self, name: &str) -> bool {
        let Some(dir) = &self.dir else { return false };
        let mut start = [0; MARK_AT + 1];
        File::open(dir.join(name))
            .and_then(|mut file| file.read_exact(&mut start))
            .is_ok_and(|()| is_copy(&start) && start[MARK_AT] != BOUND)
    }

    /// Mark the copy `name` bound again: the save that had it marked loose
    /// wrote nothing, so its header is its document's still. Only for a
    /// copy that was bound before that save.
    pub(crate) fn bind(&self, name: &str) -> io::Result<()> {
        let Some(dir) = &self.dir else { return Ok(()) };
        mark(dir, name, BOUND)
    }

    /// The copies that closed or crashed copies of the app left, taken: each
    /// owner whose lock can be taken is this app's from now on, its copies
    /// returned, whole or not, and its leftover temporary files removed. An
    /// owner with no copies left is removed. Every other file in the folder
    /// is left alone: this app's own, a running copy's, and anything that
    /// isn't a copy. Reads nothing if there's no folder. A whole copy kept
    /// before the app had its name is written again with today's header
    /// (`read_left`, `write_back`).
    pub(crate) fn take_left(&mut self) -> Left {
        let mut left = Left::default();
        let Some(dir) = self.dir.clone() else {
            return left;
        };
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    eprintln!("AnotherMD: couldn't look in {}: {e}", dir.display());
                }
                return left;
            }
        };
        let names: Vec<String> = entries
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect();
        // Each owner's copies, by number, and temporary files, in the order
        // the owners started.
        let mut owners: BTreeMap<([u64; 3], &str), Files<'_>> = BTreeMap::new();
        for name in &names {
            let (owner, copy, temp) = match entry(name) {
                Some(Entry::Copy { owner, n }) => (owner, Some((n, name.as_str())), None),
                Some(Entry::Temp { owner }) => (owner, None, Some(name.as_str())),
                Some(Entry::Owner { owner }) => (owner, None, None),
                None => continue,
            };
            let numbers = owner_numbers(owner).unwrap();
            let (copies, temps) = owners.entry((numbers, owner)).or_default();
            copies.extend(copy);
            temps.extend(temp);
        }
        for ((_, owner), (mut copies, temps)) in owners {
            let ours = self.owner.iter().chain(&self.taken);
            if ours.into_iter().any(|ours| ours.name == owner) {
                continue;
            }
            let Some(lock) = take_owner(&dir, owner) else {
                continue;
            };
            for temp in temps {
                let _ = fs::remove_file(dir.join(temp));
            }
            if copies.is_empty() {
                let _ = fs::remove_file(dir.join(format!("{owner}.{OWNER}")));
                continue;
            }
            copies.sort();
            for (_, name) in copies {
                read_left(&dir, name, &mut left, true);
            }
            self.taken.push(Owner {
                name: owner.to_owned(),
                _lock: lock,
            });
        }
        left
    }

    /// This app's own copies `names`, read as a start reads those it takes
    /// (`take_left`): for a page loaded again, which brings its documents
    /// back from them (session.rs). Nothing is removed or marked. A copy
    /// that can't be read now is left out, and stays where it is.
    pub(crate) fn read_own<'a>(&self, names: impl IntoIterator<Item = &'a str>) -> Left {
        let mut left = Left::default();
        if let Some(dir) = &self.dir {
            for name in names {
                read_left(dir, name, &mut left, false);
            }
        }
        left
    }
}

/// Whether `start`, a file's first bytes, are those of a copy of this
/// version: one a start reads.
fn is_copy(start: &[u8]) -> bool {
    starts_as_copy(start) && start.get(MAGIC.len()) == Some(&VERSION)
}

/// Flush the copies' folder `dir` (`sync_folder`): the names in it, and
/// that those removed from it are gone.
fn flush_folder(dir: &Path) -> io::Result<()> {
    #[cfg(test)]
    tests::flushing(|flushes| &mut flushes.folders, None)?;
    sync_folder(dir)?;
    #[cfg(test)]
    tests::folder_flushed();
    Ok(())
}

/// Flush the folder the copies' folder `dir` is in, the app's own for its
/// data: the copies' folder's own name, which a keep may have just made.
fn flush_parent(dir: &Path) -> io::Result<()> {
    #[cfg(test)]
    tests::flushing(|flushes| &mut flushes.parents, None)?;
    dir.parent().map_or(Ok(()), sync_folder)
}

/// Write the mark `to` in the copy `name` in `dir`, in place, and flush it
/// (`Unsaved::loosen`, `Unsaved::bind`). One byte, so the copy is whole
/// before, after, and if the write is cut off; its text and checksum aren't
/// touched. Marking loose flushes the folder first, copy or no copy.
/// Nothing is written if no file is there, if it isn't a plain file, or if
/// it doesn't start as a copy of this version does (a start reads no such
/// file as text). Otherwise the mark is written and flushed whatever the
/// copy has there now: what reads back is what the system holds, which
/// isn't on disk if an earlier flush of it failed, and writing it again is
/// what makes the system flush it again.
fn mark(dir: &Path, name: &str, to: u8) -> io::Result<()> {
    if to == LOOSE {
        match flush_folder(dir) {
            // No folder: no copies.
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            flushed => flushed?,
        }
    }
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Ok(found) if found.is_file() => {}
        Ok(_) => return Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    }
    let mut file = match OpenOptions::new().read(true).write(true).open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut start = [0; MARK_AT + 1];
    match file.read_exact(&mut start) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
        Err(e) => return Err(e),
    }
    if !is_copy(&start) {
        return Ok(());
    }
    file.seek(SeekFrom::Start(MARK_AT as u64))?;
    file.write_all(&[to])?;
    #[cfg(test)]
    tests::flushing(|flushes| &mut flushes.marks, Some(to))?;
    file.sync_all()
}

/// An owner's copies, numbered, and its temporary files, by name.
type Files<'a> = (Vec<(u64, &'a str)>, Vec<&'a str>);

/// Take `owner`'s lock, if it isn't held: its app has stopped. Makes its
/// lock file if it has gone, so that two starts can't both take its copies.
fn take_owner(dir: &Path, owner: &str) -> Option<File> {
    let path = dir.join(format!("{owner}.{OWNER}"));
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => match private_file().open(&path) {
            Ok(file) => file,
            // Another start made it first.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => File::open(&path).ok()?,
            Err(_) => return None,
        },
        Err(_) => return None,
    };
    match file.try_lock() {
        Ok(()) if still_named(&path) => Some(file),
        _ => None,
    }
}

/// Read the copy `name` into `left`: as a copy if it is whole, as damaged
/// if it is one of ours that isn't. A file of another version's, or that
/// can't be read now, is left out. With `written_back`, a whole copy under
/// the header from before the app had its name (`OLD_MAGIC`) is written
/// again with today's (`write_back`): only by a start, for the copies it
/// has just taken, which no keep, save or close can be writing.
fn read_left(dir: &Path, name: &str, left: &mut Left, written_back: bool) {
    let path = dir.join(name);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => {
            eprintln!("AnotherMD: couldn't read {}: {e}", path.display());
            return;
        }
    };
    let damaged = |reason: &str| Damaged {
        path: path.display().to_string(),
        reason: format!(
            "{}: {reason}, so it wasn't restored; it is still there",
            path.display()
        ),
    };
    match parse(&bytes) {
        Parsed::Copy(header, start) => match String::from_utf8(bytes[start..].to_vec()) {
            Ok(text) => {
                if written_back && bytes.starts_with(OLD_MAGIC) {
                    write_back(dir, name, &header, &bytes[start..]);
                }
                left.copies.push(LeftCopy {
                    name: name.to_owned(),
                    bound: header.bound,
                    file: header.file,
                    baseline: header.baseline,
                    text,
                });
            }
            Err(_) => left.damaged.push(damaged("its text isn't valid UTF-8")),
        },
        Parsed::Damaged => left.damaged.push(damaged(
            "this kept unsaved text is damaged: it doesn't match its length or checksum",
        )),
        Parsed::Other => {}
    }
}

/// Write the copy `name` in `dir`, kept before the app had its name, again
/// with today's header: the same mark, file, check and text, as a keep
/// writes a copy (`write_copy`), so it is whole, old or new, whatever
/// happens. If it can't be, it stays as it was, which every start still
/// reads, and the next start tries again.
fn write_back(dir: &Path, name: &str, header: &Header, text: &[u8]) {
    match write_copy(dir, name, header, text) {
        Ok(()) | Err(NotKept::Unflushed(_)) => {}
        Err(NotKept::Unwritten(e)) => eprintln!(
            "AnotherMD: couldn't write {} again with today's header: {e}",
            dir.join(name).display()
        ),
    }
}

/// Options that make a new file, private to the user on Unix (0600), and
/// never open one that is there already, a symlink included.
fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

/// Why a copy that was to go isn't gone for good (`Unsaved::remove`).
#[derive(Debug)]
pub(crate) enum NotGone {
    /// It couldn't be removed: it is still at its name, as it was.
    Still(io::Error),
    /// It was removed, but its folder couldn't be flushed since: after a
    /// power cut it may be back at its name, as it was.
    Unflushed(io::Error),
}

impl std::fmt::Display for NotGone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NotGone::Still(e) => write!(f, "it couldn't be removed: {e}"),
            NotGone::Unflushed(e) => {
                write!(f, "it was removed, but its folder couldn't be flushed: {e}")
            }
        }
    }
}

/// Why a copy isn't kept as a keep promises (`write_copy`).
#[derive(Debug)]
pub(crate) enum NotKept {
    /// It couldn't be written: nothing new is at its name, and nothing is
    /// left at the name it is written under.
    Unwritten(io::Error),
    /// It is whole at its name, but its folder couldn't be flushed since it
    /// was moved there: after a power cut, the name may lead to the copy
    /// before it, or to none.
    Unflushed(io::Error),
}

/// Write the copy `name` in `dir`, made private if need be: under a new
/// name, flushed, then moved over its own name, and the folder flushed, so
/// that the move survives a power cut, and the folder it is in, so that
/// the copies' folder does, if this is what made it. Both at every write:
/// that an earlier one flushed them isn't remembered. If writing or moving
/// it fails, nothing new is at its name, and nothing is left at the new
/// one (`NotKept::Unwritten`). If only a folder's flush fails, the copy is
/// whole at its name, and may not be after a power cut
/// (`NotKept::Unflushed`).
fn write_copy(dir: &Path, name: &str, header: &Header, text: &[u8]) -> Result<(), NotKept> {
    let dir = private_folder(Some(dir)).map_err(NotKept::Unwritten)?;
    let copy = dir.join(name);
    let temp = dir.join(format!("{name}.{TEMP}"));
    // A keep of this document that failed part-way, whose file couldn't be
    // removed then: of no use.
    match fs::remove_file(&temp) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(NotKept::Unwritten(e)),
        _ => {}
    }
    let written = private_file()
        .open(&temp)
        .and_then(|mut file| {
            file.write_all(&header.encode())?;
            file.write_all(text)?;
            #[cfg(test)]
            tests::flushing(|flushes| &mut flushes.copies, None)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&temp, &copy));
    if let Err(e) = written {
        let _ = fs::remove_file(&temp);
        return Err(NotKept::Unwritten(e));
    }
    #[cfg(test)]
    tests::moved(name);
    flush_folder(dir)
        .and_then(|()| flush_parent(dir))
        .map_err(NotKept::Unflushed)
}

/// Whether the copy `name` in `dir` is marked bound, and what its header
/// says Save checks its file holds, for other modules' tests. `None` if it
/// isn't there, or isn't whole.
#[cfg(test)]
pub(crate) fn header_of(dir: &Path, name: &str) -> Option<(bool, Option<Fingerprint>)> {
    match parse(&fs::read(dir.join(name)).ok()?) {
        Parsed::Copy(header, _) => Some((header.bound, header.baseline)),
        _ => None,
    }
}

/// Keep `text`, document `id`'s text as of its edit `edit`, in its copy
/// (see the top of this file). Returns whether it was kept: `false` if no
/// keep was wanted, the copy or the file having newer text already. Fails,
/// saying why, if the document isn't open, the text isn't UTF-8, or the
/// copy can't be written; then nothing new is kept, and an earlier copy is
/// still there. Fails too if the copy was written, and is the document's
/// now, but its folder couldn't be flushed, so that a power cut could
/// still lose it: a keep of the same edit is then wanted again. Holds the
/// documents' lock only to look and to record.
///
/// `leaving` if the page sent it as it went (src/keep.ts, `leave()`): then
/// it is wanted with nothing unsaved too (`Keeping::wanted_leaving`), but
/// for an untitled document's empty text, which a new one has.
///
/// Text a keep couldn't write, as the folder or the copy couldn't be, is
/// held (`Keeping::hold`), as it may be nowhere else once the page has
/// gone: the next take-over writes it before anything else
/// (`Documents::take_over`, session.rs).
pub(crate) fn keep(
    state: &Mutex<Documents>,
    id: u64,
    edit: u64,
    text: &[u8],
    leaving: bool,
) -> Result<bool, String> {
    let turn = lock(state)?.turn(id)?;
    let _turn = turn.lock().unwrap_or_else(PoisonError::into_inner);
    let valid = std::str::from_utf8(text).is_ok();
    let planned = lock(state)?.plan_keep(id, edit, leaving, text.is_empty());
    let plan = match planned {
        Ok(Some(plan)) => plan,
        Ok(None) => return Ok(false),
        Err(e) => {
            if valid {
                lock(state)?.hold(id, edit, text);
            }
            return Err(e);
        }
    };
    if !valid {
        return Err(format!(
            "{}: the text sent isn't valid UTF-8, so it wasn't kept",
            plan.shown
        ));
    }
    let header = Header::of(plan.canonical_file(), plan.baseline, text);
    let unflushed = match write_copy(&plan.dir, &plan.name, &header, text) {
        Ok(()) => None,
        Err(NotKept::Unflushed(e)) => Some(e),
        Err(NotKept::Unwritten(e)) => {
            lock(state)?.hold(id, edit, text);
            return Err(format!(
                "{}: its unsaved text couldn't be kept in {}: {e}",
                plan.shown,
                plan.dir.display()
            ));
        }
    };
    lock(state)?.kept(id, edit, unflushed.is_none())?;
    match unflushed {
        None => Ok(true),
        Some(e) => Err(format!(
            "{}: its unsaved text was kept in {}, but that folder couldn't be flushed, so a power cut could still lose it: {e}",
            plan.shown,
            plan.dir.display()
        )),
    }
}

/// Write `plan`'s copy with `text`, bound, as a keep writes it, for the
/// caller, which holds the documents' lock and has made sure no keep, save
/// or close of the document is under way (session.rs, the take-over).
pub(crate) fn write_now(plan: &Plan, text: &[u8]) -> Result<(), NotKept> {
    let header = Header::of(plan.canonical_file(), plan.baseline, text);
    write_copy(&plan.dir, &plan.name, &header, text)
}

/// Write `text` as the copy `name` in `dir`, marked loose, for `file` and
/// what it held (`baseline`): text that reached Rust after its document
/// had gone with its page (`Documents::keep_late`), or that Rust held and
/// couldn't write until now. No document has it, so the next start brings
/// it back in a Recovered tab, or removes it if its file holds its text by
/// then (session.rs, `restore`), and nothing else touches it meanwhile.
pub(crate) fn write_recovered(
    dir: &Path,
    name: &str,
    file: Option<&Path>,
    baseline: Option<Fingerprint>,
    text: &[u8],
) -> Result<(), NotKept> {
    let file = file.map(|file| fs::canonicalize(file).unwrap_or_else(|_| file.to_owned()));
    let header = Header {
        bound: false,
        ..Header::of(file, baseline, text)
    };
    write_copy(dir, name, &header, text)
}

/// Write the copy `plan` names again, bound, with the same text and the
/// header `plan` gives: its document's file and what that file holds, after
/// a save that left the copy in place, loose, because it holds a later edit
/// (see the top of this file). Written as a keep writes it, so the copy is
/// whole, old or new, whatever happens. Fails if the copy can't be read
/// whole or written; then it is as it was, loose (`NotKept::Unwritten`).
/// Or if it was written, but its folder couldn't be flushed since
/// (`NotKept::Unflushed`). The caller holds the document's turn.
pub(crate) fn rebind(plan: &Plan) -> Result<(), NotKept> {
    let bytes = fs::read(plan.dir.join(&plan.name)).map_err(NotKept::Unwritten)?;
    let Parsed::Copy(_, start) = parse(&bytes) else {
        return Err(NotKept::Unwritten(io::Error::other("the copy isn't whole")));
    };
    let text = &bytes[start..];
    let header = Header::of(plan.canonical_file(), plan.baseline, text);
    write_copy(&plan.dir, &plan.name, &header, text)
}

/// A number from one of `request`'s headers.
fn number(request: &Request<'_>, name: &str) -> Result<u64, String> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| format!("missing or invalid header {name}"))
}

/// Keep document `id`'s unsaved text: the request's raw body, the editor's
/// bytes exactly, with the document's id and the number of the last edit in
/// the text in the headers `anothermd-document` and `anothermd-edit`
/// (`keep`), and `anothermd-leaving` if the page sent it as it went.
/// Resolves to `true` once the copy is on disk, or `false` if nothing
/// needed keeping (the copy or the file has newer text); rejects, saying
/// why, having kept nothing new. Runs off the main thread, and off the
/// async runtime's own threads while it writes.
///
/// A keep for a document that went with its page, reaching Rust after the
/// page loaded since took the documents over, is kept in a Recovered copy
/// if it is newer than what the document had on disk then
/// (`Documents::keep_late`): nothing a page sends of its text is dropped
/// (page.rs). A keep that writes is a sign the disk takes writes again, so
/// text Rust holds that it couldn't write before is written then too
/// (`Documents::write_strays`).
#[tauri::command]
pub async fn keep_unsaved<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> Result<bool, String> {
    let InvokeBody::Raw(text) = request.body() else {
        return Err("keep_unsaved takes the text as the request's raw bytes".into());
    };
    let id = number(&request, DOCUMENT_HEADER)?;
    let edit = number(&request, EDIT_HEADER)?;
    let leaving = request.headers().contains_key(LEAVING_HEADER);
    let text = text.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Mutex<Documents>>();
        let kept = keep_or_late(&state, id, edit, &text, leaving);
        // A first copy changes the session, which may not be writable.
        tell_troubles(&state, &app.state::<Mutex<Notices>>());
        kept
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `keep`, or, for a document that went with its page, `keep_late`; then
/// the held text no keep could write, if this one wrote.
pub(crate) fn keep_or_late(
    state: &Mutex<Documents>,
    id: u64,
    edit: u64,
    text: &[u8],
    leaving: bool,
) -> Result<bool, String> {
    let kept = match keep(state, id, edit, text, leaving) {
        Err(e) if e == CLOSED => lock(state)?.keep_late(id, edit, text),
        kept => kept,
    };
    if matches!(kept, Ok(true)) {
        lock(state)?.write_strays();
    }
    kept
}

/// What a kept file's file holds now, as a start finds it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FileState {
    /// What it held when the text was kept.
    Unchanged,
    /// Something else: the next Save asks first, as Save's check does.
    Changed,
    /// Nothing: moved or deleted. The next Save asks first.
    Gone,
    /// It is there, but couldn't be read.
    Unreadable,
}

/// Compare the file at `file` with `baseline`, what it held when its text
/// was kept. Reads it, and writes nothing. Returns its text too if it is
/// unchanged.
pub(crate) fn compare(file: &Path, baseline: Option<Fingerprint>) -> (FileState, Option<String>) {
    let mut bytes = Vec::new();
    match File::open(file).and_then(|mut opened| opened.read_to_end(&mut bytes)) {
        Ok(_) if baseline.is_some_and(|baseline| baseline.matches(&bytes)) => {
            (FileState::Unchanged, String::from_utf8(bytes).ok())
        }
        Ok(_) => (FileState::Changed, None),
        Err(_) if matches!(file.try_exists(), Ok(false)) => (FileState::Gone, None),
        Err(_) => (FileState::Unreadable, None),
    }
}

/// Whether the copy `name` in `dir` is marked bound, which file its header
/// names, and its text, for other modules' tests. `None` if it isn't
/// there, or isn't whole.
#[cfg(test)]
pub(crate) fn copy_at(path: &Path) -> Option<(bool, Option<PathBuf>, Vec<u8>)> {
    let bytes = fs::read(path).ok()?;
    match parse(&bytes) {
        Parsed::Copy(header, start) => Some((header.bound, header.file, bytes[start..].to_vec())),
        _ => None,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::document::{
        CloseAs, Conflict, Opened, TitleBar, forget_document, new_document, open_path,
        report_modified, show_tabs, write_document,
    };
    use crate::recovery::Recovery;
    use crate::session::{Restored, Session, restore};
    use crate::testing::{TWINS, TempDir, listing, no_spawns};

    /// What a test has the next flushes of one kind do, and what those so
    /// far did.
    #[derive(Default)]
    pub(super) struct Flushing {
        /// Whether each of the next flushes fails, in order.
        next: std::collections::VecDeque<bool>,
        /// Whether every flush after those fails.
        rest: bool,
        /// Each flush tried: the mark written before it, for a copy's, and
        /// whether it was flushed.
        tried: Vec<(Option<u8>, bool)>,
    }

    /// The flushes of copies' marks, of copies newly written, of the
    /// copies' folder, and of the folder that one is in, on this thread
    /// (`flushing`).
    #[derive(Default)]
    pub(super) struct Flushes {
        pub(super) marks: Flushing,
        pub(super) copies: Flushing,
        pub(super) folders: Flushing,
        pub(super) parents: Flushing,
    }

    thread_local! {
        static FLUSHES: std::cell::RefCell<Flushes> = std::cell::RefCell::default();
        /// The copies moved to their names in the copies' folder, on this
        /// thread, since it was last flushed (`moved`, `folder_flushed`).
        static UNFLUSHED: std::cell::RefCell<std::collections::BTreeSet<String>> =
            std::cell::RefCell::default();
    }

    /// The copy `name` has just been moved to its name (`write_copy`): until
    /// the folder is flushed, a power cut may take the move back.
    pub(super) fn moved(name: &str) {
        UNFLUSHED.with(|names| names.borrow_mut().insert(name.to_owned()));
    }

    /// The copies' folder has been flushed: every copy at its name is on
    /// disk.
    pub(super) fn folder_flushed() {
        UNFLUSHED.with(|names| names.borrow_mut().clear());
    }

    /// The copies moved to their names on this thread whose folder hasn't
    /// been flushed since: readable, and not yet on disk, as a power cut
    /// could leave the name leading to the copy before, or to none.
    pub(crate) fn unflushed_copies() -> std::collections::BTreeSet<String> {
        UNFLUSHED.with(|names| names.borrow().clone())
    }

    /// Forget the copies `unflushed_copies` has, as a test starts on a
    /// thread an earlier test may have used.
    pub(crate) fn forget_unflushed_copies() {
        folder_flushed();
    }

    /// A flush is about to be made, the write before it having worked: of a
    /// copy whose mark was just written as `mark`, or of the folder. Fails
    /// instead if a test said so (`fail_flushes`), as a failing disk would:
    /// what was written reads back, and isn't on disk.
    pub(super) fn flushing(
        which: impl FnOnce(&mut Flushes) -> &mut Flushing,
        mark: Option<u8>,
    ) -> io::Result<()> {
        FLUSHES.with(|flushes| {
            let mut flushes = flushes.borrow_mut();
            let flushing = which(&mut flushes);
            let fails = flushing.next.pop_front().unwrap_or(flushing.rest);
            flushing.tried.push((mark, !fails));
            if fails {
                Err(io::Error::other("the flush failed, as a test had it"))
            } else {
                Ok(())
            }
        })
    }

    /// Which flushes a test fails.
    #[derive(Clone, Copy)]
    pub(crate) enum Flush {
        /// Of a copy, after its mark is written.
        Marks,
        /// Of a copy written under its new name, before it is moved to
        /// its own.
        Copies,
        /// Of the copies' folder.
        Folders,
        /// Of the folder the copies' folder is in.
        Parents,
    }

    fn with_flushing<T>(flush: Flush, f: impl FnOnce(&mut Flushing) -> T) -> T {
        FLUSHES.with(|flushes| {
            let mut flushes = flushes.borrow_mut();
            f(match flush {
                Flush::Marks => &mut flushes.marks,
                Flush::Copies => &mut flushes.copies,
                Flush::Folders => &mut flushes.folders,
                Flush::Parents => &mut flushes.parents,
            })
        })
    }

    /// From now on, on this thread: whether each of the next flushes of
    /// that kind fails, in order (`next`), and whether every one after
    /// them does (`rest`). Forgets the flushes tried so far.
    pub(crate) fn fail_flushes(flush: Flush, next: &[bool], rest: bool) {
        with_flushing(flush, |flushing| {
            *flushing = Flushing {
                next: next.iter().copied().collect(),
                rest,
                tried: vec![],
            };
        });
    }

    /// The flushes of that kind tried since `fail_flushes`: the mark
    /// written before each, for a copy's, and whether it was flushed.
    fn flushes_tried(flush: Flush) -> Vec<(Option<u8>, bool)> {
        with_flushing(flush, |flushing| flushing.tried.clone())
    }

    /// The mark a copy has on disk, as a power cut would leave it, after
    /// the flushes tried since it was kept (`fail_flushes`, called then):
    /// the last one flushed, or bound, as a keep writes and flushes it.
    fn mark_on_disk() -> u8 {
        let tried = flushes_tried(Flush::Marks);
        let flushed = tried.iter().rev().find(|(_, flushed)| *flushed);
        flushed.and_then(|(mark, _)| *mark).unwrap_or(BOUND)
    }

    /// A power cut, as far as the copy `name` goes: its mark is the one
    /// last flushed (`mark_on_disk`), whatever was written since. Nothing
    /// else in the copy changes.
    fn cut_power(data: &Path, name: &str) {
        let path = data.join("unsaved").join(name);
        let mut bytes = fs::read(&path).unwrap();
        bytes[MARK_AT] = mark_on_disk();
        fs::write(&path, bytes).unwrap();
    }

    /// A window whose title nothing looks at.
    struct NoTitle;

    impl TitleBar for NoTitle {
        fn show_title(&self, _: &str) {}
    }

    /// An app starting with its own data in `data`: kept copies in
    /// `unsaved`, recovery copies in `recovery` and the session in `config`.
    pub(crate) fn start(data: &Path) -> Mutex<Documents> {
        let mut open = Documents::new(Recovery::at(Some(data.join("recovery"))));
        open.unsaved = Unsaved::at(Some(data.join("unsaved")));
        open.session = Session::load(Some(data.join("config")));
        Mutex::new(open)
    }

    /// The start's restore, with every other run that left copies in the
    /// folder stopped: it takes them all, by their owners' locks. A child
    /// process holds, until its program has started, every lock this
    /// process held when it was made (testing.rs), the lock of a run this
    /// test has just stopped included, whose copies would then be left as
    /// a running app's. Starting a process returns a moment before the
    /// child lets go of them, so holding `no_spawns()` from here on isn't
    /// enough: this waits until each lock in the folder, but `state`'s own,
    /// can be taken, with no process started meanwhile.
    pub(crate) fn restore_now(state: &Mutex<Documents>) -> Restored {
        let _quiet = no_spawns();
        let mut documents = state.lock().unwrap();
        let unsaved = &documents.unsaved;
        let own: Vec<&str> = unsaved
            .owner
            .iter()
            .chain(&unsaved.taken)
            .map(|o| &*o.name)
            .collect();
        let held = |dir: &Path| -> Vec<String> {
            listing(dir)
                .into_iter()
                .filter(|name| match entry(name) {
                    Some(Entry::Owner { owner }) if !own.contains(&owner) => {
                        File::open(dir.join(name)).is_ok_and(|lock| {
                            matches!(lock.try_lock(), Err(TryLockError::WouldBlock))
                        })
                    }
                    _ => false,
                })
                .collect()
        };
        if let Some(dir) = &unsaved.dir {
            let waiting = std::time::Instant::now();
            while let still @ [_, ..] = &held(dir)[..] {
                assert!(
                    waiting.elapsed() < std::time::Duration::from_secs(20),
                    "locked still, by no run of the app this test knows of: {still:?}"
                );
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        }
        restore(&mut documents)
    }

    /// The start's restore while another run of the app, which the test has
    /// running, holds its lock: `restore_now` without the wait.
    fn restore_beside(state: &Mutex<Documents>) -> Restored {
        let _quiet = no_spawns();
        restore(&mut state.lock().unwrap())
    }

    /// Open `path` from the open dialog: its document's id.
    fn open(state: &Mutex<Documents>, path: &Path) -> u64 {
        match open_path(&mut state.lock().unwrap(), path.to_owned()).unwrap() {
            Opened::Opened { id, .. } => id,
            Opened::AlreadyOpen { id, .. } => panic!("open already, as {id}"),
            Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
        }
    }

    fn keep_now(state: &Mutex<Documents>, id: u64, edit: u64, text: &str) -> Result<bool, String> {
        keep(state, id, edit, text.as_bytes(), false)
    }

    fn save(state: &Mutex<Documents>, id: u64, text: &str, edit: Option<u64>) -> Conflict {
        match write_document(&NoTitle, state, id, None, text, false, edit).unwrap() {
            Ok(_) => panic!("written"),
            Err(conflict) => conflict,
        }
    }

    fn saved(state: &Mutex<Documents>, id: u64, text: &str, edit: Option<u64>) {
        write_document(&NoTitle, state, id, None, text, false, edit)
            .unwrap()
            .unwrap();
    }

    fn tabs(state: &Mutex<Documents>, ids: &[u64], active: u64) {
        show_tabs(&NoTitle, state, ids.to_vec(), Some(active), &[]).unwrap();
    }

    fn copy_of(state: &Mutex<Documents>, id: u64) -> Option<String> {
        state.lock().unwrap().copy_of(id)
    }

    /// The copies in `data`'s folder, by name.
    fn copies(data: &Path) -> Vec<String> {
        let names = listing(&data.join("unsaved"));
        names
            .into_iter()
            .filter(|name| is_copy_name(name))
            .collect()
    }

    /// What the copy `name` in `data`'s folder holds: its header, and text.
    fn read_copy(data: &Path, name: &str) -> (Header, Vec<u8>) {
        let bytes = fs::read(data.join("unsaved").join(name)).unwrap();
        match parse(&bytes) {
            Parsed::Copy(header, start) => (header, bytes[start..].to_vec()),
            other => panic!("{name}: {other:?}"),
        }
    }

    /// The text each kept tab came back with, by path (`None`: untitled).
    fn texts(restored: &Restored) -> Vec<(Option<String>, String)> {
        let kept = restored.kept.iter();
        kept.map(|kept| (kept.path.clone(), kept.contents.clone()))
            .collect()
    }

    fn shown(path: &Path) -> Option<String> {
        Some(path.display().to_string())
    }

    /// About 5 MiB of text in CRLF lines, with non-ASCII and a lone CR and
    /// LF, starting with `first`.
    fn five_mb(first: &str) -> String {
        let mut text = format!("{first}\r\n");
        let mut i = 0;
        while text.len() < 5 * 1024 * 1024 {
            text.push_str(&format!("Line {i}: caf\u{e9} \u{1f600} text\r\n"));
            i += 1;
        }
        text.push_str("mixed\nend\r");
        text
    }

    /// A kept copy reads back byte for byte: with its file, by canonical
    /// path, and that file's fingerprint as opened; or untitled, with
    /// neither. CRLF line endings and a 5 MB text included. And it comes
    /// back so at the next start.
    #[test]
    fn a_kept_copy_reads_back_byte_for_byte_with_its_file_and_fingerprint() {
        let dir = TempDir::new("keep-format");
        let data = dir.0.join("data");
        let a = dir.0.join("docs/a.md");
        fs::create_dir_all(a.parent().unwrap()).unwrap();
        fs::write(&a, "A as opened\r\n").unwrap();
        // The start's restore, after which the session names each copy.
        let state = start(&data);
        restore_now(&state);
        let first = open(&state, &a);
        let untitled = new_document(&state).unwrap();
        let typed = "A as typed\r\n\r\nwith \u{e9}\0 and CRLF\r\n";
        assert_eq!(keep_now(&state, first, 1, typed), Ok(true));
        let big = five_mb("untitled");
        assert_eq!(keep_now(&state, untitled, 1, &big), Ok(true));

        let names = copies(&data);
        assert_eq!(names.len(), 2);
        let name = copy_of(&state, first).unwrap();
        let (header, text) = read_copy(&data, &name);
        assert_eq!(text, typed.as_bytes());
        assert_eq!(header.file, Some(fs::canonicalize(&a).unwrap()));
        assert_eq!(header.baseline, Some(Fingerprint::of(b"A as opened\r\n")));
        assert_eq!(header.len, typed.len() as u64);
        let (header, text) = read_copy(&data, &copy_of(&state, untitled).unwrap());
        assert_eq!(text, big.as_bytes());
        assert_eq!((header.file, header.baseline), (None, None));

        // The next start: both back, as written.
        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            texts(&restored),
            [(shown(&a), typed.to_owned()), (None, big.clone())]
        );
        assert_eq!(fs::read(&a).unwrap(), b"A as opened\r\n");
    }

    /// Every length short of a whole copy, and a changed byte, are damaged;
    /// another program's file, or a later version's copy, isn't ours.
    #[test]
    fn a_copy_cut_short_or_changed_is_damaged() {
        let header = Header::of(Some(PathBuf::from("/notes/a.md")), None, b"text\r\n");
        let mut bytes = header.encode();
        bytes.extend(b"text\r\n");
        assert!(matches!(parse(&bytes), Parsed::Copy(..)));
        for len in 0..bytes.len() {
            assert!(matches!(parse(&bytes[..len]), Parsed::Damaged), "{len}");
        }
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(matches!(parse(&changed), Parsed::Damaged));
        let mut longer = bytes.clone();
        longer.push(b'!');
        assert!(matches!(parse(&longer), Parsed::Damaged));
        assert!(matches!(parse(b"something else entirely"), Parsed::Other));
        let mut later = bytes.clone();
        later[MAGIC.len()] = VERSION + 1;
        assert!(matches!(parse(&later), Parsed::Other));
    }

    /// The copy at `path` as the app wrote it before it had its name: the
    /// same bytes, under `OLD_MAGIC`.
    fn left_before_the_name(path: &Path) {
        let mut bytes = fs::read(path).unwrap();
        assert!(bytes.starts_with(MAGIC));
        bytes[..OLD_MAGIC.len()].copy_from_slice(OLD_MAGIC);
        fs::write(path, bytes).unwrap();
    }

    /// A copy under the header from before the app had its name reads as
    /// one under today's: whole, cut short, changed, or a later version's;
    /// and its mark is where it is in today's.
    #[test]
    fn a_copy_under_the_old_header_reads_as_one_under_today_s() {
        let header = Header::of(Some(PathBuf::from("/notes/a.md")), None, b"text\r\n");
        let mut bytes = header.encode();
        bytes.extend(b"text\r\n");
        bytes[..OLD_MAGIC.len()].copy_from_slice(OLD_MAGIC);
        assert!(matches!(parse(&bytes), Parsed::Copy(ref read, _) if *read == header));
        assert!(is_copy(&bytes));
        assert_eq!(bytes[MARK_AT], BOUND);
        for len in 0..bytes.len() {
            assert!(matches!(parse(&bytes[..len]), Parsed::Damaged), "{len}");
        }
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() ^= 1;
        assert!(matches!(parse(&changed), Parsed::Damaged));
        let mut later = bytes.clone();
        later[MAGIC.len()] = VERSION + 1;
        assert!(matches!(parse(&later), Parsed::Other));
        assert!(!is_copy(&later));
    }

    /// Copies kept before the app had its name come back at the next start
    /// as any copy does, and that start writes each again with today's
    /// header, under its own name, every other byte as it was. Its text
    /// then goes as any copy's does.
    #[test]
    fn copies_kept_before_the_name_come_back_and_are_written_again_with_today_s_header() {
        let dir = TempDir::new("keep-old-header");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A as saved\r\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let first = open(&state, &a);
        let untitled = new_document(&state).unwrap();
        tabs(&state, &[first, untitled], first);
        assert_eq!(keep_now(&state, first, 1, "A typed\r\n"), Ok(true));
        assert_eq!(keep_now(&state, untitled, 1, "untitled typed"), Ok(true));
        drop(state);
        let names = copies(&data);
        assert_eq!(names.len(), 2);
        let mut before = Vec::new();
        for name in &names {
            let path = data.join("unsaved").join(name);
            left_before_the_name(&path);
            before.push(fs::read(&path).unwrap());
        }

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [
                back(Some(&a), None, "A typed\r\n"),
                back(None, None, "untitled typed")
            ]
        );
        assert!(restored.damaged.is_empty());
        assert_eq!(copies(&data), names);
        for (name, old) in names.iter().zip(&before) {
            let mut expected = old.clone();
            expected[..MAGIC.len()].copy_from_slice(MAGIC);
            let now = fs::read(data.join("unsaved").join(name)).unwrap();
            assert_eq!(now, expected, "{name}");
        }
        assert!(
            listing(&data.join("unsaved"))
                .iter()
                .all(|name| !name.ends_with(".tmp"))
        );

        // Saved: its copy goes.
        saved(&state, restored.kept[0].id, "A typed\r\n", Some(0));
        assert_eq!(fs::read(&a).unwrap(), b"A typed\r\n");
        assert_eq!(copies(&data).len(), 1);
        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(kept_back(&restored), [back(None, None, "untitled typed")]);
    }

    /// A copy kept before the app had its name that the start can't write
    /// again stays as it was, and still comes back. A save of its document
    /// marks it loose, and flushes that, before it writes the file, as with
    /// any copy, and then removes it; a keep writes it whole, with today's
    /// header. The next start tries again, and writes it then.
    #[test]
    fn a_copy_kept_before_the_name_that_cant_be_written_again_still_comes_back_and_is_marked() {
        let dir = TempDir::new("keep-old-header-stays");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        for path in [&a, &b, &c] {
            fs::write(path, "as saved\n").unwrap();
        }
        let state = start(&data);
        restore_now(&state);
        let ids = [&a, &b, &c].map(|path| open(&state, path));
        tabs(&state, &ids, ids[0]);
        for (id, text) in ids.iter().zip(["A typed\n", "B typed\n", "C typed\n"]) {
            assert_eq!(keep_now(&state, *id, 1, text), Ok(true));
        }
        let names = ids.map(|id| copy_of(&state, id).unwrap());
        drop(state);
        let mut before = Vec::new();
        for name in &names {
            let path = data.join("unsaved").join(name);
            left_before_the_name(&path);
            before.push(fs::read(&path).unwrap());
        }

        // Every copy's flush fails: none is written again.
        let state = start(&data);
        fail_flushes(Flush::Copies, &[], true);
        let restored = restore_now(&state);
        fail_flushes(Flush::Copies, &[], false);
        assert_eq!(
            kept_back(&restored),
            [
                back(Some(&a), None, "A typed\n"),
                back(Some(&b), None, "B typed\n"),
                back(Some(&c), None, "C typed\n")
            ]
        );
        for (name, old) in names.iter().zip(&before) {
            assert_eq!(&fs::read(data.join("unsaved").join(name)).unwrap(), old);
        }
        assert_eq!(copies(&data).len(), 3);
        let [a_id, b_id, _] = [0, 1, 2].map(|i| restored.kept[i].id);

        // A save: the mark first, written and flushed, then the file, then
        // the copy goes.
        fail_flushes(Flush::Marks, &[], false);
        saved(&state, a_id, "A typed\n", Some(0));
        assert_eq!(flushes_tried(Flush::Marks), [(Some(LOOSE), true)]);
        assert_eq!(fs::read(&a).unwrap(), b"A typed\n");
        assert!(!data.join("unsaved").join(&names[0]).exists());
        // A save whose mark can't be flushed writes nothing, and marks the
        // copy bound again.
        fail_flushes(Flush::Marks, &[true], false);
        refused_unmarked(&state, b_id, None);
        assert_eq!(fs::read(&b).unwrap(), b"as saved\n");
        assert_eq!(
            flushes_tried(Flush::Marks),
            [(Some(LOOSE), false), (Some(BOUND), true)]
        );
        assert_eq!(
            fs::read(data.join("unsaved").join(&names[1])).unwrap(),
            before[1]
        );
        // A keep writes it whole, with today's header.
        assert_eq!(keep_now(&state, b_id, 1, "B typed more\n"), Ok(true));
        let written = fs::read(data.join("unsaved").join(&names[1])).unwrap();
        assert!(written.starts_with(MAGIC));
        let (header, text) = read_copy(&data, &names[1]);
        assert!(header.bound);
        assert_eq!(text, b"B typed more\n");
        drop(state);

        // The next start writes c's again.
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [
                back(Some(&b), None, "B typed more\n"),
                back(Some(&c), None, "C typed\n")
            ]
        );
        let mut expected = before[2].clone();
        expected[..MAGIC.len()].copy_from_slice(MAGIC);
        assert_eq!(
            fs::read(data.join("unsaved").join(&names[2])).unwrap(),
            expected
        );
    }

    #[test]
    fn names_are_the_folders_own() {
        assert!(is_copy_name("1731400000000-1234-0-7.unsaved"));
        for name in [
            "1731400000000-1234-0-7.unsaved.tmp",
            "1731400000000-1234-0.owner",
            "../1731400000000-1234-0-7.unsaved",
            "/tmp/1-2-3-4.unsaved",
            "1-2-3.unsaved",
            "1-2-3-x.unsaved",
            "1-2-3-+4.unsaved",
            "a-2-3-4.unsaved",
            "1-2-3-4.copy",
            "",
        ] {
            assert!(!is_copy_name(name), "{name}");
        }
    }

    /// S16 for kept text: the folder 0700, each copy and lock file 0600,
    /// the user's own, and nothing beside the document. A folder found
    /// wider is narrowed.
    #[cfg(unix)]
    #[test]
    fn the_folder_and_the_copies_are_private() {
        use crate::recovery::effective_uid;
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = TempDir::new("keep-private");
        let data = dir.0.join("data");
        let a = dir.file("docs/a.md");
        let state = start(&data);
        let id = open(&state, &a);
        assert_eq!(keep_now(&state, id, 1, "typed"), Ok(true));
        let folder = data.join("unsaved");
        let mode = |path: &Path| fs::metadata(path).unwrap().mode() & 0o777;
        assert_eq!(mode(&folder), 0o700);
        assert_eq!(fs::metadata(&folder).unwrap().uid(), effective_uid());
        for name in listing(&folder) {
            assert_eq!(mode(&folder.join(&name)), 0o600, "{name}");
            assert_eq!(
                fs::metadata(folder.join(&name)).unwrap().uid(),
                effective_uid()
            );
        }
        assert_eq!(listing(&dir.0.join("docs")), ["a.md"]);

        fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(keep_now(&state, id, 2, "typed again"), Ok(true));
        assert_eq!(mode(&folder), 0o700);
    }

    /// S15 for kept text: a folder that can't be the app's own is refused,
    /// and nothing is kept: no folder for the app's data, a file in its
    /// place, a symlink in its place, and, on Unix, a folder of another
    /// user's (the file system's root, if the tests aren't run as root).
    #[test]
    fn a_folder_that_isnt_private_is_refused_and_nothing_is_kept() {
        let dir = TempDir::new("keep-refused");
        let a = dir.file("docs/a.md");
        let refused = |unsaved: Option<PathBuf>, said: &str| {
            let mut open = Documents::new(Recovery::at(None));
            open.unsaved = Unsaved::at(unsaved);
            let state = Mutex::new(open);
            let id = open_path(&mut state.lock().unwrap(), a.clone())
                .unwrap()
                .id()
                .unwrap();
            let error = keep_now(&state, id, 1, "typed").unwrap_err();
            assert!(error.contains("couldn't be kept"), "{error}");
            assert!(error.contains(said), "{error}");
            assert_eq!(copy_of(&state, id), None);
            assert_eq!(fs::read(&a).unwrap(), b"x");
        };
        refused(None, "no folder for its own data");
        let file = dir.file("a-file");
        refused(Some(file.clone()), "isn't a folder");
        assert_eq!(fs::read(&file).unwrap(), b"x");
        #[cfg(unix)]
        {
            let elsewhere = dir.0.join("elsewhere");
            fs::create_dir(&elsewhere).unwrap();
            let link = dir.0.join("link");
            std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
            refused(Some(link), "isn't a folder");
            assert!(listing(&elsewhere).is_empty());
            let root = Path::new("/");
            if crate::recovery::effective_uid() != 0 {
                use std::os::unix::fs::MetadataExt;
                assert_eq!(fs::metadata(root).unwrap().uid(), 0);
                refused(Some(root.to_owned()), "belongs to another user");
            }
        }
        assert_eq!(listing(&dir.0.join("docs")), ["a.md"]);
    }

    /// Set in `a_keep_cut_off_part_way_keeps_nothing_new`'s own process, to
    /// its folder.
    #[cfg(unix)]
    const CUT_OFF: &str = "ANOTHERMD_TEST_KEEP_CUT_OFF";

    /// A keep whose write fails part-way (the process's file-size limit,
    /// `ulimit -f`, as a full disk would) returns the error, and leaves
    /// nothing at a new name and the earlier copy as it was.
    #[cfg(unix)]
    #[test]
    fn a_keep_cut_off_part_way_keeps_nothing_new() {
        if let Some(data) = std::env::var_os(CUT_OFF) {
            // In the limited process.
            let data = PathBuf::from(data);
            let state = start(&data);
            let id = new_document(&state).unwrap();
            assert_eq!(keep_now(&state, id, 1, "kept first\r\n"), Ok(true));
            let error = keep_now(&state, id, 2, &"too long\r\n".repeat(1024)).unwrap_err();
            assert!(error.contains("File too large"), "{error}");
            assert!(error.contains("couldn't be kept"), "{error}");
            assert!(copy_of(&state, id).is_some());
            // The next keep, of text that fits, is kept.
            assert_eq!(keep_now(&state, id, 3, "kept third\r\n"), Ok(true));
            let error = keep_now(&state, id, 4, &"too long\r\n".repeat(1024)).unwrap_err();
            assert!(error.contains("File too large"), "{error}");
            return;
        }
        let dir = TempDir::new("keep-cut-off");
        let data = dir.0.join("data");
        let test = module_path!().split_once("::").unwrap().1;
        let output = crate::testing::rerun(
            &format!("{test}::a_keep_cut_off_part_way_keeps_nothing_new"),
            "trap '' XFSZ && ulimit -f 2",
            &[(CUT_OFF, data.as_os_str())],
        );
        let printed = crate::testing::printed(&output);
        assert!(output.status.success(), "{printed}");
        assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
        // One copy, holding the last text that fit, and no temporary file.
        let names = copies(&data);
        assert_eq!(names.len(), 1);
        let folder = listing(&data.join("unsaved"));
        assert!(
            !folder.iter().any(|name| name.ends_with(".tmp")),
            "{folder:?}"
        );
        assert_eq!(read_copy(&data, &names[0]).1, b"kept third\r\n");
        let state = start(&data);
        assert_eq!(
            texts(&restore_now(&state)),
            [(None, "kept third\r\n".to_owned())]
        );
    }

    /// Set in the processes `a_keep_killed_at_any_point_leaves_a_whole_copy`
    /// kills, to its folder.
    const KILLED: &str = "ANOTHERMD_TEST_KEEP_KILLED";

    /// What a process to be killed prints once it is keeping, on a line of
    /// its own.
    const READY: &str = "anothermd-test: keeping";

    /// Generation `g` of the killed processes' text: 5 MB, named for `g`.
    fn generation(g: u64) -> String {
        five_mb(&format!("generation {g}"))
    }

    /// Which generation `text` is, if it is one, whole.
    fn generation_of(text: &str) -> Option<u64> {
        let first = text.split("\r\n").next()?;
        let g = first.strip_prefix("generation ")?.parse().ok()?;
        (text == generation(g)).then_some(g)
    }

    /// Kept text's copy, killed while it is being kept: a process starts,
    /// takes the copy the last one left, keeps a new 5 MB text in it over
    /// and over, and is killed at a random point, 50 times. Each start after
    /// a kill finds one copy, whole: the last one kept or the one being
    /// kept, never older, and never a damaged one as text. Runs on Windows
    /// too (the Windows CI).
    #[test]
    fn a_keep_killed_at_any_point_leaves_a_whole_copy() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        if let Some(data) = std::env::var_os(KILLED) {
            // In a process to be killed.
            let data = PathBuf::from(data);
            let (state, restored) = taken(&data);
            let kept = &restored.kept[0];
            let mut g = generation_of(&kept.contents).unwrap();
            // On a line of its own: libtest's own output comes first.
            println!("\n{READY}");
            std::io::stdout().flush().unwrap();
            // Killed long before this; never left running if the test isn't.
            let started = Instant::now();
            for edit in 1.. {
                g += 1;
                keep(&state, kept.id, edit, generation(g).as_bytes(), false).unwrap();
                assert!(started.elapsed() < Duration::from_secs(60), "not killed");
            }
            unreachable!();
        }
        let dir = TempDir::new("keep-killed");
        let data = dir.0.join("data");
        // The first copy, kept by an app that has closed.
        {
            let state = start(&data);
            let id = new_document(&state).unwrap();
            keep_now(&state, id, 1, &generation(0)).unwrap();
        }
        let test = module_path!().split_once("::").unwrap().1;
        let name = format!("{test}::a_keep_killed_at_any_point_leaves_a_whole_copy");
        // A seed of its own each run, printed to run it again.
        let seed = now() | 1;
        println!("seed {seed}");
        let mut random = seed;
        let mut last = 0;
        for round in 0..50 {
            let mut child = crate::testing::spawn(
                Command::new(std::env::current_exe().unwrap())
                    .args([name.as_str(), "--exact", "--nocapture", "--test-threads=1"])
                    .env(KILLED, &data)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null()),
            )
            .unwrap();
            let mut lines = std::io::BufReader::new(child.stdout.take().unwrap()).lines();
            let ready = lines.find(|line| line.as_ref().is_ok_and(|line| line == READY));
            assert!(
                ready.is_some(),
                "round {round}: the process never started keeping"
            );
            // xorshift64: up to 400 ms, several keeps' worth.
            random ^= random << 13;
            random ^= random >> 7;
            random ^= random << 17;
            std::thread::sleep(Duration::from_millis(random % 400));
            child.kill().unwrap();
            child.wait().unwrap();
            drop(lines);
            // The next start.
            let started = Instant::now();
            let (state, restored) = taken(&data);
            assert!(
                restored.damaged.is_empty(),
                "round {round}: {:?}",
                restored.damaged
            );
            assert_eq!(restored.kept.len(), 1, "round {round}");
            let g = generation_of(&restored.kept[0].contents);
            assert!(
                g.is_some_and(|g| g >= last),
                "round {round}: {g:?} after {last}"
            );
            last = g.unwrap();
            let names = listing(&data.join("unsaved"));
            assert_eq!(copies(&data).len(), 1, "round {round}: {names:?}");
            assert!(
                !names.iter().any(|name| name.ends_with(".tmp")),
                "{names:?}"
            );
            assert!(started.elapsed() < Duration::from_secs(30));
            drop(state);
        }
        println!("50 kills, the last copy kept was generation {last}");
    }

    /// A start that takes the copy the last process left: on Windows, the
    /// OS can take a moment to let go of a killed process's lock, and on
    /// Unix another test's process can hold it for a moment as it starts.
    fn taken(data: &Path) -> (Mutex<Documents>, Restored) {
        let started = std::time::Instant::now();
        loop {
            let state = start(data);
            let restored = restore_now(&state);
            if !restored.kept.is_empty() || started.elapsed().as_secs() > 10 {
                return (state, restored);
            }
            drop(state);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// An older keep that arrives after a newer one keeps nothing; so does
    /// one that arrives after a Save of its text, or of newer text, and
    /// after a report that the document has no unsaved changes. A keep of
    /// newer text than a save's is kept.
    #[test]
    fn a_late_keep_never_leaves_older_text() {
        let dir = TempDir::new("keep-late");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        let id = open(&state, &a);
        // Nothing to keep at the text as opened.
        assert_eq!(keep_now(&state, id, 0, "A\n"), Ok(false));
        assert!(copies(&data).is_empty());
        assert_eq!(keep_now(&state, id, 3, "three"), Ok(true));
        assert_eq!(keep_now(&state, id, 2, "two"), Ok(false));
        assert_eq!(keep_now(&state, id, 3, "three again"), Ok(false));
        let name = copy_of(&state, id).unwrap();
        assert_eq!(read_copy(&data, &name).1, b"three");

        // Saved as of edit 3, then the keep of 3 arrives: no copy left.
        saved(&state, id, "three", Some(3));
        assert_eq!(copies(&data), Vec::<String>::new());
        assert_eq!(keep_now(&state, id, 3, "three"), Ok(false));
        assert_eq!(keep_now(&state, id, 2, "two"), Ok(false));
        assert_eq!(copies(&data), Vec::<String>::new());
        assert_eq!(copy_of(&state, id), None);

        // A keep of newer text than a save's stays, whichever came first.
        assert_eq!(keep_now(&state, id, 5, "five"), Ok(true));
        saved(&state, id, "four", Some(4));
        assert_eq!(read_copy(&data, &name).1, b"five");
        // No unsaved changes as of 6 (undone back to the saved text): the
        // report removes nothing, and the saved text is kept in the
        // copy's place when the webview sends it.
        report_modified(&NoTitle, &state, id, false, None).unwrap();
        assert_eq!(read_copy(&data, &name).1, b"five");
        assert_eq!(keep_now(&state, id, 6, "four"), Ok(true));
        assert_eq!(read_copy(&data, &name).1, b"four");
        // Don't Save for that text, as the window closes: the copy goes,
        // and a keep no newer keeps nothing.
        report_modified(&NoTitle, &state, id, false, Some(6)).unwrap();
        assert_eq!(copies(&data), Vec::<String>::new());
        assert_eq!(keep_now(&state, id, 6, "four"), Ok(false));
        assert_eq!(keep_now(&state, id, 7, "seven"), Ok(true));
        assert_eq!(read_copy(&data, &name).1, b"seven");
        // A save that sends no number takes the copy, whatever it holds.
        saved(&state, id, "seven", None);
        assert_eq!(copies(&data), Vec::<String>::new());
        assert_eq!(keep_now(&state, id, 7, "seven"), Ok(false));
        assert_eq!(fs::read(&a).unwrap(), b"seven");
    }

    /// A copy's header, as it is on disk: its file and what Save checks.
    fn bound(data: &Path, name: &str) -> (Option<PathBuf>, Option<Fingerprint>) {
        let header = read_copy(data, name).0;
        (header.file, header.baseline)
    }

    /// A copy that holds a later edit than a Save As wrote stays, and is the
    /// new file's from then on: at the next start its text comes back for
    /// the file saved to, and a Save writes there. The file the document had
    /// before is never written. An untitled document's copy gains its file
    /// in the same way.
    #[test]
    fn a_copy_that_stays_through_a_save_as_comes_back_for_the_new_file() {
        let dir = TempDir::new("keep-save-as-stays");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\r\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        let untitled = new_document(&state).unwrap();
        tabs(&state, &[id, untitled], id);
        // Edit 2 is kept while the Save As of edit 1 is on its way.
        assert_eq!(keep_now(&state, id, 2, "newer B edits\r\n"), Ok(true));
        assert_eq!(keep_now(&state, untitled, 2, "newer C edits\r\n"), Ok(true));
        let [name, untitled_name] = [id, untitled].map(|id| copy_of(&state, id).unwrap());
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&a).unwrap()),
                Some(Fingerprint::of(b"original A\r\n"))
            )
        );
        assert_eq!(bound(&data, &untitled_name), (None, None));
        for (id, target, text) in [
            (id, &b, "older B snapshot\r\n"),
            (untitled, &c, "older C snapshot\r\n"),
        ] {
            write_document(
                &NoTitle,
                &state,
                id,
                Some(target.clone()),
                text,
                false,
                Some(1),
            )
            .unwrap()
            .unwrap();
        }
        // The copies stay, with their text, under their names, for the
        // files saved to and what was written there.
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        assert_eq!(copies(&data).len(), 2);
        assert_eq!(read_copy(&data, &name).1, b"newer B edits\r\n");
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&b).unwrap()),
                Some(Fingerprint::of(b"older B snapshot\r\n"))
            )
        );
        assert_eq!(read_copy(&data, &untitled_name).1, b"newer C edits\r\n");
        assert_eq!(
            bound(&data, &untitled_name),
            (
                Some(fs::canonicalize(&c).unwrap()),
                Some(Fingerprint::of(b"older C snapshot\r\n"))
            )
        );
        assert!(
            listing(&data.join("unsaved"))
                .iter()
                .all(|name| !name.ends_with(".tmp"))
        );
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        let back: Vec<_> = restored
            .kept
            .iter()
            .map(|kept| (kept.path.clone(), kept.file, kept.contents.as_str()))
            .collect();
        assert_eq!(
            back,
            [
                (shown(&b), Some(FileState::Unchanged), "newer B edits\r\n"),
                (shown(&c), Some(FileState::Unchanged), "newer C edits\r\n"),
            ]
        );
        assert!(restored.opened.is_empty());
        // Nothing was written by the restore, and Save writes the new files.
        assert_eq!(fs::read(&b).unwrap(), b"older B snapshot\r\n");
        for kept in &restored.kept {
            saved(&state, kept.id, &kept.contents, Some(0));
        }
        assert_eq!(fs::read(&a).unwrap(), b"original A\r\n");
        assert_eq!(fs::read(&b).unwrap(), b"newer B edits\r\n");
        assert_eq!(fs::read(&c).unwrap(), b"newer C edits\r\n");
        assert!(copies(&data).is_empty());
    }

    /// A copy that holds a later edit than a Save wrote stays, checked from
    /// then on against what that save wrote: at the next start, a file that
    /// still holds it is unchanged and Save writes it; one changed outside
    /// the app since, even back to what it held before the save, has
    /// changed, and Save asks. The same goes for a save that wrote over an
    /// outside change, once the user agreed.
    #[test]
    fn a_copy_that_stays_through_a_save_is_checked_against_what_the_save_wrote() {
        let dir = TempDir::new("keep-save-stays");
        let data = dir.0.join("data");
        let [same, reverted, agreed] = ["same.md", "reverted.md", "agreed.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, "initial\n").unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let ids = [&same, &reverted, &agreed].map(|path| open(&state, path));
        tabs(&state, &ids, ids[0]);
        for id in ids {
            assert_eq!(keep_now(&state, id, 2, "newer unsaved\n"), Ok(true));
        }
        saved(&state, ids[0], "saved edit 1\n", Some(1));
        saved(&state, ids[1], "saved edit 1\n", Some(1));
        // Changed outside: Save asks, and the copy is as it was. Agreed to:
        // written, and the copy is checked against that.
        fs::write(&agreed, "changed outside\n").unwrap();
        let name = copy_of(&state, ids[2]).unwrap();
        assert_eq!(
            save(&state, ids[2], "saved edit 1\n", Some(1)),
            Conflict::Changed
        );
        assert_eq!(bound(&data, &name).1, Some(Fingerprint::of(b"initial\n")));
        write_document(
            &NoTitle,
            &state,
            ids[2],
            None,
            "saved edit 1\n",
            true,
            Some(1),
        )
        .unwrap()
        .unwrap();
        for id in ids {
            let name = copy_of(&state, id).unwrap();
            assert_eq!(read_copy(&data, &name).1, b"newer unsaved\n");
            assert_eq!(
                bound(&data, &name).1,
                Some(Fingerprint::of(b"saved edit 1\n"))
            );
        }
        drop(state);
        // Back to what it held before the save.
        fs::write(&reverted, "initial\n").unwrap();

        let state = start(&data);
        let restored = restore_now(&state);
        let back: Vec<_> = restored
            .kept
            .iter()
            .map(|kept| (kept.path.clone(), kept.file))
            .collect();
        assert_eq!(
            back,
            [
                (shown(&same), Some(FileState::Unchanged)),
                (shown(&reverted), Some(FileState::Changed)),
                (shown(&agreed), Some(FileState::Unchanged)),
            ]
        );
        let ids: Vec<u64> = restored.kept.iter().map(|kept| kept.id).collect();
        saved(&state, ids[0], "newer unsaved\n", Some(0));
        assert_eq!(
            save(&state, ids[1], "newer unsaved\n", Some(0)),
            Conflict::Changed
        );
        assert_eq!(fs::read(&same).unwrap(), b"newer unsaved\n");
        assert_eq!(fs::read(&reverted).unwrap(), b"initial\n");
        assert_eq!(fs::read(&agreed).unwrap(), b"saved edit 1\n");
    }

    /// The path each document came back as from its file, in order.
    fn opened_paths(restored: &Restored) -> Vec<String> {
        let opened = restored.opened.iter();
        opened
            .map(|opened| match opened {
                Opened::Opened { path, .. }
                | Opened::AlreadyOpen { path, .. }
                | Opened::Unreadable { path, .. } => path.clone(),
            })
            .collect()
    }

    /// The kept tabs as they came back: path (`None`: untitled), the file
    /// the text was kept for if it came back untitled, and the text.
    fn kept_back(restored: &Restored) -> Vec<(Option<String>, Option<String>, String)> {
        let kept = restored.kept.iter();
        kept.map(|kept| {
            (
                kept.path.clone(),
                kept.kept_for.clone(),
                kept.contents.clone(),
            )
        })
        .collect()
    }

    fn back(
        path: Option<&Path>,
        kept_for: Option<&Path>,
        text: &str,
    ) -> (Option<String>, Option<String>, String) {
        (
            path.and_then(shown),
            kept_for.and_then(shown),
            text.to_owned(),
        )
    }

    /// Save As to `target`: written.
    fn saved_as(state: &Mutex<Documents>, id: u64, target: &Path, text: &str, edit: u64) {
        write_document(
            &NoTitle,
            state,
            id,
            Some(target.to_owned()),
            text,
            false,
            Some(edit),
        )
        .unwrap()
        .unwrap();
    }

    /// Something in the way of the name document `id`'s copy is written
    /// under, so that writing it, by a keep or again after a save, fails.
    fn block_copy(state: &Mutex<Documents>, data: &Path, id: u64) -> PathBuf {
        let name = copy_of(state, id).unwrap();
        let blocker = data.join("unsaved").join(format!("{name}.tmp"));
        fs::create_dir(&blocker).unwrap();
        blocker
    }

    /// A copy that stays through a save, holding a later edit, but can't be
    /// written again for the file saved to, stays as it was: its text was
    /// kept, and is in no file. The session stops naming it, and the save
    /// stands. If the app stops before another keep, the next start gives
    /// the text back untitled, saying which file it was kept for, so a Save
    /// writes no file: neither the one the document had nor the one saved
    /// to. Save As and Save alike.
    #[test]
    fn a_copy_that_cant_be_written_again_after_a_save_stays_and_comes_back_untitled() {
        let dir = TempDir::new("keep-rebind-fails-stays");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        fs::write(&c, "original C\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &c].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        assert_eq!(
            keep_now(&state, first, 2, "acknowledged newer text\r\n"),
            Ok(true)
        );
        assert_eq!(keep_now(&state, second, 2, "newer C text\n"), Ok(true));
        let names = [first, second].map(|id| copy_of(&state, id).unwrap());
        for id in [first, second] {
            block_copy(&state, &data, id);
        }
        saved_as(&state, first, &b, "older snapshot\n", 1);
        saved(&state, second, "older C snapshot\n", Some(1));
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        assert_eq!(fs::read(&c).unwrap(), b"older C snapshot\n");
        // Both copies are there still, as they were kept, and unnamed.
        assert_eq!(copy_of(&state, first), None);
        assert_eq!(copy_of(&state, second), None);
        assert_eq!(
            read_copy(&data, &names[0]).1,
            b"acknowledged newer text\r\n"
        );
        assert_eq!(
            bound(&data, &names[0]),
            (
                Some(fs::canonicalize(&a).unwrap()),
                Some(Fingerprint::of(b"original A\n"))
            )
        );
        assert_eq!(read_copy(&data, &names[1]).1, b"newer C text\n");
        // Stopped before another keep.
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            opened_paths(&restored),
            [b.display().to_string(), c.display().to_string()]
        );
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&a), "acknowledged newer text\r\n"),
                back(None, Some(&c), "newer C text\n"),
            ]
        );
        assert!(restored.kept.iter().all(|kept| kept.file.is_none()));
        // Save writes nothing: the text is untitled. Save As asks where.
        for kept in &restored.kept {
            let refused = write_document(
                &NoTitle,
                &state,
                kept.id,
                None,
                &kept.contents,
                false,
                Some(0),
            );
            assert_eq!(refused.err().as_deref(), Some(crate::document::NO_FILE));
        }
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        assert_eq!(fs::read(&c).unwrap(), b"older C snapshot\n");
        assert_eq!(copies(&data).len(), 2);
    }

    /// A copy that couldn't be written again after a save is written whole
    /// by the next keep of the edit it holds, which is wanted again, for
    /// the file saved to: the session names it again, and the next start
    /// gives it back for that file. A save that is refused, or fails, while
    /// it is unbound leaves it unbound; one that fails while it is bound
    /// leaves it named. A copy that isn't whole when its save ends stays
    /// too, for the next keep to write whole.
    #[test]
    fn a_copy_that_couldnt_be_written_again_is_written_whole_by_the_next_keep() {
        let dir = TempDir::new("keep-rebind-fails-kept-again");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        assert_eq!(keep_now(&state, id, 2, "newer B edits\n"), Ok(true));
        let name = copy_of(&state, id).unwrap();
        let blocker = block_copy(&state, &data, id);
        saved_as(&state, id, &b, "older B snapshot\n", 1);
        assert_eq!(copy_of(&state, id), None);
        // b changed outside: Save is refused, and the copy stays unnamed.
        fs::write(&b, "changed outside\n").unwrap();
        assert_eq!(save(&state, id, "B edit 1\n", Some(1)), Conflict::Changed);
        assert_eq!(copy_of(&state, id), None);
        fs::write(&b, "older B snapshot\n").unwrap();
        // The same edit is wanted again, and kept once it can be.
        assert!(keep_now(&state, id, 2, "newer B edits\n").is_err());
        fs::remove_dir(&blocker).unwrap();
        assert_eq!(keep_now(&state, id, 2, "newer B edits\n"), Ok(true));
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        assert_eq!(keep_now(&state, id, 2, "newer B edits\n"), Ok(false));
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&b).unwrap()),
                Some(Fingerprint::of(b"older B snapshot\n"))
            )
        );
        // A save that fails while the copy is named: it stays named.
        fs::write(&b, "changed outside\n").unwrap();
        assert_eq!(save(&state, id, "B edit 1\n", Some(1)), Conflict::Changed);
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        fs::write(&b, "older B snapshot\n").unwrap();

        // A copy that isn't whole when its save ends stays, unnamed, and
        // the next keep of its edit writes it whole.
        assert_eq!(keep_now(&state, id, 4, "newest B edits\n"), Ok(true));
        let copy = data.join("unsaved").join(&name);
        let whole = fs::read(&copy).unwrap();
        fs::write(&copy, &whole[..whole.len() - 1]).unwrap();
        saved(&state, id, "B edit 3\n", Some(3));
        assert_eq!(copy_of(&state, id), None);
        assert_eq!(copies(&data), [name.as_str()]);
        assert_eq!(keep_now(&state, id, 4, "newest B edits\n"), Ok(true));
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [back(Some(&b), None, "newest B edits\n")]
        );
        assert_eq!(restored.kept[0].file, Some(FileState::Unchanged));
        assert!(restored.damaged.is_empty());
        saved(&state, restored.kept[0].id, "newest B edits\n", Some(0));
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"newest B edits\n");
        assert!(copies(&data).is_empty());
    }

    /// A copy that couldn't be written again after a save still goes when
    /// its document closes after Don't Save, or the user chooses Don't
    /// Save for it as the window closes: the user dropped its text.
    /// Nothing comes back.
    #[test]
    fn a_copy_that_couldnt_be_written_again_goes_on_close_or_dont_save() {
        let dir = TempDir::new("keep-rebind-fails-then-goes");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &b].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        for id in [first, second] {
            keep_now(&state, id, 2, "newer\n").unwrap();
            block_copy(&state, &data, id);
        }
        saved_as(&state, first, &c, "older\n", 1);
        saved(&state, second, "older\n", Some(1));
        assert_eq!(copies(&data).len(), 2);
        forget_document(&NoTitle, &state, first, CloseAs::Discard).unwrap();
        // Don't Save as the window closes, for its text as of edit 3.
        report_modified(&NoTitle, &state, second, false, Some(3)).unwrap();
        assert!(copies(&data).is_empty());
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert!(restored.kept.is_empty());
        assert_eq!(opened_paths(&restored), [b.display().to_string()]);
    }

    /// The unsaved folder made read-only after a keep: a Save As of an
    /// earlier edit can neither write the copy again nor remove it, and a
    /// Save of the kept edit itself can't remove its copy. Each save stands.
    /// At the next start, the copy of text that is in no file comes back
    /// untitled, saying which file it was kept for, and Save writes no
    /// file; the copy whose text its file holds is removed then, now that
    /// it can be. The file the document had before the Save As is never
    /// written.
    #[cfg(unix)]
    #[test]
    fn a_copy_that_can_be_neither_written_again_nor_removed_comes_back_untitled() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("keep-read-only-folder");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        fs::write(&c, "original C\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &c].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        keep_now(&state, first, 2, "acknowledged newer text\n").unwrap();
        keep_now(&state, second, 2, "C as saved\n").unwrap();
        let folder = data.join("unsaved");
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        saved_as(&state, first, &b, "older snapshot\n", 1);
        saved(&state, second, "C as saved\n", Some(2));
        assert_eq!(copy_of(&state, first), None);
        assert_eq!(copy_of(&state, second), None);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(copies(&data).len(), 2);
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            opened_paths(&restored),
            [b.display().to_string(), c.display().to_string()]
        );
        assert_eq!(
            kept_back(&restored),
            [back(None, Some(&a), "acknowledged newer text\n")]
        );
        assert_eq!(copies(&data).len(), 1);
        for kept in &restored.kept {
            let refused = write_document(
                &NoTitle,
                &state,
                kept.id,
                None,
                &kept.contents,
                false,
                Some(0),
            );
            assert_eq!(refused.err().as_deref(), Some(crate::document::NO_FILE));
        }
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        assert_eq!(fs::read(&c).unwrap(), b"C as saved\n");
    }

    /// Everything in the way of the session being written: each name it is
    /// written under before it is moved into place is taken (recent.rs,
    /// `write_whole`), so the session file stays as it is, as it does while
    /// the config folder can't be written. Returns what to remove to let it
    /// be written again.
    fn block_session(data: &Path) -> Vec<PathBuf> {
        let config = data.join("config");
        fs::create_dir_all(&config).unwrap();
        (0..crate::recent::TEMP_NAMES)
            .map(|n| {
                let name = format!(".session.json.{}.{n}.tmp", std::process::id());
                let blocker = config.join(name);
                fs::create_dir(&blocker).unwrap();
                blocker
            })
            .collect()
    }

    fn unblock(blockers: &[PathBuf]) {
        for blocker in blockers {
            fs::remove_dir(blocker).unwrap();
        }
    }

    /// What the webview is still to be told, taken.
    fn troubles(state: &Mutex<Documents>) -> Vec<String> {
        std::mem::take(&mut state.lock().unwrap().troubles)
    }

    /// Whether the copy `name` in `data`'s folder is marked bound.
    fn marked_bound(data: &Path, name: &str) -> bool {
        read_copy(data, name).0.bound
    }

    /// Every document that came back with kept text has unsaved changes,
    /// and titles the window so.
    fn all_unsaved(state: &Mutex<Documents>, restored: &Restored, context: &str) {
        for kept in &restored.kept {
            let mut documents = state.lock().unwrap();
            assert!(documents.is_modified(kept.id), "{context}: {kept:?}");
            let (tabs, active) = documents.tabs();
            let (tabs, active) = (tabs.to_vec(), active);
            documents
                .set_tabs(vec![kept.id], Some(kept.id), &[])
                .unwrap();
            assert!(documents.title().starts_with("• "), "{context}: {kept:?}");
            if let Some(active) = active {
                documents.set_tabs(tabs, Some(active), &[]).unwrap();
            }
        }
    }

    /// Save of each document that came back with kept text: one that came
    /// back untitled writes nothing, since it has no file.
    fn save_refuses_untitled(state: &Mutex<Documents>, restored: &Restored, context: &str) {
        for kept in restored.kept.iter().filter(|kept| kept.path.is_none()) {
            let refused = write_document(
                &NoTitle,
                state,
                kept.id,
                None,
                &kept.contents,
                false,
                Some(0),
            );
            assert_eq!(
                refused.err().as_deref(),
                Some(crate::document::NO_FILE),
                "{context}"
            );
        }
    }

    /// A copy's mark is one byte of its header, written in place: marking it
    /// loose, or bound again, changes nothing else, and the copy is whole
    /// before and after. Any other byte there reads as loose. Marking a file
    /// that isn't there, or isn't a copy, writes nothing.
    #[test]
    fn a_copys_mark_is_written_in_place_and_changes_nothing_else() {
        let dir = TempDir::new("keep-mark");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\r\n").unwrap();
        let state = start(&data);
        let id = open(&state, &a);
        assert_eq!(keep_now(&state, id, 1, "typed\r\nmore"), Ok(true));
        let name = copy_of(&state, id).unwrap();
        let path = data.join("unsaved").join(&name);
        let kept = fs::read(&path).unwrap();
        assert_eq!(kept[MARK_AT], BOUND);
        assert!(marked_bound(&data, &name));
        let unsaved = Unsaved::at(Some(data.join("unsaved")));
        assert!(!unsaved.reads_loose(&name));
        fail_flushes(Flush::Marks, &[], false);
        fail_flushes(Flush::Folders, &[], false);

        unsaved.loosen(&name).unwrap();
        assert!(unsaved.reads_loose(&name));
        let loose = fs::read(&path).unwrap();
        assert_eq!(loose[MARK_AT], LOOSE);
        assert_eq!(loose[..MARK_AT], kept[..MARK_AT]);
        assert_eq!(loose[MARK_AT + 1..], kept[MARK_AT + 1..]);
        let (header, text) = read_copy(&data, &name);
        assert!(!header.bound);
        assert_eq!(header.file, Some(fs::canonicalize(&a).unwrap()));
        assert_eq!(header.baseline, Some(Fingerprint::of(b"A\r\n")));
        assert_eq!(text, b"typed\r\nmore");
        // Again: the same mark, written and flushed all the same, the
        // folder first each time.
        unsaved.loosen(&name).unwrap();
        assert_eq!(fs::read(&path).unwrap(), loose);
        let flushed = (Some(LOOSE), true);
        assert_eq!(flushes_tried(Flush::Marks), [flushed, flushed]);
        assert_eq!(flushes_tried(Flush::Folders), [(None, true), (None, true)]);

        unsaved.bind(&name).unwrap();
        assert_eq!(fs::read(&path).unwrap(), kept);
        unsaved.bind(&name).unwrap();
        assert_eq!(
            flushes_tried(Flush::Marks)[2..],
            [(Some(BOUND), true), (Some(BOUND), true)]
        );
        // Marking bound needs no flush of the folder.
        assert_eq!(flushes_tried(Flush::Folders).len(), 2);

        // A mark written but not flushed reads as written.
        fail_flushes(Flush::Marks, &[true], false);
        assert!(unsaved.loosen(&name).is_err());
        assert!(unsaved.reads_loose(&name));
        assert_eq!(fs::read(&path).unwrap(), loose);
        unsaved.bind(&name).unwrap();
        // And a folder that can't be flushed stops the mark being written.
        fail_flushes(Flush::Folders, &[true], false);
        assert!(unsaved.loosen(&name).is_err());
        assert_eq!(fs::read(&path).unwrap(), kept);
        assert_eq!(
            flushes_tried(Flush::Marks),
            [(Some(LOOSE), false), (Some(BOUND), true)]
        );

        // Any byte but the bound mark is loose.
        let mut odd = kept.clone();
        odd[MARK_AT] = 7;
        assert!(matches!(parse(&odd), Parsed::Copy(header, _) if !header.bound));

        // Not there; not a copy; another version's; cut short: untouched.
        // The folder is flushed all the same, and nothing else.
        fail_flushes(Flush::Marks, &[], false);
        fail_flushes(Flush::Folders, &[], false);
        unsaved.loosen("1-2-0-9.unsaved").unwrap();
        assert_eq!(copies(&data), [name.as_str()]);
        assert_eq!(flushes_tried(Flush::Folders), [(None, true)]);
        assert!(!unsaved.reads_loose("1-2-0-9.unsaved"));
        for (other, bytes) in [
            ("1-2-0-1.unsaved", b"something else entirely".to_vec()),
            ("1-2-0-2.unsaved", {
                let mut later = kept.clone();
                later[MAGIC.len()] = VERSION + 1;
                later
            }),
            ("1-2-0-3.unsaved", kept[..MARK_AT].to_vec()),
        ] {
            let path = data.join("unsaved").join(other);
            fs::write(&path, &bytes).unwrap();
            unsaved.loosen(other).unwrap();
            unsaved.bind(other).unwrap();
            assert_eq!(fs::read(&path).unwrap(), bytes, "{other}");
            assert!(!unsaved.reads_loose(other), "{other}");
        }
        assert!(flushes_tried(Flush::Marks).is_empty());
        // No folder: no copies to mark.
        Unsaved::at(None).loosen(&name).unwrap();
        Unsaved::at(Some(data.join("nowhere")))
            .loosen(&name)
            .unwrap();
    }

    /// The session can't be written (its folder is read-only, say), and the
    /// copy can't be written again either: a Save As of an earlier edit
    /// still marks the copy loose first, where it lies, so it stands, and
    /// the webview is told of both troubles. Stopped before another keep,
    /// the next start reads the old session, which still names the copy for
    /// the old file: the text comes back all the same as a Recovered tab,
    /// untitled, with unsaved changes, and the old file comes back from its
    /// file. Save writes nothing, and the old file is never written.
    #[test]
    fn with_no_record_writable_a_save_as_never_gives_the_copy_back_for_the_old_file() {
        let dir = TempDir::new("keep-no-record-writable");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        assert_eq!(
            keep_now(&state, id, 2, "acknowledged newer text\r\n"),
            Ok(true)
        );
        let name = copy_of(&state, id).unwrap();
        assert!(troubles(&state).is_empty());
        let session = fs::read(data.join("config/session.json")).unwrap();
        let blockers = block_session(&data);
        block_copy(&state, &data, id);

        saved_as(&state, id, &b, "older snapshot\n", 1);
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        // Told once of each: the session, and the copy.
        let told = troubles(&state);
        assert_eq!(told.len(), 2, "{told:?}");
        assert!(told[0].contains("which tabs are open"), "{told:?}");
        assert!(told[1].contains("couldn't be written again"), "{told:?}");
        assert!(told[1].contains("b.md"), "{told:?}");
        // The old session is still in its file, naming the copy for a.md;
        // the copy is as it was kept, but marked loose.
        assert_eq!(fs::read(data.join("config/session.json")).unwrap(), session);
        assert!(String::from_utf8_lossy(&session).contains(&name));
        assert_eq!(copy_of(&state, id), None);
        assert!(!marked_bound(&data, &name));
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&a).unwrap()),
                Some(Fingerprint::of(b"original A\n"))
            )
        );
        assert_eq!(read_copy(&data, &name).1, b"acknowledged newer text\r\n");
        // Stopped before another keep; the session's folder is writable
        // again by the next start.
        drop(state);
        unblock(&blockers);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(opened_paths(&restored), [a.display().to_string()]);
        assert_eq!(
            kept_back(&restored),
            [back(None, Some(&a), "acknowledged newer text\r\n")]
        );
        assert_eq!(restored.kept[0].file, None);
        all_unsaved(&state, &restored, "restart");
        save_refuses_untitled(&state, &restored, "restart");
        // A Save of the tab that came back from a.md writes what it holds.
        saved(
            &state,
            restored.opened[0].id().unwrap(),
            "original A\n",
            Some(0),
        );
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        // The kept text is still there, for the user to save where they
        // choose.
        assert_eq!(read_copy(&data, &name).1, b"acknowledged newer text\r\n");
    }

    /// The same with the session's folder made read-only, as it can be on
    /// Unix: the save stands, and the copy never comes back for the old file.
    #[cfg(unix)]
    #[test]
    fn with_the_config_folder_read_only_a_save_as_never_gives_the_copy_back_for_the_old_file() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        // The copy can't be written again because something is in the way
        // of it; or can be; or can't be because its folder is read-only
        // too, so that no record but the copy's own mark can be written.
        for mode in ["rewrite blocked", "rewrite works", "both folders read-only"] {
            let rewrite_fails = mode != "rewrite works";
            let dir = TempDir::new(&format!("keep-config-read-only-{}", mode.replace(' ', "-")));
            let data = dir.0.join("data");
            let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
            fs::write(&a, "original A\n").unwrap();
            let state = start(&data);
            restore_now(&state);
            let id = open(&state, &a);
            tabs(&state, &[id], id);
            keep_now(&state, id, 2, "acknowledged newer text\r\n").unwrap();
            let name = copy_of(&state, id).unwrap();
            let config = data.join("config");
            let folder = data.join("unsaved");
            fs::set_permissions(&config, fs::Permissions::from_mode(0o500)).unwrap();
            match mode {
                "rewrite blocked" => {
                    block_copy(&state, &data, id);
                }
                "both folders read-only" => {
                    fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
                }
                _ => {}
            }
            saved_as(&state, id, &b, "older snapshot\n", 1);
            assert!(!troubles(&state).is_empty());
            drop(state);
            fs::set_permissions(&config, fs::Permissions::from_mode(0o700)).unwrap();
            fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(marked_bound(&data, &name), !rewrite_fails, "{mode}");

            let state = start(&data);
            let restored = restore_now(&state);
            let context = mode.to_owned();
            // The old session: a.md's tab, from its file. The kept text
            // beside it, Recovered: kept for a.md if the copy couldn't be
            // written again, or for b.md, which the session doesn't have.
            assert_eq!(
                opened_paths(&restored),
                [a.display().to_string()],
                "{context}"
            );
            let kept_for = if rewrite_fails { &a } else { &b };
            assert_eq!(
                kept_back(&restored),
                [back(None, Some(kept_for), "acknowledged newer text\r\n")],
                "{context}"
            );
            all_unsaved(&state, &restored, &context);
            save_refuses_untitled(&state, &restored, &context);
            assert_eq!(fs::read(&a).unwrap(), b"original A\n", "{context}");
            assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n", "{context}");
        }
    }

    /// A copy that can't be marked loose (its file can't be written) stops
    /// the save before anything is written: Save As and Save alike refuse,
    /// saying so, and nothing has changed, in the files, the copy, the
    /// session or the document, which still has its file and its copy.
    /// Saving again is safe, and works once the copy can be marked.
    #[cfg(unix)]
    #[test]
    fn a_copy_that_cant_be_marked_stops_the_save_before_anything_is_written() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("keep-mark-fails");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        keep_now(&state, id, 2, "newer\n").unwrap();
        let name = copy_of(&state, id).unwrap();
        let copy = data.join("unsaved").join(&name);
        let before = fs::read(&copy).unwrap();
        let session = fs::read(data.join("config/session.json")).unwrap();
        fs::set_permissions(&copy, fs::Permissions::from_mode(0o400)).unwrap();

        for target in [Some(b.clone()), None] {
            for _again in 0..2 {
                let refused = write_document(
                    &NoTitle,
                    &state,
                    id,
                    target.clone(),
                    "older\n",
                    false,
                    Some(1),
                );
                let error = refused.unwrap_err();
                assert!(error.contains("nothing was written"), "{error}");
                assert!(error.contains("saving again is safe"), "{error}");
                assert!(!b.exists());
                assert_eq!(fs::read(&a).unwrap(), b"original A\n");
                assert_eq!(fs::read(&copy).unwrap(), before);
                assert_eq!(copy_of(&state, id), Some(name.clone()));
                assert_eq!(state.lock().unwrap().file_of(id).unwrap(), a);
                assert_eq!(fs::read(data.join("config/session.json")).unwrap(), session);
            }
        }
        // The refusal is the save's own error: nothing more to tell.
        assert!(troubles(&state).is_empty());
        // Nothing is kept over it meanwhile, and the copy stays.
        assert_eq!(keep_now(&state, id, 2, "newer\n"), Ok(false));

        // Stopped now: the copy is a.md's still, and comes back so.
        {
            let again = start(&data);
            // This run still holds its copies: another start leaves them.
            assert!(restore_beside(&again).kept.is_empty());
        }
        fs::set_permissions(&copy, fs::Permissions::from_mode(0o600)).unwrap();
        saved_as(&state, id, &b, "older\n", 1);
        assert_eq!(fs::read(&b).unwrap(), b"older\n");
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&b).unwrap()),
                Some(Fingerprint::of(b"older\n"))
            )
        );
        assert!(marked_bound(&data, &name));
        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(kept_back(&restored), [back(Some(&b), None, "newer\n")]);
    }

    /// What stops the app after a save whose mark wasn't flushed at first.
    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Stop {
        /// A power cut: the copy's mark is the one last flushed.
        PowerCut,
        /// A crash, or a kill: the copy's mark is the one last written.
        Crash,
    }

    /// A.md open with edit 2 kept, bound and flushed, and the flushes of
    /// marks from here on as `next` and `rest` say (`fail_flushes`).
    fn kept_then_flushes(
        data: &Path,
        a: &Path,
        next: &[bool],
        rest: bool,
    ) -> (Mutex<Documents>, u64, String) {
        fs::write(a, "original A\n").unwrap();
        let state = start(data);
        restore_now(&state);
        let id = open(&state, a);
        tabs(&state, &[id], id);
        assert_eq!(
            keep_now(&state, id, 2, "acknowledged newer text\r\n"),
            Ok(true)
        );
        let name = copy_of(&state, id).unwrap();
        assert!(troubles(&state).is_empty());
        fail_flushes(Flush::Marks, next, rest);
        fail_flushes(Flush::Folders, &[], false);
        (state, id, name)
    }

    /// A save of edit 1 of `id`, to `target` or its own file, that is
    /// refused because its copy couldn't be marked: its error.
    fn refused_unmarked(state: &Mutex<Documents>, id: u64, target: Option<&Path>) -> String {
        let target = target.map(Path::to_owned);
        let refused = write_document(
            &NoTitle,
            state,
            id,
            target,
            "older snapshot\n",
            false,
            Some(1),
        );
        let error = refused.unwrap_err();
        assert!(error.contains("nothing was written"), "{error}");
        assert!(error.contains("saving again is safe"), "{error}");
        error
    }

    /// The loose mark is written, and its flush fails: the save is refused,
    /// with nothing written. The mark reads as loose from then on, and isn't
    /// on disk. Saving again writes it and flushes it again, whatever it
    /// reads as, and writes the user's file only once that flush has worked:
    /// refused once or twice first, with the copy marked bound again in
    /// between or that failing too, Save As and Save, the session writable
    /// or not. With the save that works stopped once the user's file is
    /// written, before its copy is written again, by a power cut, which
    /// leaves the mark last flushed, or a crash, which leaves the mark last
    /// written, the next start gives the kept text back as a Recovered tab,
    /// with unsaved changes: never as the old file's, which no Save then
    /// writes over. The kept text is the copy's throughout.
    #[test]
    fn a_mark_whose_flush_failed_is_written_and_flushed_again_before_a_save_writes() {
        use std::cell::RefCell;
        use std::rc::Rc;
        type Tried = Vec<(Option<u8>, bool)>;
        for (save_as, refusals, bind_fails, blocked, stop) in [true, false]
            .into_iter()
            .flat_map(|save_as| [1, 2].map(|refusals| (save_as, refusals)))
            .flat_map(|(a, b)| [false, true].map(|bind_fails| (a, b, bind_fails)))
            .flat_map(|(a, b, c)| [false, true].map(|blocked| (a, b, c, blocked)))
            .flat_map(|(a, b, c, d)| [Stop::PowerCut, Stop::Crash].map(|stop| (a, b, c, d, stop)))
        {
            let context = format!(
                "Save As: {save_as}, refused {refusals} times, bind fails: {bind_fails}, session blocked: {blocked}, {stop:?}"
            );
            let dir = TempDir::new(&format!(
                "keep-mark-unflushed-{save_as}-{refusals}-{bind_fails}-{blocked}-{stop:?}"
            ));
            let data = dir.0.join("data");
            let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
            // Each refused save: the loose mark's flush fails. Then the
            // copy, if this state has it bound, is marked bound again, and
            // that flush works, or fails too, after which this state has it
            // loose, and doesn't try again.
            let mut next = vec![];
            let mut expected: Tried = vec![];
            for refusal in 0..refusals {
                next.push(true);
                expected.push((Some(LOOSE), false));
                if !bind_fails || refusal == 0 {
                    next.push(bind_fails);
                    expected.push((Some(BOUND), !bind_fails));
                }
            }
            let (state, id, name) = kept_then_flushes(&data, &a, &next, false);
            let copy = data.join("unsaved").join(&name);
            let kept = fs::read(&copy).unwrap();
            let blockers = if blocked {
                block_session(&data)
            } else {
                vec![]
            };
            let target = save_as.then_some(&*b);
            for refusal in 0..refusals {
                refused_unmarked(&state, id, target);
                // Nothing written; the kept text as it was, whatever its
                // mark; and nothing on disk says the copy is loose.
                assert!(!b.exists(), "{context}");
                assert_eq!(fs::read(&a).unwrap(), b"original A\n", "{context}");
                let now = fs::read(&copy).unwrap();
                assert_eq!(now[..MARK_AT], kept[..MARK_AT], "{context}");
                assert_eq!(now[MARK_AT + 1..], kept[MARK_AT + 1..], "{context}");
                assert_eq!(mark_on_disk(), BOUND, "{context}");
                // The copy reads as bound again, flushed or not, until a
                // save marks it with this state having it loose, which
                // doesn't mark it bound again. This state has it bound only
                // if that mark was flushed.
                let reads_bound = !bind_fails || refusal == 0;
                assert_eq!(marked_bound(&data, &name), reads_bound, "{context}");
                let named = copy_of(&state, id);
                assert_eq!(named, (!bind_fails).then(|| name.clone()), "{context}");
                // Told once that the copy couldn't be marked bound again.
                let told = troubles(&state);
                let of_copy = told
                    .iter()
                    .filter(|told| told.contains("couldn't be written again"));
                assert_eq!(
                    of_copy.count(),
                    usize::from(bind_fails && refusal == 0),
                    "{context}: {told:?}"
                );
            }
            assert_eq!(flushes_tried(Flush::Marks), expected, "{context}");

            // The save that works, stopped once the user's file is written.
            // Before that file was written, the loose mark was written and
            // flushed again.
            expected.push((Some(LOOSE), true));
            let at_writing = Rc::new(RefCell::new(None));
            let seen = at_writing.clone();
            let see = move |point: &str| {
                if point == "writing" {
                    *seen.borrow_mut() = Some((flushes_tried(Flush::Marks), mark_on_disk()));
                }
            };
            let ran = stopped_at_seeing(Some("written"), see, || {
                let target = target.map(Path::to_owned);
                let _ = write_document(
                    &NoTitle,
                    &state,
                    id,
                    target,
                    "older snapshot\n",
                    false,
                    Some(1),
                );
            });
            assert!(!ran, "{context}");
            assert_eq!(
                *at_writing.borrow(),
                Some((expected.clone(), LOOSE)),
                "{context}"
            );
            assert_eq!(flushes_tried(Flush::Marks), expected, "{context}");
            let written = if save_as { &b } else { &a };
            assert_eq!(fs::read(written).unwrap(), b"older snapshot\n", "{context}");
            drop(state);
            if stop == Stop::PowerCut {
                cut_power(&data, &name);
            }
            assert!(!marked_bound(&data, &name), "{context}");
            assert_eq!(
                read_copy(&data, &name).1,
                b"acknowledged newer text\r\n",
                "{context}"
            );
            fail_flushes(Flush::Marks, &[], false);
            unblock(&blockers);

            let state = start(&data);
            let restored = restore_now(&state);
            // The tab from its file, as the session last written has it;
            // the kept text beside it, Recovered.
            let from = if save_as && !blocked { &b } else { &a };
            assert_eq!(
                opened_paths(&restored),
                [from.display().to_string()],
                "{context}"
            );
            assert_eq!(
                kept_back(&restored),
                [back(None, Some(&a), "acknowledged newer text\r\n")],
                "{context}"
            );
            assert_eq!(restored.kept[0].file, None, "{context}");
            all_unsaved(&state, &restored, &context);
            save_refuses_untitled(&state, &restored, &context);
            // A Save As never led to a write of the old file.
            let a_now: &[u8] = if save_as {
                b"original A\n"
            } else {
                b"older snapshot\n"
            };
            assert_eq!(fs::read(&a).unwrap(), a_now, "{context}");
            assert_eq!(
                fs::read(&b).ok(),
                save_as.then(|| b"older snapshot\n".to_vec()),
                "{context}"
            );
        }
    }

    /// The loose mark's flush goes on failing: every save is refused, Save
    /// As and Save, and writes nothing, however often it is tried, and
    /// whatever the mark reads as meanwhile. The kept text stays as it was
    /// kept. After a power cut the copy is as it was last flushed, bound,
    /// and its file is as it was then too: the text comes back as that
    /// file's unsaved text if the session still names it, or as a Recovered
    /// tab. After a crash it reads as loose, and comes back as a Recovered
    /// tab. Once flushes work, a keep writes the copy whole, and a save
    /// works.
    #[test]
    fn a_mark_that_cant_be_flushed_stops_every_save_and_keeps_the_text() {
        for (save_as, blocked, stop) in [true, false]
            .into_iter()
            .flat_map(|save_as| [false, true].map(|blocked| (save_as, blocked)))
            .flat_map(|(a, b)| [Some(Stop::PowerCut), Some(Stop::Crash), None].map(|s| (a, b, s)))
        {
            let context = format!("Save As: {save_as}, session blocked: {blocked}, {stop:?}");
            let dir = TempDir::new(&format!(
                "keep-mark-never-flushed-{save_as}-{blocked}-{stop:?}"
            ));
            let data = dir.0.join("data");
            let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
            let (state, id, name) = kept_then_flushes(&data, &a, &[], true);
            let copy = data.join("unsaved").join(&name);
            let kept = fs::read(&copy).unwrap();
            let session = fs::read(data.join("config/session.json")).unwrap();
            let blockers = if blocked {
                block_session(&data)
            } else {
                vec![]
            };
            let target = save_as.then_some(&*b);
            for _ in 0..3 {
                refused_unmarked(&state, id, target);
                assert!(!b.exists(), "{context}");
                assert_eq!(fs::read(&a).unwrap(), b"original A\n", "{context}");
                assert_eq!(state.lock().unwrap().file_of(id).unwrap(), a, "{context}");
                assert_eq!(read_copy(&data, &name).1, b"acknowledged newer text\r\n");
                assert_eq!(mark_on_disk(), BOUND, "{context}");
            }
            // The first save's mark, and the mark bound again after it;
            // then, this state having the copy loose, each save's mark.
            let unflushed = |mark| (Some(mark), false);
            assert_eq!(
                flushes_tried(Flush::Marks),
                [LOOSE, BOUND, LOOSE, LOOSE].map(unflushed),
                "{context}"
            );
            assert!(!marked_bound(&data, &name), "{context}");
            assert_eq!(copy_of(&state, id), None, "{context}");
            // Told once of the copy, and of the session if it can't be
            // written, however many saves were refused.
            let told = troubles(&state);
            assert_eq!(told.len(), 1 + usize::from(blocked), "{context}: {told:?}");
            assert!(told[0].contains("couldn't be written again"), "{told:?}");
            let session_now = fs::read(data.join("config/session.json")).unwrap();
            assert_eq!(session_now == session, blocked, "{context}");

            let Some(stop) = stop else {
                // Flushes work again: the text is kept again, whole, and
                // bound, and a save works.
                fail_flushes(Flush::Marks, &[], false);
                assert_eq!(
                    keep_now(&state, id, 2, "acknowledged newer text\r\n"),
                    Ok(true),
                    "{context}"
                );
                assert!(marked_bound(&data, &name), "{context}");
                assert_eq!(copy_of(&state, id), Some(name.clone()), "{context}");
                let target = target.map(Path::to_owned);
                let saved = write_document(
                    &NoTitle,
                    &state,
                    id,
                    target,
                    "older snapshot\n",
                    false,
                    Some(1),
                );
                assert!(matches!(saved, Ok(Ok(_))), "{context}");
                let written = if save_as { &b } else { &a };
                assert_eq!(fs::read(written).unwrap(), b"older snapshot\n", "{context}");
                assert_eq!(
                    bound(&data, &name),
                    (
                        Some(fs::canonicalize(written).unwrap()),
                        Some(Fingerprint::of(b"older snapshot\n"))
                    ),
                    "{context}"
                );
                assert_eq!(read_copy(&data, &name).1, b"acknowledged newer text\r\n");
                unblock(&blockers);
                continue;
            };
            drop(state);
            if stop == Stop::PowerCut {
                cut_power(&data, &name);
                assert_eq!(fs::read(&copy).unwrap(), kept, "{context}");
            }
            fail_flushes(Flush::Marks, &[], false);
            unblock(&blockers);

            let state = start(&data);
            let restored = restore_now(&state);
            // Only a copy that is bound, and that the session names for
            // a.md still, comes back as a.md's: after a power cut, with the
            // session as it was before the saves. Nothing was saved, so
            // that is what a.md's tab was.
            let own = stop == Stop::PowerCut && blocked;
            let (kept_tabs, opened) = if own {
                (
                    vec![back(Some(&a), None, "acknowledged newer text\r\n")],
                    vec![],
                )
            } else {
                (
                    vec![back(None, Some(&a), "acknowledged newer text\r\n")],
                    vec![a.display().to_string()],
                )
            };
            assert_eq!(kept_back(&restored), kept_tabs, "{context}");
            assert_eq!(opened_paths(&restored), opened, "{context}");
            let state_of_file = own.then_some(FileState::Unchanged);
            assert_eq!(restored.kept[0].file, state_of_file, "{context}");
            all_unsaved(&state, &restored, &context);
            save_refuses_untitled(&state, &restored, &context);
            assert!(!b.exists(), "{context}");
            assert_eq!(fs::read(&a).unwrap(), b"original A\n", "{context}");
        }
    }

    /// A save marks the copy loose and flushes it whatever this state
    /// remembers of the copy, and whatever the copy reads as: a copy this
    /// state has loose already, since it couldn't be written again after a
    /// save; and a Recovered tab's, which came back loose, perhaps from a
    /// mark an earlier run wrote and never flushed.
    #[test]
    fn a_copy_that_is_loose_already_is_marked_and_flushed_again_by_each_save() {
        let dir = TempDir::new("keep-loose-marked-again");
        let data = dir.0.join("data");
        let [a, b, c, d] = ["a.md", "b.md", "c.md", "d.md"].map(|name| dir.0.join(name));
        let (state, id, name) = kept_then_flushes(&data, &a, &[], false);
        let blocker = block_copy(&state, &data, id);
        saved_as(&state, id, &b, "older snapshot\n", 1);
        assert_eq!(copy_of(&state, id), None);
        assert!(!marked_bound(&data, &name));
        let flushed = (Some(LOOSE), true);
        assert_eq!(flushes_tried(Flush::Marks), [flushed]);
        saved_as(&state, id, &c, "older snapshot\n", 1);
        assert_eq!(flushes_tried(Flush::Marks), [flushed, flushed]);
        assert_eq!(flushes_tried(Flush::Folders), [(None, true), (None, true)]);
        // Its flush failing refuses that save too.
        fail_flushes(Flush::Marks, &[true], false);
        refused_unmarked(&state, id, Some(&d));
        assert!(!d.exists());
        assert_eq!(flushes_tried(Flush::Marks), [(Some(LOOSE), false)]);
        drop(state);
        fs::remove_dir(blocker).unwrap();

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [back(None, Some(&a), "acknowledged newer text\r\n")]
        );
        let recovered = restored.kept[0].id;
        fail_flushes(Flush::Marks, &[true], false);
        fail_flushes(Flush::Folders, &[], false);
        refused_unmarked(&state, recovered, Some(&d));
        assert!(!d.exists());
        let seen = move |point: &str| {
            if point == "writing" {
                assert_eq!(
                    flushes_tried(Flush::Marks),
                    [(Some(LOOSE), false), (Some(LOOSE), true)]
                );
            }
        };
        assert!(stopped_at_seeing(None, seen, || {
            saved_as(&state, recovered, &d, "acknowledged newer text\r\n", 0);
        }));
        assert_eq!(fs::read(&d).unwrap(), b"acknowledged newer text\r\n");
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        // Its text is in a file now: the copy has gone.
        assert!(copies(&data).is_empty());
    }

    /// The copies' folder can't be flushed. A keep whose copy is at its
    /// name fails all the same, saying a power cut could lose it: the copy
    /// is the document's, an older keep never replaces it, and a keep of
    /// the same edit is wanted again until one is flushed. A save is
    /// refused, with nothing written, before the copy's mark is touched,
    /// and with no copy at the document's name too, since one removed since
    /// the folder was last flushed could be back, bound, after a power cut.
    /// A copy written again after a save, whose folder can't be flushed
    /// then, is the document's, and the webview is told.
    #[test]
    fn a_folder_that_cant_be_flushed_fails_the_keep_and_stops_the_save() {
        let dir = TempDir::new("keep-folder-unflushed");
        let data = dir.0.join("data");
        let [a, b, c, d] = ["a.md", "b.md", "c.md", "d.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);

        // A keep: its first, so the folder is flushed once.
        fail_flushes(Flush::Folders, &[true, true], false);
        fail_flushes(Flush::Marks, &[], false);
        for _ in 0..2 {
            let error = keep_now(&state, id, 2, "edit 2\r\n").unwrap_err();
            assert!(error.contains("couldn't be flushed"), "{error}");
            assert!(error.contains("a power cut could still lose it"), "{error}");
        }
        let name = copy_of(&state, id).unwrap();
        assert_eq!(copies(&data), [name.as_str()]);
        assert_eq!(read_copy(&data, &name).1, b"edit 2\r\n");
        assert!(marked_bound(&data, &name));
        assert!(
            String::from_utf8_lossy(&fs::read(data.join("config/session.json")).unwrap())
                .contains(&name)
        );
        // An older keep never replaces it.
        assert_eq!(keep_now(&state, id, 1, "edit 1\r\n"), Ok(false));
        assert_eq!(read_copy(&data, &name).1, b"edit 2\r\n");
        // Flushed: kept, and not wanted again.
        assert_eq!(keep_now(&state, id, 2, "edit 2\r\n"), Ok(true));
        assert_eq!(keep_now(&state, id, 2, "edit 2\r\n"), Ok(false));
        assert_eq!(
            flushes_tried(Flush::Folders),
            [(None, false), (None, false), (None, true)]
        );
        assert!(troubles(&state).is_empty());

        // A save: refused before the copy's mark is written.
        let copy = data.join("unsaved").join(&name);
        let kept = fs::read(&copy).unwrap();
        fail_flushes(Flush::Folders, &[true, true], false);
        refused_unmarked(&state, id, Some(&b));
        refused_unmarked(&state, id, None);
        assert!(!b.exists());
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&copy).unwrap(), kept);
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        assert!(flushes_tried(Flush::Marks).is_empty());
        assert!(troubles(&state).is_empty());

        // With no copy at the name, after Don't Save as the window closed
        // and the window staying open: the folder is flushed before the
        // save writes, or the save is refused.
        report_modified(&NoTitle, &state, id, false, Some(2)).unwrap();
        assert!(copies(&data).is_empty());
        fail_flushes(Flush::Folders, &[true], false);
        refused_unmarked(&state, id, Some(&b));
        assert!(!b.exists());
        let seen = move |point: &str| {
            if point == "writing" {
                assert_eq!(flushes_tried(Flush::Folders), [(None, false), (None, true)]);
            }
        };
        assert!(stopped_at_seeing(None, seen, || {
            saved_as(&state, id, &b, "older snapshot\n", 2);
        }));
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
        // And once more after the save: its copy, long gone, is removed
        // again, which flushes the folder.
        assert_eq!(
            flushes_tried(Flush::Folders),
            [(None, false), (None, true), (None, true)]
        );
        assert!(flushes_tried(Flush::Marks).is_empty());

        // A copy that stays through a save, written again, its folder not
        // flushed then: the first flush is the save's own, before it marks
        // the copy.
        assert_eq!(keep_now(&state, id, 4, "edit 4\r\n"), Ok(true));
        fail_flushes(Flush::Folders, &[false, true], false);
        saved_as(&state, id, &c, "edit 3\n", 3);
        assert_eq!(fs::read(&c).unwrap(), b"edit 3\n");
        assert_eq!(flushes_tried(Flush::Folders), [(None, true), (None, false)]);
        assert_eq!(
            bound(&data, &name),
            (
                Some(fs::canonicalize(&c).unwrap()),
                Some(Fingerprint::of(b"edit 3\n"))
            )
        );
        assert!(marked_bound(&data, &name));
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("couldn't be flushed"), "{told:?}");
        assert!(told[0].contains("c.md"), "{told:?}");
        // Wanted again, for the edit it holds, until it is flushed; and
        // then no more is told.
        assert_eq!(keep_now(&state, id, 3, "edit 3\n"), Ok(false));
        assert_eq!(keep_now(&state, id, 4, "edit 4\r\n"), Ok(true));
        assert_eq!(keep_now(&state, id, 4, "edit 4\r\n"), Ok(false));
        assert!(troubles(&state).is_empty());
        assert!(!d.exists());

        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(kept_back(&restored), [back(Some(&c), None, "edit 4\r\n")]);
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
    }

    /// A copy written under its new name, whose flush fails, never gets
    /// its own name: the keep fails, the copy before it is still there, as
    /// it was, and nothing is left at the new name. The next keep writes
    /// the whole copy again and flushes it again. The same for a copy
    /// written again after a save: it stays as it was kept, loose, the
    /// webview is told, and the next start gives its text back as a
    /// Recovered tab.
    #[test]
    fn a_copy_whose_flush_failed_is_written_whole_again() {
        let dir = TempDir::new("keep-copy-unflushed");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        let (state, id, name) = kept_then_flushes(&data, &a, &[], false);
        let folder = data.join("unsaved");
        let kept = fs::read(folder.join(&name)).unwrap();
        let owner = name.rsplit_once('-').unwrap().0;
        let all = [name.clone(), format!("{owner}.owner")];

        fail_flushes(Flush::Copies, &[true, true], false);
        fail_flushes(Flush::Parents, &[], false);
        for _ in 0..2 {
            let error = keep_now(&state, id, 3, "edit 3\r\n").unwrap_err();
            assert!(error.contains("couldn't be kept"), "{error}");
            assert_eq!(fs::read(folder.join(&name)).unwrap(), kept);
            assert_eq!(listing(&folder), all);
        }
        assert_eq!(keep_now(&state, id, 3, "edit 3\r\n"), Ok(true));
        assert_eq!(read_copy(&data, &name).1, b"edit 3\r\n");
        assert_eq!(
            flushes_tried(Flush::Copies),
            [(None, false), (None, false), (None, true)]
        );
        // Only a copy that got its name has the folders flushed after it.
        assert_eq!(flushes_tried(Flush::Folders), [(None, true)]);
        assert_eq!(flushes_tried(Flush::Parents), [(None, true)]);
        assert!(troubles(&state).is_empty());

        // Written again after a Save As of an older edit.
        let kept = fs::read(folder.join(&name)).unwrap();
        fail_flushes(Flush::Copies, &[true], false);
        saved_as(&state, id, &b, "older snapshot\n", 1);
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("couldn't be written again"), "{told:?}");
        assert_eq!(copy_of(&state, id), None);
        assert!(!marked_bound(&data, &name));
        let now = fs::read(folder.join(&name)).unwrap();
        assert_eq!(now[..MARK_AT], kept[..MARK_AT]);
        assert_eq!(now[MARK_AT + 1..], kept[MARK_AT + 1..]);
        assert_eq!(listing(&folder), all);
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(opened_paths(&restored), [b.display().to_string()]);
        assert_eq!(kept_back(&restored), [back(None, Some(&a), "edit 3\r\n")]);
        all_unsaved(&state, &restored, "restart");
        save_refuses_untitled(&state, &restored, "restart");
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"older snapshot\n");
    }

    /// A keep flushes the folder the copies' folder is in too, each time,
    /// since the first keep may have made the copies' folder: its own name
    /// is no more on disk than the copies' names until then. If that flush
    /// fails, the keep fails as it does when the copies' folder can't be
    /// flushed: the copy is the document's, and a keep of the same edit is
    /// wanted again, which writes the copy and flushes both again.
    #[test]
    fn a_keep_flushes_the_folder_its_folder_is_in_every_time() {
        let dir = TempDir::new("keep-parent-unflushed");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        fail_flushes(Flush::Folders, &[], false);
        fail_flushes(Flush::Parents, &[true], false);
        assert!(!data.join("unsaved").exists());

        let error = keep_now(&state, id, 2, "edit 2\r\n").unwrap_err();
        assert!(error.contains("couldn't be flushed"), "{error}");
        let name = copy_of(&state, id).unwrap();
        assert_eq!(read_copy(&data, &name).1, b"edit 2\r\n");
        assert_eq!(keep_now(&state, id, 1, "edit 1\r\n"), Ok(false));
        assert_eq!(keep_now(&state, id, 2, "edit 2\r\n"), Ok(true));
        assert_eq!(keep_now(&state, id, 2, "edit 2\r\n"), Ok(false));
        assert_eq!(keep_now(&state, id, 3, "edit 3\r\n"), Ok(true));
        // The copies' folder first, each time; then the one it is in.
        let flushed = (None, true);
        assert_eq!(flushes_tried(Flush::Folders), [flushed; 3]);
        assert_eq!(
            flushes_tried(Flush::Parents),
            [(None, false), flushed, flushed]
        );
        assert_eq!(read_copy(&data, &name).1, b"edit 3\r\n");
        assert!(troubles(&state).is_empty());
    }

    /// A copy counts as gone only once the folder has been flushed after
    /// its removal. Removed after an undo back to the saved text, with the
    /// folder's flush failing: the webview is told, once, that a power cut
    /// may bring it back; the session stops naming it; and its removal is
    /// tried again, flush and all, at the document's next undo, save or
    /// close, until one works. The same at a close, which is told each
    /// time. If a power cut then does bring such a copy back, as it was,
    /// it comes back as its file's unsaved text only where the session
    /// still names it, with what its file held then as what Save checks;
    /// never for another file.
    #[test]
    fn a_copy_isnt_gone_until_its_folder_is_flushed() {
        let dir = TempDir::new("keep-removal-unflushed");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        fs::write(&b, "original B\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &b].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        assert_eq!(keep_now(&state, first, 1, "A typed\r\n"), Ok(true));
        assert_eq!(keep_now(&state, second, 1, "B typed\r\n"), Ok(true));
        let [name, other] = [first, second].map(|id| copy_of(&state, id).unwrap());
        let folder = data.join("unsaved");
        let [kept, kept_other] = [&name, &other].map(|name| fs::read(folder.join(name)).unwrap());
        let session = data.join("config/session.json");
        let named = |name: &str| fs::read_to_string(&session).unwrap().contains(name);
        assert!(named(&name) && named(&other));

        // Don't Save as the window closes: removed, the folder not flushed.
        fail_flushes(Flush::Folders, &[true, true, true], false);
        fail_flushes(Flush::Marks, &[], false);
        report_modified(&NoTitle, &state, first, false, Some(2)).unwrap();
        assert_eq!(copies(&data), [other.as_str()]);
        assert_eq!(copy_of(&state, first), None);
        assert!(!named(&name));
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("a.md"), "{told:?}");
        assert!(
            told[0].contains("was removed, but its folder couldn't be flushed"),
            "{told:?}"
        );
        assert!(told[0].contains("after a power cut"), "{told:?}");
        // Tried again, and not told again, while it fails.
        report_modified(&NoTitle, &state, first, true, None).unwrap();
        report_modified(&NoTitle, &state, first, false, Some(3)).unwrap();
        assert!(troubles(&state).is_empty());
        // A save tries again too, but first flushes the folder itself, or
        // writes nothing.
        refused_unmarked(&state, first, Some(&c));
        assert!(!c.exists());
        assert_eq!(flushes_tried(Flush::Folders), [(None, false); 3]);
        // Flushed: gone for good, and trouble after that is told again.
        report_modified(&NoTitle, &state, first, false, Some(4)).unwrap();
        assert_eq!(flushes_tried(Flush::Folders).last(), Some(&(None, true)));
        assert!(troubles(&state).is_empty());
        fail_flushes(Flush::Folders, &[true], false);
        report_modified(&NoTitle, &state, first, false, Some(5)).unwrap();
        assert_eq!(troubles(&state).len(), 1);
        report_modified(&NoTitle, &state, first, false, Some(6)).unwrap();
        assert!(flushes_tried(Flush::Marks).is_empty());

        // Closed after Don't Save, the folder not flushed: told.
        fail_flushes(Flush::Folders, &[true], false);
        forget_document(&NoTitle, &state, second, CloseAs::Discard).unwrap();
        assert!(copies(&data).is_empty());
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("b.md"), "{told:?}");
        assert!(told[0].contains("as its tab closed"), "{told:?}");
        assert!(
            told[0].contains("was removed, but its folder couldn't be flushed"),
            "{told:?}"
        );
        assert_eq!(flushes_tried(Flush::Folders), [(None, false)]);
        drop(state);

        // A power cut brings both back, as they were. The session names
        // neither, so each is a Recovered tab.
        fs::write(folder.join(&name), &kept).unwrap();
        fs::write(folder.join(&other), &kept_other).unwrap();
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(opened_paths(&restored), [a.display().to_string()]);
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&a), "A typed\r\n"),
                back(None, Some(&b), "B typed\r\n"),
            ]
        );
        all_unsaved(&state, &restored, "power cut");
        save_refuses_untitled(&state, &restored, "power cut");
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        assert_eq!(fs::read(&b).unwrap(), b"original B\n");
    }

    /// The session counts as written only once its folder has been flushed
    /// (here it can't be opened to flush, though files can be made in it).
    /// The file then reads as the new session, which a power cut could
    /// undo: the webview is told, once, and the next change writes the
    /// session again, even back to the one last known to be written, which
    /// the file no longer reads as. Once the folder can be flushed, the
    /// next change writes it, and trouble after that is told again.
    #[cfg(unix)]
    #[test]
    fn a_session_whose_folder_cant_be_flushed_isnt_counted_as_written() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("keep-session-unflushed");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, name).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &b].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        let config = data.join("config");
        let file = config.join("session.json");
        let known = fs::read(&file).unwrap();
        let mode = |mode| fs::set_permissions(&config, fs::Permissions::from_mode(mode)).unwrap();
        // Writable and searchable, not readable: nothing to flush it by.
        mode(0o300);
        tabs(&state, &[second, first], first);
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("session.json"), "{told:?}");
        assert!(
            told[0].contains("it was written, but its folder couldn't be flushed"),
            "{told:?}"
        );
        // Back to the session last known to be written: written all the
        // same, since the file doesn't read as that one.
        mode(0o700);
        let unflushed = fs::read(&file).unwrap();
        assert_ne!(unflushed, known);
        mode(0o300);
        tabs(&state, &[first, second], first);
        assert!(troubles(&state).is_empty());
        mode(0o700);
        assert_eq!(fs::read(&file).unwrap(), known);
        // The same session again, the folder flushable now: written, since
        // the last write of it didn't count. Then no more.
        let before = fs::metadata(&file).unwrap();
        tabs(&state, &[first, second], first);
        let after = fs::metadata(&file).unwrap();
        assert_ne!(
            std::os::unix::fs::MetadataExt::ino(&before),
            std::os::unix::fs::MetadataExt::ino(&after)
        );
        tabs(&state, &[first, second], first);
        assert_eq!(
            std::os::unix::fs::MetadataExt::ino(&fs::metadata(&file).unwrap()),
            std::os::unix::fs::MetadataExt::ino(&after)
        );
        assert_eq!(fs::read(&file).unwrap(), known);
        assert!(troubles(&state).is_empty());
        // Trouble again is told again.
        mode(0o300);
        tabs(&state, &[second, first], second);
        mode(0o700);
        assert_eq!(troubles(&state).len(), 1);
        tabs(&state, &[second, first], first);
        assert!(troubles(&state).is_empty());
    }

    /// A save that writes nothing (refused, since the file changed outside
    /// the app, or failed) marks a copy that was bound bound again: it is
    /// its file's still. But never a copy that was loose before that save: a
    /// Recovered tab's copy, left loose by a save a crash stopped, stays
    /// loose through a Save As that fails, so it never comes back for the
    /// file an old session names it for.
    #[test]
    fn only_a_copy_that_was_bound_is_bound_again_when_a_save_writes_nothing() {
        let dir = TempDir::new("keep-bound-again");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "original A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        keep_now(&state, id, 2, "newer\n").unwrap();
        let name = copy_of(&state, id).unwrap();
        // Refused: a.md changed outside.
        fs::write(&a, "changed outside\n").unwrap();
        assert_eq!(save(&state, id, "older\n", Some(1)), Conflict::Changed);
        assert!(marked_bound(&data, &name));
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        // Failed: a Save As into a folder that isn't there.
        let nowhere = dir.0.join("no such folder").join("c.md");
        let failed = write_document(
            &NoTitle,
            &state,
            id,
            Some(nowhere.clone()),
            "older\n",
            false,
            Some(1),
        );
        assert!(failed.is_err());
        assert!(marked_bound(&data, &name));
        assert_eq!(copy_of(&state, id), Some(name.clone()));
        assert!(troubles(&state).is_empty());
        fs::write(&a, "original A\n").unwrap();

        // The session can't be written from now on. A Save As stopped once
        // b.md is written: the copy is loose, and the session names it for
        // a.md still.
        let blockers = block_session(&data);
        assert!(!stopped_at(Some("written"), || saved_as(
            &state, id, &b, "older\n", 1
        )));
        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(kept_back(&restored), [back(None, Some(&a), "newer\n")]);
        let recovered = restored.kept[0].id;
        // A Save As of the Recovered tab that fails: its copy stays loose.
        let failed = write_document(
            &NoTitle,
            &state,
            recovered,
            Some(nowhere),
            "newer\n",
            false,
            Some(0),
        );
        assert!(failed.is_err());
        assert!(!marked_bound(&data, &name));
        drop(state);
        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(kept_back(&restored), [back(None, Some(&a), "newer\n")]);
        assert_eq!(opened_paths(&restored), [a.display().to_string()]);
        all_unsaved(&state, &restored, "after a failed Save As");
        save_refuses_untitled(&state, &restored, "after a failed Save As");
        assert_eq!(fs::read(&a).unwrap(), b"original A\n");
        unblock(&blockers);
    }

    /// A copy that should go, its text saved or dropped, but can't be
    /// removed (the folder is read-only): after Don't Save as the window
    /// closes, and after a close. It is marked loose instead, the webview is
    /// told, once for a document however often removal is tried, and the
    /// next start brings the text back as a Recovered tab, never as its
    /// file's. Once it can be removed, the next removal asked for removes
    /// it.
    #[cfg(unix)]
    #[test]
    fn a_copy_that_cant_be_removed_is_marked_loose_and_told_of_once() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("keep-remove-fails");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &b].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        keep_now(&state, first, 1, "A typed\n").unwrap();
        keep_now(&state, second, 1, "B typed\n").unwrap();
        let names = [first, second].map(|id| copy_of(&state, id).unwrap());
        let folder = data.join("unsaved");
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        // Don't Save as the window closes, twice; and closed after Don't
        // Save.
        report_modified(&NoTitle, &state, first, false, Some(2)).unwrap();
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("couldn't be removed"), "{told:?}");
        assert!(told[0].contains("Recovered"), "{told:?}");
        report_modified(&NoTitle, &state, first, true, None).unwrap();
        report_modified(&NoTitle, &state, first, false, Some(4)).unwrap();
        assert!(troubles(&state).is_empty());
        forget_document(&NoTitle, &state, second, CloseAs::Discard).unwrap();
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("as its tab closed"), "{told:?}");
        assert_eq!(copy_of(&state, first), None);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(copies(&data).len(), 2);
        assert!(names.iter().all(|name| !marked_bound(&data, name)));
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(opened_paths(&restored), [a.display().to_string()]);
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&a), "A typed\n"),
                back(None, Some(&b), "B typed\n"),
            ]
        );
        all_unsaved(&state, &restored, "restart");
        save_refuses_untitled(&state, &restored, "restart");
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
        assert_eq!(fs::read(&b).unwrap(), b"B\n");
        drop(state);

        // While its document is open, removal is tried again.
        let dir = TempDir::new("keep-remove-fails-then-works");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        tabs(&state, &[id], id);
        keep_now(&state, id, 1, "A typed\n").unwrap();
        let folder = data.join("unsaved");
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        report_modified(&NoTitle, &state, id, false, Some(2)).unwrap();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(copies(&data).len(), 1);
        report_modified(&NoTitle, &state, id, false, Some(2)).unwrap();
        assert!(copies(&data).is_empty());
    }

    /// The webview is told once that the session can't be written, however
    /// many changes fail to write it, and again only after a write of it has
    /// worked. Each change is tried, and the first that can be written
    /// writes the session whole.
    #[test]
    fn a_session_that_cant_be_written_is_told_of_once_and_written_when_it_can_be() {
        let dir = TempDir::new("keep-session-trouble");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, name).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &b].map(|path| open(&state, path));
        tabs(&state, &[first, second], first);
        let file = data.join("config/session.json");
        let session = fs::read(&file).unwrap();
        let blockers = block_session(&data);
        tabs(&state, &[second, first], first);
        tabs(&state, &[second, first], second);
        keep_now(&state, first, 1, "typed").unwrap();
        let told = troubles(&state);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].contains("session.json"), "{told:?}");
        assert_eq!(fs::read(&file).unwrap(), session);
        unblock(&blockers);
        // The next change writes all of it: order, active tab and copy.
        tabs(&state, &[second, first], first);
        assert!(troubles(&state).is_empty());
        let written = fs::read_to_string(&file).unwrap();
        assert!(
            written.contains(&copy_of(&state, first).unwrap()),
            "{written}"
        );
        assert!(written.find("b.md").unwrap() < written.find("a.md").unwrap());
        // Trouble again is told again.
        let blockers = block_session(&data);
        tabs(&state, &[first, second], first);
        tabs(&state, &[first, second], second);
        assert_eq!(troubles(&state).len(), 1);
        unblock(&blockers);
    }

    /// Kept text that comes back without its file is a Recovered document:
    /// that is its name in the window's title, with the unsaved marker, and
    /// Save As starts at the file it was kept for, which the dialog asks
    /// before replacing. Once it is saved somewhere, it is that file's.
    /// Kept text that was untitled comes back untitled.
    #[test]
    fn kept_text_without_its_file_comes_back_as_recovered() {
        let dir = TempDir::new("keep-recovered");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        let untitled = new_document(&state).unwrap();
        keep_now(&state, id, 1, "A typed\n").unwrap();
        keep_now(&state, untitled, 1, "untitled typed\n").unwrap();
        tabs(&state, &[id, untitled], id);
        // A Save As of a.md's tab, stopped once its copy is marked loose,
        // before b.md is written.
        assert!(!stopped_at(Some("writing"), || saved_as(
            &state,
            id,
            &b,
            "A typed\n",
            1
        )));
        drop(state);
        // The session lost too: nothing vouches for a.md's copy.
        fs::remove_file(data.join("config/session.json")).unwrap();
        assert!(!b.exists());

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&a), "A typed\n"),
                back(None, None, "untitled typed\n"),
            ]
        );
        let [recovered, untitled] = [restored.kept[0].id, restored.kept[1].id];
        tabs(&state, &[recovered, untitled], recovered);
        {
            let documents = state.lock().unwrap();
            assert_eq!(documents.title(), "• Recovered — AnotherMD");
            assert_eq!(documents.modified(), ["Recovered", "Untitled"]);
            assert_eq!(
                documents.save_as_defaults(recovered).unwrap(),
                ("a.md".to_owned(), Some(dir.0.clone()))
            );
            assert_eq!(
                documents.save_as_defaults(untitled).unwrap(),
                ("Untitled.md".to_owned(), None)
            );
        }
        tabs(&state, &[recovered, untitled], untitled);
        assert_eq!(state.lock().unwrap().title(), "• Untitled — AnotherMD");
        saved_as(&state, recovered, &b, "A typed\n", 0);
        tabs(&state, &[recovered, untitled], recovered);
        {
            let documents = state.lock().unwrap();
            assert_eq!(documents.title(), "• b.md — AnotherMD");
            assert_eq!(
                documents.save_as_defaults(recovered).unwrap(),
                ("b.md".to_owned(), Some(dir.0.clone()))
            );
        }
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
        assert_eq!(fs::read(&b).unwrap(), b"A typed\n");
    }

    /// Run `f`, stopping it, as a crash would, when a save or a close
    /// reaches `stop` (document.rs, `reached`): the disk is left as it was
    /// at that point. Returns whether it ran to the end.
    fn stopped_at(stop: Option<&'static str>, f: impl FnOnce()) -> bool {
        stopped_at_seeing(stop, |_| {}, f)
    }

    /// `stopped_at`, with `see` called first at each point reached.
    fn stopped_at_seeing(
        stop: Option<&'static str>,
        mut see: impl FnMut(&str) + 'static,
        f: impl FnOnce(),
    ) -> bool {
        use crate::document::REACHED;
        REACHED.with(|reached| {
            *reached.borrow_mut() = Some(Box::new(move |point: &str| {
                see(point);
                if Some(point) == stop {
                    panic!("stopped at {point}");
                }
            }));
        });
        let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).is_ok();
        REACHED.with(|reached| *reached.borrow_mut() = None);
        ran
    }

    /// A save, or a close, stopped at each point it reaches, as a crash
    /// would stop it, with the document's copy holding a later edit than the
    /// save writes, or the same one; with the session writable, and with a
    /// session that can't be written from before the save on, so that the
    /// next start reads the one written before it. At every point the next
    /// start gives the kept text back, with unsaved changes, and as a file's
    /// only when that file and its check are the document's as it was when
    /// it stopped: before a save has marked the copy, or once it has written
    /// the copy again. In between, the copy is loose, and comes back as
    /// Recovered, untitled, saying which file it was kept for. No file is
    /// written by the start, Save writes no file from an untitled copy, and
    /// a Save As never leads to a write of the file the document had before.
    #[test]
    fn a_save_or_close_stopped_at_any_point_never_gives_a_copy_back_for_the_wrong_file() {
        #[derive(Clone, Copy, Debug, PartialEq)]
        enum Case {
            /// a.md, edit 2 kept, Save As of edit 1 to b.md.
            SaveAs,
            /// a.md, edit 2 kept, Save of edit 1.
            Save,
            /// a.md, edit 2 kept, Save of edit 2.
            SaveKept,
            /// Untitled, edit 2 kept, Save As of edit 1 to b.md.
            Untitled,
            /// a.md, edit 2 kept, closed after Don't Save.
            Close,
        }
        let saving = [
            None,
            Some("marking"),
            Some("writing"),
            Some("written"),
            Some("cleaned"),
            Some("rebinding"),
            Some("rebound"),
        ];
        let closing = [None, Some("removing"), Some("removed")];
        let cases = [
            Case::SaveAs,
            Case::Save,
            Case::SaveKept,
            Case::Untitled,
            Case::Close,
        ];
        for (case, blocked) in cases
            .into_iter()
            .flat_map(|case| [(case, false), (case, true)])
        {
            let points = if case == Case::Close {
                &closing[..]
            } else {
                &saving[..]
            };
            for &stop in points {
                let context = format!("{case:?}, stopped at {stop:?}, session blocked: {blocked}");
                let dir = TempDir::new(&format!(
                    "keep-stopped-{case:?}-{}-{blocked}",
                    stop.unwrap_or("none")
                ));
                let data = dir.0.join("data");
                let [a, b] = ["a.md", "b.md"].map(|name| dir.0.join(name));
                fs::write(&a, "original A\n").unwrap();
                let state = start(&data);
                restore_now(&state);
                let id = match case {
                    Case::Untitled => new_document(&state).unwrap(),
                    _ => open(&state, &a),
                };
                tabs(&state, &[id], id);
                assert_eq!(keep_now(&state, id, 2, "newer\n"), Ok(true));
                let blockers = if blocked {
                    block_session(&data)
                } else {
                    vec![]
                };
                // Whenever the user's file is about to be written, the
                // copy's loose mark has just been written and flushed, the
                // folder before it.
                fail_flushes(Flush::Marks, &[], false);
                fail_flushes(Flush::Folders, &[], false);
                let marked = context.clone();
                let see = move |point: &str| {
                    if point == "writing" {
                        assert_eq!(
                            flushes_tried(Flush::Marks),
                            [(Some(LOOSE), true)],
                            "{marked}"
                        );
                        assert_eq!(flushes_tried(Flush::Folders), [(None, true)], "{marked}");
                    }
                };
                let ran = stopped_at_seeing(stop, see, || match case {
                    Case::SaveAs | Case::Untitled => saved_as(&state, id, &b, "older\n", 1),
                    Case::Save => saved(&state, id, "older\n", Some(1)),
                    Case::SaveKept => saved(&state, id, "newer\n", Some(2)),
                    Case::Close => {
                        forget_document(&NoTitle, &state, id, CloseAs::Discard).unwrap();
                    }
                });
                drop(state);
                unblock(&blockers);

                let state = start(&data);
                let restored = restore_now(&state);
                // A save of the kept edit itself never writes its copy again.
                let never = case == Case::SaveKept && matches!(stop, Some("rebinding" | "rebound"));
                assert_eq!(ran, stop.is_none() || never, "{context}");
                let stop = if never { None } else { stop };
                // The kept tabs that come back, and the files that come
                // back from disk, as the session written last has them.
                let original = if case == Case::Untitled {
                    None
                } else {
                    Some(&*a)
                };
                let from_a: Vec<&Path> = original.into_iter().collect();
                let loose = vec![back(None, original, "newer\n")];
                let bound_to = |file: &'static str| {
                    let file = if file == "a" { &a } else { &b };
                    vec![back(Some(file), None, "newer\n")]
                };
                let recovered_for_b = vec![back(None, Some(&b), "newer\n")];
                let (kept, opened): (_, Vec<&Path>) = match (case, stop) {
                    // Nothing has changed yet: the copy is its document's.
                    (Case::Untitled, Some("marking")) => (loose.clone(), vec![]),
                    (_, Some("marking" | "removing")) => (bound_to("a"), vec![]),
                    // Marked loose, and the user's file not written.
                    (_, Some("writing")) => (loose.clone(), from_a.clone()),
                    // Written: the session has the file saved to, if it
                    // could be written.
                    (Case::SaveAs | Case::Untitled, Some("written" | "cleaned" | "rebinding")) => (
                        loose.clone(),
                        if blocked { from_a.clone() } else { vec![&b] },
                    ),
                    (Case::Save, Some("written" | "cleaned" | "rebinding")) => {
                        (loose.clone(), from_a.clone())
                    }
                    // The copy written again for b.md, which the session
                    // doesn't name it for yet, or can't.
                    (Case::SaveAs | Case::Untitled, Some("rebound")) => (
                        recovered_for_b.clone(),
                        if blocked { from_a.clone() } else { vec![&b] },
                    ),
                    (Case::SaveAs | Case::Untitled, None) if blocked => {
                        (recovered_for_b.clone(), from_a.clone())
                    }
                    (Case::SaveAs | Case::Untitled, None) => (bound_to("b"), vec![]),
                    // The copy written again for a.md, as the save left it:
                    // the old session names it for a.md, and so it is; the
                    // new one doesn't name it until the save has ended.
                    (Case::Save, Some("rebound")) if !blocked => (loose.clone(), from_a.clone()),
                    (Case::Save, Some("rebound") | None) => (bound_to("a"), vec![]),
                    // Its text is in its file, and its copy gone: removed
                    // by the save, or, stopped before that, by the start,
                    // which finds the file holding the copy's text
                    // (`document::open_same`).
                    (Case::SaveKept, _) => (vec![], from_a.clone()),
                    // Closed: the copy gone, and then the tab.
                    (Case::Close, Some("removed")) => (vec![], from_a.clone()),
                    (Case::Close, None) => (vec![], if blocked { from_a.clone() } else { vec![] }),
                    other => panic!("no such point: {other:?}"),
                };
                assert_eq!(kept_back(&restored), kept, "{context}");
                let opened: Vec<String> = opened
                    .iter()
                    .map(|path| path.display().to_string())
                    .collect();
                assert_eq!(opened_paths(&restored), opened, "{context}");
                all_unsaved(&state, &restored, &context);
                // A copy that came back for its file was checked against
                // what its document last knew the file to hold, which it
                // holds: nothing has changed it since.
                for kept in &restored.kept {
                    let expected = kept.path.as_ref().map(|_| FileState::Unchanged);
                    assert_eq!(kept.file, expected, "{context}");
                }
                // The start wrote no file.
                let file_written =
                    !matches!(stop, Some("marking" | "writing")) && case != Case::Close;
                let a_now = match case {
                    Case::Save if file_written => "older\n",
                    Case::SaveKept if file_written => "newer\n",
                    _ => "original A\n",
                };
                assert_eq!(fs::read_to_string(&a).unwrap(), a_now, "{context}");
                let b_now = matches!(case, Case::SaveAs | Case::Untitled) && file_written;
                assert_eq!(
                    fs::read_to_string(&b).ok(),
                    b_now.then(|| "older\n".to_owned()),
                    "{context}"
                );
                // Save of a kept tab: untitled ones write nothing; one that
                // came back for its file writes that file, unchanged since.
                save_refuses_untitled(&state, &restored, &context);
                for kept in &restored.kept {
                    let Some(path) = &kept.path else { continue };
                    let result = write_document(
                        &NoTitle,
                        &state,
                        kept.id,
                        None,
                        &kept.contents,
                        false,
                        Some(0),
                    );
                    assert!(matches!(result, Ok(Ok(_))), "{context}");
                    assert_eq!(fs::read_to_string(path).unwrap(), "newer\n", "{context}");
                }
                // A Save As never leads to a write of the old file, once it
                // has marked the copy.
                if case == Case::SaveAs && stop != Some("marking") {
                    assert_eq!(fs::read_to_string(&a).unwrap(), "original A\n", "{context}");
                }
            }
        }
    }

    /// A keep of a later edit and a Save As of an earlier one, sent together
    /// from two threads, the keep writing first or the save first: the copy
    /// holds the later text either way, for the file saved to and what was
    /// written there.
    #[test]
    fn a_keep_and_a_save_as_of_older_text_at_once_leave_the_copy_for_the_new_file() {
        let dir = TempDir::new("keep-race-save-as");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        let id = open(&state, &a);
        let folder = data.join("unsaved");
        let newer = five_mb("newer");
        for round in 0..6u64 {
            let keep_first = round % 2 == 0;
            let target = dir.0.join(format!("saved-{round}.md"));
            let older = format!("older {round}\n");
            let (kept, saved) = (2 * round + 2, 2 * round + 1);
            // Whether this round's keep has started writing.
            let writing = || listing(&folder).iter().any(|name| name.ends_with(".tmp"));
            let save_as = || {
                write_document(
                    &NoTitle,
                    &state,
                    id,
                    Some(target.clone()),
                    &older,
                    false,
                    Some(saved),
                )
                .unwrap()
                .unwrap()
            };
            std::thread::scope(|scope| {
                if keep_first {
                    let keeping = scope.spawn(|| keep_now(&state, id, kept, &newer));
                    let started = std::time::Instant::now();
                    while !writing() && !keeping.is_finished() {
                        assert!(started.elapsed().as_secs() < 10);
                        std::thread::yield_now();
                    }
                    save_as();
                    assert_eq!(keeping.join().unwrap(), Ok(true));
                } else {
                    let saving = scope.spawn(save_as);
                    assert_eq!(keep_now(&state, id, kept, &newer), Ok(true));
                    saving.join().unwrap();
                }
            });
            let name = copy_of(&state, id).unwrap();
            assert_eq!(read_copy(&data, &name).1, newer.as_bytes(), "round {round}");
            assert_eq!(
                bound(&data, &name),
                (
                    Some(fs::canonicalize(&target).unwrap()),
                    Some(Fingerprint::of(older.as_bytes()))
                ),
                "round {round}"
            );
            assert_eq!(fs::read(&target).unwrap(), older.as_bytes());
        }
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
        assert!(listing(&folder).iter().all(|name| !name.ends_with(".tmp")));
    }

    /// A keep and a Save of the same text, sent together from two threads,
    /// in either order: they take turns, and no copy is left.
    #[test]
    fn a_keep_and_a_save_of_the_same_text_at_once_leave_no_copy() {
        let dir = TempDir::new("keep-race");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        let id = open(&state, &a);
        let text = five_mb("both");
        for edit in 1..=6 {
            let keeping_first = edit % 2 == 0;
            std::thread::scope(|scope| {
                let keeping = || keep_now(&state, id, edit, &text);
                let saving = || saved(&state, id, &text, Some(edit));
                if keeping_first {
                    let kept = scope.spawn(keeping);
                    saving();
                    kept.join().unwrap().unwrap();
                } else {
                    let save = scope.spawn(saving);
                    keeping().unwrap();
                    save.join().unwrap();
                }
            });
            assert_eq!(copy_of(&state, id), None, "edit {edit}");
            assert!(
                listing(&data.join("unsaved"))
                    .iter()
                    .all(|name| !name.ends_with(".unsaved") && !name.ends_with(".tmp"))
            );
        }
        // And a keep of the next edit while a save of this one: kept.
        std::thread::scope(|scope| {
            let kept = scope.spawn(|| keep_now(&state, id, 8, "eight"));
            saved(&state, id, &text, Some(7));
            assert_eq!(kept.join().unwrap(), Ok(true));
        });
        assert_eq!(copies(&data).len(), 1);
    }

    /// A keep racing its document's close, or Don't Save for the same edit
    /// as the window closes, from two threads: the keep writing first, or
    /// the other first. No copy is left, and the keep kept nothing, or was
    /// refused for a closed document.
    #[test]
    fn a_keep_racing_a_close_or_a_dont_save_leaves_no_copy() {
        let dir = TempDir::new("keep-race-close");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        let text = five_mb("racing");
        let folder = data.join("unsaved");
        // Whether the keep has started writing, or has written.
        let writing = || {
            listing(&folder)
                .iter()
                .any(|name| name.ends_with(".tmp") || name.ends_with(".unsaved"))
        };
        for (closing, keep_first) in [(true, true), (true, false), (false, true), (false, false)] {
            let id = open(&state, &a);
            let other = || {
                if closing {
                    forget_document(&NoTitle, &state, id, CloseAs::Discard).unwrap();
                } else {
                    report_modified(&NoTitle, &state, id, false, Some(1)).unwrap();
                }
            };
            std::thread::scope(|scope| {
                if !keep_first {
                    other();
                }
                let keeping = scope.spawn(|| keep_now(&state, id, 1, &text));
                if keep_first {
                    let started = std::time::Instant::now();
                    while !writing() && !keeping.is_finished() {
                        assert!(started.elapsed().as_secs() < 10);
                        std::thread::yield_now();
                    }
                    other();
                }
                match keeping.join().unwrap() {
                    Ok(kept) => assert_eq!(kept, keep_first, "{closing} {keep_first}"),
                    Err(error) => assert!(closing && !keep_first, "{error}"),
                }
            });
            if !closing {
                forget_document(&NoTitle, &state, id, CloseAs::Discard).unwrap();
            }
            let names = listing(&folder);
            assert!(
                names
                    .iter()
                    .all(|name| !name.ends_with(".unsaved") && !name.ends_with(".tmp")),
                "{closing} {keep_first}: {names:?}"
            );
        }
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
    }

    /// The webview's own close of the window, a close it cancels, and Rust's
    /// own close when the page can't answer close no document, so they
    /// remove no copy; nor does the app stopping, nor a start of a copy
    /// whose file holds other text, nor a restore, nor a report that a
    /// document has no unsaved changes again (an undo back to the saved
    /// text). Saving, closing after Don't Save, and Don't Save as the
    /// window closes do.
    #[test]
    fn copies_go_only_on_save_close_or_dont_save() {
        use crate::unsaved::{Closing, Decision, Notices};
        let dir = TempDir::new("keep-removed");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, name).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let ids = [&a, &b, &c].map(|path| open(&state, path));
        let untitled = new_document(&state).unwrap();
        for id in ids.into_iter().chain([untitled]) {
            assert_eq!(keep_now(&state, id, 1, &format!("typed in {id}")), Ok(true));
        }
        tabs(&state, &[ids[0], ids[1], ids[2], untitled], untitled);
        assert_eq!(copies(&data).len(), 4);
        // Close requests: with no page to tell, Rust asks; told, the
        // webview cancels one, and says to close at the next.
        let mut closing = Closing::default();
        let mut notices = Notices::default();
        assert_eq!(closing.request(&notices, true), Decision::Here);
        notices.listen(tauri::ipc::Channel::new(|_| Ok(())));
        assert_eq!(closing.request(&notices, true), Decision::Webview);
        assert!(!closing.answer(1, false));
        assert_eq!(closing.request(&notices, true), Decision::Webview);
        assert!(closing.answer(2, true));
        assert_eq!(copies(&data).len(), 4);
        // The app stops (closed by Rust, or crashed): nothing is closed.
        drop(state);
        assert_eq!(copies(&data).len(), 4);

        // The next start, and its restore: all four back, none removed.
        let state = start(&data);
        assert_eq!(copies(&data).len(), 4);
        let restored = restore_now(&state);
        assert_eq!(restored.kept.len(), 4);
        assert_eq!(copies(&data).len(), 4);
        let id = |path: &Path| {
            let kept = restored.kept.iter();
            kept.clone()
                .find(|kept| kept.path == shown(path))
                .map(|kept| kept.id)
                .unwrap()
        };
        let untitled = restored
            .kept
            .iter()
            .find(|kept| kept.path.is_none())
            .unwrap()
            .id;
        // Each restored copy is its tab's own until it goes.
        let before = copies(&data);
        assert_eq!(copy_of(&state, id(&a)).as_deref(), Some(before[0].as_str()));
        // Saved, as restored: edit 0.
        saved(&state, id(&a), "typed in a", Some(0));
        assert_eq!(copies(&data).len(), 3);
        assert_eq!(fs::read(&a).unwrap(), b"typed in a");
        // Closed, after Don't Save.
        forget_document(&NoTitle, &state, id(&b), CloseAs::Discard).unwrap();
        assert_eq!(copies(&data).len(), 2);
        assert_eq!(fs::read(&b).unwrap(), b"b.md");
        // Undone back to the saved text: the report removes nothing.
        report_modified(&NoTitle, &state, id(&c), true, None).unwrap();
        report_modified(&NoTitle, &state, id(&c), false, None).unwrap();
        assert_eq!(copies(&data).len(), 2);
        // Don't Save for it, as the window closes.
        report_modified(&NoTitle, &state, id(&c), false, Some(2)).unwrap();
        assert_eq!(copies(&data).len(), 1);
        assert_eq!(fs::read(&c).unwrap(), b"c.md");
        // Closed, untitled, after Don't Save.
        forget_document(&NoTitle, &state, untitled, CloseAs::Discard).unwrap();
        assert!(copies(&data).is_empty());
    }

    /// A copy outlives its tab's unsaved changes: a report that a document
    /// has none again removes nothing. At the next start, a copy whose file
    /// holds its text, byte for byte, is removed, and its tab comes back
    /// from its file, with nothing unsaved; so is an untitled document's
    /// copy that is empty. A copy whose file holds anything else, or has
    /// gone, comes back as ever, whether or not the session names it.
    #[test]
    fn a_copy_its_file_holds_goes_at_the_next_start_and_no_other() {
        let dir = TempDir::new("keep-same-at-start");
        let data = dir.0.join("data");
        let [a, b, c, d] = ["a.md", "b.md", "c.md", "d.md"].map(|name| dir.0.join(name));
        for path in [&a, &b, &c, &d] {
            fs::write(path, "saved\r\n").unwrap();
        }
        let state = start(&data);
        restore_now(&state);
        let ids = [&a, &b, &c, &d].map(|path| open(&state, path));
        let untitled = new_document(&state).unwrap();
        let other = new_document(&state).unwrap();
        for id in ids.into_iter().chain([untitled, other]) {
            assert_eq!(keep_now(&state, id, 1, "typed\r\n"), Ok(true));
            // Undone back to the saved text: nothing goes.
            report_modified(&NoTitle, &state, id, false, None).unwrap();
        }
        assert_eq!(copies(&data).len(), 6);
        // The saved text, kept in each copy's place, as the webview sends
        // it after the undo; but for b.md's, and one untitled document's.
        for id in [ids[0], ids[2], ids[3]] {
            assert_eq!(keep_now(&state, id, 2, "saved\r\n"), Ok(true));
        }
        assert_eq!(keep_now(&state, untitled, 2, ""), Ok(true));
        tabs(
            &state,
            &[ids[0], ids[1], ids[2], ids[3], untitled, other],
            ids[0],
        );
        // Another program changes c.md, and deletes d.md.
        fs::write(&c, "changed outside\r\n").unwrap();
        fs::remove_file(&d).unwrap();
        assert_eq!(copies(&data).len(), 6);
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(opened_paths(&restored), [a.display().to_string()]);
        assert_eq!(
            kept_back(&restored),
            [
                back(Some(&b), None, "typed\r\n"),
                back(Some(&c), None, "saved\r\n"),
                back(Some(&d), None, "saved\r\n"),
                back(None, None, "typed\r\n"),
            ]
        );
        assert_eq!(copies(&data).len(), 4);
        assert_eq!(fs::read(&a).unwrap(), b"saved\r\n");
        drop(state);

        // With no session to name them: a copy its file holds still goes,
        // and the others, bound, come back as their files' as ever.
        fs::write(&d, "saved\r\n").unwrap();
        fs::remove_file(data.join("config/session.json")).unwrap();
        let state = start(&data);
        let restored = restore_now(&state);
        assert!(restored.opened.is_empty());
        assert_eq!(
            kept_back(&restored),
            [
                back(Some(&b), None, "typed\r\n"),
                back(Some(&c), None, "saved\r\n"),
                back(None, None, "typed\r\n"),
            ]
        );
        assert_eq!(restored.kept[1].file, Some(FileState::Changed));
        assert_eq!(copies(&data).len(), 3);
    }

    /// At start, a copy whose file holds its text goes only once its tab
    /// is back from the read that found the text there
    /// (`document::open_same`). So whatever another program does to the
    /// file as the start reads it, the text is in the tab that comes back
    /// or in the copy, which then comes back as ever: never in neither.
    #[test]
    fn a_file_that_goes_as_the_start_reads_it_leaves_its_text_in_a_tab_or_a_copy() {
        // What another program does to the file, and the point the start
        // has reached when it does: about to read it, about to open it
        // having seen it there, and with the tab back from it.
        let cases = [
            ("deleted", "comparing"),
            ("deleted", "opening"),
            ("deleted", "restored"),
            ("changed", "comparing"),
            ("changed", "opening"),
            ("changed", "restored"),
        ];
        for (what, at) in cases {
            let context = format!("{what} at {at}");
            let dir = TempDir::new(&format!("keep-same-{what}-{at}"));
            let data = dir.0.join("data");
            let a = dir.0.join("a.md");
            fs::write(&a, "saved\r\n").unwrap();
            let state = start(&data);
            restore_now(&state);
            let id = open(&state, &a);
            assert_eq!(keep_now(&state, id, 1, "typed\r\n"), Ok(true));
            report_modified(&NoTitle, &state, id, false, None).unwrap();
            assert_eq!(keep_now(&state, id, 2, "saved\r\n"), Ok(true));
            tabs(&state, &[id], id);
            drop(state);
            assert_eq!(copies(&data).len(), 1, "{context}");

            let state = start(&data);
            let mut restored = None;
            let (file, mut done) = (a.clone(), false);
            let outside = move |point: &str| {
                if point == at && !std::mem::replace(&mut done, true) {
                    match what {
                        "deleted" => fs::remove_file(&file).unwrap(),
                        // The same length, so only a read tells them apart.
                        _ => fs::write(&file, "other\r\n").unwrap(),
                    }
                }
            };
            assert!(stopped_at_seeing(None, outside, || {
                restored = Some(restore_now(&state));
            }));
            let restored = restored.unwrap();
            assert!(restored.failed.is_empty(), "{context}: {restored:?}");
            if at == "restored" {
                // The tab is back with the text, from the read that found
                // it; what is done to the file since is an outside change
                // to an open tab's file (watch.rs).
                let [Opened::Opened { contents, .. }] = &restored.opened[..] else {
                    panic!("{context}: {restored:?}");
                };
                assert_eq!(contents, "saved\r\n", "{context}");
                assert!(restored.kept.is_empty(), "{context}: {restored:?}");
                assert!(copies(&data).is_empty(), "{context}");
            } else {
                // The copy is still there, and is the tab's unsaved text.
                assert!(restored.opened.is_empty(), "{context}: {restored:?}");
                assert_eq!(
                    kept_back(&restored),
                    [back(Some(&a), None, "saved\r\n")],
                    "{context}"
                );
                assert_eq!(copies(&data).len(), 1, "{context}");
            }
        }
    }

    /// At start, a copy the session names for a tab but that isn't marked
    /// as that file's (a save was under way) comes back from no tab of its
    /// own: its tab comes back from its file first. The copy then goes
    /// only if the file, read then, holds the copy's text byte for byte;
    /// otherwise it comes back, as Recovered. Another text of the same
    /// length and checksum in the file (`TWINS`) is another text: what
    /// the tab recorded of the file as it read it doesn't decide.
    #[test]
    fn a_loose_copy_goes_at_start_only_if_its_file_holds_its_text() {
        for (name, kept, now) in [
            ("same", "saved\r\n", "saved\r\n"),
            ("other", "saved\r\n", "other\r\n"),
            ("twin", TWINS[0], TWINS[1]),
        ] {
            let dir = TempDir::new(&format!("keep-loose-{name}"));
            let data = dir.0.join("data");
            let a = dir.0.join("a.md");
            fs::write(&a, kept).unwrap();
            let state = start(&data);
            restore_now(&state);
            let id = open(&state, &a);
            assert_eq!(keep_now(&state, id, 1, "typed\r\n"), Ok(true));
            report_modified(&NoTitle, &state, id, false, None).unwrap();
            assert_eq!(keep_now(&state, id, 2, kept), Ok(true));
            tabs(&state, &[id], id);
            let copy = copy_of(&state, id).unwrap();
            state.lock().unwrap().unsaved.loosen(&copy).unwrap();
            drop(state);
            fs::write(&a, now).unwrap();

            let state = start(&data);
            let restored = restore_now(&state);
            assert_eq!(opened_paths(&restored), [a.display().to_string()]);
            if kept == now {
                assert!(restored.kept.is_empty(), "{name}: {restored:?}");
                assert!(copies(&data).is_empty(), "{name}");
            } else {
                assert_eq!(kept_back(&restored), [back(None, Some(&a), kept)], "{name}");
                assert_eq!(copies(&data), [copy], "{name}");
            }
            assert_eq!(fs::read(&a).unwrap(), now.as_bytes(), "{name}");
        }
    }

    /// A tab with nothing unsaved closes unasked only if its file, read
    /// then, holds the tab's text byte for byte (decided on
    /// 2026-11-18). Another program has left another text in the file, of
    /// the same length and checksum (`TWINS`), which what Save checks the
    /// file by can't tell from the tab's: the close is refused, with the
    /// document and its copy as they were, whether the tab's text is what
    /// its file was opened with or what a save last wrote. A start then
    /// brings the text back from the copy, in its file's tab, and the
    /// file still holds the other program's text.
    #[test]
    fn a_tab_closes_unasked_on_its_files_bytes_and_never_on_their_checksum() {
        let [mine, theirs] = TWINS;
        assert_ne!(mine, theirs);
        assert_eq!(
            Fingerprint::of(mine.as_bytes()),
            Fingerprint::of(theirs.as_bytes())
        );
        for baseline in ["loaded", "saved"] {
            let dir = TempDir::new(&format!("keep-twins-{baseline}"));
            let data = dir.0.join("data");
            let a = dir.0.join("a.md");
            let loaded = if baseline == "loaded" {
                mine
            } else {
                "as opened\n"
            };
            fs::write(&a, loaded).unwrap();
            let state = start(&data);
            restore_now(&state);
            let id = open(&state, &a);
            if baseline == "saved" {
                saved(&state, id, mine, Some(1));
            }
            tabs(&state, &[id], id);
            // Kept, though it has nothing unsaved, as a tab's text is
            // once anything was typed in it (src/keep.ts).
            assert_eq!(keep_now(&state, id, 2, mine), Ok(true), "{baseline}");
            let copy = copy_of(&state, id).unwrap();
            let close =
                |text: &str| forget_document(&NoTitle, &state, id, CloseAs::Unchanged(text.into()));
            let as_it_was = || {
                assert!(state.lock().unwrap().file_of(id).is_ok(), "{baseline}");
                assert_eq!(copy_of(&state, id).as_deref(), Some(&*copy), "{baseline}");
                assert_eq!(copies(&data), std::slice::from_ref(&copy), "{baseline}");
                let kept = fs::read(data.join("unsaved").join(&copy)).unwrap();
                assert!(kept.ends_with(mine.as_bytes()), "{baseline}");
                assert_eq!(fs::read(&a).unwrap(), theirs.as_bytes(), "{baseline}");
            };

            fs::write(&a, theirs).unwrap();
            assert_eq!(close(mine), Ok(false), "{baseline}");
            as_it_was();
            // Nor asked again, nor as holding the other program's text,
            // which the tab doesn't: the file has counted as gone since
            // the first refusal.
            assert_eq!(close(mine), Ok(false), "{baseline}");
            assert_eq!(close(theirs), Ok(false), "{baseline}");
            as_it_was();

            // The app stops with the tab open, and starts again.
            drop(state);
            let state = start(&data);
            let restored = restore_now(&state);
            assert!(restored.opened.is_empty(), "{baseline}: {restored:?}");
            assert_eq!(
                kept_back(&restored),
                [back(Some(&a), None, mine)],
                "{baseline}"
            );
            assert_eq!(copies(&data), [copy], "{baseline}");
            assert_eq!(fs::read(&a).unwrap(), theirs.as_bytes(), "{baseline}");
        }
    }

    /// At the next start, a kept file's tab comes back with its text,
    /// whether its file is unchanged, changed or gone, and an untitled one
    /// too. Nothing is written to any file. Save of the one whose file has
    /// changed asks first; so does Save of the one whose file has gone.
    #[test]
    fn a_restore_writes_nothing_and_a_changed_file_asks_before_saving() {
        let dir = TempDir::new("keep-restore");
        let data = dir.0.join("data");
        let [same, changed, gone] = ["same.md", "changed.md", "gone.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, format!("{name} as opened\r\n")).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let ids = [&same, &changed, &gone].map(|path| open(&state, path));
        let untitled = new_document(&state).unwrap();
        for id in ids.into_iter().chain([untitled]) {
            keep_now(&state, id, 1, &format!("typed {id}\r\n")).unwrap();
        }
        tabs(&state, &[ids[0], ids[1], ids[2], untitled], ids[1]);
        drop(state);
        fs::write(&changed, "changed outside\n").unwrap();
        fs::remove_file(&gone).unwrap();
        let before = [&same, &changed].map(|path| fs::read(path).unwrap());

        let state = start(&data);
        let restored = restore_now(&state);
        let back: Vec<_> = restored
            .kept
            .iter()
            .map(|kept| (kept.path.clone(), kept.file))
            .collect();
        assert_eq!(
            back,
            [
                (shown(&same), Some(FileState::Unchanged)),
                (shown(&changed), Some(FileState::Changed)),
                (shown(&gone), Some(FileState::Gone)),
                (None, None),
            ]
        );
        assert_eq!(
            restored
                .kept
                .iter()
                .map(|kept| kept.contents.as_str())
                .collect::<Vec<_>>(),
            ["typed 1\r\n", "typed 2\r\n", "typed 3\r\n", "typed 4\r\n"]
        );
        assert!(restored.opened.is_empty());
        assert_eq!(restored.active, None);
        assert_eq!(restored.active_tab, Some(restored.kept[1].id));
        assert_eq!(
            [&same, &changed].map(|path| fs::read(path).unwrap()),
            before
        );
        assert!(!gone.exists());
        let ids: Vec<u64> = restored.kept.iter().map(|kept| kept.id).collect();
        assert_eq!(restored.tabs, ids);
        // Each is unsaved.
        assert_eq!(state.lock().unwrap().modified().len(), 4);

        // Save asks about the changed and the gone file, as Save's check does.
        assert_eq!(
            save(&state, ids[1], "typed 2\r\n", Some(0)),
            Conflict::Changed
        );
        assert_eq!(fs::read(&changed).unwrap(), b"changed outside\n");
        assert_eq!(
            save(&state, ids[2], "typed 3\r\n", Some(0)),
            Conflict::Deleted
        );
        assert!(!gone.exists());
        // Their copies stay until they are saved.
        assert_eq!(copies(&data).len(), 4);
        saved(&state, ids[0], "typed 1\r\n", Some(0));
        assert_eq!(fs::read(&same).unwrap(), b"typed 1\r\n");
        // Agreeing to write over the change writes it, and the copy goes.
        write_document(&NoTitle, &state, ids[1], None, "typed 2\r\n", true, Some(0))
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(&changed).unwrap(), b"typed 2\r\n");
        assert_eq!(copies(&data).len(), 2);
    }

    /// A tab that comes back with its kept text offers its file's recovery
    /// copies, as a file the session opens offers its own, so they are
    /// offered even if the start's own look for copies failed. An untitled
    /// tab has no file, and offers none.
    #[test]
    fn a_tab_that_comes_back_with_kept_text_offers_its_files_recovery_copies() {
        let dir = TempDir::new("keep-restore-offers");
        let data = dir.0.join("data");
        let [a, b] = ["a.md", "b.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, format!("{name} as opened\n")).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let ids = [&a, &b].map(|path| open(&state, path));
        let untitled = new_document(&state).unwrap();
        for id in ids.into_iter().chain([untitled]) {
            keep_now(&state, id, 1, &format!("typed {id}\n")).unwrap();
        }
        tabs(&state, &[ids[0], ids[1], untitled], ids[0]);
        drop(state);

        let state = start(&data);
        {
            // Made and let go of with no process started meanwhile, which
            // would hold its lock a moment (testing.rs).
            let _quiet = no_spawns();
            // A save the app didn't finish left a copy of what a held.
            let open = state.lock().unwrap();
            drop(open.recovery.keep(&a, b"a before\n").unwrap());
        }
        let restored = restore_now(&state);
        assert_eq!(
            texts(&restored),
            [
                (shown(&a), "typed 1\n".to_owned()),
                (shown(&b), "typed 2\n".to_owned()),
                (None, "typed 3\n".to_owned()),
            ]
        );
        let offers = &restored.kept[0].recovery;
        assert_eq!(offers.len(), 1);
        assert_eq!(
            Some(offers[0].path.clone()),
            shown(&fs::canonicalize(&a).unwrap())
        );
        assert!(restored.kept[1].recovery.is_empty());
        assert!(restored.kept[2].recovery.is_empty());
        // The very offer the start's own look gives, by the same number.
        let all = state.lock().unwrap().recovery.offers(None).unwrap();
        assert_eq!(&all, offers);
        // Offering it wrote nothing, and left the copy where it was.
        assert_eq!(fs::read(&a).unwrap(), b"a.md as opened\n");
        assert_eq!(copies(&data).len(), 3);
    }

    /// A file that can't be read comes back with its text too.
    #[cfg(unix)]
    #[test]
    fn a_kept_file_that_cant_be_read_still_comes_back() {
        use std::os::unix::fs::PermissionsExt;
        if crate::recovery::effective_uid() == 0 {
            return;
        }
        let dir = TempDir::new("keep-unreadable");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        fs::write(&a, "A\n").unwrap();
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        keep_now(&state, id, 1, "typed\n").unwrap();
        drop(state);
        fs::set_permissions(&a, fs::Permissions::from_mode(0o000)).unwrap();
        let state = start(&data);
        let restored = restore_now(&state);
        fs::set_permissions(&a, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(restored.kept[0].file, Some(FileState::Unreadable));
        assert_eq!(restored.kept[0].contents, "typed\n");
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
    }

    /// The session names each tab's copy, in tab order, untitled tabs
    /// included, with the active tab, and is written only when a tab gains
    /// or loses one. The next start gives the tabs back in that order,
    /// kept and not, with the same one active.
    #[test]
    fn the_session_keeps_the_order_and_the_active_tab_with_kept_and_untitled_tabs() {
        let dir = TempDir::new("keep-session");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, name).unwrap();
            path
        });
        let session = data.join("config/session.json");
        let state = start(&data);
        restore_now(&state);
        let [ia, ib, ic] = [&a, &b, &c].map(|path| open(&state, path));
        let kept_untitled = new_document(&state).unwrap();
        let empty_untitled = new_document(&state).unwrap();
        tabs(
            &state,
            &[ib, kept_untitled, ia, empty_untitled, ic],
            kept_untitled,
        );
        assert_eq!(
            keep_now(&state, kept_untitled, 1, "untitled typed"),
            Ok(true)
        );
        assert_eq!(keep_now(&state, ic, 1, "c typed"), Ok(true));
        let written = fs::read(&session).unwrap();
        // Keeping again changes no name: the session isn't written.
        fs::write(&session, &written).unwrap();
        let modified = fs::metadata(&session).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert_eq!(keep_now(&state, ic, 2, "c typed more"), Ok(true));
        assert_eq!(
            fs::metadata(&session).unwrap().modified().unwrap(),
            modified
        );
        assert_eq!(fs::read(&session).unwrap(), written);
        let json: serde_json::Value = serde_json::from_slice(&written).unwrap();
        let tabs_json = json["tabs"].as_array().unwrap();
        assert_eq!(tabs_json.len(), 4);
        assert_eq!(tabs_json[0]["path"], b.display().to_string());
        assert!(tabs_json[0].get("unsaved").is_none());
        assert!(tabs_json[1].get("path").is_none());
        assert_eq!(
            tabs_json[1]["unsaved"].as_str(),
            copy_of(&state, kept_untitled).as_deref()
        );
        assert_eq!(
            tabs_json[3]["unsaved"].as_str(),
            copy_of(&state, ic).as_deref()
        );
        assert_eq!(json["active"], 1);
        drop(state);

        let state = start(&data);
        let restored = restore_now(&state);
        let opened: Vec<String> = restored
            .opened
            .iter()
            .map(|opened| match opened {
                Opened::Opened { path, .. }
                | Opened::AlreadyOpen { path, .. }
                | Opened::Unreadable { path, .. } => path.clone(),
            })
            .collect();
        assert_eq!(opened, [b.display().to_string(), a.display().to_string()]);
        assert_eq!(
            texts(&restored),
            [
                (None, "untitled typed".to_owned()),
                (shown(&c), "c typed more".to_owned())
            ]
        );
        let ids: Vec<u64> = vec![
            restored.opened[0].id().unwrap(),
            restored.kept[0].id,
            restored.opened[1].id().unwrap(),
            restored.kept[1].id,
        ];
        assert_eq!(restored.tabs, ids);
        assert_eq!(restored.active_tab, Some(restored.kept[0].id));
        // The first version's `active`, of `opened` only: the next that came
        // back there.
        assert_eq!(restored.active, restored.opened[1].id());
        assert!(restored.failed.is_empty());
    }

    /// Copies a session doesn't name come back after its tabs: here, a
    /// second copy of the app's session, written last. Nothing vouches for
    /// them, so each comes back untitled, saying which file it was kept
    /// for, whether or not a tab has that file open. (With no session to
    /// ask, the copy's mark decides:
    /// `with_no_session_a_bound_copy_comes_back_as_its_files`.) A damaged
    /// copy is neither restored nor removed, and the reply says where it
    /// is.
    #[test]
    fn copies_the_session_doesnt_name_and_damaged_ones() {
        let dir = TempDir::new("keep-unnamed");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        let b = dir.0.join("b.md");
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "B\n").unwrap();
        // Two runs of the app at once, both keeping a's text, the first b's
        // and an untitled one's too.
        let first = start(&data);
        let second = start(&data);
        restore_now(&first);
        restore_now(&second);
        let a1 = open(&first, &a);
        let b1 = open(&first, &b);
        let u1 = new_document(&first).unwrap();
        let a2 = open(&second, &a);
        keep_now(&first, a1, 1, "a typed in the first").unwrap();
        keep_now(&first, b1, 1, "b typed in the first").unwrap();
        keep_now(&first, u1, 1, "to be damaged").unwrap();
        keep_now(&second, a2, 1, "a typed in the second").unwrap();
        tabs(&first, &[b1, a1, u1], a1);
        let damaged = data.join("unsaved").join(copy_of(&first, u1).unwrap());
        drop(first);
        // The second wrote the session last: it names only its own copy.
        tabs(&second, &[a2], a2);
        drop(second);
        let mut bytes = fs::read(&damaged).unwrap();
        bytes.truncate(bytes.len() - 1);
        fs::write(&damaged, &bytes).unwrap();

        let expected = [
            (shown(&a), None, "a typed in the second"),
            (None, shown(&a), "a typed in the first"),
            (None, shown(&b), "b typed in the first"),
        ];
        let back = |restored: &Restored| -> Vec<(Option<String>, Option<String>, String)> {
            let kept = restored.kept.iter();
            kept.map(|kept| {
                (
                    kept.path.clone(),
                    kept.kept_for.clone(),
                    kept.contents.clone(),
                )
            })
            .collect()
        };
        let expected: Vec<_> = expected
            .into_iter()
            .map(|(path, kept_for, text)| (path, kept_for, text.to_owned()))
            .collect();
        let state = start(&data);
        let restored = restore_now(&state);
        // The session's tab first; then the first run's copies, which it
        // doesn't name, in the order that run opened them, untitled.
        assert_eq!(back(&restored), expected);
        assert!(restored.opened.is_empty());
        assert_eq!(restored.damaged.len(), 1);
        assert_eq!(restored.damaged[0].path, damaged.display().to_string());
        assert!(
            restored.damaged[0].reason.contains("damaged"),
            "{:?}",
            restored.damaged
        );
        assert_eq!(fs::read(&damaged).unwrap(), bytes);
        assert_eq!(fs::read(&a).unwrap(), b"A\n");
        assert_eq!(fs::read(&b).unwrap(), b"B\n");
    }

    /// With no session to ask (missing, malformed or of another version),
    /// a copy's own mark decides which file it comes back for: a bound
    /// copy comes back as its file's unsaved text, with what the file held
    /// when the text was kept as what Save checks, so a file changed since
    /// makes Save ask. A loose copy, as a save stopped part way leaves it
    /// (a Save As here), comes back untitled, as Recovered; so does a bound
    /// one whose file a document has open already: another run's copy for
    /// the same file, or a file opened during the start. Nothing is written
    /// to any file until a Save.
    #[test]
    fn with_no_session_a_bound_copy_comes_back_as_its_files() {
        let dir = TempDir::new("keep-no-session");
        let data = dir.0.join("data");
        let [a, b, c, d, e] = ["a.md", "b.md", "c.md", "d.md", "e.md"].map(|name| dir.0.join(name));
        for path in [&a, &b, &c, &d] {
            let name = path.file_name().unwrap().to_str().unwrap();
            fs::write(path, format!("{name} on disk\n")).unwrap();
        }
        // Two runs of the app at once, both keeping a's text; the first
        // b's, c's, d's and an untitled one's too.
        let first = start(&data);
        let second = start(&data);
        restore_now(&first);
        restore_now(&second);
        let ids = [&a, &b, &c, &d].map(|path| open(&first, path));
        let untitled = new_document(&first).unwrap();
        let a2 = open(&second, &a);
        for (id, text) in ids
            .into_iter()
            .zip(["a typed\n", "b typed\n", "c typed\n", "d typed\n"])
        {
            keep_now(&first, id, 1, text).unwrap();
        }
        keep_now(&first, untitled, 1, "untitled typed\n").unwrap();
        keep_now(&second, a2, 1, "a typed in the second\n").unwrap();
        tabs(&second, &[a2], a2);
        drop(second);
        tabs(&first, &[ids[0], ids[1], ids[2], ids[3], untitled], ids[0]);
        // A Save As of c.md's tab to e.md, stopped once its copy is marked
        // loose, before e.md is written.
        assert!(!stopped_at(Some("writing"), || saved_as(
            &first,
            ids[2],
            &e,
            "c typed\n",
            1
        )));
        drop(first);
        // Another program changes d.md.
        fs::write(&d, "d.md changed outside\n").unwrap();

        // The first run's copies, in the order it opened them, then the
        // second's, whose file the first's has by then.
        let expected = [
            back(Some(&a), None, "a typed\n"),
            back(Some(&b), None, "b typed\n"),
            back(None, Some(&c), "c typed\n"),
            back(Some(&d), None, "d typed\n"),
            back(None, None, "untitled typed\n"),
            back(None, Some(&a), "a typed in the second\n"),
        ];
        let states = [
            Some(FileState::Unchanged),
            Some(FileState::Unchanged),
            None,
            Some(FileState::Changed),
            None,
            None,
        ];
        let session = data.join("config/session.json");
        let mut last = None;
        for (case, contents) in [
            ("malformed", Some("{ not json")),
            (
                "of another version",
                Some(r#"{ "version": 2, "tabs": [], "active": null }"#),
            ),
            ("missing", None),
        ] {
            // The start before stops first, letting go of the copies.
            drop(last.take());
            match contents {
                Some(contents) => fs::write(&session, contents).unwrap(),
                None => fs::remove_file(&session).unwrap(),
            }
            let state = start(&data);
            let restored = restore_now(&state);
            assert_eq!(kept_back(&restored), expected, "{case}");
            let files: Vec<_> = restored.kept.iter().map(|kept| kept.file).collect();
            assert_eq!(files, states, "{case}");
            assert!(restored.opened.is_empty() && restored.failed.is_empty());
            let ids: Vec<u64> = restored.kept.iter().map(|kept| kept.id).collect();
            assert_eq!(restored.tabs, ids, "{case}");
            assert_eq!(restored.active_tab, None, "{case}");
            all_unsaved(&state, &restored, case);
            last = Some((state, restored));
        }
        let (state, restored) = last.unwrap();
        let [a1, d1] = [0, 3].map(|at| restored.kept[at].id);
        // The untitled and the Recovered tabs have no file to save to.
        save_refuses_untitled(&state, &restored, "with no session");
        // d.md changed since its text was kept: Save asks.
        assert_eq!(save(&state, d1, "d typed\n", Some(0)), Conflict::Changed);
        // a.md hasn't: Save writes it.
        saved(&state, a1, "a typed\n", Some(0));
        assert_eq!(fs::read(&a).unwrap(), b"a typed\n");
        assert_eq!(fs::read(&b).unwrap(), b"b.md on disk\n");
        assert_eq!(fs::read(&c).unwrap(), b"c.md on disk\n");
        assert_eq!(fs::read(&d).unwrap(), b"d.md changed outside\n");
        assert!(!e.exists());
        drop(state);

        // Lost again, and b.md opened during the start: its copy comes
        // back untitled. The second run's copy of a.md now comes back as
        // a.md's, which changed since it was kept, so Save would ask.
        if session.exists() {
            fs::remove_file(&session).unwrap();
        }
        let state = start(&data);
        let held = open(&state, &b);
        let restored = restore_now(&state);
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&b), "b typed\n"),
                back(None, Some(&c), "c typed\n"),
                back(Some(&d), None, "d typed\n"),
                back(None, None, "untitled typed\n"),
                back(Some(&a), None, "a typed in the second\n"),
            ]
        );
        assert_eq!(restored.kept[4].file, Some(FileState::Changed));
        assert!(!restored.tabs.contains(&held));
        assert_eq!(fs::read(&a).unwrap(), b"a typed\n");
        assert_eq!(fs::read(&b).unwrap(), b"b.md on disk\n");
    }

    /// A session that names a copy for a tab whose file isn't the one the
    /// copy was kept for (written by another copy of the app, say) doesn't
    /// vouch for it: the tab comes back from its file, and the copy after
    /// the tabs, untitled. A copy with a file named for an untitled tab
    /// comes back in that tab's place, untitled; so does an untitled copy
    /// named for a tab with a file, after the tabs.
    #[test]
    fn a_copy_the_session_names_for_another_file_comes_back_untitled() {
        let dir = TempDir::new("keep-named-elsewhere");
        let data = dir.0.join("data");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| {
            let path = dir.0.join(name);
            fs::write(&path, format!("{name} on disk\n")).unwrap();
            path
        });
        let state = start(&data);
        restore_now(&state);
        let [first, second] = [&a, &c].map(|path| open(&state, path));
        let untitled = new_document(&state).unwrap();
        tabs(&state, &[first, second, untitled], first);
        keep_now(&state, first, 1, "kept for a\n").unwrap();
        keep_now(&state, second, 1, "kept for c\n").unwrap();
        keep_now(&state, untitled, 1, "kept untitled\n").unwrap();
        let names = [first, second, untitled].map(|id| copy_of(&state, id).unwrap());
        drop(state);
        // a's copy named for b, c's for an untitled tab, and the untitled
        // copy for a's tab.
        let session = serde_json::json!({
            "version": 1,
            "tabs": [
                { "path": b.display().to_string(), "unsaved": names[0] },
                { "unsaved": names[1] },
                { "path": a.display().to_string(), "unsaved": names[2] },
            ],
            "active": 0,
        });
        fs::write(data.join("config/session.json"), session.to_string()).unwrap();

        let state = start(&data);
        let restored = restore_now(&state);
        assert_eq!(
            opened_paths(&restored),
            [b.display().to_string(), a.display().to_string()]
        );
        assert_eq!(
            kept_back(&restored),
            [
                back(None, Some(&c), "kept for c\n"),
                back(None, Some(&a), "kept for a\n"),
                back(None, None, "kept untitled\n"),
            ]
        );
        let ids: Vec<u64> = restored.kept.iter().map(|kept| kept.id).collect();
        let opened: Vec<u64> = restored.opened.iter().filter_map(Opened::id).collect();
        assert_eq!(
            restored.tabs,
            [opened[0], ids[0], opened[1], ids[1], ids[2]]
        );
        for kept in &restored.kept {
            let refused = write_document(
                &NoTitle,
                &state,
                kept.id,
                None,
                &kept.contents,
                false,
                Some(0),
            );
            assert_eq!(refused.err().as_deref(), Some(crate::document::NO_FILE));
        }
        for path in [&a, &b, &c] {
            let name = path.file_name().unwrap().to_str().unwrap();
            assert_eq!(
                fs::read_to_string(path).unwrap(),
                format!("{name} on disk\n")
            );
        }
    }

    /// A second copy of the app starting leaves alone the copies a running
    /// one keeps, and takes them once it has stopped. A start's own copies,
    /// and those it has taken, are its own.
    #[test]
    fn a_running_apps_copies_are_left_alone_and_a_stopped_ones_taken() {
        let dir = TempDir::new("keep-two-apps");
        let data = dir.0.join("data");
        let running = start(&data);
        restore_now(&running);
        let id = new_document(&running).unwrap();
        keep_now(&running, id, 1, "the running app's").unwrap();
        tabs(&running, &[id], id);
        let name = copy_of(&running, id).unwrap();

        let second = start(&data);
        let restored = restore_beside(&second);
        assert!(restored.kept.is_empty());
        assert!(restored.damaged.is_empty());
        assert_eq!(copies(&data), std::slice::from_ref(&name));
        // The running app keeps on keeping, and its copy stays its own.
        keep_now(&running, id, 2, "the running app's, again").unwrap();
        drop(second);

        drop(running);
        let third = start(&data);
        let restored = restore_now(&third);
        assert_eq!(
            texts(&restored),
            [(None, "the running app's, again".to_owned())]
        );
        // Taken: a fourth start, while the third runs, leaves it alone.
        let fourth = start(&data);
        assert!(restore_beside(&fourth).kept.is_empty());
        // The third keeps the restored text in the same copy.
        keep_now(&third, restored.kept[0].id, 1, "the third's").unwrap();
        assert_eq!(copies(&data), std::slice::from_ref(&name));
        assert_eq!(read_copy(&data, &name).1, b"the third's");
    }

    /// Set in the process `a_killed_apps_copies_are_taken` kills.
    const LEFT_BY_KILLED: &str = "ANOTHERMD_TEST_KEEP_LEFT_BY_KILLED";

    /// A copy left by an app that was killed, whose lock the OS let go of,
    /// is taken by the next start.
    #[test]
    fn a_killed_apps_copies_are_taken() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        if let Some(data) = std::env::var_os(LEFT_BY_KILLED) {
            let state = start(Path::new(&data));
            let id = new_document(&state).unwrap();
            keep_now(&state, id, 1, "kept, then killed").unwrap();
            println!("\n{READY}");
            std::io::stdout().flush().unwrap();
            std::thread::sleep(std::time::Duration::from_secs(60));
            unreachable!("not killed");
        }
        let dir = TempDir::new("keep-killed-taken");
        let data = dir.0.join("data");
        let test = module_path!().split_once("::").unwrap().1;
        let mut child = crate::testing::spawn(
            Command::new(std::env::current_exe().unwrap())
                .args([
                    &format!("{test}::a_killed_apps_copies_are_taken"),
                    "--exact",
                    "--nocapture",
                ])
                .env(LEFT_BY_KILLED, &data)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null()),
        )
        .unwrap();
        let mut lines = std::io::BufReader::new(child.stdout.take().unwrap()).lines();
        assert!(lines.any(|line| line.is_ok_and(|line| line == READY)));
        // Running: left alone.
        let state = start(&data);
        assert!(restore_beside(&state).kept.is_empty());
        drop(state);
        child.kill().unwrap();
        child.wait().unwrap();
        let (_state, restored) = taken(&data);
        assert_eq!(texts(&restored), [(None, "kept, then killed".to_owned())]);
    }

    /// Rough figures, not a check: how long keeping the 5 MB document
    /// takes in Rust (`keep`, the documents' lock, header, write, flush and
    /// move included), 20 times, the first of which also names the copy in
    /// the session; and a start restoring it, 20 times each way, timed
    /// apart:
    /// - as its file's unsaved text, as a tab of the last session comes
    ///   back: the session names the copy for the file, which is read and
    ///   compared with what it held when the text was kept;
    /// - untitled, with the session file gone and the copy marked loose,
    ///   so nothing vouches for it: it says which file it was kept for,
    ///   and that file isn't read.
    ///
    /// The kept text is the file's with a line typed after it, as unsaved
    /// text is: a copy that holds what its file does is removed at start,
    /// and brings nothing back (`document::open_same`), and one of
    /// another length is told from its file without the file being read.
    ///
    /// Each restore asserts which of the two it was, so a change in what
    /// the session vouches for fails here rather than changing what is
    /// timed. Run with `cargo test --release keeping_the_5_mb_document_takes
    /// -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn keeping_the_5_mb_document_takes() {
        use std::time::Instant;
        let dir = TempDir::new("keep-timing");
        let data = dir.0.join("data");
        let a = dir.0.join("a.md");
        let saved = five_mb("timing");
        fs::write(&a, &saved).unwrap();
        let text = format!("{saved}typed\r\n");
        let kept_for = shown(&fs::canonicalize(&a).unwrap());
        // The start's restore, after which the session names the copy.
        let state = start(&data);
        restore_now(&state);
        let id = open(&state, &a);
        let mut keeps = Vec::new();
        for edit in 1..=20 {
            let started = Instant::now();
            assert_eq!(keep_now(&state, id, edit, &text), Ok(true));
            keeps.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        drop(state);
        // Twenty starts, each restoring the one copy, which must come back
        // as `expected`: its path, its file's state and the file it says it
        // was kept for.
        let restores = |expected: (Option<String>, Option<FileState>, Option<String>)| {
            let mut restores = Vec::new();
            for _ in 0..20 {
                let started = Instant::now();
                let (state, restored) = taken(&data);
                restores.push(started.elapsed().as_secs_f64() * 1000.0);
                let [kept] = &restored.kept[..] else {
                    panic!("one kept tab, not {:?}", texts(&restored));
                };
                assert_eq!(
                    (kept.path.clone(), kept.file, kept.kept_for.clone()),
                    expected
                );
                assert_eq!(kept.contents.len(), text.len());
                assert!(restored.opened.is_empty() && restored.damaged.is_empty());
                drop(state);
            }
            restores
        };
        let bound = restores((kept_for.clone(), Some(FileState::Unchanged), None));
        // The session lost, and the copy loose, as a save stopped part way
        // leaves it: nothing vouches for it.
        fs::remove_file(data.join("config/session.json")).unwrap();
        let name = copies(&data).pop().unwrap();
        Unsaved::at(Some(data.join("unsaved")))
            .loosen(&name)
            .unwrap();
        let orphan = restores((None, None, kept_for));
        let figures = |mut ms: Vec<f64>| {
            ms.sort_by(f64::total_cmp);
            let p95 = ms[(ms.len() * 95).div_ceil(100) - 1];
            format!(
                "median {:.1} ms, p95 {:.1} ms, max {:.1} ms",
                ms[ms.len() / 2],
                p95,
                ms[ms.len() - 1]
            )
        };
        println!("keep, {} bytes, 20 times: {}", text.len(), figures(keeps));
        println!(
            "start and restore it as its file's unsaved text, the file read and compared, 20 times: {}",
            figures(bound)
        );
        println!(
            "start and restore it untitled, the session gone, the copy loose and the file not read, 20 times: {}",
            figures(orphan)
        );
    }
}
