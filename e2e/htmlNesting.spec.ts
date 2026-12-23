import { expect, test } from "@playwright/test";

import type { Input, Result, Tree } from "./htmlPage.ts";
import { harness, HELPERS, type Helpers, run, runAll, type Watch } from "./htmlRun.ts";

// How a document's HTML nests (src/html/read.ts), in the harness page: the
// inline rule, the block rule, an element left open over the blocks after
// it, and input made to be slow or deep.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

test.afterEach(() => {
  expect(watch).toEqual({ ran: [], requests: [] });
});

const clean = (result: Result) => [...result.domViolations, ...result.htmlViolations];

/** What each tag of a run is: its type, and its pair's index if it has one. */
function inline(page: import("@playwright/test").Page, runs: string[][]) {
  return page.evaluate(
    async ({ runs, url }) => {
      const html = await ((await import(url)) as Helpers).html();
      return runs.map((tags) =>
        html
          .readInline(tags)
          .map((tag) => ("pair" in tag ? `${tag.type}:${tag.pair}` : tag.type === "text" ? "source" : tag.type)),
      );
    },
    { runs, url: HELPERS },
  );
}

/** [a run's tags, what each is]. */
const RUNS: [string[], string[]][] = [
  [["<b>", "</b>"], ["open:1", "close:0"]],
  [["<B>", "</b>"], ["open:1", "close:0"]],
  [["<b >", "</b\n>"], ["open:1", "close:0"]],
  [["<b>", "<i>", "</i>", "</b>"], ["open:3", "open:2", "close:1", "close:0"]],
  [["<b>", "</b>", "<b>", "</b>"], ["open:1", "close:0", "open:3", "close:2"]],
  // Pairs nest and never cross: what is left over is source.
  [["<b>", "<i>", "</b>", "</i>"], ["open:2", "source", "close:0", "source"]],
  [["<b>", "<b>", "</b>"], ["source", "open:2", "close:1"]],
  [["<b>", "</b>", "</b>"], ["open:1", "close:0", "source"]],
  [["<b>"], ["source"]],
  [["</b>"], ["source"]],
  [["</b>", "<b>"], ["source", "source"]],
  [["<i>", "<b>", "<u>", "</i>"], ["open:3", "source", "source", "close:0"]],
  [["<span>", "<kbd>", "</span>", "</kbd>"], ["open:2", "source", "close:0", "source"]],
  // No end tag is needed, and none is taken.
  [["<br>", "<hr>", "<wbr>", "<img src=a.png>"], ["void", "void", "void", "void"]],
  [["<br/>", "<br />", "<BR>"], ["void", "void", "void"]],
  [["</br>", "</img>", "</hr>", "</wbr>"], ["source", "source", "source", "source"]],
  [["<b>", "<br>", "</b>"], ["open:2", "void", "close:0"]],
  // Read, but not drawn.
  [["<a>", "</a>"], ["hidden:1", "hidden:0"]],
  [["<a href=javascript:alert(1)>", "<b>", "</b>", "</a>"], ["hidden:3", "open:2", "close:1", "hidden:0"]],
  [["<a href=x.md>", "</a>"], ["open:1", "close:0"]],
  [["<td>", "</td>"], ["hidden:1", "hidden:0"]],
  [["<table>", "<tr>", "<td>", "</td>", "</tr>", "</table>"], ["open:5", "open:4", "open:3", "close:2", "close:1", "close:0"]],
  // Not allowed, or not a tag.
  [["<script>", "</script>"], ["source", "source"]],
  // What is inside an element whose content isn't HTML is source, up to
  // its end tag, or to the run's end: `</b>` here is the script's.
  [["<b>", "<script>", "</b>", "</script>"], ["source", "source", "source", "source"]],
  [["<b>", "<script>", "</script>", "</b>"], ["open:3", "source", "source", "close:0"]],
  [["<script>", "<b>", "</b>", "</script>", "<b>", "</b>"], ["source", "source", "source", "source", "open:5", "close:4"]],
  [["<script>", "<img src=a.png>", "<br>", "<a href=https://example.com/>", "</a>"], Array<string>(5).fill("source")],
  [["<SCRIPT type=x>", "<b>", "</Script\n>", "<b>", "</b>"], ["source", "source", "source", "open:4", "close:3"]],
  [["<script/>", "<b>", "</b>"], ["source", "source", "source"]],
  [["<style>", "</script>", "<b>", "</b>", "</style>", "<i>", "</i>"], ["source", "source", "source", "source", "source", "open:6", "close:5"]],
  [["<script>", "<b title='</script>'>", "</b>"], ["source", "source", "source"]],
  [["<script>", "<!-- </script> -->", "<b>", "</b>"], ["source", "source", "source", "source"]],
  ...["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"].map(
    (name): [string[], string[]] => [
      [`<${name}>`, "<b>", "<img src=a.png>", "</b>", `</${name}>`, "<i>", "</i>"],
      ["source", "source", "source", "source", "source", "open:6", "close:5"],
    ],
  ),
  [["<!-- c -->", "<?pi?>", "<!DOCTYPE x>", "<![CDATA[x]]>"], ["source", "source", "source", "source"]],
  [["<b>x", "x<b>", "<b><i>", "", "<", "<b", "b>", " <b>", "<b> "], Array<string>(9).fill("source")],
  [["<b>x", "</b>"], ["source", "source"]],
];

