import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import {
  CLOSED,
  installRust,
  NO_FILE_TO_RELOAD,
  NOT_RELOADED,
  rust,
  TWINS,
} from "./rust.ts";

// Outside changes, Rust's half (src-tauri/src/watch.rs): checking the open
// documents' files for changes other programs make (`checkFiles`), and
// reloading a document from its file (`reloadDocument`). Driven through
// src/files.ts's wrappers against the model of the Rust commands
// (e2e/rust.ts), with no App, as keptRecords.spec.ts is, with the model's
// helpers standing in for another program (`outside`), for a file it can't
// read (`unreadable`) and for a slow drive (`slow`). The real files, the
// metadata looks and Windows' locks are src-tauri/src/watch.rs's tests'.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const FILES = { [A]: "A\r\n", [B]: "B\n" };

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function start(page: Page, files: Record<string, string> = FILES) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...files });
  await page.goto("/e2e/harness.html");
}

type Wrappers = Record<string, (...args: unknown[]) => Promise<unknown>>;

/** Call src/files.ts's `name` in the page, with `args`. */
function call<R>(page: Page, name: keyof typeof Files, ...args: unknown[]) {
  return page.evaluate(
    async ({ url, name, args }) => {
      const files = (await import(/* @vite-ignore */ url)) as Wrappers;
      return files[name](...args);
    },
    { url: "/src/files.ts", name, args },
  ) as Promise<R>;
}

/**
 * Call src/files.ts's `name` in the page, with `args`, for its refusal:
 * Rust's error, as Tauri rejects with it, or `answered` if it didn't
 * refuse.
 */
function refusal(page: Page, name: keyof typeof Files, ...args: unknown[]) {
  return page.evaluate(
    async ({ url, name, args }) => {
      const files = (await import(/* @vite-ignore */ url)) as Wrappers;
      return files[name](...args).then(
        () => "answered",
        (e: unknown) => String(e),
      );
    },
    { url: "/src/files.ts", name, args },
  );
}

/**
 * Call src/files.ts's `name` in the page without waiting: its answer is
 * kept in the page, under `key`, for `answer` to wait for.
 */
async function begin(page: Page, key: string, name: keyof typeof Files) {
  await page.evaluate(
    ({ url, key, name }) => {
      const answers = ((
        window as unknown as Record<string, unknown>
      ).answers ??= {}) as Record<string, Promise<unknown>>;
      answers[key] = import(/* @vite-ignore */ url).then((files: Wrappers) =>
        files[name](),
      );
    },
    { url: "/src/files.ts", key, name },
  );
}

/** What the call `begin` made under `key` answered. */
function answer<R>(page: Page, key: string) {
  return page.evaluate(
    (key) =>
      (
        (window as unknown as Record<string, unknown>).answers as Record<
          string,
          Promise<unknown>
        >
      )[key],
    key,
  ) as Promise<R>;
}

/** Whether the call `begin` made under `key` has answered yet. */
function answered(page: Page, key: string) {
  return page.evaluate(
    (key) =>
      Promise.race([
        (
          (window as unknown as Record<string, unknown>).answers as Record<
            string,
            Promise<unknown>
          >
        )[key].then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 50)),
      ]),
    key,
  );
}

const check = (page: Page) => call<Files.FileChange[]>(page, "checkFiles");

/**
 * A check that finds a file missing, with `between` done, as by another
 * program, after its first look and before its second (`holdAgain`): what
 * it replies.
 */
async function checkBetween(page: Page, between: () => Promise<unknown>) {
  const before = await page.evaluate(() => {
    window.rustModel.holdAgain = true;
    return window.rustModel.lookingAgain;
  });
  await begin(page, "between", "checkFiles");
  await page.waitForFunction(
    (before) => window.rustModel.lookingAgain > before,
    before,
  );
  await between();
  await page.evaluate(() => window.rustModel.lookAgain());
  return answer<Files.FileChange[]>(page, "between");
}

/** Whether the model counts document `id`'s file as gone (`Watch::went`). */
const went = async (page: Page, id: number) =>
  (await rust(page)).watching.find((watch) => watch.id === id)?.went;
