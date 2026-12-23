import { expect, type Page, test } from "@playwright/test";
import type { TabState } from "../src/document.ts";
import type { FileNoticeState } from "../src/FileNotice.tsx";
import type * as NoticePage from "./fileNoticePage.tsx";

// The notice above the editor (src/FileNotice.tsx) and the tab marker
// (src/TabBar.tsx) that say a tab's file changed on disk or went, drawn
// from given states in the harness page with the app's styles
// (e2e/fileNoticePage.tsx). The App decides when each shows
// (e2e/outsideNotice.spec.ts).

const PAGE = "/e2e/fileNoticePage.tsx";

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Call `name` in the notice page with `arg`, in the page. */
function inPage<K extends keyof typeof NoticePage>(
  page: Page,
  name: K,
  arg?: Parameters<(typeof NoticePage)[K]>[0],
): Promise<Awaited<ReturnType<(typeof NoticePage)[K]>>> {
  return page.evaluate(
    async ({ url, name, arg }) => {
      const helpers = (await import(/* @vite-ignore */ url)) as Record<
        string,
        (arg: unknown) => unknown
      >;
      return helpers[name](arg);
    },
    { url: PAGE, name, arg },
  ) as Promise<Awaited<ReturnType<(typeof NoticePage)[K]>>>;
}

const draw = (page: Page, drawn: NoticePage.Drawn) => inPage(page, "draw", drawn);

const notice = (page: Page) => page.locator(".file-notice");
const buttons = (page: Page) => notice(page).getByRole("button");

const CHANGED_UNSAVED: FileNoticeState = {
  name: "notes.md",
  disk: "changed",
  modified: true,
  actions: ["reload", "keep"],
};
const CHANGED: FileNoticeState = {
  name: "notes.md",
  disk: "changed",
  modified: false,
  actions: ["reload", "keep"],
};
const GONE_UNSAVED: FileNoticeState = {
  name: "notes.md",
  disk: "gone",
  modified: true,
  actions: ["saveAs", "keep"],
};
const GONE: FileNoticeState = { ...GONE_UNSAVED, modified: false };

test("each kind of notice, with and without unsaved changes, says what happened and offers the actions given", async ({
  page,
}) => {
  await draw(page, { notice: null });
  await expect(notice(page)).toHaveCount(0);

  await draw(page, { notice: CHANGED_UNSAVED });
  await expect(page.getByRole("alert")).toHaveText(
    "notes.md has changed on disk, and this tab has unsaved changes.",
  );
  await expect(buttons(page)).toHaveText(["Reload", "Keep this text"]);
  await expect(notice(page)).toHaveAttribute("data-disk", "changed");

  // A reload by itself that failed: no unsaved changes.
  await draw(page, { notice: { ...CHANGED, actions: [] } });
  await expect(page.getByRole("alert")).toHaveText("notes.md has changed on disk.");
  await expect(buttons(page)).toHaveCount(0);
  await draw(page, { notice: CHANGED });
  await expect(page.getByRole("alert")).toHaveText("notes.md has changed on disk.");
  await expect(buttons(page)).toHaveText(["Reload", "Keep this text"]);

  for (const gone of [GONE_UNSAVED, GONE]) {
    await draw(page, { notice: gone });
    await expect(page.getByRole("alert")).toHaveText(
      "notes.md was moved or deleted. Its text is only in this tab now.",
    );
    await expect(buttons(page)).toHaveText(["Save As…", "Keep this text"]);
    await expect(notice(page)).toHaveAttribute("data-disk", "gone");
  }

  // Whatever actions the App gives, in its order.
  await draw(page, { notice: { ...GONE, actions: ["keep"] } });
  await expect(buttons(page)).toHaveText(["Keep this text"]);
  await draw(page, { notice: { ...CHANGED_UNSAVED, actions: ["keep", "reload"] } });
  await expect(buttons(page)).toHaveText(["Keep this text", "Reload"]);

  await draw(page, { notice: null });
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a new state changes the one bar in place, and never adds a second", async ({
  page,
}) => {
  await draw(page, { notice: CHANGED_UNSAVED });
  const bar = await notice(page).elementHandle();
  const message = await page.getByRole("alert").elementHandle();
  if (!bar || !message) throw new Error("no notice drawn");

  const states = [
    { ...CHANGED_UNSAVED, name: "other.md" },
    GONE_UNSAVED,
    CHANGED,
    { ...CHANGED, actions: [] },
    GONE,
    CHANGED_UNSAVED,
  ];
  for (const state of states) {
    await draw(page, { notice: state });
    await expect(notice(page)).toHaveCount(1);
    await expect(page.getByRole("alert")).toHaveCount(1);
    // The same elements, still in the page.
    expect(
      await page.evaluate(
        ([bar, message]) =>
          bar.isConnected &&
          message.isConnected &&
          document.querySelector(".file-notice") === bar &&
          bar.querySelector('[role="alert"]') === message,
        [bar, message] as const,
      ),
    ).toBe(true);
  }
  await expect(page.getByRole("alert")).toHaveText(
    "notes.md has changed on disk, and this tab has unsaved changes.",
  );
});

test("the buttons call back with their actions, and the notice takes no focus", async ({
  page,
}) => {
  await draw(page, { notice: null });
  await page.locator(".editor-host").focus();
  await draw(page, { notice: CHANGED_UNSAVED });
  // Typing goes on: the editor keeps the focus.
  await expect(page.locator(".editor-host")).toBeFocused();
  await notice(page).getByRole("button", { name: "Reload" }).click();
  await notice(page).getByRole("button", { name: "Keep this text" }).click();
  await draw(page, { notice: GONE_UNSAVED });
  await notice(page).getByRole("button", { name: "Save As…" }).click();
  await notice(page).getByRole("button", { name: "Keep this text" }).click();
  expect((await inPage(page, "calls")).actions).toEqual([
    "reload",
    "keep",
    "saveAs",
    "keep",
  ]);
});

