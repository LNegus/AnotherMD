// Tests of the page loaded again (decided on 2026-11-24): page.rs's
// generations, session.rs's take-over, and keep.rs's and document.rs's
// handling of text a page sends as it goes or after it has gone. First
// fixed tests, each of one order that is hard to get right; then a
// randomized one, which checks the rules against thousands of orders of
// typing, keeps, saves, reloads and replies
// (`random_orders_lose_no_text_and_change_no_live_tab`).
//
// Each test drives Rust as the commands do, but with the page in the test:
// `start_page` is `Pages::start`, `restore_session` is `restore_when_idle`,
// `keep_unsaved` is `keep_or_late`, and Save is `save_or_late`.

use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::{Channel, InvokeResponseBody};

use crate::document::{
    CLOSED, CloseAs, Documents, Opened, TitleBar, forget_document, report_modified, show_tabs,
};
use crate::keep::tests::{
    Flush, fail_flushes, forget_unflushed_copies, restore_now, start, unflushed_copies,
};
use crate::keep::{FileState, copy_at, is_copy_name, keep_or_late};
use crate::page::{GONE, Page};
use crate::recovery::Recovery;
use crate::session::{Restored, restore_when_idle};
use crate::testing::{TempDir, listing};
use crate::unsaved::{Answered, Closing, Decision, Notice, Notices, answer};

/// A window whose title nothing looks at.
struct NoTitle;

impl TitleBar for NoTitle {
    fn show_title(&self, _: &str) {}
}

/// A page starts: its generation.
fn start_page(state: &Mutex<Documents>) -> u64 {
    state.lock().unwrap().pages.start()
}

/// Page `page` asks for the documents.
fn ask(state: &Mutex<Documents>, page: u64) -> Restored {
    restore_when_idle(state, Page(Some(page))).unwrap()
}

/// A page's channel for notices, which records the number of each close
/// request sent through it, in `sent`.
fn channel(sent: &Arc<Mutex<Vec<u64>>>) -> Channel<Notice> {
    let sent = Arc::clone(sent);
    Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            let notice: serde_json::Value = serde_json::from_str(&json).unwrap();
            if let Some(request) = notice["request"].as_u64() {
                sent.lock().unwrap().push(request);
            }
        }
        Ok(())
    })
}

/// A page's channel for notices, as `channel`, which fails once `alive` is
/// false: its page has gone.
fn page_channel(sent: &Arc<Mutex<Vec<u64>>>, alive: Arc<AtomicBool>) -> Channel<Notice> {
    let sent = Arc::clone(sent);
    Channel::new(move |body| {
        if !alive.load(Ordering::SeqCst) {
            return Err(tauri::Error::WebviewNotFound);
        }
        if let InvokeResponseBody::Json(json) = body {
            let notice: serde_json::Value = serde_json::from_str(&json).unwrap();
            if let Some(request) = notice["request"].as_u64() {
                sent.lock().unwrap().push(request);
            }
        }
        Ok(())
    })
}

/// Notices with a page listening (`channel`).
fn told(sent: &Arc<Mutex<Vec<u64>>>) -> Notices {
    let mut notices = Notices::default();
    notices.listen(channel(sent));
    notices
}

/// A page loads: its generation, and what its ask got.
fn load(state: &Mutex<Documents>) -> (u64, Restored) {
    let page = start_page(state);
    (page, ask(state, page))
}

fn keep(state: &Mutex<Documents>, id: u64, edit: u64, text: &str) -> Result<bool, String> {
    keep_or_late(state, id, edit, text.as_bytes(), false)
}

/// A keep the page sent as it went.
fn leave(state: &Mutex<Documents>, id: u64, edit: u64, text: &str) -> Result<bool, String> {
    keep_or_late(state, id, edit, text.as_bytes(), true)
}

fn save(state: &Mutex<Documents>, id: u64, text: &str, edit: u64) -> Result<(), String> {
    crate::document::save_or_late(&NoTitle, state, id, None, text, false, Some(edit))
        .map(|written| assert!(written.is_ok(), "{written:?}"))
}

fn tabs(state: &Mutex<Documents>, ids: &[u64], active: u64) {
    show_tabs(&NoTitle, state, ids.to_vec(), Some(active), &[]).unwrap();
}

/// Open `path` as page `page` does, from the open dialog: its id.
fn open(state: &Mutex<Documents>, page: u64, path: &Path) -> u64 {
    let mut documents = state.lock().unwrap();
    documents.for_page(Page(Some(page))).unwrap();
    crate::document::open_path(&mut documents, path.to_owned())
        .unwrap()
        .id()
        .unwrap()
}

/// New, as page `page` asks for it: its id.
fn new(state: &Mutex<Documents>, page: u64) -> u64 {
    let mut documents = state.lock().unwrap();
    documents.for_page(Page(Some(page))).unwrap();
    documents.add_untitled()
}

/// What each tab came back as, in tab order: its path (`None`: untitled),
/// its text, and whether it came back with unsaved text (kept), with what
/// became of its file.
fn back(restored: &Restored) -> Vec<(Option<String>, String, Option<Option<FileState>>)> {
    restored
        .tabs
        .iter()
        .map(|id| {
            if let Some(kept) = restored.kept.iter().find(|kept| kept.id == *id) {
                return (kept.path.clone(), kept.contents.clone(), Some(kept.file));
            }
            let opened = restored
                .opened
                .iter()
                .find(|o| o.id() == Some(*id))
                .unwrap();
            match opened {
                Opened::Opened { path, contents, .. } => {
                    (Some(path.clone()), contents.clone(), None)
                }
                Opened::AlreadyOpen { path, .. } => (Some(path.clone()), String::new(), None),
                Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
            }
        })
        .collect()
}

/// The id a tab came back as, by its file.
fn id_of(restored: &Restored, path: &Path) -> u64 {
    let shown = Some(path.display().to_string());
    let kept = restored.kept.iter().find(|kept| kept.path == shown);
    kept.map(|kept| kept.id).unwrap_or_else(|| {
        restored
            .opened
            .iter()
            .find(|opened| match opened {
                Opened::Opened { path, .. }
                | Opened::AlreadyOpen { path, .. }
                | Opened::Unreadable { path, .. } => Some(path) == shown.as_ref(),
            })
            .unwrap()
            .id()
            .unwrap()
    })
}

fn shown(path: &Path) -> Option<String> {
    Some(path.display().to_string())
}

/// Every copy in `data`'s folder: its name, whether it is marked bound,
/// the file its header names, and its text.
fn copies(data: &Path) -> Vec<(String, bool, Option<PathBuf>, String)> {
    let dir = data.join("unsaved");
    listing(&dir)
        .into_iter()
        .filter(|name| is_copy_name(name))
        .filter_map(|name| {
            let (bound, file, text) = copy_at(&dir.join(&name))?;
            Some((name, bound, file, String::from_utf8(text).unwrap()))
        })
        .collect()
}

/// The texts of the copies in `data`'s folder.
fn copy_texts(data: &Path) -> Vec<String> {
    copies(data).into_iter().map(|copy| copy.3).collect()
}

/// An app with its data in a folder of its own, and a folder for the
/// user's files.
fn app(name: &str) -> (TempDir, TempDir, Mutex<Documents>) {
    let data = TempDir::new(&format!("reload-{name}-data"));
    let files = TempDir::new(&format!("reload-{name}-files"));
    let state = start(&data.0);
    (data, files, state)
}

fn write(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
}

/// The first page of a run, which restores the last session: its
/// generation, and what it got.
fn first_page(state: &Mutex<Documents>) -> (u64, Restored) {
    let page = start_page(state);
    assert!(state.lock().unwrap().pages.take_over(Page(Some(page))));
    state.lock().unwrap().for_page(Page(Some(page))).unwrap();
    // The start takes the copies runs that have stopped left: with the
    // wait for their locks (keep.rs's tests).
    (page, restore_now(state))
}

