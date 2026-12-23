//! The updates' tests, against a local update source: a server on
//! 127.0.0.1 started by the test, holding a `latest.json`, a small file
//! standing in for the installer, and its signature, made with a
//! throwaway key made in the test. No test asks the real address, nor any
//! other host. The plugin's own check, download and signature check run
//! against it, through Tauri's mock app; only starting the installer is a
//! stand-in (`Updates::start`).

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tauri::{App, AppHandle, Manager};

use super::*;
use crate::document::{Documents, TitleBar, open_path, show_tabs};
use crate::keep::keep_or_late;
use crate::keep::tests::{restore_now, start as start_app};
use crate::testing::TempDir;
use crate::unsaved::{Answered, Closing, Decision, Notices, answer};

/// The app's version in these tests.
const CURRENT: &str = "1.4.0";

/// The one address the app asks for updates: its repository's latest
/// release's `latest.json`.
const ADDRESS: &str = "https://github.com/LNegus/AnotherMD/releases/latest/download/latest.json";

// The local update source.

/// What the source answers at a path.
#[derive(Clone)]
enum Reply {
    /// A status, and a body.
    Body(u16, Vec<u8>),
    /// Says it sends `len` bytes, sends these, then closes the connection.
    CutShort(usize, Vec<u8>),
    /// Never answers: the asker gives up.
    Silent,
    /// Waits for the gate to open, then answers as the reply inside.
    Gated(Arc<Gate>, Box<Reply>),
}

/// A gate a reply waits behind until a test opens it.
#[derive(Default)]
struct Gate {
    open: Mutex<bool>,
    opened: Condvar,
}

impl Gate {
    fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.opened.notify_all();
    }

    fn wait(&self) {
        let mut open = self.open.lock().unwrap();
        while !*open {
            open = self.opened.wait(open).unwrap();
        }
    }
}

/// A request the source had: its first line, and its headers as sent,
/// each `name: value` with the name in lower case.
#[derive(Clone, Debug)]
struct Request {
    line: String,
    headers: Vec<String>,
}

/// A server on 127.0.0.1, on a port of its own, answering from `routes`
/// and recording every request.
#[derive(Clone)]
struct Source {
    origin: String,
    routes: Arc<Mutex<HashMap<String, Reply>>>,
    requests: Arc<Mutex<Vec<Request>>>,
}

impl Source {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let source = Source {
            origin: format!("http://{}", listener.local_addr().unwrap()),
            routes: Arc::default(),
            requests: Arc::default(),
        };
        let serving = source.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let serving = serving.clone();
                std::thread::spawn(move || serving.serve(stream));
            }
        });
        source
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.origin)
    }

    fn route(&self, path: &str, reply: Reply) {
        self.routes.lock().unwrap().insert(path.into(), reply);
    }

    fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    fn serve(&self, stream: TcpStream) {
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let mut headers = Vec::new();
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                break;
            }
            let header = header.trim_end();
            let (name, value) = header.split_once(':').unwrap_or((header, ""));
            headers.push(format!("{}: {}", name.to_lowercase(), value.trim()));
        }
        let line = line.trim_end().to_owned();
        let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
        self.requests
            .lock()
            .unwrap()
            .push(Request { line, headers });
        let reply = self.routes.lock().unwrap().get(&path).cloned();
        let reply = reply.unwrap_or_else(|| Reply::Body(404, b"not here".to_vec()));
        Self::answer(stream, &mut reader, reply);
    }

    fn answer(mut stream: TcpStream, reader: &mut BufReader<TcpStream>, reply: Reply) {
        let head = |status: u16, len: usize| {
            format!(
                "HTTP/1.1 {status} Status\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n"
            )
        };
        match reply {
            Reply::Body(status, body) => {
                let _ = stream.write_all(head(status, body.len()).as_bytes());
                let _ = stream.write_all(&body);
            }
            Reply::CutShort(len, body) => {
                let _ = stream.write_all(head(200, len).as_bytes());
                let _ = stream.write_all(&body);
            }
            Reply::Silent => {
                // Until the asker gives up and closes the connection.
                let _ = reader.read_to_end(&mut Vec::new());
            }
            Reply::Gated(gate, reply) => {
                gate.wait();
                Self::answer(stream, reader, *reply);
            }
        }
    }
}

// Throwaway keys, made in the test and never kept.

struct Key {
    secret: minisign::SecretKey,
    /// As tauri.conf.json has a public key: base64 of minisign's own text.
    public: String,
}

fn key() -> Key {
    let pair = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
    Key {
        secret: pair.sk,
        public: STANDARD.encode(pair.pk.to_box().unwrap().to_string()),
    }
}

/// `bytes`' signature by `key`, as the Tauri CLI writes it for `latest.json`:
/// base64 of a minisign signature file, its trusted comment naming the
/// version it was signed for, unless `version` is `None`, as older CLIs
/// signed.
fn signature(key: &Key, bytes: &[u8], version: Option<&str>) -> String {
    let mut comment = "timestamp:1764547200\tfile:AnotherMD_x64-setup.exe".to_owned();
    if let Some(version) = version {
        comment.push_str(&format!("\tversion:{version}"));
    }
    let signed = minisign::sign(
        None,
        &key.secret,
        std::io::Cursor::new(bytes),
        Some(&comment),
        Some("signature from tauri secret key"),
    )
    .unwrap();
    STANDARD.encode(signed.to_string())
}

/// A stand-in for the installer: big enough to come in several chunks.
fn installer() -> Vec<u8> {
    let mut bytes = b"MZ".to_vec();
    while bytes.len() < 256 * 1024 {
        bytes.extend_from_slice(b" a stand-in for AnotherMD's NSIS installer.");
    }
    bytes
}

