import { expect, type Page, test } from "@playwright/test";
import type * as Watch from "../src/watch.ts";

// When the open tabs' files are checked for outside changes
// (src/watch.ts), through the editor harness (e2e/harness.html), on
// Playwright's clock, with a fake check in place of Rust's `checkFiles`.
// Each check takes the next reply the test has scripted: changes found, a
// failure, or a hold, which the test ends when it likes. The window's focus
// and the page's visibility are the DOM's events, dispatched in the page:
// the OS's focus can't be driven from Playwright.

/** A scripted reply: changes found, a failure, a throw, or a hold. */
type Reply = Watch.FileChange[] | "fail" | "throw" | "hold";

/** The watcher and its fake check, in the page. */
interface WatchTest {
  watch: typeof Watch;
  watcher: Watch.Watcher;
  /** The replies the next checks give, in order; then `[]` each. */
  script: Reply[];
  /** The time each check began, by the page's clock. */
  calls: number[];
  /** How many checks are running now, and the most that ever were. */
  running: number;
  mostRunning: number;
  /** The checks held, by call number, until the test ends them. */
  held: Map<
    number,
    { resolve: (changes: Watch.FileChange[]) => void; reject: (error: Error) => void }
  >;
  /** Each change the listener heard of, and when, in order. */
  heard: (Watch.FileChange & { at: number })[];
  /** Each error `onError` heard of. */
  errors: string[];
  /** What the page says its visibility is. */
  visibility: DocumentVisibilityState;
  /** Called by the listener for each change, after it records it. */
  onChange: ((change: Watch.FileChange) => void) | null;
}

declare global {
  interface Window {
    watchTest: WatchTest;
  }
}

/** When the clock is installed, running, and the time it is stopped at. */
const INSTALLED = new Date("2026-11-12T09:00:00Z");
const STOPPED = new Date("2026-11-13T09:00:00Z");
const T0 = STOPPED.getTime();

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // As e2e/keep.spec.ts: the clock is stopped before the page loads, so the
  // page starts at `STOPPED`, and time moves only as the tests move it.
  await page.clock.install({ time: INSTALLED });
  await page.clock.pauseAt(STOPPED);
  await page.goto("/e2e/harness.html");
  await page.evaluate(async (url) => {
    const watch = (await import(/* @vite-ignore */ url)) as typeof Watch;
    const t = {
      watch,
      script: [],
      calls: [],
      running: 0,
      mostRunning: 0,
      held: new Map(),
      heard: [],
      errors: [],
      visibility: "visible",
      onChange: null,
    } as unknown as WatchTest;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => t.visibility,
    });
    t.watcher = new watch.Watcher({
      check: () => {
        const call = t.calls.push(Date.now());
        const reply = t.script.shift() ?? [];
        if (reply === "throw") throw new Error(`check ${call} threw`);
        t.running += 1;
        t.mostRunning = Math.max(t.mostRunning, t.running);
        const done = <T,>(value: T) => {
          t.running -= 1;
          return value;
        };
        if (reply === "fail")
          return Promise.reject(new Error(`check ${call} failed`)).catch(
            (error: unknown) => {
              done(null);
              throw error;
            },
          );
        if (reply === "hold")
          return new Promise<Watch.FileChange[]>((resolve, reject) =>
            t.held.set(call, { resolve, reject }),
          ).then(done, (error: unknown) => {
            done(null);
            throw error;
          });
        return Promise.resolve(done(reply));
      },
      listener: (change) => {
        t.heard.push({ ...change, at: Date.now() });
        t.onChange?.(change);
      },
      onError: (error) => t.errors.push(String(error)),
    });
    window.watchTest = t;
  }, "/src/watch.ts");
});

/** Script the replies of the next checks. */
const script = (page: Page, ...replies: Reply[]) =>
  page.evaluate((replies) => window.watchTest.script.push(...replies), replies);

/** When each check so far began, in ms after the clock was stopped. */
const calls = (page: Page) =>
  page.evaluate((t0) => window.watchTest.calls.map((at) => at - t0), T0);

