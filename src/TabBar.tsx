import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type DocumentController, useDocumentState } from "./document.ts";
import { ExportMenu } from "./ExportMenu.tsx";
import { Icon } from "./icons.tsx";
import { toolTip } from "./keyNames.ts";
import { settingsScreen } from "./Settings.tsx";
import { MAC } from "./shortcuts.ts";
import { folderHints } from "./tabFolders.ts";
import { belowTab, isMenuKey, useTabMenu } from "./TabMenu.tsx";
import { useUpdates } from "./update.ts";

// The tab strip: a row under the title row (src/TitleRow.tsx), one tab per
// open document, in order, then New tab (+) after the last, and Export and
// Settings at the row's end. With no tabs, the row has those three.
//
// A tab is its file's icon, its file's name (its path as the tooltip,
// `Untitled` and a number for an untitled one), the folder after it if
// another tab has a file of the same name (src/tabFolders.ts), and a close
// button. A long name ends in an ellipsis. The active tab is marked, and
// joins the area below. While a tab has unsaved changes, a grey dot shows
// where its close button is, and turns into the button under the pointer.
// The button shows on the active tab and on the one under the pointer. A
// tab whose file has changed on disk, or gone (moved or deleted), shows a
// marker in its file icon's place (`DiskMarker`), unlike the dot in
// shape, colour and place, with its tooltip; a tab with no `disk` has its
// icon. Either way the names line up, as the marker takes exactly the
// icon's room (src/index.css): it comes from the watcher's checks,
// not from anything the user did, perhaps just before a click. A tab it
// widened would move every tab after it, and the click would land on the
// tab, or the close button, before the one aimed at. A name or close
// button it moved along in its own tab would turn a click at the button's
// edge from closing the tab to showing it, or back. So it moves neither.
//
// With the mouse: a click shows a tab and focuses its editor, a
// middle-click closes it, as its close button does (and pastes nothing:
// `onMiddleDown`), and a drag along the bar moves it (`useTabDrag()`). The wheel scrolls the bar sideways when
// the tabs don't fit. A right-click anywhere on a tab opens its menu at the
// pointer (src/TabMenu.tsx), and does nothing else: it shows no tab,
// starts no drag, and leaves the focus where it was, as its press's
// default is prevented. On macOS, Ctrl with a click is that right-click.
//
// The click that shows a tab is the main button pressed on it and let go on
// it, not dragged, wherever on it the pointer is (`useTabDrag()`, its
// `release`), not the browser's `click`. A browser sends no `click` when
// the element pressed has left the page by the time the button comes up: a
// marker that went, or changed kind, under a press on it took the click
// with it, in Chromium and in WebKit, so the press showed nothing. The
// `click` is still what Enter and Space make, which shows the tab and
// leaves the focus on it, and what a press the drag doesn't follow makes (a
// second pointer's), which shows it as before.
//
// With the keyboard, the WAI-ARIA tabs pattern, with tabs shown by hand:
// the bar is one stop in the Tab order, at the active tab; the arrow keys,
// Home and End move the focus between the tabs; and Enter or Space shows
// the focused one, leaving the focus on it. Shift+F10 or the Menu key opens
// the focused tab's menu, below it. The app's shortcuts
// (src/shortcuts.ts) work from anywhere.
//
// The active tab is scrolled into view whenever it changes, and whenever
// what the bar holds or its width does (`reveal`), so a tab opened, closed,
// moved or renamed, or a narrower window, never leaves it out of sight.
// Scrolling the bar by hand is left alone, and a marker coming or going
// moves no tab, so it scrolls nothing.
//
// Reuse check (2026-11-12). MarkText's tab bar (packages/desktop,
// src/renderer/src/components/editorWithTabs/tabs.vue, MIT) drags with
// dragula, a dependency of its own that this needs a few lines of. HTML5
// drag and drop is out: Tauri's file-drop handling takes it on Windows.
// @codemirror/* has nothing for tabs. So the drag is pointer
// events, written here.

