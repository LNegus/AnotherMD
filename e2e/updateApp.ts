import { expect, type Page } from "@playwright/test";
import { start } from "./appTabs.ts";
import { type ModelFound, type ModelUpdate, rust } from "./rust.ts";
import { screen, showCategory } from "./settingsScreen.ts";

// Shared by the specs of updates in the App (src/update.ts, the Updates
// category of src/Settings.tsx and the marker on the tab strip's Settings
// button), on the model of the Rust commands (e2e/rust.ts) and its
// `update`: e2e/updateStart.spec.ts (the setting and the quiet check),
// e2e/updateQuestion.spec.ts (whether to check automatically, asked once),
// e2e/updateSettings.spec.ts (the section) and e2e/updateInstall.spec.ts
// (Install and restart).

/** What a spec sets of the model's updates before the App starts. */
export type UpdateSetup = Partial<
  Pick<
    ModelUpdate,
    "supported" | "current" | "next" | "download" | "failDownload" | "holdDownload" | "failStart"
  >
>;

declare global {
  interface Window {
    /** The update commands the App called, in order (`recordUpdateCalls`). */
    updateCalls: string[];
    /** What `startWithUpdates` sets of the model's updates. */
    updateSetup?: UpdateSetup;
  }
}

/** A version newer than the model's 0.1.0, and its notes. */
export const FOUND: ModelFound = {
  version: "0.2.0",
  notes: "Faster start.\nThe table editor keeps the caret in its cell.",
};

/** The sentences the App shows (src/update.ts), with the name as it is. */
export const UP_TO_DATE = "AnotherMD is up to date";
export const CHECKING = "Checking…";
export const available = (version: string) => `Version ${version} is available`;
export const announced = (version: string) =>
  `Version ${version} is available. Open Settings to install it.`;
export const CANCELLED =
  "The update was cancelled. Nothing was installed, and every tab is as it was.";
export const HINT = "Your tabs come back after the restart, with any unsaved text";
/** The screen's words. */
export const NOT_AVAILABLE = "Updates aren't available in this build.";
export const CHECK_LABEL = "Check when AnotherMD starts";
/** What a check sends, in the line under the setting. */
export const CHECK_SENDS =
  "A check sends GitHub your internet address, as visiting a web page does, and nothing about you or your files.";
/** The line under the setting: how often, and what a check sends. */
export const CHECK_HELP = `Once a week, when it starts. ${CHECK_SENDS}`;

/** The question whether to check automatically, and its answers. */
export const QUESTION = "Check for updates automatically?";
export const QUESTION_TEXT =
  "AnotherMD can check GitHub for a new version once a week, when it starts. Nothing installs without your OK.";
export const CHECK_AUTOMATICALLY = "Check automatically";
export const DONT_CHECK = "Don't check";

/** Where the answer is kept, as the setting: "true", "false", or nothing. */
export const ANSWER_KEY = "anothermd.auto-check-updates";
/** Where versions before the question kept the setting, on by default. */
export const OLD_KEY = "anothermd.check-updates";
/**
 * Where the time the last check answered is kept (Date.now(), in decimal
 * digits), for the start's check, at most once a week.
 */
export const LAST_CHECK_KEY = "anothermd.last-update-check";
/** A week, in ms: how long after a check that answered the next start checks. */
export const WEEK = 7 * 24 * 60 * 60 * 1000;
/** The version's row, as the Updates category names it. */
export const VERSION = "AnotherMD 0.1.0";

/** A check that failed, as Rust says it (update.rs). */
export const CHECK_FAILED =
  "AnotherMD couldn't check for updates: the update server couldn't be reached (dns error: no such host). Nothing was changed.";
/** A download that failed, as Rust says it (update.rs). */
export const DOWNLOAD_FAILED =
  "The update to AnotherMD 0.2.0 couldn't be downloaded: the connection was reset. Nothing was changed.";

/** In the page, before the App starts: `updateSetup` on the model. */
export function applyUpdateSetup() {
  Object.assign(window.rustModel.update, window.updateSetup ?? {});
}

/** In the page, before the App starts: record each update command the App calls. */
export function recordUpdateCalls() {
  type Invoke = (cmd: string, args: unknown, options?: unknown) => Promise<unknown>;
  const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
    .__TAURI_INTERNALS__;
  const invoke = internals.invoke;
  window.updateCalls = [];
  internals.invoke = (cmd, args, options) => {
    if (["update_info", "check_update", "install_update"].includes(cmd))
      window.updateCalls.push(cmd);
    return invoke(cmd, args, options);
  };
}

