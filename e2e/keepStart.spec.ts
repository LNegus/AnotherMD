import { expect, type Page, test } from "@playwright/test";
import {
  controlCalls,
  copies,
  failKeepsOf,
  gate,
  keeps,
  letThrough,
  waiting,
} from "./appKeep.ts";
import {
  A,
  answer,
  B,
  C,
  closeButton,
  expectAsked,
  expectOffered,
  expectTabs,
  FILES,
  label,
  lines,
  marker,
  newTab,
  open,
  openTab,
  prompt,
  restart,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
} from "./appTabs.ts";
import { expectMarker, notice } from "./outsideTabs.ts";
import { type ModelKept, rust, UNSAVED_FOLDER } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// Tabs coming back with their kept unsaved text as the App starts, after a
// normal close or a kill alike, on the model of the Rust commands
// (e2e/rust.ts), whose disk outlives a reload of the page (`restart()`), or
// starts with copies an earlier run left (`kept`). In the start's order:
// the recovery offers, then the last session's tabs, with their kept text,
// then the file passed in. Restoring writes to no file; a kept tab whose
// file changed or went says so, by the notice and the marker every such tab
// gets once the checks for outside changes find it
// (e2e/outsideNotice.spec.ts), and its Save asks. Rust alone decides
// whether kept text is still its file's: text it gives back without its
// file (another tab has the file, or its records don't vouch for it, as
// after a save that stopped part-way) is shown in a Recovered tab, which
// says which file it was kept for.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** A copy an earlier run of the app left. */
const left = (
  name: string,
  path: string | null,
  text: string,
  disk: string | null = path === null ? null : FILES[path as keyof typeof FILES],
): ModelKept => ({ name, path, disk, text, owner: "earlier" });

const CAME_BACK = (n: number) =>
  `${n === 1 ? "1 tab" : `${n} tabs`} came back with unsaved changes`;

/** Rust's close request; resolves once the window has closed. */
async function closeWindow(page: Page) {
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  await expect
    .poll(() => page.evaluate(() => window.rustModel.closed))
    .toBe(true);
}

/** Wait until the model's folder holds exactly `expected`. */
async function expectCopies(
  page: Page,
  expected: { path: string | null; text: string }[],
) {
  await expect.poll(() => copies(page)).toEqual(expected);
}

test("killed mid-session: both tabs come back with their text as of the last pause, and the file is untouched", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await newTab(page);
  await page.keyboard.type("Draft");
  // Past the pause: both copies are on disk.
  await expectCopies(page, [
    { path: A, text: "Original A!\n" },
    { path: null, text: "Draft" },
  ]);
  // A few more characters in each, without pausing, and then the kill:
  // no close notice, and nothing more reaches Rust.
  await page.keyboard.type(" more");
  await tab(page, "A.md").click();
  await page.keyboard.type("???");
  await restart(page);

  await expectTabs(page, ["[A.md •]", "Untitled •"]);
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(status(page)).toHaveText(CAME_BACK(2));
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");
  const model = await rust(page);
  expect(model.files).toEqual(FILES);
  expect(model.questions).toEqual([]);
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A!\n" },
    { path: null, text: "Draft" },
  ]);
});

