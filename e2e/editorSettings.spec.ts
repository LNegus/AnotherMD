import { expect, type Page, test } from "@playwright/test";

// The editor module's half of two of the app's settings
// (src/editor/index.ts, setSpellCheck() and setTextSize()), in the harness,
// with no App: every editor follows them, those mounted later and a
// document set afresh included, and nothing else about an editor changes.
// In the App, with the store and the screen, they are
// e2e/settingsEditor.spec.ts's.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto("/e2e/harness.html");
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** What the editor mount() put in `#host` shows of the two settings. */
function mounted(page: Page) {
  return page.evaluate(async () => {
    const { view, undoDepth } = await window.harness.codeMirror();
    return {
      spellcheck: view.contentDOM.getAttribute("spellcheck"),
      fontSize: getComputedStyle(view.contentDOM).fontSize,
      doc: view.state.doc.toString(),
      head: view.state.selection.main.head,
      undo: undoDepth(view.state),
      changes: window.harness.changes(),
      attributes: Object.fromEntries(
        [...view.contentDOM.attributes]
          .filter(({ name }) => name !== "style")
          .map(({ name, value }) => [name, value]),
      ),
    };
  });
}

/** The same of a document open() mounted. */
function opened(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const { view } = await window.harness.codeMirrorOf(name);
    return {
      spellcheck: view.contentDOM.getAttribute("spellcheck"),
      fontSize: getComputedStyle(view.contentDOM).fontSize,
      doc: view.state.doc.toString(),
      events: window.harness.events(name),
      readOnly: view.state.readOnly,
    };
  }, name);
}

const LONG = Array.from({ length: 300 }, (_, i) => `Paragraph ${i + 1} of the text.\n`).join("\n");

test("an editor follows spell check and the text size, and so do a document set afresh and an editor mounted later", async ({
  page,
}) => {
  await page.evaluate(() => window.harness.mount("# Title\n\nBody text"));
  const first = await mounted(page);
  // As the editor has it by itself: CodeMirror's spell check, and the
  // chosen 16 px (src/editor/theme.ts).
  expect(first).toMatchObject({ spellcheck: "false", fontSize: "16px", undo: 0, changes: 0 });

  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    (window as unknown as { seen: unknown }).seen = view;
    window.harness.setSpellCheck(true);
    window.harness.setTextSize(20);
  });
  expect(await mounted(page)).toEqual({
    ...first,
    spellcheck: "true",
    fontSize: "20px",
    attributes: { ...first.attributes, spellcheck: "true" },
  });
  // The same view, with no change heard of.
  expect(
    await page.evaluate(
      async () =>
        (await window.harness.codeMirror()).view === (window as unknown as { seen: unknown }).seen,
    ),
  ).toBe(true);

  // A document set afresh has them, from its fresh state on.
  await page.evaluate(() => window.harness.setMarkdown("Another"));
  expect(await mounted(page)).toMatchObject({
    doc: "Another",
    spellcheck: "true",
    fontSize: "20px",
  });
  // And a change after it reaches it.
  await page.evaluate(() => window.harness.setTextSize(11));
  expect(await mounted(page)).toMatchObject({ doc: "Another", fontSize: "11px" });

  // An editor mounted now has them at once, in the task that mounts it.
  expect(
    await page.evaluate(async () => {
      window.harness.mount("Later");
      const { view } = await window.harness.codeMirror();
      return [
        view.contentDOM.getAttribute("spellcheck"),
        getComputedStyle(view.contentDOM).fontSize,
      ];
    }),
  ).toEqual(["true", "11px"]);

  // Off, and the engine's own size: as an editor is by itself.
  await page.evaluate(() => {
    window.harness.setSpellCheck(false);
    window.harness.setTextSize(null);
    window.harness.mount("# Title\n\nBody text");
  });
  expect(await mounted(page)).toEqual(first);
  // The same value again is nothing to do.
  await page.evaluate(() => {
    window.harness.setSpellCheck(false);
    window.harness.setTextSize(null);
  });
  expect(await mounted(page)).toEqual(first);
});

test("hidden editors and read-only ones follow too, and no listener hears of it", async ({
  page,
}) => {
  await page.evaluate(async () => {
    window.harness.open("a", "Document A\n");
    window.harness.open("b", "Document B\n");
    window.harness.open("c", "Document C\n");
    window.harness.show("b");
    await window.harness.editor("c").setReadOnly(true);
  });
  await page.evaluate(() => {
    window.harness.setSpellCheck(true);
    window.harness.setTextSize(24);
  });
  for (const name of ["a", "b", "c"])
    expect(await opened(page, name), name).toEqual({
      spellcheck: "true",
      fontSize: "24px",
      doc: `Document ${name.toUpperCase()}\n`,
      events: { changes: 0, modified: [] },
      readOnly: name === "c",
    });

  // The hidden ones are still hidden, and shown as they were, at the size.
  expect(
    await page.evaluate(() =>
      ["a", "b", "c"].map((name) => window.harness.host(name).style.display),
    ),
  ).toEqual(["none", "", "none"]);
  await page.evaluate(() => window.harness.show("c"));
  // Still read-only: typing changes nothing.
  await page.keyboard.type("typed");
  expect(await opened(page, "c")).toMatchObject({ doc: "Document C\n", readOnly: true });
  await page.evaluate(() => window.harness.show("a"));
  await page.keyboard.type("typed ");
  expect(await opened(page, "a")).toMatchObject({
    doc: "typed Document A\n",
    fontSize: "24px",
    events: { changes: 6, modified: [true] },
  });

  // One closed: the others go on following, and nothing is thrown for it.
  await page.evaluate(() => {
    window.harness.close("b");
    window.harness.setTextSize(null);
    window.harness.setSpellCheck(false);
  });
  expect(await opened(page, "a")).toMatchObject({ spellcheck: "false", fontSize: "16px" });
  expect(await opened(page, "c")).toMatchObject({ spellcheck: "false", fontSize: "16px" });
});