/** How far the pointer moves, in pixels, before a press on a tab is a drag. */
const DRAG_START = 5;
/** How near an end of the bar, in pixels, a drag scrolls it. */
const SCROLL_EDGE = 32;
/** How far a drag at an end scrolls the bar each frame, in pixels. */
const SCROLL_STEP = 10;

/** Where a tab is in the bar, scrolled or not, before a drag moves any. */
interface Slot {
  readonly left: number;
  readonly width: number;
}

/** Where a tab is along the bar's row, from its start, scrolled or not. */
interface Place {
  readonly left: number;
  readonly right: number;
}

/** The active tab's place in `row`, or null with none. */
function activePlace(row: HTMLElement): Place | null {
  const tab = row.querySelector<HTMLElement>('.tab[data-active="true"]');
  if (!tab) return null;
  const start =
    row.getBoundingClientRect().left + row.clientLeft - row.scrollLeft;
  const rect = tab.getBoundingClientRect();
  return { left: rect.left - start, right: rect.right - start };
}

/**
 * How far to scroll `row` to show the whole of the tab at `place`: just far
 * enough, or to its start if it is wider than the bar. 0 if it shows.
 */
function toShow(row: HTMLElement, place: Place): number {
  const from = row.scrollLeft;
  const to = from + row.clientWidth;
  if (place.left < from) return place.left - from;
  if (place.right > to) return Math.min(place.right - to, place.left - from);
  return 0;
}

/**
 * Whether the pointer at `point` is on `tab`'s own button, the one that
 * shows it (its marker is part of it): on whatever is drawn there now,
 * which needn't be what was pressed. Not its close button, and not the
 * tab around the two.
 */
function onTabButton(tab: HTMLElement, point: { x: number; y: number }): boolean {
  const hit = document.elementFromPoint(point.x, point.y);
  const button = tab.querySelector('[role="tab"]');
  return hit !== null && button !== null && button.contains(hit);
}

/**
 * Send the `click` that follows the button coming up nowhere, if one
 * follows: the browser sends it in the same task as the `pointerup`, so the
 * listener goes in the next.
 */
function swallowClick() {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
}

/** A tab being dragged, as it is drawn. */
interface Drag {
  /** The tab's key. */
  readonly key: number;
  /** Its place when the drag began, counting from 0. */
  readonly from: number;
  /** The place it takes if it is dropped now. */
  readonly to: number;
  /** How far it has been dragged, in pixels. */
  readonly dx: number;
  /** Its width, which the tabs it passes move aside by. */
  readonly width: number;
}

/** A press on a tab, which is a drag once the pointer has moved. */
interface Press {
  readonly key: number;
  readonly pointerId: number;
  readonly tab: HTMLElement;
  /** Whether it was on the tab's own button, the one that shows it. */
  readonly onButton: boolean;
  readonly bar: HTMLElement;
  /**
   * Where the pointer was at the press, and how far the bar was scrolled.
   * `startX` moves by as much as the dragged tab's place does, if a tab
   * before it changes width during the drag.
   */
  startX: number;
  readonly startScroll: number;
  /** Where the pointer is now. */
  x: number;
  /** The tabs' places as the drag began; null until it is a drag. */
  slots: Slot[] | null;
  from: number;
  to: number;
  /** The next frame of scrolling at the bar's ends. */
  frame: number;
  /** Stop listening. */
  stop: () => void;
}

/**
 * Dragging a tab along the bar to move it, with pointer events. A press
 * becomes a drag once the pointer has moved `DRAG_START` pixels: the tab
 * follows the pointer, the tabs it passes move aside, and the bar scrolls
 * when the pointer is at one of its ends. Letting go calls `drop` with the
 * tab's key and its new place, if that isn't its old one. Escape, a lost
 * pointer or a change to the tabs (`order`, their keys in order) ends the
 * drag with nothing moved. A change to what decides their widths (`sizes`:
 * a tab renamed by a Save As that finished, say) doesn't: their places are
 * measured again. `settled` runs after any drag, dropped or not.
 *
 * A press on a tab's own button (the one that shows it), let go before it
 * is a drag with the pointer still on that button, calls `release` with
 * the tab's key, whatever was drawn in the tab in between, and
 * the browser's `click` that follows it, if one does, goes nowhere: the
 * tab is shown once. A press let go elsewhere (on another tab, its own
 * close button, the tab around the two, or off the bar), or one that began
 * off the button, calls nothing, and its `click`, if any, is left alone, as
 * the browser sends it.
 *
 * Returns the drag to draw, and what a tab's element does on pointerdown.
 */
