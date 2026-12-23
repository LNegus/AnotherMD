import { expect, type Page, test } from "@playwright/test";
import { A, activeTab, lines, openTab, settle, start } from "./appTabs.ts";
import { clipboardModel, setClipboard } from "./clipboardModel.ts";
import { findButton, findField, replaceField } from "./find.ts";
import { choose, menuItem, menuTitle, openMenus } from "./menus.ts";

// Edit's Undo, Redo and Select all with the focus in the find panel's
// fields (src/AppMenus.tsx; Editor.edit() and Editor.history(), and
// src/editor/search.ts, "Edit's items"). They act where Ctrl+Z, Ctrl+Y and
// Ctrl+A would there: on the field's own text, never on the document's,
// and Undo and Redo can run as the field's own history has them. Straight
// after a Replace they are the document's, as those keys are, and a look
// at the menus doesn't change that. Undo never reaches past the field's
// own edits into the document's typing: in Chromium the webview's own
// undo would change the document's lines behind the editor's back. In the
// App on the model of the Rust commands (e2e/rust.ts), with the model of
// the clipboard (e2e/clipboardModel.ts) for Edit > Paste.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const ORIGINAL = "Original A\nsecond line\n";
const TYPED = "Original A typed-in-document\nsecond line\n";

/** The active tab's text. */
const doc = async (page: Page) => (await activeTab(page)).doc;

/** A open, with ` typed-in-document` typed at the end of its first line. */
async function typed(page: Page) {
  errors = await start(page, { files: { [A]: ORIGINAL }, init: clipboardModel });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" typed-in-document");
  await expect.poll(() => doc(page)).toBe(TYPED);
}

/**
 * Whether Edit's Undo and Redo can run, opened with the mouse or with
 * Alt+E, and closed with Escape, which gives the focus back.
 */
async function undoRedo(page: Page, open: "mouse" | "keys" = "mouse") {
  if (open === "mouse") await menuTitle(page, "Edit").click();
  else await page.keyboard.press("Alt+e");
  const can = async (name: string) =>
    (await menuItem(page, name).getAttribute("aria-disabled")) !== "true";
  const state = { undo: await can("Undo"), redo: await can("Redo") };
  await page.keyboard.press("Escape");
  await expect(openMenus(page)).toHaveCount(0);
  return state;
}

test("in the find field, Edit > Undo and Redo undo and redo what Edit > Paste put there, as Ctrl+Z does, and leave the document alone", async ({
  page,
}) => {
  await typed(page);
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toBeFocused();
  await expect(findField(page)).toHaveValue("");

  await setClipboard(page, "pasted");
  await choose(page, "Edit", "Paste");
  await expect(findField(page)).toHaveValue("pasted");

  await choose(page, "Edit", "Undo");
  await expect(findField(page)).toHaveValue("");
  await expect(findField(page)).toBeFocused();
  expect(await doc(page)).toBe(TYPED);

  await choose(page, "Edit", "Redo");
  await expect(findField(page)).toHaveValue("pasted");
  expect(await doc(page)).toBe(TYPED);

  // Ctrl+Z there does the same.
  await page.keyboard.press("Control+z");
  await expect(findField(page)).toHaveValue("");
  await settle(page);
  expect(await doc(page)).toBe(TYPED);
});

test("in the find field, Undo and Redo can run as the field's own history has them, by the mouse or the keys; past the field's own edits Undo can't run, and the document's typing stays", async ({
  page,
}) => {
  await typed(page);
  await page.keyboard.press("Control+f");
  // Nothing of the field's own to undo yet, though the document has.
  expect(await undoRedo(page)).toEqual({ undo: false, redo: false });
  expect(await undoRedo(page, "keys")).toEqual({ undo: false, redo: false });

  await page.keyboard.type("abc");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("X");
  await expect(findField(page)).toHaveValue("abXc");
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  expect(await undoRedo(page, "keys")).toEqual({ undo: true, redo: false });

  // Undo, as long as it can run: the field's edits, one step at a time
  // as the webview has them, and never the document's.
  for (let steps = 0; (await undoRedo(page)).undo; steps++) {
    expect(steps).toBeLessThan(6);
    await choose(page, "Edit", "Undo");
    expect(await doc(page)).toBe(TYPED);
  }
  await expect(findField(page)).toHaveValue("");
  expect(await undoRedo(page)).toEqual({ undo: false, redo: true });
  await settle(page);
  expect(await doc(page)).toBe(TYPED);

  // Redo, as long as it can run: all of it back.
  for (let steps = 0; (await undoRedo(page)).redo; steps++) {
    expect(steps).toBeLessThan(6);
    await choose(page, "Edit", "Redo");
  }
  await expect(findField(page)).toHaveValue("abXc");
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  expect(await doc(page)).toBe(TYPED);

  // Typing in the document forgets the field's: the webview's list has
  // the document's typing last now.
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await findField(page).click();
  expect(await undoRedo(page)).toEqual({ undo: false, redo: false });

  // In the text, Undo is the document's, its typing all there to undo.
  await lines(page).first().click();
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  await choose(page, "Edit", "Undo");
  await expect.poll(() => doc(page)).toBe(TYPED);
  await choose(page, "Edit", "Undo");
  await expect.poll(() => doc(page)).toBe(ORIGINAL);
});

