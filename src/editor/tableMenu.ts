// The table menu: right-click a table, drawn or as its markdown, and a
// small menu of the app's own opens at the pointer, with the table
// editor's operations for the cell clicked (tableEdit.ts): Insert row
// above and below, Delete row, Insert column left and right, Delete
// column, and Align column: Left, Centre, Right or None, the column's
// alignment marked. An item that can't apply to that cell is disabled,
// as tableOperations() has it: Insert row above and Delete row on the
// header row (and on the delimiter row, which only the markdown has), and
// Delete column on the only column. While the document is read-only (the
// app's setReadOnly()) every item is.
//
// Where it opens:
// - On a drawn table's cell. livePreview/tables.ts, which draws the table
//   and so knows its cells, finds the cell and calls openTableMenu(). The
//   row and the column are the drawn cell's, as tableEdit.ts asks.
// - On a table's markdown: at the cell the pointer is over
//   (tablePlaceAt() at that position), here.
// - From the keyboard, the menu key or Shift+F10, with the caret on a
//   table's markdown: for the cell at the caret, below the caret. Neither
//   key is bound anywhere else in the app; elsewhere both are left alone.
//   The key's own contextmenu event opens the menu the same way if the
//   key didn't (a webview that sends the event alone); one that follows
//   the key, as Windows sends it, goes to the open menu, which has the
//   focus, and only has its default prevented.
//
// The table and the caret stay as they are. A right-click on a table, drawn
// or as markdown, keeps the browser from moving the caret to the pointer
// (its default for the right button's mousedown in an editable element), so
// a drawn table isn't turned into its markdown and the selection is where it
// was. An item's edit is tableEdit()'s transaction, dispatched as it is: one
// undo step, setting no selection, so the selection is moved by the edit
// only, and a drawn table that no selection range touches is drawn again
// with the change.
//
// The webview's own context menu, which has Reload and would lose every
// tab's unsaved text, never opens on a table: the right-click's contextmenu
// event has its default prevented there, drawn or as markdown, on a cell or
// not, and on this menu itself. Elsewhere the event is left alone. This is a
// menu in the page, not a Tauri menu, so it needs no permission.
//
// Keys and closing, as the app's other menus have them (src/MenuBar.tsx,
// src/ExportMenu.tsx; the WAI-ARIA menu pattern): the first enabled item has
// the focus as it opens; the arrow keys, Home and End move through the
// enabled items; Enter or Space picks one, as does a click; Escape, and Tab,
// close it and give the focus back to the editor, with its caret and
// selection as they were and nothing scrolled. Picking an item gives the
// focus back too. It also closes on a click or the focus going anywhere
// else (the focus then stays there), on a scroll anywhere in the window, on
// the window resizing, and on an edit that touches the table's text, such
// as a reload (the focus then goes back to the editor, if the menu had it).
// A tab switch hides the editor (index.ts, Editor.hide), which takes the
// focus from whatever in the editor has it, the menu included, so the menu
// closes. An edit elsewhere in the document leaves it open, with the cell's
// place moved by the edit. A mousedown in the menu doesn't move the focus,
// so that a click on an item, in a webview where clicking a button doesn't
// focus it (WebKit on macOS; src/ExportMenu.tsx), doesn't lose the focus
// first and close the menu before the click.
//
// The look is the File menu's (src/index.css, "The menus"):
// the same theme properties (src/themes.css) for the background, the
// outline, the shadow, the item under the pointer or with the focus and
// the separators; the page's typeface at the menus' size, whatever the
// editor's text size; headings muted, disabled items faded. The editor is in a
// shadow root (codemirror.ts, "Styles and the CSP"), which the page's rules
// don't reach, so the rules are this file's base theme, and the properties
// inherit in. The menu is `position: fixed` in the editor's outer element,
// as CodeMirror's own tooltips are, so its box isn't clipped by the scroller
// and it stays where it opened; at a window edge it opens to the pointer's
// left or above it instead, as a system menu does, and where there is room
// on neither side, as near the pointer as the window allows.
//
// Nothing here runs on a keystroke in the editor but the two keys' check of
// the caret's line, and the plugin's update, which returns at once while no
// menu is open. A table is read (tableAt) only for the right button and the
// two keys, and when an item is picked.
//
// A table not read yet. The menu reads its table with
// tableEdit.ts's tableRead(), which waits for the parser no longer than a
// key may (limits.ts, MAX_KEY_WAIT_MS). Far past the parse in a large
// document, as just after a jump to its end, that can run out before the
// table is reached. The menu then opens as it would on a table, at the
// same place and with the same keys, holding one disabled item that says
// the table isn't read yet: a line with a pipe may be a table's row, and
// the webview's own menu stays shut there as on one. The background parse
// goes on meanwhile, and the next right-click finds the table read.
//
// Reuse check (2026-11-23; licences as published on npm):
// - @codemirror/* and @lezer/*: no context menu. @codemirror/view's
//   tooltips (showTooltip) are placed at a document position, not at the
//   pointer, and take no focus; its panels are docked to the editor's edge.
// - CodeMirror 6 extensions: none found that opens a menu (an npm search
//   for a CodeMirror context menu gives only CodeMirror's own packages).
//   @radix-ui/react-context-menu 2.4.1 (MIT) is a React component, for the
//   app's React code, and a dependency for what is about 350 lines here.
// - MarkText's packages/desktop (e4ed4cf4, 2026-11-17): its editor's
//   context menu is Electron's native Menu, built in the main process
//   (src/main/contextMenu/editor/), with cut, copy, paste and paragraph
//   items and none for tables; Muya's table menu
//   (packages/muya/src/ui/tableRowColumMenu) is a floating menu over Muya's
//   own blocks, opened from a row's or a column's handle, with Insert Row
//   Above, Insert Row Below and Remove Row, or the column's three. Its
//   items' names are this menu's; nothing else carries over.
// - Typora (proprietary; its documented behaviour only): a right-click in a
//   table offers its rows and columns, and its alignment with the current
//   one marked, as here.
// - The app's own menus (src/MenuBar.tsx, src/ExportMenu.tsx): a list of
//   buttons with role="menu" and role="menuitem", not a <select> or a
//   native menu, whose keys and look are copied here. They are React, in
//   the page around the editor; this one is in the editor, which has no
//   React, so it is plain DOM.
// No new dependency.
import type { Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

import {
  columnAlignment,
  type TableAlignment,
  tableAt,
  tableEdit,
  type TableOperation,
  tableOperations,
  tablePlaceRead,
  tableRead,
  UNREAD,
} from "./tableEdit.ts";

/**
 * The cell the menu acts on: a position on one of its table's lines, and
 * its row (0 the header, 1 the delimiter row, 2 the first body row) and
 * column, from 0 (tableEdit.ts, TablePlace).
 */
export interface MenuCell {
  pos: number;
  row: number;
  column: number;
}

/** Where the menu opens: a point in the window, in CSS pixels. */
export interface MenuPoint {
  x: number;
  y: number;
}

const MENU = "cm-table-menu";

/** The items above the alignment, in groups with a line between. */
const GROUPS: readonly (readonly { operation: TableOperation; label: string }[])[] = [
  [
    { operation: "insertRowAbove", label: "Insert row above" },
    { operation: "insertRowBelow", label: "Insert row below" },
    { operation: "deleteRow", label: "Delete row" },
  ],
  [
    { operation: "insertColumnLeft", label: "Insert column left" },
    { operation: "insertColumnRight", label: "Insert column right" },
    { operation: "deleteColumn", label: "Delete column" },
  ],
];

/** Align column's items. */
const ALIGNMENTS: readonly {
  operation: TableOperation;
  label: string;
  alignment: TableAlignment;
}[] = [
  { operation: "alignLeft", label: "Left", alignment: "left" },
  { operation: "alignCenter", label: "Centre", alignment: "center" },
  { operation: "alignRight", label: "Right", alignment: "right" },
  { operation: "alignNone", label: "None", alignment: null },
];

/**
 * The menu's element, and the one inside it that holds its items: the
 * menu scrolls, and the items' background is drawn inside it, with them,
 * so that Chromium smooths their letters in colour (see THEME).
 */
function menuElement() {
  const menu = document.createElement("div");
  menu.className = MENU;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Table");
  // So that it can have the focus when no item is enabled, for Escape.
  menu.tabIndex = -1;
  const items = document.createElement("div");
  items.className = `${MENU}-items`;
  menu.append(items);
  return { menu, items };
}

/** The menu's element, with an item for each operation. */
function build(offered: ReadonlySet<TableOperation>, alignment: TableAlignment) {
  const { menu, items } = menuElement();
  const item = (operation: TableOperation, label: string, checked?: boolean) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", checked === undefined ? "menuitem" : "menuitemradio");
    if (checked !== undefined) button.setAttribute("aria-checked", String(checked));
    // Out of the tab order: Tab closes the menu.
    button.tabIndex = -1;
    button.dataset.operation = operation;
    button.disabled = !offered.has(operation);
    const mark = document.createElement("span");
    mark.className = `${MENU}-mark`;
    mark.setAttribute("aria-hidden", "true");
    if (checked) mark.textContent = "✓";
    button.append(mark, label);
    return button;
  };
  const line = () => {
    const hr = document.createElement("hr");
    hr.setAttribute("role", "separator");
    return hr;
  };
  for (const group of GROUPS) {
    if (items.childElementCount) items.append(line());
    for (const { operation, label } of group) items.append(item(operation, label));
  }
  items.append(line());
  const align = document.createElement("div");
  align.setAttribute("role", "group");
  align.setAttribute("aria-label", "Align column");
  const heading = document.createElement("div");
  heading.className = `${MENU}-heading`;
  heading.setAttribute("aria-hidden", "true");
  heading.textContent = "Align column";
  align.append(heading);
  for (const a of ALIGNMENTS) align.append(item(a.operation, a.label, a.alignment === alignment));
  items.append(align);
  return menu;
}

