// The editor's theme.
//
// Every colour the editor draws in is a custom property, `--md-…`, whose
// values the page's theme gives (src/themes.css, one set per theme, on
// `:root[data-theme=…]`). Custom properties inherit into the editor's shadow
// root, so the rules here, which stay in the constructed stylesheet style-mod
// adopts there and the desktop CSP doesn't block (codemirror.ts, "Styles and
// the CSP"), name no colour themselves: the editor changes colour when the
// page's `data-theme` does, and a new theme needs no colour here. This file imports the values, so every page that mounts the
// editor has them: the app, the test harness and the benchmarks.
//
// What is here:
// - EDITOR: the text and its background, its font and line height, a
//   line's padding (LINE_PADDING), the focus outline (none), the caret,
//   the line the caret is on, the selection and special characters. Each rule has the selector of the CodeMirror base
//   theme's rule it takes the place of (`&light …` and `&dark …` in
//   @codemirror/view's baseTheme, which become `.<light or dark id> …`),
//   so it has the same specificity and, as a theme, comes later.
// - TEXT and TEXT_SIZE: the text's look, chosen on 2026-11-26:
//   the system's UI font, 16 px, on lines 1.75 high. The size is a base
//   theme's, below every theme, so the text size setting's theme
//   (codemirror.ts, "Spell check and the text size") takes its place.
//   look.ts gives the same values to the export.
// - The caret's line (highlightActiveLine(), @codemirror/view): a wash
//   over the editor's background, not a colour of its own, since
//   CodeMirror draws the selection below the lines, and it would hide it.
// - LIGHT_SYNTAX and DARK_SYNTAX: the highlight styles, for markdown's own
//   tokens on a line being edited and for code blocks. See "The highlight
//   styles".
// - Live preview's own rules (livePreview/) use the properties the same way.
// - themeExtension() and themeChange(): whether the theme is dark, which the
//   app says with setTheme() (codemirror.ts). That picks the highlight
//   style, and sets CodeMirror's `darkTheme` facet, for anything that asks
//   it. Both are in a Compartment, so changing it is a transaction with no
//   changes and no selection: the document, the selection, the undo history
//   and the scroll position stay as they were, and the editor isn't mounted
//   again. CodeMirror's highlighter rebuilds the drawn lines' marks for the
//   new style (@codemirror/language, TreeHighlighter, on a highlighter
//   change). No colour is chosen by it: each comes from the page's theme.
//
// The highlight styles. At first the light theme used CodeMirror's default
// style (@codemirror/language, defaultHighlightStyle) and the dark one One
// Dark's (@codemirror/theme-one-dark, oneDarkHighlightStyle). LIGHT_SYNTAX
// and DARK_SYNTAX are those two, rule for rule and in the same order, with
// each colour a property (`--md-syntax-…`) and each rule for several tags
// split into one per tag, so a theme can tell them apart. A light theme
// gets the first and a dark one the second, in the Compartment.
//
// The look chosen on 2026-11-26 changed three things in them: a heading is
// bold and no longer underlined in light (its colour in dark is a property,
// now the text's); a link's syntax is no longer underlined in either (live
// preview underlines a link's text itself); and markdown's own marks
// (`processingInstruction`: `#`, `**`, `[`, `](`, `>` and the rest) are
// plain, muted text in both, neither bold, italic nor struck through by
// what they mark. So light has a rule for them, which One Dark already had,
// after the rules for headings, emphasis and strikethrough, as in One Dark,
// so it takes their place on a mark. It comes before every other colour but
// `meta`'s: a mark in a Rust attribute, say, which no language here makes,
// would take its colour from it.
//
// A later change (2026-12-07) made one more, in both: a Heading 2's
// weight is 650 (HEADING_2_WEIGHT), between semibold and bold,
// where the font has it (Segoe UI Variable), and bold where it hasn't. It
// is a rule for its tag after the heading's, which @lezer/highlight
// prefers for a Heading 2's text as the more specific; a strong span
// inside one still takes the strong rule, which comes after it.
//
// Not one style for both, which was tried first: a rule for every tag
// either styles, in one order. The two can't be merged and still draw what
// they drew (light and dark had to look as before). A
// token has a class for each tag on it and on the nodes around it, a link's
// URL in a heading has three, and its colour is the last of those rules'
// in the stylesheet. The default style puts `meta`, `link` and `heading`
// first, so a token inside one keeps its own colour; One Dark puts them in
// the middle, so some keep theirs and some take the outer one. One order
// gave the Rust attribute in bench/feature.md other colours in light, and
// differed from one of the two for 4,115 of 42,730 tag combinations. So a
// light theme colours the tags the default style tells apart, and a dark
// one those One Dark does; telling more apart takes a rule here, placed
// where it changes nothing else. e2e/themeVariables.spec.ts checks both
// styles against the two they came from, but for the changes above, for
// every tag, alone and inside a heading, a link, emphasis, a strikethrough
// or a Rust attribute.
//
// Reuse check (2026-11-09 and 2026-11-12; licences as
// published on npm):
// - @codemirror/theme-one-dark 6.1.3 (MIT). Its colours are the dark
//   theme's values in src/themes.css, and its highlight style's rules and
//   order are DARK_SYNTAX's. Not used: its editor theme (oneDarkTheme). On its
//   background, #282c34, the highlight style's heading colour, #e06c75,
//   reaches 4.38:1, under WCAG AA's 4.5:1 for text. So dark uses One Dark's
//   darker background, #21252b (`color.darkBackground`), where it reaches
//   4.82:1. The package is a dev dependency: only the spec
//   above imports it, to compare against.
// - @codemirror/language: HighlightStyle and syntaxHighlighting, with
//   `var()` values. @lezer/highlight's classHighlighter gives fixed class
//   names instead (`tok-keyword`), but for fewer tags than the two styles
//   tell apart (no `self`, `annotation`, `function(variableName)` or
//   `constant(name)`), so it can't reproduce them.
// - @codemirror/view: `EditorView.theme` and the `darkTheme` facet.
//   @codemirror/state: Compartment.
// - A CodeMirror 6 theme package that takes its colours from custom
//   properties: none found. thememirror (MIT; source/create-theme.ts) builds
//   an EditorView.theme and a HighlightStyle per theme from a list of
//   colours in JavaScript, so a theme is code there.
// - MarkText's packages/desktop (HEAD on 2026-11-12): each of its themes is
//   a stylesheet of custom properties on `:root`
//   (src/renderer/src/assets/themes/one-dark.theme.css: `--themeColor`,
//   `--editorColor`, `--editorBgColor`), which its own rules for Muya's and
//   CodeMirror 5's DOM read. The idea is the one used here; the properties
//   and the rules are for another editor.
//
// Reuse check for the look (2026-11-26): the caret's line is
// @codemirror/view's own highlightActiveLine(); the fonts are the
// system's, named in src/themes.css, so nothing is bundled or added.
// MarkText's packages/desktop (MIT; 95a14e5) sets its editor's font and
// line height from preferences (`editorFontFamily`, `lineHeight`) as
// custom properties on Muya's area, as here, for another engine.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, type Extension } from "@codemirror/state";
import { EditorView, highlightActiveLine } from "@codemirror/view";
import { type Tag, tags as t } from "@lezer/highlight";
import "../themes.css";