function useTabDrag(
  bar: RefObject<HTMLElement | null>,
  order: string,
  sizes: string,
  drop: (key: number, to: number) => void,
  settled: () => void,
  release: (key: number) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);

  /**
   * End the press: a drop, if it was a drag and `dropped`; if it wasn't,
   * the tab shown, if the button came up (`up`, where) on the tab pressed.
   */
  const finish = useCallback(
    (dropped: boolean, up?: { x: number; y: number }) => {
      const ended = press.current;
      if (!ended) return;
      press.current = null;
      ended.stop();
      if (!ended.slots) {
        if (up && ended.onButton && onTabButton(ended.tab, up)) {
          swallowClick();
          release(ended.key);
        }
        return;
      }
      cancelAnimationFrame(ended.frame);
      if (ended.tab.hasPointerCapture(ended.pointerId))
        ended.tab.releasePointerCapture(ended.pointerId);
      // The click that follows letting go mustn't show the tab, or
      // whatever is under the pointer by now.
      swallowClick();
      setDrag(null);
      if (dropped && ended.to !== ended.from) drop(ended.key, ended.to);
      settled();
    },
    [drop, settled, release],
  );

  // The tabs changed under the drag (one opened or closed): its places are
  // no longer theirs. Also when the bar goes.
  useEffect(() => () => finish(false), [order, finish]);

  /** Draw the drag where the pointer is now. */
  const follow = useCallback((pressed: Press) => {
    const slots = pressed.slots;
    if (!slots) return;
    const own = slots[pressed.from];
    const last = slots[slots.length - 1];
    // Within the row of tabs, not past either end.
    const dx = Math.max(
      slots[0].left - own.left,
      Math.min(
        last.left + last.width - own.left - own.width,
        pressed.x - pressed.startX + pressed.bar.scrollLeft - pressed.startScroll,
      ),
    );
    // It takes the place of each tab whose middle its near edge has passed.
    const left = own.left + dx;
    const right = left + own.width;
    let to = pressed.from;
    slots.forEach((slot, i) => {
      const middle = slot.left + slot.width / 2;
      if (i < pressed.from && left < middle) to -= 1;
      if (i > pressed.from && right > middle) to += 1;
    });
    pressed.to = to;
    setDrag({ key: pressed.key, from: pressed.from, to, dx, width: own.width });
  }, []);

  // A tab is wider or narrower under the drag (renamed, or its folder shown
  // or hidden): the places measured as it began are no longer the tabs'.
  // They are measured again, as laid out: side by side from the row's
  // start, each as wide as it is drawn, which a drag's translateX, or its
  // transition, doesn't change. The dragged tab stays where it is drawn,
  // under the pointer.
  useLayoutEffect(() => {
    const pressed = press.current;
    const before = pressed?.slots;
    if (!pressed || !before) return;
    const tabs = [...pressed.bar.querySelectorAll<HTMLElement>(".tab")];
    // A tab opened, closed or moved: the drag ends (above).
    if (tabs.length !== before.length || tabs[pressed.from] !== pressed.tab)
      return;
    let left = before[0].left;
    const slots = tabs.map((tab) => {
      const slot = { left, width: tab.getBoundingClientRect().width };
      left += slot.width;
      return slot;
    });
    pressed.startX += slots[pressed.from].left - before[pressed.from].left;
    pressed.slots = slots;
    follow(pressed);
  }, [sizes, follow]);

  /** The press has moved far enough: it is a drag from here. */
  const start = (pressed: Press) => {
    const { bar: row, tab } = pressed;
    const origin = row.getBoundingClientRect().left - row.scrollLeft;
    const tabs = [...row.querySelectorAll<HTMLElement>(".tab")];
    pressed.from = tabs.indexOf(tab);
    if (pressed.from === -1) return;
    pressed.slots = tabs.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left - origin, width: rect.width };
    });
    // So the drag goes on outside the bar, and outside the window.
    try {
      tab.setPointerCapture(pressed.pointerId);
    } catch {
      // The pointer has gone: its pointerup or pointercancel ends the drag.
    }
    const scroll = () => {
      const rect = row.getBoundingClientRect();
      const before = row.scrollLeft;
      if (pressed.x < rect.left + SCROLL_EDGE) row.scrollLeft -= SCROLL_STEP;
      else if (pressed.x > rect.right - SCROLL_EDGE)
        row.scrollLeft += SCROLL_STEP;
      if (row.scrollLeft !== before) follow(pressed);
      pressed.frame = requestAnimationFrame(scroll);
    };
    pressed.frame = requestAnimationFrame(scroll);
  };

  const onPointerDown = (key: number, e: ReactPointerEvent<HTMLElement>) => {
    const row = bar.current;
    // The main button only, and not on the close button. Nor with Ctrl on
    // macOS, where that is a right-click, which opens the tab's menu.
    if (e.button !== 0 || !e.isPrimary || press.current || !row) return;
    if (MAC && e.ctrlKey) return;
    if ((e.target as Element).closest(".tab-close")) return;
    const pointerId = e.pointerId;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pressed.x = e.clientX;
      if (!pressed.slots) {
        if (Math.abs(pressed.x - pressed.startX) < DRAG_START) return;
        start(pressed);
      }
      follow(pressed);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(true, { x: e.clientX, y: e.clientY });
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) finish(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !pressed.slots) return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    const blur = () => finish(false);
    const pressed: Press = {
      key,
      pointerId,
      tab: e.currentTarget,
      onButton: (e.target as Element).closest('[role="tab"]') !== null,
      bar: row,
      startX: e.clientX,
      startScroll: row.scrollLeft,
      x: e.clientX,
      slots: null,
      from: -1,
      to: -1,
      frame: 0,
      stop: () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", escape, true);
        window.removeEventListener("blur", blur);
      },
    };
    press.current = pressed;
    // On the window: until it is a drag, the pointer isn't captured, so the
    // click of a plain press still reaches the tab's button.
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
  };

  return { drag, onPointerDown };
}