test("the buttons are in the Tab order, and work with Enter and Space", async ({
  page,
}) => {
  await draw(page, { notice: CHANGED_UNSAVED });
  // From the tab strip's last button, the control before them.
  await page.locator(".tab-strip .settings-button").focus();
  // Tab and Shift+Tab reach the notice's buttons, from before and after
  // them.
  await page.keyboard.press("Tab");
  await expect(buttons(page).first()).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(buttons(page).last()).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(page.locator(".editor-host")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(buttons(page).last()).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(buttons(page).first()).toBeFocused();
  await page.keyboard.press("Space");
  expect((await inPage(page, "calls")).actions).toEqual(["reload", "keep", "reload"]);

  // A new state keeps the focus on the button it had, if it is still there.
  await draw(page, { notice: { ...CHANGED_UNSAVED, name: "other.md" } });
  await expect(buttons(page).first()).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await inPage(page, "calls")).actions).toEqual([
    "reload",
    "keep",
    "reload",
    "reload",
  ]);
});

test("a long name wraps, and the notice never pushes the editor off screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 400 });
  const name = `${"a-very-long-file-name-".repeat(12)}.md`;
  await draw(page, {
    tabs: [{ key: 1, name, path: `/fake/${name}`, modified: true, active: true, disk: "changed" }],
    notice: { ...CHANGED_UNSAVED, name },
  });
  const sizes = await page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`no ${selector}`);
      return element.getBoundingClientRect();
    };
    const bar = box(".file-notice");
    const editor = box(".editor-host");
    const message = box(".file-notice-message");
    return {
      pageWidth: document.documentElement.scrollWidth,
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
      barRight: bar.right,
      barHeight: bar.height,
      messageHeight: message.height,
      editorTop: editor.top,
      editorHeight: editor.height,
    };
  });
  // No sideways scrolling: the text wraps, across several lines.
  expect(sizes.pageWidth).toBe(sizes.windowWidth);
  expect(sizes.barRight).toBeLessThanOrEqual(sizes.windowWidth);
  expect(sizes.messageHeight).toBeGreaterThan(40);
  // At most 40% of the window, so the editor keeps the rest, in sight.
  expect(sizes.barHeight).toBeLessThanOrEqual(sizes.windowHeight * 0.4 + 1);
  expect(sizes.editorTop).toBeLessThan(sizes.windowHeight * 0.6);
  expect(sizes.editorHeight).toBeGreaterThan(sizes.windowHeight * 0.4);
  // The buttons are still reachable, scrolled into view as they take the
  // focus.
  await page.locator(".editor-host").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(buttons(page).last()).toBeFocused();
  await expect(buttons(page).last()).toBeInViewport();
});

/** Tabs to draw: two of one name, told apart by their folders. */
const TABS: TabState[] = [
  { key: 1, name: "A.md", path: "/fake/A.md", modified: false, active: false },
  { key: 2, name: "notes.md", path: "/me/work/notes.md", modified: true, active: true },
  { key: 3, name: "notes.md", path: "/me/personal/notes.md", modified: false, active: false },
  { key: 4, name: "Untitled", path: null, modified: true, active: false },
];

/**
 * A tab's close button's cross, Lucide's (src/icons.tsx), which took the
 * place of the `×` it had at first.
 */
const CROSS =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x icon" aria-hidden="true" focusable="false"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>';

/**
 * A tab's file icon, Lucide's file-text (src/icons.tsx), in the marker's
 * place when a tab has none.
 */
const FILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-text icon" aria-hidden="true" focusable="false"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="M10 9H8"></path><path d="M16 13H8"></path><path d="M16 17H8"></path></svg>';

/**
 * The tab bar for `TABS` with no markers: the HTML src/TabBar.tsx (91ed9d2)
 * rendered for them, before tabs had markers, with the later cross in each
 * close button and each tab's file icon after its name (drawn before it,
 * src/index.css).
 */
const BEFORE = [
  '<div class="tab-bar" role="tablist" aria-label="Open files" data-dragging="false">',
  '<div class="tab" role="presentation" data-active="false" data-modified="false" data-dragged="false">',
  '<button type="button" role="tab" aria-selected="false" tabindex="-1" title="/fake/A.md">',
  `<span class="tab-name">A.md</span><span class="tab-icon">${FILE}</span>`,
  "</button>",
  `<button type="button" class="tab-close" tabindex="-1" aria-label="Close A.md" title="Close">${CROSS}</button>`,
  "</div>",
  '<div class="tab" role="presentation" data-active="true" data-modified="true" data-dragged="false">',
  '<button type="button" role="tab" aria-selected="true" tabindex="0" title="/me/work/notes.md">',
  `<span class="tab-name">notes.md</span><span class="tab-folder">work</span><span class="tab-icon">${FILE}</span>`,
  '<span class="tab-modified" role="img" aria-label="unsaved"></span>',
  "</button>",
  `<button type="button" class="tab-close" tabindex="-1" aria-label="Close notes.md in work" title="Close">${CROSS}</button>`,
  "</div>",
  '<div class="tab" role="presentation" data-active="false" data-modified="false" data-dragged="false">',
  '<button type="button" role="tab" aria-selected="false" tabindex="-1" title="/me/personal/notes.md">',
  `<span class="tab-name">notes.md</span><span class="tab-folder">personal</span><span class="tab-icon">${FILE}</span>`,
  "</button>",
  `<button type="button" class="tab-close" tabindex="-1" aria-label="Close notes.md in personal" title="Close">${CROSS}</button>`,
  "</div>",
  '<div class="tab" role="presentation" data-active="false" data-modified="true" data-dragged="false">',
  '<button type="button" role="tab" aria-selected="false" tabindex="-1" title="Untitled">',
  `<span class="tab-name">Untitled</span><span class="tab-icon">${FILE}</span>`,
  '<span class="tab-modified" role="img" aria-label="unsaved"></span>',
  "</button>",
  `<button type="button" class="tab-close" tabindex="-1" aria-label="Close Untitled" title="Close">${CROSS}</button>`,
  "</div>",
  "</div>",
].join("");