/**
 * The menu's element for a table not read yet: one disabled item that says
 * so, and nothing to pick.
 */
function buildUnread() {
  const { menu, items } = menuElement();
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("role", "menuitem");
  button.tabIndex = -1;
  button.disabled = true;
  const mark = document.createElement("span");
  mark.className = `${MENU}-mark`;
  mark.setAttribute("aria-hidden", "true");
  button.append(mark, UNREAD_LABEL);
  items.append(button);
  return menu;
}

/** What the menu says of a table not read yet. */
const UNREAD_LABEL = "The table isn't read yet: try again in a moment";

/** The enabled items of `menu`, in order. */
const enabled = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLButtonElement>("button:enabled"),
];

/**
 * Put `menu`, in the window at `point`, where it fits: to the point's
 * left, or above it, if there is no room to its right or below it; where
 * there is room on neither side, as near the point as the window allows,
 * against its far edge.
 */
function placeAt(menu: HTMLElement, { x, y }: MenuPoint) {
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  const box = menu.getBoundingClientRect();
  // A fixed box is placed in the window, unless an element around it is
  // transformed; then it is placed in that element, and this is how far.
  const dx = box.left - x;
  const dy = box.top - y;
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const along = (at: number, size: number, room: number) =>
    at + size <= room ? at : at - size >= 0 ? at - size : Math.max(0, room - size);
  const left = along(x, box.width, width);
  const top = along(y, box.height, height);
  menu.style.left = `${left - dx}px`;
  menu.style.top = `${top - dy}px`;
}

