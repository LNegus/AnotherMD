import { type MouseEvent as ReactMouseEvent, useSyncExternalStore } from "react";
import type { DocumentController } from "./document.ts";
import { closeWindow, minimiseWindow, showSystemMenu, toggleMaximiseWindow } from "./files.ts";
import { maximised, maximiseLook, OWN_TITLE_BAR, useWindowActive } from "./windowFrame.ts";

// Minimise, Maximise (or Restore) and Close at the end of the title bar, on
// Windows, looking as every other Windows app's do: 46 by 32 pixels each,
// flush with the window's top and right edges, so the corner of the screen
// closes a maximised window; the symbols from Windows' own icon font; and
// Windows' hover and pressed colours (src/index.css, `.window-button`).
//
// - Each asks Tauri, with its own single permission (src/files.ts): Close
//   is the window's close request, as File > Exit's is, which Rust stops
//   and asks about unsaved text for, keeping every tab
//   (src-tauri/src/unsaved.rs), as it does Alt+F4's, the system menu's and
//   the taskbar's.
// - They have names and tooltips, and aren't in the Tab order, as in other
//   Windows apps: Alt+Space's system menu and Windows' own keys do what
//   they do from the keyboard. A click doesn't take the focus from the
//   text either.
// - Maximise shows Restore while the window is maximised (`maximised`,
//   src/windowFrame.ts).
// - On Windows 11 Rust puts a window of its own over Maximise, so that
//   Windows shows its snap layouts there (src-tauri/src/title_bar.rs). It
//   takes the pointer, and the clicks, so Rust tells the page how to draw
//   the button (`maximiseLook`). On Windows 10 the page's button takes the
//   pointer itself.
// - They work while a dialog is open too: see
//   `WindowButtonsOverDialog`.

/** The symbols, from Segoe Fluent Icons, or Segoe MDL2 Assets on Windows 10. */
const MINIMISE = "";
const MAXIMISE = "";
const RESTORE = "";
const CLOSE = "";

/** Keep the focus where it is: a press on a window button doesn't take it. */
const keepFocus = (e: ReactMouseEvent) => e.preventDefault();

export function WindowButtons({ controller }: { controller: DocumentController }) {
  const isMaximised = useSyncExternalStore(maximised.subscribe, maximised.get);
  const look = useSyncExternalStore(maximiseLook.subscribe, maximiseLook.get);
  const failed = (what: string) => (error: unknown) =>
    controller.say(`${what} failed: ${String(error)}`);
  const maximise = isMaximised ? "Restore" : "Maximise";
  return (
    <span className="window-buttons">
      <button
        type="button"
        className="window-button"
        tabIndex={-1}
        aria-label="Minimise"
        title="Minimise"
        onMouseDown={keepFocus}
        onClick={() => void minimiseWindow().catch(failed("Minimise"))}
      >
        <span aria-hidden="true">{MINIMISE}</span>
      </button>
      <button
        type="button"
        className="window-button window-maximise"
        tabIndex={-1}
        aria-label={maximise}
        title={maximise}
        data-look={look === "rest" ? undefined : look}
        onMouseDown={keepFocus}
        onClick={() => void toggleMaximiseWindow().catch(failed(maximise))}
      >
        <span aria-hidden="true">{isMaximised ? RESTORE : MAXIMISE}</span>
      </button>
      <button
        type="button"
        className="window-button window-close"
        tabIndex={-1}
        aria-label="Close"
        title="Close"
        onMouseDown={keepFocus}
        onClick={() => void closeWindow().catch(failed("Close"))}
      >
        <span aria-hidden="true">{CLOSE}</span>
      </button>
    </span>
  );
}

/**
 * The window's buttons over an open dialog, the settings screen's or the
 * prompt's, on Windows: while one is open the
 * title bar stays clear, the window can still be dragged by it, and
 * Minimise, Maximise and Close still work, Close through the same close as
 * always. A modal dialog makes the rest of the page inert, the title bar's
 * buttons with it, and keeps the menus out of reach, as they are to stay.
 * So each dialog draws a set of its own, laid exactly over the title
 * bar's (src/index.css, `.dialog-window-buttons`): part of the dialog, so
 * not inert, and the same buttons, with the same requests, symbol and
 * colours. A right-click on them opens the system menu, as on the title
 * bar's. Nothing on macOS and Linux.
 *
 * They are for the pointer only, hidden from assistive technology: the
 * dialog's own Close, and the prompt's answers, such as Restore, keep
 * names of their own there, and the keyboard reaches the window as it
 * does behind any Windows dialog, by Alt+Space's system menu, Alt+F4 and
 * Windows' keys. The title bar's set has its names again once the dialog
 * closes.
 */
export function WindowButtonsOverDialog({ controller }: { controller: DocumentController }) {
  const active = useWindowActive();
  if (!OWN_TITLE_BAR) return null;
  return (
    <span
      className="dialog-window-buttons"
      aria-hidden="true"
      data-active={active}
      onContextMenu={(e) => {
        e.preventDefault();
        showSystemMenu("pointer").catch(() => {
          // Nothing to show for it: the menu didn't open.
        });
      }}
    >
      <WindowButtons controller={controller} />
    </span>
  );
}
