// Where a tag is, in a document's raw HTML: the one place
// that decides what is a tag, a comment or the like, and what is text.
//
// It reads as the HTML standard's tokenizer does (html.spec.whatwg.org,
// "tag open state" to "self-closing start tag state"), which takes every
// tag CommonMark's grammar does (spec.commonmark.org, "Raw HTML"), so each
// tag the two Markdown parsers hand over is one here, and takes besides
// what people write inside an HTML block and browsers accept: a value with
// no quotes and a `=` in it (`<a href=https://example.com/?a=b>`), or no
// space between two attributes. Nothing here is a browser's parser, and
// nothing it reads is given to one: what it finds, the reader checks
// against the allowlist and the writers build afresh. So reading a tag
// more generously than a browser would, or less, can show a tag as text or
// text as a tag, but never lets anything through.
//
// Where the standard throws text away, this keeps it: a tag with no `>`
// before the text's end is no tag, and its `<` is text, as is a `<` that
// starts nothing. A comment, a processing instruction, a declaration or a
// CDATA section that never ends runs to the end of the text, as its
// CommonMark HTML block does.
//
// Time. Each construct is read once from its `<`. A tag that turns out to
// have no end has been read to the end of the text for nothing, and the
// next `<` starts another. So that a text made of such starts isn't read
// once for each of them, a scanner remembers, for each character, the
// states in which a failed read passed it: a read that comes to the same
// character in the same state can only fail the same way, and stops. Each
// character is then read at most once in each of the ten states, however
// the text is made.

/** An attribute as written: its name in lower case, and its value. */
export interface RawAttribute {
  name: string;
  /** As written, with no quotes; null if it has no `=`. */
  value: string | null;
}

/** A start or an end tag. */
export interface Tag {
  kind: "start" | "end";
  /** In lower case. */
  name: string;
  /**
   * A start tag's attributes, the first of each name: only for a name
   * the scanner was told is wanted.
   */
  attributes: RawAttribute[];
  /** Where it ends: after its `>`. */
  to: number;
}

/** A comment, a processing instruction, a declaration or a CDATA section. */
export interface Other {
  kind: "other";
  to: number;
}

const TAB = 9;
const LINE_FEED = 10;
const FORM_FEED = 12;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const BANG = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const SLASH = 47;
const EQUALS = 61;
const GREATER_THAN = 62;
const QUESTION = 63;

const isSpace = (code: number) =>
  code === SPACE ||
  code === LINE_FEED ||
  code === TAB ||
  code === CARRIAGE_RETURN ||
  code === FORM_FEED;

/** An ASCII letter. `charCodeAt()` past the end is NaN, which is none. */
const isLetter = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const UPPER = /[A-Z]/g;

/**
 * `text` with its ASCII capitals in lower case, as HTML compares names.
 * Not toLowerCase(), which also turns the Kelvin sign into a `k`.
 */