/** A reload, asked for or by itself (`alone`), as Rust replies to it. */
const reloadReply = (page: Page, id: number, alone = false) =>
  call<Files.Reloaded>(page, "reloadDocument", id, alone);
/** A reload the user asked for: the file's text. */
const reload = async (page: Page, id: number) => {
  const reply = await reloadReply(page, id);
  if ("gone" in reply) throw new Error(reply.gone);
  return reply.text;
};
const save = (page: Page, id: number, text: string, overwrite = false) =>
  call<number | Files.Conflict>(page, "saveFile", id, text, overwrite);

function keep(page: Page, id: number, edit: number, text: string) {
  return page.evaluate(
    async ({ url, id, edit, text }) => {
      const files = (await import(/* @vite-ignore */ url)) as typeof Files;
      return files.keepUnsaved(id, edit, new TextEncoder().encode(text));
    },
    { url: "/src/files.ts", id, edit, text },
  );
}

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  const loaded = await call<Files.Loaded | null>(page, "openFile");
  if (!loaded || !("id" in loaded)) throw new Error(`${path} didn't open anew`);
  return loaded.id;
}

/** Another program's hand on the model's files (`outside`). */
const outside = {
  change: (page: Page, path: string, text: string) =>
    page.evaluate(
      ([path, text]) => window.rustModel.outside.change(path, text),
      [path, text],
    ),
  replace: (page: Page, path: string, text: string) =>
    page.evaluate(
      ([path, text]) => window.rustModel.outside.replace(path, text),
      [path, text],
    ),
  remove: (page: Page, path: string) =>
    page.evaluate((path) => window.rustModel.outside.remove(path), path),
  move: (page: Page, from: string, to: string) =>
    page.evaluate(
      ([from, to]) => window.rustModel.outside.move(from, to),
      [from, to],
    ),
  putBack: (page: Page, path: string) =>
    page.evaluate((path) => window.rustModel.outside.putBack(path), path),
};

// `after`: how many of the document's saves and reloads had succeeded.
const changed = (id: number, after = 0) => ({ id, disk: "changed", after });
const gone = (id: number, after = 0) => ({ id, disk: "gone", after });
const unchanged = (id: number, after = 0) => ({
  id,
  disk: "unchanged",
  after,
});

test("a change, another and putting it back are each told once", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  expect(await check(page)).toEqual([]);
  await outside.change(page, A, "A, changed\r\n");
  expect(await check(page)).toEqual([changed(a)]);
  expect(await check(page)).toEqual([]);
  await outside.change(page, A, "A, changed again\r\n");
  await outside.change(page, B, "B, changed\n");
  expect(await check(page)).toEqual([changed(a), changed(b)]);
  expect(await check(page)).toEqual([]);
  // Written again with the same text: nothing new.
  await outside.change(page, A, "A, changed again\r\n");
  expect(await check(page)).toEqual([]);
  await outside.putBack(page, A);
  expect(await check(page)).toEqual([unchanged(a)]);
  expect(await check(page)).toEqual([]);
  expect((await rust(page)).checks.filter((reply) => reply.length > 0)).toEqual(
    [[changed(a)], [changed(a), changed(b)], [unchanged(a)]],
  );
});

test("a file deleted is gone at the check that misses it at both its looks, and a file replaced is a change or nothing", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await outside.remove(page, A);
  expect(await check(page)).toEqual([gone(a)]);
  expect(await went(page, a)).toBe(true);
  // Told gone already: nothing more to tell, and no second look.
  expect(await check(page)).toEqual([]);
  expect((await rust(page)).lookingAgain).toBe(1);
  await outside.putBack(page, A);
  expect(await check(page)).toEqual([unchanged(a)]);

  // Deleted and written again between two checks, as editors that save
  // by replacing the file do: a change, or nothing with the same text.
  await outside.replace(page, A, "A\r\n");
  await outside.replace(page, B, "B, replaced\n");
  expect(await check(page)).toEqual([changed(b)]);
  expect(await went(page, b)).toBe(false);
  // Missing at a check's first look, back at its second: never gone.
  // The same text is nothing, and other text a change.
  await outside.remove(page, B);
  expect(
    await checkBetween(page, () => outside.change(page, B, "B, replaced\n")),
  ).toEqual([]);
  await outside.remove(page, B);
  expect(
    await checkBetween(page, () => outside.change(page, B, "B, again\n")),
  ).toEqual([changed(b)]);
  expect(await went(page, b)).toBe(false);
  expect((await rust(page)).lookingAgain).toBe(3);

  // Moved away: gone; moved back: unchanged.
  await outside.move(page, A, C);
  expect(await check(page)).toEqual([gone(a)]);
  await outside.move(page, C, A);
  expect(await check(page)).toEqual([unchanged(a)]);
  // Gone, then back with other text: changed.
  await outside.remove(page, B);
  expect(await check(page)).toEqual([gone(b)]);
  expect(await went(page, b)).toBe(true);
  await outside.change(page, B, "B, other\n");
  expect(await check(page)).toEqual([changed(b)]);
});

