// The exported page's stylesheet: live preview's look, with
// the cursor outside every block, for the HTML render.ts writes, and the
// print rules a PDF needs.
//
// Where the values come from. Nothing here names a colour, a size or a
// spacing of live preview's:
// - Each construct's rule is live preview's own, as src/editor/look.ts
//   reads it from the editor's theme objects (previewLook).
// - Each colour is one of the theme's custom properties, `var(--md-…)`,
//   and the page gives them the values src/themes.css has, read from that
//   file's text: only the ones the page uses, under the same names.
// - Bold, italic, a heading's underline or colour and a rule's colour are
//   what the theme's highlight style gives those marks in a line of live
//   preview (markStyle()), and a code block's tokens get its rules
//   (syntaxRules()).
// - A document's HTML: each element with no Markdown
//   twin looks as live preview draws it, by src/html/look.ts's rules
//   (htmlLook), and each with one looks like its twin: `b` like `strong`,
//   `i` like `em`, `strike` and `del` like `s`, a `pre` like a code block,
//   and headings, paragraphs, lists, quotes, tables, links and images by
//   the same rules as Markdown's, which name the elements. The `align`,
//   `width` and `height` the allowlist keeps are the browser's to draw,
//   and the rules here leave them to it where a rule of live preview's
//   would hide them.
// What is this file's own: the page's width and padding, the spacing
// between blocks (in live preview a blank line of the source, drawn as the
// gap between its blocks, src/editor/livePreview/gaps.ts; here the same
// gaps as margins, which collapse as the gaps are chosen), lists (live preview keeps the markers and the
// indentation as typed; here they are HTML lists with the same markers,
// each in its item's first line, and the indentation as typed, as nearly
// as a page can tell: see structure()), math's white space (live preview
// shows math as typed, in the text's own font and colour, so all it needs
// here is its spaces and line breaks kept), and the print rules.
//
// Scope. Every rule is under one root class, ROOT, which the page's
// <body> has, so the print view (print.ts) can put the same body in an
// element with that class
// inside the app's page, and adopt this stylesheet there, without either
// page's rules reaching the other. Two at-rules can't be scoped, `@page`
// and `@counter-style`: the second has a name of its own.
//
// Themes. A theme is a block of rules: its values for the properties, and
// its highlight style's rules. The two styles differ in which tokens they
// tell apart, not only in colour (src/editor/theme.ts), so one's rules must
// not apply in the other's theme, and each block is whole:
// - "light" has the light block alone;
// - "dark" has the dark block on a screen and the light one in print;
// - "auto" has the light block in print and where the reader's setting is
//   light, and the dark one on a screen where it is dark: the app's System
//   choice.
// Print is always light: paper is white.
import themes from "../themes.css?raw";

import {
  type Declarations,
  markStyle,
  previewLook as look,
  syntaxRules,
  type Theme,
} from "../editor/index.ts";
import { lookCSS } from "../html/index.ts";
import { DEFAULT_PAGE, type Page, PAGE_MARGINS, PAGE_SIZES, textArea } from "./page.ts";

/** An export's theme: one of the app's, or the reader's own setting. */
export type ExportTheme = "auto" | Theme;

/** The class of the element every rule is under. */
export const ROOT = "md-export";

/**
 * The classes render.ts gives elements, besides the highlight styles'
 * (syntaxRules()).
 */
export const CLASSES = {
  /** A code block's <pre>, fenced or indented, and an indented one's. */
  code: "md-code",
  indented: "md-indented",
  /** An HTML block's <pre>: its source, as text. */
  html: "md-html",
  /** Math, kept as typed: a span's <span>, and a block's <pre>. */
  math: "md-math",
  /** A block nested past the export's limit, kept as typed: a <p>. */
  typed: "md-typed",
  /** A table cell's alignment; left has none. */
  center: "md-center",
  right: "md-right",
  /** A table too wide for a page however its lines wrap (FIT). */
  wide: "md-wide",
  /** A done task's text, after its box. */
  done: "md-done",
  /** A task's list item, which has its box and no bullet. */
  task: "md-task",
  /** An ordered list numbered `1)`. */
  paren: "md-paren",
  /** An ordered list whose longest number has this many digits, from 2. */
  digits: (count: number) => `md-digits-${count}`,
} as const;

