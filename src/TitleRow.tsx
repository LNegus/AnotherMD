import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
// The app's own icon: its small drawings, made for 16, 24 and 32
// pixels (src-tauri/icons/README.md), so each screen scale gets the one
// drawn for it. As files of their own, never inlined: the CSP allows no
// `data:` image.
import icon16 from "../src-tauri/icons/16x16.png?no-inline";
import icon24 from "../src-tauri/icons/24x24.png?no-inline";
import icon32 from "../src-tauri/icons/32x32.png?no-inline";
import { useAppMenus } from "./AppMenus.tsx";
import { type DocumentController, useDocumentState } from "./document.ts";
import { showSystemMenu } from "./files.ts";
import { MenuBar } from "./MenuBar.tsx";
import { settingsScreen } from "./Settings.tsx";
import { APP_NAME } from "./update.ts";
import { WindowButtons } from "./WindowButtons.tsx";
import { OWN_TITLE_BAR, useWindowActive } from "./windowFrame.ts";

// The title row: the top of the window, 32 pixels high. The app's icon, the
// menus (src/MenuBar.tsx, src/AppMenus.tsx), and in the middle of the row
// the active file's name and the app's, `trip-notes.md - AnotherMD`, as the
// window's own title has them, with the file's path as its tooltip. With no
// tab open, the app's name alone.
//
// On macOS and Linux it is a row under the system's title bar. On Windows
// it is the window's title bar, as VS Code's is, with
// Windows' own Minimise, Maximise and Close at its end (`.title-buttons`,
// src/WindowButtons.tsx), and Rust takes the system's off
// (src-tauri/src/window.rs). Everything Windows' title bar does still
// works:
// - Dragging it, double-clicking it to maximise, and right-clicking it for
//   the system menu: the row is the window's caption (`app-region: drag`,
//   src/index.css), which the webview answers as Windows would, but for
//   the menus and the buttons, which are the page's (`no-drag`).
// - A right-click on those, and Alt+Space, open the system menu too: Rust
//   opens it (`showSystemMenu`), as Windows does on its own title bar.
// - In a window that isn't active, the menus' titles and the buttons'
//   symbols are muted (`data-active`), as Windows mutes its own.
//
// It stays clear of the dialogs, the settings screen among them: their
// backdrop starts under it (src/index.css, `html[data-title-bar="own"]`). A
// dialog makes the row inert, so its menus are out of reach while one is
// open, but the window can still be dragged by it, which Windows answers,
// and its Minimise, Maximise and Close still work: the dialog draws a set
// of its own over them (`WindowButtonsOverDialog`, src/WindowButtons.tsx).
//
// In a window too narrow for everything: the name gives way first, cut
// short with an ellipsis and then gone, so it never runs under the menus
// or the buttons; then the menus fold into one button, whose menu has
// File, Edit and View as submenus (`layOut()`).

/** Room kept between the name and what is beside it, in pixels. */
const GAP = 12;
/** The narrowest the name is drawn, cut short; narrower, it isn't. */
const NAME_MIN = 80;

