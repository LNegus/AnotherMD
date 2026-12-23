import { expect, type Page, test } from "@playwright/test";
import type { Settings } from "../src/settings.ts";
import { A, activeTab, label, openTab, restart, start } from "./appTabs.ts";
import type { Column, Row } from "./lineWidthPage.ts";
import { rust } from "./rust.ts";
import {
  chooseFrom,
  closeSettings,
  drawn,
  dropDownValue,
  frames,
  kept,
  openSettings,
  settings,
  showCategory,
  STORE,
  type Store,
  switchFor,
} from "./settingsScreen.ts";

// The readable line width: every tab's text in a centred column, Narrow,
// Medium or Wide, or Full width, as before (src/settings.ts, `lineWidth`;
// src/editor/codemirror.ts, "The line width"). Medium is the default. The
// widths were once about 60, 80 and 100 of the editor's characters; now they
// are 33, 44 and 55 em of its text, Medium the chosen look's column of
// 704 px at 16 px, whose text is 680 px wide: CodeMirror's content 4 px
// narrower, and its lines 10 px in from either side. In the App on the model
// of the Rust commands (e2e/rust.ts). The store's own rules, for this setting
// as for the others, are e2e/settingsStore.spec.ts's, and the screen's
// controls e2e/settingsScreen.spec.ts's, the two bars' checkboxes included.
//
// Not tested here, on any platform: a press on a scroll bar beside the
// column. Playwright's Chromium and WebKit draw the editor's scroll bar
// over the text, with no width of its own (`clientWidth` is the window's),
// so there is none to press; the WebView2 and WebKitGTK windows have one.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const PAGE = "/e2e/lineWidthPage.ts";
type Helpers = typeof import("./lineWidthPage.ts");

const column = (page: Page): Promise<Column> =>
  page.evaluate(async (url) => ((await import(url)) as Helpers).column(), PAGE);

const rows = (page: Page, n: number): Promise<Row[]> =>
  page.evaluate(async ({ url, n }) => ((await import(url)) as Helpers).rows(n), {
    url: PAGE,
    n,
  });

const backgroundAt = (page: Page, x: number, y: number): Promise<string> =>
  page.evaluate(
    async ({ url, x, y }) => ((await import(url)) as Helpers).backgroundAt(x, y),
    { url: PAGE, x, y },
  );

type Name = keyof Settings;

/** setSetting() in the page, as the screen and the shortcuts call it. */
function set(page: Page, name: Name, value: Settings[Name]) {
  return page.evaluate(
    async ({ url, name, value }) => {
      ((await import(url)) as Store).setSetting(name, value);
    },
    { url: STORE, name, value },
  );
}

type WidthName = "Narrow" | "Medium" | "Wide" | "Full width";
const EMS = { Narrow: 33, Medium: 44, Wide: 55 } as const;

/**
 * The content's width, in px, for width `name` at text size `size`: the
 * column less the 2 px on each side that the editor's padding gives.
 */
const contentWidth = (name: keyof typeof EMS, size = 16) => EMS[name] * size - 4;

/** The column is width `name`'s at text size `size`, to half a pixel. */
function expectWidth(at: Column, name: keyof typeof EMS, size = 16, when = "") {
  expect(Math.abs(at.right - at.left - contentWidth(name, size)), when).toBeLessThanOrEqual(0.5);
}

/** Choose a width as the user does: open the screen, choose, close it. */
async function chooseWidth(page: Page, name: WidthName) {
  await openSettings(page);
  await showCategory(page, "Editor");
  await chooseFrom(page, "Line width", name);
  await closeSettings(page);
  await frames(page);
}

/** The column is in the middle of what shows of the editor, to a pixel. */
function expectCentred(at: Column, when = "") {
  const leftSpace = at.left - at.hostLeft;
  const rightSpace = at.hostRight - at.right;
  expect(Math.abs(leftSpace - rightSpace), when).toBeLessThanOrEqual(1);
}

/** As wide as the editor: Full width, or a window too narrow for the column. */
function expectFull(at: Column, when = "") {
  expect(Math.abs(at.left - at.scrollerLeft), when).toBeLessThanOrEqual(0.5);
  expect(Math.abs(at.right - at.scrollerRight), when).toBeLessThanOrEqual(0.5);
  // The editor's own padding, 2 px on either side, which with a line's
  // 10 px keeps the text 12 px from the window's edges, as the chosen
  // look's column does (src/index.css, `.editor-host`).
  expect(Math.abs(at.scrollerLeft - at.hostLeft - 2), when).toBeLessThanOrEqual(0.5);
  expect(Math.abs(at.hostRight - at.scrollerRight - 2), when).toBeLessThanOrEqual(0.5);
}

