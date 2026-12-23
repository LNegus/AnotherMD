// The look of the elements live preview had no look for, as plain data,
// for live preview and the export to read,
// so an element looks the same in both. It is given the way
// src/editor/look.ts gives live preview's own: what each rule declares,
// with every colour one of the theme's custom properties (src/themes.css),
// which is where light and dark differ. Nothing of a document's reaches
// it: a document has no `style`, `class` or `id` (allowlist.ts).
//
// Each rule's selector is relative: it names elements inside whatever
// holds a document's HTML, and its user puts that before it (the export's
// root class, live preview's own). lookCSS() does so, as text.
//
// Only what has no Markdown twin is here. A heading, `p`, `blockquote`,
// `pre`, `code`, a list, a table, `a`, `img`, `strong` and `em` look as
// Markdown's do, which live preview and the export already have; `b` and
// `i` are `strong` and `em`, and `strike` is `s`. The rest (`q`, `cite`,
// `dfn`, `var`, `samp`, `tt`, `span`, `div`, `figure`, `bdo`, `ruby`,
// `time`) keep what a browser gives them.
//
// Sizes are in em and ch, so they follow the text around them. A line of
// live preview is 1.75 em high (src/editor/look.ts, previewLook.text;
// e2e/htmlLook.spec.ts checks LINE against it), and nothing here makes a
// line taller: `sub` and `sup` are moved, not raised on the line box. A
// key is in code's font.

/** CSS declarations: each property, as CSS writes it, and its value. */
export type Declarations = Readonly<Record<string, string>>;

/** A rule: which elements, inside a document's HTML, and what it declares. */
export interface LookRule {
  selector: string;
  declarations: Declarations;
}

/** A line's height, in em: live preview's. */
const LINE = 1.75;

/** Small text above or below the line, without making the line taller. */
const SCRIPT: Declarations = {
  "font-size": "0.75em",
  "line-height": "0",
  position: "relative",
  "vertical-align": "baseline",
};

/** The rules, in the order they apply. */
export const htmlLook: readonly LookRule[] = [
  // A key: a small box with a heavier lower edge.
  {
    selector: "kbd",
    declarations: {
      "font-family": "var(--anothermd-code-font)",
      "font-size": "0.85em",
      padding: "0 0.4em",
      border: "1px solid var(--md-border-strong)",
      "border-bottom-width": "2px",
      "border-radius": "3px",
      "background-color": "var(--anothermd-inline-code-bg)",
    },
  },
  // A highlight, with a text colour of its own so it reads in both themes.
  {
    selector: "mark",
    declarations: {
      "background-color": "var(--anothermd-mark-bg)",
      color: "var(--anothermd-mark-text)",
    },
  },
  { selector: "sub", declarations: { ...SCRIPT, bottom: "-0.25em" } },
  { selector: "sup", declarations: { ...SCRIPT, top: "-0.5em" } },
  { selector: "u, ins", declarations: { "text-decoration": "underline" } },
  { selector: "s, strike, del", declarations: { "text-decoration": "line-through" } },
  { selector: "small", declarations: { "font-size": "0.85em" } },
  // An abbreviation that says what it stands for.
  {
    selector: "abbr[title]",
    declarations: { "text-decoration": "underline dotted", cursor: "help" },
  },
  // A line across, in the middle of one line's height, in the text's
  // colour: as the export draws Markdown's `---` (src/export/style.ts).
  {
    selector: "hr",
    declarations: {
      height: `${LINE}em`,
      margin: "0",
      border: "0",
      color: "inherit",
      background: "linear-gradient(currentColor,currentColor) center/100% 1px no-repeat",
    },
  },
  // A description list: each term in bold, what describes it indented.
  { selector: "dl", declarations: { margin: "0" } },
  { selector: "dt", declarations: { "font-weight": "bold" } },
  { selector: "dd", declarations: { margin: "0 0 0 4ch" } },
  // A disclosure: its summary has a marker that shows whether it is open,
  // in the colour of a list's markers.
  { selector: "details", declarations: { display: "block" } },
  {
    selector: "summary",
    declarations: {
      display: "list-item",
      "list-style": "disclosure-closed inside",
      cursor: "default",
    },
  },
  {
    selector: "details[open] > summary",
    declarations: { "list-style-type": "disclosure-open" },
  },
  {
    selector: "summary::marker",
    declarations: { color: "var(--anothermd-list-marker)" },
  },
];

/**
 * The look as CSS text, with every selector under `scope`, a selector for
 * whatever holds a document's HTML: `.md-export`, say.
 */
export function lookCSS(scope: string): string {
  return htmlLook
    .map(({ selector, declarations }) => {
      const selectors = selector
        .split(",")
        .map((one) => `${scope} ${one.trim()}`)
        .join(",");
      const body = Object.entries(declarations)
        .map(([property, value]) => `${property}:${value}`)
        .join(";");
      return `${selectors}{${body}}`;
    })
    .join("");
}

/** A line's height in em, for the spec that checks it is live preview's. */
export const LOOK_LINE = LINE;