/**
 * What a table must fit, in characters of the page's font: about the
 * text's width on the narrowest page, A4 at Normal margins, 159 mm, which
 * holds about 75 characters of a table's text in the system's UI font
 * (16 px, a table's 0.92 em of it, at about half an em a character), less
 * a line's own padding; and what each column adds to its text, a cell's
 * padding. A table fits if every column can be as wide as its longest
 * word. One that can't gets CLASSES.wide.
 */
export const FIT = { width: 75, column: 3.5 };

/** The most digits a list's numbers get a class for. CommonMark's is 9. */
export const MAX_DIGITS = 9;

/**
 * The text's width: what an A4 page holds at Normal margins (the default
 * page), so a line breaks where the PDF's does.
 */
const WIDTH = `${Math.round(textArea(DEFAULT_PAGE).width * 100) / 100}mm`;
/**
 * Around the text, in px: the app's own padding around the editor
 * (`.editor-host` in src/index.css: 12 px above, 36 px below and 2 px at
 * the sides), plus the 4 px CodeMirror's content has above and below. A
 * line's own padding is added to the sides.
 */
const PADDING = { x: 2, top: 16, bottom: 40 };

const R = `.${ROOT}`;
const COUNTER = `${ROOT}-paren`;

/** `declarations` as a rule for `selector`; nothing if there are none. */
function css(selector: string, declarations: Declarations): string {
  const body = Object.entries(declarations)
    .map(([property, value]) => `${property}:${value}`)
    .join(";");
  return body ? `${selector}{${body}}` : "";
}

/** `selectors`, each under the root. */
const under = (...selectors: string[]) =>
  selectors.map((selector) => `${R} ${selector}`).join(",");

const HEADINGS = [1, 2, 3, 4, 5, 6].map((level) => `h${level}`);

/**
 * The elements of a document's HTML that stand as blocks of their own
 * with no Markdown twin to give them the blank line around a block.
 */
const HTML_BLOCKS = ["div", "details", "dl", "figure"];

/** The values of `align` the allowlist keeps (src/html/allowlist.ts). */
const ALIGNS = ["left", "center", "right", "justify"];

/** `n` em, to four places. */
const em = (n: number) => `${Math.round(n * 10000) / 10000}em`;

/**
 * A list item whose marker, `characters` typed, hangs back from what else
 * it holds by that many spaces, each half a `ch` (see structure()).
 */
function hanging(characters: number): Declarations {
  const indent = `${characters / 2}ch`;
  return { "padding-left": indent, "text-indent": `-${indent}` };
}

