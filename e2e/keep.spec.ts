import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import type * as Keep from "../src/keep.ts";
import { installRust, rust } from "./rust.ts";

// When each tab's unsaved text is kept (src/keep.ts), through the editor
// harness (e2e/harness.html), on Playwright's clock, against the model of
// the Rust commands (e2e/rust.ts). The tabs here are text in the page, not
// editors: the keeper only asks a tab for its text, and the App hooks it to
// its tabs (e2e/keepTyping.spec.ts). The clock drives each tab's wait; the
// encoding between waits runs in real time.

/** The keeper and its tabs, in the page. */
interface KeepTest {
  keeper: Keep.Keeper;
  keep: typeof Keep;
  files: typeof Files;
  /** Each tab's text, which its `read()` gives. */
  texts: Map<number, string | string[]>;
  /** Each failure `onError` heard of: the tab, and the error. */
  errors: [number, string][];
  /** A tab's read held until its resolver is called. */
  heldReads: Map<number, () => void>;
}

declare global {
  interface Window {
    keepTest: KeepTest;
  }
}

const FILES = { "/fake/A.md": "A\n" };

/** When the clock is installed, running, and the time it is stopped at. */
const INSTALLED = new Date("2026-11-11T09:00:00Z");
const STOPPED = new Date("2026-11-12T09:00:00Z");

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES });
  // Time moves only as the tests move it. The clock is stopped before the
  // page loads, so the page starts at `STOPPED` however long loading it
  // takes: a clock left running through the load can't be stopped at a
  // time the load has already passed. `STOPPED` is a day on, since the
  // clock runs between these two calls and can't be stopped in its past.
  await page.clock.install({ time: INSTALLED });
  await page.clock.pauseAt(STOPPED);
  await page.goto("/e2e/harness.html");
  await page.evaluate(
    async ({ keepURL, filesURL }) => {
      const keep = (await import(/* @vite-ignore */ keepURL)) as typeof Keep;
      const files = (await import(/* @vite-ignore */ filesURL)) as typeof Files;
      const test: KeepTest = {
        keep,
        files,
        texts: new Map(),
        errors: [],
        heldReads: new Map(),
        keeper: new keep.Keeper({
          onError: (id, error) => test.errors.push([id, String(error)]),
        }),
      };
      window.keepTest = test;
    },
    { keepURL: "/src/keep.ts", filesURL: "/src/files.ts" },
  );
});

/**
 * A new tab: an untitled document Rust has added, holding `text`, which
 * the keeper follows. `modified` and `kept` as `Keeper.add` takes them.
 */
function tab(page: Page, text = "", modified = false, kept = false) {
  return page.evaluate(
    async ({ text, modified, kept }) => {
      const { files, keeper, texts, heldReads } = window.keepTest;
      const { id } = await files.newFile();
      texts.set(id, text);
      keeper.add(id, {
        read: async () => {
          const held = heldReads.get(id);
          if (held) await new Promise<void>((resolve) => heldReads.set(id, resolve));
          return texts.get(id) ?? "";
        },
        length: text.length,
        modified,
        kept,
      });
      return id;
    },
    { text, modified, kept },
  );
}

/** Type in tab `id`: its text becomes `text`. Returns the edit's number. */
function type(page: Page, id: number, text: string, modified = true) {
  return page.evaluate(
    ({ id, text, modified }) => {
      window.keepTest.texts.set(id, text);
      return window.keepTest.keeper.edited(id, text.length, modified);
    },
    { id, text, modified },
  );
}

/** Each keep Rust was sent: the tab, the edit, the text and the result. */
async function keeps(page: Page) {
  return (await rust(page)).keeps.map(({ openId, edit, text, result }) => ({
    id: openId,
    edit,
    text,
    result,
  }));
}

/**
 * Wait until Rust has been sent `n` keeps. Only their number is read from
 * the page: the model whole has every kept text in it, twice, which is
 * 10 MiB to bring over at each look once the large document is kept.
 */
