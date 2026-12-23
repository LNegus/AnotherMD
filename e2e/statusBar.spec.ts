import { expect, type Page, test } from "@playwright/test";
import {
  label,
  lines,
  newTab,
  openTab,
  start,
  status,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { expectSaved } from "./saved.ts";
import { chooseTheme, closeSettings, KEYS, openSettings, switchFor } from "./settingsScreen.ts";

// The status bar (src/StatusBar.tsx and src/editor/counts.ts): where it is,
// the caret's line and column, the counts of hand-counted documents and
// selections, the status messages in it, and in the toolbar with it hidden,
// its setting, its colours in both themes, and a window 800 pixels wide. In
// the App on the model of the Rust commands (e2e/rust.ts). When the counts
// come, and the races around them, are e2e/statusBarCounting.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

const PAGE = "/e2e/statusBarPage.ts";
type PageHelpers = typeof import("./statusBarPage.ts");

const bar = (page: Page) => page.locator(".status-bar");
const position = (page: Page) => page.locator(".status-bar .status-position");
/**
 * The counts as one string, as the bar once showed them: the lines, which
 * are now its tooltip, then the characters and the words, each apart
 * (src/StatusBar.tsx). "" until they are counted.
 */
const countsOf = (page: Page) =>
  page.evaluate(() => {
    const figures = [...document.querySelectorAll(".status-bar .status-counts > span")];
    if (!figures.length) return "";
    const lines = document.querySelector(".status-bar .status-place")?.getAttribute("title");
    return [lines, ...figures.map((figure) => figure.textContent)].join(" · ");
  });

/** Markdown's marks: each line counted by hand below. */
const MARKS = "/fake/marks.md";
const MARKS_TEXT = [
  "# Title", // 7 characters; `Title`: 1 word
  "",
  "- item one", // 10; 2
  "- **bold** text", // 15; 2
  "> quote", // 7; 1
  "",
  "| a | b |", // 9; 2
  "|---|---|", // 9; 0
  "| 1 | 2 |", // 9; 2
  "", // the empty line after the last line break
].join("\n");
const MARKS_COUNTS = "10 lines · 66 characters · 10 words";

/**
 * Chinese and Japanese: each Han, Hiragana and Katakana character a word,
 * and fullwidth punctuation none.
 */
const CJK = "/fake/cjk.md";
const CJK_TEXT = [
  "日本語のテキスト abc", // 12 characters; 日 本 語 の テ キ ス ト, abc: 9 words
  "中文，世界。123", // 9; 中 文 世 界, 。123: 5
  "",
].join("\n");
const CJK_COUNTS = "3 lines · 21 characters · 14 words";

/**
 * Emoji, a tab and a combining accent: each one character, as the caret
 * steps over them.
 */
const EMOJI = "/fake/emoji.md";
const EMOJI_TEXT = [
  // 👍🏽, space, o, k, space, 🇦🇺, space, 👨‍👩‍👧, space, é: 10; ok, é: 2
  "👍🏽 ok 🇦🇺 👨‍👩‍👧 é",
  "a\tb", // 3; 2
  "",
].join("\n");
const EMOJI_COUNTS = "3 lines · 13 characters · 4 words";

/** CRLF line endings, which aren't characters any more than LF is. */
const CRLF = "/fake/crlf.md";
const CRLF_TEXT = "one two\r\nthree\r\n";
const CRLF_COUNTS = "3 lines · 12 characters · 3 words";

const WORDS = "/fake/words.md";
const WORDS_TEXT = "alpha beta\ngamma delta\n";
const WORDS_COUNTS = "3 lines · 21 characters · 4 words";

/**
 * Double-click `word` in the shown tab's line `index` (from 0), with
 * `modifiers` held.
 */
async function dblclickWord(
  page: Page,
  index: number,
  word: string,
  modifiers: ("Control" | "Shift")[] = [],
) {
  const line = lines(page).nth(index);
  const box = await line.evaluate((element, word) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(word) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const words = range.getBoundingClientRect();
      const own = element.getBoundingClientRect();
      return { x: words.left - own.left + words.width / 2, y: words.top - own.top + words.height / 2 };
    }
    throw new Error(`no ${word} in the line`);
  }, word);
  await line.dblclick({ position: box, modifiers });
}

