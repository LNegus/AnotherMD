import { expect, type Page, test } from "@playwright/test";
import {
  A,
  activeTab,
  answer,
  B,
  C,
  closeButton,
  expectTabs,
  label,
  lines,
  newTab,
  openTab,
  rustTabs,
  savePick,
  settle,
  start,
  status,
  tab,
  typeAtEnd,
  waitForCount,
  waitForQuestions,
} from "./appTabs.ts";
import { controlCalls, fullDisk } from "./appKeep.ts";
import { rust } from "./rust.ts";
import {
  dragOver,
  dragTo,
  expectTold,
  startWithFive,
  tabBox,
  told,
} from "./tabBar.ts";
import { expectSaved } from "./saved.ts";

// The tab bar (src/TabBar.tsx), in the App on the model of the Rust
// commands (e2e/rust.ts): dragging a tab to move it, closing one with a
// middle-click, the bar's own keys, telling tabs of one name apart, and
// keeping the active tab in view. The app's shortcuts are in
// e2e/tabShortcuts.spec.ts, and what arrives late in
// e2e/tabBarRaces.spec.ts.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** The name of the tab that has the focus, or null if none has. */
const focusedTab = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    return focused?.getAttribute("role") === "tab"
      ? (focused.querySelector(".tab-name")?.textContent ?? "")
      : null;
  });

const FIVE_PATHS = ["A", "B", "C", "D", "E"].map((name) => `/fake/${name}.md`);

/** The session's files, for the tabs named by `letters`: `BCDEA`. */
const paths = (letters: string) =>
  [...letters].map((letter) => `/fake/${letter}.md`);

test("dragging a tab to either end or to the middle moves it there, and Rust hears the new order, which is the session's", async ({
  page,
}) => {
  errors = await startWithFive(page);
  expect((await told(page)).session).toEqual(FIVE_PATHS);
  const sets = (await rust(page)).tabsSet.length;

  // To the far end.
  await dragTo(page, "A.md", "E.md");
  await expectTabs(page, ["B.md", "C.md", "D.md", "[E.md]", "A.md"]);
  await expectTold(page, [2, 3, 4, 5, 1], 5);
  expect((await told(page)).session).toEqual(paths("BCDEA"));

  // Back to the near end.
  await dragTo(page, "A.md", "B.md");
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expectTold(page, [1, 2, 3, 4, 5], 5);

  // To the middle, from the left and from the right.
  await dragTo(page, "A.md", "C.md");
  await expectTabs(page, ["B.md", "C.md", "A.md", "D.md", "[E.md]"]);
  await expectTold(page, [2, 3, 1, 4, 5], 5);
  await dragTo(page, "E.md", "C.md");
  await expectTabs(page, ["B.md", "[E.md]", "C.md", "A.md", "D.md"]);
  await expectTold(page, [2, 5, 3, 1, 4], 5);
  expect((await told(page)).session).toEqual(paths("BECAD"));

  // One call per drop, each with every tab once, and the same tab active.
  const model = await rust(page);
  expect(model.tabsSet.slice(sets)).toEqual([
    { ids: [2, 3, 4, 5, 1], active: 5, numbered: [], result: "ok" },
    { ids: [1, 2, 3, 4, 5], active: 5, numbered: [], result: "ok" },
    { ids: [2, 3, 1, 4, 5], active: 5, numbered: [], result: "ok" },
    { ids: [2, 5, 3, 1, 4], active: 5, numbered: [], result: "ok" },
  ]);
  // No drag showed another tab, changed any text or closed anything, and
  // the editor has the focus again.
  expect(model.title).toBe("E.md — AnotherMD");
  expect(model.documents).toHaveLength(5);
  expect(model.closes).toEqual([]);
  expect(model.writes).toEqual([]);
  await expect(label(page)).toHaveAttribute("title", "/fake/E.md");
  await expect(lines(page)).toHaveText(["Original E", ""]);
  expect((await activeTab(page)).focused).toBe(true);
});