/** The editor's two themes. */
export type Theme = "light" | "dark";

/** A base theme's rules: what EditorView.baseTheme takes. */
export type ThemeSpec = Parameters<typeof EditorView.baseTheme>[0];

/** A Heading 2's weight: see "The highlight styles". */
export const HEADING_2_WEIGHT = "650";

/** The text's size in px, with no text size setting (src/settings.ts). */
export const TEXT_SIZE = 16;

/**
 * The text's font and line height, in place of CodeMirror's base theme's
 * (`.cm-scroller`: monospace, 1.4), and its size (TEXT_SIZE). Code has a
 * font of its own (`--anothermd-code-font`, livePreview/).
 */
export const TEXT = {
  fontFamily: "var(--anothermd-font)",
  fontSize: `${TEXT_SIZE}px`,
  lineHeight: "1.75",
} as const;

/**
 * A line's padding on each side, in px, in place of the base theme's 6 on
 * the left and 2 on the right: the app's look since 2026-12-07, whose caret
 * line's background reaches 10 px past the text on each side. So does a
 * code block's, and a table and a drawn HTML block line up with the text by
 * it (livePreview/).
 */
export const LINE_PADDING = 10;

/** The editor's own colours, and its font. See the top of this file. */
const EDITOR = EditorView.theme({
  "&": {
    color: "var(--anothermd-text)",
    backgroundColor: "var(--anothermd-bg)",
  },
  ".cm-scroller": { fontFamily: TEXT.fontFamily, lineHeight: TEXT.lineHeight },
  ".cm-line": { padding: `0 ${LINE_PADDING}px` },
  // No outline around a focused editor, which the base theme draws: the
  // caret shows where the focus is, and the selection changes colour when
  // it leaves.
  "&.cm-focused": { outline: "none" },
  ".cm-content": { caretColor: "var(--anothermd-caret)" },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--anothermd-caret)",
  },
  // The caret line: rounded, but in a code block, whose lines
  // are one block with its own corners (livePreview/code.ts).
  ".cm-activeLine": { backgroundColor: "var(--anothermd-caret-line)" },
  ".cm-activeLine:not(.cm-lp-codeblock)": { borderRadius: "4px" },
  ".cm-selectionBackground": {
    background: "var(--anothermd-selection-unfocused)",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    { background: "var(--anothermd-selection)" },
  ".cm-specialChar": { color: "var(--anothermd-special-char)" },
});

/** The text's size, below every theme: see TEXT_SIZE. */
const SIZE = EditorView.baseTheme({ "&": { fontSize: TEXT.fontSize } });

