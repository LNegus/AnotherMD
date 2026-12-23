// The save test cases (tests/fixtures/save/README.md), one
// test each, named by case: C1 to C9 (content), S1 to S17 (file states),
// W1 to W5 (Windows; W6, a OneDrive folder, is manual). Each runs Rust's
// side of the app as its commands do (document.rs: `open_path`,
// `write_document`, `report_modified`, the recovery offers), with a window
// that records its title and a recovery folder of the test's own, and as
// the single-document webview used them before tabs: each document it
// opens is the one tab, and the one before is closed. The
// editor's side of the same cases (the round trip through CodeMirror, the
// prompts) is e2e/saveFixtures.spec.ts.
//
// The state fixtures come from the fixtures' make-state-fixtures.sh, which
// needs setfacl and setfattr, so those tests are Linux-only. S12 and S13
// use tests/write-limiter.c, built with `cc` and preloaded into a process
// of the test's own, to fill the disk or kill the app part-way through a
// write; Linux-only too.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::document::{
    Conflict, Documents, Opened, TitleBar, Written, new_document, open_path, report_modified,
    show_tabs, write_document,
};
use crate::recovery::{Offer, Recovery};
use crate::testing::{TempDir, listing, no_spawns};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/save");

/// A window that keeps the last title it was given.
#[derive(Default)]
struct Window(RefCell<String>);

impl TitleBar for Window {
    fn show_title(&self, title: &str) {
        *self.0.borrow_mut() = title.to_owned();
    }
}

/// The app as its commands drive it, keeping recovery copies in `recovery`.
struct App {
    state: Mutex<Documents>,
    window: Window,
}

/// A new document, as an open gives it: its id, its path for display, its
/// contents, and its file's recovery copies.
type Shown = (u64, String, String, Vec<Offer>);

impl App {
    fn new(recovery: &Path) -> Self {
        App {
            state: Mutex::new(Documents::new(Recovery::at(Some(recovery.to_owned())))),
            window: Window::default(),
        }
    }

    /// `open_file`, once the dialog has picked `path`, then shown.
    fn open(&self, path: &Path) -> Result<Shown, String> {
        let opened = open_path(&mut self.state.lock().unwrap(), path.to_owned())?;
        Ok(self.show(opened))
    }

    /// As the single-document webview shows a new document: `set_tabs`
    /// with it alone, then `close_document` for the one shown before.
    fn show(&self, opened: Opened) -> Shown {
        let shown = opened.unpack();
        self.only(shown.0);
        shown
    }

    fn only(&self, id: u64) {
        show_tabs(&self.window, &self.state, vec![id], Some(id), &[]).unwrap();
        self.state.lock().unwrap().only(id);
    }

    /// `new_file`, then shown.
    fn new_document(&self) -> u64 {
        let id = new_document(&self.state).unwrap();
        self.only(id);
        id
    }

    /// `save_file`, and with `overwrite`, as when the user agrees.
    fn save(&self, id: u64, text: &str) -> Result<Written, String> {
        write_document(&self.window, &self.state, id, None, text, false, None)
    }

    fn save_over(&self, id: u64, text: &str) -> Result<Written, String> {
        write_document(&self.window, &self.state, id, None, text, true, None)
    }

    /// `save_file_as`, once the dialog has picked `path`.
    fn save_as(&self, id: u64, path: &Path, text: &str) -> Result<Written, String> {
        write_document(
            &self.window,
            &self.state,
            id,
            Some(path.to_owned()),
            text,
            true,
            None,
        )
    }

    /// `set_modified(id, true)`: the user has typed.
    fn edited(&self, id: u64) {
        report_modified(&self.window, &self.state, id, true, None).unwrap();
    }

    fn title(&self) -> String {
        self.window.0.borrow().clone()
    }

    /// `recovery_offers`, as the app asks when it starts.
    fn offers(&self) -> Vec<Offer> {
        self.state.lock().unwrap().recovery.offers(None).unwrap()
    }

    /// `resolve_recovery`, and what the single-document webview does with
    /// its reply: a restored file is shown; a file a document has open is
    /// closed (`close_document`), then answered again.
    #[cfg(target_os = "linux")]
    fn answer(&self, offer: u64, restore: bool) -> Result<Option<Shown>, String> {
        let answered =
            crate::document::answer_offer(&mut self.state.lock().unwrap(), offer, restore)?;
        match answered {
            None => Ok(None),
            Some(Opened::AlreadyOpen { id, .. }) => {
                crate::document::forget_document(
                    &self.window,
                    &self.state,
                    id,
                    crate::document::CloseAs::Discard,
                )?;
                self.answer(offer, restore)
            }
            Some(opened) => Ok(Some(self.show(opened))),
        }
    }
}

/// What a successful write returns: the path, for display.
fn wrote(path: &Path) -> Result<Written, String> {
    Ok(Ok(path.display().to_string()))
}

fn content(name: &str) -> PathBuf {
    Path::new(FIXTURES).join("content").join(name)
}

/// C8's 250-byte file name. content/ keeps that file as long-name.md: so
/// long a path breaks a git checkout on Windows (the fixtures' README).
fn long_name() -> String {
    let name = format!("long-{}.md", "n".repeat(242));
    assert_eq!(name.len(), 250);
    name
}

/// Copy `from` into `dir` as `name`.
fn copy_in(dir: &Path, from: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    let to = dir.join(name);
    fs::copy(from, &to).unwrap();
    to
}

