// For e2e/export*.spec.ts, imported into the harness page from the dev
// server: the export's renderer (src/export/render.ts) on a document, and
// what the mounted live preview draws of the same document, counted.
import type { Chunked, ExportOptions } from "../src/export/render.ts";

/** How many of each construct a document has. */
export interface Counts {
  /** h1 to h6. */
  headings: number[];
  listItems: number;
  taskItems: number;
  codeBlocks: number;
  tables: number;
  cells: number;
  blockquotes: number;
  images: number;
  links: number;
}

const none = (): Counts => ({
  headings: [0, 0, 0, 0, 0, 0],
  listItems: 0,
  taskItems: 0,
  codeBlocks: 0,
  tables: 0,
  cells: 0,
  blockquotes: 0,
  images: 0,
  links: 0,
});

/** The export options the specs use unless they say otherwise. */
export const OPTIONS: ExportOptions = {
  title: "Exported",
  theme: "auto",
  page: { size: "a4", margins: "normal" },
};

/** renderExport() on `text`. */
export async function render(
  text: string,
  options: Partial<ExportOptions> = {},
): Promise<Chunked> {
  const { renderExport } = await import("../src/export/render.ts");
  return renderExport(text, { ...OPTIONS, ...options });
}

/** renderBody() and exportStyles(): the print view in the app's page. */
export async function renderParts(text: string, options: Partial<ExportOptions> = {}) {
  const { renderBody, exportStyles, EXPORT_ROOT } = await import(
    "../src/export/render.ts"
  );
  const { theme, page } = { ...OPTIONS, ...options };
  return {
    body: await renderBody(text),
    styles: exportStyles(theme, page),
    root: EXPORT_ROOT,
  };
}

/** The page with each local image's source as its `src`, as written. */
export async function joined(page: Chunked, urls?: string[]): Promise<string> {
  const { joinChunks } = await import("../src/export/render.ts");
  return joinChunks(page.chunks, urls ?? page.images);
}

/**
 * What the exported page `html` has of each construct, from its elements.
 * Parsed with DOMParser, which loads and runs nothing.
 */
export function exportCounts(html: string): Counts {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const count = (selector: string) => parsed.querySelectorAll(selector).length;
  return {
    headings: [1, 2, 3, 4, 5, 6].map((level) => count(`h${level}`)),
    listItems: count("li"),
    taskItems: count('li input[type="checkbox"]'),
    codeBlocks: count("pre.md-code"),
    tables: count("table"),
    cells: count("th, td"),
    blockquotes: count("blockquote"),
    images: count("img"),
    links: count("a"),
  };
}

/**
 * What the live preview mounted in the harness draws of each construct, the
 * document's Markdown and its HTML alike. Every line must be drawn (a
 * window taller than the document), and no line of a construct being
 * edited: the specs mount the document after an empty first line, where the
 * caret is.
 *
 * - List items, and links outside tables: live preview's own decorations,
 *   one mark per list marker (`cm-lp-list-mark`) and per link
 *   (`cm-lp-link`), an `<a href>` in a line of text included. CodeMirror
 *   may draw one mark as several elements.
 * - Task items, code blocks, tables, their cells and images: the elements
 *   drawn, a checkbox, a block's first line, a table, a cell, an image.
 * - Links inside a drawn table: each run of a cell's pieces that are in a
 *   link, since a cell may draw a link as one element per piece of its
 *   text.
 * - Headings and blockquotes: the syntax tree's nodes, which live preview
 *   draws line by line (a class on each line), so the lines don't count
 *   them. `headingLines` is how many lines have a heading's class, with
 *   the headings of the drawn HTML blocks, which are no lines.
 * - A drawn HTML block (`cm-lp-html`): its elements, as the export's are
 *   counted. Its links are spans with the link's class, one a link. So
 *   are the list items an HTML list makes in a table's cell.
 */
