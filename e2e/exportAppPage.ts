// For the specs of export in the app (e2e/exportApp.ts): what the App's
// active tab's editor holds, read in the App's page, which imports this
// file from the dev server, as e2e/appTabsPage.ts is, so it gets the
// editor's own module instances.

/** What an editor holds, for comparing before and after an export. */
export interface EditorState {
  doc: string;
  /** Every selection range's ends. */
  selection: { anchor: number; head: number }[];
  /** Undoable and redoable events in its history (@codemirror/commands). */
  undo: number;
  redo: number;
  /** Whether the editor has the focus. */
  focused: boolean;
  /** How far its host is scrolled, in px. */
  scrollTop: number;
}

/** The active tab's editor: the one whose host is shown. */
export async function activeEditor(): Promise<EditorState> {
  const [{ viewIn }, { undoDepth, redoDepth }] = await Promise.all([
    import("../src/editor/codemirror.ts"),
    import("@codemirror/commands"),
  ]);
  const shown = [...document.querySelectorAll<HTMLElement>(".editor-host")].filter(
    (host) => host.style.display !== "none",
  );
  if (shown.length !== 1) throw new Error(`${shown.length} editors are shown, not one`);
  const view = viewIn(shown[0])?.view;
  if (!view) throw new Error("the active tab has no editor");
  return {
    doc: view.state.doc.toString(),
    selection: view.state.selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
    undo: undoDepth(view.state),
    redo: redoDepth(view.state),
    focused: view.hasFocus,
    scrollTop: shown[0].scrollTop,
  };
}