/// "Round-trip": open, then save without editing, and the bytes are
/// identical; then edit and save, and only the edited bytes change (here,
/// one byte added at the end). Nothing is left beside the file or in the
/// recovery folder.
fn round_trip(dir: &Path, from: &Path) {
    let name = from.file_name().unwrap().to_string_lossy().into_owned();
    let recovery = dir.join(".recovery-for-this-test");
    let docs = dir.join("docs");
    let file = copy_in(&docs, from, &name);
    let original = fs::read(&file).unwrap();
    let app = App::new(&recovery);
    let (id, _, contents, offers) = app.open(&file).unwrap();
    assert_eq!(contents.as_bytes(), original, "{name}");
    assert!(offers.is_empty());
    assert_eq!(app.save(id, &contents), wrote(&file), "{name}");
    assert_eq!(fs::read(&file).unwrap(), original, "{name}");
    app.edited(id);
    assert_eq!(
        app.save(id, &format!("{contents}X")),
        wrote(&file),
        "{name}"
    );
    assert_eq!(
        fs::read(&file).unwrap(),
        [&original[..], b"X"].concat(),
        "{name}"
    );
    assert_eq!(listing(&docs), [name]);
    assert!(listing(&recovery).is_empty());
}

/// C4, C5: open refuses, saying why, never decoding the file lossily, and
/// leaves it untouched; the window keeps its title.
fn refused(dir: &Path, name: &str) {
    let file = copy_in(dir, &content(name), name);
    let before = (
        fs::read(&file).unwrap(),
        fs::metadata(&file).unwrap().modified().unwrap(),
    );
    let app = App::new(&dir.join("recovery"));
    let error = app.open(&file).unwrap_err();
    assert!(error.contains("not valid UTF-8"), "{error}");
    assert!(error.contains("nothing was changed"), "{error}");
    assert_eq!(app.title(), "");
    let after = (
        fs::read(&file).unwrap(),
        fs::metadata(&file).unwrap().modified().unwrap(),
    );
    assert_eq!(after, before);
}

#[test]
fn c1_a_bom_round_trips() {
    let dir = TempDir::new("c1");
    round_trip(&dir.0, &content("utf8-bom.md"));
    assert!(
        fs::read(content("utf8-bom.md"))
            .unwrap()
            .starts_with(b"\xef\xbb\xbf")
    );
}

#[test]
fn c2_an_empty_file_opens_saves_as_0_bytes_and_then_as_the_typed_text() {
    let dir = TempDir::new("c2");
    let file = copy_in(&dir.0.join("docs"), &content("empty.md"), "empty.md");
    let app = App::new(&dir.0.join("recovery"));
    let (id, _, contents, _) = app.open(&file).unwrap();
    assert_eq!(contents, "");
    assert_eq!(app.save(id, ""), wrote(&file));
    assert_eq!(fs::read(&file).unwrap(), b"");
    app.edited(id);
    assert_eq!(app.save(id, "typed\r\n"), wrote(&file));
    assert_eq!(fs::read(&file).unwrap(), b"typed\r\n");
    assert_eq!(listing(&dir.0.join("docs")), ["empty.md"]);
}

/// C3: Rust's side writes the editor's bytes as they are. That an unedited
/// document's are the file's, mixed line endings and all, is the editor's
/// side (src/editor/codemirror.ts; e2e/saveFixtures.spec.ts).
#[test]
fn c3_mixed_line_endings_save_unedited_byte_for_byte() {
    let dir = TempDir::new("c3");
    round_trip(&dir.0, &content("mixed-line-endings.md"));
}

#[test]
fn c4_invalid_utf8_is_refused_and_left_untouched() {
    let dir = TempDir::new("c4");
    refused(&dir.0, "invalid-utf8.md");
}

#[test]
fn c5_windows_1252_is_refused_and_left_untouched() {
    let dir = TempDir::new("c5");
    refused(&dir.0, "latin1.md");
}

#[test]
fn c6_a_1_mib_line_round_trips() {
    let dir = TempDir::new("c6");
    round_trip(&dir.0, &content("long-line.md"));
}

#[test]
fn c7_a_nul_byte_round_trips() {
    let dir = TempDir::new("c7");
    round_trip(&dir.0, &content("nul-byte.md"));
}

/// C8: Open, Save and Save As, to the same names in another folder and from
/// an untitled document, with the real name in the title each time.
#[test]
fn c8_names_with_spaces_unicode_and_250_bytes_open_save_and_save_as() {
    let dir = TempDir::new("c8");
    let app = App::new(&dir.0.join("recovery"));
    let long = long_name();
    let cases = [
        ("name with spaces.md", "name with spaces.md"),
        ("ünïcødé 名前.md", "ünïcødé 名前.md"),
        ("long-name.md", long.as_str()),
    ];
    for (fixture, name) in cases {
        let file = copy_in(&dir.0.join("a"), &content(fixture), name);
        let title = format!("{name} — AnotherMD");
        let (id, shown, contents, _) = app.open(&file).unwrap();
        assert_eq!(shown, file.display().to_string());
        assert_eq!(app.title(), title);
        app.edited(id);
        assert_eq!(app.title(), format!("• {title}"));
        assert_eq!(app.save(id, &format!("{contents}saved\n")), wrote(&file));
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            format!("{contents}saved\n")
        );

        let other = dir.0.join("b").join(name);
        fs::create_dir_all(dir.0.join("b")).unwrap();
        assert_eq!(app.save_as(id, &other, "saved as\n"), wrote(&other));
        assert_eq!(fs::read_to_string(&other).unwrap(), "saved as\n");
        assert_eq!(app.title(), format!("• {title}"));
        // Over an existing file of that name, and then Save to it.
        assert_eq!(app.save_as(id, &file, "over it\n"), wrote(&file));
        assert_eq!(app.save(id, "again\n"), wrote(&file));
        assert_eq!(fs::read_to_string(&file).unwrap(), "again\n");

        let untitled = app.new_document();
        let third = dir.0.join("c").join(name);
        fs::create_dir_all(dir.0.join("c")).unwrap();
        assert_eq!(app.save_as(untitled, &third, "new\n"), wrote(&third));
        assert_eq!(app.title(), title);
    }
    assert!(listing(&dir.0.join("recovery")).is_empty());
}