test("text typed in the task of a change is applied first, never dropped, and an editor destroyed in it is left alone", async ({
  page,
}) => {
  await page.evaluate(() => window.harness.mount("Text"));
  await page.keyboard.press("Control+End");
  // The browser has put the character in the editor's DOM, and CodeMirror
  // hasn't read it yet, when each call comes.
  await page.evaluate(() => {
    document.execCommand("insertText", false, "1");
    window.harness.setTextSize(18);
    document.execCommand("insertText", false, "2");
    window.harness.setSpellCheck(true);
    document.execCommand("insertText", false, "3");
    window.harness.setTextSize(24);
    window.harness.setSpellCheck(false);
  });
  expect(await mounted(page)).toMatchObject({
    doc: "Text123",
    head: 7,
    fontSize: "24px",
    spellcheck: "false",
    // Read from the DOM together, as one change.
    changes: 1,
  });
  // Undo has the typing, and nothing of the settings.
  await page.keyboard.press("Control+z");
  expect(await mounted(page)).toMatchObject({ doc: "Text", fontSize: "24px", undo: 0 });

  // Changed and destroyed in one task: the change finds no editor.
  await page.evaluate(() => {
    window.harness.setTextSize(12);
    window.harness.setSpellCheck(true);
    window.harness.destroy();
  });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
  await page.evaluate(() => window.harness.mount("Again"));
  expect(await mounted(page)).toMatchObject({ doc: "Again", fontSize: "12px", spellcheck: "true" });
  await page.evaluate(() => {
    window.harness.setTextSize(null);
    window.harness.setSpellCheck(false);
  });
});

test("where the window is the scroller, the caret stays at its height in the window as the size changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.evaluate((text) => window.harness.mount(text), LONG);
  // The caret in line 121, and the window scrolled so that it is a third
  // of the way down.
  const at = () =>
    page.evaluate(async () => {
      const { view } = await window.harness.codeMirror();
      const caret = view.coordsAtPos(view.state.selection.main.head);
      return { top: caret?.top ?? NaN, bottom: caret?.bottom ?? NaN, scrollY: window.scrollY };
    });
  const frames = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const pos = view.state.doc.line(121).from + 5;
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  });
  await frames();
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    const caret = view.coordsAtPos(view.state.selection.main.head);
    window.scrollBy(0, (caret?.top ?? 0) - 200);
  });
  await frames();
  const before = await at();
  expect(Math.abs(before.top - 200)).toBeLessThanOrEqual(1);
  expect(before.scrollY).toBeGreaterThan(1000);

  for (const px of [14, 18, 24, 32, 20, 12, 10, null]) {
    await page.evaluate((px) => window.harness.setTextSize(px), px);
    await frames();
    const now = await at();
    expect(Math.abs(now.top - before.top), `at ${px}`).toBeLessThanOrEqual(3);
    expect(now.bottom, `at ${px}`).toBeLessThanOrEqual(600);
  }

  // At the top of the page it stays at the top.
  await page.evaluate(async () => {
    const { view } = await window.harness.codeMirror();
    view.dispatch({ selection: { anchor: 3 } });
    window.scrollTo(0, 0);
  });
  await frames();
  for (const px of [16, 32, 10, null]) {
    await page.evaluate((px) => window.harness.setTextSize(px), px);
    await frames();
    expect((await at()).scrollY, `at ${px}`).toBe(0);
  }
});

