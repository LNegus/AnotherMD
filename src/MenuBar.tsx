import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon } from "./icons.tsx";
import { MAC } from "./shortcuts.ts";

// The window's menus: a menubar of File, Edit and View in the title row
// (src/TitleRow.tsx), drawn and used as VS Code's are. This file is the
// menubar itself, for any menus; src/AppMenus.tsx says what is in them.
//
// How they look: 24-pixel rows, the whole row highlighted in solid blue
// under the pointer or with the focus, keys in the same size and quieter,
// dividers the menu's whole width, and submenus beside their item
// (src/index.css, "The menus").
//
// With the mouse: a press on a title opens its menu, and a press on it
// again closes it. While one is open, moving onto another title opens that
// one. A press anywhere else closes them, and leaves the focus where it
// lands. An item under the pointer has the focus, so the pointer and the
// keys share one highlight. A submenu opens as the pointer reaches its
// item. Moving off that item towards the submenu, across the items between
// (a diagonal move), keeps it open: while the pointer heads into the
// submenu's side (`aiming()`), the move to another item waits AIM_MS
// before it closes the submenu, and reaching the submenu calls it off.
//
// With the keys, as any Windows app's menus are, and by the WAI-ARIA
// menubar pattern:
// - Alt alone, or F10, goes to the menubar, with the focus on File and no
//   menu open; again, or Escape, goes back. Alt with a title's first
//   letter (Alt+F, Alt+E, Alt+V) opens its menu. Not AltGr, which types a
//   character on many layouts, and never Alt with Ctrl (Ctrl+Alt+1 is a
//   heading, `altAlone()`). Not on macOS, where Option types characters.
// - On the menubar: Left and Right move between the titles, Down, Enter
//   or Space open one on its first item and Up on its last, and a letter
//   opens the menu it starts.
// - In a menu: Up and Down move between the items that can run, Home and
//   End to the first and last, and a letter to the next item it starts.
//   Right opens a submenu, or, on any other item of a title's menu, the
//   next title's; Left closes a submenu, or opens the title before's.
//   Enter or Space runs the item.
// - Escape closes a submenu, back to its item, or, from a title's menu,
//   leaves the menus. Tab leaves them too.
// Leaving the menus without running anything gives the focus back to
// where it was before they took it, the text with its caret and selection
// as they were included (`giveBack`). Running an item gives it back first,
// then runs it, so what it acts on is what had the focus: the editor's
// selection, for Cut and Copy.
//
// An item that can't run now is drawn faded and is skipped, as VS Code
// skips it; it is still read out with the rest. Each item's key is the
// app's own (src/shortcuts.ts, the editor's keymaps): the menus name keys,
// and never add any.
//
// Reuse check (2026-12-07). MarkText's desktop app (packages/desktop, MIT)
// uses Electron's native menus, which Tauri can't draw in the page; a
// native Tauri menu would need a menu permission, and couldn't look like
// the rest of the window. @codemirror/* has no menubar, and the app has no UI
// library to take one from. VS Code's own (src/vs/base/browser/ui/menu,
// MIT) is part of its widget toolkit, far too big to take for this. So it
// is written here, with the WAI-ARIA Authoring Practices' menubar pattern
// as the guide.

/** An item that runs a command. */
export interface MenuItem {
  readonly kind: "item";
  readonly label: string;
  /** Its key, as a person reads it (`Ctrl+S`). */
  readonly keys?: string;
  /** Its key for assistive technology (`Control+S`). */
  readonly ariaKeys?: string;
  /** Can't run now. */
  readonly disabled?: boolean;
  /**
   * A tick before it, for a setting that is on: a checkbox's, or a
   * radio's in a group of choices.
   */
  readonly check?: { readonly kind: "checkbox" | "radio"; readonly checked: boolean };
  /** Smaller and muted, after the label: a recent file's folder. */
  readonly detail?: string;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly run: () => void;
}

