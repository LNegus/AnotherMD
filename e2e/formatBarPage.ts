// For e2e/formatBar*.spec.ts: the active tab's editor, read and placed in
// the App's page, which the editor module's interface can't do: its
// selection, its undo history, and whether it has the focus. A spec
// imports this file into the page from the dev server, as
// e2e/statusBar.spec.ts does statusBarPage.ts, so it gets the editor's own
// module instances. A document is written as e2e/format.ts writes one:
// `¦` for the caret, or `«` and `»` around the selection.

/** The shown tab's CodeMirror view. */
async function shownView() {
  const { viewIn } = await import("../src/editor/codemirror.ts");
  const hosts = [...document.querySelectorAll<HTMLElement>(".editor-host")].filter(
    (host) => host.style.display !== "none",
  );
  if (hosts.length !== 1) throw new Error(`${hosts.length} editors are shown, not one`);
  const view = viewIn(hosts[0])?.view;
  if (!view) throw new Error("the shown tab has no editor");
  return view;
}

/** What the active tab's editor holds. */
export interface Held {
  /** The document, with the selection marked. */
  doc: string;
  /** Undoable steps in its history (@codemirror/commands). */
  undo: number;
  /** Whether the editor has the focus. */
  focused: boolean;
}

export async function held(): Promise<Held> {
  const view = await shownView();
  const { undoDepth } = await import("@codemirror/commands");
  const { from, to } = view.state.selection.main;
  const text = view.state.doc.toString();
  return {
    doc:
      from === to
        ? `${text.slice(0, from)}¦${text.slice(from)}`
        : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`,
    undo: undoDepth(view.state),
    focused: view.hasFocus,
  };
}

/**
 * Select `anchor` to `head` in the active tab, as the user would, and give
 * its editor the focus.
 */
export async function select(anchor: number, head = anchor) {
  const view = await shownView();
  view.dispatch({ selection: { anchor, head }, userEvent: "select" });
  view.focus();
}
