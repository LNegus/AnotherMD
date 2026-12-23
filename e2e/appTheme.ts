// For e2e/theme.spec.ts: what the App's editor holds, read in the App's
// page. The spec imports this file into the page from the dev server, as
// appImages.spec.ts does appEditor.ts, so it gets the editor's own module
// instances. The editor module's interface has no way to read the
// selection, the undo history or the theme, and the App keeps its editor
// to itself.

/** What the App's editor holds, for comparing before and after a switch. */
export interface EditorSnapshot {
  doc: string;
  selection: { anchor: number; head: number }[];
  /** Undoable events in its history (@codemirror/commands, undoDepth). */
  undo: number;
  /** Whether a dark theme is set (EditorView.darkTheme). */
  dark: boolean;
  /** Whether it is the view markView() saw, still in the page. */
  sameView: boolean;
}

declare global {
  interface Window {
    themeTestView?: unknown;
  }
}

async function appView() {
  const [{ viewIn }, { undoDepth }] = await Promise.all([
    import("../src/editor/codemirror.ts"),
    import("@codemirror/commands"),
  ]);
  const host = document.querySelector<HTMLElement>(".editor-host");
  const found = host && viewIn(host);
  if (!found) throw new Error("the App has no editor");
  return { ...found, undoDepth };
}

/** Remember the App's editor's view, for snapshot()'s `sameView`. */
export async function markView() {
  window.themeTestView = (await appView()).view;
}

export async function snapshot(): Promise<EditorSnapshot> {
  const { view, EditorView, undoDepth } = await appView();
  return {
    doc: view.state.doc.toString(),
    selection: view.state.selection.ranges.map(({ anchor, head }) => ({
      anchor,
      head,
    })),
    undo: undoDepth(view.state),
    dark: view.state.facet(EditorView.darkTheme),
    sameView: view === window.themeTestView && view.dom.isConnected,
  };
}

/**
 * Focus the editor without moving its selection, as CodeMirror's focus()
 * does, where a click would put the caret where it lands.
 */
export async function focusEditor() {
  (await appView()).view.focus();
}
