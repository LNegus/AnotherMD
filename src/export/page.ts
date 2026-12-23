// The page an export is laid out for: its size and margins, which the
// exported page's `@page` rule states (style.ts), the settings screen
// offers and the PDF export passes to Rust with each call. All lengths are
// millimetres.

/** A paper size. */
export type PageSize = "a4" | "letter";

/** How wide the margins are, the same on each side. */
export type PageMargins = "normal" | "narrow";

/** An export's page. */
export interface Page {
  size: PageSize;
  margins: PageMargins;
}

/** Each paper size, upright, in mm. Letter is 8.5 by 11 in. */
export const PAGE_SIZES: Readonly<Record<PageSize, { width: number; height: number }>> = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
};

/** Each margin, in mm: Normal is 1 in on each side, and Narrow 0.5 in. */
export const PAGE_MARGINS: Readonly<Record<PageMargins, number>> = {
  normal: 25.4,
  narrow: 12.7,
};

/** The page an export has until the settings say otherwise. */
export const DEFAULT_PAGE: Page = { size: "a4", margins: "normal" };

/** What is left of `page` inside its margins, in mm: where the text goes. */
export function textArea(page: Page): { width: number; height: number } {
  const { width, height } = PAGE_SIZES[page.size];
  const margin = PAGE_MARGINS[page.margins];
  return { width: width - 2 * margin, height: height - 2 * margin };
}