/** The rules that are the same in every theme. */
function structure(): string {
  const line = Number(look.text["line-height"]);
  /**
   * One of live preview's gaps (look.gaps, in em of the text), as a
   * margin of a block whose text is `size` em of the page's (a code
   * block's, a table's, a heading's): in its own em.
   */
  const gapIn = (gap: string, size = "1em") => em(parseFloat(gap) / parseFloat(size));
  const gap = look.gaps.under;
  /** A block's margins: nothing above it, and a gap under it. */
  const block = (size?: string) => ({ margin: `0 0 ${gapIn(gap, size)}` });
  const { left, right } = look.linePadding;
  // A page's checkbox isn't clicked: live preview's cursor isn't for it.
  const taskBox = Object.fromEntries(
    Object.entries(look.taskBox).filter(([property]) => property !== "cursor"),
  );
  // An image's height follows its width, unless the document's HTML gives
  // it one.
  const { height: imageHeight, ...image } = look.image;
  return [
    // The looks of the document's HTML elements with no Markdown twin
    // (src/html/look.ts). First, so that where one of them has a twin's
    // rule here too (`hr`), the twin's wins.
    lookCSS(R),
    css(R, {
      "box-sizing": "content-box",
      "max-width": WIDTH,
      margin: "0 auto",
      padding: `${PADDING.top}px ${PADDING.x + right}px ${PADDING.bottom}px ${PADDING.x + left}px`,
      "background-color": "var(--anothermd-bg)",
      color: "var(--anothermd-text)",
      ...look.text,
      "tab-size": look.tabSize,
      "overflow-wrap": "anywhere",
      "-webkit-text-size-adjust": "100%",
      "text-size-adjust": "100%",
      "-webkit-print-color-adjust": "exact",
      "print-color-adjust": "exact",
    }),
    // The gaps between blocks, as live preview draws the blank lines
    // between them (gaps.ts): a block leaves a gap under it, and a heading
    // wants a larger one above it. Margins collapse, the larger of the two
    // winning, as live preview chooses a gap, and a block inside another (a
    // quote's paragraph, a loose item's) adds nothing to its container's.
    // A heading first in a container has nothing above it, as live
    // preview's gap before the container is the container's; and this
    // takes the last block's gap off the bottom, however deep inside
    // others that block is.
    css(`${R}::after`, { content: '""', display: "block", "margin-top": `-${gap}` }),
    css(under("p", "ul", "ol", "blockquote"), block()),
    // An HTML block's element that no Markdown block has is apart from its
    // neighbours by the same gap, as in live preview, where the blank
    // lines around the block show: where it is a block of the document, of
    // a quote or of a list item. Inside another element, it keeps the
    // look's own spacing.
    css(
      ["", "blockquote", "li"]
        .flatMap((parent) => HTML_BLOCKS.map((name) => `${R} ${parent}>${name}`))
        .join(","),
      block(),
    ),
    // A heading's line is its own size; the gaps around it aren't.
    ...look.headings.map((heading, i) =>
      css(under(HEADINGS[i]), {
        ...heading,
        margin: `${gapIn(look.gaps.aboveHeading, heading["font-size"])} 0 ${gapIn(
          i === 0 ? gap : look.gaps.underHeading,
          heading["font-size"],
        )}`,
      }),
    ),
    css(under(...HEADINGS.map((heading) => `${heading}:first-child`)), { "margin-top": "0" }),
    // Lists. Each item's marker is in its first line, as live preview has
    // a bullet and a space, or a number, a full stop and a space, before
    // the text, in the text's font: the text starts where live preview's
    // does. Live preview indents what is in an item past its first line,
    // a nested list or a second paragraph, by the spaces typed before it,
    // which are as many as the marker's characters (two for a bullet's
    // `- `, three for `1. `), so an item's first line hangs back that far
    // from the rest of it. A page can't measure a space, but in the
    // system's UI font one is about half a digit (`ch`) wide: within
    // 0.01 px in DejaVu Sans and 0.1 px in Segoe UI at 16 px.
    css(under("ul", "ol"), { "padding-left": "0", "list-style-position": "inside" }),
    css(under("ul"), { "list-style-type": '"• "' }),
    css(under("ul>li"), hanging(2)),
    // A task shows its box and no bullet, as in live preview.
    css(under(`ul>li.${CLASSES.task}`), { "list-style-type": "none" }),
    css(under("ol>li"), hanging(3)),
    ...Array.from({ length: MAX_DIGITS - 1 }, (_, i) =>
      css(under(`ol.${CLASSES.digits(i + 2)}>li`), hanging(i + 4)),
    ),
    // What is in an item doesn't hang, but an item's first paragraph,
    // which holds its marker.
    css(under("li>*"), { "text-indent": "0" }),
    css(under("li>p:first-child"), { "text-indent": "inherit" }),
    css(under(`ol.${CLASSES.paren}`), { "list-style-type": COUNTER }),
    `@counter-style ${COUNTER}{system:extends decimal;suffix:") "}`,
    css(under("li>ul", "li>ol"), { "margin-top": "0", "margin-bottom": "0" }),
    css(under("li::marker"), look.listMarker),
    // A task's checkbox shows the document and changes nothing. A done
    // task's text is in an element of its own (CLASSES.done), as it is in
    // live preview.
    css(under('input[type="checkbox"]'), {
      ...taskBox,
      "margin-right": look.taskGap,
      "pointer-events": "none",
    }),
    css(under('input[type="checkbox"]:checked'), look.taskBoxChecked),
    css(under('input[type="checkbox"]:checked::after'), look.taskTick),
    css(under(`.${CLASSES.done}`), look.taskDone),
    css(under("blockquote"), {
      "padding-left": `${look.quote.indent - look.quote.rule}px`,
      "border-left": `${look.quote.rule}px solid ${look.quote.colour}`,
      ...look.quoteText,
    }),
    css(under("code", "pre"), { "font-family": "inherit", "font-size": "inherit" }),
    css(under("code"), look.inlineCode),
    // Long lines wrap, as the editor's do (EditorView.lineWrapping). Math
    // keeps its white space too, a span's included: it is shown as typed,
    // so its lines stay lines, as in live preview. So does a block nested
    // past the export's limit (markdown.ts, "Nesting").
    css(under("pre", `.${CLASSES.math}`, `.${CLASSES.typed}`), {
      "white-space": "break-spaces",
      "word-break": "break-word",
    }),
    // A code block's `code` is its text, not inline code.
    css(under("pre code"), {
      "font-family": "inherit",
      "font-size": "inherit",
      padding: "0",
      "border-radius": "0",
      "background-color": "transparent",
    }),
    // A code block: its background reaches as far as a line's own padding
    // on each side, and as far above and below as live preview's strips
    // where it draws the fences. A document's HTML `pre` is one too: the
    // renderer's own each have a class, and a document's never has.
    css(under(`pre.${CLASSES.code}`, "pre:not([class])"), {
      margin: `0 -${right}px ${gapIn(gap, look.codeBlock["font-size"])} -${left}px`,
      padding: `${look.fenceHeight} ${right}px ${look.fenceHeight} ${left}px`,
      "border-radius": look.codeBlockRadius,
      ...look.codeBlock,
    }),
    // An indented one has no fences, and keeps its four columns.
    css(under(`pre.${CLASSES.indented}`), {
      padding: `0 ${right}px 0 calc(${left}px + 4ch)`,
    }),
    css(under("a"), look.link),
    css(under("a *"), look.linkInside),
    css(under("img"), image),
    css(under("img:not([height])"), imageHeight === undefined ? {} : { height: imageHeight }),
    css(under("table"), { ...look.table, ...block(look.table["font-size"]) }),
    // A table of the document's HTML centred by its `align`, as a browser
    // centres one: the margin above would undo it.
    css(under('table[align="center"]'), { "margin-left": "auto", "margin-right": "auto" }),
    // A cell's lines wrap between words, and a column is never narrower
    // than its longest word: with the page's `anywhere`, a browser sizes a
    // column as if every letter could go on a line of its own, and gives a
    // short column next to a long one a letter's width.
    css(under("th", "td"), { ...look.cell, "overflow-wrap": "break-word" }),
    // Where the longest words don't fit side by side, the columns share
    // the width evenly instead, and the words break.
    css(under(`table.${CLASSES.wide}`), { "table-layout": "fixed", width: "100%" }),
    css(under("th"), look.headerCell),
    css(under(`.${CLASSES.center}`), look.cellCentred),
    css(under(`.${CLASSES.right}`), look.cellRight),
    // A cell of the document's HTML aligned by its `align`, which the
    // cells' own `text-align` would undo.
    ...ALIGNS.map((align) =>
      css(under(`th[align="${align}"]`, `td[align="${align}"]`), { "text-align": align }),
    ),
    // A thematic break: a line across the page where live preview shows
    // the `---`, in the middle of that line's height, in the colour of the
    // text unless the theme's highlight style gives the `---` one. The line
    // is a background, so the block is one line high like any other, and
    // its margins collapse with its neighbours' as theirs do.
    css(under("hr"), {
      height: em(line),
      ...block(),
      border: "0",
      color: "inherit",
      background: "linear-gradient(currentColor,currentColor) center/100% 1px no-repeat",
    }),
  ].join("");
}

