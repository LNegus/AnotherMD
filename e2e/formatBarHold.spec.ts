import { expect, type Page, test } from "@playwright/test";
import type { Held } from "./formatBarPage.ts";
import { A, openTab, prompt, start, typeAtEnd } from "./appTabs.ts";
import {
  answerPrompt,
  check,
  notice,
  noticeButton,
  outside,
  watching,
} from "./outsideTabs.ts";

// The formatting toolbar reads the selection again when its tab's hold ends
// (src/editor/codemirror.ts, "The status bar"; src/FormatBar.tsx). A close
// of an unsaved tab, and a reload, hold the tab read-only while they ask
// (src/document.ts, `hold()`), and the toolbar shows every action disabled
// then. Before, a read that landed in the hold left it so after a Cancel,
// until the caret next moved. Now it reads again when read-only ends,
// within its usual wait. The status bar, which hears of the same changes,
// shows the same place and counts after it as before. In the App on the
// model of the Rust commands (e2e/rust.ts).

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

test.use({ viewport: { width: 800, height: 600 } });

const PAGE = "/e2e/formatBarPage.ts";
type PageHelpers = typeof import("./formatBarPage.ts");

const held = (page: Page): Promise<Held> =>
  page.evaluate(async (url) => ((await import(url)) as PageHelpers).held(), PAGE);

const select = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    async ({ url, anchor, head }) => ((await import(url)) as PageHelpers).select(anchor, head),
    { url: PAGE, anchor, head },
  );

const bar = (page: Page) => page.getByRole("toolbar", { name: "Formatting" });

/** What the bar shows: the pressed and disabled buttons, and the level. */
interface Shows {
  heading: string;
  pressed: string[];
  disabled: string[];
}

/** What the bar shows now; `heading` is `disabled` if its button is. */
async function shows(page: Page): Promise<Shows> {
  const state = await bar(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((b) => ({
        name: b.getAttribute("aria-label") ?? "",
        pressed: b.getAttribute("aria-pressed") === "true",
        disabled: b.getAttribute("aria-disabled") === "true",
      })),
    );
  const heading = state.find((b) => b.name.startsWith("Heading: "))!;
  const others = state.filter((b) => b !== heading);
  return {
    heading: heading.disabled ? "disabled" : heading.name.replace(/^Heading: /, ""),
    pressed: others.filter((b) => b.pressed).map((b) => b.name),
    disabled: others.filter((b) => b.disabled).map((b) => b.name),
  };
}

/** The nine buttons after the Heading menu, by name. */
const NINE = [
  "Bold (Ctrl+B)",
  "Italic (Ctrl+I)",
  "Strikethrough (Ctrl+Shift+X)",
  "Code",
  "Link (Ctrl+K)",
  "Bullet list (Ctrl+Shift+8)",
  "Numbered list (Ctrl+Shift+7)",
  "Task list (Ctrl+Shift+9)",
  "Quote",
];

const EDITABLE: Shows = { heading: "Normal text", pressed: [], disabled: [] };
const HELD: Shows = { heading: "disabled", pressed: [], disabled: NINE };

/** The status bar's place and counts, as shown. */
const statusBar = (page: Page) =>
  page.evaluate(() => ({
    place: document.querySelector(".status-position")?.textContent ?? null,
    counts: document.querySelector(".status-counts")?.textContent ?? null,
  }));

/**
 * After the hold ends: the toolbar shows the tab as editable again within
 * its wait (WAIT_MS, 100 ms, after the frame), here allowed 3 s for a busy
 * machine; without the read, it stayed all disabled. The time it took is
 * recorded.
 */
async function backWithinWait(page: Page, label: string) {
  const start = Date.now();
  await expect.poll(() => shows(page), { timeout: 3_000 }).toEqual(EDITABLE);
  test.info().annotations.push({ type: "time", description: `${label}: ${Date.now() - start} ms` });
}

