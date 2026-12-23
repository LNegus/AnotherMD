// Updates: asking whether a newer version exists, and, when the user
// says so, downloading it, checking its signature, keeping every unsaved
// tab's text, and starting the installer.
//
// The switch. Updates are on: `UPDATES_ENABLED`, below, read only by
// `supported_in`. The address and the key are in tauri.conf.json
// (`plugins.updater`). It is fixed when the app is built: not a setting,
// an environment variable, an argument or a file the app reads, and
// neither the user nor the webview can change it. A copy built with it
// off never asks anything, so it can never find an update.
//
// On doesn't mean checking. Rust checks only when the webview asks, and
// the webview asks by itself only once the user has said yes to checking
// automatically, which the app asks once, and then at most once a week,
// as the app starts, never while it stays open (src/update.ts); Check
// for updates in Settings is the user's own request, whatever that
// answer.
//
// Where they are on: a release build, on Windows, with the switch on
// (`supported`). Everywhere else (`tauri dev`, the tests, macOS and
// Linux) `update_info` says they're off, the other two commands are
// refused with a sentence, and Rust makes no request. Only the last step,
// starting the installer, is the platform's: the plugin's own `install`,
// which on Windows starts the NSIS installer and ends the app.
//
// The commands. The webview passes no address, version or path:
// - `update_info`: the app's version, and whether updates are on. Never a
//   request, so Settings can show the version without one.
// - `check_update`: asks the one address in the config, within
//   `CHECK_LIMIT`, off the main thread. Only a version higher than the
//   app's is found; the same or a lower one is nothing. One check runs at
//   a time: a call while one runs waits for that one's answer. Rust keeps
//   what it found, for `install_update`; nothing is downloaded yet. A
//   failure is a sentence, and changes nothing.
// - `install_update`: installs what the last check found in this run. In
//   this order: it downloads the installer to memory, telling the webview
//   how far it is (`Notice::Update`); the plugin checks its signature
//   against the public key, and that the signed version is the one found
//   (`requireSignedVersion`); only then does Rust ask to close the window,
//   as its close button does, marked as an update's (unsaved.rs,
//   `Closing::request_update`). The webview does what it does for any
//   close: it keeps every unsaved tab's text, asks only about a tab
//   whose text can't be kept, and answers. When the answer says close,
//   the installer starts in place of the window only closing (unsaved.rs,
//   `answer`, under the documents' lock, as a close is): passive, then the
//   app again (see "After the restart"). A download that fails or doesn't
//   verify touches nothing and asks nothing. Cancel drops the update, and
//   the window stays as it was. An update never takes Rust's own "Close
//   Without Saving" question: with no page to ask, one that can't be told,
//   one that doesn't answer within `ANSWER_LIMIT`, or an answer that would
//   lose what the page hasn't asked about, the update is dropped with a
//   sentence, and nothing closes. If the installer can't be started, the
//   window stays open and usable, and the reply says why.
//
// What a close writes is on disk before the installer starts. By the time
// the webview answers, it has flushed every tab's kept text (keep.rs, each
// copy and its folder flushed) and given Rust its tabs (`set_tabs`, which
// writes the session, flushed, session.rs); the recent files are written,
// flushed, as each file is opened or saved (recent.rs). Then the answer,
// under the documents' lock, writes any text Rust holds for no document
// (`write_strays`) and checks that nothing is left unsettled, exactly as
// for a close, before the installer starts. So the plugin's
// `on_before_exit` has nothing to write: it is set to do nothing, in place
// of the plugin's default (`cleanup_before_exit`), which hides the window
// before the installer has started, and would leave a hidden, running app
// if it then couldn't be. Nothing a normal exit does is skipped that
// matters: a second launch's files that never opened, which a normal
// exit hands to a new app (passed.rs, `on_exit`), stay unopened, as the
// installer is about to replace the app; their files are untouched.
//
// After the restart (tauri-plugin-updater 2.14.1, src/updater.rs, and
// tauri-bundler 2.10.4's NSIS template, installer.nsi and utils.nsh):
// - The installer gets `/P /UPDATE /R /ARGS` and the app's own arguments,
//   each quoted where needed (`updater_parameters`). `/P` is passive: every
//   page is skipped, with only a progress window. `/UPDATE` installs over
//   the app without running its uninstaller, so the app's data folders
//   (which only the uninstaller removes, and only when its checkbox is
//   ticked and it isn't an update) and the user's documents are never
//   touched, and no shortcut or WebView2 install is redone.
// - If the app is still ending when the installer starts, the installer
//   (`CheckIfAppIsRunning`, through Windows' Restart Manager) asks nothing
//   in passive mode and closes it; everything was on disk already. If it
//   can't, it stops with its own message, installing nothing.
// - Then `/R` starts the app again with those same arguments
//   (`.onInstSuccess`, `RunAsUser`): a file that was on the first command
//   line opens as it did then, and as there's one tab per file, it is the
//   tab the session brings back, not a second one. The session's restore
//   brings back the tabs and their kept text, with nothing new.
//
// Reuse check (2026-12-01): Tauri's own updater plugin (tauri-plugin-
// updater, Apache-2.0 OR MIT) does the request, the download, the minisign
// check and the installer's start, and is used from Rust only: its
// commands are registered, but the webview has no `updater:` permission,
// so it can call none of them. What is written here is what the plugin
// leaves to the app: when updates are on, one check at a time, keeping the
// text first through the close flow, and the sentences.
// `tauri-apps/tauri-action` writes the `latest.json` this reads (the
// Release workflow).
// MarkText's desktop app (MIT) updates through electron-updater, which
// downloads and installs on quit; Electron's, so nothing to take.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_updater::{Error, Update, Updater, UpdaterExt};
use tokio::sync::oneshot;

