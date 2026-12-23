import { expect, type Page, test } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serverURL } from "../playwright.shared.ts";

// The CodeMirror 6 module's interface contracts (src/editor/index.ts,
// src/editor/codemirror.ts), through e2e/harness.ts and the test bridge.

const ROOT = resolve(import.meta.dirname, "..");
const BRIDGE = serverURL("ANOTHERMD_BRIDGE_PORT");
const LINE = ".cm-content .cm-line";

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/** Click the line with exactly `text` and put the caret at its end. */
async function caretAtEndOf(page: Page, text: string) {
  await page.locator(LINE, { hasText: text }).first().click();
  await page.keyboard.press("End");
}

test("getMarkdown returns each document byte for byte until it is edited, and then a mixed one in its most common line ending", async ({
  page,
}, testInfo) => {
  const errors = await openHarness(page);
  const dir = join(ROOT, "bench", "corpus");
  const names = (await readdir(dir)).filter((n) => n.endsWith(".md")).sort();
  // Strict UTF-8 with the BOM kept, as the app's Rust open_file decodes.
  const decode = (bytes: Uint8Array) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  // `expected` is the documented change to a mixed document once it is
  // edited (src/editor/codemirror.ts, "Line endings"): every line break
  // becomes the kind that ends the most lines; on a tie LF, then CRLF, then
  // CR. Unedited, it is its own bytes.
  const extra: { name: string; text: string; expected?: string }[] = [
    { name: "(empty)", text: "" },
    { name: "(BOM, no trailing newline)", text: "\uFEFF# Title\n\nlast line" },
    { name: "(CRLF, no trailing newline)", text: "# Title\r\n\r\nlast line" },
    { name: "(CR only)", text: "# Title\r\rSome text.\r" },
    {
      name: "(mixed, mostly CRLF)",
      text: "a\r\nb\nc\r\n",
      expected: "a\r\nb\r\nc\r\n",
    },
    { name: "(mixed, mostly LF)", text: "a\nb\r\nc\n", expected: "a\nb\nc\n" },
    { name: "(mixed, mostly CR)", text: "a\rb\rc\n", expected: "a\rb\rc\r" },
    { name: "(mixed, LF and CRLF tie)", text: "a\nb\r\n", expected: "a\nb\n" },
    {
      name: "(mixed, CRLF and CR tie)",
      text: "a\r\nb\r",
      expected: "a\r\nb\r\n",
    },
    {
      name: "(mixed, one of each)",
      text: "one\rtwo\r\nthree\n",
      expected: "one\ntwo\nthree\n",
    },
  ];
  const inputs = [
    ...(await Promise.all(
      names.map(async (name) => ({
        name,
        text: decode(await readFile(join(dir, name))),
        expected: undefined,
      })),
    )),
    ...extra,
  ];
  const rows: {
    name: string;
    unedited: boolean;
    edited: boolean;
    asExpected: boolean;
  }[] = [];
  for (const { name, text, expected = text } of inputs) {
    const [unedited, edited] = await page.evaluate(async (md) => {
      window.harness.mount(md);
      const unedited = await window.harness.getMarkdown();
      // An edit at the end: one character added.
      const { view } = await window.harness.codeMirror();
      view.dispatch({ changes: { from: view.state.doc.length, insert: "X" } });
      return [unedited, await window.harness.getMarkdown()];
    }, text);
    rows.push({
      name,
      unedited: unedited === text,
      edited: edited === `${text}X`,
      asExpected: edited === `${expected}X`,
    });
  }
  console.log(`[${testInfo.project.name}] ${JSON.stringify(rows)}`);
  expect(rows.filter((r) => !r.unedited)).toEqual([]);
  expect(rows.filter((r) => !r.asExpected)).toEqual([]);
  // Once edited, only the mixed documents differ from their input beyond
  // the edit. 16-crlf.md is the corpus file with CRLF line endings.
  expect(names).toContain("16-crlf.md");
  expect(rows.filter((r) => !r.edited).map((r) => r.name)).toEqual(
    extra.filter((e) => e.expected !== undefined).map((e) => e.name),
  );
  expect(errors).toEqual([]);
});

