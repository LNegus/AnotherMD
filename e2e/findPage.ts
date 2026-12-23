import type { QuerySpec } from "../src/editor/search.ts";

// For the find specs (e2e/find*.spec.ts), read in the page. A spec imports
// this file into the page from the dev server, as the tab specs do
// appTabsPage.ts, so it gets the editor's own module instances: the
// counter's `Count` and the panel's query, `Query` (src/editor/search.ts),
// whose cursor is the one pass the count is compared with; and
// @codemirror/search's own query, whose cursor reads a line at a time for a
// pattern that holds no line break, `\s`, `\D` or `[^`.

/** What the panel's query is made of (src/editor/search.ts). */
export type { QuerySpec };

/** A query's matches, by one pass of the query's cursor and by `Count`. */
export interface TwoCounts {
  /** One cursor over the whole document: the first CAP matches. */
  pass: [number, number][];
  /** Whether that pass found more than CAP. */
  passCapped: boolean;
  /** `Count`, in pieces of a fixed size. */
  pieces: [number, number][];
  piecesCapped: boolean;
}

/** A key, and how long the page took over it, in ms. */
export interface KeySample {
  key: string;
  /** From its keydown until the page had done all it does for the key. */
  work: number;
  /** From its keydown until after the next frame. */
  frame: number;
}

/** The view of the editor that is shown: the harness's, or the active tab's. */
async function shownView() {
  const { viewIn } = await import("../src/editor/codemirror.ts");
  const hosts = [
    ...document.querySelectorAll<HTMLElement>("#host, .editor-host, .doc-host"),
  ].filter((host) => host.style.display !== "none");
  for (const host of hosts) {
    const view = viewIn(host)?.view;
    if (view) return view;
  }
  throw new Error("no editor is shown");
}

/** The shown editor's document, lines joined with `\n`. */
export async function shownDoc(): Promise<string> {
  return (await shownView()).state.doc.toString();
}

/**
 * `spec`'s matches in the shown editor's document, counted both ways: by
 * one cursor over all of it, and by the counter's `Count` in pieces of
 * `piece` characters (rounded up to whole lines), each its own slice.
 */
export async function twoCounts(spec: QuerySpec, piece: number): Promise<TwoCounts> {
  const { CAP, Count, Query } = await import("../src/editor/search.ts");
  const { state } = await shownView();
  const query = new Query(spec);
  const pass: [number, number][] = [];
  let passCapped = false;
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    if (pass.length === CAP) {
      passCapped = true;
      break;
    }
    pass.push([next.value.from, next.value.to]);
  }
  const count = new Count(state, query, piece);
  // No time at all: one piece a slice, however quick.
  let slices = 0;
  while (!count.done) {
    count.run(0, true);
    slices += 1;
    if (slices > 10_000_000) throw new Error("the count never ends");
  }
  return {
    pass,
    passCapped,
    pieces: count.found.map(({ from, to }) => [from, to]),
    piecesCapped: count.capped,
  };
}

/**
 * A regular expression's matches in one range of the document, read by
 * `lineMatches` (src/editor/search.ts) and compared in the page, since
 * there can be tens of thousands.
 */
export interface LineReads {
  range: [number, number];
  /** How many `lineMatches` found. */
  found: number;
  /** Where they first differ from CodeMirror's line cursor's, or null. */
  codemirror: string | null;
  /**
   * Where they first differ from CodeMirror's own query's, or null: also
   * null for a pattern CodeMirror would read across lines.
   */
  query: string | null;
  /** The first of them that holds a line break, or null. */
  crossing: [number, number] | null;
}

/**
 * `spec`'s matches, a regular expression's, in each of `ranges` of the
 * shown editor's document: by `lineMatches`, and by @codemirror/search's
 * line cursor (`RegExpCursor`) with the same pattern. CodeMirror picks
 * that cursor by the pattern's text, so it is made with a pattern it
 * reads by line, and then given the real one (its private `re`); its
 * whole-word test is CodeMirror's `regexpWordTest`, as its query gives it.
 * For a pattern CodeMirror reads by line itself, its own query's cursor
 * too, with its own whole-word test.
 */
