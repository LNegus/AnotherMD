// Live preview's images. The mechanism, and the rule for
// which lines are being edited, are in index.ts. Node names are
// @lezer/markdown's.
//
// What is drawn:
// - An inline image, `![alt](src "title")`, and a reference image,
//   `![alt][ref]`, `![alt][]` or `![alt]`, is drawn as the image it names.
//   A reference image is one only if the document defines its label, as a
//   reference link is (references.ts); otherwise it shows as typed, as
//   CommonMark has it. Which brackets go together is inline.ts's links().
// - Off the lines being edited, the image is drawn in place of its markdown,
//   which is hidden. On a line being edited, the markdown shows as text and
//   the image stays drawn, straight after it: so moving the caret onto the
//   line shows the syntax and moves nothing else, as for the rest of live
//   preview, and an edit to the source shows its result as it is typed. With
//   lines wrapping, an image wider than what is left of the line goes onto
//   a row of its own below the markdown.
// - Its source goes to the app's ImageURL hook (index.ts in src/editor),
//   which says where to load it from. The source given is the destination
//   as markdown means it (destination(), below). The hook decides what may
//   load: in the app, local paths through Rust and the asset protocol, and
//   https: URLs, and nothing else (src/images.ts).
// - Large images are scaled down to the line's width, keeping their shape;
//   small ones keep their size.
// - An image that can't load, because the hook refuses it, or because it
//   fails to load (a missing file, a file that isn't an image, a server
//   that refuses), is drawn as its alt text in a dashed box: the broken
//   state. With no alt text, the source is shown instead.
// - Not drawn: an image whose markdown runs over more than one line, which
//   shows as typed, and an image inside another image's alt text, which is
//   part of that text. An image inside a link's text is drawn, as the link's
//   text.
// - An HTML `<img>` (html.ts) is drawn the same way, by
//   the same widget, from its `src`, `alt` and `title`: htmlImage(), below.
//   Its `width` and `height`, which the allowlist keeps as a number of px
//   or a percentage (src/html/allowlist.ts), set the image's size: a width
//   as it is, never wider than the line, and a height in px, where a
//   Markdown image's follows its width. A source that src/html/urls.ts
//   says names nothing that may load is drawn broken without the hook
//   being asked.
//
// Each image is a widget. Its element is created when its line is drawn,
// and asks for its URL then: so only images in the drawn lines are looked
// up or loaded, and a 5 MB file with images all through it loads the ones
// in view. Each editor keeps the URL the hook gave for each source, and the
// size each URL loaded at: an image drawn again (scrolled back to, or its
// line edited) doesn't ask again, and has its size from the start, so its
// line doesn't change height while it loads again. retry() (retryImages()
// in index.ts in src/editor) forgets every answer the hook gave, and asks
// again for the images in view that didn't load; images drawn after it ask
// afresh. The app calls it after a save, since in the app a save changes
// which images Rust serves: an image outside the document's folder, or
// hidden, loads only while the saved document links to it (src/images.ts).
// retry("all") asks again for every image in view, the ones that loaded
// too: the app calls that after a Save As, since in another folder the same
// source can name another file. The sizes are kept.
//
// When an image settles (loads, or fails), the widget asks CodeMirror to
// measure again, as its line's height may have changed, and tells
// rendered() (codemirror.ts), which waits for the drawn images to settle.
//
// Reuse check (2026-11-08; licences as published on npm):
// - @codemirror/* and @lezer/*: @lezer/markdown parses images and
//   definitions (Image, URL, LinkTitle, LinkLabel, LinkReference); nothing
//   there draws one.
// - @retronav/ixora 0.3.3 (Apache-2.0): no image plugin.
// - codemirror-live-markdown 0.5.1-alpha.1 (MIT): an image widget, drawn
//   below the line from a state field that walks the whole document on
//   every update, setting the image's src to the markdown's as written.
//   Not reused: the whole-document walk, and a src the app doesn't vet.
// - @atomic-editor/editor 0.6.2 (MIT): images drawn inline from its
//   whole-document decorations, with a file: URL for local paths. Not
//   reused, for the same two reasons.
// - CodeMirror's decoration example (codemirror.net/examples/decoration,
//   MIT): a widget replacing a range, and requestMeasure() when its size
//   changes. That is the pattern here.
// - MarkText's packages/desktop (fef2717a): its CodeMirror 5 source mode
//   draws no images; Muya does, and turns a local path into a file: URL,
//   which a Tauri webview can't load.
// So this is written here: about 210 lines of code.
import { Facet } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";

