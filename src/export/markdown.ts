// Markdown to HTML for the exported page: markdown-it, set
// up to read a document as live preview does, and to write nothing that
// runs.
//
// Which parser (2026-11-16; licences and versions as published on npm):
// - markdown-it 15.0.3 (MIT), used here. CommonMark, as live preview's
//   links follow it (src/editor/livePreview/inline.ts, references.ts): a
//   reference is a link only where its label is defined, and brackets pair
//   as the spec says. GFM tables with their alignment and `~~` are built
//   in. It parses to a flat list of tokens that a rule can change before
//   anything is written, and each kind of token has a rule that writes it,
//   which is where a code block gets its highlighting, an image's source
//   is taken out, and a cell's alignment becomes a class. It comes with
//   its own types. What it lacks, task lists and GFM's bare autolinks, is
//   the two rules below, with the editor module's rules for where a bare
//   autolink ends (src/editor/autolinks.ts).
// - micromark 4 with micromark-extension-gfm 3 (MIT): the closest to the
//   CommonMark and GFM specs, and it escapes HTML and drops unsafe URLs by
//   default. It writes HTML straight from its events, so changing what is
//   written (the image sources, the classes, the highlighted code) means
//   replacing its compiler's handlers, whose state isn't public, or going
//   through mdast and hast with four more packages. Its GFM bundle also
//   reads footnotes, which live preview shows as text, so the extensions
//   would be picked one by one.
// - marked 17 (MIT): the smallest and fastest, with GFM built in. It
//   doesn't follow CommonMark where live preview does (its own README
//   lists the spec tests it fails), writes raw HTML and any URL as given,
//   and reads tables and autolinks by its own rules.
// - HTML from the Lezer tree the editor already parses: the same blocks as
//   live preview by construction, and no new dependency. But
//   @lezer/markdown doesn't resolve references (every `[x]` is a Link
//   node; inline.ts, references.ts and linkTails.ts, 1,600 lines, work out
//   which are links, for the drawn lines only), and a tree gives no
//   HTML: tight and loose lists, a quote's or an item's continuation
//   lines, entities, escapes and a code block's own text would all be
//   written here. That is a Markdown compiler, with its own edge cases.
// - MarkText's packages/desktop (MIT; HEAD on 2026-11-16) exports what
//   Muya has rendered: Muya's own `ExportHtml` takes the editor's HTML,
//   sanitises it with DOMPurify and inlines its stylesheets. There is no
//   Markdown-to-HTML step to reuse without Muya.
//
// What is read as live preview reads it:
// - Raw HTML is cut out as CommonMark has it (an HTML block ends where the
//   spec says, and nothing in it is Markdown), and read and written by
//   src/html/, the one allowlist live preview draws by too. See
//   "Raw HTML" below.
// - Every link and image the document has is one here, whatever its URL,
//   as in live preview: markdown-it's own check (validateLink) would leave
//   `[x](javascript:…)` as text. A link whose URL isn't http(s), mailto,
//   relative or a fragment is written without its `href`, so it looks like
//   a link and goes nowhere.
// - Destinations are kept as Markdown means them, not percent-encoded
//   (normalizeLink), because an image's goes to Rust as the document has
//   it (render.ts). A link's is encoded when it's written.
// - Task lists and bare autolinks: the two rules below, after
//   @lezer/markdown's own (MIT), which the editor's parser uses for task
//   lists; a bare autolink ends where the editor's parser ends it.
// - Math is kept as typed, dollars and all, as live preview shows it: its
//   source, with no escape, entity, emphasis or line break of Markdown's
//   read in it, and nothing typeset. See "Math" below.
// Read as CommonMark, where live preview shows the source: a line break
// inside a paragraph is a space, an entity is its character, a backslash
// escape is the character alone, a setext heading has no underline, a link
// reference definition isn't shown, and an ordered list counts up from its
// first number. The line breaks and the list numbers stay as CommonMark
// has them, as GitHub's, VS Code's and Typora's exports do (decided on
// 2026-11-19). Front matter at the very top never reaches this
// file: render.ts takes it out first (frontMatter.ts).
//
// Math.
// Which text is math is pandoc's rule (its manual, `tex_math_dollars`):
// - A span, `$…$`: the opening `$` has a character that isn't white space
//   straight after it, and the closing `$` has one straight before it and
//   no digit straight after it, so `$5 and $10` stays text. A `$` after a
//   backslash neither opens nor closes one. `$$…$$` inside a paragraph is
//   a span too, with no rule about spaces.
// - A block: lines from one that starts with `$$` to the first that ends
//   with `$$`, which may be the same line, with no blank line between, as
//   TeX has none in a formula. It can end a paragraph, as a fenced code
//   block can. Without a closing line it isn't one, and its lines are read
//   as Markdown, where the span rule may still find math.
// - Where a span parts from pandoc's rule: URLs, code spans and links win,
//   as CommonMark has them win over other inline syntax. A span neither
//   opens nor closes inside a bare URL, an autolink, a code span or a
//   link's or an image's address, and the search for its closing dollar
//   gives up at the first of them after its opening one. So the `$` in an
//   OData URL's `?$top=5`, or in a code span's `$LIMIT`, closes no span
//   that a price before it opened: the price is text, and the URL or the
//   code is what it is without the math. Pandoc reads on to the closing
//   dollar. See "What math can't hold" below.
// What is written is the source from the first dollar to the last, in a
// `span` or a `pre` of class CLASSES.math, whose white space is kept
// (style.ts): a block's lines stay lines, as live preview shows them.
// Inside a quote or a list item, the lines are without the quote's marks
// and the item's indentation, as a code block's are.
// Looked at before writing the two rules here (2026-11-24; npm):
// - @mdit/plugin-tex 1.3.0 (MIT, for markdown-it 15; forked from
//   markdown-it-katex): its rule isn't pandoc's (no word character may
//   touch a span's dollars on the outside), it gives a rule the formula
//   without its dollars, trimmed, and a `$$` block with no end runs to the
//   end of the document. Its note on the paragraph rule asking a block
//   rule about every line is why a failed search is remembered below.
// - markdown-it-dollarmath 0.5.0 (MIT): for markdown-it 12 and 13.
// - markdown-it-texmath 1.0.0, markdown-it-katex 2.0.3 and
//   @vscode/markdown-it-katex 1.1.2 (all MIT): each typesets with KaTeX,
//   which the export leaves out: math is written as its source.
// - CodeMirror's and Lezer's packages have no math for Markdown, and
//   MarkText's export writes what Muya drew (above).
//
// Heading ids. A Markdown
// heading gets an `id` made from its text by GitHub's rule, so a link to
// `#setup`, or a table of contents written by hand, reaches its heading:
// lower case, each space a hyphen, and every other character dropped but
// letters, marks, digits, `_` and `-`. A repeat gets `-1`, `-2` and so on,
// and no two headings share an id. The text is what the heading shows: an
// image adds nothing, and nor does a tag of the document's HTML that is
// drawn. A heading whose text leaves nothing gets no id. The rule is
// html-pipeline's TableOfContentsFilter (MIT), GitHub's own, with the
// repeats counted as github-slugger 2.0.0 (ISC) counts them, so that
// `a`, `a` and `a-1` get three ids, not two: a few lines here, so neither
// is a dependency. A heading in the document's HTML gets none: src/html/
// writes those, and keeps no `id`.
//
// Nesting.
// Quotes and lists nest at most MAX_BLOCK_NESTING levels in an export, as
// in live preview: a quote is a level, and so is a list item with its
// list. Where a quote or a list would start one level deeper, the rest of
// the quote or list item it is in, up to the first line that leaves it, is
// kept as typed (keepTyped): one paragraph of its source, marks and all,
// with its line breaks and spaces kept (CLASSES.typed), and nothing in it
// read as Markdown or HTML. render.ts names its lines, so the status line
// can say it was kept. markdown-it's own limit (`maxNesting`, 100 by
// default, which counts a list and its item as two levels) skips whatever
// is past it, which for a list is the rest of the document; it is raised
// past anything the guard lets through, so it is never reached. Its inline
// limit is the same option: past it, marks are text, as before, and
// nothing is dropped. The guard wraps markdown-it's own quote and list
// rules, found by name in its ruler's `__rules__`, which its types mark
// internal: if an upgrade renames them, the first export throws, and
// e2e/exportGuard.spec.ts fails with the rest. Looked at first
// (2026-11-30): markdown-it has no option or hook for what is past its
// limit, only the limit; npm has no plugin for it (searched for
// markdown-it with nesting and maxNesting); and MarkText's export writes
// what Muya drew (above).
//
// Raw HTML. A document's HTML is read by
// src/html/'s reader and written by its string writer: allowed elements as
// HTML, with only their checked attributes, and everything else as text,
// highlighted as HTML, as all of it once was. Nothing of the document's
// reaches the page any other way: every tag is either the string writer's
// own, rebuilt from the allowlist, or text it escaped.
// - Inline tags (`html_inline`) are read together, a paragraph's, a
//   heading's or a cell's at a time (readInline): a start tag pairs with
//   its end tag in the same run, and one that pairs with nothing is text.
// - An HTML block (`html_block`) that draws something (any allowed
//   element, or only end tags, as `</details>` is) is written as what it
//   draws; one with nothing allowed in it is its source, as before. An
//   element still open at a block's end stays open over the Markdown
//   blocks after it, up to its end tag, or the end of its quote, list item
//   or the document, where it is closed (OpenBlocks). So a `<details>`
//   block, Markdown, and a `</details>` block are one `details` around the
//   Markdown, as GitHub draws them. Live preview draws each block on its
//   own, so there the Markdown is beside the `details`, not in it.
// - An `img` is an image as a Markdown image is: a local source is marked
//   for Rust (imageMark), a remote one is written as the browser's URL
//   parser spells it, and any other is written with no `src`, so it is
//   drawn broken. An `a` is a link with its checked `href`.
// - A `details` keeps `open` as written, except in the print view, which
//   asks for every one open (RenderEnv, openDetails), so paper hides
//   nothing.
// The reading happens before writing (readHtml), in the document's order,
// since a tag's partner, or a block's open elements, can come later.
import createMarkdownIt, {
  type Env,
  type MarkdownIt,
  type StateBlock,
  type StateCore,
  type StateInline,
  type Token,
} from "markdown-it";

