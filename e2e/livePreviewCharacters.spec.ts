import { expect, type Page, test } from "@playwright/test";

import { MAX_LINE_PIECES } from "../src/editor/limits.ts";

// Character references in live preview
// (src/editor/livePreview/characters.ts). Off the lines being edited, a
// reference CommonMark reads is drawn as the character it stands for, as
// GitHub and the export show it; on a line being edited, and in code, it
// shows as typed, and so does anything CommonMark doesn't read as one. The
// document's text never changes. Each case is checked with the caret on
// "Intro", after parseAll() and rendered(), and then with the caret on the
// case's own line.

const LINE = ".cm-content .cm-line";
const TABLE = ".cm-content .cm-lp-table";
const CHARACTER = ".cm-lp-character";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** Mount `markdown` with the caret at its start, and parse all of it. */
async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.parseAll();
    await window.harness.rendered();
  }, markdown);
}

const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());

/** Put the caret at `at`, with the editor focused. */
const caretAt = (page: Page, at: number) =>
  page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: at } });
    view.focus();
    await window.harness.rendered();
  }, at);

/** The main selection's head. */
const head = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    return view.state.selection.main.head;
  });

/** Each drawn line's text, as shown. */
const texts = (page: Page) => page.locator(LINE).allTextContents();

/** Line `n`'s drawn references' text. */
const drawnIn = (page: Page, n: number) =>
  page.locator(LINE).nth(n).locator(CHARACTER).allTextContents();

interface Case {
  /** One paragraph's markdown, on one line. */
  source: string;
  /** What it shows off the lines being edited. */
  drawn: string;
  /** The characters drawn for references in it, in order. */
  characters: string[];
}

// Common references, each in a paragraph of its own.
const REFERENCES: Case[] = [
  { source: "a&nbsp;b", drawn: "a b", characters: [" "] },
  { source: "Tom &amp; Jerry", drawn: "Tom & Jerry", characters: ["&"] },
  { source: "&lt;b&gt;", drawn: "<b>", characters: ["<", ">"] },
  { source: "&copy; 2026", drawn: "© 2026", characters: ["©"] },
  { source: "&#169; decimal", drawn: "© decimal", characters: ["©"] },
  { source: "&#xA9; and &#Xa9; hex", drawn: "© and © hex", characters: ["©", "©"] },
  { source: "zero &#0; is U+FFFD", drawn: "zero � is U+FFFD", characters: ["�"] },
  { source: "&foo; isn't one", drawn: "&foo; isn't one", characters: [] },
];

// What the parser makes an Entity node of and CommonMark doesn't read as
// a reference stays as typed; a number that names no character is
// U+FFFD. commonmark.js 0.31.2's HTML for each is beside it.
const EDGES: Case[] = [
  // `&amp;#12345678;`: eight digits.
  { source: "&#12345678; eight", drawn: "&#12345678; eight", characters: [] },
  // `&amp;#x1234567;`: seven hex digits.
  { source: "&#x1234567; seven", drawn: "&#x1234567; seven", characters: [] },
  // `&amp;ampx;` and `&amp;notit;`: a name's start isn't a name.
  { source: "&ampx; &notit;", drawn: "&ampx; &notit;", characters: [] },
  // `&amp;a_b;` and `&amp;1a;`.
  { source: "&a_b; &1a;", drawn: "&a_b; &1a;", characters: [] },
  // A surrogate, and past U+10FFFF: `� �`.
  { source: "&#xD800; &#x110000;", drawn: "� �", characters: ["�", "�"] },
  // Two code points: `&NotEqualTilde;` is U+2242 U+0338.
  { source: "&NotEqualTilde;", drawn: "≂̸", characters: ["≂̸"] },
  // `&#10;` is a line break, which a page shows as a space.
  { source: "a&#10;b", drawn: "a b", characters: [" "] },
];

/** "Intro", then each case's source, each after a blank line. */
const documentOf = (cases: readonly Case[]) =>
  ["Intro", ...cases.map((c) => c.source)].join("\n\n") + "\n";

