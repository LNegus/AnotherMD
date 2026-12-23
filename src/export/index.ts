// Export in the app: the Export menu's HTML…, PDF… and
// Print… (src/ExportMenu.tsx), and Ctrl+P, from a tab's text to Rust, and
// what the tab's status line says of it. The controller hands over the
// tab (src/document.ts, `exportActive()`) and shows what this gives back.
//
// - HTML…: the tab's text, rendered (render.ts, `renderExport`)
//   with both themes, following the reader's light or dark setting, the
//   file's name as the title unless the front matter has one
//   (frontMatter.ts), and the settings' page, then sent to Rust's
//   `export_html` (src/files.ts, `exportHtml`), which asks where to save
//   it and puts the local images inside it. Front matter is left out of
//   all three entries' pages.
// - PDF…: the same text, in the print view, light, on the settings'
//   page, with the page titled as the HTML export is, which the PDF takes
//   as its title, then `export_pdf` with that page (print.ts,
//   `exportAsPdf`): a file on Windows, the system print dialog on macOS
//   and Linux.
// - Print…: the same print view, then the system print dialog on every
//   platform (print.ts, `openPrintDialog`).
//
// The text is the tab's as it is when the export starts, unsaved changes
// included: the editor's getMarkdown(), which reads and changes nothing.
// The editor's text size never reaches an export: the renderer doesn't
// look at the editor, and the print view takes nothing from the app's
// page (print.ts).
//
// One at a time. From the moment one starts until Rust has replied, or it
// has failed or been cancelled, another asked for, Print… included, is
// ignored: it does nothing and says nothing. Nothing else waits for one:
// typing, switching tabs, saving and closing tabs go on meanwhile, since
// an export holds nothing of the tab's and changes nothing about it.
//
// The status line, as Save's (`ExportReport`):
// - "Exported notes.html", or notes.pdf, by the name of the file written,
//   with its whole path and size in the tooltip.
// - When a print dialog opened (PDF… on macOS and Linux, and Print…
//   everywhere), that it did: the app can't tell whether anything was
//   printed or saved, nor when the dialog closes.
// - What was left out: nothing is dropped silently.
//   - Images: how many, with each one's source and why in the tooltip.
//     For HTML, those Rust didn't put inside the file
//     (`ExportedHtml.left`): it couldn't, or the file would have passed
//     its total size (src-tauri/src/export.rs, TOTAL_LIMIT). For PDF…
//     and Print…, each image the print view printed without: refused by
//     the tab's image hook, failed to load, still loading when the view
//     stopped waiting, or with a source that is neither local nor https:
//     (print.ts, "What is left out").
//   - Blocks nested past the export's limit, kept as typed (markdown.ts,
//     "Nesting"): how many, with the line each starts on in the tooltip.
// - Why, if it failed; and if the tab closed meanwhile, that, since Rust
//   refuses a closed document and the print view stops for one (print.ts,
//   CLOSED). The controller says it in the status line that is shown by
//   then, the tab's own being gone.
// - Nothing if it was cancelled.
//
// Nothing here runs per keystroke: only when the user exports.
import type { ImageURL } from "../editor/index.ts";
import { exportHtml } from "../files.ts";
import { tauriImageURL } from "../images.ts";
import { exportPage } from "../settings.ts";
import { MAX_BLOCK_NESTING } from "./markdown.ts";
import { exportAsPdf, openPrintDialog, type PrintLeft, removePrintView } from "./print.ts";
import { renderExport } from "./render.ts";

/** The Export menu's entries: HTML…, PDF… and Print…. */
export type ExportKind = "html" | "pdf" | "print";

/** The tab to export, as the controller hands it over. */
export interface ExportTab {
  /** Its document, by the id Rust gave it. */
  id: number;
  /** Its file, as Rust gave its path; null while untitled. */
  path: string | null;
  /** Its name in the tab bar, for the status line: `notes.md`, `Untitled 2`. */
  name: string;
  /** Its text as it is now: the editor's getMarkdown(). */
  read: () => Promise<string>;
  /** Whether it has closed since. */
  closed: () => boolean;
  /** Where its local images load from: `tauriImageURL(id)` unless given. */
  imageURL?: ImageURL;
}

/** What the status line says of an export, and its tooltip. */
export interface ExportReport {
  status: string;
  /** The tooltip: the status with what it leaves out. */
  tip: string;
}

/** Whether an export is under way, so that another is ignored. */
let running = false;

