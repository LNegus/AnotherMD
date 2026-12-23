// Reading a document's raw HTML: what of it becomes an
// allowed element, with which attributes, and what stays text. One reading
// serves live preview and the export (dom.ts and string.ts write it), so
// the two can't disagree about what a document's HTML is.
//
// What it is given is raw HTML as CommonMark cuts it out of a document,
// which both Markdown parsers do the same way: the tags of one run of
// inline content, in order (readInline), or one HTML block's whole text
// (readBlock). What it gives is flat: a list of pieces, in the document's
// order, with nothing nested in anything. A piece is text, an element's
// start, an element's end, or an element with no content. Nothing here or
// in the writers calls itself, so no nesting, however deep, can use up the
// stack, and nesting is capped besides (MAX_DEPTH).
//
// What stays text, exactly as typed: a tag whose name isn't in the
// allowlist, with everything in it; a comment, a processing instruction, a
// declaration and a CDATA section; a `<` that starts none of them; and the
// whole of an element whose content HTML doesn't read as HTML (RAW_TEXT),
// up to its end tag, in a block and in a run of inline content alike. A
// tag in the allowlist keeps its allowed attributes (allowlist.ts) and
// loses the rest.
//
// Nesting has one rule for each kind of input, both written here once.
// - Inline: a start tag pairs with the next end tag of its name that
//   isn't inside another pair, so pairs nest and never cross. A start or
//   end tag that pairs with nothing shows as its source. Markdown's own
//   inline structure isn't known here: what is between the tags is the
//   caller's.
// - A block: an end tag closes the nearest open element of its name, and
//   those inside it; one that closes nothing is dropped. A start tag first
//   closes what HTML says it ends without an end tag (IMPLIED: a `li` the
//   `li` before it, a `p` whatever can't be inside a paragraph, a table's
//   cell the cell before it), so a document that leaves those end tags
//   out, as HTML lets it, is read as a browser reads it. An element still
//   open at the block's end stays open: `open` says which, for the block
//   after it (OpenBlocks).
//
// Two kinds of element are read but not drawn: their tags are hidden, and
// their content stays where it is.
// - An `a` with no `href` the app allows (urls.ts): its content is text,
//   not a link.
// - A part of a table (a row, a cell, a caption) with no `table` open
//   around it, as a browser drops those tags, and GitHub.

import {
  allowed,
  attributeRule,
  type ElementName,
  isVoid,
  kept,
} from "./allowlist.ts";
import { decodeAttribute, decodeText } from "./text.ts";
import { Scanner, type Tag } from "./tokens.ts";
import { type ImageSrc, imageSrc, linkHref } from "./urls.ts";

/**
 * How many elements may be open at once. A start tag past that shows as
 * its source, and so does its end tag.
 */
export const MAX_DEPTH = 100;

/** An attribute an element keeps: its name, and its value as checked. */
export type Attribute = readonly [name: string, value: string];

/** An allowed element as a document has it. */
export interface HtmlElement {
  readonly name: ElementName;
  /**
   * Its allowed attributes, each once, in the document's order, with the
   * values the allowlist kept. Never a URL: see `href` and `image`.
   */
  readonly attributes: readonly Attribute[];
  /** An `a`: where it goes, as urls.ts's linkHref() kept it. */
  readonly href?: string;
  /** An `img`: its source, and what that names (urls.ts, imageSrc). */
  readonly image?: ImageSrc;
}

/** A piece of a reading, in the document's order. */
export type Piece =
  /**
   * Text. `source` is whether it is a document's own HTML shown as typed
   * (a tag outside the allowlist, a comment), not text between tags, whose
   * character references are decoded.
   */
  | { readonly type: "text"; readonly text: string; readonly source: boolean }
  /** An element starts: what follows is inside it, up to its "close". */
  | { readonly type: "open"; readonly element: HtmlElement }
  /** The innermost open element, which has this name, ends. */
  | { readonly type: "close"; readonly name: ElementName }
  /** An element with no content: `br`, `hr`, `img` or `wbr`. */
  | { readonly type: "void"; readonly element: HtmlElement };

