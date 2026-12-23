import { expect, type Page, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { dataURL, exported, show } from "./exporting.ts";
import { glyphs, type Pdf, readPdf } from "./pdf.ts";
import {
  A4_NORMAL,
  open,
  removePrintView,
  replied,
  type Source,
  start,
  startPrint,
} from "./printing.ts";
import { PRINT_VIEW } from "./rust.ts";

// The PDF of the app's page with the print view in it
// (src/export/print.ts), printed by Chromium itself, the closest stand-in
// here for WebView2, which prints the same way on Windows
// (src-tauri/src/pdf.rs). The document is bench/feature.md, opened in the
// real App on the model of the Rust commands (e2e/rust.ts), and printed
// with Print…, which leaves the view in the page.
//
// What a PDF shows is read from its own objects (e2e/pdf.ts): each page's
// size, the text it draws and where its links are. The yardstick is the
// HTML export's own page of the same document, printed alone: the app's
// page must give the same pages, with the same text in the same places, and
// so nothing of the app's own (its toolbar and tabs), nothing cut off, and
// nothing missing.
//
// Chromium only: WebKit has no page.pdf(). What WebKit lays out for print
// is compared with the HTML export's page in e2e/printView.spec.ts.
//
// With ANOTHERMD_PRINT_PDFS set to a folder, the PDFs are written there,
// for a person to look at: nothing is committed.

const ROOT = resolve(import.meta.dirname, "..");
const FEATURE = readFileSync(join(ROOT, "bench", "feature.md"), "utf8");
const PATTERN = join(ROOT, "bench", "assets", "feature-image.png");
const DOC = "/bench/feature.md";
const FILES = {
  [DOC]: FEATURE,
  "/bench/assets/feature-image.png": "PNG",
};

/** CSS px per PDF point, and a millimetre in points. */
const PX = 96 / 72;
const MM = 72 / 25.4;

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "page.pdf() is Chromium's");
});

/** Keep `bytes` as `name`, if the run asks for the PDFs. */
function keep(name: string, bytes: Buffer) {
  const folder = process.env.ANOTHERMD_PRINT_PDFS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), bytes);
}

/** The App with bench/feature.md open and its export in the print view. */
async function printed(page: Page, source: Partial<Source> = {}) {
  await start(page, FILES);
  const id = await open(page, DOC);
  await startPrint(page, "print", { id, text: FEATURE, ...source });
  expect(await replied(page)).toEqual({ dialog: true });
}

/**
 * The HTML export's own page of bench/feature.md, light, for `paper`, with
 * each `details` in it opened, as PDF… and Print… show them.
 */
async function alone(page: Page, paper: Source["page"] = A4_NORMAL) {
  const { html, images } = await exported(page, FEATURE, { theme: "light", page: paper });
  const urls = images.map(() => dataURL(PATTERN));
  const joined = await exported(page, FEATURE, { theme: "light", page: paper }, urls);
  expect(html).not.toBe(joined.html);
  const shown = await show(page, joined.html);
  const opened = await shown.evaluate(() =>
    [...document.querySelectorAll("details")].map((details) => (details.open = true)),
  );
  expect(opened.length).toBeGreaterThan(0);
  return shown;
}

/** As WebView2 is asked: backgrounds, no header or footer, the CSS page. */
const pdf = async (page: Page, options: Parameters<Page["pdf"]>[0] = {}) =>
  page.pdf({ preferCSSPageSize: true, printBackground: true, ...options });

/** Each link's place, to the hundredth of a point. */
const places = (read: Pdf) =>
  read.links.map((link) => ({
    url: link.url,
    page: link.page,
    box: [link.left, link.top, link.right, link.bottom].map(
      (n) => Math.round(n * 100) / 100,
    ),
  }));