test("dragging a tab that isn't active moves it without showing it, and its text and unsaved changes go with it", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await tab(page, "D.md").click();
  await expectTabs(page, ["A.md", "B.md •", "C.md", "[D.md]", "E.md"]);

  await dragTo(page, "B.md", "E.md");
  await expectTabs(page, ["A.md", "C.md", "[D.md]", "E.md", "B.md •"]);
  await expectTold(page, [1, 3, 4, 5, 2], 4);
  await expect(label(page)).toHaveAttribute("title", "/fake/D.md");
  expect((await activeTab(page)).focused).toBe(true);

  // B is still B: its own text, saved to its own file.
  await tab(page, "B.md").click();
  await expect(lines(page)).toHaveText(["Original B edited", ""]);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 18);
  const model = await rust(page);
  expect(model.writes).toEqual([
    {
      cmd: "save_file",
      openId: 2,
      contents: "Original B edited\n",
      overwrite: false,
      result: B,
    },
  ]);
  expect(model.files[A]).toBe("Original A\n");
});

test("a press without a drag is a click, and a drag let go where it began or ended with Escape moves nothing", async ({
  page,
}) => {
  errors = await startWithFive(page);
  const sets = (await rust(page)).tabsSet.length;

  // A press that moves less than a drag takes shows the tab.
  const box = await tabBox(page, "B.md").boundingBox();
  if (!box) throw new Error("no tab");
  await page.mouse.move(box.x + 12, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 14, box.y + box.height / 2);
  await page.mouse.up();
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await waitForCount(page, "tabsSet", sets + 1);

  // Dragged away and back: dropped in its own place.
  await dragOver(page, "A.md", "D.md");
  await expect(page.getByRole("tablist")).toHaveAttribute(
    "data-dragging",
    "true",
  );
  const home = await tabBox(page, "B.md").boundingBox();
  if (!home) throw new Error("no tab");
  await page.mouse.move(12, home.y + home.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole("tablist")).toHaveAttribute(
    "data-dragging",
    "false",
  );
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);

  // Escape during a drag ends it, and letting go afterwards does nothing.
  await dragOver(page, "A.md", "E.md");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tablist")).toHaveAttribute(
    "data-dragging",
    "false",
  );
  await page.mouse.up();
  await settle(page);
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
  // Neither told Rust anything, nor showed the tab dragged or the one it
  // was let go over.
  expect((await rust(page)).tabsSet).toHaveLength(sets + 1);
  await expect(label(page)).toHaveAttribute("title", B);
  expect((await activeTab(page)).focused).toBe(true);
});

test("a drag at an end of a bar too narrow for its tabs scrolls it, so a tab can go from one end to the other", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  const names = Array.from(
    { length: 12 },
    (_, i) => `a-long-file-name-number-${String(i + 1).padStart(2, "0")}.md`,
  );
  errors = await start(page, {
    files: Object.fromEntries(names.map((name) => [`/fake/${name}`, name])),
  });
  for (const name of names) await openTab(page, `/fake/${name}`);
  await page.keyboard.press("Control+1");
  await expect(tab(page, names[0])).toBeInViewport();
  const bar = page.getByRole("tablist");
  expect(await bar.evaluate((bar) => bar.scrollLeft)).toBe(0);

  // Dragged to the bar's right end and held there, the bar scrolls to its
  // last tab.
  const from = await tabBox(page, names[0]).boundingBox();
  if (!from) throw new Error("no tab");
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + 12, y);
  await page.mouse.down();
  await page.mouse.move(630, y, { steps: 8 });
  await expect
    .poll(() =>
      bar.evaluate(
        (bar) => bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 1,
      ),
    )
    .toBe(true);
  await page.mouse.up();

  await expectTabs(page, [
    ...names.slice(1),
    `[${names[0]}]`,
  ]);
  await expectTold(page, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1], 1);
  // The page itself never scrolled sideways.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(640);
});

test("a middle-click on a tab closes it, as its close button does: at once if it is saved, and asking first if it isn't", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await tab(page, "E.md").click();

  // A saved tab that isn't active: gone, and nothing else changes.
  await tab(page, "C.md").click({ button: "middle" });
  await expectTabs(page, ["A.md", "B.md •", "D.md", "[E.md]"]);
  await waitForCount(page, "closes", 1);
  expect((await rust(page)).questions).toEqual([]);

  // An unsaved one asks, with it shown. Cancel keeps it and its text.
  await answer(page, "cancel");
  await tab(page, "B.md").click({ button: "middle" });
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await expectTabs(page, ["A.md", "[B.md •]", "D.md", "E.md"]);
  await expect(lines(page)).toHaveText(["Original B edited", ""]);

  // Don't Save closes it, writing nothing.
  await answer(page, "discard");
  await tab(page, "B.md").click({ button: "middle" });
  await expectTabs(page, ["A.md", "[D.md]", "E.md"]);
  await waitForCount(page, "closes", 2);
  const model = await rust(page);
  expect(model.questions).toEqual(["B.md", "B.md"]);
  expect(model.closes).toEqual([
    { openId: 3, result: "ok" },
    { openId: 2, result: "ok" },
  ]);
  expect(model.writes).toEqual([]);
  expect(model.files[B]).toBe("Original B\n");

  // Pressed on one tab and let go on another, it closes neither.
  const from = await tabBox(page, "A.md").boundingBox();
  const to = await tabBox(page, "E.md").boundingBox();
  if (!from || !to) throw new Error("no tab");
  await page.mouse.move(from.x + 12, from.y + from.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(to.x + 12, to.y + to.height / 2);
  await page.mouse.up({ button: "middle" });
  await settle(page);
  await expectTabs(page, ["A.md", "[D.md]", "E.md"]);
});

