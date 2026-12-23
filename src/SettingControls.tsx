import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon, type IconName } from "./icons.tsx";
import {
  DEFAULT_TEXT_SIZE,
  resetTextSize,
  type SettingName,
  type Settings,
  setSetting,
  stepTextSize,
  TEXT_SIZES,
  useSetting,
} from "./settings.ts";

// The settings screen's rows and controls (src/Settings.tsx): a row per
// setting, its name, a line of help under it and its control at the right.
// Each control applies a change at once and keeps it (src/settings.ts).
//
// None is a native <select>: Playwright's WebKit 27.2 still reports a CSP
// violation (`style-src-attr`) for every <select> it creates under the
// desktop CSP, where Chromium reports none (checked again for these controls
// with a probe page served with that policy), and Tauri's WebKit on macOS and
// Linux probably does the same. So the drop-down is a button and a list
// of its own (`DropDown`), as the toolbar's Recent menu is.

/**
 * The last press that closed a drop-down's list. It does nothing else, as
 * a press outside a native drop-down's list doesn't: a press on the shade
 * around the screen closes the list and leaves the screen open
 * (src/Settings.tsx).
 */
let closingPress: Event | null = null;
export const closedAList = (e: Event) => e === closingPress;

/** What names a row's control, and what describes it: its name, and its help. */
export interface Labels {
  name: string;
  help: string | undefined;
}

/**
 * A setting's row: its name, its help under it if it has any, and its
 * control at the right, which `control` draws, named by the row's name and
 * described by its help. In a narrow screen the control goes under them.
 */
export function Row({
  name,
  help,
  control,
}: {
  name: string;
  help?: string;
  control?: (labels: Labels) => ReactNode;
}) {
  const nameId = useId();
  const helpId = useId();
  return (
    <div className="setting-row">
      <div className="setting-text">
        <div className="setting-name" id={nameId}>
          {name}
        </div>
        {help && (
          <p className="setting-help" id={helpId}>
            {help}
          </p>
        )}
      </div>
      {control?.({ name: nameId, help: help ? helpId : undefined })}
    </div>
  );
}

/** The settings chosen from a list: those that are text. */
type ChoiceName = {
  [K in SettingName]: Settings[K] extends string ? K : never;
}[SettingName];

/** Each value of a choice, what it says, and the icon before it, if any. */
type Options<K extends ChoiceName> = readonly (readonly [Settings[K], string, IconName?])[];

/**
 * A choice of a few, as joined buttons (the theme, and a PDF's page
 * size): one radio group, a radio button for each, the chosen one raised.
 * As native radio buttons are, it is one stop for Tab, at the chosen one,
 * and the arrow keys move the choice, round from the last to the first.
 */
