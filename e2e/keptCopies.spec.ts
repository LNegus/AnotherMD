import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import type * as Keep from "../src/keep.ts";
import { installRecent } from "./recentModel.ts";
import {
  installRust,
  type ModelKept,
  type ModelSession,
  NO_FILE,
  rust,
  UNSAVED_FOLDER,
} from "./rust.ts";

// Unsaved text kept as it's typed (src-tauri/src/keep.rs), driven through
// src/files.ts's wrappers against the model of the Rust commands
// (e2e/rust.ts), with no App: the page is the editor harness, which calls
// no command itself. The App uses these too; its specs (e2e/keep*.spec.ts)
// start the app again with the disk as it was left (`restarts`), as these
// do.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const FILES = { [A]: "A\r\n", [B]: "B\n" };

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Start the app, with the disk the last run left if `restarts`. */
async function start(
  page: Page,
  options: {
    session?: ModelSession | null;
    kept?: ModelKept[];
    restarts?: boolean;
  } = {},
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [], null, options.session ?? null, {
    kept: options.kept ?? [],
    restarts: options.restarts ?? false,
  });
  await page.goto("/e2e/harness.html");
}

/** Start the app again: closed, or killed, with the disk as it was left. */
async function restart(page: Page) {
  await page.reload();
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

/** Keep `text` for document `id` as of edit `edit`, encoded in the page. */
function keep(page: Page, id: number, edit: number, text: string) {
  return page.evaluate(
    async ({ url, id, edit, text }) => {
      const files = (await import(/* @vite-ignore */ url)) as typeof Files;
      return files.keepUnsaved(id, edit, new TextEncoder().encode(text));
    },
    { url: "/src/files.ts", id, edit, text },
  );
}

const restoreSession = (page: Page) =>
  call<Files.RestoredSession>(page, "restoreSession");
const setTabs = (page: Page, ids: number[], active: number | null) =>
  call<void>(page, "setTabs", ids, active, []);

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  const loaded = await call<Files.Loaded | null>(page, "openFile");
  if (!loaded || !("id" in loaded)) throw new Error(`${path} didn't open anew`);
  return loaded.id;
}

const newFile = async (page: Page) =>
  (await call<Files.LoadedDocument>(page, "newFile")).id;

/** The copies in the model's folder: each one's file and text. */
async function copies(page: Page) {
  return (await rust(page)).kept.map(({ path, text }) => ({ path, text }));
}

test("a keep keeps the text exactly, replaces the copy, and drops an older or saved edit's", async ({
  page,
}) => {
  await start(page);
  await restoreSession(page);
  const a = await open(page, A);
  const untitled = await newFile(page);
  expect(await keep(page, a, 2, "A typed\r\ncafé \u{1f600}\r\n")).toBe(
    true,
  );
  expect(await keep(page, untitled, 1, "untitled\n")).toBe(true);
  expect(await copies(page)).toEqual([
    { path: A, text: "A typed\r\ncafé \u{1f600}\r\n" },
    { path: null, text: "untitled\n" },
  ]);
  // Again: the copy replaced, under the same name.
  const name = (await rust(page)).kept[0].name;
  expect(await keep(page, a, 3, "A typed more\r\n")).toBe(true);
  // Older, or the same edit again: nothing kept.
  expect(await keep(page, a, 2, "older")).toBe(false);
  expect(await keep(page, a, 3, "same edit")).toBe(false);
  let model = await rust(page);
  expect(model.kept[0]).toMatchObject({ name, text: "A typed more\r\n" });
  expect(model.keeps.map((k) => [k.openId, k.edit, k.result])).toEqual([
    [a, 2, "kept"],
    [untitled, 1, "kept"],
    [a, 3, "kept"],
    [a, 2, "dropped"],
    [a, 3, "dropped"],
  ]);
  // The session names each tab's copy, untitled tabs included.
  await setTabs(page, [untitled, a], a);
  expect(model.files).toEqual(FILES);
  model = await rust(page);
  expect(model.session).toEqual({
    version: 1,
    tabs: [{ unsaved: model.kept[1].name }, { path: A, unsaved: name }],
    active: 1,
  });

  // Saved as of edit 3: the copy goes, and a keep of edit 3 that arrives
  // later keeps nothing.
  expect(await call(page, "saveFile", a, "A typed more\r\n", false, 3)).toBe(
    14,
  );
  expect(await copies(page)).toEqual([{ path: null, text: "untitled\n" }]);
  expect(await keep(page, a, 3, "A typed more\r\n")).toBe(false);
  // A keep of a later edit than a save's stays.
  expect(await keep(page, a, 5, "five")).toBe(true);
  expect(await call(page, "saveFile", a, "four", false, 4)).toBe(4);
  expect((await copies(page))[1]).toEqual({ path: A, text: "five" });
  // A report that it has no unsaved changes again (an undo back to the
  // saved text) removes nothing; the saved text is then kept in the copy's
  // place.
  await call(page, "setModified", a, false);
  expect((await copies(page))[1]).toEqual({ path: A, text: "five" });
  expect(await keep(page, a, 6, "four")).toBe(true);
  expect((await copies(page))[1]).toEqual({ path: A, text: "four" });
  // Don't Save as the window closes, for the text as of edit 6: the copy
  // goes.
  await call(page, "discardUnsaved", a, 6);
  expect(await copies(page)).toEqual([{ path: null, text: "untitled\n" }]);
  // Closed: its copy goes, whatever it holds.
  await call(page, "closeDocument", untitled, "discard");
  expect(await copies(page)).toEqual([]);
  expect((await rust(page)).session?.tabs).toEqual([{ path: A }]);
});