test("a middle-click on a tab pastes nothing into the editor, where Linux pastes the selection", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // Text selected with the mouse is Linux's selection, which a middle-click
  // pastes at the caret of whatever has the focus when the button comes
  // up. Elsewhere there is none, and nothing to paste.
  await lines(page).first().dblclick();
  await page.keyboard.press("End");

  // Closing a tab, pressing one and letting go on another, and a
  // middle-click on a close button: the editor's text stays as it is.
  await tab(page, "C.md").click({ button: "middle" });
  await expectTabs(page, ["A.md", "B.md", "D.md", "[E.md]"]);
  const from = await tabBox(page, "A.md").boundingBox();
  const to = await tabBox(page, "D.md").boundingBox();
  if (!from || !to) throw new Error("no tab");
  await page.mouse.move(from.x + 12, from.y + from.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(to.x + 12, to.y + to.height / 2);
  await page.mouse.up({ button: "middle" });
  await closeButton(page, "B.md").click({ button: "middle" });
  await settle(page);
  await expect(lines(page)).toHaveText(["Original E", ""]);
  await expectTabs(page, ["A.md", "D.md", "[E.md]"]);
  expect((await rust(page)).writes).toEqual([]);

  // And the editor still has the focus: typing goes on where it was.
  await page.keyboard.type("!");
  await expect(lines(page)).toHaveText(["Original E!", ""]);
});

test("in the bar, the arrow keys, Home and End move the focus between the tabs, and Enter or Space shows the focused one", async ({
  page,
}) => {
  errors = await startWithFive(page);
  // One stop in the Tab order: the active tab. The close buttons have none.
  expect(
    await page
      .locator('.tab-bar [tabindex="0"]')
      .evaluateAll((stops) =>
        stops.map((stop) => stop.querySelector(".tab-name")?.textContent),
      ),
  ).toEqual(["E.md"]);
  expect(
    await page
      .locator(".tab-bar button")
      .evaluateAll((buttons) => buttons.filter((b) => b.tabIndex !== -1).length),
  ).toBe(1);

  await tab(page, "E.md").focus();
  // Round the ends, both ways.
  await page.keyboard.press("ArrowRight");
  expect(await focusedTab(page)).toBe("A.md");
  await page.keyboard.press("ArrowLeft");
  expect(await focusedTab(page)).toBe("E.md");
  await page.keyboard.press("ArrowLeft");
  expect(await focusedTab(page)).toBe("D.md");
  await page.keyboard.press("Home");
  expect(await focusedTab(page)).toBe("A.md");
  await page.keyboard.press("End");
  expect(await focusedTab(page)).toBe("E.md");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  expect(await focusedTab(page)).toBe("B.md");
  // Moving the focus shows nothing.
  await expectTabs(page, ["A.md", "B.md", "C.md", "D.md", "[E.md]"]);
  await expect(label(page)).toHaveAttribute("title", "/fake/E.md");

  // Enter shows the focused tab, and the focus stays on it.
  await page.keyboard.press("Enter");
  await expectTabs(page, ["A.md", "[B.md]", "C.md", "D.md", "E.md"]);
  await expect(label(page)).toHaveAttribute("title", B);
  await expect(lines(page)).toHaveText(["Original B", ""]);
  expect(await focusedTab(page)).toBe("B.md");
  await expectTold(page, [1, 2, 3, 4, 5], 2);

  // So does Space.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expectTabs(page, ["A.md", "B.md", "[C.md]", "D.md", "E.md"]);
  await expect(lines(page)).toHaveText(["Original C", ""]);
  expect(await focusedTab(page)).toBe("C.md");
  // The stop in the Tab order follows the active tab.
  await expect(tab(page, "C.md")).toHaveAttribute("tabindex", "0");
  await expect(tab(page, "E.md")).toHaveAttribute("tabindex", "-1");

  // A click with the mouse still gives the editor the focus.
  await tab(page, "D.md").click();
  await expect(label(page)).toHaveAttribute("title", "/fake/D.md");
  expect((await activeTab(page)).focused).toBe(true);
  await page.keyboard.type("x");
  await expectTabs(page, ["A.md", "B.md", "C.md", "[D.md •]", "E.md"]);
});

