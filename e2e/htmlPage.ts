// For e2e/html*.spec.ts, imported into the harness page from the dev
// server: the safe-HTML module (src/html/) read and written both ways, and
// the checks of what came out.
//
// violationsIn() and htmlViolations() are for the export too: they say
// what, in an element or in a page's HTML, is outside the allowlist, on
// whole exported pages as well as on this module's own output.
import type {
  Attribute,
  DomHooks,
  ImageSrc,
  InlineTag,
  Piece,
} from "../src/html/index.ts";

const load = () => import("../src/html/index.ts");

/** What to read. */
export type Input =
  /** One HTML block's text, read on its own. */
  | { block: string }
  /** The tags of one run of inline content, with nothing between them. */
  | { inline: string[] }
  /**
   * A Markdown document, cut into blocks and inline tags by one of the
   * app's two parsers: the export's (src/export/markdown.ts), with an
   * element left open by one block staying open over the next, or the
   * editor's (src/editor/codemirror.ts), with each block on its own.
   */
  | { markdown: string; parser: "markdown-it" | "lezer" };

/** A node as plain data: text, or an element. */
export type Tree =
  | string
  | { name: string; attributes: Record<string, string>; children: Tree[] };

/** What a reading came to, written both ways. */
export interface Result {
  /** How many pieces the reading has of each type. */
  pieces: Record<string, number>;
  /** The DOM writer's nodes, their text, and what in them isn't allowed. */
  dom: Tree[];
  domText: string;
  domViolations: string[];
  /** The string writer's text; and that text as a browser parses it. */
  html: string;
  parsed: Tree[];
  parsedText: string;
  htmlViolations: string[];
  /** Each call of the DOM writer's hooks, in order. */
  images: { src: string; kind: string; attributes: Attribute[] }[];
  links: { href: string; attributes: Attribute[] }[];
  /** A block's: what it left open, and whether it is only end tags. */
  open: string[];
  onlyEndTags: boolean;
  /** How long the reading and the two writings took, in ms. */
  ms: number;
  /** How deep the DOM writer's nodes nest, and the parsed text's. */
  domDepth: number;
  parsedDepth: number;
  /** Whether the two writers' text is the same (U+0000 apart: text.ts). */
  sameText: boolean;
  /**
   * Whether it is the same characters, in whatever order: a browser moves
   * text that is straight inside a `table` to before it.
   */
  sameCharacters: boolean;
  /** How many tags the text shows as typed: `<b>`, `</div>`. */
  tagsShown: number;
}

/** What run() may be told. */
export interface RunOptions {
  hooks?: Hooks;
  /** Put the DOM writer's nodes in the page, where anything live would run. */
  attach?: boolean;
  /**
   * Leave the trees, the text and the HTML out of the result: for input
   * too deep or too long to send back to the spec.
   */
  slim?: boolean;
}

/** How deep `trees` nest. */
function depthOf(trees: Tree[]): number {
  let depth = 0;
  for (const tree of trees)
    if (typeof tree !== "string") depth = Math.max(depth, 1 + depthOf(tree.children));
  return depth;
}

/**
 * How the DOM writer's hooks draw. "marked": a span that says what it
 * stands for, so a spec can tell that nothing else made an image or a
 * link. "real": an `img` and an `a`, as much as a careless caller could
 * make of what the hooks are given, to see that nothing in it runs or
 * loads.
 */
export type Hooks = "marked" | "real";

