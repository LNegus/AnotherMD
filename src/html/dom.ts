// The DOM writer: a reading (read.ts) as nodes, for live
// preview. It makes each allowed element with createElement(), sets each
// allowed attribute with setAttribute(), and makes text as text nodes, in
// the document it is given. No text of a document's is ever parsed as
// HTML: there is no parser here to give it to.
//
// Two elements it never makes itself, because what they do is the app's
// to decide. Its caller passes a hook for each, and they are the only way
// either comes to be:
// - `img`: the hook gets the image's source as the document has it, and
//   draws it. Live preview passes its own image drawing, so the source
//   goes through the app's image hook (src/images.ts) and never straight
//   into a `src`.
// - `a`: the hook gets where the link goes and returns the element its
//   content goes in. Live preview passes a span, so nothing in the editor
//   is a real link, and nothing a click can follow.
//
// The names and attributes written are checked against the allowlist
// again here, and a link's address and an image's source judged again
// before a hook is given them, whatever the pieces say: so a piece made
// by hand, or by a reader with a fault, still can't put anything else in
// the page, or hand a hook an address that no rule passed.

import { allowed, attributeRule, type ElementName, isVoid } from "./allowlist.ts";
import type { Attribute, HtmlElement, InlineTag, Piece } from "./read.ts";
import { type ImageSrc, imageSrc, linkHref } from "./urls.ts";

/** How the caller draws what the writer doesn't make itself. */
export interface DomHooks {
  /**
   * An `img`: `image` is its source and what that names (urls.ts), and
   * `attributes` the element's other allowed attributes (`alt`, `title`,
   * `width`, `height`, `align`), which setAttributes() puts on an element.
   * Returns what to put in its place; null for nothing.
   */
  image(image: ImageSrc, attributes: readonly Attribute[], document: Document): Node | null;
  /**
   * An `a`: `href` is where it goes, already checked (urls.ts, linkHref),
   * and `attributes` its other allowed attributes. Returns the element the
   * link's content goes in.
   */
  link(href: string, attributes: readonly Attribute[], document: Document): Element;
}

/** What the DOM writer may be told. */
export interface DomOptions {
  /**
   * Draw every `details` open, whatever the document says: live preview
   * hides nothing from editing.
   */
  openDetails?: boolean;
}

/**
 * Those of `attributes` that element `name` may have, none of them a URL:
 * what a hook is given, and what setAttributes() sets.
 */
const checked = (name: ElementName, attributes: readonly Attribute[]): Attribute[] =>
  attributes.filter(([attribute]) => {
    const kind = attributeRule(name, attribute)?.kind;
    return kind !== undefined && kind !== "link" && kind !== "image";
  });

/** `name`'s allowed attributes among `attributes`, set on `element`. */
export function setAttributes(
  element: Element,
  name: ElementName,
  attributes: readonly Attribute[],
) {
  // Never a URL: an image's and a link's go through the hooks.
  for (const [attribute, value] of checked(name, attributes))
    element.setAttribute(attribute, value);
}

/**
 * `element` as an element of `document`, with its attributes and no
 * content; null for an `a` or an `img`, which only the hooks make, and
 * for a name the allowlist doesn't have.
 */
export function createElement(
  document: Document,
  element: HtmlElement,
  options: DomOptions = {},
): HTMLElement | null {
  const { name } = element;
  if (!allowed(name) || name === "a" || name === "img") return null;
  const made = document.createElement(name);
  setAttributes(made, name, element.attributes);
  if (name === "details" && options.openDetails) made.setAttribute("open", "");
  return made;
}

/**
 * `pieces` as nodes of `document`, in a fragment. A "close" with nothing
 * open to close, as a block read after others can have (read.ts,
 * OpenBlocks), is passed over, and what is still open at the end ends
 * there.
 *
 * Two things keep its time in step with the number of pieces. An element
 * is filled first and put in its parent when it ends, so nothing is ever
 * added to a node that is inside others: WebKit takes time for each
 * ancestor of the node added to, which at the cap's depth is a hundred
 * times over. And text that follows text is one node, however many pieces
 * it came in, as a run of tags shown as source does.
 */
export function writeDom(
  pieces: Iterable<Piece | InlineTag>,
  document: Document,
  hooks: DomHooks,
  options: DomOptions = {},
): DocumentFragment {
  const fragment = document.createDocumentFragment();
  /**
   * The node being filled, last, and those it will go in, outermost
   * first, none of them in its parent yet. An element that isn't drawn
   * has its parent's node, so its content goes where it would have been.
   */
  const open: Node[] = [fragment];
  /** Text not yet made a node of. */
  let text: string[] = [];
  const flush = () => {
    if (text.length === 0) return;
    open[open.length - 1].appendChild(document.createTextNode(text.join("")));
    text = [];
  };
  /** The node being filled ends: it goes in the one before it. */
  const close = () => {
    flush();
    const ended = open.pop();
    const parent = open[open.length - 1];
    if (ended && ended !== parent) parent.appendChild(ended);
  };
  for (const piece of pieces) {
    if (piece.type === "text") text.push(piece.text);
    else if (piece.type === "close") {
      if (open.length > 1) close();
    } else if (piece.type === "void") {
      const { element } = piece;
      const made =
        element.name === "img"
          ? // Judged again from the source itself, not from what the piece
            // says it names.
            hooks.image(
              imageSrc(element.image?.src ?? ""),
              checked("img", element.attributes),
              document,
            )
          : allowed(element.name) && isVoid(element.name)
            ? createElement(document, element, options)
            : null;
      if (made) {
        flush();
        open[open.length - 1].appendChild(made);
      }
    } else if (piece.type === "open") {
      const { element } = piece;
      // A link with nowhere to go isn't one, and a name that can't have
      // content, or isn't allowed, makes nothing: either way what is
      // inside goes where the element would have, up to its "close".
      let made: Element | null;
      if (element.name === "a") {
        // Checked where it was read, and again where it is written.
        const href = element.href === undefined ? null : linkHref(element.href);
        made =
          href === null ? null : hooks.link(href, checked("a", element.attributes), document);
      } else
        made =
          allowed(element.name) && !isVoid(element.name)
            ? createElement(document, element, options)
            : null;
      if (made) flush();
      open.push(made ?? open[open.length - 1]);
    }
  }
  while (open.length > 1) close();
  flush();
  return fragment;
}