export async function lineReads(spec: QuerySpec, ranges: [number, number][]): Promise<LineReads[]> {
  const [{ RegExpCursor, SearchQuery }, { lineMatches, Query }, { CharCategory, findClusterBreak }] =
    await Promise.all([
      import("@codemirror/search"),
      import("../src/editor/search.ts"),
      import("@codemirror/state"),
    ]);
  const { state } = await shownView();
  const categorize = state.charCategorizer(state.selection.main.head);
  const word = (text: string) => categorize(text) === CharCategory.Word;
  const before = (text: string, at: number) => text.slice(findClusterBreak(text, at, false), at);
  const after = (text: string, at: number) => text.slice(at, findClusterBreak(text, at));
  // @codemirror/search 6.7.2's regexpWordTest.
  const wordTest = (_from: number, _to: number, match: RegExpExecArray) => {
    const end = match.index + match[0].length;
    return (
      !match[0].length ||
      ((!word(before(match.input, match.index)) || !word(after(match.input, match.index))) &&
        (!word(after(match.input, end)) || !word(before(match.input, end))))
    );
  };
  const byLine = !/\\[sWDnr]|\n|\r|\[\^/.test(spec.search);
  const all = (cursor: Iterator<{ from: number; to: number }>) => {
    const found: [number, number][] = [];
    for (let next = cursor.next(); !next.done; next = cursor.next())
      found.push([next.value.from, next.value.to]);
    return found;
  };
  /** Where `ours` and `theirs` first differ, or null. */
  const differ = (ours: [number, number][], theirs: [number, number][]) => {
    for (let i = 0; i < Math.max(ours.length, theirs.length); i++)
      if (ours[i]?.[0] !== theirs[i]?.[0] || ours[i]?.[1] !== theirs[i]?.[1])
        return `match ${i}: ${JSON.stringify(ours[i])} and ${JSON.stringify(theirs[i])}`;
    return null;
  };
  const text = state.doc.toString();
  const query = new Query({ ...spec, regexp: true });
  return ranges.map(([from, to]): LineReads => {
    const cursor = new RegExpCursor(
      state.doc,
      "x",
      { ignoreCase: !spec.caseSensitive, test: spec.wholeWord ? wordTest : undefined },
      from,
      to,
    );
    (cursor as unknown as { re: RegExp }).re = new RegExp(
      spec.search,
      `gmu${spec.caseSensitive ? "" : "i"}`,
    );
    const ours = all(lineMatches(query, state, from, to));
    return {
      range: [from, to],
      found: ours.length,
      codemirror: differ(ours, all(cursor)),
      query: byLine
        ? differ(
            ours,
            all(new SearchQuery({ ...spec, regexp: true, literal: true }).getCursor(state, from, to)),
          )
        : null,
      crossing: ours.find(([start, end]) => text.slice(start, end).includes("\n")) ?? null,
    };
  });
}

const MODIFIERS = ["Control", "Shift", "Alt", "Meta"];

let samples: KeySample[] = [];
/** Resolves once every key so far has had its frame. */
let settled: Promise<unknown> = Promise.resolve();

/** A task of its own, after whatever is queued now. */
const afterThis = (then: () => void) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = then;
  channel.port2.postMessage(null);
};

/**
 * From now on, time every key pressed (keyTimes): from its keydown until
 * the task after the key's last event (its `input`, if it types), which is
 * when everything the page does for the key in the key's own tasks is
 * done, and until the task after the next frame.
 */
