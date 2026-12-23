import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { type DocumentController, useDocumentState } from "./document.ts";
import { Icon } from "./icons.tsx";
import { type Key, keyName, keyShortcuts, toolTip } from "./keyNames.ts";
import type { ExportKind } from "./export/index.ts";

// Whether the Export menu is open, and where to put the focus as it opens.
// Outside the component, so its shortcut (src/shortcuts.ts) can open it.
let isOpen = false;
const watchers = new Set<() => void>();
function setOpen(next: boolean) {
  if (next === isOpen) return;
  isOpen = next;
  for (const watcher of [...watchers]) watcher();
}

/** The Export menu: opening it, closing it, and whether it is open. */
export const exportMenu = {
  /** Open it, with the focus on its first entry, HTML…. */
  open: () => setOpen(true),
  close: () => setOpen(false),
  /**
   * For the export shortcuts (src/shortcuts.ts): close it, if it's open,
   * and give the active tab's editor the focus, with its caret and
   * selection as they were (the controller's `focusEditor()`), wherever
   * the focus was as the menu opened. The key acts on that tab, so typing
   * then goes on there. Returns whether it was open.
   */
  closeToEditor: (controller: Pick<DocumentController, "focusEditor">) => {
    if (!isOpen) return false;
    setOpen(false);
    controller.focusEditor();
    return true;
  },
  isOpen: () => isOpen,
  subscribe: (watcher: () => void) => {
    watchers.add(watcher);
    return () => {
      watchers.delete(watcher);
    };
  },
};

/** The menu's entries, in order, with their keys. */
const ENTRIES: readonly { kind: ExportKind; label: string; key?: Key }[] = [
  { kind: "html", label: "HTML…" },
  { kind: "pdf", label: "PDF…" },
  { kind: "print", label: "Print…", key: { key: "P" } },
];

/**
 * The Export menu: HTML…, PDF… and Print…, each exporting
 * the active tab (the controller's `exportActive()`, and
 * src/export/index.ts). Disabled while no tab is open. Ctrl+Shift+E opens
 * it (Cmd+Shift+E on macOS), with the focus on HTML…. Its button is at
 * the end of the tab strip (src/TabBar.tsx), an icon, and the menu is drawn
 * as the window's menus are (src/MenuBar.tsx), under the button, at its
 * right edge. The item under the pointer has the focus, so the pointer and
 * the keys share one highlight.
 *
 * A button and a list of buttons, with the WAI-ARIA menu button's keys: on the
 * button, Enter, Space or Down Arrow opens it on its first entry, and Up
 * Arrow on its last; in it, the arrow keys, Home and End move through the
 * entries, Enter or Space chooses one, and Escape closes it. Tab leaves
 * it, to the next control, and a click, or the focus going, anywhere else
 * closes it too.
 *
 * The focus. Choosing an entry, or Escape, gives the focus back to where
 * it was when the menu opened: to the active tab's editor if it was in an
 * editor, as Ctrl+Shift+E leaves it, with its caret and selection as they
 * were and nothing scrolled (the controller's `focusEditor()`); otherwise
 * to the button, which a click on it gives the focus to. So after an
 * export from the keyboard, typing goes on where it was. An export
 * shortcut pressed while it's open (Ctrl+P, or Ctrl+Shift+E again) closes
 * it and gives the focus to the editor, whatever had it before
 * (`exportMenu.closeToEditor()`).
 */
export function ExportMenu({ controller }: { controller: DocumentController }) {
  const { shown } = useDocumentState(controller);
  const open = useSyncExternalStore(exportMenu.subscribe, exportMenu.isOpen) && shown;
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // What had the focus as the menu opened, and which entry gets it then.
  const before = useRef<Element | null>(null);
  const first = useRef<"first" | "last">("first");

  // With no tab, it can't be open: the last tab closed while it was.
  useEffect(() => {
    if (!shown) exportMenu.close();
  }, [shown]);

  // As it opens, an entry takes the focus; what had it is remembered.
  useLayoutEffect(() => {
    if (!open) return;
    before.current = document.activeElement;
    const items = entries(menu.current);
    (first.current === "last" ? items.at(-1) : items[0])?.focus();
    first.current = "first";
  }, [open]);

  /** Close it, and give the focus back (see "The focus" above). */
  const closeAndReturn = () => {
    const had = before.current;
    exportMenu.close();
    if (had instanceof Element && had.closest(".editors")) controller.focusEditor();
    else if (had instanceof HTMLElement && had.isConnected && had !== document.body)
      had.focus({ preventScroll: true });
    else button.current?.focus();
  };

  // A click, or the focus moving, anywhere else closes it, leaving the
  // focus there. Not on blur, whose next element is null after a click in
  // WebKit on macOS, where clicking a button doesn't focus it: the menu
  // would close before the click reached its entry.
  useEffect(() => {
    if (!open) return;
    const elsewhere = (e: Event) => {
      if (e.target instanceof Node && wrapper.current?.contains(e.target)) return;
      exportMenu.close();
    };
    document.addEventListener("pointerdown", elsewhere);
    document.addEventListener("focusin", elsewhere);
    return () => {
      document.removeEventListener("pointerdown", elsewhere);
      document.removeEventListener("focusin", elsewhere);
    };
  }, [open]);

  const choose = (kind: ExportKind) => {
    closeAndReturn();
    void controller.exportActive(kind);
  };

  const onButtonKeyDown = (e: KeyboardEvent) => {
    if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    first.current = e.key === "ArrowUp" ? "last" : "first";
    exportMenu.open();
  };

  const onMenuKeyDown = (e: KeyboardEvent) => {
    const items = entries(menu.current);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => items.at(index % items.length)?.focus();
    switch (e.key) {
      case "Escape":
        closeAndReturn();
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

  return (
    <div className="export" ref={wrapper}>
      <button
        type="button"
        ref={button}
        className="strip-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Export"
        disabled={!shown}
        {...toolTip("Export", { key: "E", shift: true })}
        onClick={() => (open ? exportMenu.close() : exportMenu.open())}
        onKeyDown={onButtonKeyDown}
      >
        <Icon name="export" />
      </button>
      {open && (
        <div
          className="menu export-menu"
          role="menu"
          id={menuId}
          aria-label="Export"
          ref={menu}
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
          onPointerLeave={() => menu.current?.focus()}
        >
          {ENTRIES.map(({ kind, label, key }) => (
            <div key={kind} className="menu-entry" role="none">
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                aria-keyshortcuts={key && keyShortcuts(key)}
                // Out of the tab order: Tab leaves the menu, which closes it.
                tabIndex={-1}
                onPointerMove={(e) => {
                  if (document.activeElement !== e.currentTarget) e.currentTarget.focus();
                }}
                onClick={() => choose(kind)}
              >
                <span className="menu-label">{label}</span>
                {key && (
                  <span className="menu-keys" aria-hidden="true">
                    {keyName(key)}
                  </span>
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The entries of `menu`, in order. */
function entries(menu: HTMLElement | null): HTMLButtonElement[] {
  return [...(menu?.querySelectorAll<HTMLButtonElement>("button[role=menuitem]") ?? [])];
}
