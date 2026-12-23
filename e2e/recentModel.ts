import type { Page } from "@playwright/test";

// A model of the recent-files commands (src-tauri/src/recent.rs), on top of
// e2e/rust.ts's model of the document commands, whose Tauri IPC it wraps:
// install that first. It keeps the list Rust does, most recent first, at
// most 10, with the same refusals and messages. As Rust does, it records
// the file of every open (`open_file`, `resolve_recovery`, `open_recent`,
// `open_passed`, `reopen_closed`), a file a document has open already
// included, and every write (`save_file`, `save_file_as`) the document
// model makes. The document model tells it of each as the command runs (its
// `recent`), as Rust records a file under the lock the command holds: an
// open whose reply is held is in the list already, below the files of the
// commands that ran after it, whichever answers first. Each entry's folder
// is written from HOME too, as Rust writes it from the user's home folder
// (`from_home`). The tabs `restore_session` brings back at start aren't
// opens by the user, and leave the list as it is (`open_from_session`).
// `open_recent` opens a listed file through the document model's
// `open_file`: a document that has it open, or else the file in that
// model's `files`; a listed file that neither has is gone, and drops out of
// the list. Paths are compared as text: the model has no symlinks or
// case-insensitive disks. The document model's `reject` refuses these
// commands too, and its `hold` holds their replies, a refusal included,
// until its `release()`: a call that fails late.

export interface RecentModel {
  /** The list, most recent first, as Rust keeps it. */
  paths: string[];
  /** Each `open_recent`, with its result: the path opened, or the refusal. */
  opens: { path: unknown; result: string }[];
  /** How many times the list was cleared. */
  clears: number;
}

declare global {
  interface Window {
    recentModel: RecentModel;
  }
}

type Invoke = (
  cmd: string,
  args: Record<string, unknown>,
  options?: unknown,
) => Promise<unknown>;
type Command = (args: Record<string, unknown>, options?: unknown) => Promise<unknown>;

/**
 * The home folder the model writes each folder from (recent.rs's
 * `from_home`), as Rust has the user's.
 */
export const HOME = "/Users/me";

/** Before the page loads, after `installRust`: the recent files, starting as `paths`. */
export async function installRecent(page: Page, paths: string[] = []) {
  await page.addInitScript(
    ({ paths, limit, home }) => {
      const recent: RecentModel = { paths, opens: [], clears: 0 };
      window.recentModel = recent;
      const internals = (
        window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }
      ).__TAURI_INTERNALS__;
      const documents = internals.invoke;
      // Recent::record, which open_path and write_document call: the
      // document model does as its opens and writes run.
      const record = (path: string) => {
        recent.paths = [path, ...recent.paths.filter((p) => p !== path)].slice(
          0,
          limit,
        );
      };
      window.rustModel.recent = record;
      // Tauri rejects with Rust's error string, not an Error.
      function refuse(message: string): never {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- as Tauri does.
        throw message;
      }
      const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
      const folder = (path: string) =>
        path.slice(0, path.lastIndexOf("/")) || "/";
      // recent.rs's `from_home`, with HOME as the home folder.
      const fromHome = (folder: string) =>
        folder === home
          ? home.slice(home.lastIndexOf("/") + 1)
          : folder.startsWith(`${home}/`)
            ? folder.slice(home.length + 1)
            : folder;
      const commands: Record<string, Command> = {
        recent_files() {
          return Promise.resolve(
            recent.paths.map((path) => ({
              path,
              name: name(path),
              folder: folder(path),
              fromHome: fromHome(folder(path)),
            })),
          );
        },
        // open_entry.
        async open_recent({ path }, options) {
          try {
            if (typeof path !== "string") refuse("missing required key path");
            if (!recent.paths.includes(path))
              refuse(`${path} isn't in the recent files, so it wasn't opened`);
            const open = window.rustModel.documents.some(
              (doc) => doc.path === path,
            );
            if (!open && window.rustModel.files[path] === undefined) {
              recent.paths = recent.paths.filter((p) => p !== path);
              refuse(
                `${path} is no longer there: it was moved or deleted, so it was taken off the recent files`,
              );
            }
          } catch (refusal) {
            recent.opens.push({ path, result: String(refusal) });
            throw refusal;
          }
          recent.opens.push({ path, result: path });
          window.rustModel.openPicks.unshift(path);
          // With the page's generation the open came with (src/ipc.ts).
          return internals.invoke("open_file", {}, options);
        },
        clear_recent_files() {
          recent.paths = [];
          recent.clears += 1;
          return Promise.resolve(null);
        },
      };
      // `options` passes on the headers `keep_unsaved` takes.
      internals.invoke = async (cmd, args, options) => {
        const command = commands[cmd];
        if (command) {
          const rust = window.rustModel;
          let reply: Promise<unknown>;
          if (rust.reject === cmd) {
            rust.reject = null;
            reply = Promise.reject(new Error(`${cmd} was refused`));
          } else {
            reply = command(args, options);
          }
          await reply.catch(() => {});
          if (rust.hold === cmd) {
            rust.hold = null;
            await new Promise<void>((resolve) => (rust.release = resolve));
          }
          return reply;
        }
        return documents(cmd, args, options);
      };
    },
    { paths, limit: 10, home: HOME },
  );
}

/** The model's state, read from the page. */
export const recentModel = (page: Page) =>
  page.evaluate(() => window.recentModel);
