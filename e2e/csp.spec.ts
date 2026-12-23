import { expect, type Locator, type Page, test } from "@playwright/test";
import { choose } from "./menus.ts";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { REMOTE_IMAGES } from "../src/images.ts";
import {
  CATEGORIES,
  chooseTheme,
  closeSettings,
  dropDown,
  openSettings,
  showCategory,
} from "./settingsScreen.ts";
import { expectSaved } from "./saved.ts";

// The built app under the desktop CSP. The dev servers the other specs use
// can't show it: nothing there applies the policy, and Vite's dev server adds
// CSS as <style> elements, which the policy blocks. So this builds the app
// with `vite build`, serves the output with src-tauri/tauri.conf.json's
// policy as the page's Content-Security-Policy header, and opens a file with
// only Tauri's IPC replaced, as app.spec.ts does.
//
// The document has a code block in Rust, whose language the page loads only
// once the document is open, as a chunk of its own: `vite build` writes a
// manifest, which says which file that is.
//
// It has images too. The app asks Rust's `image_file` for a local image's
// path and turns it into a URL with Tauri's `convertFileSrc`
// (src/images.ts); both are replaced here, the URL being one on this
// server, under `/images/`, which `img-src`'s 'self' allows. The asset
// protocol's own origins, `asset:` and `http://asset.localhost`, exist only
// in a Tauri window.
//
// And it ends with two tables, styled by the same theme as the rest of live
// preview: one drawn as a block widget in place of its lines, and one in a
// blockquote, drawn in its first line after the quote's hidden `>`, inside
// the quote's rule.
//
// The dark theme is styled the same way, by an editor theme and the `&dark`
// rules of the same base themes, so its rules are in the same constructed
// sheet. The page's own are in src/index.css, which `vite build` links from
// <head>, and public/theme.js, which sets the page's theme before its first
// frame, is a file of the app's own, which `default-src 'self'` allows.
//
// The print view too: Print… puts a tab's export in the app's own page
// (src/export/print.ts), styled by constructed sheets, one adopted by its
// shadow root and one by the document, with its images loaded by the rules
// live preview's load by. The other print specs run on the dev server,
// which sets no policy. `print_export` is replaced as the rest of Tauri's
// IPC is.
//
// Not modelled: Tauri serves the app over its own protocol, and adds nonces
// and hashes for its own scripts to the policy. Those allow more, never
// less. No Tauri window is involved.

const ROOT = resolve(import.meta.dirname, "..");
const DOC =
  "# Heading\n\nParagraph with ~~struck~~ and **bold** text.\n\nA `code` span and a [link](http://example.com/).\n\n- item\n- [ ] task\n\n1. first\n\n> quoted\n> > nested\n\n```rust\nfn main() {}\n```\n\n![pattern](pic.png) ![remote](http://example.com/x.png)\n\n| Left | Right |\n| :--- | ----: |\n| **cell** | `tick` |\n\n> | Centred |\n> | :-----: |\n> | x |\n";
/** What the fake `image_file` resolves each local image to. */
const IMAGE_PATHS: Record<string, string> = {
  "pic.png": "/fake/pic.png",
  "elsewhere.png": "/elsewhere/pic.png",
};
/** bench/feature.md's test pattern, which `/images/` serves. */
const PATTERN = join(ROOT, "bench", "assets", "feature-image.png");

test("img-src allows the asset protocol's origins, and https: exactly while src/images.ts's REMOTE_IMAGES is true", async () => {
  const imgSrc = (await desktopPolicy())
    .split(";")
    .map((d) => d.trim().split(/\s+/))
    .find(([directive]) => directive === "img-src");
  expect(imgSrc?.slice(1)).toEqual([
    "'self'",
    "asset:",
    "http://asset.localhost",
    ...(REMOTE_IMAGES ? ["https:"] : []),
  ]);
});

