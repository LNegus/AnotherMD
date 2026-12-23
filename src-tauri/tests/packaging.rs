//! What the installer and the system know the app by (tauri.conf.json),
//! checked against what must never change and against the app's own code.
//!
//! An integration test, so it adds nothing to the app's modules: the app's
//! name is read from the lines in src/document.rs, src/update.ts and
//! index.html that spell it.

use std::fs;
use std::path::Path;

/// The app's name, AnotherMD (decided on 2026-12-07).
/// It names the installer, the install folder (%LOCALAPPDATA%\AnotherMD),
/// the installed-apps entry, the Start menu entry, the program file and the
/// window, so it changes with every one of them or not at all.
const NAME: &str = "AnotherMD";

/// The app's identifier, for good. Tauri names the app's own folders after
/// it, and those hold what the user would lose if it changed:
/// - the app's local data folder (`app_local_data_dir`; on Windows
///   %LOCALAPPDATA%\com.lnegus.anothermd), with the kept unsaved text
///   (`unsaved`, keep.rs) and the recovery copies (`recovery`,
///   recovery.rs), and on Windows the webview's own data, where the
///   settings are kept;
/// - the app's config folder (`app_config_dir`; on Windows
///   %APPDATA%\com.lnegus.anothermd), with the recent files (recent.rs)
///   and the session, the tabs to restore (session.rs).
///
/// After the first release it must never change: a copy updated to a new
/// identifier would look in new, empty folders and leave all of that
/// behind. It changed once before then, with the name, when nothing had
/// been released (2026-12-07).
const IDENTIFIER: &str = "com.lnegus.anothermd";

fn read(path: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn config() -> serde_json::Value {
    serde_json::from_str(&read("tauri.conf.json")).expect("tauri.conf.json is JSON")
}

/// JSON Merge Patch (RFC 7396), as Tauri merges a platform's config file
/// over tauri.conf.json: a list is replaced whole.
fn merge_patch(target: &mut serde_json::Value, patch: &serde_json::Value) {
    let Some(patch) = patch.as_object() else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = serde_json::Value::Object(serde_json::Map::new());
    }
    let target = target.as_object_mut().expect("made an object above");
    for (key, value) in patch {
        if value.is_null() {
            target.remove(key);
        } else {
            merge_patch(
                target
                    .entry(key.as_str())
                    .or_insert(serde_json::Value::Null),
                value,
            );
        }
    }
}

/// The config as Tauri reads it when it builds on Windows.
fn windows_config() -> serde_json::Value {
    let mut config = config();
    let windows: serde_json::Value = serde_json::from_str(&read("tauri.windows.conf.json"))
        .expect("tauri.windows.conf.json is JSON");
    merge_patch(&mut config, &windows);
    config
}

/// The text between `before` and `after` on the one line of `file` that
/// has both, as a constant's definition: `const APP_NAME: &str = "…";`.
fn defined(file: &str, what: &str, before: &str, after: &str) -> String {
    let found: Vec<String> = read(file)
        .lines()
        .filter_map(|line| {
            let (_, rest) = line.split_once(before)?;
            Some(rest.strip_suffix(after)?.to_owned())
        })
        .collect();
    match &found[..] {
        [name] => name.clone(),
        _ => panic!(
            "{file} should define {what} once, as `{before}…{after}`, but has {found:?}: \
             if it moved, point this test at it"
        ),
    }
}

/// `APP_NAME` in src/document.rs: the name the window's title ends with.
fn rust_app_name() -> String {
    defined(
        "src/document.rs",
        "APP_NAME",
        "const APP_NAME: &str = \"",
        "\";",
    )
}

/// `APP_NAME` in src/update.ts: the name in Settings' Updates section and
/// the update's lines.
fn webview_app_name() -> String {
    defined(
        "../src/update.ts",
        "APP_NAME",
        "export const APP_NAME = \"",
        "\";",
    )
}

#[test]
fn the_identifier_never_changes() {
    assert_eq!(
        config()["identifier"],
        IDENTIFIER,
        "the identifier names the folders of the user's kept text, recovery copies, \
         recent files and session: it must never change after the first release"
    );
}

#[test]
fn the_product_name_is_the_apps_own_name() {
    let config = config();
    assert_eq!(
        config["productName"], NAME,
        "productName names the installer, the install folder, the installed-apps entry \
         and the Start menu entry"
    );
    assert_eq!(
        rust_app_name(),
        NAME,
        "APP_NAME in src/document.rs ends the window's title and must be productName"
    );
    assert_eq!(
        webview_app_name(),
        NAME,
        "APP_NAME in src/update.ts names the app in Settings and must be productName"
    );
    let windows = config["app"]["windows"]
        .as_array()
        .expect("app.windows is a list");
    assert_eq!(windows.len(), 1, "the app has one window");
    assert_eq!(
        windows[0]["title"], NAME,
        "the window is titled with the app's name until the webview says which tab is active"
    );
    assert_eq!(
        defined("../index.html", "the page's title", "<title>", "</title>").trim(),
        NAME,
        "index.html's title is the page's before the app titles the window"
    );
}