test("a keep that fails, or names a closed document, keeps nothing new", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  expect(await keep(page, a, 1, "first")).toBe(true);
  await page.evaluate(() => (window.rustModel.failNextKeep = "disk full"));
  await expect(keep(page, a, 2, "second")).rejects.toThrow(
    `${A}: its unsaved text couldn't be kept in ${UNSAVED_FOLDER}: disk full`,
  );
  expect(await copies(page)).toEqual([{ path: A, text: "first" }]);
  // The next keep of that edit is kept.
  expect(await keep(page, a, 2, "second")).toBe(true);
  await call(page, "closeDocument", a, "discard");
  await expect(keep(page, a, 3, "third")).rejects.toThrow(
    "that document has been closed",
  );
  expect(await copies(page)).toEqual([]);
});

test("a keep arriving after a save of its text, or a close, leaves no copy", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const b = await open(page, B);
  // On its way to Rust while the save of the same text lands.
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  const late = keep(page, a, 1, "typed");
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await call(page, "saveFile", a, "typed", false, 1)).toBe(5);
  await page.evaluate(() => window.rustModel.resume());
  expect(await late).toBe(false);
  // Its reply held while the document closes: the copy goes with it.
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  const held = keep(page, b, 1, "typed in B");
  await page.waitForFunction(() => window.rustModel.keeps.length === 2);
  await call(page, "closeDocument", b, "discard");
  await page.evaluate(() => window.rustModel.release());
  expect(await held).toBe(true);
  expect(await copies(page)).toEqual([]);
  // On its way to Rust when the document closes: refused.
  const c = await open(page, B);
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  const closing = keep(page, c, 1, "typed again").catch(String);
  await page.waitForFunction(() => window.rustModel.defer === null);
  await call(page, "closeDocument", c, "discard");
  await page.evaluate(() => window.rustModel.resume());
  expect(await closing).toContain("that document has been closed");
  expect(await copies(page)).toEqual([]);
  expect((await rust(page)).files).toEqual({ ...FILES, [A]: "typed" });
});