for (const [name, cases] of [
  ["common references", REFERENCES],
  ["what CommonMark doesn't read as a reference", EDGES],
] as const)
  test(`${name}: drawn as their characters off the caret's line, as typed on it`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const markdown = documentOf(cases);
    await mount(page, markdown);

    // Off the caret's line. Line 2n is case n - 1's, after a blank line.
    const shown = await texts(page);
    for (const [i, c] of cases.entries()) {
      expect(shown[2 * i + 2], c.source).toBe(c.drawn);
      expect(await drawnIn(page, 2 * i + 2), c.source).toEqual(c.characters);
    }

    // On it: as typed, and the others still drawn.
    let at = "Intro\n\n".length;
    for (const [i, c] of cases.entries()) {
      await caretAt(page, at);
      const now = await texts(page);
      expect(now[2 * i + 2], c.source).toBe(c.source);
      expect(await drawnIn(page, 2 * i + 2), c.source).toEqual([]);
      for (const [j, other] of cases.entries())
        if (j !== i) expect(now[2 * j + 2], `${other.source}, caret on ${c.source}`).toBe(other.drawn);
      at += c.source.length + 2;
    }
    expect(await getMarkdown(page)).toBe(markdown);
    expect(errors).toEqual([]);
  });

test("&nbsp; is drawn as a space that doesn't break, with no mark", async ({ page }) => {
  const errors = await openHarness(page);
  await mount(page, "Intro\n\na&nbsp;b and a b\n");
  const drawn = page.locator(LINE).nth(2).locator(CHARACTER);
  await expect(drawn).toHaveCount(1);
  const look = await drawn.evaluate((el) => {
    const line = el.closest(".cm-line")!;
    // A plain space on the same line, after "and a".
    const text = [...line.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).pop()!;
    const at = text.textContent!.indexOf(" b");
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 1);
    return {
      text: el.textContent,
      children: el.children.length,
      width: el.getBoundingClientRect().width,
      space: range.getBoundingClientRect().width,
      background: getComputedStyle(el).backgroundColor,
      border: getComputedStyle(el).borderStyle,
    };
  });
  expect(look.text).toBe(" ");
  expect(look.children).toBe(0);
  // As wide as a space: WebKit gives a range's box in whole pixels.
  expect(Math.abs(look.width - look.space)).toBeLessThan(1);
  expect(look.background).toBe("rgba(0, 0, 0, 0)");
  expect(look.border).toBe("none");
  expect(errors).toEqual([]);
});

test("in code it stays as typed; in a heading, a link's text and a table's cell it is drawn, and a link's destination keeps its meaning", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const markdown = [
    "Intro",
    "",
    "Code `&amp;` and `a &copy; b` here",
    "",
    "    &copy; indented",
    "",
    "```",
    "&lt;fenced&gt;",
    "```",
    "",
    "# Tom &amp; Jerry",
    "",
    "[A &amp; B](https://example.com/?a=1&amp;b=2)",
    "",
    "| Name &amp; role | Sign |",
    "|---|---|",
    "| &lt;b&gt; | &copy; `&amp;` |",
    "",
  ].join("\n");
  await mount(page, markdown);

  const shown = await texts(page);
  expect(shown[2]).toBe("Code &amp; and a &copy; b here");
  expect(shown[4]).toBe("    &copy; indented");
  expect(shown).toContain("&lt;fenced&gt;");
  expect(shown).toContain("Tom & Jerry");
  expect(shown).toContain("A & B");
  for (const n of [2, 4]) expect(await drawnIn(page, n)).toEqual([]);

  // The heading's and the link's are drawn, with what they're in.
  const heading = page.locator(`${LINE}.cm-lp-h1`);
  await expect(heading).toHaveText("Tom & Jerry");
  await expect(heading.locator(CHARACTER)).toHaveText("&");
  const link = page.locator(".cm-content .cm-lp-link");
  await expect(link).toHaveText("A & B");
  await expect(link.locator(CHARACTER)).toHaveText("&");
  // The destination is CommonMark's: its reference decoded, as before.
  await expect(link).toHaveAttribute("data-md-link", "https://example.com/?a=1&b=2");

  // The table's cells, but for the code span in the last.
  const table = page.locator(TABLE);
  await expect(table.locator("th")).toHaveText(["Name & role", "Sign"]);
  await expect(table.locator("td")).toHaveText(["<b>", "© &amp;"]);
  await expect(table.locator(CHARACTER)).toHaveText(["&", "<", ">", "©"]);

  // With the caret on the table's first line, the table is its markdown:
  // that line as typed, and its other lines drawn by the rule for lines
  // (tables.ts), so their references are drawn and the code's backticks
  // hidden. With the caret on the last, that one is as typed.
  await caretAt(page, markdown.indexOf("| Name"));
  await expect(page.locator(TABLE)).toHaveCount(0);
  let typed = await texts(page);
  expect(typed).toContain("| Name &amp; role | Sign |");
  expect(typed).toContain("| <b> | © &amp; |");
  await caretAt(page, markdown.indexOf("| &lt;b"));
  typed = await texts(page);
  expect(typed).toContain("| Name & role | Sign |");
  expect(typed).toContain("| &lt;b&gt; | &copy; `&amp;` |");
  // The heading on its line: as typed.
  await caretAt(page, markdown.indexOf("# Tom"));
  await expect(page.locator(`${LINE}.cm-lp-h1`)).toHaveText("# Tom &amp; Jerry");
  expect(await getMarkdown(page)).toBe(markdown);
  expect(errors).toEqual([]);
});

