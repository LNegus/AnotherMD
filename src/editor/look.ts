// Live preview's look, for a page outside the editor: the
// exported HTML page (src/export/), which must look like live preview with
// the cursor outside every block, and highlight code blocks as it does.
//
// This file is in src/editor/ because what it reads is the engine's: live
// preview's own rules, the two highlight styles and the languages'
// parsers. Only src/editor/ may import the engine's packages
// (eslint.config.js). What it gives is plain data, with nothing of
// CodeMirror's in it, through index.ts:
// - previewLook: each construct's rule as live preview has it, read from
//   the theme objects livePreview/ makes its base theme of, so a value
//   changed there changes here. A rule that is no longer there throws when
//   this file loads, and every spec that mounts an editor fails.
// - syntaxRules() and markStyle(): a highlight style (theme.ts) as rules
//   with fixed class names, in its order, and what it gives markdown's own
//   marks (a heading, bold, a rule).
// - codeRuns(): a code block's text, cut into runs with those classes.
//
// Reuse check (2026-11-16; licences as published on npm):
// - @lezer/highlight 1.2.5 (MIT): highlightCode() walks a tree and gives
//   each piece of text its classes and each line break, which is codeRuns()
//   but for the lookup of the language. tagHighlighter() gives a tag's
//   class from a list of tags, as HighlightStyle.define() does with the
//   same list (@codemirror/language), so a token gets the classes here that
//   it gets in the editor, with names that don't change from run to run
//   (style-mod's are made up as modules load).
// - HighlightStyle's own `module` (style-mod) has the rules as CSS text,
//   but with `var()` values under generated class names, and the page
//   needs both styles at once, each under its own media query
//   (src/export/style.ts); HighlightStyle.specs, used here, is the list
//   both are made from.
// - classHighlighter (@lezer/highlight): fixed names for fewer tags than
//   the two styles tell apart (theme.ts, "Reuse check").
import { highlightCode, type Tag, tagHighlighter, tags as t } from "@lezer/highlight";

import { codeLanguage } from "./codeLanguages.ts";
import {
  blocksTheme,
  LINE_PADDING,
  QUOTE_INDENT,
  QUOTE_TEXT,
  RULE,
  RULE_COLOUR,
} from "./livePreview/blocks.ts";
import { codeTheme } from "./livePreview/code.ts";
import { GAP_CLASSES, gapsTheme } from "./livePreview/gaps.ts";
import { imagesTheme } from "./livePreview/images.ts";
import { inlineTheme } from "./livePreview/inline.ts";
import { tablesTheme } from "./livePreview/tables.ts";
import { DARK_SYNTAX, LIGHT_SYNTAX, TEXT, type Theme, type ThemeSpec } from "./theme.ts";

/** CSS declarations: each property, as CSS writes it, and its value. */
export type Declarations = Readonly<Record<string, string>>;

const cssName = (property: string) =>
  property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** A style object's own declarations (style-mod's camelCase), as CSS's. */
function declared(spec: object): Declarations {
  const out: Record<string, string> = {};
  for (const [property, value] of Object.entries(spec))
    if (typeof value === "string" || typeof value === "number")
      out[cssName(property)] = String(value);
  return out;
}

/** The declarations of `theme`'s rule for exactly `selector`. */
function rule(theme: ThemeSpec, selector: string): Declarations {
  const spec = (theme as Record<string, ThemeSpec[string] | undefined>)[selector];
  if (!spec) throw new Error(`look: live preview has no rule for "${selector}"`);
  return declared(spec);
}

/** One declaration of such a rule. */
function value(theme: ThemeSpec, selector: string, property: string): string {
  const found = rule(theme, selector)[property];
  if (found === undefined)
    throw new Error(`look: "${selector}" has no ${property}`);
  return found;
}

/**
 * Live preview's look: what each construct's rule declares, by the
 * construct. Colours are the theme's custom properties, as `var(--md-…)`
 * (src/themes.css).
 */
