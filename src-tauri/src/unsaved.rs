// Asking before unsaved changes are dropped, for each of several
// documents.
//
// Whatever would drop a document's unsaved changes asks first: Save,
// Don't Save or Cancel. The webview asks before New, Open and every other
// replacement of the document (src/document.ts, `replace()`), and before a
// close, once Rust has told it about one. The question is a native dialog
// that Rust shows (`ask_to_save`), naming the document it is given from
// Rust's own state, so the webview needs no dialog permission.
//
// Closing the window, and quitting:
// - Rust stops every request to close the window (`CloseRequested`: its
//   close button, Alt+F4, or File > Exit, which asks through Tauri's own
//   `close`) or quit (`ExitRequested`, and on macOS `terminate:`, below),
//   and tells the webview (`Notice::Close`). The webview looks at the
//   document itself, asks if it has unsaved changes, saves if told to, and
//   answers (`answer_close`). Rust closes the window only when that answer
//   says to, or when the user tells Rust's own dialog to (below). Closing it
//   ends the app. An answer comes from a page (page.rs): one that has gone
//   since answers nothing, and an answer that would close the window on what
//   that page never asked about (a page loaded since, or text Rust holds
//   that is on no disk: `Documents::unsettled`) has Rust ask itself instead.
//   The answer is decided, and the window closed, under the documents' lock,
//   so that no page takes over in between (`answer`).
// - Rust never decides by the flag the webview keeps (`set_modified`,
//   document.rs) that nothing is unsaved: the flag hears of an edit one
//   IPC call after it, so the first edit after an open or a save could
//   close unasked.
// - The window must close in the end, whatever the webview does. A request
//   that comes while the webview still hasn't answered the last one (it is
//   stuck, or still asking) gets Rust's own dialog instead: Close Without
//   Saving, or Cancel. So does one the webview can't be told about (its
//   channel hasn't come yet, or never will, or fails) while any document
//   is open, or a save holds the documents so Rust can't look: whatever
//   the flags say, as an open document may have an edit whose report is
//   still on its way. The question names the documents
//   whose flags are set, if any. With no document open, and no text held
//   for none (document.rs, `Documents::strays`), there is nothing to lose,
//   and the window closes at once.
// - Rust tells the webview while its own dialog is up, and once it has
//   been answered (`Notice::Question`): the webview has no other way to see
//   it, and holds back any question of its own that nothing the user does
//   is waiting for (src/update.ts), so that two never show at once. A page
//   that gives its channel while one is up is told when it gives it.
// - On macOS, the Dock's Quit, the app menu's Quit (Cmd+Q), and logging out
//   or shutting down send the app `terminate:`, which ends it without an
//   `ExitRequested`. `answer_quit` has AppKit ask first (see "Quitting on
//   macOS").
// - An update (update.rs) asks to close the window the same way,
//   with the request marked as an update's (`Closing::request_update`), and
//   the webview answers it as any other. An answer that says close starts
//   the update's installer in place of closing the window. An update never
//   has Rust ask itself: with no page to tell, or no answer, it is dropped.
//
// Rust tells the webview things through a `Channel` the webview passes to
// `notices` as it starts: close requests here, and files passed to the app
// to open (passed.rs). A Tauri event would need `core:event:`
// permissions, which let the webview listen to any event and emit its own;
// a channel needs only the one command, and reaches only the webview that
// gave it.

use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, RunEvent, Runtime, State, WebviewWindow, Window, WindowEvent};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use crate::document::{self, Documents};
use crate::page::{GONE, Page};
use crate::passed::Passed;
use crate::title_bar::Look;
use crate::update::UpdateClose;

/// The app's one window's label, as tauri.conf.json and
/// capabilities/main.json name it. window.rs makes it.
pub(crate) const WINDOW: &str = "main";

// The question's answers, as its buttons say them.
const SAVE: &str = "Save";
const DONT_SAVE: &str = "Don't Save";
const CANCEL: &str = "Cancel";
/// The answer to Rust's own question (`ask_here`) that closes the window.
const CLOSE_ANYWAY: &str = "Close Without Saving";

/// How long closing waits for a save that is writing to finish (`close_now`).
const WRITE_WAIT: Duration = Duration::from_secs(10);

/// What Rust tells the webview, through the channel it gave `notices`.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Notice {
    /// The user asked to close the window, or to quit. The webview asks
    /// about any unsaved changes, and answers with `answer_close`, giving
    /// `request` back. `update` (update.rs) marks an update's
    /// request, which the webview answers as any other: if its answer says
    /// close, the update's installer starts in place of the window only
    /// closing. Only there when it is true.
    Close {
        request: u64,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        update: bool,
    },
    /// A file was passed to the app (passed.rs): by the OS or by a second
    /// launch of the app, while it runs, or before the page gave its
    /// channel. The webview opens it as it opens any file, in a tab of its
    /// own, with `open_passed`, giving `request` back. The notice has no
    /// path: Rust keeps it.
    Open { request: u64 },
    /// One of Rust's own records couldn't be written: the session
    /// (session.rs), or a document's kept unsaved text written again or
    /// removed (keep.rs). `message` is a sentence that says which, why, and
    /// what it means, for the status line. The user's files and text are as
    /// they were told: this is told once per trouble, not per attempt
    /// (`Documents::troubles`, document.rs).
    Trouble { message: String },
    /// An update's installer is downloading (update.rs): `received`
    /// bytes so far, of `total`, or null if the server didn't say. At most
    /// about ten a second, and once at the end.
    Update { received: u64, total: Option<u64> },
    /// How to draw the title bar's Maximise button (title_bar.rs):
    /// on Windows 11 Rust's own window over it takes the pointer, for snap
    /// layouts, so the page can't see it there. At rest, under the
    /// pointer, or pressed. Sent as it changes, and only on Windows 11.
    #[cfg_attr(not(windows), allow(dead_code))]
    Maximise { look: Look },
    /// Whether one of Rust's own questions about closing (`ask_here`) is
    /// `up`: sent as one shows and as one is answered, and to a page that
    /// gives its channel while one is up. Not when the answer closes the
    /// window, which takes the page with it.
    Question { up: bool },
}