test("inline: a start tag pairs with the next end tag of its name, pairs nest, and what pairs with nothing is source", async ({
  page,
}) => {
  const read = await inline(page, RUNS.map(([tags]) => tags));
  read.forEach((types, i) => expect(types, JSON.stringify(RUNS[i][0])).toEqual(RUNS[i][1]));

  // Through the writers: the unpaired tags are text, exactly as typed.
  const results = await runAll(page, RUNS.map(([tags]): Input => ({ inline: tags })));
  results.forEach((result, i) => {
    const [tags, types] = RUNS[i];
    const label = JSON.stringify(tags);
    expect(clean(result), label).toEqual([]);
    expect(result.domText, label).toBe(tags.filter((_, j) => types[j] === "source").join(""));
    expect(result.parsedText, label).toBe(result.domText);
  });
});

/** [a block, what the string writer writes, what it leaves open]. */
const BLOCKS: [string, string, string[]][] = [
  ["<b>x</b>", "<b>x</b>", []],
  ["<div><p>x</p></div>", "<div><p>x</p></div>", []],
  // An end tag closes its element and those inside it.
  ["<div><b>x</div>y", "<div><b>x</b></div>y", []],
  ["<i><b>x</i>y</b>z", "<i><b>x</b></i>yz", []],
  ["<div><span><b><i>x</div>y", "<div><span><b><i>x</i></b></span></div>y", []],
  ["<b>1<b>2</b>3</b>4", "<b>1<b>2</b>3</b>4", []],
  // One that closes nothing is dropped.
  ["</b>x", "x", []],
  ["x</div></p></b>y", "xy", []],
  ["<b>x</i>y</b>", "<b>xy</b>", []],
  ["</br></hr></img></wbr>x", "x", []],
  // What is still open stays open.
  ["<b>x", "<b>x", ["b"]],
  ["<div><p><b>x", "<div><p><b>x", ["div", "p", "b"]],
  ["<details>\n<summary>More</summary>\n", "<details>\n<summary>More</summary>\n", ["details"]],
  // HTML's optional end tags.
  ["<ul><li>a<li>b</ul>", "<ul><li>a</li><li>b</li></ul>", []],
  ["<ol><li>a<ul><li>b<li>c</ul><li>d</ol>", "<ol><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ol>", []],
  ["<li>a<li>b", "<li>a</li><li>b", ["li"]],
  ["<ul><li><b>a<li>b</ul>", "<ul><li><b>a</b></li><li>b</li></ul>", []],
  // As HTML has it: a div doesn't stop a `li` from ending the one before.
  ["<ul><li><div>a<li>b</div></ul>", "<ul><li><div>a</div></li><li>b</li></ul>", []],
  ["<ul><li><blockquote>a<li>b</blockquote></ul>", "<ul><li><blockquote>a<li>b</li></blockquote></li></ul>", []],
  ["<p>a<p>b", "<p>a</p><p>b", ["p"]],
  ["<p>a<div>b</div>c", "<p>a</p><div>b</div>c", []],
  ["<p>a<ul><li>b</ul>c</p>d", "<p>a</p><ul><li>b</li></ul>cd", []],
  ["<p>a<b>b<p>c", "<p>a<b>b</b></p><p>c", ["p"]],
  ["<p>a<h2>b</h2>", "<p>a</p><h2>b</h2>", []],
  ["<p>a<hr>b", "<p>a</p><hr>b", []],
  ["<p>a<pre>b</pre>", "<p>a</p><pre>b</pre>", []],
  ["<p>a<table><tr><td><p>b</table>", "<p>a</p><table><tr><td><p>b</p></td></tr></table>", []],
  ["<p>a<span>b<br>c<img src=a.png>", '<p>a<span>b<br>c<img src="local:a.png">', ["p", "span"]],
  ["<h1>a<h2>b", "<h1>a</h1><h2>b", ["h2"]],
  ["<h1><b>a<h2>b", "<h1><b>a<h2>b", ["h1", "b", "h2"]],
  ["<dl><dt>a<dd>b<dd>c<dt>d</dl>", "<dl><dt>a</dt><dd>b</dd><dd>c</dd><dt>d</dt></dl>", []],
  ["<ruby>漢<rp>(<rt>kan<rp>)</ruby>", "<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby>", []],
  ["<table><tr><td>a<td>b<tr><td>c</table>", "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>", []],
  [
    "<table><caption>c<thead><tr><th>h<tbody><tr><td>a<tfoot><tr><td>f</table>",
    "<table><caption>c</caption><thead><tr><th>h</th></tr></thead><tbody><tr><td>a</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>",
    [],
  ],
  ["<table><tr><td><table><tr><td>a<td>b</table><td>c</table>", "<table><tr><td><table><tr><td>a</td><td>b</td></tr></table></td><td>c</td></tr></table>", []],
  ["<table><tr><td><b>a<td>b", "<table><tr><td><b>a</b></td><td>b", ["table", "tr", "td"]],
  ['<a href="x">1<a href="y">2', '<a href="x">1</a><a href="y">2', ["a"]],
  ['<a href="x"><b>1<a href="y">2</a></a>', '<a href="x"><b>1</b></a><a href="y">2</a>', []],
  // A part of a table with no table around it: read, not drawn.
  ["<td>x</td>", "x", []],
  ["<tr><td>a<td>b", "ab", ["(tr)", "(td)"]],
  ["<caption>c</caption><thead><tbody><tfoot><th>x", "cx", ["(tfoot)", "(th)"]],
  // A link with nowhere to go: read, not drawn.
  ["<a>x</a>", "x", []],
  ["<a href='javascript:alert(1)'><b>x</b>y", "<b>x</b>y", ["(a)"]],
  // Not allowed: text, and the allowed ones around it nest as before.
  ["<b><script>x</script></b>", "<b>&lt;script&gt;x&lt;/script&gt;</b>", []],
  ["<b><font color=red>x</b></font>", "<b>&lt;font color=red&gt;x</b>&lt;/font&gt;", []],
  // Tag names in any letter case.
  ["<DIV><B>x</b></Div>", "<div><b>x</b></div>", []],
  // A line break straight after <pre> isn't content.
  ["<pre>\nx\n</pre>", "<pre>x\n</pre>", []],
  ["<pre>\n\nx</pre>", "<pre>\n\nx</pre>", []],
  ["<pre><code>\nx</code></pre>", "<pre><code>\nx</code></pre>", []],
];

