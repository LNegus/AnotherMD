import { expect, type Page, test } from "@playwright/test";

import type * as Render from "../src/export/render.ts";
import { B, lines, marker, newTab, openTab, start, status, typeAtEnd } from "./appTabs.ts";
import {
  activeEditor,
  exportButton,
  exportWith,
  PAGE_RULES,
  PAGES,
  setSetting,
  statusTip,
  tabAndRust,
  waitForExports,
} from "./exportApp.ts";
import { dataUri, modelPdf, NO_FILE, NO_FOLDER, PRINT_VIEW, rust } from "./rust.ts";
import { STORE, type Store } from "./settingsScreen.ts";
import { expectSaved } from "./saved.ts";

// Export in the app (src/export/index.ts, through the controller's
// `exportActive()`): what each of the Export menu's entries sends Rust,
// from the active tab's text as it is, unsaved changes included, and what
// the tab's status line says. In the App on the model of the Rust commands
// (e2e/rust.ts).
//
// - HTML…: the renderer's page of the text, with both themes, the file's
//   name as its title and the settings' page, to `export_html`, with its
//   local images' sources, which Rust puts inside it.
// - PDF…: the same text in the print view, light, on the settings' page,
//   then `export_pdf` with that page: a file, as on Windows, or the print
//   dialog, as on macOS and Linux.
// - Print…: the same print view, then `print_export`.
// And the editor's text size reaches none of them, and an export changes
// nothing about the tab. The menu itself is e2e/exportMenu.spec.ts's, and
// what overlaps an export e2e/exportRaces.spec.ts's.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const NOTES = "/notes/notes.md";
const PIC = "/notes/pic.png";
const TEXT = "# Notes\n\nSome *text*.\n\n![a picture](pic.png)\n";
const FILES = { [NOTES]: TEXT, [PIC]: "PNG", [B]: "B\n" };

/** The text NOTES has once `typeAtEnd(page, " unsaved")` has typed in it. */
const TYPED = TEXT.replace("# Notes", "# Notes unsaved");

/**
 * The renderer's whole page of `text`, as `exportHtml` is to write it,
 * rendered in the App's page by its own renderer: both themes, `title`, the
 * page the settings have now, and `urls` for the local images.
 */
function rendered(page: Page, text: string, title: string, urls: string[]) {
  return page.evaluate(
    async ({ text, title, urls, modules }) => {
      const render = (await import(/* @vite-ignore */ modules.render)) as typeof Render;
      const settings = (await import(/* @vite-ignore */ modules.settings)) as Store;
      const { chunks } = await render.renderExport(text, {
        title,
        theme: "auto",
        page: settings.exportPage(),
      });
      return render.joinChunks(chunks, urls);
    },
    { text, title, urls, modules: { render: "/src/export/render.ts", settings: STORE } },
  );
}

/** The export in the print view's shadow root: its computed font size. */
const printFontSize = (page: Page) =>
  page.evaluate((view) => {
    const root = document.querySelector(`body > .${view}`)?.shadowRoot?.firstElementChild;
    if (!root) throw new Error("no print view");
    return getComputedStyle(root).fontSize;
  }, PRINT_VIEW);

/**
 * Open NOTES and type in it, unsaved, and wait for the keep a pause in
 * typing makes: its document's id. Kept first, so that the keep never
 * lands between a test's two looks at the tab and Rust (`tabAndRust`): an
 * export can take longer than the pause on a busy machine.
 */
async function unsavedNotes(page: Page) {
  await openTab(page, NOTES);
  await typeAtEnd(page, " unsaved");
  await expect(marker(page)).toBeVisible();
  const typed = (await activeEditor(page)).doc;
  await expect
    .poll(async () => (await rust(page)).kept.find((k) => k.path === NOTES)?.text)
    .toBe(typed);
  return (await rust(page)).documents.find((doc) => doc.path === NOTES)?.id;
}