test("tabs whose files have the same name show their folders, as few of them as tell them apart", async ({
  page,
}) => {
  const files = {
    "/me/work/notes.md": "work\n",
    "/me/personal/notes.md": "personal\n",
    "/me/a/drafts/notes.md": "a\n",
    "/me/b/drafts/notes.md": "b\n",
    "/notes.md": "root\n",
    "/me/other.md": "other\n",
  };
  errors = await start(page, { files });
  const folders = () =>
    page
      .locator('[role="tab"]')
      .evaluateAll((tabs) =>
        tabs.map((tab) =>
          [".tab-name", ".tab-folder"]
            .map((part) => tab.querySelector(part)?.textContent ?? "")
            .join(" ")
            .trim(),
        ),
      );

  // One tab of a name shows no folder.
  await openTab(page, "/me/work/notes.md");
  await openTab(page, "/me/other.md");
  expect(await folders()).toEqual(["notes.md", "other.md"]);

  // A second of the name: both show theirs.
  await openTab(page, "/me/personal/notes.md");
  expect(await folders()).toEqual([
    "notes.md work",
    "other.md",
    "notes.md personal",
  ]);
  // Each close button says which it closes.
  await expect(
    page.getByRole("button", { name: "Close notes.md in work", exact: true }),
  ).toHaveCount(1);
  await expect(closeButton(page, "other.md")).toHaveCount(1);

  // Folders of one name too: one more folder each. A file at the root
  // shows the root.
  await openTab(page, "/me/a/drafts/notes.md");
  await openTab(page, "/me/b/drafts/notes.md");
  await openTab(page, "/notes.md");
  expect(await folders()).toEqual([
    "notes.md work",
    "other.md",
    "notes.md personal",
    "notes.md a/drafts",
    "notes.md b/drafts",
    "notes.md /",
  ]);
  // The tooltip is still the whole path.
  await expect(
    page.locator('[role="tab"][title="/me/a/drafts/notes.md"]'),
  ).toHaveCount(1);

  // As they close, the rest show only what still tells them apart, and
  // the last of the name shows no folder again.
  const close = (folder: string) =>
    page
      .getByRole("button", { name: `Close notes.md in ${folder}`, exact: true })
      .click();
  await close("a/drafts");
  await expect
    .poll(folders)
    .toEqual([
      "notes.md work",
      "other.md",
      "notes.md personal",
      "notes.md drafts",
      "notes.md /",
    ]);
  await close("drafts");
  await close("/");
  await close("personal");
  await expect.poll(folders).toEqual(["notes.md", "other.md"]);

  // Save As onto a name another tab has: both show their folders.
  await tab(page, "other.md").click();
  await savePick(page, "/me/personal/notes.md");
  await page.keyboard.press("Control+Shift+s");
  await expect.poll(folders).toEqual(["notes.md work", "notes.md personal"]);
});

test("untitled tabs are numbered from the second on, and each keeps its number while it is untitled", async ({
  page,
}) => {
  errors = await start(page);
  await newTab(page);
  await expectTabs(page, ["[Untitled]"]);
  await newTab(page);
  await newTab(page);
  await expectTabs(page, ["Untitled", "Untitled 2", "[Untitled 3]"]);
  await expect(tab(page, "Untitled 2")).toHaveAttribute("title", "Untitled 2");
  await typeAtEnd(page, "third");

  // Closing the first leaves the others their numbers, and the next new
  // one takes the number that is free.
  await closeButton(page, "Untitled").click();
  await expectTabs(page, ["Untitled 2", "[Untitled 3 •]"]);
  await newTab(page);
  await expectTabs(page, ["Untitled 2", "Untitled 3 •", "[Untitled]"]);

  // Saved under a name, a tab gives its number up; moving one keeps it.
  await tab(page, "Untitled 3").click();
  await savePick(page, "/fake/Third.md");
  await page.keyboard.press("Control+s");
  await expectTabs(page, ["Untitled 2", "[Third.md]", "Untitled"]);
  await dragTo(page, "Untitled", "Untitled 2");
  await expectTabs(page, ["Untitled", "Untitled 2", "[Third.md]"]);
  await newTab(page);
  await expectTabs(page, ["Untitled", "Untitled 2", "Third.md", "[Untitled 3]"]);

  const model = await rust(page);
  expect(model.files["/fake/Third.md"]).toBe("third");
  expect(await rustTabs(page)).toMatchObject({ tabs: [4, 2, 3, 5], active: 5 });
});