async function sent(page: Page, n: number) {
  await expect
    .poll(() => page.evaluate(() => window.rustModel.keeps.length))
    .toBe(n);
}

/** Let real time pass, for a write the clock started to finish, if it would. */
const settle = (page: Page) => page.waitForTimeout(100);

const busy = (page: Page, id: number) =>
  page.evaluate((id) => window.keepTest.keeper.busy(id), id);

test("the page's clock is stopped at the same time however long the page takes to load", async ({
  page,
}) => {
  const now = () => page.evaluate(() => Date.now());
  expect(await now()).toBe(STOPPED.getTime());
  // A load that takes longer than any margin between two fixed times.
  await page.route("**/e2e/harness.html", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto("/e2e/harness.html");
  await page.unroute("**/e2e/harness.html");
  expect(await now()).toBe(STOPPED.getTime());
  await page.evaluate(() => {
    setTimeout(() => ((window as unknown as { fired: boolean }).fired = true), 1000);
  });
  await settle(page);
  await page.clock.runFor(999);
  expect(await page.evaluate(() => "fired" in window)).toBe(false);
  await page.clock.runFor(1);
  expect(await page.evaluate(() => "fired" in window)).toBe(true);
  expect(await now()).toBe(STOPPED.getTime() + 1000);
});

test("the wait is 1 s for a small document, and 1 s per MiB for a large one", async ({
  page,
}) => {
  const delays = await page.evaluate(() => {
    const { delay } = window.keepTest.keep;
    const MiB = 1024 * 1024;
    return [0, 10, MiB, 2.5 * MiB, 5 * MiB].map(delay);
  });
  expect(delays).toEqual([1000, 1000, 1000, 2500, 5000]);

  const small = await tab(page, "A\n");
  expect(await type(page, small, "A typed\n")).toBe(1);
  await page.clock.runFor(999);
  await settle(page);
  expect(await keeps(page)).toEqual([]);
  expect(await busy(page, small)).toEqual({ waiting: true, writing: false });
  await page.clock.runFor(1);
  await sent(page, 1);
  expect(await keeps(page)).toEqual([
    { id: small, edit: 1, text: "A typed\n", result: "kept" },
  ]);

  // The 5 MB document, in the page: 5 MiB of text, typed in.
  const large = await tab(page);
  await page.evaluate((id) => {
    const MiB = 1024 * 1024;
    const text = "Line of the large document, \u00e9.\r\n"
      .repeat(Math.ceil((5 * MiB) / 31))
      .slice(0, 5 * MiB);
    window.keepTest.texts.set(id, text);
    window.keepTest.keeper.edited(id, text.length, true);
  }, large);
  await page.clock.runFor(4999);
  await settle(page);
  expect(await keeps(page)).toHaveLength(1);
  await page.clock.runFor(1);
  await sent(page, 2);
  // Every byte, as the model decoded it.
  expect(
    await page.evaluate((id) => {
      const keep = window.rustModel.keeps[1];
      return [keep.openId === id, keep.text === window.keepTest.texts.get(id)];
    }, large),
  ).toEqual([true, true]);
});

test("a tab is written once per pause, not once per keystroke", async ({
  page,
}) => {
  const id = await tab(page, "");
  let text = "";
  for (let i = 1; i <= 10; i += 1) {
    text += `${i} `;
    expect(await type(page, id, text)).toBe(i);
    await page.clock.runFor(300);
  }
  await settle(page);
  expect(await keeps(page)).toEqual([]);
  await page.clock.runFor(700);
  await sent(page, 1);
  // A pause with no edit writes nothing more.
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toEqual([
    { id, edit: 10, text, result: "kept" },
  ]);
  // The next pause writes the next text.
  await type(page, id, `${text}more`);
  await page.clock.runFor(1000);
  await sent(page, 2);
  expect((await keeps(page))[1]).toMatchObject({ edit: 11, text: `${text}more` });
});

test("a tab has one write on its way at a time, and the next sends its latest text", async ({
  page,
}) => {
  const a = await tab(page);
  const b = await tab(page);
  // A's first write: its reply held.
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  await type(page, a, "one");
  await page.clock.runFor(1000);
  await sent(page, 1);
  // Edits during the write, and two waits ending while it is on its way.
  await type(page, a, "two");
  await page.clock.runFor(1000);
  await type(page, a, "three");
  await page.clock.runFor(1000);
  // Another tab's write goes on meanwhile.
  await type(page, b, "B");
  await page.clock.runFor(1000);
  await sent(page, 2);
  await settle(page);
  expect(await busy(page, a)).toEqual({ waiting: false, writing: true });
  expect((await keeps(page)).map((k) => [k.id, k.text])).toEqual([
    [a, "one"],
    [b, "B"],
  ]);
  // Once A's write has its reply, its latest text goes, once.
  await page.evaluate(() => window.rustModel.release());
  await sent(page, 3);
  await page.clock.runFor(5000);
  await settle(page);
  expect((await keeps(page)).map((k) => [k.id, k.edit, k.text])).toEqual([
    [a, 1, "one"],
    [b, 1, "B"],
    [a, 3, "three"],
  ]);
  expect(await busy(page, a)).toEqual({ waiting: false, writing: false });
});

test("a wait that ended during a write is kept as the write ends, even with an edit since", async ({
  page,
}) => {
  const hold = () => page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  const release = () => page.evaluate(() => window.rustModel.release());
  const edits = async (id: number) =>
    (await keeps(page)).filter((k) => k.id === id).map((k) => [k.edit, k.text]);
  const failFlushes = (on: boolean) =>
    page.evaluate((on) => (window.rustModel.failFolderFlushes = on), on);
  /**
   * A tab whose first write is on its way, its reply held (a failure if
   * `fail`), and whose second edit's wait has ended meanwhile; then a
   * third edit, `ms` before the reply comes.
   */
  const thirdEditBefore = async (ms: number, fail = false) => {
    const id = await tab(page);
    await hold();
    await failFlushes(fail);
    expect(await type(page, id, "one")).toBe(1);
    await page.clock.runFor(1000);
    await expect.poll(() => edits(id)).toEqual([[1, "one"]]);
    await failFlushes(false);
    await type(page, id, "two");
    await page.clock.runFor(1000);
    await settle(page);
    expect(await busy(page, id)).toEqual({ waiting: false, writing: true });
    expect(await type(page, id, "three")).toBe(3);
    await page.clock.runFor(ms);
    return id;
  };

  // The reply comes 100 ms into the third edit's wait: the wait that ended
  // during the write is still owed, so the latest text, the third edit's,
  // is kept as the reply comes. The third edit's own wait then finds it
  // kept, and sends nothing more.
  const early = await thirdEditBefore(100);
  await release();
  await expect.poll(() => edits(early)).toEqual([[1, "one"], [3, "three"]]);
  await expect
    .poll(() => busy(page, early))
    .toEqual({ waiting: true, writing: false });
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await edits(early)).toEqual([[1, "one"], [3, "three"]]);
  expect(await busy(page, early)).toEqual({ waiting: false, writing: false });

  // The reply comes after the third edit's wait has ended too: that edit
  // is kept as the reply comes, with nothing sent before it.
  const late = await thirdEditBefore(1000);
  await settle(page);
  expect(await edits(late)).toEqual([[1, "one"]]);
  expect(await busy(page, late)).toEqual({ waiting: false, writing: true });
  await release();
  await expect.poll(() => edits(late)).toEqual([[1, "one"], [3, "three"]]);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await edits(late)).toEqual([[1, "one"], [3, "three"]]);

  // The reply is a failure, 100 ms into the third edit's wait: it is
  // reported, and the third edit is kept as the reply comes all the same.
  const failed = await thirdEditBefore(100, true);
  await release();
  await expect
    .poll(() => page.evaluate(() => window.keepTest.errors.map(([id]) => id)))
    .toEqual([failed]);
  await expect.poll(() => edits(failed)).toEqual([[1, "one"], [3, "three"]]);
  expect((await keeps(page)).at(-1)?.result).toBe("kept");
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await edits(failed)).toEqual([[1, "one"], [3, "three"]]);

  // The window closes 100 ms into the third edit's wait, before the reply
  // comes: the close still keeps the third edit, as soon as the reply
  // comes, and nothing more is sent after.
  const closing = await thirdEditBefore(100);
  const flushed = page.evaluate(() => window.keepTest.keeper.flush());
  await settle(page);
  expect(await edits(closing)).toEqual([[1, "one"]]);
  await release();
  expect(await flushed).toEqual([]);
  expect(await edits(closing)).toEqual([[1, "one"], [3, "three"]]);
  expect(await busy(page, closing)).toEqual({ waiting: false, writing: false });
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await edits(closing)).toEqual([[1, "one"], [3, "three"]]);

  // A keep asked for at once (its file gone, `keepNow()`) while the write
  // is on its way still goes as the reply comes, with the latest text,
  // however soon after it the tab is edited.
  const now = await tab(page);
  await hold();
  await type(page, now, "one");
  await page.clock.runFor(1000);
  await expect.poll(() => edits(now)).toEqual([[1, "one"]]);
  await page.evaluate((id) => {
    const { keeper } = window.keepTest;
    keeper.protect(id, "one".length);
    keeper.keepNow(id);
  }, now);
  await type(page, now, "two");
  await page.clock.runFor(100);
  await release();
  await expect.poll(() => edits(now)).toEqual([[1, "one"], [2, "two"]]);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await edits(now)).toEqual([[1, "one"], [2, "two"]]);
  expect(await busy(page, now)).toEqual({ waiting: false, writing: false });
});

