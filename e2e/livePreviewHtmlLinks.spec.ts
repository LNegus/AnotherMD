import { expect, type Locator, type Page, test } from "@playwright/test";

import type * as CodeMirror from "../src/editor/codemirror.ts";
import { label, start, status } from "./appTabs.ts";
import { EDITOR_CONTENT } from "./engine.ts";
import { rust } from "./rust.ts";

// HTML links in live preview (src/editor/livePreview/html.ts), opened as a
// Markdown link is (e2e/links.spec.ts): Ctrl+click (Cmd+click on macOS)
// hands the link's address to the app, a plain click places the caret, and
// nothing ever navigates the page. In the real App, on the model of the
// Rust commands (e2e/rust.ts), which records each link the page asks Rust
// to open (`linksOpened`). An `<a href>` is a link in a line, in a drawn
// table's cell and in a drawn HTML block, and in none of them an `<a>`.

/** The editor's engine module, as the App's page imports it. */
const CODEMIRROR = "/src/editor/codemirror.ts";

const DOC = "/fake/html-links.md";
const TEXT = [
  "Intro line",
  "",
  'A line with <a href="https://example.com/line?a=1&amp;b=2">an inline link</a> in it.',
  "",
  '<p align="center">',
  '  <a href="https://example.com/block">a block link</a> and',
  '  <a href="mailto:someone@example.com"><b>a mail link</b></a>',
  "</p>",
  "",
  "| cell |",
  "| --- |",
  '| <a href="https://example.com/cell">a cell link</a> |',
  "",
  '> <div><a href="https://example.com/quote">a quoted link</a></div>',
  "",
  'Not web: <a href="other.md">a relative link</a> and <a href="#top">a fragment link</a>.',
  "",
  'No link: <a href="javascript:alert(1)">a script link</a>, <a href="file:///etc/passwd">a file link</a>,',
  '<a href="//example.com/x">a network link</a> and <a>a bare link</a>.',
  "",
  "end",
  "",
].join("\n");

/** Each HTML link drawn, and the address a Ctrl+click on it opens. */
const WEB: [text: string, address: string][] = [
  ["an inline link", "https://example.com/line?a=1&b=2"],
  ["a block link", "https://example.com/block"],
  ["a mail link", "mailto:someone@example.com"],
  ["a cell link", "https://example.com/cell"],
  ["a quoted link", "https://example.com/quote"],
];

/** Links that open nothing: the status line says why. */
const NOT_WEB = ["a relative link", "a fragment link"];

/** Text in `<a>` tags that isn't a link at all. */
const NO_LINK = ["a script link", "a file link", "a network link", "a bare link"];

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** Start the App with the document open in its tab. */
async function openDoc(page: Page, mac = false) {
  errors = await start(page, { files: { [DOC]: TEXT }, init: mac ? onMac : undefined });
  await page.evaluate((path) => window.rustModel.openPicks.push(path), DOC);
  await page.keyboard.press(mac ? "Meta+o" : "Control+o");
  await expect(label(page)).toHaveAttribute("title", DOC);
  await expect(link(page, "a quoted link")).toBeVisible();
}

/** The drawn link whose text is exactly `text`. */
const link = (page: Page, text: string): Locator =>
  page.locator(EDITOR_CONTENT).locator(".cm-lp-link", { hasText: new RegExp(`^${text}$`) });

/** The addresses the page has asked Rust to open, in order. */
const opened = async (page: Page) => (await rust(page)).linksOpened;

/** The active editor's main selection. */
function selection(page: Page): Promise<[number, number]> {
  return page.evaluate(async (url) => {
    const { viewIn } = (await import(/* @vite-ignore */ url)) as typeof CodeMirror;
    const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
      (h) => h.style.display !== "none",
    );
    const view = host && viewIn(host)?.view;
    if (!view) throw new Error("no editor is shown");
    const { anchor, head } = view.state.selection.main;
    return [anchor, head];
  }, CODEMIRROR);
}

test("every HTML link is drawn as a link, and none as an <a>; what has no address the app allows is no link", async ({
  page,
}) => {
  await openDoc(page);
  const content = page.locator(EDITOR_CONTENT);
  for (const [text, address] of WEB) {
    await expect(link(page, text)).toHaveCount(1);
    expect(await link(page, text).getAttribute("data-md-link")).toBe(address);
    expect(await link(page, text).evaluate((el) => el.localName)).toBe("span");
  }
  for (const text of NOT_WEB) await expect(link(page, text)).toHaveCount(1);
  for (const text of NO_LINK) {
    await expect(content).toContainText(text);
    await expect(link(page, text)).toHaveCount(0);
  }
  await expect(content.locator("a, [href]")).toHaveCount(0);
});

