import { expect, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  B,
  C,
  emptyState,
  expectOffered,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  open,
  openTab,
  prompt,
  rustTabs,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
} from "./appTabs.ts";
import { type ModelSession, rust } from "./rust.ts";

// What the App does as it starts, in this order: it asks about the recovery
// copies saves left behind, each answered before the next step, so a
// restored copy is what its tab opens; then reopens the tabs open at the
// last quit (`restore_session`), in order, with the same tab active, each
// at its top and unmodified, naming the files that couldn't be opened; then
// opens the file passed on the command line or by the file association, in
// a new tab or its own, made active. A tab the user opens during the start
// is kept, and nothing typed is lost. The real App, with Tauri's IPC
// replaced by the model of the Rust commands (e2e/rust.ts); the session the
// last start left is the model's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const D = "/fake/D.md";
const GONE = "/fake/gone.md";
const FOUR = { ...FILES, [D]: "Original D\n" };

/** The session file the last start left: its files' tabs, and the active one's index. */
const session = (paths: string[], active: number | null): ModelSession => ({
  version: 1,
  tabs: paths.map((path) => ({ path })),
  active,
});

/** In the page, before the App starts: log each command the App calls, in order, in `window.calls`. */
function logCalls() {
  const page = window as unknown as {
    calls: string[];
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args: unknown, options?: unknown) => unknown;
    };
  };
  const internals = page.__TAURI_INTERNALS__;
  const invoke = internals.invoke;
  page.calls = [];
  // `options` carries the page's generation (src/ipc.ts).
  internals.invoke = (cmd, args, options) => {
    page.calls.push(cmd);
    return invoke(cmd, args, options);
  };
}

/**
 * The commands the App has called, in order, less the tabs and flags it
 * reports, the theme it tells the window (src/theme.ts), and the page's
 * generation, which the first call asks for (src/ipc.ts).
 */
const calls = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { calls: string[] }).calls.filter(
      (cmd) =>
        cmd !== "set_tabs" &&
        cmd !== "set_modified" &&
        cmd !== "set_window_theme" &&
        cmd !== "start_page",
    ),
  );

const gone = (path: string) =>
  `${path} is no longer there: it was moved or deleted`;

test("the tabs from last time come back in order, with the same tab active, each at its top and unmodified", async ({
  page,
}) => {
  // Long enough to scroll, so the top is a place of its own.
  const long = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}`);
  const files: Record<string, string> = {
    ...FILES,
    [B]: `${long.join("\n")}\n`,
  };
  errors = await start(page, { files, session: session([A, B, C], 1) });
  await expectTabs(page, ["A.md", "[B.md]", "C.md"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(lines(page).first()).toHaveText("Line 1");
  await expect(lines(page).first()).toBeInViewport();
  await expect(marker(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  const shown = await activeTab(page);
  expect(shown).toMatchObject({ anchor: 0, head: 0, undo: 0, focused: true });
  expect(shown.doc).toBe(files[B]);
  // Rust has them as the tabs, and saves the session as it was.
  await expect.poll(() => rustTabs(page)).toEqual({
    open: [
      { id: 1, path: A },
      { id: 2, path: B },
      { id: 3, path: C },
    ],
    tabs: [1, 2, 3],
    active: 2,
    title: "B.md — AnotherMD",
  });
  let model = await rust(page);
  expect(model.restores).toBe(1);
  expect(model.recoveryChecks).toBe(1);
  expect(model.session).toEqual(session([A, B, C], 1));
  expect(model.sessionWrites).toBe(0);

  // The others too, each at its top, unmodified.
  for (const [name, path] of [
    ["A.md", A],
    ["C.md", C],
  ]) {
    await tab(page, name).click();
    await expect(label(page)).toHaveAttribute("title", path);
    expect(await activeTab(page)).toMatchObject({
      doc: files[path],
      anchor: 0,
      head: 0,
      undo: 0,
    });
    await expect(marker(page)).toBeHidden();
  }
  // Nothing was written to any file, and the start ran once.
  await settle(page);
  model = await rust(page);
  expect(model.files).toEqual(files);
  expect(model.restores).toBe(1);
  expect(model.passedOpens).toEqual([{ args: { request: null }, result: "none" }]);
});

test("a file from last time that has gone is left out and named, and the active tab falls to the next that came back", async ({
  page,
}) => {
  errors = await start(page, { session: session([A, GONE, C], 1) });
  await expectTabs(page, ["A.md", "[C.md]"]);
  await expect(status(page)).toHaveText(
    `Couldn't reopen 1 tab from last time: ${gone(GONE)}`,
  );
  await expect(lines(page).first()).toHaveText("Original C");
  await expect.poll(async () => (await rust(page)).tabs).toEqual([1, 2]);
  // Rust keeps the session as it now is, without it.
  await expect
    .poll(async () => (await rust(page)).session)
    .toEqual(session([A, C], 1));
});