/// C9: all 19 files of bench/corpus, CRLF included.
#[test]
fn c9_the_bench_corpus_round_trips() {
    let dir = TempDir::new("c9");
    let corpus = Path::new(env!("CARGO_MANIFEST_DIR")).join("../bench/corpus");
    let files = listing(&corpus);
    assert_eq!(files.len(), 19, "{files:?}");
    assert!(
        fs::read(corpus.join("16-crlf.md"))
            .unwrap()
            .windows(2)
            .any(|b| b == b"\r\n")
    );
    for name in files {
        round_trip(&dir.0.join(&name), &corpus.join(&name));
    }
}

/// The state fixtures, built in `dir` by the fixtures' script.
#[cfg(target_os = "linux")]
fn states(dir: &TempDir) -> PathBuf {
    let states = dir.0.join("states");
    let output = crate::testing::output(
        std::process::Command::new("bash")
            .arg(Path::new(FIXTURES).join("make-state-fixtures.sh"))
            .arg(&states),
    )
    .unwrap();
    assert!(
        output.status.success(),
        "{}",
        crate::testing::printed(&output)
    );
    states
}

/// Run `command` with `args` in `dir`, and return what it printed.
#[cfg(target_os = "linux")]
fn run(dir: &Path, command: &str, args: &[&str]) -> String {
    let output = crate::testing::output(
        std::process::Command::new(command)
            .args(args)
            .current_dir(dir),
    )
    .unwrap();
    assert!(
        output.status.success(),
        "{}",
        crate::testing::printed(&output)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[cfg(target_os = "linux")]
fn inode(path: &Path) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::metadata(path).unwrap();
    (metadata.dev(), metadata.ino())
}

#[cfg(target_os = "linux")]
fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path).unwrap().file_type().is_symlink()
}

/// Open `name` in `states`, edit it, and save `text` over it.
#[cfg(target_os = "linux")]
fn save_state(app: &App, states: &Path, name: &str, text: &str) -> Result<Written, String> {
    let (id, ..) = app.open(&states.join(name)).unwrap();
    app.edited(id);
    app.save(id, text)
}

/// S1: exactly the bytes; the recovery copy is kept while writing (its
/// folder is made for it) and deleted afterwards; nothing is left in the
/// document's folder.
#[cfg(target_os = "linux")]
#[test]
fn s1_a_plain_file_gets_exactly_the_bytes_and_nothing_is_left_behind() {
    let dir = TempDir::new("s1");
    let states = states(&dir);
    let before = listing(&states);
    let recovery = dir.0.join("recovery");
    let app = App::new(&recovery);
    let file = states.join("plain.md");
    assert_eq!(
        save_state(&app, &states, "plain.md", "# New\r\n\ttext\0\n"),
        wrote(&file)
    );
    assert_eq!(fs::read(&file).unwrap(), b"# New\r\n\ttext\0\n");
    assert_eq!(listing(&states), before);
    assert!(recovery.is_dir());
    assert!(listing(&recovery).is_empty());
}

/// S2: refused, saying why; the file unchanged; the document still the
/// file's, unsaved (the editor keeps its text: e2e).
#[cfg(target_os = "linux")]
#[test]
fn s2_a_read_only_file_is_refused_and_unchanged() {
    let dir = TempDir::new("s2");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let error = save_state(&app, &states, "read-only.md", "new").unwrap_err();
    assert!(error.contains("the file can't be written"), "{error}");
    assert!(error.contains("Permission denied"), "{error}");
    assert!(error.contains("nothing was written"), "{error}");
    assert_eq!(
        fs::read(states.join("read-only.md")).unwrap(),
        b"# Read-only\n"
    );
    assert_eq!(app.title(), "• read-only.md — AnotherMD");
    assert!(listing(&dir.0.join("recovery")).is_empty());
}

/// S3: saved in place; nothing made in the read-only folder.
#[cfg(target_os = "linux")]
#[test]
fn s3_a_file_in_a_read_only_folder_is_saved_in_place() {
    let dir = TempDir::new("s3");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let file = states.join("ro-folder/note.md");
    let before = inode(&file);
    assert_eq!(
        save_state(&app, &states, "ro-folder/note.md", "new\n"),
        wrote(&file)
    );
    assert_eq!(fs::read(&file).unwrap(), b"new\n");
    assert_eq!(listing(&states.join("ro-folder")), ["note.md"]);
    assert_eq!(inode(&file), before);
}

/// S4: `getfacl` prints the same before and after; the same inode.
#[cfg(target_os = "linux")]
#[test]
fn s4_the_acl_is_kept() {
    let dir = TempDir::new("s4");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let file = states.join("acl.md");
    let acl = || run(&states, "getfacl", &["-p", "acl.md"]);
    let before = (acl(), inode(&file));
    assert!(before.0.contains("user:nobody:---"), "{}", before.0);
    assert_eq!(
        save_state(&app, &states, "acl.md", "nobody may read this\n"),
        wrote(&file)
    );
    assert_eq!((acl(), inode(&file)), before);
    assert_eq!(fs::read(&file).unwrap(), b"nobody may read this\n");
}

/// S5: the extended attribute is still there.
#[cfg(target_os = "linux")]
#[test]
fn s5_an_extended_attribute_is_kept() {
    let dir = TempDir::new("s5");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let attributes = || run(&states, "getfattr", &["-d", "xattr.md"]);
    let before = attributes();
    assert!(before.contains("user.anothermd-test=\"keep\""), "{before}");
    let file = states.join("xattr.md");
    assert_eq!(save_state(&app, &states, "xattr.md", "new\n"), wrote(&file));
    assert_eq!(attributes(), before);
}

/// S6: saved through a, b shows the new text; the same inode, 2 links.
#[cfg(target_os = "linux")]
#[test]
fn s6_a_hard_link_sees_the_new_text() {
    use std::os::unix::fs::MetadataExt;
    let dir = TempDir::new("s6");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let a = states.join("hardlink-a.md");
    let b = states.join("hardlink-b.md");
    let before = inode(&a);
    assert_eq!(
        save_state(&app, &states, "hardlink-a.md", "through a\n"),
        wrote(&a)
    );
    assert_eq!(fs::read(&b).unwrap(), b"through a\n");
    assert_eq!((inode(&a), inode(&b)), (before, before));
    assert_eq!(fs::metadata(&a).unwrap().nlink(), 2);
}

