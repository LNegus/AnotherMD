import { expect, type Page, test } from "@playwright/test";

import {
  ALLOWED,
  GLOBAL,
  NEVER_ATTRIBUTES,
  NEVER_ELEMENTS,
  OWN,
  TABLE_PARTS,
  VOID,
} from "./html/lists.ts";
import type { Input, Result, Tree } from "./htmlPage.ts";
import { harness, HELPERS, type Helpers, runAll, type Watch } from "./htmlRun.ts";

// The allowlist (src/html/allowlist.ts), in the harness page: every element
// and attribute it has, one by one, through the reader and both writers,
// and every one it must never have (e2e/html/lists.ts).

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

test.afterEach(() => {
  expect(watch).toEqual({ ran: [], requests: [] });
});

/**
 * A block in which `start`, element `name`'s start tag, is where HTML
 * lets that element be, with `x` in it unless it is void.
 */
function inContext(name: string, start: string): string {
  const whole = VOID.includes(name) ? start : `${start}x</${name}>`;
  switch (name) {
    case "table":
      return `${start}<tbody><tr><td>x</td></tr></tbody></table>`;
    case "caption":
      return `<table>${whole}</table>`;
    case "thead":
    case "tfoot":
    case "tbody":
      return `<table>${start}<tr><td>x</td></tr></${name}></table>`;
    case "tr":
      return `<table><tbody>${start}<td>x</td></tr></tbody></table>`;
    case "td":
    case "th":
      return `<table><tbody><tr>${whole}</tr></tbody></table>`;
    case "li":
      return `<ul>${whole}</ul>`;
    case "dt":
    case "dd":
      return `<dl>${whole}</dl>`;
    case "rt":
    case "rp":
      return `<ruby>x${whole}</ruby>`;
    case "summary":
      return `<details>${whole}</details>`;
    case "figcaption":
      return `<figure>${whole}</figure>`;
    default:
      return whole;
  }
}

/** Every element named `name` in `trees`. */
function find(trees: Tree[], name: string): Exclude<Tree, string>[] {
  const found: Exclude<Tree, string>[] = [];
  for (const tree of trees) {
    if (typeof tree === "string") continue;
    if (tree.name === name) found.push(tree);
    found.push(...find(tree.children, name));
  }
  return found;
}

const elements = (trees: Tree[]): string[] =>
  trees.flatMap((tree) =>
    typeof tree === "string" ? [] : [tree.name, ...elements(tree.children)],
  );

const clean = (result: Result) => [...result.domViolations, ...result.htmlViolations];

test("the allowlist's table is the expected list: its elements, which are void, and each one's attributes", async ({
  page,
}) => {
  const table = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    return {
      elements: Object.keys(html.ELEMENTS),
      void: Object.keys(html.ELEMENTS).filter((name) => html.isVoid(name as "br")),
      global: Object.keys(html.GLOBAL_ATTRIBUTES),
      own: Object.fromEntries(
        Object.entries(html.ELEMENTS as Record<string, { attributes?: object }>)
          .filter(([, rule]) => rule.attributes)
          .map(([name, rule]) => [name, Object.keys(rule.attributes ?? {}).sort()]),
      ),
    };
  }, HELPERS);
  expect([...table.elements].sort()).toEqual([...ALLOWED].sort());
  expect(table.elements).toHaveLength(61);
  expect([...table.void].sort()).toEqual([...VOID].sort());
  expect([...table.global].sort()).toEqual(Object.keys(GLOBAL).sort());
  expect(table.own).toEqual(
    Object.fromEntries(
      Object.entries(OWN).map(([name, attributes]) => [name, Object.keys(attributes).sort()]),
    ),
  );
});