const IMAGE = "data-test-image";
const LINK = "data-test-link";
/** What the specs' string writer writes for a local image's source. */
export const LOCAL = "local:";
/** A one-pixel image, for a "real" local image to show. */
const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function hooksFor(kind: Hooks, result: Pick<Result, "images" | "links">): DomHooks {
  return {
    image(image: ImageSrc, attributes, document) {
      result.images.push({
        src: image.src,
        kind: image.source?.kind ?? "none",
        attributes: [...attributes],
      });
      const written =
        image.source?.kind === "remote"
          ? image.source.url
          : image.source?.kind === "local"
            ? LOCAL + image.source.path
            : null;
      if (kind === "marked") {
        const span = document.createElement("span");
        span.setAttribute(IMAGE, JSON.stringify([written, attributes]));
        return span;
      }
      const img = document.createElement("img");
      for (const [name, value] of attributes) img.setAttribute(name, value);
      if (image.source?.kind === "remote") img.setAttribute("src", image.source.url);
      else if (image.source?.kind === "local") img.setAttribute("src", PIXEL);
      return img;
    },
    link(href, attributes, document) {
      result.links.push({ href, attributes: [...attributes] });
      if (kind === "marked") {
        const span = document.createElement("span");
        span.setAttribute(LINK, JSON.stringify([href, attributes]));
        return span;
      }
      const a = document.createElement("a");
      for (const [name, value] of attributes) a.setAttribute(name, value);
      a.setAttribute("href", href);
      return a;
    },
  };
}

/**
 * `root`'s content as plain data, with neighbouring text as one string. A
 * "marked" hook's span is given as the `img` or `a` it stands for, so the
 * DOM writer's nodes compare with a parsed page's.
 */
export function treeOf(root: Node): Tree[] {
  const out: Tree[] = [];
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? "";
      const before = out.at(-1);
      if (typeof before === "string") out[out.length - 1] = before + text;
      else if (text) out.push(text);
    } else if (node instanceof Element) {
      let name = node.localName;
      let attributes: Record<string, string> = {};
      for (const attribute of node.attributes) attributes[attribute.name] = attribute.value;
      const marked = node.getAttribute(IMAGE) ?? node.getAttribute(LINK);
      if (marked !== null) {
        const [url, others] = JSON.parse(marked) as [string | null, Attribute[]];
        const image = node.hasAttribute(IMAGE);
        name = image ? "img" : "a";
        attributes = Object.fromEntries(others);
        if (url !== null) attributes[image ? "src" : "href"] = url;
      }
      out.push({ name, attributes, children: treeOf(node) });
    } else out.push(`<!${node.nodeName}>`);
  }
  return out;
}

/** What violationsIn() lets through besides the allowlist. */
export interface Allowances {
  /**
   * Elements and attributes the caller's page has of its own, by element
   * name: `{ input: ["type", "checked"], pre: ["class"] }`.
   */
  extra?: Record<string, string[]>;
  /** Whether `src` is what the caller wrote for one of its local images. */
  localImage?: (src: string) => boolean;
}

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const LINK_PROTOCOLS = ["http:", "https:", "mailto:"];

/**
 * What in `root` the allowlist doesn't have: each element whose name
 * isn't in it, and each attribute an element may not have or whose value
 * the allowlist wouldn't keep as it is. A URL must pass the module's own
 * rule and the browser's reading of it: a link's protocol as the page's
 * own `a` reports it, an image's as `img.src`. Empty if all is allowed.
 */
export async function violationsIn(
  root: ParentNode,
  { extra = {}, localImage = () => false }: Allowances = {},
): Promise<string[]> {
  const html = await load();
  const found: string[] = [];
  for (const element of root.querySelectorAll("*")) {
    const name = element.localName;
    const own = extra[name] as string[] | undefined;
    const known = element.namespaceURI === HTML_NAMESPACE && html.allowed(name);
    if (!known && !own) found.push(`<${element.tagName}>`);
    for (const { name: attribute, value } of element.attributes) {
      if (own?.includes(attribute)) continue;
      const rule = known ? html.attributeRule(name, attribute) : undefined;
      let ok: boolean;
      if (!rule) ok = false;
      else if (rule.kind === "link")
        ok =
          html.linkHref(value) === value &&
          URL.canParse(value, "https://relative.invalid/") &&
          LINK_PROTOCOLS.includes(new URL(value, "https://relative.invalid/").protocol) &&
          LINK_PROTOCOLS.includes((element as HTMLAnchorElement).protocol);
      else if (rule.kind === "image") {
        const { source } = html.imageSrc(value);
        ok =
          localImage(value) ||
          (source?.kind === "remote" &&
            source.url === value &&
            new URL((element as HTMLImageElement).src).protocol === "https:");
      } else ok = html.kept(rule, value) === value;
      if (!ok) found.push(`${name}[${attribute}=${JSON.stringify(value)}]`);
    }
  }
  return found;
}

