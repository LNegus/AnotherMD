// For the tab specs (e2e/tabs*.spec.ts): what the App's active tab's
// editor holds, read in the App's page. A spec imports this file into the
// page from the dev server, as theme.spec.ts does appTheme.ts, so it gets
// the editor's own module instances. The editor module's interface has no
// way to read the selection or the undo history, and the App keeps its
// editors to itself.

/** What an editor holds, for comparing before and after a switch. */
export interface TabSnapshot {
  doc: string;
  /** The main selection range's ends. */
  anchor: number;
  head: number;
  /** Undoable and redoable events in its history (@codemirror/commands). */
  undo: number;
  redo: number;
  /** Whether the editor has the focus. */
  focused: boolean;
}

/** The active tab's editor: the one whose host is shown. */
export async function activeTab(): Promise<TabSnapshot> {
  const [{ viewIn }, { undoDepth, redoDepth }] = await Promise.all([
    import("../src/editor/codemirror.ts"),
    import("@codemirror/commands"),
  ]);
  const shown = [...document.querySelectorAll<HTMLElement>(".editor-host")].filter(
    (host) => host.style.display !== "none",
  );
  if (shown.length !== 1)
    throw new Error(`${shown.length} editors are shown, not one`);
  const view = viewIn(shown[0])?.view;
  if (!view) throw new Error("the active tab has no editor");
  const { main } = view.state.selection;
  return {
    doc: view.state.doc.toString(),
    anchor: main.anchor,
    head: main.head,
    undo: undoDepth(view.state),
    redo: redoDepth(view.state),
    focused: view.hasFocus,
  };
}
