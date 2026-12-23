import { expect, type Page } from "@playwright/test";
import { tab } from "./appTabs.ts";

// Shared by the specs of outside changes in the tabs (e2e/outside*.spec.ts,
// on e2e/appTabs.ts's App and e2e/rust.ts's model): another program's hand
// on the model's files, a check on demand, and the notice and the marker.

/** The status line of a tab that reloaded by itself. */
export const RELOADED_ALONE = "Reloaded: changed by another program.";
/** The status line once the notice's Reload has reloaded a tab. */
export const RELOADED = "Reloaded from disk";

/**
 * How long a tab is left alone before it reloads by itself:
 * src/document.ts's.
 */
export const QUIET_MS = 2000;

type Hand = "change" | "replace" | "remove" | "putBack";

/** Another program does `hand` to the file at `path` (`RustModel.outside`). */
function touch(page: Page, hand: Hand, path: string, text = "") {
  return page.evaluate(
    ({ hand, path, text }) => {
      const { outside } = window.rustModel;
      if (hand === "change") outside.change(path, text);
      else if (hand === "replace") outside.replace(path, text);
      else if (hand === "remove") outside.remove(path);
      else outside.putBack(path);
    },
    { hand, path, text },
  );
}

/** Another program's hand on the model's files. */
export const outside = {
  /** Write `text` into the file at `path`. */
  change: (page: Page, path: string, text: string) =>
    touch(page, "change", path, text),
  /** Delete the file at `path` and write `text` there anew. */
  replace: (page: Page, path: string, text: string) =>
    touch(page, "replace", path, text),
  /** Delete the file at `path`. */
  remove: (page: Page, path: string) => touch(page, "remove", path),
  /** Put the file at `path` back as it was before the first of these. */
  putBack: (page: Page, path: string) => touch(page, "putBack", path),
};

/** How many checks Rust has answered. */
export const checks = (page: Page) =>
  page.evaluate(() => window.rustModel.checks.length);

/** Wait until the App's watcher has started: Rust has answered a check. */
export async function watching(page: Page) {
  await page.waitForFunction(() => window.rustModel.checks.length > 0);
}

/**
 * One more check, now: the window gains focus, as the browser tells the
 * page, and Rust answers a check asked for after it. `times` checks in a
 * row, if given. A file that has gone is told at the first: a check that
 * finds it missing looks again before it answers (`checkBetween`).
 */
export async function check(page: Page, times = 1) {
  for (let i = 0; i < times; i++) {
    const before = await checks(page);
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await page.waitForFunction(
      (before) => window.rustModel.checks.length > before,
      before,
    );
  }
}

/**
 * One more check, now, that finds a file missing, with `between` done, as
 * by another program, after its first look and before its second, which
 * Rust takes 100 ms later (`holdAgain` in e2e/rust.ts): the file is gone
 * only if it is still missing then. Resolves once Rust has answered.
 */
export async function checkBetween(
  page: Page,
  between: () => Promise<unknown>,
) {
  const before = await page.evaluate(() => {
    window.rustModel.holdAgain = true;
    return {
      checked: window.rustModel.checks.length,
      looking: window.rustModel.lookingAgain,
    };
  });
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await page.waitForFunction(
    (looking) => window.rustModel.lookingAgain > looking,
    before.looking,
  );
  await between();
  await page.evaluate(() => window.rustModel.lookAgain());
  await page.waitForFunction(
    (checked) => window.rustModel.checks.length > checked,
    before.checked,
  );
}

/** The notice above the editor (src/FileNotice.tsx). */
export const notice = (page: Page) => page.locator(".file-notice");

/** The notice's button called `name`. */
export const noticeButton = (page: Page, name: string) =>
  notice(page).getByRole("button", { name, exact: true });

/** The marker on the tab called `name` that its file changed or went. */
export const diskMarker = (page: Page, name: string) =>
  tab(page, name).locator(".tab-disk");

