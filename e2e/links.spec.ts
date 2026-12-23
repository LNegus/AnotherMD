import { expect, type Locator, type Page, test } from "@playwright/test";

import type * as CodeMirror from "../src/editor/codemirror.ts";
import { label, start, status, typeAtEnd } from "./appTabs.ts";
import { EDITOR_CONTENT } from "./engine.ts";
import { rust } from "./rust.ts";

// Opening links: Ctrl+click (Cmd+click on macOS) on a link opens it in the
// system's browser or mail app, a plain click places the caret, and nothing
// navigates the app's page. In the real App on the model of the Rust commands
// (e2e/rust.ts), which records each link the page asks Rust to open
// (`linksOpened`) in place of the navigation that asks, which Rust's guard
// refuses (src/host.ts, openLink(); src-tauri/src/links.rs). What may open is
// e2e/linkAddress.spec.ts's; here, which URL each kind of link gives, and what
// the clicks do to the editor.

/** The editor's engine module, as the App's page imports it. */
const CODEMIRROR = "/src/editor/codemirror.ts";

const DOC = "/fake/links.md";
const TEXT = [
  "Intro line",
  "",
  'An [inline](https://example.com/inline?a=1&amp;b=2 "Title") link.',
  "",
  "A [reference][ref], a [collapsed][] and a [shortcut].",
  "",
  "An <https://example.com/auto> autolink and <someone@example.com>.",
  "",
  "Bare: www.example.com/bare, https://example.com/bare2 and bare@example.com.",
  "",
  "Decoded: [escaped](https://example.com/a\\_b) and [angle](<https://example.com/a b>).",
  "",
  "| cell |",
  "| --- |",
  "| [in a table](https://example.com/table) |",
  "",
  "Not web: [relative](other.md), [fragment](#setup), [script](javascript:alert(1)),",
  "[file](file:///etc/passwd), <ftp://example.com/f>, xmpp:a@example.com,",
  "[spaced](<http://a b/>) and [empty]().",
  "",
  "[ref]: https://example.com/ref",
  "[collapsed]: <https://example.com/collapsed>",
  "[shortcut]: mailto:short@example.com",
  "",
].join("\n");

/** Each link drawn as a link's text, and the address it opens. */
const WEB: [text: string, address: string][] = [
  ["inline", "https://example.com/inline?a=1&b=2"],
  ["reference", "https://example.com/ref"],
  ["collapsed", "https://example.com/collapsed"],
  ["shortcut", "mailto:short@example.com"],
  ["https://example.com/auto", "https://example.com/auto"],
  ["someone@example.com", "mailto:someone@example.com"],
  ["www.example.com/bare", "http://www.example.com/bare"],
  ["https://example.com/bare2", "https://example.com/bare2"],
  ["bare@example.com", "mailto:bare@example.com"],
  ["escaped", "https://example.com/a_b"],
  ["angle", "https://example.com/a%20b"],
  ["in a table", "https://example.com/table"],
];

/** Links that open nothing. */
const NOT_WEB = [
  "relative",
  "fragment",
  "script",
  "file",
  "ftp://example.com/f",
  "xmpp:a@example.com",
  "spaced",
  "empty",
];

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Before the page's code runs: this is a Mac. */
const onMac = () => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });

/** Start the App with the links document open in its tab. */
async function openLinks(page: Page, mac = false) {
  errors = await start(page, { files: { [DOC]: TEXT }, init: mac ? onMac : undefined });
  await page.evaluate((path) => window.rustModel.openPicks.push(path), DOC);
  await page.keyboard.press(mac ? "Meta+o" : "Control+o");
  await expect(label(page)).toHaveAttribute("title", DOC);
  await expect(link(page, "in a table")).toBeVisible();
}

/** The drawn link whose text is exactly `text`. */
const link = (page: Page, text: string): Locator =>
  page.locator(EDITOR_CONTENT).locator(".cm-lp-link", {
    hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  });

/** The addresses the page has asked Rust to open, in order. */
const opened = async (page: Page) => (await rust(page)).linksOpened;

/** The active editor's selection: each range's anchor and head. */
function selection(page: Page): Promise<[number, number][]> {
  return page.evaluate(async (url) => {
    const { viewIn } = (await import(/* @vite-ignore */ url)) as typeof CodeMirror;
    const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
      (h) => h.style.display !== "none",
    );
    const view = host && viewIn(host)?.view;
    if (!view) throw new Error("no editor is shown");
    return view.state.selection.ranges.map((r): [number, number] => [r.anchor, r.head]);
  }, CODEMIRROR);
}

