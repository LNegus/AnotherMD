import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

import { textContrasts } from "./contrast.ts";
import { LINE, lineStart, mount, openHarness, select } from "./livePreviewHtml.ts";

// The editor's look: the one chosen on 2026-11-26, its values in
// src/themes.css and in live preview's theme objects, and the changes of
// 2026-12-07 where they differ. In the harness, in
// both themes: the fonts and sizes each construct is drawn in, and the
// contrast of every piece of text the editor draws, its syntax colours
// included, with WCAG AA's 4.5:1 as the least. The export's look follows live
// preview's (e2e/exportLook.spec.ts), the theme's colours by value are
// e2e/theme.spec.ts's, and find's highlights are e2e/find.spec.ts's.

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];

/** The chosen colours, as the browsers compute them. */
const COLOURS = {
  light: {
    background: "rgb(255, 255, 255)",
    text: "rgb(43, 43, 43)",
    muted: "rgb(105, 105, 105)",
    accent: "rgb(15, 108, 189)",
    code: "rgba(0, 0, 0, 0.04)",
    // #f8f8f9 over white: 2.75% of #000024, which a browser keeps in 8
    // bits, so it may say 0.027.
    caretLine: /^rgba\(0, 0, 36, 0\.027\d*\)$/,
    taskBorder: "rgb(140, 140, 144)",
    rule: "rgb(227, 227, 230)",
  },
  dark: {
    background: "rgb(30, 30, 30)",
    text: "rgb(227, 227, 227)",
    muted: "rgb(166, 166, 166)",
    accent: "rgb(98, 171, 245)",
    code: "rgba(255, 255, 255, 0.055)",
    caretLine: /^rgba\(255, 255, 255, 0\.03\d*\)$/,
    taskBorder: "rgb(111, 111, 111)",
    rule: "rgb(58, 58, 58)",
  },
} as const;

/** One of each construct whose look was chosen. */
const LOOK = [
  "# Heading one",
  "",
  "Body text with a [link](https://example.com/) and `inline code`.",
  "",
  "> A quoted line",
  "",
  "- [ ] A task",
  "- [x] A done task",
  "",
  "| Head | Other |",
  "| - | - |",
  "| cell | more |",
  "",
  "```js",
  "const a = 1;",
  "let b = 2;",
  "```",
  "",
  "end",
].join("\n");

async function mountIn(page: Page, theme: Theme, markdown: string) {
  await page.evaluate((theme) => window.harness.setTheme(theme), theme);
  await mount(page, markdown);
}

/** Computed values of `properties` of the first element `selector` finds. */
function styleOf(page: Page, selector: string, properties: string[], pseudo?: string) {
  return page
    .locator(selector)
    .first()
    .evaluate(
      (element, { properties, pseudo }) => {
        const style = getComputedStyle(element, pseudo);
        return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]));
      },
      { properties, pseudo },
    );
}

const px = (value: string) => parseFloat(value);

