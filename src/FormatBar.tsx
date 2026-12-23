import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type DocumentController, useDocumentState } from "./document.ts";
import type { Editor, FormatAction, Formats } from "./editor/index.ts";
import { Icon, type IconName } from "./icons.tsx";
import { type Key, keyName, keyShortcuts, named } from "./keyNames.ts";
import { useSetting } from "./settings.ts";

// The formatting toolbar: a slim row of its own between the tab bar and the
// editor, with a button for each of the editor's formatting commands
// (src/editor/format.ts), acting on the active tab (Editor.format(),
// src/editor/index.ts). In these groups and this order: a Heading menu
// (Normal text, Heading 1 to 6); Bold, Italic, Strikethrough, Code and
// Link; Bullet list, Numbered list, Task list and Quote. Each button's
// tooltip and accessible name give its name and key, "Bold (Ctrl+B)", with
// Cmd and Option on macOS; Code and Quote have no key, so they give the
// name alone. The Heading menu's button is an H and its arrow, whose
// tooltip and accessible name say the caret line's level: "Heading: Normal
// text".
//
// It shows while a tab is open and the Settings checkbox has it on, as it
// is by default (src/settings.ts, `formatBar`). The keys are the editor's
// own (src/editor/format.ts, "The keys"), so they work with it hidden.
//
// What it shows. A button is pressed (`aria-pressed`) where the selection
// has its format already, so that the next press takes it off; the
// Heading menu's button names the caret line's level; and a button whose
// action does nothing there (Bold in code, a heading on a table's row) is
// disabled (`aria-disabled`). All of it is Editor.formats(), which costs
// nothing that grows with the document; React draws the buttons again
// only when what it says has changed, so most keys draw nothing here.
//
// When it is read. WAIT_MS (100 ms) after the last
// change to the selection or the text, from a timer that each change
// (Editor.onSelectionChange(), at most once a frame, in the frame that
// draws it) starts again. So the toolbar is drawn after a key's frame,
// never in it: drawn in it, Enter and `#`, which change the caret's
// block, missed a frame in the 5 MB file. And a run of keys
// faster than that, as typing and a held key are, draws it once, when
// they stop. 100 ms is about as long as a response can take and still
// feel instant, and the toolbar isn't where the eyes are as a key is
// typed or the text is clicked; it is longer than a held key's repeat,
// and than the typing benchmark's pause after each key's frame (about 50
// to 75 ms, as the toolbar's benchmark measured). Nothing is read while the
// bar is hidden, and a read still waiting is dropped when it is hidden,
// or its tab is switched or closed.
//
// A press decides from the selection as it is at the press, not as the
// toolbar last drew it: it reads formats() then, which brings the toolbar
// up to date, and again once its action has run, so what it did shows at
// once. So a press straight after a key acts, or doesn't, as the key left
// the selection. format() does nothing in a read-only editor, so neither
// does a press then.
//
// Two other changes read it again, the same WAIT_MS later, since the
// editor calls the same listeners for them (src/editor/
// codemirror.ts, "The status bar"):
// - Read-only starting or ending. A close's question or a reload holds
//   the tab read-only (src/document.ts, `hold()`), and the toolbar shows
//   every action disabled while it does; once the hold ends, it shows the
//   tab's formats again (without this, after a cancelled close it stayed all
//   disabled until the caret moved).
// - The parse reaching the selection. In a long document a read waits for
//   the parser no longer than a key does, and past that shows what the
//   tree the editor has can say (src/editor/format.ts, "The wait"), then
//   catches up once the background parse gets there.
//
// The mouse. A press keeps the focus where it is, in the editor with its
// selection (the bar takes no focus from a press: `onMouseDown`), runs the
// action, and gives the editor the focus if something else had it, so the
// caret is in the editor after it. The Heading menu takes the focus while
// it is open, as a menu does, and gives it back to the editor once a level
// is chosen, or it is closed.
//
// The keyboard: the WAI-ARIA toolbar pattern. The bar is one stop for Tab
// and Shift+Tab (`role="toolbar"`, a roving tabindex), on the button that
// had the focus last; Left and Right move along it, round from one end to
// the other, and Home and End go to its ends; Enter or Space presses a
// button, which keeps the focus, so the next can be pressed too; and
// Escape goes back to the editor, with its caret and selection as they
// were. On the Heading menu's button, Enter, Space, Down or Up opens the
// menu on the line's level; in it, Up and Down move, Home and End go to
// its ends, Enter or Space chooses a level, and Escape closes it. Either
// way the focus goes back to the menu's button, where it came from.
// Disabled buttons keep their place in that order, so the stop never
// vanishes as the caret moves.
//
// A menu's level does what its key does, as each button does: Heading 2
// on a line that is one already takes the heading off (src/editor/
// format.ts), and the menu then names Normal text.
//
// Its look, in both themes, is from the theme's properties (src/index.css,
// "The formatting toolbar"; src/themes.css), and its menu looks like the
// window's menus. In a window too narrow for one row, its groups go onto
// another; no button is ever cut off.
//
// Reuse check (2026-11-30).
// - @github/markdown-toolbar-element 2.2.3 (MIT): a custom element whose
//   buttons each run a command on a textarea, with a roving tabindex over
//   them (arrow keys, Home and End) but no state: no pressed or disabled
//   button. Its command half is the formatting commands' model
//   (src/editor/format.ts); its
//   roving tabindex is the WAI-ARIA pattern below, a few lines here.
//   Not taken: it is a custom element for a textarea, not a React
//   component for an editor.
// - ink-mde 0.34.0 (MIT): its toolbar is part of its own Solid component,
//   with no state and no keyboard model. Nothing to take.
// - The WAI-ARIA Authoring Practices' toolbar pattern, and its menu
//   button pattern: followed, as above. The Export menu
//   (src/ExportMenu.tsx) is the app's own menu button, whose rules for the
//   focus the Heading menu follows.
// - MarkText's packages/desktop (MIT): no formatting toolbar.
// - Icons: Lucide's, from lucide-react 1.80.0 (ISC), in
//   src/icons.tsx, which says why the package.

