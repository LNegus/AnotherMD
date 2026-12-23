import { expect, type Page } from "@playwright/test";

// Shared by the formatting commands' specs (src/editor/format.ts). A
// document is written with `¦` for the caret, or `«` and `»` around the
// selection, and read back the same way.

export type Action = Parameters<typeof window.harness.format>[0];

export async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Lines, joined as a document. */
export const doc = (...lines: string[]) => lines.join("\n");

/** `at` without its marks, and the selection they give. */
export function marked(at: string) {
  const caret = at.indexOf("¦");
  if (caret >= 0) return { text: at.replace("¦", ""), anchor: caret, head: caret };
  const anchor = at.indexOf("«");
  return {
    text: at.replace("«", "").replace("»", ""),
    anchor,
    head: at.indexOf("»") - 1,
  };
}

/**
 * Mount `at`, with the selection its marks give and the focus. With
 * `crlf`, every line ends in CRLF in the file.
 */
export async function start(page: Page, at: string, crlf = false) {
  const { text, anchor, head } = marked(at);
  await page.evaluate(
    async ({ markdown, anchor, head }) => {
      window.harness.mount(markdown);
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor, head } });
      view.focus();
    },
    { markdown: crlf ? text.replaceAll("\n", "\r\n") : text, anchor, head },
  );
}

/** The editor's document, with the selection marked. */
export const shown = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { from, to } = view.state.selection.main;
    const text = view.state.doc.toString();
    return from === to
      ? `${text.slice(0, from)}¦${text.slice(from)}`
      : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
  });

/** Run `action` (Editor.format), and give the document as shown(). */
export async function format(page: Page, action: Action) {
  await page.evaluate((action) => window.harness.format(action), action);
  return shown(page);
}

/** Mount `at`, run `action`, and give the document as shown(). */
export async function on(page: Page, action: Action, at: string) {
  await start(page, at);
  return format(page, action);
}

/**
 * `action` at each of `cases`: the document before, and after. Then, where
 * a third is given, the document after the same action again; `"back"`
 * for the first again, text and selection.
 */
export async function expectEach(
  page: Page,
  action: Action,
  cases: readonly (readonly [before: string, after: string, again?: string])[],
) {
  for (const [before, after, again] of cases) {
    expect(await on(page, action, before), `${action} on ${JSON.stringify(before)}`).toBe(
      after,
    );
    if (again === undefined) continue;
    expect(
      await format(page, action),
      `${action} again on ${JSON.stringify(after)}`,
    ).toBe(again === "back" ? before : again);
  }
}

/** Editor.formats() for the selection. */
export const formats = (page: Page) => page.evaluate(() => window.harness.formats());

/** Editor.formats() with the document `at`. */
export async function formatsAt(page: Page, at: string) {
  await start(page, at);
  return formats(page);
}

/** How many undo and redo steps there are. */
export const steps = (page: Page) =>
  page.evaluate(async () => {
    const { view, undoDepth, redoDepth } = await window.harness.codeMirror();
    return { undo: undoDepth(view.state), redo: redoDepth(view.state) };
  });

/** What a keydown is made with. */
export interface Key {
  key: string;
  code: string;
  keyCode?: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  /** AltGr is down (`getModifierState("AltGraph")`). */
  modifierAltGraph?: boolean;
}

/**
 * Send the editor the keydown a keyboard sends for `key`, and say whether
 * the editor took it: a keydown it prevents the default of. One it
 * doesn't is the webview's, which types the key's character if it has one.
 */
export const keydown = (page: Page, key: Key) =>
  page.evaluate(async (init) => {
    const { view } = await window.harness.codeMirror();
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(event);
    // Let the action's microtask run, if there is one.
    await Promise.resolve();
    return event.defaultPrevented;
  }, key);