use crate::document::{self, Documents};
use crate::page::Page;
use crate::unsaved::{Closing, NotAsked, Notice, Notices};

/// The switch: whether this build can check for updates, where they are
/// supported (`supported`), once the user asks it to. On. Read only by
/// `supported_in`.
const UPDATES_ENABLED: bool = true;

/// Whether updates are on in this build.
fn updates_supported() -> bool {
    supported_in(cfg!(windows), !cfg!(debug_assertions))
}

/// Whether updates are on in a build for Windows or another system
/// (`windows`), a release build or a debug one (`release`), with the
/// switch as it is: the one place the switch is read.
const fn supported_in(windows: bool, release: bool) -> bool {
    supported(UPDATES_ENABLED, windows, release)
}

/// Updates are supported only with the switch on (`enabled`), on Windows,
/// in a release build.
const fn supported(enabled: bool, windows: bool, release: bool) -> bool {
    enabled && windows && release
}

/// The platform whose build `latest.json` names (its `platforms` key): the
/// only one updates are built for. Named, not left to the plugin, so that
/// the look-up is the same wherever the tests run.
const TARGET: &str = "windows-x86_64";

/// How long a check may take, from asking to the whole reply.
const CHECK_LIMIT: Duration = Duration::from_secs(15);

/// How long the installer's download may take, from asking to the last byte.
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(10 * 60);

/// How long the webview has to answer an update's close request: to keep
/// every tab's text, and to have the user answer about any it couldn't.
const ANSWER_LIMIT: Duration = Duration::from_secs(5 * 60);

/// The most characters of a release's notes the webview is given.
const NOTES_LIMIT: usize = 2_000;

/// The least time between two of the download's notices.
const PROGRESS_GAP: Duration = Duration::from_millis(100);