test("with every file from last time gone, the empty state shows and the status line names them", async ({
  page,
}) => {
  const other = "/fake/other.md";
  errors = await start(page, { session: session([GONE, other], 0) });
  await expect(status(page)).toHaveText(
    `Couldn't reopen 2 tabs from last time: ${gone(GONE)}; ${gone(other)}`,
  );
  await expect(emptyState(page)).toBeVisible();
  expect((await rust(page)).documents).toEqual([]);
});

test("the start asks about recovery copies first, then reopens the tabs from last time, then opens the file passed in", async ({
  page,
}) => {
  errors = await start(page, {
    files: FOUR,
    offers: [
      { id: 7, path: C, savedAt: Date.UTC(2026, 10, 9), contents: "C before\n" },
    ],
    session: session([A, C, B], 0),
    passed: D,
    init: logCalls,
  });
  await expectOffered(page, C);
  // Nothing else until it is answered.
  await settle(page);
  expect(await calls(page)).toEqual(["notices", "recovery_offers"]);
  // Nor the window with no file open, on the way to the tabs.
  await expect(emptyState(page)).toBeHidden();

  await prompt(page).getByRole("button", { name: "Restore" }).click();
  // The session's tabs, in order, C's showing the restored copy; then D,
  // passed in, made active.
  await expectTabs(page, ["A.md", "C.md", "B.md", "[D.md]"]);
  await expect(label(page)).toHaveAttribute("title", D);
  await expect(prompt(page)).toBeHidden();
  // And only then, with the tabs open, the first check of their files for
  // outside changes.
  await expect
    .poll(async () => (await calls(page)).filter((cmd) => cmd !== "update_info"))
    .toEqual([
      "notices",
      "recovery_offers",
      "resolve_recovery",
      "restore_session",
      "open_passed",
      "check_files",
    ]);
  // And the quiet check for updates, after the file passed in: in
  // this build, which doesn't update itself, it asks only for the version.
  const all = await calls(page);
  expect(all.filter((cmd) => cmd.includes("update"))).toEqual(["update_info"]);
  expect(all.indexOf("update_info")).toBeGreaterThan(all.indexOf("open_passed"));
  await tab(page, "C.md").click();
  await expect(lines(page).first()).toHaveText("C before");
  await expect(marker(page)).toBeHidden();
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.resolutions).toEqual([{ offer: 7, restore: true, result: C }]);
  expect(model.passedOpens).toEqual([{ args: { request: null }, result: D }]);
  // C opened once, by the restore; the session found it open.
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 1, path: C },
    { id: 2, path: A },
    { id: 3, path: B },
    { id: 4, path: D },
  ]);
  await expect.poll(async () => (await rust(page)).tabs).toEqual([2, 1, 3, 4]);
  expect(model.files).toEqual({ ...FOUR, [C]: "C before\n" });
  expect(model.closes).toEqual([]);
});

test("a file passed in that the tabs from last time have already: its tab is made active, not a second one", async ({
  page,
}) => {
  errors = await start(page, {
    session: session([A, B, C], 0),
    passed: B,
  });
  await expectTabs(page, ["A.md", "[B.md]", "C.md"]);
  await expect(label(page)).toHaveAttribute("title", B);
  const model = await rust(page);
  expect(model.documents).toHaveLength(3);
  expect(model.passedOpens).toEqual([{ args: { request: null }, result: B }]);
  await expect.poll(async () => (await rust(page)).active).toBe(2);
});

test("a file passed in still opens, made active, after the files from last time that couldn't be opened are named", async ({
  page,
}) => {
  errors = await start(page, {
    files: FOUR,
    session: session([A, GONE], 1),
    passed: D,
  });
  await expectTabs(page, ["A.md", "[D.md]"]);
  // Said in D's tab, which is shown, and in A's, active when it was said.
  const note = `Couldn't reopen 1 tab from last time: ${gone(GONE)}`;
  await expect(status(page)).toHaveText(note);
  await tab(page, "A.md").click();
  await expect(status(page)).toHaveText(note);
});

test("restore_session refused: the status line says so, and the file passed in still opens", async ({
  page,
}) => {
  errors = await start(page, {
    session: session([A], 0),
    passed: B,
    init: () => {
      window.rustModel.reject = "restore_session";
    },
  });
  await expectTabs(page, ["[B.md]"]);
  await expect(status(page)).toHaveText(
    "Couldn't reopen the tabs from last time: Error: restore_session was refused",
  );
});

