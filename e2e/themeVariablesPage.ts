// For e2e/themeVariables.spec.ts, imported into the harness page from the
// dev server: the editor's two highlight styles (src/editor/theme.ts), whose
// colours are the theme's custom properties, beside the two they took the
// place of, CodeMirror's default one for the light theme and One Dark's
// for the dark one, as each draws a token.
//
// What it checks is which rule decides each part of a token's look: so the
// editor's style draws in the old style's colours here, each property
// given the colour the old style's rule for its tag has (src/themes.css
// has colours of its own), and the old style is changed as the editor's
// own look changed the editor's style on purpose (src/editor/theme.ts,
// "The highlight styles"):
// - light: no rule for `link`, which only underlined; a heading bold and
//   not underlined; and a rule for markdown's marks after strikethrough's,
//   in a colour of its own here, plain;
// - dark: the `link` rule that applies doesn't underline; and markdown's
//   marks, in their rule's place and colour, plain;
// and as the look chosen on 2026-12-07 changed both: a Heading 2 at 650, by
// a rule of its own after the heading's, as heading's in colour.
// That rule's tag has no rule of the old style's, so its colour is the
// heading's.
//
// The engine's packages are imported inside load(), as e2e/appTheme.ts
// imports them: only src/editor/ may import them outright (eslint.config.js).

/** A token's look: what a highlight style's rules can change. */
const PROPERTIES = [
  "color",
  "font-weight",
  "font-style",
  "text-decoration-line",
] as const;

/** A difference between the old style's token and the new one's. */
export interface Difference {
  theme: string;
  token: string;
  old: string;
  now: string;
}

async function load() {
  const [language, oneDark, view, highlight, theme] = await Promise.all([
    import("@codemirror/language"),
    import("@codemirror/theme-one-dark"),
    import("@codemirror/view"),
    import("@lezer/highlight"),
    import("../src/editor/theme.ts"),
  ]);
  return { ...language, ...oneDark, ...view, ...highlight, ...theme };
}

type Modules = Awaited<ReturnType<typeof load>>;
type Tag = Modules["tags"]["keyword"];
type Extension = Modules["themed"];
type Style = (tags: readonly Tag[]) => string | null;

/** A token: `tag`, or plain text, inside nodes with the tags `around`. */
interface Token {
  label: string;
  around: Tag[];
  tag: Tag | null;
}

/**
 * Every tag a language can give a token: each of @lezer/highlight's, alone
 * and with every set of its six modifiers, 64 of each.
 */
function everyTag({ tags }: Modules): [string, Tag][] {
  const modifiers = [
    ["definition", tags.definition],
    ["constant", tags.constant],
    ["function", tags.function],
    ["standard", tags.standard],
    ["local", tags.local],
    ["special", tags.special],
  ] as const;
  const all: [string, Tag][] = [];
  for (const [name, base] of Object.entries(tags)) {
    if (typeof base === "function") continue;
    for (let set = 0; set < 1 << modifiers.length; set++) {
      let tag = base;
      let label = name;
      modifiers.forEach(([modifier, apply], i) => {
        if (!(set & (1 << i))) return;
        tag = apply(tag);
        label = `${modifier}(${label})`;
      });
      all.push([label, tag]);
    }
  }
  return all;
}

/** An editor in a shadow root of its own, as the app mounts one. */
function editor(
  { EditorView }: Modules,
  extensions: Extension,
  properties: Record<string, string> = {},
) {
  const host = document.body.appendChild(document.createElement("div"));
  for (const [name, value] of Object.entries(properties))
    host.style.setProperty(name, value);
  const root = host.attachShadow({ mode: "open" });
  const view = new EditorView({ parent: root, root, doc: "text", extensions });
  // Beside the content, which CodeMirror watches, and inside the editor,
  // so a probe inherits the editor's text colour.
  const probes = view.dom.appendChild(document.createElement("div"));
  return { view, probes };
}

