import { expect, type Page, test } from "@playwright/test";

// Several editors at once, each in a host of its own, and a switch between
// them with Editor.hide() and Editor.show() (src/editor/index.ts;
// src/editor/codemirror.ts, "Several editors, and hiding one"). Through
// e2e/harness.ts: open() mounts a document as a tab would, and show()
// switches to it, hiding the one shown. Keys and clicks go through
// Playwright, so the browser's own input path runs.

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return errors;
}

/** `name`'s host: Playwright's CSS locators reach into its shadow root. */
const hostOf = (page: Page, name: string) =>
  page.locator(`.doc-host[data-doc="${name}"]`);

const getMarkdown = (page: Page, name: string) =>
  page.evaluate((n) => window.harness.editor(n).getMarkdown(), name);

const events = (page: Page, name: string) =>
  page.evaluate((n) => window.harness.events(n), name);

/** Resolves once `name`'s editor has rendered, and a frame has passed. */
async function rendered(page: Page, name: string) {
  await page.evaluate(async (n) => {
    await window.harness.editor(n).rendered();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }, name);
}

/** Switch to `name` (harness show()), with the focus. */
async function showDoc(page: Page, name: string) {
  await page.evaluate((n) => window.harness.show(n), name);
  await rendered(page, name);
}

/** Click the line of `name` with `text`, then type `typed` at its end. */
async function typeAtEndOf(page: Page, name: string, text: string, typed: string) {
  await hostOf(page, name).locator(".cm-line", { hasText: text }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(typed);
}

/** `name`'s undo and redo depths, and its selection. */
function historyAndSelection(page: Page, name: string) {
  return page.evaluate(async (n) => {
    const { view, undoDepth, redoDepth } = await window.harness.codeMirrorOf(n);
    const { selection } = view.state;
    return {
      undo: undoDepth(view.state),
      redo: redoDepth(view.state),
      selection: {
        main: selection.mainIndex,
        ranges: selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
      },
    };
  }, name);
}

/** `name`'s host's scroll position. */
const scrollOf = (page: Page, name: string) =>
  page.evaluate((n) => {
    const host = window.harness.host(n);
    return { top: host.scrollTop, left: host.scrollLeft };
  }, name);

/** A document long enough to scroll a long way: paragraphs naming `name`. */
function longDoc(name: string, paragraphs = 600): string {
  return Array.from(
    { length: paragraphs },
    (_, i) => `${name} paragraph ${i + 1}, long enough to wrap onto a second line in a narrow window, perhaps.`,
  ).join("\n\n");
}

const A = "# A\n\nAlpha line.\n";
const B = "# B\n\nBravo line.\n";

test("undo after a switch undoes only the shown editor's last edit, and redo brings it back; the other's history is untouched", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate((a) => window.harness.open("a", a), A);
  await rendered(page, "a");
  await typeAtEndOf(page, "a", "Alpha line.", " one");
  const aTyped = "# A\n\nAlpha line. one\n";
  expect(await getMarkdown(page, "a")).toBe(aTyped);
  const aBefore = await historyAndSelection(page, "a");
  expect(aBefore.undo).toBeGreaterThan(0);

  // Mounting B leaves A as it was.
  await page.evaluate((b) => window.harness.open("b", b), B);
  await showDoc(page, "b");
  await expect(hostOf(page, "a")).toBeHidden();
  expect(await historyAndSelection(page, "a")).toEqual(aBefore);
  expect(await getMarkdown(page, "a")).toBe(aTyped);

  await typeAtEndOf(page, "b", "Bravo line.", " two");
  const bTyped = "# B\n\nBravo line. two\n";
  const bBefore = await historyAndSelection(page, "b");
  expect(bBefore.undo).toBeGreaterThan(0);

  // Back to A, with the focus: its own undo, then its own redo.
  await showDoc(page, "a");
  await expect(hostOf(page, "b")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page, "a")).toBe(A);
  expect(await getMarkdown(page, "b")).toBe(bTyped);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(await getMarkdown(page, "a")).toBe(aTyped);
  expect(await getMarkdown(page, "b")).toBe(bTyped);
  // B's history, untouched by A's undo and redo.
  expect(await historyAndSelection(page, "b")).toEqual(bBefore);

  // And B's undo undoes B's edit, not A's.
  await showDoc(page, "b");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page, "b")).toBe(B);
  expect(await getMarkdown(page, "a")).toBe(aTyped);
  expect(errors).toEqual([]);
});

