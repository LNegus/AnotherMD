// The app's one window: made here, as the app starts, from
// tauri.conf.json's own description of it, with the webview's clipboard
// access on, which Tauri's configuration can't turn on.
//
// Clipboard access is for Edit > Paste (decided on 2026-12-07):
// a page can paste only by reading the clipboard itself, and WebView2 asks
// the user's permission for each read unless the app allows it. With it
// on (Tauri's `enable_clipboard_access`, wry's `clipboard`), WebView2
// allows every clipboard read the page makes, with no prompt, and
// WebKitGTK lets the page read the clipboard, with no prompt, while it
// handles a click or a key press (its `javascript-can-access-clipboard`,
// which turns on DOM paste as well; tried with WebKitGTK 2.52.6).
// macOS's webview has no such switch: there it is always on. So the page
// can read the clipboard whenever it likes; it does so only for Edit >
// Paste (src/clipboard.ts, which e2e/clipboardRead.spec.ts holds to
// that). Nothing else changes: the window gets no new command, and the
// capability (capabilities/main.json) grants the same permissions, plus
// `core:window:allow-close` for File > Exit.
//
// On Windows the window has no system title bar: the
// page draws its own, with the menus and Windows' own buttons
// (title_bar.rs, src/TitleRow.tsx), and on Windows 11 Rust puts its own
// window over the page's Maximise button, for snap layouts
// (`title_bar::attach`). macOS and Linux keep their system title bar,
// with the page's title row under it.
//
// tauri.conf.json's window has `create: false`, so Tauri doesn't make it
// too, and its label, `main`, which the capability and
// unsaved.rs (`WINDOW`) name.

use tauri::{App, Runtime, WebviewWindow, WebviewWindowBuilder};

use crate::unsaved::WINDOW;

/// Make the app's window from its configuration, with clipboard access,
/// and on Windows with the page's own title bar. Call once, in the app's
/// setup (on the main thread), before anything that needs the window.
pub(crate) fn make<R: Runtime>(app: &App<R>) -> tauri::Result<WebviewWindow<R>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == WINDOW)
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    let builder =
        WebviewWindowBuilder::from_config(app.handle(), config)?.enable_clipboard_access();
    // The shadow, the rounded corners and resizing from every edge stay
    // (Tauri's `shadow` is on by default; title_bar.rs).
    #[cfg(windows)]
    let builder = builder.decorations(false);
    let window = builder.build()?;
    #[cfg(windows)]
    crate::title_bar::attach(&window);
    Ok(window)
}

#[cfg(test)]
mod tests {
    use crate::unsaved::WINDOW;

    fn config() -> serde_json::Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    #[test]
    fn the_window_is_made_here_and_only_here() {
        // Made by `make`, with clipboard access, and not by Tauri as well:
        // Tauri would make it without, and then `make` would fail on the
        // label being taken.
        let config = config();
        let windows = config["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0]["label"], WINDOW);
        assert_eq!(windows[0]["create"], false);
    }

    #[test]
    fn the_window_may_do_what_its_title_bar_does_and_nothing_more() {
        // The title bar's buttons: minimise; maximise or restore,
        // and ask whether it is maximised, for the button's symbol; and
        // `close` (File > Exit and the X), which Rust stops and
        // asks about unsaved changes for (unsaved.rs), as it does Alt+F4's
        // and the taskbar's. Each of Tauri's single permissions, never
        // `core:window:default`, and not `destroy`, which closes without
        // asking, nor anything that moves, sizes, hides or drags the
        // window from the page: dragging is the page's `app-region`.
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let core: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|permission| permission.as_str())
            .filter(|permission| permission.starts_with("core:"))
            .collect();
        assert_eq!(
            core,
            [
                "core:window:allow-close",
                "core:window:allow-is-maximized",
                "core:window:allow-minimize",
                "core:window:allow-toggle-maximize",
            ]
        );
        assert_eq!(capability["windows"], serde_json::json!([WINDOW]));
        // The system menu is the app's own command (title_bar.rs).
        let permissions = capability["permissions"].as_array().unwrap();
        assert!(permissions.contains(&serde_json::json!("allow-show-system-menu")));
        // Each is in the description, with its reason.
        let description = capability["description"].as_str().unwrap();
        for permission in core.iter().chain(&["allow-show-system-menu"]) {
            let name = permission.trim_start_matches("core:window:");
            assert!(description.contains(name), "{name} isn't described");
        }
    }

    #[test]
    fn only_windows_loses_its_system_title_bar() {
        // tauri.conf.json leaves the window decorated: macOS and Linux keep
        // their system title bar. Windows takes it off in `make`.
        let config = config();
        assert_ne!(config["app"]["windows"][0]["decorations"], false);
        let windows: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        assert!(windows.get("app").is_none());
    }
}