import { AUTOLINK_START, AutolinkEnds, type CodeRun } from "../editor/index.ts";
import {
  type InlineTag,
  OpenBlocks,
  type Piece,
  readInline,
  type StringOptions,
  writeString,
} from "../html/index.ts";
import { imageSource } from "../images.ts";
import { CLASSES, FIT, MAX_DIGITS } from "./style.ts";

/** What a render passes through markdown-it, with markdown-it's own. */
export interface RenderEnv extends Env {
  /** Each local image's source, in the order written (render.ts). */
  images: string[];
  /**
   * The heading ids written so far, each with the last number added to
   * it for a repeat (headingId).
   */
  ids: Map<string, number>;
  /** Write every `details` open, whatever the document says: for print. */
  openDetails?: boolean;
}

/**
 * What stands in the HTML for local image `index`'s `src` value, until
 * render.ts cuts the page there. markdown-it replaces every NUL in a
 * document before parsing it, so nothing else in its output has one.
 */
export const imageMark = (index: number) => `\0${index}\0`;
/** Every imageMark() in a page. */
export const IMAGE_MARKS = /\0\d+\0/g;

/**
 * A code block's or an HTML block's text: its token's, without the line
 * break that ends its last line.
 */
export const codeText = (token: Token) => token.content.replace(/\n$/, "");

/** The types of math's two tokens: a span's, and a block's. */
const MATH_SPAN = "math_inline";
const MATH_BLOCK = "math_block";

