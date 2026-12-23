import { expect, type Page, test } from "@playwright/test";

import {
  BLOCK,
  blockDecorations,
  changes,
  clickText,
  forbidden,
  getMarkdown,
  LINE,
  lineStart,
  mount,
  openHarness,
  parseAll,
  pointAt,
  press,
  rendered,
  select,
  selection,
  texts,
} from "./livePreviewHtml.ts";

// HTML blocks in live preview (src/editor/livePreview/html.ts). A block the
// safe-HTML reading draws something for is drawn as that HTML in place of
// its lines while no selection range touches any of them, and is its
// source, highlighted as before, when one does: a table's rule, kept by the
// same state field. A click puts the caret at the clicked text in its
// source, and the arrow keys go into it. A `details` is always open. A
// block of end tags only is hidden, its line drawn small, and one that
// draws nothing to see stays its source. Drawing never changes the
// document.

/** A README's start, as many are written. */
const README = [
  '<h1 align="center">Project</h1>',
  "",
  '<p align="center">',
  '  <img src="feature-image.png" width="60" alt="Logo">',
  "</p>",
  "",
  '<div align="center">',
  '  <a href="https://example.com/docs">Docs</a> &middot;',
  "  <kbd>Ctrl</kbd>+<kbd>K</kbd>",
  "</div>",
  "",
  "A paragraph of **Markdown**.",
  "",
  "<table>",
  "  <tr><th>Name</th><th align=\"right\">Size</th></tr>",
  "  <tr><td>alpha</td><td align=\"right\">1</td></tr>",
  "</table>",
  "",
  "<ul>",
  "  <li>first</li>",
  "  <li>second <em>item</em></li>",
  "</ul>",
  "",
  "end",
].join("\n");

/** Each drawn block: its element's children's names, and its text. */
const blocks = (page: Page) =>
  page.locator(BLOCK).evaluateAll((els) =>
    els.map((el) => ({
      children: [...el.children].map((child) => child.localName),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      inLine: el.classList.contains("cm-lp-html-in-line"),
    })),
  );

