// Export: writing a document's HTML export to a file the user
// picks, with the document's local images inside it.
//
// The webview renders the HTML and sends it in pieces
// (`export_html`): `chunks` are HTML, and between each two goes the value
// of one local image's `src` attribute, `images[i]`, the image's source as
// the document has it. Rust asks where to save in its own native save
// dialog (`pick_export_path`), fills in each source (`fill`), and writes
// the file (`write_export`). PDF export (pdf.rs) is built on the same
// dialog and writer.
//
// Where. The dialog is Save As's (document.rs, `save_file_as`): on the
// window, filtered to the export's kind, suggesting the document's name
// with the export's extension, in the document's folder. It asks before
// replacing a file, on every platform, by rfd 0.17.2, which
// tauri-plugin-dialog 2.8.4 shows it with:
// - Windows: an `IFileSaveDialog` (rfd's win_cid backend,
//   `build_save_file`), whose options rfd never sets for a save, so they
//   are the dialog's defaults, and `FOS_OVERWRITEPROMPT` is "a default
//   value for the Save dialog" (Microsoft's FILEOPENDIALOGOPTIONS
//   reference). rfd also gives it the filter's first extension as its
//   default (`SetDefaultExtension`), so the dialog itself adds `.html` to
//   a name typed without one.
// - macOS: an `NSSavePanel`, which asks before replacing a file by itself:
//   that is AppKit's own, and rfd sets nothing that would change it.
// - Linux: a GTK 3 file chooser, with
//   `gtk_file_chooser_set_do_overwrite_confirmation(dialog, 1)` (rfd's gtk3
//   backend, `build_save_file`, which the plugin's default `gtk3` feature
//   selects).
// The path is written as picked, as Save As writes it: no extension is
// added here, since the dialog hasn't asked about replacing that other
// name.
//
// Never over an open document. A path that is any open document's file,
// compared as Save As compares it (`Documents::holding`: by canonical
// path, through links, and the file each document last read or wrote even
// if it has gone since), is refused, writing nothing: the exported
// document's own file included. Checked once the dialog answers, and again
// with the documents' lock held, which the write then keeps, as Save As
// does: no open of that file, and no Save As onto it, can come in between.
//
// The images. Each source is resolved for the exported document by exactly
// the rules the asset protocol serves it by ("Images" in images.rs,
// `allowed_image`): one the document links to, as it was opened or last
// saved, wherever it leads, or one under the folder rule. An allowed image
// is read (a regular file only, of at most `IMAGE_LIMIT` bytes) and goes
// in as a `data:` URI with its content type (`image_type`). Any other
// keeps its source as written, escaped for an attribute, and the reply
// names it with the reason (`Left`). An untitled document has no folder,
// so every image of its is left. Rust reads nothing else for an export, and
// an export grants the asset protocol nothing.
//
// The total. The file is built whole in memory before it is written, so
// its images go in, in the document's order, only while the file stays
// within `TOTAL_LIMIT`: from the first image that would take it past, that
// image and every one after it stay links, named in the reply with why.
// Each place an image is shown counts, a repeat too, since each holds its
// own copy. The HTML itself is never cut. The file is allocated once, at
// the size its images' files say it will be (`fill`), so it isn't grown by
// doubling, which could hold up to three times the total at once.
// Measured at the limit (`export_memory`, a release build on WSL2,
// 2026-11-30, three runs; a file of 186 MB, seven images of 19 MB in): a
// new file took 196 MB at its peak over what the process held before, and
// replacing it 374 MB, since the old file is read whole for its recovery
// copy (save.rs). The documents' lock is still held through the write, as
// Save holds it: it is what keeps an open of that file, or a Save As onto
// it, from coming in part-way. The total bounds how long: 0.9 to 1.3 s for
// the new file, 2.2 to 2.3 s replacing it, in those runs.
//
// The write goes through the app's save path, as Save As's does (save.rs,
// in_place.rs): a new file is created; a file the user agreed to replace is
// written in place, with a recovery copy of its old bytes kept until the
// new ones are on disk (recovery.rs), so it keeps its permissions, and if
// the write fails it holds what it held. A pipe or a device at the path is
// refused unopened (in_place.rs).
//
// Nothing else changes: not the document's file, what Save checks it
// holds, its unsaved flag, its kept unsaved text or the images it may
// load, nor the recent files, the session or the window title. The
// exported file isn't opened, and isn't a recent file.
//
// The webview names the document by the id Rust gave it, and sends no
// path, so a page can't name a file to write. The path comes from Rust's
// own dialog, and only its text, for display, goes back.
//
// Reuse check (2026-11-16):
// - MarkText's packages/desktop (MIT, 10363a3) builds the HTML in its
//   renderer (src/renderer/src/util/exportHtml.ts), then, in the main
//   process (src/main/menu/actions/file.ts, `handleResponseForExport`),
//   asks for the path with Electron's `dialog.showSaveDialog`, refuses to
//   export onto the document's own file (`assertExportDestination`), and
//   writes the file. The same order as here. Its local images stay links,
//   as `file://` URLs, so there is nothing to lift for putting them inside
//   the file, and its code is TypeScript in Electron's main process.
// - tauri-plugin-dialog's `save` and tauri-plugin-fs's `writeFile`, called
//   from the webview, would do this without a command, but the webview
//   would get, and give, the path, and the webview never handles a path.
//   The dialog is used from Rust only, as Save As uses it.
// - The write is save.rs's own. The image rules are images.rs's own.
// - Base64: the `base64` crate is in Cargo.lock already, as Tauri's
//   dependency, but encoding is the dozen lines of `base64_into`, checked
//   against RFC 4648's test vectors, so no dependency is added. The
//   content types are images.rs's `IMAGE_TYPES` (the `mime_guess` crate
//   would guess them for every kind of file, which nothing here needs).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Manager, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::document::{self, Documents, ImageRules, lock};
use crate::images::{allowed_image, image_type};
use crate::save::{self, Expect, Saved};
use crate::watch;

/// The largest image an export puts inside its file: 20 MB. A larger one
/// keeps its source, as a link.
pub(crate) const IMAGE_LIMIT: u64 = 20 * 1024 * 1024;

/// The largest an export's images take its file: 200 MB, set from the
/// memory it takes (`export_memory`).
/// An image that would take the file past it, and every image after it,
/// keep their sources, as links. The HTML is never cut.
pub(crate) const TOTAL_LIMIT: u64 = 200 * 1024 * 1024;

/// A megabyte, as the limits are given in the reasons.
const MB: u64 = 1024 * 1024;

/// The limits an export puts its images inside its file by.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    /// The largest image that goes in, in bytes.
    pub(crate) image: u64,
    /// The largest the file grows with images inside it, in bytes.
    pub(crate) total: u64,
}

/// The app's own: `IMAGE_LIMIT` and `TOTAL_LIMIT`.
pub(crate) const LIMITS: Limits = Limits {
    image: IMAGE_LIMIT,
    total: TOTAL_LIMIT,
};

/// Why every image of an untitled document is left as written.
pub(crate) const NO_FOLDER: &str =
    "the document is untitled, so it has no folder to find the image in: save it first";

/// An image an export left as it was written, with its source as the
/// document has it, and why, as a sentence for the user.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Left {
    pub(crate) source: String,
    pub(crate) why: String,
}

/// What an export wrote, as `{ path, bytes, embedded, left }`.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Exported {
    /// The file written, for display only.
    pub(crate) path: String,
    /// How many bytes it holds.
    pub(crate) bytes: usize,
    /// How many of the images went inside the file, as `data:` URIs:
    /// counted once for each place an image is shown.
    pub(crate) embedded: usize,
    /// The images left as written, each source once, in the order they
    /// are first left in the document.
    pub(crate) left: Vec<Left>,
}

/// Refuse an export whose pieces don't fit together: there must be exactly
/// one more piece of HTML than there are images to go between them.
fn check_counts(chunks: usize, images: usize) -> Result<(), String> {
    if chunks == images + 1 {
        return Ok(());
    }
    Err(format!(
        "the export came as {chunks} pieces of HTML with {images} images to go between them, and there must be exactly one more piece than images, so nothing was written"
    ))
}

/// The file name an export of the document called `name` (its file's name,
/// or Save As's suggestion for an untitled one) is suggested as: the same,
/// with `extension` in place of its own.
fn export_name(name: &str, extension: &str) -> String {
    Path::new(name)
        .with_extension(extension)
        .to_string_lossy()
        .into_owned()
}

/// What the save dialog for an export of document `id` suggests: the
/// document's file name with `extension` in place of its own, in the
/// document's folder, or `Untitled` with `extension` and no folder, the
/// dialog's own, for an untitled document. As Save As's
/// (`Documents::save_as_defaults`), so a Recovered document's are those of
/// the file its text was kept for. Refuses a document that isn't open.
pub(crate) fn export_defaults(
    documents: &Documents,
    id: u64,
    extension: &str,
) -> Result<(String, Option<PathBuf>), String> {
    let (name, folder) = documents.save_as_defaults(id)?;
    Ok((export_name(&name, extension), folder))
}

/// Refuse to export document `id` to `path`, if the document has been
/// closed, or if `path` is an open document's file: its own, or another
/// tab's (`Documents::holding`, as Save As compares them).
fn refuse_open_file(documents: &Documents, id: u64, path: &Path) -> Result<(), String> {
    // Refuses a closed document.
    documents.name(id)?;
    match documents.holding(path, None) {
        None => Ok(()),
        Some(own) if own == id => Err(format!(
            "{} is this document's own file, so nothing was written: an export never replaces a file that is open in a tab. Export under another name",
            path.display()
        )),
        Some(_) => Err(format!(
            "{} is open in another tab, so nothing was written: an export never replaces a file that is open in a tab. Close that tab first, or export under another name",
            path.display()
        )),
    }
}

