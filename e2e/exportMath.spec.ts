import { expect, type Page, test } from "@playwright/test";

import { openTab, start, status } from "./appTabs.ts";
import { exportWith, tabAndRust } from "./exportApp.ts";
import { exported, harness, type Helpers, HELPERS, show } from "./exporting.ts";
import { rust } from "./rust.ts";

// Math in an export (src/export/markdown.ts, "Math"): `$…$` spans, by
// pandoc's rule, and `$$` blocks are written as typed, dollars included,
// with nothing of Markdown's read in them and nothing typeset, and
// `$5 and $10` stays text. URLs, code spans and links win over a span. The
// renderer in the harness page, the page it writes shown as a browser opens
// an exported file, and HTML…, PDF… and Print… in the App on the model of
// the Rust commands (e2e/rust.ts).

/** What a body's math is: each element's name and its text, in order. */
interface Maths {
  /** The body's HTML: what goes inside the page's root element. */
  html: string;
  /** `span` for a span, `pre` for a block, and the source each shows. */
  math: [string, string][];
  /** The names of the elements inside any math: there must be none. */
  inside: string[];
  /** The body's text. */
  text: string;
}

/** renderBody() on each of `texts`, and the math in each. */
function bodies(page: Page, texts: string[]): Promise<Maths[]> {
  return page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      return Promise.all(
        texts.map(async (text) => {
          const html = await helpers.joined((await helpers.renderParts(text)).body);
          const template = document.createElement("template");
          template.innerHTML = html;
          const found = [...template.content.querySelectorAll(".md-math")];
          return {
            html,
            math: found.map((element): [string, string] => [
              element.localName,
              element.textContent ?? "",
            ]),
            inside: found.flatMap((element) =>
              [...element.querySelectorAll("*")].map((child) => child.localName),
            ),
            text: template.content.textContent ?? "",
          };
        }),
      );
    },
    { texts, url: HELPERS },
  );
}

const body = async (page: Page, text: string) => (await bodies(page, [text]))[0];

test("the two reported cases: a span keeps its backslashes, a block keeps its lines, and `$5 and $10` is text", async ({
  page,
}) => {
  await harness(page);
  const span = await body(page, "Inline $a_i\\,b_i \\\\ c \\{x\\}$ and $5 and $10.\n");
  expect(span.html).toBe(
    '<p>Inline <span class="md-math">$a_i\\,b_i \\\\ c \\{x\\}$</span> and $5 and $10.</p>\n',
  );
  const block = await body(
    page,
    "$$\n\\begin{aligned}\na_1 &= b \\\\\nc_2 &= d\\,e\n\\end{aligned}\n$$\n",
  );
  expect(block.html).toBe(
    '<pre class="md-math">$$\n\\begin{aligned}\na_1 &amp;= b \\\\\nc_2 &amp;= d\\,e\n\\end{aligned}\n$$</pre>\n',
  );
  expect(block.math).toEqual([
    ["pre", "$$\n\\begin{aligned}\na_1 &= b \\\\\nc_2 &= d\\,e\n\\end{aligned}\n$$"],
  ]);
});

/** Formulas with everything Markdown would read, were they not math. */
const FORMULAS = [
  "a_i\\,b_i \\\\ c \\{x\\}",
  "x_1 * y_2 * z_3",
  "*a* **b** _c_ __d__ ~~e~~",
  "a &amp; b &lt; c &#36; &copy;",
  "a < b > c & d",
  "\\frac{1}{2} \\$ \\% \\# \\_ \\\\",
  "`tick` and ``two``",
  "[x](https://example.com) ![y](z.png) [ref]",
  "<b>bold</b> <script>alert(1)</script> <!-- c -->",
  "https://example.com www.example.com a@example.com",
  "a  two  spaces   three",
  "\\left( x \\right) \\| y \\|",
  "f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}",
  "ünïcödé ∑ π 数学 🙂",
];

/**
 * The formulas with something that wins over a span: code spans, a link's
 * and an image's address, and bare URLs. Between a span's dollars each is
 * what it would be without them, and nothing is math ("What wins over a
 * span", below). A block's lines are math all the same.
 */
const WON = new Set([
  "`tick` and ``two``",
  "[x](https://example.com) ![y](z.png) [ref]",
  "https://example.com www.example.com a@example.com",
]);

