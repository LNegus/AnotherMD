import { expect, type Page, test } from "@playwright/test";

// Enter and Backspace far past the end of the syntax tree, where the
// markdown keymap runs them on a tree parsed from near the caret rather
// than parsing the whole document first (src/editor/markdownKeys.ts, "Parse
// from near the caret"). The edit has to be the one the whole parse gives,
// wherever the parse from near the caret had to start: that is checked key
// by key in documents written to mislead the search for that place, and
// over generated ones. e2e/livePreviewBlocks.spec.ts has the keymap's other
// tests past the end of the tree, which press real keys.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** About 230,000 characters of short paragraphs, ending in a blank line. */
const TOP = `Intro\n\n${Array.from(
  { length: 6_000 },
  (_, i) => `Paragraph ${i}, a line of plain text.\n`,
).join("\n")}\n`;

/**
 * The key pressed with the caret at `¦` in `text`, which follows `top`,
 * and the text after it. With `parsed` true, the whole document is parsed
 * first; with a number, the document up to there.
 */
async function press(
  page: Page,
  top: string,
  text: string,
  key: string,
  parsed: boolean | number,
) {
  const at = top.length + text.indexOf("¦");
  const result = await page.evaluate(
    async ({ markdown, at, key, parsed }) => {
      window.harness.mount(markdown);
      await window.harness.rendered();
      if (parsed === true) await window.harness.parseAll();
      const { view, forceParsing, syntaxTree } =
        await window.harness.codeMirror();
      if (typeof parsed === "number") forceParsing(view, parsed, Infinity);
      // Without scrolling there: the view stays at the top, so CodeMirror
      // parses no further than 100,000 characters past it by itself
      // (codemirror.ts, "What rendered() waits for").
      view.dispatch({ selection: { anchor: at } });
      view.focus();
      const before = syntaxTree(view.state).length;
      // In the same task as the two readings after it, so that the
      // background parse, which the edit's scrolling starts, hasn't run.
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code: key,
          keyCode: key === "Enter" ? 13 : 8,
          bubbles: true,
          cancelable: true,
        }),
      );
      const after = syntaxTree(view.state).length;
      const head = view.state.selection.main.head;
      return { before, after, head, markdown: await window.harness.getMarkdown() };
    },
    { markdown: top + text.replace("¦", ""), at, key, parsed },
  );
  // Not the whole text in a failure: only what follows `top`.
  expect(result.markdown.startsWith(top)).toBe(true);
  const { before, after, head } = result;
  return { before, after, head, at, text: result.markdown.slice(top.length) };
}

/** A code block's language is loaded, so the cases parse it as the app would. */
async function loadJavaScript(page: Page) {
  await page.evaluate(async () => {
    window.harness.mount("```js\nlet a;\n```\n");
    await window.harness.rendered();
  });
}

// `text` follows 230,000 characters of paragraphs, with the caret at `¦`.
// `after` is what the whole parse gives.
const CASES = [
  {
    name: "Enter in a list after a code block that holds list lines and blank lines",
    text: "```\n- not an item\n\nnor a paragraph\n\n- nor this\n```\n\n- item¦",
    key: "Enter",
    after: "```\n- not an item\n\nnor a paragraph\n\n- nor this\n```\n\n- item\n- ",
  },
  {
    name: "Enter on a list line inside a code block left open",
    text: "```\n\ntext\n\n- item¦",
    key: "Enter",
    after: "```\n\ntext\n\n- item\n",
  },
  {
    name: "Enter inside a code block that a shorter fence doesn't close",
    text: "~~~~\n~~~\n\ntext\n\n- item¦",
    key: "Enter",
    after: "~~~~\n~~~\n\ntext\n\n- item\n",
  },
  {
    name: "Enter after a code block closed by a longer fence",
    text: "~~~\n\ntext\n\n~~~~\n- item¦",
    key: "Enter",
    after: "~~~\n\ntext\n\n~~~~\n- item\n- ",
  },
  {
    name: "Enter on a list line inside an HTML comment left open",
    text: "<!--\n\ntext\n\n- item¦",
    key: "Enter",
    after: "<!--\n\ntext\n\n- item\n",
  },
  {
    name: "Enter in a list after an HTML comment closed on its own line",
    text: "<!-- note -->\n- item¦",
    key: "Enter",
    after: "<!-- note -->\n- item\n- ",
  },
  {
    name: "Enter in a list after an HTML block that holds a fence",
    text: "<div>\n```\n\n- item¦",
    key: "Enter",
    after: "<div>\n```\n\n- item\n- ",
  },
  {
    name: "Enter inside a code block opened after an HTML block's blank line",
    text: "<div>\n\n```\n\n- item¦",
    key: "Enter",
    after: "<div>\n\n```\n\n- item\n",
  },
  {
    name: "Enter in a nested list after a code block indented in a list item",
    text: "1. step\n\n   ```\n   code\n\n   more\n   ```\n\n   - sub¦",
    key: "Enter",
    after: "1. step\n\n   ```\n   code\n\n   more\n   ```\n\n   - sub\n   - ",
  },
  {
    name: "Enter inside a code block indented the same with no list above it",
    text: "text\n\n   ```\n   code\n\n- item¦",
    key: "Enter",
    after: "text\n\n   ```\n   code\n\n- item\n",
  },
  {
    name: "Enter inside an indented code block opened after a list has ended",
    text: "- a\n\nb\n\n  ```\n\n- item¦",
    key: "Enter",
    after: "- a\n\nb\n\n  ```\n\n- item\n",
  },
  {
    name: "Enter in a quote",
    text: "> quote¦",
    key: "Enter",
    after: "> quote\n> ",
  },
  {
    name: "Enter on a line that carries on a list item's paragraph",
    text: "- item\ncarried on¦",
    key: "Enter",
    after: "- item\ncarried on\n",
  },
  {
    name: "Enter in a code block in JavaScript indents as JavaScript does",
    text: "```js\nfunction f() {¦",
    key: "Enter",
    after: "```js\nfunction f() {\n  ",
  },
  {
    name: "Backspace after an empty item's marker turns it into spaces",
    text: "<!-- note -->\n\n- item\n- ¦",
    key: "Backspace",
    after: "<!-- note -->\n\n- item\n  ",
  },
  {
    name: "Backspace after a list marker inside a code block deletes a character",
    text: "```\n\n- item\n- ¦",
    key: "Backspace",
    after: "```\n\n- item\n-",
  },
];

