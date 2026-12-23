import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import { installRust, NO_FILE, rust, UNSAVED_FOLDER } from "./rust.ts";

// Kept unsaved text when Rust's own records can't be written, or the app
// stops part-way through a save or a close (src-tauri/src/keep.rs). A kept
// copy has a mark of its own, bound or loose, which a save writes before it
// writes the user's file, and which a start goes by: a copy never comes
// back as the unsaved text of a file its document has left. Driven through
// src/files.ts's wrappers against the model of the Rust commands
// (e2e/rust.ts), with no App, as keptCopies.spec.ts is; each start again
// has the disk as it was left.

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const FILES = { [A]: "A\r\n", [B]: "B\n" };

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function start(page: Page) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [], null, null, {
    kept: [],
    restarts: true,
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

/** Save As to `target`. */
async function saveAs(
  page: Page,
  id: number,
  target: string,
  text: string,
  edit: number,
) {
  await page.evaluate((path) => window.rustModel.savePicks.push(path), target);
  return call<Files.SavedAs | null>(page, "saveFileAs", id, text, edit);
}

/** What a command rejected with, or `done`. */
const refusal = (command: Promise<unknown>) =>
  command.then(
    () => "done",
    (error: unknown) => String(error),
  );

/** Take Rust's notices from now on: the page keeps the troubles it is told. */
async function listen(page: Page) {
  await page.evaluate(async (url) => {
    const files = (await import(/* @vite-ignore */ url)) as typeof Files;
    const told: string[] = [];
    Object.assign(window, { troublesTold: told });
    await files.listenForNotices((notice) => {
      if (notice.kind === "trouble") told.push(notice.message);
    });
  }, "/src/files.ts");
}

const told = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { troublesTold: string[] }).troublesTold,
  );

/** The kept tabs that came back: where, what for, and their text. */
const back = (restored: Files.RestoredSession) =>
  restored.kept.map(({ path, keptFor, contents }) => ({
    path,
    keptFor,
    contents,
  }));

const openedPaths = (restored: Files.RestoredSession) =>
  restored.opened.map((opened) => opened.path);

/**
 * Every tab that came back with kept text has unsaved changes, in Rust's
 * state, and one that came back untitled can't be saved without Save As.
 */
async function expectUnsavedAndSafe(
  page: Page,
  restored: Files.RestoredSession,
) {
  const model = await rust(page);
  for (const kept of restored.kept) {
    const doc = model.documents.find((doc) => doc.id === kept.id);
    expect(doc?.modified).toBe(true);
    if (kept.path === null)
      expect(
        await refusal(call(page, "saveFile", kept.id, kept.contents, false, 0)),
      ).toContain(NO_FILE);
  }
}

/** A.md open in the one tab, with edit 2 kept: its document's id. */
async function keptA(page: Page) {
  await start(page);
  await restoreSession(page);
  const a = await open(page, A);
  await setTabs(page, [a], a);
  expect(await keep(page, a, 2, "newer\n")).toBe(true);
  return a;
}

test("with the session unwritable and the copy not written again, a Save As never gives the copy back for the old file", async ({
  page,
}) => {
  const a = await keptA(page);
  await listen(page);
  const session = (await rust(page)).session;
  expect(session?.tabs).toEqual([{ path: A, unsaved: expect.any(String) }]);
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.failNextRebind = true;
  });
  expect(await saveAs(page, a, C, "older snapshot\n", 1)).toEqual({
    bytes: 15,
    path: C,
  });
  // The old session is still in its file, naming the copy for A; the copy
  // is as it was kept, but marked loose. The webview is told of both.
  let model = await rust(page);
  expect(model.session).toEqual(session);
  expect(model.kept).toMatchObject([
    { path: A, disk: "A\r\n", text: "newer\n", loose: true },
  ]);
  const troubles = await told(page);
  expect(troubles).toHaveLength(2);
  expect(troubles[0]).toContain("which tabs are open");
  expect(troubles[1]).toContain("couldn't be written again");
  expect(model.troubles).toEqual([]);

  // Stopped before another keep; the session can be written again.
  await restart(page);
  const restored = await restoreSession(page);
  expect(openedPaths(restored)).toEqual([A]);
  expect(back(restored)).toEqual([
    { path: null, keptFor: A, contents: "newer\n" },
  ]);
  expect(restored.kept[0].file).toBeNull();
  await expectUnsavedAndSafe(page, restored);
  // It is called Recovered, and Save As starts at the file it was kept for.
  await setTabs(page, restored.tabs, restored.kept[0].id);
  expect((await rust(page)).title).toBe("• Recovered — AnotherMD");
  expect(await saveAs(page, restored.kept[0].id, B + ".new", "newer\n", 0)).not
    .toBeNull();
  model = await rust(page);
  expect(model.saveDialogs.at(-1)).toEqual({ name: "A.md", folder: "/fake" });
  expect(model.files).toEqual({
    ...FILES,
    [C]: "older snapshot\n",
    [`${B}.new`]: "newer\n",
  });
  expect(model.kept).toEqual([]);
});

