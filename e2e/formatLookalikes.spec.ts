import { expect, type Page, test } from "@playwright/test";
import { doc, formats, formatsAt, openHarness, shown, start } from "./format.ts";

// Text that looks like Markdown's marks and isn't (src/editor/format.ts,
// src/editor/formatMemory.ts): the user's own `*`, `**`, `~~` and `_`, and
// list markers and `#`s that Markdown reads as text. A press never takes
// them for marks to change or take off, and the same key again takes off
// exactly what the first press put in, after an undo and a redo, and after
// an edit elsewhere, too. With the real keys.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = await openHarness(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Mount `at`, press `key`, and give the document as shown(). */
async function pressed(page: Page, at: string, key: string) {
  await start(page, at);
  await page.keyboard.press(key);
  return shown(page);
}

/** The document's text, without the selection's marks. */
const text = async (page: Page) => (await shown(page)).replace(/[«»¦]/g, "");

/** Select `from` to `to`, as the user would with the mouse. */
const select = (page: Page, anchor: number, head: number) =>
  page.evaluate(
    async ({ anchor, head }) => {
      const { view } = await window.harness.codeMirror();
      view.dispatch({ selection: { anchor, head } });
    },
    { anchor, head },
  );

/**
 * A mark inside the selection that the first press's
 * marks pair with, which the press escapes (decided on 2026-12-02): the
 * backslash is the one character a press adds that isn't a mark.
 */
const INLINE = [
  ["The area is «5*3» square metres.", "Control+i", "The area is *«5\\*3»* square metres.", "italic"],
  ["Call «f(*x)» here.", "Control+i", "Call *«f(\\*x)»* here.", "italic"],
  ["Glob «a**b» path.", "Control+b", "Glob **«a\\*\\*b»** path.", "bold"],
  ["«5**2»", "Control+b", "**«5\\*\\*2»**", "bold"],
  ["Range «a~~b» here.", "Control+Shift+X", "Range ~~«a\\~\\~b»~~ here.", "strikethrough"],
  ["«a~b»", "Control+Shift+X", "~~«a\\~b»~~", "strikethrough"],
] as const;

test("a literal *, ** or ~~ in the selection stays: the second press takes off only what the first put in", async ({
  page,
}) => {
  for (const [before, key, after, format] of INLINE) {
    expect(await pressed(page, before, key), `${key} on ${before}`).toBe(after);
    // The button would show it on, so that pressing it takes it off.
    expect((await formats(page))[format], `${format} on ${after}`).toBe(true);
    await page.keyboard.press(key);
    expect(await shown(page), `${key} again on ${after}`).toBe(before);
    expect((await formats(page))[format]).toBe(false);
  }
});

test("after an undo and a redo of the first press, and after an edit elsewhere, the second press still takes off only what the first put in", async ({
  page,
}) => {
  for (const [before, key] of INLINE) {
    const original = before.replace(/[«»]/g, "");
    await start(page, before);
    await page.keyboard.press(key);
    const once = await text(page);
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe(original);
    await page.keyboard.press("Control+y");
    expect(await text(page)).toBe(once);
    // Redo puts the selection back with the closing mark in it; the press
    // still finds both marks.
    await page.keyboard.press(key);
    expect(await text(page), `${key} after a redo on ${once}`).toBe(original);
  }

  // Typed at the end of the document, and the selection put back on the
  // same text.
  await start(page, "The area is «5*3» square metres.");
  await page.keyboard.press("Control+i");
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" More.");
  expect(await text(page)).toBe("The area is *5\\*3* square metres. More.");
  await select(page, 13, 17);
  expect(await shown(page)).toBe("The area is *«5\\*3»* square metres. More.");
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe("The area is «5*3» square metres. More.");
  // And typed between the marks: they are still the press's.
  await start(page, "Glob «a**b» path.");
  await page.keyboard.press("Control+b");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("c");
  expect(await text(page)).toBe("Glob **a\\*\\*bc** path.");
  await select(page, 7, 14);
  await page.keyboard.press("Control+b");
  expect(await shown(page)).toBe("Glob «a**bc» path.");
});