export const previewLook = {
  /**
   * The text: the editor's font, size and line height (theme.ts, TEXT),
   * at the size it has with no text size setting, which never reaches an
   * export.
   */
  text: declared(TEXT),
  /**
   * A line's padding in px (theme.ts, `.cm-line`): a code block's
   * background reaches that far past its text on each side.
   */
  linePadding: { left: LINE_PADDING, right: LINE_PADDING },
  /**
   * The space between blocks (gaps.ts), as tall as a blank line between
   * them is drawn: under a block, and under a Heading 1; under a heading 2
   * to 6; and above a heading. In `em` of the text.
   */
  gaps: {
    under: value(gapsTheme, `.cm-line.${GAP_CLASSES.under}`, "height"),
    underHeading: value(gapsTheme, `.cm-line.${GAP_CLASSES.underHeading}`, "height"),
    aboveHeading: value(gapsTheme, `.cm-line.${GAP_CLASSES.aboveHeading}`, "height"),
  },
  /** The base theme's tab size (`.cm-content`). */
  tabSize: "4",
  /** h1 to h6: their sizes. */
  headings: [1, 2, 3, 4, 5, 6].map((level) => rule(inlineTheme, `.cm-lp-h${level}`)),
  inlineCode: rule(inlineTheme, ".cm-lp-code"),
  /** A link's text; `linkInside` is for everything inside it. */
  link: {
    ...rule(inlineTheme, ".cm-lp-link, .cm-lp-link *"),
    ...rule(inlineTheme, ".cm-lp-link"),
  } as Declarations,
  linkInside: rule(inlineTheme, ".cm-lp-link, .cm-lp-link *"),
  /** A bullet or a number. */
  listMarker: rule(blocksTheme, ".cm-lp-list-mark, .cm-lp-bullet"),
  /** A task's checkbox. Its `cursor` is for clicking, which a page hasn't. */
  taskBox: rule(blocksTheme, ".cm-lp-task"),
  /** The gap between a task's box and its words. */
  taskGap: value(blocksTheme, ".cm-lp-task-gap", "padding-right"),
  /** A done task's box, its tick, and its text. */
  taskBoxChecked: rule(blocksTheme, ".cm-lp-task:checked"),
  taskTick: rule(blocksTheme, ".cm-lp-task:checked::after"),
  taskDone: rule(blocksTheme, ".cm-lp-task-done"),
  /**
   * A quote's rule, in px, how far each level indents, and its colour;
   * and its text's look.
   */
  quote: { rule: RULE, indent: QUOTE_INDENT, colour: RULE_COLOUR },
  quoteText: declared(QUOTE_TEXT),
  /** A code block's lines. */
  codeBlock: rule(codeTheme, ".cm-lp-codeblock"),
  codeBlockRadius: value(codeTheme, ".cm-lp-codeblock-first", "border-top-left-radius"),
  /** A fence line off the block being edited: the block's padding. */
  fenceHeight: value(codeTheme, ".cm-lp-codeblock.cm-lp-fence", "height"),
  table: rule(tablesTheme, ".cm-lp-table table"),
  cell: rule(tablesTheme, ".cm-lp-table th, .cm-lp-table td"),
  headerCell: rule(tablesTheme, ".cm-lp-table th"),
  cellCentred: rule(tablesTheme, ".cm-lp-table .cm-lp-table-center"),
  cellRight: rule(tablesTheme, ".cm-lp-table .cm-lp-table-right"),
  image: rule(imagesTheme, ".cm-lp-image img"),
};

const STYLES = { light: LIGHT_SYNTAX, dark: DARK_SYNTAX };

/** A rule of a highlight style: its class here, and what it declares. */
export interface SyntaxRule {
  className: string;
  declarations: Declarations;
}

/** The class of rule `index` of `theme`'s highlight style. */
const syntaxClass = (theme: Theme, index: number) => `${theme[0]}${index}`;