const barHTML = (page: Page) =>
  page.locator(".tab-bar").evaluate((bar) => bar.outerHTML);

/** Each tab's box: where it is, and how big. */
const tabBoxes = (page: Page) =>
  page.locator(".tab").evaluateAll((tabs) =>
    tabs.map((tab) => {
      const { x, width, height } = tab.getBoundingClientRect();
      return { x, width, height };
    }),
  );

/**
 * Where everything in each tab is, but the marker: the tab's button, which
 * shows it, the box its file icon or its marker is in, its close button, its
 * name, and its folder and unsaved dot if it has them.
 */
const partBoxes = (page: Page) =>
  page.locator(".tab").evaluateAll((tabs) =>
    tabs.map((tab) =>
      ['[role="tab"]', ".tab-icon", ".tab-close", ".tab-name", ".tab-folder", ".tab-modified"].map(
        (selector) => {
          const part = tab.querySelector(selector);
          if (!part) return null;
          const { x, y, width, height } = part.getBoundingClientRect();
          return { selector, x, y, width, height };
        },
      ),
    ),
  );

test("a tab state without disk draws the tab bar exactly as before", async ({
  page,
}) => {
  await draw(page, { tabs: TABS });
  expect(await barHTML(page)).toBe(BEFORE);
  await expect(page.locator(".tab-disk")).toHaveCount(0);
  const boxes = await tabBoxes(page);

  // `disk: undefined` is no disk too.
  await draw(page, { tabs: TABS.map((tab) => ({ ...tab, disk: undefined })) });
  expect(await barHTML(page)).toBe(BEFORE);
  expect(await tabBoxes(page)).toEqual(boxes);
});

test("a tab whose file changed or went has a marker in its file icon's place, before its name, with a tooltip and an accessible name, unlike the unsaved dot, and no tab moves", async ({
  page,
}) => {
  await draw(page, { tabs: TABS });
  const before = await tabBoxes(page);
  const partsBefore = await partBoxes(page);
  await draw(page, {
    tabs: TABS.map((tab) =>
      tab.key === 2
        ? { ...tab, disk: "changed" }
        : tab.key === 4
          ? { ...tab, disk: "gone" }
          : tab,
    ),
  });

  const changed = page.locator(".tab").nth(1).locator(".tab-disk");
  const gone = page.locator(".tab").nth(3).locator(".tab-disk");
  await expect(page.locator(".tab-disk")).toHaveCount(2);
  await expect(changed).toHaveAttribute("title", "Changed on disk");
  await expect(gone).toHaveAttribute("title", "Moved or deleted");
  // Read with the tab: its name, its folder, the marker, the unsaved dot.
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(
    "notes.md work changed on disk unsaved",
  );
  await expect(page.getByRole("tab").nth(3)).toHaveAccessibleName(
    "Untitled moved or deleted unsaved",
  );
  await expect(page.getByRole("img", { name: "changed on disk" })).toHaveCount(1);
  await expect(page.getByRole("img", { name: "moved or deleted" })).toHaveCount(1);
  // The tab without a marker, and one whose file went, read as before but
  // for the marker.
  await expect(page.getByRole("tab").nth(0)).toHaveAccessibleName("A.md");

  // Before the name, in the tab; not where the dot is, nor its shape or
  // colour.
  const look = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll(".tab")];
    const box = (el: Element | null | undefined) => {
      if (!el) throw new Error("not drawn");
      const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    return [1, 3].map((at) => {
      const tab = tabs[at];
      const marker = tab.querySelector(".tab-disk");
      const dot = tab.querySelector(".tab-modified");
      return {
        tab: box(tab),
        name: box(tab.querySelector(".tab-name")),
        folder: tab.querySelector(".tab-folder") && box(tab.querySelector(".tab-folder")),
        marker: box(marker),
        dot: box(dot),
        markerColour: marker && getComputedStyle(marker).color,
        dotColour: dot && getComputedStyle(dot).backgroundColor,
        dotRadius: dot && getComputedStyle(dot).borderTopLeftRadius,
        shape: marker?.querySelector("svg")?.innerHTML,
        nameLine: getComputedStyle(tab.querySelector(".tab-name")!).textDecorationLine,
      };
    });
  });
  for (const tab of look) {
    // In the padding before the name: clear of the focus outline, 2 pixels
    // wide at the tab's edge, and as clear of the name.
    expect(tab.marker.left).toBeGreaterThanOrEqual(tab.tab.left + 2);
    expect(tab.marker.right).toBeLessThanOrEqual(tab.name.left - 2);
    expect(tab.marker.right).toBeLessThanOrEqual(tab.dot.left);
    expect(tab.marker.width).toBeGreaterThanOrEqual(8);
    expect(tab.markerColour).not.toBe(tab.dotColour);
    expect(tab.dotRadius).toBe("50%");
    // Middle to middle, within a pixel or two: on the name's line.
    expect(
      Math.abs((tab.marker.top + tab.marker.bottom) / 2 - (tab.tab.top + tab.tab.bottom) / 2),
    ).toBeLessThan(3);
  }
  // A filled diamond for changed; a ring struck through for gone, whose
  // name is struck through too.
  expect(look[0].shape).toContain("<path");
  expect(look[0].shape).not.toContain("<circle");
  expect(look[1].shape).toContain("<circle");
  expect(look[0].nameLine).toBe("none");
  expect(look[1].nameLine).toBe("line-through");

  // Every tab keeps its place and size, a marked one too: the marker takes
  // no width, so it moves no tab. Nor anything in its own tab: the name,
  // the folder, the dot and both buttons are where they were.
  expect(await tabBoxes(page)).toEqual(before);
  expect(await partBoxes(page)).toEqual(partsBefore);

  // Taken away again, the bar is as it was.
  await draw(page, { tabs: TABS });
  expect(await barHTML(page)).toBe(BEFORE);
});