test("a kept tab whose file changed on disk, or has gone, before the start: the kept text is shown, the file untouched, the notice and the marker say so, and Save asks", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await closeWindow(page);
  // Outside the app, before the next start.
  await page.evaluate(
    ({ A, B }) => {
      window.rustModel.files[A] = "Changed outside\n";
      delete window.rustModel.files[B];
    },
    { A, B },
  );
  const disk = { ...FILES, [A]: "Changed outside\n" } as Record<string, string>;
  delete disk[B];
  await restart(page);

  await expectTabs(page, ["A.md •", "[B.md •]"]);
  await expect(lines(page).first()).toHaveText("Original B?");
  await expect(status(page)).toHaveText(CAME_BACK(2));
  // The checks for outside changes say what became of each file, as for any
  // tab: a change, and a file gone, each at the first check.
  await expectMarker(page, "A.md", "changed");
  await expect(page.getByRole("alert")).toHaveText(
    "B.md was moved or deleted. Its text is only in this tab now.",
    { timeout: 10_000 },
  );
  await expectMarker(page, "B.md", "gone");
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("Original A!");
  await expect(page.getByRole("alert")).toHaveText(
    "A.md has changed on disk, and this tab has unsaved changes.",
  );
  await expect(status(page)).toHaveText("");
  expect((await rust(page)).files).toEqual(disk);

  // Save asks, as for any file changed outside the app; Cancel writes nothing.
  await page.keyboard.press("Control+s");
  await expectAsked(page, A, "has changed on disk");
  await prompt(page).getByRole("button", { name: "Cancel" }).click();
  await expect(marker(page)).toBeVisible();
  expect((await rust(page)).files).toEqual(disk);
  expect(await copies(page)).toEqual([
    { path: A, text: "Original A!\n" },
    { path: B, text: "Original B?\n" },
  ]);
  // Overwrite writes the kept text, and its copy goes, with the notice
  // and the marker.
  await page.keyboard.press("Control+s");
  await prompt(page).getByRole("button", { name: "Overwrite" }).click();
  await expectSaved(status(page), 12);
  expect((await rust(page)).files).toEqual({ ...disk, [A]: "Original A!\n" });
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "A.md", null);

  // The one that has gone asks too, and Save anyway makes it again.
  await tab(page, "B.md").click();
  await page.keyboard.press("Control+s");
  await expectAsked(page, B, "is no longer on disk");
  await prompt(page).getByRole("button", { name: "Save anyway" }).click();
  await expectSaved(status(page), 12);
  expect((await rust(page)).files).toEqual({
    ...FILES,
    [A]: "Original A!\n",
    [B]: "Original B?\n",
  });
  await expectCopies(page, []);
  await expect(notice(page)).toHaveCount(0);
  await expectMarker(page, "B.md", null);
  await expectTabs(page, ["A.md", "[B.md]"]);
});

test("starting twice without saving brings each kept tab back once; saving or closing a restored tab deletes its copy, so the next start doesn't bring it back", async ({
  page,
}) => {
  errors = await start(page, { init: controlCalls, restarts: true });
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await newTab(page);
  await page.keyboard.type("Draft");
  await openTab(page, B);
  await typeAtEnd(page, "?");
  await closeWindow(page);
  const kept = [
    { path: A, text: "Original A!\n" },
    { path: null, text: "Draft" },
    { path: B, text: "Original B?\n" },
  ];
  const strip = ["A.md •", "Untitled •", "[B.md •]"];

  // Started, and killed without a keystroke.
  await restart(page);
  await expectTabs(page, strip);
  expect(await copies(page)).toEqual(kept);
  // Started again, and closed without a keystroke: nothing needs keeping.
  await restart(page);
  await expectTabs(page, strip);
  expect((await rust(page)).documents).toHaveLength(3);
  expect(await copies(page)).toEqual(kept);
  await closeWindow(page);
  expect(await keeps(page)).toEqual([]);
  await restart(page);
  await expectTabs(page, strip);
  await expect(status(page)).toHaveText(CAME_BACK(3));
  expect(await copies(page)).toEqual(kept);
  expect((await rust(page)).files).toEqual(FILES);

  // B saved, the untitled tab closed with Don't Save, A left as it is.
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 12);
  await answer(page, "discard");
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await expectCopies(page, [{ path: A, text: "Original A!\n" }]);
  await restart(page);
  await expectTabs(page, ["A.md •", "[B.md]"]);
  await expect(lines(page).first()).toHaveText("Original B?");
  await expect(status(page)).toHaveText(CAME_BACK(1));

  // A restored tab that is edited has its copy replaced at the next pause,
  // under the same name, and comes back with the newer text.
  await tab(page, "A.md").click();
  const name = (await rust(page)).kept[0].name;
  await typeAtEnd(page, "!");
  await expectCopies(page, [{ path: A, text: "Original A!!\n" }]);
  expect((await rust(page)).kept[0].name).toBe(name);
  await restart(page);
  await expectTabs(page, ["[A.md •]", "B.md"]);
  await expect(lines(page).first()).toHaveText("Original A!!");
});

