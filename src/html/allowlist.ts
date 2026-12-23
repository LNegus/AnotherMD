// The allowlist: every element a document's HTML may
// become, and every attribute each may keep. Nothing else in the app
// decides either: the reader (read.ts) asks allowed() and attributeRule(),
// and the two writers (dom.ts, string.ts) ask again before they make or
// write anything.
//
// The elements are GitHub's (html-pipeline's SanitizationFilter; index.ts
// says where the two differ), and the attributes a smaller set chosen for
// the app: `href`, `src`, `alt`, `title`, `align`, `width`, `height` and a
// few more. An element or attribute that isn't in a table below doesn't
// exist for the app: its tag stays text, or the attribute is left off.
//
// A rule says what an attribute's value must be. A value that isn't that
// is left off, never repaired: `width="100px"` and `align="middle"` give
// no attribute. The two rules that hold a URL, "link" and "image", are
// checked in urls.ts, and their values never travel in an element's
// attributes: an `a` has an `href` and an `img` a `src` of their own
// (read.ts), so nothing that writes "the attributes" can write a URL.

/** What an attribute's value must be for the attribute to be kept. */
export type AttributeRule =
  /** Any text. */
  | { readonly kind: "text" }
  /** One of `values`, in any letter case unless `exact`; kept as listed. */
  | { readonly kind: "keyword"; readonly values: readonly string[]; readonly exact?: true }
  /**
   * Digits, after a `-` if `min` is below 0, and before a `%` if `percent`
   * (which is then at most 100). Kept between `min` and `max`: a number
   * outside them becomes the nearer of the two.
   */
  | { readonly kind: "number"; readonly min: number; readonly max: number; readonly percent?: true }
  /** Present or not: any value, or none, is kept as "". */
  | { readonly kind: "boolean" }
  /** Text that `pattern` matches whole. */
  | { readonly kind: "pattern"; readonly pattern: RegExp }
  /** An `a`'s `href` (urls.ts, linkHref). */
  | { readonly kind: "link" }
  /** An `img`'s `src` (urls.ts, imageSrc). */
  | { readonly kind: "image" };

/** An allowed element: whether it is void, and its own attributes. */
export interface ElementRule {
  /** No content and no end tag: `br`, `hr`, `img` and `wbr`. */
  readonly void?: true;
  readonly attributes?: Readonly<Record<string, AttributeRule>>;
}

const TEXT: AttributeRule = { kind: "text" };
const BOOLEAN: AttributeRule = { kind: "boolean" };

/**
 * The largest width or height, in px: a document can't ask for a layout
 * wider or taller than a few screens.
 */
export const MAX_SIZE = 4096;
/** A width or a height: px, or a percentage. */
const SIZE: AttributeRule = { kind: "number", min: 0, max: MAX_SIZE, percent: true };
/** A table's border, and the space in and between its cells, in px. */
const SPACING: AttributeRule = { kind: "number", min: 0, max: 100 };
/** A list's number: any a browser counts with. */
const COUNT: AttributeRule = { kind: "number", min: -999_999_999, max: 999_999_999 };

/**
 * A table cell's attributes. The spans are capped as HTML caps them
 * (html.spec.whatwg.org, "the td element"): a `colspan` from 1 to 1000,
 * and a `rowspan` from 0, which means "to the end of the table section",
 * to 65534.
 */
const CELL: ElementRule = {
  attributes: {
    colspan: { kind: "number", min: 1, max: 1000 },
    rowspan: { kind: "number", min: 0, max: 65534 },
    valign: { kind: "keyword", values: ["top", "middle", "bottom", "baseline"] },
    width: SIZE,
    height: SIZE,
  },
};

const PLAIN: ElementRule = {};

/** The attributes any allowed element may have. */
export const GLOBAL_ATTRIBUTES: Readonly<Record<string, AttributeRule>> = {
  title: TEXT,
  /** A language tag: letters, digits and hyphens. */
  lang: { kind: "pattern", pattern: /^[A-Za-z0-9-]{1,35}$/ },
  dir: { kind: "keyword", values: ["ltr", "rtl", "auto"] },
  align: { kind: "keyword", values: ["left", "center", "right", "justify"] },
};