const ZEROS = "0".repeat(300);
const WORDS =
  "A paragraph long enough to wrap over several rows of the column at any of its widths, " +
  "with plain words of different lengths in it, so that a narrower column wraps it at other words " +
  "than a wider one, and its rows end at different places each time.";

/** Line 1 a heading, 3 a long paragraph, 5 a run of zeros. */
const DOC = ["# A heading", "", WORDS, "", ZEROS, "", "The end."].join("\n");
const DOC_PATH = "/fake/doc.md";

/** A document long enough to scroll, of paragraphs that wrap. */
const LONG = Array.from({ length: 150 }, (_, i) => `Paragraph ${i + 1}. ${WORDS}\n`).join("\n");
const LONG_PATH = "/fake/long.md";

/** How many characters the first row of the zeros holds. */
async function zerosPerRow(page: Page) {
  const [first] = await rows(page, 5);
  return first.to - first.from;
}

// ------------------------------------------------------------ the default

test("Medium on a fresh store: the text in the chosen centred column, 704 px, its text 680 px, with nothing written until a width is chosen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  errors = await start(page, { files: { [DOC_PATH]: DOC } });
  expect((await settings(page)).lineWidth).toBe("medium");
  expect((await kept(page)).lineWidth).toBeNull();
  await openTab(page, DOC_PATH);
  await frames(page);
  const at = await column(page);
  expectCentred(at);
  expectWidth(at, "Medium");
  // The text 10 px in from either side of the content: 680 px wide.
  const inset = await page.evaluate(
    async (url) => ((await import(url)) as Helpers).textInset(5),
    PAGE,
  );
  expect(inset).toBeCloseTo(10, 1);
  expect(at.sideways).toBe(false);

  await openSettings(page);
  await showCategory(page, "Editor");
  await expect(dropDownValue(page, "Line width")).toHaveText("Medium");
  await closeSettings(page);
  expect((await kept(page)).lineWidth).toBeNull();
});

test("a stored width that no width writes is Medium, and is left as it is until a width is chosen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  errors = await start(page, { files: { [DOC_PATH]: DOC }, restarts: true });
  for (const stored of ["extra-wide", "Medium", "80", "full ", "", "null"]) {
    await page.evaluate((stored) => localStorage.setItem("anothermd.line-width", stored), stored);
    await restart(page);
    expect((await settings(page)).lineWidth, stored).toBe("medium");
    expect((await kept(page)).lineWidth, stored).toBe(stored);
    await openTab(page, DOC_PATH);
    await frames(page);
    expectWidth(await column(page), "Medium", 16, stored);
    expectCentred(await column(page), stored);
  }
  // Choosing one writes it.
  await chooseWidth(page, "Narrow");
  expect((await kept(page)).lineWidth).toBe("narrow");
  expectWidth(await column(page), "Narrow");
});

// -------------------------------------------------------------- the widths

test("each width is its number of em at two text sizes, centred, and Full width is the editor as it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  errors = await start(page, { files: { [DOC_PATH]: DOC } });
  await openTab(page, DOC_PATH);
  /** The title row's and the tab strip's boxes: never the column's. */
  const around = () =>
    page.evaluate(() =>
      [".title-row", ".tab-strip"].map((selector) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`no ${selector}`);
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { selector, left, right, top, bottom, size: getComputedStyle(element).fontSize };
      }),
    );
  const bars = await around();

  for (const name of ["Narrow", "Medium", "Wide"] as const) {
    await chooseWidth(page, name);
    expect((await settings(page)).lineWidth).toBe(name.toLowerCase());
    const widths: number[] = [];
    for (const size of [13, 20] as const) {
      await set(page, "textSize", size);
      await frames(page);
      const when = `${name} at ${size} px`;
      const at = await column(page);
      expect(at.fontSize, when).toBe(`${size}px`);
      expectWidth(at, name, size, when);
      expectCentred(at, when);
      expect(at.sideways, when).toBe(false);
      widths.push(at.right - at.left);
    }
    // The column grows with the text, in em of the editor's text.
    expect(widths[1] / widths[0]).toBeGreaterThan(1.4);
    expect(await around()).toEqual(bars);
  }

  await chooseWidth(page, "Full width");
  for (const size of [13, 20] as const) {
    await set(page, "textSize", size);
    await frames(page);
    const at = await column(page);
    expect(at.maxWidth).toBe("none");
    expectFull(at, `Full width at ${size} px`);
    expect(await zerosPerRow(page)).toBeGreaterThan(100);
  }
  expect(await around()).toEqual(bars);
  expect((await kept(page)).lineWidth).toBe("full");
});