/** Paste `text` into the editor, through CodeMirror's paste handler. */
async function paste(page: Page, text: string) {
  // A synthetic paste event, which CodeMirror handles as a real one
  // (@codemirror/view, handlers.paste): it reads the event's clipboardData.
  // Playwright can't put text on the clipboard in WebKit.
  await page.locator(".cm-content").evaluate((content, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    content.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

const LINE_ENDINGS = [
  { name: "CRLF", eol: "\r\n" },
  { name: "LF", eol: "\n" },
  { name: "CR", eol: "\r" },
] as const;

for (const { name, eol } of LINE_ENDINGS)
  test(`lines added to a ${name} document with Enter, a list continuation or a paste end in ${name}`, async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const lines = (...l: string[]) => l.join(eol);
    const doc = lines("# Title", "", "- item", "", "1. first", "", "2. second", "", "Last", "");
    await page.evaluate((md) => window.harness.mount(md), doc);
    expect(await getMarkdown(page)).toBe(doc);

    // Enter, then a typed line.
    await caretAtEndOf(page, "Last");
    await page.keyboard.press("Enter");
    await page.keyboard.type("typed");
    // The markdown keymap continues the tight list with one line break, and
    // the loose one with two, a blank line first. Live preview draws the
    // bullet item's `-` as a bullet while the caret is elsewhere.
    await caretAtEndOf(page, "• item");
    await page.keyboard.press("Enter");
    await page.keyboard.type("next");
    await caretAtEndOf(page, "2. second");
    await page.keyboard.press("Enter");
    await page.keyboard.type("third");
    // A paste with all three kinds of line break in it.
    await caretAtEndOf(page, "typed");
    await paste(page, "\npasted 1\r\npasted 2\rpasted 3");
    expect(await getMarkdown(page)).toBe(
      lines(
        "# Title",
        "",
        "- item",
        "- next",
        "",
        "1. first",
        "",
        "2. second",
        "",
        "3. third",
        "",
        "Last",
        "typed",
        "pasted 1",
        "pasted 2",
        "pasted 3",
        "",
      ),
    );
    // Each is a line of its own in the view. The caret is on the last
    // pasted line, so live preview hides the heading's `# ` and draws the
    // bullets (src/editor/livePreview/).
    await expect(page.locator(LINE)).toHaveText([
      "Title",
      "",
      "• item",
      "• next",
      "",
      "1. first",
      "",
      "2. second",
      "",
      "3. third",
      "",
      "Last",
      "typed",
      "pasted 1",
      "pasted 2",
      "pasted 3",
      "",
    ]);

    // Undo back to the file, and setMarkdown() to another line ending.
    for (let i = 0; i < 12; i++) await page.keyboard.press("ControlOrMeta+z");
    expect(await getMarkdown(page)).toBe(doc);
    const other = eol === "\n" ? "\r\n" : "\n";
    await page.evaluate((md) => window.harness.setMarkdown(md), `One${other}`);
    await caretAtEndOf(page, "One");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Two");
    expect(await getMarkdown(page)).toBe(`One${other}Two${other}`);
    expect(errors).toEqual([]);
  });

test("a mixed document is drawn line by line, and once edited, its lines and the ones added take its most common line ending", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // Mostly CRLF, with one LF and one CR (src/editor/codemirror.ts, "Line
  // endings").
  const doc = "# Mixed\r\n\r\nLF line\nCR line\rLast\r\n";
  await page.evaluate((md) => window.harness.mount(md), doc);
  await expect(page.locator(LINE)).toHaveText([
    "# Mixed",
    "",
    "LF line",
    "CR line",
    "Last",
    "",
  ]);
  // Unedited, its own bytes.
  expect(await getMarkdown(page)).toBe(doc);
  await caretAtEndOf(page, "LF line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("typed");
  await paste(page, "\npasted");
  expect(await getMarkdown(page)).toBe(
    "# Mixed\r\n\r\nLF line\r\ntyped\r\npasted\r\nCR line\r\nLast\r\n",
  );
  expect(errors).toEqual([]);
});

test("a real keystroke reaches getMarkdown and onChange; unsubscribing stops onChange", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(() => window.harness.mount("Hello\n"));
  expect(await changes(page)).toBe(0);
  await caretAtEndOf(page, "Hello");
  await page.keyboard.type("X");
  expect(await getMarkdown(page)).toBe("HelloX\n");
  const afterX = await changes(page);
  expect(afterX).toBeGreaterThan(0);

  // Enter and Backspace go through CodeMirror's keymap.
  await page.keyboard.press("Enter");
  await page.keyboard.type("Y");
  expect(await getMarkdown(page)).toBe("HelloX\nY\n");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect(await getMarkdown(page)).toBe("HelloX\n");
  const afterEdits = await changes(page);
  expect(afterEdits).toBeGreaterThan(afterX);

  await page.evaluate(() => window.harness.unsubscribe());
  await page.keyboard.type("Z");
  expect(await getMarkdown(page)).toBe("HelloXZ\n");
  expect(await changes(page)).toBe(afterEdits);
  expect(errors).toEqual([]);
});

test("undo, and list continuation from markdown()'s keymap", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(() => window.harness.mount("- item\n"));
  await caretAtEndOf(page, "- item");
  await page.keyboard.press("Enter");
  await page.keyboard.type("next");
  expect(await getMarkdown(page)).toBe("- item\n- next\n");
  // History may group the Enter with the typing; undo all of it.
  for (let i = 0; i < 3; i++) await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page)).toBe("- item\n");
  expect(errors).toEqual([]);
});

