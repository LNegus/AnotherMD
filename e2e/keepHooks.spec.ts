import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import type * as Keep from "../src/keep.ts";
import { serverURL } from "../playwright.shared.ts";
import { copies, keeps as appKeeps } from "./appKeep.ts";
import { A, expectTabs, FILES, openTab, typeAtEnd } from "./appTabs.ts";
import { installRust, rust } from "./rust.ts";

// The keeper's hooks for the dev-only test bridge (src/keep.ts,
// `Keeper.observe` and `Keeper.setEnabled`, which the benchmarks use): an
// observer hears each keep's steps in order, and keeping turned off stops
// the waits after a pause but never what a close keeps. First through the
// editor harness on Playwright's clock, as e2e/keep.spec.ts drives the
// keeper, with each keep's read, reply and the observer's end held back in
// turn; then in the App, through `window.__mdTest`, which only the dev
// server in ANOTHERMD_BRIDGE_PORT installs (e2e/bridge.spec.ts).

const BRIDGE = serverURL("ANOTHERMD_BRIDGE_PORT");

/** The keeper and its tabs, in the page. */
interface HooksTest {
  keeper: Keep.Keeper;
  files: typeof Files;
  /** Each tab's text, which its `read()` gives. */
  texts: Map<number, string>;
  /** A tab's read held until its resolver is called. */
  heldReads: Map<number, () => void>;
  /** What each observer heard, by its name: the step, the tab, the edit, and its bytes or ok. */
  heard: Record<string, [string, number, number, number | boolean | null][]>;
  /** Each observer's stop, by its name. */
  stops: Record<string, () => void>;
}

declare global {
  interface Window {
    hooksTest: HooksTest;
  }
}

const INSTALLED = new Date("2026-11-11T09:00:00Z");
const STOPPED = new Date("2026-11-12T09:00:00Z");

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The keeper in the editor harness, on a stopped clock (e2e/keep.spec.ts). */
async function harness(page: Page) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, {});
  await page.clock.install({ time: INSTALLED });
  await page.clock.pauseAt(STOPPED);
  await page.goto("/e2e/harness.html");
  await page.evaluate(
    async ({ keepURL, filesURL }) => {
      const keep = (await import(/* @vite-ignore */ keepURL)) as typeof Keep;
      const files = (await import(/* @vite-ignore */ filesURL)) as typeof Files;
      window.hooksTest = {
        keeper: new keep.Keeper(),
        files,
        texts: new Map(),
        heldReads: new Map(),
        heard: {},
        stops: {},
      };
    },
    { keepURL: "/src/keep.ts", filesURL: "/src/files.ts" },
  );
}

/** A new untitled tab holding `text`, followed by the keeper. */
function tab(page: Page, text = "", modified = false) {
  return page.evaluate(
    async ({ text, modified }) => {
      const { files, keeper, texts, heldReads } = window.hooksTest;
      const { id } = await files.newFile();
      texts.set(id, text);
      keeper.add(id, {
        read: async () => {
          if (heldReads.has(id))
            await new Promise<void>((resolve) => heldReads.set(id, resolve));
          return texts.get(id) ?? "";
        },
        length: text.length,
        modified,
      });
      return id;
    },
    { text, modified },
  );
}

/** Type in tab `id`: its text becomes `text`. Returns the edit's number. */
function type(page: Page, id: number, text: string) {
  return page.evaluate(
    ({ id, text }) => {
      window.hooksTest.texts.set(id, text);
      return window.hooksTest.keeper.edited(id, text.length, true);
    },
    { id, text },
  );
}

/** Each keep Rust was sent: the tab, the edit, the text and the result. */
async function keeps(page: Page) {
  return (await rust(page)).keeps.map(({ openId, edit, text, result }) => [
    openId,
    edit,
    text,
    result,
  ]);
}

async function sent(page: Page, n: number) {
  await expect.poll(async () => (await rust(page)).keeps.length).toBe(n);
}

const settle = (page: Page) => page.waitForTimeout(100);

const busy = (page: Page, id: number) =>
  page.evaluate((id) => window.hooksTest.keeper.busy(id), id);

const setEnabled = (page: Page, on: boolean) =>
  page.evaluate((on) => window.hooksTest.keeper.setEnabled(on), on);

/** Start an observer called `name`, which records what it hears. */
function observe(page: Page, name: string) {
  return page.evaluate((name) => {
    const { keeper, heard, stops } = window.hooksTest;
    const steps: HooksTest["heard"][string] = (heard[name] = []);
    stops[name] = keeper.observe({
      begin: (id, edit) => steps.push(["begin", id, edit, null]),
      send: (id, edit, bytes) => steps.push(["send", id, edit, bytes]),
      end: (id, edit, ok) => steps.push(["end", id, edit, ok]),
    });
  }, name);
}

const heard = (page: Page, name: string) =>
  page.evaluate((name) => window.hooksTest.heard[name], name);

