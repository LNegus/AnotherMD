import { expect, type Page, test } from "@playwright/test";

// Deeply nested inline markdown (src/editor/inlineNesting.ts).
// @lezer/markdown overflowed the call stack writing inline content nested
// some thousands of levels deep, so the document didn't open, or the edit
// that made it wasn't applied. Inline content now nests 100 levels
// (MAX_INLINE_NESTING) and what is deeper stays text. Each document here
// opens with every character of it in the editor, parsed to its end, and
// can be typed in.
//
// The sizes are ones that overflowed before the cap, on the e2e harness
// (2026-11-16): a document 10,000 levels of emphasis deep threw in
// Chromium 156 (WebKit 27.2 opened it, and took 5.6 s over a click and one
// typed character); 20,000 levels of each kind threw in both. Without the
// cap every test here but the last fails in both browsers.
//
// Since the parse limits (src/editor/sectionLimits.ts), a paragraph with
// more than MAX_SECTION_MARKS marks isn't read for inline markdown at all,
// so those documents now open as plain source, which the tests here check
// too; the cap is checked on documents nested 200 or 400 levels, deeper
// than it and within the limits.

/** src/editor/limits.ts's MAX_INLINE_NESTING. */
const MAX = 100;

/** Levels past the cap, with the marks within the parse limits. */
const DEEPER = 200;

const LINE = ".cm-content .cm-line";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // A view plugin that throws is caught by CodeMirror and logged.
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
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

/**
 * The state's syntax tree: how far it reaches, its deepest node's depth
 * (the Document is 0), and how many nodes it has of each name. And the
 * ranges live preview hides. Walked with a cursor, with no recursion.
 */
const inspect = (page: Page) =>
  page.evaluate(async () => {
    const { view, EditorView, syntaxTree } = await window.harness.codeMirror();
    const tree = syntaxTree(view.state);
    const counts: Record<string, number> = {};
    let depth = 0;
    let deepest = 0;
    const cursor = tree.cursor();
    walk: for (;;) {
      counts[cursor.name] = (counts[cursor.name] ?? 0) + 1;
      if (cursor.firstChild()) {
        depth += 1;
        deepest = Math.max(deepest, depth);
        continue;
      }
      while (!cursor.nextSibling()) {
        if (!cursor.parent()) break walk;
        depth -= 1;
      }
    }
    const hidden: { from: number; to: number }[] = [];
    for (const source of view.state.facet(EditorView.decorations)) {
      const set = typeof source === "function" ? source(view) : source;
      for (const range = set.iter(); range.value; range.next())
        if (range.value.point && range.from < range.to)
          hidden.push({ from: range.from, to: range.to });
    }
    return { length: tree.length, deepest, counts, hidden };
  });

/** Click the start of line `n` (0-based) and type `text` there. */
async function typeOnLine(page: Page, n: number, text: string) {
  await page.locator(LINE).nth(n).click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(text);
  await rendered(page);
}

test("the reported document opens with every character, and takes typing", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // The document from the bug report, as written there: past the parse
  // limits, so plain source, with nothing parsed in it, hidden or drawn.
  const whole =
    "Intro\n\n[" + "*".repeat(20000) + "a" + "*".repeat(20000) + "]\n";
  await mount(page, whole);
  expect(await getMarkdown(page)).toBe(whole);
  const plain = await inspect(page);
  expect(plain.length).toBe(whole.length);
  expect(plain.counts.Link).toBeUndefined();
  expect(plain.counts.StrongEmphasis).toBeUndefined();
  expect(plain.hidden).toEqual([]);
  await typeOnLine(page, 2, "Z");
  const typedWhole = await getMarkdown(page);
  expect(typedWhole).toHaveLength(whole.length + 1);
  expect(typedWhole.replace("Z", "")).toBe(whole);

  // The same, 400 marks a side, within the limits.
  const text = "Intro\n\n[" + "*".repeat(400) + "a" + "*".repeat(400) + "]\n";
  await mount(page, text);
  expect(await getMarkdown(page)).toBe(text);

  // Parsed to the end. The brackets are a Link, the first level; 99 levels
  // of StrongEmphasis are inside it, and the rest is their text.
  const tree = await inspect(page);
  expect(tree.length).toBe(text.length);
  expect(tree.counts.Link).toBe(1);
  expect(tree.counts.StrongEmphasis).toBe(MAX - 1);
  // Document, Paragraph, the 100 levels, and the last one's marks.
  expect(tree.deepest).toBe(MAX + 2);

  // Nothing past the capped levels' marks is hidden: 2 characters a level
  // at each end, and the brackets.
  const from = text.indexOf("[");
  const to = text.lastIndexOf("]") + 1;
  const marks = 1 + 2 * (MAX - 1);
  for (const range of tree.hidden)
    expect(
      range.to <= from + marks || range.from >= to - marks,
      `hidden ${range.from} to ${range.to}`,
    ).toBe(true);

  await typeOnLine(page, 2, "Z");
  const typed = await getMarkdown(page);
  expect(typed).toHaveLength(text.length + 1);
  expect(typed.replace("Z", "")).toBe(text);
  expect(errors).toEqual([]);
});