/// Ask where to save an export of document `id`: the native save dialog, on
/// `window`, as Save As shows it, with one filter, called `filter`, for
/// `extensions` (`"HTML"` and `["html", "htm"]`), suggesting the document's
/// name with the first of them, in its folder (`export_defaults`). Returns
/// the path picked, exactly as picked, or `None` if the user cancelled. The
/// dialog asks before replacing a file (see the top of this file).
///
/// Refuses, before the dialog, a document that isn't open, and after it, a
/// picked path that is an open document's file (`refuse_open_file`);
/// `write_export` checks both again as it writes. Blocks until the dialog
/// is answered, so it must run off the main thread, which runs the dialog.
pub(crate) fn pick_export_path<R: Runtime>(
    window: &WebviewWindow<R>,
    id: u64,
    filter: &str,
    extensions: &[&str],
) -> Result<Option<PathBuf>, String> {
    let state = window.state::<Mutex<Documents>>();
    let extension = extensions.first().copied().unwrap_or_default();
    // Not held while the dialog is up, as for Save As.
    let (name, folder) = export_defaults(&*lock(&state)?, id, extension)?;
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .add_filter(filter, extensions)
        .set_file_name(name);
    if let Some(folder) = folder {
        dialog = dialog.set_directory(folder);
    }
    let Some(picked) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    refuse_open_file(&*lock(&state)?, id, &path)?;
    Ok(Some(path))
}

/// Write `bytes`, an export of document `id`, to `path`, which the user
/// picked in the save dialog (`pick_export_path`), through the app's save
/// path, as Save As writes (save.rs): a new file is created, and a file
/// already there is written in place, with a recovery copy of its old bytes
/// first, so it is whole or as it was, and keeps its permissions. Returns
/// the path, for display only.
///
/// Refuses, writing nothing, if the document has been closed, or if `path`
/// is an open document's file, its own included (`refuse_open_file`). The
/// documents' lock is held from that check through the write, as for Save
/// As, so no document can open the file, or be saved as it, part-way. If
/// the write fails, the error says so, and the file holds what it held.
/// Changes nothing else: no document, nor the recent files or the session.
pub(crate) fn write_export(
    state: &Mutex<Documents>,
    id: u64,
    path: &Path,
    bytes: &[u8],
) -> Result<String, String> {
    let documents = lock(state)?;
    refuse_open_file(&documents, id, path)?;
    // The dialog asked before replacing a file, as Save As's does.
    match save::save(path, bytes, &Expect::Anything, &documents.recovery)? {
        Saved::Written(_) => Ok(path.display().to_string()),
        Saved::Refused(_) => Err(format!(
            "{}: the file changed while it was being written",
            path.display()
        )),
    }
}

/// Export document `id` to `path`, which the user picked: `chunks` with
/// each of `images` between them, put inside the file or left as written
/// (`fill`), written as `write_export` writes. Refuses, writing nothing, if
/// the counts don't fit, the document has been closed, or `path` is an open
/// document's file.
///
/// The images are resolved by the document's file and links as they are
/// when this is called (`Documents::image_rules`), and read with no lock
/// held, as a keep writes: image requests and every other command go on
/// meanwhile.
pub(crate) fn export(
    state: &Mutex<Documents>,
    id: u64,
    path: &Path,
    chunks: &[String],
    images: &[String],
) -> Result<Exported, String> {
    check_counts(chunks.len(), images.len())?;
    let rules = {
        let documents = lock(state)?;
        // Before any image is read: this export will be refused.
        refuse_open_file(&documents, id, path)?;
        documents.image_rules(id)?
    };
    let filled = fill(rules.as_ref(), chunks, images, LIMITS);
    let shown = write_export(state, id, path, &filled.html)?;
    Ok(Exported {
        path: shown,
        bytes: filled.html.len(),
        embedded: filled.embedded,
        left: filled.left,
    })
}

/// An export's file, and what became of its images.
struct Filled {
    html: Vec<u8>,
    embedded: usize,
    left: Vec<Left>,
}

/// What became of one image source, the first time it came up: where its
/// `data:` URI is in the HTML so far, to copy from, or that it was left.
enum Put {
    Embedded(Range<usize>),
    Left,
}

/// The export's file: `chunks`, with each of `images` between them. An
/// image the document may load (`rules`, by `allowed_image`), read as
/// `image_bytes` reads it, goes in as a `data:` URI, while the file stays
/// within `limits.total`; any other goes in as its source, escaped for an
/// attribute (`escape_attribute`), and is listed with the reason. From the
/// first image that would take the file past the total, every image is
/// left (see "The total" at the top of this file). With no `rules`, the
/// document being untitled, every image is left. Each source is resolved
/// and read once, however often the document shows it. `chunks` must be
/// one more than `images` (`check_counts`).
fn fill(
    rules: Option<&ImageRules>,
    chunks: &[String],
    images: &[String],
    limits: Limits,
) -> Filled {
    // Each source, resolved once: the image file the document may load,
    // or why not.
    let mut resolved: HashMap<&str, Result<PathBuf, String>> = HashMap::new();
    for source in images {
        resolved.entry(source).or_insert_with(|| {
            rules
                .ok_or_else(|| NO_FOLDER.to_owned())
                .and_then(|(document, linked)| allowed_image(document, linked, source))
        });
    }
    // `after[i]`: what the file holds after image i if every image after it
    // is left: the chunks after it, and those images' sources, escaped.
    let mut after = vec![0; images.len()];
    let mut tail = chunks.last().map_or(0, String::len);
    for i in (0..images.len()).rev() {
        after[i] = tail;
        tail += escaped_len(&images[i]) + chunks[i].len();
    }
    // What to allocate: the file as the images' sizes on disk say it will
    // be, if that is within the total; otherwise at most the total, or the
    // file with every image left, if that is larger.
    let mut whole = chunks.iter().map(String::len).sum::<usize>();
    for source in images {
        whole += match &resolved[source.as_str()] {
            Ok(image) => match (image_type(image), fs::metadata(image)) {
                (Some(content_type), Ok(metadata)) if metadata.len() <= limits.image => {
                    uri_len(content_type, metadata.len() as usize)
                }
                _ => escaped_len(source),
            },
            Err(_) => escaped_len(source),
        };
    }
    let total = usize::try_from(limits.total).unwrap_or(usize::MAX);
    let capacity = if whole <= total {
        whole
    } else {
        total.max(tail)
    };
    let mut filled = Filled {
        html: Vec::with_capacity(capacity),
        embedded: 0,
        left: Vec::new(),
    };
    let mut put: HashMap<&str, Put> = HashMap::new();
    let mut listed: HashSet<&str> = HashSet::new();
    // Whether an image has already been left for the total, from which
    // every image is left.
    let mut full = false;
    let mut chunks = chunks.iter();
    for (i, source) in images.iter().enumerate() {
        if let Some(chunk) = chunks.next() {
            filled.html.extend_from_slice(chunk.as_bytes());
        }
        let html = &mut filled.html;
        // What a `data:` URI of `len` bytes would make the file.
        let fits = |html: &Vec<u8>, len: usize| html.len() + len + after[i] <= total;
        // Where its `data:` URI is, if it went in before; None if it was
        // left before.
        let before = put.get(source.as_str()).map(|before| match before {
            Put::Embedded(uri) => Some(uri.clone()),
            Put::Left => None,
        });
        let why = match (full, before, &resolved[source.as_str()]) {
            (false, Some(Some(uri)), _) if fits(html, uri.len()) => {
                html.extend_from_within(uri);
                filled.embedded += 1;
                continue;
            }
            (false, Some(Some(_)), Ok(image)) => {
                full = true;
                over_total(image, limits.total)
            }
            (_, Some(None), _) => {
                escape_attribute(source, html);
                continue;
            }
            (_, _, Err(why)) => why.clone(),
            (true, _, Ok(image)) => after_total(image, limits.total),
            (false, _, Ok(image)) => match image_bytes(image, limits.image) {
                Ok((content_type, bytes)) if fits(html, uri_len(content_type, bytes.len())) => {
                    let start = html.len();
                    push_uri(content_type, &bytes, html);
                    filled.embedded += 1;
                    put.insert(source, Put::Embedded(start..html.len()));
                    continue;
                }
                Ok(_) => {
                    full = true;
                    over_total(image, limits.total)
                }
                Err(why) => why,
            },
        };
        escape_attribute(source, html);
        if listed.insert(source) {
            filled.left.push(Left {
                source: source.clone(),
                why,
            });
        }
        put.entry(source).or_insert(Put::Left);
    }
    for chunk in chunks {
        filled.html.extend_from_slice(chunk.as_bytes());
    }
    filled
}

/// Why `image` is left: with it, the file would pass `total` bytes.
fn over_total(image: &Path, total: u64) -> String {
    format!(
        "{}: with it, the file would be over {} MB, so it was left as a link, and so was every image after it",
        image.display(),
        total / MB
    )
}

/// Why `image` is left: an image before it would have taken the file past
/// `total` bytes.
fn after_total(image: &Path, total: u64) -> String {
    format!(
        "{}: an image before it would have taken the file over {} MB, so it was left as a link",
        image.display(),
        total / MB
    )
}

/// How long `source` is once `escape_attribute` has escaped it.
fn escaped_len(source: &str) -> usize {
    source
        .bytes()
        .map(|byte| match byte {
            b'&' => 5,
            b'"' | b'\'' => 6,
            b'<' | b'>' => 4,
            _ => 1,
        })
        .sum()
}

/// Append `source`, an image's source as the document has it, to `html`,
/// escaped to be the value of a quoted attribute: `&`, `"`, `<` and `>`,
/// and `'` too, so it can't end the attribute whichever quote is around it.
fn escape_attribute(source: &str, html: &mut Vec<u8>) {
    for byte in source.bytes() {
        match byte {
            b'&' => html.extend_from_slice(b"&amp;"),
            b'"' => html.extend_from_slice(b"&quot;"),
            b'\'' => html.extend_from_slice(b"&#39;"),
            b'<' => html.extend_from_slice(b"&lt;"),
            b'>' => html.extend_from_slice(b"&gt;"),
            other => html.push(other),
        }
    }
}

/// Read the image file at `image`, a canonical path the document may load
/// (`allowed_image`), for a `data:` URI: its content type, by its
/// extension, and its bytes. Fails, saying why, if it isn't an image by its
/// extension, can't be read, isn't a regular file, or is over `limit`
/// bytes.
fn image_bytes(image: &Path, limit: u64) -> Result<(&'static str, Vec<u8>), String> {
    let shown = image.display();
    let content_type = image_type(image).ok_or_else(|| format!("{shown}: not an image file"))?;
    let bytes = read_image(image, limit).map_err(|unread| match unread {
        Unread::TooLarge => format!("{shown}: over {} MB, so it was left as a link", limit / MB),
        Unread::Failed(e) => format!("{shown}: {e}"),
    })?;
    Ok((content_type, bytes))
}

/// How long the `data:` URI of `len` bytes of `content_type` is.
fn uri_len(content_type: &str, len: usize) -> usize {
    "data:".len() + content_type.len() + ";base64,".len() + len.div_ceil(3) * 4
}

/// Append `bytes`, of `content_type`, to `html` as a `data:` URI:
/// `data:<content type>;base64,<its bytes>`, which needs no escaping in an
/// attribute.
fn push_uri(content_type: &str, bytes: &[u8], html: &mut Vec<u8>) {
    html.extend_from_slice(b"data:");
    html.extend_from_slice(content_type.as_bytes());
    html.extend_from_slice(b";base64,");
    base64_into(bytes, html);
}

/// Why `read_image` read nothing.
enum Unread {
    /// The file is over the limit.
    TooLarge,
    Failed(io::Error),
}

impl From<io::Error> for Unread {
    fn from(error: io::Error) -> Self {
        Unread::Failed(error)
    }
}

/// Read the image file at `path` whole, if it is a regular file of at most
/// `limit` bytes. Looked at twice, as watch.rs's `read_file` looks: by its
/// path first, so that a pipe or a device isn't even opened, and a file
/// over the limit isn't either; then by what was opened, in case something
/// else took its place in between, which on Unix that open doesn't wait
/// for (`watch::open_to_read`). Never reads more than `limit` bytes and
/// one, so a file that grows as it is read is refused, not read on.
fn read_image(path: &Path, limit: u64) -> Result<Vec<u8>, Unread> {
    let check = |metadata: &fs::Metadata| {
        if !metadata.is_file() {
            return Err(Unread::Failed(io::Error::new(
                io::ErrorKind::InvalidInput,
                watch::NOT_A_FILE,
            )));
        }
        if metadata.len() > limit {
            return Err(Unread::TooLarge);
        }
        Ok(())
    };
    check(&fs::metadata(path)?)?;
    document::reached("opening image");
    let file = watch::open_to_read(path)?;
    let metadata = file.metadata()?;
    check(&metadata)?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(Unread::TooLarge);
    }
    Ok(bytes)
}

