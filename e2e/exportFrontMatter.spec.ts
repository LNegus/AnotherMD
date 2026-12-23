import { expect, type Page, test } from "@playwright/test";

import { closeButton, openTab, start, status } from "./appTabs.ts";
import { exportWith, tabAndRust } from "./exportApp.ts";
import { exported, harness, type Helpers, HELPERS, show } from "./exporting.ts";
import { rust } from "./rust.ts";

// Front matter in an export (src/export/frontMatter.ts): a YAML block at the
// very top of a document is left out of the HTML page, PDF… and Print…, and
// its `title:` titles the HTML page, and the app's page while it prints,
// which a PDF takes as its title (e2e/printPdf.spec.ts), in place of the
// file's name. A `---` that is a thematic break, and a block anywhere but at
// the top, export as before. The renderer in the harness page, and the three
// entries in the App on the model of the Rust commands (e2e/rust.ts), where
// the tab keeps its text.

/** A document with front matter, whose title isn't its file's name. */
const TRIP = [
  "---",
  "title: Trip notes",
  "author: Ottoline Quaver",
  "tags:",
  "  - travelogue",
  "  - notebook",
  "---",
  "",
  "# Day one",
  "",
  "We left *early*.",
  "",
].join("\n");
/** TRIP without its front matter. */
const TRIP_BODY = "\n# Day one\n\nWe left *early*.\n";
/** Words only TRIP's front matter has. */
const BLOCK_WORDS = ["Ottoline", "Quaver", "travelogue", "notebook", "title:"];

/**
 * renderBody() on each of `texts`, as one string each: the body that
 * PDF… and Print… show (src/export/print.ts).
 */
function bodies(page: Page, texts: string[]): Promise<string[]> {
  return page.evaluate(
    async ({ texts, url }) => {
      const helpers = (await import(url)) as Helpers;
      return Promise.all(
        texts.map(async (text) => helpers.joined((await helpers.renderParts(text)).body)),
      );
    },
    { texts, url: HELPERS },
  );
}

/** The <title> of `html`, an exported page, as its text. */
function titleOf(html: string): string {
  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1];
  if (title === undefined) throw new Error("no title");
  return title
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

test("front matter with a title: the page is titled by it, and neither the page nor the body PDF… and Print… show has anything of the block", async ({
  page,
}) => {
  await harness(page);
  const { html } = await exported(page, TRIP, { title: "trip" });
  // The page of the text after the block, titled by the block's title.
  expect(html).toBe((await exported(page, TRIP_BODY, { title: "Trip notes" })).html);
  expect(html).toContain("<title>Trip notes</title>");
  expect(html).not.toContain("<hr>");
  for (const word of BLOCK_WORDS) expect(html).not.toContain(word);
  const [body, alone] = await bodies(page, [TRIP, TRIP_BODY]);
  expect(body).toBe(alone);
  expect(body.startsWith('<h1 id="day-one">Day one</h1>\n')).toBe(true);

  // Closed by `...`; and after a byte order mark, with CRLF line endings.
  const dots = TRIP.replace("---\n\n#", "...\n\n#");
  const windows = `\uFEFF${TRIP.replaceAll("\n", "\r\n")}`;
  for (const text of [dots, windows]) {
    expect((await exported(page, text, { title: "trip" })).html).toBe(html);
    expect(await bodies(page, [text])).toEqual([alone]);
  }
});

test("front matter with no title, or a title that isn't text: left out, and the page is titled by the file's name, or Untitled", async ({
  page,
}) => {
  await harness(page);
  const blocks = [
    "author: Ottoline Quaver",
    "title:\nauthor: Ottoline Quaver",
    'title: ""',
    "title: ~",
    "title: null",
    "title: [a, b]",
    "title: {a: b}",
    "title:\n  - a\n  - b",
    "title: !!str Tagged",
    "title: *anchor",
    'title: "never closed',
    'title: "\\ud800 is half a pair"',
    "meta:\n  title: Nested",
    "Title: Capital",
  ];
  const plain = (await exported(page, "# H\n", { title: "notes" })).html;
  const untitled = (await exported(page, "# H\n", { title: "" })).html;
  expect(titleOf(plain)).toBe("notes");
  expect(titleOf(untitled)).toBe("Untitled");
  for (const block of blocks) {
    const text = `---\n${block}\n---\n# H\n`;
    expect((await exported(page, text, { title: "notes" })).html, block).toBe(plain);
    expect((await exported(page, text, { title: "" })).html, block).toBe(untitled);
  }
});