test("nothing is kept for a tab with no unsaved changes, nor after a save or a close", async ({
  page,
}) => {
  // Never modified, and undone back to the saved text.
  const unmodified = await tab(page, "as opened");
  await type(page, unmodified, "typed");
  await type(page, unmodified, "as opened", false);
  // Saved before its pause ended.
  const saved = await tab(page, "as opened");
  const edit = await type(page, saved, "saved");
  await page.evaluate(
    ({ id, edit }) => window.keepTest.keeper.saved(id, edit),
    { id: saved, edit },
  );
  // Closed before its pause ended.
  const closed = await tab(page, "as opened");
  await type(page, closed, "typed, then closed");
  await page.evaluate((id) => window.keepTest.keeper.remove(id), closed);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toEqual([]);
  expect(await busy(page, saved)).toEqual({ waiting: false, writing: false });

  // Saved as of an earlier edit, with edits since: still kept.
  const later = await tab(page, "as opened");
  const first = await type(page, later, "first");
  await type(page, later, "first, then more");
  await page.evaluate(
    ({ id, edit }) => window.keepTest.keeper.saved(id, edit),
    { id: later, edit: first },
  );
  await page.clock.runFor(1000);
  await sent(page, 1);
  expect((await keeps(page))[0]).toMatchObject({
    id: later,
    edit: 2,
    text: "first, then more",
  });

  // Closed while its text is being read: nothing is sent.
  const reading = await tab(page, "as opened");
  await page.evaluate(
    (id) => window.keepTest.heldReads.set(id, () => {}),
    reading,
  );
  await type(page, reading, "typed, then closed while read");
  await page.clock.runFor(1000);
  await expect
    .poll(() => busy(page, reading))
    .toEqual({ waiting: false, writing: true });
  await page.evaluate((id) => {
    const resolve = window.keepTest.heldReads.get(id);
    window.keepTest.keeper.remove(id);
    resolve?.();
  }, reading);
  await settle(page);
  expect(await keeps(page)).toHaveLength(1);
});

