// The print view: the export of one tab's text, put into
// the app's own page for the webview to print, and the two things that
// print it. PDF… (`exportAsPdf`) has Rust make a PDF of the page: written
// straight to a file on Windows, through the system print dialog on macOS
// and Linux. Print… (`openPrintDialog`) opens the system print dialog on
// every platform. Rust renders nothing for either (src-tauri/src/pdf.rs):
// the webview's own engine prints what this view holds, so a PDF looks
// like the HTML export and the live preview.
//
// The view is an element of its own in <body>, beside the app, with the
// export inside a shadow root: the exported body (render.ts, `renderBody`),
// with every `details` in it open, in an element with its root class,
// under the export's stylesheet for the light theme and the page given
// (`exportStyles`), adopted by the shadow root. So
// neither page's rules reach the other. Inherited values do cross a shadow
// root, so the host starts every property afresh (`all: initial`), and the
// export's root then sets its own font, size, line height and colours:
// nothing the app sets reaches the view, the editor's text size
// and the app's theme included. A PDF is always light. On screen the view
// never shows; in print, only it shows (print.css).
//
// Two of the export's rules can't work from inside a shadow root, `@page`,
// which only the document's own sheets give, and `@counter-style`, which
// has a name of its own. They go, as style.ts wrote them, into a sheet the
// document adopts while there is a view. With them goes a rule of this
// file's: an empty box in the middle of each page's top and bottom margin.
// Chromium (131 and later) leaves its own header and footer, the date, the
// title, the address and the page numbers, out of a page edge that has a
// margin box of the page's own, so a WebView2 print dialog that would add
// them doesn't; the margins stay the settings'. A webview without margin
// boxes drops the rule.
//
// The title. While the view is in the page, the page is titled as the
// HTML export would be (render.ts, `exportTitle`): by the front matter's
// title, or else the file's name, or Untitled. Chromium, and so WebView2
// on Windows, takes a page's title as its PDF's (e2e/printPdf.spec.ts);
// what a system print dialog makes of it is that dialog's own. The page
// has its own title back when the view goes. The window's title is
// Rust's, and doesn't follow the page's: the app asks Tauri for no
// handler of a page's title.
//
// No new CSP source: the sheets are constructed ones, which the policy
// doesn't govern, as the editor's are (src/editor/codemirror.ts), and the
// export has no inline style. Nothing of the document's is written
// as HTML but what src/html/'s allowlist rebuilds (markdown.ts, "Raw
// HTML"), and the body is parsed in a <template>, where nothing loads,
// before its images, Markdown's and HTML's, are given their sources.
//
// Images. Each image's source is decided as live preview decides it
// by src/images.ts's `imageSource`, on the
// source as the document has it, whatever wrote the image:
// - A local image asks the tab's own image hook, so it loads from the
//   asset URL Rust's `image_file` grants, by the rules the editor's images
//   load by; one the hook refuses has no source, and is drawn as its
//   alternative text.
// - An https: image loads from its URL, as the browser's parser spells it.
// - Any other has no source, and is drawn as its alternative text: http:,
//   data:, file:, the asset protocol's own addresses, any other scheme and
//   a network path. The view doesn't lean on the page's policy to refuse
//   them.
// The body is parsed with every source taken off first, so the view has
// no source the rule above didn't give it, and no stand-in for a local
// image's source that a document could write as its own: the local images
// are the ones `imageSource` calls local, in the order render.ts lists
// them, which is the order they were written in.
// Printing starts only once every image has loaded or failed. One still
// loading after IMAGE_WAIT is taken as failed, and loses its source, so a
// server that never answers can't hold an export up for ever.
//
// What is left out. Once the images have
// settled, and before Rust is asked, the view tells its caller
// (`PrintSource.report`) each image it prints without, each source once,
// in the document's order, with why: one the tab's hook refused (by its
// reason, or CANT_BE_SHOWN), one that failed to load (DIDNT_LOAD), one
// still loading, or still waiting for the hook, at IMAGE_WAIT
// (`stillLoading`), and one with a source other than a local or an https:
// one (NOT_PRINTED). An image with no source at all, as an `<img>` of the
// document's HTML whose source the allowlist dropped, has nothing to name
// and isn't told. With them go the lines where blocks nested too deep are
// kept as typed (render.ts, `typed`). index.ts says them in the status
// line.
//
// Links to a heading. The export's headings
// have ids (markdown.ts, "Heading ids"), and a link such as `#setup` goes
// to one. Chromium, and so WebView2, makes a link of a PDF go to a place
// in it only if the document itself, not a shadow root, has an element
// with that id, and a link to it (e2e/exportHeadingIds.spec.ts has what
// it writes with and without). So for each heading id the view's host has
// a child that is both: an empty `<a id href>`, drawn by a slot at the
// start of its heading, where it takes no room. An id the app's own page
// already has gets none, and a link to that heading goes nowhere in the
// PDF. The headings' own ids stay, inside the shadow root.
//
// One at a time. From the moment an export or a print starts until Rust
// has replied, no other can start: it is refused (BUSY), since the view
// the first is printing can't be replaced under it. On Windows that is
// until the PDF is written, the save dialog included.
//
// Afterwards. Once Windows replies that the PDF is written, or an export
// fails or is cancelled, the view is removed. A print dialog is another
// matter: Rust replies as soon as it has asked for one, before the user
// answers it and long before anything is printed, and nothing tells the
// webview when that is over. So after `{ dialog: true }` the view stays,
// hidden on screen, until the next export or print replaces it, or the
// app says its tab has closed (`removePrintView`). If the tab closes
// while an export is under way, the view goes when Rust replies instead.
//
// Nothing here touches the tab: not its editor, its text, its selection,
// its undo history or its unsaved changes. The caller reads the text and
// hands it over. And nothing runs per keystroke: only when the user
// exports or prints.
import "./print.css";

