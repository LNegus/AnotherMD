import { expect, type Page, test } from "@playwright/test";

import { type Helpers, HELPERS } from "./exporting.ts";

// Deeply nested blocks (src/editor/blockNesting.ts). Quotes and lists
// nested some thousands of levels deep parsed into a tree as deep, and what
// read it with a call per level overflowed the call stack:
// @lezer/highlight's highlighter ("CodeMirror plugin crashed") and live
// preview's tables, whose state field then threw on every edit, so typing
// changed nothing. Blocks now nest 100 levels (MAX_BLOCK_NESTING), a list
// level counting two, and the marks past that stay text. Each document here
// opens with every character of it in the editor, parsed to its end, and
// can be typed in on its deep line. The export's highlighting of a ```md
// fence reads such a tree the same way, and exports it whole.
//
// The sizes are ones that overflowed before the cap, on the e2e harness
// (2026-11-16 to 2026-11-19): 20,000 quotes in both
// browsers, and in Chromium 156 typing on its line changed nothing; 20,000
// list markers in both; 3,000 list markers in Chromium; and 20,000 quotes in
// a ```md fence in both, in the editor and in the export. Without the cap
// every test here fails in both browsers but two, which check what the cap
// leaves alone: a list's further items at the deepest level (which a cap
// that counted them as new lists fails), and nesting a few levels deep. In
// WebKit the export of 3,000 list levels passes without it too.

/** src/editor/limits.ts's MAX_BLOCK_NESTING. */
const MAX = 100;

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
 * ranges live preview hides or draws over. Walked with a cursor, with no
 * recursion.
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

/**
 * Type `Z` on line `n` of `text`, mounted: the document must then be `text`
 * with one `Z` added, on that line.
 */
async function typeOnDeepLine(page: Page, text: string, n = 2) {
  await typeOnLine(page, n, "Z");
  const typed = await getMarkdown(page);
  expect(typed).toHaveLength(text.length + 1);
  const at = typed.indexOf("Z");
  expect(typed.slice(0, at) + typed.slice(at + 1)).toBe(text);
  expect(text.slice(0, at).split("\n")).toHaveLength(n + 1);
}

test("the reported document opens with every character, and takes typing", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // The document from the bug report, as written there.
  const text = "Intro\n\n" + ">".repeat(20000) + " a\n";
  await mount(page, text);
  expect(await getMarkdown(page)).toBe(text);

  // Parsed to the end: 100 quotes, and the rest of the line their
  // paragraph's text.
  const tree = await inspect(page);
  expect(tree.length).toBe(text.length);
  expect(tree.counts.Blockquote).toBe(MAX);
  expect(tree.counts.QuoteMark).toBe(MAX);
  expect(tree.counts.Paragraph).toBe(2);
  // Document, the 100 quotes, and the last one's paragraph.
  expect(tree.deepest).toBe(MAX + 1);

  // Live preview hides the quotes' marks and nothing after them.
  const marks = text.indexOf(">") + MAX;
  expect(tree.hidden.length).toBeGreaterThan(0);
  for (const range of tree.hidden)
    expect(range.to, `hidden ${range.from} to ${range.to}`).toBeLessThanOrEqual(
      marks,
    );

  await typeOnDeepLine(page, text);
  expect(errors).toEqual([]);
});

interface Deep {
  name: string;
  /** The document, `levels` blocks deep on its line 2. */
  text: (levels: number) => string;
  /** The nodes each level of it is, and how many tree levels they take. */
  nodes: readonly string[];
  /** The marks those levels start with, and how long each one is. */
  mark: { name: string; length: number };
}

const DEEP: Deep[] = [
  {
    name: "bullet list markers",
    text: (n) => `Intro\n\n${"- ".repeat(n)}a\n`,
    nodes: ["BulletList", "ListItem"],
    mark: { name: "ListMark", length: 2 },
  },
  {
    name: "ordered list markers",
    text: (n) => `Intro\n\n${"1. ".repeat(n)}a\n`,
    nodes: ["OrderedList", "ListItem"],
    mark: { name: "ListMark", length: 3 },
  },
  {
    name: "quotes with a space after each mark",
    text: (n) => `Intro\n\n${"> ".repeat(n)}a\n`,
    nodes: ["Blockquote"],
    mark: { name: "QuoteMark", length: 2 },
  },
  {
    name: "quotes and bullet lists in turn",
    text: (n) => `Intro\n\n${"> - ".repeat(n / 2)}a\n`,
    nodes: ["Blockquote", "BulletList", "ListItem"],
    mark: { name: "", length: 0 },
  },
];