/**
 * How many levels quotes and lists nest in an export: a quote is one, and
 * so is a list item with its list. See "Nesting" above.
 */
export const MAX_BLOCK_NESTING = 100;

/** The type of the token for a block nested too deep, kept as typed. */
export const TYPED_BLOCK = "typed_block";

/** A token's highlighted text, which render.ts sets before writing. */
export const runsOf = (token: Token) =>
  (token.meta?.runs as CodeRun[] | null | undefined) ?? null;

/** What readHtml() and render.ts keep with a token, in its `meta`. */
export interface HtmlMeta {
  /**
   * An `html_inline` or `html_block` shown as its source: its text,
   * highlighted as HTML. render.ts sets it.
   */
  runs?: CodeRun[] | null;
  /** An `html_inline`: what its tag is, read with the rest of its run. */
  tag?: InlineTag;
  /**
   * An `html_block`: its pieces, if it draws anything; null if it is its
   * source.
   */
  pieces?: Piece[] | null;
  /**
   * A drawn `html_block`'s pieces that are its source, highlighted, in
   * order: one for each "text" piece whose `source` is true. render.ts
   * sets them.
   */
  sources?: (CodeRun[] | null)[];
  /** A quote's or a list item's end: what closes what its blocks left open. */
  closing?: Piece[];
}

/** What readHtml() keeps with `token`: nothing, for a token it didn't read. */
export const metaOf = (token: Token): HtmlMeta => token.meta ?? {};

/** A piece that is a document's own HTML shown as typed. */
export const isSource = (piece: Piece): piece is Piece & { type: "text"; source: true } =>
  piece.type === "text" && piece.source;

/**
 * Whether a block read as `pieces` draws anything: an allowed element, or
 * only end tags (`onlyEndTags`), which live preview hides, as their
 * elements' ends draw nothing. One with neither is shown as its source.
 */
const drawsAnything = (pieces: readonly Piece[], onlyEndTags: boolean) =>
  onlyEndTags || pieces.some((piece) => piece.type !== "text");

/**
 * Read the raw HTML in `tokens`, a document's, as the top of this file
 * says, keeping in each token's `meta` what writing it needs. Returns the
 * pieces that close what is still open at the document's end.
 */
export function readHtml(tokens: readonly Token[]): Piece[] {
  const blocks = new OpenBlocks();
  for (const token of tokens) {
    if (token.type === "blockquote_open" || token.type === "list_item_open") blocks.enter();
    else if (token.type === "blockquote_close" || token.type === "list_item_close")
      token.meta = { ...metaOf(token), closing: blocks.leave() } satisfies HtmlMeta;
    else if (token.type === "html_block") {
      // Without the line break that ends the block, as live preview reads
      // it: in a `pre` left open, that would be a line of its own.
      const { pieces, onlyEndTags } = blocks.block(codeText(token));
      token.meta = {
        pieces: drawsAnything(pieces, onlyEndTags) ? pieces : null,
      } satisfies HtmlMeta;
    } else if (token.type === "inline") {
      const tags = (token.children ?? []).filter((child) => child.type === "html_inline");
      const read = readInline(tags.map((tag) => tag.content));
      tags.forEach((tag, i) => (tag.meta = { tag: read[i] } satisfies HtmlMeta));
    }
  }
  return blocks.leave();
}

/** Whether `token` is an inline tag that draws as HTML, not as its source. */
export const drawnTag = (token: Token) => {
  const { tag } = metaOf(token);
  return token.type === "html_inline" && tag !== undefined && tag.type !== "text";
};

/**
 * What the string writer is told in a render: each local image is marked
 * for Rust, as a Markdown image is, and listed in `env`.
 */
const stringOptions = (env: RenderEnv): StringOptions => ({
  localImage(src) {
    const mark = imageMark(env.images.length);
    env.images.push(src);
    return mark;
  },
  openDetails: env.openDetails,
});

/**
 * `pieces` as HTML, with each piece that is source written by `source`,
 * which is given its index among them. The rest go to the string writer
 * together, between the source pieces, so a `pre` keeps its first line
 * break (string.ts); an end tag in one call for a start tag in another is
 * written all the same.
 */
export function writePieces(
  pieces: readonly Piece[],
  env: RenderEnv,
  source: (text: string, index: number) => string,
): string {
  const options = stringOptions(env);
  let html = "";
  let run: Piece[] = [];
  let sources = 0;
  for (const piece of pieces)
    if (isSource(piece)) {
      html += writeString(run, options) + source(piece.text, sources++);
      run = [];
    } else run.push(piece);
  return html + writeString(run, options);
}

// Math: the two rules the top of this file describes.
const DOLLAR = 0x24;
const BACKSLASH = 0x5c;
const BACKTICK = 0x60;
const LINE_FEED = 0x0a;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;

/** Whether the character at `at` in `src` has a backslash escaping it. */
function escaped(src: string, at: number): boolean {
  let slashes = 0;
  while (src.charCodeAt(at - 1 - slashes) === BACKSLASH) slashes += 1;
  return slashes % 2 === 1;
}

/** The index in `sorted`, ascending, of its first number above `value`. */
function firstAbove(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] > value) high = middle;
    else low = middle + 1;
  }
  return low;
}

// What math can't hold: a bare URL, an autolink, a code span or a link's
// address (the top of this file). Each is found in a paragraph's source as
// markdown-it would read it with no math there, once, by the first span
// that has a closing dollar to ask about:
// - a bare URL by autolinksIn(), below, as the bare-autolink rule finds
//   it, with its brackets counted from the paragraph's start;
// - a code span as markdown-it's backticks rule pairs them: a run of
//   backticks, the first of which a backslash may escape, closed by the
//   next run just as long;
// - an autolink by markdown-it's own patterns (MIT;
//   src/rules_inline/autolink.ts): a URI with a scheme, or an email
//   address, between a `<` and the next `>`;
// - a link's or an image's address: the `(` straight after a `]` that
//   closes a `[`, when markdown-it's link rule reads a destination and a
//   title, each optional, and a `)` from it, by its own helpers.
// What wouldn't be one in markdown-it's reading only on unusual input (a
// backtick inside an autolink, say, or a URL inside a tag) still counts.
// Looked at first (2026-12-02): no markdown-it plugin for math on npm
// (above) lets a code span or a link win over a span; markdown-it's own
// rules take what they read as tokens, with no positions in the source.
// eslint-disable-next-line no-control-regex
const AUTOLINK_URI = /^[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^<>\x00-\x20]*$/;
const AUTOLINK_EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const ANGLES = /[<>]/g;
const BRACKETS = /[\\[\]]/g;

