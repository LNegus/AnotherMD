/**
 * When the open tabs' files are checked for changes made outside the app:
 * about every 2 s, and at
 * once when the window gains focus or the page becomes visible again. Rust
 * does the checking (`checkFiles`, src/files.ts), by the documents' ids.
 * One `Watcher` per window, as src/keep.ts has one `Keeper`; src/document.ts
 * hooks it to the tabs, and decides what each change does.
 *
 * The interval is timed from the end of the last check, not from its
 * start, so checks never overlap, and a slow one (a file on a network
 * drive, say) never has others piling up behind it: the next starts
 * `INTERVAL_MS` after it ends. A focus or a page shown again while a check
 * is running asks for one more check, which starts as soon as it ends,
 * however many came meanwhile.
 *
 * Each change a check finds goes to the listener, one at a time, in the
 * order Rust gave them. A check that fails (an error from Rust) has found
 * nothing: the next is at the next tick, as after any other. `onError`
 * hears of the first failure only, not again until a check succeeds, so a
 * caller that says so says it once.
 *
 * Paused (while a request to close the window is settled), no check starts.
 * A check running when it was paused ends as it would, and its changes go
 * to the listener as they come, paused or not: what Rust has found is never
 * held back, since a file found gone leaves its tab's text nowhere else.
 * Nothing waits for a check, either: a caller that needs to know whether
 * one is still out asks (`busy()`, `sent()`), and takes what it can't know
 * yet as not known (src/document.ts: a tab closes unasked only when nothing
 * about its file is still out). A focus, a page shown or `checkNow()` while
 * paused is remembered, once, and checks at `resume()`. Stopped, the
 * watcher is done: no check starts after `stop()`, not even one asked for
 * by a check running at the time, and that check's changes are dropped.
 *
 * Nothing here runs per keystroke: a check is one call to Rust, which
 * reads only each file's length and modification time unless they change.
 *
 * Window focus and visibility come from the DOM's `focus` (on the window)
 * and `visibilitychange` events, so no Tauri window permission is needed.
 *
 * Reuse check (2026-11-13): Tauri's fs plugin can watch files, but it takes
 * paths from the webview, which never sends Rust a path, so a page can't
 * name a file to read; and the `notify` crate watches a file's whole
 * folder on Windows. Rust checks the files itself instead
 * (src-tauri/src/watch.rs).
 * @codemirror/* has no scheduler, and none is needed for a timer and two
 * events. MarkText's packages/desktop (MIT, f3b15b9) is told of changes by
 * a chokidar watcher in its main process, so it has nothing to schedule.
 * So this is written here, in a few dozen lines.
 */

/** How long after a check ends the next one starts, in ms. */
export const INTERVAL_MS = 2000;

/**
 * What a check found for one open document, as Rust's `checkFiles()`
 * replies: its file has `changed` since Rust last read or wrote it, has
 * `gone` (moved or deleted: the app can't tell which), or is `unchanged`
 * (it may have come back after going, with the same bytes).
 */
export interface FileChange {
  /** The document's id, as Rust gave it. */
  id: number;
  disk: "changed" | "gone" | "unchanged";
}

/** Checks the open tabs' files once (`checkFiles`, src/files.ts). */
export type Check = () => Promise<FileChange[]>;

/** What a `Watcher` is given. */
export interface WatchOptions {
  /** Checks the open tabs' files once. */
  check: Check;
  /**
   * Hears of each change a check finds, in order. A change can name a
   * document that has closed since its check began: there is nothing to
   * do for it. If the listener throws, the rest of the check's changes
   * still reach it, and the error is thrown again outside the watcher.
   */
  listener: (change: FileChange) => void;
  /**
   * Hears of a check that failed, if it is the first since the watcher
   * started or since a check last succeeded.
   */
  onError?: (error: unknown) => void;
  /** The wait between checks, in ms: `INTERVAL_MS`, if not given. */
  interval?: number;
}

/** Checks the open tabs' files when it should. See the top of this file. */
export class Watcher {
  private readonly check: Check;
  private readonly listener: WatchOptions["listener"];
  private readonly onError: (error: unknown) => void;
  private readonly interval: number;
  /** The wait for the next tick, while there is one. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Whether a check is running: from its call until its changes have all
   * gone to the listener.
   */
  private running = false;
  /** A check was asked for while one was running: one more follows it. */
  private again = false;
  /** A check was asked for while paused: one runs at `resume()`. */
  private wanted = false;
  /** How many checks have started (`sent()`). */
  private count = 0;
  private started = false;
  private paused = false;
  private stopped = false;
  /** Whether the last check failed: `onError` waits for a success. */
  private failing = false;

