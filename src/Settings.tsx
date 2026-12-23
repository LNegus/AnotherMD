import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { DocumentController } from "./document.ts";
import { Icon, type IconName } from "./icons.tsx";
import {
  closedAList,
  DropDown,
  Row,
  Segments,
  Switch,
  TextSize,
} from "./SettingControls.tsx";
import type { LineWidth } from "./settings.ts";
import { MAC } from "./shortcuts.ts";
import {
  APP_NAME,
  CHECK_HELP,
  checkNow,
  checkText,
  installing,
  installNow,
  installText,
  loadUpdateInfo,
  type UpdateState,
  useUpdates,
} from "./update.ts";
import { WindowButtonsOverDialog } from "./WindowButtons.tsx";

/** The screen's categories, in the order they are listed. */
const CATEGORIES = [
  { id: "appearance", name: "Appearance", icon: "sun" },
  { id: "editor", name: "Editor", icon: "type" },
  { id: "pdf", name: "PDF export", icon: "export" },
  { id: "updates", name: "Updates", icon: "refresh" },
] as const satisfies readonly { id: string; name: string; icon: IconName }[];

export type Category = (typeof CATEGORIES)[number]["id"];

// Whether the settings screen is open, and which category it shows. Outside
// the component, so the tab strip's button, File's item and the shortcut
// (src/shortcuts.ts) can open it, the app's shortcuts can tell that it is
// open (src/App.tsx), and it opens on the category last shown while the
// app runs: on Appearance the first time.
let isOpen = false;
let category: Category = "appearance";
const watchers = new Set<() => void>();
function changed() {
  for (const watcher of [...watchers]) watcher();
}
function setOpen(next: boolean) {
  if (next === isOpen) return;
  isOpen = next;
  changed();
}
function showCategory(next: Category) {
  if (next === category) return;
  category = next;
  changed();
}

// What takes the focus as the screen opens next, in place of the category:
// Install and restart, after an update that didn't go ahead.
let focusFirst: string | null = null;
const INSTALL = ".update-install";

/** The settings screen: opening it, closing it, and whether it is open. */
export const settingsScreen = {
  open: () => setOpen(true),
  /**
   * Open it on Updates, with the focus on Install and restart
   * (src/update.ts): once an update the screen closed for, for its
   * question, didn't go ahead.
   */
  openAtInstall: () => {
    if (!isOpen) {
      focusFirst = INSTALL;
      showCategory("updates");
    }
    setOpen(true);
  },
  close: () => setOpen(false),
  isOpen: () => isOpen,
  /** The category it shows, or will show when it opens. */
  category: () => category,
  subscribe: (watcher: () => void) => {
    watchers.add(watcher);
    return () => {
      watchers.delete(watcher);
    };
  },
};

/** The line widths (src/settings.ts, LINE_WIDTHS), narrowest first. */
const LINE_WIDTHS: readonly (readonly [LineWidth, string])[] = [
  ["narrow", "Narrow"],
  ["medium", "Medium"],
  ["wide", "Wide"],
  ["full", "Full width"],
];

const THEMES = [
  ["system", "System", "monitor"],
  ["light", "Light", "sun"],
  ["dark", "Dark", "moon"],
] as const;

const PAGE_SIZES = [
  ["a4", "A4"],
  ["letter", "Letter"],
] as const;

const PAGE_MARGINS = [
  ["normal", "Normal, 25.4 mm"],
  ["narrow", "Narrow, 12.7 mm"],
] as const;

/** What System follows, named as the user knows it. */
function systemName() {
  if (/Win/.test(navigator.platform)) return "Windows";
  return MAC ? "macOS" : "your desktop";
}