const FILES = {
  [MARKS]: MARKS_TEXT,
  [CJK]: CJK_TEXT,
  [EMOJI]: EMOJI_TEXT,
  [CRLF]: CRLF_TEXT,
  [WORDS]: WORDS_TEXT,
};

test("the bar runs along the bottom of the window under the editor, as wide as the window, only while a tab is open", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await expect(bar(page)).toHaveCount(0);
  await newTab(page);
  await expect(bar(page)).toBeVisible();
  // An empty document: one line, as the editor shows.
  await expect(position(page)).toHaveText("Ln 1, Col 1");
  await expect.poll(() => countsOf(page)).toBe("1 line · 0 characters · 0 words");
  const box = await page.evaluate(() => {
    const rect = (selector: string) => {
      const { left, right, top, bottom } = document
        .querySelector(selector)!
        .getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return {
      bar: rect(".status-bar"),
      editors: rect(".editors"),
      width: window.innerWidth,
      height: window.innerHeight,
      pageWidth: document.documentElement.scrollWidth,
      pageHeight: document.documentElement.scrollHeight,
    };
  });
  expect(box.bar).toMatchObject({ left: 0, right: box.width, bottom: box.height });
  expect(box.bar.top).toBeGreaterThanOrEqual(box.editors.bottom);
  expect(box.bar.bottom - box.bar.top).toBeLessThan(40);
  expect(box.pageWidth).toBe(box.width);
  expect(box.pageHeight).toBe(box.height);
  // The place and the counts at its far end.
  const place = await page.locator(".status-bar .status-place").boundingBox();
  expect(box.width - (place!.x + place!.width)).toBeLessThan(16);

  // The last tab closed: no bar.
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("the caret's line and column: at the start, mid-line, after an emoji and a tab, and a selection's head", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, EMOJI);
  await expect(position(page)).toHaveText("Ln 1, Col 1");
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await expect(position(page)).toHaveText("Ln 1, Col 1");
  // Past the emoji with its skin tone: one character.
  await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Ln 1, Col 2");
  // Mid-line, past ` ok `.
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Ln 1, Col 6");
  // Past the flag, a space and the family: each one character.
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Ln 1, Col 9");
  // The line's end: after the e with its accent, one character too.
  await page.keyboard.press("End");
  await expect(position(page)).toHaveText("Ln 1, Col 11");
  // The next line: after `a` and the tab.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Ln 2, Col 3");
  await page.keyboard.press("End");
  await expect(position(page)).toHaveText("Ln 2, Col 4");
  // A selection made backwards, from the end of line 2 up into line 1:
  // its head, where the caret is.
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(position(page)).toHaveText("Ln 2, Col 3");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(position(page)).toHaveText(/^Ln 1, Col \d+$/);
  await page.keyboard.press("Shift+Home");
  await expect(position(page)).toHaveText("Ln 1, Col 1");
  // And typing moves it.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("go ");
  await expect(position(page)).toHaveText("Ln 1, Col 4");
});

test("in a CRLF document, the line breaks are neither characters nor columns", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, CRLF);
  await expect.poll(() => countsOf(page)).toBe(CRLF_COUNTS);
  await lines(page).nth(1).click();
  await page.keyboard.press("End");
  await expect(position(page)).toHaveText("Ln 2, Col 6");
  await page.keyboard.press("ArrowRight");
  await expect(position(page)).toHaveText("Ln 3, Col 1");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await expect(position(page)).toHaveText("Ln 1, Col 8");
});