test("in a window narrower than the column, the text fills it, as before", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  errors = await start(page, { files: { [DOC_PATH]: DOC } });
  await openTab(page, DOC_PATH);
  await frames(page);
  // Narrow and Medium fit in 800 px at the default size (16 px), as the
  // chosen look's column does.
  for (const name of ["Narrow", "Medium"] as const) {
    await chooseWidth(page, name);
    expectWidth(await column(page), name, 16, name);
    expectCentred(await column(page), name);
  }
  // Wide doesn't, nor Medium at 20 px: the editor's whole width.
  await chooseWidth(page, "Wide");
  expectFull(await column(page), "Wide");
  expect((await column(page)).right - (await column(page)).left).toBeLessThan(contentWidth("Wide"));
  await chooseWidth(page, "Medium");
  await set(page, "textSize", 20);
  await frames(page);
  expectFull(await column(page), "Medium at 20 px");
  expect((await column(page)).sideways).toBe(false);
});

// ------------------------------------------------- beside the column

test("a press beside a line puts the caret at the near end of the row there, a drag, Shift and a double or triple press select from it, and the wheel scrolls there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  errors = await start(page, { files: { [DOC_PATH]: DOC, [LONG_PATH]: LONG } });
  await openTab(page, DOC_PATH);
  await frames(page);
  const at = await column(page);
  // Room on both sides: the column's own, and the editor's padding.
  expect(at.left - at.scrollerLeft).toBeGreaterThan(100);
  const paragraph = await rows(page, 3);
  expect(paragraph.length).toBeGreaterThanOrEqual(3);
  const [heading] = await rows(page, 1);
  const middle = (row: Row) => (row.top + row.bottom) / 2;
  const left = at.scrollerLeft + 40;
  const right = at.scrollerRight - 40;

  // The focus is out of the editor, on the page: the press brings it back.
  await label(page).click();
  expect((await activeTab(page)).focused).toBe(false);
  await page.mouse.click(left, middle(paragraph[1]));
  expect(await activeTab(page)).toMatchObject({
    anchor: paragraph[1].from,
    head: paragraph[1].from,
    focused: true,
  });
  await page.mouse.click(right, middle(paragraph[1]));
  expect(await activeTab(page)).toMatchObject({
    anchor: paragraph[1].to,
    head: paragraph[1].to,
    focused: true,
  });
  // A short line's end, far from it.
  await page.mouse.click(right, middle(heading));
  expect(await activeTab(page)).toMatchObject({ head: heading.to, anchor: heading.to });
  // In the editor's own padding, outside CodeMirror: the same.
  await page.mouse.click(at.hostLeft + 1, middle(paragraph[2]));
  expect(await activeTab(page)).toMatchObject({ head: paragraph[2].from, anchor: paragraph[2].from });
  await page.mouse.click(at.hostRight - 1, middle(paragraph[0]));
  expect(await activeTab(page)).toMatchObject({ head: paragraph[0].to, anchor: paragraph[0].to });

  // Shift extends the selection from where it was.
  await page.keyboard.down("Shift");
  await page.mouse.click(right, middle(paragraph[2]));
  await page.keyboard.up("Shift");
  expect(await activeTab(page)).toMatchObject({ anchor: paragraph[0].to, head: paragraph[2].to });

  // A drag from beside one row to beside another, across the column.
  await page.mouse.move(left, middle(paragraph[0]));
  await page.mouse.down();
  await page.mouse.move(at.left + 30, middle(paragraph[1]), { steps: 4 });
  await page.mouse.move(right, middle(paragraph[2]), { steps: 4 });
  await page.mouse.up();
  expect(await activeTab(page)).toMatchObject({
    anchor: paragraph[0].from,
    head: paragraph[2].to,
    focused: true,
  });

  // A double press selects the word there, and a triple press the row,
  // as in the text: the heading's last word, and the heading with its
  // line break.
  await page.mouse.click(right, middle(heading), { clickCount: 2 });
  expect(await activeTab(page)).toMatchObject({
    anchor: DOC.indexOf("heading"),
    head: heading.to,
  });
  await page.mouse.click(left, middle(heading), { clickCount: 3 });
  expect(await activeTab(page)).toMatchObject({ anchor: 0, head: heading.to + 1 });

  // Nothing changed in the document, and nothing went into its history.
  expect(await activeTab(page)).toMatchObject({ doc: DOC });
  expect((await rust(page)).writes).toEqual([]);

  // The wheel, beside the column, scrolls the document.
  await openTab(page, LONG_PATH);
  await frames(page);
  const scrollTop = () =>
    page.locator(".editor-host:visible").evaluate((host) => host.scrollTop);
  expect(await scrollTop()).toBe(0);
  await page.mouse.move(left, 400);
  await page.mouse.wheel(0, 600);
  await expect.poll(scrollTop).toBeGreaterThan(300);
  await page.mouse.move(at.hostRight - 1, 400);
  await page.mouse.wheel(0, -600);
  await expect.poll(scrollTop).toBe(0);
});

