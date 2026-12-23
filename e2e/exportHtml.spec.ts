import { expect, type Page, test } from "@playwright/test";
import type * as Files from "../src/files.ts";
import { FIRST_BLOCK } from "./engine.ts";
import { installRecent, recentModel } from "./recentModel.ts";
import { CLOSED, dataUri, installRust, NO_FOLDER, rust } from "./rust.ts";

// HTML export's Rust half (src-tauri/src/export.rs), as the webview meets
// it: `exportHtml` (src/files.ts), called in the real App's page, with
// Tauri's IPC replaced by the model of the Rust commands (e2e/rust.ts). The
// specs call `exportHtml` themselves, with HTML standing in for the
// renderer's, so the contract is checked apart from the Export menu
// (e2e/exportApp.spec.ts). What Rust itself does with real files, links and
// permissions is `cargo test`'s (export.rs, in_place.rs); here it is the
// contract: the arguments, the dialog, the reply, the refusals, and that an
// export changes nothing else, whatever else the App is doing meanwhile.

const A = "/notes/A.md";
const B = "/notes/B.md";
const OUT = "/out/A.html";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>café &amp;</text></svg>\n';

/** A's images, and the files around them. */
const FILES = {
  [A]: "Original A\n\n![pic](pic.png) ![far](../far/linked.png) ![big](big.png)\n",
  [B]: "Original B\n",
  "/notes/pic.png": "PNG é\u0000ÿ bytes",
  "/notes/img/photo two.JPG": "JPEG bytes",
  "/notes/anim.gif": "GIF89a",
  "/notes/pic.webp": "RIFF WEBP",
  "/notes/drawing.svg": SVG,
  // Over the limit the first spec sets.
  "/notes/big.png": "x".repeat(101),
  "/notes/.assets/hidden.png": "hidden",
  "/notes/notes.txt": "not an image",
  "/far/linked.png": "linked, outside the folder",
  "/far/unlinked.png": "not linked, outside the folder",
  "/other/pic.png": "the other folder's pic",
};

/** An export's outcome, as the page saw it. */
type Outcome =
  | "pending"
  | { reply: Files.ExportedHtml | null }
  | { error: string };

declare global {
  interface Window {
    exportOutcomes?: Outcome[];
  }
}

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function start(page: Page, files: Record<string, string> = FILES) {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await installRust(page, { ...files });
  await installRecent(page);
  await page.goto("/");
  await expect(page.locator(".tab-strip").getByRole("button", { name: "New tab" })).toBeVisible();
}

const label = (page: Page) => page.locator(".title-name");
const firstLine = (page: Page) => page.locator(FIRST_BLOCK).first();

/** Open `path` in a tab, from the open dialog: its document's id. */
async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
  const model = await rust(page);
  const id = model.documents.find((doc) => doc.path === path)?.id;
  if (id === undefined) throw new Error(`${path} isn't open`);
  return id;
}