for (const c of CASES)
  test(`markdown keymap far past the end of the parse: ${c.name}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await loadJavaScript(page);
    // First, in a page not yet scrolled: the key scrolls to the caret, and
    // WebKit keeps the host's scroll position for the next document
    // mounted, which is then parsed up to there.
    const near = await press(page, TOP, c.text, c.key, false);
    // Far enough past the tree for the parse from near the caret
    // (markdownKeys.ts, NEAR), which leaves the editor's own tree short.
    expect(near.before).toBeLessThan(near.at - 50_000);
    expect(near.after).toBeLessThan(near.at);
    expect(near.text).toBe(c.after);
    // What the whole parse gives.
    const whole = await press(page, TOP, c.text, c.key, true);
    expect(whole.text).toBe(c.after);
    expect(near.head).toBe(whole.head);
    expect(errors).toEqual([]);
  });

test("markdown keymap far past the end of the parse: with no place to parse from near the caret, Enter parses the document up to it", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // One list all the way down, about 280,000 characters: nothing in it
  // starts a block at the top level, so the nearest place to parse from is
  // the list's first line.
  const top = `Intro\n\n${Array.from(
    { length: 8_000 },
    (_, i) => `- Item ${i}, a line of plain text.\n`,
  ).join("")}`;
  // The tree is parsed first to 60,000 characters above the caret, further
  // than NEAR, so that the key's own parse on fits in its wait: a key
  // waits for the parser for MAX_KEY_WAIT_MS (100 ms) at most, and past
  // that acts as in plain text (src/editor/markdownKeys.ts, "The wait").
  // From where mount() leaves the tree, 3,033 characters in, the parse on
  // with the tree given to the view took 33 to 60 ms in Chromium, and 97
  // to 164 ms with its CPU slowed three times (2026-12-01); slowed four
  // times, this test failed, as e2e/inlineNesting.spec.ts's did in the
  // same list on a busy machine. From 60,000 characters above, the parse
  // took about 7 ms, and 68 to 76 ms slowed ten times.
  const near = await press(page, top, "- item¦", "Enter", top.length - 60_000);
  expect(near.before).toBeLessThan(near.at - 50_000);
  expect(near.after).toBeGreaterThanOrEqual(near.at);
  expect(near.text).toBe("- item\n- ");
  const whole = await press(page, top, "- item¦", "Enter", true);
  expect(whole.text).toBe("- item\n- ");
  expect(near.head).toBe(whole.head);
  expect(errors).toEqual([]);
});

// Generated documents (src/editor/markdownKeysCheck.ts): lines that open,
// close or look like quotes, lists, fences and HTML blocks, in any order,
// with Enter and Backspace compared at places all through each.
for (const seed of [1, 2, 3])
  test(`markdown keymap: the parse from near the caret gives the whole parse's edits in generated documents, seed ${seed}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await loadJavaScript(page);
    const result = await page.evaluate(
      (seed) => window.harness.markdownKeysCheck(seed, 6, 30),
      seed,
    );
    expect(result.differences.map((d) => d.described)).toEqual([]);
    // The check has something to check: carets past the end of the tree
    // (134 to 184 of each seed's, or more on a machine too busy to parse a
    // new state's first 3,000 characters in time), and keys that edit.
    expect(result.keys).toBe(360);
    expect(result.unparsed).toBeGreaterThan(60);
    expect(result.edits).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });
