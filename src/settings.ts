// The app's settings, in one store: the theme, spell check, the editor's
// text size, the page a PDF export is laid out for, the editor's line
// width, whether the formatting toolbar and the status bar show, and
// whether the app checks for updates as it starts. The settings screen
// (src/Settings.tsx) and the text-size shortcuts (src/shortcuts.ts) change
// them, the export (src/export/index.ts) reads the page, the two bars read
// whether they show (useSetting(), with `formatBar` and `statusBar`), and
// src/update.ts reads `checkUpdates`, and asks for it once
// (isChosen() and chooseSetting(), below).
//
// Where they are kept: the webview's localStorage, each under its own
// `anothermd.` key. Rust keeps none: what it needs of them, the export's
// page, the webview passes with each call. public/theme.js reads the
// theme's key before the first frame (src/theme.ts), and
// public/renamed-storage.js, before that, moves each setting kept under
// the app's working name to its key here.
//
// Each setting has a type (`Settings`), the values it can take, one of
// which is its default, and so a check: a value is good if it is one of
// them. A value is stored as String() writes it (`dark`, `true`, `14`), and
// read back by finding the value that writes so. A stored value that is
// missing, that no value writes (`tabloid`, `13.5`, `yes`), or that can't
// be read (a webview with storage turned off) means the default, and
// nothing is written until the user changes the setting: a default that
// changes in a later version reaches everyone who never chose.
//
// setSetting() applies the value at once, then keeps it, then tells the
// listeners. If it can't be kept, it still applies until the app closes,
// as the theme's choice always has.
//
// A setting is chosen (isChosen()) while a value the user chose is kept:
// one read from its key as the app started, or one kept since. A default
// nobody chose isn't, nor is a choice storage couldn't keep. Only updates
// ask about it: checking for them is off until the user says yes, and the
// app asks until the user has chosen either way. chooseSetting() keeps the
// value even when it is the setting's value already, so that choosing
// the default counts.
//
// One value kept here isn't a setting: when an update check last answered
// (lastUpdateCheck(), below), which src/update.ts reads to check at most
// once a week. The user never chooses it, so it has no default, no
// listeners and no place on the settings screen.
//
// Not here: whether the settings screen is open (src/Settings.tsx), and
// anything Rust keeps (the recent files, the session).
import { useSyncExternalStore } from "react";
import { setLineWidth, setSpellCheck, setTextSize } from "./editor/index.ts";
import {
  DEFAULT_PAGE,
  type Page,
  type PageMargins,
  type PageSize,
} from "./export/page.ts";
import { showTheme, startTheme, THEME_KEY, type ThemeChoice } from "./theme.ts";

/**
 * The sizes the editor's text can be, in px, smallest first. The steps are
 * 1 px around the default and wider as the text gets larger, as a
 * browser's zoom steps are.
 */
export const TEXT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32] as const;

/** One of TEXT_SIZES. */
export type TextSize = (typeof TEXT_SIZES)[number];

/**
 * The size the editor's text has by itself, which is the default: the
 * chosen 16 px (src/editor/theme.ts, TEXT_SIZE). At the default the
 * editor is given no size at all. It was once 13, a browser's
 * size for `monospace`: a size someone chose is kept, 13 included, and
 * everyone who never chose one gets 16.
 */
export const DEFAULT_TEXT_SIZE: TextSize = 16;

/**
 * The widths the editor's text can be: a centred column so many
 * `em` of the editor's text wide, or the window's whole width (`full`,
 * null). In the text's own size, so the column holds the same text at
 * every text size. Medium, since 2026-12-07, is a column of 704 px at
 * the default 16 px, whose text is 680 px wide, 12 px in from each side.
 * Narrow and Wide are three quarters and five quarters of it, as they were
 * of 80 characters (60 and 100) until then. Here only, so they can be
 * tuned in one place.
 */
export const LINE_WIDTHS = {
  narrow: 33,
  medium: 44,
  wide: 55,
  full: null,
} as const satisfies Record<string, number | null>;

/** One of LINE_WIDTHS' names. */
export type LineWidth = keyof typeof LINE_WIDTHS;

/** The column, on for everyone who never chose. */
export const DEFAULT_LINE_WIDTH: LineWidth = "medium";

