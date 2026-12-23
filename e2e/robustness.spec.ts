import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import {
  MAX_BLOCK_NESTING,
  MAX_SECTION_LENGTH,
  MAX_SECTION_MARKS,
} from "../src/editor/limits.ts";

// The robustness guard (src/editor/limits.ts), one test for each kind of
// document that was slow before it, on such a document: the page answers
// as it opens, each key typed in the block is quick, the block is plain
// source past the limit (the text as typed, with nothing parsed in it,
// hidden or drawn), it is drawn again once an edit brings it back under,
// and the text is the text typed. The two cases of waiting for the parse:
// a key far past the parse acts as in plain text rather than wait, and the
// table menu says the table isn't read yet; once the parse is there, both
// act as before.
//
// The times are loose, since the machine is shared, and each is far below
// what was measured before the guard; each is recorded as an annotation.
// What a block is drawn as is the check that doesn't depend on the machine.

const LINE = ".cm-content .cm-line";

/** The longest opening a document may hold the page for, in ms. */
const OPEN_LIMIT = 5_000;
/**
 * The longest a key typed in a block may take, from its keydown to the
 * next frame, in ms. Before the guard, such keys took 0.4 to 4.6 s.
 */
const KEY_LIMIT = 250;
/**
 * The longest a key far past the parse may take in its handler, in ms:
 * it waits for the parser for 100 ms at most (MAX_KEY_WAIT_MS). Before
 * the guard, such keys took 537 to 884 ms on a quieter machine.
 */
const WAIT_LIMIT = 400;

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // A view plugin that throws is caught by CodeMirror and logged.
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

function note(label: string, value: unknown) {
  test.info().annotations.push({ type: "time", description: `${label}: ${JSON.stringify(value)}` });
}

/**
 * Mount `markdown` with the caret at its start, parse all of it, and give
 * the longest the page was held meanwhile: the longest gap between two
 * animation frames, from just before mount() to a frame after the parse,
 * in ms.
 */
async function open(page: Page, markdown: string): Promise<number> {
  return page.evaluate(async (md) => {
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    let held = 0;
    let on = true;
    let last = performance.now();
    const loop = () => {
      const now = performance.now();
      held = Math.max(held, now - last);
      last = now;
      if (on) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    window.harness.mount(md);
    await window.harness.parseAll();
    await window.harness.rendered();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    on = false;
    return held;
  }, markdown);
}

const getMarkdown = (page: Page) => page.evaluate(() => window.harness.getMarkdown());

/** Put the caret at `at`, with or without scrolling to it, and focus. */
const caretAt = (page: Page, at: number, scroll = true) =>
  page.evaluate(
    async ({ at, scroll }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: at }, scrollIntoView: scroll });
      view.focus();
      await window.harness.rendered();
    },
    { at, scroll },
  );

/** Replace [from, to) with `insert`, through the view, and parse all of it. */
const replace = (page: Page, from: number, to: number, insert: string) =>
  page.evaluate(
    async ({ from, to, insert }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: { from, to, insert } });
      await window.harness.parseAll();
      await window.harness.rendered();
    },
    { from, to, insert },
  );

/**
 * In [from, to]: the syntax tree's nodes, counted by name, and how many
 * ranges the editor hides or draws a widget over.
 */
const look = (page: Page, from: number, to: number) =>
  page.evaluate(
    async ({ from, to }) => {
      const { view, EditorView, syntaxTree } = await window.harness.codeMirror();
      const counts: Record<string, number> = {};
      syntaxTree(view.state).iterate({
        from,
        to,
        enter(node) {
          counts[node.name] = (counts[node.name] ?? 0) + 1;
        },
      });
      let points = 0;
      for (const source of view.state.facet(EditorView.decorations)) {
        const set = typeof source === "function" ? source(view) : source;
        for (const range = set.iter(from); range.value && range.from <= to; range.next())
          if (range.value.point) points += 1;
      }
      return { counts, points };
    },
    { from, to },
  );

/**
 * Drawn line `n` (from 0): its text, its first 200 characters, and how
 * many spans are in it: one for each range live preview hides, each piece
 * the highlighter colours and each piece live preview styles or draws.
 * CodeMirror draws a long line only in part, around what is in view, so
 * the text of one is not all of it.
 */
