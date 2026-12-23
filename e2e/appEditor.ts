// For specs that drive the real App (appImages.spec.ts): whether CodeMirror
// has parsed the whole document the App's editor shows. A spec imports this
// file into the App's page from the dev server, so it gets the editor's own
// module instances, as harness.ts's codeMirror() does for the editor's
// specs. The editor module's interface has rendered() for waiting on the
// parse, but the App keeps its editor to itself.
//
// Opening a file parses its start for at most 20 ms, and CodeMirror parses
// the rest in the background, 500 ms later in WebKit
// (src/editor/codemirror.ts, Parsing). Until then, live preview shows the
// lines past the parse as typed and draws none of their images, and a
// reference image only becomes one once the parse reaches its definition.

/** Whether the parse of the App's editor reaches the end of its document. */
export async function parsedToEnd(): Promise<boolean> {
  const [{ viewIn }, { syntaxTree, syntaxTreeAvailable }] = await Promise.all(
    [import("../src/editor/codemirror.ts"), import("@codemirror/language")],
  );
  const host = document.querySelector<HTMLElement>(".editor-host");
  const view = host && viewIn(host)?.view;
  if (!view) return false;
  const end = view.state.doc.length;
  return (
    syntaxTreeAvailable(view.state, end) &&
    syntaxTree(view.state).length >= end
  );
}