test("a check that finds some files missing looks again only at those, and each is gone only if it is still missing", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await page.evaluate((c) => (window.rustModel.files[c] = "C\n"), C);
  const c = await open(page, C);
  await outside.change(page, A, "A, changed\r\n");
  await outside.remove(page, B);
  await outside.remove(page, C);
  expect(
    await checkBetween(page, async () => {
      await outside.change(page, C, "C, written again\n");
      // Not looked at again: the next check tells this.
      await outside.change(page, A, "A, changed after the look\r\n");
    }),
  ).toEqual([changed(a), gone(b), changed(c)]);
  expect(await check(page)).toEqual([changed(a)]);
  expect(await went(page, b)).toBe(true);
  expect(await went(page, c)).toBe(false);

  // A save of a document between the looks, which the user agreed to
  // though the file had gone: what the check found of it is dropped, as
  // ever, and the file is the document's again.
  await outside.remove(page, A);
  expect(
    await checkBetween(page, async () => {
      expect(await save(page, a, "mine\r\n")).toBe("deleted");
      expect(await save(page, a, "mine\r\n", true)).toBe(6);
    }),
  ).toEqual([]);
  expect(await went(page, a)).toBe(false);
  expect(await check(page)).toEqual([]);
});

test("a file that can't be read for one check is told at the next, and one missing at a check's first look that can't be read at its second isn't gone", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  await outside.change(page, A, "A, changed\r\n");
  await page.evaluate((path) => window.rustModel.unreadable.push(path), A);
  expect(await check(page)).toEqual([]);
  expect(await check(page)).toEqual([changed(a)]);
  await outside.remove(page, A);
  expect(
    await checkBetween(page, async () => {
      await outside.change(page, A, "A, changed\r\n");
      await page.evaluate((path) => window.rustModel.unreadable.push(path), A);
    }),
  ).toEqual([]);
  expect(await went(page, a)).toBe(false);
  expect(await check(page)).toEqual([]);
  await outside.remove(page, A);
  expect(await check(page)).toEqual([gone(a)]);
});

test("a slow check holds nothing up, and drops what the app wrote or closed meanwhile", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await page.evaluate((path) => (window.rustModel.slow = path), A);
  await begin(page, "slow", "checkFiles");
  expect(await answered(page, "slow")).toBe(false);

  // Meanwhile: a save of the document it waits on, and another check,
  // which waits for it; then B, which it noted, changed and closed.
  expect(await save(page, a, "A, saved\r\n")).toBe(10);
  await begin(page, "next", "checkFiles");
  expect(await answered(page, "next")).toBe(false);
  await outside.change(page, B, "B, changed\n");
  await call(page, "closeDocument", b, "discard");
  await page.evaluate(() => window.rustModel.answer());
  expect(await answer(page, "slow")).toEqual([]);
  expect(await answer(page, "next")).toEqual([]);
  expect(await check(page)).toEqual([]);

  // A reload while a check waits on the file: dropped too.
  await outside.change(page, A, "A, changed\r\n");
  await page.evaluate((path) => (window.rustModel.slow = path), A);
  await begin(page, "slow again", "checkFiles");
  expect(await reload(page, a)).toBe("A, changed\r\n");
  await page.evaluate(() => window.rustModel.answer());
  expect(await answer(page, "slow again")).toEqual([]);
  expect(await check(page)).toEqual([]);
});

