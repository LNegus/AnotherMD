import { expect, test } from "@playwright/test";

import { exported, harness, mountLive, show, THEMES } from "./exporting.ts";
import {
  codeBlocks,
  contrasts,
  lookOf,
  measureDrawn,
  measureWords,
} from "./exportLook.ts";

// Export's renderer: the exported page looks like live preview with the
// cursor outside every block. Each test mounts a document in the harness,
// exports the same text with theme "auto", opens the page as a browser
// would, with the reader's setting emulated, and compares what the two
// draw.

// One line per block, so nothing wraps in either, with a word to find in
// each construct.
const LOOK = `# Alpha one

## Bravo two

### Charlie three

#### Delta four

##### Echo five

###### Foxtrot six

Golf paragraph, **Hotel bold**, *India italic*, ~~Juliet struck~~, \`Kilo code\`.

A [Lima link](https://example.com) and <https://mike.example.com> and www.nectar.example.com.

###### Small \`Oboe code\`, a [Pasta link](https://example.com) and [\`Quiche code\`](https://example.com)

- November bullet
  - Oscar nested
- [ ] Papa task
- [x] Quebec done

1. Romeo number
2. Sierra number

> Tango quote
>
> > Uniform nested

\`\`\`js
const victor = 1;
\`\`\`

    whiskey indented

| Xray | Yankee | Zebra |
| :-: | -: | - |
| Zulu | **Able** | *Cello* |

---

Baker last
`;

const WORDS = [
  "Alpha",
  "Bravo",
  "Charlie",
  "Delta",
  "Echo",
  "Foxtrot",
  "Golf",
  "Hotel",
  "India",
  "Juliet",
  "Kilo",
  "Lima",
  "mike",
  "nectar",
  "Small",
  "Oboe",
  "Pasta",
  "Quiche",
  "November",
  "Oscar",
  "Papa",
  "Quebec",
  "Romeo",
  "Sierra",
  "Tango",
  "Uniform",
  "const",
  "victor",
  "whiskey",
  "Xray",
  "Yankee",
  "Zebra",
  "Zulu",
  "Able",
  "Cello",
  "Baker",
];

for (const theme of THEMES)
  test(`${theme}: each construct is drawn where live preview draws it, and as it draws it`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await harness(page);
    await mountLive(page, LOOK, theme);
    const live = await page.evaluate(measureWords, WORDS);
    const liveDrawn = await page.evaluate(measureDrawn);

    const shown = await show(page, (await exported(page, LOOK)).html);
    await shown.emulateMedia({ colorScheme: theme });
    const out = await shown.evaluate(measureWords, WORDS);
    const outDrawn = await shown.evaluate(measureDrawn);

    for (const [i, word] of live.entries()) {
      const { top, left } = word;
      // The same font, size, weight, slant, colour, decoration and
      // backgrounds.
      expect(lookOf(out[i]), word.word).toEqual(lookOf(word));
      // On the same line, at the same indent, to within a pixel.
      expect(Math.abs(out[i].top - top), `${word.word}: top ${out[i].top}, live ${top}`).toBeLessThanOrEqual(1);
      expect(Math.abs(out[i].left - left), `${word.word}: left ${out[i].left}, live ${left}`).toBeLessThanOrEqual(1);
    }
    // The chosen look: the text in its UI font at
    // 16 px, a heading 1 at 30 px; code in code's font, a code block's at
    // 0.82 em and inline code at 0.86 em; a quote muted and italic; a done
    // task's text muted and struck through, a task's not.
    const at = (word: string) => live[WORDS.indexOf(word)];
    expect(parseFloat(live[0].fontSize)).toBeCloseTo(30, 2);
    expect(at("Golf")).toMatchObject({ fontSize: "16px", fontStyle: "normal" });
    expect(at("Golf").fontFamily).toMatch(/^"?Segoe UI Variable Text"?,/);
    for (const [word, size] of [["const", 13.12], ["Kilo", 13.76]] as const) {
      expect(at(word).fontFamily, word).toMatch(/^ui-monospace,/);
      expect(parseFloat(at(word).fontSize), word).toBeCloseTo(size, 2);
    }
    expect(at("Tango").fontStyle).toBe("italic");
    expect(at("Tango").color).not.toBe(at("Golf").color);
    expect(at("Quebec").decorations).toEqual(["line-through"]);
    expect(at("Quebec").color).toBe(at("Tango").color);
    expect(at("Papa").decorations).toEqual([]);
    expect(at("Papa").color).toBe(at("Golf").color);

    // A bullet has the marker colour; a number has the highlight style's.
    expect(liveDrawn.bullet).toMatch(/^rgb/);
    expect(liveDrawn.number).toMatch(/^rgb/);
    expect(outDrawn.bullet).toBe(liveDrawn.bullet);
    expect(outDrawn.number).toBe(liveDrawn.number);
    expect(outDrawn.taskBoxes).toEqual(liveDrawn.taskBoxes);
    expect(outDrawn.taskBoxes.map((box) => box.checked)).toEqual([false, true]);
    expect(outDrawn.quoteRule).toEqual(liveDrawn.quoteRule);
    expect(outDrawn.cells).toEqual(liveDrawn.cells);
    expect(outDrawn.cells.map((cell) => cell.align)).toEqual([
      "center", "right", "left", "center", "right", "left",
    ]);
    expect(outDrawn.codeBlock.radius).toBe(liveDrawn.codeBlock.radius);
    expect(Math.abs(outDrawn.codeBlock.height - liveDrawn.codeBlock.height)).toBeLessThanOrEqual(1);
  });

