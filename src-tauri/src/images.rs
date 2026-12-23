use std::collections::HashSet;
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use tauri::State;
use tauri::http::{Request, Response, StatusCode, header};

use crate::document::Documents;

// Images.
//
// A document's images load in the webview as `asset://localhost/<path>`
// URLs (`http://asset.localhost/<path>` on Windows), which the webview
// builds with `convertFileSrc` from the path `image_file` returns. The
// webview never names a file itself: it passes the image's source as the
// document has it, and Rust resolves that against the open file's folder.
// The CSP's `img-src` allows those two origins (tauri.conf.json).
//
// What is served is exactly the image files `image_file` granted for the
// open documents (`Document::images` in document.rs), and nothing else, not
// even a folder: a file any open document has been granted is served, as
// several tabs may show theirs. `image_file` grants a source, for
// the document whose id it is given, in one of two ways (document.rs,
// `Document::grant_image`):
// - The linked rule: the document links to the source as an image
//   (`Document::linked`). It is resolved against the document's folder
//   (`resolve_image`), and may name an image file anywhere, as the user
//   wrote it.
// - The folder rule (decided on 2026-11-09):
//   the document doesn't link to it, but its file is an image inside the
//   document's folder or one of its subfolders, reached without a link,
//   and not hidden (`folder_image`). An untitled document has no folder, so
//   this grants it nothing.
// Closing a document drops its set, so its images stop loading unless
// another open document has been granted them too. A Save As to another
// file empties its set (document.rs, `Documents::write`): from then on the
// document's images resolve against the new file's folder, and the folder
// rule follows it there.
//
// "The document" is the file as Rust has it: as `open_file` read it, or as
// a save, or Save As, last wrote it. Rust never sees the edits in between, and
// can't take the webview's word for them, since the webview is what the
// scope is there to limit. So an image typed since the last save is granted
// only by the folder rule: one beside the document or in a subfolder shows
// straight away, but one outside its folder, or hidden, is refused, and
// drawn broken, until the document is saved. A save also drops the images
// the document no longer links to, folder-granted ones included: an image
// removed, saved, then put back needs `image_file` again, which grants a
// folder image again straight away. So after each save the app forgets
// every path it was given and asks again for the images that didn't load,
// and after a Save As for every image in view (src/document.ts); an image
// drawn after that asks afresh. One that showed before the save keeps
// showing: it has loaded, and is asked for again if it is drawn again.
//
// What a save can still do is link the document to any image file, which
// the webview could then load: but only by writing that link into the
// user's file. What the webview can make Rust read without a save is an
// image file in the document's folder or below it that isn't hidden: never
// one in `.git`, `.ssh` or `.config` below it, or reached through a link.
//
// The `asset` scheme is this file's handler (`image_response`), not
// Tauri's asset protocol. Tauri's checks each request against a scope that
// can only grow: tauri 2.12.5's `Scope` has `allow_file` and `forbid_file`
// and nothing that removes either, and a forbidden path stays forbidden
// even after it is allowed again (src/scope/fs.rs). So with Tauri's, the
// previous document's images would stay readable until the app restarts,
// and if they were forbidden instead, a document reopened later would have
// broken images. The handler keeps the URLs Tauri's would have, which
// `convertFileSrc` builds, and serves them from the documents' grants
// instead.
// Tauri's own is off: its `protocol-asset` feature isn't enabled, and
// tauri.conf.json has no `assetProtocol`: this handler took its place on
// 2026-11-08.
//
// Unlike Tauri's handler, this one sends no `Access-Control-Allow-Origin`,
// so the page can display the images but can't read their pixels (a canvas
// they are drawn on is tainted), and it answers only GET requests for whole
// files: no ranges, which only audio and video need.
//
// The handler checks a request against the granted set before it touches
// the file system: a path the webview makes up isn't even looked at, so it
// can't make the app open a network path either (`resolve_image`). The
// folder rule checks a source as text before it touches the file system
// too, so a source outside the folder, or hidden, isn't looked at either:
// the webview can't use `image_file` to find out what is on the disk
// outside the document's folder, or in a hidden folder below it. Each
// response also says `nosniff` and carries a CSP that allows nothing but
// inline styles, in a sandbox. An `<img>` ignores both, but an SVG opened as
// a page of its own, rather than as an image, then runs no script and loads
// nothing.

/// The files that count as images, by extension (any case), with the
/// content type each is served as. The `.md` file is never one of them.
const IMAGE_TYPES: [(&str, &str); 6] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
];

/// `path`'s content type, if its extension is an image's.
pub(crate) fn image_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGE_TYPES
        .iter()
        .find(|(ext, _)| *ext == extension)
        .map(|(_, content_type)| *content_type)
}

/// `text` with each `%` and two hex digits decoded to the byte they stand
/// for, as in a URL; any other `%` stays. `None` if the result isn't UTF-8.
fn percent_decode(text: &str) -> Option<String> {
    let hex = |b: u8| (b as char).to_digit(16);
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(&[high, low]) = bytes.get(i + 1..i + 3)
            && let (Some(high), Some(low)) = (hex(high), hex(low))
        {
            out.push((high * 16 + low) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `reference`, an image's source, with its `%XX` escapes decoded
/// (`percent_decode`). Refuses a network path (`resolve_image`).
fn decode(reference: &str) -> Result<String, String> {
    let decoded = percent_decode(reference).ok_or("the image's path isn't UTF-8")?;
    let slash = |c: char| c == '/' || c == '\\';
    if decoded.starts_with(slash) && decoded[1..].starts_with(slash) {
        return Err(format!("{decoded}: a network path, which images can't use"));
    }
    Ok(decoded)
}

/// The image file that `reference`, an image's source in the document at
/// `document`, names, as a canonical path.
///
/// `reference` is the source as markdown means it (src/images.ts): a path,
/// relative to the document's folder or absolute, which may have `%XX`
/// escapes, as a URL may (`my%20image.png`). The joined path is
/// canonicalized first, so `..` and symlinks are resolved, then checked:
/// it must be an existing file with an image's extension (`IMAGE_TYPES`),
/// and not the document itself. A network path (`//server/share/a.png`, or
/// `\\server\share\a.png`) is refused before anything touches the file
/// system: on Windows, opening one connects to that server, which a document
/// could otherwise make the app do.
pub(crate) fn resolve_image(document: &Path, reference: &str) -> Result<PathBuf, String> {
    let decoded = decode(reference)?;
    let folder = document.parent().ok_or("the document has no folder")?;
    // An absolute `decoded` replaces the folder.
    let image =
        std::fs::canonicalize(folder.join(&decoded)).map_err(|e| format!("{decoded}: {e}"))?;
    if image_type(&image).is_none() {
        return Err(format!("{}: not an image file", image.display()));
    }
    if !image.is_file() {
        return Err(format!("{}: not a file", image.display()));
    }
    if std::fs::canonicalize(document).is_ok_and(|doc| doc == image) {
        return Err(format!("{}: the document itself", image.display()));
    }
    if image.to_str().is_none() {
        return Err(format!("{}: the path isn't UTF-8", image.display()));
    }
    Ok(image)
}

/// The image file that `reference`, an image's source the document at
/// `document` doesn't link to, names under the folder rule ("Images",
/// above), as a canonical path: an image file inside the document's folder
/// or one of its subfolders, reached without a link, and not hidden.
///
/// Hidden means a name that starts with `.`: a folder below the document's
/// folder, on the way to the file, or the file itself (`.git/a.png`,
/// `sub/.config/a.png`, `.a.png`). The folders above the document's own
/// aren't looked at, so a document in `~/.notes/` gets the images beside it.
///
/// Checked in this order, refusing at the first check that fails:
/// 1. As text, before anything touches the file system (`route`): the
///    decoded source (`decode`, which refuses a network path) must stay
///    inside the folder all the way, and go through nothing hidden.
/// 2. Each folder on that route below the document's folder, and the file,
///    must not be a link: a symlink, or on Windows a junction, which std's
///    `is_symlink` counts as one too. Not even a link that points back
///    inside the folder: the rule stays simple and strict.
/// 3. `resolve_image`'s checks: canonicalized, an existing file with an
///    image's extension, and not the document.
/// 4. The canonical path must be inside the canonical folder, compared by
///    components, with nothing below the folder hidden (`in_folder`). That
///    is what is granted, so this checks it, whatever the route said: on
///    Windows, a hidden folder can also be named by its short 8.3 name
///    (`GIT~1` for `.git`), which only canonicalizing turns back into
///    `.git`.
pub(crate) fn folder_image(document: &Path, reference: &str) -> Result<PathBuf, String> {
    let decoded = decode(reference)?;
    let folder = document.parent().ok_or("the document has no folder")?;
    for step in route(folder, &decoded)? {
        let kind = std::fs::symlink_metadata(folder.join(&step))
            .map_err(|e| format!("{decoded}: {e}"))?
            .file_type();
        if kind.is_symlink() {
            return Err(format!("{decoded}: {} is a link", step.display()));
        }
    }
    let image = resolve_image(document, reference)?;
    let folder = std::fs::canonicalize(folder).map_err(|e| format!("{decoded}: {e}"))?;
    if !in_folder(&folder, &image) {
        return Err(format!(
            "{}: not in the document's folder, or hidden",
            image.display()
        ));
    }
    Ok(image)
}

/// The image file that `reference`, an image's source in the document at
/// `document`, may load as, by either rule ("Images", above): a source the
/// document links to (`linked`, the sources it had as images when it was
/// opened or last saved) is resolved wherever it leads (`resolve_image`),
/// and any other only by the folder rule (`folder_image`). What the asset
/// protocol serves (document.rs, `Document::grant_image`) and what an
/// export puts inside its file (export.rs) are both decided here.
pub(crate) fn allowed_image(
    document: &Path,
    linked: &HashSet<String>,
    reference: &str,
) -> Result<PathBuf, String> {
    if linked.contains(reference) {
        resolve_image(document, reference)
    } else {
        folder_image(document, reference).map_err(|refused| {
            format!(
                "{reference}: not an image the document links to, as it was opened or last saved, nor one in its folder that may load without a link: {refused}"
            )
        })
    }
}

/// Whether `name`, a file's or folder's, is hidden: it starts with `.`.
fn hidden(name: &OsStr) -> bool {
    name.as_encoded_bytes().starts_with(b".")
}

/// The folders and the file that `decoded`, an image's decoded source, goes
/// through below `folder`, in order, each relative to `folder`: `a/b.png`
/// goes through `a`, then `a/b.png`. Worked out as text, from the source
/// alone. Refused if the route leaves the folder at any point: an absolute
/// path that doesn't start with the folder, or a `..` that would go above
/// it (`../a.png`, `sub/../../a.png`). Refused if it goes through anything
/// hidden, even a folder it then leaves (`sub/../.git/a.png`,
/// `.git/../a.png`). A `..` that goes back up a folder the route went down
/// (`sub/../a.png`) is allowed: the folder it goes back up is on the route,
/// so `folder_image` checks it isn't a link, which would make `..` lead
/// somewhere else.
fn route(folder: &Path, decoded: &str) -> Result<Vec<PathBuf>, String> {
    let outside = || format!("{decoded}: outside the document's folder");
    // An absolute `decoded` replaces the folder.
    let joined = folder.join(decoded);
    let below = joined.strip_prefix(folder).map_err(|_| outside())?;
    let mut at = PathBuf::new();
    let mut steps = Vec::new();
    for component in below.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) if hidden(name) => {
                return Err(format!("{decoded}: hidden, by its name or a folder's"));
            }
            Component::Normal(name) => {
                at.push(name);
                steps.push(at.clone());
            }
            // `pop` is false, and the route leaves the folder, when `at` is
            // the folder itself.
            Component::ParentDir if at.pop() => {}
            _ => return Err(outside()),
        }
    }
    Ok(steps)
}

