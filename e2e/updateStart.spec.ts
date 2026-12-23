import { expect, type Page, test } from "@playwright/test";
import { controlCalls, gate, letThrough, waiting } from "./appKeep.ts";
import {
  A,
  activeTab,
  B,
  C,
  expectOffered,
  expectTabs,
  lines,
  openTab,
  prompt,
  restart,
  settle,
  status,
  typeAtEnd,
} from "./appTabs.ts";
import { rust } from "./rust.ts";
import { closeSettings, KEYS, screen, settings } from "./settingsScreen.ts";
import {
  announced,
  available,
  CHECK_FAILED,
  CHECK_LABEL,
  checkSwitch,
  checkLine,
  checkNowButton,
  checks,
  checksOff,
  FOUND,
  LAST_CHECK_KEY,
  lastCheckKept,
  marker,
  NOT_AVAILABLE,
  nextFinds,
  openScreen,
  pageNow,
  section,
  settingsButton,
  startWithUpdates,
  UP_TO_DATE,
  updateCalls,
  VERSION,
  waitForChecks,
  WEEK,
} from "./updateApp.ts";

// The setting and the quiet check (src/update.ts): with "Check when
// AnotherMD starts" on, as it is once the user has said yes to checking
// automatically (here kept before the start, `startWithUpdates`; the
// question itself is e2e/updateQuestion.spec.ts's), the App checks as it
// starts, after the tabs are back and any recovery offers and passed file
// are dealt with, at most once a week: not if a check answered less than
// a week before, by the time kept in the settings store. Never while it
// stays open. A check that fails isn't kept, so the next start checks
// again; a kept time in the future, or one that can't be read, counts as
// due; Check for updates checks whenever it's pressed, and starts the
// week again. Nothing found, or a failure, shows nothing; a version found
// shows the marker on the Settings button and says so in the status line.
// In a build that doesn't update itself, nothing ever checks. On the
// model of the Rust commands (e2e/rust.ts), with Playwright's clock for
// the days, which keeps its time across a restart.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The last session: A and B, B active. */
const LAST = { version: 1, tabs: [{ path: A }, { path: B }], active: 1 };

/** A day and an hour, in ms. */
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** When the page's clock starts, in the tests that set it. */
const T0 = Date.UTC(2027, 2, 1, 9);

/** Move the page's clock on to `time` (Date.now()), which is later. */
async function clockTo(page: Page, time: number) {
  const now = await pageNow(page);
  expect(time).toBeGreaterThan(now);
  await page.clock.fastForward(time - now);
}

/**
 * The time the last check answered, as kept, once something is kept: a
 * number, between `from` and the page's clock now.
 */
async function keptSince(page: Page, from: number): Promise<number> {
  await expect.poll(() => lastCheckKept(page)).toMatch(/^\d+$/);
  const kept = Number(await lastCheckKept(page));
  expect(kept).toBeGreaterThanOrEqual(from);
  expect(kept).toBeLessThanOrEqual(await pageNow(page));
  return kept;
}

/**
 * In the page, before the App's first start only: `text` kept as the time
 * the last check answered.
 */
async function keptBefore(page: Page, text: string) {
  await page.addInitScript(
    ({ key, text }) => {
      if (sessionStorage.getItem("e2e.last-check-kept") !== null) return;
      sessionStorage.setItem("e2e.last-check-kept", "1");
      localStorage.setItem(key, text);
    },
    { key: LAST_CHECK_KEY, text },
  );
}

/** Nothing about updates shows: no marker, nothing said, nothing open. */
async function nothingShown(page: Page) {
  await expect(marker(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  await expect(status(page)).not.toContainText("available");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test("once the user has said yes, the setting is on and checks at the start; turned off it is kept across a restart, and nothing checks at the start", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(page, { supported: true, next: null }, { restarts: true });
  expect((await settings(page)).checkUpdates).toBe(true);
  expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.checkUpdates)).toBe("true");
  await waitForChecks(page, 1);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);

  await openScreen(page);
  await expect(checkSwitch(page)).toBeChecked();
  await checkSwitch(page).uncheck();
  expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.checkUpdates)).toBe(
    "false",
  );
  await closeSettings(page);

  // The app started again: off, and nothing asked at all.
  await restart(page);
  expect((await settings(page)).checkUpdates).toBe(false);
  await settle(page);
  expect(await updateCalls(page)).toEqual([]);
  expect(await checks(page)).toBe(0);
  await openScreen(page);
  await expect(checkSwitch(page)).not.toBeChecked();

  // On again: kept, and the next start a week on checks.
  await checkSwitch(page).check();
  expect(await page.evaluate((key) => localStorage.getItem(key), KEYS.checkUpdates)).toBe("true");
  await closeSettings(page);
  await page.clock.fastForward(WEEK);
  await restart(page);
  await waitForChecks(page, 1);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
});