/** Where each code span in `src` starts, after any escaped backtick. */
function codeSpans(src: string): number[] {
  const runs: number[] = [];
  const lengths: number[] = [];
  for (let at = src.indexOf("`"); at !== -1; ) {
    let end = at + 1;
    while (src.charCodeAt(end) === BACKTICK) end += 1;
    runs.push(at);
    lengths.push(end - at);
    at = src.indexOf("`", end);
  }
  // The runs of each length, as their indexes among all of them.
  const byLength = new Map<number, number[]>();
  lengths.forEach((length, i) => {
    const same = byLength.get(length);
    if (same) same.push(i);
    else byLength.set(length, [i]);
  });
  const starts: number[] = [];
  for (let i = 0; i < runs.length; i++) {
    const skip = escaped(src, runs[i]) ? 1 : 0;
    const same = byLength.get(lengths[i] - skip);
    if (!same) continue;
    const close = firstAbove(same, i);
    if (close === same.length) continue;
    starts.push(runs[i] + skip);
    i = same[close];
  }
  return starts;
}

/** Where each autolink in `src` starts: its `<`. */
function autolinkStarts(src: string): number[] {
  const starts: number[] = [];
  let open = -1;
  ANGLES.lastIndex = 0;
  for (let found = ANGLES.exec(src); found; found = ANGLES.exec(src)) {
    const at = found.index;
    if (src[at] === "<") open = escaped(src, at) ? -1 : at;
    else if (open !== -1) {
      const inside = src.slice(open + 1, at);
      if (AUTOLINK_URI.test(inside) || AUTOLINK_EMAIL.test(inside)) starts.push(open);
      open = -1;
    }
  }
  return starts;
}

/**
 * Whether markdown-it's link rule reads the rest of a link's address from
 * `from`, just after its `(`: spaces and line breaks, a destination and a
 * title, each optional, and the `)`.
 */
function addressCloses(md: MarkdownIt, src: string, from: number): boolean {
  const max = src.length;
  let pos = from;
  const skipSpaces = () => {
    while (
      pos < max &&
      (md.utils.isSpace(src.charCodeAt(pos)) || src.charCodeAt(pos) === LINE_FEED)
    )
      pos += 1;
  };
  skipSpaces();
  const destination = md.helpers.parseLinkDestination(src, pos, max);
  if (destination.ok) {
    pos = destination.pos;
    const end = pos;
    skipSpaces();
    const title = md.helpers.parseLinkTitle(src, pos, max);
    if (pos !== end && title.ok) {
      pos = title.pos;
      skipSpaces();
    }
  }
  return src.charCodeAt(pos) === CLOSE_PAREN;
}

/** Where each link's or image's address in `src` starts: its `(`. */
function linkAddresses(md: MarkdownIt, src: string): number[] {
  const starts: number[] = [];
  let open = 0;
  BRACKETS.lastIndex = 0;
  for (let found = BRACKETS.exec(src); found; found = BRACKETS.exec(src)) {
    const at = found.index;
    if (src[at] === "\\") BRACKETS.lastIndex = at + 2;
    else if (src[at] === "[") open += 1;
    else if (open > 0) {
      open -= 1;
      if (src.charCodeAt(at + 1) === OPEN_PAREN && addressCloses(md, src, at + 2))
        starts.push(at + 1);
    }
  }
  return starts;
}

/** What math can't hold in a paragraph, each in the order it starts. */
interface Unmathable {
  /** Where each bare URL starts. */
  urlFrom: number[];
  /** Where each bare URL ends, in the same order. */
  urlTo: number[];
  /** Where each bare URL, autolink, code span or link's address starts. */
  starts: number[];
}

const unmathable = new WeakMap<StateInline, Unmathable>();

function unmathableIn(state: StateInline): Unmathable {
  let found = unmathable.get(state);
  if (found) return found;
  const { src, md } = state;
  // Every bare URL has one of these in it (AUTOLINK_START; a `mailto:` or
  // `xmpp:` one an email address). Most paragraphs have none, and are
  // spared the search, the longest of the four.
  const mayHoldUrl = src.includes("://") || src.includes("www.") || src.includes("@");
  const urls = mayHoldUrl ? autolinksIn(src, " ", 0) : [];
  const urlFrom = urls.map((url) => url.from);
  found = {
    urlFrom,
    urlTo: urls.map((url) => url.to),
    starts: [
      ...urlFrom,
      ...codeSpans(src),
      ...autolinkStarts(src),
      ...linkAddresses(md, src),
    ].sort((a, b) => a - b),
  };
  unmathable.set(state, found);
  return found;
}

/**
 * Whether math that opens at `state.pos` may close with the dollar at
 * `close`: its opening dollar isn't in a bare URL, and nothing math can't
 * hold starts between the two.
 */
function mayClose(state: StateInline, close: number): boolean {
  const { pos } = state;
  const { urlFrom, urlTo, starts } = unmathableIn(state);
  const url = firstAbove(urlFrom, pos) - 1;
  if (url >= 0 && pos < urlTo[url]) return false;
  const next = firstAbove(starts, pos);
  return next === starts.length || starts[next] > close;
}

/**
 * Where each `$` that could close a span is in a paragraph's text: after a
 * character that isn't white space, before one that isn't a digit, and not
 * escaped. It doesn't depend on where the span opens, so a paragraph's are
 * found once, by the first `$` that asks, however many of them it has.
 */