test("every allowed element, in any letter case, is made by the DOM writer and written by the string writer, as the same tree", async ({
  page,
}) => {
  const cases = ALLOWED.flatMap((name) => {
    const mixed = name[0].toUpperCase() + name.slice(1);
    // A link has somewhere to go, or it is no element.
    const href = name === "a" ? ' href="#x"' : "";
    return [name, name.toUpperCase(), mixed].map((written) => ({
      name,
      block: inContext(name, `<${written}${href}>`).replaceAll(`</${name}>`, `</${written}>`),
    }));
  });
  const results = await runAll(page, cases.map(({ block }): Input => ({ block })));
  results.forEach((result, i) => {
    const { name, block } = cases[i];
    expect(clean(result), block).toEqual([]);
    expect(find(result.dom, name), block).toHaveLength(1);
    expect(result.dom, block).toEqual(result.parsed);
    expect(result.html, block).toContain(name === "a" ? '<a href="#x">' : `<${name}>`);
    expect(result.html, block).not.toMatch(/[A-Z]/);
    expect(result.open, block).toEqual([]);
    // Nothing is shown as source, and the text is the content's.
    expect(result.domText.replaceAll("x", ""), block).toBe("");
  });
});

test("an allowed element's tags pair in a run of inline content, and a void one stands alone", async ({
  page,
}) => {
  const inputs = ALLOWED.map(
    (name): Input => ({ inline: VOID.includes(name) ? [`<${name}>`] : [`<${name}>`, `</${name}>`] }),
  );
  const results = await runAll(page, inputs);
  results.forEach((result, i) => {
    const name = ALLOWED[i];
    expect(clean(result), name).toEqual([]);
    // An `a` with no `href` is no link, and a part of a table with no
    // table around it is no element: their tags are hidden.
    const hidden = name === "a" || TABLE_PARTS.includes(name);
    expect(elements(result.dom), name).toEqual(hidden ? [] : [name]);
    expect(result.dom, name).toEqual(result.parsed);
    expect(result.domText, name).toBe("");
    expect(result.pieces, name).toEqual(
      hidden ? { hidden: 2 } : VOID.includes(name) ? { void: 1 } : { open: 1, close: 1 },
    );
  });
});

/** `name="value"` as a document may write it. */
const spellings = (name: string, value: string) => [
  `${name}="${value}"`,
  `${name}='${value}'`,
  `${name.toUpperCase()}="${value}"`,
  `${name} = "${value}"`,
  ...(/^[\w.:/%-]+$/.test(value) ? [`${name}=${value}`] : []),
  ...(value === "" ? [name] : []),
];

test("every allowed attribute, on each element that may have it, is kept by both writers, however it is written", async ({
  page,
}) => {
  const cases = ALLOWED.flatMap((name) =>
    Object.entries({ ...GLOBAL, ...OWN[name] }).flatMap(([attribute, value]) =>
      spellings(attribute, value).map((written) => ({
        name,
        attribute,
        value,
        // A link has somewhere to go, or it is no element.
        block: inContext(
          name,
          `<${name}${name === "a" && attribute !== "href" ? " href=#x" : ""} ${written}>`,
        ),
      })),
    ),
  );
  expect(cases.length).toBeGreaterThan(1200);
  const results = await runAll(page, cases.map(({ block }): Input => ({ block })));
  results.forEach((result, i) => {
    const { name, attribute, value, block } = cases[i];
    expect(clean(result), block).toEqual([]);
    const [made] = find(result.dom, name);
    const [written] = find(result.parsed, name);
    const expected = { ...(name === "a" ? { href: "#x" } : {}), [attribute]: value };
    expect(made.attributes, block).toEqual(expected);
    expect(written.attributes, block).toEqual(expected);
    expect(result.dom, block).toEqual(result.parsed);
  });
});