/**
 * Export `tab` as `kind` says. Resolves to what its status line says, or
 * to null, saying nothing, if the user cancelled, or another export was
 * under way, which leaves this one undone. Never rejects: a failure is a
 * report that says why. Changes nothing about the tab.
 */
export async function runExport(
  kind: ExportKind,
  tab: ExportTab,
): Promise<ExportReport | null> {
  if (running) return null;
  running = true;
  try {
    return await exportNow(kind, tab);
  } catch (err) {
    return failed(kind, tab, err);
  } finally {
    running = false;
  }
}

/** For the controller to call when tab `id` closes: its print view goes. */
export function exportTabClosed(id: number): void {
  removePrintView(id);
}

async function exportNow(kind: ExportKind, tab: ExportTab): Promise<ExportReport | null> {
  const text = await tab.read();
  const page = exportPage();
  const title = tab.path === null ? "" : withoutExtension(fileName(tab.path));
  if (kind === "html") {
    const { chunks, images, typed } = await renderExport(text, {
      title,
      theme: "auto",
      page,
    });
    const written = await exportHtml(tab.id, chunks, images);
    return written && exported(written.path, written.bytes, { images: written.left, typed });
  }
  let left: PrintLeft = { images: [], typed: [] };
  const source = {
    id: tab.id,
    text,
    page,
    title,
    imageURL: tab.imageURL ?? tauriImageURL(tab.id),
    report: (found: PrintLeft) => (left = found),
  };
  if (kind === "pdf") {
    const reply = await exportAsPdf(source);
    if (reply === null) return null;
    if ("written" in reply) return exported(reply.written.path, reply.written.bytes, left);
    return withLeft(
      "Opened the print dialog, to save the PDF from",
      "The app can't tell whether a PDF was saved.",
      left,
    );
  }
  await openPrintDialog(source);
  return withLeft(
    "Opened the print dialog",
    "The app can't tell whether anything was printed or saved.",
    left,
  );
}

/** What the status line says of a file written at `path`. */
function exported(path: string, bytes: number, left: PrintLeft): ExportReport {
  return withLeft(`Exported ${fileName(path)}`, `${path}, ${bytes} bytes.`, left);
}

/** The most lines the tooltip names for the blocks kept as typed. */
const TYPED_LINES = 20;

/**
 * `status`, with how many images were left out and how many blocks were
 * kept as typed, if any, and a tooltip of the status, `more`, each image
 * left out, with why, and the lines the blocks kept as typed start on.
 */
function withLeft(status: string, more: string, left: PrintLeft): ExportReport {
  const { images, typed } = left;
  const counts = [
    images.length === 0
      ? null
      : images.length === 1
        ? "1 image was left out"
        : `${images.length} images were left out`,
    typed.length === 0
      ? null
      : typed.length === 1
        ? "1 deeply nested block was kept as text"
        : `${typed.length} deeply nested blocks were kept as text`,
  ].filter((count) => count !== null);
  if (counts.length === 0) return { status, tip: `${status}. ${more}` };
  const said = `${status}. ${capitalised(counts.join(", and "))}.`;
  const tip = [`${said} ${more}`];
  if (images.length > 0)
    tip.push(
      "",
      "Left out:",
      ...images.map(({ source, why }) => (why.includes(source) ? why : `${source}: ${why}`)),
    );
  if (typed.length > 0) {
    const shown = typed.slice(0, TYPED_LINES).join(", ");
    const more = typed.length > TYPED_LINES ? ` and ${typed.length - TYPED_LINES} more` : "";
    tip.push(
      "",
      `Kept as text, as typed: quotes and lists nest at most ${MAX_BLOCK_NESTING} levels in an export.`,
      `${typed.length === 1 ? "Line" : "Lines"} ${shown}${more}.`,
    );
  }
  return { status: said, tip: tip.join("\n") };
}

/** `text` with its first letter in capitals. */
const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the status line says of an export that failed with `err`. */
function failed(kind: ExportKind, tab: ExportTab, err: unknown): ExportReport {
  let status: string;
  if (tab.closed())
    status =
      kind === "print"
        ? `Nothing was printed: ${tab.name} was closed before it could be printed`
        : `Nothing was exported: ${tab.name} was closed before the export finished`;
  else
    status = `${kind === "html" ? "HTML export" : kind === "pdf" ? "PDF export" : "Print"} failed: ${reason(err)}`;
  return { status, tip: status };
}

/** `err` as a sentence: an Error's message, or what Rust replied. */
function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The file's name in `path`: after the last `/` or `\`. */
function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

/** `name` without its extension, if it has one: `notes.md` is `notes`. */
function withoutExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
