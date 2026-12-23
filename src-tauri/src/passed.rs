// A file passed to the app: on the command line, or by the OS through the
// file association for `.md` and `.markdown` (tauri.conf.json,
// `bundle.fileAssociations`), or by a second launch of the app, which
// hands its file to the one running.
//
// Where it comes from:
// - The command line: `AnotherMD <file>`. The first argument that isn't a
//   flag (one starting with `-`) is the file; the rest are ignored. A
//   relative path is resolved from the working directory. On Windows and
//   Linux, the file association starts the app this way too, so this
//   covers it.
// - A second launch, on Windows and Linux: starting the app while
//   it runs, as opening a `.md` file from Explorer does, hands the second
//   launch's command line and working directory to the app running, and
//   the second launch exits ("A second launch", below). The app running
//   reads them as it reads its own, and brings its window to the front,
//   file or not.
// - On macOS, the OS passes files as an event (`RunEvent::Opened`), at
//   launch and while the app runs, to the copy already running. Only the
//   first file URL counts.
//
// The files wait here, in Rust, until the webview opens them; the webview
// never has their paths, except for display once they are open. As it
// starts, the webview asks for a file waiting (`open_passed` with no
// request): the command line's, or the first one passed before it asked.
// From then on, Rust tells the webview about every other file passed
// (`Notice::Open`, unsaved.rs) as soon as there is a page to tell: at
// once, if the page has given its channel for notices, or else once it
// does. Either way the webview opens it as it opens any file (`openWith()`
// in src/document.ts): in a new tab, or, if a tab has it open already, by
// making that tab active. Rust reads it through the open path every open
// takes (`open_path`, document.rs), which records it in the recent files.
// A file that can't be read is opened by no one: the webview says why.
//
// Each file passed waits its own turn, in the order they came, and is
// opened at most once: a notice's request opens the file it told of, and
// the start's request the first file no notice has told of. A page loaded
// again (page.rs) is told again about every file still waiting as it gives
// its channel, those the page before it was told about included, since
// that page may have gone before it asked for one. Before tabs, a file
// passed while another was still waiting took its place, as one window
// showed one document. With tabs, and a second
// launch for each file opened from Explorer, that dropped files the user
// had asked for: open three at once as the app starts, and only the last
// one opened.
//
// A second launch (tauri-plugin-single-instance, Windows and Linux):
// - The plugin is set up in `Builder::build` (main.rs), before the window
//   is made and before the app's own setup reads the session, the recent
//   files and the recovery copies. A second launch hands over its command
//   line and working directory there, and exits, so it reads and writes
//   nothing of the app's. On Windows the plugin finds the app running by
//   a named mutex, and sends them to a hidden window of the app's; on
//   Linux it calls the app running by its name on the D-Bus session bus.
//   Without a session bus, each launch is an app of its own, as before.
// - The plugin hands them over as text: any part of an argument or of the
//   working directory that isn't valid Unicode is replaced (U+FFFD), so
//   such a path isn't found, and the webview says so.
// - A relative path is resolved from the second launch's working
//   directory, never the running app's. If the second launch had none (it
//   had been removed), its file is ignored: resolved from the running
//   app's, it could be another file.
// - The window comes to the front from Rust: the webview has no window
//   permission.
//
// A second launch while the app closes. The plugin keeps its lock
// until the app exits, so a launch once the window's close is final (while
// a save still writes, say) is handed to an app whose window is going, and
// the webview, which starts nothing once its answer to close is taken
// (src/document.ts, `oneActionAtATime()`), never opens its file. So:
// - Once the window is going (`close_now`, unsaved.rs), no file is taken
//   for it (`Passed::close`): every file passed stays waiting. The close
//   marks this under the documents' lock, and a file is taken only under
//   that lock too (`open_waiting`), so none is taken and then read for a
//   window that has gone.
// - As the app exits (`RunEvent::Exit`, `on_exit`), it first gives up the
//   plugin's lock, so a launch from then on is an app of its own. Then it
//   starts a new app for each file a second launch handed over that is
//   still waiting, in the order they came, as a launch from Explorer
//   would: the app's own binary, with the file as its argument and no
//   shell. Each starts as the app does: the last session's tabs, then its
//   file. A second launch this app hears of after that starts a new app
//   too (`Pass::NewApp`), so none is lost between the two. The command
//   line's file isn't started again: the user closed the window before it
//   opened. Nor is a file the OS passed on macOS, which has no such
//   plugin.
// - Limits. Several files waiting start an app each, at once: the first to
//   take the lock is the app, and the others hand theirs to it, so their
//   tabs may come in another order. On Windows, a launch that found the
//   lock just before it went, and calls the hidden window as it goes,
//   exits without handing its file over, as before; the moment is now
//   only the one the app takes to give up the lock. On Linux, a launch
//   heard just as the lock goes may see an error, though its file opens.
//
// Reuse check: Tauri's own file-associations example
// (examples/file-associations in the tauri repo, MIT or Apache-2.0) reads
// `std::env::args()` on Windows and Linux, skipping flags and taking
// `file://` URLs as paths, and `RunEvent::Opened` on macOS, as this does.
// It hands the paths to the page in a script, which this mustn't: here the
// page gets only a number. tauri-plugin-cli parses arguments to a schema,
// but its results are for the webview to read (`cli:` permissions).
// tauri-plugin-single-instance, Tauri's own (MIT or Apache-2.0), hands a
// second launch's arguments over, and is used here. MarkText's desktop app
// (packages/desktop/src/main/app/index.ts at ce4fc73, MIT) also keeps
// macOS's `open-file` paths until the app is ready and skips `--`
// arguments. On Electron's `second-instance` it resolves paths from the
// second instance's working directory, adds them to the files waiting to
// open rather than replacing any, and with none brings its window to the
// front, as this does. It is Electron code, so nothing to reuse in Rust.
// For a launch while the app closes, the plugin's `destroy` gives up its
// lock, and Tauri's `process::current_binary` finds the app's binary as
// its own `process::restart` does; `restart` starts it with the app's own
// arguments, not a file's, so the few lines that start it are here.
// MarkText's `second-instance` handler doesn't look at whether the app is
// quitting.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::{State, Url};

use crate::document::{self, Documents, Opened, open_path};
use crate::page::Page;
use crate::unsaved::{Notice, Notices};

/// A file passed to the app, waiting for the webview to open it.
struct Waiting {
    path: PathBuf,
    /// Its number: files are numbered from 1, in the order they come. A
    /// notice about it gives the webview this number, as its request.
    number: u64,
    /// Whether the webview has been told about it (`Notice::Open`).
    told: bool,
    /// Whether a second launch handed it over (`launched`): if it is still
    /// waiting as the app exits, a new app opens it (`exit`).
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    handed: bool,
}

/// The files passed to the app that the webview hasn't opened yet.
#[derive(Default)]
pub(crate) struct Passed {
    /// In the order they came.
    waiting: Vec<Waiting>,
    /// How many files have been passed, the command line's included.
    count: u64,
    /// Whether the webview has asked, as it started, for a file waiting
    /// (`take` with no request). Until it has, files wait for that; from
    /// then on, the webview is told about each one.
    asked: bool,
    /// Whether the window is going (`close`): no file is taken for it.
    closed: bool,
    /// Whether the app is exiting, its lock given up (`exit`): a file a
    /// second launch hands over is for a new app.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    exited: bool,
}

