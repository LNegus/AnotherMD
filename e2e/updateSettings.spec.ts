import { expect, type Page, test } from "@playwright/test";
import { A, activeTab, expectTabs, lines, openTab, settle, typeAtEnd } from "./appTabs.ts";
import { textContrasts } from "./contrast.ts";
import { rust } from "./rust.ts";
import { categoryTab, closeSettings, screen } from "./settingsScreen.ts";
import {
  available,
  CHECK_FAILED,
  CHECK_LABEL,
  CHECK_HELP,
  CHECKING,
  checkSwitch,
  checkLine,
  checkNowButton,
  checks,
  checksOff,
  DOWNLOAD_FAILED,
  FOUND,
  HINT,
  installButton,
  installLine,
  marker,
  nextFinds,
  notes,
  openScreen,
  section,
  settingsButton,
  startWithUpdates,
  UP_TO_DATE,
  updateCalls,
  VERSION,
  waitForChecks,
} from "./updateApp.ts";

// The Updates category of the settings screen (src/Settings.tsx,
// `Updates`, and src/update.ts; in its chosen rows), in a build that
// updates itself, as a release build on Windows does: the
// version, the setting, Check for updates (once called Check now) through
// "Checking…" to each result, the notes as plain text, Install and restart
// with how far its download is, and the keyboard and both themes. The
// quiet check is off in most of these, so only Check for updates checks.
// On the model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Check for updates, answered when `finish` says, with `next` found. */
async function checkNow(page: Page, next: Parameters<typeof nextFinds>[1]) {
  const before = await checks(page);
  await nextFinds(page, "never");
  await checkNowButton(page).click();
  await expect(checkLine(page)).toHaveText(CHECKING);
  await waitForChecks(page, before + 1);
  await nextFinds(page, next);
  await page.evaluate(() => window.rustModel.finishCheck());
  await expect(checkLine(page)).not.toHaveText(CHECKING);
}

test("the version, the setting, and Check for updates through Checking… to each result, with the buttons' states", async ({
  page,
}) => {
  errors = await startWithUpdates(page, { supported: true }, { init: checksOff });
  await openScreen(page);
  await expect(section(page).locator(".update-version")).toHaveText(VERSION);
  await expect(checkSwitch(page)).not.toBeChecked();
  await expect(checkSwitch(page)).toBeEnabled();
  await expect(checkNowButton(page)).toBeEnabled();
  await expect(checkLine(page)).toHaveText("");
  await expect(installButton(page)).toHaveCount(0);

  // Checking…: Check for updates is disabled until it answers. Nothing newer.
  await nextFinds(page, "never");
  await checkNowButton(page).click();
  await expect(checkLine(page)).toHaveText(CHECKING);
  await expect(checkNowButton(page)).toBeDisabled();
  await checkNowButton(page).click({ force: true });
  await settle(page);
  expect(await checks(page)).toBe(1);
  await nextFinds(page, null);
  await page.evaluate(() => window.rustModel.finishCheck());
  await expect(checkLine(page)).toHaveText(UP_TO_DATE);
  await expect(checkNowButton(page)).toBeEnabled();
  await expect(installButton(page)).toHaveCount(0);

  // A version: its notes, and Install and restart, with the line under it.
  await checkNow(page, FOUND);
  await expect(checkLine(page)).toHaveText(available("0.2.0"));
  await expect(section(page).locator(".update-notes-label")).toHaveText("What's new in 0.2.0");
  await expect(notes(page)).toHaveText(FOUND.notes);
  await expect(section(page).getByRole("region", { name: "What's new in 0.2.0" })).toBeVisible();
  await expect(installButton(page)).toBeEnabled();
  await expect(section(page).locator(".update-hint")).toHaveText(HINT);
  await expect(installLine(page)).toHaveText("");
  // Found by Check for updates: the marker too.
  await expect(marker(page)).toBeVisible();

  // Checking again: both buttons wait for it. Then a failure: its
  // sentence, and what the last check found is still there to install.
  await nextFinds(page, "never");
  await checkNowButton(page).click();
  await expect(checkLine(page)).toHaveText(CHECKING);
  await expect(checkNowButton(page)).toBeDisabled();
  await expect(installButton(page)).toBeDisabled();
  await nextFinds(page, { error: CHECK_FAILED });
  await page.evaluate(() => window.rustModel.finishCheck());
  await expect(checkLine(page)).toHaveText(CHECK_FAILED);
  await expect(installButton(page)).toBeEnabled();
  await expect(notes(page)).toHaveText(FOUND.notes);

  // Nothing newer after all: nothing to install.
  await checkNow(page, null);
  await expect(checkLine(page)).toHaveText(UP_TO_DATE);
  await expect(installButton(page)).toHaveCount(0);
  await expect(notes(page)).toHaveCount(0);

  // A version with no notes: no box, and Install and restart.
  await checkNow(page, { version: "0.2.1", notes: "" });
  await expect(checkLine(page)).toHaveText(available("0.2.1"));
  await expect(notes(page)).toHaveCount(0);
  await expect(installButton(page)).toBeEnabled();

  // One check per press that wasn't disabled: five.
  expect(await checks(page)).toBe(5);
  expect(await updateCalls(page)).toEqual(["update_info", ...Array<string>(5).fill("check_update")]);
  expect((await rust(page)).update.results).toEqual([]);
});