test("a span and a block show their source exactly as typed, whatever Markdown it would be", async ({
  page,
}) => {
  await harness(page);
  const spans = FORMULAS.map((formula) => `Before $${formula}$ after.\n`);
  const doubles = FORMULAS.map((formula) => `Before $$ ${formula} $$ after.\n`);
  const blocks = FORMULAS.map((formula) => `$$\n${formula}\n  ${formula}\n$$\n`);
  const got = await bodies(page, [...spans, ...doubles, ...blocks]);
  FORMULAS.forEach((formula, i) => {
    const [span, double, block] = [got[i], got[FORMULAS.length + i], got[2 * FORMULAS.length + i]];
    expect(block.math, formula).toEqual([["pre", `$$\n${formula}\n  ${formula}\n$$`]]);
    expect(block.inside, formula).toEqual([]);
    if (WON.has(formula)) {
      expect(span.math, formula).toEqual([]);
      expect(double.math, formula).toEqual([]);
      return;
    }
    expect(span.math, formula).toEqual([["span", `$${formula}$`]]);
    expect(span.text, formula).toBe(`Before $${formula}$ after.\n`);
    expect(double.math, formula).toEqual([["span", `$$ ${formula} $$`]]);
    expect(double.text, formula).toBe(`Before $$ ${formula} $$ after.\n`);
    // Nothing in the math is an element: no emphasis, link, image, code
    // or tag of the document's.
    for (const { inside } of [span, double]) expect(inside, formula).toEqual([]);
  });
  expect([...WON].filter((formula) => !FORMULAS.includes(formula))).toEqual([]);
});

/** A paragraph, and the spans of math pandoc's rule finds in it. */
const SPANS: [string, string[]][] = [
  // The example from the bug report, and pandoc's own.
  ["$5 and $10", []],
  ["It costs $20,000 and $30,000.", []],
  ["$x$", ["$x$"]],
  ["a$x$b", ["$x$"]],
  ["$a$ and $b$", ["$a$", "$b$"]],
  // White space after the opening dollar, or before the closing one.
  ["$ x$", []],
  ["$x $", []],
  ["$\tx$", []],
  ["$x\t$", []],
  ["$ x $", []],
  ["$x $ y$", ["$x $ y$"]],
  // A digit after the closing dollar.
  ["$x$5", []],
  ["$x$5 and $y$", ["$x$5 and $y$"]],
  ["$5$", ["$5$"]],
  ["$x$.", ["$x$"]],
  ["$x$y", ["$x$"]],
  // Escaped dollars open and close nothing.
  ["\\$x$", []],
  ["$x\\$", []],
  ["$x\\$y$", ["$x\\$y$"]],
  ["$x\\\\$", ["$x\\\\$"]],
  ["\\\\$x$", ["$x$"]],
  ["\\$5 and $x$", ["$x$"]],
  // Two dollars inside a paragraph.
  ["a $$x$$ b", ["$$x$$"]],
  ["a $$ x + y $$ b", ["$$ x + y $$"]],
  ["a $$x\\$$ b $$", ["$$x\\$$ b $$"]],
  ["$$ never closed", []],
  ["a $$x$ b", ["$$x$"]],
  // Over a line break, but never over a blank line.
  ["$x\ny$", ["$x\ny$"]],
  ["$x\n\ny$", []],
  // Code is code, even where math opens first.
  ["`$x$`", []],
  ["$a `b$ c` d$", []],
  // Emphasis can't close inside math, and math can be inside emphasis.
  ["*a $b* c$", ["$b* c$"]],
  ["**$x$** and *$y$*", ["$x$", "$y$"]],
  // A link's text may hold math; math that runs past the `]` is math, but
  // not past the link's address.
  ["[a $x$ b](https://example.com/)", ["$x$"]],
  ["[a $x] b$", ["$x] b$"]],
  ["[a $x](https://example.com/) y$", []],
  ["# A heading with $x^2$", ["$x^2$"]],
  ["- an item with $x_i$\n- and $y_i$", ["$x_i$", "$y_i$"]],
  ["> quoted $x$\n> and $a\n> b$", ["$x$", "$a\nb$"]],
  ["| a | b |\n| - | - |\n| $x$ | $5 and $10 |", ["$x$"]],
  ["Shell: $HOME and $PATH, or ${HOME}.", []],
];

