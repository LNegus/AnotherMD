// Telling apart tabs whose files have the same name: each
// shows its folder after the name, `notes.md  work` and `notes.md  play`.
// Untitled tabs are told apart by their numbers instead (src/document.ts).

/** What `folderHints()` needs of a tab. */
interface Named {
  readonly key: number;
  readonly name: string;
  /** Its file, as Rust gave its path; null while untitled. */
  readonly path: string | null;
}

/** `path`'s folder, as its parts, outermost first, and as written. */
function folderOf(path: string) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const folder = path.slice(0, Math.max(cut, 0));
  const separator = cut >= 0 ? path[cut] : "/";
  const parts = folder.split(/[\\/]/).filter(Boolean);
  // A file at the root shows the root itself, `/` or `C:\`.
  const root = folder === "" || /^[A-Za-z]:$/.test(folder);
  return { parts, whole: root ? path.slice(0, cut + 1) : folder, separator };
}

/**
 * The folder to show after the name of each tab whose name another tab
 * has too, by tab key. It is as few of the folders nearest the file as tell
 * it apart from the others of its name: `work` and `play` for
 * `/me/work/notes.md` and `/me/play/notes.md`, and `a/drafts` and
 * `b/drafts` for `/me/a/drafts/notes.md` and `/me/b/drafts/notes.md`. If
 * that takes them all, it is the folder's whole path, `/work` for
 * `/work/notes.md`. A tab whose name no other has gets none.
 * Paths are compared as text, as Rust gave them.
 */
export function folderHints(tabs: readonly Named[]): Map<number, string> {
  const sameName = new Map<string, { key: number; path: string }[]>();
  for (const { key, name, path } of tabs) {
    if (path === null) continue;
    const group = sameName.get(name);
    if (group) group.push({ key, path });
    else sameName.set(name, [{ key, path }]);
  }
  const hints = new Map<number, string>();
  for (const group of sameName.values()) {
    if (group.length < 2) continue;
    const folders = group.map(({ path }) => folderOf(path));
    // The last `count` folders, which is all of them once `count` passes
    // how many there are.
    const tail = (parts: readonly string[], count: number) =>
      parts.slice(-count).join("/");
    group.forEach(({ key }, at) => {
      const own = folders[at];
      let count = 1;
      while (
        count < own.parts.length &&
        folders.some(
          (other, i) =>
            i !== at && tail(other.parts, count) === tail(own.parts, count),
        )
      )
        count += 1;
      hints.set(
        key,
        count < own.parts.length
          ? own.parts.slice(-count).join(own.separator)
          : own.whole,
      );
    });
  }
  return hints;
}

/**
 * `path` as its file's name and its folder's whole path, as written: the
 * folder is the root itself, `/` or `C:\`, for a file at the root. For a
 * question about a file (src/Prompt.tsx), which shows the name first and
 * the folder after it.
 */
export function nameAndFolder(path: string): { name: string; folder: string } {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { name: path.slice(cut + 1), folder: folderOf(path).whole };
}
