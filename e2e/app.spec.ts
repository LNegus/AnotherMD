import { expect, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { activeDocument, installRust, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// The real App and editor module (only FIRST_BLOCK, where the tests click,
// knows the engine's DOM: e2e/engine.ts), with only Tauri's IPC replaced by
// the shared model of the Rust commands (e2e/rust.ts), which keeps every
// open document as Rust does (src-tauri/src/document.rs). `open_file` adds
// a document before replying, as Rust does, and a test can hold its reply
// after that. `save_file` writes a document's contents only to that
// document's own file, refuses a document that has been closed, and
// otherwise "writes" them to `files`. Each document opens in a tab of its
// own, and the one before stays open in its tab; the App reports the tabs,
// and the active one titles the window.

const A = "/fake/A.md";
const B = "/fake/B.md";

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { [A]: "Original A\n", [B]: "Original B\n" });
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Click Open… with the dialog set to return `paths` in turn. */
async function pick(page: Page, ...paths: string[]) {
  await page.evaluate(
    (paths) => window.rustModel.openPicks.push(...paths),
    paths,
  );
}

async function openAndShow(page: Page, path: string) {
  await pick(page, path);
  await choose(page, "File", "Open…");
  await expect(page.locator(".title-name")).toHaveAttribute("title", path);
}

async function typeAtEnd(page: Page, text: string) {
  await page.locator(FIRST_BLOCK).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

const writes = async (page: Page) => (await rust(page)).writes;
const files = async (page: Page) => (await rust(page)).files;

/** The paths of the documents Rust has open, in the order it opened them. */
const openPaths = async (page: Page) =>
  (await rust(page)).documents.map((doc) => doc.path);

/** Rust has a document for `path` open. */
async function rustHas(page: Page, path: string) {
  await page.waitForFunction(
    (path) => window.rustModel.documents.some((doc) => doc.path === path),
    path,
  );
}

/**
 * Rust's flag for the active document and the window title have caught up
 * with `modified`, the title being `name`'s.
 */
async function expectTitle(page: Page, name: string, modified: boolean) {
  await expect
    .poll(async () => {
      const model = await rust(page);
      return { modified: activeDocument(model)?.modified, title: model.title };
    })
    .toEqual({
      modified,
      title: `${modified ? "• " : ""}${name} — AnotherMD`,
    });
}

// The file that's displayed after a race must still be saveable, to itself.
async function saveBAndCheck(page: Page) {
  const before = (await writes(page)).length;
  await typeAtEnd(page, "?");
  await expectTitle(page, "B.md", true);
  await page.keyboard.press("Control+s");
  await page.waitForFunction((n) => window.rustModel.writes.length > n, before);
  expect((await writes(page)).slice(before)).toEqual([
    {
      cmd: "save_file",
      openId: 2,
      contents: "Original B?\n",
      overwrite: false,
      result: B,
    },
  ]);
  await expectSaved(page.getByRole("status"), 12);
  await expectTitle(page, "B.md", false);
  // A stays open in its tab, and B's is the active one.
  const model = await rust(page);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: A },
    { id: 2, path: B },
  ]);
  expect({ tabs: model.tabs, active: model.active }).toEqual({
    tabs: [1, 2],
    active: 2,
  });
}

// Ctrl+S straight after a keystroke once saved the document without it and
// still reported "Saved". Type one key and press Ctrl+S at once, with no
// wait in between, 20 times.
test("Ctrl+S straight after typing saves the keystroke", async ({
  page,
}, testInfo) => {
  await openAndShow(page, A);
  await expectTitle(page, "A.md", false);
  await page.locator(FIRST_BLOCK).first().click();
  await page.keyboard.press("End");

  const keys = "abcdefghijklmnopqrst";
  const results: { expected: string; saved: string }[] = [];
  for (const [i, key] of [...keys].entries()) {
    await page.keyboard.type(key);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(
      (n) => window.rustModel.writes.length === n,
      i + 1,
    );
    const save = (await writes(page))[i];
    expect(save.result).toBe(A);
    results.push({
      expected: `Original A${keys.slice(0, i + 1)}\n`,
      saved: save.contents,
    });
  }

  const stale = results.filter((s) => s.saved !== s.expected);
  console.log(
    `[${testInfo.project.name}] ${results.length} saves, ${stale.length} missing a keystroke ${JSON.stringify(stale)}`,
  );
  expect(stale).toEqual([]);
  await expectSaved(page.getByRole("status"), results.at(-1)?.expected.length ?? null);
  // Every save went to A, and the marker and title follow the last.
  expect(new Set((await writes(page)).map((w) => w.openId))).toEqual(
    new Set([1]),
  );
  await expectTitle(page, "A.md", false);
});

// Open and Save pass the file's text through unchanged, so the line endings
// Save writes are the editor's (src/editor/codemirror.ts, "Line endings").
test("Save writes a CRLF file back in CRLF, with a line added by Enter", async ({
  page,
}) => {
  await page.evaluate((A) => {
    window.rustModel.files[A] = "Original A\r\n\r\nLast\r\n";
  }, A);
  await openAndShow(page, A);
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Added");
  await expectTitle(page, "A.md", true);
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.writes.length === 2);
  const expected = "Original A!\r\nAdded\r\n\r\nLast\r\n";
  expect((await writes(page)).map((s) => s.contents)).toEqual([
    "Original A\r\n\r\nLast\r\n",
    expected,
  ]);
  await expectSaved(page.getByRole("status"), expected.length);
  await expectTitle(page, "A.md", false);
  expect((await files(page))[A]).toBe(expected);
});

