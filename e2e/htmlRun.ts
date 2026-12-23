// For e2e/html*.spec.ts, on the Node side: the harness page, where the
// safe-HTML module runs (e2e/htmlPage.ts), with a record of anything a
// document's HTML ran or loaded; and a page of its own for the string
// writer's output, opened as a browser opens an exported file.
import type { BrowserContext, Page } from "@playwright/test";

import type { Input, Result, RunOptions } from "./htmlPage.ts";

export type Helpers = typeof import("./htmlPage.ts");
/** e2e/htmlPage.ts, as the harness page imports it. */
export const HELPERS = "/e2e/htmlPage.ts";

/** What a page did that a document's HTML never may. */
export interface Watch {
  /** Each script that ran, as the function it called: `alert:1`. */
  ran: string[];
  /** Each request made since the page was ready, by URL. */
  requests: string[];
}

declare global {
  interface Window {
    htmlRan?: (what: string) => void;
  }
}

/**
 * Have every page of `context` report a script that calls what the specs'
 * attacks call: alert(), confirm(), prompt() or print(). A dialog that
 * opens anyway is reported too.
 */
async function watchScripts(context: BrowserContext, ran: string[]) {
  await context.exposeFunction("htmlRan", (what: string) => ran.push(what));
  await context.addInitScript(() => {
    for (const name of ["alert", "confirm", "prompt", "print"] as const)
      (window as unknown as Record<string, unknown>)[name] = (...args: unknown[]) =>
        window.htmlRan?.(`${name}:${args.join(",")}`);
  });
}

/**
 * The harness page, with the module's helpers loaded, and a watch on it
 * that starts once they are: the dev server's own requests aren't counted.
 */
export async function harness(page: Page): Promise<Watch> {
  const watch: Watch = { ran: [], requests: [] };
  await watchScripts(page.context(), watch.ran);
  page.on("dialog", (dialog) => {
    watch.ran.push(`dialog:${dialog.message()}`);
    void dialog.dismiss();
  });
  page.on("pageerror", (error) => watch.ran.push(`error:${error.message}`));
  await page.goto("/e2e/harness.html");
  await page.evaluate(async (url) => {
    const helpers = (await import(url)) as Helpers;
    await helpers.html();
    // The parsers a `markdown` input uses, loaded before the watch starts.
    await helpers.run({ markdown: "x", parser: "lezer" });
    await helpers.run({ markdown: "x", parser: "markdown-it" });
  }, HELPERS);
  // A request for anywhere but the dev server is refused, as opened()
  // refuses its page's, and the watch still sees it. So nothing a spec
  // asks for leaves the machine, and an image that asks fails at once,
  // whatever the network's DNS makes of a name under `.test`: a search
  // domain with a wildcard record resolves `attack.test` to a real host.
  const own = new URL(page.url()).origin;
  await page.route((url) => url.origin !== own, (route) => route.abort());
  page.on("request", (request) => watch.requests.push(request.url()));
  return watch;
}

/** e2e/htmlPage.ts's runAll(), in the harness `page`. */
export function runAll(
  page: Page,
  inputs: Input[],
  options: RunOptions = {},
): Promise<Result[]> {
  return page.evaluate(
    async ({ inputs, options, url }) => {
      const helpers = (await import(url)) as Helpers;
      return helpers.runAll(inputs, options);
    },
    { inputs, options, url: HELPERS },
  );
}

/** runAll() on one input. */
export const run = async (page: Page, input: Input, options?: RunOptions) =>
  (await runAll(page, [input], options))[0];

/** The address the string writer's output is opened at. */
const OPENED = "http://exported.test/page.html";

/**
 * A new page that has opened `body` as an HTML file's body, with no
 * Content-Security-Policy to stop anything: every request it makes but
 * the one for the file itself is recorded and refused, and every script
 * it runs is reported. `from`'s context must be watched already
 * (harness()).
 */
export async function opened(
  from: Page,
  body: string,
): Promise<{ page: Page; requests: string[] }> {
  const page = await from.context().newPage();
  const requests: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === OPENED)
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`,
      });
    requests.push(url);
    return route.abort();
  });
  await page.goto(OPENED, { waitUntil: "load" });
  return { page, requests };
}

/** Long enough for an image to fail and its handler to run. */
export const SETTLE = 300;
