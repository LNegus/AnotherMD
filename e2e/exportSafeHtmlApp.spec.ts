import { expect, type Page, test } from "@playwright/test";

import { openTab, start, status } from "./appTabs.ts";
import { exportWith, waitForExports } from "./exportApp.ts";
import { dataUri, modelPdf, rust } from "./rust.ts";

// A document's HTML in the app's exports, in the App on the model of the
// Rust commands (e2e/rust.ts): HTML… sends an HTML image's source with the
// Markdown images', for Rust to put inside the file, and keeps each
// `details` as written; PDF… and Print… print every `details` open, its
// HTML images loaded through the tab's own hook. What Rust does with an
// HTML image's source is `cargo test`'s (images.rs, `linked_images`, and
// export.rs); the model puts in any image in the document's folder.

let errors: string[] = [];

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const NOTES = "/notes/notes.md";
const TEXT = `# Notes

<p align="center"><img src="pic.png" alt="logo" width="40"></p>

Inline <img src="img/photo two.png" alt="photo"> and ![markdown](pic.png).

<details>
<summary>Closed in the file</summary>

Hidden **Markdown**.

</details>

<details open>
<summary>Open in the file</summary>

Shown.

</details>
`;
const FILES = { [NOTES]: TEXT, "/notes/pic.png": "PNG", "/notes/img/photo two.png": "PHOTO" };

/** Each `img` and `details` in `html`, parsed where nothing loads. */
const parts = (page: Page, html: string) =>
  page.evaluate((html) => {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    return {
      images: [...parsed.images].map((img) => `${img.alt}: ${img.getAttribute("src")}`),
      details: [...parsed.querySelectorAll("details")].map(
        (details) => `${details.querySelector("summary")?.textContent}: ${details.open ? "open" : "closed"}`,
      ),
    };
  }, html);

test("HTML…: an HTML image's source goes to Rust with the Markdown images', and goes inside the file; each details is as written", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await exportWith(page, "HTML…", "/out/notes.html");
  await expect(status(page)).toHaveText("Exported notes.html");
  const model = await rust(page);
  expect(model.exports).toEqual([
    { openId: expect.any(Number), images: ["pic.png", "img/photo two.png", "pic.png"], result: "/out/notes.html" },
  ]);
  const { images, details } = await parts(page, model.files["/out/notes.html"]);
  expect(images).toEqual([
    `logo: ${dataUri("image/png", "PNG")}`,
    `photo: ${dataUri("image/png", "PHOTO")}`,
    `markdown: ${dataUri("image/png", "PNG")}`,
  ]);
  expect(details).toEqual(["Closed in the file: closed", "Open in the file: open"]);
});

test("PDF… and Print…: every details is open in the print view, and its HTML images loaded through the tab's own hook", async ({
  page,
}) => {
  errors = await start(page, { files: FILES });
  await openTab(page, NOTES);
  await exportWith(page, "PDF…", "/out/notes.pdf");
  await expect(status(page)).toHaveText("Exported notes.pdf");
  await page.keyboard.press("Control+p");
  const prints = await waitForExports(page, "prints", 2);
  const model = await rust(page);
  for (const print of prints) {
    const view = print.view;
    if (!view) throw new Error(`${print.command} printed no view`);
    const { images, details } = await parts(page, view.html);
    expect(details, print.command).toEqual(["Closed in the file: open", "Open in the file: open"]);
    expect(images.map((image) => image.split(":")[0]), print.command).toEqual([
      "logo",
      "photo",
      "markdown",
    ]);
    expect(view.images.map((image) => image.state), print.command).toEqual([
      "loaded",
      "loaded",
      "loaded",
    ]);
    expect(view.text, print.command).toContain("Hidden Markdown.");
  }
  // From the tab's own hook: Rust is asked for each, by its source.
  expect(model.asked).toEqual(expect.arrayContaining(["pic.png", "img/photo two.png"]));
  expect(model.files["/out/notes.pdf"]).toBe(
    modelPdf({ size: "a4", margins: "normal" }, prints[0].view?.html ?? ""),
  );
});
