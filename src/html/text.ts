// Character references, and escaping.
//
// Decoding is the `entities` package's (8.1.0, BSD-2-Clause; fb55), which
// markdown-it, the export's parser, already brings into the app, so it
// adds nothing to what ships. It decodes as the HTML standard does
// ("named character reference state" and after), from the standard's own
// table, with no document and no parser: `&amp;`, `&#38;` and `&#x26;`;
// the old names that need no `;` (`&amp`, `&lt`, `&copy`); a number that
// names no character, 0 among them, as U+FFFD; and 0x80 to 0x9F as
// Windows-1252 has them. In an attribute's value, a name with no `;` that
// is followed by `=`, a letter or a digit is left as typed, as HTML leaves
// it (`?a=1&copy=2` is not `©=2`). e2e/htmlText.spec.ts compares both with
// the browser's own parser, for every name in the table.
//
// Not the browser's parser, as src/editor/livePreview/images.ts asks it
// for one whole reference at a time: here the text is any text, and
// nothing of a document's is to be parsed as HTML (index.ts).

import { decodeHTML, decodeHTMLAttribute } from "entities";

/** `text`, a run of an HTML document's text, with its references decoded. */
export const decodeText = (text: string): string =>
  text.includes("&") ? decodeHTML(text) : text;

/** `value`, an attribute's value as written, with its references decoded. */
export const decodeAttribute = (value: string): string =>
  value.includes("&") ? decodeHTMLAttribute(value) : value;

// U+0000 never reaches a page: HTML has no way to write one, and the
// export marks its images with them (src/export/markdown.ts, imageMark),
// so a document must not be able to forge a mark. No reference decodes to
// one (above); this is for a caller's own text.
const UNSAFE_IN_TEXT = /[&<>\r\0]/g;
const UNSAFE_IN_VALUE = /[&<>"'`\r\0]/g;
const UNSAFE_IN_MARKED_VALUE = /[&<>"'`\r]/g;

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
  // A carriage return written as itself is read back as a line feed.
  "\r": "&#13;",
  "\0": "�",
};

const escaped = (character: string) => ESCAPES[character];

/** `text` as HTML that a browser reads back as exactly `text`. */
export const escapeText = (text: string): string => text.replace(UNSAFE_IN_TEXT, escaped);

/**
 * `value` as it goes between the double quotes of an attribute, read back
 * as exactly `value`.
 */
export const escapeValue = (value: string): string =>
  value.replace(UNSAFE_IN_VALUE, escaped);

/**
 * As escapeValue(), for what the string writer's caller gives it to stand
 * for a local image's source: its U+0000 are kept, since the export's
 * marks are made of them.
 */
export const escapeMarkedValue = (value: string): string =>
  value.replace(UNSAFE_IN_MARKED_VALUE, escaped);