test("the counts of hand-counted documents: Markdown's marks, Chinese and Japanese, emoji, and an empty document", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, MARKS);
  await expect.poll(() => countsOf(page)).toBe(MARKS_COUNTS);
  await openTab(page, CJK);
  await expect.poll(() => countsOf(page)).toBe(CJK_COUNTS);
  await openTab(page, EMOJI);
  await expect.poll(() => countsOf(page)).toBe(EMOJI_COUNTS);
  await openTab(page, WORDS);
  await expect.poll(() => countsOf(page)).toBe(WORDS_COUNTS);
  await newTab(page);
  await expect.poll(() => countsOf(page)).toBe("1 line · 0 characters · 0 words");
  // One of each, in the singular.
  await page.keyboard.type("a");
  await expect.poll(() => countsOf(page)).toBe("1 line · 1 character · 1 word");
  // Bigger numbers in the system's format, which is English here.
  await page.keyboard.press("Enter");
  await page.keyboard.type("x ".repeat(600));
  await expect.poll(() => countsOf(page)).toBe("2 lines · 1,201 characters · 601 words");
});

test("with text selected, the selection's counts show with the document's, and several selections add up", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, MARKS);
  await expect.poll(() => countsOf(page)).toBe(MARKS_COUNTS);
  // Lines 3 and 4, whole: the range ends at line 5's start, which it
  // doesn't take.
  await lines(page).nth(2).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  // (Down keeps the caret's place in pixels, which live preview's hidden
  // marks shift.)
  await page.keyboard.press("Shift+Home");
  await expect(position(page)).toHaveText("Ln 5, Col 1");
  await expect.poll(() => countsOf(page)).toBe("2 of 10 lines · 25 of 66 characters · 4 of 10 words");
  // Half a word is a word: `ite` of `item`. (ArrowLeft goes to the
  // selection's start, line 3's.)
  await page.keyboard.press("ArrowLeft");
  await expect(position(page)).toHaveText("Ln 3, Col 1");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect(position(page)).toHaveText("Ln 3, Col 6");
  await expect.poll(() => countsOf(page)).toBe("1 of 10 lines · 3 of 66 characters · 1 of 10 words");
  // Nothing selected: the document's alone again.
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => countsOf(page)).toBe(MARKS_COUNTS);

  // Two words, one on each line: `alpha`, double-clicked, then `delta`
  // too. The editor keeps one selection range, so the second is made
  // through the view (e2e/statusBarPage.ts, select()).
  await openTab(page, WORDS);
  await dblclickWord(page, 0, "alpha");
  await expect.poll(() => countsOf(page)).toBe("1 of 3 lines · 5 of 21 characters · 1 of 4 words");
  await page.evaluate(
    async (url) => ((await import(url)) as PageHelpers).select([[0, 5], [17, 22]]),
    PAGE,
  );
  await expect.poll(() => countsOf(page)).toBe("2 of 3 lines · 10 of 21 characters · 2 of 4 words");
  // The main selection's head: the last range's.
  await expect(position(page)).toHaveText("Ln 2, Col 12");
  // Two ranges on one line: it counts once.
  await page.evaluate(
    async (url) => ((await import(url)) as PageHelpers).select([[0, 2], [6, 10]]),
    PAGE,
  );
  await expect.poll(() => countsOf(page)).toBe("1 of 3 lines · 6 of 21 characters · 2 of 4 words");
  await expect(position(page)).toHaveText("Ln 1, Col 11");

  // Chinese and Japanese, selected: `語のテ`.
  await openTab(page, CJK);
  await lines(page).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => countsOf(page)).toBe("1 of 3 lines · 3 of 21 characters · 3 of 14 words");
  // Everything: as many as the document has.
  await page.keyboard.press("Control+a");
  await expect.poll(() => countsOf(page)).toBe("2 of 3 lines · 21 of 21 characters · 14 of 14 words");
});

