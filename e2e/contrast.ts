import type { Locator } from "@playwright/test";

// WCAG 2's contrast ratio of every piece of text an element draws, for the
// specs that check a theme's colours are readable: the editor's text
// (e2e/theme.spec.ts) and the settings screen's (e2e/settingsScreen.spec.ts).

/** A piece of text drawn on the page, and how readable it is. */
export interface TextContrast {
  text: string;
  /** In a heading's line, its level; in another line, body; else, page. */
  block: string;
  /** Inside a link's text, inside inline code. */
  link: boolean;
  code: boolean;
  /** WCAG 2's contrast ratio. */
  ratio: number;
}

/**
 * Every piece of text drawn in `locator`'s elements, with WCAG 2's contrast
 * ratio between its colour and what is behind it. Its colour is that of the
 * innermost element holding it, such as a highlight style's span inside
 * inline code. Behind it are that element's background and its ancestors',
 * across the editor's shadow root to the page, over a white canvas. Live
 * preview leaves hidden syntax out of the DOM, so all the text is drawn.
 */
export function textContrasts(locator: Locator): Promise<TextContrast[]> {
  return locator.evaluateAll((roots) => {
    const rgba = (css: string) => {
      const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? [];
      const [r, g, b, a = "1"] = parts.filter(Boolean);
      return [Number(r), Number(g), Number(b), Number(a)];
    };
    const over = (top: number[], below: number[]) =>
      [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3]));
    const behind = (el: Element) => {
      const layers: number[][] = [];
      for (let node: Element | null = el; node; ) {
        layers.push(rgba(getComputedStyle(node).backgroundColor));
        node =
          node.parentElement ??
          ((node.getRootNode() as Partial<ShadowRoot>).host || null);
      }
      let colour = [255, 255, 255];
      for (const layer of layers.reverse()) colour = over(layer, colour);
      return colour;
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out: TextContrast[] = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        const el = node.parentElement;
        if (!el || !text.replace(/[\s\u200b\ufeff]/g, "")) continue;
        const background = behind(el);
        const colour = over(rgba(getComputedStyle(el).color), background);
        const [hi, lo] = [luminance(colour), luminance(background)].sort(
          (x, y) => y - x,
        );
        const line = el.closest(".cm-line");
        const level = line && /\bcm-lp-h([1-6])\b/.exec(line.className)?.[1];
        out.push({
          text,
          block: !line ? "page" : level ? `h${level}` : "body",
          link: el.closest(".cm-lp-link") !== null,
          code: el.closest(".cm-lp-code") !== null,
          ratio: (hi + 0.05) / (lo + 0.05),
        });
      }
    }
    return out;
  });
}
