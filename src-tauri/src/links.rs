use std::collections::{HashSet, VecDeque};
use std::fmt::Write;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::PageLoadEvent;
use tauri::{Runtime, Url};

// Links.
//
// Ctrl+click (Cmd+click on macOS) on a link opens it in the system's
// browser or mail app, and nothing ever navigates the app's webview: a
// navigation would throw away every tab's unsaved text. There is no
// command for it, and no permission: the webview asks by navigating its
// window (src/host.ts, `openLink`), and this file's guard, which sees
// every navigation of the app's webviews before anything loads, refuses it
// and opens the link itself.
//
// The webview doesn't navigate to the link, but to an address of the
// app's own that names it: the app's page, with the link percent-encoded
// as its one query, `/?open-link=<link>` (`asked`). Tauri lets a navigation
// to a URL the `url` crate can't parse go ahead without asking the guard
// (below), and a document's link may be one: the app's own address always
// parses, whatever the link in it.
//
// The guard (`guard`) is a plugin of the app's own, registered in main.rs,
// whose `on_navigation` Tauri calls for every navigation of every webview
// the app has, the one window's from tauri.conf.json included, so that
// window's config doesn't change. What it does with one is `decide`'s, a
// pure function of the URL, the app's own origins (`Origins`) and whether
// the webview's page has started:
// - An address of the app's that asks for a link never loads. If the link
//   is a web or email link (`link_to_open`), Rust opens it, at most `OPENS`
//   a second (`Limit`), dropping the rest, so that a page that somehow
//   navigated in a loop couldn't open a stream of browser tabs. What is
//   opened is the `url` crate's serialisation of it, made stricter
//   (`rfc3986`), never the text the webview gave.
// - The app's own pages load: the origin Tauri serves the frontend from,
//   and in a build run by `tauri dev`, the dev server (`Origins::new`);
//   but only until the app's page has started in that webview (`Guard`,
//   `on_page_load`). After that, nothing loads, not even the app's own
//   page again: a reload (F5 in WebView2, Reload in WebKitGTK's menu) would
//   throw away every tab's unsaved text as surely as leaving the app. The
//   one exception is the dev server's page in a build run by `tauri dev`,
//   which Vite reloads when it can't swap a changed module in.
// - Everything else is refused, and opens nothing, a web link too: the
//   app never navigates to one, so no Ctrl+click asked for it. The webview
//   never leaves the app.
//
// What reaches the guard (tauri 2.12.5 and wry 0.57.1, read from source):
// - Tauri composes the handler in `WebviewManager::prepare_pending_webview`
//   (src/manager/webview.rs): a webview's own handler, which the window
//   has none of, then every plugin's `on_navigation`, refusing at the first
//   that refuses. The plugins are asked once the webview is in the app's
//   list of webviews, which it joins as it is made; a navigation before
//   then goes ahead unasked. On WebKitGTK the navigation to the first page
//   is asked (seen in a debug build with the frontend built in, under
//   Xvfb): it loads, as the app's page hasn't started yet. A reload and
//   the navigations that page then made to ask for links were refused, and
//   no second page started.
// - tauri-runtime-wry 2.12.3 (src/lib.rs, `create_webview`) parses the URL
//   wry gives it with the `url` crate first, and lets through, without
//   asking any handler, a URL that doesn't parse (`.unwrap_or(true)`).
//   Chromium and WebKit take web addresses the `url` crate doesn't: a host
//   with an `xn--` label that isn't valid punycode (`http://xn--zz/`),
//   which both take as it is, and in Chromium a host with a space in it,
//   which it spells `http://a%20b/`. So nothing in the app may navigate to
//   an address a document chose, and nothing does:
//   - The app's code navigates only to ask for a link (src/host.ts,
//     `openLink`), to the app's own origin with the link encoded
//     (`encodeURIComponent`) in the query, which leaves nothing in it for
//     a parser to trip on. A link the `url` crate can't parse is refused
//     here, and opens nothing.
//   - A document runs no script and draws no `<a>`, form or frame.
//   - A link dropped on the window, which a browser loads where the page
//     doesn't take the drop, is taken and dropped by the page
//     (src/host.ts, `refuseDrops`), so it never navigates, whether it
//     parses or not.
//   A new command to open links in place of navigating wouldn't close
//   this path: it is Tauri's, for any navigation.
// - WebView2 (wry src/webview2/mod.rs): `NavigationStarting`, which is
//   raised for every navigation of the top-level document, the page's own
//   (`location.assign`) and a reload included, before it commits, and
//   which wry cancels (`SetCancel(true)`) when the handler refuses. (A GET
//   request may already be on its way while the handler decides, as
//   Microsoft's docs for `put_Cancel` say; nothing of it loads, and for
//   the app's own address, which is all the app navigates to, it goes no
//   further than Tauri's own handler for the app's pages.) A `mailto:`
//   navigation, which the app never makes, is one like any other until it
//   starts: WebView2 hands an external scheme to the OS
//   (`LaunchingExternalUriScheme`) only for a navigation that
//   `NavigationStarting` let go. A cancelled navigation leaves the page
//   as it was: it never commits, so nothing unloads and nothing reloads.
//   Chromium may run a page's `beforeunload` handlers before it asks. The
//   app's has Rust keep each tab's text (src/document.ts, src/keep.ts,
//   `Keeper.leave()`), and asks nothing, so a page whose reload is refused
//   goes on as it was.
// - WKWebView (wry src/wkwebview/navigation.rs, `navigation_policy`):
//   `webView:decidePolicyForNavigationAction:decisionHandler:`, asked for
//   every navigation, of any frame, before it starts, which wry answers
//   `Cancel` when the handler refuses. WKWebView opens no external app for
//   a scheme it doesn't load (`mailto:` included) by itself: that is the
//   delegate's to do, and this one refuses it.
// - WebKitGTK (wry src/webkitgtk/mod.rs): the `decide-policy` signal for a
//   navigation action, of any frame, before it starts, which wry answers
//   `webkit_policy_decision_ignore` when the handler refuses. WebKitGTK
//   launches nothing for a scheme it doesn't load either.
// - New windows (`window.open`, a link's `target`). The window has no
//   handler for them (`WebviewBuilder::on_new_window`, and Tauri 2.12.5 has
//   no plugin hook for them), so wry's default holds: WebView2 marks every
//   new-window request handled and opens nothing (`NewWindowRequested`,
//   `args.SetHandled(true)`); WKWebView's UI delegate, with no handler,
//   gives no webview for one (`createWebView…`), and WKWebView asks the
//   guard about its navigation first, with no frame to load in; and
//   WebKitGTK decides a new-window action by its own default (wry answers
//   only navigation actions), which then asks for a webview through the
//   `create` signal, which has no handler, so none is made. Nothing in the
//   app opens one: the editor draws links as text, not as `<a>`.
// - PDF export and Print… (pdf.rs) print the main webview's own page, as
//   it is: no other webview, and no navigation.
//
// Opening (`open_outside`): the `open` crate (5.4.5, MIT), with its
// `shellexecute-on-windows` feature, called on a thread of its own so the
// main thread never waits for a browser to start.
// - Windows: `ShellExecuteExW`, with the link as `lpFile`, one wide
//   string, no verb (the scheme's default) and no parameters, which hands
//   it to the handler the user registered for http, https or mailto. No
//   shell, no `cmd`, and no PowerShell (the crate's default without that
//   feature) reads it. The thread initialises COM first, single-threaded
//   with OLE1 DDE off, as Microsoft asks of a caller of `ShellExecuteEx`,
//   whose handlers may be COM ones. The crate first looks the link up as a
//   path (`std::fs::metadata`), relative to the app's working folder, and
//   if that is a folder, opens it in Explorer instead
//   (`SHOpenFolderAndSelectItems`), which shows the folder and runs
//   nothing. `http://…`, `https://…` and `mailto:…` are relative paths
//   with a `:` in them, which NTFS reads as a named stream (`mailto:a@b.c`
//   is the stream `a@b.c` of `mailto`), so only a folder in the working
//   folder named for the scheme, with such a stream, could be taken for
//   one. Whether `metadata` calls a folder's stream a folder isn't checked
//   on Windows. Anything else goes on to `ShellExecuteExW`.
// - macOS: `/usr/bin/open -- <link>`, the link one argument after `--`.
// - Linux: `xdg-open <link>`, then, if that isn't there or fails, `gio
//   open`, `gnome-open`, `kde-open6`, `kde-open5` and `kde-open`, each with
//   the link as one argument (none starts with `-`, which the crate guards
//   against too), through `std::process::Command`, which runs the program
//   itself. Under WSL, PowerShell's `Start-Process` with the link in an
//   environment variable, read as data (the crate's src/wsl.rs and
//   powershell.ps1). None of them goes through a shell that reads the
//   link.
//
// Tests replace the opener (`Guard::open`), so no test opens a browser.