for (const levels of [3000, 20000])
  for (const { name, text, nodes, mark } of DEEP)
    test(`${levels.toLocaleString("en")} ${name} open, the first 100 levels parsed`, async ({
      page,
    }) => {
      const errors = await openHarness(page);
      const doc = text(levels);
      await mount(page, doc);
      expect(await getMarkdown(page)).toBe(doc);
      const tree = await inspect(page);
      expect(tree.length).toBe(doc.length);
      // At most 100 levels of blocks, then the line's paragraph.
      const blocks = nodes.reduce((sum, node) => sum + (tree.counts[node] ?? 0), 0);
      expect(blocks).toBeLessThanOrEqual(MAX);
      expect(blocks).toBeGreaterThan(MAX - nodes.length);
      expect(tree.deepest).toBe(blocks + 1);
      expect(tree.counts.Paragraph).toBe(2);
      if (mark.name) {
        // Nothing past the marks the levels start with is hidden.
        const levels = blocks / nodes.length;
        expect(tree.counts[mark.name]).toBe(levels);
        const marks = doc.indexOf("\n\n") + 2 + levels * mark.length;
        for (const range of tree.hidden)
          expect(range.to, `hidden ${range.from} to ${range.to}`).toBeLessThanOrEqual(
            marks,
          );
      }

      await typeOnDeepLine(page, doc);
      expect(errors).toEqual([]);
    });

test("blocks nest 100 levels, and the marks of a 101st are its text", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // The line; how many quotes, lists and items it opens; and its text.
  const cases: [string, number, number, string][] = [
    [`${">".repeat(MAX)} a`, MAX, 0, "a"],
    [`${">".repeat(MAX + 1)} a`, MAX, 0, "> a"],
    // A list level is two: a list and its item.
    [`${"- ".repeat(MAX / 2)}a`, 0, MAX / 2, "a"],
    [`${"- ".repeat(MAX / 2 + 1)}a`, 0, MAX / 2, "- a"],
    [`${">".repeat(MAX - 2)} - a`, MAX - 2, 1, "a"],
    [`${">".repeat(MAX - 1)} - a`, MAX - 1, 0, "- a"],
  ];
  for (const [line, quotes, lists, paragraph] of cases) {
    await mount(page, `${line}\n`);
    const found = await page.evaluate(async () => {
      const { view, syntaxTree } = await window.harness.codeMirror();
      const { doc } = view.state;
      const counts: Record<string, number> = {};
      let text = "";
      syntaxTree(view.state).iterate({
        enter(node) {
          counts[node.name] = (counts[node.name] ?? 0) + 1;
          if (node.name === "Paragraph")
            text = doc.sliceString(node.from, node.to);
        },
      });
      return { counts, text };
    });
    expect(found.counts.Blockquote ?? 0, line).toBe(quotes);
    expect(found.counts.BulletList ?? 0, line).toBe(lists);
    expect(found.counts.ListItem ?? 0, line).toBe(lists);
    expect(found.counts.Paragraph, line).toBe(1);
    expect(found.text, line).toBe(paragraph);
  }
  expect(errors).toEqual([]);
});

test("a list's further items, at the deepest level, are items", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // 49 levels of list, then two more items in the 50th, the deepest.
  const deep = "  ".repeat(MAX / 2 - 1);
  const text = `${"- ".repeat(MAX / 2)}a\n${deep}- b\n${deep}- c\n`;
  await mount(page, text);
  const tree = await inspect(page);
  expect(tree.counts.BulletList).toBe(MAX / 2);
  expect(tree.counts.ListItem).toBe(MAX / 2 + 2);
  expect(tree.counts.Paragraph).toBe(3);
  expect(tree.deepest).toBe(MAX + 1);
  await typeOnDeepLine(page, text);
  expect(errors).toEqual([]);
});

test("deep quotes in a ```md fence, which another parser parses", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const deep = ">".repeat(20000) + " a";
  const text = `Intro\n\n\`\`\`md\n${deep}\n\`\`\`\n`;
  await mount(page, text);
  // rendered() has waited for the fence's language, and for the parse with
  // it; parse on to the end with it.
  await mount(page, text);
  expect(await getMarkdown(page)).toBe(text);

  // The fence's own tree, at the `a`: its paragraph, 100 quotes below its
  // document.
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
  }, text.indexOf(" a") + 1);
  expect(inner[0]).toBe("Paragraph");
  expect(inner.filter((name) => name === "Blockquote")).toHaveLength(MAX);
  expect(inner.slice(MAX + 1)).toEqual(["Document", "FencedCode", "Document"]);

  await typeOnLine(page, 0, "Z");
  expect(await getMarkdown(page)).toBe(`Z${text}`);
  expect(errors).toEqual([]);
});