async function typeAtEnd(page: Page, text: string) {
  await firstLine(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/**
 * Call `exportHtml` in the page, and don't wait for it: its outcome is
 * `outcomes()`'s next entry, `pending` until it settles.
 */
async function exportHtml(
  page: Page,
  id: number,
  chunks: string[],
  images: string[],
  pick?: string | null,
) {
  await page.evaluate(
    async ({ url, id, chunks, images, pick }) => {
      const files = (await import(/* @vite-ignore */ url)) as typeof Files;
      if (pick !== undefined) window.rustModel.exportPicks.push(pick);
      const outcomes = (window.exportOutcomes ??= []);
      const at = outcomes.length;
      outcomes.push("pending");
      void files.exportHtml(id, chunks, images).then(
        (reply) => (outcomes[at] = { reply }),
        (error: unknown) => (outcomes[at] = { error: String(error) }),
      );
    },
    { url: "/src/files.ts", id, chunks, images, pick },
  );
}

const outcomes = (page: Page) =>
  page.evaluate(() => window.exportOutcomes ?? []);

/** The last export's outcome, once it has settled. */
async function settled(page: Page) {
  await expect
    .poll(async () => (await outcomes(page)).at(-1))
    .not.toBe("pending");
  const outcome = (await outcomes(page)).at(-1);
  if (outcome === undefined || outcome === "pending")
    throw new Error("no export has settled");
  return outcome;
}

/** The export's reply: fails if it was refused. */
async function exported(page: Page) {
  const outcome = await settled(page);
  if ("error" in outcome) throw new Error(outcome.error);
  return outcome.reply;
}

/** Why the export was refused: fails if it wasn't. */
async function refused(page: Page) {
  const outcome = await settled(page);
  if (!("error" in outcome))
    throw new Error(`not refused: ${JSON.stringify(outcome.reply)}`);
  return outcome.error;
}

/**
 * Everything of Rust's that an export must leave as it was: the documents,
 * the tabs, the title, the session, the kept copies, the closed tabs, the
 * saves, the recent files, and every file but `except`.
 */
async function everythingElse(page: Page, except: string[] = []) {
  const model = await rust(page);
  const files = { ...model.files };
  for (const path of except) delete files[path];
  return {
    documents: model.documents,
    tabs: model.tabs,
    active: model.active,
    title: model.title,
    session: model.session,
    kept: model.kept,
    keeping: model.keeping,
    closedTabs: model.closedTabs,
    writes: model.writes,
    reports: model.reports,
    recent: (await recentModel(page)).paths,
    files,
  };
}

test("an export writes the chunks with the document's images inside, and changes nothing else", async ({
  page,
}) => {
  await start(page);
  const b = await open(page, B);
  const a = await open(page, A);
  // Unsaved changes, kept as they were typed.
  await typeAtEnd(page, " typed");
  await expect.poll(async () => (await rust(page)).kept.length).toBe(1);
  await page.evaluate(() => (window.rustModel.imageLimit = 100));
  const before = await everythingElse(page);

  const sources = [
    "pic.png",
    "img/photo%20two.JPG",
    "anim.gif",
    "pic.webp",
    "drawing.svg",
    "../far/linked.png",
    // Left as written, each for its own reason.
    "../far/unlinked.png",
    ".assets/hidden.png",
    "missing.png",
    "notes.txt",
    "big.png",
    'a"b&c<d>\'e.png',
    // Shown twice: in twice, and named once if left.
    "pic.png",
    "missing.png",
  ];
  const chunks = [
    '<!doctype html>\r\n<p>café &amp; "quoted"</p><img src="',
    ...sources.slice(1).map(() => '" alt=""><img src="'),
    '">\n',
  ];
  await exportHtml(page, a, chunks, sources, OUT);
  const reply = await exported(page);

  const put = [
    dataUri("image/png", FILES["/notes/pic.png"]),
    dataUri("image/jpeg", FILES["/notes/img/photo two.JPG"]),
    dataUri("image/gif", FILES["/notes/anim.gif"]),
    dataUri("image/webp", FILES["/notes/pic.webp"]),
    dataUri("image/svg+xml", SVG),
    dataUri("image/png", FILES["/far/linked.png"]),
    "../far/unlinked.png",
    ".assets/hidden.png",
    "missing.png",
    "notes.txt",
    "big.png",
    "a&quot;b&amp;c&lt;d&gt;&#39;e.png",
    dataUri("image/png", FILES["/notes/pic.png"]),
    "missing.png",
  ];
  const html = chunks.map((chunk, at) => chunk + (put[at] ?? "")).join("");
  const model = await rust(page);
  expect(model.files[OUT]).toBe(html);
  expect(reply).toMatchObject({
    path: OUT,
    bytes: Buffer.byteLength(html),
    embedded: 7,
  });
  expect(reply?.left.map((left) => left.source)).toEqual(sources.slice(6, 12));
  const whys = reply?.left.map((left) => left.why) ?? [];
  expect(whys[0]).toContain("outside the document's folder");
  expect(whys[1]).toContain("hidden, by its name or a folder's");
  expect(whys[2]).toContain("missing.png: No such file");
  expect(whys[3]).toContain("/notes/notes.txt: not an image file");
  expect(whys[4]).toContain("/notes/big.png: over 0 MB");
  expect(whys[5]).toContain("No such file");
  // The dialog: the document's name with .html, in its folder.
  expect(model.exportDialogs).toEqual([
    {
      name: "A.html",
      folder: "/notes",
      filter: "HTML",
      extensions: ["html", "htm"],
    },
  ]);
  expect(model.exports).toEqual([{ openId: a, images: sources, result: OUT }]);

  // Nothing else changed: the tab is still unsaved, its text kept, and
  // the exported file is neither open nor a recent file.
  expect(await everythingElse(page, [OUT])).toEqual(before);
  expect(model.documents.map((doc) => doc.id)).toEqual([b, a]);
  await expect(label(page)).toHaveAttribute("title", A);
  await expect(
    page.locator('.tab[data-active="true"] .tab-modified'),
  ).toBeVisible();

  // Save still writes, with no conflict.
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await rust(page)).files[A])
    .toBe(FILES[A].replace("Original A", "Original A typed"));
  expect((await rust(page)).writes.at(-1)?.result).toBe(A);
  expect((await rust(page)).files[OUT]).toBe(html);
});