test("a restored tab's kept text isn't kept again until it is edited", async ({
  page,
}) => {
  const id = await tab(page, "restored text", true, true);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toEqual([]);
  expect(await type(page, id, "restored text, edited")).toBe(1);
  await page.clock.runFor(1000);
  await sent(page, 1);
  expect((await keeps(page))[0]).toMatchObject({ id, edit: 1 });
});

test("a tab followed with unsaved text that isn't kept has it kept after its wait", async ({
  page,
}) => {
  // Not the text Rust gave for the document, so its edit 1, not its 0,
  // which Rust would drop.
  const unkept = await tab(page, "unsaved, not kept", true, false);
  await page.evaluate(
    (id) => window.keepTest.files.setModified(id, true),
    unkept,
  );
  expect(await busy(page, unkept)).toEqual({ waiting: true, writing: false });
  expect(await page.evaluate((id) => window.keepTest.keeper.edit(id), unkept)).toBe(1);
  await page.clock.runFor(999);
  await settle(page);
  expect(await keeps(page)).toEqual([]);
  await page.clock.runFor(1);
  await sent(page, 1);
  expect(await keeps(page)).toEqual([
    { id: unkept, edit: 1, text: "unsaved, not kept", result: "kept" },
  ]);
  // Its copy is in Rust's folder, and nothing more is sent for it.
  expect(
    (await rust(page)).kept.map(({ path, text }) => ({ path, text })),
  ).toEqual([{ path: null, text: "unsaved, not kept" }]);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toHaveLength(1);
  // The next edit is its edit 2.
  expect(await type(page, unkept, "unsaved, then typed")).toBe(2);
  await page.clock.runFor(1000);
  await sent(page, 2);
  expect((await keeps(page))[1]).toMatchObject({ edit: 2, result: "kept" });

  // And by flush, before its wait ends.
  const flushed = await tab(page, "unsaved, flushed", true);
  expect(
    await page.evaluate(() => window.keepTest.keeper.flush()),
  ).toEqual([]);
  expect((await keeps(page))[2]).toEqual({
    id: flushed,
    edit: 1,
    text: "unsaved, flushed",
    result: "kept",
  });
  expect((await rust(page)).kept.map((copy) => copy.text)).toEqual([
    "unsaved, then typed",
    "unsaved, flushed",
  ]);
});