/** What a Recovered tab says: the file its text was kept for, and why. */
const RECOVERED = (path: string, open: boolean) =>
  `These unsaved changes were kept for ${path}, ${
    open
      ? "which is open in another tab"
      : "but AnotherMD's records don't confirm they are still that file's"
  }. They came back in a Recovered tab: Save As starts at that file, and asks before replacing it`;

/** A recovery copy of A, from a save that stopped part-way. */
const OFFER = {
  id: 7,
  path: A,
  savedAt: Date.UTC(2026, 10, 9),
  contents: FILES[A],
};

for (const choice of ["Restore", "Delete the copy", "Not now"] as const) {
  test(`starting with a recovery offer, kept text and a command-line file all for the same file: ${choice}`, async ({
    page,
  }) => {
    // An earlier save of A stopped part-way, and its offer was left for
    // later: the file holds part of that save, and the recovery copy what
    // it held before. The kept copy is A's unsaved text, which the session
    // names for A's tab.
    const files = { ...FILES, [A]: "Origi" };
    errors = await start(page, {
      files,
      offers: [OFFER],
      session: {
        version: 1,
        tabs: [{ path: B }, { path: A, unsaved: "earlier-2.unsaved" }],
        active: 0,
      },
      kept: [left("earlier-2.unsaved", A, "Original A, typed\n")],
      passed: A,
      init: controlCalls,
      restarts: true,
    });
    // The recovery offer is answered first.
    await expectOffered(page, A);
    await settle(page);
    expect((await rust(page)).restores).toBe(0);
    await prompt(page).getByRole("button", { name: choice }).click();

    if (choice === "Restore") {
      // Restore opened A, as restored, so Rust gives the kept text back
      // without the file, in a Recovered tab in A's place, which says so.
      // The file passed in is A's own tab, not a second one.
      await expectTabs(page, ["B.md", "Recovered •", "[A.md]"]);
      await expect(label(page)).toHaveAttribute("title", A);
      await expect(lines(page).first()).toHaveText("Original A");
      await expect(marker(page)).toBeHidden();
      await expect(status(page)).toHaveText(CAME_BACK(1));
      await expect(prompt(page)).toBeHidden();
      let model = await rust(page);
      expect(model.passedOpens).toEqual([
        { args: { request: null }, result: A },
      ]);
      expect(model.documents.map((doc) => doc.path)).toEqual([A, B, null]);
      expect(model.files).toEqual(FILES);
      expect(model.writes).toEqual([]);
      await tab(page, "Recovered").click();
      await expect(label(page)).toHaveAttribute("title", "Recovered");
      await expect(lines(page).first()).toHaveText("Original A, typed");
      await expect(status(page)).toHaveText(RECOVERED(A, true));
      expect(await copies(page)).toEqual([
        { path: A, text: "Original A, typed\n" },
      ]);

      // Its Save is Save As, which starts at A; saved elsewhere, its copy
      // goes, and A is as restored.
      const saved = "/fake/A typed.md";
      await page.evaluate((saved) => {
        window.rustModel.savePicks.push(saved);
      }, saved);
      await page.keyboard.press("Control+s");
      await expectSaved(status(page), 18);
      await expectTabs(page, ["B.md", "[A typed.md]", "A.md"]);
      model = await rust(page);
      expect(model.saveDialogs).toEqual([{ name: "A.md", folder: "/fake" }]);
      expect(model.files).toEqual({ ...FILES, [saved]: "Original A, typed\n" });
      await expectCopies(page, []);
      expect(model.offers).toEqual([]);
      // The next start has all three, with nothing unsaved; the file
      // passed in, A again, is its own tab.
      await restart(page);
      await expectTabs(page, ["B.md", "A typed.md", "[A.md]"]);
      return;
    }

    // A isn't open, so the kept text comes back as A's: one tab for A,
    // unsaved, made active by the file passed in; B in its place.
    await expectTabs(page, ["B.md", "[A.md •]"]);
    await expect(label(page)).toHaveAttribute("title", A);
    await expect(lines(page).first()).toHaveText("Original A, typed");
    await expect(prompt(page)).toBeHidden();
    let model = await rust(page);
    expect(model.passedOpens).toEqual([{ args: { request: null }, result: A }]);
    expect(model.documents.filter((doc) => doc.path === A)).toHaveLength(1);
    expect(model.documents).toHaveLength(2);
    expect(await copies(page)).toEqual([
      { path: A, text: "Original A, typed\n" },
    ]);
    expect(model.writes).toEqual([]);
    // The file is as the stopped save left it, which isn't what it held
    // when the text was kept: the tab says so, by the notice and the
    // marker, at the first check for outside changes, and Save asks.
    expect(model.files).toEqual(files);
    // With what the offer's answer said, which the tabs would hide.
    const deleted =
      choice === "Delete the copy" ? `Deleted the recovery copy of ${A}. ` : "";
    await expect(status(page)).toHaveText(`${deleted}${CAME_BACK(1)}`);
    await expect(page.getByRole("alert")).toHaveText(
      "A.md has changed on disk, and this tab has unsaved changes.",
    );
    await expectMarker(page, "A.md", "changed");
    await page.keyboard.press("Control+s");
    await expectAsked(page, A, "has changed on disk");
    await prompt(page).getByRole("button", { name: "Overwrite" }).click();
    await expectSaved(status(page), 18);
    model = await rust(page);
    expect(model.files).toEqual({ ...FILES, [A]: "Original A, typed\n" });
    await expectCopies(page, []);
    expect(model.offers.map(({ id }) => id)).toEqual(
      choice === "Not now" ? [7] : [],
    );
    // The next start has A as saved, with nothing unsaved.
    await restart(page);
    if (choice === "Not now")
      await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectTabs(page, ["B.md", "[A.md]"]);
  });
}