#[test]
fn a_page_loaded_again_gets_every_tab_back_from_disk_under_new_ids() {
    let (data, files, state) = app("tabs");
    let [a, b] = ["a.md", "b.md"].map(|name| files.0.join(name));
    write(&a, "A\n");
    write(&b, "B\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    let b1 = open(&state, page, &b);
    let u1 = new(&state, page);
    let blank = new(&state, page);
    assert_eq!(keep(&state, b1, 1, "B typed\n"), Ok(true));
    assert_eq!(keep(&state, u1, 1, "untitled\n"), Ok(true));
    tabs(&state, &[b1, a1, u1, blank], a1);
    let session = fs::read(data.0.join("config/session.json")).unwrap();

    let (again, restored) = load(&state);
    assert!(restored.again && !restored.gone);
    assert_eq!(
        back(&restored),
        [
            (
                shown(&b),
                "B typed\n".into(),
                Some(Some(FileState::Unchanged))
            ),
            (shown(&a), "A\n".into(), None),
            (None, "untitled\n".into(), Some(None)),
        ],
        "the same tabs, in the same order; an empty untitled one has no text to bring back"
    );
    let a2 = id_of(&restored, &a);
    assert_eq!(restored.active_tab, Some(a2));
    assert_eq!(restored.active, Some(a2));
    // Under new ids, the new page's: the old ones name nothing.
    assert!(restored.tabs.iter().all(|id| *id > blank));
    for id in [a1, b1, u1, blank] {
        assert_eq!(
            report_modified(&NoTitle, &state, id, true, None),
            Err(CLOSED.into())
        );
    }
    let documents = state.lock().unwrap();
    assert!(
        restored
            .tabs
            .iter()
            .all(|id| documents.page_of(*id) == Some(again))
    );
    drop(documents);
    // Nothing was written to the user's files, and the session is as it was.
    assert_eq!(fs::read_to_string(&a).unwrap(), "A\n");
    assert_eq!(fs::read_to_string(&b).unwrap(), "B\n");
    assert_eq!(
        fs::read(data.0.join("config/session.json")).unwrap(),
        session
    );
    // The new ids keep, as any page's do.
    let b2 = id_of(&restored, &b);
    assert_eq!(keep(&state, b2, 1, "B typed again\n"), Ok(true));
    assert!(copy_texts(&data.0).contains(&"B typed again\n".to_owned()));
}

/// The ids each tab that came back had (`Restored::previous`), by which
/// the page loaded again finishes the closes the page before it had on
/// their way: every id its document had under pages that have
/// gone, through any number of pages that went before their reply reached
/// them, and nothing for what a take-over didn't bring back. A close from
/// the page that went, reaching Rust after the take-over, closes nothing.
#[test]
fn each_tab_that_comes_back_says_every_id_its_document_had() {
    let (data, files, state) = app("previous");
    let [a, b, c, d] = ["a.md", "b.md", "c.md", "d.md"].map(|name| files.0.join(name));
    for (path, text) in [(&a, "A\n"), (&b, "B\n"), (&c, "C\n"), (&d, "D\n")] {
        write(path, text);
    }
    let (page, restored) = first_page(&state);
    assert!(
        restored.previous.is_empty(),
        "a start brings nothing back from a page"
    );
    let a1 = open(&state, page, &a);
    let b1 = open(&state, page, &b);
    let c1 = open(&state, page, &c);
    let u1 = new(&state, page);
    let blank = new(&state, page);
    assert_eq!(keep(&state, b1, 1, "B typed\n"), Ok(true));
    assert_eq!(keep(&state, u1, 1, "untitled\n"), Ok(true));
    tabs(&state, &[a1, b1, c1, u1, blank], a1);
    // c's close reaches Rust before the page goes: it closes, and doesn't
    // come back.
    assert_eq!(
        forget_document(&NoTitle, &state, c1, CloseAs::Unchanged("C\n".into())),
        Ok(true)
    );

    let (second, restored) = load(&state);
    let [a2, b2] = [&a, &b].map(|path| id_of(&restored, path));
    let u2 = restored
        .kept
        .iter()
        .find(|kept| kept.path.is_none())
        .unwrap()
        .id;
    let was = |restored: &Restored| -> Vec<(u64, Vec<u64>)> {
        restored
            .previous
            .iter()
            .map(|previous| (previous.id, previous.was.clone()))
            .collect()
    };
    assert_eq!(
        was(&restored),
        [(a2, vec![a1]), (b2, vec![b1]), (u2, vec![u1])],
        "in tab order; neither the closed tab nor the empty one, which didn't come back"
    );
    // The first page's close of b, arriving now, closes nothing: not b, nor
    // anything else.
    for (id, how) in [
        (b1, CloseAs::Discard),
        (a1, CloseAs::Unchanged("A\n".into())),
    ] {
        let refused = forget_document(&NoTitle, &state, id, how).unwrap_err();
        assert!(refused.contains("isn't open"), "{refused}");
    }
    let documents = state.lock().unwrap();
    assert!(
        [a2, b2, u2]
            .iter()
            .all(|id| documents.page_of(*id) == Some(second))
    );
    drop(documents);
    assert!(copy_texts(&data.0).contains(&"B typed\n".to_owned()));

    // The second page opens d. The third page takes over, and goes before
    // its reply reaches it; the fourth gets every id, oldest first: d's
    // from the second page's on.
    let d2 = open(&state, second, &d);
    tabs(&state, &[a2, b2, u2, d2], b2);
    let (_, lost) = load(&state);
    let [a3, b3, d3] = [&a, &b, &d].map(|path| id_of(&lost, path));
    let u3 = lost
        .kept
        .iter()
        .find(|kept| kept.path.is_none())
        .unwrap()
        .id;
    let (_, restored) = load(&state);
    let [a4, b4, d4] = [&a, &b, &d].map(|path| id_of(&restored, path));
    let u4 = restored
        .kept
        .iter()
        .find(|kept| kept.path.is_none())
        .unwrap()
        .id;
    assert_eq!(
        was(&restored),
        [
            (a4, vec![a1, a2, a3]),
            (b4, vec![b1, b2, b3]),
            (u4, vec![u1, u2, u3]),
            (d4, vec![d2, d3]),
        ]
    );
    assert_eq!(fs::read_to_string(&b).unwrap(), "B\n");
}

/// Text Rust holds, as no keep could write it (a full disk), comes back in
/// a tab of its own, and that tab says the ids of the document the text was
/// held for too, so the page loaded again can finish a close the page that
/// went had on its way for it: an untitled draft's, which has no file and
/// no copy to come back from, and a file's, whose file's tab comes back as
/// well. Through a second reload, before the first one's reply arrived.
#[test]
fn a_tab_of_held_text_says_every_id_its_document_had() {
    let (_data, files, state) = app("previous-held");
    let b = files.0.join("b.md");
    write(&b, "B\n");
    let (page, _) = first_page(&state);
    let b1 = open(&state, page, &b);
    let draft1 = new(&state, page);
    tabs(&state, &[b1, draft1], draft1);
    assert_eq!(keep(&state, b1, 1, "B typed\n"), Ok(true));
    // From here on, the disk takes no copy.
    fail_flushes(Flush::Copies, &[], true);
    assert!(keep(&state, b1, 2, "B typed more\n").is_err());
    assert!(keep(&state, draft1, 1, "draft\n").is_err());

    let was = |restored: &Restored| -> Vec<(u64, Vec<u64>)> {
        restored
            .previous
            .iter()
            .map(|previous| (previous.id, previous.was.clone()))
            .collect()
    };
    let held_id = |restored: &Restored, text: &str| {
        let kept = restored.kept.iter().find(|kept| kept.contents == text);
        let kept = kept.unwrap();
        assert!(kept.held, "{kept:?}");
        kept.id
    };
    let (_, restored) = load(&state);
    let b2 = id_of(&restored, &b);
    let b_held2 = held_id(&restored, "B typed more\n");
    let draft2 = held_id(&restored, "draft\n");
    assert_eq!(
        was(&restored),
        [(b2, vec![b1]), (b_held2, vec![b1]), (draft2, vec![draft1])],
        "the file's tab, then the held text's, after the rest"
    );
    // The first page's Don't Save of the draft, arriving now, closes
    // nothing.
    let refused = forget_document(&NoTitle, &state, draft1, CloseAs::Discard).unwrap_err();
    assert!(refused.contains("isn't open"), "{refused}");
    assert_eq!(state.lock().unwrap().held_texts().len(), 2);

    // The page loaded again goes before its reply reaches it: the next one
    // gets every id, oldest first.
    let (_, restored) = load(&state);
    let b3 = id_of(&restored, &b);
    let b_held3 = held_id(&restored, "B typed more\n");
    let draft3 = held_id(&restored, "draft\n");
    assert_eq!(
        was(&restored),
        [
            (b3, vec![b1, b2]),
            (b_held3, vec![b1, b_held2]),
            (draft3, vec![draft1, draft2]),
        ]
    );
    // Which finishes the close, as the page that went noted it: the held
    // draft goes, as Don't Save had it, and nothing else does.
    assert_eq!(
        forget_document(&NoTitle, &state, draft3, CloseAs::Discard),
        Ok(true)
    );
    assert_eq!(
        state.lock().unwrap().held_texts(),
        [b"B typed more\n".to_vec()]
    );
    assert_eq!(fs::read_to_string(&b).unwrap(), "B\n");
    fail_flushes(Flush::Copies, &[], false);
}

/// A case seen on 2026-11-19: a 4 MB file, typed in, kept, the page
/// loaded again, then opened again from the recent files, then the app
/// started again. The text comes back each time.
#[test]
fn a_4_mb_file_comes_back_through_a_reload_an_open_and_a_restart() {
    let (data, files, state) = app("four-mb");
    let todo = files.0.join("TODO.md");
    let original = "- [ ] item\n".repeat(400_000);
    write(&todo, &original);
    let typed = format!("{original}- [ ] typed after the pause\n");
    let (page, _) = first_page(&state);
    let id = open(&state, page, &todo);
    tabs(&state, &[id], id);
    assert_eq!(keep(&state, id, 1, &typed), Ok(true));
    let (again, restored) = load(&state);
    assert_eq!(
        back(&restored),
        [(
            shown(&todo),
            typed.clone(),
            Some(Some(FileState::Unchanged))
        )]
    );
    let back_id = id_of(&restored, &todo);
    // Open Recent on it: the tab that came back, read again from nothing.
    {
        let mut documents = state.lock().unwrap();
        documents.for_page(Page(Some(again))).unwrap();
        let opened = crate::recent::open_entry(&mut documents, &todo.display().to_string());
        assert!(matches!(opened, Ok(Opened::AlreadyOpen { id, .. }) if id == back_id));
    }
    tabs(&state, &[back_id], back_id);
    // And a restart brings it back again.
    drop(state);
    let state = start(&data.0);
    let (_, restored) = first_page(&state);
    assert_eq!(
        back(&restored),
        [(shown(&todo), typed, Some(Some(FileState::Unchanged)))]
    );
    assert_eq!(fs::read_to_string(&todo).unwrap(), original);
}

/// The text the page had as it went comes back, whether or not it had been
/// kept, whether or not a keep of it had failed, and with nothing unsaved,
/// from a file deleted before any check saw it.
#[test]
fn the_text_sent_as_the_page_went_comes_back_saved_or_not() {
    let (data, files, state) = app("leaving");
    let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| files.0.join(name));
    write(&a, "A\n");
    write(&b, "B\n");
    write(&c, "C\n");
    let (page, _) = first_page(&state);
    let [a1, b1, c1] = [&a, &b, &c].map(|path| open(&state, page, path));
    tabs(&state, &[a1, b1, c1], b1);
    // a: ` one` kept, ` two` within the pause.
    assert_eq!(keep(&state, a1, 1, "A one\n"), Ok(true));
    // b: a keep that failed, with nothing typed since.
    fail_flushes(Flush::Copies, &[true], false);
    assert!(keep(&state, b1, 1, "B typed\n").is_err());
    // c: nothing unsaved, and its file deleted before any check.
    fs::remove_file(&c).unwrap();
    // The page goes.
    assert_eq!(leave(&state, a1, 2, "A one two\n"), Ok(true));
    assert_eq!(leave(&state, b1, 1, "B typed\n"), Ok(true));
    assert_eq!(leave(&state, c1, 0, "C\n"), Ok(true));
    let (_, restored) = load(&state);
    assert_eq!(
        back(&restored),
        [
            (
                shown(&a),
                "A one two\n".into(),
                Some(Some(FileState::Unchanged))
            ),
            (
                shown(&b),
                "B typed\n".into(),
                Some(Some(FileState::Unchanged))
            ),
            (shown(&c), "C\n".into(), Some(Some(FileState::Gone))),
        ]
    );
    // A tab with nothing unsaved whose file is there comes back from it,
    // keeping its copy, which a save, a close or the next start settles.
    write(&c, "C\n");
    let c2 = id_of(&restored, &c);
    tabs(&state, &restored.tabs, c2);
    let (_, restored) = load(&state);
    assert_eq!(back(&restored)[2], (shown(&c), "C\n".into(), None));
    let c3 = id_of(&restored, &c);
    assert!(forget_document(&NoTitle, &state, c3, CloseAs::Unchanged("C\n".into())).unwrap());
    assert!(!copy_texts(&data.0).contains(&"C\n".to_owned()));
}