// Each drawn reference takes the faces of what it is in, as the text
// beside it has them: the highlighter's marks are by token, so none is
// around it (characters.ts, "How it looks").
const FACES: [name: string, source: string, before: string][] = [
  ["bold", "**Tom &amp; Jerry**", "Tom "],
  ["italic", "_Tom &amp; Jerry_", "Tom "],
  ["bold italic", "***Tom &amp; Jerry***", "Tom "],
  ["struck through", "~~Tom &amp; Jerry~~", "Tom "],
  ["a heading 1", "# Tom &amp; Jerry", "Tom "],
  ["a heading 2", "## Tom &amp; Jerry", "Tom "],
  ["a heading 3", "### Tom &amp; Jerry", "Tom "],
  ["a setext heading 2", "Tom &amp; Jerry\n---", "Tom "],
  ["a link's text", "[Tom &amp; Jerry](/u)", "Tom "],
  ["bold in a link in a heading", "## [**Tom &amp; Jerry**](/u)", "Tom "],
  ["an allowed HTML element", "<b>Tom &amp; Jerry</b>", "Tom "],
  ["plain text", "Tom &amp; Jerry", "Tom "],
];

interface Look {
  /** The text just before the reference, in its line or cell. */
  before: string | null;
  text: Record<string, string>;
  drawn: Record<string, string>;
  textStruck: boolean;
  drawnStruck: boolean;
}

/** How each drawn reference looks, and the text just before it. */
const looks = (page: Page): Promise<Look[]> =>
  page.locator(CHARACTER).evaluateAll((els) =>
    els.map((el) => {
      const box = el.closest(".cm-line, th, td")!;
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let before: Text | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (el.contains(node)) break;
        before = node as Text;
      }
      const face = (e: Element) => {
        const s = getComputedStyle(e);
        return {
          fontWeight: s.fontWeight,
          fontStyle: s.fontStyle,
          fontSize: s.fontSize,
          color: s.color,
        };
      };
      // A line-through drawn by an element around the text reaches it
      // without being its own computed value; the reference's is its own.
      const struck = (e: Element | null): boolean =>
        !!e &&
        e !== box &&
        (getComputedStyle(e).textDecorationLine.includes("line-through") || struck(e.parentElement));
      return {
        before: before?.data ?? null,
        text: face(before!.parentElement!),
        drawn: face(el),
        textStruck: struck(before!.parentElement),
        drawnStruck: struck(el),
      };
    }),
  );

function expectLooks(found: Look[], expected: readonly (readonly [name: string, before: string])[]) {
  expect(found).toHaveLength(expected.length);
  for (const [i, [name, before]] of expected.entries()) {
    // A drawn cell's text keeps the spaces after its `|`.
    expect(found[i].before?.trim(), name).toBe(before.trim());
    expect(found[i].drawn, name).toEqual(found[i].text);
    expect(found[i].drawnStruck, name).toBe(found[i].textStruck);
  }
}

// A table: drawn, and as markdown with the caret on its body row, where
// the highlighter has the header row as a heading.
const TABLE_MARKDOWN = [
  "Intro",
  "",
  "| Name &amp; role | **Sign &amp; date** |",
  "|---|---|",
  "| Tom &amp; Jerry | ~~x &amp; y~~ |",
  "",
].join("\n");
const TABLE_LOOKS = [
  ["the header's cell", "Name "],
  ["bold in the header's cell", "Sign "],
  ["a body cell", "Tom "],
  ["struck through in a body cell", "x "],
] as const;

