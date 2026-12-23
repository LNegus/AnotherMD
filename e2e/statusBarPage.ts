// For e2e/statusBar*.spec.ts: the status bar as it changes, read in the
// App's page, and acts at a moment the spec can't reach from outside, such
// as between two slices of a count. A spec imports this file into the page
// from the dev server, as e2e/lineWidth.spec.ts does lineWidthPage.ts, so
// it gets the editor's own module instances.

/** What the bar showed at a moment, with the tab shown then. */
export interface Seen {
  /** performance.now() when it was seen. */
  at: number;
  /** The toolbar's file: the active tab's. */
  label: string;
  position: string;
  counts: string;
}

/** An element's text, with the bar's no-break spaces as spaces. */
const text = (selector: string) =>
  (document.querySelector(selector)?.textContent ?? "").replace(/\u00a0/g, " ");

/** The active document's label: the title row's name's tooltip. */
const fileLabel = () => document.querySelector(".title-name")?.getAttribute("title") ?? "";

/**
 * The counts as one string, as the bar once showed them: the lines, which
 * are now its tooltip, then the characters and the words. "" until they
 * are counted.
 */
function counts(): string {
  const figures = [...document.querySelectorAll(".status-bar .status-counts > span")];
  if (!figures.length) return "";
  const lines = document.querySelector(".status-bar .status-place")?.getAttribute("title");
  return [lines, ...figures.map((figure) => figure.textContent)].join(" · ");
}

function now(): Seen {
  return {
    at: performance.now(),
    label: fileLabel(),
    position: text(".status-bar .status-position"),
    counts: counts(),
  };
}

declare global {
  interface Window {
    /** Every change watch() saw, in order. */
    statusBarSeen?: Seen[];
    /** performance.now() at each keydown, from watch() on. */
    statusBarKeys?: number[];
  }
}

/**
 * Record what the bar shows each time any of it, or the toolbar's file,
 * changes, from now on, in `window.statusBarSeen`, and each keydown's time
 * in `window.statusBarKeys`. Read in a microtask after the change, before
 * the page draws again.
 */
export function watch() {
  const seen: Seen[] = [now()];
  const keys: number[] = [];
  window.statusBarSeen = seen;
  window.statusBarKeys = keys;
  window.addEventListener("keydown", () => keys.push(performance.now()), true);
  new MutationObserver(() => {
    const last = seen[seen.length - 1];
    const current = now();
    if (
      current.label !== last.label ||
      current.position !== last.position ||
      current.counts !== last.counts
    )
      seen.push(current);
  }).observe(document.querySelector(".app")!, {
    subtree: true,
    childList: true,
    characterData: true,
  });
}

/** The shown tab's CodeMirror view, with `viewIn` from the editor's module. */
function shownView(viewIn: typeof import("../src/editor/codemirror.ts").viewIn) {
  const hosts = [...document.querySelectorAll<HTMLElement>(".editor-host")].filter(
    (host) => host.style.display !== "none",
  );
  if (hosts.length !== 1) throw new Error(`${hosts.length} editors are shown, not one`);
  const view = viewIn(hosts[0])?.view;
  if (!view) throw new Error("the shown tab has no editor");
  return view;
}

/** What can be done the moment a count is under way. */
export type MidCount =
  /** The previous tab, by its key (Ctrl+Shift+Tab). */
  | "previous tab"
  /** Close the shown tab (Ctrl+W). */
  | "close"
  /** Hide the bar (src/settings.ts, setSetting). */
  | "hide bar"
  /** Type `x` at the document's start, as an edit of the user's would. */
  | "edit";

declare global {
  interface Window {
    /** midCount()'s wait: resolves once it has acted. */
    statusBarMidCount?: Promise<void>;
  }
}

/**
 * From now on, wait until the toolbar names `label` and the bar's counts
 * are empty, as they are while that tab's first count is under way, then
 * do `what` at once, in that microtask: before the count's next slice.
 * Clears the page's count measures (src/editor/counts.ts, `measure`; only
 * with the test bridge) just after, so those left are the work done
 * afterwards. Resolves once it is waiting; `window.statusBarMidCount`
 * resolves once it has acted.
 */
export async function midCount(what: MidCount, label: string): Promise<void> {
  const settings = await import("../src/settings.ts");
  const { viewIn } = await import("../src/editor/codemirror.ts");
  window.statusBarMidCount = midCountNow(what, label, settings, viewIn);
}

async function midCountNow(
  what: MidCount,
  label: string,
  settings: typeof import("../src/settings.ts"),
  viewIn: typeof import("../src/editor/codemirror.ts").viewIn,
): Promise<void> {
  const ready = () => {
    const counts = document.querySelector(".status-bar .status-counts");
    return fileLabel() === label && counts !== null && counts.textContent === "";
  };
  await new Promise<void>((resolve, reject) => {
    const act = () => {
      try {
        actNow();
        resolve();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const actNow = () => {
      if (what === "previous tab" || what === "close")
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: what === "close" ? "w" : "Tab",
            code: what === "close" ? "KeyW" : "Tab",
            ctrlKey: true,
            shiftKey: what === "previous tab",
            bubbles: true,
            cancelable: true,
          }),
        );
      else if (what === "hide bar") settings.setSetting("statusBar", false);
      else
        shownView(viewIn).dispatch({
          changes: { from: 0, insert: "x" },
          userEvent: "input.type",
        });
      performance.clearMeasures();
    };
    if (ready()) {
      act();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      observer.disconnect();
      act();
    });
    observer.observe(document.querySelector(".app")!, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}

/** The count measures recorded since they were last cleared: each slice's ms. */
export function slices(): { start: number; duration: number }[] {
  return performance
    .getEntriesByName("anothermd:count")
    .map(({ startTime, duration }) => ({ start: startTime, duration }));
}

/** Clear the count measures. */
export function clearSlices() {
  performance.clearMeasures("anothermd:count");
}

/**
 * Select `ranges` ([anchor, head] each) in the shown tab, the last one the
 * main selection, as an edit of the user's would. The editor keeps one
 * selection range (CodeMirror's EditorState.allowMultipleSelections is
 * off: nothing in the app turns it on), so this turns it on in that
 * editor first.
 */
export async function select(ranges: [number, number][]) {
  const { viewIn } = await import("../src/editor/codemirror.ts");
  const { EditorSelection, EditorState, StateEffect } = await import("@codemirror/state");
  const view = shownView(viewIn);
  view.dispatch({
    effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)),
  });
  view.dispatch({
    selection: EditorSelection.create(
      ranges.map(([anchor, head]) => EditorSelection.range(anchor, head)),
      ranges.length - 1,
    ),
    userEvent: "select",
  });
}

/** Show the bar, or hide it, as its Settings switch does. */
export async function showBar(on: boolean) {
  const { setSetting } = await import("../src/settings.ts");
  setSetting("statusBar", on);
}
