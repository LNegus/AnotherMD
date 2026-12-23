import { expect, type Page, test } from "@playwright/test";
import { EDITOR_CONTENT, FIRST_BLOCK } from "./engine.ts";
import { installRecent, recentModel } from "./recentModel.ts";
import { menuTitle } from "./menus.ts";
import { active, installRust, type ModelSession, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Recent files: File, then Open recent, in the window's menus
// (src/AppMenus.tsx, src/MenuBar.tsx), where the toolbar's Recent menu was,
// in the real App, with Tauri's IPC replaced by models of the Rust document
// commands (e2e/rust.ts) and of the recent-files commands
// (e2e/recentModel.ts), which keep the list Rust does. Rust's own rules for
// the list (order, repeats, the cap of 10, the file it is kept in, which
// paths it opens) are its `cargo test`s, in src-tauri/src/recent.rs.

const A = "/fake/A.md";
const B = "/fake/B.md";
const README_ONE = "/fake/one/README.md";
const README_TWO = "/fake/two/README.md";
const GONE = "/fake/gone/Gone.md";

const FILES = {
  [A]: "Original A\n",
  [B]: "Original B\n",
  [README_ONE]: "One\n",
  [README_TWO]: "Two\n",
};

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/**
 * The App, with the recent files the last session left: `recent`, and the
 * tabs it had open, if any: `session`.
 */
async function start(
  page: Page,
  recent: string[] = [],
  session: ModelSession | null = null,
) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [], null, session);
  await installRecent(page, recent);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

const fileTitle = (page: Page) => menuTitle(page, "File");
const recentItem = (page: Page) =>
  page.getByRole("menuitem", { name: "Open recent", exact: true });
const menu = (page: Page) => page.getByRole("menu", { name: "Open recent" });
/** The submenu's files, in order. */
const files = (page: Page) => menu(page).locator("[role=menuitem][title]");
const clearItem = (page: Page) =>
  page.getByRole("menuitem", { name: "Clear recent files" });
const loading = (page: Page) => menu(page).getByRole("menuitem", { name: "Loading…" });
const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");

/** Open File, then Open recent, with the mouse, unless it is open. */
async function openRecent(page: Page) {
  if (await menu(page).isVisible()) return;
  if (!(await recentItem(page).isVisible())) await fileTitle(page).click();
  await recentItem(page).hover();
  await expect(menu(page)).toBeVisible();
}

/** Close the menus with Escape, as many times as it takes. */
async function closeMenus(page: Page) {
  for (let i = 0; i < 3 && (await page.getByRole("menu").count()) > 0; i++)
    await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/**
 * Open the submenu, and return what it lists once Rust's list has come:
 * each file's name, its folder if another file listed has its name, and
 * its tooltip.
 */
async function listed(page: Page) {
  await openRecent(page);
  await expect(loading(page)).toHaveCount(0);
  return files(page).evaluateAll((items) =>
    items.map((item) => ({
      name: item.querySelector(".menu-label")?.firstChild?.textContent,
      detail: item.querySelector(".menu-detail")?.textContent ?? null,
      tooltip: item.getAttribute("title"),
    })),
  );
}

const entry = (path: string, detail: string | null = null) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  detail,
  tooltip: path,
});

/** Choose `path` in the submenu, opening it first. */
async function choose(page: Page, path: string) {
  await openRecent(page);
  await files(page).and(page.locator(`[title="${path}"]`)).click();
  await expect(menu(page)).toBeHidden();
}

async function expectShown(page: Page, path: string, text: string) {
  await expect(label(page)).toHaveAttribute("title", path);
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText(text);
  await expect.poll(async () => (await active(page))?.path).toBe(path);
}

