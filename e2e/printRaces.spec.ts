import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type * as Print from "../src/export/print.ts";
import {
  A4_NORMAL,
  everythingElse,
  firstLine,
  label,
  open,
  outcomes,
  PRINT,
  printNow,
  refused,
  removePrintView,
  replied,
  start,
  startPrint,
  typeAtEnd,
} from "./printing.ts";
import { CLOSED, modelPdf, PRINT_VIEW, rust } from "./rust.ts";

// PDF… and Print… (src/export/print.ts) against everything else that can
// happen meanwhile, in the real App's page on the model of the Rust
// commands (e2e/rust.ts). Each message between the webview and Rust is held
// where it can be: an image's `image_file` call and its reply, the image's
// own load, `export_pdf` on its way, its save dialog, WebView2's print, its
// reply, and `print_export`'s reply. Meanwhile the user types, saves,
// switches tabs, closes the tab or asks for another export. What must hold:
// a print is only ever of the export it was asked for, whole, with its
// images loaded or failed; nothing is written for a tab that closed, or
// over anything; one export at a time; and the tab loses nothing typed.

const ROOT = resolve(import.meta.dirname, "..");
const PNG = readFileSync(join(ROOT, "bench", "assets", "feature-image.png"));

const A = "/notes/A.md";
const B = "/notes/B.md";
const OUT = "/out/A.pdf";

const TEXT_A = "Original A\n\n![pic](pic.png)\n";
const TEXT_B = "Original B\n";

const FILES = {
  [A]: TEXT_A,
  [B]: TEXT_B,
  "/notes/pic.png": "PNG",
};

/** src/export/print.ts's refusals. */
const BUSY =
  "Another export or print is still under way. Wait for it to finish, then try again.";
const TAB_CLOSED =
  "The tab was closed before its export was ready, so nothing was exported or printed.";

let errors: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const view = (page: Page) => page.locator(`body > .${PRINT_VIEW}`);
const model = (page: Page) => rust(page);
const prints = async (page: Page) => (await rust(page)).prints;

/** Where the model's asset protocol serves `path` from (e2e/rust.ts). */
const assetURL = (page: Page, path: string) =>
  `${new URL(page.url()).origin}/bench/assets/feature-image.png?file=${encodeURIComponent(path)}`;

const busy = (page: Page) =>
  page.evaluate(async (url) => {
    const print = (await import(/* @vite-ignore */ url)) as typeof Print;
    return print.printBusy();
  }, PRINT);

/** What the view's export says, as text, or null with no view. */
const viewText = async (page: Page) => (await printNow(page))?.text ?? null;

test("the module's refusals are the ones these specs expect", async ({ page }) => {
  await start(page, FILES);
  const said = await page.evaluate(async (url) => {
    const print = (await import(/* @vite-ignore */ url)) as typeof Print;
    return [print.BUSY, print.CLOSED];
  }, PRINT);
  expect(said).toEqual([BUSY, TAB_CLOSED]);
});

test("printing waits for an image's answer and its load, however late, and prints without one that Rust refuses", async ({
  page,
}) => {
  await start(page, FILES);
  const a = await open(page, A);
  const pic = assetURL(page, "/notes/pic.png");

  // The reply to `image_file` held: nothing is printed meanwhile.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "print", { id: a, text: TEXT_A });
  await expect(view(page)).toHaveCount(1);
  await expect.poll(async () => (await printNow(page))?.images).toEqual([
    { src: "", state: "failed" },
  ]);
  await page.waitForTimeout(300);
  expect(await prints(page)).toEqual([]);
  expect(await outcomes(page)).toEqual(["pending"]);
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page)).toEqual({ dialog: true });
  expect((await prints(page))[0].view?.images).toEqual([{ src: pic, state: "loaded" }]);

  // The call itself on its way.
  await page.evaluate(() => (window.rustModel.defer = "image_file"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  await page.waitForTimeout(300);
  expect(await prints(page)).toHaveLength(1);
  expect((await model(page)).exportDialogs).toEqual([]);
  await page.evaluate(() => window.rustModel.resume());
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  expect((await prints(page))[1].view?.images).toEqual([{ src: pic, state: "loaded" }]);

  // The image's own load, held by the server, then given.
  let give: () => void = () => {};
  const given = new Promise<void>((resolve) => (give = resolve));
  await page.route("**/feature-image.png?file=*slow*", async (route) => {
    await given;
    await route.fulfill({ body: PNG, contentType: "image/png" });
  });
  await page.evaluate(() => (window.rustModel.files["/notes/slow.png"] = "PNG"));
  await startPrint(page, "print", { id: a, text: "![slow](slow.png)\n" });
  await expect.poll(async () => (await printNow(page))?.images[0]?.state).toBe("loading");
  await page.waitForTimeout(300);
  expect(await prints(page)).toHaveLength(2);
  give();
  expect(await replied(page)).toEqual({ dialog: true });
  expect((await prints(page))[2].view?.images).toEqual([
    { src: assetURL(page, "/notes/slow.png"), state: "loaded" },
  ]);

  // Refused before Rust sees it: printed all the same, without it.
  await page.evaluate(() => (window.rustModel.reject = "image_file"));
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });
  const last = (await prints(page)).at(-1);
  expect(last?.view?.images).toEqual([{ src: "", state: "failed" }]);
  expect(last?.view?.text).toContain("Original A");
});

