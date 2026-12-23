import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Live preview of lists, task lists and blockquotes in the CodeMirror engine
// (src/editor/livePreview/blocks.ts). Off the lines being edited, a bullet
// list's marker is drawn as a bullet, a task's `[ ]` or `[x]` as a checkbox,
// and a quote's `>`s are hidden behind a rule per level; ordered lists keep
// their numbers. Rendering never changes the document; a click on a checkbox
// toggles its task, as an edit.

const ROOT = resolve(import.meta.dirname, "..");
const LINE = ".cm-content .cm-line";
const BOX = "input.cm-lp-task";

const corpus = (name: string) =>
  readFileSync(join(ROOT, "bench", "corpus", name), "utf8");

/** bench/feature.md from the heading `from` up to the next `## ` heading. */
function featureSection(from: string): string {
  const lines = readFileSync(join(ROOT, "bench", "feature.md"), "utf8").split("\n");
  const start = lines.indexOf(from);
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  expect(start).toBeGreaterThanOrEqual(0);
  return `${lines.slice(start, end).join("\n")}`;
}

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

async function mount(page: Page, markdown: string) {
  await page.evaluate(async (md) => {
    window.harness.mount(md);
    await window.harness.rendered();
  }, markdown);
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/**
 * Each drawn line: its text as shown, with a checkbox written ☐ or ☑ as it
 * is ticked; its height; its quote level, from its live preview class; and
 * whether it is a blank line drawn as the gap between blocks.
 */
const lines = (page: Page) =>
  page.locator(LINE).evaluateAll((els) =>
    els.map((el) => {
      const text = (node: Node): string =>
        node instanceof HTMLInputElement
          ? node.checked
            ? "☑"
            : "☐"
          : node.nodeType === Node.TEXT_NODE
            ? (node as Text).data
            : [...node.childNodes].map(text).join("");
      const level = [...el.classList]
        .map((c) => /^cm-lp-quote-(\d+)$/.exec(c)?.[1])
        .filter(Boolean)
        .map(Number);
      return {
        text: text(el),
        height: el.getBoundingClientRect().height,
        quote: Math.max(0, ...level),
        gap: [...el.classList].some((c) => c.startsWith("cm-lp-gap-")),
      };
    }),
  );
const texts = async (page: Page) => (await lines(page)).map((l) => l.text);

/** Click line `n` (0-based), with Shift to extend the selection. */
async function clickLine(page: Page, n: number, shift = false) {
  await page
    .locator(LINE)
    .nth(n)
    .click(shift ? { modifiers: ["Shift"] } : undefined);
  await rendered(page);
}

/** The main selection, and whether the editor has focus. */
const selection = (page: Page) =>
  page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const { anchor, head } = view.state.selection.main;
    return { anchor, head, focus: view.hasFocus };
  });

interface Doc {
  name: string;
  markdown: string;
  /** Each line as drawn off the lines being edited. */
  drawn: string[];
  /** Each line's quote level, if any line has one. */
  quotes?: number[];
}