/// The webview's channel for notices, once it has given one (`notices`).
#[derive(Default)]
pub(crate) struct Notices {
    channel: Option<Channel<Notice>>,
    /// The channel's number: a page loaded again gives another.
    listener: u64,
    /// The generation of the page that gave the channel (page.rs), if it
    /// came from one (`listen_from`): 0 if none has.
    page: u64,
    /// How many of Rust's own questions (`ask_here`) are up.
    asking: u32,
}

impl Notices {
    /// Send notices through `channel` from now on, in place of any earlier
    /// one, whose page has gone. It is told at once if one of Rust's own
    /// questions is up: its page may have loaded since that question came.
    pub(crate) fn listen(&mut self, channel: Channel<Notice>) {
        self.channel = Some(channel);
        self.listener += 1;
        if self.asking > 0 {
            self.send(Notice::Question { up: true });
        }
    }

    /// One of Rust's own questions (`ask_here`) shows (`up`), or has been
    /// answered: the webview is told whether any is up now.
    pub(crate) fn asking(&mut self, up: bool) {
        self.asking = if up {
            self.asking.saturating_add(1)
        } else {
            self.asking.saturating_sub(1)
        };
        self.send(Notice::Question {
            up: self.asking > 0,
        });
    }

    /// Send notices through `channel`, page `page`'s (page.rs), from now
    /// on, as `listen`, unless the channel given before is a newer page's:
    /// then `page` has gone, and it changes nothing. Returns whether it
    /// took the channel. A page gives its channel as it starts, and may
    /// do so before it takes the documents over (session.rs), so the page
    /// that went can still be the live one when its own channel reaches
    /// Rust late, after the newer page's: it mustn't take the newer page's
    /// notices, and with them the files passed meanwhile.
    pub(crate) fn listen_from(&mut self, page: u64, channel: Channel<Notice>) -> bool {
        if page < self.page {
            return false;
        }
        self.page = page;
        self.listen(channel);
        true
    }

    /// Send `notice` to the webview. Returns the number of the channel it
    /// went through, or `None` if there is no channel, or the send failed.
    pub(crate) fn send(&self, notice: Notice) -> Option<u64> {
        self.channel.as_ref()?.send(notice).ok()?;
        Some(self.listener)
    }

    /// The number of the channel notices go through, if there is one.
    fn listener(&self) -> Option<u64> {
        self.channel.as_ref().map(|_| self.listener)
    }
}

/// Tell the webview of the records Rust couldn't write, which the command
/// just run met (`Documents::troubles`, document.rs): each as a
/// `Notice::Trouble`. Those that can't be sent (the page hasn't given its
/// channel yet) wait for the next call; `notices` makes one. Takes the two
/// locks one after the other, never one inside the other.
pub(crate) fn tell_troubles(state: &Mutex<Documents>, notices: &Mutex<Notices>) {
    let waiting = match state.lock() {
        Ok(mut documents) if !documents.troubles.is_empty() => {
            std::mem::take(&mut documents.troubles)
        }
        _ => return,
    };
    let unsent: Vec<String> = {
        let notices = notices.lock().unwrap_or_else(PoisonError::into_inner);
        waiting
            .into_iter()
            .filter(|message| {
                let notice = Notice::Trouble {
                    message: message.clone(),
                };
                notices.send(notice).is_none()
            })
            .collect()
    };
    if !unsent.is_empty()
        && let Ok(mut documents) = state.lock()
    {
        documents.troubles.splice(0..0, unsent);
    }
}

/// A close request the webview was told about and hasn't answered: its
/// number, the channel it went through, and, for an update's, what the
/// answer does (update.rs).
#[derive(Debug)]
struct Pending {
    request: u64,
    listener: u64,
    update: Option<UpdateClose>,
}

/// Why an update's close request wasn't made (`Closing::request_update`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NotAsked {
    /// The webview hasn't answered the last close request yet.
    Closing,
    /// There is no page to tell, or the channel failed.
    NoPage,
}

/// Requests to close the window or quit, and the one the webview is to
/// answer.
#[derive(Default)]
pub(crate) struct Closing {
    pending: Option<Pending>,
    /// How many have been sent to the webview.
    requests: u64,
}

/// What to do about a request to close the window or quit.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Decision {
    /// The webview has been told (`Notice::Close`) and answers. The window
    /// stays open for now.
    Webview,
    /// Ask here (`ask_here`): Close Without Saving, or Cancel. The window
    /// stays open for now.
    Here,
    /// Close the window now (`close_now`): there is no page to ask, and no
    /// document is open.
    Close,
}

impl Closing {
    /// A request to close the window or quit. The webview is told, and
    /// decides by its documents themselves, unless it hasn't answered the
    /// last request yet: then Rust asks. If it can't be told, Rust decides
    /// alone: it asks if `maybe_unsaved`, which is whether a document is
    /// open or Rust holds text for none (`Documents::is_empty`), or Rust
    /// can't look, and otherwise closes.
    pub(crate) fn request(&mut self, notices: &Notices, maybe_unsaved: bool) -> Decision {
        // Still waiting for the page that was told: it is stuck, or still
        // asking. A page loaded since can't answer for it, so that one is
        // told afresh.
        if self.waiting(notices) {
            return Decision::Here;
        }
        let request = self.requests + 1;
        // No page to tell: its channel hasn't come yet (the page is still
        // starting), or never will, or fails. Rust's flags can't say that
        // an open document has nothing unsaved, as one can be an edit
        // behind, so only with none open does it close.
        let notice = Notice::Close {
            request,
            update: false,
        };
        let Some(listener) = notices.send(notice) else {
            return if maybe_unsaved {
                Decision::Here
            } else {
                Decision::Close
            };
        };
        self.requests = request;
        self.pending = Some(Pending {
            request,
            listener,
            update: None,
        });
        Decision::Webview
    }