test("the toolbar, the window title and Rust's questions call an untitled tab what the tab bar calls it", async ({
  page,
}) => {
  errors = await start(page);
  const title = async () => (await rust(page)).title;
  await newTab(page);
  await newTab(page);
  await expectTabs(page, ["Untitled", "[Untitled 2]"]);
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expect.poll(title).toBe("Untitled 2 — AnotherMD");
  await typeAtEnd(page, "second");
  await expect.poll(title).toBe("• Untitled 2 — AnotherMD");
  await tab(page, "Untitled").click();
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  await expect.poll(title).toBe("Untitled — AnotherMD");
  await typeAtEnd(page, "first");

  // Each question names its own tab, which is shown while it is asked.
  await answer(page, "cancel", "cancel");
  await closeButton(page, "Untitled 2").click();
  expect(await waitForQuestions(page, 1)).toEqual(["Untitled 2"]);
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expect(status(page)).toHaveText(
    "Cancelled. The tab stays open, and the unsaved changes are still here.",
  );
  await closeButton(page, "Untitled").click();
  expect(await waitForQuestions(page, 2)).toEqual(["Untitled 2", "Untitled"]);
  await expectTabs(page, ["[Untitled •]", "Untitled 2 •"]);

  // Saved under a name, it is called by its file; a new tab takes the
  // number that is free, and Rust hears it.
  await tab(page, "Untitled 2").click();
  await savePick(page, "/fake/Second.md");
  await page.keyboard.press("Control+s");
  await expectTabs(page, ["Untitled •", "[Second.md]"]);
  await expect(label(page)).toHaveAttribute("title", "/fake/Second.md");
  await expect.poll(title).toBe("Second.md — AnotherMD");
  await newTab(page);
  await expectTabs(page, ["Untitled •", "Second.md", "[Untitled 2]"]);
  await expect(label(page)).toHaveAttribute("title", "Untitled 2");
  await expect.poll(title).toBe("Untitled 2 — AnotherMD");
  const model = await rust(page);
  expect(model.tabsSet.at(-1)).toEqual({
    ids: [1, 2, 3],
    active: 3,
    numbered: [[3, 2]],
    result: "ok",
  });
  expect(model.files["/fake/Second.md"]).toBe("second");
  expect(model.closes).toEqual([]);
});

test("the window's close asks about each unsaved untitled tab by the name its tab has", async ({
  page,
}) => {
  // With no unsaved text kept, as on a full disk, so the close asks.
  errors = await start(page, { init: [controlCalls, fullDisk] });
  for (const text of ["first", "second", "third"]) {
    await newTab(page);
    await typeAtEnd(page, text);
  }
  await expectTabs(page, ["Untitled •", "Untitled 2 •", "[Untitled 3 •]"]);
  await expectTold(page, [1, 2, 3], 3);

  await answer(page, "discard", "discard", "cancel");
  expect(await page.evaluate(() => window.rustModel.requestClose())).toBe(
    "webview",
  );
  expect(await waitForQuestions(page, 3)).toEqual([
    "Untitled",
    "Untitled 2",
    "Untitled 3",
  ]);
  await waitForCount(page, "closeAnswers", 1);
  // Cancelled at the third: the window stays, with every tab and its text.
  const model = await rust(page);
  expect(model.closeAnswers).toEqual([{ request: 1, close: false }]);
  expect(model.closed).toBe(false);
  expect(model.closes).toEqual([]);
  await expectTabs(page, ["Untitled •", "Untitled 2 •", "[Untitled 3 •]"]);
  await expect(label(page)).toHaveAttribute("title", "Untitled 3");
  await expect(lines(page).first()).toHaveText("third");
});