const DOCS: Doc[] = [
  {
    name: "bench/corpus/03-lists-unordered-nested.md",
    markdown: corpus("03-lists-unordered-nested.md"),
    drawn: [
      "Nested unordered lists",
      "",
      "• level one",
      "  • level two",
      "    • level three",
      "      • level four",
      "• back to level one",
      "",
      "A loose list:",
      "",
      "• first item",
      "",
      "• second item",
      "",
      "  A second paragraph inside the second item.",
      "",
      "• third item",
      "",
    ],
  },
  {
    name: "bench/corpus/04-lists-ordered-nested.md",
    markdown: corpus("04-lists-ordered-nested.md"),
    drawn: [
      "Nested ordered lists",
      "",
      "1. first",
      "   1. first nested",
      "   2. second nested",
      "2. second",
      "3. third",
      "",
      "A list that does not start at 1:",
      "",
      "5. five",
      "6. six",
      "7. seven",
      "",
      "A list using ) as the delimiter:",
      "",
      "1) one",
      "2) two",
      "",
    ],
  },
  {
    name: "bench/corpus/05-lists-mixed-nested.md",
    markdown: corpus("05-lists-mixed-nested.md"),
    drawn: [
      "Mixed ordered and unordered lists",
      "",
      "1. ordered one",
      "   • unordered child",
      "   • another unordered child",
      "     1. ordered grandchild",
      "     2. another ordered grandchild",
      "2. ordered two",
      "",
      "• unordered one",
      "  1. ordered child",
      "  2. another ordered child",
      "     • unordered grandchild",
      "• unordered two",
      "",
      "A task list nested under an ordered item:",
      "",
      "1. parent",
      "   ☐not done",
      "   ☑done",
      "",
    ],
  },
  {
    name: "bench/feature.md, section 3 (lists)",
    markdown: featureSection("## 3. Lists"),
    drawn: [
      "3. Lists",
      "",
      "Nested unordered",
      "",
      "• Top level item",
      "  • Second level",
      "    • Third level",
      "      • Fourth level",
      "  • Back to second level",
      "• Another top level item",
      "",
      "Nested ordered",
      "",
      "1. First",
      "   1. First nested",
      "   2. Second nested",
      "      1. Third level",
      "2. Second",
      "3. Third",
      "",
      "Mixed, with a task list",
      "",
      "1. An ordered parent",
      "   • An unordered child",
      "   • Another unordered child",
      "2. A second ordered parent",
      "   ☑A completed task",
      "   ☐An incomplete task",
      "   ☐Another incomplete task",
      "",
      "A loose list",
      "",
      "• A loose item, with a blank line between items.",
      "",
      "• A second loose item.",
      "",
      "  A second paragraph inside the item, to show item-level spacing.",
      "",
    ],
  },
  {
    name: "bench/feature.md, section 9 (block quotes)",
    markdown: featureSection("## 9. Block quotes"),
    drawn: [
      "9. Block quotes",
      "",
      "A single-line block quote.",
      "",
      "A multi-line block quote that continues",
      "across several source lines, with emphasis",
      "and inline code inside it.",
      "",
      "And a nested block quote inside the first.",
      "",
    ],
    quotes: [0, 0, 1, 0, 1, 1, 1, 1, 2, 0],
  },
  {
    // Lists and inline formatting inside quotes, a task in an ordered list
    // inside one, a quote inside a list item, a lazy continuation line, a
    // tab after `>`, and `*` and `+` bullets.
    name: "lists inside quotes and quotes inside lists",
    markdown:
      "Intro\n\n> - a *bullet* in a quote\n>   1. an **ordered** child\n>   2. [x] a task in it\n>\n" +
      ">\tTabbed `quote`\n> > - nested\nlazy line\n\n* star\n  > quoted in an item\n+ plus\n",
    drawn: [
      "Intro",
      "",
      "• a bullet in a quote",
      "  1. an ordered child",
      "  2. ☑a task in it",
      "",
      "Tabbed quote",
      "• nested",
      "lazy line",
      "",
      "• star",
      "  quoted in an item",
      "• plus",
      "",
    ],
    quotes: [0, 0, 1, 1, 1, 1, 1, 2, 2, 0, 0, 1, 0, 0],
  },
];

