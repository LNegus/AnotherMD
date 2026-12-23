import { expect, type Page, test } from "@playwright/test";

import type * as Print from "../src/export/print.ts";
import type * as Render from "../src/export/render.ts";
import { B, openTab, start, status } from "./appTabs.ts";
import { exportWith, statusTip, waitForExports } from "./exportApp.ts";
import { dataUri, rust } from "./rust.ts";

// The robustness guard, for the export: nothing is dropped, and the status
// line says what was left out. In the real App on the model of the Rust
// commands (e2e/rust.ts), and the renderer in the App's page.
//
// - Quotes and lists nest at most 100 levels; past that, the rest of the
//   quote or list item is kept as typed, and named.
// - A table cell of 150,000 words exports.
// - Images go inside an HTML file only while it stays within its total; the
//   rest stay links, each named (the model's `totalLimit`).
// - PDF… and Print… name each image they print without: one that failed to
//   load, timed out, or has a source that is neither local nor https.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const MAX_NESTING = 100;
const AFTER = "Outro after them.\n\n# Heading after\n\nLast line.\n";

/** A list nested `levels` deep, one item a line. */
const deepList = (levels: number) =>
  Array.from({ length: levels }, (_, i) => `${"  ".repeat(i)}- item${i}`).join("\n");

/** A quote nested `levels` deep, on one line. */
const deepQuote = (levels: number) => `${">".repeat(levels)} deep quote text`;

/** Every word of `text`: its runs of letters and digits, each once. */
const wordsOf = (text: string) => [...new Set(text.match(/[\p{L}\p{N}]+/gu) ?? [])];

/** What a page of `html` shows: its text, and how deep it nests. */
function shown(page: Page, html: string) {
  return page.evaluate((html) => {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    let deepest = 0;
    for (const element of body.querySelectorAll("blockquote, li")) {
      let depth = 0;
      for (let at: Element | null = element; at; at = at.parentElement)
        if (at.matches("blockquote, li")) depth += 1;
      deepest = Math.max(deepest, depth);
    }
    return {
      text: body.textContent ?? "",
      deepest,
      typed: [...body.querySelectorAll(".md-typed")].map((typed) => typed.textContent),
    };
  }, html);
}

/** Expect every word of `text` in `seen`, and nothing nested past the limit. */
function nothingMissing(text: string, seen: { text: string; deepest: number }) {
  const missing = wordsOf(text).filter((word) => !seen.text.includes(word));
  expect(missing).toEqual([]);
  expect(seen.deepest).toBeLessThanOrEqual(MAX_NESTING);
}

const DEEP = "/notes/deep.md";
const DEEP_TEXT = [
  "Intro.",
  deepList(50),
  "Between them.",
  deepQuote(120),
  AFTER,
].join("\n\n");
/** The line the quote is on: after the intro, the list and the words between. */
const QUOTE_LINE = 1 + 1 + 50 + 1 + 1 + 1 + 1;

const KEPT = "1 deeply nested block was kept as text";
const KEPT_TIP = [
  "",
  `Kept as text, as typed: quotes and lists nest at most ${MAX_NESTING} levels in an export.`,
  `Line ${QUOTE_LINE}.`,
];

test("a list nested 50 deep and a quote nested 120 deep, with text after them, export as HTML and PDF with nothing missing; the quote's last 20 levels are kept as typed, and the status line says so", async ({
  page,
}) => {
  errors = await start(page, { files: { [DEEP]: DEEP_TEXT, [B]: "B\n" } });
  await openTab(page, DEEP);

  await exportWith(page, "HTML…", "/out/deep.html");
  await expect(status(page)).toHaveText(`Exported deep.html. ${KEPT}.`);
  const html = (await rust(page)).files["/out/deep.html"];
  const seen = await shown(page, html);
  nothingMissing(DEEP_TEXT, seen);
  // The list is drawn whole, 50 levels; the quote to 100, and the rest of
  // its line as typed.
  expect(seen.deepest).toBe(MAX_NESTING);
  expect(seen.typed).toEqual([`${">".repeat(20)} deep quote text`]);
  expect(seen.text).toContain("item49");
  const tip = (await statusTip(page))?.split("\n");
  expect(tip?.[0]).toMatch(new RegExp(`^Exported deep\\.html\\. ${KEPT}\\. /out/deep\\.html, \\d+ bytes\\.$`));
  expect(tip?.slice(1)).toEqual(KEPT_TIP);

  await exportWith(page, "PDF…", "/out/deep.pdf");
  await expect(status(page)).toHaveText(`Exported deep.pdf. ${KEPT}.`);
  const printed = (await rust(page)).prints[0].view;
  if (!printed) throw new Error("no print view");
  const seenInPrint = await shown(page, printed.html);
  nothingMissing(DEEP_TEXT, seenInPrint);
  expect(seenInPrint.typed).toEqual([`${">".repeat(20)} deep quote text`]);
  expect((await statusTip(page))?.split("\n").slice(1)).toEqual(KEPT_TIP);
});