/// The refusal of every update command where updates are off.
const OFF: &str = "AnotherMD doesn't update itself in this build, so nothing was asked or changed.";
const NOTHING_FOUND: &str = "There's no update to install: check for updates first.";
const BUSY: &str = "An update is being installed already.";
const WINDOW_CLOSING: &str = "The update wasn't installed: the window is closing already, and hasn't answered yet. Nothing was changed.";
const NO_PAGE: &str = "The update wasn't installed: AnotherMD's window couldn't be asked to keep its tabs' text first. Nothing was changed.";
const NO_ANSWER: &str = "The update wasn't installed: AnotherMD's window didn't finish keeping its tabs' text within 5 minutes. Nothing was closed.";
const DROPPED: &str = "The update wasn't installed: the window was asked to close again before it had answered for the update. Nothing was closed for it.";

/// `update_info`'s reply.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct UpdateInfo {
    /// The app's version.
    current: String,
    /// Whether this build updates itself.
    supported: bool,
}

/// What a check found: a version higher than the app's.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Found {
    version: String,
    /// The release's notes, as text, cut to `NOTES_LIMIT` characters; empty
    /// if it has none. They come from the network: the webview shows them
    /// as text.
    notes: String,
}

impl Found {
    fn of(update: &Update) -> Self {
        Found {
            version: update.version.clone(),
            notes: cut(update.body.as_deref().unwrap_or_default(), NOTES_LIMIT),
        }
    }
}

/// `text`, cut to `limit` characters, the last of them an ellipsis if it
/// was longer.
fn cut(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let mut notes: String = text.chars().take(limit.saturating_sub(1)).collect();
    notes.push('…');
    notes
}

/// How `install_update` ended, when it replies: the user cancelled at the
/// question, and the window stays as it was; or the installer has started,
/// and the app is ending, so this reply rarely arrives.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Installed {
    Cancelled,
    Installing,
}

/// A check's answer, for every caller waiting for it.
type Checked = Result<Option<Found>, String>;

/// Starts the installer the update brought, given its bytes: the plugin's
/// own install, or a test's stand-in.
type Start = Arc<dyn Fn(&Update, &[u8]) -> Result<(), String> + Send + Sync>;

/// The updates: whether they are on, and what the last check found.
pub(crate) struct Updates {
    supported: bool,
    check_limit: Duration,
    answer_limit: Duration,
    start: Start,
    /// A test's own update source: its address and public key, in place
    /// of the config's. Never in the app.
    #[cfg(test)]
    source: Option<(String, String)>,
    state: Mutex<Checks>,
}

/// What `Updates` keeps as checks and installs come and go.
#[derive(Default)]
struct Checks {
    /// While a check runs: those waiting for its answer.
    checking: Option<Vec<oneshot::Sender<Checked>>>,
    /// What the last check that answered found.
    found: Option<Update>,
    /// Whether an install is under way.
    installing: bool,
}

impl Updates {
    /// The app's: on as this build has it (`updates_supported`).
    pub(crate) fn new() -> Self {
        Updates {
            supported: updates_supported(),
            check_limit: CHECK_LIMIT,
            answer_limit: ANSWER_LIMIT,
            start: Arc::new(|update: &Update, bytes: &[u8]| {
                update.install(bytes).map_err(|e| e.to_string())
            }),
            #[cfg(test)]
            source: None,
            state: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Checks> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The plugin's updater: the address and the key in the config, the
    /// one platform, the time limit, and nothing to do before the app ends
    /// (see "What a close writes" above).
    fn updater<R: Runtime>(&self, app: &AppHandle<R>) -> tauri_plugin_updater::Result<Updater> {
        let builder = app
            .updater_builder()
            .target(TARGET)
            .timeout(self.check_limit)
            .on_before_exit(|| {});
        #[cfg(test)]
        let builder = match &self.source {
            // No proxy: a test asks its own source, and no other host.
            Some((address, pubkey)) => builder
                .endpoints(vec![address.parse()?])?
                .pubkey(pubkey)
                .no_proxy(),
            None => builder,
        };
        builder.build()
    }

    /// A check has answered: keep what it found, if it found anything or
    /// nothing, and give its answer to everyone waiting for it. A failure
    /// changes nothing.
    fn checked(&self, found: Result<Option<Update>, String>) -> Checked {
        let mut state = self.lock();
        let answer = found.map(|update| {
            let reply = update.as_ref().map(Found::of);
            state.found = update;
            reply
        });
        for waiting in state.checking.take().unwrap_or_default() {
            let _ = waiting.send(answer.clone());
        }
        answer
    }

    /// Start an install of what the last check found, unless it found
    /// nothing or an install is under way.
    fn begin(&self) -> Result<Update, String> {
        let mut state = self.lock();
        if state.installing {
            return Err(BUSY.into());
        }
        let update = state.found.clone().ok_or(NOTHING_FOUND)?;
        state.installing = true;
        Ok(update)
    }
}

/// An install under way, until it ends however it ends.
struct Installing<'a>(&'a Updates);

impl Drop for Installing<'_> {
    fn drop(&mut self) {
        self.0.lock().installing = false;
    }
}