test("bench/feature.md at A4 with Normal margins: the same pages as the HTML export's own, with no toolbar or tabs, no header or footer, and nothing cut off", async ({
  page,
}, testInfo) => {
  await printed(page);
  const bytes = await pdf(page);
  keep("feature-a4-normal.pdf", bytes);
  const app = readPdf(bytes);
  const standalone = await alone(page);
  const own = readPdf(await pdf(standalone));

  // A4, every page: 595.28 by 841.89 pt, which Chromium rounds to px.
  expect(app.pages.length).toBeGreaterThan(1);
  for (const { width, height } of app.pages) {
    expect(Math.abs(width - 210 * MM)).toBeLessThan(1);
    expect(Math.abs(height - 297 * MM)).toBeLessThan(1);
  }
  testInfo.annotations.push({
    type: "pages",
    description: `bench/feature.md, A4, Normal margins: ${app.pages.length} pages, ${bytes.length} bytes`,
  });

  // The same pages as the HTML export's page printed alone: as many, each
  // drawing the same text, run for run, with every link in the same place.
  // So the app's toolbar and tabs are on none of them, no page is cut
  // short, and nothing is left out.
  expect(app.pages.length).toBe(own.pages.length);
  expect(app.pages.map((p) => p.text)).toEqual(own.pages.map((p) => p.text));
  expect(places(app)).toEqual(places(own));
  expect(glyphs(app)).toBeGreaterThan(3000);

  // Everything is inside the margins: each link, and so the text around
  // it, is within the 25.4 mm on every side.
  const margin = 25.4 * MM;
  for (const link of app.links) {
    expect(link.left).toBeGreaterThanOrEqual(margin - 0.01);
    expect(link.right).toBeLessThanOrEqual(app.pages[0].width - margin + 0.5);
    expect(link.top).toBeGreaterThanOrEqual(margin - 0.01);
    expect(link.bottom).toBeLessThanOrEqual(app.pages[0].height - margin + 0.5);
  }
  expect(app.links.length).toBeGreaterThanOrEqual(3);

  // No header or footer, even where Chromium is told to print its own, as
  // WebView2's browser-style print dialog does by default: the view's
  // `@page` rule has a box of its own in each page's top and bottom
  // margin, and Chromium leaves its header and footer out of those edges.
  const asked = readPdf(await pdf(page, { displayHeaderFooter: true }));
  expect(asked.pages.map((p) => p.text)).toEqual(app.pages.map((p) => p.text));
  // The HTML export's page alone has no such rule: there Chromium does
  // print them, which is what the comparison above would miss otherwise.
  const control = readPdf(await pdf(standalone, { displayHeaderFooter: true }));
  expect(glyphs(control)).toBeGreaterThan(glyphs(own) + 20 * own.pages.length);
  await standalone.close();
});

test("the page WebView2 is given in inches lays out as the view's own @page rule does", async ({
  page,
}) => {
  await printed(page);
  const css = readPdf(await pdf(page));
  // src-tauri/src/pdf.rs's settings for A4 at Normal margins: the size and
  // the four margins in inches, scale 1, backgrounds, no header or footer.
  const settings = readPdf(
    await page.pdf({
      preferCSSPageSize: false,
      width: `${210 / 25.4}in`,
      height: `${297 / 25.4}in`,
      margin: { top: "1in", right: "1in", bottom: "1in", left: "1in" },
      scale: 1,
      printBackground: true,
      displayHeaderFooter: false,
    }),
  );
  // The same paper, to the px Chromium rounds each to (the two routes round
  // 210 mm differently, a point apart), the same text on each page, and
  // every link where it was, to that point.
  expect(settings.pages.length).toBe(css.pages.length);
  for (const [at, { width, height }] of settings.pages.entries()) {
    expect(Math.abs(width - css.pages[at].width)).toBeLessThanOrEqual(1);
    expect(Math.abs(height - css.pages[at].height)).toBeLessThanOrEqual(1);
  }
  expect(settings.pages.map((p) => p.text)).toEqual(css.pages.map((p) => p.text));
  expect(settings.links.length).toBe(css.links.length);
  for (const [at, link] of settings.links.entries()) {
    const other = css.links[at];
    expect([link.url, link.page]).toEqual([other.url, other.page]);
    for (const side of ["left", "top", "right", "bottom"] as const)
      expect(Math.abs(link[side] - other[side]), `${link.url} ${side}`).toBeLessThanOrEqual(1);
  }
});

