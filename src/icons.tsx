import type { LucideIcon } from "lucide-react";
import Check from "lucide-react/icons/check";
import ChevronDown from "lucide-react/icons/chevron-down";
import ChevronRight from "lucide-react/icons/chevron-right";
import Code from "lucide-react/icons/code";
import Download from "lucide-react/icons/download";
import FileText from "lucide-react/icons/file-text";
import FolderOpen from "lucide-react/icons/folder-open";
import Italic from "lucide-react/icons/italic";
import LetterB from "lucide-react/icons/letter-b";
import LetterH from "lucide-react/icons/letter-h";
import Link from "lucide-react/icons/link";
import List from "lucide-react/icons/list";
import ListChecks from "lucide-react/icons/list-checks";
import ListOrdered from "lucide-react/icons/list-ordered";
import Menu from "lucide-react/icons/menu";
import Minus from "lucide-react/icons/minus";
import Monitor from "lucide-react/icons/monitor";
import Moon from "lucide-react/icons/moon";
import Plus from "lucide-react/icons/plus";
import Quote from "lucide-react/icons/quote";
import RefreshCw from "lucide-react/icons/refresh-cw";
import SlidersHorizontal from "lucide-react/icons/sliders-horizontal";
import Strikethrough from "lucide-react/icons/strikethrough";
import Sun from "lucide-react/icons/sun";
import Type from "lucide-react/icons/type";
import X from "lucide-react/icons/x";

// The app's icons:
// Lucide's (lucide-react, ISC), drawn as inline SVG in the colour of the
// text around them (`stroke="currentColor"`), so each theme's colour is
// theirs, and no icon font is loaded. The formatting toolbar uses them
// (src/FormatBar.tsx), and so do the tab strip (src/TabBar.tsx: a tab's
// file icon and close button, New tab, Export and Settings, the last two
// once the toolbar's), the menus (src/MenuBar.tsx), the settings screen
// (src/Settings.tsx), and the window with no file open (src/StartPage.tsx).
//
// Each icon is imported from its own module, `lucide-react/icons/<name>`,
// not from the package's index of all of them: the build then holds only
// these, and the dev server prepares only these.
//
// Why the package, not the icons' paths copied in: the licence notice
// then comes from the package itself (THIRD-PARTY-NOTICES.txt, `pnpm
// notices`), a copied path can't drift from Lucide's, and the next icon
// is one import. The package has no dependencies of its own; it adds a
// small component that turns an icon's list of paths into an <svg>.

const ICONS = {
  // The formatting toolbar's: the Heading menu's H, and a task list's two
  // ticked lines.
  heading: LetterH,
  bold: LetterB,
  check: Check,
  chevronDown: ChevronDown,
  code: Code,
  italic: Italic,
  link: Link,
  bulletList: List,
  numberedList: ListOrdered,
  taskList: ListChecks,
  quote: Quote,
  strikethrough: Strikethrough,
  // The tab strip's (once the toolbar's).
  export: Download,
  settings: SlidersHorizontal,
  // A tab's close button, and the settings screen's.
  close: X,
  // The settings screen's: its categories (Appearance, Editor, and Updates;
  // PDF export's is `export`), the theme's choices (System, and Light with
  // Appearance's sun), and the text size's steps (`minus`, and `plus`,
  // which is New tab's too).
  sun: Sun,
  type: Type,
  refresh: RefreshCw,
  monitor: Monitor,
  moon: Moon,
  minus: Minus,
  plus: Plus,
  // A tab's file, a submenu's chevron, and the menus folded
  // into one button in a narrow window.
  file: FileText,
  chevronRight: ChevronRight,
  menu: Menu,
  // Open… in the window with no file open (src/StartPage.tsx),
  // whose New tab is `plus`.
  open: FolderOpen,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/**
 * Icon `name`, `size` pixels square (16 by default), for a control whose
 * text or label names it: the icon is hidden from assistive technology
 * (`aria-hidden`, which Lucide adds to an icon given no label of its own).
 */
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Drawn = ICONS[name];
  return <Drawn size={size} className="icon" focusable="false" />;
}