    /// Whether the page `notices` go to was told of a request it hasn't
    /// answered yet. A page loaded since can't answer for one an earlier
    /// page was told of.
    fn waiting(&self, notices: &Notices) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|pending| notices.listener() == Some(pending.listener))
    }

    /// A request to close the window for an update (update.rs): the
    /// webview is told, as for any request, with the request marked as an
    /// update's, and answers as for any. Its answer is carried out by
    /// `update` (`answer`). Returns the request's number. An update never
    /// has Rust ask itself: it isn't asked, and nothing is sent, while the
    /// webview hasn't answered the last request, or if there is no page to
    /// tell. Then `update` is dropped, unanswered.
    pub(crate) fn request_update(
        &mut self,
        notices: &Notices,
        update: UpdateClose,
    ) -> Result<u64, NotAsked> {
        if self.waiting(notices) {
            return Err(NotAsked::Closing);
        }
        let request = self.requests + 1;
        let notice = Notice::Close {
            request,
            update: true,
        };
        let listener = notices.send(notice).ok_or(NotAsked::NoPage)?;
        self.requests = request;
        self.pending = Some(Pending {
            request,
            listener,
            update: Some(update),
        });
        Ok(request)
    }

    /// What the answer to update close request `request` is to do, taken
    /// for that answer, if it is the request the webview was last told
    /// about and is an update's.
    pub(crate) fn take_update(&mut self, request: u64) -> Option<UpdateClose> {
        self.pending
            .as_mut()
            .filter(|pending| pending.request == request)
            .and_then(|pending| pending.update.take())
    }

    /// Give up update close request `request`, unanswered (update.rs: it
    /// waited too long): an answer to it changes nothing from now on.
    /// Returns whether it was still waiting; if not, its answer has been
    /// taken.
    pub(crate) fn drop_update(&mut self, request: u64) -> bool {
        let waiting = self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.request == request && pending.update.is_some());
        if waiting {
            self.pending = None;
        }
        waiting
    }

    /// The webview's answer to close request `request`: `close` if the
    /// window may close now. Returns whether to close it. Only an answer to
    /// the request the webview was last told about counts, and only once.
    pub(crate) fn answer(&mut self, request: u64, close: bool) -> bool {
        if self.pending.as_ref().map(|pending| pending.request) != Some(request) {
            return false;
        }
        self.pending = None;
        close
    }
}

/// What the user chose when asked about unsaved changes (`ask_to_save`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Save,
    Discard,
    Cancel,
}

/// The question's answer, from the button pressed. Closing the dialog
/// without one is Cancel, and so is anything unexpected.
fn choice(result: &MessageDialogResult) -> Choice {
    match result {
        MessageDialogResult::Custom(label) if label == SAVE => Choice::Save,
        MessageDialogResult::Custom(label) if label == DONT_SAVE => Choice::Discard,
        // What the plugin calls these buttons when it doesn't give their
        // labels.
        MessageDialogResult::Yes => Choice::Save,
        MessageDialogResult::No => Choice::Discard,
        _ => Choice::Cancel,
    }
}

/// Whether the answer to Rust's own question (`ask_here`) closes the
/// window: only its Close Without Saving button does.
fn closes_anyway(result: &MessageDialogResult) -> bool {
    match result {
        MessageDialogResult::Custom(label) => label == CLOSE_ANYWAY,
        MessageDialogResult::Ok => true,
        _ => false,
    }
}

/// The question about unsaved changes in the document called `name`: its
/// title, then its message.
fn question(name: &str) -> (String, String) {
    (
        format!("Do you want to save the changes you made to {name}?"),
        "Your changes will be lost if you don't save them.".into(),
    )
}

/// Rust's own question (`ask_here`): its title, then its message.
/// `modified` names the documents whose flags say they have unsaved
/// changes (`Documents::modified`), or is empty if Rust can't tell: the
/// flags all say there are none, which can be an edit behind, or a save
/// holds them.
fn question_here(modified: &[String]) -> (String, String) {
    match modified {
        [] => (
            "Close AnotherMD without saving?".into(),
            "AnotherMD can't tell whether its documents have unsaved changes. If you close it now, any unsaved changes will be lost.".into(),
        ),
        [name] => (
            format!("Close {name} without saving?"),
            format!("{name} has unsaved changes. If you close AnotherMD now, they will be lost."),
        ),
        names => (
            format!("Close {} documents without saving?", names.len()),
            format!(
                "{} have unsaved changes. If you close AnotherMD now, they will be lost.",
                names.join(", ")
            ),
        ),
    }
}

/// Ask whether to save document `open_id`'s unsaved changes before they
/// are dropped: a native dialog, naming that document, with Save, Don't
/// Save and Cancel. Returns `"save"`, `"discard"` or `"cancel"`; closing the
/// dialog without a button is Cancel. Refuses, asking nothing, if the
/// document has been closed.
///
/// `number` is the number its tab's name shows while it is untitled
/// (`Untitled 2`), or none: the close that asks gives it, so the question
/// names the tab as the tab bar does even before Rust has heard of the
/// tab's number (`Documents::asked_name`). Display only: a document with a
/// file is named by its file.
///
/// Async so it runs off the main thread, which the dialog needs free, as
/// `open_file` does.
#[tauri::command]
pub async fn ask_to_save(
    window: WebviewWindow,
    open_id: u64,
    number: Option<u32>,
    state: State<'_, Mutex<Documents>>,
) -> Result<Choice, String> {
    // Not held while the dialog is up: image requests wait for it.
    let name = document::lock(&state)?.asked_name(open_id, number)?;
    let (title, message) = question(&name);
    let result = window
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            SAVE.into(),
            DONT_SAVE.into(),
            CANCEL.into(),
        ))
        .parent(&window)
        .blocking_show_with_result();
    Ok(choice(&result))
}

/// Rust's notices to the webview (`Notice`) go through `channel` from now
/// on, in place of any channel given before, whose page has gone. The
/// webview gives one as it starts. A file passed to the app that the
/// webview hasn't been told about is told about at once (passed.rs), and
/// so is any trouble writing Rust's records that it hasn't been told of
/// (`tell_troubles`).
///
/// A page that has gone (page.rs) changes nothing: the page there now keeps
/// the channel it gave. That is a page older than the live one, or than
/// the page whose channel Rust has, which may not have taken the documents
/// over yet (`Notices::listen_from`). Checked under the documents' lock,
/// held while the channel is taken, so that no page takes the documents
/// over in between.
#[tauri::command]
pub async fn notices(
    page: Page,
    channel: Channel<Notice>,
    state: State<'_, Mutex<Notices>>,
    passed: State<'_, Mutex<Passed>>,
    documents: State<'_, Mutex<Documents>>,
) -> Result<(), String> {
    give_channel(&documents, &passed, &state, page, channel)?;
    tell_troubles(&documents, &state);
    Ok(())
}