/**
 * The settings screen: the app's settings (src/settings.ts), in a modal
 * dialog like the prompt's (src/Prompt.tsx), so the rest of the app is
 * inert while it is open, and its shortcuts don't run (src/App.tsx). The
 * tab strip's Settings button, File's Settings (src/AppMenus.tsx) and
 * Ctrl+, open it (Cmd+, on macOS).
 *
 * Its categories (Appearance, Editor, PDF export and Updates) are on the
 * left, as tabs, and only the chosen one's settings are on the right, a
 * row each (src/SettingControls.tsx), under the category's name; the right
 * side scrolls when they don't fit. In a window narrower than about 760
 * pixels the categories are a row across the top (src/index.css).
 *
 * A change applies at once and is kept, so there is nothing to confirm or
 * call off: only Close, the ✕ at the top right, Escape, and a click
 * outside the screen, each of which closes it. On Windows the window's
 * own Minimise, Maximise and Close still work while it is open
 * (`WindowButtonsOverDialog`), and a click on them closes nothing here.
 *
 * The keys. The focus starts on the chosen category; Up and Down (and
 * Left and Right) move between the categories, showing each, and Tab goes
 * on to its settings, then Close, and round. A drop-down's list takes
 * Escape for itself while it is open.
 *
 * The editors behind it. A modal dialog makes the rest of the page inert,
 * but that alone doesn't keep input from an editor (found with this
 * screen's specs, in Playwright's Chromium 156 and WebKit 27.2):
 * - WebKit types into whatever editable text holds the selection, even
 *   while a control in the dialog has the focus. So opening takes the
 *   selection off the page. The editor keeps its own, and puts it back
 *   when it is focused again.
 * - Chromium sends Ctrl+Z and Ctrl+Y, as undo and redo, to the text last
 *   edited, wherever the focus is; a menu's Undo would do the same.
 * So, while the screen is open, every `beforeinput` from outside it is
 * cancelled before the editor hears of it: typed text, deletions, undo and
 * redo. Nothing in the screen is text, so nothing in it needs them.
 *
 * The focus. Opening puts it on the chosen category, or, opened again
 * after an update that didn't go ahead, on Install and restart
 * (`openAtInstall`). Closing gives it back to where it was: to the active
 * tab's editor if it was in an editor, through the controller, which puts
 * the caret and the selection back as they were without scrolling to them
 * (Editor.show()), and otherwise to the element that had it. The browser
 * gives a dialog's focus back by itself, but by focusing the element
 * directly, which for an editor skips that. If the element has gone, or
 * can't take it, the editor gets it.
 *
 * `editors` is the element the tabs' editors are in (src/App.tsx).
 */