/** The open menu. */
interface Open {
  readonly element: HTMLElement;
  /** The cell, its position moved by edits elsewhere. */
  cell: MenuCell;
  /** Its table's text, likewise; an edit that touches it closes the menu. */
  from: number;
  to: number;
  /** Takes the menu's listeners off. */
  readonly stop: () => void;
}

/** Each editor's menu, open or not. */
class Menu {
  private open: Open | null = null;
  private destroyed = false;
  private readonly view: EditorView;
  constructor(view: EditorView) {
    this.view = view;
  }

  update(update: ViewUpdate) {
    const { open } = this;
    if (!open || !update.docChanged) return;
    const { changes } = update;
    if (changes.touchesRange(open.from, open.to)) {
      // Not in the update itself: focusing the editor reads its state.
      const refocus = this.hasFocus();
      this.close(false);
      if (refocus)
        queueMicrotask(() => {
          if (!this.destroyed && !this.open) this.view.focus();
        });
      return;
    }
    open.from = changes.mapPos(open.from, 1);
    open.to = changes.mapPos(open.to, -1);
    open.cell = { ...open.cell, pos: changes.mapPos(open.cell.pos, 1) };
  }

  destroy() {
    this.destroyed = true;
    this.close(false);
  }

  /** Whether the menu has the focus. */
  private hasFocus() {
    const active = this.view.root.activeElement;
    return !!this.open && active instanceof Node && this.open.element.contains(active);
  }

