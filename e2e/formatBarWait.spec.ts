import { expect, type Page, test } from "@playwright/test";
import type { Held } from "./formatBarPage.ts";
import { openTab, start } from "./appTabs.ts";

// The formatting toolbar in a long document the parse hasn't reached
// (src/editor/format.ts, "The wait"; src/FormatBar.tsx). Its read waits for
// the parser no longer than a key does, and past that shows what the tree
// the editor has can say; a press of one of its buttons, which reads, acts
// and reads again, waits no longer than one key either; and once the
// background parse reaches the caret, the toolbar reads again by itself and
// shows the caret's formats. The reported document: one list of 400,000
// items, `- item N`, about 5 MB, and a last item `- word`, with the caret
// on `word` and the view left at the top. In the App on the model of the
// Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

/** The longest a press may take, as e2e/formatWait.spec.ts's, in ms. */
const LIMIT = 400;

const PAGE = "/e2e/formatBarPage.ts";
type PageHelpers = typeof import("./formatBarPage.ts");

const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });
const BULLET = "Bullet list (Ctrl+Shift+8)";
const BOLD = "Bold (Ctrl+B)";

/** The names of the toolbar's pressed buttons. */
const pressed = (page: Page) =>
  bar(page)
    .getByRole("button", { pressed: true })
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label") ?? ""));

/**
 * Open a file of one list of `count` items, `- item N`, and a last item
 * `- word`, with the caret first in the first item, then on `word`
 * without scrolling; once the toolbar has read each. Its text.
 */
async function openList(page: Page, count: number): Promise<string> {
  const items = Array.from({ length: count }, (_, i) => `- item ${i}`);
  const text = `${items.join("\n")}\n- word`;
  const file = "/fake/list.md";
  errors = await start(page, { files: { [file]: text } });
  await openTab(page, file);
  await select(page, 2);
  await expect.poll(() => pressed(page)).toEqual([BULLET]);
  // On `word`, past the parse. The toolbar's read gives up, and shows what
  // the tree it has can say: no list.
  await select(page, text.length - 2);
  await expect.poll(() => pressed(page)).toEqual([]);
  return text;
}

test("on the last item of one long list, a press of Bold, which reads, acts and reads again, waits no longer than one key, and does nothing", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openList(page, 400_000);
  // Past the toolbar's own read, so the press waits as long as it can.
  await page.waitForTimeout(300);
  const took = await page.evaluate(async (name) => {
    const button = document.querySelector<HTMLButtonElement>(`.format-bar [aria-label="${name}"]`)!;
    const start = performance.now();
    button.click();
    await new Promise<void>((done) =>
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done();
        channel.port2.postMessage(null);
      }),
    );
    return Math.round(performance.now() - start);
  }, BOLD);
  test.info().annotations.push({ type: "time", description: `a press of Bold far past the parse: ${took} ms` });
  expect(took).toBeLessThan(LIMIT);
  await page.waitForTimeout(300);
  const after = await held(page);
  expect(after.doc.endsWith("- item 399999\n- wo¦rd")).toBe(true);
  expect(after.undo).toBe(0);
  expect(await pressed(page)).toEqual([]);
});

test("once the background parse reaches the caret, the toolbar reads again by itself, and shows the list item", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Shorter, so that CodeMirror's background parse gets to its end within
  // the 3 s it parses for before it stops for a while (@codemirror/
  // language, ParseWorker); still far more than the read's wait parses.
  await openList(page, 150_000);
  // The caret scrolled into view, as it is once the user goes there: the
  // background parse goes on to it, and the toolbar shows the list item
  // once it is there, with nothing more done here.
  await page.evaluate(async (url) => {
    // The editor module's viewIn(), as far as this reads it.
    const editor = (await import(url)) as {
      viewIn: (host: HTMLElement) => {
        view: { state: { selection: { main: { head: number } } }; dispatch(spec: object): void };
        EditorView: { scrollIntoView(pos: number): unknown };
      } | null;
    };
    const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
      (element) => element.style.display !== "none",
    )!;
    const { view, EditorView } = editor.viewIn(host)!;
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
  }, "/src/editor/codemirror.ts");
  await expect.poll(() => pressed(page), { timeout: 30_000 }).toEqual([BULLET]);
  // And now Bold acts.
  await bar(page).getByRole("button", { name: BOLD }).click();
  await expect.poll(async () => (await held(page)).doc.slice(-11)).toBe("- **wo¦rd**");
});