import type { ImageURL } from "../editor/index.ts";
import {
  exportPdf,
  type LeftImage,
  type PdfExport,
  type PrintDialog,
  printExport,
} from "../files.ts";
import { imageSource, tauriImageURL } from "../images.ts";
import type { Page } from "./page.ts";
import {
  EXPORT_ROOT,
  exportStyles,
  exportTitle,
  joinChunks,
  renderBody,
} from "./render.ts";

/** The class of the print view's element, a child of <body> (print.css). */
export const PRINT_VIEW = "md-print-view";

/** How long printing waits for the images, in ms, unless told otherwise. */
export const IMAGE_WAIT = 15_000;

/** Why a second export or print is refused while one is under way. */
export const BUSY =
  "Another export or print is still under way. Wait for it to finish, then try again.";

/** Why an export stops when its tab closes before Rust is asked. */
export const CLOSED =
  "The tab was closed before its export was ready, so nothing was exported or printed.";

/** Why a local image the tab's hook gave no URL for is left out. */
export const CANT_BE_SHOWN = "it can't be shown";

/** Why an image that failed to load is left out. */
export const DIDNT_LOAD = "it couldn't be loaded";

/** Why an image with a source that is neither local nor https: is left out. */
export const NOT_PRINTED = "only local and https: images are printed, as live preview shows them";

/** Why an image still loading after `wait` ms is left out. */
export const stillLoading = (wait: number) =>
  `it was still loading after ${wait / 1000} ${wait === 1000 ? "second" : "seconds"}`;

/** What a print leaves out of its document: see the top of this file. */
export interface PrintLeft {
  /** Each image printed without, each source once, in order, with why. */
  images: LeftImage[];
  /** The lines where blocks nested too deep start, kept as typed. */
  typed: number[];
}

/** What to print: a tab's text, as it is now. */
export interface PrintSource {
  /** The tab's document, by the id Rust gave it. */
  id: number;
  /** Its text: what the editor's getMarkdown() gives. */
  text: string;
  /** The paper, from the settings: its size and margins. */
  page: Page;
  /**
   * The file's name without its extension; empty or left out for an
   * untitled tab. The page's title while the view is in it, unless the
   * front matter has one (see "The title" at the top of this file).
   */
  title?: string;
  /**
   * Where its local images load from: the tab's own hook. Without one,
   * `tauriImageURL(id)`, which is what a tab's editor is mounted with
   * (src/document.ts).
   */
  imageURL?: ImageURL;
  /** How long to wait for the images, in ms: IMAGE_WAIT unless given. */
  imageWait?: number;
  /**
   * Told what the print leaves out, once, when its images have settled and
   * before Rust is asked: see "What is left out" at the top of this file.
   */
  report?: (left: PrintLeft) => void;
}

/** An export or a print under way. */
interface Flow {
  id: number;
  /** Its tab closed meanwhile: its view goes when Rust has replied. */
  doomed: boolean;
}

/** The print view in the page. */
interface View {
  /** The document it holds the export of. */
  id: number;
  host: HTMLElement;
  /** The export or print still using it, which alone removes it. */
  flow: Flow | null;
}

