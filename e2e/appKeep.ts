import type { Page } from "@playwright/test";

// For the specs of unsaved text kept in the App: control over the commands
// on their way to the model of the Rust commands (e2e/rust.ts), beyond the
// model's own one-at-a-time `defer`, `hold` and `reject`.
// `controlCalls` runs in the page once the model is in place, before the
// App starts (appTabs.ts's `start()`, `init`). It can fail every keep of
// chosen documents, as a disk that stays full does, fail every call of
// chosen commands, and make the calls of chosen commands wait, each on its
// own, to be let through in any order.

/** A call waiting at a gate (`CallControl.gate`). */
export interface WaitingCall {
  cmd: string;
  /** The document a keep is of, by its header; null for other commands. */
  document: number | null;
  /** Let it through to Rust. */
  go: () => void;
}

export interface CallControl {
  /**
   * The documents whose keeps fail, by id, each with its error, before
   * Rust sees them; `all` fails every document's.
   */
  failKeeps: Record<string, string>;
  /** Each keep refused that way: the document, and its edit number. */
  refusedKeeps: { document: number; edit: number }[];
  /** The commands whose every call fails, each with its error, before Rust sees it. */
  failCalls: Record<string, string>;
  /** The commands whose calls wait in `waiting` until let through. */
  gate: string[];
  waiting: WaitingCall[];
}

declare global {
  interface Window {
    calls: CallControl;
  }
}

/** What a keep that can't be written says, as Rust's own names the folder. */
export const DISK_FULL =
  "its unsaved text couldn't be kept in /data/unsaved: No space left on device (os error 28)";

/** In the page, before the App starts: see the top of this file. */
export function controlCalls() {
  type Invoke = (
    cmd: string,
    args: unknown,
    options?: { headers?: HeadersInit },
  ) => Promise<unknown>;
  const internals = (
    window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }
  ).__TAURI_INTERNALS__;
  const invoke = internals.invoke;
  const control: CallControl = {
    failKeeps: {},
    refusedKeeps: [],
    failCalls: {},
    gate: [],
    waiting: [],
  };
  window.calls = control;
  internals.invoke = (cmd, args, options) => {
    const headers = new Headers(options?.headers);
    const document =
      cmd === "keep_unsaved" ? Number(headers.get("anothermd-document")) : null;
    const pass = () => {
      // Tauri rejects with Rust's error string, not an Error.
      if (cmd in control.failCalls)
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- as Tauri does.
        return Promise.reject(control.failCalls[cmd]);
      if (document !== null) {
        const error =
          control.failKeeps[String(document)] ?? control.failKeeps.all;
        if (error !== undefined) {
          control.refusedKeeps.push({
            document,
            edit: Number(headers.get("anothermd-edit")),
          });
          // Tauri rejects with Rust's error string, not an Error.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- as Tauri does.
          return Promise.reject(error);
        }
      }
      return invoke(cmd, args, options);
    };
    if (!control.gate.includes(cmd)) return pass();
    return new Promise<void>((go) => {
      control.waiting.push({ cmd, document, go });
    }).then(pass);
  };
}

/** `controlCalls`, with every document's keeps failing from the start. */
export function fullDisk() {
  // Not imported: this runs in the page, on its own.
  const error =
    "its unsaved text couldn't be kept in /data/unsaved: No space left on device (os error 28)";
  type Control = { failKeeps: Record<string, string> };
  const calls = (window as unknown as { calls?: Control }).calls;
  if (calls) calls.failKeeps.all = error;
}

/** From now on, every keep of document `id` fails with `error`; null ends it. */
export async function failKeepsOf(
  page: Page,
  id: number | "all",
  error: string | null = DISK_FULL,
) {
  await page.evaluate(
    ({ id, error }) => {
      if (error === null) delete window.calls.failKeeps[String(id)];
      else window.calls.failKeeps[String(id)] = error;
    },
    { id, error },
  );
}

/** From now on, each call of `cmds` waits to be let through (`letThrough`). */
export async function gate(page: Page, ...cmds: string[]) {
  await page.evaluate((cmds) => {
    window.calls.gate = cmds;
  }, cmds);
}

/** Wait until `n` calls wait at the gate, and return what they are. */
export async function waiting(page: Page, n: number) {
  await page.waitForFunction((n) => window.calls.waiting.length >= n, n);
  return page.evaluate(() =>
    window.calls.waiting.map(({ cmd, document }) => ({ cmd, document })),
  );
}

/**
 * Let the waiting call at `index` through to Rust (the first, if not
 * given), and stop gating its command if `open`.
 */
export async function letThrough(page: Page, index = 0, open = false) {
  await page.evaluate(
    ({ index, open }) => {
      const [call] = window.calls.waiting.splice(index, 1);
      if (open)
        window.calls.gate = window.calls.gate.filter((cmd) => cmd !== call.cmd);
      call.go();
    },
    { index, open },
  );
}

/** The copies in the model's unsaved folder: each one's file and text. */
export async function copies(page: Page) {
  return page.evaluate(() =>
    window.rustModel.kept.map(({ path, text }) => ({ path, text })),
  );
}

/** Each keep the model was sent: the document, the text and the result. */
export async function keeps(page: Page) {
  return page.evaluate(() =>
    window.rustModel.keeps.map(({ openId, text, result }) => ({
      id: openId,
      text,
      result,
    })),
  );
}