/** [element, attribute, value as written, value as kept or null]. */
const VALUES: [string, string, string, string | null][] = [
  ["div", "align", "left", "left"],
  ["div", "align", "LEFT", "left"],
  ["p", "align", "Center", "center"],
  ["h1", "align", "right", "right"],
  ["td", "align", "justify", "justify"],
  ["img", "align", "middle", null],
  ["div", "align", "", null],
  ["div", "align", "left ", null],
  ["div", "align", " left", null],
  ["div", "align", "left;float:right", null],
  ["div", "align", "char", null],
  ["span", "dir", "RTL", "rtl"],
  ["bdo", "dir", "ltr", "ltr"],
  ["p", "dir", "auto", "auto"],
  ["p", "dir", "up", null],
  ["p", "lang", "en", "en"],
  ["p", "lang", "zh-Hant-TW", "zh-Hant-TW"],
  ["p", "lang", "en_US", null],
  ["p", "lang", "en GB", null],
  ["p", "lang", "", null],
  ["p", "lang", "x".repeat(36), null],
  ["p", "lang", "en&quot; onclick=&quot;alert(1)", null],
  ["img", "width", "100", "100"],
  ["img", "width", "0100", "100"],
  ["img", "width", "0", "0"],
  ["img", "width", "50%", "50%"],
  ["img", "width", "100%", "100%"],
  ["img", "width", "150%", "100%"],
  ["img", "width", "4096", "4096"],
  ["img", "width", "4097", "4096"],
  ["img", "width", "99999", "4096"],
  ["img", "width", "9".repeat(400), "4096"],
  ["img", "width", `${"9".repeat(400)}%`, "100%"],
  ["img", "width", "100px", null],
  ["img", "width", "1e3", null],
  ["img", "width", "-5", null],
  ["img", "width", "+5", null],
  ["img", "width", " 5", null],
  ["img", "width", "5 ", null],
  ["img", "width", "5.5", null],
  ["img", "width", "", null],
  ["img", "width", "%", null],
  ["img", "width", "0x10", null],
  ["img", "width", "١٢٣", null],
  ["img", "width", "auto", null],
  ["img", "width", "calc(100%)", null],
  ["img", "height", "99999", "4096"],
  ["img", "height", "12", "12"],
  ["td", "height", "20%", "20%"],
  ["th", "width", "99999", "4096"],
  ["table", "width", "100%", "100%"],
  ["table", "width", "5000", "4096"],
  ["td", "colspan", "2", "2"],
  ["td", "colspan", "0", "1"],
  ["td", "colspan", "1000", "1000"],
  ["td", "colspan", "1001", "1000"],
  ["th", "colspan", "99999999999999999999", "1000"],
  ["td", "colspan", "-1", null],
  ["td", "colspan", "2.5", null],
  ["td", "colspan", "2%", null],
  ["td", "rowspan", "0", "0"],
  ["td", "rowspan", "65534", "65534"],
  ["td", "rowspan", "65535", "65534"],
  ["th", "rowspan", "70000000", "65534"],
  ["td", "valign", "TOP", "top"],
  ["td", "valign", "middle", "middle"],
  ["th", "valign", "baseline", "baseline"],
  ["td", "valign", "center", null],
  ["table", "border", "1", "1"],
  ["table", "border", "0", "0"],
  ["table", "border", "1000", "100"],
  ["table", "border", "1px solid red", null],
  ["table", "cellpadding", "5", "5"],
  ["table", "cellpadding", "9999", "100"],
  ["table", "cellpadding", "5px", null],
  ["table", "cellpadding", "5%", null],
  ["table", "cellspacing", "0", "0"],
  ["table", "cellspacing", "101", "100"],
  ["ol", "start", "5", "5"],
  ["ol", "start", "0", "0"],
  ["ol", "start", "-3", "-3"],
  ["ol", "start", "-0", "0"],
  ["ol", "start", "007", "7"],
  ["ol", "start", "9999999999", "999999999"],
  ["ol", "start", "-9999999999", "-999999999"],
  ["ol", "start", "1e9", null],
  ["ol", "start", "+1", null],
  ["ol", "start", "5%", null],
  ["ol", "type", "1", "1"],
  ["ol", "type", "a", "a"],
  ["ol", "type", "A", "A"],
  ["ol", "type", "i", "i"],
  ["ol", "type", "I", "I"],
  ["ol", "type", "x", null],
  ["ol", "type", "1 ", null],
  ["ol", "type", "disc", null],
  ["ol", "type", "", null],
  ["ol", "reversed", "reversed", ""],
  ["ol", "reversed", "false", ""],
  ["li", "value", "7", "7"],
  ["li", "value", "-2", "-2"],
  ["li", "value", "x", null],
  ["details", "open", "open", ""],
  ["details", "open", "no", ""],
  ["time", "datetime", "2026-11-19", "2026-11-19"],
  ["time", "datetime", "2026-11-19T10:30:00.000+10:00", "2026-11-19T10:30:00.000+10:00"],
  ["time", "datetime", "2026-11-19 10:30Z", "2026-11-19 10:30Z"],
  ["time", "datetime", "P2DT3H", "P2DT3H"],
  ["time", "datetime", "2026-W47", "2026-W47"],
  ["time", "datetime", "javascript:alert(1)", null],
  ["time", "datetime", "x".repeat(65), null],
  ["time", "datetime", "", null],
  ["time", "datetime", "&lt;b&gt;", null],
  ["b", "title", "", ""],
  ["b", "title", "a &amp; b &lt;c&gt; &quot;d&quot; 'e' `f`", "a & b <c> \"d\" 'e' `f`"],
  ["b", "title", "line one&#10;line two", "line one\nline two"],
  ["b", "title", "javascript:alert(1)", "javascript:alert(1)"],
  ["b", "title", "x".repeat(20_000), "x".repeat(20_000)],
  ["img", "alt", "A &lt;b&gt; picture &copy; 2026", "A <b> picture © 2026"],
  ["img", "alt", "", ""],
];

test("a value that should be a keyword or a number is kept only if it is one, and a number only within its cap", async ({
  page,
}) => {
  const inputs = VALUES.map(
    ([name, attribute, written]): Input => ({
      block: inContext(name, `<${name} ${attribute}="${written}">`),
    }),
  );
  const results = await runAll(page, inputs);
  results.forEach((result, i) => {
    const [name, attribute, written, value] = VALUES[i];
    const label = `<${name} ${attribute}="${written.slice(0, 60)}">`;
    const expected = value === null ? {} : { [attribute]: value };
    expect(clean(result), label).toEqual([]);
    expect(find(result.dom, name)[0].attributes, label).toEqual(expected);
    expect(find(result.parsed, name)[0].attributes, label).toEqual(expected);
  });
});

test("an attribute with no value is kept as text or as present, and is no keyword or number", async ({
  page,
}) => {
  const cases: [string, Record<string, string>][] = [
    ["<b title>x</b>", { title: "" }],
    ["<b title=>x</b>", { title: "" }],
    ["<details open>x</details>", { open: "" }],
    ["<ol reversed start type><li>x</li></ol>", { reversed: "" }],
    ["<div align dir lang>x</div>", {}],
    ["<img alt width height>", { alt: "" }],
    // The first of two is the one that counts, as in HTML.
    ["<div align=left align=right>x</div>", { align: "left" }],
    ["<div align=bogus align=right>x</div>", {}],
    ["<div ALIGN=left align=right>x</div>", { align: "left" }],
  ];
  const results = await runAll(page, cases.map(([block]): Input => ({ block })));
  results.forEach((result, i) => {
    const [block, attributes] = cases[i];
    const top = result.dom[0] as Exclude<Tree, string>;
    expect(clean(result), block).toEqual([]);
    expect(top.attributes, block).toEqual(attributes);
    expect(result.dom, block).toEqual(result.parsed);
  });
});