const closers = new WeakMap<StateInline, number[]>();

function spanClosers(state: StateInline): number[] {
  let found = closers.get(state);
  if (found) return found;
  found = [];
  const { src } = state;
  const { isWhiteSpace } = state.md.utils;
  for (let at = src.indexOf("$", 1); at !== -1; at = src.indexOf("$", at + 1)) {
    const after = src.charCodeAt(at + 1);
    if (
      !isWhiteSpace(src.charCodeAt(at - 1)) &&
      !(after >= 0x30 && after <= 0x39) &&
      !escaped(src, at)
    )
      found.push(at);
  }
  closers.set(state, found);
  return found;
}

/**
 * Where the math that opens at `state.pos`, a `$`, ends: after its closing
 * dollar. -1 if none opens there.
 */
function mathEnd(state: StateInline): number {
  const { src, pos, posMax } = state;
  if (src.charCodeAt(pos + 1) === DOLLAR && pos + 1 < posMax) {
    // `$$…$$`. Each `$$` after an opening one closes it, so a search that
    // finds none is the paragraph's last. Where the first may not close
    // it, the rule for one dollar is asked instead.
    for (let at = src.indexOf("$$", pos + 2); at !== -1; at = src.indexOf("$$", at + 1)) {
      if (at + 2 > posMax) break;
      if (escaped(src, at)) continue;
      if (mayClose(state, at)) return at + 2;
      break;
    }
  }
  if (pos + 1 >= posMax || state.md.utils.isWhiteSpace(src.charCodeAt(pos + 1))) return -1;
  // The first closer with something between it and the opening `$`.
  const found = spanClosers(state);
  const next = firstAbove(found, pos + 1);
  if (next === found.length || found[next] >= posMax) return -1;
  return mayClose(state, found[next]) ? found[next] + 1 : -1;
}

/**
 * A span of math, as one token whose content is its source, dollars
 * included. The text rule stops at every `$`, and the escape rule takes a
 * `\$` first, so this is asked at each `$` that isn't escaped. Asked
 * silently too, when a link's text is looked for: math that opens inside
 * brackets and closes outside them, with no link's address between, is
 * math, and the brackets aren't a link's, as pandoc has it. Where a
 * link's address is between, the link wins (mayClose).
 */
function mathSpan(state: StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== DOLLAR) return false;
  const end = mathEnd(state);
  if (end === -1) return false;
  if (!silent) {
    const token = state.push(MATH_SPAN, "span", 0);
    token.content = state.src.slice(state.pos, end);
    token.markup = token.content.startsWith("$$") ? "$$" : "$";
  }
  state.pos = end;
  return true;
}

/**
 * The line that stopped the last search for a block's closing line, which
 * found none: a blank line, a line outside the quote or list item, or the
 * end. No line before it closes a block, so a search that starts before
 * it, while it still stops one, has its answer without reading the lines
 * again. Without it, a paragraph of lines that each start with `$$`, which
 * the paragraph rule asks about one by one, would be read once for each.
 */
const stops = new WeakMap<StateBlock, { from: number; stop: number }>();

/** Whether line `line` ends with a closing `$$`, at or after `from`. */
function closesBlock(state: StateBlock, line: number, from: number): boolean {
  const end = state.skipSpacesBack(state.eMarks[line], from);
  return (
    end - from >= 2 &&
    state.src.charCodeAt(end - 1) === DOLLAR &&
    state.src.charCodeAt(end - 2) === DOLLAR &&
    !escaped(state.src, end - 2)
  );
}

/** A block of math, as one token whose content is its lines. */
function mathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  if (!state.src.startsWith("$$", start) || start + 2 > state.eMarks[startLine])
    return false;
  const stopsAt = (line: number) =>
    line >= endLine || state.isEmpty(line) || state.sCount[line] < state.blkIndent;
  let last = startLine;
  if (!closesBlock(state, startLine, start + 2)) {
    const known = stops.get(state);
    if (known && known.from <= startLine && startLine < known.stop && stopsAt(known.stop))
      return false;
    for (last = startLine + 1; ; last++) {
      if (stopsAt(last)) {
        stops.set(state, { from: startLine, stop: last });
        return false;
      }
      if (closesBlock(state, last, state.bMarks[last] + state.tShift[last])) break;
    }
  }
  if (silent) return true;
  state.line = last + 1;
  const token = state.push(MATH_BLOCK, "pre", 0);
  token.content = state.getLines(startLine, state.line, state.blkIndent, false);
  token.markup = "$$";
  token.map = [startLine, state.line];
  return true;
}

// Nesting: the guard the top of this file describes.

/** How many quotes and lists each parse is inside, while it reads blocks. */
const depths = new WeakMap<StateBlock, number>();

/**
 * Keep the rest of the quote or list item that `state` is reading, from
 * `startLine`, as typed: up to the first line that leaves it, which is
 * less indented than its blocks, or `endLine`, its end. A quote's line
 * with no `>` that carries on a paragraph in it (which markdown-it marks
 * with an indent of -1) is in it. Blank lines at its end are left to it.
 * One token, with its source and where it was.
 */
function keepTyped(state: StateBlock, startLine: number, endLine: number): void {
  let end = startLine + 1;
  for (let line = end; line < endLine; line++) {
    if (state.isEmpty(line)) continue;
    const indent = state.sCount[line];
    if (indent >= 0 && indent < state.blkIndent) break;
    end = line + 1;
  }
  const token = state.push(TYPED_BLOCK, "p", 0);
  token.content = state.getLines(startLine, end, state.blkIndent, false);
  token.map = [startLine, end];
  state.line = end;
}

/**
 * Wrap `md`'s quote and list rules in the guard: each counts a level while
 * it reads its blocks, and one that would start past MAX_BLOCK_NESTING
 * keeps the rest as typed instead. Asked silently, whether a line would
 * start one (to end a paragraph, say), each answers as before.
 */