test("after a save with edits since, the latest text is sent again, once", async ({
  page,
}) => {
  /** `saved(id, edit)`, as the tab's Save calls it once it is written. */
  const saved = (id: number, edit: number) =>
    page.evaluate(({ id, edit }) => window.keepTest.keeper.saved(id, edit), {
      id,
      edit,
    });
  const results = async () =>
    (await keeps(page)).map((k) => [k.id, k.edit, k.result]);

  // Kept as of edit 2, its reply seen, before the save of edit 1 ends: the
  // copy was written for the file as it was, so edit 2 goes again after a
  // wait. Rust has the copy as it should be, and drops it.
  const seen = await tab(page);
  await type(page, seen, "one");
  await type(page, seen, "two");
  await page.clock.runFor(1000);
  await sent(page, 1);
  await settle(page);
  await saved(seen, 1);
  expect(await busy(page, seen)).toEqual({ waiting: true, writing: false });
  await page.clock.runFor(999);
  await settle(page);
  expect(await keeps(page)).toHaveLength(1);
  await page.clock.runFor(1);
  await sent(page, 2);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await results()).toEqual([
    [seen, 2, "kept"],
    [seen, 2, "dropped"],
  ]);
  expect(await busy(page, seen)).toEqual({ waiting: false, writing: false });

  // The keep of edit 2 still on its way when the save of edit 1 ends: its
  // reply settles nothing, and edit 2 goes again after the wait.
  const onItsWay = await tab(page);
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  await type(page, onItsWay, "one");
  await type(page, onItsWay, "two");
  await page.clock.runFor(1000);
  await sent(page, 3);
  await saved(onItsWay, 1);
  await page.evaluate(() => window.rustModel.release());
  await expect
    .poll(() => busy(page, onItsWay))
    .toEqual({ waiting: true, writing: false });
  await page.clock.runFor(1000);
  await sent(page, 4);
  await page.clock.runFor(10_000);
  await settle(page);
  expect((await results()).slice(2)).toEqual([
    [onItsWay, 2, "kept"],
    [onItsWay, 2, "dropped"],
  ]);

  // Edited again since: the wait already on goes on, and the latest text
  // goes once.
  const typing = await tab(page);
  await type(page, typing, "one");
  await page.clock.runFor(1000);
  await sent(page, 5);
  await settle(page);
  await type(page, typing, "two");
  await page.clock.runFor(400);
  await saved(typing, 1);
  await page.clock.runFor(599);
  await settle(page);
  expect(await keeps(page)).toHaveLength(5);
  await page.clock.runFor(1);
  await sent(page, 6);
  await page.clock.runFor(10_000);
  await settle(page);
  expect((await results()).slice(4)).toEqual([
    [typing, 1, "kept"],
    [typing, 2, "kept"],
  ]);

  // A close before the wait ends: flush sends it.
  const closing = await tab(page);
  await type(page, closing, "one");
  await type(page, closing, "two");
  await page.clock.runFor(1000);
  await sent(page, 7);
  await settle(page);
  await saved(closing, 1);
  expect(await page.evaluate(() => window.keepTest.keeper.flush())).toEqual([]);
  expect((await results()).slice(6)).toEqual([
    [closing, 2, "kept"],
    [closing, 2, "dropped"],
  ]);
  // A save of the latest edit leaves nothing to send.
  await saved(closing, 2);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toHaveLength(8);
});

