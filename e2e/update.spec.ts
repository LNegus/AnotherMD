import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  failKeepsOf,
  gate,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  answer,
  B,
  expectTabs,
  FILES,
  lines,
  newTab,
  openTab,
  restart,
  start,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import {
  rust,
  UPDATE_NO_ANSWER,
  UPDATE_WINDOW_CLOSING,
  UPDATES_OFF,
  installerNotStarted,
} from "./rust.ts";

// Updates (src-tauri/src/update.rs) through the model of Rust's commands
// (e2e/rust.ts), driven as Settings drives them: the app's update
// functions in src/files.ts, called in the page, with no update UI. What
// matters here is that an update's close request is a close like any other
// to the App, so every unsaved tab's text is kept before the installer
// starts (`installed` records the disk then), Cancel at the question about
// a tab whose text couldn't be kept drops the update, and nothing is lost
// whichever order the replies come in.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

type UpdateCall = "updateInfo" | "checkUpdate" | "installUpdate";

/**
 * Call `name` from src/files.ts in the page: its value, or the sentence it
 * was refused with.
 */
function call(page: Page, name: UpdateCall) {
  return page.evaluate(
    async ({ url, name }) => {
      const files = (await import(
        /* @vite-ignore */ url
      )) as typeof import("../src/files.ts");
      return files[name]().then(
        (value) => ({ value }),
        (error: unknown) => ({ error: String(error) }),
      );
    },
    { url: "/src/files.ts", name },
  );
}

/** Updates on, with 0.2.0 to find. */
async function newerVersion(page: Page) {
  await page.evaluate(() => {
    const update = window.rustModel.update;
    update.supported = true;
    update.next = { version: "0.2.0", notes: "Better." };
    update.download = [
      { received: 1024, total: 3072 },
      { received: 3072, total: 3072 },
    ];
  });
  expect(await call(page, "checkUpdate")).toEqual({
    value: { version: "0.2.0", notes: "Better." },
  });
}

/** The notices about updates and closing, as the page got them. */
async function updateNotices(page: Page) {
  const model = await rust(page);
  return model.notices.filter((notice) =>
    ["update", "close"].includes((notice as { kind: string }).kind),
  );
}

/** A with "!" typed and B with "?" typed, B active, both unsaved. */
async function twoUnsaved(page: Page, restarts = false) {
  errors = await start(page, { init: controlCalls, restarts });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await expectTabs(page, ["A.md •", "[B.md •]"]);
}

test("with updates off, the version is given, nothing is asked, and both commands are refused", async ({
  page,
}) => {
  errors = await start(page);
  expect(await call(page, "updateInfo")).toEqual({
    value: { current: "0.1.0", supported: false },
  });
  expect(await call(page, "checkUpdate")).toEqual({ error: UPDATES_OFF });
  expect(await call(page, "installUpdate")).toEqual({ error: UPDATES_OFF });
  const model = await rust(page);
  expect(model.update.checks).toBe(0);
  expect(await updateNotices(page)).toEqual([]);
});

test("an update keeps every unsaved tab's text, untitled included, before the installer starts, and the next start brings them back", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await newTab(page);
  await page.keyboard.type("Draft");
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
  await newerVersion(page);
  // Installed at once: nothing was kept yet before the close request.
  expect(await call(page, "installUpdate")).toEqual({ value: "installing" });
  const model = await rust(page);
  // The download's notices, then one close request, marked as an update's.
  expect(await updateNotices(page)).toEqual([
    { kind: "update", received: 1024, total: 3072 },
    { kind: "update", received: 3072, total: 3072 },
    { kind: "close", request: 1, update: true },
  ]);
  expect(model.questions).toEqual([]);
  expect(model.askedHere).toBe(0);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  // As the installer started, both texts were on disk, and the session
  // had both tabs.
  expect(model.update.installed).toHaveLength(1);
  const { version, disk } = model.update.installed[0];
  expect(version).toBe("0.2.0");
  expect(disk.kept.map(({ path, text }) => ({ path, text }))).toEqual([
    { path: A, text: "Original A edited\n" },
    { path: null, text: "Draft" },
  ]);
  expect(disk.session?.tabs).toHaveLength(2);
  expect(disk.files).toEqual(FILES);
  expect(model.writes).toEqual([]);
  expect(model.update.results).toEqual(["installing"]);

  await restart(page);
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
  await expect(lines(page).first()).toHaveText("Draft");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A edited");
});

test("Cancel at the question about a tab whose text couldn't be kept drops the update, the tabs stay editable, and a later install works", async ({
  page,
}) => {
  await twoUnsaved(page);
  await newerVersion(page);
  await failKeepsOf(page, 2);
  await answer(page, "cancel");
  expect(await call(page, "installUpdate")).toEqual({ value: "cancelled" });
  let model = await rust(page);
  expect(model.questions).toEqual(["B.md"]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.update.installed).toEqual([]);
  expect(model.closed).toBe(false);
  expect(model.askedHere).toBe(0);
  for (const [name, text] of [
    ["B.md", "Original B?"],
    ["A.md", "Original A!"],
  ]) {
    await tab(page, name).click();
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText(`${text}+`);
  }
  // Again, with B's keeps working: installed, with both texts kept.
  await failKeepsOf(page, 2, null);
  expect(await call(page, "installUpdate")).toEqual({ value: "installing" });
  model = await rust(page);
  expect(model.update.results).toEqual(["cancelled", "installing"]);
  const kept = model.update.installed[0].disk.kept;
  expect(kept.map(({ path, text }) => ({ path, text }))).toEqual([
    { path: A, text: "Original A!+\n" },
    { path: B, text: "Original B?+\n" },
  ]);
});

