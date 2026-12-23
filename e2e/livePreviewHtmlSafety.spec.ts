import { expect, type Page, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ATTACKS,
  BAD_ADDRESSES,
  BAD_SCHEMES,
  JAVASCRIPT_SPELLINGS,
} from "./html/attacks.ts";
import { harness, SETTLE, type Watch } from "./htmlRun.ts";
import { forbidden, getMarkdown } from "./livePreviewHtml.ts";

// A hostile document in live preview (src/editor/livePreview/html.ts): the
// corpus of attacks (e2e/html/attacks.ts), each as an HTML block, as inline
// HTML, and in a quote, a list item, a heading and a table's cell, mounted
// in the editor and drawn. No script runs, nothing is requested but the
// document's own images, by the image rules, and nothing outside the
// allowlist is in the editor's content, whether the caret is outside every
// block, inside one, or the whole document is selected. And nothing in
// src/editor/ names a way to hand a browser HTML text to parse.

let watch: Watch;

test.beforeEach(async ({ page }) => {
  watch = await harness(page);
});

/** `value` as it goes between an attribute's double quotes. */
const quoted = (value: string) => value.replaceAll('"', "&quot;");

/**
 * Every address that must not load or be followed, in a link and an
 * image, as e2e/htmlAttacks.spec.ts has them: not, as an image, the ones
 * that are https: to a URL parser, which the Markdown images' rule loads.
 */
const ADDRESSES = [
  ...JAVASCRIPT_SPELLINGS.map((spelling) => `${spelling}alert(1)`),
  ...BAD_SCHEMES,
  ...BAD_ADDRESSES,
].flatMap((address) => [
  `<a href="${quoted(address)}">x</a>`,
  ...(/^https:/i.test(address) ? [] : [`<img src="${quoted(address)}" alt="x">`]),
]);

const EVERY = [...ATTACKS, ...ADDRESSES];

/** `attack` on one line, for where Markdown allows only one. */
const oneLine = (attack: string) => attack.replaceAll(/\s*\n\s*/g, " ");

/** Each attack in every place live preview draws HTML. */
const placed = (attack: string): string[] => [
  attack,
  `x ${attack} y`,
  `> ${oneLine(attack)}`,
  `- ${oneLine(attack)}`,
  `# ${oneLine(attack)}`,
  `| ${oneLine(attack).replaceAll("|", "\\|")} |\n| --- |\n| ${oneLine(attack).replaceAll("|", "\\|")} |`,
];

/** The folder the documents are mounted in, for their relative images. */
const FOLDER = "e2e/attacked";

/** Mount `markdown` there, with the caret at its end, and wait. */
async function mountAttacked(page: Page, markdown: string) {
  await page.evaluate(
    async ({ markdown, path }) => {
      window.harness.mountAt(markdown, path);
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      await window.harness.parseAll();
    },
    { markdown, path: `${FOLDER}/doc.md` },
  );
}

/**
 * Scroll the mounted document through the window, a screen at a time, so
 * that every line of it is drawn once, and collect what is drawn that
 * mustn't be (forbidden()).
 */
async function scrolledThrough(page: Page): Promise<string[]> {
  const found: string[] = [];
  for (let last = -1; ; ) {
    found.push(...(await forbidden(page)));
    const at = await page.evaluate(async () => {
      window.scrollBy(0, Math.max(200, window.innerHeight - 100));
      // A frame for CodeMirror to draw the lines now in view.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      return window.scrollY;
    });
    if (at === last) return found;
    last = at;
  }
}

test("the hostile corpus, drawn by live preview: no script runs, nothing loads but the document's own images, and nothing outside the allowlist is in the editor", async ({
  page,
}) => {
  test.setTimeout(600_000);
  expect(ATTACKS.length).toBeGreaterThan(350);
  const own = new URL(page.url()).origin;
  const failures: string[] = [];
  let drawnBlocks = 0;
  for (let from = 0; from < EVERY.length; from += 40) {
    const attacks = EVERY.slice(from, from + 40);
    const doc = `${attacks.flatMap(placed).join("\n\n")}\n\nend`;
    const label = `attacks ${from} to ${from + attacks.length - 1}`;

    // Every block and line drawn: the caret is on the last line.
    await mountAttacked(page, doc);
    for (const found of await scrolledThrough(page)) failures.push(`${label}, drawn: ${found}`);
    drawnBlocks += await page.locator(".cm-content .cm-lp-html").count();
    expect(await getMarkdown(page), label).toBe(doc);

    // The whole document selected: every line is being edited, and the
    // inline elements are drawn around their source.
    await page.evaluate(async () => {
      window.scrollTo(0, 0);
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    });
    for (const found of await scrolledThrough(page)) failures.push(`${label}, selected: ${found}`);
    expect(await page.locator(".cm-content .cm-lp-html").count(), label).toBe(0);
    expect(await getMarkdown(page), label).toBe(doc);
  }
  expect(failures.slice(0, 20)).toEqual([]);
  // The corpus does draw: its attacks are in allowed elements too.
  expect(drawnBlocks).toBeGreaterThan(20);

  await page.waitForTimeout(SETTLE);
  expect(watch.ran).toEqual([]);
  // Nothing was asked of any other host. What was asked of this one is
  // the documents' local images: the harness's image hook has the dev
  // server stand in for Rust, which in the app judges each path by the
  // image rules (a path with `../` or from the root is asked for here
  // too, and isn't there). A source with one letter before its `:` is a
  // path on a Windows drive to those rules (src/images.ts), so the hook
  // gives the browser `x:y` as an address, which names nothing it loads.
  const requests = watch.requests.filter((url) => !/^[a-z]:(?!\/\/)/i.test(url));
  expect(requests.filter((url) => new URL(url).origin !== own)).toEqual([]);
  expect(requests.length).toBeGreaterThan(0);
});