test("with no recent files, Open recent says so, and Clear has nothing to clear", async ({
  page,
}) => {
  await start(page);
  await fileTitle(page).click();
  await expect(recentItem(page)).toHaveAttribute("aria-expanded", "false");
  await recentItem(page).hover();
  await expect(menu(page)).toBeVisible();
  await expect(recentItem(page)).toHaveAttribute("aria-expanded", "true");
  await expect(
    menu(page).getByRole("menuitem", { name: "No recent files" }),
  ).toHaveAttribute("aria-disabled", "true");
  await expect(files(page)).toHaveCount(0);
  await expect(clearItem(page)).toHaveAttribute("aria-disabled", "true");
  // Reopen closed tab, with its key, whatever the list.
  await expect(
    menu(page).getByRole("menuitem", { name: "Reopen closed tab" }),
  ).toHaveAttribute("aria-keyshortcuts", "Control+Shift+T");

  // From the keys: Right opens it on its first item, and Down skips what
  // can't run, round to the first again. Escape goes back to its item,
  // then out of the menus.
  await expect(recentItem(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const reopen = menu(page).getByRole("menuitem", { name: "Reopen closed tab" });
  await expect(reopen).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(reopen).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(recentItem(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // A click anywhere else closes it, and so does File again.
  await openRecent(page);
  await page.locator(".start-page").click({ position: { x: 10, y: 10 } });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await openRecent(page);
  await fileTitle(page).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("the menu lists the files opened and saved, most recent first, each by name with its folder", async ({
  page,
}) => {
  // Two README.md files, from the last session.
  await start(page, [README_TWO, README_ONE]);
  expect(await listed(page)).toEqual([
    entry(README_TWO, "two"),
    entry(README_ONE, "one"),
  ]);
  await closeMenus(page);

  // Opened in the dialog, then saved as B.
  await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", A);
  expect(await listed(page)).toEqual([
    entry(A),
    entry(README_TWO, "two"),
    entry(README_ONE, "one"),
  ]);
  await closeMenus(page);
  await page.evaluate((path) => window.rustModel.savePicks.push(path), B);
  await page.keyboard.press("Control+Shift+s");
  await expect(label(page)).toHaveAttribute("title", B);
  expect(await listed(page)).toEqual([
    entry(B),
    entry(A),
    entry(README_TWO, "two"),
    entry(README_ONE, "one"),
  ]);

  // Their names are the same; the folder after each tells them apart, as
  // a tab's does, and what they are in, for assistive technology.
  await expect(
    page.getByRole("menuitem", { name: "README.md, in /fake/two" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "README.md, in /fake/one" }),
  ).toBeVisible();
});

test("choosing a file opens it, and it moves to the top", async ({ page }) => {
  await start(page, [B, A]);
  await choose(page, A);
  await expectShown(page, A, "Original A");
  expect(await rust(page)).toMatchObject({ title: "A.md — AnotherMD" });
  // The focus is in its text, as after any open.
  await expect(page.locator(EDITOR_CONTENT)).toBeFocused();
  expect(await listed(page)).toEqual([entry(A), entry(B)]);
  await closeMenus(page);

  // By keyboard: Alt+F, O twice (Open…, then Open recent), Right, and the
  // arrows move through its items, round the ends; Enter opens.
  await page.keyboard.press("Alt+f");
  await page.keyboard.press("o");
  await page.keyboard.press("o");
  await expect(recentItem(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(loading(page)).toHaveCount(0);
  const reopen = menu(page).getByRole("menuitem", { name: "Reopen closed tab" });
  await expect(reopen).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(files(page).first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(files(page).nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(clearItem(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(reopen).toBeFocused();
  await page.keyboard.press("End");
  await expect(clearItem(page)).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(files(page).nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeHidden();
  await expectShown(page, B, "Original B");
  expect(await listed(page)).toEqual([entry(B), entry(A)]);
  // In a tab of its own, after A's.
  expect(await rust(page)).toMatchObject({ tabs: [1, 2], active: 2 });

  // A again: it is open, so its tab becomes active, and Rust reads nothing.
  await choose(page, A);
  await expectShown(page, A, "Original A");
  expect(await rust(page)).toMatchObject({ id: 2, tabs: [1, 2], active: 1 });

  // Each time, the webview sent the path the list gave it, and Rust
  // opened that.
  expect((await recentModel(page)).opens).toEqual([
    { path: A, result: A },
    { path: B, result: B },
    { path: A, result: A },
  ]);
});

test("a file that is gone says so, leaves the document as it was, and drops out of the list", async ({
  page,
}) => {
  await start(page, [GONE, A]);
  await choose(page, A);
  await expectShown(page, A, "Original A");

  await choose(page, GONE);
  await expect(status(page)).toHaveText(
    `Open Recent failed: ${GONE} is no longer there: it was moved or deleted, so it was taken off the recent files`,
  );
  // A is still the document, in the editor and in Rust.
  await expectShown(page, A, "Original A");
  expect(await rust(page)).toMatchObject({ id: 1, tabs: [1], active: 1 });
  expect(await active(page)).toMatchObject({ path: A });
  expect(await listed(page)).toEqual([entry(A)]);
  expect((await recentModel(page)).paths).toEqual([A]);
});

test("Clear recent files empties the menu, until the next open", async ({
  page,
}) => {
  await start(page, [B, A]);
  expect(await listed(page)).toHaveLength(2);
  await clearItem(page).click();
  await expect(menu(page)).toBeHidden();
  await expect(status(page)).toHaveText("Cleared the recent files");
  expect((await recentModel(page)).clears).toBe(1);

  await openRecent(page);
  await expect(
    menu(page).getByRole("menuitem", { name: "No recent files" }),
  ).toBeVisible();
  await expect(files(page)).toHaveCount(0);
  await expect(clearItem(page)).toHaveAttribute("aria-disabled", "true");
  await closeMenus(page);

  await page.evaluate((path) => window.rustModel.openPicks.push(path), B);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", B);
  expect(await listed(page)).toEqual([entry(B)]);
});

// The two models together. A closed tab reopened is an open by the user,
// so Rust makes its file the most recent, as `open_path` does
// (`a_reopened_file_is_the_most_recent_and_is_in_the_session`, in
// src-tauri/src/session.rs). The tabs restored at start aren't, and leave
// the list as it was (`a_restore_leaves_the_recent_files_as_they_were`).

test("a closed tab reopened moves its file to the top, and so does one found open again", async ({
  page,
}) => {
  await start(page);
  for (const path of [A, B]) {
    await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
    await page.keyboard.press("Control+o");
    await expectShown(page, path, `Original ${path === A ? "A" : "B"}`);
  }
  await page.getByRole("button", { name: "Close A.md", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  // Closing a tab doesn't change the list.
  expect((await recentModel(page)).paths).toEqual([B, A]);

  await page.keyboard.press("Control+Shift+T");
  await expectShown(page, A, "Original A");
  expect((await rust(page)).reopens).toEqual([A]);
  expect((await recentModel(page)).paths).toEqual([A, B]);
  expect(await listed(page)).toEqual([entry(A), entry(B)]);
  await closeMenus(page);

  // Closed again, opened again from the menu, and B after it: A is open,
  // so reopening it reads nothing and switches to its tab. It is still the
  // user opening it, and it is the most recent again.
  await page.keyboard.press("Control+w");
  await expectShown(page, B, "Original B");
  await choose(page, A);
  await expectShown(page, A, "Original A");
  await choose(page, B);
  await expectShown(page, B, "Original B");
  expect((await recentModel(page)).paths).toEqual([B, A]);
  const { id } = await rust(page);

  await page.keyboard.press("Control+Shift+T");
  await expectShown(page, A, "Original A");
  expect(await rust(page)).toMatchObject({ id, reopens: [A, A] });
  expect((await recentModel(page)).paths).toEqual([A, B]);
  expect(await listed(page)).toEqual([entry(A), entry(B)]);
  await closeMenus(page);

  // With no closed tab left, nothing is opened, and the list stays.
  await page.keyboard.press("Control+Shift+T");
  await expect(status(page)).toHaveText("No closed tab to reopen");
  expect((await rust(page)).reopens).toEqual([A, A, "none"]);
  expect((await recentModel(page)).paths).toEqual([A, B]);
});

test("the tabs restored at start leave the list as the last session left it", async ({
  page,
}) => {
  // Had restoring recorded each tab as it opened it, in tab order, B would
  // be first.
  await start(page, [A, B, README_ONE], {
    version: 1,
    tabs: [{ path: A }, { path: B }],
    active: 0,
  });
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expectShown(page, A, "Original A");
  expect(await rust(page)).toMatchObject({ restores: 1, tabs: [1, 2] });
  expect((await recentModel(page)).paths).toEqual([A, B, README_ONE]);
  expect(await listed(page)).toEqual([
    entry(A),
    entry(B),
    entry(README_ONE),
  ]);
});

// The two models together. Rust makes a file the most recent one as the
// open or the write runs, under the lock that command holds
// (`open_document` and `write_document`, in src-tauri/src/document.rs), not
// as its reply reaches the webview. So do the models: while a reply is held
// the file is in the list already, and a file opened meanwhile goes above
// it, whichever of the two answers first. The model once recorded a file as
// its reply came, and each of these ended with the held command's file on
// top.

/**
 * A command sent to the models directly: the App makes its own opens wait
 * their turn. With the App's page's generation, as its own calls carry it
 * (src/ipc.ts): the live one, or, before it has taken the documents over,
 * the last given.
 */
const invoke = (page: Page, cmd: string, args: Record<string, unknown> = {}) =>
  page.evaluate(
    ([cmd, args]) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              cmd: string,
              args: unknown,
              options: unknown,
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__.invoke(cmd, args, {
        headers: {
          "anothermd-page": String(
            window.rustModel.live ?? window.rustModel.given,
          ),
        },
      }),
    [cmd, args] as const,
  );

/** Hold the next reply of `cmd`, do `act`, and wait until the command has run and its reply is held. */
async function hold(page: Page, cmd: string, act: () => Promise<unknown>) {
  await page.evaluate((cmd) => (window.rustModel.hold = cmd), cmd);
  await act();
  await page.waitForFunction(() => window.rustModel.hold === null);
}

/** Open `path` with the dialog, straight through the models, while another reply is held. */
async function openMeanwhile(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  expect(await invoke(page, "open_file")).toMatchObject({
    kind: "opened",
    path,
  });
}

/** A and then B opened in the dialog: B is shown, and the list is B, A. */
async function openBoth(page: Page) {
  for (const path of [A, B]) {
    await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
    await page.keyboard.press("Control+o");
    await expectShown(page, path, `Original ${path === A ? "A" : "B"}`);
  }
  expect((await recentModel(page)).paths).toEqual([B, A]);
}

/** Each way the App opens a file: the command whose reply is held, and what makes the App send it for A. */
const HELD_OPENS: {
  how: string;
  cmd: string;
  open: (page: Page) => Promise<unknown>;
}[] = [
  {
    how: "the dialog",
    cmd: "open_file",
    open: async (page) => {
      await page.evaluate((path) => window.rustModel.openPicks.push(path), A);
      await page.keyboard.press("Control+o");
    },
  },
  {
    how: "a file passed",
    cmd: "open_passed",
    open: (page) => page.evaluate((path) => window.rustModel.pass(path), A),
  },
  {
    how: "a closed tab reopened",
    cmd: "reopen_closed",
    open: (page) => page.keyboard.press("Control+Shift+T"),
  },
  // The list's own command (`open_recent`) isn't held: the open it makes is.
  { how: "Open recent", cmd: "open_file", open: (page) => choose(page, A) },
];

for (const { how, cmd, open } of HELD_OPENS) {
  test(`an open whose reply is held is in the list from when it ran: a file opened before the reply comes goes above it (${how})`, async ({
    page,
  }) => {
    await start(page);
    await openBoth(page);
    await page.getByRole("button", { name: "Close A.md", exact: true }).click();
    await expect(page.getByRole("tab")).toHaveCount(1);
    await page.waitForFunction(() => window.rustModel.listeners > 0);

    // A is opened again, and Rust has it open: only the reply is to come.
    await hold(page, cmd, () => open(page));
    expect(await rust(page)).toMatchObject({
      id: 3,
      documents: [{ path: B }, { path: A }],
    });
    await expect(page.getByRole("tab")).toHaveCount(1);
    expect((await recentModel(page)).paths).toEqual([A, B]);

    // Another open runs, and answers, before that reply comes.
    await openMeanwhile(page, README_ONE);
    expect((await recentModel(page)).paths).toEqual([README_ONE, A, B]);

    // The reply, late, changes nothing: A was opened first.
    await page.evaluate(() => window.rustModel.release());
    await expectShown(page, A, "Original A");
    await expect(page.getByRole("tab")).toHaveCount(2);
    expect((await recentModel(page)).paths).toEqual([README_ONE, A, B]);
    expect(await listed(page)).toEqual([
      entry(README_ONE),
      entry(A),
      entry(B),
    ]);
  });
}

test("a restore whose reply is held is in the list from when it ran: a file opened before the reply comes goes above it", async ({
  page,
}) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...FILES }, [
    { id: 7, path: A, savedAt: Date.UTC(2026, 10, 9), contents: "Earlier A\n" },
  ]);
  await installRecent(page, [B]);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
  await page.waitForFunction(() => window.rustModel.recoveryChecks > 0);

  // Straight through the models, as the open after it is: what the App
  // does with a recovery copy is recoveryOffers.spec.ts's.
  await page.evaluate(() => (window.rustModel.hold = "resolve_recovery"));
  const restored = invoke(page, "resolve_recovery", {
    offer: 7,
    restore: true,
  });
  await page.waitForFunction(() => window.rustModel.hold === null);
  expect((await rust(page)).resolutions).toEqual([
    { offer: 7, restore: true, result: A },
  ]);
  expect((await recentModel(page)).paths).toEqual([A, B]);

  await openMeanwhile(page, README_ONE);
  expect((await recentModel(page)).paths).toEqual([README_ONE, A, B]);

  await page.evaluate(() => window.rustModel.release());
  expect(await restored).toMatchObject({
    kind: "opened",
    path: A,
    contents: "Earlier A\n",
  });
  expect((await recentModel(page)).paths).toEqual([README_ONE, A, B]);
});

for (const cmd of ["save_file", "save_file_as"]) {
  test(`a save whose reply is held is in the list from when it wrote: a file opened before the reply comes goes above it (${cmd})`, async ({
    page,
  }) => {
    const to = cmd === "save_file" ? A : README_TWO;
    await start(page);
    await openBoth(page);
    await page.getByRole("tab", { name: "A.md" }).click();
    await expectShown(page, A, "Original A");
    await page.locator(FIRST_BLOCK).first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("!");
    expect((await recentModel(page)).paths).toEqual([B, A]);

    // The file is written, and only the reply is to come.
    await hold(page, cmd, async () => {
      if (cmd === "save_file") return page.keyboard.press("Control+s");
      await page.evaluate(
        (path) => window.rustModel.savePicks.push(path),
        README_TWO,
      );
      await page.keyboard.press("Control+Shift+s");
    });
    expect(await rust(page)).toMatchObject({
      files: { [to]: "Original A!\n" },
      writes: [{ cmd, result: to }],
    });
    const written = cmd === "save_file" ? [A, B] : [README_TWO, B, A];
    expect((await recentModel(page)).paths).toEqual(written);

    await openMeanwhile(page, README_ONE);
    expect((await recentModel(page)).paths).toEqual([README_ONE, ...written]);

    await page.evaluate(() => window.rustModel.release());
    await expectSaved(status(page), 12);
    await expect(label(page)).toHaveAttribute("title", to);
    expect((await recentModel(page)).paths).toEqual([README_ONE, ...written]);
    // Saved as the second README.md, each has its folder after it.
    const both = written.includes(README_TWO);
    expect(await listed(page)).toEqual(
      [README_ONE, ...written].map((path) =>
        entry(path, both && path.endsWith("README.md") ? path.split("/")[2] : null),
      ),
    );
  });
}

// What Rust doesn't record, the models don't either, now that no reply is
// read to tell: a call that never reached Rust, an open that read nothing,
// a Save that found the file changed, a write that failed, and a Save As
// cancelled in its dialog. Straight through the models: what the App makes
// of each is documents.spec.ts's and document.spec.ts's.
test("a call that opens or writes nothing leaves the list as it was", async ({
  page,
}) => {
  await start(page, [README_TWO]);
  /** The command's reply, or what it was refused with. */
  const reply = (cmd: string, args: Record<string, unknown> = {}) =>
    invoke(page, cmd, args).catch((refusal: unknown) => String(refusal));
  const pick = (path: string) =>
    page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  const paths = async () => (await recentModel(page)).paths;

  // Refused before Rust saw it: its pick is still the dialog's next.
  await pick(A);
  await page.evaluate(() => (window.rustModel.reject = "open_file"));
  expect(await reply("open_file")).toContain("open_file was refused");
  expect(await paths()).toEqual([README_TWO]);
  expect(await reply("open_file")).toMatchObject({ id: 1, path: A });
  expect(await paths()).toEqual([A, README_TWO]);

  // A file that isn't there, and a dialog cancelled.
  await pick(GONE);
  expect(await reply("open_file")).toContain(`${GONE}: No such file`);
  expect(await reply("open_file")).toBeNull();
  expect(await paths()).toEqual([A, README_TWO]);
  await pick(B);
  expect(await reply("open_file")).toMatchObject({ id: 2, path: B });
  expect(await paths()).toEqual([B, A, README_TWO]);

  // A Save that finds A changed by another program writes nothing.
  await page.evaluate((path) => {
    window.rustModel.files[path] = "Changed outside\n";
  }, A);
  const save = { openId: 1, contents: "Mine\n", edit: 1 };
  expect(await reply("save_file", { ...save, overwrite: false })).toBe(
    "changed",
  );
  expect(await paths()).toEqual([B, A, README_TWO]);
  // Nor does a write that fails, or a Save As cancelled.
  await page.evaluate(
    () => (window.rustModel.failNextWrite = "Permission denied (os error 13)"),
  );
  expect(await reply("save_file", { ...save, overwrite: true })).toContain(
    `${A}: Permission denied (os error 13)`,
  );
  expect(await reply("save_file_as", save)).toBeNull();
  expect((await rust(page)).files[A]).toBe("Changed outside\n");
  expect(await paths()).toEqual([B, A, README_TWO]);

  // The write that lands is recorded.
  expect(await reply("save_file", { ...save, overwrite: true })).toBe(5);
  expect((await rust(page)).files[A]).toBe("Mine\n");
  expect(await paths()).toEqual([A, B, README_TWO]);
});

// The list Rust gives Open recent can be slow to come. It is asked for as
// File opens, and until it comes the submenu says it's on its way. A click
// or the focus going anywhere else, or Escape, closes the menus meanwhile:
// a list that comes after that is dropped, opens nothing and doesn't take
// the focus from where the user went; so is one that comes after File has
// opened again.

/** Hold the list of the next opening of File, until `releaseList`. */
const holdList = (page: Page) =>
  page.evaluate(() => (window.rustModel.hold = "recent_files"));

/** Once the opening of File has asked Rust for the list, and it's held. */
const listHeld = (page: Page) =>
  page.waitForFunction(() => window.rustModel.hold === null);

/** Let the held list come, and give the menus two frames to show it. */
const releaseList = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.rustModel.release();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

/** Expect the menus closed, as File says too. */
async function expectClosed(page: Page) {
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(fileTitle(page)).toHaveAttribute("aria-expanded", "false");
}

test("a click in the document, or the focus going there, before the list comes closes the menus, and the list opens nothing", async ({
  page,
}) => {
  await start(page, [B, A]);
  await choose(page, A);
  await expectShown(page, A, "Original A");
  const editor = page.locator(EDITOR_CONTENT);

  // A click in the document, with Open recent open, waiting.
  await holdList(page);
  await openRecent(page);
  await listHeld(page);
  await expect(loading(page)).toBeVisible();
  await page.locator(FIRST_BLOCK).first().click();
  await expect(editor).toBeFocused();
  await expectClosed(page);
  await releaseList(page);
  await expectClosed(page);
  // The document kept the focus: what's typed goes into it.
  await expect(editor).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original A!");

  // The focus going there without a click, as a dialog that opens takes it.
  await holdList(page);
  await fileTitle(page).click();
  await listHeld(page);
  await editor.focus();
  await expectClosed(page);
  await releaseList(page);
  await expectClosed(page);
  await expect(editor).toBeFocused();
  await page.keyboard.type("?");
  await expect(page.locator(FIRST_BLOCK).first()).toHaveText("Original A!?");

  // The next opening shows its list as before.
  expect(await listed(page)).toEqual([entry(A), entry(B)]);
});

test("Escape before the list comes closes the menus, and gives the focus back to where it was", async ({
  page,
}) => {
  await start(page, [B, A]);
  await choose(page, A);
  await expectShown(page, A, "Original A");
  const editor = page.locator(EDITOR_CONTENT);
  await expect(editor).toBeFocused();

  // By keyboard, from the text: Alt+F, then Escape.
  await holdList(page);
  await page.keyboard.press("Alt+f");
  await listHeld(page);
  await page.keyboard.press("Escape");
  await expectClosed(page);
  await expect(editor).toBeFocused();
  await releaseList(page);
  await expectClosed(page);
  await expect(editor).toBeFocused();

  // With the mouse, and Open recent open on its way.
  await holdList(page);
  await openRecent(page);
  await listHeld(page);
  await page.keyboard.press("Escape");
  await expectClosed(page);
  await releaseList(page);
  await expectClosed(page);
  await expect(editor).toBeFocused();

  expect(await listed(page)).toEqual([entry(A), entry(B)]);
});

test("a list that comes after a later opening of File is dropped, and the later one's is shown", async ({
  page,
}) => {
  await start(page, [B, A]);

  // File opened twice: the first list is held, then the second.
  await holdList(page);
  await fileTitle(page).click();
  await listHeld(page);
  await page.evaluate(() => {
    (window as unknown as { releaseFirst: () => void }).releaseFirst =
      window.rustModel.release;
  });
  await page.locator(".start-page").click({ position: { x: 10, y: 10 } });
  await expectClosed(page);
  await holdList(page);
  await openRecent(page);
  await listHeld(page);
  await expect(loading(page)).toBeVisible();

  // The first list comes: it is the earlier opening's, so it shows nothing.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        (window as unknown as { releaseFirst: () => void }).releaseFirst();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await expect(loading(page)).toBeVisible();
  await expect(files(page)).toHaveCount(0);

  // The second comes, and is shown, in the submenu still open.
  await releaseList(page);
  await expect(menu(page)).toBeVisible();
  expect(await listed(page)).toEqual([entry(B), entry(A)]);
});

test("a list that fails after the menus closed says nothing, and one that fails while open says why", async ({
  page,
}) => {
  await start(page, [B, A]);

  // Closed by a click elsewhere, then refused.
  await page.evaluate(() => {
    window.rustModel.reject = "recent_files";
    window.rustModel.hold = "recent_files";
  });
  await fileTitle(page).click();
  await listHeld(page);
  await page.locator(".start-page").click({ position: { x: 10, y: 10 } });
  await releaseList(page);
  await expectClosed(page);
  await expect(status(page)).toHaveText("");

  // Not closed: the submenu says why it has no list.
  await page.evaluate(() => {
    window.rustModel.reject = "recent_files";
    window.rustModel.hold = "recent_files";
  });
  await openRecent(page);
  await listHeld(page);
  await releaseList(page);
  await expect(
    menu(page).getByRole("menuitem", {
      name: "Couldn't get the recent files: Error: recent_files was refused",
    }),
  ).toHaveAttribute("aria-disabled", "true");
  await expect(clearItem(page)).toHaveAttribute("aria-disabled", "true");
});