test("a download that fails is refused, with no close request, and changes nothing", async ({
  page,
}) => {
  await twoUnsaved(page);
  await newerVersion(page);
  const failed =
    "The update to AnotherMD 0.2.0 couldn't be downloaded: connection reset. Nothing was changed.";
  await page.evaluate((failed) => {
    window.rustModel.update.failDownload = failed;
  }, failed);
  const before = await copies(page);
  expect(await call(page, "installUpdate")).toEqual({ error: failed });
  const model = await rust(page);
  expect(
    (await updateNotices(page)).filter(
      (notice) => (notice as { kind: string }).kind === "close",
    ),
  ).toEqual([]);
  expect(model.closeAnswers).toEqual([]);
  expect(model.update.installed).toEqual([]);
  expect(await copies(page)).toEqual(before);
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Original B?+");
});

test("a check that doesn't answer leaves the app usable, and a second check waits for the same answer", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.evaluate(() => {
    window.rustModel.update.supported = true;
    window.rustModel.update.next = "never";
  });
  const first = call(page, "checkUpdate");
  const second = call(page, "checkUpdate");
  await expect.poll(async () => (await rust(page)).update.checks).toBe(1);
  await typeAtEnd(page, " meanwhile");
  await expect(lines(page).first()).toHaveText("Original A meanwhile");
  await page.evaluate(() => {
    window.rustModel.update.next = { version: "0.3.0", notes: "" };
    window.rustModel.finishCheck();
  });
  const found = { value: { version: "0.3.0", notes: "" } };
  expect(await first).toEqual(found);
  expect(await second).toEqual(found);
  expect((await rust(page)).update.checks).toBe(1);
});

test("an installer that can't be started leaves the window open and the tabs editable, and says why", async ({
  page,
}) => {
  await twoUnsaved(page);
  await newerVersion(page);
  await page.evaluate(() => {
    window.rustModel.update.failStart =
      "The operation was canceled by the user";
  });
  expect(await call(page, "installUpdate")).toEqual({
    error: installerNotStarted("0.2.0", "The operation was canceled by the user"),
  });
  const model = await rust(page);
  expect(model.closed).toBe(false);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  expect(model.update.installed).toEqual([]);
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Original B?+");
  await expect
    .poll(() => copies(page))
    .toContainEqual({ path: B, text: "Original B?+\n" });
});

// The orders the replies can come in.

test.describe("orders", () => {
  test("the answer comes after Rust's time limit: the update is dropped, the late answer changes nothing, and the tabs are editable again", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await newerVersion(page);
    await gate(page, "answer_close");
    const installing = call(page, "installUpdate");
    await waiting(page, 1);
    await page.evaluate(() => window.rustModel.timeOutUpdate());
    expect(await installing).toEqual({ error: UPDATE_NO_ANSWER });
    await letThrough(page, 0, true);
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: true }]);
    const model = await rust(page);
    expect(model.closed).toBe(false);
    expect(model.askedHere).toBe(0);
    expect(model.update.installed).toEqual([]);
    // Both kept as the close asked; and editable again.
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A!\n" },
      { path: B, text: "Original B?\n" },
    ]);
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText("Original B?+");
    await expect
      .poll(() => copies(page))
      .toContainEqual({ path: B, text: "Original B?+\n" });
  });

  test("the window's own close while the update's waits asks Rust's own question, and the page's answer is still the update's", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await newerVersion(page);
    await gate(page, "answer_close");
    const installing = call(page, "installUpdate");
    await waiting(page, 1);
    // Rust's own question, answered Cancel: nothing closes for it.
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "here",
    );
    expect((await rust(page)).askedHere).toBe(1);
    await letThrough(page, 0, true);
    expect(await installing).toEqual({ value: "installing" });
    const model = await rust(page);
    expect(model.update.installed).toHaveLength(1);
    expect(model.update.installed[0].disk.kept.map(({ text }) => text)).toEqual([
      "Original A!\n",
      "Original B?\n",
    ]);
  });

  test("the window's own close first: the update is refused, asking nothing, and the window closes as usual", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await newerVersion(page);
    await gate(page, "answer_close");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await waiting(page, 1);
    expect(await call(page, "installUpdate")).toEqual({
      error: UPDATE_WINDOW_CLOSING,
    });
    await letThrough(page, 0, true);
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    const model = await rust(page);
    expect(model.update.installed).toEqual([]);
    // The download came, as it comes before the close request; no close
    // request was the update's.
    expect(await updateNotices(page)).toEqual([
      { kind: "close", request: 1 },
      { kind: "update", received: 1024, total: 3072 },
      { kind: "update", received: 3072, total: 3072 },
    ]);
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A!\n" },
      { path: B, text: "Original B?\n" },
    ]);
  });

  test("text typed just before the install, with an earlier keep still on its way: the newest text is what's on disk as the installer starts", async ({
    page,
  }) => {
    errors = await start(page, { init: controlCalls });
    await openTab(page, A);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, " one");
    // The pause's keep of " one" waits on its way.
    await waiting(page, 1);
    await typeAtEnd(page, " two");
    await newerVersion(page);
    const installing = call(page, "installUpdate");
    // The update's close request comes while that keep is on its way; the
    // close's keep of " one two" waits for it, then comes too.
    await expect
      .poll(async () => (await updateNotices(page)).length)
      .toBe(3);
    await letThrough(page, 0);
    await waiting(page, 1);
    expect((await rust(page)).update.installed).toEqual([]);
    await letThrough(page, 0, true);
    expect(await installing).toEqual({ value: "installing" });
    const model = await rust(page);
    const kept = model.update.installed[0].disk.kept;
    expect(kept.map(({ path, text }) => ({ path, text }))).toEqual([
      { path: A, text: "Original A one two\n" },
    ]);
  });
});
