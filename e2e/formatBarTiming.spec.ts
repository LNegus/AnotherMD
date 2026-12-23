import { expect, type Page, test } from "@playwright/test";
import type { Held } from "./formatBarPage.ts";
import { expectTabs, openTab, start } from "./appTabs.ts";

// When the formatting toolbar is drawn (src/FormatBar.tsx, "When it is
// read"). It reads the selection WAIT_MS (100 ms) after the last change to
// it or to the text, so a key's own frame never draws it, and a run of keys
// draws it once, after the run, as the run left it (drawn in the key's
// frame, Enter and `#` missed a frame in the 5 MB file). A press decides
// from the selection as it is at the press, not as the toolbar last drew
// it: a press in the same task as a key, so before any frame, acts, or
// doesn't, as the key left the selection. A read still waiting never draws
// a tab that is no longer shown. In the App on the model of the Rust
// commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

const PAGE = "/e2e/formatBarPage.ts";
type PageHelpers = typeof import("./formatBarPage.ts");

/** Longer than the toolbar's wait (WAIT_MS, 100 ms), with room to spare. */
const SETTLE_MS = 400;

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });
const headingButton = (page: Page) => bar(page).getByRole("button", { name: /^Heading: / });
const menu = (page: Page) => page.getByRole("menu", { name: "Heading" });

const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

const BOLD = "Bold (Ctrl+B)";
const BULLET = "Bullet list (Ctrl+Shift+8)";
const TASK = "Task list (Ctrl+Shift+9)";
const QUOTE = "Quote";

/** What the bar shows: the pressed and disabled buttons, and the level. */
interface Shows {
  heading: string;
  pressed: string[];
  disabled: string[];
}

/** What the bar shows now; `heading` is `disabled` if its button is. */
async function shows(page: Page): Promise<Shows> {
  const state = await bar(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((b) => ({
        name: b.getAttribute("aria-label") ?? "",
        pressed: b.getAttribute("aria-pressed") === "true",
        disabled: b.getAttribute("aria-disabled") === "true",
      })),
    );
  const heading = state.find((b) => b.name.startsWith("Heading: "))!;
  const others = state.filter((b) => b !== heading);
  return {
    heading: heading.disabled ? "disabled" : heading.name.replace(/^Heading: /, ""),
    pressed: others.filter((b) => b.pressed).map((b) => b.name),
    disabled: others.filter((b) => b.disabled).map((b) => b.name),
  };
}

declare global {
  interface Window {
    /** watch()'s notes: the toolbar's changes, and each key's window. */
    __toolbarTiming?: { draws: number[]; keys: { from: number; to: number }[] };
  }
}

/**
 * From now on, note in the page each change to the toolbar's DOM, and each
 * key's window: from its keydown, before the editor has it, to the first
 * task after the frame that draws what it did, as the benchmarks time a
 * key (src/testBridge.ts, KeystrokeSample). The frame callback asked for
 * here runs before the editor's, which it asks for as it takes the key,
 * and the task after that frame runs after both, and after what they
 * drew.
 */
const watch = (page: Page) =>
  page.evaluate(() => {
    const draws: number[] = [];
    const keys: { from: number; to: number }[] = [];
    new MutationObserver(() => draws.push(performance.now())).observe(
      document.querySelector(".format-bar")!,
      { subtree: true, childList: true, attributes: true, characterData: true },
    );
    // A message task, as the bridge's, since a timer's can be clamped.
    const channel = new MessageChannel();
    const after: (() => void)[] = [];
    channel.port1.onmessage = () => after.shift()?.();
    window.addEventListener(
      "keydown",
      () => {
        const key = { from: performance.now(), to: NaN };
        keys.push(key);
        requestAnimationFrame(() => {
          after.push(() => (key.to = performance.now()));
          channel.port2.postMessage(null);
        });
      },
      true,
    );
    window.__toolbarTiming = { draws, keys };
  });

/** watch()'s notes since the last call, which are then cleared. */
const notes = (page: Page) =>
  page.evaluate(() => {
    const timing = window.__toolbarTiming!;
    const taken = { draws: [...timing.draws], keys: [...timing.keys] };
    timing.draws.length = 0;
    timing.keys.length = 0;
    return taken;
  });

/**
 * Type `text` with no pause between the keys, and check how the toolbar
 * was drawn for it: never in a key's window, and at least once after the
 * last key's frame, showing `then`. A run that fast draws it once; a
 * second time is allowed, for a pause between two of Playwright's keys
 * longer than the wait, on a machine that is busy.
 */
