import { expect, type Page, test } from "@playwright/test";
import { controlCalls, copies, failKeepsOf, gate, letThrough, waiting } from "./appKeep.ts";
import {
  A,
  expectTabs,
  FILES,
  lines,
  newTab,
  openTab,
  restart,
  settle,
  status,
  tab,
  tabStrip,
  typeAtEnd,
} from "./appTabs.ts";
import { installerNotStarted, rust, UPDATE_NO_ANSWER } from "./rust.ts";
import {
  categoryTab,
  dropDown,
  screen,
  settings,
  showCategory,
} from "./settingsScreen.ts";
import {
  available,
  CANCELLED,
  checkLine,
  checkNowButton,
  checks,
  DOWNLOAD_FAILED,
  FOUND,
  installButton,
  installLine,
  marker,
  openScreen,
  startWithUpdates,
  updateCalls,
  waitForChecks,
  WEEK,
} from "./updateApp.ts";

// Install and restart (src/update.ts): Rust downloads the update, then
// asks to close the window as an update's, which the App answers as any
// close: every unsaved tab's text kept before the installer starts, and
// only a tab whose text can't be kept asked about, with the settings
// screen closed first so the question shows over the app. Cancel, or a
// failure, leaves the tabs as they were, and the screen opens again saying
// why, with Install and restart working again. On the model of the Rust
// commands (e2e/rust.ts): `installed` records the disk as the installer
// started, and a restart of the page stands in for the app starting again
// once it's installed.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * A with " edited" typed and an untitled tab with "Draft", both unsaved,
 * the untitled one active; the start's check has found 0.2.0.
 */
async function twoUnsaved(page: Page, restarts = false) {
  errors = await startWithUpdates(
    page,
    { supported: true, next: FOUND },
    { init: controlCalls, restarts },
  );
  await expect(marker(page)).toBeVisible();
  await openTab(page, A);
  await typeAtEnd(page, " edited");
  await newTab(page);
  await page.keyboard.type("Draft");
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
}

/** The tab bar without which tab is active. */
const strip = async (page: Page) =>
  (await tabStrip(page)).map((name) => name.replace(/^\[(.*)\]$/, "$1"));

/** The model's document of A, by id. */
const idOf = async (page: Page, path: string) =>
  (await rust(page)).documents.find((doc) => doc.path === path)?.id ?? -1;

test("an unsaved untitled tab and an unsaved file tab: both texts are kept before the installer starts, and the restart brings both back", async ({
  page,
}) => {
  await twoUnsaved(page, true);
  await openScreen(page);
  await expect(checkLine(page)).toHaveText(available("0.2.0"));
  await installButton(page).click();
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  const model = await rust(page);
  // The download, then the update's close request: nothing asked.
  expect(
    model.notices.filter((n) => ["update", "close"].includes((n as { kind: string }).kind)),
  ).toEqual([
    { kind: "update", received: 4096, total: 4096 },
    { kind: "close", request: 1, update: true },
  ]);
  expect(model.questions).toEqual([]);
  expect(model.askedHere).toBe(0);
  // As the installer started, both texts were on disk, and the session had
  // both tabs; no file was written.
  expect(model.update.installed).toHaveLength(1);
  const { version, disk } = model.update.installed[0];
  expect(version).toBe("0.2.0");
  expect(disk.kept.map(({ path, text }) => ({ path, text }))).toEqual([
    { path: A, text: "Original A edited\n" },
    { path: null, text: "Draft" },
  ]);
  expect(disk.session?.tabs).toHaveLength(2);
  expect(disk.files).toEqual(FILES);
  expect(model.update.results).toEqual(["installing"]);
  // The screen closed as the close request came.
  await expect(screen(page)).toBeHidden();

  // Installed, and started again: both tabs, with their text.
  await restart(page);
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
  await expect(lines(page).first()).toHaveText("Draft");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A edited");
});