test("starting again gives each tab back with its kept text, in order, writing to no file", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  const untitled = await newFile(page);
  const empty = await newFile(page);
  await setTabs(page, [b, untitled, a, empty], untitled);
  await keep(page, untitled, 1, "untitled typed\r\n");
  await keep(page, a, 1, "A typed\r\n");
  // Changed outside the app before the next start.
  await page.evaluate((B) => (window.rustModel.files[B] = "B changed\n"), B);

  // Killed, and started again: nothing was flushed but what was kept.
  await restart(page);
  expect((await rust(page)).documents).toEqual([]);
  const restored = await restoreSession(page);
  expect(restored).toEqual({
    opened: [{ id: 1, path: B, contents: "B changed\n", recovery: [] }],
    failed: [],
    active: 1,
    kept: [
      {
        id: 2,
        path: null,
        contents: "untitled typed\r\n",
        file: null,
        keptFor: null,
        recovery: [],
      },
      {
        id: 3,
        path: A,
        contents: "A typed\r\n",
        file: "unchanged",
        keptFor: null,
        recovery: [],
      },
    ],
    tabs: [1, 2, 3],
    activeTab: 2,
    damaged: [],
    again: false,
    gone: false,
  });
  const model = await rust(page);
  expect(model.files).toEqual({ ...FILES, [B]: "B changed\n" });
  // Unsaved, and each copy stays its tab's own.
  expect(model.documents.map((doc) => doc.modified)).toEqual([
    false,
    true,
    true,
  ]);
  expect(model.kept.map((copy) => copy.owner)).toEqual([model.run, model.run]);
  expect(model.keeping.filter((k) => k.hasCopy).map((k) => k.id)).toEqual([
    2, 3,
  ]);
  // A's file changed since: its Save asks first.
  await page.evaluate((A) => (window.rustModel.files[A] = "A changed\n"), A);
  expect(await call(page, "saveFile", 3, "A typed\r\n", false, 0)).toBe(
    "changed",
  );
  expect((await rust(page)).kept).toHaveLength(2);
});

test("copies the session doesn't name come back last and untitled, and damaged or running ones stay", async ({
  page,
}) => {
  const other = "1700000000000-42-0";
  await start(page, {
    session: { version: 1, tabs: [{ path: A }], active: 0 },
    kept: [
      { name: `${other}-1.unsaved`, path: A, disk: "A\r\n", text: "A kept", owner: other },
      { name: `${other}-2.unsaved`, path: B, disk: "B before\n", text: "B kept", owner: other },
      { name: `${other}-3.unsaved`, path: null, disk: null, text: "damaged", owner: other, damaged: true },
      { name: "1700000000001-43-0-1.unsaved", path: null, disk: null, text: "running", owner: "1700000000001-43-0", running: true },
    ],
  });
  const restored = await restoreSession(page);
  expect(restored.opened).toEqual([
    { id: 1, path: A, contents: "A\r\n", recovery: [] },
  ]);
  expect(restored.kept).toEqual([
    { id: 2, path: null, contents: "A kept", file: null, keptFor: A, recovery: [] },
    { id: 3, path: null, contents: "B kept", file: null, keptFor: B, recovery: [] },
  ]);
  expect(restored.tabs).toEqual([1, 2, 3]);
  expect(restored.activeTab).toBe(1);
  expect(restored.damaged).toEqual([
    {
      path: `${UNSAVED_FOLDER}/${other}-3.unsaved`,
      reason: `${UNSAVED_FOLDER}/${other}-3.unsaved: this kept unsaved text is damaged: it doesn't match its length or checksum, so it wasn't restored; it is still there`,
    },
  ]);
  expect((await rust(page)).kept.map((copy) => copy.text)).toEqual([
    "A kept",
    "B kept",
    "damaged",
    "running",
  ]);
});

test("Don't Save for an earlier edit, or a save of one, arriving after a later edit's keep leaves that copy", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  expect(await keep(page, a, 3, "three")).toBe(true);
  // Sent before the keep of 5, arriving after it.
  await page.evaluate(() => (window.rustModel.defer = "set_modified"));
  const late = call(page, "discardUnsaved", a, 4);
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await keep(page, a, 5, "five")).toBe(true);
  await page.evaluate(() => window.rustModel.resume());
  await late;
  expect(await copies(page)).toEqual([{ path: A, text: "five" }]);
  // A save of edit 4 whose reply is held while edit 6 is kept.
  await page.evaluate(() => (window.rustModel.hold = "save_file"));
  const saving = call(page, "saveFile", a, "four", false, 4);
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  expect(await keep(page, a, 6, "six")).toBe(true);
  await page.evaluate(() => window.rustModel.release());
  expect(await saving).toBe(4);
  expect(await copies(page)).toEqual([{ path: A, text: "six" }]);
  expect((await rust(page)).files[A]).toBe("four");
  // A save of edit 7 still on its way while edit 8 is kept: the copy
  // stays, checked from then on against what the save wrote.
  await page.evaluate(() => (window.rustModel.defer = "save_file"));
  const onItsWay = call(page, "saveFile", a, "seven", false, 7);
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await keep(page, a, 8, "eight")).toBe(true);
  expect((await rust(page)).kept[0]).toMatchObject({ disk: "four" });
  await page.evaluate(() => window.rustModel.resume());
  expect(await onItsWay).toBe(5);
  expect((await rust(page)).kept).toMatchObject([
    { path: A, disk: "seven", text: "eight" },
  ]);
});