test("Ctrl+click on an HTML link in a line, a block, a cell and a quote opens its address once, and the page stays where it is", async ({
  page,
}) => {
  await openDoc(page);
  const url = page.url();
  const before = await selection(page);
  for (const [text] of WEB) await link(page, text).click({ modifiers: ["Control"] });
  expect(await opened(page)).toEqual(WEB.map(([, address]) => address));
  expect(page.url()).toBe(url);
  await expect(status(page)).toHaveText("");
  // No caret moved, and every block is still drawn.
  expect(await selection(page)).toEqual(before);
  await expect(page.locator(`${EDITOR_CONTENT} .cm-lp-html`)).toHaveCount(2);
});

test("Cmd+click opens an HTML link on macOS, and Ctrl+click there doesn't", async ({ page }) => {
  await openDoc(page, true);
  await link(page, "a block link").click({ modifiers: ["Meta"] });
  await link(page, "an inline link").click({ modifiers: ["Control"] });
  expect(await opened(page)).toEqual(["https://example.com/block"]);
});

test("a plain click on an HTML link places the caret in its source and opens nothing", async ({
  page,
}) => {
  await openDoc(page);
  const url = page.url();
  await link(page, "an inline link").click();
  let [anchor, head] = await selection(page);
  expect(anchor).toBe(head);
  await expect(page.locator(EDITOR_CONTENT)).toContainText('<a href="https://example.com/line');
  expect(TEXT.slice(0, anchor)).toMatch(/">an? ?i?n?l?i?n?e? ?l?i?n?k?$/);
  // In a block: the block is its source, with the caret in the link's text.
  await link(page, "a block link").click();
  [anchor, head] = await selection(page);
  expect(anchor).toBe(head);
  expect(anchor).toBeGreaterThanOrEqual(TEXT.indexOf("a block link"));
  expect(anchor).toBeLessThanOrEqual(TEXT.indexOf("a block link") + "a block link".length);
  await expect(page.locator(EDITOR_CONTENT)).toContainText('<p align="center">');
  // With Shift or Alt: CodeMirror's own click, and nothing opened.
  await link(page, "a quoted link").click({ modifiers: ["Shift"] });
  await link(page, "a cell link").click({ modifiers: ["Alt"] });
  expect(await opened(page)).toEqual([]);
  expect(page.url()).toBe(url);
});

test("on a line being edited, Ctrl+click on an HTML link's text or on either of its tags opens it", async ({
  page,
}) => {
  await openDoc(page);
  await link(page, "an inline link").click();
  const content = page.locator(EDITOR_CONTENT);
  await expect(content).toContainText("</a> in it.");
  const line = content.locator(".cm-line", { hasText: "A line with" });
  /**
   * Ctrl+click the middle of `text`, in the line being edited: where it
   * is first shown, or, with `whole`, the last text node that is all of it
   * (the highlighting draws a tag's name on its own).
   */
  const ctrlClick = async (text: string, whole = false) => {
    const at = await line.evaluate(
      (el, { text, whole }) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let found: Range | null = null;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const from = whole
            ? node.textContent === text
              ? 0
              : -1
            : (node.textContent?.indexOf(text) ?? -1);
          if (from < 0 || (found && !whole)) continue;
          found = document.createRange();
          found.setStart(node, from);
          found.setEnd(node, from + text.length);
        }
        if (!found) throw new Error(`the line doesn't show ${text}`);
        const box = found.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      },
      { text, whole },
    );
    await page.keyboard.down("Control");
    await page.mouse.click(at.x, at.y);
    await page.keyboard.up("Control");
  };
  await ctrlClick("inline link");
  await ctrlClick("example.com/line");
  // The end tag's name: `</a>`.
  await ctrlClick("a", true);
  const address = "https://example.com/line?a=1&b=2";
  expect(await opened(page)).toEqual([address, address, address]);
  // Outside the link: CodeMirror's own Ctrl+click, and nothing more opened.
  await ctrlClick("in it.");
  expect(await opened(page)).toHaveLength(3);
});

test("Ctrl+click on an HTML link that isn't a web or email link opens nothing, and the status line says so", async ({
  page,
}) => {
  await openDoc(page);
  const url = page.url();
  for (const text of NOT_WEB) {
    await link(page, text).click({ modifiers: ["Control"] });
    await expect(status(page)).not.toHaveText("");
  }
  expect(await opened(page)).toEqual([]);
  expect(page.url()).toBe(url);
});
