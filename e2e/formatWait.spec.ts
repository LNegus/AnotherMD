import { expect, type Page, test } from "@playwright/test";
import { openHarness } from "./format.ts";

// The formatting keys and Editor.formats() wait for the parse no longer
// than any other key (src/editor/format.ts, "The wait"): MAX_KEY_WAIT_MS
// (100 ms) in all. The reported document is one list of 400,000 items,
// `- item N`, about 5 MB, and a last item `- word`, with the caret on
// `word` and the view left at the top: no line in the list is a place the
// parse from near the caret could start, so a press parsed the whole
// document on, and held the page for 2.2 s in Chromium and 2.7 s in WebKit.
// Past the wait a press does nothing, and formats() says what the tree the
// editor has can say; once the parse is there, both act as before.
//
// Each time is from the keydown, or the caret's move, to the first task
// after the next frame. The limit is loose, as e2e/robustness.spec.ts's
// for Enter is, since the machine is shared; each time is recorded as an
// annotation.

/** The longest a press or a read here may take, in ms. */
const LIMIT = 400;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

function note(label: string, value: unknown) {
  test.info().annotations.push({ type: "time", description: `${label}: ${JSON.stringify(value)}` });
}

/**
 * Mount the reported document, made in the page, with the caret on `word`
 * (`"word"`) or on the first item (`"top"`), without scrolling, and the
 * focus. Its length, and how far the tree reaches.
 */
const mountList = (page: Page, caret: "word" | "top") =>
  page.evaluate(async (caret) => {
    const items = Array.from({ length: 400_000 }, (_, i) => `- item ${i}`);
    const md = `${items.join("\n")}\n- word`;
    window.harness.mount(md);
    const { view, syntaxTree } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: caret === "word" ? md.length - 2 : 2 } });
    view.focus();
    return { length: md.length, tree: syntaxTree(view.state).length };
  }, caret);

/** The document's last `chars` characters. */
const tail = (page: Page, chars: number) =>
  page.evaluate(async (chars) => {
    const { view } = await window.harness.codeMirror();
    const { doc } = view.state;
    return doc.sliceString(doc.length - chars);
  }, chars);

/** How many undo steps the editor has. */
const undoSteps = (page: Page) =>
  page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    return undoDepth(view.state);
  });

declare global {
  interface Window {
    /** keyToFrame()'s time, once it has one. */
    __keyFrame?: number | null;
  }
}

/**
 * Press `key`, and the time from its keydown, before the editor has it, to
 * the first task after the next frame, in ms.
 */
async function keyToFrame(page: Page, key: string): Promise<number> {
  await page.evaluate((name) => {
    window.__keyFrame = null;
    const channel = new MessageChannel();
    const listener = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== name) return;
      window.removeEventListener("keydown", listener, true);
      const start = performance.now();
      requestAnimationFrame(() => {
        channel.port1.onmessage = () => (window.__keyFrame = performance.now() - start);
        channel.port2.postMessage(null);
      });
    };
    window.addEventListener("keydown", listener, true);
  }, key.split("+").at(-1)!.toLowerCase());
  await page.keyboard.press(key);
  const took = await page.waitForFunction(() => window.__keyFrame ?? null);
  return Math.round((await took.jsonValue()) as number);
}

test("Ctrl+B on the last item of one long list, far past the parse, gives up within a key's wait and does nothing; once parsed, it bolds the word", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { length, tree } = await mountList(page, "word");
  expect(length - tree).toBeGreaterThan(4_000_000);
  const took = await keyToFrame(page, "Control+b");
  note("Ctrl+B far past the parse", took);
  expect(took).toBeLessThan(LIMIT);
  // Nothing, as a key that gives up: no edit, no undo step.
  expect(await tail(page, 20)).toBe("- item 399999\n- word");
  expect(await undoSteps(page)).toBe(0);

  // Once the parse is there, as before: one undo step.
  await page.evaluate(() => window.harness.parseAll());
  await page.keyboard.press("Control+b");
  expect(await tail(page, 24)).toBe("- item 399999\n- **word**");
  expect(await undoSteps(page)).toBe(1);
  await page.keyboard.press("Control+b");
  expect(await tail(page, 20)).toBe("- item 399999\n- word");
});

test("formats() after a caret move far past the parse gives up within a key's wait, and says what the tree it has can say; once parsed, it reads the list item", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { length, tree } = await mountList(page, "top");
  expect(length - tree).toBeGreaterThan(4_000_000);
  // The caret moved onto `word`, then the read, in one task, as the
  // toolbar reads; timed to the next frame.
  const read = await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const start = performance.now();
    view.dispatch({ selection: { anchor: view.state.doc.length - 2 } });
    const formats = window.harness.formats();
    await new Promise<void>((done) =>
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done();
        channel.port2.postMessage(null);
      }),
    );
    return { ms: Math.round(performance.now() - start), formats };
  });
  note("formats() far past the parse", read.ms);
  expect(read.ms).toBeLessThan(LIMIT);
  // The tree stops long before the caret: no list there to read, and
  // nothing it could say is disabled.
  expect(read.formats).toMatchObject({ bold: false, heading: 0, list: null, disabled: [] });

  await page.evaluate(() => window.harness.parseAll());
  expect(await page.evaluate(() => window.harness.formats())).toMatchObject({
    bold: false,
    list: "bullet",
    disabled: [],
  });
});
