import { expect, test } from "@playwright/test";
import {
  deleteAfterFirstLine,
  images,
  openScoped,
  save,
  ScopedRust,
  settled,
  typeAfterIntro,
  undoDelete,
} from "./appImageModel.ts";

// The folder rule in the real App: an image the document doesn't link to
// yet, as Rust has the document, loads straight away if its file is in the
// document's folder or below it and isn't hidden; any other loads only once
// the saved document links to it (src-tauri/src/images.rs, "Images"). Rust
// is modelled as in appImages.spec.ts, by e2e/appImageModel.ts, which
// follows the folder rule. The document is /fake/notes.md.

const DOC = "Intro\n\n![old](old.png)\n";

test("an image typed beside the document, or in a subfolder, shows without saving, and still shows after a save", async ({
  page,
}) => {
  const rust = new ScopedRust(DOC, [
    "/fake/old.png",
    "/fake/beside.png",
    "/fake/img/sub.png",
  ]);
  const { errors } = await openScoped(page, rust);
  await settled(page);

  await typeAfterIntro(page, "![beside](beside.png) ![sub](img/sub.png)");
  await settled(page);
  expect(await images(page)).toEqual([
    "loaded: beside",
    "loaded: sub",
    "loaded: old",
  ]);
  expect(rust.saves).toEqual([]);
  expect(rust.asked).toEqual(["old.png", "beside.png", "img/sub.png"]);
  expect([...rust.served].sort()).toEqual([
    "200 /fake/beside.png",
    "200 /fake/img/sub.png",
    "200 /fake/old.png",
  ]);

  // Saved: still shown, and not asked for again.
  const saved = "Intro\n\n![beside](beside.png) ![sub](img/sub.png)\n\n![old](old.png)\n";
  await save(page, saved.length);
  expect(rust.saves).toEqual([saved]);
  await settled(page);
  expect(await images(page)).toEqual([
    "loaded: beside",
    "loaded: sub",
    "loaded: old",
  ]);
  expect(rust.asked).toEqual(["old.png", "beside.png", "img/sub.png"]);
  expect(errors).toEqual([]);
});

test("an image typed outside the document's folder is drawn broken until the document links to it and is saved", async ({
  page,
}) => {
  const rust = new ScopedRust(DOC, [
    "/fake/old.png",
    "/up.png",
    "/elsewhere/far.png",
    "/fake/back.png",
  ]);
  const { errors } = await openScoped(page, rust);
  await settled(page);

  // Above the folder, an absolute path elsewhere, and a route that leaves
  // the folder and comes back.
  const typed = "![up](../up.png) ![far](/elsewhere/far.png) ![back](../fake/back.png)";
  await typeAfterIntro(page, typed);
  await settled(page);
  expect(await images(page)).toEqual([
    "broken: up",
    "broken: far",
    "broken: back",
    "loaded: old",
  ]);
  // Refused by `image_file`, so never requested.
  expect(rust.requested).toEqual(["/fake/old.png"]);

  const saved = `Intro\n\n${typed}\n\n![old](old.png)\n`;
  await save(page, saved.length);
  expect(rust.saves).toEqual([saved]);
  await expect
    .poll(() => images(page))
    .toEqual(["loaded: up", "loaded: far", "loaded: back", "loaded: old"]);
  // Answered in whatever order the requests arrive.
  expect([...rust.served].sort()).toEqual([
    "200 /elsewhere/far.png",
    "200 /fake/back.png",
    "200 /fake/old.png",
    "200 /up.png",
  ]);
  expect(errors).toEqual([]);
});

test("an image typed under a hidden subfolder is drawn broken until the document links to it and is saved", async ({
  page,
}) => {
  const rust = new ScopedRust(DOC, [
    "/fake/old.png",
    "/fake/.assets/a.png",
    "/fake/img/.b.png",
  ]);
  const { errors } = await openScoped(page, rust);
  await settled(page);

  // In a hidden folder, and a hidden file in a folder that isn't.
  const typed = "![hidden](.assets/a.png) ![dotted](img/.b.png)";
  await typeAfterIntro(page, typed);
  await settled(page);
  expect(await images(page)).toEqual([
    "broken: hidden",
    "broken: dotted",
    "loaded: old",
  ]);
  expect(rust.requested).toEqual(["/fake/old.png"]);

  const saved = `Intro\n\n${typed}\n\n![old](old.png)\n`;
  await save(page, saved.length);
  expect(rust.saves).toEqual([saved]);
  await expect
    .poll(() => images(page))
    .toEqual(["loaded: hidden", "loaded: dotted", "loaded: old"]);
  expect([...rust.served].sort()).toEqual([
    "200 /fake/.assets/a.png",
    "200 /fake/img/.b.png",
    "200 /fake/old.png",
  ]);
  expect(errors).toEqual([]);
});

test("an image in the folder that a save stopped serving loads again when put back, without another save", async ({
  page,
}) => {
  const rust = new ScopedRust("Intro\n", ["/fake/pic.png"]);
  const { errors } = await openScoped(page, rust);
  await typeAfterIntro(page, "![pic](pic.png)");
  await settled(page);
  expect(await images(page)).toEqual(["loaded: pic"]);

  // Removed and saved: the saved document doesn't link to it, so Rust
  // stops serving it.
  await deleteAfterFirstLine(page);
  await save(page, "Intro".length);
  expect([...rust.granted]).toEqual([]);

  // Put back: asked for again, and granted again by the folder rule. (The
  // browser may draw it from its own copy, without asking the asset
  // protocol again.)
  await undoDelete(page);
  await settled(page);
  expect(await images(page)).toEqual(["loaded: pic"]);
  expect(rust.saves).toEqual(["Intro"]);
  expect(rust.asked).toEqual(["pic.png", "pic.png"]);
  expect([...rust.granted]).toEqual([["pic.png", "/fake/pic.png"]]);
  expect(rust.served).not.toContain("403 /fake/pic.png");
  expect(errors).toEqual([]);
});