test("a README's HTML blocks are drawn in place of their lines, with their elements, alignment and looks; the document unchanged", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, README, undefined, "bench/assets/README.md");
  expect(await blocks(page)).toEqual([
    { children: ["h1"], text: "Project", inLine: false },
    { children: ["p"], text: "", inLine: false },
    { children: ["div"], text: "Docs · Ctrl+K", inLine: false },
    { children: ["table"], text: "NameSize alpha1", inLine: false },
    { children: ["ul"], text: "first second item", inLine: false },
  ]);
  // The lines that are left are the Markdown's, and the blank ones.
  expect(await texts(page)).toEqual(["", "", "", "A paragraph of Markdown.", "", "", "", "end"]);
  expect(await blockDecorations(page)).toEqual([
    [0, 31, true, README.split("\n")[0]],
    [lineStart(README, 2), lineStart(README, 5) - 1, true, README.split("\n").slice(2, 5).join("\n")],
    [lineStart(README, 6), lineStart(README, 10) - 1, true, README.split("\n").slice(6, 10).join("\n")],
    [lineStart(README, 13), lineStart(README, 17) - 1, true, README.split("\n").slice(13, 17).join("\n")],
    [lineStart(README, 18), lineStart(README, 22) - 1, true, README.split("\n").slice(18, 22).join("\n")],
  ]);

  const look = await page.evaluate(() => {
    const content = document.querySelector("#host")?.firstElementChild?.shadowRoot;
    const q = (selector: string) => {
      const element = content?.querySelector(`.cm-content .cm-lp-html ${selector}`);
      if (!element) throw new Error(`no ${selector}`);
      return element;
    };
    const style = (selector: string) => getComputedStyle(q(selector));
    const line = content?.querySelector(".cm-content .cm-line");
    const text = line ? getComputedStyle(line) : null;
    const img = q(".cm-lp-image img");
    const centre = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    return {
      h1: {
        align: style("h1").textAlign,
        size: parseFloat(style("h1").fontSize) / parseFloat(text?.fontSize ?? "1"),
        weight: style("h1").fontWeight,
        margin: style("h1").marginTop,
      },
      image: {
        width: img.getBoundingClientRect().width,
        height: img.getBoundingClientRect().height,
        alt: img.getAttribute("alt"),
        offCentre: Math.abs(centre(img) - centre(q("p"))),
        path: new URL((img as HTMLImageElement).src).pathname,
      },
      link: {
        tag: q(".cm-lp-link").localName,
        url: q(".cm-lp-link").getAttribute("data-md-link"),
        colour: style(".cm-lp-link").color !== style("div").color,
      },
      kbd: style("kbd").borderBottomWidth,
      cell: { border: style("td").borderBottomWidth, padding: style("td").paddingLeft },
      header: { weight: style("th").fontWeight, align: style("th").textAlign },
      right: [...(content?.querySelectorAll(".cm-lp-html [align=right]") ?? [])].map(
        (cell) => getComputedStyle(cell).textAlign,
      ),
      list: { padding: style("ul").paddingLeft, margin: style("ul").marginTop },
      items: [...q("ul").children].map((li) => getComputedStyle(li).display),
    };
  });
  expect(look.h1).toEqual({ align: "center", size: 1.875, weight: "700", margin: "0px" });
  expect(look.image).toMatchObject({
    width: 60,
    height: 40,
    alt: "Logo",
    path: "/bench/assets/feature-image.png",
  });
  expect(look.image.offCentre).toBeLessThan(1);
  expect(look.link).toEqual({ tag: "span", url: "https://example.com/docs", colour: true });
  expect(look.kbd).toBe("2px");
  // A Markdown table's cells: a rule under each, 14 px on
  // either side, and a header in semibold.
  expect(look.cell.border).toBe("1px");
  expect(parseFloat(look.cell.padding)).toBeCloseTo(14, 2);
  expect(look.header).toEqual({ weight: "600", align: "left" });
  // The cells' own `align`, which a browser computes as its own keyword.
  expect(look.right.map((align) => align.replace("-webkit-", ""))).toEqual(["right", "right"]);
  expect(parseFloat(look.list.padding)).toBeGreaterThan(0);
  expect(look.list.margin).toBe("0px");
  expect(look.items).toEqual(["list-item", "list-item"]);
  expect(await forbidden(page)).toEqual([]);
  expect(await getMarkdown(page)).toBe(README);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a block is its source, highlighted, while a selection range touches any of its lines, and drawn again when none does", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, README, undefined, "bench/assets/README.md");
  const lines = README.split("\n");
  // The caret on the block's middle line: all its lines show.
  await select(page, lineStart(README, 8) + 3);
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["h1", "p", "table", "ul"]);
  expect(await texts(page)).toEqual([
    "", "", ...lines.slice(6, 10), "", "A paragraph of Markdown.", "", "", "", "end",
  ]);
  // Highlighted as HTML: its tags' names have a colour of their own.
  const colours = await page.locator(LINE).nth(2).evaluate((line) => {
    const name = [...line.querySelectorAll("span")].find((span) => span.textContent === "div");
    return [name ? getComputedStyle(name).color : null, getComputedStyle(line).color];
  });
  expect(colours[0]).not.toBeNull();
  expect(colours[0]).not.toBe(colours[1]);
  // A selection that reaches a block's last line from below.
  await select(page, README.length, lineStart(README, 21) + 1);
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["h1", "p", "div", "table"]);
  expect((await texts(page)).slice(-6)).toEqual([...lines.slice(18, 22), "", "end"]);
  // And away again.
  await select(page, README.length);
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["h1", "p", "div", "table", "ul"]);
  expect(await getMarkdown(page)).toBe(README);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a click on a drawn block puts the caret at the clicked text in its source, or at the block's start, and follows no link", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = [
    "intro",
    "",
    "<div>",
    "  <p>First paragraph</p>",
    '  <p>Second one, with a <a href="https://example.com/x">link here</a></p>',
    "  <p>Fish &amp; chips</p>",
    '  <img src="feature-image.png" alt="Logo">',
    "</div>",
    "",
    "end",
  ].join("\n");
  const url = page.url();
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));

  await mount(page, doc, undefined, "bench/assets/doc.md");
  // On text: the caret is where the pointer was, in the source.
  const second = await pointAt(page, "Second");
  await page.mouse.click(second.x, second.y);
  await rendered(page);
  const first = await selection(page);
  let { anchor, head } = first;
  expect(anchor).toBe(head);
  expect(first.focus).toBe(true);
  expect(head).toBeGreaterThanOrEqual(doc.indexOf("Second") + 2);
  expect(head).toBeLessThanOrEqual(doc.indexOf("Second") + 4);
  expect(await page.locator(BLOCK).count()).toBe(0);
  expect((await texts(page)).slice(2, 8)).toEqual(doc.split("\n").slice(2, 8));

  // On a link's text: the caret, and nothing opened or loaded.
  await select(page, doc.length);
  await clickText(page, "link here");
  ({ head } = await selection(page));
  expect(head).toBeGreaterThanOrEqual(doc.indexOf("link here") + 3);
  expect(head).toBeLessThanOrEqual(doc.indexOf("link here") + 6);
  expect(page.url()).toBe(url);
  expect(requested.filter((r) => r.includes("example.com"))).toEqual([]);

  // On text the source writes another way (`&amp;`): the block's start.
  await select(page, doc.length);
  await clickText(page, "Fish & chips");
  expect((await selection(page)).head).toBe(doc.indexOf("<div>"));

  // On an image: the block's start.
  await select(page, doc.length);
  const image = await page.locator(`${BLOCK} img`).boundingBox();
  if (!image) throw new Error("no image");
  await page.mouse.click(image.x + image.width / 2, image.y + image.height / 2);
  await rendered(page);
  expect((await selection(page)).head).toBe(doc.indexOf("<div>"));
  expect(await page.locator(BLOCK).count()).toBe(0);

  // A double click selects the word pointed at.
  await select(page, doc.length);
  const word = await pointAt(page, "paragraph");
  await page.mouse.dblclick(word.x, word.y);
  await rendered(page);
  ({ anchor, head } = await selection(page));
  expect([Math.min(anchor, head), Math.max(anchor, head)]).toEqual([
    doc.indexOf("paragraph"),
    doc.indexOf("paragraph") + "paragraph".length,
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("ArrowDown from the line above and ArrowUp from the line below go into a drawn block, through its lines and out", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // A blank line ends an HTML block: without one, `below` would be in it.
  const doc = ["above", "<div>", "  <b>bold</b> text", "</div>", "", "below", "", "end"].join("\n");
  await mount(page, doc);
  expect(await page.locator(BLOCK).count()).toBe(1);

  // The caret keeps its distance from the left as it goes down, which in
  // the text's font is a column that depends on the characters before it:
  // so each line is checked, and the column where it can't differ.
  const lineOf = async () => {
    const { head } = await selection(page);
    return doc.slice(0, head).split("\n").length - 1;
  };
  await select(page, 2);
  await press(page, "ArrowDown");
  expect(await page.locator(BLOCK).count()).toBe(0);
  expect(await lineOf()).toBe(1);
  expect((await texts(page)).slice(0, 5)).toEqual(doc.split("\n").slice(0, 5));
  await press(page, "ArrowDown");
  expect(await lineOf()).toBe(2);
  await press(page, "ArrowDown");
  expect(await lineOf()).toBe(3);
  await press(page, "ArrowDown");
  expect((await selection(page)).head).toBe(lineStart(doc, 4));
  expect(await page.locator(BLOCK).count()).toBe(1);

  // And back up, into its last line.
  await press(page, "ArrowUp");
  expect(await page.locator(BLOCK).count()).toBe(0);
  expect(await lineOf()).toBe(3);
  await press(page, "ArrowUp");
  await press(page, "ArrowUp");
  await press(page, "ArrowUp");
  expect((await selection(page)).head).toBe(2);
  expect(await page.locator(BLOCK).count()).toBe(1);

  // ArrowRight from the end of the line above, and ArrowLeft from the
  // start of the line below.
  await select(page, 5);
  await press(page, "ArrowRight");
  expect((await selection(page)).head).toBe(lineStart(doc, 1));
  expect(await page.locator(BLOCK).count()).toBe(0);
  await select(page, lineStart(doc, 4));
  await press(page, "ArrowLeft");
  expect((await selection(page)).head).toBe(lineStart(doc, 4) - 1);
  expect(await page.locator(BLOCK).count()).toBe(0);

  // With Shift, the selection reaches into it.
  await select(page, 2);
  await press(page, "Shift+ArrowDown");
  expect(await selection(page)).toMatchObject({ anchor: 2, head: lineStart(doc, 1) + 2 });
  expect(await page.locator(BLOCK).count()).toBe(0);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a block in a quote or a list item is drawn inside it, on its first line, and a click and the arrow keys make it its source", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = [
    "> quoted text",
    ">",
    '> <div align="center">',
    ">   in a <b>quote</b>",
    "> </div>",
    "",
    "- an item",
    "",
    "  <table>",
    "    <tr><td>in a list</td></tr>",
    "  </table>",
    "",
    "1. <p>after a <i>number</i></p>",
    "",
    "> > <details><summary>deep</summary>twice quoted</details>",
    "",
    "end",
  ].join("\n");
  await mount(page, doc);
  expect(await blocks(page)).toEqual([
    { children: ["div"], text: "in a quote", inLine: true },
    { children: ["table"], text: "in a list", inLine: true },
    { children: ["p"], text: "after a number", inLine: true },
    { children: ["details"], text: "deeptwice quoted", inLine: true },
  ]);
  // Each in its container's line, after what is drawn before it there.
  const lines = await page.locator(LINE).evaluateAll((els) =>
    els.map((el) => ({
      text: [...el.childNodes]
        .filter((node) => !(node instanceof Element && node.matches(".cm-lp-html")))
        .map((node) => node.textContent)
        .join(""),
      // A deeper quote's line has the shallower levels' classes too.
      quote: [...el.classList].filter((name) => name.startsWith("cm-lp-quote")).sort().pop() ?? null,
      block: el.querySelector(".cm-lp-html") !== null,
    })),
  );
  expect(lines).toEqual([
    { text: "quoted text", quote: "cm-lp-quote-1", block: false },
    { text: "", quote: "cm-lp-quote-1", block: false },
    { text: "", quote: "cm-lp-quote-1", block: true },
    { text: "", quote: null, block: false },
    { text: "• an item", quote: null, block: false },
    { text: "", quote: null, block: false },
    { text: "  ", quote: null, block: true },
    { text: "", quote: null, block: false },
    { text: "1. ", quote: null, block: true },
    { text: "", quote: null, block: false },
    { text: "", quote: "cm-lp-quote-2", block: true },
    { text: "", quote: null, block: false },
    { text: "end", quote: null, block: false },
  ]);
  // Its text is its own: no `>` and no indentation of the container's.
  expect((await blockDecorations(page)).map(([from, to, block, text]) => [from, to, block, text])).toEqual([
    [doc.indexOf("<div"), lineStart(doc, 5) - 1, false, '<div align="center">\n  in a <b>quote</b>\n</div>'],
    [doc.indexOf("<table"), lineStart(doc, 11) - 1, false, "<table>\n  <tr><td>in a list</td></tr>\n</table>"],
    [doc.indexOf("<p>"), lineStart(doc, 13) - 1, false, "<p>after a <i>number</i></p>"],
    [doc.indexOf("<details"), lineStart(doc, 15) - 1, false, "<details><summary>deep</summary>twice quoted</details>"],
  ]);

  // A click on its text: the caret there, and its lines as typed, with
  // the quote's marks hidden off the caret's line as they are anywhere.
  await clickText(page, "quote", 1);
  const { head } = await selection(page);
  expect(head).toBeGreaterThanOrEqual(doc.indexOf("quote</b>") + 1);
  expect(head).toBeLessThanOrEqual(doc.indexOf("quote</b>") + 4);
  expect((await texts(page)).slice(2, 5)).toEqual([
    '<div align="center">',
    ">   in a <b>quote</b>",
    "</div>",
  ]);
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["table", "p", "details"]);

  // The arrow keys: down into the list's table, and up into it.
  await select(page, doc.indexOf("an item") + 1);
  await press(page, "ArrowDown");
  await press(page, "ArrowDown");
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["div", "p", "details"]);
  expect((await selection(page)).head).toBeGreaterThanOrEqual(lineStart(doc, 8));
  expect((await selection(page)).head).toBeLessThanOrEqual(lineStart(doc, 9) - 1);
  await select(page, doc.indexOf("1. <p>") - 1);
  expect(await page.locator(BLOCK).count()).toBe(4);
  await press(page, "ArrowUp");
  expect((await blocks(page)).map((b) => b.children[0])).toEqual(["div", "p", "details"]);
  expect((await selection(page)).head).toBeGreaterThanOrEqual(lineStart(doc, 10));
  expect((await selection(page)).head).toBeLessThanOrEqual(lineStart(doc, 11) - 1);

  await select(page, doc.length);
  expect(await page.locator(BLOCK).count()).toBe(4);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