test("cancelling the dialog replies null, and an untitled document's images are all left", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  const before = await everythingElse(page);
  // No pick: the dialog was cancelled.
  await exportHtml(page, a, ["<p>text</p>"], []);
  expect(await exported(page)).toBeNull();
  await exportHtml(page, a, ["<p>text</p>"], [], null);
  expect(await exported(page)).toBeNull();
  expect(await everythingElse(page)).toEqual(before);
  expect((await rust(page)).exports.map((e) => e.result)).toEqual([
    "cancelled",
    "cancelled",
  ]);

  await page.keyboard.press("Control+n");
  await expect(label(page)).toHaveAttribute("title", "Untitled");
  const untitled = (await rust(page)).documents.at(-1)?.id ?? 0;
  await exportHtml(
    page,
    untitled,
    ['<img src="', '"><img src="', '">'],
    ["pic.png", "/notes/pic.png"],
    "/out/Untitled.html",
  );
  const html = '<img src="pic.png"><img src="/notes/pic.png">';
  expect(await exported(page)).toEqual({
    path: "/out/Untitled.html",
    bytes: html.length,
    embedded: 0,
    left: [
      { source: "pic.png", why: NO_FOLDER },
      { source: "/notes/pic.png", why: NO_FOLDER },
    ],
  });
  const model = await rust(page);
  expect(model.files["/out/Untitled.html"]).toBe(html);
  // The dialog's own folder.
  expect(model.exportDialogs.at(-1)).toMatchObject({
    name: "Untitled.html",
    folder: null,
  });
});