/**
 * The look of a token with `classes`, one string per node around it and its
 * own last, as the highlighter joins them (@lezer/highlight, highlightTree).
 */
function look(probes: HTMLElement, classes: (string | null)[]): string {
  const span = probes.appendChild(document.createElement("span"));
  span.className = classes.filter((c) => c !== null).join(" ");
  span.textContent = "x";
  const style = getComputedStyle(span);
  const result = PROPERTIES.map((p) => style.getPropertyValue(p)).join(" / ");
  span.remove();
  return result;
}

/** A rule of a highlight style, as HighlightStyle.define() takes it. */
type Spec = Modules["defaultHighlightStyle"]["specs"][number];

/** Whether `spec` is a rule for `tag`, alone or among others. */
const covers = (spec: Spec, tag: Tag) =>
  Array.isArray(spec.tag) ? spec.tag.includes(tag) : spec.tag === tag;

/** The colour light's rule for markdown's marks has here: none of the old style's. */
const MARKS_COLOUR = "#123456";
/** What the editor's look adds to markdown's marks' rule, in both styles. */
const PLAIN = { fontWeight: "normal", fontStyle: "normal", textDecoration: "none" };

/** `spec` without its underline. */
const notUnderlined = (spec: Spec): Spec =>
  Object.fromEntries(Object.entries(spec).filter(([name]) => name !== "textDecoration")) as Spec;

/** The chosen Heading 2 weight, after the heading's rule, in both styles. */
const heading2 = (spec: Spec, tags: Modules["tags"]): Spec => ({
  ...spec,
  tag: tags.heading2,
  fontWeight: "650",
});

/** The old style for `theme`, changed as the top of this file says. */
function expected({ tags, defaultHighlightStyle, oneDarkHighlightStyle }: Modules, theme: "light" | "dark") {
  if (theme === "light") {
    const specs: Spec[] = [];
    for (const spec of defaultHighlightStyle.specs) {
      if (spec.tag === tags.link) continue;
      specs.push(spec.tag === tags.heading ? notUnderlined(spec) : spec);
      if (spec.tag === tags.heading) specs.push(heading2(notUnderlined(spec), tags));
      if (spec.tag === tags.strikethrough)
        specs.push({ tag: tags.processingInstruction, color: MARKS_COLOUR, ...PLAIN });
    }
    return specs;
  }
  const links = oneDarkHighlightStyle.specs.filter((spec) => spec.tag === tags.link);
  return oneDarkHighlightStyle.specs.flatMap((spec): Spec[] => {
    if (spec === links.at(-1)) return [notUnderlined(spec)];
    if (spec.tag === tags.heading) return [spec, heading2(spec, tags)];
    if (!covers(spec, tags.processingInstruction)) return [spec];
    const rest = (spec.tag as Tag[]).filter((tag) => tag !== tags.processingInstruction);
    return [
      { ...spec, tag: tags.processingInstruction, ...PLAIN },
      { ...spec, tag: rest },
    ];
  });
}

/**
 * The colour of each of the editor's style's properties in the old style:
 * its tag's in the last of the old style's rules that colours it, as the
 * last decides (One Dark has two for `link`).
 */
function oldColours(nowSpecs: readonly Spec[], oldSpecs: readonly Spec[]) {
  const colours: Record<string, string> = {};
  for (const spec of nowSpecs) {
    const name = /^var\((--md-syntax-[\w-]+)\)$/.exec(String(spec.color ?? ""))?.[1];
    if (!name) continue;
    const old = oldSpecs.filter((o) => o.color && covers(o, spec.tag as Tag)).at(-1);
    colours[name] = old ? String(old.color) : (colours[name] ?? MARKS_COLOUR);
  }
  return colours;
}