export function TitleRow({
  controller,
  giveBack,
}: {
  controller: DocumentController;
  /** See MenuBarProps.giveBack (src/MenuBar.tsx). */
  giveBack: (before: Element | null) => void;
}) {
  const { shown, label, tabs } = useDocumentState(controller);
  const menus = useAppMenus(controller);
  const row = useRef<HTMLElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  // How wide the menus are, unfolded, measured while they were.
  const menusWidth = useRef(0);
  const [folded, setFolded] = useState(false);
  // The name's widest, or null where there's no room for it.
  const [nameWidth, setNameWidth] = useState<number | null>(Infinity);

  const active = tabs.find((tab) => tab.active);
  const title = shown && active ? `${active.name} - ${APP_NAME}` : APP_NAME;

  /** Fold the menus, and fit the name, to the row's width. */
  const layOut = useCallback(() => {
    const element = row.current;
    const text = name.current;
    if (!element || !text) return;
    const bar = element.querySelector<HTMLElement>(".menubar");
    const buttons = element.querySelector<HTMLElement>(".title-buttons");
    if (!bar || !buttons) return;
    const rect = element.getBoundingClientRect();
    if (bar.dataset.folded === "false") menusWidth.current = bar.getBoundingClientRect().width;
    // Everything before the menus: the row's padding and the icon.
    const start = bar.getBoundingClientRect().left - rect.left;
    const end = buttons.getBoundingClientRect().width;
    const fold = start + menusWidth.current + end + GAP > rect.width;
    setFolded(fold);
    // The name centred on the row, as wide as the room on its narrower
    // side allows on both.
    const menusEnd = start + (fold ? bar.getBoundingClientRect().width : menusWidth.current);
    const half = Math.min(rect.width / 2 - menusEnd, rect.width / 2 - end) - GAP;
    const room = Math.floor(half * 2);
    setNameWidth(room >= Math.min(NAME_MIN, text.scrollWidth) ? room : null);
  }, []);

  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    layOut();
    const observer = new ResizeObserver(layOut);
    observer.observe(element);
    return () => observer.disconnect();
  }, [layOut]);
  // A new name, or the menus folded or not: measured again.
  useLayoutEffect(layOut, [layOut, title, folded]);

  const blocked = useCallback(
    () => controller.getState().question !== null || settingsScreen.isOpen(),
    [controller],
  );

  const windowActive = useWindowActive();
  useSystemMenuKey();
  useLayoutEffect(() => {
    if (!OWN_TITLE_BAR) return;
    document.documentElement.dataset.titleBar = "own";
    return () => {
      delete document.documentElement.dataset.titleBar;
    };
  }, []);

  /** A right-click on the row's own controls: the system menu, at the pointer. */
  const systemMenu = (e: ReactMouseEvent) => {
    if (!OWN_TITLE_BAR) return;
    // Not in an open menu, whose items have no menu of their own.
    if (e.target instanceof Element && e.target.closest('[role="menu"]')) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    showSystemMenu("pointer").catch(() => {
      // Nothing to show for it: the menu didn't open.
    });
  };

  return (
    <header
      ref={row}
      className="title-row"
      data-own={OWN_TITLE_BAR || undefined}
      data-active={OWN_TITLE_BAR ? windowActive : undefined}
      onContextMenu={systemMenu}
    >
      <img
        className="title-icon"
        src={icon16}
        srcSet={`${icon24} 1.5x, ${icon32} 2x`}
        alt=""
        width={16}
        height={16}
      />
      <MenuBar menus={menus} folded={folded} giveBack={giveBack} blocked={blocked} />
      <span
        ref={name}
        className="title-name"
        title={label}
        // Out of sight and out of the accessibility tree, but laid out, so
        // its width can still be measured.
        data-hidden={nameWidth === null}
        style={nameWidth === null || nameWidth === Infinity ? undefined : { maxWidth: nameWidth }}
      >
        {title}
      </span>
      {/* The window's buttons, on Windows (above). */}
      <span className="title-buttons">
        {OWN_TITLE_BAR && <WindowButtons controller={controller} />}
      </span>
    </header>
  );
}

/**
 * Alt+Space opens the window's system menu under the title bar's left end,
 * as Windows does for its own title bar, wherever the focus is. Not AltGr,
 * and not with Ctrl, Shift or the Windows key. Handled here, and not left
 * to Windows, in case the webview keeps the key; Rust opens nothing while
 * a menu, such as the system's own, is open (src-tauri/src/title_bar.rs).
 */
function useSystemMenuKey() {
  useEffect(() => {
    if (!OWN_TITLE_BAR) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
      if (e.getModifierState("AltGraph") || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      showSystemMenu("caption").catch(() => {
        // Nothing to show for it: the menu didn't open.
      });
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, []);
}
