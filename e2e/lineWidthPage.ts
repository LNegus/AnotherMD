// For e2e/lineWidth.spec.ts: where the shown tab's text is drawn, read in
// the App's page. A spec imports this file into the page from the dev
// server, as the settings specs do settingsPage.ts, so it gets the editor's
// own module instances. The editor module's interface has no way to read
// how the text is laid out, and the App keeps its editors to itself.

async function shown() {
  const { viewIn } = await import("../src/editor/codemirror.ts");
  const hosts = [...document.querySelectorAll<HTMLElement>(".editor-host")].filter(
    (host) => host.style.display !== "none",
  );
  if (hosts.length !== 1) throw new Error(`${hosts.length} editors are shown, not one`);
  const [host] = hosts;
  const view = viewIn(host)?.view;
  if (!view) throw new Error("the shown tab has no editor");
  return { host, view };
}

/** Where the shown editor's column is, in px from the window's left. */
export interface Column {
  /** The content's box: the column. */
  left: number;
  right: number;
  /** CodeMirror's scroller, which is as wide as `host`'s content box. */
  scrollerLeft: number;
  scrollerRight: number;
  /** `host`'s client area, inside its scroll bar but with its padding. */
  hostLeft: number;
  hostRight: number;
  /** Whether `host` scrolls sideways, or CodeMirror's scroller does. */
  sideways: boolean;
  /** The content's computed max-width: `none` at Full width. */
  maxWidth: string;
  /** The editor's text size. */
  fontSize: string;
}

export async function column(): Promise<Column> {
  const { host, view } = await shown();
  const content = view.contentDOM.getBoundingClientRect();
  const scroller = view.scrollDOM.getBoundingClientRect();
  const box = host.getBoundingClientRect();
  return {
    left: content.left,
    right: content.right,
    scrollerLeft: scroller.left,
    scrollerRight: scroller.right,
    hostLeft: box.left + host.clientLeft,
    hostRight: box.left + host.clientLeft + host.clientWidth,
    sideways:
      host.scrollWidth > host.clientWidth ||
      view.scrollDOM.scrollWidth > view.scrollDOM.clientWidth,
    maxWidth: getComputedStyle(view.contentDOM).maxWidth,
    fontSize: getComputedStyle(view.contentDOM).fontSize,
  };
}

/** A row of a line as drawn: the positions it holds, and where it is. */
export interface Row {
  /** Its first position, and the one after its last character. */
  from: number;
  to: number;
  /** Its top and bottom, in px from the window's top. */
  top: number;
  bottom: number;
}

/** The rows the shown editor draws line `n` (1-based) in, which must be drawn. */
export async function rows(n: number): Promise<Row[]> {
  const { view } = await shown();
  const line = view.state.doc.line(n);
  const out: Row[] = [];
  for (let pos = line.from; pos < line.to; pos += 1) {
    const at = view.coordsAtPos(pos, 1);
    if (!at) throw new Error(`line ${n} isn't drawn`);
    const last = out.at(-1);
    if (last && Math.abs(at.top - last.top) < 1) last.to = pos + 1;
    else out.push({ from: pos, to: pos + 1, top: at.top, bottom: at.bottom });
  }
  return out;
}

/**
 * How far line `n` (1-based) of the shown editor starts from the left of
 * its content, in px: a line's padding.
 */
export async function textInset(n: number): Promise<number> {
  const { view } = await shown();
  const at = view.coordsAtPos(view.state.doc.line(n).from, 1);
  if (!at) throw new Error(`line ${n} isn't drawn`);
  return at.left - view.contentDOM.getBoundingClientRect().left;
}

/**
 * The colour drawn behind the point (`x`, `y`): the background of the
 * innermost element there, in the editor's shadow root too, or of the
 * nearest element around it that has one.
 */
export function backgroundAt(x: number, y: number): string {
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  for (let at: Element | null = element; at; ) {
    const colour = getComputedStyle(at).backgroundColor;
    if (colour !== "rgba(0, 0, 0, 0)" && colour !== "transparent") return colour;
    const parent: Node | null = at.parentNode;
    at = parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
  }
  return "none";
}
