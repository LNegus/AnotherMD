import { MAC } from "./shortcuts.ts";

// How a control names its key (the formatting toolbar, the tab strip and
// the menus): in its tooltip, `Bold (Ctrl+B)`, and in `aria-keyshortcuts`,
// with Cmd and Option on macOS. The keys themselves are src/shortcuts.ts's
// and the editor's (src/editor/format.ts); this only names them.

/** A key with Ctrl, or Cmd on macOS: and with these. */
export interface Key {
  key: string;
  shift?: true;
  alt?: true;
}

/** `key` as a person reads it: `Ctrl+Shift+7`, `Cmd+Option+1`. */
export const keyName = ({ key, shift, alt }: Key) =>
  [MAC ? "Cmd" : "Ctrl", alt && (MAC ? "Option" : "Alt"), shift && "Shift", key]
    .filter(Boolean)
    .join("+");

/** `key` as `aria-keyshortcuts` writes it: `Control+Shift+7`. */
export const keyShortcuts = ({ key, shift, alt }: Key) =>
  [MAC ? "Meta" : "Control", alt && "Alt", shift && "Shift", key]
    .filter(Boolean)
    .join("+");

/** A control's name with its key, if it has one: `Bold (Ctrl+B)`. */
export const named = (name: string, key?: Key) =>
  key ? `${name} (${keyName(key)})` : name;

/**
 * A button's tooltip, its name and key, `New tab (Ctrl+N)`, and the key
 * for assistive technology (the tab strip's, src/TabBar.tsx and
 * src/ExportMenu.tsx).
 */
export const toolTip = (name: string, key?: Key) => ({
  title: named(name, key),
  "aria-keyshortcuts": key && keyShortcuts(key),
});