export function Settings({
  controller,
  editors,
}: {
  controller: DocumentController;
  editors: RefObject<HTMLElement | null>;
}) {
  const open = useSyncExternalStore(
    settingsScreen.subscribe,
    settingsScreen.isOpen,
  );
  const shownCategory = useSyncExternalStore(
    settingsScreen.subscribe,
    settingsScreen.category,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  // What had the focus when the screen opened; null while it is closed.
  const before = useRef<Element | null>(null);
  // Whether the effect below has shown the screen and not yet closed it.
  const shown = useRef(false);
  // Whether the press that ends in a click began outside the screen.
  const pressedOutside = useRef(false);
  const title = useId();
  const panel = useId();
  const tabId = (id: Category) => `${panel}-${id}`;
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !shown.current) {
      shown.current = true;
      before.current = document.activeElement;
      if (!element.open) element.showModal();
      // The chosen category: showModal() by itself focuses the first
      // control that can take it.
      const first = focusFirst ? element.querySelector<HTMLElement>(focusFirst) : null;
      focusFirst = null;
      (first ?? element.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
      // See "The editors behind it".
      window.getSelection()?.removeAllRanges();
      // The version, for Updates: asking for it asks nothing of the network.
      void loadUpdateInfo();
    }
    if (!open && shown.current) {
      shown.current = false;
      const had = before.current;
      before.current = null;
      if (element.open) element.close();
      if (had && editors.current?.contains(had)) {
        // Whatever the browser gave the focus back to, by itself: the
        // controller focuses the editor only while nothing else has it.
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
      } else if (had instanceof HTMLElement && had.isConnected) {
        had.focus({ preventScroll: true });
      }
      controller.focusActive();
    }
  }, [open, controller, editors]);

  // See "The editors behind it". On the window, in the capture phase: before
  // the editor's own listeners, which are on its content.
  useLayoutEffect(() => {
    if (!open) return;
    const cancel = (e: Event) => {
      if (e.target instanceof Node && dialog.current?.contains(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("beforeinput", cancel, true);
    return () => window.removeEventListener("beforeinput", cancel, true);
  }, [open]);

  // The app going away with the screen open: closed, for the next mount.
  useLayoutEffect(() => () => settingsScreen.close(), []);

  // A press on the shade around the screen is one on the dialog itself,
  // outside its box: the screen fills the dialog. Only a press that both
  // begins and ends there closes it, so a drag that starts on a control
  // and ends outside doesn't; and not one that closed a drop-down's list
  // (src/SettingControls.tsx), which does nothing else.
  const outside = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return false;
    const box = e.currentTarget.getBoundingClientRect();
    return (
      e.clientX < box.left ||
      e.clientX >= box.right ||
      e.clientY < box.top ||
      e.clientY >= box.bottom
    );
  };

  /** Show the category `index` along, round from the last to the first. */
  const moveTo = (index: number) => {
    const at = (index + CATEGORIES.length) % CATEGORIES.length;
    tabs.current[at]?.focus();
    showCategory(CATEGORIES[at].id);
  };
  const onTabKeyDown = (e: KeyboardEvent) => {
    const at = CATEGORIES.findIndex(({ id }) => id === shownCategory);
    if (e.key === "ArrowDown" || e.key === "ArrowRight") moveTo(at + 1);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") moveTo(at - 1);
    else if (e.key === "Home") moveTo(0);
    else if (e.key === "End") moveTo(CATEGORIES.length - 1);
    else return;
    e.preventDefault();
  };

  const current = CATEGORIES.find(({ id }) => id === shownCategory) ?? CATEGORIES[0];
  return (
    <dialog
      ref={dialog}
      className="settings"
      aria-labelledby={title}
      // Escape. Closed through the store, so the focus goes back as above.
      onCancel={(e) => {
        e.preventDefault();
        settingsScreen.close();
      }}
      // A browser may close the dialog without asking: Chromium does at
      // a second Escape with no click or key in the page between. The
      // event comes a task after the dialog closed, so not if the screen
      // has been opened again by then: that close is long dealt with.
      onClose={(e) => {
        if (!e.currentTarget.open) settingsScreen.close();
      }}
      onPointerDown={(e) => {
        pressedOutside.current =
          e.button === 0 && outside(e) && !closedAList(e.nativeEvent);
      }}
      onClick={(e) => {
        const close = pressedOutside.current && outside(e);
        pressedOutside.current = false;
        if (close) settingsScreen.close();
      }}
    >
      {open && (
        <>
          {/*
            Each side scrolls, with its background inside it, a pane of
            its own, so Chromium smooths its text in colour (src/index.css,
            `.settings-pane`).
          */}
          <div className="settings-side">
            <div className="settings-pane">
              <h2 id={title}>Settings</h2>
              <div
                className="settings-tabs"
                role="tablist"
                aria-labelledby={title}
                aria-orientation="vertical"
                onKeyDown={onTabKeyDown}
              >
                {CATEGORIES.map(({ id, name, icon }, index) => (
                  <button
                    key={id}
                    ref={(button) => {
                      tabs.current[index] = button;
                    }}
                    type="button"
                    role="tab"
                    id={tabId(id)}
                    aria-selected={id === current.id}
                    aria-controls={id === current.id ? panel : undefined}
                    tabIndex={id === current.id ? 0 : -1}
                    onClick={() => showCategory(id)}
                  >
                    <Icon name={icon} />
                    {name}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <h3 className="settings-title">{current.name}</h3>
          <div
            className="settings-body"
            role="tabpanel"
            id={panel}
            aria-labelledby={tabId(current.id)}
          >
            <div className="settings-pane">
              <CategorySettings id={current.id} />
            </div>
          </div>
          {/* Last, so Tab reaches the settings first; drawn at the top right. */}
          <button
            type="button"
            className="settings-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={() => settingsScreen.close()}
          >
            <Icon name="close" />
          </button>
          {/* On Windows, the window's buttons, over the title bar's. */}
          <WindowButtonsOverDialog controller={controller} />
        </>
      )}
    </dialog>
  );
}

/** A category's settings. */
function CategorySettings({ id }: { id: Category }) {
  const mod = MAC ? "Cmd" : "Ctrl";
  switch (id) {
    case "appearance":
      return (
        <>
          <Row
            name="Theme"
            help={`System matches ${systemName()}.`}
            control={(labels) => <Segments name="theme" options={THEMES} labels={labels} />}
          />
          <Row
            name="Formatting toolbar"
            help="Bold, lists, links and headings above your text."
            control={(labels) => <Switch name="formatBar" labels={labels} />}
          />
          <Row
            name="Status bar"
            help="Cursor position and word count along the bottom."
            control={(labels) => <Switch name="statusBar" labels={labels} />}
          />
        </>
      );
    case "editor":
      return (
        <>
          <Row
            name="Text size"
            help={`${mod} + and ${mod} − change it while you write.`}
            control={(labels) => <TextSize labels={labels} />}
          />
          <Row
            name="Line width"
            help="How far a line runs before it wraps."
            control={(labels) => (
              <DropDown name="lineWidth" options={LINE_WIDTHS} labels={labels} />
            )}
          />
          <Row
            name="Spell check"
            help="Underlines words that may be misspelled."
            control={(labels) => <Switch name="spellCheck" labels={labels} />}
          />
        </>
      );
    case "pdf":
      return (
        <>
          <Row
            name="Page size"
            control={(labels) => (
              <Segments name="pageSize" options={PAGE_SIZES} labels={labels} />
            )}
          />
          <Row
            name="Margins"
            control={(labels) => (
              <DropDown name="pageMargins" options={PAGE_MARGINS} labels={labels} />
            )}
          />
        </>
      );
    case "updates":
      return <Updates />;
  }
}

/** The line about the tabs, under Install and restart. */
const HINT = "Your tabs come back after the restart, with any unsaved text";

/**
 * Updates (src/update.ts): the app's version, with Check
 * for updates and the line that says what the last check found, and the
 * setting for the quiet check at the start, at most once a week, off
 * until the user says yes, with a line under it saying how often and what
 * a check sends; once a version is found, a row for it with Install and
 * restart, the line about the tabs and how far the install is, then its
 * notes. In a build that
 * doesn't update itself (`tauri dev`, macOS and Linux), the version with
 * a line saying so, and the two controls, disabled.
 *
 * Opening the screen asks for the version (`Settings`), which asks
 * nothing of the network; only Check for updates checks, whatever the
 * setting, as pressing it is the user's own choice. Changing the setting
 * answers the question the app asks once (src/update.ts).
 *
 * The notes come from the network: plain text, as React puts any string,
 * never HTML, Markdown or a link, with their line breaks kept. However
 * long, they scroll with the right side; Tab stops at them, so the keys
 * can scroll it too.
 *
 * Check for updates and Install and restart are disabled while they can't
 * act (`aria-disabled`, which keeps the focus on a button that has it, as
 * `disabled` wouldn't): Check for updates while a check or an install is
 * under way, and Install and restart while either is.
 */
function Updates() {
  const updates = useUpdates();
  const { info, infoError, check } = updates;
  const name = useId();
  const line = useId();
  if (info === null)
    return (
      <Row
        name={APP_NAME}
        help={
          infoError === null ? "Version …" : `${APP_NAME}'s version couldn't be read: ${infoError}`
        }
      />
    );
  const off = check.kind === "checking" || installing(updates.install);
  return (
    <>
      <div className="setting-row">
        <div className="setting-text">
          <div className="setting-name update-version" id={name}>
            {`${APP_NAME} ${info.current}`}
          </div>
          <p className="setting-help update-check-line" id={line} aria-live="polite">
            {info.supported ? checkText(check) : "Updates aren't available in this build."}
          </p>
        </div>
        <button
          type="button"
          className="setting-button update-check"
          disabled={!info.supported}
          aria-disabled={info.supported ? off : undefined}
          aria-describedby={`${name} ${line}`}
          onClick={() => {
            if (info.supported && !off) void checkNow();
          }}
        >
          Check for updates
        </button>
      </div>
      <Row
        name={`Check when ${APP_NAME} starts`}
        help={info.supported ? CHECK_HELP : undefined}
        control={(labels) => (
          <Switch name="checkUpdates" labels={labels} disabled={!info.supported} />
        )}
      />
      {info.supported && <Found updates={updates} />}
    </>
  );
}

/**
 * What the last check found: a row for the version, with Install and
 * restart, the line about the tabs and the install's line; then its notes.
 */
function Found({ updates }: { updates: UpdateState }) {
  const { found, install, checking } = updates;
  const name = useId();
  const hint = useId();
  const line = useId();
  const label = useId();
  if (!found) return null;
  const off = checking || installing(install);
  return (
    <>
      <div className="setting-row update-found">
        <div className="setting-text">
          <div className="setting-name" id={name}>
            {`${APP_NAME} ${found.version}`}
          </div>
          <p className="setting-help update-hint" id={hint}>
            {HINT}
          </p>
          <p className="setting-help update-install-line" id={line} aria-live="polite">
            {installText(install)}
          </p>
        </div>
        <button
          type="button"
          className="setting-button update-install"
          aria-disabled={off}
          aria-describedby={`${name} ${hint} ${line}`}
          onClick={() => {
            if (!off) void installNow();
          }}
        >
          Install and restart
        </button>
      </div>
      {found.notes !== "" && (
        <div className="setting-row update-notes-row">
          <div className="setting-name update-notes-label" id={label}>
            {`What's new in ${found.version}`}
          </div>
          <div
            className="update-notes"
            role="region"
            aria-labelledby={label}
            // Scrolled with the keys too.
            tabIndex={0}
          >
            {found.notes}
          </div>
        </div>
      )}
    </>
  );
}