/** Wait until `n` checks have begun. */
const called = (page: Page, n: number) =>
  expect.poll(async () => (await calls(page)).length).toBe(n);

/** Let the page's promises settle; the clock doesn't move. */
const settle = (page: Page) => page.waitForTimeout(50);

/** End held check number `call` with `changes`, or fail it. */
const release = (page: Page, call: number, changes: Watch.FileChange[] | "fail" = []) =>
  page.evaluate(
    ({ call, changes }) => {
      const held = window.watchTest.held.get(call);
      if (!held) throw new Error(`check ${call} isn't held`);
      window.watchTest.held.delete(call);
      if (changes === "fail") held.reject(new Error(`check ${call} failed`));
      else held.resolve(changes);
    },
    { call, changes },
  );

const start = (page: Page) => page.evaluate(() => window.watchTest.watcher.start());
const pause = (page: Page) => page.evaluate(() => window.watchTest.watcher.pause());
const resume = (page: Page) => page.evaluate(() => window.watchTest.watcher.resume());
const stop = (page: Page) => page.evaluate(() => window.watchTest.watcher.stop());
/** What the watcher says of the checks: `busy()`, `sent()`, `unheard(since)`. */
const out = (page: Page, since: number) =>
  page.evaluate((since) => {
    const { watcher } = window.watchTest;
    return {
      busy: watcher.busy(),
      sent: watcher.sent(),
      unheard: watcher.unheard(since),
    };
  }, since);

/** The window gains focus, as the browser tells the page. */
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));