export async function liveCounts(): Promise<Counts & { headingLines: number }> {
  const { view, EditorView, syntaxTree } = await window.harness.codeMirror();
  const root = view.dom.getRootNode() as ShadowRoot;
  const counts = none();
  for (const source of view.state.facet(EditorView.decorations)) {
    const set = typeof source === "function" ? source(view) : source;
    for (const cursor = set.iter(); cursor.value; cursor.next()) {
      const name = (cursor.value.spec as { class?: string }).class;
      if (name === "cm-lp-list-mark") counts.listItems += 1;
      else if (name === "cm-lp-link") counts.links += 1;
    }
  }
  const count = (selector: string) => root.querySelectorAll(selector).length;
  counts.taskItems = count("input.cm-lp-task");
  counts.codeBlocks = count(".cm-lp-codeblock-first");
  counts.tables = count(".cm-lp-table table");
  counts.cells = count(".cm-lp-table th, .cm-lp-table td");
  counts.images = count(".cm-lp-image");
  for (const cell of root.querySelectorAll(".cm-lp-table th, .cm-lp-table td")) {
    let inLink = false;
    for (const piece of cell.childNodes) {
      const link =
        piece instanceof Element &&
        (piece.matches(".cm-lp-link") || piece.querySelector(".cm-lp-link") !== null);
      if (link && !inLink) counts.links += 1;
      inLink = link;
    }
  }
  syntaxTree(view.state).iterate({
    enter(node) {
      const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
      if (heading) counts.headings[Number(heading[1]) - 1] += 1;
      else if (node.name === "Blockquote") counts.blockquotes += 1;
    },
  });
  // The document's HTML, drawn in place of its blocks: its tables, cells
  // and images are counted above, with Markdown's.
  counts.tables += count(".cm-lp-html table");
  counts.cells += count(".cm-lp-html th, .cm-lp-html td");
  counts.links += count(".cm-lp-html .cm-lp-link");
  counts.listItems += count(".cm-lp-html li, .cm-lp-table li");
  counts.blockquotes += count(".cm-lp-html blockquote");
  const inBlocks = [1, 2, 3, 4, 5, 6].map((level) => count(`.cm-lp-html h${level}`));
  counts.headings = counts.headings.map((n, i) => n + inBlocks[i]);
  return {
    ...counts,
    headingLines:
      count('.cm-line[class*="cm-lp-h"]') + inBlocks.reduce((sum, n) => sum + n, 0),
  };
}

// A document's HTML. Live preview draws it by the safe-HTML module's
// reading (src/html/), through its DOM writer, and the export by the same
// reading, through the string writer (src/export/markdown.ts). To compare
// the two element by element, live preview's drawing is taken as that
// reading of the mounted editor's own syntax tree, written by the DOM
// writer with hooks that make an `img` and an `a`: previewHtml(). What the
// editor itself draws is among its lines, marks and widgets
// (e2e/livePreviewHtml*.spec.ts), and liveCounts() counts that.

/** A node as plain data, as e2e/htmlPage.ts's treeOf() gives it. */
type Tree = import("./htmlPage.ts").Tree;

/** The nodes whose content is one run of inline content. */
const RUN = /^(Paragraph|ATXHeading\d|SetextHeading\d|TableCell|Task)$/;
const HTML_BLOCKS = new Set(["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock"]);
const HTML_TAGS = new Set(["HTMLTag", "Comment", "ProcessingInstruction"]);

/** What a local image's `src` is, in what previewHtml() and exportedHtml() draw. */
const LOCAL = "local:";

/** One run of inline content, or one HTML block, as previewHtml() draws it. */
export interface Drawn {
  /** Its syntax node's name: `Paragraph`, `TableCell`, `HTMLBlock`, … */
  node: string;
  /** Its nodes, in a document of their own, where nothing loads or runs. */
  fragment: DocumentFragment;
}

/**
 * What live preview's reading of the HTML in the document mounted in the
 * harness draws: each run of inline content (as its text, with its tags
 * read together by readInline) and each HTML block (read on its own, by
 * readBlock), in the document's order, written by the DOM writer with
 * every `details` open, as live preview has them. An image's hook draws an
 * `img` with its source (`local:` and the source, for a local one), and a
 * link's an `a` with its `href`, so they compare with an exported page's.
 */