// As Rust leaves the disk when the app stops part-way through a save of A
// (src-tauri/src/document.rs): the copy of A's unsaved text is marked
// loose, so Rust gives it back without its file whatever the offer's
// answer, and this side shows it as Rust has it.
for (const choice of ["Restore", "Delete the copy", "Not now"] as const) {
  test(`after a save of a file stopped part-way, its kept text comes back in a Recovered tab, never as the file's: ${choice}`, async ({
    page,
  }) => {
    const files = { ...FILES, [A]: "Origi" };
    errors = await start(page, {
      files,
      offers: [OFFER],
      session: { version: 1, tabs: [{ path: A }, { path: B }], active: 1 },
      kept: [
        { ...left("earlier-1.unsaved", A, "Original A, typed\n"), loose: true },
      ],
      passed: A,
      init: controlCalls,
      restarts: true,
    });
    await prompt(page).getByRole("button", { name: choice }).click();
    await expectTabs(page, ["[A.md]", "B.md", "Recovered •"]);
    // A's tab is the file's, as the answer left it, with nothing unsaved.
    await expect(lines(page).first()).toHaveText(
      choice === "Restore" ? "Original A" : "Origi",
    );
    let model = await rust(page);
    expect(model.files).toEqual(choice === "Restore" ? FILES : files);
    expect(model.writes).toEqual([]);
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A, typed");
    await expect(marker(page)).toBeVisible();
    await expect(status(page)).toHaveText(RECOVERED(A, true));
    // A Save of A's tab writes A's own text, not the kept text.
    await tab(page, "A.md").click();
    await typeAtEnd(page, "!");
    await page.keyboard.press("Control+s");
    await expectSaved(status(page), null);
    model = await rust(page);
    expect(model.files[A]).toBe(
      choice === "Restore" ? "Original A!\n" : "Origi!",
    );
    // The kept text is still kept, and comes back once, the same way.
    await expectCopies(page, [{ path: A, text: "Original A, typed\n" }]);
    await restart(page);
    if (choice === "Not now")
      await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectTabs(page, ["[A.md]", "B.md", "Recovered •"]);
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A, typed");
    await expect(status(page)).toHaveText(RECOVERED(A, true));
  });
}