/** The policy as Tauri sends it: `directive sources; …`. */
async function desktopPolicy(): Promise<string> {
  const conf = JSON.parse(
    await readFile(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"),
  ) as {
    app: { security: { csp: string | Record<string, string | string[]> } };
  };
  const csp = conf.app.security.csp;
  if (typeof csp === "string") return csp;
  return Object.entries(csp)
    .map(([directive, src]) =>
      `${directive} ${Array.isArray(src) ? src.join(" ") : src}`,
    )
    .join("; ");
}

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/**
 * Serves `dist`, and the test pattern at any path under `/images/`. The page
 * gets `policy` as its CSP header, unless its URL has `?no-csp`, for the
 * unrestricted control.
 */
async function serve(dist: string, policy: string): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    received.push(url.pathname);
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = path.startsWith("/images/")
      ? PATTERN
      : resolve(dist, `.${path}`);
    if (file !== PATTERN && !file.startsWith(dist + sep)) {
      res.writeHead(404).end();
      return;
    }
    readFile(file).then(
      (body) => {
        const headers: Record<string, string> = {
          "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
        };
        if (extname(file) === ".html" && !url.searchParams.has("no-csp"))
          headers["Content-Security-Policy"] = policy;
        res.writeHead(200, headers).end(body);
      },
      () => res.writeHead(404).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

let dist = "";
let server: Server | undefined;
/** The path of every request the server has received. */
const received: string[] = [];
let origin = "";
let policy = "";
/** The built file holding Rust's language (@codemirror/lang-rust). */
let rustChunk = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  policy = await desktopPolicy();
  dist = await mkdtemp(join(tmpdir(), "anothermd-csp-"));
  await promisify(execFile)(
    process.execPath,
    [
      join(ROOT, "node_modules", "vite", "bin", "vite.js"),
      "build",
      "--outDir",
      dist,
      "--emptyOutDir",
      "--manifest",
      "--logLevel",
      "warn",
    ],
    { cwd: ROOT },
  );
  const manifest = JSON.parse(
    await readFile(join(dist, ".vite", "manifest.json"), "utf8"),
  ) as Record<string, { file: string; isDynamicEntry?: boolean }>;
  const rust = Object.entries(manifest).filter(([source]) =>
    source.endsWith("/@codemirror/lang-rust/dist/index.js"),
  );
  expect(rust).toHaveLength(1);
  expect(rust[0][1].isDynamicEntry).toBe(true);
  rustChunk = `/${rust[0][1].file}`;
  server = await serve(dist, policy);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  const running = server;
  if (running) await new Promise((done) => running.close(done));
  if (dist) await rm(dist, { recursive: true, force: true });
});

interface CspTest {
  /** `effectiveDirective blockedURI` for each violation. */
  violations: string[];
  /** Contents of each `save_file`. */
  saves: string[];
  /** The `reference` of each `image_file`. */
  images: string[];
}

declare global {
  interface Window {
    cspTest: CspTest;
    /** What the first frame shows (the first-frame tests). */
    firstFrame?: FirstFrame;
    firstFrameViolations?: string[];
  }
}

interface FirstFrame {
  theme: string | null;
  background: string;
  colorScheme: string;
  /** Whether React had drawn the app yet: logged, not checked. */
  appStarted: boolean;
}

/**
 * The built app, with or without the policy, with `doc` open: its page
 * errors, and the paths it requested before Open and in all.
 *
 * `image_file` resolves the references in IMAGE_PATHS and refuses the rest,
 * and `convertFileSrc` turns a path into a URL on this server, under
 * `/images/`, or for a path under `/elsewhere/`, a URL on `elsewhere`.
 */
async function openBuiltApp(
  page: Page,
  withPolicy: boolean,
  doc = DOC,
  elsewhere = "",
) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const requested: string[] = [];
  page.on("request", (r) => requested.push(new URL(r.url()).pathname));
  await page.addInitScript(
    ({ doc, paths, elsewhere }) => {
      const state: CspTest = { violations: [], saves: [], images: [] };
      window.cspTest = state;
      window.addEventListener("securitypolicyviolation", (e) =>
        state.violations.push(`${e.effectiveDirective} ${e.blockedURI}`),
      );
      const invoke = (
        cmd: string,
        args: { contents?: string; openId?: number; reference?: string },
      ) => {
        // The page's generation (src-tauri/src/page.rs).
        if (cmd === "start_page") return Promise.resolve(1);
        if (cmd === "open_file")
          return Promise.resolve({
            kind: "opened",
            id: 1,
            path: "/fake/csp.md",
            contents: doc,
            recovery: [],
          });
        // The one tab (src-tauri/src/document.rs, `set_tabs`).
        if (cmd === "set_tabs") return Promise.resolve(null);
        // No recovery copies (src-tauri/src/recovery.rs).
        if (cmd === "recovery_offers") return Promise.resolve([]);
        // No file passed to the app (src-tauri/src/passed.rs).
        if (cmd === "open_passed") return Promise.resolve(null);
        // No tabs from last time (src-tauri/src/session.rs).
        if (cmd === "restore_session")
          return Promise.resolve({
            opened: [],
            failed: [],
            active: null,
            kept: [],
            tabs: [],
            activeTab: null,
            damaged: [],
          });
        // Unsaved text is kept after a pause (src-tauri/src/keep.rs).
        if (cmd === "keep_unsaved") return Promise.resolve(true);
        // One recent file (src-tauri/src/recent.rs).
        if (cmd === "recent_files")
          return Promise.resolve([
            { path: "/fake/csp.md", name: "csp.md", folder: "/fake", fromHome: "/fake" },
          ]);
        if (cmd === "save_file" && typeof args.contents === "string") {
          state.saves.push(args.contents);
          return Promise.resolve(new TextEncoder().encode(args.contents).length);
        }
        // The print dialog is asked for (src-tauri/src/pdf.rs): the print
        // view stays in the page for it.
        if (cmd === "print_export") return Promise.resolve({ dialog: true });
        if (cmd === "image_file" && args.openId === 1 && args.reference) {
          state.images.push(args.reference);
          const path = paths[args.reference];
          return path
            ? Promise.resolve(path)
            : Promise.reject(new Error(`${args.reference}: not an image file`));
        }
        return Promise.reject(new Error(`unexpected command ${cmd}`));
      };
      const convertFileSrc = (path: string, protocol: string) =>
        protocol === "asset" && path.startsWith("/elsewhere/")
          ? `${elsewhere}/images${path}`
          : `${location.origin}/images${path}`;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: { invoke, convertFileSrc },
      });
    },
    { doc, paths: IMAGE_PATHS, elsewhere },
  );
  await page.goto(`${origin}/${withPolicy ? "" : "?no-csp"}`);
  await page.getByRole("menubar").waitFor();
  const beforeOpen = [...requested];
  await choose(page, "File", "Open…");
  await expect(page.locator(".cm-content")).toBeVisible();
  // Every image loaded or drawn broken.
  await expect(page.locator(".cm-lp-image").first()).toBeAttached();
  await expect(page.locator(".cm-lp-image-loading")).toHaveCount(0);
  if (doc !== DOC) return { errors, beforeOpen, requested };
  // Highlighted, the Rust block too once its language has loaded (the
  // tokens' spans exist whether their CSS applies or not), then two frames
  // for CodeMirror's measure.
  await expect(
    page.locator(".cm-line", { hasText: "struck" }).locator("span").first(),
  ).toBeAttached();
  await expect(rustKeyword(page)).toBeAttached();
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  return { errors, beforeOpen, requested };
}

