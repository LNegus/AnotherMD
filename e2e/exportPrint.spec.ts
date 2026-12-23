import { expect, type Page, test } from "@playwright/test";

import { exported, harness, show } from "./exporting.ts";

// Export's print rules (src/export/style.ts), for the PDF that PDF… makes:
// Chromium prints the exported page to a PDF, at the size and margins its
// own `@page` rule gives, and the tests read where things landed.
//
// How a PDF is read, with no PDF library. Chromium (Skia) writes each page
// and each link as an object in plain text: a page has its size and the
// links on it, and a link has its URL and its rectangle on the page, in
// points from the page's bottom left. So a document puts a link wherever a
// position matters, each with a URL of its own, and the tests find which
// page it is on and where: a table row's first and last words, an image
// (a link around it gets the image's rectangle), a heading and the
// paragraph after it. Something split over two pages has a rectangle on
// each.
//
// Where it helps, a test prints the same document again without the rule
// it checks, and expects the break the rule prevents: so the document is
// one the rule matters for.
//
// Chromium only: WebKit has no page.pdf(). What the two share, the rules
// themselves and the light colours in print, is in the last test.

/** A link in a PDF: where it goes, its page, and its rectangle in px. */
interface Link {
  url: string;
  page: number;
  /** From the top of the page's text area. */
  top: number;
  bottom: number;
  /** From the left of the page. */
  left: number;
  right: number;
}

interface Pdf {
  /** Each page's size, in pt. */
  pages: { width: number; height: number }[];
  links: Link[];
}

/** CSS px per PDF point. */
const PX = 96 / 72;
/** A4 at Normal margins, in px: the margin, and the text area. */
const MARGIN = (25.4 * 96) / 25.4;
const AREA = { width: ((210 - 50.8) * 96) / 25.4, height: ((297 - 50.8) * 96) / 25.4 };
/** A line of text: 1.75 times 16 px. */
const LINE = 28;
/**
 * The gap under a block, as live preview draws the blank line after it:
 * 12 px. A heading wants 24 above it, and a Heading 2
 * leaves 6 under it.
 */
const GAP = 12;
/** A Heading 2's line: 21 px, 1.3 high. */
const H2 = 21 * 1.3;
/**
 * A line of code, 1.55 times its 0.82 em, and a code block's padding at
 * each end, half that.
 */
const CODE_LINE = 0.82 * 16 * 1.55;
const CODE_PAD = CODE_LINE / 2;

/** Chromium's PDF of `page`, read as the top of this file says. */
async function pdfOf(page: Page): Promise<Pdf> {
  const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const text = bytes.toString("latin1");
  const objects = new Map<string, string>();
  for (const [, id, body] of text.matchAll(/(?:^|\n)(\d+) 0 obj\n([\s\S]*?)\nendobj/g))
    objects.set(id, body);
  const refs = (list: string | undefined) =>
    [...(list ?? "").matchAll(/(\d+) 0 R/g)].map(([, id]) => id);
  // The pages, in order: the leaves of a tree, which has more than one
  // level from nine pages up.
  const leaves = (id: string): string[] => {
    const body = objects.get(id) ?? "";
    return /\/Type \/Pages\b/.test(body)
      ? refs(/\/Kids \[([^\]]*)\]/.exec(body)?.[1]).flatMap(leaves)
      : [id];
  };
  const catalog = [...objects.values()].find((body) => /\/Type \/Catalog\b/.test(body));
  const top = /\/Pages (\d+) 0 R/.exec(catalog ?? "")?.[1];
  if (!top) throw new Error("the PDF has no page tree");
  const pages: Pdf["pages"] = [];
  const links: Link[] = [];
  for (const id of leaves(top)) {
    const body = objects.get(id) ?? "";
    const box = /\/MediaBox \[([^\]]*)\]/.exec(body)?.[1].split(" ").map(Number);
    if (!box) throw new Error(`page ${id} has no size`);
    pages.push({ width: box[2], height: box[3] });
    for (const annotation of refs(/\/Annots \[([^\]]*)\]/.exec(body)?.[1])) {
      const link = objects.get(annotation) ?? "";
      const url = /\/URI \(([^)]*)\)/.exec(link)?.[1];
      const rect = /\/Rect \[([^\]]*)\]/.exec(link)?.[1].split(" ").map(Number);
      if (url === undefined || !rect) continue;
      const found = {
        url,
        page: pages.length,
        top: (box[3] - rect[3]) * PX - MARGIN,
        bottom: (box[3] - rect[1]) * PX - MARGIN,
        left: rect[0] * PX,
        right: rect[2] * PX,
      };
      // A table's header row, drawn again on a later page, has its links
      // written more than once there.
      const same = (other: Link) =>
        other.url === url &&
        other.page === found.page &&
        other.top === found.top &&
        other.left === found.left;
      if (!links.some(same)) links.push(found);
    }
  }
  return { pages, links };
}

