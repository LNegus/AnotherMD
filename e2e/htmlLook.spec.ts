import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

import { HELPERS, type Helpers } from "./htmlRun.ts";

// The look of a document's HTML (src/html/look.ts), in the harness page:
// the rules for the elements live preview had no look for, applied to the
// DOM writer's nodes, in both themes.

const SCOPE = ".look-test";
/** Live preview's text: its size and line height (src/editor/theme.ts). */
const FONT_SIZE = 16;
const LINE = 1.75;

/** HTML with each element the look has a rule for. */
const SAMPLE = [
  '<div id="plain">plain line</div>',
  '<div id="scripts">H<sub>2</sub>O x<sup>2</sup> <small>small</small></div>',
  "<kbd>Ctrl</kbd> <mark>marked <a href=\"#x\">link</a></mark>",
  "<u>u</u> <ins>ins</ins> <s>s</s> <strike>strike</strike> <del>del</del>",
  '<abbr title="Title">abbr</abbr>',
  "<hr>",
  "<dl><dt>term</dt><dd>described</dd></dl>",
  "<details><summary>closed</summary>hidden</details>",
  "<details open><summary>open</summary>shown</details>",
].join("\n");

/** Draw SAMPLE under the look's rules; ids are the test's own, set after. */
async function draw(page: Page) {
  await page.goto("/e2e/harness.html");
  await page.evaluate(
    async ({ url, scope, size, line, sample }) => {
      // Relative to the harness page, as the page resolves it.
      await import("../src/themes.css");
      const html = await ((await import(url)) as Helpers).html();
      const style = document.head.appendChild(document.createElement("style"));
      style.textContent =
        `${scope}{font:${size}px/${line} var(--anothermd-font);color:var(--anothermd-text);background:var(--anothermd-bg);width:600px}` +
        html.lookCSS(scope);
      const holder = document.body.appendChild(document.createElement("div"));
      holder.className = scope.slice(1);
      // The sample's `id`s are refused, as any document's: its two lines
      // are found by their place instead.
      holder.appendChild(
        html.writeDom(html.readBlock(sample).pieces, document, {
          image: () => null,
          link(_href, _attributes, document) {
            const span = document.createElement("span");
            span.className = "link";
            return span;
          },
        }),
      );
    },
    { url: HELPERS, scope: SCOPE, size: FONT_SIZE, line: LINE, sample: SAMPLE },
  );
}

/** Some computed values of the first element `selector` finds in the sample. */
function styles(page: Page, selector: string, properties: string[], pseudo?: string) {
  return page.evaluate(
    ({ selector, properties, pseudo, scope }) => {
      const element = document.querySelector(`${scope} ${selector}`);
      if (!element) throw new Error(`no ${selector}`);
      const style = getComputedStyle(element, pseudo);
      return Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)]));
    },
    { selector, properties, pseudo, scope: SCOPE },
  );
}

const setTheme = (page: Page, theme: string) =>
  page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);

/** A colour as CSS computes it, as its parts. */
function rgb(css: string): number[] {
  const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/).map(Number);
  if (!parts) throw new Error(`not a colour: ${css}`);
  return parts;
}

/** WCAG 2's contrast ratio of two opaque colours. */
function contrast(a: string, b: string): number {
  const luminance = (css: string) => {
    const [r, g, bl] = rgb(css).map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("every colour in the look is one of the theme's custom properties, with a value in both themes", async ({
  page,
}) => {
  await page.goto("/e2e/harness.html");
  const look = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    return html.htmlLook;
  }, HELPERS);
  const themes = readFileSync("src/themes.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const light = /:root\[data-theme="light"\]\s*\{([^}]*)\}/.exec(themes)?.[1] ?? "";
  const dark = /:root\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(themes)?.[1] ?? "";
  const used = new Set<string>();
  for (const { declarations } of look)
    for (const value of Object.values(declarations)) {
      for (const [, name] of value.matchAll(/var\((--[\w-]+)\)/g)) used.add(name);
      // No colour of its own: a name, a hex or a function would be one.
      expect(value.replace(/var\([^)]*\)|currentColor|inherit/g, "")).not.toMatch(
        /#[0-9a-f]{3,8}\b|rgb|hsl|\b(red|blue|yellow|black|white|gr[ae]y)\b/i,
      );
    }
  // Code's font too, which is the theme's as the colours are.
  expect([...used].sort()).toEqual([
    "--anothermd-code-font",
    "--anothermd-inline-code-bg",
    "--anothermd-list-marker",
    "--anothermd-mark-bg",
    "--anothermd-mark-text",
    "--md-border-strong",
  ]);
  for (const name of used) {
    expect(light, name).toContain(`${name}:`);
    expect(dark, name).toContain(`${name}:`);
  }
  // Which elements have a rule.
  expect(look.map(({ selector }) => selector)).toEqual([
    "kbd", "mark", "sub", "sup", "u, ins", "s, strike, del", "small", "abbr[title]", "hr",
    "dl", "dt", "dd", "details", "summary", "details[open] > summary", "summary::marker",
  ]);
});