// The export highlights a ```md fence with the same language's parser and
// @lezer/highlight's highlightCode, which recurses once per level too
// (src/editor/look.ts, codeRuns). Without the cap renderExport() rejected
// with the RangeError: in Chromium for all three, in WebKit for 20,000.
for (const [name, deep] of [
  ["20,000 quotes", ">".repeat(20000) + " a"],
  ["3,000 list levels", "- ".repeat(3000) + "a"],
  ["20,000 list levels", "- ".repeat(20000) + "a"],
])
  test(`${name} in a \`\`\`md fence export with every character`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const text = `Intro\n\n\`\`\`md\n${deep}\n\`\`\`\n`;
    const code = await page.evaluate(
      async ({ text, url }) => {
        const { render, joined } = (await import(url)) as Helpers;
        const html = await joined(await render(text));
        const pre = new DOMParser()
          .parseFromString(html, "text/html")
          .querySelectorAll("pre");
        return [...pre].map((element) => element.textContent);
      },
      { text, url: HELPERS },
    );
    expect(code).toEqual([deep]);
    expect(errors).toEqual([]);
  });

test("deep quotes arriving in an open document are applied", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const deep = ">".repeat(20000) + " a\n";
  await mount(page, "Intro\n\nEnd\n");

  // As a paste: one change, parsed by the transaction that applies it.
  await page.evaluate(async (insert) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ changes: { from: 7, insert } });
    await window.harness.parseAll();
    await window.harness.rendered();
  }, deep);
  expect(await getMarkdown(page)).toBe(`Intro\n\n${deep}End\n`);
  expect((await inspect(page)).counts.Blockquote).toBe(MAX);

  // As typing: one more `>` at the start of the line, the 20,001st.
  await typeOnLine(page, 2, ">");
  expect(await getMarkdown(page)).toBe(`Intro\n\n>${deep}End\n`);
  expect((await inspect(page)).counts.Blockquote).toBe(MAX);

  // And as a new text for the document.
  const text = `Intro\n\n- ${"- ".repeat(19999)}a\n`;
  await page.evaluate(async (md) => {
    await window.harness.setMarkdown(md);
    await window.harness.parseAll();
    await window.harness.rendered();
  }, text);
  expect(await getMarkdown(page)).toBe(text);
  expect((await inspect(page)).counts.ListItem).toBe(MAX / 2);
  await typeOnDeepLine(page, text);
  expect(errors).toEqual([]);
});

test("nesting a few levels deep parses as before", async ({ page }) => {
  const errors = await openHarness(page);
  const text = "> - a\n>   > 1. b\n>   >    > c\n\n- x\n  - y\n    > z\n";
  await mount(page, text);
  // Each node's name, indented by its depth. As @lezer/markdown parses it
  // without the cap.
  const names = await page.evaluate(async () => {
    const { view, syntaxTree } = await window.harness.codeMirror();
    const found: string[] = [];
    let depth = 0;
    syntaxTree(view.state).iterate({
      enter(node) {
        found.push("  ".repeat(depth) + node.name);
        depth += 1;
      },
      leave() {
        depth -= 1;
      },
    });
    return found;
  });
  expect(names).toEqual([
    "Document",
    "  Blockquote",
    "    QuoteMark",
    "    BulletList",
    "      ListItem",
    "        ListMark",
    "        Paragraph",
    "        QuoteMark",
    "        Blockquote",
    "          QuoteMark",
    "          OrderedList",
    "            ListItem",
    "              ListMark",
    "              Paragraph",
    "              QuoteMark",
    "              QuoteMark",
    "              Blockquote",
    "                QuoteMark",
    "                Paragraph",
    "  BulletList",
    "    ListItem",
    "      ListMark",
    "      Paragraph",
    "      BulletList",
    "        ListItem",
    "          ListMark",
    "          Paragraph",
    "          Blockquote",
    "            QuoteMark",
    "            Paragraph",
  ]);
  expect(errors).toEqual([]);
});
