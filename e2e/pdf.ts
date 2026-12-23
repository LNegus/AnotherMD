// Reading a PDF that Chromium printed, with no PDF library, for
// e2e/printPdf.spec.ts. As e2e/exportPrint.spec.ts reads one: Chromium
// (Skia) writes each page and each link as an object in plain text, a page
// with its size and the links on it, and a link with its URL and its
// rectangle, in points from the page's bottom left. A link to a place in
// the document has that place's name instead, and the catalog's `/Dests`
// says where each named place is. Here also each page's text: its content
// stream, deflated, shows each run of text as a string of glyph numbers
// (`<…> Tj`, or several in `[…] TJ`), which is enough to tell whether two
// PDFs draw the same text, and how much.
import { inflateSync } from "node:zlib";

/** A link in a PDF: where it goes, its page, and its rectangle in pt. */
export interface PdfLink {
  url: string;
  /** From 1. */
  page: number;
  /** From the page's left and top edges. */
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PdfPage {
  /** Its size, in pt. */
  width: number;
  height: number;
  /** Each run of text it draws, as the glyphs' numbers, in order. */
  text: string[];
}

/** A link in a PDF that goes to a place in it: a named destination. */
export interface PdfJump {
  /** The destination's name, as the PDF writes it. */
  name: string;
  /** From 1. */
  page: number;
  /** Its rectangle in pt, from the page's left and top edges. */
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A place in a PDF that a link can go to. */
export interface PdfDestination {
  name: string;
  /** From 1. */
  page: number;
  /** In pt, from the page's left and top edges. */
  left: number;
  top: number;
}

export interface Pdf {
  pages: PdfPage[];
  links: PdfLink[];
  /**
   * The links to a place in the document (`<a href="#id">`), which
   * Chromium writes with a `/Dest`, and the places it names for them.
   */
  jumps: PdfJump[];
  destinations: PdfDestination[];
}

/** `bytes`, a PDF Chromium printed, read as the top of this file says. */
export function readPdf(bytes: Buffer): Pdf {
  const text = bytes.toString("latin1");
  const objects = new Map<string, string>();
  for (const [, id, body] of text.matchAll(/(?:^|\n)(\d+) 0 obj\n([\s\S]*?)\nendobj/g))
    objects.set(id, body);
  const refs = (list: string | undefined) =>
    [...(list ?? "").matchAll(/(\d+) 0 R/g)].map(([, id]) => id);
  // The pages, in order: the leaves of a tree, which has more than one
  // level from nine pages up.
  const leaves = (id: string): string[] => {
    const body = objects.get(id) ?? "";
    return /\/Type \/Pages\b/.test(body)
      ? refs(/\/Kids \[([^\]]*)\]/.exec(body)?.[1]).flatMap(leaves)
      : [id];
  };
  // A stream's bytes, inflated if they are deflated: as many as its
  // /Length says, where Chromium gives it. Not up to the line break before
  // `endstream`, since a deflated stream's last byte can be a carriage
  // return, which a pattern would take as part of that line break.
  const stream = (id: string) => {
    const body = objects.get(id) ?? "";
    const found = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(body);
    if (!found) return "";
    const length = /\/Length (\d+)\b(?! \d+ R)/.exec(body)?.[1];
    const start = found.index + found[0].indexOf("\n") + 1;
    const data = length === undefined ? found[1] : body.slice(start, start + Number(length));
    const raw = Buffer.from(data, "latin1");
    return /\/FlateDecode\b/.test(body) ? inflateSync(raw).toString("latin1") : data;
  };
  const catalog = [...objects.values()].find((body) => /\/Type \/Catalog\b/.test(body));
  const top = /\/Pages (\d+) 0 R/.exec(catalog ?? "")?.[1];
  if (!top) throw new Error("the PDF has no page tree");
  const pages: PdfPage[] = [];
  const links: PdfLink[] = [];
  const jumps: PdfJump[] = [];
  /** Each page's number and height, by its object's id. */
  const numbered = new Map<string, { page: number; height: number }>();
  for (const id of leaves(top)) {
    const body = objects.get(id) ?? "";
    const box = /\/MediaBox \[([^\]]*)\]/.exec(body)?.[1].split(" ").map(Number);
    if (!box) throw new Error(`page ${id} has no size`);
    const contents = refs(/\/Contents (\[[^\]]*\]|\d+ 0 R)/.exec(body)?.[1])
      .map(stream)
      .join("\n");
    const shown = [...contents.matchAll(/<([0-9A-Fa-f]*)>\s*Tj|\[([^\]]*)\]\s*TJ/g)].map(
      ([, one, several]) =>
        one ?? [...several.matchAll(/<([0-9A-Fa-f]*)>/g)].map(([, run]) => run).join(""),
    );
    pages.push({ width: box[2], height: box[3], text: shown });
    numbered.set(id, { page: pages.length, height: box[3] });
    for (const annotation of refs(/\/Annots \[([^\]]*)\]/.exec(body)?.[1])) {
      const link = objects.get(annotation) ?? "";
      const url = /\/URI \(([^)]*)\)/.exec(link)?.[1];
      const name = /\/Dest \/([^\s>/]+)/.exec(link)?.[1];
      const rect = /\/Rect \[([^\]]*)\]/.exec(link)?.[1].split(" ").map(Number);
      if (!rect) continue;
      const place = {
        page: pages.length,
        left: rect[0],
        top: box[3] - rect[3],
        right: rect[2],
        bottom: box[3] - rect[1],
      };
      if (url !== undefined) links.push({ url, ...place });
      else if (name !== undefined) jumps.push({ name, ...place });
    }
  }
  // The places: the catalog's `/Dests`, each a name, a page and a point.
  const named = objects.get(/\/Dests (\d+) 0 R/.exec(catalog ?? "")?.[1] ?? "") ?? "";
  const destinations: PdfDestination[] = [];
  for (const [, name, id, x, y] of named.matchAll(
    /\/([^\s>/[]+) \[(\d+) 0 R \/XYZ (\S+) (\S+) [^\]]*\]/g,
  )) {
    const on = numbered.get(id);
    if (on) destinations.push({ name, page: on.page, left: Number(x), top: on.height - Number(y) });
  }
  return { pages, links, jumps, destinations };
}

/** How many glyphs `pdf` draws in all. */
export const glyphs = (pdf: Pdf) =>
  pdf.pages.reduce(
    (count, page) => count + page.text.reduce((sum, run) => sum + run.length / 4, 0),
    0,
  );