/// A `latest.json` as tauri-action writes it, with a Windows build.
fn latest(version: &str, notes: &str, url: &str, signature: &str) -> Vec<u8> {
    json!({
        "version": version,
        "notes": notes,
        "pub_date": "2026-12-01T00:00:00Z",
        "platforms": {
            "windows-x86_64": { "url": url, "signature": signature },
        },
    })
    .to_string()
    .into_bytes()
}

/// The source's update to `version`: its `latest.json` and its installer,
/// signed by `key`.
fn publish(source: &Source, key: &Key, version: &str, notes: &str) -> Vec<u8> {
    let bytes = installer();
    let signed = signature(key, &bytes, Some(version));
    let json = latest(version, notes, &source.url("/installer.exe"), &signed);
    source.route("/latest.json", Reply::Body(200, json));
    source.route("/installer.exe", Reply::Body(200, bytes.clone()));
    bytes
}

// The app, as far as a test can have it: Tauri's mock app, with the
// updater plugin registered from tauri.conf.json's own `plugins.updater`,
// and the app's documents, close requests and notices.

/// tauri.conf.json, as the app is built with it.
fn config() -> Value {
    serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap()
}

/// What the stand-in for starting the installer saw: each start, with the
/// version and the bytes it was given, and the events around it, in order.
#[derive(Default)]
struct Starts {
    started: Vec<(String, Vec<u8>)>,
    events: Vec<String>,
    /// The next start fails with this.
    fail: Option<String>,
}

/// A page's channel for notices, recording each as the JSON the webview
/// gets, or refusing every one.
fn channel(sent: &Arc<Mutex<Vec<Value>>>, works: bool) -> Channel<Notice> {
    let sent = Arc::clone(sent);
    Channel::new(move |body| {
        if !works {
            return Err(tauri::Error::WebviewNotFound);
        }
        if let InvokeResponseBody::Json(json) = body {
            sent.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    })
}

/// A window whose title nothing looks at.
struct NoTitle;

impl TitleBar for NoTitle {
    fn show_title(&self, _: &str) {}
}

struct Test {
    app: App<MockRuntime>,
    source: Source,
    key: Key,
    starts: Arc<Mutex<Starts>>,
    sent: Arc<Mutex<Vec<Value>>>,
    /// The app's own data (kept copies, session, recovery) and the user's
    /// files.
    data: TempDir,
    files: TempDir,
    /// The live page's generation.
    page: u64,
    /// The tab's document.
    tab: u64,
}

/// How a test's app is made.
struct Options {
    supported: bool,
    check_limit: Duration,
    answer_limit: Duration,
    /// Where the app asks, in place of the local source's `latest.json`.
    address: Option<String>,
    /// Whether the page's channel works.
    channel: Option<bool>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            // The switch on, on Windows, in a release build: as the app
            // with updates turned on.
            supported: supported(true, true, true),
            check_limit: Duration::from_secs(10),
            answer_limit: Duration::from_secs(10),
            address: None,
            channel: Some(true),
        }
    }
}

/// An app with updates on, its update source local, a page that has given
/// its channel, and one tab: notes.md, with unsaved text kept, and the
/// session recorded.
fn app(name: &str) -> Test {
    app_with(name, Options::default())
}

/// `app`, made as `options` say.
fn app_with(name: &str, options: Options) -> Test {
    let source = Source::start();
    let key = key();
    let starts: Arc<Mutex<Starts>> = Arc::default();
    let start: Start = {
        let starts = Arc::clone(&starts);
        Arc::new(move |update: &Update, bytes: &[u8]| {
            let mut starts = starts.lock().unwrap();
            starts.events.push("started".into());
            starts
                .started
                .push((update.version.clone(), bytes.to_vec()));
            starts.fail.take().map_or(Ok(()), Err)
        })
    };
    let address = options
        .address
        .clone()
        .unwrap_or_else(|| source.url("/latest.json"));
    let updates = Updates {
        supported: options.supported,
        check_limit: options.check_limit,
        answer_limit: options.answer_limit,
        start,
        source: Some((address, key.public.clone())),
        state: Mutex::default(),
    };
    let data = TempDir::new(&format!("update-{name}-data"));
    let files = TempDir::new(&format!("update-{name}-files"));
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config()["plugins"]["updater"].clone());
    context.package_info_mut().version = CURRENT.parse().unwrap();
    let sent = Arc::default();
    let mut notices = Notices::default();
    if let Some(works) = options.channel {
        notices.listen(channel(&sent, works));
    }
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates)
        .manage(start_app(&data.0))
        .manage(Mutex::new(notices))
        .manage(Mutex::new(Closing::default()))
        .build(context)
        .unwrap();
    // The first page takes the documents over, as it starts.
    let state = app.state::<Mutex<Documents>>();
    let page = state.lock().unwrap().pages.start();
    assert!(state.lock().unwrap().pages.take_over(Page(Some(page))));
    state.lock().unwrap().for_page(Page(Some(page))).unwrap();
    restore_now(&state);
    // A tab with unsaved text, kept, and the session written.
    let notes = files.0.join("notes.md");
    std::fs::write(&notes, "notes\n").unwrap();
    let id = open_path(&mut state.lock().unwrap(), notes)
        .unwrap()
        .id()
        .unwrap();
    show_tabs(&NoTitle, &state, vec![id], Some(id), &[]).unwrap();
    assert_eq!(
        keep_or_late(&state, id, 1, b"notes, edited\n", false),
        Ok(true)
    );
    Test {
        app,
        source,
        key,
        starts,
        sent,
        data,
        files,
        page,
        tab: id,
    }
}

impl Test {
    fn handle(&self) -> AppHandle<MockRuntime> {
        self.app.handle().clone()
    }

    fn updates(&self) -> &Updates {
        self.app.state::<Updates>().inner()
    }

    fn documents(&self) -> &Mutex<Documents> {
        self.app.state::<Mutex<Documents>>().inner()
    }

    fn closing(&self) -> &Mutex<Closing> {
        self.app.state::<Mutex<Closing>>().inner()
    }