test("a tab with unsaved changes shows a dot where its close button is, which the button takes the place of under the pointer", async ({
  page,
}) => {
  errors = await startWithFive(page);
  await tab(page, "B.md").click();
  await typeAtEnd(page, " edited");
  await tab(page, "E.md").click();
  await page.mouse.move(400, 400);
  const dot = tabBox(page, "B.md").locator(".tab-modified");
  const close = (name: string) => tabBox(page, name).locator(".tab-close");
  // The cross in the button: the button's box stays in place, with its
  // background under the pointer, and only the cross is hidden.
  const cross = (name: string) => close(name).locator(".icon");

  // Unsaved, and not under the pointer: the dot, and no cross.
  await expect(dot).toHaveCSS("opacity", "1");
  await expect(cross("B.md")).toHaveCSS("opacity", "0");
  // The dot is drawn over the button's place.
  const [dotBox, closeBox] = await Promise.all([
    dot.boundingBox(),
    close("B.md").boundingBox(),
  ]);
  if (!dotBox || !closeBox) throw new Error("not drawn");
  expect(dotBox.x).toBeGreaterThanOrEqual(closeBox.x);
  expect(dotBox.x + dotBox.width).toBeLessThanOrEqual(
    closeBox.x + closeBox.width,
  );
  // The active tab shows its button, and a saved one that is neither
  // active nor under the pointer shows nothing.
  await expect(cross("E.md")).not.toHaveCSS("opacity", "0");
  await expect(cross("A.md")).toHaveCSS("opacity", "0");

  // Under the pointer: the button, in place of the dot.
  await tabBox(page, "B.md").hover({ position: { x: 12, y: 12 } });
  await expect(dot).toHaveCSS("opacity", "0");
  await expect(cross("B.md")).not.toHaveCSS("opacity", "0");
  await tabBox(page, "A.md").hover({ position: { x: 12, y: 12 } });
  await expect(cross("A.md")).not.toHaveCSS("opacity", "0");

  // A click where the dot is closes the tab, asking first, with it shown.
  await answer(page, "discard");
  await page.mouse.move(400, 400);
  await page.mouse.click(
    dotBox.x + dotBox.width / 2,
    dotBox.y + dotBox.height / 2,
  );
  await expectTabs(page, ["A.md", "[C.md]", "D.md", "E.md"]);
  expect(await waitForQuestions(page, 1)).toEqual(["B.md"]);
});

test("the active tab is brought back into view when the tabs or the window change, and scrolling the bar by hand is left alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  const names = Array.from(
    { length: 12 },
    (_, i) => `a-long-file-name-number-${String(i + 1).padStart(2, "0")}.md`,
  );
  errors = await start(page, {
    files: {
      ...Object.fromEntries(names.map((name) => [`/fake/${name}`, name])),
      [C]: "Original C\n",
    },
  });
  for (const name of names) await openTab(page, `/fake/${name}`);
  const bar = page.getByRole("tablist");
  const last = tab(page, names[11]);
  await expect(last).toBeInViewport({ ratio: 1 });

  // The wheel scrolls the bar sideways, away from the active tab, and it
  // stays where it was put.
  // (The pointer is put on the bar each time: a narrower window gives the
  // toolbar another row, which moves the bar down.)
  const wheelToStart = async () => {
    const box = await bar.boundingBox();
    if (!box) throw new Error("no bar");
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.wheel(0, -5000);
    await expect.poll(() => bar.evaluate((bar) => bar.scrollLeft)).toBe(0);
  };
  await wheelToStart();
  await settle(page);
  expect(await bar.evaluate((bar) => bar.scrollLeft)).toBe(0);
  await expect(last).not.toBeInViewport();

  // A narrower window brings it back.
  await page.setViewportSize({ width: 500, height: 480 });
  await expect(last).toBeInViewport({ ratio: 1 });

  // So does a tab closing, and the active tab being moved.
  await wheelToStart();
  await closeButton(page, names[0]).click();
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Control+Shift+PageUp");
  await wheelToStart();
  await page.keyboard.press("Control+Shift+PageDown");
  await expect(last).toBeInViewport({ ratio: 1 });

  // And a tab shown from the keyboard, or opened at the far end.
  await page.keyboard.press("Control+1");
  await expect(tab(page, names[1])).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Control+9");
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(500);
  await page.keyboard.press("Control+1");
  await openTab(page, C);
  await expect(tab(page, "C.md")).toBeInViewport({ ratio: 1 });
  await expect(label(page)).toHaveAttribute("title", C);
});
