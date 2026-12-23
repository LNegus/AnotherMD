import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type * as Images from "../src/images.ts";
import { open, printNow, replied, start, startPrint } from "./printing.ts";
import { rust } from "./rust.ts";

// Where the print view's images get their sources (src/export/print.ts):
// each is decided as live preview decides it, by src/images.ts's
// `imageSource`, and nothing a document writes can stand for a local image.
// In the real App's page, with Tauri's IPC replaced by the model of the
// Rust commands (e2e/rust.ts), as e2e/printView.spec.ts has the rest of the
// view.
//
// The dev server sets no Content-Security-Policy, so what is refused here
// is refused by the view itself, not by the page's policy.

const ROOT = resolve(import.meta.dirname, "..");
const PATTERN = readFileSync(join(ROOT, "bench", "assets", "feature-image.png"));

const A = "/notes/A.md";
const FILES = {
  "/notes/pic.png": "PNG",
  "/notes/one.png": "PNG",
  "/notes/two.png": "PNG",
  "/notes/sub/three.png": "PNG",
};

let errors: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

/** Where the model's asset protocol serves `path` from (e2e/rust.ts). */
const assetURL = (page: Page, path: string) =>
  `${new URL(page.url()).origin}/bench/assets/feature-image.png?file=${encodeURIComponent(path)}`;

/** The App on `text` as A.md, and what Print… shows of it. */
async function printed(page: Page, text: string) {
  await start(page, { ...FILES, [A]: text });
  const id = await open(page, A);
  const asked = (await rust(page)).asked.length;
  await startPrint(page, "print", { id, text });
  expect(await replied(page)).toEqual({ dialog: true });
  const view = await printNow(page);
  if (!view) throw new Error("no print view");
  return { view, asked: (await rust(page)).asked.slice(asked) };
}

/** Each image in `html`, the view's: its `src` attribute and its `alt`. */
const written = (page: Page, html: string) =>
  page.evaluate((html) => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return [...template.content.querySelectorAll("img")].map((image) => ({
      alt: image.getAttribute("alt"),
      src: image.getAttribute("src"),
    }));
  }, html);

test("reported case 1: an image written with a local image's old stand-in as its source doesn't take the local image's picture", async ({
  page,
}) => {
  // The reproduction, then every other way a document might name one: by
  // a number, from its HTML, and as a later image's.
  const text = [
    "![evil](md-print-image:0)",
    "Between.",
    "![real](pic.png)",
    '<img src="md-print-image:1" alt="html evil">',
    "![second](one.png) ![evil again](md-print-image:1) ![local:0](local:0)",
    "",
  ].join("\n\n");
  const { view, asked } = await printed(page, text);
  const pic = assetURL(page, "/notes/pic.png");
  const one = assetURL(page, "/notes/one.png");
  expect(await written(page, view.html)).toEqual([
    { alt: "evil", src: null },
    { alt: "real", src: pic },
    { alt: "html evil", src: null },
    { alt: "second", src: one },
    { alt: "evil again", src: null },
    { alt: "local:0", src: null },
  ]);
  expect(view.images).toEqual([
    { src: "", state: "failed" },
    { src: pic, state: "loaded" },
    { src: "", state: "failed" },
    { src: one, state: "loaded" },
    { src: "", state: "failed" },
    { src: "", state: "failed" },
  ]);
  // Rust was asked for the two local images, and for nothing else.
  expect(asked).toEqual(["pic.png", "one.png"]);
  expect(view.text).toContain("Between.");
});

/**
 * The reported list, and more of the same kinds: what live preview draws
 * broken. A Markdown image of each, and an `<img>` of the document's HTML.
 */
const REFUSED = [
  "asset://localhost/%2Fhome%2Fme%2Fsecret.png",
  "http://asset.localhost/C%3A%5CUsers%5Cme%5Csecret.png",
  "tauri://localhost/icon.png",
  "http://tauri.localhost/icon.png",
  "file:///etc/secret.png",
  "//server.test/share/a.png",
  "http://plain.test/a.png",
  "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
  "blob:http://plain.test/0f8fad5b",
  "javascript:void(0)",
  "HTTP://PLAIN.TEST/b.png",
  "md-print-image:0",
];

