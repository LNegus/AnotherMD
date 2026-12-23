import { expect, type Page, test } from "@playwright/test";
import { controlCalls, failKeepsOf, gate, letThrough, waiting } from "./appKeep.ts";
import {
  A,
  B,
  C,
  answer,
  expectOffered,
  expectTabs,
  newTab,
  prompt,
  restart,
  savePick,
  settle,
  status,
  typeAtEnd,
  waitForQuestions,
} from "./appTabs.ts";
import { exportWith } from "./exportApp.ts";
import { check, noticeButton, outside, watching } from "./outsideTabs.ts";
import { rust, type SaveChoice } from "./rust.ts";
import { closeSettings, screen, settings, showCategory } from "./settingsScreen.ts";
import {
  ANSWER_KEY,
  answerKept,
  CHECK_AUTOMATICALLY,
  CHECK_FAILED,
  CHECK_HELP,
  checkAutomatically,
  checkLine,
  checkNowButton,
  checks,
  checkSwitch,
  dontCheck,
  DONT_CHECK,
  FOUND,
  lastCheckKept,
  OLD_KEY,
  openScreen,
  question,
  QUESTION,
  QUESTION_TEXT,
  section,
  startWithUpdates,
  UP_TO_DATE,
  available,
  updateCalls,
  waitForChecks,
  WEEK,
} from "./updateApp.ts";

// Whether to check for updates automatically (src/update.ts,
// `askAboutChecks()`): in a build that updates itself, nothing checks by
// itself until the user has said yes, and the app asks once, where the
// start's check comes, after the tabs are back and any recovery offers
// and passed file are dealt with, never with another question, and never
// over the settings screen. Check automatically or Don't check is kept,
// and so is the setting's switch, and the question never comes back;
// Escape, or the window closing, answers nothing, and it asks again at the
// next start. A value kept by versions from before the question isn't an
// answer. On the model of the Rust commands (e2e/rust.ts), with
// Playwright's clock for the days. How often the start checks once the
// user has said yes, at most once a week, is e2e/updateStart.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The last session: A and B, B active. */
const LAST = { version: 1, tabs: [{ path: A }, { path: B }], active: 1 };

/** A recovery copy of `path`, offered as the app starts. */
const offerFor = (path: string) => ({
  id: 7,
  path,
  savedAt: Date.UTC(2026, 10, 9),
  contents: "Before\n",
});

/** Every dialog open now: the question, a prompt's or the settings screen. */
const dialogs = (page: Page) => page.locator("dialog[open]");

/** Wait for the question, the only dialog open, and check what it says. */
async function asked(page: Page) {
  await expect(question(page)).toBeVisible();
  await expect(dialogs(page)).toHaveCount(1);
  await expect(question(page)).toHaveAccessibleDescription(QUESTION_TEXT);
  await expect(question(page).getByRole("heading")).toHaveText(QUESTION);
  await expect(question(page).getByRole("button")).toHaveText([CHECK_AUTOMATICALLY, DONT_CHECK]);
}

/** The question is put away, with nothing else open. */
async function gone(page: Page) {
  await expect(question(page)).toHaveCount(0);
  await expect(dialogs(page)).toHaveCount(0);
}

test("the first start asks, after the recovery offers, the tabs and the passed file; nothing checks before an answer, and Check automatically checks at once, and not again while the app stays open", async ({
  page,
}) => {
  await page.clock.install();
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    {
      unanswered: true,
      offers: [offerFor(A)],
      session: LAST,
      passed: C,
      init: controlCalls,
    },
  );
  // The recovery offer first: not asked with it, nor while the tabs and the
  // passed file are on their way.
  await expectOffered(page, A);
  await expect(dialogs(page)).toHaveCount(1);
  await gate(page, "restore_session", "open_passed");
  await prompt(page).getByRole("button", { name: "Not now", exact: true }).click();
  expect(await waiting(page, 1)).toEqual([{ cmd: "restore_session", document: null }]);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  await letThrough(page, 0, true);
  expect(await waiting(page, 1)).toEqual([{ cmd: "open_passed", document: null }]);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await updateCalls(page)).toEqual([]);
  await letThrough(page, 0, true);
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);

  // Then the question, and nothing checks while it waits, even for days.
  await asked(page);
  expect(await settings(page)).toMatchObject({ checkUpdates: false });
  await page.clock.fastForward("25:00:00");
  await page.clock.fastForward("25:00:00");
  await settle(page);
  await expect(question(page)).toBeVisible();
  expect(await checks(page)).toBe(0);
  expect(await updateCalls(page)).toEqual(["update_info"]);
  expect(await answerKept(page)).toBeNull();

  // Check automatically: kept, and the start's check at once, but none
  // after it while the app stays open, a day on or a week on.
  await checkAutomatically(page).click();
  await gone(page);
  await waitForChecks(page, 1);
  expect(await answerKept(page)).toBe("true");
  expect(await settings(page)).toMatchObject({ checkUpdates: true });
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  await page.clock.fastForward("25:00:00");
  await settle(page);
  expect(await checks(page)).toBe(1);
  await page.clock.fastForward(WEEK);
  await settle(page);
  expect(await checks(page)).toBe(1);
});

