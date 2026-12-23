import { expect, type Page, test } from "@playwright/test";
import { installRust } from "./rust.ts";
import { lines, openTab, start, typeAtEnd } from "./appTabs.ts";
import { check, outside, RELOADED_ALONE, watching } from "./outsideTabs.ts";
import { serverURL } from "../playwright.shared.ts";
import type { MidCount, Seen } from "./statusBarPage.ts";

// When the status bar's counts come (src/StatusBar.tsx,
// src/editor/counts.ts): about half a second after the last change, and at
// once when a tab is shown or opened, with the caret's place at every move;
// and the races around a count under way: a tab shown, a tab closed, the
// bar hidden and an edit, each in the middle of a count, which must leave
// no other tab's counts, no old counts and no work behind. In the App on
// the model of the Rust commands (e2e/rust.ts). The tests that read the
// count's own slices run on the dev server with the test bridge, where each
// slice is a User Timing measure (counts.ts, `measure`).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const PAGE = "/e2e/statusBarPage.ts";
type Helpers = typeof import("./statusBarPage.ts");

const position = (page: Page) => page.locator(".status-bar .status-position");
/**
 * The counts as one string, as the bar once showed them: the lines, which
 * are now its tooltip, then the characters and the words, each apart
 * (src/StatusBar.tsx). "" until they are counted.
 */
const countsOf = (page: Page) =>
  page.evaluate(() => {
    const figures = [...document.querySelectorAll(".status-bar .status-counts > span")];
    if (!figures.length) return "";
    const lines = document.querySelector(".status-bar .status-place")?.getAttribute("title");
    return [lines, ...figures.map((figure) => figure.textContent)].join(" · ");
  });

const SMALL = "/fake/small.md";
const SMALL_TEXT = "alpha beta\ngamma delta\n";
const SMALL_COUNTS = "3 lines · 21 characters · 4 words";
const OTHER = "/fake/other.md";
const OTHER_TEXT = "# One\n\nTwo three.\n";
const OTHER_COUNTS = "4 lines · 15 characters · 3 words";

/**
 * A document whose first count takes several slices: 4 MB, in short
 * paragraphs, as typing in one paragraph of 400,000 lines would wait for
 * the Markdown parser on every key, which parses a paragraph whole.
 */
const BIG = "/fake/big.md";
const BIG_PARAGRAPHS = 200_000;
const BIG_COUNTS = "400,001 lines · 3,800,000 characters · 800,000 words";
/** BIG with an `x` typed at its start. */
const BIG_EDITED = "400,001 lines · 3,800,001 characters · 800,000 words";

/** Put BIG in the model's files, made in the page. */
const addBig = (page: Page) =>
  page.evaluate(
    ({ path, paragraphs }) => {
      window.rustModel.files[path] = "word word word word\n\n".repeat(paragraphs);
    },
    { path: BIG, paragraphs: BIG_PARAGRAPHS },
  );

const watch = (page: Page) =>
  page.evaluate(async (url) => ((await import(url)) as Helpers).watch(), PAGE);

/** What the bar has shown since watch(), and each key's time. */
const seen = (page: Page): Promise<{ seen: Seen[]; keys: number[] }> =>
  page.evaluate(() => ({ seen: window.statusBarSeen!, keys: window.statusBarKeys! }));

const slices = (page: Page) =>
  page.evaluate(async (url) => ((await import(url)) as Helpers).slices(), PAGE);

const clearSlices = (page: Page) =>
  page.evaluate(async (url) => ((await import(url)) as Helpers).clearSlices(), PAGE);

/**
 * Start opening `path` with Ctrl+O, and do `what` the moment its tab's
 * first count is under way (statusBarPage.ts, midCount()). Resolves once
 * done.
 */
async function openAndMidCount(page: Page, path: string, what: MidCount) {
  await page.evaluate(
    async ({ url, what, path }) => ((await import(url)) as Helpers).midCount(what, path),
    { url: PAGE, what, path },
  );
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await page.evaluate(() => window.statusBarMidCount);
}

/** Start the App on the server with the test bridge, as start() does. */
async function startWithBridge(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { [SMALL]: SMALL_TEXT, [OTHER]: OTHER_TEXT });
  await page.goto(`${serverURL("ANOTHERMD_BRIDGE_PORT")}/`);
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  await page.waitForFunction(() => window.rustModel.listeners > 0);
  await page.waitForFunction(() => window.__mdTest !== undefined);
  return errors;
}