/** Every setting, and its type. */
export interface Settings {
  /** System, which follows the OS, Light or Dark (src/theme.ts). */
  theme: ThemeChoice;
  /** Whether the webview checks the spelling in the editors. */
  spellCheck: boolean;
  /** The editor's text size, in px. */
  textSize: TextSize;
  /** The editor's line width (LINE_WIDTHS). */
  lineWidth: LineWidth;
  /** The paper a PDF export is laid out for (src/export/page.ts). */
  pageSize: PageSize;
  /** That paper's margins. */
  pageMargins: PageMargins;
  /** Whether the formatting toolbar shows (src/FormatBar.tsx reads it). */
  formatBar: boolean;
  /** Whether the status bar shows (src/StatusBar.tsx reads it). */
  statusBar: boolean;
  /**
   * Whether the app checks for updates as it starts, at most once a week
   * (src/update.ts reads it). Off until the user says yes.
   */
  checkUpdates: boolean;
}

export type SettingName = keyof Settings;

interface Definition<T> {
  /** Where it is kept, in localStorage. */
  key: string;
  /** Every value it can take. */
  values: readonly T[];
  /** The one it has until the user chooses. */
  fallback: T;
  /** Make the app follow `value`. Not called for the value it starts with. */
  apply?: (value: T) => void;
}

const DEFINITIONS: { readonly [K in SettingName]: Definition<Settings[K]> } = {
  theme: {
    key: THEME_KEY,
    values: ["system", "light", "dark"],
    fallback: "system",
    apply: showTheme,
  },
  spellCheck: {
    key: "anothermd.spell-check",
    values: [false, true],
    fallback: false,
    apply: setSpellCheck,
  },
  textSize: {
    key: "anothermd.text-size",
    values: TEXT_SIZES,
    fallback: DEFAULT_TEXT_SIZE,
    apply: (size) => setTextSize(editorSize(size)),
  },
  lineWidth: {
    key: "anothermd.line-width",
    values: Object.keys(LINE_WIDTHS) as LineWidth[],
    fallback: DEFAULT_LINE_WIDTH,
    apply: (width) => setLineWidth(LINE_WIDTHS[width]),
  },
  pageSize: {
    key: "anothermd.page-size",
    values: ["a4", "letter"],
    fallback: DEFAULT_PAGE.size,
  },
  pageMargins: {
    key: "anothermd.page-margins",
    values: ["normal", "narrow"],
    fallback: DEFAULT_PAGE.margins,
  },
  formatBar: {
    key: "anothermd.format-bar",
    values: [false, true],
    fallback: true,
  },
  statusBar: {
    key: "anothermd.status-bar",
    values: [false, true],
    fallback: true,
  },
  // Not `anothermd.check-updates`, where versions before the app asked
  // kept this setting on by default: a value kept there was never the
  // answer to the question, so it is left unread.
  checkUpdates: {
    key: "anothermd.auto-check-updates",
    values: [false, true],
    fallback: false,
  },
};

/** What the editor is told for `size`: nothing at the default. */
const editorSize = (size: TextSize) =>
  size === DEFAULT_TEXT_SIZE ? null : size;

/** The settings with a value the user chose, kept (isChosen()). */
const chosen = new Set<SettingName>();

/**
 * `name`'s stored value, which makes it chosen, or the default. See the
 * top of this file.
 */
function stored<K extends SettingName>(name: K): Settings[K] {
  const { key, values, fallback }: Definition<Settings[K]> = DEFINITIONS[name];
  try {
    const text = localStorage.getItem(key);
    const value = values.find((value) => String(value) === text);
    if (value !== undefined) {
      chosen.add(name);
      return value;
    }
  } catch {
    // Storage that can't be read: the default.
  }
  return fallback;
}

/** Every setting's value now. Read once, as this module loads. */
const current: Settings = {
  theme: stored("theme"),
  spellCheck: stored("spellCheck"),
  textSize: stored("textSize"),
  lineWidth: stored("lineWidth"),
  pageSize: stored("pageSize"),
  pageMargins: stored("pageMargins"),
  formatBar: stored("formatBar"),
  statusBar: stored("statusBar"),
  checkUpdates: stored("checkUpdates"),
};

const listeners: { readonly [K in SettingName]: Set<(value: Settings[K]) => void> } = {
  theme: new Set(),
  spellCheck: new Set(),
  textSize: new Set(),
  lineWidth: new Set(),
  pageSize: new Set(),
  pageMargins: new Set(),
  formatBar: new Set(),
  statusBar: new Set(),
  checkUpdates: new Set(),
};