const drawn = (page: Page, n: number) =>
  page
    .locator(LINE)
    .nth(n)
    .evaluate((line) => {
      const text = line.textContent ?? "";
      return { text, start: text.slice(0, 200), spans: line.querySelectorAll("span").length };
    });

/** What drawn() gives for a line drawn as typed, `source`. */
const asTyped = (source: string) => ({ start: source.slice(0, 200), spans: 0 });

declare global {
  interface Window {
    __keyTimes?: number[];
  }
}

/**
 * Type `text` where the caret is, one key at a time, each timed from its
 * keydown to the next frame (as the typing benchmark times a key), and
 * give the times, in ms.
 */
async function typeTimed(page: Page, text: string): Promise<number[]> {
  await page.evaluate(() => {
    const times: number[] = [];
    window.__keyTimes = times;
    window.addEventListener(
      "keydown",
      () => {
        const start = performance.now();
        requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - start)));
      },
      true,
    );
  });
  for (const [i, key] of [...text].entries()) {
    await page.keyboard.type(key);
    await page.waitForFunction((n) => (window.__keyTimes?.length ?? 0) >= n, i + 1);
  }
  const times = await page.evaluate(() => window.__keyTimes ?? []);
  await page.evaluate(() => window.harness.rendered());
  return times.map((t) => Math.round(t));
}

/**
 * Press `key` and give how long the editor's handler took, in ms: from a
 * capturing keydown listener on the window to a bubbling one.
 */
async function pressTimed(page: Page, key: string): Promise<number> {
  // The last key of a chord such as Shift+F10: its modifiers go down first.
  await page.evaluate((name) => {
    const w = window as unknown as { __press: { start: number; took: number } };
    w.__press = { start: 0, took: -1 };
    const before = (e: KeyboardEvent) => {
      if (e.key === name) w.__press.start = performance.now();
    };
    const after = (e: KeyboardEvent) => {
      if (e.key !== name) return;
      w.__press.took = performance.now() - w.__press.start;
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", after);
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", after);
  }, key.split("+").at(-1));
  await page.keyboard.press(key);
  return page.evaluate(() =>
    Math.round((window as unknown as { __press: { took: number } }).__press.took),
  );
}

/** The benchmarks' own 5 MB file (bench/gen-large.mjs), made afresh. */
function large(): string {
  const path = test.info().outputPath("large-5mb.md");
  const root = join(import.meta.dirname, "..");
  execFileSync(process.execPath, [join(root, "bench", "gen-large.mjs"), "--out", path], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  return readFileSync(path, "utf8");
}

test("20,000 nested quotes open, the marks past 100 levels are shown as typed, and drawn as quotes once under", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const line = `${">".repeat(20_000)} a`;
  const text = `Intro\n\n${line}\n`;
  const held = await open(page, text);
  note("held", held);
  expect(held).toBeLessThan(OPEN_LIMIT);
  expect(await getMarkdown(page)).toBe(text);
  // 100 levels are quotes, their marks hidden behind the rules; the rest
  // of the line is its paragraph, as typed.
  const deep = await look(page, 7, text.length);
  expect(deep.counts.Blockquote).toBe(MAX_BLOCK_NESTING);
  expect(deep.counts.QuoteMark).toBe(MAX_BLOCK_NESTING);
  expect((await drawn(page, 2)).start).toBe(">".repeat(200));

  await caretAt(page, 7 + line.length);
  const keys = await typeTimed(page, "bc");
  note("keys", keys);
  for (const ms of keys) expect(ms).toBeLessThan(KEY_LIMIT);
  expect(await getMarkdown(page)).toBe(`Intro\n\n${line}bc\n`);

  // 50 levels: all of them quotes, and the line's text is `abc`.
  await replace(page, 7, 7 + 20_000, ">".repeat(50));
  await caretAt(page, 0);
  expect((await drawn(page, 2)).text).toBe("abc");
  expect((await look(page, 7, 60)).counts.Blockquote).toBe(50);
  expect(await getMarkdown(page)).toBe(`Intro\n\n${">".repeat(50)} abc\n`);
  expect(errors).toEqual([]);
});

test("one long line of URLs each ended by a ] opens and takes typing at its start quickly, as plain source, and is read again once under", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const line = `[x ${"http://a.b/] ".repeat(7_692)}`;
  const text = `Intro\n\n${line}\n`;
  const held = await open(page, text);
  note("held", held);
  expect(held).toBeLessThan(OPEN_LIMIT);
  expect(line.length).toBeGreaterThan(MAX_SECTION_LENGTH);
  const plain = await look(page, 7, 7 + line.length);
  expect(plain.counts.URL).toBeUndefined();
  expect(plain.points).toBe(0);
  expect(await drawn(page, 2)).toMatchObject(asTyped(line));

  // Four keys at the line's start, where typing was slow.
  await caretAt(page, 7);
  const keys = await typeTimed(page, "see ");
  note("keys", keys);
  for (const ms of keys) expect(ms).toBeLessThan(KEY_LIMIT);
  expect(await getMarkdown(page)).toBe(`Intro\n\nsee ${line}\n`);

  // Ten URLs: each is read, and drawn as a link (but the first, which the
  // label after `[` holds, which isn't defined).
  const short = `[x ${"http://a.b/] ".repeat(10)}`;
  await replace(page, 7, 7 + 4 + line.length, short);
  await caretAt(page, 0);
  expect((await look(page, 7, 7 + short.length)).counts.URL).toBe(10);
  await expect(page.locator(LINE).nth(2).locator(".cm-lp-link")).toHaveCount(9);
  expect(await getMarkdown(page)).toBe(`Intro\n\n${short}\n`);
  expect(errors).toEqual([]);
});

