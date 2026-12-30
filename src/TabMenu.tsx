import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { writeClipboardForTabMenu } from "./clipboard.ts";
import {
  type DocumentController,
  type TabState,
  type TabsToClose,
  useDocumentState,
} from "./document.ts";
import { type Key, keyName, keyShortcuts } from "./keyNames.ts";
import { deepActive } from "./MenuBar.tsx";

// The tab menu: right-click a tab, and a menu of the app's own opens at the
// pointer, for that tab, which needn't be the active one. Nothing changes
// until an item is picked. Its items, from one list (`ENTRIES`):
// - Close: that tab, exactly as its close button closes it.
// - Close others, Close to the right, Close saved and Close all: the tabs
//   each names, one at a time, each asked about as its close button would
//   ask, and stopped at the first that stays (src/document.ts,
//   `closeTabs()`).
// - Copy path and Copy file name: the tab's path, exactly as its tooltip
//   shows it, or the last part of it, its file's name with its extension,
//   put on the clipboard (src/clipboard.ts, the one place the page writes
//   it). The write starts in the click or key press that picked the item.
//   A copy that works says nothing, as Edit > Copy says nothing; one the
//   webview refuses says so in the status line.
// - Reveal in File Explorer: Rust opens the folder of the tab's file in
//   File Explorer, with the file selected, by the tab's document id, never
//   its path (src/document.ts, `reveal()`; src-tauri/src/reveal.rs). A
//   file moved or deleted since, which Rust refuses, says so in the status
//   line. Windows only for now: elsewhere it isn't in the menu at all.
// - Revert to saved: File's, for the tab clicked, which is shown first.
// - Reopen closed tab: File > Open recent's, with its key. It isn't about
//   the tab clicked.
// Close others is disabled with one tab, Close to the right on the last,
// Close saved while every tab has unsaved changes (a tab whose file has
// gone among them), and Revert to saved unless the tab has a file and
// unsaved changes, so always for an untitled tab. Copy path, Copy file name
// and Reveal in File Explorer are disabled for an untitled tab, which has
// no file, and only for it: a tab whose file has gone still has the path
// it had. While one of the closes of several tabs is under way, the five
// closes are disabled, so none can start beside it: no tab is closed
// twice, and no question skipped.
//
// Where it opens. A right-click on a tab, anywhere on it, its close button
// included, opens it at the pointer; it never shows the tab, starts a drag
// or closes anything, and the focus stays where it was (src/TabBar.tsx).
// With the focus on a tab, Shift+F10 or the Menu key opens it below the
// tab, as they open the table menu below the caret (src/editor/tableMenu.ts),
// and so does a contextmenu event from the keyboard that no key opened it
// for. At a window edge it opens to the point's left or above it, as the
// table menu does. The webview's own context menu never opens on a tab, nor
// on this menu: their contextmenu events have their default prevented.
//
// Keys and closing, as the app's other menus have them (src/MenuBar.tsx,
// src/ExportMenu.tsx, the table menu; the WAI-ARIA menu pattern): the first
// enabled item has the focus as it opens; the arrow keys, Home and End move
// through the enabled items; Enter, Space or a click picks one; Escape and
// Tab close it and give the focus back to where it was as it opened, the
// tab if a key opened it, or the text with its caret and selection as they
// were. Picking an item gives the focus back too, and then runs it. A key
// with Ctrl (Cmd on macOS) closes it, giving the focus back, and does what
// it does there (App.tsx runs the app's shortcuts). It also closes on a
// press anywhere else, the window losing the focus, a scroll of the tab
// bar, a resize, the tabs changing under it (a tab opened, closed or
// moved), and the focus going anywhere else, which keeps it there. An item
// under the pointer has the focus, so the pointer and the keys share one
// highlight, and a press in the menu doesn't move the focus, so that a
// click on an item, in a webview where clicking a button doesn't focus it
// (WebKit on macOS; src/ExportMenu.tsx), still reaches it.
//
// In a window shorter than it, it is never taller than the window: it
// opens at the window's top, as tall as the window, and its items scroll
// inside it. The item that takes the focus, by a key or the pointer, is
// scrolled into view whole (`bringIntoView()`), and the wheel scrolls the
// items. A scroll of the menu doesn't close it; a scroll of the tab bar
// still does.
//
// The look is the File menu's (src/index.css, "The menus"): its classes,
// and so its theme properties, type, spacing, separators, faded disabled
// items and the shadow drawn behind its background, which keeps its
// letters sharp over the editor (`.menu::before`). It is fixed in the
// window, at the point it opened at (`.tab-menu`). What scrolls is a box
// inside its card, so that the shadow stays outside the scrolling box and
// the items' background is drawn inside it, with them
// (`.tab-menu-scroll`).
//
// Reuse check (2026-12-29):
// - src/MenuBar.tsx draws its menus inside the menubar, from paths of
//   titles, items and submenus, with its own focus, hover and aiming
//   state; sharing that drawing would mean changing how File, Edit and
//   View work. So this shares their CSS, as the Export menu does, and is
//   a list of buttons with role="menu" and role="menuitem" like theirs.
// - src/editor/tableMenu.ts is plain DOM inside the editor, for the
//   editor's own events; its placing at a window edge is copied here
//   (`placeAt()`), a few lines, rather than imported from the editor's
//   module.
// - MarkText's packages/desktop (MIT, b354187, 2026-12-29): its tab menu
//   (src/renderer/src/contextMenu/tabs/) is Electron's native menu, with
//   Close, Close others, Close saved tabs and Close all, then Rename, Copy
//   path and Show in folder; its closes hand the list of tabs to its
//   session in one call. A native menu in Tauri needs a menu permission,
//   and the closes here go one tab at a time, so nothing carries over but
//   the items' names.
// - @codemirror/* and @lezer/*: nothing for the page around the editor.
// Reuse check (2026-12-29), for a window shorter than the menu:
// - src/editor/tableMenu.ts scrolls its menu (`menuElement()`, `THEME`):
//   its card is the scrolling box, with a box inside it that draws the
//   items' background. Its shadow is the card's own box-shadow, where this
//   menu's is the File menu's `::before`, which a scrolling card would
//   clip; so here the card keeps its look and a box inside it scrolls. It
//   focuses its items without scrolling them into view, so that part
//   isn't copied: `bringIntoView()` is this file's, a few lines.
// - MarkText's packages/desktop (MIT): its menus are Electron's native
//   ones, which the system scrolls; nothing to reuse.
// No new dependency. Of Rust's, only Reveal in File Explorer's command,
// with its one permission; the rest is the page's own.

