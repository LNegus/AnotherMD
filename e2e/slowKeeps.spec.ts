import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import type * as Keep from "../src/keep.ts";
import { A, lines, openTab, start, typeAtEnd } from "./appTabs.ts";
import { installRust } from "./rust.ts";

// A keep slower than the tab's pause (decided on 2026-11-23): a slow disk,
// a virus scanner or a network folder. When a keep's reply comes and one of
// the tab's pauses ended while it was out, the tab's latest text is kept at
// once, even if typing has started again, so that text typed before that
// pause is never left unkept for as long as typing goes on: a crash loses
// at most the typing since the last pause. When no pause ended meanwhile,
// an edit waits its own whole pause, as ever, and keeps that are faster
// than the pause write nothing while typing goes on.
//
// First the keeper (src/keep.ts) alone, through the editor harness on
// Playwright's clock, as e2e/keep.spec.ts drives it, so each step is at an
// exact time; then the same order in the App, in real time.

/** The keeper and its tabs, in the page. */
interface SlowTest {
  keeper: Keep.Keeper;
  keep: typeof Keep;
  files: typeof Files;
  /** Each tab's text, which its `read()` gives. */
  texts: Map<number, string>;
}

declare global {
  interface Window {
    slowTest: SlowTest;
  }
}

/** When the clock is installed, running, and the time it is stopped at. */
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
      window.slowTest = {
        keeper: new keep.Keeper(),
        keep,
        files,
        texts: new Map(),
      };
    },
    { keepURL: "/src/keep.ts", filesURL: "/src/files.ts" },
  );
}

/** A new untitled tab, empty, followed by the keeper. */
function tab(page: Page) {
  return page.evaluate(async () => {
    const { files, keeper, texts } = window.slowTest;
    const { id } = await files.newFile();
    texts.set(id, "");
    keeper.add(id, {
      read: () => texts.get(id) ?? "",
      length: 0,
      modified: false,
    });
    return id;
  });
}

/** Type in tab `id`: its text becomes `text`. Returns the edit's number. */
function type(page: Page, id: number, text: string) {
  return page.evaluate(
    ({ id, text }) => {
      window.slowTest.texts.set(id, text);
      return window.slowTest.keeper.edited(id, text.length, true);
    },
    { id, text },
  );
}

/** Each keep Rust was sent for tab `id`: its edit and its text. */
async function edits(page: Page, id: number) {
  return page.evaluate(
    (id) =>
      window.rustModel.keeps
        .filter((keep) => keep.openId === id)
        .map((keep) => [keep.edit, keep.text] as [number, string]),
    id,
  );
}

/** What tab `id`'s copy on disk holds now, or null if it has none. */
function onDisk(page: Page, id: number) {
  return page.evaluate((id) => {
    const model = window.rustModel;
    const name = model.keeping.find((keeping) => keeping.id === id)?.copy;
    return model.kept.find((copy) => copy.name === name)?.text ?? null;
  }, id);
}

const hold = (page: Page) =>
  page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
const release = (page: Page) => page.evaluate(() => window.rustModel.release());
const busy = (page: Page, id: number) =>
  page.evaluate((id) => window.slowTest.keeper.busy(id), id);

/** Let real time pass, for a write the clock started to finish, if it would. */
const settle = (page: Page) => page.waitForTimeout(100);