/** The exported page of `text`, in a page of its own. */
async function exportedPage(page: Page, text: string, urls?: string[]) {
  await harness(page);
  return show(page, (await exported(page, text, {}, urls)).html);
}

/** The same page without `rule`, a piece of its stylesheet. */
async function without(from: Page, page: Page, rule: string) {
  const html = await page.content();
  expect(html).toContain(rule);
  return show(from, html.replace(rule, ""));
}

const url = (name: string | number) => `https://e.x/${name}`;
const link = (name: string | number) => `[${name}](${url(name)})`;
/** `count` one-line paragraphs, each a link, named `prefix` and a number. */
const paragraphs = (count: number, prefix = "p") =>
  Array.from({ length: count }, (_, i) => link(`${prefix}${i}`));
const find = (pdf: Pdf, name: string | number) =>
  pdf.links.filter((found) => found.url === url(name));
/**
 * A link around an image has two rectangles, the image's and, at its
 * foot, its own line's: the image's is the taller.
 */
const tallest = (pdf: Pdf, name: string) => {
  const found = find(pdf, name);
  expect(new Set(found.map((rect) => rect.page)).size, name).toBe(1);
  return found.reduce((a, b) => (b.bottom - b.top > a.bottom - a.top ? b : a));
};
const one = (pdf: Pdf, name: string | number) => {
  const found = find(pdf, name);
  expect(found, String(name)).toHaveLength(1);
  return found[0];
};

