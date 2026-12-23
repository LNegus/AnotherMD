import type { TabState } from "./document.ts";

/**
 * The notice above the editor that says a tab's file has changed on disk,
 * or gone. It's a bar, not a dialog, so typing goes on while it shows.
 * src/document.ts shows it for the active tab only: one whose file changed
 * while it had unsaved changes, one whose file was moved or deleted, and
 * one whose reload by itself failed. A tab with no unsaved changes whose
 * file changed reloads by itself, and has no notice.
 *
 * The notice is given its file's name, the kind of change, whether the tab
 * has unsaved changes, and the actions to offer, which src/document.ts
 * decides; each button calls `onAction` with its action. Given another
 * notice, the one bar changes in place, never a second.
 *
 * Its message is a live region (`role="alert"`), so a screen reader
 * announces it when it appears and when it changes. Its buttons are in the
 * Tab order and work with Enter and Space, as any button does. Its text
 * wraps, and the bar scrolls past 40% of the window's height, so a long
 * file name never pushes the editor off screen. It has no shortcut.
 *
 * Reuse check (2026-11-13): MarkText's packages/desktop (MIT, f3b15b9)
 * shows the same kind of bar above a tab's editor
 * (src/renderer/src/components/editorWithTabs/notifications.vue), one per
 * tab for a file change, replaced by the next. It's a Vue component, with
 * no live region and its text cut off past 100 pixels, so this is written
 * here; its messages are this app's own.
 */

/** What a notice's buttons do (`FileNoticeState.actions`). */
export type FileAction = "reload" | "keep" | "saveAs";

/** Each action's button. */
export const ACTION_LABELS: Readonly<Record<FileAction, string>> = {
  reload: "Reload",
  keep: "Keep this text",
  saveAs: "Save As…",
};

/** What a notice says, and offers. */
export interface FileNoticeState {
  /** The tab's file's name. */
  readonly name: string;
  /** What happened to the file: `changed`, or `gone` (moved or deleted). */
  readonly disk: NonNullable<TabState["disk"]>;
  /** Whether the tab has unsaved changes. */
  readonly modified: boolean;
  /** The buttons to show, in order. */
  readonly actions: readonly FileAction[];
}

/** What notice `notice` says. */
export function noticeMessage({ name, disk, modified }: FileNoticeState): string {
  if (disk === "gone")
    return `${name} was moved or deleted. Its text is only in this tab now.`;
  return modified
    ? `${name} has changed on disk, and this tab has unsaved changes.`
    : `${name} has changed on disk.`;
}

/**
 * The active tab's notice, if it has one; with `notice` null, nothing is
 * drawn.
 */
export function FileNotice({
  notice,
  onAction,
}: {
  notice: FileNoticeState | null;
  onAction: (action: FileAction) => void;
}) {
  if (!notice) return null;
  return (
    <div
      className="file-notice"
      data-disk={notice.disk}
      data-modified={notice.modified}
    >
      <p className="file-notice-message" role="alert">
        {noticeMessage(notice)}
      </p>
      {notice.actions.length > 0 && (
        <div className="file-notice-actions">
          {notice.actions.map((action) => (
            <button
              key={action}
              type="button"
              data-action={action}
              onClick={() => onAction(action)}
            >
              {ACTION_LABELS[action]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
