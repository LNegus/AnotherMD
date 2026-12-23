import { expect, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { active, activeDocument, installRust, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// New, Save As, the unsaved-changes marker and the window title, in the
// real App (src/document.ts, src/AppMenus.tsx) with the CodeMirror engine,
// and Tauri's IPC replaced by a model of the Rust document commands
// (e2e/rust.ts). The window title is the one the model sets, as Rust would
// (src-tauri/src/document.rs, Documents::title): the active tab's.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { [A]: "Original A\n", [B]: "Original B\n" });
  await page.goto("/");
  // The App renders once the editor module has loaded, after `load`; the
  // shortcuts work from then on.
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");
const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');
const writes = async (page: Page) => (await rust(page)).writes;

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
}

/** Set what the next save dialog returns: a path, or null to cancel. */
async function savePick(page: Page, path: string | null) {
  await page.evaluate((path) => window.rustModel.savePicks.push(path), path);
}

async function typeAtEnd(page: Page, text: string) {
  await page.locator(FIRST_BLOCK).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/**
 * The marker shows `modified`, and so, once the report has reached it, do
 * Rust's flag and the window title, which is `title` with `• ` before it
 * while modified.
 */
async function expectModified(page: Page, modified: boolean, title: string) {
  if (modified) await expect(marker(page)).toBeVisible();
  else await expect(marker(page)).toBeHidden();
  const expected = `${modified ? "• " : ""}${title}`;
  await expect
    .poll(async () => {
      const model = await rust(page);
      return { modified: activeDocument(model)?.modified, title: model.title };
    })
    .toEqual({ modified, title: expected });
}

/** Wait until the model has had `n` writes, and return them. */
async function waitForWrites(page: Page, n: number) {
  await page.waitForFunction((n) => window.rustModel.writes.length >= n, n);
  return writes(page);
}

test("New gives an empty, untitled tab, and the tab before it stays as it was", async ({
  page,
}) => {
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await expect(page.getByRole("heading", { name: "No file open" })).toBeHidden();
  await expectModified(page, false, "Untitled — AnotherMD");
  expect(await rust(page)).toMatchObject({ id: 1, tabs: [1], active: 1 });
  expect(await active(page)).toMatchObject({ path: null });

  await open(page, A);
  await expectModified(page, false, "A.md — AnotherMD");
  await typeAtEnd(page, "!");
  await expectModified(page, true, "A.md — AnotherMD");

  // New drops nothing, so it asks nothing: A stays open in its tab, with
  // its "!". The second untitled tab is numbered, in the toolbar and the
  // window title as in the tab bar.
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expectModified(page, false, "Untitled 2 — AnotherMD");
  const model = await rust(page);
  expect(model).toMatchObject({
    id: 3,
    tabs: [1, 2, 3],
    active: 3,
    questions: [],
  });
  expect(model.documents).toEqual([
    { id: 1, path: null, disk: null, found: null, modified: false },
    { id: 2, path: A, disk: "Original A\n", found: null, modified: true },
    {
      id: 3,
      path: null,
      disk: null,
      found: null,
      modified: false,
      number: 2,
    },
  ]);
  await expect(page.locator(FIRST_BLOCK)).toHaveCount(1);
  await expect(page.locator(FIRST_BLOCK)).toHaveText("");

  // What it saves is empty, and A is as it was.
  await savePick(page, "/fake/empty.md");
  await choose(page, "File", "Save");
  const saved = await waitForWrites(page, 1);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    cmd: "save_file_as",
    openId: 3,
    result: "/fake/empty.md",
  });
  expect(saved[0].contents).toMatch(/^\n?$/);
  expect((await rust(page)).files[A]).toBe("Original A\n");
});