test("the status messages are in the bar, with their tooltip, and only there", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, WORDS);
  await typeAtEnd(page, "!");
  await expect(page.locator('.tab[data-active="true"] .tab-modified')).toBeVisible();
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), WORDS_TEXT.length + 1);
  // One status, the bar's, with its tooltip.
  await expect(page.getByRole("status")).toHaveCount(1);
  await expectSaved(bar(page).getByRole("status"), WORDS_TEXT.length + 1);
  await expect(page.locator(".status-message")).toHaveCount(0);
  await expect(label(page)).toHaveAttribute("title", WORDS);
  await expect(page.locator('.tab[data-active="true"] .tab-modified')).toHaveCount(0);
  // On the left, before the place and the counts.
  const message = await bar(page).getByRole("status").boundingBox();
  const place = await page.locator(".status-bar .status-place").boundingBox();
  expect(message!.x).toBeLessThan(20);
  expect(message!.x + message!.width).toBeLessThanOrEqual(place!.x);
});

// The toolbar that had the messages while the bar is hidden has gone. A
// message is never lost: the bar shows for it alone, with no place or
// counts, for 6 seconds, and a failure stays until the next action says
// something else (src/StatusBar.tsx, `MessageBar`). The page's clock is
// Playwright's, which runs as time does until moved on.

/** The bar while it has only a message. */
const messageBar = (page: Page) => page.locator(".status-message");

test("with the bar hidden, a message shows in the bar by itself for 6 seconds, the same words said again show again, a failure stays until the next message, and its switch brings the bar back", async ({
  page,
}) => {
  await page.clock.install();
  errors = await start(page, { files: FILES });
  await openTab(page, WORDS);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(bar(page).getByRole("status"), WORDS_TEXT.length + 1);

  await openSettings(page);
  const check = switchFor(page, "Status bar");
  await check.uncheck();
  await closeSettings(page);
  await expect(page.locator(".status-bar")).toHaveCount(0);
  // Kept for the next start.
  expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.statusBar)).toBe(
    "false",
  );
  // The message said before is there for assistive technology, but not
  // drawn: it was shown.
  await expect(page.getByRole("status")).toHaveCount(1);
  await expectSaved(status(page), WORDS_TEXT.length + 1);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "false");
  await expect(messageBar(page)).not.toBeInViewport();

  // A message said while it is hidden: the bar, with it alone, along the
  // bottom, with its tooltip.
  await typeAtEnd(page, "?");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), WORDS_TEXT.length + 2);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await expect(messageBar(page)).toBeInViewport();
  const shown = (await messageBar(page).boundingBox())!;
  expect(shown.y + shown.height).toBe(page.viewportSize()!.height);
  expect(shown.height).toBe(26);
  await expect(position(page)).toHaveCount(0);
  // For 6 seconds.
  await page.clock.fastForward(5_800);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await page.clock.fastForward(400);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "false");
  await expectSaved(status(page), WORDS_TEXT.length + 2);

  // The same words, said again, show again.
  await page.keyboard.press("Control+Shift+T");
  await expect(status(page)).toHaveText("No closed tab to reopen");
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await page.clock.fastForward(6_200);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "false");
  await page.keyboard.press("Control+Shift+T");
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await page.clock.fastForward(6_200);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "false");

  // A failure stays, until the next message.
  await page.evaluate(() => window.rustModel.openPicks.push("/fake/missing.md"));
  await page.keyboard.press("Control+o");
  await expect(status(page)).toHaveText("Open failed: /fake/missing.md: No such file");
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await page.clock.fastForward(30_000);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await page.keyboard.press("Control+Shift+T");
  await expect(status(page)).toHaveText("No closed tab to reopen");
  await page.clock.fastForward(6_200);
  await expect(messageBar(page)).toHaveAttribute("data-shown", "false");

  // Its switch brings the bar back, with the message and its counts.
  await openSettings(page);
  await check.check();
  await closeSettings(page);
  await expect(bar(page)).toBeVisible();
  await expect(messageBar(page)).toHaveCount(0);
  await expect(bar(page).getByRole("status")).toHaveText("No closed tab to reopen");
  await expect.poll(() => countsOf(page)).toBe("3 lines · 23 characters · 4 words");
  await expect(position(page)).toHaveText("Ln 1, Col 13");
});

