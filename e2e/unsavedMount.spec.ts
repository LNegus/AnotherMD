import { expect, type Page, test } from "@playwright/test";
import type * as EditorModule from "../src/editor/index.ts";

// Two parts of the editor module's interface for unsaved text kept and
// brought back: mount()'s `unsaved` option, for a document that is unsaved
// text rather than a file's, and Editor.length(). The page is the editor
// harness's, which loads the module; the editor here is mounted by the
// test itself, in a host of its own, since the harness mounts none as
// unsaved.

interface Mounted {
  editor: EditorModule.Editor;
  /** Each onModifiedChange() call's value, in order. */
  modified: boolean[];
}

declare global {
  interface Window {
    mounted: Mounted;
  }
}

async function mount(page: Page, markdown: string, unsaved: boolean) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.evaluate(
    async ({ url, markdown, unsaved }) => {
      const module = (await import(/* @vite-ignore */ url)) as typeof EditorModule;
      const host = document.createElement("div");
      host.id = "own";
      document.body.append(host);
      const mounted: Mounted = {
        editor: module.mount(host, markdown, { unsaved }),
        modified: [],
      };
      mounted.editor.onModifiedChange((now) => mounted.modified.push(now));
      window.mounted = mounted;
    },
    { url: "/src/editor/index.ts", markdown, unsaved },
  );
  return errors;
}

const getMarkdown = (page: Page) =>
  page.evaluate(() => window.mounted.editor.getMarkdown());
const length = (page: Page) =>
  page.evaluate(() => window.mounted.editor.length());
const modified = (page: Page) =>
  page.evaluate(() => window.mounted.modified);

/** Type `text` at the end of the document's first line. */
async function typeAtEnd(page: Page, text: string) {
  await page.locator("#own .cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

test("a document mounted as unsaved text is modified until a save names its text, whatever is typed or undone", async ({
  page,
}) => {
  const kept = "Kept\r\ntext\r\n";
  const errors = await mount(page, kept, true);
  // Exactly the text given, though nothing was saved.
  expect(await getMarkdown(page)).toBe(kept);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+z");
  expect(await getMarkdown(page)).toBe(kept);
  // Never unmodified: undo back to the text given isn't the saved text.
  expect(await modified(page)).toEqual([]);
  // Nothing more to undo: its history starts at the text given.
  await page.keyboard.press("Control+z");
  expect(await getMarkdown(page)).toBe(kept);

  // Saved as it is, unedited: unmodified from then on, as any document.
  await page.evaluate(async () => {
    const { editor } = window.mounted;
    editor.markSaved(await editor.getMarkdown());
  });
  expect(await modified(page)).toEqual([false]);
  expect(await getMarkdown(page)).toBe(kept);
  await typeAtEnd(page, "?");
  expect(await getMarkdown(page)).toBe("Kept?\r\ntext\r\n");
  await page.keyboard.press("Control+z");
  expect(await modified(page)).toEqual([false, true, false]);
  expect(errors).toEqual([]);
});

test("a save of an edited document mounted as unsaved text clears its marker, and text typed during the save keeps it", async ({
  page,
}) => {
  const errors = await mount(page, "Kept\n", true);
  await typeAtEnd(page, "!");
  const saving = await getMarkdown(page);
  expect(saving).toBe("Kept!\n");
  await page.keyboard.type("?");
  await page.evaluate((saving) => window.mounted.editor.markSaved(saving), saving);
  expect(await modified(page)).toEqual([]);
  await page.keyboard.press("Backspace");
  expect(await modified(page)).toEqual([false]);
  expect(errors).toEqual([]);
});

for (const [name, text] of [
  ["LF", "One\ntwo\nthree\n"],
  ["CRLF", "One\r\ntwo\r\nthree\r\n"],
  ["mixed line endings", "One\r\ntwo\nthree\r\n"],
  ["no line break", "One"],
  ["nothing", ""],
] as const) {
  test(`length() is the length of what getMarkdown() returns, unedited and edited: ${name}`, async ({
    page,
  }) => {
    const errors = await mount(page, text, false);
    expect(await length(page)).toBe(text.length);
    await typeAtEnd(page, "é😀");
    await page.keyboard.press("Enter");
    expect(await length(page)).toBe((await getMarkdown(page)).length);
    expect(await length(page)).toBeGreaterThan(text.length);
    // Undone back to the saved text: its own length, mixed endings and all.
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    expect(await getMarkdown(page)).toBe(text);
    expect(await length(page)).toBe(text.length);
    expect(errors).toEqual([]);
  });
}

test("length() counts the edit an onChange() listener is called for, and is 0 once the editor is destroyed", async ({
  page,
}) => {
  const errors = await mount(page, "abc\n", false);
  await page.evaluate(() => {
    const { editor } = window.mounted;
    const seen: number[] = [];
    editor.onChange(() => seen.push(editor.length()));
    (window as unknown as { seen: number[] }).seen = seen;
  });
  await typeAtEnd(page, "de");
  expect(
    await page.evaluate(() => (window as unknown as { seen: number[] }).seen),
  ).toEqual([5, 6]);
  await page.evaluate(() => window.mounted.editor.destroy());
  expect(await length(page)).toBe(0);
  expect(errors).toEqual([]);
});