test("an image whose answer or whose bytes never come is taken as failed after the wait, and gets no source later", async ({
  page,
}) => {
  await start(page, FILES);
  const a = await open(page, A);
  const never = new Promise<void>(() => {});
  await page.route("https://never.test/**", () => never);
  await page.route("https://gone.test/**", (route) => route.abort());
  await page.route("https://ok.test/**", (route) =>
    route.fulfill({ body: PNG, contentType: "image/png" }),
  );
  // An http: image has no source in the view (e2e/printImages.spec.ts),
  // so nothing asks for it. Were one asked for, it would stop here: some
  // networks' DNS resolve `ok.test` to a real host that never answers.
  await page.route("http://ok.test/**", (route) => route.abort());
  const text =
    "![pic](pic.png) ![never](https://never.test/a.png) ![gone](https://gone.test/a.png) ![ok](https://ok.test/a.png) ![http](http://ok.test/a.png)\n\nAfter.\n";

  // Rust never answers `image_file`, and one server never answers.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "pdf", { id: a, text, imageWait: 400 }, OUT);
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  const printed = (await prints(page))[0];
  // Not one was still loading as it was printed.
  expect(printed.view?.images).toEqual([
    { src: "", state: "failed" },
    { src: "", state: "failed" },
    { src: "https://gone.test/a.png", state: "failed" },
    { src: "https://ok.test/a.png", state: "loaded" },
    // Not https: the app loads no such image, and nor does its print.
    { src: "", state: "failed" },
  ]);
  expect(printed.view?.text).toContain("After.");

  // Rust's answer, at last, goes nowhere: the next print's view is its own.
  await startPrint(page, "print", { id: a, text: "Next.\n" });
  expect(await replied(page)).toEqual({ dialog: true });
  await page.evaluate(() => window.rustModel.release());
  await page.waitForTimeout(200);
  expect(await printNow(page)).toMatchObject({ text: "Next.\n", images: [] });
});

