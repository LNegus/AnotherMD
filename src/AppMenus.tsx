import { useRef, useState } from "react";
import { readClipboardForPaste } from "./clipboard.ts";
import { type DocumentController, useDocumentState } from "./document.ts";
import type { ExportKind } from "./export/index.ts";
import { closeWindow } from "./files.ts";
import { type Key, keyName, keyShortcuts } from "./keyNames.ts";
import { deepActive, type MenuEntry, type MenuItem, type TopMenu } from "./MenuBar.tsx";
import { type RecentFile, recentFiles } from "./recent.ts";
import { settingsScreen } from "./Settings.tsx";
import {
  DEFAULT_TEXT_SIZE,
  getSetting,
  type LineWidth,
  resetTextSize,
  setSetting,
  stepTextSize,
  TEXT_SIZES,
  useSetting,
} from "./settings.ts";
import { MAC } from "./shortcuts.ts";
import { folderHints } from "./tabFolders.ts";
import type { ThemeChoice } from "./theme.ts";

// What the window's menus hold: File, Edit and View, drawn and worked by
// src/MenuBar.tsx. Every command the toolbar's buttons had is here, by the
// rules they had for when they can run: Save, Save as… and Export only with
// a tab open, and Revert to saved only while the active tab has a file and
// unsaved changes. The Recent menu's files are in Open recent, with Reopen
// closed tab and Clear recent files, as VS Code has them.
//
// Each key shown is one the app has (src/shortcuts.ts, and the editor's
// own: undo, redo, select all and the clipboard's); none is added here.
// Exit has none: Alt+F4 is the system's, and closes the window the same
// way.
//
// Paste reads the clipboard (src/clipboard.ts), and Exit asks to close the
// window (src/files.ts, `closeWindow`): each with the one permission it
// needs (2026-12-07).

/** What Open recent shows: nothing yet, Rust's list, or why it couldn't. */
type Listing = null | { files: readonly RecentFile[] } | { error: string };

/** An item with `label` that runs `run`, with key `key`, unless `disabled`. */
const item = (
  label: string,
  run: () => unknown,
  { key, disabled, check }: { key?: Key | string; disabled?: boolean; check?: MenuItem["check"] } = {},
): MenuItem => ({
  kind: "item",
  label,
  keys: typeof key === "string" ? key : key && keyName(key),
  // `-` by its key's value: `Minus` is only what a person reads.
  ariaKeys:
    typeof key === "string"
      ? undefined
      : key && keyShortcuts(key.key === "Minus" ? { ...key, key: "-" } : key),
  disabled,
  check,
  run: () => void run(),
});

const SEPARATOR: MenuEntry = { kind: "separator" };

/** The line widths, as View offers them (src/settings.ts, LINE_WIDTHS). */
const LINE_WIDTHS: readonly (readonly [LineWidth, string])[] = [
  ["narrow", "Narrow"],
  ["medium", "Medium"],
  ["wide", "Wide"],
  ["full", "Full width"],
];

const THEMES: readonly (readonly [ThemeChoice, string])[] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/**
 * Cut or copy what has the focus, as Ctrl+X and Ctrl+C do: the menus have
 * given it back by now (src/MenuBar.tsx), so in the editor it is its
 * selection, which CodeMirror takes from the browser's own `cut` or `copy`
 * event, the whole of it, scrolled out of view or not. The press that
 * chose the item lets the page write to the clipboard; it needs no
 * permission to, and reads nothing.
 */
function clipboard(command: "cut" | "copy") {
  // Deprecated, but the only way a page can ask the browser for its own
  // cut or copy; the async clipboard API would write the text without the
  // editor taking it out, for Cut.
  document.execCommand(command);
}

/** Whether `element` is a text field the user can type in. */
function isTextField(element: Element | null): element is HTMLInputElement | HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
  return (
    element instanceof HTMLInputElement &&
    ["text", "search", "url", "email", "tel"].includes(element.type) &&
    !element.readOnly &&
    !element.disabled
  );
}

