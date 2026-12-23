import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Code blocks in the CodeMirror engine (src/editor/codeLanguages.ts and
// src/editor/livePreview/code.ts). A fenced block whose info string names a
// language is highlighted in it once rendered() resolves; a block with an
// unknown language or none, and an indented one, is drawn as code without
// highlighting. Every line of a block gets the code block look. Off the
// block, its fences are hidden and their lines reduced; with the selection
// anywhere in the block, they show as text. Rendering never changes the
// document.

const ROOT = resolve(import.meta.dirname, "..");
const LINE = ".cm-content .cm-line";

const read = (...path: string[]) => readFileSync(join(ROOT, ...path), "utf8");

/** bench/feature.md from the heading `from` up to the next `## ` heading. */
function featureSection(from: string): string {
  const lines = read("bench", "feature.md").split("\n");
  const start = lines.indexOf(from);
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  expect(start).toBeGreaterThanOrEqual(0);
  return `${lines.slice(start, end).join("\n")}`;
}

/** The info strings of a document's fenced code blocks, as written. */
const infoStrings = (markdown: string) =>
  [...markdown.matchAll(/^ {0,3}```(\S+)/gm)].map((m) => m[1]);

/** bench/gen-large.mjs's LANGS, the languages of the generated files. */
function generatorLanguages(): string[] {
  const m = /^const LANGS = \[([^\]]*)\];$/m.exec(read("bench", "gen-large.mjs"));
  expect(m).not.toBeNull();
  return [...m![1].matchAll(/'([^']+)'/g)].map((l) => l[1]);
}

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.rendered();
  }, markdown);
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/** Each drawn line: its text as shown, its height, and its classes. */
const lines = (page: Page) =>
  page.locator(LINE).evaluateAll((els) =>
    els.map((el) => ({
      text: el.textContent ?? "",
      height: el.getBoundingClientRect().height,
      classes: [...el.classList].filter((c) => c.startsWith("cm-lp-")),
    })),
  );
const texts = async (page: Page) => (await lines(page)).map((l) => l.text);

/** Click line `n` (0-based), with Shift to extend the selection. */
async function clickLine(page: Page, n: number, shift = false) {
  await page
    .locator(LINE)
    .nth(n)
    .click(shift ? { modifiers: ["Shift"] } : undefined);
  await rendered(page);
}

// defaultHighlightStyle's colours (@codemirror/language), which the engine
// uses for every language.
const KEYWORD = "rgb(119, 0, 136)"; // #708
const BOOL = "rgb(34, 17, 153)"; // #219
const COMMENT = "rgb(153, 68, 0)"; // #940

interface Block {
  /** The fence's info string. */
  info: string;
  /** The block's one line of code, holding `mark`, which is unique. */
  code: string;
  mark: string;
  /** A token in the line, as a whole word. */
  token: string;
  /** Its colour once highlighted; null if the block stays plain. */
  colour: string | null;
}

/** Blocks in each language that must be highlighted. */
const KNOWN: Block[] = [
  { info: "js", code: "const caseJs = 'x';", mark: "caseJs", token: "const", colour: KEYWORD },
  { info: "javascript", code: "function caseJavascript() {}", mark: "caseJavascript", token: "function", colour: KEYWORD },
  { info: "ts", code: "let caseTs: number = 1;", mark: "caseTs", token: "let", colour: KEYWORD },
  { info: "typescript", code: "interface CaseTypescript {}", mark: "CaseTypescript", token: "interface", colour: KEYWORD },
  { info: "rust", code: "fn case_rust() {}", mark: "case_rust", token: "fn", colour: KEYWORD },
  { info: "rs", code: "fn case_rs() {}", mark: "case_rs", token: "fn", colour: KEYWORD },
  { info: "python", code: "def case_python(): pass", mark: "case_python", token: "def", colour: KEYWORD },
  { info: "py", code: "def case_py(): pass", mark: "case_py", token: "def", colour: KEYWORD },
  { info: "json", code: '{"case_json": true}', mark: "case_json", token: "true", colour: BOOL },
  { info: "bash", code: "if true; then echo case_bash; fi", mark: "case_bash", token: "if", colour: KEYWORD },
  { info: "sh", code: "if true; then echo case_sh; fi", mark: "case_sh", token: "if", colour: KEYWORD },
  { info: "shell", code: "if true; then echo case_shell; fi", mark: "case_shell", token: "if", colour: KEYWORD },
  { info: "html", code: "<p>x</p><!-- case_html -->", mark: "case_html", token: "case_html", colour: COMMENT },
  { info: "css", code: "p { color: red; } /* case_css */", mark: "case_css", token: "case_css", colour: COMMENT },
];

/**
 * Blocks drawn as code without highlighting. Each holds what its info
 * string's nearest language would highlight: `text` and `plaintext` are in
 * LaTeX's names, where `%` starts a comment.
 */
const PLAIN: Block[] = [
  { info: "foo", code: "const case_foo = 1;", mark: "case_foo", token: "const", colour: null },
  { info: "", code: "const case_none = 1;", mark: "case_none", token: "const", colour: null },
  { info: "text", code: "50% case_text", mark: "case_text", token: "case_text", colour: null },
  { info: "plaintext", code: "50% case_plaintext", mark: "case_plaintext", token: "case_plaintext", colour: null },
  { info: "txt", code: "const case_txt = 1;", mark: "case_txt", token: "const", colour: null },
  { info: "mermaid", code: "graph TD; case_mermaid", mark: "case_mermaid", token: "graph", colour: null },
  { info: "math", code: "% case_math", mark: "case_math", token: "case_math", colour: null },
];

const fenced = (b: Block) => `\`\`\`${b.info}\n${b.code}\n\`\`\``;
const INDENTED: Block = { info: "", code: "    const case_indented = 1;", mark: "case_indented", token: "const", colour: null };


test("the required languages are all here: the bench's, the feature document's and the common ones", () => {
  const required = new Set([
    ...infoStrings(featureSection("## 6. Code blocks")),
    ...infoStrings(read("bench", "corpus", "08-code-fence-lang.md")),
    ...generatorLanguages(),
  ]);
  expect([...required].sort()).toEqual(
    ["bash", "js", "json", "python", "rust", "ts", "typescript"],
  );
  const known = KNOWN.map((b) => b.info);
  for (const info of required) expect(known).toContain(info);
  for (const common of ["javascript", "typescript", "rust", "python", "json", "sh", "shell", "html", "css"])
    expect(known).toContain(common);
});

test("a block in a known language is highlighted in it once rendered() resolves, and was drawn unhighlighted until its language loaded", async ({
  page,
}) => {
  // Tall enough to draw every block.
  await page.setViewportSize({ width: 1280, height: 2400 });
  const errors = await openHarness(page);
  const blocks = [...KNOWN, ...PLAIN];
  const doc = `Intro\n\n${blocks.map(fenced).join("\n\n")}\n\n${INDENTED.code}\n`;
  const all = [...blocks, INDENTED];
  // Read straight after mount(), and straight after rendered() resolves.
  const { atMount, atRendered } = await page.evaluate(
    async ({ md, all }) => {
      // The colour each block's token is drawn in, by its mark (null if
      // the block isn't drawn), and the plain text colour.
      const read = () => {
        const root = document.getElementById("host")!.firstElementChild!.shadowRoot!;
        const drawn = [...root.querySelectorAll(".cm-content .cm-line")];
        const tokens: Record<string, string | null> = {};
        for (const b of all) {
          const line = drawn.find((l) => l.textContent?.includes(b.mark));
          if (!line) {
            tokens[b.mark] = null;
            continue;
          }
          const word = new RegExp(`(^|\\W)${b.token}(\\W|$)`);
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          tokens[b.mark] = null;
          for (let node = walker.nextNode(); node; node = walker.nextNode())
            if (word.test((node as Text).data)) {
              tokens[b.mark] = getComputedStyle(node.parentElement!).color;
              break;
            }
        }
        const intro = drawn.find((l) => l.textContent === "Intro")!;
        return { tokens, plain: getComputedStyle(intro).color };
      };
      window.harness.mount(md);
      const atMount = read();
      await window.harness.rendered();
      return { atMount, atRendered: read() };
    },
    { md: doc, all },
  );
  const plain = atRendered.plain;
  expect(plain).toBe(atMount.plain);
  // At mount, no language had loaded in this page: every block drawn was
  // text. mount() draws from estimated heights, before the view has
  // measured the page, so it draws the first blocks only.
  const drawnAtMount = all.filter((b) => atMount.tokens[b.mark] !== null);
  expect(drawnAtMount.map((b) => b.info)).toEqual(
    expect.arrayContaining(["js", "javascript", "ts", "typescript", "rust"]),
  );
  for (const b of drawnAtMount) expect(atMount.tokens[b.mark], b.info).toBe(plain);
  // Once rendered() resolves, each known language's token has its colour,
  // and the rest are still text.
  for (const b of all)
    expect(atRendered.tokens[b.mark], `${b.info || "(no info)"} ${b.token}`).toBe(
      b.colour ?? plain,
    );
  // Plain blocks stay plain once the whole document is parsed.
  await page.evaluate(() => window.harness.parseAll());
  await rendered(page);
  const parsed = await page.evaluate((all) => {
    const root = document.getElementById("host")!.firstElementChild!.shadowRoot!;
    return all.map((b) => {
      const line = [...root.querySelectorAll(".cm-content .cm-line")].find((l) =>
        l.textContent?.includes(b.mark),
      )!;
      // A highlighted token is a span of its own, with a class. Not the
      // mark over every code line's text (livePreview/code.ts).
      return line.querySelectorAll(
        "span[class]:not(.cm-widgetBuffer):not(.cm-lp-codeblock-text)",
      ).length;
    });
  }, [...PLAIN, INDENTED]);
  expect(parsed).toEqual([...PLAIN, INDENTED].map(() => 0));
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a language loads only when a block needs it, as a module of its own", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const requested: string[] = [];
  page.on("request", (r) => requested.push(new URL(r.url()).pathname));
  // A JavaScript block: lang-markdown's HTML support already has the
  // language's code in the page, so nothing more is fetched.
  await mount(page, "Intro\n\n```js\nconst a = 1;\n```\n");
  expect(requested).toEqual([]);
  // A Rust block fetches Rust, once.
  await mount(page, "Intro\n\n```rust\nfn main() {}\n```\n");
  expect(requested).toHaveLength(1);
  await mount(page, "Intro\n\n```rs\nfn other() {}\n```\n");
  expect(requested).toHaveLength(1);
  const rust = requested[0];
  // A block in an unknown language fetches nothing.
  await mount(page, "Intro\n\n```foo\nfn main() {}\n```\n");
  expect(requested).toEqual([rust]);
  console.log(`Rust's module: ${rust}`);
  expect(errors).toEqual([]);
});

interface Doc {
  name: string;
  markdown: string;
  /** Each line as drawn with the caret on line 0, outside every block. */
  drawn: string[];
  /**
   * Each fenced block's lines, first to last, and its fence lines as drawn
   * while the block is being edited but they aren't.
   */
  blocks: { from: number; to: number; fences: Record<number, string> }[];
  /** The fence lines drawn reduced while their block isn't edited. */
  reduced: number[];
  /** Indented code blocks' lines, first to last. */
  indented?: [number, number][];
}

const DOCS: Doc[] = [
  {
    name: "bench/feature.md, section 6 (code blocks)",
    markdown: featureSection("## 6. Code blocks"),
    drawn: [
      "6. Code blocks",
      "",
      "A fenced block with a language, so syntax highlighting is visible:",
      "",
      "",
      "interface EditorHost {",
      "    load(markdown: string): void;",
      "    serialize(): string;",
      "    onChange(listener: (markdown: string) => void): () => void;",
      "}",
      "",
      "export function createHost(element: HTMLElement): EditorHost {",
      "    const instance = new Editor(element, { math: true, footnote: true });",
      "    instance.init();",
      "    return instance as unknown as EditorHost;",
      "}",
      "",
      "",
      "A second language, to show the highlighter switching:",
      "",
      "",
      "#[tauri::command]",
      "fn read_document(path: PathBuf) -> Result<String, String> {",
      "    std::fs::read_to_string(&path).map_err(|error| error.to_string())",
      "}",
      "",
      "",
      "A fenced block with no language tag:",
      "",
      "",
      "No language tag, so no highlighting.",
      "  Indentation is preserved.",
      "",
      "",
      "An indented code block:",
      "",
      "    fn main() {",
      '        println!("four-space indented");',
      "    }",
      "",
    ],
    blocks: [
      { from: 4, to: 16, fences: { 4: "```typescript", 16: "```" } },
      { from: 20, to: 25, fences: { 20: "```rust", 25: "```" } },
      { from: 29, to: 32, fences: { 29: "```", 32: "```" } },
    ],
    reduced: [4, 16, 20, 25, 29, 32],
    indented: [[36, 38]],
  },
  {
    name: "bench/corpus/08-code-fence-lang.md",
    markdown: read("bench", "corpus", "08-code-fence-lang.md"),
    drawn: [
      "Fenced code with a language",
      "",
      "",
      "const greeting = 'hello';",
      "console.log(`${greeting} world`);",
      "",
      "",
      "",
      "def main() -> None:",
      '    print("indented with four spaces")',
      "",
      "",
    ],
    blocks: [
      { from: 2, to: 5, fences: { 2: "```js", 5: "```" } },
      { from: 7, to: 10, fences: { 7: "```python", 10: "```" } },
    ],
    reduced: [2, 5, 7, 10],
  },
  {
    // Tildes, a longer fence with an info string that has more than a
    // word, a space before the info string and spaces after a closing
    // fence; fences in a quote and in a list item, one on the item's own
    // line; a block that the end of its quote closes, and one that the end
    // of the document closes.
    name: "fence variants",
    markdown:
      "Intro\n\n~~~python\ndef f(): pass\n~~~\n\n````js title=\"x.js\"\nconst a = 1;\n````  \n\n" +
      "> ``` rust\n> fn main() {}\n> ```\n\n- item\n  ```bash\n  if true; then echo; fi\n  ```\n\n" +
      "- ```sh\n  echo hi\n  ```\n\n> ```js\n> code\n\nAfter\n\n```\nto the end",
    drawn: [
      "Intro",
      "",
      "",
      "def f(): pass",
      "",
      "",
      "",
      "const a = 1;",
      "",
      "",
      "",
      "fn main() {}",
      "",
      "",
      "• item",
      "  ",
      "  if true; then echo; fi",
      "  ",
      "",
      "• ",
      "  echo hi",
      "  ",
      "",
      "",
      "code",
      "",
      "After",
      "",
      "",
      "to the end",
    ],
    blocks: [
      { from: 2, to: 4, fences: { 2: "~~~python", 4: "~~~" } },
      { from: 6, to: 8, fences: { 6: '````js title="x.js"', 8: "````  " } },
      { from: 10, to: 12, fences: { 10: "``` rust", 12: "```" } },
      { from: 15, to: 17, fences: { 15: "  ```bash", 17: "  ```" } },
      { from: 19, to: 21, fences: { 19: "• ```sh", 21: "  ```" } },
      { from: 23, to: 24, fences: { 23: "```js" } },
      { from: 28, to: 29, fences: { 28: "```" } },
    ],
    // Not 19: its list marker is drawn at full size.
    reduced: [2, 4, 6, 8, 10, 12, 15, 17, 21, 23, 28],
  },
];

for (const d of DOCS)
  test(`${d.name}: fences reduced off the block and shown with the caret anywhere in it, line by line; the document unchanged`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await mount(page, d.markdown);
    const source = d.markdown.split("\n");
    expect(d.drawn).toHaveLength(source.length);
    const blockOf = (n: number) => d.blocks.find((b) => b.from <= n && n <= b.to);
    // What each line shows with the caret on line n.
    const shownOn = (n: number) => {
      const block = blockOf(n);
      return d.drawn.map((t, i) =>
        i === n ? source[i] : block && i in block.fences ? block.fences[i] : t,
      );
    };

    // The caret starts on line 0, outside every block.
    const atMount = await lines(page);
    expect(atMount.map((l) => l.text)).toEqual(shownOn(0));
    // Every line of a block has the code block look, and the reduced fence
    // lines are half as tall as a line of code.
    const code = new Set<number>();
    for (const { from, to } of d.blocks) for (let i = from; i <= to; i++) code.add(i);
    for (const [from, to] of d.indented ?? []) for (let i = from; i <= to; i++) code.add(i);
    const lineHeight = atMount[d.blocks[0].from + 1].height;
    for (const [i, l] of atMount.entries()) {
      expect(l.classes.includes("cm-lp-codeblock"), `line ${i}`).toBe(code.has(i));
      expect(l.classes.includes("cm-lp-fence"), `line ${i}`).toBe(d.reduced.includes(i));
      if (d.reduced.includes(i))
        expect(l.height, `line ${i}`).toBeCloseTo(lineHeight / 2, 0);
    }

    // The caret on each line in turn: its block's fences show, on full
    // height lines; outside a block, everything is as at mount, but for a
    // blank line between blocks, drawn as its gap, which is a whole line
    // with the caret on it (gaps.ts).
    for (let n = 0; n < source.length; n++) {
      await clickLine(page, n);
      const now = await lines(page);
      const block = blockOf(n);
      expect(now.map((l) => l.text), `caret on line ${n}`).toEqual(shownOn(n));
      expect(
        now.map((l) => l.height),
        `caret on line ${n}`,
      ).toEqual(
        atMount.map((l, i) =>
          block && i in block.fences
            ? lineHeight
            : i === n && l.classes.some((c) => c.startsWith("cm-lp-gap-"))
              ? 28
              : l.height,
        ),
      );
    }

    // Rendering never edits the document.
    expect(await getMarkdown(page)).toBe(d.markdown);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

test("a selection that reaches into a block from outside shows its fences, and one that leaves it hides them", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\nText\n\n```js\nconst a = 1;\n```\n\nEnd\n";
  await mount(page, doc);
  expect((await texts(page)).slice(4, 7)).toEqual(["", "const a = 1;", ""]);
  await clickLine(page, 2);
  await clickLine(page, 5, true);
  expect((await texts(page)).slice(4, 7)).toEqual(["```js", "const a = 1;", "```"]);
  await clickLine(page, 8);
  expect((await texts(page)).slice(4, 7)).toEqual(["", "const a = 1;", ""]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("every line of a fenced or indented block has the code background and code's font, on the edited line too, with the block's ends rounded", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n```js\nconst a = 1;\nlet b = 2;\n```\n\n    indented\n    more\n";
  await mount(page, doc);
  // Each line's background, font and corners. The caret's line outside a
  // block has a wash of its own, said instead; in a block it has the
  // block's background.
  const look = () =>
    page.locator(LINE).evaluateAll((els) =>
      els.map((el) => {
        const s = getComputedStyle(el);
        const caret = el.classList.contains("cm-activeLine");
        const background =
          caret && !el.classList.contains("cm-lp-codeblock") ? "caret's line" : s.backgroundColor;
        const font = s.fontFamily.startsWith("ui-monospace,")
          ? "code"
          : /^"?Segoe UI Variable Text"?,/.test(s.fontFamily)
            ? "text"
            : s.fontFamily;
        return `${background} ${font} ${s.borderTopLeftRadius}/${s.borderBottomRightRadius}`;
      }),
    );
  const off = await look();
  const plain = "rgba(0, 0, 0, 0) text 0px/0px";
  const code = (radius: string) => `rgba(0, 0, 0, 0.04) code ${radius}`;
  // The caret is at the start.
  expect(off).toEqual([
    "caret's line text 4px/4px",
    plain,
    code("6px/0px"),
    code("0px/0px"),
    code("0px/0px"),
    code("0px/6px"),
    plain,
    code("6px/0px"),
    code("0px/6px"),
    plain,
  ]);
  // The caret's line, in a block: the block's background.
  const moved = [plain, ...off.slice(1)];
  await clickLine(page, 3);
  expect(await look()).toEqual(moved);
  await clickLine(page, 7);
  expect(await look()).toEqual(moved);
  expect(errors).toEqual([]);
});

test("nothing inside a code block is rendered: its markdown shows as typed, and a markdown block is highlighted as markdown", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const syntax = [
    "# Not a heading",
    "Some **bold**, *italic*, ~~struck~~ and `code`.",
    "A [link](http://example.com), <http://example.com> and http://example.com.",
    "- [ ] not a task",
    "> not a quote",
    "[ref]: http://example.com",
    "[ref]",
  ];
  const doc =
    `Intro\n\n\`\`\`md\n${syntax.join("\n")}\n\`\`\`\n\n` +
    `\`\`\`\n${syntax.join("\n")}\n\`\`\`\n\n${syntax.map((l) => `    ${l}`).join("\n")}\n`;
  await mount(page, doc);
  const drawn = await texts(page);
  const n = syntax.length;
  // The md block's lines are 3 to 2+n; the plain block's from 6+n; the
  // indented block's from 8+2n.
  expect(drawn.slice(3, 3 + n)).toEqual(syntax);
  expect(drawn.slice(6 + n, 6 + 2 * n)).toEqual(syntax);
  expect(drawn.slice(8 + 2 * n, 8 + 3 * n)).toEqual(syntax.map((l) => `    ${l}`));
  // None of live preview's inline or block drawing, anywhere.
  expect(
    await page.locator(`${LINE} .cm-lp-link, ${LINE} .cm-lp-code, ${LINE} .cm-lp-bullet, ${LINE} .cm-lp-list-mark, ${LINE} input`).count(),
  ).toBe(0);
  expect(
    await page.locator(`${LINE}[class*="cm-lp-h"], ${LINE}[class*="cm-lp-quote"]`).count(),
  ).toBe(0);
  // The md block is highlighted as markdown: its heading's text is bold
  // (its `#` is a mark, plain).
  const weight = (i: number) =>
    page
      .locator(LINE)
      .nth(i)
      .evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && !/[A-Za-z]/.test(text.textContent ?? "")) text = walker.nextNode();
        return getComputedStyle(text!.parentElement!).fontWeight;
      });
  expect(await weight(3)).toBe("700");
  expect(await weight(6 + n)).toBe("400");
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("changing a block's info string to a language not loaded yet highlights it in that language once rendered() resolves", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n```text\nfn main() {}\n```\n";
  await mount(page, doc);
  const fnColour = () =>
    page
      .locator(LINE)
      .nth(3)
      .evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode()!;
        return { text: (text as Text).data, colour: getComputedStyle(text.parentElement!).color };
      });
  const before = await fnColour();
  expect(before.text).toBe("fn main() {}");
  // The opening fence shows as text once the caret is on it.
  await clickLine(page, 2);
  await page.keyboard.press("End");
  for (let i = 0; i < "text".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("rust");
  await rendered(page);
  expect((await texts(page)).slice(2, 5)).toEqual(["```rust", "fn main() {}", "```"]);
  expect(await fnColour()).toEqual({ text: "fn", colour: KEYWORD });
  expect(before.colour).not.toBe(KEYWORD);
  expect(await getMarkdown(page)).toBe(doc.replace("```text", "```rust"));
  expect(errors).toEqual([]);
});

// The one change to editing (src/editor/codemirror.ts, `codeLanguages`): in
// a block parsed in its language, Enter indents the new line as that
// language does. Elsewhere it copies the line's indentation, as before.
test("Enter in a block indents the new line by its language's rules, and in a block without one copies the line's indentation", async ({
  page,
}) => {
  const errors = await openHarness(page);
  for (const [info, expected] of [
    ["js", "function f() {\n  x\n}"],
    ["foo", "function f() {\nx\n}"],
  ]) {
    const doc = `Intro\n\n\`\`\`${info}\nfunction f() {\n}\n\`\`\`\n`;
    await mount(page, doc);
    await clickLine(page, 3);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("x");
    expect(await getMarkdown(page), info).toBe(
      `Intro\n\n\`\`\`${info}\n${expected}\n\`\`\`\n`,
    );
  }
  expect(errors).toEqual([]);
});