test("the question says exactly: Check for updates automatically? AnotherMD can check GitHub for a new version once a week, when it starts. Nothing installs without your OK. With Check automatically and Don't check", async ({
  page,
}) => {
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { unanswered: true, session: LAST },
  );
  await asked(page);
  await expect(question(page).locator(".prompt-title")).toHaveText(QUESTION);
  await expect(question(page).locator(".prompt-message")).toHaveText(QUESTION_TEXT);
  expect(QUESTION_TEXT).toBe(
    "AnotherMD can check GitHub for a new version once a week, when it starts. Nothing installs without your OK.",
  );
  // Nothing else in it: the title, the text and the two answers.
  expect((await question(page).innerText()).split("\n").filter((line) => line.trim())).toEqual([
    QUESTION,
    QUESTION_TEXT,
    CHECK_AUTOMATICALLY,
    DONT_CHECK,
  ]);
});

test("Check automatically: the next start asks nothing, and checks once a week has passed, saying what it finds", async ({
  page,
}) => {
  await page.clock.install();
  errors = await startWithUpdates(
    page,
    { supported: true, next: FOUND },
    { unanswered: true, restarts: true },
  );
  await asked(page);
  await checkAutomatically(page).click();
  await waitForChecks(page, 1);
  await expect(status(page)).toContainText("Version 0.2.0 is available");

  // The next start, within the week: nothing asked, nothing checked.
  await restart(page);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await updateCalls(page)).toEqual([]);
  expect(await checks(page)).toBe(0);

  // A week on: it checks, and says what it found.
  await page.clock.fastForward(WEEK);
  await restart(page);
  await waitForChecks(page, 1);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
  await expect(status(page)).toContainText("Version 0.2.0 is available");
  expect(await answerKept(page)).toBe("true");
});

test("Don't check: kept, nothing checks at the start or later, the switch is off, Check for updates still checks, and the next start asks and checks nothing", async ({
  page,
}) => {
  await page.clock.install();
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { unanswered: true, restarts: true, session: LAST },
  );
  await asked(page);
  await dontCheck(page).click();
  await gone(page);
  expect(await answerKept(page)).toBe("false");
  expect(await settings(page)).toMatchObject({ checkUpdates: false });
  for (let day = 0; day < 3; day += 1) await page.clock.fastForward("25:00:00");
  await settle(page);
  expect(await checks(page)).toBe(0);

  // Settings: the switch off, the line under it, and Check for updates
  // checks all the same, as the user's own choice.
  await openScreen(page);
  await expect(checkSwitch(page)).not.toBeChecked();
  await expect(checkSwitch(page)).toHaveAccessibleDescription(CHECK_HELP);
  await checkNowButton(page).click();
  await waitForChecks(page, 1);
  await expect(checkLine(page)).toHaveText(UP_TO_DATE);
  await closeSettings(page);
  expect(await answerKept(page)).toBe("false");

  // The next start: not asked, and nothing asked of Rust about updates.
  await restart(page);
  await expectTabs(page, ["A.md", "[B.md]"]);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await updateCalls(page)).toEqual([]);
  expect(await checks(page)).toBe(0);
});