/// The longest link opened, in bytes of its serialisation.
pub(crate) const MAX_LINK: usize = 8 * 1024;

/// How many links may open in any one second (`Limit`).
const OPENS: usize = 2;
const SECOND: Duration = Duration::from_secs(1);

/// What the guard does with a navigation (`decide`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Navigation {
    /// One of the app's own pages: it loads.
    Load,
    /// It is refused, and nothing opens.
    Refuse,
    /// It is refused, and this link, a web or email address the app's page
    /// asked for, opens in the system's browser or mail app.
    Open(String),
}

/// Where the app's own pages are (`decide`).
pub(crate) struct Origins {
    /// The origin Tauri serves the frontend from.
    own: Url,
    /// The dev server's, in a build run by `tauri dev` only.
    dev: Option<Url>,
}

impl Origins {
    /// The app's own origins: the one Tauri serves the frontend from
    /// (tauri 2.12.5, src/protocol/mod.rs, `origin`, and
    /// src/manager/mod.rs, `get_app_url`), which is `tauri://localhost` on
    /// macOS and Linux and `http://tauri.localhost` on Windows, or
    /// `https://tauri.localhost` for a window with `useHttpsScheme`, which
    /// this app's hasn't; and `dev_url`, the dev server (`build.devUrl`),
    /// only if `dev`, which main.rs sets only in a debug build run by
    /// `tauri dev` (`tauri::is_dev()`), the only build Tauri loads it in.
    pub(crate) fn new(dev_url: Option<&Url>, https: bool, dev: bool) -> Self {
        let own = if cfg!(windows) {
            if https {
                "https://tauri.localhost/"
            } else {
                "http://tauri.localhost/"
            }
        } else {
            "tauri://localhost/"
        };
        Origins {
            own: Url::parse(own).expect("the app's own origin is a URL"),
            dev: dev_url.filter(|_| dev).cloned(),
        }
    }

    /// Whether `url` is on one of the app's own origins.
    fn has(&self, url: &Url) -> bool {
        same_origin(&self.own, url) || self.is_dev(url)
    }

    /// Whether `url` is on the dev server, in a build run by `tauri dev`.
    fn is_dev(&self, url: &Url) -> bool {
        self.dev.as_ref().is_some_and(|dev| same_origin(dev, url))
    }
}

/// Whether `a` and `b` have the same scheme, host and port. Compared by
/// parts, as `Url::origin` is opaque for a scheme the URL standard doesn't
/// know, such as `tauri:`.
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

