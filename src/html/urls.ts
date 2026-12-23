// The two URLs a document's HTML may hold: where an `a`
// goes, and what an `img` shows. Both are judged on the attribute's value
// as HTML means it: with its character references decoded (text.ts), and
// then without what the URL standard itself ignores (url.spec.whatwg.org,
// "basic URL parser": leading and trailing C0 controls and spaces, and
// every tab and line break wherever it is). So `java&#x09;script:`,
// ` javascript:` and `javascript&colon;` are all `javascript:` here, as
// they are to a browser.

import { type ImageSource, imageSource } from "../images.ts";

const TAB_OR_BREAK = /[\t\n\r]/g;

/**
 * `value` without what a URL parser drops before it reads anything:
 * leading and trailing C0 controls and spaces, and any tab or line break.
 * The ends are found by counting, not by a pattern: one that looks for
 * "spaces, then the end" reads a long run of spaces in the middle again
 * from each of them.
 */
export function cleaned(value: string): string {
  let from = 0;
  let to = value.length;
  while (from < to && value.charCodeAt(from) <= 0x20) from += 1;
  while (to > from && value.charCodeAt(to - 1) <= 0x20) to -= 1;
  return value.slice(from, to).replace(TAB_OR_BREAK, "");
}

/** A scheme, as the URL standard reads one: a letter, then more, to a `:`. */
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
/** A path that starts on another host: two slashes, of either kind. */
const NETWORK_PATH = /^[\\/]{2}/;
/** http: or https:, then `//`, then something that could start a host. */
const WEB = /^https?:\/\/[^\\/?#]/i;

/**
 * What a relative address is read against, to ask the browser's own URL
 * parser where it leads. `.invalid` is reserved (RFC 2606): nothing is
 * ever there, and nothing is ever loaded from it.
 */
const BASE = "https://relative.invalid/";
const BASE_HOST = "relative.invalid";

/**
 * Where an `a` with `href` as its attribute's decoded value goes, or null
 * if it goes nowhere the app allows: then it isn't a link.
 *
 * Kept: `http:` and `https:` with a host, `mailto:`, a fragment (`#…`), and
 * a relative address with no scheme (`x.md`, `./x`, `../x`, `/x`, `?q`).
 * Not kept: every other scheme (`javascript:`, `vbscript:`, `data:`,
 * `file:`, `blob:` and the rest, a Windows drive's `C:` among them), a
 * network path (`//host/…`, or the same with backslashes, which a browser
 * reads as slashes), an empty address, and one a browser can't read.
 *
 * Two readings must agree, or it isn't kept: the patterns above, and the
 * browser's URL parser, which must find the same scheme, a host for http
 * and https, and, for a relative address, that it stays on the page it is
 * read against, at a path that names no other host. What is returned is the address as written, cleaned, never
 * the parser's own spelling of it, and cleaning it again changes nothing.
 */
export function linkHref(href: string): string | null {
  const address = cleaned(href);
  if (address === "") return null;
  const scheme = SCHEME.exec(address)?.[1].toLowerCase();
  let read: URL;
  try {
    read = new URL(address, BASE);
  } catch {
    return null;
  }
  if (scheme === undefined) {
    if (NETWORK_PATH.test(address)) return null;
    // On the page it is read against, and at a path that doesn't itself
    // start on another host once its dots are taken out (`/..//host/x`).
    return read.protocol === "https:" &&
      read.host === BASE_HOST &&
      !read.pathname.startsWith("//")
      ? address
      : null;
  }
  if (read.protocol !== `${scheme}:`) return null;
  if (scheme === "mailto") return address;
  if (scheme !== "http" && scheme !== "https") return null;
  return WEB.test(address) && read.hostname !== "" ? address : null;
}

/** What an `img` shows: its source, and what that names. */
export interface ImageSrc {
  /**
   * The source as the document has it, cleaned: what the app's image hook
   * and Rust are given, as a Markdown image's destination is.
   */
  src: string;
  /**
   * What it names, by the Markdown images' rule (src/images.ts,
   * imageSource): a local path, which Rust's image rules then decide, an
   * https: URL while REMOTE_IMAGES is true, or null for anything else,
   * which is drawn broken.
   */
  source: ImageSource;
}

/** An `img` whose `src` attribute's decoded value is `src`. */
export function imageSrc(src: string): ImageSrc {
  const address = cleaned(src);
  return { src: address, source: imageSource(address) };
}