test.describe("kept text for a file a Restore has just opened", () => {
  const disk = {
    files: { ...FILES, [A]: "Origi" },
    offers: [OFFER],
    session: {
      version: 1,
      tabs: [{ path: A, unsaved: "earlier-1.unsaved" }, { path: B }],
      active: 1,
    },
    kept: [left("earlier-1.unsaved", A, "Original A, typed\n")],
    restarts: true,
  };

  test("comes back in a Recovered tab, which stays one, with its copy, until it is saved or closed; the restored tab is the file's", async ({
    page,
  }) => {
    errors = await start(page, { ...disk, init: controlCalls });
    await prompt(page).getByRole("button", { name: "Restore" }).click();
    // The restored tab isn't one of the session's, whose tab for A is the
    // kept text's: it stays active, after them.
    await expectTabs(page, ["Recovered •", "B.md", "[A.md]"]);
    await expect(status(page)).toHaveText(CAME_BACK(1));
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(marker(page)).toBeHidden();
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A, typed");
    await expect(status(page)).toHaveText(RECOVERED(A, true));
    let model = await rust(page);
    expect(model.kept).toMatchObject([
      { name: "earlier-1.unsaved", text: "Original A, typed\n" },
    ]);
    expect(model.files).toEqual(FILES);
    expect(model.keeps).toEqual([]);
    expect(model.closes).toEqual([]);
    await expect
      .poll(async () => (await rust(page)).title)
      .toBe("• Recovered — AnotherMD");

    // Its copy follows its edits, and the next start has it once, with the
    // newer text.
    await typeAtEnd(page, "!");
    await expect
      .poll(async () => (await copies(page)).map((copy) => copy.text))
      .toEqual(["Original A, typed!\n"]);
    await restart(page);
    const names = await page.locator('[role="tab"] .tab-name').allTextContents();
    expect(names.filter((name) => name !== "A.md" && name !== "B.md")).toHaveLength(1);
    const other = names.find((name) => name !== "A.md" && name !== "B.md");
    await tab(page, other ?? "").click();
    await expect(lines(page).first()).toHaveText("Original A, typed!");
    await expect(marker(page)).toBeVisible();
    model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.kept).toHaveLength(1);
  });

  test("if the restored tab was typed in while the session's reply was late, nothing typed is lost, and the kept text comes back in a Recovered tab", async ({
    page,
  }) => {
    errors = await start(page, {
      ...disk,
      init: [
        controlCalls,
        () => {
          window.calls.gate = ["restore_session"];
        },
      ],
    });
    await prompt(page).getByRole("button", { name: "Restore" }).click();
    await waiting(page, 1);
    await expectTabs(page, ["[A.md]"]);
    await typeAtEnd(page, " and more");
    await letThrough(page, 0, true);
    await expectTabs(page, ["Recovered •", "B.md", "[A.md •]"]);
    await expect(lines(page).first()).toHaveText("Original A and more");
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("Original A, typed");
    await expect(marker(page)).toBeVisible();
    // Both are kept: the copy that came back, as it was left, and A's.
    await expectCopies(page, [
      { path: A, text: "Original A, typed\n" },
      { path: A, text: "Original A and more\n" },
    ]);
    expect((await rust(page)).files).toEqual(FILES);
  });
});