interface Deep {
  name: string;
  /** The document, nested `levels` deep. */
  text: (levels: number) => string;
  /** The node each level is. */
  node: string;
  /** Tree levels around the nested nodes, more than Document and Paragraph. */
  around?: number;
}

const DEEP: Deep[] = [
  {
    name: "strong emphasis in one run of asterisks",
    text: (n) => `Intro\n\n${"**".repeat(n)}a${"**".repeat(n)}\n`,
    node: "StrongEmphasis",
  },
  {
    name: "strong emphasis in one run of underscores",
    text: (n) => `Intro\n\n${"__".repeat(n)}a${"__".repeat(n)}\n`,
    node: "StrongEmphasis",
  },
  {
    name: "emphasis with a word at each level",
    text: (n) => `Intro\n\n${"*a ".repeat(n)}a${" a*".repeat(n)}\n`,
    node: "Emphasis",
  },
  {
    name: "strikethrough with a word at each level",
    text: (n) => `Intro\n\n${"~~a ".repeat(n)}a${" a~~".repeat(n)}\n`,
    node: "Strikethrough",
  },
  {
    name: "images in images",
    text: (n) => `Intro\n\n${"![".repeat(n)}a${"]".repeat(n)}\n`,
    node: "Image",
  },
  {
    name: "strong emphasis in a heading",
    text: (n) => `Intro\n\n# ${"**".repeat(n)}a${"**".repeat(n)}\n`,
    node: "StrongEmphasis",
  },
  {
    name: "strong emphasis in a table cell",
    text: (n) =>
      `Intro\n\n| ${"**".repeat(n)}a${"**".repeat(n)} |\n| - |\n| b |\n`,
    node: "StrongEmphasis",
    // Table, TableHeader and TableCell, in place of Paragraph.
    around: 2,
  },
];

for (const { name, text, node, around = 0 } of DEEP) {
  test(`${DEEPER} levels of ${name} open, the first 100 parsed`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const doc = text(DEEPER);
    await mount(page, doc);
    expect(await getMarkdown(page)).toBe(doc);
    const tree = await inspect(page);
    expect(tree.length).toBe(doc.length);
    expect(tree.counts[node]).toBe(MAX);
    expect(tree.deepest).toBe(MAX + 2 + around);

    await typeOnLine(page, 0, "Z");
    expect(await getMarkdown(page)).toBe(`Z${doc}`);
    expect(errors).toEqual([]);
  });

  test(`20,000 levels of ${name} open as plain source`, async ({ page }) => {
    const errors = await openHarness(page);
    const doc = text(20000);
    await mount(page, doc);
    expect(await getMarkdown(page)).toBe(doc);
    const tree = await inspect(page);
    expect(tree.length).toBe(doc.length);
    expect(tree.counts[node]).toBeUndefined();

    await typeOnLine(page, 0, "Z");
    expect(await getMarkdown(page)).toBe(`Z${doc}`);
    expect(errors).toEqual([]);
  });
}

