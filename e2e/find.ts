import { expect, type Page } from "@playwright/test";
import { activeTab } from "./appTabs.ts";
import type { KeySample, LineReads, QuerySpec, TwoCounts } from "./findPage.ts";

// Shared by the find specs (e2e/find*.spec.ts): the find panel of the App's
// active tab, and what the page-side helpers (e2e/findPage.ts) read.

/** The active tab's find panel, while it is open. */
export const findPanel = (page: Page) =>
  page.locator(".editor-host:visible .md-find");
export const findField = (page: Page) =>
  findPanel(page).getByRole("textbox", { name: "Find", exact: true });
export const replaceField = (page: Page) =>
  findPanel(page).getByRole("textbox", { name: "Replace", exact: true });
/** The match counter: "3 of 12". */
export const counter = (page: Page) => findPanel(page).locator(".md-find-count");
/** One of the panel's buttons: Previous, Next, Replace, Replace All, Close. */
export const findButton = (page: Page, name: string) =>
  findPanel(page).getByRole("button", { name, exact: true });
/** One of its options: Match case, Whole word, Regex. */
export const findOption = (page: Page, name: string) =>
  findPanel(page).getByRole("checkbox", { name, exact: true });

/** The `nth` place `needle` is at in `text`, counting from 0. */
export function placeOf(text: string, needle: string, nth = 0): number {
  let at = -1;
  for (let i = 0; i <= nth; i++) {
    at = text.indexOf(needle, at + 1);
    if (at < 0) throw new Error(`${needle} is not in the text ${nth + 1} times`);
  }
  return at;
}

/** The active tab's main selection: where it is, and its text. */
export async function selected(page: Page) {
  const { doc, anchor, head } = await activeTab(page);
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  return { from, text: doc.slice(from, to) };
}

/** The active tab's selection is `text`, starting at `from`. */
export async function expectSelected(page: Page, from: number, text: string) {
  await expect.poll(() => selected(page)).toEqual({ from, text });
}

/** Run `name` from e2e/findPage.ts in the page, with `args`. */
function inPage(
  page: Page,
  name: keyof typeof import("./findPage.ts"),
  ...args: unknown[]
): Promise<unknown> {
  return page.evaluate(
    async ({ url, name, args }) => {
      const helpers = (await import(url)) as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      return helpers[name](...args);
    },
    { url: "/e2e/findPage.ts", name, args },
  );
}

/** From now on, time every key pressed in the page (findPage.ts, timeKeys). */
export const timeKeys = (page: Page) => inPage(page, "timeKeys");
/** The keys timed since the last call, once each has had its frame. */
export const keyTimes = (page: Page) =>
  inPage(page, "keyTimes") as Promise<KeySample[]>;
/** `query`'s matches in the shown editor, counted both ways (findPage.ts). */
export const twoCounts = (page: Page, query: QuerySpec, piece: number) =>
  inPage(page, "twoCounts", query, piece) as Promise<TwoCounts>;
/** A pattern's matches in `ranges`, read three ways (findPage.ts). */
export const lineReads = (page: Page, query: QuerySpec, ranges: [number, number][]) =>
  inPage(page, "lineReads", query, ranges) as Promise<LineReads[]>;
/** The shown editor's document. */
export const shownDoc = (page: Page) => inPage(page, "shownDoc") as Promise<string>;

/** The shown editor's selection, without its whole document (findPage.ts). */
export const shownSelection = (page: Page) =>
  inPage(page, "shownSelection") as Promise<{
    from: number;
    text: string;
    focused: boolean;
  }>;
/** Type `text` and ask to find `what` in one task (findPage.ts). */
export const typeThenFind = (page: Page, text: string, what: string) =>
  inPage(page, "typeThenFind", text, what) as Promise<string>;

/** Enter in the find field and then something else, in one task (findPage.ts). */
export const enterThen = (
  page: Page,
  then: "retype" | "escape" | "type",
  text = "",
) => inPage(page, "enterThen", then, text);

/**
 * The find field retyped and Replace pressed in one task (findPage.ts):
 * what the counter says straight after.
 */
export const retypeThenReplace = (
  page: Page,
  text: string,
  press: "replace" | "replaceAll" | "Enter",
) => inPage(page, "retypeThenReplace", text, press) as Promise<string | null>;

/** Whether the parse has reached the end of the drawn lines (findPage.ts). */
export const parsedToView = (page: Page) =>
  inPage(page, "parsedToView") as Promise<boolean>;

/** The middle value of `values`. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
