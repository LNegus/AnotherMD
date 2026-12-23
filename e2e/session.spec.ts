import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import { installRust, type ModelSession, rust } from "./rust.ts";

// The session and the recently closed tabs (src-tauri/src/session.rs),
// driven through src/files.ts's wrappers against the model of the Rust
// commands (e2e/rust.ts), with no App: the page is the editor harness,
// which calls no command itself, so each call here is the only one. The
// App's own use of them is in its own specs. Each race defers a call
// before the model sees it (`defer`), or holds a reply (`hold`), and
// checks that no file is open twice and nothing restored or reopened is
// lost.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const GONE = "/fake/gone.md";
const FILES = { [A]: "A\n", [B]: "B\n", [C]: "C\r\n" };

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A session file as Rust writes it: the files' tabs, and the active one's index. */
const session = (paths: string[], active: number | null): ModelSession => ({
  version: 1,
  tabs: paths.map((path) => ({ path })),
  active,
});

/** Start the app with `files`, and the session the last start left. */
async function start(
  page: Page,
  last: ModelSession | null = null,
  files: Record<string, string> = FILES,
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...files }, [], null, last);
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

const restoreSession = (page: Page) =>
  call<Files.RestoredSession>(page, "restoreSession");
const reopenClosed = (page: Page) =>
  call<Files.Reopened | null>(page, "reopenClosed");
const setTabs = (page: Page, ids: number[], active: number | null) =>
  call<void>(page, "setTabs", ids, active, []);
const closeDocument = (page: Page, id: number) =>
  call<void>(page, "closeDocument", id, "discard");

/** Open `path` from the open dialog: the new document. */
async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  const loaded = await call<Files.Loaded | null>(page, "openFile");
  if (!loaded || !("id" in loaded)) throw new Error(`${path} didn't open anew`);
  return loaded;
}

/** The session file, and how many times Rust has written it. */
async function sessionFile(page: Page) {
  const model = await rust(page);
  return { session: model.session, writes: model.sessionWrites };
}

test("a restore opens the last session's files in order, names one that has gone, and answers once", async ({
  page,
}) => {
  await start(page, session([A, GONE, C], 1));
  const restored = await restoreSession(page);
  expect(restored).toEqual({
    opened: [
      { id: 1, path: A, contents: "A\n", recovery: [] },
      { id: 2, path: C, contents: "C\r\n", recovery: [] },
    ],
    failed: [
      {
        path: GONE,
        reason: `${GONE} is no longer there: it was moved or deleted`,
      },
    ],
    // The active tab's file has gone: the next one that came back.
    active: 2,
    // Nothing was kept: every tab came back from its file.
    kept: [],
    tabs: [1, 2],
    activeTab: 2,
    damaged: [],
    again: false,
    gone: false,
  });
  const model = await rust(page);
  // Open, in no tab yet, and nothing written: the file still holds the
  // last session, until the tabs change.
  expect(model.documents.map((doc) => doc.path)).toEqual([A, C]);
  expect(model.tabs).toEqual([]);
  expect(model.restored).toBe(true);
  expect(model.lastSession).toBeNull();
  expect(await sessionFile(page)).toEqual({
    session: session([A, GONE, C], 1),
    writes: 0,
  });
  expect(model.files).toEqual(FILES);

  // Once per start, and once per page: asked again with the
  // same generation, nothing is opened, nothing changes, and it says the
  // page asking isn't newer than the live one (`gone`).
  expect(await restoreSession(page)).toEqual({
    opened: [],
    failed: [],
    active: null,
    kept: [],
    tabs: [],
    activeTab: null,
    damaged: [],
    again: false,
    gone: true,
  });
  expect((await rust(page)).documents).toHaveLength(2);
});