test("a marked tab with a long name is as wide as it was, the marker in its icon's place, and the name cut as before", async ({
  page,
}) => {
  const name = `${"long-name-".repeat(10)}.md`;
  const tabs: TabState[] = [
    { key: 1, name, path: `/fake/${name}`, modified: false, active: true },
  ];
  await draw(page, { tabs });
  const plain = (await tabBoxes(page))[0];
  const plainParts = await partBoxes(page);
  await draw(page, { tabs: [{ ...tabs[0], disk: "gone" }] });
  const marked = (await tabBoxes(page))[0];
  expect(marked.width).toBe(plain.width);
  // The name is cut where it was, and the close button is where it was.
  expect(await partBoxes(page)).toEqual(plainParts);
  const parts = await page.locator(".tab").evaluate((tab) => {
    const box = (selector: string) => tab.querySelector(selector)!.getBoundingClientRect();
    const name = tab.querySelector(".tab-name")!;
    return {
      tabLeft: tab.getBoundingClientRect().left,
      nameLeft: box(".tab-name").left,
      nameRight: box(".tab-name").right,
      closeLeft: box(".tab-close").left,
      markerLeft: box(".tab-disk").left,
      markerRight: box(".tab-disk").right,
      markerWidth: box(".tab-disk").width,
      nameCut: name.scrollWidth > name.clientWidth,
    };
  });
  expect(parts.markerWidth).toBeGreaterThanOrEqual(8);
  expect(parts.markerLeft).toBeGreaterThan(parts.tabLeft);
  expect(parts.markerRight).toBeLessThan(parts.nameLeft);
  expect(parts.nameRight).toBeLessThanOrEqual(parts.closeLeft);
  expect(parts.nameCut).toBe(true);
});

test("the tab bar still works with markers: clicks, keys, middle-click and dragging", async ({
  page,
}) => {
  const tabs = TABS.map((tab) => ({ ...tab, disk: "changed" as const }));
  await draw(page, { tabs });
  await page.getByRole("tab").nth(0).click();
  // A click on the marker is a click on its tab.
  await page.locator(".tab").nth(2).locator(".tab-disk").click();
  await page.getByRole("tab", { selected: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab").nth(2)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.locator(".tab").nth(3).click({ button: "middle" });
  // Drag the first tab past the second.
  const first = await page.locator(".tab").nth(0).boundingBox();
  const second = await page.locator(".tab").nth(1).boundingBox();
  if (!first || !second) throw new Error("tabs not drawn");
  const y = first.y + first.height / 2;
  await page.mouse.move(first.x + 12, y);
  await page.mouse.down();
  await page.mouse.move(first.x + 20, y);
  await page.mouse.move(second.x + second.width - 2 - first.width + 12, y, { steps: 6 });
  await page.mouse.up();
  expect((await inPage(page, "calls")).asked).toEqual([
    "activate 1",
    "activate 3",
    "show 3",
    "close 4",
    "move 1 to 1",
    "focus editor",
  ]);
});

/** `count` saved tabs, file-1.md onwards, with the one keyed `active` active. */
const many = (count: number, active: number): TabState[] =>
  Array.from({ length: count }, (_, i) => ({
    key: i + 1,
    name: `file-${i + 1}.md`,
    path: `/fake/file-${i + 1}.md`,
    modified: false,
    active: i + 1 === active,
  }));

/** `tabs`, with `change` made to the tab keyed `key`. */
const changing = (
  tabs: TabState[],
  key: number,
  change: Partial<TabState>,
): TabState[] => tabs.map((tab) => (tab.key === key ? { ...tab, ...change } : tab));

const bar = (page: Page) => page.locator(".tab-bar");
const scrolled = (page: Page) => bar(page).evaluate((bar) => bar.scrollLeft);

/**
 * How much of the active tab the bar shows, and hides, in pixels along the
 * row: its box within the bar's, by the browser's own measure. Whole in
 * sight is less than a pixel hidden: the browser scrolls by whole pixels,
 * and a tab can be a fraction of one wider.
 */
const sight = (page: Page) =>
  bar(page).evaluate((bar) => {
    const tab = bar.querySelector('.tab[data-active="true"]');
    if (!tab) throw new Error("no active tab");
    const row = bar.getBoundingClientRect();
    const left = row.left + bar.clientLeft;
    const right = left + bar.clientWidth;
    const { left: start, right: end, width } = tab.getBoundingClientRect();
    const shown = Math.max(0, Math.min(end, right) - Math.max(start, left));
    return { shown, hidden: width - shown };
  });

/**
 * Wait until the tab bar's ResizeObserver has made its first report
 * (src/TabBar.tsx), which brings the active tab into view, as a resized
 * window does. That report comes with the first frame after the bar is
 * drawn, and on a busy machine the test's next step can come first: a bar
 * scrolled by hand before the report is scrolled back by it. A browser's
 * observers report in the order they were made, so one made now, of the
 * same bar, reports after the bar's own has.
 */
const barReported = (page: Page) =>
  bar(page).evaluate(
    (bar) =>
      new Promise<void>((done) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          done();
        });
        observer.observe(bar);
      }),
  );