test("one at a time: a second export or print is refused at every stage of the first, which prints its own export", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);
  const second = async () => {
    await startPrint(page, "print", { id: b, text: TEXT_B });
    expect(await refused(page)).toBe(BUSY);
    await startPrint(page, "pdf", { id: b, text: TEXT_B }, "/out/B.pdf");
    expect(await refused(page)).toBe(BUSY);
    expect(await busy(page)).toBe(true);
    // The first's view is as it was.
    expect(await viewText(page)).toContain("Original A");
  };
  expect(await busy(page)).toBe(false);

  // While its image is on its way.
  await page.evaluate(() => {
    window.rustModel.hold = "image_file";
    window.rustModel.holdExportDialog = true;
    window.rustModel.holdPrint = true;
  });
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  const first = 0;
  await expect(view(page)).toHaveCount(1);
  await second();
  // While its save dialog is up.
  await page.evaluate(() => window.rustModel.release());
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(1);
  await second();
  // While WebView2 prints.
  await page.evaluate(() => {
    window.rustModel.hold = "export_pdf";
    window.rustModel.pick();
  });
  await page.waitForTimeout(200);
  expect(await prints(page)).toEqual([]);
  await second();
  // While its reply is on its way back: written, and still the first's.
  await page.evaluate(() => window.rustModel.printed());
  await expect.poll(async () => (await model(page)).files[OUT]).toBeDefined();
  await second();
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page, first)).toMatchObject({ written: { path: OUT } });

  // The one print was of A's export, and the one file is its PDF. The
  // refused ones' picks are still the dialog's to give.
  let state = await model(page);
  expect(state.prints).toHaveLength(1);
  expect(state.prints[0].view?.text).toContain("Original A");
  expect(state.files[OUT]).toBe(modelPdf(A4_NORMAL, state.prints[0].view?.html ?? ""));
  expect("/out/B.pdf" in state.files).toBe(false);
  expect(state.exportDialogs).toHaveLength(1);
  expect(state.pdfExports).toHaveLength(1);
  await expect(view(page)).toHaveCount(0);
  expect(await busy(page)).toBe(false);

  // Free again after each way a print ends: written, cancelled, refused by
  // Rust, refused on its way, a dialog opened, a dialog that failed.
  await page.evaluate(() => (window.rustModel.exportPicks = []));
  await startPrint(page, "pdf", { id: b, text: TEXT_B }, null);
  expect(await replied(page)).toBeNull();
  expect(await busy(page)).toBe(false);
  await startPrint(page, "pdf", { id: b, text: TEXT_B }, A);
  expect(await refused(page)).toContain("open in another tab");
  expect(await busy(page)).toBe(false);
  await page.evaluate(() => (window.rustModel.reject = "export_pdf"));
  await startPrint(page, "pdf", { id: b, text: TEXT_B }, "/out/B.pdf");
  expect(await refused(page)).toBe("export_pdf was refused");
  await expect(view(page)).toHaveCount(0);
  expect(await busy(page)).toBe(false);
  // That one never reached Rust: its pick is still waiting.
  await page.evaluate(() => (window.rustModel.exportPicks = []));
  await page.evaluate(() => (window.rustModel.failNextPrint = "no"));
  await startPrint(page, "print", { id: b, text: TEXT_B });
  await refused(page);
  expect(await busy(page)).toBe(false);
  await page.evaluate(() => (window.rustModel.hold = "print_export"));
  await startPrint(page, "print", { id: b, text: TEXT_B });
  await expect.poll(async () => (await prints(page)).length).toBe(2);
  // The dialog is asked for, its reply not yet back: still the first.
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await refused(page)).toBe(BUSY);
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page, -2)).toEqual({ dialog: true });
  expect(await busy(page)).toBe(false);
  expect(await viewText(page)).toContain("Original B");
  // And the next takes the view over.
  await startPrint(page, "print", { id: a, text: TEXT_A });
  expect(await replied(page)).toEqual({ dialog: true });
  expect(await viewText(page)).toContain("Original A");
  state = await model(page);
  expect(state.prints.map((print) => print.view?.text.slice(0, 10))).toEqual([
    "Original A",
    "Original B",
    "Original A",
  ]);
  expect("/out/B.pdf" in state.files).toBe(false);
});