test("from the restore on, each change to the tabs' files saves the session, and nothing else does", async ({
  page,
}) => {
  await start(page, session([A], 0));
  // Before the restore: an open and its tab leave the file as it was.
  const early = await open(page, B);
  await setTabs(page, [early.id], early.id);
  expect(await sessionFile(page)).toEqual({
    session: session([A], 0),
    writes: 0,
  });

  const restored = await restoreSession(page);
  const a = restored.opened[0];
  if (!("id" in a)) throw new Error("A opened anew");
  expect((await sessionFile(page)).writes).toBe(0);
  await setTabs(page, [early.id, a.id], a.id);
  expect(await sessionFile(page)).toEqual({
    session: session([B, A], 1),
    writes: 1,
  });

  // No change: the same tabs, an unsaved-changes report, New, and an
  // untitled tab made active, which falls to the next file's tab, A.
  await setTabs(page, [early.id, a.id], a.id);
  await call(page, "setModified", a.id, true);
  const untitled = await call<Files.LoadedDocument>(page, "newFile");
  await setTabs(page, [early.id, untitled.id, a.id], untitled.id);
  expect((await sessionFile(page)).writes).toBe(1);

  // Save As B's document onto C: C in its place.
  await page.evaluate((C) => window.rustModel.savePicks.push(C), C);
  await call(page, "saveFileAs", early.id, "B saved as C\n");
  expect(await sessionFile(page)).toEqual({
    session: session([C, A], 1),
    writes: 2,
  });
  // A close: the active tab is still the untitled one, now last but for
  // nothing after it, so the one before.
  await closeDocument(page, a.id);
  expect(await sessionFile(page)).toEqual({
    session: session([C], 0),
    writes: 3,
  });
  // An open: in the session before its tab is, after the tabs.
  const b = await open(page, B);
  expect(await sessionFile(page)).toEqual({
    session: session([C, B], 1),
    writes: 4,
  });
  await setTabs(page, [b.id, early.id, untitled.id], b.id);
  expect(await sessionFile(page)).toEqual({
    session: session([B, C], 0),
    writes: 5,
  });
});

test("a closed tab reopens newest first, with the id it had, past files gone, and one open again comes back as its document", async ({
  page,
}) => {
  await start(page);
  const docs = [await open(page, A), await open(page, B), await open(page, C)];
  for (const doc of docs) await closeDocument(page, doc.id);
  expect((await rust(page)).closedTabs).toEqual([
    { id: 3, path: C },
    { id: 2, path: B },
    { id: 1, path: A },
  ]);
  // C has gone, and B is open again, from the open dialog.
  await page.evaluate((C) => delete window.rustModel.files[C], C);
  const b = await open(page, B);

  // B, past C, as the document that has it: nothing read.
  expect(await reopenClosed(page)).toEqual({
    closed: 2,
    document: { alreadyOpen: b.id, path: B },
  });
  expect(await reopenClosed(page)).toEqual({
    closed: 1,
    document: { id: 5, path: A, contents: "A\n", recovery: [] },
  });
  // C was dropped on the way, and B is off the list.
  expect(await reopenClosed(page)).toBeNull();
  let model = await rust(page);
  expect(model.reopens).toEqual([B, A, "none"]);
  expect(model.closedTabs).toEqual([]);
  expect(model.documents.map((doc) => doc.path)).toEqual([B, A]);

  // B closed again comes back; an untitled document closed doesn't.
  await closeDocument(page, b.id);
  const untitled = await call<Files.LoadedDocument>(page, "newFile");
  await closeDocument(page, untitled.id);
  const reopened = await reopenClosed(page);
  expect(reopened?.closed).toBe(b.id);
  expect(reopened?.document.path).toBe(B);
  expect(await reopenClosed(page)).toBeNull();
  model = await rust(page);
  expect(model.files).toEqual({ [A]: "A\n", [B]: "B\n" });
});

test("the closed list keeps the last 20, and a file closed twice is in it once", async ({
  page,
}) => {
  const paths = Array.from({ length: 22 }, (_, i) => `/fake/${i}.md`);
  await start(
    page,
    null,
    Object.fromEntries(paths.map((path, i) => [path, `${i}\n`])),
  );
  const ids: number[] = [];
  for (const path of paths) ids.push((await open(page, path)).id);
  for (const id of ids) await closeDocument(page, id);
  // 0.md again, closed again: at the front, once.
  const again = await open(page, paths[0]);
  await closeDocument(page, again.id);
  const closed = (await rust(page)).closedTabs;
  expect(closed).toHaveLength(20);
  expect(closed[0]).toEqual({ id: again.id, path: paths[0] });

  const back: string[] = [];
  for (let reopened = await reopenClosed(page); reopened; ) {
    back.push(reopened.document.path ?? "");
    reopened = await reopenClosed(page);
  }
  expect(back).toEqual([paths[0], ...paths.slice(3).reverse()]);
});

// Race orders.

