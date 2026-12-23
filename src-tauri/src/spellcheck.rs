// Spell check on Linux, for the settings screen's Spell check.
//
// The settings screen's Spell check sets the editor's `spellcheck`
// attribute (src/editor/codemirror.ts). WebView2 and WKWebView check an
// editable element's spelling by that attribute alone. WebKitGTK, which
// Tauri uses on Linux, checks spelling only once its web context allows it
// (`webkit_web_context_set_spell_checking_enabled`), which is off until
// something turns it on, and wry 0.57.1 never does: nothing in it mentions
// spell checking. So on Linux the setting did nothing.
//
// `enable` turns it on once, as the app starts, for the window's web
// context, with the system's languages: WebKitGTK checks nothing until it
// has been given a list at least once
// (`webkit_web_context_set_spell_checking_languages`). From then on the
// attribute alone decides, as on Windows and macOS, so Off, the default,
// leaves the editor unchecked as it was, and the editor is the only
// element the app gives the attribute to.
//
// The languages are glib's for the user (`g_get_language_names`: from
// LANGUAGE, LC_ALL, LC_MESSAGES and LANG, most wanted first), as the
// `ll_CC` names enchant gives its dictionaries, without an encoding or a
// modifier, and without C and POSIX (`languages`). WebKitGTK skips one it
// has no dictionary for. If none is left, as under the C locale, it is
// given an empty list, and picks for itself: the default language if
// there is a dictionary for it, or else the first dictionary it finds.
// The dictionaries are the system's (Hunspell's, through enchant), which
// the app doesn't ship.
//
// No command, no permission and nothing for the webview: Rust reaches the
// web context through Tauri's `with_webview`, on the main thread, with
// `webkit2gtk` at the version wry already builds (Cargo.lock), so nothing
// new is compiled. Nothing here runs on Windows or macOS.
//
// Reuse check (2026-11-19): Tauri 2.12.5 and wry 0.57.1 have no spell
// check setting of their own on any platform; webkit2gtk 2.0.2's
// `WebContextExt` has the two calls, and glib 0.18.5 (re-exported by it)
// the language names. MarkText's packages/desktop is Electron, whose
// `session.setSpellCheckerLanguages` has no counterpart here.

/// Turn WebKitGTK's spell checking on for every window's web context,
/// with the system's languages. Call once, in the app's setup, after the
/// windows are made. A window whose webview can't be reached keeps the
/// webview's own default, no checking: nothing else depends on it.
#[cfg(target_os = "linux")]
pub fn enable<R: tauri::Runtime>(app: &tauri::App<R>) {
    use tauri::Manager;
    use webkit2gtk::{WebContextExt, WebViewExt};

    let names = webkit2gtk::glib::language_names();
    let languages = languages(names.iter().map(|name| name.as_str()));
    for window in app.webview_windows().into_values() {
        let languages = languages.clone();
        // Runs on the main thread, once the event loop does.
        let _ = window.with_webview(move |webview| {
            if let Some(context) = webview.inner().context() {
                let languages: Vec<&str> = languages.iter().map(String::as_str).collect();
                context.set_spell_checking_languages(&languages);
                context.set_spell_checking_enabled(true);
            }
        });
    }
}

/// The languages to check, from glib's language names, most wanted first:
/// each as `ll` or `ll_CC`, without its encoding (`.UTF-8`) or modifier
/// (`@euro`), each once, and none for the C locale.
#[cfg(any(target_os = "linux", test))]
fn languages<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut languages: Vec<String> = Vec::new();
    for name in names {
        let language = name.split(['.', '@']).next().unwrap_or_default();
        if language.is_empty() || language == "C" || language == "POSIX" {
            continue;
        }
        if !languages.iter().any(|known| known == language) {
            languages.push(language.to_owned());
        }
    }
    languages
}

#[cfg(test)]
mod tests {
    use super::languages;

    #[test]
    fn the_languages_are_the_locales_without_encoding_or_modifier_most_wanted_first() {
        // What glib gives for LANG=en_AU.UTF-8.
        assert_eq!(
            languages(["en_AU.UTF-8", "en_AU", "en.UTF-8", "en", "C"]),
            ["en_AU", "en"]
        );
        // LANGUAGE=de_DE:en_GB, with a modifier on the first.
        assert_eq!(
            languages(["de_DE@euro", "de_DE", "de@euro", "de", "en_GB", "en", "C"]),
            ["de_DE", "de", "en_GB", "en"]
        );
        // Encoding and modifier together.
        assert_eq!(
            languages(["sr_RS.UTF-8@latin", "sr_RS", "sr"]),
            ["sr_RS", "sr"]
        );
    }

    #[test]
    fn the_c_locale_gives_no_language_so_webkit_picks_its_own() {
        assert!(languages(["C.UTF-8", "C"]).is_empty());
        assert!(languages(["POSIX"]).is_empty());
        assert!(languages(Vec::<&str>::new()).is_empty());
        assert!(languages(["", ".UTF-8", "@euro"]).is_empty());
    }
}
