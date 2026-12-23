// Drives src/editor/ in a plain browser, with no Tauri, for e2e/*.spec.ts.
// Uses only the module's public interface, with two exceptions:
// `codeMirror()`, which hands a test the editor's view: to look at
// decorations past the drawn lines, and to edit away from the caret without
// scrolling there (live preview); and whether CodeMirror
// has parsed up to a point, to tell an edit whose parse ran out of time,
// and a parse up to a point, to leave the tree stopping there before a key.
// And `markdownKeysCheck()`, which compares the two parses the markdown
// keymap can run on (src/editor/markdownKeysCheck.ts),
// `autolinksCheck()`, which compares the editor's parser with
// @lezer/markdown's own (src/editor/autolinksCheck.ts), and
// `formatRoundTrips()`, `formatOn()`, `formatFenceChecks()` and
// `formatFenceTriples()`, which run the formatting commands on states
// (src/editor/formatCheck.ts).
// `mountAt()` gives the editor the test bridge's image hook, so a document's
// local images load from the dev server.
//
// Two ways to mount:
// - One document at a time, in `#host`: mount() and mountAt(), and the
//   calls after them up to codeMirror(). Each mount() destroys the editor
//   before it.
// - Several documents at once, as tabs: open(), then show() to switch
//   between them, and the calls after it. Each document is mounted in a host
//   of its own, as the app gives each tab (src/editor/index.ts,
//   Editor.hide), in `#docs`, which fills the window. Each host is a
//   scroller, as the app's `.editor-host` is (src/index.css), so a test can
//   scroll it and see the position come back. The calls take the document's
//   name. The benchmarks use them too.
// The two leave each other alone: `#docs` exists only while a document is
// open in it, so a page that uses only mount() is laid out as before.
import {
  type Editor,
  engine,
  type FindAction,
  type FormatAction,
  mount,
  setSpellCheck,
  setTextSize,
  setTheme,
  type Theme,
} from "../src/editor/index.ts";
import { devServerImageURL } from "../src/testBridge.ts";

const hostElement = document.getElementById("host");
if (!hostElement) throw new Error("harness.html is missing #host");
const host = hostElement;

let editor: Editor | null = null;
let unsubscribe: (() => void) | null = null;
let changes = 0;

function current(): Editor {
  if (!editor) throw new Error("harness: nothing mounted");
  return editor;
}

function show(next: () => Editor) {
  editor?.destroy();
  editor = next();
  changes = 0;
  unsubscribe = editor.onChange(() => {
    changes += 1;
  });
}

/** A document open() mounted, in a host of its own in `#docs`. */
interface Doc {
  host: HTMLElement;
  editor: Editor;
  /** Whether the harness has hidden it: hide(), or show() of another. */
  hidden: boolean;
  /** onChange() calls since open(). */
  changes: number;
  /** The value of each onModifiedChange() call since open(), in order. */
  modified: boolean[];
}

const docs = new Map<string, Doc>();

function doc(name: string): Doc {
  const found = docs.get(name);
  if (!found) throw new Error(`harness: no document ${name} is open`);
  return found;
}

/** `#docs`, made on first use: a column filling the window. */
function docsElement(): HTMLElement {
  const existing = document.getElementById("docs");
  if (existing) return existing;
  const element = document.createElement("div");
  element.id = "docs";
  return document.body.appendChild(element);
}

/** The view mount() put in `element`, and the classes the tests need. */
async function codeMirrorIn(element: HTMLElement) {
  const [
    { viewIn },
    { forceParsing, syntaxTree, syntaxTreeAvailable },
    { undoDepth, redoDepth },
  ] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("@codemirror/language"),
      import("@codemirror/commands"),
    ]);
  const found = viewIn(element);
  if (!found) throw new Error("harness: no CodeMirror view mounted");
  return {
    ...found,
    forceParsing,
    syntaxTree,
    syntaxTreeAvailable,
    undoDepth,
    redoDepth,
  };
}