test("a later edit's copy that stays through a Save or a Save As comes back for the file as saved", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  const untitled = await newFile(page);
  await setTabs(page, [a, b, untitled], a);
  // Each kept as of edit 2 while its save of edit 1 is on its way.
  await keep(page, a, 2, "newer C edits\r\n");
  await keep(page, b, 2, "newer B edits\n");
  await keep(page, untitled, 2, "newer D edits\n");
  const D = "/fake/D.md";
  await page.evaluate((picks) => window.rustModel.savePicks.push(...picks), [
    C,
    D,
  ]);
  expect(await call(page, "saveFileAs", a, "older C snapshot\r\n", 1)).toEqual(
    { bytes: 18, path: C },
  );
  expect(await call(page, "saveFile", b, "older B snapshot\n", false, 1)).toBe(
    17,
  );
  expect(await call(page, "saveFileAs", untitled, "older D snapshot\n", 1)).toEqual(
    { bytes: 17, path: D },
  );
  // The copies stay, with the later text, for the files as saved.
  const names = (await rust(page)).kept.map((copy) => copy.name);
  expect((await rust(page)).kept).toMatchObject([
    { path: C, disk: "older C snapshot\r\n", text: "newer C edits\r\n" },
    { path: B, disk: "older B snapshot\n", text: "newer B edits\n" },
    { path: D, disk: "older D snapshot\n", text: "newer D edits\n" },
  ]);
  expect((await rust(page)).session?.tabs).toEqual([
    { path: C, unsaved: names[0] },
    { path: B, unsaved: names[1] },
    { path: D, unsaved: names[2] },
  ]);
  // B is put back, outside the app, to what it held before its save.
  await page.evaluate((B) => (window.rustModel.files[B] = "B\n"), B);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.opened).toEqual([]);
  expect(restored.kept).toEqual([
    { id: 1, path: C, contents: "newer C edits\r\n", file: "unchanged", keptFor: null, recovery: [] },
    { id: 2, path: B, contents: "newer B edits\n", file: "changed", keptFor: null, recovery: [] },
    { id: 3, path: D, contents: "newer D edits\n", file: "unchanged", keptFor: null, recovery: [] },
  ]);
  // Save writes the file saved to, never the one the document had before,
  // and asks about the one changed since.
  expect(await call(page, "saveFile", 1, "newer C edits\r\n", false, 0)).toBe(15);
  expect(await call(page, "saveFile", 2, "newer B edits\n", false, 0)).toBe(
    "changed",
  );
  expect(await call(page, "saveFile", 3, "newer D edits\n", false, 0)).toBe(14);
  expect((await rust(page)).files).toEqual({
    [A]: "A\r\n",
    [B]: "B\n",
    [C]: "newer C edits\r\n",
    [D]: "newer D edits\n",
  });
});

/** A keeper in the page, with one tab whose text the test sets. */
interface WithKeeper {
  kept: { keeper: Keep.Keeper; text: string };
}

/** Follow document `id` with a keeper of its own, from `text`. */
function follow(page: Page, id: number, text: string, modified: boolean) {
  return page.evaluate(
    async ({ url, id, text, modified }) => {
      const { Keeper } = (await import(/* @vite-ignore */ url)) as typeof Keep;
      const kept = { keeper: new Keeper(), text };
      kept.keeper.add(id, {
        read: () => kept.text,
        length: text.length,
        modified,
      });
      (window as unknown as WithKeeper).kept = kept;
    },
    { url: "/src/keep.ts", id, text, modified },
  );
}