test("at Full width, a press in the editor's padding beside a line puts the caret on it too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  errors = await start(page, { files: { [DOC_PATH]: DOC } });
  await chooseWidth(page, "Full width");
  await openTab(page, DOC_PATH);
  await frames(page);
  const at = await column(page);
  const paragraph = await rows(page, 3);
  const middle = (row: Row) => (row.top + row.bottom) / 2;
  await page.mouse.click(at.hostLeft + 1, middle(paragraph[1]));
  expect(await activeTab(page)).toMatchObject({ head: paragraph[1].from, focused: true });
  await page.mouse.click(at.hostRight - 1, middle(paragraph[0]));
  expect(await activeTab(page)).toMatchObject({ head: paragraph[0].to, focused: true });
});

// --------------------------------------------------------- wider content

test("a wide table scrolls sideways inside the column, a wide image is scaled down to it, and the editor never scrolls sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  // Wider than the window, at every width: a column of the table is at
  // least its padding wide.
  const columns = Array.from({ length: 80 }, (_, i) => `c${i + 1}`);
  const table = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "-").join(" | ")} |`,
    `| ${columns.map(() => "x").join(" | ")} |`,
  ].join("\n");
  const doc = `# Wide\n\n${table}\n\n![wide](wide.svg)\n\nThe end.\n`;
  // The model's asset URL, for the image the document has, is a 4000 px
  // wide picture.
  await page.route(
    (url) =>
      url.pathname === "/bench/assets/feature-image.png" &&
      url.searchParams.get("file") === "/fake/wide.svg",
    (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="200"><rect width="4000" height="200" fill="teal"/></svg>',
      }),
  );
  errors = await start(page, { files: { [DOC_PATH]: doc, "/fake/wide.svg": "<svg/>" } });
  await openTab(page, DOC_PATH);
  // The caret is on the first line, the heading, so neither the table nor
  // the image is being edited: both are drawn.
  const shown = page.locator(".editor-host:visible");
  await expect(shown.locator(".cm-lp-table table")).toBeVisible();
  await expect
    .poll(() =>
      shown.locator(".cm-lp-image img").evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(4000);
  await frames(page);

  /** The table's and the image's boxes, after scrolling the table 100 px. */
  const content = () =>
    page.evaluate(() => {
      const host = [...document.querySelectorAll<HTMLElement>(".editor-host")].find(
        (host) => host.style.display !== "none",
      );
      const root = host?.firstElementChild?.shadowRoot;
      const table = root?.querySelector<HTMLElement>(".cm-lp-table");
      const image = root?.querySelector<HTMLImageElement>(".cm-lp-image img");
      if (!table || !image) throw new Error("the table or the image isn't drawn");
      const box = (element: Element) => {
        const { left, right } = element.getBoundingClientRect();
        return { left, right };
      };
      table.scrollLeft = 100;
      return {
        table: box(table),
        tableScrolls: table.scrollWidth > table.clientWidth,
        tableScrolled: table.scrollLeft,
        image: box(image),
      };
    });

  for (const [name, windowWidth] of [
    ["Narrow", 1200],
    ["Medium", 1200],
    ["Wide", 1200],
    // A window narrower than the column, which fills it.
    ["Wide", 800],
  ] as const) {
    const when = `${name} in ${windowWidth} px`;
    await page.setViewportSize({ width: windowWidth, height: 800 });
    await chooseWidth(page, name);
    const at = await column(page);
    const drawn = await content();
    expect(drawn.table.left, when).toBeGreaterThanOrEqual(at.left - 0.5);
    expect(drawn.table.right, when).toBeLessThanOrEqual(at.right + 0.5);
    expect(drawn.tableScrolls, when).toBe(true);
    expect(drawn.tableScrolled, when).toBe(100);
    expect(drawn.image.left, when).toBeGreaterThanOrEqual(at.left - 0.5);
    expect(drawn.image.right, when).toBeLessThanOrEqual(at.right + 0.5);
    // Scaled to the line, not left at a small size.
    expect(drawn.image.right - drawn.image.left, when).toBeGreaterThan((at.right - at.left) * 0.9);
    expect(at.right, when).toBeLessThanOrEqual(at.scrollerRight + 0.5);
    expect(at.sideways, when).toBe(false);
  }
  expectFull(await column(page), "Wide in 800 px");
});