let flow: Flow | null = null;
let view: View | null = null;
/** The document's sheet for the view's `@page` and `@counter-style`. */
let pageSheet: CSSStyleSheet | null = null;
/** The page's own title, while the view has it titled by the export. */
let ownTitle: string | null = null;

/**
 * The host takes nothing from the app's page, and by itself shows only in
 * print: print.css says the same from outside, and hides the app. Its font
 * size is the browser's own, named as the keyword: the export's text is
 * `monospace` with no size, which is 13 px only under a size that is a
 * keyword's, and in WebKit `all: initial` alone doesn't count as one.
 */
const HOST_RULES =
  ":host{all:initial;font-size:medium;display:none}" +
  "@media print{:host{display:block}}" +
  // A heading's anchor (anchorHeadings): nothing of the app's page styles
  // it, and it is out of its heading's line, where the line starts.
  "::slotted(a){all:initial!important;position:absolute!important}";

/** What the slot of heading anchor `n` is called. */
const anchorSlot = (n: number) => `md-print-anchor-${n}`;

/**
 * Give `host`, the view's element, an anchor for each heading id in
 * `body`, and each such heading a slot that draws its anchor where the
 * heading starts: see "Links to a heading" at the top of this file. The
 * view before this one must be out of the page, so that its anchors don't
 * count as the page's own ids.
 */
function anchorHeadings(body: DocumentFragment, host: HTMLElement): void {
  let count = 0;
  for (const heading of body.querySelectorAll(":is(h1,h2,h3,h4,h5,h6)[id]")) {
    if (document.getElementById(heading.id)) continue;
    const slot = document.createElement("slot");
    slot.name = anchorSlot(count++);
    heading.prepend(slot);
    const anchor = document.createElement("a");
    anchor.id = heading.id;
    anchor.href = `#${heading.id}`;
    anchor.slot = slot.name;
    host.append(anchor);
  }
}

/**
 * An empty box in the top and the bottom margin of every page, which
 * keeps Chromium's own header and footer out of them (see the top of this
 * file). A rule of its own, so a webview that drops it keeps the export's.
 */
const NO_HEADER_OR_FOOTER =
  '@page{@top-center{content:""}@bottom-center{content:""}}';

/** The images of a body, by how they get their sources (`imagesOf`). */
interface BodyImages {
  /** The local images, in the order of their sources. */
  locals: HTMLImageElement[];
  /** Those with a source that is neither local nor https:, and that source. */
  refused: Map<HTMLImageElement, string>;
}

/**
 * Decide the source of every image in `body`, an export's body parsed
 * where nothing loads, with each local image's source as the document has
 * it (`sources`, in order): as the top of this file says. A local image is
 * left with no source, for `imagesSettled` to ask the hook about; an
 * https: one has its URL; any other has none. Returns the local images, in
 * the order of `sources`, and the others with no source, with the one they
 * were written with.
 *
 * render.ts cut the page at the images `imageSource` calls local, so the
 * ones found here are the same, one for one. If they ever weren't, a
 * picture could be drawn in another's place, so the export stops instead.
 */
function imagesOf(body: DocumentFragment, sources: readonly string[]): BodyImages {
  const locals: HTMLImageElement[] = [];
  const refused = new Map<HTMLImageElement, string>();
  for (const image of body.querySelectorAll("img")) {
    const written = image.getAttribute("src") ?? "";
    const source = imageSource(written);
    image.removeAttribute("src");
    if (source?.kind === "local") locals.push(image);
    else if (source?.kind === "remote") image.setAttribute("src", source.url);
    else if (written !== "") refused.set(image, written);
  }
  if (locals.length !== sources.length)
    throw new Error(
      `print: ${locals.length} local images in the view for ${sources.length} in the export`,
    );
  return { locals, refused };
}

/**
 * Take the view out of the page, its rules out of the document, and its
 * title off the page.
 */
function unmount(): void {
  view?.host.remove();
  view = null;
  pageSheet?.replaceSync("");
  if (ownTitle !== null) document.title = ownTitle;
  ownTitle = null;
}

/**
 * The rules of `styles`, the export's stylesheet, that only the document's own
 * sheets can give: `@page` and `@counter-style`, as written.
 */
function documentRules(styles: CSSStyleSheet): string {
  return [...styles.cssRules]
    .map((rule) => rule.cssText)
    .filter((text) => /^@(?:page|counter-style)\b/.test(text))
    .join("");
}

/**
 * Put `source`'s export in the page, as the print view, for `owner`, in
 * place of any view there, and wait until its images have loaded or
 * failed. Returns what it leaves out.
 */