/** `fn` in the Rust block, highlighted as a keyword. */
const rustKeyword = (page: Page) =>
  page
    .locator(".cm-line", { hasText: "fn main" })
    .locator("span", { hasText: /^fn$/ });

// Elements CodeMirror's base theme, drawSelection's theme, the highlight
// style and live preview's theme (src/editor/livePreview/) each give rules
// to, and properties those rules set.
// Playwright's CSS locators reach into the editor's shadow root.
const PROBES: Record<string, (page: Page) => Locator> = {
  editor: (page) => page.locator(".cm-editor"),
  scroller: (page) => page.locator(".cm-scroller"),
  content: (page) => page.locator(".cm-content"),
  line: (page) => page.locator(".cm-line").first(),
  cursorLayer: (page) => page.locator(".cm-cursorLayer"),
  heading: (page) =>
    page.locator(".cm-line", { hasText: "Heading" }).locator("span").first(),
  struck: (page) =>
    page.locator(".cm-line span", { hasText: "struck" }).first(),
  paragraphLine: (page) => page.locator(".cm-line", { hasText: "Paragraph" }),
  code: (page) => page.locator(".cm-lp-code", { hasText: "code" }),
  link: (page) => page.locator(".cm-lp-link", { hasText: "link" }),
  widgetBuffer: (page) => page.locator(".cm-widgetBuffer").first(),
  bullet: (page) => page.locator(".cm-lp-bullet").first(),
  number: (page) => page.locator(".cm-lp-list-mark", { hasText: "1." }),
  task: (page) => page.locator("input.cm-lp-task"),
  quote: (page) => page.locator(".cm-line", { hasText: "quoted" }),
  nestedQuote: (page) => page.locator(".cm-line", { hasText: "nested" }),
  codeLine: (page) => page.locator(".cm-line", { hasText: "fn main" }),
  fence: (page) => page.locator(".cm-lp-fence").first(),
  keyword: rustKeyword,
  image: (page) => page.locator(".cm-lp-image img"),
  brokenImage: (page) => page.locator(".cm-lp-image-broken"),
  table: (page) => page.locator(".cm-lp-table").first(),
  tableElement: (page) => page.locator(".cm-lp-table table").first(),
  tableHeader: (page) => page.locator(".cm-lp-table th").first(),
  tableCell: (page) => page.locator(".cm-lp-table td").first(),
  tableRight: (page) => page.locator(".cm-lp-table td").nth(1),
  tableStrong: (page) => page.locator(".cm-lp-table .cm-lp-strong"),
  quotedTable: (page) => page.locator(".cm-lp-table-in-line"),
  quotedTableCell: (page) => page.locator(".cm-lp-table-in-line td"),
  quotedTableLine: (page) =>
    page.locator(".cm-line").filter({ has: page.locator(".cm-lp-table-in-line") }),
};
const PROPERTIES = [
  "display",
  "flex-direction",
  "position",
  "font-family",
  "font-size",
  "font-weight",
  "color",
  "background-color",
  "text-decoration-line",
  "vertical-align",
  "white-space",
  "line-height",
  "padding-top",
  "padding-left",
  "background-image",
  "background-position",
  "width",
  "height",
  "margin-top",
  "caret-color",
  "pointer-events",
  "overflow-y",
  "border-top-left-radius",
  "max-width",
  "border-top-style",
  "border-top-color",
  "text-align",
  "overflow-x",
  "border-collapse",
  "color-scheme",
];

/** Each line's text as drawn, with live preview's hidden syntax left out. */
const lineTexts = (page: Page) =>
  page.locator(".cm-line").evaluateAll((els) => els.map((e) => e.textContent));

async function computedStyles(page: Page) {
  const out: Record<string, Record<string, string>> = {};
  for (const [name, probe] of Object.entries(PROBES))
    out[name] = await probe(page).evaluate(
        (el, props) =>
          Object.fromEntries(
            props.map((p) => [p, getComputedStyle(el).getPropertyValue(p)]),
          ),
        PROPERTIES,
      );
  return out;
}