/// Base64's alphabet (RFC 4648, section 4).
const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Append `bytes` to `out` in base64, padded with `=` (RFC 4648, section
/// 4): each three bytes as four characters.
fn base64_into(bytes: &[u8], out: &mut Vec<u8>) {
    let digit = |group: u32, shift: u32| BASE64[(group >> shift) as usize & 63];
    out.reserve(bytes.len().div_ceil(3) * 4);
    let (threes, rest) = bytes.as_chunks::<3>();
    for &[a, b, c] in threes {
        let group = u32::from(a) << 16 | u32::from(b) << 8 | u32::from(c);
        out.extend_from_slice(&[
            digit(group, 18),
            digit(group, 12),
            digit(group, 6),
            digit(group, 0),
        ]);
    }
    match *rest {
        [a] => {
            let group = u32::from(a) << 16;
            out.extend_from_slice(&[digit(group, 18), digit(group, 12), b'=', b'=']);
        }
        [a, b] => {
            let group = u32::from(a) << 16 | u32::from(b) << 8;
            out.extend_from_slice(&[digit(group, 18), digit(group, 12), digit(group, 6), b'=']);
        }
        _ => {}
    }
}

/// Export document `open_id` as an HTML file. `chunks` are the file's HTML
/// in pieces, and between each two goes the value of one image's `src`
/// attribute: `images[i]`, a local image's source as the document has it,
/// goes between `chunks[i]` and `chunks[i + 1]`, so there is one more chunk
/// than images. Anything else is refused, before the dialog.
///
/// Shows the native save dialog (`pick_export_path`, filtered to `.html`
/// and `.htm`), which asks before replacing a file, and writes the file
/// picked (`export`). Each image the document may load, by the rules the
/// app shows it by (images.rs), goes inside the file as a `data:` URI; any
/// other keeps its source, escaped for a quoted attribute.
///
/// Returns `{ path, bytes, embedded, left: [{ source, why }] }`: the file
/// written, for display only, its length, how many images went inside it,
/// and the ones that didn't, with why. `null` if the user cancels, which
/// reads and writes nothing. Refuses, writing nothing, a document that has
/// been closed, and a picked file that a tab has open, the document's own
/// included. If the write fails, the file picked holds what it held.
/// Changes nothing about any document, the recent files or the session.
///
/// Runs off the main thread, which runs the dialog.
#[tauri::command]
pub async fn export_html<R: Runtime>(
    window: WebviewWindow<R>,
    open_id: u64,
    chunks: Vec<String>,
    images: Vec<String>,
) -> Result<Option<Exported>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        check_counts(chunks.len(), images.len())?;
        let Some(path) = pick_export_path(&window, open_id, "HTML", &["html", "htm"])? else {
            return Ok(None);
        };
        let state = window.state::<Mutex<Documents>>();
        export(&state, open_id, &path, &chunks, &images).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{
        CloseAs, Opened, REACHED, TitleBar, Written, forget_document, new_document, open_path,
        report_modified, show_tabs, write_document,
    };
    #[cfg(unix)]
    use crate::in_place;
    use crate::keep::{Unsaved, keep};
    use crate::recent::Recent;
    use crate::recovery::Recovery;
    use crate::session::{Session, restore};
    use crate::testing::{TempDir, listing};
    use std::sync::Arc;

    /// A window whose title is kept, to see that an export never sets it.
    #[derive(Default)]
    struct Titles(Mutex<Vec<String>>);

    impl TitleBar for Titles {
        fn show_title(&self, title: &str) {
            self.0.lock().unwrap().push(title.to_owned());
        }
    }

    /// An app, as main.rs sets it up, with its own data in a folder: kept
    /// copies in `unsaved`, recovery copies in `recovery`, and the session
    /// and the recent files in `config`.
    #[derive(Clone)]
    struct App {
        state: Arc<Mutex<Documents>>,
        titles: Arc<Titles>,
        data: PathBuf,
    }

    fn start(dir: &TempDir) -> App {
        let data = dir.0.join("data");
        let mut documents = Documents::new(Recovery::at(Some(data.join("recovery"))));
        documents.unsaved = Unsaved::at(Some(data.join("unsaved")));
        documents.session = Session::load(Some(data.join("config")));
        documents.recent = Recent::load(Some(data.join("config")));
        // As the app starts: from here on, each change to the tabs saves
        // the session.
        restore(&mut documents);
        App {
            state: Arc::new(Mutex::new(documents)),
            titles: Arc::default(),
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

        /// Export document `id` to `path`, as `export_html` does once its
        /// dialog has answered `path`.
        fn export(
            &self,
            id: u64,
            path: &Path,
            chunks: &[&str],
            images: &[&str],
        ) -> Result<Exported, String> {
            let owned = |texts: &[&str]| texts.iter().map(|&text| text.to_owned()).collect();
            let (chunks, images): (Vec<String>, Vec<String>) = (owned(chunks), owned(images));
            export(&self.state, id, path, &chunks, &images)
        }

        /// Save `text` from document `id` (`save_file`).
        fn save(&self, id: u64, text: &str, edit: Option<u64>) -> Result<Written, String> {
            write_document(&*self.titles, &self.state, id, None, text, false, edit)
        }

        /// Save As (`save_file_as`, once its dialog has answered `target`).
        #[cfg(unix)]
        fn save_as(&self, id: u64, target: &Path, text: &str) -> Result<Written, String> {
            let target = Some(target.to_owned());
            write_document(&*self.titles, &self.state, id, target, text, true, None)
        }

        /// Everything about the app that an export must leave as it was,
        /// but the documents' own files: each file in its data folder (the
        /// kept copies, the recovery copies, the session and the recent
        /// files) with its bytes, the recent files as Rust lists them, the
        /// window's titles, and, for document `id`, its unsaved flag, its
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
                self.titles.0.lock().unwrap().clone(),
                documents.is_modified(id),
                documents.copy_of(id),
                documents.save_as_defaults(id),
                documents.title(),
            )
        }
    }

    /// Every file in and under `dir`, with its bytes (`None` for one that
    /// can't be read: on Windows, a lock file another handle holds).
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

    /// The bytes `text`, base64 as `base64_into` writes it, stands for.
    fn decoded(text: &str) -> Vec<u8> {
        let value = |digit: u8| BASE64.iter().position(|&d| d == digit).unwrap() as u32;
        let mut bytes = Vec::new();
        for four in text.as_bytes().chunks(4) {
            assert_eq!(four.len(), 4, "{text}");
            let padding = four.iter().rev().take_while(|&&c| c == b'=').count();
            let group = four[..4 - padding]
                .iter()
                .fold(0, |group, &digit| group << 6 | value(digit))
                << (6 * padding);
            bytes.extend_from_slice(&group.to_be_bytes()[1..4 - padding]);
        }
        bytes
    }

    fn encoded(bytes: &[u8]) -> String {
        let mut out = Vec::new();
        base64_into(bytes, &mut out);
        String::from_utf8(out).unwrap()
    }

    fn left(source: &str, why: &str) -> Left {
        Left {
            source: source.into(),
            why: why.into(),
        }
    }

    /// RFC 4648's test vectors (section 10), every byte value, and each
    /// length's padding.
    #[test]
    fn base64_is_rfc_4648s() {
        let vectors = [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
            ("fooba", "Zm9vYmE="),
            ("foobar", "Zm9vYmFy"),
        ];
        for (plain, base64) in vectors {
            assert_eq!(encoded(plain.as_bytes()), base64);
            assert_eq!(decoded(base64), plain.as_bytes());
        }
        assert_eq!(encoded(&[0xfb, 0xff]), "+/8=");
        assert_eq!(encoded(&[0xff, 0xff, 0xfe]), "///+");
        let every: Vec<u8> = (0..=255).collect();
        for length in [254, 255, 256] {
            let text = encoded(&every[..length]);
            assert_eq!(text.len(), length.div_ceil(3) * 4);
            assert_eq!(decoded(&text), &every[..length]);
        }
    }

    #[test]
    fn the_dialog_suggests_the_documents_name_with_the_exports_extension() {
        assert_eq!(export_name("notes.md", "html"), "notes.html");
        assert_eq!(export_name("a.b.markdown", "html"), "a.b.html");
        assert_eq!(export_name("README", "html"), "README.html");
        assert_eq!(export_name("Untitled.md", "pdf"), "Untitled.pdf");

        let dir = TempDir::new("export-defaults");
        let app = start(&dir);
        let a = written(&dir, "docs/notes.md", b"text\n");
        let id = app.open(&a);
        let untitled = new_document(&app.state).unwrap();
        let documents = app.state.lock().unwrap();
        assert_eq!(
            export_defaults(&documents, id, "html"),
            Ok(("notes.html".into(), Some(dir.0.join("docs"))))
        );
        // The dialog's own folder.
        assert_eq!(
            export_defaults(&documents, untitled, "html"),
            Ok(("Untitled.html".into(), None))
        );
        assert_eq!(
            export_defaults(&documents, 99, "html"),
            Err(document::CLOSED.into())
        );
    }

    #[test]
    fn an_export_with_no_images_writes_exactly_the_chunks() {
        let dir = TempDir::new("export-plain");
        let app = start(&dir);
        let a = written(&dir, "docs/a.md", b"text\n");
        let id = app.open(&a);
        let out = dir.0.join("docs/a.html");
        // Not valid HTML, and not changed: line endings, a BOM and a NUL.
        let html = "\u{feff}<!doctype html>\r\n<p>caf\u{e9} &amp; \0 \"q\"</p>\n\n";
        let exported = app.export(id, &out, &[html], &[]).unwrap();
        assert_eq!(
            exported,
            Exported {
                path: out.display().to_string(),
                bytes: html.len(),
                embedded: 0,
                left: vec![],
            }
        );
        assert_eq!(fs::read(&out).unwrap(), html.as_bytes());
        assert_eq!(fs::read(&a).unwrap(), b"text\n");
        assert_eq!(listing(&dir.0.join("docs")), ["a.html", "a.md"]);
        // An empty export is an empty file.
        let empty = dir.0.join("docs/empty.html");
        assert_eq!(app.export(id, &empty, &[""], &[]).unwrap().bytes, 0);
        assert_eq!(fs::read(&empty).unwrap(), b"");
    }

    /// Each kind of image the app shows goes in with its content type, and
    /// decodes back to its file's bytes: linked or not, as the folder rule
    /// allows the ones beside the document. One shown twice is in twice.
    #[test]
    fn images_go_in_as_data_uris_with_their_content_types() {
        let dir = TempDir::new("export-images");
        let app = start(&dir);
        let every: Vec<u8> = (0..=255).collect();
        let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><text>&amp; \u{e9}</text></svg>\n";
        let images: [(&str, &str, &[u8]); 6] = [
            ("pic.png", "image/png", &every),
            ("photo.jpg", "image/jpeg", &every[..255]),
            ("img/photo%20two.JPEG", "image/jpeg", &every[..254]),
            ("anim.gif", "image/gif", b"GIF89a"),
            ("img/pic.webp", "image/webp", b"RIFF\0\0\0\0WEBP"),
            ("drawing.svg", "image/svg+xml", svg.as_bytes()),
        ];
        for (source, _, bytes) in images {
            written(&dir, &format!("docs/{}", source.replace("%20", " ")), bytes);
        }
        // Linked to, and not: the folder rule allows the others.
        let a = written(&dir, "docs/a.md", b"![](pic.png) ![](drawing.svg)\n");
        let id = app.open(&a);
        let out = dir.0.join("out/a.html");
        fs::create_dir(dir.0.join("out")).unwrap();

        let mut chunks = vec!["<p><img src=\""];
        chunks.extend(images.iter().map(|_| "\" alt=\"\"><img src=\""));
        chunks.push("\"></p>\n");
        let mut sources: Vec<&str> = images.iter().map(|(source, ..)| *source).collect();
        sources.push("pic.png");
        let exported = app.export(id, &out, &chunks, &sources).unwrap();
        assert_eq!(exported.embedded, 7);
        assert_eq!(exported.left, []);

        let html = fs::read_to_string(&out).unwrap();
        assert_eq!(exported.bytes, html.len());
        let mut rest = html.strip_prefix("<p><img src=\"").unwrap();
        let again = ("pic.png", "image/png", &every[..]);
        for (at, (source, content_type, bytes)) in images.into_iter().chain([again]).enumerate() {
            let (uri, after) = rest.split_once('"').unwrap();
            let base64 = uri
                .strip_prefix(&format!("data:{content_type};base64,"))
                .unwrap_or_else(|| panic!("{source}: {uri}"));
            assert_eq!(decoded(base64), bytes, "{source}");
            rest = if at == 6 {
                after
            } else {
                after.strip_prefix(" alt=\"\"><img src=\"").unwrap()
            };
        }
        assert_eq!(rest, "></p>\n");
        // Nothing was granted to the asset protocol.
        assert!(
            !app.state
                .lock()
                .unwrap()
                .may_serve(&dir.0.join("docs/pic.png"))
        );
    }

    /// The linked rule and the folder rule, as the asset protocol has them
    /// (images.rs): a linked image goes in wherever it is. Left as written,
    /// each with its reason: one outside the folder that isn't linked, a
    /// hidden one, one reached through a link, a missing one, a file that
    /// isn't an image, and one over the size limit.
    #[test]
    fn a_linked_image_outside_the_folder_goes_in_and_the_others_are_left_with_why() {
        let dir = TempDir::new("export-rules");
        let app = start(&dir);
        written(&dir, "elsewhere/linked.png", b"linked");
        written(&dir, "elsewhere/unlinked.png", b"unlinked");
        written(&dir, "docs/.assets/a.png", b"hidden");
        written(&dir, "docs/real.png", b"real");
        written(&dir, "docs/notes.txt", b"not an image");
        let big = written(&dir, "docs/big.png", b"");
        fs::File::options()
            .write(true)
            .open(&big)
            .unwrap()
            .set_len(IMAGE_LIMIT + 1)
            .unwrap();
        // Exactly at the limit: it goes in.
        let most = written(&dir, "docs/most.png", b"");
        fs::File::options()
            .write(true)
            .open(&most)
            .unwrap()
            .set_len(IMAGE_LIMIT)
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.0.join("docs/real.png"), dir.0.join("docs/link.png"))
            .unwrap();
        let doc = "![](../elsewhere/linked.png) ![](missing.png) ![](notes.txt) ![](big.png)\n";
        let a = written(&dir, "docs/a.md", doc.as_bytes());
        let id = app.open(&a);

        let quoted = "a\"b&c<d>'e.png";
        let mut sources = vec![
            "../elsewhere/linked.png",
            "../elsewhere/unlinked.png",
            ".assets/a.png",
            "missing.png",
            "notes.txt",
            "big.png",
            quoted,
            "most.png",
            // Again: named once.
            "missing.png",
        ];
        if cfg!(unix) {
            sources.push("link.png");
        }
        let mut chunks = vec!["<img src=\""; sources.len()];
        chunks.push("\">");
        let out = dir.0.join("docs/a.html");
        let exported = app.export(id, &out, &chunks, &sources).unwrap();

        let html = fs::read_to_string(&out).unwrap();
        let mut zeros = Vec::new();
        base64_into(&vec![0; IMAGE_LIMIT as usize], &mut zeros);
        let mut expected = format!(
            "<img src=\"data:image/png;base64,{}\
             <img src=\"../elsewhere/unlinked.png\
             <img src=\".assets/a.png\
             <img src=\"missing.png\
             <img src=\"notes.txt\
             <img src=\"big.png\
             <img src=\"a&quot;b&amp;c&lt;d&gt;&#39;e.png\
             <img src=\"data:image/png;base64,{}\
             <img src=\"missing.png",
            encoded(b"linked"),
            String::from_utf8(zeros).unwrap(),
        );
        if cfg!(unix) {
            expected += "<img src=\"link.png";
        }
        expected += "\">";
        assert!(html == expected, "the export isn't as expected");
        assert_eq!(exported.bytes, html.len());
        assert_eq!(exported.embedded, 2);

        let whys: Vec<(&str, &str)> = exported
            .left
            .iter()
            .map(|left| (&*left.source, &*left.why))
            .collect();
        let mut reasons = vec![
            ("../elsewhere/unlinked.png", "outside the document's folder"),
            (".assets/a.png", "hidden, by its name or a folder's"),
            ("missing.png", "missing.png: "),
            ("notes.txt", "not an image file"),
            ("big.png", "over 20 MB, so it was left as a link"),
            (quoted, quoted),
        ];
        if cfg!(unix) {
            reasons.push(("link.png", "link.png is a link"));
        }
        assert_eq!(whys.len(), reasons.len(), "{whys:?}");
        for ((source, why), (expected, reason)) in whys.into_iter().zip(reasons) {
            assert_eq!(source, expected);
            assert!(why.contains(reason), "{source}: {why}");
        }
        #[cfg(unix)]
        assert!(
            exported.left[2].why.contains("No such file"),
            "{:?}",
            exported.left[2]
        );
    }

    /// The limit, at a size a test can write: a file of exactly the limit
    /// goes in, one a byte over is left, and so is one that grows past it
    /// between the look at its path and the read.
    #[test]
    fn an_image_over_the_limit_is_left_even_if_it_grows_as_it_is_read() {
        let dir = TempDir::new("export-limit");
        let doc = dir.file("docs/a.md");
        let most = written(&dir, "docs/most.png", b"12345678");
        written(&dir, "docs/over.png", b"123456789");
        let rules = (doc, std::collections::HashSet::new());
        let chunks = ["<".to_owned(), "|".to_owned(), ">".to_owned()];
        let images = ["most.png".to_owned(), "over.png".to_owned()];
        let filled = fill(Some(&rules), &chunks, &images, image_only(8));
        assert_eq!(
            String::from_utf8(filled.html).unwrap(),
            format!("<data:image/png;base64,{}|over.png>", encoded(b"12345678"))
        );
        assert_eq!(filled.embedded, 1);
        assert_eq!(filled.left.len(), 1);
        assert!(
            filled.left[0].why.contains("over 0 MB"),
            "{:?}",
            filled.left
        );

        REACHED.with(|reached| {
            *reached.borrow_mut() = Some(Box::new(move |point| {
                if point == "opening image" {
                    fs::write(&most, b"123456789").unwrap();
                }
            }));
        });
        let filled = fill(Some(&rules), &chunks[..2], &images[..1], image_only(8));
        REACHED.with(|reached| *reached.borrow_mut() = None);
        assert_eq!(filled.html, b"<most.png|");
        assert_eq!(filled.embedded, 0);
        assert!(
            filled.left[0].why.contains("over 0 MB"),
            "{:?}",
            filled.left
        );
    }

    /// Limits with `image` as the largest image, and no total.
    fn image_only(image: u64) -> Limits {
        Limits {
            image,
            total: u64::MAX,
        }
    }

    /// The chunks of an export that shows `images`, each between two
    /// characters: `<` first, `|` between and `>` last.
    fn around(images: &[&str]) -> (Vec<String>, Vec<String>) {
        let mut chunks = vec!["<".to_owned()];
        chunks.extend(images.iter().skip(1).map(|_| "|".to_owned()));
        chunks.push(">".to_owned());
        (
            chunks,
            images.iter().map(|&image| image.to_owned()).collect(),
        )
    }

    /// The total, at a size a test can write: images go in, in
    /// the document's order, while the file stays within it, one that
    /// takes the file to exactly the total included; from the first that
    /// would take it past, that one and every image after it, smaller ones
    /// and repeats of one that went in included, stay links, each named
    /// once with why. The file is never over the total, and is allocated
    /// once, at no more than it ends up holding.
    #[test]
    fn images_stop_going_in_once_the_file_would_pass_the_total() {
        let dir = TempDir::new("export-total");
        let doc = dir.file("docs/a.md");
        written(&dir, "docs/one.png", b"111111");
        written(&dir, "docs/two.png", b"222222");
        written(&dir, "docs/big.png", b"333333333");
        written(&dir, "docs/small.png", b"4");
        let rules = (doc, std::collections::HashSet::new());
        let uri = |bytes: &[u8]| format!("data:image/png;base64,{}", encoded(bytes));
        // Each of one.png and two.png is a URI of 30 bytes.
        assert_eq!(uri(b"111111").len(), 30);
        let (chunks, images) = around(&[
            "one.png",
            "two.png",
            "one.png",
            "big.png",
            "small.png",
            "one.png",
            "gone.png",
        ]);
        // Room for three URIs of 30 bytes, the eight chunks of one byte,
        // and the sources of the four left.
        let links = "big.png".len() + "small.png".len() + "one.png".len() + "gone.png".len();
        let total = 8 + 3 * 30 + links;
        let limits = Limits {
            image: IMAGE_LIMIT,
            total: total as u64,
        };
        let filled = fill(Some(&rules), &chunks, &images, limits);
        let html = String::from_utf8(filled.html.clone()).unwrap();
        assert_eq!(
            html,
            format!(
                "<{}|{}|{}|big.png|small.png|one.png|gone.png>",
                uri(b"111111"),
                uri(b"222222"),
                uri(b"111111")
            )
        );
        assert_eq!(html.len(), total, "exactly the total");
        assert!(
            filled.html.capacity() <= total,
            "{}",
            filled.html.capacity()
        );
        assert_eq!(filled.embedded, 3);
        let left: Vec<(&str, &str)> = filled
            .left
            .iter()
            .map(|left| (left.source.as_str(), left.why.as_str()))
            .collect();
        assert_eq!(left.len(), 4, "{left:?}");
        assert_eq!(left[0].0, "big.png");
        assert!(
            left[0].1.ends_with("big.png: with it, the file would be over 0 MB, so it was left as a link, and so was every image after it"),
            "{left:?}"
        );
        assert_eq!(left[1].0, "small.png");
        assert!(
            left[1].1.ends_with("small.png: an image before it would have taken the file over 0 MB, so it was left as a link"),
            "{left:?}"
        );
        // A repeat of one that went in, left after the total: named, once.
        assert_eq!(left[2].0, "one.png");
        assert!(left[2].1.contains("an image before it"), "{left:?}");
        // One that can't go in anyway says its own reason.
        assert_eq!(left[3].0, "gone.png");
        assert!(!left[3].1.contains("MB"), "{left:?}");

        // A repeat of one that went in is what passes the total: it is
        // left, named once, and so is everything after it.
        let (chunks, images) = around(&["one.png", "one.png", "small.png"]);
        let total = 1 + 30 + 1 + "one.png".len() + 1 + "small.png".len() + 1;
        let limits = Limits {
            image: IMAGE_LIMIT,
            total: total as u64,
        };
        let filled = fill(Some(&rules), &chunks, &images, limits);
        assert_eq!(
            String::from_utf8(filled.html).unwrap(),
            format!("<{}|one.png|small.png>", uri(b"111111"))
        );
        assert_eq!(filled.embedded, 1);
        let sources: Vec<&str> = filled
            .left
            .iter()
            .map(|left| left.source.as_str())
            .collect();
        assert_eq!(sources, ["one.png", "small.png"]);
        assert!(
            filled.left[0]
                .why
                .contains("with it, the file would be over")
        );
    }

    /// HTML over the total by itself is written whole, every image left;
    /// one image that grows past the total between the look at its size
    /// and the read is left too, and the file stays within the total.
    #[test]
    fn the_html_is_never_cut_and_an_image_that_grows_is_still_held_to_the_total() {
        let dir = TempDir::new("export-total-text");
        let doc = dir.file("docs/a.md");
        let one = written(&dir, "docs/one.png", b"111111");
        let rules = (doc, std::collections::HashSet::new());
        let text = "x".repeat(100);
        let chunks = [text.clone(), text.clone()];
        let images = ["one.png".to_owned()];
        let limits = Limits {
            image: IMAGE_LIMIT,
            total: 150,
        };
        let filled = fill(Some(&rules), &chunks, &images, limits);
        assert_eq!(filled.html, format!("{text}one.png{text}").as_bytes());
        assert_eq!(filled.embedded, 0);
        assert!(
            filled.left[0].why.contains("would be over"),
            "{:?}",
            filled.left
        );

        // Room for its 30-byte URI as it is on disk, but it grows first.
        let (chunks, images) = around(&["one.png"]);
        let limits = Limits {
            image: IMAGE_LIMIT,
            total: 32,
        };
        REACHED.with(|reached| {
            *reached.borrow_mut() = Some(Box::new(move |point| {
                if point == "opening image" {
                    fs::write(&one, b"1111111111").unwrap();
                }
            }));
        });
        let filled = fill(Some(&rules), &chunks, &images, limits);
        REACHED.with(|reached| *reached.borrow_mut() = None);
        assert_eq!(filled.html, b"<one.png>");
        assert_eq!(filled.embedded, 0);
        assert!(
            filled.left[0].why.contains("would be over"),
            "{:?}",
            filled.left
        );
    }

    /// The app's limits, which `export` puts images in by.
    #[test]
    fn the_limits_are_twenty_and_two_hundred_mb() {
        assert_eq!(LIMITS.image, 20 * 1024 * 1024);
        assert_eq!(LIMITS.total, 200 * 1024 * 1024);
    }

    /// An untitled document has no folder: nothing is read, and every image
    /// keeps its source, an absolute one too.
    #[test]
    fn an_untitled_documents_images_are_all_left() {
        let dir = TempDir::new("export-untitled");
        let app = start(&dir);
        let pic = written(&dir, "pic.png", b"png");
        let id = new_document(&app.state).unwrap();
        let absolute = pic.to_str().unwrap();
        let out = dir.0.join("untitled.html");
        let exported = app
            .export(
                id,
                &out,
                &["<img src=\"", "\"><img src=\"", "\">"],
                &["pic.png", absolute],
            )
            .unwrap();
        assert_eq!(exported.embedded, 0);
        assert_eq!(
            exported.left,
            [left("pic.png", NO_FOLDER), left(absolute, NO_FOLDER)]
        );
        let mut escaped = Vec::new();
        escape_attribute(absolute, &mut escaped);
        assert_eq!(
            fs::read_to_string(&out).unwrap(),
            format!(
                "<img src=\"pic.png\"><img src=\"{}\">",
                String::from_utf8(escaped).unwrap()
            )
        );
    }

    #[test]
    fn chunks_and_images_that_dont_fit_are_refused_and_nothing_is_written() {
        let dir = TempDir::new("export-counts");
        let app = start(&dir);
        let a = written(&dir, "a.md", b"text\n");
        written(&dir, "pic.png", b"png");
        let existing = written(&dir, "existing.html", b"as it was");
        let id = app.open(&a);
        let before = app.state_of(id);
        let cases: [(&[&str], &[&str]); 4] = [
            (&[], &[]),
            (&["a", "b"], &[]),
            (&["a"], &["pic.png"]),
            (&["a", "b", "c", "d"], &["pic.png", "pic.png"]),
        ];
        for (chunks, images) in cases {
            for out in [&dir.0.join("new.html"), &existing] {
                let refused = app.export(id, out, chunks, images).unwrap_err();
                assert!(refused.contains("nothing was written"), "{refused}");
                assert_eq!(
                    check_counts(chunks.len(), images.len()),
                    Err(refused),
                    "the command refuses the same, before its dialog"
                );
            }
        }
        assert_eq!(check_counts(1, 0), Ok(()));
        assert_eq!(check_counts(3, 2), Ok(()));
        assert_eq!(fs::read(&existing).unwrap(), b"as it was");
        assert_eq!(
            listing(&dir.0),
            ["a.md", "data", "existing.html", "pic.png"]
        );
        assert_eq!(app.state_of(id), before);
    }

    /// Never over an open document: another tab's file, the document's own,
    /// either through a link, and a file a document had that has gone
    /// since. Nor from a document that has closed. Nothing is written, and
    /// every file is as it was.
    #[test]
    fn a_path_a_tab_has_open_is_refused_and_nothing_is_written() {
        let dir = TempDir::new("export-open");
        let app = start(&dir);
        let a = written(&dir, "a.md", b"A's text\n");
        let b = written(&dir, "b.md", b"B's text\n");
        let c = written(&dir, "c.md", b"C's text\n");
        let (a_id, b_id, c_id) = (app.open(&a), app.open(&b), app.open(&c));
        let before = (app.state_of(a_id), app.state_of(b_id));
        let html = ["<p>export</p>"];

        let other = app.export(a_id, &b, &html, &[]).unwrap_err();
        assert!(
            other.contains("is open in another tab, so nothing was written"),
            "{other}"
        );
        let own = app.export(a_id, &a, &html, &[]).unwrap_err();
        assert!(
            own.contains("is this document's own file, so nothing was written"),
            "{own}"
        );
        // By another spelling of the path.
        let roundabout = dir.0.join("sub/../b.md");
        fs::create_dir(dir.0.join("sub")).unwrap();
        assert!(app.export(a_id, &roundabout, &html, &[]).is_err());
        #[cfg(unix)]
        {
            let link = dir.0.join("link.html");
            std::os::unix::fs::symlink(&b, &link).unwrap();
            let linked = app.export(a_id, &link, &html, &[]).unwrap_err();
            assert!(linked.contains("is open in another tab"), "{linked}");
            fs::remove_file(&link).unwrap();
        }
        // The PDF writer refuses the same.
        for path in [&a, &b] {
            let refused = write_export(&app.state, a_id, path, b"%PDF").unwrap_err();
            assert!(refused.contains("so nothing was written"), "{refused}");
        }
        // A file a tab had open, deleted since: still that tab's.
        fs::remove_file(&c).unwrap();
        let gone = app.export(a_id, &c, &html, &[]).unwrap_err();
        assert!(gone.contains("is open in another tab"), "{gone}");
        assert!(!c.exists());

        assert_eq!(fs::read(&a).unwrap(), b"A's text\n");
        assert_eq!(fs::read(&b).unwrap(), b"B's text\n");
        assert_eq!(listing(&dir.0), ["a.md", "b.md", "data", "sub"]);
        assert_eq!((app.state_of(a_id), app.state_of(b_id)), before);
        // Both still save without a conflict.
        assert!(matches!(app.save(a_id, "A typed\n", None), Ok(Ok(_))));
        assert!(matches!(app.save(b_id, "B typed\n", None), Ok(Ok(_))));

        // Once the other tab has closed, its file can be replaced: the
        // dialog asked. And a closed document exports nothing.
        forget_document(&*app.titles, &app.state, c_id, CloseAs::Discard).unwrap();
        forget_document(&*app.titles, &app.state, b_id, CloseAs::Discard).unwrap();
        assert!(app.export(a_id, &b, &html, &[]).is_ok());
        assert_eq!(fs::read(&b).unwrap(), b"<p>export</p>");
        let new = dir.0.join("new.html");
        assert_eq!(
            app.export(b_id, &new, &html, &[]),
            Err(document::CLOSED.into())
        );
        assert_eq!(
            write_export(&app.state, b_id, &new, b"%PDF"),
            Err(document::CLOSED.into())
        );
        assert!(!new.exists());
    }

    /// A hard link to a tab's file is that file by another name, which its
    /// canonical path doesn't show: refused as the file itself
    /// is, the document's own and another tab's. Nothing is written.
    #[test]
    fn a_hard_link_to_a_file_a_tab_has_open_is_refused_and_nothing_is_written() {
        let dir = TempDir::new("export-hard-link");
        let app = start(&dir);
        let a = written(&dir, "notes.md", b"# The user's notes\n");
        let b = written(&dir, "b.md", b"B's text\n");
        let (a_id, b_id) = (app.open(&a), app.open(&b));
        let own = dir.0.join("notes.html");
        let other = dir.0.join("b.html");
        fs::hard_link(&a, &own).unwrap();
        fs::hard_link(&b, &other).unwrap();
        let before = (app.state_of(a_id), app.state_of(b_id));
        let html = ["<p>export</p>"];

        let refused = app.export(a_id, &own, &html, &[]).unwrap_err();
        assert!(
            refused.contains("is this document's own file, so nothing was written"),
            "{refused}"
        );
        let refused = app.export(a_id, &other, &html, &[]).unwrap_err();
        assert!(
            refused.contains("is open in another tab, so nothing was written"),
            "{refused}"
        );
        // The PDF writer refuses the same.
        for path in [&own, &other] {
            let refused = write_export(&app.state, a_id, path, b"%PDF").unwrap_err();
            assert!(refused.contains("so nothing was written"), "{refused}");
        }

        assert_eq!(fs::read(&a).unwrap(), b"# The user's notes\n");
        assert_eq!(fs::read(&b).unwrap(), b"B's text\n");
        assert_eq!((app.state_of(a_id), app.state_of(b_id)), before);
        // Both still save without a conflict.
        assert!(matches!(app.save(a_id, "A typed\n", None), Ok(Ok(_))));
        assert!(matches!(app.save(b_id, "B typed\n", None), Ok(Ok(_))));

        // Once the other tab has closed, its file can be replaced by its
        // other name too: the dialog asked.
        forget_document(&*app.titles, &app.state, b_id, CloseAs::Discard).unwrap();
        assert!(app.export(a_id, &other, &html, &[]).is_ok());
        assert_eq!(fs::read(&b).unwrap(), b"<p>export</p>");
        assert_eq!(fs::read(&a).unwrap(), b"A typed\n");
    }

    /// A file the user agreed to replace holds the export, and is the same
    /// file, with its permissions. A read-only one is refused, as Save
    /// refuses it, and holds what it held.
    #[test]
    fn a_replaced_file_holds_the_export_and_keeps_its_permissions() {
        let dir = TempDir::new("export-replace");
        let app = start(&dir);
        let a = written(&dir, "a.md", b"text\n");
        let id = app.open(&a);
        let out = written(&dir, "out.html", b"the old export, which was longer\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&out, fs::Permissions::from_mode(0o640)).unwrap();
        }
        let exported = app.export(id, &out, &["<p>new</p>"], &[]).unwrap();
        assert_eq!(exported.bytes, 10);
        assert_eq!(fs::read(&out).unwrap(), b"<p>new</p>");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&out).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o640);
        }
        // The recovery copy of the old bytes was kept, then removed.
        assert!(app.data.join("recovery").is_dir());
        assert!(listing(&app.data.join("recovery")).is_empty());

        let mut read_only = fs::metadata(&out).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&out, read_only.clone()).unwrap();
        let refused = app.export(id, &out, &["<p>newer</p>"], &[]).unwrap_err();
        // For the folder to be removed, on Windows.
        #[allow(clippy::permissions_set_readonly_false)]
        read_only.set_readonly(false);
        fs::set_permissions(&out, read_only).unwrap();
        assert!(refused.contains("the file can't be written"), "{refused}");
        assert!(refused.contains("nothing was written"), "{refused}");
        assert_eq!(fs::read(&out).unwrap(), b"<p>new</p>");
        assert!(listing(&app.data.join("recovery")).is_empty());
        assert_eq!(listing(&dir.0), ["a.md", "data", "out.html"]);
    }

    /// Set, to a folder, in the process `a_write_that_fails_*` starts.
    #[cfg(unix)]
    const CUT_OFF: &str = "ANOTHERMD_TEST_EXPORT_CUT_OFF";

    /// A write that fails, for real, as document.rs's
    /// `a_write_cut_off_part_way_leaves_the_file_as_it_was` makes a save's
    /// fail: the test runs itself again in a process that may write files
    /// of at most 1 KiB, so an export longer than that is stopped part-way
    /// with "File too large", as a full disk would stop it. The file it was
    /// to replace holds its old bytes, a new file is removed again, and the
    /// recovery copy is cleaned up.
    #[cfg(unix)]
    #[test]
    fn a_write_that_fails_leaves_the_old_file_as_it_was() {
        if let Some(dir) = std::env::var_os(CUT_OFF) {
            // In the limited process.
            let dir = PathBuf::from(dir);
            let recovery = Recovery::at(Some(dir.join("recovery")));
            let state = Mutex::new(Documents::new(recovery));
            let id = match open_path(&mut state.lock().unwrap(), dir.join("docs/a.md")).unwrap() {
                Opened::Opened { id, .. } => id,
                Opened::AlreadyOpen { id, .. } => panic!("open already, as {id}"),
                Opened::Unreadable { reason, .. } => panic!("not opened: {reason}"),
            };
            let long = ["<p>new export</p>\n".repeat(4 * 1024)];
            let targets = [
                ("docs/old.html", "the file was left as it was"),
                // Made, then removed again.
                ("docs/new.html", "nothing was written"),
            ];
            for (target, said) in targets {
                let error = export(&state, id, &dir.join(target), &long, &[]).unwrap_err();
                assert!(error.contains("File too large"), "{error}");
                assert!(error.contains(said), "{error}");
                assert!(!error.contains("damaged"), "{error}");
            }
            return;
        }
        let dir = TempDir::new("export-cut-off");
        written(&dir, "docs/a.md", b"text\n");
        let old = written(&dir, "docs/old.html", b"THE OLD EXPORT\n");
        let test = module_path!().split_once("::").unwrap().1;
        let output = crate::testing::rerun(
            &format!("{test}::a_write_that_fails_leaves_the_old_file_as_it_was"),
            "trap '' XFSZ && ulimit -f 2",
            &[(CUT_OFF, dir.0.as_os_str())],
        );
        let printed = crate::testing::printed(&output);
        assert!(output.status.success(), "{printed}");
        // It ran the test, rather than finding nothing to run.
        assert!(printed.contains("test result: ok. 1 passed"), "{printed}");
        assert_eq!(fs::read(&old).unwrap(), b"THE OLD EXPORT\n");
        assert_eq!(listing(&dir.0.join("docs")), ["a.md", "old.html"]);
        assert!(dir.0.join("recovery").is_dir());
        assert!(listing(&dir.0.join("recovery")).is_empty());
    }

    /// An export changes nothing about its document or the app: the
    /// document's file, what Save checks it holds, its unsaved flag, its
    /// kept unsaved text, the images it may load, the recent files, the
    /// session and the window's title are all as they were, whether the
    /// export wrote a new file, replaced one, or was refused.
    #[test]
    fn the_document_is_unchanged_afterwards() {
        let dir = TempDir::new("export-unchanged");
        let app = start(&dir);
        let pic = written(&dir, "docs/pic.png", b"png");
        let a = written(&dir, "docs/a.md", b"as opened ![](pic.png)\n");
        let other = written(&dir, "docs/other.md", b"other\n");
        let id = app.open(&a);
        let other_id = app.open(&other);
        show_tabs(&*app.titles, &app.state, vec![id, other_id], Some(id), &[]).unwrap();
        // Unsaved changes, kept as they were typed, and an image shown.
        report_modified(&*app.titles, &app.state, id, true, None).unwrap();
        assert_eq!(
            keep(&app.state, id, 1, b"typed ![](pic.png)\n", false),
            Ok(true)
        );
        assert_eq!(
            app.state.lock().unwrap().grant_image(id, "pic.png"),
            Ok(pic.clone())
        );
        let before = (app.state_of(id), app.state_of(other_id));
        let recent = [&other, &a];
        assert_eq!(app.state.lock().unwrap().recent.paths(), recent);
        assert!(app.state.lock().unwrap().copy_of(id).is_some());

        let out = dir.0.join("docs/a.html");
        let chunks = ["<img src=\"", "\">"];
        // A new file, then the same file replaced, then a refusal.
        for _ in 0..2 {
            let exported = app.export(id, &out, &chunks, &["pic.png"]).unwrap();
            assert_eq!(exported.embedded, 1);
        }
        assert!(app.export(id, &other, &chunks, &["pic.png"]).is_err());
        assert!(app.export(id, &out, &chunks, &[]).is_err());

        assert_eq!((app.state_of(id), app.state_of(other_id)), before);
        assert_eq!(app.state.lock().unwrap().recent.paths(), recent);
        assert_eq!(fs::read(&a).unwrap(), b"as opened ![](pic.png)\n");
        assert!(listing(&app.data.join("recovery")).is_empty());
        {
            let documents = app.state.lock().unwrap();
            // The image is still granted, by its own grant alone.
            assert!(documents.may_serve(&pic));
            // The exported file isn't opened, and no tab has it.
            assert_eq!(documents.holding(&out, None), None);
            assert_eq!(documents.tabs(), (&[id, other_id][..], Some(id)));
        }
        // Save still writes, with no conflict, and only then does the kept
        // text go.
        assert_eq!(
            app.save(id, "typed ![](pic.png)\n", Some(1)),
            Ok(Ok(a.display().to_string()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"typed ![](pic.png)\n");
        assert_eq!(app.state.lock().unwrap().copy_of(id), None);
    }

    /// Run `work` on a thread of its own, and wait at most ten seconds for
    /// it: `None` if it hasn't finished by then. A test that would be left
    /// waiting on a pipe fails instead, and the thread is left behind.
    #[cfg(unix)]
    fn within<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = done.send(work());
        });
        finished
            .recv_timeout(std::time::Duration::from_secs(10))
            .ok()
    }

    /// A pipe with no writer at `path`, as mkfifo(1) makes it.
    #[cfg(unix)]
    fn pipe_at(path: &Path) {
        let made =
            crate::testing::output(std::process::Command::new("mkfifo").arg(path)).expect("mkfifo");
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
    }

    #[cfg(unix)]
    fn is_pipe(path: &Path) -> bool {
        use std::os::unix::fs::FileTypeExt;
        fs::symlink_metadata(path).unwrap().file_type().is_fifo()
    }

    /// `work`, with a pipe put in `path`'s place the first time a write in
    /// place has looked at a path and is about to open it (in_place.rs,
    /// `opening to write`): after the look found a file there, or nothing.
    #[cfg(unix)]
    fn swapping_in_a_pipe<T>(path: &Path, work: impl FnOnce() -> T) -> T {
        let path = path.to_owned();
        let mut swapped = false;
        REACHED.with(|reached| {
            *reached.borrow_mut() = Some(Box::new(move |point| {
                if point == "opening to write" && !std::mem::replace(&mut swapped, true) {
                    let _ = fs::remove_file(&path);
                    pipe_at(&path);
                }
            }));
        });
        let done = work();
        REACHED.with(|reached| *reached.borrow_mut() = None);
        done
    }

    /// A pipe where Save, Save As or an export is to write, there
    /// already or put there between the writer's look at the path and its
    /// open, is refused at once, not read: reading it would never end, with
    /// the documents' lock held. Nothing changes: the document's text and
    /// what Save checks its file holds, its kept unsaved text, the recovery
    /// copies, the session and the recent files are as they were, the pipe
    /// is still a pipe, and every other command goes on. A device is
    /// refused the same way.
    #[cfg(unix)]
    #[test]
    fn a_pipe_is_refused_at_once_by_save_save_as_and_export_with_nothing_changed() {
        let dir = TempDir::new("export-pipe");
        let app = start(&dir);
        let a = written(&dir, "a.md", b"as opened\n");
        let id = app.open(&a);
        show_tabs(&*app.titles, &app.state, vec![id], Some(id), &[]).unwrap();
        report_modified(&*app.titles, &app.state, id, true, None).unwrap();
        assert_eq!(keep(&app.state, id, 1, b"typed\n", false), Ok(true));
        let before = app.state_of(id);
        let refused = |result: Option<Result<String, String>>, by: &str| {
            let refused = result
                .unwrap_or_else(|| panic!("{by} is left waiting on a pipe"))
                .unwrap_err();
            assert!(refused.contains(in_place::NOT_A_FILE), "{by}: {refused}");
            assert!(refused.contains("nothing was written"), "{by}: {refused}");
            assert_eq!(app.state_of(id), before, "{by}");
            assert!(
                listing(&app.data.join("recovery")).is_empty(),
                "{by} left a recovery copy"
            );
        };
        let shown = |written: Result<Written, String>| written.map(|w| format!("{w:?}"));
        let html = ["<p>export</p>"];

        // Save: another program put a pipe in the document's file's place.
        fs::remove_file(&a).unwrap();
        pipe_at(&a);
        let saving = {
            let app = app.clone();
            within(move || shown(app.save(id, "typed\n", Some(1))))
        };
        refused(saving, "Save");
        // Or puts it there as Save is about to open the file it found.
        fs::remove_file(&a).unwrap();
        fs::write(&a, "as opened\n").unwrap();
        let saving = {
            let (app, a) = (app.clone(), a.clone());
            within(move || swapping_in_a_pipe(&a, || shown(app.save(id, "typed\n", Some(1)))))
        };
        refused(saving, "Save, with the pipe swapped in");
        assert!(is_pipe(&a));

        // Save As and an export, onto a pipe picked in their dialogs, and
        // onto a file, or a new name, that becomes one as they open it.
        let pipe = dir.0.join("pipe.html");
        pipe_at(&pipe);
        let file = dir.0.join("file.html");
        let new = dir.0.join("new.html");
        for (target, swap) in [(&pipe, false), (&file, true), (&new, true)] {
            for export in [false, true] {
                let _ = fs::remove_file(target);
                match (swap, target == &file) {
                    (false, _) => pipe_at(target),
                    (true, true) => fs::write(target, "a file, about to be replaced\n").unwrap(),
                    (true, false) => {}
                }
                let by = format!(
                    "{} onto {}",
                    if export { "an export" } else { "Save As" },
                    target.display()
                );
                let writing = {
                    let (app, target) = (app.clone(), target.clone());
                    within(move || {
                        let write = || {
                            if export {
                                app.export(id, &target, &html, &[]).map(|e| e.path)
                            } else {
                                shown(app.save_as(id, &target, "typed\n"))
                            }
                        };
                        if swap {
                            swapping_in_a_pipe(&target, write)
                        } else {
                            write()
                        }
                    })
                };
                refused(writing, &by);
                assert!(is_pipe(target), "{by}");
            }
        }

        // A device, through a link to it.
        let null = dir.0.join("null.html");
        std::os::unix::fs::symlink("/dev/null", &null).unwrap();
        let exporting = {
            let (app, null) = (app.clone(), null.clone());
            within(move || app.export(id, &null, &html, &[]).map(|e| e.path))
        };
        refused(exporting, "an export onto a device");

        // The document's turn and the documents' lock were given back: a
        // keep goes on, and once its file is a file again, holding what it
        // held, Save writes with no conflict.
        assert_eq!(keep(&app.state, id, 2, b"typed more\n", false), Ok(true));
        fs::remove_file(&a).unwrap();
        fs::write(&a, "as opened\n").unwrap();
        assert_eq!(
            app.save(id, "typed more\n", Some(2)),
            Ok(Ok(a.display().to_string()))
        );
        assert_eq!(fs::read(&a).unwrap(), b"typed more\n");
        // And an export to a file, after all that.
        fs::remove_file(&file).unwrap();
        assert!(app.export(id, &file, &html, &[]).is_ok());
        assert_eq!(fs::read(&file).unwrap(), b"<p>export</p>");
    }

    /// An image that is a pipe, or becomes one between the look at its path
    /// and its open, is left as written, unread, and doesn't leave the
    /// export waiting.
    #[cfg(unix)]
    #[test]
    fn an_image_that_is_a_pipe_is_left_unread() {
        let dir = TempDir::new("export-image-pipe");
        let app = start(&dir);
        let a = written(&dir, "a.md", b"![](pipe.png) ![](pic.png)\n");
        pipe_at(&dir.0.join("pipe.png"));
        let pic = written(&dir, "pic.png", b"png");
        let id = app.open(&a);
        let out = dir.0.join("a.html");
        let exporting = {
            let (app, out) = (app.clone(), out.clone());
            within(move || {
                REACHED.with(|reached| {
                    *reached.borrow_mut() = Some(Box::new(move |point| {
                        if point == "opening image" {
                            fs::remove_file(&pic).unwrap();
                            pipe_at(&pic);
                        }
                    }));
                });
                app.export(id, &out, &["<", "|", ">"], &["pipe.png", "pic.png"])
            })
        };
        let exported = exporting
            .expect("the export is left waiting on a pipe")
            .unwrap();
        assert_eq!(exported.embedded, 0);
        assert_eq!(exported.left.len(), 2);
        assert!(exported.left[0].why.contains("not a file"), "{exported:?}");
        assert!(
            exported.left[1].why.contains(watch::NOT_A_FILE),
            "{exported:?}"
        );
        assert_eq!(fs::read(&out).unwrap(), b"<pipe.png|pic.png>");
    }

    /// Rough figures, printed, not kept: how long Rust takes over an export
    /// once its dialog has answered (`export`: the images resolved, read
    /// and encoded, then the write), for bench/feature.md with its image,
    /// the 5 MB file (bench/gen-large.mjs, which needs Node), and the 5 MB
    /// file with one image of the largest size that goes in. The HTML is a
    /// stand-in of the markdown's own size, since the webview renders the
    /// real one. Not the IPC that brings the HTML from the webview. Run by
    /// hand, in a release build:
    ///
    ///   cargo test --release --manifest-path src-tauri/Cargo.toml export_figures -- --ignored --nocapture
    #[test]
    #[ignore = "timings, run by hand"]
    fn export_figures() {
        let dir = TempDir::new("export-figures");
        let app = start(&dir);
        let bench = Path::new(env!("CARGO_MANIFEST_DIR")).join("../bench");
        let feature = written(
            &dir,
            "feature/feature.md",
            &fs::read(bench.join("feature.md")).unwrap(),
        );
        written(
            &dir,
            "feature/assets/feature-image.png",
            &fs::read(bench.join("assets/feature-image.png")).unwrap(),
        );
        let large = dir.0.join("large/large-5mb.md");
        fs::create_dir(dir.0.join("large")).unwrap();
        let generated = crate::testing::output(
            std::process::Command::new("node")
                .arg(bench.join("gen-large.mjs"))
                .arg("--out")
                .arg(&large),
        )
        .expect("the 5 MB file needs Node, to run bench/gen-large.mjs");
        assert!(generated.status.success());
        let big = written(&dir, "large/big.png", b"");
        let image = vec![0x5a; IMAGE_LIMIT as usize];
        fs::write(&big, &image).unwrap();

        let image = "assets/feature-image.png";
        let cases: [(&str, &Path, Vec<&str>); 3] = [
            ("feature.md, its image twice", &feature, vec![image, image]),
            ("the 5 MB file, no images", &large, vec![]),
            ("the 5 MB file, one 20 MB image", &large, vec!["big.png"]),
        ];
        for (label, document, images) in cases {
            let id = app.open(document);
            let text = fs::read_to_string(document).unwrap();
            // The text in as many pieces as there are images, and one.
            let mut chunks = vec![""; images.len()];
            chunks.push(&text);
            let out = document.with_extension("html");
            let mut times = Vec::new();
            let mut bytes = 0;
            // The first makes the file; the others replace it.
            for _ in 0..6 {
                let began = std::time::Instant::now();
                let exported = app.export(id, &out, &chunks, &images).unwrap();
                times.push(began.elapsed().as_secs_f64() * 1000.0);
                assert_eq!(exported.embedded, images.len());
                bytes = exported.bytes;
            }
            forget_document(&*app.titles, &app.state, id, CloseAs::Discard).unwrap();
            let first = times.remove(0);
            times.sort_by(f64::total_cmp);
            println!(
                "{label}: {bytes} bytes written; a new file {first:.1} ms; replacing it, median of 5: {:.1} ms (min {:.1}, max {:.1})",
                times[2], times[0], times[4]
            );
        }
    }

    /// What an export at the total takes, printed, not kept: ten different
    /// images of 19 MB beside a document, each a `data:` URI of about 25 MB,
    /// of which seven go in before the eighth would take the file past
    /// `TOTAL_LIMIT`. For a new file, then
    /// for replacing it: the process's peak memory over what it held
    /// before (`VmHWM`, reset through `clear_refs`), how long `fill` takes
    /// (no lock held), and how long `write_export` holds the documents'
    /// lock. Linux only. Run by hand, in a release build:
    ///
    ///   cargo test --release --manifest-path src-tauri/Cargo.toml export_memory -- --ignored --nocapture
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "memory and timings, run by hand"]
    fn export_memory() {
        /// A line of /proc/self/status, in MB.
        fn status_mb(key: &str) -> f64 {
            let status = fs::read_to_string("/proc/self/status").unwrap();
            let line = status.lines().find(|line| line.starts_with(key)).unwrap();
            let kb: f64 = line.split_whitespace().nth(1).unwrap().parse().unwrap();
            kb / 1024.0
        }
        let dir = TempDir::new("export-memory");
        let app = start(&dir);
        let doc = written(&dir, "docs/a.md", b"# Images\n");
        let image = vec![0x5a; 19 * 1024 * 1024];
        let sources: Vec<String> = (0..10).map(|i| format!("{i}.png")).collect();
        for source in &sources {
            fs::write(dir.0.join("docs").join(source), &image).unwrap();
        }
        drop(image);
        let id = app.open(&doc);
        let mut chunks = vec!["<p>".to_owned()];
        chunks.extend(sources.iter().skip(1).map(|_| "</p><p>".to_owned()));
        chunks.push("</p>".to_owned());
        let rules = app.state.lock().unwrap().image_rules(id).unwrap();
        let out = dir.0.join("docs/a.html");
        for label in ["a new file", "replacing it"] {
            fs::write("/proc/self/clear_refs", "5").unwrap();
            let before = status_mb("VmRSS:");
            let began = std::time::Instant::now();
            let filled = fill(rules.as_ref(), &chunks, &sources, LIMITS);
            let filling = began.elapsed();
            let began = std::time::Instant::now();
            write_export(&app.state, id, &out, &filled.html).unwrap();
            let writing = began.elapsed();
            let peak = status_mb("VmHWM:");
            println!(
                "{label}: {} bytes, {} images in, {} left; peak {:.0} MB over the {before:.0} MB held before; fill {:.0} ms with no lock; the lock held for the write {:.0} ms",
                filled.html.len(),
                filled.embedded,
                filled.left.len(),
                peak - before,
                filling.as_secs_f64() * 1000.0,
                writing.as_secs_f64() * 1000.0
            );
            assert!(filled.html.len() as u64 <= TOTAL_LIMIT);
            assert_eq!(filled.embedded, 7);
        }
    }
}
