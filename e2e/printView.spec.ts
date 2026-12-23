import { expect, type Page, test } from "@playwright/test";
import { join, resolve } from "node:path";

import type * as Print from "../src/export/print.ts";
import type * as Files from "../src/files.ts";
import type * as Render from "../src/export/render.ts";
import { dataURL, exported, show } from "./exporting.ts";
import {
  A4_NORMAL,
  editorSnapshot,
  everythingElse,
  firstLine,
  markEditor,
  open,
  PRINT,
  printNow,
  refused,
  removePrintView,
  replied,
  type Source,
  start,
  startPrint,
} from "./printing.ts";
import { modelPdf, PRINT_VIEW, rust } from "./rust.ts";

// The print view (src/export/print.ts) and the two things that print it,
// PDF… and Print…, in the real App's page, with Tauri's IPC replaced by the
// model of the Rust commands (e2e/rust.ts): `export_pdf` as on Windows
// unless a spec says otherwise, and `print_export`. The model looks at the
// page as each print is made, so the specs see what was printed. What
// WebView2, WKWebView and WebKitGTK really print isn't here:
// e2e/printPdf.spec.ts has Chromium's own PDF of the same page, and what
// Rust does with the bytes is `cargo test`'s (src-tauri/src/pdf.rs).
//
// The races between a print and everything else are in
// e2e/printRaces.spec.ts.

const ROOT = resolve(import.meta.dirname, "..");
const PATTERN = join(ROOT, "bench", "assets", "feature-image.png");

const A = "/notes/A.md";
const B = "/notes/B.md";
const OUT = "/out/A.pdf";

/** Every construct the export styles, and one image, which loads. */
const TEXT_A = [
  "# Title A",
  "A paragraph with **bold**, *italic*, ~~struck~~ and `code`, and a [link](https://example.com/).",
  "![pic](pic.png)",
  "- one\n- two\n  - nested\n\n1) first\n2) second\n\n- [x] done",
  "> A quote.",
  "```js\nconst x = 1;\n```",
  "| a | b |\n| - | -: |\n| 1 | 2 |",
  "---",
  "<b>raw</b>",
  "",
].join("\n\n");

const TEXT_B = "# Title B\n\nB's own text.\n";

const FILES = {
  [A]: TEXT_A,
  [B]: TEXT_B,
  "/notes/pic.png": "PNG",
};

let errors: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const view = (page: Page) => page.locator(`body > .${PRINT_VIEW}`);

/** Where the model's asset protocol serves `path` from (e2e/rust.ts). */
const assetURL = (page: Page, path: string) =>
  `${new URL(page.url()).origin}/bench/assets/feature-image.png?file=${encodeURIComponent(path)}`;

/**
 * The export of `text` as the print view holds it: the HTML export's body,
 * with `urls[i]` as local image i's source, and no source where it is null,
 * and at the start of each heading the slot of its anchor
 * (e2e/exportHeadingIds.spec.ts has what the anchors are for).
 */
const body = (page: Page, text: string, urls: (string | null)[] = []) =>
  page.evaluate(
    async ({ url, text, urls }) => {
      const render = (await import(/* @vite-ignore */ url)) as typeof Render;
      const { chunks } = await render.renderBody(text);
      const template = document.createElement("template");
      template.innerHTML = render.joinChunks(
        chunks,
        urls.map((_, i) => `local:${i}`),
      );
      // As the view gives a local image its source: taken off, then set.
      urls.forEach((url, i) => {
        const image = template.content.querySelector(`img[src="local:${i}"]`);
        image?.removeAttribute("src");
        if (url !== null) image?.setAttribute("src", url);
      });
      template.content.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach((heading, i) => {
        const slot = document.createElement("slot");
        slot.name = `md-print-anchor-${i}`;
        heading.prepend(slot);
      });
      return template.innerHTML;
    },
    { url: "/src/export/render.ts", text, urls },
  );

/**
 * Each element's box and the values it would inherit, in document order.
 * Not the slots the view puts in its headings for their anchors, which the
 * HTML export's page has none of: they have no box, and nothing may move
 * for them.
 */