function guardNesting(md: MarkdownIt): void {
  // Two of markdown-it's levels for each list (the list and its item),
  // and the guard stops before a block is read inside a deeper one.
  md.set({ maxNesting: 2 * MAX_BLOCK_NESTING + 1 });
  const ruler = md.block.ruler;
  for (const name of ["blockquote", "list"]) {
    const rule = ruler.__rules__.find((found) => found.name === name);
    if (!rule) throw new Error(`export: markdown-it has no ${name} rule to guard`);
    const { fn, alt } = rule;
    ruler.at(
      name,
      (state, startLine, endLine, silent) => {
        if (silent) return fn(state, startLine, endLine, true);
        const depth = depths.get(state) ?? 0;
        if (depth < MAX_BLOCK_NESTING) {
          depths.set(state, depth + 1);
          try {
            return fn(state, startLine, endLine, false);
          } finally {
            depths.set(state, depth);
          }
        }
        if (!fn(state, startLine, endLine, true)) return false;
        keepTyped(state, startLine, endLine);
        return true;
      },
      { alt: [...alt] },
    );
  }
}

/**
 * The lines, counted from 1 in a body that starts `offset` lines into its
 * document, where `tokens`, the body's, keep a block as typed.
 */
export const typedLines = (tokens: readonly Token[], offset: number): number[] =>
  tokens
    .filter((token) => token.type === TYPED_BLOCK)
    .map((token) => (token.map?.[0] ?? 0) + offset + 1);

/**
 * The id of a heading whose text is `text`, by the rule the top of this
 * file gives, which hasn't been written yet in this render, and is from
 * now on; null for a heading whose text leaves nothing to name it by.
 */
function headingId(text: string, ids: Map<string, number>): string | null {
  const slug = text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
  if (slug === "") return null;
  // Counted on from the last number this text was given, so a thousand
  // headings of the same text aren't each counted up from 1.
  let repeat = ids.get(slug) ?? 0;
  let id = slug;
  while (ids.has(id)) id = `${slug}-${++repeat}`;
  ids.set(slug, repeat);
  if (id !== slug) ids.set(id, 0);
  return id;
}

// Task lists, as @lezer/markdown's TaskList reads them: a paragraph
// straight inside a list item that starts with `[ ]`, `[x]` or `[X]` and a
// space or tab. Before the inline parse, as there: `[x]` is the task's
// marker even where the document defines `x` as a link's label.
//
// As live preview draws a task (src/editor/livePreview/blocks.ts):
// the box takes the space or tab after it, and the gap after the box is
// the stylesheet's; and a bullet list's task item has a class of its own
// (CLASSES.task), which shows no bullet before its box.
const TASK = /^\[([ xX])\][ \t]/;

function taskLists(state: StateCore) {
  const open: Token[] = [];
  for (const token of state.tokens) {
    if (token.nesting === 1) open.push(token);
    else if (token.nesting === -1) open.pop();
    else if (
      token.type === "inline" &&
      open.at(-1)?.type === "paragraph_open" &&
      open.at(-2)?.type === "list_item_open"
    ) {
      const marker = TASK.exec(token.content);
      if (!marker) continue;
      const box = new state.Token("task_box", "input", 0);
      box.meta = { checked: marker[1] !== " " };
      // The inline parse adds the rest after it: the text after the space,
      // with any more spaces before the words.
      token.children = [box];
      token.content = token.content.slice(marker[0].length);
      if (open.at(-3)?.type === "bullet_list_open")
        open.at(-2)?.attrJoin("class", CLASSES.task);
    }
  }
}

// A done task's text, from its first character after the box's spaces to
// the end of its paragraph, in an element of its own (CLASSES.done), which
// the stylesheet mutes and strikes through, as live preview draws it
// (src/editor/livePreview/blocks.ts). After the inline parse, which
// adds the text after the box (taskLists): a list nested in the item is
// outside it, as in live preview.
function doneTasks(state: StateCore) {
  for (const token of state.tokens) {
    const children = token.children;
    if (token.type !== "inline" || children?.[0]?.type !== "task_box") continue;
    if (!children[0].meta?.checked) continue;
    let at = 1;
    const first = children[1] as Token | undefined;
    const blank = first?.type === "text" ? (/^[ \t]*/.exec(first.content)?.[0] ?? "") : "";
    if (first && blank) {
      const space = new state.Token("text", "", 0);
      space.content = blank;
      first.content = first.content.slice(blank.length);
      children.splice(1, first.content ? 0 : 1, space);
      at = 2;
    }
    const open = new state.Token("task_done_open", "span", 1);
    open.attrSet("class", CLASSES.done);
    children.splice(at, 0, open);
    children.push(new state.Token("task_done_close", "span", -1));
  }
}

// GFM's bare autolinks, as the editor's parser reads them: `www.`,
// `http://` and `https://` URLs, email addresses, and `mailto:` and `xmpp:`
// ones, by the editor module's own rules (src/editor/autolinks.ts), which
// read a long line once. Not markdown-it's own linkify (linkify-it), which
// also links bare domains (`example.com`) and other schemes, and ends a
// URL by other rules.
const AUTOLINK = new RegExp(AUTOLINK_START, "g");
const WORD = /\w/;

/** A bare autolink in a piece of text: where it is, and where it goes. */
interface Autolink {
  from: number;
  to: number;
  href: string;
}

/**
 * How many `[` are open after `text` from `from` to `to`, with `open` of
 * them open before it.
 */
function openBrackets(text: string, open: number, from = 0, to = text.length): number {
  for (let i = from; i < to; i++)
    if (text[i] === "[") open += 1;
    else if (text[i] === "]" && open > 0) open -= 1;
  return open;
}

/**
 * The bare autolinks in `text`. `before` is the character before it, and
 * `open` how many `[` before it are still open: inside one, a URL ends at
 * the `]` that would close it, as @lezer/markdown ends it (hasOpenLink).
 * They are counted up to each URL that asks, from where the last one
 * stopped, so the text isn't read again from its start for each.
 */