import type { ImageURL } from "../index.ts";
import type { ThemeSpec } from "../theme.ts";
import { reference } from "./characters.ts";
import type { Builder, SyntaxNode } from "./index.ts";
import type { Definition } from "./references.ts";

const IMAGE = "cm-lp-image";
const LOADING = "cm-lp-image-loading";
const BROKEN = "cm-lp-image-broken";

/**
 * Base theme rules for the classes above. A broken image's text and border
 * are blocks.ts's list marker and quote rule colours, in either theme
 * (../theme.ts).
 */
export const imagesTheme: ThemeSpec = {
  // The span is inline, so the image's 100% is the line's width. On the
  // line's bottom, so no gap is left below it for descenders.
  [`.${IMAGE} img`]: {
    maxWidth: "100%",
    height: "auto",
    verticalAlign: "bottom",
  },
  [`.${BROKEN}`]: {
    borderWidth: "1px",
    borderStyle: "dashed",
    borderRadius: "3px",
    padding: "0 4px",
    color: "var(--anothermd-broken-image)",
    borderColor: "var(--anothermd-broken-image-border)",
  },
};

/**
 * An HTML image's `width` or `height` as the allowlist keeps it: a number
 * of px, or a percentage. Anything else sets no size.
 */
const SIZE = /^\d{1,4}%?$/;

/** A natural size, in px. */
interface Size {
  width: number;
  height: number;
}

/**
 * One editor's images: the app's hook, what it has said for each source,
 * and the images in the view that haven't settled. codemirror.ts makes one
 * per mount() and gives it to the state (imagesOf).
 */
export class Images {
  private readonly imageURL: ImageURL | undefined;
  /** Called when an image settles. */
  private readonly settled: () => void;
  /** The hook's answer for each source, since the last retry(). */
  private readonly urls = new Map<string, Promise<string | null>>();
  private readonly sizes = new Map<string, Size>();
  /** The widgets' elements whose image hasn't loaded or failed yet. */
  private readonly loading = new Set<HTMLElement>();
  /** Each widget's element's image. */
  private readonly drawn = new WeakMap<HTMLElement, ImageWidget>();
  /**
   * Each widget's element's latest load(). An earlier one's hook answer,
   * load or failure arriving after it is ignored.
   */
  private readonly fills = new WeakMap<HTMLElement, object>();
  /** How many times retry() has been called. */
  private retries = 0;

  constructor(imageURL: ImageURL | undefined, settled: () => void) {
    this.imageURL = imageURL;
    this.settled = settled;
  }

  /** Whether an image drawn in the view hasn't loaded or failed yet. */
  pending(): boolean {
    for (const element of this.loading) if (element.isConnected) return true;
    return false;
  }

  /** Where `src` loads from, as the hook says; null if it mustn't. */
  private url(src: string): Promise<string | null> {
    let url = this.urls.get(src);
    if (!url) {
      const hook = this.imageURL;
      // A hook that throws, rejects or gives anything but a string refuses.
      url = hook
        ? Promise.resolve()
            .then(() => hook(src))
            .then(
              (u) => (typeof u === "string" ? u : null),
              () => null,
            )
        : Promise.resolve(null);
      this.urls.set(src, url);
    }
    return url;
  }

  /**
   * Forget every answer the hook has given, URLs as well as refusals, and
   * fill again each element in `view` drawn broken, for whatever reason,
   * asking the hook again. In the app, a save can take a URL's file out of
   * what Rust serves as well as put one in (src/images.ts), so a URL the
   * hook gave before may now fail. Images that
   * have loaded stay as they are. One still loading, in `view`, whose
   * hook answer or load then fails, is filled again in the same way
   * (load()).
   *
   * With `"all"`, every element in `view` is filled again, asking the hook
   * again: the loaded and the loading ones too. In the app, after a Save As
   * to another folder, the same source names another file there, and the
   * URL the hook gave for it before is the old folder's.
   */
  retry(view: EditorView, which: "broken" | "all" = "broken") {
    this.retries += 1;
    this.urls.clear();
    for (const element of view.contentDOM.querySelectorAll<HTMLElement>(
      `.${which === "all" ? IMAGE : BROKEN}`,
    )) {
      const image = this.drawn.get(element);
      if (image) this.load(element, image, view);
    }
  }

