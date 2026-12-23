import { expect, type Page, test } from "@playwright/test";

// Live preview's links where @lezer/markdown's tree and CommonMark differ
// (src/editor/livePreview/linkTails.ts and inline.ts). The preview never
// hides text that CommonMark shows: each construct is drawn as
// commonmark.js 0.31.2 renders it, or shown as typed. Each example is
// checked with the caret on "Intro", after parseAll() and rendered(). What
// each case expects was checked against commonmark.js 0.31.2; its HTML is
// quoted beside it, with `Intro`'s paragraph left out.

const LINE = ".cm-content .cm-line";

/** `n` letters, to make a tail `n` characters longer. */
const a = (n: number) => "a".repeat(n);

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Mount `markdown` with the caret at its start, and parse all of it. */
async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.parseAll();
    await window.harness.rendered();
  }, markdown);
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/**
 * Each drawn line as shown: its text, without what images draw, the text
 * of each link in it, and how many images it has.
 */
const shown = (page: Page) =>
  page.locator(LINE).evaluateAll((els) =>
    els.map((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      for (const image of copy.querySelectorAll(".cm-lp-image")) image.remove();
      return {
        text: copy.textContent ?? "",
        links: [...el.querySelectorAll(".cm-lp-link")].map((l) => l.textContent),
        images: el.querySelectorAll(".cm-lp-image").length,
      };
    }),
  );

/** Click line `n` (0-based). */
async function clickLine(page: Page, n: number) {
  await page.locator(LINE).nth(n).click();
  await rendered(page);
}

interface Case {
  name: string;
  /** Lines of markdown, from line 2. */
  source: string[];
  /** Link reference definitions, after a blank line. */
  end?: string[];
  /** The source lines as shown with the caret on line 0. */
  shows: string[];
  /** The text of each link in them, in order. */
  links: string[];
  /** How many images they have. */
  images?: number;
}

