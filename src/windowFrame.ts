import { useEffect, useState } from "react";
import { isWindowMaximised, type MaximiseLook } from "./files.ts";

// The window's frame. On Windows the window has no system
// title bar: the title row (src/TitleRow.tsx) is the title bar, with
// Windows' own buttons at its end (src/WindowButtons.tsx), and Rust takes
// the system's off (src-tauri/src/window.rs). macOS and Linux keep their
// system title bar, with the title row under it.

/** Whether the page draws the window's title bar: on Windows. */
export const OWN_TITLE_BAR = /Win/.test(navigator.platform);

/** A value the page's parts read and are told of changes to. */
function store<T>(first: T) {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (next === value) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    listeners,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * How the Maximise button is to be drawn, as Rust's window over it on
 * Windows 11 sees the pointer (src-tauri/src/title_bar.rs; the `maximise`
 * notice). The page's button can't see the pointer under that window. At
 * rest until Rust says otherwise, as it is on Windows 10, where there is no
 * such window and the button's own `:hover` and `:active` draw it.
 */
export const maximiseLook = store<MaximiseLook>("rest");

/**
 * Whether the window is maximised, for Maximise's symbol and name: the
 * page asks Rust (Tauri's `is_maximized`) as the first button shows and
 * whenever the page's size changes, which maximising and restoring do,
 * however the window came to be so. One answer for every set of buttons,
 * the title bar's and the one over an open dialog
 * (src/WindowButtons.tsx), so a set that shows later is right at once and
 * asks nothing more. Asked while any set is shown.
 */
export const maximised = (() => {
  const state = store(false);
  // Only the last question's answer counts: answers can come back in any
  // order, and an older one is out of date.
  let asked = 0;
  let frame = 0;
  const ask = () => {
    frame = 0;
    const question = ++asked;
    isWindowMaximised().then(
      (answer) => {
        if (question === asked) state.set(answer);
      },
      () => {
        // As it was: the next change of size asks again.
      },
    );
  };
  // Once a frame at most, while a resize drags the window's edge.
  const changed = () => {
    frame ||= requestAnimationFrame(ask);
  };
  return {
    get: state.get,
    subscribe: (listener: () => void) => {
      const first = state.listeners.size === 0;
      const unsubscribe = state.subscribe(listener);
      if (first) {
        window.addEventListener("resize", changed);
        ask();
      }
      return () => {
        unsubscribe();
        if (state.listeners.size > 0) return;
        window.removeEventListener("resize", changed);
        cancelAnimationFrame(frame);
        frame = 0;
        // An answer still on its way is out of date by the next ask.
        asked += 1;
      };
    },
  };
})();

/**
 * Whether the window is the active one, as the page's own focus says:
 * a window behind another, or behind one of Rust's dialogs, isn't. Only
 * on Windows, where the page draws the title bar.
 */
export function useWindowActive(): boolean {
  const [active, setActive] = useState(() => document.hasFocus());
  useEffect(() => {
    if (!OWN_TITLE_BAR) return;
    const on = () => setActive(true);
    const off = () => setActive(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  return active;
}