test("Escape answers nothing: nothing checks, then or a day on, Check for updates still checks, and the next start asks again", async ({
  page,
}) => {
  await page.clock.install();
  errors = await startWithUpdates(
    page,
    { supported: true, next: FOUND },
    { unanswered: true, restarts: true },
  );
  await asked(page);
  await page.keyboard.press("Escape");
  await gone(page);
  expect(await answerKept(page)).toBeNull();
  expect(await settings(page)).toMatchObject({ checkUpdates: false });
  await page.clock.fastForward("25:00:00");
  await settle(page);
  expect(await checks(page)).toBe(0);
  expect(await updateCalls(page)).toEqual(["update_info"]);

  // Check for updates, with nothing answered.
  await openScreen(page);
  await expect(checkSwitch(page)).not.toBeChecked();
  await checkNowButton(page).click();
  await waitForChecks(page, 1);
  await expect(checkLine(page)).toHaveText(available("0.2.0"));
  await closeSettings(page);
  expect(await answerKept(page)).toBeNull();

  // Asked again at the next start.
  await restart(page);
  await asked(page);
  expect(await checks(page)).toBe(0);
});

test("the switch is an answer: turned on, the next start asks nothing and checks; turned off again, the next start asks nothing and checks nothing", async ({
  page,
}) => {
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { unanswered: true, restarts: true },
  );
  await asked(page);
  await page.keyboard.press("Escape");
  await gone(page);
  await openScreen(page);
  await expect(checkSwitch(page)).not.toBeChecked();
  await checkSwitch(page).check();
  expect(await answerKept(page)).toBe("true");
  await closeSettings(page);

  await restart(page);
  await waitForChecks(page, 1);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);

  await openScreen(page);
  await expect(checkSwitch(page)).toBeChecked();
  await checkSwitch(page).uncheck();
  expect(await answerKept(page)).toBe("false");
  await closeSettings(page);
  await restart(page);
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await checks(page)).toBe(0);
  expect(await updateCalls(page)).toEqual([]);
});

for (const old of ["true", "false"])
  test(`a setting of "${old}" kept by a version from before the question is no answer: asked all the same, the switch off until the user says yes, and the old value left alone`, async ({
    page,
  }) => {
    await page.addInitScript(
      ({ key, old }) => {
        if (sessionStorage.getItem("e2e.old-kept") !== null) return;
        sessionStorage.setItem("e2e.old-kept", "1");
        localStorage.setItem(key, old);
      },
      { key: OLD_KEY, old },
    );
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { unanswered: true },
    );
    await asked(page);
    expect(await settings(page)).toMatchObject({ checkUpdates: false });
    await page.keyboard.press("Escape");
    await gone(page);
    await openScreen(page);
    await expect(checkSwitch(page)).not.toBeChecked();
    await closeSettings(page);
    await settle(page);
    expect(await checks(page)).toBe(0);
    expect(await answerKept(page)).toBeNull();
    expect(await page.evaluate((key) => localStorage.getItem(key), OLD_KEY)).toBe(old);
  });

test("in a build that doesn't update itself, nothing is asked and nothing checks, and the switch is off and disabled", async ({
  page,
}) => {
  await page.clock.install();
  errors = await startWithUpdates(page, {}, { unanswered: true, session: LAST });
  await expectTabs(page, ["A.md", "[B.md]"]);
  await page.clock.fastForward("25:00:00");
  await settle(page);
  await expect(dialogs(page)).toHaveCount(0);
  expect(await updateCalls(page)).toEqual(["update_info"]);
  await openScreen(page);
  await expect(checkSwitch(page)).not.toBeChecked();
  await expect(checkSwitch(page)).toBeDisabled();
  await closeSettings(page);
  expect(await answerKept(page)).toBeNull();
});