/// `notices`, but for its troubles: page `page` gives `channel`, under the
/// documents' lock, and is told about every file passed to the app that is
/// still waiting (`Passed::listening`).
pub(crate) fn give_channel(
    documents: &Mutex<Documents>,
    passed: &Mutex<Passed>,
    notices: &Mutex<Notices>,
    page: Page,
    channel: Channel<Notice>,
) -> Result<(), String> {
    // The documents, then Passed, then Notices: everything that takes
    // more than one does.
    let mut open = document::lock(documents)?;
    open.for_page(page)?;
    let mut passed = passed.lock().unwrap_or_else(PoisonError::into_inner);
    let mut notices = notices.lock().unwrap_or_else(PoisonError::into_inner);
    if !notices.listen_from(page.0.unwrap_or_default(), channel) {
        return Err(GONE.into());
    }
    passed.listening(&notices);
    Ok(())
}

/// The webview's answer to close request `request` (`Notice::Close`):
/// `close` if the window may close now, nothing being unsaved, or the user
/// having saved or chosen not to; otherwise it stays open. An answer to any
/// other request than the last one the webview was told about changes
/// nothing. Returns whether the window is closing, so the webview keeps its
/// document read-only until it has gone (src/document.ts), though the
/// reply may never get there.
///
/// A page that has gone (page.rs) answers nothing: the page there now is
/// told of the request again, or Rust asks itself. An answer that the
/// window may close, which would lose what that page hasn't asked about
/// (`Documents::unsettled`), has Rust ask itself instead, naming it, and
/// the window stays open until the user says (`answer`).
#[tauri::command]
pub async fn answer_close(
    app: AppHandle,
    page: Page,
    request: u64,
    close: bool,
    state: State<'_, Mutex<Closing>>,
    documents: State<'_, Mutex<Documents>>,
    notices: State<'_, Mutex<Notices>>,
) -> Result<bool, String> {
    let answered = answer(&documents, &state, page, request, close, |_| destroy(&app))?;
    // Text written meanwhile, or that still can't be, for the status line.
    tell_troubles(&documents, &notices);
    Ok(match answered {
        Answered::Stays => false,
        Answered::Closed(gone) => gone,
        Answered::Ask(unsettled) => {
            ask_here(&app, &unsettled);
            false
        }
        Answered::Updating(started) => started,
    })
}

/// What came of an answer to a close request (`answer`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Answered<T> {
    /// The window stays open: the answer says so, or it answers no request
    /// the webview was last told about.
    Stays,
    /// The window was closed, as the caller's `destroy` gave.
    Closed(T),
    /// The answer says the window may close, but that would lose what the
    /// page that answered hasn't asked about (`Documents::unsettled`), by
    /// name: Rust asks itself instead (`ask_here`).
    Ask(Vec<String>),
    /// The answer to an update's request says close, and nothing would be
    /// lost: the update's installer was started (`UpdateClose::start`),
    /// which on Windows ends the app, or couldn't be (false), and the
    /// window stays open.
    Updating(bool),
}

/// The answer `close` of page `page` to close request `request`, decided
/// and carried out under the documents' lock, held from the check that
/// `page` hasn't gone until the window has gone (`destroy`, the caller's,
/// which sees the documents as they are then): no page takes the documents
/// over, nor opens one, meanwhile (page.rs), so an answer from a page that
/// has gone can never close the window on the page loaded since, or on its
/// text. Only an answer to the request the webview was last told about
/// counts (`Closing::answer`). Then text Rust holds for no document is
/// written if it can be now (`Documents::write_strays`), and, if closing
/// would still lose anything the page hasn't asked about (`unsettled`),
/// the window stays open, and Rust asks itself.
///
/// The answer to an update's request (update.rs) goes the same way, to
/// the same checks, but is the update's to carry out (`UpdateClose`): the
/// installer starts in place of `destroy`, and an answer that would lose
/// what the page hasn't asked about drops the update, never asking.
pub(crate) fn answer<T>(
    documents: &Mutex<Documents>,
    closing: &Mutex<Closing>,
    page: Page,
    request: u64,
    close: bool,
    destroy: impl FnOnce(&Documents) -> T,
) -> Result<Answered<T>, String> {
    let mut open = document::lock(documents)?;
    open.for_page(page)?;
    // The documents, then Closing: nothing takes them the other way round.
    let (close, update) = {
        let mut closing = closing.lock().unwrap_or_else(PoisonError::into_inner);
        let update = closing.take_update(request);
        (closing.answer(request, close), update)
    };
    if !close {
        if let Some(update) = update {
            update.cancelled();
        }
        return Ok(Answered::Stays);
    }
    open.write_strays();
    let unsettled = open.unsettled(page);
    if let Some(update) = update {
        if !unsettled.is_empty() {
            update.unsettled(&unsettled);
            return Ok(Answered::Stays);
        }
        // With the lock held, as for `destroy`: no page takes over, and
        // nothing is opened or kept, meanwhile.
        return Ok(Answered::Updating(update.start()));
    }
    if !unsettled.is_empty() {
        return Ok(Answered::Ask(unsettled));
    }
    // With the lock held, as `close_now` holds it.
    Ok(Answered::Closed(destroy(&open)))
}

/// Window events: a request to close the window is stopped, and asked
/// about (`request_close`).
pub(crate) fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        request_close(window.app_handle());
    }
}

/// The app's events: a request to quit (`AppHandle::exit`) is stopped, and
/// asked about (`request_close`). The exit that follows the window closing
/// (no exit code) is never stopped: its close has already been decided,
/// and with no window, nothing could ask.
pub(crate) fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: RunEvent) {
    if let RunEvent::ExitRequested {
        code: Some(_), api, ..
    } = &event
    {
        api.prevent_exit();
        request_close(app);
    }
}