test("which `$…$` is a span: pandoc's rule, with what is around it read as Markdown", async ({
  page,
}) => {
  await harness(page);
  const got = await bodies(
    page,
    SPANS.map(([text]) => `${text}\n`),
  );
  SPANS.forEach(([text, spans], i) => {
    expect(
      got[i].math.map(([, source]) => source),
      text,
    ).toEqual(spans);
    expect(
      got[i].math.every(([name]) => name === "span"),
      text,
    ).toBe(true);
  });
  // What is around the math is still Markdown, and what isn't math is
  // read as it was: an escaped dollar is a dollar.
  const html = (text: string) => got[SPANS.findIndex(([source]) => source === text)].html;
  expect(html("**$x$** and *$y$*")).toBe(
    '<p><strong><span class="md-math">$x$</span></strong> and <em><span class="md-math">$y$</span></em></p>\n',
  );
  expect(html("*a $b* c$")).toBe('<p>*a <span class="md-math">$b* c$</span></p>\n');
  expect(html("[a $x$ b](https://example.com/)")).toBe(
    '<p><a href="https://example.com/">a <span class="md-math">$x$</span> b</a></p>\n',
  );
  expect(html("\\$5 and $x$")).toBe('<p>$5 and <span class="md-math">$x$</span></p>\n');
  expect(html("`$x$`")).toBe("<p><code>$x$</code></p>\n");
  expect(html("$a `b$ c` d$")).toBe("<p>$a <code>b$ c</code> d$</p>\n");
  expect(html("[a $x](https://example.com/) y$")).toBe(
    '<p><a href="https://example.com/">a $x</a> y$</p>\n',
  );
  expect(html("$5 and $10")).toBe("<p>$5 and $10</p>\n");
  // An image's alternative text keeps the math's source.
  const image = await body(page, "![the $a_1$ term](https://example.com/a.png)\n");
  expect(image.html).toBe(
    '<p><img src="https://example.com/a.png" alt="the $a_1$ term"></p>\n',
  );
});

// What wins over a span: a bare URL, an autolink, a code span, and a link's
// or an image's address. A span neither opens nor closes inside one, and
// the search for its closing dollar gives up at the first one after it
// opens.

/** The three reported rows: the Markdown, and the body it should give. */
const REPORTED_ROWS: [string, string][] = [
  // The whole URL is one link, and nothing is math.
  [
    "Query https://graph.example.com/v1.0/users?$select=displayName&$top=5 here.",
    '<p>Query <a href="https://graph.example.com/v1.0/users?$select=displayName&amp;$top=5">https://graph.example.com/v1.0/users?$select=displayName&amp;$top=5</a> here.</p>\n',
  ],
  // `$LIMIT` is code, and `$10` is text.
  ["The $10 plan sets `$LIMIT` to 5.", "<p>The $10 plan sets <code>$LIMIT</code> to 5.</p>\n"],
  // "the shop" links to its address, and `$5` is text.
  [
    "Pay $5 at [the shop](https://pay.example/$id) now.",
    '<p>Pay $5 at <a href="https://pay.example/$id">the shop</a> now.</p>\n',
  ],
];

test("the three reported rows: a URL, a code span and a link's address each win over a price's dollar", async ({
  page,
}) => {
  await harness(page);
  const got = await bodies(
    page,
    REPORTED_ROWS.map(([text]) => `${text}\n`),
  );
  REPORTED_ROWS.forEach(([text, html], i) => {
    expect(got[i].html, text).toBe(html);
    expect(got[i].math, text).toEqual([]);
  });
});