export function Segments<K extends ChoiceName>({
  name,
  options,
  labels,
}: {
  name: K;
  options: Options<K>;
  labels: Labels;
}) {
  const chosen = useSetting(name);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const choose = (index: number) => {
    const at = (index + options.length) % options.length;
    buttons.current[at]?.focus();
    setSetting(name, options[at][0]);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const at = options.findIndex(([value]) => value === chosen);
    if (e.key === "ArrowRight" || e.key === "ArrowDown") choose(at + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") choose(at - 1);
    else return;
    e.preventDefault();
  };
  return (
    <div
      className="setting-segments"
      role="radiogroup"
      aria-labelledby={labels.name}
      aria-describedby={labels.help}
      onKeyDown={onKeyDown}
    >
      {options.map(([value, text, icon], index) => (
        <button
          key={value}
          ref={(button) => {
            buttons.current[index] = button;
          }}
          type="button"
          role="radio"
          aria-checked={chosen === value}
          tabIndex={chosen === value ? 0 : -1}
          onClick={() => choose(index)}
        >
          {icon && <Icon name={icon} size={14} />}
          {text}
        </button>
      ))}
    </div>
  );
}

/** The settings that are on or off. */
export type SwitchName = {
  [K in SettingName]: Settings[K] extends boolean ? K : never;
}[SettingName];

/**
 * A setting that is on or off: Off and On, joined, in the joined buttons'
 * shape, the one that holds raised. To assistive
 * technology it is one switch, named by its row, and a click anywhere on
 * it, Space or Enter flips it. The two words are drawn for the eye only.
 */
export function Switch({
  name,
  labels,
  disabled = false,
}: {
  name: SwitchName;
  labels: Labels;
  disabled?: boolean;
}) {
  const on = useSetting(name);
  return (
    <button
      type="button"
      className="setting-switch"
      role="switch"
      aria-checked={on}
      aria-labelledby={labels.name}
      aria-describedby={labels.help}
      disabled={disabled}
      onClick={() => setSetting(name, !on)}
    >
      <span aria-hidden="true">Off</span>
      <span aria-hidden="true">On</span>
    </button>
  );
}

/**
 * The editor's text size: Smaller (−), the size, and Larger (+), one step
 * along the list of sizes each (src/settings.ts, TEXT_SIZES), disabled at
 * its ends; and Reset, back to the default, before them and only while
 * the size isn't the default, so the steps don't move under the pointer
 * as it comes and goes.
 *
 * A button that disables or removes itself would leave the focus where no
 * key reaches it, so the focus then moves to the first step that works:
 * from Larger at the largest size to Smaller, from Smaller at the smallest
 * to Larger, and from Reset to Smaller.
 */
export function TextSize({ labels }: { labels: Labels }) {
  const size = useSetting("textSize");
  const group = useRef<HTMLDivElement>(null);
  // The button last pressed, until the size it set has been drawn.
  const pressed = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const button = pressed.current;
    pressed.current = null;
    if (button && (button.disabled || !button.isConnected))
      group.current?.querySelector<HTMLButtonElement>(".setting-steps button:enabled")?.focus();
  }, [size]);
  return (
    <div
      ref={group}
      className="setting-size"
      role="group"
      aria-labelledby={labels.name}
      aria-describedby={labels.help}
    >
      {size !== DEFAULT_TEXT_SIZE && (
        <button
          type="button"
          className="setting-reset"
          onClick={(e) => {
            pressed.current = e.currentTarget;
            resetTextSize();
          }}
        >
          Reset
        </button>
      )}
      <div className="setting-steps">
        <button
          type="button"
          aria-label="Smaller"
          disabled={size === TEXT_SIZES[0]}
          onClick={(e) => {
            pressed.current = e.currentTarget;
            stepTextSize(-1);
          }}
        >
          <Icon name="minus" size={12} />
        </button>
        <output aria-live="polite">{size} px</output>
        <button
          type="button"
          aria-label="Larger"
          disabled={size === TEXT_SIZES[TEXT_SIZES.length - 1]}
          onClick={(e) => {
            pressed.current = e.currentTarget;
            stepTextSize(1);
          }}
        >
          <Icon name="plus" size={12} />
        </button>
      </div>
    </div>
  );
}

/**
 * A choice from a list (the line width, a PDF's margins), as a drop-down:
 * a button that shows the value, as wide as the widest, with a chevron,
 * and opens a list of the values, the chosen one ticked. WAI-ARIA's
 * select-only combobox: the focus stays on the button while the list is
 * open, and the option the keys are on is its active descendant.
 *
 * Closed: Enter, Space, Alt+Down and the arrow keys open it on the chosen
 * value, Home and End on the first and the last, and a letter on the next
 * value that starts with it. Open: the arrow keys, Home, End, Page Up,
 * Page Down and a letter move through it; Enter, Space, Alt+Up and Tab
 * choose the one they are on, and Escape closes it, choosing nothing,
 * without closing the screen. A click on a value chooses it; a click on
 * the button again, or anywhere else, the focus going elsewhere, the
 * screen scrolling or the window resizing closes it, choosing nothing.
 *
 * The list is fixed to the window, under the button, or over it where
 * there isn't room below, so the scrolling right side of the screen
 * doesn't cut it off.
 */