test("reported case 2: a source live preview refuses has no source in the view, and nothing asks for it; an https: image and a local one load", async ({
  page,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  // The one remote image that may load: answered here, not by the network.
  const remote = "https://remote.test/pictures/a.png";
  await page.route("https://remote.test/**", (route) =>
    route.fulfill({ contentType: "image/png", body: PATTERN }),
  );
  const text = [
    ...REFUSED.map((source, i) => `![md ${i}](<${source}>)`),
    ...REFUSED.map((source, i) => `<img src="${source}" alt="html ${i}">`),
    `![remote](${remote}) ![local](pic.png) <img src="HTTPS://remote.test/pictures/b.png" alt="html remote">`,
    "The end.",
    "",
  ].join("\n\n");
  await start(page, { ...FILES, [A]: text });
  // The same decision as live preview's hook makes (src/images.ts).
  const decided = await page.evaluate(
    async ({ url, sources }) => {
      const { imageSource } = (await import(/* @vite-ignore */ url)) as typeof Images;
      return sources.map((source) => imageSource(source));
    },
    { url: "/src/images.ts", sources: REFUSED },
  );
  expect(decided).toEqual(REFUSED.map(() => null));

  const id = await open(page, A);
  const asked = (await rust(page)).asked.length;
  await startPrint(page, "print", { id, text });
  expect(await replied(page)).toEqual({ dialog: true });
  const view = await printNow(page);
  if (!view) throw new Error("no print view");

  const pic = assetURL(page, "/notes/pic.png");
  expect(await written(page, view.html)).toEqual([
    ...REFUSED.map((_, i) => ({ alt: `md ${i}`, src: null })),
    ...REFUSED.map((_, i) => ({ alt: `html ${i}`, src: null })),
    { alt: "remote", src: remote },
    { alt: "local", src: pic },
    { alt: "html remote", src: "https://remote.test/pictures/b.png" },
  ]);
  expect(view.images.slice(-3)).toEqual([
    { src: remote, state: "loaded" },
    { src: pic, state: "loaded" },
    { src: "https://remote.test/pictures/b.png", state: "loaded" },
  ]);
  expect(view.images.slice(0, -3)).toEqual(
    [...REFUSED, ...REFUSED].map(() => ({ src: "", state: "failed" })),
  );
  expect(view.text).toContain("The end.");
  // Nothing was asked of Rust but the local image. And from the App's
  // start to here, the page asked for nothing but its own files, where
  // the model's asset protocol is too, and the two remote images: the
  // editor had loaded those already, so the view's own requests for them
  // may be answered from memory.
  expect((await rust(page)).asked.slice(asked)).toEqual(["pic.png"]);
  const origin = new URL(page.url()).origin;
  expect(
    [...new Set(requested)].filter((url) => !url.startsWith(`${origin}/`)).sort(),
  ).toEqual([remote, "https://remote.test/pictures/b.png"]);
});

test("each local image gets its own picture, in the document's order, with refused images, remote ones and repeats between them", async ({
  page,
}) => {
  await page.route("https://remote.test/**", (route) =>
    route.fulfill({ contentType: "image/png", body: PATTERN }),
  );
  const text = [
    "![a](one.png) ![x](http://plain.test/x.png) ![b](two.png)",
    '<img src="sub/three.png" alt="c"> <img src="file:///etc/x.png" alt="y">',
    "![r](https://remote.test/r.png) ![a again](one.png) ![gone](missing.png) ![d](pic.png)",
    "| t |\n| - |\n| ![in a cell](two.png) |",
    "",
  ].join("\n\n");
  const { view, asked } = await printed(page, text);
  const url = (name: string) => assetURL(page, `/notes/${name}`);
  expect(await written(page, view.html)).toEqual([
    { alt: "a", src: url("one.png") },
    { alt: "x", src: null },
    { alt: "b", src: url("two.png") },
    { alt: "c", src: url("sub/three.png") },
    { alt: "y", src: null },
    { alt: "r", src: "https://remote.test/r.png" },
    { alt: "a again", src: url("one.png") },
    { alt: "gone", src: null },
    { alt: "d", src: url("pic.png") },
    { alt: "in a cell", src: url("two.png") },
  ]);
  expect(view.images.map((image) => image.state)).toEqual([
    "loaded",
    "failed",
    "loaded",
    "loaded",
    "failed",
    "loaded",
    "loaded",
    "failed",
    "loaded",
    "loaded",
  ]);
  // Each source asked for once, as the document has it.
  expect(asked).toEqual(["one.png", "two.png", "sub/three.png", "missing.png", "pic.png"]);
});

test("Rust is asked for a local image by its source exactly as the document has it, whatever characters it has", async ({
  page,
}) => {
  // A space, an ampersand, a quote, an entity that is a carriage return
  // (which HTML's parser would make a line feed), an escape, per cent
  // signs, and a Windows path.
  const text = [
    "![a](<with space.png>) ![b](amp&ersand.png) ![c](q\"uote'.png) ![d](c&#13;r.png)",
    "![e](back\\_slash.png) ![f](per%20cent.png) ![g](C:\\pics\\a.png) ![h](<lt&lt;gt.png>)",
    '<img src="html &amp; &quot;quoted&quot;.png" alt="i">',
    "",
  ].join("\n\n");
  const { view, asked } = await printed(page, text);
  expect(asked).toEqual([
    "with space.png",
    "amp&ersand.png",
    "q\"uote'.png",
    "c\rr.png",
    "back_slash.png",
    "per%20cent.png",
    "C:\\pics\\a.png",
    "lt<gt.png",
    'html & "quoted".png',
  ]);
  // None of them is a file the model has, so none has a source.
  expect((await written(page, view.html)).map((image) => image.src)).toEqual(
    asked.map(() => null),
  );
});