test("a reopen reaching Rust after its file was opened again gives back that document, and the next goes further back", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await closeDocument(page, a.id);
  await closeDocument(page, b.id);

  await page.evaluate(() => (window.rustModel.defer = "reopen_closed"));
  const reopening = reopenClosed(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  // The user opens B from the dialog meanwhile.
  const bAgain = await open(page, B);
  await page.evaluate(() => window.rustModel.resume());
  expect(await reopening).toEqual({
    closed: b.id,
    document: { alreadyOpen: bAgain.id, path: B },
  });
  // Nothing read: one document per file.
  expect((await rust(page)).documents.map((doc) => doc.id)).toEqual([
    bAgain.id,
  ]);
  const reopened = await reopenClosed(page);
  expect(reopened?.closed).toBe(a.id);
  expect(reopened?.document.path).toBe(A);
  expect(await reopenClosed(page)).toBeNull();
});

test("a reopen before a close has reached Rust reopens nothing twice", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  await page.evaluate(() => (window.rustModel.defer = "close_document"));
  const closing = closeDocument(page, a.id);
  await page.waitForFunction(() => window.rustModel.defer === null);
  // A is still open in Rust: nothing to reopen.
  expect(await reopenClosed(page)).toBeNull();
  await page.evaluate(() => window.rustModel.resume());
  await closing;
  const reopened = await reopenClosed(page);
  expect(reopened?.closed).toBe(a.id);
  expect((await rust(page)).documents.map((doc) => doc.path)).toEqual([A]);
});

test("a file opened while the restore is on its way comes back as its document", async ({
  page,
}) => {
  await start(page, session([A, B], 1));
  await page.evaluate(() => (window.rustModel.defer = "restore_session"));
  const restoring = restoreSession(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  const b = await open(page, B);
  await page.evaluate(() => window.rustModel.resume());
  expect(await restoring).toEqual({
    opened: [
      { id: 2, path: A, contents: "A\n", recovery: [] },
      { alreadyOpen: b.id, path: B },
    ],
    failed: [],
    active: b.id,
    kept: [],
    tabs: [2, b.id],
    activeTab: b.id,
    damaged: [],
    again: false,
    gone: false,
  });
  expect((await rust(page)).documents.map((doc) => doc.path)).toEqual([B, A]);
});

test("of two restores at once from one page, only the first opens anything", async ({
  page,
}) => {
  await start(page, session([A, B], 0));
  // The first one's reply is held after Rust has opened the files.
  await page.evaluate(() => (window.rustModel.hold = "restore_session"));
  const first = restoreSession(page);
  await page.waitForFunction(() => window.rustModel.restores === 1);
  expect(await restoreSession(page)).toEqual({
    opened: [],
    failed: [],
    active: null,
    kept: [],
    tabs: [],
    activeTab: null,
    damaged: [],
    again: false,
    gone: true,
  });
  await page.evaluate(() => window.rustModel.release());
  const restored = await first;
  expect(restored.opened.map((doc) => doc.path)).toEqual([A, B]);
  expect(restored.active).toBe(1);
  expect((await rust(page)).documents).toHaveLength(2);
});

test("a restore refused before Rust saw it leaves the session to the next call", async ({
  page,
}) => {
  await start(page, session([A], 0));
  await page.evaluate(() => (window.rustModel.reject = "restore_session"));
  await expect(restoreSession(page)).rejects.toThrow(
    "restore_session was refused",
  );
  const model = await rust(page);
  expect(model.restored).toBe(false);
  expect(model.documents).toEqual([]);
  const restored = await restoreSession(page);
  expect(restored.opened.map((doc) => doc.path)).toEqual([A]);
  expect(restored.active).toBe(1);
});

test("a tab closed while a reopen's reply is on its way is still there to reopen", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await closeDocument(page, a.id);
  // Rust has reopened A; its reply is held while B's tab closes.
  await page.evaluate(() => (window.rustModel.hold = "reopen_closed"));
  const reopening = reopenClosed(page);
  await page.waitForFunction(() => window.rustModel.reopens.length === 1);
  await closeDocument(page, b.id);
  await page.evaluate(() => window.rustModel.release());
  expect((await reopening)?.closed).toBe(a.id);
  const next = await reopenClosed(page);
  expect(next?.closed).toBe(b.id);
  expect((await rust(page)).documents.map((doc) => doc.path)).toEqual([A, B]);
});