// ------------------------------------------------------------ every tab

/** The caret is in what shows of the editor. */
function expectCaretInView(at: Awaited<ReturnType<typeof drawn>>, when: string) {
  expect(at.caretTop, when).not.toBeNull();
  expect(at.caretTop ?? -1, when).toBeGreaterThanOrEqual(0);
  expect(at.caretBottom ?? Infinity, when).toBeLessThanOrEqual(at.height);
}

// A scroll position is a whole number of pixels, so a change can land a
// pixel or so off; a run of them no further, since each holds the place the
// first did (as for the text size, e2e/settingsEditor.spec.ts).
const STEP = 2;
const RUN = 3;

test("a hidden tab follows: shown again, it is in the new width, with its caret where it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  errors = await start(page, { files: { [A]: "Original A\n", [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  const host = page.locator(".editor-host:visible");
  await host.evaluate((el) => (el.scrollTop = 2500));
  await frames(page);
  const at = await column(page);
  const box = await host.boundingBox();
  if (!box) throw new Error("the editor isn't drawn");
  await page.mouse.click(at.left + 60, box.y + box.height * 0.3);
  await frames(page);
  const before = await drawn(page);
  const { head } = await activeTab(page);
  expectCaretInView(before, "before");
  expect(head).toBeGreaterThan(1000);

  // Another tab, where the width changes, and back.
  await openTab(page, A);
  await chooseWidth(page, "Narrow");
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  await frames(page);
  let now = await drawn(page);
  expectCaretInView(now, "shown, Narrow");
  expect(Math.abs((now.caretTop ?? 0) - (before.caretTop ?? 0))).toBeLessThanOrEqual(STEP);
  expect(await activeTab(page)).toMatchObject({ head, focused: true });
  const narrow = await column(page);
  expect(narrow.right - narrow.left).toBeLessThan(at.right - at.left);
  expectCentred(narrow);

  // Hidden and shown with no change between: exactly where it was.
  const scrolled = now.scrollTop;
  await page.keyboard.press("Control+Tab");
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  expect((await drawn(page)).scrollTop).toBe(scrolled);

  // Changed and changed back while hidden: shown as it was hidden.
  await page.keyboard.press("Control+Tab");
  await chooseWidth(page, "Full width");
  await chooseWidth(page, "Narrow");
  await page.keyboard.press("Control+Tab");
  await frames(page);
  expect((await drawn(page)).scrollTop).toBe(scrolled);

  // To Full width while hidden.
  await page.keyboard.press("Control+Tab");
  await chooseWidth(page, "Full width");
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  await frames(page);
  await frames(page);
  now = await drawn(page);
  expectCaretInView(now, "shown, Full width");
  expect(Math.abs((now.caretTop ?? 0) - (before.caretTop ?? 0))).toBeLessThanOrEqual(2 * STEP);
  expect((await activeTab(page)).head).toBe(head);
  expectFull(await column(page));
});