function boxes(root: Element | null) {
  if (!root) throw new Error("no root");
  const origin = root.getBoundingClientRect();
  const round = (n: number) => Math.round(n * 100) / 100;
  return [root, ...root.querySelectorAll("*:not(slot)")].map((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      // The root is the page's <body> there, and an element of its own here.
      tag: element === root ? "root" : element.tagName,
      box: [
        round(rect.left - origin.left),
        round(rect.top - origin.top),
        round(rect.width),
        round(rect.height),
      ],
      style: [
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "line-height",
        "letter-spacing",
        "word-spacing",
        "text-align",
        "text-transform",
        "text-indent",
        "white-space",
        "direction",
        "color",
        "background-color",
        "tab-size",
      ].map((property) => style.getPropertyValue(property)),
    };
  });
}

test("the model's name for the print view is the module's", async ({ page }) => {
  await start(page, FILES);
  const name = await page.evaluate(async (url) => {
    const print = (await import(/* @vite-ignore */ url)) as typeof Print;
    return print.PRINT_VIEW;
  }, PRINT);
  expect(name).toBe(PRINT_VIEW);
});

test("the print view shows only in print, where the app is hidden, and never on screen", async ({
  page,
}) => {
  await start(page, FILES);
  const a = await open(page, A);

  // With no view, print shows the app, as it always has.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "New" })).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });

  // On screen: the app, and nothing of the view.
  await expect(view(page)).toHaveCount(1);
  await expect(view(page)).toBeHidden();
  await expect(view(page).locator("h1")).toBeHidden();
  await expect(page.getByRole("button", { name: "New" })).toBeVisible();
  await expect(firstLine(page)).toBeVisible();
  const onScreen = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }));
  expect(onScreen).toEqual({ width: 1280, height: 720 });

  // In print: the view, whole, and nothing of the app.
  await page.emulateMedia({ media: "print" });
  await expect(view(page)).toBeVisible();
  await expect(view(page).locator("h1")).toHaveText("Title A");
  await expect(view(page).locator("h1")).toBeVisible();
  await expect(view(page).locator("img")).toBeVisible();
  await expect(page.getByRole("button", { name: "New" })).toBeHidden();
  await expect(page.locator(".app")).toBeHidden();
  await expect(firstLine(page)).toBeHidden();
  const inPrint = await page.evaluate((name) => {
    const host = document.querySelector(`body > .${name}`);
    const others = [...document.body.children].filter((child) => child !== host);
    const box = host?.getBoundingClientRect();
    return {
      others: others.map((child) => getComputedStyle(child).display),
      // The view starts at the page's corner, as wide as the page.
      box: box && [box.left, box.top, box.width],
      // It isn't cut off at the window's height.
      taller: (box?.height ?? 0) > 400,
      scrolls: document.documentElement.scrollHeight >= (box?.height ?? 0),
    };
  }, PRINT_VIEW);
  expect(inPrint.others.length).toBeGreaterThan(0);
  expect(new Set(inPrint.others)).toEqual(new Set(["none"]));
  expect(inPrint.box).toEqual([0, 0, 1280]);
  expect(inPrint.taller).toBe(true);
  expect(inPrint.scrolls).toBe(true);

  // And on screen again, it is gone from sight.
  await page.emulateMedia({ media: "screen" });
  await expect(view(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "New" })).toBeVisible();

  // Once the view is removed, print shows the app again.
  await removePrintView(page, a);
  await expect(view(page)).toHaveCount(0);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "New" })).toBeVisible();
});