test("after Cancel on a close's question, the toolbar shows the tab as editable again, and the status bar is as it was", async ({
  page,
}) => {
  const file = "/fake/A.md";
  errors = await start(page, { files: { [file]: "a word\n" } });
  await openTab(page, file);
  await select(page, 4);
  await page.keyboard.type("y");
  await expect.poll(() => shows(page)).toEqual(EDITABLE);
  await page.waitForTimeout(400);
  // The question kept open.
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await page.keyboard.type("x");
  await page.keyboard.press("Control+w");
  await page.waitForFunction(() => window.rustModel.questions.length === 1);
  // The status bar's place and counts with the text as it is now.
  await expect.poll(async () => (await statusBar(page)).place).toBe("Ln 1, Col 7");
  await page.waitForTimeout(800);
  const before = await statusBar(page);
  expect(before.counts).toContain("characters");
  // Held: every action disabled.
  await expect.poll(() => shows(page)).toEqual(HELD);
  await page.waitForTimeout(500);
  expect(await shows(page)).toEqual(HELD);

  // Cancel.
  await page.evaluate(() => window.rustModel.release());
  await backWithinWait(page, "after Cancel on the close's question");
  expect(await held(page)).toEqual({ doc: "a woyx¦rd\n", undo: 1, focused: true });
  await page.waitForTimeout(800);
  expect(await statusBar(page)).toEqual(before);
  expect(await shows(page)).toEqual(EDITABLE);
  // And the toolbar acts.
  await bar(page).getByRole("button", { name: "Bold (Ctrl+B)" }).click();
  await expect.poll(async () => (await held(page)).doc).toBe("a **woyx¦rd**\n");
});

test("after Cancel on a reload's question, the toolbar shows the tab as editable again, and the text is as typed", async ({
  page,
}) => {
  errors = await start(page);
  await watching(page);
  await openTab(page, A);
  await typeAtEnd(page, "!");
  await expect.poll(() => shows(page)).toEqual(EDITABLE);
  await outside.change(page, A, "Changed outside\n");
  await check(page);
  await expect(notice(page)).toBeVisible();
  // Reload, with unsaved changes: the tab is held while it asks.
  await noticeButton(page, "Reload").click();
  await expect(prompt(page)).toContainText("Reload A.md from disk?");
  await expect.poll(() => shows(page)).toEqual(HELD);
  await page.waitForTimeout(500);
  expect(await shows(page)).toEqual(HELD);

  await answerPrompt(page, "Cancel");
  await expect(prompt(page)).toHaveCount(0);
  await backWithinWait(page, "after Cancel on the reload's question");
  expect((await held(page)).doc).toBe("Original A!¦\n");
});

// The orders around a close's hold: a press of the
// toolbar while the question is open, the question answered before the
// toolbar has read the hold, and the tab closed by the answer.

/** A open with `a word`, "y" typed at offset 4, and the toolbar read. */
async function typedA(page: Page, files: Record<string, string> = {}) {
  const file = "/fake/A.md";
  errors = await start(page, { files: { [file]: "a word\n", ...files } });
  for (const path of Object.keys(files)) await openTab(page, path);
  await openTab(page, file);
  await select(page, 4);
  await page.keyboard.type("y");
  await expect.poll(() => shows(page)).toEqual(EDITABLE);
}

test("a press of the toolbar while the close's question is open does nothing, and after Cancel the toolbar is right and the press acts", async ({
  page,
}) => {
  await typedA(page);
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await page.keyboard.press("Control+w");
  await page.waitForFunction(() => window.rustModel.questions.length === 1);
  // The model's question doesn't stop a press, as the app's dialog would.
  await bar(page).getByRole("button", { name: "Bold (Ctrl+B)" }).click();
  await expect.poll(() => shows(page)).toEqual(HELD);
  expect(await held(page)).toEqual({ doc: "a woy¦rd\n", undo: 1, focused: true });
  await page.evaluate(() => window.rustModel.release());
  await backWithinWait(page, "after Cancel, with a press in the hold");
  await bar(page).getByRole("button", { name: "Bold (Ctrl+B)" }).click();
  await expect.poll(async () => (await held(page)).doc).toBe("a **woy¦rd**\n");
});

test("the close's question answered Cancel before the toolbar has read the hold: the toolbar shows the tab as editable", async ({
  page,
}) => {
  await typedA(page);
  await page.evaluate(() => (window.rustModel.hold = "ask_to_save"));
  await page.keyboard.press("Control+w");
  await page.waitForFunction(() => window.rustModel.questions.length === 1);
  await page.evaluate(() => window.rustModel.release());
  await page.waitForTimeout(500);
  expect(await shows(page)).toEqual(EDITABLE);
  expect(await held(page)).toEqual({ doc: "a woy¦rd\n", undo: 1, focused: true });
});

test("the close's question answered Don't Save while the toolbar shows the hold: the tab closes, and the toolbar shows the tab shown next", async ({
  page,
}) => {
  await typedA(page, { "/fake/B.md": "# B\n" });
  await page.evaluate(() => {
    window.rustModel.answers = ["discard"];
    window.rustModel.hold = "ask_to_save";
  });
  await page.keyboard.press("Control+w");
  await page.waitForFunction(() => window.rustModel.questions.length === 1);
  await expect.poll(() => shows(page)).toEqual(HELD);
  await page.evaluate(() => window.rustModel.release());
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect.poll(() => shows(page)).toEqual({ heading: "Heading 1", pressed: [], disabled: [] });
});