/** An SVG image of a size, as a data: URL, which the page's policy allows. */
const image = (width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#4078c0"/></svg>`,
  )}`;

test.describe("Chromium's PDF of the page", () => {
  test.beforeEach(({ browserName }) => {
    test.skip(browserName !== "chromium", "page.pdf() is Chromium's");
  });

  test("a long document is the pages expected, A4 with Normal margins, each full to its last line", async ({
    page,
  }) => {
    // A paragraph is a line, and the gap after it: 23 fit in the text
    // area's 930.5 px, the last one's gap falling off the page.
    const perPage = Math.floor((AREA.height - LINE) / (LINE + GAP)) + 1;
    expect(perPage).toBe(23);
    const pdf = await pdfOf(await exportedPage(page, paragraphs(200).join("\n\n")));
    expect(pdf.pages).toHaveLength(Math.ceil(200 / perPage));
    for (const { width, height } of pdf.pages) {
      // A4 is 595.28 by 841.89 pt; Chromium rounds to whole px.
      expect(Math.abs(width - 595.28)).toBeLessThan(1);
      expect(Math.abs(height - 841.89)).toBeLessThan(1);
    }
    for (let i = 0; i < 200; i++) {
      const found = one(pdf, `p${i}`);
      expect(found.page, `p${i}`).toBe(Math.floor(i / perPage) + 1);
      // On its line, inside the margins: the text starts a line's 10 px in.
      const line = (i % perPage) * (LINE + GAP);
      expect(found.top).toBeGreaterThanOrEqual(line - 0.01);
      expect(found.bottom).toBeLessThanOrEqual(line + LINE);
      expect(Math.abs(found.left - (MARGIN + 10))).toBeLessThan(0.5);
    }
  });

  test("a heading stays with what follows it", async ({ page }) => {
    // 22 paragraphs leave room on the page for the heading, but not for the
    // paragraph after it too.
    const heading = 22 * (LINE + GAP) - GAP + 24 + H2;
    expect(heading).toBeLessThanOrEqual(AREA.height);
    expect(heading + 6 + LINE).toBeGreaterThan(AREA.height);
    const text = [...paragraphs(22), `## ${link("heading")}`, link("after")].join("\n\n");
    const shown = await exportedPage(page, text);
    const pdf = await pdfOf(shown);
    expect(pdf.pages).toHaveLength(2);
    expect(one(pdf, "p21").page).toBe(1);
    expect(one(pdf, "heading").page).toBe(2);
    expect(one(pdf, "after").page).toBe(2);

    // Without the rule, the heading is left at the foot of the first page.
    const control = await pdfOf(
      await without(page, shown, "page-break-after:avoid;break-after:avoid"),
    );
    expect(one(control, "heading").page).toBe(1);
    expect(one(control, "after").page).toBe(2);
  });

  test("no table row is split, the header row comes again on each page, and a wide table fits the page", async ({
    page,
  }) => {
    // Each row's last cell wraps over several lines, with a link at its
    // start and one at its end; the last column's words are too long for
    // the page unless they wrap.
    const words = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do ";
    const rows = Array.from(
      { length: 40 },
      (_, i) =>
        `| ${link(`first${i}`)} | ${link(`start${i}`)} ${words.repeat(4)}${link(`end${i}`)} | ${"wide".repeat(30)} ${link(`last${i}`)} |`,
    );
    const text = [
      link("before"),
      "",
      `| ${link("header")} | Text | Wide |`,
      "| --- | --- | --- |",
      ...rows,
    ].join("\n");
    const shown = await exportedPage(page, text);
    const pdf = await pdfOf(shown);
    expect(pdf.pages.length).toBeGreaterThanOrEqual(4);
    let split = 0;
    for (let i = 0; i < 40; i++) {
      const start = one(pdf, `start${i}`);
      const end = one(pdf, `end${i}`);
      // Several lines tall, and whole on one page, with the row's other
      // cells.
      expect(end.top - start.top, `row ${i}`).toBeGreaterThan(2 * LINE);
      expect(end.page, `row ${i}`).toBe(start.page);
      expect(one(pdf, `first${i}`).page, `row ${i}`).toBe(start.page);
      // Nothing past the right margin: the cells wrapped.
      const last = one(pdf, `last${i}`);
      expect(last.page, `row ${i}`).toBe(start.page);
      expect(last.right, `row ${i}`).toBeLessThanOrEqual(MARGIN + AREA.width + 0.5);
      if (i > 0 && start.page !== one(pdf, `start${i - 1}`).page) split += 1;
    }
    expect(split).toBe(pdf.pages.length - 1);
    // The header row is on every page, at the top of all but the first.
    const headers = find(pdf, "header");
    expect(headers.map((header) => header.page)).toEqual(pdf.pages.map((_, i) => i + 1));
    for (const header of headers.slice(1)) expect(header.top).toBeLessThan(LINE);

    // A table that fits once its long cell wraps keeps its short column
    // whole: a column is never narrower than its longest word.
    const fitting = [
      `| ${link("name")} | Description |`,
      "| --- | --- |",
      `| ${link("short")} | ${words.repeat(6)}${link("tail")} |`,
    ].join("\n");
    const fits = await exportedPage(page, fitting);
    expect(await fits.locator("table").getAttribute("class")).toBeNull();
    const fitted = await pdfOf(fits);
    const short = one(fitted, "short");
    expect(short.right - short.left).toBeGreaterThan(30);
    expect(one(fitted, "tail").right).toBeLessThanOrEqual(MARGIN + AREA.width + 0.5);
    expect(await shown.locator("table").getAttribute("class")).toBe("md-wide");

    // Without the rule, some row is split over two pages.
    const control = await pdfOf(
      await without(page, shown, ".md-export tr,"),
    );
    // A row is split if its links aren't all on one page; a link on the
    // break itself has a rectangle on each.
    const splitRows = Array.from({ length: 40 }, (_, i) => i).filter((i) => {
      const rects = [...find(control, `start${i}`), ...find(control, `end${i}`)];
      return new Set(rects.map((rect) => rect.page)).size > 1;
    });
    expect(splitRows.length).toBeGreaterThan(0);
  });

  test("no image is split, and none is wider than the page or taller than its text area", async ({
    page,
  }) => {
    // After 16 paragraphs there are 290 px left on the page: the first image
    // doesn't fit there. The next is taller than a page, and the last wider.
    expect(AREA.height - 16 * (LINE + GAP)).toBeLessThan(300);
    const text = [
      ...paragraphs(16),
      `[![fits a page](a.svg)](${url("image")})`,
      link("between"),
      `[![too tall](b.svg)](${url("tall")})`,
      `[![too wide](c.svg)](${url("wide")})`,
      link("after"),
    ].join("\n\n");
    const shown = await exportedPage(page, text, [
      image(100, 300),
      image(400, 3000),
      image(3000, 150),
    ]);
    const pdf = await pdfOf(shown);
    const height = (found: Link) => found.bottom - found.top;
    const width = (found: Link) => found.right - found.left;

    // Whole, at its own size, on the second page.
    const fits = tallest(pdf, "image");
    expect(fits.page).toBe(2);
    expect(Math.abs(height(fits) - 300)).toBeLessThan(1);
    expect(Math.abs(width(fits) - 100)).toBeLessThan(1);
    expect(one(pdf, "p15").page).toBe(1);

    // Scaled to the text area's height, on one page, in its shape.
    const tall = tallest(pdf, "tall");
    expect(height(tall)).toBeLessThanOrEqual(AREA.height);
    expect(height(tall)).toBeGreaterThan(AREA.height - 3);
    expect(Math.abs(width(tall) / height(tall) - 400 / 3000)).toBeLessThan(0.005);
    expect(tall.top).toBeGreaterThanOrEqual(0);
    expect(tall.bottom).toBeLessThanOrEqual(AREA.height + 0.5);

    // Scaled to the text's width, in its shape.
    const wide = tallest(pdf, "wide");
    expect(wide.right).toBeLessThanOrEqual(MARGIN + AREA.width + 0.5);
    // The page keeps a line's 10 px on each side.
    expect(width(wide)).toBeGreaterThan(AREA.width - 21);
    expect(Math.abs(width(wide) / height(wide) - 3000 / 150)).toBeLessThan(0.6);
  });

  test("a code block shorter than a page isn't split, a longer one breaks between lines, and a quote isn't split", async ({
    page,
  }) => {
    const code = (lines: number) =>
      ["```", ...Array.from({ length: lines }, (_, i) => `line ${i + 1}`), "```"].join("\n");
    // 18 paragraphs leave 210 px: not room for ten lines of code and its
    // padding, 224 px, which go to the next page whole.
    const block = 10 * CODE_LINE + 2 * CODE_PAD;
    expect(18 * (LINE + GAP) + block).toBeGreaterThan(AREA.height);
    const shown = await exportedPage(
      page,
      [...paragraphs(18), code(10), link("after")].join("\n\n"),
    );
    const pdf = await pdfOf(shown);
    expect(pdf.pages).toHaveLength(2);
    expect(one(pdf, "p17").page).toBe(1);
    const after = one(pdf, "after");
    expect(after.page).toBe(2);
    // Below the whole block: its padding at each end, ten lines, and the
    // gap.
    expect(after.top).toBeGreaterThanOrEqual(block + GAP - 0.5);
    expect(after.bottom).toBeLessThanOrEqual(block + GAP + LINE);

    // Without the rule, the block starts on the first page.
    const control = await pdfOf(
      await without(page, shown, ",.md-export blockquote,.md-export pre{page-break-inside:avoid;break-inside:avoid}"),
    );
    expect(one(control, "after").top).toBeLessThan(block + GAP - 0.5);

    // 300 lines: as many as fit after the padding on the first page, 45,
    // then as many as fit on a page, 45 again, so seven pages. A line cut
    // in two would be on neither.
    const first = Math.floor((AREA.height - CODE_PAD) / CODE_LINE);
    const perPage = Math.floor(AREA.height / CODE_LINE);
    const pages = 1 + Math.ceil((300 - first) / perPage);
    expect([first, perPage, pages]).toEqual([45, 45, 7]);
    const long = await pdfOf(
      await exportedPage(page, [code(300), link("end")].join("\n\n")),
    );
    expect(long.pages).toHaveLength(pages);
    const end = one(long, "end");
    expect(end.page).toBe(pages);
    // The lines left for the last page, the padding and the gap.
    const last = (300 - first - (pages - 2) * perPage) * CODE_LINE + CODE_PAD;
    expect(end.top).toBeGreaterThanOrEqual(last + GAP - 0.5);
    expect(end.bottom).toBeLessThanOrEqual(last + GAP + LINE);

    // A quote of six paragraphs, 228 px, after the same 18: whole on the
    // second page.
    expect(18 * (LINE + GAP) + 6 * LINE + 5 * GAP).toBeGreaterThan(AREA.height);
    const quote = Array.from({ length: 6 }, (_, i) => `> ${link(`q${i}`)}`).join("\n>\n");
    const quoted = await pdfOf(
      await exportedPage(page, [...paragraphs(18), quote].join("\n\n")),
    );
    for (let i = 0; i < 6; i++) expect(one(quoted, `q${i}`).page, `q${i}`).toBe(2);
  });
});