test("with the setting off, opening Settings asks only for the version, once, and nothing checks", async ({
  page,
}) => {
  errors = await startWithUpdates(page, { supported: true, next: FOUND }, { init: checksOff });
  await settle(page);
  expect(await updateCalls(page)).toEqual([]);
  await openScreen(page);
  await expect(section(page).locator(".update-version")).toHaveText(VERSION);
  await expect(section(page).getByRole("switch", { name: CHECK_LABEL })).not.toBeChecked();
  await closeSettings(page);
  await openScreen(page);
  await expect(section(page).locator(".update-version")).toHaveText(VERSION);
  await settle(page);
  expect(await updateCalls(page)).toEqual(["update_info"]);
  expect(await checks(page)).toBe(0);
  await expect(checkLine(page)).toHaveText("");
});

test("the start's check comes once, only after the recovery offers are answered, the tabs restored and the passed file opened", async ({
  page,
}) => {
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    {
      offers: [{ id: 7, path: A, savedAt: Date.UTC(2026, 10, 9), contents: "A before\n" }],
      session: LAST,
      passed: C,
      init: controlCalls,
    },
  );
  // The recovery offer is asked about first: no check while it waits.
  await expectOffered(page, A);
  await gate(page, "restore_session", "open_passed");
  await settle(page);
  expect(await updateCalls(page)).toEqual([]);
  await prompt(page).getByRole("button", { name: "Not now", exact: true }).click();
  // The tabs from last time: still on their way.
  expect(await waiting(page, 1)).toEqual([{ cmd: "restore_session", document: null }]);
  await settle(page);
  expect(await updateCalls(page)).toEqual([]);
  await letThrough(page, 0, true);
  // The passed file: still on its way.
  expect(await waiting(page, 1)).toEqual([{ cmd: "open_passed", document: null }]);
  await expectTabs(page, ["A.md", "[B.md]"]);
  await settle(page);
  expect(await updateCalls(page)).toEqual([]);
  await letThrough(page, 0, true);
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
  // Then, and only then, one check.
  await waitForChecks(page, 1);
  await settle(page);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  expect(await checks(page)).toBe(1);
  await nothingShown(page);
});