/// The name of the query that asks for a link (`asked`; src/host.ts,
/// `OPEN_LINK`).
const OPEN_LINK: &str = "open-link";

/// What the guard does with a navigation to `text`, a URL as the webview
/// gives it (`Navigation`), in a webview whose page has `started` or not.
/// Only an address on the app's own origins (`Origins`) does anything but
/// get refused:
/// - One that asks for a link (`asked`) never loads, and the link opens if
///   it is a web or email link (`link_to_open`).
/// - Any other loads, but only before the app's page has started: after
///   that it would reload the app, and is refused. The dev server's page
///   may reload, in a build run by `tauri dev`, as Vite needs.
///
/// A URL with a control character, or that the `url` crate can't parse,
/// is refused.
pub(crate) fn decide(text: &str, origins: &Origins, started: bool) -> Navigation {
    let Some(url) = parse(text) else {
        return Navigation::Refuse;
    };
    if !origins.has(&url) {
        return Navigation::Refuse;
    }
    if let Some(link) = asked(&url) {
        return match parse(&link).as_ref().and_then(link_to_open) {
            Some(link) => Navigation::Open(link),
            None => Navigation::Refuse,
        };
    }
    if started && !origins.is_dev(&url) {
        Navigation::Refuse
    } else {
        Navigation::Load
    }
}

/// `text` as a URL, if it has no control character, anywhere, and the
/// `url` crate can parse it. Checked before parsing, which drops a tab or
/// a line break anywhere in a URL, and a control character at either end.
fn parse(text: &str) -> Option<Url> {
    if text.chars().any(char::is_control) {
        return None;
    }
    Url::parse(text).ok()
}

/// The link `url`, an address of the app's own, asks Rust to open, if it
/// asks for one: the app's page (`/`) with one query, `open-link`, whose
/// value is the link, percent-encoded (src/host.ts, `openLink`, which
/// encodes it with `encodeURIComponent`). The link is given as the query
/// decodes, a control character that was encoded in it included, for
/// `decide` to refuse.
fn asked(url: &Url) -> Option<String> {
    if url.path() != "/" {
        return None;
    }
    let mut queries = url.query_pairs();
    let (name, link) = queries.next()?;
    (name == OPEN_LINK && queries.next().is_none()).then(|| link.into_owned())
}

/// The link `url` opens outside the app, if it is one that may: `http:` or
/// `https:` with a host, or `mailto:` with none; with no user name or
/// password; and no longer than `MAX_LINK`. Every other scheme is refused:
/// `file:`, `javascript:`, `data:`, `blob:`, a Windows drive's (`c:`),
/// `ms-settings:`, `search-ms:` and every custom scheme. A Windows or UNC
/// path is no URL with a host of either scheme (`\\host\share` doesn't
/// parse; `file://host/share` is `file:`).
///
/// What is opened is the `url` crate's serialisation, with each character
/// RFC 3986 doesn't allow in a URI percent-encoded (`rfc3986`), never the
/// text the URL was parsed from.
fn link_to_open(url: &Url) -> Option<String> {
    let allowed = match url.scheme() {
        "http" | "https" => url.host_str().is_some_and(|host| !host.is_empty()),
        "mailto" => !url.has_host(),
        _ => false,
    };
    if !allowed || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let link = rfc3986(url.as_str());
    (link.len() <= MAX_LINK).then_some(link)
}

/// `serialised`, a URL as the `url` crate serialises it, with each
/// character RFC 3986 doesn't allow in a URI percent-encoded. The `url`
/// crate's serialisation is ASCII, with its controls encoded, and it
/// encodes a space, `"`, `<` and `>` wherever a web address has them; but
/// in the address of a `mailto:` (an opaque path) it keeps those as they
/// are, and in a query or a fragment it keeps `\`, `^`, `` ` ``, `{`, `|`
/// and `}`. A handler's command line that puts the link in quotes, as
/// Windows protocol handlers' do (`"%1"`), could then read a `"` and a
/// space in it as the end of that argument and the start of another. With
/// them encoded, the link is one word, read the same by any handler.
fn rfc3986(serialised: &str) -> String {
    let mut link = String::with_capacity(serialised.len());
    for c in serialised.chars() {
        let uri = c.is_ascii_alphanumeric() || "-._~:/?#[]@!$&'()*+,;=%".contains(c);
        if uri {
            link.push(c);
        } else {
            let mut bytes = [0; 4];
            for byte in c.encode_utf8(&mut bytes).bytes() {
                let _ = write!(link, "%{byte:02X}");
            }
        }
    }
    link
}

/// How many links have opened in the last second: at most `OPENS`, and a
/// link past that is dropped, not kept for later.
#[derive(Default)]
struct Limit {
    /// When each of the last links opened, oldest first, within a second.
    recent: VecDeque<Instant>,
}

impl Limit {
    /// Whether a link may open `now`, which then counts it.
    fn allow(&mut self, now: Instant) -> bool {
        while self
            .recent
            .front()
            .is_some_and(|&opened| now.saturating_duration_since(opened) >= SECOND)
        {
            self.recent.pop_front();
        }
        if self.recent.len() >= OPENS {
            return false;
        }
        self.recent.push_back(now);
        true
    }
}

/// Opens a link outside the app.
type Opener = Box<dyn Fn(&str) + Send + Sync>;

/// The guard's state: the app's own origins, the webviews whose page has
/// started, the links opened lately, and what opens one, which tests
/// replace.
struct Guard {
    origins: Origins,
    /// The labels of the webviews in which one of the app's own pages has
    /// started (`page_started`): none of them loads anything again.
    started: Mutex<HashSet<String>>,
    limit: Mutex<Limit>,
    open: Opener,
}