/**
 * Click the middle of `text`, the first place the active editor's content
 * shows it in one piece, holding `key` down.
 */
async function clickText(page: Page, text: string, key?: string) {
  const at = await page.evaluate((text) => {
    const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
      (h) => h.style.display !== "none",
    );
    const content = host?.firstElementChild?.shadowRoot?.querySelector(".cm-content");
    if (!content) throw new Error("no editor is shown");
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
    throw new Error(`the editor doesn't show ${text}`);
  }, text);
  if (key) await page.keyboard.down(key);
  await page.mouse.click(at.x, at.y);
  if (key) await page.keyboard.up(key);
}

test("Ctrl+click on each kind of link opens its URL once, and the page stays where it is", async ({
  page,
}) => {
  await openLinks(page);
  const url = page.url();
  for (const [text] of WEB) await link(page, text).click({ modifiers: ["Control"] });
  expect(await opened(page)).toEqual(WEB.map(([, address]) => address));
  expect(page.url()).toBe(url);
  await expect(status(page)).toHaveText("");
});

test("Cmd+click opens a link on macOS, and Ctrl+click there doesn't", async ({ page }) => {
  await openLinks(page, true);
  await link(page, "inline").click({ modifiers: ["Meta"] });
  await link(page, "www.example.com/bare").click({ modifiers: ["Meta"] });
  await link(page, "reference").click({ modifiers: ["Control"] });
  expect(await opened(page)).toEqual([
    "https://example.com/inline?a=1&b=2",
    "http://www.example.com/bare",
  ]);
});

test("Cmd+click elsewhere than macOS opens nothing", async ({ page }) => {
  await openLinks(page);
  await link(page, "inline").click({ modifiers: ["Meta"] });
  expect(await opened(page)).toEqual([]);
});