/** A rule giving `tag` the colour `--md-syntax-<name>`. */
const coloured = (name: string, tag: Tag) => ({
  tag,
  color: `var(--md-syntax-${name})`,
});

/** Markdown's own marks: muted, and plain whatever they mark. */
const MARKS = {
  ...coloured("processing-instruction", t.processingInstruction),
  fontWeight: "normal",
  fontStyle: "normal",
  textDecoration: "none",
};

/**
 * A light theme's highlight style: CodeMirror's default one
 * (@codemirror/language 6.13, defaultHighlightStyle), in its order, but for
 * the changes in "The highlight styles": a link's syntax not
 * underlined (the default style's rule for `link` underlined it and did
 * nothing else, so it is gone); a heading bold and not underlined; and
 * markdown's own marks muted and plain.
 */
export const LIGHT_SYNTAX = HighlightStyle.define([
  coloured("meta", t.meta),
  { tag: t.heading, fontWeight: "bold" },
  { tag: t.heading2, fontWeight: HEADING_2_WEIGHT },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  MARKS,
  coloured("keyword", t.keyword),
  coloured("atom", t.atom),
  coloured("bool", t.bool),
  coloured("url", t.url),
  coloured("content-separator", t.contentSeparator),
  coloured("label", t.labelName),
  coloured("literal", t.literal),
  coloured("inserted", t.inserted),
  coloured("string", t.string),
  coloured("deleted", t.deleted),
  coloured("regexp", t.regexp),
  coloured("escape", t.escape),
  coloured("special-string", t.special(t.string)),
  coloured("variable-definition", t.definition(t.variableName)),
  coloured("local-variable", t.local(t.variableName)),
  coloured("type", t.typeName),
  coloured("namespace", t.namespace),
  coloured("class", t.className),
  coloured("special-variable", t.special(t.variableName)),
  coloured("macro", t.macroName),
  coloured("property-definition", t.definition(t.propertyName)),
  coloured("comment", t.comment),
  coloured("invalid", t.invalid),
]);

/**
 * A dark theme's highlight style: One Dark's (@codemirror/theme-one-dark
 * 6.1.3, oneDarkHighlightStyle), in its order, but for the changes in "The
 * highlight styles": a link's syntax not underlined, and markdown's own
 * marks plain. That style has `link` twice, and the second, here, is the
 * one that applies.
 */
export const DARK_SYNTAX = HighlightStyle.define([
  coloured("keyword", t.keyword),
  coloured("name", t.name),
  coloured("deleted", t.deleted),
  coloured("character", t.character),
  coloured("property", t.propertyName),
  coloured("macro", t.macroName),
  coloured("function", t.function(t.variableName)),
  coloured("label", t.labelName),
  coloured("color", t.color),
  coloured("constant", t.constant(t.name)),
  coloured("standard", t.standard(t.name)),
  coloured("definition", t.definition(t.name)),
  coloured("separator", t.separator),
  coloured("type", t.typeName),
  coloured("class", t.className),
  coloured("number", t.number),
  coloured("changed", t.changed),
  coloured("annotation", t.annotation),
  coloured("modifier", t.modifier),
  coloured("self", t.self),
  coloured("namespace", t.namespace),
  coloured("operator", t.operator),
  coloured("operator-keyword", t.operatorKeyword),
  coloured("url", t.url),
  coloured("escape", t.escape),
  coloured("regexp", t.regexp),
  coloured("special-string", t.special(t.string)),
  coloured("meta", t.meta),
  coloured("comment", t.comment),
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  coloured("link", t.link),
  { ...coloured("heading", t.heading), fontWeight: "bold" },
  { ...coloured("heading", t.heading2), fontWeight: HEADING_2_WEIGHT },
  coloured("atom", t.atom),
  coloured("bool", t.bool),
  coloured("special-variable", t.special(t.variableName)),
  MARKS,
  coloured("string", t.string),
  coloured("inserted", t.inserted),
  coloured("invalid", t.invalid),
]);

/**
 * The editor's own colours, its font and size, and the caret's line: the
 * same rules for every theme.
 */
export const themed: Extension = [EDITOR, SIZE, highlightActiveLine()];

const LIGHT: Extension = [
  EditorView.darkTheme.of(false),
  syntaxHighlighting(LIGHT_SYNTAX),
];
const DARK: Extension = [
  EditorView.darkTheme.of(true),
  syntaxHighlighting(DARK_SYNTAX),
];

const themes = new Compartment();

/** The extension for a state in `theme`, which themeChange() can change. */
export function themeExtension(theme: Theme): Extension {
  return themes.of(theme === "dark" ? DARK : LIGHT);
}

/**
 * The effect that changes a state made with themeExtension() to `theme`.
 * Dispatched alone, it changes nothing else.
 */
export function themeChange(theme: Theme) {
  return themes.reconfigure(theme === "dark" ? DARK : LIGHT);
}