test("a reload gives the file's text, which Save then checks against, and no check tells", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  await outside.change(page, A, "﻿one\r\nthree \r\n");
  expect(await check(page)).toEqual([changed(a)]);
  expect(await reload(page, a)).toBe("﻿one\r\nthree \r\n");
  expect(await check(page)).toEqual([]);
  expect(await save(page, a, "mine\r\n")).toBe(6);
  expect((await rust(page)).files[A]).toBe("mine\r\n");
  expect(await check(page)).toEqual([]);

  // After a refused save, a reload clears what it found: agreeing to
  // write over it then writes nothing over a newer change.
  await outside.change(page, A, "outside 1\n");
  expect(await save(page, a, "mine 2\n")).toBe("changed");
  expect(await reload(page, a)).toBe("outside 1\n");
  await outside.change(page, A, "outside 2\n");
  expect(await save(page, a, "mine 2\n", true)).toBe("changed");
  const model = await rust(page);
  expect(model.files[A]).toBe("outside 2\n");
  expect(model.reloads.map(({ result }) => result)).toEqual([A, A]);
});

test("a reload removes no kept copy: it stays, written again for the text reloaded, until a later keep replaces it", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  expect(await keep(page, a, 1, "typed\n")).toBe(true);
  expect((await rust(page)).kept).toHaveLength(1);
  await outside.change(page, A, "A, changed\r\n");
  expect(await reload(page, a)).toBe("A, changed\r\n");
  let [copy] = (await rust(page)).kept;
  expect(copy).toMatchObject({
    path: A,
    disk: "A, changed\r\n",
    text: "typed\n",
  });
  expect(copy.loose).toBeFalsy();
  // No keep of that edit, or an older one, replaces it; a later one does.
  expect(await keep(page, a, 1, "late\n")).toBe(false);
  expect(await keep(page, a, 2, "A, changed\r\n")).toBe(true);
  [copy] = (await rust(page)).kept;
  expect(copy).toMatchObject({ path: A, text: "A, changed\r\n" });
});

test("a reload nobody asked for is refused once the file has gone, whatever is at its path since, until a reload that was asked for", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const alone = () => reloadReply(page, a, true);
  // There all along: it reloads by itself.
  await outside.change(page, A, "A, changed\r\n");
  expect(await check(page)).toEqual([changed(a)]);
  expect(await alone()).toEqual({ text: "A, changed\r\n" });
  expect(await keep(page, a, 1, "A, changed\r\n")).toBe(true);

  // Told gone, and other text there since: not by itself.
  await outside.remove(page, A);
  expect(await check(page)).toEqual([{ ...gone(a), after: 1 }]);
  await outside.change(page, A, "someone else's\r\n");
  expect(await alone()).toEqual({
    gone: `${A} was moved or deleted while this tab was open, so it wasn't reloaded without asking, and nothing was changed`,
  });
  let model = await rust(page);
  expect(model.documents[0]).toMatchObject({ id: a, disk: "A, changed\r\n" });
  expect(model.kept).toMatchObject([{ path: A, text: "A, changed\r\n" }]);
  expect(await check(page)).toEqual([{ ...changed(a), after: 1 }]);
  expect(await alone()).toHaveProperty("gone");

  // Asked for, it reloads, and from then on by itself again.
  expect(await reload(page, a)).toBe("someone else's\r\n");
  await outside.change(page, A, "a third hand\r\n");
  expect(await check(page)).toEqual([{ ...changed(a), after: 2 }]);
  expect(await alone()).toEqual({ text: "a third hand\r\n" });

  // A reload, a save's check and a close that find no file count it as
  // gone too, with no check having said so, and the checks say again
  // what they find.
  await outside.remove(page, A);
  expect(await reloadReply(page, a)).toEqual({
    gone: `${A}: No such file or directory (os error 2), so it wasn't reloaded, and nothing was changed`,
  });
  await outside.change(page, A, "a third hand\r\n");
  expect(await check(page)).toEqual([{ ...unchanged(a), after: 3 }]);
  await outside.change(page, A, "a fourth hand\r\n");
  expect(await alone()).toHaveProperty("gone");
  expect(await reload(page, a)).toBe("a fourth hand\r\n");

  await outside.remove(page, A);
  expect(await save(page, a, "mine\r\n")).toBe("deleted");
  await outside.change(page, A, "a fifth hand\r\n");
  expect(await alone()).toHaveProperty("gone");
  expect(await reload(page, a)).toBe("a fifth hand\r\n");

  await outside.remove(page, A);
  expect(
    await call<boolean>(page, "closeDocument", a, {
      unchanged: "a fifth hand\r\n",
    }),
  ).toBe(false);
  await outside.change(page, A, "a sixth hand\r\n");
  expect(await alone()).toHaveProperty("gone");
  model = await rust(page);
  expect(model.documents[0]).toMatchObject({ id: a, disk: "a fifth hand\r\n" });
});

