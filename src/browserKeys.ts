import { MAC } from "./shortcuts.ts";

// The webview's own browser keys, which must never act on the app's page
// The app is one page that holds every tab: on Windows,
// WebView2 reloaded it on Ctrl+R and F5, which closed every tab and lost
// the unsaved text, and opened its own print and find on Ctrl+Shift+P,
// Ctrl+F and Ctrl+G (2026-11-19).
//
// `blockBrowserKeys` prevents the default of each such key, and does
// nothing else with it: none is an app shortcut (src/shortcuts.ts has
// those, and App.tsx prevents theirs), and none becomes one here. A key
// whose default is prevented still goes wherever it was going, so
// whatever in the page listens for it still hears it.
//
// When. Most of these keys nothing in the page uses, and they are stopped
// first, on the window in the capture phase, so nothing that stops a key
// on its way (`stopPropagation`) can let them through: reload above all.
// The others the editor has, or a find would: CodeMirror runs none of its
// own bindings for a key whose default is already prevented, and binds
// Alt+Left and Alt+Right (move by syntax node), Ctrl+U (Undo Selection)
// and Backspace. Those are stopped last, on the window as the key bubbles
// up, after the editor has had it: what the editor used is already
// prevented, and what it left is stopped here, such as Alt+Left with the
// caret at the document's start, where the webview would go back. Ctrl+F,
// Ctrl+G and F3 are stopped last too, so that a find in the editor, when
// there is one (the app's Ctrl+F), gets its keys.
//
// Zoom is not here. Ctrl+=, Ctrl++, Ctrl+− and Ctrl+0 are the editor's
// text size (src/shortcuts.ts), so App.tsx prevents them already. And
// WebView2's zoom control (`IsZoomControlEnabled`, which also governs
// Ctrl+wheel) is off from the start: wry sets it to Tauri's
// `zoomHotkeysEnabled`, false unless tauri.conf.json sets it, and
// e2e/browserKeys.spec.ts checks that it doesn't.
//
// Why here and not in Rust (checked 2026-11-20): WebView2 has a setting
// for exactly this, `AreBrowserAcceleratorKeysEnabled`, and wry 0.57.1
// sets it as the webview is made if asked (`with_browser_accelerator_keys`).
// Tauri 2.12.5 makes the wry webview itself, never asks, and has no option
// of its own for it. Rust could set it afterwards through `with_webview`,
// as src-tauri/src/pdf.rs reaches WebView2, but Microsoft's sample for the
// setting says a change applies after the next navigation, and the app's
// page makes none. So the keys are stopped in the page.
//
// Reuse check: `@codemirror/view`'s keymap handles keys inside an editor
// only, and these must be stopped wherever the focus is. MarkText's
// packages/desktop is Electron, which has no such keys unless a menu
// gives them. Nothing to reuse.

/** When a key is stopped: first, in the capture phase, or last. */
type When = "first" | "last";

/** With Shift, without it, or either way. */
type Shift = "with" | "without" | "either";

/**
 * The browser keys that are a key alone, with any modifiers, by
 * `KeyboardEvent.key`. The `Browser` ones are a keyboard's own buttons.
 */
const ALONE: Readonly<Record<string, When>> = {
  F3: "last", // Find Next, and with Shift Find Previous
  F5: "first", // Reload, and with Ctrl or Shift without the cache
  F7: "first", // Asks to turn caret browsing on
  F12: "first", // The developer tools
  BrowserBack: "first",
  BrowserForward: "first",
  BrowserRefresh: "first",
  BrowserStop: "first",
  BrowserSearch: "first",
  BrowserFavorites: "first",
  BrowserHome: "first",
};

/**
 * The browser keys that are Ctrl (Cmd on macOS) with a key, by
 * `KeyboardEvent.key` in lower case.
 */
const WITH_CTRL: Readonly<Record<string, readonly [Shift, When]>> = {
  r: ["either", "first"], // Reload, and with Shift without the cache
  // Print, and with Shift with the system's dialog. Ctrl+P is also the
  // app's Print…, which App.tsx prevents as well; here too, for a layout
  // whose P key types something else (see `keyOf`), which is no app key.
  p: ["either", "first"],
  i: ["with", "first"], // The developer tools
  c: ["with", "first"], // The developer tools, picking an element
  j: ["either", "first"], // Downloads, and with Shift the developer tools' console
  // Zoom Out again, as Chromium has it: Ctrl+Shift+−, read as `_`, or as
  // `-` where the webview leaves Shift out of the key.
  _: ["with", "first"],
  "-": ["with", "first"],
  f: ["without", "last"], // Find
  g: ["either", "last"], // Find Next, and with Shift Find Previous
  u: ["without", "last"], // View Source
};

/**
 * The key `e` presses, as `WITH_CTRL` names it. On a layout with no Latin
 * letters (Cyrillic, Greek, Hebrew) a letter key counts as the letter a US
 * keyboard has there, by `KeyboardEvent.code`: the webview goes by the key
 * and not by what it types, so Ctrl with the key that types `к` reloads.
 */
function keyOf(e: KeyboardEvent): string {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  const letter = /^Key([A-Z])$/.exec(e.code);
  return letter && key.length === 1 ? letter[1].toLowerCase() : key;
}

/** The kinds of `input` that take no typed text. */
const NOT_TEXT: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Whether the element `e` is pressed in takes typed text, where Backspace
 * deletes. The first in its composed path, since the editor is in a shadow
 * root (src/editor/codemirror.ts), and outside it `e.target` is the root's
 * host.
 */
function takesText(e: KeyboardEvent): boolean {
  const target = e.composedPath()[0] ?? e.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type);
}

/**
 * Whether `e`, a keydown, is one of the webview's own browser keys, and if
 * so when its default is prevented.
 */
export function browserKey(e: KeyboardEvent): When | undefined {
  // Not `ALONE[e.key]`, which would find `constructor` and the like.
  if (Object.hasOwn(ALONE, e.key)) return ALONE[e.key];
  // Back, as browsers once had it, and with Shift forward: outside a text
  // field only, where it deletes.
  if (e.key === "Backspace") return takesText(e) ? undefined : "last";
  // Back and forward. Not on macOS, where Alt with an arrow moves by a
  // word in every text field.
  if (e.key === "ArrowLeft" || e.key === "ArrowRight")
    return !MAC && e.altKey && !e.ctrlKey && !e.metaKey ? "last" : undefined;
  // Ctrl, or on macOS Cmd, and never with Alt: on Windows, AltGr is Ctrl
  // with Alt, and AltGr with a letter types a character on many layouts.
  // On macOS, Ctrl with a letter is the system's own key for moving in a
  // text field, and is left alone, as for the app's shortcuts.
  if (e.altKey || e.ctrlKey === e.metaKey || (MAC ? e.ctrlKey : e.metaKey))
    return undefined;
  const key = keyOf(e);
  if (!Object.hasOwn(WITH_CTRL, key)) return undefined;
  const [shift, when] = WITH_CTRL[key];
  return shift === "either" || (shift === "with") === e.shiftKey ? when : undefined;
}

/**
 * Stop the webview's own browser keys from acting on the page, from now
 * on. Returns what undoes it.
 */
export function blockBrowserKeys(): () => void {
  const first = (e: KeyboardEvent) => {
    if (browserKey(e) === "first") e.preventDefault();
  };
  const last = (e: KeyboardEvent) => {
    if (browserKey(e) === "last") e.preventDefault();
  };
  window.addEventListener("keydown", first, true);
  window.addEventListener("keydown", last);
  return () => {
    window.removeEventListener("keydown", first, true);
    window.removeEventListener("keydown", last);
  };
}
