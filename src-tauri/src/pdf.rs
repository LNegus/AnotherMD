// PDF export and Print…: printing the webview's own page, with the
// webview's own engine, so a PDF looks like the HTML export and the live
// preview.
//
// What is printed. The webview puts the export of a tab's text into
// its page, in a print view that alone shows in print
// (src/export/print.ts), and then calls one of the two commands here. Rust
// renders nothing and reads nothing for either: it prints the calling
// webview, or opens a print dialog on it.
//
// `export_pdf` makes a PDF of document `open_id`:
// - Windows: Rust asks where to save in its own native save dialog, the
//   HTML export's (`export::pick_export_path`, filtered to `.pdf`, suggesting the
//   document's name with `.pdf`), which asks before replacing a file. Then
//   WebView2 prints the webview to a PDF in memory, with no dialog
//   (`ICoreWebView2_16::PrintToPdfStream`), at the page's size and margins
//   in inches, upright, at scale 1, with backgrounds on and WebView2's own
//   header and footer off. Then the export's writer writes the bytes
//   (`export::write_export`): never over a file a tab has open, the
//   document's own included, and whole or not at all, through the app's
//   save path with its recovery copy. A print that fails, or gives
//   something that isn't a PDF, writes nothing.
// - macOS and Linux: the system print dialog on the webview (`open_dialog`),
//   where the user picks Save as PDF or Print to File, and the OS asks
//   before replacing a file. The app writes nothing. The page's own `@page`
//   rule gives the size and margins, which the dialog may change, so Rust
//   only checks `page` there.
//
// `print_export` is Print…: the system print dialog on the webview, on
// every platform. The app writes nothing: the dialog and the OS do.
// - macOS and Linux: Tauri's `WebviewWindow::print()`, which in wry 0.57.1
//   is WKWebView's `printOperationWithPrintInfo:`, run as a sheet on the
//   window, and WebKitGTK's `PrintOperation::run_dialog`.
// - Windows: WebView2's `ICoreWebView2_16::ShowPrintUI`, with
//   `COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM`: the system's own print
//   dialog, which lists the printers and Microsoft Print to PDF. (Tauri's
//   `print()` there runs `window.print()`, WebView2's browser-style print
//   preview.) See "The header and footer" below for why this one.
// Either dialog is opened and left: the command replies once it is asked
// for, before the user answers it and before anything is printed. So the
// webview keeps its print view until the next export replaces it.
//
// The header and footer (the date, the title, the address and the page
// numbers, which WebView2 can add in the page's margins).
// - `export_pdf` on Windows turns them off:
//   `ICoreWebView2PrintSettings::put_ShouldPrintHeaderAndFooter(FALSE)`,
//   which is also that setting's default.
// - Print… on Windows can't be told: `ShowPrintUI` takes no print
//   settings, that setting belongs to `Print`, `PrintToPdf` and
//   `PrintToPdfStream` only, and no WebView2 API, policy or browser
//   argument reaches either dialog (WebView2Feedback issue 5223, open;
//   Edge's `PrintHeaderFooter` policy doesn't apply to WebView2). What
//   the two dialogs do by themselves:
//   - the system dialog prints no header or footer, and has no control
//     for them (WebView2Feedback issue 4367, where Microsoft confirmed
//     it, on Runtime 125; Chromium turns them on only from its print
//     preview's own settings);
//   - the browser-style preview prints them until the user unticks
//     More settings > Headers and footers, which it then remembers.
//   So Print… opens the system dialog. And for either dialog, the print
//   view's own `@page` rule has an empty margin box at the top and the
//   bottom of each page (src/export/print.ts), which Chromium 131 and
//   later takes in place of its own header and footer at that edge
//   (e2e/printPdf.spec.ts shows it in Chromium). The margins are never
//   changed to hide them: they are the settings'.
//
// Threads. WebView2 is called on the main thread, as it requires, through
// Tauri's `with_webview`; its reply comes back there too, in a handler,
// and is sent over a channel to the command, which waits for it off the
// main thread (`spawn_blocking`), as the save dialog is waited for. The
// main thread never waits.
//
// Nothing else changes, as for an HTML export: no document, its file, its
// unsaved flag, its kept unsaved text or its images, nor the recent files,
// the session or the window's title.
//
// The webview names the document by the id Rust gave it, and
// `print_export` names nothing. No path comes from the webview, so a page
// can't name a file to write: the one written is picked in Rust's own
// dialog, and only its text, for display, goes back.
//
// Reuse check (2026-11-16):
// - Tauri 2.12.5: `WebviewWindow::print()` is the dialog on macOS and
//   Linux, and `with_webview` reaches WebView2 (`controller()`, then
//   `CoreWebView2`; `environment()` for the print settings). Tauri has no
//   print-to-PDF of its own.
// - WebView2, through `webview2-com` 0.39.1 and `windows` 0.62.2, the
//   versions wry 0.57.1 already builds (Cargo.lock), so nothing new is
//   compiled: `PrintToPdfStream` rather than `ICoreWebView2_7::PrintToPdf`,
//   which writes a file itself, at a path of ours, with no recovery copy
//   and no check against the open documents; the stream leaves the write
//   to the export's writer and needs no temporary file. `ShowPrintUI` for the
//   dialog. `webview2-com`'s own `PrintToPdfStreamCompletedHandler` is the
//   reply's handler.
// - WKWebView's `createPDF` and WebKitGTK's `PrintOperation::print` with a
//   file as its printer would export directly on macOS and Linux. Left
//   for later, with no Mac to test them on.
// - Rust PDF libraries (typst, printpdf, genpdf) lay a document out
//   themselves, so the PDF wouldn't look like the preview, and each is a
//   new dependency: typst a large one, printpdf and genpdf with the layout
//   left to write. Not used.
// - MarkText's packages/desktop (MIT, 10363a3) prints its export's HTML in
//   a hidden window with Electron's `webContents.printToPDF`
//   (src/main/menu/actions/file.ts): the same idea, the engine's own
//   print-to-PDF, through an API Tauri doesn't have. Nothing to lift.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, WebviewWindow};

