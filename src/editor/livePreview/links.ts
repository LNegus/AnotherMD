// Opening links: Ctrl+click on a link, Cmd+click on macOS, hands
// its URL to the app (MountOptions.openLink, index.ts at the editor's
// top), which opens a web or email link in the system's browser or mail
// app and says in the status line why it opens nothing else (src/host.ts,
// src/document.ts). A plain click, or one with Shift or Alt, places the
// caret, as everywhere. Nothing here opens or loads anything itself, and
// nothing a click can follow is ever drawn: a link is text with a mark,
// not an `<a>`, so the webview never navigates.
//
// How a link is marked. Each link live preview draws carries its URL in
// LINK_ATTRIBUTE on an element around its text (markLink()), with a
// tooltip of the URL and how to open it: a Markdown link's or image-less
// reference link's text (inline.ts, draw()), an autolink's and a GFM bare
// URL's or address's text, and in a drawn table's cells the same
// (tables.ts copies a mark's attributes). On a line being edited, where
// the syntax shows, the rest of the link's markdown carries the URL too,
// with no tooltip and no look of its own (linkSyntax()): `](url "title")`
// and `][label]`, an autolink's `<` and `>`. A Ctrl+click finds the
// nearest element with the attribute around what was clicked (clickLink()).
// HTML links (html.ts) are marked with markLink() too, and open the same
// way.
//
// Which URL. The one CommonMark and GFM give the link, as the exported
// page has it (src/export/markdown.ts):
// - an inline link's destination, and a reference link's definition's,
//   without `<` and `>`, with backslash escapes and character references
//   decoded (images.ts, destination());
// - an autolink's text as typed, with `mailto:` before an address;
// - a bare URL as typed, with `http://` before a `www.` one and `mailto:`
//   before an address.
// Which of those may open is the app's to say: the editor hands over every
// link's URL.
//
// Reuse check (2026-11-23): @codemirror/view has no link handling but
// `EditorView.clickAddsSelectionRange`, the facet for Ctrl+click's added
// range, which a link's click never reaches here (clickLink() takes the
// mousedown first); @lezer/markdown gives the nodes. MarkText's
// packages/desktop (e4ed4cf4, MIT) has its page send the URL over IPC to
// its main process, which hands it to Electron's shell.openExternal
// (src/main/ipc/shell.ts): a command, where here there is none, and
// nothing to reuse in a webview with no shell.
// @uiw/codemirror-extensions-hyper-link 4.25.12 (MIT) draws an `<a
// href target="_blank">` widget after each URL, which a plain click
// follows: what this must not do.
import { Decoration, EditorView } from "@codemirror/view";

import type { LinkHook } from "../index.ts";

/** What a link drawn for Ctrl+click carries: its URL. */
export const LINK_ATTRIBUTE = "data-md-link";

/**
 * Whether the platform is macOS, where Cmd opens a link (the app's
 * keyboard shortcuts), as @codemirror/view decides it for its own keys.
 */
const MAC = /Mac/.test(navigator.platform);

/** How a link opens, for its tooltip. */
const HOW = MAC ? "Cmd+click to open" : "Ctrl+click to open";

/** A link's tooltip: its URL, and how to open it. */
const tooltip = (url: string) => (url === "" ? HOW : `${url}\n${HOW}`);

/**
 * Mark `element`, which draws a link's text, as a link to `url`, which a
 * Ctrl+click on it, or on anything inside it, opens: for HTML
 * links (html.ts), as linkText() marks a Markdown link's.
 */
export function markLink(element: Element, url: string) {
  element.setAttribute(LINK_ATTRIBUTE, url);
  element.setAttribute("title", tooltip(url));
}

/** The mark for a link's text: drawn as a link, and opened by Ctrl+click. */
export const linkText = (url: string) =>
  Decoration.mark({
    class: "cm-lp-link",
    attributes: { [LINK_ATTRIBUTE]: url, title: tooltip(url) },
  });

/**
 * The mark for the rest of a link's markdown, which shows on a line being
 * edited: opened by Ctrl+click too, and drawn as it was.
 */
export const linkSyntax = (url: string) =>
  Decoration.mark({ attributes: { [LINK_ATTRIBUTE]: url } });

/** A URI autolink's scheme (CommonMark, "Autolinks"). */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:/;

/** The URL of an autolink whose text, between `<` and `>`, is `text`. */
export const autolinkURL = (text: string) =>
  SCHEME.test(text) ? text : `mailto:${text}`;

/**
 * The URL of a GFM bare URL or address that reads `text`
 * (autolinks.ts, AUTOLINK_START): `www.` gets `http://`, an address
 * `mailto:`, and the rest (`http://`, `https://`, `mailto:`, `xmpp:`) are
 * URLs already.
 */
export function bareURL(text: string): string {
  if (text.startsWith("www.")) return `http://${text}`;
  return /^(?:https?:\/\/|mailto:|xmpp:)/.test(text) ? text : `mailto:${text}`;
}

/**
 * Ctrl+click (Cmd+click on macOS) on a link: hand its URL to `open`, and
 * take the mousedown, so the caret doesn't move and no range is added.
 * Anything else, a link clicked plainly or with Shift or Alt too, is left
 * to CodeMirror.
 */
function clickLink(event: MouseEvent, view: EditorView, open: LinkHook | undefined) {
  if (
    event.button !== 0 ||
    !(MAC ? event.metaKey : event.ctrlKey) ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  )
    return false;
  const link = event.target.closest(`[${LINK_ATTRIBUTE}]`);
  if (!link || !view.contentDOM.contains(link)) return false;
  event.preventDefault();
  open?.(link.getAttribute(LINK_ATTRIBUTE) ?? "");
  return true;
}

/** Ctrl+click on links, for codemirror.ts's mount(), with the app's hook. */
export const linkClicks = (open: LinkHook | undefined) =>
  EditorView.domEventHandlers({
    mousedown: (event, view) => clickLink(event, view, open),
  });