/** Where CodeMirror's rules are: style elements, and adopted sheets. */
const styleSources = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector(".editor-host")!.firstElementChild!
      .shadowRoot;
    return {
      inShadowRoot: root !== null,
      documentStyleElements: document.querySelectorAll("style").length,
      shadowStyleElements: root?.querySelectorAll("style").length ?? null,
      documentAdoptedSheets: document.adoptedStyleSheets.length,
      shadowAdoptedRules:
        root?.adoptedStyleSheets.map((s) => s.cssRules.length) ?? null,
    };
  });

test("built app under the desktop CSP: CodeMirror's styles apply as they do without it, and nothing is blocked", async ({
  page,
  context,
}, testInfo) => {
  const { errors, beforeOpen, requested } = await openBuiltApp(page, true);
  const styles = await computedStyles(page);
  const sources = await styleSources(page);

  const control = await context.newPage();
  const { errors: controlErrors } = await openBuiltApp(control, false);
  const unrestricted = await computedStyles(control);
  await control.close();

  console.log(
    `[${testInfo.project.name}] policy: ${policy}; style sources: ${JSON.stringify(sources)}; computed under the policy: ${JSON.stringify(styles)}`,
  );
  expect(await page.evaluate(() => window.cspTest.violations)).toEqual([]);
  // The rules are in a constructed sheet, which the policy doesn't block,
  // not in a <style> element, which it does (src/editor/codemirror.ts,
  // "Styles and the CSP").
  expect(sources).toMatchObject({
    inShadowRoot: true,
    documentStyleElements: 0,
    shadowStyleElements: 0,
  });
  // A few of the rules by name, then all the probed properties.
  expect(styles.editor).toMatchObject({
    display: "flex",
    "flex-direction": "column",
  });
  // The text's font; the heading's `#`, the caret being on its line, a
  // mark, muted and plain; a struck word.
  expect(styles.scroller["font-family"]).toMatch(/^"?Segoe UI Variable Text"?,/);
  expect(styles.heading).toMatchObject({ "font-weight": "400", color: "rgb(107, 107, 107)" });
  expect(styles.struck["text-decoration-line"]).toBe("line-through");
  // Live preview's theme: the h1 line's size, inline code's background, the
  // link colour, and the widget buffers' alignment.
  expect(
    parseFloat(styles.line["font-size"]) /
      parseFloat(styles.paragraphLine["font-size"]),
  ).toBeCloseTo(1.875, 3);
  expect(styles.code["background-color"]).toBe("rgba(0, 0, 0, 0.04)");
  expect(styles.link.color).toBe("rgb(15, 108, 189)");
  expect(styles.widgetBuffer["vertical-align"]).toBe("text-bottom");
  // Lists and quotes: the marker colour, the checkbox's size and alignment,
  // and the quote lines' rules and indent.
  expect(styles.bullet.color).toBe("rgb(107, 107, 107)");
  expect(styles.number.color).toBe("rgb(107, 107, 107)");
  expect(styles.task).toMatchObject({ "margin-top": "0px", width: styles.task.height });
  // On the line's middle: its top on the line's top,
  // moved down half the room the line has round it.
  expect(styles.task["vertical-align"]).toBe("top");
  // A line's 10 px, then a rule and 16 px for each level.
  expect(styles.quote["padding-left"]).toBe("29px");
  expect(styles.quote["background-image"]).toMatch(/^linear-gradient/);
  expect(styles.nestedQuote["padding-left"]).toBe("48px");
  expect(styles.nestedQuote["background-position"]).toBe("10px 0px, 29px 0px");
  // Code blocks: the background and font on the block's lines, the reduced
  // fence line, and the language's highlighting, from a chunk that loaded
  // once the document was open.
  expect(styles.codeLine["background-color"]).toBe("rgba(0, 0, 0, 0.04)");
  expect(styles.codeLine["font-family"]).toMatch(/^ui-monospace,/);
  expect(styles.fence["overflow-y"]).toBe("hidden");
  expect(styles.fence["border-top-left-radius"]).toBe("6px");
  expect(parseFloat(styles.fence.height)).toBeCloseTo(
    parseFloat(styles.codeLine.height) / 2,
    0,
  );
  expect(styles.keyword.color).toBe("rgb(119, 0, 136)");
  expect(beforeOpen).not.toContain(rustChunk);
  expect(requested).toContain(rustChunk);
  // Images: the local one loaded from the URL convertFileSrc gave for the
  // path image_file returned, at its size, scaled down only if wider than
  // the line; the http: one, which the app refuses, drawn broken.
  expect(styles.image).toMatchObject({
    "max-width": "100%",
    "vertical-align": "bottom",
    width: "120px",
    height: "80px",
  });
  expect(styles.brokenImage).toMatchObject({
    color: "rgb(107, 107, 107)",
    "border-top-style": "dashed",
    "border-top-color": "rgb(154, 154, 154)",
  });
  expect(
    await page
      .locator(".cm-lp-image img")
      .evaluate((img: HTMLImageElement) => [img.naturalWidth, img.src]),
  ).toEqual([120, `${origin}/images/fake/pic.png`]);
  expect(await page.evaluate(() => window.cspTest.images)).toEqual(["pic.png"]);
  expect(requested).toContain("/images/fake/pic.png");
  // Tables: drawn in place of their lines, in a block that scrolls
  // sideways, with livePreview/tables.ts's cell padding and rule colour, a
  // semibold header row, the delimiter row's alignment, and a cell's bold
  // face.
  expect(styles.table).toMatchObject({ "overflow-x": "auto", "padding-left": "10px" });
  expect(styles.tableElement["border-collapse"]).toBe("collapse");
  expect(styles.tableCell).toMatchObject({
    "border-top-style": "solid",
    "border-top-color": "rgb(227, 227, 230)",
    "text-align": "left",
  });
  expect(parseFloat(styles.tableCell["padding-left"])).toBeCloseTo(14, 2);
  expect(styles.tableHeader["font-weight"]).toBe("600");
  expect(styles.tableRight["text-align"]).toBe("right");
  expect(styles.tableStrong["font-weight"]).toBe("700");
  // The quoted one: in its line, which has the quote's rule and indent.
  expect(styles.quotedTable).toMatchObject({
    display: "inline-block",
    "vertical-align": "top",
    "max-width": "100%",
    "padding-left": "0px",
    "overflow-x": "auto",
  });
  expect(styles.quotedTableCell["text-align"]).toBe("center");
  expect(styles.quotedTableLine["padding-left"]).toBe("29px");
  expect(styles.quotedTableLine["background-image"]).toMatch(/^linear-gradient/);
  expect(
    await page
      .locator(".cm-lp-table tr")
      .evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent))),
  ).toEqual([
    ["Left", "Right"],
    ["cell", "tick"],
    ["Centred"],
    ["x"],
  ]);
  expect(styles).toEqual(unrestricted);
  // And its hidden syntax. The caret is on the heading's line, which shows
  // its `#`.
  expect(await lineTexts(page)).toEqual([
    "# Heading",
    "",
    "Paragraph with struck and bold text.",
    "",
    "A code span and a link.",
    "",
    "• item",
    "task",
    "",
    "1. first",
    "",
    "quoted",
    "nested",
    "",
    "",
    "fn main() {}",
    "",
    "",
    " remote",
    "",
    "",
    "Centredx",
    "",
  ]);

  // Control: the policy is in force on this page. An inline <style> is
  // blocked and reported.
  const inline = await page.evaluate(
    () =>
      new Promise<{ applied: boolean; violation: string }>((done) => {
        const style = document.createElement("style");
        style.textContent = ".csp-control { color: red }";
        window.addEventListener(
          "securitypolicyviolation",
          (e) =>
            done({
              applied: style.sheet !== null,
              violation: `${e.effectiveDirective} ${e.blockedURI}`,
            }),
          { once: true },
        );
        document.head.append(style);
      }),
  );
  expect(inline).toEqual({
    applied: false,
    violation: "style-src-elem inline",
  });
  expect(errors).toEqual([]);
  expect(controlErrors).toEqual([]);
});