/** Type in the followed tab: its text becomes `text`. Returns the edit. */
function typed(page: Page, id: number, text: string) {
  return page.evaluate(
    ({ id, text }) => {
      const { kept } = window as unknown as WithKeeper;
      kept.text = text;
      return kept.keeper.edited(id, text.length, true);
    },
    { id, text },
  );
}

/** Flush the page's keeper: the tabs that failed. */
const flush = (page: Page) =>
  page.evaluate(async () =>
    (await (window as unknown as WithKeeper).kept.keeper.flush()).map(
      ({ id }) => id,
    ),
  );

test("a tab followed with unsaved text that isn't kept is on disk after a flush, and comes back", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const id = await newFile(page);
  await follow(page, id, "unsaved initial text\r\n", true);
  await call(page, "setModified", id, true);
  await setTabs(page, [id], id);
  expect(await flush(page)).toEqual([]);
  const model = await rust(page);
  expect(model.keeps).toEqual([
    { openId: id, edit: 1, text: "unsaved initial text\r\n", result: "kept" },
  ]);
  expect(await copies(page)).toEqual([
    { path: null, text: "unsaved initial text\r\n" },
  ]);
  expect(model.session?.tabs).toEqual([{ unsaved: model.kept[0].name }]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.kept).toEqual([
    {
      id: 1,
      path: null,
      contents: "unsaved initial text\r\n",
      file: null,
      keptFor: null,
      recovery: [],
    },
  ]);
  expect(restored.tabs).toEqual([1]);
});

test("a copy that can't be written again after a save stays, and the keeper has it kept whole again", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  await setTabs(page, [a], a);
  await follow(page, a, "A\r\n", false);
  expect(await typed(page, a, "one")).toBe(1);
  expect(await typed(page, a, "two")).toBe(2);
  expect(await flush(page)).toEqual([]);
  expect((await rust(page)).kept).toMatchObject([
    { path: A, disk: "A\r\n", text: "two" },
  ]);
  // The Save As of edit 1 ends; the copy can't be written again for C.
  await page.evaluate((C) => {
    window.rustModel.savePicks.push(C);
    window.rustModel.failNextRebind = true;
  }, C);
  expect(await call(page, "saveFileAs", a, "one", 1)).toEqual({
    bytes: 3,
    path: C,
  });
  // It stays as it was kept, for A, and the session doesn't name it.
  expect((await rust(page)).kept).toMatchObject([
    { path: A, disk: "A\r\n", text: "two" },
  ]);
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }]);
  // The keeper sends edit 2 again, which Rust keeps whole, for C.
  await page.evaluate(
    (id) => (window as unknown as WithKeeper).kept.keeper.saved(id, 1),
    a,
  );
  expect(await flush(page)).toEqual([]);
  expect((await rust(page)).keeps.map((k) => [k.edit, k.result])).toEqual([
    [2, "kept"],
    [2, "kept"],
  ]);
  expect((await rust(page)).kept).toMatchObject([
    { path: C, disk: "one", text: "two" },
  ]);
  expect((await rust(page)).session?.tabs).toEqual([
    { path: C, unsaved: (await rust(page)).kept[0].name },
  ]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.kept).toEqual([
    { id: 1, path: C, contents: "two", file: "unchanged", keptFor: null, recovery: [] },
  ]);
  expect((await rust(page)).files).toEqual({ ...FILES, [C]: "one" });
});

/** A Save that Rust refuses: its refusal. */
const refusedSave = (page: Page, id: number, text: string) =>
  call(page, "saveFile", id, text, false, 0).then(
    () => "written",
    (error: unknown) => String(error),
  );