/// The app's version, and whether this build updates itself. Asks nothing.
#[tauri::command]
pub fn update_info(app: AppHandle, updates: State<'_, Updates>) -> UpdateInfo {
    info(&app, &updates)
}

fn info<R: Runtime>(app: &AppHandle<R>, updates: &Updates) -> UpdateInfo {
    UpdateInfo {
        current: app.package_info().version.to_string(),
        supported: updates.supported,
    }
}

/// Ask whether there is an update: its version and notes, or `null` if
/// there's nothing newer. A sentence if updates are off, or the check
/// failed. See the top of this file.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<Found>, String> {
    check(&app).await
}

/// `check_update`. The check runs on its own task, which answers everyone
/// waiting for it, the caller first, even if the caller has gone.
pub(crate) async fn check<R: Runtime>(app: &AppHandle<R>) -> Checked {
    let updates = app.state::<Updates>();
    if !updates.supported {
        return Err(OFF.into());
    }
    let waiting = {
        let mut state = updates.lock();
        match &mut state.checking {
            Some(waiting) => {
                let (tx, rx) = oneshot::channel();
                waiting.push(tx);
                Some(rx)
            }
            None => {
                state.checking = Some(Vec::new());
                None
            }
        }
    };
    if let Some(answer) = waiting {
        return answer
            .await
            .unwrap_or_else(|_| Err(checking_failed("the check stopped")));
    }
    let app = app.clone();
    let checked = tauri::async_runtime::spawn(async move {
        let updates = app.state::<Updates>();
        let found = match updates.updater(&app) {
            Ok(updater) => updater.check().await.map_err(|e| check_failed(&e)),
            Err(e) => Err(checking_failed(&clause(&e))),
        };
        updates.checked(found)
    });
    checked
        .await
        .unwrap_or_else(|e| Err(checking_failed(&clause(&e))))
}

/// Why a check failed, as a sentence for the webview.
fn check_failed(error: &Error) -> String {
    match error {
        Error::Reqwest(e) if e.is_timeout() => checking_failed(&format!(
            "the update server didn't answer within {} seconds",
            CHECK_LIMIT.as_secs()
        )),
        Error::Reqwest(e) if e.is_connect() => checking_failed(&format!(
            "the update server couldn't be reached ({})",
            clause(e)
        )),
        Error::Reqwest(e) if e.is_decode() => {
            checking_failed("the update server's reply wasn't a description of an update")
        }
        Error::Serialization(_) | Error::Semver(_) => {
            checking_failed("the update server's reply wasn't a description of an update")
        }
        Error::ReleaseNotFound => {
            checking_failed("the update server answered with an error, and no update")
        }
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            checking_failed("the newest release has no Windows installer")
        }
        e => checking_failed(&clause(e)),
    }
}

/// An error's own text, to go inside a sentence: without the full stop it
/// may end with.
fn clause(error: &impl std::fmt::Display) -> String {
    let text = error.to_string();
    text.trim_end().trim_end_matches('.').to_owned()
}