/** A button for one action. */
interface Button {
  action: FormatAction;
  name: string;
  icon: IconName;
  key?: Key;
  /** Whether the selection has the format already. */
  on: (formats: Formats) => boolean;
}

/** The buttons after the Heading menu, in their groups, in order. */
const GROUPS: readonly (readonly Button[])[] = [
  [
    { action: "bold", name: "Bold", icon: "bold", key: { key: "B" }, on: (f) => f.bold },
    { action: "italic", name: "Italic", icon: "italic", key: { key: "I" }, on: (f) => f.italic },
    {
      action: "strikethrough",
      name: "Strikethrough",
      icon: "strikethrough",
      key: { key: "X", shift: true },
      on: (f) => f.strikethrough,
    },
    { action: "code", name: "Code", icon: "code", on: (f) => f.code },
    { action: "link", name: "Link", icon: "link", key: { key: "K" }, on: (f) => f.link },
  ],
  [
    {
      action: "bulletList",
      name: "Bullet list",
      icon: "bulletList",
      key: { key: "8", shift: true },
      on: (f) => f.list === "bullet",
    },
    {
      action: "numberedList",
      name: "Numbered list",
      icon: "numberedList",
      key: { key: "7", shift: true },
      on: (f) => f.list === "numbered",
    },
    {
      action: "taskList",
      name: "Task list",
      icon: "taskList",
      key: { key: "9", shift: true },
      on: (f) => f.list === "task",
    },
    { action: "quote", name: "Quote", icon: "quote", on: (f) => f.quote },
  ],
];

/** The Heading menu's levels, by level: Normal text is 0. */
const LEVELS: readonly { action: FormatAction; name: string; key: Key }[] = [
  { action: "paragraph", name: "Normal text", key: { key: "0", alt: true } },
  ...([1, 2, 3, 4, 5, 6] as const).map((level) => ({
    action: `heading${level}` as const,
    name: `Heading ${level}`,
    key: { key: String(level), alt: true as const },
  })),
];

/** The Heading menu's button, as the toolbar's keys name it. */
const HEADING = "heading";

/**
 * The formatting toolbar, while a tab is open and its setting is on. See
 * the top of this file.
 */
export function FormatBar({ controller }: { controller: DocumentController }) {
  const { shown } = useDocumentState(controller);
  const on = useSetting("formatBar");
  // The active tab's editor, which only changes with the active tab.
  const editor = useSyncExternalStore(controller.subscribe, () =>
    controller.activeEditor(),
  );
  if (!shown || !on || !editor) return null;
  return <Bar controller={controller} editor={editor} />;
}

/** Whether two of formats()' answers say the same. */
function same(a: Formats, b: Formats): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough &&
    a.code === b.code &&
    a.link === b.link &&
    a.heading === b.heading &&
    a.list === b.list &&
    a.quote === b.quote &&
    a.disabled.length === b.disabled.length &&
    a.disabled.every((action, i) => action === b.disabled[i])
  );
}