/** Compare the new style with the old one for `theme`, for each of `tokens`. */
function compare(
  modules: Modules,
  theme: "light" | "dark",
  tokens: Token[],
): Difference[] {
  const { EditorView, HighlightStyle, syntaxHighlighting } = modules;
  document.documentElement.dataset.theme = theme;
  // The old style, changed as the editor's own look changed the editor's,
  // on the editor's text colour, which a token no rule colours has.
  const oldSyntax = HighlightStyle.define(expected(modules, theme));
  const old = editor(modules, [
    EditorView.theme({ "&": { color: "var(--anothermd-text)" } }, { dark: theme === "dark" }),
    syntaxHighlighting(oldSyntax),
  ]);
  const nowSyntax =
    theme === "light" ? modules.LIGHT_SYNTAX : modules.DARK_SYNTAX;
  const now = editor(
    modules,
    [modules.themed, modules.themeExtension(theme)],
    oldColours(nowSyntax.specs, oldSyntax.specs),
  );
  const classes = (style: Style, { around, tag }: Token) => [
    ...around.map((t) => style([t])),
    tag && style([tag]),
  ];
  const differences: Difference[] = [];
  for (const token of tokens) {
    const before = look(
      old.probes,
      classes((tags) => oldSyntax.style(tags), token),
    );
    const after = look(
      now.probes,
      classes((tags) => nowSyntax.style(tags), token),
    );
    if (before !== after)
      differences.push({ theme, token: token.label, old: before, now: after });
  }
  old.view.destroy();
  now.view.destroy();
  return differences;
}

/** Every subset of `items`. */
function subsets<T>(items: T[]): T[][] {
  return items.reduce<T[][]>(
    (sets, item) => [...sets, ...sets.map((set) => [...set, item])],
    [[]],
  );
}

/**
 * The differences, in both themes, for every tag alone, and for every tag
 * inside each kind of node whose tag reaches the tokens in it: markdown's
 * heading, link, emphasis, strong emphasis, strikethrough, quote and list,
 * in every combination, around markdown's own tokens; and a Rust attribute
 * (`meta`), PHP's namespace and type names and Jinja's comment around any
 * tag.
 */
export async function differences(): Promise<{
  compared: number;
  found: Difference[];
}> {
  const modules = await load();
  const { tags } = modules;
  const all = everyTag(modules);
  const tokens: Token[] = all.map(([label, tag]) => ({
    label,
    around: [],
    tag,
  }));
  // @lezer/markdown's tags for what can be inside those nodes.
  const markdown: [string, Tag | null][] = [
    ["text", null],
    ["url", tags.url],
    ["labelName", tags.labelName],
    ["string", tags.string],
    ["escape", tags.escape],
    ["character", tags.character],
    ["processingInstruction", tags.processingInstruction],
    ["atom", tags.atom],
    ["comment", tags.comment],
    ["monospace", tags.monospace],
    ["content", tags.content],
  ];
  const around: [string, Tag][] = [
    ["heading", tags.heading1],
    ["link", tags.link],
    ["emphasis", tags.emphasis],
    ["strong", tags.strong],
    ["strikethrough", tags.strikethrough],
    ["quote", tags.quote],
    ["list", tags.list],
  ];
  for (const set of subsets(around)) {
    if (set.length === 0) continue;
    for (const [label, tag] of markdown)
      tokens.push({
        label: `${label} in ${set.map(([name]) => name).join(" in ")}`,
        around: set.map(([, t]) => t),
        tag,
      });
  }
  for (const [name, outer] of [
    ["meta", tags.meta],
    ["namespace", tags.namespace],
    ["typeName", tags.typeName],
    ["blockComment", tags.blockComment],
  ] as const)
    for (const [label, tag] of all)
      tokens.push({ label: `${label} in ${name}`, around: [outer], tag });
  const found = [
    ...compare(modules, "light", tokens),
    ...compare(modules, "dark", tokens),
  ];
  delete document.documentElement.dataset.theme;
  return { compared: tokens.length * 2, found };
}