const CASES: Case[] = [
  // Lezer accepts an unclosed `(` in a destination;
  // CommonMark doesn't, so `[x]` is a shortcut reference and the rest
  // text: `<a href="/d">x</a>((/u )`. This showed only `x`.
  {
    name: "an unclosed ( in a destination: a shortcut reference, then text",
    source: ["[x]((/u )"],
    end: ["[x]: /d"],
    shows: ["x((/u )"],
    links: ["x"],
  },
  // The same for an image: `<img src="/d" alt="x" />((/u )`.
  {
    name: "an unclosed ( in an image's destination: a shortcut reference image, then text",
    source: ["![x]((/u )"],
    end: ["[x]: /d"],
    shows: ["((/u )"],
    links: [],
    images: 1,
  },
  // The tree has `[y]` as a link, so the outer `]`
  // is text, and then an autolink. CommonMark links `x [y]` to the
  // autolink's text: `<a href="http://e.x">x [y]</a>`. This showed
  // `[x [y]](http://e.x)` with the URL linked. Now as typed.
  {
    name: "an autolink where CommonMark has a destination stays as typed",
    source: ["[x [y]](<http://e.x>)"],
    shows: ["[x [y]](<http://e.x>)"],
    links: [],
  },
  // `[x]<a href="%5By%5D">x</a>`: CommonMark links the second `x` to
  // `[y]`. This showed `[x][x](y)` with `y` linked. Now as typed.
  {
    name: "a defined reference where CommonMark has a destination stays as typed",
    source: ["[x][x]([y])"],
    end: ["[y]: /d"],
    shows: ["[x][x]([y])"],
    links: [],
  },
  // Links CommonMark has and the tree doesn't, which
  // stay as typed (no tree ranges to draw them from). commonmark.js:
  // `[a]<a href="foo%3Ebar">b</a>`, `[a]<a href="foo%3Cbar">b</a>`, and
  // `<a href="/uri">link [foo [bar]]</a>` for both of the last two.
  {
    name: "escaped angle brackets in a destination after a label stay as typed",
    source: ["[a][b](<foo\\>bar>) and [a][b](<foo\\<bar>)"],
    shows: ["[a][b](<foo\\>bar>) and [a][b](<foo\\<bar>)"],
    links: [],
  },
  {
    name: "nested brackets before a defined label stay as typed",
    source: ["[link [foo [bar]]][ref]"],
    end: ["[ref]: /uri"],
    shows: ["[link [foo [bar]]][ref]"],
    links: [],
  },
  {
    name: "nested brackets before a destination stay as typed",
    source: ["[link [foo [bar]]](/uri)"],
    shows: ["[link [foo [bar]]](/uri)"],
    links: [],
  },
  // `x]<a href="/d">ref</a>`. The `]` is text
  // with no `[` before it in the paragraph, so it closes nothing, and
  // `[ref]` is a link. This stayed as typed.
  {
    name: "a defined label after a ] that closes nothing is a link",
    source: ["x][ref]"],
    end: ["[ref]: /d"],
    shows: ["x]ref"],
    links: ["ref"],
  },
  // A link inside a destination. The tree has a link
  // `[)](/u "t")` that starts inside CommonMark's destination `(\][)`:
  // `p a<a href="%5D%5B">b [c]</a>](/u &quot;t&quot;) [ [c](`. This showed
  // `p a[b [c]](\]` and `)` linked. Now as typed.
  {
    name: "a link starting inside a destination CommonMark has stays as typed",
    source: ['p a[b [c]](\\][)](/u "t")[ [c]('],
    end: ["[a]: /d", "[b]: /d", "[A]: /d", "[ref]: /d"],
    shows: ['p a[b [c]](\\][)](/u "t")[ [c]('],
    links: [],
  },
  // Tails @lezer/markdown reads and commonmark.js doesn't: a `(` inside a
  // `(…)` title, and a tab before the title. commonmark.js has shortcut
  // references and text: `<a href="/d">x</a>(/u (a(b))` and `<a
  // href="/d">x</a>(/u	&quot;t&quot;)`. (micromark 4 follows the spec,
  // which allows both, and links them to /u; this follows commonmark.js,
  // the stricter.) And `\\` before `>` in `<…>`, which Lezer reads as an
  // escaped `>`: with `z` undefined, commonmark.js shows `[z](<a\>b>)`,
  // the backslash escape applied. Live preview shows escapes as typed, so
  // this is `[z](<a\\>b>)`, the source. Each in a paragraph of its own:
  // after a tail that is text to CommonMark, the rest of the paragraph
  // shows as typed (below).
  {
    name: "tails commonmark.js doesn't read as a link's are text",
    source: ["[x](/u (a(b))", "", '[x](/u\t"t")', "", "[z](<a\\\\>b>)"],
    end: ["[x]: /d"],
    shows: ["x(/u (a(b))", "", 'x(/u\t"t")', "", "[z](<a\\\\>b>)"],
    links: ["x", "x"],
  },
  // What CommonMark makes of a tail it reads as text can reach past it, so
  // from its `(` to the end of the paragraph nothing is drawn. Here a `*`
  // in it closes the emphasis: `<em>z <a href="/d">x</a>((/u</em> ) w*`.
  // This hid the last `*`.
  {
    name: "an emphasis around a tail CommonMark reads as text shows its marks",
    source: ["*z [x]((/u* ) w*"],
    end: ["[x]: /d"],
    shows: ["*z x((/u* ) w*"],
    links: ["x"],
  },
  // A backtick in it opens a code span: `<a href="/d">x</a>((/u<code>)
  // [y](/v)</code>z\``. This hid `[`, `](/v)` and the last backtick.
  {
    name: "a code span opening in a tail CommonMark reads as text: the rest shows as typed",
    source: ["[x]((/u` ) [y](/v) `z`"],
    end: ["[x]: /d"],
    shows: ["x((/u` ) [y](/v) `z`"],
    links: ["x"],
  },
  // A `<` in it opens an autolink: `<a href="/d">x</a>((/u &quot;<a
  // href="http://e%22)%5By%5D(/v)">http://e&quot;)[y](/v)</a>`. This hid
  // `[` and `](/v)`.
  {
    name: "an autolink opening in a tail CommonMark reads as text: the rest shows as typed",
    source: ['[x]((/u "<http://e")[y](/v)>'],
    end: ["[x]: /d"],
    shows: ['x((/u "<http://e")[y](/v)>'],
    links: ["x"],
  },
  // A destination CommonMark has and the tree doesn't, with a backtick
  // in it that the tree pairs with one after it: `<a href="/u%60">x
  // [y]</a> <code>a</code> b\``. The tree then paired the last two
  // backticks, and hid the last one.
  {
    name: "after a destination CommonMark has, holding a backtick the tree pairs, the rest shows as typed",
    source: ["[x [y]](/u`) `a` b`"],
    shows: ["[x [y]](/u`) `a` b`"],
    links: [],
  },
  // A tail the tree has after a link whose text CommonMark takes as the
  // label of the link before: `<em>z [a]<a href="/d">b</a>(/u</em>) w*`.
  // This hid the last `*`.
  {
    name: "a tail after a label CommonMark takes is text: the rest shows as typed",
    source: ["*z [a][b][c](/u*) w*"],
    end: ["[c]: /d"],
    shows: ["*z [a]b(/u*) w*"],
    links: ["b"],
  },
  // But a `]` that closes nothing takes no label: `x]<a href="/u">c</a>`.
  {
    name: "a link after a ] that closes nothing keeps its tail",
    source: ["x][c](/u)"],
    end: ["[c]: /d"],
    shows: ["x]c"],
    links: ["c"],
  },
  // Long tails. linkTails.ts reads 4,096 characters of a tail. An unclosed
  // `(` CommonMark has given up on by then is text, as above:
  // `<a href="/d">x</a>((/uaaa… )` and
  // `<img src="/d" alt="x" />((/uaaa… )`, for tails of 4,096 and 4,097
  // characters (which showed only `x`).
  {
    name: "a 4,096-character tail with an unclosed (: a shortcut reference, then text",
    source: [`[x]((/u${a(4090)} )`],
    end: ["[x]: /d"],
    shows: [`x((/u${a(4090)} )`],
    links: ["x"],
  },
  {
    name: "a 4,097-character tail with an unclosed (: a shortcut reference, then text",
    source: [`[x]((/u${a(4091)} )`],
    end: ["[x]: /d"],
    shows: [`x((/u${a(4091)} )`],
    links: ["x"],
  },
  {
    name: "a 4,097-character image tail with an unclosed (: a shortcut reference image, then text",
    source: [`![x]((/u${a(4091)} )`],
    end: ["[x]: /d"],
    shows: [`((/u${a(4091)} )`],
    links: [],
    images: 1,
  },
  // A tail CommonMark is still reading at 4,096 characters can't be told,
  // so the link, and the rest of its paragraph, show as typed. commonmark.js
  // has the first two as text, `<a href="/d">x</a>((/uaaa… )`, and the
  // others as links: `<a href="/uaaa…">x</a> and <a href="/v">y</a>`,
  // `<a href="/u" title="aaa…">x</a> and <a href="/v">y</a>`, and `<img
  // src="/paaa…" alt="x" />`.
  {
    name: "a 4,098-character tail with an unclosed ( stays as typed",
    source: [`[x]((/u${a(4092)} )`],
    end: ["[x]: /d"],
    shows: [`[x]((/u${a(4092)} )`],
    links: [],
  },
  {
    name: "a 4,098-character image tail with an unclosed ( stays as typed",
    source: [`![x]((/u${a(4092)} )`],
    end: ["[x]: /d"],
    shows: [`![x]((/u${a(4092)} )`],
    links: [],
  },
  {
    name: "a 4,097-character destination stays as typed, and so does the rest of its paragraph",
    source: [`[x](/u${a(4093)}) and [y](/v)`],
    shows: [`[x](/u${a(4093)}) and [y](/v)`],
    links: [],
  },
  {
    name: "a 4,097-character title stays as typed, and so does the rest of its paragraph",
    source: [`[x](/u "${a(4090)}") and [y](/v)`],
    shows: [`[x](/u "${a(4090)}") and [y](/v)`],
    links: [],
  },
  {
    name: "a 4,097-character image destination stays as typed",
    source: [`![x](/p${a(4093)})`],
    shows: [`![x](/p${a(4093)})`],
    links: [],
  },
  // Up to 4,096 characters, they are drawn as before.
  {
    name: "a 4,096-character destination is a link",
    source: [`[x](/u${a(4092)}) and [y](/v)`],
    shows: ["x and y"],
    links: ["x", "y"],
  },
  {
    name: "a 4,096-character title is a link",
    source: [`[x](/u "${a(4089)}") and [y](/v)`],
    shows: ["x and y"],
    links: ["x", "y"],
  },
  {
    name: "a 4,096-character image destination is an image",
    source: [`![x](/p${a(4092)})`],
    shows: [""],
    links: [],
    images: 1,
  },
  // Nothing in a tail CommonMark reads as a destination and title is
  // drawn: not emphasis, nor an image. commonmark.js: `[a]<a href="/u"
  // title="*t*">b</a> and <a href="/u*a*">x [y]</a> and <a
  // href="!%5Bi%5D(/p)">x [y]</a>`. This showed `[a][b](/u "t")`, `/ua`
  // and an image.
  {
    name: "emphasis and images where CommonMark has a destination or title stay as typed",
    source: ['[a][b](/u "*t*") and [x [y]](/u*a*) and [x [y]](![i](/p))'],
    shows: ['[a][b](/u "*t*") and [x [y]](/u*a*) and [x [y]](![i](/p))'],
    links: [],
  },
  // The tree pairs the first `*` with the one in the destination, and hid
  // both; commonmark.js shows the first: `*a <a href="/u*">x [y]</a> b`.
  {
    name: "an emphasis mark whose pair is in a destination CommonMark has is shown",
    source: ["*a [x [y]](/u*) b"],
    shows: ["*a [x [y]](/u*) b"],
    links: [],
  },
  // A tail over two lines: `<a href="%5Bb%5D(%3Cf%3E)">b [ref]</a>`. The
  // second line showed `b(<f\>))` with `b` linked.
  {
    name: "a destination CommonMark has on the next line stays as typed",
    source: ["[b [ref]](", "[b](<f\\>))"],
    end: ["[b]: /d"],
    shows: ["[b [ref]](", "[b](<f\\>))"],
    links: [],
  },
  // In a heading: `<h1><a href="http://e.x">x [y]</a></h1>`.
  {
    name: "in a heading, an autolink where CommonMark has a destination stays as typed",
    source: ["# [x [y]](<http://e.x>)"],
    shows: ["[x [y]](<http://e.x>)"],
    links: [],
  },
  // Links beside these are drawn as before. A GFM bare URL in a
  // destination CommonMark has isn't drawn: `See <a href="https://e.x">see
  // [1]</a>`. After a `]` that closes nothing, CommonMark has an autolink
  // (`x](<a href="http://e.x">http://e.x</a>)`); which `[` a `]` closes
  // isn't worked out here, so it stays as typed, which hides nothing.
  {
    name: "links beside a ] that may close a link's text are drawn as before",
    source: ["See [see [1]](https://e.x) and x](<http://e.x>) and [ok](/u)."],
    shows: ["See [see [1]](https://e.x) and x](<http://e.x>) and ok."],
    links: ["ok"],
  },
  // Backticks in a label the tree has and CommonMark hasn't. The tree reads
  // `[label]` after a link's text as its label, and nothing in it;
  // CommonMark reads it as text unless the document defines it, and a
  // backtick in it can then open a code span that ends after it:
  // `[<em>c</em>][<code>]((/u</code> )\`a`. The tree pairs the last two
  // backticks, and this hid the last one.
  {
    name: "a code span opening in a label that isn't defined: the rest shows as typed",
    source: ["[*c*][`]((/u` )`a"],
    shows: ["[c][`]((/u` )`a"],
    links: [],
  },
  // Over two lines: `[c][<code>] a b</code> c\` d`. This hid the
  // backticks around ` c`.
  {
    name: "a code span opening in a label that isn't defined and closing on the next line",
    source: ["[c][`] a", "b` c` d"],
    shows: ["[c][`] a", "b` c` d"],
    links: [],
  },
  // It takes the `*` that closes the emphasis the tree has:
  // `*a [c][<code>] b* c</code> d`. This hid both `*`.
  {
    name: "an emphasis around a code span opening in a label that isn't defined shows its marks",
    source: ["*a [c][`] b* c` d"],
    shows: ["*a [c][`] b* c` d"],
    links: [],
  },
  // An image's label: `![a][<code>x] and </code>code\``. This hid the
  // backticks around `code`.
  {
    name: "a code span opening in an image's label that isn't defined: the rest shows as typed",
    source: ["![a][`x] and `code`"],
    shows: ["![a][`x] and `code`"],
    links: [],
  },
  // In a heading: `<h1>[c][<code>] a</code> b\` c</h1>`.
  {
    name: "in a heading, a code span opening in a label that isn't defined: the rest shows as typed",
    source: ["# [c][`] a` b` c"],
    shows: ["[c][`] a` b` c"],
    links: [],
  },
  // A label CommonMark takes as the text of a link of its own, whether or
  // not it is defined: it takes `[a]` as the label of `x [y] z`, and
  // starts afresh from the next `[`: `<a href="/d">x [y] z</a>[<code>]
  // foo</code> bar\` baz`. This hid the backticks around ` bar`.
  {
    name: "a code span opening in a defined label after a label CommonMark takes: the rest shows as typed",
    source: ["[x [y] z][a][`] foo` bar` baz"],
    end: ["[a]: /d", "[`]: /d"],
    shows: ["[x [y] z][a][`] foo` bar` baz"],
    links: [],
  },
  // A label with a `<`, where CommonMark reads HTML, whose backtick opens
  // nothing, so the label's second backtick opens the code span: `[a][<b
  // c="\`"> <code>] x </code>y\` z`. This hid the backticks around `y`.
  {
    name: "a code span opening after HTML in a label that isn't defined: the rest shows as typed",
    source: ['[a][<b c="`"> `] x `y` z'],
    shows: ['[a][<b c="`"> `] x `y` z'],
    links: [],
  },
  // A run of two backticks that the next run of two closes: `[a][<code>x]
  // and </code>code\` <em>e</em>`. Nothing after the label's backticks is
  // drawn, so the `*` show too.
  {
    name: "a code span opening at two backticks in a label that isn't defined: the rest shows as typed",
    source: ["[a][``x] and ``code` *e*"],
    shows: ["[a][``x] and ``code` *e*"],
    links: [],
  },
  // Drawn as before, where no code span opens in the label and ends after
  // it. A defined label is one to CommonMark too: `<a href="/d">a</a> and
  // <code>code</code>`.
  {
    name: "a backtick in a defined label opens nothing",
    source: ["[a][b`c] and `code`"],
    end: ["[b`c]: /d"],
    shows: ["a and code"],
    links: ["a"],
  },
  // A code span that ends in the label, an escaped backtick, and a run no
  // other run of its length follows: `[a][<code>x</code>] and
  // <code>code</code>`, `[a][\`x] and <code>code</code>` and `[a][\`\`x]
  // and <code>code</code>`.
  {
    name: "backticks in a label that isn't defined that open no code span ending after it leave the rest drawn",
    source: ["[a][`x`] and `code`", "", "[a][\\`x] and `code`", "", "[a][``x] and `code`"],
    shows: ["[a][`x`] and code", "", "[a][\\`x] and code", "", "[a][``x] and code"],
    links: [],
  },
  // The run that closes the code span is looked for in up to 4,096
  // characters after the label. Here there is none, and commonmark.js has
  // `[c][\`] aaa… <em>e</em>` for both; with more of the paragraph than
  // that after the label, there may be one, so the rest shows as typed.
  {
    name: "a backtick in a label that isn't defined, with 4,096 characters after it and none to close it, leaves the rest drawn",
    source: [`[c][\`] ${a(4091)} *e*`],
    shows: [`[c][\`] ${a(4091)} e`],
    links: [],
  },
  {
    name: "a backtick in a label that isn't defined, with 4,097 characters after it: the rest shows as typed",
    source: [`[c][\`] ${a(4092)} *e*`],
    shows: [`[c][\`] ${a(4092)} *e*`],
    links: [],
  },
  // Backticks straight after an escaped one. CommonMark opens a code span
  // there, and the tree doesn't: `\`<code>x</code> y\``. The tree pairs the
  // last two backticks, and this hid them.
  {
    name: "a code span opening straight after an escaped backtick: the rest shows as typed",
    source: ["\\``x` y`"],
    shows: ["\\``x` y`"],
    links: [],
  },
  // Where CommonMark reaches a label inside a
  // code span: `\`<code>[c][</code>a<code>] *b</code> c*`. This hid both
  // `*`.
  {
    name: "a code span opening straight after an escaped backtick, before a label",
    source: ["\\``[c][`a`] *b` c*"],
    shows: ["\\``[c][`a`] *b` c*"],
    links: [],
  },
  // A run of two: `\`<code>x</code> y\`\``. This hid the backticks
  // around ` y`.
  {
    name: "a code span opening at two backticks straight after an escaped one",
    source: ["\\```x`` y``"],
    shows: ["\\```x`` y``"],
    links: [],
  },
  // In a link's text, where the code span takes its `]`: `[\`<code>x](u)
  // y</code>`. This showed a link to u.
  {
    name: "a code span opening straight after an escaped backtick in a link's text: no link",
    source: ["[\\``x](u) y`"],
    shows: ["[\\``x](u) y`"],
    links: [],
  },
  // And in an image's: `![\`<code>x](u) y</code>`.
  {
    name: "a code span opening straight after an escaped backtick in an image's text: no image",
    source: ["![\\``x](u) y`"],
    shows: ["![\\``x](u) y`"],
    links: [],
  },
  // Taking the `*` that closes the emphasis the tree has: `*a
  // \`<code>b* c</code>`. This hid both `*`.
  {
    name: "an emphasis around a code span opening straight after an escaped backtick shows its marks",
    source: ["*a \\``b* c`"],
    shows: ["*a \\``b* c`"],
    links: [],
  },
  // Over two lines: `\`<code>a b</code> c\` d`. This hid the backticks
  // around ` c`.
  {
    name: "a code span opening straight after an escaped backtick and closing on the next line",
    source: ["\\``a", "b` c` d"],
    shows: ["\\``a", "b` c` d"],
    links: [],
  },
  // In a heading: `<h1>\`<code>x</code> y\`</h1>`.
  {
    name: "in a heading, a code span opening straight after an escaped backtick: the rest shows as typed",
    source: ["# \\``x` y`"],
    shows: ["\\``x` y`"],
    links: [],
  },
  // Drawn as before, where no code span opens after the escape: no run of
  // the same length follows, no backtick does, or the backslash is
  // escaped itself, or in a code span. `\`\`\`x <code>code</code>`,
  // `\`x <code>code</code>`, `\\<code>x</code> y` and `<code>a\\`\`b</code>`.
  {
    name: "escaped backticks after which no code span opens leave the rest drawn",
    source: ["\\```x `code`", "", "\\`x `code`", "", "\\\\``x`` y", "", "`a\\``b`"],
    shows: ["\\```x code", "", "\\`x code", "", "\\\\x y", "", "a\\``b"],
    links: [],
  },
  // The run that closes it is looked for in up to 4,096 characters, from
  // the run's own, as for a label: commonmark.js has `\`\` aaa…
  // <em>e</em>` for both.
  {
    name: "backticks after an escaped one, 4,096 characters from the paragraph's end and none to close them, leave the rest drawn",
    source: [`\\\`\` ${a(4090)} *e*`],
    shows: [`\\\`\` ${a(4090)} e`],
    links: [],
  },
  {
    name: "backticks after an escaped one, 4,097 characters from the paragraph's end: the rest shows as typed",
    source: [`\\\`\` ${a(4091)} *e*`],
    shows: [`\\\`\` ${a(4091)} *e*`],
    links: [],
  },
];