use crate::document::Documents;

/// A paper size, as src/export/page.ts names it.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PageSize {
    A4,
    Letter,
}

/// How wide the margins are, the same on each side, as src/export/page.ts
/// names them.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PageMargins {
    Normal,
    Narrow,
}

/// The page a PDF is laid out for, as the webview sends it with each
/// export: the page type of src/export/page.ts, `{ size, margins }`.
/// Anything else is refused. Rust keeps no settings.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
// On macOS and Linux the page's own `@page` rule lays it out, and Rust
// only checks what it was sent.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub struct Page {
    size: PageSize,
    margins: PageMargins,
}

/// A page in inches, upright: what WebView2's print settings take.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Paper {
    pub(crate) width: f64,
    pub(crate) height: f64,
    /// Each of the four margins.
    pub(crate) margin: f64,
}

#[cfg(any(windows, test))]
impl Page {
    /// The page in inches. The same paper as src/export/page.ts's, whose
    /// `@page` rule is in millimetres: A4 is 210 by 297 mm (8.27 by
    /// 11.69 in), Letter 8.5 by 11 in (215.9 by 279.4 mm), and the margins
    /// are 1 in (Normal, 25.4 mm) or 0.5 in (Narrow, 12.7 mm).
    pub(crate) fn paper(self) -> Paper {
        /// Millimetres in an inch.
        const MM: f64 = 25.4;
        let (width, height) = match self.size {
            PageSize::A4 => (210.0 / MM, 297.0 / MM),
            PageSize::Letter => (8.5, 11.0),
        };
        let margin = match self.margins {
            PageMargins::Normal => 1.0,
            PageMargins::Narrow => 0.5,
        };
        Paper {
            width,
            height,
            margin,
        }
    }
}

/// What `export_pdf` or `print_export` did.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Printed {
    /// `{ written: { path, bytes } }`: the PDF was written. The path is for
    /// display only, and `bytes` is how many bytes the file holds.
    #[cfg(any(windows, test))]
    Written { path: String, bytes: usize },
    /// `{ dialog: true }`: a print dialog was asked for, and the app wrote
    /// nothing. Always `true`.
    Dialog(bool),
}

/// What prints the webview's page to a PDF: WebView2 on Windows, and a
/// fake in the tests.
#[cfg(any(windows, test))]
pub(crate) trait Printer {
    /// The page as a PDF's bytes, laid out for `paper`, or why not.
    fn pdf(&self, paper: Paper) -> Result<Vec<u8>, String>;
}

/// What opens a print dialog on the webview's page: the platform's, and a
/// fake in the tests.
pub(crate) trait PrintDialog {
    /// Ask for the dialog, without waiting for its answer, or say why not.
    fn open(&self) -> Result<(), String>;
}

/// How every PDF starts (ISO 32000-1, 7.5.2).
#[cfg(any(windows, test))]
const PDF_HEADER: &[u8] = b"%PDF-";