test("Save on an untitled document runs Save As, and then Save writes to the file it picked", async ({
  page,
}) => {
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await typeAtEnd(page, "Hello");
  await expectModified(page, true, "Untitled — AnotherMD");

  await savePick(page, "/fake/new.md");
  await page.keyboard.press("Control+s");
  const [first] = await waitForWrites(page, 1);
  expect(first).toMatchObject({
    cmd: "save_file_as",
    openId: 1,
    result: "/fake/new.md",
  });
  expect(first.contents).toMatch(/^Hello\n?$/);
  expect((await rust(page)).saveDialogs).toEqual([
    { name: "Untitled.md", folder: null },
  ]);
  await expect(label(page)).toHaveAttribute("title", "/fake/new.md");
  await expectSaved(status(page), first.contents.length);
  await expectModified(page, false, "new.md — AnotherMD");

  await typeAtEnd(page, "!");
  await expectModified(page, true, "new.md — AnotherMD");
  await page.keyboard.press("Control+s");
  const [, second] = await waitForWrites(page, 2);
  expect(second).toEqual({
    cmd: "save_file",
    openId: 1,
    contents: first.contents.replace("Hello", "Hello!"),
    overwrite: false,
    result: "/fake/new.md",
  });
  await expectModified(page, false, "new.md — AnotherMD");
  expect((await rust(page)).saveDialogs).toHaveLength(1);
});

test("after Save As, Save writes to the new file, under the same id", async ({
  page,
}) => {
  await open(page, A);
  await typeAtEnd(page, "!");
  await savePick(page, C);
  await page.keyboard.press("Control+Shift+S");
  expect(await waitForWrites(page, 1)).toEqual([
    { cmd: "save_file_as", openId: 1, contents: "Original A!\n", result: C },
  ]);
  expect((await rust(page)).saveDialogs).toEqual([
    { name: "A.md", folder: "/fake" },
  ]);
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 12);
  await expectModified(page, false, "C.md — AnotherMD");

  await typeAtEnd(page, "?");
  await expectModified(page, true, "C.md — AnotherMD");
  await choose(page, "File", "Save");
  const [, second] = await waitForWrites(page, 2);
  expect(second).toEqual({
    cmd: "save_file",
    openId: 1,
    contents: "Original A!?\n",
    overwrite: false,
    result: C,
  });
  await expectModified(page, false, "C.md — AnotherMD");
  const { files, id } = await rust(page);
  expect(id).toBe(1);
  expect(files).toEqual({
    [A]: "Original A\n",
    [B]: "Original B\n",
    [C]: "Original A!?\n",
  });
});

test("a cancelled Save As writes nothing and keeps the marker", async ({
  page,
}) => {
  await open(page, A);
  await typeAtEnd(page, "!");
  await savePick(page, null);
  await choose(page, "File", "Save as…");
  await expect(status(page)).toHaveText(
    "Save As cancelled: nothing was written",
  );
  expect((await rust(page)).saveDialogs).toHaveLength(1);
  await expectModified(page, true, "A.md — AnotherMD");
  await expect(label(page)).toHaveAttribute("title", A);
  expect((await rust(page)).writes).toEqual([]);
  expect(await active(page)).toMatchObject({ path: A });

  // Save still writes to A.
  await page.keyboard.press("Control+s");
  expect(await waitForWrites(page, 1)).toEqual([
    {
      cmd: "save_file",
      openId: 1,
      contents: "Original A!\n",
      overwrite: false,
      result: A,
    },
  ]);
  await expectModified(page, false, "A.md — AnotherMD");

  // Save on an untitled document, cancelled: still untitled and unsaved.
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await typeAtEnd(page, "x");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toHaveText(
    "Save As cancelled: nothing was written",
  );
  await expectModified(page, true, "Untitled — AnotherMD");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  expect(await active(page)).toMatchObject({ path: null });
  expect(await writes(page)).toHaveLength(1);
});

test("the marker appears on the first edit, clears on save, and stays after a failed save", async ({
  page,
}) => {
  await open(page, A);
  await expectModified(page, false, "A.md — AnotherMD");
  await typeAtEnd(page, "x");
  await expectModified(page, true, "A.md — AnotherMD");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await expectModified(page, false, "A.md — AnotherMD");

  await typeAtEnd(page, "y");
  await expectModified(page, true, "A.md — AnotherMD");
  await page.evaluate(() => (window.rustModel.failNextWrite = "Permission denied"));
  await page.keyboard.press("Control+s");
  await expect(status(page)).toHaveText(
    `Save failed: ${A}: Permission denied`,
  );
  await expectModified(page, true, "A.md — AnotherMD");
  expect((await rust(page)).files[A]).toBe("Original Ax\n");

  // A failed Save As too.
  await savePick(page, C);
  await page.evaluate(() => (window.rustModel.failNextWrite = "Disk full"));
  await page.keyboard.press("Control+Shift+S");
  await expect(status(page)).toHaveText(`Save As failed: ${C}: Disk full`);
  await expectModified(page, true, "A.md — AnotherMD");
  await expect(label(page)).toHaveAttribute("title", A);
  expect((await rust(page)).files[C]).toBeUndefined();
});