export async function previewHtml(): Promise<Drawn[]> {
  const html = await import("../src/html/index.ts");
  const { view, syntaxTree } = await window.harness.codeMirror();
  const text = view.state.doc.toString();
  const inert = document.implementation.createHTMLDocument("");
  const hooks: import("../src/html/index.ts").DomHooks = {
    image(image, attributes, document) {
      const img = document.createElement("img");
      html.setAttributes(img, "img", attributes);
      const { source } = image;
      if (source?.kind === "local") img.setAttribute("src", LOCAL + source.path);
      else if (source?.kind === "remote") img.setAttribute("src", source.url);
      return img;
    },
    link(href, attributes, document) {
      const a = document.createElement("a");
      html.setAttributes(a, "a", attributes);
      a.setAttribute("href", href);
      return a;
    },
  };
  const write = (pieces: Iterable<import("../src/html/index.ts").Piece | import("../src/html/index.ts").InlineTag>) =>
    html.writeDom(pieces, inert, hooks, { openDetails: true });
  const drawn: Drawn[] = [];
  /**
   * The run being read: its node, where it is, its tags, and its marks,
   * which live preview hides (a heading's `#`).
   */
  let run: {
    node: string;
    from: number;
    to: number;
    tags: { from: number; to: number }[];
    marks: { from: number; to: number }[];
  } | null = null;
  const endRun = () => {
    if (!run) return;
    const { node, from, to, tags, marks } = run;
    const read = html.readInline(tags.map((tag) => text.slice(tag.from, tag.to)));
    const pieces: (import("../src/html/index.ts").Piece | import("../src/html/index.ts").InlineTag)[] = [];
    const cuts = [
      ...tags.map((tag, i) => ({ ...tag, piece: read[i] })),
      ...marks.map((mark) => ({ ...mark, piece: null })),
    ].sort((a, b) => a.from - b.from);
    let at = from;
    for (const cut of cuts) {
      if (cut.from > at) pieces.push({ type: "text", text: text.slice(at, cut.from), source: false });
      if (cut.piece) pieces.push(cut.piece);
      at = cut.to;
    }
    if (to > at) pieces.push({ type: "text", text: text.slice(at, to), source: false });
    drawn.push({ node, fragment: write(pieces) });
    run = null;
  };
  syntaxTree(view.state).iterate({
    enter(node) {
      if (run && node.from >= run.to) endRun();
      if (HTML_BLOCKS.has(node.name)) {
        drawn.push({
          node: node.name,
          fragment: write(html.readBlock(text.slice(node.from, node.to)).pieces),
        });
        return false;
      }
      if (RUN.test(node.name) && !run)
        run = { node: node.name, from: node.from, to: node.to, tags: [], marks: [] };
      else if (run && HTML_TAGS.has(node.name)) {
        run.tags.push({ from: node.from, to: node.to });
        return false;
      } else if (run && node.name === "HeaderMark") run.marks.push({ from: node.from, to: node.to });
      return true;
    },
  });
  endRun();
  return drawn;
}

/**
 * `trees` with each element that `unwrap` says is a wrapper replaced by
 * what is in it, text next to text joined, every run of white space one
 * space, and none at either end: so two drawings compare by their
 * elements, their attributes and their words.
 */
function normalised(trees: Tree[], unwrap: (tree: Tree, depth: number) => boolean): Tree[] {
  const flat: Tree[] = [];
  const add = (tree: Tree) => {
    const last = flat.at(-1);
    if (typeof tree === "string" && typeof last === "string") flat[flat.length - 1] = last + tree;
    else flat.push(tree);
  };
  const walk = (list: Tree[], depth: number, into: (tree: Tree) => void) => {
    for (const tree of list) {
      if (typeof tree !== "string" && unwrap(tree, depth)) walk(tree.children, depth + 1, into);
      else into(tree);
    }
  };
  walk(trees, 0, add);
  const out: Tree[] = [];
  for (const tree of flat) {
    if (typeof tree === "string") {
      const text = tree.replace(/\s+/g, " ");
      if (text) out.push(text);
    } else out.push({ ...tree, children: normalised(tree.children, (t) => unwrap(t, Infinity)) });
  }
  if (typeof out[0] === "string") out[0] = out[0].trimStart();
  const last = out.length - 1;
  const end = out[last];
  if (typeof end === "string") out[last] = end.trimEnd();
  return out.filter((tree) => tree !== "");
}

/** Elements the export writes of its own: highlighted source, a block of source. */
const ownElement = (tree: Tree) =>
  typeof tree !== "string" && "class" in tree.attributes;

/** The Markdown table's own elements, by depth, from the table to its cells. */
const TABLE_CHAIN = [["table"], ["thead", "tbody"], ["tr"], ["th", "td"]];

/**
 * The document mounted in the harness, which must be one paragraph, one
 * heading, one table, or HTML blocks with nothing between them: what live
 * preview's reading of its HTML draws, and what the export draws of it,
 * in print (every `details` open, as live preview has them), each as
 * normalised trees. Of the export, what is Markdown's own is taken away:
 * the paragraph, heading or table around the HTML, and the elements that
 * highlight a source.
 */