for (const d of DOCS)
  test(`${d.name}: list and quote syntax drawn off the edited line and shown on it, line by line; the document unchanged`, async ({
    page,
  }) => {
    // Tall enough that every line is drawn, wherever the caret is.
    await page.setViewportSize({ width: 1280, height: 1600 });
    const errors = await openHarness(page);
    await mount(page, d.markdown);
    const source = d.markdown.split("\n");
    expect(d.drawn).toHaveLength(source.length);
    const shownOn = (n: number) => d.drawn.map((t, i) => (i === n ? source[i] : t));

    // The caret starts on line 0.
    const atMount = await lines(page);
    expect(atMount.map((l) => l.text)).toEqual(shownOn(0));
    if (d.quotes) expect(atMount.map((l) => l.quote)).toEqual(d.quotes);
    else expect(atMount.every((l) => l.quote === 0)).toBe(true);

    // The caret on each line in turn: that line shows its source, the rest
    // are drawn, and no line's height changes, but for a blank line between
    // blocks, drawn as its gap, which is a whole line with the caret on it
    // (gaps.ts). The caret starts on a line of text, which is never a gap.
    expect(atMount[0].gap).toBe(false);
    expect(atMount.some((l) => l.gap)).toBe(true);
    for (let n = 0; n < source.length; n++) {
      await clickLine(page, n);
      const now = await lines(page);
      expect(now.map((l) => l.text), `caret on line ${n}`).toEqual(shownOn(n));
      expect(now.map((l) => l.height), `caret on line ${n}`).toEqual(
        atMount.map((l, i) => (i === n && l.gap ? 28 : l.height)),
      );
      expect(now[n].gap, `caret on line ${n}`).toBe(false);
      expect(now.map((l) => l.quote)).toEqual(atMount.map((l) => l.quote));
    }

    // Rendering never edits the document.
    expect(await getMarkdown(page)).toBe(d.markdown);
    expect(await changes(page)).toBe(0);
    expect(errors).toEqual([]);
  });

test("a selection across lines shows the list, task and quote syntax on every line it touches", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n- one\n- [ ] two\n> three\n1. four\n\nEnd\n";
  await mount(page, doc);
  await clickLine(page, 0);
  expect((await texts(page)).slice(2, 6)).toEqual(["• one", "☐two", "three", "1. four"]);
  await clickLine(page, 3);
  await clickLine(page, 5, true);
  expect((await texts(page)).slice(2, 6)).toEqual(["• one", "- [ ] two", "> three", "1. four"]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

const MARKER_GREY = "rgb(107, 107, 107)";

/** Where `word` starts in line `n`, as drawn, from the line's left edge. */
const wordLeft = (page: Page, n: number, word: string) =>
  page
    .locator(LINE)
    .nth(n)
    .evaluate((line, word) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const i = (node as Text).data.indexOf(word);
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + word.length);
        return range.getBoundingClientRect().left - line.getBoundingClientRect().left;
      }
      throw new Error(`${word} isn't drawn in line ${n}`);
    }, word);