test.describe("the keeper's hooks", () => {
  test.beforeEach(({ page }) => harness(page));

  test("with keeping off, a pause keeps nothing, and on again each tab edited meanwhile is kept after its wait", async ({
    page,
  }) => {
    const a = await tab(page);
    await type(page, a, "one");
    // Halfway through A's wait.
    await page.clock.runFor(500);
    await setEnabled(page, false);
    expect(await busy(page, a)).toEqual({ waiting: false, writing: false });
    await type(page, a, "two");
    // Followed with unsaved text while off: no wait starts either.
    const b = await tab(page, "B, unsaved", true);
    expect(await busy(page, b)).toEqual({ waiting: false, writing: false });
    await page.clock.runFor(30_000);
    await settle(page);
    expect(await keeps(page)).toEqual([]);

    await setEnabled(page, true);
    expect(await busy(page, a)).toEqual({ waiting: true, writing: false });
    expect(await busy(page, b)).toEqual({ waiting: true, writing: false });
    await page.clock.runFor(999);
    await settle(page);
    expect(await keeps(page)).toEqual([]);
    await page.clock.runFor(1);
    await sent(page, 2);
    expect(await keeps(page)).toEqual([
      [a, 2, "two", "kept"],
      [b, 1, "B, unsaved", "kept"],
    ]);
    // On while on starts nothing: both are kept.
    await setEnabled(page, true);
    await page.clock.runFor(10_000);
    await settle(page);
    expect(await keeps(page)).toHaveLength(2);
  });

  test("keeping off while a write is on its way lets it end, and writes the tab again only once keeping is on", async ({
    page,
  }) => {
    const a = await tab(page);
    await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
    await type(page, a, "one");
    await page.clock.runFor(1000);
    await sent(page, 1);
    // Typed during the write, and its wait ended while it was on its way:
    // A would be written again once the write ends.
    await type(page, a, "two");
    await page.clock.runFor(1000);
    expect(await busy(page, a)).toEqual({ waiting: false, writing: true });
    await setEnabled(page, false);
    await page.evaluate(() => window.rustModel.release());
    await expect
      .poll(() => busy(page, a))
      .toEqual({ waiting: false, writing: false });
    await page.clock.runFor(30_000);
    await settle(page);
    expect(await keeps(page)).toEqual([[a, 1, "one", "kept"]]);

    await setEnabled(page, true);
    await page.clock.runFor(1000);
    await sent(page, 2);
    expect((await keeps(page))[1]).toEqual([a, 2, "two", "kept"]);
  });

  test("keeping off then on while a write is on its way writes the latest text once, after it", async ({
    page,
  }) => {
    const a = await tab(page);
    await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
    await type(page, a, "one");
    await page.clock.runFor(1000);
    await sent(page, 1);
    await type(page, a, "two");
    await setEnabled(page, false);
    await setEnabled(page, true);
    // Its wait ends while the first write is still on its way.
    await page.clock.runFor(1000);
    await settle(page);
    expect(await keeps(page)).toHaveLength(1);
    await page.evaluate(() => window.rustModel.release());
    await sent(page, 2);
    await page.clock.runFor(10_000);
    await settle(page);
    expect(await keeps(page)).toEqual([
      [a, 1, "one", "kept"],
      [a, 2, "two", "kept"],
    ]);
  });

  test("with keeping off, flush still keeps every unsaved tab, as a close does", async ({
    page,
  }) => {
    const a = await tab(page);
    const b = await tab(page);
    const saved = await tab(page);
    await setEnabled(page, false);
    await type(page, a, "A typed");
    await type(page, b, "B typed");
    const edit = await type(page, saved, "saved");
    await page.evaluate(
      ({ id, edit }) => window.hooksTest.keeper.saved(id, edit),
      { id: saved, edit },
    );
    const failures = await page.evaluate(async () =>
      (await window.hooksTest.keeper.flush()).map(({ id }) => id),
    );
    expect(failures).toEqual([]);
    expect(await keeps(page)).toEqual([
      [a, 1, "A typed", "kept"],
      [b, 1, "B typed", "kept"],
    ]);
  });

  test("an observer hears each keep's begin, send and end in order; one that sends nothing, or fails, ends not ok", async ({
    page,
  }) => {
    await observe(page, "one");
    const a = await tab(page);
    // Kept: its bytes are its UTF-8.
    await type(page, a, "café 😀");
    await page.clock.runFor(1000);
    await sent(page, 1);
    await expect
      .poll(() => heard(page, "one"))
      .toEqual([
        ["begin", a, 1, null],
        ["send", a, 1, 10],
        ["end", a, 1, true],
      ]);

    // Closed while its text is read: nothing is sent.
    const b = await tab(page);
    await page.evaluate((id) => window.hooksTest.heldReads.set(id, () => {}), b);
    await type(page, b, "closed while read");
    await page.clock.runFor(1000);
    await expect.poll(() => busy(page, b)).toEqual({ waiting: false, writing: true });
    await page.evaluate((id) => {
      const resolve = window.hooksTest.heldReads.get(id);
      window.hooksTest.keeper.remove(id);
      resolve?.();
    }, b);
    // Saved while its text is read: nothing is sent.
    const c = await tab(page);
    await page.evaluate((id) => window.hooksTest.heldReads.set(id, () => {}), c);
    const edit = await type(page, c, "saved while read");
    await page.clock.runFor(1000);
    await expect.poll(() => busy(page, c)).toEqual({ waiting: false, writing: true });
    await page.evaluate(
      ({ id, edit }) => {
        const resolve = window.hooksTest.heldReads.get(id);
        window.hooksTest.heldReads.delete(id);
        window.hooksTest.keeper.saved(id, edit);
        resolve?.();
      },
      { id: c, edit },
    );
    // Refused by Rust.
    await page.evaluate(() => (window.rustModel.failNextKeep = "disk full"));
    await type(page, a, "again");
    await page.clock.runFor(1000);
    await sent(page, 2);
    await expect
      .poll(async () => (await heard(page, "one")).slice(3))
      .toEqual([
        ["begin", b, 1, null],
        ["end", b, 1, false],
        ["begin", c, 1, null],
        ["end", c, 1, false],
        ["begin", a, 2, null],
        ["send", a, 2, 5],
        ["end", a, 2, false],
      ]);
    expect(await keeps(page)).toEqual([
      [a, 1, "café 😀", "kept"],
      [a, 2, "again", expect.stringContaining("disk full")],
    ]);
  });

  test("an observer stopped while a keep is on its way hears that keep end, and nothing after; the next hears only its own keeps", async ({
    page,
  }) => {
    await observe(page, "first");
    const a = await tab(page);
    await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
    await type(page, a, "one");
    await page.clock.runFor(1000);
    await sent(page, 1);
    await expect
      .poll(() => heard(page, "first"))
      .toEqual([
        ["begin", a, 1, null],
        ["send", a, 1, 3],
      ]);
    // Stopped, and another started, before Rust's reply.
    await page.evaluate(() => window.hooksTest.stops.first());
    await observe(page, "second");
    await page.evaluate(() => window.rustModel.release());
    await expect
      .poll(async () => (await heard(page, "first")).length)
      .toBe(3);
    expect((await heard(page, "first"))[2]).toEqual(["end", a, 1, true]);
    await type(page, a, "two");
    await page.clock.runFor(1000);
    await sent(page, 2);
    await expect
      .poll(() => heard(page, "second"))
      .toEqual([
        ["begin", a, 2, null],
        ["send", a, 2, 3],
        ["end", a, 2, true],
      ]);
    expect(await heard(page, "first")).toHaveLength(3);
    // Stopping an observer that another has replaced leaves the other.
    await page.evaluate(() => window.hooksTest.stops.first());
    await type(page, a, "three");
    await page.clock.runFor(1000);
    await sent(page, 3);
    await expect
      .poll(async () => (await heard(page, "second")).length)
      .toBe(6);
  });
});