impl Guard {
    fn new(origins: Origins, open: Opener) -> Self {
        Guard {
            origins,
            started: Mutex::default(),
            limit: Mutex::default(),
            open,
        }
    }

    /// Whether the navigation to `text` in the webview `label` goes ahead,
    /// at `now`: only to one of the app's own pages, before one has started
    /// there (`decide`). A web or email link the navigation asks for opens
    /// outside the app, if no more than `OPENS` have in the last second.
    fn navigate(&self, label: &str, text: &str, now: Instant) -> bool {
        // A poisoned lock counts as started: nothing more loads.
        let started = self
            .started
            .lock()
            .map_or(true, |started| started.contains(label));
        match decide(text, &self.origins, started) {
            Navigation::Load => true,
            Navigation::Refuse => false,
            Navigation::Open(link) => {
                // A poisoned lock opens nothing more.
                if self.limit.lock().is_ok_and(|mut limit| limit.allow(now)) {
                    (self.open)(&link);
                }
                false
            }
        }
    }

    /// A page has started loading in the webview `label`, at `url`: its
    /// navigation has been let through and has committed (wry raises it on
    /// WebView2's `ContentLoading`, WebKitGTK's `Committed` and WKWebView's
    /// `didCommitNavigation`), after the guard decided. If it is one of
    /// the app's own pages, the app is up there, and nothing loads again.
    /// Counted by the page that started, so that a blank page a webview
    /// might show first can't keep the app's from loading.
    fn page_started(&self, label: &str, url: &Url) {
        if self.origins.has(url)
            && let Ok(mut started) = self.started.lock()
        {
            started.insert(label.to_owned());
        }
    }
}

/// The guard, as a plugin for main.rs to register ("Links", above).
pub(crate) fn guard<R: Runtime>(origins: Origins) -> TauriPlugin<R> {
    let guard = Arc::new(Guard::new(origins, Box::new(open_outside)));
    let started = guard.clone();
    Builder::new("navigation-guard")
        .on_navigation(move |webview, url| {
            guard.navigate(webview.label(), url.as_str(), Instant::now())
        })
        .on_page_load(move |webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                started.page_started(webview.label(), payload.url());
            }
        })
        .build()
}

/// Open `link`, a web or email address `link_to_open` gave, in the
/// system's browser or mail app ("Opening", above), on a thread of its
/// own. Whether it opened isn't told: nothing in the app waits for it.
fn open_outside(link: &str) {
    let link = link.to_owned();
    std::thread::spawn(move || {
        #[cfg(windows)]
        let _apartment = com::Apartment::enter();
        let _ = open::that_detached(&link);
    });
}