test("list markers are styled as markers on and off the edited line, and quote lines are ruled and indented by level", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // Blank lines between: `12.` can't start a list straight after a
  // paragraph line, the item's, so it would continue it (CommonMark 5.2).
  const doc = "Intro\n\n- bullet\n\n12. ordered\n\n> one\n> > two\n";
  await mount(page, doc);
  const style = () =>
    page.locator(LINE).evaluateAll((els) => {
      const colour = (sel: string, i: number) => {
        const el = els[i].querySelector(sel);
        return el ? getComputedStyle(el).color : null;
      };
      const quote = (i: number) => {
        const s = getComputedStyle(els[i]);
        return { padding: s.paddingLeft, rules: s.backgroundImage.split("linear-gradient").length - 1 };
      };
      return {
        bullet: colour(".cm-lp-bullet", 2),
        dash: colour(".cm-lp-list-mark", 2),
        number: colour(".cm-lp-list-mark", 4),
        plain: quote(0),
        one: quote(6),
        two: quote(7),
      };
    });
  const off = await style();
  expect(off).toEqual({
    bullet: MARKER_GREY,
    dash: null,
    number: MARKER_GREY,
    plain: { padding: "10px", rules: 0 },
    one: { padding: "29px", rules: 1 },
    two: { padding: "48px", rules: 2 },
  });
  // The number is the text as typed.
  expect(await page.locator(LINE).nth(4).locator(".cm-lp-list-mark").textContent()).toBe("12.");
  // On the edited lines, the `-` is in the marker colour, and the quote
  // lines keep their rules and indent. In the text's font a bullet is wider
  // than the `-` it is drawn for, so the item's text moves left by the
  // difference as the `-` shows, and no further.
  const drawnAt = await wordLeft(page, 2, "bullet");
  // Measured outside the editor, in the line's font, so nothing of
  // CodeMirror's changes.
  const widths = await page.locator(LINE).nth(2).evaluate((line) => {
    const style = getComputedStyle(line);
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.fontFamily = style.fontFamily;
    probe.style.fontSize = style.fontSize;
    probe.style.whiteSpace = "pre";
    const width = (text: string) => {
      probe.textContent = text;
      return probe.getBoundingClientRect().width;
    };
    const out = { bullet: width("•"), dash: width("-") };
    probe.remove();
    return out;
  });
  await clickLine(page, 2);
  expect((await style()).dash).toBe(MARKER_GREY);
  expect(
    Math.abs(drawnAt - (await wordLeft(page, 2, "bullet")) - (widths.bullet - widths.dash)),
  ).toBeLessThan(0.5);
  await clickLine(page, 7);
  expect(await style()).toMatchObject({ one: off.one, two: off.two });
  expect((await texts(page))[7]).toBe("> > two");
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

test("clicking a task's checkbox toggles that task only, as one undo step, and leaves the caret where it was", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = corpus("05-lists-mixed-nested.md");
  const notDone = doc.replace("[ ] not done", "[x] not done");
  const both = notDone.replace("[x] done", "[ ] done");
  await mount(page, doc);
  // The caret at the end of "A task list nested under an ordered item:".
  await clickLine(page, 15);
  await page.keyboard.press("End");
  const caret = await selection(page);
  expect(caret).toMatchObject({ focus: true });

  await page.locator(BOX).nth(0).click();
  await rendered(page);
  expect(await getMarkdown(page)).toBe(notDone);
  expect((await texts(page)).slice(18, 20)).toEqual(["   ☑not done", "   ☑done"]);
  expect(await selection(page)).toEqual(caret);
  expect(await changes(page)).toBe(1);

  await page.locator(BOX).nth(1).click();
  await rendered(page);
  expect(await getMarkdown(page)).toBe(both);
  expect((await texts(page)).slice(18, 20)).toEqual(["   ☑not done", "   ☐done"]);
  expect(await selection(page)).toEqual(caret);

  // Each click is one undo step.
  await page.keyboard.press("ControlOrMeta+z");
  await rendered(page);
  expect(await getMarkdown(page)).toBe(notDone);
  await page.keyboard.press("ControlOrMeta+z");
  await rendered(page);
  expect(await getMarkdown(page)).toBe(doc);
  expect((await texts(page)).slice(18, 20)).toEqual(["   ☐not done", "   ☑done"]);
  expect(await selection(page)).toEqual(caret);

  // The caret is still where it was: typing goes there.
  await page.keyboard.type("!");
  expect(await getMarkdown(page)).toBe(
    doc.replace("ordered item:", "ordered item:!"),
  );
  expect(errors).toEqual([]);
});

test("a checkbox toggles `[X]`, a task in an ordered list and one in a quote; two clicks in a row are two undo steps", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n- [X] upper\n1. [ ] ordered\n> - [ ] quoted\n";
  await mount(page, doc);
  expect((await texts(page)).slice(2, 5)).toEqual(["☑upper", "1. ☐ordered", "☐quoted"]);
  const caret = await selection(page);
  for (const [n, after] of [
    [0, doc.replace("[X] upper", "[ ] upper")],
    [1, doc.replace("[X] upper", "[ ] upper").replace("[ ] ordered", "[x] ordered")],
    [
      2,
      doc
        .replace("[X] upper", "[ ] upper")
        .replace("[ ] ordered", "[x] ordered")
        .replace("[ ] quoted", "[x] quoted"),
    ],
  ] as const) {
    await page.locator(BOX).nth(n).click();
    await rendered(page);
    expect(await getMarkdown(page)).toBe(after);
  }
  expect((await texts(page)).slice(2, 5)).toEqual(["☐upper", "1. ☑ordered", "☑quoted"]);
  expect(await selection(page)).toEqual(caret);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page)).toBe(doc);

  // Two clicks on one checkbox, straight after each other.
  await page.locator(BOX).nth(1).click();
  await page.locator(BOX).nth(1).click();
  await rendered(page);
  expect(await getMarkdown(page)).toBe(doc);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page)).toBe(doc.replace("[ ] ordered", "[x] ordered"));
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page)).toBe(doc);
  expect(await selection(page)).toEqual(caret);
  expect(errors).toEqual([]);
});

