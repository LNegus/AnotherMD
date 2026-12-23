// Updates in the app: what the Updates section of the
// settings screen shows (src/Settings.tsx), the marker on the tab strip's
// Settings button (src/TabBar.tsx), the question whether to check
// automatically, the quiet check as the app starts, at most once a week,
// and Install and restart. Rust asks, downloads, checks the signature and
// installs (src-tauri/src/update.rs, through src/files.ts): the webview
// passes it no address, version or path, and reaches no network itself.
//
// Updates are on in a release build on Windows (Rust's switch,
// `UPDATES_ENABLED`). Everywhere else (`tauri dev`, the tests, macOS and
// Linux) `updateInfo()` says `supported: false`, and nothing here asks
// the question or calls `checkUpdate()` or `installUpdate()`, at the
// start or later. The Updates category says so, with the version, and
// its two controls disabled.
//
// Nothing checks by itself until the user has said yes. Each check tells
// GitHub the user's internet address, and that is the user's to decide:
// - The question (`askAboutChecks()`), until the user has chosen:
//   "Check for updates automatically?", saying the app can check once a
//   week, when it starts, and that nothing installs without the user's
//   OK, with Check automatically and Don't check, neither chosen in
//   advance. What a check sends is said in Settings, under the switch,
//   and in the README's Privacy section. Where the quiet check comes, as
//   the app starts (below), and never while another question is asked
//   (DocumentController.ask() asks one at a time), beside one of Rust's
//   own dialogs or in the middle of an action that may show one
//   (DocumentController.askIfFree()), or over the settings screen, which
//   it waits to close. Either answer is kept as the setting
//   (`checkUpdates`, src/settings.ts, chooseSetting()), and so is
//   changing its switch in Settings: then the question never comes back
//   (isChosen()). Escape, or the window closing, answers nothing: nothing
//   checks, and it asks again at the next start.
// - The setting is off until then. Its key is new with the question: a
//   value kept under the old one, where it was on by default, isn't an
//   answer.
//
// The app tells, and the user decides:
// - Opening the settings screen asks for the version (`updateInfo()`,
//   which asks nothing of the network), once. Check for updates checks
//   each time it is pressed, whatever the setting and however recently
//   anything checked, since pressing it is the user's own choice. One
//   that answers starts the week again, as any check does.
// - The quiet check, while the setting is on (`checkUpdates`): at most
//   once a week, and only as the app starts, after the tabs are back and
//   any recovery offers and passed file are dealt with (src/App.tsx calls
//   `startUpdates()` once DocumentController.start() has finished), or
//   once the user says yes to the question then. Never while the app
//   stays open, however long. The week runs from the last check that
//   answered, the quiet one's or the button's, whatever it found: its
//   time is kept in the settings store (lastUpdateCheck(),
//   src/settings.ts), so it outlives a restart. A check that fails isn't
//   kept, so the next start tries again; still never more than one check
//   a start. A kept time that is in the future (the clock set back), or
//   that can't be read, counts as due (`due()`). Nothing found, or a
//   failure, shows nothing. A version found puts the marker on the
//   Settings button until the app closes, and the status line says so.
//   Nothing is downloaded.
// - Install and restart, and only that, installs. Rust downloads the
//   installer, telling how far it is (`update` notices,
//   `downloadNotice()`), then asks to close the window as an update's (a
//   `close` notice marked `update`, `updateClosing()`), which
//   DocumentController answers as any close: every unsaved tab's text
//   is kept, and only a tab whose text can't be kept is asked about. The
//   settings screen closes first, so that question shows over the app.
//   If the update then doesn't go ahead (Cancel at the question, or a
//   failure), the screen opens again, with the Updates line saying why
//   and Install and restart working again. If the user closed the screen
//   while it downloaded, the status line says it instead.
//
// The state is here, outside any component, so it outlives the screen:
// what the last check found, a download under way, and the marker.
import { useSyncExternalStore } from "react";
import {
  checkUpdate,
  type FoundUpdate,
  installUpdate,
  type UpdateInfo,
  updateInfo,
} from "./files.ts";
import type { Question } from "./document.ts";
import {
  chooseSetting,
  getSetting,
  isChosen,
  keepLastUpdateCheck,
  lastUpdateCheck,
} from "./settings.ts";

/**
 * The app's name, in every sentence about updates: AnotherMD (named on
 * 2026-12-07). src-tauri/tests/packaging.rs checks it against
 * tauri.conf.json's `productName`.
 */
