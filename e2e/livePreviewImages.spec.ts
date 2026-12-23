import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serverURL } from "../playwright.shared.ts";

// Images in the CodeMirror engine (src/editor/livePreview/images.ts). Off
// its line, an image is drawn in place of its markdown; on it, the markdown
// shows and the image stays, after it. Sources go through the app's
// ImageURL hook, here the test bridge's, which loads local paths from the
// dev server (src/testBridge.ts, devServerImageURL) and lets through what
// the app's does (src/images.ts). Anything else, and an image that fails,
// is drawn broken, as its alt text. Rendering never changes the document.

const ROOT = resolve(import.meta.dirname, "..");
const LINE = ".cm-content .cm-line";
const FEATURE = readFileSync(join(ROOT, "bench", "feature.md"), "utf8");
/** feature.md's test pattern, as served by the dev server. */
const PATTERN = "/bench/assets/feature-image.png";

/** bench/feature.md from the heading `from` up to the next `## ` heading. */
function featureSection(from: string): string {
  const lines = FEATURE.split("\n");
  const start = lines.indexOf(from);
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  expect(start).toBeGreaterThanOrEqual(0);
  return `${lines.slice(start, end).join("\n")}`;
}
const SECTION_5 = featureSection("## 5. Images");

async function openHarness(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  return { errors, requested };
}

/** Mount `markdown` as the document at `path`, and wait for rendered(). */
async function mountAt(page: Page, markdown: string, path: string) {
  await page.evaluate(
    async ({ markdown, path }) => {
      window.harness.mountAt(markdown, path);
      await window.harness.rendered();
    },
    { markdown, path },
  );
}

const rendered = (page: Page) =>
  page.evaluate(() => window.harness.rendered());
const getMarkdown = (page: Page) =>
  page.evaluate(() => window.harness.getMarkdown());
const changes = (page: Page) => page.evaluate(() => window.harness.changes());

/** Each drawn line's text as shown: hidden syntax and images left out. */
const lineTexts = (page: Page) =>
  page.locator(LINE).evaluateAll((els) => els.map((e) => e.textContent));

/** Every image widget drawn, in order: its state and its <img>, if any. */
const images = (page: Page) =>
  page.locator(".cm-lp-image").evaluateAll((els) =>
    els.map((el) => {
      const img = el.querySelector("img");
      const line = el.closest(".cm-line") as HTMLElement;
      return {
        broken: el.classList.contains("cm-lp-image-broken"),
        loading: el.classList.contains("cm-lp-image-loading"),
        text: el.textContent,
        title: (el as HTMLElement).title,
        line: line.textContent,
        img: img && {
          path: new URL(img.src).pathname,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          width: img.getBoundingClientRect().width,
          height: img.getBoundingClientRect().height,
          alt: img.alt,
          title: img.title,
        },
      };
    }),
  );

const loaded = (path: string, alt: string, title = "") => ({
  broken: false,
  loading: false,
  text: "",
  img: expect.objectContaining({
    path,
    complete: true,
    naturalWidth: 120,
    naturalHeight: 80,
    width: 120,
    height: 80,
    alt,
    title,
  }),
});

const broken = (text: string) => ({
  broken: true,
  loading: false,
  text,
  img: null,
});

test("feature.md section 5 through the test bridge: the inline and reference images load from the dev server", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  // Images only: the title row's icons are imported as modules too
  // (`?no-inline`), and those requests end in .png.
  const requested: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "image") requested.push(new URL(r.url()).pathname);
  });
  await page.goto(`${serverURL("ANOTHERMD_BRIDGE_PORT")}/`);
  await page.waitForFunction(() => window.__mdTest !== undefined);
  // loadMarkdown waits for rendered(), so the images have settled.
  await page.evaluate(
    (md) => window.__mdTest!.loadMarkdown(md, { path: "bench/feature.md" }),
    SECTION_5,
  );
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded(PATTERN, "A 120×80 test pattern")),
    expect.objectContaining(
      loaded(PATTERN, "The same test pattern", "Reference-style local image"),
    ),
  ]);
  expect(requested.filter((p) => p.endsWith(".png"))).toEqual([PATTERN]);
  // The caret is on the heading's line; the images' lines show no markdown.
  expect(await lineTexts(page)).toEqual([
    "## 5. Images",
    "",
    "A local image, loaded by relative path. Under Tauri this has to go through the",
    "asset protocol, so this is the line to check in the screenshot. The image is",
    "120×80 with a dark border, a magenta top-left corner and diagonal stripes: a",
    "broken-image glyph means it did not load, and the magenta corner shows the",
    "orientation.",
    "",
    "",
    "",
    "The same image again, by reference, with a title:",
    "",
    "",
    "",
    '[pattern]: assets/feature-image.png "Reference-style local image"',
    "",
  ]);
  expect(await page.evaluate(() => window.__mdTest!.getMarkdown())).toBe(
    SECTION_5,
  );
  expect(errors).toEqual([]);
});

