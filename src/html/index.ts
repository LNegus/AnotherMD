// A document's HTML, made safe. A `.md` file is
// untrusted, and this folder is all that stands between its raw HTML and
// a page: live preview's and the exported one. Both read
// a document's HTML here and write it with one of the two writers here,
// so they can't disagree about what is allowed, and anyone checking its
// security has one place to look. Nothing here is the editor's: no CodeMirror, and
// nothing drawn.
//
// The parts, each with its own account at its top:
// - allowlist.ts: the one table of elements and attributes.
// - urls.ts: which `href` is a link, and what an `img`'s `src` names.
// - text.ts: character references, and escaping.
// - tokens.ts: what is a tag, and what is text.
// - read.ts: raw HTML in; pieces out: text, and allowed elements with
//   checked attributes, nested by one rule for inline HTML and one for
//   HTML blocks.
// - dom.ts: pieces as nodes, for live preview, with a hook for images and
//   one for links.
// - string.ts: pieces as canonical HTML text, for the export.
// - look.ts: how the elements with no Markdown twin look.
//
// What holds, whatever a document says:
// - Only an element in the allowlist is ever made or written, with only
//   its allowed attributes, each value checked. Everything else is text,
//   exactly as typed.
// - Nothing of a document's is parsed as HTML, here or in a document of
//   its own: there is no parser's result to trust. The reader finds the
//   tags itself (tokens.ts), the DOM writer builds nodes one by one, and
//   the string writer escapes everything it didn't make up itself.
//   e2e/htmlModule.spec.ts fails if this folder's code so much as names
//   one of the ways to hand a browser HTML text.
// - A URL is kept only as urls.ts allows, is never among an element's
//   attributes, and is judged again where it is written.
// - No input makes it call itself, or read any character more than a
//   fixed number of times: the time is linear in the text's length, and
//   nesting is capped (read.ts, MAX_DEPTH).
//
// Reuse check (2026-11-19; versions and licences as published on npm):
// - DOMPurify 3.4.18 (MPL-2.0 OR Apache-2.0), the usual guard. It takes
//   HTML text, has the browser parse it in an inert document, and removes
//   from that tree what isn't allowed. Not used, for what the app needs
//   that it can't give: what it removes is gone, where here it must stay
//   as text, exactly as typed, and a parsed tree no longer has what was
//   typed; it draws `a` and `img` itself, where here the app's hooks
//   must; and a tag left open in one block must stay open over the
//   Markdown after it, which is the reader's doing, not a sanitiser's.
//   Its allowlist is also far wider (SVG, `style`, `class`, `id`, forms),
//   so every rule here would be configuration on top of it. Its test
//   vectors are the model for e2e/html/attacks.ts.
// - sanitize-html 2.18.2 (MIT, on htmlparser2 12.0.0, MIT): an allowlist
//   over a tokenizer, close to this in shape, with a mode that escapes
//   what it disallows. Not used: what it escapes it writes again from the
//   parsed tag, not as typed; it gives a string only, with no way to draw
//   a link or an image another way; and it brings htmlparser2,
//   domhandler, domutils, postcss and four more packages into the app
//   for a reading that is about 300 lines here.
// - GitHub's html-pipeline SanitizationFilter (MIT; main on 2026-11-19):
//   the list of elements is taken from it (allowlist.ts). Where the two
//   differ: `picture` and `source` are GitHub's and not here (`source`'s
//   `srcset` is a second way to name an image); `u` is here and not
//   GitHub's; and of the attributes GitHub allows on every element, only
//   those chosen for the app are here, so no `id`, `name`, `rel`, `role`,
//   `tabindex`, `cite`, `longdesc` or `aria-*`. `cellpadding` and
//   `cellspacing` are here from html-pipeline 2's list; the current one
//   no longer has them. GitHub takes http: images, and `xmpp:`, `irc:`
//   and its own apps' schemes in links before version 3; here an image
//   follows the Markdown images' rule, and a link is http(s), mailto or
//   relative. Its rule that a table's parts outside a `table` are removed
//   is read.ts's too.
// - markdown-it 15.0.3 (MIT), the export's parser: with `html: true` it
//   writes raw HTML through as it is, and its own sanitising is none. It
//   gives the export the tags and the blocks this folder reads.
// - `entities` 8.1.0 (BSD-2-Clause), which markdown-it brings: used, for
//   character references (text.ts).
// - MarkText (e4ed4cf4, MIT): Muya gives an HTML block to DOMPurify, with
//   its HTML and SVG profiles and `style` kept, and puts the result in
//   the page; for an inline tag it asks DOMPurify whether the tag and each
//   attribute are valid, and draws a block-level one as a span. Like this
//   folder it shows `script`, `style`, `textarea` and their kind as their
//   source (read.ts, RAW_TEXT). Nothing to take without DOMPurify.

export {
  type AttributeRule,
  ELEMENTS,
  type ElementName,
  type ElementRule,
  GLOBAL_ATTRIBUTES,
  MAX_SIZE,
  allowed,
  attributeRule,
  isVoid,
  kept,
} from "./allowlist.ts";
export {
  type DomHooks,
  type DomOptions,
  createElement,
  setAttributes,
  writeDom,
} from "./dom.ts";
export { type Declarations, type LookRule, htmlLook, lookCSS } from "./look.ts";
export {
  type Attribute,
  type BlockReading,
  type HtmlElement,
  type InlineTag,
  MAX_DEPTH,
  type Open,
  OpenBlocks,
  type OpenElement,
  type Piece,
  closing,
  readBlock,
  readInline,
} from "./read.ts";
export { type StringOptions, endTags, writeString } from "./string.ts";
export { decodeAttribute, decodeText, escapeText, escapeValue } from "./text.ts";
export { type ImageSrc, cleaned, imageSrc, linkHref } from "./urls.ts";