/** The active tab is wholly in sight in the bar. */
async function expectWhole(page: Page, what?: string) {
  expect((await sight(page)).hidden, what).toBeLessThan(1);
}

test("a marker coming or going leaves a bar scrolled by hand where it is, with the active tab out of sight", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const tabs = many(30, 1);
  await draw(page, { tabs });
  await barReported(page);
  await bar(page).evaluate((bar) => (bar.scrollLeft = bar.scrollWidth));
  const end = await scrolled(page);
  expect(end).toBeGreaterThan(1000);
  expect((await sight(page)).shown).toBe(0);

  // A marker on a tab in sight, and on one out of sight before it; then a
  // marker of the other kind; then both gone. Each is drawn, and the bar
  // stays put. (So does an unsaved dot, as before markers.)
  for (const drawn of [
    changing(tabs, 30, { modified: true, disk: "changed" }),
    changing(changing(tabs, 30, { modified: true, disk: "changed" }), 2, {
      disk: "changed",
    }),
    changing(changing(tabs, 30, { modified: true, disk: "gone" }), 2, {
      disk: "gone",
    }),
    changing(tabs, 30, { modified: true }),
    tabs,
  ]) {
    await draw(page, { tabs: drawn });
    await expect(page.locator(".tab-disk")).toHaveCount(
      drawn.filter((tab) => tab.disk).length,
    );
    // Past a frame, and a scroll event if one was coming.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))),
    );
    expect(await scrolled(page)).toBe(end);
    expect((await sight(page)).shown).toBe(0);
  }
});

test("a marker coming, changing or going just before a click, or during it, moves no tab, so the click lands on the tab aimed at", async ({
  page,
}) => {
  const tabs = many(8, 1);
  await draw(page, { tabs });
  const before = await tabBoxes(page);
  const aimed = (await page.locator(".tab").nth(4).boundingBox())!;
  const y = aimed.y + aimed.height / 2;
  // file-2, with unsaved changes, with each kind of marker and with none;
  // and every tab up to file-5, the one aimed at, with one, file-5's own
  // under the pointer, and the press on it. Its marker going under a press
  // once took the press's click with it; the next test has each of the
  // reported cases.
  const unmarked = changing(tabs, 2, { modified: true });
  const changed = changing(tabs, 2, { modified: true, disk: "changed" });
  const gone = changing(tabs, 2, { modified: true, disk: "gone" });
  const upToFile5 = tabs.map((tab): TabState =>
    tab.key <= 5 ? { ...tab, disk: tab.key % 2 ? "changed" : "gone" } : tab,
  );
  // What is drawn first, and what is drawn in its place.
  const changes: [string, TabState[], TabState[]][] = [
    ["a marker comes", unmarked, changed],
    ["it changes", changed, gone],
    ["it goes", gone, unmarked],
    ["the other marker comes", unmarked, gone],
    ["it changes back", gone, changed],
    ["the first marker goes", changed, unmarked],
    ["markers come on every tab up to file-5, its own too", tabs, upToFile5],
    ["they all go", upToFile5, tabs],
  ];
  /** The marker each of `tabs` has, or null. */
  const markers = (tabs: TabState[]) => tabs.map((tab) => tab.disk ?? null);
  /** The marker each tab is drawn with, or null. */
  const drawn = () =>
    page
      .locator(".tab")
      .evaluateAll((tabs) =>
        tabs.map(
          (tab) => tab.querySelector(".tab-disk")?.getAttribute("data-disk") ?? null,
        ),
      );
  const asked: string[] = [];
  // Just inside file-5's start, where the close button of the tab before
  // it was, before this, once a marker had come. Each time the first state
  // is drawn again, with the pointer there, and then the other one: before
  // a click; or between pressing the main button, or the middle one, which
  // closes the tab, and letting it go.
  for (const x of [aimed.x + 3, aimed.x + 8])
    for (const [what, from, to] of changes)
      for (const [press, button, wanted] of [
        ["click", "left", "activate 5"],
        ["press", "left", "activate 5"],
        ["press", "middle", "close 5"],
      ] as const) {
        const said = `${what}, ${press} ${button}, ${x - aimed.x} px in`;
        await draw(page, { tabs: from });
        const first = await drawn();
        expect(first, said).toEqual(markers(from));
        await page.mouse.move(x, y);
        if (press === "press") await page.mouse.down({ button });
        await draw(page, { tabs: to });
        // Other markers than a moment ago: the change is made here.
        const then = await drawn();
        expect(then, said).toEqual(markers(to));
        expect(then, said).not.toEqual(first);
        expect(await tabBoxes(page), said).toEqual(before);
        if (press === "press") await page.mouse.up({ button });
        else await page.mouse.click(x, y, { button });
        asked.push(wanted);
        expect((await inPage(page, "calls")).asked, said).toEqual(asked);
      }
});