test("the user's own _, * and **** are never taken for marks", async ({ page }) => {
  // Underscores inside a word are no emphasis: italic goes on, and comes
  // off again, around them.
  expect(await formatsAt(page, "A snake_«case»_name.")).toMatchObject({ italic: false });
  expect(await pressed(page, "A snake_«case»_name.", "Control+i")).toBe(
    "A snake_*«case»*_name.",
  );
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe("A snake_«case»_name.");
  expect(await formatsAt(page, "A my__«dunder»__name.")).toMatchObject({ bold: false });
  expect(await pressed(page, "A my__«dunder»__name.", "Control+b")).toBe(
    "A my__**«dunder»**__name.",
  );
  await page.keyboard.press("Control+b");
  expect(await shown(page)).toBe("A my__«dunder»__name.");
  // A `*` that can't open emphasis before `(`: no italic, so on it goes.
  expect(await formatsAt(page, "a*«(b)»*c")).toMatchObject({ italic: false });
  expect(await pressed(page, "a*«(b)»*c", "Control+i")).toBe("a**«(b)»**c");
  await page.keyboard.press("Control+i");
  expect(await shown(page)).toBe("a*«(b)»*c");
  // A thematic break typed as `****`, with the caret in it: bold has
  // nothing to take off there, and nothing to put in.
  expect(await pressed(page, doc("text", "", "**¦**", "", "more"), "Control+b")).toBe(
    doc("text", "", "**¦**", "", "more"),
  );
});

test("a list marker or # that Markdown reads as text is never replaced or taken off", async ({
  page,
}) => {
  // In each, only the caret is on the line.
  for (const [before, key, after] of [
    [doc("It was founded in", "1999. It grew ¦fast."), "Control+Shift+7", doc("It was founded in", "1. 1999. It grew ¦fast.")],
    [doc("It was founded in", "1999. It grew ¦fast."), "Control+Shift+8", doc("It was founded in", "- 1999. It grew ¦fast.")],
    [doc("We met on", "3) Fri¦day."), "Control+Shift+7", doc("We met on", "1. 3) Fri¦day.")],
    [doc("> a", "> 2. ¦b"), "Control+Shift+8", doc("> a", "> - 2. ¦b")],
    [doc("- a", "  2020. ¦b"), "Control+Shift+7", doc("- a", "  1. 2020. ¦b")],
    [doc("It was founded in", "1999. It grew ¦fast."), "Control+Alt+2", doc("It was founded in", "## 1999. It grew ¦fast.")],
  ] as const) {
    expect(await pressed(page, before, key), `${key} on ${before}`).toBe(after);
    await page.keyboard.press(key);
    expect(await shown(page), `${key} again on ${after}`).toBe(before);
  }
  // Normal text, or a list, on a line that is none of those has nothing
  // to take off: in a paragraph, and in an indented code block.
  for (const [at, key] of [
    [doc("It was founded in", "1999. It grew ¦fast."), "Control+Alt+0"],
    [doc("para", "", "    # install¦ deps"), "Control+Alt+0"],
    [doc("para", "", "    # install¦ deps"), "Control+Alt+1"],
    [doc("para", "", "    2. st¦ep"), "Control+Shift+8"],
    [doc("para", "", "    2. st¦ep"), "Control+Shift+7"],
  ] as const)
    expect(await pressed(page, at, key), `${key} on ${at}`).toBe(at);

  // formats() reads them as text too.
  expect(await formatsAt(page, doc("It was founded in", "1999. It grew ¦fast."))).toMatchObject({
    list: null,
    heading: 0,
  });
  expect(await formatsAt(page, doc("> a", "> 2. ¦b"))).toMatchObject({ list: null, quote: true });
  // A list item's later line has no marker of its own.
  expect(await formatsAt(page, doc("- a", "  2020. ¦b"))).toMatchObject({ list: null });
  const code = await formatsAt(page, doc("para", "", "    # install¦ deps"));
  expect(code).toMatchObject({ heading: 0, list: null });
  expect(code.disabled).toHaveLength(16);
});