test("the whole of feature.md: section 5's images load once it is scrolled to", async ({
  page,
}) => {
  const { errors, requested } = await openHarness(page);
  await mountAt(page, FEATURE, "bench/feature.md");
  // Section 5 is past the drawn lines: nothing asked for yet.
  expect(requested.filter((u) => u.endsWith(PATTERN))).toEqual([]);
  await page.evaluate(async (at) => {
    const { view, EditorView } = await window.harness.codeMirror();
    view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start" }) });
    await window.harness.rendered();
  }, FEATURE.indexOf("## 5. Images"));
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded(PATTERN, "A 120×80 test pattern")),
    expect.objectContaining(
      loaded(PATTERN, "The same test pattern", "Reference-style local image"),
    ),
  ]);
  expect(await getMarkdown(page)).toBe(FEATURE);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("an image's markdown is hidden off its line and shown on it, with the image still drawn after it; the document doesn't change", async ({
  page,
}) => {
  const { errors } = await openHarness(page);
  await mountAt(page, SECTION_5, "bench/feature.md");
  const inline = "![A 120×80 test pattern](assets/feature-image.png)";
  const imageLine = page.locator(LINE).nth(8);
  await expect(imageLine).toHaveText("");
  // Its line is as tall as the image.
  expect((await imageLine.boundingBox())!.height).toBeGreaterThanOrEqual(80);

  // A click on the image puts the caret on its line: the markdown shows,
  // and the image stays, after it.
  await imageLine.locator(".cm-lp-image").click();
  await rendered(page);
  await expect(imageLine).toHaveText(inline);
  const [first] = await images(page);
  expect(first).toEqual(
    expect.objectContaining({ ...loaded(PATTERN, "A 120×80 test pattern"), line: inline }),
  );
  // Off the line again: hidden.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await rendered(page);
  await expect(imageLine).toHaveText("");

  // The reference image the same way.
  const refLine = page.locator(LINE).nth(12);
  await refLine.locator(".cm-lp-image").click();
  await rendered(page);
  await expect(refLine).toHaveText("![The same test pattern][pattern]");
  expect((await images(page))[1]).toEqual(
    expect.objectContaining(
      loaded(PATTERN, "The same test pattern", "Reference-style local image"),
    ),
  );
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await rendered(page);
  await expect(refLine).toHaveText("");

  expect(await getMarkdown(page)).toBe(SECTION_5);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("a missing file, a file that isn't an image, and http:, data:, file: and other schemes are drawn broken, as their alt text; http: is never requested", async ({
  page,
}) => {
  const { errors, requested } = await openHarness(page);
  const origin = new URL(page.url()).origin;
  const doc = [
    "# Broken",
    "",
    "![missing file](assets/missing.png)",
    "",
    `![plain http](${origin.replace("127.0.0.1", "localhost")}${PATTERN})`,
    "",
    "![a data URL](data:image/gif;base64,R0lGODlhAQABAAAAACw=)",
    "",
    "![a file URL](file:///etc/hostname.png)",
    "",
    "![a network path](//server/share/a.png)",
    "",
    "![not an image](feature.md)",
    "",
    "![](assets/also-missing.png)",
    "",
    "Text ![inline broken](javascript:alert(1)) after.",
    "",
  ].join("\n");
  await mountAt(page, doc, "bench/feature.md");
  expect(await images(page)).toEqual([
    expect.objectContaining(broken("missing file")),
    expect.objectContaining(broken("plain http")),
    expect.objectContaining(broken("a data URL")),
    expect.objectContaining(broken("a file URL")),
    expect.objectContaining(broken("a network path")),
    expect.objectContaining(broken("not an image")),
    // No alt text: the source instead.
    expect.objectContaining(broken("assets/also-missing.png")),
    expect.objectContaining(broken("inline broken")),
  ]);
  expect(
    requested.filter((u) => u.includes("localhost") || u.includes("/share/")),
  ).toEqual([]);
  // Only the two local paths that exist on no server, and the .md, were
  // asked for.
  expect(
    requested
      .map((u) => new URL(u).pathname)
      .filter((p) => /missing|feature\.md/.test(p))
      .sort(),
  ).toEqual([
    "/bench/assets/also-missing.png",
    "/bench/assets/missing.png",
    "/bench/feature.md",
  ]);
  // On its line, a broken image's markdown shows too.
  await page.locator(LINE).nth(2).locator(".cm-lp-image").click();
  await rendered(page);
  await expect(page.locator(LINE).nth(2)).toHaveText(
    "![missing file](assets/missing.png)missing file",
  );
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("rendered() waits for the drawn images to load or fail", async ({
  page,
}) => {
  const { errors } = await openHarness(page);
  const HOLD_MS = 600;
  await page.route(`**${PATTERN}`, async (route) => {
    await new Promise((done) => setTimeout(done, HOLD_MS));
    await route.continue();
  });
  await page.route("**/bench/assets/slow-missing.png", async (route) => {
    await new Promise((done) => setTimeout(done, HOLD_MS));
    await route.fulfill({ status: 404 });
  });
  const doc =
    "Images:\n\n![loads](assets/feature-image.png)\n\n![fails](assets/slow-missing.png)\n";
  const waited = await page.evaluate(async (md) => {
    const start = performance.now();
    window.harness.mountAt(md, "bench/feature.md");
    await window.harness.rendered();
    return performance.now() - start;
  }, doc);
  expect(waited).toBeGreaterThanOrEqual(HOLD_MS - 50);
  // Settled when rendered() resolved, not polled for.
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded(PATTERN, "loads")),
    expect.objectContaining(broken("fails")),
  ]);
  expect(errors).toEqual([]);
});

test("a large image is scaled down to the editor's width, keeping its shape; a small one keeps its size", async ({
  page,
}) => {
  const { errors } = await openHarness(page);
  const svg = (w: number, h: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="teal"/></svg>`;
  await page.route("**/e2e/fixtures/wide.svg", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: svg(4000, 200) }),
  );
  await page.route("**/e2e/fixtures/small.svg", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: svg(40, 20) }),
  );
  await mountAt(
    page,
    "Wide:\n\n![wide](wide.svg)\n\n![small](small.svg)\n",
    "e2e/fixtures/doc.md",
  );
  const sizes = await page.locator(LINE).evaluateAll((els) =>
    els.map((line) => {
      // Not CodeMirror's own <img>s (`.cm-widgetBuffer`) beside widgets.
      const img = line.querySelector<HTMLImageElement>(".cm-lp-image img");
      const style = getComputedStyle(line);
      return {
        content:
          line.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        img: img && {
          natural: [img.naturalWidth, img.naturalHeight],
          drawn: [
            img.getBoundingClientRect().width,
            img.getBoundingClientRect().height,
          ],
        },
      };
    }),
  );
  const wide = sizes[2];
  expect(wide.img!.natural).toEqual([4000, 200]);
  expect(wide.content).toBeLessThan(4000);
  expect(wide.img!.drawn[0]).toBeCloseTo(wide.content, 0);
  expect(wide.img!.drawn[1]).toBeCloseTo(wide.content / 20, 0);
  expect(sizes[4].img).toEqual({ natural: [40, 20], drawn: [40, 20] });
  expect(errors).toEqual([]);
});

test("sources: ../ and absolute paths, <…> destinations, escapes and references, titles, and full, collapsed and shortcut references; an undefined label stays as typed", async ({
  page,
}) => {
  const { errors } = await openHarness(page);
  const absolute = join(ROOT, "bench", "assets", "feature-image.png");
  const doc = [
    "# Sources",
    "",
    "![up](../assets/feature-image.png)",
    "",
    `![absolute](<${absolute}>)`,
    "",
    '![escaped](..\\/assets\\/feature-image.png "a \\"quoted\\" title")',
    "",
    "![references](..&#47;assets/feature&#x2D;image.png 'x &amp; y')",
    "",
    "![a *b* \\*c\\* `d` &amp; [e](f)](../assets/feature-image.png)",
    "",
    "![full][pic] ![pic][] ![pic]",
    "",
    "![none][undefined] and ![undefined]",
    "",
    "![outer ![inner](../assets/feature-image.png) text](../assets/feature-image.png)",
    "",
    "[![in a link](../assets/feature-image.png)](https://example.com/)",
    "",
    '[pic]: ../assets/feature-image.png "Pic"',
    '[pic]: ../assets/other.png "Second definitions don\'t count"',
    "",
  ].join("\n");
  await mountAt(page, doc, "bench/corpus/doc.md");
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded(PATTERN, "up")),
    // Through Vite's /@fs/.
    expect.objectContaining(loaded(`/@fs${absolute}`, "absolute")),
    expect.objectContaining(loaded(PATTERN, "escaped", 'a "quoted" title')),
    expect.objectContaining(loaded(PATTERN, "references", "x & y")),
    expect.objectContaining(loaded(PATTERN, "a b *c* d & e")),
    expect.objectContaining(loaded(PATTERN, "full", "Pic")),
    expect.objectContaining(loaded(PATTERN, "pic", "Pic")),
    expect.objectContaining(loaded(PATTERN, "pic", "Pic")),
    // Only the outer image: the inner one is part of its alt text.
    expect.objectContaining(loaded(PATTERN, "outer inner text")),
    expect.objectContaining(loaded(PATTERN, "in a link")),
  ]);
  const texts = await lineTexts(page);
  expect(texts[14]).toBe("![none][undefined] and ![undefined]");
  // The image in a link: the link's syntax hidden, around the image.
  expect(texts[18]).toBe("");
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("an image inside another image's alt text, at any depth (in emphasis, strong emphasis or a link there), is part of that text, off its line and on it, and is never asked for", async ({
  page,
}) => {
  // Only an image straight inside another was once left out, so on its
  // line, one inside emphasis was drawn and loaded too.
  const { errors, requested } = await openHarness(page);
  await page.route("https://nested.invalid/**", (route) => route.abort());
  const inner = (name: string) => `![inner](https://nested.invalid/${name}.png)`;
  const outer = "](assets/feature-image.png)";
  const doc = [
    "Intro",
    "",
    `![outer *${inner("em")}* tail${outer}`,
    "",
    `![strong **${inner("strong")}** tail${outer}`,
    "",
    `![link [${inner("link")}](https://example.com/) tail${outer}`,
    "",
    `![deep *a **b [${inner("deep")}](x)** c*${outer}`,
    "",
  ].join("\n");
  const lines = doc.split("\n");
  const expected = [
    "outer inner tail",
    "strong inner tail",
    "link inner tail",
    "deep a b inner c",
  ].map((alt) => expect.objectContaining(loaded(PATTERN, alt)));
  await mountAt(page, doc, "bench/feature.md");
  expect(await images(page)).toEqual(expected);
  for (const n of [2, 4, 6, 8]) {
    // The caret on the image's line: its markdown shows, and still only
    // the outer image is drawn, after it.
    await page.locator(LINE).nth(n).locator(".cm-lp-image").click();
    await rendered(page);
    await expect(page.locator(LINE).nth(n)).toHaveText(lines[n]);
    expect(await images(page)).toEqual(expected);
  }
  expect(requested.filter((u) => u.includes("nested.invalid"))).toEqual([]);
  expect(await getMarkdown(page)).toBe(doc);
  expect(await changes(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("only the drawn lines' images are asked for; an image far down loads once it is scrolled to, and editing its source loads the new one", async ({
  page,
}) => {
  const { errors, requested } = await openHarness(page);
  const filler = Array.from(
    { length: 3000 },
    (_, i) => `Paragraph ${i} of filler text.\n`,
  ).join("\n");
  const doc = `![top](assets/feature-image.png)\n\n${filler}\n![bottom](assets/bottom.png)\n`;
  await page.route("**/bench/assets/bottom.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: readFileSync(join(ROOT, "bench", "assets", "feature-image.png")),
    }),
  );
  await mountAt(page, doc, "bench/feature.md");
  const asked = () =>
    requested
      .map((u) => new URL(u).pathname)
      .filter((p) => p.startsWith("/bench/assets/"));
  expect(asked()).toEqual([PATTERN]);
  const bottom = doc.indexOf("![bottom]");
  await page.evaluate(async (at) => {
    const { view, EditorView } = await window.harness.codeMirror();
    view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "center" }) });
    await window.harness.rendered();
  }, bottom);
  expect(asked()).toEqual([PATTERN, "/bench/assets/bottom.png"]);
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded("/bench/assets/bottom.png", "bottom")),
  ]);
  // Typing in its source: the image follows the source as typed.
  await page.locator(".cm-lp-image").click();
  await page.keyboard.press("End");
  for (let i = 0; i < ")bottom.png".length; i++)
    await page.keyboard.press("Backspace");
  await page.keyboard.type("feature-image.png)");
  await rendered(page);
  expect(await images(page)).toEqual([
    expect.objectContaining(loaded(PATTERN, "bottom")),
  ]);
  expect(await getMarkdown(page)).toBe(
    doc.replace("assets/bottom.png", "assets/feature-image.png"),
  );
  expect(errors).toEqual([]);
});