test("a check that never answers leaves the app usable: typing, saving, tabs and Settings; when it does answer, it takes nothing from the editor", async ({
  page,
}) => {
  errors = await startWithUpdates(page, { supported: true, next: "never" }, { session: LAST });
  await expectTabs(page, ["A.md", "[B.md]"]);
  await waitForChecks(page, 1);
  // The tabs, typing and Save work while the check is out.
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  expect((await rust(page)).files[B]).toBe("Original B typed\n");
  await openTab(page, C);
  await typeAtEnd(page, " and more");
  await expect(lines(page).first()).toHaveText("Original C and more");
  await openScreen(page);
  await expect(checkLine(page)).toHaveText("");
  await closeSettings(page);
  await nothingShown(page);

  // It answers with a version, while the editor has the focus: the focus
  // stays, and typing goes on into the editor.
  await lines(page).first().click();
  await page.keyboard.press("End");
  await nextFinds(page, FOUND);
  await page.evaluate(() => window.rustModel.finishCheck());
  await expect(marker(page)).toBeVisible();
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("!");
  await expect(lines(page).first()).toHaveText("Original C and more!");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

for (const [what, next] of [
  ["nothing found", null],
  ["a failed check", { error: CHECK_FAILED }],
] as const)
  test(`${what} at the start shows nothing, there or in Settings`, async ({ page }) => {
    errors = await startWithUpdates(page, { supported: true, next }, { session: LAST });
    await waitForChecks(page, 1);
    await settle(page);
    await nothingShown(page);
    await openScreen(page);
    await expect(checkLine(page)).toHaveText("");
    await expect(section(page).getByRole("button", { name: "Install and restart" })).toHaveCount(0);
  });

test("a version found at the start: the marker and the status line; nothing checks again while the app stays open, and the next start a week on says it again", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(
    page,
    { supported: true, next: FOUND },
    { session: LAST, restarts: true },
  );
  await expect(marker(page)).toBeVisible();
  await expect(settingsButton(page)).toHaveAccessibleName("Settings, update available");
  await expect(settingsButton(page)).toHaveAttribute("title", /update available/);
  await expect(status(page)).toHaveText(announced("0.2.0"));
  // Nothing downloaded, or asked to install.
  let model = await rust(page);
  expect(model.update.results).toEqual([]);
  expect(model.notices.filter((n) => (n as { kind: string }).kind === "update")).toEqual([]);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  await keptSince(page, T0);

  // Settings has it: open Settings to install it.
  await openScreen(page);
  await expect(checkLine(page)).toHaveText(available("0.2.0"));
  await expect(section(page).getByRole("button", { name: "Install and restart" })).toBeVisible();
  await closeSettings(page);

  // Something else said, then more than a week on, still open: no check,
  // and nothing said again. The marker stays.
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Control+s");
  await expect(status(page)).toContainText("Saved");
  await page.clock.fastForward(WEEK + DAY);
  await settle(page);
  expect(await checks(page)).toBe(1);
  await expect(status(page)).not.toContainText("available");
  await expect(marker(page)).toBeVisible();

  // The next start, more than a week after the check: it checks, and says
  // it once.
  await restart(page);
  await waitForChecks(page, 1);
  await expect(marker(page)).toBeVisible();
  await expect(status(page)).toContainText(announced("0.2.0"));
  expect((await status(page).textContent())?.split(announced("0.2.0")).length).toBe(2);
  model = await rust(page);
  expect(model.update.results).toEqual([]);
});

test("a start within a week of the last check that answered doesn't check; the first start after the week does, and the week starts again from it", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { session: LAST, restarts: true },
  );
  await waitForChecks(page, 1);
  const first = await keptSince(page, T0);

  // A day on, then a minute short of the week: no check, and nothing asked
  // of Rust about updates.
  for (const at of [first + DAY, first + WEEK - 60_000]) {
    await clockTo(page, at);
    await restart(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    await settle(page);
    expect(await updateCalls(page)).toEqual([]);
    expect(await checks(page)).toBe(0);
    expect(Number(await lastCheckKept(page))).toBe(first);
  }

  // The week up: the start checks, once, and keeps when it answered.
  await clockTo(page, first + WEEK);
  await restart(page);
  await waitForChecks(page, 1);
  await settle(page);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  const second = await keptSince(page, first + WEEK);
  await nothingShown(page);

  // The week runs from that check now.
  await clockTo(page, second + WEEK - HOUR);
  await restart(page);
  await settle(page);
  expect(await checks(page)).toBe(0);
  await clockTo(page, second + WEEK);
  await restart(page);
  await waitForChecks(page, 1);
});

test("no check while the app stays open, a day on or a week on, or with the setting turned off and on again", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(page, { supported: true, next: null }, { session: LAST });
  await waitForChecks(page, 1);
  await page.clock.fastForward("25:00:00");
  await settle(page);
  expect(await checks(page)).toBe(1);
  await page.clock.fastForward(WEEK);
  await settle(page);
  expect(await checks(page)).toBe(1);

  // Off, then on again: the setting is for the next start.
  await openScreen(page);
  await checkSwitch(page).uncheck();
  await checkSwitch(page).check();
  await closeSettings(page);
  await page.clock.fastForward(WEEK + DAY);
  await settle(page);
  expect(await checks(page)).toBe(1);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  await nothingShown(page);
});

test("a check that fails isn't kept: the next start checks again, only once each start, until one answers, which is kept", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    {
      session: LAST,
      restarts: true,
      init: () => {
        // The first two starts' checks fail, offline say; the third's answers.
        const start = Number(sessionStorage.getItem("e2e.starts") ?? "0") + 1;
        sessionStorage.setItem("e2e.starts", String(start));
        if (start <= 2)
          window.rustModel.update.next = {
            error:
              "AnotherMD couldn't check for updates: the update server couldn't be reached (dns error: no such host). Nothing was changed.",
          };
      },
    },
  );
  await waitForChecks(page, 1);
  await settle(page);
  expect(await lastCheckKept(page)).toBeNull();
  await nothingShown(page);
  // One check this start, however long it stays open.
  await page.clock.fastForward(WEEK + DAY);
  await settle(page);
  expect(await checks(page)).toBe(1);

  // The next start, at once: it checks again, and fails again.
  await restart(page);
  await waitForChecks(page, 1);
  await settle(page);
  expect(await checks(page)).toBe(1);
  expect(await lastCheckKept(page)).toBeNull();
  await nothingShown(page);

  // The third: it answers, and that is kept.
  const before = await pageNow(page);
  await restart(page);
  await waitForChecks(page, 1);
  await keptSince(page, before);

  // So the next start, within the week, doesn't check.
  await page.clock.fastForward(DAY);
  await restart(page);
  await settle(page);
  expect(await checks(page)).toBe(0);
  expect(await updateCalls(page)).toEqual([]);
});

