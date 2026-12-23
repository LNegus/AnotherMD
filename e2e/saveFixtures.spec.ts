import { expect, type Page, test } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EDITOR_CONTENT } from "./engine.ts";
import { installRust, type ModelOffer, rust } from "./rust.ts";
import { expectSaved } from "./saved.ts";

// The save test cases (src-tauri/tests/fixtures/save/README.md), the
// editor's side, in the real App with Tauri's IPC replaced by the model of
// the Rust commands (e2e/rust.ts): the round trip through
// CodeMirror (C1 to C3, C6 to C9), the text kept after a failed save (S2,
// S12), the questions Save asks when the file changed or went away on disk
// (S10, S11), and the offer to restore a recovery copy (S13, S14). Rust's
// side of every case, on real files, is src-tauri/src/save_fixtures.rs.

const ROOT = resolve(import.meta.dirname, "..");
const CONTENT = join(ROOT, "src-tauri/tests/fixtures/save/content");
const CORPUS = join(ROOT, "bench/corpus");

/** Strict UTF-8 with the BOM kept, as Rust's open_path decodes. */
const decode = (bytes: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

let errors: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const label = (page: Page) => page.locator(".title-name");
const status = (page: Page) => page.getByRole("status");
const marker = (page: Page) =>
  page.locator('.tab[data-active="true"] .tab-modified');
/** The tab strip's button `name`: not the window with no file open's. */
const button = (page: Page, name: string) =>
  page.locator(".tab-strip").getByRole("button", { name, exact: true });
const prompt = (page: Page) => page.getByRole("dialog");
/** One of the prompt's answers. */
const choice = (page: Page, name: string) =>
  prompt(page).getByRole("button", { name, exact: true });

/** Load the App with `files` on the model's disk and `offers` left over. */
async function start(
  page: Page,
  files: Record<string, string>,
  offers: ModelOffer[] = [],
) {
  await installRust(page, files, offers);
  await page.goto("/");
  await expect(button(page, "New tab")).toBeVisible();
}

async function open(page: Page, path: string) {
  await page.evaluate((path) => window.rustModel.openPicks.push(path), path);
  await page.keyboard.press("Control+o");
  await expect(label(page)).toHaveAttribute("title", path);
}

/** Wait until the model has had `n` writes, and return the last. */
async function nthWrite(page: Page, n: number) {
  await page.waitForFunction((n) => window.rustModel.writes.length >= n, n);
  const { writes } = await rust(page);
  expect(writes).toHaveLength(n);
  return writes[n - 1];
}

/**
 * Type `text` at the end of the document. Focused rather than clicked, so
 * no live-preview widget (a task's checkbox, say) is clicked on the way.
 */
async function typeAtEnd(page: Page, text: string) {
  await page.locator(EDITOR_CONTENT).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

test("C1 to C3 and C6 to C9: saved unedited, a file is its own bytes; edited, only the edit changes them", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const corpus = (await readdir(CORPUS)).filter((n) => n.endsWith(".md"));
  expect(corpus).toHaveLength(19);
  // C8's 250-byte name. The repository keeps that file as long-name.md:
  // so long a path breaks a git checkout on Windows (the fixtures' README).
  const longName = `long-${"n".repeat(242)}.md`;
  expect(new TextEncoder().encode(longName).length).toBe(250);
  // C3's edited save is e2e/codemirror.spec.ts's (its line breaks become
  // the file's most common kind), so only its unedited save is checked.
  const cases = [
    { name: "utf8-bom.md", dir: CONTENT, edit: true },
    { name: "empty.md", dir: CONTENT, edit: true },
    { name: "mixed-line-endings.md", dir: CONTENT, edit: false },
    { name: "long-line.md", dir: CONTENT, edit: true },
    { name: "nul-byte.md", dir: CONTENT, edit: true },
    { name: "name with spaces.md", dir: CONTENT, edit: true },
    { name: "ünïcødé 名前.md", dir: CONTENT, edit: true },
    { name: longName, dir: CONTENT, edit: true },
    ...corpus.sort().map((name) => ({ name, dir: CORPUS, edit: true })),
  ];
  const files: Record<string, string> = {};
  for (const { name, dir } of cases)
    files[`/fake/${name}`] = decode(
      await readFile(join(dir, name === longName ? "long-name.md" : name)),
    );
  expect(files["/fake/utf8-bom.md"].startsWith("﻿")).toBe(true);
  expect(files["/fake/16-crlf.md"]).toContain("\r\n");
  await start(page, files);

  let writes = 0;
  for (const { name, edit } of cases) {
    const path = `/fake/${name}`;
    const original = files[path];
    await test.step(name, async () => {
      await open(page, path);
      expect((await rust(page)).title).toBe(`${name} — AnotherMD`);
      await page.keyboard.press("Control+s");
      const unedited = await nthWrite(page, ++writes);
      expect(unedited.result).toBe(path);
      expect(unedited.contents === original, `${name}, unedited`).toBe(true);
      await expectSaved(status(page), bytes(original));
      if (!edit) return;
      await typeAtEnd(page, "X");
      await expect(marker(page)).toBeVisible();
      await page.keyboard.press("Control+s");
      const edited = await nthWrite(page, ++writes);
      expect(edited.contents === `${original}X`, `${name}, edited`).toBe(true);
      await expect(marker(page)).toBeHidden();
    });
  }
});

test("S2 and S12: a save that fails keeps the text in the editor, unsaved, and the next save writes it", async ({
  page,
}) => {
  const path = "/fake/read-only.md";
  await start(page, { [path]: "# Read-only\n" });
  await open(page, path);
  await typeAtEnd(page, "typed");
  const refusal =
    "the file can't be written (Permission denied (os error 13)); nothing was written";
  await page.evaluate((r) => (window.rustModel.failNextWrite = r), refusal);
  await page.keyboard.press("Control+s");
  await expect(status(page)).toHaveText(`Save failed: ${path}: ${refusal}`);
  await expect(marker(page)).toBeVisible();
  expect((await rust(page)).files[path]).toBe("# Read-only\n");
  expect((await rust(page)).title).toBe("• read-only.md — AnotherMD");

  await page.keyboard.press("Control+s");
  expect((await nthWrite(page, 2)).contents).toBe("# Read-only\ntyped");
  await expect(marker(page)).toBeHidden();
});

test("S10: a file changed on disk since it was opened is asked about, Cancel leaves it, Overwrite writes over it", async ({
  page,
}) => {
  const path = "/fake/plain.md";
  await start(page, { [path]: "# Plain file\n\nOriginal text.\n" });
  await open(page, path);
  await typeAtEnd(page, "mine");
  await page.evaluate(
    (path) => (window.rustModel.files[path] = "# Changed outside\n"),
    path,
  );

  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toBeVisible();
  // The file first, its name and then its folder, with its whole path as
  // the tooltip; then the question. Both name the dialog.
  await expect(prompt(page).locator(".prompt-file-name")).toHaveText("plain.md");
  await expect(prompt(page).locator(".prompt-file-folder")).toHaveText("/fake");
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", path);
  await expect(prompt(page)).toHaveAccessibleName(
    "plain.md, in /fake This file has changed on disk since it was opened or last saved. Overwrite it with this document? The changes made on disk will be lost.",
  );
  await expect(prompt(page).getByRole("button")).toHaveText([
    "Overwrite",
    "Cancel",
  ]);
  // Cancel has the focus, so Enter can't overwrite by accident.
  await expect(choice(page, "Cancel")).toBeFocused();
  // The prompt is modal: no other save starts meanwhile.
  await page.keyboard.press("Control+s");
  await choice(page, "Cancel").click();
  await expect(prompt(page)).toBeHidden();
  await expect(status(page)).toHaveText(
    "Save cancelled: the file changed on disk, and nothing was written",
  );
  await expect(marker(page)).toBeVisible();
  let model = await rust(page);
  expect(model.files[path]).toBe("# Changed outside\n");
  expect(model.writes.map((w) => w.result)).toEqual(["changed"]);

  // Asked again, and Escape cancels too.
  await page.keyboard.press("Control+s");
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toBeHidden();
  expect((await rust(page)).files[path]).toBe("# Changed outside\n");

  await page.keyboard.press("Control+s");
  await choice(page, "Overwrite").click();
  await expectSaved(status(page), null);
  await expect(marker(page)).toBeHidden();
  model = await rust(page);
  expect(model.files[path]).toBe("# Plain file\n\nOriginal text.\nmine");
  expect(model.writes.map(({ overwrite, result }) => [overwrite, result])).toEqual([
    [false, "changed"],
    [false, "changed"],
    [false, "changed"],
    [true, path],
  ]);
  expect(model.title).toBe("plain.md — AnotherMD");
});

test("S11: a file deleted since it was opened is asked about: Cancel, Save As, or Save anyway", async ({
  page,
}) => {
  const path = "/fake/plain.md";
  const elsewhere = "/fake/elsewhere.md";
  await start(page, { [path]: "# Plain file\n" });
  await open(page, path);
  await typeAtEnd(page, "mine");
  await page.evaluate((path) => delete window.rustModel.files[path], path);

  const ask = async () => {
    await page.keyboard.press("Control+s");
    await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", path);
    await expect(prompt(page)).toContainText(
      "This file is no longer on disk: it was moved or deleted after it was opened or last saved.",
    );
    await expect(prompt(page).getByRole("button")).toHaveText([
      "Save anyway",
      "Save As…",
      "Cancel",
    ]);
    await expect(choice(page, "Cancel")).toBeFocused();
  };
  await ask();
  await choice(page, "Cancel").click();
  await expect(status(page)).toHaveText(
    "Save cancelled: the file is no longer on disk, and nothing was written",
  );
  await expect(marker(page)).toBeVisible();
  expect(path in (await rust(page)).files).toBe(false);

  // Save As…, then the dialog's pick.
  await ask();
  await page.evaluate(
    (path) => window.rustModel.savePicks.push(path),
    elsewhere,
  );
  await choice(page, "Save As…").click();
  await expect(label(page)).toHaveAttribute("title", elsewhere);
  await expect(marker(page)).toBeHidden();
  let model = await rust(page);
  expect(model.files[elsewhere]).toBe("# Plain file\nmine");
  expect(path in model.files).toBe(false);

  // Save anyway, from a fresh open.
  await page.evaluate((path) => (window.rustModel.files[path] = "x"), path);
  await open(page, path);
  await typeAtEnd(page, "again");
  await page.evaluate((path) => delete window.rustModel.files[path], path);
  await ask();
  await choice(page, "Save anyway").click();
  await expect(marker(page)).toBeHidden();
  model = await rust(page);
  expect(model.files[path]).toBe("xagain");
  expect(model.writes.at(-1)).toMatchObject({ overwrite: true, result: path });
});

const SAVED_AT = Date.UTC(2026, 10, 9, 23, 42, 7);

test("S13: as the app starts, a recovery copy is offered with its file and time; Restore puts it back and opens it", async ({
  page,
}) => {
  const path = "/fake/a.md";
  await start(page, { [path]: "BBBBpart-written" }, [
    { id: 7, path, savedAt: SAVED_AT, contents: "AAAA before the save\n" },
  ]);
  const when = await page.evaluate((ms) => new Date(ms).toLocaleString(), SAVED_AT);
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", path);
  await expect(prompt(page).locator(".prompt-file-name")).toHaveText("a.md");
  await expect(prompt(page)).toContainText(
    `AnotherMD stopped part-way through saving this file, on ${when}, so it may hold only part of that save.`,
  );
  await expect(prompt(page).getByRole("button")).toHaveText([
    "Restore",
    "Delete the copy",
    "Not now",
  ]);
  await expect(choice(page, "Not now")).toBeFocused();
  await choice(page, "Restore").click();
  await expect(prompt(page)).toBeHidden();
  await expect(label(page)).toHaveAttribute("title", path);
  await expect(page.locator(EDITOR_CONTENT)).toContainText("AAAA before the save");
  const model = await rust(page);
  expect(model.files[path]).toBe("AAAA before the save\n");
  expect(model.resolutions).toEqual([{ offer: 7, restore: true, result: path }]);
  expect(model.title).toBe("a.md — AnotherMD");
  // It is the open document, and saves as one.
  await typeAtEnd(page, "!");
  await page.keyboard.press("Control+s");
  expect((await nthWrite(page, 1)).contents).toBe("AAAA before the save\n!");
});

test("S13: Not now leaves the copy, offered again when its file is opened; Delete the copy removes it", async ({
  page,
}) => {
  const a = "/fake/a.md";
  const b = "/fake/b.md";
  await start(page, { [a]: "a now", [b]: "b now" }, [
    { id: 1, path: a, savedAt: SAVED_AT, contents: "a before" },
    { id: 2, path: b, savedAt: SAVED_AT + 1000, contents: "b before" },
  ]);
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", a);
  await choice(page, "Not now").click();
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", b);
  await choice(page, "Delete the copy").click();
  await expect(prompt(page)).toBeHidden();
  await expect(status(page)).toHaveText(`Deleted the recovery copy of ${b}`);
  await expect(page.getByRole("heading", { name: "No file open" })).toBeVisible();

  // Opening a: offered again, over the file as it is now.
  await page.evaluate((path) => window.rustModel.openPicks.push(path), a);
  await page.keyboard.press("Control+o");
  await expect(prompt(page).locator(".prompt-file")).toHaveAttribute("title", a);
  await expect(label(page)).toHaveAttribute("title", a);
  await expect(page.locator(EDITOR_CONTENT)).toContainText("a now");
  await choice(page, "Restore").click();
  await expect(prompt(page)).toBeHidden();
  await expect(page.locator(EDITOR_CONTENT)).toContainText("a before");
  const model = await rust(page);
  // a was shown when Restore was answered: Rust restored nothing over it
  // so the App closed it, and answered again.
  expect(model.resolutions).toEqual([
    { offer: 2, restore: false, result: "removed" },
    { offer: 1, restore: true, result: "alreadyOpen 1" },
    { offer: 1, restore: true, result: a },
  ]);
  expect(model.documents.map(({ id, path }) => ({ id, path }))).toEqual([
    { id: 2, path: a },
  ]);
  expect(model.files).toEqual({ [a]: "a before", [b]: "b now" });
  expect(model.offers).toEqual([]);
});

test("S14: with no recovery copy left to offer, nothing is asked", async ({
  page,
}) => {
  await start(page, { "/fake/a.md": "a" });
  // Asked once as the App starts, even with StrictMode's second effect run.
  await page.waitForFunction(() => window.rustModel.recoveryChecks > 0);
  await open(page, "/fake/a.md");
  await expect(prompt(page)).toBeHidden();
  const model = await rust(page);
  expect(model.recoveryChecks).toBe(1);
  expect(model.resolutions).toEqual([]);
});