test("a block: an end tag closes its element and those inside it, a stray one is dropped, HTML's optional end tags are supplied, and what is open stays open", async ({
  page,
}) => {
  const results = await runAll(page, BLOCKS.map(([block]): Input => ({ block })));
  results.forEach((result, i) => {
    const [block, html, open] = BLOCKS[i];
    expect(clean(result), block).toEqual([]);
    expect(result.html, block).toBe(html);
    expect(result.open, block).toEqual(open);
  });
});

test("a block that is only end tags says so, for live preview to hide it", async ({ page }) => {
  const cases: [string, boolean][] = [
    ["</details>", true],
    ["</details>\n", true],
    [" </div>\n</details>\t\n", true],
    ["</DETAILS >", true],
    ["</br>", true],
    ["</details>x", false],
    ["x</details>", false],
    ["</details><br>", false],
    ["<b></b>", false],
    ["</details><!-- c -->", false],
    // Not an allowed element's end tag: text.
    ["</script>", false],
    ["</", false],
    ["", false],
    ["\n", false],
    ["&nbsp;</div>", false],
  ];
  const results = await runAll(page, cases.map(([block]): Input => ({ block })));
  results.forEach((result, i) => {
    const [block, only] = cases[i];
    expect(result.onlyEndTags, JSON.stringify(block)).toBe(only);
    if (only) expect(result.html.trim(), block).toBe("");
  });
});

