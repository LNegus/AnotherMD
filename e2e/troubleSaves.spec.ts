import { expect, type Page, test } from "@playwright/test";
import {
  A,
  B,
  C,
  expectAsked,
  expectTabs,
  label,
  openTab,
  prompt,
  savePick,
  start,
  status,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Rust's `trouble` notice during a Save or Save As in the App: Rust tells
// of a record it couldn't write as the command that
// met it ends, just before that command's reply, so the save's own words
// would replace it in the status line at once. The status line says them
// both, the save's first, and each trouble once. Tauri's IPC is replaced
// by the model of the Rust commands (e2e/rust.ts).

const D = "/fake/D.md";

/** What the model's Rust says when it can't write the session. */
const SESSION =
  "AnotherMD couldn't record which tabs are open, in /config/session.json: it is read-only. If it stops before it can, the next start brings back the tabs it last recorded, and any unsaved text it has kept";

/** What the model's Rust says when it can't remove A's kept copy. */
const COPY = `${A}: the copy AnotherMD kept of its unsaved text, in /data/unsaved, is no longer needed, but it couldn't be removed: it is in use. It is still there, and the next start brings its text back in a Recovered tab`;

declare global {
  interface Window {
    heldNotices: { held: boolean; release: () => void };
  }
}

/**
 * In the page, before the App starts: while `heldNotices.held` is set,
 * Rust's notices wait, in order, until `heldNotices.release()`, as if they
 * reached the webview after the replies that follow them. The notices'
 * channel is the only one the App gives.
 */
function holdNotices() {
  type Transform = (
    callback: (data: unknown) => void,
    once?: boolean,
  ) => number;
  type Internals = { transformCallback: Transform };
  const internals = (window as unknown as { __TAURI_INTERNALS__: Internals })
    .__TAURI_INTERNALS__;
  const transform = internals.transformCallback;
  const waiting: (() => void)[] = [];
  const control = {
    held: false,
    release() {
      control.held = false;
      for (const deliver of waiting.splice(0)) deliver();
    },
  };
  window.heldNotices = control;
  internals.transformCallback = (callback, once) =>
    transform((data) => {
      if (control.held) waiting.push(() => callback(data));
      else callback(data);
    }, once);
}

const troubles = async (page: Page) =>
  (await rust(page)).notices.filter(
    (notice) => (notice as { kind?: string }).kind === "trouble",
  );

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test("a Save As that can't record the tabs says what it saved, then the trouble, which a later save doesn't say again", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.hold = "save_file_as";
  });
  await savePick(page, C);
  await page.keyboard.press("Control+Shift+s");
  // Told before the reply, which is held: said at once.
  await expect(status(page)).toHaveText(SESSION);
  await page.evaluate(() => window.rustModel.release());
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11, SESSION);
  expect(await troubles(page)).toEqual([{ kind: "trouble", message: SESSION }]);

  // Still unwritable: Rust doesn't tell of it again, and the status line
  // says only what was saved.
  await savePick(page, D);
  await page.keyboard.press("Control+Shift+s");
  await expect(label(page)).toHaveAttribute("title", D);
  await expectSaved(status(page), 11);
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await rust(page)).writes.length).toBe(3);
  await expectSaved(status(page), 11);
  expect(await troubles(page)).toHaveLength(1);
});

test("a Save whose kept copy can't be removed says what it saved, then the trouble", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "x");
  await waitForCount(page, "keeps", 1);
  await page.evaluate(() => (window.rustModel.failRemoves = true));
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12, COPY);
  expect(await troubles(page)).toEqual([{ kind: "trouble", message: COPY }]);
  expect((await rust(page)).files[A]).toBe("Original Ax\n");
});

test("Save As, from Save's question about a file gone from disk, says the trouble once", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await typeAtEnd(page, "x");
  await waitForCount(page, "keeps", 1);
  await page.evaluate((path) => delete window.rustModel.files[path], A);
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  // The tab's text is kept anew, the file having gone, which records the
  // tabs; then they can't be recorded.
  await waitForCount(page, "keeps", 2);
  await page.evaluate(() => (window.rustModel.failSession = true));
  await savePick(page, C);
  await prompt(page)
    .getByRole("button", { name: "Save As…", exact: true })
    .click();
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 12, SESSION);
  expect(await troubles(page)).toHaveLength(1);
});

/**
 * Save A, whose file has gone, with the session unwritable: the question
 * is open, and the trouble, told of as the tab's text was kept for the
 * file gone, is in the status line.
 */
async function saveGoneUnrecorded(page: Page) {
  await openTab(page, A);
  await page.evaluate((path) => {
    delete window.rustModel.files[path];
    window.rustModel.failSession = true;
  }, A);
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await waitForCount(page, "keeps", 1);
  await expect(status(page)).toHaveText(SESSION);
  expect(await troubles(page)).toEqual([{ kind: "trouble", message: SESSION }]);
}

const choose = (page: Page, name: string) =>
  prompt(page).getByRole("button", { name, exact: true }).click();