/** The allowed elements, by name, in lower case. */
export const ELEMENTS = {
  h1: PLAIN, h2: PLAIN, h3: PLAIN, h4: PLAIN, h5: PLAIN, h6: PLAIN,

  p: PLAIN,
  br: { void: true },
  hr: { void: true },
  b: PLAIN, i: PLAIN, strong: PLAIN, em: PLAIN, u: PLAIN,
  s: PLAIN, strike: PLAIN, del: PLAIN, ins: PLAIN,
  sub: PLAIN, sup: PLAIN,
  code: PLAIN, kbd: PLAIN, mark: PLAIN, tt: PLAIN, small: PLAIN,
  q: PLAIN, samp: PLAIN, var: PLAIN, abbr: PLAIN, cite: PLAIN, dfn: PLAIN,
  time: {
    attributes: {
      /** A date, a time or a duration: `2026-11-19T10:30Z`, `P2DT3H`. */
      datetime: { kind: "pattern", pattern: /^[0-9A-Za-z:.+ -]{1,64}$/ },
    },
  },
  span: PLAIN,
  wbr: { void: true },
  bdo: PLAIN, ruby: PLAIN, rt: PLAIN, rp: PLAIN,

  div: PLAIN, pre: PLAIN, blockquote: PLAIN,
  details: { attributes: { open: BOOLEAN } },
  summary: PLAIN,
  figure: PLAIN, figcaption: PLAIN,

  ul: PLAIN,
  ol: {
    attributes: {
      start: COUNT,
      type: { kind: "keyword", values: ["1", "a", "A", "i", "I"], exact: true },
      reversed: BOOLEAN,
    },
  },
  li: { attributes: { value: COUNT } },
  dl: PLAIN, dt: PLAIN, dd: PLAIN,

  table: {
    attributes: {
      width: SIZE,
      border: SPACING,
      cellpadding: SPACING,
      cellspacing: SPACING,
    },
  },
  caption: PLAIN, thead: PLAIN, tbody: PLAIN, tfoot: PLAIN, tr: PLAIN,
  th: CELL, td: CELL,

  a: { attributes: { href: { kind: "link" } } },
  img: {
    void: true,
    attributes: { src: { kind: "image" }, alt: TEXT, width: SIZE, height: SIZE },
  },
} as const satisfies Record<string, ElementRule>;

/** An allowed element's name. */
export type ElementName = keyof typeof ELEMENTS;

const RULES: ReadonlyMap<string, ElementRule> = new Map(Object.entries(ELEMENTS));
const GLOBAL: ReadonlyMap<string, AttributeRule> = new Map(
  Object.entries(GLOBAL_ATTRIBUTES),
);
const OWN: ReadonlyMap<string, ReadonlyMap<string, AttributeRule>> = new Map(
  [...RULES].map(([name, rule]) => [name, new Map(Object.entries(rule.attributes ?? {}))]),
);

/**
 * Whether `name`, in lower case, is an allowed element's. The lookups here
 * are in maps, not the objects above, so no name finds a property that an
 * object has of its own accord (`constructor`, `__proto__`).
 */
export const allowed = (name: string): name is ElementName => RULES.has(name);

/** Whether allowed element `name` is void. */
export const isVoid = (name: ElementName): boolean => RULES.get(name)?.void === true;

/**
 * The rule for attribute `attribute`, in lower case, on element `name`;
 * undefined if the element may not have it.
 */
export const attributeRule = (name: string, attribute: string): AttributeRule | undefined =>
  OWN.get(name)?.get(attribute) ?? (RULES.has(name) ? GLOBAL.get(attribute) : undefined);

const DIGITS = /^(-?)(\d+)(%?)$/;

/**
 * `value` as `rule` keeps it, or null if it doesn't: for every rule but
 * the two that hold a URL, which urls.ts checks. `value` is the
 * attribute's value with its character references decoded, or null for an
 * attribute written with none (`<details open>`).
 *
 * What it returns, it returns again when given it: a kept value is a kept
 * value (e2e/htmlPage.ts checks an exported page's attributes that way).
 */
export function kept(rule: AttributeRule, value: string | null): string | null {
  switch (rule.kind) {
    case "text":
      return value ?? "";
    case "boolean":
      return "";
    case "keyword": {
      if (value === null) return null;
      if (rule.exact) return rule.values.includes(value) ? value : null;
      const lower = value.toLowerCase();
      return rule.values.includes(lower) ? lower : null;
    }
    case "pattern":
      return value !== null && rule.pattern.test(value) ? value : null;
    case "number": {
      const parts = value === null ? null : DIGITS.exec(value);
      if (!parts) return null;
      const [, minus, digits, percent] = parts;
      if ((minus && rule.min >= 0) || (percent && !rule.percent)) return null;
      // More digits than any limit here has: past it, whatever they are.
      const size = digits.length > 12 ? Infinity : Number(digits);
      const max = percent ? 100 : rule.max;
      const number = Math.max(rule.min, Math.min(max, minus ? -size : size));
      // `-0` is 0.
      return `${number === 0 ? 0 : number}${percent}`;
    }
    default:
      return null;
  }
}
