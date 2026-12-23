// For e2e/settings*.spec.ts: what each tab's editor holds and how it is
// drawn, read in the App's page. A spec imports this file into the page
// from the dev server, as the tab specs do appTabsPage.ts, so it gets the
// editor's own module instances. The editor module's interface has no way
// to read the selection, the undo history or how the text is drawn, and
// the App keeps its editors to itself.

/** One tab's editor. */
export interface EditorState {
  /** Whether it is the one shown: the active tab's. */
  shown: boolean;
  doc: string;
  /** The main selection range's ends. */
  anchor: number;
  head: number;
  /** Undoable and redoable events in its history (@codemirror/commands). */
  undo: number;
  redo: number;
  /** Its content's `spellcheck` attribute. */
  spellcheck: string | null;
  /** Its content's other attributes, but for its inline style. */
  attributes: Record<string, string>;
  /** Whether its view is one mark() saw, still in the page: not mounted again. */
  marked: boolean;
  /** Its text's computed font size, and its first heading's, if it has one. */
  fontSize: string;
  headingSize: string | null;
}

declare global {
  interface Window {
    settingsTestViews?: WeakSet<object>;
  }
}

/** Remember every tab's view, for editors()'s `marked`. */
export async function mark() {
  const seen = (window.settingsTestViews ??= new WeakSet());
  for (const { view } of await views()) seen.add(view);
}

async function views() {
  const [{ viewIn }, { undoDepth, redoDepth }] = await Promise.all([
    import("../src/editor/codemirror.ts"),
    import("@codemirror/commands"),
  ]);
  return [...document.querySelectorAll<HTMLElement>(".editor-host")].map((host) => {
    const view = viewIn(host)?.view;
    if (!view) throw new Error("a tab has no editor");
    return { host, view, undoDepth, redoDepth };
  });
}

/** Every tab's editor, in the order the tabs were opened. */
export async function editors(): Promise<EditorState[]> {
  return (await views()).map(({ host, view, undoDepth, redoDepth }) => {
    const { main } = view.state.selection;
    const heading = view.contentDOM.querySelector('.cm-line[class*="cm-lp-h"]');
    return {
      shown: host.style.display !== "none",
      doc: view.state.doc.toString(),
      anchor: main.anchor,
      head: main.head,
      undo: undoDepth(view.state),
      redo: redoDepth(view.state),
      spellcheck: view.contentDOM.getAttribute("spellcheck"),
      attributes: Object.fromEntries(
        [...view.contentDOM.attributes]
          .filter(({ name }) => name !== "spellcheck" && name !== "style")
          .map(({ name, value }) => [name, value]),
      ),
      marked:
        (window.settingsTestViews?.has(view) ?? false) && view.dom.isConnected,
      fontSize: getComputedStyle(view.contentDOM).fontSize,
      headingSize: heading && getComputedStyle(heading).fontSize,
    };
  });
}

/** Where the shown editor's text is on the screen. */
export interface Drawn {
  /** Its scroller's scroll position. */
  scrollTop: number;
  /** Its scroller's height: what shows of the editor. */
  height: number;
  /**
   * How far the caret's top, and its bottom, are below the scroller's top,
   * in px; null if the caret's line isn't drawn.
   */
  caretTop: number | null;
  caretBottom: number | null;
  /**
   * The text of the first line whose top is in view, to a pixel: a scroll
   * position is a whole number of pixels, and a line's top may be on a half
   * one (a Heading 1's line is 37.5 px high).
   */
  firstLine: string;
  /** The same for the first line in view with any text: not a blank one. */
  firstText: string;
  /** How far that line's top is below the scroller's top, in px. */
  firstTextTop: number;
}

export async function drawn(): Promise<Drawn> {
  const shown = (await views()).filter(({ host }) => host.style.display !== "none");
  if (shown.length !== 1) throw new Error(`${shown.length} editors are shown, not one`);
  const [{ host, view }] = shown;
  const box = host.getBoundingClientRect();
  const caret = view.coordsAtPos(view.state.selection.main.head);
  const inView = [...view.contentDOM.querySelectorAll(".cm-line")].filter(
    (line) => line.getBoundingClientRect().top >= box.top - 1,
  );
  const first = inView[0];
  const withText = inView.find((line) => line.textContent);
  return {
    scrollTop: host.scrollTop,
    height: host.clientHeight,
    caretTop: caret && caret.top - box.top,
    caretBottom: caret && caret.bottom - box.top,
    firstLine: first?.textContent ?? "",
    firstText: withText?.textContent ?? "",
    firstTextTop: withText ? withText.getBoundingClientRect().top - box.top : NaN,
  };
}