// With A displayed, Open B adds B in Rust before the App has B's contents.
// When the app held one document at a time, Rust switched to B there, and a
// Save in that interval sent A's contents, which Rust once wrote over B.
// Hold Open's reply after Rust has B, and press Ctrl+S: A is still the
// active tab, so A's contents go to A's own file, and never to B. B opens
// in a tab of its own, so Open asks nothing, and A stays open.
test("Save while Open's reply is pending writes A to A, never over B", async ({
  page,
}) => {
  await openAndShow(page, A);
  await typeAtEnd(page, "!");
  await expectTitle(page, "A.md", true);

  await page.evaluate(() => (window.rustModel.hold = "open_file"));
  await pick(page, B);
  await choose(page, "File", "Open…");
  await rustHas(page, B);
  expect(await openPaths(page)).toEqual([A, B]);

  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  expect(await writes(page)).toEqual([
    {
      cmd: "save_file",
      openId: 1,
      contents: "Original A!\n",
      overwrite: false,
      result: A,
    },
  ]);
  await expect(page.locator(".title-name")).toHaveAttribute("title", A);
  await expectSaved(page.getByRole("status"), 12);
  // A is still the active tab, and saved.
  await expectTitle(page, "A.md", false);

  await page.evaluate(() => window.rustModel.release());
  await expect(page.locator(".title-name")).toHaveAttribute("title", B);
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original B");
  await expectTitle(page, "B.md", false);
  // A stays open, in its tab.
  expect(await openPaths(page)).toEqual([A, B]);
  expect((await rust(page)).closes).toEqual([]);
  expect(await files(page)).toEqual({
    [A]: "Original A!\n",
    [B]: "Original B\n",
  });
  expect((await rust(page)).questions).toEqual([]);

  await saveBAndCheck(page);
  expect(await files(page)).toEqual({
    [A]: "Original A!\n",
    [B]: "Original B?\n",
  });
});

// The other order: Save starts first and is waiting for the editor's
// getMarkdown() when Open B is pressed, both key presses dispatched in one
// task. Open once went to Rust before the read settled (and on an engine
// whose read waited a frame, as the first prototype's did, the save was
// abandoned before it reached Rust). Later, with one document at a time,
// Open first waited for the saves already asked for, which decided whether
// anything was unsaved. Now Open drops nothing and asks nothing: A's save
// still writes A's text to A, whichever reaches Rust first, and B opens in
// a tab of its own.
for (const hold of [true, false]) {
  test(`Save waiting for its read writes A before Open adds B (Open reply ${hold ? "held" : "immediate"})`, async ({
    page,
  }) => {
    await openAndShow(page, A);
    await typeAtEnd(page, "!");
    await expectTitle(page, "A.md", true);
    await pick(page, B);

    await page.evaluate((hold) => {
      if (hold) window.rustModel.hold = "open_file";
      const press = (key: string) =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey: true }),
        );
      press("s");
      press("o");
      if (window.rustModel.documents.some((doc) => doc.path === "/fake/B.md"))
        throw new Error("Open reached Rust in the same task");
    }, hold);

    await page.waitForFunction(() => window.rustModel.writes.length === 1);
    expect(await writes(page)).toEqual([
      {
        cmd: "save_file",
        openId: 1,
        contents: "Original A!\n",
        overwrite: false,
        result: A,
      },
    ]);
    if (hold) {
      await rustHas(page, B);
      await page.evaluate(() => window.rustModel.release());
    }
    await expect(page.locator(".title-name")).toHaveAttribute("title", B);
    await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original B");
    await expectTitle(page, "B.md", false);
    // Give any further save frames to show up.
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    expect((await writes(page)).length).toBe(1);
    expect((await rust(page)).questions).toEqual([]);
    expect(await files(page)).toEqual({
      [A]: "Original A!\n",
      [B]: "Original B\n",
    });

    await saveBAndCheck(page);
  });
}

// Open pressed again while the first Open's reply is on its way. Both once
// went to Rust at once, which ended on whichever it finished last, and the
// App refused a late reply with the lower id. Now the second waits for the
// first to be shown (src/document.ts, `oneActionAtATime()`), so the tabs
// open in the order asked for. The file Rust saves to is the active tab's.
test("a second Open waits for the first, and Save writes to the file shown", async ({
  page,
}) => {
  await pick(page, A, B);
  await page.evaluate(() => (window.rustModel.hold = "open_file"));
  await choose(page, "File", "Open…");
  await rustHas(page, A);
  await choose(page, "File", "Open…");
  // Give the second Open time to reach Rust, which it mustn't yet.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  expect(await openPaths(page)).toEqual([A]);

  await page.evaluate(() => window.rustModel.release());
  await expect(page.locator(".title-name")).toHaveAttribute("title", B);
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original B");
  await expectTitle(page, "B.md", false);
  // A was shown, with nothing unsaved, so nothing was asked.
  expect((await rust(page)).questions).toEqual([]);

  await saveBAndCheck(page);
});