    fn notices(&self) -> &Mutex<Notices> {
        self.app.state::<Mutex<Notices>>().inner()
    }

    fn check(&self) -> Checked {
        tauri::async_runtime::block_on(check(&self.handle()))
    }

    /// `install_update`, from the live page, on a task of its own.
    fn install(&self) -> tauri::async_runtime::JoinHandle<Result<Installed, String>> {
        let app = self.handle();
        let page = Page(Some(self.page));
        tauri::async_runtime::spawn(async move { install(&app, page).await })
    }

    /// The close requests the page was told of: each request's number, and
    /// whether it was an update's.
    fn close_requests(&self) -> Vec<(u64, bool)> {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|notice| notice["kind"] == "close")
            .map(|notice| {
                (
                    notice["request"].as_u64().unwrap(),
                    notice["update"] == true,
                )
            })
            .collect()
    }

    /// The download's notices: each `received` and `total`.
    fn progress(&self) -> Vec<(u64, Option<u64>)> {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .filter(|notice| notice["kind"] == "update")
            .map(|notice| {
                (
                    notice["received"].as_u64().unwrap(),
                    notice["total"].as_u64(),
                )
            })
            .collect()
    }

    /// Wait until the page has been told of an update's close request: its
    /// number.
    fn update_request(&self) -> u64 {
        self.update_request_after(0)
    }

    /// Wait until the page has been told of an update's close request after
    /// request `after`: its number.
    fn update_request_after(&self, after: u64) -> u64 {
        let waiting = Instant::now();
        loop {
            if let Some((request, update)) = self.close_requests().last().copied()
                && request > after
            {
                assert!(update, "a close request marked as an update's");
                return request;
            }
            assert!(
                waiting.elapsed() < Duration::from_secs(20),
                "no close request"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// The page answers close request `request`, as `answer_close` does,
    /// with `destroy` counting the window's closes.
    fn answer(&self, request: u64, close: bool, destroyed: &Cell<u32>) -> Answered<()> {
        self.starts.lock().unwrap().events.push("answered".into());
        answer(
            self.documents(),
            self.closing(),
            Page(Some(self.page)),
            request,
            close,
            |_| destroyed.set(destroyed.get() + 1),
        )
        .unwrap()
    }

    fn started(&self) -> usize {
        self.starts.lock().unwrap().started.len()
    }

    /// Every file under the app's data and the user's files, with its bytes,
    /// or `None` for one that can't be read: the kept copies' owner lock,
    /// which Windows won't let anyone read while the app holds it.
    fn disk(&self) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
        let mut disk = BTreeMap::new();
        for root in [&self.data.0, &self.files.0] {
            walk(root, &mut disk);
        }
        disk
    }
}

fn walk(dir: &Path, disk: &mut BTreeMap<PathBuf, Option<Vec<u8>>>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, disk);
        } else {
            let bytes = std::fs::read(&path).ok();
            disk.insert(path, bytes);
        }
    }
}

fn wait<T>(task: tauri::async_runtime::JoinHandle<T>) -> T {
    tauri::async_runtime::block_on(task).unwrap()
}

// The switch, and where updates are on.

#[test]
fn updates_are_on_only_with_the_switch_on_on_windows_in_a_release_build() {
    assert!(supported(true, true, true));
    // The switch off, in a build that is otherwise supported.
    assert!(!supported(false, true, true));
    // macOS and Linux; `tauri dev` and the tests, which are debug builds.
    assert!(!supported(true, false, true));
    assert!(!supported(true, true, false));
    assert!(!supported(false, false, false));
    // This build: a test, so off, whatever the switch says.
    assert!(!updates_supported());
    assert!(!Updates::new().supported);
}

/// The switch as it is: on, so a release build on Windows can check, and
/// a debug build, macOS and Linux still can't.
#[test]
fn with_the_switch_as_it_is_a_release_build_on_windows_updates_and_nothing_else_does() {
    // A release build on Windows: the installed app.
    assert!(supported_in(true, true));
    // A debug build on Windows: `tauri dev` and the tests.
    assert!(!supported_in(true, false));
    // macOS and Linux, release or debug.
    assert!(!supported_in(false, true));
    assert!(!supported_in(false, false));
}

/// With updates off, as with the switch off in a release build on Windows,
/// or anywhere else: `update_info` says so, the other two commands are
/// refused, and the source gets no request. `update_info` never makes one,
/// with updates on or off.
#[test]
fn with_updates_off_nothing_is_asked_and_both_commands_are_refused() {
    let builds = [
        (false, true, true),
        (true, false, true),
        (true, true, false),
    ];
    for (enabled, windows, release) in builds {
        let supported = supported(enabled, windows, release);
        let test = app_with(
            "off",
            Options {
                supported,
                ..Options::default()
            },
        );
        publish(&test.source, &test.key, "1.5.0", "Newer.");
        let info = info(&test.handle(), test.updates());
        let off = UpdateInfo {
            current: CURRENT.into(),
            supported: false,
        };
        assert_eq!(info, off);
        assert_eq!(test.check(), Err(OFF.into()));
        assert_eq!(wait(test.install()), Err(OFF.into()));
        assert!(test.source.requests().is_empty());
        assert!(test.sent.lock().unwrap().is_empty());
    }
    let test = app("info");
    publish(&test.source, &test.key, "1.5.0", "Newer.");
    let info = info(&test.handle(), test.updates());
    assert!(info.supported);
    assert_eq!(info.current, CURRENT);
    assert!(test.source.requests().is_empty());
}

// Checking.