/**
 * What one tag of a run of inline content is. As a Piece, with, for a tag
 * that is half of a pair, the index of the other half in the run; and
 * "hidden" for either half of a pair that is read but not drawn.
 */
export type InlineTag =
  | { readonly type: "open"; readonly element: HtmlElement; readonly pair: number }
  | { readonly type: "close"; readonly name: ElementName; readonly pair: number }
  | { readonly type: "void"; readonly element: HtmlElement }
  | { readonly type: "text"; readonly text: string; readonly source: true }
  | { readonly type: "hidden"; readonly pair: number };

/** An element left open: its name, and whether it is drawn. */
export interface OpenElement {
  readonly name: ElementName;
  readonly drawn: boolean;
}

/** The elements open at a point between blocks, outermost first. */
export type Open = readonly OpenElement[];

/** One HTML block, read. */
export interface BlockReading {
  pieces: Piece[];
  /** The elements open after it, with those open before it it left open. */
  open: Open;
  /**
   * Whether it is end tags of allowed elements and white space, and
   * nothing else: `</details>` on a line of its own. Live preview hides
   * such a block, since it draws nothing.
   */
  onlyEndTags: boolean;
}

/**
 * The elements whose content HTML doesn't read as HTML, of those outside
 * the allowlist: one of these is text from its start tag to its end tag,
 * whatever is in between. With no end tag, it runs to the block's end in
 * a block, and to the run's end in a run of inline content.
 */
const RAW_TEXT: ReadonlySet<string> = new Set([
  "script", "style", "textarea", "title", "xmp", "iframe", "noembed",
  "noframes", "noscript",
]);

const names = (...list: ElementName[]): ReadonlySet<string> => new Set(list);

/** A table's parts: read but not drawn with no `table` open around them. */
const TABLE_PARTS = names("caption", "thead", "tbody", "tfoot", "tr", "th", "td");
const HEADINGS = names("h1", "h2", "h3", "h4", "h5", "h6");

/**
 * What a start tag ends without an end tag: the outermost open element
 * whose name is in `close`, among those opened after the innermost one
 * whose name is in `stop`, and everything inside it.
 */
interface Implied {
  close: ReadonlySet<string>;
  stop: ReadonlySet<string>;
}

/** HTML's "button scope", of the allowed elements: where a `p` is looked for. */
const CELLS = names("table", "td", "th", "caption");
/** Where a `li`, `dd` or `dt` is looked for: HTML's "special", less div and p. */
const BLOCKS = names(
  "blockquote", "caption", "details", "dl", "figcaption", "figure",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "ol", "pre", "summary", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
);
const ENDS_PARAGRAPH: Implied = { close: names("p"), stop: CELLS };
const ENDS_ITEM: Implied = { close: names("li"), stop: new Set([...BLOCKS, "dd", "dt"]) };
const ENDS_TERM: Implied = { close: names("dd", "dt"), stop: new Set([...BLOCKS, "li"]) };
const IN_TABLE = names("table");

/**
 * HTML's optional end tags, for the allowed elements
 * (html.spec.whatwg.org, "the rules for parsing tokens in HTML content").
 * Not all of that algorithm: an element that is misnested is closed where
 * its parent closes, and isn't opened again after it as a browser does.
 */
const IMPLIED: ReadonlyMap<string, readonly Implied[]> = new Map<string, readonly Implied[]>([
  ...[
    "blockquote", "details", "div", "dl", "figcaption", "figure", "ol", "p",
    "summary", "ul", "pre", "table", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  ].map((name): [string, Implied[]] => [name, [ENDS_PARAGRAPH]]),
  ["li", [ENDS_ITEM, ENDS_PARAGRAPH]],
  ["dd", [ENDS_TERM, ENDS_PARAGRAPH]],
  ["dt", [ENDS_TERM, ENDS_PARAGRAPH]],
  ["rt", [{ close: names("rt", "rp"), stop: names("ruby") }]],
  ["rp", [{ close: names("rt", "rp"), stop: names("ruby") }]],
  // A link can't be inside a link.
  ["a", [{ close: names("a"), stop: CELLS }]],
  ["caption", [{ close: names("caption", "thead", "tbody", "tfoot", "tr"), stop: IN_TABLE }]],
  ...["thead", "tbody", "tfoot"].map((name): [string, Implied[]] => [
    name,
    [{ close: names("caption", "thead", "tbody", "tfoot", "tr"), stop: IN_TABLE }],
  ]),
  ["tr", [{ close: names("caption", "tr"), stop: IN_TABLE }]],
  ...["td", "th"].map((name): [string, Implied[]] => [
    name,
    [
      {
        close: names("caption", "td", "th"),
        stop: names("table", "thead", "tbody", "tfoot", "tr"),
      },
    ],
  ]),
]);

