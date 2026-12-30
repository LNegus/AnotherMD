// `cargo clippy` turns every warning into an error; normal builds are unaffected.
#![cfg_attr(clippy, deny(warnings))]

fn main() {
    // Listing the app's commands puts them under Tauri's ACL. Without this,
    // every registered command is callable from every window. With it, Tauri
    // generates `allow-open-file` and `allow-save-file`, and a window can call
    // a command only if a file in capabilities/ grants that permission.
    // `image_file` gets `allow-image-file`, and New, Save As and the
    // unsaved-changes flag get `allow-new-file`, `allow-save-file-as` and
    // `allow-set-modified`. The recovery copies' offers get
    // `allow-recovery-offers` and `allow-resolve-recovery`. The recent files
    // get `allow-clear-recent-files`, `allow-open-recent` and
    // `allow-recent-files`. Asking before unsaved changes are dropped gets
    // `allow-answer-close`, `allow-ask-to-save` and `allow-notices`. Opening
    // a file passed on the command line or by the file association gets
    // `allow-open-passed`. Many documents at once get `allow-close-document`,
    // to close one, and `allow-set-tabs`, to say which the tabs show and
    // which is active. The session and the recently closed tabs get
    // `allow-restore-session`, to reopen the last session's tabs at start,
    // and `allow-reopen-closed`, to reopen the most recently closed file.
    // The window's theme gets `allow-set-window-theme`, so the title bar is
    // drawn light or dark as the app is.
    // Keeping each tab's unsaved text as it's typed gets
    // `allow-keep-unsaved`, to keep a document's text by its id.
    // Outside changes get `allow-check-files`, to check the
    // open documents' own files for changes made by other programs, and
    // `allow-reload-document`, to read a document's own file again by its
    // id.
    // HTML export gets `allow-export-html`, to write the
    // HTML the webview rendered from a document, named by its id, to a
    // file the user picks in Rust's own save dialog, with the document's
    // images inside it.
    // PDF export and Print… get `allow-export-pdf`, to
    // print the page the webview shows, for a document named by its id, to
    // a PDF file the user picks in Rust's own save dialog (Windows) or in
    // the system print dialog (macOS and Linux), and `allow-print-export`,
    // to open the system print dialog on that page. Neither takes a path.
    // A page of the app's own gets `allow-start-page`, to be given
    // the generation it sends with every request from then on, so that
    // nothing a page that has gone sends changes what the page there now
    // has (page.rs). It takes nothing and reads nothing.
    // Updates get `allow-update-info`, for the app's
    // version and whether this build updates itself, which asks nothing;
    // `allow-check-update`, to ask the one address in tauri.conf.json
    // whether there's a newer version; and `allow-install-update`, to
    // download, verify and install what that check found, once every tab's
    // text is kept as for a close (update.rs). None takes an address, a
    // version or a path. The updater plugin's own commands get no
    // permission: the webview can't call them.
    // The title bar on Windows gets
    // `allow-show-system-menu`, to open the window's own system menu at the
    // pointer or under the title bar, for Alt+Space and a right-click on
    // the window's buttons; it takes nothing else (title_bar.rs). Tauri has
    // no command for it.
    // The tab menu's Reveal in File Explorer gets `allow-reveal-document`,
    // to have Rust open the folder of the file a document has open, named
    // by its id, never a path, in File Explorer with the file selected. It
    // opens nothing else, starts no program and reads, writes or changes
    // no file; on macOS and Linux it does nothing (reveal.rs).
    // One per line, in alphabetical order, as in main.rs.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "answer_close",
            "ask_to_save",
            "check_files",
            "check_update",
            "clear_recent_files",
            "close_document",
            "export_html",
            "export_pdf",
            "image_file",
            "install_update",
            "keep_unsaved",
            "new_file",
            "notices",
            "open_file",
            "open_passed",
            "open_recent",
            "print_export",
            "recent_files",
            "recovery_offers",
            "reload_document",
            "reopen_closed",
            "resolve_recovery",
            "restore_session",
            "reveal_document",
            "save_file",
            "save_file_as",
            "set_modified",
            "set_tabs",
            "set_window_theme",
            "show_system_menu",
            "start_page",
            "update_info",
        ]),
    ))
    .expect("failed to run tauri-build");
}