test("each editor's selection and scroll position come back when it is shown again", async ({
  page,
}) => {
  const errors = await openHarness(page);
  const a = longDoc("Alpha");
  const b = longDoc("Bravo");
  await page.evaluate(
    ([a, b]) => {
      window.harness.open("a", a);
      window.harness.open("b", b);
      window.harness.show("a");
    },
    [a, b],
  );
  await rendered(page, "a");

  // A: scrolled to the middle, then a range selected in the lines in view.
  await page.evaluate(() => {
    const host = window.harness.host("a");
    host.scrollTop = (host.scrollHeight - host.clientHeight) / 2;
  });
  await rendered(page, "a");
  const box = await hostOf(page, "a").boundingBox();
  if (!box) throw new Error("A's host has no box");
  await page.mouse.click(box.x + box.width / 3, box.y + box.height / 2);
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await rendered(page, "a");
  const aScroll = await scrollOf(page, "a");
  const aSelection = (await historyAndSelection(page, "a")).selection;
  const aRange = aSelection.ranges[aSelection.main];
  expect(aScroll.top).toBeGreaterThan(1000);
  expect(aRange.head - aRange.anchor).toBe(5);

  // B: its caret left at the start, as mount() puts it, and scrolled three
  // quarters down, far from it.
  await showDoc(page, "b");
  await page.evaluate(() => {
    const host = window.harness.host("b");
    host.scrollTop = ((host.scrollHeight - host.clientHeight) * 3) / 4;
  });
  await rendered(page, "b");
  const bScroll = await scrollOf(page, "b");
  const bSelection = (await historyAndSelection(page, "b")).selection;
  expect(bScroll.top).toBeGreaterThan(aScroll.top);
  expect(bSelection.ranges[bSelection.main]).toEqual({ anchor: 0, head: 0 });

  // A again: where it was as soon as it's shown, and still once it has
  // measured and drawn.
  const aShown = await page.evaluate(() => {
    window.harness.show("a");
    const host = window.harness.host("a");
    return { top: host.scrollTop, left: host.scrollLeft };
  });
  expect(aShown).toEqual(aScroll);
  await rendered(page, "a");
  expect(await scrollOf(page, "a")).toEqual(aScroll);
  expect((await historyAndSelection(page, "a")).selection).toEqual(aSelection);
  // The focus is back in A, on its selection: typing replaces it.
  await page.keyboard.type("X");
  expect(await getMarkdown(page, "a")).toBe(
    `${a.slice(0, aRange.anchor)}X${a.slice(aRange.head)}`,
  );

  // B again: focusing it didn't scroll to its caret.
  await showDoc(page, "b");
  expect(await scrollOf(page, "b")).toEqual(bScroll);
  expect((await historyAndSelection(page, "b")).selection).toEqual(bSelection);
  await page.keyboard.type("Y");
  expect(await getMarkdown(page, "b")).toBe(`Y${b}`);
  expect(errors).toEqual([]);
});