/// Print the webview's page with `printer`, laid out for `page`, and write
/// the PDF to `path`, which the user picked for an export of document `id`
/// (`export::pick_export_path`), as the HTML export's writer writes
/// (`export::write_export`): never over an open document's file, and whole
/// or not at all. Returns `{ written: { path, bytes } }`.
///
/// Writes nothing, saying why, if the print fails or gives something that
/// isn't a PDF, if the document has been closed, or if `path` is an open
/// document's file, its own included. A file that was to be replaced then
/// holds what it held. Changes nothing else.
#[cfg(any(windows, test))]
pub(crate) fn print_to_file(
    state: &Mutex<Documents>,
    id: u64,
    path: &std::path::Path,
    page: Page,
    printer: &impl Printer,
) -> Result<Printed, String> {
    let nothing_written = |why: String| format!("{why}, so nothing was written");
    let bytes = printer
        .pdf(page.paper())
        .map_err(|why| nothing_written(format!("the PDF couldn't be made: {why}")))?;
    if !bytes.starts_with(PDF_HEADER) {
        return Err(nothing_written(format!(
            "the PDF couldn't be made: printing gave {} bytes that aren't a PDF",
            bytes.len()
        )));
    }
    let path = crate::export::write_export(state, id, path, &bytes)?;
    Ok(Printed::Written {
        path,
        bytes: bytes.len(),
    })
}

/// Ask for `dialog`, a print dialog on the webview's page: Print…, and a
/// PDF on macOS and Linux. Returns `{ dialog: true }` once it has been
/// asked for. The app writes nothing, whatever the user does in it.
pub(crate) fn open_dialog(dialog: &impl PrintDialog) -> Result<Printed, String> {
    dialog
        .open()
        .map_err(|why| format!("the print dialog couldn't be opened: {why}"))?;
    Ok(Printed::Dialog(true))
}

/// `export_pdf` where there is no direct export: `dialog`, for document
/// `id`, which must be open. An untitled one is.
#[cfg(any(not(windows), test))]
pub(crate) fn pdf_by_dialog(
    state: &Mutex<Documents>,
    id: u64,
    dialog: &impl PrintDialog,
) -> Result<Printed, String> {
    // Refuses a closed document, before the dialog.
    crate::document::lock(state)?.name(id)?;
    open_dialog(dialog)
}

/// The platform's print dialog on `window`'s webview.
struct SystemDialog<'a, R: Runtime>(&'a WebviewWindow<R>);

impl<R: Runtime> PrintDialog for SystemDialog<'_, R> {
    /// macOS: WKWebView's print operation, as a sheet on the window. Linux:
    /// WebKitGTK's print dialog. Tauri runs either on the main thread
    /// itself, and doesn't wait for it.
    #[cfg(not(windows))]
    fn open(&self) -> Result<(), String> {
        self.0.print().map_err(|e| e.to_string())
    }

    /// Windows: WebView2's system print dialog.
    #[cfg(windows)]
    fn open(&self) -> Result<(), String> {
        webview2::show_print_ui(self.0)
    }
}

