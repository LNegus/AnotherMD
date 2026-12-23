// Export's renderer: a tab's text in, a whole HTML page
// out, that looks like live preview with the cursor outside every block.
// It writes no file and changes no tab: Rust's `export_html` writes the
// page, print.ts prints it to PDF, and index.ts calls this from the app.
//
// The parts: frontMatter.ts takes a YAML block at the very top out of the
// text, and reads its title, markdown.ts reads the rest of
// the Markdown and writes the HTML, style.ts is the page's stylesheet,
// page.ts the paper it prints on, and
// src/editor/look.ts, behind the editor module's interface, gives live
// preview's own rules and highlights the code blocks as the editor does.
//
// The page is self-contained and inert: one <style>, no script, no
// stylesheet or font from elsewhere, and a Content-Security-Policy that
// allows no script. Nothing of the document's is written as HTML but what
// src/html/'s allowlist rebuilds from it (markdown.ts, "Raw HTML"), with
// no `style`, `class` or `id`. A heading's `id` is the renderer's own,
// made from the heading's text (markdown.ts, "Heading ids"), so a link to
// a heading reaches it. The only references out of the page are its
// images, Markdown's and HTML's.
//
// Nothing is dropped. Quotes and lists nested past the
// export's limit are kept as typed (markdown.ts, "Nesting"), and the
// render names the line where each such block starts (`typed`), for the
// status line to say (index.ts).
//
// Images. A page is returned in chunks, cut at each local image (one that
// src/images.ts's imageSource() calls local, from Markdown or from an
// `<img>` in the document's HTML): between chunk i and chunk
// i + 1 goes the value of that image's `src` attribute, and `images[i]` is
// the image's source as the document has it, which is what Rust takes to
// find the file (as `image_file` does for the editor). So there is one
// more chunk than there are images, and the webview never names a file.
// Any other Markdown image keeps its source as written, and the page's
// policy decides whether it loads, as the app's does: https: does, and
// http:, file: and the rest don't. An HTML image's other source is written
// only if it is https: (src/html/string.ts).
//
// Nothing here runs per keystroke: only when the user exports.
import { codeRuns } from "../editor/index.ts";
import { frontMatter } from "./frontMatter.ts";
import {
  codeText,
  drawnTag,
  type HtmlMeta,
  IMAGE_MARKS,
  isSource,
  markdownParser,
  metaOf,
  readHtml,
  type RenderEnv,
  typedLines,
  writePieces,
} from "./markdown.ts";
import type { Page } from "./page.ts";
import { exportStyles, type ExportTheme, ROOT } from "./style.ts";

export { exportStyles, type ExportTheme, ROOT as EXPORT_ROOT };

/** What an export is given besides the text. */
export interface ExportOptions {
  /**
   * The file's name without its extension. Empty for an untitled tab.
   * The page's title, unless the document's front matter has one
   * (frontMatter.ts).
   */
  title: string;
  /**
   * "auto" for both themes in the page, following the reader's light or
   * dark setting as the app's System choice does; or one of the two.
   */
  theme: ExportTheme;
  /** The paper's size and margins, for printing the page. */
  page: Page;
}

/** HTML cut at its local images. See "Images" above. */
export interface Chunked {
  /** One more than `images`. */
  chunks: string[];
  /** Each local image's source as the document has it, in order. */
  images: string[];
}

/** A rendered export, and what of the document it kept as typed. */
export interface Rendered extends Chunked {
  /**
   * The line, counted from 1 in the document, where each block nested
   * past the export's limit starts, which is kept as typed (markdown.ts,
   * "Nesting"), in order. Empty if there is none.
   */
  typed: number[];
}

/** The exported page's policy: no script, and images as the app's are. */
export const EXPORT_CSP =
  "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'";

/** The title of a tab with no file. */
const UNTITLED = "Untitled";

/** The language an HTML block or tag is highlighted as (codeLanguages.ts). */
const HTML = "html";

/** How a body is rendered, besides its text. */
export interface BodyOptions {
  /**
   * Every `details` open, whatever the document says: for the print view
   * (print.ts), since paper can't be clicked to open one. An HTML file
   * keeps each as the document has it.
   */
  openDetails?: boolean;
}

