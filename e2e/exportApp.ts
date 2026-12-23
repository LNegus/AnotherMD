import { expect, type Page } from "@playwright/test";

import type { Settings } from "../src/settings.ts";
import { label, lines, status } from "./appTabs.ts";
import type { EditorState } from "./exportAppPage.ts";
import { rust, type RustModel } from "./rust.ts";
import { STORE, type Store } from "./settingsScreen.ts";

// Shared by the specs of export in the app (src/ExportMenu.tsx and
// src/export/index.ts): the Export menu on the toolbar, its shortcuts, and
// what the active tab's status line says, in the real App on the model of the
// Rust commands (e2e/rust.ts). The App is started with e2e/appTabs.ts's
// `start()`.

/** The toolbar's Export button: an icon and a chevron, named Export. */
export const exportButton = (page: Page) =>
  page.getByRole("button", { name: "Export", exact: true });

/** The Export menu, while it is open. */
export const exportMenu = (page: Page) => page.getByRole("menu", { name: "Export" });

export type Entry = "HTML…" | "PDF…" | "Print…";
export const ENTRIES: Entry[] = ["HTML…", "PDF…", "Print…"];

/** One of the menu's entries. The menu must be open. */
export const entry = (page: Page, name: Entry) =>
  exportMenu(page).getByRole("menuitem", { name, exact: true });

/** The status line's tooltip. */
export const statusTip = (page: Page) => status(page).getAttribute("title");

/**
 * Choose `name` from the Export menu with the mouse, with `pick` as the
 * export's save dialog's answer (none: Cancel, as with no pick left).
 */
export async function exportWith(page: Page, name: Entry, pick?: string | null) {
  if (pick !== undefined)
    await page.evaluate((pick) => window.rustModel.exportPicks.push(pick), pick);
  await exportButton(page).click();
  await entry(page, name).click();
  await expect(exportMenu(page)).toBeHidden();
}

/** Give a setting a value through the App's own store (src/settings.ts). */
export function setSetting(page: Page, name: keyof Settings, value: Settings[keyof Settings]) {
  return page.evaluate(
    async ({ url, name, value }) => {
      const store = (await import(/* @vite-ignore */ url)) as Store;
      store.setSetting(name, value);
    },
    { url: STORE, name, value },
  );
}

/** Each page size and margin the settings offer, as src/export/page.ts names them. */
export const PAGES = [
  { size: "a4", margins: "normal" },
  { size: "a4", margins: "narrow" },
  { size: "letter", margins: "normal" },
  { size: "letter", margins: "narrow" },
] as const;

/** What the print view's `@page` rule says for each: its size and margin, in mm. */
export const PAGE_RULES = {
  a4: /size:\s*210mm 297mm/,
  letter: /size:\s*215\.9mm 279\.4mm/,
  normal: /margin:\s*25\.4mm/,
  narrow: /margin:\s*12\.7mm/,
};

/** What the active tab's editor holds, and its view (e2e/exportAppPage.ts). */
export function activeEditor(page: Page) {
  return page.evaluate(async (url) => {
    const helpers = (await import(/* @vite-ignore */ url)) as typeof import("./exportAppPage.ts");
    return helpers.activeEditor();
  }, "/e2e/exportAppPage.ts");
}

/**
 * Everything about the active tab an export must leave as it was: its
 * editor (text, selection, undo history, scroll position; not the focus,
 * which the Export button takes from it on a click), its file, its
 * unsaved marker, and Rust's documents, flags, tabs, title, session, kept
 * copies and closed tabs, with every file but those under `/out/`, where
 * exports go.
 */
export async function tabAndRust(page: Page) {
  const model = await rust(page);
  const files = Object.fromEntries(
    Object.entries(model.files).filter(([path]) => !path.startsWith("/out/")),
  );
  const editor: Partial<EditorState> = await activeEditor(page);
  delete editor.focused;
  return {
    editor,
    label: await label(page).getAttribute("title"),
    marker: await page.locator('.tab[data-active="true"] .tab-modified').count(),
    lines: await lines(page).allTextContents(),
    documents: model.documents,
    tabs: model.tabs,
    active: model.active,
    title: model.title,
    session: model.session,
    kept: model.kept,
    keeping: model.keeping,
    closedTabs: model.closedTabs,
    writes: model.writes,
    files,
  };
}

/** Wait until the model has `n` exports of `kind`, and return them. */
export async function waitForExports<K extends "exports" | "pdfExports" | "prints">(
  page: Page,
  kind: K,
  n: number,
): Promise<RustModel[K]> {
  await page.waitForFunction(
    ({ kind, n }) => window.rustModel[kind].length >= n,
    { kind, n },
  );
  return (await rust(page))[kind];
}