test("the counts change once, about half a second after the last key, and the caret's place with every key", async ({
  page,
}) => {
  errors = await start(page, { files: { [SMALL]: SMALL_TEXT } });
  await openTab(page, SMALL);
  await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
  await typeAtEnd(page, "");
  await expect(position(page)).toHaveText("Ln 1, Col 11");
  await watch(page);
  // Eight keys, 100 ms apart: never a pause.
  await page.keyboard.type(" one two", { delay: 100 });
  // Straight after the last key, the counts are still the last ones.
  await expect(position(page)).toHaveText("Ln 1, Col 19");
  expect(await countsOf(page)).toBe(SMALL_COUNTS);
  const after = "3 lines · 29 characters · 6 words";
  await expect.poll(() => countsOf(page)).toBe(after);

  const { seen: changes, keys } = await seen(page);
  expect(keys).toHaveLength(8);
  const last = keys[keys.length - 1];
  // The counts changed once, to the new ones, after the pause.
  const countChanges = changes.filter(
    (change, i) => i > 0 && change.counts !== changes[i - 1].counts,
  );
  expect(countChanges.map(({ counts }) => counts)).toEqual([after]);
  const wait = countChanges[0].at - last;
  console.log(`[${test.info().project.name}] the last key to the counts: ${wait.toFixed(1)} ms`);
  expect(wait).toBeGreaterThanOrEqual(480);
  expect(wait).toBeLessThan(3000);
  // The place followed each key, before the next.
  const places = changes.filter(
    (change, i) => i > 0 && change.position !== changes[i - 1].position,
  );
  expect(places.map(({ position }) => position)).toEqual(
    [12, 13, 14, 15, 16, 17, 18, 19].map((column) => `Ln 1, Col ${column}`),
  );
  for (const [i, place] of places.entries()) {
    expect(place.at).toBeGreaterThan(keys[i]);
    if (i + 1 < keys.length) expect(place.at).toBeLessThan(keys[i + 1]);
  }
});

test("a tab shown or opened has its own counts at once, in the frame that shows it, never another tab's", async ({
  page,
}) => {
  errors = await start(page, {
    files: { [SMALL]: SMALL_TEXT, [OTHER]: OTHER_TEXT },
  });
  await openTab(page, SMALL);
  await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
  await watch(page);
  // Opened: counted at once.
  await openTab(page, OTHER);
  await expect.poll(() => countsOf(page)).toBe(OTHER_COUNTS);
  // Shown, with a click and with the keys.
  await page.getByRole("tab", { name: /small\.md/ }).click();
  await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
  await page.keyboard.press("Control+Tab");
  await expect.poll(() => countsOf(page)).toBe(OTHER_COUNTS);
  await page.keyboard.press("Control+Shift+Tab");
  await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
  const { seen: changes } = await seen(page);
  // Each time the toolbar named a tab, the bar showed that tab's counts.
  const expected: Record<string, string> = {
    [SMALL]: SMALL_COUNTS,
    [OTHER]: OTHER_COUNTS,
  };
  const labels = changes.filter(
    (change, i) => i > 0 && change.label !== changes[i - 1].label,
  );
  expect(labels.map(({ label }) => label)).toEqual([OTHER, SMALL, OTHER, SMALL]);
  for (const change of labels) expect(change.counts).toBe(expected[change.label]);
  for (const change of changes)
    if (change.counts !== "") expect(change.counts).toBe(expected[change.label]);
  // With its caret's place too.
  for (const change of labels) expect(change.position).toBe("Ln 1, Col 1");
});

test("a reload by another program's change brings the counts up to date after the pause", async ({
  page,
}) => {
  errors = await start(page, { files: { [SMALL]: SMALL_TEXT } });
  await watching(page);
  await openTab(page, SMALL);
  await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
  await outside.change(page, SMALL, "one\n");
  await check(page);
  await expect(page.getByRole("status")).toHaveText(RELOADED_ALONE);
  await expect(lines(page)).toHaveText(["one", ""]);
  await expect.poll(() => countsOf(page)).toBe("2 lines · 3 characters · 1 word");
});