test("a plain click on a link places the caret there and opens nothing, and so does one with Shift or Alt", async ({
  page,
}) => {
  await openLinks(page);
  await link(page, "inline").click();
  // The caret is on its line, which now shows the link's markdown.
  await expect(page.locator(EDITOR_CONTENT)).toContainText("[inline](https://");
  const [[anchor, head]] = await selection(page);
  expect(anchor).toBe(head);
  expect(TEXT.slice(0, anchor)).toMatch(/An \[i?n?l?i?n?e?$/);
  await link(page, "reference").click({ modifiers: ["Shift"] });
  await link(page, "shortcut").click({ modifiers: ["Alt"] });
  expect(await opened(page)).toEqual([]);
});

test("Ctrl+click on a link moves no caret and adds no range; elsewhere it is CodeMirror's own Ctrl+click", async ({
  page,
}) => {
  await openLinks(page);
  const before = await selection(page);
  for (const text of ["inline", "someone@example.com", "in a table", "relative"])
    await link(page, text).click({ modifiers: ["Control"] });
  expect(await selection(page)).toEqual(before);
  // On text that isn't a link, CodeMirror adds a range at the click
  // (EditorView.clickAddsSelectionRange). The editor allows one range
  // (EditorState.allowMultipleSelections is off), so the new one is all
  // that is left: a caret where the click was.
  await clickText(page, "autolink and", "Control");
  const [[anchor, head], ...more] = await selection(page);
  const word = TEXT.indexOf("autolink and");
  expect(more).toEqual([]);
  expect(anchor).toBe(head);
  expect(anchor).toBeGreaterThanOrEqual(word);
  expect(anchor).toBeLessThanOrEqual(word + "autolink and".length);
  expect(await opened(page)).toEqual([
    "https://example.com/inline?a=1&b=2",
    "mailto:someone@example.com",
    "https://example.com/table",
  ]);
});

test("on a line being edited, Ctrl+click on a link's text, destination, title or label opens it", async ({
  page,
}) => {
  await openLinks(page);
  // A plain click shows the line's markdown.
  await link(page, "inline").click();
  await expect(page.locator(EDITOR_CONTENT)).toContainText('b=2 "Title")');
  await clickText(page, "inline", "Control");
  await clickText(page, "example.com/inline", "Control");
  await clickText(page, '"Title"', "Control");
  await link(page, "reference").click();
  await expect(page.locator(EDITOR_CONTENT)).toContainText("[reference][ref]");
  await clickText(page, "[ref]", "Control");
  await link(page, "https://example.com/auto").click();
  await expect(page.locator(EDITOR_CONTENT)).toContainText("<https://example.com/auto>");
  await clickText(page, "example.com/auto", "Control");
  await link(page, "www.example.com/bare").click();
  await clickText(page, "www.example.com", "Control");
  expect(await opened(page)).toEqual([
    "https://example.com/inline?a=1&b=2",
    "https://example.com/inline?a=1&b=2",
    "https://example.com/inline?a=1&b=2",
    "https://example.com/ref",
    "https://example.com/auto",
    "http://www.example.com/bare",
  ]);
});

test("a relative link, or one of another scheme, opens nothing, and the status line says why", async ({
  page,
}) => {
  await openLinks(page);
  const url = page.url();
  for (const text of NOT_WEB) {
    await link(page, text).click({ modifiers: ["Control"] });
    await expect(status(page)).toHaveText("Only web and email links open.");
  }
  expect(await opened(page)).toEqual([]);
  expect(page.url()).toBe(url);
});

test("a drawn link's tooltip has its URL and how to open it", async ({ page }) => {
  await openLinks(page);
  await expect(link(page, "inline")).toHaveAttribute(
    "title",
    "https://example.com/inline?a=1&b=2\nCtrl+click to open",
  );
  await expect(link(page, "www.example.com/bare")).toHaveAttribute(
    "title",
    "http://www.example.com/bare\nCtrl+click to open",
  );
  await expect(link(page, "in a table")).toHaveAttribute(
    "title",
    "https://example.com/table\nCtrl+click to open",
  );
  await expect(link(page, "empty")).toHaveAttribute("title", "Ctrl+click to open");
});

test("a drawn link's tooltip says Cmd+click on macOS", async ({ page }) => {
  await openLinks(page, true);
  await expect(link(page, "shortcut")).toHaveAttribute(
    "title",
    "mailto:short@example.com\nCmd+click to open",
  );
});

test("unsaved text stays as it was through Ctrl+clicks", async ({ page }) => {
  await openLinks(page);
  await typeAtEnd(page, " typed");
  await link(page, "inline").click({ modifiers: ["Control"] });
  await link(page, "relative").click({ modifiers: ["Control"] });
  await expect(page.locator(EDITOR_CONTENT)).toContainText("Intro line typed");
  expect(await opened(page)).toEqual(["https://example.com/inline?a=1&b=2"]);
  const doc = (await rust(page)).documents[0];
  expect(doc.path).toBe(DOC);
});

// Races: opening a link exchanges nothing with Rust
// but the navigation the guard refuses, and leaves the document alone, so
// the orders that matter are a Ctrl+click while a save, or the check of a
// tab's file, is still with Rust, and typing around it.
test("a Ctrl+click while a save is still with Rust leaves the save and the text typed since as they were", async ({
  page,
}) => {
  await openLinks(page);
  await typeAtEnd(page, " one");
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  await page.keyboard.press("Control+s");
  await link(page, "inline").click({ modifiers: ["Control"] });
  await typeAtEnd(page, " two");
  await link(page, "relative").click({ modifiers: ["Control"] });
  await page.evaluate(() => window.rustModel.resume());
  await expect.poll(async () => (await rust(page)).files[DOC]).toContain("Intro line one\n");
  expect((await rust(page)).files[DOC]).not.toContain("two");
  await expect(page.locator(EDITOR_CONTENT)).toContainText("Intro line one two");
  await expect(page.locator('.tab[data-active="true"] .tab-modified')).toBeVisible();
  expect(await opened(page)).toEqual(["https://example.com/inline?a=1&b=2"]);
  // Saved again, with the second word.
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await rust(page)).files[DOC]).toContain("Intro line one two\n");
});

// The page's own navigation, with the model's hook taken away, so that
// openLink() navigates the window as it does under Tauri. Tauri lets a
// navigation go ahead unasked if the `url` crate can't parse its address
// (src/host.ts), so the window must only ever be sent to the app's own
// address that names the link, never to an address a document chose: one
// on the app's own origin, which Rust's guard would have let load, one
// the `url` crate can't parse, or any other.
const NAVIGATE_DOC = "/fake/navigate.md";
const navigateText = (origin: string) =>
  [
    "Intro line",
    "",
    `Own: [own](${origin}/?reload), [own index](${origin}/index.html).`,
    "",
    "Control: [tab](https://example.com/a&#9;b), [line](https://example.com/a&#10;b).",
    "",
    "Unparsed: [punycode](http://xn--zz/after), [spaced](<http://a b/>).",
    "",
    "Web: [web](https://example.com/web?a=1&amp;b=2#f), <someone@example.com>.",
    "",
  ].join("\n");