test("a document closed as having nothing unsaved has its file read first: gone or unreadable, it stays open, until a reload that was asked for; holding its text, it closes and its copy goes; holding other text, it stays open with its copy, and nothing reloads it unasked", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const close = () =>
    call<boolean>(page, "closeDocument", a, { unchanged: "A\r\n" });
  expect(await keep(page, a, 1, "A\r\n")).toBe(true);
  const kept = (await rust(page)).kept;

  // Gone, with no check having said so.
  await outside.remove(page, A);
  expect(await close()).toBe(false);
  expect(await check(page)).toEqual([gone(a)]);
  // Back as the document has it: it has gone since the document was
  // loaded, so it stays open still, and the next check says again what
  // it finds.
  await outside.putBack(page, A);
  expect(await close()).toBe(false);
  let model = await rust(page);
  expect(model.documents.map((doc) => doc.id)).toEqual([a]);
  expect(model.kept).toEqual(kept);
  expect(await check(page)).toEqual([unchanged(a)]);
  // A reload that was asked for settles it. Then unreadable.
  expect(await reload(page, a)).toBe("A\r\n");
  await page.evaluate((path) => window.rustModel.unreadable.push(path), A);
  expect(await close()).toBe(false);
  expect(await went(page, a)).toBe(true);
  expect((await rust(page)).documents.map((doc) => doc.id)).toEqual([a]);

  // As the document has it, once settled again: closed, and the copy
  // gone with it.
  expect(await reload(page, a)).toBe("A\r\n");
  expect(await close()).toBe(true);
  model = await rust(page);
  expect(model.documents).toEqual([]);
  expect(model.kept).toEqual([]);
  expect(model.closes.map(({ result }) => result)).toEqual([
    "kept",
    "kept",
    "kept",
    "ok",
  ]);
  expect(model.closedTabs).toEqual([{ id: a, path: A }]);

  // An untitled document has no file to read: it closes only if its tab
  // is empty, and its copy goes. One no tab shows closes with its copy
  // left, marked loose.
  const untitled = await call<Files.LoadedDocument>(page, "newFile");
  expect(await keep(page, untitled.id, 1, "typed\n")).toBe(true);
  expect(
    await call(page, "closeDocument", untitled.id, { unchanged: "typed\n" }),
  ).toBe(false);
  model = await rust(page);
  expect(model.documents.map((doc) => doc.id)).toEqual([untitled.id]);
  expect(model.kept).toMatchObject([{ path: null, text: "typed\n" }]);
  expect(
    await call(page, "closeDocument", untitled.id, { unchanged: "" }),
  ).toBe(true);
  expect((await rust(page)).kept).toEqual([]);
  const b = await open(page, B);
  expect(await keep(page, b, 1, "typed in B\n")).toBe(true);
  expect(await call(page, "closeDocument", b, "leave")).toBe(true);
  model = await rust(page);
  expect(model.documents).toEqual([]);
  expect(model.kept).toMatchObject([
    { path: B, text: "typed in B\n", loose: true },
  ]);

  // Other text in the file, which no check has told of: nothing was read
  // that holds the document's text, so it stays open, with its copy as it
  // was. Its file counts as gone from then on: the check says what is
  // there, and nothing reloads it unasked.
  const again = await open(page, A);
  const closeAgain = () =>
    call<boolean>(page, "closeDocument", again, { unchanged: "A\r\n" });
  expect(await keep(page, again, 1, "A\r\n")).toBe(true);
  const stillOpen = async () => {
    const model = await rust(page);
    expect(model.documents.map((doc) => doc.id)).toEqual([again]);
    expect(model.kept).toMatchObject([
      { path: B, text: "typed in B\n", loose: true },
      { path: A, text: "A\r\n" },
    ]);
    expect(model.kept[1].loose).not.toBe(true);
  };
  await outside.change(page, A, "other\r\n");
  expect(await closeAgain()).toBe(false);
  await stillOpen();
  expect(await went(page, again)).toBe(true);
  expect(await check(page)).toEqual([changed(again)]);
  expect(await reloadReply(page, again, true)).toHaveProperty("gone");
  // Nor once a check has told of the other text.
  expect(await closeAgain()).toBe(false);
  // The document's own text again: the user settles it all the same.
  await outside.change(page, A, "A\r\n");
  expect(await closeAgain()).toBe(false);
  await stillOpen();
  expect(await reload(page, again)).toBe("A\r\n");
  expect(await closeAgain()).toBe(true);
  model = await rust(page);
  expect(model.documents).toEqual([]);
  expect(model.kept).toMatchObject([
    { path: B, text: "typed in B\n", loose: true },
  ]);
});