test.describe("on the server with the test bridge, which measures each slice", () => {
  test("no counting while keys come less than half a second apart, and no slice longer than a few milliseconds", async ({
    page,
  }) => {
    errors = await startWithBridge(page);
    await addBig(page);
    await openTab(page, BIG);
    await expect.poll(() => countsOf(page), { timeout: 30_000 }).toBe(BIG_COUNTS);
    const first = await slices(page);
    await clearSlices(page);
    await lines(page).first().click();
    await page.keyboard.press("Home");
    await watch(page);
    await page.keyboard.type("abcdefghij", { delay: 150 });
    await expect.poll(() => countsOf(page)).toBe("400,001 lines · 3,800,010 characters · 800,000 words");
    const { keys } = await seen(page);
    expect(keys).toHaveLength(10);
    // From the first key on, every slice came after a pause: at least
    // 480 ms after the last key before it. (The click and Home before the
    // keys have a pause and a count of their own, and on a busy machine a
    // key can come more than 500 ms after the one before.)
    const typing = (await slices(page)).filter((slice) => slice.start >= keys[0]);
    expect(typing.length).toBeGreaterThan(0);
    for (const slice of typing) {
      const before = keys.filter((key) => key <= slice.start);
      expect(slice.start - before[before.length - 1]).toBeGreaterThanOrEqual(480);
    }
    const gaps = keys.slice(1).map((key, i) => key - keys[i]);
    console.log(
      `[${test.info().project.name}] gaps between keys: ${gaps.map((gap) => gap.toFixed(0)).join(", ")} ms`,
    );
    const longest = Math.max(...first.map((slice) => slice.duration));
    console.log(
      `[${test.info().project.name}] 4 MB: first count ${first.length} slices, ${first
        .reduce((sum, slice) => sum + slice.duration, 0)
        .toFixed(1)} ms in all, the longest ${longest.toFixed(1)} ms; after typing ${typing.length} slice(s), the longest ${Math.max(...typing.map((slice) => slice.duration)).toFixed(1)} ms`,
    );
    // Several slices, none much past SLICE_MS (4 ms), with room for a
    // busy machine.
    expect(first.length).toBeGreaterThan(2);
    expect(longest).toBeLessThan(16);
  });

  test("a tab shown mid-count: its own counts at once, and the hidden tab's count stops", async ({
    page,
  }) => {
    errors = await startWithBridge(page);
    await addBig(page);
    await openTab(page, SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    await watch(page);
    await openAndMidCount(page, BIG, "previous tab");
    await expect(page.locator(".title-name")).toHaveAttribute("title", SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    // Well past what the big tab's count would take.
    await page.waitForTimeout(1000);
    // The small tab's count, from what it kept: one slice. None of the
    // big tab's.
    expect((await slices(page)).length).toBeLessThanOrEqual(1);
    const { seen: changes } = await seen(page);
    for (const change of changes)
      if (change.label === SMALL && change.counts !== "")
        expect(change.counts).toBe(SMALL_COUNTS);
    expect(changes.some(({ counts }) => counts === BIG_COUNTS)).toBe(false);
    // Shown again: counted again, from where it got to.
    await page.keyboard.press("Control+Tab");
    await expect.poll(() => countsOf(page), { timeout: 30_000 }).toBe(BIG_COUNTS);
  });

  test("a tab closed mid-count: the next tab's counts, and nothing more of the closed one's", async ({
    page,
  }) => {
    errors = await startWithBridge(page);
    await addBig(page);
    await openTab(page, SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    await watch(page);
    await openAndMidCount(page, BIG, "close");
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(page.locator(".title-name")).toHaveAttribute("title", SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    await page.waitForTimeout(1000);
    const { seen: changes } = await seen(page);
    expect(changes.some(({ counts }) => counts === BIG_COUNTS)).toBe(false);
    for (const change of changes)
      if (change.label === SMALL && change.counts !== "")
        expect(change.counts).toBe(SMALL_COUNTS);
  });

  test("the bar hidden mid-count: no more counting, and shown again, the counts", async ({
    page,
  }) => {
    errors = await startWithBridge(page);
    await addBig(page);
    await openTab(page, SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    await openAndMidCount(page, BIG, "hide bar");
    await expect(page.locator(".status-bar")).toHaveCount(0);
    // Typing with the bar hidden counts nothing either.
    await lines(page).first().click();
    await page.keyboard.type("abc");
    await page.waitForTimeout(1500);
    expect(await slices(page)).toEqual([]);
    await page.evaluate(async (url) => ((await import(url)) as Helpers).showBar(true), PAGE);
    await expect
      .poll(() => countsOf(page), { timeout: 30_000 })
      .toBe("400,001 lines · 3,800,003 characters · 800,000 words");
  });

  test("an edit mid-count drops the count: no old counts, and none until the pause after the edit", async ({
    page,
  }) => {
    errors = await startWithBridge(page);
    await addBig(page);
    await openTab(page, SMALL);
    await expect.poll(() => countsOf(page)).toBe(SMALL_COUNTS);
    await watch(page);
    await openAndMidCount(page, BIG, "edit");
    const edited = await page.evaluate(() => performance.now());
    await expect.poll(() => countsOf(page), { timeout: 30_000 }).toBe(BIG_EDITED);
    const { seen: changes } = await seen(page);
    expect(changes.some(({ counts }) => counts === BIG_COUNTS)).toBe(false);
    const work = await slices(page);
    expect(work.length).toBeGreaterThan(0);
    // The page's clock read just after the edit, so this is the least
    // the pause can have been.
    for (const slice of work) expect(slice.start).toBeGreaterThanOrEqual(edited + 450);
  });
});