test("HTML…: the unsaved tab's text as the renderer writes it, both themes, titled by the file's name, its image inside it; Exported notes.html, and the tab unchanged", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  const id = await unsavedNotes(page);
  const before = await tabAndRust(page);
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect(status(page)).toHaveText("Exported notes.html");

  const model = await rust(page);
  expect(model.exportDialogs).toMatchObject([{ name: "notes.html", folder: "/notes" }]);
  expect(model.exports).toEqual([{ openId: id, images: ["pic.png"], result: "/out/notes.html" }]);
  const html = model.files["/out/notes.html"];
  expect(html).toBe(await rendered(page, TYPED, "notes", [dataUri("image/png", "PNG")]));
  expect(html).toContain("<title>notes</title>");
  expect(html).toContain('<meta name="color-scheme" content="light dark">');
  expect(html).toContain("Notes unsaved");
  const bytes = new TextEncoder().encode(html).length;
  expect(await statusTip(page)).toBe(`Exported notes.html. /out/notes.html, ${bytes} bytes.`);
  // Nothing about the tab changed: still unsaved, the same text, selection,
  // history and scroll, and nothing of Rust's but the file written.
  expect(await tabAndRust(page)).toEqual(before);
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
});

test("HTML…: images Rust leaves out are counted in the status line, each named with why in its tooltip; an untitled tab's are all left out", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  // Two more images, neither of which Rust puts in: a missing one, and one
  // outside the document's folder.
  await lines(page).last().click();
  await page.keyboard.type("![gone](gone.png) ![out](../out.png)");
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect(status(page)).toHaveText("Exported notes.html. 2 images were left out.");
  const left = (await rust(page)).exports[0];
  expect(left.images).toEqual(["pic.png", "gone.png", "../out.png"]);
  const tip = (await statusTip(page)) ?? "";
  const [first, blank, heading, ...why] = tip.split("\n");
  expect(first).toMatch(
    /^Exported notes\.html\. 2 images were left out\. \/out\/notes\.html, \d+ bytes\.$/,
  );
  expect([blank, heading]).toEqual(["", "Left out:"]);
  expect(why).toHaveLength(2);
  expect(why[0]).toContain("gone.png");
  expect(why[1]).toContain("../out.png");
  expect((await rust(page)).files["/out/notes.html"]).toContain(dataUri("image/png", "PNG"));

  // An untitled tab has no folder: its image is left out, said once.
  await newTab(page);
  await page.keyboard.type("![a](pic.png) and ![a](pic.png)");
  await exportWith(page, "HTML…", "/out/untitled.html");
  await expect(status(page)).toHaveText("Exported untitled.html. 1 image was left out.");
  expect((await rust(page)).exportDialogs[1]).toMatchObject({ name: "Untitled.html", folder: null });
  expect((await statusTip(page))?.split("\n").slice(-1)).toEqual([`pic.png: ${NO_FOLDER}`]);
  expect((await rust(page)).files["/out/untitled.html"]).toContain("<title>Untitled</title>");
});

test("PDF…: each page size and margin in the settings reaches the print view and export_pdf; the file is written, Exported notes.pdf, the view gone, and the tab unchanged", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  const id = await unsavedNotes(page);
  const before = await tabAndRust(page);
  for (const [i, paper] of PAGES.entries()) {
    await setSetting(page, "pageSize", paper.size);
    await setSetting(page, "pageMargins", paper.margins);
    const path = `/out/notes-${i}.pdf`;
    await exportWith(page, "PDF…", path);
    await expect(status(page)).toHaveText(`Exported notes-${i}.pdf`);
    const model = await rust(page);
    expect(model.pdfExports[i]).toEqual({ openId: id, page: paper, result: path });
    expect(model.exportDialogs[i]).toMatchObject({ name: "notes.pdf", filter: "PDF" });
    const print = model.prints[i];
    expect(print).toMatchObject({ command: "export_pdf", kind: "pdf", openId: id, page: paper });
    expect(print.view?.page).toMatch(PAGE_RULES[paper.size]);
    expect(print.view?.page).toMatch(PAGE_RULES[paper.margins]);
    expect(print.view?.text).toContain("Notes unsaved");
    // Its image loaded, from the tab's own hook, before it was printed.
    expect(print.view?.images.map((image) => image.state)).toEqual(["loaded"]);
    expect(model.files[path]).toBe(modelPdf(paper, print.view?.html ?? ""));
    expect(await statusTip(page)).toBe(
      `Exported notes-${i}.pdf. ${path}, ${model.files[path].length} bytes.`,
    );
    await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
  }
  expect(await tabAndRust(page)).toEqual(before);
});