export function timeKeys() {
  samples = [];
  let last: { sample: KeySample; start: number } | null = null;
  window.addEventListener(
    "keydown",
    (e) => {
      if (MODIFIERS.includes(e.key)) return;
      const start = performance.now();
      const sample: KeySample = { key: e.key, work: NaN, frame: NaN };
      samples.push(sample);
      last = { sample, start };
      afterThis(() => {
        sample.work = performance.now() - start;
      });
      settled = Promise.all([
        settled,
        new Promise<void>((resolve) =>
          requestAnimationFrame(() =>
            afterThis(() => {
              sample.frame = performance.now() - start;
              resolve();
            }),
          ),
        ),
      ]);
    },
    true,
  );
  window.addEventListener(
    "input",
    () => {
      const key = last;
      if (!key) return;
      afterThis(() => {
        key.sample.work = performance.now() - key.start;
      });
    },
    true,
  );
}

/** The keys timed since the last call, once each has had its frame. */
export async function keyTimes(): Promise<KeySample[]> {
  await settled;
  const taken = samples;
  samples = [];
  return taken;
}

/**
 * The shown editor's main selection: where it starts, its text (its first
 * 200 characters), and whether the editor's text has the focus. For a
 * long document, which the tab specs' snapshot would send whole.
 */
export async function shownSelection() {
  const view = await shownView();
  const { from, to } = view.state.selection.main;
  return {
    from,
    text: view.state.sliceDoc(from, Math.min(to, from + 200)),
    focused: view.hasFocus,
  };
}

/**
 * In one task: type `text` at the caret, as the webview does (the DOM
 * changes, and CodeMirror has not read it yet), then ask the harness's
 * editor to find `what`. Resolves to the document once both are done.
 */
export async function typeThenFind(text: string, what: "find" | "replace" | "next" | "previous") {
  const view = await shownView();
  view.focus();
  document.execCommand("insertText", false, text);
  window.harness.find(what);
  await new Promise((resolve) => setTimeout(resolve, 50));
  return view.state.doc.toString();
}

/**
 * Whether CodeMirror's parse has reached the end of the lines the shown
 * editor draws. Until it has, as just after a jump far into a long
 * document, every key typed there parses for up to 20 ms in its own
 * handler (src/editor/codemirror.ts, "Parsing"), find or no find.
 */
export async function parsedToView(): Promise<boolean> {
  const { syntaxTree, syntaxTreeAvailable } = await import("@codemirror/language");
  const view = await shownView();
  const to = view.viewport.to;
  return syntaxTreeAvailable(view.state, to) && syntaxTree(view.state).length >= to;
}

/**
 * In one task: Enter in the shown editor's find field, then, before the
 * count that Enter waits for can be done, one of: the find field's text
 * becomes `text` (`retype`), Escape in the field (`escape`), or `text`
 * typed at the caret in the document (`type`).
 */
export async function enterThen(then: "retype" | "escape" | "type", text = "") {
  const view = await shownView();
  const field = view.dom.querySelector<HTMLInputElement>(".md-find input[name=search]");
  if (!field) throw new Error("the find panel is not open");
  const press = (key: string, keyCode: number) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }),
    );
  press("Enter", 13);
  if (then === "retype") {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (then === "escape") press("Escape", 27);
  else {
    view.focus();
    document.execCommand("insertText", false, text);
  }
}

/**
 * In one task: the shown editor's find field becomes `text`, as typing
 * makes it, and then Replace or Replace All is pressed (`press`: the
 * button's name, or Enter in the replace field), before the count that
 * the change waits for can start. Resolves to what the counter says
 * straight after.
 */
export async function retypeThenReplace(text: string, press: "replace" | "replaceAll" | "Enter") {
  const view = await shownView();
  const panel = view.dom.querySelector<HTMLElement>(".md-find");
  const field = panel?.querySelector<HTMLInputElement>("input[name=search]");
  const replace = panel?.querySelector<HTMLInputElement>("input[name=replace]");
  if (!panel || !field || !replace) throw new Error("the find panel is not open");
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  if (press === "Enter")
    replace.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }),
    );
  else panel.querySelector<HTMLButtonElement>(`button[name=${press}]`)?.click();
  return panel.querySelector(".md-find-count")?.textContent ?? null;
}