/** The page is hidden or shown again, as the browser tells it. */
const visibility = (page: Page, state: DocumentVisibilityState) =>
  page.evaluate((state) => {
    window.watchTest.visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

const heard = (page: Page) =>
  page.evaluate((t0) => window.watchTest.heard.map(({ at, ...c }) => ({ ...c, at: at - t0 })), T0);

const heardChanges = async (page: Page) =>
  (await heard(page)).map(({ id, disk }) => ({ id, disk }));

const most = (page: Page) => page.evaluate(() => window.watchTest.mostRunning);

test("checks once at the start, then once per interval, timed from the end of each check", async ({
  page,
}) => {
  expect(await page.evaluate(() => window.watchTest.watch.INTERVAL_MS)).toBe(2000);
  await settle(page);
  expect(await calls(page)).toEqual([]);
  await start(page);
  await called(page, 1);
  await page.clock.runFor(1999);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
  await page.clock.runFor(1);
  await called(page, 2);
  for (let n = 3; n <= 6; n++) {
    await page.clock.runFor(2000);
    await called(page, n);
  }
  expect(await calls(page)).toEqual([0, 2000, 4000, 6000, 8000, 10000]);
  // A second start changes nothing.
  await start(page);
  await settle(page);
  expect(await calls(page)).toHaveLength(6);
  expect(await most(page)).toBe(1);
});

test("checks at once when the window gains focus, and when the page becomes visible again, and times the next from there", async ({
  page,
}) => {
  await start(page);
  await called(page, 1);
  await page.clock.runFor(500);
  await focus(page);
  await called(page, 2);
  // The next is an interval after that one ended, not after the first.
  await page.clock.runFor(1999);
  await settle(page);
  expect(await calls(page)).toEqual([0, 500]);
  await page.clock.runFor(1);
  await called(page, 3);
  expect(await calls(page)).toEqual([0, 500, 2500]);

  // Hidden: nothing. Shown again: a check at once.
  await page.clock.runFor(300);
  await visibility(page, "hidden");
  await settle(page);
  expect(await calls(page)).toHaveLength(3);
  await page.clock.runFor(300);
  await visibility(page, "visible");
  await called(page, 4);
  expect(await calls(page)).toEqual([0, 500, 2500, 3100]);

  // An element in the page taking the focus isn't the window gaining it.
  await page.evaluate(() => {
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    input.blur();
    input.focus();
  });
  await settle(page);
  expect(await calls(page)).toHaveLength(4);
  // Nor is a focus event dispatched at an element, caught on its way.
  await page.evaluate(() =>
    document.querySelector("input")?.dispatchEvent(new FocusEvent("focus")),
  );
  await settle(page);
  expect(await calls(page)).toHaveLength(4);
  expect(await most(page)).toBe(1);
});

test("a check held up delays the next one, and no two ever overlap", async ({
  page,
}) => {
  await script(page, "hold");
  await start(page);
  await called(page, 1);
  expect(await page.evaluate(() => window.watchTest.watcher.busy())).toBe(true);
  // Long past the interval: still the one check.
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
  await release(page, 1, [{ id: 1, disk: "changed" }]);
  await settle(page);
  expect(await heardChanges(page)).toEqual([{ id: 1, disk: "changed" }]);
  expect(await page.evaluate(() => window.watchTest.watcher.busy())).toBe(false);
  // The next, an interval after it ended.
  await page.clock.runFor(1999);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
  await script(page, "hold");
  await page.clock.runFor(1);
  await called(page, 2);
  expect(await calls(page)).toEqual([0, 12_000]);
  // A slow one again: nothing piles up behind it.
  await page.clock.runFor(7_000);
  await settle(page);
  expect(await calls(page)).toHaveLength(2);
  await release(page, 2);
  await page.clock.runFor(2000);
  await called(page, 3);
  expect(await calls(page)).toEqual([0, 12_000, 21_000]);
  expect(await most(page)).toBe(1);
});

test("a focus or a page shown during a check gives exactly one more check, straight after it", async ({
  page,
}) => {
  await script(page, "hold");
  await start(page);
  await called(page, 1);
  await page.clock.runFor(300);
  await focus(page);
  await focus(page);
  await visibility(page, "hidden");
  await visibility(page, "visible");
  await focus(page);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
  await page.clock.runFor(700);
  await script(page, "hold");
  await release(page, 1);
  await called(page, 2);
  expect(await calls(page)).toEqual([0, 1000]);
  // That one ends: the next is an interval on, no other in between.
  await release(page, 2);
  await settle(page);
  expect(await calls(page)).toHaveLength(2);
  await page.clock.runFor(1999);
  await settle(page);
  expect(await calls(page)).toHaveLength(2);
  await page.clock.runFor(1);
  await called(page, 3);
  expect(await calls(page)).toEqual([0, 1000, 3000]);
  expect(await most(page)).toBe(1);
});

test("a failed check finds nothing, is tried again at the next tick, and is reported once until a check succeeds", async ({
  page,
}) => {
  await script(page, "fail", "throw", "fail", [{ id: 3, disk: "gone" }], "fail");
  await start(page);
  await called(page, 1);
  await settle(page);
  expect(await page.evaluate(() => window.watchTest.errors)).toEqual([
    "Error: check 1 failed",
  ]);
  // Retried at the next tick, as after a success; a check that throws
  // rather than rejecting is a failure too.
  for (let n = 2; n <= 5; n++) {
    await page.clock.runFor(2000);
    await called(page, n);
  }
  await settle(page);
  expect(await calls(page)).toEqual([0, 2000, 4000, 6000, 8000]);
  expect(await heardChanges(page)).toEqual([{ id: 3, disk: "gone" }]);
  // Said once for the first three, and once again after the success.
  expect(await page.evaluate(() => window.watchTest.errors)).toEqual([
    "Error: check 1 failed",
    "Error: check 5 failed",
  ]);
  // A held check that fails is retried an interval after it failed.
  await script(page, "hold");
  await page.clock.runFor(2000);
  await called(page, 6);
  await page.clock.runFor(5000);
  await release(page, 6, "fail");
  await settle(page);
  await page.clock.runFor(2000);
  await called(page, 7);
  expect((await calls(page)).slice(5)).toEqual([10_000, 17_000]);
  expect(await page.evaluate(() => window.watchTest.errors)).toHaveLength(2);
});

test("each change goes to the listener, in the order the check gave them, check after check", async ({
  page,
}) => {
  const first: Watch.FileChange[] = [
    { id: 4, disk: "changed" },
    { id: 1, disk: "gone" },
    { id: 7, disk: "unchanged" },
    { id: 2, disk: "changed" },
  ];
  const second: Watch.FileChange[] = [
    { id: 1, disk: "unchanged" },
    { id: 4, disk: "gone" },
  ];
  await script(page, first, [], second);
  await start(page);
  await called(page, 1);
  await settle(page);
  expect(await heardChanges(page)).toEqual(first);
  await page.clock.runFor(4000);
  await called(page, 3);
  await settle(page);
  expect(await heard(page)).toEqual([
    ...first.map((c) => ({ ...c, at: 0 })),
    ...second.map((c) => ({ ...c, at: 4000 })),
  ]);

  // A listener that throws: the rest still reach it, the error reaches the
  // page, and checking goes on.
  await page.evaluate(() => {
    window.watchTest.onChange = (change) => {
      if (change.id === 9) throw new Error("the listener failed on 9");
    };
  });
  await script(page, [
    { id: 8, disk: "changed" },
    { id: 9, disk: "changed" },
    { id: 10, disk: "gone" },
  ]);
  await page.clock.runFor(2000);
  await called(page, 4);
  await settle(page);
  expect((await heardChanges(page)).slice(6)).toEqual([
    { id: 8, disk: "changed" },
    { id: 9, disk: "changed" },
    { id: 10, disk: "gone" },
  ]);
  expect(errors).toEqual(["the listener failed on 9"]);
  errors = [];
  await page.clock.runFor(2000);
  await called(page, 5);
});

test("no checks between pause and resume, and a focus while paused checks at the resume", async ({
  page,
}) => {
  await start(page);
  await called(page, 1);
  await pause(page);
  await page.clock.runFor(10_000);
  await focus(page);
  await visibility(page, "visible");
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
  // Asked for while paused: once, at the resume.
  await resume(page);
  await called(page, 2);
  expect(await calls(page)).toEqual([0, 20_000]);
  await page.clock.runFor(2000);
  await called(page, 3);

  // Nothing asked for while paused: the next is an interval after the
  // resume.
  await page.clock.runFor(500);
  await pause(page);
  await page.clock.runFor(5000);
  await resume(page);
  await settle(page);
  expect(await calls(page)).toHaveLength(3);
  await page.clock.runFor(1999);
  await settle(page);
  expect(await calls(page)).toHaveLength(3);
  await page.clock.runFor(1);
  await called(page, 4);
  expect(await calls(page)).toEqual([0, 20_000, 22_000, 29_500]);
  // A resume when not paused, and a second pause, change nothing.
  await resume(page);
  await pause(page);
  await pause(page);
  await page.clock.runFor(6000);
  await resume(page);
  await page.clock.runFor(2000);
  await called(page, 5);
  expect(await most(page)).toBe(1);
});

test("a check running at the pause ends, and its changes go to the listener as they come, paused or not, but no check follows until the resume", async ({
  page,
}) => {
  await script(page, "hold");
  await start(page);
  await called(page, 1);
  await pause(page);
  await release(page, 1, [
    { id: 1, disk: "changed" },
    { id: 2, disk: "gone" },
  ]);
  await settle(page);
  // Not held back: a file found gone leaves its tab's text nowhere else.
  expect(await heard(page)).toEqual([
    { id: 1, disk: "changed", at: 0 },
    { id: 2, disk: "gone", at: 0 },
  ]);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await heard(page)).toHaveLength(2);
  expect(await calls(page)).toEqual([0]);
  await script(page, [{ id: 1, disk: "unchanged" }]);
  await focus(page);
  await resume(page);
  await called(page, 2);
  await settle(page);
  expect(await heardChanges(page)).toEqual([
    { id: 1, disk: "changed" },
    { id: 2, disk: "gone" },
    { id: 1, disk: "unchanged" },
  ]);

  // A focus during a check, then a pause: the check it asked for waits
  // for the resume.
  await script(page, "hold");
  await page.clock.runFor(2000);
  await called(page, 3);
  await focus(page);
  await pause(page);
  await release(page, 3);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await calls(page)).toHaveLength(3);
  await resume(page);
  await called(page, 4);
  expect((await calls(page)).slice(2)).toEqual([12_000, 22_000]);

  // Resumed while the check from before the pause is still running: its
  // changes go to the listener when it ends, and a focus while paused
  // gives one check straight after it.
  await script(page, "hold");
  await page.clock.runFor(2000);
  await called(page, 5);
  await pause(page);
  await focus(page);
  await resume(page);
  await settle(page);
  expect(await calls(page)).toHaveLength(5);
  await release(page, 5, [{ id: 6, disk: "changed" }]);
  await called(page, 6);
  await settle(page);
  expect((await heardChanges(page)).slice(-1)).toEqual([{ id: 6, disk: "changed" }]);
  expect(await most(page)).toBe(1);
});

