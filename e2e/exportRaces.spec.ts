import { expect, type Page, test } from "@playwright/test";

import {
  answer,
  B,
  closeButton,
  expectTabs,
  lines,
  marker,
  openTab,
  settle,
  start,
  status,
  typeAtEnd,
} from "./appTabs.ts";
import { exportWith, statusTip, waitForExports } from "./exportApp.ts";
import { CLOSED, PRINT_VIEW, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// What overlaps an export in the app (src/export/index.ts and the
// controller's `exportActive()`), on the model of the Rust commands
// (e2e/rust.ts), with its calls and replies held back: the save dialog kept
// up (`holdExportDialog`), WebView2's print kept going (`holdPrint`), an
// image the print view waits for (`hold` on `image_file`), a call still on
// its way to Rust (`defer`), a reply held after Rust has acted (`hold`),
// and a call Tauri refuses (`reject`).
//
// - One export at a time, Print… included: another asked for meanwhile is
//   ignored, whichever stage the first is at.
// - Typing, switching tabs, saving and closing tabs go on meanwhile, and
//   the export has the text as it was when it started.
// - What it says goes to its own tab's status line, shown when that tab
//   is; if that tab has closed, Rust refuses, or the print view stops,
//   and the status line shown by then says so.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const NOTES = "/notes/notes.md";
const PIC = "/notes/pic.png";
const TEXT = "# Notes\n\n![a picture](pic.png)\n";
const FILES = { [NOTES]: TEXT, [PIC]: "PNG", [B]: "B\n" };

const CLOSED_HTML = "Nothing was exported: notes.md was closed before the export finished";
const CLOSED_PRINT = "Nothing was printed: notes.md was closed before it could be printed";

/** B, then NOTES, open: NOTES active. */
async function twoTabs(page: Page) {
  await openTab(page, B);
  await openTab(page, NOTES);
}

/** Every export, PDF export and print the model has had, by result. */
async function asked(page: Page) {
  const model = await rust(page);
  return {
    exports: model.exports.map((e) => e.result),
    dialogs: model.exportDialogs.length,
    pdfExports: model.pdfExports.map((e) => e.result),
    prints: model.prints.map((p) => p.command),
  };
}

/** Wait until WebView2's held print has started (`holdPrint`). */
const printing = (page: Page) =>
  expect.poll(() => page.evaluate(() => window.rustModel.holdPrint)).toBe(false);

/** Ask for all three exports, every way: the menu's entries and Ctrl+P. */
async function askForEveryExport(page: Page) {
  await exportWith(page, "HTML…", "/out/second.html");
  await exportWith(page, "PDF…", "/out/second.pdf");
  await exportWith(page, "Print…");
  await page.keyboard.press("Control+p");
  await settle(page);
}

test("one at a time: while HTML…'s dialog is up, every other export is ignored, saying nothing; once it answers, the next one runs", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportWith(page, "HTML…", "/out/first.html");
  await expect.poll(async () => (await asked(page)).dialogs).toBe(1);
  await askForEveryExport(page);
  expect(await asked(page)).toEqual({ exports: [], dialogs: 1, pdfExports: [], prints: [] });
  await expect(status(page)).toHaveText("");
  // Leftover picks from the ignored exports: none was asked for.
  await page.evaluate(() => (window.rustModel.exportPicks = ["/out/first.html"]));
  await page.evaluate(() => window.rustModel.pick());
  await expect(status(page)).toHaveText("Exported first.html");
  await page.keyboard.press("Control+p");
  expect((await waitForExports(page, "prints", 1)).map((p) => p.command)).toEqual([
    "print_export",
  ]);
  await expect(status(page)).toHaveText("Opened the print dialog");
});