test("undo and redo clear and restore the marker at the saved text", async ({
  page,
}) => {
  await open(page, A);
  await typeAtEnd(page, "x");
  await expectModified(page, true, "A.md — AnotherMD");
  // Back to the text as opened.
  await page.keyboard.press("Control+z");
  await expectModified(page, false, "A.md — AnotherMD");
  await page.keyboard.press("Control+y");
  await expectModified(page, true, "A.md — AnotherMD");

  await page.keyboard.press("Control+s");
  await expectModified(page, false, "A.md — AnotherMD");
  await typeAtEnd(page, "y");
  await expectModified(page, true, "A.md — AnotherMD");
  // Back to the text as saved, "Original Ax".
  await page.keyboard.press("Control+z");
  await expectModified(page, false, "A.md — AnotherMD");
  // Past it, to the text as opened, which isn't the saved text any more.
  await page.keyboard.press("Control+z");
  await expectModified(page, true, "A.md — AnotherMD");
  await page.keyboard.press("Control+y");
  await expectModified(page, false, "A.md — AnotherMD");

  // An edit that leaves the length and line count as saved, replacing the
  // `x`: still modified until it is undone.
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.type("Q");
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original AQ");
  await expectModified(page, true, "A.md — AnotherMD");
  await page.keyboard.press("Control+z");
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original Ax");
  await expectModified(page, false, "A.md — AnotherMD");
  expect(await writes(page)).toHaveLength(1);
});

test("an edit typed while a save is in flight keeps the marker, and the next save waits for it", async ({
  page,
}) => {
  await open(page, A);
  await typeAtEnd(page, "x");
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await page.keyboard.press("Control+s");
  await waitForWrites(page, 1);
  await page.keyboard.type("y");
  await page.evaluate(() => window.rustModel.release());
  await expectSaved(status(page), 12);
  await expectModified(page, true, "A.md — AnotherMD");
  expect((await rust(page)).files[A]).toBe("Original Ax\n");

  // Saved again while that save's reply is held, then edited and saved a
  // third time: the third isn't sent until the second has its reply, so
  // Rust gets them in order and the file ends with the newest text
  // (src/document.ts, oneWriteAtATime).
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  await page.keyboard.press("Control+s");
  await waitForWrites(page, 2);
  await page.keyboard.type("z");
  await page.keyboard.press("Control+s");
  // Nothing to wait for that would show the third being sent too early, so
  // give it time to be.
  await page.waitForTimeout(300);
  expect(await writes(page)).toHaveLength(2);
  await expectModified(page, true, "A.md — AnotherMD");
  await page.evaluate(() => window.rustModel.release());
  expect(
    (await waitForWrites(page, 3)).map(({ cmd, contents }) => ({
      cmd,
      contents,
    })),
  ).toEqual([
    { cmd: "save_file", contents: "Original Ax\n" },
    { cmd: "save_file", contents: "Original Axy\n" },
    { cmd: "save_file", contents: "Original Axyz\n" },
  ]);
  await expectSaved(status(page), 14);
  await expectModified(page, false, "A.md — AnotherMD");
  expect((await rust(page)).files[A]).toBe("Original Axyz\n");
});

test("a Save pressed before Save As has replied writes to the file Save As picked", async ({
  page,
}) => {
  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await typeAtEnd(page, "Hi");
  await page.evaluate(() => (window.rustModel.hold = "save_file_as"));
  await savePick(page, C);
  await page.keyboard.press("Control+s");
  await waitForWrites(page, 1);
  // Pressed while Save As is still to reply (as while its dialog is up): it
  // waits, then saves to C, rather than opening a second save dialog for
  // an untitled document.
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(300);
  expect(await writes(page)).toHaveLength(1);
  await page.evaluate(() => window.rustModel.release());
  const [first, second] = await waitForWrites(page, 2);
  expect([first.cmd, second.cmd]).toEqual(["save_file_as", "save_file"]);
  expect(second).toMatchObject({ openId: 1, result: C });
  expect((await rust(page)).saveDialogs).toHaveLength(1);
  await expect(label(page)).toHaveAttribute("title", C);
  await expectModified(page, false, "C.md — AnotherMD");
});