#[cfg(windows)]
mod com {
    use windows::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };

    /// COM on this thread, single-threaded with OLE1 DDE off, as
    /// `ShellExecuteEx` asks, until it is dropped.
    pub(super) struct Apartment(bool);

    impl Apartment {
        pub(super) fn enter() -> Self {
            // SAFETY: called once on a thread that has no COM yet, and
            // matched by CoUninitialize in drop if it succeeded.
            let entered = unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).is_ok()
            };
            Apartment(entered)
        }
    }

    impl Drop for Apartment {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: matches the CoInitializeEx that succeeded above.
                unsafe { CoUninitialize() };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// The app's origins in a release build: no dev server, whatever the
    /// config says.
    fn release() -> Origins {
        let dev = Url::parse("http://localhost:1420").unwrap();
        Origins::new(Some(&dev), false, false)
    }

    /// The app's origins as `tauri dev` runs it.
    fn dev() -> Origins {
        let dev = Url::parse("http://localhost:1420").unwrap();
        Origins::new(Some(&dev), false, true)
    }

    /// The origin Tauri serves the frontend from on this platform.
    const OWN: &str = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };

    /// The address the webview navigates to, to ask for `link`, on
    /// `origin`: src/host.ts's `OPEN_LINK` and JavaScript's
    /// `encodeURIComponent`, which keeps ASCII letters and digits and
    /// `-_.!~*'()` and percent-encodes every other character's UTF-8.
    fn request_on(origin: &str, link: &str) -> String {
        let mut request = format!("{origin}/?open-link=");
        for byte in link.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                request.push(char::from(byte));
            } else {
                write!(request, "%{byte:02X}").unwrap();
            }
        }
        request
    }

    /// `request_on` the app's own origin.
    fn request(link: &str) -> String {
        request_on(OWN, link)
    }

    /// What the guard does when the app's page, which has started, asks
    /// for `link`, in a release build.
    fn ask(link: &str) -> Navigation {
        decide(&request(link), &release(), true)
    }

    #[test]
    fn the_request_is_the_one_the_webview_makes() {
        // The same address e2e/links.spec.ts sees the window navigate to.
        assert_eq!(
            request_on("http://localhost:1420", "https://example.com/web?a=1&b=2#f"),
            "http://localhost:1420/?open-link=https%3A%2F%2Fexample.com%2Fweb%3Fa%3D1%26b%3D2%23f"
        );
    }

    #[test]
    fn whatever_the_link_the_address_that_asks_for_it_parses_and_gives_it_back() {
        // Tauri shows the guard only a navigation it can parse, so the
        // address must parse whatever a document's link is, and the guard
        // must get the link as it was.
        let mut links: Vec<String> = (0..0x250)
            .filter_map(char::from_u32)
            .map(|c| format!("a{c}b"))
            .collect();
        links.push(links.concat());
        links.extend(
            [
                "",
                "%",
                "%zz",
                "%00",
                "%E0%A4%A",
                "+",
                " ",
                "a+b c",
                "&open-link=x",
                "=&=",
                "#",
                "?",
                "/",
                "\\\\server\\share",
                "http://a%20b/",
                "http://a b/",
                "http://xn--zz/",
                "http://[::1/",
                "https://exa\nmple.com/\t",
                "\u{feff}\u{202e}\u{10ffff}",
                "https://bücher.de/ü?ü#ü",
            ]
            .map(String::from),
        );
        for link in &links {
            for origin in [OWN, "tauri://localhost", "http://tauri.localhost"] {
                let asks = request_on(origin, link);
                assert!(asks.is_ascii() && !asks.chars().any(char::is_control));
                let url = Url::parse(&asks).unwrap_or_else(|_| panic!("{link:?}: {asks}"));
                assert_eq!(asked(&url).as_deref(), Some(link.as_str()), "{asks}");
                // As Tauri gives it to the guard: serialised again.
                let again = Url::parse(url.as_str()).unwrap();
                assert_eq!(asked(&again).as_deref(), Some(link.as_str()), "{asks}");
            }
            // And it never loads.
            for started in [false, true] {
                assert_ne!(
                    decide(&request(link), &release(), started),
                    Navigation::Load,
                    "{link:?}"
                );
            }
        }
    }

    #[test]
    fn the_apps_own_pages_load() {
        for origins in [release(), dev()] {
            for path in ["", "/", "/index.html", "/index.html?x#y", "/assets/a.js"] {
                let url = format!("{OWN}{path}");
                assert_eq!(decide(&url, &origins, false), Navigation::Load, "{url}");
            }
        }
        // The other platforms' origin isn't this one's (Tauri's own tests,
        // src/manager/mod.rs, `get_app_url`), nor is the https origin,
        // which is only for a window with `useHttpsScheme`: then the http
        // one isn't the app's.
        let https = Origins::new(None, true, false);
        if cfg!(windows) {
            assert_eq!(
                decide("tauri://localhost/", &release(), false),
                Navigation::Refuse
            );
            assert_eq!(
                decide("https://tauri.localhost/", &release(), false),
                Navigation::Refuse
            );
            assert_eq!(
                decide("https://tauri.localhost/", &https, false),
                Navigation::Load
            );
            assert_eq!(
                decide("http://tauri.localhost/", &https, false),
                Navigation::Refuse
            );
        } else {
            assert_eq!(
                decide("http://tauri.localhost/", &release(), false),
                Navigation::Refuse
            );
            assert_eq!(
                decide("tauri://localhost/", &https, false),
                Navigation::Load
            );
        }
        // Another host or port isn't the app's, nor are the asset
        // protocol's and the IPC's origins, which the page fetches from and
        // never navigates to.
        for url in [
            "tauri://localhost.evil/",
            "tauri://evil/",
            "tauri://localhost:1/",
            "http://tauri.localhost:8080/",
            "http://tauri.localhost.evil/",
            "asset://localhost/etc/a.png",
            "http://asset.localhost/a.png",
            "ipc://localhost/",
            "http://ipc.localhost/",
            "about:blank",
            "about:srcdoc",
        ] {
            for started in [false, true] {
                assert_eq!(
                    decide(url, &release(), started),
                    Navigation::Refuse,
                    "{url}"
                );
                assert_eq!(decide(url, &dev(), started), Navigation::Refuse, "{url}");
            }
        }
    }

    #[test]
    fn the_dev_server_loads_only_in_a_dev_build() {
        for url in [
            "http://localhost:1420/",
            "http://localhost:1420/src/main.tsx",
        ] {
            assert_eq!(decide(url, &dev(), false), Navigation::Load, "{url}");
            // Vite reloads its page when it can't swap a module in.
            assert_eq!(decide(url, &dev(), true), Navigation::Load, "{url}");
            // A release build refuses it, and opens nothing.
            for started in [false, true] {
                assert_eq!(
                    decide(url, &release(), started),
                    Navigation::Refuse,
                    "{url}"
                );
            }
        }
        // Another port, scheme or host isn't the dev server.
        for url in [
            "http://localhost:1421/",
            "https://localhost:1420/",
            "http://127.0.0.1:1420/",
        ] {
            for started in [false, true] {
                assert_eq!(decide(url, &dev(), started), Navigation::Refuse, "{url}");
            }
        }
        // With no devUrl, `dev` adds nothing.
        assert!(Origins::new(None, false, true).dev.is_none());
        assert!(release().dev.is_none());
        // The dev server's page asks for links as the built one does, and
        // only in a dev build.
        let asks = request_on("http://localhost:1420", "https://example.com/");
        for started in [false, true] {
            assert_eq!(
                decide(&asks, &dev(), started),
                Navigation::Open("https://example.com/".into())
            );
            assert_eq!(decide(&asks, &release(), started), Navigation::Refuse);
        }
    }

    #[test]
    fn once_the_apps_page_has_started_nothing_loads_again() {
        // A reload would replace the editor and lose every tab's unsaved
        // text: refused, and opened nowhere. In a dev build too, where
        // only the dev server's page reloads.
        for origins in [release(), dev()] {
            for path in [
                "",
                "/",
                "/index.html",
                "/?reload",
                "/?open-link",
                "/?open-links=https%3A%2F%2Fexample.com%2F",
                "/?open-link=https%3A%2F%2Fexample.com%2F&more=1",
                "/?more=1&open-link=https%3A%2F%2Fexample.com%2F",
                "/index.html?open-link=https%3A%2F%2Fexample.com%2F",
                "/#?open-link=https%3A%2F%2Fexample.com%2F",
            ] {
                let url = format!("{OWN}{path}");
                assert_eq!(decide(&url, &origins, true), Navigation::Refuse, "{url}");
            }
        }
    }

    #[test]
    fn no_navigation_to_a_link_itself_goes_ahead_or_opens_it() {
        // The app never navigates to a link, only to its own address that
        // asks for one, so no Ctrl+click made a navigation to a link: a
        // link dropped on the window, say.
        for url in [
            "https://example.com/",
            "http://example.com/a?b#c",
            "mailto:a@example.com",
            "http://tauri.localhost.example/",
            "javascript:alert(1)",
            "file:///etc/passwd",
        ] {
            for origins in [release(), dev()] {
                for started in [false, true] {
                    assert_eq!(decide(url, &origins, started), Navigation::Refuse, "{url}");
                }
            }
        }
        // Nor does one that asks for a link on an origin that isn't the
        // app's.
        for origin in [
            "https://example.com",
            "tauri://localhost.evil",
            "http://tauri.localhost:8080",
            "http://localhost:1420",
        ] {
            let asks = request_on(origin, "https://example.com/");
            for started in [false, true] {
                assert_eq!(
                    decide(&asks, &release(), started),
                    Navigation::Refuse,
                    "{asks}"
                );
            }
        }
    }

    #[test]
    fn a_link_the_app_asks_for_never_loads_and_opens_as_the_url_crate_serialises_it() {
        let cases = [
            ("https://example.com", "https://example.com/"),
            (
                "http://example.com/a b?q=1&r=\"2\"#f",
                "http://example.com/a%20b?q=1&r=%222%22#f",
            ),
            ("HTTPS://EXAMPLE.COM/Path", "https://example.com/Path"),
            ("https://bücher.de/", "https://xn--bcher-kva.de/"),
            ("https://xn--bcher-kva.de/", "https://xn--bcher-kva.de/"),
            ("http://127.0.0.1:8080/x", "http://127.0.0.1:8080/x"),
            ("http://[::1]/", "http://[::1]/"),
            (
                "https://example.com/?a=|^`{}\\",
                "https://example.com/?a=%7C%5E%60%7B%7D%5C",
            ),
            // What the query's own syntax would read: kept as the link has
            // them.
            (
                "https://example.com/a+b?c=d&e=f%26g+h#i=j&k",
                "https://example.com/a+b?c=d&e=f%26g+h#i=j&k",
            ),
            (
                "https://example.com/%41%2f%00",
                "https://example.com/%41%2f%00",
            ),
            ("mailto:a@example.com", "mailto:a@example.com"),
            (
                "MAILTO:a@example.com?subject=Hi there",
                "mailto:a@example.com?subject=Hi%20there",
            ),
            (
                "mailto:a@example.com?body=one%0Atwo",
                "mailto:a@example.com?body=one%0Atwo",
            ),
            // The address of a mailto, which the `url` crate keeps as it is.
            ("mailto:a b\"c@example.com", "mailto:a%20b%22c@example.com"),
            (
                "mailto:\" /m \"x@example.com",
                "mailto:%22%20/m%20%22x@example.com",
            ),
            ("mailto:o'brien@example.com", "mailto:o'brien@example.com"),
            // Spaces at the ends, which the URL standard drops.
            (" https://example.com ", "https://example.com/"),
            // A link to the app's own origin, or the dev server's, is a
            // web link like any other: it opens outside, and the app's
            // window goes nowhere.
            (
                "http://tauri.localhost/?reload",
                "http://tauri.localhost/?reload",
            ),
            ("http://localhost:1420/", "http://localhost:1420/"),
        ];
        for (text, link) in cases {
            for origins in [release(), dev()] {
                // Before the page has started too: an address that asks
                // for a link is never a page to load.
                for started in [false, true] {
                    assert_eq!(
                        decide(&request(text), &origins, started),
                        Navigation::Open(link.into()),
                        "{text}"
                    );
                }
            }
        }
    }

    #[test]
    fn every_other_scheme_and_address_asked_for_is_refused() {
        let hostile = [
            "file:///etc/passwd",
            "file://server/share/a.md",
            "javascript:alert(1)",
            "javascript://example.com/%0Aalert(1)",
            "data:text/html,<script>alert(1)</script>",
            "blob:https://example.com/0f7f",
            "vbscript:msgbox(1)",
            "C:\\Windows\\System32\\calc.exe",
            "c:/windows/system32/calc.exe",
            "\\\\server\\share\\a.exe",
            "//server/share/a.exe",
            "ms-settings:display",
            "search-ms:query=x&crumb=location:\\\\server\\share",
            "ms-msdt:/id PCWDiagnostic",
            "tauri://localhost/",
            "tauri://localhost.example/",
            "smb://server/share",
            "ftp://example.com/",
            "ws://example.com/",
            "xmpp:a@example.com",
            "tel:+15555550100",
            "steam://run/1",
            "x-custom:anything",
            "other.md",
            "#setup",
            "/etc/passwd",
            "",
            "http:",
            "http://",
            "mailto://example.com/a",
            "http://user@example.com/",
            "http://user:pass@example.com/",
            "https://:pass@example.com/",
            // Hosts the browsers take and the `url` crate doesn't.
            "http://xn--zz/",
            "http://a%20b/",
            "http://a b/",
            "http://1.2.3.4.5/",
        ];
        let variants = |text: &str| {
            let upper = text.to_ascii_uppercase();
            let mixed: String = text
                .chars()
                .enumerate()
                .map(|(i, c)| {
                    if i % 2 == 0 {
                        c.to_ascii_uppercase()
                    } else {
                        c
                    }
                })
                .collect();
            let broken = match text.find(':') {
                Some(at) if at > 1 => format!("{}\n{}", &text[..at - 1], &text[at - 1..]),
                _ => format!("{text}\n"),
            };
            let tab = text.replacen(':', "\t:", 1);
            [
                text.to_string(),
                upper,
                mixed,
                format!(" {text}"),
                format!("\u{0}{text}"),
                broken,
                tab,
                format!("{text}\r\n"),
            ]
        };
        for text in hostile {
            for variant in variants(text) {
                assert_eq!(ask(&variant), Navigation::Refuse, "{variant:?}");
                // And as a navigation of its own.
                for started in [false, true] {
                    assert!(
                        !matches!(decide(&variant, &release(), started), Navigation::Open(_)),
                        "{variant:?}"
                    );
                }
            }
        }
        // An address that asks for a link, asked for as a link itself,
        // never loads. On Windows it is a web link like any other, and
        // opens outside the app; elsewhere `tauri:` opens nothing.
        let nested = request("https://example.com/");
        if cfg!(windows) {
            assert_eq!(ask(&nested), Navigation::Open(nested.clone()));
        } else {
            assert_eq!(ask(&nested), Navigation::Refuse);
        }
        // With an IDN host.
        for text in [
            "file://bücher.de/a",
            "javascript://bücher.de/%0Aalert(1)",
            "ftp://bücher.de/",
            "http://user@bücher.de/",
            "smb://xn--bcher-kva.de/share",
        ] {
            assert_eq!(ask(text), Navigation::Refuse, "{text}");
        }
        // A control character anywhere, even where the URL standard would
        // drop it: the query gives the link as the document had it.
        for text in [
            "https://exa\nmple.com/",
            "https://example.com/a\tb",
            "https://example.com/\t",
            "https://example.com/\u{7f}",
            "https://example.com/\u{85}",
            "\u{0}https://example.com/",
            "mailto:a@example.com\r",
        ] {
            assert_eq!(ask(text), Navigation::Refuse, "{text:?}");
        }
        // One in the navigation itself, where nothing encoded it.
        for url in [
            format!("{OWN}/?open-link=https%3A%2F%2Fexample.com%2F\t"),
            format!("{OWN}/?open-link=https%3A%2F%2Fexa\nmple.com%2F"),
            format!("\u{0}{OWN}/"),
        ] {
            for started in [false, true] {
                assert_eq!(
                    decide(&url, &release(), started),
                    Navigation::Refuse,
                    "{url:?}"
                );
            }
        }
        // Bytes that aren't UTF-8 decode to U+FFFD, in a host no URL has.
        assert_eq!(
            decide(
                &format!("{OWN}/?open-link=https%3A%2F%2Fexa%FFmple.com%2F"),
                &release(),
                true
            ),
            Navigation::Refuse
        );
    }

    #[test]
    fn a_link_longer_than_8_kb_is_refused() {
        let base = "https://example.com/";
        let longest = format!("{base}{}", "a".repeat(MAX_LINK - base.len()));
        assert_eq!(ask(&longest), Navigation::Open(longest.clone()));
        let longer = format!("{longest}a");
        assert_eq!(ask(&longer), Navigation::Refuse);
        // Counted once encoded: 2,800 spaces are 8,400 bytes as `%20`.
        let spaces = format!("mailto:{}@example.com", " ".repeat(2800));
        assert_eq!(ask(&spaces), Navigation::Refuse);
    }

    /// A guard that records what it would open, opening nothing.
    fn recording() -> (Guard, Arc<Mutex<Vec<String>>>) {
        let opened = Arc::new(Mutex::new(Vec::new()));
        let record = opened.clone();
        let guard = Guard::new(
            release(),
            Box::new(move |link| record.lock().unwrap().push(link.to_owned())),
        );
        (guard, opened)
    }

    #[test]
    fn only_a_web_or_email_link_asked_for_is_opened_and_nothing_navigates() {
        let (guard, opened) = recording();
        let start = Instant::now();
        let later = |ms| start + Duration::from_millis(ms);
        assert!(guard.navigate("main", &format!("{OWN}/index.html"), later(0)));
        guard.page_started("main", &Url::parse(&format!("{OWN}/index.html")).unwrap());
        assert!(!guard.navigate("main", "javascript:alert(1)", later(0)));
        assert!(!guard.navigate("main", "file:///etc/passwd", later(0)));
        assert!(!guard.navigate("main", &request("file:///etc/passwd"), later(0)));
        // A navigation to a link itself opens nothing.
        assert!(!guard.navigate("main", "https://example.com/dropped", later(0)));
        assert!(!guard.navigate("main", "mailto:dropped@example.com", later(0)));
        assert!(opened.lock().unwrap().is_empty());
        assert!(!guard.navigate("main", &request("https://example.com/a"), later(2000)));
        assert!(!guard.navigate("main", &request("mailto:a@example.com"), later(4000)));
        assert_eq!(
            *opened.lock().unwrap(),
            ["https://example.com/a", "mailto:a@example.com"]
        );
    }

    #[test]
    fn the_apps_page_loads_until_it_has_started_in_that_webview() {
        let (guard, opened) = recording();
        let now = Instant::now();
        let own = Url::parse(&format!("{OWN}/")).unwrap();
        assert!(guard.navigate("main", &format!("{OWN}/"), now));
        // A page that isn't the app's starting first changes nothing.
        guard.page_started("main", &Url::parse("about:blank").unwrap());
        assert!(guard.navigate("main", &format!("{OWN}/"), now));
        // Asking for a link never loads, even before the page has started.
        assert!(!guard.navigate("main", &request("https://example.com/early"), now));
        guard.page_started("main", &own);
        for path in ["/", "/index.html", "/?reload"] {
            assert!(!guard.navigate("main", &format!("{OWN}{path}"), now));
        }
        // Another webview's first page still loads, there only.
        assert!(guard.navigate("other", &format!("{OWN}/"), now));
        guard.page_started("other", &own);
        assert!(!guard.navigate("other", &format!("{OWN}/"), now));
        // Refusing the app's own page opens nothing; a link still opens.
        assert!(!guard.navigate("main", &request("https://example.com/"), now));
        assert_eq!(
            *opened.lock().unwrap(),
            ["https://example.com/early", "https://example.com/"]
        );
    }

    #[test]
    fn at_most_two_links_open_in_any_second_and_the_rest_are_dropped() {
        let (guard, opened) = recording();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let ask = |n: u32| request(&format!("https://example.com/{n}"));
        for (ms, n) in [(0, 1), (10, 2), (20, 3), (500, 4), (999, 5)] {
            assert!(!guard.navigate("main", &ask(n), at(ms)));
        }
        // A second after the first, one more may open; then another a
        // second after the second.
        for (ms, n) in [(1000, 6), (1005, 7), (1010, 8), (1500, 9)] {
            assert!(!guard.navigate("main", &ask(n), at(ms)));
        }
        // A navigation that is refused without opening doesn't count.
        assert!(!guard.navigate("main", &request("javascript:alert(1)"), at(2600)));
        assert!(!guard.navigate("main", "https://example.com/dropped", at(2600)));
        for (ms, n) in [(2600, 10), (2601, 11), (2602, 12)] {
            assert!(!guard.navigate("main", &ask(n), at(ms)));
        }
        let links: Vec<String> = [1, 2, 6, 8, 10, 11]
            .iter()
            .map(|n| format!("https://example.com/{n}"))
            .collect();
        assert_eq!(*opened.lock().unwrap(), links);
        // The app's own pages are never limited.
        for _ in 0..10 {
            assert!(guard.navigate("main", &format!("{OWN}/"), at(2603)));
        }
    }

    #[test]
    fn each_link_the_webview_asks_for_reaches_the_guard_and_never_loads() {
        // e2e/link-addresses.json: each link the webview was given; the
        // address src/host.ts's linkAddress() gives for it, or null for
        // one it refuses (e2e/linkAddress.spec.ts checks that, in Chromium
        // and WebKit); and `false` after an address that Rust doesn't
        // open. Tauri lets a navigation it can't parse go ahead without
        // asking the guard (tauri-runtime-wry's `create_webview`), so the
        // navigation that asks for each address must parse, whether the
        // address itself does or not.
        let cases: Vec<Vec<serde_json::Value>> =
            serde_json::from_str(include_str!("../../e2e/link-addresses.json")).unwrap();
        let (mut opened, mut refused) = (0, 0);
        for case in &cases {
            let link = case[0].as_str().unwrap();
            let Some(address) = case[1].as_str() else {
                assert_eq!(case.len(), 2, "{link:?}");
                continue;
            };
            let opens = case.get(2).is_none_or(|opens| opens.as_bool().unwrap());
            for origin in [OWN, "tauri://localhost", "http://tauri.localhost"] {
                let asks = request_on(origin, address);
                let parsed = Url::parse(&asks).unwrap_or_else(|_| panic!("{link:?}: {asks}"));
                assert_eq!(asked(&parsed).as_deref(), Some(address), "{link:?}");
            }
            let decision = ask(address);
            if opens {
                opened += 1;
                assert!(
                    matches!(decision, Navigation::Open(_)),
                    "{link:?}: {address}"
                );
            } else {
                refused += 1;
                assert!(Url::parse(address).is_err(), "{link:?}: {address}");
                assert_eq!(decision, Navigation::Refuse, "{link:?}: {address}");
            }
        }
        assert!(opened > 10 && refused > 3 && cases.len() > opened + refused);
    }

    #[test]
    fn the_capability_gives_the_webview_no_new_permission() {
        // The links need no command and no permission, so the page gains
        // no way to open anything itself: the
        // capability lists the app's own commands, with no `opener:` or
        // `shell:` permission, nor any plugin's. Its others are the title
        // bar's (window.rs and title_bar.rs), Tauri's own
        // close, minimise, maximise or restore, and whether maximised,
        // none of which navigates anywhere.
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let permissions: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|permission| permission.as_str().unwrap())
            .collect();
        let expected = [
            "core:window:allow-close",
            "core:window:allow-is-maximized",
            "core:window:allow-minimize",
            "core:window:allow-toggle-maximize",
            "allow-answer-close",
            "allow-ask-to-save",
            "allow-check-files",
            // Updates (update.rs): Rust asks its own address, and the
            // webview navigates nowhere.
            "allow-check-update",
            "allow-clear-recent-files",
            "allow-close-document",
            "allow-export-html",
            "allow-export-pdf",
            "allow-image-file",
            "allow-install-update",
            "allow-keep-unsaved",
            "allow-new-file",
            "allow-notices",
            "allow-open-file",
            "allow-open-passed",
            "allow-open-recent",
            "allow-print-export",
            "allow-recent-files",
            "allow-recovery-offers",
            "allow-reload-document",
            "allow-reopen-closed",
            "allow-resolve-recovery",
            "allow-restore-session",
            // Reveal in File Explorer (reveal.rs): the shell shows a
            // file, and the webview navigates nowhere.
            "allow-reveal-document",
            "allow-save-file",
            "allow-save-file-as",
            "allow-set-modified",
            "allow-set-tabs",
            "allow-set-window-theme",
            // The window's system menu (title_bar.rs): no navigation.
            "allow-show-system-menu",
            // A page's generation (page.rs): no navigation.
            "allow-start-page",
            "allow-update-info",
        ];
        assert_eq!(permissions, expected);
        // A plugin's permission is `plugin:permission`: none at all but
        // those four.
        for permission in &permissions[4..] {
            assert!(!permission.contains(':'), "{permission}");
        }
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        assert!(capability.get("remote").is_none());
        assert!(capability.get("webviews").is_none());
        assert!(capability.get("platforms").is_none());
    }
}