test("a hidden editor's getMarkdown() is its text byte for byte, markSaved() clears its marker, and setReadOnly() holds while it is hidden", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // A BOM, CRLF line endings, and one LF among them.
  const a = "﻿# A\r\n\r\nAlpha line.\r\nmixed\nend\r\n";
  await page.evaluate(
    ([a, b]) => {
      window.harness.open("a", a);
      window.harness.open("b", b);
      window.harness.show("b");
    },
    [a, B],
  );
  await rendered(page, "b");
  await expect(hostOf(page, "a")).toBeHidden();
  // Unedited: the file's own bytes.
  expect(await getMarkdown(page, "a")).toBe(a);

  // Edited, then hidden: the edit, and every line break in the file's most
  // common line ending (src/editor/codemirror.ts, "Line endings").
  await showDoc(page, "a");
  await typeAtEndOf(page, "a", "Alpha line.", " typed");
  await showDoc(page, "b");
  const edited = "﻿# A\r\n\r\nAlpha line. typed\r\nmixed\r\nend\r\n";
  expect(await getMarkdown(page, "a")).toBe(edited);
  expect((await events(page, "a")).modified).toEqual([true]);

  // Saved while hidden: the marker clears.
  await page.evaluate(async () => {
    const editor = window.harness.editor("a");
    editor.markSaved(await editor.getMarkdown());
  });
  expect((await events(page, "a")).modified).toEqual([true, false]);
  // And getMarkdown() is still those bytes.
  expect(await getMarkdown(page, "a")).toBe(edited);

  // Read-only while hidden, and still once shown: typing changes nothing.
  await page.evaluate(() => window.harness.editor("a").setReadOnly(true));
  expect(
    await page.evaluate(async () => {
      const { view } = await window.harness.codeMirrorOf("a");
      return view.state.readOnly;
    }),
  ).toBe(true);
  const changesBefore = (await events(page, "a")).changes;
  await showDoc(page, "a");
  await typeAtEndOf(page, "a", "Alpha line.", "Z");
  expect(await getMarkdown(page, "a")).toBe(edited);
  expect((await events(page, "a")).changes).toBe(changesBefore);

  // Writable again while hidden: typing goes in once it's shown.
  await showDoc(page, "b");
  await page.evaluate(() => window.harness.editor("a").setReadOnly(false));
  await showDoc(page, "a");
  await typeAtEndOf(page, "a", "Alpha line.", "Z");
  expect(await getMarkdown(page, "a")).toBe(
    "﻿# A\r\n\r\nAlpha line. typedZ\r\nmixed\r\nend\r\n",
  );
  expect((await events(page, "a")).modified).toEqual([true, false, true]);
  expect(errors).toEqual([]);
});

/** The computed styles the theme sets, in `name`'s editor. */
function themeStyles(page: Page, name: string) {
  return page.evaluate(async (n) => {
    const { view } = await window.harness.codeMirrorOf(n);
    const editor = getComputedStyle(view.dom);
    const content = getComputedStyle(view.contentDOM);
    return {
      background: editor.backgroundColor,
      color: editor.color,
      colorScheme: editor.colorScheme,
      caret: content.caretColor,
    };
  }, name);
}

test("setTheme() while an editor is hidden: it is shown in the new theme", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(
    ([a, b]) => {
      window.harness.open("a", a);
      window.harness.open("b", b);
      window.harness.show("b");
    },
    [A, B],
  );
  await rendered(page, "b");
  const light = await themeStyles(page, "b");

  // Dark, with A hidden: B, shown, has it, and A once it's shown.
  await page.evaluate(() => window.harness.setTheme("dark"));
  await rendered(page, "b");
  const dark = await themeStyles(page, "b");
  // The dark editor's background (src/themes.css).
  expect(dark.background).toBe("rgb(30, 30, 30)");
  expect(dark).not.toEqual(light);
  await showDoc(page, "a");
  expect(await themeStyles(page, "a")).toEqual(dark);

  // And back to light, with B hidden.
  await page.evaluate(() => window.harness.setTheme("light"));
  await rendered(page, "a");
  expect(await themeStyles(page, "a")).toEqual(light);
  await showDoc(page, "b");
  expect(await themeStyles(page, "b")).toEqual(light);
  expect(errors).toEqual([]);
});