impl Passed {
    /// The file named on the command line (`file_argument`), waiting for
    /// the webview to ask for it as it starts. `args` are the arguments
    /// after the program's own name, and `cwd` is the working directory.
    pub(crate) fn from_args(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Self {
        let mut passed = Passed::default();
        if let Some(path) = file_argument(args, cwd) {
            passed.wait(path, false);
        }
        passed
    }

    /// The app's own command line and working directory. Without a
    /// working directory (it has been removed), a relative path stays
    /// relative, and reading it says why it can't be found.
    pub(crate) fn from_command_line() -> Self {
        let cwd = std::env::current_dir().unwrap_or_default();
        Passed::from_args(std::env::args_os().skip(1), &cwd)
    }

    /// `path` waits, after the files waiting already, untold. `handed` is
    /// whether a second launch handed it over. Returns its number.
    fn wait(&mut self, path: PathBuf, handed: bool) -> u64 {
        self.count += 1;
        self.waiting.push(Waiting {
            path,
            number: self.count,
            told: false,
            handed,
        });
        self.count
    }

    /// `path` was passed to the app as it launched or while it runs, and
    /// waits its turn. If the webview has asked for a file waiting as it
    /// started, it is told about this one (`tell`), now if it can be, or
    /// else once it gives its channel (`listening`); if it hasn't asked
    /// yet, the file waits for it to. `handed` is whether a second launch
    /// handed it over. Returns what became of the file.
    fn pass(&mut self, path: PathBuf, notices: &Notices, handed: bool) -> Pass {
        let number = self.wait(path, handed);
        self.tell(notices);
        let told = self
            .waiting
            .iter()
            .any(|waiting| waiting.number == number && waiting.told);
        if told {
            Pass::Told(number)
        } else {
            Pass::Waiting
        }
    }

    /// The OS passed `urls` to the app (macOS's `RunEvent::Opened`): at
    /// launch, or while it runs. The first file URL is passed (`pass`).
    /// URLs that aren't files are ignored, and so are the files after the
    /// first.
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn opened(&mut self, urls: &[Url], notices: &Notices) -> Pass {
        let Some(path) = urls.iter().find_map(file_path) else {
            return Pass::Ignored;
        };
        self.pass(path, notices, false)
    }

    /// A second launch of the app handed over its command line, `args`,
    /// the program's own name first, and its working directory, `cwd`
    /// (Windows and Linux, tauri-plugin-single-instance). The file it
    /// names is read as the app reads its own (`file_argument`), and passed
    /// (`pass`), or, once the app is exiting (`exit`), is for a new app
    /// (`Pass::NewApp`). Nothing is if it names none, or if its path is
    /// relative and `cwd` isn't absolute: the second launch had no working
    /// directory, and the running app's isn't the one meant.
    #[cfg(any(windows, target_os = "linux", test))]
    pub(crate) fn launched(&mut self, args: Vec<String>, cwd: &str, notices: &Notices) -> Pass {
        let args = args.into_iter().skip(1).map(OsString::from);
        match file_argument(args, Path::new(cwd)) {
            Some(path) if path.is_absolute() && self.exited => Pass::NewApp(path),
            Some(path) if path.is_absolute() => self.pass(path, notices, true),
            _ => Pass::Ignored,
        }
    }

    /// The window is going (`close_now`, unsaved.rs): no file is taken for
    /// it from now on (`take`), so each file passed stays waiting, for a
    /// new app as the app exits (`exit`).
    pub(crate) fn close(&mut self) {
        self.closed = true;
    }

    /// The app is exiting, and has given up the plugin's lock (`on_exit`).
    /// Returns the files a second launch handed over that are still
    /// waiting, in the order they came, each for a new app; from now on, a
    /// file a second launch hands over is for a new app too (`launched`).
    /// The command line's file, and any the OS passed, stay.
    #[cfg(any(windows, target_os = "linux", test))]
    pub(crate) fn exit(&mut self) -> Vec<PathBuf> {
        self.exited = true;
        let (handed, kept) = std::mem::take(&mut self.waiting)
            .into_iter()
            .partition(|waiting| waiting.handed);
        self.waiting = kept;
        handed.into_iter().map(|waiting| waiting.path).collect()
    }

    /// The webview has given its channel for notices (`notices`,
    /// unsaved.rs): tell it about the files waiting that it should have
    /// been told about, and hasn't (`tell`): those passed after the webview
    /// asked as it started, but before this channel came, or while the last
    /// one failed.
    ///
    /// A page gives its channel once, as it starts, so a new channel is a
    /// page loaded again (page.rs), and every file still waiting is told
    /// about again, through it: the page that went may have been
    /// told about one and gone before its request reached Rust, and its
    /// request, arriving late, takes nothing (`open_passed`). A file the
    /// page that went did take is no longer waiting, and its document is
    /// the new page's once it takes the documents over (session.rs). The
    /// channel of the page that went, reaching Rust after the new page's,
    /// is refused (`Notices::listen_from`), and tells nothing.
    pub(crate) fn listening(&mut self, notices: &Notices) {
        for waiting in &mut self.waiting {
            waiting.told = false;
        }
        self.tell(notices);
    }

    /// Tell the webview about each file waiting that it hasn't been told
    /// about, in order (`Notice::Open`), if the webview has asked for a
    /// file waiting as it started (until then, files wait for that), and
    /// there is a page to tell. A notice that can't be sent leaves its
    /// file, and those after it, untold, for the next page's channel.
    fn tell(&mut self, notices: &Notices) {
        if !self.asked {
            return;
        }
        for waiting in self.waiting.iter_mut().filter(|waiting| !waiting.told) {
            let notice = Notice::Open {
                request: waiting.number,
            };
            if notices.send(notice).is_none() {
                return;
            }
            waiting.told = true;
        }
    }

    /// The file the webview asks to open, which stops waiting: for
    /// `request`, the number of the notice that told of it, that file;
    /// with no request, as the webview starts, the first file no notice has
    /// told of. `None` if there isn't one, or if the window is going
    /// (`close`): the file stays waiting. Once the webview has asked as it
    /// started, it is told about every other file waiting (`tell`).
    pub(crate) fn take(&mut self, request: Option<u64>, notices: &Notices) -> Option<PathBuf> {
        if self.closed {
            return None;
        }
        let index = match request {
            Some(request) => self
                .waiting
                .iter()
                .position(|waiting| waiting.number == request),
            None => {
                self.asked = true;
                self.waiting.iter().position(|waiting| !waiting.told)
            }
        };
        let path = index.map(|index| self.waiting.remove(index).path);
        self.tell(notices);
        path
    }
}

/// What became of a file passed while the app runs, or as it launches
/// (`Passed::opened`, `Passed::launched`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Pass {
    /// No file was passed.
    Ignored,
    /// It waits: for the webview to ask, as it starts, or for its channel.
    Waiting,
    /// The webview was told about it, as this request.
    Told(u64),
    /// The app is exiting: a new app is to open it (`start_app`).
    #[cfg(any(windows, target_os = "linux", test))]
    NewApp(PathBuf),
}

/// The file named in `args`, the command line's arguments after the
/// program's own name: the first that isn't empty or a flag (starting with
/// `-`). The rest are ignored. A `file:` URL is taken as the path it names.
/// A relative path is resolved from `cwd`, the working directory, and `.`
/// is dropped from it; `..` is kept, as a symlink may come before it. The
/// path is otherwise kept as given, as an open dialog's is.
pub(crate) fn file_argument(
    args: impl IntoIterator<Item = OsString>,
    cwd: &Path,
) -> Option<PathBuf> {
    let arg = args
        .into_iter()
        .find(|arg| !arg.is_empty() && !arg.as_encoded_bytes().starts_with(b"-"))?;
    let path = file_url(&arg).unwrap_or_else(|| PathBuf::from(arg));
    Some(cwd.join(path).components().collect())
}

/// The path `arg` names, if it is a `file:` URL, as a desktop may pass a
/// file (Tauri's file-associations example takes them too).
fn file_url(arg: &OsStr) -> Option<PathBuf> {
    let text = arg.to_str()?;
    if !text.get(..5)?.eq_ignore_ascii_case("file:") {
        return None;
    }
    file_path(&Url::parse(text).ok()?)
}

/// The local file `url` names, if it is a `file:` URL of one.
/// `Url::to_file_path` takes any URL without a host, so the scheme is
/// checked first.
fn file_path(url: &Url) -> Option<PathBuf> {
    if url.scheme() != "file" {
        return None;
    }
    url.to_file_path().ok()
}

fn lock(passed: &Mutex<Passed>) -> MutexGuard<'_, Passed> {
    passed.lock().unwrap_or_else(PoisonError::into_inner)
}