/** The declarations of src/themes.css's blocks for `theme`. */
function themeValues(theme: Theme): Map<string, string> {
  const values = new Map<string, string>();
  const text = themes.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.includes(`[data-theme="${theme}"]`)) continue;
    for (const declaration of body.split(";")) {
      const colon = declaration.indexOf(":");
      if (colon > 0)
        values.set(
          declaration.slice(0, colon).trim(),
          declaration.slice(colon + 1).trim(),
        );
    }
  }
  return values;
}

/**
 * A theme's block: its `color-scheme` and its value for each property that
 * `shared`, the rules for every theme, or its own rules read, then what
 * its highlight style gives markdown's own marks, and that style's rules.
 */
function themeBlock(theme: Theme, shared: string): string {
  const rules = [
    css(under(...HEADINGS), markStyle(theme, "heading")),
    css(under("h2"), markStyle(theme, "heading2")),
    css(under("strong", "b"), markStyle(theme, "strong")),
    css(under("em", "i"), markStyle(theme, "emphasis")),
    css(under("s", "strike", "del"), markStyle(theme, "strikethrough")),
    css(under("hr"), markStyle(theme, "rule")),
    css(under("ol>li::marker"), markStyle(theme, "listNumber")),
    ...syntaxRules(theme).map((rule) =>
      css(under(`.${rule.className}`), rule.declarations),
    ),
  ].join("");
  const values = themeValues(theme);
  const read = (name: string) => {
    const found = values.get(name);
    if (found === undefined)
      throw new Error(`export: src/themes.css gives ${theme} no ${name}`);
    return found;
  };
  const properties: Record<string, string> = {
    "color-scheme": read("color-scheme"),
  };
  for (const [, name] of (shared + rules).matchAll(/var\((--[\w-]+)\)/g))
    properties[name] = read(name);
  return css(R, properties) + rules;
}

