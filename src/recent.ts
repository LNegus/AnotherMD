import { call } from "./ipc.ts";
import { type Loaded, loaded, type Opened } from "./files.ts";

/**
 * The recent files: the three Rust commands in
 * src-tauri/src/recent.rs. Rust keeps the list, the last 10 files opened or
 * saved, and records each open and save itself. The webview names an entry
 * by the path Rust gave it, and Rust opens it only if its own list has it.
 */

/** An entry of the recent files, as Rust gives it. */
export interface RecentFile {
  /** The file's path, for the tooltip, and what `openRecent` takes back. */
  path: string;
  /** Its name, which the menu lists. */
  name: string;
  /** The folder it is in, which tells two files of the same name apart. */
  folder: string;
  /**
   * That folder as the window with no file open shows it
   * (src/StartPage.tsx): from the home folder (`Documents\trips`) when it
   * is inside it, the home folder's own name when it is the home folder,
   * and in full anywhere else.
   */
  fromHome: string;
}

/** The recent files, most recent first. */
export function recentFiles(): Promise<RecentFile[]> {
  return call<RecentFile[]>("recent_files");
}

/**
 * Open the recent file `path`, as `recentFiles` gave it: a new document, or
 * the one that has it open already. Rejects, opening nothing, if the list
 * doesn't have it, or if its file is gone, which takes it off the list,
 * with Rust's message saying so.
 */
export async function openRecent(path: string): Promise<Loaded> {
  return loaded(await call<Opened>("open_recent", { path }));
}

/** Empty the recent files. */
export function clearRecentFiles(): Promise<void> {
  return call<void>("clear_recent_files");
}