for (const theme of THEMES)
  test(`${theme}: the text, headings, code, quotes, tables, links and tasks are in the chosen fonts, sizes and colours`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await mountIn(page, theme, LOOK);
    const colours = COLOURS[theme];

    // The editor: its background and text, the chosen UI font (Segoe UI
    // Variable, then Segoe UI, then the system's) at 16 px on lines 1.75
    // high.
    expect(await styleOf(page, ".cm-editor", ["background-color", "color", "font-size"])).toEqual({
      "background-color": colours.background,
      color: colours.text,
      "font-size": "16px",
    });
    const body = await styleOf(page, `${LINE}:nth-child(3)`, ["font-family", "line-height"]);
    expect(body["font-family"]).toMatch(
      /^"?Segoe UI Variable Text"?, "?Segoe UI"?, system-ui, -apple-system, Roboto, sans-serif$/,
    );
    expect(body["line-height"]).toBe("28px");

    // A heading 1: 30 px, bold, its lines 1.25 high, in the
    // text's colour.
    const h1 = await styleOf(page, ".cm-lp-h1", ["font-size", "line-height", "font-family"]);
    expect(px(h1["font-size"])).toBeCloseTo(30, 2);
    expect(px(h1["line-height"])).toBeCloseTo(37.5, 1);
    expect(h1["font-family"]).toBe(body["font-family"]);
    const h1Text = page.locator(".cm-lp-h1 span", { hasText: "Heading one" }).last();
    expect(await h1Text.evaluate((el) => [getComputedStyle(el).fontWeight, getComputedStyle(el).color, getComputedStyle(el).textDecorationLine])).toEqual(["700", colours.text, "none"]);

    // A link: the accent, underlined thinly, 2 px below.
    expect(
      await styleOf(page, ".cm-lp-link", [
        "color", "text-decoration-line", "text-decoration-thickness", "text-underline-offset",
      ]),
    ).toEqual({
      color: colours.accent,
      "text-decoration-line": "underline",
      "text-decoration-thickness": "1px",
      "text-underline-offset": "2px",
    });

    // Inline code: code's font at 0.86 em, on code's background, 4 px round.
    const inline = await styleOf(page, ".cm-lp-code", [
      "font-family", "font-size", "background-color", "border-top-left-radius",
    ]);
    expect(inline["font-family"]).toMatch(/^ui-monospace, "?Cascadia Code"?, Consolas, monospace$/);
    expect(px(inline["font-size"])).toBeCloseTo(13.76, 2);
    expect(inline).toMatchObject({ "background-color": colours.code, "border-top-left-radius": "4px" });

    // A code block: code's font at 0.82 em on lines 1.55 high, on code's
    // background, its ends 6 px round, and its fences half a line.
    const code = await styleOf(page, ".cm-lp-codeblock:not(.cm-lp-fence)", [
      "font-family", "font-size", "line-height", "background-color",
    ]);
    expect(code["font-family"]).toBe(inline["font-family"]);
    expect(px(code["font-size"])).toBeCloseTo(13.12, 2);
    expect(px(code["line-height"])).toBeCloseTo(20.34, 1);
    expect(code["background-color"]).toBe(colours.code);
    expect((await styleOf(page, ".cm-lp-codeblock-first", ["border-top-left-radius"]))["border-top-left-radius"]).toBe("6px");
    const fence = await page.locator(".cm-lp-fence").first().evaluate((el) => el.getBoundingClientRect().height);
    expect(fence).toBeCloseTo(px(code["line-height"]) / 2, 0);

    // A quote: a 3 px rule at the text's edge, its text 16 px after it,
    // muted and italic.
    const quote = page.locator(LINE, { hasText: "A quoted line" });
    expect(
      await quote.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          color: style.color,
          style: style.fontStyle,
          rule: style.backgroundSize,
          at: style.backgroundPositionX,
          text: style.paddingLeft,
        };
      }),
    ).toEqual({ color: colours.muted, style: "italic", rule: "3px 100%", at: "10px", text: "29px" });

    // A table: its text at 0.92 em, rules across only, under each row, and
    // a semibold header on code's background.
    const cell = await styleOf(page, ".cm-lp-table td", [
      "font-size", "border-top-width", "border-bottom-width", "border-left-width", "border-bottom-color",
    ]);
    expect(px(cell["font-size"])).toBeCloseTo(14.72, 2);
    expect(cell).toMatchObject({
      "border-top-width": "0px",
      "border-bottom-width": "1px",
      "border-left-width": "0px",
      "border-bottom-color": colours.rule,
    });
    expect(await styleOf(page, ".cm-lp-table th", ["font-weight", "background-color"])).toEqual({
      "font-weight": "600",
      "background-color": colours.code,
    });

    // Tasks: a box 16 px with 4 px corners, in the controls'
    // grey; a done one filled with the accent, with a tick, and its text
    // muted and struck through.
    const boxes = await page.locator("input.cm-lp-task").evaluateAll((boxes) =>
      boxes.map((box) => {
        const style = getComputedStyle(box);
        const tick = getComputedStyle(box, "::after");
        return {
          checked: (box as HTMLInputElement).checked,
          width: style.width,
          height: style.height,
          radius: style.borderTopLeftRadius,
          border: style.borderTopColor,
          background: style.backgroundColor,
          tick: tick.content !== "none" && tick.content !== "normal",
        };
      }),
    );
    for (const { width, height } of boxes) {
      expect(px(width)).toBe(16);
      expect(px(height)).toBe(16);
    }
    expect(
      boxes.map(({ checked, radius, border, background, tick }) => ({
        checked, radius, border, background, tick,
      })),
    ).toEqual([
      {
        checked: false,
        radius: "4px",
        border: colours.taskBorder,
        background: "rgba(0, 0, 0, 0)",
        tick: false,
      },
      { checked: true, radius: "4px", border: colours.accent, background: colours.accent, tick: true },
    ]);
    /** The look of the element holding `text`, in its line. */
    const task = (text: string) =>
      page.locator(LINE, { hasText: text }).evaluate((line, text) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          if (node.textContent?.includes(text) && node.parentElement) {
            const style = getComputedStyle(node.parentElement);
            return { color: style.color, line: style.textDecorationLine };
          }
        return null;
      }, text);
    expect(await task("A done task")).toEqual({ color: colours.muted, line: "line-through" });
    expect(await task("A task")).toEqual({ color: colours.text, line: "none" });

    // The caret's line: a wash over the editor's background, with 4 px
    // corners, reaching 10 px past the text on each side.
    expect(
      await styleOf(page, ".cm-activeLine", [
        "background-color", "border-top-left-radius", "padding-left", "padding-right",
      ]),
    ).toEqual({
      "background-color": expect.stringMatching(colours.caretLine),
      "border-top-left-radius": "4px",
      "padding-left": "10px",
      "padding-right": "10px",
    });
    expect(errors).toEqual([]);
  });