/** The README pattern: a `details` around Markdown. */
const DETAILS = [
  "Before.",
  "",
  "<details>",
  "<summary>More <b>detail</b></summary>",
  "",
  "A paragraph of **Markdown**, and a list:",
  "",
  "- one",
  "- two",
  "",
  "</details>",
  "",
  "<details open>",
  "  <summary>All in one block</summary>",
  "  Its text.",
  "</details>",
  "",
  "end",
].join("\n");

test("the README details pattern: the summary drawn open with its marker, the Markdown after it as Markdown, and the end tag's line hidden and small", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, DETAILS);
  const drawn = await page.locator(`${BLOCK} details`).evaluateAll((els) =>
    els.map((el) => {
      const summary = el.querySelector("summary");
      return {
        open: el.hasAttribute("open") && (el as HTMLDetailsElement).open,
        summary: summary?.textContent,
        display: summary ? getComputedStyle(summary).display : null,
        marker: summary ? getComputedStyle(summary).listStyleType : null,
        tabIndex: summary?.tabIndex,
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
        shown: [...el.childNodes]
          .filter((node) => node.nodeType === 3 && (node.textContent ?? "").trim() !== "")
          .every((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect().height > 0;
          }),
      };
    }),
  );
  expect(drawn).toEqual([
    {
      open: true,
      summary: "More detail",
      display: "list-item",
      marker: "disclosure-open",
      tabIndex: -1,
      text: "More detail",
      shown: true,
    },
    {
      open: true,
      summary: "All in one block",
      display: "list-item",
      marker: "disclosure-open",
      tabIndex: -1,
      text: "All in one block Its text.",
      shown: true,
    },
  ]);
  // The Markdown between the two blocks is drawn as Markdown.
  expect(await texts(page)).toEqual([
    "Before.",
    "",
    "",
    "A paragraph of Markdown, and a list:",
    "",
    "• one",
    "• two",
    "",
    "",
    "",
    "",
    "end",
  ]);
  // The end tag's line: nothing shown, half a line tall.
  const heights = await page.locator(LINE).evaluateAll((els) =>
    els.map((el) => ({
      height: el.getBoundingClientRect().height,
      small: el.classList.contains("cm-lp-fence"),
    })),
  );
  expect(heights.map((line) => line.small)).toEqual([
    false, false, false, false, false, false, false, false, true, false, false, false,
  ]);
  expect(heights[8].height).toBeCloseTo(heights[0].height / 2, 0);

  // The caret on it: the end tag as typed, at full height.
  await select(page, DETAILS.indexOf("</details>") + 2);
  expect((await texts(page))[8]).toBe("</details>");
  const on = await page.locator(LINE).nth(8).evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    small: el.classList.contains("cm-lp-fence"),
  }));
  expect(on).toEqual({ height: heights[0].height, small: false });
  // A click on the small line puts the caret on it.
  await select(page, DETAILS.length);
  const small = await page.locator(`${LINE}.cm-lp-fence`).boundingBox();
  if (!small) throw new Error("no small line");
  await page.mouse.click(small.x + 40, small.y + small.height / 2);
  await rendered(page);
  const { head } = await selection(page);
  expect(head).toBeGreaterThanOrEqual(DETAILS.indexOf("</details>"));
  expect(head).toBeLessThanOrEqual(DETAILS.indexOf("</details>") + 10);
  expect(await getMarkdown(page)).toBe(DETAILS);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a details never closes: a click on its summary puts the caret in its source, and a summary's own action does nothing", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await mount(page, DETAILS);
  // The mouse: the caret goes into the summary's source.
  await clickText(page, "All in one");
  const { head } = await selection(page);
  expect(head).toBeGreaterThanOrEqual(DETAILS.indexOf("All in one") + 3);
  expect(head).toBeLessThanOrEqual(DETAILS.indexOf("All in one") + 7);
  expect(await page.locator(`${BLOCK} details`).count()).toBe(1);

  // A summary's own action, as the keyboard takes it (Enter or Space on a
  // focused summary is a click on it), and a script's: still open.
  await select(page, DETAILS.length);
  const states = await page.locator(`${BLOCK} details`).evaluateAll(async (els) => {
    const out: boolean[] = [];
    for (const el of els) {
      const details = el as HTMLDetailsElement;
      details.querySelector("summary")?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
      out.push(details.open);
      // Closed by other means: opened again.
      details.open = false;
      await new Promise((resolve) => setTimeout(resolve, 50));
      out.push(details.open);
    }
    return out;
  });
  expect(states).toEqual([true, true, true, true]);
  await rendered(page);
  expect(await page.locator(`${BLOCK} details`).count()).toBe(2);
  // Tab from the editor doesn't stop at a summary.
  await select(page, 0);
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => {
      const root = document.querySelector("#host")?.firstElementChild?.shadowRoot;
      return root?.activeElement?.localName ?? null;
    }),
  ).not.toBe("summary");
  expect(await getMarkdown(page)).toBe(DETAILS);
  expect(errors).toEqual([]);
});

