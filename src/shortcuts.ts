import type { DocumentController } from "./document.ts";
import { exportMenu } from "./ExportMenu.tsx";
import { settingsScreen } from "./Settings.tsx";
import { resetTextSize, stepTextSize } from "./settings.ts";

// The app's keyboard shortcuts, in one table, one per line,
// so a task that adds one adds a line. App.tsx listens for them on the
// window, while the window's controls are drawn (src/App.tsx), and runs none while the
// prompt asks a question or the settings screen is open: both are modal.
//
// They follow the browsers' and Word's and Google Docs' conventions, the
// most widely known, and so do the keys for Settings, the editor's text
// size, the Export menu and Print…. Each is Ctrl with its key, and on macOS Cmd
// instead, never either: there, CodeMirror's own Ctrl keys keep working
// (Ctrl+O splits the line, Ctrl+N moves down one), which the app used to
// take as Open and New as well. The exception is marked `ctrl`:
// Ctrl+Tab stays Ctrl on macOS, where Cmd+Tab switches apps.
//
// The find keys are here too: Find, Replace, and the
// next and previous match, which act on the active tab's editor
// (Editor.find, src/editor/index.ts) wherever the focus is, the toolbar
// and the find panel's own fields included. Two of them are not Ctrl with
// a key: F3 is a key alone (`alone`), and Replace on macOS is Cmd+Option+F
// (`mac`), since Cmd+H hides the app there.
//
// Not here, because the editor has them, and they act on the editor that
// has the focus:
// - undo, Ctrl+Z, and redo, Ctrl+Y and Ctrl+Shift+Z (CodeMirror's default
//   and history keymaps, src/editor/codemirror.ts);
// - the formatting keys (src/editor/format.ts, "The
//   keys"): Ctrl+B bold, Ctrl+I italic, Ctrl+K link and Ctrl+Shift+X
//   strikethrough; Ctrl+Alt+1 to Ctrl+Alt+6 for a heading of that level
//   and Ctrl+Alt+0 for normal text (which no line here can be: Alt makes
//   none); and Google Docs' list keys, Ctrl+Shift+7 for a numbered list,
//   Ctrl+Shift+8 for a bullet list and Ctrl+Shift+9 for a task list.
// So none of those is ever put here for anything else. The list keys are
// the digit keys Ctrl+7 to Ctrl+9 go to a tab by, with Shift: `GO_TO`'s
// lines have `shift: false`, so they never take them, whatever the layout
// makes Shift with the key type (`keyOf`).

/**
 * Whether this is macOS, by the rule CodeMirror goes by (@codemirror/view,
 * `browser.mac`), so the app and the editor agree on which of Ctrl and Cmd
 * is whose. Read once, as CodeMirror reads it.
 */
export const MAC = /Mac/.test(navigator.platform);

/** A shortcut: Ctrl, or on macOS Cmd, with `key`, and with Shift if `shift`. */
export interface Shortcut {
  /** `KeyboardEvent.key`, lower case: `n`, `tab`, `pagedown`, `1`, `f3`. */
  readonly key: string;
  readonly shift: boolean;
  /** Ctrl on macOS too, not Cmd. */
  readonly ctrl?: true;
  /** The key by itself, with neither Ctrl nor Cmd: F3. */
  readonly alone?: true;
  /**
   * `false`: not on macOS. `"option"`: on macOS only, and with Option as
   * well as Cmd. Without it, on every platform.
   */
  readonly mac?: false | "option";
  /**
   * Runs again and again while the keys are held down: going along the
   * tabs, and the text's size, as a browser's zoom does. The others run
   * once per press, so holding Ctrl+W can't close tab after tab, nor Ctrl+O
   * queue dialog after dialog.
   */
  readonly repeats?: true;
  readonly run: (controller: DocumentController) => Promise<unknown> | void;
}

/** Ctrl+1 to Ctrl+8: that tab. Ctrl+9: the last one. */
const GO_TO: readonly Shortcut[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
  (number): Shortcut => ({
    key: String(number),
    shift: false,
    run: (c) => c.goToTab(number),
  }),
);