test("one 400,000-character line of entities opens without holding the page for seconds, as plain source, and is coloured again once under", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = await openHarness(page);
  const line = "&lt;".repeat(100_000);
  const text = `Intro\n\n${line}\n`;
  // It held WebKit for 25 s, drawing an element for each entity.
  const held = await open(page, text);
  note("held", held);
  expect(held).toBeLessThan(OPEN_LIMIT);
  expect((await look(page, 7, 7 + line.length)).counts.Entity).toBeUndefined();
  expect(await drawn(page, 2)).toMatchObject(asTyped(line));

  await caretAt(page, 7);
  const keys = await typeTimed(page, "see ");
  note("keys", keys);
  for (const ms of keys) expect(ms).toBeLessThan(KEY_LIMIT);
  expect(await getMarkdown(page)).toBe(`Intro\n\nsee ${line}\n`);

  // 100 entities: each is read, and drawn as its character in an element
  // of its own (livePreview/characters.ts).
  const short = "&lt;".repeat(100);
  await replace(page, 7, 7 + 4 + line.length, short);
  await caretAt(page, 0);
  expect((await look(page, 7, 7 + short.length)).counts.Entity).toBe(100);
  expect(await drawn(page, 2)).toMatchObject({ text: "<".repeat(100), spans: 100 });
  expect(await getMarkdown(page)).toBe(`Intro\n\n${short}\n`);
  expect(errors).toEqual([]);
});

const EMPHASIS: [name: string, paragraph: string][] = [
  ["** 20,000 times, a, ** 20,000 times", `${"**".repeat(20_000)}a${"**".repeat(20_000)}`],
  ["a* 40,000 times", "a* ".repeat(40_000)],
  ["*_ 10,000 times, a, _* 10,000 times", `${"*_".repeat(10_000)}a${"_*".repeat(10_000)}`],
];

test("paragraphs of tens of thousands of emphasis marks take typing quickly, as plain source, and are drawn again once under", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors = await openHarness(page);
  for (const [name, paragraph] of EMPHASIS) {
    const text = `Intro\n\n${paragraph}\n\nAfter\n`;
    const held = await open(page, text);
    note(`${name}: held`, held);
    expect(held, name).toBeLessThan(OPEN_LIMIT);
    const plain = await look(page, 7, 7 + paragraph.length);
    expect(plain.counts.Emphasis, name).toBeUndefined();
    expect(plain.counts.StrongEmphasis, name).toBeUndefined();
    expect(plain.counts.EmphasisMark, name).toBeUndefined();
    expect(await drawn(page, 2), name).toMatchObject(asTyped(paragraph));

    // At the paragraph's end, where typing was slow.
    await caretAt(page, 7 + paragraph.length);
    const keys = await typeTimed(page, "zz");
    note(`${name}: keys`, keys);
    for (const ms of keys) expect(ms, name).toBeLessThan(KEY_LIMIT);
    expect(await getMarkdown(page), name).toBe(`Intro\n\n${paragraph}zz\n\nAfter\n`);

    // Ten levels of strong emphasis: drawn, the marks hidden.
    const short = `${"**".repeat(10)}a${"**".repeat(10)}`;
    await replace(page, 7, 7 + paragraph.length + 2, short);
    await caretAt(page, 0);
    expect((await look(page, 7, 7 + short.length)).counts.StrongEmphasis, name).toBe(10);
    expect((await drawn(page, 2)).text, name).toBe("a");
    expect(await getMarkdown(page), name).toBe(`Intro\n\n${short}\n\nAfter\n`);
  }
  expect(errors).toEqual([]);
});