test("PDF… on macOS and Linux: the print dialog opens on the view, at the settings' page, and the status line says it did, since the app can't tell whether a PDF was saved", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  const id = await unsavedNotes(page);
  await page.evaluate(() => (window.rustModel.pdfExport = "dialog"));
  await setSetting(page, "pageSize", "letter");
  await exportWith(page, "PDF…");
  const status_ = "Opened the print dialog, to save the PDF from";
  await expect(status(page)).toHaveText(status_);
  expect(await statusTip(page)).toBe(`${status_}. The app can't tell whether a PDF was saved.`);
  const model = await rust(page);
  expect(model.pdfExports).toEqual([
    { openId: id, page: { size: "letter", margins: "normal" }, result: "dialog" },
  ]);
  expect(model.exportDialogs).toEqual([]);
  // The view stays for the dialog, which prints it later.
  const later = await page.evaluate(() => window.rustModel.printNow());
  expect(later?.page).toMatch(PAGE_RULES.letter);
  expect(later?.text).toContain("Notes unsaved");
});

test("Print…: each page size and margin in the settings reaches the print view, then print_export; Opened the print dialog, and the tab unchanged", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await unsavedNotes(page);
  const before = await tabAndRust(page);
  for (const [i, paper] of PAGES.entries()) {
    await setSetting(page, "pageSize", paper.size);
    await setSetting(page, "pageMargins", paper.margins);
    // From the menu, and from Ctrl+P, by turns.
    if (i % 2 === 0) await exportWith(page, "Print…");
    else await page.keyboard.press("Control+p");
    const prints = await waitForExports(page, "prints", i + 1);
    expect(prints[i]).toMatchObject({ command: "print_export", kind: "dialog", openId: null });
    expect(prints[i].view?.page).toMatch(PAGE_RULES[paper.size]);
    expect(prints[i].view?.page).toMatch(PAGE_RULES[paper.margins]);
    expect(prints[i].view?.text).toContain("Notes unsaved");
    expect(prints[i].view?.images.map((image) => image.state)).toEqual(["loaded"]);
    await expect(status(page)).toHaveText("Opened the print dialog");
    expect(await statusTip(page)).toBe(
      "Opened the print dialog. The app can't tell whether anything was printed or saved.",
    );
  }
  const model = await rust(page);
  expect(model.pdfExports).toEqual([]);
  expect(model.exports).toEqual([]);
  expect(await tabAndRust(page)).toEqual(before);
});

test("Print… and PDF…: local images the tab's hook refuses are counted, each named with why in the tooltip", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await lines(page).last().click();
  await page.keyboard.type("![gone](gone.png)");
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  await expect(status(page)).toHaveText("Opened the print dialog. 1 image was left out.");
  expect((await statusTip(page))?.split("\n")).toEqual([
    "Opened the print dialog. 1 image was left out. The app can't tell whether anything was printed or saved.",
    "",
    "Left out:",
    "/notes/gone.png: No such file",
  ]);
  const view = (await rust(page)).prints[0].view;
  expect(view?.images.map((image) => image.state)).toEqual(["loaded", "failed"]);

  // An untitled tab's images: none loads, each said once.
  await newTab(page);
  await page.keyboard.type("![a](a.png) ![b](b.png) ![a](a.png)");
  await exportWith(page, "PDF…", "/out/untitled.pdf");
  await expect(status(page)).toHaveText("Exported untitled.pdf. 2 images were left out.");
  expect((await statusTip(page))?.split("\n").slice(-2)).toEqual([
    `a.png: ${NO_FILE}`,
    `b.png: ${NO_FILE}`,
  ]);
});