/// Whether `image`, a canonical path, is inside `folder`, a canonical
/// folder, or one of its subfolders, with no folder below `folder`, nor the
/// file, hidden. Compared by components, not as text, so `/notes` doesn't
/// contain `/notes2/a.png`.
fn in_folder(folder: &Path, image: &Path) -> bool {
    image.strip_prefix(folder).is_ok_and(|below| {
        below
            .components()
            .all(|component| matches!(component, Component::Normal(name) if !hidden(name)))
    })
}

/// The source of each image `markdown` links to, as markdown means it: the
/// destination of `![alt](src)`, or of the definition `![alt][ref]` refers
/// to, without `<` and `>` around it, with backslash escapes and entity
/// references decoded, and percent escapes as typed. That is the source the
/// editor gives the app for each image it draws (`ImageURL` in
/// src/editor/index.ts), so it is `image_file`'s `reference`.
///
/// Also the source of each `<img>` in the
/// document's raw HTML, inline and in HTML blocks, as src/html/ reads it
/// for live preview and the export: so an HTML image loads, and goes
/// inside an HTML export, by exactly the rules a Markdown image does
/// (`html`, below).
///
/// Parsed as CommonMark with GFM's tables, strikethrough and task lists,
/// which is how the editor parses it (@lezer/markdown). As there, an image
/// inside another image's description is part of that image's alt text,
/// not an image of its own (src/editor/livePreview/images.ts), and so is
/// HTML there. pulldown-cmark makes one pass over the text, and the HTML
/// it reports is read once more (`html`).
pub(crate) fn linked_images(markdown: &str) -> HashSet<String> {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut linked = HashSet::new();
    // How many images the parser is inside the description of.
    let mut depth = 0usize;
    let mut reader = html::Reader::default();
    // The text of the HTML block the parser is in, if any.
    let mut block: Option<String> = None;
    for event in Parser::new_ext(markdown, options) {
        match event {
            Event::Start(Tag::Image { dest_url, .. }) => {
                if depth == 0 {
                    linked.insert(dest_url.into_string());
                }
                depth += 1;
            }
            Event::End(TagEnd::Image) => depth = depth.saturating_sub(1),
            Event::InlineHtml(tag) if depth == 0 => {
                if let Some(src) = reader.inline(&tag) {
                    linked.insert(src);
                }
            }
            // The end of a run of inline content, which a raw text element
            // opened inline doesn't outlast (`html::Reader::inline`).
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::TableCell) => {
                reader.end_run();
            }
            Event::Start(Tag::HtmlBlock) => block = Some(String::new()),
            Event::Html(text) => {
                if let Some(block) = &mut block {
                    block.push_str(&text);
                }
            }
            Event::End(TagEnd::HtmlBlock) => {
                if let Some(text) = block.take() {
                    linked.extend(reader.block(&text));
                }
            }
            _ => {}
        }
    }
    linked
}

// HTML images.
//
// An `<img>` in a document's raw HTML is one of its images, by the same
// rules as a Markdown image, so `linked_images` counts its source. Which
// tags are images, and what source each names, is src/html/'s reading,
// which live preview and the export draw from, so the images the
// webview asks for are the ones Rust counts:
// - A tag is found as src/html/tokens.ts finds one (`Scanner`, ported
//   state for state, with its memory of failed reads, so reading stays
//   linear in the text, however it is made): a start tag named `img` in
//   any letter case, whose first `src` attribute is the source, its value
//   in double quotes, single quotes or none. A comment, a processing
//   instruction, a declaration and a CDATA section are skipped whole.
// - Where: each tag pulldown-cmark reports as inline HTML, which is one
//   construct, and must be one whole tag (read.ts, `onlyTag`); and every
//   tag in an HTML block's text. Not one in a code span or a code block,
//   which pulldown-cmark reports as code, nor in an image's description,
//   which is its alt text.
// - Not inside an element whose content HTML doesn't read as HTML
//   (`RAW_TEXT`: `script`, `style`, `textarea` and the rest), which
//   src/html/ shows as its source: in a block, up to its end tag or the
//   block's end; inline, up to its end tag among the run's tags, or the
//   run's end (read.ts, `readInline` and `readBlock`).
// - The source is the attribute's value with its character references
//   decoded as HTML decodes them in an attribute (`decode_attribute`; what
//   src/html/text.ts gets from the `entities` package), then without what
//   a URL parser ignores (`cleaned`; src/html/urls.ts): what the webview
//   gives `image_file` for that image.
// Only `img`'s `src`: not `srcset`, nor any other tag or attribute, which
// src/html/ doesn't load either. Nothing else changes: an HTML image's
// source is granted, resolved and served by the same rules as a Markdown
// image's, image files only.
mod html {
    use std::collections::HashMap;

    use pulldown_cmark::{Event, Parser};

    /// The elements whose content HTML doesn't read as HTML, of those
    /// outside the allowlist (src/html/read.ts, `RAW_TEXT`).
    const RAW_TEXT: [&str; 9] = [
        "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript",
    ];

    /// What starts at a `<`.
    enum Token {
        /// A start or an end tag: its name in ASCII lower case, and for an
        /// `img` start tag, its first `src` attribute's value as written
        /// (`Some(None)` for one with no `=`). `to` is after its `>`.
        Tag {
            end: bool,
            name: String,
            src: Option<Option<String>>,
            to: usize,
        },
        /// A comment, a processing instruction, a declaration or a CDATA
        /// section, to its end or the text's.
        Other { to: usize },
    }

    // The states of a tag being read (tokens.ts), each a bit in
    // `Scanner::failed`.
    const NAME: u16 = 0;
    const BEFORE_ATTRIBUTE: u16 = 1;
    const ATTRIBUTE_NAME: u16 = 2;
    const AFTER_ATTRIBUTE_NAME: u16 = 3;
    const BEFORE_VALUE: u16 = 4;
    const DOUBLE_QUOTED: u16 = 5;
    const SINGLE_QUOTED: u16 = 6;
    const UNQUOTED: u16 = 7;
    const AFTER_QUOTED: u16 = 8;
    const SELF_CLOSING: u16 = 9;

    const fn is_space(byte: u8) -> bool {
        matches!(byte, b' ' | b'\n' | b'\t' | b'\r' | 0x0c)
    }

