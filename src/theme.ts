// The app's theme: light or dark. By default it follows the
// OS's `prefers-color-scheme`, and changes as soon as the OS setting does.
// The settings screen's choice (Settings.tsx)
// can fix it at Light or Dark, or give it back to the OS with System. The
// choice is one of the app's settings (src/settings.ts), kept in the
// webview's localStorage, so it holds across restarts. Rust keeps none of
// it, and is only told it, for the window's frame (below). This file is
// what the choice does; the store tells it the choice, at the start and
// each time it changes.
//
// What the theme reaches:
// - The page: `data-theme` on <html>, `light` or `dark`, which picks the
//   theme's colours, a set of custom properties (src/themes.css), and
//   its `color-scheme`, so the native buttons and the scrollbars match.
//   src/index.css colours the title row, the tab strip, the menus, the prompt
//   and the settings screen with them, and every editor its text
//   (src/editor/theme.ts).
// - Every editor is also told, through the editor module's setTheme()
//   (src/editor/index.ts), which changes nothing in the document.
//
// The first frame. public/theme.js, which index.html runs in <head> before
// the body is parsed, sets `data-theme` the same way from the same stored
// choice. In a build, Vite links src/index.css in <head> too, which holds
// rendering back until it has loaded, so the page is drawn in its theme
// from the first frame, with no light flash before a dark page.
// e2e/csp.spec.ts checks that on the built app. (`pnpm dev` adds the
// stylesheet from a script instead, so a dev page can show a frame
// unstyled.) startTheme() then takes over, and follows changes from there
// on. The two must agree: THEME_KEY and resolveTheme() here are
// public/theme.js's key and rule, and the store reads the key as that
// script does: `light` or `dark` is that choice, and anything else System.
//
// - The window's frame: Rust is told the choice
//   (`set_window_theme`, src-tauri/src/theme.rs), and has Tauri draw the
//   native title bar light or dark to match, so it blends into the tab row,
//   or, for System, as the OS says. It is told the choice, not the theme
//   the choice comes to: a window told Dark stays dark whatever the OS
//   changes to, so System must hand the frame back to the OS, and the page
//   then follows `prefers-color-scheme` as before. (Setting the window's
//   theme can change what the webview reports for that media query. With
//   Light or Dark chosen, the page doesn't read it.)
//
// Not done: Tauri's native window is drawn before the page loads, as the OS
// says and with the webview's default background, and takes the theme once
// the page has started and told Rust. Drawing it right from the first
// frame would need Rust to keep the choice, which lives in the webview.
import { isTauri } from "@tauri-apps/api/core";

import { call } from "./ipc.ts";
import { setTheme, type Theme } from "./editor/index.ts";

/** What the settings screen offers. */
export type ThemeChoice = "system" | Theme;

/**
 * Where the choice is kept, in localStorage: the store's key for it
 * (src/settings.ts). public/theme.js reads it too.
 */
export const THEME_KEY = "anothermd.theme";

const OS_DARK = "(prefers-color-scheme: dark)";

/** The theme `choice` means while the OS does or doesn't prefer dark. */
export function resolveTheme(choice: ThemeChoice, osDark: boolean): Theme {
  if (choice !== "system") return choice;
  return osDark ? "dark" : "light";
}

let choice: ThemeChoice = "system";
let os: MediaQueryList | null = null;

/** What Rust was last told to draw the window's frame as; none yet. */
let frame: ThemeChoice | null = null;

/**
 * Have Rust draw the window's frame as the choice says: dark, light, or as
 * the OS does. Only when the choice has changed, and only in the app: a
 * page in a browser has no Rust. If Rust refuses, the frame stays as it is,
 * and the page's theme is unaffected.
 */
function tellWindow() {
  if (frame === choice || !isTauri()) return;
  frame = choice;
  const dark = choice === "system" ? null : choice === "dark";
  void (async () => {
    try {
      await call("set_window_theme", { dark });
    } catch {
      // The title bar keeps the theme it had.
    }
  })();
}

function apply() {
  const theme = resolveTheme(choice, os?.matches ?? false);
  document.documentElement.dataset.theme = theme;
  setTheme(theme);
  tellWindow();
}

/**
 * Apply `stored`, the choice as it was kept, and from now on follow the OS
 * while the choice is System. The store calls it once, before the app
 * renders (src/settings.ts, startSettings()).
 */
export function startTheme(stored: ThemeChoice) {
  choice = stored;
  os = matchMedia(OS_DARK);
  os.addEventListener("change", apply);
  apply();
}

/**
 * Make `next` the choice, and apply it. The store calls it when the
 * setting changes, and keeps the choice itself.
 */
export function showTheme(next: ThemeChoice) {
  if (next === choice) return;
  choice = next;
  apply();
}