test("other deeply nested documents keep every word: 3,000 list marks on a line, 20,000 quote marks, a list in a quote, a list 120 deep; front matter counts in the lines named", async ({
  page,
}) => {
  errors = await start(page, { files: { [B]: "B\n" } });
  const tail = `\n\n${AFTER}`;
  const documents = [
    { text: `Intro\n\n${"- ".repeat(3000)}a${tail}`, typed: [3] },
    { text: `Intro\n\n${">".repeat(20_000)} a${tail}`, typed: [3] },
    { text: `Intro\n\n> ${"- ".repeat(150)}a${tail}`, typed: [3] },
    { text: `Intro\n\n${deepList(120)}${tail}`, typed: [3 + MAX_NESTING] },
    // Two blocks too deep, and front matter of three lines before them.
    {
      text: `---\ntitle: Deep\n---\n${deepQuote(101)}\n\nBetween.\n\n${deepQuote(102)}${tail}`,
      typed: [4, 8],
    },
    // Nothing past the limit: exactly 100 levels of each.
    { text: `${deepQuote(100)}\n\n${deepList(100)}${tail}`, typed: [] },
  ];
  for (const { text, typed } of documents) {
    const rendered = await page.evaluate(
      async ({ text, url }) => {
        const { renderExport } = (await import(/* @vite-ignore */ url)) as typeof Render;
        const { chunks, typed } = await renderExport(text, {
          title: "deep",
          theme: "auto",
          page: { size: "a4", margins: "normal" },
        });
        return { html: chunks.join(""), typed };
      },
      { text, url: "/src/export/render.ts" },
    );
    expect(rendered.typed).toEqual(typed);
    const seen = await shown(page, rendered.html);
    nothingMissing(text.replace(/^---\ntitle: Deep\n---\n/, ""), seen);
    // Every mark is still there: drawn as a level, or kept as typed.
    const marks = (text.match(/>/g) ?? []).length;
    const drawn = (rendered.html.match(/<blockquote>/g) ?? []).length;
    expect(drawn + (seen.typed.join("").match(/>/g) ?? []).length).toBe(marks);
  }
});

test("a table cell of 150,000 words exports, as HTML and to the print view, every word in it", async ({
  page,
}) => {
  const words = 150_000;
  const text = `| a | b |\n| - | - |\n| ${"w ".repeat(words)}| x |\n\nAfter.\n`;
  errors = await start(page, { files: { "/notes/cell.md": text, [B]: "B\n" } });
  await openTab(page, "/notes/cell.md");
  await exportWith(page, "HTML…", "/out/cell.html");
  await expect(status(page)).toHaveText("Exported cell.html");
  const html = (await rust(page)).files["/out/cell.html"];
  expect(html).toContain(`<td>${"w ".repeat(words - 1)}w</td>`);
  expect(html).toContain("After.");

  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  await expect(status(page)).toHaveText("Opened the print dialog");
  const printed = (await rust(page)).prints[0].view?.text ?? "";
  expect(printed.match(/w/g)?.length).toBeGreaterThanOrEqual(words);
});

const IMAGES = "/notes/images.md";
const IMAGE_TEXT = "# Images\n\n![one](one.png) ![two](two.png) ![three](three.png) ![one again](one.png)\n";
const PICTURE = (n: number) => `PNG ${n} `.repeat(40);