/** What the menu's items act on, as it is drawn. */
interface Context {
  readonly controller: DocumentController;
  /** The tab clicked. */
  readonly tab: TabState;
  readonly tabs: readonly TabState[];
  /** Whether one of the closes of several tabs is still under way. */
  readonly closing: boolean;
}

/** An item: what it's called, its key if it has one, and what it does. */
interface Item {
  readonly kind: "item";
  readonly label: string;
  /** Its key, shown after it: the app's own (src/shortcuts.ts). */
  readonly key?: Key;
  /** Whether it can't run now: drawn faded, and skipped by the keys. */
  readonly disabled: (context: Context) => boolean;
  readonly run: (context: Context) => unknown;
}

interface Separator {
  readonly kind: "separator";
}

type Entry = Item | Separator;

const SEPARATOR: Separator = { kind: "separator" };

/** Whether this is Windows, the one system with Reveal in File Explorer for now. */
const WINDOWS = /Win/.test(navigator.platform);

/**
 * Copy path (`path`) or Copy file name (`name`), for `tab`: put its path,
 * as its tooltip shows it, or the last part of it, which is its name in
 * the tab bar, on the clipboard. Runs while the page handles the click or
 * key press that picked the item, and starts the write before anything
 * is awaited (src/clipboard.ts). A write the webview refuses says so in
 * the status line, naming the tab, and changes nothing else.
 */
function copy(controller: DocumentController, tab: TabState, what: "path" | "name") {
  if (tab.path === null) return;
  return writeClipboardForTabMenu(what === "path" ? tab.path : tab.name).catch(
    (error: unknown) =>
      controller.say(
        `Couldn't copy the ${what === "path" ? "path" : "file name"} of ${tab.name}: ${String(error)}`,
      ),
  );
}

/** Whether the tab clicked has no file: an untitled tab. */
const untitled = ({ tab }: Context) => tab.path === null;

/** One of the closes of several tabs, from the tab clicked. */
const closeTabs =
  (which: TabsToClose) =>
  ({ controller, tab }: Context) =>
    controller.closeTabs(tab.key, which);