test("a block that draws nothing to see stays its source, and a block of end tags only is hidden with its lines small", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const sources = [
    "<div></div>",
    "<br>",
    "<p>   </p>",
    "<table><tr><td></td></tr></table>",
    "<script>\nalert(1)\n</script>",
    "<!-- a comment -->",
    '<iframe src="https://example.com/"></iframe>',
    "<style>\np { color: red }\n</style>",
    "<foo>\nunknown\n</foo>",
    '<form action="https://example.com/"><input name="q"><button>Go</button></form>',
    "<?php echo 1 ?>",
  ];
  const doc = [...sources, "<table>\n<tr><td>cell", "</td></tr>\n</table>", "end"].join("\n\n");
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await mount(page, doc);
  // One block is drawn: the table left open, which has text.
  expect(await blocks(page)).toEqual([{ children: ["table"], text: "cell", inLine: false }]);
  const shown = await texts(page);
  const expected = sources.flatMap((source) => [...source.split("\n"), ""]);
  expect(shown.slice(0, expected.length)).toEqual(expected);
  // The end tags' two lines: hidden, and small.
  const tail = await page.locator(LINE).evaluateAll((els) =>
    els.slice(-5).map((el) => [el.textContent, el.classList.contains("cm-lp-fence")]),
  );
  expect(tail).toEqual([["", false], ["", true], ["", true], ["", false], ["end", false]]);
  expect(await forbidden(page)).toEqual([]);
  expect(requested.filter((url) => url.includes("example.com"))).toEqual([]);

  // With the caret in the end tags' block, both its lines show.
  await select(page, doc.lastIndexOf("</td></tr>") + 1);
  expect((await texts(page)).slice(-4)).toEqual(["</td></tr>", "</table>", "", "end"]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("what a drawn block holds from outside the allowlist is drawn as its source's text, and makes no element", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  const doc = [
    "<div onclick=\"alert(1)\" style=\"position:fixed\" class=\"x\" id=\"y\">",
    "  <script>alert(2)</script>",
    "  <b onmouseover=\"alert(3)\">kept</b>",
    '  <iframe src="https://example.com/frame"></iframe>',
    '  <a href="javascript:alert(4)">not a link</a>',
    '  <img src="http://example.com/a.png" onerror="alert(5)" alt="Refused">',
    "  <input value=\"typed\"> <unknown>tag</unknown>",
    "</div>",
    "",
    "end",
  ].join("\n");
  await mount(page, doc);
  const [block] = await blocks(page);
  expect(block.children).toEqual(["div"]);
  expect(block.text).toBe(
    '<script>alert(2)</script> kept <iframe src="https://example.com/frame"></iframe> not a link Refused <input value="typed"> <unknown>tag</unknown>',
  );
  const made = await page.locator(`${BLOCK} *`).evaluateAll((els) =>
    els.map((el) => [el.localName, ...Array.from(el.attributes, (a) => a.name)].join(" ")),
  );
  // The div, the bold, and the refused image's box: no link, whose
  // address isn't one.
  expect(made).toEqual(["div", "b", "span class"]);
  expect(await page.locator(`${BLOCK} .cm-lp-image-broken`).textContent()).toBe("Refused");
  expect(await forbidden(page)).toEqual([]);
  expect(requested.filter((url) => url.includes("example.com"))).toEqual([]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("typing in a block edits its source, and the block is drawn with the edit once the caret leaves; undo brings the text back", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = ["intro", "", "<div>", "  <p>text</p>", "</div>", "", "end"].join("\n");
  await mount(page, doc);
  await clickText(page, "text");
  await select(page, doc.indexOf("text") + 4);
  await page.keyboard.type(" and more");
  await rendered(page);
  expect(await page.locator(BLOCK).count()).toBe(0);
  const edited = doc.replace("<p>text</p>", "<p>text and more</p>");
  expect(await getMarkdown(page)).toBe(edited);
  await select(page, 0);
  expect(await blocks(page)).toEqual([{ children: ["div"], text: "text and more", inLine: false }]);

  // A blank line typed inside ends the block there, as CommonMark has it:
  // two blocks, the second of end tags only.
  await select(page, edited.indexOf("</div>") - 1);
  await press(page, "Enter");
  await select(page, 0);
  expect(await blocks(page)).toEqual([{ children: ["div"], text: "text and more", inLine: false }]);
  expect(await page.locator(`${LINE}.cm-lp-fence`).count()).toBe(1);

  // Undo, back to the first text.
  const steps = await page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    view.focus();
    return undoDepth(view.state);
  });
  for (let i = 0; i < steps; i++) await press(page, "Control+z");
  expect(await getMarkdown(page)).toBe(doc);
  await select(page, 0);
  expect(await blocks(page)).toEqual([{ children: ["div"], text: "text", inLine: false }]);
  expect(errors).toEqual([]);
});

test("after edits in and around HTML blocks, the blocks drawn are those a fresh state draws", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = [
    "intro",
    "",
    "<div>one</div>",
    "",
    "> <p>two</p>",
    "",
    "- item",
    "",
    "  <ul><li>three</li></ul>",
    "",
    "| a |",
    "| - |",
    "| 1 |",
    "",
    "<details>",
    "<summary>four</summary>",
    "</details>",
    "",
    "end",
    "",
    "tail",
  ].join("\n");
  await mount(page, doc);
  await parseAll(page);
  /** Edit through the view, then compare with a fresh mount of the result. */
  const edits: [from: number | string, remove: number, insert: string][] = [
    ["one", 3, "ONE"],
    ["<div>", 0, "```\n"],
    ["```\n", 4, ""],
    ["> <p>", 2, ""],
    ["<p>two", 0, "> "],
    ["  <ul>", 2, ""],
    ["<ul>", 0, "  "],
    ["</details>", 0, "\n"],
    ["<summary>", 0, "x <b>y</b>\n"],
    ["intro", 0, "<h2>new</h2>\n\n"],
    ["end", 3, "<p>last</p>"],
    ["| 1 |", 5, "| <b>1</b> |"],
  ];
  for (const [at, remove, insert] of edits) {
    const text = await getMarkdown(page);
    const from = typeof at === "number" ? at : text.indexOf(at);
    expect(from, String(at)).toBeGreaterThanOrEqual(0);
    await page.evaluate(
      async ({ from, remove, insert }) => {
        const { view } = await window.harness.codeMirror();
        view.dispatch({ changes: { from, to: from + remove, insert } });
        // The caret on the last line, which no edit here touches, as the
        // fresh editor's is.
        view.dispatch({ selection: { anchor: view.state.doc.length } });
        await window.harness.parseAll();
        await window.harness.rendered();
      },
      { from, remove, insert },
    );
    const after = await blockDecorations(page);
    const now = await getMarkdown(page);
    // A fresh state for the same text, in a second editor.
    const fresh = await page.evaluate(async (markdown) => {
      window.harness.open("fresh", markdown);
      const { view, EditorView } = await window.harness.codeMirrorOf("fresh");
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      await window.harness.editor("fresh").parseAll();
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
      window.harness.close("fresh");
      return found;
    }, now);
    // Both carets are on the last line, where no block is: so each draws
    // every block it has found.
    expect(after, `after ${JSON.stringify([at, remove, insert])}`).toEqual(fresh);
  }
  expect(errors).toEqual([]);
});

test("a block the parser hasn't reached is its source until it does, and one far from the caret is found without reading the blocks between", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = await openHarness(page);
  const filler = Array.from({ length: 6_000 }, (_, i) => `Paragraph ${i} of filler text.\n`).join("\n");
  const doc = `${filler}\n<div>far <b>away</b></div>\n\nend`;
  await mount(page, doc, 0);
  expect(await blockDecorations(page)).toEqual([]);
  await parseAll(page);
  const at = doc.indexOf("<div>far");
  expect(await blockDecorations(page)).toEqual([
    [at, at + "<div>far <b>away</b></div>".length, true, "<div>far <b>away</b></div>"],
  ]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});