test("no check after stop, even with one running at the time, whose changes are dropped", async ({
  page,
}) => {
  await start(page);
  await called(page, 1);
  await stop(page);
  await page.clock.runFor(10_000);
  await focus(page);
  await visibility(page, "visible");
  await page.evaluate(() => {
    window.watchTest.watcher.checkNow();
    window.watchTest.watcher.resume();
    window.watchTest.watcher.start();
  });
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await calls(page)).toEqual([0]);
});

test("stopped during a check, with a focus or a pause behind it: its changes are dropped and no check follows; stopped after it ended paused, no check follows either", async ({
  page,
}) => {
  for (const [kind, before] of [
    ["changes", "focus"],
    ["failure", "focus"],
    ["changes", "pause"],
    ["changes", "pause, then the check ends"],
  ] as const) {
    await page.reload();
    await page.evaluate(async (url) => {
      const watch = (await import(/* @vite-ignore */ url)) as typeof Watch;
      const t = {
        calls: 0,
        heard: [] as Watch.FileChange[],
        errors: [] as string[],
        release: null as null | ((ok: boolean) => void),
      };
      const watcher = new watch.Watcher({
        check: () => {
          t.calls += 1;
          return new Promise((resolve, reject) => {
            t.release = (ok) =>
              ok ? resolve([{ id: 1, disk: "changed" }]) : reject(new Error("failed"));
          });
        },
        listener: (change) => t.heard.push(change),
        onError: (error) => t.errors.push(String(error)),
      });
      Object.assign(window, { stopTest: { t, watcher } });
      watcher.start();
    }, "/src/watch.ts");
    type StopTest = {
      t: { calls: number; heard: unknown[]; errors: string[]; release: (ok: boolean) => void };
      watcher: Watch.Watcher;
    };
    const end = (ok: boolean) =>
      page.evaluate((ok) => {
        (window as unknown as { stopTest: StopTest }).stopTest.t.release(ok);
      }, ok);
    await page.evaluate((before) => {
      const { watcher } = (window as unknown as { stopTest: StopTest }).stopTest;
      if (before === "focus") window.dispatchEvent(new FocusEvent("focus"));
      else watcher.pause();
    }, before);
    if (before === "pause, then the check ends") {
      await end(true);
      await settle(page);
    }
    await page.evaluate(() => {
      const { watcher } = (window as unknown as { stopTest: StopTest }).stopTest;
      watcher.stop();
      // Nothing more is given, and no check starts.
      watcher.resume();
    });
    if (before !== "pause, then the check ends") await end(kind === "changes");
    await page.clock.runFor(10_000);
    await settle(page);
    expect(
      await page.evaluate(() => {
        const { t } = (window as unknown as { stopTest: StopTest }).stopTest;
        return { calls: t.calls, heard: t.heard, errors: t.errors };
      }),
      `${kind} after a ${before} and stop`,
    ).toEqual({
      calls: 1,
      // What a check that ended before the stop found was given as it came.
      heard:
        before === "pause, then the check ends"
          ? [{ id: 1, disk: "changed" }]
          : [],
      errors: [],
    });
  }
});