export function DropDown<K extends ChoiceName>({
  name,
  options,
  labels,
}: {
  name: K;
  options: Options<K>;
  labels: Labels;
}) {
  const chosen = useSetting(name);
  const chosenAt = Math.max(
    0,
    options.findIndex(([value]) => value === chosen),
  );
  // The option the keys or the pointer are on, while the list is open.
  const [active, setActive] = useState<number | null>(null);
  const open = active !== null;
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const last = options.length - 1;

  const choose = (index: number) => {
    setActive(null);
    setSetting(name, options[index][0]);
  };
  /** The next option after `from` whose text starts with `letter`. */
  const startingWith = (letter: string, from: number) => {
    for (let i = 1; i <= options.length; i += 1) {
      const at = (from + i) % options.length;
      if (options[at][1].toLowerCase().startsWith(letter.toLowerCase())) return at;
    }
    return from;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const letter = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (active === null) {
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) setActive(chosenAt);
      else if (e.key === "Home") setActive(0);
      else if (e.key === "End") setActive(last);
      else if (letter) setActive(startingWith(e.key, chosenAt));
      else return;
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        if (e.altKey) return;
        setActive(Math.min(active + 1, last));
        break;
      case "ArrowUp":
        if (e.altKey) choose(active);
        else setActive(Math.max(active - 1, 0));
        break;
      case "Home":
      case "PageUp":
        setActive(0);
        break;
      case "End":
      case "PageDown":
        setActive(last);
        break;
      case "Enter":
      case " ":
        choose(active);
        break;
      case "Tab":
        // Chosen, and the focus moves on as Tab moves it.
        choose(active);
        return;
      case "Escape":
        // The list closes, and the screen stays open: the dialog hears
        // of no Escape (src/Settings.tsx).
        setActive(null);
        e.stopPropagation();
        break;
      default:
        if (!letter) return;
        setActive(startingWith(e.key, active));
    }
    e.preventDefault();
  };

  // Placed against the button, in the window, before it is drawn: under
  // it, or over it if there is more room there, as wide as it at least,
  // and inside the window.
  useLayoutEffect(() => {
    const element = list.current;
    const from = button.current;
    if (!open || !element || !from) return;
    const MARGIN = 8;
    const GAP = 3;
    const box = from.getBoundingClientRect();
    element.style.minWidth = `${box.width}px`;
    element.style.maxHeight = "";
    const height = element.scrollHeight + element.offsetHeight - element.clientHeight;
    const below = window.innerHeight - box.bottom - GAP - MARGIN;
    const above = box.top - GAP - MARGIN;
    if (height <= below || below >= above) {
      element.style.top = `${box.bottom + GAP}px`;
      element.style.maxHeight = `${Math.max(below, 0)}px`;
    } else {
      element.style.top = `${box.top - GAP - Math.min(height, above)}px`;
      element.style.maxHeight = `${Math.max(above, 0)}px`;
    }
    const width = element.offsetWidth;
    element.style.left = `${Math.max(
      MARGIN,
      Math.min(box.left, window.innerWidth - MARGIN - width),
    )}px`;
  }, [open]);

  // The active option, kept in view in a list that scrolls.
  useLayoutEffect(() => {
    const element = list.current;
    if (active === null || !element) return;
    const option = element.querySelector<HTMLElement>(`[id="${optionId(active)}"]`);
    if (!option) return;
    if (option.offsetTop < element.scrollTop) element.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = option.offsetTop + option.offsetHeight - element.clientHeight;
  });

  // Anything else closes it, choosing nothing: a press outside the button
  // and the list, the focus going elsewhere, a scroll outside the list,
  // the window resizing.
  useEffect(() => {
    if (!open) return;
    const inside = (e: Event) =>
      e.target instanceof Node &&
      (button.current?.contains(e.target) || list.current?.contains(e.target));
    const elsewhere = (e: Event) => {
      if (inside(e)) return;
      if (e.type === "pointerdown") closingPress = e;
      setActive(null);
    };
    const away = () => setActive(null);
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("focusin", elsewhere);
    document.addEventListener("scroll", elsewhere, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("focusin", elsewhere);
      document.removeEventListener("scroll", elsewhere, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [open]);

  return (
    <div className="setting-select">
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={active === null ? undefined : optionId(active)}
        aria-labelledby={labels.name}
        aria-describedby={labels.help}
        // Enter and Space are the keys' (above): a click here is the pointer's.
        onClick={() => setActive(open ? null : chosenAt)}
        onKeyDown={onKeyDown}
      >
        <span className="setting-select-values">
          <span className="setting-select-value">{options[chosenAt][1]}</span>
          {/* Each value, drawn for no one but the width: as wide as the widest. */}
          {options.map(([value, text]) => (
            <span key={value} aria-hidden="true" data-width={text} />
          ))}
        </span>
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <div
          ref={list}
          className="setting-list"
          role="listbox"
          id={listId}
          aria-labelledby={labels.name}
          // A press on it keeps the focus on the button.
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map(([value, text], index) => (
            <div
              key={value}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              className={index === active ? "active" : undefined}
              onPointerMove={() => {
                if (index !== active) setActive(index);
              }}
              onClick={() => choose(index)}
            >
              {index === chosenAt && <Icon name="check" size={13} />}
              {text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
