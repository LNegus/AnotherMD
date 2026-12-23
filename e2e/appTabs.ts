import { expect, type Page } from "@playwright/test";
import type { TabSnapshot } from "./appTabsPage.ts";
import { FIRST_BLOCK } from "./engine.ts";
import {
  installRust,
  type ModelKept,
  type ModelOffer,
  type ModelSession,
  rust,
  type SaveChoice,
} from "./rust.ts";

// Shared by the tab specs (e2e/tabs*.spec.ts): the real App, with
// Tauri's IPC replaced by the model of the Rust commands (e2e/rust.ts).

export const A = "/fake/A.md";
export const B = "/fake/B.md";
export const C = "/fake/C.md";
export const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [C]: "Original C\n",
};

/**
 * Start the App on the model with `files` and `offers`, the file `passed`
 * on the command line, if any, and the `session` the last start left, if
 * any, and wait until it has given Rust its channel for notices. `init`
 * runs in the page once the model is in place, before the App starts, each
 * function in turn. `kept` is the copies of unsaved text the last start
 * left, and with `restarts` the model's disk outlives a reload of the
 * page, which is then the app starting again (`restart()`). With
 * `survives`, Rust itself outlives a reload of the page, as in the app,
 * where the page is loaded again under a Rust still running
 * (`reloadPage()`). Resolves to the list the page's errors are collected
 * in.
 */
export async function start(
  page: Page,
  {
    files = FILES,
    offers = [],
    passed = null,
    session = null,
    init,
    kept = [],
    restarts = false,
    survives = false,
  }: {
    files?: Record<string, string>;
    offers?: ModelOffer[];
    passed?: string | null;
    session?: ModelSession | null;
    init?: (() => void) | (() => void)[];
    kept?: ModelKept[];
    restarts?: boolean;
    survives?: boolean;
  } = {},
) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...files }, offers, passed, session, {
    kept,
    restarts,
    survives,
  });
  for (const run of [init ?? []].flat()) await page.addInitScript(run);
  await page.goto("/");
  await started(page);
  return errors;
}

/** Wait until the App shows its toolbar and has given Rust its channel. */
async function started(page: Page) {
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  await page.waitForFunction(() => window.rustModel.listeners > 0);
}

/**
 * Start the App again, with the model's disk as the last run left it
 * (`restarts`): after the window closed, or with no close at all, as after
 * a crash or a kill. The app stops first (`stopped` in e2e/rust.ts), so
 * nothing the page does as it goes reaches its Rust, which has gone too:
 * not the keeps a page loaded again under a running Rust sends
 * (`Keeper.leave()`, src/keep.ts; `reloadPage()`).
 */
export async function restart(page: Page) {
  await page.evaluate(() => (window.rustModel.stopped = true));
  await page.reload();
  await started(page);
}

/**
 * Load the page again, as Ctrl+R or F5 do, with Rust still running
 * (`survives`), and wait until the new page has started and given Rust its
 * channel. `beforeLoad` runs in the page first, on the model as the page
 * before leaves it: to defer a call of the page loaded again, say.
 */
export async function reloadPage(page: Page, beforeLoad?: () => void) {
  const listeners = await page.evaluate(() => window.rustModel.listeners);
  if (beforeLoad) await page.evaluate(beforeLoad);
  await page.reload();
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  await page.waitForFunction(
    (listeners) => window.rustModel.listeners > listeners,
    listeners,
  );
}

export const label = (page: Page) => page.locator(".title-name");
export const status = (page: Page) => page.getByRole("status");
export const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');
export const prompt = (page: Page) => page.getByRole("dialog");

/**
 * Waits for the prompt to ask about the file at `path`: its heading names
 * that file, with the whole path as its tooltip, and its question says
 * "This file `words`", as `has changed on disk`.
 */
export async function expectAsked(page: Page, path: string, words: string) {
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", path);
  await expect(prompt(page).locator(".prompt-message")).toContainText(`This file ${words}`);
}

/**
 * Waits for the prompt to offer a recovery copy of the file at `path`
 * (src/document.ts, `recoveryQuestion`): its heading names that file, as
 * `expectAsked()` has it, and its question is the offer's.
 */
export async function expectOffered(page: Page, path: string) {
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", path);
  await expect(prompt(page).locator(".prompt-message")).toContainText(
    "AnotherMD stopped part-way through saving this file",
  );
}
export const emptyState = (page: Page) => page.getByRole("heading", { name: "No file open" });