export const APP_NAME = "AnotherMD";

/** The question's answers (`askAboutChecks()`). */
export const CHECK_AUTOMATICALLY = "Check automatically";
export const DONT_CHECK = "Don't check";

/** What a check sends, in the line under the setting in Settings. */
export const CHECK_SENDS =
  "A check sends GitHub your internet address, as visiting a web page does, and nothing about you or your files.";

/**
 * The line under the setting in Settings: when the quiet check comes, and
 * what a check sends.
 */
export const CHECK_HELP = `Once a week, when it starts. ${CHECK_SENDS}`;

/** Whether to check automatically, asked until the user has chosen. */
export const CHECKS_QUESTION: Question = {
  title: "Check for updates automatically?",
  message: `${APP_NAME} can check GitHub for a new version once a week, when it starts. Nothing installs without your OK.`,
  choices: [CHECK_AUTOMATICALLY, DONT_CHECK],
  // Both are kept: neither is chosen in advance.
  safe: null,
};

/**
 * How long after a check that answered the start's quiet check comes
 * again: a week.
 */
const WEEK = 7 * 24 * 60 * 60 * 1000;

/** The line Check for updates writes: the last check's result, or one under way. */
export type CheckLine =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "available"; version: string }
  | { kind: "failed"; message: string };

/** The line under Install and restart. */
export type InstallLine =
  | { kind: "none" }
  /** How far the download is: nothing yet, or bytes of a total if known. */
  | { kind: "downloading"; received: number | null; total: number | null }
  /** Downloaded and checked: the window is keeping its tabs' text. */
  | { kind: "closing" }
  /** The installer has started, and the app is ending. */
  | { kind: "installing"; version: string }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

export interface UpdateState {
  /** The app's version, and whether this build updates itself; null until known. */
  info: UpdateInfo | null;
  /** Why `updateInfo()` failed, the last time it was asked; null if it didn't. */
  infoError: string | null;
  check: CheckLine;
  /** Whether a check is under way, the button's or the quiet one's. */
  checking: boolean;
  /**
   * What the last check that answered found, as Rust has it: what Install
   * and restart installs. A failed check leaves it as it was, as Rust does.
   */
  found: FoundUpdate | null;
  install: InstallLine;
  /** A check has found a newer version since the app started: the marker. */
  marked: boolean;
}

/**
 * What the app around the updates does for them (src/App.tsx): the status
 * line, and the settings screen.
 */
export interface UpdateHost {
  /** Say `message` in the status line, after what it says now. */
  say(message: string): void;
  /**
   * Ask `question` in the prompt, once every question before it has been
   * answered, if `free()` holds then and none of Rust's own dialogs is up
   * or on its way (DocumentController.askIfFree()): its answer, or null
   * if the user put it away unanswered. Otherwise undefined, asking
   * nothing, or putting it away if one starts while it is shown.
   */
  askIfFree(question: Question, free: () => boolean): Promise<string | null | undefined>;
  /** Resolves once none of Rust's own dialogs is up or on its way. */
  dialogsDone(): Promise<void>;
  /** Resolves once the settings screen is closed: at once if it is. */
  settingsClosed(): Promise<void>;
  settingsOpen(): boolean;
  closeSettings(): void;
  /** Open the settings screen, with the focus on Install and restart. */
  openSettingsAtInstall(): void;
}

let state: UpdateState = {
  info: null,
  infoError: null,
  check: { kind: "none" },
  checking: false,
  found: null,
  install: { kind: "none" },
  marked: false,
};
const watchers = new Set<() => void>();
let host: UpdateHost | null = null;

function set(change: Partial<UpdateState>) {
  state = { ...state, ...change };
  for (const watcher of [...watchers]) watcher();
}

/** The updates' state, for a component, which is drawn again when it changes. */
export function useUpdates(): UpdateState {
  return useSyncExternalStore(
    (changed) => {
      watchers.add(changed);
      return () => {
        watchers.delete(changed);
      };
    },
    () => state,
  );
}

/** The updates' state now. */
export function getUpdates(): UpdateState {
  return state;
}

/** Tell the updates what the app around them does for them. */
export function connectUpdates(next: UpdateHost) {
  host = next;
}

/**
 * Whether an install is under way: the window keeps Check for updates and
 * Install off.
 */
export function installing(install: InstallLine = state.install): boolean {
  return (
    install.kind === "downloading" ||
    install.kind === "closing" ||
    install.kind === "installing"
  );
}