test("killed before a copy that couldn't be written again is kept again, its text comes back untitled, and Save writes no file", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  expect(await keep(page, a, 2, "acknowledged newer text\r\n")).toBe(true);
  expect(await keep(page, b, 2, "newer B text\n")).toBe(true);
  // Save As of A's edit 1 to C, and Save of B's edit 1: neither copy can
  // be written again for what was saved.
  await page.evaluate((C) => window.rustModel.savePicks.push(C), C);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await call(page, "saveFileAs", a, "older snapshot\n", 1)).toEqual({
    bytes: 15,
    path: C,
  });
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await call(page, "saveFile", b, "older B snapshot\n", false, 1)).toBe(
    17,
  );
  // Both stay, as they were kept, and the session names neither.
  expect((await rust(page)).kept).toMatchObject([
    { path: A, disk: "A\r\n", text: "acknowledged newer text\r\n" },
    { path: B, disk: "B\n", text: "newer B text\n" },
  ]);
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }, { path: B }]);

  // Killed before another keep.
  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.opened).toEqual([
    { id: 1, path: C, contents: "older snapshot\n", recovery: [] },
    { id: 2, path: B, contents: "older B snapshot\n", recovery: [] },
  ]);
  expect(restored.kept).toEqual([
    { id: 3, path: null, contents: "acknowledged newer text\r\n", file: null, keptFor: A, recovery: [] },
    { id: 4, path: null, contents: "newer B text\n", file: null, keptFor: B, recovery: [] },
  ]);
  expect(restored.tabs).toEqual([1, 2, 3, 4]);
  // Untitled: Save writes nothing, and asks for Save As.
  for (const kept of restored.kept)
    expect(await refusedSave(page, kept.id, kept.contents)).toContain(NO_FILE);
  expect((await rust(page)).files).toEqual({
    [A]: "A\r\n",
    [B]: "older B snapshot\n",
    [C]: "older snapshot\n",
  });
});

test("a copy that can be neither written again nor removed after a save comes back untitled, and Save writes no file; one whose file holds its text goes at the next start", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  expect(await keep(page, a, 2, "acknowledged newer text\r\n")).toBe(true);
  expect(await keep(page, b, 2, "B as saved\n")).toBe(true);
  // The unsaved folder can't be changed: a Save As of A's edit 1 can
  // neither write its copy again nor remove it, and a Save of B's edit 2
  // can't remove B's.
  await page.evaluate((C) => {
    window.rustModel.savePicks.push(C);
    window.rustModel.failNextRebind = true;
    window.rustModel.failRemoves = true;
  }, C);
  expect(await call(page, "saveFileAs", a, "older snapshot\n", 1)).toEqual({
    bytes: 15,
    path: C,
  });
  expect(await call(page, "saveFile", b, "B as saved\n", false, 2)).toBe(11);
  expect((await rust(page)).kept).toHaveLength(2);
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }, { path: B }]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.opened.map((opened) => opened.path)).toEqual([C, B]);
  // B's copy holds what B's file does, so the start removes it, now that
  // it can be removed.
  expect(restored.kept).toEqual([
    { id: 3, path: null, contents: "acknowledged newer text\r\n", file: null, keptFor: A, recovery: [] },
  ]);
  expect((await rust(page)).kept).toHaveLength(1);
  for (const kept of restored.kept)
    expect(await refusedSave(page, kept.id, kept.contents)).toContain(NO_FILE);
  expect((await rust(page)).files).toEqual({
    [A]: "A\r\n",
    [B]: "B as saved\n",
    [C]: "older snapshot\n",
  });
});

test("a save that writes nothing leaves a named copy named, and one that couldn't be written again unnamed", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  await setTabs(page, [a], a);
  expect(await keep(page, a, 2, "newer\n")).toBe(true);
  const name = (await rust(page)).kept[0].name;
  // A Save that fails, and one refused as A changed outside: still named.
  await page.evaluate(() => (window.rustModel.failNextWrite = "disk full"));
  expect(await refusedSave(page, a, "older\n")).toContain("disk full");
  expect((await rust(page)).session?.tabs).toEqual([{ path: A, unsaved: name }]);
  await page.evaluate((A) => (window.rustModel.files[A] = "A outside\n"), A);
  expect(await call(page, "saveFile", a, "older\n", false, 1)).toBe("changed");
  expect((await rust(page)).session?.tabs).toEqual([{ path: A, unsaved: name }]);
  await page.evaluate((A) => (window.rustModel.files[A] = "A\r\n"), A);
  // A Save As whose copy can't be written again, then a Save refused, and
  // one that fails: it stays unnamed.
  await page.evaluate((C) => {
    window.rustModel.savePicks.push(C);
    window.rustModel.failNextRebind = true;
  }, C);
  await call(page, "saveFileAs", a, "older\n", 1);
  await page.evaluate((C) => (window.rustModel.files[C] = "C outside\n"), C);
  expect(await call(page, "saveFile", a, "older\n", false, 1)).toBe("changed");
  await page.evaluate(() => (window.rustModel.failNextWrite = "disk full"));
  expect(await call(page, "saveFile", a, "older\n", true, 1).catch(String)).toContain(
    "disk full",
  );
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.kept).toEqual([
    { id: 2, path: null, contents: "newer\n", file: null, keptFor: A, recovery: [] },
  ]);
  expect((await rust(page)).files).toEqual({ ...FILES, [C]: "C outside\n" });
});