test.describe("the keeper, on the clock", () => {
  test.beforeEach(async ({ page }) => {
    await harness(page);
  });

  test("text typed before a pause that ended during a slow keep is kept as the reply comes, while typing goes on", async ({
    page,
  }) => {
    const id = await tab(page);
    // 1. `one`, and a pause: edit 1 is kept, and its reply is slow.
    await hold(page);
    let text = "one";
    await type(page, id, text);
    await page.clock.runFor(1000);
    await expect.poll(() => edits(page, id)).toEqual([[1, "one"]]);
    // 2. ` two`, and a pause, which ends while the reply is still out.
    text += " two";
    await type(page, id, text);
    await page.clock.runFor(1000);
    await settle(page);
    expect(await busy(page, id)).toEqual({ waiting: false, writing: true });
    // 3. ` three`, and 100 ms later the reply comes.
    text += " three";
    await type(page, id, text);
    await page.clock.runFor(100);
    await release(page);
    // The latest text is kept at once, ` two` with it, though typing has
    // started again: at 2,100 ms, as before a fresh edit came to wait its
    // own whole pause.
    await expect
      .poll(() => edits(page, id))
      .toEqual([
        [1, "one"],
        [3, "one two three"],
      ]);
    await expect.poll(() => onDisk(page, id)).toBe("one two three");
    // 4. Typing goes on for 10 s, a key every 500 ms, with no pause: the
    // copy holds `one two three` throughout, and nothing more is written.
    for (let key = 0; key < 20; key += 1) {
      text += String.fromCharCode(97 + key);
      await type(page, id, text);
      await page.clock.runFor(500);
      expect(await onDisk(page, id)).toBe("one two three");
    }
    await settle(page);
    expect(await edits(page, id)).toEqual([
      [1, "one"],
      [3, "one two three"],
    ]);
    // Then a pause: the latest text, once.
    await page.clock.runFor(500);
    await expect.poll(() => onDisk(page, id)).toBe(text);
    await page.clock.runFor(10_000);
    await settle(page);
    expect(await edits(page, id)).toEqual([
      [1, "one"],
      [3, "one two three"],
      [23, text],
    ]);
  });

  test("keeps faster than the pause write nothing while typing goes on, only once each pause ends", async ({
    page,
  }) => {
    const id = await tab(page);
    let text = "";
    // Bursts of typing, a key every 300 ms, each followed by a pause.
    for (let burst = 0; burst < 3; burst += 1) {
      for (let key = 0; key < 10; key += 1) {
        text += String.fromCharCode(97 + key);
        await type(page, id, text);
        await page.clock.runFor(300);
        await settle(page);
        // Each keep's reply came long before this key: none was owed.
        expect((await edits(page, id)).length).toBe(burst);
      }
      await page.clock.runFor(700);
      await expect.poll(() => edits(page, id)).toHaveLength(burst + 1);
      expect(await onDisk(page, id)).toBe(text);
    }
    await page.clock.runFor(10_000);
    await settle(page);
    expect((await edits(page, id)).map(([edit]) => edit)).toEqual([10, 20, 30]);
  });

  test("a slow keep whose reply comes before any pause ended asks for nothing more: an edit since waits its own whole pause", async ({
    page,
  }) => {
    const id = await tab(page);
    await hold(page);
    await type(page, id, "one");
    await page.clock.runFor(1000);
    await expect.poll(() => edits(page, id)).toEqual([[1, "one"]]);
    // Typing with no pause while the reply is out, which comes 1.5 s on,
    // longer than the pause: no pause ended meanwhile.
    let text = "one";
    for (let key = 0; key < 5; key += 1) {
      text += String.fromCharCode(97 + key);
      await type(page, id, text);
      await page.clock.runFor(300);
    }
    await release(page);
    await expect
      .poll(() => busy(page, id))
      .toEqual({ waiting: true, writing: false });
    await settle(page);
    expect(await edits(page, id)).toEqual([[1, "one"]]);
    // The last edit was 300 ms before the reply: its own wait ends 700 ms
    // after it, and only then is it kept.
    await page.clock.runFor(699);
    await settle(page);
    expect(await edits(page, id)).toEqual([[1, "one"]]);
    await page.clock.runFor(1);
    await expect
      .poll(() => edits(page, id))
      .toEqual([
        [1, "one"],
        [6, text],
      ]);
    await page.clock.runFor(10_000);
    await settle(page);
    expect(await edits(page, id)).toEqual([
      [1, "one"],
      [6, text],
    ]);
  });

  test("a slow disk, every reply 3 s on: one keep at a time, each of the latest text, never one per keystroke", async ({
    page,
  }) => {
    // A keeper whose every reply comes 3 s after Rust has kept the text,
    // three times the pause; when each keep went is noted.
    const id = await page.evaluate(async () => {
      const test = window.slowTest;
      const sentAt: number[] = [];
      (window as unknown as { sentAt: number[] }).sentAt = sentAt;
      test.keeper = new test.keep.Keeper({
        send: async (id, edit, bytes) => {
          sentAt.push(Date.now());
          const kept = await test.files.keepUnsaved(id, edit, bytes);
          await new Promise((resolve) => setTimeout(resolve, 3000));
          return kept;
        },
      });
      const { id } = await test.files.newFile();
      test.texts.set(id, "");
      test.keeper.add(id, {
        read: () => test.texts.get(id) ?? "",
        length: 0,
        modified: false,
      });
      return id;
    });
    // A word, a key every 150 ms, then a pause of 1.2 s, twenty times; then
    // two minutes of typing with no pause at all.
    let text = "";
    for (let word = 0; word < 20; word += 1) {
      for (const letter of "word ") {
        text += letter;
        await type(page, id, text);
        await page.clock.runFor(150);
      }
      await page.clock.runFor(1050);
      await settle(page);
    }
    const before = (await edits(page, id)).length;
    for (let key = 0; key < 400; key += 1) {
      text += "x";
      await type(page, id, text);
      await page.clock.runFor(300);
    }
    await settle(page);
    const during = (await edits(page, id)).length;
    // The typing after the last pause put off nothing that pause owed:
    // what it was written during came at most once, at the reply.
    expect(during - before).toBeLessThanOrEqual(1);
    await page.clock.runFor(10_000);
    await settle(page);
    const kept = await edits(page, id);
    const sentAt = await page.evaluate(
      () => (window as unknown as { sentAt: number[] }).sentAt,
    );
    // One write at a time: each sent no sooner than the last one's reply.
    for (let at = 1; at < sentAt.length; at += 1)
      expect(sentAt[at] - sentAt[at - 1]).toBeGreaterThanOrEqual(3000);
    // Never more keeps than pauses, each of the text as it was then.
    expect(kept.length).toBeLessThanOrEqual(21);
    expect(kept.at(-1)).toEqual([text.length, text]);
    expect(await onDisk(page, id)).toBe(text);
  });
});