test("a hostile block, clicked and typed in: its source shows, nothing runs, and the document is what was typed", async ({
  page,
}) => {
  const doc = [
    "intro",
    "",
    '<div onclick="alert(1)">',
    '  <a href="javascript:alert(2)" onclick="alert(3)">click me</a>',
    '  <img src="x" onerror="alert(4)" onload="alert(5)" alt="an image">',
    '  <details ontoggle="alert(6)" open><summary onclick="alert(7)">summary text</summary>body</details>',
    "</div>",
    "",
    "end",
  ].join("\n");
  await mountAttacked(page, doc);
  await page.evaluate(() => window.harness.rendered());
  const click = async (text: string) => {
    const at = await page.evaluate((text) => {
      const content = document
        .querySelector("#host")
        ?.firstElementChild?.shadowRoot?.querySelector(".cm-content");
      if (!content) throw new Error("no editor");
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const from = node.textContent?.indexOf(text) ?? -1;
        if (from < 0) continue;
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, from + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      throw new Error(`not shown: ${text}`);
    }, text);
    await page.mouse.click(at.x, at.y);
    await page.evaluate(() => window.harness.rendered());
  };
  const toEnd = () =>
    page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      await window.harness.rendered();
    });
  for (const text of ["click me", "an image", "summary text", "body"]) {
    await click(text);
    expect(await page.locator(".cm-content .cm-lp-html").count(), text).toBe(0);
    await toEnd();
    expect(await page.locator(".cm-content .cm-lp-html").count(), text).toBe(1);
    expect(await forbidden(page), text).toEqual([]);
  }
  // With Ctrl too: what isn't a link opens nothing, and nothing runs.
  for (const text of ["click me", "summary text"]) {
    await toEnd();
    await page.keyboard.down("Control");
    await click(text);
    await page.keyboard.up("Control");
  }
  await toEnd();
  await click("click me");
  await page.keyboard.type("XY");
  await toEnd();
  const typed = await getMarkdown(page);
  expect(typed.replace("XY", "")).toBe(doc);
  expect(typed).toContain("XY");
  await page.waitForTimeout(SETTLE);
  expect(watch.ran).toEqual([]);
  expect(await forbidden(page)).toEqual([]);
});

/** Every `.ts` file under `folder`, by its path. */
function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** A file's code, without its comments, which say what it doesn't do. */
const code = (file: string) =>
  readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

test("nothing in src/editor/ names a way to give a browser HTML text to parse, and only literal names make an element", () => {
  const files = sources("src/editor");
  expect(files).toContain(join("src/editor/livePreview", "html.ts"));
  const FORBIDDEN =
    /innerHTML|outerHTML|insertAdjacentHTML|document\.write|srcdoc|createContextualFragment|DOMParser|parseFromString|setHTML|eval\(|new Function|createHTMLDocument|\bsetAttributeNS\b|\bcreateElementNS\b/;
  for (const file of files) expect(FORBIDDEN.exec(code(file))?.[0], file).toBeUndefined();
  // An element is made with a name written in the code, never one from a
  // document: those are the DOM writer's (src/html/dom.ts), whose
  // createElement() takes a document and a reading's element. The one
  // call with two names is a table's header or body cell (tables.ts).
  for (const file of files) {
    const calls = code(file).match(/document\s*\.createElement\(\s*[^)]*\)/g) ?? [];
    for (const call of calls)
      expect(call, file).toMatch(
        /^document\s*\.createElement\(\s*("[a-z]+"|header \? "th" : "td")\s*\)$/,
      );
  }
  // And a mark's element has the name of one the DOM writer made.
  const html = code("src/editor/livePreview/html.ts");
  expect(html.match(/tagName:[^,]*/g)).toEqual(['tagName: inLine ? model.localName : "span"']);
  for (const file of files.filter((name) => !name.endsWith("html.ts")))
    expect(code(file), file).not.toMatch(/tagName:/);
});