test("busy, sent and unheard say whether a check that could tell of a file is still out, or failed", async ({
  page,
}) => {
  // Before the start: nothing sent, nothing out.
  expect(await out(page, 0)).toEqual({ busy: false, sent: 0, unheard: false });
  await script(page, "hold");
  await start(page);
  await called(page, 1);
  // The first check is out: unheard by one who knew the file before it
  // started, not by one who has learnt of the file since.
  expect(await out(page, 0)).toEqual({ busy: true, sent: 1, unheard: true });
  expect((await out(page, 1)).unheard).toBe(false);
  // Paused, it is out still, and nothing waits for it.
  await pause(page);
  expect(await out(page, 0)).toEqual({ busy: true, sent: 1, unheard: true });
  await release(page, 1, [{ id: 1, disk: "gone" }]);
  await settle(page);
  expect(await out(page, 0)).toEqual({ busy: false, sent: 1, unheard: false });
  expect(await heardChanges(page)).toEqual([{ id: 1, disk: "gone" }]);

  // A check that fails has told nothing: unheard until one succeeds.
  await script(page, "fail");
  await resume(page);
  await page.clock.runFor(2000);
  await called(page, 2);
  await settle(page);
  expect(await out(page, 1)).toEqual({ busy: false, sent: 2, unheard: true });
  expect((await out(page, 2)).unheard).toBe(false);
  await page.clock.runFor(2000);
  await called(page, 3);
  await settle(page);
  expect(await out(page, 1)).toEqual({ busy: false, sent: 3, unheard: false });

  // A check that never answers stays out, and no other starts.
  await script(page, "hold");
  await page.clock.runFor(2000);
  await called(page, 4);
  await focus(page);
  await page.clock.runFor(60_000);
  await settle(page);
  expect(await out(page, 3)).toEqual({ busy: true, sent: 4, unheard: true });
  expect(await calls(page)).toHaveLength(4);
  expect(await most(page)).toBe(1);
});