/**
 * Paste the clipboard's plain text where Ctrl+V would, once the menus
 * have given the focus back (src/MenuBar.tsx): into the text field that
 * has it (the find panel's), as typed text, or else into the active tab's
 * text, which takes the focus, at its caret or over its selection, as
 * Ctrl+V pastes there (Editor.paste()). The page reads the clipboard here
 * and nowhere else (src/clipboard.ts), and starts the read before it
 * awaits anything, while the page still handles the click or key press
 * that chose Paste, which WebKitGTK requires.
 *
 * Reading it takes a moment. If, meanwhile, another tab is shown, or the
 * field loses the focus, nothing is pasted: the text is still on the
 * clipboard. Text typed meanwhile stays, and the paste goes after it, at
 * the caret. A clipboard with no text pastes nothing, so a selection
 * isn't replaced by nothing; a read the webview refuses says why.
 */
async function paste(controller: DocumentController) {
  const focused = deepActive();
  const field = isTextField(focused) ? focused : null;
  const editor = field ? null : controller.activeEditor();
  if (!field && !editor) return;
  if (editor && !focused?.closest(".cm-content")) controller.focusEditor();
  let text: string;
  try {
    text = await readClipboardForPaste();
  } catch (error) {
    controller.say(`Paste failed: ${String(error)}`);
    return;
  }
  if (text === "") {
    controller.say("The clipboard has no text to paste");
    return;
  }
  if (field) {
    // Deprecated, but the one way to type into a field that its own undo
    // keeps, as Ctrl+V's text is kept. It fires the field's `input`.
    if (deepActive() === field) document.execCommand("insertText", false, text);
  } else if (editor && controller.activeEditor() === editor) {
    editor.paste(text);
  }
}

/**
 * The menus, as they are now: what each item does, and whether it can run.
 * Each title's items are worked out as its menu is drawn, so Undo and Redo
 * read the history as it is when Edit opens.
 */