/** An item that opens a submenu. */
export interface Submenu {
  readonly kind: "submenu";
  readonly label: string;
  readonly disabled?: boolean;
  readonly items: Entries;
  /** Called as it opens. */
  readonly onOpen?: () => void;
}

export interface Separator {
  readonly kind: "separator";
}

export type MenuEntry = MenuItem | Submenu | Separator;

/**
 * A menu's entries, or what works them out as the menu is drawn, so that
 * they are as things are then (Undo, while Edit is open). It is given
 * what had the focus before the menus took it, where an item runs once
 * they give it back (`giveBack`): Undo in the find panel's field is the
 * field's.
 */
export type Entries =
  | readonly MenuEntry[]
  | ((focused: Element | null) => readonly MenuEntry[]);

/** A title in the menubar, and its menu. */
export interface TopMenu {
  readonly label: string;
  readonly items: Entries;
  /** Called as it opens. */
  readonly onOpen?: () => void;
}

/**
 * How long a move off an item with its submenu open, heading into the
 * submenu, waits before it goes to the item under the pointer, in ms.
 */
const AIM_MS = 300;

/** A path to a menu or an item: the title's index, then each item's. */
type Path = readonly number[];

const key = (path: Path) => path.join(".");
const parse = (text: string | undefined): Path =>
  text === undefined || text === "" ? [] : text.split(".").map(Number);
const startsWith = (path: Path, start: Path) =>
  start.length <= path.length && start.every((part, i) => path[i] === part);

/** The element with the focus, inside shadow roots too (the editor's). */
export function deepActive(): Element | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/** Whether `entry` can be chosen: an item or a submenu that isn't disabled. */
const enabled = (entry: MenuEntry | undefined): entry is MenuItem | Submenu =>
  entry !== undefined && entry.kind !== "separator" && !entry.disabled;

/**
 * Whether a pointer that moved from `from` to `to` is heading into `menu`
 * from its side nearer `from`: `to` is inside the triangle between `from`
 * and that side's two ends, a little longer than the side.
 */
function aiming(
  from: { x: number; y: number } | null,
  to: { x: number; y: number },
  menu: DOMRect,
): boolean {
  if (!from) return false;
  const x = from.x <= menu.left ? menu.left : menu.right;
  const a = { x, y: menu.top - 8 };
  const b = { x, y: menu.bottom + 8 };
  const side = (p: { x: number; y: number }, q: typeof p, r: typeof p) =>
    (p.x - r.x) * (q.y - r.y) - (q.x - r.x) * (p.y - r.y);
  const d1 = side(to, from, a);
  const d2 = side(to, a, b);
  const d3 = side(to, b, from);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive) && to.x !== from.x;
}

/**
 * Whether `e`, a keydown or keyup of Alt, is Alt by itself: not AltGr, and
 * with neither Ctrl, Shift nor the Windows key held.
 */
const altAlone = (e: KeyboardEvent) =>
  e.key === "Alt" && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.getModifierState("AltGraph");

export interface MenuBarProps {
  readonly menus: readonly TopMenu[];
  /**
   * Fold the titles into one button, whose menu has each title's as a
   * submenu (src/TitleRow.tsx, in a window too narrow for them).
   */
  readonly folded: boolean;
  /**
   * Give the focus back to `before`, what had it before the menus took
   * it, or to the text if nothing that can take it again had it.
   */
  readonly giveBack: (before: Element | null) => void;
  /** Whether the menus can't be used now: a modal question or screen is up. */
  readonly blocked: () => boolean;
}

/**
 * Where the focus goes as a menu opens: its first item or its last (from
 * the keys), the menu itself, with no item highlighted (from the
 * pointer), or its title or item (`none`).
 */
type Landing = "first" | "last" | "menu" | "none";

/** The folded menubar's one button's name. */
export const FOLDED_LABEL = "Application menu";