// What both browsers can be asked: the rules a printed page gets. Print is
// emulated, which lays the page out as one long page.
test("in print the page is light, keeps its backgrounds, wraps long code lines and prints no link's URL", async ({
  page,
}) => {
  const text = [
    "# Heading",
    "",
    "A [link](https://example.com/a/long/address) and `code`.",
    "",
    "```js",
    `const long = "${"0123456789".repeat(30)}";`,
    "```",
    "",
    "| a | b |",
    "| - | - |",
    "| 1 | 2 |",
    "",
    "> quote",
    "",
    "![image](a.png)",
  ].join("\n");
  await harness(page);
  for (const theme of ["auto", "light", "dark"] as const) {
    const shown = await show(page, (await exported(page, text, { theme })).html, { width: 602 });
    await shown.emulateMedia({ media: "print", colorScheme: "dark" });
    const drawn = await shown.evaluate(() => {
      const style = (selector: string, pseudo?: string) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`no ${selector}`);
        return getComputedStyle(element, pseudo);
      };
      const body = style("body");
      const pre = document.querySelector("pre");
      return {
        background: body.backgroundColor,
        colour: body.color,
        scheme: body.colorScheme,
        adjust: body.getPropertyValue("print-color-adjust") || body.getPropertyValue("-webkit-print-color-adjust"),
        padding: body.padding,
        maxWidth: body.maxWidth,
        afterLink: style("a", "::after").content,
        headingBreak: style("h1").breakAfter,
        inside: ["img", "tr", "blockquote", "pre"].map((tag) => style(tag).breakInside),
        thead: style("thead").display,
        imageMaxHeight: style("img").maxHeight,
        imageMaxWidth: style("img").maxWidth,
        codeOverflows: pre ? pre.scrollWidth > pre.clientWidth : true,
        pageOverflows: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(drawn, theme).toMatchObject({
      background: "rgb(255, 255, 255)",
      colour: "rgb(43, 43, 43)",
      scheme: "light",
      adjust: "exact",
      padding: "0px 10px",
      maxWidth: "none",
      headingBreak: "avoid",
      inside: ["avoid", "avoid", "avoid", "avoid"],
      thead: "table-header-group",
      imageMaxWidth: "100%",
      codeOverflows: false,
      pageOverflows: false,
    });
    // Nothing after a link's text.
    expect(["none", "normal", ""]).toContain(drawn.afterLink);
    // The text area's height, 246.2 mm, less a pixel.
    expect(drawn.imageMaxHeight).toMatch(/^(calc\(246\.2mm - 1px\)|929\.\d+px)$/);
    await shown.close();
  }
});

test("the page's size and margins are the ones asked for", async ({ page }) => {
  await harness(page);
  const rule = async (size: "a4" | "letter", margins: "normal" | "narrow") =>
    /@page\{[^}]*\}/.exec(
      (await exported(page, "text", { page: { size, margins } })).html,
    )?.[0];
  expect(await rule("a4", "normal")).toBe("@page{size:210mm 297mm;margin:25.4mm}");
  expect(await rule("a4", "narrow")).toBe("@page{size:210mm 297mm;margin:12.7mm}");
  expect(await rule("letter", "normal")).toBe("@page{size:215.9mm 279.4mm;margin:25.4mm}");
  expect(await rule("letter", "narrow")).toBe("@page{size:215.9mm 279.4mm;margin:12.7mm}");
});