/** The active tab's lines, as text. */
export const lines = (page: Page) => page.locator(FIRST_BLOCK);

/**
 * The tab bar's tabs: not the settings screen's categories, which are tabs
 * too while it is open, in its dialog.
 */
const TABS = '[role="tab"]:not(dialog [role="tab"])';

/** The tab whose name is `name`. */
export const tab = (page: Page, name: string) =>
  page.locator(TABS).filter({
    has: page.locator(".tab-name", { hasText: new RegExp(`^${escape(name)}$`) }),
  });

/** `name`'s close button. */
export const closeButton = (page: Page, name: string) =>
  page.getByRole("button", { name: `Close ${name}`, exact: true });

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The tab bar as text: each tab's name, with ` •` after it while it has
 * unsaved changes, and in brackets if it is the active tab.
 */
export function tabStrip(page: Page): Promise<string[]> {
  return page.locator(TABS).evaluateAll((tabs) =>
    tabs.map((tab) => {
      const name = tab.querySelector(".tab-name")?.textContent ?? "";
      const text = `${name}${tab.querySelector(".tab-modified") ? " •" : ""}`;
      return tab.getAttribute("aria-selected") === "true" ? `[${text}]` : text;
    }),
  );
}

/** The tab bar reads `strip`, as tabStrip() gives it. */
export async function expectTabs(page: Page, strip: string[]) {
  await expect.poll(() => tabStrip(page)).toEqual(strip);
}

/** Open `path` with Ctrl+O, the open dialog picking it. */
export async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
}

/** Open `path`, and wait until its tab is the active one. */
export async function openTab(page: Page, path: string) {
  await open(page, path);
  await expect(label(page)).toHaveAttribute("title", path);
}

/**
 * New, and wait until its tab is the active one: `Untitled`, or, with
 * another untitled tab open, `Untitled 2` and so on.
 */
export async function newTab(page: Page) {
  const before = await page.locator(TABS).count();
  await page.keyboard.press("Control+n");
  await expect(page.locator(TABS)).toHaveCount(before + 1);
  await expect(label(page)).toHaveAttribute("title", /^Untitled( \d+)?$/);
}

/** Click into the active tab's first line, and type `text` at its end. */
export async function typeAtEnd(page: Page, text: string) {
  await lines(page).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** Answer Rust's next questions about unsaved changes with `answers`. */
export async function answer(page: Page, ...answers: SaveChoice[]) {
  await page.evaluate((answers) => {
    window.rustModel.answers.push(...answers);
  }, answers);
}

/** Set what the next save dialog returns: a path, or null to cancel. */
export async function savePick(page: Page, path: string | null) {
  await page.evaluate((path) => window.rustModel.savePicks.push(path), path);
}

/** Wait until Rust has asked `n` questions, and return their names. */
export async function waitForQuestions(page: Page, n: number) {
  await page.waitForFunction((n) => window.rustModel.questions.length >= n, n);
  return (await rust(page)).questions;
}

/** Wait until the model has `n` entries in its `key` list. */
export async function waitForCount(
  page: Page,
  key:
    | "closes"
    | "tabsSet"
    | "reports"
    | "writes"
    | "closeAnswers"
    | "reopens"
    | "resolutions"
    | "passedOpens"
    | "keeps",
  n: number,
) {
  await page.waitForFunction(
    ({ key, n }) => window.rustModel[key].length >= n,
    { key, n },
  );
}

/** Rust's documents, by id and path, its tabs, and the window title. */
export async function rustTabs(page: Page) {
  const model = await rust(page);
  return {
    open: model.documents.map(({ id, path }) => ({ id, path })),
    tabs: model.tabs,
    active: model.active,
    title: model.title,
  };
}

/** Rust's flags, by document id. */
export async function flags(page: Page) {
  const model = await rust(page);
  return Object.fromEntries(
    model.documents.map(({ id, modified }) => [id, modified]),
  );
}

/** What the active tab's editor holds (e2e/appTabsPage.ts). */
export function activeTab(page: Page): Promise<TabSnapshot> {
  return page.evaluate(async (url) => {
    const helpers = (await import(url)) as typeof import("./appTabsPage.ts");
    return helpers.activeTab();
  }, "/e2e/appTabsPage.ts");
}

/** Ctrl+Shift+T: reopen the most recently closed tab. */
export async function reopen(page: Page) {
  await page.keyboard.press("Control+Shift+T");
}

/** Give something that has nothing to show for not happening time to. */
export const settle = (page: Page) => page.waitForTimeout(300);