for (const c of CASES)
  test(`${c.name}; the document unchanged`, async ({ page }) => {
    const errors = await openHarness(page);
    const end = c.end ? ["", ...c.end] : [];
    const doc = `${["Intro", "", ...c.source, ...end].join("\n")}\n`;
    await mount(page, doc);
    const lines = (await shown(page)).slice(2, 2 + c.source.length);
    expect(lines.map((l) => l.text)).toEqual(c.shows);
    expect(lines.flatMap((l) => l.links)).toEqual(c.links);
    expect(lines.reduce((n, l) => n + l.images, 0)).toBe(c.images ?? 0);

    // On the line being edited, the syntax shows as typed.
    await clickLine(page, 2);
    expect((await shown(page))[2].text).toBe(c.source[0]);

    expect(await getMarkdown(page)).toBe(doc);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

test("a drawn table's cell: a defined reference where CommonMark has a destination stays as typed", async ({
  page,
}) => {
  // commonmark.js has no tables; in a paragraph, this cell's text is
  // `[x]<a href="%5By%5D">x</a>`.
  const errors = await openHarness(page);
  const doc = "Intro\n\n| a |\n| - |\n| [x][x]([y]) |\n\n[y]: /d\n";
  await mount(page, doc);
  const cells = await page
    .locator(".cm-content .cm-lp-table td")
    .evaluateAll((tds) =>
      tds.map((td) => ({
        text: td.textContent,
        links: td.querySelectorAll(".cm-lp-link").length,
      })),
    );
  expect(cells).toEqual([{ text: "[x][x]([y])", links: 0 }]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a drawn table's cell: a code span opening in a label that isn't defined shows the rest as typed", async ({
  page,
}) => {
  // commonmark.js has no tables; in a paragraph, this cell's text is
  // `[c][<code>] a</code> b\` c`.
  const errors = await openHarness(page);
  const doc = "Intro\n\n| a |\n| - |\n| [c][`] a` b` c |\n";
  await mount(page, doc);
  const cells = await page
    .locator(".cm-content .cm-lp-table td")
    .evaluateAll((tds) => tds.map((td) => td.textContent));
  expect(cells).toEqual(["[c][`] a` b` c"]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a drawn table's cell: a code span opening straight after an escaped backtick shows the rest as typed", async ({
  page,
}) => {
  // commonmark.js has no tables; in a paragraph, this cell's text is
  // `\`<code>x</code> y\``.
  const errors = await openHarness(page);
  const doc = "Intro\n\n| a |\n| - |\n| \\``x` y` |\n";
  await mount(page, doc);
  const cells = await page
    .locator(".cm-content .cm-lp-table td")
    .evaluateAll((tds) => tds.map((td) => td.textContent));
  expect(cells).toEqual(["\\``x` y`"]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a backtick typed that closes a code span opening straight after an escaped backtick shows the rest as typed, and removing it draws it again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // `\`\`x <em>e</em>`: nothing closes the backtick after the escape.
  const doc = "Intro\n\n\\``x *e*\n";
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({ text: "\\``x e", links: [] });
  // `\`<code>x *e*</code>`. Edited through the view, so the caret stays
  // on line 0.
  const end = doc.length - 1;
  const edit = (change: { from: number; to?: number; insert?: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: end, insert: "`" });
  expect((await shown(page))[2]).toMatchObject({ text: "\\``x *e*`", links: [] });
  await edit({ from: end, to: end + 1 });
  expect((await shown(page))[2]).toMatchObject({ text: "\\``x e", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a backtick typed after a label that isn't defined, closing a code span from the label's, shows the rest as typed, and removing it draws it again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // `[c][\`] <em>e</em> x`: nothing closes the label's backtick.
  const doc = "Intro\n\n[c][`] *e* x\n";
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({ text: "[c][`] e x", links: [] });
  // `[c][<code>] *e* x</code>`. Edited through the view, so the caret
  // stays on line 0.
  const end = doc.length - 1;
  const edit = (change: { from: number; to?: number; insert?: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: end, insert: "`" });
  expect((await shown(page))[2]).toMatchObject({ text: "[c][`] *e* x`", links: [] });
  await edit({ from: end, to: end + 1 });
  expect((await shown(page))[2]).toMatchObject({ text: "[c][`] e x", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a definition added or removed for a label with a backtick changes whether a code span opens in it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // `[c][<code>] a</code> b\` c`, and with the label defined, `<a
  // href="/d">c</a> a<code> b</code> c`.
  const doc = "Intro\n\n[c][`] a` b` c\n";
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({ text: "[c][`] a` b` c", links: [] });
  const edit = (change: { from: number; to?: number; insert?: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: doc.length, insert: "\n[`]: /d\n" });
  expect((await shown(page))[2]).toMatchObject({ text: "c a b c", links: ["c"] });
  await edit({ from: doc.length, to: doc.length + "\n[`]: /d\n".length });
  expect((await shown(page))[2]).toMatchObject({ text: "[c][`] a` b` c", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("an edit that makes text a destination to CommonMark stops drawing what is in it, and one that undoes it draws it again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // `[x [y]] (…)` has a space before `(`, so CommonMark has no link there,
  // and draws the autolink, as live preview does.
  const doc = "Intro\n\n[x [y]] (<http://e.x>)\n";
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({
    text: "[x [y]] (http://e.x)",
    links: ["http://e.x"],
  });
  // Without the space, it's `x [y]`'s destination. Edited through the view,
  // so the caret stays on line 0.
  const space = doc.indexOf("] (") + 1;
  const edit = (change: { from: number; to?: number; insert?: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: space, to: space + 1 });
  expect((await shown(page))[2]).toMatchObject({
    text: "[x [y]](<http://e.x>)",
    links: [],
  });
  await edit({ from: space, insert: " " });
  expect((await shown(page))[2]).toMatchObject({
    text: "[x [y]] (http://e.x)",
    links: ["http://e.x"],
  });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("an edit that makes a tail longer than linkTails.ts reads stops drawing its link, and one that undoes it draws it again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // A 4,096-character tail, then 4,097, then 4,096 again.
  const doc = `Intro\n\n[x](/u${a(4092)}) and [y](/v)\n`;
  await mount(page, doc);
  expect((await shown(page))[2]).toMatchObject({ text: "x and y", links: ["x", "y"] });
  const at = doc.indexOf("/u") + 2;
  const edit = (change: { from: number; to?: number; insert?: string }) =>
    page.evaluate(async (change) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: change });
      await window.harness.rendered();
    }, change);
  await edit({ from: at, insert: "a" });
  expect((await shown(page))[2]).toMatchObject({
    text: `[x](/u${a(4093)}) and [y](/v)`,
    links: [],
  });
  await edit({ from: at, to: at + 1 });
  expect((await shown(page))[2]).toMatchObject({ text: "x and y", links: ["x", "y"] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

// Tails far above the drawn lines. linkTails.ts read a paragraph's text up
// to 4,096 characters before the drawn lines, so a tail further up that
// CommonMark reads differently from the tree was missed, and the drawn
// lines were drawn as the tree has them. It now reads the paragraph holding
// the drawn lines' start from its own start too (farSpans). Here each
// paragraph is 422 lines, about 7,200 characters: a first line with the
// tail, 420 short lines of filler, and a last line, which is drawn with the
// view scrolled to the end and the caret still on "Intro". Short lines, so
// that the paragraph is within MAX_SECTION_LENGTH, past which it isn't read
// for inline markdown (src/editor/sectionLimits.ts), and still has more
// than 4,096 characters above the drawn lines.
const FILLER = Array.from(
  { length: 420 },
  (_, i) => `filler line ${String(i).padStart(4, "0")}`,
);

/** The document line numbers of a far case's first and last lines. */
const FIRST = 3;
const LAST = FIRST + FILLER.length + 1;

/** A far case's document: Intro, the paragraph, and `end`, if any. */
const farDoc = (first: string, last: string, end: string[] = []) =>
  `${["Intro", "", first, ...FILLER, last, ...(end.length ? ["", ...end] : [])].join("\n")}\n`;

async function scrollToEnd(page: Page) {
  await page.evaluate(async () => {
    const { view, EditorView } = await window.harness.codeMirror();
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.doc.length, { y: "end" }),
    });
    await window.harness.rendered();
  });
}

/**
 * Document line `n` (1-based) as drawn, if it is: its text, without what
 * images draw, and the text of each link in it. And how far the drawn
 * lines start below the end of line `above`.
 */
const drawnLine = (page: Page, n: number, above = FIRST) =>
  page.evaluate(
    async ({ n, above }) => {
      const { view } = await window.harness.codeMirror();
      const { doc } = view.state;
      const el = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find(
        (line) => doc.lineAt(view.posAtDOM(line)).number === n,
      );
      if (!el) return null;
      const copy = el.cloneNode(true) as HTMLElement;
      for (const image of copy.querySelectorAll(".cm-lp-image")) image.remove();
      return {
        text: copy.textContent ?? "",
        links: [...el.querySelectorAll(".cm-lp-link")].map((l) => l.textContent),
        below: view.visibleRanges[0].from - doc.line(above).to,
      };
    },
    { n, above },
  );

interface FarCase {
  name: string;
  first: string;
  last: string;
  end?: string[];
  /** The last line as shown, and its links' text. */
  shows: string;
  links: string[];
}

const FAR_CASES: FarCase[] = [
  // `<a href="/d">x</a>((/u<code>) start filler …
  // [y](/v)</code>z\` end`. This hid `[`, `](/v)` and the last backtick.
  {
    name: "a code span opening in a tail CommonMark reads as text",
    first: "[x]((/u` ) start",
    last: "[y](/v) `z` end",
    end: ["[x]: /d"],
    shows: "[y](/v) `z` end",
    links: [],
  },
  // `<em>z <a href="/d">x</a>((/u</em> ) start … w* end`. This hid the
  // last `*`.
  {
    name: "an emphasis closing in a tail CommonMark reads as text",
    first: "*z [x]((/u* ) start",
    last: "w* end",
    end: ["[x]: /d"],
    shows: "w* end",
    links: [],
  },
  // A destination CommonMark has and the tree doesn't, holding a backtick
  // the tree pairs with one on the last line: `<a href="/u%60">x [y]</a>
  // start … <code>a</code> b\``. This hid the last backtick.
  {
    name: "a destination CommonMark has, holding a backtick the tree pairs",
    first: "[x [y]](/u`) start",
    last: "`a` b`",
    shows: "`a` b`",
    links: [],
  },
  // A tail after a label CommonMark takes: `<em>z [a]<a href="/d">b</a>(/u
  // </em>) start … w* end`. This hid the last `*`.
  {
    name: "a tail after a label CommonMark takes",
    first: "*z [a][b][c](/u*) start",
    last: "w* end",
    end: ["[c]: /d"],
    shows: "w* end",
    links: [],
  },
  // A title CommonMark has and the tree doesn't, with a `*` in it: `<em>a
  // <a href="/u" title="*b">x [y]</a> start … c</em> d*`. The tree pairs
  // the title's `*` with the one after `c`, and the first `*` with the
  // last, and hid both; each emphasis reaching into the title shows its
  // marks.
  {
    name: "emphasis reaching into a title CommonMark has",
    first: '*a [x [y]](/u "*b") start',
    last: "c* d*",
    shows: "c* d*",
    links: [],
  },
  // A backtick in a label that isn't defined, which the first backtick of
  // the last line closes: `[c][<code>] start filler … </code>y\` end`. This
  // hid the last line's backticks.
  {
    name: "a code span opening in a label that isn't defined",
    first: "[c][`] start",
    last: "`y` end",
    shows: "`y` end",
    links: [],
  },
  // With the label defined, it is one to CommonMark too: `<a
  // href="/d">c</a> start … <code>y</code> end`.
  {
    name: "a backtick in a defined label",
    first: "[c][`] start",
    last: "`y` end",
    end: ["[`]: /d"],
    shows: "y end",
    links: [],
  },
  // A backtick straight after an escaped one, which the first backtick of
  // the last line closes: `\`<code>x start filler … </code>y\` end`. This
  // hid the last line's backticks.
  {
    name: "a code span opening straight after an escaped backtick",
    first: "\\``x start",
    last: "`y` end",
    shows: "`y` end",
    links: [],
  },
  // An escaped backtick with no backtick after it: `\`x start …
  // <code>y</code> end`.
  {
    name: "an escaped backtick with no backtick after it",
    first: "\\`x start",
    last: "`y` end",
    shows: "y end",
    links: [],
  },
  // Drawn as before: `<a href="/u%60">x</a> start … <a href="/v">y</a>
  // <code>z</code> end`, and with `c` undefined, `<em>z [a][b]<a
  // href="/u*">c</a> start … w</em> end`.
  {
    name: "a tail CommonMark reads as the tree does",
    first: "[x](/u` ) start",
    last: "[y](/v) `z` end",
    shows: "y z end",
    links: ["y"],
  },
  {
    name: "a tail after a label that isn't defined",
    first: "*z [a][b][c](/u*) start",
    last: "w* end",
    shows: "w end",
    links: [],
  },
];

for (const c of FAR_CASES)
  test(`more than 4,096 characters above the drawn lines, ${c.name}; the document unchanged`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const doc = farDoc(c.first, c.last, c.end);
    await mount(page, doc);
    await scrollToEnd(page);
    const last = await drawnLine(page, LAST);
    expect(last).toMatchObject({ text: c.shows, links: c.links });
    expect(last?.below).toBeGreaterThan(4096);
    expect(await getMarkdown(page)).toBe(doc);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

/** Apply `change` through the view, so the caret stays on "Intro". */
const edit = (page: Page, change: { from: number; to?: number; insert?: string }) =>
  page.evaluate(async (change) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: change });
    await window.harness.rendered();
  }, change);

test("an edit far above the drawn lines that makes a tail text to CommonMark shows the last line as typed, and one that undoes it draws it again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = farDoc("[x](/u` ) start", "[y](/v) `z` end", ["[x]: /d"]);
  await mount(page, doc);
  await scrollToEnd(page);
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "y z end", links: ["y"] });
  // `[x]((/u` ) start`: an unclosed `(`, as in the first far case.
  const at = doc.indexOf("](") + 2;
  await edit(page, { from: at, insert: "(" });
  const last = await drawnLine(page, LAST);
  expect(last).toMatchObject({ text: "[y](/v) `z` end", links: [] });
  expect(last?.below).toBeGreaterThan(4096);
  await edit(page, { from: at, to: at + 1 });
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "y z end", links: ["y"] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("typing on the drawn lines of a paragraph with a tail far above that CommonMark reads as text keeps them as typed", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = farDoc("[x]((/u` ) start", "[y](/v) `z` end", ["[x]: /d"]);
  await mount(page, doc);
  await scrollToEnd(page);
  const end = doc.indexOf(" end\n") + 4;
  await page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: at } });
    await window.harness.rendered();
  }, end);
  // Typed on the last line, which the parser then parses again with the
  // rest of the paragraph; then the caret goes back to "Intro", so the
  // last line is drawn.
  await page.keyboard.type(" [w](/u)");
  await rendered(page);
  const typed = doc.replace(" end\n", " end [w](/u)\n");
  expect(await getMarkdown(page)).toBe(typed);
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 0 } });
    await window.harness.rendered();
  });
  await scrollToEnd(page);
  expect(await drawnLine(page, LAST)).toMatchObject({
    text: "[y](/v) `z` end [w](/u)",
    links: [],
  });
  expect(errors).toEqual([]);
});