const BLANK = /^[ \t\n\f\r]*$/;

/** `tag`, a start tag of an allowed element, as the element it starts. */
function elementOf(name: ElementName, tag: Tag): HtmlElement {
  const attributes: Attribute[] = [];
  let href: string | undefined;
  let image: ImageSrc | undefined;
  for (const { name: attribute, value } of tag.attributes) {
    const rule = attributeRule(name, attribute);
    if (!rule) continue;
    const decoded = value === null ? null : decodeAttribute(value);
    if (rule.kind === "link") href = linkHref(decoded ?? "") ?? undefined;
    else if (rule.kind === "image") image = imageSrc(decoded ?? "");
    else {
      const value = kept(rule, decoded);
      if (value !== null) attributes.push([attribute, value]);
    }
  }
  if (name === "a") return href === undefined ? { name, attributes } : { name, attributes, href };
  // An `img` always has a source to judge: with none, one that names nothing.
  if (name === "img") return { name, attributes, image: image ?? imageSrc("") };
  return { name, attributes };
}

/** An open element: `F` is what a reader keeps with it. */
type Frame<F> = F & { name: ElementName; drawn: boolean };

/**
 * The open elements, innermost last, with how many of each name there
 * are, so that an end tag that closes nothing costs one lookup; and the
 * start tags past MAX_DEPTH that showed as source, by name, so that their
 * end tags do too.
 */
class Nesting<F> {
  readonly frames: Frame<F>[] = [];
  private readonly counts = new Map<string, number>();
  private readonly deeper = new Map<string, number>();
  /** How many elements are open outside what `frames` holds. */
  private readonly outside: number;

  constructor(outside: number) {
    this.outside = outside;
  }

  get full(): boolean {
    return this.frames.length + this.outside >= MAX_DEPTH;
  }

  has(name: string): boolean {
    return (this.counts.get(name) ?? 0) > 0;
  }

  push(frame: Frame<F>) {
    this.frames.push(frame);
    this.counts.set(frame.name, (this.counts.get(frame.name) ?? 0) + 1);
  }

  /** The innermost frame, taken off. */
  pop(): Frame<F> {
    const frame = this.frames.pop();
    if (!frame) throw new Error("html: no element is open");
    this.counts.set(frame.name, (this.counts.get(frame.name) ?? 1) - 1);
    // Every tag past the cap was inside this one.
    if (this.deeper.size) this.deeper.clear();
    return frame;
  }

  /** A start tag of `name` showed as source, past the cap. */
  tooDeep(name: string) {
    this.deeper.set(name, (this.deeper.get(name) ?? 0) + 1);
  }

  /** Whether an end tag of `name` ends one of those; it is then counted off. */
  endsTooDeep(name: string): boolean {
    const count = this.deeper.get(name) ?? 0;
    if (count > 0) this.deeper.set(name, count - 1);
    return count > 0;
  }
}

/**
 * Whether `element`, about to be opened inside `nesting`'s elements, is
 * drawn: not a link with nowhere to go, nor a part of no table.
 */
const isDrawn = (element: HtmlElement, nesting: Nesting<unknown>): boolean =>
  element.name === "a"
    ? element.href !== undefined
    : !TABLE_PARTS.has(element.name) || nesting.has("table");

/** The one tag `text` is, if it is one tag and nothing else. */
function onlyTag(text: string): Tag | null {
  if (text.charCodeAt(0) !== 60) return null;
  const token = new Scanner(text, allowed).at(0);
  return token && token.kind !== "other" && token.to === text.length ? token : null;
}