test("a copy that couldn't be written again after a save goes when its tab closes after Don't Save, or Don't Save is chosen for it as the window closes", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  expect(await keep(page, a, 2, "newer A\n")).toBe(true);
  expect(await keep(page, b, 2, "newer B\n")).toBe(true);
  await page.evaluate((C) => window.rustModel.savePicks.push(C), C);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  await call(page, "saveFileAs", a, "older A\n", 1);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  await call(page, "saveFile", b, "older B\n", false, 1);
  expect((await rust(page)).kept).toHaveLength(2);
  // Closed after Don't Save, and Don't Save as the window closes.
  await call(page, "closeDocument", a, "discard");
  await call(page, "discardUnsaved", b, 3);
  expect((await rust(page)).kept).toEqual([]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.kept).toEqual([]);
  expect(restored.opened.map((opened) => opened.path)).toEqual([B]);
});

test("orders around a copy that couldn't be written again after a save: the latest text is kept, for the file saved to", async ({
  page,
}) => {
  const saved = (id: number, edit: number) =>
    page.evaluate(
      ({ id, edit }) =>
        (window as unknown as WithKeeper).kept.keeper.saved(id, edit),
      { id, edit },
    );
  const lastKeeps = async (n: number) =>
    (await rust(page)).keeps.slice(-n).map((k) => [k.edit, k.result]);
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  await setTabs(page, [a], a);
  await follow(page, a, "A\r\n", false);
  expect(await typed(page, a, "one")).toBe(1);
  expect(await typed(page, a, "two")).toBe(2);
  expect(await flush(page)).toEqual([]);

  // 1. A Save As of edit 1 whose copy can't be written again, its reply
  // held while edit 3 is kept: that keep is kept whole, for C, and the
  // keeper's resend once the reply arrives is dropped.
  await page.evaluate((C) => {
    window.rustModel.savePicks.push(C);
    window.rustModel.failNextRebind = true;
    window.rustModel.hold = "save_file_as";
  }, C);
  const savingAs = call(page, "saveFileAs", a, "one", 1);
  await page.waitForFunction(() => window.rustModel.writes.length === 1);
  expect(await typed(page, a, "three")).toBe(3);
  expect(await flush(page)).toEqual([]);
  expect((await rust(page)).kept).toMatchObject([
    { path: C, disk: "one", text: "three" },
  ]);
  await page.evaluate(() => window.rustModel.release());
  await savingAs;
  await saved(a, 1);
  expect(await flush(page)).toEqual([]);
  expect(await lastKeeps(2)).toEqual([
    [3, "kept"],
    [3, "dropped"],
  ]);

  // 2. A Save of edit 3, sent before edits 4 and 5, lands after edit 4 is
  // kept and while edit 5's keep is on its way, and the copy can't be
  // written again: edit 5's keep, released after, is kept whole, for C.
  expect(await typed(page, a, "four")).toBe(4);
  expect(await flush(page)).toEqual([]);
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  expect(await typed(page, a, "five")).toBe(5);
  const flushing = flush(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await call(page, "saveFile", a, "three", false, 3)).toBe(5);
  await saved(a, 3);
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }]);
  await page.evaluate(() => window.rustModel.resume());
  expect(await flushing).toEqual([]);
  expect(await flush(page)).toEqual([]);
  expect(await lastKeeps(2)).toEqual([
    [5, "kept"],
    [5, "dropped"],
  ]);
  const name = (await rust(page)).kept[0].name;
  expect((await rust(page)).kept).toMatchObject([
    { path: C, disk: "three", text: "five" },
  ]);
  expect((await rust(page)).session?.tabs).toEqual([
    { path: C, unsaved: name },
  ]);

  // 3. A Save of edit 4 whose copy can't be written again, then the
  // keeper's resend of edit 5, still on its way when a Save of edit 5
  // lands: no copy is left, and the resend is dropped.
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await call(page, "saveFile", a, "four", false, 4)).toBe(4);
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  await saved(a, 4);
  const resending = flush(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  expect(await call(page, "saveFile", a, "five", false, 5)).toBe(4);
  await saved(a, 5);
  await page.evaluate(() => window.rustModel.resume());
  expect(await resending).toEqual([]);
  expect(await lastKeeps(1)).toEqual([[5, "dropped"]]);
  expect((await rust(page)).kept).toEqual([]);
  expect((await rust(page)).session?.tabs).toEqual([{ path: C }]);

  // 4. Killed while the resend after a Save of edit 6, whose copy of edit
  // 7 couldn't be written again, is on its way: the copy comes back
  // untitled, with edit 7's text, and C as saved.
  expect(await typed(page, a, "six")).toBe(6);
  expect(await typed(page, a, "seven")).toBe(7);
  expect(await flush(page)).toEqual([]);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await call(page, "saveFile", a, "six", false, 6)).toBe(3);
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  await saved(a, 6);
  void flush(page).catch(() => {});
  await page.waitForFunction(() => window.rustModel.defer === null);
  await restart(page);
  const restored = await restoreSession(page);
  expect(restored.opened.map((opened) => opened.path)).toEqual([C]);
  expect(restored.kept).toEqual([
    { id: 2, path: null, contents: "seven", file: null, keptFor: C, recovery: [] },
  ]);
  expect((await rust(page)).files).toEqual({ ...FILES, [C]: "six" });
});