    /// Reads the constructs of one text, as src/html/tokens.ts's Scanner.
    struct Scanner<'a> {
        text: &'a str,
        /// For each byte, the states a read that failed passed it in.
        failed: Option<Vec<u16>>,
    }

    impl<'a> Scanner<'a> {
        fn new(text: &'a str) -> Self {
            Scanner { text, failed: None }
        }

        /// The construct that starts at `at`, where the text has a `<`;
        /// None if none does, and the `<` is text.
        fn at(&mut self, at: usize) -> Option<Token> {
            let bytes = self.text.as_bytes();
            let letter = |i: usize| bytes.get(i).is_some_and(u8::is_ascii_alphabetic);
            let rest = |i: usize| self.text.get(i..).unwrap_or("");
            match bytes.get(at + 1) {
                Some(b) if b.is_ascii_alphabetic() => self.tag(at + 1, false),
                Some(b'/') if letter(at + 2) => self.tag(at + 2, true),
                Some(b'!') => {
                    if rest(at + 2).starts_with("--") {
                        Some(self.other("-->", at + 2))
                    } else if rest(at + 2).starts_with("[CDATA[") {
                        Some(self.other("]]>", at + 9))
                    } else if letter(at + 2) {
                        Some(self.other(">", at + 3))
                    } else {
                        None
                    }
                }
                Some(b'?') => Some(self.other("?>", at + 2)),
                _ => None,
            }
        }

        /// What ends with the first `end` from `from` on, or with the text.
        fn other(&self, end: &str, from: usize) -> Token {
            let to = self
                .text
                .get(from..)
                .and_then(|rest| rest.find(end))
                .map_or(self.text.len(), |found| from + found + end.len());
            Token::Other { to }
        }

        /// The tag whose name starts at `name_from`; None if the text ends
        /// first. The states are tokens.ts's, one for one.
        fn tag(&mut self, name_from: usize, end: bool) -> Option<Token> {
            let text = self.text;
            let bytes = text.as_bytes();
            let mut name = String::new();
            // Whether this tag's `src` is wanted: an `img` start tag's.
            let mut keep = false;
            let mut src: Option<Option<String>> = None;
            // Whether the attribute being read is the tag's first `src`.
            let mut is_src = false;
            let mut from = name_from;
            let mut state = NAME;
            for (at, &byte) in bytes.iter().enumerate().skip(name_from) {
                if let Some(failed) = &mut self.failed {
                    let bit = 1 << state;
                    if failed[at] & bit != 0 {
                        return None;
                    }
                    failed[at] |= bit;
                }
                // Whether the attribute whose name ends at `at` is the
                // first `src` of a tag whose `src` is wanted.
                let first_src =
                    |at: usize| keep && src.is_none() && text[from..at].eq_ignore_ascii_case("src");
                match state {
                    NAME => {
                        if is_space(byte) {
                            state = BEFORE_ATTRIBUTE;
                        } else if byte == b'/' {
                            state = SELF_CLOSING;
                        } else if byte != b'>' {
                            continue;
                        }
                        name = text[name_from..at].to_ascii_lowercase();
                        keep = !end && name == "img";
                    }
                    BEFORE_ATTRIBUTE => {
                        if byte == b'/' {
                            state = SELF_CLOSING;
                        } else if !is_space(byte) && byte != b'>' {
                            from = at;
                            state = ATTRIBUTE_NAME;
                        }
                    }
                    ATTRIBUTE_NAME => {
                        if is_space(byte) {
                            is_src = first_src(at);
                            state = AFTER_ATTRIBUTE_NAME;
                        } else if byte == b'=' {
                            is_src = first_src(at);
                            state = BEFORE_VALUE;
                        } else if byte == b'/' || byte == b'>' {
                            if first_src(at) {
                                src = Some(None);
                            }
                            if byte == b'/' {
                                state = SELF_CLOSING;
                            }
                        }
                    }
                    AFTER_ATTRIBUTE_NAME => {
                        if is_space(byte) {
                            continue;
                        }
                        if byte == b'=' {
                            state = BEFORE_VALUE;
                            continue;
                        }
                        if is_src {
                            src = Some(None);
                            is_src = false;
                        }
                        if byte == b'/' {
                            state = SELF_CLOSING;
                        } else if byte != b'>' {
                            from = at;
                            state = ATTRIBUTE_NAME;
                        }
                    }
                    BEFORE_VALUE => {
                        if is_space(byte) {
                            continue;
                        }
                        if byte == b'"' || byte == b'\'' {
                            from = at + 1;
                            state = if byte == b'"' {
                                DOUBLE_QUOTED
                            } else {
                                SINGLE_QUOTED
                            };
                        } else if byte == b'>' {
                            if is_src {
                                src = Some(Some(String::new()));
                                is_src = false;
                            }
                        } else {
                            from = at;
                            state = UNQUOTED;
                        }
                    }
                    DOUBLE_QUOTED | SINGLE_QUOTED => {
                        let quote = if state == DOUBLE_QUOTED { b'"' } else { b'\'' };
                        if byte == quote {
                            if is_src {
                                src = Some(Some(text[from..at].to_owned()));
                                is_src = false;
                            }
                            state = AFTER_QUOTED;
                        }
                        // Inside quotes, a `>` ends nothing.
                        continue;
                    }
                    UNQUOTED => {
                        if is_space(byte) || byte == b'>' {
                            if is_src {
                                src = Some(Some(text[from..at].to_owned()));
                                is_src = false;
                            }
                            if byte != b'>' {
                                state = BEFORE_ATTRIBUTE;
                            }
                        }
                    }
                    AFTER_QUOTED => {
                        if is_space(byte) {
                            state = BEFORE_ATTRIBUTE;
                        } else if byte == b'/' {
                            state = SELF_CLOSING;
                        } else if byte != b'>' {
                            from = at;
                            state = ATTRIBUTE_NAME;
                        }
                    }
                    _ => {
                        // SELF_CLOSING
                        if is_space(byte) {
                            state = BEFORE_ATTRIBUTE;
                        } else if byte != b'>' && byte != b'/' {
                            from = at;
                            state = ATTRIBUTE_NAME;
                        }
                    }
                }
                // Outside a quoted value, a `>` ends the tag.
                if byte == b'>' {
                    return Some(Token::Tag {
                        end,
                        name,
                        src: if keep { src } else { None },
                        to: at + 1,
                    });
                }
            }
            self.failed.get_or_insert_with(|| vec![0; bytes.len()]);
            None
        }
    }

    /// Where the raw text element `name`, whose start tag ends at `from`,
    /// ends: after its end tag (`</name`, in any letter case, then what
    /// ends a tag's name), or with the text (read.ts, `rawTextEnd`).
    fn raw_text_end(scanner: &mut Scanner, name: &str, from: usize) -> usize {
        let text = scanner.text;
        let bytes = text.as_bytes();
        let mut at = from;
        while let Some(found) = text.get(at..).and_then(|rest| rest.find("</")) {
            let start = at + found;
            let after = start + 2 + name.len();
            let named = bytes
                .get(start + 2..after)
                .is_some_and(|written| written.eq_ignore_ascii_case(name.as_bytes()));
            if named
                && bytes
                    .get(after)
                    .is_some_and(|&b| is_space(b) || b == b'/' || b == b'>')
            {
                return match scanner.at(start) {
                    Some(Token::Tag { to, .. } | Token::Other { to }) => to,
                    None => text.len(),
                };
            }
            at = start + 2;
        }
        text.len()
    }

    /// Reads the raw HTML of one document, for its images.
    #[derive(Default)]
    pub(super) struct Reader {
        /// The raw text element the run of inline content being read is
        /// in, if a start tag of one came and its end tag hasn't.
        raw_text: Option<String>,
        /// What each named character reference stands for, once looked up
        /// (`named`).
        names: HashMap<String, Option<String>>,
    }

    impl Reader {
        /// `tag`, one construct of raw inline HTML, read: the image source
        /// it names, if it is an `img` start tag and nothing else, outside
        /// a raw text element (read.ts, `readInline`). After a raw text
        /// element's start tag, every tag is its content up to its end tag
        /// (`end_run`).
        pub(super) fn inline(&mut self, tag: &str) -> Option<String> {
            let mut scanner = Scanner::new(tag);
            let token = scanner.at(0).filter(|token| match token {
                Token::Tag { to, .. } => *to == tag.len() && tag.starts_with('<'),
                Token::Other { .. } => false,
            });
            let Some(Token::Tag { end, name, src, .. }) = token else {
                return None;
            };
            if let Some(open) = &self.raw_text {
                if end && name == *open {
                    self.raw_text = None;
                }
                return None;
            }
            if !end && RAW_TEXT.contains(&name.as_str()) {
                self.raw_text = Some(name);
                return None;
            }
            self.source(src)
        }

        /// A run of inline content (a paragraph's, a heading's or a table
        /// cell's) has ended: a raw text element left open in it ends too.
        pub(super) fn end_run(&mut self) {
            self.raw_text = None;
        }

        /// The image sources of one HTML block's whole text, in order
        /// (read.ts, `readBlock`).
        pub(super) fn block(&mut self, text: &str) -> Vec<String> {
            let mut sources = Vec::new();
            let mut scanner = Scanner::new(text);
            let mut at = text.find('<');
            while let Some(here) = at {
                let next = match scanner.at(here) {
                    // A `<` that starts nothing: text.
                    None => here + 1,
                    Some(Token::Other { to }) => to,
                    Some(Token::Tag { end, name, src, to }) => {
                        if !end && RAW_TEXT.contains(&name.as_str()) {
                            raw_text_end(&mut scanner, &name, to)
                        } else {
                            if let Some(source) = self.source(src) {
                                sources.push(source);
                            }
                            to
                        }
                    }
                };
                at = text
                    .get(next..)
                    .and_then(|rest| rest.find('<'))
                    .map(|found| next + found);
            }
            sources
        }

        /// The source an `img`'s `src` names, from the attribute as
        /// written: decoded, then cleaned (urls.ts, `imageSrc`). None for
        /// no `img`, or a source that names nothing (an empty one).
        fn source(&mut self, src: Option<Option<String>>) -> Option<String> {
            let value = src?.unwrap_or_default();
            let source = cleaned(&self.decode_attribute(&value));
            (!source.is_empty()).then_some(source)
        }

        /// `value`, an attribute's value as written, with its character
        /// references decoded as HTML decodes them in an attribute
        /// (html.spec.whatwg.org, "character reference state" and after),
        /// as src/html/text.ts's `decodeAttribute` does:
        /// - `&name;` for each name in the standard's table (`named`), and
        ///   with no `;` the 106 names that may go without one (`LEGACY`),
        ///   the longest that fits, unless what follows is `=`, a letter or
        ///   a digit: `?a=1&copy=2` stays as it is;
        /// - `&#digits` and `&#xhex`, with or without `;`: 0, a surrogate
        ///   and what is past U+10FFFF as U+FFFD, and 0x80 to 0x9F as
        ///   Windows-1252 has them;
        /// - anything else as written: `&`, `&#;`, `&bogus;`.
        fn decode_attribute(&mut self, value: &str) -> String {
            if !value.contains('&') {
                return value.to_owned();
            }
            let bytes = value.as_bytes();
            let mut out = String::with_capacity(value.len());
            let mut at = 0;
            while let Some(found) = value[at..].find('&') {
                let amp = at + found;
                out.push_str(&value[at..amp]);
                let (decoded, to) = match bytes.get(amp + 1) {
                    Some(b'#') => numeric(value, amp),
                    Some(b) if b.is_ascii_alphanumeric() => self.reference(value, amp),
                    _ => (None, amp + 1),
                };
                match decoded {
                    Some(decoded) => out.push_str(&decoded),
                    None => out.push_str(&value[amp..to]),
                }
                at = to;
            }
            out.push_str(&value[at..]);
            out
        }

        /// The named reference at `amp`, in an attribute: what it stands
        /// for and where it ends, or None and where the text read as
        /// written ends.
        fn reference(&mut self, value: &str, amp: usize) -> (Option<String>, usize) {
            let bytes = value.as_bytes();
            let run = bytes[amp + 1..]
                .iter()
                .take_while(|b| b.is_ascii_alphanumeric())
                .count();
            let name = &value[amp + 1..amp + 1 + run];
            if bytes.get(amp + 1 + run) == Some(&b';')
                && let Some(decoded) = self.named(name)
            {
                return (Some(decoded), amp + 2 + run);
            }
            // The longest name with no `;` that the run starts with.
            let Some(legacy) = LEGACY
                .iter()
                .filter(|legacy| name.starts_with(**legacy))
                .max_by_key(|legacy| legacy.len())
            else {
                return (None, amp + 1);
            };
            let to = amp + 1 + legacy.len();
            let next = bytes.get(to);
            if next.is_some_and(|b| *b == b'=' || b.is_ascii_alphanumeric()) {
                return (None, to);
            }
            (self.named(legacy), to)
        }

        /// What `&name;` stands for, if `name` is in HTML's table of named
        /// character references; None if it isn't. The table is
        /// pulldown-cmark's, which is the HTML standard's (CommonMark,
        /// "Entity and numeric character references"), used through the
        /// parser, which keeps it to itself: a paragraph of `&name;` alone
        /// is its character, or the text as written. The name is letters
        /// and digits only, so nothing else in it is Markdown.
        fn named(&mut self, name: &str) -> Option<String> {
            if let Some(known) = self.names.get(name) {
                return known.clone();
            }
            let written = format!("&{name};");
            let mut text = String::new();
            for event in Parser::new(&written) {
                if let Event::Text(part) = event {
                    text.push_str(&part);
                }
            }
            let decoded = (text != written).then_some(text);
            self.names.insert(name.to_owned(), decoded.clone());
            decoded
        }
    }

    /// The numeric reference at `amp` (`&#`): what it stands for and where
    /// it ends, or None and where the text read as written ends.
    fn numeric(value: &str, amp: usize) -> (Option<String>, usize) {
        let bytes = value.as_bytes();
        let hex = matches!(bytes.get(amp + 2), Some(b'x' | b'X'));
        let digits_from = amp + if hex { 3 } else { 2 };
        let radix = if hex { 16 } else { 10 };
        let digits = bytes[digits_from.min(bytes.len())..]
            .iter()
            .take_while(|b| (**b as char).is_digit(radix))
            .count();
        if digits == 0 {
            return (None, digits_from);
        }
        let mut point: u32 = 0;
        for &digit in &bytes[digits_from..digits_from + digits] {
            let digit = (digit as char).to_digit(radix).unwrap_or(0);
            // Past U+10FFFF it stays past it.
            point = point
                .saturating_mul(radix)
                .saturating_add(digit)
                .min(0x11_0000);
        }
        let mut to = digits_from + digits;
        if bytes.get(to) == Some(&b';') {
            to += 1;
        }
        let character = match point {
            0x80..=0x9f => WINDOWS_1252[(point - 0x80) as usize]
                .map(char::from_u32)
                .unwrap_or(char::from_u32(point)),
            _ => char::from_u32(point).filter(|_| point != 0),
        };
        (Some(character.unwrap_or('\u{fffd}').to_string()), to)
    }

    /// 0x80 to 0x9F as the HTML standard maps them in a numeric reference
    /// (Windows-1252), None for those it leaves as they are.
    const WINDOWS_1252: [Option<u32>; 32] = [
        Some(0x20ac),
        None,
        Some(0x201a),
        Some(0x0192),
        Some(0x201e),
        Some(0x2026),
        Some(0x2020),
        Some(0x2021),
        Some(0x02c6),
        Some(0x2030),
        Some(0x0160),
        Some(0x2039),
        Some(0x0152),
        None,
        Some(0x017d),
        None,
        None,
        Some(0x2018),
        Some(0x2019),
        Some(0x201c),
        Some(0x201d),
        Some(0x2022),
        Some(0x2013),
        Some(0x2014),
        Some(0x02dc),
        Some(0x2122),
        Some(0x0161),
        Some(0x203a),
        Some(0x0153),
        None,
        Some(0x017e),
        Some(0x0178),
    ];

    /// The named references HTML decodes with no `;` (the standard's table,
    /// the entries without one).
    const LEGACY: [&str; 106] = [
        "AElig", "AMP", "Aacute", "Acirc", "Agrave", "Aring", "Atilde", "Auml", "COPY", "Ccedil",
        "ETH", "Eacute", "Ecirc", "Egrave", "Euml", "GT", "Iacute", "Icirc", "Igrave", "Iuml",
        "LT", "Ntilde", "Oacute", "Ocirc", "Ograve", "Oslash", "Otilde", "Ouml", "QUOT", "REG",
        "THORN", "Uacute", "Ucirc", "Ugrave", "Uuml", "Yacute", "aacute", "acirc", "acute",
        "aelig", "agrave", "amp", "aring", "atilde", "auml", "brvbar", "ccedil", "cedil", "cent",
        "copy", "curren", "deg", "divide", "eacute", "ecirc", "egrave", "eth", "euml", "frac12",
        "frac14", "frac34", "gt", "iacute", "icirc", "iexcl", "igrave", "iquest", "iuml", "laquo",
        "lt", "macr", "micro", "middot", "nbsp", "not", "ntilde", "oacute", "ocirc", "ograve",
        "ordf", "ordm", "oslash", "otilde", "ouml", "para", "plusmn", "pound", "quot", "raquo",
        "reg", "sect", "shy", "sup1", "sup2", "sup3", "szlig", "thorn", "times", "uacute", "ucirc",
        "ugrave", "uml", "uuml", "yacute", "yen", "yuml",
    ];

    /// `value` without what a URL parser drops before it reads anything:
    /// leading and trailing C0 controls and spaces, and every tab and line
    /// break (src/html/urls.ts, `cleaned`).
    pub(super) fn cleaned(value: &str) -> String {
        value
            .trim_matches(|c: char| c <= ' ')
            .chars()
            .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
            .collect()
    }

    #[cfg(test)]
    pub(super) fn decode(value: &str) -> String {
        Reader::default().decode_attribute(value)
    }
}