test("cancel says nothing; a failure says why, for each entry; the status line is the tab's own", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, B);
  await openTab(page, NOTES);
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), null);
  const saved = await status(page).textContent();

  // Cancel, in the save dialog: nothing written, nothing said.
  await exportWith(page, "HTML…", null);
  await exportWith(page, "PDF…", null);
  await page.waitForTimeout(300);
  await expect(status(page)).toHaveText(saved ?? "");
  let model = await rust(page);
  expect(model.exports.map((e) => e.result)).toEqual(["cancelled"]);
  expect(model.pdfExports.map((e) => e.result)).toEqual(["cancelled"]);
  expect(model.prints).toEqual([]);
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);

  // A write that fails, for HTML and PDF; a print that fails, for PDF and
  // Print…; and a call Tauri refuses.
  const full = "/out/x: There is not enough space on the disk. (os error 112)";
  await page.evaluate((full) => (window.rustModel.failNextExport = full), full);
  await exportWith(page, "HTML…", "/out/x.html");
  await expect(status(page)).toContainText(`HTML export failed: `);
  await expect(status(page)).toContainText("os error 112");
  await page.evaluate((full) => (window.rustModel.failNextExport = full), full);
  await exportWith(page, "PDF…", "/out/x.pdf");
  await expect(status(page)).toContainText(`PDF export failed: `);
  await expect(status(page)).toContainText("os error 112");
  await page.evaluate(() => (window.rustModel.failNextPrint = "the printer caught fire"));
  await exportWith(page, "PDF…", "/out/y.pdf");
  await expect(status(page)).toHaveText(
    "PDF export failed: the PDF couldn't be made: the printer caught fire, so nothing was written",
  );
  await page.evaluate(() => (window.rustModel.failNextPrint = "no printers"));
  await page.keyboard.press("Control+p");
  await expect(status(page)).toHaveText(/^Print failed: .*no printers/);
  expect(await statusTip(page)).toBe(await status(page).textContent());
  await page.evaluate(() => (window.rustModel.reject = "export_html"));
  await exportWith(page, "HTML…", "/out/z.html");
  await expect(status(page)).toHaveText("HTML export failed: export_html was refused");
  model = await rust(page);
  expect(Object.keys(model.files).filter((path) => path.startsWith("/out/"))).toEqual([]);

  // The other tab's status line is its own, and says nothing of these.
  await page.keyboard.press("Control+1");
  await expect(status(page)).toHaveText("");
  await expect(exportButton(page)).toBeEnabled();
});

test("at the largest text size the HTML sent and the print view's font are the same as at the default", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await exportWith(page, "HTML…", "/out/default.html");
  await expect(status(page)).toHaveText("Exported default.html");
  expect(
    await page
      .locator(".editor-host:visible .cm-content")
      .evaluate((content) => getComputedStyle(content).fontSize),
  ).toBe("16px");
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  const atDefault = await printFontSize(page);
  const viewAtDefault = (await rust(page)).prints[0].view;

  await setSetting(page, "textSize", 32);
  // The editor's text is larger: the setting took.
  const editorSize = () =>
    page
      .locator(".editor-host:visible .cm-content")
      .evaluate((content) => getComputedStyle(content).fontSize);
  expect(await editorSize()).toBe("32px");
  await exportWith(page, "HTML…", "/out/largest.html");
  await expect(status(page)).toHaveText("Exported largest.html");
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 2);
  const model = await rust(page);
  expect(model.files["/out/largest.html"]).toBe(model.files["/out/default.html"]);
  expect(model.prints[1].view).toEqual(viewAtDefault);
  expect(await printFontSize(page)).toBe(atDefault);
  // The export's own size: the editor's with no setting.
  expect(atDefault).toBe("16px");
});

test("after an export, Ctrl+Z undoes the last edit before it, and the tab's text, selection, marker and kept copy are as they were", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await typeAtEnd(page, " one");
  // A caret move, so the next edit is an undo step of its own: CodeMirror
  // never joins typing across one. Not a pause: CodeMirror times a pause
  // by Date.now(), and WSL's wall clock is set back now and then, by a
  // second or so, which can join the two edits.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" two");
  await page.keyboard.press("Shift+ArrowLeft");
  // The kept copy catches up with the text.
  const { doc } = await activeEditor(page);
  await expect
    .poll(async () => (await rust(page)).kept.find((k) => k.path === NOTES)?.text, {
      timeout: 10_000,
    })
    .toBe(doc);
  const before = await tabAndRust(page);
  expect((await activeEditor(page)).focused).toBe(true);

  // From the keyboard: the focus comes back to the editor after each.
  for (const go of ["ArrowDown", "End", "Home"] as const) {
    await page.evaluate(() => window.rustModel.exportPicks.push("/out/notes.html"));
    await page.keyboard.press("Control+Shift+E");
    await page.keyboard.press(go);
    await page.keyboard.press("Enter");
    await expect(status(page)).toHaveText(
      go === "End" ? "Opened the print dialog" : /^Exported notes\.(html|pdf)$/,
    );
    expect(await tabAndRust(page)).toEqual(before);
    expect((await activeEditor(page)).focused).toBe(true);
  }
  await page.keyboard.press("Control+z");
  await expect(lines(page).first()).toHaveText("# Notes one");
  expect((await activeEditor(page)).redo).toBe(1);
});