test("lookCSS() puts every rule under the scope it is given, and its line is live preview's and the export's", async ({
  page,
}) => {
  await page.goto("/e2e/harness.html");
  const out = await page.evaluate(async (url) => {
    const html = await ((await import(url)) as Helpers).html();
    const [{ LOOK_LINE }, { previewLook }, { exportStyles }] = await Promise.all([
      import("../src/html/look.ts"),
      import("../src/editor/index.ts"),
      import("../src/export/render.ts"),
    ]);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(html.lookCSS(".scope"));
    const exported = new CSSStyleSheet();
    exported.replaceSync(exportStyles("light", { size: "a4", margins: "normal" }));
    const rule = (sheet: CSSStyleSheet, selector: string) =>
      [...sheet.cssRules].find(
        (rule): rule is CSSStyleRule =>
          rule instanceof CSSStyleRule && rule.selectorText === selector,
      )?.style;
    const hr = (style?: CSSStyleDeclaration) =>
      ["height", "border-top-width", "color", "background-image", "background-size"].map(
        (name) => style?.getPropertyValue(name),
      );
    return {
      rules: sheet.cssRules.length,
      look: html.htmlLook.length,
      selectors: [...sheet.cssRules].flatMap((rule) =>
        (rule as CSSStyleRule).selectorText.split(",").map((one) => one.trim()),
      ),
      line: [LOOK_LINE, Number(previewLook.text["line-height"])],
      hr: [hr(rule(sheet, ".scope hr")), hr(rule(exported, ".md-export hr"))],
    };
  }, HELPERS);
  expect(out.rules).toBe(out.look);
  expect(out.selectors.filter((selector) => !selector.startsWith(".scope "))).toEqual([]);
  expect(out.selectors).toContain(".scope ins");
  expect(out.selectors).toContain(".scope details[open] > summary");
  expect(out.line[0]).toBe(out.line[1]);
  // An <hr> is drawn as the export draws Markdown's `---`.
  expect(out.hr[0]).toEqual(out.hr[1]);
  expect(out.hr[0][0]).toBe(`${LINE}em`);
});

