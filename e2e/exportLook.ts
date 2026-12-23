// For e2e/exportLook.spec.ts: functions that measure what a page draws,
// each standing alone, so page.evaluate() can run them in the harness
// page, on the mounted live preview, and in an exported page, whose policy
// loads no script. Each finds the document itself: in the mounted editor's
// shadow root in the harness, and in the <body> of an exported page.

/** How a piece of text is drawn. */
export interface TextLook {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  color: string;
  /** Underline, line-through: its own element's and those around it. */
  decorations: string[];
  /**
   * The backgrounds behind it that aren't transparent, the nearest first,
   * down to the page's, white unless something opaque covers it.
   */
  backgrounds: string[];
}

/** A word in a page: where its first letter is, and how it is drawn. */
export interface Word extends TextLook {
  word: string;
  top: number;
  left: number;
}

/** A run of a code block's line: its text and how it is drawn. */
export type CodeRun = [text: string, look: string];

/**
 * Each of `words`, where a page first draws it. Positions are in px from
 * the first word's, so where the document starts on the page doesn't
 * matter.
 */
export function measureWords(words: string[]): Word[] {
  const root: Node =
    document.querySelector("#host")?.firstElementChild?.shadowRoot ?? document.body;
  const transparent = (colour: string) =>
    colour === "transparent" || /,\s*0\)$/.test(colour) || /\/\s*0\)$/.test(colour);
  const opaque = (colour: string) => /^rgb\(/.test(colour) && !colour.includes("/");
  const look = (element: Element): TextLook => {
    const style = getComputedStyle(element);
    const decorations = new Set<string>();
    const backgrounds: string[] = [];
    for (let at: Element | null = element; at; ) {
      const own = getComputedStyle(at);
      for (const line of own.textDecorationLine.split(" "))
        if (line !== "none") decorations.add(line);
      if (!transparent(own.backgroundColor)) backgrounds.push(own.backgroundColor);
      at = at.parentElement ?? ((at.getRootNode() as Partial<ShadowRoot>).host || null);
    }
    if (!backgrounds.length || !opaque(backgrounds[backgrounds.length - 1]))
      backgrounds.push("rgb(255, 255, 255)");
    return {
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      color: style.color,
      decorations: [...decorations].sort(),
      backgrounds,
    };
  };
  const found = new Map<string, Word>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (const word of words) {
      const at = text.indexOf(word);
      if (at < 0 || found.has(word) || !node.parentElement) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const { top, left } = range.getBoundingClientRect();
      found.set(word, { word, top, left, ...look(node.parentElement) });
    }
  }
  const first = found.get(words[0]);
  return words.map((word) => {
    const measured = found.get(word);
    if (!measured || !first) throw new Error(`"${word}" isn't drawn`);
    return {
      ...measured,
      top: Math.round((measured.top - first.top) * 100) / 100,
      left: Math.round((measured.left - first.left) * 100) / 100,
    };
  });
}

/**
 * Every highlighted code block a page draws, each as its lines, and each
 * line as runs of text drawn alike: the colour, weight, slant and
 * decoration of each. White space has no look, and goes with the run
 * before it.
 * In the harness, a block's lines are live preview's code lines but for
 * its fences; in an exported page, a fenced block's <pre>.
 */
export function codeBlocks(): CodeRun[][][] {
  const editor = document.querySelector("#host")?.firstElementChild?.shadowRoot;
  const lookOf = (node: Node, top: Element) => {
    const element = node.parentElement;
    if (!element) return "";
    const style = getComputedStyle(element);
    const decorations = new Set<string>();
    for (let at: Element | null = element; at && at !== top.parentElement; at = at.parentElement)
      for (const line of getComputedStyle(at).textDecorationLine.split(" "))
        if (line !== "none") decorations.add(line);
    return [style.color, style.fontWeight, style.fontStyle, ...[...decorations].sort()].join(" ");
  };
  /** The lines of `top`'s text, as runs. */
  const linesOf = (top: Element): CodeRun[][] => {
    const lines: CodeRun[][] = [[]];
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const look = lookOf(node, top);
      (node.textContent ?? "").split("\n").forEach((piece, i) => {
        if (i > 0) lines.push([]);
        if (piece) lines[lines.length - 1].push([piece, look]);
      });
    }
    return lines;
  };
  /**
   * A line as runs drawn alike, whatever elements they were in. White
   * space has no look: it joins the run before it, and at the start of
   * the line the first one.
   */
  const joined = (line: CodeRun[]): CodeRun[] => {
    const out: CodeRun[] = [];
    let blank = "";
    for (const [text, look] of line)
      for (const ch of text) {
        const last = out[out.length - 1] as CodeRun | undefined;
        if (!ch.trim()) {
          if (last) last[0] += ch;
          else blank += ch;
        } else if (last?.[1] === look) last[0] += ch;
        else {
          out.push([blank + ch, look]);
          blank = "";
        }
      }
    if (blank) out.push([blank, ""]);
    return out;
  };
  const blocks: CodeRun[][][] = [];
  if (editor) {
    for (const line of editor.querySelectorAll(".cm-line.cm-lp-codeblock")) {
      if (line.classList.contains("cm-lp-codeblock-first")) blocks.push([]);
      if (line.classList.contains("cm-lp-fence")) continue;
      blocks[blocks.length - 1].push(joined(linesOf(line)[0]));
    }
  } else {
    for (const pre of document.querySelectorAll("pre.md-code:not(.md-indented)"))
      blocks.push(linesOf(pre).map(joined));
  }
  return blocks;
}