// A DOM change CodeMirror hasn't read yet must not be lost: it reads typed
// text in a MutationObserver callback, a microtask after the change.
// execCommand makes the change and lets the call follow in the same task.
test("getMarkdown and setMarkdown include an edit typed in the same task", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(() => window.harness.mount("Base\n"));
  await caretAtEndOf(page, "Base");
  expect(
    await page.evaluate(() => {
      document.execCommand("insertText", false, "a");
      return window.harness.getMarkdown();
    }),
  ).toBe("Basea\n");
  const afterRead = await changes(page);
  expect(afterRead).toBeGreaterThan(0);

  // Applied to the old document (onChange fires for it), then replaced.
  await page.evaluate(() => {
    document.execCommand("insertText", false, "b");
    return window.harness.setMarkdown("New\n");
  });
  expect(await changes(page)).toBeGreaterThan(afterRead);
  expect(await getMarkdown(page)).toBe("New\n");
  await caretAtEndOf(page, "New");
  await page.keyboard.type("XYZ");
  expect(await getMarkdown(page)).toBe("NewXYZ\n");
  expect(errors).toEqual([]);
});

test("setMarkdown replaces the document without calling onChange, with fresh undo history", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(() => window.harness.mount("# Title\n\nHello\n"));
  await page.evaluate(() => window.harness.setMarkdown("Replaced\n"));
  expect(await getMarkdown(page)).toBe("Replaced\n");
  expect(await changes(page)).toBe(0);
  await expect(page.locator(LINE)).toHaveText(["Replaced", ""]);

  // Typing still works and reports, and undo stops at the replacement.
  await caretAtEndOf(page, "Replaced");
  await page.keyboard.type("!");
  expect(await getMarkdown(page)).toBe("Replaced!\n");
  expect(await changes(page)).toBeGreaterThan(0);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page)).toBe("Replaced\n");
  expect(errors).toEqual([]);
});

// The first 3,000 characters are parsed when the state is created; the
// heading after them only by CodeMirror's background parser, a slice of which
// starts at least 100 ms later (src/editor/codemirror.ts). rendered() must
// wait for it, since the heading is drawn. Live preview hides the heading's
// `## ` once it is parsed (the caret is on the first line).
test("rendered() resolves once the drawn lines are highlighted and live-previewed, including ones only the background parser reaches", async ({
  page,
}, testInfo) => {
  const errors = await openHarness(page);
  const filler = "word ".repeat(700).trimEnd();
  const doc = `${filler}\n\n## Target heading\n\nAfter it.\n`;
  const result = await page.evaluate(async (md) => {
    // CodeMirror is in the shadow root of the host's child (codemirror.ts,
    // "Styles and the CSP").
    const heading = () =>
      [
        ...document
          .getElementById("host")!
          .firstElementChild!.shadowRoot!.querySelectorAll(".cm-line"),
      ].find((l) => l.textContent?.endsWith("Target heading"));
    const state = () => ({
      drawn: heading() !== undefined,
      highlighted: heading()?.querySelector("span") != null,
      text: heading()?.textContent ?? null,
    });
    const start = performance.now();
    window.harness.mount(md);
    const atMount = state();
    await window.harness.rendered();
    return {
      atMount,
      atRendered: state(),
      renderedMs: performance.now() - start,
    };
  }, doc);
  console.log(`[${testInfo.project.name}] ${JSON.stringify(result)}`);
  // At mount it may not even be drawn: CodeMirror places lines from
  // estimated heights until its first measure. If it is, it's unparsed, so
  // its syntax shows.
  expect(result.atMount.highlighted).toBe(false);
  expect([null, "## Target heading"]).toContain(result.atMount.text);
  expect(result.atRendered).toEqual({
    drawn: true,
    highlighted: true,
    text: "Target heading",
  });

  // And after an edit, and after setMarkdown.
  await caretAtEndOf(page, "After it.");
  await page.keyboard.type("!");
  expect(await page.evaluate(() => window.harness.rendered())).toBeUndefined();
  await page.evaluate(() => window.harness.setMarkdown("# Again\n"));
  expect(await page.evaluate(() => window.harness.rendered())).toBeUndefined();
  await expect(page.locator(LINE).first().locator("span").first()).toBeAttached();
  expect(errors).toEqual([]);
});