/// The program file is AnotherMD.exe: the installer (the NSIS template's
/// `MAINBINARYNAME`) runs it, registers it for .md and .markdown, points
/// the Start menu entry at it and checks whether it's running by that
/// name, and scripts/release.ts reads the same key for the release's
/// checks. Cargo's own name for it stays the package's, anothermd: the
/// Tauri CLI renames it as it builds.
#[test]
fn the_program_file_is_named_for_the_app() {
    assert_eq!(
        config()["mainBinaryName"],
        NAME,
        "mainBinaryName names the installed program, {NAME}.exe"
    );
}

/// Cargo.toml is the one place the version is written, by hand or by
/// `pnpm version:set` (scripts/version.mjs). Tauri reads it from there
/// when tauri.conf.json has none.
#[test]
fn the_version_is_cargos_and_numbers_only() {
    assert!(
        config().get("version").is_none(),
        "tauri.conf.json must not have a version: Tauri then takes Cargo.toml's, \
         so there is one version to change (pnpm version:set X.Y.Z)"
    );
    let version = env!("CARGO_PKG_VERSION");
    let parts: Vec<&str> = version.split('.').collect();
    assert!(
        parts.len() == 3
            && parts.iter().all(|part| {
                !part.is_empty()
                    && part.bytes().all(|b| b.is_ascii_digit())
                    && (*part == "0" || !part.starts_with('0'))
                    && part.parse::<u16>().is_ok()
            }),
        "Cargo.toml's version, {version}, must be MAJOR.MINOR.PATCH, numbers only, each up to 65535"
    );
}

/// The pictures inside icons/icon.ico, each with its width in pixels:
/// the icon directory's entries (a 6-byte header, then 16 bytes each),
/// with the bytes each one points at.
fn ico_pictures() -> Vec<(u16, Vec<u8>)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon.ico");
    let ico = fs::read(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let word = |at: usize| u16::from_le_bytes([ico[at], ico[at + 1]]);
    let dword = |at: usize| u32::from_le_bytes([ico[at], ico[at + 1], ico[at + 2], ico[at + 3]]);
    assert_eq!((word(0), word(2)), (0, 1), "icon.ico is an icon file");
    (0..usize::from(word(4)))
        .map(|i| {
            let entry = 6 + 16 * i;
            let width = match ico[entry] {
                0 => 256,
                width => u16::from(width),
            };
            let size = usize::try_from(dword(entry + 8)).expect("a picture's size fits");
            let at = usize::try_from(dword(entry + 12)).expect("a picture's place fits");
            let picture = ico
                .get(at..at + size)
                .unwrap_or_else(|| panic!("icon.ico's {width} px picture runs past its end"));
            (width, picture.to_vec())
        })
        .collect()
}

/// Windows shows the .ico's own picture at each of these sizes, rather
/// than one scaled from another.
#[test]
fn the_ico_holds_every_size_windows_shows() {
    let sizes: Vec<u16> = ico_pictures().iter().map(|(width, _)| *width).collect();
    assert_eq!(sizes, [16, 24, 32, 48, 64, 128, 256]);
}

/// The app's icon (icons/README.md) has separate drawings for 16, 24 and
/// 32 px, made to be read at those sizes, and the main drawing from 48 px
/// up. Each picture in icon.ico is the PNG file beside it, byte for byte,
/// so a tool that makes every size from one drawing, such as `tauri icon`,
/// can't put shrunken copies of the main drawing in their place unnoticed.
#[test]
fn the_icos_pictures_are_the_png_files_beside_it() {
    for (width, picture) in ico_pictures() {
        let name = match width {
            256 => "128x128@2x.png".to_owned(),
            _ => format!("{width}x{width}.png"),
        };
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("icons")
            .join(&name);
        let png = fs::read(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        let drawing = if width <= 32 {
            "the small drawing made for this size"
        } else {
            "the main drawing"
        };
        assert!(
            picture == png,
            "icon.ico's {width} px picture must be icons/{name}, byte for byte: {drawing}"
        );
    }
}

/// On Linux, Tauri takes the first PNG `bundle.icon` lists as the window's
/// icon, so the 32 px drawing comes first.
#[test]
fn the_window_icon_on_linux_is_the_32_px_drawing() {
    let config = config();
    let first_png = config["bundle"]["icon"]
        .as_array()
        .expect("bundle.icon is a list")
        .iter()
        .find_map(|icon| icon.as_str().filter(|icon| icon.ends_with(".png")));
    assert_eq!(first_png, Some("icons/32x32.png"));
}

/// The one file association, as `config` has it.
fn association(config: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    let associations = config["bundle"]["fileAssociations"]
        .as_array()
        .expect("bundle.fileAssociations is a list");
    match &associations[..] {
        [association] => association
            .as_object()
            .expect("a file association is an object")
            .clone(),
        _ => panic!("the app has one file association, for .md and .markdown"),
    }
}

/// On Windows the file class is named `AnotherMD.Markdown`, by Microsoft's
/// `[Vendor or Application].[Component].[Version]` for a ProgID, so no
/// other app's class has its name. A default the user chooses in Windows
/// is recorded against that name, so it must never change once released.
/// tauri.windows.conf.json names it alone, since macOS shows the name to
/// people, and the association is otherwise the same everywhere.
#[test]
fn the_windows_file_class_is_the_apps_own() {
    let everywhere = association(&config());
    let windows = association(&windows_config());
    assert_eq!(
        windows["name"],
        format!("{NAME}.Markdown"),
        "the Windows file class is the app's own"
    );
    assert_eq!(
        everywhere["name"], "Markdown",
        "macOS shows the class's name, so tauri.conf.json keeps a readable one"
    );
    let without_name = |mut association: serde_json::Map<String, serde_json::Value>| {
        association.remove("name");
        association
    };
    assert_eq!(
        without_name(windows),
        without_name(everywhere),
        "tauri.windows.conf.json replaces the whole list, so all but the name must match tauri.conf.json's"
    );
}

/// The lines of the installer's hooks that aren't comments.
fn hooks_code(hooks: &str) -> Vec<&str> {
    hooks
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with(';') && !line.starts_with('#'))
        .collect()
}