// A code block per language: Rust, TypeScript, Python, JSON and shell, by
// a name, an alias or a file extension (src/editor/codeLanguages.ts), and
// three more whose
// tokens the two highlight styles treat differently: Markdown (headings,
// links, emphasis), a diff (inserted and deleted) and CSS. Then two that
// name no language, which stay plain.
const CODE: [info: string, code: string][] = [
  [
    "rust",
    `#[derive(Debug)]
pub struct Point<T> { x: T, y: f64 }

impl<T: Clone> Point<T> {
    /// A doc comment.
    pub fn new(x: T) -> Self {
        let mut total = 0u32; // a comment
        for i in 0..10 { total += i; }
        println!("{} {:?}", total, 'c');
        Self { x, y: 1.5e3 }
    }
}`,
  ],
  [
    "ts",
    `import { readFile } from "node:fs";
export interface Shape<T extends object = {}> { readonly kind: "circle" | "square"; size?: number }
@decorator
abstract class Base<T> implements Shape<T> {
  private static count = 0x1f;
  constructor(public kind: "circle", protected value: T | null = null) { super(); }
  async *items(this: Base<T>): AsyncGenerator<number> { yield* [1, 2n, 3.5]; }
}
const pattern = /ab+c/gi, text = \`total: \${1 + 2}\`;
function isBase(x: unknown): x is Base<never> { return x instanceof Base && typeof x === "object"; }
// a comment
/* a block comment */`,
  ],
  [
    "python",
    `import os
from typing import Optional

@dataclass
class Greeter(Base):
    """A docstring."""
    name: str = "world"

    def greet(self, times: int = 2, *args, **kwargs) -> Optional[str]:
        # a comment
        for i in range(times):
            print(f"Hello, {self.name}! {i:>3}")
        return None if times > 0x10 else b"bytes" or 1.5j

async def main():
    await asyncio.sleep(1)
    lambda x: x ** 2`,
  ],
  [
    "json",
    `{
  "name": "anothermd",
  "version": 1.5e3,
  "private": true,
  "nothing": null,
  "list": [1, -2, "three", false],
  "nested": { "key": "value with \\"escapes\\" and \\u00e9" }
}`,
  ],
  [
    "sh",
    `#!/usr/bin/env bash
set -euo pipefail
NAME="world"; count=3
# a comment
for i in $(seq 1 "$count"); do
  echo "Hello, \${NAME}! $i" | tr 'a-z' 'A-Z' >> out.txt
done
if [[ -f ./file && $count -gt 2 ]]; then exit 1; fi
function greet() { local who=$1; printf '%s\\n' "$who"; }`,
  ],
  [
    "md",
    `# A heading with *emphasis* and a [link](https://example.com "title")

Some **strong** text, \`code\`, ~~struck~~ and <https://example.com>.

- [ ] a task
> a quote

[ref]: https://example.com`,
  ],
  [
    "diff",
    `--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,3 @@
 unchanged
-removed line
+added line`,
  ],
  [
    "css",
    `@media (min-width: 600px) {
  .card > a:hover, #main::before { color: #ff0000; margin: 0 auto !important; }
  :root { --gap: calc(1em + 2px); background: url("a.png") rgb(0 0 0 / 50%); }
}
/* a comment */`,
  ],
  ["text", `plain *text* with "quotes" and 123`],
  ["nosuchlanguage", `fn main() { let x = "not highlighted"; }`],
];

const CODE_DOC = CODE.map(([info, code]) => `\`\`\`${info}\n${code}\n\`\`\`\n`).join("\n");