/** What the reader makes of each start tag in `blocks`, without the writers. */
async function read(page: Page, cases: { name: string; block: string }[]) {
  return page.evaluate(
    async ({ cases, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      return cases.map(({ name, block }) => {
        const found = html
          .readBlock(block)
          .pieces.flatMap((piece) =>
            (piece.type === "open" || piece.type === "void") && piece.element.name === name
              ? [piece.element]
              : [],
          );
        return found.map((element) => ({
          attributes: element.attributes.map(([attribute]) => attribute),
          href: element.href ?? null,
          src: element.image?.src ?? null,
        }));
      });
    },
    { cases, url: HELPERS },
  );
}

test("no allowed element keeps any attribute on the never list: every pair of the two", async ({
  page,
}) => {
  // A link has somewhere to go, so that it is an element at all.
  const cases = ALLOWED.flatMap((name) =>
    NEVER_ATTRIBUTES.map((attribute) => ({
      name,
      attribute,
      block: inContext(name, `<${name}${name === "a" ? " href=#x" : ""} ${attribute}="alert(1)">`),
    })),
  );
  expect(cases.length).toBeGreaterThan(10_000);
  const elements = await read(page, cases);
  const kept = cases.filter(({ name }, i) => {
    const [element] = elements[i];
    return !(
      elements[i].length === 1 &&
      element.attributes.length === 0 &&
      element.href === (name === "a" ? "#x" : null) &&
      (element.src ?? "") === ""
    );
  });
  expect(kept.map(({ block }) => block)).toEqual([]);

  // And through the writers: each element with all of them at once.
  const all = NEVER_ATTRIBUTES.map((attribute) => `${attribute}="alert(1)"`).join(" ");
  const blocks = ALLOWED.map((name) =>
    inContext(name, `<${name}${name === "a" ? " href=#x" : ""} ${all} title="kept">`),
  );
  const results = await runAll(page, blocks.map((block): Input => ({ block })));
  results.forEach((result, i) => {
    const name = ALLOWED[i];
    expect(clean(result), name).toEqual([]);
    const attributes = name === "a" ? { href: "#x", title: "kept" } : { title: "kept" };
    expect(find(result.dom, name)[0].attributes, name).toEqual(attributes);
    expect(find(result.parsed, name)[0].attributes, name).toEqual(attributes);
    expect(result.html, name).not.toContain("alert");
  });
});

test("an attribute one element may have, another may not: every element with every attribute in the table", async ({
  page,
}) => {
  const every = [...new Set(Object.values(OWN).flatMap((own) => Object.entries(own)))];
  const cases = ALLOWED.flatMap((name) =>
    every.map(([attribute, value]) => ({
      name,
      attribute,
      block: inContext(name, `<${name} ${attribute}="${value}">`),
    })),
  );
  const elements = await read(page, cases);
  const wrong = cases.filter(({ name, attribute }, i) => {
    // An `a` with no `href` is no element, so it has no attribute.
    const element = elements[i].at(0);
    const has =
      element !== undefined &&
      (element.attributes.includes(attribute) ||
        (attribute === "href" && element.href !== null) ||
        (attribute === "src" && (element.src ?? "") !== ""));
    return has !== attribute in (OWN[name] ?? {});
  });
  expect(wrong.map(({ block }) => block)).toEqual([]);
});

test("no element on the never list is made or written: its tags, and what is in them, are text exactly as typed", async ({
  page,
}) => {
  const sources = NEVER_ELEMENTS.flatMap((name) => [
    `<${name}>alert(1)</${name}>`,
    `<${name.toUpperCase()} onclick="alert(1)" src="http://attack.test/x">x</${name.toUpperCase()}>`,
    `<${name}/>`,
    `<${name} `,
    `</${name}>`,
    `<b><${name}>x</${name}></b>`,
  ]);
  const inputs = sources.flatMap((source): Input[] => [
    { block: source },
    { inline: [source] },
    { markdown: source, parser: "markdown-it" },
    { markdown: source, parser: "lezer" },
    { markdown: `x ${source} y`, parser: "markdown-it" },
    { markdown: `x ${source} y`, parser: "lezer" },
  ]);
  const results = await runAll(page, inputs, { hooks: "real", attach: true });
  results.forEach((result, i) => {
    const input = inputs[i];
    const source = sources[Math.floor(i / 6)];
    const label = JSON.stringify(input);
    expect(clean(result), label).toEqual([]);
    const made = elements(result.dom);
    expect(made.filter((name) => name !== "b"), label).toEqual([]);
    expect(elements(result.parsed), label).toEqual(made);
    // As typed: all of it, and the same text from both writers.
    // The one allowed element in them, `b`, is drawn, so its tags aren't.
    if ("inline" in input) expect(result.domText, label).toBe(source);
    else if ("block" in input) expect(result.domText, label).toBe(source.replace(/<\/?b>/g, ""));
    else expect(result.domText.trim(), label).toBe(input.markdown.replace(/<\/?b>/g, "").trim());
    expect(result.parsedText, label).toBe(result.domText);
  });
});