test("a CRLF document keeps its bytes, and a checkbox click changes only its `[ ]`", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\r\n\r\n- one\r\n- [ ] two\r\n\r\n> three\r\n> > four\r\n";
  await mount(page, doc);
  expect(await texts(page)).toEqual(["Intro", "", "• one", "☐two", "", "three", "four", ""]);
  expect(await getMarkdown(page)).toBe(doc);
  await page.locator(BOX).click();
  await rendered(page);
  expect(await getMarkdown(page)).toBe(doc.replace("[ ] two", "[x] two"));
  expect((await texts(page))[3]).toBe("☑two");
  expect(errors).toEqual([]);
});

// Each level of quoting adds a class to its lines, up to 8 rules; a deeper
// quote adds nothing (src/editor/livePreview/blocks.ts, Blockquote). Quotes
// nest 100 levels, and the `>`s of a 101st on are the line's text, shown
// (src/editor/blockNesting.ts).
test("a quote nested deeper than 8 levels is drawn with 8 rules, and a line of 3,000 `>`s with one class per level", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const deep = (n: number) => `${"> ".repeat(n)}deep`;
  for (const n of [9, 100, 3_000]) {
    const doc = `Intro\n\n${deep(n)}\n`;
    await mount(page, doc);
    const line = page.locator(LINE).nth(2);
    expect(await line.textContent()).toBe(deep(Math.max(0, n - 100)));
    expect(await line.getAttribute("class")).toBe(
      ["cm-line", ...Array.from({ length: 8 }, (_, i) => `cm-lp-quote-${i + 1}`)].join(" "),
    );
    expect(
      await line.evaluate((el) => getComputedStyle(el).backgroundImage.split("linear-gradient").length - 1),
    ).toBe(8);
    await clickLine(page, 2);
    expect((await texts(page))[2]).toBe(deep(n));
    expect(await getMarkdown(page)).toBe(doc);
  }
  expect(errors).toEqual([]);
});

test("clicking a bullet puts the caret on its line, which shows its marker", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const doc = "Intro\n\n- one\n- two\n";
  await mount(page, doc);
  await page.locator(".cm-lp-bullet").nth(1).click();
  await rendered(page);
  expect((await texts(page)).slice(2, 4)).toEqual(["• one", "- two"]);
  const { head } = await selection(page);
  expect(head).toBeGreaterThanOrEqual(doc.indexOf("- two"));
  expect(head).toBeLessThanOrEqual(doc.indexOf("- two") + "- two".length);
  expect(await getMarkdown(page)).toBe(doc);
  expect(errors).toEqual([]);
});

// The markdown keymap (@codemirror/lang-markdown, markdownKeymap). Enter
// continues a list or quote. Enter on an empty item ends the list, or for a
// nested item moves it out a level; on an empty quote line it leaves a blank
// `>` line first. Backspace after a list marker turns it into indentation,
// which the next press removes; after a quote's `>`, it removes it. All of
// that is the keymap's, working on the text, the same with live preview off;
// live preview only draws the result.
interface KeymapCase {
  name: string;
  /** Lines before the one the caret goes to, after "Intro" and a blank. */
  head: string;
  /** The line the caret goes to, at its end. */
  line: string;
  /** The document after "Intro\n\n" and `head`, after Enter and "next". */
  next: string;
  /** Then after Enter: an empty item. */
  empty: string;
  /** From `empty`, after each press of Backspace. */
  backspace: string[];
  /** From `empty`, after each press of Enter. */
  enter: string[];
  /** `line`, the "next" line and the empty item, as drawn. */
  drawn: [string, string, string];
}