test("killed with a keep's reply held, or a keep still on its way, the next start has what was kept", async ({
  page,
}) => {
  await start(page, { restarts: true });
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], b);
  expect(await keep(page, a, 1, "A kept")).toBe(true);
  // Kept, its reply never seen: on disk all the same.
  await page.evaluate(() => (window.rustModel.hold = "keep_unsaved"));
  void keep(page, b, 1, "B kept, reply held").catch(() => {});
  await page.waitForFunction(() => window.rustModel.keeps.length === 2);
  // Still on its way when the app is killed: never kept.
  await page.evaluate(() => (window.rustModel.defer = "keep_unsaved"));
  void keep(page, a, 2, "A on its way").catch(() => {});
  await page.waitForFunction(() => window.rustModel.defer === null);
  await restart(page);

  // A file opened, and kept, while the restore is on its way: this run's
  // own copy, which the restore leaves to its document.
  await page.evaluate(() => (window.rustModel.defer = "restore_session"));
  const restoring = restoreSession(page);
  await page.waitForFunction(() => window.rustModel.defer === null);
  const early = await newFile(page);
  expect(await keep(page, early, 1, "typed during the start")).toBe(true);
  await page.evaluate(() => window.rustModel.resume());
  const restored = await restoring;
  expect(restored.kept.map(({ path, contents }) => [path, contents])).toEqual([
    [A, "A kept"],
    [B, "B kept, reply held"],
  ]);
  expect(restored.activeTab).toBe(restored.kept[1].id);
  const model = await rust(page);
  expect(model.kept.map((copy) => copy.text)).toEqual([
    "A kept",
    "B kept, reply held",
    "typed during the start",
  ]);
  // From the restore on, the session names all three.
  await setTabs(page, [...restored.tabs, early], early);
  expect(
    (await rust(page)).session?.tabs.map((tab) => tab.unsaved !== undefined),
  ).toEqual([true, true, true]);
  expect((await rust(page)).files).toEqual(FILES);
});

test("a keep reaches the model with the recent files' model installed too", async ({
  page,
}) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES });
  await installRecent(page);
  await page.goto("/e2e/harness.html");
  const a = await open(page, A);
  expect(await keep(page, a, 1, "typed")).toBe(true);
  expect(await copies(page)).toEqual([{ path: A, text: "typed" }]);
});