/// S7: the target gets the text, and the link stays a link.
#[cfg(target_os = "linux")]
#[test]
fn s7_through_a_symlink_the_target_gets_the_text() {
    let dir = TempDir::new("s7");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let link = states.join("symlink.md");
    assert_eq!(
        save_state(&app, &states, "symlink.md", "via the link\n"),
        wrote(&link)
    );
    assert_eq!(
        fs::read(states.join("target.md")).unwrap(),
        b"via the link\n"
    );
    assert!(is_symlink(&link));
    assert_eq!(app.title(), "• symlink.md — AnotherMD");
}

/// S8: the final target gets the text, and both links stay links.
#[cfg(target_os = "linux")]
#[test]
fn s8_through_a_chain_of_symlinks_the_final_target_gets_the_text() {
    let dir = TempDir::new("s8");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let link1 = states.join("link1.md");
    assert_eq!(
        save_state(&app, &states, "link1.md", "via the chain\n"),
        wrote(&link1)
    );
    assert_eq!(
        fs::read(states.join("chain-target.md")).unwrap(),
        b"via the chain\n"
    );
    assert!(is_symlink(&link1) && is_symlink(&states.join("link2.md")));
}

/// S9: never replaced by a regular file. A dangling link can't be opened
/// (there is nothing to read); Save As to it, from an untitled document,
/// creates its target through it. If the target is deleted after
/// that, the link dangles again under an open document: Save asks, as for
/// any file deleted since (S11), and agreeing makes the target again
/// through the link.
#[cfg(target_os = "linux")]
#[test]
fn s9_a_dangling_symlink_stays_a_symlink_and_its_target_is_made_through_it() {
    let dir = TempDir::new("s9");
    let states = states(&dir);
    let app = App::new(&dir.0.join("recovery"));
    let dangling = states.join("dangling.md");
    let error = app.open(&dangling).unwrap_err();
    assert!(error.contains("No such file"), "{error}");
    let id = app.new_document();
    assert_eq!(
        app.save_as(id, &dangling, "made through it\n"),
        wrote(&dangling)
    );
    assert!(is_symlink(&dangling));
    assert_eq!(
        fs::read(states.join("missing.md")).unwrap(),
        b"made through it\n"
    );
    // Then Save writes there too.
    assert_eq!(app.save(id, "again\n"), wrote(&dangling));
    assert_eq!(fs::read(states.join("missing.md")).unwrap(), b"again\n");
    assert!(is_symlink(&dangling));
    // The target deleted while the document is open.
    fs::remove_file(states.join("missing.md")).unwrap();
    assert_eq!(app.save(id, "third\n"), Ok(Err(Conflict::Deleted)));
    assert!(is_symlink(&dangling));
    assert!(!states.join("missing.md").exists());
    assert_eq!(app.save_over(id, "third\n"), wrote(&dangling));
    assert!(is_symlink(&dangling));
    assert_eq!(fs::read_link(&dangling).unwrap(), Path::new("missing.md"));
    assert_eq!(fs::read(states.join("missing.md")).unwrap(), b"third\n");
}

/// The fixtures' plain.md, made without the state script, for the cases that
/// run everywhere.
fn plain(dir: &Path) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    let file = dir.join("plain.md");
    fs::write(&file, "# Plain file\n\nOriginal text.\n").unwrap();
    file
}

/// S10: changed on disk after it was opened. Save asks (`Changed`) and
/// writes nothing. Cancel calls nothing more: the disk's version stays, and
/// the next Save asks again. Overwrite writes over that version, and no
/// newer one.
#[test]
fn s10_a_file_changed_since_it_was_opened_is_asked_about_before_overwriting() {
    let dir = TempDir::new("s10");
    let recovery = dir.0.join("recovery");
    let file = plain(&dir.0.join("docs"));
    let app = App::new(&recovery);
    let (id, ..) = app.open(&file).unwrap();
    app.edited(id);
    fs::write(&file, "# Changed outside\n").unwrap();

    assert_eq!(app.save(id, "mine\n"), Ok(Err(Conflict::Changed)));
    assert_eq!(fs::read(&file).unwrap(), b"# Changed outside\n");
    assert_eq!(app.title(), "• plain.md — AnotherMD");
    // Cancelled. Saving again asks again, and so does agreeing to an
    // older version than the one there now.
    assert_eq!(app.save(id, "mine\n"), Ok(Err(Conflict::Changed)));
    fs::write(&file, "# Changed again\n").unwrap();
    assert_eq!(app.save_over(id, "mine\n"), Ok(Err(Conflict::Changed)));
    assert_eq!(fs::read(&file).unwrap(), b"# Changed again\n");
    // Overwrite.
    assert_eq!(app.save_over(id, "mine\n"), wrote(&file));
    assert_eq!(fs::read(&file).unwrap(), b"mine\n");
    // From then on the file is as last saved, so Save just saves.
    assert_eq!(app.save(id, "mine, again\n"), wrote(&file));
    assert_eq!(listing(&dir.0.join("docs")), ["plain.md"]);
    assert!(listing(&recovery).is_empty());
}

/// S11: deleted after it was opened. Save asks (`Deleted`), writing
/// nothing; the text stays in the editor. Save anyway makes the file again;
/// Save As writes elsewhere; Cancel does nothing.
#[test]
fn s11_a_file_deleted_since_it_was_opened_is_asked_about() {
    let dir = TempDir::new("s11");
    let file = plain(&dir.0.join("docs"));
    let app = App::new(&dir.0.join("recovery"));
    let (id, ..) = app.open(&file).unwrap();
    app.edited(id);
    fs::remove_file(&file).unwrap();

    assert_eq!(app.save(id, "mine\n"), Ok(Err(Conflict::Deleted)));
    assert!(!file.exists());
    // Cancel, then Save As.
    let elsewhere = dir.0.join("docs/elsewhere.md");
    assert_eq!(app.save_as(id, &elsewhere, "mine\n"), wrote(&elsewhere));
    assert_eq!(fs::read(&elsewhere).unwrap(), b"mine\n");
    assert!(!file.exists());

    // Save anyway.
    let file = plain(&dir.0.join("docs"));
    let (id, ..) = app.open(&file).unwrap();
    fs::remove_file(&file).unwrap();
    assert_eq!(app.save(id, "again\n"), Ok(Err(Conflict::Deleted)));
    assert_eq!(app.save_over(id, "again\n"), wrote(&file));
    assert_eq!(fs::read(&file).unwrap(), b"again\n");
}