test("past the total, the rest of an HTML export's images stay links, each named in the status line's tooltip; what went in stays", async ({
  page,
}) => {
  errors = await start(page, {
    files: {
      [IMAGES]: IMAGE_TEXT,
      "/notes/one.png": PICTURE(1),
      "/notes/two.png": PICTURE(2),
      "/notes/three.png": PICTURE(3),
      [B]: "B\n",
    },
  });
  await openTab(page, IMAGES);
  // With no total in the way, all four go in.
  await exportWith(page, "HTML…", "/out/whole.html");
  await expect(status(page)).toHaveText("Exported whole.html");
  const whole = (await rust(page)).files["/out/whole.html"];
  const uri = (n: number) => dataUri("image/png", PICTURE(n));
  expect(whole.split(uri(1)).length - 1).toBe(2);

  // Room for one.png, and the rest as links: two.png is the first to pass
  // it, so it, three.png and one.png's second place stay links.
  const size = (text: string) => new TextEncoder().encode(text).length;
  const total =
    size(whole) - size(uri(2)) - size(uri(3)) - size(uri(1)) +
    size("two.png") + size("three.png") + size("one.png");
  await page.evaluate((total) => (window.rustModel.totalLimit = total), total);
  await exportWith(page, "HTML…", "/out/images.html");
  await expect(status(page)).toHaveText("Exported images.html. 3 images were left out.");
  const html = (await rust(page)).files["/out/images.html"];
  expect(size(html)).toBe(total);
  expect(html.split(uri(1)).length - 1).toBe(1);
  expect(html).toContain('src="two.png"');
  expect(html).toContain('src="three.png"');
  expect(html).toContain('src="one.png"');
  const tip = (await statusTip(page))?.split("\n") ?? [];
  expect(tip.slice(1, 3)).toEqual(["", "Left out:"]);
  expect(tip.slice(3)).toEqual([
    "/notes/two.png: with it, the file would be over 0 MB, so it was left as a link, and so was every image after it",
    "/notes/three.png: an image before it would have taken the file over 0 MB, so it was left as a link",
    "/notes/one.png: an image before it would have taken the file over 0 MB, so it was left as a link",
  ]);
});

test("Print… and PDF… name each image they print without, with why: a remote one and a local one that fail to load, and one neither local nor https:", async ({
  page,
}) => {
  const text = [
    "![far](https://example.invalid/a.png)",
    "![bad](bad.png)",
    "![plain](http://example.com/plain.png)",
    "![fine](one.png)",
    "![far again](https://example.invalid/a.png)",
    "",
  ].join("\n\n");
  errors = await start(page, {
    files: { "/notes/fail.md": text, "/notes/bad.png": "PNG", "/notes/one.png": "PNG", [B]: "B\n" },
  });
  await page.route("https://example.invalid/**", (route) => route.abort());
  // The model serves every local image from one test pattern, with the
  // file in its query: bad.png's fails.
  await page.route(/\?file=%2Fnotes%2Fbad\.png$/, (route) => route.abort());
  await openTab(page, "/notes/fail.md");
  const why = [
    "Left out:",
    "https://example.invalid/a.png: it couldn't be loaded",
    "bad.png: it couldn't be loaded",
    "http://example.com/plain.png: only local and https: images are printed, as live preview shows them",
  ];

  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  await expect(status(page)).toHaveText("Opened the print dialog. 3 images were left out.");
  expect((await statusTip(page))?.split("\n")).toEqual([
    "Opened the print dialog. 3 images were left out. The app can't tell whether anything was printed or saved.",
    "",
    ...why,
  ]);
  const view = (await rust(page)).prints[0].view;
  // The http: one has no source at all, which the model counts as failed.
  expect(view?.images.map((image) => image.state)).toEqual([
    "failed",
    "failed",
    "failed",
    "loaded",
    "failed",
  ]);
  expect(view?.images[2].src).toBe("");

  await exportWith(page, "PDF…", "/out/fail.pdf");
  await expect(status(page)).toHaveText("Exported fail.pdf. 3 images were left out.");
  expect((await statusTip(page))?.split("\n").slice(2)).toEqual(why);
});