test.describe("a tab opened during the start", () => {
  test("one the last session doesn't have is kept after its tabs, stays active, and keeps everything typed in it", async ({
    page,
  }) => {
    // The start's look for recovery copies is slow to answer.
    errors = await start(page, {
      files: FOUR,
      session: session([A, B], 1),
      init: () => {
        window.rustModel.hold = "recovery_offers";
      },
    });
    await openTab(page, D);
    await typeAtEnd(page, "!");
    // Then the session's reply is slow to come; typing goes on.
    await page.evaluate(() => {
      window.rustModel.defer = "restore_session";
      window.rustModel.release();
    });
    await page.keyboard.type("?");
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["A.md", "B.md", "[D.md •]"]);
    // The focus stayed in D: typing goes on there.
    await page.keyboard.type("#");
    await expect(lines(page).first()).toHaveText("Original D!?#");
    expect((await activeTab(page)).focused).toBe(true);
    for (const name of ["A.md", "B.md"]) {
      await tab(page, name).click();
      await expect(marker(page)).toBeHidden();
    }
    await expect.poll(() => rustTabs(page)).toEqual({
      open: [
        { id: 1, path: D },
        { id: 2, path: A },
        { id: 3, path: B },
      ],
      tabs: [2, 3, 1],
      active: 3,
      title: "B.md — AnotherMD",
    });
    expect((await rust(page)).files).toEqual(FOUR);
  });

  test("one the last session has moves to its place, keeps what was typed in it, and the last session's active tab is made active", async ({
    page,
  }) => {
    errors = await start(page, {
      session: session([A, B], 1),
      init: () => {
        window.rustModel.hold = "recovery_offers";
      },
    });
    await openTab(page, B);
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await expectTabs(page, ["B.md", "[A.md •]"]);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md •", "[B.md]"]);
    await tab(page, "A.md").click();
    await expect(lines(page).first()).toHaveText("Original A!");
    // Each file once: the session found both open.
    const model = await rust(page);
    expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 1, path: B },
      { id: 2, path: A },
    ]);
    expect(model.files).toEqual(FILES);
  });

  test("an open asked for while the session's reply is late waits for it, and lands after its tabs, made active", async ({
    page,
  }) => {
    errors = await start(page, {
      files: FOUR,
      session: session([A, B], 0),
      init: () => {
        window.rustModel.hold = "restore_session";
      },
    });
    await page.waitForFunction(() => window.rustModel.restores === 1);
    await open(page, D);
    await settle(page);
    expect((await rust(page)).openPicks).toEqual([D]);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["A.md", "B.md", "[D.md]"]);
    await expect.poll(async () => (await rust(page)).tabs).toEqual([1, 2, 3]);
  });
});

test.describe("closing the window during the start", () => {
  test("while the recovery question is up: the window closes, and the tabs from last time are left for the next start", async ({
    page,
  }) => {
    errors = await start(page, {
      offers: [
        { id: 7, path: C, savedAt: Date.UTC(2026, 10, 9), contents: "C before\n" },
      ],
      session: session([A, B], 0),
      passed: C,
    });
    await expectOffered(page, C);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await waitForCount(page, "closeAnswers", 1);
    expect((await rust(page)).closed).toBe(true);
    // Answered as the window goes: nothing follows it.
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await settle(page);
    const model = await rust(page);
    expect(model.restores).toBe(0);
    expect(model.passedOpens).toEqual([]);
    expect(model.session).toEqual(session([A, B], 0));
    expect(model.sessionWrites).toBe(0);
    expect(model.offers.map(({ id }) => id)).toEqual([7]);
  });

  test("while the session's reply is late: the close waits for the tabs, then asks about them", async ({
    page,
  }) => {
    errors = await start(page, {
      session: session([A, B], 0),
      passed: C,
      init: () => {
        window.rustModel.hold = "restore_session";
      },
    });
    await page.waitForFunction(() => window.rustModel.restores === 1);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await page.evaluate(() => window.rustModel.release());
    await waitForCount(page, "closeAnswers", 1);
    const model = await rust(page);
    // Nothing unsaved: it closes, with the session's tabs, and the file
    // passed in isn't opened into a window that is going.
    expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
    expect(model.closed).toBe(true);
    await settle(page);
    expect((await rust(page)).passedOpens).toEqual([]);
    expect((await rust(page)).session).toEqual(session([A, B], 0));
  });
});