/// Rule 1: text Rust holds because no keep could write it is written to
/// its copy before a page loaded again gets its reply; and if it still
/// can't be, Rust holds it on, and writes it in a Recovered copy once it
/// can, which the next start brings back.
#[test]
fn text_no_keep_could_write_is_written_before_the_reply_or_later_never_dropped() {
    let (data, files, state) = app("held");
    let [a, b] = ["a.md", "b.md"].map(|name| files.0.join(name));
    write(&a, "A\n");
    write(&b, "B\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    let b1 = open(&state, page, &b);
    tabs(&state, &[a1, b1], a1);
    // Every keep of a fails, the one sent as the page went included.
    fail_flushes(Flush::Copies, &[true, true], false);
    assert!(keep(&state, a1, 1, "A one\n").is_err());
    assert!(leave(&state, a1, 2, "A one two\n").is_err());
    assert_eq!(
        state.lock().unwrap().held_texts(),
        [b"A one two\n".to_vec()]
    );
    // The disk takes writes again by the take-over: written first.
    let (_, restored) = load(&state);
    assert_eq!(
        back(&restored)[0],
        (
            shown(&a),
            "A one two\n".into(),
            Some(Some(FileState::Unchanged))
        )
    );
    assert!(state.lock().unwrap().held_texts().is_empty());

    // Now it fails at the take-over too: the text comes back all the same,
    // in a Recovered tab of its own after the rest, marked as on no disk,
    // and Rust holds it on in that document: never for no page, which a
    // close could lose.
    let b2 = id_of(&restored, &b);
    fail_flushes(Flush::Copies, &[true, true], false);
    assert!(leave(&state, b2, 1, "B lost?\n").is_err());
    let (page, restored) = load(&state);
    assert_eq!(back(&restored)[1], (shown(&b), "B\n".into(), None));
    assert_eq!(back(&restored)[2], (None, "B lost?\n".into(), Some(None)));
    let held = restored.kept.iter().find(|k| k.contents == "B lost?\n");
    let held = held.unwrap();
    assert!(held.held);
    assert_eq!(held.kept_for, shown(&b));
    assert_eq!(state.lock().unwrap().page_of(held.id), Some(page));
    assert_eq!(state.lock().unwrap().held_texts(), [b"B lost?\n".to_vec()]);
    // Another document's keep doesn't write it: only a keep of its own, as
    // the page sends for a tab whose text no copy has, once it can.
    tabs(&state, &restored.tabs, held.id);
    let a3 = id_of(&restored, &a);
    assert_eq!(keep(&state, a3, 1, "A one two three\n"), Ok(true));
    assert_eq!(state.lock().unwrap().held_texts(), [b"B lost?\n".to_vec()]);
    assert_eq!(keep(&state, held.id, 1, "B lost?\n"), Ok(true));
    assert!(state.lock().unwrap().held_texts().is_empty());
    // The next start brings it back, as the untitled tab's.
    drop(state);
    let state = start(&data.0);
    let (_, restored) = first_page(&state);
    assert!(restored.kept.iter().any(|k| k.contents == "B lost?\n"));
    assert_eq!(fs::read_to_string(&b).unwrap(), "B\n");
}

/// An untitled draft whose every keep fails (a full disk), the page loaded
/// again, then the window closed while writes still fail. The draft comes
/// back in a tab of the new page, as text on no disk, which the page asks
/// about as the window closes; and Rust never closes on an answer that
/// would lose it unasked: before the page has the tab, or from a page that
/// has gone since.
#[test]
fn a_draft_no_keep_could_write_comes_back_in_a_tab_and_a_close_asks() {
    let (_data, _files, state) = app("draft");
    let (page, _) = first_page(&state);
    let draft = new(&state, page);
    tabs(&state, &[draft], draft);
    fail_flushes(Flush::Copies, &[], true);
    assert!(keep(&state, draft, 1, "draft\n").is_err());
    assert!(leave(&state, draft, 1, "draft\n").is_err());
    let (again, restored) = load(&state);
    assert_eq!(back(&restored), [(None, "draft\n".into(), Some(None))]);
    let kept = &restored.kept[0];
    assert!(kept.held && kept.kept_for.is_none());
    assert_eq!(state.lock().unwrap().held_texts(), [b"draft\n".to_vec()]);

    // A close request, told to the new page.
    let sent = Arc::default();
    let notices = told(&sent);
    let closing = Mutex::new(Closing::default());
    let request = |closing: &Mutex<Closing>| {
        let decision = closing.lock().unwrap().request(&notices, true);
        assert_eq!(decision, Decision::Webview);
        *sent.lock().unwrap().last().unwrap()
    };
    let destroyed = Cell::new(0);
    let destroy = |_: &Documents| destroyed.set(destroyed.get() + 1);
    // A page that answers before it has the tab (the reply is on its way,
    // say) gives its tabs first, as it does before it answers to close
    // (src/document.ts): none shows the draft, so the answer asks instead,
    // naming it.
    show_tabs(&NoTitle, &state, Vec::new(), None, &[]).unwrap();
    let asked = request(&closing);
    let answered = answer(&state, &closing, Page(Some(again)), asked, true, destroy);
    assert_eq!(answered, Ok(Answered::Ask(vec!["Untitled".into()])));
    assert_eq!(destroyed.get(), 0);
    // With its tab, the page asks about it itself: its keep fails, and
    // Cancel answers no.
    tabs(&state, &restored.tabs, kept.id);
    assert!(keep(&state, kept.id, 1, "draft\n").is_err());
    let asked = request(&closing);
    let answered = answer(&state, &closing, Page(Some(again)), asked, false, destroy);
    assert_eq!(answered, Ok(Answered::Stays));
    assert_eq!(state.lock().unwrap().held_texts(), [b"draft\n".to_vec()]);
    // An answer from the page that went before, however late, is refused.
    let asked = request(&closing);
    let answered = answer(&state, &closing, Page(Some(page)), asked, true, destroy);
    assert_eq!(answered, Err(GONE.into()));
    assert_eq!(destroyed.get(), 0);
    // Don't Save drops it, and only then does the window close.
    report_modified(&NoTitle, &state, kept.id, true, Some(1)).unwrap();
    assert!(state.lock().unwrap().held_texts().is_empty());
    let answered = answer(&state, &closing, Page(Some(again)), asked, true, destroy);
    assert_eq!(answered, Ok(Answered::Closed(())));
    assert_eq!(destroyed.get(), 1);
}

/// Rule 2: text that reaches Rust after its page has gone, and after the
/// page loaded since took the documents over, is kept in a Recovered copy
/// of its own if it is newer than what that page got back: never in the
/// user's file, nor in the copy the live tab has. Here, a final keep
/// delayed past the take-over, and an unload keep delivered late.
#[test]
fn late_text_from_a_gone_page_goes_to_a_recovered_copy_and_nowhere_else() {
    let (data, files, state) = app("late");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    tabs(&state, &[a1], a1);
    assert_eq!(keep(&state, a1, 1, "A one\n"), Ok(true));
    // ` two` is on its way as the page goes, and arrives late.
    let (_, restored) = load(&state);
    assert_eq!(
        back(&restored),
        [(
            shown(&a),
            "A one\n".into(),
            Some(Some(FileState::Unchanged))
        )]
    );
    let a2 = id_of(&restored, &a);
    tabs(&state, &[a2], a2);
    assert_eq!(keep(&state, a2, 1, "A one, again\n"), Ok(true));
    let live_copy = state.lock().unwrap().copy_of(a2).unwrap();
    let before = copies(&data.0);
    assert_eq!(leave(&state, a1, 2, "A one two\n"), Ok(true));
    let after = copies(&data.0);
    let new: Vec<_> = after.iter().filter(|copy| !before.contains(copy)).collect();
    assert_eq!(new.len(), 1);
    let (name, bound, file, text) = new[0];
    assert_ne!(*name, live_copy);
    assert!(!bound);
    assert_eq!(file.as_deref(), Some(a.as_path()));
    assert_eq!(text, "A one two\n");
    // The live tab's copy and the file are as they were.
    assert!(after.contains(before.iter().find(|c| c.0 == live_copy).unwrap()));
    assert_eq!(fs::read_to_string(&a).unwrap(), "A\n");
    // Later text replaces it there; text no newer than what the page got
    // back, or than it, keeps nothing.
    assert_eq!(leave(&state, a1, 3, "A one two three\n"), Ok(true));
    assert_eq!(keep(&state, a1, 3, "A one two three\n"), Ok(false));
    assert_eq!(keep(&state, a1, 1, "A one\n"), Ok(false));
    let texts = copy_texts(&data.0);
    assert!(texts.contains(&"A one two three\n".to_owned()));
    assert!(!texts.contains(&"A one two\n".to_owned()));
    // A late Save writes nothing to the file, and keeps its text the same
    // way.
    assert!(
        save(&state, a1, "A saved late\n", 4)
            .unwrap_err()
            .contains(GONE)
    );
    assert_eq!(fs::read_to_string(&a).unwrap(), "A\n");
    assert!(copy_texts(&data.0).contains(&"A saved late\n".to_owned()));
    // The live page's tab is as it was, and keeps.
    assert_eq!(state.lock().unwrap().copy_of(a2), Some(live_copy));
    assert_eq!(keep(&state, a2, 2, "A one, again and again\n"), Ok(true));
    let troubles = std::mem::take(&mut state.lock().unwrap().troubles);
    assert!(
        troubles
            .iter()
            .any(|t| t.contains("only after the page loaded again"))
    );
    // The next start brings the late text back, in a Recovered tab.
    tabs(&state, &[a2], a2);
    drop(state);
    let state = start(&data.0);
    let (_, restored) = first_page(&state);
    assert!(
        restored
            .kept
            .iter()
            .any(|k| k.contents == "A saved late\n" && k.kept_for == shown(&a))
    );
    assert!(
        restored
            .kept
            .iter()
            .any(|k| k.contents == "A one, again and again\n")
    );
}

/// A keep that reaches Rust late for a document the user closed with
/// Don't Save, before the page went, keeps nothing: its text wasn't
/// wanted.
#[test]
fn a_late_keep_for_a_document_the_user_closed_keeps_nothing() {
    let (data, files, state) = app("closed");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    assert_eq!(keep(&state, a1, 1, "A typed\n"), Ok(true));
    assert!(forget_document(&NoTitle, &state, a1, CloseAs::Discard).unwrap());
    load(&state);
    assert_eq!(keep(&state, a1, 2, "A typed more\n"), Err(CLOSED.into()));
    assert!(copies(&data.0).is_empty());
}

/// An ask from a page that has gone, reaching Rust after the page there now
/// has taken the documents over and typed, gets nothing, and changes
/// nothing: no id is renumbered, nothing closes, and the live page's keeps
/// go on. Nor does a late `start_page`.
#[test]
fn an_ask_from_a_gone_page_changes_nothing_however_late() {
    let (data, files, state) = app("late-ask");
    let a = files.0.join("a.md");
    write(&a, "Original A\n");
    let session = crate::session::Record::of([(Some(a.as_path()), None, true)]);
    fs::create_dir_all(data.0.join("config")).unwrap();
    fs::write(
        data.0.join("config/session.json"),
        serde_json::to_vec(&session).unwrap(),
    )
    .unwrap();
    let state = {
        drop(state);
        start(&data.0)
    };
    // Page 1's start is on its way, and its ask with it.
    let one = start_page(&state);
    // Page 2 loads, restores and types.
    let (two, restored) = load(&state);
    let a2 = id_of(&restored, &a);
    tabs(&state, &[a2], a2);
    assert_eq!(keep(&state, a2, 1, "Original A typed\n"), Ok(true));
    let ids = state.lock().unwrap().ids();
    // Page 1's ask arrives.
    let late = ask(&state, one);
    assert!(late.gone);
    assert!(late.tabs.is_empty());
    assert_eq!(state.lock().unwrap().ids(), ids);
    assert_eq!(keep(&state, a2, 2, "Original A typed more\n"), Ok(true));
    // A late start uses up a number; its page never asks.
    let three = start_page(&state);
    assert!(three > two);
    assert_eq!(state.lock().unwrap().pages.live(), Some(two));
    assert_eq!(keep(&state, a2, 3, "Original A typed again\n"), Ok(true));
    // Page 3 takes over from page 2, and page 2's ask, late again, gets
    // nothing.
    let (_, restored) = load(&state);
    assert_eq!(
        back(&restored),
        [(
            shown(&a),
            "Original A typed again\n".into(),
            Some(Some(FileState::Unchanged))
        )]
    );
    assert!(ask(&state, two).gone);
    assert_eq!(fs::read_to_string(&a).unwrap(), "Original A\n");
}

/// What a page that has gone asks for that would change what the live page
/// has is refused: its tabs, New, an open, the recently closed, a recovery
/// copy and the checks for outside changes.
#[test]
fn a_gone_page_changes_none_of_the_live_pages_state() {
    let (_data, files, state) = app("fenced");
    let [a, b] = ["a.md", "b.md"].map(|name| files.0.join(name));
    write(&a, "A\n");
    write(&b, "B\n");
    let (one, _) = first_page(&state);
    let a1 = open(&state, one, &a);
    tabs(&state, &[a1], a1);
    let (two, restored) = load(&state);
    let a2 = id_of(&restored, &a);
    tabs(&state, &[a2], a2);
    let mut documents = state.lock().unwrap();
    let gone = Page(Some(one));
    assert_eq!(documents.for_page(gone), Err(GONE.into()));
    assert_eq!(documents.for_page(Page(None)), Err(GONE.into()));
    assert_eq!(documents.for_page(Page(Some(two))), Ok(()));
    assert_eq!(documents.tabs(), (&[a2][..], Some(a2)));
    drop(documents);
    // The checks: page 1's looks at nothing, and tells nothing.
    fs::write(&a, "A, changed outside\n").unwrap();
    let checking = crate::watch::Checking::default();
    let read = |path: &Path| fs::read(path);
    assert_eq!(
        crate::watch::check_for(&state, &checking, Some(gone), read),
        Err(GONE.into())
    );
    let told = crate::watch::check_for(&state, &checking, Some(Page(Some(two))), read).unwrap();
    assert_eq!(told.len(), 1, "page 1 used up no change: {told:?}");
}

/// A page that goes before its reply reaches it leaves the text where the
/// next page finds it, through any number of such pages: a clean file
/// deleted before the first reload, or after it, and a keep sent as the
/// page went that failed.
#[test]
fn a_reply_that_never_reaches_its_page_leaves_the_text_for_the_next() {
    let (data, files, state) = app("lost-reply");
    let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| files.0.join(name));
    write(&a, "Original A\n");
    write(&b, "Original B\n");
    write(&c, "Original C\n");
    let (page, _) = first_page(&state);
    let [a1, b1, c1] = [&a, &b, &c].map(|path| open(&state, page, path));
    tabs(&state, &[a1, b1, c1], a1);
    assert_eq!(keep(&state, b1, 1, "Original B one\n"), Ok(true));
    // a's file is deleted before any check; the page goes.
    fs::remove_file(&a).unwrap();
    assert_eq!(leave(&state, a1, 0, "Original A\n"), Ok(true));
    fail_flushes(Flush::Copies, &[true], false);
    assert!(leave(&state, b1, 2, "Original B one two\n").is_err());
    assert_eq!(leave(&state, c1, 0, "Original C\n"), Ok(true));
    // Page 2 takes over, and goes before its reply reaches it: it sends
    // nothing. Then c's file is deleted.
    let (_, lost) = load(&state);
    assert_eq!(lost.tabs.len(), 3);
    fs::remove_file(&c).unwrap();
    // Pages 3 and 4 go the same way; page 5 gets its reply.
    load(&state);
    load(&state);
    let (_, restored) = load(&state);
    assert_eq!(
        back(&restored),
        [
            (
                shown(&a),
                "Original A\n".into(),
                Some(Some(FileState::Gone))
            ),
            (
                shown(&b),
                "Original B one two\n".into(),
                Some(Some(FileState::Unchanged))
            ),
            (
                shown(&c),
                "Original C\n".into(),
                Some(Some(FileState::Gone))
            ),
        ]
    );
    let _ = data;
}

/// A page loaded again while the start still asked about the recovery
/// copies takes over what the page before it had opened by then (a copy
/// restored into its file), restores the last session too, and leaves what
/// it opened itself as it is.
#[test]
fn a_reload_during_the_starts_questions_keeps_what_was_opened_and_the_session() {
    let (data, files, _) = app("startup");
    let [a, b, s] = ["a.md", "b.md", "s.md"].map(|name| files.0.join(name));
    write(&a, "A now\n");
    write(&b, "B now\n");
    write(&s, "S\n");
    let session = crate::session::Record::of([(Some(s.as_path()), None, true)]);
    fs::create_dir_all(data.0.join("config")).unwrap();
    fs::write(
        data.0.join("config/session.json"),
        serde_json::to_vec(&session).unwrap(),
    )
    .unwrap();
    let recovery = Recovery::at(Some(data.0.join("recovery")));
    recovery.keep(&a, b"A before\n").unwrap();
    recovery.keep(&b, b"B before\n").unwrap();
    let state = start(&data.0);
    let one = start_page(&state);
    let offers = {
        let mut documents = state.lock().unwrap();
        documents.for_page(Page(Some(one))).unwrap();
        crate::document::start_offers(&mut documents).unwrap()
    };
    assert_eq!(offers.len(), 2);
    let offer_of = |path: &Path| {
        let canonical = fs::canonicalize(path).unwrap().display().to_string();
        offers.iter().find(|o| o.path == canonical).unwrap().id
    };
    // Page 1 restores a's copy, and goes with b's still asked about.
    {
        let mut documents = state.lock().unwrap();
        documents.for_page(Page(Some(one))).unwrap();
        crate::document::answer_offer(&mut documents, offer_of(&a), true).unwrap();
    }
    assert_eq!(fs::read_to_string(&a).unwrap(), "A before\n");
    // Page 2 asks about b again, and restores it, before it asks for the
    // documents.
    let two = start_page(&state);
    let b2 = {
        let mut documents = state.lock().unwrap();
        documents.for_page(Page(Some(two))).unwrap();
        assert_eq!(
            crate::document::start_offers(&mut documents).unwrap().len(),
            1
        );
        crate::document::answer_offer(&mut documents, offer_of(&b), true)
            .unwrap()
            .unwrap()
            .id()
            .unwrap()
    };
    let restored = ask(&state, two);
    assert_eq!(
        back(&restored),
        [
            (shown(&s), "S\n".into(), None),
            (shown(&a), "A before\n".into(), None),
        ],
        "the session's tab, then the copy page 1 restored"
    );
    assert!(!restored.tabs.contains(&b2), "page 2's own is as it was");
    assert_eq!(state.lock().unwrap().page_of(b2), Some(two));
    // No recovery copy is offered again once the session is back.
    let mut documents = state.lock().unwrap();
    assert!(
        crate::document::start_offers(&mut documents)
            .unwrap()
            .is_empty()
    );
}

/// A take-over waits for a keep the page that went sent, that holds its
/// document's turn (a slow drive), and brings its text back; of two pages
/// loaded while it waits, only the newer takes the documents over.
#[test]
fn a_take_over_waits_for_the_gone_pages_keeps_and_only_the_newest_takes_over() {
    let (_data, files, state) = app("waits");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    tabs(&state, &[a1], a1);
    let state = &state;
    std::thread::scope(|scope| {
        // A keep of a1 holds its turn, as on a slow drive.
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let (locked, is_locked) = std::sync::mpsc::channel::<()>();
        let holder = scope.spawn(move || {
            let turn = state.lock().unwrap().turn(a1).unwrap();
            let _held = turn.lock().unwrap();
            locked.send(()).unwrap();
            wait.recv().unwrap();
        });
        is_locked.recv().unwrap();
        let keeping = scope.spawn(move || leave(state, a1, 1, "A typed\n"));
        std::thread::sleep(std::time::Duration::from_millis(50));
        let two = start_page(state);
        let asking = scope.spawn(move || ask(state, two));
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!asking.is_finished(), "page 2 waits for the keep");
        let three = start_page(state);
        let newer = scope.spawn(move || ask(state, three));
        assert!(
            asking.join().unwrap().gone,
            "page 2 gives up once page 3 asks"
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!newer.is_finished(), "page 3 waits for the keep");
        release.send(()).unwrap();
        holder.join().unwrap();
        assert_eq!(keeping.join().unwrap(), Ok(true));
        let restored = newer.join().unwrap();
        assert_eq!(
            back(&restored),
            [(
                shown(&a),
                "A typed\n".into(),
                Some(Some(FileState::Unchanged))
            )]
        );
    });
}

/// Closing a document no tab shows never removes its copy.
#[test]
fn closing_a_document_no_tab_shows_never_removes_its_copy() {
    let (data, files, state) = app("leave-close");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    assert_eq!(keep(&state, a1, 1, "A typed\n"), Ok(true));
    assert!(forget_document(&NoTitle, &state, a1, CloseAs::Leave).unwrap());
    assert_eq!(copy_texts(&data.0), ["A typed\n"]);
}

/// Text that reaches Rust after its page has gone, which no Recovered copy
/// can take (the disk is full), is held for no document. A close never
/// drops it unasked: with no page to tell and no document open, Rust asks;
/// a page that answers to close gets Rust's question instead. And the next
/// page to take over gets it back, in a tab of its own: never held for no
/// page.
#[test]
fn late_text_no_copy_could_take_stops_a_close_and_comes_back_in_a_tab() {
    let (_data, files, state) = app("late-held");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (first, _) = first_page(&state);
    let a1 = open(&state, first, &a);
    tabs(&state, &[a1], a1);
    // The page goes; what it sent as it went is on its way, and the disk
    // fills up before it arrives.
    let (second, restored) = load(&state);
    let a2 = id_of(&restored, &a);
    fail_flushes(Flush::Copies, &[], true);
    assert!(leave(&state, a1, 1, "A late\n").is_err());
    assert_eq!(state.lock().unwrap().held_texts(), [b"A late\n".to_vec()]);
    // Page 2 closes its tab: no document is open, but Rust holds text.
    assert!(forget_document(&NoTitle, &state, a2, CloseAs::Unchanged("A\n".into())).unwrap());
    assert!(state.lock().unwrap().ids().is_empty());
    assert!(!state.lock().unwrap().is_empty());
    let mut notices = Notices::default();
    let closing = Mutex::new(Closing::default());
    assert_eq!(
        closing.lock().unwrap().request(&notices, true),
        Decision::Here
    );
    // Page 2 listens, and answers to close, as it has nothing unsaved.
    let sent = Arc::default();
    notices.listen(channel(&sent));
    assert_eq!(
        closing.lock().unwrap().request(&notices, true),
        Decision::Webview
    );
    let asked = *sent.lock().unwrap().last().unwrap();
    show_tabs(&NoTitle, &state, Vec::new(), None, &[]).unwrap();
    let never = |_: &Documents| panic!("the window closed");
    let answered = answer(&state, &closing, Page(Some(second)), asked, true, never);
    assert_eq!(answered, Ok(Answered::Ask(vec![a.display().to_string()])));
    assert_eq!(state.lock().unwrap().held_texts(), [b"A late\n".to_vec()]);
    // The next page to take over gets it back, in a Recovered tab for a.
    let (third, restored) = load(&state);
    assert_eq!(back(&restored), [(None, "A late\n".into(), Some(None))]);
    let held = &restored.kept[0];
    assert!(held.held);
    assert_eq!(held.kept_for, shown(&a));
    assert_eq!(state.lock().unwrap().page_of(held.id), Some(third));
    assert_eq!(state.lock().unwrap().held_texts(), [b"A late\n".to_vec()]);
    fail_flushes(Flush::Copies, &[], false);
}

/// Rule 2: page 1 is told of a request to close the window, and page 2
/// loads and takes over between page 1's check and its answer. The check,
/// the answer and the close are one hold of the documents' lock
/// (unsaved.rs, `answer`), so a take-over is wholly before them, and the
/// answer is refused, or wholly after the window has gone. And an answer
/// from page 1 while page 2 has a document of its own, before it takes
/// over, asks instead of closing.
#[test]
fn an_answer_from_a_gone_page_never_closes_the_page_loaded_since() {
    let (_data, files, state) = app("close-race");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (first, _) = first_page(&state);
    let a1 = open(&state, first, &a);
    tabs(&state, &[a1], a1);
    let sent = Arc::default();
    let mut notices = told(&sent);
    let closing = Mutex::new(Closing::default());
    let request = |closing: &Mutex<Closing>, notices: &Notices| {
        assert_eq!(
            closing.lock().unwrap().request(notices, true),
            Decision::Webview
        );
        *sent.lock().unwrap().last().unwrap()
    };
    let never = |_: &Documents| panic!("the window closed");

    // Page 2 starts, and opens a draft before it takes over: page 1's
    // answer to close asks instead, naming it.
    let asked = request(&closing, &notices);
    let second = start_page(&state);
    let draft = new(&state, second);
    let answered = answer(&state, &closing, Page(Some(first)), asked, true, never);
    assert_eq!(answered, Ok(Answered::Ask(vec!["Untitled".into()])));

    // Page 2 takes over and types; page 1's answer, however late, is
    // refused, and the request stays the one to answer, so a page that
    // listens since is told afresh.
    let asked = request(&closing, &notices);
    let restored = ask(&state, second);
    assert!(!restored.gone);
    assert_eq!(keep(&state, draft, 1, "draft\n"), Ok(true));
    let answered = answer(&state, &closing, Page(Some(first)), asked, true, never);
    assert_eq!(answered, Err(GONE.into()));
    notices.listen(channel(&sent));
    assert_eq!(request(&closing, &notices), asked + 1);

    // The order itself: page 1's answer has passed its check, and waits for
    // the close requests (held here), when page 2 tries to take over. It
    // can't: the answer holds the documents' lock until the window has
    // gone. Had it let go after its check, page 2 would take over and
    // type, and the answer would close the window on them.
    let (_data, files, state) = app("close-race-held");
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (first, _) = first_page(&state);
    let a1 = open(&state, first, &a);
    tabs(&state, &[a1], a1);
    let closing = Mutex::new(Closing::default());
    let asked = request(&closing, &notices);
    let second = start_page(&state);
    let answered = std::thread::scope(|scope| {
        let held = closing.lock().unwrap();
        let answering = scope.spawn(|| {
            answer(&state, &closing, Page(Some(first)), asked, true, |open| {
                assert_eq!(open.pages.live(), Some(first), "page 2 took over meanwhile");
                assert_eq!(open.ids(), [a1], "page 2 opened a document meanwhile");
            })
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        match state.try_lock() {
            // The answer has the lock, and keeps it until the window goes.
            Err(std::sync::TryLockError::WouldBlock) => {}
            // It hasn't taken it yet: page 2 takes over first, and types,
            // and the answer is refused.
            Ok(documents) => {
                drop(documents);
                assert!(!ask(&state, second).gone);
                let draft = new(&state, second);
                assert_eq!(keep(&state, draft, 1, "draft\n"), Ok(true));
            }
            Err(e) => panic!("{e}"),
        }
        drop(held);
        answering.join().unwrap()
    });
    assert!(
        matches!(&answered, Ok(Answered::Closed(()))) || answered == Err(GONE.into()),
        "{answered:?}"
    );

    // And many times over, with the take-over on a thread of its own:
    // whichever comes first, the window never closes once page 2 has
    // taken over, nor with a document of page 2's open.
    for round in 0..100 {
        let (_data, files, state) = app(&format!("close-race-{round}"));
        let a = files.0.join("a.md");
        write(&a, "A\n");
        let (first, _) = first_page(&state);
        let a1 = open(&state, first, &a);
        tabs(&state, &[a1], a1);
        let closing = Mutex::new(Closing::default());
        let asked = request(&closing, &notices);
        let second = start_page(&state);
        let answered = std::thread::scope(|scope| {
            let taking = scope.spawn(|| {
                if round % 2 == 0 {
                    new(&state, second);
                }
                let restored = ask(&state, second);
                new(&state, second);
                restored
            });
            let answered = answer(&state, &closing, Page(Some(first)), asked, true, |open| {
                assert_eq!(open.pages.live(), Some(first), "page 2 took over meanwhile");
                for id in open.ids() {
                    assert_eq!(open.page_of(id), Some(first), "page 2's document {id}");
                }
            });
            assert!(!taking.join().unwrap().gone);
            answered
        });
        match answered {
            Ok(Answered::Closed(())) | Ok(Answered::Ask(_)) => {}
            Err(e) if e == GONE => {}
            other => panic!("round {round}: {other:?}"),
        }
    }
}

/// A close request, told to the page listening through `notices`: its
/// number.
fn request_close(closing: &Mutex<Closing>, notices: &Notices, sent: &Arc<Mutex<Vec<u64>>>) -> u64 {
    let decision = closing.lock().unwrap().request(notices, true);
    assert_eq!(decision, Decision::Webview);
    *sent.lock().unwrap().last().unwrap()
}

/// Rule 1: an untitled draft whose keep wrote its copy, but couldn't flush
/// the copies' folder, so that a power cut could still take the copy, then
/// the page loaded again while the folder still can't be flushed. A reload
/// never makes that copy safe: the draft comes back flagged (`unflushed`),
/// a keep of it is wanted again, even of the edit it came back with, and
/// through a reply that never reaches its page too, and the window's close
/// asks about it until a keep has flushed the folder.
#[test]
fn a_draft_whose_folder_couldnt_be_flushed_is_kept_again_after_a_reload_and_a_close_asks() {
    let (data, _files, state) = app("unflushed");
    forget_unflushed_copies();
    let (page, _) = first_page(&state);
    let draft = new(&state, page);
    tabs(&state, &[draft], draft);
    fail_flushes(Flush::Folders, &[], true);
    let first = keep(&state, draft, 1, "draft\n").unwrap_err();
    assert!(first.contains("couldn't be flushed"), "{first}");
    let left = leave(&state, draft, 1, "draft\n").unwrap_err();
    assert!(left.contains("couldn't be flushed"), "{left}");
    // The copy reads back, and isn't on disk.
    assert_eq!(copy_texts(&data.0), ["draft\n"]);
    assert_eq!(unflushed_copies().len(), 1);

    let (again, restored) = load(&state);
    assert_eq!(back(&restored), [(None, "draft\n".into(), Some(None))]);
    let kept = &restored.kept[0];
    assert!(kept.unflushed && !kept.held, "{kept:?}");
    assert_eq!(unflushed_copies().len(), 1);
    // A keep of the edit it came back with is wanted, and fails while
    // the folder can't be flushed.
    tabs(&state, &restored.tabs, kept.id);
    let retried = keep(&state, kept.id, 0, "draft\n").unwrap_err();
    assert!(retried.contains("couldn't be flushed"), "{retried}");

    // The page loaded again goes before its reply reaches it, and the page
    // after it takes over: still flagged.
    let lost = start_page(&state);
    drop(ask(&state, lost));
    let (third, restored) = load(&state);
    assert_eq!(back(&restored), [(None, "draft\n".into(), Some(None))]);
    let kept = &restored.kept[0];
    assert!(kept.unflushed && !kept.held, "{kept:?}");
    assert_eq!(state.lock().unwrap().page_of(kept.id), Some(third));

    let sent = Arc::default();
    let notices = told(&sent);
    let closing = Mutex::new(Closing::default());
    let destroyed = Cell::new(0);
    let destroy = |_: &Documents| destroyed.set(destroyed.get() + 1);
    // A page that answers before it shows the tab: Rust asks instead.
    show_tabs(&NoTitle, &state, Vec::new(), None, &[]).unwrap();
    let asked = request_close(&closing, &notices, &sent);
    let answered = answer(&state, &closing, Page(Some(third)), asked, true, destroy);
    assert_eq!(answered, Ok(Answered::Ask(vec!["Untitled".into()])));
    // With its tab, the page keeps it as the window closes (the edit after
    // the one it came back with: src/keep.ts), which fails, and asks:
    // Cancel answers no.
    tabs(&state, &restored.tabs, kept.id);
    assert!(keep(&state, kept.id, 1, "draft\n").is_err());
    let asked = request_close(&closing, &notices, &sent);
    let answered = answer(&state, &closing, Page(Some(third)), asked, false, destroy);
    assert_eq!(answered, Ok(Answered::Stays));
    // The pages that went answer nothing.
    for gone in [page, again, lost] {
        let answered = answer(&state, &closing, Page(Some(gone)), asked, true, destroy);
        assert_eq!(answered, Err(GONE.into()));
    }
    assert_eq!(destroyed.get(), 0);
    // The folder takes flushes again: the page's next keep, after its
    // pause or as the window closes, flushes it, and the close goes.
    fail_flushes(Flush::Folders, &[], false);
    assert_eq!(keep(&state, kept.id, 1, "draft\n"), Ok(true));
    assert!(unflushed_copies().is_empty());
    let asked = request_close(&closing, &notices, &sent);
    let answered = answer(&state, &closing, Page(Some(third)), asked, true, destroy);
    assert_eq!(answered, Ok(Answered::Closed(())));
    assert_eq!(copy_texts(&data.0), ["draft\n"]);
}

/// Rule 1: the take-over flushes the folder of a copy a keep couldn't
/// flush, before it replies, so what comes back from it is on disk. If the
/// disk takes the flush by then, the tab comes back kept, and nothing more
/// is wanted; if not, flagged, and a keep of the same edit, once the
/// folder takes flushes, writes it and flushes it.
#[test]
fn a_take_over_flushes_a_folder_no_keep_could_before_it_replies() {
    for heals in [true, false] {
        let (data, _files, state) = app(&format!("take-flush-{heals}"));
        forget_unflushed_copies();
        let (page, _) = first_page(&state);
        let draft = new(&state, page);
        tabs(&state, &[draft], draft);
        fail_flushes(Flush::Folders, &[], true);
        assert!(keep(&state, draft, 1, "draft\n").is_err());
        // What the page sent as it went never arrives.
        fail_flushes(Flush::Folders, &[], !heals);
        let (_, restored) = load(&state);
        let kept = &restored.kept[0];
        assert_eq!(kept.contents, "draft\n");
        assert_eq!(kept.unflushed, !heals, "{kept:?}");
        assert_eq!(unflushed_copies().is_empty(), heals);
        fail_flushes(Flush::Folders, &[], false);
        assert_eq!(keep(&state, kept.id, 0, "draft\n"), Ok(!heals));
        assert!(unflushed_copies().is_empty());
        assert_eq!(copy_texts(&data.0), ["draft\n"]);
    }
}

/// Rule 1: text Rust held, which the take-over writes to its copy
/// (`write_held`), but whose folder it can't flush then: the copy is
/// written, and a power cut could still take it. The tab comes back
/// flagged as unflushed, not as held, and the window's close asks about it
/// until a keep has flushed the folder.
#[test]
fn held_text_written_at_the_take_over_whose_folder_couldnt_be_flushed_is_asked_about() {
    let (data, _files, state) = app("held-unflushed");
    forget_unflushed_copies();
    let (page, _) = first_page(&state);
    let draft = new(&state, page);
    tabs(&state, &[draft], draft);
    fail_flushes(Flush::Copies, &[], true);
    assert!(keep(&state, draft, 1, "draft\n").is_err());
    assert!(leave(&state, draft, 1, "draft\n").is_err());
    assert_eq!(state.lock().unwrap().held_texts(), [b"draft\n".to_vec()]);
    // The disk takes the copy, and not the folder's flush.
    fail_flushes(Flush::Copies, &[], false);
    fail_flushes(Flush::Folders, &[], true);
    let (again, restored) = load(&state);
    assert_eq!(back(&restored), [(None, "draft\n".into(), Some(None))]);
    let kept = &restored.kept[0];
    assert!(kept.unflushed && !kept.held, "{kept:?}");
    assert!(state.lock().unwrap().held_texts().is_empty());
    assert_eq!(copy_texts(&data.0), ["draft\n"]);
    assert_eq!(unflushed_copies().len(), 1);

    let sent = Arc::default();
    let notices = told(&sent);
    let closing = Mutex::new(Closing::default());
    let never = |_: &Documents| panic!("the window closed");
    tabs(&state, &restored.tabs, kept.id);
    assert!(keep(&state, kept.id, 1, "draft\n").is_err());
    let asked = request_close(&closing, &notices, &sent);
    let answered = answer(&state, &closing, Page(Some(again)), asked, false, never);
    assert_eq!(answered, Ok(Answered::Stays));
    // Don't Save is the user's: then the window closes.
    report_modified(&NoTitle, &state, kept.id, true, Some(1)).unwrap();
    let asked = request_close(&closing, &notices, &sent);
    let closed = Cell::new(false);
    let answered = answer(&state, &closing, Page(Some(again)), asked, true, |_| {
        closed.set(true);
    });
    assert_eq!(answered, Ok(Answered::Closed(())));
    assert!(closed.get());
    fail_flushes(Flush::Folders, &[], false);
}

/// Rule 1, for a tab with nothing unsaved: what the page sent of it as it
/// went is kept, even so (`Keeping::wanted_leaving`), but the folder
/// couldn't be flushed. The tab comes back from its file, and its copy
/// stays its own (`keep_clean_copy`), unsure of it still: the next page
/// going keeps it again, rather than counting it as on disk.
#[test]
fn a_clean_tabs_copy_whose_folder_couldnt_be_flushed_is_kept_again_as_the_page_goes() {
    let (data, files, state) = app("clean-unflushed");
    forget_unflushed_copies();
    let a = files.0.join("a.md");
    write(&a, "A\n");
    let (page, _) = first_page(&state);
    let a1 = open(&state, page, &a);
    tabs(&state, &[a1], a1);
    fail_flushes(Flush::Folders, &[], true);
    assert!(leave(&state, a1, 0, "A\n").is_err());
    let (_, restored) = load(&state);
    assert_eq!(back(&restored), [(shown(&a), "A\n".into(), None)]);
    let a2 = id_of(&restored, &a);
    assert_eq!(unflushed_copies().len(), 1);
    // Wanted again as the page goes, and still not flushed.
    assert!(leave(&state, a2, 0, "A\n").is_err());
    // Once the folder takes flushes, kept and flushed; then not wanted.
    fail_flushes(Flush::Folders, &[], false);
    assert_eq!(leave(&state, a2, 0, "A\n"), Ok(true));
    assert!(unflushed_copies().is_empty());
    assert_eq!(leave(&state, a2, 0, "A\n"), Ok(false));
    assert_eq!(copy_texts(&data.0), ["A\n"]);
}

// The randomized orders (rule 3). Each case is a sequence of steps, drawn
// from a seeded generator, over a real app in temporary folders, with the
// page in the test: typing; New; keeps that write, fail or arrive late;
// saves, on time or late; a file deleted; the disk filling up, so that
// every write of a copy fails, and being freed again; the copies' folder
// failing a flush, once, or every time until it is freed, so that a copy
// is written, and readable, but a power cut could still take it (keep.rs,
// `Keeping::unsure`); the page going, with
// each tab's text sent on time, late or never; a page starting, with its
// generation and its ask on time, late, or its reply lost as it goes too;
// the user closing the window, which Rust tells the page that listens, or
// asks about itself, and the page's answer, on time or late, through the
// real `Closing` and `answer` (unsaved.rs); and late calls arriving, in any
// order. Each document's text starts with a marker of its own, `<n>`, and
// only grows, so what becomes of it can be followed through every page.
//
// After each step:
// - no text is lost: the newest text Rust has had for each document, by a
//   keep, or a save that wrote no file, is in the live page's tab, in a
//   file, in a copy (Recovered ones included), or held by Rust; a save
//   that wrote a file settles what came before it, and so does a take-over
//   that finds a file holding it (`World::files_read`);
// - nothing a page that has gone sent changed the live page's tabs: their
//   ids are open, Rust's tabs are as that page gave them, and no file or
//   copy of theirs changed while a gone page's call was taken.
// If the window closes, the case ends there, the disk full or not, and
// everything Rust has had must then be on disk, in a file or a copy: what
// Rust held, and the tabs, go with the window. On disk means a power cut
// leaves it: a copy counts only once its folder has been flushed since it
// was written (keep.rs's tests, `unflushed_copies`), not because it reads
// back. A page keeps each tab as the window closes, but a tab that came
// back as kept and hasn't been edited since (src/keep.ts), and asks about
// each it couldn't keep, and the user cancels; Rust's own question is
// cancelled too. Otherwise, at the end the disk takes writes again, every
// call on its way arrives, the page keeps each tab as it would at its next
// pause or close, and what Rust had must then be on disk, as at a close.

/// A small seeded generator (xorshift64*), so no dependency is needed and
/// a failing case can be run again from its seed.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }
}

/// A tab of a page in the test.
#[derive(Clone, Debug)]
struct TabSim {
    id: u64,
    text: String,
    edit: u64,
    /// Whether the page counts its edit 0, as it came back or was opened,
    /// as kept: its file's text, or kept text the reply didn't say was on
    /// no disk (`held`) or in a copy a power cut could take (`unflushed`).
    /// The page keeps nothing of it until it is edited (src/keep.ts).
    on_disk: bool,
}

impl TabSim {
    /// Whether the page keeps this tab as the window closes, or at its
    /// next pause (src/keep.ts, `flush()`): unless the reply gave its text
    /// as kept, and it hasn't been edited since.
    fn to_keep(&self) -> bool {
        !(self.edit == 0 && self.on_disk)
    }
}

/// How often, over every case, the orders that are hardest to get right
/// came up: printed at the end, to show the cases reach them.
#[derive(Debug, Default)]
struct Coverage {
    /// Cases whose window closed.
    closed: usize,
    /// Of those, with the copies' folder failing every flush.
    closed_unflushable: usize,
    /// Of those, with the disk full.
    closed_full: usize,
    /// Replies with a tab of text on no disk (`held`).
    held_back: usize,
    /// Replies with a tab whose copy a power cut could take (`unflushed`).
    unflushed_back: usize,
    /// Closes the page answered no to, as a keep failed: the user asked.
    asked: usize,
    /// Checks that found a copy readable, and not on disk: any check, and
    /// those that count only what is on disk (a close, or the end).
    readable_not_on_disk: usize,
    readable_not_on_disk_at_close: usize,
    /// Answers from pages that had gone, refused.
    gone_answers: usize,
}

/// A page in the test.
#[derive(Debug, Default)]
struct PageSim {
    /// Its generation, once `start_page`'s reply has reached it.
    generation: Option<u64>,
    /// Whether its ask has been sent, and whether its reply reached it.
    asked: bool,
    restored: bool,
    tabs: Vec<TabSim>,
    /// Whether its channel for notices works: until it goes.
    alive: Arc<AtomicBool>,
    /// Whether it has answered a close request to close, and holds its
    /// tabs read-only until the answer is taken (src/document.ts).
    answering: bool,
}

impl PageSim {
    /// A page loaded: its channel works, until it goes.
    fn new() -> Self {
        PageSim {
            alive: Arc::new(AtomicBool::new(true)),
            ..PageSim::default()
        }
    }
}

/// A call on its way to Rust, from page `from` (its index).
#[derive(Clone, Debug)]
enum Call {
    Start,
    Ask(u64),
    Keep {
        id: u64,
        edit: u64,
        text: String,
        leaving: bool,
    },
    Save {
        id: u64,
        edit: u64,
        text: String,
    },
    /// `set_tabs`, from the page of that generation.
    Tabs {
        page: u64,
        ids: Vec<u64>,
    },
    /// `new_file`, from the page of that generation.
    New {
        page: u64,
    },
    /// `answer_close`, from the page of that generation.
    Answer {
        page: u64,
        request: u64,
        close: bool,
    },
}

/// One case's world.
struct World {
    data: TempDir,
    files: TempDir,
    state: Mutex<Documents>,
    pages: Vec<PageSim>,
    late: Vec<(usize, Call)>,
    /// The newest text Rust has had for each document, by its marker.
    had: std::collections::BTreeMap<String, String>,
    /// The newest text a save wrote to each document's file: what Rust had
    /// up to there is settled, even if a keep of it arrives later.
    settled: std::collections::BTreeMap<String, String>,
    markers: usize,
    log: Vec<String>,
    rng: Rng,
    /// The close requests, and the notices' channel, as Rust has them.
    closing: Mutex<Closing>,
    notices: Notices,
    /// Each close request told to a page, by number.
    told: Arc<Mutex<Vec<u64>>>,
    /// Whether the disk is full: every write of a copy fails.
    full: bool,
    /// Whether every flush of the copies' folder fails.
    unflushable: bool,
    /// Whether the window has closed: the case ends.
    closed: bool,
    coverage: Coverage,
}

/// A text's marker: `<n>`, at its start.
fn marker(text: &str) -> Option<&str> {
    let end = text.find('>')?;
    text.starts_with('<').then(|| &text[..=end])
}

impl World {
    fn new(case: u64, rng: Rng) -> Self {
        let data = TempDir::new(&format!("random-{case}-data"));
        let files = TempDir::new(&format!("random-{case}-files"));
        let mut world = World {
            state: start(&data.0),
            data,
            files,
            pages: vec![PageSim::new()],
            late: Vec::new(),
            had: Default::default(),
            settled: Default::default(),
            markers: 0,
            log: Vec::new(),
            rng,
            closing: Mutex::new(Closing::default()),
            notices: Notices::default(),
            told: Arc::default(),
            full: false,
            unflushable: false,
            closed: false,
            coverage: Coverage::default(),
        };
        for name in ["a.md", "b.md", "c.md"] {
            let text = world.fresh_marker();
            write(&world.files.0.join(name), &text);
        }
        world
    }

    fn fresh_marker(&mut self) -> String {
        self.markers += 1;
        format!("<{}>", self.markers)
    }

    fn current(&self) -> usize {
        self.pages.len() - 1
    }

    /// Rust has had `text`: it is its document's newest, if it is newer.
    fn had(&mut self, text: &str) {
        let Some(mark) = marker(text) else { return };
        if self
            .settled
            .get(mark)
            .is_some_and(|saved| saved.starts_with(text))
        {
            return;
        }
        let newer = self
            .had
            .get(mark)
            .is_none_or(|had| text.len() > had.len() && text.starts_with(had.as_str()));
        if newer {
            self.had.insert(mark.to_owned(), text.to_owned());
        }
    }

    /// A page took the documents over, reading their files: what Rust had
    /// that its file holds then, byte for byte, is in that file, as Rust
    /// takes it from there on (the tab comes back from the file, and late
    /// text that is its file's own is dropped: `Stray::in_file`). A later
    /// deletion of the file by another program is then a tab's whose file
    /// has gone, as for any tab with nothing unsaved, which the checks for
    /// outside changes see to (not modelled here). Unlike a save, it settles
    /// nothing Rust has from then on: what a page sends of the same text
    /// later, after the file has gone, say, must be kept again.
    fn files_read(&mut self) {
        for name in ["a.md", "b.md", "c.md"] {
            let Ok(text) = fs::read_to_string(self.files.0.join(name)) else {
                continue;
            };
            let Some(mark) = marker(&text) else { continue };
            if self.had.get(mark).is_some_and(|had| *had == text) {
                self.log.push(format!("  {name} holds {text:?}: settled"));
                self.had.remove(mark);
            }
        }
    }

    /// A save wrote `text` to its file: what Rust had of it up to there is
    /// settled.
    fn saved(&mut self, text: &str) {
        let Some(mark) = marker(text) else { return };
        if self
            .had
            .get(mark)
            .is_some_and(|had| text.starts_with(had.as_str()))
        {
            self.had.remove(mark);
        }
        let newer = self
            .settled
            .get(mark)
            .is_none_or(|saved| text.starts_with(saved.as_str()));
        if newer {
            self.settled.insert(mark.to_owned(), text.to_owned());
        }
    }

    /// Take `call` from page `from` now: Rust's reply goes to the page if
    /// it is the current one, and nowhere if not.
    fn take(&mut self, from: usize, call: Call) {
        let here = from == self.current();
        let live = self.live_ids();
        let watched = (!here && !live.is_empty()).then(|| self.snapshot());
        self.log.push(format!(
            "take from page {from}{}: {call:?}",
            if here { "" } else { " (gone)" }
        ));
        match call {
            Call::Start => {
                let generation = start_page(&self.state);
                if here {
                    self.pages[from].generation = Some(generation);
                }
            }
            Call::Ask(generation) => {
                let restored = ask(&self.state, generation);
                if !restored.gone {
                    self.files_read();
                }
                let held: Vec<u64> = restored
                    .kept
                    .iter()
                    .filter(|k| k.held)
                    .map(|k| k.id)
                    .collect();
                let unflushed: Vec<u64> = restored
                    .kept
                    .iter()
                    .filter(|k| k.unflushed)
                    .map(|k| k.id)
                    .collect();
                self.log.push(format!(
                    "  -> tabs {:?}, held {held:?}, unflushed {unflushed:?}, gone {}",
                    restored.tabs, restored.gone
                ));
                self.coverage.held_back += usize::from(!held.is_empty());
                self.coverage.unflushed_back += usize::from(!unflushed.is_empty());
                if here && !restored.gone {
                    // The tabs that came back, a tab of its own in its file's
                    // place, then the rest of its own, as src/document.ts
                    // places them.
                    let own = std::mem::take(&mut self.pages[from].tabs);
                    let mut tabs: Vec<TabSim> = back(&restored)
                        .into_iter()
                        .zip(&restored.tabs)
                        .map(|((_, text, _), id)| {
                            own.iter()
                                .find(|tab| tab.id == *id)
                                .cloned()
                                .unwrap_or(TabSim {
                                    id: *id,
                                    text,
                                    edit: 0,
                                    on_disk: !held.contains(id) && !unflushed.contains(id),
                                })
                        })
                        .collect();
                    tabs.extend(
                        own.into_iter()
                            .filter(|tab| !restored.tabs.contains(&tab.id)),
                    );
                    self.pages[from].restored = true;
                    self.pages[from].tabs = tabs;
                    // Its channel for notices, as src/document.ts gives it
                    // (`notices`, refused from a page that has gone).
                    let alive = Arc::clone(&self.pages[from].alive);
                    let given = self.state.lock().unwrap().for_page(Page(Some(generation)));
                    if given.is_ok() {
                        self.notices.listen(page_channel(&self.told, alive));
                    }
                    let ids: Vec<u64> = self.pages[from].tabs.iter().map(|t| t.id).collect();
                    self.take(
                        from,
                        Call::Tabs {
                            page: generation,
                            ids,
                        },
                    );
                }
            }
            Call::Tabs { page, ids } => {
                let mut documents = self.state.lock().unwrap();
                let shown = documents
                    .for_page(Page(Some(page)))
                    .and_then(|()| documents.set_tabs(ids.clone(), ids.first().copied(), &[]));
                self.log.push(format!("  -> {shown:?}"));
                if here {
                    assert_eq!(shown, Ok(()), "the live page's tabs were refused");
                }
            }
            Call::New { page } => {
                let made = {
                    let mut documents = self.state.lock().unwrap();
                    documents
                        .for_page(Page(Some(page)))
                        .map(|()| documents.add_untitled())
                };
                self.log.push(format!("  -> {made:?}"));
                if here {
                    let id = made.expect("the live page's New was refused");
                    let text = self.fresh_marker();
                    self.pages[from].tabs.push(TabSim {
                        id,
                        text,
                        edit: 1,
                        on_disk: false,
                    });
                    let ids: Vec<u64> = self.pages[from].tabs.iter().map(|t| t.id).collect();
                    let from_here = from;
                    let call = Call::Tabs { page, ids };
                    if self.rng.chance(25) {
                        self.late.push((from_here, call));
                    } else {
                        self.take(from_here, call);
                    }
                }
            }
            Call::Keep {
                id,
                edit,
                text,
                leaving,
            } => {
                let late = !self.state.lock().unwrap().ids().contains(&id);
                let kept = keep_or_late(&self.state, id, edit, text.as_bytes(), leaving);
                self.log.push(format!("  -> {kept:?}"));
                match kept {
                    Err(ref e) if e == CLOSED => {}
                    // Not wanted: the copy or the file had it, or newer, as
                    // the keeps decide (keep.rs's own tests); a file can
                    // be deleted since, by another program. But what a page
                    // sends as it goes, or after it has gone, Rust keeps
                    // whatever its file does.
                    Ok(false) if !late && !leaving => {}
                    _ => self.had(&text),
                }
                if here {
                    assert_ne!(kept, Err(CLOSED.into()), "the live page's tab was closed");
                }
            }
            Call::Answer {
                page,
                request,
                close,
            } => {
                let answered = answer(
                    &self.state,
                    &self.closing,
                    Page(Some(page)),
                    request,
                    close,
                    |open| {
                        // Nothing of another page's is open as it goes.
                        for id in open.ids() {
                            assert_eq!(open.page_of(id), Some(page), "{id} isn't the page's");
                        }
                    },
                );
                self.log.push(format!("  -> {answered:?}"));
                // Rust's own question, if it asks, is cancelled.
                if answered == Ok(Answered::Closed(())) {
                    self.closed = true;
                    self.coverage.closed += 1;
                    self.coverage.closed_unflushable += usize::from(self.unflushable);
                    self.coverage.closed_full += usize::from(self.full);
                }
                if answered == Err(GONE.into()) {
                    self.coverage.gone_answers += 1;
                }
                if here {
                    self.pages[from].answering = false;
                }
            }
            Call::Save { id, edit, text } => {
                let saved = crate::document::save_or_late(
                    &NoTitle,
                    &self.state,
                    id,
                    None,
                    &text,
                    false,
                    Some(edit),
                );
                self.log.push(format!("  -> {saved:?}"));
                match &saved {
                    Ok(Ok(_)) => self.saved(&text),
                    // Kept late, as its page had gone.
                    Err(e) if e.starts_with(GONE) => self.had(&text),
                    // Refused, or failed: the page that sent it has it.
                    _ => {}
                }
                if here {
                    assert_ne!(saved, Err(CLOSED.into()), "the live page's tab was closed");
                }
            }
        }
        if let Some(before) = watched {
            assert_eq!(
                self.snapshot(),
                before,
                "a gone page changed the live page's tabs"
            );
        }
    }

    /// The current page's tab ids: those that came back, and those it has
    /// opened itself, even before its tabs came back.
    fn live_ids(&self) -> Vec<u64> {
        let page = &self.pages[self.current()];
        page.tabs.iter().map(|t| t.id).collect()
    }

    /// What a gone page's call mustn't change: which of the current page's
    /// documents are open, Rust's tabs once the current page has taken the
    /// documents over (until then, the page that went is the live one, as
    /// far as Rust can know), those tabs' copies, and every user file.
    #[allow(clippy::type_complexity)]
    fn snapshot(
        &self,
    ) -> (
        Vec<u64>,
        Option<u64>,
        Vec<u64>,
        Vec<Option<String>>,
        Vec<Vec<u8>>,
    ) {
        let documents = self.state.lock().unwrap();
        let live = self.live_ids();
        let copies = live
            .iter()
            .map(|id| {
                documents.copy_of(*id).and_then(|name| {
                    copy_at(&self.data.0.join("unsaved").join(name))
                        .map(|(_, _, text)| String::from_utf8(text).unwrap())
                })
            })
            .collect();
        let files = ["a.md", "b.md", "c.md"]
            .map(|name| fs::read(self.files.0.join(name)).unwrap_or_default())
            .to_vec();
        let open = documents.ids();
        // Until the current page has taken the documents over, the page that
        // went is still the live one as far as Rust can know, and its saves,
        // opens and tabs go ahead. From then on, nothing of the live page's
        // changes: which documents are open, which generation is the live
        // one, its tabs and the files.
        if self.pages[self.current()].restored {
            let live_page = documents.pages.live();
            (open, live_page, documents.tabs().0.to_vec(), copies, files)
        } else {
            let ours = live.into_iter().filter(|id| open.contains(id)).collect();
            (ours, None, Vec::new(), copies, Vec::new())
        }
    }

    /// Every text that is somewhere: the live tabs', unless the window has
    /// closed, the files', the copies', and, unless `disk_only`, what Rust
    /// holds. With `disk_only`, only what a power cut leaves: a copy whose
    /// folder hasn't been flushed since it was written reads back, and
    /// doesn't count (`unflushed_copies`).
    fn somewhere(&mut self, disk_only: bool) -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        let page = &self.pages[self.current()];
        if !self.closed {
            all.extend(page.tabs.iter().map(|t| t.text.clone()));
        }
        for name in listing(&self.files.0) {
            if let Ok(text) = fs::read_to_string(self.files.0.join(name)) {
                all.push(text);
            }
        }
        let unflushed = unflushed_copies();
        let mut not_on_disk = false;
        for (name, _, _, text) in copies(&self.data.0) {
            if !unflushed.contains(&name) || !disk_only {
                all.push(text);
            }
            not_on_disk |= unflushed.contains(&name);
        }
        self.coverage.readable_not_on_disk += usize::from(not_on_disk);
        self.coverage.readable_not_on_disk_at_close += usize::from(not_on_disk && disk_only);
        if !disk_only {
            let held = self.state.lock().unwrap().held_texts();
            all.extend(held.into_iter().map(|t| String::from_utf8(t).unwrap()));
        }
        all
    }

    fn check(&mut self, disk_only: bool) {
        let somewhere = self.somewhere(disk_only || self.closed);
        for text in self.had.values() {
            assert!(
                somewhere.iter().any(|s| s.starts_with(text.as_str())),
                "lost: {text:?}; somewhere: {somewhere:?}"
            );
        }
        if self.closed {
            return;
        }
        // The live tabs are open, as the page has them.
        let live = self.live_ids();
        let documents = self.state.lock().unwrap();
        let open = documents.ids();
        for id in &live {
            assert!(open.contains(id), "the live tab {id} was closed");
        }
    }

    /// Send `call` from the current page: now, or on its way (late); or,
    /// for what a page sends as it goes, never.
    fn send(&mut self, call: Call, never: bool) {
        let from = self.current();
        if never && self.rng.chance(15) {
            self.log.push(format!("never from page {from}: {call:?}"));
            return;
        }
        if self.rng.chance(25) {
            self.log.push(format!("late from page {from}: {call:?}"));
            self.late.push((from, call));
        } else {
            self.take(from, call);
        }
    }

    fn step(&mut self) {
        // The disk may fail the next write of a copy, whatever it is for.
        if self.rng.chance(10) {
            self.log.push("the next copy write fails".into());
            fail_flushes(Flush::Copies, &[true], self.full);
        }
        // Or the next flush of the copies' folder: a copy written then is
        // readable, and a power cut could still take it.
        if self.rng.chance(5) {
            self.log.push("the next folder flush fails".into());
            fail_flushes(Flush::Folders, &[true], self.unflushable);
        }
        let current = self.current();
        let page = &self.pages[current];
        // A page acts once it has its generation: before its tabs come back
        // too, as the start asks about recovery copies. Not while it holds
        // its tabs read-only for its answer to close.
        let live = page.generation.is_some() && !page.answering;
        match self.rng.below(100) {
            // A late call arrives.
            0..=14 if !self.late.is_empty() => {
                let at = self.rng.below(self.late.len());
                let (from, call) = self.late.remove(at);
                self.take(from, call);
            }
            // Typing.
            15..=44 if live && !page.tabs.is_empty() => {
                let at = self.rng.below(page.tabs.len());
                let tab = &mut self.pages[current].tabs[at];
                tab.edit += 1;
                tab.text.push_str(&format!("x{}.", tab.edit));
                self.log.push(format!("type in {}: {:?}", tab.id, tab.text));
            }
            // A keep, after the pause.
            45..=59 if live && !page.tabs.is_empty() => {
                let tab = page.tabs[self.rng.below(page.tabs.len())].clone();
                let call = Call::Keep {
                    id: tab.id,
                    edit: tab.edit,
                    text: tab.text,
                    leaving: false,
                };
                self.send(call, false);
            }
            // A save, of a tab with a file, and none of it on its way: the
            // page waits for each save's reply before the next.
            60..=64 if live && !page.tabs.is_empty() => {
                let tab = page.tabs[self.rng.below(page.tabs.len())].clone();
                let has_file = self.state.lock().unwrap().file_of(tab.id).is_ok();
                let saving = self.late.iter().any(|(from, call)| {
                    *from == current && matches!(call, Call::Save { id, .. } if *id == tab.id)
                });
                if has_file && !saving {
                    let call = Call::Save {
                        id: tab.id,
                        edit: tab.edit,
                        text: tab.text,
                    };
                    self.send(call, false);
                }
            }
            // New.
            65..=67 if live => {
                let page = self.pages[current].generation.unwrap();
                self.send(Call::New { page }, false);
            }
            // A file opened from the open dialog.
            68..=69 if live => {
                let name = ["a.md", "b.md", "c.md"][self.rng.below(3)];
                let path = self.files.0.join(name);
                let generation = self.pages[current].generation.unwrap();
                let opened = {
                    let mut documents = self.state.lock().unwrap();
                    documents.for_page(Page(Some(generation))).unwrap();
                    crate::document::open_path(&mut documents, path)
                };
                if let Ok(Opened::Opened { id, contents, .. }) = opened {
                    self.log.push(format!("open {name} as {id}"));
                    self.pages[current].tabs.push(TabSim {
                        id,
                        text: contents,
                        edit: 0,
                        on_disk: true,
                    });
                    let ids: Vec<u64> = self.pages[current].tabs.iter().map(|t| t.id).collect();
                    self.send(
                        Call::Tabs {
                            page: generation,
                            ids,
                        },
                        false,
                    );
                }
            }
            // A file deleted by another program.
            70..=71 => {
                let name = ["a.md", "b.md", "c.md"][self.rng.below(3)];
                let _ = fs::remove_file(self.files.0.join(name));
                self.log.push(format!("delete {name}"));
            }
            // The page goes, sending each tab's text, and a new one loads.
            72..=81 => self.reload(),
            // The user closes the window.
            82..=83 => self.quit(),
            // The disk fills up, or is freed.
            84..=85 => {
                self.full = !self.full;
                self.log.push(format!("the disk is full: {}", self.full));
                fail_flushes(Flush::Copies, &[], self.full);
            }
            // The copies' folder fails every flush from now on, or stops.
            86..=87 => {
                self.unflushable = !self.unflushable;
                self.log.push(format!(
                    "the folder fails every flush: {}",
                    self.unflushable
                ));
                fail_flushes(Flush::Folders, &[], self.unflushable);
            }
            // A page that hasn't asked yet asks, once it has its generation.
            _ => {
                let page = &self.pages[current];
                if let (Some(generation), false) = (page.generation, page.asked) {
                    self.pages[current].asked = true;
                    if self.rng.chance(10) {
                        // Its reply is lost: it goes as Rust answers.
                        self.log
                            .push(format!("ask {generation}, and go before the reply"));
                        self.take(usize::MAX, Call::Ask(generation));
                        self.reload();
                    } else {
                        self.send(Call::Ask(generation), false);
                    }
                }
            }
        }
    }

    fn reload(&mut self) {
        let current = self.current();
        self.log.push(format!("page {current} goes"));
        self.pages[current].alive.store(false, Ordering::SeqCst);
        for tab in self.pages[current].tabs.clone() {
            let call = Call::Keep {
                id: tab.id,
                edit: tab.edit,
                text: tab.text,
                leaving: true,
            };
            self.send(call, true);
        }
        self.pages.push(PageSim::new());
        self.send(Call::Start, false);
    }

    /// The user closes the window (unsaved.rs, `request_close`): Rust tells
    /// the page that listens, if its channel works, or asks itself (then
    /// the user cancels), or closes with nothing open. A page told keeps
    /// each tab's text, as it is, at once (src/keep.ts, `flush()`), and
    /// asks about each it couldn't keep, which the user cancels; then it
    /// gives its tabs and answers, on time or late.
    fn quit(&mut self) {
        let maybe_unsaved = !self.state.lock().unwrap().is_empty();
        let decision = self
            .closing
            .lock()
            .unwrap()
            .request(&self.notices, maybe_unsaved);
        self.log.push(format!("close the window: {decision:?}"));
        match decision {
            Decision::Here => {}
            Decision::Close => {
                self.closed = true;
                self.coverage.closed += 1;
            }
            Decision::Webview => {
                let request = *self.told.lock().unwrap().last().unwrap();
                // Only a page that hasn't gone has a channel that works.
                let current = self.current();
                let generation = self.pages[current].generation.unwrap();
                let mut kept = true;
                for tab in self.pages[current].tabs.clone() {
                    if !tab.to_keep() {
                        continue;
                    }
                    let result = keep(&self.state, tab.id, tab.edit, &tab.text);
                    self.log
                        .push(format!("  keep {} at close -> {result:?}", tab.id));
                    match result {
                        Ok(false) => {}
                        Ok(true) => self.had(&tab.text),
                        Err(_) => {
                            self.had(&tab.text);
                            kept = false;
                        }
                    }
                }
                if kept {
                    let ids: Vec<u64> = self.pages[current].tabs.iter().map(|t| t.id).collect();
                    self.take(
                        current,
                        Call::Tabs {
                            page: generation,
                            ids,
                        },
                    );
                }
                self.coverage.asked += usize::from(!kept);
                self.pages[current].answering = true;
                let call = Call::Answer {
                    page: generation,
                    request,
                    close: kept,
                };
                self.send(call, false);
            }
        }
    }

    /// The end: the disk takes writes, each call on its way arrives, the
    /// page there now gets its tabs and keeps each tab it would at its next
    /// pause or close (src/keep.ts), and what Rust held is written.
    fn settle(&mut self) {
        fail_flushes(Flush::Copies, &[], false);
        fail_flushes(Flush::Folders, &[], false);
        while !self.late.is_empty() {
            let at = self.rng.below(self.late.len());
            let (from, call) = self.late.remove(at);
            self.take(from, call);
        }
        let current = self.current();
        if self.pages[current].generation.is_none() {
            self.take(current, Call::Start);
        }
        if !self.pages[current].restored {
            let generation = self.pages[current].generation.unwrap();
            self.take(current, Call::Ask(generation));
        }
        for tab in self.pages[current].tabs.clone() {
            if tab.to_keep() {
                let result = keep(&self.state, tab.id, tab.edit, &tab.text);
                self.log
                    .push(format!("  keep {} at the end -> {result:?}", tab.id));
                if matches!(result, Ok(true)) {
                    self.had(&tab.text);
                }
            }
        }
        self.state.lock().unwrap().write_strays();
    }
}