test("a close nobody was asked about is refused once the file has gone, whatever is at its path since, with nothing read, until a reload that was asked for, or a save", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const close = (id: number, text: string) =>
    call<boolean>(page, "closeDocument", id, { unchanged: text });
  expect(await keep(page, a, 1, "A\r\n")).toBe(true);
  const kept = (await rust(page)).kept;
  const stillOpen = async () => {
    const model = await rust(page);
    expect(model.documents.map((doc) => doc.id)).toContain(a);
    expect(model.kept).toEqual(kept);
  };

  // Told gone, and other text there since.
  await outside.remove(page, A);
  expect(await check(page)).toEqual([gone(a)]);
  await outside.change(page, A, "someone else's\r\n");
  expect(await close(a, "A\r\n")).toBe(false);
  await stillOpen();
  // Nor once a reply has said what is there now.
  expect(await check(page)).toEqual([changed(a)]);
  expect(await close(a, "A\r\n")).toBe(false);
  // Nor with the document's own text back: said again each time.
  await outside.change(page, A, "A\r\n");
  expect(await close(a, "A\r\n")).toBe(false);
  await stillOpen();
  expect(await check(page)).toEqual([unchanged(a)]);
  expect(await close(a, "A\r\n")).toBe(false);
  expect(await check(page)).toEqual([unchanged(a)]);
  // Still gone: said again too. And nothing is read: a file that can't
  // be read once still can't at the next read.
  await outside.remove(page, A);
  expect(await check(page)).toEqual([gone(a)]);
  await page.evaluate((path) => window.rustModel.unreadable.push(path), A);
  expect(await close(a, "A\r\n")).toBe(false);
  expect((await rust(page)).unreadable).toEqual([A]);
  await page.evaluate(() => (window.rustModel.unreadable = []));
  await stillOpen();
  expect(await check(page)).toEqual([gone(a)]);

  // A reload that was asked for settles it: it closes, as any document
  // whose file holds its text, and its copy goes.
  await outside.change(page, A, "someone else's, again\r\n");
  expect(await reload(page, a)).toBe("someone else's, again\r\n");
  expect(await close(a, "someone else's, again\r\n")).toBe(true);
  expect((await rust(page)).kept).toEqual([]);

  // Found missing by a save's check, with no check having said so; a
  // save that was agreed to settles it too.
  const b = await open(page, B);
  await outside.remove(page, B);
  expect(await save(page, b, "mine\r\n")).toBe("deleted");
  await outside.change(page, B, "someone else's\r\n");
  expect(await close(b, "B\n")).toBe(false);
  expect(await check(page)).toEqual([changed(b)]);
  expect(await save(page, b, "mine\r\n")).toBe("changed");
  expect(typeof (await save(page, b, "mine\r\n", true))).toBe("number");
  expect(await close(b, "mine\r\n")).toBe(true);
  expect((await rust(page)).documents).toEqual([]);
});