test("an export is refused, writing nothing: counts that don't fit, a file a tab has open, a write that fails", async ({
  page,
}) => {
  await start(page, { ...FILES, [OUT]: "the old export" });
  const b = await open(page, B);
  const a = await open(page, A);
  const before = await everythingElse(page);

  // Before the dialog: nothing is asked.
  const unfit: [string[], string[]][] = [
    [[], []],
    [["a", "b"], []],
    [["a"], ["pic.png"]],
  ];
  for (const [chunks, images] of unfit) {
    await exportHtml(page, a, chunks, images, OUT);
    expect(await refused(page)).toContain(
      "there must be exactly one more piece than images, so nothing was written",
    );
    await page.evaluate(() => (window.rustModel.exportPicks = []));
  }
  expect((await rust(page)).exportDialogs).toEqual([]);

  await exportHtml(page, a, ["<p>A</p>"], [], B);
  expect(await refused(page)).toBe(
    `${B} is open in another tab, so nothing was written: an export never replaces a file that is open in a tab. Close that tab first, or export under another name`,
  );
  await exportHtml(page, a, ["<p>A</p>"], [], A);
  expect(await refused(page)).toBe(
    `${A} is this document's own file, so nothing was written: an export never replaces a file that is open in a tab. Export under another name`,
  );
  await exportHtml(page, b, ["<p>B</p>"], [], A);
  expect(await refused(page)).toContain(`${A} is open in another tab`);

  // A failed write leaves the file that was to be replaced as it was.
  await page.evaluate(
    () => (window.rustModel.failNextExport = "No space left on device (os error 28)"),
  );
  await exportHtml(page, a, ["<p>A</p>"], [], OUT);
  expect(await refused(page)).toBe(
    `${OUT}: No space left on device (os error 28); the file was left as it was`,
  );
  // A call Tauri refuses before Rust sees it.
  await page.evaluate(() => (window.rustModel.reject = "export_html"));
  await exportHtml(page, a, ["<p>A</p>"], [], OUT);
  expect(await refused(page)).toContain("export_html was refused");
  await page.evaluate(() => (window.rustModel.exportPicks = []));

  expect(await everythingElse(page)).toEqual(before);
  expect((await rust(page)).files[OUT]).toBe("the old export");

  // The same export, once nothing is in its way: the file is replaced.
  await exportHtml(page, a, ["<p>A</p>"], [], OUT);
  expect(await exported(page)).toMatchObject({ path: OUT, bytes: 8 });
  expect((await rust(page)).files[OUT]).toBe("<p>A</p>");
});

// The orders an export can meet the rest of the App in: the call on its
// way (`defer`), the dialog up (`holdExportDialog`), and the reply on its
// way back (`hold`).

test("a document closed while the export's dialog is up exports nothing", async ({
  page,
}) => {
  await start(page);
  await open(page, B);
  const a = await open(page, A);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportHtml(page, a, ['<img src="', '">'], ["pic.png"], OUT);
  await expect
    .poll(async () => (await rust(page)).exportDialogs.length)
    .toBe(1);
  await page.getByRole("button", { name: "Close A.md", exact: true }).click();
  await expect(label(page)).toHaveAttribute("title", B);
  await expect
    .poll(async () => (await rust(page)).closes.at(-1))
    .toEqual({ openId: a, result: "ok" });
  const before = await everythingElse(page);

  await page.evaluate(() => window.rustModel.pick());
  expect(await refused(page)).toBe(CLOSED);
  const model = await rust(page);
  expect(OUT in model.files).toBe(false);
  expect(await everythingElse(page)).toEqual(before);

  // And one closed while the call was still on its way.
  const b = model.documents[0].id;
  await page.evaluate(() => (window.rustModel.defer = "export_html"));
  await exportHtml(page, b, ["<p>B</p>"], [], OUT);
  await page.getByRole("button", { name: "Close B.md", exact: true }).click();
  await expect.poll(async () => (await rust(page)).documents).toEqual([]);
  await page.evaluate(() => window.rustModel.resume());
  expect(await refused(page)).toBe(CLOSED);
  expect(OUT in (await rust(page)).files).toBe(false);
  // No dialog was shown for it.
  expect((await rust(page)).exportDialogs.length).toBe(1);
});

test("a file that a tab opens while the export's dialog is up isn't written over", async ({
  page,
}) => {
  await start(page, { ...FILES, [OUT]: "a file of the user's\n" });
  const a = await open(page, A);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportHtml(page, a, ["<p>A</p>"], [], OUT);
  await expect
    .poll(async () => (await rust(page)).exportDialogs.length)
    .toBe(1);
  // A second launch of the app hands the same file over, and it opens in a
  // tab, while the dialog is still up.
  await page.evaluate((out) => window.rustModel.launch(out), OUT);
  await expect(label(page)).toHaveAttribute("title", OUT);
  const before = await everythingElse(page);

  await page.evaluate(() => window.rustModel.pick());
  expect(await refused(page)).toContain(`${OUT} is open in another tab`);
  expect(await everythingElse(page)).toEqual(before);
  expect((await rust(page)).files[OUT]).toBe("a file of the user's\n");

  // That tab's Save still writes its own text, with no conflict.
  await typeAtEnd(page, " typed");
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await rust(page)).files[OUT])
    .toBe("a file of the user's typed\n");
});