#[test]
fn only_a_higher_version_is_found_with_its_notes_cut_to_the_limit() {
    let test = app("versions");
    for same_or_lower in [CURRENT, "v1.4.0", "1.3.9", "0.9.0", "1.4.0-beta.1"] {
        publish(&test.source, &test.key, same_or_lower, "Notes.");
        assert_eq!(test.check(), Ok(None), "{same_or_lower}");
    }
    let notes = "Fixed. ".repeat(1_000);
    publish(&test.source, &test.key, "1.5.0", &notes);
    let found = test.check().unwrap().unwrap();
    assert_eq!(found.version, "1.5.0");
    assert_eq!(found.notes.chars().count(), NOTES_LIMIT);
    assert!(found.notes.ends_with('…'));
    assert!(notes.starts_with(found.notes.trim_end_matches('…')));
    // Short notes as they are; none as none.
    publish(&test.source, &test.key, "2.0.0", "Two.");
    let two = Found {
        version: "2.0.0".into(),
        notes: "Two.".into(),
    };
    assert_eq!(test.check(), Ok(Some(two)));
    publish(&test.source, &test.key, "2.0.1", "");
    assert_eq!(test.check().unwrap().unwrap().notes, "");
    // Nothing newer: nothing to install.
    publish(&test.source, &test.key, CURRENT, "");
    assert_eq!(test.check(), Ok(None));
    assert_eq!(wait(test.install()), Err(NOTHING_FOUND.into()));
    assert!(test.sent.lock().unwrap().is_empty());
}

#[test]
fn notes_are_cut_by_characters() {
    assert_eq!(cut("short", 10), "short");
    assert_eq!(cut("exactly 10", 10), "exactly 10");
    assert_eq!(cut("eleven char", 10), "eleven ch…");
    assert_eq!(cut("ééééé", 3), "éé…");
    assert_eq!(cut("", 3), "");
}

/// What a check sends: one GET of the one address, with these headers and
/// no others. Nothing about the app or the user but the plugin's name and
/// version, and nothing at all until a check is asked for.
#[test]
fn a_check_asks_the_one_address_with_only_these_headers() {
    let test = app("headers");
    publish(&test.source, &test.key, "1.5.0", "");
    assert!(test.source.requests().is_empty());
    test.check().unwrap();
    let requests = test.source.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].line, "GET /latest.json HTTP/1.1");
    let host = test.source.origin.trim_start_matches("http://");
    let mut headers = requests[0].headers.clone();
    headers.sort();
    assert_eq!(
        headers,
        [
            "accept: application/json".to_owned(),
            format!("host: {host}"),
            "user-agent: tauri-plugin-updater/2.14.1".to_owned(),
        ]
    );
}

#[test]
fn a_failed_check_says_why_and_changes_nothing() {
    let test = app("failures");
    // Found first: a failure afterwards leaves it as it was.
    publish(&test.source, &test.key, "1.5.0", "");
    assert!(test.check().unwrap().is_some());
    let other_platforms = json!({
        "version": "1.6.0",
        "platforms": {
            "linux-x86_64": { "url": test.source.url("/x"), "signature": "c2ln" },
            "darwin-aarch64": { "url": test.source.url("/y"), "signature": "c2ln" },
        },
    });
    let failures = [
        (
            b"<html>not JSON</html>".to_vec(),
            200,
            "wasn't a description of an update",
        ),
        (
            br#"{"version":"1.6.0"}"#.to_vec(),
            200,
            "wasn't a description of an update",
        ),
        (
            br#"{"version":"next"}"#.to_vec(),
            200,
            "wasn't a description of an update",
        ),
        (
            other_platforms.to_string().into_bytes(),
            200,
            "has no Windows installer",
        ),
        (b"broken".to_vec(), 500, "answered with an error"),
        (b"gone".to_vec(), 404, "answered with an error"),
    ];
    for (body, status, why) in failures {
        test.source.route("/latest.json", Reply::Body(status, body));
        let failed = test.check().unwrap_err();
        assert!(
            failed.starts_with("AnotherMD couldn't check for updates: "),
            "{failed}"
        );
        assert!(failed.contains(why), "{failed}");
        assert!(failed.ends_with("Nothing was changed."), "{failed}");
        assert_eq!(
            test.updates().lock().found.as_ref().unwrap().version,
            "1.5.0"
        );
    }
    assert!(test.sent.lock().unwrap().is_empty());
}

#[test]
fn a_check_that_cant_reach_the_server_says_so() {
    // Nothing listens at the address.
    let gone = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/latest.json", gone.local_addr().unwrap());
    drop(gone);
    let options = Options {
        address: Some(address),
        ..Options::default()
    };
    let test = app_with("offline", options);
    let failed = test.check().unwrap_err();
    assert!(failed.contains("couldn't be reached"), "{failed}");
    assert!(test.updates().lock().found.is_none());
}

#[test]
fn a_check_that_takes_too_long_fails_and_changes_nothing() {
    let options = Options {
        check_limit: Duration::from_millis(300),
        ..Options::default()
    };
    let test = app_with("timeout", options);
    publish(&test.source, &test.key, "1.5.0", "");
    assert!(test.check().unwrap().is_some());
    test.source.route("/latest.json", Reply::Silent);
    let started = Instant::now();
    let failed = test.check().unwrap_err();
    assert!(failed.contains("didn't answer within"), "{failed}");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(
        test.updates().lock().found.as_ref().unwrap().version,
        "1.5.0"
    );
}

#[test]
fn a_check_while_one_runs_waits_for_the_same_answer() {
    let test = app("one-check");
    publish(&test.source, &test.key, "1.5.0", "One.");
    let gate = Arc::new(Gate::default());
    let json = latest("1.5.0", "One.", &test.source.url("/installer.exe"), "c2ln");
    let gated = Reply::Gated(Arc::clone(&gate), Box::new(Reply::Body(200, json)));
    test.source.route("/latest.json", gated);
    let checks: Vec<_> = (0..3)
        .map(|_| {
            let app = test.handle();
            tauri::async_runtime::spawn(async move { check(&app).await })
        })
        .collect();
    let waiting = Instant::now();
    while test.source.requests().is_empty() {
        assert!(waiting.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(5));
    }
    // The other two have come meanwhile, and wait.
    std::thread::sleep(Duration::from_millis(200));
    gate.open();
    for answer in checks.into_iter().map(wait) {
        assert_eq!(answer.unwrap().unwrap().version, "1.5.0");
    }
    assert_eq!(test.source.requests().len(), 1);
    // Once it has answered, the next check asks again.
    test.check().unwrap();
    assert_eq!(test.source.requests().len(), 2);
}

