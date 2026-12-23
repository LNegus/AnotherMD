import { expect, type Page, type Route } from "@playwright/test";
import { choose } from "./menus.ts";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expectSaved } from "./saved.ts";

// A model of Rust's image rules (src-tauri/src/images.rs, "Images") behind
// Tauri's IPC and the asset protocol, for the specs of images in the real
// App (src/App.tsx, src/images.ts) with the CodeMirror engine:
// appImages.spec.ts and appFolderImages.spec.ts. Kept in Node, so that the
// route answering asset URLs can see it.
//
// The open document is /fake/notes.md, holding `contents`: as `open_file`
// read it, then as each `save_file` wrote it. `files` are the image files
// on the model's disk, by path: /fake/a.png beside the document,
// /fake/img/b.png below it, /up.png outside its folder.
// - `image_file` grants a source by either of Rust's two rules, or refuses
//   it. Either way, the file it names must be in `files`.
//   - The linked rule: the document has `](`, the source and `)`, a plain
//     stand-in for Rust's `linked_images`. Resolved against /fake, `..`
//     included, or taken as it is if it starts with `/`.
//   - The folder rule: the source's route, as text, stays inside /fake all
//     the way (a `..` only goes back up a folder the route went down), and
//     goes through no name starting with `.`. An absolute source counts if
//     it starts with /fake/. The model has no links.
//   A grant maps the source to its file's path, which `image_file` returns,
//   as `OpenFile::images` does. No percent escapes: the specs' sources have
//   none.
// - A save drops each grant whose source the saved document no longer has
//   (`OpenFile::saved`), folder-granted ones too.
// - The asset protocol answers 200 with bench/feature.md's test pattern for
//   a granted path, and 403 otherwise (`image_response`), deciding when it
//   answers. A response can be held: as for a request that reaches Rust
//   while a save holds the lock, or a load the browser hasn't finished,
//   which a cached image would hide.
// - A save's response can be held too, after Rust has applied it.

const ROOT = resolve(import.meta.dirname, "..");
const PNG = readFileSync(join(ROOT, "bench", "assets", "feature-image.png"));
const ASSET = "/__asset__";
/** The open document's folder. */
const FOLDER = "/fake";

/** A promise, and what settles it. */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

interface Args {
  openId?: number;
  contents?: string;
  reference?: string;
}

/**
 * The file `reference` names from FOLDER, `..` resolved as text, and
 * whether the folder rule allows the route there (images.rs, `route`).
 */
function resolveSource(reference: string) {
  const absolute = reference.startsWith("/");
  const names = absolute ? [] : FOLDER.split("/").filter(Boolean);
  for (const name of reference.split("/")) {
    if (name === "..") names.pop();
    else if (name !== "" && name !== ".") names.push(name);
  }
  const prefix = `${FOLDER}/`;
  let below: string | null = reference;
  if (absolute)
    below = reference.startsWith(prefix) ? reference.slice(prefix.length) : null;
  let inFolder = below !== null;
  const route: string[] = [];
  for (const name of below?.split("/") ?? []) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      if (route.pop() === undefined) inFolder = false;
    } else if (name.startsWith(".")) {
      inFolder = false;
    } else {
      route.push(name);
    }
  }
  return { path: `/${names.join("/")}`, inFolder };
}

export class ScopedRust {
  /** The document as Rust has it: as opened, then as last saved. */
  contents: string;
  /** The image files on the model's disk. */
  readonly files: Set<string>;
  /** Each granted source's file, less those saves dropped. */
  readonly granted = new Map<string, string>();
  /** Each `image_file`'s reference, in order. */
  readonly asked: string[] = [];
  /** Each `save_file`'s contents. */
  readonly saves: string[] = [];
  /** Each asset request's path, as it arrives. */
  readonly requested: string[] = [];
  /** Each asset response: its status and path. */
  readonly served: string[] = [];
  /** Responses to hold until their gate opens: the nth request, the nth save. */
  readonly holdAsset = new Map<number, Promise<void>>();
  readonly holdSave = new Map<number, Promise<void>>();

  constructor(contents: string, files: string[] = []) {
    this.contents = contents;
    this.files = new Set(files);
  }

  private links(reference: string) {
    return this.contents.includes(`](${reference})`);
  }