/**
 * The tags of one run of inline content, read: a paragraph's, a heading's
 * or a table cell's, in order, each as its Markdown parser gives it
 * (@lezer/markdown's HTMLTag, Comment and ProcessingInstruction nodes;
 * markdown-it's `html_inline` tokens). One answer for each, in the same
 * order.
 *
 * After a RAW_TEXT element's start tag, every tag is source, up to and
 * including the first end tag of its name, or to the run's end: what is in
 * `<script>document.write("<b>x</b>")</script>` is never drawn, as in a
 * block. Only the run's tags are seen here, so an end tag that a block
 * would find inside another tag's text, or in text a Markdown parser kept
 * for itself (a code span), doesn't end it: inline, more stays source,
 * never less.
 */
export function readInline(tags: readonly string[]): InlineTag[] {
  const read: InlineTag[] = [];
  const nesting = new Nesting<{ index: number; element: HtmlElement }>(0);
  /** The RAW_TEXT element whose content the tags are in, if any. */
  let rawText: string | null = null;
  tags.forEach((text, index) => {
    // As typed, until it turns out to be half of a pair.
    read.push({ type: "text", text, source: true });
    const tag = onlyTag(text);
    if (rawText !== null) {
      if (tag?.kind === "end" && tag.name === rawText) rawText = null;
      return;
    }
    if (!tag) return;
    if (!allowed(tag.name)) {
      if (tag.kind === "start" && RAW_TEXT.has(tag.name)) rawText = tag.name;
      return;
    }
    const { name } = tag;
    if (tag.kind === "start") {
      if (isVoid(name)) read[index] = { type: "void", element: elementOf(name, tag) };
      else if (nesting.full) nesting.tooDeep(name);
      else {
        const element = elementOf(name, tag);
        nesting.push({ name, index, element, drawn: isDrawn(element, nesting) });
      }
      return;
    }
    if (isVoid(name) || nesting.endsTooDeep(name) || !nesting.has(name)) return;
    // Whatever was opened inside it and not closed pairs with nothing.
    let open = nesting.pop();
    while (open.name !== name) open = nesting.pop();
    if (open.drawn) {
      read[open.index] = { type: "open", element: open.element, pair: index };
      read[index] = { type: "close", name, pair: open.index };
    } else {
      read[open.index] = { type: "hidden", pair: index };
      read[index] = { type: "hidden", pair: open.index };
    }
  });
  return read;
}

/** Where the element `name`, whose start tag ends at `from`, ends. */
function rawTextEnd(scanner: Scanner, text: string, name: string, from: number): number {
  // Its end tag: `</name`, in any letter case, then what ends a tag's name.
  const end = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
  end.lastIndex = from;
  const found = end.exec(text);
  if (!found) return text.length;
  return scanner.at(found.index)?.to ?? text.length;
}

/**
 * One HTML block's whole text, read (@lezer/markdown's HTMLBlock,
 * CommentBlock and ProcessingInstructionBlock nodes; markdown-it's
 * `html_block` tokens). `open` is what the blocks before it left open, in
 * the quote, list item or document it is in: none, for a block read on
 * its own, as live preview reads each. `outside` is how many elements are
 * open around that quote or list item, which count towards MAX_DEPTH.
 */