for (const theme of THEMES)
  test(`${theme}: a code block's tokens are drawn as live preview draws them`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await harness(page);
    await mountLive(page, CODE_DOC, theme);
    const live = await page.evaluate(codeBlocks);

    const shown = await show(page, (await exported(page, CODE_DOC)).html);
    await shown.emulateMedia({ colorScheme: theme });
    const out = await shown.evaluate(codeBlocks);

    expect(live).toHaveLength(CODE.length);
    expect(out).toHaveLength(CODE.length);
    for (const [i, [info, code]] of CODE.entries()) {
      // Each block is the code, whole, in both.
      const textOf = (block: typeof live[number]) =>
        block.map((line) => line.map(([text]) => text).join("")).join("\n");
      expect(textOf(live[i]), info).toBe(code);
      expect(textOf(out[i]), info).toBe(code);
      // The same runs of text, each with the same colour, weight, slant
      // and decoration.
      expect(out[i], info).toEqual(live[i]);
      // And the test compares something: a known language's block is
      // drawn in several looks, and an unknown one's in one.
      const looks = new Set(live[i].flat().map(([, look]) => look));
      if (info === "text" || info === "nosuchlanguage") expect(looks.size, info).toBe(1);
      else expect(looks.size, info).toBeGreaterThanOrEqual(3);
    }
  });

// A word of each kind a theme colours: a heading, body text, bold, inline
// code, two links, a list item, a quote, a keyword and a name in a code
// block, and a table's cell.
const THEMED = ["Alpha", "Golf", "Hotel", "Kilo", "Lima", "mike", "November", "Tango", "const", "victor", "Zulu"];

test('"auto" follows the reader\'s light or dark setting, "light" and "dark" don\'t, and print is always light', async ({
  page,
}) => {
  await harness(page);
  // What live preview draws in each theme.
  const live: Record<string, unknown> = {};
  for (const theme of THEMES) {
    await mountLive(page, LOOK, theme);
    live[theme] = (await page.evaluate(measureWords, THEMED)).map(lookOf);
  }
  expect(live.dark).not.toEqual(live.light);
  for (const option of ["auto", "light", "dark"] as const) {
    const shown = await show(page, (await exported(page, LOOK, { theme: option })).html);
    for (const media of ["screen", "print"] as const)
      for (const colorScheme of THEMES) {
        await shown.emulateMedia({ media, colorScheme });
        const expected = media === "print" ? "light" : option === "auto" ? colorScheme : option;
        const drawn = (await shown.evaluate(measureWords, THEMED)).map(lookOf);
        expect(drawn, `${option}, ${media}, the reader's setting ${colorScheme}`).toEqual(
          live[expected],
        );
        // The browser's own parts, a checkbox, a scrollbar, follow it too.
        expect(
          await shown.evaluate(() => getComputedStyle(document.body).colorScheme),
        ).toBe(expected);
      }
    await shown.close();
  }
});

// As e2e/theme.spec.ts's document, for the app's themes: links and inline
// code inside one another and inside a heading small enough for AA's
// 4.5:1 to apply, and here a list, a quote and a table too.
const READABLE = [
  "# Title",
  "",
  "Body text with a [link](https://example.com/), `inline code`, **bold** and *italic*.",
  "",
  "Nested: [`code in a link`](https://example.com/) and <https://example.com/auto>.",
  "",
  "###### Small heading with `heading code`, a [heading link](https://example.com/) and [`linked heading code`](https://example.com/)",
  "",
  "- item with `code` and a [link](https://example.com/)",
  "",
  "> quoted, with `code` and a [link](https://example.com/)",
  "",
  "| Head `code` | [link](https://example.com/) |",
  "| - | - |",
  "| cell `code` | [link](https://example.com/) |",
].join("\n");

for (const theme of THEMES)
  test(`${theme}: body text, headings, links and inline code reach WCAG AA contrast, 4.5:1, also inside one another`, async ({
    page,
  }, testInfo) => {
    await harness(page);
    const shown = await show(page, (await exported(page, READABLE, { theme })).html);
    const texts = await shown.evaluate(contrasts);
    const lowest: Record<string, number> = {};
    for (const text of texts)
      lowest[text.where] = Math.min(lowest[text.where] ?? Infinity, text.ratio);
    console.log(`[${testInfo.project.name}] export, ${theme} contrast: ${JSON.stringify(lowest)}`);
    // Every combination the document has, so none is left out unmeasured.
    expect(Object.keys(lowest).sort()).toEqual(
      [
        "h1",
        "p",
        "p a",
        "p code",
        "p a code",
        "h6",
        "h6 code",
        "h6 a",
        "h6 a code",
        "li",
        "li code",
        "li a",
        "blockquote",
        "blockquote code",
        "blockquote a",
        "th",
        "th code",
        "th a",
        "td",
        "td code",
        "td a",
      ].sort(),
    );
    for (const text of texts)
      expect(text.ratio, `${text.where}: ${JSON.stringify(text.text)}`).toBeGreaterThanOrEqual(4.5);
  });