#[test]
fn random_orders_lose_no_text_and_change_no_live_tab() {
    let cases: u64 = std::env::var("ANOTHERMD_RELOAD_CASES")
        .ok()
        .and_then(|cases| cases.parse().ok())
        .unwrap_or(2000);
    let first: u64 = std::env::var("ANOTHERMD_RELOAD_SEED")
        .ok()
        .and_then(|seed| seed.parse().ok())
        .unwrap_or(1);
    let mut coverage = Coverage::default();
    for case in first..first + cases {
        let mut rng = Rng(case.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        fail_flushes(Flush::Copies, &[], false);
        fail_flushes(Flush::Folders, &[], false);
        forget_unflushed_copies();
        let steps = 10 + rng.below(30);
        let mut world = World::new(case, rng);
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            world.take(0, Call::Start);
            for _ in 0..steps {
                world.step();
                world.check(false);
                if world.closed {
                    return;
                }
            }
            world.settle();
            world.check(true);
        }));
        if let Err(panic) = run {
            fail_flushes(Flush::Copies, &[], false);
            fail_flushes(Flush::Folders, &[], false);
            let log = world.log.join("\n");
            eprintln!(
                "case {case} (ANOTHERMD_RELOAD_SEED={case} ANOTHERMD_RELOAD_CASES=1):\n{log}"
            );
            std::panic::resume_unwind(panic);
        }
        let case = world.coverage;
        coverage.closed += case.closed;
        coverage.closed_unflushable += case.closed_unflushable;
        coverage.closed_full += case.closed_full;
        coverage.held_back += case.held_back;
        coverage.unflushed_back += case.unflushed_back;
        coverage.asked += case.asked;
        coverage.readable_not_on_disk += case.readable_not_on_disk;
        coverage.readable_not_on_disk_at_close += case.readable_not_on_disk_at_close;
        coverage.gone_answers += case.gone_answers;
    }
    fail_flushes(Flush::Folders, &[], false);
    eprintln!("{cases} cases: {coverage:?}");
}