test("copies the session doesn't name come back last, in Recovered tabs that say which file each was kept for; a damaged one is named with where it is", async ({
  page,
}) => {
  errors = await start(page, {
    session: { version: 1, tabs: [{ path: B }], active: 0 },
    kept: [
      left("earlier-1.unsaved", A, "A, once\n"),
      left("other-1.unsaved", C, "C, typed\n"),
      left("other-2.unsaved", null, "Draft"),
      { ...left("earlier-9.unsaved", C, "lost"), damaged: true },
    ],
    init: controlCalls,
    restarts: true,
  });
  // The session vouches for none of them, so none comes back as its
  // file's, though no tab has A or C open.
  await expectTabs(page, [
    "[B.md]",
    "Recovered •",
    "Recovered 2 •",
    "Untitled •",
  ]);
  const damaged = `${UNSAVED_FOLDER}/earlier-9.unsaved`;
  await expect(status(page)).toHaveText(
    `${CAME_BACK(3)}. Couldn't restore 1 kept copy of unsaved changes: ${damaged}: this kept unsaved text is damaged: it doesn't match its length or checksum, so it wasn't restored; it is still there`,
  );
  await tab(page, "Recovered").click();
  await expect(label(page)).toHaveAttribute("title", "Recovered");
  await expect(lines(page).first()).toHaveText("A, once");
  await expect(status(page)).toHaveText(RECOVERED(A, false));
  await tab(page, "Recovered 2").click();
  await expect(lines(page).first()).toHaveText("C, typed");
  await expect(status(page)).toHaveText(RECOVERED(C, false));
  // Its number is the toolbar's and the window title's too.
  await expect(label(page)).toHaveAttribute("title", "Recovered 2");
  await expect
    .poll(async () => (await rust(page)).title)
    .toBe("• Recovered 2 — AnotherMD");
  await tab(page, "Untitled").click();
  await expect(lines(page).first()).toHaveText("Draft");
  await expect(status(page)).toHaveText("");
  const model = await rust(page);
  expect(model.files).toEqual(FILES);
  expect(model.writes).toEqual([]);
  // The damaged copy is still there, for the next start to name again.
  expect(model.kept.map((copy) => copy.name)).toEqual([
    "earlier-1.unsaved",
    "other-1.unsaved",
    "other-2.unsaved",
    "earlier-9.unsaved",
  ]);
});

test("with no session to ask, a copy marked bound comes back as its file's, and Save still asks if the file has changed since; a loose copy comes back in a Recovered tab", async ({
  page,
}) => {
  errors = await start(page, {
    kept: [
      left("earlier-1.unsaved", A, "A, typed\n"),
      // Kept when B held other text: B has changed since.
      left("earlier-2.unsaved", B, "B, typed\n", "B as it was\n"),
      // A save that stopped part-way left it loose.
      { ...left("earlier-3.unsaved", C, "C, typed\n"), loose: true },
      left("earlier-4.unsaved", null, "Draft"),
    ],
    init: controlCalls,
    restarts: true,
  });
  // With no session, the first tab is the active one.
  await expectTabs(page, ["[A.md •]", "B.md •", "Recovered •", "Untitled •"]);
  await expect(status(page)).toHaveText(CAME_BACK(4));
  await tab(page, "Recovered").click();
  await expect(lines(page).first()).toHaveText("C, typed");
  await expect(status(page)).toHaveText(RECOVERED(C, false));
  // B's Save asks, as for any file changed outside the app; Cancel writes
  // nothing.
  await tab(page, "B.md").click();
  await expect(lines(page).first()).toHaveText("B, typed");
  await expectMarker(page, "B.md", "changed");
  await page.keyboard.press("Control+s");
  await expectAsked(page, B, "has changed on disk");
  await prompt(page).getByRole("button", { name: "Cancel" }).click();
  expect((await rust(page)).files).toEqual(FILES);
  // A's writes the kept text, and its copy goes.
  await tab(page, "A.md").click();
  await expect(lines(page).first()).toHaveText("A, typed");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 9);
  expect((await rust(page)).files).toEqual({ ...FILES, [A]: "A, typed\n" });
  await expectCopies(page, [
    { path: B, text: "B, typed\n" },
    { path: C, text: "C, typed\n" },
    { path: null, text: "Draft" },
  ]);
  await expectTabs(page, ["[A.md]", "B.md •", "Recovered •", "Untitled •"]);
});