/** More of the rule: a paragraph, and its body. */
const WINS: [string, string][] = [
  // An autolink: alone, after a price, and with an email address.
  ["<https://x.example/$a$>", '<p><a href="https://x.example/$a$">https://x.example/$a$</a></p>\n'],
  [
    "Pay $5 <https://x.example/$a$> now.",
    '<p>Pay $5 <a href="https://x.example/$a$">https://x.example/$a$</a> now.</p>\n',
  ],
  [
    "Pay $5 <a$b@example.com> now$",
    '<p>Pay $5 <a href="mailto:a$b@example.com">a$b@example.com</a> now$</p>\n',
  ],
  // A bare URL in a link's text: no span opens in it, and the link is the
  // link's, alone and after a price.
  [
    "[Graph https://graph.example.com/v1.0/users?$select=a&$top=5](https://example.com/)",
    '<p><a href="https://example.com/">Graph https://graph.example.com/v1.0/users?$select=a&amp;$top=5</a></p>\n',
  ],
  [
    "Pay $5 [at https://shop.example/?$top=5](https://example.com/) now$",
    '<p>Pay $5 <a href="https://example.com/">at https://shop.example/?$top=5</a> now$</p>\n',
  ],
  // Math that closes before a code span, a URL or a link keeps both.
  ["$x$ and `$y`", '<p><span class="md-math">$x$</span> and <code>$y</code></p>\n'],
  ["a $$x$$ then `$$y$$`", '<p>a <span class="md-math">$$x$$</span> then <code>$$y$$</code></p>\n'],
  [
    "$x$ at https://x.example/?$top=5",
    '<p><span class="md-math">$x$</span> at <a href="https://x.example/?$top=5">https://x.example/?$top=5</a></p>\n',
  ],
  [
    "$x$ in [a](https://x.example/$id)",
    '<p><span class="md-math">$x$</span> in <a href="https://x.example/$id">a</a></p>\n',
  ],
  // A span that opens after a URL or an autolink has ended.
  [
    "See https://x.example/?$top=5, then $x$.",
    '<p>See <a href="https://x.example/?$top=5">https://x.example/?$top=5</a>, then <span class="md-math">$x$</span>.</p>\n',
  ],
  [
    "<https://x.example/$a> then $b$.",
    '<p><a href="https://x.example/$a">https://x.example/$a</a> then <span class="md-math">$b$</span>.</p>\n',
  ],
  // A URL with no dollar in it ends the search too.
  [
    "Pay $5 at https://shop.example/ or $x$.",
    '<p>Pay $5 at <a href="https://shop.example/">https://shop.example/</a> or <span class="md-math">$x$</span>.</p>\n',
  ],
  [
    "Pay $5 for www.shop.example$x",
    '<p>Pay $5 for <a href="http://www.shop.example">www.shop.example</a>$x</p>\n',
  ],
  // An image's address, and `$$` spans.
  [
    "Costs $5 ![chart](https://x.example/$id.png) now.",
    '<p>Costs $5 <img src="https://x.example/$id.png" alt="chart"> now.</p>\n',
  ],
  ["a $$ `x` $$ b", "<p>a $$ <code>x</code> $$ b</p>\n"],
  // What would be none of them is math's: an escaped backtick, one that
  // nothing closes, and brackets with no address.
  ["$a \\`b$ and `c`", '<p><span class="md-math">$a \\`b$</span> and <code>c</code></p>\n'],
  ["$a ` b$", '<p><span class="md-math">$a ` b$</span></p>\n'],
  [
    "$[a, b]$ and $(c]$",
    '<p><span class="md-math">$[a, b]$</span> and <span class="md-math">$(c]$</span></p>\n',
  ],
  // In a heading, whose id is from what it shows, and in a table's cells.
  [
    "# Query https://x.example/?$top=5 for $x$",
    '<h1 id="query-httpsxexampletop5-for-x">Query <a href="https://x.example/?$top=5">https://x.example/?$top=5</a> for <span class="md-math">$x$</span></h1>\n',
  ],
  [
    "| https://x.example/?$top=5 | $5 `$a` |\n| - | - |\n| $x$ | [b](c$) $y$ |",
    '<table>\n<thead>\n<tr>\n<th><a href="https://x.example/?$top=5">https://x.example/?$top=5</a></th>\n<th>$5 <code>$a</code></th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td><span class="md-math">$x$</span></td>\n<td><a href="c$">b</a> <span class="md-math">$y$</span></td>\n</tr>\n</tbody>\n</table>\n',
  ],
];

test("what wins over a span: autolinks, a bare URL in a link's text, and math that closes before them or opens after them", async ({
  page,
}) => {
  await harness(page);
  const got = await bodies(
    page,
    WINS.map(([text]) => `${text}\n`),
  );
  WINS.forEach(([text, html], i) => {
    expect(got[i].html, text).toBe(html);
    expect(got[i].inside, text).toEqual([]);
  });
});