test("flush keeps every unsaved tab now, after any write on its way, and says which failed", async ({
  page,
}) => {
  const waiting = await tab(page, "");
  const kept = await tab(page, "");
  const unmodified = await tab(page, "as opened");
  const writing = await tab(page, "");
  // Kept already: its latest text is on disk.
  await type(page, kept, "kept already");
  await page.clock.runFor(1000);
  await sent(page, 1);
  // A write on its way, held, with an edit since.
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  await type(page, writing, "being written");
  await page.clock.runFor(1000);
  await sent(page, 2);
  await type(page, writing, "written after");
  // Waiting for its pause, and its keep about to fail.
  await type(page, waiting, "waiting");
  await page.evaluate(() => (window.rustModel.failNextKeep = "disk full"));

  await page.evaluate(() => {
    void window.keepTest.keeper.flush().then((failures) => {
      (window as unknown as { flushed: unknown }).flushed = failures.map(
        ({ id, error }) => [id, String(error)],
      );
    });
  });
  // The waiting tab's keep goes now, without its pause, and fails; the
  // other waits for the write on its way.
  await sent(page, 3);
  await settle(page);
  expect(
    await page.evaluate(() => (window as unknown as { flushed?: unknown }).flushed),
  ).toBeUndefined();
  await page.evaluate(() => window.rustModel.release());
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { flushed?: unknown }).flushed),
    )
    .toEqual([
      [
        waiting,
        "Untitled: its unsaved text couldn't be kept in /data/unsaved: disk full",
      ],
    ]);
  expect((await keeps(page)).map((k) => [k.id, k.text, k.result])).toEqual([
    [kept, "kept already", "kept"],
    [writing, "being written", "kept"],
    [
      waiting,
      "waiting",
      "Untitled: its unsaved text couldn't be kept in /data/unsaved: disk full",
    ],
    [writing, "written after", "kept"],
  ]);
  // Flushing doesn't report through onError; no wait is left.
  expect(await page.evaluate(() => window.keepTest.errors)).toEqual([]);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await keeps(page)).toHaveLength(4);
  expect(await busy(page, unmodified)).toEqual({
    waiting: false,
    writing: false,
  });
  // Nothing left to keep: a second flush sends nothing, and fails nothing.
  await type(page, waiting, "waiting");
  expect(
    await page.evaluate(() =>
      window.keepTest.keeper.flush().then((failures) => failures.length),
    ),
  ).toBe(0);
  expect((await keeps(page)).map((k) => k.text).at(-1)).toBe("waiting");
  expect(
    await page.evaluate(() =>
      window.keepTest.keeper.flush().then((failures) => failures.length),
    ),
  ).toBe(0);
  expect(await keeps(page)).toHaveLength(5);
});