test.describe("in the App, through the test bridge", () => {
  test.beforeEach(async ({ page }) => {
    // As e2e/appTabs.ts's start(), on the server with the bridge.
    errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await installRust(page, { ...FILES }, [], null, null, {
      kept: [],
      restarts: true,
    });
    await page.goto(`${BRIDGE}/`);
    await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
    await page.waitForFunction(() => window.rustModel.listeners > 0);
    await page.waitForFunction(() => window.__mdTest !== undefined);
    expect(await page.evaluate(() => window.__mdTest!.keeping)).toBe(true);
  });

  test("keeping off keeps nothing after a pause, and closing the window keeps the tab's text all the same", async ({
    page,
  }) => {
    await openTab(page, A);
    await typeAtEnd(page, "!");
    await page.evaluate(() => window.__mdTest!.setKeeping(false));
    await typeAtEnd(page, "?");
    await expectTabs(page, ["[A.md •]"]);
    // Well past the 1 s pause.
    await page.waitForTimeout(2500);
    expect(await appKeeps(page)).toEqual([]);

    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect(await copies(page)).toEqual([{ path: A, text: "Original A!?\n" }]);
  });

  test("keeping on again keeps the tab's text after its pause, and the bridge records the keep", async ({
    page,
  }) => {
    await openTab(page, A);
    await page.evaluate(() => {
      window.__mdTest!.setKeeping(false);
      window.__mdTest!.startKeeps();
    });
    await typeAtEnd(page, "!");
    await page.waitForTimeout(2500);
    expect(await appKeeps(page)).toEqual([]);
    const begun = page.evaluate(() => window.__mdTest!.nextKeep());
    await page.evaluate(() => window.__mdTest!.setKeeping(true));
    const { edit } = await begun;
    const samples = await page.evaluate(() => window.__mdTest!.stopKeeps());
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ edit, ok: true, bytes: 12 });
    expect(samples[0].ended).toBeGreaterThanOrEqual(samples[0].sending);
    expect(samples[0].sending).toBeGreaterThanOrEqual(samples[0].begun);
    expect(await appKeeps(page)).toEqual([
      { id: samples[0].id, text: "Original A!\n", result: "kept" },
    ]);
  });
});