/** The properties the dark theme changes; it changes nothing else. */
const THEMED = new Set([
  "color",
  "background-color",
  "background-image",
  "border-top-color",
  "caret-color",
  "color-scheme",
]);

/** Each probe's properties, without THEMED's. */
const unthemed = (styles: Record<string, Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(styles).map(([name, props]) => [
      name,
      Object.fromEntries(
        Object.entries(props).filter(([prop]) => !THEMED.has(prop)),
      ),
    ]),
  );

test("built app under the desktop CSP, dark theme: its styles apply as they do without it, switching to light changes only colours, and nothing is blocked", async ({
  page,
  context,
}, testInfo) => {
  // The Dark choice, kept from an earlier run (src/theme.ts).
  await context.addInitScript(() =>
    localStorage.setItem("anothermd.theme", "dark"),
  );
  const { errors } = await openBuiltApp(page, true);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const styles = await computedStyles(page);
  const sources = await styleSources(page);

  const control = await context.newPage();
  const { errors: controlErrors } = await openBuiltApp(control, false);
  const unrestricted = await computedStyles(control);
  await control.close();

  console.log(
    `[${testInfo.project.name}] dark, computed under the policy: ${JSON.stringify(styles)}`,
  );
  expect(await page.evaluate(() => window.cspTest.violations)).toEqual([]);
  expect(sources).toMatchObject({
    inShadowRoot: true,
    documentStyleElements: 0,
    shadowStyleElements: 0,
  });
  // src/editor/theme.ts: the chosen text and background colours, and One
  // Dark's highlight style: here a heading's text, the text's colour, its
  // `#` (the caret is on its line), muted, and Rust's `fn`.
  expect(styles.editor).toMatchObject({
    color: "rgb(227, 227, 227)",
    "background-color": "rgb(30, 30, 30)",
    "color-scheme": "dark",
  });
  expect(
    await page
      .locator(".cm-line", { hasText: "Heading" })
      .locator("span", { hasText: "Heading" })
      .last()
      .evaluate((el) => getComputedStyle(el).color),
  ).toBe("rgb(227, 227, 227)");
  expect(styles.heading.color).toBe("rgb(154, 154, 154)");
  expect(styles.keyword.color).toBe("rgb(198, 120, 221)");
  // Live preview's colours in dark.
  expect(styles.code["background-color"]).toBe("rgba(255, 255, 255, 0.055)");
  expect(styles.link.color).toBe("rgb(98, 171, 245)");
  expect(styles.bullet.color).toBe("rgb(160, 160, 160)");
  expect(styles.number.color).toBe("rgb(160, 160, 160)");
  expect(styles.task["color-scheme"]).toBe("dark");
  expect(styles.nestedQuote["background-image"]).toBe(
    "linear-gradient(rgb(74, 74, 74), rgb(74, 74, 74)), linear-gradient(rgb(74, 74, 74), rgb(74, 74, 74))",
  );
  expect(styles.codeLine["background-color"]).toBe("rgba(255, 255, 255, 0.055)");
  expect(styles.brokenImage).toMatchObject({
    color: "rgb(160, 160, 160)",
    "border-top-style": "dashed",
    "border-top-color": "rgb(160, 160, 160)",
  });
  expect(styles.tableCell).toMatchObject({
    "border-top-style": "solid",
    "border-top-color": "rgb(58, 58, 58)",
  });
  // The page around the editor (src/index.css): #1e1e1e.
  expect(
    await page
      .locator("html")
      .evaluate((el) => [
        getComputedStyle(el).backgroundColor,
        getComputedStyle(el).colorScheme,
      ]),
  ).toEqual(["rgb(30, 30, 30)", "dark"]);
  expect(styles).toEqual(unrestricted);

  // Light, live, under the policy: only the colours change (neither style
  // underlines a heading). Chosen in the settings screen, which is under
  // the policy too: a dialog of buttons, with no violation.
  await chooseTheme(page, "Light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const light = await computedStyles(page);
  expect(light.editor["background-color"]).toBe("rgb(255, 255, 255)");
  expect(light.link.color).toBe("rgb(15, 108, 189)");
  expect(light.keyword.color).toBe("rgb(119, 0, 136)");
  expect(light.heading["text-decoration-line"]).toBe("none");
  expect(unthemed(light)).toEqual(unthemed(styles));
  // Each of its categories, with both drop-downs' lists open: buttons and
  // lists of their own, no <select>, which WebKit reports a violation for
  // (src/SettingControls.tsx).
  await openSettings(page);
  for (const name of CATEGORIES) {
    await showCategory(page, name);
    for (const each of ["Line width", "Margins"] as const)
      if ((await dropDown(page, each).count()) > 0) {
        await dropDown(page, each).click();
        await expect(page.getByRole("listbox")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("listbox")).toHaveCount(0);
      }
  }
  await expect(page.locator("select")).toHaveCount(0);
  await closeSettings(page);
  expect(await page.evaluate(() => window.cspTest.violations)).toEqual([]);
  expect(errors).toEqual([]);
  expect(controlErrors).toEqual([]);
});

// The first frame: public/theme.js sets the page's theme in <head>, and
// src/index.css, linked from <head>, holds rendering back until it has
// loaded, so the first frame is drawn in the theme. A requestAnimationFrame
// callback queued before any of the page's scripts runs just before that
// frame is drawn, and reads what it will show.
for (const [os, stored, theme] of [
  ["light", "dark", "dark"],
  ["dark", null, "dark"],
  ["dark", "light", "light"],
  ["light", null, "light"],
] as const)
  test(`built app under the desktop CSP: with the OS ${os} and ${stored ? `${stored} chosen` : "nothing chosen"}, the first frame is ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: os });
    await page.addInitScript((stored) => {
      if (stored) localStorage.setItem("anothermd.theme", stored);
      const violations: string[] = [];
      window.addEventListener("securitypolicyviolation", (e) =>
        violations.push(`${e.effectiveDirective} ${e.blockedURI}`),
      );
      requestAnimationFrame(() => {
        const root = getComputedStyle(document.documentElement);
        window.firstFrame = {
          theme: document.documentElement.dataset.theme ?? null,
          background: root.backgroundColor,
          colorScheme: root.colorScheme,
          appStarted:
            (document.getElementById("root")?.childElementCount ?? 0) > 0,
        };
        window.firstFrameViolations = violations;
      });
    }, stored);
    await page.goto(`${origin}/`);
    const firstFrame = await (
      await page.waitForFunction(() => window.firstFrame)
    ).jsonValue();
    console.log(
      `[${testInfo.project.name}] first frame, OS ${os}, ${stored ?? "nothing"} chosen: ${JSON.stringify(firstFrame)}`,
    );
    expect(firstFrame).toMatchObject(
      theme === "dark"
        ? { theme, background: "rgb(30, 30, 30)", colorScheme: "dark" }
        : { theme, background: "rgb(255, 255, 255)", colorScheme: "light" },
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    expect(await page.evaluate(() => window.firstFrameViolations)).toEqual([]);
  });

test("built app under the desktop CSP: typing, list continuation, a checkbox and Save work, and nothing is blocked", async ({
  page,
}) => {
  const { errors } = await openBuiltApp(page, true);
  await page.locator(".cm-line", { hasText: "Paragraph" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.locator(".cm-line", { hasText: "item" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("next");
  await page.locator("input.cm-lp-task").click();
  await page.keyboard.press("Control+s");
  const expected =
    "# Heading\n\nParagraph with ~~struck~~ and **bold** text.!\n\nA `code` span and a [link](http://example.com/).\n\n- item\n- next\n- [x] task\n\n1. first\n\n> quoted\n> > nested\n\n```rust\nfn main() {}\n```\n\n![pattern](pic.png) ![remote](http://example.com/x.png)\n\n| Left | Right |\n| :--- | ----: |\n| **cell** | `tick` |\n\n> | Centred |\n> | :-----: |\n> | x |\n";
  await expectSaved(page.getByRole("status"), new TextEncoder().encode(expected).length);
  expect(await page.evaluate(() => window.cspTest)).toEqual({
    violations: [],
    saves: [expected],
    images: ["pic.png"],
  });
  expect(errors).toEqual([]);
});

test("built app under the desktop CSP: an image from an origin img-src doesn't allow is blocked and drawn broken", async ({
  page,
}) => {
  // Another origin: the same server, by a name the policy's 'self' isn't.
  const elsewhere = origin.replace("127.0.0.1", "localhost");
  const doc = "Images:\n\n![allowed](pic.png)\n\n![blocked](elsewhere.png)\n";
  const { errors } = await openBuiltApp(page, true, doc, elsewhere);
  const blocked = `${elsewhere}/images/elsewhere/pic.png`;
  await expect
    .poll(() => page.evaluate(() => window.cspTest.violations))
    .toEqual([`img-src ${blocked}`]);
  const drawn = await page.locator(".cm-lp-image").evaluateAll((els) =>
    els.map((el) => ({
      broken: el.classList.contains("cm-lp-image-broken"),
      text: el.textContent,
      naturalWidth: el.querySelector("img")?.naturalWidth ?? null,
    })),
  );
  expect(drawn).toEqual([
    { broken: false, text: "", naturalWidth: 120 },
    { broken: true, text: "blocked", naturalWidth: null },
  ]);
  expect(await page.evaluate(() => window.cspTest.images)).toEqual([
    "pic.png",
    "elsewhere.png",
  ]);
  // Blocked before it was sent: the server, which answers to both names,
  // served the allowed image and never got the blocked one.
  expect(received).toContain("/images/fake/pic.png");
  expect(received).not.toContain("/images/elsewhere/pic.png");
  expect(errors).toEqual([]);
});

test("built app under the desktop CSP: File and Open recent open over the editor with their styles, the title row's icon loads, and nothing is blocked", async ({
  page,
}) => {
  const { errors } = await openBuiltApp(page, true);
  // The app's icon, from the app's own files, never inlined as a `data:`
  // image, which the policy blocks: neither its 16-pixel drawing nor the 24
  // and 32 in its `srcset`.
  const icon = await page.locator(".title-icon").evaluate((img: HTMLImageElement) => ({
    loaded: img.complete && img.naturalWidth > 0,
    inline: [img.src, ...img.srcset.split(",")].some((url) => url.trim().startsWith("data:")),
  }));
  expect(icon).toEqual({ loaded: true, inline: false });
  await page.getByRole("menubar").getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open recent", exact: true }).hover();
  const menu = page.getByRole("menu", { name: "Open recent" });
  await expect(menu.getByRole("menuitem", { name: "csp.md, in /fake" })).toBeVisible();
  // src/index.css's rules apply: placed beside its item, over the editor,
  // as the design draws a menu.
  const styles = await menu.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      position: style.position,
      zIndex: style.zIndex,
      background: style.backgroundColor,
      radius: style.borderTopLeftRadius,
    };
  });
  expect(styles).toEqual({
    position: "absolute",
    zIndex: "1000",
    background: "rgb(255, 255, 255)",
    radius: "8px",
  });
  expect(await page.evaluate(() => window.cspTest.violations)).toEqual([]);
  expect(errors).toEqual([]);
});

/**
 * A document for the print view: a heading that a link names, math, a code
 * block, a table, a local image, an https: one, and two that neither live
 * preview nor the view may load.
 */
const PRINT_DOC =
  "# Printed\n\n[To the heading](#printed) and $a_i\\,b_i$.\n\n$$\nx &= y \\\\\nz\n$$\n\n```rust\nfn main() {}\n```\n\n| Left | Right |\n| :--- | ----: |\n| **cell** | `tick` |\n\n![pattern](pic.png) ![plain](http://plain.test/x.png) ![asset](asset://localhost/%2Ffake%2Fsecret.png)\n";

/**
 * What the print view shows in print: the computed styles of its text, a
 * heading, math, a code block's keyword and a table's cells; the page
 * rule the document has; and its images.
 */
function printView() {
  const host = document.querySelector(".md-print-view");
  const root = host?.shadowRoot;
  if (!host || !root) throw new Error("no print view");
  const style = (selector: string) => {
    const element = root.querySelector(selector);
    if (!element) throw new Error(`no ${selector} in the print view`);
    const computed = getComputedStyle(element);
    return Object.fromEntries(
      [
        "display",
        "font-family",
        "font-size",
        "font-weight",
        "color",
        "background-color",
        "white-space",
        "text-align",
        "margin-top",
        "padding-left",
        "border-bottom-width",
      ].map((property) => [property, computed.getPropertyValue(property)]),
    );
  };
  return {
    shown: getComputedStyle(host).display,
    app: getComputedStyle(document.getElementById("root") as Element).display,
    styles: Object.fromEntries(
      [
        ".md-export",
        "h1",
        "p",
        "a",
        "span.md-math",
        "pre.md-math",
        "pre.md-code",
        "pre.md-code span",
        "th",
        "td.md-right",
        "td code",
      ].map((selector) => [selector, style(selector)]),
    ),
    page: document.adoptedStyleSheets
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule) => rule instanceof CSSPageRule)
      .map((rule) => rule.cssText.replace(/\s+/g, " ")),
    images: [...root.querySelectorAll("img")].map((image) => ({
      alt: image.alt,
      src: image.getAttribute("src"),
      width: image.naturalWidth,
    })),
    anchors: [...host.children].map((anchor) => anchor.id),
    title: document.title,
  };
}

test("built app under the desktop CSP: Print… shows the print view with the export's styles, its page rule and its images, as without the policy, and nothing is blocked", async ({
  page,
  context,
}) => {
  // The https: image, answered here and not by the network.
  await context.route("https://remote.test/**", async (route) =>
    route.fulfill({ contentType: "image/png", body: await readFile(PATTERN) }),
  );
  const doc = `${PRINT_DOC}\n![remote](https://remote.test/a.png)\n`;
  const printed = async (target: Page, withPolicy: boolean) => {
    const { errors } = await openBuiltApp(target, withPolicy, doc);
    await target.keyboard.press("Control+p");
    // The two images live preview refuses are printed without, and named.
    await expect(target.getByRole("status")).toHaveText(
      "Opened the print dialog. 2 images were left out.",
    );
    await target.emulateMedia({ media: "print" });
    return { errors, view: await target.evaluate(printView) };
  };
  const { errors, view } = await printed(page, true);
  const control = await context.newPage();
  const free = await printed(control, false);

  // In print the view shows and the app doesn't (src/export/print.css,
  // which `vite build` links from <head>).
  expect(view.shown).toBe("block");
  expect(view.app).toBe("none");
  // The export's own rules apply, from the sheet its shadow root adopts:
  // the text in the system's UI font at 16 px, a larger, bold heading, math
  // with its white space kept, a code block on its background with its
  // keyword coloured, and a table's cells.
  expect(view.styles.p["font-size"]).toBe("16px");
  expect(view.styles.p["font-family"]).toMatch(/^"?Segoe UI Variable Text"?,/);
  expect(parseFloat(view.styles.h1["font-size"])).toBeGreaterThan(16);
  expect(view.styles.h1["font-weight"]).toBe("700");
  expect(view.styles["span.md-math"]["white-space"]).toBe("break-spaces");
  expect(view.styles["pre.md-math"]["white-space"]).toBe("break-spaces");
  expect(view.styles["pre.md-code"]["background-color"]).not.toBe("rgba(0, 0, 0, 0)");
  expect(view.styles["pre.md-code span"].color).not.toBe(view.styles.p.color);
  expect(view.styles["td.md-right"]["text-align"]).toBe("right");
  expect(view.styles.a.color).not.toBe(view.styles.p.color);
  // Every one of them as without the policy.
  expect(view.styles).toEqual(free.view.styles);
  // The page's size and margins, in a sheet the document adopts.
  expect(view.page.join(" ")).toMatch(/size:\s*210mm 297mm/);
  expect(view.page.join(" ")).toMatch(/margin:\s*25\.4mm/);
  expect(view.page).toEqual(free.view.page);
  // The local image and the https: one have loaded; the two that live
  // preview refuses have no source, so the policy has nothing to block.
  expect(view.images).toEqual([
    { alt: "pattern", src: `${origin}/images/fake/pic.png`, width: 120 },
    { alt: "plain", src: null, width: 0 },
    { alt: "asset", src: null, width: 0 },
    { alt: "remote", src: "https://remote.test/a.png", width: 120 },
  ]);
  expect(view.images).toEqual(free.view.images);
  expect(view.anchors).toEqual(["printed"]);
  expect(view.title).toBe("csp");
  expect(await page.evaluate(() => window.cspTest.violations)).toEqual([]);
  // Rust was asked for the local image twice, by the editor and by the
  // view, and for no other.
  expect(await page.evaluate(() => window.cspTest.images)).toEqual(["pic.png", "pic.png"]);
  expect(errors).toEqual([]);
  expect(free.errors).toEqual([]);
  await control.close();
});