for (const [what, kept] of [
  ["in the future, as after the clock was set back", String(T0 + 30 * DAY)],
  ["that isn't a time", "next Tuesday"],
  ["that isn't a whole number of ms", "1.8e12"],
  ["that is negative", "-1"],
] as const)
  test(`a kept time ${what} counts as due: the start checks, and keeps the time it answered`, async ({
    page,
  }) => {
    await page.clock.install({ time: T0 });
    await keptBefore(page, kept);
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { session: LAST, restarts: true },
    );
    await waitForChecks(page, 1);
    await expect.poll(() => lastCheckKept(page)).not.toBe(kept);
    await keptSince(page, T0);
    await nothingShown(page);

    // From then on, the week as usual.
    await page.clock.fastForward(DAY);
    await restart(page);
    await settle(page);
    expect(await checks(page)).toBe(0);
  });

test("a kept time that can't be read counts as due: every start checks, once", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    {
      session: LAST,
      restarts: true,
      init: () => {
        // Storage that refuses this one key, as a webview's may refuse any.
        // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the storage, below.
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (this: Storage, key: string) {
          if (key === "anothermd.last-update-check")
            throw new DOMException("The operation is insecure.", "SecurityError");
          return getItem.call(this, key);
        };
      },
    },
  );
  await waitForChecks(page, 1);
  await settle(page);
  await page.clock.fastForward(DAY);
  await settle(page);
  expect(await checks(page)).toBe(1);
  await restart(page);
  await waitForChecks(page, 1);
  await settle(page);
  expect(await checks(page)).toBe(1);
  await nothingShown(page);
});

test("Check for updates checks whenever it's pressed, within the week too; one that answers starts the week again, and one that fails doesn't", async ({
  page,
}) => {
  await page.clock.install({ time: T0 });
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { session: LAST, restarts: true },
  );
  await waitForChecks(page, 1);
  const first = await keptSince(page, T0);

  // Three days on, pressed twice: two checks, each kept.
  await clockTo(page, first + 3 * DAY);
  await openScreen(page);
  await checkNowButton(page).click();
  await waitForChecks(page, 2);
  await expect(checkLine(page)).toHaveText(UP_TO_DATE);
  await checkNowButton(page).click();
  await waitForChecks(page, 3);
  await expect(checkLine(page)).toHaveText(UP_TO_DATE);
  const pressed = await keptSince(page, first + 3 * DAY);

  // A day later, one that fails: said on its line, and nothing kept.
  await page.clock.fastForward(DAY);
  await nextFinds(page, { error: CHECK_FAILED });
  await checkNowButton(page).click();
  await waitForChecks(page, 4);
  await expect(checkLine(page)).toHaveText(CHECK_FAILED);
  expect(Number(await lastCheckKept(page))).toBe(pressed);
  await closeSettings(page);

  // A week after the start's check, but not after the press that
  // answered: the start doesn't check.
  await clockTo(page, first + WEEK + HOUR);
  await restart(page);
  await settle(page);
  expect(await checks(page)).toBe(0);
  expect(await updateCalls(page)).toEqual([]);

  // A week after the press: it does.
  await clockTo(page, pressed + WEEK);
  await restart(page);
  await waitForChecks(page, 1);
  await keptSince(page, pressed + WEEK);
});

test("in a build that doesn't update itself: the version and one sentence, nothing that can be pressed, and no check at the start or later", async ({
  page,
}) => {
  await page.clock.install();
  // The model's default: updates off, as in a debug build, macOS and Linux.
  errors = await startWithUpdates(page, {}, { session: LAST });
  await expectTabs(page, ["A.md", "[B.md]"]);
  await settle(page);
  await openScreen(page);
  await expect(section(page).locator(".update-version")).toHaveText(VERSION);
  await expect(section(page).locator("p")).toHaveText([NOT_AVAILABLE]);
  // Check for updates and the setting are there, disabled.
  await expect(checkNowButton(page)).toBeDisabled();
  await expect(checkSwitch(page)).toBeDisabled();
  await checkNowButton(page).click({ force: true });
  await expect(section(page).locator("button:enabled, input, [tabindex]")).toHaveCount(0);
  await closeSettings(page);
  for (let day = 0; day < 3; day += 1) await page.clock.fastForward("25:00:00");
  await settle(page);
  expect(await updateCalls(page)).not.toContain("check_update");
  expect(await updateCalls(page)).not.toContain("install_update");
  expect(new Set(await updateCalls(page))).toEqual(new Set(["update_info"]));
  await nothingShown(page);
  await expect(screen(page)).toBeHidden();
});