test("an image still loading when the print view stops waiting, 15 s, is named in the status line; nothing about it changes later", async ({
  page,
}) => {
  test.setTimeout(60_000);
  errors = await start(page, {
    files: { "/notes/slow.md": "![slow](https://slow.invalid/a.png) and words\n", [B]: "B\n" },
  });
  // A server that never answers, until the test ends.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("https://slow.invalid/**", async (route) => {
    await answered;
    await route.abort().catch(() => {});
  });
  await openTab(page, "/notes/slow.md");
  await page.keyboard.press("Control+p");
  await expect(status(page)).toHaveText("Opened the print dialog. 1 image was left out.", {
    timeout: 30_000,
  });
  expect((await statusTip(page))?.split("\n").slice(2)).toEqual([
    "Left out:",
    "https://slow.invalid/a.png: it was still loading after 15 seconds",
  ]);
  const view = (await rust(page)).prints[0].view;
  expect(view?.images).toEqual([{ src: "", state: "failed" }]);
  answer();
});

test("race: a tab's image hook that answers only after the wait is over is named as still loading, and its answer changes nothing: no source, no second name", async ({
  page,
}) => {
  errors = await start(page, {
    files: { "/notes/held.md": "![held](one.png) ![gone](gone.png)\n", "/notes/one.png": "PNG", [B]: "B\n" },
  });
  await openTab(page, "/notes/held.md");
  const id = (await rust(page)).documents.find((doc) => doc.path === "/notes/held.md")?.id;
  // The hook's first answer, for one.png, is held until released.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  const left = await page.evaluate(
    async ({ url, id }) => {
      const print = (await import(/* @vite-ignore */ url)) as typeof Print;
      let told: unknown = null;
      let times = 0;
      await print.openPrintDialog({
        id: id ?? -1,
        text: "![held](one.png) ![gone](gone.png)\n",
        page: { size: "a4", margins: "normal" },
        imageWait: 300,
        report: (left) => {
          told = left;
          times += 1;
        },
      });
      window.rustModel.release();
      // The late answer has its turn.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { told, times, view: window.rustModel.printNow()?.images };
    },
    { url: "/src/export/print.ts", id },
  );
  expect(left.times).toBe(1);
  expect(left.told).toEqual({
    images: [
      { source: "one.png", why: "it was still loading after 0.3 seconds" },
      { source: "gone.png", why: "/notes/gone.png: No such file" },
    ],
    typed: [],
  });
  expect(left.view?.map((image) => image.src)).toEqual(["", ""]);
});

test("the status line names images left out and blocks kept as typed together, and PDF… on macOS and Linux says both", async ({
  page,
}) => {
  const text = `![gone](gone.png)\n\n${deepQuote(101)}\n`;
  errors = await start(page, { files: { "/notes/both.md": text, [B]: "B\n" } });
  await openTab(page, "/notes/both.md");
  await page.evaluate(() => (window.rustModel.pdfExport = "dialog"));
  await exportWith(page, "PDF…");
  const said =
    "Opened the print dialog, to save the PDF from. 1 image was left out, and 1 deeply nested block was kept as text.";
  await expect(status(page)).toHaveText(said);
  expect((await statusTip(page))?.split("\n")).toEqual([
    `${said} The app can't tell whether a PDF was saved.`,
    "",
    "Left out:",
    "/notes/gone.png: No such file",
    "",
    `Kept as text, as typed: quotes and lists nest at most ${MAX_NESTING} levels in an export.`,
    "Line 3.",
  ]);
});

test("many blocks kept as typed: the status line counts them, and the tooltip names the first 20 lines and how many more", async ({
  page,
}) => {
  const text = Array.from({ length: 25 }, () => deepQuote(101)).join("\n\n") + "\n";
  errors = await start(page, { files: { "/notes/many.md": text, [B]: "B\n" } });
  await openTab(page, "/notes/many.md");
  await exportWith(page, "HTML…", "/out/many.html");
  await expect(status(page)).toHaveText(
    "Exported many.html. 25 deeply nested blocks were kept as text.",
  );
  const first = Array.from({ length: 20 }, (_, i) => 2 * i + 1).join(", ");
  expect((await statusTip(page))?.split("\n").at(-1)).toBe(`Lines ${first} and 5 more.`);
});