fn checking_failed(why: &str) -> String {
    format!("AnotherMD couldn't check for updates: {why}. Nothing was changed.")
}

/// Install what the last check found: download it, check its signature,
/// have every tab's text kept as for a close, and start the installer,
/// which ends the app. Replies `cancelled` if the user cancelled at the
/// question; otherwise a sentence saying why nothing was installed. See
/// the top of this file.
///
/// A page that has gone (page.rs) installs nothing.
#[tauri::command]
pub async fn install_update(app: AppHandle, page: Page) -> Result<Installed, String> {
    install(&app, page).await
}

/// `install_update`.
pub(crate) async fn install<R: Runtime>(
    app: &AppHandle<R>,
    page: Page,
) -> Result<Installed, String> {
    let updates = app.state::<Updates>();
    if !updates.supported {
        return Err(OFF.into());
    }
    document::lock(&app.state::<Mutex<Documents>>())?.for_page(page)?;
    let update = updates.begin()?;
    let _installing = Installing(&updates);
    let bytes = download(app, &update).await?;
    close_and_install(app, &updates, update, bytes).await
}

/// Download `update`'s installer, telling the webview how far it is, at
/// most every `PROGRESS_GAP` and once at the end, and have the plugin check
/// its signature. A failure is a sentence, and nothing else has happened.
async fn download<R: Runtime>(app: &AppHandle<R>, update: &Update) -> Result<Vec<u8>, String> {
    let notices = app.state::<Mutex<Notices>>();
    let tell = |notice| {
        notices
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .send(notice);
    };
    let mut update = update.clone();
    update.timeout = Some(DOWNLOAD_LIMIT);
    let mut progress = Progress::default();
    let bytes = update
        .download(
            |chunk, total| {
                if let Some(notice) = progress.chunk(chunk, total, Instant::now()) {
                    tell(notice);
                }
            },
            || {},
        )
        .await
        .map_err(|e| download_failed(&update.version, &e))?;
    if let Some(notice) = progress.last() {
        tell(notice);
    }
    Ok(bytes)
}