test("in print the page is light and white whatever the app's theme", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("anothermd.theme", "dark"));
  await start(page, FILES);
  const a = await open(page, A);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });

  const colours = () =>
    page.evaluate((name) => {
      const host = document.querySelector(`body > .${name}`);
      const root = host?.shadowRoot?.firstElementChild;
      const of = (element: Element | null | undefined) => {
        if (!element) throw new Error("no element");
        const style = getComputedStyle(element);
        return {
          scheme: style.colorScheme,
          background: style.backgroundColor,
          color: style.color,
        };
      };
      return {
        html: of(document.documentElement),
        body: of(document.body),
        root: of(root),
        code: of(root?.querySelector("pre")),
      };
    }, PRINT_VIEW);

  const clear = "rgba(0, 0, 0, 0)";
  await page.emulateMedia({ media: "print" });
  const print = await colours();
  // The page gives the paper no colour, and what the browser draws itself
  // is light.
  expect(print.html.scheme).toBe("light");
  expect(print.html.background).toBe(clear);
  expect(print.body.background).toBe(clear);
  // The export is its light theme: the editor's, #2b2b2b on white.
  expect(print.root).toEqual({
    scheme: "light",
    background: "rgb(255, 255, 255)",
    color: "rgb(43, 43, 43)",
  });
  // The app's page is still dark, on screen.
  await page.emulateMedia({ media: "screen" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const screen = await colours();
  expect(screen.html.scheme).toBe("dark");
  expect(screen.html.background).not.toBe(clear);
});

test("the view holds the export of the text given, with its images loaded, laid out as the HTML export's page is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 3000 });
  await start(page, FILES);
  const a = await open(page, A);
  // Typed since: the view is of the text it is given, not the file's.
  const text = `${TEXT_A}\nTyped since the last save.\n`;
  await startPrint(page, "print", { id: a, text });
  expect(await replied(page)).toEqual({ dialog: true });

  const pic = assetURL(page, "/notes/pic.png");
  const printed = (await rust(page)).prints;
  expect(printed).toHaveLength(1);
  expect(printed[0]).toMatchObject({
    command: "print_export",
    kind: "dialog",
    openId: null,
    page: null,
  });
  const held = printed[0].view;
  expect(held?.html).toBe(await body(page, text, [pic]));
  expect(held?.text).toContain("Typed since the last save.");
  // Loaded, through the tab's own image route, before the dialog opened.
  expect(held?.images).toEqual([{ src: pic, state: "loaded" }]);
  expect((await rust(page)).asked).toContain("pic.png");
  // The page's size and margins, where the document's own sheets have them.
  expect(held?.page).toMatch(/size:\s*210mm 297mm/);
  expect(held?.page).toMatch(/margin:\s*25\.4mm/);
  // Raw HTML the allowlist has is drawn, as in the export.
  expect(held?.text).not.toContain("<b>raw</b>");
  expect(held?.html).toContain("<b>raw</b>");
  expect(await view(page).locator("b").count()).toBe(1);

  // The app's page sets everything it can on what the view would inherit
  // from: none of it reaches the view, the editor's text size included.
  await page.evaluate(() => {
    for (const element of [document.documentElement, document.body])
      element.style.cssText =
        "font: italic 900 31px/3 fantasy; letter-spacing: 5px; word-spacing: 9px; text-align: right; text-transform: uppercase; text-indent: 40px; white-space: pre; color: red; tab-size: 13";
  });
  await page.emulateMedia({ media: "print" });
  const inApp = await page.evaluate(
    boxes,
    await view(page).locator(".md-export").elementHandle(),
  );

  // The HTML export's own page of the same text, light, in print, at the
  // same width.
  const { html } = await exported(page, text, { theme: "light", page: A4_NORMAL }, [
    dataURL(PATTERN),
  ]);
  const standalone = await show(page, html, { width: 1280 });
  await standalone.setViewportSize({ width: 1280, height: 3000 });
  await standalone.emulateMedia({ media: "print" });
  const alone = await standalone.evaluate(
    boxes,
    await standalone.locator("body").elementHandle(),
  );
  expect(inApp).toEqual(alone);
  await standalone.close();
});

test("an image the tab may not load has no source, and the rest of the document is printed", async ({
  page,
}) => {
  const text = "![pic](pic.png) ![gone](missing.png) ![pic](pic.png)\n\nAfter.\n";
  await start(page, { ...FILES, [A]: text });
  const a = await open(page, A);
  const asked = (await rust(page)).asked.length;
  await startPrint(page, "pdf", { id: a, text }, OUT);
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });

  const pic = assetURL(page, "/notes/pic.png");
  const [print] = (await rust(page)).prints;
  expect(print.view?.images).toEqual([
    { src: pic, state: "loaded" },
    { src: "", state: "failed" },
    { src: pic, state: "loaded" },
  ]);
  expect(print.view?.html).toBe(await body(page, text, [pic, null, pic]));
  expect(print.view?.text).toContain("After.");
  // Each source asked for once, by the document's id, as written.
  expect((await rust(page)).asked.slice(asked)).toEqual(["pic.png", "missing.png"]);
});

