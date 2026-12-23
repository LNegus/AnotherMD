import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type * as Host from "../src/host.ts";

// What a Ctrl+click on a link opens (src/host.ts, linkAddress()), in the
// browser's own URL parser, which Chromium and WebKit each have: only web
// and email links, as the address the webview asks Rust's guard for
// (src-tauri/src/links.rs). e2e/link-addresses.json lists each link, its
// answer, and `false` after an address the browsers give that Rust refuses;
// links.rs's tests check what the guard does with each, and that the
// navigation asking for it is one Tauri shows the guard.

/** src/host.ts, as the harness page imports it. */
const HOST = "/src/host.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CASES = JSON.parse(
  readFileSync(join(ROOT, "e2e", "link-addresses.json"), "utf8"),
) as [link: string, address: string | null, opens?: boolean][];

/** The address linkAddress() gives each of `links`, or why it refuses. */
async function addresses(page: Page, links: string[]) {
  await page.goto("/e2e/harness.html");
  return page.evaluate(
    async ({ links, url }) => {
      const { linkAddress } = (await import(/* @vite-ignore */ url)) as typeof Host;
      return links.map((link) => {
        const answer = linkAddress(link);
        return "address" in answer ? answer.address : answer.refused;
      });
    },
    { links, url: HOST },
  );
}

test("only web and email links are asked for, as the browser spells them (e2e/link-addresses.json)", async ({
  page,
}) => {
  const answers = await addresses(
    page,
    CASES.map(([link]) => link),
  );
  const expected = CASES.map(
    ([, address]) => address ?? "Only web and email links open.",
  );
  for (const [i, [link]] of CASES.entries())
    expect(answers[i], JSON.stringify(link)).toBe(expected[i]);
});

test("a link longer than 8 KB once encoded opens nothing, and says so", async ({ page }) => {
  const base = "https://example.com/";
  const longest = `${base}${"a".repeat(8 * 1024 - base.length)}`;
  // `|` is 3 bytes once encoded, as Rust measures it.
  const encoded = `${base}?${"|".repeat(2800)}`;
  expect(await addresses(page, [longest, `${longest}a`, encoded])).toEqual([
    longest,
    "This link is too long to open.",
    "This link is too long to open.",
  ]);
});