for (const [where, fraction] of [
  ["upper", 0.25],
  ["lower", 0.85],
] as const)
  test(`the caret's line stays where it was on the screen as the width changes: in the ${where} part of the window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 700 });
    errors = await start(page, { files: { [LONG_PATH]: LONG } });
    await openTab(page, LONG_PATH);
    const host = page.locator(".editor-host:visible");
    await host.evaluate((el) => (el.scrollTop = 3000));
    await frames(page);
    const at = await column(page);
    const box = await host.boundingBox();
    if (!box) throw new Error("the editor isn't drawn");
    await page.mouse.click(at.left + 60, box.y + box.height * fraction);
    await frames(page);
    const before = await drawn(page);
    const { head } = await activeTab(page);
    expectCaretInView(before, "before");
    expect(head).toBeGreaterThan(1000);

    let last = before;
    const check = async (when: string, step = STEP) => {
      await frames(page);
      const now = await drawn(page);
      expectCaretInView(now, when);
      const [was, is, first] =
        where === "upper"
          ? [last.caretTop, now.caretTop, before.caretTop]
          : [last.caretBottom, now.caretBottom, before.caretBottom];
      expect(Math.abs((is ?? 0) - (was ?? 0)), when).toBeLessThanOrEqual(step);
      expect(Math.abs((is ?? 0) - (first ?? 0)), when).toBeLessThanOrEqual(RUN);
      expect((await activeTab(page)).head, when).toBe(head);
      last = now;
    };
    // From the store, as the screen sets it, with the editor focused.
    for (const width of ["narrow", "wide", "full", "medium", "narrow", "medium"] as const) {
      await set(page, "lineWidth", width);
      await check(width);
    }
    // From the screen, with the editor not focused.
    await openSettings(page);
    await showCategory(page, "Editor");
    for (const name of ["Wide", "Narrow", "Full width", "Medium"] as const) {
      await chooseFrom(page, "Line width", name);
      await check(`${name}, on the screen`);
    }
    await closeSettings(page);
    expect((await activeTab(page)).head).toBe(head);
  });

test("with the caret out of view, the first line in view stays the first as the width changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  // The caret at the top, and the document scrolled far from it, to the
  // top of a paragraph: the first one drawn below the top there, since
  // which that is depends on the heights CodeMirror has measured by then,
  // once it has drawn the lines there. Not before the frames after the
  // tab shows: CodeMirror measures on a scroll only once its
  // IntersectionObserver has reported it in view, and misses one before.
  await frames(page);
  await page.locator(".editor-host:visible").evaluate((el) => (el.scrollTop = 4000));
  let n: string | null = null;
  await expect
    .poll(async () => {
      n = await page
        .locator(".editor-host:visible .cm-line", { hasText: /^Paragraph \d+\. / })
        .evaluateAll((lines) => {
          for (const line of lines) {
            // One CodeMirror has taken out since the locator found it.
            if (!line.isConnected) continue;
            const scroller = (line.getRootNode() as ShadowRoot).host.parentElement;
            const top = scroller?.getBoundingClientRect().top ?? Infinity;
            if (line.getBoundingClientRect().top >= top)
              return /^Paragraph (\d+)\. /.exec(line.textContent ?? "")?.[1] ?? null;
          }
          return null;
        });
      return n;
    })
    .not.toBeNull();
  const target = page.locator(".editor-host:visible .cm-line", {
    hasText: new RegExp(`^Paragraph ${n}\\. `),
  });
  // Rounded up, so the top cuts the line off by less than a pixel, as it
  // often does a line put at the top: that line still shows, and is the
  // first in view.
  await target.evaluate((line) => {
    const scroller = (line.getRootNode() as ShadowRoot).host.parentElement;
    if (scroller)
      scroller.scrollTop = Math.ceil(
        scroller.scrollTop +
          line.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top,
      );
  });
  await frames(page);
  const { head } = await activeTab(page);
  expect(head).toBe(0);
  const topOf = () =>
    target.evaluate((line) => {
      const scroller = (line.getRootNode() as ShadowRoot).host.parentElement;
      return scroller
        ? line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        : NaN;
    });
  let last = await topOf();
  expect(Math.abs(last)).toBeLessThanOrEqual(1);
  for (const width of ["narrow", "wide", "full", "medium"] as const) {
    await set(page, "lineWidth", width);
    await frames(page);
    const top = await topOf();
    expect(Math.abs(top - last), width).toBeLessThanOrEqual(STEP);
    expect(Math.abs(top), width).toBeLessThanOrEqual(RUN);
    last = top;
  }
  expect((await activeTab(page)).head).toBe(head);
  expect((await drawn(page)).scrollTop).toBeGreaterThan(3000);
});

// ------------------------------------------------- only how it looks

test("typing straight before and after a width change is all kept, in order, and undo never undoes the width", async ({
  page,
}) => {
  errors = await start(page);
  await openTab(page, A);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" one");
  // In one task: the key that types and the change, before the editor has
  // read the key.
  await page.evaluate(async (url) => {
    const store = (await import(url)) as Store;
    document.execCommand("insertText", false, " two");
    store.setSetting("lineWidth", "narrow");
    document.execCommand("insertText", false, " three");
  }, STORE);
  await page.keyboard.type(" four");
  await expect
    .poll(async () => (await activeTab(page)).doc)
    .toBe("Original A\n one two three four");
  expect((await settings(page)).lineWidth).toBe("narrow");
  const { undo } = await activeTab(page);
  for (let i = 0; i < undo; i += 1) await page.keyboard.press("Control+z");
  expect((await activeTab(page)).doc).toBe("Original A\n");
  expect((await settings(page)).lineWidth).toBe("narrow");
  expect((await column(page)).maxWidth).not.toBe("none");
});

test("a tab whose open is still on its way when the width changes is mounted in the new width, and so is one reopened", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  errors = await start(page, { files: { [A]: "Original A\n", [DOC_PATH]: DOC } });
  await openTab(page, A);
  // The document's open is held in Rust.
  await page.evaluate((path) => {
    window.rustModel.hold = "open_file";
    window.rustModel.openPicks.push(path);
  }, DOC_PATH);
  await page.keyboard.press("Control+o");
  await page.waitForFunction(() => window.rustModel.hold === null);
  await set(page, "lineWidth", "narrow");
  await page.evaluate(() => window.rustModel.release());
  await expect(label(page)).toHaveAttribute("title", DOC_PATH);
  await frames(page);
  expectWidth(await column(page), "Narrow");
  expectCentred(await column(page));
  // Closed, changed, and reopened.
  await page.keyboard.press("Control+w");
  await expect(label(page)).toHaveAttribute("title", A);
  await set(page, "lineWidth", "wide");
  await page.keyboard.press("Control+Shift+T");
  await expect(label(page)).toHaveAttribute("title", DOC_PATH);
  await frames(page);
  expectWidth(await column(page), "Wide");
});

test("changes in quick succession, each before the last has settled, hold the caret where it was before the first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  errors = await start(page, { files: { [A]: "Original A\n", [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  const host = page.locator(".editor-host:visible");
  await host.evaluate((el) => (el.scrollTop = 3000));
  await frames(page);
  const at = await column(page);
  const box = await host.boundingBox();
  if (!box) throw new Error("the editor isn't drawn");
  await page.mouse.click(at.left + 60, box.y + box.height * 0.85);
  await frames(page);
  const before = await drawn(page);
  const { head } = await activeTab(page);
  expectCaretInView(before, "before");

  /** Set each width in turn, a task apart or a frame apart, without waiting for the hold. */
  const run = (widths: string[], apart: "task" | "frame") =>
    page.evaluate(
      async ({ url, widths, apart }) => {
        const store = (await import(url)) as Store;
        for (const width of widths) {
          store.setSetting("lineWidth", width as Settings["lineWidth"]);
          await new Promise((resolve) =>
            apart === "task" ? setTimeout(resolve) : requestAnimationFrame(resolve),
          );
        }
      },
      { url: STORE, widths, apart },
    );
  for (const [widths, apart] of [
    [["narrow", "full", "medium"], "task"],
    [["full", "narrow", "wide", "medium"], "frame"],
    [["narrow", "full"], "frame"],
  ] as const) {
    const when = `${widths.join(", ")}, a ${apart} apart`;
    await run([...widths], apart);
    for (let i = 0; i < 4; i += 1) await frames(page);
    const now = await drawn(page);
    expectCaretInView(now, when);
    expect(Math.abs((now.caretBottom ?? 0) - (before.caretBottom ?? 0)), when).toBeLessThanOrEqual(RUN);
    expect((await activeTab(page)).head, when).toBe(head);
  }

  // A change, then straight away a switch to another tab, and back: the
  // hold stops while it is hidden, and nothing is lost.
  await set(page, "lineWidth", "medium");
  await frames(page);
  const settled = await drawn(page);
  await page.evaluate(async (url) => {
    ((await import(url)) as Store).setSetting("lineWidth", "narrow");
  }, STORE);
  await page.keyboard.press("Control+Tab");
  await openTab(page, A);
  await page.keyboard.press("Control+Tab");
  await expect(label(page)).toHaveAttribute("title", LONG_PATH);
  for (let i = 0; i < 4; i += 1) await frames(page);
  const shown = await drawn(page);
  expectCaretInView(shown, "after the switch");
  expect(Math.abs((shown.caretBottom ?? 0) - (settled.caretBottom ?? 0))).toBeLessThanOrEqual(2 * STEP);
  expect((await activeTab(page)).head).toBe(head);

  // A change, then straight away the tab closed: nothing is left running
  // on it, and the other tab is as it was.
  await page.evaluate(async (url) => {
    ((await import(url)) as Store).setSetting("lineWidth", "full");
  }, STORE);
  await page.keyboard.press("Control+w");
  await expect(label(page)).toHaveAttribute("title", A);
  for (let i = 0; i < 4; i += 1) await frames(page);
  expect(await activeTab(page)).toMatchObject({ doc: "Original A\n" });
});

test("a tab's exported HTML is the same at every width", async ({ page }) => {
  errors = await start(page, { files: { [LONG_PATH]: LONG } });
  await openTab(page, LONG_PATH);
  /** The exported page of the active tab's text, with the settings' page. */
  const exported = () =>
    page.evaluate(
      async ({ store, render, helpers }) => {
        const { exportPage, getSetting } = (await import(store)) as Store;
        const { renderExport } = (await import(
          render
        )) as typeof import("../src/export/render.ts");
        const { editors } = (await import(helpers)) as typeof import("./settingsPage.ts");
        const text = (await editors()).find((editor) => editor.shown)?.doc ?? "";
        const { chunks, images } = await renderExport(text, {
          title: "long",
          theme: "auto",
          page: exportPage(),
        });
        return { html: chunks.join("\u0000"), images, width: getSetting("lineWidth") };
      },
      { store: STORE, render: "/src/export/render.ts", helpers: "/e2e/settingsPage.ts" },
    );
  const atMedium = await exported();
  expect(atMedium.width).toBe("medium");
  expect(atMedium.html).toContain("Paragraph 150. ");
  for (const width of ["narrow", "wide", "full"] as const) {
    await set(page, "lineWidth", width);
    await frames(page);
    const now = await exported();
    expect(now.width).toBe(width);
    expect(now.html, width).toBe(atMedium.html);
    expect(now.images, width).toEqual(atMedium.images);
  }
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the space beside the column is the editor's background, as the column is`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1200, height: 700 });
    await page.emulateMedia({ colorScheme: theme });
    errors = await start(page, { files: { [DOC_PATH]: DOC } });
    await openTab(page, DOC_PATH);
    await frames(page);
    const at = await column(page);
    const [heading] = await rows(page, 1);
    const y = heading.bottom + 30;
    // The editor's own (`--anothermd-bg`, src/themes.css), which its
    // padding has too.
    const inColumn = await backgroundAt(page, at.right - 20, y);
    expect(inColumn).toBe(theme === "light" ? "rgb(255, 255, 255)" : "rgb(30, 30, 30)");
    for (const [where, x] of [
      ["the editor's padding, left", at.hostLeft + 8],
      ["beside the column, left", at.scrollerLeft + 40],
      ["beside the column, right", at.scrollerRight - 40],
      ["the editor's padding, right", at.hostRight - 8],
    ] as const)
      expect(await backgroundAt(page, x, y), where).toBe(inColumn);
  });