// Installing.

/// Check, finding `version`, published with `notes`.
fn found(test: &Test, version: &str) -> Vec<u8> {
    let bytes = publish(&test.source, &test.key, version, "Notes.");
    assert_eq!(test.check().unwrap().unwrap().version, version);
    bytes
}

#[test]
fn installing_with_nothing_found_or_while_an_install_runs_is_refused() {
    let test = app("refused");
    assert_eq!(wait(test.install()), Err(NOTHING_FOUND.into()));
    let bytes = found(&test, "1.5.0");
    // The first install's download waits at the source.
    let gate = Arc::new(Gate::default());
    let slow = Reply::Gated(Arc::clone(&gate), Box::new(Reply::Body(200, bytes)));
    test.source.route("/installer.exe", slow);
    let first = test.install();
    let waiting = Instant::now();
    while !test
        .source
        .requests()
        .iter()
        .any(|r| r.line.contains("installer"))
    {
        assert!(waiting.elapsed() < Duration::from_secs(20));
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(wait(test.install()), Err(BUSY.into()));
    gate.open();
    // The first goes on to ask to close; Cancel ends it, and another may
    // start.
    let request = test.update_request();
    assert_eq!(test.answer(request, false, &Cell::new(0)), Answered::Stays);
    assert_eq!(wait(first), Ok(Installed::Cancelled));
    let second = test.install();
    let request = test.update_request_after(request);
    assert_eq!(test.answer(request, false, &Cell::new(0)), Answered::Stays);
    assert_eq!(wait(second), Ok(Installed::Cancelled));
    assert_eq!(test.started(), 0);
}

/// A download that fails, or doesn't verify, is refused with a sentence,
/// and nothing else happens: no close request, and the documents, kept
/// copies and session as they were.
#[test]
fn a_download_that_fails_or_doesnt_verify_changes_nothing_and_asks_nothing() {
    let test = app("bad-download");
    let bytes = found(&test, "1.5.0");
    let disk = test.disk();
    let other = key();
    let mut changed = bytes.clone();
    changed[1000] ^= 1;
    let signed = |key: &Key, bytes: &[u8], version: Option<&str>| {
        let json = latest(
            "1.5.0",
            "",
            &test.source.url("/installer.exe"),
            &signature(key, bytes, version),
        );
        Reply::Body(200, json)
    };
    let cases = [
        // Cut short, a server error, and gone.
        (
            None,
            Reply::CutShort(bytes.len(), bytes[..1000].to_vec()),
            "couldn't be downloaded",
        ),
        (
            None,
            Reply::Body(500, b"broken".to_vec()),
            "couldn't be downloaded",
        ),
        (
            None,
            Reply::Body(404, b"gone".to_vec()),
            "couldn't be downloaded",
        ),
        // One byte changed after signing.
        (
            None,
            Reply::Body(200, changed.clone()),
            "signature didn't check out",
        ),
        // Signed with another key.
        (
            Some(signed(&other, &bytes, Some("1.5.0"))),
            Reply::Body(200, bytes.clone()),
            "signature didn't check out",
        ),
        // Signed for another version: an older release offered as newer.
        (
            Some(signed(&test.key, &bytes, Some("1.4.1"))),
            Reply::Body(200, bytes.clone()),
            "signature didn't check out",
        ),
        // Signed with no version, which the config refuses
        // (`requireSignedVersion`).
        (
            Some(signed(&test.key, &bytes, None)),
            Reply::Body(200, bytes.clone()),
            "signature didn't check out",
        ),
    ];
    for (json, installer, why) in cases {
        if let Some(json) = json {
            test.source.route("/latest.json", json);
            assert!(test.check().unwrap().is_some());
        }
        test.source.route("/installer.exe", installer);
        let failed = wait(test.install()).unwrap_err();
        assert!(
            failed.starts_with("The update to AnotherMD 1.5.0 "),
            "{failed}"
        );
        assert!(failed.contains(why), "{failed}");
        assert!(failed.ends_with("Nothing was changed."), "{failed}");
        assert!(test.close_requests().is_empty());
        assert_eq!(test.started(), 0);
        assert_eq!(test.disk(), disk);
        // The window's own close still goes to the page, as the first.
        publish(&test.source, &test.key, "1.5.0", "");
        assert!(test.check().unwrap().is_some());
    }
    let notices = test.notices().lock().unwrap();
    let mut closing = test.closing().lock().unwrap();
    assert_eq!(closing.request(&notices, true), Decision::Webview);
    assert_eq!(test.close_requests(), [(1, false)]);
}

/// The signature check itself, as the plugin makes it: the stand-in signed
/// with the throwaway key verifies; with one byte changed, or signed with
/// another key, it doesn't.
#[test]
fn the_plugins_signature_check_takes_only_the_keys_own_signature_of_those_bytes() {
    let test = app("verify");
    found(&test, "1.5.0");
    let update = test.updates().lock().found.clone().unwrap();
    let bytes = installer();
    assert!(update.verify(&bytes).is_ok());
    let mut changed = bytes.clone();
    changed[2] ^= 0x20;
    assert!(update.verify(&changed).is_err());
    let mut longer = bytes.clone();
    longer.push(0);
    assert!(update.verify(&longer).is_err());
    let mut other = update.clone();
    other.signature = signature(&key(), &bytes, Some("1.5.0"));
    assert!(other.verify(&bytes).is_err());
}

/// A verified download: one close request, marked as an update's, after
/// the download's notices. Answered "don't close", the installer never
/// starts, the window stays, and a later install works; answered "close",
/// the installer starts exactly once, after the answer, with the bytes
/// downloaded, and the text kept on disk by then.
#[test]
fn a_verified_download_asks_once_and_installs_only_on_close() {
    let test = app("install");
    let bytes = found(&test, "1.5.0");
    let disk = test.disk();
    let destroyed = Cell::new(0);
    let first = test.install();
    let request = test.update_request();
    // The download's notices came first: the last says it all came.
    let progress = test.progress();
    let total = bytes.len() as u64;
    assert_eq!(progress.last(), Some(&(total, Some(total))));
    assert!(progress.windows(2).all(|pair| pair[0].0 < pair[1].0));
    assert_eq!(test.close_requests(), [(request, true)]);
    assert_eq!(test.started(), 0);
    // Don't close: nothing starts, nothing closes.
    assert_eq!(test.answer(request, false, &destroyed), Answered::Stays);
    assert_eq!(wait(first), Ok(Installed::Cancelled));
    assert_eq!(test.started(), 0);
    assert_eq!(destroyed.get(), 0);
    assert_eq!(test.disk(), disk);
    // Again, and close: the installer starts once, after the answer.
    let second = test.install();
    let request = test.update_request_after(request);
    assert_eq!(test.started(), 0);
    assert_eq!(
        test.answer(request, true, &destroyed),
        Answered::Updating(true)
    );
    assert_eq!(wait(second), Ok(Installed::Installing));
    let starts = test.starts.lock().unwrap();
    assert_eq!(starts.events, ["answered", "answered", "started"]);
    assert_eq!(starts.started, [("1.5.0".to_owned(), bytes)]);
    // Not Rust's own close: the update's installer ends the app.
    assert_eq!(destroyed.get(), 0);
    // An answer to it again changes nothing.
    drop(starts);
    assert_eq!(test.answer(request, true, &destroyed), Answered::Stays);
    assert_eq!(test.started(), 1);
}

/// The kept text, the session and the recent files are on disk by the time
/// the installer starts: what the page kept as it was asked to close, and
/// text Rust holds for no document, written by the answer.
#[test]
fn whats_kept_is_on_disk_before_the_installer_starts() {
    let test = app("kept");
    found(&test, "1.5.0");
    let task = test.install();
    let request = test.update_request();
    // The page keeps its tab's newest text, as it does for any close.
    let id = test.tab;
    assert_eq!(
        keep_or_late(test.documents(), id, 2, b"notes, edited again\n", false),
        Ok(true)
    );
    let kept_before = test.disk();
    assert!(
        kept_before
            .values()
            .flatten()
            .any(|bytes| bytes.ends_with(b"notes, edited again\n"))
    );
    assert_eq!(
        test.answer(request, true, &Cell::new(0)),
        Answered::Updating(true)
    );
    assert_eq!(wait(task), Ok(Installed::Installing));
    // Nothing more was written as it started: all was on disk already.
    assert_eq!(test.disk(), kept_before);
}

/// An update never takes Rust's own question. No channel, a channel that
/// fails: refused, with nothing sent. A page that never answers: the update
/// is dropped after the limit, and its late answer changes nothing.
#[test]
fn with_no_page_to_ask_or_no_answer_the_update_is_dropped_and_nothing_closes() {
    for channel in [None, Some(false)] {
        let options = Options {
            channel,
            ..Options::default()
        };
        let test = app_with("no-page", options);
        found(&test, "1.5.0");
        let disk = test.disk();
        assert_eq!(wait(test.install()), Err(NO_PAGE.into()));
        assert!(test.sent.lock().unwrap().is_empty());
        assert_eq!(test.started(), 0);
        assert_eq!(test.disk(), disk);
        // Nothing waits: the window's own close is Rust's, as before.
        let notices = test.notices().lock().unwrap();
        let mut closing = test.closing().lock().unwrap();
        assert_eq!(closing.request(&notices, true), Decision::Here);
    }
    let options = Options {
        answer_limit: Duration::from_millis(300),
        ..Options::default()
    };
    let test = app_with("no-answer", options);
    found(&test, "1.5.0");
    let destroyed = Cell::new(0);
    let task = test.install();
    let request = test.update_request();
    assert_eq!(wait(task), Err(NO_ANSWER.into()));
    // Late: changes nothing, and asks nothing.
    assert_eq!(test.answer(request, true, &destroyed), Answered::Stays);
    assert_eq!(test.started(), 0);
    assert_eq!(destroyed.get(), 0);
    // The next close is the page's again, as a new request.
    let notices = test.notices().lock().unwrap();
    let mut closing = test.closing().lock().unwrap();
    assert_eq!(closing.request(&notices, true), Decision::Webview);
}

/// The window's own close, while an update's close request waits: Rust asks
/// itself about that one, as for any close the page hasn't answered yet;
/// and an update while the page hasn't answered the window's close is
/// refused, with nothing sent.
#[test]
fn an_update_and_the_windows_own_close_never_take_each_others_answer() {
    let test = app("both");
    found(&test, "1.5.0");
    // The window's close first: the update waits for nothing, and is refused.
    {
        let notices = test.notices().lock().unwrap();
        let mut closing = test.closing().lock().unwrap();
        assert_eq!(closing.request(&notices, true), Decision::Webview);
    }
    assert_eq!(wait(test.install()), Err(WINDOW_CLOSING.into()));
    assert_eq!(test.close_requests(), [(1, false)]);
    let destroyed = Cell::new(0);
    assert_eq!(test.answer(1, false, &destroyed), Answered::Stays);
    // The update first: the window's close asks here, and the page's answer
    // is the update's.
    let task = test.install();
    let request = test.update_request_after(1);
    {
        let notices = test.notices().lock().unwrap();
        let mut closing = test.closing().lock().unwrap();
        assert_eq!(closing.request(&notices, true), Decision::Here);
    }
    assert_eq!(
        test.answer(request, true, &destroyed),
        Answered::Updating(true)
    );
    assert_eq!(wait(task), Ok(Installed::Installing));
    assert_eq!(destroyed.get(), 0);
}

/// An answer that says close, but would lose what the page that answered
/// hasn't asked about, drops the update, and never asks.
#[test]
fn an_answer_that_would_lose_unasked_text_drops_the_update() {
    let test = app("unsettled");
    found(&test, "1.5.0");
    let task = test.install();
    let request = test.update_request();
    // A page loaded since opened a document this page doesn't have.
    {
        let mut documents = test.documents().lock().unwrap();
        let newer = documents.pages.start();
        documents.for_page(Page(Some(newer))).unwrap();
        documents.add_untitled();
    }
    let destroyed = Cell::new(0);
    assert_eq!(test.answer(request, true, &destroyed), Answered::Stays);
    let dropped = wait(task).unwrap_err();
    assert!(dropped.contains("would lose Untitled"), "{dropped}");
    assert_eq!(test.started(), 0);
    assert_eq!(destroyed.get(), 0);
}

/// An installer that can't be started: the window stays, the reply says
/// why, and the next close or install goes ahead.
#[test]
fn an_installer_that_cant_start_leaves_the_window_open_and_says_why() {
    let test = app("no-start");
    found(&test, "1.5.0");
    test.starts.lock().unwrap().fail = Some("The operation was canceled by the user.".into());
    let destroyed = Cell::new(0);
    let task = test.install();
    let request = test.update_request();
    assert_eq!(
        test.answer(request, true, &destroyed),
        Answered::Updating(false)
    );
    let failed = wait(task).unwrap_err();
    assert_eq!(
        failed,
        "The installer for AnotherMD 1.5.0 couldn't be started: The operation was canceled by the user. AnotherMD stays open, as it was."
    );
    assert_eq!(destroyed.get(), 0);
    // Nothing waits: the window's own close goes to the page.
    let notices = test.notices().lock().unwrap();
    let mut closing = test.closing().lock().unwrap();
    assert_eq!(closing.request(&notices, true), Decision::Webview);
}

/// No answer in time, as the answer is carried out: the answer's end is the
/// reply, not the time limit's.
#[test]
fn an_answer_being_carried_out_as_time_runs_out_is_the_reply() {
    let mut closing = Closing::default();
    let sent = Arc::default();
    let mut notices = Notices::default();
    notices.listen(channel(&sent, true));
    let test = app("race");
    found(&test, "1.5.0");
    let update = test.updates().lock().found.clone().unwrap();
    let (close, mut answer) =
        UpdateClose::new(update, Vec::new(), Arc::new(|_: &Update, _: &[u8]| Ok(())));
    let request = closing.request_update(&notices, close).unwrap();
    // The answer takes it, then time runs out: it isn't dropped.
    let taken = closing.take_update(request).unwrap();
    assert!(!closing.drop_update(request));
    assert!(taken.start());
    assert_eq!(answer.try_recv(), Ok(Ok(Installed::Installing)));
    // A request that has gone unanswered is dropped once.
    let (close, mut answer) = UpdateClose::new(
        test.updates().lock().found.clone().unwrap(),
        Vec::new(),
        Arc::new(|_: &Update, _: &[u8]| Ok(())),
    );
    assert!(closing.answer(request, true));
    let request = closing.request_update(&notices, close).unwrap();
    assert!(closing.drop_update(request));
    assert!(!closing.drop_update(request));
    assert!(answer.try_recv().is_err());
    assert!(!closing.answer(request, true));
}

#[test]
fn the_downloads_notices_come_at_most_every_tenth_of_a_second_and_at_the_end() {
    let start = Instant::now();
    let at = |ms: u64| start + Duration::from_millis(ms);
    let mut progress = Progress::default();
    let told = |notice: Option<Notice>| {
        notice.map(|notice| match notice {
            Notice::Update { received, total } => (received, total),
            _ => unreachable!(),
        })
    };
    assert_eq!(
        told(progress.chunk(10, Some(100), at(0))),
        Some((10, Some(100)))
    );
    assert_eq!(told(progress.chunk(10, Some(100), at(50))), None);
    assert_eq!(told(progress.chunk(10, Some(100), at(99))), None);
    assert_eq!(
        told(progress.chunk(10, Some(100), at(100))),
        Some((40, Some(100)))
    );
    assert_eq!(told(progress.chunk(10, Some(100), at(150))), None);
    // The last chunk is told at once.
    assert_eq!(
        told(progress.chunk(50, Some(100), at(160))),
        Some((100, Some(100)))
    );
    assert_eq!(told(progress.last()), None);
    // With no total, the end is told once the download has ended.
    let mut progress = Progress::default();
    assert_eq!(told(progress.chunk(5, None, at(0))), Some((5, None)));
    assert_eq!(told(progress.chunk(5, None, at(10))), None);
    assert_eq!(told(progress.last()), Some((10, None)));
    // As the webview gets them.
    let notice = Notice::Update {
        received: 3,
        total: None,
    };
    assert_eq!(
        serde_json::to_value(notice).unwrap(),
        json!({ "kind": "update", "received": 3, "total": null })
    );
    let close = Notice::Close {
        request: 2,
        update: true,
    };
    assert_eq!(
        serde_json::to_value(close).unwrap(),
        json!({ "kind": "close", "request": 2, "update": true })
    );
}

#[test]
fn the_webview_gets_its_replies_as_these() {
    assert_eq!(
        serde_json::to_value(Installed::Cancelled).unwrap(),
        json!("cancelled")
    );
    assert_eq!(
        serde_json::to_value(Installed::Installing).unwrap(),
        json!("installing")
    );
    let info = UpdateInfo {
        current: "1.4.0".into(),
        supported: false,
    };
    assert_eq!(
        serde_json::to_value(info).unwrap(),
        json!({ "current": "1.4.0", "supported": false })
    );
    let found = Found {
        version: "1.5.0".into(),
        notes: "Notes.".into(),
    };
    assert_eq!(
        serde_json::to_value(found).unwrap(),
        json!({ "version": "1.5.0", "notes": "Notes." })
    );
}

// The config, and the webview's permissions.

/// One endpoint: the app's repository's `latest.json`, over https,
/// with no variables, so a check says nothing about the app or the user.
/// A real public key, passive installs, versions checked against the
/// signature, and nothing `dangerous…`.
#[test]
fn the_updaters_config_asks_one_fixed_https_address_and_has_the_pinned_key() {
    let config = config();
    let updater = &config["plugins"]["updater"];
    assert_eq!(updater["endpoints"], json!([ADDRESS]));
    assert!(ADDRESS.starts_with("https://") && !ADDRESS.contains("{{"));
    assert_eq!(updater["windows"]["installMode"], "passive");
    assert_eq!(updater["requireSignedVersion"], true);
    let keys: Vec<&String> = updater.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 4, "{keys:?}");
    let all = serde_json::to_string(updater).unwrap().to_lowercase();
    assert!(!all.contains("dangerous"), "{all}");
    assert!(!all.contains("allowdowngrades"), "{all}");
    // The plugin takes it as it is (`plugins.updater`), https and all.
    let parsed: tauri_plugin_updater::Config = serde_json::from_value(updater.clone()).unwrap();
    assert_eq!(parsed.endpoints.len(), 1);
    assert_eq!(parsed.endpoints[0].as_str(), ADDRESS);
    assert!(!parsed.dangerous_insecure_transport_protocol);
    assert!(!parsed.dangerous_accept_invalid_certs);
    assert!(!parsed.dangerous_accept_invalid_hostnames);
    // The release key: a minisign public key, as the Tauri CLI writes it,
    // base64 of its text. Its private half is made and held outside the
    // repository, never here. It's pinned whole, with the key id given
    // with it, so a key swapped or changed by a character fails here:
    // every copy installed from then on trusts only this key.
    let pubkey = updater["pubkey"].as_str().unwrap();
    assert!(
        !pubkey.trim().is_empty(),
        "tauri.conf.json has no updater public key"
    );
    let text = String::from_utf8(STANDARD.decode(pubkey).unwrap()).unwrap();
    assert_eq!(
        text,
        "untrusted comment: minisign public key: 42B3FA1B0DA7F7F3\n\
         RWTz96cNG/qzQtKPloCTeU+uLaJGnJSnKcF9DOU37kotZb1VAalllkrJ\n"
    );
    let key = minisign::PublicKeyBox::from_string(&text)
        .unwrap()
        .into_public_key()
        .unwrap();
    // minisign keeps the id's bytes little-endian, and shows them reversed.
    let id: String = key
        .keynum()
        .iter()
        .rev()
        .map(|byte| format!("{byte:02X}"))
        .collect();
    assert_eq!(id, "42B3FA1B0DA7F7F3");
}