for (const how of ["reload", "setMarkdown"] as const)
  test(`a size changed with the caret out of view, then a shorter text by ${how}(): the editor takes the next changes, and can be hidden`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.evaluate((text) => {
      window.harness.open("a", text);
      window.harness.open("b", "Document B\n");
      window.harness.show("a");
    }, LONG);
    const frames = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    // The caret at the start, and the text scrolled far from it: the
    // place the change of size holds is the first line in view.
    const scrollTop = () => page.evaluate(() => window.harness.host("a").scrollTop);
    await frames();
    await page.evaluate(() => {
      window.harness.host("a").scrollTop = 4000;
    });
    await frames();
    // Thereabouts: CodeMirror keeps the text still as it measures lines.
    const before = await scrollTop();
    expect(before).toBeGreaterThan(3000);
    await page.evaluate(() => window.harness.setTextSize(20));
    await frames();
    expect(await opened(page, "a")).toMatchObject({ fontSize: "20px" });
    // The first line in view was held where it was: the taller lines
    // above it are further scrolled past.
    expect(await scrollTop()).toBeGreaterThan(before);

    // The text is one line now, the caret still at its start: the held
    // place is past the end.
    await page.evaluate(async (how) => {
      const editor = window.harness.editor("a");
      if (how === "reload") await editor.reload("Short\n");
      else await editor.setMarkdown("Short\n");
    }, how);
    await frames();
    for (const px of [18, 14, null, 20]) {
      await page.evaluate((px) => window.harness.setTextSize(px), px);
      await frames();
      expect(await opened(page, "a"), `at ${px}`).toMatchObject({
        doc: "Short\n",
        fontSize: `${px ?? 16}px`,
      });
    }
    await page.evaluate(() => window.harness.setSpellCheck(true));
    expect(await opened(page, "a")).toMatchObject({ spellcheck: "true" });
    // Hidden and shown, as a tab left and come back to; and sized hidden.
    await page.evaluate(() => window.harness.show("b"));
    expect(
      await page.evaluate(() =>
        ["a", "b"].map((name) => window.harness.host(name).style.display),
      ),
    ).toEqual(["none", ""]);
    await page.evaluate(() => window.harness.setTextSize(24));
    await page.evaluate(() => window.harness.show("a"));
    await frames();
    await page.keyboard.type("typed ");
    expect(await opened(page, "a")).toMatchObject({
      doc: "typed Short\n",
      fontSize: "24px",
      spellcheck: "true",
    });
    await page.evaluate(() => {
      window.harness.setTextSize(null);
      window.harness.setSpellCheck(false);
    });
  });

/**
 * Make document `name`'s view throw at the next change of a setting it is
 * given, once, with `message`. Whatever else is dispatched meanwhile goes
 * through: CodeMirror's own note of the focus moving, say.
 */
function refuseOnce(page: Page, name: string, message: string) {
  return page.evaluate(async ({ name, message }) => {
    const { view } = await window.harness.codeMirrorOf(name);
    // The view's own, bound to it (EditorView's constructor binds it).
    const own = view as unknown as { dispatch: (...specs: unknown[]) => void };
    const { dispatch } = own;
    const settingChange = (spec: unknown) => {
      const effects: unknown =
        typeof spec === "object" && spec !== null && "effects" in spec ? spec.effects : null;
      return (
        Array.isArray(effects) &&
        effects.some((effect: { value?: unknown }) => {
          const { value } = effect;
          return typeof value === "object" && value !== null && "compartment" in value;
        })
      );
    };
    own.dispatch = (...specs) => {
      if (!specs.some(settingChange)) {
        dispatch(...specs);
        return;
      }
      own.dispatch = dispatch;
      throw new Error(message);
    };
  }, { name, message });
}

test("a change the view refuses is brought by the next one, with whatever else it missed", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.harness.open("a", "Document A\n");
    window.harness.open("b", "Document B\n");
  });
  // Each with a message of its own: WebKit reports an error that is the
  // same as the last one only once.
  let refusals = 0;
  const refuse = async () => {
    refusals += 1;
    await refuseOnce(page, "a", `refused by the test, ${refusals}`);
  };
  const refused = async () => {
    await expect.poll(() => errors).toEqual([`refused by the test, ${refusals}`]);
    errors.length = 0;
  };
  // One editor's dispatch throws, once: as if anything in taking the
  // change had. It hasn't the size then, and the other editor has.
  await refuse();
  await page.evaluate(() => window.harness.setTextSize(20));
  await refused();
  expect(await opened(page, "a")).toMatchObject({ spellcheck: "false", fontSize: "16px" });
  expect(await opened(page, "b")).toMatchObject({ spellcheck: "false", fontSize: "20px" });
  // The next change, of the other setting, brings both.
  await page.evaluate(() => window.harness.setSpellCheck(true));
  expect(await opened(page, "a")).toMatchObject({ spellcheck: "true", fontSize: "20px" });
  expect(await opened(page, "b")).toMatchObject({ spellcheck: "true", fontSize: "20px" });

  // The same the other way round.
  await refuse();
  await page.evaluate(() => window.harness.setSpellCheck(false));
  await refused();
  expect(await opened(page, "a")).toMatchObject({ spellcheck: "true", fontSize: "20px" });
  await page.evaluate(() => window.harness.setTextSize(24));
  expect(await opened(page, "a")).toMatchObject({ spellcheck: "false", fontSize: "24px" });

  // And a size put back before it was ever taken is nothing to bring.
  await refuse();
  await page.evaluate(() => window.harness.setTextSize(10));
  await refused();
  await page.evaluate(() => window.harness.setTextSize(24));
  for (const name of ["a", "b"])
    expect(await opened(page, name), name).toMatchObject({
      spellcheck: "false",
      fontSize: "24px",
      doc: `Document ${name.toUpperCase()}\n`,
      events: { changes: 0, modified: [] },
    });
  await page.evaluate(() => window.harness.setTextSize(null));
});