fn lock_notices(notices: &Mutex<Notices>) -> MutexGuard<'_, Notices> {
    notices.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Open the file the webview asks for (`Passed::take`), if there is one,
/// through the open path every open takes (`open_path`): a new document,
/// or the one that has the file open already. If it can't be read, it is
/// dropped all the same, and the error says why; nothing else changes.
/// None is taken once the window is going (`Passed::close`).
#[cfg(test)]
pub(crate) fn open_waiting(
    passed: &Mutex<Passed>,
    notices: &Mutex<Notices>,
    state: &Mutex<Documents>,
    request: Option<u64>,
) -> Result<Option<Opened>, String> {
    open_waiting_for(passed, notices, state, request, None)
}

/// `open_waiting`, for a request from `page` (page.rs): a page that has
/// gone takes nothing, and the file waits on.
fn open_waiting_for(
    passed: &Mutex<Passed>,
    notices: &Mutex<Notices>,
    state: &Mutex<Documents>,
    request: Option<u64>,
    page: Option<Page>,
) -> Result<Option<Opened>, String> {
    // The documents first: the window's close marks the files closed under
    // their lock (`close_now`, unsaved.rs), so a file taken here is read
    // before the window goes, or not taken at all, and waits for a new
    // app. Nothing takes the documents while it holds Passed.
    let mut documents = document::lock(state)?;
    if let Some(page) = page {
        documents.for_page(page)?;
    }
    // Neither is held while the file is read: the next file passed waits
    // for neither. Passed first, then Notices: everything that takes both
    // does.
    let path = {
        let mut passed = lock(passed);
        passed.take(request, &lock_notices(notices))
    };
    let Some(path) = path else {
        return Ok(None);
    };
    open_path(&mut documents, path).map(Some)
}

/// Open a file passed to the app: on the command line, by the OS through
/// the file association, or by a second launch. `request` is the number of
/// the `open` notice that told the webview of it (unsaved.rs); without
/// one, as the webview starts, it is the first file no notice has told of.
/// Returns it as `open_file` does (a new document, or the one that has the
/// file open already), or `null` if there is no such file: none was
/// passed, or it has been opened already. Rejects, saying why, if the file
/// can't be read, which leaves it waiting no more.
///
/// A page that has gone (page.rs) takes nothing.
#[tauri::command]
pub async fn open_passed(
    page: Page,
    request: Option<u64>,
    passed: State<'_, Mutex<Passed>>,
    notices: State<'_, Mutex<Notices>>,
    state: State<'_, Mutex<Documents>>,
) -> Result<Option<Opened>, String> {
    open_waiting_for(&passed, &notices, &state, request, Some(page))
}

/// macOS: the OS passed files to the app (`RunEvent::Opened`), from
/// Finder's Open or Open With, a double-click on a `.md` or `.markdown`
/// file, or `open`. See `Passed::opened`. On the main thread, so it never
/// waits for the document's state, which a save may hold: only for the
/// files waiting and the channel, which nothing holds for long.
#[cfg(target_os = "macos")]
pub(crate) fn on_run_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
    use tauri::Manager;
    if let tauri::RunEvent::Opened { urls } = event {
        // Passed first, then Notices: everything that takes both does.
        let passed = app.state::<Mutex<Passed>>();
        let notices = app.state::<Mutex<Notices>>();
        lock(&passed).opened(urls, &lock_notices(&notices));
    }
}

/// Windows and Linux: a second launch of the app handed over its command
/// line, `args`, and its working directory, `cwd`, and exited
/// (tauri-plugin-single-instance, main.rs). Its file, if it names one, is
/// passed (`Passed::launched`), and the window comes to the front, file or
/// not; once the app is exiting, a new app opens it (`start_app`). On
/// Windows this runs on the main thread, and on Linux on the D-Bus
/// connection's own; either way it never waits for the documents' state,
/// which a save may hold: only for the files waiting and the channel,
/// which nothing holds for long.
#[cfg(any(windows, target_os = "linux"))]
pub(crate) fn on_second_launch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    args: Vec<String>,
    cwd: String,
) {
    use tauri::Manager;
    let pass = {
        // Passed first, then Notices: everything that takes both does.
        let passed = app.state::<Mutex<Passed>>();
        let notices = app.state::<Mutex<Notices>>();
        lock(&passed).launched(args, &cwd, &lock_notices(&notices))
    };
    if let Pass::NewApp(path) = pass {
        start_app(app, &path);
        return;
    }
    // Before the window is made, as this app starts, there is none to
    // bring forward, and it is made in front. Windows doesn't focus a
    // minimized window, so it is restored first. If either fails, the file
    // opens all the same.
    if let Some(window) = app.get_webview_window(crate::unsaved::WINDOW) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Windows and Linux: the app is exiting (`RunEvent::Exit`), its window
/// gone, just before Tauri's own cleanup. It gives up the plugin's lock
/// first, so neither a launch from now on nor a new app started here is
/// handed back to it; then each file a second launch handed over that
/// never opened is opened by a new app (`Passed::exit`, `start_app`). See
/// "A second launch while the app closes", above. On the main thread,
/// which the plugin's window and mutex belong to on Windows.
#[cfg(any(windows, target_os = "linux"))]
pub(crate) fn on_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
    use tauri::Manager;
    if !matches!(event, tauri::RunEvent::Exit) {
        return;
    }
    tauri_plugin_single_instance::destroy(app);
    let paths = lock(&app.state::<Mutex<Passed>>()).exit();
    for path in paths {
        start_app(app, &path);
    }
}