test("with no tab open, the bar with its counts isn't shown, and a message shows in it by itself", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, WORDS);
  await page.keyboard.press("Control+w");
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  // An open that fails, with no tab to say it in.
  await page.evaluate(() => {
    window.rustModel.openPicks.push("/fake/missing.md");
  });
  await page.keyboard.press("Control+o");
  await expect(status(page)).toHaveText("Open failed: /fake/missing.md: No such file");
  await expect(messageBar(page)).toHaveAttribute("data-shown", "true");
  await expect(messageBar(page)).toBeInViewport();
  await expect(page.getByRole("status")).toHaveCount(1);
  await expect(page.locator(".status-bar .status-place")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: the bar is in the theme's colours, and its text reaches WCAG AA contrast, 4.5:1`, async ({
    page,
  }) => {
    errors = await start(page, { files: FILES });
    await chooseTheme(page, theme === "light" ? "Light" : "Dark");
    await openTab(page, WORDS);
    await typeAtEnd(page, "!");
    await page.keyboard.press("Control+s");
    await expect(bar(page).getByRole("status")).toContainText("Saved");
    await expect.poll(() => countsOf(page)).toBe("3 lines · 22 characters · 4 words");
    const look = await bar(page).evaluate((element) => {
      const style = getComputedStyle(element);
      const root = getComputedStyle(document.documentElement);
      return {
        background: style.backgroundColor,
        color: style.color,
        border: style.borderTopColor,
        variables: {
          background: root.getPropertyValue("--md-status-bar-bg").trim(),
          text: root.getPropertyValue("--md-status-bar-text").trim(),
          border: root.getPropertyValue("--md-status-bar-border").trim(),
        },
      };
    });
    expect(look).toEqual(
      theme === "light"
        ? // The look chosen on 2026-12-07: the frame's shade,
          // its muted text and its line.
          {
            background: "rgb(245, 245, 246)",
            color: "rgb(105, 105, 105)",
            border: "rgb(227, 227, 230)",
            variables: { background: "#f5f5f6", text: "#696969", border: "#e3e3e6" },
          }
        : {
            background: "rgb(42, 42, 42)",
            color: "rgb(166, 166, 166)",
            border: "rgb(58, 58, 58)",
            variables: { background: "#2a2a2a", text: "#a6a6a6", border: "#3a3a3a" },
          },
    );
    const contrasts = await textContrasts(bar(page));
    // The message, the place and each figure.
    expect(contrasts.length).toBeGreaterThanOrEqual(4);
    for (const { text, ratio } of contrasts)
      expect(ratio, `${theme}: ${text}`).toBeGreaterThanOrEqual(4.5);
  });
}