export const asciiLower = (text: string): string =>
  text.replace(UPPER, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

// The states of a tag being read, each a bit in Scanner's memory.
const NAME = 0;
const BEFORE_ATTRIBUTE = 1;
const ATTRIBUTE_NAME = 2;
const AFTER_ATTRIBUTE_NAME = 3;
const BEFORE_VALUE = 4;
const DOUBLE_QUOTED = 5;
const SINGLE_QUOTED = 6;
const UNQUOTED = 7;
const AFTER_QUOTED = 8;
const SELF_CLOSING = 9;

/** Reads the constructs of one text. */
export class Scanner {
  private readonly text: string;
  /** Whether to keep the attributes of a start tag with this name. */
  private readonly wanted: (name: string) => boolean;
  /**
   * For each character, the states a read that failed passed it in. Made
   * when the first read fails: most texts have none.
   */
  private failed: Uint16Array | null = null;

  constructor(text: string, wanted: (name: string) => boolean) {
    this.text = text;
    this.wanted = wanted;
  }

  /**
   * The construct that starts at `at`, where the text has a `<`; null if
   * none does, and the `<` is text.
   */
  at(at: number): Tag | Other | null {
    const { text } = this;
    const next = text.charCodeAt(at + 1);
    if (isLetter(next)) return this.tag(at + 1, "start");
    if (next === SLASH)
      return isLetter(text.charCodeAt(at + 2)) ? this.tag(at + 2, "end") : null;
    if (next === BANG) {
      // `<!-->` and `<!--->` are whole comments, as in HTML.
      if (text.startsWith("--", at + 2)) return this.other("-->", at + 2);
      if (text.startsWith("[CDATA[", at + 2)) return this.other("]]>", at + 9);
      return isLetter(text.charCodeAt(at + 2)) ? this.other(">", at + 3) : null;
    }
    if (next === QUESTION) return this.other("?>", at + 2);
    return null;
  }

  /** What ends with the first `end` from `from` on, or with the text. */
  private other(end: string, from: number): Other {
    const found = this.text.indexOf(end, from);
    return { kind: "other", to: found < 0 ? this.text.length : found + end.length };
  }

  /** The tag whose name starts at `nameFrom`; null if the text ends first. */
  private tag(nameFrom: number, kind: "start" | "end"): Tag | null {
    const { text } = this;
    const length = text.length;
    const failed = this.failed;
    const attributes: RawAttribute[] = [];
    let seen: Set<string> | null = null;
    let name = "";
    /** Whether this tag's attributes are kept. */
    let keep = false;
    let attribute = "";
    /** Where the attribute's name, or its value, being read starts. */
    let from = nameFrom;
    let state = NAME;

    const named = (to: number) => {
      name = asciiLower(text.slice(nameFrom, to));
      keep = kind === "start" && this.wanted(name);
    };
    const add = (value: string | null) => {
      if (!keep) return;
      seen ??= new Set();
      if (seen.has(attribute)) return;
      seen.add(attribute);
      attributes.push({ name: attribute, value });
    };
    const attributeNamed = (to: number) => {
      if (keep) attribute = asciiLower(text.slice(from, to));
    };

    for (let at = nameFrom; at < length; at++) {
      if (failed) {
        const bit = 1 << state;
        if (failed[at] & bit) return null;
        failed[at] |= bit;
      }
      const code = text.charCodeAt(at);
      switch (state) {
        case NAME:
          if (isSpace(code)) state = BEFORE_ATTRIBUTE;
          else if (code === SLASH) state = SELF_CLOSING;
          else if (code !== GREATER_THAN) break;
          named(at);
          break;
        case BEFORE_ATTRIBUTE:
          if (isSpace(code)) break;
          if (code === SLASH) state = SELF_CLOSING;
          else if (code !== GREATER_THAN) {
            // Whatever it is, a `=` too, it starts a name.
            from = at;
            state = ATTRIBUTE_NAME;
          }
          break;
        case ATTRIBUTE_NAME:
          if (isSpace(code)) {
            attributeNamed(at);
            state = AFTER_ATTRIBUTE_NAME;
          } else if (code === EQUALS) {
            attributeNamed(at);
            state = BEFORE_VALUE;
          } else if (code === SLASH || code === GREATER_THAN) {
            attributeNamed(at);
            add(null);
            if (code === SLASH) state = SELF_CLOSING;
          }
          break;
        case AFTER_ATTRIBUTE_NAME:
          if (isSpace(code)) break;
          if (code === EQUALS) {
            state = BEFORE_VALUE;
            break;
          }
          add(null);
          if (code === SLASH) state = SELF_CLOSING;
          else if (code !== GREATER_THAN) {
            from = at;
            state = ATTRIBUTE_NAME;
          }
          break;
        case BEFORE_VALUE:
          if (isSpace(code)) break;
          if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) {
            from = at + 1;
            state = code === DOUBLE_QUOTE ? DOUBLE_QUOTED : SINGLE_QUOTED;
          } else if (code === GREATER_THAN) add("");
          else {
            from = at;
            state = UNQUOTED;
          }
          break;
        case DOUBLE_QUOTED:
        case SINGLE_QUOTED:
          if (code === (state === DOUBLE_QUOTED ? DOUBLE_QUOTE : SINGLE_QUOTE)) {
            if (keep) add(text.slice(from, at));
            state = AFTER_QUOTED;
          }
          continue;
        case UNQUOTED:
          if (isSpace(code)) {
            if (keep) add(text.slice(from, at));
            state = BEFORE_ATTRIBUTE;
          } else if (code === GREATER_THAN) {
            if (keep) add(text.slice(from, at));
          }
          break;
        case AFTER_QUOTED:
          if (isSpace(code)) state = BEFORE_ATTRIBUTE;
          else if (code === SLASH) state = SELF_CLOSING;
          else if (code !== GREATER_THAN) {
            // No space after the quote: the next attribute starts here.
            from = at;
            state = ATTRIBUTE_NAME;
          }
          break;
        case SELF_CLOSING:
          if (isSpace(code)) state = BEFORE_ATTRIBUTE;
          else if (code !== GREATER_THAN && code !== SLASH) {
            from = at;
            state = ATTRIBUTE_NAME;
          }
          break;
      }
      // Outside a quoted value, a `>` ends the tag.
      if (code === GREATER_THAN) return { kind, name, attributes, to: at + 1 };
    }
    this.failed ??= new Uint16Array(length);
    return null;
  }
}
