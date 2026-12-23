import { type Ref, useEffect, useId, useState } from "react";
import { type DocumentController, useDocumentState } from "./document.ts";
import type { Host } from "./host.ts";
import { Icon, type IconName } from "./icons.tsx";
import { type Key, keyName, keyShortcuts } from "./keyNames.ts";
import { type RecentFile, recentFiles } from "./recent.ts";

// The window with no file open: in the middle of the room under the tab
// strip, a column 340 pixels wide with `No file open` in the muted colour,
// then two actions, New tab and Open…, each with its Lucide icon in the
// accent and its key at the right, which run what File's New tab and Open…
// run (src/AppMenus.tsx); then, if there are any, up to five of the recent
// files, newest first, which open as File > Open recent's do. Around it, as
// before: the title row says AnotherMD, the tab strip has only New tab,
// Export (disabled) and Settings, and there is no formatting toolbar and no
// status bar, as each acts on a file.
//
// It shows whenever no tab is open: at the start, once the start has
// opened whatever it opens (src/App.tsx, `ready`), so a start with files
// to open never shows it on the way; and when the last tab closes. Then,
// if the focus was in the text, it moves to New tab (`focusWasInTabs()`).
//
// The recent files are Rust's list (src/recent.ts), asked for each time
// the page shows, and again each time the status line says something,
// since what changes the list while it shows says so: Clear recent
// files, and a file that has gone, which Rust takes off the list as it
// refuses to open it, and the status line names, as it does for Open
// recent. Each row is the file's name, then its folder from the home
// folder (`Documents\trips`, Rust's `fromHome`) in the muted colour, cut
// in the middle when it is too long (`Folder`), and the file's whole path
// in its tooltip.
//
// Reuse check: VS Code's Welcome page has the same parts (Start, then
// Recent, with the folder after each name), but it is VS Code's own
// workbench code, not a component; MarkText's packages/desktop shows a
// blank window with no tab, and @codemirror/* has nothing for it. So it
// is written here.

/** How many of the recent files the page lists. */
export const START_RECENT = 5;

const NEW_TAB: Key = { key: "N" };
const OPEN: Key = { key: "O" };

/** The recent files as asked for: not yet, Rust's list, or why not. */
type Listing = null | { files: readonly RecentFile[] } | { error: string };

/**
 * The page, while no tab is open, once `ready`; before then, the room it
 * takes, empty. `newTab` is given its New tab button. In a browser
 * without Tauri (`host`), only what it says.
 */
export function StartPage({
  controller,
  host,
  ready,
  newTab,
}: {
  controller: DocumentController;
  host: Host;
  ready: boolean;
  newTab: Ref<HTMLButtonElement>;
}) {
  const heading = useId();
  return (
    <section className="start-page" aria-labelledby={ready ? heading : undefined}>
      {ready && (
        <div className="start-column">
          <h2 id={heading} className="start-heading">
            No file open
          </h2>
          {host === "tauri" ? (
            <>
              <Action
                ref={newTab}
                icon="plus"
                label="New tab"
                shortcut={NEW_TAB}
                run={() => controller.newDocument()}
              />
              <Action
                icon="open"
                label="Open…"
                shortcut={OPEN}
                run={() => controller.open()}
              />
              <Recent controller={controller} />
            </>
          ) : (
            <p className="hint">
              Running in a browser without Tauri, so file access is unavailable.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** One of the two actions: its icon, its name, and its key at the right. */
function Action({
  ref,
  icon,
  label,
  shortcut,
  run,
}: {
  ref?: Ref<HTMLButtonElement>;
  icon: IconName;
  label: string;
  shortcut: Key;
  run: () => Promise<void>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="start-action"
      aria-keyshortcuts={keyShortcuts(shortcut)}
      onClick={() => void run()}
    >
      <Icon name={icon} />
      {label}
      {/* Its key is `aria-keyshortcuts`, so not in its name too. */}
      <span className="start-key" aria-hidden="true">
        {keyName(shortcut)}
      </span>
    </button>
  );
}

/**
 * The newest START_RECENT of the recent files under `Recent`, once Rust
 * has given them; with none, nothing, not even the heading. Each opens
 * as File > Open recent's does.
 */
function Recent({ controller }: { controller: DocumentController }) {
  const listing = useRecentFiles(controller);
  const heading = useId();
  if (listing === null || ("files" in listing && listing.files.length === 0)) return null;
  return (
    <>
      <h3 id={heading} className="start-recent-heading">
        Recent
      </h3>
      {"error" in listing ? (
        <p className="start-recent-error">Couldn't get the recent files: {listing.error}</p>
      ) : (
        <ul className="start-recent" aria-labelledby={heading}>
          {listing.files.slice(0, START_RECENT).map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="start-file"
                aria-label={`${file.name}, in ${file.fromHome}`}
                title={file.path}
                onClick={() => void controller.openRecent(file.path)}
              >
                <span className="start-file-name">{file.name}</span>
                <Folder folder={file.fromHome} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * Rust's recent files, asked for as the page shows, and again each time
 * the status line says something (see the top). A list asked for before
 * another is dropped if it comes after it; until the next comes, the
 * last stays.
 */
function useRecentFiles(controller: DocumentController): Listing {
  const { statusSaid } = useDocumentState(controller);
  const [listing, setListing] = useState<Listing>(null);
  useEffect(() => {
    let current = true;
    recentFiles().then(
      (files) => current && setListing({ files }),
      (error: unknown) => current && setListing({ error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [statusSaid]);
  return listing;
}

/**
 * `folder` in the room its row leaves it, cut in the middle if it needs
 * to be: its last part (`\trips`) is kept whole, up to most of the room,
 * and what comes before it gives way first, with an ellipsis where it is
 * cut (src/index.css, `.start-folder`). A folder of one part is cut at
 * its end. Only how it is drawn: its text is all there, for the screen
 * reader and the row's name.
 */
function Folder({ folder }: { folder: string }) {
  const at = Math.max(folder.lastIndexOf("\\"), folder.lastIndexOf("/"));
  return (
    <span className="start-folder">
      {at > 0 && <span className="start-folder-start">{folder.slice(0, at)}</span>}
      <span className="start-folder-end">{at > 0 ? folder.slice(at) : folder}</span>
    </span>
  );
}

/**
 * Whether the focus went with the last tab, as it closed: it is in the
 * tabs' editors, hidden now, or nowhere, as when the text, the tab or its
 * close button that had it has gone. Then it moves to New tab (src/App.tsx).
 * Not when it is anywhere else, such as on Settings or in a question.
 */
export function focusWasInTabs(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest(".editors") !== null;
}
