// For e2e/fileNotice.spec.ts, imported into the harness page from the dev
// server, as e2e/themeVariablesPage.ts is: the notice above the editor
// (src/FileNotice.tsx) and the tab bar (src/TabBar.tsx), drawn from given
// states with the app's styles (src/themes.css, src/index.css), laid out as
// the App lays them out (src/App.tsx): the tab bar, the notice, then the
// editor's place, in a column filling the window. In the App the document
// controller (src/document.ts) sets the notice and each tab's `disk`; here
// the tests give them.
//
// The tab bar is given a stand-in for the App's DocumentController: it
// reads the tabs from it, and what it is asked to do is recorded.
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type {
  DocumentController,
  DocumentState,
  TabState,
} from "../src/document.ts";
import {
  FileNotice,
  type FileAction,
  type FileNoticeState,
} from "../src/FileNotice.tsx";
import { TabBar } from "../src/TabBar.tsx";
import "../src/themes.css";
import "../src/index.css";

/** What the page draws. */
export interface Drawn {
  tabs?: TabState[];
  notice?: FileNoticeState | null;
}

/** Every action the notice's buttons called back with, in order. */
const actions: FileAction[] = [];
/** Everything the tab bar asked the controller to do, in order. */
const asked: string[] = [];

let state: DocumentState = {
  shown: true,
  label: "",
  modified: false,
  revertible: false,
  closingTabs: false,
  status: "",
  statusSaid: 0,
  statusTip: null,
  savedAt: null,
  question: null,
  notice: null,
  tabs: [],
};
const listeners = new Set<() => void>();

/** The tab bar's stand-in for the App's controller. */
const controller = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getState: () => state,
  moveTab: (key: number, to: number) => asked.push(`move ${key} to ${to}`),
  focusEditor: () => asked.push("focus editor"),
  closeTab: (key: number) => {
    asked.push(`close ${key}`);
    return Promise.resolve(true);
  },
  show: (key: number) => asked.push(`show ${key}`),
  activate: (key: number) => asked.push(`activate ${key}`),
} as unknown as DocumentController;

let root: Root | null = null;
let notice: FileNoticeState | null = null;

function View() {
  return (
    <main className="app">
      <button type="button" className="before">
        Before
      </button>
      <TabBar controller={controller} />
      <FileNotice notice={notice} onAction={(action) => actions.push(action)} />
      <div className="editors">
        <div className="editor-host" tabIndex={0}>
          The editor's place.
        </div>
      </div>
    </main>
  );
}

/**
 * Draw `drawn`: the tabs given, and the notice given, or none with null;
 * what isn't given stays as it is. Synchronous: drawn when this returns.
 */
export function draw(drawn: Drawn) {
  if (drawn.notice !== undefined) notice = drawn.notice;
  if (drawn.tabs !== undefined) state = { ...state, tabs: drawn.tabs };
  if (!root) {
    const element = document.body.appendChild(document.createElement("div"));
    element.id = "notice-page";
    root = createRoot(element);
  }
  const drawing = root;
  flushSync(() => drawing.render(<View />));
  // The tab bar reads its tabs from the controller.
  flushSync(() => {
    for (const listener of listeners) listener();
  });
}

/** The actions called back, and what the tab bar asked for, so far. */
export function calls() {
  return { actions: [...actions], asked: [...asked] };
}

/** The page's theme, as src/theme.ts sets it on <html>. */
export function setTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
}

/** A CSS colour as red, green, blue (0 to 255) and alpha (0 to 1). */
function rgba(css: string): number[] {
  const parts = /rgba?\(([^)]*)\)/.exec(css)?.[1].split(/[\s,/]+/) ?? [];
  const [r, g, b, a = "1"] = parts.filter(Boolean);
  if (r === undefined) throw new Error(`not an rgb() colour: ${css}`);
  return [Number(r), Number(g), Number(b), Number(a)];
}

/** `top` drawn over the opaque colour `below`. */
function over(top: number[], below: number[]): number[] {
  return [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3]));
}

/** WCAG 2's relative luminance. */
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast ratio between two opaque colours. */
function ratio(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** What is drawn behind `element`: its background and its ancestors'. */
function behind(element: Element): number[] {
  const layers: number[][] = [];
  for (let node: Element | null = element; node; node = node.parentElement)
    layers.push(rgba(getComputedStyle(node).backgroundColor));
  let colour = [255, 255, 255];
  for (const layer of layers.reverse()) colour = over(layer, colour);
  return colour;
}

/** A theme property's value, as a colour, resolved by the browser. */
function property(name: string): number[] {
  const probe = document.body.appendChild(document.createElement("span"));
  probe.style.color = `var(${name})`;
  const colour = rgba(getComputedStyle(probe).color);
  probe.remove();
  return colour;
}

/**
 * WCAG 2's contrast ratios for what is drawn now, in the page's theme:
 * - text: the notice's message, and each button's label on its background
 *   and on the background a button has under the pointer;
 * - outlines: the focus outline, on the notice (its buttons have the
 *   settings screen's look, with no outline of their own, told apart by
 *   their labels and their background);
 * - markers: each tab marker on its tab's background, and on the
 *   backgrounds a tab has when active and under the pointer.
 */
export function contrasts() {
  const text: Record<string, number> = {};
  const outlines: Record<string, number> = {};
  const markers: Record<string, number> = {};
  const bar = document.querySelector(".file-notice");
  if (bar) {
    const message = bar.querySelector(".file-notice-message");
    if (!message) throw new Error("the notice has no message");
    const barBackground = behind(bar);
    text.message = ratio(
      over(rgba(getComputedStyle(message).color), barBackground),
      barBackground,
    );
    for (const button of bar.querySelectorAll("button")) {
      const style = getComputedStyle(button);
      const label = button.textContent ?? "";
      const background = behind(button);
      const colour = over(rgba(style.color), background);
      text[label] = ratio(colour, background);
      const hover = over(property("--md-settings-control-hover-bg"), barBackground);
      text[`${label}, under the pointer`] = ratio(colour, hover);
    }
    outlines.focus = ratio(property("--md-accent"), barBackground);
  }
  for (const marker of document.querySelectorAll(".tab-disk")) {
    const tab = marker.closest(".tab");
    if (!tab) throw new Error("a marker outside a tab");
    const name = tab.querySelector(".tab-name")?.textContent ?? "";
    const colour = rgba(getComputedStyle(marker).color);
    const bar = behind(tab.parentElement ?? tab);
    markers[name] = ratio(over(colour, behind(tab)), behind(tab));
    for (const [state, variable] of [
      ["active", "--md-tab-active-bg"],
      // A tab under the pointer has no background of its own.
      ["on the frame", "--md-frame-bg"],
    ]) {
      const background = over(property(variable), bar);
      markers[`${name}, ${state}`] = ratio(over(colour, background), background);
    }
  }
  return { text, outlines, markers };
}