function autolinksIn(text: string, before: string, open: number): Autolink[] {
  const found: Autolink[] = [];
  const ends = new AutolinkEnds(text);
  let brackets = open;
  let counted = 0;
  let from = 0;
  const isOpen = () => {
    brackets = openBrackets(text, brackets, counted, from);
    counted = from;
    return brackets > 0;
  };
  for (let at = 0; at < text.length; ) {
    AUTOLINK.lastIndex = at;
    const start = AUTOLINK.exec(text);
    if (!start) break;
    from = start.index;
    at = from + 1;
    // Not inside a word. `_` is emphasis's to @lezer/markdown, so nothing
    // starts at one, and it counts as part of a word before one.
    const previous = from > 0 ? text[from - 1] : before;
    if (WORD.test(previous) || text[from] === "_") continue;
    const to = ends.end(start, isOpen);
    if (to <= from) continue;
    const link = text.slice(from, to);
    const href = start[1] ? `http://${link}` : start[3] ? `mailto:${link}` : link;
    found.push({ from, to, href });
    at = to;
  }
  return found;
}

/**
 * The last character of a token's source, for what follows it; null for a
 * token with none, which leaves the one before it.
 */
function lastCharacter(token: Token): string | null {
  if (token.type === "softbreak" || token.type === "hardbreak") return "\n";
  return (token.content || token.markup).slice(-1) || null;
}

function bareAutolinks(state: StateCore) {
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    const out: Token[] = [];
    let inLink = 0;
    let before = " ";
    let brackets = 0;
    for (const token of block.children) {
      if (token.type === "link_open") inLink += 1;
      if (token.type === "link_close") inLink -= 1;
      const links =
        token.type === "text" && inLink === 0
          ? autolinksIn(token.content, before, brackets)
          : [];
      if (token.type === "text") brackets = openBrackets(token.content, brackets);
      before = lastCharacter(token) ?? before;
      if (!links.length) {
        out.push(token);
        continue;
      }
      const piece = (type: string, tag: string, nesting: -1 | 0 | 1, level: number) => {
        const made = new state.Token(type, tag, nesting);
        made.level = level;
        out.push(made);
        return made;
      };
      const text = (from: number, to: number, level: number) => {
        if (to > from)
          piece("text", "", 0, level).content = token.content.slice(from, to);
      };
      let at = 0;
      for (const link of links) {
        text(at, link.from, token.level);
        const opening = piece("link_open", "a", 1, token.level);
        opening.attrs = [["href", link.href]];
        opening.markup = "autolink";
        opening.info = "auto";
        text(link.from, link.to, token.level + 1);
        const closing = piece("link_close", "a", -1, token.level);
        closing.markup = "autolink";
        closing.info = "auto";
        at = link.to;
      }
      text(at, token.content.length, token.level);
    }
    block.children = out;
  }
}

/**
 * What a written link may be, as a browser reads its address: http(s) or
 * mailto. A relative address or a fragment is read against BASE, so it is
 * https too. Asking the browser's own parser, not a pattern, leaves no
 * address that the two read differently.
 */
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const BASE = "https://relative.invalid/";

/**
 * markdown-it, set up as the top of this file says. One instance serves
 * every render: a render keeps its state in the tokens and in its
 * RenderEnv.
 */