test("a press on a tab's own marker shows the tab when let go on it, whatever the marker does in between, and the middle button still closes it", async ({
  page,
}) => {
  // The reported cases: file-5 of eight tabs, pressed 16 and 22 pixels into
  // it, on its marker, in its file icon's place, and 6, on its button's
  // padding before the marker; its marker drawn, then another in its place,
  // or none, then the button let go. A browser sends no click when the
  // element pressed has left the page by the release, so the press showed
  // nothing in most of these. A marker coming under the press, which always
  // worked, is here too.
  const tabs = many(8, 1);
  await draw(page, { tabs });
  const aimed = (await page.locator(".tab").nth(4).boundingBox())!;
  const y = aimed.y + aimed.height / 2;
  const marked = (disk?: TabState["disk"]) => changing(tabs, 5, { disk });
  const rows: [TabState["disk"], TabState["disk"]][] = [
    ["changed", undefined],
    ["gone", undefined],
    ["changed", "gone"],
    ["gone", "changed"],
    [undefined, "changed"],
    [undefined, "gone"],
  ];
  /** What is under the pointer at `x`: file-5's marker, its button, or neither. */
  const under = (x: number) =>
    page.evaluate(
      ({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        if (hit?.closest(".tab-disk")) return "marker";
        if (hit?.closest('[role="tab"]')) return "button";
        return String(hit?.className);
      },
      { x, y },
    );
  const asked: string[] = [];
  for (const offset of [6, 16, 22])
    for (const [from, to] of rows)
      for (const [button, wanted] of [
        ["left", "activate 5"],
        ["middle", "close 5"],
      ] as const) {
        const x = aimed.x + offset;
        const said = `${from ?? "none"} to ${to ?? "none"}, ${button}, ${offset} px in`;
        await draw(page, { tabs: marked(from) });
        await page.mouse.move(x, y);
        // What the press lands on: the marker, where there is one, 16 and
        // 22 pixels in, and the tab's button before it.
        expect(await under(x), said).toBe(from && offset > 12 ? "marker" : "button");
        await page.mouse.down({ button });
        await draw(page, { tabs: marked(to) });
        await page.mouse.up({ button });
        asked.push(wanted);
        expect((await inPage(page, "calls")).asked, said).toEqual(asked);
      }
});

/**
 * What a pointer is over along the tab at `nth`, at the height `y` of the
 * middle of its close button, every quarter of a pixel from `from`, the
 * first whole pixel in the tab: `t` for the tab's button (its marker is
 * part of it), `c` for the close button, `-` for neither, the tab around
 * them, and `?` for something else.
 */
const targets = (page: Page, nth: number) =>
  page
    .locator(".tab")
    .nth(nth)
    .evaluate((tab) => {
      const { left, right } = tab.getBoundingClientRect();
      const close = tab.querySelector(".tab-close")!.getBoundingClientRect();
      const from = Math.ceil(left);
      const y = (close.top + close.bottom) / 2;
      let over = "";
      for (let x = from; x < right; x += 0.25) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest(".tab") !== tab) over += "?";
        else if (hit.closest(".tab-close")) over += "c";
        else if (hit.closest('[role="tab"]')) over += "t";
        else over += "-";
      }
      return { from, y, over };
    });

test("a marker coming, changing or going moves neither a tab's button nor its close button, so a click at the edge of either does what it would have", async ({
  page,
}) => {
  // Wide enough for all nine tabs, each at least 164 pixels.
  await page.setViewportSize({ width: 1800, height: 720 });
  // The tabs: one with nothing, one with unsaved changes, the active one,
  // and one with a folder after its name. file-5 is the one clicked.
  const tabs: TabState[] = [
    ...changing(many(8, 1), 3, { modified: true }),
    { key: 9, name: "file-8.md", path: "/else/file-8.md", modified: true, active: false },
  ];
  const marked = (disk: TabState["disk"], modified = false) =>
    tabs.map((tab) => ({ ...tab, disk, modified: tab.modified || modified }));
  await draw(page, { tabs });
  const boxes = await tabBoxes(page);
  const parts = await partBoxes(page);
  const over = await Promise.all(tabs.map((_, at) => targets(page, at)));
  // Each tab has all three under the pointer somewhere along it. (A tab
  // ends part of the way through a pixel, which the browser may give to
  // what comes after it.)
  for (const along of over) expect(along.over).toMatch(/^t+-*c+-+\?*$/);

  // Nothing moves, whichever marker every tab gets, and whatever is under
  // the pointer anywhere along a tab is what was. (The unsaved dot comes
  // in the close button's place, and moves nothing either.)
  for (const disk of ["changed", "gone", undefined] as const) {
    await draw(page, { tabs: marked(disk) });
    const said = disk ?? "no marker";
    await expect(page.locator(".tab-disk"), said).toHaveCount(disk ? tabs.length : 0);
    expect(await tabBoxes(page), said).toEqual(boxes);
    expect(await partBoxes(page), said).toEqual(parts);
    for (const [at, along] of over.entries())
      expect(await targets(page, at), `${said}, tab ${at + 1}`).toEqual(along);
  }
  await draw(page, { tabs: marked("changed", true) });
  for (const [at, along] of over.entries())
    expect(await targets(page, at), `changed and unsaved, tab ${at + 1}`).toEqual(along);

  // Clicks at the edges in file-5: the last pixel of the tab's button, the
  // first and the last of the close button, and the tab around them, after
  // the close button and, where a whole pixel is, between the two. At
  // whole pixels, which is where WebKit puts the pointer; the browsers
  // give a pixel to a button that covers only part of it, so the edges are
  // found by asking, not from the buttons' boxes. The marker comes,
  // changes or goes with the pointer there already: before the click, or
  // between pressing the button and letting it go.
  const { from, y } = over[4];
  const whole = [...over[4].over].filter((_, i) => i % 4 === 0);
  const [endOfTab, startOfClose, endOfClose] = [
    whole.lastIndexOf("t"),
    whole.indexOf("c"),
    whole.lastIndexOf("c"),
  ];
  expect(whole[endOfClose + 1]).toBe("-");
  const points: [string, number, string | null][] = [
    ["the end of the tab's button", from + endOfTab, "activate 5"],
    ["the start of the close button", from + startOfClose, "close 5"],
    ["the end of the close button", from + endOfClose, "close 5"],
    ["after the close button", from + endOfClose + 1, null],
  ];
  if (startOfClose - endOfTab > 1)
    points.push(["between the buttons", from + endOfTab + 1, null]);
  const changes: [TabState["disk"], TabState["disk"]][] = [
    [undefined, "changed"],
    ["changed", undefined],
    [undefined, "gone"],
    ["gone", undefined],
    ["changed", "gone"],
    ["gone", "changed"],
  ];
  const asked: string[] = [];
  for (const [where, x, wanted] of points)
    for (const [first, then] of changes)
      for (const press of [false, true]) {
        const said = `${where}: ${first ?? "no marker"}, then ${then ?? "no marker"}${press ? ", while pressed" : ""}`;
        await draw(page, { tabs: changing(tabs, 5, { disk: first }) });
        await page.mouse.move(x, y);
        if (press) await page.mouse.down();
        await draw(page, { tabs: changing(tabs, 5, { disk: then }) });
        await expect(page.locator(".tab-disk"), said).toHaveCount(then ? 1 : 0);
        if (!press) await page.mouse.down();
        await page.mouse.up();
        if (wanted !== null) asked.push(wanted);
        expect((await inPage(page, "calls")).asked, said).toEqual(asked);
      }
});