/**
 * How long the toolbar waits after the last change to the selection or the
 * text before it reads and draws it, in ms. See the top of this file.
 */
const WAIT_MS = 100;

/**
 * What `editor`'s selection has (Editor.formats()), while the component is
 * drawn: `formats`, as the toolbar draws it, and `now()`, which reads it
 * at once, for a press. `formats` is read again WAIT_MS after the last
 * change to the selection or the text, so never in the frame that draws
 * the change, and once for a run of them. It is the same object until the
 * answer changes, so React draws nothing for a change that changes nothing
 * here; and a store's change is drawn at once.
 */
function useFormats(
  controller: DocumentController,
  editor: Editor,
): { formats: Formats; now: () => Formats } {
  const store = useMemo(() => formatsStore(controller, editor), [controller, editor]);
  const formats = useSyncExternalStore(store.subscribe, store.get);
  return { formats, now: store.now };
}

/** useFormats()' store for `editor`, the active tab's as it is made. */
function formatsStore(controller: DocumentController, editor: Editor) {
  let current = editor.formats();
  let changed: (() => void) | null = null;
  let wait: ReturnType<typeof setTimeout> | undefined;
  /**
   * Read what the selection has now, and have it drawn if that changed
   * anything here; any read still waiting is dropped. Only while `editor`
   * is the active tab's. Every way an editor is destroyed (src/document.ts)
   * takes it out of activeEditor() in the same task, as a switch to
   * another tab does, so this never reads a destroyed editor, nor draws
   * one tab's state on another's toolbar, whenever React gets to
   * unsubscribing.
   */
  const now = (): Formats => {
    clearTimeout(wait);
    wait = undefined;
    if (controller.activeEditor() !== editor) return current;
    const next = editor.formats();
    if (!same(next, current)) {
      current = next;
      changed?.();
    }
    return current;
  };
  const get = () => current;
  const subscribe = (onChange: () => void) => {
    changed = onChange;
    // Anything since the first read.
    now();
    // From the editor's frame callback: the timer runs after that frame,
    // and each change in the meantime starts it again.
    const unsubscribe = editor.onSelectionChange(() => {
      clearTimeout(wait);
      wait = setTimeout(now, WAIT_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(wait);
      wait = undefined;
      changed = null;
    };
  };
  return { get, subscribe, now };
}

function Bar({ controller, editor }: { controller: DocumentController; editor: Editor }) {
  const { formats, now } = useFormats(controller, editor);
  const bar = useRef<HTMLDivElement>(null);
  // The control Tab and Shift+Tab reach: the one that had the focus last.
  const [current, setCurrent] = useState<string>(HEADING);

  const press = (action: FormatAction, e: MouseEvent) => {
    // The selection as it is at the press, which a key just before it may
    // have changed since the buttons were drawn.
    if (now().disabled.includes(action)) return;
    // A press of the pointer took no focus (`onMouseDown`): the editor
    // has it after, if something else had it. From the keyboard (Enter or
    // Space, a click with no detail), the button keeps it.
    if (e.detail !== 0) controller.focusEditor();
    // What it did, drawn with it.
    void editor.format(action).then(() => now());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The Heading menu's keys are its own.
    if (e.target instanceof Element && e.target.closest('[role="menu"]')) return;
    const items = [...(bar.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let to: number;
    switch (e.key) {
      case "ArrowRight":
        to = (at + 1) % items.length;
        break;
      case "ArrowLeft":
        to = (at - 1 + items.length) % items.length;
        break;
      case "Home":
        to = 0;
        break;
      case "End":
        to = items.length - 1;
        break;
      case "Escape":
        e.preventDefault();
        controller.focusEditor();
        return;
      default:
        return;
    }
    e.preventDefault();
    items[to]?.focus();
  };

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const item = e.target instanceof HTMLElement ? e.target.dataset.item : undefined;
    if (item) setCurrent(item);
  };

  return (
    <div
      className="format-bar"
      role="toolbar"
      aria-label="Formatting"
      ref={bar}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      // A press keeps the focus where it is: in the editor, with its
      // selection. See the top of this file.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="format-group">
        <HeadingMenu
          controller={controller}
          editor={editor}
          formats={formats}
          now={now}
          tabIndex={current === HEADING ? 0 : -1}
        />
      </div>
      {GROUPS.map((buttons) => (
        <div className="format-group" key={buttons[0].action}>
          {buttons.map((button) => {
            const label = named(button.name, button.key);
            return (
              <button
                key={button.action}
                type="button"
                className="format-button"
                data-item={button.action}
                tabIndex={current === button.action ? 0 : -1}
                aria-label={label}
                title={label}
                aria-keyshortcuts={button.key && keyShortcuts(button.key)}
                aria-pressed={button.on(formats)}
                aria-disabled={formats.disabled.includes(button.action) || undefined}
                onClick={(e) => press(button.action, e)}
              >
                <Icon name={button.icon} />
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * The Heading menu: a button naming the caret line's level, and under it,
 * while open, a menu of the levels, each with its key, the line's ticked.
 * Disabled where no level can be set (a table's row, code). See the top
 * of this file.
 */
function HeadingMenu({
  controller,
  editor,
  formats,
  now,
  tabIndex,
}: {
  controller: DocumentController;
  editor: Editor;
  formats: Formats;
  now: () => Formats;
  tabIndex: number;
}) {
  // The editor the menu was opened for, while it is open. A menu opened
  // for one tab is closed once another is shown, by whatever path: its
  // levels were that tab's.
  const [openFor, setOpenFor] = useState<Editor | null>(null);
  const open = openFor === editor;
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // What had the focus as the menu opened, and which level takes it then.
  const before = useRef<Element | null>(null);
  const first = useRef(0);
  const level = formats.heading;
  const disabled = noLevel(formats);

  const show = () => {
    if (open) return;
    // The selection as it is at the press, as a button's press reads it.
    const at = now();
    if (noLevel(at)) return;
    before.current = document.activeElement;
    first.current = at.heading;
    setOpenFor(editor);
  };

  /**
   * Close it, and give the focus back where it came from: to the menu's
   * button if it had it (the keyboard), and otherwise to the editor (a
   * press of the pointer, which leaves the focus in the editor).
   */
  const close = () => {
    setOpenFor(null);
    if (before.current === button.current) button.current?.focus();
    else controller.focusEditor();
  };

  // As it opens, the line's level takes the focus.
  useLayoutEffect(() => {
    if (open) entries(menu.current)[first.current]?.focus();
  }, [open]);

  // A press, or the focus moving, anywhere else closes it, leaving the
  // focus there, as the Export menu does (src/ExportMenu.tsx).
  useEffect(() => {
    if (!open) return;
    const elsewhere = (e: Event) => {
      if (e.target instanceof Node && wrapper.current?.contains(e.target)) return;
      setOpenFor(null);
    };
    document.addEventListener("pointerdown", elsewhere);
    document.addEventListener("focusin", elsewhere);
    return () => {
      document.removeEventListener("pointerdown", elsewhere);
      document.removeEventListener("focusin", elsewhere);
    };
  }, [open]);

  const choose = (action: FormatAction) => {
    if (now().disabled.includes(action)) return;
    close();
    void editor.format(action).then(() => now());
  };

  const onButtonKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    show();
  };

  const onMenuKeyDown = (e: KeyboardEvent) => {
    const items = entries(menu.current);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => items.at(index % items.length)?.focus();
    switch (e.key) {
      case "Escape":
        close();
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

  const name = `Heading: ${LEVELS[level].name}`;
  return (
    <div className="format-heading-menu" ref={wrapper}>
      <button
        type="button"
        ref={button}
        className="format-heading"
        data-item={HEADING}
        tabIndex={tabIndex}
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-disabled={disabled || undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={onButtonKeyDown}
      >
        <Icon name="heading" />
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <div
          className="format-menu"
          role="menu"
          id={menuId}
          aria-label="Heading"
          ref={menu}
          onKeyDown={onMenuKeyDown}
        >
          {LEVELS.map(({ action, name, key }, at) => (
            <button
              key={action}
              type="button"
              role="menuitemradio"
              className="format-level"
              data-level={at}
              // Out of the tab order: Tab leaves the menu, which closes it.
              tabIndex={-1}
              aria-checked={at === level}
              aria-label={named(name, key)}
              aria-keyshortcuts={keyShortcuts(key)}
              aria-disabled={formats.disabled.includes(action) || undefined}
              onClick={() => choose(action)}
            >
              <span className="format-level-check">
                {at === level && <Icon name="check" size={13} />}
              </span>
              <span className="format-level-name">{name}</span>
              <kbd className="format-level-key">{keyName(key)}</kbd>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Whether `formats` disables every level: the Heading menu's is too. */
function noLevel(formats: Formats): boolean {
  return LEVELS.every(({ action }) => formats.disabled.includes(action));
}

/** The levels of `menu`, in order. */
function entries(menu: HTMLElement | null): HTMLButtonElement[] {
  return [...(menu?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]") ?? [])];
}