const README = `<details>
<summary>More</summary>

Hidden **text**

</details>

After
`;

const element = (name: string, children: Tree[], attributes = {}): Tree => ({
  name,
  attributes,
  children,
});

test("the README pattern: a details left open by one block holds the Markdown after it in the export, up to its end tag in a later block", async ({
  page,
}) => {
  const exported = await run(page, { markdown: README, parser: "markdown-it" });
  expect(clean(exported)).toEqual([]);
  expect(exported.parsed).toEqual([
    element("details", ["\n", element("summary", ["More"]), "\nHidden text\n"]),
    "\nAfter\n",
  ]);
  // The DOM writer, given the same pieces, makes the same tree.
  expect(exported.dom).toEqual(exported.parsed);

  // Live preview reads each block on its own: the first is the element,
  // closed where the block ends, and the last draws nothing.
  const preview = await run(page, { markdown: README, parser: "lezer" });
  expect(clean(preview)).toEqual([]);
  expect(preview.dom).toEqual([
    element("details", ["\n", element("summary", ["More"])]),
    "\n\nHidden **text**\n\n\n\nAfter\n",
  ]);
  const blocks = await runAll(page, [
    { block: "<details>\n<summary>More</summary>" },
    { block: "</details>" },
  ]);
  expect(blocks.map(({ open, onlyEndTags }) => ({ open, onlyEndTags }))).toEqual([
    { open: ["details"], onlyEndTags: false },
    { open: [], onlyEndTags: true },
  ]);
});

test("an element left open ends with the quote, list item or document it is in, and an end tag closes nothing outside its own", async ({
  page,
}) => {
  const cases: [string, Tree[]][] = [
    // Never closed: to the document's end.
    ["<details>\n\nIn\n", [element("details", ["\nIn\n"])]],
    // In a quote: to the quote's end.
    [
      "> <details>\n> <summary>S</summary>\n>\n> In\n\nOut\n",
      [element("details", ["\n", element("summary", ["S"]), "\nIn\n"]), "Out\n"],
    ],
    // In a list item: to the item's end.
    [
      "- <details>\n\n  In\n\n- Next\n\nOut\n",
      [element("details", ["\nIn\n"]), "Next\nOut\n"],
    ],
    // An end tag inside a quote doesn't close what is open outside it.
    [
      "<details>\n\n> </details>\n> Quoted\n\nStill in\n\n</details>\n\nOut\n",
      [element("details", ["\n\nQuoted\nStill in\n"]), "\nOut\n"],
    ],
    // Nor does one after a quote close what the quote left open.
    ["> <div>\n>\n> In\n\n</div>\n\nOut\n", [element("div", ["\nIn\n"]), "\nOut\n"]],
    // Two open, closed in two later blocks.
    [
      '<div align="center">\n<details>\n\nA\n\n</details>\n\nB\n\n</div>\n\nC\n',
      [
        element("div", ["\n", element("details", ["\nA\n"]), "\nB\n"], { align: "center" }),
        "\nC\n",
      ],
    ],
    // One end tag closes the element and the one left open inside it.
    ["<div>\n<b>\n\nA\n\n</div>\n\nB\n", [element("div", ["\n", element("b", ["\nA\n"])]), "\nB\n"]],
  ];
  const results = await runAll(
    page,
    cases.map(([markdown]): Input => ({ markdown, parser: "markdown-it" })),
  );
  results.forEach((result, i) => {
    const [markdown, tree] = cases[i];
    expect(clean(result), markdown).toEqual([]);
    expect(result.parsed, markdown).toEqual(tree);
    expect(result.dom, markdown).toEqual(tree);
  });
});