/// Registering the plugin gives the webview none of its commands: no
/// capability names an `updater:` permission, and the window's has the
/// app's three update commands only.
#[test]
fn the_webview_has_no_updater_permission() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    for entry in std::fs::read_dir(folder).unwrap().flatten() {
        let text = std::fs::read_to_string(entry.path()).unwrap();
        let capability: Value = serde_json::from_str(&text).unwrap();
        let permissions = capability["permissions"].as_array().unwrap();
        for permission in permissions {
            let name = permission
                .as_str()
                .or_else(|| permission["identifier"].as_str())
                .unwrap();
            assert!(!name.starts_with("updater:"), "{name}");
        }
        let updates: Vec<&str> = permissions
            .iter()
            .filter_map(Value::as_str)
            .filter(|name| name.contains("update"))
            .collect();
        assert_eq!(
            updates,
            [
                "allow-check-update",
                "allow-install-update",
                "allow-update-info"
            ]
        );
    }
}

/// The page is loaded again while the update's close request waits, and
/// the window's own close goes to the new page: the update is dropped,
/// saying so, and nothing it asked for closes anything.
#[test]
fn a_close_request_to_a_page_loaded_since_drops_the_update() {
    let test = app("reloaded");
    found(&test, "1.5.0");
    let task = test.install();
    let request = test.update_request();
    let again = Arc::default();
    test.notices().lock().unwrap().listen(channel(&again, true));
    {
        let notices = test.notices().lock().unwrap();
        let mut closing = test.closing().lock().unwrap();
        assert_eq!(closing.request(&notices, true), Decision::Webview);
    }
    assert_eq!(wait(task), Err(DROPPED.into()));
    let destroyed = Cell::new(0);
    assert_eq!(test.answer(request, true, &destroyed), Answered::Stays);
    assert_eq!(test.started(), 0);
    assert_eq!(destroyed.get(), 0);
}

/// A page that has gone installs nothing, and asks nothing.
#[test]
fn a_page_that_has_gone_installs_nothing() {
    let test = app("gone");
    found(&test, "1.5.0");
    {
        let mut documents = test.documents().lock().unwrap();
        let newer = documents.pages.start();
        assert!(documents.pages.take_over(Page(Some(newer))));
    }
    assert_eq!(wait(test.install()), Err(crate::page::GONE.into()));
    assert!(test.close_requests().is_empty());
    assert!(test.progress().is_empty());
}

/// The sentences say the limits the code has.
#[test]
fn the_sentences_say_the_limits() {
    let minutes = format!("within {} minutes", ANSWER_LIMIT.as_secs() / 60);
    assert!(NO_ANSWER.contains(&minutes), "{NO_ANSWER}");
}
