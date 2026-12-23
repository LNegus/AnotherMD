import { expect, test } from "@playwright/test";
import { choose } from "./menus.ts";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  deleteAfterFirstLine,
  gate,
  images,
  openScoped,
  save,
  ScopedRust,
  settled,
  typeAfterIntro,
  undoDelete,
} from "./appImageModel.ts";
import { expectSaved } from "./saved.ts";

// Images in the real App (src/App.tsx, src/images.ts) with the CodeMirror
// engine, and Tauri's IPC and asset protocol replaced by a model of Rust's
// image rules (e2e/appImageModel.ts).
//
// Rust grants an image the document links to, as Rust has the document: as
// `open_file` read it, or `save_file` last wrote it. It grants any other
// only if it is in the document's folder or below it, and isn't hidden
// (src-tauri/src/images.rs, "Images"); appFolderImages.spec.ts checks that
// side. So two things on this side have to hold:
// - The source the editor asks `image_file` for is the very string Rust
//   finds in the document. e2e/image-sources.md has an image of each kind,
//   and e2e/image-sources.txt the sources in it. This checks the editor
//   asks for exactly those; images.rs's tests check Rust finds exactly
//   those.
// - An image outside the document's folder, typed since the last save,
//   which Rust refuses, loads once the document is saved: App asks the
//   editor to ask again (Editor.retryImages()).

const ROOT = resolve(import.meta.dirname, "..");
const SOURCES_DOC = readFileSync(join(ROOT, "e2e", "image-sources.md"), "utf8");
const SOURCES = readFileSync(join(ROOT, "e2e", "image-sources.txt"), "utf8")
  .split("\n")
  .filter((line) => line !== "");

test("the editor asks Rust for exactly the image sources Rust finds in the document (e2e/image-sources.md)", async ({
  page,
}) => {
  const rust = new ScopedRust(SOURCES_DOC);
  const { errors } = await openScoped(page, rust);
  await settled(page);
  expect([...rust.asked].sort()).toEqual([...SOURCES].sort());
  expect(errors).toEqual([]);
});

test("an image outside the document's folder, typed since the last save, is drawn broken until the document is saved, then loads; images already loaded aren't asked for again", async ({
  page,
}) => {
  const rust = new ScopedRust("Intro\n\n![old](old.png)\n", [
    "/fake/old.png",
    "/new.png",
  ]);
  const { errors } = await openScoped(page, rust);
  await settled(page);
  expect(await images(page)).toEqual(["loaded: old"]);

  // A new image on a line of its own: Rust's copy doesn't link to it yet,
  // and it isn't in the document's folder.
  await typeAfterIntro(page, "![new](../new.png)");
  await settled(page);
  expect(await images(page)).toEqual(["broken: new", "loaded: old"]);
  expect(rust.asked).toEqual(["old.png", "../new.png"]);
  expect(rust.served).toEqual(["200 /fake/old.png"]);

  const saved = "Intro\n\n![new](../new.png)\n\n![old](old.png)\n";
  await save(page, saved.length);
  expect(rust.saves).toEqual([saved]);
  await expect
    .poll(() => images(page))
    .toEqual(["loaded: new", "loaded: old"]);
  expect(rust.asked).toEqual(["old.png", "../new.png", "../new.png"]);
  expect(errors).toEqual([]);
});

// A save also takes images out of what Rust serves: those the saved
// document no longer links to (OpenFile::saved in document.rs). So a URL
// the editor got before a save may fail after it, and an image removed,
// saved, then put back needs `image_file` again. The two tests below hold
// responses back to check the order of events: an asset response, as for a
// request that reaches Rust while a save holds the lock, or a load the
// browser hasn't finished; and a save's response, after Rust has applied
// it. Their image is outside the document's folder, so only the linked rule
// grants it.

const DOC = "Intro\n\n![old](../old.png)\n";
const OLD = "/old.png";

test("an image removed, saved, put back and saved again loads, though its first load was still pending when the first save stopped it loading", async ({
  page,
}) => {
  const rust = new ScopedRust(DOC, [OLD]);
  const first = gate();
  rust.holdAsset.set(1, first.opened);
  const { errors } = await openScoped(page, rust);
  await expect.poll(() => rust.requested).toEqual([OLD]);
  await expect(page.locator(".cm-lp-image-loading")).toHaveCount(1);

  await deleteAfterFirstLine(page);
  await save(page, "Intro".length);
  expect([...rust.granted]).toEqual([]);
  // The first load's answer comes after the save, for an element no longer
  // drawn.
  first.open();
  await expect.poll(() => rust.served).toEqual([`403 ${OLD}`]);

  // Put back: not linked in the saved document, so drawn broken.
  await undoDelete(page);
  await settled(page);
  expect(await images(page)).toEqual(["broken: old"]);

  await save(page, DOC.length);
  await expect.poll(() => images(page)).toEqual(["loaded: old"]);
  expect(rust.saves).toEqual(["Intro", DOC]);
  expect(rust.asked).toEqual(["../old.png", "../old.png", "../old.png"]);
  expect(rust.served).toEqual([`403 ${OLD}`, `200 ${OLD}`]);
  expect(errors).toEqual([]);
});

test("an image whose URL a save stopped serving, still loading through two more saves, loads once the document links to it again", async ({
  page,
}) => {
  const rust = new ScopedRust(DOC, [OLD]);
  const first = gate();
  const second = gate();
  const firstSave = gate();
  rust.holdAsset.set(1, first.opened);
  rust.holdAsset.set(2, second.opened);
  rust.holdSave.set(1, firstSave.opened);
  const { errors } = await openScoped(page, rust);
  await expect.poll(() => rust.requested).toEqual([OLD]);

  // Removed and saved: Rust stops serving the image, and its answer to the
  // save is held.
  await deleteAfterFirstLine(page);
  await choose(page, "File", "Save");
  await expect.poll(() => rust.saves).toEqual(["Intro"]);
  first.open();
  await expect.poll(() => rust.served).toEqual([`403 ${OLD}`]);

  // Put back before the save's answer arrives: the editor still has the URL
  // the hook gave for it, and loads it again.
  await undoDelete(page);
  await expect.poll(() => rust.requested).toEqual([OLD, OLD]);
  firstSave.open();
  await expectSaved(page.getByRole("status"), 5);
  // Saved again, linking it, while that load is still to be answered.
  await save(page, DOC.length);
  await expect(page.locator(".cm-lp-image-loading")).toHaveCount(1);

  // The load fails, as Rust has served the image to nobody since the first
  // save. The editor asks the hook again, which grants it.
  second.open();
  await expect.poll(() => images(page)).toEqual(["loaded: old"]);
  expect(rust.saves).toEqual(["Intro", DOC]);
  expect(rust.asked).toEqual(["../old.png", "../old.png"]);
  expect(rust.served).toEqual([`403 ${OLD}`, `403 ${OLD}`, `200 ${OLD}`]);
  expect(errors).toEqual([]);
});