test("a tab that closes before Rust is asked exports nothing, and one that closes while its dialog is up writes nothing", async ({
  page,
}) => {
  await start(page, FILES);
  await open(page, B);
  const a = await open(page, A);

  // While its image is on its way: stopped before any command.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  await expect(view(page)).toHaveCount(1);
  await removePrintView(page, a);
  // Still under way, so its view is its own to remove.
  expect(await outcomes(page)).toEqual(["pending"]);
  await page.evaluate(() => window.rustModel.release());
  expect(await refused(page)).toBe(TAB_CLOSED);
  await expect(view(page)).toHaveCount(0);
  let state = await model(page);
  expect(state.pdfExports).toEqual([]);
  expect(state.exportDialogs).toEqual([]);
  expect(state.prints).toEqual([]);
  expect(OUT in state.files).toBe(false);

  // The same for Print…, which names no document for Rust to refuse.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "print", { id: a, text: TEXT_A });
  await expect(view(page)).toHaveCount(1);
  await removePrintView(page);
  await page.evaluate(() => window.rustModel.release());
  expect(await refused(page)).toBe(TAB_CLOSED);
  await expect(view(page)).toHaveCount(0);
  expect(await prints(page)).toEqual([]);

  // Another tab closing stops nothing.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "print", { id: a, text: TEXT_A });
  await expect(view(page)).toHaveCount(1);
  await removePrintView(page, a + 100);
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page)).toEqual({ dialog: true });
  expect(await viewText(page)).toContain("Original A");
  await removePrintView(page, a);

  // While the save dialog is up: the tab closes, in the App and in Rust.
  await page.evaluate(() => {
    window.rustModel.exportPicks = [];
    window.rustModel.holdExportDialog = true;
  });
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(1);
  await page.getByRole("button", { name: "Close A.md", exact: true }).click();
  await expect(label(page)).toHaveAttribute("title", B);
  await expect
    .poll(async () => (await model(page)).closes.at(-1))
    .toEqual({ openId: a, result: "ok" });
  await removePrintView(page, a);
  const before = await everythingElse(page);
  await page.evaluate(() => window.rustModel.pick());
  expect(await refused(page)).toBe(CLOSED);
  state = await model(page);
  expect(OUT in state.files).toBe(false);
  expect(state.prints).toHaveLength(1);
  await expect(view(page)).toHaveCount(0);
  expect(await everythingElse(page)).toEqual(before);
});

test("a view its tab's close would take away stays while WebView2 prints it, and goes with the reply", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);

  // The App has said the tab closed; Rust hasn't heard yet. The PDF the
  // user asked for is still of the export, never of the app's window.
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(1);
  await page.waitForTimeout(100);
  await removePrintView(page, a);
  await expect(view(page)).toHaveCount(1);
  await page.evaluate(() => window.rustModel.printed());
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  let state = await model(page);
  expect(state.prints[0].view?.text).toContain("Original A");
  expect(state.files[OUT]).toBe(modelPdf(A4_NORMAL, state.prints[0].view?.html ?? ""));
  await expect(view(page)).toHaveCount(0);

  // And with Rust told meanwhile: printed from the view, then refused,
  // writing nothing.
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, "/out/second.pdf");
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(2);
  await page.getByRole("button", { name: "Close A.md", exact: true }).click();
  await expect(label(page)).toHaveAttribute("title", B);
  await removePrintView(page, a);
  await expect(view(page)).toHaveCount(1);
  await page.evaluate(() => window.rustModel.printed());
  expect(await refused(page)).toBe(CLOSED);
  state = await model(page);
  expect(state.prints[1].view?.text).toContain("Original A");
  expect("/out/second.pdf" in state.files).toBe(false);
  await expect(view(page)).toHaveCount(0);

  // A dialog's reply still on its way when its tab closes: the view goes
  // once it is back.
  await page.evaluate(() => (window.rustModel.hold = "print_export"));
  await startPrint(page, "print", { id: b, text: TEXT_B });
  await expect.poll(async () => (await prints(page)).length).toBe(3);
  await removePrintView(page, b);
  await expect(view(page)).toHaveCount(1);
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page)).toEqual({ dialog: true });
  await expect(view(page)).toHaveCount(0);

  // An earlier print's view, its dialog perhaps still up, goes at once
  // when its tab closes, though another export is being made ready.
  await startPrint(page, "print", { id: b, text: TEXT_B });
  expect(await replied(page)).toEqual({ dialog: true });
  await page.keyboard.press("Control+n");
  await expect.poll(async () => (await model(page)).documents.length).toBe(2);
  const untitled = (await model(page)).documents[1].id;
  await page.evaluate(() => (window.rustModel.failNextPrint = "no"));
  await page.route("https://never.test/**", () => new Promise<void>(() => {}));
  await startPrint(page, "print", {
    id: untitled,
    text: "![never](https://never.test/a.png)\n\nUntitled's.\n",
    imageWait: 60_000,
  });
  await expect.poll(() => viewText(page)).toContain("Untitled's.");
  // B's view was replaced as the new one went in; B closing changes
  // nothing, and the new one's own tab closing ends it.
  await removePrintView(page, b);
  expect(await viewText(page)).toContain("Untitled's.");
  expect(await outcomes(page).then((all) => all.at(-1))).toBe("pending");
  await removePrintView(page, untitled);
  await expect(view(page)).toHaveCount(1);
});