test("a tab whose text can't be kept: the question shows over the app with that tab, not behind Settings; Cancel leaves every tab as it was, says so, and Install and restart works again", async ({
  page,
}) => {
  await twoUnsaved(page);
  // A's keeps fail from now on, with an edit not kept yet.
  await failKeepsOf(page, await idOf(page, A));
  await tab(page, "A.md").click();
  await typeAtEnd(page, "!");
  await tab(page, "Untitled").click();
  await expectTabs(page, ["A.md •", "[Untitled •]"]);
  await openScreen(page);
  // The question, held on its way to Rust, to see what it shows over.
  await page.evaluate(() => (window.rustModel.defer = "ask_to_save"));
  await installButton(page).click();
  await page.waitForFunction(() => window.rustModel.defer === null);
  // The screen has closed, and A, the tab asked about, is shown.
  await expect(screen(page)).toBeHidden();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expectTabs(page, ["[A.md •]", "Untitled •"]);
  await expect(lines(page).first()).toBeVisible();
  await expect(lines(page).first()).toHaveText("Original A edited!");
  // Cancel (no answer queued).
  await page.evaluate(() => window.rustModel.resume());
  await expect.poll(async () => (await rust(page)).update.results).toEqual(["cancelled"]);
  let model = await rust(page);
  expect(model.questions).toEqual(["A.md"]);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.update.installed).toEqual([]);
  expect(model.closed).toBe(false);

  // The screen again, saying so, with the focus on Install and restart.
  await expect(screen(page)).toBeVisible();
  await expect(installLine(page)).toHaveText(CANCELLED);
  await expect(installButton(page)).toBeEnabled();
  await expect(installButton(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  // Every tab, its text and its unsaved marker as they were; and editable.
  expect(await strip(page)).toEqual(["A.md •", "Untitled •"]);
  await expect(lines(page).first()).toHaveText("Original A edited!");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Draft+");
  await tab(page, "A.md").click();
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Original A edited!+");

  // Again, with A's keeps working: installed, with both texts kept.
  await failKeepsOf(page, await idOf(page, A), null);
  await openScreen(page);
  await installButton(page).click();
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  model = await rust(page);
  expect(model.update.results).toEqual(["cancelled", "installing"]);
  // In either order: A's copy was written again once its keeps worked.
  const kept = model.update.installed[0].disk.kept.map(({ path, text }) => ({ path, text }));
  expect(kept).toHaveLength(2);
  expect(kept).toEqual(
    expect.arrayContaining([
      { path: A, text: "Original A edited!+\n" },
      { path: null, text: "Draft+" },
    ]),
  );
});

test("a failed download: its sentence, the tabs untouched, nothing closed, and Install and restart working again", async ({
  page,
}) => {
  await twoUnsaved(page);
  const before = await copies(page);
  await page.evaluate((failed) => {
    window.rustModel.update.failDownload = failed;
  }, DOWNLOAD_FAILED);
  await openScreen(page);
  await installButton(page).click();
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
  await expect(installButton(page)).toBeEnabled();
  await expect(screen(page)).toBeVisible();
  let model = await rust(page);
  expect(model.notices.filter((n) => (n as { kind: string }).kind === "close")).toEqual([]);
  expect(model.closeAnswers).toEqual([]);
  expect(model.update.installed).toEqual([]);
  expect(await copies(page)).toEqual(before);
  await page.keyboard.press("Escape");
  expect(await strip(page)).toEqual(["A.md •", "Untitled •"]);
  await expect(lines(page).first()).toHaveText("Draft");

  await openScreen(page);
  await installButton(page).click();
  await expect.poll(async () => (await rust(page)).closed).toBe(true);
  model = await rust(page);
  expect(model.update.results).toEqual([DOWNLOAD_FAILED, "installing"]);
});

test("an installer that can't be started, once the screen closed for the update: the screen opens again with why, and the tabs are editable", async ({
  page,
}) => {
  await twoUnsaved(page);
  const why = "The operation was canceled by the user";
  await page.evaluate((why) => {
    window.rustModel.update.failStart = why;
  }, why);
  await openScreen(page);
  await installButton(page).click();
  await expect(installLine(page)).toHaveText(installerNotStarted("0.2.0", why));
  await expect(screen(page)).toBeVisible();
  await expect(installButton(page)).toBeFocused();
  const model = await rust(page);
  expect(model.closed).toBe(false);
  expect(model.closeAnswers).toEqual([{ request: 1, close: true }]);
  await page.keyboard.press("Escape");
  await typeAtEnd(page, "+");
  await expect(lines(page).first()).toHaveText("Draft+");
});

test.describe("orders", () => {
  test("the screen moved to another category, with a drop-down's list open, as the download ends and the screen closes for the question: the list goes with it, nothing is chosen, and Cancel opens the screen again on Updates at Install and restart", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await failKeepsOf(page, await idOf(page, A));
    await tab(page, "A.md").click();
    await typeAtEnd(page, "!");
    await page.evaluate(() => (window.rustModel.update.holdDownload = true));
    await openScreen(page);
    await installButton(page).click();
    await expect(installLine(page)).toContainText("Downloading the update");
    // Meanwhile: Editor, with the line width's list open on another value.
    await showCategory(page, "Editor");
    await dropDown(page, "Line width").click();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.evaluate(() => (window.rustModel.defer = "ask_to_save"));
    await page.evaluate(() => window.rustModel.finishDownload());
    await page.waitForFunction(() => window.rustModel.defer === null);
    await expect(screen(page)).toBeHidden();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    expect((await settings(page)).lineWidth).toBe("medium");
    // Cancel: the screen again, on Updates, at Install and restart.
    await page.evaluate(() => window.rustModel.resume());
    await expect(screen(page)).toBeVisible();
    await expect(categoryTab(page, "Updates")).toHaveAttribute("aria-selected", "true");
    await expect(installLine(page)).toHaveText(CANCELLED);
    await expect(installButton(page)).toBeFocused();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(screen(page)).toBeHidden();
    expect(await strip(page)).toEqual(["A.md •", "Untitled •"]);
    await expect(lines(page).first()).toHaveText("Original A edited!");
    expect((await settings(page)).lineWidth).toBe("medium");
    expect((await rust(page)).update.installed).toEqual([]);
  });

  test("the screen closed while it downloads: the outcome is said in the status line, and the screen has it too", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await page.evaluate((failed) => {
      const update = window.rustModel.update;
      update.holdDownload = true;
      update.failDownload = failed;
    }, DOWNLOAD_FAILED);
    await openScreen(page);
    await installButton(page).click();
    await expect(installLine(page)).toHaveText("Downloading the update: 4 KB of 4 KB (100%)");
    await page.keyboard.press("Escape");
    await expect(screen(page)).toBeHidden();
    await page.evaluate(() => window.rustModel.finishDownload());
    await expect(status(page)).toContainText(DOWNLOAD_FAILED);
    await expect(screen(page)).toBeHidden();
    await openScreen(page);
    await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
  });

  test("text typed while the download is on its way, the screen closed, is what's on disk as the installer starts", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await page.evaluate(() => (window.rustModel.update.holdDownload = true));
    await openScreen(page);
    await installButton(page).click();
    await expect(installLine(page)).toContainText("Downloading the update");
    await page.keyboard.press("Escape");
    await expect(screen(page)).toBeHidden();
    await typeAtEnd(page, " meanwhile");
    await expect(lines(page).first()).toHaveText("Draft meanwhile");
    await page.evaluate(() => window.rustModel.finishDownload());
    await expect.poll(async () => (await rust(page)).closed).toBe(true);
    const kept = (await rust(page)).update.installed[0].disk.kept;
    expect(kept.map(({ path, text }) => ({ path, text }))).toEqual([
      { path: A, text: "Original A edited\n" },
      { path: null, text: "Draft meanwhile" },
    ]);
  });

  test("Install and restart pressed twice at once installs once", async ({ page }) => {
    await twoUnsaved(page);
    await page.evaluate((failed) => {
      const update = window.rustModel.update;
      update.holdDownload = true;
      update.failDownload = failed;
    }, DOWNLOAD_FAILED);
    await openScreen(page);
    await installButton(page).dblclick();
    await expect(installButton(page)).toBeDisabled();
    await page.evaluate(() => window.rustModel.finishDownload());
    await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
    expect((await updateCalls(page)).filter((call) => call === "install_update")).toEqual([
      "install_update",
    ]);
    expect((await rust(page)).update.results).toEqual([DOWNLOAD_FAILED]);
  });

  test("more than a week while an install is under way, and after it has failed, checks nothing: the start's check was the only one", async ({
    page,
  }) => {
    await page.clock.install();
    await twoUnsaved(page);
    await waitForChecks(page, 1);
    await page.evaluate((failed) => {
      const update = window.rustModel.update;
      update.holdDownload = true;
      update.failDownload = failed;
    }, DOWNLOAD_FAILED);
    await openScreen(page);
    await installButton(page).click();
    await expect(installLine(page)).toContainText("Downloading the update");
    await page.clock.fastForward(WEEK + 60 * 60 * 1000);
    await settle(page);
    expect(await checks(page)).toBe(1);
    await page.evaluate(() => window.rustModel.finishDownload());
    await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
    await page.clock.fastForward(WEEK + 60 * 60 * 1000);
    await settle(page);
    expect(await checks(page)).toBe(1);
  });

  test("Check for updates pressed while the start's check is still out joins it: one check, its result on the line, and the status line says it once", async ({
    page,
  }) => {
    errors = await startWithUpdates(page, { supported: true, next: "never" });
    await waitForChecks(page, 1);
    await openTab(page, A);
    await openScreen(page);
    await checkNowButton(page).click();
    await expect(checkLine(page)).toHaveText("Checking…");
    await page.evaluate(() => {
      window.rustModel.update.next = { version: "0.2.0", notes: "Better." };
      window.rustModel.finishCheck();
    });
    await expect(checkLine(page)).toHaveText(available("0.2.0"));
    expect(await checks(page)).toBe(1);
    await page.keyboard.press("Escape");
    await expect(status(page)).toContainText(
      "Version 0.2.0 is available. Open Settings to install it.",
    );
    await expect(marker(page)).toBeVisible();
  });

  test("Rust's time limit on the window's answer, with the screen closed for the update: the screen opens again with why; the late answer closes nothing", async ({
    page,
  }) => {
    await twoUnsaved(page);
    await gate(page, "answer_close");
    await openScreen(page);
    await installButton(page).click();
    await waiting(page, 1);
    await expect(screen(page)).toBeHidden();
    await page.evaluate(() => window.rustModel.timeOutUpdate());
    await expect(screen(page)).toBeVisible();
    await expect(installLine(page)).toHaveText(UPDATE_NO_ANSWER);
    await expect(installButton(page)).toBeFocused();
    await letThrough(page, 0, true);
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: true }]);
    const model = await rust(page);
    expect(model.closed).toBe(false);
    expect(model.update.installed).toEqual([]);
    await page.keyboard.press("Escape");
    await typeAtEnd(page, "+");
    await expect(lines(page).first()).toHaveText("Draft+");
    expect(await strip(page)).toEqual(["A.md •", "Untitled •"]);
  });
});