test("at 800 pixels, the longest message and a long selection's counts fit, with nothing cut off and nothing scrolling sideways", async ({
  page,
}) => {
  const big = "/fake/big.md";
  // Big numbers: 98,765 lines.
  errors = await start(page, {
    files: { ...FILES, [big]: "word word\n".repeat(98_764) },
  });
  await openTab(page, big);
  await expect.poll(() => countsOf(page)).toBe("98,765 lines · 888,876 characters · 197,528 words");
  await lines(page).first().click();
  await page.keyboard.press("Control+a");
  await expect
    .poll(() => countsOf(page))
    .toBe("98,764 of 98,765 lines · 888,876 of 888,876 characters · 197,528 of 197,528 words");
  await expect(position(page)).toHaveText("Ln 98765, Col 1");
  const fits = async () => {
    const drawn = await page.evaluate(() => {
      const whole = (element: Element) =>
        element.scrollWidth <= element.clientWidth + 0.5 &&
        element.scrollHeight <= element.clientHeight + 0.5;
      const rect = (element: Element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const barElement = document.querySelector(".status-bar")!;
      const parts = [...barElement.querySelectorAll(".status, .status-position, .status-counts > span")];
      return {
        width: window.innerWidth,
        height: window.innerHeight,
        pageWidth: document.documentElement.scrollWidth,
        bar: rect(barElement),
        editors: rect(document.querySelector(".editors")!),
        parts: parts.map((part) => ({ text: part.textContent, ...rect(part), whole: whole(part) })),
      };
    });
    expect(drawn.pageWidth).toBeLessThanOrEqual(drawn.width);
    expect(drawn.bar.bottom).toBe(drawn.height);
    expect(drawn.editors.bottom).toBeLessThanOrEqual(drawn.bar.top);
    // The message is a flex item, whose box can cut its text off; the
    // place's parts are inline, and each is checked against the window.
    expect(drawn.parts[0].whole).toBe(true);
    for (const part of drawn.parts) {
      expect(part.left, part.text ?? "").toBeGreaterThanOrEqual(0);
      expect(part.right, part.text ?? "").toBeLessThanOrEqual(drawn.width);
      expect(part.bottom, part.text ?? "").toBeLessThanOrEqual(drawn.height);
    }
    return drawn;
  };
  const before = await fits();
  // The place and the counts on one line.
  const tops = new Set(before.parts.slice(1).map((part) => Math.round(part.top)));
  expect(tops.size).toBe(1);

  // A long message: a failed save's, which wraps rather than being cut.
  await page.evaluate(() => {
    window.rustModel.failNextWrite =
      "There is not enough space on the disk to write this file. (os error 112)";
  });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("!");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toHaveText(
    "Save failed: /fake/big.md: There is not enough space on the disk to write this file. (os error 112)",
  );
  const after = await fits();
  const message = after.parts[0];
  expect(message.text).toContain("not enough space");
  expect(message.right).toBeLessThanOrEqual(after.width);
  await expect(bar(page).getByRole("status")).toBeInViewport({ ratio: 0.99 });
});

// The look chosen on 2026-12-07.

test("the bar's chosen look: 26 px high, 12 px in from each side, the place, the characters and the words 18 px apart with no dots, and the lines in their tooltip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  errors = await start(page, { files: FILES });
  await openTab(page, WORDS);
  await expect.poll(() => countsOf(page)).toBe(WORDS_COUNTS);
  const drawn = await bar(page).evaluate((element) => {
    const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
    const style = getComputedStyle(element);
    const parts = [".status-position", ".status-counts > span:first-child", ".status-counts > span:last-child"].map(box);
    return {
      height: element.getBoundingClientRect().height,
      width: element.getBoundingClientRect().width,
      font: [style.fontSize, style.lineHeight],
      texts: [...element.querySelectorAll(".status-position, .status-counts > span")].map((part) => part.textContent),
      text: element.textContent,
      gaps: parts.slice(1).map((part, i) => part.left - parts[i].right),
      right: element.getBoundingClientRect().right - parts[2].right,
      top: parts[0].top - element.getBoundingClientRect().top,
      tooltip: element.querySelector(".status-place")!.getAttribute("title"),
    };
  });
  expect(drawn).toEqual({
    height: 26,
    width: 1100,
    font: ["12px", "18px"],
    texts: ["Ln 1, Col 1", "21 characters", "4 words"],
    text: "Ln 1, Col 121 characters4 words",
    gaps: [18, 18],
    right: 12,
    // Under the line above it, in the middle of the rest.
    top: 4.5,
    tooltip: "3 lines",
  });
  // A message starts 12 px in from the left.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), null);
  const message = await status(page).boundingBox();
  expect(message!.x).toBe(12);
});