test("one at a time: while PDF… prints, while Print… waits for an image, and while Print…'s call is on its way, every other export is ignored", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);

  // WebView2 printing the PDF.
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await exportWith(page, "PDF…", "/out/first.pdf");
  await printing(page);
  await askForEveryExport(page);
  expect(await asked(page)).toMatchObject({ exports: [], dialogs: 1, pdfExports: [], prints: [] });
  await page.evaluate(() => window.rustModel.printed());
  await expect(status(page)).toHaveText("Exported first.pdf");
  await page.evaluate(() => (window.rustModel.exportPicks = []));

  // The print view waiting for its image.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await page.keyboard.press("Control+p");
  await expect
    .poll(() => page.evaluate(() => window.rustModel.asked.length))
    .toBeGreaterThan(0);
  await askForEveryExport(page);
  expect(await asked(page)).toMatchObject({ exports: [], prints: ["export_pdf"] });
  await page.evaluate(() => window.rustModel.release());
  await waitForExports(page, "prints", 2);
  await expect(status(page)).toHaveText("Opened the print dialog");
  await page.evaluate(() => (window.rustModel.exportPicks = []));

  // Print…'s call on its way to Rust.
  await page.evaluate(() => (window.rustModel.defer = "print_export"));
  await page.keyboard.press("Control+p");
  await expect.poll(() => page.evaluate(() => window.rustModel.defer)).toBeNull();
  await askForEveryExport(page);
  expect((await asked(page)).prints).toEqual(["export_pdf", "print_export"]);
  await page.evaluate(() => window.rustModel.resume());
  await waitForExports(page, "prints", 3);
  expect(await asked(page)).toMatchObject({ exports: [], pdfExports: ["/out/first.pdf"] });
});

test("while HTML…'s dialog is up: typing, switching tabs, saving and closing tabs go on, and the export has the text from when it started", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await typeAtEnd(page, " before");
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect.poll(async () => (await asked(page)).dialogs).toBe(1);

  // Typing in the exported tab, and in the other; saving both; closing
  // the other.
  await typeAtEnd(page, " after");
  await page.keyboard.press("Control+1");
  await typeAtEnd(page, " edited");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), 9);
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["[notes.md •]"]);
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), null);
  await expect(marker(page)).toHaveCount(0);

  await page.evaluate(() => window.rustModel.pick());
  await expect(status(page)).toHaveText("Exported notes.html");
  const model = await rust(page);
  const html = model.files["/out/notes.html"];
  expect(html).toContain('<h1 id="notes-before">Notes before</h1>');
  expect(html).not.toContain("Notes before after");
  // The saves wrote what was typed, and the export changed none of it.
  expect(model.files[B]).toBe("B edited\n");
  expect(model.files[NOTES]).toBe(TEXT.replace("# Notes", "# Notes before after"));
  await expect(lines(page).first()).toHaveText("# Notes before after");
  await expect(marker(page)).toHaveCount(0);
});

test("the print view has the text from when Print… started, whatever is typed while it waits for an image", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await typeAtEnd(page, " one");
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await page.keyboard.press("Control+p");
  await page.keyboard.type(" two");
  await page.evaluate(() => window.rustModel.release());
  const [print] = await waitForExports(page, "prints", 1);
  expect(print.view?.text).toContain("Notes one");
  expect(print.view?.text).not.toContain("two");
  await expect(lines(page).first()).toHaveText("# Notes one two");
});

test("a reply that comes once another tab is active goes to the exported tab's status line, shown when it is again", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect.poll(async () => (await asked(page)).dialogs).toBe(1);
  await page.keyboard.press("Control+1");
  await page.evaluate(() => window.rustModel.pick());
  await expect.poll(async () => (await asked(page)).exports).toEqual(["/out/notes.html"]);
  await settle(page);
  await expect(status(page)).toHaveText("");
  expect(await statusTip(page)).toBeNull();
  await page.keyboard.press("Control+2");
  await expect(status(page)).toHaveText("Exported notes.html");
  expect(await statusTip(page)).toMatch(/^Exported notes\.html\. \/out\/notes\.html, \d+ bytes\.$/);
  // Something else said in the tab: the tooltip is that save's own, the
  // size it wrote, and no longer the export's.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  await expectSaved(status(page), null);
  expect(await statusTip(page)).toMatch(/^Saved \d+ bytes$/);
});