// Save pressed while New's reply is on its way saves the active tab, A, to
// A's own file, never the untitled document New then shows; and A stays
// open in its tab once New has shown it.
test("a save asked for while New's reply is on its way saves A to its own file, and A stays open", async ({
  page,
}) => {
  await open(page, A);
  await typeAtEnd(page, "!");
  await expectModified(page, true, "A.md — AnotherMD");
  await page.evaluate(() => (window.rustModel.hold = "new_file"));
  await page.locator(".tab-strip").getByRole("button", { name: "New tab" }).click();
  await page.waitForFunction(() => window.rustModel.id === 2);
  let model = await rust(page);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: null },
  ]);
  // A is still the active tab.
  expect(model.active).toBe(1);

  await page.keyboard.press("Control+s");
  expect(await waitForWrites(page, 1)).toEqual([
    {
      cmd: "save_file",
      openId: 1,
      contents: "Original A!\n",
      overwrite: false,
      result: A,
    },
  ]);
  await expectSaved(status(page), 12);
  await expect(label(page)).toHaveAttribute("title", A);
  await expectModified(page, false, "A.md — AnotherMD");

  await page.evaluate(() => window.rustModel.release());
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await expectModified(page, false, "Untitled — AnotherMD");
  model = await rust(page);
  expect(model.files[A]).toBe("Original A!\n");
  expect(model.questions).toEqual([]);
  expect(model.closes).toEqual([]);
  expect(model.documents.map(({ id }) => id)).toEqual([1, 2]);
  expect(model.tabs).toEqual([1, 2]);
});

test("after Save As to another folder, the document's images load from it", async ({
  page,
}) => {
  const doc = "Intro\n\n![pic](pic.png)\n";
  await page.evaluate((doc) => {
    window.rustModel.files["/fake/a/notes.md"] = doc;
    window.rustModel.files["/fake/b/pic.png"] = "an image";
  }, doc);
  await open(page, "/fake/a/notes.md");
  // a/ has no pic.png: drawn broken.
  const image = page.locator(".cm-lp-image").first();
  await expect(image).toHaveText("pic");
  expect((await rust(page)).asked).toEqual(["pic.png"]);

  await savePick(page, "/fake/b/notes.md");
  await page.keyboard.press("Control+Shift+S");
  await expectSaved(status(page), doc.length);
  // Asked again, and found in b/.
  await expect
    .poll(() =>
      image.evaluate((el) => {
        const img = el.querySelector("img");
        return img?.complete === true && img.naturalWidth > 0;
      }),
    )
    .toBe(true);
  expect((await rust(page)).asked).toEqual(["pic.png", "pic.png"]);
});

test("after Save As to another folder, an image that had loaded loads again from it", async ({
  page,
}) => {
  // a/ and b/ each have their own pic.png.
  const doc = "Intro\n\n![pic](pic.png)\n";
  await page.evaluate((doc) => {
    window.rustModel.files["/fake/a/notes.md"] = doc;
    window.rustModel.files["/fake/a/pic.png"] = "a's image";
    window.rustModel.files["/fake/b/pic.png"] = "b's image";
  }, doc);
  const image = page.locator(".cm-lp-image").first();
  /** The file the drawn image has loaded, once it has loaded. */
  const loaded = () =>
    image.evaluate((el) => {
      const img = el.querySelector("img");
      if (!img?.complete || img.naturalWidth === 0) return null;
      return new URL(img.src).searchParams.get("file");
    });
  await open(page, "/fake/a/notes.md");
  await expect.poll(loaded).toBe("/fake/a/pic.png");
  expect((await rust(page)).asked).toEqual(["pic.png"]);

  await savePick(page, "/fake/b/notes.md");
  await page.keyboard.press("Control+Shift+S");
  await expectSaved(status(page), doc.length);
  // Asked again, and now b/'s.
  await expect.poll(loaded).toBe("/fake/b/pic.png");
  expect((await rust(page)).asked).toEqual(["pic.png", "pic.png"]);
  await expect(image.locator("img")).toHaveCount(1);
});