test("deep emphasis in a ```md fence, which another parser parses", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const deep = "*".repeat(2 * DEEPER) + "a" + "*".repeat(2 * DEEPER);
  const text = `Intro\n\n\`\`\`md\n${deep}\n\`\`\`\n`;
  await mount(page, text);
  // rendered() has waited for the fence's language, and for the parse with
  // it; parse on to the end with it.
  await mount(page, text);
  expect(await getMarkdown(page)).toBe(text);

  // The fence's own tree, at the `a`: the innermost emphasis it kept, 100
  // levels below its paragraph.
  const inner = await page.evaluate(async (at) => {
    const { view, syntaxTree } = await window.harness.codeMirror();
    const names: string[] = [];
    for (
      let node: { name: string; parent: typeof node } | null = syntaxTree(
        view.state,
      ).resolveInner(at, 1);
      node;
      node = node.parent
    )
      names.push(node.name);
    return names;
  }, text.indexOf("a*"));
  expect(inner.filter((name) => name === "StrongEmphasis")).toHaveLength(MAX);
  expect(inner.slice(MAX)).toEqual([
    "Paragraph",
    "Document",
    "FencedCode",
    "Document",
  ]);

  await typeOnLine(page, 0, "Z");
  expect(await getMarkdown(page)).toBe(`Z${text}`);
  expect(errors).toEqual([]);
});

test("deep emphasis arriving in an open document is applied", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const deep = "*".repeat(2 * DEEPER) + "a" + "*".repeat(2 * DEEPER);
  await mount(page, "Intro\n\nEnd\n");

  // As a paste: one change, parsed by the transaction that applies it.
  await page.evaluate(async (insert) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: 7, insert } });
    await window.harness.parseAll();
    await window.harness.rendered();
  }, deep);
  expect(await getMarkdown(page)).toBe(`Intro\n\n${deep}End\n`);
  expect((await inspect(page)).counts.StrongEmphasis).toBe(MAX);

  // And as a new text for the document.
  const text = `Intro\n\n${deep}\n`;
  await page.evaluate(async (md) => {
    await window.harness.setMarkdown(md);
    await window.harness.parseAll();
    await window.harness.rendered();
  }, text);
  expect(await getMarkdown(page)).toBe(text);
  expect((await inspect(page)).counts.StrongEmphasis).toBe(MAX);
  expect(errors).toEqual([]);
});

/**
 * Enter at the end of `deep`, the last line of `top + deep`, with the view
 * left at the top, so that the tree stops far above the caret: where
 * mount() left it (`parsed` "mount"), or at the end of `top`'s last line
 * ("top"). Or with the whole document parsed ("all"), for what the whole
 * parse gives. Then Backspace. With "top" and "all" the tree is parsed
 * that far before each key, since the edit before can leave it shorter.
 * Both keys in one task, so the background parse hasn't run in between.
 * The tree's length before the keys; for each edit the keys dispatched to
 * the view, the length of the tree in the state it was dispatched on and
 * the end of the caret's line there; and the text below `top` after them.
 *
 * Those are the trees the keys ran their commands on when they parsed on
 * (src/editor/markdownKeys.ts, onParsedTree), read before CodeMirror parses
 * again for the edit. The tree after the keys isn't what they parsed: each
 * edit's own parse stops once it has taken 20 ms (@codemirror/language,
 * Work.Apply), and on a busy machine it stopped short of the deep line
 * after a key had parsed past it. Nor can that parse be given all the
 * time it needs: Enter scrolls to the caret, so Backspace's own parse
 * aims at the end of the document, whatever the keys had parsed.
 */