  /**
   * Open the menu for `cell` at `point`; false if there is no table there.
   * Where the table isn't read yet, the menu says so (see "A table not read
   * yet", above).
   */
  show(cell: MenuCell, point: MenuPoint): boolean {
    this.close(false);
    const { view } = this;
    const { state } = view;
    const table = tableRead(state, cell.pos);
    if (!table) return false;
    let element: HTMLElement;
    let span: { from: number; to: number };
    if (table === UNREAD) {
      element = buildUnread();
      span = state.doc.lineAt(cell.pos);
    } else {
      const place = { table, row: cell.row, column: cell.column };
      const offered = new Set(state.readOnly ? [] : tableOperations(place));
      element = build(offered, columnAlignment(table, cell.column));
      span = table;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const items = enabled(element);
      const at = items.indexOf(e.target as HTMLButtonElement);
      const focus = (index: number) =>
        items.at(index % items.length)?.focus({ preventScroll: true });
      switch (e.key) {
        case "Escape":
        case "Tab":
          this.close(true);
          break;
        case "ArrowDown":
          focus(at + 1);
          break;
        case "ArrowUp":
          focus(at <= 0 ? -1 : at - 1);
          break;
        case "Home":
          focus(0);
          break;
        case "End":
          focus(-1);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      const button = e.target instanceof Element ? e.target.closest("button") : null;
      if (button && !button.disabled && element.contains(button))
        this.pick(button.dataset.operation as TableOperation);
    };
    const keepFocus = (e: MouseEvent) => e.preventDefault();
    const elsewhere = (e: Event) => {
      if (!e.composedPath().includes(element)) this.close(false);
    };
    const focusLeft = (e: FocusEvent) => {
      const next = e.relatedTarget;
      if (!(next instanceof Node && element.contains(next))) this.close(false);
    };
    const moved = () => this.close(this.hasFocus());
    element.addEventListener("keydown", onKeyDown);
    element.addEventListener("click", onClick);
    element.addEventListener("mousedown", keepFocus);
    element.addEventListener("contextmenu", keepFocus);
    element.addEventListener("focusout", focusLeft);
    // The editor's shadow root (codemirror.ts), or the document.
    const root = view.root as Document | ShadowRoot;
    document.addEventListener("pointerdown", elsewhere, true);
    // A scroll doesn't leave the shadow root it happens in, such as a wide
    // table's own.
    document.addEventListener("scroll", moved, true);
    root.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    const stop = () => {
      element.removeEventListener("focusout", focusLeft);
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("scroll", moved, true);
      root.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
    };

    this.open = { element, cell, from: span.from, to: span.to, stop };
    view.dom.appendChild(element);
    placeAt(element, point);
    (enabled(element)[0] ?? element).focus({ preventScroll: true });
    return true;
  }

  /**
   * Close the menu, if it is open, and with `refocus` give the editor the
   * focus.
   */
  close(refocus: boolean) {
    const { open } = this;
    if (!open) return;
    this.open = null;
    open.stop();
    open.element.remove();
    if (refocus && !this.destroyed) this.view.focus();
  }

  /** Make `operation` at the menu's cell, and close it. */
  private pick(operation: TableOperation) {
    const { open, view } = this;
    if (!open) return;
    const { cell } = open;
    this.close(true);
    const { state } = view;
    const table = tableAt(state, cell.pos);
    const edit =
      table && tableEdit(state, { table, row: cell.row, column: cell.column }, operation);
    if (edit) view.dispatch(edit);
  }
}

const MENU_PLUGIN = ViewPlugin.fromClass(Menu);

/**
 * Open the menu for `cell` at `point`, closing any menu open in the editor.
 * False, opening nothing, if there is no table at the cell's position.
 */
export function openTableMenu(view: EditorView, cell: MenuCell, point: MenuPoint): boolean {
  return view.plugin(MENU_PLUGIN)?.show(cell, point) ?? false;
}

/**
 * Whether a contextmenu event comes from the pointer: the right button, or
 * Ctrl with a click, macOS's right-click. One from the keyboard (the menu
 * key, Shift+F10) has neither.
 */
const fromPointer = (event: MouseEvent) => event.button === 2 || event.ctrlKey;

/**
 * The cell of a table's markdown under `event`'s pointer; null if that
 * isn't on a table's lines.
 */
function cellUnder(view: EditorView, event: MouseEvent): MenuCell | null {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  const place = tablePlaceRead(view.state, pos);
  // No cell of a table not read yet: the menu says so.
  if (place === UNREAD) return { pos, row: -1, column: -1 };
  return place && { pos, row: place.row, column: place.column };
}

/** The menu at the caret, from the keyboard; false if it isn't on a table. */
function fromKeyboard(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const place = tablePlaceRead(view.state, head);
  if (!place) return false;
  const caret = view.coordsAtPos(head, 1) ?? view.coordsAtPos(head, -1);
  const box = view.contentDOM.getBoundingClientRect();
  return openTableMenu(
    view,
    place === UNREAD
      ? { pos: head, row: -1, column: -1 }
      : { pos: head, row: place.row, column: place.column },
    caret ? { x: caret.left, y: caret.bottom } : { x: box.left, y: box.top },
  );
}

/**
 * The menu's rules (see the top of this file): the
 * File menu's look (src/index.css, "The menus"), in its colours: a
 * card with 8-pixel corners and a soft shadow, 4 pixels above and below
 * its items; 13-pixel text in the page's typeface; each item a 24-pixel
 * row inset 4 pixels from the card's sides, with 26 pixels on its left
 * for the alignment's mark; the item with the focus, or under the
 * pointer, in solid blue with white text; a divider across the card.
 *
 * The menu scrolls if the window is too short for it, so its items'
 * background is drawn inside it, by the element that holds them: Chromium
 * draws the menu on a compositing layer of its own, over the editor's
 * scroller, and smooths its letters in colour (ClearType, on Windows)
 * only on a background drawn inside the same scrolling box as they are;
 * drawn by the menu itself, every letter was smoothed in grey. A disabled
 * item is faded by its colour, not its opacity, which would draw it apart
 * from that background.
 */
const THEME = EditorView.baseTheme({
  [`.${MENU}`]: {
    position: "fixed",
    zIndex: "1000",
    boxSizing: "border-box",
    minWidth: "180px",
    maxHeight: "100vh",
    overflowY: "auto",
    border: "1px solid var(--md-window-menu-border)",
    borderRadius: "8px",
    backgroundColor: "var(--md-window-menu-bg)",
    boxShadow: "0 2px 8px var(--md-window-menu-shadow)",
    color: "var(--md-text)",
    fontFamily:
      '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif',
    fontSize: "13px",
    lineHeight: "1.5",
    whiteSpace: "nowrap",
    userSelect: "none",
    cursor: "default",
  },
  [`.${MENU}:focus`]: { outline: "none" },
  [`.${MENU}-items`]: {
    display: "flex",
    flexDirection: "column",
    padding: "4px 0",
    backgroundColor: "var(--md-window-menu-bg)",
  },
  [`.${MENU} button`]: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    height: "24px",
    margin: "0 4px",
    padding: "0 26px 0 0",
    border: "0",
    borderRadius: "4px",
    background: "none",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
  },
  [`.${MENU} button:disabled`]: {
    color: "color-mix(in srgb, var(--md-text) 45%, var(--md-window-menu-bg))",
  },
  [`.${MENU} button:enabled:is(:hover, :focus)`]: {
    backgroundColor: "var(--md-window-menu-selected-bg)",
    color: "var(--md-window-menu-selected-text)",
    outline: "none",
  },
  // Align column's items, as wide as the menu, as the others are.
  [`.${MENU} [role=group]`]: { display: "flex", flexDirection: "column" },
  // A column for the alignment's mark, which every item has, so that their
  // names line up: the File menu's room for its ticks.
  [`.${MENU}-mark`]: { flex: "none", width: "26px", textAlign: "center" },
  // In smaller type, muted, lined up with the names.
  [`.${MENU}-heading`]: {
    padding: "4px 30px 2px",
    color: "var(--md-muted)",
    fontSize: "12px",
  },
  [`.${MENU} hr`]: {
    width: "100%",
    margin: "5px 0",
    border: "0",
    borderTop: "1px solid var(--md-window-menu-border)",
  },
  // Windows' high contrast: the item with the focus or under the pointer,
  // which only a background marks, in the system's highlight.
  "@media (forced-colors: active)": {
    [`.${MENU} button:enabled:is(:hover, :focus)`]: {
      forcedColorAdjust: "none",
      backgroundColor: "Highlight",
      color: "HighlightText",
    },
    [`.${MENU} button:disabled`]: { color: "GrayText" },
  },
});

/**
 * The menu on a table's markdown, and its keys. livePreview/tables.ts adds
 * it, after its own handlers for a drawn table.
 */
export const tableMenu: Extension = [
  MENU_PLUGIN,
  THEME,
  keymap.of([
    { key: "ContextMenu", run: fromKeyboard },
    { key: "Shift-F10", run: fromKeyboard },
  ]),
  EditorView.domEventHandlers({
    // The right button keeps the caret where it is, on a table.
    mousedown(event, view) {
      if (event.button !== 2 || !cellUnder(view, event)) return false;
      event.preventDefault();
      return true;
    },
    contextmenu(event, view) {
      // From the keyboard, where the webview doesn't send the key itself
      // first: at the caret.
      if (!fromPointer(event)) {
        if (!fromKeyboard(view)) return false;
        event.preventDefault();
        return true;
      }
      const cell = cellUnder(view, event);
      if (!cell) return false;
      event.preventDefault();
      openTableMenu(view, cell, { x: event.clientX, y: event.clientY });
      return true;
    },
  }),
];