/** The menu's entries, in order: the one list it is drawn from. */
const ENTRIES: readonly Entry[] = [
  {
    kind: "item",
    label: "Close",
    disabled: ({ closing }) => closing,
    run: ({ controller, tab }) => controller.closeTab(tab.key),
  },
  {
    kind: "item",
    label: "Close others",
    disabled: ({ closing, tabs }) => closing || tabs.length < 2,
    run: closeTabs("others"),
  },
  {
    kind: "item",
    label: "Close to the right",
    disabled: ({ closing, tab, tabs }) => closing || tabs.at(-1)?.key === tab.key,
    run: closeTabs("right"),
  },
  {
    kind: "item",
    label: "Close saved",
    disabled: ({ closing, tabs }) => closing || tabs.every((other) => other.modified),
    run: closeTabs("saved"),
  },
  {
    kind: "item",
    label: "Close all",
    disabled: ({ closing }) => closing,
    run: closeTabs("all"),
  },
  SEPARATOR,
  {
    kind: "item",
    label: "Copy path",
    disabled: untitled,
    run: ({ controller, tab }) => copy(controller, tab, "path"),
  },
  {
    kind: "item",
    label: "Copy file name",
    disabled: untitled,
    run: ({ controller, tab }) => copy(controller, tab, "name"),
  },
  ...(WINDOWS
    ? [
        {
          kind: "item",
          label: "Reveal in File Explorer",
          disabled: untitled,
          run: ({ controller, tab }) => controller.reveal(tab.key),
        } satisfies Item,
      ]
    : []),
  SEPARATOR,
  {
    kind: "item",
    label: "Revert to saved",
    // `DocumentState.revertible`'s rule, for the tab clicked.
    disabled: ({ tab }) => tab.path === null || !tab.modified,
    run: ({ controller, tab }) => {
      controller.activate(tab.key);
      return controller.revert();
    },
  },
  {
    kind: "item",
    label: "Reopen closed tab",
    key: { key: "T", shift: true },
    disabled: () => false,
    run: ({ controller }) => controller.reopenClosedTab(),
  },
];

/** Where the menu opens: a point in the window, in CSS pixels. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

/** An open menu. */
interface Opened extends MenuPoint {
  /** The tab it is for (`TabState.key`). */
  readonly key: number;
  /** What had the focus as it opened, which it gives back. */
  readonly before: Element | null;
  /** Counts the menus opened, so that each is drawn afresh. */
  readonly id: number;
}

/**
 * Whether a contextmenu event comes from the pointer: the right button, or
 * Ctrl with a click, macOS's right-click. One from the keyboard (the Menu
 * key, Shift+F10) has neither.
 */
const fromPointer = (event: MouseEvent) => event.button === 2 || event.ctrlKey;

/** Whether `e`, a keydown, is Shift+F10 or the Menu key. */
export const isMenuKey = (e: KeyboardEvent) =>
  e.key === "ContextMenu" ||
  (e.key === "F10" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey);

/** The point below `tab`, a tab's element, where a key opens its menu. */
export function belowTab(tab: Element): MenuPoint {
  const box = tab.getBoundingClientRect();
  const bar = tab.closest(".tab-bar")?.getBoundingClientRect();
  return { x: Math.max(box.left, bar?.left ?? 0), y: box.bottom };
}

/**
 * Put `menu`, in the window at `point`, where it fits: to the point's
 * left, or above it, if there is no room to its right or below it; where
 * there is room on neither side, as near the point as the window allows,
 * against its far edge. As the table menu's (src/editor/tableMenu.ts).
 * It is never taller than the window: in a window shorter than it, it is
 * as tall as the window, at its top, and its items scroll.
 */
function placeAt(menu: HTMLElement, { x, y }: MenuPoint) {
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  menu.style.maxHeight = `${height}px`;
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  const box = menu.getBoundingClientRect();
  // A fixed box is placed in the window, unless an element around it is
  // transformed; then it is placed in that element, and this is how far.
  const dx = box.left - x;
  const dy = box.top - y;
  const along = (at: number, size: number, room: number) =>
    at + size <= room ? at : at - size >= 0 ? at - size : Math.max(0, room - size);
  menu.style.left = `${along(x, box.width, width) - dx}px`;
  menu.style.top = `${along(y, box.height, height) - dy}px`;
}

/**
 * Scroll `scroller`, the box the menu's items scroll in, by as little as
 * shows `item` whole: the item that has taken the focus, in a menu the
 * window cuts. Not `scrollIntoView()`, which would scroll every box around
 * the menu that can scroll as well.
 */