/// The CSP each image response carries ("Images", above).
const IMAGE_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/// The asset protocol's answer to `request`, an `asset:` URL as
/// `convertFileSrc` builds it: the image file it names, if an open document
/// has been granted that file, and 403 Forbidden otherwise.
pub(crate) fn image_response(
    open: &Mutex<Documents>,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let refuse = |status: StatusCode| {
        Response::builder()
            .status(status)
            .body(Vec::new())
            .unwrap_or_default()
    };
    let path = request.uri().path();
    let Some(path) = percent_decode(path.strip_prefix('/').unwrap_or(path)) else {
        return refuse(StatusCode::FORBIDDEN);
    };
    let path = PathBuf::from(path);
    // Exactly as `image_file` returned it, which is what `convertFileSrc`
    // put in the URL, before anything touches the file system.
    if !open.lock().is_ok_and(|open| open.may_serve(&path)) {
        return refuse(StatusCode::FORBIDDEN);
    }
    // Still the file it was granted as: a granted path that has become a
    // symlink since, or has a symlinked folder in it now, reaches another
    // file, which may not be an image.
    if std::fs::canonicalize(&path).ok().as_ref() != Some(&path) {
        return refuse(StatusCode::FORBIDDEN);
    }
    let Some(content_type) = image_type(&path) else {
        return refuse(StatusCode::FORBIDDEN);
    };
    match std::fs::read(&path) {
        Ok(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, content_type)
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::CONTENT_SECURITY_POLICY, IMAGE_CSP)
            .body(bytes)
            .unwrap_or_default(),
        Err(_) => refuse(StatusCode::NOT_FOUND),
    }
}

