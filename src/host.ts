import { isTauri } from "@tauri-apps/api/core";

/**
 * Where the frontend is running. `pnpm dev` in a plain browser, and the
 * Playwright tests, have no Tauri IPC bridge. Anything that needs
 * Rust must check this first and fall back to the no-file state.
 */
export type Host = "tauri" | "browser";

export function detectHost(): Host {
  return isTauri() ? "tauri" : "browser";
}

// Opening a link. A
// Ctrl+click on a link (src/editor/, MountOptions.openLink) comes to the
// app as its URL. If it is a web or email link (linkAddress()), the
// webview asks Rust to open it by navigating its window (openLink()): no
// command and no permission. Rust's guard (src-tauri/src/links.rs) sees
// the navigation before anything loads, refuses it, as it does every
// navigation once the app's page is up, and opens the link it names in the
// system's browser or mail app. So the page never leaves the app, and
// every tab's unsaved text stays. Rust checks the link again and decides;
// the webview checks it first so that the status line can say why
// something opens nothing (src/document.ts).
//
// The window never navigates to the link itself, but to an address of the
// app's own that names it: the app's page, with the link percent-encoded
// in its query (OPEN_LINK). Tauri parses each URL with the `url` crate
// before it asks the guard, and lets a navigation it can't parse go ahead
// without asking (tauri-runtime-wry 2.12.3, src/lib.rs, `create_webview`:
// `.unwrap_or(true)`), and the browsers take addresses that crate doesn't:
// Chromium keeps a space in a host (`http://a b/` is `http://a%20b/`
// there), and Chromium and WebKit both take an `xn--` label that isn't
// valid punycode (`http://xn--zz/`). Navigating to one of those would
// leave the app. The app's own address is one the `url` crate parses
// whatever the link is, and a link it can't parse is then only a query the
// guard refuses to open.

/** The longest link Rust opens, in bytes as it encodes it (links.rs, MAX_LINK). */
export const MAX_LINK = 8 * 1024;

/** What a Ctrl+click on a link opens. */
export type LinkAddress =
  /** The link to ask Rust for: the browser's serialisation of its URL. */
  | { address: string }
  /** Nothing, and the status line says why. */
  | { refused: string };

export const NOT_WEB = "Only web and email links open.";
export const TOO_LONG = "This link is too long to open.";

/**
 * What a Ctrl+click on a link to `url` opens, as Rust's guard will: an
 * `http:` or `https:` URL with a host, or a `mailto:` one with none, with
 * no user name or password, no control character, and no longer than
 * MAX_LINK. Anything else opens nothing: a relative URL (`other.md`,
 * `#setup`), and `file:`, `javascript:`, `data:` and every other scheme.
 *
 * Rust may still refuse a link this lets by, and then nothing opens and
 * nothing says why: one whose host the `url` crate doesn't take, such as
 * `http://xn--zz/`.
 */
export function linkAddress(url: string): LinkAddress {
  // Before parsing, which drops a tab or a line break anywhere, and a
  // control character or space at either end: Rust refuses a link with a
  // control character (links.rs, `asked`), and must be given what the
  // document has to see it.
  if (CONTROL.test(url)) return { refused: NOT_WEB };
  let parsed: URL;
  try {
    // No base: a relative URL doesn't parse.
    parsed = new URL(url);
  } catch {
    return { refused: NOT_WEB };
  }
  const web = parsed.protocol === "http:" || parsed.protocol === "https:";
  const email = parsed.protocol === "mailto:" && parsed.host === "";
  if (
    !(web ? parsed.hostname !== "" : email) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    // Chromium's spelling of a host with a space in it, which is no host.
    parsed.hostname.includes("%")
  )
    return { refused: NOT_WEB };
  const address = parsed.href;
  return encodedLength(address) > MAX_LINK ? { refused: TOO_LONG } : { address };
}

/**
 * How long `href` is once each character RFC 3986 doesn't allow in a URI
 * is percent-encoded as UTF-8, as Rust encodes a link before it opens it
 * (links.rs, `rfc3986`) and measures it.
 */
function encodedLength(href: string): number {
  const utf8 = new TextEncoder();
  let length = 0;
  for (const c of href)
    length += URI.test(c) ? 1 : 3 * utf8.encode(c).length;
  return length;
}

/** A control character: C0, DEL or C1, as Rust's `char::is_control`. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\0-\x1f\x7f-\x9f]/;

/** A character RFC 3986 allows in a URI as it is (links.rs, `rfc3986`). */
const URI = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]$/;

/**
 * Keep a link dropped on the window from navigating it. A browser loads a
 * link dropped where the page doesn't take the drop, and in Tauri that
 * navigation goes to Rust's guard, which refuses it, but only if the `url`
 * crate can parse it (see the top of this file): one it can't, such as
 * `http://xn--zz/`, would leave the app and lose every tab's unsaved text.
 * So the page takes every drop and does nothing with one that nothing
 * else in it took. The editor takes a drop of text into it first
 * (CodeMirror's own `drop`, which inserts it), and Tauri's own drop
 * handling (`dragDropEnabled`, on by default) may take a drop of files, or
 * of what it reads as files, before the page sees it.
 *
 * A drop is the one way, besides openLink(), that the window could
 * navigate after the app has started: a document runs no script, draws no
 * `<a>`, form or frame, and the app's own code navigates only in
 * openLink(), to the app's own address. A reload is refused by Rust's
 * guard (links.rs).
 */
export function refuseDrops(target: Window = window): void {
  // Taking `dragover` makes the page the drop's target, so the browser
  // gives the drop to it, not to its own navigation.
  target.addEventListener("dragover", (event) => event.preventDefault());
  target.addEventListener("drop", (event) => event.preventDefault());
}

declare global {
  interface Window {
    /**
     * The tests' model of opening a link (e2e/rust.ts), which records the
     * address instead: dev builds only (openLink()).
     */
    __mdTestOpenLink?: (address: string) => void;
  }
}

/**
 * The address the window navigates to, to ask Rust for a link: the app's
 * own page, with the link, percent-encoded, as its one query (links.rs,
 * `asked`). Relative, so it is on the page's origin whatever that is.
 */
export const OPEN_LINK = "/?open-link=";

/**
 * Ask Rust to open `address`, a web or email link from linkAddress(), in
 * the system's browser or mail app, by navigating the window to the app's
 * own address that names it (OPEN_LINK), which Rust's guard refuses (see
 * the top of this file). In a plain browser, with no guard, nothing is
 * done: the page would reload.
 *
 * In a dev build, the tests' model of Rust takes the address instead
 * (`__mdTestOpenLink`), so that the page doesn't navigate. A production
 * build has none of that: `import.meta.env.DEV` is false there, the branch
 * goes, and vite.config.ts fails a build whose bundle names `__mdTest`.
 */
export function openLink(address: string): void {
  if (import.meta.env.DEV && window.__mdTestOpenLink) {
    window.__mdTestOpenLink(address);
    return;
  }
  if (detectHost() === "tauri")
    window.location.assign(OPEN_LINK + encodeURIComponent(address));
}