test("a marker coming or going moves no tab, so the active tab is as much in sight as it was, and the bar stays where it is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  // The last tab active: the bar shows it, whole, at its far end.
  const tabs = many(30, 30);
  const markers = [
    changing(tabs, 29, { disk: "changed" }),
    changing(changing(tabs, 29, { disk: "changed" }), 30, {
      modified: true,
      disk: "gone",
    }),
    tabs.map((tab) => ({ ...tab, disk: "changed" as const })),
    tabs,
  ];
  /** Scroll the bar by hand until the active tab is half in sight. */
  const toHalf = () =>
    bar(page).evaluate((bar) => {
      const tab = bar.querySelector('.tab[data-active="true"]');
      if (!tab) throw new Error("no active tab");
      const right = bar.getBoundingClientRect().left + bar.clientLeft + bar.clientWidth;
      const { left, width } = tab.getBoundingClientRect();
      bar.scrollLeft -= right - left - width / 2;
    });
  for (const [what, scroll] of [
    ["whole", async () => {}],
    ["half in sight", toHalf],
  ] as const) {
    await draw(page, { tabs });
    await barReported(page);
    await scroll();
    const at = await scrolled(page);
    expect(at, what).toBeGreaterThan(1000);
    const boxes = await tabBoxes(page);
    const seen = await sight(page);
    if (what === "whole") await expectWhole(page, what);
    else expect(seen.hidden, what).toBeGreaterThan(20);
    for (const drawn of markers) {
      await draw(page, { tabs: drawn });
      expect(await tabBoxes(page), what).toEqual(boxes);
      expect(await scrolled(page), what).toBe(at);
      expect(await sight(page), what).toEqual(seen);
    }
  }
});

test("with the bar scrolled by hand, a tab shown, opened, closed, moved or renamed still brings the active tab into view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  let tabs = many(30, 1);
  await draw(page, { tabs });
  await barReported(page);
  const toEnd = () =>
    bar(page).evaluate((bar) => (bar.scrollLeft = bar.scrollWidth));
  const changes: [string, (tabs: TabState[]) => TabState[]][] = [
    ["renamed", (tabs) => changing(tabs, 1, { name: "renamed.md" })],
    [
      "opened",
      (tabs) => [
        ...tabs,
        { key: 31, name: "new.md", path: "/fake/new.md", modified: false, active: false },
      ],
    ],
    ["closed", (tabs) => tabs.filter((tab) => tab.key !== 31)],
    ["moved", (tabs) => [tabs[1], tabs[0], ...tabs.slice(2)]],
    [
      "shown",
      (tabs) => tabs.map((tab) => ({ ...tab, active: tab.key === 2 })),
    ],
  ];
  for (const [what, change] of changes) {
    await toEnd();
    expect((await sight(page)).shown, what).toBe(0);
    tabs = change(tabs);
    await draw(page, { tabs });
    await expectWhole(page, what);
  }
});

test("a marker that comes or goes during a drag moves no tab, and the dragged one can still reach either end", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const tabs = many(5, 1);
  await draw(page, { tabs });
  const boxes = async () =>
    page.locator(".tab").evaluateAll((tabs) =>
      tabs.map((tab) => {
        const { left, right } = tab.getBoundingClientRect();
        return { left, right };
      }),
    );
  const [first, second] = await boxes();
  const y = (await page.locator(".tab").first().boundingBox())!.y + 10;

  // Drag file-1 past file-2, and hold it there.
  await page.mouse.move(first.left + 12, y);
  await page.mouse.down();
  await page.mouse.move(first.left + 20, y);
  const over = second.right - 2 - (first.right - first.left) + 12;
  await page.mouse.move(over, y, { steps: 6 });
  await expect(bar(page)).toHaveAttribute("data-dragging", "true");

  // The dragged tab gets a marker, and nothing moves: file-2, which it
  // passed, is still at the start of the row, and the dragged tab follows
  // the pointer.
  const held = await boxes();
  expect(Math.abs(held[1].left - first.left)).toBeLessThan(1);
  await draw(page, { tabs: changing(tabs, 1, { disk: "changed" }) });
  expect(await boxes()).toEqual(held);
  await page.mouse.move(over + 1, y);
  let now = await boxes();
  expect(Math.abs(now[1].left - first.left)).toBeLessThan(1);
  expect(Math.abs(now[0].left - (held[0].left + 1))).toBeLessThan(1);

  // A marker on a tab after it, too, and it can still go to the very end.
  await draw(page, {
    tabs: changing(changing(tabs, 1, { disk: "changed" }), 4, { disk: "gone" }),
  });
  await page.mouse.move(over + 600, y, { steps: 6 });
  now = await boxes();
  const rowEnd =
    first.left + now.reduce((sum, box) => sum + box.right - box.left, 0);
  expect(Math.abs(now[0].right - rowEnd)).toBeLessThan(1);
  await page.mouse.up();
  expect((await inPage(page, "calls")).asked).toEqual([
    "move 1 to 4",
    "focus editor",
  ]);
});