test("a save says Saved just now, which screen readers hear, then the bar says how long ago as the minutes pass, and after an hour the time, without announcing it; an edit changes nothing, and a failure stays", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 11, 8, 9, 30, 0) });
  await page.clock.resume();
  errors = await start(page, { files: FILES });
  const saved = page.locator(".status-bar .status-saved");
  await openTab(page, WORDS);
  // Never saved since it opened: nothing.
  await expect(position(page)).toHaveText("Ln 1, Col 1");
  await expect(saved).toHaveCount(0);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  // The save's words, in the status line, which screen readers hear, with
  // the size in its tooltip.
  await expectSaved(status(page), WORDS_TEXT.length + 1);
  await expect(saved).toHaveCount(0);
  // An edit changes nothing.
  await page.keyboard.type("?");
  await expectSaved(status(page), WORDS_TEXT.length + 1);
  // A minute on: the status line empty, which is no announcement, and the
  // age beside it, in no live region, with the size still its tooltip.
  await page.clock.fastForward("01:00");
  await expect(saved).toHaveText("Saved 1 min ago");
  await expect(status(page)).toHaveText("");
  await expect(saved).toHaveAttribute("title", `Saved ${WORDS_TEXT.length + 1} bytes`);
  expect(await saved.evaluate((element) => element.closest("[role=status], [aria-live]"))).toBeNull();
  expect((await saved.boundingBox())!.x).toBe(12);
  await page.clock.fastForward("01:00");
  await expect(saved).toHaveText("Saved 2 min ago");
  await page.clock.fastForward("57:00");
  await expect(saved).toHaveText("Saved 59 min ago");
  // From an hour on, the time, in the system's format.
  const time = await page.evaluate(() =>
    new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
      new Date(2026, 11, 8, 9, 30, 0),
    ),
  );
  await page.clock.fastForward("01:00");
  await expect(saved).toHaveText(`Saved at ${time}`);

  // Another tab, never saved, says nothing; this one says it again when
  // it is shown again.
  await newTab(page);
  await expect(saved).toHaveCount(0);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", WORDS);
  await expect(saved).toHaveText(`Saved at ${time}`);

  // Another message takes its place, and stays when the text changes: a
  // failed save's.
  await page.evaluate(() => {
    window.rustModel.failNextWrite = "The disk is full.";
  });
  await page.keyboard.press("Control+s");
  await expect(status(page)).toHaveText(/^Save failed: .*The disk is full\.$/);
  await expect(saved).toHaveCount(0);
  await page.keyboard.type("+");
  await expect(status(page)).toHaveText(/^Save failed: /);
  await expect(saved).toHaveCount(0);
  // A save that succeeds: just now again, with its own size.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), WORDS_TEXT.length + 3);
  await page.clock.fastForward("01:00");
  await expect(saved).toHaveText("Saved 1 min ago");
});

// The orders a save's reply can come in, for the saved time (the race
// check): an edit while the save is on its way, the reply while
// another tab is shown, and a failed save between two that succeed.
test("a save's reply held while the text is edited and another tab is shown: Saved just now comes with the reply, on its own tab, and its age counts from the reply", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 11, 8, 9, 30, 0) });
  await page.clock.resume();
  errors = await start(page, { files: FILES });
  const saved = page.locator(".status-bar .status-saved");
  await openTab(page, CJK);
  await openTab(page, WORDS);
  await typeAtEnd(page, "!");
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await page.keyboard.press("Control+s");
  await waitForCount(page, "writes", 1);
  // Typed while the save is on its way: nothing said yet, nor any time.
  await page.keyboard.type("?");
  await expect(status(page)).toHaveText("");
  await expect(saved).toHaveCount(0);
  // Another tab shown, then the reply, two minutes on.
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", CJK);
  await page.clock.fastForward("02:00");
  await page.evaluate(() => window.rustModel.release());
  // The other tab says nothing of it.
  await expect(saved).toHaveCount(0);
  await expect(status(page)).toHaveText("");
  // Its own tab says it, with the size it wrote: what was sent, before
  // the `?`. Just now: counted from the reply, not from the press.
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", WORDS);
  await expectSaved(status(page), WORDS_TEXT.length + 1);
  await page.clock.fastForward("01:00");
  await expect(saved).toHaveText("Saved 1 min ago");
  // Nothing typed is lost: the file has the text as it was sent, and the
  // tab all of it.
  const files = await page.evaluate(() => window.rustModel.files);
  expect(files[WORDS]).toBe(WORDS_TEXT.replace("alpha beta", "alpha beta!"));
  await expect(lines(page).first()).toHaveText("alpha beta!?");
});