/// The image file that `reference`, an image's source as document
/// `open_id` has it, names, resolved against that document's folder
/// (`resolve_image`). From then until the document is closed, or a save
/// leaves it not linking to it, the asset protocol serves that file.
/// Returns its path, which the webview passes to `convertFileSrc`. Refuses,
/// granting nothing, if the document has been closed, or is untitled, or
/// if `reference` doesn't name an image file. A
/// source the document as opened or last saved doesn't link to as an image
/// is granted only by the folder rule (`folder_image`): an image file in
/// the document's folder or below it, reached without a link, and not
/// hidden.
#[tauri::command]
pub async fn image_file(
    open_id: u64,
    reference: String,
    state: State<'_, Mutex<Documents>>,
) -> Result<String, String> {
    let mut open = state.lock().map_err(|e| e.to_string())?;
    let image = open.grant_image(open_id, &reference)?;
    // resolve_image checked that it is UTF-8.
    Ok(image.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recovery::Recovery;
    use crate::testing::TempDir;

    #[test]
    fn a_relative_path_is_resolved_against_the_documents_folder() {
        let dir = TempDir::new("relative");
        let doc = dir.file("docs/notes.md");
        let image = dir.file("docs/assets/pic.png");
        assert_eq!(resolve_image(&doc, "assets/pic.png"), Ok(image.clone()));
        assert_eq!(resolve_image(&doc, "./assets/pic.png"), Ok(image));
    }

    #[test]
    fn a_dot_dot_path_leaves_the_documents_folder() {
        let dir = TempDir::new("dotdot");
        let doc = dir.file("docs/notes.md");
        let image = dir.file("images/pic.jpg");
        assert_eq!(resolve_image(&doc, "../images/pic.jpg"), Ok(image.clone()));
        // `..` is resolved before the checks: the result is the file itself.
        assert_eq!(
            resolve_image(&doc, "../docs/../images/./pic.jpg"),
            Ok(image)
        );
    }

    #[test]
    fn an_absolute_path_is_taken_as_it_is() {
        let dir = TempDir::new("absolute");
        let doc = dir.file("docs/notes.md");
        let image = dir.file("elsewhere/pic.gif");
        // As a document has it: on Windows, without the `\\?\` that
        // canonicalizing put in front, which reads as a network path.
        let absolute = image.to_str().unwrap();
        let absolute = absolute.strip_prefix(r"\\?\").unwrap_or(absolute);
        assert_eq!(resolve_image(&doc, absolute), Ok(image));
    }

    #[test]
    fn percent_escapes_are_decoded() {
        let dir = TempDir::new("escapes");
        let doc = dir.file("notes.md");
        let image = dir.file("my image 100%.webp");
        assert_eq!(resolve_image(&doc, "my%20image%20100%25.webp"), Ok(image));
        assert_eq!(percent_decode("a%2"), Some("a%2".into()));
        assert_eq!(percent_decode("%zz%41"), Some("%zzA".into()));
        assert_eq!(percent_decode("%ff"), None);
    }

    #[test]
    fn image_extensions_match_in_any_case() {
        let dir = TempDir::new("case");
        let doc = dir.file("notes.md");
        for name in ["a.PNG", "b.Jpeg", "c.svg"] {
            let image = dir.file(name);
            assert_eq!(resolve_image(&doc, name), Ok(image));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_is_resolved_before_the_checks() {
        let dir = TempDir::new("symlink");
        let doc = dir.file("notes.md");
        let image = dir.file("real/pic.png");
        let secret = dir.file("secret.txt");
        std::os::unix::fs::symlink(&image, dir.0.join("link.png")).unwrap();
        std::os::unix::fs::symlink(&secret, dir.0.join("disguised.png")).unwrap();
        std::os::unix::fs::symlink(&doc, dir.0.join("doc.png")).unwrap();
        std::os::unix::fs::symlink(dir.0.join("real"), dir.0.join("folder")).unwrap();
        // Granted as the file the link reaches.
        assert_eq!(resolve_image(&doc, "link.png"), Ok(image.clone()));
        assert_eq!(resolve_image(&doc, "folder/pic.png"), Ok(image.clone()));
        // `..` after a symlinked folder is taken from where the link leads.
        assert_eq!(resolve_image(&doc, "folder/../real/pic.png"), Ok(image));
        // A link named like an image to a file that isn't one.
        assert!(resolve_image(&doc, "disguised.png").is_err());
        assert!(resolve_image(&doc, "doc.png").is_err());
    }

    #[test]
    fn a_file_that_isnt_an_image_is_refused() {
        let dir = TempDir::new("not-image");
        let doc = dir.file("notes.md");
        dir.file("secret.txt");
        dir.file("other.md");
        dir.file("noextension");
        std::fs::create_dir_all(dir.0.join("folder.png")).unwrap();
        for reference in ["secret.txt", "other.md", "noextension", "folder.png", "."] {
            assert!(resolve_image(&doc, reference).is_err(), "{reference}");
        }
        // A missing file, and a network path, never reach the checks.
        assert!(resolve_image(&doc, "missing.png").is_err());
        for reference in [
            "//server/share/a.png",
            "\\\\server\\share\\a.png",
            "/\\server/a.png",
            "%2F%2Fserver/a.png",
        ] {
            let refused = resolve_image(&doc, reference).unwrap_err();
            assert!(refused.contains("network path"), "{reference}: {refused}");
        }
    }

    #[test]
    fn the_document_itself_is_refused() {
        let dir = TempDir::new("document");
        let doc = dir.file("notes.md");
        assert!(resolve_image(&doc, "notes.md").is_err());
        assert!(resolve_image(&doc, doc.to_str().unwrap()).is_err());
        // Even if it is named like an image.
        let doc = dir.file("picture.png");
        assert!(resolve_image(&doc, "picture.png").is_err());
    }

    /// `path`'s URL, as `convertFileSrc` builds it: every `/` and space
    /// escaped.
    fn asset_url(path: &Path) -> String {
        let escaped: String = path
            .to_str()
            .unwrap()
            .bytes()
            .map(|b| match b {
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect();
        format!("asset://localhost/{escaped}")
    }

    #[test]
    fn linked_images_are_the_image_sources_as_markdown_means_them() {
        let doc = concat!(
            "# Images\r\n\r\n",
            "![inline](a.png \"title\") ![angle](<my pic.png>)\r\n\r\n",
            "![escaped](b\\_c.png) ![entities](d&amp;e&#46;png) ![percent](f%20g.png)\r\n\r\n",
            "![full][ref] ![collapsed][] ![ref] ![Ref]\r\n\r\n",
            "[![in a link](h.png)](https://example.com/)\r\n\r\n",
            "| cell |\r\n| --- |\r\n| ![in a table](i.png) |\r\n\r\n",
            "- [ ] ![in a task](j.png) ~~![struck](k.png)~~\r\n\r\n",
            "> ![quoted](/abs/l.png)\r\n\r\n",
            "![outer *![inner](nested.png)* tail](m.png)\r\n\r\n",
            "[ref]: <ref target.png> \"Title\"\r\n",
            "[collapsed]: collapsed.png\r\n",
            "[ref]: second-definitions-dont-count.png\r\n",
        );
        let expected = [
            "a.png",
            "my pic.png",
            "b_c.png",
            "d&e.png",
            "f%20g.png",
            "ref target.png",
            "collapsed.png",
            "h.png",
            "i.png",
            "j.png",
            "k.png",
            "/abs/l.png",
            "m.png",
        ];
        assert_eq!(
            linked_images(doc),
            expected.map(String::from).into_iter().collect()
        );
    }

    #[test]
    fn rust_finds_the_image_sources_the_editor_gives() {
        // The same document and list as e2e/appImages.spec.ts, which checks
        // the sources the editor asks `image_file` for.
        let expected: HashSet<String> = include_str!("../../e2e/image-sources.txt")
            .lines()
            .map(String::from)
            .collect();
        assert_eq!(expected.len(), 15);
        assert_eq!(
            linked_images(include_str!("../../e2e/image-sources.md")),
            expected
        );
    }

    #[test]
    fn text_code_links_and_nested_images_are_not_linked_images() {
        let doc = concat!(
            "# No images in this document\n\n",
            "unlinked.png as text, `![code](code-span.png)`, and \\![escaped](escaped.png)\n\n",
            "```\n![fenced](fenced.png)\n```\n\n",
            "    ![indented](indented.png)\n\n",
            "[a link](link.png) <a href=\"a-link.png\">HTML link</a>\n\n",
            "<div>\n![Markdown in an HTML block](html-block.png)\n</div>\n\n",
            "![undefined][nowhere] and ![nowhere]\n\n",
            "[definition]: unreferenced.png\n",
        );
        assert_eq!(linked_images(doc), HashSet::new());
    }

    /// `linked_images(doc)`, sorted, for comparing with a list.
    fn sorted(doc: &str) -> Vec<String> {
        let mut linked: Vec<String> = linked_images(doc).into_iter().collect();
        linked.sort();
        linked
    }

    #[test]
    fn an_html_img_tags_source_is_a_linked_image_as_src_html_reads_it() {
        let doc = concat!(
            "Inline: <img src=\"double.png\"> <img src='single.png'> <img src=unquoted.png>\n",
            "<IMG SRC=\"upper.png\" ALT=x> <img alt=\"first\" src=after-alt.png/>",
            " <img\nsrc=\"over-a-line.png\">\n\n",
            "| cell |\n| --- |\n| <img src=\"in-a-cell.png\"> |\n\n",
            "# <img src=\"in-a-heading.png\">\n\n",
            "- [<img src=\"in-a-link.png\">](https://example.com/)\n\n",
            "> <img src=\"quoted.png\">\n\n",
            "<div>\n<p><img src=\"in-a-block.png\" width=10></p>\n",
            "<img src=\"second-line.png\"><img src=no-space.png>\n</div>\n\n",
            "<img src=\"a-block-of-its-own.png\">\n\n",
            "References: <img src=\"amp&amp;ersand.png\"> <img src='dot&#46;png'>",
            " <img src=hex&#x2E;png> <img src=\"&copy=2.png\"> <img src=\"nbsp&nbsp;.png\">",
            " <img src=\"no-semi&amp.png\">\n\n",
            "Cleaned: <img src=\"  spaced.png  \"> <img src=\"tab&#9;bed.png\">\n\n",
            "The first src only: <img src=first.png src=second.png>\n",
        );
        let expected = [
            "a-block-of-its-own.png",
            "after-alt.png/",
            "amp&ersand.png",
            "dot.png",
            "double.png",
            "first.png",
            "hex.png",
            "in-a-block.png",
            "in-a-cell.png",
            "in-a-heading.png",
            "in-a-link.png",
            "nbsp\u{a0}.png",
            "no-semi&.png",
            "no-space.png",
            "over-a-line.png",
            "quoted.png",
            "second-line.png",
            "single.png",
            "spaced.png",
            "tabbed.png",
            "unquoted.png",
            "upper.png",
            "&copy=2.png",
        ];
        let mut expected = expected.map(String::from).to_vec();
        expected.sort();
        assert_eq!(sorted(doc), expected);
    }

    #[test]
    fn an_img_in_code_a_comment_or_raw_text_or_its_srcset_is_not_a_linked_image() {
        let doc = concat!(
            "`<img src=\"code-span.png\">` and \\<img src=\"escaped.png\">\n\n",
            "```html\n<img src=\"fenced.png\">\n```\n\n",
            "    <img src=\"indented.png\">\n\n",
            "<!-- <img src=\"comment-block.png\"> -->\n\n",
            "Inline <!-- <img src=\"comment.png\"> --> comment\n\n",
            "<?php <img src=\"instruction.png\"> ?>\n\n",
            "<![CDATA[ <img src=\"cdata.png\"> ]]>\n\n",
            "<img srcset=\"srcset.png 2x\"> <img data-src=\"data-src.png\"> <img src>",
            " <img src=\"\"> <img>\n\n",
            "<image src=\"image.png\"> <imgs src=\"imgs.png\">",
            " <picture><source srcset=\"s.png\"></picture>",
            " <video poster=\"poster.png\"></video> <a href=\"a.png\">a</a>\n\n",
            "<script>\n<img src=\"in-a-script.png\">\n</script>\n\n",
            "<div><textarea><img src=\"in-a-textarea.png\"></textarea></div>\n\n",
            "Inline <style><img src=\"in-a-style.png\"></style> raw text\n\n",
            "![alt with <img src=\"in-alt-text.png\">](outer.png)\n\n",
            "</img src=\"end-tag.png\"> <img src=\"unclosed.png\"\n",
        );
        assert_eq!(sorted(doc), ["outer.png"]);
    }

    #[test]
    fn a_raw_text_element_hides_tags_up_to_its_end_tag_or_its_runs_end() {
        let doc = concat!(
            // Inline: to its end tag, in any letter case, then images again.
            "Text <script> <img src=\"hidden.png\"> </SCRIPT> <img src=\"after-the-end.png\">\n\n",
            // To the end of its paragraph, and no further.
            "Text <style> <img src=\"hidden-too.png\">\n\n",
            "<img src=\"next-paragraph.png\">\n\n",
            // In a block: its end tag ends it, `</scripts>` doesn't.
            "<div><script></scripts><img src=\"hidden-in-a-block.png\"></script>",
            "<img src=\"after-the-block-end-tag.png\"></div>\n\n",
            // A block that starts with one (CommonMark's HTML block 1)
            // runs to the line with its end tag.
            "<script> <img src=\"hidden-again.png\"> </SCRIPT> <img src=\"after-it.png\">\n",
        );
        assert_eq!(
            sorted(doc),
            [
                "after-it.png",
                "after-the-block-end-tag.png",
                "after-the-end.png",
                "next-paragraph.png"
            ]
        );
    }

    #[test]
    fn the_same_image_by_markdown_and_by_html_is_one_source() {
        let doc = "![md](same.png) <img src=\"same.png\"> <img src='same&#46;png'>\n";
        assert_eq!(sorted(doc), ["same.png"]);
    }

    #[test]
    fn character_references_decode_as_html_decodes_an_attribute() {
        // Each answer is what src/html/text.ts's decodeAttribute (the
        // `entities` package, 8.1.0) gives for it.
        let cases = [
            ("a&amp;b", "a&b"),
            ("a&#38;b", "a&b"),
            ("a&#x26;b", "a&b"),
            ("a&#X26;b", "a&b"),
            ("a&amp b", "a& b"),
            ("a&ampb", "a&ampb"),
            ("a&amp=b", "a&amp=b"),
            ("a&amp", "a&"),
            ("&lt;&gt;&quot;", "<>\""),
            ("?a=1&copy=2", "?a=1&copy=2"),
            ("&copy2", "&copy2"),
            ("&copy ", "\u{a9} "),
            ("&notit;", "&notit;"),
            ("&notin;", "\u{2209}"),
            ("&not", "\u{ac}"),
            ("&noti", "&noti"),
            ("&bogus;", "&bogus;"),
            ("&;", "&;"),
            ("&", "&"),
            ("&#;", "&#;"),
            ("&#x;", "&#x;"),
            ("&#xg", "&#xg"),
            ("&#", "&#"),
            ("&#65", "A"),
            ("&#65;", "A"),
            ("&#0;", "\u{fffd}"),
            ("&#x0;", "\u{fffd}"),
            ("&#x110000;", "\u{fffd}"),
            ("&#xD800;", "\u{fffd}"),
            ("&#xDFFF;", "\u{fffd}"),
            ("&#99999999999999999999;", "\u{fffd}"),
            ("&#x80;", "\u{20ac}"),
            ("&#x81;", "\u{81}"),
            ("&#x9F;", "\u{178}"),
            ("&#128;", "\u{20ac}"),
            ("&#x1F600;", "\u{1f600}"),
            ("&#xFFFE;", "\u{fffe}"),
            ("&#13;", "\r"),
            ("&#1;", "\u{1}"),
            ("&#x0D;x", "\rx"),
            ("&AMP;", "&"),
            ("&AMP", "&"),
            ("&Amp;", "&Amp;"),
            ("&nbsp;", "\u{a0}"),
            ("&NotNestedLessLess;", "\u{2aa1}\u{338}"),
            ("&acE;", "\u{223e}\u{333}"),
            ("&fjlig;", "fj"),
            ("&#x000000041;", "A"),
            ("&#0000065", "A"),
            ("&amp;amp;", "&amp;"),
            ("&&amp;", "&&"),
            ("&#38;#38;", "&#38;"),
            ("dot&period;png", "dot.png"),
            ("a&#46;png", "a.png"),
            ("&#x2e;png", ".png"),
            ("java&#x09;script:", "java\tscript:"),
        ];
        for (written, decoded) in cases {
            assert_eq!(html::decode(written), decoded, "{written}");
        }
        // Then what a URL parser ignores goes (src/html/urls.ts, cleaned).
        assert_eq!(html::cleaned(" \u{1}a\tb\nc\rd \u{0}"), "abcd");
        assert_eq!(html::cleaned("\u{a0}a\u{a0}"), "\u{a0}a\u{a0}");
    }

    #[test]
    fn reading_html_for_images_stays_linear() {
        // A text made of tag starts that never end, each of which reads
        // to the end of the text (src/html/tokens.ts, "Time"): without
        // the memory of failed reads, 20,000 of them take seconds.
        let starts = "<img src=\"".repeat(20_000);
        let doc = format!("<div>\n{starts}\n");
        let started = std::time::Instant::now();
        assert!(linked_images(&doc).is_empty());
        let unquoted = format!("<div>\n{}\n", "<a b ".repeat(40_000));
        assert!(linked_images(&unquoted).is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }

    #[test]
    fn an_image_outside_the_folder_the_document_doesnt_link_to_is_refused() {
        // A document with no images, and a request for an image file
        // it doesn't link to. Outside the document's folder, so the
        // folder rule doesn't grant it either.
        let dir = TempDir::new("unlinked");
        let doc = dir.file("docs/notes.md");
        let unlinked = dir.file("elsewhere/unlinked.png");
        let pic = dir.file("pic.png");
        let open = Mutex::new(Documents::default());
        let grant = |id, reference: &str| open.lock().unwrap().grant_image(id, reference);
        let replace = |contents: &str| open.lock().unwrap().replace(doc.clone(), contents);

        let id = replace("# No images in this document\n");
        for reference in [
            unlinked.to_str().unwrap(),
            "../elsewhere/unlinked.png",
            "../pic.png",
        ] {
            assert!(grant(id, reference).is_err(), "{reference}");
        }
        let get = |path: &Path| {
            image_response(
                &open,
                &Request::get(asset_url(path)).body(Vec::new()).unwrap(),
            )
        };
        assert_eq!(get(&unlinked).status(), StatusCode::FORBIDDEN);

        // Named as text, code, a link, or an image inside another's alt
        // text: not linked as an image either.
        let id = replace(
            "../pic.png `../pic.png` [pic](../pic.png) ![a ![b](../pic.png) c](missing.png)\n",
        );
        let refused = grant(id, "../pic.png").unwrap_err();
        assert!(
            refused.contains("not an image the document links to"),
            "{refused}"
        );
        assert!(
            refused.contains("outside the document's folder"),
            "{refused}"
        );
        assert_eq!(get(&pic).status(), StatusCode::FORBIDDEN);

        // As an image, it is.
        let id = replace("![pic](../pic.png)\n");
        assert_eq!(grant(id, "../pic.png"), Ok(pic.clone()));
        assert_eq!(get(&pic).status(), StatusCode::OK);
        // Only by the source as written: the same file named another way
        // isn't a source the document has.
        assert!(grant(id, "./../pic.png").is_err());
        assert!(grant(id, pic.to_str().unwrap()).is_err());
        assert_eq!(get(&unlinked).status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn the_asset_protocol_serves_granted_images_only() {
        let dir = TempDir::new("protocol");
        let doc = dir.file("notes.md");
        let image = dir.file("my pic.png");
        let other = dir.file("other.png");
        let open = Mutex::new(Documents::default());
        let id = open
            .lock()
            .unwrap()
            .replace(doc.clone(), "![a picture](my%20pic.png)\n");
        open.lock()
            .unwrap()
            .grant_image(id, "my%20pic.png")
            .unwrap();
        let url = asset_url;
        let get = |uri: String| image_response(&open, &Request::get(uri).body(Vec::new()).unwrap());

        let served = get(url(&image));
        assert_eq!(served.status(), StatusCode::OK);
        assert_eq!(served.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(served.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(served.headers()[header::CONTENT_SECURITY_POLICY], IMAGE_CSP);
        assert_eq!(served.body(), b"x");
        // Only as image_file returned it: the same file written another
        // way is a path nobody granted. So is one that doesn't exist, which
        // is refused without being looked for.
        // Built as text: on Windows, joining onto a canonical (`\\?\`)
        // path drops the `..`, which leaves the granted path itself.
        let roundabout = PathBuf::from(format!(
            "{}{sep}sub{sep}..{sep}my pic.png",
            dir.0.display(),
            sep = std::path::MAIN_SEPARATOR
        ));
        std::fs::create_dir_all(dir.0.join("sub")).unwrap();
        for refused in [
            &roundabout,
            &other,
            &doc,
            &dir.0,
            &dir.0.join("missing.png"),
        ] {
            assert_eq!(
                get(url(refused)).status(),
                StatusCode::FORBIDDEN,
                "{}",
                refused.display()
            );
        }

        open.lock()
            .unwrap()
            .replace(doc, "![a picture](my%20pic.png)\n");
        assert_eq!(get(url(&image)).status(), StatusCode::FORBIDDEN);
    }

    #[cfg(unix)]
    #[test]
    fn a_granted_image_replaced_by_a_symlink_is_refused() {
        let dir = TempDir::new("swapped");
        let doc = dir.file("notes.md");
        let image = dir.file("pic.png");
        let secret = dir.file("secret.txt");
        let open = Mutex::new(Documents::default());
        let id = open.lock().unwrap().replace(doc, "![](pic.png)\n");
        open.lock().unwrap().grant_image(id, "pic.png").unwrap();
        let uri = format!(
            "asset://localhost/{}",
            image.to_str().unwrap().replace('/', "%2F")
        );
        let get = || image_response(&open, &Request::get(&uri).body(Vec::new()).unwrap());
        assert_eq!(get().status(), StatusCode::OK);

        // After the grant, the file becomes a link to one that isn't an image.
        std::fs::remove_file(&image).unwrap();
        std::os::unix::fs::symlink(&secret, &image).unwrap();
        assert_eq!(get().status(), StatusCode::FORBIDDEN);
        // Or to the document.
        std::fs::remove_file(&image).unwrap();
        std::os::unix::fs::symlink(dir.0.join("notes.md"), &image).unwrap();
        assert_eq!(get().status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn an_image_any_open_document_has_been_granted_is_served_until_each_closes() {
        // Two tabs: each document's images, and one both link to.
        let dir = TempDir::new("images-two-documents");
        let a = dir.file("a/notes.md");
        let b = dir.file("b/notes.md");
        let a_pic = dir.file("a/pic.png");
        let b_pic = dir.file("b/pic.png");
        let shared = dir.file("shared.png");
        let open = Mutex::new(Documents::default());
        let doc = "![](pic.png) ![](../shared.png)\n";
        let (first, second) = {
            let mut open = open.lock().unwrap();
            (open.add_file(a, doc), open.add_file(b, doc))
        };
        let get = |path: &Path| {
            image_response(
                &open,
                &Request::get(asset_url(path)).body(Vec::new()).unwrap(),
            )
            .status()
        };
        {
            let mut open = open.lock().unwrap();
            assert_eq!(open.grant_image(first, "pic.png"), Ok(a_pic.clone()));
            assert_eq!(open.grant_image(second, "pic.png"), Ok(b_pic.clone()));
            assert_eq!(open.grant_image(first, "../shared.png"), Ok(shared.clone()));
            assert_eq!(
                open.grant_image(second, "../shared.png"),
                Ok(shared.clone())
            );
        }
        for image in [&a_pic, &b_pic, &shared] {
            assert_eq!(get(image), StatusCode::OK, "{}", image.display());
        }

        // The first closes: its own image stops, the other's and the one
        // both have keep being served.
        open.lock().unwrap().close(first, true).unwrap();
        assert_eq!(get(&a_pic), StatusCode::FORBIDDEN);
        assert_eq!(get(&b_pic), StatusCode::OK);
        assert_eq!(get(&shared), StatusCode::OK);
        // Its id grants nothing more.
        assert!(open.lock().unwrap().grant_image(first, "pic.png").is_err());
        assert_eq!(get(&a_pic), StatusCode::FORBIDDEN);

        // The second closes: nothing is served.
        open.lock().unwrap().close(second, true).unwrap();
        for image in [&a_pic, &b_pic, &shared] {
            assert_eq!(get(image), StatusCode::FORBIDDEN, "{}", image.display());
        }
    }

    // The folder rule: images the document doesn't link to, inside
    // its folder or below it, reached without a link, and not hidden.

    /// The documents' state, for the folder rule's tests.
    struct Folder {
        open: Mutex<Documents>,
    }

    impl Folder {
        fn new(open: Documents) -> Self {
            Folder {
                open: Mutex::new(open),
            }
        }

        /// Open `doc`, holding `contents`, as `open_file` does: by its path
        /// as a dialog gives it (`as_written`). The single-document webview
        /// then closes every other document (`Documents::replace`).
        fn replace(&self, doc: &Path, contents: &str) -> u64 {
            self.open
                .lock()
                .unwrap()
                .replace(PathBuf::from(as_written(doc)), contents)
        }

        fn grant(&self, id: u64, reference: &str) -> Result<PathBuf, String> {
            self.open.lock().unwrap().grant_image(id, reference)
        }

        /// The asset protocol's answer to a request for `path`.
        fn get(&self, path: &Path) -> StatusCode {
            image_response(
                &self.open,
                &Request::get(asset_url(path)).body(Vec::new()).unwrap(),
            )
            .status()
        }

        /// `reference` is refused, with a reason containing `why`, and
        /// grants nothing: `served`, the file it would name, isn't served.
        fn refused(&self, id: u64, reference: &str, why: &str, served: &Path) {
            let refused = self.grant(id, reference).unwrap_err();
            assert!(refused.contains(why), "{reference}: {refused}");
            assert_eq!(
                self.get(served),
                StatusCode::FORBIDDEN,
                "{reference} served {}",
                served.display()
            );
        }
    }

    /// `path`, a canonical path, as a document has it: on Windows, without
    /// the `\\?\` that canonicalizing put in front.
    fn as_written(path: &Path) -> &str {
        let path = path.to_str().unwrap();
        path.strip_prefix(r"\\?\").unwrap_or(path)
    }

    #[test]
    fn an_unlinked_image_beside_the_document_or_below_it_is_granted_then_served() {
        let dir = TempDir::new("folder-granted");
        let doc = dir.file("notes/doc.md");
        let beside = dir.file("notes/beside.png");
        let spaced = dir.file("notes/my pic.png");
        let sub = dir.file("notes/img/sub.jpg");
        let deep = dir.file("notes/img/more/deep.GIF");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "# No images yet\n");
        for (reference, image) in [
            ("beside.png", &beside),
            ("./beside.png", &beside),
            ("my%20pic.png", &spaced),
            ("img/sub.jpg", &sub),
            ("img/more/deep.GIF", &deep),
            // A `..` back up a folder the route went down, which isn't a
            // link.
            ("img/../beside.png", &beside),
            ("img/more/../sub.jpg", &sub),
            // An absolute path inside the folder.
            (as_written(&sub), &sub),
        ] {
            assert_eq!(
                folder.grant(id, reference).as_ref(),
                Ok(image),
                "{reference}"
            );
        }
        for image in [&beside, &spaced, &sub, &deep] {
            assert_eq!(folder.get(image), StatusCode::OK, "{}", image.display());
        }
        // Only what was asked for: another image in the folder isn't served
        // until it is.
        let other = dir.file("notes/other.png");
        assert_eq!(folder.get(&other), StatusCode::FORBIDDEN);
    }

    #[test]
    fn an_unlinked_image_outside_the_folder_is_refused_until_the_saved_document_links_to_it() {
        let dir = TempDir::new("folder-outside");
        let doc = dir.file("notes/doc.md");
        let up = dir.file("up.png");
        let elsewhere = dir.file("elsewhere/far.png");
        let back = dir.file("notes/back.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "Typed, not saved.\n");
        let outside = "outside the document's folder";
        folder.refused(id, "../up.png", outside, &up);
        folder.refused(id, "img/../../up.png", outside, &up);
        folder.refused(id, as_written(&elsewhere), outside, &elsewhere);
        folder.refused(id, "../elsewhere/far.png", outside, &elsewhere);
        // A route that leaves the folder and comes back in is refused too:
        // it must stay inside all the way.
        folder.refused(id, "../notes/back.png", outside, &back);
        // Decided from the text: what isn't there is refused for the same
        // reason, so `image_file` doesn't tell what is on the disk.
        folder.refused(id, "../missing.png", outside, &dir.0.join("missing.png"));
        folder.refused(
            id,
            "/nowhere/missing.png",
            outside,
            Path::new("/nowhere/missing.png"),
        );

        // Saved, linking to them: granted and served, as before the folder
        // rule.
        let contents = format!(
            "![](../up.png) ![]({}) ![](../notes/back.png)\n",
            as_written(&elsewhere)
        );
        folder
            .open
            .lock()
            .unwrap()
            .saved(id, linked_images(&contents));
        assert_eq!(folder.grant(id, "../up.png"), Ok(up.clone()));
        assert_eq!(
            folder.grant(id, as_written(&elsewhere)),
            Ok(elsewhere.clone())
        );
        assert_eq!(folder.grant(id, "../notes/back.png"), Ok(back.clone()));
        for image in [&up, &elsewhere, &back] {
            assert_eq!(folder.get(image), StatusCode::OK, "{}", image.display());
        }
    }

    #[test]
    fn an_html_image_is_granted_and_served_by_the_markdown_images_rules() {
        let dir = TempDir::new("html-image");
        let doc = dir.file("notes/doc.md");
        let up = dir.file("up.png");
        let hidden = dir.file("notes/.assets/a.png");
        let text = dir.file("notes/text.txt");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "Typed, not saved.\n");
        folder.refused(id, "../up.png", "outside the document's folder", &up);
        // Saved, linking to them by HTML: granted and served as a Markdown
        // image's would be, but still image files only.
        let contents = concat!(
            "<img src=\"../up.png\">\n\n",
            "<div><img src='.assets/a.png'></div>\n\n",
            "<img src=text.txt>\n",
        );
        folder
            .open
            .lock()
            .unwrap()
            .saved(id, linked_images(contents));
        assert_eq!(folder.grant(id, "../up.png"), Ok(up.clone()));
        assert_eq!(folder.grant(id, ".assets/a.png"), Ok(hidden.clone()));
        for image in [&up, &hidden] {
            assert_eq!(folder.get(image), StatusCode::OK, "{}", image.display());
        }
        assert!(folder.grant(id, "text.txt").is_err());
        assert_eq!(folder.get(&text), StatusCode::FORBIDDEN);
    }

    #[test]
    fn a_sibling_folder_whose_name_starts_with_the_folders_is_outside_it() {
        let dir = TempDir::new("folder-sibling");
        let doc = dir.file("notes/doc.md");
        let sibling = dir.file("notes2/a.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "\n");
        let outside = "outside the document's folder";
        folder.refused(id, "../notes2/a.png", outside, &sibling);
        folder.refused(id, as_written(&sibling), outside, &sibling);
        // The canonical check compares components, not text.
        let notes = dir.0.join("notes");
        assert!(!in_folder(&notes, &sibling));
        assert!(in_folder(&notes, &notes.join("a.png")));
        assert!(!in_folder(Path::new("/notes"), Path::new("/notes2/a.png")));
        assert!(!in_folder(Path::new("/notes"), Path::new("/notes.png")));
        assert!(in_folder(
            Path::new("/notes"),
            Path::new("/notes/sub/a.png")
        ));
    }

    #[test]
    fn a_file_that_isnt_an_image_or_is_the_document_is_refused_by_the_folder_rule() {
        let dir = TempDir::new("folder-not-image");
        let doc = dir.file("notes/doc.md");
        let secret = dir.file("notes/secret.txt");
        let other = dir.file("notes/other.md");
        std::fs::create_dir_all(dir.0.join("notes/folder.png")).unwrap();
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "\n");
        folder.refused(id, "secret.txt", "not an image file", &secret);
        folder.refused(id, "other.md", "not an image file", &other);
        folder.refused(id, "doc.md", "not an image file", &doc);
        folder.refused(id, as_written(&doc), "not an image file", &doc);
        folder.refused(
            id,
            "folder.png",
            "not a file",
            &dir.0.join("notes/folder.png"),
        );
        folder.refused(
            id,
            "missing.png",
            "missing.png",
            &dir.0.join("notes/missing.png"),
        );
        folder.refused(
            id,
            "//server/share/a.png",
            "network path",
            &dir.0.join("a.png"),
        );
        // The document itself, named like an image.
        let picture = dir.file("pictures/picture.png");
        let id = folder.replace(&picture, "\n");
        folder.refused(id, "picture.png", "the document itself", &picture);
    }

    #[test]
    fn a_hidden_image_or_folder_is_refused_unless_the_saved_document_links_to_it() {
        let dir = TempDir::new("folder-hidden");
        let doc = dir.file("notes/doc.md");
        let git = dir.file("notes/.git/a.png");
        let config = dir.file("notes/sub/.config/a.png");
        let dotted = dir.file("notes/.a.png");
        let assets = dir.file("notes/.assets/a.png");
        let beside = dir.file("notes/a.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "Typed, not saved.\n");
        let hidden = "hidden";
        for (reference, image) in [
            (".git/a.png", &git),
            ("./.git/a.png", &git),
            ("%2Egit/a.png", &git),
            ("sub/.config/a.png", &config),
            (".a.png", &dotted),
            // Through `..`, so the canonical path is notes/.git/a.png.
            ("sub/../.git/a.png", &git),
            (".assets/a.png", &assets),
            (as_written(&git), &git),
        ] {
            folder.refused(id, reference, hidden, image);
        }
        // Even through a hidden folder the route then leaves, to a file
        // that isn't hidden itself.
        folder.refused(id, ".git/../a.png", hidden, &beside);
        // Decided from the text, before looking: a hidden path that isn't
        // there is refused for the same reason.
        let missing = dir.0.join("notes/.ssh/id.png");
        folder.refused(id, ".ssh/id.png", hidden, &missing);
        // The canonical check refuses them as well.
        let notes = dir.0.join("notes");
        for image in [&git, &config, &dotted, &assets] {
            assert!(!in_folder(&notes, image), "{}", image.display());
        }

        // Linked in the saved document: granted, as before the folder rule.
        folder
            .open
            .lock()
            .unwrap()
            .saved(id, linked_images("![](.assets/a.png)\n"));
        assert_eq!(folder.grant(id, ".assets/a.png"), Ok(assets.clone()));
        assert_eq!(folder.get(&assets), StatusCode::OK);
        // And nothing else hidden comes with it.
        folder.refused(id, ".git/a.png", hidden, &git);
    }

    #[test]
    fn a_document_inside_a_hidden_folder_gets_the_images_beside_it() {
        // Only the folders below the document's own are looked at.
        let dir = TempDir::new("folder-in-hidden");
        let doc = dir.file(".notes/doc.md");
        let beside = dir.file(".notes/a.png");
        let sub = dir.file(".notes/img/b.png");
        let hidden = dir.file(".notes/.cache/c.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "\n");
        assert_eq!(folder.grant(id, "a.png"), Ok(beside.clone()));
        assert_eq!(folder.grant(id, "img/b.png"), Ok(sub.clone()));
        assert_eq!(folder.get(&beside), StatusCode::OK);
        assert_eq!(folder.get(&sub), StatusCode::OK);
        folder.refused(id, ".cache/c.png", "hidden", &hidden);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_the_folder_is_refused_unless_the_document_links_to_it() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new("folder-links");
        let doc = dir.file("notes/doc.md");
        let notes = dir.0.join("notes");
        let pic = dir.file("notes/real/pic.png");
        dir.file("notes/real/inner/placeholder.txt");
        let outside = dir.file("outside.png");
        let far = dir.file("elsewhere/far.png");
        // A link to an image inside the folder, and to a folder inside it:
        // pointing back inside is no excuse.
        symlink(&pic, notes.join("link.png")).unwrap();
        symlink(notes.join("real"), notes.join("linked")).unwrap();
        symlink(&notes, notes.join("again")).unwrap();
        // To an image, and a folder, outside it.
        symlink(&outside, notes.join("out.png")).unwrap();
        symlink(dir.0.join("elsewhere"), notes.join("outdir")).unwrap();
        // A folder link whose `..` leads somewhere other than the text
        // says: hop/.. is real/, not notes/.
        symlink(notes.join("real/inner"), notes.join("hop")).unwrap();
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "No images.\n");
        for (reference, image) in [
            ("link.png", &pic),
            ("linked/pic.png", &pic),
            ("again/real/pic.png", &pic),
            ("out.png", &outside),
            ("outdir/far.png", &far),
            ("hop/../pic.png", &pic),
        ] {
            folder.refused(id, reference, "is a link", image);
        }
        // The image itself, by its own path, is granted.
        assert_eq!(folder.grant(id, "real/pic.png"), Ok(pic.clone()));
        assert_eq!(folder.get(&pic), StatusCode::OK);

        // Linked in the saved document: links are followed, as before the
        // folder rule.
        let id = folder.replace(&doc, "![](link.png) ![](out.png) ![](hop/../pic.png)\n");
        assert_eq!(folder.grant(id, "link.png"), Ok(pic.clone()));
        assert_eq!(folder.grant(id, "out.png"), Ok(outside.clone()));
        assert_eq!(folder.grant(id, "hop/../pic.png"), Ok(pic));
        assert_eq!(folder.get(&outside), StatusCode::OK);
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_inside_the_folder_is_refused_unless_the_document_links_to_it() {
        let dir = TempDir::new("folder-junction");
        let doc = dir.file("notes/doc.md");
        let notes = dir.0.join("notes");
        let pic = dir.file("notes/real/pic.png");
        let junction = notes.join("linked");
        // mklink is part of cmd, and takes paths without `\\?\`.
        let made = crate::testing::output(
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(as_written(&junction))
                .arg(as_written(&notes.join("real"))),
        )
        .unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        // std counts a junction as a link.
        assert!(
            std::fs::symlink_metadata(&junction)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "No images.\n");
        folder.refused(id, "linked/pic.png", "is a link", &pic);
        folder.refused(id, r"linked\pic.png", "is a link", &pic);
        assert_eq!(folder.grant(id, "real/pic.png"), Ok(pic.clone()));
        // Linked: followed, as before the folder rule.
        let id = folder.replace(&doc, "![](linked/pic.png)\n");
        assert_eq!(folder.grant(id, "linked/pic.png"), Ok(pic.clone()));
        assert_eq!(folder.get(&pic), StatusCode::OK);
    }

    /// The canonical check (`folder_image`, step 4) on its own: Windows can
    /// name `.git` and `.a.png` by short (8.3) names, such as `GIT~1`, which
    /// don't start with `.`, so only canonicalizing shows they are hidden.
    /// Skipped for a name the volume made no short name for.
    #[cfg(windows)]
    #[test]
    fn a_hidden_folder_or_image_named_by_its_short_name_is_refused() {
        let dir = TempDir::new("folder-short-names");
        let doc = dir.file("notes/doc.md");
        let git = dir.file("notes/.git/a.png");
        let dotted = dir.file("notes/.a.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "\n");
        let short = |path: &Path| {
            // cmd's `%~sI` is the short form of the path in `%I`.
            let listed = crate::testing::output(
                std::process::Command::new("cmd")
                    .args(["/C", "for", "%I", "in"])
                    .arg(format!("({})", as_written(path)))
                    .args(["do", "@echo", "%~sI"]),
            )
            .unwrap();
            assert!(listed.status.success(), "{listed:?}");
            let listed = String::from_utf8(listed.stdout).unwrap();
            let name = listed.trim().rsplit('\\').next().unwrap().to_owned();
            (!name.starts_with('.')).then_some(name)
        };
        let mut checked = 0;
        if let Some(name) = short(&dir.0.join("notes/.git")) {
            folder.refused(id, &format!("{name}/a.png"), "hidden", &git);
            checked += 1;
        }
        if let Some(name) = short(&dotted) {
            folder.refused(id, &name, "hidden", &dotted);
            checked += 1;
        }
        println!("checked {checked} short names");
    }

    #[test]
    fn a_save_drops_an_unlinked_folder_image_until_it_is_asked_for_again() {
        let dir = TempDir::new("folder-save");
        let doc = dir.file("notes/doc.md");
        let typed = dir.file("notes/typed.png");
        let removed = dir.file("notes/img/removed.png");
        let folder = Folder::new(Documents::default());
        let id = folder.replace(&doc, "\n");
        assert_eq!(folder.grant(id, "typed.png"), Ok(typed.clone()));
        assert_eq!(folder.grant(id, "img/removed.png"), Ok(removed.clone()));
        // Saved linking to one of them: that one stays served; the other
        // stops, until it is asked for again, which grants it again.
        folder
            .open
            .lock()
            .unwrap()
            .saved(id, linked_images("![](typed.png)\n"));
        assert_eq!(folder.get(&typed), StatusCode::OK);
        assert_eq!(folder.get(&removed), StatusCode::FORBIDDEN);
        assert_eq!(folder.grant(id, "img/removed.png"), Ok(removed.clone()));
        assert_eq!(folder.get(&removed), StatusCode::OK);
    }

    #[test]
    fn new_another_file_and_save_as_elsewhere_stop_the_old_folders_images() {
        let dir = TempDir::new("folder-switch");
        let recovery = TempDir::new("folder-switch-recovery");
        let a = dir.file("a/doc.md");
        let a_pic = dir.file("a/pic.png");
        let a_sub = dir.file("a/img/sub.png");
        let b = dir.file("b/doc.md");
        let b_other = dir.file("b/other.png");
        let folder = Folder::new(Documents::new(Recovery::at(Some(recovery.0.clone()))));
        let grant_a = |folder: &Folder| {
            let id = folder.replace(&a, "\n");
            assert_eq!(folder.grant(id, "pic.png"), Ok(a_pic.clone()));
            assert_eq!(folder.grant(id, "img/sub.png"), Ok(a_sub.clone()));
            assert_eq!(folder.get(&a_pic), StatusCode::OK);
            id
        };
        let gone = |folder: &Folder, id: u64| {
            for image in [&a_pic, &a_sub] {
                assert_eq!(
                    folder.get(image),
                    StatusCode::FORBIDDEN,
                    "{}",
                    image.display()
                );
            }
            for reference in ["pic.png", "img/sub.png", "../a/pic.png"] {
                assert!(folder.grant(id, reference).is_err(), "{reference}");
            }
        };

        // New: untitled, so nothing has a folder to be in.
        let first = grant_a(&folder);
        let new = folder.open.lock().unwrap().untitled();
        gone(&folder, new);
        gone(&folder, first);

        // Opening another file: its folder's images only.
        let first = grant_a(&folder);
        let second = folder.replace(&b, "\n");
        gone(&folder, second);
        gone(&folder, first);
        assert_eq!(folder.grant(second, "other.png"), Ok(b_other.clone()));

        // Save As to another folder: the rule follows the document there.
        let id = grant_a(&folder);
        folder
            .open
            .lock()
            .unwrap()
            .write(
                id,
                Some(PathBuf::from(as_written(&dir.0.join("b/moved.md")))),
                "\n",
                HashSet::new(),
                false,
            )
            .unwrap()
            .unwrap();
        gone(&folder, id);
        assert_eq!(folder.grant(id, "other.png"), Ok(b_other.clone()));
        assert_eq!(folder.get(&b_other), StatusCode::OK);
    }

    #[test]
    fn an_untitled_document_gets_nothing_from_the_folder_rule() {
        let dir = TempDir::new("folder-untitled");
        let pic = dir.file("pic.png");
        let folder = Folder::new(Documents::default());
        let id = folder.open.lock().unwrap().untitled();
        for reference in ["pic.png", as_written(&pic)] {
            folder.refused(id, reference, "untitled", &pic);
        }
    }
}