async function enterFarBelow(
  page: Page,
  top: string,
  deep: string,
  parsed: "mount" | "top" | "all",
) {
  const result = await page.evaluate(
    async ({ markdown, topEnd, parsed }) => {
      window.harness.mount(markdown);
      await window.harness.rendered();
      if (parsed === "all") await window.harness.parseAll();
      const { view, forceParsing, syntaxTree } =
        await window.harness.codeMirror();
      const parse = () => {
        if (parsed !== "mount")
          forceParsing(
            view,
            parsed === "top" ? topEnd : view.state.doc.length,
            Infinity,
          );
      };
      parse();
      view.dispatch({ selection: { anchor: markdown.length } });
      view.focus();
      const before = syntaxTree(view.state).length;
      const edits: { tree: number; lineEnd: number }[] = [];
      type Dispatch = (...args: unknown[]) => void;
      const shown = view as unknown as { dispatch: Dispatch };
      const dispatch = view.dispatch.bind(view) as Dispatch;
      shown.dispatch = (...args) => {
        const { state } = view;
        dispatch(...args);
        if (view.state.doc !== state.doc)
          edits.push({
            tree: syntaxTree(state).length,
            lineEnd: state.doc.lineAt(state.selection.main.head).to,
          });
      };
      try {
        for (const [key, keyCode] of [
          ["Enter", 13],
          ["Backspace", 8],
        ] as const) {
          parse();
          view.contentDOM.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              code: key,
              keyCode,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      } finally {
        // The prototype's again.
        delete (shown as Partial<typeof shown>).dispatch;
      }
      return { before, edits, markdown: await window.harness.getMarkdown() };
    },
    // The end of top's last line: a parse to its start would read the line
    // after it, the deep one, too.
    { markdown: top + deep, topEnd: top.length - 1, parsed },
  );
  expect(result.markdown.startsWith(top)).toBe(true);
  return { ...result, text: result.markdown.slice(top.length) };
}

// The markdown keymap parses for itself when the caret is far past the tree
// (src/editor/markdownKeys.ts): from near the caret, in a second state,
// when the deep line starts within its NEAR (50,000) characters of the
// caret; otherwise on from where the tree stopped, to the caret. Both go
// through the same parser as the editor's own parse.
const FAR_BELOW = [
  {
    name: "parsed from near the caret",
    top: `Intro\n\n${Array.from(
      { length: 6_000 },
      (_, i) => `Paragraph ${i}, a line of plain text.\n`,
    ).join("\n")}\n`,
    // 15,000 levels of images in emphasis, 37,503 characters, parsed from
    // its own line, where the paragraphs above end.
    deep: `- ${"![*".repeat(7_500)}a${"*]".repeat(7_500)}`,
    fromNear: true,
    parsed: "mount",
  },
  {
    name: "parsed on to the caret",
    // A list from the top, so there's no place to parse from near the
    // caret. Before each key the tree is parsed to the end of the list's
    // lines above the deep one, 80,003 characters above the end of the
    // caret's line, further than NEAR, so the keys parse on over the deep
    // line alone.
    //
    // A key waits for the parser for MAX_KEY_WAIT_MS (100 ms) at most,
    // and past that acts as in plain text (src/editor/markdownKeys.ts,
    // "The wait"). From where mount() leaves the tree, 3,033 characters
    // in, the parse on to the caret took 39 to 78 ms in Chromium at a load
    // average of 5.7, and 102 to 139 ms with Chromium's CPU slowed three
    // times (2026-12-01). On a busy machine the first key ran out of its
    // wait, acted as in plain text on the tree mount() left, and failed
    // here. Over the deep line alone, whose inline content is past the
    // parse limits and isn't read, the parse on took 2 to 7 ms, and 48 to
    // 101 ms slowed twenty times.
    //
    // Backspace the same: Enter's edit parses for 20 ms at most
    // (@codemirror/language, Work.Apply), which reached the end of the
    // document on a quiet machine, but with the CPU slowed three times left
    // the tree 6 characters in (2026-12-02). forceParsing on to the caret
    // from there, reusing the list's items, took about 80 ms slowed three
    // times and 245 to 300 ms slowed ten times, and with the tree parsed
    // before the first key alone, Backspace failed here slowed ten times.
    top: `Intro\n\n${Array.from(
      { length: 8_000 },
      (_, i) => `- Item ${i}, a line of plain text.\n`,
    ).join("")}`,
    deep: `- ${"**".repeat(20_000)}a${"**".repeat(20_000)}`,
    fromNear: false,
    parsed: "top",
  },
] as const;

for (const { name, top, deep, fromNear, parsed } of FAR_BELOW)
  test(`Enter and Backspace far past the parse, at the end of deep emphasis: ${name}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    // First, in a page not yet scrolled: Enter scrolls to the caret, and
    // WebKit keeps the host's scroll position for the next document
    // mounted, which is then parsed up to there (as in
    // e2e/markdownKeys.spec.ts).
    const far = await enterFarBelow(page, top, deep, parsed);
    const end = top.length + deep.length;
    expect(far.before).toBeLessThan(end - 50_000);
    // Each key made one edit. The parse from near the caret leaves the
    // editor's own tree short; parsing on, each key's tree reaches the end
    // of the caret's line.
    expect(far.edits).toHaveLength(2);
    for (const { tree, lineEnd } of far.edits)
      if (fromNear) expect(tree, JSON.stringify(far.edits)).toBeLessThan(end);
      else expect(tree, JSON.stringify(far.edits)).toBeGreaterThanOrEqual(lineEnd);
    // Enter was applied, and the line above kept every character; and
    // neither key's parse threw (CodeMirror logs a key's error).
    expect(far.text.startsWith(`${deep}\n`)).toBe(true);
    expect(errors).toEqual([]);
    // What the whole parse gives.
    const whole = await enterFarBelow(page, top, deep, "all");
    expect(far.text).toBe(whole.text);
    // Drawn, with the parse finished first. Enter scrolled to the deep
    // line, so rendered() alone waits for the background parse to get
    // there again after the keys' edits, and that parse spends at most 3 s
    // in every 30 s (@codemirror/language, ParseWorker, Work.ChunkBudget
    // and Work.ChunkTime). On a busy machine 3 s wasn't enough, and the
    // wait for the next 30 s ran past the test's time.
    await page.evaluate(async () => {
      await window.harness.parseAll();
      await window.harness.rendered();
    });
    expect(errors).toEqual([]);
  });

test("100 levels are parsed as before, and the 101st is text", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const nested = (levels: number) =>
    `Intro\n\n${"**".repeat(levels)}a${"**".repeat(levels)}\n`;

  await mount(page, nested(MAX));
  let tree = await inspect(page);
  expect(tree.counts.StrongEmphasis).toBe(MAX);
  expect(tree.counts.EmphasisMark).toBe(2 * MAX);
  // With the caret on line 0, every mark is hidden.
  await expect(page.locator(LINE).nth(2)).toHaveText("a");

  await mount(page, nested(MAX + 1));
  tree = await inspect(page);
  expect(tree.counts.StrongEmphasis).toBe(MAX);
  expect(tree.counts.EmphasisMark).toBe(2 * MAX);
  // The innermost pair of marks is text of the 100th level, and shown.
  await expect(page.locator(LINE).nth(2)).toHaveText("**a**");
  expect(await getMarkdown(page)).toBe(nested(MAX + 1));
  expect(errors).toEqual([]);
});

// Where the cap meets the marks kept around undefined labels
// (livePreview/inline.ts, looseSpans). Past the last level, the images and
// the escapes in them are text in the tree, so a `\*` there is a `*` the
// tree hasn't paired, in brackets that aren't drawn as a link, and the
// emphasis around them keeps its marks, as it does around any such place.
// Within the cap it is drawn as before.
test("an emphasis around undefined images is drawn up to the last level, and keeps its marks past it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const line = (images: number) =>
    `*x ${"![\\* ".repeat(images)}${"]".repeat(images)} y*`;
  // The emphasis is the first level, so 99 images reach the last.
  await mount(page, `Intro\n\n${line(MAX - 1)}\n`);
  await expect(page.locator(LINE).nth(2)).toHaveText(
    line(MAX - 1).slice(1, -1),
  );
  await mount(page, `Intro\n\n${line(MAX)}\n`);
  await expect(page.locator(LINE).nth(2)).toHaveText(line(MAX));
  expect(await getMarkdown(page)).toBe(`Intro\n\n${line(MAX)}\n`);
  expect(errors).toEqual([]);
});

test("the cap counts levels, not how many there are side by side", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // 120 emphasised words in one paragraph, each with a link in bold: 960
  // marks, within the parse limits.
  const text = `Intro\n\n${"*a **[b](c)** d* ".repeat(120)}\n`;
  await mount(page, text);
  const tree = await inspect(page);
  expect(tree.counts.Emphasis).toBe(120);
  expect(tree.counts.StrongEmphasis).toBe(120);
  expect(tree.counts.Link).toBe(120);
  expect(tree.counts.URL).toBe(120);
  expect(await getMarkdown(page)).toBe(text);
  expect(errors).toEqual([]);
});