test("the keyboard alone, and a screen reader: a dialog named by its question and described by its text, with no button chosen in advance; Enter answers nothing, Tab reaches both answers, and Space answers", async ({
  page,
}) => {
  errors = await startWithUpdates(
    page,
    { supported: true, next: null },
    { unanswered: true, session: LAST },
  );
  await asked(page);
  // The focus on the dialog itself, so nothing is chosen yet.
  await expect(question(page)).toBeFocused();
  await expect(checkAutomatically(page)).not.toBeFocused();
  await expect(dontCheck(page)).not.toBeFocused();
  await page.keyboard.press("Enter");
  await settle(page);
  await expect(question(page)).toBeVisible();
  expect(await answerKept(page)).toBeNull();

  await page.keyboard.press("Tab");
  await expect(checkAutomatically(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dontCheck(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(checkAutomatically(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await gone(page);
  expect(await answerKept(page)).toBe("false");
  await settle(page);
  expect(await checks(page)).toBe(0);

  // Settings from the keys: the switch says the answer, and what a check
  // sends.
  await page.keyboard.press("Control+,");
  await expect(screen(page)).toBeVisible();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("ArrowDown");
  await expect(section(page)).toBeVisible();
  await expect(checkSwitch(page)).not.toBeChecked();
  await expect(checkSwitch(page)).toHaveAccessibleDescription(CHECK_HELP);
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeHidden();
});

test.describe("orders", () => {
  test("one question at a time: a file a second launch hands over while this question is asked waits with its recovery offer until it is answered", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { unanswered: true, offers: [offerFor(C)] },
    );
    // The start's offer for C, then this question.
    await expectOffered(page, C);
    await expect(dialogs(page)).toHaveCount(1);
    expect(await updateCalls(page)).toEqual([]);
    await prompt(page).getByRole("button", { name: "Not now", exact: true }).click();
    await asked(page);

    // C handed over: it opens, and its offer waits for this question.
    expect(await page.evaluate((path) => window.rustModel.launch(path), C)).toBe("told");
    await expectTabs(page, ["[C.md]"]);
    await settle(page);
    await expect(dialogs(page)).toHaveCount(1);
    await expect(question(page)).toBeVisible();
    await checkAutomatically(page).click();
    await expectOffered(page, C);
    await expect(dialogs(page)).toHaveCount(1);
    await expect(question(page)).toHaveCount(0);
    await prompt(page).getByRole("button", { name: "Not now", exact: true }).click();
    await waitForChecks(page, 1);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await answerKept(page)).toBe("true");
  });

  test("the settings screen open as the start ends: the question waits until it closes, and doesn't come if the switch was changed there", async ({
    page,
  }) => {
    // At every start, the tabs wait at the gate until let through.
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      {
        unanswered: true,
        session: LAST,
        restarts: true,
        init: [
          controlCalls,
          () => {
            window.calls.gate = ["restore_session"];
          },
        ],
      },
    );
    // Opened while the tabs are still on their way.
    expect(await waiting(page, 1)).toEqual([{ cmd: "restore_session", document: null }]);
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();
    await letThrough(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    await settle(page);
    await expect(question(page)).toHaveCount(0);
    expect(await updateCalls(page)).toEqual(["update_info"]);
    expect(await checks(page)).toBe(0);
    await closeSettings(page);
    await asked(page);
    await page.keyboard.press("Escape");
    await gone(page);

    // Again, with the switch turned on there: no question, and the start's
    // check once the screen closes.
    await restart(page);
    expect(await waiting(page, 1)).toEqual([{ cmd: "restore_session", document: null }]);
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();
    await letThrough(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    await showCategory(page, "Updates");
    await checkSwitch(page).check();
    await settle(page);
    expect(await checks(page)).toBe(0);
    await closeSettings(page);
    await waitForChecks(page, 1);
    await settle(page);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await answerKept(page)).toBe("true");
  });

  for (const fails of [false, true])
    test(`the settings screen open as the start ends, Check for updates pressed there ${fails ? "and failing" : "and answering"}, then the switch turned on: ${fails ? "the start checks once the screen closes" : "the start doesn't check again within the week"}`, async ({
      page,
    }) => {
      errors = await startWithUpdates(
        page,
        { supported: true, next: fails ? { error: CHECK_FAILED } : null },
        {
          unanswered: true,
          session: LAST,
          init: [
            controlCalls,
            () => {
              window.calls.gate = ["restore_session"];
            },
          ],
        },
      );
      expect(await waiting(page, 1)).toEqual([{ cmd: "restore_session", document: null }]);
      await page.keyboard.press("Control+,");
      await expect(screen(page)).toBeVisible();
      await letThrough(page);
      await expectTabs(page, ["A.md", "[B.md]"]);
      await showCategory(page, "Updates");
      await checkNowButton(page).click();
      await waitForChecks(page, 1);
      await expect(checkLine(page)).toHaveText(fails ? CHECK_FAILED : UP_TO_DATE);
      expect(await lastCheckKept(page)).toEqual(fails ? null : expect.stringMatching(/^\d+$/));
      await checkSwitch(page).check();
      await closeSettings(page);
      await settle(page);
      await expect(dialogs(page)).toHaveCount(0);
      if (fails) {
        await waitForChecks(page, 2);
        await settle(page);
      }
      expect(await checks(page)).toBe(fails ? 2 : 1);
      expect(await answerKept(page)).toBe("true");
    });

  test("Rust slow to say whether this build updates itself, with the screen opened meanwhile and the switch turned on once it shows: no question, and the start's check", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      {
        unanswered: true,
        session: LAST,
        init: [
          controlCalls,
          () => {
            window.calls.gate = ["update_info"];
          },
        ],
      },
    );
    await expectTabs(page, ["A.md", "[B.md]"]);
    expect(await waiting(page, 1)).toEqual([{ cmd: "update_info", document: null }]);
    // The screen waits for the same answer: the version isn't known yet.
    await openScreen(page);
    await expect(checkSwitch(page)).toHaveCount(0);
    await settle(page);
    expect(await waiting(page, 1)).toHaveLength(1);
    await letThrough(page, 0, true);
    await checkSwitch(page).check();
    await settle(page);
    await expect(question(page)).toHaveCount(0);
    await closeSettings(page);
    await waitForChecks(page, 1);
    await settle(page);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await updateCalls(page)).toEqual(["update_info", "check_update"]);
    expect(await answerKept(page)).toBe("true");
  });

  test("Rust refusing to say whether this build updates itself: no question, nothing checks, and the next start asks", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      {
        unanswered: true,
        restarts: true,
        init: [
          controlCalls,
          () => {
            if (sessionStorage.getItem("e2e.refused") !== null) return;
            sessionStorage.setItem("e2e.refused", "1");
            window.calls.failCalls.update_info = "refused";
          },
        ],
      },
    );
    await settle(page);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await checks(page)).toBe(0);
    expect(await answerKept(page)).toBeNull();
    await restart(page);
    await asked(page);
  });

  test("two Escapes in a row, at a recovery offer and then at this question: neither answers it, nothing is left waiting, and the shortcuts work", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { unanswered: true, offers: [offerFor(A)] },
    );
    await expectOffered(page, A);
    await page.keyboard.press("Escape");
    await asked(page);
    await page.keyboard.press("Escape");
    await gone(page);
    expect(await answerKept(page)).toBeNull();
    await settle(page);
    expect(await checks(page)).toBe(0);
    // No question is left asked behind the scenes: the shortcuts run.
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();
    await closeSettings(page);
  });

  test("the dialog closed by the browser, as a browser may without asking: no answer, nothing left waiting, the shortcuts work, and the next start asks again", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { unanswered: true, restarts: true },
    );
    await asked(page);
    await question(page).evaluate((dialog) => (dialog as HTMLDialogElement).close());
    await gone(page);
    // The dialog's close event comes a task later, and Chromium may take a
    // key first: pressed until the screen opens, which needs no question
    // left asked.
    await expect(async () => {
      await page.keyboard.press("Control+,");
      await expect(screen(page)).toBeVisible({ timeout: 500 });
    }).toPass();
    expect(await answerKept(page)).toBeNull();
    await closeSettings(page);
    await settle(page);
    expect(await checks(page)).toBe(0);
    await restart(page);
    await asked(page);
  });

  test("the window closing while the question is asked answers nothing, and the next start asks again", async ({
    page,
  }) => {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      { unanswered: true, restarts: true },
    );
    await asked(page);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
    await expect.poll(() => page.evaluate(() => window.rustModel.closed)).toBe(true);
    expect(await answerKept(page)).toBeNull();
    expect(await checks(page)).toBe(0);
    await restart(page);
    await asked(page);
  });
});