// A save, or a close, stopped at each point it reaches, as a crash would
// stop it, with the session writable and not: what the next start gives
// back. The same table as keep.rs's test of the real functions
// (`a_save_or_close_stopped_at_any_point_never_gives_a_copy_back_for_the_wrong_file`).
type Case = "save as" | "save" | "close";
const SAVING = [
  "marking",
  "writing",
  "written",
  "cleaned",
  "rebinding",
  "rebound",
  null,
];
const CLOSING = ["removing", "removed", null];

interface Back {
  kept: { path: string | null; keptFor: string | null }[];
  opened: string[];
}

function expected(kind: Case, stop: string | null, blocked: boolean): Back {
  const loose = [{ path: null, keptFor: A }];
  const boundA = [{ path: A, keptFor: null }];
  const boundC = [{ path: C, keptFor: null }];
  const recoveredC = [{ path: null, keptFor: C }];
  // Nothing has changed yet: the copy is its document's.
  if (stop === "marking" || stop === "removing")
    return { kept: boundA, opened: [] };
  if (kind === "close")
    return { kept: [], opened: stop === "removed" || blocked ? [A] : [] };
  // Marked loose, and the user's file not written.
  if (stop === "writing") return { kept: loose, opened: [A] };
  if (kind === "save") {
    // Written again for A as the save left it: the old session names it
    // for A, and so it is; the new one doesn't until the save has ended.
    if (stop === null || (stop === "rebound" && blocked))
      return { kept: boundA, opened: [] };
    return { kept: loose, opened: [A] };
  }
  // Save As: the session has the file saved to, if it could be written.
  const opened = blocked ? [A] : [C];
  if (stop === "rebound") return { kept: recoveredC, opened };
  if (stop === null)
    return blocked
      ? { kept: recoveredC, opened: [A] }
      : { kept: boundC, opened: [] };
  return { kept: loose, opened };
}

for (const kind of ["save as", "save", "close"] as const)
  for (const stop of kind === "close" ? CLOSING : SAVING)
    for (const blocked of [false, true])
      test(`a ${kind} ${stop === null ? "that ends" : `stopped at ${stop}`}, ${blocked ? "with the session unwritable" : "with the session writable"}, gives no copy back for the wrong file`, async ({
        page,
      }) => {
        const a = await keptA(page);
        await page.evaluate(
          ({ stop, blocked }) => {
            window.rustModel.failSession = blocked;
            window.rustModel.stopAt = stop;
          },
          { stop, blocked },
        );
        const action =
          kind === "save as"
            ? saveAs(page, a, C, "older\n", 1)
            : kind === "save"
              ? call(page, "saveFile", a, "older\n", false, 1)
              : call(page, "closeDocument", a, "discard");
        if (stop === null) await action;
        else {
          // It never answers: the app has stopped.
          void action.catch(() => {});
          await page.waitForFunction(() => window.rustModel.stopped);
        }
        const written = stop !== "marking" && stop !== "writing";
        const files = {
          ...FILES,
          ...(kind === "save" && written ? { [A]: "older\n" } : {}),
          ...(kind === "save as" && written ? { [C]: "older\n" } : {}),
        };
        expect((await rust(page)).files).toEqual(files);

        await restart(page);
        const restored = await restoreSession(page);
        const want = expected(kind, stop, blocked);
        expect(back(restored)).toEqual(
          want.kept.map((kept) => ({ ...kept, contents: "newer\n" })),
        );
        expect(openedPaths(restored)).toEqual(want.opened);
        // The start wrote no file.
        expect((await rust(page)).files).toEqual(files);
        await expectUnsavedAndSafe(page, restored);
        for (const kept of restored.kept) {
          if (kept.path === null) continue;
          // Back for its file, which holds what its document last knew:
          // Save writes that file, and no other.
          expect(kept.file).toBe("unchanged");
          expect(
            await call(page, "saveFile", kept.id, kept.contents, false, 0),
          ).toBe(6);
          expect((await rust(page)).files).toEqual({
            ...files,
            [kept.path]: "newer\n",
          });
        }
        // A Save As never leads to a write of the old file, once it has
        // marked the copy.
        if (kind === "save as" && stop !== "marking")
          expect((await rust(page)).files[A]).toBe("A\r\n");
      });

