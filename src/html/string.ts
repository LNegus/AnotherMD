// The string writer: a reading (read.ts) as HTML text,
// for the export. What it writes is canonical, whatever the document had:
// only names from the allowlist, in lower case; every attribute's value
// in double quotes, escaped; and every piece of text escaped (text.ts). A
// browser that reads it back finds the elements, attributes and text the
// reading has, and nothing else.
//
// An image's source is never the document's to write. A local image's is
// handed back to the caller, which says what stands for it: the export
// puts a mark there and has Rust fill it in (src/export/markdown.ts,
// IMAGE_MARKS). A remote one is written as the browser's URL parser spells
// it, only if the Markdown images' rule allows it (urls.ts). Any other
// `img` is written with no `src` at all, and a browser draws its `alt`.
//
// The names and attributes written are checked against the allowlist
// again here, whatever the pieces say, as in dom.ts.

import { allowed, attributeRule, isVoid } from "./allowlist.ts";
import { closing, type HtmlElement, type InlineTag, type Open, type Piece } from "./read.ts";
import { escapeMarkedValue, escapeText, escapeValue } from "./text.ts";
import { imageSrc, linkHref } from "./urls.ts";

/** What the string writer is told. */
export interface StringOptions {
  /**
   * A local image: `src` is its source as the document has it. Returns
   * what to write as its `src` attribute's value, which is escaped as
   * every value is, but for U+0000, so the export's marks pass; null to
   * write no `src`.
   */
  localImage(src: string): string | null;
  /**
   * Write every `details` open, whatever the document says: for a page
   * that is printed.
   */
  openDetails?: boolean;
}

/** `element`'s start tag; "" for a name the allowlist doesn't have. */
function startTag(element: HtmlElement, options: StringOptions): string {
  const { name } = element;
  if (!allowed(name)) return "";
  let tag = `<${name}`;
  let open = false;
  for (const [attribute, value] of element.attributes) {
    const kind = attributeRule(name, attribute)?.kind;
    if (kind === undefined || kind === "link" || kind === "image") continue;
    open ||= attribute === "open";
    tag += ` ${attribute}="${escapeValue(value)}"`;
  }
  if (name === "details" && options.openDetails && !open) tag += ' open=""';
  if (name === "a") {
    // Checked where it was read, and again where it is written.
    const href = element.href === undefined ? null : linkHref(element.href);
    if (href !== null) tag += ` href="${escapeValue(href)}"`;
  }
  if (name === "img") {
    // Judged again from the source itself, not from what the piece says
    // it names.
    const { source } = imageSrc(element.image?.src ?? "");
    if (source?.kind === "remote") tag += ` src="${escapeValue(source.url)}"`;
    else if (source?.kind === "local") {
      const written = options.localImage(source.path);
      if (written !== null) tag += ` src="${escapeMarkedValue(written)}"`;
    }
  }
  return `${tag}>`;
}

/** Whether `element` is written: not a link with nowhere to go. */
const written = (element: HtmlElement) =>
  allowed(element.name) &&
  (element.name !== "a" || (element.href !== undefined && linkHref(element.href) !== null));

/**
 * `pieces` as HTML text. A "close" with nothing open to close in the same
 * call is written too: a block read after others can end what one of them
 * started (read.ts, OpenBlocks).
 */
export function writeString(
  pieces: Iterable<Piece | InlineTag>,
  options: StringOptions,
): string {
  let html = "";
  /** For each element open in this call, whether its start tag was written. */
  const open: boolean[] = [];
  /** A `pre` has just started: HTML drops a line break straight after it. */
  let afterPre = false;
  for (const piece of pieces) {
    let pre = false;
    if (piece.type === "text") {
      // So one is written for HTML to drop, and the text's own is kept.
      if (afterPre && piece.text.startsWith("\n")) html += "\n";
      html += escapeText(piece.text);
    } else if (piece.type === "close") {
      if ((open.pop() ?? true) && allowed(piece.name) && !isVoid(piece.name))
        html += `</${piece.name}>`;
    } else if (piece.type === "void") {
      const { element } = piece;
      if (allowed(element.name) && isVoid(element.name)) html += startTag(element, options);
    } else if (piece.type === "open") {
      const { element } = piece;
      // What is in a link with nowhere to go, or in a name that can't
      // have content, stays where it is, with no tags around it.
      const whole = written(element) && !isVoid(element.name);
      open.push(whole);
      if (whole) html += startTag(element, options);
      pre = whole && element.name === "pre";
    }
    afterPre = pre;
  }
  return html;
}

/**
 * The end tags of `open`'s elements, innermost first: what closes the
 * elements a block left open (read.ts, BlockReading), where the caller
 * ends them.
 */
export const endTags = (open: Open): string =>
  closing(open)
    .map((piece) => (piece.type === "close" && allowed(piece.name) ? `</${piece.name}>` : ""))
    .join("");