/// The write limiter, built once per test process.
#[cfg(target_os = "linux")]
fn write_limiter(dir: &Path) -> PathBuf {
    let library = dir.join("write-limiter.so");
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/write-limiter.c");
    let output = crate::testing::output(
        std::process::Command::new("cc")
            .args(["-shared", "-fPIC", "-O2", "-o"])
            .arg(&library)
            .arg(source)
            .arg("-ldl"),
    )
    .expect("S12 and S13 need a C compiler, `cc`");
    assert!(
        output.status.success(),
        "{}",
        crate::testing::printed(&output)
    );
    library
}

/// The text of S12's and S13's file, before and after: 16 KiB of `A`s, and
/// what the save writes, 32 KiB of `B`s.
#[cfg(target_os = "linux")]
fn before_and_after() -> (String, String) {
    ("A".repeat(16 * 1024), "B".repeat(32 * 1024))
}

/// Set in S12's and S13's own processes, to the test's folder.
#[cfg(target_os = "linux")]
const LIMITED: &str = "ANOTHERMD_TEST_LIMITED";

/// Run test `name` in a process of its own with the write limiter, which
/// stops writes to `file` at byte 4,096, then does `then`.
#[cfg(target_os = "linux")]
fn limited(name: &str, dir: &Path, file: &Path, then: &str) -> std::process::Output {
    crate::testing::output(&mut limited_command(name, dir, file, then, &[])).unwrap()
}

/// `limited`'s command, to start it and go on while it runs, with `more`
/// of the write limiter's settings (its pauses).
#[cfg(target_os = "linux")]
fn limited_command(
    name: &str,
    dir: &Path,
    file: &Path,
    then: &str,
    more: &[(&str, &std::ffi::OsStr)],
) -> std::process::Command {
    let library = write_limiter(dir);
    let test = module_path!().split_once("::").unwrap().1;
    let mut env = vec![
        (LIMITED, dir.as_os_str()),
        ("LD_PRELOAD", library.as_os_str()),
        ("ANOTHERMD_LIMIT_PATH", file.as_os_str()),
        ("ANOTHERMD_LIMIT_AT", "4096".as_ref()),
        ("ANOTHERMD_LIMIT_THEN", then.as_ref()),
    ];
    env.extend_from_slice(more);
    crate::testing::rerun_command(&format!("{test}::{name}"), "", &env)
}