test("a copy that can't be marked stops the save before anything is written, and saving again is safe", async ({
  page,
}) => {
  const a = await keptA(page);
  await listen(page);
  const before = await rust(page);
  await page.evaluate(() => (window.rustModel.failMarks = true));
  for (let again = 0; again < 2; again += 1) {
    const refusedAs = await refusal(saveAs(page, a, C, "older\n", 1));
    expect(refusedAs).toContain("nothing was written");
    expect(refusedAs).toContain("saving again is safe");
    expect(
      await refusal(call(page, "saveFile", a, "older\n", false, 1)),
    ).toContain("nothing was written");
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.kept).toEqual(before.kept);
    expect(model.session).toEqual(before.session);
    expect(model.documents).toEqual(before.documents);
  }
  // The refusal is the save's own error: no notice besides.
  expect(await told(page)).toEqual([]);
  // Stopped now, the copy is A's still, and comes back so.
  await restart(page);
  let restored = await restoreSession(page);
  expect(back(restored)).toEqual([
    { path: A, keptFor: null, contents: "newer\n" },
  ]);
  // Once it can be marked, the save goes through, and the copy follows.
  expect(await saveAs(page, restored.kept[0].id, C, "older\n", 0)).toEqual({
    bytes: 6,
    path: C,
  });
  expect(await keep(page, restored.kept[0].id, 1, "newest\n")).toBe(true);
  await restart(page);
  restored = await restoreSession(page);
  expect(back(restored)).toEqual([
    { path: C, keptFor: null, contents: "newest\n" },
  ]);
  expect((await rust(page)).files).toEqual({ ...FILES, [C]: "older\n" });
});

test("a save that writes nothing binds again only a copy that was bound before it", async ({
  page,
}) => {
  const a = await keptA(page);
  // Refused, A having changed outside; then failed.
  await page.evaluate((A) => (window.rustModel.files[A] = "outside\n"), A);
  expect(await call(page, "saveFile", a, "older\n", false, 1)).toBe("changed");
  expect((await rust(page)).kept[0].loose ?? false).toBe(false);
  await page.evaluate((A) => {
    window.rustModel.files[A] = "A\r\n";
    window.rustModel.failNextWrite = "disk full";
  }, A);
  expect(await refusal(saveAs(page, a, C, "older\n", 1))).toContain(
    "disk full",
  );
  let model = await rust(page);
  expect(model.kept[0].loose ?? false).toBe(false);
  expect(model.session?.tabs).toEqual([{ path: A, unsaved: model.kept[0].name }]);

  // The session unwritable from now on, and a Save As stopped once C is
  // written: the copy is loose, and the session names it for A still.
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.stopAt = "written";
  });
  void saveAs(page, a, C, "older\n", 1).catch(() => {});
  await page.waitForFunction(() => window.rustModel.stopped);
  await restart(page);
  let restored = await restoreSession(page);
  expect(back(restored)).toEqual([
    { path: null, keptFor: A, contents: "newer\n" },
  ]);
  // A Save As of the Recovered tab that fails leaves its copy loose, though
  // the session, unwritable again, names it for A.
  await page.evaluate(() => {
    window.rustModel.failSession = true;
    window.rustModel.failNextWrite = "disk full";
  });
  expect(
    await refusal(saveAs(page, restored.kept[0].id, B + ".new", "newer\n", 0)),
  ).toContain("disk full");
  model = await rust(page);
  expect(model.kept).toMatchObject([{ path: A, loose: true }]);
  await restart(page);
  restored = await restoreSession(page);
  expect(back(restored)).toEqual([
    { path: null, keptFor: A, contents: "newer\n" },
  ]);
  expect(openedPaths(restored)).toEqual([A]);
  await expectUnsavedAndSafe(page, restored);
  expect((await rust(page)).files).toEqual({ ...FILES, [C]: "older\n" });
});