test("the notes are text: HTML, a script, Markdown and a very long line show exactly as written, and nothing in them runs or opens", async ({
  page,
}) => {
  const long = `${"W".repeat(600)}${"x1".repeat(400)}`;
  const text = [
    `<img src=x onerror="window.ran = 'img'">`,
    "<script>window.ran = 'script'</script>",
    "[a link](https://example.com/notes) and <a href=\"https://example.com/a\">an anchor</a>",
    "**not bold** and `not code`",
    "",
    long,
    "The end.",
  ].join("\n");
  errors = await startWithUpdates(page, { supported: true }, { init: checksOff });
  await openScreen(page);
  await checkNow(page, { version: "0.2.0", notes: text });
  // Exactly those characters, the line breaks kept.
  expect(await notes(page).evaluate((el) => el.textContent)).toBe(text);
  // One text node, and nothing else.
  expect(
    await notes(page).evaluate(
      (el) => el.childNodes.length === 1 && el.firstChild?.nodeType === Node.TEXT_NODE,
    ),
  ).toBe(true);
  expect(await notes(page).evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("pre-wrap");
  // Nothing made of them: no image, script, link, bold or code, anywhere.
  await expect(screen(page).locator("img, script, a, strong, em, code, iframe")).toHaveCount(0);
  expect(await page.evaluate(() => (window as { ran?: string }).ran)).toBeUndefined();
  // However long, they scroll with the right side, the long line wrapped:
  // nothing goes sideways, the screen included, which keeps its size.
  expect(await notes(page).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  expect(
    await section(page).evaluate((el) => ({
      down: el.scrollHeight > el.clientHeight,
      sideways: el.scrollWidth > el.clientWidth,
    })),
  ).toEqual({ down: true, sideways: false });
  expect(await screen(page).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  expect((await screen(page).boundingBox())?.height).toBe(350);
  // A click, or a Ctrl+click, on the "link" opens nothing.
  await notes(page).getByText("[a link]", { exact: false }).click();
  await notes(page).getByText("[a link]", { exact: false }).click({ modifiers: ["Control"] });
  await settle(page);
  expect((await rust(page)).linksOpened).toEqual([]);
  expect(page.url()).toMatch(/\/$/);
  await expect(screen(page)).toBeVisible();
});

test("the download's progress: before its first notice, with a total, and with none; Check for updates and Install stay disabled meanwhile", async ({
  page,
}) => {
  errors = await startWithUpdates(page, { supported: true }, { init: checksOff });
  await openScreen(page);
  await checkNow(page, FOUND);

  // Nothing heard yet.
  await page.evaluate(() => {
    const update = window.rustModel.update;
    update.download = [];
    update.holdDownload = true;
    update.failDownload = "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";
  });
  await installButton(page).click();
  await expect(installLine(page)).toHaveText("Downloading the update…");
  await expect(installButton(page)).toBeDisabled();
  await expect(checkNowButton(page)).toBeDisabled();
  await page.evaluate(() => window.rustModel.finishDownload());
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);

  // A total: how much of it, and the share.
  await page.evaluate(() => {
    const update = window.rustModel.update;
    update.download = [
      { received: 262144, total: 4194304 },
      { received: 1048576, total: 4194304 },
    ];
    update.holdDownload = true;
    update.failDownload = "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";
  });
  await installButton(page).click();
  await expect(installLine(page)).toHaveText("Downloading the update: 1.0 MB of 4.0 MB (25%)");
  await expect(installButton(page)).toBeDisabled();
  await expect(checkNowButton(page)).toBeDisabled();
  // A second press, forced past the disabled state, starts nothing.
  await installButton(page).click({ force: true });
  await page.evaluate(() => window.rustModel.finishDownload());
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);

  // No total: how much so far, under a megabyte.
  await page.evaluate(() => {
    const update = window.rustModel.update;
    update.download = [{ received: 512000, total: null }];
    update.holdDownload = true;
    update.failDownload = "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";
  });
  await installButton(page).click();
  await expect(installLine(page)).toHaveText("Downloading the update: 500 KB");
  await page.evaluate(() => window.rustModel.finishDownload());
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
  await expect(installButton(page)).toBeEnabled();
  await expect(checkNowButton(page)).toBeEnabled();
  expect((await updateCalls(page)).filter((call) => call === "install_update")).toHaveLength(3);
  expect((await rust(page)).update.results).toEqual([
    DOWNLOAD_FAILED,
    DOWNLOAD_FAILED,
    DOWNLOAD_FAILED,
  ]);
});

test("the keyboard alone: open Settings, go to Updates, turn the setting off and on, check, scroll the notes, Install and restart, and close", async ({
  page,
}) => {
  errors = await startWithUpdates(page, { supported: true, next: "never" }, { init: checksOff });
  await openTab(page, A);
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  // Updates is the last category: End, or Up from the first.
  await expect(categoryTab(page, "Appearance")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(categoryTab(page, "Updates")).toBeFocused();
  await expect(section(page).locator(".update-version")).toHaveText(VERSION);

  // Check for updates first, then the setting.
  await page.keyboard.press("Tab");
  await expect(checkNowButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(checkSwitch(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(checkSwitch(page)).toBeChecked();
  await page.keyboard.press("Space");
  await expect(checkSwitch(page)).not.toBeChecked();
  await page.keyboard.press("Shift+Tab");
  await expect(checkNowButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(checkLine(page)).toHaveText(CHECKING);
  // The focus stays on it while it is disabled.
  await expect(checkNowButton(page)).toBeFocused();
  await nextFinds(page, { version: "0.2.0", notes: Array.from({ length: 40 }, (_, i) => `Change ${i + 1}`).join("\n") });
  await page.evaluate(() => window.rustModel.finishCheck());
  await expect(checkLine(page)).toHaveText(available("0.2.0"));
  await expect(checkNowButton(page)).toBeFocused();

  // Install and restart, then the notes: Tab stops at them, and the keys
  // scroll the right side, which they are in.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(installButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notes(page)).toBeFocused();
  const scrolled = () => section(page).evaluate((el) => el.scrollTop);
  const before = await scrolled();
  await page.keyboard.press("PageDown");
  await expect.poll(scrolled).toBeGreaterThan(before);
  const paged = await scrolled();
  await page.keyboard.press("ArrowDown");
  await expect.poll(scrolled).toBeGreaterThan(paged);

  // Install and restart, with the download held, then failing.
  await page.evaluate(() => {
    const update = window.rustModel.update;
    update.holdDownload = true;
    update.failDownload = "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";
  });
  await page.keyboard.press("Shift+Tab");
  await expect(installButton(page)).toBeFocused();
  await expect(installButton(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(installButton(page)).toBeDisabled();
  await expect(installButton(page)).toBeFocused();
  await page.evaluate(() => window.rustModel.finishDownload());
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
  await expect(installButton(page)).toBeEnabled();
  await expect(installButton(page)).toBeFocused();

  // Then Escape: the editor has the focus back, with its text. Opened
  // again, it is on Updates, where it was.
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
  expect(await activeTab(page)).toMatchObject({ doc: "Original A typed\n", focused: true });
  await page.keyboard.press("Control+,");
  await expect(categoryTab(page, "Updates")).toBeFocused();
  await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
  await page.keyboard.press("Escape");
  await expectTabs(page, ["[A.md •]"]);
});

test("long notes scroll inside the right side: the screen stays 720 by 350 in the default window, and the category's name and Close stay in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  const long = Array.from({ length: 80 }, (_, i) => `Change ${i + 1}: something that got better.`).join("\n");
  errors = await startWithUpdates(page, { supported: true, next: { version: "0.2.0", notes: long } }, { init: checksOff });
  await openScreen(page);
  await checkNowButton(page).click();
  await expect(notes(page)).toHaveText(long);
  expect(await screen(page).boundingBox()).toEqual({ x: 40, y: 125, width: 720, height: 350 });
  const close = screen(page).getByRole("button", { name: "Close", exact: true });
  const title = screen(page).getByRole("heading", { level: 3 });
  await section(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(notes(page).getByText("Change 80", { exact: false })).toBeInViewport();
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(title).toHaveText("Updates");
  expect(await screen(page).evaluate((el) => el.scrollTop)).toBe(0);
  await close.click();
  await expect(screen(page)).toBeHidden();
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the section, with a version found, its notes and the install's line, is readable, WCAG AA 4.5:1, and the marker stands out from the tab strip, 3:1`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme });
    errors = await startWithUpdates(page, { supported: true, next: FOUND });
    await openTab(page, A);
    await expect(marker(page)).toBeVisible();
    await openScreen(page);
    await page.evaluate(() => {
      window.rustModel.update.failDownload =
        "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";
    });
    await installButton(page).click();
    await expect(installLine(page)).toHaveText(DOWNLOAD_FAILED);
    // No control disabled: a disabled control's text is exempt.
    await expect(installButton(page)).toBeEnabled();
    await checkNowButton(page).hover();

    const texts = await textContrasts(section(page));
    expect(texts.map((t) => t.text)).toEqual([
      VERSION,
      available("0.2.0"),
      "Check for updates",
      CHECK_LABEL,
      CHECK_HELP,
      "Off",
      "On",
      "AnotherMD 0.2.0",
      HINT,
      DOWNLOAD_FAILED,
      "Install and restart",
      "What's new in 0.2.0",
      FOUND.notes,
    ]);
    const lowest = Math.min(...texts.map((t) => t.ratio));
    console.log(`[${testInfo.project.name}] ${theme} updates section contrast: lowest ${lowest}`);
    for (const t of texts) expect(t.ratio, JSON.stringify(t.text)).toBeGreaterThanOrEqual(4.5);
    await closeSettings(page);

    // The marker against the tab strip behind it: WCAG's 3:1 for what isn't text.
    const ratio = await marker(page).evaluate((el) => {
      const rgb = (css: string) =>
        (/rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? []).slice(0, 3).map(Number);
      const luminance = (c: number[]) => {
        const [r, g, b] = c.map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const strip = el.closest(".tab-strip");
      if (!strip) throw new Error("no tab strip");
      const [hi, lo] = [
        luminance(rgb(getComputedStyle(el).backgroundColor)),
        luminance(rgb(getComputedStyle(strip).backgroundColor)),
      ].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    });
    console.log(`[${testInfo.project.name}] ${theme} update marker contrast: ${ratio}`);
    expect(ratio).toBeGreaterThanOrEqual(3);
    // And the marker is inside the Settings button, over it.
    const button = await settingsButton(page).boundingBox();
    const dot = await marker(page).boundingBox();
    expect(dot && button).toBeTruthy();
    if (dot && button) {
      expect(dot.x).toBeGreaterThanOrEqual(button.x);
      expect(dot.y).toBeGreaterThanOrEqual(button.y);
      expect(dot.x + dot.width).toBeLessThanOrEqual(button.x + button.width);
      expect(dot.y + dot.height).toBeLessThanOrEqual(button.y + button.height);
    }
    await expect(lines(page).first()).toHaveText("Original A");
  });