  /**
   * Fill `element`, an image widget's, with `image`, once it has its URL,
   * replacing whatever it holds, and whatever an earlier call would still
   * have filled it with.
   */
  load(element: HTMLElement, image: ImageWidget, view: EditorView) {
    element.classList.remove(BROKEN);
    element.removeAttribute("title");
    element.replaceChildren();
    element.classList.add(LOADING);
    this.loading.add(element);
    this.drawn.set(element, image);
    const fill = {};
    this.fills.set(element, fill);
    const latest = () => this.fills.get(element) === fill;
    const retries = this.retries;
    const settle = () => {
      if (!latest() || !this.loading.delete(element)) return;
      element.classList.remove(LOADING);
      view.requestMeasure();
      this.settled();
    };
    const fail = () => {
      if (!latest()) return;
      // Started before a retry(), which may have changed the answer, and
      // still drawn: ask again.
      if (retries !== this.retries && element.isConnected)
        return this.load(element, image, view);
      element.classList.add(BROKEN);
      element.replaceChildren(image.alt || image.src);
      if (image.title !== null) element.title = image.title;
      settle();
    };
    // A source that may not load (htmlImage()) is never asked about.
    const asked = image.loads ? this.url(image.src) : Promise.resolve(null);
    void asked.then((url) => {
      if (!latest()) return;
      if (url === null) return fail();
      const img = document.createElement("img");
      img.alt = image.alt;
      if (image.title !== null) img.title = image.title;
      const size = this.sizes.get(url);
      if (size) {
        img.width = size.width;
        img.height = size.height;
      }
      // An HTML image's own size, over the theme's `height: auto`. Set as
      // the element's style, through its own object, which the CSP allows
      // where it blocks a `style` attribute (codemirror.ts, "Styles and
      // the CSP"); the `width` and `height` attributes stay the loaded
      // size's, which give the image its shape before it loads again.
      const { width, height } = image;
      if (width !== null && SIZE.test(width))
        img.style.width = width.endsWith("%") ? width : `${width}px`;
      // A percentage of a line's height is nothing.
      if (height !== null && SIZE.test(height) && !height.endsWith("%"))
        img.style.height = `${height}px`;
      img.addEventListener("load", () => {
        this.sizes.set(url, { width: img.naturalWidth, height: img.naturalHeight });
        settle();
      });
      img.addEventListener("error", fail);
      img.src = url;
      element.replaceChildren(img);
    });
  }
}

/** Gives the state its editor's images, for the widgets. */
const IMAGES = Facet.define<Images, Images | null>({
  combine: (values) => values[0] ?? null,
  static: true,
});

/** For codemirror.ts: the extension that gives the state `images`. */
export const imagesOf = (images: Images) => IMAGES.of(images);

/** For rendered() (codemirror.ts): whether a drawn image hasn't settled. */
export const imagesPending = (view: EditorView) =>
  view.state.facet(IMAGES)?.pending() ?? false;

/** An image, drawn in place of its markdown or after it (index.ts). */
class ImageWidget extends WidgetType {
  readonly src: string;
  readonly alt: string;
  readonly title: string | null;
  /** An HTML image's `width` and `height`, as the allowlist kept them. */
  readonly width: string | null;
  readonly height: string | null;
  /** Whether the hook is asked for it: false draws it broken. */
  readonly loads: boolean;
  constructor(
    src: string,
    alt: string,
    title: string | null,
    width: string | null = null,
    height: string | null = null,
    loads = true,
  ) {
    super();
    this.src = src;
    this.alt = alt;
    this.title = title;
    this.width = width;
    this.height = height;
    this.loads = loads;
  }
  eq(other: ImageWidget) {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.title === this.title &&
      other.width === this.width &&
      other.height === this.height &&
      other.loads === this.loads
    );
  }
  toDOM(view: EditorView) {
    const element = document.createElement("span");
    element.className = IMAGE;
    const images = view.state.facet(IMAGES);
    if (images) images.load(element, this, view);
    return element;
  }
  // A click on it is a click on the text: CodeMirror puts the caret there,
  // which shows the markdown.
  ignoreEvent() {
    return false;
  }
}

/** An HTML `<img>` as html.ts gives it: see the top of this file. */
export interface HtmlImage {
  /** Its source as the document has it (src/html/urls.ts, ImageSrc). */
  src: string;
  /** Whether that names something that may load, for the hook to say. */
  loads: boolean;
  alt: string;
  title: string | null;
  width: string | null;
  height: string | null;
}

/**
 * The widget for an HTML image: for Builder.preview() in a line, and its
 * toDOM() for one in a drawn HTML block.
 */