for (const theme of THEMES)
  test(`${theme}: the caret's line and code's background let the selection, drawn below the text, show through`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await mountIn(page, theme, LOOK);
    // A selection across the code block and the line after it, the caret
    // in the block, then on a line of text.
    const from = LOOK.indexOf("const");
    for (const head of [LOOK.indexOf("b = 2"), LOOK.indexOf("end")]) {
      await select(page, from, head);
      const seen = await page.evaluate(async () => {
        const { view } = await window.harness.codeMirror();
        const root = view.dom.getRootNode() as ShadowRoot;
        const alpha = (css: string) => Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(css)?.[1] ?? 1);
        const caretLine = root.querySelector(".cm-activeLine");
        const code = root.querySelector(".cm-lp-codeblock:not(.cm-activeLine)");
        return {
          selected: root.querySelectorAll(".cm-selectionBackground").length,
          caretLine: caretLine ? alpha(getComputedStyle(caretLine).backgroundColor) : null,
          code: code ? alpha(getComputedStyle(code).backgroundColor) : null,
        };
      });
      expect(seen.selected).toBeGreaterThan(0);
      expect(seen.caretLine).toBeLessThan(0.1);
      expect(seen.code).toBeLessThan(0.1);
    }
    expect(errors).toEqual([]);
  });

/**
 * Every construct with a colour of its own, off and on the line being
 * edited, and code blocks in several languages, whose tokens take most of
 * the highlight styles' colours.
 */
const CONTRAST = [
  "# Heading with `code` and a [link](https://example.com/)",
  "",
  'Body with **bold**, *italic*, ~~struck~~, `code`, a [link](https://example.com/ "Title"), an escaped \\*, &amp; and <https://auto.example.com>.',
  "",
  "###### Small heading with `code` and a [link](https://example.com/)",
  "",
  "- a bullet",
  "",
  "1. a number",
  "",
  "- [ ] a task",
  "- [x] a done task with `code` and a [link](https://example.com/)",
  "",
  "> A quote with `code`, **bold** and a [link](https://example.com/)",
  "",
  "<!-- a comment -->",
  "",
  '[ref]: https://example.com/ref "Ref title"',
  "",
  "| Head | Other |",
  "| :- | -: |",
  "| cell `code` | **bold** |",
  "",
  "---",
  "",
  "```ts",
  'import { readFile } from "node:fs";',
  "// a comment",
  "const pattern = /ab+c/gi, n = 0x1f, text = `total: ${1 + 2}`;",
  "export abstract class Base<T> implements Shape<T> { private static count = 0; }",
  "```",
  "",
  "```rust",
  "#[derive(Debug)]",
  "fn main() { let x: u32 = 1; println!(\"{}\", 'c'); }",
  "```",
  "",
  "```python",
  "@dataclass",
  'class Greeter: name: str = "world"  # a comment',
  "```",
  "",
  "```css",
  ".a:hover { color: #fff; margin: 0 1px !important; }",
  "```",
  "",
  "```diff",
  "- removed",
  "+ added",
  "```",
  "",
  "```md",
  "# Markdown in code, with **bold**, `code` and a [link](x)",
  "```",
  "",
  "end",
].join("\n");

