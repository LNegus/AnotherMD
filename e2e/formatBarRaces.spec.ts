import { expect, type Page, test } from "@playwright/test";
import type { Held } from "./formatBarPage.ts";
import { expectTabs, openTab, start, waitForQuestions } from "./appTabs.ts";

// The formatting toolbar (src/FormatBar.tsx) when a press meets something
// else under way: a press and a switch of tab, or a close, in the same
// task, before the press's action runs (Editor.format() acts a microtask
// after it is called); and the Heading menu open as another tab is shown,
// by a key or by a second launch. The shown tab is never changed by a press
// made on another, a press is never lost by a close that doesn't ask, and
// the menu never acts on a tab it wasn't opened for. In the App on the
// model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

const PAGE = "/e2e/formatBarPage.ts";
type PageHelpers = typeof import("./formatBarPage.ts");

const A = "/fake/A.md";
const B = "/fake/B.md";
const C = "/fake/C.md";
const FILES: Record<string, string> = { [A]: "a word\n", [B]: "b word\n", [C]: "c word\n" };

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });
const headingButton = (page: Page) => bar(page).getByRole("button", { name: /^Heading: / });
const menu = (page: Page) => page.getByRole("menu", { name: "Heading" });

const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

/**
 * In one task: press the toolbar's `name` button, and send the window the
 * keydown of Ctrl with `key`, before or after the press.
 */
const pressWithKey = (page: Page, name: string, key: { key: string; code: string; shift?: boolean }, first: "press" | "key") =>
  page.evaluate(
    ({ name, key, first }) => {
      const press = () =>
        document.querySelector<HTMLButtonElement>(`.format-bar [aria-label="${name}"]`)!.click();
      const send = () =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: key.key,
            code: key.code,
            ctrlKey: true,
            shiftKey: key.shift ?? false,
            bubbles: true,
            cancelable: true,
          }),
        );
      if (first === "press") {
        press();
        send();
      } else {
        send();
        press();
      }
    },
    { name, key, first },
  );

const NEXT_TAB = { key: "Tab", code: "Tab" };

for (const first of ["press", "key"] as const) {
  test(`a press and a switch of tab in one task (${first} first): neither tab is changed, and nothing is unsaved`, async ({
    page,
  }) => {
    errors = await start(page, { files: FILES });
    await openTab(page, A);
    await openTab(page, B);
    await page.keyboard.press("Control+Shift+Tab");
    await expectTabs(page, ["[A.md]", "B.md"]);
    await select(page, 2, 6);
    await pressWithKey(page, "Bold (Ctrl+B)", NEXT_TAB, first);
    await expectTabs(page, ["A.md", "[B.md]"]);
    await page.waitForTimeout(300);
    expect((await held(page)).doc).toBe("¦b word\n");
    expect((await held(page)).undo).toBe(0);
    await page.keyboard.press("Control+Shift+Tab");
    await expectTabs(page, ["[A.md]", "B.md"]);
    expect((await held(page)).doc).toBe("a «word»\n");
    expect((await held(page)).undo).toBe(0);
  });
}

test("a press and Ctrl+W in one task: the press is applied, and the close then asks, so Cancel keeps it", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, A);
  await select(page, 2, 6);
  await pressWithKey(page, "Bold (Ctrl+B)", { key: "w", code: "KeyW" }, "press");
  // Rust asks Save, Don't Save or Cancel; the model answers Cancel.
  expect(await waitForQuestions(page, 1)).toEqual(["A.md"]);
  await expectTabs(page, ["[A.md •]"]);
  await expect.poll(async () => (await held(page)).doc).toBe("a **«word»**\n");
  expect((await held(page)).undo).toBe(1);
  expect(await page.evaluate((path) => window.rustModel.files[path], A)).toBe("a word\n");
});

test("Ctrl+W, then a press, in one task: either the tab closes with its file's text or the close asks, and nothing is written", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, A);
  await openTab(page, B);
  await select(page, 2, 6);
  await pressWithKey(page, "Bold (Ctrl+B)", { key: "w", code: "KeyW" }, "key");
  // Which runs first is the close's to say: if it made the tab read-only
  // first, the press does nothing and the tab closes; if not, the press
  // is applied and the close asks (the model answers Cancel).
  const outcome = async () =>
    (await page.evaluate(() => window.rustModel.questions.length)) > 0
      ? "asked"
      : (await page.locator('[role="tab"]').count()) === 1
        ? "closed"
        : "open";
  await expect.poll(outcome).not.toBe("open");
  test.info().annotations.push({ type: "outcome", description: await outcome() });
  if ((await outcome()) === "asked") {
    await expectTabs(page, ["A.md", "[B.md •]"]);
    expect((await held(page)).doc).toBe("b **«word»**\n");
  } else {
    await expectTabs(page, ["[A.md]"]);
    expect((await held(page)).doc).toBe("¦a word\n");
  }
  expect(await page.evaluate((path) => window.rustModel.files[path], B)).toBe("b word\n");
  expect(await page.evaluate(() => window.rustModel.writes.length)).toBe(0);
});

test("the Heading menu open as another tab is shown, by a key or by a second launch: it closes, and no tab changes", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, A);
  await openTab(page, B);
  await select(page, 2);

  // By Ctrl+Tab, with the focus in the menu.
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Control+Tab");
  await expectTabs(page, ["[A.md]", "B.md"]);
  await expect(menu(page)).toHaveCount(0);
  expect((await held(page)).undo).toBe(0);

  // By a second launch that opens another file, which is shown.
  await select(page, 2);
  await headingButton(page).click();
  await expect(menu(page)).toBeVisible();
  await page.evaluate((path) => window.rustModel.launch(path), C);
  await expectTabs(page, ["A.md", "B.md", "[C.md]"]);
  await expect(menu(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  for (const [i, name] of ["A.md", "B.md", "C.md"].entries()) {
    await page.keyboard.press(`Control+${i + 1}`);
    await expectTabs(
      page,
      ["A.md", "B.md", "C.md"].map((tab) => (tab === name ? `[${tab}]` : tab)),
    );
    const now = await held(page);
    expect(now.undo, name).toBe(0);
  }
  for (const path of [A, B, C])
    expect(await page.evaluate((path) => window.rustModel.files[path], path)).toBe(FILES[path]);
});

test("typing, then a press straight after: the typed text is in the document the press acts on", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, A);
  await select(page, 4);
  await page.keyboard.type("x");
  await bar(page).getByRole("button", { name: "Bold (Ctrl+B)", exact: true }).click();
  await expect.poll(async () => (await held(page)).doc).toBe("a **wox¦rd**\n");
  // Two undo steps: the typing, then the press.
  expect((await held(page)).undo).toBe(2);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await held(page)).doc).toBe("a wox¦rd\n");
});