test("a copy that can't be removed is marked loose, told of once, and comes back as Recovered", async ({
  page,
}) => {
  await start(page);
  await restoreSession(page);
  await listen(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  expect(await keep(page, a, 1, "A typed\n")).toBe(true);
  expect(await keep(page, b, 1, "B typed\n")).toBe(true);
  await page.evaluate(() => (window.rustModel.failRemoves = true));
  // Don't Save as the window closes, twice; and closed after Don't Save.
  await call(page, "discardUnsaved", a, 2);
  await call(page, "setModified", a, true);
  await call(page, "discardUnsaved", a, 4);
  let troubles = await told(page);
  expect(troubles).toHaveLength(1);
  expect(troubles[0]).toContain("couldn't be removed");
  expect(troubles[0]).toContain(UNSAVED_FOLDER);
  await call(page, "closeDocument", b, "discard");
  troubles = await told(page);
  expect(troubles).toHaveLength(2);
  expect(troubles[1]).toContain("as its tab closed");
  const model = await rust(page);
  expect(model.kept).toMatchObject([
    { path: A, text: "A typed\n", loose: true },
    { path: B, text: "B typed\n", loose: true },
  ]);
  expect(model.session?.tabs).toEqual([{ path: A }]);

  await restart(page);
  const restored = await restoreSession(page);
  expect(openedPaths(restored)).toEqual([A]);
  expect(back(restored)).toEqual([
    { path: null, keptFor: A, contents: "A typed\n" },
    { path: null, keptFor: B, contents: "B typed\n" },
  ]);
  await expectUnsavedAndSafe(page, restored);
  expect((await rust(page)).files).toEqual(FILES);
});

test("a session that can't be written is told of once, waits for a page to tell, and is written when it can be", async ({
  page,
}) => {
  await start(page);
  await restoreSession(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  const session = (await rust(page)).session;
  await page.evaluate(() => (window.rustModel.failSession = true));
  await setTabs(page, [b, a], a);
  await setTabs(page, [b, a], b);
  expect(await keep(page, a, 1, "typed")).toBe(true);
  // No page has given its channel yet: the one trouble waits.
  let model = await rust(page);
  expect(model.troubles).toHaveLength(1);
  expect(model.session).toEqual(session);
  await listen(page);
  expect(await told(page)).toEqual(model.troubles);
  expect((await rust(page)).troubles).toEqual([]);
  // The next change that can be written writes all of it.
  await page.evaluate(() => (window.rustModel.failSession = false));
  await setTabs(page, [b, a], a);
  model = await rust(page);
  expect(model.session).toEqual({
    version: 1,
    tabs: [{ path: B }, { path: A, unsaved: model.kept[0].name }],
    active: 1,
  });
  expect(await told(page)).toHaveLength(1);
  // Trouble again is told again, once.
  await page.evaluate(() => (window.rustModel.failSession = true));
  await setTabs(page, [a, b], a);
  await setTabs(page, [a, b], b);
  expect(await told(page)).toHaveLength(2);
});

// What is written, and what is on disk (keep.rs, "What is on disk, and
// what only seems to be"). A step counts as done only once it is flushed,
// and a step tried again is written and flushed again, whatever reads
// back. The app stops by a crash, which leaves the disk as it reads, or by
// a power cut, which leaves it as it was last flushed.
type Stop = "crash" | "power cut";
const STOPS: Stop[] = ["crash", "power cut"];

async function stopBy(page: Page, how: Stop) {
  if (how === "power cut")
    await page.evaluate(() => (window.rustModel.powerCut = true));
  await restart(page);
}

// The case of keep.rs's
// `a_mark_whose_flush_failed_is_written_and_flushed_again_before_a_save_writes`.
for (const kind of ["save as", "save"] as const)
  for (const blocked of [false, true])
    for (const how of STOPS)
      test(`a ${kind} refused because its copy's mark wasn't flushed marks and flushes it again before it writes, ${blocked ? "with the session unwritable" : "with the session writable"}, then a ${how}`, async ({
        page,
      }) => {
        const a = await keptA(page);
        await listen(page);
        const save = () =>
          kind === "save as"
            ? saveAs(page, a, C, "older\n", 1)
            : call(page, "saveFile", a, "older\n", false, 1);
        await page.evaluate(() => (window.rustModel.failFlushes = true));
        for (let again = 0; again < 2; again += 1) {
          const refused = await refusal(save());
          expect(refused).toContain("nothing was written");
          expect(refused).toContain("saving again is safe");
          const model = await rust(page);
          expect(model.files).toEqual(FILES);
          // The kept text as it was. The first refusal's mark was written,
          // and then the bound mark again, neither flushed; from then on
          // Rust has the copy loose, and doesn't mark it bound again. On
          // disk it is bound throughout, as the keep flushed it.
          expect(model.kept).toMatchObject([
            {
              path: A,
              disk: "A\r\n",
              text: "newer\n",
              loose: again === 1,
              looseOnDisk: false,
            },
          ]);
          expect(model.session?.tabs).toEqual([{ path: A }]);
        }
        const troubles = await told(page);
        expect(troubles).toHaveLength(1);
        expect(troubles[0]).toContain("couldn't be written again");

        // Saved again, the flush working: stopped once the user's file is
        // written, before the copy is written again.
        await page.evaluate((blocked) => {
          window.rustModel.failFlushes = false;
          window.rustModel.failSession = blocked;
          window.rustModel.stopAt = "written";
        }, blocked);
        void save().catch(() => {});
        await page.waitForFunction(() => window.rustModel.stopped);
        const files = {
          ...FILES,
          ...(kind === "save" ? { [A]: "older\n" } : { [C]: "older\n" }),
        };
        const model = await rust(page);
        expect(model.files).toEqual(files);
        // The loose mark was flushed before that file was written.
        expect(model.kept).toMatchObject([{ text: "newer\n", loose: true }]);
        expect(model.kept[0].looseOnDisk).toBeUndefined();

        await stopBy(page, how);
        const restored = await restoreSession(page);
        expect(back(restored)).toEqual([
          { path: null, keptFor: A, contents: "newer\n" },
        ]);
        expect(restored.kept[0].file).toBeNull();
        expect(openedPaths(restored)).toEqual([
          kind === "save as" && !blocked ? C : A,
        ]);
        await expectUnsavedAndSafe(page, restored);
        // No Save of what came back writes the old file.
        expect((await rust(page)).files).toEqual(files);
      });

for (const blocked of [false, true])
  for (const how of STOPS)
    test(`while its copy's mark can't be flushed every save is refused and the kept text stays, ${blocked ? "with the session unwritable" : "with the session writable"}, then a ${how}`, async ({
      page,
    }) => {
      const a = await keptA(page);
      await listen(page);
      const session = (await rust(page)).session;
      await page.evaluate((blocked) => {
        window.rustModel.failFlushes = true;
        window.rustModel.failSession = blocked;
      }, blocked);
      for (let again = 0; again < 3; again += 1) {
        expect(await refusal(saveAs(page, a, C, "older\n", 1))).toContain(
          "nothing was written",
        );
        expect(
          await refusal(call(page, "saveFile", a, "older\n", false, 1)),
        ).toContain("nothing was written");
        const model = await rust(page);
        expect(model.files).toEqual(FILES);
        expect(model.kept).toMatchObject([
          { path: A, disk: "A\r\n", text: "newer\n", looseOnDisk: false },
        ]);
        expect(model.documents[0].path).toBe(A);
      }
      // Told once of the copy, and of the session if it can't be written.
      const troubles = await told(page);
      expect(troubles).toHaveLength(blocked ? 2 : 1);
      expect(troubles[0]).toContain("couldn't be written again");
      const model = await rust(page);
      expect(model.kept[0].loose).toBe(true);
      expect(model.session).toEqual(
        blocked ? session : { ...session, tabs: [{ path: A }] },
      );

      await stopBy(page, how);
      const restored = await restoreSession(page);
      // Nothing was saved. After a power cut the copy is bound, as it was
      // last flushed, and is A's if the session still names it. After a
      // crash it reads as loose.
      const own = how === "power cut" && blocked;
      expect(back(restored)).toEqual([
        own
          ? { path: A, keptFor: null, contents: "newer\n" }
          : { path: null, keptFor: A, contents: "newer\n" },
      ]);
      expect(restored.kept[0].file).toBe(own ? "unchanged" : null);
      expect(openedPaths(restored)).toEqual(own ? [] : [A]);
      await expectUnsavedAndSafe(page, restored);
      expect((await rust(page)).files).toEqual(FILES);
    });

test("a copy that reads as loose already is marked again by each save, which is refused if it can't be", async ({
  page,
}) => {
  const a = await keptA(page);
  await page.evaluate(() => (window.rustModel.failNextRebind = true));
  expect(await saveAs(page, a, C, "older\n", 1)).not.toBeNull();
  expect((await rust(page)).kept).toMatchObject([{ path: A, loose: true }]);
  const files = { ...FILES, [C]: "older\n" };
  for (const fail of ["failMarks", "failFlushes", "failFolderFlushes"] as const) {
    await page.evaluate((fail) => (window.rustModel[fail] = true), fail);
    expect(
      await refusal(saveAs(page, a, `${C}.${fail}`, "older\n", 1)),
    ).toContain("nothing was written");
    expect(
      await refusal(call(page, "saveFile", a, "older still\n", false, 1)),
    ).toContain("nothing was written");
    const model = await rust(page);
    expect(model.files).toEqual(files);
    expect(model.kept).toMatchObject([
      { path: A, disk: "A\r\n", text: "newer\n", loose: true },
    ]);
    await page.evaluate((fail) => (window.rustModel[fail] = false), fail);
  }
  // Once it can be, the save goes through, and the copy is written again
  // for the file saved to.
  expect(await call(page, "saveFile", a, "older still\n", false, 1)).toBe(12);
  expect((await rust(page)).kept).toMatchObject([
    { path: C, disk: "older still\n", text: "newer\n" },
  ]);
});

for (const how of STOPS)
  test(`a keep whose folder couldn't be flushed fails, though its copy is the document's, and is wanted again; then a ${how}`, async ({
    page,
  }) => {
    const a = await keptA(page);
    await listen(page);
    await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
    for (let again = 0; again < 2; again += 1) {
      const failed = await refusal(keep(page, a, 3, "newest\n"));
      expect(failed).toContain("that folder couldn't be flushed");
      expect(failed).toContain("a power cut could still lose it");
    }
    let model = await rust(page);
    expect(model.kept).toMatchObject([
      { path: A, disk: "A\r\n", text: "newest\n" },
    ]);
    expect(model.session?.tabs).toEqual([
      { path: A, unsaved: model.kept[0].name },
    ]);
    // An older keep never replaces it.
    expect(await keep(page, a, 2, "newer\n")).toBe(false);
    // A save is refused before the copy's mark is touched.
    expect(await refusal(saveAs(page, a, C, "older\n", 1))).toContain(
      "nothing was written",
    );
    model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.kept[0].loose ?? false).toBe(false);
    expect(await told(page)).toEqual([]);

    await stopBy(page, how);
    const restored = await restoreSession(page);
    // After a power cut the name leads to the copy before it: older text,
    // A's still. Never to a copy for another file.
    expect(back(restored)).toEqual([
      {
        path: A,
        keptFor: null,
        contents: how === "crash" ? "newest\n" : "newer\n",
      },
    ]);
    expect((await rust(page)).files).toEqual(FILES);
    // Flushed: kept, and not wanted again.
    const id = restored.kept[0].id;
    expect(await keep(page, id, 1, "after\n")).toBe(true);
    expect(await keep(page, id, 1, "after\n")).toBe(false);
  });

test("a copy removed isn't gone until its folder is flushed: told of once, tried again, and back after a power cut as Recovered", async ({
  page,
}) => {
  await start(page);
  await restoreSession(page);
  await listen(page);
  const a = await open(page, A);
  const b = await open(page, B);
  await setTabs(page, [a, b], a);
  expect(await keep(page, a, 1, "A typed\n")).toBe(true);
  expect(await keep(page, b, 1, "B typed\n")).toBe(true);
  await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
  // Don't Save as the window closes, twice; and closed after Don't Save.
  await call(page, "discardUnsaved", a, 2);
  await call(page, "setModified", a, true);
  await call(page, "discardUnsaved", a, 4);
  let troubles = await told(page);
  expect(troubles).toHaveLength(1);
  expect(troubles[0]).toContain(A);
  expect(troubles[0]).toContain(
    "was removed, but its folder couldn't be flushed",
  );
  expect(troubles[0]).toContain("after a power cut");
  await call(page, "closeDocument", b, "discard");
  troubles = await told(page);
  expect(troubles).toHaveLength(2);
  expect(troubles[1]).toContain("as its tab closed");
  expect(troubles[1]).toContain(
    "was removed, but its folder couldn't be flushed",
  );
  let model = await rust(page);
  expect(model.kept).toEqual([]);
  expect(Object.keys(model.unflushed)).toHaveLength(2);
  expect(model.session?.tabs).toEqual([{ path: A }]);
  // Flushed at the next removal asked for: gone for good, and trouble is
  // told again.
  await page.evaluate(() => (window.rustModel.failFolderFlushes = false));
  await call(page, "discardUnsaved", a, 5);
  model = await rust(page);
  expect(model.unflushed).toEqual({});
  expect(await told(page)).toHaveLength(2);
  expect(await keep(page, a, 6, "A typed again\n")).toBe(true);
  await page.evaluate(() => (window.rustModel.failFolderFlushes = true));
  await call(page, "discardUnsaved", a, 7);
  expect(await told(page)).toHaveLength(3);

  // A power cut brings that copy back, as it was: the session doesn't name
  // it, so it is a Recovered tab.
  await stopBy(page, "power cut");
  const restored = await restoreSession(page);
  expect(openedPaths(restored)).toEqual([A]);
  expect(back(restored)).toEqual([
    { path: null, keptFor: A, contents: "A typed again\n" },
  ]);
  await expectUnsavedAndSafe(page, restored);
  expect((await rust(page)).files).toEqual(FILES);
});

for (const how of STOPS)
  test(`a session whose folder couldn't be flushed isn't counted as written, and is told of once; then a ${how}`, async ({
    page,
  }) => {
    await start(page);
    await restoreSession(page);
    await listen(page);
    const a = await open(page, A);
    const b = await open(page, B);
    await setTabs(page, [a, b], a);
    const before = await rust(page);
    await page.evaluate(() => (window.rustModel.failSessionFlushes = true));
    await setTabs(page, [b, a], a);
    await setTabs(page, [b, a], b);
    const troubles = await told(page);
    expect(troubles).toHaveLength(1);
    expect(troubles[0]).toContain("which tabs are open");
    expect(troubles[0]).toContain("its folder couldn't be flushed");
    let model = await rust(page);
    expect(model.session?.tabs).toEqual([{ path: B }, { path: A }]);
    expect(model.sessionOnDisk).toEqual(before.session);
    expect(model.sessionWrites).toBe(before.sessionWrites);
    // Back to the session last flushed: written all the same, since the
    // file no longer reads as that one.
    await setTabs(page, [a, b], a);
    model = await rust(page);
    expect(model.session).toEqual(before.session);
    expect(model.sessionWrites).toBe(before.sessionWrites);
    await setTabs(page, [b, a], a);
    expect(await told(page)).toHaveLength(1);

    await stopBy(page, how);
    let restored = await restoreSession(page);
    expect(openedPaths(restored)).toEqual(how === "crash" ? [B, A] : [A, B]);
    // Once its folder can be flushed, the next change writes it.
    await setTabs(page, [...restored.tabs].reverse(), restored.tabs[0]);
    await restart(page);
    restored = await restoreSession(page);
    expect(openedPaths(restored)).toEqual(how === "crash" ? [A, B] : [B, A]);
  });