test("typing, saving and switching tabs while a PDF is being made lose nothing, and the PDF is of the text it was given", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);
  const line = () => firstLine(page);

  // `export_pdf` on its way.
  await page.evaluate(() => (window.rustModel.defer = "export_pdf"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, "/out/one.pdf");
  await expect(view(page)).toHaveCount(1);
  await typeAtEnd(page, " one");
  await page.evaluate(() => window.rustModel.resume());
  expect(await replied(page)).toMatchObject({ written: { path: "/out/one.pdf" } });

  // The save dialog up, and the tab switched away and back.
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await startPrint(page, "pdf", { id: a, text: "Original A one\n" }, "/out/two.pdf");
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(2);
  await typeAtEnd(page, " two");
  await page.getByRole("tab", { name: "B.md" }).click();
  await expect(label(page)).toHaveAttribute("title", B);
  await typeAtEnd(page, " b");
  await page.getByRole("tab", { name: "A.md" }).click();
  await expect(label(page)).toHaveAttribute("title", A);
  await page.evaluate(() => window.rustModel.pick());
  expect(await replied(page)).toMatchObject({ written: { path: "/out/two.pdf" } });

  // WebView2 printing, and a save meanwhile.
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  await startPrint(page, "pdf", { id: a, text: "Original A one two\n" }, "/out/three.pdf");
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(3);
  await typeAtEnd(page, " three");
  await page.keyboard.press("Control+s");
  const saved = TEXT_A.replace("Original A", "Original A one two three");
  await expect.poll(async () => (await model(page)).files[A]).toBe(saved);
  await page.evaluate(() => {
    window.rustModel.hold = "export_pdf";
    window.rustModel.printed();
  });
  // The reply on its way back.
  await expect.poll(async () => (await model(page)).files["/out/three.pdf"]).toBeDefined();
  await typeAtEnd(page, " four");
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page)).toMatchObject({ written: { path: "/out/three.pdf" } });

  // A dialog's reply on its way back, with the tab switched meanwhile.
  await page.evaluate(() => (window.rustModel.hold = "print_export"));
  await startPrint(page, "print", { id: b, text: "Original B b\n" });
  await expect.poll(async () => (await prints(page)).length).toBe(4);
  await typeAtEnd(page, " five");
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page)).toEqual({ dialog: true });

  // Each print was of the text it was given, never of what was typed
  // since, nor of the tab that happened to be showing.
  const state = await model(page);
  expect(state.prints.map((print) => print.view?.text.split("\n")[0])).toEqual([
    "Original A",
    "Original A one",
    "Original A one two",
    "Original B b",
  ]);
  for (const [at, name] of ["one", "two", "three"].entries())
    expect(state.files[`/out/${name}.pdf`]).toBe(
      modelPdf(A4_NORMAL, state.prints[at].view?.html ?? ""),
    );
  // The tabs have all that was typed: A unsaved since its save, and saved
  // again with no conflict; B as typed.
  await expect(line()).toHaveText("Original A one two three four five");
  await expect(page.locator('.tab[data-active="true"] .tab-modified')).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await model(page)).files[A])
    .toBe(saved.replace("three", "three four five"));
  expect((await model(page)).writes.every((write) => write.result === A)).toBe(true);
  await page.getByRole("tab", { name: "B.md" }).click();
  await expect(line()).toHaveText("Original B b");
  // The view never showed on screen.
  await expect(view(page)).toBeHidden();
});

test("a save dialog left up holds only the next export: the App goes on, and nothing is printed or written until it answers", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await startPrint(page, "pdf", { id: a, text: TEXT_A }, OUT);
  await expect.poll(async () => (await model(page)).exportDialogs.length).toBe(1);

  // The App goes on: typing, a save, another tab closed.
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await model(page)).files[A])
    .toBe(TEXT_A.replace("Original A", "Original A typed"));
  await page.getByRole("button", { name: "Close B.md", exact: true }).click();
  await expect
    .poll(async () => (await model(page)).closes.at(-1))
    .toEqual({ openId: b, result: "ok" });
  await removePrintView(page, b);
  expect(await outcomes(page)).toEqual(["pending"]);
  expect(await prints(page)).toEqual([]);
  expect(OUT in (await model(page)).files).toBe(false);
  expect(await busy(page)).toBe(true);
  await expect(view(page)).toBeHidden();

  // Answered at last: the PDF is of the text the export was given.
  await page.evaluate(() => window.rustModel.pick());
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  expect((await prints(page))[0].view?.text).toBe("Original A\n\n");
  await expect(line(page)).toHaveText("Original A typed");
});