test("the listener can pause, stop or ask for a check while it hears of changes", async ({
  page,
}) => {
  // Asking for a check while hearing of a change: one follows, after the
  // rest of the changes, never alongside.
  await page.evaluate(() => {
    window.watchTest.onChange = (change) => {
      if (change.id === 1) window.watchTest.watcher.checkNow();
    };
  });
  await script(page, [
    { id: 1, disk: "changed" },
    { id: 2, disk: "changed" },
  ]);
  await start(page);
  await called(page, 2);
  await settle(page);
  expect(await calls(page)).toEqual([0, 0]);
  expect(await heardChanges(page)).toEqual([
    { id: 1, disk: "changed" },
    { id: 2, disk: "changed" },
  ]);
  await page.clock.runFor(2000);
  await called(page, 3);
  expect(await most(page)).toBe(1);

  // Pausing while hearing of one: the rest are still given, and no check
  // follows until the resume.
  await page.evaluate(() => {
    window.watchTest.onChange = (change) => {
      if (change.id === 3) window.watchTest.watcher.pause();
    };
  });
  await script(page, [
    { id: 3, disk: "gone" },
    { id: 4, disk: "gone" },
    { id: 5, disk: "gone" },
  ]);
  await page.clock.runFor(2000);
  await called(page, 4);
  await page.clock.runFor(10_000);
  await settle(page);
  expect((await heardChanges(page)).slice(2)).toEqual([
    { id: 3, disk: "gone" },
    { id: 4, disk: "gone" },
    { id: 5, disk: "gone" },
  ]);
  expect(await calls(page)).toHaveLength(4);
  await page.evaluate(() => (window.watchTest.onChange = null));
  await resume(page);
  await settle(page);
  expect(await heardChanges(page)).toHaveLength(5);
  await page.clock.runFor(2000);
  await called(page, 5);

  // Stopping while hearing of one: the rest are dropped, and no check
  // follows.
  await page.evaluate(() => {
    window.watchTest.onChange = (change) => {
      if (change.id === 6) window.watchTest.watcher.stop();
    };
  });
  await script(page, [
    { id: 6, disk: "changed" },
    { id: 7, disk: "changed" },
  ]);
  await page.clock.runFor(2000);
  await called(page, 6);
  await page.clock.runFor(10_000);
  await settle(page);
  expect((await heardChanges(page)).slice(5)).toEqual([{ id: 6, disk: "changed" }]);
  expect(await calls(page)).toHaveLength(6);
  expect(await most(page)).toBe(1);
});