test("a failed keep is reported, and tried again at the tab's next pause", async ({
  page,
}) => {
  const id = await tab(page);
  await page.evaluate(() => (window.rustModel.failNextKeep = "disk full"));
  await type(page, id, "first");
  await page.clock.runFor(1000);
  await sent(page, 1);
  await expect
    .poll(() => page.evaluate(() => window.keepTest.errors))
    .toEqual([
      [
        id,
        "Untitled: its unsaved text couldn't be kept in /data/unsaved: disk full",
      ],
    ]);
  await type(page, id, "second");
  await page.clock.runFor(1000);
  await sent(page, 2);
  expect((await keeps(page))[1]).toMatchObject({
    edit: 2,
    text: "second",
    result: "kept",
  });
});

test("a keep that fails because its folder wasn't flushed is sent again, the same edit, until one is", async ({
  page,
}) => {
  const id = await tab(page);
  await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
  await type(page, id, "first");
  await page.clock.runFor(1000);
  await sent(page, 1);
  const unflushed =
    "Untitled: its unsaved text was kept in /data/unsaved, but that folder couldn't be flushed, so a power cut could still lose it: the disk failed";
  await expect
    .poll(() => page.evaluate(() => window.keepTest.errors))
    .toEqual([[id, unflushed]]);
  // The copy is there, but the tab isn't kept: a close asks about it.
  expect((await rust(page)).kept).toMatchObject([{ text: "first" }]);
  expect(
    await page.evaluate(() => window.keepTest.keeper.flush()),
  ).toMatchObject([{ id }]);
  expect(await keeps(page)).toEqual([
    { id, edit: 1, text: "first", result: unflushed },
    { id, edit: 1, text: "first", result: unflushed },
  ]);
  // Flushed: Rust wants the same edit again, and keeps it.
  await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
  expect(await page.evaluate(() => window.keepTest.keeper.flush())).toEqual([]);
  expect((await keeps(page))[2]).toEqual({
    id,
    edit: 1,
    text: "first",
    result: "kept",
  });
  expect(await page.evaluate(() => window.keepTest.keeper.flush())).toEqual([]);
  expect(await keeps(page)).toHaveLength(3);
});

test("a keep that failed unflushed, its reply late, loses to a save of its edit and gives way to later typing", async ({
  page,
}) => {
  const fail = (on: boolean) =>
    page.evaluate((on) => (window.rustModel.failFolderFlushes = on), on);
  const flushAll = () =>
    page.evaluate(() => window.keepTest.keeper.flush());

  // Its reply still on its way when a Save As of that edit lands, and the
  // tab is told so: the copy goes, the late failure asks for nothing more,
  // and a close has nothing to ask about.
  const saved = await tab(page);
  await fail(true);
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  await type(page, saved, "first");
  await page.clock.runFor(1000);
  await sent(page, 1);
  expect((await rust(page)).kept).toMatchObject([{ text: "first" }]);
  await fail(false);
  await page.evaluate(async (id) => {
    window.rustModel.savePicks.push("/fake/saved.md");
    await window.keepTest.files.saveFileAs(id, "first", 1);
    window.keepTest.keeper.saved(id, 1);
  }, saved);
  expect((await rust(page)).kept).toEqual([]);
  await page.evaluate(() => window.rustModel.release());
  await settle(page);
  await page.clock.runFor(10_000);
  await settle(page);
  expect(await flushAll()).toEqual([]);
  let model = await rust(page);
  expect(model.kept).toEqual([]);
  expect(model.files["/fake/saved.md"]).toBe("first");
  expect(
    model.keeps.slice(1).every((keep) => keep.result === "dropped"),
  ).toBe(true);

  // Its reply still on its way while the tab is typed in: the later text
  // goes after its own wait, and is kept, the folder flushed by then.
  const typed = await tab(page);
  const before = model.keeps.length;
  await fail(true);
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  await type(page, typed, "one");
  await page.clock.runFor(1000);
  await sent(page, before + 1);
  await type(page, typed, "two");
  await fail(false);
  await page.evaluate(() => window.rustModel.release());
  await page.clock.runFor(1000);
  await sent(page, before + 2);
  await settle(page);
  model = await rust(page);
  expect(model.keeps.at(-1)).toMatchObject({
    openId: typed,
    edit: 2,
    text: "two",
    result: "kept",
  });
  expect(model.kept).toMatchObject([{ text: "two" }]);
  expect(await flushAll()).toEqual([]);
});

