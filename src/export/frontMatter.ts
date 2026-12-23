// Front matter in an export (decided on 2026-11-19). A YAML block
// at the very top of a document is left out of the HTML export, PDF… and
// Print…, and its `title:`, if it has one, titles the HTML page and the
// PDF in place of the file's name (render.ts, `exportTitle`). The
// document isn't changed, and live preview shows the block as it did: a
// rule, and the lines after it as a heading's.
//
// Which block is front matter: pandoc's rule for a YAML metadata block at
// the start of a document, which closes it with `---` or `...`, and tells
// it from a thematic break.
// - Its first line is `---`, after a byte order mark if the file has one,
//   and the line after that isn't blank: `---` and then a blank line is a
//   thematic break.
// - It ends at the first line after that which is `---` or `...`. Without
//   one it isn't front matter.
// - What is between is a YAML mapping. The first of its lines that isn't
//   blank or a comment is a key (`title: x`), and each line is blank, a
//   comment, a key, a list's item (`- x`) or indented (a value going on).
// Spaces and tabs may end the `---` and `...` lines. Anything else at the
// top, such as `---` and then a heading or a line of text, exports as
// before, as a rule and what follows it; and so does a block anywhere but
// at the very top. Where the reading is in doubt the block stays in the
// export, so nothing that may be the document's text is left out.
//
// Reused? Nothing fits. markdown-it-front-matter 0.2.4 (MIT) reads an
// unclosed block as going on to the end of the document, so a document
// that starts with a rule would export as nothing, and it reads neither
// `...` nor a title. Muya's (@muyajs/core 0.2.0, MIT,
// src/utils/marked/frontMatter.ts) reads no `...` either, can end a block
// at a `---` inside a line, and reads no title. A YAML parser such as
// js-yaml 4 (MIT) would read every form of a title, but one key's value,
// in the forms a title takes, is the few lines below.
//
// The title is read as YAML reads a string: plain (`title: A title`,
// without a `# comment` after it, and joined up if it goes on over
// indented lines), in single or double quotes with their escapes, or a
// block (`|` or `>`) of indented lines. A key given twice is read as its
// last, as PyYAML and Ruby's Psych (Jekyll's) read it. Line breaks, tabs
// and other control characters become spaces, and a run of spaces one.
// An empty or null title (`~`, `null`), or anything else (a list, a
// mapping, an alias, a tag, an escape that isn't a character) is none,
// and the page is titled by the file's name, as before. The title is
// written as text, escaped (render.ts), never as Markdown or HTML.
//
// Nothing here runs per keystroke: only when the user exports.

/** A document as an export reads it: its front matter apart. */
export interface FrontMatter {
  /** What is exported: the text after the block, or all of it if none. */
  body: string;
  /** The block's title, if it has one that is text; null if not. */
  title: string | null;
}

/** A first line of front matter, with its line break. */
const OPEN = /^\uFEFF?---[ \t]*(?:\r\n?|\n|$)/;
const CLOSE = /^(?:---|\.\.\.)[ \t]*$/;
const BLANK = /^[ \t]*$/;
const COMMENT = /^[ \t]*#/;
const INDENTED = /^[ \t]/;
/** A list's item: `-` and then a space, a tab or the line's end. */
const ITEM = /^-(?:[ \t]|$)/;
/**
 * A key at the start of a line, plain or quoted, then `:` and a space, a
 * tab or the line's end. The first group is the key as written, with any
 * spaces before its `:`, and the second its value on that line, if any.
 * A plain key ends at the first such `:`, so a line is read in one pass.
 */
const KEY =
  /^("(?:[^"\\]|\\.)*"[ \t]*|'(?:[^']|'')*'[ \t]*|[^\s#"'?:,[\]{}&*!|>%@`-](?:[^:]|:(?![ \t]|$))*):(?:[ \t]+(.*))?$/s;