/// Ask about a request to close the window or quit, which has been
/// stopped (`Closing::request`): tell the webview, put up Rust's own
/// question, or, with no page to tell and no document open, close. The
/// window closes on the answer (`close_now`). Runs on the main thread, so
/// it never waits for the documents' state: a save may hold it, and then
/// Rust counts them as maybe modified.
fn request_close<R: Runtime>(app: &AppHandle<R>) {
    let seen = peek(&app.state::<Mutex<Documents>>())
        .map(|documents| (documents.is_empty(), documents.modified()));
    let maybe_unsaved = seen.as_ref().is_none_or(|(empty, _)| !empty);
    let modified = seen.map(|(_, modified)| modified);
    let decision = {
        // Closing first, then Notices: everything that takes both does.
        let closing = app.state::<Mutex<Closing>>();
        let mut closing = closing.lock().unwrap_or_else(PoisonError::into_inner);
        let notices = app.state::<Mutex<Notices>>();
        let notices = notices.lock().unwrap_or_else(PoisonError::into_inner);
        closing.request(&notices, maybe_unsaved)
    };
    match decision {
        Decision::Webview => {}
        Decision::Here => ask_here(app, &modified.unwrap_or_default()),
        Decision::Close => {
            // Off the main thread, which `close_now` mustn't wait on.
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || close_now(&app));
        }
    }
}

/// The documents' state, if nothing holds it.
fn peek(state: &Mutex<Documents>) -> Option<MutexGuard<'_, Documents>> {
    match state.try_lock() {
        Ok(open) => Some(open),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Rust's own question, for a close the webview hasn't answered or can't
/// be told about, or whose answer would lose what the page didn't ask about
/// (`answer`): Close Without Saving, or Cancel, naming the `modified`
/// documents (`question_here`). Escape, or closing the dialog, is Cancel.
/// Doesn't wait for the answer: it may be on the main thread, and the
/// dialog plugin shows it there whichever thread asks. The webview is told
/// as it shows, and as it is answered (`Notices::asking`), since nothing
/// else tells it: it may be done with every request it was told about.
/// An answer that closes the window tells it nothing, as the page goes too.
fn ask_here<R: Runtime>(app: &AppHandle<R>, modified: &[String]) {
    let (title, message) = question_here(modified);
    let mut dialog = app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        // The plugin gives Cancel's label for a dialog closed without a
        // button, so Close Without Saving can't be in that place.
        .buttons(MessageDialogButtons::OkCancelCustom(
            CLOSE_ANYWAY.into(),
            CANCEL.into(),
        ));
    if let Some(window) = app.get_webview_window(WINDOW) {
        dialog = dialog.parent(&window);
    }
    asking(app, true);
    let app = app.clone();
    dialog.show_with_result(move |result| {
        if closes_anyway(&result) && close_now(&app) {
            return;
        }
        asking(&app, false);
    });
}

/// Tell the webview that one of Rust's own questions shows (`up`), or has
/// been answered (`Notices::asking`). Takes only the notices' lock.
fn asking<R: Runtime>(app: &AppHandle<R>, up: bool) {
    let notices = app.state::<Mutex<Notices>>();
    notices
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .asking(up);
}

/// Close the window, which ends the app. A save that is writing finishes
/// first, so the app doesn't end part-way through it, unless it takes
/// longer than `WRITE_WAIT` (then its recovery copy is left, recovery.rs).
/// Not on the main thread, which a save's title change may need. Returns
/// whether the window has gone. From then on, no file passed to the app is
/// taken for it: each waits for a new app, as the app exits (passed.rs, "A
/// second launch while the app closes").
fn close_now<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<Mutex<Documents>>();
    // Held while the window goes, so no save starts meanwhile, and no file
    // passed is taken (`open_waiting`, passed.rs).
    let _writing = wait_for(&state, WRITE_WAIT);
    destroy(app)
}

/// Close the window, which ends the app, for `close_now` or `answer`, which
/// hold the documents' lock meanwhile. Returns whether the window has gone.
fn destroy<R: Runtime>(app: &AppHandle<R>) -> bool {
    // Without asking again: `destroy`, not `close`.
    let gone = app
        .get_webview_window(WINDOW)
        .is_none_or(|window| window.destroy().is_ok());
    if gone {
        // The documents, then Passed: as `open_waiting` takes them.
        let passed = app.state::<Mutex<Passed>>();
        passed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .close();
    }
    gone
}

/// `state`'s lock, once nothing else holds it, or `None` after `limit`.
fn wait_for<T>(state: &Mutex<T>, limit: Duration) -> Option<MutexGuard<'_, T>> {
    let start = Instant::now();
    loop {
        match state.try_lock() {
            Ok(guard) => return Some(guard),
            Err(TryLockError::Poisoned(poisoned)) => return Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) if start.elapsed() < limit => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(TryLockError::WouldBlock) => return None,
        }
    }
}

// Quitting on macOS.
//
// The Dock's Quit, the app menu's Quit (Cmd+Q, in Tauri's default menu),
// and logging out, restarting or shutting down all send the app
// `terminate:`. AppKit then asks the app delegate's
// `applicationShouldTerminate:`, if it has one, whether to end the app.
// tao's delegate has none (tao 0.37.2, platform_impl/macos/app_delegate.rs;
// its dev branch neither), so the app ends at once through
// `applicationWillTerminate:`, which Tauri reports as `RunEvent::Exit`,
// after which nothing can stop it.
//
// So `answer_quit` gives the delegate's class that method. It treats a quit
// as a request to close the window (`request_close`): the quit is
// cancelled, the webview is told, or Rust asks, and the window closes on
// that answer, which ends the app the way closing it always does: tao
// stops its run loop (`stop:`) and the process exits, with no second
// `terminate:`. A logout or shutdown is cancelled this way too, as macOS
// does for any app with a document to ask about; the user starts it again.
//
// The method is added at run time to tao's own class (objc2's
// `class_addMethod`), not to a subclass, so tao's delegate object, which
// NSApp already has, answers it. That relies on AppKit looking for the
// method when `terminate:` is sent, as its documentation describes
// (`terminate:` "calls the delegate's applicationShouldTerminate:"), not
// only when the delegate was set. It compiles and passes clippy for macOS,
// but hasn't yet run on a Mac.
//
// Reuse check: Tauri 2.12 and tao have no hook for this (`ExitRequested`
// comes only from `AppHandle::exit` and the last window closing), and no
// official plugin adds one. MarkText's desktop app gets it from Electron,
// whose NSApplication subclass handles `terminate:` the same way
// (shell/browser/mac/electron_application.mm): it doesn't end the app, but
// closes the windows, each of which may refuse, and the app ends once they
// have gone. Nothing there is code to reuse in Rust.