/**
 * In the page, before the App starts: the question answered with Don't
 * check, so the quiet check's setting is off.
 */
export function checksOff() {
  localStorage.setItem("anothermd.auto-check-updates", "false");
}

/**
 * In the page, before the App starts: the question answered with Check
 * automatically, unless something is kept already, as at a restart after
 * the setting was changed.
 */
export function checksOn() {
  if (localStorage.getItem("anothermd.auto-check-updates") === null)
    localStorage.setItem("anothermd.auto-check-updates", "true");
}

/**
 * Start the App (appTabs.ts's `start()`) with the model's updates as
 * `setup` says, at every load, and each update command it calls recorded.
 * The question whether to check automatically was answered with Check
 * automatically before (`checksOn`), unless `unanswered`.
 */
export async function startWithUpdates(
  page: Page,
  setup: UpdateSetup,
  {
    unanswered = false,
    ...options
  }: NonNullable<Parameters<typeof start>[1]> & { unanswered?: boolean } = {},
) {
  await page.addInitScript((setup) => {
    window.updateSetup = setup;
  }, setup);
  return start(page, {
    ...options,
    init: [
      applyUpdateSetup,
      recordUpdateCalls,
      ...(unanswered ? [] : [checksOn]),
      ...[options.init ?? []].flat(),
    ],
  });
}

/** What is kept as the answer to the question: "true", "false", or null. */
export const answerKept = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key), ANSWER_KEY);

/** What is kept as the time the last check answered, as stored, or null. */
export const lastCheckKept = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key), LAST_CHECK_KEY);

/** The page's clock now (Date.now()), Playwright's if installed. */
export const pageNow = (page: Page) => page.evaluate(() => Date.now());

/** The question whether to check automatically, while it is asked. */
export const question = (page: Page) => page.getByRole("dialog", { name: QUESTION });
export const checkAutomatically = (page: Page) =>
  question(page).getByRole("button", { name: CHECK_AUTOMATICALLY, exact: true });
export const dontCheck = (page: Page) =>
  question(page).getByRole("button", { name: DONT_CHECK, exact: true });

/** The update commands the App has called, in order. */
export const updateCalls = (page: Page) => page.evaluate(() => window.updateCalls);

/** How many checks have asked the model's update source. */
export const checks = async (page: Page) => (await rust(page)).update.checks;

/** Wait until `n` checks have asked. */
export async function waitForChecks(page: Page, n: number) {
  await page.waitForFunction((n) => window.rustModel.update.checks >= n, n);
}

/** Change what the model's next check finds. */
export async function nextFinds(page: Page, next: ModelUpdate["next"]) {
  await page.evaluate((next) => {
    window.rustModel.update.next = next;
  }, next);
}

/** The tab strip's Settings button, marked or not. */
export const settingsButton = (page: Page) => page.locator(".tab-strip .settings-button");
/** The marker on it. */
export const marker = (page: Page) => page.locator(".tab-strip .update-marker");

/**
 * Open the settings screen from the tab strip's button, marked or not, and
 * show its Updates category.
 */
export async function openScreen(page: Page) {
  await settingsButton(page).click();
  await expect(screen(page)).toBeVisible();
  await showCategory(page, "Updates");
}

/** The Updates category, while the screen is open and shows it. */
export const section = (page: Page) => screen(page).getByRole("tabpanel", { name: "Updates" });
/** Check for updates, once called Check now. */
export const checkNowButton = (page: Page) =>
  section(page).getByRole("button", { name: "Check for updates", exact: true });
export const installButton = (page: Page) =>
  section(page).getByRole("button", { name: "Install and restart", exact: true });
/** The line under the version, which says what the last check found. */
export const checkLine = (page: Page) => section(page).locator(".update-check-line");
/** The line under Install and restart's row, which says how far it is. */
export const installLine = (page: Page) => section(page).locator(".update-install-line");
/** The notes. */
export const notes = (page: Page) => section(page).locator(".update-notes");
/** The setting for the quiet check, Off or On. */
export const checkSwitch = (page: Page) =>
  section(page).getByRole("switch", { name: CHECK_LABEL });