export function MenuBar({ menus, folded, giveBack, blocked }: MenuBarProps) {
  // The titles, folded or not: folded, one, whose items are the menus.
  const tops: readonly TopMenu[] = folded
    ? [
        {
          label: FOLDED_LABEL,
          items: menus.map(
            (menu): Submenu => ({
              kind: "submenu",
              label: menu.label,
              items: menu.items,
              onOpen: menu.onOpen,
            }),
          ),
        },
      ]
    : menus;
  // The open menus' path: [] for none, [i] for title i's, [i, j] for the
  // submenu of its item j, and so on.
  const [open, setOpen] = useState<Path>([]);
  // The title that is the menubar's stop in the Tab order.
  const [roving, setRoving] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  // What had the focus before the menus took it.
  const before = useRef<Element | null>(null);
  // `before` as the open menus are drawn with it: what their items act on.
  const [focused, setFocused] = useState<Element | null>(null);
  // Where to put the focus once the menus are drawn as `open` has them.
  const pending = useRef<{ menu: Path; at: Landing } | null>(null);
  // The pointer: where it was, where it is, and the item it is over.
  const from = useRef<{ x: number; y: number } | null>(null);
  const now = useRef<{ x: number; y: number } | null>(null);
  const hovered = useRef<Path | null>(null);
  const aimTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // `open` as the handlers need it: at once, as `show()` sets it, before
  // React draws it.
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  });

  const entryAt = (path: Path): MenuEntry | TopMenu | undefined => {
    if (path.length === 1) return tops[path[0]];
    return itemsAt(path.slice(0, -1))[path.at(-1)!];
  };
  // Each menu's entries as this render has them: worked out once each.
  const drawn = new Map<string, readonly MenuEntry[]>();
  /** The entries of the menu at `path`: a title's, or a submenu's. */
  const itemsAt = (path: Path): readonly MenuEntry[] => {
    const known = drawn.get(key(path));
    if (known) return known;
    const entry = entryAt(path);
    const items =
      entry && (!("kind" in entry) || entry.kind === "submenu")
        ? typeof entry.items === "function"
          ? entry.items(focused)
          : entry.items
        : [];
    drawn.set(key(path), items);
    return items;
  };

  const element = (selector: string) =>
    root.current?.querySelector<HTMLElement>(selector) ?? null;
  const titleElement = (index: number) => element(`[data-title="${index}"]`);
  const itemElement = (path: Path) => element(`[data-item="${key(path)}"]`);
  const menuElement = (path: Path) => element(`[data-menu="${key(path)}"]`);

  /** Open the menus on `path`, calling each newly open one's `onOpen`. */
  const show = (path: Path) => {
    const was = openRef.current;
    for (let length = 1; length <= path.length; length++) {
      const part = path.slice(0, length);
      if (startsWith(was, part)) continue;
      const entry = entryAt(part);
      if (entry && "onOpen" in entry) entry.onOpen?.();
    }
    // The item the pointer was over is forgotten with its menu, so
    // pointing at it again, once its menu is open again, counts.
    const over = hovered.current;
    if (over && !startsWith(path, over.slice(0, -1))) hovered.current = null;
    openRef.current = path;
    setOpen(path);
    setFocused(path.length > 0 ? before.current : null);
  };

  /** Whether the menus have the focus, or one is open. */
  const active = () =>
    openRef.current.length > 0 || (root.current?.contains(document.activeElement) ?? false);

  /** Take the focus for the menus, remembering what had it. */
  const enter = () => {
    if (!active()) before.current = deepActive();
  };

  /** Close every menu, and give the focus back. */
  const leave = () => {
    clearTimeout(aimTimer.current);
    show([]);
    const had = before.current;
    before.current = null;
    giveBack(had);
  };

  /** Close every menu, leaving the focus where it is. */
  const dismiss = () => {
    clearTimeout(aimTimer.current);
    before.current = null;
    show([]);
  };

  /** Run `item`: close the menus, give the focus back, then run it. */
  const run = (item: MenuItem) => {
    if (item.disabled) return;
    leave();
    item.run();
  };

  const focusTitle = (index: number) => {
    setRoving(index);
    titleElement(index)?.focus();
  };

  /** Open the menu at `menu`, then put the focus at `at` in it. */
  const openMenu = (menu: Path, at: Landing) => {
    pending.current = { menu, at };
    show(menu);
    setRoving(menu[0]);
  };

  // The focus, once the menus are drawn: an item, or the menu itself.
  useLayoutEffect(() => {
    const wanted = pending.current;
    if (!wanted || !startsWith(open, wanted.menu)) return;
    pending.current = null;
    const items = itemsAt(wanted.menu);
    const indexes = items.flatMap((entry, i) => (enabled(entry) ? [i] : []));
    const index = wanted.at === "first" ? indexes[0] : wanted.at === "last" ? indexes.at(-1) : undefined;
    if (wanted.at === "menu") menuElement(wanted.menu)?.focus();
    else if (index !== undefined) itemElement([...wanted.menu, index])?.focus();
    else if (wanted.menu.length === 1) titleElement(wanted.menu[0])?.focus();
    else itemElement(wanted.menu)?.focus();
  });

  // Each menu drawn whole in the window: a submenu with no room on its
  // item's right goes on its left, and one that would run off the bottom
  // goes up as far as it needs to.
  useLayoutEffect(() => {
    for (let length = 1; length <= open.length; length++) {
      const menu = menuElement(open.slice(0, length));
      if (!menu) continue;
      menu.style.removeProperty("--menu-shift");
      menu.removeAttribute("data-flip");
      const rect = menu.getBoundingClientRect();
      if (length > 1 && rect.right > window.innerWidth) menu.dataset.flip = "true";
      const over = rect.bottom - window.innerHeight;
      if (over > 0) menu.style.setProperty("--menu-shift", `${Math.min(over, rect.top)}px`);
    }
  });

  // What the window's listeners below call: the handlers as this render
  // has them, so the listeners are added once, and an Alt held down across
  // a render isn't forgotten.
  const latest = useRef({ tops, folded, leave, dismiss, enter, openMenu, focusTitle, active, blocked });
  useLayoutEffect(() => {
    latest.current = { tops, folded, leave, dismiss, enter, openMenu, focusTitle, active, blocked };
  });

  // A press anywhere but the menus closes them, leaving the focus where it
  // lands, and so does the focus going anywhere else (a dialog that opens,
  // the editor focused by a key); the window losing the focus closes them
  // too, giving it back for when the window has it again.
  const isOpen = open.length > 0;
  useEffect(() => {
    if (!isOpen) return;
    const elsewhere = (e: Event) => {
      if (e.target instanceof Node && root.current?.contains(e.target)) return;
      latest.current.dismiss();
    };
    const blur = () => latest.current.leave();
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("focusin", elsewhere, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("focusin", elsewhere, true);
      window.removeEventListener("blur", blur);
    };
  }, [isOpen]);

  useEffect(() => () => clearTimeout(aimTimer.current), []);

  // Alt alone, F10, and Alt with a title's first letter, wherever the
  // focus is. In the capture phase, before the editor's own keys.
  useEffect(() => {
    if (MAC) return;
    // Whether Alt is down by itself, with nothing pressed since.
    let alone = false;
    const toggle = () => {
      const { active, leave, focusTitle } = latest.current;
      if (active()) leave();
      else {
        before.current = deepActive();
        focusTitle(0);
      }
    };
    const down = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Alt") {
        alone = !e.repeat ? altAlone(e) : alone;
        return;
      }
      alone = false;
      const { tops, folded, blocked, enter, openMenu } = latest.current;
      if (blocked()) return;
      if (e.key === "F10" && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        toggle();
        return;
      }
      // Alt with a letter: by the key's place, as a US keyboard has it,
      // so it works on every layout.
      if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
      if (e.getModifierState("AltGraph")) return;
      const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
      if (!letter) return;
      // Folded, the one title's items are the menus, as submenus.
      const menus = folded ? (tops[0].items as readonly Submenu[]) : tops;
      const index = menus.findIndex((menu) => menu.label[0].toUpperCase() === letter);
      if (index === -1) return;
      e.preventDefault();
      e.stopPropagation();
      enter();
      openMenu(folded ? [0, index] : [index], "first");
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      const was = alone;
      alone = false;
      if (!was || !altAlone(e) || latest.current.blocked()) return;
      e.preventDefault();
      toggle();
    };
    const reset = () => {
      alone = false;
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, []);

  /** The next enabled item of the menu at `menu` after `from`, by `step`. */
  const step = (
    menu: Path,
    from: number,
    by: 1 | -1,
    test: (entry: MenuEntry) => boolean = () => true,
  ) => {
    const items = itemsAt(menu);
    for (let i = 1; i <= items.length; i++) {
      const at = (((from + by * i) % items.length) + items.length) % items.length;
      if (enabled(items[at]) && test(items[at])) return at;
    }
    return undefined;
  };

  /** The title after or before `index`, round the ends. */
  const nextTitle = (index: number, by: 1 | -1) => (index + by + tops.length) % tops.length;

  const letterOf = (e: ReactKeyboardEvent) =>
    e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey
      ? e.key.toLowerCase()
      : null;

  const onTitleKey = (e: ReactKeyboardEvent, index: number) => {
    const isOpenHere = open[0] === index;
    const letter = letterOf(e);
    switch (e.key) {
      case "ArrowRight":
      case "ArrowLeft": {
        const to = nextTitle(index, e.key === "ArrowRight" ? 1 : -1);
        if (isOpenHere) openMenu([to], "first");
        else focusTitle(to);
        break;
      }
      case "ArrowDown":
      case "Enter":
      case " ":
        openMenu([index], "first");
        break;
      case "ArrowUp":
        openMenu([index], "last");
        break;
      case "Home":
        focusTitle(0);
        break;
      case "End":
        focusTitle(tops.length - 1);
        break;
      case "Escape":
        leave();
        break;
      case "Tab":
        // On to the next control, with the menus closed.
        if (isOpenHere) dismiss();
        return;
      default: {
        if (!letter) {
          if (e.ctrlKey || e.metaKey) leave();
          return;
        }
        const to = tops.findIndex((top, i) => i !== index && top.label[0].toLowerCase() === letter);
        const match = tops[index].label[0].toLowerCase() === letter ? index : to;
        if (match !== -1) openMenu([match], "first");
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  /** A key in the menu at `menu`, with the focus on its item `index` (-1: none). */
  const onMenuKey = (e: ReactKeyboardEvent, menu: Path, index: number) => {
    const items = itemsAt(menu);
    const entry = items[index];
    const letter = letterOf(e);
    const focusAt = (at: number | undefined) => {
      if (at !== undefined) itemElement([...menu, at])?.focus();
    };
    const inTitleMenu = menu.length === 1 && !folded;
    switch (e.key) {
      case "ArrowDown":
        focusAt(step(menu, index === -1 ? -1 : index, 1));
        break;
      case "ArrowUp":
        focusAt(step(menu, index === -1 ? 0 : index, -1));
        break;
      case "Home":
        focusAt(step(menu, -1, 1));
        break;
      case "End":
        focusAt(step(menu, 0, -1));
        break;
      case "ArrowRight":
        if (entry?.kind === "submenu" && enabled(entry)) openMenu([...menu, index], "first");
        else if (!folded) openMenu([nextTitle(menu[0], 1)], "first");
        break;
      case "ArrowLeft":
        if (menu.length > 1) {
          pending.current = null;
          show(menu.slice(0, -1));
          itemElement(menu)?.focus();
        } else if (inTitleMenu) openMenu([nextTitle(menu[0], -1)], "first");
        break;
      case "Enter":
      case " ":
        if (entry?.kind === "submenu" && enabled(entry)) openMenu([...menu, index], "first");
        else if (entry?.kind === "item") run(entry);
        break;
      case "Escape":
        if (menu.length > 1) {
          show(menu.slice(0, -1));
          itemElement(menu)?.focus();
        } else leave();
        break;
      case "Tab":
        leave();
        break;
      default:
        if (!letter) {
          // A shortcut, with the menus open: they close, and it acts
          // where the focus was (App.tsx runs it).
          if (e.ctrlKey || e.metaKey) leave();
          return;
        }
        focusAt(
          step(menu, index === -1 ? -1 : index, 1, (candidate) =>
            candidate.kind !== "separator" && candidate.label.toLowerCase().startsWith(letter),
          ),
        );
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.dataset.title !== undefined) onTitleKey(e, Number(target.dataset.title));
    else if (target.dataset.item !== undefined) {
      const path = parse(target.dataset.item);
      onMenuKey(e, path.slice(0, -1), path.at(-1)!);
    } else if (target.dataset.menu !== undefined) onMenuKey(e, parse(target.dataset.menu), -1);
  };

  /**
   * The pointer reaches item `path`: it has the focus, and its submenu
   * opens. While another item's submenu is open and the pointer heads into
   * it, that waits AIM_MS first, and then goes ahead (`waited`) if the
   * pointer is still on this item.
   */
  const hover = (path: Path, waited = false) => {
    hovered.current = path;
    const menu = path.slice(0, -1);
    const entry = entryAt(path) as MenuEntry | undefined;
    const current = openRef.current;
    const sibling = current.length > menu.length ? current[menu.length] : undefined;
    if (sibling === path.at(-1)) {
      clearTimeout(aimTimer.current);
      if (enabled(entry)) itemElement(path)?.focus();
      return;
    }
    // A submenu of another item is open, and the pointer is heading into
    // it: wait, unless it stops on this item.
    const submenu = sibling === undefined ? null : menuElement([...menu, sibling]);
    if (
      !waited &&
      submenu &&
      now.current &&
      aiming(from.current, now.current, submenu.getBoundingClientRect())
    ) {
      clearTimeout(aimTimer.current);
      aimTimer.current = setTimeout(() => {
        const still = hovered.current;
        if (still && key(still) === key(path)) hover(path, true);
      }, AIM_MS);
      return;
    }
    clearTimeout(aimTimer.current);
    if (entry?.kind === "submenu" && enabled(entry)) show(path);
    else if (startsWith(current, menu)) show(menu);
    if (enabled(entry)) itemElement(path)?.focus();
    else menuElement(menu)?.focus();
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    from.current = now.current;
    now.current = { x: e.clientX, y: e.clientY };
    const target = (e.target as Element).closest<HTMLElement>("[data-item], [data-menu]");
    if (!target) return;
    if (target.dataset.item !== undefined) {
      const path = parse(target.dataset.item);
      if (hovered.current === null || key(hovered.current) !== target.dataset.item) hover(path);
    } else {
      // In a submenu, between its items: the wait for another item ends.
      const menu = parse(target.dataset.menu);
      if (menu.length > 1 && startsWith(openRef.current, menu)) clearTimeout(aimTimer.current);
      hovered.current = null;
    }
  };

  const onPointerLeave = () => {
    hovered.current = null;
    // Off the menus: nothing is highlighted but a submenu's item.
    const focused = document.activeElement as HTMLElement | null;
    const path = focused?.dataset.item;
    if (path === undefined) return;
    const parsed = parse(path);
    if (startsWith(openRef.current, parsed) && openRef.current.length > parsed.length) return;
    menuElement(parsed.slice(0, -1))?.focus();
  };

  /**
   * A press on title `index`: it opens its menu, with the focus on the
   * menu itself, so the keys work in it and nothing is highlighted, or
   * closes it.
   */
  const onTitlePress = (e: ReactPointerEvent, index: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (open[0] === index) {
      leave();
      return;
    }
    enter();
    openMenu([index], "menu");
  };

  /** A click no pointer made (assistive technology's), on title `index`. */
  const onTitleClick = (detail: number, index: number) => {
    if (detail !== 0) return;
    if (open[0] === index) leave();
    else {
      enter();
      openMenu([index], "first");
    }
  };

  const renderMenu = (menu: Path, entries: readonly MenuEntry[], label: string) => (
    <div
      className="menu"
      role="menu"
      aria-label={label}
      data-menu={key(menu)}
      tabIndex={-1}
      onPointerEnter={() => {
        if (menu.length > 1) clearTimeout(aimTimer.current);
      }}
      onPointerLeave={onPointerLeave}
    >
      {entries.map((entry, index) => {
        const path = [...menu, index];
        if (entry.kind === "separator")
          return <div key={index} className="menu-separator" role="separator" />;
        const submenu = entry.kind === "submenu";
        const expanded = submenu && open.length > menu.length && open[menu.length] === index;
        const check = entry.kind === "item" ? entry.check : undefined;
        return (
          <div key={index} className="menu-entry" role="none">
            <button
              type="button"
              className="menu-item"
              role={check ? (check.kind === "radio" ? "menuitemradio" : "menuitemcheckbox") : "menuitem"}
              aria-checked={check ? check.checked : undefined}
              aria-disabled={entry.disabled ? true : undefined}
              aria-haspopup={submenu ? "menu" : undefined}
              aria-expanded={submenu ? expanded : undefined}
              aria-keyshortcuts={entry.kind === "item" ? entry.ariaKeys : undefined}
              aria-label={entry.kind === "item" ? entry.ariaLabel : undefined}
              title={entry.kind === "item" ? entry.title : undefined}
              tabIndex={-1}
              data-item={key(path)}
              onClick={(e) => {
                e.stopPropagation();
                if (!enabled(entry)) return;
                if (entry.kind === "submenu") openMenu(path, e.detail === 0 ? "first" : "none");
                else run(entry);
              }}
            >
              {check?.checked && (
                <span className="menu-check">
                  <Icon name="check" size={13} />
                </span>
              )}
              <span className="menu-label">
                {entry.label}
                {entry.kind === "item" && entry.detail !== undefined && (
                  <span className="menu-detail">{entry.detail}</span>
                )}
              </span>
              {submenu ? (
                <span className="menu-more">
                  <Icon name="chevronRight" size={12} />
                </span>
              ) : (
                // Named by `aria-keyshortcuts`, not in the item's name.
                entry.keys && (
                  <span className="menu-keys" aria-hidden="true">
                    {entry.keys}
                  </span>
                )
              )}
            </button>
            {expanded && renderMenu(path, itemsAt(path), entry.label)}
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      ref={root}
      className="menubar"
      role="menubar"
      aria-label="Menu"
      data-folded={folded}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onFocus={(e) => {
        // Reached with Tab: what had the focus is where Escape goes back to.
        if (!(e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget)) && !before.current)
          before.current = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      }}
      onBlur={(e) => {
        // Gone elsewhere with nothing open: the menus forget where it was.
        if (!(e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget)) && openRef.current.length === 0)
          before.current = null;
      }}
    >
      {tops.map((top, index) => (
        <div key={top.label} className="menubar-entry" role="none">
          <button
            type="button"
            className={folded ? "menubar-title menubar-folded" : "menubar-title"}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open[0] === index}
            aria-label={folded ? top.label : undefined}
            title={folded ? top.label : undefined}
            tabIndex={index === Math.min(roving, tops.length - 1) ? 0 : -1}
            data-title={index}
            onPointerDown={(e) => onTitlePress(e, index)}
            onPointerEnter={() => {
              // Moving across, with a menu open, opens this one.
              if (openRef.current.length > 0 && openRef.current[0] !== index) {
                clearTimeout(aimTimer.current);
                openMenu([index], "menu");
              }
            }}
            onClick={(e) => onTitleClick(e.detail, index)}
          >
            {folded ? <Icon name="menu" size={16} /> : top.label}
          </button>
          {open[0] === index && renderMenu([index], itemsAt([index]), top.label)}
        </div>
      ))}
    </div>
  );
}