/// Start S13's save, `name`'s process, with `more` of the write limiter's
/// settings, and wait until it has paused, making the file `pause`.
#[cfg(target_os = "linux")]
fn start_paused(
    name: &str,
    dir: &Path,
    file: &Path,
    pause: &Path,
    more: &[(&str, &std::ffi::OsStr)],
) -> std::process::Child {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let mut saving = crate::testing::spawn(
        limited_command(name, dir, file, "kill", more)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .unwrap();
    let started = Instant::now();
    while !pause.exists() {
        if let Some(status) = saving.try_wait().unwrap() {
            let output = saving.wait_with_output().unwrap();
            panic!(
                "the save ended ({status}) before its pause: {}",
                crate::testing::printed(&output)
            );
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "the save never reached its pause"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    saving
}

/// In S13's processes to be killed: open `docs/a.md` in `dir`, edit it, and
/// save `after` over it, keeping copies in `dir`'s `recovery`. The write
/// limiter kills the process part-way through the save's write.
#[cfg(target_os = "linux")]
fn save_and_be_killed(dir: &Path, after: &str) -> ! {
    let app = App::new(&dir.join("recovery"));
    let (id, ..) = app.open(&dir.join("docs/a.md")).unwrap();
    app.edited(id);
    let saved = app.save(id, after);
    panic!("the save wasn't killed: {saved:?}");
}

/// S12: the disk fills part-way through the write, inside the old text
/// (the write limiter's `enospc`). A clear error; the original is byte for
/// byte as it was; the recovery copy is cleaned up; the document is still
/// unsaved. (document.rs's `a_write_cut_off_part_way_leaves_the_file_as_it_was`
/// is the same with the kernel's own limit, `ulimit -f`.)
#[cfg(target_os = "linux")]
#[test]
fn s12_a_full_disk_leaves_the_original_byte_identical() {
    let (before, after) = before_and_after();
    if let Some(dir) = std::env::var_os(LIMITED) {
        // In the limited process.
        let dir = PathBuf::from(dir);
        let app = App::new(&dir.join("recovery"));
        let (id, ..) = app.open(&dir.join("docs/a.md")).unwrap();
        app.edited(id);
        let error = app.save(id, &after).unwrap_err();
        assert!(error.contains("No space left on device"), "{error}");
        assert!(error.contains("the file was left as it was"), "{error}");
        assert_eq!(app.title(), "• a.md — AnotherMD");
        return;
    }
    let dir = TempDir::new("s12");
    fs::create_dir(dir.0.join("docs")).unwrap();
    let file = dir.0.join("docs/a.md");
    fs::write(&file, &before).unwrap();
    let output = limited(
        "s12_a_full_disk_leaves_the_original_byte_identical",
        &dir.0,
        &file,
        "enospc",
    );
    let printed = crate::testing::printed(&output);
    assert!(output.status.success(), "{printed}");
    assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    assert_eq!(listing(&dir.0.join("docs")), ["a.md"]);
    assert!(dir.0.join("recovery").is_dir());
    assert!(listing(&dir.0.join("recovery")).is_empty());
}

/// S13 (and S16 through a real save): the app is killed with SIGKILL 4,096
/// bytes into the write (the write limiter's `kill`), leaving 4 KiB of new
/// text over 12 KiB of old. Its recovery copy is in the private folder,
/// 0700 and 0600, and nothing is beside the document. The next launch
/// offers it, with the file and the time; so does opening the file.
/// Restoring gives back the text from before the save, byte for byte, and
/// opens it.
#[cfg(target_os = "linux")]
#[test]
fn s13_after_a_kill_mid_save_the_next_launch_offers_the_text_back() {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::process::ExitStatusExt;
    let (before, after) = before_and_after();
    if let Some(dir) = std::env::var_os(LIMITED) {
        // In the process to be killed.
        save_and_be_killed(Path::new(&dir), &after);
    }
    let dir = TempDir::new("s13");
    fs::create_dir(dir.0.join("docs")).unwrap();
    let file = dir.0.join("docs/a.md");
    fs::write(&file, &before).unwrap();
    let started = std::time::SystemTime::now();
    let output = limited(
        "s13_after_a_kill_mid_save_the_next_launch_offers_the_text_back",
        &dir.0,
        &file,
        "kill",
    );
    assert_eq!(
        output.status.signal(),
        Some(9),
        "{}",
        crate::testing::printed(&output)
    );
    // Killed mid-write: the file is part new, part old.
    let mixed = format!("{}{}", &after[..4096], &before[4096..]);
    assert_eq!(fs::read_to_string(&file).unwrap(), mixed);
    let recovery = dir.0.join("recovery");
    let copies = listing(&recovery);
    assert_eq!(copies.len(), 1, "{copies:?}");
    let mode = |path: &Path| fs::metadata(path).unwrap().mode() & 0o777;
    assert_eq!(mode(&recovery), 0o700);
    assert_eq!(mode(&recovery.join(&copies[0])), 0o600);
    assert_eq!(listing(&dir.0.join("docs")), ["a.md"]);

    // The next launch, which takes the copy's lock and lets go of it, then
    // takes it again.
    let _quiet = no_spawns();
    let app = App::new(&recovery);
    let offers = app.offers();
    assert_eq!(offers.len(), 1, "{offers:?}");
    assert_eq!(offers[0].path, file.display().to_string());
    let millis = |time: std::time::SystemTime| {
        time.duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
    };
    // The offer's time is the save's, during the test. Both are read from
    // the wall clock, which time sync can step back or forward a little
    // while the test runs (WSL2 does), so give or take a few seconds.
    let slack = 5_000;
    let (from, to) = (
        millis(started) - slack,
        millis(std::time::SystemTime::now()) + slack,
    );
    let saved_at = offers[0].saved_at;
    assert!(
        (from..=to).contains(&saved_at),
        "saved at {saved_at}, not within {from}..={to}"
    );
    // Opening the file offers the same copy.
    let (_, _, contents, offered) = app.open(&file).unwrap();
    assert_eq!(contents, mixed);
    assert_eq!(offered, offers);

    let (id, _, contents, offered) = app.answer(offers[0].id, true).unwrap().unwrap();
    assert_eq!(contents, before);
    assert!(offered.is_empty());
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    assert_eq!(app.title(), "a.md — AnotherMD");
    assert!(listing(&recovery).is_empty());
    // And it saves as any document does.
    assert_eq!(app.save(id, "after\n"), wrote(&file));
}

/// S13 with a second copy of the app: a save is paused after its recovery
/// copy is on disk, before the document's first byte, while the copy still
/// holds exactly what the file holds. Another process starts the app, and
/// opens the file: its scans neither remove the save's copy (S14's rule
/// for leftovers) nor offer it. The save goes on, and is killed 4,096
/// bytes into its write. The copy is still there, and the next launch
/// offers it and restores the file byte for byte.
#[cfg(target_os = "linux")]
#[test]
fn s13_a_second_app_starting_mid_save_leaves_the_saves_copy_alone() {
    use std::os::unix::process::ExitStatusExt;
    let (before, after) = before_and_after();
    if let Some(dir) = std::env::var_os(LIMITED) {
        // In the process to be paused, then killed.
        save_and_be_killed(Path::new(&dir), &after);
    }
    let dir = TempDir::new("s13-second-app");
    fs::create_dir(dir.0.join("docs")).unwrap();
    let file = dir.0.join("docs/a.md");
    fs::write(&file, &before).unwrap();
    let pause = dir.0.join("paused");
    let saving = start_paused(
        "s13_a_second_app_starting_mid_save_leaves_the_saves_copy_alone",
        &dir.0,
        &file,
        &pause,
        &[("ANOTHERMD_LIMIT_PAUSE", pause.as_os_str())],
    );

    // Paused: the copy is on disk, and the file not yet touched.
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    let recovery = dir.0.join("recovery");
    let copies = listing(&recovery);
    assert_eq!(copies.len(), 1, "{copies:?}");
    let _quiet = no_spawns();
    // The second app starts, then opens the file.
    let second = App::new(&recovery);
    assert!(second.offers().is_empty());
    let (_, _, contents, offered) = second.open(&file).unwrap();
    assert_eq!(contents, before);
    assert!(offered.is_empty());
    assert_eq!(listing(&recovery), copies);

    // The save goes on, and is killed 4,096 bytes into its write.
    fs::remove_file(&pause).unwrap();
    let output = saving.wait_with_output().unwrap();
    assert_eq!(
        output.status.signal(),
        Some(9),
        "{}",
        crate::testing::printed(&output)
    );
    let mixed = format!("{}{}", &after[..4096], &before[4096..]);
    assert_eq!(fs::read_to_string(&file).unwrap(), mixed);
    assert_eq!(listing(&recovery), copies);

    // The next launch.
    let app = App::new(&recovery);
    let offers = app.offers();
    assert_eq!(offers.len(), 1, "{offers:?}");
    assert_eq!(offers[0].path, file.display().to_string());
    let (_, _, contents, _) = app.answer(offers[0].id, true).unwrap().unwrap();
    assert_eq!(contents, before);
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    assert!(listing(&recovery).is_empty());
}

/// S13 at the one moment a save's recovery copy isn't locked: just made,
/// before the save takes its lock. The save is paused there. A second app
/// starts, finds the copy empty, takes it for one cut short and removes
/// it. The save finds its copy gone and makes another before writing the
/// document; killed 4,096 bytes into that write, it has left a copy, which
/// the next launch offers and restores byte for byte.
#[cfg(target_os = "linux")]
#[test]
fn s13_a_second_app_starting_as_a_save_makes_its_copy_leaves_one_to_restore() {
    use std::os::unix::process::ExitStatusExt;
    let (before, after) = before_and_after();
    if let Some(dir) = std::env::var_os(LIMITED) {
        // In the process to be paused, then killed.
        save_and_be_killed(Path::new(&dir), &after);
    }
    let dir = TempDir::new("s13-as-made");
    fs::create_dir(dir.0.join("docs")).unwrap();
    let file = dir.0.join("docs/a.md");
    fs::write(&file, &before).unwrap();
    let pause = dir.0.join("paused");
    let recovery = dir.0.join("recovery");
    let saving = start_paused(
        "s13_a_second_app_starting_as_a_save_makes_its_copy_leaves_one_to_restore",
        &dir.0,
        &file,
        &pause,
        &[
            ("ANOTHERMD_LIMIT_LOCK_PAUSE", pause.as_os_str()),
            ("ANOTHERMD_LIMIT_LOCK_DIR", recovery.as_os_str()),
        ],
    );

    // Paused: the copy made, empty, and not yet locked.
    let made = listing(&recovery);
    assert_eq!(made.len(), 1, "{made:?}");
    assert_eq!(fs::metadata(recovery.join(&made[0])).unwrap().len(), 0);
    let _quiet = no_spawns();
    let second = App::new(&recovery);
    assert!(second.offers().is_empty());
    assert!(listing(&recovery).is_empty());

    fs::remove_file(&pause).unwrap();
    let output = saving.wait_with_output().unwrap();
    assert_eq!(
        output.status.signal(),
        Some(9),
        "{}",
        crate::testing::printed(&output)
    );
    let mixed = format!("{}{}", &after[..4096], &before[4096..]);
    assert_eq!(fs::read_to_string(&file).unwrap(), mixed);
    let copies = listing(&recovery);
    assert_eq!(copies.len(), 1, "{copies:?}");
    assert_ne!(copies, made);

    // The next launch.
    let app = App::new(&recovery);
    let offers = app.offers();
    assert_eq!(offers.len(), 1, "{offers:?}");
    let (_, _, contents, _) = app.answer(offers[0].id, true).unwrap().unwrap();
    assert_eq!(contents, before);
    assert_eq!(fs::read_to_string(&file).unwrap(), before);
    assert!(listing(&recovery).is_empty());
}

/// S14: a leftover copy the same as the file on disk goes without a word,
/// at launch and when the file is opened.
#[test]
fn s14_a_leftover_copy_identical_to_the_file_is_discarded_silently() {
    let _quiet = no_spawns();
    let dir = TempDir::new("s14");
    let recovery = dir.0.join("recovery");
    let file = plain(&dir.0.join("docs"));
    let bytes = fs::read(&file).unwrap();
    // As left by a save stopped before it wrote, or after it flushed.
    let _ = Recovery::at(Some(recovery.clone()))
        .keep(&file, &bytes)
        .unwrap();
    assert_eq!(listing(&recovery).len(), 1);
    let app = App::new(&recovery);
    assert!(app.offers().is_empty());
    assert!(listing(&recovery).is_empty());

    let _ = Recovery::at(Some(recovery.clone()))
        .keep(&file, &bytes)
        .unwrap();
    let (.., offers) = app.open(&file).unwrap();
    assert!(offers.is_empty());
    assert!(listing(&recovery).is_empty());
    assert_eq!(fs::read(&file).unwrap(), bytes);
}

/// S15: the recovery folder can't be written. Save aborts before touching
/// the document, saying why: a file where the folder should be, and, on
/// Unix, a folder made read-only.
#[test]
fn s15_no_recovery_copy_no_save() {
    let dir = TempDir::new("s15");
    let file = plain(&dir.0.join("docs"));
    let before = (
        fs::read(&file).unwrap(),
        fs::metadata(&file).unwrap().modified().unwrap(),
    );
    let in_the_way = dir.0.join("not-a-folder");
    fs::write(&in_the_way, "").unwrap();
    #[cfg(unix)]
    let read_only = {
        use std::os::unix::fs::PermissionsExt;
        let read_only = dir.0.join("read-only");
        fs::create_dir(&read_only).unwrap();
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o500)).unwrap();
        Some(read_only)
    };
    #[cfg(not(unix))]
    let read_only: Option<PathBuf> = None;
    for folder in std::iter::once(in_the_way.clone()).chain(read_only) {
        let app = App::new(&folder);
        let (id, ..) = app.open(&file).unwrap();
        app.edited(id);
        let error = app.save(id, "new\n").unwrap_err();
        assert!(error.contains("nothing was written"), "{error}");
        assert!(
            error.contains("a recovery copy of the file couldn't be kept"),
            "{error}"
        );
        assert!(error.contains(&folder.display().to_string()), "{error}");
        let after = (
            fs::read(&file).unwrap(),
            fs::metadata(&file).unwrap().modified().unwrap(),
        );
        assert_eq!(after, before);
        assert_eq!(app.title(), "• plain.md — AnotherMD");
        if folder != in_the_way {
            assert!(listing(&folder).is_empty());
        }
    }
    assert_eq!(listing(&dir.0.join("docs")), ["plain.md"]);
}

/// S17: a 5 MB file (bench/gen-large.mjs) saves; how long it takes is
/// printed (`cargo test -- --nocapture`).
#[test]
fn s17_a_5_mb_file_saves() {
    let dir = TempDir::new("s17");
    let file = dir.0.join("large-5mb.md");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("../bench/gen-large.mjs");
    let output = crate::testing::output(
        std::process::Command::new("node")
            .arg(generator)
            .arg("--out")
            .arg(&file),
    )
    .expect("S17 needs Node, to run bench/gen-large.mjs");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let recovery = dir.0.join("recovery");
    let app = App::new(&recovery);
    let (id, _, contents, _) = app.open(&file).unwrap();
    assert!(contents.len() >= 5 * 1024 * 1024);
    let edited = format!("{contents}X");
    let started = std::time::Instant::now();
    assert_eq!(app.save(id, &edited), wrote(&file));
    let took = started.elapsed();
    eprintln!(
        "S17: saved {} bytes over {} in {:.1} ms ({} build)",
        edited.len(),
        contents.len(),
        took.as_secs_f64() * 1000.0,
        if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        }
    );
    assert_eq!(fs::read(&file).unwrap(), edited.as_bytes());
    assert!(listing(&recovery).is_empty());
}