test("what a span can't hold is found once a paragraph, however many dollars ask: long lines of prices, URLs, code spans and links", async ({
  page,
}) => {
  await harness(page);
  const texts = [
    // Each price's search ends at a URL whose dollar would close it.
    `${"Pay $5 at https://x.example/?$top=5 ".repeat(20_000)}\n\nend\n`,
    // Each span's at a code span, a link's address or an autolink.
    `${"$a `b` c$ ".repeat(50_000)}\n\nend\n`,
    `${"$a [b](c) d$ ".repeat(40_000)}\n\nend\n`,
    `${"$a <https://x.example/> b$ ".repeat(20_000)}\n\nend\n`,
    // Every dollar a closer, after a backtick that opens a code span or
    // closes one.
    `${"`$x ".repeat(100_000)}\n\nend\n`,
    // Brackets and parentheses that are no link, before one closing
    // dollar.
    `${"$a [](".repeat(50_000)}b$\n\nend\n`,
  ];
  const took = await page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      await helpers.renderParts("warm up: $x$ `y` [z](w) https://v.example/\n");
      const times: number[] = [];
      for (const text of texts) {
        const from = performance.now();
        const { body } = await helpers.renderParts(text);
        times.push(performance.now() - from);
        if (!body.chunks.join("").includes("<p>end</p>")) throw new Error("the end is missing");
      }
      return times;
    },
    { texts, url: HELPERS },
  );
  // Each takes well under a second. Found again for each dollar, the
  // first alone would take minutes.
  for (const ms of took) expect(ms).toBeLessThan(10_000);
  test.info().annotations.push({
    type: "times",
    description: took.map((ms) => `${Math.round(ms)} ms`).join(", "),
  });
});

test("a block: from a line that starts with `$$` to one that ends with it, in a quote or a list item too, with every line between kept", async ({
  page,
}) => {
  await harness(page);
  const blocks: [string, string][] = [
    // On one line, and with the formula on the dollars' own lines.
    ["$$x = y$$\n", '<pre class="md-math">$$x = y$$</pre>\n'],
    ["$$ x\n  = y $$\n", '<pre class="md-math">$$ x\n  = y $$</pre>\n'],
    // Its own indentation, up to three spaces, and its lines', as typed.
    ["   $$\n     x\n   $$\n", '<pre class="md-math">   $$\n     x\n   $$</pre>\n'],
    // Lines that would be other blocks, were they not math.
    [
      "$$\na\n- b\n+ c\n1. d\n# e\n> f\n---\n===\n| g | h |\n```\n<div>\n    i\n$$\n",
      '<pre class="md-math">$$\na\n- b\n+ c\n1. d\n# e\n&gt; f\n---\n===\n| g | h |\n```\n&lt;div&gt;\n    i\n$$</pre>\n',
    ],
    // It ends the paragraph before it, and the line after it is the next.
    [
      "Before *it*\n$$\nx\n$$\nafter *it*\n",
      '<p>Before <em>it</em></p>\n<pre class="md-math">$$\nx\n$$</pre>\n<p>after <em>it</em></p>\n',
    ],
    // In a quote and in a list item, without their marks and indentation.
    [
      "> $$\n> x\n>   y\n> $$\n",
      '<blockquote>\n<pre class="md-math">$$\nx\n  y\n$$</pre>\n</blockquote>\n',
    ],
    [
      "- item\n\n  $$\n  x\n    y\n  $$\n\n- next\n",
      '<ul>\n<li>\n<p>item</p>\n<pre class="md-math">$$\nx\n  y\n$$</pre>\n</li>\n<li>\n<p>next</p>\n</li>\n</ul>\n',
    ],
    // Two in a row, and CRLF line endings, read as line breaks.
    [
      "$$\na\n$$\n$$\nb\n$$\n",
      '<pre class="md-math">$$\na\n$$</pre>\n<pre class="md-math">$$\nb\n$$</pre>\n',
    ],
    ["$$\r\na\r\n$$\r\n", '<pre class="md-math">$$\na\n$$</pre>\n'],
  ];
  const got = await bodies(
    page,
    blocks.map(([text]) => text),
  );
  blocks.forEach(([text, html], i) => expect(got[i].html, text).toBe(html));

  // Not a block: read as Markdown, where a span may still be math.
  const others: [string, string][] = [
    // No closing line before a blank line, or before the end.
    ["$$\nx\n\ny\n$$\n", "<p>$$\nx</p>\n<p>y\n$$</p>\n"],
    ["$$\nnever *closed*\n", "<p>$$\nnever <em>closed</em></p>\n"],
    // Text after the closing dollars: a span, whose lines stay lines.
    [
      "$$\nx\n$$ (1)\n",
      '<p><span class="md-math">$$\nx\n$$</span> (1)</p>\n',
    ],
    // Text before the opening dollars: the same.
    [
      "where $$\nx\n$$\n",
      '<p>where <span class="md-math">$$\nx\n$$</span></p>\n',
    ],
    // Four spaces in: a code block, as it was.
    ["    $$\n    x\n    $$\n", '<pre class="md-code md-indented"><code>$$\nx\n$$</code></pre>\n'],
    // Escaped dollars: no block, though the second is a span, from its
    // first dollar to its last, which nothing escapes.
    ["\\$$\nx\n$$\n", "<p>$$\nx\n$$</p>\n"],
    ["$$\nx\n\\$$\n", '<p><span class="md-math">$$\nx\n\\$$</span></p>\n'],
    // A quote's block ends with the quote.
    ["> $$\n> x\n\n$$\n", "<blockquote>\n<p>$$\nx</p>\n</blockquote>\n<p>$$</p>\n"],
    // Inside a code block, nothing is math.
    ["```\n$$\nx\n$$\n$y$\n```\n", '<pre class="md-code"><code>$$\nx\n$$\n$y$</code></pre>\n'],
  ];
  const rest = await bodies(
    page,
    others.map(([text]) => text),
  );
  others.forEach(([text, html], i) => expect(rest[i].html, text).toBe(html));
});