/** What a rule of a highlight style declares: all of it but its tag. */
function styleOf(spec: (typeof LIGHT_SYNTAX.specs)[number]): Declarations {
  return declared(
    Object.fromEntries(Object.entries(spec).filter(([name]) => name !== "tag")),
  );
}

/**
 * `theme`'s highlight style as rules, in its order, which decides between
 * two that apply to one token (theme.ts, "The highlight styles"). The class
 * names are short, `l0`, `l1`, … for light and `d0`, … for dark: every
 * token of a code block carries them.
 */
export function syntaxRules(theme: Theme): SyntaxRule[] {
  return STYLES[theme].specs.map((spec, index) => ({
    className: syntaxClass(theme, index),
    declarations: styleOf(spec),
  }));
}

/**
 * Both styles' highlighters, light's first: a token gets a class of each,
 * and the page's stylesheet has one style's rules apply at a time.
 */
const THEMES = ["light", "dark"] as const;
const HIGHLIGHTERS = THEMES.map((theme) =>
  tagHighlighter(
    STYLES[theme].specs.map((spec, index) => ({
      tag: spec.tag,
      class: syntaxClass(theme, index),
    })),
  ),
);

/**
 * Markdown's own marks that a highlight style may style, by the tags
 * @lezer/markdown gives them.
 */
const MARKS = {
  heading: t.heading1,
  /** A Heading 2, whose weight is its own (theme.ts, HEADING_2_WEIGHT). */
  heading2: t.heading2,
  strong: t.strong,
  emphasis: t.emphasis,
  strikethrough: t.strikethrough,
  /** A thematic break's `---` (HorizontalRule). */
  rule: t.contentSeparator,
  /**
   * An ordered list's number (ListMark). Live preview draws a bullet list's
   * mark as a bullet of its own, in previewLook.listMarker's colour, but
   * leaves a number as the text it is, with the style's colour if it gives
   * one.
   */
  listNumber: t.processingInstruction,
} satisfies Record<string, Tag>;

/** One of markdown's own marks. */
export type Mark = keyof typeof MARKS;

/**
 * What `theme`'s highlight style gives `mark`'s text in a line of live
 * preview: a heading is underlined in light and coloured in dark. Empty if
 * it gives it nothing.
 */
export function markStyle(theme: Theme, mark: Mark): Declarations {
  const classes = HIGHLIGHTERS[THEMES.indexOf(theme)].style([MARKS[mark]]);
  const names = new Set(classes?.split(" "));
  return Object.assign(
    {},
    ...syntaxRules(theme)
      .filter((rule) => names.has(rule.className))
      .map((rule) => rule.declarations),
  ) as Declarations;
}

/**
 * A piece of a code block's text, and its classes (syntaxRules()), space
 * separated; "" for plain text. A line break is a run of its own, `\n`.
 */
export interface CodeRun {
  text: string;
  classes: string;
}

/**
 * `code` as live preview highlights a fenced code block whose info string
 * is `info`: parsed by the language its first word names
 * (codeLanguages.ts, loaded if it isn't yet), and cut into runs. Null if
 * it names no language, or the language doesn't load: the block is plain,
 * as live preview draws it then.
 */
export async function codeRuns(info: string, code: string): Promise<CodeRun[] | null> {
  // As lang-markdown reads an info string (getCodeParser).
  const name = /\S*/.exec(info)?.[0] ?? "";
  const description = name ? codeLanguage(name) : null;
  if (!description) return null;
  let support = description.support;
  if (!support) {
    try {
      support = await description.load();
    } catch {
      return null;
    }
  }
  const runs: CodeRun[] = [];
  highlightCode(
    code,
    support.language.parser.parse(code),
    HIGHLIGHTERS,
    (text, classes) => runs.push({ text, classes }),
    () => runs.push({ text: "\n", classes: "" }),
  );
  return runs;
}