test("PDF… as on Windows: Rust's dialog, the PDF of the view written, and the view gone afterwards", async ({
  page,
}) => {
  await start(page, FILES);
  await open(page, B);
  const a = await open(page, A);
  const before = await everythingElse(page);

  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  const html = await body(page, TEXT_A, [assetURL(page, "/notes/pic.png")]);
  const pdf = modelPdf(A4_NORMAL, html);
  expect(await replied(page)).toEqual({
    written: { path: OUT, bytes: Buffer.byteLength(pdf) },
  });

  let model = await rust(page);
  expect(model.files[OUT]).toBe(pdf);
  expect(model.exportDialogs).toEqual([
    { name: "A.pdf", folder: "/notes", filter: "PDF", extensions: ["pdf"] },
  ]);
  expect(model.pdfExports).toEqual([{ openId: a, page: A4_NORMAL, result: OUT }]);
  // Printed once, from the view, with its image loaded.
  expect(model.prints).toHaveLength(1);
  expect(model.prints[0]).toMatchObject({
    command: "export_pdf",
    kind: "pdf",
    openId: a,
    page: A4_NORMAL,
  });
  expect(model.prints[0].view?.html).toBe(html);
  expect(model.prints[0].view?.images.map((image) => image.state)).toEqual(["loaded"]);
  // Afterwards the view is gone, and its page rule with it.
  await expect(view(page)).toHaveCount(0);
  expect(await printNow(page)).toBeNull();
  expect(
    await page.evaluate(() =>
      document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules]).length,
    ),
  ).toBe(0);
  // Nothing else changed: no document, tab, title, session or recent file.
  expect(await everythingElse(page, [OUT])).toEqual(before);

  // Letter with Narrow margins: the page Rust is given, and the view's own.
  const letter = { size: "letter", margins: "narrow" } as const;
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await startPrint(page, "pdf", { id: a, text: TEXT_A, page: letter }, "/out/letter.pdf");
  await expect.poll(async () => (await rust(page)).exportDialogs.length).toBe(2);
  const rule = (await printNow(page))?.page;
  expect(rule).toMatch(/size:\s*215\.9mm 279\.4mm/);
  expect(rule).toMatch(/margin:\s*12\.7mm/);
  await page.evaluate(() => window.rustModel.printed());
  expect(await replied(page)).toMatchObject({ written: { path: "/out/letter.pdf" } });
  model = await rust(page);
  expect(model.files["/out/letter.pdf"]).toBe(modelPdf(letter, html));
  expect(model.prints[1]).toMatchObject({ openId: a, page: letter });
  await expect(view(page)).toHaveCount(0);

  // Cancel: null, nothing printed or written, and no view left.
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, null);
  expect(await replied(page)).toBeNull();
  model = await rust(page);
  expect(model.prints).toHaveLength(2);
  expect(model.pdfExports.at(-1)?.result).toBe("cancelled");
  await expect(view(page)).toHaveCount(0);
  expect(await everythingElse(page, [OUT, "/out/letter.pdf"])).toEqual(before);
});