async function show(source: PrintSource, owner: Flow): Promise<PrintLeft> {
  // Every `details` open: paper can't be clicked to open one.
  const { chunks, images, typed } = await renderBody(source.text, { openDetails: true });
  // Parsed where nothing loads, and every image's source decided there: a
  // local image gets its own below.
  const template = document.createElement("template");
  template.innerHTML = joinChunks(chunks, images);
  const { locals, refused } = imagesOf(template.content, images);

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(HOST_RULES + exportStyles("light", source.page));
  const host = document.createElement("div");
  host.className = PRINT_VIEW;
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sheet];
  const root = document.createElement("div");
  root.className = EXPORT_ROOT;
  shadow.append(root);

  unmount();
  if (!pageSheet) {
    pageSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageSheet];
  }
  pageSheet.replaceSync(documentRules(sheet) + NO_HEADER_OR_FOOTER);
  view = { id: source.id, host, flow: owner };
  anchorHeadings(template.content, host);
  document.body.append(host);
  ownTitle = document.title;
  document.title = exportTitle(source.text, source.title ?? "");
  // From here the https: images load.
  root.append(template.content);

  const imageURL = source.imageURL ?? tauriImageURL(source.id);
  const wait = source.imageWait ?? IMAGE_WAIT;
  const left = await imagesSettled(root, locals, images, imageURL, wait);
  // In the document's order, each source once.
  const said = new Set<string>();
  const leftOut: LeftImage[] = [];
  for (const image of root.querySelectorAll("img")) {
    const found = refused.has(image)
      ? { source: refused.get(image) ?? "", why: NOT_PRINTED }
      : left.get(image);
    if (found && !said.has(found.source)) {
      said.add(found.source);
      leftOut.push(found);
    }
  }
  return { images: leftOut, typed };
}

/**
 * Give each of `locals`, the local images in `root`, the URL `imageURL`
 * has for its source in `sources`, each source asked once, and wait until
 * every image in `root` has loaded or failed, or `wait` ms have passed.
 * An image still without an answer then, from the hook or from the
 * network, loses its source and gets none later: it has failed.
 *
 * Returns each image in `root` that has no picture by then, with its
 * source and why (see "What is left out" at the top of this file): a
 * local one by its source in `sources`, a remote one by its URL. Read the
 * moment the wait is over, so a hook or an image that answers later
 * changes nothing.
 */
async function imagesSettled(
  root: HTMLElement,
  locals: readonly HTMLImageElement[],
  sources: readonly string[],
  imageURL: ImageURL,
  wait: number,
): Promise<Map<HTMLImageElement, LeftImage>> {
  let over = false;
  const pending = new Set<HTMLImageElement>();
  const failed = new Set<HTMLImageElement>();
  /** Resolves once `image`, which is loading, has loaded or failed. */
  const settled = (image: HTMLImageElement) =>
    new Promise<void>((resolve) => {
      pending.add(image);
      const done = (event: Event) => {
        image.removeEventListener("load", done);
        image.removeEventListener("error", done);
        pending.delete(image);
        if (event.type === "error") failed.add(image);
        resolve();
      };
      image.addEventListener("load", done);
      image.addEventListener("error", done);
    });
  const asked = new Map<string, Promise<string | null>>();
  /** Why the hook refused each source it refused. */
  const refusals = new Map<string, string>();
  const urlOf = (source: string) => {
    let url = asked.get(source);
    if (!url) {
      // A hook that throws, or rejects, refuses the image.
      url = Promise.resolve()
        .then(() => imageURL(source))
        .then(
          (url) => {
            if (url === null) refusals.set(source, CANT_BE_SHOWN);
            return url;
          },
          (err: unknown) => {
            refusals.set(source, err instanceof Error ? err.message : String(err));
            return null;
          },
        );
      asked.set(source, url);
    }
    return url;
  };
  const local = new Set(locals);
  /** The local images whose hook hasn't answered yet. */
  const asking = new Set(locals);
  const work = [
    ...locals.map(async (image, i) => {
      const url = await urlOf(sources[i]);
      asking.delete(image);
      if (url === null || over) return;
      const loaded = settled(image);
      image.src = url;
      await loaded;
    }),
    // The rest have their sources, and began loading as they went in.
    ...[...root.querySelectorAll("img")]
      .filter((image) => !local.has(image) && !image.complete)
      .map(settled),
  ];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => (timer = setTimeout(resolve, wait)));
  await Promise.race([Promise.all(work), timeUp]);
  clearTimeout(timer);
  over = true;
  const left = new Map<HTMLImageElement, LeftImage>();
  const late = stillLoading(wait);
  locals.forEach((image, i) => {
    const source = sources[i];
    const why = asking.has(image)
      ? late
      : refusals.get(source) ??
        (pending.has(image) ? late : failed.has(image) ? DIDNT_LOAD : null);
    if (why !== null) left.set(image, { source, why });
  });
  for (const image of root.querySelectorAll("img"))
    if (!local.has(image) && (pending.has(image) || failed.has(image)))
      left.set(image, {
        source: image.getAttribute("src") ?? "",
        why: pending.has(image) ? late : DIDNT_LOAD,
      });
  for (const image of pending) image.removeAttribute("src");
  return left;
}