// GFM, not markdown()'s default CommonMark: CommonMark has no ~~strikethrough~~.
test("the grammar is GFM: strikethrough is highlighted", async ({ page }) => {
  const errors = await openHarness(page);
  await page.evaluate(async () => {
    window.harness.mount("Some ~~struck~~ text\n");
    await window.harness.rendered();
  });
  const decoration = await page
    .locator(LINE)
    .first()
    .locator("span", { hasText: "struck" })
    .first()
    .evaluate((el) => getComputedStyle(el).textDecorationLine);
  expect(decoration).toBe("line-through");
  expect(errors).toEqual([]);
});

// Long enough that the background parser never reaches the end: it stops
// 100,000 characters past the drawn lines.
test("parseAll() leaves a tree covering the whole document", async ({
  page,
}, testInfo) => {
  const errors = await openHarness(page);
  const para = "Filler paragraph text, long enough to wrap a little. ".repeat(4);
  const doc = `${`${para}\n\n`.repeat(2000)}## Last heading\n`;
  expect(doc.length).toBeGreaterThan(300_000);

  // At the end, straight after scrolling there, with and without parseAll().
  const lastHeadingAfterScroll = (parseAll: boolean) =>
    page.evaluate(
      async ({ md, parseAll }) => {
        window.scrollTo(0, 0);
        window.harness.mount(md);
        await window.harness.rendered();
        const start = performance.now();
        if (parseAll) await window.harness.parseAll();
        const parseMs = performance.now() - start;
        window.scrollTo(0, document.documentElement.scrollHeight);
        // CodeMirror redraws on the scroll event, then measures in a frame.
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        const line = [
          ...document
            .getElementById("host")!
            .firstElementChild!.shadowRoot!.querySelectorAll(".cm-line"),
        ].find((l) => l.textContent?.endsWith("Last heading"));
        return {
          parseMs,
          drawn: line !== undefined,
          highlighted: line?.querySelector("span") != null,
          text: line?.textContent ?? null,
        };
      },
      { md: doc, parseAll },
    );
  const without = await lastHeadingAfterScroll(false);
  const withParse = await lastHeadingAfterScroll(true);
  console.log(
    `[${testInfo.project.name}] ${doc.length} chars; without parseAll: ${JSON.stringify(without)}; with: ${JSON.stringify(withParse)}`,
  );
  // Parsed, so live preview hides the `## `.
  expect(withParse).toMatchObject({
    drawn: true,
    highlighted: true,
    text: "Last heading",
  });
  // Not asserted: without parseAll the line is normally drawn unhighlighted,
  // with its `## ` showing, until the background parser's next slice (100 ms
  // or more later).
  expect(errors).toEqual([]);
});

test("rendered() rejects once destroyed, and destroy() empties the host", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(() => window.harness.mount("# Title\n\nHello\n"));
  const destroyedFirst = await page.evaluate(() => {
    const rendered = window.harness.rendered();
    window.harness.destroy();
    return rendered.then(
      () => "resolved",
      (err: unknown) => String(err),
    );
  });
  expect(destroyedFirst).toBe("Error: the editor was destroyed");
  expect(await page.evaluate(() => window.harness.hostHTML())).toBe("");
  await expect(page.locator(".cm-editor")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("bridge: load a document, read it back, and the parseAll option", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(`${BRIDGE}/`);
  await page.waitForFunction(() => window.__mdTest !== undefined);
  const doc = "# Bridge smoke\n\nHello **world**.\n\n- one\n- two\n";

  for (const parseAll of [false, true]) {
    const timing = await page.evaluate(
      ({ md, parseAll }) => window.__mdTest!.loadMarkdown(md, { parseAll }),
      { md: doc, parseAll },
    );
    console.log(`[${testInfo.project.name}] parseAll ${parseAll}: ${JSON.stringify(timing)}`);
    const order = [
      timing.start,
      timing.mounted,
      timing.shown,
      ...(parseAll ? [timing.parsed!] : []),
      timing.frame,
      timing.painted,
      timing.rendered,
      timing.renderedFrame,
      timing.renderedPainted,
    ];
    expect(order.every(Number.isFinite)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect("parsed" in timing).toBe(parseAll);
    await expect(page.locator(".editor-host .cm-content")).toBeVisible();
    await expect(page.locator(`.editor-host ${LINE}`).first()).toHaveText(
      "# Bridge smoke",
    );
    expect(await page.evaluate(() => window.__mdTest!.getMarkdown())).toBe(doc);
  }
  expect(errors).toEqual([]);
});