test("a close nobody was asked about compares the file's text with the tab's own, not their length and checksum, which Save and the checks go by: another text with the same ones is refused, and so is a tab that doesn't hold its file's text", async ({
  page,
}) => {
  const [mine, theirs] = TWINS;
  await start(page, { [A]: mine, [B]: mine });
  const a = await open(page, A);
  const b = await open(page, B);
  const close = (id: number, text: string) =>
    call<boolean>(page, "closeDocument", id, { unchanged: text });
  expect(await keep(page, a, 1, mine)).toBe(true);
  const kept = (await rust(page)).kept;

  // The checksum is Rust's (recovery.rs, `the_checksum_is_fnv_1a`): the
  // model tells the two texts apart no better than Rust does. So no check
  // tells of the other text, and Save writes over it unasked, as in Rust.
  await outside.change(page, A, theirs);
  expect(await check(page)).toEqual([]);
  expect(await close(a, mine)).toBe(false);
  let model = await rust(page);
  expect(model.documents.map((doc) => doc.id)).toEqual([a, b]);
  expect(model.kept).toEqual(kept);
  expect(model.files[A]).toBe(theirs);
  expect(await went(page, a)).toBe(true);
  expect(await reloadReply(page, a, true)).toHaveProperty("gone");
  expect(await check(page)).toEqual([unchanged(a)]);
  // The reload the user asked for brings the other text, and the tab
  // that holds it closes.
  expect(await reload(page, a)).toBe(theirs);
  expect(await close(a, mine)).toBe(false);
  expect(await reload(page, a)).toBe(theirs);
  expect(await close(a, theirs)).toBe(true);

  // A tab that holds other text than its file stays, whatever it was
  // taken for: the text compared is the tab's.
  expect(await close(b, theirs)).toBe(false);
  model = await rust(page);
  expect(model.documents.map((doc) => doc.id)).toEqual([b]);
  expect(model.files[B]).toBe(mine);
  expect(model.closedWith).toEqual([mine, mine, theirs, theirs]);
});

test("a reload that can't read the file, or of an untitled or closed document, changes nothing", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  expect(await keep(page, a, 1, "typed\n")).toBe(true);
  const kept = (await rust(page)).kept;
  const refused = () => refusal(page, "reloadDocument", a, false);

  // No file: said apart from a refusal, with nothing changed either.
  await outside.remove(page, A);
  expect(await reloadReply(page, a)).toEqual({
    gone: `${A}: No such file or directory (os error 2), so it wasn't reloaded, and nothing was changed`,
  });
  await outside.change(page, A, "A, changed\r\n");
  await page.evaluate((path) => window.rustModel.unreadable.push(path), A);
  expect(await refused()).toContain("so it wasn't reloaded");
  await page.evaluate((path) => window.rustModel.notUtf8.push(path), A);
  expect(await refused()).toContain("not valid UTF-8");
  await page.evaluate(() => (window.rustModel.failMarks = true));
  await page.evaluate(() => (window.rustModel.notUtf8 = []));
  expect(await refused()).toContain("reloading again is safe");
  await page.evaluate(() => (window.rustModel.failMarks = false));
  // The copy is as it was, and Save still checks what was opened.
  let model = await rust(page);
  expect(model.kept).toEqual(kept);
  expect(model.documents[0]).toMatchObject({ id: a, disk: "A\r\n" });
  expect(await check(page)).toEqual([changed(a)]);

  const untitled = await call<Files.LoadedDocument>(page, "newFile");
  expect(await refusal(page, "reloadDocument", untitled.id, false)).toBe(
    NO_FILE_TO_RELOAD,
  );
  await call(page, "closeDocument", a, "discard");
  expect(await refused()).toBe(NOT_RELOADED);
  // Save's refusal of the same id, for comparison.
  expect(await refusal(page, "saveFile", a, "x", false)).toBe(CLOSED);
  model = await rust(page);
  expect(model.files[A]).toBe("A, changed\r\n");
  expect(await check(page)).toEqual([]);
});
