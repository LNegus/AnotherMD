// For e2e/print*.spec.ts, on the Node side: the real App's page, with
// Tauri's IPC replaced by the model of the Rust commands (e2e/rust.ts), and
// the print view's two flows (src/export/print.ts) called in it. The specs
// call them themselves, with the tab's text, as the Export menu does.
import { expect, type Page } from "@playwright/test";

import type * as Print from "../src/export/print.ts";
import type { PageMargins, PageSize } from "../src/export/page.ts";
import type * as AppTheme from "./appTheme.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { installRecent, recentModel } from "./recentModel.ts";
import { installRust, type PrintedView, rust } from "./rust.ts";

/** The print view's module, as the App's page imports it. */
export const PRINT = "/src/export/print.ts";
/** e2e/appTheme.ts, as the App's page imports it. */
const APP_THEME = "/e2e/appTheme.ts";

/** What to print: a document's id and text, and the paper. */
export interface Source {
  id: number;
  text: string;
  page?: { size: PageSize; margins: PageMargins };
  /** The file's name without its extension: the page's title, as a rule. */
  title?: string;
  /** How long to wait for the images, in ms. */
  imageWait?: number;
}

export const A4_NORMAL = { size: "a4", margins: "normal" } as const;

/** A flow's outcome, as the page saw it. */
export type Outcome = "pending" | { reply: unknown } | { error: string };

declare global {
  interface Window {
    printOutcomes?: Outcome[];
  }
}

/** The App, started on `files`, with the model in place of Rust. */
export async function start(page: Page, files: Record<string, string>) {
  await installRust(page, { ...files });
  await installRecent(page);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

export const label = (page: Page) => page.locator(".title-name");
export const firstLine = (page: Page) => page.locator(FIRST_BLOCK).first();

/** Open `path` in a tab, from the open dialog: its document's id. */
export async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
  const model = await rust(page);
  const id = model.documents.find((doc) => doc.path === path)?.id;
  if (id === undefined) throw new Error(`${path} isn't open`);
  return id;
}

export async function typeAtEnd(page: Page, text: string) {
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/**
 * Start a flow in the page, and don't wait for it: PDF… (`exportAsPdf`),
 * with `pick` as its save dialog's answer, or Print… (`openPrintDialog`).
 * Its outcome is `outcomes()`'s next entry, `pending` until it settles.
 */
export async function startPrint(
  page: Page,
  kind: "pdf" | "print",
  source: Source,
  pick?: string | null,
) {
  await page.evaluate(
    async ({ url, kind, source, pick }) => {
      const print = (await import(/* @vite-ignore */ url)) as typeof Print;
      if (pick !== undefined) window.rustModel.exportPicks.push(pick);
      const outcomes = (window.printOutcomes ??= []);
      const at = outcomes.length;
      outcomes.push("pending");
      const flow =
        kind === "pdf" ? print.exportAsPdf(source) : print.openPrintDialog(source);
      void flow.then(
        (reply) => (outcomes[at] = { reply }),
        (error: unknown) =>
          (outcomes[at] = {
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    },
    {
      url: PRINT,
      kind,
      source: { page: A4_NORMAL, ...source },
      pick,
    },
  );
}

export const outcomes = (page: Page) =>
  page.evaluate(() => window.printOutcomes ?? []);

/** Outcome `at` (the last, without it), once it has settled. */
export async function settled(page: Page, at = -1) {
  await expect.poll(async () => (await outcomes(page)).at(at)).not.toBe("pending");
  const outcome = (await outcomes(page)).at(at);
  if (outcome === undefined || outcome === "pending")
    throw new Error("no flow has settled");
  return outcome;
}

/** The flow's reply: fails if it was refused. */
export async function replied(page: Page, at = -1) {
  const outcome = await settled(page, at);
  if ("error" in outcome) throw new Error(outcome.error);
  return outcome.reply;
}

/** Why the flow was refused: fails if it wasn't. */
export async function refused(page: Page, at = -1) {
  const outcome = await settled(page, at);
  if (!("error" in outcome))
    throw new Error(`not refused: ${JSON.stringify(outcome.reply)}`);
  return outcome.error;
}

/** What a print of the page would show now (the model's `printNow`). */
export const printNow = (page: Page): Promise<PrintedView | null> =>
  page.evaluate(() => window.rustModel.printNow());

/** `removePrintView`, as the App will call it when tab `id` closes. */
export const removePrintView = (page: Page, id?: number) =>
  page.evaluate(
    async ({ url, id }) => {
      const print = (await import(/* @vite-ignore */ url)) as typeof Print;
      print.removePrintView(id);
    },
    { url: PRINT, id },
  );

/**
 * Everything of Rust's that an export or a print must leave as it was: the
 * documents, the tabs, the title, the session, the kept copies, the closed
 * tabs, the saves, the recent files, and every file but `except`.
 */
export async function everythingElse(page: Page, except: string[] = []) {
  const model = await rust(page);
  const files = { ...model.files };
  for (const path of except) delete files[path];
  return {
    documents: model.documents,
    tabs: model.tabs,
    active: model.active,
    title: model.title,
    session: model.session,
    kept: model.kept,
    keeping: model.keeping,
    closedTabs: model.closedTabs,
    writes: model.writes,
    reports: model.reports,
    recent: (await recentModel(page)).paths,
    files,
  };
}

/**
 * What the App's editor holds: its text, selection and undo history
 * (e2e/appTheme.ts, in the page).
 */
export const editorSnapshot = (page: Page) =>
  page.evaluate(async (url) => {
    const theme = (await import(/* @vite-ignore */ url)) as typeof AppTheme;
    return theme.snapshot();
  }, APP_THEME);

/** Remember the App's editor, for `editorSnapshot`'s `sameView`. */
export const markEditor = (page: Page) =>
  page.evaluate(async (url) => {
    const theme = (await import(/* @vite-ignore */ url)) as typeof AppTheme;
    await theme.markView();
  }, APP_THEME);
