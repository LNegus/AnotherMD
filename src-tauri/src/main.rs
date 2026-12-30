// Prevents an extra console window on Windows in release. Do not remove.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// `cargo clippy` turns every warning into an error; normal builds are unaffected.
#![cfg_attr(clippy, deny(warnings))]

// Timings of this crate's own code, which the benchmarks run as ignored
// tests. They live with the benchmarks, outside src-tauri/, and are built
// only with `--cfg bench_timings` in RUSTFLAGS, so `cargo test` and
// `cargo clippy` never look for them, `--all-features` included: a copy of
// the code without the benchmarks still builds with every feature on.
// rustfmt would look for them whatever the cfg, and fail where they
// aren't, so it skips them too.
#[cfg(all(test, bench_timings))]
#[path = "../../bench/rust/mod.rs"]
#[rustfmt::skip]
mod bench_timings;
mod document;
mod export;
mod images;
mod in_place;
mod keep;
mod links;
mod page;
#[cfg(test)]
mod page_reload;
mod passed;
mod pdf;
mod recent;
mod recovery;
mod reveal;
mod save;
#[cfg(test)]
mod save_fixtures;
mod session;
mod spellcheck;
#[cfg(test)]
mod testing;
mod theme;
mod title_bar;
mod unsaved;
mod update;
mod watch;
mod window;
mod window_size;

use std::sync::Mutex;

use tauri::Manager;

use document::Documents;
use images::image_response;
use keep::Unsaved;
use passed::Passed;
use recent::Recent;
use recovery::Recovery;
use session::Session;
use unsaved::{Closing, Notices};
use update::Updates;
use watch::Checking;

fn main() {
    let context = tauri::generate_context!();
    // The app's own pages, which alone load in its webviews (links.rs):
    // the dev server only in a debug build that loads from it.
    let config = context.config();
    let origins = links::Origins::new(
        config.build.dev_url.as_ref(),
        config
            .app
            .windows
            .iter()
            .any(|window| window.use_https_scheme),
        cfg!(debug_assertions) && tauri::is_dev(),
    );
    let builder = tauri::Builder::default();
    // One app at a time, on Windows and Linux (passed.rs, "A second
    // launch"). First, as its setup must run before any other: in a second
    // launch, it hands the command line and working directory to the app
    // running, and exits, in `build`, before the window is made or the
    // setup below reads anything. Its callback runs in the app running.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(passed::on_second_launch));
    builder
        // Every navigation of the app's webviews: only the app's own pages
        // load, and a web or email link the user Ctrl+clicked opens in the
        // system's browser or mail app instead (links.rs). No command and
        // no permission.
        .plugin(links::guard(origins))
        // Used from Rust only. The webview gets no `dialog:` permission, so it
        // can't open dialogs or learn paths except through `open_file`,
        // `save_file_as`, `export_html` and `export_pdf`, nor ask anything
        // but `ask_to_save`'s question.
        .plugin(tauri_plugin_dialog::init())
        // Used from Rust only (update.rs). The webview gets no `updater:`
        // permission, so it can call none of the plugin's own commands: it
        // checks and installs only through `check_update` and
        // `install_update`, which take no address, version or path.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // The updates (update.rs): whether this build has them, and what
        // the last check found.
        .manage(Updates::new())
        // Every open document, and the tabs (document.rs).
        .manage(Mutex::new(Documents::default()))
        // Asking before unsaved changes are dropped (unsaved.rs): Rust's
        // notices to the webview, and the requests to close or quit.
        .manage(Mutex::new(Notices::default()))
        .manage(Mutex::new(Closing::default()))
        // The files passed to the app (passed.rs): the command line's,
        // waiting from the start for the webview to ask for it, and then
        // any a second launch hands over, or on macOS the OS passes.
        .manage(Mutex::new(Passed::from_command_line()))
        // Checking the open documents' files for outside changes
        // (watch.rs): one check at a time.
        .manage(Checking::default())
        .on_window_event(unsaved::on_window_event)
        // Where saves keep their recovery copies (recovery.rs): the app's
        // own local data folder. Without one, a save over an existing file
        // refuses. And the recent files (recent.rs), kept in the app's
        // config folder, or, without one, in memory only; a list that can't
        // be read starts empty. And the session (session.rs), the last
        // one's tabs read from beside the recent files, for the webview to
        // restore; one that can't be read is empty. And the documents'
        // kept unsaved text (keep.rs), in a folder of its own beside the
        // recovery copies; without one, keeping fails, saying so. All set
        // before the event loop runs, so before any command.
        .setup(|app| {
            let dir = app.path().app_local_data_dir().ok();
            let config = app.path().app_config_dir().ok();
            let state = app.state::<Mutex<Documents>>();
            let mut open = document::lock(&state)?;
            open.unsaved = Unsaved::at(dir.as_ref().map(|dir| dir.join("unsaved")));
            open.recovery = Recovery::at(dir.map(|dir| dir.join("recovery")));
            open.session = Session::load(config.clone());
            open.recent = Recent::load(config);
            drop(open);
            // The window, with the clipboard access Edit > Paste needs
            // and, on Windows, the page's own title bar (window.rs), which
            // opens at the size tauri.conf.json gives, or smaller where the
            // screen is (window_size.rs).
            let window = window::make(app)?;
            window_size::fit(&window);
            // On Linux, WebKitGTK checks spelling where the editor asks it
            // to, as the other webviews do (spellcheck.rs).
            #[cfg(target_os = "linux")]
            spellcheck::enable(app);
            // On macOS, quitting from the Dock or the app menu (Cmd+Q), or
            // by logging out, asks too (unsaved.rs, "Quitting on macOS").
            #[cfg(target_os = "macos")]
            unsaved::answer_quit(app.handle());
            Ok(())
        })
        // One per line, in alphabetical order. Each is also in build.rs and
        // capabilities/main.json.
        .invoke_handler(tauri::generate_handler![
            document::close_document,
            export::export_html,
            pdf::export_pdf,
            document::new_file,
            document::open_file,
            document::recovery_offers,
            document::resolve_recovery,
            document::save_file,
            document::save_file_as,
            document::set_modified,
            document::set_tabs,
            images::image_file,
            keep::keep_unsaved,
            passed::open_passed,
            pdf::print_export,
            recent::clear_recent_files,
            recent::open_recent,
            recent::recent_files,
            reveal::reveal_document,
            session::reopen_closed,
            session::restore_session,
            page::start_page,
            theme::set_window_theme,
            title_bar::show_system_menu,
            unsaved::answer_close,
            unsaved::ask_to_save,
            unsaved::notices,
            update::check_update,
            update::install_update,
            update::update_info,
            watch::check_files,
            watch::reload_document,
        ])
        // The open documents' images ("Images" in images.rs).
        .register_asynchronous_uri_scheme_protocol("asset", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            // Off the main thread, which would wait for the file to be read.
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(image_response(&app.state::<Mutex<Documents>>(), &request));
            });
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            // On macOS, files the OS passes to the app (passed.rs).
            #[cfg(target_os = "macos")]
            passed::on_run_event(app, &event);
            // As the app exits, on Windows and Linux, a new app opens the
            // files a second launch handed over that never opened
            // (passed.rs).
            #[cfg(any(windows, target_os = "linux"))]
            passed::on_exit(app, &event);
            // A request to quit asks first (unsaved.rs).
            unsaved::on_run_event(app, event);
        });
}