test("a definition added or removed below a paragraph with a tail far above changes whether that tail is text", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // As the far case of a tail after a label, without `[c]: /d` at first.
  const doc = farDoc("*z [a][b][c](/u*) start", "w* end");
  await mount(page, doc);
  await scrollToEnd(page);
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "w end", links: [] });
  await edit(page, { from: doc.length, insert: "\n[c]: /d\n" });
  const last = await drawnLine(page, LAST);
  expect(last).toMatchObject({ text: "w* end", links: [] });
  expect(last?.below).toBeGreaterThan(4096);
  await edit(page, { from: doc.length, to: doc.length + "\n[c]: /d\n".length });
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "w end", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("a definition added or removed below a paragraph with a backtick in a label far above changes whether a code span opens in it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // As the far case of a code span opening in a label, without `[\`]: /d`
  // at first.
  const doc = farDoc("[c][`] start", "`y` end");
  await mount(page, doc);
  await scrollToEnd(page);
  const last = await drawnLine(page, LAST);
  expect(last).toMatchObject({ text: "`y` end", links: [] });
  expect(last?.below).toBeGreaterThan(4096);
  await edit(page, { from: doc.length, insert: "\n[`]: /d\n" });
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "y end", links: [] });
  await edit(page, { from: doc.length, to: doc.length + "\n[`]: /d\n".length });
  expect(await drawnLine(page, LAST)).toMatchObject({ text: "`y` end", links: [] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

// Many `](` that start no tail. linkTails.ts read at most 64 tails the tree
// doesn't have, for a drawn range and for the paragraph above it, and took
// the rest of the paragraph from the 65th `](` as a tail, however little
// each read took: `[note 0](not a link)` is read for six characters. It now
// counts the characters it takes from the document. commonmark.js has each
// `[note n](not a link)` as text, and the last line as
// `<a href="/v">y</a> <em>z</em> end`.
const NOTES = Array.from({ length: 70 }, (_, i) => `see [note ${i}](not a link) here`);

test("70 `](` that start no tail, far above the drawn lines, leave the last line drawn; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = `${["Intro", "", ...NOTES, ...FILLER, "[y](/v) *z* end"].join("\n")}\n`;
  await mount(page, doc);
  await scrollToEnd(page);
  const lastNote = FIRST + NOTES.length - 1;
  const last = await drawnLine(page, lastNote + FILLER.length + 1, lastNote);
  expect(last).toMatchObject({ text: "y z end", links: ["y"] });
  expect(last?.below).toBeGreaterThan(4096);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("70 `](` that start no tail, just above the drawn lines, leave the last line drawn; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = `${["Intro", "", ...NOTES, "[y](/v) *z* end"].join("\n")}\n`;
  await mount(page, doc);
  await scrollToEnd(page);
  const last = await drawnLine(page, FIRST + NOTES.length);
  expect(last).toMatchObject({ text: "y z end", links: ["y"] });
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

// What is read for one paragraph is still bounded: 70 `](` that each take
// 4,096 characters to read as no tail are more than linkTails.ts reads (64
// of them), so the rest of the paragraph shows as typed, as it did.
test("70 `](` that each take 4,096 characters to read, far above the drawn lines, show the last line as typed; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const long = Array.from({ length: 70 }, () => `x](${a(4092)} b`);
  const doc = `${["Intro", "", ...long, "[y](/v) *z* end"].join("\n")}\n`;
  await mount(page, doc);
  await scrollToEnd(page);
  // The first `](` past what is read is on the 65th line.
  const last = await drawnLine(page, FIRST + long.length, FIRST + 64);
  expect(last).toMatchObject({ text: "[y](/v) *z* end", links: [] });
  expect(last?.below).toBeGreaterThan(4096);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});