/**
 * `html`, a piece of a page's body, as a browser parses it in a document
 * of its own: after a doctype, as an exported page has, so that the
 * parser's rules are the standard's and not its quirks mode's, and after
 * the body's start, so that white space at its start is kept.
 */
const parse = (html: string) =>
  new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");

/**
 * What violationsIn() finds in `html`, a piece of a page's body, parsed
 * as a browser parses it: for the string writer's output. Anything the
 * parser put in the head counts too.
 */
export async function htmlViolations(html: string, allowances?: Allowances) {
  const parsed = parse(html);
  return [
    ...[...parsed.head.children].map((element) => `head: <${element.tagName}>`),
    ...(await violationsIn(parsed.body, allowances)),
  ];
}

const textPiece = (text: string): Piece => ({ type: "text", text, source: false });
const drawn = (tags: readonly InlineTag[]): (Piece | InlineTag)[] => [...tags];

/** A Markdown document as the export would read its HTML. */
async function fromMarkdownIt(text: string): Promise<(Piece | InlineTag)[]> {
  const [html, { markdownParser }] = await Promise.all([
    load(),
    import("../src/export/markdown.ts"),
  ]);
  const pieces: (Piece | InlineTag)[] = [];
  const blocks = new html.OpenBlocks();
  for (const token of markdownParser().parse(text, { images: [] })) {
    if (token.type === "blockquote_open" || token.type === "list_item_open") blocks.enter();
    else if (token.type === "blockquote_close" || token.type === "list_item_close")
      pieces.push(...blocks.leave());
    else if (token.type === "html_block") pieces.push(...blocks.block(token.content).pieces);
    else if (token.type === "inline") {
      const children = token.children ?? [];
      const tags = html.readInline(
        children.filter((child) => child.type === "html_inline").map((child) => child.content),
      );
      let tag = 0;
      for (const child of children)
        if (child.type === "html_inline") pieces.push(tags[tag++]);
        else if (child.type === "softbreak" || child.type === "hardbreak")
          pieces.push(textPiece("\n"));
        else if (child.content) pieces.push(textPiece(child.content));
      pieces.push(textPiece("\n"));
    } else if (token.content) pieces.push(textPiece(token.content));
  }
  pieces.push(...blocks.leave());
  return pieces;
}

const HTML_BLOCKS = ["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"];
const HTML_TAGS = ["HTMLTag", "Comment", "ProcessingInstruction"];
/** The nodes whose content is one run of inline content. */
const RUN = /^(Paragraph|ATXHeading\d|SetextHeading\d|TableCell|Task)$/;

/** What fromLezer() uses of @lezer/markdown's parser and its tree. */
interface MarkdownParser {
  parse(text: string): {
    iterate(spec: {
      enter(node: { name: string; from: number; to: number }): boolean;
    }): void;
  };
}

/** A Markdown document as live preview would read its HTML. */
async function fromLezer(text: string): Promise<(Piece | InlineTag)[]> {
  const [html, { MARKDOWN }] = await Promise.all([
    load(),
    import("../src/editor/codemirror.ts"),
  ]);
  // The editor's own parser. Only src/editor/ may import the engine's
  // packages (eslint.config.js), so what is used of it is spelt out here.
  const { parser } = (MARKDOWN as unknown as { language: { parser: MarkdownParser } }).language;
  const pieces: (Piece | InlineTag)[] = [];
  /** The run being read: where it is, and its tags. */
  let run: { from: number; to: number; tags: { from: number; to: number }[] } | null = null;
  let at = 0;
  const upTo = (to: number) => {
    if (to > at) pieces.push(textPiece(text.slice(at, to)));
    at = Math.max(at, to);
  };
  const endRun = () => {
    if (!run) return;
    const tags = html.readInline(run.tags.map(({ from, to }) => text.slice(from, to)));
    run.tags.forEach(({ from, to }, i) => {
      upTo(from);
      pieces.push(tags[i]);
      at = to;
    });
    upTo(run.to);
    run = null;
  };
  parser.parse(text).iterate({
    enter(node) {
      if (run && node.from >= run.to) endRun();
      if (HTML_BLOCKS.includes(node.name)) {
        upTo(node.from);
        const reading = html.readBlock(text.slice(node.from, node.to));
        pieces.push(...reading.pieces, ...html.closing(reading.open));
        at = node.to;
        return false;
      }
      if (RUN.test(node.name) && !run) run = { from: node.from, to: node.to, tags: [] };
      else if (run && HTML_TAGS.includes(node.name)) {
        run.tags.push({ from: node.from, to: node.to });
        return false;
      }
      return true;
    },
  });
  endRun();
  upTo(text.length);
  return pieces;
}