test("images are resolved for the document as it is when the dialog answers", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportHtml(
    page,
    a,
    ['<img src="', '"><img src="', '">'],
    ["pic.png", "../far/linked.png"],
    OUT,
  );
  await expect
    .poll(async () => (await rust(page)).exportDialogs.length)
    .toBe(1);
  // Saved as a file in another folder meanwhile, where pic.png is another
  // image, and the linked one isn't linked from the text saved.
  await firstLine(page).click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Moved, with no images\n");
  await page.evaluate(() => window.rustModel.savePicks.push("/other/A.md"));
  await page.keyboard.press("Control+Shift+s");
  await expect(label(page)).toHaveAttribute("title", "/other/A.md");

  await page.evaluate(() => window.rustModel.pick());
  const reply = await exported(page);
  expect(reply).toMatchObject({ path: OUT, embedded: 1 });
  expect(reply?.left.map((left) => left.source)).toEqual(["../far/linked.png"]);
  expect((await rust(page)).files[OUT]).toBe(
    `<img src="${dataUri("image/png", FILES["/other/pic.png"])}"><img src="../far/linked.png">`,
  );
});

test("typing while an export is on its way, its dialog is up or its reply is held loses nothing", async ({
  page,
}) => {
  await start(page);
  const a = await open(page, A);

  // The call on its way.
  await page.evaluate(() => (window.rustModel.defer = "export_html"));
  await exportHtml(page, a, ["<p>one</p>"], [], "/out/one.html");
  await typeAtEnd(page, " one");
  await page.evaluate(() => window.rustModel.resume());
  expect(await exported(page)).toMatchObject({ path: "/out/one.html" });

  // The dialog up.
  await page.evaluate(() => (window.rustModel.holdExportDialog = true));
  await exportHtml(page, a, ["<p>two</p>"], [], "/out/two.html");
  await expect
    .poll(async () => (await rust(page)).exportDialogs.length)
    .toBe(2);
  await typeAtEnd(page, " two");
  await page.evaluate(() => window.rustModel.pick());
  expect(await exported(page)).toMatchObject({ path: "/out/two.html" });

  // The reply on its way back, and a save meanwhile.
  await page.evaluate(() => (window.rustModel.hold = "export_html"));
  await exportHtml(page, a, ["<p>three</p>"], [], "/out/three.html");
  await expect
    .poll(async () => (await rust(page)).exports.length)
    .toBe(3);
  await typeAtEnd(page, " three");
  await page.keyboard.press("Control+s");
  const saved = FILES[A].replace("Original A", "Original A one two three");
  await expect.poll(async () => (await rust(page)).files[A]).toBe(saved);
  await typeAtEnd(page, " four");
  await page.evaluate(() => window.rustModel.release());
  expect(await exported(page)).toMatchObject({ path: "/out/three.html" });

  // Every export wrote what it was given, the tab has all that was typed,
  // unsaved since the save, and saves it with no conflict.
  const model = await rust(page);
  expect(model.files["/out/one.html"]).toBe("<p>one</p>");
  expect(model.files["/out/two.html"]).toBe("<p>two</p>");
  expect(model.files["/out/three.html"]).toBe("<p>three</p>");
  await expect(firstLine(page)).toHaveText("Original A one two three four");
  await expect(
    page.locator('.tab[data-active="true"] .tab-modified'),
  ).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await rust(page)).files[A])
    .toBe(saved.replace("three", "three four"));
  expect(
    (await rust(page)).writes.every((write) => write.result === A),
  ).toBe(true);
});