/**
 * Show `source` in the print view, have Rust print it with `command`, and
 * leave the view in the page afterwards only if `stays` says so of Rust's
 * reply, and the tab hasn't closed meanwhile.
 */
async function printing<T>(
  source: PrintSource,
  command: () => Promise<T>,
  stays: (reply: T) => boolean,
): Promise<T> {
  if (flow) throw new Error(BUSY);
  const mine: Flow = { id: source.id, doomed: false };
  flow = mine;
  let keep = false;
  try {
    const left = await show(source, mine);
    if (mine.doomed) throw new Error(CLOSED);
    source.report?.(left);
    const reply = await command();
    keep = stays(reply) && !mine.doomed;
    return reply;
  } finally {
    flow = null;
    // Only a view this export put there: if it failed before it had one,
    // an earlier print's view, whose dialog may still be up, stays.
    if (view?.flow === mine) {
      view.flow = null;
      if (!keep) unmount();
    }
  }
}

/**
 * PDF…: make a PDF of `source`. Puts its export in the print view, waits
 * for its images, and has Rust make the PDF (src/files.ts, `exportPdf`):
 * - Windows: Rust asks where to save, in its own dialog, and writes the
 *   PDF WebView2 prints. Resolves to `{ written: { path, bytes } }`, the
 *   path for display only, or to null if the user cancelled. Either way
 *   the view is gone by then.
 * - macOS and Linux: the system print dialog opens, for the user to save
 *   the PDF from. Resolves to `{ dialog: true }` at once, and the view
 *   stays, hidden on screen, for the dialog to print (see "Afterwards" at
 *   the top of this file).
 *
 * Rejects with a sentence saying why, with nothing written: BUSY while
 * another export or print is under way; CLOSED if `removePrintView` named
 * the tab before Rust was asked; and whatever `exportPdf` rejects with (a
 * closed document, a file a tab has open, a print or a write that failed).
 * The view is removed then.
 *
 * Changes nothing about the tab or its document.
 */
export function exportAsPdf(source: PrintSource): Promise<PdfExport | null> {
  return printing(
    source,
    () => exportPdf(source.id, source.page),
    (reply) => reply !== null && "dialog" in reply,
  );
}

/**
 * Print…: open the system print dialog on `source`'s export, on every
 * platform. Puts the export in the print view, waits for its images, and
 * has Rust open the dialog (src/files.ts, `printExport`). Resolves to
 * `{ dialog: true }` once the dialog has been asked for, and the view
 * stays, hidden on screen, for the dialog to print (see "Afterwards" at
 * the top of this file). The app writes nothing.
 *
 * Rejects with a sentence saying why: BUSY while another export or print
 * is under way; CLOSED if `removePrintView` named the tab before Rust was
 * asked; and whatever `printExport` rejects with (the dialog couldn't be
 * opened). The view is removed then.
 *
 * Changes nothing about the tab or its document.
 */
export function openPrintDialog(source: PrintSource): Promise<PrintDialog> {
  return printing(
    source,
    () => printExport(),
    () => true,
  );
}

/**
 * Take the print view out of the page if it holds document `id`'s export:
 * for the app to call when that tab closes. With no `id`, whatever it
 * holds. A view an export or print is still using goes when Rust has
 * replied instead, and an export of that tab that hasn't reached Rust yet
 * stops there (CLOSED). Does nothing if there is no such view.
 */
export function removePrintView(id?: number): void {
  if (flow && (id === undefined || flow.id === id)) flow.doomed = true;
  if (view && view.flow === null && (id === undefined || view.id === id))
    unmount();
}

/** Whether an export or a print is under way: another would be refused. */
export function printBusy(): boolean {
  return flow !== null;
}