/// The app delegate's `applicationShouldTerminate:`: on macOS, a request to
/// quit asks first (see "Quitting on macOS"). Called on the main thread,
/// once the app has launched (Tauri's `setup`).
#[cfg(target_os = "macos")]
pub(crate) fn answer_quit<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    if let Err(why) = macos::answer_quit(Box::new(move || request_close(&app))) {
        eprintln!("AnotherMD: quitting won't ask about unsaved changes: {why}");
    }
}

/// The Objective-C side of "Quitting on macOS": only objc2, so it compiles
/// for macOS alone (`cargo check --target aarch64-apple-darwin`).
#[cfg(target_os = "macos")]
mod macos {
    use std::sync::OnceLock;

    use objc2::ffi::{NSUInteger, class_addMethod};
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};

    /// Ask about a quit, which the app has cancelled.
    type AskToQuit = Box<dyn Fn() + Send + Sync>;

    static ASK_TO_QUIT: OnceLock<AskToQuit> = OnceLock::new();

    // NSApplicationTerminateReply (AppKit, NSApplication.h).
    const TERMINATE_CANCEL: NSUInteger = 0;
    const TERMINATE_NOW: NSUInteger = 1;

    /// `- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender`
    extern "C-unwind" fn should_terminate(
        _delegate: &AnyObject,
        _cmd: Sel,
        _sender: *mut AnyObject,
    ) -> NSUInteger {
        match ASK_TO_QUIT.get() {
            Some(ask) => {
                ask();
                TERMINATE_CANCEL
            }
            None => TERMINATE_NOW,
        }
    }

    /// Give NSApp's delegate an `applicationShouldTerminate:` that cancels
    /// the quit and has `ask` ask about it. Once, on the main thread.
    pub(super) fn answer_quit(ask: AskToQuit) -> Result<(), &'static str> {
        if ASK_TO_QUIT.set(ask).is_err() {
            return Err("asked to answer twice");
        }
        // SAFETY: on the main thread, which AppKit needs, once tao has made
        // NSApp and its delegate, which last as long as the app runs. The
        // method has the signature its types string gives, and the selector
        // AppKit sends: an NSUInteger (`Q` on 64-bit macOS) from `self`,
        // `_cmd` and the sender.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![app, delegate];
            let Some(delegate) = delegate.as_ref() else {
                return Err("NSApp has no delegate");
            };
            let class = std::ptr::from_ref::<AnyClass>(delegate.class()).cast_mut();
            let imp = std::mem::transmute::<
                extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> NSUInteger,
                Imp,
            >(should_terminate);
            let added = class_addMethod(
                class,
                sel!(applicationShouldTerminate:),
                imp,
                c"Q@:@".as_ptr(),
            );
            if !added.as_bool() {
                return Err("the app delegate has an applicationShouldTerminate: already");
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use tauri::ipc::InvokeResponseBody;

    use super::*;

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

    fn listening(sent: &Arc<Mutex<Vec<String>>>) -> Notices {
        let mut notices = Notices::default();
        notices.listen(channel(sent, true));
        notices
    }

    fn sent(sent: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
        sent.lock().unwrap().clone()
    }

    /// Troubles writing Rust's records go to the webview as `trouble`
    /// notices, each once, in order. With no page to tell, or a channel
    /// that fails, they wait, and go to the next channel that works.
    #[test]
    fn troubles_are_told_once_and_wait_for_a_page_to_tell() {
        let state = Mutex::new(Documents::default());
        let trouble = |message: &str| state.lock().unwrap().troubles.push(message.to_owned());
        let waiting = || state.lock().unwrap().troubles.clone();
        let log = Arc::default();
        let notices = Mutex::new(Notices::default());
        // Nothing to tell: nothing sent.
        tell_troubles(&state, &notices);
        trouble("first");
        // No channel yet; then one that fails.
        tell_troubles(&state, &notices);
        assert_eq!(waiting(), ["first"]);
        notices.lock().unwrap().listen(channel(&log, false));
        trouble("second");
        tell_troubles(&state, &notices);
        assert_eq!(waiting(), ["first", "second"]);
        assert!(sent(&log).is_empty());
        // A page that listens is told of both, in order, and once.
        notices.lock().unwrap().listen(channel(&log, true));
        tell_troubles(&state, &notices);
        assert_eq!(
            sent(&log),
            [
                r#"{"kind":"trouble","message":"first"}"#,
                r#"{"kind":"trouble","message":"second"}"#,
            ]
        );
        assert!(waiting().is_empty());
        tell_troubles(&state, &notices);
        assert_eq!(sent(&log).len(), 2);
    }

    /// Rust's own questions (`ask_here`) are told to the webview as each
    /// shows and as each is answered: whether any is still up. A page that
    /// gives its channel while one is up is told at once, one that gives it
    /// with none up hears nothing of them, and a question asked with no
    /// page to tell counts all the same.
    #[test]
    fn the_webview_is_told_while_one_of_rusts_own_questions_is_up() {
        let up = r#"{"kind":"question","up":true}"#;
        let down = r#"{"kind":"question","up":false}"#;
        let log = Arc::default();
        let mut notices = listening(&log);
        notices.asking(true);
        // A second one while the first is up, then the first answered.
        notices.asking(true);
        notices.asking(false);
        assert_eq!(sent(&log), [up, up, up]);

        // A page loaded since: told at once, then of the last answer.
        let reloaded = Arc::default();
        notices.listen(channel(&reloaded, true));
        notices.asking(false);
        assert_eq!(sent(&reloaded), [up, down]);
        let later = Arc::default();
        notices.listen(channel(&later, true));
        assert!(sent(&later).is_empty());

        // Asked before the page gave its channel: told when it does.
        let mut starting = Notices::default();
        starting.asking(true);
        let first = Arc::default();
        starting.listen(channel(&first, true));
        assert_eq!(sent(&first), [up]);
        // A channel that fails is told nothing, and the count goes on.
        starting.listen(channel(&log, false));
        starting.asking(false);
        let next = Arc::default();
        starting.listen(channel(&next, true));
        assert!(sent(&next).is_empty());
        assert_eq!(sent(&log).len(), 3);
    }

    #[test]
    fn with_no_page_to_tell_rust_asks_unless_no_document_is_open() {
        // The page hasn't given its channel yet (it is still starting), or
        // never will: Rust asks, Close Without Saving or Cancel, if a
        // document is open, or Rust can't look; with none open, the window
        // closes at once. Nothing waits for an answer from the page.
        let mut closing = Closing::default();
        let notices = Notices::default();
        assert_eq!(closing.request(&notices, true), Decision::Here);
        assert_eq!(closing.request(&notices, true), Decision::Here);
        assert_eq!(closing.request(&notices, false), Decision::Close);
        assert!(!closing.answer(1, true));

        // Its channel fails (the page has gone): the same.
        let log = Arc::default();
        let mut notices = Notices::default();
        notices.listen(channel(&log, false));
        assert_eq!(closing.request(&notices, true), Decision::Here);
        assert_eq!(closing.request(&notices, false), Decision::Close);
        assert!(!closing.answer(1, true));
        assert!(sent(&log).is_empty());
    }

    /// Several documents, some modified, as Rust's flags have them.
    fn documents(modified: &[bool]) -> Documents {
        let mut documents = Documents::default();
        let ids: Vec<u64> = modified
            .iter()
            .enumerate()
            .map(|(n, modified)| {
                let id = documents.add_file(PathBuf::from(format!("/docs/{n}.md")), "");
                documents.set_modified(id, *modified).unwrap();
                id
            })
            .collect();
        documents
            .set_tabs(ids.clone(), ids.first().copied(), &[])
            .unwrap();
        documents
    }

    #[test]
    fn the_close_and_quit_decision_with_several_documents() {
        // As `request_close` takes it: whether any document is open.
        let decide = |page: bool, modified: &[bool]| {
            let log = Arc::default();
            let notices = if page {
                listening(&log)
            } else {
                Notices::default()
            };
            let documents = documents(modified);
            (
                Closing::default().request(&notices, !documents.is_empty()),
                documents.modified(),
            )
        };
        // No page: closes at once only with no document open. Otherwise
        // it asks, even with every flag clear, as a flag can be an edit
        // behind, naming the modified ones, in tab order.
        assert_eq!(decide(false, &[]), (Decision::Close, vec![]));
        assert_eq!(decide(false, &[false]), (Decision::Here, vec![]));
        assert_eq!(
            decide(false, &[false, false, false]),
            (Decision::Here, vec![])
        );
        assert_eq!(
            decide(false, &[false, true, false]),
            (Decision::Here, vec!["1.md".into()])
        );
        assert_eq!(
            decide(false, &[true, false, true]),
            (Decision::Here, vec!["0.md".into(), "2.md".into()])
        );
        // A page: it is told, whatever the flags say.
        for modified in [&[][..], &[false, false], &[true, false], &[true, true]] {
            assert_eq!(decide(true, modified).0, Decision::Webview);
        }
        // Rust's question names them.
        let (title, message) = question_here(&decide(false, &[true, false, true]).1);
        assert_eq!(title, "Close 2 documents without saving?");
        assert!(
            message.starts_with("0.md, 2.md have unsaved changes."),
            "{message}"
        );
        let (title, message) = question_here(&decide(false, &[false, true]).1);
        assert_eq!(title, "Close 1.md without saving?");
        assert!(
            message.starts_with("1.md has unsaved changes."),
            "{message}"
        );
        // With every flag clear, it says it can't tell.
        let (title, message) = question_here(&decide(false, &[false, false]).1);
        assert_eq!(title, "Close AnotherMD without saving?");
        assert!(message.starts_with("AnotherMD can't tell"), "{message}");

        // Once the last document has closed, there is nothing to lose.
        let mut open = documents(&[true, false]);
        for id in [1, 2] {
            assert_eq!(
                Closing::default().request(&Notices::default(), !open.is_empty()),
                Decision::Here
            );
            open.close(id, true).unwrap();
        }
        assert_eq!(
            Closing::default().request(&Notices::default(), !open.is_empty()),
            Decision::Close
        );
    }

    #[test]
    fn a_channel_that_comes_after_rust_has_asked_is_told_the_next_request() {
        // Rust asked while the page was starting, and was cancelled.
        let mut closing = Closing::default();
        let mut notices = Notices::default();
        assert_eq!(closing.request(&notices, true), Decision::Here);

        // Then the page gives its channel: the next request is its, as the
        // first it is told of.
        let log = Arc::default();
        notices.listen(channel(&log, true));
        assert_eq!(closing.request(&notices, true), Decision::Webview);
        assert_eq!(sent(&log), [r#"{"kind":"close","request":1}"#]);
        assert!(closing.answer(1, true));
    }

    #[test]
    fn the_webview_decides_whatever_the_flag_says() {
        // The flag hears of an edit one IPC call after it: the first edit
        // after an open or a save may not have reached it yet. So the flag
        // isn't asked: the webview, which has the edit, is told, and the
        // window stays open until it answers.
        let log = Arc::default();
        let notices = listening(&log);
        let mut closing = Closing::default();
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(sent(&log), [r#"{"kind":"close","request":1}"#]);
        // Asked about it, the user cancelled: the window stays.
        assert!(!closing.answer(1, false));
        // Nothing was unsaved after all: the webview says close.
        assert_eq!(closing.request(&notices, true), Decision::Webview);
        assert!(closing.answer(2, true));
        // And a second request before it answers gets Rust's question,
        // even with every flag clear: the page may have an edit.
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(closing.request(&notices, false), Decision::Here);
        assert_eq!(sent(&log).len(), 3);
    }

    #[test]
    fn unsaved_changes_keep_the_window_open_until_the_webview_says_to_close() {
        let log = Arc::default();
        let notices = listening(&log);
        let mut closing = Closing::default();
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(sent(&log), [r#"{"kind":"close","request":1}"#]);

        // Saved, or told not to save: close.
        assert!(closing.answer(1, true));
        // An answer counts once.
        assert!(!closing.answer(1, true));

        // Cancelled, or the save didn't happen: stay open, and the next
        // request asks the webview again.
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert!(!closing.answer(2, false));
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(sent(&log).len(), 3);
        assert!(sent(&log)[2].contains(r#""request":3"#));
    }

    #[test]
    fn rusts_question_doesnt_wait_for_a_save_to_name_the_documents() {
        // It is put up on the main thread, which a save may need: then it
        // can't look at the flags (`request_close` counts that as
        // unsaved).
        let state = Mutex::new(documents(&[false, true]));
        let saving = state.lock().unwrap();
        assert!(peek(&state).is_none());
        drop(saving);
        assert!(peek(&state).is_some_and(|open| open.modified() == ["1.md"]));
    }

    #[test]
    fn only_the_request_waiting_is_answered() {
        let log = Arc::default();
        let notices = listening(&log);
        let mut closing = Closing::default();
        // Nothing asked yet.
        assert!(!closing.answer(1, true));
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        // Another number: an answer to a request already answered, or made
        // up.
        assert!(!closing.answer(2, true));
        assert!(!closing.answer(0, true));
        assert!(closing.answer(1, true));
    }

    #[test]
    fn a_second_request_while_the_first_is_unanswered_asks_here() {
        let log = Arc::default();
        let notices = listening(&log);
        let mut closing = Closing::default();
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        // The webview is stuck, or still asking: Rust asks, each time, and
        // tells the webview nothing more.
        assert_eq!(closing.request(&notices, false), Decision::Here);
        assert_eq!(closing.request(&notices, false), Decision::Here);
        assert_eq!(sent(&log).len(), 1);
        // Cancelled there: the webview's answer, when it comes, still counts.
        assert!(closing.answer(1, true));
        // And the next request is the webview's again.
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(sent(&log).len(), 2);
    }

    #[test]
    fn a_page_loaded_again_is_asked_afresh() {
        let first = Arc::default();
        let mut notices = listening(&first);
        let mut closing = Closing::default();
        assert_eq!(closing.request(&notices, false), Decision::Webview);

        // The page is loaded again before answering, and gives a new
        // channel: the next request goes to it, as a new one.
        let second = Arc::default();
        notices.listen(channel(&second, true));
        assert_eq!(closing.request(&notices, false), Decision::Webview);
        assert_eq!(sent(&first).len(), 1);
        assert_eq!(sent(&second), [r#"{"kind":"close","request":2}"#]);
        // The old page's answer no longer counts.
        assert!(!closing.answer(1, true));
        assert!(closing.answer(2, true));
    }

    #[test]
    fn the_question_names_the_document_and_its_answers_are_its_buttons() {
        let (title, message) = question("notes.md");
        assert_eq!(
            title,
            "Do you want to save the changes you made to notes.md?"
        );
        assert!(message.contains("lost"));
        assert!(question("Untitled").0.contains("Untitled"));
        assert!(question_here(&["notes.md".into()]).0.contains("notes.md"));
        // Rust can't tell: it names none, and says it can't tell.
        let (title, message) = question_here(&[]);
        assert_eq!(title, "Close AnotherMD without saving?");
        assert!(message.contains("can't tell"), "{message}");

        let custom = |label: &str| MessageDialogResult::Custom(label.into());
        assert_eq!(choice(&custom(SAVE)), Choice::Save);
        assert_eq!(choice(&custom(DONT_SAVE)), Choice::Discard);
        assert_eq!(choice(&custom(CANCEL)), Choice::Cancel);
        // Closed without a button, or anything unexpected: Cancel.
        assert_eq!(choice(&MessageDialogResult::Cancel), Choice::Cancel);
        assert_eq!(choice(&MessageDialogResult::Ok), Choice::Cancel);
        assert_eq!(choice(&custom("Close")), Choice::Cancel);

        assert!(closes_anyway(&custom(CLOSE_ANYWAY)));
        assert!(!closes_anyway(&custom(CANCEL)));
        assert!(!closes_anyway(&MessageDialogResult::Cancel));
        assert!(!closes_anyway(&custom(SAVE)));
    }

    #[test]
    fn the_webview_gets_its_answers_as_words() {
        // Serialised as Tauri replies to the webview.
        let log: Arc<Mutex<Vec<String>>> = Arc::default();
        let words = {
            let log = Arc::clone(&log);
            Channel::<Choice>::new(move |body| {
                if let InvokeResponseBody::Json(json) = body {
                    log.lock().unwrap().push(json);
                }
                Ok(())
            })
        };
        for choice in [Choice::Save, Choice::Discard, Choice::Cancel] {
            words.send(choice).unwrap();
        }
        assert_eq!(sent(&log), [r#""save""#, r#""discard""#, r#""cancel""#]);
    }

    #[test]
    fn closing_waits_for_a_save_to_finish_but_not_for_ever() {
        let state = Arc::new(Mutex::new(Documents::default()));
        // A save that finishes: closing goes ahead once it has.
        let (held, done) = std::sync::mpsc::channel();
        let saving = {
            let state = Arc::clone(&state);
            std::thread::spawn(move || {
                let _writing = state.lock().unwrap();
                held.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(100));
            })
        };
        done.recv().unwrap();
        let start = Instant::now();
        assert!(wait_for(&state, Duration::from_secs(10)).is_some());
        assert!(start.elapsed() >= Duration::from_millis(50));
        saving.join().unwrap();

        // One that doesn't: closing goes ahead after the limit.
        let _stuck = state.lock().unwrap();
        let start = Instant::now();
        assert!(wait_for(&state, Duration::from_millis(100)).is_none());
        assert!(start.elapsed() >= Duration::from_millis(100));
    }
}