test("the text is sent exactly, whole or in pieces, surrogate pairs and line endings kept", async ({
  page,
}) => {
  const same = await page.evaluate(async () => {
    const { encode, SLICE } = window.keepTest.keep;
    const pair = "\u{1f600}";
    // A pair across two pieces, and across two slices.
    const long = `${"x".repeat(SLICE - 1)}${pair}${"y".repeat(SLICE)}\r\n`;
    const pieces = ["a\r\nb\ud83d", "\ude00c\n", long, "\r", "é"];
    const exact = async (text: string | string[]) => {
      const whole = typeof text === "string" ? text : text.join("");
      const expected = new TextEncoder().encode(whole);
      const bytes = await encode(text, 1);
      return (
        bytes.length === expected.length &&
        bytes.every((byte, i) => byte === expected[i])
      );
    };
    return [
      await exact(pieces),
      await exact(pieces.join("")),
      await exact(long + long),
      (await encode("")).length,
    ];
  });
  expect(same).toEqual([true, true, true, 0]);

  // Through the keeper: a tab read in pieces.
  const id = await page.evaluate(async () => {
    const { files, keeper } = window.keepTest;
    const { id } = await files.newFile();
    const pieces = ["one\r\n", "two \ud83d", "\ude00\r\n"];
    keeper.add(id, { read: () => pieces, length: 0, modified: false });
    keeper.edited(id, pieces.join("").length, true);
    return id;
  });
  await page.clock.runFor(1000);
  await sent(page, 1);
  expect((await keeps(page))[0]).toEqual({
    id,
    edit: 1,
    text: "one\r\ntwo \u{1f600}\r\n",
    result: "kept",
  });
});

/** The page's keeper with a send of the test's own, in that test. */
interface WithCustom {
  custom: {
    sends: [number, number, string][];
    fail: () => void;
    type: (text: string) => void;
    flush: () => Promise<number[]>;
  };
}

test("flush keeps a tab whose write on its way fails", async ({ page }) => {
  // A keeper whose first send fails when the test says.
  await page.evaluate(() => {
    const sends: [number, number, string][] = [];
    let fail: (error: Error) => void = () => {};
    let text = "first";
    const keeper = new window.keepTest.keep.Keeper({
      send: (id, edit, bytes) => {
        sends.push([id, edit, new TextDecoder().decode(bytes)]);
        return sends.length === 1
          ? new Promise((_, reject) => (fail = reject))
          : Promise.resolve(true);
      },
    });
    keeper.add(7, { read: () => text, length: 0, modified: false });
    keeper.edited(7, text.length, true);
    Object.assign(window, {
      custom: {
        sends,
        fail: () => fail(new Error("disk full")),
        type: (more: string) => {
          text = more;
          keeper.edited(7, text.length, true);
        },
        flush: () =>
          keeper.flush().then((failures) => failures.map(({ id }) => id)),
      },
    });
  });
  await page.clock.runFor(1000);
  await expect.poll(() => page.evaluate(() => (window as unknown as WithCustom).custom.sends.length)).toBe(1);
  // An edit while the first write is on its way, then a close: flush waits
  // for that write, which fails, and keeps the latest text all the same.
  await page.evaluate(() => (window as unknown as WithCustom).custom.type("second"));
  const flushed = page.evaluate(() => (window as unknown as WithCustom).custom.flush());
  await page.evaluate(() => (window as unknown as WithCustom).custom.fail());
  expect(await flushed).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as WithCustom).custom.sends)).toEqual([
    [7, 1, "first"],
    [7, 2, "second"],
  ]);
});