test("in the find and replace fields, Edit > Select all selects the field's text, and leaves the document's selection as it was", async ({
  page,
}) => {
  await typed(page);
  const { anchor, head } = await activeTab(page);
  await page.keyboard.press("Control+h");
  await findField(page).click();
  await page.keyboard.type("no such words");
  await page.keyboard.press("Home");
  /** The field's selection, start and end. */
  const selected = (field: ReturnType<typeof findField>) =>
    field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);

  await choose(page, "Edit", "Select all");
  await expect(findField(page)).toBeFocused();
  expect(await selected(findField(page))).toEqual([0, 13]);
  expect(await activeTab(page)).toMatchObject({ anchor, head, doc: TYPED });

  await replaceField(page).click();
  await page.keyboard.type("other");
  await choose(page, "Edit", "Select all");
  await expect(replaceField(page)).toBeFocused();
  expect(await selected(replaceField(page))).toEqual([0, 5]);
  expect(await activeTab(page)).toMatchObject({ anchor, head, doc: TYPED });
});

test("straight after a Replace or Replace All, Edit > Undo and Redo undo and redo it in the document, as Ctrl+Z and Ctrl+Y do in the panel; once the field is typed in, they are the field's", async ({
  page,
}) => {
  const text = "alpha beta alpha\n";
  const once = "omega beta alpha\n";
  const all = "omega beta omega\n";
  errors = await start(page, { files: { [A]: text } });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");

  // Enter in the replace field: to the first match, then replaced, the
  // focus still in the field.
  await replaceField(page).press("Enter");
  await replaceField(page).press("Enter");
  await expect.poll(() => doc(page)).toBe(once);
  await expect(replaceField(page)).toBeFocused();
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  await choose(page, "Edit", "Undo");
  await expect.poll(() => doc(page)).toBe(text);
  await expect(replaceField(page)).toHaveValue("omega");
  await expect(replaceField(page)).toBeFocused();
  expect(await undoRedo(page)).toEqual({ undo: false, redo: true });
  await choose(page, "Edit", "Redo");
  await expect.poll(() => doc(page)).toBe(once);

  // A look at the menus, and Ctrl+Z after it: the document's still.
  await menuTitle(page, "Edit").click();
  await page.keyboard.press("Escape");
  await expect(replaceField(page)).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect.poll(() => doc(page)).toBe(text);
  await page.keyboard.press("Control+y");
  await expect.poll(() => doc(page)).toBe(once);

  // Replace All, from its button, which keeps the focus.
  await findButton(page, "Replace All").click();
  await expect.poll(() => doc(page)).toBe(all);
  await choose(page, "Edit", "Undo");
  await expect.poll(() => doc(page)).toBe(once);
  await choose(page, "Edit", "Redo");
  await expect.poll(() => doc(page)).toBe(all);

  // Typed in the field: Undo is the field's, and the document stays.
  await replaceField(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("x");
  await choose(page, "Edit", "Undo");
  await expect(replaceField(page)).toHaveValue("omega");
  await settle(page);
  expect(await doc(page)).toBe(all);
});

test("after a Replace, a press in the text with a menu open, then the field again: undo in the field is the field's, as after leaving the panel", async ({
  page,
}) => {
  const text = "alpha beta alpha\n";
  const once = "omega beta alpha\n";
  errors = await start(page, { files: { [A]: text } });
  await openTab(page, A);
  await lines(page).first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+h");
  await findField(page).fill("alpha");
  await replaceField(page).fill("omega");
  await replaceField(page).press("Enter");
  await replaceField(page).press("Enter");
  await expect.poll(() => doc(page)).toBe(once);

  await menuTitle(page, "Edit").click();
  await lines(page).last().click();
  await expect(openMenus(page)).toHaveCount(0);
  await replaceField(page).click();
  // Not the document's history any more, which has nothing to redo: the
  // field's own, whose typing is the webview's last step.
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  await choose(page, "Edit", "Undo");
  await expect(replaceField(page)).not.toHaveValue("omega");
  await settle(page);
  expect(await doc(page)).toBe(once);
});

test("the orders: Undo while a paste into the field waits for the clipboard, and the field's text set by the panel after its own edits", async ({
  page,
}) => {
  await typed(page);
  await page.keyboard.press("Control+f");
  // One step of the field's own: the webview may take typing back a
  // letter at a time.
  await setClipboard(page, "abc");
  await choose(page, "Edit", "Paste");
  await expect(findField(page)).toHaveValue("abc");

  // Paste chosen again, the clipboard slow to answer; Undo meanwhile takes
  // back the first paste, and the second lands after it, as one more step
  // of the field's own.
  await setClipboard(page, "pasted");
  await page.evaluate(() => (window.clipboardModel.hold = true));
  await choose(page, "Edit", "Paste");
  await page.waitForFunction(() => window.clipboardModel.waiting === 1);
  await choose(page, "Edit", "Undo");
  await expect(findField(page)).toHaveValue("");
  await page.evaluate(() => window.clipboardModel.release());
  await expect(findField(page)).toHaveValue("pasted");
  await page.evaluate(() => (window.clipboardModel.hold = false));
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  await choose(page, "Edit", "Undo");
  await expect(findField(page)).toHaveValue("");
  expect(await undoRedo(page)).toEqual({ undo: false, redo: true });
  expect(await doc(page)).toBe(TYPED);

  // The field's own edits, then its text set by the panel: Ctrl+F with a
  // word selected in the text. What was known of them goes, so Undo
  // can't run there, and the document stays.
  await page.keyboard.type("xyz");
  expect(await undoRedo(page)).toEqual({ undo: true, redo: false });
  await lines(page).nth(1).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Control+Shift+ArrowRight");
  await page.keyboard.press("Control+f");
  await expect(findField(page)).toHaveValue("second");
  await expect(findField(page)).toBeFocused();
  expect(await undoRedo(page)).toEqual({ undo: false, redo: false });
  expect(await doc(page)).toBe(TYPED);
});