test.describe("orders at a start", () => {
  const session = {
    version: 1,
    tabs: [{ path: A, unsaved: "earlier-1.unsaved" }, { path: B }],
    active: 0,
  };
  const kept = [left("earlier-1.unsaved", A, "A, typed\n")];

  test("a file opened while the session's reply is late, which has kept text: its tab keeps what is typed in it, and the kept text comes back untitled", async ({
    page,
  }) => {
    errors = await start(page, {
      session,
      kept,
      restarts: true,
      init: [
        controlCalls,
        () => {
          window.rustModel.defer = "restore_session";
        },
      ],
    });
    await page.waitForFunction(() => window.rustModel.defer === null);
    await open(page, A);
    await settle(page);
    // The open waits for the start; Rust's restore then finds no A open.
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("A, typed");
    expect((await rust(page)).documents).toHaveLength(2);
  });

  test("a second launch's file, which has kept text, handed over while a recovery offer is asked about: Rust holds it until the start is done, and it is its kept tab, not a second one", async ({
    page,
  }) => {
    errors = await start(page, {
      session: { ...session, active: 1 },
      kept,
      offers: [{ ...OFFER, path: C, contents: FILES[C] }],
      restarts: true,
      init: controlCalls,
    });
    await expectOffered(page, C);
    expect(await page.evaluate((A) => window.rustModel.launch(A), A)).toBe(
      "waiting",
    );
    await settle(page);
    await expectTabs(page, []);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("A, typed");
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.documents.map((doc) => doc.path)).toEqual([A, B]);
    expect(await copies(page)).toEqual([{ path: A, text: "A, typed\n" }]);
  });

  test("a window close while the session's reply is late waits for the tabs, keeps nothing new, and the next start has them again", async ({
    page,
  }) => {
    errors = await start(page, {
      session,
      kept,
      restarts: true,
      init: [
        controlCalls,
        () => {
          window.rustModel.hold = "restore_session";
        },
      ],
    });
    await page.waitForFunction(() => window.rustModel.restores === 1);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await page.evaluate(() => window.rustModel.release());
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect(await keeps(page)).toEqual([]);
    expect((await rust(page)).questions).toEqual([]);
    // The next start's reply is held too, by the same script.
    await page.reload();
    await page.waitForFunction(() => window.rustModel.restores === 1);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("A, typed");
  });

  test("a restored tab typed in at once, with its first keep failing: the window close asks about it, and Cancel keeps the older copy", async ({
    page,
  }) => {
    errors = await start(page, {
      session,
      kept,
      restarts: true,
      init: controlCalls,
    });
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await failKeepsOf(page, 1);
    await typeAtEnd(page, "!");
    await answer(page, "cancel");
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await expect
      .poll(async () => (await rust(page)).closeAnswers)
      .toEqual([{ request: 1, close: false }]);
    expect((await rust(page)).questions).toEqual(["A.md"]);
    // The copy it came back with is still there, behind its text.
    expect(await copies(page)).toEqual([{ path: A, text: "A, typed\n" }]);
    await typeAtEnd(page, "?");
    await expect(lines(page).first()).toHaveText("A, typed!?");
  });

  test("a keep of a restored tab's first edit, on its way when the app is killed, leaves the copy it came back with", async ({
    page,
  }) => {
    errors = await start(page, {
      session,
      kept,
      restarts: true,
      init: controlCalls,
    });
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "!");
    await waiting(page, 1);
    await restart(page);
    await expectTabs(page, ["[A.md •]", "B.md"]);
    await expect(lines(page).first()).toHaveText("A, typed");
  });
});