/** The drawn line that starts with `start`: its text; null if none is drawn. */
const drawnStarting = (page: Page, start: string) =>
  page
    .locator(LINE)
    .allTextContents()
    .then((texts) => texts.find((text) => text.startsWith(start)) ?? null);

test("typing deep in a paragraph of a million characters is quick, the paragraph is plain source, and its links are drawn again once under", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = await openHarness(page);
  const lines = Array.from(
    { length: 20_000 },
    (_, i) => `line ${i} has [a link](http://example.com/${i}) in it`,
  );
  const paragraph = lines.join("\n");
  const text = `Intro\n\n${paragraph}\n\nAfter\n`;
  expect(paragraph.length).toBeGreaterThan(1_000_000);
  const held = await open(page, text);
  note("held", held);
  expect(held).toBeLessThan(OPEN_LIMIT);

  // Typing on the paragraph's last line, with the view at the end.
  await caretAt(page, 7 + paragraph.length);
  const keys = await typeTimed(page, "zz");
  note("keys", keys);
  for (const ms of keys) expect(ms).toBeLessThan(KEY_LIMIT);
  const typed = `Intro\n\n${paragraph}zz\n\nAfter\n`;
  expect(await getMarkdown(page)).toBe(typed);
  // The caret on `After`, so that the last line is drawn: as typed.
  await caretAt(page, typed.length - 1);
  const lastFrom = typed.lastIndexOf("\nline ") + 1;
  const plain = await look(page, lastFrom, lastFrom + lines[19_999].length + 2);
  expect(plain.counts.Link).toBeUndefined();
  expect(plain.points).toBe(0);
  expect(await drawnStarting(page, "line 19999 ")).toBe(`${lines[19_999]}zz`);

  // The last 50 lines: its links are drawn, their brackets and
  // destinations hidden.
  const keep = typed.indexOf(`\n${lines[19_950]}\n`) + 1;
  await replace(page, 7, keep, "");
  const shorter = `Intro\n\n${lines.slice(19_950).join("\n")}zz\n\nAfter\n`;
  expect(await getMarkdown(page)).toBe(shorter);
  expect(shorter.length).toBeLessThan(MAX_SECTION_LENGTH);
  await caretAt(page, shorter.length - 1);
  const lastNow = shorter.lastIndexOf("\nline ") + 1;
  expect((await look(page, lastNow, lastNow + lines[19_999].length + 2)).counts.Link).toBe(1);
  expect(await drawnStarting(page, "line 19999 ")).toBe("line 19999 has a link in itzz");
  expect(errors).toEqual([]);
});