test("the exported tab closed while HTML…'s dialog is up, or before its call reaches Rust: Rust refuses, and the status line shown says so", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);

  // During the dialog.
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect.poll(async () => (await asked(page)).dialogs).toBe(1);
  await closeButton(page, "notes.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => window.rustModel.pick());
  await expect(status(page)).toHaveText(CLOSED_HTML);
  expect(await asked(page)).toMatchObject({ exports: [CLOSED] });

  // Before the call reaches Rust: refused before the dialog.
  await openTab(page, NOTES);
  await page.evaluate(() => (window.rustModel.defer = "export_html"));
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect.poll(() => page.evaluate(() => window.rustModel.defer)).toBeNull();
  await closeButton(page, "notes.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => window.rustModel.resume());
  await expect.poll(async () => (await asked(page)).exports).toEqual([CLOSED, CLOSED]);
  await expect(status(page)).toHaveText(CLOSED_HTML);
  expect((await asked(page)).dialogs).toBe(1);
  const model = await rust(page);
  expect(Object.keys(model.files).filter((path) => path.startsWith("/out/"))).toEqual([]);
});

test("the exported tab closed, unsaved, while PDF… prints: Rust refuses, the view goes, and with no tab left the toolbar says so", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await typeAtEnd(page, " unsaved");
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await exportWith(page, "PDF…", "/out/notes.pdf");
  await printing(page);
  await answer(page, "discard");
  await closeButton(page, "notes.md").click();
  await expectTabs(page, []);
  await page.evaluate(() => window.rustModel.printed());
  await expect(status(page)).toHaveText(CLOSED_HTML);
  const model = await rust(page);
  expect(model.pdfExports.map((e) => e.result)[0]).toContain("closed");
  expect(model.files["/out/notes.pdf"]).toBeUndefined();
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
});

test("the exported tab closed while Print… waits for an image: nothing reaches Rust, the view goes, and the status line says so", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await page.keyboard.press("Control+p");
  await expect
    .poll(() => page.evaluate(() => window.rustModel.asked.length))
    .toBeGreaterThan(0);
  await closeButton(page, "notes.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => window.rustModel.release());
  await expect(status(page)).toHaveText(CLOSED_PRINT);
  expect((await asked(page)).prints).toEqual([]);
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
  // The next export runs.
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  await expect(status(page)).toHaveText("Opened the print dialog");
});

test("a print dialog's view stays after Print…, and goes when its tab closes", async ({ page }) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await page.keyboard.press("Control+p");
  await waitForExports(page, "prints", 1);
  expect(await page.evaluate(() => window.rustModel.printNow())).not.toBeNull();
  // Closing another tab leaves it.
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Control+w");
  await expectTabs(page, ["[notes.md]"]);
  expect(await page.evaluate(() => window.rustModel.printNow())).not.toBeNull();
  await page.keyboard.press("Control+w");
  await expectTabs(page, []);
  expect(await page.evaluate(() => window.rustModel.printNow())).toBeNull();
});

test("Rust writes the file but its reply comes once the tab has closed: the status line shown says it was exported", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await twoTabs(page);
  await page.evaluate(() => (window.rustModel.hold = "export_html"));
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect.poll(async () => (await asked(page)).exports).toEqual(["/out/notes.html"]);
  await closeButton(page, "notes.md").click();
  await expectTabs(page, ["[B.md]"]);
  await page.evaluate(() => window.rustModel.release());
  await expect(status(page)).toHaveText("Exported notes.html");
});

test("a call Tauri refuses, or a reply that fails, ends the export, says why and frees the next", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  // Refused before Rust sees it: no dialog, so no pick.
  await page.evaluate(() => (window.rustModel.reject = "export_pdf"));
  await exportWith(page, "PDF…");
  await expect(status(page)).toHaveText("PDF export failed: export_pdf was refused");
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
  await page.evaluate(() => (window.rustModel.reject = "print_export"));
  await page.keyboard.press("Control+p");
  await expect(status(page)).toHaveText("Print failed: print_export was refused");
  await expect(page.locator(`.${PRINT_VIEW}`)).toHaveCount(0);
  // An image the hook can't get: drawn as its text, the print goes on.
  await page.evaluate(() => (window.rustModel.reject = "image_file"));
  await page.keyboard.press("Control+p");
  await expect(status(page)).toHaveText("Opened the print dialog. 1 image was left out.");
  expect((await statusTip(page))?.split("\n").at(-1)).toBe("pic.png: image_file was refused");
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect(status(page)).toHaveText("Exported notes.html");
});