export const SHORTCUTS: readonly Shortcut[] = [
  { key: "n", shift: false, run: (c) => c.newDocument() }, // New
  { key: "o", shift: false, run: (c) => c.open() }, // Open…
  { key: "s", shift: false, run: (c) => c.save() }, // Save
  { key: "s", shift: true, run: (c) => c.saveAs() }, // Save As…
  { key: "w", shift: false, run: (c) => c.closeActiveTab() }, // Close Tab
  { key: "t", shift: true, run: (c) => c.reopenClosedTab() }, // Reopen Closed Tab
  // Next Tab and Previous Tab, twice over.
  { key: "tab", shift: false, ctrl: true, repeats: true, run: (c) => c.stepTab(1) },
  { key: "tab", shift: true, ctrl: true, repeats: true, run: (c) => c.stepTab(-1) },
  { key: "pagedown", shift: false, repeats: true, run: (c) => c.stepTab(1) },
  { key: "pageup", shift: false, repeats: true, run: (c) => c.stepTab(-1) },
  // Move Tab Right and Move Tab Left.
  { key: "pagedown", shift: true, repeats: true, run: (c) => c.moveActiveTab(1) },
  { key: "pageup", shift: true, repeats: true, run: (c) => c.moveActiveTab(-1) },
  ...GO_TO,
  // The Export menu, with the focus on HTML…, while a tab is open. While
  // the menu is open, its key closes it, as a click on its button does,
  // and the editor has the focus.
  {
    key: "e",
    shift: true,
    run: (c) => void (exportMenu.closeToEditor(c) || (c.getState().shown && exportMenu.open())),
  },
  // Print…, which is also the webview's own key for printing the app's
  // window: App.tsx prevents that, as it does every key here, so only
  // the export is ever printed. With the Export menu open, it closes the
  // menu first, and the editor has the focus, so the menu doesn't stay
  // over the editor after the print.
  {
    key: "p",
    shift: false,
    run: (c) => {
      exportMenu.closeToEditor(c);
      return c.exportActive("print");
    },
  }, // Print…
  { key: ",", shift: false, run: () => settingsScreen.open() }, // Settings
  // Larger Text: Ctrl+=, and Ctrl++, which is Ctrl+Shift+= on a US keyboard
  // (read as `+`, or as `=` where the webview leaves Shift out of the key)
  // and a key of its own on other layouts and on the number pad.
  { key: "=", shift: false, repeats: true, run: () => stepTextSize(1) },
  { key: "=", shift: true, repeats: true, run: () => stepTextSize(1) },
  { key: "+", shift: true, repeats: true, run: () => stepTextSize(1) },
  { key: "+", shift: false, repeats: true, run: () => stepTextSize(1) },
  // Smaller Text: the `-` key, wherever the layout puts it (`keyOf`), and
  // the number pad's.
  { key: "-", shift: false, repeats: true, run: () => stepTextSize(-1) },
  // Default Text Size: the `0` key, by its code as Ctrl+1 to Ctrl+9 are,
  // and the number pad's. Not Ctrl+Alt+0, which is reserved.
  { key: "0", shift: false, run: () => resetTextSize() },
  // Find, and Replace: Ctrl+H, and on macOS Cmd+Option+F.
  { key: "f", shift: false, run: (c) => c.activeEditor()?.find("find") },
  { key: "h", shift: false, mac: false, run: (c) => c.activeEditor()?.find("replace") },
  { key: "f", shift: false, mac: "option", run: (c) => c.activeEditor()?.find("replace") },
  // Next Match and Previous Match, twice over. Held down, they keep going.
  { key: "f3", shift: false, alone: true, repeats: true, run: (c) => c.activeEditor()?.find("next") },
  { key: "f3", shift: true, alone: true, repeats: true, run: (c) => c.activeEditor()?.find("previous") },
  { key: "g", shift: false, repeats: true, run: (c) => c.activeEditor()?.find("next") },
  { key: "g", shift: true, repeats: true, run: (c) => c.activeEditor()?.find("previous") },
];

/**
 * The key `e` presses, as the table names it: `KeyboardEvent.key` in lower
 * case (Shift makes a letter upper case; so can Caps Lock). A digit key
 * counts as its digit whatever the layout puts on it unshifted (AZERTY has
 * `&` there), by `KeyboardEvent.code`. So does a letter key with Alt held,
 * which on macOS, as Option, makes the key type something else (`ƒ` for
 * F).
 *
 * But a key that types `-` is `-`, Smaller Text, wherever it is. On
 * AZERTY the main keys' only `-` is on the 6 key, unshifted,
 * so it can't be read as 6 there, or Ctrl+− would go to tab 6. Tab 6 is
 * then Ctrl with the number pad's 6, which is `6` by its key, as on every
 * layout, or Ctrl+Tab and Ctrl+PageDown along the tabs. Only `-`: the
 * layouts with `+` on a digit key (Czech, Slovak) have `=` on a key of its
 * own, so Ctrl+= makes the text larger there and Ctrl+1 stays tab 1.
 * Nothing with Shift changes: AZERTY's 6 key types `6` then, and Google
 * Docs' list keys are the editor's, read by the digit key
 * (src/editor/format.ts).
 */
function keyOf(e: KeyboardEvent): string {
  if (e.key === "-") return "-";
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1];
  const letter = e.altKey ? /^Key([A-Z])$/.exec(e.code) : null;
  return letter ? letter[1].toLowerCase() : e.key.toLowerCase();
}

/** Whether `e` holds the modifiers `shortcut` is pressed with, but for Shift. */
function held(shortcut: Shortcut, e: KeyboardEvent): boolean {
  if (shortcut.alone) return !e.ctrlKey && !e.metaKey && !e.altKey;
  if (shortcut.mac !== undefined && (shortcut.mac === false) === MAC)
    return false;
  // Alt makes it none, but for the one with Option; and so does the other
  // platform's modifier, or both at once.
  if (e.altKey !== (shortcut.mac === "option")) return false;
  if (e.ctrlKey === e.metaKey) return false;
  return shortcut.ctrl || !MAC ? e.ctrlKey : e.metaKey;
}

/**
 * The shortcut `e` presses, if any. Alt makes it none, and so does the
 * other platform's modifier, or both at once; but see `Shortcut.alone` and
 * `Shortcut.mac`.
 */
export function shortcutFor(e: KeyboardEvent): Shortcut | undefined {
  const key = keyOf(e);
  return SHORTCUTS.find(
    (shortcut) =>
      shortcut.key === key && shortcut.shift === e.shiftKey && held(shortcut, e),
  );
}