test("Enter and Backspace far past the parse, where the parse from near the caret can't be used, act as in plain text rather than wait, and as before once parsed", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const errors = await openHarness(page);
  // One list of 400,000 items, about 5 MB: no line in it is a boundary
  // the parse from near the caret could start at (src/editor/
  // markdownKeys.ts), so the key would parse the whole document to its
  // end, as Enter did before the guard.
  const list = Array.from({ length: 400_000 }, (_, i) => `- item ${i}`).join("\n");
  const text = `Intro\n\n${list}\n- `;
  // As in plain text: Enter a line break, keeping the line's indentation
  // (none), and Backspace one character. As in the list: what the same key
  // does at the end of a short list with the same last lines, all of it
  // parsed (Enter ends the list, and Backspace turns the marker into
  // spaces).
  const cases = [
    { key: "Enter", plain: `${text}\n` },
    { key: "Backspace", plain: text.slice(0, -1) },
  ];
  const tail = "- item 399998\n- item 399999\n- ";
  for (const c of cases) {
    await page.evaluate(async (md) => {
      window.harness.mount(md);
      await window.harness.parseAll();
      await window.harness.rendered();
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: md.length } });
      view.focus();
    }, tail);
    await page.keyboard.press(c.key);
    const short = await getMarkdown(page);
    expect(short).not.toBe(tail);
    const parsed = text.slice(0, -tail.length) + short;

    await page.evaluate((md) => window.harness.mount(md), text);
    // The caret at the end, the view left at the top: the tree stops a few
    // thousand characters in.
    const before = await page.evaluate(async () => {
      const { view, syntaxTree } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
      return syntaxTree(view.state).length;
    });
    expect(before).toBeLessThan(1_000_000);
    const took = await pressTimed(page, c.key);
    note(`${c.key} far past the parse`, took);
    expect(took, c.key).toBeLessThan(WAIT_LIMIT);
    expect(await getMarkdown(page), c.key).toBe(c.plain);

    // Undone, parsed, and pressed again: the list's own edit.
    await page.keyboard.press("ControlOrMeta+z");
    expect(await getMarkdown(page)).toBe(text);
    await page.evaluate(async () => {
      await window.harness.parseAll();
      await window.harness.rendered();
    });
    await page.keyboard.press(c.key);
    expect(await getMarkdown(page), c.key).toBe(parsed);
  }
  expect(errors).toEqual([]);
});

test("the table menu far past the parse in the 5 MB file says the table isn't read yet, quickly, and offers the table's operations once it is", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const errors = await openHarness(page);
  const text = large();
  expect(text.length).toBeGreaterThan(5_000_000);
  // In the file's last table.
  const at = text.lastIndexOf("\n|") + 3;
  await page.evaluate((md) => window.harness.mount(md), text);
  const before = await page.evaluate(async (at) => {
    const { view, syntaxTree } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: at } });
    view.focus();
    return syntaxTree(view.state).length;
  }, at);
  expect(before).toBeLessThan(at - 1_000_000);

  const menu = page.locator(".cm-table-menu");
  const took = await pressTimed(page, "Shift+F10");
  note("the menu far past the parse", took);
  expect(took).toBeLessThan(WAIT_LIMIT);
  await expect(menu).toBeVisible();
  await expect(menu).toHaveText("The table isn't read yet: try again in a moment");
  await expect(menu.locator("button:enabled")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // With the table in view, as it is when a user right-clicks it, and the
  // parse there: the table's own menu. CodeMirror skips code blocks below
  // the view in some languages (its skipUntilInView), and reading as far as
  // the table reads them again, so a press can still find the table not
  // read yet; each keeps the parse it made, and a press a moment later
  // finds the table read, as the menu says.
  await caretAt(page, at);
  const insert = menu.getByRole("menuitem", { name: "Insert row below" });
  await expect
    .poll(
      async () => {
        await page.keyboard.press("Shift+F10");
        await expect(menu).toBeVisible();
        const read = await insert.isEnabled().catch(() => false);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        return read;
      },
      { intervals: [250] },
    )
    .toBe(true);
  expect(await getMarkdown(page)).toBe(text);
  expect(errors).toEqual([]);
});

test("a paragraph at the parse limits is read and drawn, and one character or one mark past either is plain source", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // `*a*` and words, to exactly the limits.
  const at = (marks: number, length: number) => {
    const emphasis = "*a* ".repeat(marks / 2);
    return emphasis + "w".repeat(length - emphasis.length);
  };
  for (const [paragraph, read] of [
    [at(MAX_SECTION_MARKS, MAX_SECTION_LENGTH), true],
    [at(MAX_SECTION_MARKS, MAX_SECTION_LENGTH + 1), false],
    [`${at(MAX_SECTION_MARKS, MAX_SECTION_LENGTH - 1)}*`, false],
  ] as const) {
    const text = `Intro\n\n${paragraph}\n`;
    await open(page, text);
    const { counts } = await look(page, 7, 7 + paragraph.length);
    expect(counts.Emphasis, `${paragraph.length}`).toBe(read ? MAX_SECTION_MARKS / 2 : undefined);
    expect((await drawn(page, 2)).spans > 0, `${paragraph.length}`).toBe(read);
    expect(await getMarkdown(page)).toBe(text);
  }
  expect(errors).toEqual([]);
});