/** `input`, read, and written both ways. */
export async function run(
  input: Input,
  { hooks = "marked", attach = false, slim = false }: RunOptions = {},
): Promise<Result> {
  const html = await load();
  const result: Result = {
    pieces: {},
    dom: [],
    domText: "",
    domViolations: [],
    html: "",
    parsed: [],
    parsedText: "",
    htmlViolations: [],
    images: [],
    links: [],
    open: [],
    onlyEndTags: false,
    ms: 0,
    domDepth: 0,
    parsedDepth: 0,
    sameText: false,
    sameCharacters: false,
    tagsShown: 0,
  };
  // The Markdown parsers aren't what is timed.
  const prepared =
    "markdown" in input
      ? await (input.parser === "lezer" ? fromLezer : fromMarkdownIt)(input.markdown)
      : null;
  const started = performance.now();
  let pieces: (Piece | InlineTag)[];
  if (prepared) pieces = prepared;
  else if ("inline" in input) pieces = drawn(html.readInline(input.inline));
  else if ("block" in input) {
    const reading = html.readBlock(input.block);
    pieces = reading.pieces;
    result.open = reading.open.map(({ name, drawn }) => (drawn ? name : `(${name})`));
    result.onlyEndTags = reading.onlyEndTags;
  } else pieces = [];
  const fragment = html.writeDom(pieces, document, hooksFor(hooks, result));
  result.html = html.writeString(pieces, { localImage: (src) => LOCAL + src });
  result.ms = performance.now() - started;

  for (const piece of pieces) result.pieces[piece.type] = (result.pieces[piece.type] ?? 0) + 1;
  const holder = document.createElement("div");
  holder.className = "html-test";
  holder.appendChild(fragment);
  // In the page, so that anything in it that could run or load would.
  if (attach) document.body.appendChild(holder);
  result.dom = treeOf(holder);
  result.domText = holder.textContent ?? "";
  result.domViolations = await violationsIn(holder, {
    extra: hooks === "marked" ? { span: [IMAGE, LINK] } : {},
    localImage: (src) => src === PIXEL,
  });
  const parsed = parse(result.html);
  result.parsed = treeOf(parsed.body);
  result.parsedText = parsed.body.textContent ?? "";
  result.htmlViolations = await htmlViolations(result.html, {
    localImage: (src) => src.startsWith(LOCAL),
  });
  result.domDepth = depthOf(result.dom);
  result.parsedDepth = depthOf(result.parsed);
  const made = result.domText.replaceAll("\0", "\uFFFD");
  result.sameText = made === result.parsedText;
  result.sameCharacters =
    result.sameText || [...made].sort().join("") === [...result.parsedText].sort().join("");
  result.tagsShown = result.domText.match(/<\/?\w+>/g)?.length ?? 0;
  if (slim) Object.assign(result, { dom: [], parsed: [], domText: "", parsedText: "", html: "" });
  return result;
}

/** run() on each of `inputs`. */
export async function runAll(inputs: Input[], options?: RunOptions): Promise<Result[]> {
  const results: Result[] = [];
  for (const input of inputs) results.push(await run(input, options));
  return results;
}

/** The module itself, for a spec that calls it directly. */
export const html = load;