/**
 * The title of `text`'s export, a tab's Markdown: its front matter's
 * title (frontMatter.ts), or else `name`, the file's name without its
 * extension, or else Untitled for a tab with no file. The HTML page's
 * <title>, and the print view's, which a PDF takes as its own (print.ts).
 */
export function exportTitle(text: string, name: string): string {
  return frontMatter(text).title ?? (name || UNTITLED);
}

/**
 * `text`, a tab's Markdown, as the HTML that goes inside the page's root
 * element: the element with class EXPORT_ROOT that exportStyles()'s rules
 * are under, which in a whole page is the <body>. Its front matter is left
 * out. For the print view (print.ts), which shows it in the app's page
 * to print it.
 */
export async function renderBody(
  text: string,
  { openDetails = false }: BodyOptions = {},
): Promise<Rendered> {
  const md = markdownParser();
  const env: RenderEnv = { images: [], ids: new Map(), openDetails };
  const { body } = frontMatter(text);
  const tokens = md.parse(body, env);
  // What of the document's HTML is drawn, and what ends at its end.
  const closing = readHtml(tokens);
  // Highlighting waits for a language to load; writing can't. So each
  // code block, and each piece of raw HTML shown as its source, gets its
  // runs first.
  for (const token of tokens) {
    if (token.type === "fence")
      token.meta = { runs: await codeRuns(token.info, codeText(token)) };
    else if (token.type === "html_block") {
      const meta = metaOf(token);
      if (meta.pieces) {
        const sources: HtmlMeta["sources"] = [];
        for (const piece of meta.pieces)
          if (isSource(piece)) sources.push(await codeRuns(HTML, piece.text));
        token.meta = { ...meta, sources } satisfies HtmlMeta;
      } else
        token.meta = { ...meta, runs: await codeRuns(HTML, codeText(token)) } satisfies HtmlMeta;
    } else if (token.type === "inline")
      for (const child of token.children ?? [])
        if (child.type === "html_inline" && !drawnTag(child))
          child.meta = {
            ...metaOf(child),
            runs: await codeRuns(HTML, child.content),
          } satisfies HtmlMeta;
  }
  // The end tags of what is still open, which are never source.
  const html =
    md.renderer.render(tokens, md.options, env) + writePieces(closing, env, () => "");
  // The front matter's lines come before the body's. markdown-it counts
  // a line break as CommonMark does, and so does the editor.
  const offset = text.slice(0, text.length - body.length).match(LINE_BREAKS)?.length ?? 0;
  return {
    chunks: html.split(IMAGE_MARKS),
    images: env.images,
    typed: typedLines(tokens, offset),
  };
}

/** Every line break, as CommonMark has them: CR LF, CR or LF. */
const LINE_BREAKS = /\r\n?|\n/g;

/**
 * `text`, a tab's Markdown, as a whole HTML page, titled by its front
 * matter's title or else by `options.title`. What Rust's `export_html`
 * takes.
 */
export async function renderExport(
  text: string,
  options: ExportOptions,
): Promise<Rendered> {
  const { chunks, images, typed } = await renderBody(text);
  const escape = markdownParser().utils.escapeHtml;
  const scheme = options.theme === "auto" ? "light dark" : options.theme;
  const head = [
    "<!doctype html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="color-scheme" content="${scheme}">`,
    `<title>${escape(exportTitle(text, options.title))}</title>`,
    `<style>${exportStyles(options.theme, options.page)}</style>`,
    "</head>",
    `<body class="${ROOT}">`,
    "",
  ].join("\n");
  const page = [...chunks];
  page[0] = head + page[0];
  page[page.length - 1] += "</body>\n</html>\n";
  return { chunks: page, images, typed };
}

/**
 * `chunks` as one string, with `urls[i]` as the `src` of local image i:
 * what Rust does with the files it finds, for the print view (print.ts),
 * which has the URLs
 * the editor loads them from, and for the tests.
 */
export function joinChunks(chunks: readonly string[], urls: readonly string[]): string {
  if (chunks.length !== urls.length + 1)
    throw new Error(`export: ${chunks.length} chunks for ${urls.length} images`);
  const escape = markdownParser().utils.escapeHtml;
  return chunks.reduce((page, chunk, i) => page + escape(urls[i - 1]) + chunk);
}