/** The tab called `name` has the marker for `disk`, or none. */
export async function expectMarker(
  page: Page,
  name: string,
  disk: "changed" | "gone" | null,
) {
  if (disk === null) await expect(diskMarker(page, name)).toHaveCount(0);
  else await expect(diskMarker(page, name)).toHaveAttribute("data-disk", disk);
}

/** Each `reload_document` Rust was sent: the document, and how it ended. */
export const reloads = (page: Page) =>
  page.evaluate(() =>
    window.rustModel.reloads.map(({ openId, result }) => ({
      id: openId,
      result,
    })),
  );

/** The text of the file at `path`, or null if there is none. */
export const fileAt = (page: Page, path: string) =>
  page.evaluate((path) => window.rustModel.files[path] ?? null, path);

/** Answer the question the prompt shows with `choice`, one of its buttons. */
export const answerPrompt = (page: Page, choice: string) =>
  page
    .getByRole("dialog")
    .getByRole("button", { name: choice, exact: true })
    .click();

/**
 * The text Rust was last sent to write, by Save or Save As, and how it
 * ended.
 */
export const lastWrite = (page: Page) =>
  page.evaluate(() => {
    const write = window.rustModel.writes.at(-1);
    return write ? { contents: write.contents, result: write.result } : null;
  });

/** A reply held on its way back from Rust (`holdReplies`). */
interface HeldReply {
  cmd: string;
  /** Let it reach the App. */
  go: () => void;
}

declare global {
  interface Window {
    /** The commands whose replies are held, and those held (`holdReplies`). */
    replies?: { cmds: string[]; held: HeldReply[] };
  }
}

/**
 * From now on, hold every reply of the commands `cmds`, and of no other,
 * on its way back to the App, after Rust has acted, until `letReplies()`
 * lets it go. Unlike the model's `hold`, the replies of several commands
 * can be held at once, and let go in any order: a save's and a check's,
 * say, which Rust answers in one order and the App may hear in the other.
 * With none, no reply is held from now on.
 */
export async function holdReplies(page: Page, ...cmds: string[]) {
  await page.evaluate((cmds) => {
    type Invoke = (
      cmd: string,
      args: unknown,
      options?: unknown,
    ) => Promise<unknown>;
    if (!window.replies) {
      const replies: NonNullable<Window["replies"]> = { cmds: [], held: [] };
      window.replies = replies;
      const internals = (
        window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }
      ).__TAURI_INTERNALS__;
      const invoke = internals.invoke;
      internals.invoke = (cmd, args, options) => {
        const reply = invoke(cmd, args, options);
        if (!replies.cmds.includes(cmd)) return reply;
        const later = () =>
          new Promise<void>((go) => {
            replies.held.push({ cmd, go });
          });
        return reply.then(
          (value) => later().then(() => value),
          (error: unknown) =>
            later().then(() => {
              // As Tauri rejects: with Rust's error, whatever it is.
              throw error;
            }),
        );
      };
    }
    window.replies.cmds = cmds;
  }, cmds);
}

/** Wait until `n` replies are held (`holdReplies`): Rust has answered them. */
export async function heldReplies(page: Page, n: number) {
  await page.waitForFunction((n) => (window.replies?.held.length ?? 0) >= n, n);
}

/**
 * Let the oldest held reply of each of `cmds` go, in that order, all in
 * one turn of the page: the App hears them one straight after the other.
 * With `apart`, each after the first goes that many microtasks after the
 * one before it, still within the turn: at a chosen point in what the App
 * does with the earlier reply, before anything else can happen.
 */
export const letReplies = (page: Page, cmds: string[], apart = 0) =>
  page.evaluate(
    ({ cmds, apart }) => {
      const held = window.replies?.held ?? [];
      const going = cmds.map((cmd) => {
        const at = held.findIndex((reply) => reply.cmd === cmd);
        if (at === -1) throw new Error(`no reply of ${cmd} is held`);
        return held.splice(at, 1)[0];
      });
      const next = (wait: number) => {
        if (wait > 0) void Promise.resolve().then(() => next(wait - 1));
        else if (going.shift()?.go(), going.length > 0) next(apart);
      };
      next(0);
    },
    { cmds, apart },
  );