test("retryImages() on a hidden editor has taken effect by the time it is shown", async ({
  page,
}) => {
  const errors = await openHarness(page);
  // bench/feature.md's test pattern, relative to it, which fails to load
  // until the route is taken away.
  const PATTERN = "**/bench/assets/feature-image.png";
  await page.route(PATTERN, (route) => route.abort());
  const a = "# A\n\n![pattern](assets/feature-image.png)\n";
  await page.evaluate((a) => window.harness.open("a", a, "bench/feature.md"), a);
  await rendered(page, "a");
  await expect(hostOf(page, "a").locator(".cm-lp-image-broken")).toHaveCount(1);
  await page.evaluate((b) => window.harness.open("b", b), B);
  await showDoc(page, "b");
  await expect(hostOf(page, "a")).toBeHidden();

  // While A is hidden: the image can load now, and A is asked again.
  await page.unroute(PATTERN);
  await page.evaluate(async () => {
    const editor = window.harness.editor("a");
    editor.retryImages?.();
    await editor.rendered();
  });
  // Loaded by the time A is shown, in the same task as show().
  const shown = await page.evaluate(() => {
    window.harness.show("a");
    const root = window.harness.host("a").firstElementChild?.shadowRoot;
    const img = root?.querySelector<HTMLImageElement>(".cm-lp-image img");
    return {
      broken: root?.querySelectorAll(".cm-lp-image-broken").length,
      complete: img?.complete,
      naturalWidth: img?.naturalWidth,
    };
  });
  expect(shown.broken).toBe(0);
  expect(shown.complete).toBe(true);
  expect(shown.naturalWidth).toBeGreaterThan(0);
  expect(await getMarkdown(page, "a")).toBe(a);
  expect(errors).toEqual([]);
});

test("destroying a hidden editor leaves the shown one working", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(
    ([a, b]) => {
      window.harness.open("a", a);
      window.harness.open("b", b);
      window.harness.show("a");
    },
    [A, B],
  );
  await rendered(page, "a");
  await hostOf(page, "a").locator(".cm-line", { hasText: "Alpha line." }).click();
  await page.keyboard.press("End");
  await expect(hostOf(page, "b")).toBeHidden();

  // B, hidden, destroyed: its host is left empty, and shown again.
  const bHost = await page.evaluate(() => {
    window.harness.editor("b").destroy();
    const host = window.harness.host("b");
    return { html: host.innerHTML, display: host.style.display };
  });
  expect(bHost).toEqual({ html: "", display: "" });

  // A goes on: typing, undo, redo, getMarkdown, rendering and the theme.
  await page.keyboard.type(" one");
  expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line. one\n");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await getMarkdown(page, "a")).toBe(A);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line. one\n");
  await page.evaluate(() => window.harness.setTheme("dark"));
  await rendered(page, "a");
  expect((await themeStyles(page, "a")).background).toBe("rgb(30, 30, 30)");
  // Hiding and showing it still works with B gone.
  await page.evaluate(() => {
    window.harness.hide("a");
    window.harness.show("a");
  });
  await rendered(page, "a");
  await page.keyboard.type("!");
  expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line. one!\n");
  expect(errors).toEqual([]);
});