/** `n` mm, to two places. */
const mm = (n: number) => `${Math.round(n * 100) / 100}mm`;

/** The page's size and margins, and the rules for print alone. */
function printRules(page: Page): string {
  const { width, height } = PAGE_SIZES[page.size];
  const { left, right } = look.linePadding;
  const avoid = (side: "after" | "inside") => ({
    [`page-break-${side}`]: "avoid",
    [`break-${side}`]: "avoid",
  });
  return (
    `@page{size:${mm(width)} ${mm(height)};margin:${mm(PAGE_MARGINS[page.margins])}}` +
    "@media print{" +
    [
      // The page's margins are the paper's. What is kept is a line's own
      // padding, so a code block's background stays on the page.
      css(R, { "max-width": "none", padding: `0 ${right}px 0 ${left}px` }),
      // A heading stays with what follows it.
      css(under(...HEADINGS), avoid("after")),
      // Nothing breaks inside an image, a table row, a quote or a code
      // block. One taller than a page has to break: a code block does
      // between two of its lines.
      css(under("img", "tr", "blockquote", "pre"), avoid("inside")),
      // A table's header row comes again on each page the table reaches.
      css(under("thead"), { display: "table-header-group" }),
      // An image is no wider than the page (live preview's own rule), and
      // no taller than the page inside its margins.
      css(under("img"), { "max-height": `calc(${mm(textArea(page).height)} - 1px)` }),
    ].join("") +
    "}"
  );
}

/**
 * The stylesheet of a page exported in `theme`, laid out for `page` when
 * printed: for the page's one <style> (render.ts), or to adopt in the app's
 * page, with the body in an element of class ROOT (print.ts).
 */
export function exportStyles(theme: ExportTheme, page: Page): string {
  const shared = structure();
  const light = themeBlock("light", shared);
  const dark = themeBlock("dark", shared);
  const themed =
    theme === "light"
      ? light
      : theme === "dark"
        ? `@media screen{${dark}}@media print{${light}}`
        : `@media print,(prefers-color-scheme:light){${light}}` +
          `@media screen and (prefers-color-scheme:dark){${dark}}`;
  return shared + themed + printRules(page);
}