test("PDF… of an untitled document, and what Rust refuses: a file a tab has open, a print or a write that fails, a page that isn't one", async ({
  page,
}) => {
  await start(page, { ...FILES, [OUT]: "the old PDF" });
  const a = await open(page, A);
  await open(page, B);
  const before = await everythingElse(page);
  const prints = async () => (await rust(page)).prints.length;

  // Its own file, and another tab's: refused, the view gone.
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, A);
  expect(await refused(page)).toContain("this document's own file");
  await expect(view(page)).toHaveCount(0);
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, B);
  expect(await refused(page)).toContain("open in another tab");
  await expect(view(page)).toHaveCount(0);
  expect(await prints()).toBe(0);

  // A print that fails writes nothing, and the old file is as it was.
  await page.evaluate(() => (window.rustModel.failNextPrint = "WebView2 said no"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  expect(await refused(page)).toBe(
    "the PDF couldn't be made: WebView2 said no, so nothing was written",
  );
  await expect(view(page)).toHaveCount(0);
  expect(await prints()).toBe(0);

  // A write that fails, after the print.
  await page.evaluate(() => (window.rustModel.failNextExport = "No space left"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  expect(await refused(page)).toBe(`${OUT}: No space left; the file was left as it was`);
  await expect(view(page)).toHaveCount(0);
  expect(await prints()).toBe(1);

  // A page that isn't one is refused before any dialog. (The print view
  // can't be laid out for one, so this is `exportPdf` itself.)
  const dialogs = (await rust(page)).exportDialogs.length;
  for (const bad of [
    { size: "a3", margins: "normal" },
    { size: "a4", margins: "none" },
    { size: "a4" },
    { size: "a4", margins: "normal", path: "/etc/passwd" },
    "a4",
    null,
  ]) {
    const error = await page.evaluate(
      async ({ url, id, bad }) => {
        const files = (await import(/* @vite-ignore */ url)) as typeof Files;
        return files.exportPdf(id, bad as never).then(
          () => "exported",
          (error: unknown) => String(error),
        );
      },
      { url: "/src/files.ts", id: a, bad },
    );
    expect(error, JSON.stringify(bad)).toContain("invalid args `page`");
  }
  expect((await rust(page)).exportDialogs.length).toBe(dialogs);
  expect(await everythingElse(page)).toEqual(before);
  expect((await rust(page)).files[OUT]).toBe("the old PDF");

  // An untitled document: `Untitled.pdf`, in no folder, its images
  // without a source, since it has no folder to find them in.
  await page.keyboard.press("Control+n");
  await expect.poll(async () => (await rust(page)).documents.length).toBe(3);
  const untitled = (await rust(page)).documents[2].id;
  const text = "# Untitled\n\n![pic](pic.png)\n";
  await startPrint(page, "pdf", { id: untitled, text }, "/out/untitled.pdf");
  expect(await replied(page)).toMatchObject({ written: { path: "/out/untitled.pdf" } });
  const model = await rust(page);
  expect(model.exportDialogs.at(-1)).toEqual({
    name: "Untitled.pdf",
    folder: null,
    filter: "PDF",
    extensions: ["pdf"],
  });
  expect(model.prints.at(-1)?.view?.images).toEqual([{ src: "", state: "failed" }]);
  expect(model.files["/out/untitled.pdf"]).toBe(
    modelPdf(A4_NORMAL, await body(page, text, [null])),
  );
});

test("PDF… as on macOS and Linux, and Print…: the view holds the export when the dialog opens, and stays, hidden, until the next one or its tab closes", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);
  const before = await everythingElse(page);
  const htmlA = await body(page, TEXT_A, [assetURL(page, "/notes/pic.png")]);
  const htmlB = await body(page, TEXT_B);

  // PDF…, where it is the system print dialog.
  await page.evaluate(() => (window.rustModel.pdfExport = "dialog"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });
  let model = await rust(page);
  expect(model.prints).toHaveLength(1);
  expect(model.prints[0]).toMatchObject({
    command: "export_pdf",
    kind: "dialog",
    openId: a,
    page: A4_NORMAL,
  });
  expect(model.prints[0].view?.html).toBe(htmlA);
  expect(model.prints[0].view?.images.map((image) => image.state)).toEqual(["loaded"]);
  // No save dialog of Rust's, and nothing written.
  expect(model.exportDialogs).toEqual([]);
  expect(model.pdfExports).toEqual([{ openId: a, page: A4_NORMAL, result: "dialog" }]);
  expect(await everythingElse(page)).toEqual(before);
  // Whenever the user answers the dialog, the view is still there to
  // print, and still hidden on screen.
  await expect(view(page)).toHaveCount(1);
  await expect(view(page)).toBeHidden();
  expect((await printNow(page))?.html).toBe(htmlA);

  // Print…, of the other tab: the dialog opens on its export, which takes
  // the first one's place.
  await startPrint(page, "print", { id: b, text: TEXT_B });
  expect(await replied(page)).toEqual({ dialog: true });
  model = await rust(page);
  expect(model.prints).toHaveLength(2);
  expect(model.prints[1]).toMatchObject({ command: "print_export", kind: "dialog" });
  expect(model.prints[1].view?.html).toBe(htmlB);
  await expect(view(page)).toHaveCount(1);
  await expect(view(page)).toBeHidden();
  expect((await printNow(page))?.html).toBe(htmlB);
  expect(await everythingElse(page)).toEqual(before);

  // Another tab closing leaves it; its own takes it away.
  await removePrintView(page, a);
  expect((await printNow(page))?.html).toBe(htmlB);
  await removePrintView(page, b);
  await expect(view(page)).toHaveCount(0);
  expect(await printNow(page)).toBeNull();

  // A dialog that can't be opened: refused, and no view left behind.
  await page.evaluate(() => (window.rustModel.failNextPrint = "no printing here"));
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await refused(page)).toBe(
    "the print dialog couldn't be opened: no printing here",
  );
  await expect(view(page)).toHaveCount(0);
  await page.evaluate(() => (window.rustModel.failNextPrint = "nor here"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A });
  expect(await refused(page)).toBe("the print dialog couldn't be opened: nor here");
  await expect(view(page)).toHaveCount(0);
  expect((await rust(page)).prints).toHaveLength(2);

  // With no tab named, whatever view there is goes.
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });
  await expect(view(page)).toHaveCount(1);
  await removePrintView(page);
  await expect(view(page)).toHaveCount(0);
});