/// Start a new app, the app's own binary as Tauri's restart finds it, to
/// open `path`, as a launch from Explorer would: `path` is its one
/// argument, and absolute, so never taken for a flag. No shell. If it
/// can't be started, the file doesn't open, as before; there is no window
/// left to say so.
#[cfg(any(windows, target_os = "linux"))]
fn start_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: &Path) {
    use tauri::Manager;
    if let Ok(program) = tauri::process::current_binary(&app.env()) {
        let _ = std::process::Command::new(program).arg(path).spawn();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use tauri::ipc::{Channel, InvokeResponseBody};

    use super::*;
    use crate::recovery::Recovery;
    use crate::testing::TempDir;
    use crate::unsaved::give_channel;

    fn args(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    /// The working directory the tests resolve against.
    fn cwd() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"C:\Profiles\me\notes")
        } else {
            PathBuf::from("/Users/me/notes")
        }
    }

    fn argument(given: &[&str]) -> Option<PathBuf> {
        file_argument(args(given), &cwd())
    }

    /// No page to tell: notices go nowhere.
    fn nobody() -> Notices {
        Notices::default()
    }

    #[test]
    fn flags_are_ignored_and_so_is_every_file_after_the_first() {
        assert_eq!(argument(&["a.md"]), Some(cwd().join("a.md")));
        assert_eq!(
            argument(&["--verbose", "-x", "a.md", "--later"]),
            Some(cwd().join("a.md"))
        );
        // macOS's old process serial number, which Finder passed.
        assert_eq!(
            argument(&["-psn_0_12345", "a.md"]),
            Some(cwd().join("a.md"))
        );
        // Several files: the first one only.
        assert_eq!(
            argument(&["a.md", "b.md", "c.markdown"]),
            Some(cwd().join("a.md"))
        );
        assert_eq!(argument(&["-", "--", "b.md"]), Some(cwd().join("b.md")));
    }

    #[test]
    fn no_file_argument_leaves_nothing_waiting() {
        assert_eq!(argument(&[]), None);
        assert_eq!(argument(&["--flag", "-v"]), None);
        assert_eq!(argument(&[""]), None);
        let mut passed = Passed::from_args(args(&["--flag"]), &cwd());
        assert_eq!(passed.take(None, &nobody()), None);
        assert_eq!(passed.take(Some(1), &nobody()), None);
    }

    #[test]
    fn a_relative_path_is_resolved_from_the_working_directory() {
        let cwd = cwd();
        assert_eq!(
            argument(&["docs/a.md"]),
            Some(cwd.join("docs").join("a.md"))
        );
        // `.` is dropped; `..` is kept, as a symlink may come before it.
        assert_eq!(argument(&["./a.md"]), Some(cwd.join("a.md")));
        assert_eq!(
            argument(&["../other/./a.md"]),
            Some(cwd.join("..").join("other").join("a.md"))
        );
        // An absolute path is kept as it is.
        let absolute = if cfg!(windows) {
            r"D:\elsewhere\a.md"
        } else {
            "/elsewhere/a.md"
        };
        assert_eq!(argument(&[absolute]), Some(PathBuf::from(absolute)));
        // Names that aren't valid Unicode are kept byte for byte.
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let name = OsString::from_vec(b"caf\xe9.md".to_vec());
            assert_eq!(file_argument([name.clone()], &cwd), Some(cwd.join(name)));
        }
    }

    #[test]
    fn a_file_url_is_the_path_it_names() {
        let (url, path) = if cfg!(windows) {
            ("file:///C:/My%20Notes/a.md", r"C:\My Notes\a.md")
        } else {
            (
                "file:///Users/me/My%20Notes/a.md",
                "/Users/me/My Notes/a.md",
            )
        };
        assert_eq!(argument(&[url]), Some(PathBuf::from(path)));
        assert_eq!(
            argument(&[&url.replace("file:", "FILE:")]),
            Some(PathBuf::from(path))
        );
        // Not a file URL: a path like any other, which won't be found.
        assert_eq!(argument(&["notes:a.md"]), Some(cwd().join("notes:a.md")));
    }

    /// An app with nothing open, and its recovery copies.
    fn app(name: &str) -> (TempDir, Mutex<Documents>) {
        let recovery = TempDir::new(&format!("{name}-recovery"));
        let open = Documents::new(Recovery::at(Some(recovery.0.clone())));
        (recovery, Mutex::new(open))
    }

    /// No page has given its channel yet.
    fn no_channel() -> Mutex<Notices> {
        Mutex::new(Notices::default())
    }

    #[test]
    fn the_file_on_the_command_line_opens_once_and_becomes_a_recent_file() {
        let dir = TempDir::new("passed-open");
        let notes = dir.0.join("notes");
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("a.md"), "# A\r\n").unwrap();
        let (_recovery, state) = app("passed-open");
        let notices = no_channel();
        let passed = Mutex::new(Passed::from_args(args(&["-v", "a.md", "b.md"]), &notes));

        let (id, shown, contents, offers) = open_waiting(&passed, &notices, &state, None)
            .unwrap()
            .unwrap()
            .unpack();
        assert_eq!(shown, notes.join("a.md").display().to_string());
        assert_eq!(contents, "# A\r\n");
        assert!(offers.is_empty());
        let open = state.lock().unwrap();
        assert_eq!(open.file_of(id), Ok(notes.join("a.md").as_path()));
        assert_eq!(open.recent.paths(), [&notes.join("a.md")]);
        drop(open);
        // Once: asking again, or a page loaded again asking, opens nothing.
        assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        assert_eq!(open_waiting(&passed, &notices, &state, Some(1)), Ok(None));
    }

    #[test]
    fn a_file_passed_that_a_document_has_open_gives_that_document() {
        // As a second launch, or the OS, may pass a file open in a tab:
        // its document, not a second one.
        let dir = TempDir::new("passed-already-open");
        std::fs::write(dir.0.join("a.md"), "# A\n").unwrap();
        let (_recovery, state) = app("passed-already-open");
        let notices = no_channel();
        let first = Mutex::new(Passed::from_args(args(&["a.md"]), &dir.0));
        let (id, ..) = open_waiting(&first, &notices, &state, None)
            .unwrap()
            .unwrap()
            .unpack();
        let again = Mutex::new(Passed::from_args(args(&["./a.md"]), &dir.0));
        assert_eq!(
            open_waiting(&again, &notices, &state, None),
            Ok(Some(Opened::AlreadyOpen {
                id,
                path: dir.0.join("a.md").display().to_string(),
            }))
        );
        assert_eq!(open_waiting(&again, &notices, &state, None), Ok(None));

        // And from a second launch, from another folder.
        let launched = Mutex::new(Passed::default());
        let elsewhere = dir.0.join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        let cwd = elsewhere.to_str().unwrap();
        let given = vec!["AnotherMD".to_owned(), "../a.md".to_owned()];
        lock(&launched).launched(given, cwd, &lock_notices(&notices));
        // By the path its document has it by, not the one handed over.
        assert_eq!(
            open_waiting(&launched, &notices, &state, None),
            Ok(Some(Opened::AlreadyOpen {
                id,
                path: dir.0.join("a.md").display().to_string(),
            }))
        );
        // No second document: the next id was never given.
        assert!(state.lock().unwrap().file_of(id + 1).is_err());
    }

    #[test]
    fn a_file_that_cant_be_read_opens_nothing_and_says_why() {
        let dir = TempDir::new("passed-unreadable");
        dir.file("folder.md/inside.md");
        std::fs::write(dir.0.join("binary.md"), [0xff, 0xfe, b'#']).unwrap();
        for (name, why) in [
            ("missing.md", ""),
            ("folder.md", ""),
            ("binary.md", "not valid UTF-8"),
        ] {
            let (_recovery, state) = app("passed-unreadable");
            let notices = no_channel();
            let passed = Mutex::new(Passed::from_args(args(&[name]), &dir.0));
            let error = open_waiting(&passed, &notices, &state, None).unwrap_err();
            // It names the file and says why.
            let path = dir.0.join(name).display().to_string();
            assert!(error.starts_with(&format!("{path}: ")), "{error}");
            assert!(error.contains(why), "{error}");
            // Nothing is open, the title is the app's, no recent file is
            // recorded, and nothing waits to be tried again.
            let open = state.lock().unwrap();
            assert_eq!(open.title(), "AnotherMD");
            assert!(open.file_of(1).is_err());
            assert!(open.recent.paths().is_empty());
            drop(open);
            assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        }
    }

    /// A channel that records each notice sent through it, as the JSON the
    /// webview gets, or refuses every one.
    fn channel(sent: &Arc<Mutex<Vec<String>>>, works: bool) -> Channel<Notice> {
        let sent = Arc::clone(sent);
        Channel::new(move |body| {
            if !works {
                return Err(tauri::Error::WebviewNotFound);
            }
            match body {
                InvokeResponseBody::Json(json) => sent.lock().unwrap().push(json),
                InvokeResponseBody::Raw(_) => panic!("a notice is JSON"),
            }
            Ok(())
        })
    }

    fn sent(sent: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
        sent.lock().unwrap().clone()
    }

    /// The notice telling the webview about file number `request`.
    fn open_notice(request: u64) -> String {
        format!(r#"{{"kind":"open","request":{request}}}"#)
    }

    fn url(path: &str) -> Url {
        let path = if cfg!(windows) {
            format!("C:{path}")
        } else {
            path.to_owned()
        };
        Url::from_file_path(path).unwrap()
    }

    fn path(url: &Url) -> PathBuf {
        url.to_file_path().unwrap()
    }

    fn slice(url: &Url) -> &[Url] {
        std::slice::from_ref(url)
    }

    /// A page that has given its channel, whose notices go to `log`, and
    /// has asked for the file waiting as it started, finding none.
    fn running(log: &Arc<Mutex<Vec<String>>>) -> (Passed, Notices) {
        let mut notices = Notices::default();
        notices.listen(channel(log, true));
        let mut passed = Passed::default();
        assert_eq!(passed.take(None, &notices), None);
        (passed, notices)
    }

    #[test]
    fn at_launch_files_the_os_passes_wait_their_turn_after_the_command_lines() {
        // macOS: the OS passes files as the app launches, before the
        // webview has asked for the file waiting. They wait for that, after
        // the command line's, even if the page has given its channel
        // already: no notice. Once it asks, it gets the command line's,
        // and is told about the others, in order.
        let log = Arc::default();
        let mut notices = Notices::default();
        let b = url("/docs/b.md");
        let mut passed = Passed::from_args(args(&["a.md"]), &cwd());
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Waiting);
        notices.listen(channel(&log, true));
        passed.listening(&notices);
        let c = url("/docs/c.md");
        assert_eq!(passed.opened(slice(&c), &notices), Pass::Waiting);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(None, &notices), Some(cwd().join("a.md")));
        assert_eq!(sent(&log), [open_notice(2), open_notice(3)]);
        // The start's request is only for a file no notice told of.
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(1), &notices), None);
        assert_eq!(passed.take(Some(2), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(3), &notices), Some(path(&c)));
        assert_eq!(passed.take(Some(3), &notices), None);
        assert_eq!(sent(&log).len(), 2);
    }

    #[test]
    fn the_command_lines_file_waits_for_the_webview_to_ask_as_it_starts() {
        // The page's channel can reach Rust before or after its request at
        // start: the file is that request's either way, and opens once.
        let log = Arc::default();
        let mut notices = Notices::default();
        notices.listen(channel(&log, true));
        let mut passed = Passed::from_args(args(&["a.md"]), &cwd());
        passed.listening(&notices);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(None, &notices), Some(cwd().join("a.md")));
        passed.listening(&notices);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(None, &notices), None);
    }

    #[test]
    fn while_the_app_runs_the_webview_is_told_and_opens_that_file() {
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let b = url("/docs/b.md");
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(1));
        assert_eq!(sent(&log), [open_notice(1)]);
        // The start's request is only for a file no notice told of: a page
        // loaded again doesn't open it a second time.
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        // Once.
        assert_eq!(passed.take(Some(1), &notices), None);
        // And a page giving another channel isn't told about it again.
        passed.listening(&notices);
        assert_eq!(sent(&log).len(), 1);
    }

    #[test]
    fn files_passed_one_after_another_each_open_once_by_their_own_request() {
        // The webview is still opening b when the OS passes c: each waits
        // for its own request, in whatever order they come, so neither is
        // dropped (before tabs, c took b's place).
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let (b, c) = (url("/docs/b.md"), url("/docs/c.md"));
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(1));
        assert_eq!(passed.opened(slice(&c), &notices), Pass::Told(2));
        assert_eq!(passed.take(Some(2), &notices), Some(path(&c)));
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(1), &notices), None);
        assert_eq!(passed.take(Some(2), &notices), None);

        // A request is never for a file not yet passed, or one passed
        // before its own.
        let d = url("/docs/d.md");
        assert_eq!(passed.opened(slice(&d), &notices), Pass::Told(3));
        assert_eq!(passed.take(Some(4), &notices), None);
        assert_eq!(passed.take(Some(2), &notices), None);
        assert_eq!(passed.take(Some(3), &notices), Some(path(&d)));

        // The same file passed twice is told twice: its second open finds
        // it open already (`Opened::AlreadyOpen`), and switches to it.
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(4));
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(5));
        assert_eq!(passed.take(Some(4), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(5), &notices), Some(path(&b)));
    }

    #[test]
    fn only_the_first_file_url_counts() {
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let web = Url::parse("https://example.com/b.md").unwrap();
        // No host, so `to_file_path` would take it, but not a file.
        let other = Url::parse("anothermd:/docs/b.md").unwrap();
        let (b, c) = (url("/docs/b.md"), url("/docs/c.md"));
        let not_files = [web.clone(), other.clone()];
        assert_eq!(passed.opened(&not_files, &notices), Pass::Ignored);
        assert_eq!(passed.opened(&[], &notices), Pass::Ignored);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(Some(1), &notices), None);

        let several = [web, other, b.clone(), c];
        assert_eq!(passed.opened(&several, &notices), Pass::Told(1));
        assert_eq!(sent(&log), [open_notice(1)]);
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(1), &notices), None);
    }

    #[test]
    fn a_file_passed_before_the_page_listens_is_told_once_it_does() {
        // The webview has asked as it started, and found nothing, but its
        // channel hasn't reached Rust yet when the OS passes b and c.
        let mut passed = Passed::default();
        let mut notices = Notices::default();
        assert_eq!(passed.take(None, &notices), None);
        let (b, c) = (url("/docs/b.md"), url("/docs/c.md"));
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Waiting);
        assert_eq!(passed.opened(slice(&c), &notices), Pass::Waiting);
        // Then it comes: both are told about at once, in order.
        let log = Arc::default();
        notices.listen(channel(&log, true));
        passed.listening(&notices);
        assert_eq!(sent(&log), [open_notice(1), open_notice(2)]);
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(2), &notices), Some(path(&c)));
    }

    #[test]
    fn a_notice_that_fails_leaves_the_file_for_the_next_page() {
        // The page has gone: its channel fails. The file waits, untold, for
        // the page loaded next, which is told when it gives its channel, or
        // finds the file when it asks as it starts, whichever comes first.
        let failing = Arc::default();
        let mut notices = Notices::default();
        notices.listen(channel(&failing, false));
        let mut passed = Passed::default();
        assert_eq!(passed.take(None, &notices), None);
        let (b, c) = (url("/docs/b.md"), url("/docs/c.md"));
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Waiting);
        assert!(sent(&failing).is_empty());
        assert_eq!(passed.take(None, &notices), Some(path(&b)));

        assert_eq!(passed.opened(slice(&c), &notices), Pass::Waiting);
        let log = Arc::default();
        notices.listen(channel(&log, true));
        passed.listening(&notices);
        assert_eq!(sent(&log), [open_notice(2)]);
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(2), &notices), Some(path(&c)));
    }

    #[test]
    fn a_file_told_to_a_page_that_went_before_asking_for_it_is_told_to_the_page_loaded_again() {
        // The OS passes b.md, and the page is told, but is loaded
        // again before its request reaches Rust (the request, arriving
        // late from a page that has gone, takes nothing: `open_passed`).
        // The page loaded again gives its channel: it is told about b.md
        // again, and opens it, once.
        let old = Arc::default();
        let (mut passed, mut notices) = running(&old);
        let b = url("/docs/b.md");
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(1));
        assert_eq!(sent(&old), [open_notice(1)]);
        // The page loaded again asks as it starts, before or after it
        // gives its channel: the start's request is never for a file a
        // notice told of, so b.md isn't opened twice.
        assert_eq!(passed.take(None, &notices), None);
        let new = Arc::default();
        notices.listen(channel(&new, true));
        passed.listening(&notices);
        assert_eq!(sent(&new), [open_notice(1)]);
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        assert_eq!(passed.take(Some(1), &notices), None);
        // A page loaded again after that isn't told about it: it opened.
        let newer = Arc::default();
        notices.listen(channel(&newer, true));
        passed.listening(&notices);
        assert!(sent(&newer).is_empty());
        assert_eq!(sent(&old).len(), 1);
    }

    #[test]
    fn every_file_still_waiting_is_told_to_a_page_loaded_again_in_order() {
        // The page that went was told about b.md and c.md, and opened c.md
        // only; d.md was passed while no page listened. Its channel may
        // still take notices (Tauri sends to a page that has gone without
        // failing): the page loaded again is told about b.md and d.md, in
        // the order they came.
        let old = Arc::default();
        let (mut passed, mut notices) = running(&old);
        let (b, c, d) = (url("/docs/b.md"), url("/docs/c.md"), url("/docs/d.md"));
        assert_eq!(passed.opened(slice(&b), &notices), Pass::Told(1));
        assert_eq!(passed.opened(slice(&c), &notices), Pass::Told(2));
        assert_eq!(passed.take(Some(2), &notices), Some(path(&c)));
        assert_eq!(passed.opened(slice(&d), &notices), Pass::Told(3));
        let new = Arc::default();
        notices.listen(channel(&new, true));
        passed.listening(&notices);
        assert_eq!(sent(&new), [open_notice(1), open_notice(3)]);
        assert_eq!(passed.take(Some(3), &notices), Some(path(&d)));
        assert_eq!(passed.take(Some(1), &notices), Some(path(&b)));
        assert_eq!(passed.take(None, &notices), None);
    }

    #[test]
    fn a_page_loaded_again_takes_over_a_file_the_page_that_went_opened_and_doesnt_open_it_again() {
        // The page that went asked for b.md before it went: Rust opened it
        // for that page, and it is no longer waiting, so the page loaded
        // again isn't told about it; the take-over gives it its document
        // (session.rs). Its late request for it, from a page that has
        // gone, takes nothing either way.
        let dir = TempDir::new("passed-reload-opened");
        std::fs::write(dir.0.join("b.md"), "# B\n").unwrap();
        let (_recovery, state) = app("passed-reload-opened");
        let old = Arc::default();
        let notices = Mutex::new(Notices::default());
        lock_notices(&notices).listen(channel(&old, true));
        let passed = Mutex::new(Passed::default());
        let first = state.lock().unwrap().pages.start();
        let ask =
            |request| open_waiting_for(&passed, &notices, &state, request, Some(Page(Some(first))));
        assert_eq!(ask(None), Ok(None));
        let cwd = dir.0.to_str().unwrap();
        lock(&passed).launched(command_line(&["b.md"]), cwd, &lock_notices(&notices));
        let (id, ..) = ask(Some(1)).unwrap().unwrap().unpack();
        assert_eq!(
            state.lock().unwrap().file_of(id),
            Ok(dir.0.join("b.md").as_path())
        );
        let new = Arc::default();
        lock_notices(&notices).listen(channel(&new, true));
        lock(&passed).listening(&lock_notices(&notices));
        assert!(sent(&new).is_empty());
        assert_eq!(ask(Some(1)), Ok(None));
    }

    #[test]
    fn a_late_request_from_a_page_that_went_takes_nothing_and_the_page_loaded_again_opens_it() {
        // The same order, against Rust's documents: the first page took the
        // documents over, was told about b.md, and went; the page loaded
        // again took them over. The first page's request reaches Rust only
        // now: refused, and b.md waits on, for the page loaded again, which
        // is told about it as it gives its channel, and opens it.
        let dir = TempDir::new("passed-reload-late");
        std::fs::write(dir.0.join("b.md"), "# B\n").unwrap();
        let (_recovery, state) = app("passed-reload-late");
        let old = Arc::default();
        let notices = Mutex::new(Notices::default());
        lock_notices(&notices).listen(channel(&old, true));
        let passed = Mutex::new(Passed::default());
        let first = Page(Some(state.lock().unwrap().pages.start()));
        assert!(state.lock().unwrap().pages.take_over(first));
        assert_eq!(
            open_waiting_for(&passed, &notices, &state, None, Some(first)),
            Ok(None)
        );
        let cwd = dir.0.to_str().unwrap();
        let pass = lock(&passed).launched(command_line(&["b.md"]), cwd, &lock_notices(&notices));
        assert_eq!(pass, Pass::Told(1));
        let second = Page(Some(state.lock().unwrap().pages.start()));
        assert!(state.lock().unwrap().pages.take_over(second));
        let late = open_waiting_for(&passed, &notices, &state, Some(1), Some(first));
        assert_eq!(late, Err(crate::page::GONE.to_owned()));
        assert!(state.lock().unwrap().is_empty());
        let new = Arc::default();
        lock_notices(&notices).listen(channel(&new, true));
        lock(&passed).listening(&lock_notices(&notices));
        assert_eq!(sent(&new), [open_notice(1)]);
        let opened = open_waiting_for(&passed, &notices, &state, Some(1), Some(second));
        let (id, shown, contents, _) = opened.unwrap().unwrap().unpack();
        assert_eq!(shown, dir.0.join("b.md").display().to_string());
        assert_eq!(contents, "# B\n");
        assert_eq!(
            state.lock().unwrap().file_of(id),
            Ok(dir.0.join("b.md").as_path())
        );
    }

    #[test]
    fn a_late_channel_from_the_page_that_went_doesnt_take_the_page_loaded_agains_files() {
        // The same, in another order: the page loaded again gives its
        // channel while its recovery step is slow, before it takes the
        // documents over, and only then does the channel the page that went
        // gave as it started reach Rust, while that page is still the live
        // one. The page loaded again keeps its channel, so a file the OS
        // passes now is told to it, and it opens it once it has taken the
        // documents over.
        let dir = TempDir::new("passed-reload-late-channel");
        std::fs::write(dir.0.join("b.md"), "# B\n").unwrap();
        let (_recovery, state) = app("passed-reload-late-channel");
        let notices = Mutex::new(Notices::default());
        let passed = Mutex::new(Passed::default());
        let first = Page(Some(state.lock().unwrap().pages.start()));
        assert!(state.lock().unwrap().pages.take_over(first));
        // The page that went asked as it started.
        let startup = open_waiting_for(&passed, &notices, &state, None, Some(first));
        assert_eq!(startup, Ok(None));
        let second = Page(Some(state.lock().unwrap().pages.start()));
        let (old, new) = (Arc::default(), Arc::default());
        give_channel(&state, &passed, &notices, second, channel(&new, true)).unwrap();
        let late = give_channel(&state, &passed, &notices, first, channel(&old, true));
        assert_eq!(late, Err(crate::page::GONE.to_owned()));
        let b = Url::from_file_path(dir.0.join("b.md")).unwrap();
        let pass = lock(&passed).opened(slice(&b), &lock_notices(&notices));
        assert_eq!(pass, Pass::Told(1));
        assert!(sent(&old).is_empty());
        assert_eq!(sent(&new), [open_notice(1)]);
        assert!(state.lock().unwrap().pages.take_over(second));
        let opened = open_waiting_for(&passed, &notices, &state, Some(1), Some(second));
        let (id, _, contents, _) = opened.unwrap().unwrap().unpack();
        assert_eq!(contents, "# B\n");
        // The file's path as its URL gives it: on Windows that drops the
        // canonical temp folder's verbatim prefix.
        assert_eq!(state.lock().unwrap().file_of(id), Ok(path(&b).as_path()));
        // Its startup request takes nothing more: b.md opened once.
        let startup = open_waiting_for(&passed, &notices, &state, None, Some(second));
        assert_eq!(startup, Ok(None));
    }

    #[test]
    fn the_same_page_giving_its_channel_again_or_a_newer_one_takes_the_notices() {
        // Only an older page's channel is refused: the same page's, given
        // again, and a newer page's, which may come before that page takes
        // the documents over, take the notices from then on.
        let (_recovery, state) = app("passed-channel-pages");
        let notices = Mutex::new(Notices::default());
        let passed = Mutex::new(Passed::default());
        let first = Page(Some(state.lock().unwrap().pages.start()));
        let second = Page(Some(state.lock().unwrap().pages.start()));
        let startup = open_waiting_for(&passed, &notices, &state, None, Some(first));
        assert_eq!(startup, Ok(None));
        let (a, b, c) = (Arc::default(), Arc::default(), Arc::default());
        give_channel(&state, &passed, &notices, first, channel(&a, true)).unwrap();
        give_channel(&state, &passed, &notices, first, channel(&b, true)).unwrap();
        lock(&passed).opened(slice(&url("/docs/b.md")), &lock_notices(&notices));
        assert_eq!((sent(&a), sent(&b)), (vec![], vec![open_notice(1)]));
        give_channel(&state, &passed, &notices, second, channel(&c, true)).unwrap();
        assert_eq!(sent(&c), [open_notice(1)]);
        // A request with no generation is no page's.
        let none = give_channel(&state, &passed, &notices, Page(None), channel(&a, true));
        assert_eq!(none, Err(crate::page::GONE.to_owned()));
        assert!(sent(&a).is_empty());
    }

    // A second launch: `Passed::launched`, given what
    // tauri-plugin-single-instance hands over: the second launch's command
    // line as text, its program's own name first, and its working
    // directory as text.

    /// The second launch's command line: its program, then `given`.
    fn command_line(given: &[&str]) -> Vec<String> {
        let program = if cfg!(windows) {
            r"C:\Program Files\AnotherMD\AnotherMD.exe"
        } else {
            "/usr/bin/AnotherMD"
        };
        std::iter::once(program)
            .chain(given.iter().copied())
            .map(str::to_owned)
            .collect()
    }

    /// The second launch's working directory: not the one the app running
    /// started in (`cwd()`).
    fn other_cwd() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"D:\work\docs")
        } else {
            PathBuf::from("/srv/work/docs")
        }
    }

    /// A second launch from `other_cwd()`, given `given`, to an app whose
    /// page has asked as it started and given its channel.
    fn launch(given: &[&str]) -> (Pass, Option<PathBuf>, Vec<String>) {
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let cwd = other_cwd();
        let pass = passed.launched(command_line(given), cwd.to_str().unwrap(), &notices);
        let path = passed.take(Some(1), &notices);
        (pass, path, sent(&log))
    }

    #[test]
    fn a_second_launchs_file_is_told_to_the_webview_and_opens_once() {
        let absolute = if cfg!(windows) {
            r"E:\notes\b.md"
        } else {
            "/Users/me/notes/b.md"
        };
        let (pass, path, sent) = launch(&[absolute]);
        assert_eq!(pass, Pass::Told(1));
        assert_eq!(sent, [open_notice(1)]);
        assert_eq!(path, Some(PathBuf::from(absolute)));
        // A `file:` URL, as a desktop may pass, is the path it names.
        let (url, named) = if cfg!(windows) {
            ("file:///E:/My%20Notes/b.md", r"E:\My Notes\b.md")
        } else {
            (
                "file:///Users/me/My%20Notes/b.md",
                "/Users/me/My Notes/b.md",
            )
        };
        assert_eq!(launch(&[url]).1, Some(PathBuf::from(named)));
    }

    #[test]
    fn a_second_launchs_relative_path_is_resolved_from_its_own_working_directory() {
        // Not from the app running's (`cwd()`).
        let cwd = other_cwd();
        assert_eq!(launch(&["b.md"]).1, Some(cwd.join("b.md")));
        assert_eq!(launch(&["sub/b.md"]).1, Some(cwd.join("sub").join("b.md")));
        assert_eq!(launch(&["./b.md"]).1, Some(cwd.join("b.md")));
        assert_eq!(launch(&["../b.md"]).1, Some(cwd.join("..").join("b.md")));
        // A working directory with spaces, as Windows' often have.
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let spaced = cwd.join("My Notes");
        let given = command_line(&["b.md"]);
        assert_eq!(
            passed.launched(given, spaced.to_str().unwrap(), &notices),
            Pass::Told(1)
        );
        assert_eq!(passed.take(Some(1), &notices), Some(spaced.join("b.md")));
    }

    #[test]
    fn a_second_launchs_flags_are_ignored_and_so_is_every_file_after_the_first() {
        let cwd = other_cwd();
        assert_eq!(
            launch(&["--verbose", "-x", "b.md", "--later"]).1,
            Some(cwd.join("b.md"))
        );
        assert_eq!(
            launch(&["b.md", "c.md", "d.markdown"]).1,
            Some(cwd.join("b.md"))
        );
        assert_eq!(launch(&["", "-", "--", "b.md"]).1, Some(cwd.join("b.md")));
    }

    #[test]
    fn a_second_launch_with_no_file_passes_nothing() {
        // Only the window comes to the front (`on_second_launch`).
        for given in [&[][..], &["--flag", "-v"], &[""]] {
            assert_eq!(launch(given), (Pass::Ignored, None, vec![]), "{given:?}");
        }
        // The program's own name is never the file, whatever it looks like.
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let cwd = other_cwd();
        let cwd = cwd.to_str().unwrap();
        let program = vec!["notes.md".to_owned()];
        assert_eq!(passed.launched(program, cwd, &notices), Pass::Ignored);
        assert_eq!(passed.launched(vec![], cwd, &notices), Pass::Ignored);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(None, &notices), None);
        assert_eq!(passed.take(Some(1), &notices), None);
    }

    #[test]
    fn a_second_launch_with_no_working_directory_passes_only_an_absolute_path() {
        // It had been removed: the plugin hands over an empty one. A
        // relative path resolved from the app running's could be another
        // file, so it is ignored.
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let relative = command_line(&["b.md"]);
        assert_eq!(
            passed.launched(relative.clone(), "", &notices),
            Pass::Ignored
        );
        assert_eq!(passed.launched(relative, "notes", &notices), Pass::Ignored);
        assert!(sent(&log).is_empty());
        let absolute = other_cwd().join("b.md");
        let given = command_line(&[absolute.to_str().unwrap()]);
        assert_eq!(passed.launched(given, "", &notices), Pass::Told(1));
        assert_eq!(passed.take(Some(1), &notices), Some(absolute));
    }

    #[test]
    fn second_launches_as_the_app_starts_wait_their_turn_after_the_command_lines() {
        // Three files opened from Explorer at once, as the app isn't
        // running: the first launch is the app, with a.md on its command
        // line, and the others hand theirs over before the webview has
        // asked. Each opens, in order.
        let log = Arc::default();
        let mut notices = Notices::default();
        let mut passed = Passed::from_args(args(&["a.md"]), &cwd());
        let cwd_text = cwd();
        let cwd_text = cwd_text.to_str().unwrap();
        let b = command_line(&["b.md"]);
        assert_eq!(passed.launched(b, cwd_text, &notices), Pass::Waiting);
        notices.listen(channel(&log, true));
        passed.listening(&notices);
        let c = command_line(&["c.md"]);
        assert_eq!(passed.launched(c, cwd_text, &notices), Pass::Waiting);
        assert!(sent(&log).is_empty());
        assert_eq!(passed.take(None, &notices), Some(cwd().join("a.md")));
        assert_eq!(sent(&log), [open_notice(2), open_notice(3)]);
        assert_eq!(passed.take(Some(2), &notices), Some(cwd().join("b.md")));
        assert_eq!(passed.take(Some(3), &notices), Some(cwd().join("c.md")));
    }

    #[test]
    fn a_second_launchs_files_open_each_in_a_document_of_its_own() {
        let dir = TempDir::new("passed-launched");
        for name in ["a.md", "b.md", "c.md"] {
            std::fs::write(dir.0.join(name), format!("# {name}\n")).unwrap();
        }
        let (_recovery, state) = app("passed-launched");
        let log = Arc::default();
        let notices = Mutex::new(Notices::default());
        lock_notices(&notices).listen(channel(&log, true));
        let passed = Mutex::new(Passed::default());
        assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        let cwd = dir.0.to_str().unwrap();
        for name in ["a.md", "b.md", "c.md"] {
            let given = command_line(&[name]);
            lock(&passed).launched(given, cwd, &lock_notices(&notices));
        }
        assert_eq!(sent(&log), [open_notice(1), open_notice(2), open_notice(3)]);
        let mut ids = vec![];
        for request in 1..=3 {
            let opened = open_waiting(&passed, &notices, &state, Some(request));
            let (id, shown, contents, _) = opened.unwrap().unwrap().unpack();
            let name = ["a.md", "b.md", "c.md"][request as usize - 1];
            assert_eq!(shown, dir.0.join(name).display().to_string());
            assert_eq!(contents, format!("# {name}\n"));
            ids.push(id);
        }
        assert_eq!(ids, [1, 2, 3]);
        let open = state.lock().unwrap();
        assert_eq!(
            open.recent.paths(),
            [
                &dir.0.join("c.md"),
                &dir.0.join("b.md"),
                &dir.0.join("a.md")
            ]
        );
    }

    #[test]
    fn a_second_launchs_file_that_cant_be_read_opens_nothing_and_says_why() {
        let dir = TempDir::new("passed-launched-unreadable");
        dir.file("folder.md/inside.md");
        std::fs::write(dir.0.join("binary.md"), [0xff, 0xfe, b'#']).unwrap();
        let cwd = dir.0.to_str().unwrap();
        for (request, (name, why)) in [
            ("missing.md", ""),
            ("folder.md", ""),
            ("binary.md", "not valid UTF-8"),
        ]
        .into_iter()
        .enumerate()
        {
            let request = request as u64 + 1;
            let (_recovery, state) = app("passed-launched-unreadable");
            let notices = Mutex::new(Notices::default());
            let log = Arc::default();
            lock_notices(&notices).listen(channel(&log, true));
            let passed = Mutex::new(Passed::default());
            // Number the files as one app would: each launch's own.
            lock(&passed).count = request - 1;
            assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
            let given = command_line(&[name]);
            let pass = lock(&passed).launched(given, cwd, &lock_notices(&notices));
            assert_eq!(pass, Pass::Told(request));
            let error = open_waiting(&passed, &notices, &state, Some(request)).unwrap_err();
            let path = dir.0.join(name).display().to_string();
            assert!(error.starts_with(&format!("{path}: ")), "{error}");
            assert!(error.contains(why), "{error}");
            let open = state.lock().unwrap();
            assert_eq!(open.title(), "AnotherMD");
            assert!(open.is_empty());
            assert!(open.recent.paths().is_empty());
            drop(open);
            // Nothing waits to be tried again.
            assert_eq!(
                open_waiting(&passed, &notices, &state, Some(request)),
                Ok(None)
            );
            assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_second_launchs_path_that_isnt_unicode_isnt_found() {
        // The plugin hands the path over as text, with U+FFFD in place of
        // the byte that isn't valid: no such file, and the webview says
        // so. Never another file.
        use std::os::unix::ffi::OsStrExt;
        let dir = TempDir::new("passed-launched-lossy");
        let name = OsStr::from_bytes(b"caf\xe9.md");
        std::fs::write(dir.0.join(name), "# Caf\n").unwrap();
        let (_recovery, state) = app("passed-launched-lossy");
        let notices = no_channel();
        let passed = Mutex::new(Passed::default());
        let given = command_line(&[&name.to_string_lossy()]);
        let cwd = dir.0.to_str().unwrap();
        lock(&passed).launched(given, cwd, &lock_notices(&notices));
        let error = open_waiting(&passed, &notices, &state, None).unwrap_err();
        assert!(error.contains("caf\u{fffd}.md"), "{error}");
        assert!(state.lock().unwrap().is_empty());
    }

    // A second launch while the app closes.

    /// A file at `name` in `other_cwd()`, as a second launch hands it
    /// over.
    fn handed(name: &str) -> (Vec<String>, PathBuf) {
        let path = other_cwd().join(name);
        (command_line(&[path.to_str().unwrap()]), path)
    }

    #[test]
    fn once_the_window_is_going_no_file_is_taken_and_each_waits_for_a_new_app() {
        // The user closes the window, and at once opens b.md and c.md from
        // Explorer: the window going takes neither, whatever the webview
        // asks, and a new app opens both, in the order they came.
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        let cwd = other_cwd();
        let cwd = cwd.to_str().unwrap();
        let (b, b_path) = handed("b.md");
        assert_eq!(passed.launched(b, cwd, &notices), Pass::Told(1));
        passed.close();
        assert_eq!(passed.take(Some(1), &notices), None);
        assert_eq!(passed.take(None, &notices), None);
        // The window may not have gone yet, so the webview is still told,
        // but its request takes nothing.
        let (c, c_path) = handed("c.md");
        assert_eq!(passed.launched(c, cwd, &notices), Pass::Told(2));
        assert_eq!(passed.take(Some(2), &notices), None);
        assert_eq!(passed.exit(), [b_path, c_path]);
        // Each once.
        assert_eq!(passed.exit(), Vec::<PathBuf>::new());
    }

    #[test]
    fn a_second_launch_once_the_app_is_exiting_is_for_a_new_app() {
        // Its lock is given up first, so the new app started for it is the
        // one app, not handed back to this one.
        let log = Arc::default();
        let (mut passed, notices) = running(&log);
        passed.close();
        assert_eq!(passed.exit(), Vec::<PathBuf>::new());
        let cwd = other_cwd();
        let cwd = cwd.to_str().unwrap();
        let (b, b_path) = handed("b.md");
        assert_eq!(passed.launched(b, cwd, &notices), Pass::NewApp(b_path));
        // Never waiting here: no window would open it.
        assert_eq!(passed.exit(), Vec::<PathBuf>::new());
        assert!(sent(&log).is_empty());
        // The rules for what a launch names hold as before.
        assert_eq!(
            passed.launched(command_line(&["b.md"]), "", &notices),
            Pass::Ignored
        );
        assert_eq!(
            passed.launched(command_line(&[]), cwd, &notices),
            Pass::Ignored
        );
    }

    #[test]
    fn as_the_app_exits_only_files_a_second_launch_handed_over_are_for_a_new_app() {
        // The window closed before the page asked for the command line's
        // file: the user closed it, so it isn't started again. Nor is a file
        // the OS passed (macOS, which has no new app to start).
        let notices = Notices::default();
        let mut passed = Passed::from_args(args(&["a.md"]), &cwd());
        let e = url("/docs/e.md");
        assert_eq!(passed.opened(slice(&e), &notices), Pass::Waiting);
        let cwd_text = other_cwd();
        let cwd_text = cwd_text.to_str().unwrap();
        let (b, b_path) = handed("b.md");
        assert_eq!(passed.launched(b, cwd_text, &notices), Pass::Waiting);
        let (c, c_path) = handed("c.md");
        assert_eq!(passed.launched(c, cwd_text, &notices), Pass::Waiting);
        passed.close();
        assert_eq!(passed.exit(), [b_path, c_path]);
        let left: Vec<&Path> = passed.waiting.iter().map(|w| w.path.as_path()).collect();
        assert_eq!(left, [cwd().join("a.md").as_path(), path(&e).as_path()]);
    }

    #[test]
    fn once_the_window_is_going_a_file_asked_for_is_left_unread_for_a_new_app() {
        let dir = TempDir::new("passed-closing");
        std::fs::write(dir.0.join("b.md"), "# B\n").unwrap();
        let (_recovery, state) = app("passed-closing");
        let log = Arc::default();
        let notices = Mutex::new(Notices::default());
        lock_notices(&notices).listen(channel(&log, true));
        let passed = Mutex::new(Passed::default());
        assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        let cwd = dir.0.to_str().unwrap();
        let pass = lock(&passed).launched(command_line(&["b.md"]), cwd, &lock_notices(&notices));
        assert_eq!(pass, Pass::Told(1));
        lock(&passed).close();
        assert_eq!(open_waiting(&passed, &notices, &state, Some(1)), Ok(None));
        let open = state.lock().unwrap();
        assert!(open.is_empty());
        assert!(open.recent.paths().is_empty());
        drop(open);
        assert_eq!(lock(&passed).exit(), [dir.0.join("b.md")]);
    }

    #[test]
    fn a_file_asked_for_as_the_window_goes_is_read_before_it_goes_or_not_taken() {
        // The webview asks for b.md while the window's close holds the
        // documents (`close_now`, which marks the files closed under that
        // lock before it lets go). Before the fix, the request took b.md
        // first and read it once the window had gone: opened by no one.
        // Now it waits for the documents before it takes anything, so
        // b.md stays waiting, for a new app.
        let dir = TempDir::new("passed-closing-race");
        std::fs::write(dir.0.join("b.md"), "# B\n").unwrap();
        let (_recovery, state) = app("passed-closing-race");
        let log = Arc::default();
        let notices = Mutex::new(Notices::default());
        lock_notices(&notices).listen(channel(&log, true));
        let passed = Mutex::new(Passed::default());
        assert_eq!(open_waiting(&passed, &notices, &state, None), Ok(None));
        let cwd = dir.0.to_str().unwrap();
        lock(&passed).launched(command_line(&["b.md"]), cwd, &lock_notices(&notices));
        std::thread::scope(|scope| {
            // The close, holding the documents.
            let closing = state.lock().unwrap();
            let asked = scope.spawn(|| open_waiting(&passed, &notices, &state, Some(1)));
            // Long enough for the request to be waiting, as it would have
            // taken b.md by then before the fix.
            std::thread::sleep(Duration::from_millis(100));
            lock(&passed).close();
            drop(closing);
            assert_eq!(asked.join().unwrap(), Ok(None));
        });
        assert!(state.lock().unwrap().is_empty());
        assert_eq!(lock(&passed).exit(), [dir.0.join("b.md")]);
    }
}