test("the two bars' switches keep their values, on by default, and change nothing in the editor", async ({
  page,
}) => {
  errors = await start(page, { files: { [DOC_PATH]: DOC }, restarts: true });
  await openTab(page, DOC_PATH);
  const before = await column(page);
  await openSettings(page);
  const formatBar = switchFor(page, "Formatting toolbar");
  const statusBar = switchFor(page, "Status bar");
  await expect(formatBar).toBeChecked();
  await expect(statusBar).toBeChecked();
  await formatBar.uncheck();
  expect(await settings(page)).toMatchObject({ formatBar: false, statusBar: true });
  expect(await kept(page)).toMatchObject({ formatBar: "false", statusBar: null });
  await statusBar.uncheck();
  expect(await kept(page)).toMatchObject({ formatBar: "false", statusBar: "false" });
  await closeSettings(page);
  expect(await column(page)).toEqual(before);

  await restart(page);
  expect(await settings(page)).toMatchObject({ formatBar: false, statusBar: false });
  await openSettings(page);
  await expect(formatBar).not.toBeChecked();
  await expect(statusBar).not.toBeChecked();
  await formatBar.check();
  await statusBar.check();
  await closeSettings(page);
  expect(await kept(page)).toMatchObject({ formatBar: "true", statusBar: "true" });
  await restart(page);
  expect(await settings(page)).toMatchObject({ formatBar: true, statusBar: true });
});