/** The title's key, plain or quoted. */
const TITLE = new Set(["title", '"title"', "'title'"]);
/** What a plain value reads as null. */
const NULLS = new Set(["~", "null", "Null", "NULL"]);
/** A block's header: `|` or `>`, how to chomp and how far in, a comment. */
const BLOCK = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:[ \t]+#.*)?$/;
/** What starts a value that isn't text: a collection, an alias, a tag. */
const NOT_TEXT = /^[[{&*!@`%]/;

/** A double-quoted string's escapes, by the character after `\`. */
const ESCAPES: Readonly<Record<string, string>> = {
  "0": "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\x85",
  _: "\xa0",
  L: "\u2028",
  P: "\u2029",
  // A line break escaped: the lines join with nothing between.
  "\n": "",
};
/** The escapes of a character by its code: how many hex digits each has. */
const HEX: Readonly<Record<string, number>> = { x: 2, u: 4, U: 8 };

/** `text`'s lines, each with the offset just after its line break. */
function* linesOf(text: string): Generator<{ line: string; end: number }> {
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (let found = breaks.exec(text); found; found = breaks.exec(text)) {
    yield { line: text.slice(start, found.index), end: breaks.lastIndex };
    start = breaks.lastIndex;
  }
  yield { line: text.slice(start), end: text.length };
}

/**
 * `text`, a tab's Markdown, with its front matter apart, by the rules at
 * the top of this file. Reads no further than the block's last line, or
 * the first line that can't be front matter's.
 */
export function frontMatter(text: string): FrontMatter {
  const none: FrontMatter = { body: text, title: null };
  if (!OPEN.test(text)) return none;
  const block: string[] = [];
  let keyed = false;
  let first = true;
  for (const { line, end } of linesOf(text)) {
    if (first) {
      first = false;
      continue;
    }
    if (CLOSE.test(line))
      return keyed ? { body: text.slice(end), title: titleOf(block) } : none;
    if (BLANK.test(line)) {
      if (block.length === 0) return none;
    } else if (!COMMENT.test(line)) {
      const key = KEY.test(line);
      if (!key && (!keyed || !(ITEM.test(line) || INDENTED.test(line)))) return none;
      keyed = true;
    }
    block.push(line);
  }
  return none;
}

/** The title in `block`, front matter's lines; null if it has none. */
function titleOf(block: readonly string[]): string | null {
  let title: string | null = null;
  for (const [i, line] of block.entries()) {
    const key = KEY.exec(line);
    if (!key || !TITLE.has(key[1].trimEnd())) continue;
    // Its value may go on over the lines after it that are indented or
    // blank.
    let to = i + 1;
    while (to < block.length && (INDENTED.test(block[to]) || BLANK.test(block[to])))
      to += 1;
    title = valueOf(key[2] ?? "", block.slice(i + 1, to));
  }
  return title;
}

/**
 * A value as a title: `rest`, what follows its key on the key's line, and
 * `more`, the indented or blank lines after that. Null if it is empty or
 * null, or isn't text.
 */
function valueOf(rest: string, more: readonly string[]): string | null {
  const head = rest.trim();
  if (head === "" || head.startsWith("#")) {
    // It starts on the first of the lines after that holds anything.
    const at = more.findIndex((line) => !BLANK.test(line) && !COMMENT.test(line));
    if (at < 0) return null;
    const start = more[at].trim();
    // A list, a mapping, or a block's header where none can be.
    if (ITEM.test(start) || KEY.test(start) || /^[|>]/.test(start)) return null;
    return valueOf(start, more.slice(at + 1));
  }
  if (head[0] === "|" || head[0] === ">")
    return BLOCK.test(head) ? asTitle(more.join("\n")) : null;
  const lines = [head, ...more.map((line) => line.trim())].join("\n");
  if (head[0] === '"') return doubleQuoted(lines);
  if (head[0] === "'") return singleQuoted(lines);
  if (NOT_TEXT.test(head)) return null;
  // Plain: up to a comment, which a `#` after a space or a tab starts.
  const words: string[] = [];
  for (const line of lines.split("\n")) {
    if (line.startsWith("#")) break;
    const comment = line.search(/[ \t]#/);
    words.push(comment < 0 ? line : line.slice(0, comment));
    if (comment >= 0) break;
  }
  const plain = asTitle(words.join(" "));
  return plain !== null && NULLS.has(plain) ? null : plain;
}

/**
 * Whether `after`, what follows a quoted value's closing quote, is only
 * spaces and comments, as YAML has it.
 */
const onlyComments = (after: string) =>
  after
    .split("\n")
    .every((line, i) => BLANK.test(line) || (i === 0 ? /^[ \t]+#/ : /^#/).test(line));

/** A double-quoted value, from its opening quote; null if it isn't one. */
function doubleQuoted(source: string): string | null {
  let value = "";
  for (let i = 1; i < source.length; i++) {
    const char = source[i];
    if (char === '"') return onlyComments(source.slice(i + 1)) ? asTitle(value) : null;
    if (char !== "\\") {
      value += char;
      continue;
    }
    i += 1;
    const escape = source[i];
    if (escape === undefined) return null;
    if (Object.hasOwn(HEX, escape)) {
      const digits = source.slice(i + 1, i + 1 + HEX[escape]);
      if (!/^[0-9a-fA-F]+$/.test(digits) || digits.length !== HEX[escape]) return null;
      const code = parseInt(digits, 16);
      // Not a character: past Unicode's last, or half of a UTF-16 pair,
      // which no file can hold.
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
      value += String.fromCodePoint(code);
      i += digits.length;
    } else if (Object.hasOwn(ESCAPES, escape)) value += ESCAPES[escape];
    else return null;
  }
  return null;
}

/** A single-quoted value, from its opening quote; null if it isn't one. */
function singleQuoted(source: string): string | null {
  let value = "";
  for (let i = 1; i < source.length; i++) {
    if (source[i] !== "'") value += source[i];
    else if (source[i + 1] === "'") {
      value += "'";
      i += 1;
    } else return onlyComments(source.slice(i + 1)) ? asTitle(value) : null;
  }
  return null;
}

/**
 * `value` as a page's title: control characters and line breaks as
 * spaces, a run of spaces as one, and none at either end. Null if that
 * leaves nothing.
 */
function asTitle(value: string): string | null {
  const title = value
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return title === "" ? null : title;
}