function createParser(): MarkdownIt {
  const md = createMarkdownIt({ html: true, linkify: false, typographer: false });
  const escape = md.utils.escapeHtml;
  /** markdown-it's own encoding of a URL, for a link's `href`. */
  const encode = md.normalizeLink.bind(md);
  md.validateLink = () => true;
  md.normalizeLink = (url) => url;
  md.normalizeLinkText = (url) => url;
  md.core.ruler.before("inline", "task_lists", taskLists);
  md.core.ruler.after("text_join", "bare_autolinks", bareAutolinks);
  md.core.ruler.after("bare_autolinks", "done_tasks", doneTasks);
  guardNesting(md);
  // Math, before any rule that would read its lines or its characters.
  md.block.ruler.before("table", MATH_BLOCK, mathBlock, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.inline.ruler.before("escape", MATH_SPAN, mathSpan);
  // An image's alternative text, and a cell's words: markdown-it's own
  // reading leaves out a token it doesn't know, and math is its source.
  const asText = md.renderer.renderInlineAsText.bind(md.renderer);
  md.renderer.renderInlineAsText = (tokens, options, env) =>
    asText(
      tokens.map((token) =>
        token.type === MATH_SPAN
          ? (Object.create(token, { type: { value: "text" } }) as Token)
          : token,
      ),
      options,
      env,
    );

  const attribute = (name: string, value: string | null) =>
    value === null ? "" : ` ${name}="${escape(value)}"`;
  const text = (token: Token, name: string) => {
    const value = token.attrGet(name);
    return value === null ? null : String(value);
  };
  /** `runs` as HTML, or `plain`, escaped, where there are none. */
  const highlighted = (runs: CodeRun[] | null, plain: string) =>
    runs
      ? runs
          .map((run) =>
            run.classes
              ? `<span class="${escape(run.classes)}">${escape(run.text)}</span>`
              : escape(run.text),
          )
          .join("")
      : escape(plain);
  const { rules } = md.renderer;
  rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    return `<pre class="${CLASSES.code}"><code>${highlighted(runsOf(token), codeText(token))}</code></pre>\n`;
  };
  rules.code_block = (tokens, idx) =>
    `<pre class="${CLASSES.code} ${CLASSES.indented}"><code>${escape(codeText(tokens[idx]))}</code></pre>\n`;
  // Math, as typed: its source, and nothing else.
  rules[MATH_SPAN] = (tokens, idx) =>
    `<span class="${CLASSES.math}">${escape(tokens[idx].content)}</span>`;
  rules[MATH_BLOCK] = (tokens, idx) =>
    `<pre class="${CLASSES.math}">${escape(tokens[idx].content)}</pre>\n`;
  // A block nested too deep, as typed (keepTyped).
  rules[TYPED_BLOCK] = (tokens, idx) =>
    `<p class="${CLASSES.typed}">${escape(tokens[idx].content)}</p>\n`;
  // A heading, with its id (headingId): its text is the inline token's
  // that follows it, as the page shows it.
  rules.heading_open = (tokens, idx, _options, env) => {
    let shown = "";
    for (const child of tokens[idx + 1].children ?? [])
      if (
        child.type === "text" ||
        child.type === "code_inline" ||
        child.type === MATH_SPAN ||
        (child.type === "html_inline" && !drawnTag(child))
      )
        shown += child.content;
    const id = headingId(shown, (env as RenderEnv).ids);
    return `<${tokens[idx].tag}${attribute("id", id)}>`;
  };
  // Raw HTML, as src/html/ reads it (readHtml): what it allows as HTML,
  // written by its string writer, and the rest as source. A token
  // readHtml() didn't read is source too.
  rules.html_block = (tokens, idx, _options, env) => {
    const token = tokens[idx];
    const { pieces, sources } = metaOf(token);
    if (!pieces)
      return `<pre class="${CLASSES.html}">${highlighted(runsOf(token), codeText(token))}</pre>\n`;
    const source = (text: string, i: number) => highlighted(sources?.[i] ?? null, text);
    return `${writePieces(pieces, env as RenderEnv, source)}\n`;
  };
  rules.html_inline = (tokens, idx, _options, env) => {
    const token = tokens[idx];
    const { tag } = metaOf(token);
    if (tag === undefined || tag.type === "text")
      return highlighted(runsOf(token), token.content);
    return writeString([tag], stringOptions(env as RenderEnv));
  };
  // What a quote's or a list item's HTML blocks left open ends with it.
  rules.blockquote_close = rules.list_item_close = (tokens, idx, options, env, renderer) =>
    writeString(metaOf(tokens[idx]).closing ?? [], stringOptions(env as RenderEnv)) +
    renderer.renderToken(tokens, idx, options);
  rules.link_open = (tokens, idx) => {
    const token = tokens[idx];
    let href = text(token, "href");
    if (href !== null) {
      try {
        href = encode(href);
        if (!LINK_PROTOCOLS.has(new URL(href, BASE).protocol)) href = null;
      } catch {
        // Not an address markdown-it can encode, or a browser can read.
        href = null;
      }
    }
    return `<a${attribute("href", href)}${attribute("title", text(token, "title"))}>`;
  };
  rules.image = (tokens, idx, options, env, renderer) => {
    const token = tokens[idx];
    const src = text(token, "src") ?? "";
    const alt = renderer.renderInlineAsText(token.children ?? [], options, env);
    let written = escape(src);
    if (imageSource(src)?.kind === "local") {
      const { images } = env as RenderEnv;
      written = imageMark(images.length);
      images.push(src);
    }
    return `<img src="${written}"${attribute("alt", alt)}${attribute("title", text(token, "title"))}>`;
  };
  // A cell's alignment, which markdown-it gives as a `style`, as a class:
  // the app's page allows no inline style (the print view shows the body
  // there).
  const cell = (tag: string) => (tokens: Token[], idx: number) => {
    const align = /text-align:(\w+)/.exec(text(tokens[idx], "style") ?? "")?.[1];
    const aligned =
      align === "center" ? CLASSES.center : align === "right" ? CLASSES.right : null;
    return `<${tag}${attribute("class", aligned)}>`;
  };
  rules.th_open = cell("th");
  rules.td_open = cell("td");
  // A table whose columns, each as wide as its longest word, are wider
  // than a page: see FIT. A character from Hangul Jamo on, where the wide
  // scripts are, counts as two. A tag drawn as HTML is no word.
  rules.table_open = (tokens, idx, options, env, renderer) => {
    const columns: number[] = [];
    let column = 0;
    for (let i = idx + 1; tokens[i].type !== "table_close"; i++) {
      const token = tokens[i];
      if (token.type === "tr_open") column = 0;
      else if (token.type === "th_close" || token.type === "td_close") column += 1;
      else if (token.type === "inline") {
        const shown = (token.children ?? []).filter((child) => !drawnTag(child));
        const words = renderer.renderInlineAsText(shown, options, env).split(/\s+/);
        // A loop, not Math.max(...words): a call takes only so many
        // arguments, and a cell of 150,000 words is more.
        let widest = columns[column] ?? 0;
        for (const word of words)
          widest = Math.max(widest, word.length + (word.match(/[\u1100-\uffff]/g)?.length ?? 0));
        columns[column] = widest;
      }
    }
    const needed = columns.reduce((sum, widest) => sum + widest + FIT.column, 0);
    return `<table${attribute("class", needed > FIT.width ? CLASSES.wide : null)}>\n`;
  };
  rules.ordered_list_open = (tokens, idx) => {
    const token = tokens[idx];
    // Its items: the tokens one level in, up to its own closing token.
    let items = 0;
    for (let i = idx + 1; tokens[i].level > token.level; i++)
      if (tokens[i].type === "list_item_open" && tokens[i].level === token.level + 1)
        items += 1;
    const start = text(token, "start");
    const last = Number(start ?? 1) + Math.max(items, 1) - 1;
    const digits = Math.min(String(last).length, MAX_DIGITS);
    const classes = [
      token.markup === ")" ? CLASSES.paren : null,
      digits > 1 ? CLASSES.digits(digits) : null,
    ].filter((name) => name !== null);
    return `<ol${attribute("class", classes.join(" ") || null)}${attribute("start", start)}>\n`;
  };
  rules.task_box = (tokens, idx) =>
    `<input type="checkbox" tabindex="-1" aria-disabled="true"${
      tokens[idx].meta?.checked ? " checked" : ""
    }>`;
  return md;
}

let parser: MarkdownIt | null = null;

/** The one parser, made the first time a document is exported. */
export const markdownParser = () => (parser ??= createParser());