test("a trouble told before Save As is chosen, from Save's question about a file gone, is said after what it saved", async ({
  page,
}) => {
  errors = await start(page);
  await saveGoneUnrecorded(page);
  await savePick(page, C);
  await choose(page, "Save As…");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11, SESSION);
  expect((await rust(page)).files[C]).toBe("Original A\n");
  expect(await troubles(page)).toHaveLength(1);

  // Still unwritable, and not told of again: only what was saved. The
  // third write Rust was asked for, after the one that found A gone.
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await rust(page)).writes.length).toBe(3);
  await expectSaved(status(page), 11);
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble told before Save As is chosen, and one told as it saves, are each said once, in order", async ({
  page,
}) => {
  errors = await start(page);
  await saveGoneUnrecorded(page);
  // The copy kept for the file gone is no longer needed once C is saved.
  await page.evaluate(() => (window.rustModel.failRemoves = true));
  await savePick(page, C);
  await choose(page, "Save As…");
  await expect(label(page)).toHaveAttribute("title", C);
  const copy = COPY.replace(A, C);
  await expectSaved(status(page), 11, SESSION, copy);
  expect(await troubles(page)).toEqual([
    { kind: "trouble", message: SESSION },
    { kind: "trouble", message: copy },
  ]);
});

test("a trouble told before Save As is chosen, from Save's question, is said after a Save As that is cancelled", async ({
  page,
}) => {
  errors = await start(page);
  await saveGoneUnrecorded(page);
  await savePick(page, null);
  await choose(page, "Save As…");
  await expect(status(page)).toHaveText(
    `Save As cancelled: nothing was written. ${SESSION}`,
  );
  await expect(label(page)).toHaveAttribute("title", A);
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble told before Save's question about a file gone is answered Cancel is said after the cancelling", async ({
  page,
}) => {
  errors = await start(page);
  await saveGoneUnrecorded(page);
  await choose(page, "Cancel");
  await expect(status(page)).toHaveText(
    `Save cancelled: the file is no longer on disk, and nothing was written. ${SESSION}`,
  );
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble told once Save As is chosen, the keep for the file gone not yet at Rust, is said after what it saved", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.evaluate((path) => {
    delete window.rustModel.files[path];
    window.rustModel.failSession = true;
    window.rustModel.defer = "keep_unsaved";
  }, A);
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await troubles(page)).toEqual([]);
  await savePick(page, C);
  await choose(page, "Save As…");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11, SESSION);
  // The keep reaches Rust after the save: nothing more is told.
  await page.evaluate(() => window.rustModel.resume());
  await waitForCount(page, "keeps", 1);
  await expectSaved(status(page), 11, SESSION);
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble told before Save As is chosen, slow to come until it has saved, replaces what it saved", async ({
  page,
}) => {
  errors = await start(page, { init: holdNotices });
  await openTab(page, A);
  await page.evaluate((path) => {
    delete window.rustModel.files[path];
    window.rustModel.failSession = true;
    window.heldNotices.held = true;
  }, A);
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "is no longer on disk");
  await waitForCount(page, "keeps", 1);
  expect(await troubles(page)).toHaveLength(1);
  await savePick(page, C);
  await choose(page, "Save As…");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11);
  await page.evaluate(() => window.heldNotices.release());
  await expect(status(page)).toHaveText(SESSION);
  expect(await troubles(page)).toHaveLength(1);

  // The save over, its hearing is too: the next says only what it saved.
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await rust(page)).writes.length).toBe(3);
  await expectSaved(status(page), 11);
});

test("a trouble told after the Save As's reply replaces what it saved, and the next Save doesn't say it", async ({
  page,
}) => {
  errors = await start(page, { init: holdNotices });
  await openTab(page, A);
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.heldNotices.held = true;
  });
  await savePick(page, C);
  await page.keyboard.press("Control+Shift+s");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11);
  expect(await troubles(page)).toHaveLength(1);
  await page.evaluate(() => window.heldNotices.release());
  await expect(status(page)).toHaveText(SESSION);

  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await rust(page)).writes.length).toBe(2);
  await expectSaved(status(page), 11);
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble said in the saving tab stays with its Save As when another tab is shown before the reply", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", A);
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.hold = "save_file_as";
  });
  await savePick(page, C);
  await page.keyboard.press("Control+Shift+s");
  await expect(status(page)).toHaveText(SESSION);
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", B);
  const shownInB = await status(page).textContent();
  expect(shownInB).not.toContain("couldn't record");

  await page.evaluate(() => window.rustModel.release());
  await expectTabs(page, ["C.md", "[B.md]"]);
  await expect(status(page)).toHaveText(shownInB ?? "");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11, SESSION);
  expect(await troubles(page)).toHaveLength(1);
});

test("a trouble said in another tab, shown before Rust takes the Save As, stays there and not with the save", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await openTab(page, B);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", A);
  await page.evaluate(() => (window.rustModel.defer = "save_file_as"));
  await savePick(page, C);
  await page.keyboard.press("Control+Shift+s");
  await page.waitForFunction(() => window.rustModel.defer === null);
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", B);
  // Recorded with B shown; then the session can't be written.
  await expect
    .poll(async () => (await rust(page)).session?.active)
    .toBe(1);
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.resume();
  });
  await expectTabs(page, ["C.md", "[B.md]"]);
  await expect(status(page)).toHaveText(SESSION);
  await page.keyboard.press("Control+Shift+Tab");
  await expect(label(page)).toHaveAttribute("title", C);
  await expectSaved(status(page), 11);
  expect(await troubles(page)).toHaveLength(1);
});