/// Export document `open_id` as a PDF: the page the calling webview shows
/// in print (its print view, src/export/print.ts), laid out for `page`,
/// `{ size: "a4" | "letter", margins: "normal" | "narrow" }`.
///
/// On Windows, shows the native save dialog (`export::pick_export_path`,
/// filtered to `.pdf`), which asks before replacing a file, has WebView2
/// print the webview to a PDF, and writes it to the file picked
/// (`print_to_file`). Returns `{ written: { path, bytes } }`, or `null` if
/// the user cancels, which prints and writes nothing.
///
/// On macOS and Linux, opens the system print dialog on the webview
/// (`pdf_by_dialog`), where the user saves a PDF, and returns
/// `{ dialog: true }` without waiting for it. The app writes nothing.
///
/// Refuses, writing nothing, a document that has been closed, a `page`
/// that isn't one, and on Windows a picked file that a tab has open, the
/// document's own included, and a print or a write that fails, which
/// leaves a file that was to be replaced as it was. An untitled document
/// can be exported. Changes nothing about any document, the recent files
/// or the session.
///
/// Runs off the main thread, which runs the dialogs and WebView2.
#[tauri::command]
pub async fn export_pdf<R: Runtime>(
    window: WebviewWindow<R>,
    open_id: u64,
    page: Page,
) -> Result<Option<Printed>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let Some(path) = crate::export::pick_export_path(&window, open_id, "PDF", &["pdf"])?
            else {
                return Ok(None);
            };
            let state = window.state::<Mutex<Documents>>();
            let printer = webview2::WebView2(&window);
            print_to_file(&state, open_id, &path, page, &printer).map(Some)
        }
        #[cfg(not(windows))]
        {
            // The page's own `@page` rule has the size and margins.
            let _ = page;
            let state = window.state::<Mutex<Documents>>();
            pdf_by_dialog(&state, open_id, &SystemDialog(&window)).map(Some)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Print…: open the system print dialog on the calling webview, for the
/// page it shows in print (its print view, src/export/print.ts), which
/// already holds the page's size and margins, in its `@page` rule; so this
/// takes no arguments, and names no document and no file.
///
/// Returns `{ dialog: true }` once the dialog has been asked for, without
/// waiting for the user to answer it or for anything to be printed. The
/// app writes nothing: the dialog and the OS do, and they ask before
/// replacing a file. Refuses, saying why, if the dialog can't be opened.
/// Changes nothing about any document.
///
/// Runs off the main thread, which opens the dialog.
#[tauri::command]
pub async fn print_export<R: Runtime>(window: WebviewWindow<R>) -> Result<Printed, String> {
    tauri::async_runtime::spawn_blocking(move || open_dialog(&SystemDialog(&window)))
        .await
        .map_err(|e| e.to_string())?
}

/// WebView2's printing (Windows), on the main thread.
#[cfg(windows)]
mod webview2 {
    use std::sync::mpsc::{Sender, channel};

    use tauri::webview::PlatformWebview;
    use tauri::{Runtime, WebviewWindow};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
        ICoreWebView2_16, ICoreWebView2Environment6,
    };
    use webview2_com::PrintToPdfStreamCompletedHandler;
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows::core::Interface;

    use super::{Paper, Printer};

    /// What comes back from the main thread.
    type Reply<T> = Sender<Result<T, String>>;

    /// Why nothing came back: the handler was dropped uncalled.
    const NO_REPLY: &str = "the window closed before WebView2 answered";

    /// The interface both calls are on needs WebView2 Runtime 1.0.1518.46,
    /// of October 2022, or later.
    const TOO_OLD: &str =
        "this WebView2 Runtime is too old to print (it needs 1.0.1518.46 or later)";

    fn told(error: windows::core::Error) -> String {
        error.to_string()
    }

    /// Run `work` on the main thread with `window`'s WebView2, and wait,
    /// on this thread, for what it sends: at once, or later from a
    /// handler WebView2 calls on the main thread. Never call it on the main
    /// thread, which it would stop.
    fn on_main_thread<R: Runtime, T: Send + 'static>(
        window: &WebviewWindow<R>,
        work: impl FnOnce(&PlatformWebview, Reply<T>) + Send + 'static,
    ) -> Result<T, String> {
        let (reply, replied) = channel();
        window
            .with_webview(move |webview| work(&webview, reply))
            .map_err(|e| e.to_string())?;
        replied.recv().map_err(|_| NO_REPLY.to_owned())?
    }

    /// `window`'s WebView2, printing its page to a PDF in memory.
    pub(super) struct WebView2<'a, R: Runtime>(pub(super) &'a WebviewWindow<R>);

    impl<R: Runtime> Printer for WebView2<'_, R> {
        fn pdf(&self, paper: Paper) -> Result<Vec<u8>, String> {
            on_main_thread(self.0, move |webview, reply| {
                // SAFETY: on the main thread, where WebView2's objects
                // live, with the webview's own controller and environment.
                if let Err(why) = unsafe { print_to_pdf(webview, paper, reply.clone()) } {
                    let _ = reply.send(Err(why));
                }
            })
        }
    }

    /// Start printing `webview`'s page to a PDF stream, laid out for
    /// `paper`: upright, at scale 1, with backgrounds, the whole page, and
    /// without WebView2's own header and footer. `reply` gets the PDF's
    /// bytes, or why there are none, when WebView2 calls back.
    ///
    /// # Safety
    /// Must run on the main thread, as every WebView2 call must.
    unsafe fn print_to_pdf(
        webview: &PlatformWebview,
        paper: Paper,
        reply: Reply<Vec<u8>>,
    ) -> Result<(), String> {
        unsafe {
            let settings = webview
                .environment()
                .cast::<ICoreWebView2Environment6>()
                .map_err(|_| TOO_OLD.to_owned())?
                .CreatePrintSettings()
                .map_err(told)?;
            settings
                .SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)
                .map_err(told)?;
            settings.SetScaleFactor(1.0).map_err(told)?;
            settings.SetPageWidth(paper.width).map_err(told)?;
            settings.SetPageHeight(paper.height).map_err(told)?;
            settings.SetMarginTop(paper.margin).map_err(told)?;
            settings.SetMarginBottom(paper.margin).map_err(told)?;
            settings.SetMarginLeft(paper.margin).map_err(told)?;
            settings.SetMarginRight(paper.margin).map_err(told)?;
            settings.SetShouldPrintBackgrounds(true).map_err(told)?;
            settings.SetShouldPrintSelectionOnly(false).map_err(told)?;
            settings
                .SetShouldPrintHeaderAndFooter(false)
                .map_err(told)?;
            let handler = PrintToPdfStreamCompletedHandler::create(Box::new(
                move |result: windows::core::Result<()>, stream: Option<IStream>| {
                    let pdf = result.map_err(told).and_then(|()| read_stream(stream));
                    let _ = reply.send(pdf);
                    Ok(())
                },
            ));
            webview
                .controller()
                .CoreWebView2()
                .map_err(told)?
                .cast::<ICoreWebView2_16>()
                .map_err(|_| TOO_OLD.to_owned())?
                .PrintToPdfStream(&settings, &handler)
                .map_err(told)
        }
    }

    /// Every byte of `stream`, the PDF WebView2 printed, from its start.
    fn read_stream(stream: Option<IStream>) -> Result<Vec<u8>, String> {
        let stream = stream.ok_or_else(|| "WebView2 gave no PDF".to_owned())?;
        let mut bytes = Vec::new();
        let mut buffer = vec![0u8; 64 * 1024];
        // SAFETY: `Read` writes at most `buffer.len()` bytes into `buffer`,
        // and says in `read` how many it wrote.
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).map_err(told)?;
            loop {
                let mut read = 0u32;
                // S_FALSE, a short read at the end, is a success.
                stream
                    .Read(
                        buffer.as_mut_ptr().cast(),
                        buffer.len() as u32,
                        Some(&mut read),
                    )
                    .ok()
                    .map_err(told)?;
                if read == 0 {
                    return Ok(bytes);
                }
                bytes.extend_from_slice(&buffer[..read as usize]);
            }
        }
    }

    /// Ask WebView2 for the system print dialog on `window`'s page.
    pub(super) fn show_print_ui<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
        on_main_thread(window, |webview, reply| {
            // SAFETY: on the main thread, with the webview's own controller.
            let shown = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .map_err(told)
                    .and_then(|core| {
                        core.cast::<ICoreWebView2_16>()
                            .map_err(|_| TOO_OLD.to_owned())
                    })
                    .and_then(|core| {
                        core.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)
                            .map_err(told)
                    })
            };
            let _ = reply.send(shown);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{CloseAs, Opened, TitleBar, forget_document, new_document, open_path};
    use crate::keep::Unsaved;
    use crate::recent::Recent;
    use crate::recovery::Recovery;
    use crate::session::{Session, restore};
    use crate::testing::{TempDir, listing};
    use std::cell::{Cell, RefCell};
    use std::fs;
    use std::path::{Path, PathBuf};

    /// What a real PDF starts with, and enough after it to tell two apart.
    fn pdf(body: &str) -> Vec<u8> {
        format!("%PDF-1.7\n{body}\n%%EOF\n").into_bytes()
    }

    /// A printer standing in for WebView2: it gives `prints`, and keeps
    /// each paper it was asked for.
    struct FakePrinter {
        prints: Result<Vec<u8>, String>,
        asked: RefCell<Vec<Paper>>,
    }

    impl FakePrinter {
        fn giving(prints: Result<Vec<u8>, String>) -> Self {
            FakePrinter {
                prints,
                asked: RefCell::default(),
            }
        }
    }

    impl Printer for FakePrinter {
        fn pdf(&self, paper: Paper) -> Result<Vec<u8>, String> {
            self.asked.borrow_mut().push(paper);
            self.prints.clone()
        }
    }

    /// A print dialog standing in for the platform's: it counts how often
    /// it was asked for, and fails with `fails`.
    #[derive(Default)]
    struct FakeDialog {
        fails: Option<String>,
        opened: Cell<usize>,
    }

    impl PrintDialog for FakeDialog {
        fn open(&self) -> Result<(), String> {
            self.opened.set(self.opened.get() + 1);
            self.fails.clone().map_or(Ok(()), Err)
        }
    }

    /// A window that takes no title.
    struct NoTitle;

    impl TitleBar for NoTitle {
        fn show_title(&self, _title: &str) {}
    }

    /// An app, as main.rs sets it up, with its own data in a folder.
    struct App {
        state: Mutex<Documents>,
        data: PathBuf,
    }

    fn start(dir: &TempDir) -> App {
        let data = dir.0.join("data");
        let mut documents = Documents::new(Recovery::at(Some(data.join("recovery"))));
        documents.unsaved = Unsaved::at(Some(data.join("unsaved")));
        documents.session = Session::load(Some(data.join("config")));
        documents.recent = Recent::load(Some(data.join("config")));
        restore(&mut documents);
        App {
            state: Mutex::new(documents),
            data,
        }
    }

    impl App {
        /// Open `path`, as from the open dialog: its document's id.
        fn open(&self, path: &Path) -> u64 {
            match open_path(&mut self.state.lock().unwrap(), path.to_owned()).unwrap() {
                Opened::Opened { id, .. } => id,
                Opened::AlreadyOpen { id, .. } => panic!("open already, as {id}"),
                Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
            }
        }

        /// Everything about the app that a PDF or a print must leave as it
        /// was, but the file written: each file in its data folder (the
        /// kept copies, the recovery copies, the session and the recent
        /// files) with its bytes, the recent files as Rust lists them, the
        /// window's title, and, for document `id`, its unsaved flag, its
        /// kept copy's name and its Save As defaults (its file).
        fn state_of(&self, id: u64) -> impl PartialEq + std::fmt::Debug + use<> {
            let documents = self.state.lock().unwrap();
            (
                files_in(&self.data),
                documents
                    .recent
                    .paths()
                    .into_iter()
                    .cloned()
                    .collect::<Vec<_>>(),
                documents.is_modified(id),
                documents.copy_of(id),
                documents.save_as_defaults(id),
                documents.title(),
            )
        }
    }

    /// Every file in and under `dir`, with its bytes.
    fn files_in(dir: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        let mut found = Vec::new();
        for name in listing(dir) {
            let path = dir.join(name);
            if path.is_dir() {
                found.extend(files_in(&path));
            } else {
                let bytes = fs::read(&path).ok();
                found.push((path, bytes));
            }
        }
        found
    }

    /// Write `bytes` at `relative` in `dir`, creating its folders.
    fn written(dir: &TempDir, relative: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.file(relative);
        fs::write(&path, bytes).unwrap();
        path
    }

    const A4_NORMAL: Page = Page {
        size: PageSize::A4,
        margins: PageMargins::Normal,
    };

    /// `inches`, to the hundredth.
    fn hundredths(inches: f64) -> f64 {
        (inches * 100.0).round() / 100.0
    }

    #[test]
    fn the_page_sizes_and_margins_are_in_inches() {
        let paper = |size, margins| Page { size, margins }.paper();
        let a4 = paper(PageSize::A4, PageMargins::Normal);
        assert_eq!(
            (hundredths(a4.width), hundredths(a4.height), a4.margin),
            (8.27, 11.69, 1.0)
        );
        // Exactly src/export/page.ts's 210 by 297 mm, not the rounded
        // inches: 8.27 in would be 0.06 mm too wide.
        assert!((a4.width * 25.4 - 210.0).abs() < 1e-9, "{}", a4.width);
        assert!((a4.height * 25.4 - 297.0).abs() < 1e-9, "{}", a4.height);
        let letter = paper(PageSize::Letter, PageMargins::Narrow);
        assert_eq!(
            (letter.width, letter.height, letter.margin),
            (8.5, 11.0, 0.5)
        );
        // page.ts's Letter, 215.9 by 279.4 mm, and its margins, 25.4 and
        // 12.7 mm.
        assert!((letter.width * 25.4 - 215.9).abs() < 1e-9);
        assert!((letter.height * 25.4 - 279.4).abs() < 1e-9);
        assert_eq!(a4.margin * 25.4, 25.4);
        assert_eq!(letter.margin * 25.4, 12.7);
        // The size and the margins are chosen apart.
        assert_eq!(paper(PageSize::A4, PageMargins::Narrow).margin, 0.5);
        assert_eq!(paper(PageSize::Letter, PageMargins::Normal).margin, 1.0);
        assert_eq!(paper(PageSize::A4, PageMargins::Narrow).width, a4.width);
    }

    #[test]
    fn a_page_is_what_the_webview_names_and_nothing_else() {
        let page = |json: &str| serde_json::from_str::<Page>(json);
        assert_eq!(
            page(r#"{"size":"a4","margins":"normal"}"#).unwrap(),
            A4_NORMAL
        );
        assert_eq!(
            page(r#"{"size":"letter","margins":"narrow"}"#).unwrap(),
            Page {
                size: PageSize::Letter,
                margins: PageMargins::Narrow
            }
        );
        for refused in [
            r#"{"size":"a3","margins":"normal"}"#,
            r#"{"size":"A4","margins":"normal"}"#,
            r#"{"size":"a4","margins":"none"}"#,
            r#"{"size":"a4"}"#,
            r#"{"margins":"normal"}"#,
            r#"{"size":"a4","margins":"normal","path":"/tmp/out.pdf"}"#,
            r#"{"size":"a4","margins":"normal","width":1}"#,
            r#""a4""#,
            "null",
        ] {
            assert!(page(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn the_replies_are_written_or_dialog() {
        let written = Printed::Written {
            path: "/out/A.pdf".to_owned(),
            bytes: 12,
        };
        assert_eq!(
            serde_json::to_value(&written).unwrap(),
            serde_json::json!({ "written": { "path": "/out/A.pdf", "bytes": 12 } })
        );
        assert_eq!(
            serde_json::to_value(Printed::Dialog(true)).unwrap(),
            serde_json::json!({ "dialog": true })
        );
    }

    #[test]
    fn the_pdf_printed_is_written_to_the_file_picked_and_nothing_else_changes() {
        let dir = TempDir::new("pdf-written");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let before = app.state_of(id);
        let out = dir.0.join("out/A.pdf");
        fs::create_dir_all(out.parent().unwrap()).unwrap();
        let printer = FakePrinter::giving(Ok(pdf("A, on A4")));
        let page = Page {
            size: PageSize::Letter,
            margins: PageMargins::Narrow,
        };

        let reply = print_to_file(&app.state, id, &out, page, &printer).unwrap();

        assert_eq!(
            reply,
            Printed::Written {
                path: out.display().to_string(),
                bytes: pdf("A, on A4").len()
            }
        );
        assert_eq!(fs::read(&out).unwrap(), pdf("A, on A4"));
        // Printed once, on the paper the webview named.
        assert_eq!(*printer.asked.borrow(), [page.paper()]);
        assert_eq!(app.state_of(id), before);
        assert_eq!(fs::read(dir.0.join("notes/A.md")).unwrap(), b"# A\n");
        assert_eq!(listing(&dir.0.join("notes")), ["A.md"]);
        assert_eq!(listing(&dir.0.join("out")), ["A.pdf"]);
    }

    #[test]
    fn a_file_the_user_agreed_to_replace_holds_the_pdf_whole() {
        let dir = TempDir::new("pdf-replaced");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let out = written(
            &dir,
            "out/A.pdf",
            &pdf(&"an older, longer PDF ".repeat(400)),
        );
        let printer = FakePrinter::giving(Ok(pdf("the new one")));

        print_to_file(&app.state, id, &out, A4_NORMAL, &printer).unwrap();

        assert_eq!(fs::read(&out).unwrap(), pdf("the new one"));
        // The recovery copy of the old bytes went once the new ones were
        // on disk (save.rs).
        assert_eq!(listing(&app.data.join("recovery")), [] as [&str; 0]);
        assert_eq!(listing(&dir.0.join("out")), ["A.pdf"]);
    }

    #[test]
    fn an_untitled_document_can_be_exported() {
        let dir = TempDir::new("pdf-untitled");
        let app = start(&dir);
        let id = new_document(&app.state).unwrap();
        let out = dir.0.join("Untitled.pdf");
        let printer = FakePrinter::giving(Ok(pdf("untitled")));

        let reply = print_to_file(&app.state, id, &out, A4_NORMAL, &printer).unwrap();

        assert!(matches!(reply, Printed::Written { .. }), "{reply:?}");
        assert_eq!(fs::read(&out).unwrap(), pdf("untitled"));
    }

    #[test]
    fn a_pdf_is_never_written_over_a_file_a_tab_has_open() {
        let dir = TempDir::new("pdf-open-file");
        let app = start(&dir);
        let own = written(&dir, "notes/A.md", b"# A\n");
        let other = written(&dir, "notes/B.md", b"# B\n");
        let id = app.open(&own);
        let other_id = app.open(&other);
        let before = (app.state_of(id), app.state_of(other_id));
        let printer = FakePrinter::giving(Ok(pdf("A")));

        let refused = print_to_file(&app.state, id, &own, A4_NORMAL, &printer).unwrap_err();
        assert!(
            refused.contains("this document's own file") && refused.contains("nothing was written"),
            "{refused}"
        );
        let refused = print_to_file(&app.state, id, &other, A4_NORMAL, &printer).unwrap_err();
        assert!(
            refused.contains("open in another tab") && refused.contains("nothing was written"),
            "{refused}"
        );

        assert_eq!(fs::read(&own).unwrap(), b"# A\n");
        assert_eq!(fs::read(&other).unwrap(), b"# B\n");
        assert_eq!((app.state_of(id), app.state_of(other_id)), before);
        assert_eq!(listing(&dir.0.join("notes")), ["A.md", "B.md"]);
    }

    #[test]
    fn a_closed_document_is_refused_and_nothing_is_written() {
        let dir = TempDir::new("pdf-closed");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        forget_document(&NoTitle, &app.state, id, CloseAs::Discard).unwrap();
        let out = written(&dir, "out/A.pdf", &pdf("kept"));
        let printer = FakePrinter::giving(Ok(pdf("A")));

        assert!(print_to_file(&app.state, id, &out, A4_NORMAL, &printer).is_err());
        assert!(print_to_file(&app.state, id + 99, &out, A4_NORMAL, &printer).is_err());
        let missing = dir.0.join("out/new.pdf");
        assert!(print_to_file(&app.state, id, &missing, A4_NORMAL, &printer).is_err());

        assert_eq!(fs::read(&out).unwrap(), pdf("kept"));
        assert_eq!(listing(&dir.0.join("out")), ["A.pdf"]);
    }

    #[test]
    fn a_print_that_fails_writes_nothing() {
        let dir = TempDir::new("pdf-print-fails");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let before = app.state_of(id);
        let there = written(&dir, "out/A.pdf", &pdf("kept"));
        let missing = dir.0.join("out/new.pdf");

        for prints in [
            Err("WebView2 said no (0x80004005)".to_owned()),
            // Not a PDF: nothing, a page of HTML, and a PDF's bytes after
            // something else.
            Ok(Vec::new()),
            Ok(b"<!doctype html>".to_vec()),
            Ok([b" ".as_slice(), &pdf("late")].concat()),
        ] {
            let printer = FakePrinter::giving(prints.clone());
            for out in [&there, &missing] {
                let refused = print_to_file(&app.state, id, out, A4_NORMAL, &printer).unwrap_err();
                assert!(
                    refused.contains("the PDF couldn't be made")
                        && refused.contains("nothing was written"),
                    "{prints:?}: {refused}"
                );
                if let Err(why) = &prints {
                    assert!(refused.contains(why), "{refused}");
                }
            }
            assert_eq!(fs::read(&there).unwrap(), pdf("kept"), "{prints:?}");
            assert_eq!(listing(&dir.0.join("out")), ["A.pdf"], "{prints:?}");
            assert_eq!(listing(&app.data.join("recovery")), [] as [&str; 0]);
            assert_eq!(app.state_of(id), before);
        }
    }

    /// The export's writer refuses a pipe where the file is to go, at once and
    /// unopened (in_place.rs): reading or writing it would never end.
    #[cfg(unix)]
    #[test]
    fn a_pipe_where_the_pdf_is_to_go_is_refused_at_once() {
        use std::os::unix::fs::FileTypeExt;
        let dir = TempDir::new("pdf-pipe");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let before = app.state_of(id);
        let out = dir.0.join("A.pdf");
        let made =
            crate::testing::output(std::process::Command::new("mkfifo").arg(&out)).expect("mkfifo");
        assert!(made.status.success());
        let printer = FakePrinter::giving(Ok(pdf("A")));

        let refused = print_to_file(&app.state, id, &out, A4_NORMAL, &printer).unwrap_err();

        assert!(refused.contains(&out.display().to_string()), "{refused}");
        assert!(fs::symlink_metadata(&out).unwrap().file_type().is_fifo());
        assert_eq!(app.state_of(id), before);
        assert_eq!(listing(&app.data.join("recovery")), [] as [&str; 0]);
    }

    #[test]
    fn print_export_asks_for_the_dialog_and_writes_nothing() {
        let dir = TempDir::new("pdf-dialog");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let before = (app.state_of(id), files_in(&dir.0));
        let dialog = FakeDialog::default();

        assert_eq!(open_dialog(&dialog), Ok(Printed::Dialog(true)));

        assert_eq!(dialog.opened.get(), 1);
        assert_eq!((app.state_of(id), files_in(&dir.0)), before);
    }

    #[test]
    fn a_dialog_that_cant_be_opened_says_why() {
        let dialog = FakeDialog {
            fails: Some("no printing here".to_owned()),
            ..FakeDialog::default()
        };

        let refused = open_dialog(&dialog).unwrap_err();

        assert!(
            refused.contains("the print dialog couldn't be opened")
                && refused.contains("no printing here"),
            "{refused}"
        );
        assert_eq!(dialog.opened.get(), 1);
    }

    #[test]
    fn a_pdf_by_the_dialog_needs_an_open_document_and_writes_nothing() {
        let dir = TempDir::new("pdf-by-dialog");
        let app = start(&dir);
        let id = app.open(&written(&dir, "notes/A.md", b"# A\n"));
        let untitled = new_document(&app.state).unwrap();
        let before = (app.state_of(id), files_in(&dir.0));
        let dialog = FakeDialog::default();

        assert_eq!(
            pdf_by_dialog(&app.state, id, &dialog),
            Ok(Printed::Dialog(true))
        );
        assert_eq!(
            pdf_by_dialog(&app.state, untitled, &dialog),
            Ok(Printed::Dialog(true))
        );
        assert_eq!(dialog.opened.get(), 2);
        assert_eq!((app.state_of(id), files_in(&dir.0)), before);

        // A closed document, and one that never was: refused before the
        // dialog.
        forget_document(&NoTitle, &app.state, id, CloseAs::Discard).unwrap();
        assert!(pdf_by_dialog(&app.state, id, &dialog).is_err());
        assert!(pdf_by_dialog(&app.state, id + 99, &dialog).is_err());
        assert_eq!(dialog.opened.get(), 2);
    }
}