async function typeRun(page: Page, keys: string[], then: Shows) {
  await notes(page);
  for (const key of keys) {
    if (key.length === 1) await page.keyboard.type(key);
    else await page.keyboard.press(key);
  }
  await expect.poll(() => shows(page)).toEqual(then);
  await page.waitForTimeout(SETTLE_MS);
  expect(await shows(page)).toEqual(then);
  const { draws, keys: windows } = await notes(page);
  expect(windows).toHaveLength(keys.length);
  for (const window of windows) expect(window.to).toBeGreaterThan(window.from);
  const inAKeysFrame = draws.filter((t) => windows.some((k) => t >= k.from && t <= k.to));
  expect(inAKeysFrame).toEqual([]);
  expect(draws.length).toBeGreaterThanOrEqual(1);
  expect(draws.length).toBeLessThanOrEqual(2);
  expect(draws.at(-1)!).toBeGreaterThan(windows.at(-1)!.to);
  test.info().annotations.push({
    type: "draws",
    description: `${keys.length} keys, toolbar drawn ${draws.length} time(s), the last ${Math.round(draws.at(-1)! - windows.at(-1)!.from)} ms after the last keydown`,
  });
}

test("typing: no key's frame draws the toolbar, and a fast run of keys that ends on a heading, then on a list item, draws it once, after the run, as the run left it", async ({
  page,
}) => {
  const file = "/fake/run.md";
  errors = await start(page, { files: { [file]: "one\n" } });
  await openTab(page, file);
  await select(page, 3);
  await expect.poll(() => shows(page)).toEqual({ heading: "Normal text", pressed: [], disabled: [] });
  await watch(page);

  // Normal text, then Heading 1 at `#`, then Heading 2: drawn in the
  // keys' frames, that was two changes.
  await typeRun(page, ["Enter", ..."## A title"], {
    heading: "Heading 2",
    pressed: [],
    disabled: [],
  });
  // Normal text after Enter, a bullet list at `-`, and a task list at
  // `]`: three.
  await typeRun(page, ["Enter", ..."- [ ] a task"], {
    heading: "Normal text",
    pressed: [TASK],
    disabled: [],
  });
  expect((await held(page)).doc).toBe("one\n## A title\n- [ ] a task¦\n");
  // A lone key shows too: back up onto the heading.
  await typeRun(page, ["ArrowUp"], { heading: "Heading 2", pressed: [], disabled: [] });
});

/** A paragraph, then a table, whose last row ends the document. */
const TABLE = "Some words\n\n| a | b |\n|---|---|\n| 1 | 2 |";
/** A paragraph, then a fenced code block, open to the document's end. */
const CODE = "Some words\n\n```\ncode";

/**
 * In one task: send the editor the keydown of Ctrl+`key` (End or Home), as
 * a key held down would reach CodeMirror's keymap, which moves the caret
 * to the document's end or start; then press each of `presses` on the
 * toolbar (the Heading menu's button, or a button by its name). Resolves
 * to whether each was drawn disabled as it was pressed.
 */
const keyThenPress = (page: Page, key: "End" | "Home", presses: string[]) =>
  page.evaluate(
    ({ key, presses }) => {
      let editor = document.activeElement;
      while (editor?.shadowRoot?.activeElement) editor = editor.shadowRoot.activeElement;
      if (!editor?.classList.contains("cm-content")) throw new Error("the editor hasn't the focus");
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code: key,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      return presses.map((name) => {
        const button = document.querySelector<HTMLButtonElement>(
          name === "heading" ? ".format-bar .format-heading" : `.format-bar [aria-label="${name}"]`,
        )!;
        const drawnDisabled = button.getAttribute("aria-disabled") === "true";
        button.click();
        return drawnDisabled;
      });
    },
    { key, presses },
  );

/** `doc` with the caret marked at `at`, as held() gives it. */
const caret = (doc: string, at: number) => `${doc.slice(0, at)}¦${doc.slice(at)}`;

test("a press straight after a key that puts the caret on a table's row: the Heading menu doesn't open, and Bullet list does nothing", async ({
  page,
}) => {
  const file = "/fake/onto-table.md";
  errors = await start(page, { files: { [file]: TABLE } });
  await openTab(page, file);
  await select(page, 0);
  await expect.poll(() => shows(page)).toEqual({ heading: "Normal text", pressed: [], disabled: [] });
  // Drawn as the paragraph was, at the presses.
  expect(await keyThenPress(page, "End", ["heading", BULLET])).toEqual([false, false]);
  await page.waitForTimeout(SETTLE_MS);
  await expect(menu(page)).toHaveCount(0);
  expect(await held(page)).toEqual({ doc: caret(TABLE, TABLE.length), undo: 0, focused: true });
  expect(await shows(page)).toEqual({
    heading: "disabled",
    pressed: [],
    disabled: [BULLET, "Numbered list (Ctrl+Shift+7)", TASK, QUOTE],
  });
});