const KEYMAP: KeymapCase[] = [
  {
    name: "a bullet list",
    head: "",
    line: "- item",
    next: "- item\n- next\n",
    empty: "- item\n- next\n- \n",
    backspace: ["- item\n- next\n  \n", "- item\n- next\n\n"],
    enter: ["- item\n- next\n\n"],
    drawn: ["• item", "• next", "• "],
  },
  {
    name: "a nested bullet list",
    head: "- parent\n",
    line: "  - nested",
    next: "  - nested\n  - next\n",
    empty: "  - nested\n  - next\n  - \n",
    backspace: [
      "  - nested\n  - next\n    \n",
      "  - nested\n  - next\n  \n",
      "  - nested\n  - next\n\n",
    ],
    enter: ["  - nested\n  - next\n- \n", "  - nested\n  - next\n\n- \n"],
    drawn: ["  • nested", "  • next", "  • "],
  },
  {
    name: "an ordered list",
    head: "",
    line: "7. seven",
    next: "7. seven\n8. next\n",
    empty: "7. seven\n8. next\n9. \n",
    backspace: ["7. seven\n8. next\n   \n", "7. seven\n8. next\n\n"],
    enter: ["7. seven\n8. next\n\n"],
    drawn: ["7. seven", "8. next", "9. "],
  },
  {
    name: "a task list",
    head: "",
    line: "- [x] task",
    next: "- [x] task\n- [ ] next\n",
    empty: "- [x] task\n- [ ] next\n- [ ] \n",
    backspace: ["- [x] task\n- [ ] next\n      \n", "- [x] task\n- [ ] next\n\n"],
    enter: ["- [x] task\n- [ ] next\n\n"],
    drawn: ["☑task", "☐next", "☐"],
  },
  {
    name: "a quote",
    head: "",
    line: "> quote",
    next: "> quote\n> next\n",
    empty: "> quote\n> next\n> \n",
    backspace: ["> quote\n> next\n\n"],
    enter: ["> quote\n> next\n>\n> \n", "> quote\n> next\n\n\n"],
    drawn: ["quote", "next", ""],
  },
];

for (const k of KEYMAP)
  test(`markdown keymap with live preview on, ${k.name}: Enter continues it and ends it on an empty item, and Backspace removes the marker`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const top = `Intro\n\n${k.head}`;
    const at = k.head.split("\n").length + 1;
    const doc = `${top}${k.line}\n`;
    const toEmpty = async () => {
      await mount(page, doc);
      await clickLine(page, at);
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("next");
      expect(await getMarkdown(page)).toBe(top + k.next);
      await page.keyboard.press("Enter");
      expect(await getMarkdown(page)).toBe(top + k.empty);
      await rendered(page);
    };

    await toEmpty();
    // The caret is on the empty item, which shows its marker; the lines
    // above are drawn.
    const empty = k.empty.split("\n")[k.empty.split("\n").length - 2];
    expect((await texts(page)).slice(at, at + 3)).toEqual([...k.drawn.slice(0, 2), empty]);
    await clickLine(page, 0);
    expect((await texts(page)).slice(at, at + 3)).toEqual(k.drawn);
    await clickLine(page, at + 2);
    await page.keyboard.press("End");
    for (const after of k.backspace) {
      await page.keyboard.press("Backspace");
      expect(await getMarkdown(page)).toBe(top + after);
    }
    await rendered(page);
    expect((await texts(page)).slice(at, at + 2)).toEqual(k.drawn.slice(0, 2));

    await toEmpty();
    for (const after of k.enter) {
      await page.keyboard.press("Enter");
      expect(await getMarkdown(page)).toBe(top + after);
    }
    await rendered(page);
    expect((await texts(page)).slice(at, at + 2)).toEqual(k.drawn.slice(0, 2));
    expect(errors).toEqual([]);
  });

