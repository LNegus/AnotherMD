// For e2e/export*.spec.ts, on the Node side: the harness page, where the
// export's renderer runs (e2e/exportPage.ts), and a page of its own for
// what it renders, as a browser opens an exported file.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

import type { ExportOptions } from "../src/export/render.ts";

export type Helpers = typeof import("./exportPage.ts");
/** e2e/exportPage.ts, as the harness page imports it. */
export const HELPERS = "/e2e/exportPage.ts";

export type Theme = "light" | "dark";
export const THEMES: Theme[] = ["light", "dark"];

/** The harness, in a window taller than any document the specs mount. */
export async function harness(page: Page) {
  await page.setViewportSize({ width: 1280, height: 12_000 });
  await page.goto("/e2e/harness.html");
}

/**
 * Mount `text` in the harness in `theme`, after an empty first line, where
 * the caret is, so the cursor is outside every block; and wait until live
 * preview has drawn it, code blocks' languages and images included.
 * `path`, relative to the repository, is where its local images are.
 */
export async function mountLive(page: Page, text: string, theme: Theme, path?: string) {
  await page.evaluate(
    async ({ text, theme, path }) => {
      window.harness.setTheme(theme);
      if (path === undefined) window.harness.mount(`\n${text}`);
      else window.harness.mountAt(`\n${text}`, path);
      await window.harness.rendered();
    },
    { text, theme, path },
  );
}

/** A file as a data: URL, which is what an exported page's policy allows. */
export const dataURL = (path: string, type = "image/png") =>
  `data:${type};base64,${readFileSync(path).toString("base64")}`;

/**
 * `text` exported, by the renderer in the harness `page`: the page as one
 * string, with `urls[i]` as local image i's source (each image's source as
 * written, without them), and the images' sources.
 */
export function exported(
  page: Page,
  text: string,
  options: Partial<ExportOptions> = {},
  urls?: string[],
): Promise<{ html: string; chunks: string[]; images: string[] }> {
  return page.evaluate(
    async ({ text, options, urls, url }) => {
      const helpers = (await import(url)) as Helpers;
      const rendered = await helpers.render(text, options);
      return { ...rendered, html: await helpers.joined(rendered, urls) };
    },
    { text, options, urls, url: HELPERS },
  );
}

/**
 * A new page showing `html`, an exported page, under its own
 * Content-Security-Policy. Nothing of the test's can be loaded into it: a
 * spec looks at it with page.evaluate() and functions that stand alone.
 * `before` runs on the page before it shows anything, to route or watch
 * its requests.
 */
export async function show(
  from: Page,
  html: string,
  { width = 1280, before }: { width?: number; before?: (page: Page) => Promise<unknown> } = {},
): Promise<Page> {
  const page = await from.context().newPage();
  await page.setViewportSize({ width, height: 2000 });
  await before?.(page);
  await page.setContent(html, { waitUntil: "load" });
  return page;
}