export function readBlock(text: string, open: Open = [], outside = 0): BlockReading {
  const pieces: Piece[] = [];
  const nesting = new Nesting<object>(outside);
  for (const frame of open) nesting.push({ name: frame.name, drawn: frame.drawn });
  const scanner = new Scanner(text, allowed);
  let endTags = 0;
  let onlyEndTags = true;
  /** A `pre` has just started: a line break straight after it isn't text. */
  let afterPre = false;
  /** Where the text not yet given as a piece starts. */
  let textFrom = 0;

  const flush = (to: number) => {
    let run = text.slice(textFrom, to);
    if (afterPre && run.startsWith("\n")) run = run.slice(1);
    afterPre = false;
    if (run === "") return;
    if (onlyEndTags && !BLANK.test(run)) onlyEndTags = false;
    pieces.push({ type: "text", text: decodeText(run), source: false });
  };
  const source = (from: number, to: number) => {
    onlyEndTags = false;
    pieces.push({ type: "text", text: text.slice(from, to), source: true });
  };
  /** Close the innermost open elements, down to frame `index`. */
  const closeTo = (index: number) => {
    while (nesting.frames.length > index) {
      const frame = nesting.pop();
      if (frame.drawn) pieces.push({ type: "close", name: frame.name });
    }
  };
  const imply = ({ close, stop }: Implied) => {
    let any = false;
    for (const name of close) any ||= nesting.has(name);
    if (!any) return;
    const { frames } = nesting;
    let outermost = -1;
    for (let i = frames.length - 1; i >= 0 && !stop.has(frames[i].name); i--)
      if (close.has(frames[i].name)) outermost = i;
    if (outermost >= 0) closeTo(outermost);
  };

  for (let at = text.indexOf("<"); at >= 0; at = text.indexOf("<", at)) {
    const token = scanner.at(at);
    if (!token) {
      // A `<` that starts nothing: text, with what is around it.
      at += 1;
      continue;
    }
    flush(at);
    textFrom = token.to;
    if (token.kind === "other" || !allowed(token.name)) {
      if (token.kind === "start" && RAW_TEXT.has(token.name))
        textFrom = rawTextEnd(scanner, text, token.name, token.to);
      source(at, textFrom);
    } else if (token.kind === "end") {
      const { name } = token;
      if (nesting.endsTooDeep(name)) source(at, token.to);
      else {
        endTags += 1;
        if (!isVoid(name) && nesting.has(name)) {
          let index = nesting.frames.length - 1;
          while (nesting.frames[index].name !== name) index -= 1;
          closeTo(index);
        }
      }
    } else {
      const { name } = token;
      onlyEndTags = false;
      for (const rule of IMPLIED.get(name) ?? []) imply(rule);
      // A heading ends the heading it is straight inside.
      if (HEADINGS.has(name) && HEADINGS.has(nesting.frames.at(-1)?.name ?? ""))
        closeTo(nesting.frames.length - 1);
      if (isVoid(name)) pieces.push({ type: "void", element: elementOf(name, token) });
      else if (nesting.full) {
        nesting.tooDeep(name);
        source(at, token.to);
      } else {
        const element = elementOf(name, token);
        const drawn = isDrawn(element, nesting);
        nesting.push({ name, drawn });
        if (drawn) {
          pieces.push({ type: "open", element });
          afterPre = name === "pre";
        }
      }
    }
    at = textFrom;
  }
  flush(text.length);
  return {
    pieces,
    open: nesting.frames.map(({ name, drawn }) => ({ name, drawn })),
    onlyEndTags: onlyEndTags && endTags > 0,
  };
}

/** The pieces that close `open`'s elements, innermost first. */
export function closing(open: Open): Piece[] {
  const pieces: Piece[] = [];
  for (let i = open.length - 1; i >= 0; i--)
    if (open[i].drawn) pieces.push({ type: "close", name: open[i].name });
  return pieces;
}

/**
 * A document's HTML blocks, read in order, for a caller that writes the
 * Markdown blocks between them too, as the export does: an element one
 * block leaves open stays open over what follows, up to its end tag in a
 * later block of the same quote, list item or document, or to that
 * container's end. So a `<details>` block, some Markdown and a
 * `</details>` block come out as one element around the Markdown, as
 * GitHub draws it.
 *
 * The caller says where each quote and list item starts and ends, and
 * writes the pieces each call gives where they fall.
 */
export class OpenBlocks {
  /** What is open in each container the reading is inside, outermost first. */
  private readonly levels: Open[] = [[]];

  private get outside(): number {
    let count = 0;
    for (let i = 0; i < this.levels.length - 1; i++) count += this.levels[i].length;
    return count;
  }

  /** A quote or a list item starts. */
  enter() {
    this.levels.push([]);
  }

  /** The next HTML block of the innermost container. */
  block(text: string): BlockReading {
    const reading = readBlock(text, this.levels[this.levels.length - 1], this.outside);
    this.levels[this.levels.length - 1] = reading.open;
    return reading;
  }

  /**
   * The innermost quote or list item ends, or, with none open, the
   * document: the pieces that close what its blocks left open.
   */
  leave(): Piece[] {
    const open = this.levels.pop() ?? [];
    if (this.levels.length === 0) this.levels.push([]);
    return closing(open);
  }
}