test.describe("orders at a start with no session", () => {
  // The copy's own mark decides: bound, so A's kept text comes back as
  // A's, unless a tab has A open by the time Rust restores.
  const kept = [left("earlier-1.unsaved", A, "A, typed\n")];

  test("a file opened while the restore is late, which has kept text: the open waits for the start, and the kept tab is its tab", async ({
    page,
  }) => {
    errors = await start(page, {
      kept,
      restarts: true,
      init: [
        controlCalls,
        () => {
          window.rustModel.defer = "restore_session";
        },
      ],
    });
    await page.waitForFunction(() => window.rustModel.defer === null);
    await open(page, A);
    await settle(page);
    await page.evaluate(() => window.rustModel.resume());
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("A, typed");
    expect((await rust(page)).documents).toHaveLength(1);
    expect(await copies(page)).toEqual([{ path: A, text: "A, typed\n" }]);
  });

  test("a second launch's file, which has kept text, handed over while a recovery offer is asked about: it is its kept tab, not a second one", async ({
    page,
  }) => {
    errors = await start(page, {
      kept,
      offers: [{ ...OFFER, path: C, contents: FILES[C] }],
      restarts: true,
      init: controlCalls,
    });
    await expectOffered(page, C);
    expect(await page.evaluate((A) => window.rustModel.launch(A), A)).toBe(
      "waiting",
    );
    await settle(page);
    await prompt(page).getByRole("button", { name: "Not now" }).click();
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("A, typed");
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.documents.map((doc) => doc.path)).toEqual([A]);
  });

  test("a Restore of a recovery copy of the same file opens the file first: the kept text comes back in a Recovered tab", async ({
    page,
  }) => {
    errors = await start(page, {
      files: { ...FILES, [A]: "Origi" },
      kept,
      offers: [OFFER],
      restarts: true,
      init: controlCalls,
    });
    await expectOffered(page, A);
    await prompt(page).getByRole("button", { name: "Restore" }).click();
    // The restored tab stays active, after the kept one.
    await expectTabs(page, ["Recovered •", "[A.md]"]);
    await expect(lines(page).first()).toHaveText("Original A");
    await expect(marker(page)).toBeHidden();
    await tab(page, "Recovered").click();
    await expect(lines(page).first()).toHaveText("A, typed");
    await expect(status(page)).toHaveText(RECOVERED(A, true));
    const model = await rust(page);
    expect(model.files).toEqual(FILES);
    expect(model.kept).toMatchObject([
      { name: "earlier-1.unsaved", text: "A, typed\n" },
    ]);
  });

  test("a window close while the restore's reply is late waits for the tab, keeps nothing new, and the next start has it again, as its file's", async ({
    page,
  }) => {
    errors = await start(page, {
      kept,
      restarts: true,
      init: [
        controlCalls,
        () => {
          window.rustModel.hold = "restore_session";
        },
      ],
    });
    await page.waitForFunction(() => window.rustModel.restores === 1);
    expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
      "webview",
    );
    await settle(page);
    expect((await rust(page)).closeAnswers).toEqual([]);
    await page.evaluate(() => window.rustModel.release());
    await expect
      .poll(() => page.evaluate(() => window.rustModel.closed))
      .toBe(true);
    expect(await keeps(page)).toEqual([]);
    expect((await rust(page)).questions).toEqual([]);
    // The tab is in the session now, which vouches for its copy.
    expect((await rust(page)).session?.tabs).toEqual([
      { path: A, unsaved: "earlier-1.unsaved" },
    ]);
    await page.reload();
    await page.waitForFunction(() => window.rustModel.restores === 1);
    await page.evaluate(() => window.rustModel.release());
    await expectTabs(page, ["[A.md •]"]);
    await expect(lines(page).first()).toHaveText("A, typed");
  });

  test("a Save of the tab before its first keep writes the file once, its copy goes, and the next start brings nothing back", async ({
    page,
  }) => {
    errors = await start(page, { kept, restarts: true, init: controlCalls });
    await expectTabs(page, ["[A.md •]"]);
    await gate(page, "keep_unsaved");
    await typeAtEnd(page, "!");
    await waiting(page, 1);
    await page.keyboard.press("Control+s");
    await expectSaved(status(page), 10);
    await letThrough(page);
    await expect(marker(page)).toBeHidden();
    expect((await rust(page)).files).toEqual({ ...FILES, [A]: "A, typed!\n" });
    await expectCopies(page, []);
    await restart(page);
    await expectTabs(page, ["[A.md]"]);
    await expect(lines(page).first()).toHaveText("A, typed!");
  });
});
