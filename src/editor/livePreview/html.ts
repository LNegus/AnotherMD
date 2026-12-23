// Live preview's HTML: the safe subset of a document's raw
// HTML, drawn. The mechanism, and the rule for which lines are being
// edited, are in index.ts. Node names are @lezer/markdown's: HTMLTag,
// Comment and ProcessingInstruction in a run of inline content, and
// HTMLBlock for a block.
//
// What is HTML, and what of it is allowed, isn't decided here. Every tag
// and block is read by src/html/ (readInline() and readBlock()),
// and every element a document's HTML becomes is made by its DOM writer
// (writeDom() and createElement()), from its one allowlist. Anything that
// reading leaves as text shows as its source, as it did before this file:
// a tag outside the list, one that pairs with nothing, a comment, a
// `<script>` with all that is in it. No text of a document's is ever given
// to a browser to parse as HTML, here or anywhere in src/editor/
// (e2e/livePreviewHtmlSafety.spec.ts).
//
// Inline HTML: tags in a paragraph, a heading, a list item, a quote or a
// table cell.
// - A pair of tags the reading pairs: off the lines being edited, both
//   tags are hidden, each by its own line. What is between them is drawn
//   as the element, on the edited line too, so moving the cursor only
//   shows and hides tags, as with emphasis. It is still Markdown, drawn as
//   the rest of live preview draws it: `<u>**a**</u>` is bold and
//   underlined. The element is a mark around the text (Decoration.mark),
//   since the text stays the editor's own: CodeMirror makes the mark's
//   element, with the name and attributes of one the DOM writer made from
//   the reading (elementMark()), so the allowlist is still what decides.
//   Only an element that belongs inside a line of text is drawn as itself
//   there (PHRASING: `kbd`, `u`, `sub`, `mark`, `code` and the like). One
//   that makes a block of its own (`div`, `p`, `ul`, a heading), where
//   GitHub ends the paragraph around it, has its tags hidden and its
//   content left in the line. In a drawn table's cell, which is drawn by
//   tables.ts and not edited in place, every element is drawn as itself,
//   so a cell's `<ul><li>` is a list.
// - `<a href>`: its text is drawn as a Markdown link's is, a span with the
//   link's look and never an `<a>`, and carries its address for a
//   Ctrl+click (links.ts). One with no address the app allows
//   (src/html/urls.ts) has its tags hidden and is no link.
// - `<br>`: a line break in place of the tag, off the edited line; `<wbr>`
//   and `<hr>` are drawn the same way, as themselves.
// - `<img>`: drawn as a Markdown image is (images.ts): through the app's
//   image hook, broken when refused, in place of its tag off the edited
//   line and after it on it, with its `alt`, `title`, `width` and
//   `height`. A tag that runs over more than one line shows as typed, as
//   an image's Markdown does.
// - Where CommonMark may read the text differently from the syntax tree
//   (Builder.literal), nothing is drawn, as for the rest of inline.ts.
// Which tags pair is a matter of all the tags in the paragraph, in order.
// They are read for one paragraph at a time, the first time a tag of it is
// met in a drawn range, and only those up to REACH characters outside the
// drawn range: a pair with one tag further away than that from the lines
// drawn shows as typed.
//
// HTML blocks. A block the reading draws something for is drawn as that
// HTML, in place of its lines, while no selection range touches any of
// them; as soon as one does, the whole block is its source, highlighted as
// before. That is a table's rule (tables.ts), and the same state field
// keeps both: HTML blocks are found with the tables, among the blocks the
// parser parsed afresh (tables.ts, "Speed"), and the arrow keys go into
// one as into a table. Each block is read on its own, with no element open
// before it: Markdown between two HTML blocks is Markdown, drawn as such,
// and not inside the first block's element (the export draws it inside).
// - A click on a drawn block puts the caret in its source: at the text
//   clicked, if that text is in the source as it is drawn, and otherwise
//   at the block's start. It never follows a link (there is none: a link
//   is a span) or opens or closes a `details`.
// - A `details` is always drawn open, with its summary and marker, so
//   nothing in the document is hidden from editing.
// - A block that draws nothing to see is never a widget, which nobody
//   could click into. One of end tags only, as the `</details>` that ends
//   what a `<details>` block above it began, is hidden off the lines being
//   edited, each of its lines drawn as a code fence's is, half a line tall
//   (code.ts). One with nothing allowed in it, or with elements but no
//   text, image or rule to see, stays its source. So does one longer than
//   MAX_BLOCK characters.
// - In a quote or a list item, a block is drawn in its first line, after
//   what live preview draws before it there, as a table is.
//
// Drawing never edits the document: every tag is hidden or replaced by a
// decoration, and getMarkdown() returns the text as it was.
//
// Reuse check, for behaviour only (2026-11-24; licences as published on
// npm). Nothing here is taken as code: what makes the HTML safe is
// src/html/, and its own reuse check is there (index.ts).
// - Typora (closed; support.typora.io/HTML and /Resize-Image): the model.
//   An inline tag (`<kbd>`, `<sup>`, `<ruby>`, `<u>`) is drawn as soon as
//   it is closed, with the Markdown inside it drawn; a block-level tag
//   starts an HTML block, drawn in place of its source, which shows when
//   the cursor moves into it or it is clicked; no Markdown is read inside
//   one, and a blank line ends it; `<script>` and `<style>` are shown as
//   source; an `<img>` takes its `width` and `height`. Not followed: its
//   iframes, video and audio, and `style` attributes, which the allowlist
//   doesn't have, and Ctrl+click as a second way into a block, which here
//   opens a link.
// - Obsidian (closed; obsidian.md/help/html): it sanitises a note's HTML,
//   reads no Markdown inside an element, and ends a block at a blank
//   line. Its help says nothing of when live preview shows the source.
// - @atomic-editor/editor 0.6.2 (MIT) and codemirror-live-markdown
//   0.5.1-alpha.1 (MIT): neither draws a document's raw HTML at all; no
//   HTMLBlock or HTMLTag handling, and no sanitiser, is in either
//   package. Both walk the whole tree on an update (index.ts).
// - @codemirror/* and @lezer/*: @lezer/markdown gives the nodes, and
//   lang-markdown highlights their text as HTML; nothing draws them.
//   Decoration.mark's `tagName` is what puts an element around text that
//   stays editable.
// - MarkText's Muya (e4ed4cf4, MIT): gives a block to DOMPurify and sets
//   the result as HTML (src/html/index.ts says why that isn't used).
import { findClusterBreak, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";

import {
  type Attribute,
  type BlockReading,
  createElement,
  type DomHooks,
  type HtmlElement,
  htmlLook,
  type ImageSrc,
  imageSrc,
  linkHref,
  readBlock,
  readInline,
  setAttributes,
  writeDom,
} from "../../html/index.ts";
import { HEADING_2_WEIGHT, TEXT, type ThemeSpec } from "../theme.ts";
import { LINE_PADDING, QUOTE_INDENT, QUOTE_TEXT, RULE, RULE_COLOUR } from "./blocks.ts";
import { codeTheme, FENCE_HEIGHT, FENCE_LINE, PLAIN_PREFIX } from "./code.ts";
import { htmlImage } from "./images.ts";
import type { Builder, Handlers, SyntaxNode } from "./index.ts";
import { inlineTheme } from "./inline.ts";
import { INLINE } from "./linkTails.ts";
import { linkSyntax, linkText, markLink } from "./links.ts";
import { type DrawnBlock, tablesTheme } from "./tables.ts";

/** A drawn HTML block. */
const HTML = "cm-lp-html";
/** One in a container, drawn in its first line. */
const IN_LINE = `${HTML}-in-line`;
/** A `<br>`, `<hr>` or `<wbr>` drawn in a line. */
const VOID = `${HTML}-void`;

/** Live preview hides nothing from editing: every `details` is open. */
const OPEN = { openDetails: true } as const;

/**
 * How far outside the drawn range a paragraph's tags are read, in
 * characters: as far as linkTails.ts reads for a link's tail.
 */
const REACH = 4096;

/**
 * The longest HTML block that is drawn, in characters. A longer one, such
 * as a `<pre>` that never ends and so runs to the end of the document,
 * stays its source: it would be read again, whole, each time the parser
 * parses it, which is each key typed in it.
 */
const MAX_BLOCK = 200_000;

/** A line's height in px, for a block CodeMirror hasn't measured yet. */
const LINE_PX = 18;

const BLANK = /^[ \t\n\f\r]*$/;

/**
 * The elements drawn as themselves in a line of text: HTML's phrasing
 * content, of the allowlist's (src/html/allowlist.ts). `a`, `img`, `br`
 * and `wbr` are too, and are drawn in ways of their own (see the top).
 */
const PHRASING: ReadonlySet<string> = new Set([
  "b", "i", "strong", "em", "u", "s", "strike", "del", "ins", "sub", "sup",
  "code", "kbd", "mark", "tt", "small", "q", "samp", "var", "abbr", "cite",
  "dfn", "time", "span", "bdo", "ruby", "rt", "rp",
]);

/** What draws something even when it holds no text. */
const SEEN_EMPTY: ReadonlySet<string> = new Set(["img", "hr", "details"]);

const attribute = (attributes: readonly Attribute[], name: string): string | null =>
  attributes.find(([attribute]) => attribute === name)?.[1] ?? null;

/** The widget that draws the `<img>` with this source and attributes. */
const imageWidget = (image: ImageSrc, attributes: readonly Attribute[]) =>
  htmlImage({
    src: image.src,
    loads: image.source !== null,
    alt: attribute(attributes, "alt") ?? "",
    title: attribute(attributes, "title"),
    width: attribute(attributes, "width"),
    height: attribute(attributes, "height"),
  });

/**
 * The DOM writer's hooks (src/html/dom.ts) for a drawn block in `view`: an
 * image goes through the app's image hook (images.ts), and a link is a
 * span that a Ctrl+click opens (links.ts). So nothing a document's HTML
 * draws loads or navigates by itself.
 */
const hooks = (view: EditorView): DomHooks => ({
  image: (image, attributes) => imageWidget(image, attributes).toDOM(view),
  link(href, attributes, document) {
    const link = document.createElement("span");
    link.className = "cm-lp-link";
    setAttributes(link, "a", attributes);
    markLink(link, href);
    return link;
  },
});

/** For what has no image and no link in it: a `<br>`. */
const NO_HOOKS: DomHooks = {
  image: () => null,
  link: (_href, _attributes, document) => document.createElement("span"),
};

/**
 * `element` as the DOM writer makes it, with no content: null for a name
 * the allowlist doesn't have, and for `a` and `img`, which only the hooks
 * make. With live preview's own class for inline code, and a `summary`
 * that Tab doesn't stop at, as it doesn't at a task's checkbox
 * (blocks.ts): the editor is one stop.
 */
function made(element: HtmlElement): HTMLElement | null {
  const made = createElement(document, element, OPEN);
  if (made?.localName === "code") made.className = "cm-lp-code";
  if (made?.localName === "summary") made.tabIndex = -1;
  return made;
}

/** The marks made so far, by element and attributes: see elementMark(). */
const MARKS = new Map<string, Decoration | null>();
/** How many are kept; one more starts the list again. */
const MAX_MARKS = 512;

/**
 * The mark for the content of `element`, an inline pair's: an element with
 * the name and attributes of the one the DOM writer makes for it, if it
 * belongs in a line, and a plain span if not. For a drawn table's cell
 * (tables.ts, fillCell), the mark's spec has `cellElement`, which gives the
 * DOM writer's own element, whatever its name. Null for an element the
 * writer doesn't make. One mark for all the pairs alike, so CodeMirror
 * keeps their elements over an edit.
 */
function elementMark(element: HtmlElement): Decoration | null {
  const key = JSON.stringify([element.name, element.attributes]);
  let mark = MARKS.get(key);
  if (mark === undefined) {
    if (MARKS.size >= MAX_MARKS) MARKS.clear();
    const model = made(element);
    if (!model) mark = null;
    else {
      const inLine = PHRASING.has(model.localName);
      const attributes: Record<string, string> = {};
      if (inLine)
        for (const { name, value } of Array.from(model.attributes))
          if (name !== "class") attributes[name] = value;
      mark = Decoration.mark({
        tagName: inLine ? model.localName : "span",
        class: inLine && model.className ? model.className : undefined,
        attributes,
        cellElement: () => made(element),
      });
    }
    MARKS.set(key, mark);
  }
  return mark;
}

/** A `<br>`, `<hr>` or `<wbr>` in a line, off the lines being edited. */
class VoidWidget extends WidgetType {
  readonly element: HtmlElement;
  private readonly key: string;
  constructor(element: HtmlElement) {
    super();
    this.element = element;
    this.key = JSON.stringify([element.name, element.attributes]);
  }
  eq(other: VoidWidget) {
    return other.key === this.key;
  }
  toDOM() {
    const wrap = document.createElement("span");
    wrap.className = VOID;
    wrap.append(writeDom([{ type: "void", element: this.element }], document, NO_HOOKS, OPEN));
    return wrap;
  }
  // A click on it is a click on the text: CodeMirror puts the caret there.
  ignoreEvent() {
    return false;
  }
}

/** The nodes that are a run of inline content's raw HTML (read.ts). */
const TAGS = new Set(["HTMLTag", "Comment", "ProcessingInstruction"]);

/**
 * For each builder, the paragraph whose tags were last drawn, by its start,
 * and the drawn range they were drawn for, by its start. A paragraph's tags
 * are met one after the other, so the last is enough to draw each once.
 */
const DRAWN_RUNS = new WeakMap<Builder, { from: number; container: number }>();

/** An HTMLTag in a drawn range: its paragraph's tags, the first time. */
function inlineTag(node: SyntaxNode, b: Builder) {
  let container: SyntaxNode | null = node.parent;
  while (container && !INLINE.has(container.name)) container = container.parent;
  if (!container) return;
  const last = DRAWN_RUNS.get(b);
  if (last?.from === b.from && last.container === container.from) return;
  DRAWN_RUNS.set(b, { from: b.from, container: container.from });
  drawRun(container, b);
}

/**
 * Draw the raw HTML of `container`, a paragraph, heading or table cell, in
 * the drawn range: see "Inline HTML" at the top.
 */
function drawRun(container: SyntaxNode, b: Builder) {
  const from = Math.max(container.from, b.from - REACH);
  const to = Math.min(container.to, b.to + REACH);
  // Its tags in [from, to], in order, at any depth: in emphasis or a
  // link's text too. A cursor's next() doesn't go into the HTML parser's
  // own tree for a tag, which is mounted as an overlay (code.ts).
  const tags: { from: number; to: number }[] = [];
  const cursor = container.cursor();
  for (let more = cursor.childAfter(from); more && cursor.from < to; ) {
    if (TAGS.has(cursor.name)) {
      if (cursor.from >= from && cursor.to <= to)
        tags.push({ from: cursor.from, to: cursor.to });
      more = cursor.next(false);
    } else more = cursor.next();
  }
  if (!tags.length) return;
  const read = readInline(tags.map((tag) => b.doc.sliceString(tag.from, tag.to)));
  const literal = (index: number) => b.literal(tags[index].from, tags[index].to);
  read.forEach((tag, index) => {
    const at = tags[index];
    if (tag.type === "text" || literal(index)) return;
    if (tag.type === "void") {
      const { element } = tag;
      // An image's source is judged again from the source itself, as the
      // DOM writer judges it (src/html/dom.ts).
      if (element.name === "img")
        b.preview(
          imageWidget(imageSrc(element.image?.src ?? ""), element.attributes),
          at.from,
          at.to,
        );
      else
        b.replace(Decoration.replace({ widget: new VoidWidget(element) }), at.from, at.to);
      return;
    }
    // Half of a pair, which is drawn only whole.
    if (literal(tag.pair)) return;
    b.hide(at.from, at.to);
    if (tag.type !== "open") return;
    const close = tags[tag.pair];
    const { element } = tag;
    if (element.name === "a") {
      // Checked where it was read, and again here, where it is drawn.
      const href = element.href === undefined ? null : linkHref(element.href);
      if (href === null) return;
      b.mark(linkSyntax(href), at.from, close.to);
      b.mark(linkText(href), at.to, close.from);
      return;
    }
    const mark = elementMark(element);
    if (mark) b.mark(mark, at.to, close.from);
  });
}

/** An HTML block's text as CommonMark cuts it out, and where it is. */
interface Source {
  /**
   * Its lines, joined with `\n`, without what its containers put before
   * each: a quote's `>` and the space after it, and a list item's
   * indentation.
   */
  text: string;
  /** Where each of those lines starts, from `from` (sourceOf()). */
  offsets: number[];
}

/**
 * The text of `block`, an HTMLBlock node of a tree of `doc`, with its
 * lines' starts counted from `from`. On its first line it starts at the
 * node's start. On each later line it starts after the quote marks, which
 * are the node's only children, with the one space after each, and after
 * spaces and tabs, up to as many characters as come before it on its
 * first line: its containers' markers and indentation.
 */
function sourceOf(doc: Text, block: SyntaxNode, from: number): Source {
  const lines: string[] = [];
  const offsets: number[] = [];
  const first = doc.lineAt(block.from);
  const indent = block.from - first.from;
  let mark = block.firstChild;
  for (let line = first; ; line = doc.line(line.number + 1)) {
    const end = Math.min(line.to, block.to);
    let at = Math.max(line.from, block.from);
    if (line.number > first.number) {
      const { text } = line;
      while (at < end) {
        while (mark && mark.to <= at) mark = mark.nextSibling;
        const code = text.charCodeAt(at - line.from);
        if (mark?.name === "QuoteMark" && mark.from === at) {
          at = mark.to;
          if (at < end && text.charCodeAt(at - line.from) === 32) at += 1;
        } else if (at - line.from < indent && (code === 32 || code === 9)) at += 1;
        else break;
      }
    }
    lines.push(doc.sliceString(at, end));
    offsets.push(at - from);
    if (line.to >= block.to || line.number >= doc.lines) break;
  }
  return { text: lines.join("\n"), offsets };
}

/**
 * What live preview makes of an HTML block: "drawn" as a widget, in place
 * of its lines; "ends", only end tags, hidden where it isn't being edited;
 * or "source", left as it is.
 */
type Kind = "drawn" | "ends" | "source";

/** See "HTML blocks" at the top: a block with nothing to see isn't drawn. */
function kindOf(reading: BlockReading): Kind {
  if (reading.onlyEndTags) return "ends";
  let element = false;
  let seen = false;
  for (const piece of reading.pieces) {
    if (piece.type === "text") seen ||= !BLANK.test(piece.text);
    else if (piece.type !== "close") {
      element = true;
      seen ||= SEEN_EMPTY.has(piece.element.name);
    }
  }
  return element && seen ? "drawn" : "source";
}

/**
 * Each block's kind, by its node's tree, which the parser keeps for as
 * long as it reuses the block (tables.ts, "Speed"): so a block is read to
 * find its kind once for each time it is parsed, by the field that finds
 * it or by the handler below, whichever comes to it first.
 */
const KINDS = new WeakMap<object, Kind>();

function blockKind(doc: Text, block: SyntaxNode, source?: Source): Kind {
  if (block.to - block.from > MAX_BLOCK) return "source";
  const key = block.tree;
  const known = key ? KINDS.get(key) : undefined;
  if (known) return known;
  const kind = kindOf(readBlock((source ?? sourceOf(doc, block, block.from)).text));
  if (key) KINDS.set(key, kind);
  return kind;
}

/** Each drawn block's element's widget: for clicks. */
const WIDGETS = new WeakMap<Element, HtmlWidget>();

/** A drawn HTML block, in place of its lines. */
class HtmlWidget extends WidgetType {
  /** The block's text (Source.text). */
  readonly text: string;
  /** Where each of its lines starts, from the start of what it replaces. */
  readonly offsets: readonly number[];
  /** A block of its own (at the top level), or in its first line. */
  readonly block: boolean;
  constructor(text: string, offsets: readonly number[], block: boolean) {
    super();
    this.text = text;
    this.offsets = offsets;
    this.block = block;
  }
  eq(other: HtmlWidget) {
    return (
      other.text === this.text &&
      other.block === this.block &&
      other.offsets.length === this.offsets.length &&
      other.offsets.every((offset, i) => offset === this.offsets[i])
    );
  }
  get estimatedHeight() {
    return this.block ? this.offsets.length * LINE_PX : -1;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = this.block ? HTML : `${HTML} ${IN_LINE}`;
    // Read here, when CodeMirror draws it, so only the blocks in the drawn
    // lines are kept as pieces and nodes.
    wrap.append(writeDom(readBlock(this.text).pieces, document, hooks(view), OPEN));
    for (const summary of wrap.querySelectorAll("summary")) summary.tabIndex = -1;
    WIDGETS.set(wrap, this);
    return wrap;
  }
  // Clicks reach the editor's handlers (clickBlock, below).
  ignoreEvent() {
    return false;
  }
  /** Where `at`, in its text, is in the document, from the widget's start. */
  inDocument(at: number): number {
    let line = 0;
    let lineFrom = 0;
    for (let next = this.text.indexOf("\n"); next >= 0 && next < at; ) {
      line += 1;
      lineFrom = next + 1;
      next = this.text.indexOf("\n", lineFrom);
    }
    return (this.offsets[line] ?? 0) + at - lineFrom;
  }
}

/** HTML blocks, for the field that keeps the tables (tables.ts). */
export const htmlBlocks: DrawnBlock = {
  name: "HTMLBlock",
  mark: "<",
  decoration(doc, block, top) {
    if (block.to - block.from > MAX_BLOCK) return null;
    const from = top ? doc.lineAt(block.from).from : block.from;
    const source = sourceOf(doc, block, from);
    if (blockKind(doc, block, source) !== "drawn") return null;
    const widget = new HtmlWidget(source.text, source.offsets, top);
    return Decoration.replace({ widget, block: top }).range(from, doc.lineAt(block.to).to);
  },
};

export const html: Handlers = {
  HTMLTag: inlineTag,
  /**
   * A block of end tags only, while none of its lines is being edited:
   * each line's tags hidden, and the line drawn as a reduced code fence's
   * is (code.ts) where only indentation and a quote's `>`s come before
   * them. A block that is drawn is the field's (htmlBlocks).
   */
  HTMLBlock(node, b) {
    if (blockKind(b.doc, node) !== "ends" || b.editing(node.from, node.to)) return;
    const { text, offsets } = sourceOf(b.doc, node, node.from);
    text.split("\n").forEach((tags, i) => {
      const from = node.from + offsets[i];
      if (from > b.to || from + tags.length < b.from) return;
      const line = b.doc.lineAt(from);
      b.hide(from, from + tags.length);
      if (PLAIN_PREFIX.test(b.doc.sliceString(line.from, from))) b.line(FENCE_LINE, line.from);
    });
  },
};

/** How many of a drawn block's text nodes a click looks through. */
const MAX_NODES = 5000;

/**
 * The text node at (x, y) in `within`, and where in it: the character
 * whose box holds the point, or the one after it if the point is in that
 * box's right half. Null if no text is drawn there.
 */
function textAt(within: Element, x: number, y: number): { node: globalThis.Text; offset: number } | null {
  const range = document.createRange();
  /** A box of [from, to) of `node` that holds the point, if one does. */
  const box = (node: globalThis.Text, from: number, to: number) => {
    range.setStart(node, from);
    range.setEnd(node, to);
    for (const rect of range.getClientRects())
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return rect;
    return null;
  };
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  let visited = 0;
  for (let next = walker.nextNode(); next && visited < MAX_NODES; next = walker.nextNode()) {
    visited += 1;
    const node = next as globalThis.Text;
    if (!box(node, 0, node.length)) continue;
    // Halved until one character is left: a box per row of text each time.
    let from = 0;
    let to = node.length;
    while (to - from > 1) {
      const middle = (from + to) >> 1;
      if (box(node, from, middle)) to = middle;
      else from = middle;
    }
    const rect = box(node, from, to);
    return { node, offset: rect && x > (rect.left + rect.right) / 2 ? to : from };
  }
  return null;
}

/**
 * Where in `widget`'s text the text node `target` of its element `wrap`
 * is; -1 if it isn't found. A text node's text is the source's between
 * two tags, unless a character reference was decoded in it, so each one
 * with something to see is looked for after the one before it, within the
 * text that can come between two: a tag's length, taken as REACH at most.
 * One that isn't found is passed over.
 */
function inSource(wrap: Element, widget: HtmlWidget, target: globalThis.Text): number {
  const { text } = widget;
  const walker = document.createTreeWalker(wrap, NodeFilter.SHOW_TEXT);
  let at = 0;
  let visited = 0;
  for (let next = walker.nextNode(); next && visited < MAX_NODES; next = walker.nextNode()) {
    visited += 1;
    const node = next as globalThis.Text;
    if (node !== target && BLANK.test(node.data)) continue;
    const near = text.slice(at, at + node.length + REACH).indexOf(node.data);
    if (node === target) return near < 0 ? -1 : at + near;
    if (near >= 0) at += near + node.length;
  }
  return -1;
}

/** The start of the character `at` is in, if it is inside one (tables.ts). */
function characterStart(doc: Text, at: number): number {
  const line = doc.lineAt(at);
  const before = findClusterBreak(line.text, at - line.from, false);
  const after = findClusterBreak(line.text, before, true);
  return after > at - line.from ? line.from + before : at;
}

/**
 * A plain click on a drawn block: the caret into its source, at the text
 * clicked if that is found there, and at the block's start if not (see
 * the top). The block is then its source. A click with a modifier is left
 * alone: with Ctrl, on a link, it opens the link (links.ts).
 */
function clickBlock(event: MouseEvent, view: EditorView): boolean {
  const { target } = event;
  if (
    event.button !== 0 ||
    event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(target instanceof Element)
  )
    return false;
  const wrap = target.closest(`.${HTML}`);
  if (!wrap || !view.contentDOM.contains(wrap)) return false;
  const widget = WIDGETS.get(wrap);
  const { doc } = view.state;
  const start = view.posAtDOM(wrap);
  let at = start;
  if (widget) {
    // The block's start is its text's, on its first line.
    at = start + widget.inDocument(0);
    const hit = textAt(target, event.clientX, event.clientY);
    const found = hit ? inSource(wrap, widget, hit.node) : -1;
    if (hit && found >= 0) at = start + widget.inDocument(found + hit.offset);
  }
  at = characterStart(doc, Math.max(0, Math.min(at, doc.length)));
  view.dispatch({ selection: { anchor: at }, userEvent: "select.pointer" });
  view.focus();
  event.preventDefault();
  return true;
}

/** The element `target` is or is in, if it is in `view`'s content. */
const inContent = (view: EditorView, target: EventTarget | null, selector: string) => {
  const found = target instanceof Element ? target.closest(selector) : null;
  return found && view.contentDOM.contains(found) ? found : null;
};

/**
 * A click on a drawn `summary`, in a block or in a table's cell, from the
 * mouse or from the keyboard: it doesn't close its `details`, which would
 * hide part of the document from editing.
 */
function clickSummary(event: MouseEvent, view: EditorView): boolean {
  if (!inContent(view, event.target, "summary")) return false;
  event.preventDefault();
  return true;
}

/**
 * Should a `details` close all the same, it is opened again. Its `toggle`
 * event doesn't bubble, so it is listened for as it comes down.
 */
const keepOpen = ViewPlugin.define((view) => {
  const open = (event: Event) => {
    const { target } = event;
    if (target instanceof HTMLDetailsElement && !target.open) target.open = true;
  };
  view.contentDOM.addEventListener("toggle", open, true);
  return {
    destroy() {
      view.contentDOM.removeEventListener("toggle", open, true);
    },
  };
});

/** The clicks on drawn HTML, for index.ts's livePreview(). */
export const htmlEvents: Extension = [
  EditorView.domEventHandlers({ mousedown: clickBlock, click: clickSummary }),
  keepOpen,
];

/** `selectors`, a list with commas, each inside `scope`. */
const within = (scope: string, selectors: string) =>
  selectors
    .split(",")
    .map((selector) => `${scope} ${selector.trim()}`)
    .join(", ");

/** Inside a drawn HTML block. */
const block = (selectors: string) => within(`.${HTML}`, selectors);
/** Inside a drawn HTML block, or a drawn table's cell (tables.ts). */
const drawn = (selectors: string) => `${block(selectors)}, ${within(".cm-lp-table", selectors)}`;

const HEADINGS = "h1, h2, h3, h4, h5, h6";

/**
 * Base theme rules for a document's HTML. Three parts:
 * - The look for the elements with no Markdown twin (src/html/look.ts,
 *   htmlLook), as it is, for every such element live preview draws: in a
 *   line, in a table's cell and in a block.
 * - For the elements that have a Markdown twin, in a drawn block or a
 *   cell, where the text isn't a line of the editor's: live preview's own
 *   look for that twin, taken from its theme objects (inline.ts, blocks.ts,
 *   code.ts, tables.ts), and what the highlight style gives a heading's
 *   text (../theme.ts: bold, and in a dark theme its colour). In a line
 *   they need none: the text there has the line's.
 * - The block itself: its text wraps and collapses its white space as
 *   HTML's does, not as a line of source, and its blocks have no space
 *   above or below them, as live preview's lines have none.
 */
/** A Markdown table's cell's look, but for its alignment: a cell's `align` decides. */
const CELL = Object.fromEntries(
  Object.entries(tablesTheme[".cm-lp-table th, .cm-lp-table td"]).filter(
    ([property]) => property !== "textAlign",
  ),
);

export const htmlTheme: ThemeSpec = {
  ...Object.fromEntries(
    htmlLook.map(({ selector, declarations }) => [
      within(".cm-content", selector),
      declarations,
    ]),
  ),
  // Padding, not margins: CodeMirror measures a block widget's own box. On
  // the left, a line's padding, so its text lines up with the lines'. At
  // least a line tall, whatever it holds.
  [`.${HTML}`]: {
    padding: `0 ${LINE_PADDING}px`,
    whiteSpace: "normal",
    overflowX: "auto",
    minHeight: `${TEXT.lineHeight}em`,
  },
  // In a line, which has its own padding: as a table in a line.
  [`.${HTML}.${IN_LINE}`]: {
    display: "inline-block",
    verticalAlign: "top",
    maxWidth: "100%",
    boxSizing: "border-box",
    padding: "0",
  },
  [drawn(`${HEADINGS}, p, blockquote, figure, ul, ol, dl`)]: {
    marginTop: "0",
    marginBottom: "0",
  },
  [drawn(HEADINGS)]: { fontWeight: "bold" },
  // Each level's size, and a Heading 2's weight (../theme.ts).
  ...Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((level) => [
      drawn(`h${level}`),
      level === 2
        ? { ...inlineTheme[".cm-lp-h2"], fontWeight: HEADING_2_WEIGHT }
        : inlineTheme[`.cm-lp-h${level}`],
    ]),
  ),
  [`&dark ${block(HEADINGS)}, ${within("&dark .cm-lp-table", HEADINGS)}`]: {
    color: "var(--md-syntax-heading)",
  },
  // A quote: its rule, its text as far in as a quote's line, and as a
  // quote's line's text is.
  [drawn("blockquote")]: {
    marginLeft: "0",
    marginRight: "0",
    paddingLeft: `${QUOTE_INDENT - RULE}px`,
    borderLeft: `${RULE}px solid ${RULE_COLOUR}`,
    ...QUOTE_TEXT,
  },
  // A code block: its lines' look, with the strip a fence's line leaves
  // above and below. Its background reaches as far past its text as a
  // code block's line's does, into the block's padding, so the text stays
  // in line with the text around it. Its lines wrap, as the editor's do.
  [drawn("pre")]: {
    ...codeTheme[".cm-lp-codeblock"],
    borderRadius: codeTheme[".cm-lp-codeblock-first"].borderTopLeftRadius,
    margin: `0 -${LINE_PADDING}px`,
    padding: `${FENCE_HEIGHT} ${LINE_PADDING}px`,
    whiteSpace: "pre-wrap",
  },
  [drawn("pre code")]: { backgroundColor: "transparent" },
  // A list: a bullet and a space, or a number, a full stop and a space,
  // as wide as they are typed, in the markers' colour.
  [drawn("ul")]: { paddingLeft: "2ch" },
  [drawn("ol")]: { paddingLeft: "4ch" },
  [drawn("li::marker")]: { color: "var(--anothermd-list-marker)" },
  // A table: a Markdown table's (tables.ts), but for a cell's own `align`.
  [block("table")]: tablesTheme[".cm-lp-table table"],
  [block("th, td")]: CELL,
  [block("th")]: tablesTheme[".cm-lp-table th"],
  [block("th:not([align])")]: { textAlign: "left" },
};