/// W1 to W5: the Windows CI job runs these. W6, a file in a
/// OneDrive folder, is manual: it needs a OneDrive account and its sync
/// client, which CI doesn't have.
#[cfg(windows)]
mod windows {
    use super::*;
    use std::process::Command;

    /// `path` as a command-line tool takes it: without the `\\?\` that
    /// canonicalizing put in front (TempDir's paths are canonical).
    fn for_tools(path: &Path) -> &std::ffi::OsStr {
        let text = path.to_str().unwrap();
        text.strip_prefix(r"\\?\").unwrap_or(text).as_ref()
    }

    /// Run `command` with `args`, and return what it printed.
    fn run(command: &str, args: &[&std::ffi::OsStr]) -> String {
        let output = crate::testing::output(Command::new(command).args(args)).unwrap();
        assert!(
            output.status.success(),
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    /// W1: the read-only attribute: refused, as S2.
    #[test]
    fn w1_the_read_only_attribute_is_refused() {
        let dir = TempDir::new("w1");
        let file = plain(&dir.0.join("docs"));
        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        let app = App::new(&dir.0.join("recovery"));
        let (id, ..) = app.open(&file).unwrap();
        app.edited(id);
        let error = app.save(id, "new\n").unwrap_err();
        assert!(error.contains("the file can't be written"), "{error}");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "# Plain file\n\nOriginal text.\n"
        );
        assert_eq!(app.title(), "• plain.md — AnotherMD");
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        fs::set_permissions(&file, permissions).unwrap();
    }

    /// W2: the hidden attribute is kept.
    #[test]
    fn w2_the_hidden_attribute_is_kept() {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        let dir = TempDir::new("w2");
        let file = plain(&dir.0.join("docs"));
        run("attrib", &["+h".as_ref(), for_tools(&file)]);
        assert_ne!(fs::metadata(&file).unwrap().file_attributes() & HIDDEN, 0);
        let app = App::new(&dir.0.join("recovery"));
        let (id, ..) = app.open(&file).unwrap();
        assert_eq!(app.save(id, "new\n"), wrote(&file));
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
        assert_ne!(fs::metadata(&file).unwrap().file_attributes() & HIDDEN, 0);
    }

    /// W3: a DACL with a deny entry (Guests may not read): `icacls` prints
    /// the same before and after.
    #[test]
    fn w3_a_deny_entry_is_kept() {
        let dir = TempDir::new("w3");
        let file = plain(&dir.0.join("docs"));
        run(
            "icacls",
            &[
                for_tools(&file),
                "/deny".as_ref(),
                "*S-1-5-32-546:(R)".as_ref(),
            ],
        );
        let acl = || run("icacls", &[for_tools(&file)]);
        let before = acl();
        assert!(before.contains("(DENY)"), "{before}");
        let app = App::new(&dir.0.join("recovery"));
        let (id, ..) = app.open(&file).unwrap();
        assert_eq!(app.save(id, "new\n"), wrote(&file));
        assert_eq!(acl(), before);
    }

    /// W4: a downloaded file's Zone.Identifier stream is kept.
    #[test]
    fn w4_the_zone_identifier_stream_is_kept() {
        let dir = TempDir::new("w4");
        let file = plain(&dir.0.join("docs"));
        let mut stream = file.clone().into_os_string();
        stream.push(":Zone.Identifier");
        let zone = "[ZoneTransfer]\r\nZoneId=3\r\n";
        fs::write(&stream, zone).unwrap();
        let app = App::new(&dir.0.join("recovery"));
        let (id, ..) = app.open(&file).unwrap();
        assert_eq!(app.save(id, "new\n"), wrote(&file));
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
        assert_eq!(fs::read_to_string(&stream).unwrap(), zone);
    }

    /// W5: another handle has the file open without sharing it. Save tries
    /// for about two seconds, then fails, saying why, with nothing written;
    /// let go of meanwhile, the file is saved.
    #[test]
    fn w5_a_file_another_program_holds_is_retried_then_refused() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = TempDir::new("w5");
        let file = plain(&dir.0.join("docs"));
        let recovery = dir.0.join("recovery");
        let app = App::new(&recovery);
        let (id, ..) = app.open(&file).unwrap();
        let hold = || {
            fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&file)
                .unwrap()
        };

        let held = hold();
        let started = std::time::Instant::now();
        let error = app.save(id, "new\n").unwrap_err();
        assert!(started.elapsed() >= std::time::Duration::from_millis(1500));
        assert!(error.contains("os error 32"), "{error}");
        assert!(error.contains("nothing was written"), "{error}");
        drop(held);
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            "# Plain file\n\nOriginal text.\n"
        );
        assert!(listing(&recovery).is_empty());

        let held = hold();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(held);
        });
        assert_eq!(app.save(id, "new\n"), wrote(&file));
        release.join().unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
    }
}