function bringIntoView(scroller: HTMLElement, item: Element) {
  const view = scroller.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  if (box.top < view.top) scroller.scrollTop -= view.top - box.top;
  else if (box.bottom > view.bottom) scroller.scrollTop += box.bottom - view.bottom;
}

/** Whether nothing in the page has the focus. */
function nothingFocused(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body;
}

/**
 * Give the focus back to `before`, what had it as the menu opened: an
 * element outside the text directly, or the active tab's text through the
 * controller, with its caret and selection as they were and nothing
 * scrolled (Editor.show()), as App.tsx gives it back for the menubar.
 * With nothing that can take it again, such as a tab that has closed, the
 * active tab's text.
 */
function giveBack(controller: DocumentController, before: Element | null) {
  const element =
    before instanceof HTMLElement && before.isConnected && before !== document.body
      ? before
      : null;
  if (element && !element.closest(".cm-content") && !element.closest(".editors"))
    element.focus({ preventScroll: true });
  else controller.focusEditor();
}

/** The enabled items of `menu`, in order. */
const enabledItems = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([aria-disabled="true"])'),
];

/**
 * The tab menu for the tab bar (src/TabBar.tsx): `open()` opens it for a
 * tab at a point, `onContextMenu()` is a tab's contextmenu handler, and
 * `menu` is the menu to draw, if one is open.
 */
export function useTabMenu(
  controller: DocumentController,
  bar: RefObject<HTMLElement | null>,
) {
  const [opened, setOpened] = useState<Opened | null>(null);
  // `opened` at once, for the handlers, as each change sets it.
  const current = useRef<Opened | null>(null);
  const count = useRef(0);

  /**
   * Open the menu for the tab `key` names at `at`. One open already gives
   * its place up, and what had the focus before it is still what this one
   * gives it back to.
   */
  const open = useCallback((key: number, at: MenuPoint) => {
    const next: Opened = {
      key,
      x: at.x,
      y: at.y,
      before: current.current?.before ?? deepActive(),
      id: ++count.current,
    };
    current.current = next;
    setOpened(next);
  }, []);

  /**
   * Close menu `id`, if it is still the one open, and with `refocus` give
   * the focus back. Not another: a menu's listeners outlive it until React
   * has drawn the next one, which they mustn't close.
   */
  const close = useCallback(
    (id: number, refocus: boolean) => {
      const was = current.current;
      if (!was || was.id !== id) return;
      current.current = null;
      setOpened(null);
      if (refocus) giveBack(controller, was.before);
    },
    [controller],
  );

  /**
   * A tab's contextmenu: from the pointer, the menu at the pointer; from
   * the keyboard, below the tab, unless its key has opened it already.
   * Either way, the webview's own menu stays shut.
   */
  const onContextMenu = useCallback(
    (key: number, e: ReactMouseEvent<HTMLElement>) => {
      e.preventDefault();
      if (fromPointer(e.nativeEvent)) open(key, { x: e.clientX, y: e.clientY });
      else if (current.current?.key !== key) open(key, belowTab(e.currentTarget));
    },
    [open],
  );

  const menu = opened && (
    <TabMenu key={opened.id} controller={controller} opened={opened} bar={bar} close={close} />
  );
  return { open, onContextMenu, menu };
}

