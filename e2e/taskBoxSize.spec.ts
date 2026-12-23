import { expect, type Page, test } from "@playwright/test";

import { lines, openTab, start } from "./appTabs.ts";
import { setSetting } from "./exportApp.ts";
import { frames } from "./settingsScreen.ts";

// A task's checkbox at the editor's text sizes
// (src/editor/livePreview/blocks.ts, blocksTheme). It kept the browser's
// own size, about 13 px wide beside text 32 px high, sitting low. Then the
// app drew the box itself, 0.95 em on the middle of the text; now its
// border and corners scale too, so it has the chosen look
// (e2e/editorLook.spec.ts, at 16 px) at every size. The look is the one
// chosen on 2026-12-07: a 16 px box with 4 px corners, on the middle of
// its line, no bullet before it, and 10 px between it and the task's
// words, at 16 px. At 10, 16 and 32 px, in both themes, in the App on the
// model of the Rust commands (e2e/rust.ts), with the size set as Settings
// sets it.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const A = "/fake/tasks.md";
const TEXT = "- [ ] Book the room\n- [x] Send the agenda\n\nend\n";

/** The design's task colours (e2e/editorLook.spec.ts), as the browsers compute them. */
const COLOURS = {
  light: { border: "rgb(140, 140, 144)", accent: "rgb(15, 108, 189)" },
  dark: { border: "rgb(111, 111, 111)", accent: "rgb(98, 171, 245)" },
} as const;

/** Each task's box, and its text's, as drawn: sizes and places in px. */
function boxes(page: Page) {
  return page.locator("input.cm-lp-task").evaluateAll((boxes) =>
    boxes.map((box) => {
      const line = box.closest(".cm-line");
      if (!line) throw new Error("the box isn't in a line");
      // The task's own text: the first text after the box with a letter.
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let text: Node | null = null;
      for (let node = walker.nextNode(); node && !text; node = walker.nextNode())
        if (/[A-Za-z]/.test(node.textContent ?? "")) text = node;
      if (!text) throw new Error("the task has no text");
      const range = document.createRange();
      range.selectNodeContents(text);
      const glyphs = range.getBoundingClientRect();
      const drawn = box.getBoundingClientRect();
      const row = line.getBoundingClientRect();
      const style = getComputedStyle(box);
      const tick = getComputedStyle(box, "::after");
      return {
        checked: (box as HTMLInputElement).checked,
        fontSize: style.fontSize,
        width: drawn.width,
        height: drawn.height,
        top: drawn.top,
        bottom: drawn.bottom,
        right: drawn.right,
        lineTop: row.top,
        lineBottom: row.bottom,
        lineText: line.textContent ?? "",
        textTop: glyphs.top,
        textBottom: glyphs.bottom,
        textLeft: glyphs.left,
        border: parseFloat(style.borderTopWidth),
        borderColour: style.borderTopColor,
        background: style.backgroundColor,
        radius: parseFloat(style.borderTopLeftRadius),
        tick: tick.content !== "none" && tick.content !== "normal",
        tickWidth: parseFloat(tick.borderRightWidth),
      };
    }),
  );
}