/** What a page draws that isn't text: markers, rules, boxes and borders. */
export interface Drawn {
  bullet: string;
  number: string;
  taskBoxes: { width: string; height: string; checked: boolean }[];
  quoteRule: { colour: string; width: string };
  cells: {
    tag: string;
    align: string;
    padding: string;
    border: string;
    weight: string;
  }[];
  codeBlock: { radius: string; height: number };
}

/** A page's markers, quote rule, checkboxes, table cells and code block. */
export function measureDrawn(): Drawn {
  const editor = document.querySelector("#host")?.firstElementChild?.shadowRoot;
  const one = (root: ParentNode, selector: string) => {
    const found = root.querySelector(selector);
    if (!found) throw new Error(`nothing matches ${selector}`);
    return found;
  };
  const cells = (root: ParentNode) =>
    [...root.querySelectorAll("th, td")].map((cell) => {
      const style = getComputedStyle(cell);
      return {
        tag: cell.tagName,
        align: style.textAlign,
        padding: style.padding,
        border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
        weight: style.fontWeight,
      };
    });
  const boxes = (root: ParentNode) =>
    [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => {
      const style = getComputedStyle(box);
      return { width: style.width, height: style.height, checked: box.checked };
    });
  if (editor) {
    // A number is text, drawn in its own element's colour.
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let number = "";
    for (let node = walker.nextNode(); node && !number; node = walker.nextNode())
      if (/^1\.$/.test(node.textContent ?? "") && node.parentElement)
        number = getComputedStyle(node.parentElement).color;
    // A quote's rule is a gradient of one colour on its line.
    const quote = getComputedStyle(one(editor, ".cm-lp-quote-1"));
    const lines = [...editor.querySelectorAll(".cm-line.cm-lp-codeblock")];
    const block = lines.slice(
      lines.findIndex((line) => line.classList.contains("cm-lp-codeblock-first")),
      lines.findIndex((line) => line.classList.contains("cm-lp-codeblock-last")) + 1,
    );
    return {
      bullet: getComputedStyle(one(editor, ".cm-lp-bullet")).color,
      number,
      taskBoxes: boxes(editor),
      quoteRule: {
        colour: /rgba?\([^)]*\)/.exec(quote.backgroundImage)?.[0] ?? "",
        width: quote.backgroundSize.split(" ")[0],
      },
      cells: cells(editor),
      codeBlock: {
        radius: getComputedStyle(block[0]).borderTopLeftRadius,
        height:
          block[block.length - 1].getBoundingClientRect().bottom -
          block[0].getBoundingClientRect().top,
      },
    };
  }
  const quote = getComputedStyle(one(document, "blockquote"));
  const pre = one(document, "pre.md-code");
  return {
    bullet: getComputedStyle(one(document, "ul > li"), "::marker").color,
    number: getComputedStyle(one(document, "ol > li"), "::marker").color,
    taskBoxes: boxes(document),
    quoteRule: { colour: quote.borderLeftColor, width: quote.borderLeftWidth },
    cells: cells(document),
    codeBlock: {
      radius: getComputedStyle(pre).borderTopLeftRadius,
      height: pre.getBoundingClientRect().height,
    },
  };
}

/** A piece of text an exported page draws, and how readable it is. */
export interface Contrast {
  text: string;
  /**
   * Its block's tag (a quote's, for anything in one), then `a` and `code`
   * if it is inside them.
   */
  where: string;
  /** WCAG 2's contrast ratio. */
  ratio: number;
}

/**
 * Every piece of text an exported page draws outside its code blocks, with
 * WCAG 2's contrast ratio between its colour and what is behind it: its
 * own element's background and those around it, over a white canvas. As
 * e2e/theme.spec.ts measures the app's themes.
 */
export function contrasts(): Contrast[] {
  const rgba = (css: string) => {
    const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? [];
    const [r, g, b, a = "1"] = parts.filter(Boolean);
    return [Number(r), Number(g), Number(b), Number(a)];
  };
  const over = (top: number[], below: number[]) =>
    [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3]));
  const behind = (el: Element) => {
    const layers: number[][] = [];
    for (let node: Element | null = el; node; node = node.parentElement)
      layers.push(rgba(getComputedStyle(node).backgroundColor));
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
  const out: Contrast[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    const el = node.parentElement;
    if (!el || !text.trim() || el.closest("pre")) continue;
    const block =
      el.closest("blockquote") ?? el.closest("h1, h2, h3, h4, h5, h6, th, td, li, p");
    const background = behind(el);
    const colour = over(rgba(getComputedStyle(el).color), background);
    const [hi, lo] = [luminance(colour), luminance(background)].sort((x, y) => y - x);
    out.push({
      text,
      where: [
        block?.tagName.toLowerCase() ?? "body",
        el.closest("a") && "a",
        el.closest("code") && "code",
      ]
        .filter(Boolean)
        .join(" "),
      ratio: (hi + 0.05) / (lo + 0.05),
    });
  }
  return out;
}

/** Resolves once each of a page's images has loaded or failed. */
export async function imagesSettled(): Promise<void> {
  await Promise.all(
    [...document.images].map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener("load", () => resolve());
            img.addEventListener("error", () => resolve());
          }),
    ),
  );
}

/** A measured word's look alone, without where it is. */
export function lookOf(word: Word): TextLook {
  return {
    fontFamily: word.fontFamily,
    fontSize: word.fontSize,
    fontWeight: word.fontWeight,
    fontStyle: word.fontStyle,
    color: word.color,
    decorations: word.decorations,
    backgrounds: word.backgrounds,
  };
}