/** The menu itself, open for `opened.key`'s tab. */
function TabMenu({
  controller,
  opened,
  bar,
  close,
}: {
  controller: DocumentController;
  opened: Opened;
  bar: RefObject<HTMLElement | null>;
  /** Close menu `id`, if it is open; with `refocus`, giving the focus back. */
  close: (id: number, refocus: boolean) => void;
}) {
  const { tabs, closingTabs } = useDocumentState(controller);
  const element = useRef<HTMLDivElement>(null);
  // The box its items scroll in, in a window shorter than the menu.
  const scroller = useRef<HTMLDivElement>(null);
  const tab = tabs.find((other) => other.key === opened.key);
  // The tabs as they were as it opened: a tab opened, closed or moved
  // since closes it.
  const order = tabs.map((other) => other.key).join(",");
  const [openedOn] = useState(order);
  // Close this menu, as this render has `close`, for the window's listeners.
  const closeThis = (refocus: boolean) => close(opened.id, refocus);
  const latest = useRef(closeThis);
  useLayoutEffect(() => {
    latest.current = closeThis;
  });

  const hasFocus = () => {
    const menu = element.current;
    return menu !== null && menu.contains(document.activeElement);
  };

  // Placed where it fits, then the first enabled item takes the focus.
  useLayoutEffect(() => {
    const menu = element.current;
    if (!menu) return;
    placeAt(menu, opened);
    (enabledItems(menu)[0] ?? menu).focus({ preventScroll: true });
  }, [opened]);

  // The tabs changed under it. If its tab has gone, it has gone too, and
  // the focus with it, if it had it: given back all the same.
  useLayoutEffect(() => {
    if (order !== openedOn || !tab) latest.current(hasFocus() || nothingFocused());
  }, [order, openedOn, tab]);

  // A press anywhere else closes it, giving the focus back, before the
  // press moves it on, if it does; the focus going anywhere else closes it
  // and leaves it there; and so do the window losing the focus, a scroll of
  // the tab bar and a resize, giving it back, if the menu had it.
  useEffect(() => {
    const menu = element.current;
    if (!menu) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node && menu.contains(target);
    const pressed = (e: Event) => {
      if (!inside(e.target)) latest.current(hasFocus());
    };
    const focused = (e: Event) => {
      if (!inside(e.target)) latest.current(false);
    };
    const blurred = () => latest.current(true);
    const moved = () => latest.current(hasFocus());
    const row = bar.current;
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("focusin", focused, true);
    window.addEventListener("blur", blurred);
    window.addEventListener("resize", moved);
    row?.addEventListener("scroll", moved);
    return () => {
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("focusin", focused, true);
      window.removeEventListener("blur", blurred);
      window.removeEventListener("resize", moved);
      row?.removeEventListener("scroll", moved);
    };
  }, [bar]);

  if (!tab) return null;
  const context: Context = { controller, tab, tabs, closing: closingTabs };

  /**
   * Run `item`: close the menu, giving the focus back, then run it. Once
   * it has run, if nothing has the focus, as after the tab with it has
   * closed, the active tab's text takes it.
   */
  const pick = (item: Item) => {
    if (item.disabled(context)) return;
    closeThis(true);
    void Promise.resolve(item.run(context)).then(() => {
      if (nothingFocused()) controller.focusEditor();
    });
  };

  const itemOf = (button: Element | null): Item | undefined => {
    const index = button instanceof HTMLElement ? Number(button.dataset.entry) : NaN;
    const entry = ENTRIES[index];
    return entry?.kind === "item" ? entry : undefined;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = element.current;
    if (!menu) return;
    const items = enabledItems(menu);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => items.at(index % items.length)?.focus({ preventScroll: true });
    switch (e.key) {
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
      case "Enter":
      case " ": {
        const item = at === -1 ? undefined : itemOf(items[at]);
        if (item) pick(item);
        break;
      }
      case "Escape":
      case "Tab":
        closeThis(true);
        break;
      default:
        // A shortcut: the menu closes, and it acts where the focus was.
        if ((e.ctrlKey || e.metaKey) && !["Control", "Meta", "Shift", "Alt"].includes(e.key))
          closeThis(true);
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={element}
      className="menu tab-menu"
      role="menu"
      aria-label={`Tab: ${tab.name}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // The item that takes the focus, by a key or the pointer, whole in
      // view.
      onFocus={(e) => {
        if (scroller.current && e.target.getAttribute("role") === "menuitem")
          bringIntoView(scroller.current, e.target);
      }}
      // Off the items: none is highlighted.
      onPointerLeave={() => element.current?.focus({ preventScroll: true })}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={scroller} className="tab-menu-scroll" role="none">
        <div className="tab-menu-items" role="none">
          {ENTRIES.map((entry, index) => {
            if (entry.kind === "separator")
              return <div key={index} className="menu-separator" role="separator" />;
            const disabled = entry.disabled(context);
            return (
              <div key={index} className="menu-entry" role="none">
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  aria-disabled={disabled || undefined}
                  aria-keyshortcuts={entry.key && keyShortcuts(entry.key)}
                  // Out of the Tab order: Tab closes the menu.
                  tabIndex={-1}
                  data-entry={index}
                  onPointerMove={(e) => {
                    const target = disabled ? element.current : e.currentTarget;
                    if (target && document.activeElement !== target)
                      target.focus({ preventScroll: true });
                  }}
                  onClick={() => pick(entry)}
                >
                  <span className="menu-label">{entry.label}</span>
                  {entry.key && (
                    // Named by `aria-keyshortcuts`, not in the item's name.
                    <span className="menu-keys" aria-hidden="true">
                      {keyName(entry.key)}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