test("OpenBlocks carries what is open from block to block, counts the elements open around a quote towards the cap, and closes what a container leaves open", async ({
  page,
}) => {
  const out = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    const options = { localImage: () => null };
    const write = (pieces: Parameters<typeof html.writeString>[0]) =>
      html.writeString(pieces, options);
    const blocks = new html.OpenBlocks();
    const first = blocks.block("<div><details>");
    const second = blocks.block("</details><p>");
    blocks.enter();
    const quoted = blocks.block("</div><b><i>");
    const left = write(blocks.leave());
    const third = blocks.block("</div>x");
    const end = write(blocks.leave());

    // 99 open outside a quote: one more fits inside it.
    const deep = new html.OpenBlocks();
    deep.block("<div>".repeat(99));
    deep.enter();
    const inside = deep.block("<b><i>x</i></b>");
    return {
      first: [write(first.pieces), html.endTags(first.open)],
      second: [write(second.pieces), html.endTags(second.open)],
      quoted: [write(quoted.pieces), left],
      third: [write(third.pieces), end],
      inside: write(inside.pieces),
      max: html.MAX_DEPTH,
    };
  }, HELPERS);
  expect(out).toEqual({
    first: ["<div><details>", "</details></div>"],
    second: ["</details><p>", "</p></div>"],
    quoted: ["<b><i>", "</i></b>"],
    third: ["</p></div>x", ""],
    inside: "<b>&lt;i&gt;x&lt;/i&gt;</b>",
    max: 100,
  });
});

/** The time each kind of input may take, in ms. They take a tenth of it. */
const LIMIT = 3000;

function timed(label: string, result: Result) {
  expect(result.ms, label).toBeLessThan(LIMIT);
  test.info().annotations.push({ type: "time", description: `${label}: ${result.ms.toFixed(0)} ms` });
}

test("10,000 nested tags are capped at 100 elements, the rest shown as source, with no overflow, in a block, in a run of inline tags and through both Markdown parsers", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const N = 10_000;
  const nested = (open: string, close: string, n = N) => `${open.repeat(n)}x${close.repeat(n)}`;
  // A paragraph with more than MAX_SECTION_MARKS marks (each `<` is one)
  // isn't read for inline markdown in the editor, HTML included
  // (src/editor/sectionLimits.ts), so the editor's parser has its paragraph
  // within the limits: 450 levels, 900 `<`.
  const WITHIN = 450;
  const inputs: [string, Input, number][] = [
    ["a block of divs", { block: nested("<div>", "</div>") }, N - 100],
    ["a block of b", { block: nested("<b>", "</b>") }, N - 100],
    ["a block of mixed tags", { block: nested("<div><b><span>", "</span></b></div>") }, 3 * N - 100],
    ["a block never closed", { block: "<div>".repeat(N) }, N - 100],
    ["a block of blockquotes and lists", { block: nested("<blockquote><ul><li>", "</li></ul></blockquote>") }, 3 * N - 100],
    ["a block of tables", { block: nested("<table><tr><td>", "</td></tr></table>") }, 3 * N - 100],
    ["inline tags", { inline: [...Array<string>(N).fill("<b>"), ...Array<string>(N).fill("</b>")] }, N - 100],
    ["a paragraph, the export's parser", { markdown: `x ${nested("<b>", "</b>")}`, parser: "markdown-it" }, N - 100],
    ["a paragraph, the editor's parser", { markdown: `x ${nested("<b>", "</b>", WITHIN)}`, parser: "lezer" }, WITHIN - 100],
    ["a block, the export's parser", { markdown: nested("<div>", "</div>"), parser: "markdown-it" }, N - 100],
    ["a block, the editor's parser", { markdown: nested("<div>", "</div>"), parser: "lezer" }, N - 100],
  ];
  for (const [label, input, source] of inputs) {
    const result = await run(page, input, { slim: true });
    expect(clean(result), label).toEqual([]);
    expect(result.domDepth, label).toBe(100);
    // A browser gives each table whose rows have no section a `tbody`.
    expect(result.parsedDepth, label).toBe(label.includes("tables") ? 133 : 100);
    expect(result.pieces.open, label).toBe(100);
    // Each tag past the cap, start and end, is text as typed.
    expect(result.tagsShown, label).toBe(source * (label.includes("never closed") ? 1 : 2));
    expect(result.sameText, label).toBe(true);
    timed(label, result);
  }
});