/// The extensions DEFAULT_APP_EXTENSIONS in the hooks lists.
fn hooks_extensions(hooks: &str) -> Vec<String> {
    let code = hooks_code(hooks);
    let start = code
        .iter()
        .position(|line| *line == "!macro DEFAULT_APP_EXTENSIONS MACRO")
        .expect("the hooks define DEFAULT_APP_EXTENSIONS");
    code[start + 1..]
        .iter()
        .take_while(|line| **line != "!macroend")
        .map(|line| {
            line.strip_prefix("!insertmacro ${MACRO} \"")
                .and_then(|rest| rest.strip_suffix('"'))
                .unwrap_or_else(|| panic!("DEFAULT_APP_EXTENSIONS has an unexpected line: {line}"))
                .to_owned()
        })
        .collect()
}

/// The installer's hooks (windows/hooks.nsh) register the app with Windows'
/// Default apps and Open with, and undo it at an uninstall. They name the
/// class, the extensions and the description, which Tauri's template
/// doesn't define for them: each must be the config's. The app's name, its
/// publisher and its program come from the template's defines alone.
#[test]
fn the_installer_hooks_name_what_the_config_names() {
    let config = windows_config();
    let path = config["bundle"]["windows"]["nsis"]["installerHooks"]
        .as_str()
        .expect("tauri.windows.conf.json names the installer's hooks");
    assert_eq!(path, "windows/hooks.nsh");
    let hooks = read(path);
    let association = association(&config);

    let class = defined(
        path,
        "DEFAULT_APP_CLASS",
        "!define DEFAULT_APP_CLASS \"",
        "\"",
    );
    assert_eq!(
        class.replace("${PRODUCTNAME}", NAME),
        association["name"].as_str().expect("the class is named"),
        "the hooks' class must be the one the template registers"
    );
    assert_eq!(
        defined(
            path,
            "DEFAULT_APP_DESCRIPTION",
            "!define DEFAULT_APP_DESCRIPTION \"",
            "\"",
        ),
        config["bundle"]["shortDescription"]
            .as_str()
            .expect("bundle.shortDescription is set"),
        "the description Default apps shows is bundle.shortDescription"
    );
    let extensions: Vec<&str> = association["ext"]
        .as_array()
        .expect("the association lists its extensions")
        .iter()
        .map(|ext| ext.as_str().expect("an extension is text"))
        .collect();
    assert_eq!(
        hooks_extensions(&hooks),
        extensions,
        "the hooks must register and unregister every extension the template associates"
    );
    for spelled in [
        NAME,
        IDENTIFIER,
        config["bundle"]["publisher"]
            .as_str()
            .expect("bundle.publisher is set"),
    ] {
        assert!(
            !hooks.contains(spelled),
            "the hooks spell {spelled}: use the template's defines, so the name can't drift"
        );
    }
}

/// Only the user picks a default: Windows protects the choice
/// (Explorer's FileExts\.ext\UserChoice), and the installer never writes
/// it. It doesn't ask either: no question, and no browser or Settings page
/// opened.
#[test]
fn the_installer_hooks_never_choose_a_default_or_ask() {
    let hooks = read("windows/hooks.nsh");
    for line in hooks_code(&hooks) {
        for never in [
            "UserChoice",
            "FileExts",
            "MessageBox",
            "Exec",
            "ms-settings:",
            "http",
        ] {
            assert!(
                !line.contains(never),
                "the hooks must not use {never}: {line}"
            );
        }
    }
}