/// Why a download failed, or didn't verify, as a sentence.
fn download_failed(version: &str, error: &Error) -> String {
    match error {
        Error::Minisign(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion
        | Error::Base64(_)
        | Error::SignatureUtf8(_) => format!(
            "The update to AnotherMD {version} was downloaded, but its signature didn't check out ({}), so it wasn't installed. Nothing was changed.",
            clause(error)
        ),
        Error::Reqwest(e) if e.is_timeout() => format!(
            "The update to AnotherMD {version} couldn't be downloaded within {} minutes. Nothing was changed.",
            DOWNLOAD_LIMIT.as_secs() / 60
        ),
        e => format!(
            "The update to AnotherMD {version} couldn't be downloaded: {}. Nothing was changed.",
            clause(e)
        ),
    }
}

/// How far a download is, and what the webview was last told.
#[derive(Default)]
struct Progress {
    received: u64,
    total: Option<u64>,
    /// When it was last told, and of how much.
    told: Option<(Instant, u64)>,
}

impl Progress {
    /// A chunk of `len` bytes has come, of `total` if known: a notice, if
    /// the last was at least `PROGRESS_GAP` ago, or this is the last chunk.
    fn chunk(&mut self, len: usize, total: Option<u64>, now: Instant) -> Option<Notice> {
        self.received += len as u64;
        self.total = total;
        let due = self
            .told
            .is_none_or(|(at, _)| now.duration_since(at) >= PROGRESS_GAP);
        if !due && total != Some(self.received) {
            return None;
        }
        self.told = Some((now, self.received));
        Some(self.notice())
    }

    /// The download has ended: a notice of all of it, unless the last one
    /// told of that already.
    fn last(&self) -> Option<Notice> {
        (self.told.map(|(_, told)| told) != Some(self.received)).then(|| self.notice())
    }

    fn notice(&self) -> Notice {
        Notice::Update {
            received: self.received,
            total: self.total,
        }
    }
}

/// Ask the webview to close the window for the update, as its close button
/// does, and wait for its answer, which starts the installer if it says
/// close (`UpdateClose`, carried out by unsaved.rs's `answer`).
async fn close_and_install<R: Runtime>(
    app: &AppHandle<R>,
    updates: &Updates,
    update: Update,
    bytes: Vec<u8>,
) -> Result<Installed, String> {
    let (close, mut answer) = UpdateClose::new(update, bytes, Arc::clone(&updates.start));
    let closing = app.state::<Mutex<Closing>>();
    let request = {
        // Closing first, then Notices: everything that takes both does.
        let mut closing = closing.lock().unwrap_or_else(PoisonError::into_inner);
        let notices = app.state::<Mutex<Notices>>();
        let notices = notices.lock().unwrap_or_else(PoisonError::into_inner);
        closing.request_update(&notices, close).map_err(|why| {
            match why {
                NotAsked::Closing => WINDOW_CLOSING,
                NotAsked::NoPage => NO_PAGE,
            }
            .to_owned()
        })?
    };
    let ended = match tokio::time::timeout(updates.answer_limit, &mut answer).await {
        Ok(ended) => ended,
        Err(_) => {
            // No answer in time: given up, unless the answer is being
            // carried out this moment, whose end is then the reply.
            let dropped = closing
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .drop_update(request);
            if dropped {
                return Err(NO_ANSWER.into());
            }
            answer.await
        }
    };
    // The request was dropped unanswered: a request since took its place.
    ended.unwrap_or_else(|_| Err(DROPPED.into()))
}

/// An update's close request, waiting for the webview's answer
/// (unsaved.rs, `Closing::request_update`): what to do with it, and whom to
/// tell how it ended. Dropped unanswered, it tells `install_update` so.
pub(crate) struct UpdateClose {
    version: String,
    start: Box<dyn FnOnce() -> Result<(), String> + Send>,
    reply: oneshot::Sender<Result<Installed, String>>,
}

impl std::fmt::Debug for UpdateClose {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "UpdateClose({})", self.version)
    }
}

impl UpdateClose {
    fn new(
        update: Update,
        bytes: Vec<u8>,
        start: Start,
    ) -> (Self, oneshot::Receiver<Result<Installed, String>>) {
        let (reply, answer) = oneshot::channel();
        let close = UpdateClose {
            version: update.version.clone(),
            start: Box::new(move || start(&update, &bytes)),
            reply,
        };
        (close, answer)
    }

    /// The answer says the window stays: the update is dropped.
    pub(crate) fn cancelled(self) {
        let _ = self.reply.send(Ok(Installed::Cancelled));
    }

    /// Closing now would lose `unsettled`, which the page that answered
    /// hasn't asked about (`Documents::unsettled`): the update is dropped,
    /// and nothing closes. Never Rust's own question.
    pub(crate) fn unsettled(self, unsettled: &[String]) {
        let _ = self.reply.send(Err(format!(
            "The update wasn't installed: closing now would lose {}, which the window hasn't kept. AnotherMD stays open.",
            unsettled.join(", ")
        )));
    }

    /// The answer says close, and nothing would be lost: start the
    /// installer, which on Windows ends the app. Returns whether it
    /// started; if not, the window stays open, and `install_update` says
    /// why.
    pub(crate) fn start(self) -> bool {
        let started = (self.start)();
        let started_ok = started.is_ok();
        let _ = self.reply.send(started.map(|()| Installed::Installing).map_err(|why| {
            format!(
                "The installer for AnotherMD {} couldn't be started: {}. AnotherMD stays open, as it was.",
                self.version,
                clause(&why)
            )
        }));
        started_ok
    }
}

#[cfg(test)]
mod tests;
