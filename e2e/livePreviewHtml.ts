// Shared by the specs of live preview's HTML
// (e2e/livePreviewHtml*.spec.ts): the editor in the harness page, what it
// draws of a document's HTML, and where its caret is.
import type { Page } from "@playwright/test";

export const LINE = ".cm-content .cm-line";
/** A drawn HTML block (src/editor/livePreview/html.ts). */
export const BLOCK = ".cm-content .cm-lp-html";

/** The harness page, and the list its errors are collected in. */
export async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/**
 * Mount `markdown`, with the caret at `caret` (its end, by default: put a
 * last line there for it), and wait for it to be drawn. With `path`, as
 * the document at that path, so that its local images load from the dev
 * server (e2e/harness.ts, mountAt).
 */
export async function mount(page: Page, markdown: string, caret?: number, path?: string) {
  await page.evaluate(
    async ({ markdown, caret, path }) => {
      if (path === undefined) window.harness.mount(markdown);
      else window.harness.mountAt(markdown, path);
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: caret ?? view.state.doc.length } });
      await window.harness.rendered();
    },
    { markdown, caret, path },
  );
}

export const rendered = (page: Page) => page.evaluate(() => window.harness.rendered());
export const getMarkdown = (page: Page) => page.evaluate(() => window.harness.getMarkdown());
export const changes = (page: Page) => page.evaluate(() => window.harness.changes());
export const parseAll = (page: Page) =>
  page.evaluate(async () => {
    await window.harness.parseAll();
    await window.harness.rendered();
  });

/** Each drawn line's text, with what live preview hides left out. */
export const texts = (page: Page) =>
  page.locator(LINE).evaluateAll((els) => els.map((e) => e.textContent ?? ""));

/** The main selection, and whether the editor has focus. */
export const selection = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { anchor, head } = view.state.selection.main;
    return { anchor, head, focus: view.hasFocus };
  });

/** Select [anchor, head] through the view, and wait for it to be drawn. */
export async function select(page: Page, anchor: number, head = anchor) {
  await page.evaluate(
    async ({ anchor, head }) => {
      const { view } = await window.harness.codeMirror();
      view.focus();
      view.dispatch({ selection: { anchor, head } });
      await window.harness.rendered();
    },
    { anchor, head },
  );
}

/** Press `key` and wait for the editor to draw. */
export async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await rendered(page);
}

/** Where line `n` (0-based) of `markdown` starts. */
export const lineStart = (markdown: string, n: number) =>
  markdown.split("\n").slice(0, n).join("\n").length + (n ? 1 : 0);

/**
 * The HTML blocks the view draws in the whole document, in the drawn lines
 * or not: the decorations from the state field that keeps them with the
 * tables (tables.ts). Each as where it starts and ends, whether it is a
 * block of its own, and its text.
 */
export const blockDecorations = (page: Page) =>
  page.evaluate(async () => {
    const { view, EditorView } = await window.harness.codeMirror();
    const found: [number, number, boolean, string][] = [];
    for (const source of view.state.facet(EditorView.decorations)) {
      if (typeof source === "function") continue;
      for (const range = source.iter(); range.value; range.next()) {
        const spec = range.value.spec as {
          block?: boolean;
          widget?: { text?: string; markdown?: string };
        };
        if (spec.widget?.text !== undefined && spec.widget.markdown === undefined)
          found.push([range.from, range.to, !!spec.block, spec.widget.text]);
      }
    }
    return found;
  });

/**
 * The middle of the first place the editor's content shows `text` in one
 * text node, on the page; `nth` for a later one.
 */
export const pointAt = (page: Page, text: string, nth = 0) =>
  page.evaluate(
    ({ text, nth }) => {
      const content = document
        .querySelector("#host")
        ?.firstElementChild?.shadowRoot?.querySelector(".cm-content");
      if (!content) throw new Error("no editor is mounted");
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const from = node.textContent?.indexOf(text) ?? -1;
        if (from < 0 || seen++ < nth) continue;
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, from + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      throw new Error(`the editor doesn't show ${text}`);
    },
    { text, nth },
  );

/** Click the middle of `text` as the editor shows it (pointAt). */
export async function clickText(page: Page, text: string, nth = 0) {
  const at = await pointAt(page, text, nth);
  await page.mouse.click(at.x, at.y);
  await rendered(page);
}

/**
 * What the editor's content holds that no document's HTML may put there:
 * elements outside the allowlist, a real link, an image that isn't one of
 * live preview's own, and attributes that carry script, style or a name.
 */
export const forbidden = (page: Page) =>
  page.evaluate(() => {
    const content = document
      .querySelector("#host")
      ?.firstElementChild?.shadowRoot?.querySelector(".cm-content");
    if (!content) throw new Error("no editor is mounted");
    const found: string[] = [];
    const say = (element: Element, why: string) =>
      found.push(`${why}: ${element.outerHTML.slice(0, 120)}`);
    for (const element of content.querySelectorAll(
      "script, iframe, object, embed, style, link, meta, base, form, button, textarea, select, option, svg, math, video, audio, source, track, template, frame, frameset, applet, marquee, a, area, map, input:not(.cm-lp-task), img:not(.cm-widgetBuffer):not(.cm-lp-image > img)",
    ))
      say(element, "element");
    for (const element of content.querySelectorAll("*")) {
      for (const { name } of Array.from(element.attributes)) {
        if (name.startsWith("on") || ["id", "name", "target", "srcdoc", "href", "action", "formaction", "srcset", "background", "ping"].includes(name))
          say(element, `attribute ${name}`);
        // Live preview's own: an image's size, set through its style; and
        // CodeMirror's, the height of the lines it hasn't drawn.
        if (name === "style" && !element.matches(".cm-lp-image > img, .cm-content > .cm-gap"))
          say(element, "style");
        if (name === "class" && !/^(cm-|ͼ)/.test(element.className)) say(element, "class");
      }
    }
    return found;
  });