export const htmlImage = (image: HtmlImage): WidgetType =>
  new ImageWidget(image.src, image.alt, image.title, image.width, image.height, image.loads);

// Sources, titles and alt text as markdown means them.
//
// CommonMark: a destination in `<` and `>` is what is between them; a
// backslash before ASCII punctuation stands for that character; and an
// entity or numeric character reference (`&amp;`, `&#38;`, `&#x26;`) for
// the character it names, in destinations, titles and text. The parser
// gives the description's escapes and references nodes of their own
// (Escape, Entity), and a destination or title as one node of text, which
// is decoded here. A reference is decoded as live preview draws one in
// text (characters.ts, reference()): a named one from the HTML standard's
// table, with no parser (this once asked the browser's, in a
// document of its own), and only if it is one whole reference.

const ESCAPE_OR_REFERENCE =
  /\\([!-/:-@[-`{-~])|&(?:#[xX][0-9a-fA-F]{1,6};|#[0-9]{1,7};|[A-Za-z][A-Za-z0-9]{1,31};)/g;

/** `typed`, a reference, as the character it stands for, or as typed. */
const decodeReference = (typed: string) => reference(typed) ?? typed;

/** `text` with backslash escapes and references decoded. */
const decode = (text: string) =>
  text.replace(ESCAPE_OR_REFERENCE, (match, escaped?: string) =>
    escaped ?? decodeReference(match),
  );

/**
 * A destination as written (a URL node's text) as markdown means it:
 * without `<` and `>` around it, with escapes and references decoded. What
 * the ImageURL hook gets.
 */
export function destination(raw: string): string {
  const inner = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  return decode(inner);
}

/** A title as written (a LinkTitle node's text), without its quotes. */
const titleText = (raw: string) => decode(raw.slice(1, -1));

/**
 * Nodes left out of an image's alt text, which is the plain text of its
 * description: CommonMark renders `![a *b* [c](d)](e)`'s as `a b c`.
 */
const NOT_ALT_TEXT = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "LinkMark",
  "URL",
  "LinkTitle",
  "LinkLabel",
]);

/** The plain text of an image's description, [from, to) of `node`. */
function altText(node: SyntaxNode, from: number, to: number, b: Builder) {
  let out = "";
  let at = from;
  for (const cursor = node.cursor(); cursor.next() && cursor.from < to; ) {
    const { name } = cursor;
    const left = NOT_ALT_TEXT.has(name);
    if (cursor.from < at || (!left && name !== "Escape" && name !== "Entity"))
      continue;
    out += b.doc.sliceString(at, cursor.from);
    if (name === "Escape") out += b.doc.sliceString(cursor.from + 1, cursor.to);
    else if (name === "Entity")
      out += decodeReference(b.doc.sliceString(cursor.from, cursor.to));
    at = cursor.to;
  }
  return out + b.doc.sliceString(at, to);
}

/**
 * Draw the image `node`, an Image node, from its `![` to `to`, the end of
 * its markdown (inline.ts, links()). `text` is where its description
 * starts and `close` where its `]` is. For a reference image, `definition`
 * is its label's definition; for an inline one, undefined.
 */
export function drawImage(
  node: SyntaxNode,
  text: number,
  close: number,
  to: number,
  definition: Definition | undefined,
  b: Builder,
) {
  // Part of another image's alt text, however deep: inside emphasis or a
  // link in that text too.
  for (let up = node.parent; up; up = up.parent)
    if (up.name === "Image") return;
  // What Builder.preview() draws, checked before the work below.
  if (node.from < b.from || to > b.to || to > b.doc.lineAt(node.from).to)
    return;
  let src: string | null;
  let title: string | null;
  if (definition) {
    src = definition.destination;
    title = definition.title;
  } else {
    // The last children: `(`, the URL and the LinkTitle if any, and `)`.
    const beforeClose = node.lastChild?.prevSibling ?? null;
    const titleNode = beforeClose?.name === "LinkTitle" ? beforeClose : null;
    const url = titleNode ? titleNode.prevSibling : beforeClose;
    src = url?.name === "URL" ? b.doc.sliceString(url.from, url.to) : null;
    title = titleNode && b.doc.sliceString(titleNode.from, titleNode.to);
  }
  b.preview(
    new ImageWidget(
      src === null ? "" : destination(src),
      altText(node, text, close, b),
      title === null ? null : titleText(title),
    ),
    node.from,
    to,
  );
}