for (const theme of ["light", "dark"] as const) {
  test(`a drawn reference looks as the text beside it does, in the ${theme} theme`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate((theme) => window.harness.setTheme(theme), theme);
    const markdown = ["Intro", ...FACES.map(([, source]) => source)].join("\n\n") + "\n";
    await mount(page, markdown);
    expectLooks(
      await looks(page),
      FACES.map(([name, , before]) => [name, before] as const),
    );
    expect(errors).toEqual([]);
  });

  test(`a drawn reference in a table looks as the text beside it does, drawn and as markdown, in the ${theme} theme`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate((theme) => window.harness.setTheme(theme), theme);
    await mount(page, TABLE_MARKDOWN);
    await expect(page.locator(TABLE)).toHaveCount(1);
    expectLooks(await looks(page), TABLE_LOOKS);

    // The caret on the body row: the header row's line is drawn by the
    // rule for lines, as a heading.
    await caretAt(page, TABLE_MARKDOWN.indexOf("| Tom"));
    await expect(page.locator(TABLE)).toHaveCount(0);
    expectLooks(await looks(page), TABLE_LOOKS.slice(0, 2));
    expect(errors).toEqual([]);
  });
}

test("a click on a drawn reference puts the caret at it, and its line shows it as typed", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const markdown = "Intro\n\nSee &copy; here\n";
  await mount(page, markdown);
  const from = markdown.indexOf("&copy;");
  await page.locator(CHARACTER).click();
  await page.evaluate(() => window.harness.rendered());
  await expect(page.locator(LINE).nth(2)).toHaveText("See &copy; here");
  expect([from, from + "&copy;".length]).toContain(await head(page));
  expect(errors).toEqual([]);
});

test("find, copy and undo see the references as typed", async ({ page }) => {
  const errors = await openHarness(page);
  const markdown = "Intro\n\nTom &amp; Jerry\n\nRock &amp; roll &copy;\n";
  await mount(page, markdown);
  await expect(page.locator(CHARACTER)).toHaveText(["&", "&", "©"]);

  // Find counts the text as typed: the drawn character isn't in it.
  await page.evaluate(() => window.harness.find("find"));
  const field = page.locator(".md-find").getByRole("textbox", { name: "Find", exact: true });
  const counter = page.locator(".md-find .md-find-count");
  await field.fill("&amp;");
  await expect(counter).toHaveText("? of 2");
  await field.fill("©");
  await expect(counter).toHaveText("No results");
  await page.keyboard.press("Escape");

  // Copy gives the markdown.
  const copied = await page.evaluate(async (to) => {
    const { view } = await window.harness.codeMirror();
    view.focus();
    view.dispatch({ selection: { anchor: 7, head: to } });
    let text: string | undefined;
    const take = (e: ClipboardEvent) => {
      text = e.clipboardData?.getData("text/plain");
    };
    window.addEventListener("copy", take);
    document.execCommand("copy");
    window.removeEventListener("copy", take);
    return text;
  }, markdown.length - 1);
  expect(copied).toBe("Tom &amp; Jerry\n\nRock &amp; roll &copy;");

  // Typing on "Intro" and undoing it leaves the references as they were,
  // drawn.
  await caretAt(page, 5);
  await page.keyboard.type("!");
  expect(await getMarkdown(page)).toBe(markdown.replace("Intro", "Intro!"));
  await page.keyboard.press("ControlOrMeta+z");
  await page.evaluate(() => window.harness.rendered());
  expect(await getMarkdown(page)).toBe(markdown);
  await expect(page.locator(CHARACTER)).toHaveText(["&", "&", "©"]);
  expect(errors).toEqual([]);
});

// "Pieces to draw" (livePreview/index.ts; limits.ts, MAX_LINE_PIECES):
// each drawn reference is one piece. An autolink in `<>` is four: its
// `<` and `>` hidden, its link and its text. So a line of `autolinks`
// of them and `MAX_LINE_PIECES - 4 * autolinks` references is drawn, and
// with one reference more, all of it shows as typed.
test("each drawn reference counts toward the pieces a line may draw: one over, the line shows as typed", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const autolinks = 400;
  const lineOf = (references: number) =>
    `${"<ab:c> ".repeat(autolinks)}${"&lt;".repeat(references)}`;
  const within = MAX_LINE_PIECES - 4 * autolinks;

  for (const [references, drawn] of [
    [within, true],
    [within + 1, false],
  ] as const) {
    const line = lineOf(references);
    await mount(page, `Intro\n\n${line}\n`);
    const shown = page.locator(LINE).nth(2);
    await expect(shown.locator(CHARACTER)).toHaveCount(drawn ? references : 0);
    await expect(shown.locator(".cm-lp-link")).toHaveCount(drawn ? autolinks : 0);
    if (!drawn) await expect(shown).toHaveText(line);
    expect(await getMarkdown(page)).toBe(`Intro\n\n${line}\n`);
  }
  expect(errors).toEqual([]);
});