/**
 * How far the tab at place `at` is drawn from its own place during `drag`:
 * the dragged tab by the drag, and each tab between its old place and its
 * new one by its width, out of its way.
 */
function shift(drag: Drag | null, at: number): CSSProperties | undefined {
  if (!drag) return undefined;
  let x = 0;
  if (at === drag.from) x = drag.dx;
  else if (drag.from < at && at <= drag.to) x = -drag.width;
  else if (drag.to <= at && at < drag.from) x = drag.width;
  return x === 0 ? undefined : { transform: `translateX(${x}px)` };
}

/** What each kind of marker says, as its tooltip and its accessible name. */
const DISK_LABELS = {
  changed: "changed on disk",
  gone: "moved or deleted",
} as const;

/**
 * The marker for a tab whose file has `changed` on disk, or has `gone`: a
 * filled diamond, or a ring struck through, in the theme's colour for each,
 * in the file icon's place.
 * The tooltip says what it means, and so does its accessible name, read
 * after the tab's name. (MarkText's tab bar, packages/desktop tabs.vue,
 * MIT, f3b15b9, has no such marker: a file deleted on disk shows only as
 * unsaved there.)
 */
function DiskMarker({ disk }: { disk: keyof typeof DISK_LABELS }) {
  const label = DISK_LABELS[disk];
  return (
    <span
      className="tab-disk"
      data-disk={disk}
      role="img"
      aria-label={label}
      title={label[0].toUpperCase() + label.slice(1)}
    >
      <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
        {disk === "changed" ? (
          <path d="M5 0.6 9.4 5 5 9.4 0.6 5Z" />
        ) : (
          <>
            <circle cx="5" cy="5" r="3.9" />
            <path d="M2.2 7.8 7.8 2.2" />
          </>
        )}
      </svg>
    </span>
  );
}