// A marker takes no width, so a drag measures the tabs again only for a
// change in what does: a tab's name (a Save As that finished) or folder.
test("a tab renamed before a dragged tab, while the tabs slide, leaves the dragged tab under the pointer and the others in their places", async ({
  page,
}) => {
  const tabs = many(5, 5);
  await draw(page, { tabs });
  const boxes = async () =>
    page.locator(".tab").evaluateAll((tabs) =>
      tabs.map((tab) => {
        const { left, right } = tab.getBoundingClientRect();
        return { left, right };
      }),
    );
  const start = await boxes();
  const y = (await page.locator(".tab").first().boundingBox())!.y + 10;

  // Drag file-3 back over file-2: file-2 slides aside, with its transition.
  await page.mouse.move(start[2].left + 12, y);
  await page.mouse.down();
  await page.mouse.move(start[2].left + 4, y);
  await page.mouse.move(start[1].left + 2 + 12, y, { steps: 6 });
  const dragged = (await boxes())[2];

  // file-1 gets a longer name, at once, while file-2 may still be sliding.
  await draw(page, { tabs: changing(tabs, 1, { name: "file-1-renamed.md" }) });
  const now = await boxes();
  expect(Math.abs(now[2].left - dragged.left)).toBeLessThan(1);
  const width = (box: { left: number; right: number }) => box.right - box.left;
  expect(width(now[0])).toBeGreaterThan(width(start[0]) + 8);
  // Once it has slid, file-2 is after file-3's place, which comes straight
  // after file-1 as it is now.
  await expect
    .poll(async () => {
      const [first, second] = await boxes();
      return Math.round(second.left - (first.right + width(start[2])));
    })
    .toBe(0);
  await page.mouse.up();
  expect((await inPage(page, "calls")).asked).toEqual([
    "move 3 to 1",
    "focus editor",
  ]);
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the notice's text and buttons reach WCAG AA contrast, and the markers stand out from every tab background`, async ({
    page,
  }, testInfo) => {
    await inPage(page, "setTheme", theme);
    for (const state of [CHANGED_UNSAVED, GONE_UNSAVED]) {
      await draw(page, {
        tabs: [
          { key: 1, name: "changed.md", path: "/fake/changed.md", modified: true, active: false, disk: "changed" },
          { key: 2, name: "gone.md", path: "/fake/gone.md", modified: false, active: true, disk: "gone" },
        ],
        notice: state,
      });
      const { text, outlines, markers } = await inPage(page, "contrasts");
      console.log(
        `[${testInfo.project.name}] ${theme} ${state.disk}: ${JSON.stringify({ text, outlines, markers })}`,
      );
      expect(Object.keys(text).sort()).toEqual(
        [
          "message",
          ...state.actions.flatMap((action) => {
            const label = { reload: "Reload", keep: "Keep this text", saveAs: "Save As…" }[action];
            return [label, `${label}, under the pointer`];
          }),
        ].sort(),
      );
      // Text: 4.5:1. A button's border, the focus outline and a marker,
      // which are not text: 3:1 (WCAG 2.1, 1.4.11).
      for (const [what, value] of Object.entries(text))
        expect(value, what).toBeGreaterThanOrEqual(4.5);
      for (const [what, value] of Object.entries(outlines))
        expect(value, what).toBeGreaterThanOrEqual(3);
      expect(Object.keys(markers)).toHaveLength(6);
      for (const [what, value] of Object.entries(markers))
        expect(value, what).toBeGreaterThanOrEqual(3);
    }
  });

/** The notice's look: the settings screen's colours and button. */
const NOTICE_LOOK = {
  light: {
    background: "rgb(255, 255, 255)",
    line: "rgb(217, 217, 221)",
    text: "rgb(43, 43, 43)",
    control: "rgb(239, 239, 241)",
    stripe: { changed: "rgb(178, 106, 0)", gone: "rgb(198, 40, 40)" },
  },
  dark: {
    background: "rgb(43, 43, 43)",
    line: "rgb(69, 69, 69)",
    text: "rgb(227, 227, 227)",
    control: "rgb(56, 56, 56)",
    stripe: { changed: "rgb(229, 192, 123)", gone: "rgb(224, 108, 117)" },
  },
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: the notice is a bar in the settings screen's colours, 14-pixel text, with the prompt's buttons, and its stripe in the tab markers' colours`, async ({
    page,
  }) => {
    await inPage(page, "setTheme", theme);
    for (const state of [CHANGED_UNSAVED, GONE_UNSAVED]) {
      await draw(page, { notice: state });
      // A bar in the page, not a dialog.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const look = await notice(page).evaluate((bar) => {
        const own = getComputedStyle(bar);
        const button = getComputedStyle(bar.querySelector("button") ?? bar);
        return {
          background: own.backgroundColor,
          line: own.borderBottomColor,
          stripe: own.borderLeftColor,
          text: own.color,
          size: own.fontSize,
          button: {
            border: button.borderTopColor,
            radius: button.borderTopLeftRadius,
            background: button.backgroundColor,
            size: button.fontSize,
          },
        };
      });
      const want = NOTICE_LOOK[theme];
      expect(look).toEqual({
        background: want.background,
        line: want.line,
        stripe: want.stripe[state.disk],
        text: want.text,
        size: "14px",
        button: { border: "rgba(0, 0, 0, 0)", radius: "7px", background: want.control, size: "13px" },
      });
    }
  });