test("the title, read as YAML reads a string: plain, quoted, a block, on the lines after its key; a key given twice is its last", async ({
  page,
}) => {
  await harness(page);
  const titles: [string, string][] = [
    ["title: Plain title # with a comment", "Plain title"],
    ["title:    Spaces around   ", "Spaces around"],
    ['title: "Quoted: \\"with\\" escapes, caf\\u00e9\\x21" # and a comment', 'Quoted: "with" escapes, café!'],
    ['title: "A tab\\there,\\na line break"', "A tab here, a line break"],
    ["title: 'It''s single: #1'", "It's single: #1"],
    ["title: >-\n  Folded over\n  two lines", "Folded over two lines"],
    ["title: |\n  Literal\n\n  lines", "Literal lines"],
    ["title: A plain title\n  that goes on", "A plain title that goes on"],
    ["title:\n  On the next line", "On the next line"],
    ["title: # nothing here\n  'But here'", "But here"],
    ["title: Notes: a colon, and a URL https://example.com/a#b", "Notes: a colon, and a URL https://example.com/a#b"],
    ['"title" : Quoted key', "Quoted key"],
    ["title: First\ntitle: Last", "Last"],
    ["title: 2026", "2026"],
    ["title: Ünïcode — 日本語", "Ünïcode — 日本語"],
    ["# A comment first\ntitle: After a comment", "After a comment"],
  ];
  for (const [block, title] of titles) {
    const text = `---\n${block}\nauthor: Ottoline Quaver\n---\n# H\n`;
    const { html } = await exported(page, text, { title: "notes" });
    expect(titleOf(html), block).toBe(title);
    expect(html, block).not.toContain("Ottoline");
  }

  // The title is text, escaped, as the file's name is: nothing of it runs.
  const hostile = 'Tom & "Jerry" </title><script>window.pwned = 1</script>';
  const { html } = await exported(page, `---\ntitle: ${hostile}\n---\n# H\n`);
  expect(html).toContain(
    "<title>Tom &amp; &quot;Jerry&quot; &lt;/title&gt;&lt;script&gt;window.pwned = 1&lt;/script&gt;</title>",
  );
  const shown = await show(page, html);
  expect(await shown.title()).toBe(hostile);
  expect(await shown.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  await shown.close();
});

test("a first line of --- that is a thematic break exports as before: a rule and what follows it, titled by the file's name", async ({
  page,
}) => {
  await harness(page);
  const breaks: [string, string][] = [
    // A blank line after it.
    ["---\n\n# H\n\ntext\n", '<hr>\n<h1 id="h">H</h1>\n<p>text</p>\n'],
    ["---\n\ntitle: x\n---\n", '<hr>\n<h2 id="title-x">title: x</h2>\n'],
    // No key: a heading, or a line of text, between two rules.
    ["---\n# Heading\n---\n", '<hr>\n<h1 id="heading">Heading</h1>\n<hr>\n'],
    ["---\nJust a line\n---\n\ntext\n", '<hr>\n<h2 id="just-a-line">Just a line</h2>\n<p>text</p>\n'],
    ["---\n---\n", "<hr>\n<hr>\n"],
    // A key, then a line that isn't YAML's.
    ["---\ntitle: x\nA paragraph line\n---\n", '<hr>\n<h2 id="title-xa-paragraph-line">title: x\nA paragraph line</h2>\n'],
    // Never closed.
    ["---\ntitle: x\n\n# H\n", '<hr>\n<p>title: x</p>\n<h1 id="h">H</h1>\n'],
  ];
  const texts = breaks.map(([text]) => text);
  expect(await bodies(page, texts)).toEqual(breaks.map(([, body]) => body));
  for (const [text, body] of breaks) {
    const { html } = await exported(page, text, { title: "notes" });
    expect(titleOf(html), text).toBe("notes");
    expect(html, text).toContain(`<body class="md-export">\n${body}</body>`);
  }
});

test("front matter anywhere but the very top stays as it is: a rule and a heading, and the page is titled by the file's name", async ({
  page,
}) => {
  await harness(page);
  const placed: [string, string][] = [
    // After a blank line.
    ["\n---\ntitle: x\n---\n", '<hr>\n<h2 id="title-x">title: x</h2>\n'],
    // After a heading.
    ["# H\n\n---\ntitle: x\nauthor: y\n---\n", '<h1 id="h">H</h1>\n<hr>\n<h2 id="title-xauthor-y">title: x\nauthor: y</h2>\n'],
    // Indented.
    [" ---\ntitle: x\n---\n", '<hr>\n<h2 id="title-x">title: x</h2>\n'],
  ];
  expect(await bodies(page, placed.map(([text]) => text))).toEqual(
    placed.map(([, body]) => body),
  );
  for (const [text, body] of placed) {
    const { html } = await exported(page, text, { title: "notes" });
    expect(titleOf(html), text).toBe("notes");
    expect(html, text).toContain(`<body class="md-export">\n${body}</body>`);
  }
});

test("in the app: HTML…, PDF… and Print… are titled by the front matter's title, or else the file's name, none of them shows the block, and the tab keeps it, unchanged", async ({
  page,
}) => {
  const path = "/notes/trip.md";
  const plain = "/notes/plain.md";
  const errors = await start(page, { files: { [path]: TRIP, [plain]: "# Plain\n" } });
  const own = await page.title();
  await openTab(page, path);
  const before = await tabAndRust(page);
  await exportWith(page, "HTML…", "/out/trip.html");
  await expect(status(page)).toHaveText("Exported trip.html");
  await exportWith(page, "PDF…", "/out/trip.pdf");
  await expect(status(page)).toHaveText("Exported trip.pdf");
  // The PDF is written and the view gone (as on Windows): so is its title.
  expect(await page.title()).toBe(own);
  await exportWith(page, "Print…");
  await expect(status(page)).toHaveText("Opened the print dialog");
  // The view stays for the dialog, and so does its title.
  expect(await page.title()).toBe("Trip notes");

  const model = await rust(page);
  const html = model.files["/out/trip.html"];
  expect(html).toContain("<title>Trip notes</title>");
  expect(html).toContain('<h1 id="day-one">Day one</h1>');
  expect(model.prints.map((print) => print.command)).toEqual(["export_pdf", "print_export"]);
  expect(model.prints.map((print) => print.view?.title)).toEqual(["Trip notes", "Trip notes"]);
  const views = model.prints.map((print) => print.view?.html ?? "");
  // In the view, a heading starts with the slot of its anchor (print.ts).
  for (const view of views)
    expect(view).toMatch(/<h1 id="day-one"><slot name="[\w-]+"><\/slot>Day one<\/h1>/);
  for (const shown of [html, ...views]) {
    expect(shown).not.toContain("<hr>");
    for (const word of BLOCK_WORDS) expect(shown).not.toContain(word);
  }
  // The tab's text is as it was, its front matter included: the editor
  // still has every line of it, and nothing is unsaved.
  const after = await tabAndRust(page);
  expect(after).toEqual(before);
  expect(after.lines.join("\n")).toContain("Ottoline Quaver");

  // With no front matter, the file's name; and the page has its own title
  // back when the tab closes and its view goes.
  await openTab(page, plain);
  await exportWith(page, "HTML…", "/out/plain.html");
  await expect(status(page)).toHaveText("Exported plain.html");
  expect((await rust(page)).files["/out/plain.html"]).toContain("<title>plain</title>");
  await exportWith(page, "Print…");
  await expect(status(page)).toHaveText("Opened the print dialog");
  expect((await rust(page)).prints[2].view?.title).toBe("plain");
  expect(await page.title()).toBe("plain");
  await closeButton(page, "plain.md").click();
  await expect(page).toHaveTitle(own);
  expect(errors).toEqual([]);
});