/**
 * Make the app follow the settings as they were kept: the theme, from now
 * on following the OS while it is System (src/theme.ts), and the editors'
 * spell check, text size and line width. Call once, before the app
 * renders (src/main.tsx).
 */
export function startSettings() {
  startTheme(current.theme);
  setSpellCheck(current.spellCheck);
  setTextSize(editorSize(current.textSize));
  setLineWidth(LINE_WIDTHS[current.lineWidth]);
}

/** A setting's value now. */
export function getSetting<K extends SettingName>(name: K): Settings[K] {
  return current[name];
}

/**
 * Give a setting a value: apply it at once, keep it for the next start,
 * and tell the setting's listeners. Does nothing if it has that value
 * already. Throws if `value` isn't one the setting can take.
 */
export function setSetting<K extends SettingName>(name: K, value: Settings[K]) {
  const definition: Definition<Settings[K]> = DEFINITIONS[name];
  if (!definition.values.includes(value))
    throw new RangeError(`settings: ${name} can't be ${String(value)}`);
  if (value === current[name]) return;
  current[name] = value;
  definition.apply?.(value);
  keep(name, value);
  for (const listener of [...listeners[name]]) listener(value);
}

/**
 * The user chose `value` for a setting: as setSetting(), and kept even if
 * the setting has that value already, so the choice itself is kept
 * (isChosen()).
 */
export function chooseSetting<K extends SettingName>(name: K, value: Settings[K]) {
  setSetting(name, value);
  keep(name, value);
}

/** Keep `value` under `name`'s key, which makes it chosen, if it can be. */
function keep<K extends SettingName>(name: K, value: Settings[K]) {
  try {
    localStorage.setItem(DEFINITIONS[name].key, String(value));
    chosen.add(name);
  } catch {
    // Can't be kept: it applies until the app closes.
  }
}

/**
 * Whether the user has chosen a setting's value, and it is kept: read from
 * its key as the app started, or kept since. See the top of this file.
 */
export function isChosen(name: SettingName): boolean {
  return chosen.has(name);
}

/**
 * Call `listener` with a setting's new value each time it changes, once
 * per change. Returns an unsubscribe function.
 */
export function onSettingChange<K extends SettingName>(
  name: K,
  listener: (value: Settings[K]) => void,
): () => void {
  const handler = (value: Settings[K]) => listener(value);
  const set: Set<(value: Settings[K]) => void> = listeners[name];
  set.add(handler);
  return () => {
    set.delete(handler);
  };
}

/** A setting's value, for a component, which is drawn again when it changes. */
export function useSetting<K extends SettingName>(name: K): Settings[K] {
  return useSyncExternalStore(
    (changed) => onSettingChange(name, changed),
    () => getSetting(name),
  );
}

/**
 * Make the editor's text one size larger (`1`) or smaller (`-1`). Does
 * nothing at the end of the list.
 */
export function stepTextSize(by: 1 | -1) {
  const next = TEXT_SIZES[TEXT_SIZES.indexOf(current.textSize) + by];
  if (next !== undefined) setSetting("textSize", next);
}

/** Put the editor's text back to its default size. */
export function resetTextSize() {
  setSetting("textSize", DEFAULT_TEXT_SIZE);
}

/** The page an export is laid out for, as the settings have it. */
export function exportPage(): Page {
  return { size: current.pageSize, margins: current.pageMargins };
}

/**
 * Where the time an update check last answered is kept: milliseconds since
 * 1970 (Date.now()), as decimal digits.
 */
const LAST_UPDATE_CHECK_KEY = "anothermd.last-update-check";

/**
 * When an update check last answered, as `keepLastUpdateCheck()` kept it
 * (Date.now()), or null if nothing is kept, what is kept isn't such a
 * time, or storage can't be read. Read from storage each time.
 */
export function lastUpdateCheck(): number | null {
  try {
    const text = localStorage.getItem(LAST_UPDATE_CHECK_KEY);
    if (text === null || !/^\d{1,15}$/.test(text)) return null;
    return Number(text);
  } catch {
    return null;
  }
}

/**
 * Keep `time` (Date.now()) as when an update check last answered, if it
 * can be kept. If it can't, nothing is kept, and the next start checks.
 */
export function keepLastUpdateCheck(time: number) {
  if (!Number.isSafeInteger(time) || time < 0) return;
  try {
    localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(time));
  } catch {
    // Can't be kept: the next start counts as due.
  }
}