test("switching calls no onChange() or onModifiedChange() listener, and keeps each editor's state, the same object", async ({
  page,
}) => {
  const errors = await openHarness(page);
  await page.evaluate(
    ([a, b]) => {
      window.harness.open("a", a);
      window.harness.open("b", b);
      window.harness.show("a");
    },
    [longDoc("Alpha"), longDoc("Bravo")],
  );
  await rendered(page, "a");
  await typeAtEndOf(page, "a", "Alpha paragraph 1,", " one");
  await showDoc(page, "b");
  await typeAtEndOf(page, "b", "Bravo paragraph 1,", " two");
  const before = { a: await events(page, "a"), b: await events(page, "b") };
  expect(before.a.modified).toEqual([true]);
  expect(before.b.modified).toEqual([true]);

  // Keep each state, its document and its syntax tree, to compare after.
  // Parsed to the end first, so CodeMirror's background parse has nothing
  // left to bring a new tree for.
  await page.evaluate(async () => {
    const kept: Record<string, unknown[]> = {};
    for (const name of ["a", "b"]) {
      await window.harness.editor(name).parseAll();
      const { view, syntaxTree } = await window.harness.codeMirrorOf(name);
      kept[name] = [view.state, view.state.doc, syntaxTree(view.state)];
    }
    Object.assign(window, { kept });
  });

  // Switches with and without the focus, a hide on its own, and a show of
  // the editor already shown, each given time to draw.
  const steps: ["show" | "hide", string, boolean][] = [
    ["show", "a", true],
    ["show", "b", false],
    ["show", "a", false],
    ["hide", "a", false],
    ["show", "b", true],
    ["show", "b", true],
    ["show", "a", true],
  ];
  for (const step of steps)
    await page.evaluate(async ([action, name, focus]) => {
      if (action === "hide") window.harness.hide(name);
      else window.harness.show(name, focus);
      // Past CodeMirror's 10 ms focus update, and a frame's measure.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }, step);
  await rendered(page, "a");

  expect(await events(page, "a")).toEqual(before.a);
  expect(await events(page, "b")).toEqual(before.b);
  expect(
    await page.evaluate(async () => {
      const kept = (window as unknown as { kept: Record<string, unknown[]> }).kept;
      const same: Record<string, boolean[]> = {};
      for (const name of ["a", "b"]) {
        const { view, syntaxTree } = await window.harness.codeMirrorOf(name);
        const now = [view.state, view.state.doc, syntaxTree(view.state)];
        same[name] = now.map((value, i) => value === kept[name][i]);
      }
      return same;
    }),
  ).toEqual({ a: [true, true, true], b: [true, true, true] });
  expect(errors).toEqual([]);
});

// hide() and show() against the editor's own async work: text typed but not
// yet read (CodeMirror reads it a microtask after the change, so only a
// call in the same task can overlap it), setMarkdown()'s replace, which
// waits for that microtask, rendered(), CodeMirror's focus update 10 ms
// after a focus change, and a save's markSaved() arriving after a switch.
test.describe("a switch overlapping the editor's own async work", () => {
  test("text typed in the same task as the switch away is kept, and undo after showing undoes it", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate(
      ([a, b]) => {
        window.harness.open("a", a);
        window.harness.open("b", b);
        window.harness.show("a");
      },
      [A, B],
    );
    await rendered(page, "a");
    await hostOf(page, "a").locator(".cm-line", { hasText: "Alpha line." }).click();
    await page.keyboard.press("End");
    // The browser's change to A's content, then the switch, before
    // CodeMirror's observer has read it.
    const read = await page.evaluate(async () => {
      document.execCommand("insertText", false, "x");
      window.harness.show("b");
      const hidden = getComputedStyle(window.harness.host("a")).display;
      return { hidden, text: await window.harness.editor("a").getMarkdown() };
    });
    expect(read).toEqual({ hidden: "none", text: "# A\n\nAlpha line.x\n" });
    expect((await events(page, "a")).modified).toEqual([true]);
    expect((await events(page, "a")).changes).toBeGreaterThan(0);
    expect(await getMarkdown(page, "b")).toBe(B);

    // Shown again, its line drawn with the edit, and the edit undoable.
    await showDoc(page, "a");
    await expect(
      hostOf(page, "a").locator(".cm-line", { hasText: "Alpha line.x" }),
    ).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+z");
    expect(await getMarkdown(page, "a")).toBe(A);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line.x\n");
    expect(await getMarkdown(page, "b")).toBe(B);
    expect(errors).toEqual([]);
  });

  test("text being composed with an IME when the switch comes is kept", async ({
    page,
    browserName,
  }) => {
    // Playwright drives an IME only through Chromium's DevTools protocol.
    test.skip(browserName !== "chromium", "IME composition needs Chromium's CDP");
    const errors = await openHarness(page);
    await page.evaluate(
      ([a, b]) => {
        window.harness.open("a", a);
        window.harness.open("b", b);
        window.harness.show("a");
      },
      [A, B],
    );
    await rendered(page, "a");
    await hostOf(page, "a").locator(".cm-line", { hasText: "Alpha line." }).click();
    await page.keyboard.press("End");
    const cdp = await page.context().newCDPSession(page);
    for (const text of ["に", "にほ"])
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    // Switched away with the composition still open: hide() takes the focus,
    // which ends it, and the composed text stays.
    const composed = "# A\n\nAlpha line.にほ\n";
    expect(
      await page.evaluate(async () => {
        window.harness.show("b");
        await new Promise((resolve) => setTimeout(resolve, 50));
        return window.harness.editor("a").getMarkdown();
      }),
    ).toBe(composed);
    expect((await events(page, "a")).modified).toEqual([true]);

    await showDoc(page, "a");
    await expect(
      hostOf(page, "a").locator(".cm-line", { hasText: "Alpha line.にほ" }),
    ).toHaveCount(1);
    await page.keyboard.type("Z");
    expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line.にほZ\n");
    // Undo takes the composed text and what followed back out of A only.
    await page.keyboard.press("ControlOrMeta+z");
    expect(await getMarkdown(page, "a")).toBe(A);
    expect(await getMarkdown(page, "b")).toBe(B);
    expect(errors).toEqual([]);
  });

  test("an editor hidden in the task that mounted it renders while hidden, and shows its lines", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    // Long enough that the lines first drawn go past the first parse.
    const a = longDoc("Alpha");
    const outcome = await page.evaluate(
      ([a, b]) => {
        window.harness.open("b", b);
        window.harness.open("a", a);
        window.harness.show("b");
        // How it settles, or "timeout" rather than a hang.
        return Promise.race([
          window.harness.editor("a").rendered().then(() => "resolved"),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("timeout"), 10_000),
          ),
        ]);
      },
      [a, B],
    );
    expect(outcome).toBe("resolved");
    expect(await getMarkdown(page, "a")).toBe(a);
    expect(await events(page, "a")).toEqual({ changes: 0, modified: [] });

    await showDoc(page, "a");
    expect(await scrollOf(page, "a")).toEqual({ top: 0, left: 0 });
    await expect(
      hostOf(page, "a").locator(".cm-line", { hasText: "Alpha paragraph 1," }),
    ).toBeVisible();
    // With the focus, at the start, as mount() leaves it.
    await page.keyboard.type("Z");
    expect(await getMarkdown(page, "a")).toBe(`Z${a}`);
    expect(errors).toEqual([]);
  });

  test("rendered() asked for before a hide resolves, and one asked for before destroy() rejects", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const outcomes = await page.evaluate(
      async ([a, b]) => {
        // How `promise` settles, or "timeout" rather than a hang.
        const settled = (promise: Promise<void>) =>
          Promise.race([
            promise.then(
              () => "resolved",
              (error: Error) => `rejected: ${error.message}`,
            ),
            new Promise<string>((resolve) =>
              setTimeout(() => resolve("timeout"), 10_000),
            ),
          ]);
        window.harness.open("a", a);
        window.harness.open("b", b);
        // B shown and rendering, then hidden before it has drawn a frame.
        const hidden = settled(window.harness.editor("b").rendered());
        window.harness.show("a");
        // A shown, then hidden and destroyed before it has drawn a frame.
        const destroyed = settled(window.harness.editor("a").rendered());
        window.harness.hide("a");
        window.harness.editor("a").destroy();
        return { hidden: await hidden, destroyed: await destroyed };
      },
      [longDoc("Alpha"), longDoc("Bravo")],
    );
    expect(outcomes).toEqual({
      hidden: "resolved",
      destroyed: "rejected: the editor was destroyed",
    });
    expect(errors).toEqual([]);
  });

  test("setMarkdown() whose replace lands while hidden, or after showing again, keeps the new text", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    const a = longDoc("Alpha");
    await page.evaluate(
      ([a, b]) => {
        window.harness.open("a", a);
        window.harness.open("b", b);
        window.harness.show("a");
      },
      [a, B],
    );
    await rendered(page, "a");
    await page.evaluate(() => {
      const host = window.harness.host("a");
      host.scrollTop = (host.scrollHeight - host.clientHeight) / 2;
    });
    await rendered(page, "a");

    // Asked for, then hidden in the same task: it lands while A is hidden,
    // and A is shown at the new document's top.
    const replaced = longDoc("Replaced");
    await page.evaluate((md) => {
      const done = window.harness.editor("a").setMarkdown(md);
      window.harness.show("b");
      return done;
    }, replaced);
    expect(await getMarkdown(page, "a")).toBe(replaced);
    await showDoc(page, "a");
    expect(await scrollOf(page, "a")).toEqual({ top: 0, left: 0 });
    await expect(
      hostOf(page, "a").locator(".cm-line", { hasText: "Replaced paragraph 1," }),
    ).toBeVisible();

    // Hidden, asked for, and shown again in the same task: it lands while
    // A is shown.
    await page.evaluate(() => {
      window.harness.show("b");
      const done = window.harness.editor("a").setMarkdown("# Again\n");
      window.harness.show("a");
      return done;
    });
    await rendered(page, "a");
    expect(await getMarkdown(page, "a")).toBe("# Again\n");
    await expect(hostOf(page, "a").locator(".cm-line").first()).toBeVisible();
    // setMarkdown() calls no onChange() listener, and the switches none.
    expect((await events(page, "a")).changes).toBe(0);
    expect(errors).toEqual([]);
  });

  test("shown and hidden again in one task, or hidden and shown: no listener runs, and the focus ends where the last call left it", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate(
      ([a, b]) => {
        window.harness.open("a", a);
        window.harness.open("b", b);
        window.harness.show("b");
      },
      [A, B],
    );
    await rendered(page, "b");
    await typeAtEndOf(page, "b", "Bravo line.", " two");
    const before = { a: await events(page, "a"), b: await events(page, "b") };

    // A shown with the focus and hidden again at once, and B back, before
    // CodeMirror's focus update 10 ms later.
    await page.evaluate(() => {
      window.harness.show("a");
      window.harness.show("b");
    });
    await page.waitForTimeout(50);
    await rendered(page, "b");
    // B has the focus, its caret where it was: typing goes on at its end.
    await page.keyboard.type("!");
    expect(await getMarkdown(page, "b")).toBe("# B\n\nBravo line. two!\n");
    expect(await getMarkdown(page, "a")).toBe(A);

    // B hidden and shown again at once.
    await page.evaluate(() => {
      window.harness.hide("b");
      window.harness.show("b");
    });
    await page.waitForTimeout(50);
    await rendered(page, "b");
    await page.keyboard.type("?");
    expect(await getMarkdown(page, "b")).toBe("# B\n\nBravo line. two!?\n");

    expect(await events(page, "a")).toEqual(before.a);
    // Only the two keys typed in B since.
    expect((await events(page, "b")).modified).toEqual(before.b.modified);
    expect((await events(page, "b")).changes).toBe(before.b.changes + 2);
    expect(errors).toEqual([]);
  });

  test("a save's markSaved() arriving after typing and a switch keeps the marker; the next save clears it", async ({
    page,
  }) => {
    const errors = await openHarness(page);
    await page.evaluate(
      ([a, b]) => {
        window.harness.open("a", a);
        window.harness.open("b", b);
        window.harness.show("a");
      },
      [A, B],
    );
    await rendered(page, "a");
    await typeAtEndOf(page, "a", "Alpha line.", " one");
    // A save reads A's text, and is writing it...
    await page.evaluate(async () => {
      const text = await window.harness.editor("a").getMarkdown();
      Object.assign(window, { saving: text });
    });
    // ...while the user types on and switches to B.
    await page.keyboard.type(" two");
    await showDoc(page, "b");
    // The write finishes: A, hidden, is told the text it wrote.
    await page.evaluate(() =>
      window.harness
        .editor("a")
        .markSaved((window as unknown as { saving: string }).saving),
    );
    expect((await events(page, "a")).modified).toEqual([true]);
    expect(await getMarkdown(page, "a")).toBe("# A\n\nAlpha line. one two\n");

    // The next save, also while A is hidden, writes it all and clears it.
    await page.evaluate(async () => {
      const editor = window.harness.editor("a");
      editor.markSaved(await editor.getMarkdown());
    });
    expect((await events(page, "a")).modified).toEqual([true, false]);
    // Undo after showing goes back past the save, and marks it again. The
    // history may group the two words typed into one step.
    await showDoc(page, "a");
    await page.keyboard.press("ControlOrMeta+z");
    expect(["# A\n\nAlpha line. one\n", A]).toContain(
      await getMarkdown(page, "a"),
    );
    expect((await events(page, "a")).modified).toEqual([true, false, true]);
    expect(errors).toEqual([]);
  });
});