// `updateInfo()`'s answer, asked once; asked again only after a failure.
let infoAsked: Promise<UpdateInfo | null> | null = null;

/**
 * The app's version, and whether this build updates itself: asked of Rust
 * once, which asks nothing of the network. Null if Rust refused, which
 * `infoError` says, and which the next call asks again.
 */
export function loadUpdateInfo(): Promise<UpdateInfo | null> {
  infoAsked ??= updateInfo().then(
    (info) => {
      set({ info, infoError: null });
      return info;
    },
    (err: unknown) => {
      infoAsked = null;
      set({ infoError: String(err) });
      return null;
    },
  );
  return infoAsked;
}

// The check under way, which every check meanwhile waits for, as Rust
// gives each call its answer (`check_update`).
let asking: Promise<FoundUpdate | null> | null = null;

/**
 * Ask Rust whether there's a newer version: what it found, or null.
 * Rejects with Rust's sentence if the check failed. Brings what was found,
 * and the marker, up to date, and keeps when it answered, which starts
 * the week again (`due()`); a failure keeps nothing. One at a time.
 */
function ask(): Promise<FoundUpdate | null> {
  if (asking) return asking;
  set({ checking: true });
  const asked = checkUpdate().then(
    (found) => {
      asking = null;
      keepLastUpdateCheck(Date.now());
      set({ checking: false, found, marked: state.marked || found !== null });
      return found;
    },
    (err: unknown) => {
      asking = null;
      set({ checking: false });
      throw err;
    },
  );
  asking = asked;
  return asked;
}

/**
 * Check for updates: "Checking…", then the result on its line. Only in a
 * build that updates itself, and not while an install is under way. A
 * check already under way, the quiet one, is joined.
 */
export async function checkNow(): Promise<void> {
  const busy = () => state.check.kind === "checking" || installing();
  if (busy()) return;
  const info = await loadUpdateInfo();
  if (!info?.supported || busy()) return;
  // The last install's outcome is old news once a new check starts.
  set({ check: { kind: "checking" }, install: { kind: "none" } });
  try {
    const found = await ask();
    set({
      check: found
        ? { kind: "available", version: found.version }
        : { kind: "upToDate" },
    });
  } catch (err) {
    set({ check: { kind: "failed", message: String(err) } });
  }
}

/**
 * Whether the start's quiet check is due: unless a check answered less
 * than a week ago, by the time kept. A kept time in the future, as after
 * the clock was set back, or none that can be read, counts as due.
 */
function due(): boolean {
  const now = Date.now();
  const last = lastUpdateCheck();
  return last === null || last > now || now - last >= WEEK;
}

/**
 * The quiet check, as the app starts: see the top of this file. Not while
 * the setting is off, before a week has passed since a check answered
 * (`due()`), in a build that doesn't update itself, or while a check or
 * an install is under way.
 */
async function quietCheck(): Promise<void> {
  const free = () =>
    getSetting("checkUpdates") && due() && !installing() && !state.checking;
  if (!free()) return;
  const info = await loadUpdateInfo();
  if (!info?.supported || !free()) return;
  let found: FoundUpdate | null;
  try {
    found = await ask();
  } catch {
    // Offline, say: nothing is shown.
    return;
  }
  if (found === null) {
    // Nothing newer: nothing is said, but Install and restart has nothing
    // to install now, as Rust has it.
    if (state.check.kind === "available") set({ check: { kind: "none" } });
    return;
  }
  // Check for updates, if it joined this check, says the result itself.
  if (state.check.kind !== "checking")
    set({ check: { kind: "available", version: found.version } });
  host?.say(`Version ${found.version} is available. Open Settings to install it.`);
}

/**
 * Ask whether to check automatically, unless the user has chosen, and
 * keep the answer. See the top of this file. Not over the settings
 * screen, nor beside one of Rust's own dialogs, such as its question
 * about a tab's unsaved changes, nor in the middle of an action that may
 * show one: once they have gone, and not if the switch was changed
 * meanwhile. Checked again when its turn among the questions comes, as
 * something may have started while it waited for one asked before it,
 * and asked again if a close of the window, which asks about unsaved
 * text it can't keep, puts it away and then doesn't close it.
 */