// The markdown keymap on a syntax tree that ends before the caret's line
// (markdownKeys.ts, "The markdown keymap and the parse"). lang-markdown's
// Enter and Backspace find the list or quote at the caret in the state's
// tree; on a tree that stopped short of the caret they found none, so Enter
// put in a plain line break and Backspace deleted one character, leaving a
// stray marker. A busy machine leaves such a tree when an edit's parse runs
// out of the 20 ms CodeMirror gives it, which failed the WebKit typing
// benchmark's check of each key's line twice.

/** About 230,000 characters of short paragraphs. */
const FILLER = Array.from(
  { length: 6_000 },
  (_, i) => `Paragraph ${i}, a line of plain text.\n`,
).join("\n");

const parseAll = (page: Page) => page.evaluate(() => window.harness.parseAll());

const UNPARSED = [
  {
    name: "Enter at the end of an item continues the list",
    list: "- item",
    key: "Enter",
    after: "- item\n- ",
  },
  {
    name: "Enter in an empty second item puts a blank line above it",
    list: "- item\n- ",
    key: "Enter",
    after: "- item\n\n- ",
  },
  {
    name: "Enter in an empty item after a blank line ends the list",
    list: "- item\n\n- ",
    key: "Enter",
    after: "- item\n\n",
  },
  {
    name: "Backspace after an empty item's marker turns it into spaces",
    list: "- item\n- ",
    key: "Backspace",
    after: "- item\n  ",
  },
];

for (const c of UNPARSED)
  test(`markdown keymap past the end of the parse: ${c.name}`, async ({ page }) => {
    const errors = await openHarness(page);
    const top = `Intro\n\n${FILLER}\n`;
    await mount(page, top + c.list);
    // The caret at the end, without scrolling there. The view stays at the
    // top, so CodeMirror parses no further than 100,000 characters past it
    // by itself (codemirror.ts, "What rendered() waits for"), well short of
    // the list; rendered() would wait for that forever, so isn't called.
    const before = await page.evaluate(async () => {
      const { view, syntaxTree } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
      return { tree: syntaxTree(view.state).length, viewport: view.viewport.to };
    });
    expect(before.viewport + 100_000).toBeLessThan(top.length);
    expect(before.tree).toBeLessThan(top.length);
    await page.keyboard.press(c.key);
    expect(await getMarkdown(page)).toBe(top + c.after);
    await rendered(page);
    expect(errors).toEqual([]);
  });

test("markdown keymap when each parse runs out of time, as on a busy machine: the typing benchmark's list goes in as on an idle one", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const top = `Intro\n\n${FILLER}\n`;
  const bottom = `\n\n${FILLER}`;
  await mount(page, `${top}- item${bottom}`);
  await parseAll(page);
  // The caret at the end of `- item`, in view, as typing leaves it.
  await page.evaluate(async (at) => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    view.focus();
  }, top.length + "- item".length);
  await rendered(page);
  // From here every Date.now() reads 25 ms later than the one before, so a
  // parse CodeMirror times stops after one step (@codemirror/language,
  // ParseContext.work), as one given 20 ms does on a machine too busy to
  // finish in time. The edit's parse then stops before the caret's line.
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    let ahead = 0;
    Date.now = () => now() + (ahead += 25);
  });
  await page.keyboard.type("s");
  expect(await getMarkdown(page)).toBe(`${top}- items${bottom}`);
  for (const after of ["- items\n- ", "- items\n\n- ", "- items\n\n"]) {
    await page.keyboard.press("Enter");
    expect(await getMarkdown(page)).toBe(top + after + bottom);
  }
  expect(errors).toEqual([]);
});