const harness = {
  /** The engine the page was built with (src/editor/index.ts). */
  engine,
  /**
   * Mount `markdown` in a fresh editor. Synchronous, so a caller can act in
   * the same task.
   */
  mount(markdown: string) {
    show(() => mount(host, markdown));
  },
  /**
   * Mount `markdown` as the document at `path`, relative to the
   * repository, so its local images load from the dev server relative to
   * it (src/testBridge.ts, devServerImageURL). Synchronous, as mount().
   */
  mountAt(markdown: string, path: string) {
    show(() => mount(host, markdown, { imageURL: devServerImageURL(path) }));
  },
  getMarkdown: () => current().getMarkdown(),
  setMarkdown: (markdown: string) => current().setMarkdown(markdown),
  rendered: () => current().rendered(),
  /** Find and Replace's commands (src/editor/index.ts, Editor.find). */
  find: (what: FindAction) => current().find(what),
  /** The formatting commands (src/editor/index.ts, Editor.format). */
  format: (action: FormatAction) => current().format(action),
  formats: () => current().formats(),
  setReadOnly: (readOnly: boolean) => current().setReadOnly(readOnly),
  /**
   * The formatting commands' round trip and their letters, over `places`
   * selections of `text` generated from `seed`
   * (src/editor/formatCheck.ts, roundTrips), in the editor's markdown
   * language.
   */
  async formatRoundTrips(text: string, seed: number, places: number) {
    const [{ MARKDOWN }, { roundTrips }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/formatCheck.ts"),
    ]);
    return roundTrips(MARKDOWN, text, seed, places);
  },
  /**
   * Strikethrough at `places` selections in each of `documents` documents
   * of lines that start with a `~` or two, generated from `seed`
   * (src/editor/formatCheck.ts, fenceChecks), in the editor's markdown
   * language.
   */
  async formatFenceChecks(seed: number, documents: number, places: number) {
    const [{ MARKDOWN }, { fenceChecks }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/formatCheck.ts"),
    ]);
    return fenceChecks(MARKDOWN, seed, documents, places);
  },
  /**
   * Strikethrough three times in each of `texts`, every way
   * (src/editor/formatCheck.ts, fenceTriples), in the editor's markdown
   * language.
   */
  async formatFenceTriples(texts: readonly string[]) {
    const [{ MARKDOWN }, { fenceTriples }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/formatCheck.ts"),
    ]);
    return fenceTriples(MARKDOWN, texts);
  },
  /**
   * `action` on a state of `text` with the selection ranges `ranges`,
   * which can be several, as the editor's own state can't hold
   * (src/editor/formatCheck.ts, pressed): the text and the ranges after
   * it, or null if it does nothing.
   */
  async formatOn(
    text: string,
    ranges: readonly { anchor: number; head: number }[],
    action: FormatAction,
  ) {
    const [{ MARKDOWN }, { pressed }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/formatCheck.ts"),
    ]);
    return pressed(MARKDOWN, text, ranges, action);
  },
  parseAll: () => current().parseAll(),
  changes: () => changes,
  unsubscribe: () => unsubscribe?.(),
  destroy() {
    current().destroy();
    editor = null;
  },
  hostHTML: () => host.innerHTML,
  /**
   * The mounted editor's view, and @codemirror/view's EditorView class, for
   * its facets (codemirror.ts, viewIn); and @codemirror/language's
   * syntaxTreeAvailable, the same instance as the editor's, for whether a
   * state's parse has reached a position, and its syntaxTree, and
   * forceParsing, to parse the view's state up to a position; and
   * @codemirror/commands' undoDepth and redoDepth, for a state's history.
   */
  codeMirror: () => codeMirrorIn(host),
  /**
   * Enter and Backspace on a tree parsed from near the caret against the
   * same on a tree parsed from the top, at `places` places in each of
   * `documents` documents generated from `seed`
   * (src/editor/markdownKeysCheck.ts, check), in the editor's markdown
   * language.
   */
  async markdownKeysCheck(seed: number, documents: number, places: number) {
    const [{ MARKDOWN }, { check }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/markdownKeysCheck.ts"),
    ]);
    return check(MARKDOWN, seed, documents, places);
  },
  /**
   * The editor's markdown parser, which reads bare autolinks by its own
   * rules, against @lezer/markdown's own GFM (src/editor/autolinksCheck.ts,
   * check): over `texts`, or over `texts.documents` texts generated from
   * `texts.seed`.
   */
  async autolinksCheck(
    texts: readonly string[] | { seed: number; documents: number },
  ) {
    const [{ MARKDOWN }, { check, generated }] = await Promise.all([
      import("../src/editor/codemirror.ts"),
      import("../src/editor/autolinksCheck.ts"),
    ]);
    return check(
      MARKDOWN,
      "seed" in texts ? generated(texts.seed, texts.documents) : texts,
    );
  },

  /**
   * The table editor's operations (src/editor/tableEdit.ts), which the
   * table menu offers (src/editor/tableMenu.ts): the cell at `pos` in the
   * mounted editor's document, or null outside a table's markdown, with its
   * table's start and size, the column's alignment and the operations that
   * apply there. With `column`, that column of the row instead, as a click
   * on a drawn cell names it.
   */
  async tablePlace(pos: number, column?: number) {
    const [{ view }, { tablePlaceAt, tableOperations, columnAlignment }] =
      await Promise.all([
        codeMirrorIn(host),
        import("../src/editor/tableEdit.ts"),
      ]);
    const found = tablePlaceAt(view.state, pos);
    if (!found) return null;
    const place = { ...found, column: column ?? found.column };
    return {
      row: place.row,
      column: place.column,
      from: place.table.from,
      rows: place.table.rows,
      columns: place.table.columns,
      alignment: columnAlignment(place.table, place.column),
      operations: tableOperations(place) as string[],
    };
  },
  /**
   * Make `operation` at the cell at `pos`, as tablePlace() finds it, by
   * dispatching tableEdit()'s transaction as it is. False if there is no
   * table there or the operation gives none. With `late`, that text is
   * put at the document's end after the cell is found and before the
   * operation is asked for, as when the document changes under an open
   * menu.
   */
  async tableEdit(operation: string, pos: number, column?: number, late?: string) {
    const [{ view }, { tablePlaceAt, tableEdit }] = await Promise.all([
      codeMirrorIn(host),
      import("../src/editor/tableEdit.ts"),
    ]);
    const found = tablePlaceAt(view.state, pos);
    if (!found) return false;
    if (late !== undefined)
      view.dispatch({ changes: { from: view.state.doc.length, insert: late } });
    const edit = tableEdit(
      view.state,
      { ...found, column: column ?? found.column },
      operation as Parameters<typeof tableEdit>[2],
    );
    if (edit) view.dispatch(edit);
    return edit !== null;
  },

  /**
   * Mount `markdown` as document `name`, in a new host of its own at the
   * end of `#docs`. It is shown, beside any other document shown, and has
   * the focus (src/editor/index.ts, mount). With `path`, its local images
   * load as mountAt()'s do. Synchronous, as mount().
   */
  open(name: string, markdown: string, path?: string) {
    if (docs.has(name)) throw new Error(`harness: ${name} is open already`);
    const element = docsElement().appendChild(document.createElement("div"));
    element.className = "doc-host";
    element.dataset.doc = name;
    const opened = mount(
      element,
      markdown,
      path === undefined ? {} : { imageURL: devServerImageURL(path) },
    );
    const record: Doc = {
      host: element,
      editor: opened,
      hidden: false,
      changes: 0,
      modified: [],
    };
    opened.onChange(() => {
      record.changes += 1;
    });
    opened.onModifiedChange((now) => {
      record.modified.push(now);
    });
    docs.set(name, record);
  },
  /**
   * Switch to document `name`, as the app switches tabs: hide every other
   * document that is shown, then show `name`, with the focus unless
   * `focus` is false. Synchronous.
   */
  show(name: string, focus = true) {
    const next = doc(name);
    for (const other of docs.values())
      if (other !== next && !other.hidden) {
        other.editor.hide();
        other.hidden = true;
      }
    next.editor.show({ focus });
    next.hidden = false;
  },
  /** Hide document `name` (Editor.hide). */
  hide(name: string) {
    const found = doc(name);
    found.editor.hide();
    found.hidden = true;
  },
  /** Document `name`'s editor, to call its methods in the page. */
  editor: (name: string) => doc(name).editor,
  /** Document `name`'s host element. */
  host: (name: string) => doc(name).host,
  /** onChange() and onModifiedChange() calls on document `name` so far. */
  events(name: string) {
    const found = doc(name);
    return { changes: found.changes, modified: [...found.modified] };
  },
  /**
   * Destroy document `name`'s editor (Editor.destroy) and remove its host,
   * and `#docs` once it is empty.
   */
  close(name: string) {
    const found = doc(name);
    found.editor.destroy();
    found.host.remove();
    docs.delete(name);
    if (docs.size === 0) document.getElementById("docs")?.remove();
  },
  /** As codeMirror(), for document `name`. */
  codeMirrorOf: (name: string) => codeMirrorIn(doc(name).host),
  /**
   * The page's theme, as the app sets it (src/theme.ts): `data-theme` on
   * <html>, which gives the colours (src/themes.css), and every editor's
   * setTheme (src/editor/index.ts).
   */
  setTheme: (theme: Theme) => {
    document.documentElement.dataset.theme = theme;
    setTheme(theme);
  },
  /**
   * Two of the app's settings, as it tells every editor of them
   * (src/settings.ts): the webview's spell check, and the text's size in
   * px, or null for the engine's own (src/editor/index.ts).
   */
  setSpellCheck,
  setTextSize,
};

declare global {
  interface Window {
    harness: typeof harness;
  }
}
window.harness = harness;