/** A document with every kind of math, among ordinary Markdown. */
const DOC = [
  "# Notes on $e^{i\\pi}$",
  "The identity $e^{i\\pi} + 1 = 0$ costs $5, not $10, and \\$3 is text.",
  "$$\n\\begin{aligned}\na_1 &= b_1 \\\\\nc_2 &= d\\,e_2\n\\end{aligned}\n$$",
  "> Quoted: $x_i * y_i * z_i$",
  "- an item with $\\{a, b\\}$\n\n  $$\n  \\sum_{i=1}^{n} i\n  $$",
  "| term | value |\n| - | - |\n| $x^2$ | $4 |",
  "After *all* that.",
  "",
].join("\n\n");
const DOC_MATH: [string, string][] = [
  ["span", "$e^{i\\pi}$"],
  ["span", "$e^{i\\pi} + 1 = 0$"],
  ["pre", "$$\n\\begin{aligned}\na_1 &= b_1 \\\\\nc_2 &= d\\,e_2\n\\end{aligned}\n$$"],
  ["span", "$x_i * y_i * z_i$"],
  ["span", "$\\{a, b\\}$"],
  ["pre", "$$\n\\sum_{i=1}^{n} i\n$$"],
  ["span", "$x^2$"],
];

/** The math in the page, as the reader sees it. */
function drawn() {
  const style = (element: Element) => {
    const { fontFamily, fontSize, fontWeight, fontStyle, color, backgroundColor, whiteSpace } =
      getComputedStyle(element);
    return { fontFamily, fontSize, fontWeight, fontStyle, color, backgroundColor, whiteSpace };
  };
  return {
    math: [...document.querySelectorAll(".md-math")].map((element) => ({
      name: element.localName,
      text: element.textContent,
      // As the page lays it out: a block's lines are lines.
      shown: (element as HTMLElement).innerText,
      lines: Math.round(
        element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
      ),
      style: style(element),
    })),
    paragraph: style(document.querySelector("p")!),
    quote: style(document.querySelector("blockquote p")!),
    cell: style(document.querySelector("td")!),
    text: document.body.innerText,
  };
}