test("Letter with Narrow margins: the pages are Letter, and the text starts 12.7 mm in", async ({
  page,
}) => {
  const paper = { size: "letter", margins: "narrow" } as const;
  await printed(page, { page: paper });
  const bytes = await pdf(page);
  keep("feature-letter-narrow.pdf", bytes);
  const app = readPdf(bytes);
  for (const { width, height } of app.pages) {
    expect(Math.abs(width - 612)).toBeLessThan(1);
    expect(Math.abs(height - 792)).toBeLessThan(1);
  }
  const standalone = await alone(page, paper);
  const own = readPdf(await pdf(standalone));
  expect(app.pages.map((p) => p.text)).toEqual(own.pages.map((p) => p.text));
  expect(places(app)).toEqual(places(own));
  // Narrower margins, so fewer pages than A4 at Normal, or as many.
  const margin = 12.7 * MM;
  expect(Math.min(...app.links.map((link) => link.left))).toBeGreaterThanOrEqual(
    margin - 0.01,
  );
  // A line's own padding, 6 px, after the margin: where a paragraph's
  // first link would start if it started the line.
  expect(Math.min(...app.links.map((link) => link.left))).toBeLessThan(
    612 - margin - 6 / PX,
  );
  await standalone.close();
});

test("the app in dark prints the same PDF as in light: the page is light either way", async ({
  page,
  browser,
}) => {
  await printed(page);
  const light = await pdf(page);
  const context = await browser.newContext();
  const dark = await context.newPage();
  await dark.addInitScript(() => localStorage.setItem("anothermd.theme", "dark"));
  await printed(dark);
  await expect(dark.locator("html")).toHaveAttribute("data-theme", "dark");
  const bytes = await pdf(dark);
  keep("feature-a4-normal-from-dark.pdf", bytes);
  const [a, b] = [readPdf(light), readPdf(bytes)];
  expect(b.pages.map((p) => p.text)).toEqual(a.pages.map((p) => p.text));
  expect(places(b)).toEqual(places(a));
  // Every colour the page is drawn in is the same: the PDFs differ only
  // in what Chromium stamps them with, their dates and ids.
  const drawn = (pdfBytes: Buffer) =>
    pdfBytes
      .toString("latin1")
      .replace(/\/(?:CreationDate|ModDate) \([^)]*\)/g, "")
      .replace(/\/ID \[[^\]]*\]/g, "").length;
  expect(drawn(bytes)).toBe(drawn(light));
  // In print the dark app's own page gives the paper no colour.
  await dark.emulateMedia({ media: "print" });
  expect(
    await dark.evaluate(
      (name) => [
        getComputedStyle(document.documentElement).backgroundColor,
        getComputedStyle(document.documentElement).colorScheme,
        document.querySelectorAll(`body > .${name}`).length,
      ],
      PRINT_VIEW,
    ),
  ).toEqual(["rgba(0, 0, 0, 0)", "light", 1]);
  await context.close();
});

/** The title in `bytes`' document information, as Chromium writes it. */
const pdfTitle = (bytes: Buffer) =>
  /\/Title \(([^)]*)\)/.exec(bytes.toString("latin1"))?.[1] ?? null;

test("the PDF is titled as the HTML export is: by the front matter's title, or else the file's name, or Untitled; the page has its own title back once the view goes", async ({
  page,
}) => {
  await start(page, FILES);
  const id = await open(page, DOC);
  const own = await page.title();
  expect(pdfTitle(await pdf(page))).toBe(own);
  // bench/feature.md's front matter has `title: Feature document`.
  const printedAs = async (source: Partial<Source>) => {
    await startPrint(page, "print", { id, text: FEATURE, ...source });
    expect(await replied(page)).toEqual({ dialog: true });
    const title = await page.title();
    expect(pdfTitle(await pdf(page))).toBe(title);
    return title;
  };
  expect(await printedAs({ title: "feature" })).toBe("Feature document");
  const body = FEATURE.replace(/^---\n[^]*?\n---\n/, "");
  expect(body.startsWith("\n# Feature document\n")).toBe(true);
  expect(await printedAs({ text: body, title: "feature" })).toBe("feature");
  expect(await printedAs({ text: body, title: "" })).toBe("Untitled");
  expect(await printedAs({ text: body })).toBe("Untitled");
  await removePrintView(page, id);
  expect(await page.title()).toBe(own);
  expect(pdfTitle(await pdf(page))).toBe(own);
});