test("a press straight after a key that takes the caret off a table's row: Bullet list acts", async ({
  page,
}) => {
  const file = "/fake/off-table.md";
  errors = await start(page, { files: { [file]: TABLE } });
  await openTab(page, file);
  await select(page, TABLE.length);
  await expect(headingButton(page)).toBeDisabled();
  // Drawn as the table's row was, at the press.
  expect(await keyThenPress(page, "Home", [BULLET])).toEqual([true]);
  await expect.poll(async () => (await held(page)).doc).toBe(`- ¦${TABLE}`);
  expect((await held(page)).undo).toBe(1);
  await expect.poll(() => shows(page)).toEqual({
    heading: "Normal text",
    pressed: [BULLET],
    disabled: [],
  });
});

test("a press straight after a key that puts the caret in a code block: the Heading menu doesn't open, and Bold does nothing", async ({
  page,
}) => {
  const file = "/fake/into-code.md";
  errors = await start(page, { files: { [file]: CODE } });
  await openTab(page, file);
  await select(page, 0);
  await expect.poll(() => shows(page)).toEqual({ heading: "Normal text", pressed: [], disabled: [] });
  expect(await keyThenPress(page, "End", ["heading", BOLD])).toEqual([false, false]);
  await page.waitForTimeout(SETTLE_MS);
  await expect(menu(page)).toHaveCount(0);
  expect(await held(page)).toEqual({ doc: caret(CODE, CODE.length), undo: 0, focused: true });
  await expect(bar(page).getByRole("button", { name: BOLD, exact: true })).toBeDisabled();
  await expect(headingButton(page)).toBeDisabled();
});

test("a press straight after a key that takes the caret out of a code block: the Heading menu opens on the line's level, and Quote acts", async ({
  page,
}) => {
  const file = "/fake/out-of-code.md";
  errors = await start(page, { files: { [file]: CODE } });
  await openTab(page, file);
  await select(page, CODE.length);
  await expect(headingButton(page)).toBeDisabled();
  // The menu, drawn disabled as the code block's line was.
  expect(await keyThenPress(page, "Home", ["heading"])).toEqual([true]);
  await expect(menu(page)).toBeVisible();
  const level = menu(page).getByRole("menuitemradio", { name: "Normal text (Ctrl+Alt+0)" });
  await expect(level).toHaveAttribute("aria-checked", "true");
  await expect(level).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  expect((await held(page)).undo).toBe(0);

  // Quote, from the code block again.
  await select(page, CODE.length);
  await expect(headingButton(page)).toBeDisabled();
  expect(await keyThenPress(page, "Home", [QUOTE])).toEqual([true]);
  await expect.poll(async () => (await held(page)).doc).toBe(`> ¦${CODE}`);
  expect((await held(page)).undo).toBe(1);
  await expect.poll(() => shows(page)).toEqual({
    heading: "Normal text",
    pressed: [QUOTE],
    disabled: [],
  });
});