for (const theme of ["light", "dark"] as const)
  test(`${theme}: a task's box grows and shrinks with the text, from 10 to 32 px, its border and corners with it, and stays on the middle of its line`, async ({
    page,
  }) => {
    errors = await start(page, { files: { [A]: TEXT } });
    await setSetting(page, "theme", theme);
    await openTab(page, A);
    // The caret off the tasks' lines, so both are drawn as boxes.
    await lines(page).nth(3).click();
    await expect(page.locator("input.cm-lp-task")).toHaveCount(2);
    const colours = COLOURS[theme];

    const widths: number[] = [];
    for (const size of [10, 16, 32] as const) {
      await setSetting(page, "textSize", size);
      await frames(page);
      const drawn = await boxes(page);
      expect(drawn.map(({ checked }) => checked)).toEqual([false, true]);
      for (const box of drawn) {
        const at = `${size} px, ${box.checked ? "done" : "open"}`;
        expect(box.fontSize, at).toBe(`${size}px`);
        // 1 em, square, to a layout unit or so.
        expect(Math.abs(box.width - size), at).toBeLessThan(0.5);
        expect(box.height, at).toBe(box.width);
        // Its corners and border are the look's 4 px and 1.5 px at 16 px,
        // scaled; a border is drawn in whole pixels where the browser
        // rounds it (Chromium), but never thinner than one.
        expect(Math.abs(box.radius - (4 * size) / 16), at).toBeLessThan(0.05);
        expect(box.border, at).toBeGreaterThanOrEqual(1);
        expect(Math.abs(box.border - (1.5 * size) / 16), at).toBeLessThan(1);
        // On the text's line: inside the text's own height, its middle at
        // the text's middle, to a tenth of the size.
        expect(box.top, at).toBeGreaterThanOrEqual(box.textTop - 0.5);
        expect(box.bottom, at).toBeLessThanOrEqual(box.textBottom + 0.5);
        const middle = (box.top + box.bottom) / 2;
        const textMiddle = (box.textTop + box.textBottom) / 2;
        expect(Math.abs(middle - textMiddle), at).toBeLessThanOrEqual(size / 10);
        // On the middle of its line.
        expect(Math.abs(middle - (box.lineTop + box.lineBottom) / 2), at).toBeLessThan(0.5);
        // The task's words 10 px after it, scaled, and no bullet before it.
        expect(Math.abs(box.textLeft - box.right - (10 * size) / 16), at).toBeLessThan(0.5);
        expect(box.lineText, at).not.toContain("•");
      }
      // The theme's look: the open box's grey border, the done box filled
      // with the accent, its tick as thick as 0.09 em, rounded as drawn.
      const [open, done] = drawn;
      expect([open.borderColour, open.background, open.tick]).toEqual([
        colours.border,
        "rgba(0, 0, 0, 0)",
        false,
      ]);
      expect([done.borderColour, done.background, done.tick]).toEqual([
        colours.accent,
        colours.accent,
        true,
      ]);
      expect(Math.abs(done.tickWidth - 0.09 * size), `${size} px`).toBeLessThan(1);
      widths.push(open.width);
    }
    // Three times as wide at 32 px as at 10 px, or so.
    expect(widths[2] / widths[0]).toBeGreaterThan(3);
  });

test("a click in the gap after a task's box puts the caret before its words, and a click on the box still toggles it", async ({
  page,
}) => {
  errors = await start(page, { files: { [A]: TEXT } });
  await openTab(page, A);
  await lines(page).nth(3).click();
  await expect(page.locator("input.cm-lp-task")).toHaveCount(2);
  // The second task's box, and the 10 px after it, before its words.
  const box = (await page.locator("input.cm-lp-task").nth(1).boundingBox())!;
  await page.mouse.click(box.x + box.width + 6, box.y + box.height / 2);
  // Its line's markdown shows, `- [x] Send the agenda`, the caret before
  // the S, the line's seventh column.
  await expect(page.locator(".status-position")).toHaveText("Ln 2, Col 7");
  await expect(lines(page).nth(1)).toHaveText("- [x] Send the agenda");
  // The first task's box toggles it, and the caret stays where it was.
  await page.locator("input.cm-lp-task").first().click();
  await expect(page.locator("input.cm-lp-task")).toHaveCount(1);
  await expect(lines(page).first()).toHaveText(/^☐?Book the room$|Book the room/);
  await expect(page.locator(".status-position")).toHaveText("Ln 2, Col 7");
  await lines(page).nth(3).click();
  await expect(page.locator("input.cm-lp-task")).toHaveCount(2);
  await expect(page.locator("input.cm-lp-task").first()).toBeChecked();
});