export function useAppMenus(controller: DocumentController): TopMenu[] {
  const { shown, revertible } = useDocumentState(controller);
  // Read here so the ticks are drawn again when a setting changes.
  const formatBar = useSetting("formatBar");
  const statusBar = useSetting("statusBar");
  const textSize = useSetting("textSize");
  const lineWidth = useSetting("lineWidth");
  const theme = useSetting("theme");

  // Open recent's files: asked of Rust each time File opens, as the Recent
  // menu asked each time it opened, so the list has every open and save
  // since. A list that comes after File has opened again is dropped.
  const [listing, setListing] = useState<Listing>(null);
  const asked = useRef(0);
  const askRecent = () => {
    const current = ++asked.current;
    setListing(null);
    recentFiles().then(
      (files) => current === asked.current && setListing({ files }),
      (error: unknown) => current === asked.current && setListing({ error: String(error) }),
    );
  };

  const exportAs = (kind: ExportKind) => () => controller.exportActive(kind);
  const editor = () => controller.activeEditor();

  const recent = (): MenuEntry[] => {
    if (listing === null) return [item("Loading…", () => {}, { disabled: true })];
    if ("error" in listing)
      return [item(`Couldn't get the recent files: ${listing.error}`, () => {}, { disabled: true })];
    if (listing.files.length === 0) return [item("No recent files", () => {}, { disabled: true })];
    // The folder after a name another recent file has too, as the tabs
    // show it (src/tabFolders.ts).
    const hints = folderHints(
      listing.files.map((file, key) => ({ key, name: file.name, path: file.path })),
    );
    return listing.files.map((file, at) => ({
      kind: "item",
      label: file.name,
      detail: hints.get(at),
      title: file.path,
      ariaLabel: `${file.name}, in ${file.folder}`,
      run: () => void controller.openRecent(file.path),
    }));
  };

  const file: TopMenu = {
    label: "File",
    onOpen: askRecent,
    items: () => [
      item("New tab", () => controller.newDocument(), { key: { key: "N" } }),
      item("Open…", () => controller.open(), { key: { key: "O" } }),
      {
        kind: "submenu",
        label: "Open recent",
        items: () => [
          item("Reopen closed tab", () => controller.reopenClosedTab(), {
            key: { key: "T", shift: true },
          }),
          SEPARATOR,
          ...recent(),
          SEPARATOR,
          item("Clear recent files", () => controller.clearRecent(), {
            disabled: listing === null || !("files" in listing) || listing.files.length === 0,
          }),
        ],
      },
      SEPARATOR,
      item("Save", () => controller.save(), { key: { key: "S" }, disabled: !shown }),
      item("Save as…", () => controller.saveAs(), {
        key: { key: "S", shift: true },
        disabled: !shown,
      }),
      item("Revert to saved", () => controller.revert(), { disabled: !revertible }),
      SEPARATOR,
      {
        kind: "submenu",
        label: "Export",
        disabled: !shown,
        items: [item("HTML…", exportAs("html")), item("PDF…", exportAs("pdf"))],
      },
      item("Print…", exportAs("print"), { key: { key: "P" }, disabled: !shown }),
      SEPARATOR,
      item("Settings", () => settingsScreen.open(), { key: { key: "," } }),
      SEPARATOR,
      item("Close tab", () => controller.closeActiveTab(), {
        key: { key: "W" },
        disabled: !shown,
      }),
      // As the window's own close button: asks about unsaved changes
      // first, and keeps every tab for the next start.
      item("Exit", () =>
        closeWindow().catch((error: unknown) => controller.say(`Exit failed: ${String(error)}`)),
      ),
    ],
  };

  // Undo, Redo and Select all act where the menus give the focus back to,
  // as their keys would there: in the find panel's field, on the field
  // (Editor.edit()), so Undo and Redo can run as the field's history has
  // them.
  const edit: TopMenu = {
    label: "Edit",
    items: (focused) => {
      const history = editor()?.history(focused) ?? { undo: false, redo: false };
      return [
        item("Undo", () => editor()?.edit("undo"), { key: { key: "Z" }, disabled: !history.undo }),
        item("Redo", () => editor()?.edit("redo"), { key: { key: "Y" }, disabled: !history.redo }),
        SEPARATOR,
        item("Cut", () => clipboard("cut"), { key: { key: "X" }, disabled: !shown }),
        item("Copy", () => clipboard("copy"), { key: { key: "C" }, disabled: !shown }),
        item("Paste", () => paste(controller), { key: { key: "V" }, disabled: !shown }),
        item("Select all", () => editor()?.edit("selectAll"), {
          key: { key: "A" },
          disabled: !shown,
        }),
        SEPARATOR,
        item("Find", () => editor()?.find("find"), { key: { key: "F" }, disabled: !shown }),
        item("Replace", () => editor()?.find("replace"), {
          key: MAC ? { key: "F", alt: true } : { key: "H" },
          disabled: !shown,
        }),
      ];
    },
  };

  const smallest = textSize === TEXT_SIZES[0];
  const largest = textSize === TEXT_SIZES[TEXT_SIZES.length - 1];
  const view: TopMenu = {
    label: "View",
    items: () => [
      item("Formatting toolbar", () => setSetting("formatBar", !getSetting("formatBar")), {
        check: { kind: "checkbox", checked: formatBar },
      }),
      item("Status bar", () => setSetting("statusBar", !getSetting("statusBar")), {
        check: { kind: "checkbox", checked: statusBar },
      }),
      SEPARATOR,
      item("Larger text", () => stepTextSize(1), {
        key: { key: "Plus" },
        disabled: largest,
      }),
      item("Smaller text", () => stepTextSize(-1), {
        key: { key: "Minus" },
        disabled: smallest,
      }),
      item("Reset text size", () => resetTextSize(), {
        key: { key: "0" },
        disabled: textSize === DEFAULT_TEXT_SIZE,
      }),
      SEPARATOR,
      {
        kind: "submenu",
        label: "Line width",
        items: LINE_WIDTHS.map(([width, label]) =>
          item(label, () => setSetting("lineWidth", width), {
            check: { kind: "radio", checked: lineWidth === width },
          }),
        ),
      },
      {
        kind: "submenu",
        label: "Theme",
        items: THEMES.map(([choice, label]) =>
          item(label, () => setSetting("theme", choice), {
            check: { kind: "radio", checked: theme === choice },
          }),
        ),
      },
    ],
  };

  return [file, edit, view];
}