// Rust's own dialogs aren't the prompt's: its question about a tab's
// unsaved changes, and the open, save and export dialogs. The question
// never comes while one is up, nor in the middle of the action that shows
// it, which may show another: here each is held up as Rust says this build
// updates itself.
test.describe("Rust's own dialogs", () => {
  /** The last session's tabs back, and Rust's answer to `update_info` held. */
  async function startHeld(page: Page) {
    errors = await startWithUpdates(
      page,
      { supported: true, next: null },
      {
        unanswered: true,
        session: LAST,
        init: [
          controlCalls,
          () => {
            window.calls.gate = ["update_info"];
          },
        ],
      },
    );
    await expectTabs(page, ["A.md", "[B.md]"]);
    expect(await waiting(page, 1)).toEqual([{ cmd: "update_info", document: null }]);
  }

  /** Let the waiting call of `cmd` through to Rust. */
  async function through(page: Page, cmd: string) {
    const cmds = await page.evaluate(() => window.calls.waiting.map((call) => call.cmd));
    expect(cmds).toContain(cmd);
    await letThrough(page, cmds.indexOf(cmd));
  }

  /** Rust says this build updates itself, and the App has time to hear it. */
  async function supported(page: Page) {
    await through(page, "update_info");
    await expect.poll(() => updateCalls(page)).toEqual(["update_info"]);
    await settle(page);
  }

  for (const choice of ["cancel", "discard"] satisfies SaveChoice[])
    test(`Rust's question about a tab's unsaved changes up: the question waits until it is answered (${choice}), and a close asked for while the question is up doesn't ask beside it`, async ({
      page,
    }) => {
      await startHeld(page);
      await typeAtEnd(page, "!");
      await answer(page, choice);
      await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
      await page.keyboard.press("Control+w");
      expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
      await supported(page);
      await expect(dialogs(page)).toHaveCount(0);
      expect(await answerKept(page)).toBeNull();

      await page.evaluate(() => window.rustModel.release());
      await asked(page);
      await expectTabs(page, choice === "cancel" ? ["A.md", "[B.md •]"] : ["[A.md]"]);
      // Its keys wait for the question: no question of Rust's beside it.
      await page.keyboard.press("Control+w");
      await settle(page);
      expect((await rust(page)).questions).toEqual(["B.md"]);
      await expect(dialogs(page)).toHaveCount(1);
      await dontCheck(page).click();
      await gone(page);
      expect(await answerKept(page)).toBe("false");
      expect(await checks(page)).toBe(0);
    });

  test("Save chosen there for an untitled tab: the question waits for the save dialog that follows and for the close, and comes once the tab has gone", async ({
    page,
  }) => {
    await startHeld(page);
    await newTab(page);
    await typeAtEnd(page, "x");
    await answer(page, "save");
    await gate(page, "save_file_as");
    await page.keyboard.press("Control+w");
    expect(await waitForQuestions(page, 1)).toEqual(["Untitled"]);
    expect(await waiting(page, 2)).toEqual([
      { cmd: "update_info", document: null },
      { cmd: "save_file_as", document: null },
    ]);
    await supported(page);
    await expect(dialogs(page)).toHaveCount(0);

    await savePick(page, "/fake/D.md");
    await through(page, "save_file_as");
    await asked(page);
    await expectTabs(page, ["A.md", "[B.md]"]);
    expect((await rust(page)).files["/fake/D.md"]).toBe("x");
    await checkAutomatically(page).click();
    await gone(page);
    await waitForChecks(page, 1);
    expect(await answerKept(page)).toBe("true");
  });

  const held: { name: string; show: (page: Page) => Promise<void>; close: (page: Page) => Promise<void> }[] = [
    {
      name: "the open dialog",
      show: async (page) => {
        await gate(page, "open_file");
        await page.keyboard.press("Control+o");
        await waiting(page, 2);
      },
      close: (page) => through(page, "open_file"),
    },
    {
      name: "Save As's dialog",
      show: async (page) => {
        await gate(page, "save_file_as");
        await page.keyboard.press("Control+Shift+S");
        await waiting(page, 2);
      },
      close: (page) => through(page, "save_file_as"),
    },
    {
      name: "an export's dialog",
      show: async (page) => {
        await page.evaluate(() => (window.rustModel.holdExportDialog = true));
        await exportWith(page, "HTML…", null);
        await expect.poll(async () => (await rust(page)).exportDialogs.length).toBe(1);
      },
      close: (page) => page.evaluate(() => window.rustModel.pick()),
    },
  ];
  for (const { name, show, close } of held)
    test(`${name} up: the question waits until it is answered`, async ({ page }) => {
      await startHeld(page);
      await show(page);
      await supported(page);
      await expect(dialogs(page)).toHaveCount(0);
      // Cancelled.
      await close(page);
      await asked(page);
      await expectTabs(page, ["A.md", "[B.md]"]);
      await page.keyboard.press("Escape");
      await gone(page);
      expect(await answerKept(page)).toBeNull();
      expect(await checks(page)).toBe(0);
    });

  test("a close of the window asked for while it waits its turn behind another question, its text not kept: Rust's question about it first, then this one", async ({
    page,
  }) => {
    await startHeld(page);
    await watching(page);
    await typeAtEnd(page, "!");
    // The question about reloading B over its unsaved changes is up.
    await outside.change(page, B, "Changed outside\n");
    await check(page);
    await noticeButton(page, "Reload").click();
    await expect(prompt(page)).toContainText("Reload B.md from disk?");
    await supported(page);
    await expect(dialogs(page)).toHaveCount(1);
    await expect(question(page)).toHaveCount(0);
    // The window's close, which can't keep B's text, so asks about it.
    await failKeepsOf(page, "all");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
    await settle(page);
    expect((await rust(page)).questions).toEqual([]);

    // Cancel at the reload: this question's turn comes, but the close's
    // question comes first, and alone.
    await prompt(page).getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
    await settle(page);
    await expect(dialogs(page)).toHaveCount(0);
    // Cancel there too: the window stays, and then this question.
    await page.evaluate(() => window.rustModel.release());
    await asked(page);
    expect((await rust(page)).closed).toBe(false);
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await dontCheck(page).click();
    await gone(page);
    expect(await answerKept(page)).toBe("false");
  });

  test("a close of the window while the question is up, its text not kept: the question steps aside for Rust's about the tab, and comes back once the close is cancelled", async ({
    page,
  }) => {
    await startHeld(page);
    await typeAtEnd(page, "!");
    await supported(page);
    await asked(page);
    await failKeepsOf(page, "all");
    await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
    expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
    await settle(page);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await answerKept(page)).toBeNull();

    // Cancel: the window stays, and the question comes back.
    await page.evaluate(() => window.rustModel.release());
    await asked(page);
    expect((await rust(page)).closed).toBe(false);
    await expectTabs(page, ["A.md", "[B.md •]"]);
    await checkAutomatically(page).click();
    await gone(page);
    await waitForChecks(page, 1);
    expect(await answerKept(page)).toBe("true");
  });

  /**
   * The question up, then a close of the window whose keep of B's text is
   * slow and then fails (a full disk), and a second close before the first is answered:
   * Rust's own question, held up until `answerHere()`. Then the keep fails,
   * and Cancel at the question about B ends the first close. With `late`,
   * Rust's word that its question is up, or answered, waits for
   * `sendLate()`.
   */
  async function secondClose(page: Page, late = false) {
    await startHeld(page);
    // B's text can't be kept: its keep after the pause fails, so the close
    // keeps it again, and only then is a keep held.
    await failKeepsOf(page, "all");
    await typeAtEnd(page, "!");
    await page.waitForFunction(() => window.calls.refusedKeeps.length > 0);
    await supported(page);
    await asked(page);
    await page.evaluate((late) => {
      window.rustModel.holdHere = true;
      window.rustModel.lateQuestions = late;
    }, late);
    await gate(page, "keep_unsaved");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("webview");
    expect(await waiting(page, 1)).toEqual([
      { cmd: "keep_unsaved", document: expect.any(Number) as unknown },
    ]);
    await gone(page);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("here");
    expect((await rust(page)).hereUp).toBe(1);
    await letThrough(page, 0, true);
    expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    await settle(page);
  }

  for (const answer of ["cancel", "close"] as const)
    test(`a second close of the window while the first keeps B's text: Rust's own question holds the question back after the first close has ended, until it is answered (${answer === "close" ? "Close Without Saving: never asked" : "Cancel: asked then"})`, async ({
      page,
    }) => {
      await secondClose(page);
      let model = await rust(page);
      expect(model.hereUp).toBe(1);
      expect(model.notices).toEqual([
        { kind: "close", request: 1 },
        { kind: "question", up: true },
      ]);
      await expect(dialogs(page)).toHaveCount(0);
      expect(await answerKept(page)).toBeNull();

      await page.evaluate((answer) => window.rustModel.answerHere(answer), answer);
      if (answer === "close") {
        // The window has gone, and the page with it: nothing to tell it.
        await settle(page);
        model = await rust(page);
        expect(model.closed).toBe(true);
        expect(model.notices).toHaveLength(2);
        await expect(dialogs(page)).toHaveCount(0);
        expect(await answerKept(page)).toBeNull();
        expect(await checks(page)).toBe(0);
        return;
      }
      await asked(page);
      model = await rust(page);
      expect(model.closed).toBe(false);
      expect(model.notices).toEqual([
        { kind: "close", request: 1 },
        { kind: "question", up: true },
        { kind: "question", up: false },
      ]);
      await expectTabs(page, ["A.md", "[B.md •]"]);
      await dontCheck(page).click();
      await gone(page);
      expect(await answerKept(page)).toBe("false");
      expect(await checks(page)).toBe(0);
    });

  test("Rust's word that its own question is up reaching the page only after the first close has ended: the question, shown meanwhile, steps aside as the word comes, and comes back once Rust's question is answered", async ({
    page,
  }) => {
    await secondClose(page, true);
    // Nothing has told the page yet.
    await asked(page);
    expect((await rust(page)).notices).toEqual([{ kind: "close", request: 1 }]);
    await page.evaluate(() => window.rustModel.sendLate());
    await gone(page);
    expect(await answerKept(page)).toBeNull();
    // Cancel there, and that word late too.
    await page.evaluate(() => window.rustModel.answerHere("cancel"));
    await settle(page);
    await gone(page);
    await page.evaluate(() => window.rustModel.sendLate());
    await asked(page);
    expect((await rust(page)).notices).toEqual([
      { kind: "close", request: 1 },
      { kind: "question", up: true },
      { kind: "question", up: false },
    ]);
    await checkAutomatically(page).click();
    await gone(page);
    await waitForChecks(page, 1);
    expect(await answerKept(page)).toBe("true");
  });

  test("Rust's own question up before the page has given its channel, as when the window is closed while the app starts: the page is told as it gives it, and the question waits until Rust's is answered", async ({
    page,
  }) => {
    await startHeld(page);
    // The app starting again, with the page's channel slow to reach Rust.
    await page.addInitScript(() => {
      window.rustModel.defer = "notices";
      window.rustModel.holdHere = true;
    });
    await page.reload();
    await expectTabs(page, ["A.md", "[B.md]"]);
    await page.waitForFunction(() => window.rustModel.defer === null);
    expect((await rust(page)).listeners).toBe(0);
    // No page to tell, and documents open: Rust asks itself.
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe("here");
    await page.evaluate(() => window.rustModel.resume());
    await expect.poll(async () => (await rust(page)).listeners).toBe(1);
    expect((await rust(page)).notices).toEqual([{ kind: "question", up: true }]);
    expect(await waiting(page, 1)).toEqual([{ cmd: "update_info", document: null }]);
    await supported(page);
    await expect(dialogs(page)).toHaveCount(0);
    expect(await answerKept(page)).toBeNull();

    await page.evaluate(() => window.rustModel.answerHere("cancel"));
    await asked(page);
    expect((await rust(page)).closed).toBe(false);
    await dontCheck(page).click();
    await gone(page);
    expect(await answerKept(page)).toBe("false");
  });

  test("the settings screen opened while it waits for a save: not asked over the screen once the save is done, and asked once it closes", async ({
    page,
  }) => {
    await startHeld(page);
    await typeAtEnd(page, "!");
    await gate(page, "save_file");
    await page.keyboard.press("Control+s");
    expect(await waiting(page, 2)).toEqual([
      { cmd: "update_info", document: null },
      { cmd: "save_file", document: null },
    ]);
    await supported(page);
    await expect(dialogs(page)).toHaveCount(0);
    await page.keyboard.press("Control+,");
    await expect(screen(page)).toBeVisible();

    await through(page, "save_file");
    await expectTabs(page, ["A.md", "[B.md]"]);
    await settle(page);
    await expect(question(page)).toHaveCount(0);
    await expect(dialogs(page)).toHaveCount(1);
    await closeSettings(page);
    await asked(page);
    await checkAutomatically(page).click();
    await gone(page);
    await waitForChecks(page, 1);
  });
});

test("nothing kept under the answer's key until the user answers", async ({ page }) => {
  errors = await startWithUpdates(page, { supported: true, next: null }, { unanswered: true });
  await asked(page);
  expect(await page.evaluate((key) => localStorage.getItem(key), ANSWER_KEY)).toBeNull();
  await dontCheck(page).click();
  expect(await page.evaluate((key) => localStorage.getItem(key), ANSWER_KEY)).toBe("false");
});