async function askAboutChecks(): Promise<void> {
  const app = host;
  if (!app) return;
  const free = () => !app.settingsOpen() && !isChosen("checkUpdates");
  for (;;) {
    if (isChosen("checkUpdates")) return;
    await app.settingsClosed();
    await app.dialogsDone();
    const answer = await app.askIfFree(CHECKS_QUESTION, free);
    // Not asked, or put away for one of Rust's dialogs: wait again.
    if (answer === undefined) continue;
    if (answer === CHECK_AUTOMATICALLY) chooseSetting("checkUpdates", true);
    else if (answer === DONT_CHECK) chooseSetting("checkUpdates", false);
    return;
  }
}

/**
 * The start's check: the question, if the user hasn't chosen, in a build
 * that updates itself; then the quiet check, if the setting is on and a
 * week has passed since a check answered.
 */
async function startCheck(): Promise<void> {
  if (!isChosen("checkUpdates")) {
    const info = await loadUpdateInfo();
    if (!info?.supported) return;
    await askAboutChecks();
  }
  await quietCheck();
}

let started = false;

/**
 * As the app starts, once the tabs are back and any recovery offers and
 * passed file are dealt with: the question, if it is still to be asked,
 * and the quiet check, if it is due. Nothing checks by itself after
 * that, however long the app stays open. Runs once, however often it is
 * called.
 */
export function startUpdates() {
  if (started) return;
  started = true;
  void startCheck();
}

// Whether the update's close request closed the settings screen, for it to
// open again if the update doesn't go ahead.
let closedScreen = false;

/**
 * Install and restart: install what the last check found. See the top of
 * this file. Resolves once Rust has replied: the update cancelled or
 * failed, which the line says, or the installer started.
 */
export async function installNow(): Promise<void> {
  const found = state.found;
  if (!found || installing() || state.checking) return;
  closedScreen = false;
  set({ install: { kind: "downloading", received: null, total: null } });
  let end: InstallLine;
  try {
    const reply = await installUpdate();
    end =
      reply === "installing"
        ? { kind: "installing", version: found.version }
        : { kind: "cancelled" };
  } catch (err) {
    end = { kind: "failed", message: String(err) };
  }
  set({ install: end });
  if (end.kind === "installing") return;
  const reopen = closedScreen;
  closedScreen = false;
  if (reopen) host?.openSettingsAtInstall();
  else if (host && !host.settingsOpen()) host.say(installText(end));
}

/**
 * An `update` notice: how far the installer's download is, in bytes, of a
 * total if the server said. From DocumentController, which takes Rust's
 * notices (src/document.ts).
 */
export function downloadNotice({
  received,
  total,
}: {
  received: number;
  total: number | null;
}) {
  if (state.install.kind !== "downloading") return;
  if (!Number.isFinite(received) || received < 0) return;
  set({
    install: {
      kind: "downloading",
      received,
      total: total !== null && Number.isFinite(total) && total > 0 ? total : null,
    },
  });
}

/**
 * Rust asks to close the window for the update (a `close` notice marked
 * `update`), which DocumentController answers as any close. The settings
 * screen closes first, so that a question about a tab whose text can't be
 * kept shows over the app, with that tab, not behind the screen. From
 * DocumentController (src/document.ts), before it settles the close.
 */
export function updateClosing() {
  if (state.install.kind === "downloading") set({ install: { kind: "closing" } });
  if (host?.settingsOpen()) {
    closedScreen = true;
    host.closeSettings();
  }
}

/** The line Check for updates writes, as it reads. */
export function checkText(check: CheckLine): string {
  switch (check.kind) {
    case "none":
      return "";
    case "checking":
      return "Checking…";
    case "upToDate":
      return `${APP_NAME} is up to date`;
    case "available":
      return `Version ${check.version} is available`;
    case "failed":
      return check.message;
  }
}

/** The line under Install and restart, as it reads. */
export function installText(install: InstallLine): string {
  switch (install.kind) {
    case "none":
      return "";
    case "downloading": {
      const { received, total } = install;
      if (received === null) return "Downloading the update…";
      if (total === null) return `Downloading the update: ${size(received)}`;
      const percent = Math.min(100, Math.floor((received / total) * 100));
      return `Downloading the update: ${size(received)} of ${size(total)} (${percent}%)`;
    }
    case "closing":
      return "Keeping every tab's text, then installing…";
    case "installing":
      return `Installing ${APP_NAME} ${install.version}. It starts again once it's installed.`;
    case "cancelled":
      return "The update was cancelled. Nothing was installed, and every tab is as it was.";
    case "failed":
      return install.message;
  }
}

/** `bytes` as a person reads it: `512 KB`, `4.2 MB`. */
function size(bytes: number): string {
  const MB = 1024 * 1024;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}