  async invoke(cmd: string, args: Args = {}) {
    // The page's generation (src-tauri/src/page.rs).
    if (cmd === "start_page") return 1;
    if (cmd === "open_file")
      return {
        kind: "opened",
        id: 1,
        path: `${FOLDER}/notes.md`,
        contents: this.contents,
        recovery: [],
      };
    // The one tab (src-tauri/src/document.rs, `set_tabs`).
    if (cmd === "set_tabs") return null;
    // No recovery copies (src-tauri/src/recovery.rs).
    if (cmd === "recovery_offers") return [];
    // No file passed to the app (src-tauri/src/passed.rs).
    if (cmd === "open_passed") return null;
    if (cmd === "save_file" && args.openId === 1 && args.contents !== undefined) {
      this.saves.push(args.contents);
      this.contents = args.contents;
      for (const reference of this.granted.keys())
        if (!this.links(reference)) this.granted.delete(reference);
      await this.holdSave.get(this.saves.length);
      return new TextEncoder().encode(args.contents).length;
    }
    if (cmd === "image_file" && args.openId === 1 && args.reference) {
      const { reference } = args;
      this.asked.push(reference);
      const { path, inFolder } = resolveSource(reference);
      if (!this.links(reference) && !inFolder)
        throw new Error(
          `${reference}: not an image the document links to, nor one in its folder that may load without a link`,
        );
      if (!this.files.has(path)) throw new Error(`${path}: No such file`);
      this.granted.set(reference, path);
      return path;
    }
    throw new Error(`unexpected command ${cmd}`);
  }

  async asset(route: Route) {
    const { pathname } = new URL(route.request().url());
    const path = decodeURIComponent(pathname.slice(ASSET.length));
    this.requested.push(path);
    await this.holdAsset.get(this.requested.length);
    const ok = [...this.granted.values()].includes(path);
    this.served.push(`${ok ? 200 : 403} ${path}`);
    await route.fulfill(
      ok
        ? { status: 200, contentType: "image/png", body: PNG }
        : { status: 403, body: "" },
    );
  }
}

declare global {
  interface Window {
    rustInvoke: (cmd: string, args?: Args) => Promise<unknown>;
  }
}

/** The App with `rust` behind Tauri's IPC and asset protocol, its file open. */
export async function openScoped(page: Page, rust: ScopedRust) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.exposeFunction("rustInvoke", (cmd: string, args?: Args) =>
    rust.invoke(cmd, args),
  );
  await page.route(`**${ASSET}/**`, (route) => rust.asset(route));
  await page.addInitScript((asset) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, args?: Args) => window.rustInvoke(cmd, args),
        convertFileSrc: (path: string) =>
          `${location.origin}${asset}${encodeURI(path)}`,
      },
    });
  }, ASSET);
  await page.goto("/");
  await choose(page, "File", "Open…");
  await expect(page.locator(".cm-content")).toBeVisible();
  return { errors };
}

/**
 * CodeMirror has parsed the whole document, so every line is drawn as live
 * preview draws it (e2e/appEditor.ts), and every image drawn has loaded or
 * been drawn broken.
 */
export async function settled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async (url) => {
        const editor = (await import(url)) as typeof import("./appEditor.ts");
        return editor.parsedToEnd();
      }, "/e2e/appEditor.ts"),
    )
    .toBe(true);
  await expect(page.locator(".cm-lp-image").first()).toBeAttached();
  await expect(page.locator(".cm-lp-image-loading")).toHaveCount(0);
}

/** Each image drawn: its alt text if it loaded, or its text if broken. */
export const images = (page: Page) =>
  page.locator(".cm-lp-image").evaluateAll((els) =>
    els.map((el) => {
      const img = el.querySelector("img");
      return img?.complete && img.naturalWidth === 120
        ? `loaded: ${img.alt}`
        : `broken: ${el.textContent}`;
    }),
  );

/** Type `markdown` in a paragraph of its own after the line "Intro". */
export async function typeAfterIntro(page: Page, markdown: string) {
  await page.locator(".cm-line", { hasText: "Intro" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type(markdown);
}

/** Delete from the end of the first line to the end of the document. */
export async function deleteAfterFirstLine(page: Page) {
  await page.locator(".cm-line", { hasText: "Intro" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Shift+End");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".cm-lp-image")).toHaveCount(0);
}

/** Put back what deleteAfterFirstLine() deleted. */
export async function undoDelete(page: Page, count = 1) {
  await page.locator(".cm-line", { hasText: "Intro" }).click();
  await page.keyboard.press("Control+z");
  await expect(page.locator(".cm-lp-image")).toHaveCount(count);
}

/** Press Save and wait for its status. */
export async function save(page: Page, bytes: number) {
  await choose(page, "File", "Save");
  await expectSaved(page.getByRole("status"), bytes);
}