test.describe("in the App", () => {
  /** The pause, with room for the write that follows it, in real time. */
  const pause = (page: Page) => page.waitForTimeout(1400);

  /** Each keep the model was sent for A, by its text. */
  const keptTexts = (page: Page) =>
    page.evaluate(() => window.rustModel.keeps.map((keep) => keep.text));

  /** The copy on disk for A, or null. */
  const copyOfA = (page: Page) =>
    page.evaluate(
      (path) =>
        window.rustModel.kept.find((copy) => copy.path === path)?.text ?? null,
      A,
    );

  test("the reported order: the text typed before a pause that ended during a slow keep is on disk as the reply comes, while typing goes on", async ({
    page,
  }) => {
    errors = await start(page);
    await openTab(page, A);
    await expect(lines(page).first()).toHaveText("Original A");
    // 1. `one`, and a pause: its keep's reply is slow.
    await hold(page);
    await typeAtEnd(page, " one");
    await pause(page);
    await expect.poll(() => keptTexts(page)).toEqual(["Original A one\n"]);
    // 2. ` two`, and a pause that ends while the reply is out.
    await page.keyboard.type(" two");
    await pause(page);
    expect(await keptTexts(page)).toEqual(["Original A one\n"]);
    // 3. ` three`, then the reply, and typing goes on, a key every 300 ms.
    await page.keyboard.type(" three");
    await page.waitForTimeout(100);
    await release(page);
    const keys = "abcdefgh";
    for (const key of keys) {
      await page.keyboard.type(key);
      await page.waitForTimeout(300);
    }
    // Kept as the reply came, ` two` and ` three` with it, before the
    // typing stopped: not the last keys typed, which no pause has ended
    // after.
    const texts = await keptTexts(page);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toMatch(/^Original A one two three[a-h]{0,4}\n$/);
    expect(await copyOfA(page)).toBe(texts[1]);
    // Once typing stops, the rest after its pause.
    await pause(page);
    await expect
      .poll(() => copyOfA(page))
      .toBe(`Original A one two three${keys}\n`);
    expect(await keptTexts(page)).toHaveLength(3);
  });

  test("keeps faster than the pause: nothing is written while typing goes on", async ({
    page,
  }) => {
    errors = await start(page);
    await openTab(page, A);
    await typeAtEnd(page, " one");
    await pause(page);
    await expect.poll(() => keptTexts(page)).toEqual(["Original A one\n"]);
    // A key every 300 ms for 3 s: no pause, so no keep.
    for (const key of "abcdefghij") {
      await page.keyboard.type(key);
      await page.waitForTimeout(300);
    }
    expect(await keptTexts(page)).toEqual(["Original A one\n"]);
    await pause(page);
    await expect
      .poll(() => keptTexts(page))
      .toEqual(["Original A one\n", "Original A oneabcdefghij\n"]);
  });
});