const line = (page: Page) => firstLine(page);

test("the page is titled by an export only while its view is in the page, and has its own title back however the view goes", async ({
  page,
}) => {
  await start(page, FILES);
  const b = await open(page, B);
  const a = await open(page, A);
  const own = await page.title();
  const title = () => page.title();
  const trip = "---\ntitle: Trip notes\n---\n\nOriginal A\n";
  const dialogs = async () => (await model(page)).exportDialogs.length;

  // Its tab closes before Rust is asked: the view, and its title, stay
  // until the flow stops. No save dialog is ever asked, so none is
  // answered.
  await page.evaluate(() => (window.rustModel.hold = "image_file"));
  await startPrint(page, "pdf", { id: a, text: TEXT_A, title: "A" });
  await expect(view(page)).toHaveCount(1);
  expect(await title()).toBe("A");
  await removePrintView(page, a);
  expect(await title()).toBe("A");
  await page.evaluate(() => window.rustModel.release());
  expect(await refused(page)).toBe(TAB_CLOSED);
  expect(await title()).toBe(own);

  // WebView2 fails to print; the save dialog is cancelled.
  await page.evaluate(() => (window.rustModel.failNextPrint = "no printer"));
  await startPrint(page, "pdf", { id: a, text: trip, title: "A" }, OUT);
  await refused(page);
  await expect(view(page)).toHaveCount(0);
  expect(await title()).toBe(own);
  await startPrint(page, "pdf", { id: a, text: trip, title: "A" }, null);
  expect(await replied(page)).toBeNull();
  expect(await title()).toBe(own);

  // Its tab closes while WebView2 prints: the PDF is titled by the export,
  // and the page's own title is back with the reply.
  await page.evaluate(() => (window.rustModel.holdPrint = true));
  const before = await dialogs();
  await startPrint(page, "pdf", { id: a, text: trip, title: "A" }, OUT);
  await expect.poll(dialogs).toBe(before + 1);
  await page.waitForTimeout(100);
  await removePrintView(page, a);
  expect(await title()).toBe("Trip notes");
  await page.evaluate(() => window.rustModel.printed());
  expect(await replied(page)).toMatchObject({ written: { path: OUT } });
  expect((await prints(page)).at(-1)?.view?.title).toBe("Trip notes");
  expect(await title()).toBe(own);

  // A second export while a dialog's reply is on its way is refused, and
  // leaves the first's title; the first's view, and title, stay for its
  // dialog.
  await page.evaluate(() => (window.rustModel.hold = "print_export"));
  const printsBefore = (await prints(page)).length;
  await startPrint(page, "print", { id: a, text: trip, title: "A" });
  await expect.poll(async () => (await prints(page)).length).toBe(printsBefore + 1);
  await startPrint(page, "print", { id: b, text: TEXT_B, title: "B" });
  expect(await refused(page)).toBe(BUSY);
  expect(await title()).toBe("Trip notes");
  await page.evaluate(() => window.rustModel.release());
  expect(await replied(page, -2)).toEqual({ dialog: true });
  expect(await title()).toBe("Trip notes");

  // The next export takes the view over, and titles the page by its own;
  // another tab closing changes nothing, and its own tab closing gives the
  // page its title back.
  await startPrint(page, "print", { id: b, text: TEXT_B, title: "B" });
  expect(await replied(page)).toEqual({ dialog: true });
  expect(await title()).toBe("B");
  await removePrintView(page, a);
  expect(await title()).toBe("B");
  await removePrintView(page, b);
  await expect(view(page)).toHaveCount(0);
  expect(await title()).toBe(own);
  expect((await prints(page)).slice(-2).map((print) => print.view?.title)).toEqual([
    "Trip notes",
    "B",
  ]);
});