test("the exported page shows math as live preview does: its source, in the text's own font and colour, a block's lines as lines", async ({
  page,
}) => {
  await harness(page);
  const { html } = await exported(page, DOC, { theme: "light" });
  const shown = await show(page, html);
  const got = await shown.evaluate(drawn);
  expect(got.math.map(({ name, text }) => [name, text])).toEqual(DOC_MATH);
  for (const math of got.math) {
    // As typed, on the page as in the file: nothing typeset, no element
    // of its own inside, and white space kept.
    expect(math.shown).toBe(math.text);
    expect(math.style.whiteSpace).toBe("break-spaces");
    // The paragraph's own font and colour, on no background of its own. A
    // heading's math is the heading's, a quote's the quote's, muted and
    // italic, and a table's the table's, a little smaller.
    if (math.text === "$e^{i\\pi}$") continue;
    const block =
      math.text === "$x_i * y_i * z_i$"
        ? got.quote
        : math.text === "$x^2$"
          ? got.cell
          : got.paragraph;
    expect({ ...math.style, whiteSpace: "" }).toEqual({ ...block, whiteSpace: "" });
  }
  expect(got.paragraph.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(got.math.map((math) => math.lines)).toEqual([1, 1, 6, 1, 1, 3, 1]);
  // The dollars that aren't math are text, with the escaped one's
  // backslash gone, as Markdown has it.
  expect(got.text).toContain("costs $5, not $10, and $3 is text.");
  expect(got.text).toContain("$4");
  await shown.close();
});

test("in the app: HTML…, PDF… and Print… keep math as typed, and the tab keeps its text", async ({
  page,
}) => {
  const path = "/notes/math.md";
  const errors = await start(page, { files: { [path]: DOC } });
  await openTab(page, path);
  const before = await tabAndRust(page);
  await exportWith(page, "HTML…", "/out/math.html");
  await expect(status(page)).toHaveText("Exported math.html");
  await exportWith(page, "PDF…", "/out/math.pdf");
  await expect(status(page)).toHaveText("Exported math.pdf");
  await exportWith(page, "Print…");
  await expect(status(page)).toHaveText("Opened the print dialog");

  const model = await rust(page);
  expect(model.prints.map((print) => print.command)).toEqual(["export_pdf", "print_export"]);
  const pages = [
    model.files["/out/math.html"],
    ...model.prints.map((print) => print.view?.html ?? ""),
  ];
  const found = await page.evaluate(
    (pages) =>
      pages.map((html) => {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        return [...parsed.querySelectorAll(".md-math")].map((element) => [
          element.localName,
          element.textContent,
        ]);
      }),
    pages,
  );
  expect(found).toEqual([DOC_MATH, DOC_MATH, DOC_MATH]);
  for (const html of pages) expect(html).toContain("costs $5, not $10, and $3 is text.");
  // The view PDF… and Print… print lays the math out as the page does: a
  // block's lines are lines.
  await page.emulateMedia({ media: "print" });
  const lines = await page.evaluate(() => {
    const root = document.querySelector(".md-print-view")?.shadowRoot;
    if (!root) throw new Error("no print view");
    return [...root.querySelectorAll(".md-math")].map((element) =>
      Math.round(
        element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
      ),
    );
  });
  expect(lines).toEqual([1, 1, 6, 1, 1, 3, 1]);
  await page.emulateMedia({ media: null });
  // Exporting changed nothing about the tab or its text.
  expect(await tabAndRust(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test("a long document of dollars is read once, not once for each: thousands of lines that open a block and never close it", async ({
  page,
}) => {
  await harness(page);
  const lines = 100_000;
  const texts = [
    // One paragraph: the paragraph rule asks about a block at each line.
    `${"$$ a\n".repeat(lines)}\nend\n`,
    // The same lines, each ending the block before it: a heading between.
    `${"$$ a\n# h\n".repeat(lines / 4)}\nend\n`,
    // One line of spans that open and never close.
    `${"$a ".repeat(lines)}\n\nend\n`,
    // And of `$$` that never closes, each after an escaped one.
    `${"\\$$ a $".repeat(lines)}\n\nend\n`,
  ];
  const took = await page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      await helpers.renderParts("warm up: $x$\n");
      const times: number[] = [];
      for (const text of texts) {
        const from = performance.now();
        const { body } = await helpers.renderParts(text);
        times.push(performance.now() - from);
        if (!body.chunks.join("").includes("<p>end</p>")) throw new Error("the end is missing");
      }
      return times;
    },
    { texts, url: HELPERS },
  );
  // Read line by line and character by character, each takes well under a
  // second. Read again from every dollar, the first alone takes minutes.
  for (const ms of took) expect(ms).toBeLessThan(10_000);
  test.info().annotations.push({
    type: "times",
    description: took.map((ms) => `${Math.round(ms)} ms`).join(", "),
  });
});
