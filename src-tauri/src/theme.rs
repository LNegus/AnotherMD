//! The window's theme: the native title bar is drawn light
//! or dark as the app is, so it blends into the tab row under it.
//!
//! The choice (System, Light or Dark) lives in the webview, which keeps it
//! in its localStorage (src/theme.ts), so the webview tells Rust:
//! `set_window_theme`, as the app starts and whenever the choice changes.
//! It takes no path and reads or writes no file. Until the first call the
//! window is drawn as the OS says, which is what System means anyway.
//!
//! Tauri has a command of its own for this (`core:window:allow-set-theme`),
//! but the window gets no `core:window:` permission but the title bar's
//! (capabilities/main.json: close, minimise, maximise or restore, and
//! whether it is maximised): that one names its window by label, and this
//! one can only reach the window that called it.

use std::sync::Mutex;

use tauri::{State, Theme, WebviewWindow};

use crate::document::{Documents, lock};
use crate::page::Page;

/// The theme the window is told to take: light, dark, or, with `None`, the
/// OS's own, which it then follows.
fn window_theme(dark: Option<bool>) -> Option<Theme> {
    dark.map(|dark| if dark { Theme::Dark } else { Theme::Light })
}

/// Draw the calling window's frame dark (`true`) or light (`false`), or, with
/// no value, as the OS says, following it from then on.
///
/// On Linux and macOS, Tauri sets the theme for the whole app, which is this
/// one window.
///
/// Not for a page that has gone (page.rs): the page there now sets its own.
#[tauri::command]
pub async fn set_window_theme(
    window: WebviewWindow,
    page: Page,
    dark: Option<bool>,
    state: State<'_, Mutex<Documents>>,
) -> Result<(), String> {
    lock(&state)?.for_page(page)?;
    window
        .set_theme(window_theme(dark))
        .map_err(|err| format!("couldn't set the window's theme: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_choice_is_light_dark_or_the_oss_own() {
        assert_eq!(window_theme(Some(true)), Some(Theme::Dark));
        assert_eq!(window_theme(Some(false)), Some(Theme::Light));
        // System: no theme of the app's, so the window follows the OS.
        assert_eq!(window_theme(None), None);
    }
}