export async function htmlParity(): Promise<{ node: string; live: Tree[]; exported: Tree[] }> {
  const { treeOf } = await import("./htmlPage.ts");
  const { view } = await window.harness.codeMirror();
  const drawn = await previewHtml();
  const node = drawn[0]?.node ?? "";
  const live: Tree[] = [];
  drawn.forEach(({ fragment }, i) => {
    if (i > 0) live.push("\n");
    live.push(...treeOf(fragment));
  });

  const { renderBody, joinChunks } = await import("../src/export/render.ts");
  const body = await renderBody(view.state.doc.toString(), { openDetails: true });
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><body>${joinChunks(body.chunks, body.images.map((src) => LOCAL + src))}`,
    "text/html",
  );
  const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node);
  const markdown = (tree: Tree, depth: number) => {
    if (typeof tree === "string") return false;
    if (ownElement(tree)) return true;
    if (node === "Paragraph") return depth === 0 && tree.name === "p";
    if (heading) return depth === 0 && tree.name === `h${heading[1]}`;
    if (node === "TableCell") return TABLE_CHAIN[depth]?.includes(tree.name) ?? false;
    return false;
  };
  return {
    node,
    live: normalised(live, ownElement),
    exported: normalised(treeOf(parsed.body), markdown),
  };
}

/**
 * What the export writes of its own for Markdown, besides what the
 * allowlist has (src/export/markdown.ts): a task's checkbox, the classes
 * of code blocks, math, highlighted code, lists, tables and cells, and a
 * heading's id, which `strayIds` checks is the renderer's.
 */
const RENDERERS_OWN: Record<string, string[]> = {
  h1: ["id"],
  h2: ["id"],
  h3: ["id"],
  h4: ["id"],
  h5: ["id"],
  h6: ["id"],
  input: ["type", "tabindex", "aria-disabled", "checked"],
  pre: ["class"],
  span: ["class"],
  ol: ["class"],
  table: ["class"],
  th: ["class"],
  td: ["class"],
};

/** The export's own classes: its `md-` ones, and the highlight styles'. */
const RENDERERS_CLASS = /^(?:md-[a-z0-9-]+|[ld]\d+)$/;

/**
 * Each `id` in `root` that can't be one the renderer gives a heading: not
 * on a heading, or not made of what GitHub's rule keeps of a heading's
 * text, which is letters, marks, digits, `_` and `-`. What a browser's
 * parser makes of a heading with another inside it can leave an id on an
 * element whose text is elsewhere, so the text isn't compared here;
 * e2e/exportHeadingIds.spec.ts has that a document's own `id` is never
 * written.
 */
export function strayIds(root: ParentNode): string[] {
  return [...root.querySelectorAll("[id]")]
    .filter(
      (element) =>
        !/^h[1-6]$/.test(element.localName) ||
        !/^[\p{L}\p{M}\p{N}\p{Pc}-]+$/u.test(element.id),
    )
    .map((element) => `${element.localName}[id=${JSON.stringify(element.id)}]`);
}

/**
 * `page`, a whole exported page, parsed as a browser parses it and walked
 * by the safe-HTML check (e2e/htmlPage.ts, violationsIn): what in its body
 * is an element or an attribute the allowlist doesn't have, or a URL its
 * rules don't pass, besides the export's own (RENDERERS_OWN, and a local
 * image's source, which is `local`), and each `id` that isn't a heading's
 * own (strayIds); each class that isn't the export's; and its head, as its
 * elements' HTML, the stylesheet's text left out.
 */
export async function pageViolations(page: string, local: string) {
  const { violationsIn } = await import("./htmlPage.ts");
  const parsed = new DOMParser().parseFromString(page, "text/html");
  return {
    head: [...parsed.head.children].map((element) =>
      element.outerHTML.replace(/<style>[\s\S]*<\/style>/, "<style>"),
    ),
    body: [
      ...(await violationsIn(parsed.body, {
        extra: RENDERERS_OWN,
        localImage: (src) => src === local,
      })),
      ...strayIds(parsed.body),
    ],
    classes: [...parsed.body.querySelectorAll("[class]")]
      .flatMap((element) => [...element.classList])
      .filter((name) => !RENDERERS_CLASS.test(name)),
    bodyAttributes: [...parsed.body.attributes].map(({ name, value }) => `${name}=${value}`),
  };
}