for (const theme of THEMES)
  test(`${theme}: every piece of text the editor draws reaches 4.5:1, its tokens and markdown's marks on the line being edited too`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 3000 });
    const errors = await openHarness(page);
    await mountIn(page, theme, CONTRAST);
    let lowest = Infinity;
    const check = async (when: string) => {
      const texts = await textContrasts(page.locator(LINE));
      expect(texts.length, when).toBeGreaterThan(0);
      for (const t of texts) {
        lowest = Math.min(lowest, t.ratio);
        expect(t.ratio, `${when}: ${JSON.stringify(t.text)} in ${t.block}`).toBeGreaterThanOrEqual(4.5);
      }
    };
    // The caret on the last line: the rest drawn.
    await check("drawn");
    // The caret on each line of markdown in turn, which shows its syntax.
    const lines = CONTRAST.split("\n");
    const fence = lines.findIndex((line) => line.startsWith("```"));
    for (let n = 0; n < fence; n++) {
      if (!lines[n]) continue;
      await select(page, lineStart(CONTRAST, n) + 1);
      await check(`the caret on line ${n}, ${JSON.stringify(lines[n])}`);
    }
    console.log(`[${testInfo.project.name}] ${theme} editor contrast: lowest ${lowest.toFixed(2)}`);
    expect(errors).toEqual([]);
  });

/** The `--md-syntax-` properties `theme`'s block of src/themes.css gives. */
function syntaxProperties(theme: Theme): string[] {
  const css = readFileSync("src/themes.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const block = new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  return [...block.matchAll(/(--md-syntax-[\w-]+)\s*:/g)].map(([, name]) => name);
}

for (const theme of THEMES)
  test(`${theme}: every syntax colour of the theme reaches 4.5:1 on code's background`, async ({
    page,
  }) => {
    const names = syntaxProperties(theme);
    expect(names.length).toBeGreaterThan(20);
    await openHarness(page);
    await page.evaluate(
      ({ theme, names }) => {
        document.documentElement.dataset.theme = theme;
        const page = document.body.appendChild(document.createElement("div"));
        page.className = "syntax-probe";
        page.style.background = "var(--anothermd-bg)";
        const code = page.appendChild(document.createElement("div"));
        code.style.background = "var(--anothermd-code-block-bg)";
        code.style.fontFamily = "var(--anothermd-code-font)";
        for (const name of names) {
          const token = code.appendChild(document.createElement("div"));
          token.style.color = `var(${name})`;
          token.textContent = name;
        }
      },
      { theme, names },
    );
    const texts = await textContrasts(page.locator(".syntax-probe"));
    expect(texts.map((t) => t.text)).toEqual(names);
    for (const t of texts) expect(t.ratio, t.text).toBeGreaterThanOrEqual(4.5);
  });

// A line of code is shorter than a line of text, and CodeMirror estimates
// the lines it hasn't drawn from one line's height, the first short line
// of plain text in view. A line of code is never that line (livePreview/
// code.ts, codeLines()): if it could be, the estimate would change as the
// view moved between code and text, and each change re-estimates the
// whole document, which held a key in the 5 MB file for 55 ms in WebKit.
for (const [what, doc] of [
  ["short lines of code before a short line of text", "```\na\nb\n```\n\nshort text\n\nend"],
  ["nothing but short lines of code", "```\na\nb\nc\n```"],
] as const)
  test(`CodeMirror's estimate of a line is a line of text's height, never a line of code's, with ${what} in view`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await mount(page, doc, 0);
    const heights = await page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      const root = view.dom.getRootNode() as ShadowRoot;
      const code = root.querySelector(".cm-lp-codeblock:not(.cm-lp-fence)");
      return {
        estimate: view.defaultLineHeight,
        code: code?.getBoundingClientRect().height ?? NaN,
      };
    });
    // A line of text is 1.75 times 16 px; a line of code 1.55 times 0.82 of it.
    expect(heights.code).toBeCloseTo(20.34, 1);
    expect(heights.estimate).toBeCloseTo(28, 0);
    expect(errors).toEqual([]);
  });