test("a megabyte of HTML made to be slow is read in a time that grows with its length: unterminated quotes and tags, long runs, and a tag with 10,000 attributes", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const MB = 1_000_000;
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length));
  const attributes = (count: number) =>
    Array.from({ length: count }, (_, i) => `a${i}="${i}" title="t${i}" onclick${i}=x`).join(" ");
  const inputs: [string, string][] = [
    ["ordinary HTML", fill('<p align="center">a <b>b</b> &amp; <a href="https://example.com/">c</a></p>\n')],
    ["an unterminated quote", `<b title="${"x".repeat(MB)}`],
    ["unterminated quotes, over and over", fill('<a b="')],
    ["quotes that pair differently from each start", fill('<a b="x" c="')],
    ["both kinds of quote", fill("<a b='\" c=\"' d='")],
    ["tags that never end", fill("<a")],
    ["tags that never end, with spaces", fill(`<a${" ".repeat(100)}`)],
    ["tags that never end, with attributes", fill("<a b=c d ")],
    ["end tags that never end", fill("</a ")],
    ["only <", fill("<")],
    ["only </", fill("</")],
    ["comments that never end", fill("<!--")],
    ["declarations that never end", fill("<!x")],
    ["processing instructions that never end", fill("<?")],
    ["CDATA that never ends", fill("<![CDATA[")],
    ["scripts that never end", fill("<script>")],
    ["end tags that close nothing", `${"<b>".repeat(100)}${fill("</i>")}`],
    ["end tags, deep", `${"<b>".repeat(100)}${fill("</b><b>")}`],
    ["list items", `<ul>${fill("<li>x")}`],
    ["paragraphs, deep", `${"<div>".repeat(99)}${fill("<span><p>")}`],
    ["table cells", `<table><tr>${fill("<td>x")}`],
    ["references", fill("&amp;&#38;&#x26;&bogus;&")],
    ["a tag with 10,000 attributes", `<div ${attributes(10_000)}>x</div>`],
    ["a not-allowed tag with 10,000 attributes", `<font ${attributes(10_000)}>x</font>`],
    ["10,000 tags with 100 attributes each", `<b ${attributes(100)}>x</b>`.repeat(10_000)],
    ["one attribute, written 100,000 times", `<div ${"align=left ".repeat(100_000)}>x</div>`],
  ];
  for (const [label, block] of inputs) {
    const result = await run(page, { block }, { slim: true });
    expect(clean(result), label).toEqual([]);
    expect(result.domDepth, label).toBeLessThanOrEqual(100);
    expect(result.sameText, label).toBe(true);
    timed(`${label} (${(block.length / MB).toFixed(1)} MB)`, result);
  }

  // What each of two of them comes to.
  const many = await run(page, { block: `<div ${attributes(10_000)}>x</div>` });
  expect(many.dom).toEqual([element("div", ["x"], { title: "t0" })]);
  const quote = await run(page, { block: '<b title="never closed' });
  expect(quote.dom).toEqual(['<b title="never closed']);
});

test("10,000 blocks that each leave a details open stop at the cap, and every one past it is source", async ({
  page,
}) => {
  const out = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    const blocks = new html.OpenBlocks();
    const started = performance.now();
    let opened = 0;
    let source = 0;
    for (let i = 0; i < 10_000; i++)
      for (const piece of blocks.block("<details>\n").pieces)
        if (piece.type === "open") opened += 1;
        else if (piece.type === "text" && piece.source) source += 1;
    const closed = blocks.leave().length;
    return { opened, source, closed, ms: performance.now() - started };
  }, HELPERS);
  expect(out).toMatchObject({ opened: 100, source: 9900, closed: 100 });
  expect(out.ms).toBeLessThan(LIMIT);
});