test("with the window really navigating, every link asks at the app's own address, and the page and its unsaved text stay as they were", async ({
  page,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? "").origin;
  errors = await start(page, { files: { [NAVIGATE_DOC]: navigateText(origin) } });
  await page.evaluate((path) => window.rustModel.openPicks.push(path), NAVIGATE_DOC);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", NAVIGATE_DOC);
  await expect(link(page, "web")).toBeVisible();
  // Every navigation of the page's window, asked for or committed.
  const asked: string[] = [];
  const committed: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      asked.push(request.url());
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) committed.push(frame.url());
  });
  // A navigation that asks for a link is called off, which leaves the
  // page as it was, as Rust's guard refusing it does. Any other goes
  // ahead, and would be seen to commit.
  await page.route(
    (url) => url.searchParams.has("open-link"),
    (route) => route.abort("aborted"),
  );
  await page.evaluate(() => delete window.__mdTestOpenLink);
  const url = page.url();
  await typeAtEnd(page, " typed");
  const asks = (address: string) => `${origin}/?open-link=${encodeURIComponent(address)}`;
  // A control character, or a host that isn't one: nothing is asked.
  for (const text of ["tab", "line", "spaced"]) {
    await link(page, text).click({ modifiers: ["Control"] });
    await expect(status(page)).toHaveText("Only web and email links open.");
  }
  expect(asked).toEqual([]);
  // A link to the app's own page is a web link like any other, asked for
  // and never gone to; so is one whose host the `url` crate can't read,
  // which Rust then refuses to open (links.rs's tests).
  const links: [text: string, address: string][] = [
    ["own", `${origin}/?reload`],
    ["own index", `${origin}/index.html`],
    ["punycode", "http://xn--zz/after"],
    ["web", "https://example.com/web?a=1&b=2#f"],
    ["someone@example.com", "mailto:someone@example.com"],
  ];
  for (const [n, [text, address]] of links.entries()) {
    await link(page, text).click({ modifiers: ["Control"] });
    await expect.poll(() => asked).toHaveLength(n + 1);
    expect(asked[n], text).toBe(asks(address));
  }
  // The address links.rs's tests give the guard for the same link.
  expect(asked[3]).toBe(
    `${origin}/?open-link=https%3A%2F%2Fexample.com%2Fweb%3Fa%3D1%26b%3D2%23f`,
  );
  // The same link again asks again: the page is still where it was.
  await link(page, "web").click({ modifiers: ["Control"] });
  await expect.poll(() => asked).toHaveLength(links.length + 1);
  expect(asked[links.length]).toBe(asked[3]);
  expect(committed).toEqual([]);
  expect(page.url()).toBe(url);
  await expect(page.locator(EDITOR_CONTENT)).toContainText("Intro line typed");
  await expect(page.locator('.tab[data-active="true"] .tab-modified')).toBeVisible();
  // The page is the one that was typed in, not one loaded again.
  await typeAtEnd(page, " more");
  await expect(page.locator(EDITOR_CONTENT)).toContainText("Intro line typed more");
});

test("a link dropped on the window outside the editor is taken and goes nowhere; text dropped into the editor goes in", async ({
  page,
}) => {
  await openLinks(page);
  const url = page.url();
  // Dispatch a drag of `text` over and onto the element at `selector`
  // (inside the editor's shadow root if `inEditor`), and whether the page
  // took each event, so the browser's own drop, a navigation, can't run.
  const drop = (selector: string, text: string, inEditor = false) =>
    page.evaluate(
      ({ selector, text, inEditor }) => {
        const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
          (h) => h.style.display !== "none",
        );
        const root = inEditor ? host?.firstElementChild?.shadowRoot : document;
        const target = root?.querySelector(selector);
        if (!target) throw new Error(`no ${selector}`);
        const box = target.getBoundingClientRect();
        const at = { clientX: box.left + 4, clientY: box.top + box.height / 2 };
        const data = new DataTransfer();
        data.setData("text/uri-list", text);
        data.setData("text/plain", text);
        const send = (type: string) => {
          const event = new DragEvent(type, {
            dataTransfer: data,
            bubbles: true,
            cancelable: true,
            composed: true,
            ...at,
          });
          target.dispatchEvent(event);
          return event.defaultPrevented;
        };
        return [send("dragover"), send("drop")];
      },
      { selector, text, inEditor },
    );
  // An address the `url` crate can't parse, which Tauri would let load.
  expect(await drop(".tab-bar", "http://xn--zz/")).toEqual([true, true]);
  expect(await drop("body", "https://example.com/dropped")).toEqual([true, true]);
  expect(await drop(".cm-line", "dropped words", true)).toEqual([true, true]);
  await expect(page.locator(EDITOR_CONTENT)).toContainText("dropped words");
  expect(page.url()).toBe(url);
  expect(await opened(page)).toEqual([]);
});