test("by real input, a key then a click at once: onto a table's row the Heading menu doesn't open, and off it Bullet list acts", async ({
  page,
}) => {
  const file = "/fake/real-input.md";
  errors = await start(page, { files: { [file]: TABLE } });
  await openTab(page, file);
  await select(page, 0);
  await expect.poll(() => shows(page)).toEqual({ heading: "Normal text", pressed: [], disabled: [] });
  const centre = async (name: string) => {
    const box = (await (name === "heading"
      ? headingButton(page)
      : bar(page).getByRole("button", { name, exact: true })
    ).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const heading = await centre("heading");
  const bullet = await centre(BULLET);
  // Whether the pressed control was drawn disabled as the pointer went
  // down on it: the race isn't certain to be met, since the click comes
  // from another process, so it is noted, not checked.
  await page.evaluate(() => {
    const seen: boolean[] = [];
    document.addEventListener(
      "pointerdown",
      (e) => {
        const control = (e.target as Element).closest("button");
        seen.push(control?.getAttribute("aria-disabled") === "true");
      },
      true,
    );
    (window as unknown as { __seen: boolean[] }).__seen = seen;
  });

  await page.keyboard.press("Control+End");
  await page.mouse.click(heading.x, heading.y);
  await page.waitForTimeout(SETTLE_MS);
  await expect(menu(page)).toHaveCount(0);
  expect(await held(page)).toEqual({ doc: caret(TABLE, TABLE.length), undo: 0, focused: true });
  await expect(headingButton(page)).toBeDisabled();

  await page.keyboard.press("Control+Home");
  await page.mouse.click(bullet.x, bullet.y);
  await expect.poll(async () => (await held(page)).doc).toBe(`- ¦${TABLE}`);
  expect((await held(page)).undo).toBe(1);

  const seen = await page.evaluate(() => (window as unknown as { __seen: boolean[] }).__seen);
  test.info().annotations.push({
    type: "drawn at the press",
    description: `Heading menu ${seen[0] ? "disabled" : "enabled (the toolbar hadn't caught up)"}; Bullet list ${seen[1] ? "disabled (the toolbar hadn't caught up)" : "enabled"}`,
  });
});

/**
 * Record each Heading level the toolbar shows from now on, in the page, as
 * it is drawn: in the Heading menu's name, `Heading: Heading 1`.
 */
const watchLabels = (page: Page) =>
  page.evaluate(() => {
    const labels: string[] = [];
    const read = () => {
      const label = document.querySelector(".format-bar .format-heading")?.getAttribute("aria-label");
      const name = (label ?? "").replace(/^Heading: /, "");
      if (labels.at(-1) !== name) labels.push(name);
    };
    read();
    new MutationObserver(read).observe(document.querySelector(".format-bar")!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });
    (window as unknown as { __labels: string[] }).__labels = labels;
  });

const labels = (page: Page) =>
  page.evaluate(() => [...(window as unknown as { __labels: string[] }).__labels]);

/** In one task: Ctrl+Home to the editor, then Ctrl with `key` to the window. */
const homeThenAppKey = (page: Page, key: { key: string; code: string }) =>
  page.evaluate((key) => {
    let editor = document.activeElement;
    while (editor?.shadowRoot?.activeElement) editor = editor.shadowRoot.activeElement;
    if (!editor?.classList.contains("cm-content")) throw new Error("the editor hasn't the focus");
    const init = { ctrlKey: true, bubbles: true, cancelable: true };
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", code: "Home", ...init }));
    window.dispatchEvent(new KeyboardEvent("keydown", { ...key, ...init }));
  }, key);

test("a read still waiting as its tab is switched or closed, or the toolbar hidden, is dropped: the toolbar shows the tab shown, never the one left", async ({
  page,
}) => {
  const A = "/fake/A.md";
  const B = "/fake/B.md";
  const textA = "# A title\n\nplain\n";
  errors = await start(page, { files: { [A]: textA, [B]: "## B title\n" } });
  await openTab(page, A);
  await openTab(page, B);
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Heading 2");

  // Switched: Ctrl+Home in A, onto its heading, and Ctrl+Tab to B, in one
  // task, before A's toolbar is read again.
  await page.keyboard.press("Control+1");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await select(page, textA.indexOf("plain") + 2);
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Normal text");
  await watchLabels(page);
  await homeThenAppKey(page, { key: "Tab", code: "Tab" });
  await expectTabs(page, ["A.md", "[B.md]"]);
  await page.waitForTimeout(SETTLE_MS);
  expect(await labels(page)).toEqual(["Normal text", "Heading 2"]);
  // A was moved, and shows it once it is shown again.
  await page.keyboard.press("Control+1");
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Heading 1");
  expect((await held(page)).doc).toBe(`¦${textA}`);

  // Hidden: Ctrl+Home in A, and the toolbar turned off (Settings), in one
  // task. Shown again, it shows A as it is.
  await select(page, textA.indexOf("plain") + 2);
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Normal text");
  await page.evaluate(async (url) => {
    const { setSetting } = (await import(url)) as typeof import("../src/settings.ts");
    let editor = document.activeElement;
    while (editor?.shadowRoot?.activeElement) editor = editor.shadowRoot.activeElement;
    if (!editor?.classList.contains("cm-content")) throw new Error("the editor hasn't the focus");
    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Home",
        code: "Home",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    setSetting("formatBar", false);
  }, "/src/settings.ts");
  await expect(bar(page)).toHaveCount(0);
  await page.waitForTimeout(SETTLE_MS);
  await page.evaluate(async (url) => {
    const { setSetting } = (await import(url)) as typeof import("../src/settings.ts");
    setSetting("formatBar", true);
  }, "/src/settings.ts");
  await expect(bar(page)).toBeVisible();
  expect(await shows(page)).toEqual({ heading: "Heading 1", pressed: [], disabled: [] });

  // Closed: the same, with Ctrl+W, which closes A at once, as it has no
  // unsaved changes. Whatever A showed as it closed, B's toolbar shows B.
  await select(page, textA.indexOf("plain") + 2);
  await expect(headingButton(page)).toHaveAccessibleName("Heading: Normal text");
  await watchLabels(page);
  await homeThenAppKey(page, { key: "w", code: "KeyW" });
  await expectTabs(page, ["[B.md]"]);
  await page.waitForTimeout(SETTLE_MS);
  const shown = await labels(page);
  expect(shown.at(-1)).toBe("Heading 2");
  expect(shown.slice(shown.indexOf("Heading 2"))).toEqual(["Heading 2"]);
  expect(await shows(page)).toEqual({ heading: "Heading 2", pressed: [], disabled: [] });
});