test("the tab's text, selection, undo history and unsaved marker are as they were after each kind of print", async ({
  page,
}) => {
  await start(page, FILES);
  const a = await open(page, A);
  // Two edits, apart, and a selection: `Z `, typed at the start of the
  // line, before the heading's mark.
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await page.keyboard.press("Home");
  await page.keyboard.type("Z ");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(firstLine(page)).toHaveText("Z # Title A one");
  const marker = page.locator('.tab[data-active="true"] .tab-modified');
  await expect(marker).toBeVisible();
  await expect.poll(async () => (await rust(page)).kept.length).toBe(1);
  await markEditor(page);
  const editor = await editorSnapshot(page);
  expect(editor.selection).toEqual([{ anchor: 2, head: 0 }]);
  expect(editor.undo).toBeGreaterThanOrEqual(2);
  const before = await everythingElse(page);
  const text = editor.doc;
  const source: Source = { id: a, text };

  const same = async (except: string[] = []) => {
    expect(await editorSnapshot(page)).toEqual(editor);
    await expect(marker).toBeVisible();
    expect(await everythingElse(page, except)).toEqual(before);
  };

  await startPrint(page, "pdf", source, OUT);
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  await same([OUT]);

  await startPrint(page, "pdf", source, null);
  expect(await replied(page)).toBeNull();
  await same([OUT]);

  await page.evaluate(() => (window.rustModel.pdfExport = "dialog"));
  await startPrint(page, "pdf", source);
  expect(await replied(page)).toEqual({ dialog: true });
  await same([OUT]);

  await startPrint(page, "print", source);
  expect(await replied(page)).toEqual({ dialog: true });
  await same([OUT]);

  await page.evaluate(() => (window.rustModel.failNextPrint = "no"));
  await startPrint(page, "print", source);
  await refused(page);
  await same([OUT]);

  // The keyboard is still the editor's: typing replaces the selection, and
  // each undo step is the one it was, back to the saved text.
  await page.keyboard.type("Q");
  await expect(firstLine(page)).toHaveText("Q# Title A one");
  await page.keyboard.press("Control+z");
  await expect(firstLine(page)).toHaveText("Z # Title A one");
  await page.keyboard.press("Control+z");
  await expect(firstLine(page)).toHaveText("# Title A one");
  await page.keyboard.press("Control+z");
  await expect(firstLine(page)).toHaveText("# Title A");
  await expect(marker).toBeHidden();
  await page.keyboard.press("Control+y");
  await expect(firstLine(page)).toHaveText("# Title A one");
  await expect(marker).toBeVisible();
  // And the view never showed on screen.
  await expect(view(page)).toBeHidden();
});