for (const theme of ["light", "dark"])
  test(`${theme}: each element has its look, a mark and a key read against their own backgrounds, and no line is made taller`, async ({
    page,
  }) => {
    await draw(page);
    await setTheme(page, theme);

    // A key: a box in the theme's colours.
    const kbd = await styles(page, "kbd", [
      "border-top-width", "border-bottom-width", "border-top-style", "border-top-color",
      "border-radius", "background-color", "font-size", "padding-left",
    ]);
    const strong = await page.evaluate(
      () => getComputedStyle(document.documentElement).getPropertyValue("--md-border-strong"),
    );
    expect(kbd).toMatchObject({
      "border-top-width": "1px",
      "border-bottom-width": "2px",
      "border-top-style": "solid",
      "border-radius": "3px",
    });
    expect(parseFloat(kbd["font-size"])).toBeCloseTo(0.85 * FONT_SIZE, 1);
    // The outline of what floats over the window, in the app's own colour.
    expect(rgb(kbd["border-top-color"]).slice(0, 3)).toEqual(
      theme === "light" ? [209, 209, 212] : [74, 74, 74],
    );
    expect(strong.trim()).toBe(theme === "light" ? "#d1d1d4" : "#4a4a4a");
    expect(rgb(kbd["background-color"])[3]).toBeGreaterThan(0);

    // A highlight: its own background and text, which read against each other.
    const mark = await styles(page, "mark", ["background-color", "color"]);
    expect(mark).toEqual(
      theme === "light"
        ? { "background-color": "rgb(255, 242, 168)", color: "rgb(0, 0, 0)" }
        : { "background-color": "rgb(229, 192, 123)", color: "rgb(30, 30, 30)" },
    );
    expect(contrast(mark["background-color"], mark.color)).toBeGreaterThan(7);

    // Small text above and below the line, which stays one line high.
    for (const [name, side, offset] of [["sub", "bottom", -0.25], ["sup", "top", -0.5]] as const) {
      const script = await styles(page, name, ["font-size", "line-height", "position", "vertical-align", side]);
      expect(script).toMatchObject({ position: "relative", "vertical-align": "baseline", "line-height": "0px" });
      expect(parseFloat(script["font-size"]), name).toBeCloseTo(0.75 * FONT_SIZE, 1);
      expect(parseFloat(script[side]), name).toBeCloseTo(offset * 0.75 * FONT_SIZE, 1);
    }
    const heights = await page.evaluate((scope) => {
      const [plain, scripts] = document.querySelectorAll(`${scope} > div`);
      return [plain.getBoundingClientRect().height, scripts.getBoundingClientRect().height];
    }, SCOPE);
    expect(heights[1]).toBeCloseTo(heights[0], 1);
    expect(heights[0]).toBeCloseTo(LINE * FONT_SIZE, 0);
    expect(parseFloat((await styles(page, "small", ["font-size"]))["font-size"])).toBeCloseTo(
      0.85 * FONT_SIZE,
      1,
    );

    for (const name of ["u", "ins"])
      expect(await styles(page, name, ["text-decoration-line"]), name).toEqual({
        "text-decoration-line": "underline",
      });
    for (const name of ["s", "strike", "del"])
      expect(await styles(page, name, ["text-decoration-line"]), name).toEqual({
        "text-decoration-line": "line-through",
      });
    expect(await styles(page, "abbr", ["text-decoration-line", "text-decoration-style", "cursor"])).toEqual({
      "text-decoration-line": "underline",
      "text-decoration-style": "dotted",
      cursor: "help",
    });

    // A rule: one line high, with no border of its own.
    const { height, ...hr } = await styles(page, "hr", [
      "height", "border-top-width", "margin-top", "margin-bottom",
    ]);
    expect(parseFloat(height)).toBeCloseTo(LINE * FONT_SIZE, 1);
    expect(hr).toEqual({ "border-top-width": "0px", "margin-top": "0px", "margin-bottom": "0px" });

    expect(await styles(page, "dl", ["margin-top", "margin-bottom"])).toEqual({
      "margin-top": "0px",
      "margin-bottom": "0px",
    });
    expect(await styles(page, "dt", ["font-weight"])).toEqual({ "font-weight": "700" });
    const indent = await page.evaluate((scope) => {
      const dd = document.querySelector(`${scope} dd`);
      const dl = document.querySelector(`${scope} dl`);
      if (!dd || !dl) throw new Error("no dl");
      const probe = dl.appendChild(document.createElement("span"));
      probe.style.cssText = "display:inline-block;width:4ch";
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return [dd.getBoundingClientRect().left - dl.getBoundingClientRect().left, width];
    }, SCOPE);
    expect(indent[0]).toBeCloseTo(indent[1], 1);
    expect(indent[0]).toBeGreaterThan(20);

    // A disclosure: its summary has a marker, in the colour of a list's.
    expect(await styles(page, "details", ["display"])).toEqual({ display: "block" });
    expect(await styles(page, "details:not([open]) > summary", ["display", "cursor", "list-style-type", "list-style-position"])).toEqual({
      display: "list-item",
      cursor: "default",
      "list-style-type": "disclosure-closed",
      "list-style-position": "inside",
    });
    expect(await styles(page, "details[open] > summary", ["list-style-type"])).toEqual({
      "list-style-type": "disclosure-open",
    });
    const marker = await styles(page, "summary", ["color"], "::marker");
    expect(rgb(marker.color).slice(0, 3)).toEqual(theme === "light" ? [107, 107, 107] : [160, 160, 160]);
  });

test("no style of a document's reaches its elements: what the look gives them is all they have", async ({
  page,
}) => {
  await draw(page);
  const found = await page.evaluate((scope) => {
    const holder = document.querySelector(scope);
    return [...(holder?.querySelectorAll("*") ?? [])]
      .filter((element) => element.hasAttribute("style") || element.hasAttribute("id") || (element.hasAttribute("class") && element.className !== "link"))
      .map((element) => element.outerHTML);
  }, SCOPE);
  expect(found).toEqual([]);
});