export function TabBar({ controller }: { controller: DocumentController }) {
  const { tabs } = useDocumentState(controller);
  const { marked } = useUpdates();
  const settingsTip = toolTip("Settings", { key: "," });
  const bar = useRef<HTMLDivElement>(null);
  const hints = folderHints(tabs);
  const activeKey = tabs.find((tab) => tab.active)?.key;
  const order = tabs.map((tab) => tab.key).join(",");
  // What decides where the tabs are: their order, names and folders. Not
  // their markers, which take no width.
  const layout = tabs
    .map((tab) => `${tab.key}:${tab.name}:${hints.get(tab.key) ?? ""}`)
    .join("\n");

  const drop = useCallback(
    (key: number, to: number) => controller.moveTab(key, to),
    [controller],
  );
  // Pressing a tab took the focus from the editor, and a drag's click is
  // swallowed, so nothing gave it back: the active tab's editor takes it,
  // as after a click on a tab.
  const settled = useCallback(() => controller.focusEditor(), [controller]);
  // A press on a tab let go on it shows it and focuses its editor.
  const release = useCallback((key: number) => controller.activate(key), [controller]);
  const { drag, onPointerDown } = useTabDrag(
    bar,
    order,
    layout,
    drop,
    settled,
    release,
  );
  const tabMenu = useTabMenu(controller, bar);

  /** Scroll the bar just far enough to show the whole active tab. */
  const reveal = useCallback(() => {
    const row = bar.current;
    const place = row && activePlace(row);
    if (!row || !place) return;
    const by = toShow(row, place);
    if (by !== 0) row.scrollLeft += by;
  }, []);
  const dragging = drag !== null;
  // The tabs changed, or which is active (its close button shows), or a
  // drag ended: the active tab is brought into view.
  useLayoutEffect(() => {
    if (!dragging) reveal();
  }, [reveal, activeKey, layout, dragging]);
  const shown = tabs.length > 0;
  useEffect(() => {
    const row = bar.current;
    if (!shown || !row) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [reveal, shown]);

  // A middle-click closes the tab pressed, if it is let go on it too.
  const middle = useRef<number | null>(null);
  /** Stop waiting for the middle button, pressed in the bar, to come up. */
  const middleUp = useRef<(() => void) | null>(null);
  useEffect(() => () => middleUp.current?.(), []);

  /**
   * The middle button pressed anywhere in the bar does nothing of the
   * browser's own. Going down, that is scrolling by moving the mouse
   * (Windows), and taking the focus from the editor. Coming up, on Linux,
   * it is pasting the selection at the caret of whatever has the focus,
   * which is still the editor: a middle-click that closes a tab would put
   * text in the document showing. So the button's mouseup is cancelled
   * wherever it comes up, and with it any paste that reaches the page
   * before the press is over.
   */
  const onMiddleDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 1) return;
    e.preventDefault();
    middleUp.current?.();
    const paste = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const stop = () => {
      window.removeEventListener("mouseup", up, true);
      window.removeEventListener("paste", paste, true);
      middleUp.current = null;
    };
    const up = (e: MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      window.removeEventListener("mouseup", up, true);
      // The paste, if one is on its way, comes with this mouseup.
      setTimeout(() => {
        if (middleUp.current === stop) stop();
      }, 0);
    };
    middleUp.current = stop;
    window.addEventListener("mouseup", up, true);
    window.addEventListener("paste", paste, true);
  };

  /**
   * The arrow keys, Home and End move the focus between the tabs, and
   * Shift+F10 or the Menu key opens the menu of `key`'s tab, the one with
   * the focus, below it.
   */
  const onKeyDown = (key: number, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isMenuKey(e.nativeEvent)) {
      e.preventDefault();
      const tab = e.currentTarget.closest(".tab");
      if (tab) tabMenu.open(key, belowTab(tab));
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const all = [
      ...(bar.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []),
    ];
    const at = all.indexOf(e.currentTarget);
    if (at === -1) return;
    let to: number;
    if (e.key === "ArrowRight") to = (at + 1) % all.length;
    else if (e.key === "ArrowLeft") to = (at - 1 + all.length) % all.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = all.length - 1;
    else return;
    e.preventDefault();
    all[to].focus();
  };

  return (
    <div className="tab-strip">
      {shown && (
        <div
          ref={bar}
          className="tab-bar"
          role="tablist"
          aria-label="Open files"
          data-dragging={dragging}
          onMouseDown={onMiddleDown}
          onWheel={(e) => {
            // A wheel that only turns one way scrolls the bar sideways.
            if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((tab, at) => {
            const hint = hints.get(tab.key);
            return (
              <div
                key={tab.key}
                className="tab"
                role="presentation"
                data-active={tab.active}
                data-modified={tab.modified}
                data-disk={tab.disk}
                data-dragged={drag?.key === tab.key}
                style={shift(drag, at)}
                onPointerDown={(e) => onPointerDown(tab.key, e)}
                onMouseDown={(e) => {
                  if (e.button === 1) middle.current = tab.key;
                  // The focus stays where it was, for the menu to give
                  // back, and nothing is selected.
                  if (e.button === 2) e.preventDefault();
                }}
                onContextMenu={(e) => tabMenu.onContextMenu(tab.key, e)}
                onMouseUp={(e) => {
                  if (e.button !== 1) return;
                  const pressed = middle.current;
                  middle.current = null;
                  if (pressed === tab.key) void controller.closeTab(tab.key);
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.active}
                  tabIndex={tab.active ? 0 : -1}
                  title={tab.path ?? tab.name}
                  // From the keyboard (Enter or Space: a click no pointer
                  // made), the focus stays on the tab. A press let go on the
                  // tab has shown it already (`release`), and its click goes
                  // nowhere.
                  onClick={(e) => {
                    // A right-click, on macOS: the tab's menu.
                    if (MAC && e.ctrlKey) return;
                    if (e.detail === 0) controller.show(tab.key);
                    else controller.activate(tab.key);
                  }}
                  onKeyDown={(e) => onKeyDown(tab.key, e)}
                >
                  <span className="tab-name">{tab.name}</span>
                  {hint !== undefined && <span className="tab-folder">{hint}</span>}
                  {/*
                    Drawn before the name (src/index.css), and read after
                    it: the name, the folder, then the marker and the dot.
                  */}
                  <span className="tab-icon">
                    {tab.disk === undefined ? <Icon name="file" /> : <DiskMarker disk={tab.disk} />}
                  </span>
                  {tab.modified && (
                    <span className="tab-modified" role="img" aria-label="unsaved" />
                  )}
                </button>
                <button
                  type="button"
                  className="tab-close"
                  // Out of the Tab order, which has one stop for the bar.
                  // Ctrl+W closes the active tab.
                  tabIndex={-1}
                  aria-label={`Close ${tab.name}${hint === undefined ? "" : ` in ${hint}`}`}
                  title="Close"
                  onClick={() => void controller.closeTab(tab.key)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {/* Outside the bar, which scrolls: fixed in the window. */}
      {tabMenu.menu}
      <button
        type="button"
        className="strip-button tab-new"
        aria-label="New tab"
        {...toolTip("New tab", { key: "N" })}
        onClick={() => void controller.newDocument()}
      >
        <Icon name="plus" />
      </button>
      <span className="strip-space" />
      <ExportMenu controller={controller} />
      {/*
        Settings, which opens the settings screen (src/Settings.tsx).
        It has a marker, a dot at its corner, once a
        check has found a newer version (src/update.ts), until the app
        closes: "update available" is in its accessible name and its
        tooltip then. The dot is drawn over the button, so the row's layout
        is the same with it or without.
      */}
      <button
        type="button"
        className="strip-button settings-button"
        aria-haspopup="dialog"
        aria-label={marked ? "Settings, update available" : "Settings"}
        {...settingsTip}
        title={marked ? `${settingsTip.title}: update available` : settingsTip.title}
        onClick={() => settingsScreen.open()}
      >
        <Icon name="settings" />
        {marked && <span className="update-marker" aria-hidden="true" />}
      </button>
    </div>
  );
}