  constructor(options: WatchOptions) {
    this.check = options.check;
    this.listener = options.listener;
    this.onError = options.onError ?? (() => {});
    this.interval = options.interval ?? INTERVAL_MS;
  }

  /**
   * Start checking: at once, then every interval, and at each focus or
   * page shown. Once only; after `stop()`, nothing.
   */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    window.addEventListener("focus", this.onFocus);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.checkNow();
  }

  /**
   * Check now, or as soon as the check running ends, or at `resume()` if
   * paused. Before `start()` and after `stop()`, nothing.
   */
  checkNow(): void {
    if (!this.started || this.stopped) return;
    if (this.paused) this.wanted = true;
    else if (this.running) this.again = true;
    else this.run();
  }

  /** Start no check until `resume()`. */
  pause(): void {
    if (this.stopped || this.paused) return;
    this.paused = true;
    this.clearTimer();
  }

  /**
   * Check again: at once if a check was asked for while paused, or one
   * interval from now.
   */
  resume(): void {
    if (this.stopped || !this.paused) return;
    this.paused = false;
    if (!this.started) return;
    if (this.wanted) {
      this.wanted = false;
      this.again = true;
    }
    // A check still running from before the pause runs `again` when it
    // ends, or waits.
    if (this.running) return;
    if (this.again) {
      this.again = false;
      this.run();
    } else this.wait();
  }

  /**
   * Stop for good: no check starts from now on, and the changes of a check
   * still running are dropped.
   */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimer();
    window.removeEventListener("focus", this.onFocus);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  /**
   * Whether a check is out: asked of Rust, with its changes not all given
   * to the listener yet. What it found isn't known until it is back.
   */
  busy(): boolean {
    return this.running;
  }

  /**
   * How many checks have started so far. A caller notes this number when
   * it learns of a file's state some other way, and asks later whether a
   * check that started after that hasn't been heard (`unheard()`).
   */
  sent(): number {
    return this.count;
  }

  /**
   * Whether the last check to start hasn't told what it found, and
   * started after `since` checks had (`sent()`): it is out still, or it
   * failed. Until one that started after `since` has been heard, what the
   * checks know of a file is behind by at least that check.
   */
  unheard(since: number): boolean {
    return (this.running || this.failing) && this.count > since;
  }

  private readonly onFocus = (e: Event) => {
    // Only the window's own: an element's focus event doesn't bubble, but
    // one dispatched with `bubbles` set would reach here.
    if (e.target === window) this.checkNow();
  };

  private readonly onVisibility = () => {
    if (document.visibilityState === "visible") this.checkNow();
  };

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The next tick, one interval from now. */
  private wait() {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.checkNow();
    }, this.interval);
  }

  /** Run one check: none is running, and the watcher isn't paused. */
  private run() {
    this.clearTimer();
    this.running = true;
    this.count += 1;
    // Called at once; a check that throws, rather than rejecting, has
    // failed too.
    void new Promise<FileChange[]>((resolve) => resolve(this.check())).then(
      (changes) => this.ended(changes, null),
      (error: unknown) => this.ended(null, error ?? new Error("check failed")),
    );
  }

  /** A check ended, with its changes, or failed with `error`. */
  private ended(changes: FileChange[] | null, error: unknown) {
    if (this.stopped) {
      this.running = false;
      return;
    }
    if (changes === null) {
      if (!this.failing) {
        this.failing = true;
        this.report(() => this.onError(error));
      }
    } else {
      this.failing = false;
      this.give(changes);
    }
    // Only now: a check the listener asked for is `again`, after this one.
    this.running = false;
    // The listener may have paused or stopped the watcher.
    if (this.stopped) return;
    if (this.paused) {
      if (this.again) this.wanted = true;
      this.again = false;
      return;
    }
    if (this.again) {
      this.again = false;
      this.run();
    } else this.wait();
  }

  /**
   * Give `changes` to the listener, in order, paused or not, until the
   * watcher is stopped.
   */
  private give(changes: FileChange[]) {
    for (const change of changes) {
      // The listener may have stopped the watcher.
      if (this.stopped) break;
      this.report(() => this.listener(change));
    }
  }

  /**
   * Call `hear`, a listener's; if it throws, throw its error again outside
   * the watcher, where the page's error handling sees it, and go on.
   */
  private report(hear: () => void) {
    try {
      hear();
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}
